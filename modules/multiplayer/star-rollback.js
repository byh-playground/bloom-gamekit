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
    #joinInterval;
    #join;

    constructor(size, maxBytes, estimate, joinInterval) {
        this.#slots = new Array(size);
        this.#size = size;
        this.#maxBytes = maxBytes;
        this.#estimate = estimate;
        this.#joinInterval = joinInterval;
    }

    get join() {
        return this.#join;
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
        // 확정 전용 모드는 로컬 슬롯 하나와 선택적으로 합류용 과거 그래프 하나를 둔다.
        // 같은 그래프를 공유하는 동안은 한 번만 계상한다.
        const REFRESH_JOIN =
            this.#joinInterval !== undefined &&
            (!this.#join || tick === this.#join.tick || tick - this.#join.tick >= this.#joinInterval);
        const LIVE = this.#estimatedBytes - (this.#slots[INDEX]?.estimatedBytes ?? 0) + estimatedBytes;
        const NEXT = LIVE + (REFRESH_JOIN ? 0 : (this.#join?.estimatedBytes ?? 0));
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
        this.#estimatedBytes = LIVE;
        if (REFRESH_JOIN) {
            this.#join = this.#slots[INDEX];
        }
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
    #confirmedReplayTicks;
    #joinSnapshotTicks;
    #anchorTick;
    #confirmedTail;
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
        confirmedReplayTicks,
        joinSnapshotTicks,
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
        if (confirmedReplayTicks !== undefined) {
            if (!this.#graphMode) {
                throw new TypeError('confirmedReplayTicks requires a graph snapshot adapter');
            }
            this.#confirmedReplayTicks = confirmedReplayTicks;
            this.#joinSnapshotTicks = joinSnapshotTicks;
            this.#confirmedTail = new Map();
        }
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

    /** Keep membership and other game-owned timeline events at or after this tick. */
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
                this.#confirmedTail ? 1 : this.#window + 1,
                this.#maxGraphHistoryBytes ?? this.#maxHistoryBytes,
                this.#adapter.estimateGraphBytes,
                this.#joinSnapshotTicks,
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

    #saveAnchor(tick) {
        if (tick !== this.#anchorTick) {
            this.#history.put(tick, this.#adapter.saveGraph());
            this.#anchorTick = tick;
            this.#confirmedTail.clear();
        }
    }

    #requireExporter() {
        if (typeof this.#adapter.exportConfirmed !== 'function') {
            throw new Error('Graph rollback export requires adapter.exportConfirmed');
        }
    }

    #exportGraph(tick, graph) {
        const BYTES = this.#adapter.exportConfirmed(graph);
        if (!(BYTES instanceof Uint8Array)) {
            throw new TypeError('exportConfirmed must return Uint8Array bytes');
        }
        return { tick, bytes: Uint8Array.from(BYTES) };
    }

    /** Tick saveJoinSnapshot() would export. A donor can reuse encoded bytes for this replica and tick. */
    get joinSnapshotTick() {
        const JOIN = this.#history.join;
        if (JOIN && (this.#tick !== this.confirmedBoundary || this.#tick - JOIN.tick < this.#joinSnapshotTicks)) {
            return JOIN.tick;
        }
        return this.rollbackBaseTick;
    }

    /**
     * 합류자는 반환된 tick부터 서버의 확정 입력과 멤버십을 따라잡는다.
     * 예측 중에는 합류용 그래프를 새로 만들기 위해 월드를 되감지 않는다.
     */
    saveJoinSnapshot() {
        this.#checkIdle();
        if (!this.#confirmedTail) {
            return this.saveConfirmed();
        }
        this.#requireExporter();
        const TICK = this.joinSnapshotTick;
        if (TICK === this.#history.join?.tick) {
            return this.#exportGraph(TICK, this.#history.join.graph);
        }
        // 예측 전 첫 요청 또는 예측 없이 확정 틱만 진행하는 경우다.
        if (TICK === this.#tick) {
            this.#saveAnchor(TICK);
        }
        return this.#exportGraph(TICK, this.#history.get(TICK).graph);
    }

    /**
     * Safe for bootstrap donors. Never exports the speculative head. Graph
     * adapters must provide exportConfirmed(graph) to encode the retained
     * confirmed graph; without it this throws instead of leaking an opaque
     * graph (or a token standing in for one) as if it were donor bytes.
     * In confirmed-only mode an exact read may synchronously replay the
     * confirmed tail and the previous predictions. Use saveJoinSnapshot()
     * for a donor whose journal covers an older tick.
     */
    saveConfirmed() {
        this.#checkIdle();
        const TICK = this.confirmedBoundary;
        if (this.#graphMode) {
            this.#requireExporter();
            if (this.#tick === TICK) {
                return this.#exportGraph(TICK, this.#adapter.saveGraph());
            }
            if (this.#confirmedTail && this.#anchorTick !== TICK) {
                this.#refreshExact();
            }
            const RECORD = this.#history.get(TICK);
            if (!RECORD) {
                throw new Error('Star rollback confirmed graph is no longer retained');
            }
            return this.#exportGraph(TICK, RECORD.graph);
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
            if (this.#confirmedTail) {
                // Only the state immediately BEFORE the first predicted step is confirmed.
                if (tick === this.confirmedBoundary) {
                    this.#saveAnchor(tick);
                }
            } else if (this.#graphMode) {
                this.#history.put(tick, this.#adapter.saveGraph());
            } else {
                this.#history.putCopy(tick, this.#snapshotBytes());
            }
            this.#predicted.set(tick, commands);
        }
        this.#adapter.step({ tick, commands: commands.map(copyCommand), predicted, resimulating });
        this.#tick = tick + 1;
    }

    #restore(tick) {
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
        for (const TICK of this.#predicted.keys()) {
            if (TICK >= tick) {
                this.#predicted.delete(TICK);
            }
        }
    }

    #restoreConfirmed() {
        this.#restore(this.rollbackBaseTick);
        while (this.#tick < this.confirmedBoundary) {
            this.#step(this.#tick, this.#confirmedTail.get(this.#tick), false, true);
        }
    }

    #refreshExact() {
        const TARGET = this.#tick;
        // A read must reproduce exactly the predictions already drawn, even
        // if newer reservations have arrived since the last advanceFrame.
        const COMMANDS = new Map(this.#predicted);
        const FROM = this.rollbackBaseTick;
        this.#busy = true;
        try {
            this.#onEvent?.({ type: 'rollback', from: FROM, target: TARGET });
            this.#restoreConfirmed();
            while (this.#tick < TARGET) {
                this.#step(this.#tick, COMMANDS.get(this.#tick), true, true);
            }
            this.#reconciled(FROM, TARGET, this.#dirtyFrom >= TARGET);
        } catch (error) {
            this.#failed = true;
            throw error;
        } finally {
            this.#busy = false;
            this.#drainReceipts();
        }
    }

    #reconciled(from, target, maintenance) {
        this.#onEvent?.({ type: 'reconciled', from, target, ...(maintenance ? { maintenance: true } : {}) });
    }

    #discardConfirmed() {
        if (this.#confirmedTail) {
            if (this.#tick !== this.confirmedBoundary) {
                return;
            }
            this.#confirmedTail.clear();
            this.#anchorTick = undefined;
        }
        this.#history.discardBefore(this.confirmedBoundary);
    }

    /** Restore the confirmed world and discard local guesses; do not discard received authority. */
    resetPrediction() {
        this.#checkIdle();
        this.#busy = true;
        try {
            const FROM = this.confirmedBoundary;
            const TARGET = this.#tick;
            if (TARGET > FROM) {
                this.#restoreConfirmed();
                if (this.#confirmedTail) {
                    this.#discardConfirmed();
                } else {
                    this.#history = this.#newHistory();
                }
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
            let unchanged;
            if (this.#confirmedTail && this.#tick > BASE) {
                for (const FRAME of SEALED) {
                    this.#confirmedTail.set(FRAME.tick, FRAME.commands);
                }
                // A correction must start from the retained confirmed state.
                // For a long run of matching predictions bound the extra replay
                // independently from join cadence. No rewind when already caught up.
                if (from < this.#tick) {
                    from = this.#anchorTick;
                } else if (BOUNDARY < this.#tick && BOUNDARY - this.#anchorTick >= this.#confirmedReplayTicks) {
                    // 재실행 도중 수신한 입력까지 같아야 연출 초기화를 생략할 수 있다.
                    unchanged = new Map(this.#predicted);
                    from = this.#anchorTick;
                }
            }
            if (from < this.#tick) {
                this.#restore(from);
                if (!this.#confirmedTail) {
                    this.#history.discardBefore(BOUNDARY);
                }
                this.#onEvent?.({ type: 'rollback', from, target: TARGET });
                replayTicks(from, TARGET, (tick) => {
                    const CANONICAL = tick < BASE ? this.#confirmedTail.get(tick) : SEALED[tick - BASE]?.commands;
                    if (CANONICAL === undefined) {
                        this.#pollReplayCommands(tick);
                    }
                    const COMMANDS = CANONICAL ?? this.#predictionCommands(tick);
                    if (unchanged && tick >= BOUNDARY && !equalCommands(unchanged.get(tick) ?? EMPTY, COMMANDS)) {
                        unchanged = undefined;
                    }
                    this.#step(tick, COMMANDS, tick >= BOUNDARY, true);
                });
                this.#reconciled(from, TARGET, Boolean(unchanged));
                changed = true;
            } else {
                while (this.#tick < BOUNDARY) {
                    this.#step(this.#tick, SEALED[this.#tick - BASE].commands, false, false);
                    changed = true;
                }
            }
            if (SEALED.length || (this.#confirmedTail && this.#tick === BOUNDARY && changed)) {
                this.#discardConfirmed();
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
