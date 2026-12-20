import {
    REPLAY_FORMAT_VERSION,
    VERSION,
    PROTOCOL_VERSION,
    CHUNK_SIZE,
    MAX_TICK,
    defaults,
    profiles,
    encoder,
    decoder,
    MAGIC,
    TYPE,
    HEADER,
    SNAP_CHUNK_BYTES,
    Writer,
    Reader,
    beginPacket,
    frameEqual,
    copyFrame,
    runSimulationFrame,
    ReplayLog,
} from '../_rollback-shared/protocol.js';
import {
    nowMs,
    compareIds,
    integer,
    bytes,
    equalBytes,
    equalIds,
    hashBytes,
    ByteBuffer,
} from '../deterministic/utilities.js';
function copyLocalCommandState(state, inputSize, profile, executedSequence = 0) {
    if (!state || typeof state !== 'object') {
        throw new TypeError('localCommandState');
    }
    const SEQUENCE = integer(state.sequence, 'local command sequence', executedSequence);
    const LAST_INPUT = bytes(state.lastInput, 'local command lastInput');
    if (LAST_INPUT.length !== inputSize) {
        throw new RangeError('local command inputSize');
    }
    // Already captured commands can occupy every delayed slot as well as the
    // waiting queue. Importing them must not silently discard valid edge input.
    const MAX_COMMANDS =
        profile.maxPendingCommands * (profile.maxInputDelayTicks + profile.stateHistorySize + 2);
    if (!Array.isArray(state.commands) || state.commands.length > MAX_COMMANDS) {
        throw new RangeError('local command capacity');
    }
    const MAX_PAYLOAD = Math.min(profile.maxCommandBytes, CHUNK_SIZE - 1024 - inputSize - 6);
    const MAX_BYTES =
        profile.maxPendingCommands * MAX_PAYLOAD +
        (profile.maxInputDelayTicks + profile.stateHistorySize + 1) *
            (CHUNK_SIZE - 1024 - inputSize);
    let previous = executedSequence;
    let previousTick = -1;
    let size = 0;
    const COMMANDS = Array.from(state.commands, (command) => {
        const NEXT = integer(command?.sequence, 'local command order', 1, SEQUENCE);
        if (NEXT <= previous) {
            throw new RangeError('local command order');
        }
        const PAYLOAD = bytes(command.payload, 'local command payload');
        if (
            !PAYLOAD.length ||
            PAYLOAD.length > MAX_PAYLOAD ||
            (size += PAYLOAD.length) > MAX_BYTES
        ) {
            throw new RangeError('local command capacity');
        }
        const EXECUTE_TICK = integer(command.executeTick, 'reserved execution tick', 0, MAX_TICK);
        if (EXECUTE_TICK < previousTick) {
            throw new RangeError('reserved execution order');
        }
        previous = NEXT;
        previousTick = EXECUTE_TICK;
        return {
            sequence: NEXT,
            executeTick: EXECUTE_TICK,
            payload: PAYLOAD.slice(),
        };
    });
    let inputTick = -1;
    const FRAMES = state.inputs ?? [];
    if (
        !Array.isArray(FRAMES) ||
        FRAMES.length > profile.stateHistorySize * 4 + profile.maxInputDelayTicks + 1
    ) {
        throw new RangeError('reserved input capacity');
    }
    const INPUTS = FRAMES.map((frame) => {
        const TICK = integer(frame.tick, 'reserved input tick', 0, MAX_TICK),
            INPUT_LOCAL = bytes(frame.input);
        if (TICK <= inputTick || INPUT_LOCAL.length !== inputSize) {
            throw new RangeError('reserved input order/size');
        }
        inputTick = TICK;
        return {
            tick: TICK,
            input: INPUT_LOCAL.slice(),
        };
    });
    const SEALED_THROUGH = integer(
        state.sealedThrough ?? -1,
        'sealed input boundary',
        -1,
        MAX_TICK,
    );
    return {
        sequence: SEQUENCE,
        lastInput: LAST_INPUT.slice(),
        commands: COMMANDS,
        inputs: INPUTS,
        sealedThrough: SEALED_THROUGH,
        tickOffset: 0,
    };
}
function commandSequenceMap(players, initial) {
    if (initial === undefined) {
        return new Map(players.map((id) => [id, 0]));
    }
    if (
        !initial ||
        typeof initial !== 'object' ||
        Array.isArray(initial) ||
        Object.keys(initial).length !== players.length ||
        players.some((id) => !Object.hasOwn(initial, id))
    ) {
        throw new TypeError('initial command sequences roster');
    }
    return new Map(players.map((id) => [id, integer(initial[id], 'initial command sequence')]));
}
// Snapshot records share a command map until a command executes.
function executedSequences(previous, inputs) {
    let next = previous;
    for (let i = 0; i < inputs.length; i++) {
        const FRAME = inputs[i];
        for (let c = 0; c < FRAME.commands.length; c++) {
            if (next === previous) {
                next = new Map(previous);
            }
            next.set(
                FRAME.playerId,
                Math.max(next.get(FRAME.playerId), FRAME.commands[c].sequence),
            );
        }
    }
    return next;
}
// 비어 있는 명령·payload 목록은 고치지 않는 공유 값입니다.
const NO_COMMANDS = Object.freeze([]);
const NO_PAYLOADS = Object.freeze([]);
// 입력 보관 구간의 두 저장 주기와 구간 직전 복원점 하나를 예산에 반영한다.
function retainedStateLimit({
    mode,
    stateHistorySize,
    checksumInterval,
    confirmedSnapshotIntervalTicks,
}) {
    if (mode === 'lockstep') {
        return Math.ceil(stateHistorySize / checksumInterval) + 2;
    }
    // 세대 시작점, 주기 경계, 복구 시기 차이로 남은 이전 복원점을 포함한다.
    return Math.min(
        stateHistorySize,
        Math.ceil(stateHistorySize / confirmedSnapshotIntervalTicks) + 1,
    );
}
export function resolveSnapshotInterval(profile) {
    const PERIOD = profile.confirmedSnapshotIntervalTicks;
    if (profile.mode === 'lockstep') {
        if (PERIOD !== undefined) {
            throw new TypeError('confirmedSnapshotIntervalTicks requires rollback mode');
        }
        return undefined;
    }
    if (PERIOD !== undefined) {
        return integer(PERIOD, 'confirmedSnapshotIntervalTicks', 1, profile.stateHistorySize);
    }
    // 기본값은 체크섬 주기와 겹치도록 3 이하의 가장 큰 약수를 사용한다.
    for (let n = Math.min(3, profile.stateHistorySize); n > 1; n--) {
        if (profile.checksumInterval % n === 0) {
            return n;
        }
    }
    return 1;
}

// 경계 T−i 보유 여부를 비트 하나로 광고한다. 아직 확정되지 않은 상태는 넣지 않는다.
function advertised(mask, head, tick) {
    const DELTA = head - tick;
    return DELTA >= 0 && DELTA < mask.length * 8 && Boolean(mask[DELTA >>> 3] & (1 << (DELTA & 7)));
}
function readOffer(reader) {
    const SIZE = reader.u16();
    if (SIZE < 1 || SIZE > 1024) {
        throw new RangeError('checkpoint offer size');
    }
    const MASK = reader.raw(SIZE);
    if (!(MASK[0] & 1)) {
        throw new Error('missing offered checkpoint');
    }
    return MASK;
}
function writeOffer(writer, mask) {
    writer.u16(mask.length);
    writer.raw(mask);
}
function profileOf(profile) {
    const P = {
        ...defaults,
        ...profile,
    };
    for (const [KEY, MAX] of [
        ['inputSafetyMarginMs', 1000],
        ['inputJitterMultiplier', 8],
    ]) {
        if (!Number.isFinite(P[KEY]) || P[KEY] < 0 || P[KEY] > MAX) {
            throw new RangeError(KEY);
        }
    }
    if (!['configured', 'network'].includes(P.inputScheduling)) {
        throw new TypeError('inputScheduling');
    }
    if (!['rollback', 'lockstep'].includes(P.mode)) {
        throw new TypeError('session mode');
    }
    if (P.mode === 'lockstep') {
        P.rollbackWindowTicks = 0;
    }
    for (const FIELD of [
        'tickRate',
        'stateHistorySize',
        'checksumInterval',
        'maxCatchupSteps',
        'heartbeatMs',
        'adaptationIntervalMs',
        'maxSnapshotBytes',
        'maxHistoryBytes',
        'maxReplayBytes',
        'maxCommandBytes',
        'maxPendingCommands',
        'maxQueuedBytes',
        'recoveryTimeoutMs',
        'maxRecoveryAttempts',
        'peerInterruptMs',
        'peerTimeoutMs',
    ]) {
        integer(P[FIELD], FIELD, 1, 0x7fffffff);
    }
    for (const FIELD of [
        'baseInputDelayTicks',
        'minInputDelayTicks',
        'maxInputDelayTicks',
        'rollbackWindowTicks',
        'tickDriftThreshold',
    ]) {
        integer(P[FIELD], FIELD, 0, 65535);
    }
    if (
        P.minInputDelayTicks > P.baseInputDelayTicks ||
        P.baseInputDelayTicks > P.maxInputDelayTicks
    ) {
        throw new RangeError('input delay bounds');
    }
    if (P.peerTimeoutMs <= P.peerInterruptMs) {
        throw new RangeError('peerTimeoutMs must exceed peerInterruptMs');
    }
    if (P.stateHistorySize < P.rollbackWindowTicks + 2) {
        throw new RangeError('stateHistorySize must exceed rollback window by two');
    }
    if (P.mode === 'lockstep' && P.checksumInterval > P.stateHistorySize) {
        throw new RangeError('lockstep checksumInterval must fit input history window');
    }
    const INTERVAL = resolveSnapshotInterval(P);
    if (INTERVAL !== undefined) {
        P.confirmedSnapshotIntervalTicks = INTERVAL;
    }
    if (P.stateHistorySize > 8192) {
        throw new RangeError('stateHistorySize capacity (8192)');
    }
    if (
        P.tickRate > 240 ||
        P.maxCommandBytes > CHUNK_SIZE - 1024 ||
        P.maxSnapshotBytes > 64 * 1024 * 1024
    ) {
        throw new RangeError('profile size limit');
    }
    if (
        !['hold', 'neutral'].includes(P.predictionPolicy) &&
        typeof P.predictionPolicy !== 'function'
    ) {
        throw new TypeError('predictionPolicy');
    }
    if (!['none', 'hold', 'dilation'].includes(P.pacingPolicy) || P.stallPolicy !== 'wait') {
        throw new TypeError('pacing/stall policy');
    }
    return Object.freeze(P);
}
import { CheckpointHistory } from '../_rollback-shared/history.js';
import { replayTicks } from '../_rollback-shared/replay-ticks.js';
export function createSession(options) {
    return new RollbackSession(options);
}
// RoomSession's explicitly opted-in local single-player path has no peer,
// replay, recovery, or state-hash consumer. Keep this constructor internal to
// the public aggregate API so generic RollbackSession defaults don't change.
export function createLocalFastPathSession(options) {
    return new RollbackSession(options, undefined, true);
}
// RoomSession owns optional multi-peer snapshot selection. Not a public Core option.
export function delegateRoomRecovery(session, selectBoundary) {
    session._roomRecovery = selectBoundary;
}
// RoomSession이 세대를 닫을 때 경계 뒤 확정 틱을 빼고 리플레이를 내보냅니다. 공개 옵션이 아닙니다.
export function exportReplayThrough(session, ticks) {
    return session._exportReplay(ticks);
}
// RoomSession이 패킷 헤더의 예약 u16에 방 세대를 직접 쓰고 받게 합니다(전송마다 복사하지 않도록). 공개 옵션이 아닙니다.
export function setWireTag(session, tag) {
    session._wireTag = integer(tag, 'wire tag', 0, 0xffff);
}
// Module-private, consume-once handoff. Public options cannot supply a trusted
// checkpoint or bypass the normal initial save/hash path.
const BOUNDARIES = new WeakMap();
export function createSessionFromBoundary(options, state, hash) {
    const TOKEN = {};
    BOUNDARIES.set(TOKEN, {
        adapter: options.adapter,
        state,
        hash,
    });
    return new RollbackSession(options, TOKEN);
}
export class RollbackSession {
    constructor(
        {
            players,
            localPlayerId,
            sessionId,
            simulationVersion,
            seed = 1,
            inputSize,
            profile = profiles.action,
            snapshotTickOffset = 0,
            adapter,
            authorityPlayerId,
            onEvent = () => {},
            recordReplay = true,
            clock = nowMs,
            localCommandState,
            initialCommandSequences,
        } = {},
        boundaryToken,
        localFastPath = false,
    ) {
        if (
            !Array.isArray(players) ||
            players.length < 1 ||
            players.length > 8 ||
            players.some((p) => typeof p !== 'string' || !p.length || p.length > 128) ||
            new Set(players).size !== players.length
        ) {
            throw new TypeError('fixed player roster (1..8 unique IDs)');
        }
        this.players = Object.freeze([...players].sort(compareIds));
        if (!this.players.includes(localPlayerId)) {
            throw new TypeError('localPlayerId');
        }
        // 외부 문자열 ID는 등록 때 한 번 정렬된 roster 번호로 바꿔, 틱 경로의 입력 표는 번호로 찾습니다.
        this._playerIndex = new Map(this.players.map((id, index) => [id, index]));
        this._local = this._playerIndex.get(localPlayerId);
        this._wireTag = 0;
        if (
            typeof sessionId !== 'string' ||
            !sessionId.length ||
            sessionId.length > 128 ||
            typeof simulationVersion !== 'string' ||
            !simulationVersion.length ||
            simulationVersion.length > 128
        ) {
            throw new TypeError('sessionId/simulationVersion');
        }
        if (
            !adapter ||
            ['saveInto', 'load', 'step', 'validateSnapshot'].some(
                (n) => typeof adapter[n] !== 'function',
            )
        ) {
            throw new TypeError('Simulation Adapter must save, load, step, validateSnapshot');
        }
        this.localPlayerId = localPlayerId;
        this.sessionId = sessionId;
        this.simulationVersion = simulationVersion;
        this.seed = integer(seed, 'seed');
        this.inputSize = integer(inputSize, 'inputSize', 1, 1024);
        if (typeof clock !== 'function') {
            throw new TypeError('monotonic runtime clock');
        }
        this._clock = clock;
        this.profile = profileOf(profile);
        this._interval = this.profile.confirmedSnapshotIntervalTicks;
        this._snapshotTickOffset = this._interval
            ? integer(snapshotTickOffset, 'snapshotTickOffset', 0, MAX_TICK)
            : 0;
        this.adapter = adapter;
        this.onEvent = onEvent;
        this.localFastPath = localFastPath;
        if (
            localFastPath &&
            (this.players.length !== 1 || this.profile.mode !== 'lockstep' || boundaryToken)
        ) {
            throw new TypeError(
                'local fast path requires one-player lockstep without a recovery boundary',
            );
        }
        this.authorityPlayerId = authorityPlayerId ?? this.players[0];
        if (!this.players.includes(this.authorityPlayerId)) {
            throw new TypeError('authorityPlayerId');
        }
        this._tick = 0;
        this._inputDelay =
            this.profile.inputScheduling === 'network'
                ? this.profile.minInputDelayTicks
                : this.profile.baseInputDelayTicks;
        this._requestedInputDelay = this._inputDelay;
        this.closed = false;
        this._failure = null;
        this._history = this.localFastPath ? null : this._newHistory();
        this._inputWriter = this.localFastPath
            ? null
            : new Writer(CHUNK_SIZE * this.players.length);
        // adapter.saveInto가 매번 쓰는 버퍼. 보관할 때만 정확한 크기로 복사합니다.
        this._snapshotBuffer = new ByteBuffer();
        this._inputs = this.players.map(() => new Map());
        this._through = this.players.map(() => -1);
        // _used·_inputs는 tick 오름차순으로만 지우므로, 이미 지운 아래 경계를 기억해 전체 순회를 피합니다.
        this._usedPruned = 0;
        this._inputsPruned = this.players.map(() => 0);
        this._used = new Map();
        this._peers = new Map();
        this._pendingCommands = [];
        this._commandSequences = commandSequenceMap(this.players, initialCommandSequences);
        this._commandSequence = this._commandSequences.get(localPlayerId);
        this._sequence = 0;
        this._captureTick = -1;
        this._lastLocalInput = new Uint8Array(this.inputSize);
        this._localCapture = null;
        this._localCaptureSequence = 0;
        this._localReservations = new Map();
        this._reservationRevision = 0;
        this._localCaptures = [];
        this._localExecutedInput = null;
        let carriedInputs = [];
        let carriedThrough = -1;
        if (localCommandState !== undefined) {
            const CARRIED = copyLocalCommandState(
                localCommandState,
                this.inputSize,
                this.profile,
                this._commandSequence,
            );
            this._commandSequence = CARRIED.sequence;
            this._lastLocalInput = CARRIED.lastInput;
            this._pendingCommands = CARRIED.commands;
            carriedInputs = CARRIED.inputs;
            carriedThrough = CARRIED.sealedThrough;
            integer(
                carriedThrough,
                'sealed input horizon',
                -1,
                this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks,
            );
            for (let tick = 0; tick <= carriedThrough; tick++) {
                if (carriedInputs[tick]?.tick !== tick) {
                    throw new RangeError('missing sealed input');
                }
            }
        }
        this._rollbackFrom = Infinity;
        this._replaying = false;
        this._inputHash = 2166136261;
        this._lastHashTick = -1;
        this._nextTransfer = 0;
        this._recoveryAttempts = 0;
        this._incomingSnapshot = null;
        this._requestedRecovery = null;
        this._lastAdaptation = null;
        this._stableWindows = 0;
        this._pace = 1;
        this._window = {
            advances: 0,
            received: 0,
            late: 0,
            depth: 0,
            rollback: 0,
            stall: 0,
            cost: 0,
            costSamples: 0,
        };
        this._metrics = {
            rollbacks: 0,
            resimulatedTicks: 0,
            maxRollbackDepth: 0,
            stalls: 0,
            holds: 0,
            recoveries: 0,
            rejectedSnapshots: 0,
            rejectedPackets: 0,
            sentBytes: 0,
            receivedBytes: 0,
            predictedTicks: 0,
            hashMismatches: 0,
            latestResimulationMs: 0,
            smoothedRTT: 0,
            jitter: 0,
            lateInputRate: 0,
            rollbackFrequency: 0,
            stallFrequency: 0,
            resimulationCostMs: 0,
            stateHashComputations: 0,
            hashedStateBytes: 0,
            snapshotSaves: 0,
            serializedSnapshotBytes: 0,
            inputReservations: 0,
            inputReservationSentBytes: 0,
            inputReservationReceivedBytes: 0,
        };
        this._recordReplay = recordReplay;
        // 방 세대 경계가 이미 기록한 틱보다 앞이면(경계 뒤까지 확정된 peer) 그 경계로 잘라 내보냅니다.
        // 경계는 현재 tick에서 stateHistorySize 안이므로 그만큼의 틱 시작 위치를 링 버퍼에 둡니다.
        this._replay = new ReplayLog(this.players, 256, this.profile.stateHistorySize + 1);
        this._replayBytes = 0;
        this._replayFinalHash = undefined;
        const BOUNDARY = BOUNDARIES.get(boundaryToken);
        if (BOUNDARY) {
            BOUNDARIES.delete(boundaryToken);
        }
        if (BOUNDARY && BOUNDARY.adapter !== adapter) {
            throw new Error('initial boundary adapter');
        }
        if (this.localFastPath) {
            // A local single-player session has no handshake, checksum, or automatic
            // recovery consumer. The game's adapter remains available to its owner for
            // explicit saves and restores. An opted-in replay keeps one initial save.
            this._initialState = recordReplay ? this._save() : null;
            this._currentState = null;
            this._hello = null;
        } else {
            const INITIAL = BOUNDARY ? BOUNDARY.state : this._save();
            if (!INITIAL.length || INITIAL.length > this.profile.maxSnapshotBytes) {
                throw new RangeError('snapshot size');
            }
            const REQUIRED_BYTES = INITIAL.length * retainedStateLimit(this.profile);
            if (REQUIRED_BYTES > this.profile.maxHistoryBytes) {
                throw Object.assign(
                    new RangeError('initial snapshot cannot fill retained history byte budget'),
                    {
                        code: 'history-capacity',
                        snapshotBytes: INITIAL.length,
                        requiredBytes: REQUIRED_BYTES,
                        maxHistoryBytes: this.profile.maxHistoryBytes,
                    },
                );
            }
            this._initialState = BOUNDARY ? INITIAL : INITIAL.slice();
            const INITIAL_RECORD = {
                tick: 0,
                bytes: INITIAL,
                inputHash: this._inputHash,
                commandSequences: this._commandSequences,
                ...(BOUNDARY
                    ? {
                          hash: BOUNDARY.hash,
                      }
                    : {}),
            };
            this._history.put(INITIAL_RECORD);
            this._currentState = INITIAL_RECORD;
            this._hello = encoder.encode(
                JSON.stringify({
                    protocol: PROTOCOL_VERSION,
                    library: VERSION,
                    sessionId,
                    simulationVersion,
                    seed,
                    players: this.players,
                    tickRate: this.profile.tickRate,
                    inputSize,
                    authorityPlayerId: this.authorityPlayerId,
                    mode: this.profile.mode,
                    baseInputDelayTicks:
                        this.profile.mode === 'lockstep' ? this.profile.baseInputDelayTicks : null,
                    checksumInterval: this.profile.checksumInterval,
                    ...(this._interval
                        ? {
                              confirmedSnapshotIntervalTicks: this._interval,
                              snapshotTickOffset: this._snapshotTickOffset,
                          }
                        : {}),
                    initialHash: this._stateHash(INITIAL_RECORD),
                }),
            );
        }
        // 내부에서 고치지 않는 중립 입력. 어댑터·외부에는 항상 복사본이 나갑니다.
        this._neutral = new Uint8Array(this.inputSize);
        const NEUTRAL = this._neutral;
        if (localCommandState) {
            for (const ENTRY of carriedInputs) {
                this._localReservations.set(ENTRY.tick, {
                    tick: ENTRY.tick,
                    input: bytes(ENTRY.input).slice(),
                    commands: [],
                    revision: ++this._reservationRevision,
                    packet: null,
                });
            }
            for (const COMMAND of this._pendingCommands) {
                if (!this._localReservations.has(COMMAND.executeTick)) {
                    this._localReservations.set(COMMAND.executeTick, {
                        tick: COMMAND.executeTick,
                        input: this._lastLocalInput.slice(),
                        commands: [],
                        revision: ++this._reservationRevision,
                        packet: null,
                    });
                }
                this._localReservations.get(COMMAND.executeTick).commands.push(COMMAND);
            }
        }
        for (let t = 0; t <= Math.max(this.inputDelay - 1, carriedThrough); t++) {
            this._sealLocal(t, NEUTRAL);
        }
    }
    get tick() {
        return this._tick;
    }
    get inputDelay() {
        return this._inputDelay;
    }
    get confirmedTick() {
        let min = this._through[0];
        for (let i = 1; i < this._through.length; i++) {
            if (this._through[i] < min) {
                min = this._through[i];
            }
        }
        return min;
    }
    get confirmedBoundary() {
        return Math.min(this.tick, this.confirmedTick + 1);
    }
    /** Detached metadata about immutable local captures, not a simulation snapshot. */
    get localInputState() {
        const FRAME = this._localCapture;
        return {
            epoch: 0,
            baseTick: 0,
            tick: this.tick,
            confirmedTick: Math.min(this.tick - 1, this.confirmedTick),
            inputDelay: this.inputDelay,
            commandSequence: this._commandSequence,
            executedInput: this._localExecutedInput?.slice() ?? null,
            replayInput:
                (
                    this._inputs[this._local].get(this.tick)?.input ?? this._localExecutedInput
                )?.slice() ?? null,
            executedCommandSequence:
                this.profile.mode === 'lockstep'
                    ? this._commandSequences.get(this.localPlayerId)
                    : null,
            captures: this._localCaptures.map((c) => ({
                ...c,
                input: c.input.slice(),
                commands: c.commands.map((command) => ({
                    ...command,
                    payload: command.payload.slice(),
                })),
            })),
            capture: FRAME
                ? {
                      ...FRAME,
                      input: FRAME.input.slice(),
                      commands: FRAME.commands.map((c) => ({
                          ...c,
                          payload: c.payload.slice(),
                      })),
                  }
                : null,
        };
    }
    /** 마지막으로 봉인한 로컬 capture의 sequence. 새 capture가 있는지 객체를 만들지 않고 확인합니다. */
    get localCaptureSequence() {
        return this._localCaptureSequence;
    }
    /**
     * sequence가 `afterSequence`보다 큰 보관 capture를 `out`에 채워 돌려줍니다(`out`은 먼저 비움).
     * 항목은 localInputState.captures와 같은 모양의 소유 복사본입니다.
     */
    readLocalCaptures(afterSequence, out) {
        out.length = 0;
        const CAPTURES = this._localCaptures;
        for (let i = 0; i < CAPTURES.length; i++) {
            const C = CAPTURES[i];
            if (C.sequence <= afterSequence) {
                continue;
            }
            const COMMANDS = new Array(C.commands.length);
            for (let c = 0; c < C.commands.length; c++) {
                COMMANDS[c] = { ...C.commands[c], payload: C.commands[c].payload.slice() };
            }
            out.push({ ...C, input: C.input.slice(), commands: COMMANDS });
        }
        return out;
    }
    get resimulating() {
        return this._replaying || this._rollbackFrom !== Infinity;
    }
    get failure() {
        return this._failure;
    }
    get requestedInputDelay() {
        return this._requestedInputDelay;
    }
    get ready() {
        if (this.closed || this._failure) {
            return false;
        }
        for (let i = 0; i < this.players.length; i++) {
            if (i === this._local) {
                continue;
            }
            const PEER = this._peers.get(this.players[i]);
            if (!PEER?.ready || PEER.connectionState !== 'connected') {
                return false;
            }
        }
        return true;
    }
    get status() {
        if (this.closed) {
            return 'closed';
        }
        if (this._failure) {
            return 'failed';
        }
        const CONNECTION = this._worstConnection();
        if (CONNECTION) {
            return CONNECTION;
        }
        if (!this.ready) {
            return 'synchronizing';
        }
        if (this._requestedRecovery) {
            return 'recovering';
        }
        return this.resimulating ? 'resimulating' : 'running';
    }
    /** 'disconnected', 'interrupted' 순으로 가장 나쁜 peer 연결 상태, 없으면 null. */
    _worstConnection() {
        let interrupted = false;
        for (const PEER of this._peers.values()) {
            if (PEER.connectionState === 'disconnected') {
                return 'disconnected';
            }
            if (PEER.connectionState === 'interrupted') {
                interrupted = true;
            }
        }
        return interrupted ? 'interrupted' : null;
    }
    getPeerState(peerId) {
        const PEER = this._peers.get(peerId);
        if (!PEER) {
            return undefined;
        }
        return Object.freeze({
            peerId,
            state: PEER.connectionState,
            handshakeComplete: PEER.ready,
            lastReceivedAt: PEER.lastReceivedAt,
            simTick: PEER.tick,
            confirmedInputTick: PEER.confirmed,
            ackTick: PEER.ack,
            rtt: PEER.rtt,
            jitter: PEER.jitter,
        });
    }
    /** Current scheduling multiplier without allocating a diagnostic metrics snapshot. */
    get pace() {
        return this._pace;
    }
    get metrics() {
        return {
            ...this._metrics,
            inputDelay: this.inputDelay,
            requestedInputDelay: this.requestedInputDelay,
            confirmedTick: this.confirmedTick,
            tick: this.tick,
            pace: this._pace,
            retainedSnapshotBytes: this._history?.byteLength ?? 0,
        };
    }
    _newHistory() {
        return new CheckpointHistory(this.profile.stateHistorySize, this.profile.maxHistoryBytes);
    }
    _boundaryAtOrBefore(tick, interval) {
        return tick - ((tick + this._snapshotTickOffset) % interval);
    }
    // 정상 진행에서만 N틱 격자에 임시 저장한다. 확정 경계가 따라오면 같은 객체가
    // 그대로 유효해진다. 입력이 일치할 때 저장을 위해 월드를 되감지 않는다.
    _checkpointDue(tick) {
        return (
            (tick + this._snapshotTickOffset) %
                (this._interval ?? this.profile.checksumInterval) ===
            0
        );
    }
    _repairTick(from, target) {
        const THROUGH = Math.min(target, this.confirmedTick + 1);
        const CHECK = this._boundaryAtOrBefore(THROUGH, this.profile.checksumInterval);
        const PREFERRED = CHECK > 0 ? this._boundaryAtOrBefore(CHECK, this._interval) : 0;
        const REPAIR =
            PREFERRED > from ? PREFERRED : this._boundaryAtOrBefore(THROUGH, this._interval);
        return REPAIR > from ? REPAIR : -1;
    }
    _baseAt(tick) {
        return this._history.atOrBefore(tick);
    }
    _checkpointOffer(tick) {
        const MASK = new Uint8Array(
            Math.ceil(Math.min(tick + 1, this.profile.stateHistorySize) / 8),
        );
        for (const STATE of this._history.slots) {
            const DELTA = tick - STATE.tick;
            if (DELTA >= 0 && DELTA < this.profile.stateHistorySize) {
                MASK[DELTA >>> 3] |= 1 << (DELTA & 7);
            }
        }
        return MASK;
    }
    _commonCheckpoint(head, mask) {
        let result;
        for (const STATE of this._history.slots) {
            if (
                STATE.tick <= this.confirmedBoundary &&
                (!result || STATE.tick > result.tick) &&
                advertised(mask, head, STATE.tick)
            ) {
                result = STATE;
            }
        }
        return result;
    }
    // 저장하지 않은 틱의 명시적 조회나 오류 복원에만 사용한다. 현재 새로 들어온
    // 입력으로 다시 예측하지 않고 실제로 실행했던 입력을 사용한다.
    _restoreUsed(base, tick) {
        this.adapter.load(base.bytes.slice(), { maintenance: true });
        for (let t = base.tick; t < tick; t++) {
            const INPUTS = this._used.get(t);
            if (!INPUTS) {
                throw new Error('reconstruction input expired');
            }
            runSimulationFrame(this.adapter, {
                tick: t,
                tickRate: this.profile.tickRate,
                inputs: INPUTS,
                resimulating: true,
                recovering: true,
                maintenance: true,
            });
        }
    }
    _materialize(tick) {
        const BASE = this._history.atOrBefore(tick);
        if (!BASE || tick > this.tick || !Number.isSafeInteger(tick)) {
            return undefined;
        }
        const ORIGINAL = this._save();
        this._replaying = true;
        try {
            this._restoreUsed(BASE, tick);
            return { tick, bytes: this._save() };
        } finally {
            this._restoreAfterQuery(ORIGINAL);
        }
    }
    _restoreAfterQuery(original) {
        try {
            this.adapter.load(original, { maintenance: true });
        } catch (error) {
            this._fail('fatal', { error, restoreUnavailable: true });
            throw error;
        } finally {
            this._replaying = false;
        }
    }
    _stateAt(tick) {
        if (this.localFastPath) {
            return undefined;
        }
        const RETAINED = this._history.get(tick);
        if (RETAINED) {
            return RETAINED;
        }
        if (this._interval && !this.resimulating && !this._failure && tick !== this.tick) {
            return this._materialize(tick);
        }
        if (tick !== this.tick || this.resimulating) {
            return undefined;
        }
        if (this._currentState?.tick === tick) {
            return this._currentState;
        }
        if (this._failure?.type === 'fatal') {
            return undefined;
        }
        if (this._currentState?.tick !== tick) {
            this._currentState = {
                tick,
                bytes: this._save(),
                inputHash: this._inputHash,
                commandSequences: this._commandSequences,
            };
        }
        return this._currentState;
    }
    _stateHash(state) {
        if (!state) {
            return undefined;
        }
        if (state.hash === undefined) {
            state.hash = hashBytes(state.bytes);
            this._metrics.stateHashComputations++;
            this._metrics.hashedStateBytes += state.bytes.length;
        }
        return state.hash;
    }
    _hashInputFrame(tick, inputs, previousHash) {
        const W = this._inputWriter.reset();
        W.u32(tick);
        for (let i = 0; i < inputs.length; i++) {
            const F = inputs[i];
            W.raw(F.input);
            W.u16(F.commands.length);
            for (let c = 0; c < F.commands.length; c++) {
                const C = F.commands[c];
                W.u32(C.sequence);
                W.u16(C.payload.length);
                W.raw(C.payload);
            }
        }
        // hashBytes(W.usedBytes(), previousHash)와 같은 FNV-1a를 보기 객체 없이 계산합니다.
        const DATA = W.data,
            END = W.offset;
        let h = previousHash >>> 0;
        for (let i = 0; i < END; i++) {
            h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
        }
        return h;
    }
    _event(type, detail = {}) {
        try {
            this.onEvent({
                type,
                tick: this.tick,
                ...detail,
            });
        } catch {
            /* Observers cannot change the protocol. */
        }
    }
    _fail(type, detail = {}) {
        if (this._failure || this.closed) {
            return;
        }
        this._failure = Object.freeze({
            type,
            ...detail,
        });
        this._event(type, detail);
    }
    _peerTransition(peer, state, type, detail = {}) {
        if (peer.connectionState === state) {
            return;
        }
        const PREVIOUS = peer.connectionState;
        peer.connectionState = state;
        if (type) {
            this._event(type, {
                peerId: peer.id,
                previous: PREVIOUS,
                state,
                ...detail,
            });
        }
    }
    _transportStatus(peer, state) {
        const VALUE = typeof state === 'string' ? state : state?.state;
        peer.transportState = VALUE;
        if (VALUE === 'closed' || VALUE === 'failed') {
            this._peerTransition(peer, 'disconnected', 'peer-disconnected', {
                reason: 'transport-' + VALUE,
            });
        } else if (VALUE === 'interrupted') {
            this._peerTransition(peer, 'interrupted', 'peer-interrupted', {
                reason: 'transport-interrupted',
            });
        }
        // An open channel still needs a fresh, valid protocol packet to resume.
    }
    _peerAlive(peer, sequence, now) {
        if (peer.transportState === 'closed' || peer.transportState === 'failed') {
            return;
        }
        const DELTA =
            peer.lastReceivedSequence === null ? 1 : (sequence - peer.lastReceivedSequence) >>> 0;
        if (DELTA === 0 || DELTA >= 0x80000000) {
            return;
        }
        peer.lastReceivedSequence = sequence;
        peer.lastReceivedAt = now;
        this._peerTransition(
            peer,
            'connected',
            peer.connectionState === 'connecting' ? null : 'peer-resumed',
        );
    }
    _peerLiveness(peer, now) {
        if (peer.transportState === 'closed' || peer.transportState === 'failed') {
            return;
        }
        const SILENCE = Math.max(0, now - peer.lastReceivedAt);
        if (SILENCE >= this.profile.peerTimeoutMs) {
            this._peerTransition(peer, 'disconnected', 'peer-timeout', {
                silenceMs: SILENCE,
            });
        } else if (
            SILENCE >= this.profile.peerInterruptMs &&
            peer.connectionState !== 'disconnected' &&
            // A peer that has not sent a valid packet yet is still joining, not interrupted.
            peer.connectionState !== 'connecting'
        ) {
            this._peerTransition(peer, 'interrupted', 'peer-interrupted', {
                reason: 'silence',
                silenceMs: SILENCE,
            });
        }
    }
    /** 보관할 snapshot 복사본. */
    _save() {
        this._saveView();
        return this._snapshotBuffer.take();
    }
    /** hash·비교에만 쓰는 snapshot 보기. 다음 저장 전까지만 유효합니다. */
    _saveView() {
        const BUFFER = this._snapshotBuffer.reset();
        this.adapter.saveInto(BUFFER);
        const STATE = BUFFER.view();
        if (!STATE.length || STATE.length > this.profile.maxSnapshotBytes) {
            throw new RangeError('snapshot size');
        }
        this._metrics.snapshotSaves++;
        this._metrics.serializedSnapshotBytes += STATE.length;
        return STATE;
    }
    _nextSequence() {
        this._sequence = (this._sequence + 1) >>> 0;
        return this._sequence;
    }
    attachTransport(peerId, transport) {
        if (this.localFastPath) {
            throw new Error('transport unavailable in local fast path');
        }
        if (this.closed) {
            throw new Error('session closed');
        }
        if (this._failure) {
            throw new Error('session failed: ' + this._failure.type);
        }
        if (
            peerId === this.localPlayerId ||
            !this.players.includes(peerId) ||
            this._peers.has(peerId)
        ) {
            throw new TypeError('peerId already attached or outside roster');
        }
        if (typeof transport?.send !== 'function' || typeof transport.subscribe !== 'function') {
            throw new TypeError('Transport capability: send and subscribe');
        }
        const PEER = {
            id: peerId,
            index: this._playerIndex.get(peerId),
            transport,
            ready: false,
            ack: -1,
            tick: 0,
            confirmed: -1,
            clockSequence: null,
            clockAt: 0,
            lastSent: -Infinity,
            lastHello: -Infinity,
            pendingPings: new Map(),
            echo: 0,
            rtt: 0,
            jitter: 0,
            hashes: new Map(),
            controls: [],
            queuedBytes: 0,
            lastHashQueued: 0,
            lastCompared: 0,
            unsubscribe: null,
            unsubscribeStatus: null,
            connectionState: 'connecting',
            transportState: undefined,
            lastReceivedAt: this._clock(),
            lastReceivedSequence: null,
        };
        this._peers.set(peerId, PEER);
        let detached = false;
        const CURRENT = () => !this.closed && !detached && this._peers.get(peerId) === PEER;
        PEER.detach = () => {
            if (detached) {
                return;
            }
            detached = true;
            if (this._peers.get(peerId) === PEER) {
                this._peers.delete(peerId);
            }
            // Clear first so reentrant cleanup and close never unsubscribe twice.
            const UNSUBSCRIBE = PEER.unsubscribe,
                UNSUBSCRIBE_STATUS = PEER.unsubscribeStatus;
            PEER.unsubscribe = PEER.unsubscribeStatus = null;
            try {
                UNSUBSCRIBE?.();
            } finally {
                UNSUBSCRIBE_STATUS?.();
            }
        };
        PEER.unsubscribe = transport.subscribe((data) => {
            if (CURRENT()) {
                this.receive(peerId, data);
            }
        });
        PEER.unsubscribeStatus = transport.subscribeStatus?.((state) => {
            if (CURRENT()) {
                this._transportStatus(PEER, state);
            }
        });
        if (transport.state) {
            this._transportStatus(PEER, transport.state);
        }
        this._sendHello(PEER, this._clock());
        return PEER.detach;
    }
    _send(peer, data) {
        try {
            if (peer.transport.send(data) === false) {
                return false;
            }
            this._metrics.sentBytes += data.length;
            return true;
        } catch (error) {
            this._event('transport-error', {
                peerId: peer.id,
                error,
            });
            return false;
        }
    }
    _sendHello(peer, now) {
        const W = beginPacket(TYPE.HELLO, this._nextSequence(), this._wireTag);
        W.raw(this._hello);
        if (this._send(peer, W.finish())) {
            peer.lastHello = now;
        }
    }
    _queue(peer, data) {
        if (peer.queuedBytes + data.length > this.profile.maxQueuedBytes) {
            return false;
        }
        peer.controls.push(data);
        peer.queuedBytes += data.length;
        return true;
    }
    _commitLocal(tick, input, commands) {
        integer(tick, 'session tick limit', 0, MAX_TICK);
        const FRAME = {
            input,
            commands,
        };
        const MAP = this._inputs[this._local];
        if (MAP.has(tick)) {
            throw new Error('committed input is immutable');
        }
        MAP.set(tick, FRAME);
        this._through[this._local] = tick;
    }
    queueCommand(payload) {
        return this.submitInput(this._lastLocalInput, {
            commands: [payload],
        }).commandSequences[0];
    }
    _schedulingDelay(now = this._clock(), details) {
        if (this.profile.inputScheduling !== 'network') {
            return this.inputDelay;
        }
        const RATE = this.profile.tickRate / 1000;
        let delay = this.profile.minInputDelayTicks;
        for (const PEER of this._peers.values()) {
            if (PEER.ready) {
                const ONE_WAY_MS = PEER.rtt / 2,
                    JITTER_MARGIN_MS = (PEER.jitter / 2) * this.profile.inputJitterMultiplier;
                const LEAD =
                    (ONE_WAY_MS + JITTER_MARGIN_MS + this.profile.inputSafetyMarginMs) * RATE;
                const AGE =
                    PEER.clockSequence === null
                        ? 0
                        : Math.min(Math.max(0, now - PEER.clockAt), this.profile.heartbeatMs * 2) *
                          RATE;
                const REMOTE_TICK =
                    PEER.clockSequence === null
                        ? this.tick
                        : PEER.tick + AGE + (PEER.rtt / 2) * RATE;
                const PEER_LEAD_TICKS = Math.ceil(Math.floor(REMOTE_TICK) + LEAD - this.tick);
                delay = Math.max(delay, Math.ceil(LEAD), PEER_LEAD_TICKS);
                details?.push({
                    peerId: PEER.id,
                    rttMs: PEER.rtt,
                    oneWayMs: ONE_WAY_MS,
                    rttJitterMs: PEER.jitter,
                    jitterMarginMs: JITTER_MARGIN_MS,
                    safetyMarginMs: this.profile.inputSafetyMarginMs,
                    reportedTick: PEER.tick,
                    reportAgeMs: AGE / RATE,
                    estimatedPeerTick: REMOTE_TICK,
                    integerPeerTick: Math.floor(REMOTE_TICK),
                    leadTicks: LEAD,
                    peerLeadTicks: PEER_LEAD_TICKS,
                });
            }
        }
        return Math.min(this.profile.maxInputDelayTicks, delay);
    }
    /** Reserve execution ticks at the event boundary; frame sealing cannot move them. */
    submitInput(input, { commands = [] } = {}) {
        return this._submit(input, commands, true);
    }
    /** 가장 늦은 로컬 예약 틱, 없으면 fallback. */
    _lastReservedTick(fallback) {
        let max = fallback;
        for (const TICK of this._localReservations.keys()) {
            if (TICK > max) {
                max = TICK;
            }
        }
        return max;
    }
    // receipt가 false면 바뀌지 않은 입력에 영수증 객체를 만들지 않습니다(틱마다 부르는 _capture 경로).
    _submit(input, commands, receipt) {
        if (this.closed || this._failure) {
            throw new Error('session unavailable');
        }
        const HELD = bytes(input);
        if (HELD.length !== this.inputSize) {
            throw new RangeError('inputSize');
        }
        if (
            !Array.isArray(commands) ||
            (commands.length > 0 &&
                this._pendingCommands.length + commands.length > this.profile.maxPendingCommands)
        ) {
            throw new RangeError('command capacity');
        }
        const PAYLOADS = !commands.length
            ? NO_PAYLOADS
            : commands.map((payload) => {
                  const VALUE = bytes(payload);
                  if (
                      !VALUE.length ||
                      VALUE.length >
                          Math.min(
                              this.profile.maxCommandBytes,
                              CHUNK_SIZE - 1024 - this.inputSize - 6,
                          )
                  ) {
                      throw new RangeError('command capacity');
                  }
                  return VALUE.slice();
              });
        integer(this._commandSequence + PAYLOADS.length, 'command sequence');
        const CHANGED = PAYLOADS.length > 0 || !equalBytes(HELD, this._lastLocalInput);
        const SCHEDULE = CHANGED
            ? {
                  policy: this.profile.inputScheduling,
                  localTick: this.tick,
                  nextOpenTick: this._through[this._local] + 1,
                  lastReservedTick: this._lastReservedTick(-1),
                  peers: [],
              }
            : undefined;
        const DELAY = this._schedulingDelay(this._clock(), SCHEDULE?.peers);
        if (SCHEDULE) {
            SCHEDULE.delayTicks = DELAY;
        }
        if (this.profile.inputScheduling === 'network') {
            this._requestedInputDelay = DELAY;
            if (DELAY !== this.inputDelay) {
                this._applyInputDelay(DELAY);
            }
        }
        const TICK = integer(
            Math.max(
                this.tick + DELAY,
                this._through[this._local] + 1,
                this._lastReservedTick(-Infinity),
            ),
            'input reservation tick',
            0,
            MAX_TICK,
        );
        if (!CHANGED) {
            if (!receipt) {
                return undefined;
            }
            return {
                status: 'unchanged',
                tick: this.tick,
                executeTick: TICK,
                commandSequences: [],
                commands: [],
            };
        }
        // Allocate the whole request before publishing it, including overflow slots.
        const UPDATES = new Map(),
            SCHEDULED = [];
        const FRAME_AT = (t) => {
            if (!UPDATES.has(t)) {
                const PRIOR = this._localReservations.get(t);
                UPDATES.set(t, {
                    tick: t,
                    input: HELD.slice(),
                    commands: PRIOR?.commands.slice() ?? [],
                    schedule: {
                        ...SCHEDULE,
                        executeTick: t,
                    },
                });
            }
            return UPDATES.get(t);
        };
        FRAME_AT(TICK);
        let target = TICK;
        let sequence = this._commandSequence;
        for (const PAYLOAD of PAYLOADS) {
            let frame = FRAME_AT(target);
            while (
                frame.commands.length >= this.profile.maxPendingCommands ||
                frame.commands.reduce((n, c) => n + c.payload.length + 6, 0) + PAYLOAD.length + 6 >
                    CHUNK_SIZE - 1024 - this.inputSize
            ) {
                target = integer(
                    target + 1,
                    'command reservation horizon',
                    0,
                    Math.min(
                        MAX_TICK,
                        this.tick +
                            this.profile.stateHistorySize * 4 +
                            this.profile.maxInputDelayTicks,
                    ),
                );
                frame = FRAME_AT(target);
            }
            const COMMAND = {
                sequence: ++sequence,
                executeTick: target,
                payload: PAYLOAD,
            };
            frame.commands.push(COMMAND);
            SCHEDULED.push(COMMAND);
        }
        this._commandSequence = sequence;
        this._lastLocalInput = HELD.slice();
        this._pendingCommands.push(...SCHEDULED);
        for (const FRAME of UPDATES.values()) {
            this._publishReservation(FRAME);
        }
        return {
            status: 'submitted',
            tick: this.tick,
            executeTick: TICK,
            commandSequences: SCHEDULED.map((c) => c.sequence),
            commands: SCHEDULED.map(({ sequence, executeTick }) => ({
                sequence,
                executeTick,
            })),
        };
    }
    _publishReservation(frame) {
        frame.revision = integer(
            ++this._reservationRevision,
            'input reservation revision',
            1,
            MAX_TICK,
        );
        frame.packet = null;
        this._localReservations.set(frame.tick, frame);
        this._metrics.inputReservations++;
        for (const PEER of this._peers.values()) {
            if (PEER.ready) {
                this._sendReservation(PEER, frame, this._clock());
            }
        }
        this._event('input-submitted', {
            executeTick: frame.tick,
            revision: frame.revision,
            schedule: frame.schedule,
            commands: frame.commands.map(({ sequence, executeTick }) => ({
                sequence,
                executeTick,
            })),
        });
    }
    _sendReservation(peer, frame, now) {
        if ((peer.reservationAcks?.get(frame.tick) ?? 0) >= frame.revision) {
            return;
        }
        if (!frame.packet) {
            const W = beginPacket(TYPE.INPUT_RESERVATION, this._nextSequence(), this._wireTag);
            W.u32(frame.tick);
            W.u32(frame.revision);
            W.u16(this.inputSize);
            W.raw(frame.input);
            W.u16(frame.commands.length);
            for (let i = 0; i < frame.commands.length; i++) {
                const COMMAND = frame.commands[i];
                W.u32(COMMAND.sequence);
                W.u16(COMMAND.payload.length);
                W.raw(COMMAND.payload);
            }
            frame.packet = W.finish();
        }
        if (this._send(peer, frame.packet)) {
            peer.lastReservationSent = now;
            this._metrics.inputReservationSentBytes += frame.packet.length;
        }
    }
    _receiveReservation(peer, r) {
        const TICK = r.u32(),
            REVISION = r.u32(),
            SIZE = r.u16();
        if (
            !REVISION ||
            REVISION > MAX_TICK ||
            SIZE !== this.inputSize ||
            TICK > MAX_TICK ||
            TICK > this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks
        ) {
            throw new RangeError('input reservation timeline');
        }
        const INPUT_LOCAL = r.raw(SIZE),
            COUNT = r.u16(),
            COMMANDS = [];
        if (COUNT > this.profile.maxPendingCommands) {
            throw new RangeError('input reservation commands');
        }
        let previous = 0;
        for (let n = 0; n < COUNT; n++) {
            const SEQUENCE = r.u32(),
                LENGTH = r.u16();
            if (
                !SEQUENCE ||
                SEQUENCE <= previous ||
                !LENGTH ||
                LENGTH > this.profile.maxCommandBytes
            ) {
                throw new RangeError('input reservation command order');
            }
            previous = SEQUENCE;
            COMMANDS.push({
                sequence: SEQUENCE,
                executeTick: TICK,
                payload: r.raw(LENGTH),
            });
        }
        r.end();
        const W = beginPacket(TYPE.INPUT_RESERVATION_ACK, this._nextSequence(), this._wireTag);
        W.u32(TICK);
        W.u32(REVISION);
        this._send(peer, W.finish());
        const ACTUAL = this._inputs[peer.index].get(TICK);
        if (ACTUAL || TICK < Math.max(0, this.tick - this.profile.stateHistorySize + 1)) {
            return;
        }
        peer.reservations ??= new Map();
        peer.reservedCommands ??= new Map();
        const PRIOR = peer.reservations.get(TICK);
        if (PRIOR && REVISION <= PRIOR.revision) {
            return;
        }
        for (const COMMAND of COMMANDS) {
            const KNOWN = peer.reservedCommands.get(COMMAND.sequence);
            if (
                KNOWN &&
                (KNOWN.executeTick !== TICK || !equalBytes(KNOWN.payload, COMMAND.payload))
            ) {
                throw new Error('reserved command is immutable');
            }
        }
        if (
            PRIOR &&
            PRIOR.commands.some(
                (c) =>
                    !COMMANDS.some(
                        (n) => n.sequence === c.sequence && equalBytes(n.payload, c.payload),
                    ),
            )
        ) {
            throw new Error('reserved command cannot be removed');
        }
        const FRAME = {
            tick: TICK,
            input: INPUT_LOCAL,
            commands: COMMANDS,
            revision: REVISION,
        };
        peer.reservations.set(TICK, FRAME);
        for (const COMMAND of COMMANDS) {
            peer.reservedCommands.set(COMMAND.sequence, COMMAND);
        }
        const USED = this._used.get(TICK)?.[peer.index];
        if (USED && !frameEqual(USED, FRAME)) {
            if (!this._baseAt(TICK)) {
                this.requestResync(this.confirmedBoundary);
            } else {
                this._rollbackFrom = Math.min(this._rollbackFrom, TICK);
            }
        }
        this._event('input-received', {
            peerId: peer.id,
            executeTick: TICK,
            revision: REVISION,
            provisional: true,
        });
    }
    /** Copy unexecuted local commands for a new fixed-roster epoch. */
    exportLocalCommandState({ fromTick = this.confirmedBoundary } = {}) {
        if (this.closed || this.resimulating) {
            throw new Error('local command state is unavailable');
        }
        const BASELINE = this.getCommandSequences(fromTick)[this.localPlayerId];
        const COMMANDS = new Map();
        const INCLUDE = (command) => {
            const PRIOR = COMMANDS.get(command.sequence);
            if (
                PRIOR &&
                (PRIOR.executeTick !== command.executeTick ||
                    !equalBytes(PRIOR.payload, command.payload))
            ) {
                throw new Error('conflicting local command sequence');
            }
            if (!PRIOR) {
                COMMANDS.set(command.sequence, command);
            }
        };
        for (const [TICK, FRAME] of this._inputs[this._local]) {
            if (TICK >= fromTick) {
                for (const COMMAND of FRAME.commands) {
                    INCLUDE(COMMAND);
                }
            }
        }
        for (const COMMAND of this._pendingCommands) {
            INCLUDE(COMMAND);
        }
        const INPUTS = new Map(
            [...this._inputs[this._local]]
                .filter(([tick]) => tick >= fromTick)
                .map(([tick, frame]) => [
                    tick,
                    {
                        tick,
                        input: frame.input,
                    },
                ]),
        );
        for (const [TICK, FRAME] of this._localReservations) {
            if (TICK >= fromTick) {
                INPUTS.set(TICK, {
                    tick: TICK,
                    input: FRAME.input,
                });
            }
        }
        return copyLocalCommandState(
            {
                sequence: this._commandSequence,
                lastInput: this._lastLocalInput,
                sealedThrough: this._through[this._local],
                inputs: [...INPUTS.values()].sort((a, b) => a.tick - b.tick),
                commands: [...COMMANDS.values()].sort((a, b) => a.sequence - b.sequence),
            },
            this.inputSize,
            this.profile,
            BASELINE,
        );
    }
    /** Command maxima immediately before a confirmed boundary in either mode. */
    getCommandSequences(tick = this.confirmedBoundary) {
        integer(tick, 'confirmed command boundary', 0, this.confirmedBoundary);
        if (this.resimulating) {
            throw new Error('confirmed command boundary is unavailable');
        }
        let sequences =
            tick === this.tick ? this._commandSequences : this._history.get(tick)?.commandSequences;
        if (!sequences) {
            const BASE = this._history.atOrBefore(tick);
            if (BASE) {
                sequences = BASE.commandSequences;
                for (let t = BASE.tick; t < tick; t++) {
                    const INPUTS = this.players.map((id, index) => {
                        const FRAME = this._inputs[index].get(t);
                        return FRAME
                            ? {
                                  ...FRAME,
                                  playerId: id,
                              }
                            : undefined;
                    });
                    if (INPUTS.some((frame) => !frame)) {
                        throw new Error('command boundary inputs expired');
                    }
                    sequences = executedSequences(sequences, INPUTS);
                }
            }
        }
        if (!sequences) {
            throw new Error('command boundary expired');
        }
        return Object.fromEntries(sequences);
    }
    setInputDelay(ticks) {
        integer(
            ticks,
            'input delay',
            this.profile.minInputDelayTicks,
            this.profile.maxInputDelayTicks,
        );
        this._requestedInputDelay = ticks;
        if (ticks > this.inputDelay) {
            this._applyInputDelay(ticks);
        }
    }
    _applyInputDelay(ticks) {
        const PREVIOUS = this.inputDelay;
        this._inputDelay = ticks;
        this._event('input-delay', {
            previous: PREVIOUS,
            value: ticks,
        });
    }
    _sealLocal(tick, fallback) {
        const RESERVED = this._localReservations.get(tick);
        // 입력·명령 bytes는 확정 뒤 고치지 않는 원본입니다. 외부로 나갈 때(localInputState·어댑터) 복사합니다.
        const INPUT_LOCAL = RESERVED?.input ?? fallback;
        let commands = NO_COMMANDS;
        const PENDING = this._pendingCommands;
        if (PENDING.length) {
            let due = 0;
            for (let i = 0; i < PENDING.length; i++) {
                if (PENDING[i].executeTick < tick) {
                    throw new Error('reserved command missed its execution tick');
                }
                if (PENDING[i].executeTick === tick) {
                    due++;
                }
            }
            if (due) {
                commands = [];
                let kept = 0;
                for (let i = 0; i < PENDING.length; i++) {
                    if (PENDING[i].executeTick === tick) {
                        commands.push(PENDING[i]);
                    } else {
                        PENDING[kept++] = PENDING[i];
                    }
                }
                PENDING.length = kept;
            }
        }
        this._commitLocal(tick, INPUT_LOCAL, commands);
        this._localReservations.delete(tick);
        this._localCapture = {
            sequence: ++this._localCaptureSequence,
            captureTick: this.tick,
            executeTick: tick,
            input: INPUT_LOCAL,
            commands,
        };
        const CAPTURES = this._localCaptures,
            MIN_TICK = Math.max(0, this.tick - 1);
        CAPTURES.push(this._localCapture);
        let kept = 0;
        for (let i = 0; i < CAPTURES.length; i++) {
            if (CAPTURES[i].executeTick >= MIN_TICK) {
                CAPTURES[kept++] = CAPTURES[i];
            }
        }
        CAPTURES.length = kept;
        return INPUT_LOCAL;
    }
    _capture(input) {
        this._submit(input, NO_PAYLOADS, false);
        if (this._captureTick === this.tick) {
            return;
        }
        this._captureTick = this.tick;
        const THROUGH = this._through[this._local];
        let held = this._inputs[this._local].get(THROUGH)?.input ?? this._lastLocalInput;
        if (
            this.profile.inputScheduling === 'configured' &&
            this._requestedInputDelay < this.inputDelay &&
            equalBytes(this._lastLocalInput, held) &&
            !this._pendingCommands.length
        ) {
            this._applyInputDelay(this.inputDelay - 1);
        }
        const TARGET = integer(this.tick + this.inputDelay, 'session tick limit', 0, MAX_TICK);
        for (let t = THROUGH + 1; t <= TARGET; t++) {
            held = this._sealLocal(t, held);
        }
    }
    releaseInput() {
        if (this.closed || this._failure) {
            return;
        }
        const RECEIPT = this.submitInput(new Uint8Array(this.inputSize));
        let held =
            this._inputs[this._local].get(this._through[this._local])?.input ??
            this._lastLocalInput;
        for (let t = this._through[this._local] + 1; t <= RECEIPT.executeTick; t++) {
            held = this._sealLocal(t, held);
        }
        for (const PEER of this._peers.values()) {
            if (PEER.ready) {
                this._sendInputs(PEER);
            }
        }
        this._event('input-release', {
            executeTick: RECEIPT.executeTick,
        });
    }
    _sendInputs(peer) {
        const MAP = this._inputs[this._local];
        const FIRST = peer.ack + 1;
        if (!MAP.has(FIRST)) {
            return;
        }
        let count = 0;
        let cost = HEADER + 16;
        for (; count < 128; count++) {
            const F = MAP.get(FIRST + count);
            if (!F) {
                break;
            }
            let n = 7 + this.inputSize;
            for (let c = 0; c < F.commands.length; c++) {
                n += 6 + F.commands[c].payload.length;
            }
            if (cost + n > CHUNK_SIZE) {
                break;
            }
            cost += n;
        }
        if (!count) {
            return;
        }
        const W = beginPacket(TYPE.INPUT, this._nextSequence(), this._wireTag);
        W.u32(FIRST);
        W.u16(count);
        W.u16(this.inputSize);
        W.i32(this._through[peer.index]);
        W.u32(this.tick);
        for (let i = 0; i < count;) {
            const F = MAP.get(FIRST + i);
            let run = 1;
            while (i + run < count) {
                const NEXT = MAP.get(FIRST + i + run);
                if (NEXT.commands.length || !equalBytes(F.input, NEXT.input)) {
                    break;
                }
                run++;
            }
            W.u16(run);
            W.raw(F.input);
            W.u16(F.commands.length);
            for (let c = 0; c < F.commands.length; c++) {
                const C = F.commands[c];
                W.u32(C.sequence);
                W.u16(C.payload.length);
                W.raw(C.payload);
            }
            i += run;
        }
        this._send(peer, W.finish());
    }
    _sendClock(peer, now, replyTo) {
        const ID = this._nextSequence();
        const W = beginPacket(TYPE.CLOCK, ID, this._wireTag);
        W.u32(this.tick);
        W.i32(this.confirmedTick);
        W.i32(this._through[peer.index]);
        W.u32(replyTo ?? 0);
        W.u8(replyTo === undefined ? 0 : 1);
        const DATA = W.finish();
        if (this._send(peer, DATA)) {
            if (replyTo === undefined) {
                peer.pendingPings.set(ID, now);
                peer.lastSent = now;
            }
            while (peer.pendingPings.size > 32) {
                peer.pendingPings.delete(peer.pendingPings.keys().next().value);
            }
        }
    }
    poll(now = this._clock()) {
        if (this.closed || this._failure) {
            return;
        }
        if (!Number.isFinite(now)) {
            throw new TypeError('network time');
        }
        for (const PEER of this._peers.values()) {
            this._peerLiveness(PEER, now);
            if (!PEER.ready) {
                if (now - PEER.lastHello >= this.profile.heartbeatMs) {
                    this._sendHello(PEER, now);
                }
                continue;
            }
            if (now - (PEER.lastReservationSent ?? -Infinity) >= this.profile.heartbeatMs) {
                for (const FRAME of this._localReservations.values()) {
                    this._sendReservation(PEER, FRAME, now);
                }
            }
            if (now - PEER.lastSent >= this.profile.heartbeatMs) {
                this._sendInputs(PEER);
                this._sendClock(PEER, now);
            }
            let sent = 0;
            while (PEER.controls.length && sent < 65536) {
                const DATA = PEER.controls[0];
                if (!this._send(PEER, DATA)) {
                    break;
                }
                PEER.controls.shift();
                PEER.queuedBytes -= DATA.length;
                sent += DATA.length;
            }
        }
        if (
            this._incomingSnapshot &&
            now - this._incomingSnapshot.started > this.profile.recoveryTimeoutMs
        ) {
            this._rejectSnapshot('snapshot timeout');
        }
        if (
            this._requestedRecovery &&
            now - this._requestedRecovery.at > this.profile.recoveryTimeoutMs
        ) {
            this._requestedRecovery = null;
            this._event('recovery-timeout');
            this._recoveryExhausted('timeout');
        }
        // Reconciliation must finish even when gameplay is paused at a terminal tick.
        // Restore and replay to the original current tick in this call.
        if (this._failure) {
            return;
        }
        if (this.resimulating) {
            this._rollback();
        }
        if (this._failure) {
            return;
        }
        this._adapt(now);
        this._sendHashes();
        this._checkHashes();
        this._recordConfirmed();
    }
    receive(peerId, data, now = this._clock()) {
        if (this.closed || this._failure) {
            return false;
        }
        const PEER = this._peers.get(peerId);
        if (!PEER || PEER.transportState === 'closed' || PEER.transportState === 'failed') {
            return false;
        }
        try {
            const B = bytes(data);
            if (B.length < HEADER || B.length > CHUNK_SIZE) {
                throw new RangeError('packet size');
            }
            const R = new Reader(B);
            if (R.u32() !== MAGIC) {
                throw new Error('protocol magic');
            }
            const PROTOCOL_VERSION_LOCAL = R.u8();
            if (PROTOCOL_VERSION_LOCAL !== PROTOCOL_VERSION) {
                this._event('version-mismatch', {
                    peerId,
                    field: 'protocol',
                    expected: PROTOCOL_VERSION,
                    received: PROTOCOL_VERSION_LOCAL,
                });
                throw new Error('protocol version');
            }
            const TYPE_LOCAL = R.u8();
            if (R.u16() !== this._wireTag) {
                throw new Error('reserved header');
            }
            const SEQUENCE = R.u32();
            this._metrics.receivedBytes += B.length;
            if (TYPE_LOCAL === TYPE.HELLO) {
                const HELLO_LOCAL = R.raw(B.length - HEADER);
                R.end();
                if (!equalBytes(HELLO_LOCAL, this._hello)) {
                    const EXPECTED = JSON.parse(decoder.decode(this._hello)),
                        RECEIVED = JSON.parse(decoder.decode(HELLO_LOCAL));
                    const FIELDS = [
                        ...new Set([...Object.keys(EXPECTED), ...Object.keys(RECEIVED ?? {})]),
                    ].filter(
                        (field) =>
                            JSON.stringify(EXPECTED[field]) !== JSON.stringify(RECEIVED?.[field]),
                    );
                    if (!FIELDS.length) {
                        throw new Error('noncanonical HELLO');
                    }
                    const TYPE_LOCAL = FIELDS.some((field) =>
                        ['protocol', 'library', 'simulationVersion'].includes(field),
                    )
                        ? 'version-mismatch'
                        : 'handshake-mismatch';
                    this._fail(TYPE_LOCAL, {
                        peerId,
                        fields: Object.freeze(FIELDS),
                        mismatches: Object.freeze(
                            FIELDS.map((field) =>
                                Object.freeze({
                                    field,
                                    expected: EXPECTED[field],
                                    received: RECEIVED?.[field],
                                }),
                            ),
                        ),
                    });
                    return false;
                }
                const WAS_READY = PEER.ready;
                PEER.ready = true;
                this._peerAlive(PEER, SEQUENCE, now);
                if (!WAS_READY) {
                    this._sendHello(PEER, now);
                    this._event('peer-ready', {
                        peerId,
                    });
                }
                return true;
            }
            if (!PEER.ready) {
                return false;
            }
            if (TYPE_LOCAL === TYPE.INPUT) {
                this._receiveInputs(PEER, R, SEQUENCE, now);
            } else if (TYPE_LOCAL === TYPE.INPUT_RESERVATION) {
                this._receiveReservation(PEER, R);
                this._metrics.inputReservationReceivedBytes += B.length;
            } else if (TYPE_LOCAL === TYPE.INPUT_RESERVATION_ACK) {
                const TICK = R.u32(),
                    REVISION = R.u32();
                R.end();
                if (!REVISION || REVISION > this._reservationRevision || TICK > MAX_TICK) {
                    throw new RangeError('input reservation acknowledgement');
                }
                PEER.reservationAcks ??= new Map();
                PEER.reservationAcks.set(
                    TICK,
                    Math.max(PEER.reservationAcks.get(TICK) ?? 0, REVISION),
                );
            } else if (TYPE_LOCAL === TYPE.CLOCK) {
                this._receiveClock(PEER, R, SEQUENCE, now);
            } else if (TYPE_LOCAL === TYPE.HASH) {
                const TICK = R.u32(),
                    HASH_LOCAL = R.u32(),
                    INPUT_HASH = R.u32();
                const KIND = this._interval ? R.u8() : 0;
                if (KIND > 2) {
                    throw new Error('checkpoint hash kind');
                }
                const OFFER = this._interval && KIND === 0 ? readOffer(R) : undefined;
                R.end();
                if (
                    TICK <= this.tick + this.profile.stateHistorySize &&
                    TICK >= Math.max(0, this.tick - this.profile.stateHistorySize + 1)
                ) {
                    PEER.hashes.set(TICK, {
                        kind: KIND,
                        offer: OFFER,
                        hash: HASH_LOCAL,
                        inputHash: INPUT_HASH,
                    });
                }
            } else if (TYPE_LOCAL === TYPE.REQUEST) {
                const TICK = R.u32();
                const OFFER = this._interval ? readOffer(R) : undefined;
                R.end();
                this._sendSnapshot(PEER, TICK, OFFER);
            } else if (TYPE_LOCAL === TYPE.BEGIN) {
                this._beginSnapshot(PEER, R, now);
            } else if (TYPE_LOCAL === TYPE.CHUNK) {
                this._snapshotChunk(PEER, R);
            } else {
                throw new Error('unknown packet type');
            }
            this._peerAlive(PEER, SEQUENCE, now);
            // 복구 응답 대기 중에도 앞선 입력 패킷이 확정 경계를 넘길 수 있다.
            // 같은 poll에서 뒤따르는 후보가 미처리 보정 때문에 거절되지 않게 한다.
            if (
                this.resimulating &&
                !this._replaying &&
                (!this._requestedRecovery || this._interval)
            ) {
                this._rollback();
            }
            return true;
        } catch (error) {
            this._metrics.rejectedPackets++;
            this._event('protocol-error', {
                peerId,
                error,
            });
            return false;
        }
    }
    _receiveInputs(peer, r, sequence, now) {
        const FIRST = r.u32(),
            COUNT = r.u16(),
            SIZE = r.u16(),
            ACK = r.i32(),
            SIM_TICK = r.u32();
        if (
            !COUNT ||
            COUNT > 128 ||
            SIZE !== this.inputSize ||
            FIRST + COUNT - 1 > MAX_TICK ||
            FIRST + COUNT >
                this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks + 1
        ) {
            throw new RangeError('input timeline');
        }
        if (ACK < -1 || ACK > this._through[this._local]) {
            throw new RangeError('ack');
        }
        const INCOMING = [];
        while (INCOMING.length < COUNT) {
            const RUN = r.u16();
            if (!RUN || INCOMING.length + RUN > COUNT) {
                throw new RangeError('input run');
            }
            // 입력은 먼저 패킷 보기로 비교하고, 새로 보관하는 frame만 복사합니다(재전송된 frame은 복사하지 않음).
            const INPUT_LOCAL = r.rawView(SIZE),
                N = r.u16(),
                COMMANDS = N ? [] : NO_COMMANDS;
            if (N > this.profile.maxPendingCommands) {
                throw new RangeError('command count');
            }
            let previous = 0;
            for (let i = 0; i < N; i++) {
                const SEQUENCE = r.u32(),
                    LEN = r.u16();
                if (
                    !SEQUENCE ||
                    SEQUENCE <= previous ||
                    !LEN ||
                    LEN > this.profile.maxCommandBytes
                ) {
                    throw new RangeError('command shape/order');
                }
                previous = SEQUENCE;
                COMMANDS.push({
                    sequence: SEQUENCE,
                    executeTick: FIRST + INCOMING.length,
                    payload: r.raw(LEN),
                });
            }
            INCOMING.push({
                input: INPUT_LOCAL,
                commands: COMMANDS,
            });
            for (let j = 1; j < RUN; j++) {
                // 같은 run의 입력은 고치지 않는 원본을 함께 씁니다.
                INCOMING.push({
                    input: INPUT_LOCAL,
                    commands: NO_COMMANDS,
                });
            }
        }
        r.end();
        const MAP = this._inputs[peer.index];
        // Validate the complete packet before publishing any portion of it.
        for (let i = 0; i < COUNT; i++) {
            const INCOMING_COMMANDS = INCOMING[i].commands;
            for (let c = 0; c < INCOMING_COMMANDS.length; c++) {
                const COMMAND = INCOMING_COMMANDS[c];
                const RESERVED = peer.reservedCommands?.get(COMMAND.sequence);
                if (
                    RESERVED &&
                    (RESERVED.executeTick !== FIRST + i ||
                        !equalBytes(RESERVED.payload, COMMAND.payload))
                ) {
                    throw new Error('canonical command moved its reserved tick');
                }
            }
            const PRIOR_RESERVATION = peer.reservations?.get(FIRST + i);
            if (
                PRIOR_RESERVATION?.commands.some(
                    (c) =>
                        !INCOMING[i].commands.some(
                            (n) => n.sequence === c.sequence && equalBytes(n.payload, c.payload),
                        ),
                )
            ) {
                throw new Error('canonical command missing reservation');
            }
            const OLD = MAP.get(FIRST + i);
            if (OLD && !frameEqual(OLD, INCOMING[i])) {
                if (this.profile.mode === 'lockstep' && FIRST + i < this.tick) {
                    this._fail('desync-unrecoverable', {
                        reason: 'conflicting-confirmed-input',
                        peerId: peer.id,
                        inputTick: FIRST + i,
                    });
                }
                throw new Error('conflicting committed input');
            }
        }
        peer.ack = Math.max(peer.ack, ACK);
        if (
            peer.progressSequence === undefined ||
            ((sequence - peer.progressSequence) >>> 0 < 0x80000000 &&
                sequence !== peer.progressSequence)
        ) {
            peer.progressSequence = sequence;
            peer.tick = SIM_TICK;
            peer.clockAt = now;
        }
        const OLDEST = Math.max(0, this.tick - this.profile.stateHistorySize + 1);
        let viewed = null,
            owned = null;
        for (let i = 0; i < COUNT; i++) {
            const T = FIRST + i;
            if (MAP.has(T) || T < OLDEST) {
                continue;
            }
            peer.reservedCommands ??= new Map();
            const FRAME = INCOMING[i];
            for (let c = 0; c < FRAME.commands.length; c++) {
                peer.reservedCommands.set(FRAME.commands[c].sequence, FRAME.commands[c]);
            }
            // 같은 run의 frame은 같은 보기를 가리키므로 복사본 하나를 함께 씁니다.
            if (FRAME.input !== viewed) {
                viewed = FRAME.input;
                owned = viewed.slice();
            }
            FRAME.input = owned;
            MAP.set(T, FRAME);
            peer.reservations?.delete(T);
            this._window.received++;
            if (T < this.tick) {
                this._window.late++;
            }
            const USED = this._used.get(T)?.[peer.index];
            if (USED && T < this.tick && !frameEqual(USED, INCOMING[i])) {
                if (this.profile.mode === 'lockstep') {
                    this._fail('desync-unrecoverable', {
                        reason: 'conflicting-confirmed-input',
                        peerId: peer.id,
                        inputTick: T,
                    });
                    return;
                }
                if (!this._baseAt(T)) {
                    this._event('history-exhausted', {
                        inputTick: T,
                    });
                    this.requestResync(Math.min(this.confirmedTick + 1, this.tick));
                } else {
                    this._rollbackFrom = Math.min(this._rollbackFrom, T);
                }
            }
        }
        let through = this._through[peer.index];
        while (MAP.has(through + 1)) {
            through++;
        }
        this._through[peer.index] = through;
        // 확정 여부는 confirmedBoundary로 판정한다. 일치하는 틱은 캡처·복원 모두 없다.
    }
    _receiveClock(peer, r, sequence, now) {
        const TICK = r.u32(),
            CONFIRMED = r.i32(),
            ACK = r.i32(),
            ECHO = r.u32(),
            REPLY = r.u8();
        r.end();
        if (REPLY > 1) {
            throw new RangeError('clock reply flag');
        }
        if (
            TICK > MAX_TICK + 1 ||
            CONFIRMED < -1 ||
            CONFIRMED > ACK ||
            ACK < -1 ||
            ACK > this._through[this._local]
        ) {
            throw new RangeError('clock/ack');
        }
        const FRESH =
            peer.clockSequence === null ||
            ((sequence - peer.clockSequence) >>> 0 < 0x80000000 && sequence !== peer.clockSequence);
        if (!FRESH) {
            return;
        }
        peer.clockSequence = sequence;
        peer.confirmed = CONFIRMED;
        if (
            peer.progressSequence === undefined ||
            ((sequence - peer.progressSequence) >>> 0 < 0x80000000 &&
                sequence !== peer.progressSequence)
        ) {
            peer.progressSequence = sequence;
            peer.tick = TICK;
            peer.clockAt = now;
        }
        peer.ack = Math.max(peer.ack, ACK);
        peer.echo = sequence;
        if (!REPLY) {
            this._sendClock(peer, now, sequence);
        }
        const SENT = REPLY ? peer.pendingPings.get(ECHO) : undefined;
        if (SENT !== undefined && now >= SENT) {
            const SAMPLE = now - SENT;
            peer.pendingPings.delete(ECHO);
            const DIFFERENCE = Math.abs(SAMPLE - peer.rtt);
            peer.rtt = peer.rtt ? peer.rtt * 0.875 + SAMPLE * 0.125 : SAMPLE;
            peer.jitter = peer.jitter * 0.75 + (peer.rtt === SAMPLE ? 0 : DIFFERENCE * 0.25);
            let rtt = -Infinity,
                jitter = -Infinity;
            for (const PEER of this._peers.values()) {
                rtt = Math.max(rtt, PEER.rtt);
                jitter = Math.max(jitter, PEER.jitter);
            }
            this._metrics.smoothedRTT = rtt;
            this._metrics.jitter = jitter;
        }
    }
    // 돌려주는 frame은 내부 원본 bytes를 참조합니다. 어댑터에는 runSimulationFrame이 복사본을 넘기고,
    // 기록(_used·리플레이)은 이 원본을 고치지 않고 보관합니다. 순서는 this.players와 같습니다.
    _resolve(tick) {
        const OUT = new Array(this.players.length);
        for (let i = 0; i < this.players.length; i++) {
            const PLAYER_ID = this.players[i],
                ACTUAL = this._inputs[i].get(tick);
            if (ACTUAL) {
                OUT[i] = {
                    playerId: PLAYER_ID,
                    input: ACTUAL.input,
                    commands: ACTUAL.commands,
                    predicted: false,
                };
                continue;
            }
            if (this.profile.mode === 'lockstep') {
                throw new Error('lockstep input is not confirmed');
            }
            const RESERVED = this._peers.get(PLAYER_ID)?.reservations?.get(tick);
            if (RESERVED) {
                OUT[i] = {
                    playerId: PLAYER_ID,
                    input: RESERVED.input,
                    commands: RESERVED.commands,
                    predicted: true,
                };
                continue;
            }
            let prior = this._used.get(tick - 1)?.[i]?.input ?? this._neutral;
            const POLICY = this.profile.predictionPolicy;
            if (typeof POLICY === 'function') {
                // 예측기가 돌려준 bytes는 호출자 소유라 복사해 둡니다.
                prior = bytes(
                    POLICY({
                        playerId: PLAYER_ID,
                        tick,
                        previousInput: prior.slice(),
                        lastConfirmedTick: this._through[i],
                    }),
                ).slice();
            } else if (POLICY === 'neutral') {
                prior = this._neutral;
            }
            if (prior.length !== this.inputSize) {
                throw new RangeError('predictor inputSize');
            }
            // Only continuous state is predicted; a missing one-shot command is never repeated.
            OUT[i] = {
                playerId: PLAYER_ID,
                input: prior,
                commands: NO_COMMANDS,
                predicted: true,
            };
        }
        return OUT;
    }
    _restoreConfirmedBoundary(tick) {
        const BASE = this._history.atOrBefore(tick);
        if (!BASE) {
            throw new Error('lockstep recovery base expired');
        }
        this.adapter.load(BASE.bytes.slice());
        for (let t = BASE.tick; t < tick; t++) {
            runSimulationFrame(this.adapter, {
                tick: t,
                tickRate: this.profile.tickRate,
                inputs: this._resolve(t),
                resimulating: true,
                recovering: true,
            });
        }
    }
    _replayFrameBytes(inputs) {
        let n = 16;
        for (let i = 0; i < inputs.length; i++) {
            const F = inputs[i];
            n += F.input.length;
            for (let c = 0; c < F.commands.length; c++) {
                n += F.commands[c].payload.length + 12;
            }
        }
        return n;
    }
    _step(inputs, resimulating, maintenance = false, repairTick = -1) {
        const BEFORE = this._history?.get(this.tick);
        const TICK = this.tick,
            LOCKSTEP = this.profile.mode === 'lockstep';
        integer(TICK, 'session tick limit', 0, MAX_TICK);
        // Freeze the last recorded boundary before mutating it when the input log is
        // full. Normal replay recording needs no per-frame state copy in lockstep.
        if (
            LOCKSTEP &&
            this._recordReplay &&
            this._replayBytes + this._replayFrameBytes(inputs) > this.profile.maxReplayBytes
        ) {
            this._replayFinalHash = this.localFastPath
                ? hashBytes(this._saveView())
                : this._stateHash(this._stateAt(TICK));
            this._recordReplay = false;
            this._event('replay-capacity');
        }
        try {
            runSimulationFrame(this.adapter, {
                tick: TICK,
                tickRate: this.profile.tickRate,
                inputs,
                resimulating,
                ...(maintenance ? { maintenance: true } : {}),
            });
            const INPUT_HASH = this.localFastPath
                ? this._inputHash
                : this._hashInputFrame(TICK, inputs, this._inputHash);
            const COMMAND_SEQUENCES = executedSequences(this._commandSequences, inputs);
            if (
                !this.localFastPath &&
                (resimulating ? TICK + 1 === repairTick : this._checkpointDue(TICK + 1))
            ) {
                const STATE = this._save();
                this._history.put({
                    tick: TICK + 1,
                    bytes: STATE,
                    inputHash: INPUT_HASH,
                    commandSequences: COMMAND_SEQUENCES,
                });
            }
            if (!LOCKSTEP) {
                // _resolve가 만든 frame 배열을 그대로 보관합니다(원본 bytes 참조, players 순서).
                this._used.set(TICK, inputs);
            }
            if (this.localFastPath && this._recordReplay) {
                // Fast-path frames are final when executed; no confirmation pass follows.
                this._replay.push(TICK, inputs);
                this._replayBytes += this._replayFrameBytes(inputs);
            }
            this._tick++;
            this._inputHash = INPUT_HASH;
            this._currentState = null;
            const LOCAL_FRAME = inputs[this._local];
            if (LOCAL_FRAME) {
                this._localExecutedInput = LOCAL_FRAME.input;
            }
            this._commandSequences = COMMAND_SEQUENCES;
        } catch (error) {
            if (this.localFastPath) {
                // Without a retained canonical boundary, partial adapter mutation
                // cannot be rolled back safely. Stop immediately and surface fatal.
                this._currentState = null;
                this._fail('fatal', {
                    error,
                    restoreUnavailable: true,
                });
                throw error;
            }
            try {
                if (BEFORE) {
                    this.adapter.load(BEFORE.bytes.slice());
                } else if (this._interval) {
                    this._restoreUsed(this._baseAt(TICK), TICK);
                } else if (LOCKSTEP) {
                    this._restoreConfirmedBoundary(TICK);
                }
                if (LOCKSTEP) {
                    this._currentState = {
                        tick: TICK,
                        bytes: this._save(),
                        inputHash: this._inputHash,
                    };
                }
            } catch (restoreError) {
                this._currentState = null;
                this._fail('fatal', {
                    error,
                    restoreError,
                });
                throw error;
            }
            this._fail('fatal', {
                error,
            });
            throw error;
        }
    }
    _rollback() {
        const STARTED = nowMs();
        let reconciled;
        this._replaying = true;
        try {
            const DIRTY = this._rollbackFrom;
            if (DIRTY !== Infinity) {
                const TARGET = this.tick;
                const CHANGED = Math.min(this._rollbackFrom, TARGET);
                const SAVED = this._baseAt(DIRTY);
                if (!SAVED) {
                    throw new Error('rollback state expired');
                }
                const FROM = SAVED.tick;
                const REPAIR = this._repairTick(FROM, TARGET);
                this.adapter.load(SAVED.bytes.slice());
                this._tick = FROM;
                this._inputHash = SAVED.inputHash;
                this._commandSequences = SAVED.commandSequences;
                this._history.invalidateAfter(FROM);
                this._rollbackFrom = Infinity;
                this._metrics.rollbacks++;
                this._window.rollback++;
                this._metrics.maxRollbackDepth = Math.max(
                    this._metrics.maxRollbackDepth,
                    TARGET - FROM,
                );
                this._window.depth = Math.max(this._window.depth, TARGET - FROM);
                // from은 수정할 첫 이벤트다. 이전 확정 틱의 효과를 다시 취소하지 않는다.
                const RANGE = {
                    from: CHANGED,
                    target: TARGET,
                    restoredFrom: FROM,
                };
                this._event('rollback', RANGE);
                replayTicks(FROM, TARGET, (tick) => {
                    // 변경 전 예측을 재평가하면 사용자 예측기가 다른 결과를 낼 수 있다.
                    const INPUTS =
                        tick < CHANGED && tick > this.confirmedTick
                            ? this._used.get(tick)
                            : this._resolve(tick);
                    this._step(INPUTS, true, tick < CHANGED, REPAIR);
                    this._metrics.resimulatedTicks++;
                });
                reconciled = RANGE;
            }
            return true;
        } finally {
            this._replaying = false;
            this._metrics.latestResimulationMs = nowMs() - STARTED;
            this._window.cost += this._metrics.latestResimulationMs;
            this._window.costSamples++;
            if (reconciled) {
                this._event('reconciled', reconciled);
            }
        }
    }
    _frameAdvantage(now) {
        let advantage = -Infinity;
        for (const PEER of this._peers.values()) {
            if (PEER.ready && PEER.clockSequence !== null) {
                // Remote reports are samples. Extrapolation is deliberately capped on stale data.
                const AGE = Math.max(0, Math.min(1000 / this.profile.tickRate, now - PEER.clockAt));
                const ESTIMATED = PEER.tick + ((AGE + PEER.rtt / 2) * this.profile.tickRate) / 1000;
                advantage = Math.max(advantage, this.tick - ESTIMATED);
            }
        }
        return Number.isFinite(advantage) ? advantage : 0;
    }
    advance(input = this._lastLocalInput) {
        if (this.closed) {
            throw new Error('session closed');
        }
        const NOW = this._clock();
        this.poll(NOW);
        if (this._failure) {
            return {
                status: 'failed',
                tick: this.tick,
                failure: this.failure,
            };
        }
        const CONNECTION = this._worstConnection();
        if (CONNECTION) {
            return {
                status: CONNECTION,
                tick: this.tick,
            };
        }
        if (this._requestedRecovery) {
            return {
                status: 'recovering',
                tick: this.tick,
            };
        }
        if (this.resimulating) {
            return {
                status: 'resimulating',
                tick: this.tick,
            };
        }
        this._capture(input);
        for (const PEER of this._peers.values()) {
            if (PEER.ready) {
                this._sendInputs(PEER);
            }
        }
        if (!this.ready) {
            return {
                status: 'synchronizing',
                tick: this.tick,
            };
        }
        const ADVANTAGE = this._frameAdvantage(NOW);
        const THRESHOLD = this.profile.tickDriftThreshold;
        const HOLD =
            (this.profile.pacingPolicy === 'hold' && ADVANTAGE > THRESHOLD) ||
            (this.profile.pacingPolicy === 'dilation' && ADVANTAGE > Math.max(4, THRESHOLD * 3));
        if (HOLD) {
            this._metrics.holds++;
            return {
                status: 'held',
                tick: this.tick,
            };
        }
        if (this.profile.mode === 'lockstep' && !this._allInputsAt(this.tick)) {
            this._metrics.stalls++;
            this._window.stall++;
            return {
                status: 'stalled',
                tick: this.tick,
            };
        }
        const INPUTS = this._resolve(this.tick);
        let predicted = false;
        for (let i = 0; i < INPUTS.length; i++) {
            predicted ||= INPUTS[i].predicted;
        }
        const PREDICTED = predicted;
        const MIN_ACK = this._minAck();
        if (
            (PREDICTED &&
                this.tick - (this.confirmedTick + 1) >= this.profile.rollbackWindowTicks) ||
            this._through[this._local] - MIN_ACK >= this.profile.stateHistorySize * 4
        ) {
            this._metrics.stalls++;
            this._window.stall++;
            return {
                status: 'stalled',
                tick: this.tick,
            };
        }
        this._step(INPUTS, false);
        this._window.advances++;
        if (PREDICTED) {
            this._metrics.predictedTicks++;
        }
        this._recordConfirmed();
        this._sendHashes();
        this._checkHashes();
        this._prune();
        return {
            status: 'advanced',
            tick: this.tick,
        };
    }
    _allInputsAt(tick) {
        for (let i = 0; i < this._inputs.length; i++) {
            if (!this._inputs[i].has(tick)) {
                return false;
            }
        }
        return true;
    }
    /** 연결된 peer가 받았다고 알린 로컬 입력 틱의 최솟값, peer가 없으면 현재 tick. */
    _minAck() {
        if (!this._peers.size) {
            return this.tick;
        }
        let min = Infinity;
        for (const PEER of this._peers.values()) {
            if (PEER.ack < min) {
                min = PEER.ack;
            }
        }
        return min;
    }
    _adapt(now) {
        if (this._lastAdaptation === null) {
            this._lastAdaptation = now;
            return;
        }
        if (now - this._lastAdaptation < this.profile.adaptationIntervalMs) {
            return;
        }
        const SECONDS = (now - this._lastAdaptation) / 1000;
        this._lastAdaptation = now;
        const W = this._window;
        const LATE_RATE = W.received ? W.late / W.received : 0;
        this._metrics.lateInputRate = this._metrics.lateInputRate * 0.75 + LATE_RATE * 0.25;
        this._metrics.rollbackFrequency =
            this._metrics.rollbackFrequency * 0.75 + (W.rollback / SECONDS) * 0.25;
        this._metrics.stallFrequency =
            this._metrics.stallFrequency * 0.75 + (W.stall / SECONDS) * 0.25;
        const COST = W.costSamples ? W.cost / W.costSamples : 0;
        this._metrics.resimulationCostMs = this._metrics.resimulationCostMs * 0.75 + COST * 0.25;
        if (this.profile.adaptiveInputDelay && this.profile.inputScheduling === 'configured') {
            const MEASURED = Math.ceil(
                ((this._metrics.smoothedRTT / 2 + 2 * this._metrics.jitter) *
                    this.profile.tickRate) /
                    1000,
            );
            const PRESSURE =
                this._metrics.lateInputRate > 0.1 ||
                this._metrics.rollbackFrequency > 2 ||
                W.depth > 3 ||
                this._metrics.stallFrequency > 2 ||
                this._metrics.resimulationCostMs > 1000 / this.profile.tickRate;
            if (PRESSURE || MEASURED > this.inputDelay + 1) {
                this.setInputDelay(
                    Math.min(
                        this.profile.maxInputDelayTicks,
                        Math.max(this.inputDelay + 1, MEASURED),
                    ),
                );
                this._stableWindows = 0;
            } else if (W.advances > 0 && !W.late && !W.stall && MEASURED <= this.inputDelay - 1) {
                if (++this._stableWindows >= 3) {
                    this.setInputDelay(
                        Math.max(this.profile.minInputDelayTicks, this.inputDelay - 1),
                    );
                    this._stableWindows = 0;
                }
            } else {
                this._stableWindows = 0;
            }
        }
        if (this.profile.pacingPolicy === 'dilation') {
            const DRIFT = this._frameAdvantage(now);
            const TARGET =
                Math.abs(DRIFT) < 0.5 ? 1 : Math.max(0.98, Math.min(1.05, 1 + DRIFT * 0.005));
            const CHANGE = Math.max(-0.005, Math.min(0.005, (TARGET - this._pace) * 0.2));
            this._pace = Math.max(0.98, Math.min(1.05, this._pace + CHANGE));
        }
        this._window = {
            advances: 0,
            received: 0,
            late: 0,
            depth: 0,
            rollback: 0,
            stall: 0,
            cost: 0,
            costSamples: 0,
        };
    }
    _queueHash(peer, state, kind = 0) {
        const W = beginPacket(TYPE.HASH, this._nextSequence(), this._wireTag);
        W.u32(state.tick);
        W.u32(this._stateHash(state));
        W.u32(state.inputHash);
        if (this._interval) {
            // 0: 확정본 목록과 최신 해시, 1: 더 이른 공통 경계 제안, 2: 같은 경계의 답신.
            W.u8(kind);
            if (kind === 0) {
                writeOffer(W, this._checkpointOffer(state.tick));
            }
        }
        return this._queue(peer, W.finish());
    }
    _sendHashes() {
        if (this.localFastPath || this.resimulating) {
            return;
        }
        const T = this._boundaryAtOrBefore(this.confirmedBoundary, this.profile.checksumInterval);
        if (T <= 0) {
            return;
        }
        for (const PEER of this._peers.values()) {
            if (!PEER.ready || PEER.lastHashQueued >= T) {
                continue;
            }
            const S = this._interval ? this._baseAt(T) : this._history.get(T);
            if (this._interval && (!S || S.tick <= PEER.lastCompared)) {
                this._event('checkpoint-deferred', { peerId: PEER.id, at: T });
                PEER.lastHashQueued = T;
            } else if (S && this._queueHash(PEER, S)) {
                PEER.lastHashQueued = T;
            }
        }
    }
    _checkHashes() {
        if (this.localFastPath || this.resimulating) {
            return;
        }
        for (const PEER of this._peers.values()) {
            for (const [TICK, REMOTE] of PEER.hashes) {
                if (TICK > Math.min(this.tick, this.confirmedTick + 1)) {
                    continue;
                }
                const LOCAL = this._history.get(TICK);
                if (!LOCAL) {
                    if (this._interval) {
                        const COMMON = REMOTE.offer && this._commonCheckpoint(TICK, REMOTE.offer);
                        if (COMMON && COMMON.tick > PEER.lastCompared) {
                            if (!this._queueHash(PEER, COMMON, 1)) {
                                continue;
                            }
                        } else {
                            this._event('checkpoint-deferred', { peerId: PEER.id, at: TICK });
                        }
                    }
                    PEER.hashes.delete(TICK);
                    continue;
                }
                if (REMOTE.kind === 1 && !this._queueHash(PEER, LOCAL, 2)) {
                    continue;
                }
                if (this._interval && TICK <= PEER.lastCompared) {
                    PEER.hashes.delete(TICK);
                    continue;
                }
                if (LOCAL.inputHash !== REMOTE.inputHash) {
                    PEER.hashes.delete(TICK);
                    this._event('input-history-mismatch', {
                        peerId: PEER.id,
                        at: TICK,
                    });
                    if (this.profile.mode === 'lockstep') {
                        this._fail('desync-unrecoverable', {
                            reason: 'input-history-mismatch',
                            peerId: PEER.id,
                            at: TICK,
                        });
                    }
                    continue;
                }
                if (this._stateHash(LOCAL) !== REMOTE.hash) {
                    if (!REMOTE.notified) {
                        REMOTE.notified = true;
                        this._metrics.hashMismatches++;
                        this._event('desync', {
                            peerId: PEER.id,
                            at: TICK,
                        });
                    }
                    if (this._roomRecovery) {
                        this._roomRecovery(TICK);
                        PEER.hashes.delete(TICK);
                    } else if (
                        this.localPlayerId === this.authorityPlayerId ||
                        this.requestResync(TICK)
                    ) {
                        PEER.hashes.delete(TICK);
                    }
                } else {
                    PEER.lastCompared = TICK;
                    PEER.hashes.delete(TICK);
                }
            }
        }
    }
    getStateHash(tick = this.tick) {
        return this._stateHash(this._stateAt(tick));
    }
    /** Export the requested confirmed boundary, never the predicted present. */
    exportConfirmedBootstrap({ tick = this.confirmedBoundary, checkpointAtOrBefore = tick } = {}) {
        if (this.localFastPath) {
            throw new Error('confirmed bootstrap unavailable in local fast path');
        }
        if (this.closed || this._failure || this.resimulating || this._requestedRecovery) {
            throw new Error('confirmed boundary is required');
        }
        integer(tick, 'bootstrap confirmed boundary', 0, this.confirmedBoundary);
        integer(checkpointAtOrBefore, 'bootstrap checkpoint boundary', 0, tick);
        let checkpoint = this._baseAt(checkpointAtOrBefore);
        if (
            this._interval &&
            checkpoint &&
            tick - checkpoint.tick > this.profile.stateHistorySize &&
            tick - checkpointAtOrBefore <= this.profile.stateHistorySize
        ) {
            // 명시적 재접속 내보내기에서만 저널 한계에 맞는 정확한 경계를 일시 복원한다.
            checkpoint = this._stateAt(checkpointAtOrBefore);
        }
        const CHECKPOINT = checkpoint;
        if (!CHECKPOINT || tick - CHECKPOINT.tick > this.profile.stateHistorySize) {
            throw new Error('bootstrap checkpoint is unavailable');
        }
        const FRAMES = [];
        for (let frameTick = CHECKPOINT.tick; frameTick < tick; frameTick++) {
            const INPUTS = this.players.map((playerId, index) => {
                const FRAME = this._inputs[index].get(frameTick);
                if (!FRAME) {
                    throw new Error('confirmed bootstrap input is unavailable');
                }
                return {
                    playerId,
                    ...copyFrame(FRAME),
                    predicted: false,
                };
            });
            FRAMES.push({
                tick: frameTick,
                inputs: INPUTS,
            });
        }
        return {
            version: 1,
            tick,
            checkpoint: {
                tick: CHECKPOINT.tick,
                bytes: CHECKPOINT.bytes.slice(),
                hash: this._stateHash(CHECKPOINT),
            },
            players: [...this.players],
            frames: FRAMES,
            hash: this.getStateHash(tick),
            inputSize: this.inputSize,
            tickRate: this.profile.tickRate,
            simulationVersion: this.simulationVersion,
            seed: this.seed,
            commandSequences: this.getCommandSequences(tick),
        };
    }
    /** Fence a donor against retained confirmed history and immutable local inputs. */
    verifyConfirmedBootstrap(bootstrap) {
        if (this.localFastPath) {
            throw new Error('confirmed bootstrap unavailable in local fast path');
        }
        if (
            this.closed ||
            this._failure ||
            this.resimulating ||
            !bootstrap ||
            bootstrap.tick < this.confirmedBoundary ||
            bootstrap.tick - bootstrap.checkpoint?.tick > this.profile.stateHistorySize ||
            !Array.isArray(bootstrap.frames) ||
            bootstrap.frames.length !== bootstrap.tick - bootstrap.checkpoint.tick ||
            !equalIds(bootstrap.players, this.players)
        ) {
            throw new Error('resume bootstrap boundary');
        }
        const CHECKPOINT_TICK = bootstrap.checkpoint.tick;
        if (CHECKPOINT_TICK > this.confirmedBoundary) {
            throw new Error('unconfirmed bootstrap checkpoint');
        }
        const BASE = this._interval
            ? this._stateAt(CHECKPOINT_TICK)
            : this._history.get(CHECKPOINT_TICK);
        if (
            !BASE ||
            BASE.tick > this.confirmedBoundary ||
            this._stateHash(BASE) !== bootstrap.checkpoint.hash ||
            !equalBytes(BASE.bytes, bytes(bootstrap.checkpoint.bytes))
        ) {
            throw new Error('resume checkpoint does not match retained agreement');
        }
        const SEQUENCES = BASE.commandSequences
            ? new Map(BASE.commandSequences)
            : new Map(Object.entries(this.getCommandSequences(BASE.tick)));
        for (let i = 0; i < bootstrap.frames.length; i++) {
            const FRAME = bootstrap.frames[i],
                TICK = BASE.tick + i;
            if (FRAME.tick !== TICK || FRAME.inputs?.length !== this.players.length) {
                throw new Error('resume input suffix shape');
            }
            for (let p = 0; p < this.players.length; p++) {
                const ID = this.players[p],
                    INCOMING = FRAME.inputs[p],
                    KNOWN = this._inputs[p].get(TICK);
                if (
                    INCOMING?.playerId !== ID ||
                    INCOMING.predicted ||
                    !Array.isArray(INCOMING.commands) ||
                    (!KNOWN && (TICK < this.confirmedBoundary || ID === this.localPlayerId)) ||
                    (KNOWN && !frameEqual(KNOWN, INCOMING))
                ) {
                    throw new Error('resume input conflicts with retained agreement');
                }
                for (const COMMAND of INCOMING.commands) {
                    SEQUENCES.set(ID, Math.max(SEQUENCES.get(ID), COMMAND.sequence));
                }
            }
        }
        for (const ID of this.players) {
            if (bootstrap.commandSequences?.[ID] !== SEQUENCES.get(ID)) {
                throw new Error('resume command sequence conflicts with retained agreement');
            }
        }
        if (
            bootstrap.tick === this.confirmedBoundary &&
            bootstrap.hash !== this.getStateHash(bootstrap.tick)
        ) {
            throw new Error('resume final state conflicts with confirmed boundary');
        }
        return true;
    }
    requestResync(tick) {
        if (this.localFastPath) {
            return false;
        }
        if (this.closed || this._failure) {
            return false;
        }
        integer(tick, 'recovery tick', 0, Math.min(this.tick, this.confirmedTick + 1));
        if (this.localPlayerId === this.authorityPlayerId) {
            return false;
        }
        const PEER = this._peers.get(this.authorityPlayerId);
        if (!PEER?.ready || this._requestedRecovery) {
            return false;
        }
        if (this._recoveryExhausted('attempt-limit')) {
            return false;
        }
        const STATE = this._baseAt(tick);
        if (!STATE) {
            return false;
        }
        tick = STATE.tick;
        const W = beginPacket(TYPE.REQUEST, this._nextSequence(), this._wireTag);
        W.u32(tick);
        const OFFER = this._interval ? this._checkpointOffer(tick) : undefined;
        if (OFFER) {
            writeOffer(W, OFFER);
        }
        if (!this._queue(PEER, W.finish())) {
            return false;
        }
        this._requestedRecovery = {
            tick,
            offer: OFFER,
            inputHash: STATE.inputHash,
            at: this._clock(),
        };
        this._recoveryAttempts++;
        return true;
    }
    _sendSnapshot(peer, tick, offer) {
        if (
            this.localPlayerId !== this.authorityPlayerId ||
            this.resimulating ||
            (!offer && tick > this.confirmedTick + 1)
        ) {
            return;
        }
        const STATE = offer ? this._commonCheckpoint(tick, offer) : this._history.get(tick);
        if (!STATE) {
            if (offer) {
                this._event('checkpoint-deferred', { peerId: peer.id, at: tick });
            }
            return;
        }
        tick = STATE.tick;
        const TRANSFER = ++this._nextTransfer >>> 0,
            COUNT = Math.ceil(STATE.bytes.length / SNAP_CHUNK_BYTES);
        const BEGIN = beginPacket(TYPE.BEGIN, this._nextSequence(), this._wireTag);
        BEGIN.u32(TRANSFER);
        BEGIN.u32(tick);
        BEGIN.u32(STATE.bytes.length);
        BEGIN.u32(this._stateHash(STATE));
        BEGIN.u32(STATE.inputHash);
        BEGIN.u16(COUNT);
        const PACKETS = [BEGIN.finish()];
        let total = PACKETS[0].length;
        for (let i = 0; i < COUNT; i++) {
            const W = beginPacket(TYPE.CHUNK, this._nextSequence(), this._wireTag);
            W.u32(TRANSFER);
            W.u32(i);
            W.raw(STATE.bytes.subarray(i * SNAP_CHUNK_BYTES, (i + 1) * SNAP_CHUNK_BYTES));
            PACKETS.push(W.finish());
            total += PACKETS[i + 1].length;
        }
        if (peer.queuedBytes + total > this.profile.maxQueuedBytes) {
            this._event('recovery-backpressure', {
                peerId: peer.id,
            });
            return;
        }
        for (const P of PACKETS) {
            this._queue(peer, P);
        }
    }
    _beginSnapshot(peer, r, now) {
        const TRANSFER = r.u32(),
            TICK = r.u32(),
            TOTAL = r.u32(),
            HASH_LOCAL = r.u32(),
            INPUT_HASH = r.u32(),
            COUNT = r.u16();
        r.end();
        const BUSY = this._incomingSnapshot;
        if (BUSY) {
            if (
                peer.id === this.authorityPlayerId &&
                TRANSFER === BUSY.transfer &&
                TICK === BUSY.tick &&
                TOTAL === BUSY.total &&
                HASH_LOCAL === BUSY.hash &&
                INPUT_HASH === BUSY.inputHash &&
                COUNT === BUSY.count
            ) {
                return;
            }
            throw new Error('another snapshot candidate is active');
        }
        if (
            peer.id !== this.authorityPlayerId ||
            !this._requestedRecovery ||
            (this._requestedRecovery.offer
                ? !advertised(this._requestedRecovery.offer, this._requestedRecovery.tick, TICK)
                : this._requestedRecovery.tick !== TICK) ||
            INPUT_HASH !== this._history.get(TICK)?.inputHash ||
            !this._history.get(TICK) ||
            TICK > this.confirmedTick + 1 ||
            !TOTAL ||
            TOTAL > this.profile.maxSnapshotBytes ||
            COUNT !== Math.ceil(TOTAL / SNAP_CHUNK_BYTES) ||
            this._incomingSnapshot
        ) {
            throw new Error('snapshot candidate metadata');
        }
        this._incomingSnapshot = {
            transfer: TRANSFER,
            tick: TICK,
            total: TOTAL,
            hash: HASH_LOCAL,
            inputHash: INPUT_HASH,
            count: COUNT,
            bytes: new Uint8Array(TOTAL),
            seen: new Uint8Array(COUNT),
            received: 0,
            started: now,
        };
    }
    _snapshotChunk(peer, r) {
        const TRANSFER = r.u32(),
            INDEX = r.u32(),
            CANDIDATE = this._incomingSnapshot;
        if (
            peer.id !== this.authorityPlayerId ||
            !CANDIDATE ||
            TRANSFER !== CANDIDATE.transfer ||
            INDEX >= CANDIDATE.count
        ) {
            throw new Error('snapshot transfer');
        }
        const CHUNK_LOCAL = r.raw(r.data.length - r.offset);
        r.end();
        const EXPECTED = Math.min(SNAP_CHUNK_BYTES, CANDIDATE.total - INDEX * SNAP_CHUNK_BYTES);
        if (CHUNK_LOCAL.length !== EXPECTED) {
            throw new RangeError('snapshot chunk length');
        }
        const START = INDEX * SNAP_CHUNK_BYTES;
        if (CANDIDATE.seen[INDEX]) {
            if (!equalBytes(CANDIDATE.bytes.subarray(START, START + EXPECTED), CHUNK_LOCAL)) {
                throw new Error('conflicting snapshot chunk');
            }
            return;
        }
        CANDIDATE.bytes.set(CHUNK_LOCAL, START);
        CANDIDATE.seen[INDEX] = 1;
        CANDIDATE.received++;
        if (CANDIDATE.received === CANDIDATE.count) {
            this._commitSnapshot(CANDIDATE);
        }
    }
    _rejectSnapshot(reason) {
        this._incomingSnapshot = null;
        this._requestedRecovery = null;
        this._metrics.rejectedSnapshots++;
        this._event('recovery-rejected', {
            reason,
        });
        this._recoveryExhausted(reason);
    }
    _recoveryExhausted(reason) {
        if (this._recoveryAttempts < this.profile.maxRecoveryAttempts) {
            return false;
        }
        this._fail('desync-unrecoverable', {
            reason,
            attempts: this._recoveryAttempts,
            authorityPlayerId: this.authorityPlayerId,
        });
        return true;
    }
    _commitSnapshot(candidate) {
        if (
            this.resimulating ||
            !this._history.get(candidate.tick) ||
            hashBytes(candidate.bytes) !== candidate.hash
        ) {
            this._rejectSnapshot('expired or corrupt candidate');
            return;
        }
        const STARTED = nowMs(),
            ORIGINAL = this._save();
        this._replaying = true;
        try {
            if (
                this.adapter.validateSnapshot(candidate.bytes.slice(), {
                    tick: candidate.tick,
                }) !== true
            ) {
                throw new Error('adapter rejected candidate');
            }
            this.adapter.load(candidate.bytes.slice());
            if (!equalBytes(this._saveView(), candidate.bytes)) {
                throw new Error('snapshot round-trip changed candidate');
            }
            const JOB = {
                candidate,
                original: ORIGINAL,
                current: this.tick,
                next: candidate.tick,
                inputHash: candidate.inputHash,
                commandSequences: this._history.get(candidate.tick).commandSequences,
                state: candidate.bytes.slice(),
                staged: [],
                stagedInputs: [],
                stageBytes: 0,
            };
            this._incomingSnapshot = null;
            const REPAIR = this._interval ? this._repairTick(candidate.tick, JOB.current) : -1;
            while (JOB.next < JOB.current) {
                const T = JOB.next,
                    INPUTS = this._resolve(T);
                runSimulationFrame(this.adapter, {
                    tick: T,
                    tickRate: this.profile.tickRate,
                    inputs: INPUTS,
                    resimulating: true,
                    recovering: true,
                });
                JOB.inputHash = this._hashInputFrame(T, INPUTS, JOB.inputHash);
                JOB.commandSequences = executedSequences(JOB.commandSequences, INPUTS);
                const LOCKSTEP = this.profile.mode === 'lockstep';
                if (LOCKSTEP ? this._checkpointDue(T + 1) : T + 1 === REPAIR) {
                    JOB.state = this._save();
                    JOB.staged.push({
                        tick: T + 1,
                        bytes: JOB.state,
                        inputHash: JOB.inputHash,
                        commandSequences: JOB.commandSequences,
                    });
                    JOB.stageBytes += JOB.state.length;
                }
                if (!LOCKSTEP) {
                    JOB.stagedInputs.push([T, INPUTS]);
                }
                if (!this._recordReplay && T + 1 === this._replay.ticks) {
                    JOB.replayFinalHash = hashBytes(this._saveView());
                }
                JOB.next++;
                this._metrics.resimulatedTicks++;
                if (JOB.stageBytes > this.profile.maxHistoryBytes) {
                    throw new RangeError('candidate replay byte budget');
                }
            }
            // Construct a complete replacement ring before exposing either game or runtime state.
            const REPLACEMENT = this._newHistory();
            for (const STATE of this._history.slots) {
                if (STATE && STATE.tick < JOB.candidate.tick) {
                    REPLACEMENT.put(STATE);
                }
            }
            REPLACEMENT.put({
                tick: JOB.candidate.tick,
                bytes: JOB.candidate.bytes,
                hash: JOB.candidate.hash,
                inputHash: JOB.candidate.inputHash,
                commandSequences: this._history.get(JOB.candidate.tick).commandSequences,
            });
            for (const STATE of JOB.staged) {
                REPLACEMENT.put(STATE);
            }
            const USED = new Map(this._used);
            for (const [T, INPUTS] of JOB.stagedInputs) {
                USED.set(T, INPUTS);
            }
            this._commandSequences = JOB.commandSequences;
            this._history = REPLACEMENT;
            this._used = USED;
            this._inputHash = JOB.inputHash;
            this._currentState = null;
            this._replayFinalState = null;
            if (!this._recordReplay && JOB.candidate.tick === this._replay.ticks) {
                this._replayFinalHash = JOB.candidate.hash;
            }
            if (JOB.replayFinalHash !== undefined) {
                this._replayFinalHash = JOB.replayFinalHash;
            }
            this._requestedRecovery = null;
            this._recoveryAttempts = 0;
            this._metrics.recoveries++;
            this._event('recovered', {
                from: JOB.candidate.tick,
                target: JOB.current,
            });
        } catch (error) {
            this.adapter.load(ORIGINAL.slice());
            this._rejectSnapshot(error.message);
        } finally {
            this._replaying = false;
            this._metrics.latestResimulationMs = nowMs() - STARTED;
            this._window.cost += this._metrics.latestResimulationMs;
            this._window.costSamples++;
        }
    }
    _recordConfirmed() {
        if (this.localFastPath || !this._recordReplay || this.resimulating || this._failure) {
            return;
        }
        this._replayFinalState = this._history.get(this._replay.ticks) ?? this._replayFinalState;
        const THROUGH = Math.min(this.confirmedTick, this.tick - 1);
        const FRAMES = (this._replayScratch ??= new Array(this.players.length));
        for (let t = this._replay.ticks; t <= THROUGH; t++) {
            for (let i = 0; i < FRAMES.length; i++) {
                FRAMES[i] = this._inputs[i].get(t);
            }
            const N = this._replayFrameBytes(FRAMES);
            if (this._replayBytes + N > this.profile.maxReplayBytes) {
                this._replayFinalHash = this._stateHash(
                    this._replayFinalState ?? (this._interval ? this._stateAt(t) : undefined),
                );
                this._replayFinalState = null;
                this._recordReplay = false;
                this._event('replay-capacity');
                return;
            }
            // 확정 frame은 바로 리플레이 바이트로 덧붙이고 frame 객체는 쌓지 않습니다(앞 256틱만 synctest용 참조).
            this._replay.push(t, FRAMES);
            this._replayBytes += N;
            this._replayFinalState = this._history.get(t + 1);
        }
    }
    exportSyncTestFrames({ maxFrames = 32 } = {}) {
        if (this.localFastPath) {
            throw new Error('replay unavailable in local fast path');
        }
        integer(maxFrames, 'maxFrames', 1, 256);
        if (this.resimulating) {
            throw new Error('finish rollback before exporting synctest frames');
        }
        this._recordConfirmed();
        return {
            initialState: this._initialState.slice(),
            players: [...this.players],
            inputSize: this.inputSize,
            tickRate: this.profile.tickRate,
            initialTick: 0,
            frames: this._replay.frames.slice(0, maxFrames).map((f) => ({
                tick: f.tick,
                inputs: f.inputs.map((x, index) => ({
                    ...copyFrame(x),
                    playerId: this.players[index],
                    predicted: false,
                })),
            })),
        };
    }
    exportReplay() {
        return this._exportReplay(Infinity);
    }
    /** `ticks`보다 뒤에 기록된 확정 틱은 빼고 내보냅니다(RoomSession 세대 경계). */
    _exportReplay(ticks) {
        if (this.localFastPath && !this._initialState) {
            throw new Error('replay unavailable in local fast path without recordReplay');
        }
        if (this.resimulating) {
            throw new Error('finish rollback before exporting replay');
        }
        this._recordConfirmed();
        const TICK = Math.min(this._replay.ticks, ticks);
        // 경계로 자를 때는 그 경계의 보관 상태만 씁니다(현재 상태·마지막 기록 상태는 경계 뒤).
        const HASH_LOCAL =
            TICK < this._replay.ticks
                ? this._stateHash(this._stateAt(TICK))
                : this.localFastPath
                  ? this._recordReplay
                      ? hashBytes(this._saveView())
                      : this._replayFinalHash
                  : (this._stateHash(this._stateAt(TICK)) ??
                    this._stateHash(this._replayFinalState) ??
                    this._replayFinalHash);
        if (TICK > 0 && HASH_LOCAL === undefined) {
            throw new Error('replay final boundary is unavailable after fatal restoration failure');
        }
        return {
            version: REPLAY_FORMAT_VERSION,
            simulationVersion: this.simulationVersion,
            seed: this.seed,
            players: [...this.players],
            inputSize: this.inputSize,
            tickRate: this.profile.tickRate,
            initialState: this._initialState.slice(),
            ...this._replay.export(TICK),
            tick: TICK,
            hash: HASH_LOCAL ?? hashBytes(this._initialState),
            truncated: !this._recordReplay,
        };
    }
    _prune() {
        const WINDOW_OLDEST = Math.max(0, this.tick - this.profile.stateHistorySize + 1);
        const OLDEST = Math.min(WINDOW_OLDEST, this._history?.oldestTick ?? WINDOW_OLDEST);
        // _used·입력 표에는 지운 경계보다 낮은 tick이 다시 들어오지 않습니다(새 기록은 보관 중인 상태 이후 tick).
        // 그래서 경계부터 올라가며 지우면 전체 순회와 같은 결과입니다.
        const USED_LIMIT = OLDEST - 1;
        for (let t = this._usedPruned; t < USED_LIMIT; t++) {
            this._used.delete(t);
        }
        this._usedPruned = Math.max(this._usedPruned, USED_LIMIT);
        for (const PEER of this._peers.values()) {
            if (PEER.reservations) {
                for (const T of PEER.reservations.keys()) {
                    if (T < OLDEST) {
                        PEER.reservations.delete(T);
                    }
                }
            }
            if (PEER.reservedCommands) {
                for (const [SEQ, C] of PEER.reservedCommands) {
                    if (C.executeTick < OLDEST) {
                        PEER.reservedCommands.delete(SEQ);
                    }
                }
            }
            if (PEER.reservationAcks) {
                for (const T of PEER.reservationAcks.keys()) {
                    if (T < OLDEST) {
                        PEER.reservationAcks.delete(T);
                    }
                }
            }
        }
        const MIN_ACK = this._minAck();
        for (let i = 0; i < this._inputs.length; i++) {
            // 로컬 입력은 모든 peer가 받았다고 알린 tick까지만 지웁니다.
            const LIMIT = i === this._local ? Math.min(OLDEST, MIN_ACK + 1) : OLDEST;
            const MAP = this._inputs[i];
            for (let t = this._inputsPruned[i]; t < LIMIT; t++) {
                MAP.delete(t);
            }
            this._inputsPruned[i] = Math.max(this._inputsPruned[i], LIMIT);
        }
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        for (const PEER of this._peers.values()) {
            try {
                PEER.detach();
            } finally {
                PEER.transport.close?.();
            }
        }
        this._peers.clear();
        this._localReservations.clear();
        this._localCaptures.length = 0;
        this._incomingSnapshot = null;
        this._pendingCommands.length = 0;
        this._event('closed');
    }
}
