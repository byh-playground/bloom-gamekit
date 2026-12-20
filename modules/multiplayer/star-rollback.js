import { assertStateBudget } from '../_rollback-shared/history.js';
import { replayTicks } from '../_rollback-shared/replay-ticks.js';
import { createRegionInputReplica } from '../region-sync/index.js';

const EMPTY = Object.freeze([]);

function equalCommands(a, b) {
    return (
        a.length === b.length &&
        a.every((command, index) => {
            const OTHER = b[index];
            return (
                command.playerId === OTHER.playerId &&
                command.sequence === OTHER.sequence &&
                command.payload.length === OTHER.payload.length &&
                command.payload.every((byte, offset) => byte === OTHER.payload[offset])
            );
        })
    );
}

function copyCommand(command) {
    return { ...command, payload: Uint8Array.from(command.payload) };
}

export const DEFAULT_CONFIRMED_INTERVAL = 3;

/**
 * A rollback adapter is exactly one snapshot form plus step: byte snapshots
 * (save/load, optionally reuseHistoryBuffers) or graph snapshots
 * (saveGraph/loadGraph, optionally estimateGraphBytes/exportConfirmed).
 * Mixing forms is rejected instead of silently picking one. Returns true for
 * the graph form.
 */
export function validateStarRollbackAdapter(adapter) {
    const BYTE = adapter?.save !== undefined || adapter?.load !== undefined;
    const GRAPH = adapter?.saveGraph !== undefined || adapter?.loadGraph !== undefined;
    const VALID =
        typeof adapter?.step === 'function' &&
        BYTE !== GRAPH &&
        (BYTE
            ? typeof adapter.save === 'function' &&
              typeof adapter.load === 'function' &&
              adapter.estimateGraphBytes === undefined &&
              adapter.exportConfirmed === undefined
            : typeof adapter.saveGraph === 'function' &&
              typeof adapter.loadGraph === 'function' &&
              (adapter.estimateGraphBytes === undefined ||
                  typeof adapter.estimateGraphBytes === 'function') &&
              (adapter.exportConfirmed === undefined ||
                  typeof adapter.exportConfirmed === 'function') &&
              adapter.reuseHistoryBuffers !== true);
    if (!VALID) {
        throw new TypeError(
            'Star rollback requires a deterministic step adapter with exactly one snapshot form: ' +
                'save/load bytes or saveGraph/loadGraph',
        );
    }
    return GRAPH;
}

/** Optional shared-world speculation on a native server-ordered region replica. */
export class StarRollbackReplica {
    #replica;
    #adapter;
    #playerId;
    #window;
    #tickMs;
    #reservationLeadTicks;
    #resolveReservationTick;
    #resolvePredictionTarget;
    #predictionReady = false;
    #lastReservedTick = -1;
    #primeHeadroomTicks;
    #maxHistoryBytes;
    #maxGraphHistoryBytes;
    #onEvent;
    #onConfirmed;
    #snapshot;
    #provisional = new Map();
    #checksumIntervalTicks;
    #byteBuffer;
    #graphMode;
    #confirmedSnapshotIntervalTicks;
    #anchorTick;
    #confirmedCommands = [];
    #reuseHistoryBuffers;
    #tick;
    #nextPredictionAt = null;
    #lastFrameAt = -Infinity;
    #lastSubmitted = -1;
    #dirtyFrom = Infinity;
    #pending = new Map();
    #accepted = null;
    #pollAcceptedCommands;
    #acceptPolledCommand;
    #pollingAcceptedCommands = false;
    #predicted = new Map();
    #sealed = null;
    #busy = false;
    #failed = false;
    #queuedReceipts = [];

    constructor({
        region,
        localPlayerId,
        adapter,
        windowTicks,
        tickMs,
        maxHistoryBytes,
        maxGraphHistoryBytes,
        confirmedSnapshotIntervalTicks,
        checksumIntervalTicks,
        reservationLeadTicks,
        resolveReservationTick,
        resolvePredictionTarget,
        primeHeadroomTicks = 0,
        pollAcceptedCommands,
        onEvent,
        onConfirmed,
    }) {
        if (
            typeof localPlayerId !== 'string' ||
            !localPlayerId.length ||
            localPlayerId.length > 128 ||
            (pollAcceptedCommands !== undefined && typeof pollAcceptedCommands !== 'function') ||
            (onEvent != null && typeof onEvent !== 'function') ||
            (onConfirmed != null && typeof onConfirmed !== 'function')
        ) {
            throw new TypeError('Star rollback requires a local ID and deterministic callbacks');
        }
        this.#graphMode = validateStarRollbackAdapter(adapter);
        if (
            !Number.isSafeInteger(confirmedSnapshotIntervalTicks) ||
            confirmedSnapshotIntervalTicks < 1
        ) {
            throw new RangeError('Missing or invalid confirmed snapshot interval');
        }
        this.#confirmedSnapshotIntervalTicks = confirmedSnapshotIntervalTicks;
        this.#checksumIntervalTicks = checksumIntervalTicks;
        if (!this.#graphMode && maxGraphHistoryBytes !== undefined) {
            throw new TypeError(
                'rollback maxGraphHistoryBytes requires a graph snapshot adapter (saveGraph/loadGraph); ' +
                    'byte snapshots use maxHistoryBytes',
            );
        }
        this.#replica = createRegionInputReplica({
            ...region,
            step: (frame) => {
                if (!this.#sealed) {
                    throw new Error(
                        'Drive a star rollback replica through MultiplayerController.advanceFrame',
                    );
                }
                this.#sealed.push(frame);
            },
        });
        this.#adapter = adapter;
        this.#playerId = localPlayerId;
        this.#window = windowTicks;
        this.#tickMs = tickMs;
        if (
            resolveReservationTick !== undefined &&
            (typeof resolveReservationTick !== 'function' || reservationLeadTicks === undefined)
        ) {
            throw new TypeError('Reservation target resolver requires reserved star input');
        }
        this.#resolveReservationTick = resolveReservationTick;
        if (
            resolvePredictionTarget !== undefined &&
            typeof resolvePredictionTarget !== 'function'
        ) {
            throw new TypeError('Invalid prediction target resolver');
        }
        this.#resolvePredictionTarget = resolvePredictionTarget;
        this.#reservationLeadTicks = reservationLeadTicks;
        this.#primeHeadroomTicks = primeHeadroomTicks;
        this.#maxHistoryBytes = maxHistoryBytes;
        this.#maxGraphHistoryBytes = maxGraphHistoryBytes;
        this.#reuseHistoryBuffers = adapter.reuseHistoryBuffers === true;
        this.#pollAcceptedCommands = pollAcceptedCommands;
        if (pollAcceptedCommands) {
            this.#acceptPolledCommand = (command) =>
                this.#pollingAcceptedCommands && this.#stageAcceptedCommand(command);
        }
        this.#onEvent = onEvent;
        this.#onConfirmed = onConfirmed;
        this.#tick = this.#replica.tick;
        this.#anchorTick = this.#tick;
    }

    /** Pass to the normal region transport. Do not advance it independently. */
    get replica() {
        return this.#replica;
    }

    /** Next tick of the live world; this head may include prediction. */
    get tick() {
        return this.#tick;
    }

    /** Next tick of the applied canonical world (exclusive boundary). */
    get confirmedBoundary() {
        return this.#replica.tick;
    }

    /** Oldest game-owned timeline tick still needed for replay and the tick exported by saveConfirmed(). */
    get rollbackBaseTick() {
        return this.#anchorTick;
    }

    /** True once the live world has reached its preferred execution headroom. */
    get primed() {
        if (this.#resolvePredictionTarget) {
            return this.#predictionReady;
        }
        return (
            this.#primeHeadroomTicks === 0 ||
            this.#tick >= this.#replica.sealedThrough + this.#primeHeadroomTicks
        );
    }

    get failed() {
        return this.#failed || this.#replica.failed;
    }

    #checkFailed() {
        if (this.failed) {
            throw new Error('Star rollback failed');
        }
    }

    #checkIdle() {
        this.#checkFailed();
        if (this.#busy) {
            throw new Error('Star rollback reentered');
        }
    }

    // 정상 전진에서만 임시본을 만든다. 같은 틱을 재실행할 때는 호출하지 않는다.
    #capture(provisional = false) {
        const TICK = this.#tick;
        if (
            this.#snapshot &&
            (TICK <= this.#anchorTick ||
                TICK % this.#confirmedSnapshotIntervalTicks !== 0 ||
                this.#provisional.has(TICK))
        ) {
            throw new Error('Duplicate or off-grid snapshot');
        }
        const UNCONFIRMED = TICK > this.confirmedBoundary;
        if (provisional !== UNCONFIRMED) {
            throw new Error('Snapshot confirmation boundary mismatch');
        }
        let retained = provisional ? this.#snapshot.size : 0;
        for (const RECORD of this.#provisional.values()) {
            retained += RECORD.size;
        }
        let record;
        if (this.#graphMode) {
            const GRAPH = this.#adapter.saveGraph();
            const SIZE = this.#adapter.estimateGraphBytes?.(GRAPH);
            if (this.#adapter.estimateGraphBytes && (!Number.isFinite(SIZE) || SIZE < 0)) {
                throw new TypeError(
                    'estimateGraphBytes must return a nonnegative finite byte estimate',
                );
            }
            const LIMIT = this.#maxGraphHistoryBytes ?? this.#maxHistoryBytes;
            const BYTES = Math.ceil(SIZE ?? 0);
            if (retained + BYTES > LIMIT) {
                throw Object.assign(new RangeError('star rollback graph history byte budget'), {
                    code: 'history-capacity',
                    requiredBytes: retained + BYTES,
                    maxHistoryBytes: LIMIT,
                    maxGraphHistoryBytes: LIMIT,
                    snapshotBytes: BYTES,
                });
            }
            record = { tick: TICK, graph: GRAPH, size: BYTES };
        } else {
            const BYTES = this.#adapter.save();
            if (!(BYTES instanceof Uint8Array)) {
                throw new TypeError('Star rollback save must return Uint8Array bytes');
            }
            assertStateBudget(retained + BYTES.length, this.#maxHistoryBytes, BYTES.length);
            // 유효한 확정본이나 임시본과 쓰기 버퍼를 공유하지 않는다.
            const SPARE = this.#byteBuffer;
            this.#byteBuffer = undefined;
            const COPY = SPARE?.length === BYTES.length ? SPARE : new Uint8Array(BYTES.length);
            COPY.set(BYTES);
            record = { tick: TICK, bytes: COPY, size: COPY.length };
        }
        if (provisional) {
            this.#provisional.set(TICK, record);
        } else {
            this.#commit(record);
        }
    }

    #commit(record) {
        if (this.#reuseHistoryBuffers && this.#snapshot) {
            let reserved = record.size + this.#snapshot.size;
            for (const OTHER of this.#provisional.values()) {
                reserved += OTHER.size;
            }
            this.#byteBuffer = reserved <= this.#maxHistoryBytes ? this.#snapshot.bytes : undefined;
        }
        this.#confirmedCommands.splice(0, record.tick - this.#anchorTick);
        this.#snapshot = record;
        this.#anchorTick = record.tick;
    }

    // 경계 t는 t번 입력 직전이다. t번 입력이 달라져도 t 자체는 여전히 유효하다.
    #settlePredictions(boundary, dirty) {
        let latest;
        for (const [TICK, RECORD] of this.#provisional) {
            if (TICK > dirty) {
                this.#provisional.delete(TICK);
            } else if (TICK <= boundary) {
                latest = RECORD;
                this.#provisional.delete(TICK);
            }
        }
        if (latest) {
            this.#commit(latest);
            this.#onEvent?.({ type: 'snapshot-promoted', tick: latest.tick });
        }
    }

    #repairTick(boundary) {
        const CHECKSUM = this.#checksumIntervalTicks;
        if (CHECKSUM) {
            const TICK = boundary - (boundary % CHECKSUM);
            if (TICK > this.#anchorTick) {
                return TICK;
            }
        }
        const GRID = boundary - (boundary % this.#confirmedSnapshotIntervalTicks);
        return GRID > this.#anchorTick ? GRID : undefined;
    }

    /** Cold path only: export the exact applied terminal boundary, rather than the periodic grid anchor. */
    saveExactConfirmed(expectedBoundary) {
        this.#checkIdle();
        if (
            !Number.isSafeInteger(expectedBoundary) ||
            expectedBoundary !== this.confirmedBoundary
        ) {
            return null;
        }
        this.resetPrediction();
        if (this.#tick !== expectedBoundary) {
            return null;
        }
        if (this.#graphMode && typeof this.#adapter.exportConfirmed !== 'function') {
            throw new Error('Graph rollback exact export requires adapter.exportConfirmed');
        }
        const BYTES = this.#graphMode
            ? this.#adapter.exportConfirmed(this.#adapter.saveGraph())
            : this.#adapter.save();
        if (!(BYTES instanceof Uint8Array)) {
            throw new TypeError('Exact export must return Uint8Array bytes');
        }
        return { tick: this.#tick, bytes: Uint8Array.from(BYTES) };
    }

    /** Export the retained confirmed state. Send the journal starting at the returned tick. */
    saveConfirmed() {
        this.#checkIdle();
        if (this.#graphMode && typeof this.#adapter.exportConfirmed !== 'function') {
            throw new Error('Graph rollback saveConfirmed requires adapter.exportConfirmed');
        }
        if (!this.#snapshot) {
            this.#capture();
        }
        const BYTES = this.#graphMode
            ? this.#adapter.exportConfirmed(this.#snapshot.graph)
            : this.#snapshot.bytes;
        if (!(BYTES instanceof Uint8Array)) {
            throw new TypeError('exportConfirmed must return Uint8Array bytes');
        }
        return { tick: this.#anchorTick, bytes: Uint8Array.from(BYTES) };
    }

    /**
     * True means the existing reliable transport accepted the input; a local guess isn't a server ACK.
     * Full slots still submit to the host, but don't add an unbounded speculative queue.
     */
    submitLocal(sequence, payload, send) {
        this.#checkIdle();
        if (
            !Number.isSafeInteger(sequence) ||
            sequence <= this.#lastSubmitted ||
            !(payload instanceof Uint8Array) ||
            payload.length > this.#replica.limits.maxPayloadBytes ||
            typeof send !== 'function'
        ) {
            throw new TypeError('Invalid star rollback command or transport');
        }
        const RESERVED = this.#reservationLeadTicks !== undefined;
        const LEAD = this.#reservationLeadTicks ?? this.#replica.limits.inputDelayTicks;
        const OWNED = Uint8Array.from(payload);
        this.#busy = true;
        try {
            const DEFAULT_TICK = Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
            const REQUESTED = this.#chooseReservationTick(sequence, DEFAULT_TICK);
            if (REQUESTED === null) {
                return false;
            }
            const OUTBOUND = Uint8Array.from(OWNED);
            if (
                (RESERVED ? send(sequence, OUTBOUND, REQUESTED) : send(sequence, OUTBOUND)) !== true
            ) {
                return false;
            }
            this.#lastSubmitted = sequence;
            if (this.#resolveReservationTick) {
                this.#lastReservedTick = REQUESTED;
            }
            const TICK = RESERVED
                ? REQUESTED
                : Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
            const LIMIT = this.confirmedBoundary + this.#window;
            // A seal can open the next live tick before the next frame applies it.
            const AT_LIVE_LIMIT =
                this.#primeHeadroomTicks > 0 && TICK === this.#tick && TICK === LIMIT;
            if (
                (TICK >= LIMIT && !AT_LIVE_LIMIT) ||
                TICK >= this.#replica.stopTick ||
                !this.#replica.isPlayerActive(this.#playerId, TICK)
            ) {
                return true;
            }
            const ROW = this.#pending.get(TICK) ?? [];
            let queued = 0;
            for (const COMMANDS of this.#pending.values()) {
                queued += COMMANDS.length;
            }
            if (queued < this.#replica.limits.maxPendingCommands) {
                ROW.push({ tick: TICK, playerId: this.#playerId, sequence, payload: OWNED });
                this.#pending.set(TICK, ROW);
            }
            return true;
        } finally {
            // Receipts queued by a synchronous send() drain only now, after
            // the submitted command has been registered as pending.
            this.#busy = false;
            this.#drainReceipts();
        }
    }

    #chooseReservationTick(sequence, defaultTick) {
        if (!this.#resolveReservationTick) {
            return defaultTick;
        }
        const LOWER = Math.max(this.#tick, this.#replica.sealedThrough, this.#lastReservedTick);
        const LIMIT = this.confirmedBoundary + this.#window;
        const SPEC_MAX = LIMIT - Number(!(this.#primeHeadroomTicks > 0 && this.#tick === LIMIT));
        const UPPER = Math.min(SPEC_MAX, this.#replica.stopTick - 1);
        if (LOWER > UPPER) {
            return null;
        }
        const CHOSEN = this.#resolveReservationTick({
            sequence,
            localTick: this.#tick,
            sealedThrough: this.#replica.sealedThrough,
            confirmedBoundary: this.confirmedBoundary,
            defaultTick,
            lowerTick: LOWER,
            upperTick: UPPER,
        });
        if (
            !Number.isSafeInteger(CHOSEN) ||
            CHOSEN < LOWER ||
            CHOSEN > UPPER ||
            !this.#replica.isPlayerActive(this.#playerId, CHOSEN)
        ) {
            return null;
        }
        return CHOSEN;
    }

    /** Stage an ordered reservation for future speculative work without advancing or invalidating the world. */
    receiveAcceptedCommand(command) {
        this.#checkIdle();
        return this.#stageAcceptedCommand(command);
    }

    #stageAcceptedCommand({ tick, playerId, sequence, payload, order } = {}) {
        const LIMITS = this.#replica.limits;
        if (
            this.#reservationLeadTicks === undefined ||
            !Number.isSafeInteger(tick) ||
            tick < this.#replica.sealedThrough ||
            tick >= this.#replica.stopTick ||
            tick - this.confirmedBoundary >= LIMITS.maxBufferedTicks ||
            !Number.isSafeInteger(sequence) ||
            sequence < 0 ||
            !(payload instanceof Uint8Array) ||
            payload.length > LIMITS.maxPayloadBytes ||
            !this.#replica.isPlayerActive(playerId, tick)
        ) {
            return false;
        }
        const BUFFER = (this.#accepted ??= { byTick: new Map(), count: 0, skippedThrough: -1 });
        const COMMANDS = BUFFER.byTick.get(tick) ?? [];
        if (
            tick <= BUFFER.skippedThrough ||
            (order !== undefined && order !== COMMANDS.length) ||
            COMMANDS.some(
                (command) => command.playerId === playerId && command.sequence === sequence,
            )
        ) {
            return false;
        }
        if (BUFFER.count >= LIMITS.maxBufferedCommands) {
            // Keep only prefixes even if space becomes available in the middle of a tick's stream.
            BUFFER.skippedThrough = tick;
            return false;
        }
        COMMANDS.push({ tick, playerId, sequence, payload: Uint8Array.from(payload) });
        BUFFER.byTick.set(tick, COMMANDS);
        BUFFER.count++;
        return true;
    }

    #pollReplayCommands(tick) {
        if (!this.#pollAcceptedCommands || tick < this.#replica.sealedThrough) {
            return;
        }
        this.#pollingAcceptedCommands = true;
        try {
            this.#pollAcceptedCommands(this.#acceptPolledCommand);
        } finally {
            this.#pollingAcceptedCommands = false;
        }
    }

    #predictionCommands(tick) {
        const LOCAL = this.#pending.get(tick) ?? EMPTY;
        const ACCEPTED = this.#accepted?.byTick.get(tick);
        if (!ACCEPTED) {
            return LOCAL;
        }
        // Later arrivals for this tick must not change what #predicted records as already executed.
        const COMMANDS = ACCEPTED.slice();
        for (const COMMAND of LOCAL) {
            if (
                !ACCEPTED.some(
                    (accepted) =>
                        accepted.playerId === this.#playerId &&
                        accepted.sequence === COMMAND.sequence,
                )
            ) {
                COMMANDS.push(COMMAND);
            }
        }
        return COMMANDS;
    }

    #retireAccepted(boundary) {
        const BUFFER = this.#accepted;
        if (!BUFFER) {
            return;
        }
        for (const [TICK, COMMANDS] of BUFFER.byTick) {
            if (TICK < boundary || TICK >= this.#replica.stopTick) {
                BUFFER.byTick.delete(TICK);
                BUFFER.count -= COMMANDS.length;
            }
        }
        if (BUFFER.count === 0 && BUFFER.skippedThrough < boundary) {
            this.#accepted = null;
        }
    }

    /**
     * Negative receipts cancel only the matching speculative command, never a
     * seal. A receipt can arrive synchronously inside submitLocal's send() (or
     * an advanceFrame/resetPrediction callback) before the command it rejects
     * is even registered as pending; while busy it is queued in arrival order
     * and applied when the busy call unwinds, instead of throwing into the
     * transport. Returns true when the receipt was applied or queued; a
     * queued receipt can still no-op at drain time if its command was never
     * predicted or has since confirmed. A failed replica still throws.
     */
    rejectReservation({ sequence, tick, status } = {}) {
        this.#checkFailed();
        if (
            this.#reservationLeadTicks === undefined ||
            typeof status !== 'string' ||
            status === 'accepted' ||
            !Number.isSafeInteger(sequence) ||
            !Number.isSafeInteger(tick)
        ) {
            return false;
        }
        if (this.#busy) {
            this.#queuedReceipts.push({ sequence, tick });
            return true;
        }
        return this.#applyReceipt(sequence, tick);
    }

    #applyReceipt(sequence, tick) {
        const ROW = this.#pending.get(tick);
        if (!ROW || !ROW.some((command) => command.sequence === sequence)) {
            return false;
        }
        const LEFT = ROW.filter((command) => command.sequence !== sequence);
        if (LEFT.length) {
            this.#pending.set(tick, LEFT);
        } else {
            this.#pending.delete(tick);
        }
        if (tick < this.#tick) {
            this.#dirtyFrom = Math.min(this.#dirtyFrom, tick);
        }
        return true;
    }

    #drainReceipts() {
        if (!this.#queuedReceipts.length) {
            return;
        }
        const QUEUED = this.#queuedReceipts;
        this.#queuedReceipts = [];
        if (this.failed) {
            return;
        }
        for (const { sequence: SEQUENCE, tick: TICK } of QUEUED) {
            this.#applyReceipt(SEQUENCE, TICK);
        }
    }

    /**
     * Notify that game-owned, deterministic timeline data (e.g. membership) changed.
     * The adapter must consult its updated timeline on each step, including replay.
     */
    invalidateFrom(tick) {
        this.#checkIdle();
        if (!Number.isSafeInteger(tick) || tick < this.confirmedBoundary) {
            throw new RangeError('Cannot invalidate an already confirmed tick');
        }
        if (tick < this.#tick) {
            this.#dirtyFrom = Math.min(this.#dirtyFrom, tick);
        }
    }

    // 한 틱의 시뮬레이션에는 저장을 넣지 않는다. 전진과 보정이 각자 저장 시점을 정한다.
    #apply(tick, commands, predicted, resimulating) {
        if (predicted) {
            this.#predicted.set(tick, commands);
        }
        this.#adapter.step({ tick, commands: commands.map(copyCommand), predicted, resimulating });
        this.#tick = tick + 1;
    }

    #advanceConfirmed(tick, commands) {
        this.#apply(tick, commands, false, false);
        if (this.#tick % this.#confirmedSnapshotIntervalTicks === 0) {
            this.#capture();
        } else {
            this.#confirmedCommands[tick - this.#anchorTick] = commands;
        }
    }

    #predictionTarget(nowMs, maxTargetTick) {
        if (!this.#resolvePredictionTarget) {
            return maxTargetTick;
        }
        const NEXT = this.#resolvePredictionTarget({
            nowMs,
            localTick: this.#tick,
            sealedThrough: this.#replica.sealedThrough,
            confirmedBoundary: this.confirmedBoundary,
            defaultTargetTick: Math.min(
                this.#replica.sealedThrough + this.#primeHeadroomTicks,
                maxTargetTick,
            ),
            maxTargetTick,
        });
        if (!Number.isSafeInteger(NEXT) || NEXT < 0) {
            return null;
        }
        // An already scheduled local edge should not wait behind a fresh forecast
        // that would ordinarily permit prediction. Never bypass ahead/stale holds.
        let target = NEXT;
        if (NEXT >= this.#tick) {
            for (const TICK of this.#pending.keys()) {
                target = Math.max(target, TICK + 1);
            }
        }
        return Math.min(target, maxTargetTick);
    }

    #advancePrediction() {
        this.#apply(this.#tick, this.#predictionCommands(this.#tick), true, false);
        if (this.#tick % this.#confirmedSnapshotIntervalTicks === 0) {
            this.#capture(true);
        }
    }

    #replayConfirmedTail(boundary, repairTick) {
        while (this.#tick < boundary) {
            this.#apply(
                this.#tick,
                this.#confirmedCommands[this.#tick - this.#anchorTick],
                false,
                true,
            );
            // 한 번의 실제 보정에서 선택한 확정 경계 하나만 복구한다.
            if (this.#tick === repairTick) {
                this.#capture();
            }
        }
    }

    #restore(tick) {
        const RECORD = tick === this.#anchorTick ? this.#snapshot : this.#provisional.get(tick);
        if (!RECORD) {
            throw new Error('Star rollback history lost its required boundary');
        }
        if (this.#graphMode) {
            this.#adapter.loadGraph(RECORD.graph);
        } else {
            this.#adapter.load(RECORD.bytes.slice());
        }
        this.#tick = tick;
        for (const TICK of this.#predicted.keys()) {
            if (TICK >= tick) {
                this.#predicted.delete(TICK);
            }
        }
    }

    /** Restore the confirmed world and discard local guesses; do not discard received authority. */
    resetPrediction() {
        this.#checkIdle();
        this.#busy = true;
        try {
            const FROM = this.confirmedBoundary;
            const TARGET = this.#tick;
            if (TARGET > FROM) {
                this.#restore(this.rollbackBaseTick);
                this.#replayConfirmedTail(FROM);
            }
            this.#provisional.clear();
            this.#predicted.clear();
            this.#pending.clear();
            this.#accepted = null;
            this.#dirtyFrom = Infinity;
            this.#nextPredictionAt = null;
            this.#lastFrameAt = -Infinity;
            if (TARGET > FROM) {
                this.#onEvent?.({ type: 'prediction-reset', from: FROM, target: TARGET });
                return true;
            }
            return false;
        } catch (error) {
            this.#failed = true;
            throw error;
        } finally {
            this.#busy = false;
            this.#drainReceipts();
        }
    }

    #retirePending(boundary, lastConfirmedSequence) {
        let dirtyFrom = Infinity;
        for (const [TICK, COMMANDS] of this.#pending) {
            if (TICK < boundary || TICK >= this.#replica.stopTick) {
                this.#pending.delete(TICK);
            } else if (lastConfirmedSequence >= 0) {
                const LEFT = COMMANDS.filter((command) => command.sequence > lastConfirmedSequence);
                if (LEFT.length !== COMMANDS.length) {
                    dirtyFrom = Math.min(dirtyFrom, TICK < this.#tick ? TICK : Infinity);
                    if (LEFT.length) {
                        this.#pending.set(TICK, LEFT);
                    } else {
                        this.#pending.delete(TICK);
                    }
                }
            }
        }
        return dirtyFrom;
    }

    #lastLocalSequence(commands, current = -1) {
        let last = current;
        for (const COMMAND of commands) {
            if (COMMAND.playerId === this.#playerId) {
                last = Math.max(last, COMMAND.sequence);
            }
        }
        return last;
    }

    advanceFrame(now, { nowMs, maxSteps, budgetMs, recovering }) {
        this.#checkIdle();
        if (!Number.isFinite(now) || now < this.#lastFrameAt) {
            throw new RangeError('Invalid star rollback frame clock');
        }
        const RESET =
            recovering &&
            (this.#tick > this.confirmedBoundary || this.#pending.size > 0 || this.#accepted);
        const RESET_CHANGED = RESET && this.resetPrediction();
        this.#lastFrameAt = now;
        this.#busy = true;
        try {
            const BASE = this.confirmedBoundary;
            const SEALED = [];
            this.#sealed = SEALED;
            const START = nowMs();
            if (!this.#snapshot) {
                this.#capture();
            }
            // Read the seals covering the live speculative suffix as one correction batch.
            // Beyond that suffix, execute real canonical steps under the usual frame budget.
            const COMPARE = Math.min(maxSteps, Math.max(1, this.#tick - BASE));
            while (SEALED.length < COMPARE && (SEALED.length === 0 || nowMs() - START < budgetMs)) {
                if (!this.#replica.advance(this.#replica.sealedThrough, 1)) {
                    break;
                }
            }
            this.#sealed = null;
            const BOUNDARY = this.confirmedBoundary;
            const TARGET = Math.max(BOUNDARY, Math.min(this.#tick, this.#replica.stopTick));
            let from = Math.min(this.#dirtyFrom, TARGET < this.#tick ? TARGET : Infinity);
            let lastConfirmedSequence = -1;
            for (const { tick: TICK, commands: COMMANDS } of SEALED) {
                if (
                    TICK < this.#tick &&
                    !equalCommands(this.#predicted.get(TICK) ?? EMPTY, COMMANDS)
                ) {
                    from = Math.min(from, TICK);
                }
                lastConfirmedSequence = this.#lastLocalSequence(COMMANDS, lastConfirmedSequence);
            }
            from = Math.min(from, this.#retirePending(BOUNDARY, lastConfirmedSequence));
            this.#dirtyFrom = Infinity;
            let changed = RESET_CHANGED;
            if (this.#tick > BASE) {
                this.#settlePredictions(BOUNDARY, from);
                for (const FRAME of SEALED) {
                    if (FRAME.tick >= this.#anchorTick) {
                        this.#confirmedCommands[FRAME.tick - this.#anchorTick] = FRAME.commands;
                    }
                }
            }
            if (from < this.#tick) {
                // 보정이 실제로 필요한 경우에만 되감는다. 일치한 예측은 저장 경계를 지나도 그대로 둔다.
                let restoreTick = this.#anchorTick;
                for (const TICK of this.#provisional.keys()) {
                    if (TICK <= from && TICK > restoreTick) {
                        restoreTick = TICK;
                    }
                }
                this.#restore(restoreTick);
                this.#onEvent?.({ type: 'rollback', from: restoreTick, target: TARGET });
                this.#replayConfirmedTail(BOUNDARY, this.#repairTick(BOUNDARY));
                replayTicks(this.#tick, TARGET, (tick) => {
                    this.#pollReplayCommands(tick);
                    this.#apply(tick, this.#predictionCommands(tick), true, true);
                });
                this.#onEvent?.({ type: 'reconciled', from: restoreTick, target: TARGET });
                changed = true;
            } else {
                while (this.#tick < BOUNDARY) {
                    this.#advanceConfirmed(this.#tick, SEALED[this.#tick - BASE].commands);
                    changed = true;
                }
            }
            if (SEALED.length) {
                for (const TICK of this.#predicted.keys()) {
                    if (TICK < BOUNDARY) {
                        this.#predicted.delete(TICK);
                    }
                }
                for (const FRAME of SEALED) {
                    this.#onConfirmed?.({
                        tick: FRAME.tick,
                        commands: FRAME.commands.map(copyCommand),
                    });
                }
            }
            let count = SEALED.length;
            this.#sealed = SEALED;
            while (
                this.#tick === this.confirmedBoundary &&
                count < maxSteps &&
                (count === 0 || nowMs() - START < budgetMs) &&
                this.#replica.advance(this.#replica.sealedThrough, 1)
            ) {
                const FRAME = SEALED.at(-1);
                this.#retirePending(
                    this.confirmedBoundary,
                    this.#lastLocalSequence(FRAME.commands),
                );
                this.#advanceConfirmed(FRAME.tick, FRAME.commands);
                this.#onConfirmed?.({
                    tick: FRAME.tick,
                    commands: FRAME.commands.map(copyCommand),
                });
                changed = true;
                count++;
            }
            this.#sealed = null;
            this.#retireAccepted(this.confirmedBoundary);
            // Build the input reservation lead into the predicted timeline, not into
            // the time a player's input waits locally. Never predict past the bounded history.
            const CAN_PREDICT =
                !recovering &&
                (this.#replica.group.players.includes(this.#playerId) ||
                    this.#replica.isPlayerActive(this.#playerId, this.confirmedBoundary - 1));
            const MAX_TARGET = Math.min(
                this.confirmedBoundary + this.#window,
                this.#replica.stopTick,
            );
            const PREDICTION_TARGET = CAN_PREDICT ? this.#predictionTarget(now, MAX_TARGET) : null;
            if (
                (this.#primeHeadroomTicks > 0 || this.#resolvePredictionTarget) &&
                PREDICTION_TARGET !== null
            ) {
                const FLOOR = this.#resolvePredictionTarget
                    ? PREDICTION_TARGET
                    : Math.min(this.#replica.sealedThrough + this.#primeHeadroomTicks, MAX_TARGET);
                while (
                    this.#tick < FLOOR &&
                    this.#tick >= this.#replica.sealedThrough &&
                    count < maxSteps &&
                    (count === 0 || nowMs() - START < budgetMs)
                ) {
                    this.#advancePrediction();
                    changed = true;
                    count++;
                }
            }
            const IMMEDIATE_INPUT = this.#primeHeadroomTicks > 0 && this.#pending.has(this.#tick);
            if (
                PREDICTION_TARGET !== null &&
                this.#tick < PREDICTION_TARGET &&
                count < maxSteps &&
                this.#tick >= this.#replica.sealedThrough &&
                this.#tick < this.#replica.stopTick &&
                this.#tick - this.confirmedBoundary < this.#window &&
                (IMMEDIATE_INPUT ||
                    this.#nextPredictionAt === null ||
                    this.#nextPredictionAt <= now) &&
                (count === 0 || nowMs() - START < budgetMs)
            ) {
                const DUE = this.#nextPredictionAt;
                this.#nextPredictionAt =
                    (DUE !== null && DUE <= now && now - DUE < this.#tickMs ? DUE : now) +
                    this.#tickMs;
                this.#advancePrediction();
                changed = true;
                count++;
            }
            this.#predictionReady = PREDICTION_TARGET !== null && this.#tick >= PREDICTION_TARGET;
            return { count, changed };
        } catch (error) {
            // Accepted input cannot be executed a second time after an adapter/observer failure.
            this.#failed = true;
            throw error;
        } finally {
            this.#sealed = null;
            this.#busy = false;
            this.#drainReceipts();
        }
    }
}
