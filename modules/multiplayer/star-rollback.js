import { ReusableStateHistory, StateHistory } from '../_rollback-shared/history.js';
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

/**
 * Tick-keyed ring for graph snapshots, mirroring the byte history's window+1
 * bound. Graphs are opaque to the SDK: the adapter's estimateGraphBytes (when
 * provided) is the only size signal, so the byte budget is enforced against
 * estimates, not measured heap. Without an estimator only the entry count is
 * bounded.
 */
class GraphHistory {
    #slots;
    #size;
    #maxBytes;
    #estimate;
    #estimatedBytes = 0;

    constructor(size, maxBytes, estimate) {
        this.#slots = new Array(size);
        this.#size = size;
        this.#maxBytes = maxBytes;
        this.#estimate = estimate;
    }

    get(tick) {
        const RECORD = this.#slots[tick % this.#size];
        return RECORD?.tick === tick ? RECORD : undefined;
    }

    put(tick, graph) {
        let estimatedBytes = 0;
        if (this.#estimate) {
            estimatedBytes = this.#estimate(graph);
            if (!Number.isFinite(estimatedBytes) || estimatedBytes < 0) {
                throw new TypeError('estimateGraphBytes must return a nonnegative finite byte estimate');
            }
            estimatedBytes = Math.ceil(estimatedBytes);
        }
        const INDEX = tick % this.#size;
        const NEXT = this.#estimatedBytes - (this.#slots[INDEX]?.estimatedBytes ?? 0) + estimatedBytes;
        if (NEXT > this.#maxBytes) {
            throw Object.assign(new RangeError('star rollback graph history byte budget'), {
                code: 'history-capacity',
                requiredBytes: NEXT,
                maxHistoryBytes: this.#maxBytes,
                maxGraphHistoryBytes: this.#maxBytes,
                snapshotBytes: estimatedBytes,
            });
        }
        this.#slots[INDEX] = { tick, graph, estimatedBytes };
        this.#estimatedBytes = NEXT;
    }

    discardBefore(tick) {
        for (let index = 0; index < this.#size; index++) {
            if (this.#slots[index]?.tick < tick) {
                this.#estimatedBytes -= this.#slots[index].estimatedBytes;
                this.#slots[index] = undefined;
            }
        }
    }

    invalidateAfter(tick) {
        for (let index = 0; index < this.#size; index++) {
            if (this.#slots[index]?.tick > tick) {
                this.#estimatedBytes -= this.#slots[index].estimatedBytes;
                this.#slots[index] = undefined;
            }
        }
    }
}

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
              (adapter.estimateGraphBytes === undefined || typeof adapter.estimateGraphBytes === 'function') &&
              (adapter.exportConfirmed === undefined || typeof adapter.exportConfirmed === 'function') &&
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
    #primeHeadroomTicks;
    #maxHistoryBytes;
    #maxGraphHistoryBytes;
    #onEvent;
    #onConfirmed;
    #history;
    #graphMode;
    #confirmedSnapshotIntervalTicks;
    #anchorTick;
    #confirmedCommands;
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
        reservationLeadTicks,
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
        if (confirmedSnapshotIntervalTicks && !this.#graphMode) {
            throw new TypeError('confirmedSnapshotIntervalTicks requires a graph snapshot adapter');
        }
        this.#confirmedSnapshotIntervalTicks = confirmedSnapshotIntervalTicks;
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
                    throw new Error('Drive a star rollback replica through MultiplayerController.advanceFrame');
                }
                this.#sealed.push(frame);
            },
        });
        this.#adapter = adapter;
        this.#playerId = localPlayerId;
        this.#window = windowTicks;
        this.#tickMs = tickMs;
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
        this.#history = this.#newHistory();
        this.#onEvent = onEvent;
        this.#onConfirmed = onConfirmed;
        this.#tick = this.#replica.tick;
        if (confirmedSnapshotIntervalTicks) {
            this.#anchorTick = this.#tick;
            this.#confirmedCommands = [];
        }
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
        return this.#anchorTick ?? this.confirmedBoundary;
    }

    /** True once the live world has reached its preferred execution headroom. */
    get primed() {
        return this.#primeHeadroomTicks === 0 || this.#tick >= this.#replica.sealedThrough + this.#primeHeadroomTicks;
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

    #newHistory() {
        if (this.#graphMode) {
            // Unset graph budget follows the byte budget, preserving the
            // pre-existing behavior for graph consumers.
            return new GraphHistory(
                this.#confirmedSnapshotIntervalTicks ? 1 : this.#window + 1,
                this.#maxGraphHistoryBytes ?? this.#maxHistoryBytes,
                this.#adapter.estimateGraphBytes,
            );
        }
        const HISTORY = this.#reuseHistoryBuffers ? ReusableStateHistory : StateHistory;
        return new HISTORY(this.#window + 1, this.#maxHistoryBytes);
    }

    #snapshotBytes() {
        const BYTES = this.#adapter.save();
        if (!(BYTES instanceof Uint8Array) || BYTES.byteLength > this.#maxHistoryBytes) {
            throw new RangeError('Star rollback snapshot must fit the declared byte budget');
        }
        return BYTES;
    }

    // 첫 예측 직전 혹은 첫 조회 시점에만 시작 상태를 확보한다. 어댑터가
    // 복제본을 만든 뒤 시작 상태를 설치할 수 있으므로 생성자에서는 캡처하지 않는다.
    #ensureConfirmedGraph() {
        if (this.#tick === this.#anchorTick && !this.#history.get(this.#tick)) {
            this.#history.put(this.#tick, this.#adapter.saveGraph());
        }
    }

    /**
     * Safe for bootstrap donors. Never exports the speculative head. Graph
     * adapters must provide exportConfirmed(graph) to encode the retained
     * confirmed graph; without it this throws instead of leaking an opaque
     * graph (or a token standing in for one) as if it were donor bytes.
     */
    saveConfirmed() {
        this.#checkIdle();
        const TICK = this.rollbackBaseTick;
        if (this.#graphMode) {
            if (typeof this.#adapter.exportConfirmed !== 'function') {
                throw new Error('Graph rollback saveConfirmed requires adapter.exportConfirmed');
            }
            let graph;
            let retained = true;
            if (this.#confirmedSnapshotIntervalTicks) {
                this.#ensureConfirmedGraph();
            }
            if (!this.#confirmedSnapshotIntervalTicks && this.#tick === TICK) {
                graph = this.#adapter.saveGraph();
            } else {
                const RECORD = this.#history.get(TICK);
                retained = RECORD !== undefined;
                graph = RECORD?.graph;
            }
            if (!retained) {
                throw new Error('Star rollback confirmed graph is no longer retained');
            }
            const BYTES = this.#adapter.exportConfirmed(graph);
            if (!(BYTES instanceof Uint8Array)) {
                throw new TypeError('exportConfirmed must return Uint8Array bytes');
            }
            return { tick: TICK, bytes: Uint8Array.from(BYTES) };
        }
        const BYTES =
            this.#tick === TICK ? Uint8Array.from(this.#snapshotBytes()) : this.#history.get(TICK).bytes.slice();
        return { tick: TICK, bytes: BYTES };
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
            const REQUESTED = Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
            const OUTBOUND = Uint8Array.from(OWNED);
            if ((RESERVED ? send(sequence, OUTBOUND, REQUESTED) : send(sequence, OUTBOUND)) !== true) {
                return false;
            }
            this.#lastSubmitted = sequence;
            const TICK = RESERVED ? REQUESTED : Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
            const LIMIT = this.confirmedBoundary + this.#window;
            // A seal can open the next live tick before the next frame applies it.
            const AT_LIVE_LIMIT = this.#primeHeadroomTicks > 0 && TICK === this.#tick && TICK === LIMIT;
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
            COMMANDS.some((command) => command.playerId === playerId && command.sequence === sequence)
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
                    (accepted) => accepted.playerId === this.#playerId && accepted.sequence === COMMAND.sequence,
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

    #step(tick, commands, predicted, resimulating) {
        if (predicted) {
            if (this.#confirmedSnapshotIntervalTicks) {
                if (!resimulating) {
                    this.#ensureConfirmedGraph();
                }
            } else if (this.#graphMode) {
                this.#history.put(tick, this.#adapter.saveGraph());
            } else {
                this.#history.putCopy(tick, this.#snapshotBytes());
            }
            this.#predicted.set(tick, commands);
        }
        if (!predicted && this.#confirmedSnapshotIntervalTicks > 1) {
            this.#ensureConfirmedGraph();
        }
        this.#adapter.step({ tick, commands: commands.map(copyCommand), predicted, resimulating });
        this.#tick = tick + 1;
        if (!predicted && this.#confirmedSnapshotIntervalTicks) {
            // 배치가 중간 경계를 건너도 각 경계에서만 정확히 한 번 저장한다.
            if (this.#tick - this.#anchorTick === this.#confirmedSnapshotIntervalTicks) {
                this.#history.put(this.#tick, this.#adapter.saveGraph());
                this.#anchorTick = this.#tick;
                this.#confirmedCommands.length = 0;
            } else {
                this.#confirmedCommands[tick - this.#anchorTick] = commands;
            }
        }
    }

    #replayConfirmedTail(boundary) {
        while (this.#tick < boundary) {
            this.#step(this.#tick, this.#confirmedCommands[this.#tick - this.#anchorTick], false, true);
        }
    }

    #restore(tick, keepPredictions = false) {
        const RECORD = this.#history.get(tick);
        if (!RECORD) {
            throw new Error('Star rollback history lost its required boundary');
        }
        if (this.#graphMode) {
            this.#adapter.loadGraph(RECORD.graph);
        } else {
            this.#adapter.load(RECORD.bytes.slice());
        }
        this.#tick = tick;
        this.#history.invalidateAfter(tick);
        if (keepPredictions) {
            return;
        }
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
            if (TARGET > FROM && !this.#confirmedSnapshotIntervalTicks) {
                this.#history = this.#newHistory();
            }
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
        const RESET = recovering && (this.#tick > this.confirmedBoundary || this.#pending.size > 0 || this.#accepted);
        const RESET_CHANGED = RESET && this.resetPrediction();
        this.#lastFrameAt = now;
        this.#busy = true;
        try {
            const BASE = this.confirmedBoundary;
            const SEALED = [];
            this.#sealed = SEALED;
            const START = nowMs();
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
                if (TICK < this.#tick && !equalCommands(this.#predicted.get(TICK) ?? EMPTY, COMMANDS)) {
                    from = Math.min(from, TICK);
                }
                lastConfirmedSequence = this.#lastLocalSequence(COMMANDS, lastConfirmedSequence);
            }
            from = Math.min(from, this.#retirePending(BOUNDARY, lastConfirmedSequence));
            this.#dirtyFrom = Infinity;
            let changed = RESET_CHANGED;
            let maintenance = false;
            if (this.#confirmedSnapshotIntervalTicks && this.#tick > BASE) {
                if (from < this.#tick || BOUNDARY - this.#anchorTick >= this.#confirmedSnapshotIntervalTicks) {
                    maintenance = from >= this.#tick;
                    from = this.#anchorTick;
                } else {
                    // 일치하는 예측이 저장 경계를 지나지 않으면 입력만 추가한다.
                    for (const FRAME of SEALED) {
                        this.#confirmedCommands[FRAME.tick - this.#anchorTick] = FRAME.commands;
                    }
                }
            }
            if (from < this.#tick) {
                this.#restore(from, maintenance);
                this.#history.discardBefore(this.rollbackBaseTick);
                this.#onEvent?.({
                    type: 'rollback',
                    from,
                    target: TARGET,
                    ...(maintenance ? { maintenance: true } : {}),
                });
                // 이미 화면에 표시했던 틱이다. 확정 입력을 먼저 한 번씩만 적용하되
                // resimulating으로 효과음·이펙트가 두 번 재생되지 않도록 한다.
                this.#replayConfirmedTail(BASE);
                while (this.#tick < BOUNDARY) {
                    this.#step(this.#tick, SEALED[this.#tick - BASE].commands, false, true);
                }
                replayTicks(this.#tick, TARGET, (tick) => {
                    this.#pollReplayCommands(tick);
                    const COMMANDS = this.#predictionCommands(tick);
                    // 재실행 중 실제 수락 명령을 받았으면 표시 보정도 필요하다.
                    if (maintenance && !equalCommands(this.#predicted.get(tick) ?? EMPTY, COMMANDS)) {
                        maintenance = false;
                    }
                    this.#step(tick, COMMANDS, true, true);
                });
                this.#onEvent?.({
                    type: 'reconciled',
                    from,
                    target: TARGET,
                    ...(maintenance ? { maintenance: true } : {}),
                });
                changed = true;
            } else {
                while (this.#tick < BOUNDARY) {
                    this.#step(this.#tick, SEALED[this.#tick - BASE].commands, false, false);
                    changed = true;
                }
            }
            if (SEALED.length) {
                this.#history.discardBefore(this.rollbackBaseTick);
                for (const TICK of this.#predicted.keys()) {
                    if (TICK < BOUNDARY) {
                        this.#predicted.delete(TICK);
                    }
                }
                for (const FRAME of SEALED) {
                    this.#onConfirmed?.({ tick: FRAME.tick, commands: FRAME.commands.map(copyCommand) });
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
                this.#retirePending(this.confirmedBoundary, this.#lastLocalSequence(FRAME.commands));
                this.#step(FRAME.tick, FRAME.commands, false, false);
                this.#onConfirmed?.({ tick: FRAME.tick, commands: FRAME.commands.map(copyCommand) });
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
            if (this.#primeHeadroomTicks > 0 && CAN_PREDICT) {
                const FLOOR = Math.min(
                    this.#replica.sealedThrough + this.#primeHeadroomTicks,
                    this.confirmedBoundary + this.#window,
                    this.#replica.stopTick,
                );
                while (
                    this.#tick < FLOOR &&
                    this.#tick >= this.#replica.sealedThrough &&
                    count < maxSteps &&
                    (count === 0 || nowMs() - START < budgetMs)
                ) {
                    this.#step(this.#tick, this.#predictionCommands(this.#tick), true, false);
                    changed = true;
                    count++;
                }
            }
            const IMMEDIATE_INPUT = this.#primeHeadroomTicks > 0 && this.#pending.has(this.#tick);
            if (
                CAN_PREDICT &&
                count < maxSteps &&
                this.#tick >= this.#replica.sealedThrough &&
                this.#tick < this.#replica.stopTick &&
                this.#tick - this.confirmedBoundary < this.#window &&
                (IMMEDIATE_INPUT || this.#nextPredictionAt === null || this.#nextPredictionAt <= now) &&
                (count === 0 || nowMs() - START < budgetMs)
            ) {
                const DUE = this.#nextPredictionAt;
                this.#nextPredictionAt =
                    (DUE !== null && DUE <= now && now - DUE < this.#tickMs ? DUE : now) + this.#tickMs;
                this.#step(this.#tick, this.#predictionCommands(this.#tick), true, false);
                changed = true;
                count++;
            }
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
