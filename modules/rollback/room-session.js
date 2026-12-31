import {
    createSession,
    createSessionFromBoundary,
    createLocalFastPathSession,
    resolveSnapshotInterval,
} from './core.js';
import { Availability, availabilityConfig } from './availability.js';
import { createBootstrapReplay } from './bootstrap.js';
import { profiles, PROTOCOL_VERSION, CHUNK_SIZE, MAGIC } from '../_rollback-shared/protocol.js';
import { createValueCodec } from '../deterministic/value-codec.js';
import {
    bytes,
    compareIds,
    equalIds,
    hashBytes,
    integer,
    nowMs,
    ByteBuffer,
    saveSnapshot,
} from '../deterministic/utilities.js';

class RoomSessionRules {
    static ordered(ids) {
        return [...ids].sort(compareIds);
    }

    static idValid(id) {
        return typeof id === 'string' && id.length > 0 && id.length <= 128;
    }
}

/** A membership boundary composes fixed-roster sessions, never game worlds. */
export function createRoomSession(options) {
    return new RoomSession(options);
}
const ROOM_MAGIC = 0x31524d44,
    WIRE_HEADER = 24,
    MAX_EPOCH = 65534;
const BRANCH_MAGIC = 0x32424d44,
    BRANCH_HEADER = 36;

export class RoomSession {
    constructor({
        mode = 'local',
        room,
        localPlayerId = room?.localPlayerId ?? 'local',
        sessionId = room?.sessionId ?? 'local',
        simulationVersion,
        seed = 1,
        inputSize,
        profile = profiles.lockstep,
        adapter,
        membership = {},
        clock = nowMs,
        onEvent = () => {},
        availability = {},
        roomOwnerId = room?.coordinatorId ?? localPlayerId,
        localFastPath = false,
        recordReplay = false,
    } = {}) {
        if (
            !['local', 'online'].includes(mode) ||
            !RoomSessionRules.idValid(localPlayerId) ||
            !RoomSessionRules.idValid(sessionId)
        ) {
            throw new TypeError('room session identity/mode');
        }
        if (typeof localFastPath !== 'boolean' || typeof recordReplay !== 'boolean') {
            throw new TypeError('localFastPath/recordReplay');
        }
        integer(inputSize, 'inputSize', 1, 1024);
        if (!RoomSessionRules.idValid(simulationVersion) || sessionId.length > 116) {
            throw new TypeError('room simulationVersion/sessionId');
        }
        if (mode === 'local' && room) {
            throw new TypeError('local room cannot own online transport');
        }
        if (profile.mode && !['lockstep', 'rollback'].includes(profile.mode)) {
            throw new TypeError('session mode');
        }
        if (
            !adapter ||
            ['step', 'saveInto', 'load', 'validateSnapshot', 'applyMembership'].some(
                (k) => typeof adapter[k] !== 'function',
            )
        ) {
            throw new TypeError('room simulation adapter');
        }
        if (
            mode === 'online' &&
            (!room ||
                typeof room.subscribe !== 'function' ||
                typeof room.connectMesh !== 'function' ||
                typeof room.setRoster !== 'function')
        ) {
            throw new TypeError('dynamic room capability');
        }
        if (typeof clock !== 'function' || typeof onEvent !== 'function') {
            throw new TypeError('room session capability');
        }
        this.mode = mode;
        this.room = room;
        this.localPlayerId = localPlayerId;
        this.sessionId = sessionId;
        this.simulationVersion = simulationVersion;
        this.seed = seed;
        this.inputSize = inputSize;
        this.adapter = adapter;
        this.clock = clock;
        this.onEvent = onEvent;
        this.membership = Object.freeze({
            maxPlayers: 5,
            transitionTimeoutMs: 15000,
            reconnectGraceMs: 10000,
            joinRetryMs: 500,
            maxCatchupSteps: 4,
            maxTransferBytes: 8 * 1024 * 1024,
            maxControlMessagesPerPulse: 32,
            snapshotBudgetMs: 8,
            ...membership,
        });
        for (const [K, V] of Object.entries(this.membership)) {
            integer(V, K, 1, 0x7fffffff);
        }
        integer(this.membership.maxCatchupSteps, 'maxCatchupSteps', 1, 8192);
        integer(this.membership.maxPlayers, 'maxPlayers', 1, 8);
        integer(this.membership.maxTransferBytes, 'maxTransferBytes', CHUNK_SIZE, 128 * 1024 * 1024);
        const SIMULATION_MODE = profile.mode ?? 'lockstep';
        if (localFastPath && (mode !== 'local' || SIMULATION_MODE !== 'lockstep')) {
            throw new TypeError('localFastPath requires a local lockstep RoomSession');
        }
        const PROFILE = {
            ...(SIMULATION_MODE === 'rollback' ? profiles.action : profiles.lockstep),
            ...profile,
            mode: SIMULATION_MODE,
            adaptiveInputDelay: SIMULATION_MODE === 'rollback' ? (profile.adaptiveInputDelay ?? true) : false,
        };
        // 합류 대기 중에는 아직 core가 없다. 생략한 간격도 같은 규칙으로 정해 계약을 비교한다.
        const INTERVAL = resolveSnapshotInterval(PROFILE);
        if (INTERVAL !== undefined) {
            PROFILE.confirmedSnapshotIntervalTicks = INTERVAL;
        }
        this.profile = Object.freeze(PROFILE);
        this.localFastPath = localFastPath;
        this.availability = availabilityConfig(availability);
        if (localFastPath && this.availability.mode !== 'strict') {
            throw new TypeError('localFastPath requires strict availability');
        }
        // available mode feeds the adapter a live roster that a replay segment does not carry.
        if (recordReplay && this.availability.mode !== 'strict') {
            throw new TypeError('recordReplay requires strict availability');
        }
        this.recordReplay = recordReplay;
        this._replaySegments = [];
        if (!RoomSessionRules.idValid(roomOwnerId)) {
            throw new TypeError('roomOwnerId');
        }
        this.roomOwnerId = roomOwnerId;
        this.codec = createValueCodec({
            maxBytes: this.membership.maxTransferBytes,
            maxEntries: Math.min(this.membership.maxTransferBytes, 1000000),
            maxDepth: 32,
        });
        this.contract = hashBytes(
            this.codec.encode({
                version: SIMULATION_MODE === 'rollback' ? 3 : 2,
                protocol: PROTOCOL_VERSION,
                mode: this.profile.mode,
                rollbackWindowTicks: this.profile.rollbackWindowTicks,
                stateHistorySize: this.profile.stateHistorySize,
                simulationVersion,
                seed,
                inputSize,
                maxPlayers: this.membership.maxPlayers,
                tickRate: this.profile.tickRate,
                baseInputDelayTicks: this.profile.baseInputDelayTicks,
                checksumInterval: this.profile.checksumInterval,
                ...(INTERVAL === undefined ? {} : { confirmedSnapshotIntervalTicks: INTERVAL }),
                ...(this.availability.mode === 'available'
                    ? {
                          availability: this.availability,
                      }
                    : {}),
            }),
        );
        this.epoch = room?.epoch ?? 0;
        this.baseTick = 0;
        this.coordinatorId = room?.coordinatorId ?? localPlayerId;
        this.players = Object.freeze(RoomSessionRules.ordered(mode === 'online' ? room.players : [localPlayerId]));
        this.activePlayers = this.players;
        this._availability = this.availability.mode === 'available' ? new Availability(this) : null;
        this._retainedCommandSequences = Object.fromEntries(this.players.map((id) => [id, 0]));
        this._suspendedCommands = null;
        this.closed = false;
        this._failure = null;
        this._core = null;
        this._transition = null;
        this._links = new Map();
        this._retirePeers = new Map();
        this._admissionQueue = new Map();
        this._incoming = [];
        this._incomingBytes = 0;
        this._lastInput = new Uint8Array(inputSize);
        this._pendingBeforeJoin = [];
        this._messageSequence = 0;
        this._joinSent = false;
        this._startedAt = clock();
        this._interruptedAt = null;
        this._leavePromise = null;
        this._leaveResolve = null;
        this._leaveReject = null;
        this._stats = {
            transitions: 0,
            bootstrapBytes: 0,
            bootstrapTicks: 0,
            rejectedMessages: 0,
            sentControlBytes: 0,
            receivedControlBytes: 0,
            membershipPrepareMs: 0,
            membershipCommitMs: 0,
            bootstrapPrepareMs: 0,
            bootstrapPulseMs: 0,
            maxBoundaryTaskMs: 0,
            boundaryLongTasks: 0,
        };
        this._totals = {
            snapshotSaves: 0,
            serializedSnapshotBytes: 0,
            stateHashComputations: 0,
            hashedStateBytes: 0,
        };
        if (mode === 'local' || (this.players.includes(localPlayerId) && !room?.resumed)) {
            this.adapter.applyMembership({
                epoch: this.epoch,
                tick: 0,
                players: [...this.players],
                joined: [...this.players],
                left: [],
                coordinatorId: this.coordinatorId,
                reason: 'initial',
            });
            this._startCore();
        }
        if (room) {
            this._unsubscribeRoom = room.subscribe((event) => {
                if (this.closed || this.failure) {
                    return;
                }
                if (event.type === 'peer-connected') {
                    this._attach(event.peerId, event.transport);
                }
                if (event.type === 'peer-disconnected') {
                    if (this._availability) {
                        const LINK = this._links.get(event.peerId);
                        if (LINK) {
                            LINK.available = false;
                            LINK.queue.length = 0;
                            LINK.queuedBytes = 0;
                            LINK.incoming = null;
                            LINK.branchIncoming = null;
                            LINK.future.length = 0;
                        }
                        this._availability.invalidatePeer(event.peerId);
                    }
                    if (
                        !this.players.includes(event.peerId) &&
                        !this._transition?.participants.includes(event.peerId)
                    ) {
                        const LINK = this._links.get(event.peerId);
                        LINK?.unsubscribe?.();
                        LINK?.detachCore?.();
                        this._links.delete(event.peerId);
                    }
                    this._event('peer-disconnected', {
                        peerId: event.peerId,
                        reason: event.reason,
                    });
                }
                if (event.type === 'room-failed') {
                    this._fail('transport-failed', {
                        reason: event.reason,
                    });
                }
            });
            for (const [ID, TRANSPORT] of room.transports) {
                this._attach(ID, TRANSPORT);
            }
        }
    }
    get tick() {
        return this.baseTick + (this._core?.tick ?? 0);
    }
    get confirmedTick() {
        return this._core ? this.baseTick + Math.min(this._core.tick - 1, this._core.confirmedTick) : this.baseTick - 1;
    }
    // 예측이 빗나가면 해당 구간의 임시 저장본이 폐기되어 확정본 간격이 N보다 길 수 있다.
    get _bootstrapSuffixLimit() {
        return this.profile.mode === 'rollback' ? this.profile.stateHistorySize : this.profile.checksumInterval;
    }
    get inputDelay() {
        return this._core?.inputDelay ?? this.profile.baseInputDelayTicks;
    }
    /** Global tick metadata; command sequences retain their core-assigned values. */
    get localInputState() {
        const STATE = this._core?.localInputState;
        if (!STATE) {
            return null;
        }
        return {
            ...STATE,
            epoch: this.epoch,
            baseTick: this.baseTick,
            tick: this.tick,
            confirmedTick: this.confirmedTick,
            captures: STATE.captures.map((c) => ({
                ...c,
                captureTick: c.captureTick + this.baseTick,
                executeTick: c.executeTick + this.baseTick,
                commands: c.commands.map((command) => ({
                    ...command,
                    executeTick: command.executeTick + this.baseTick,
                })),
            })),
            capture: STATE.capture
                ? {
                      ...STATE.capture,
                      captureTick: STATE.capture.captureTick + this.baseTick,
                      executeTick: STATE.capture.executeTick + this.baseTick,
                      commands: STATE.capture.commands.map((c) => ({
                          ...c,
                          executeTick: c.executeTick + this.baseTick,
                      })),
                  }
                : null,
        };
    }
    /** core가 없으면 null. 있으면 마지막 로컬 capture sequence(core마다 새로 셈). */
    get localCaptureSequence() {
        return this._core ? this._core.localCaptureSequence : null;
    }
    /** core의 readLocalCaptures 결과를 전역 tick으로 제자리에서 바꿉니다(항목은 호출마다 새 복사본). */
    readLocalCaptures(afterSequence, out) {
        out.length = 0;
        if (!this._core) {
            return out;
        }
        this._core.readLocalCaptures(afterSequence, out);
        for (let i = 0; i < out.length; i++) {
            const C = out[i];
            C.captureTick += this.baseTick;
            C.executeTick += this.baseTick;
            for (let c = 0; c < C.commands.length; c++) {
                C.commands[c].executeTick += this.baseTick;
            }
        }
        return out;
    }
    get failure() {
        return this._failure ?? this._core?.failure;
    }
    get ready() {
        return (
            !this.closed &&
            !this.failure &&
            !this._availability?.round &&
            !this._availability?.recovering &&
            this._availability?.requested !== 'state-mismatch' &&
            !this._transition &&
            !!this._core?.ready
        );
    }
    get resimulating() {
        return (
            !!this._availability?.round ||
            this._transition?.proposal.reason === 'reconnect' ||
            !!this._transition?.replay ||
            !!this._core?.resimulating
        );
    }
    get pace() {
        return this._core?.pace ?? 1;
    }
    get status() {
        if (this.closed) {
            return 'closed';
        }
        if (this.failure) {
            return 'failed';
        }
        if (
            this._availability?.round ||
            this._availability?.recovering ||
            this._availability?.requested === 'state-mismatch'
        ) {
            return 'resynchronizing';
        }
        if (!this.activePlayers.includes(this.localPlayerId) && this.players.includes(this.localPlayerId)) {
            return 'suspended';
        }
        if (this._transition?.replay) {
            return 'catching-up';
        }
        if (this._transition) {
            return 'membership';
        }
        return this._core?.status ?? 'joining';
    }
    get metrics() {
        const CORE = this._core?.metrics ?? {};
        const SUMS = Object.fromEntries(Object.entries(this._totals).map(([k, v]) => [k, v + (CORE[k] ?? 0)]));
        return {
            ...CORE,
            ...SUMS,
            ...this._stats,
            ...this._availability?.metrics,
            tick: this.tick,
            confirmedTick: this.confirmedTick,
            epoch: this.epoch,
            pendingAdmissions: this._admissionQueue.size,
            controlIncomingBytes: this._incomingBytes,
            controlQueuedBytes: [...this._links.values()].reduce((n, l) => n + l.queuedBytes, 0),
            controlReceivingBytes: [...this._links.values()].reduce((n, l) => n + (l.incoming?.bytes.length ?? 0), 0),
        };
    }
    getPeerState(id) {
        return this._core?.getPeerState(id);
    }
    /** `throughTick`(전역 tick)이 있으면 그 경계 뒤에 확정된 틱은 이 세대 구간에 넣지 않습니다. */
    _replaySegment(throughTick = null) {
        return {
            ...(throughTick === null
                ? this._core.exportReplay()
                : this._core._exportReplay(throughTick - this.baseTick)),
            baseTick: this.baseTick,
            membershipEpoch: this.epoch,
        };
    }
    exportReplay() {
        if (!this.recordReplay) {
            throw new Error('replay requires recordReplay');
        }
        if (this.resimulating) {
            throw new Error('finish rollback before exporting replay');
        }
        return {
            seed: this.seed,
            players: [...this.players],
            segments: [...this._replaySegments, ...(this._core ? [this._replaySegment()] : [])],
        };
    }
    getStateHash(tick = this.tick) {
        return this.resimulating ? undefined : this._core?.getStateHash(tick - this.baseTick);
    }
    _event(type, detail = {}) {
        try {
            this.onEvent({
                type,
                tick: this.tick,
                epoch: this.epoch,
                ...detail,
            });
        } catch {
            // Status observers must not interrupt the room state machine.
        }
    }
    _fail(type, detail = {}) {
        if (this.closed || this._failure) {
            return;
        }
        this._failure = Object.freeze({
            type,
            ...detail,
        });
        try {
            this._availability?.cancel();
        } catch (error) {
            this._failure = Object.freeze({
                type,
                ...detail,
                restoreError: error.message,
            });
        }
        try {
            this._transition?.replay?.cancel();
        } catch {
            // Replay cancellation is best-effort; continue clearing failed transition state.
        }
        try {
            this._transition?.stageJob?.cancel();
        } catch {
            // Staging cancellation is best-effort; continue clearing failed transition state.
        }
        if (this._transition) {
            this._transition.preparedState = null;
            this._transition.stageJob = null;
        }
        this._leaveReject?.(new Error(type));
        this._leaveResolve = this._leaveReject = null;
        this._unsubscribeRoom?.();
        for (const LINK of this._links.values()) {
            LINK.unsubscribe?.();
            LINK.detachCore?.();
        }
        this._links.clear();
        this._incoming.length = 0;
        this._incomingBytes = 0;
        this.room?.close();
        this._event(type, detail);
    }
    _adapter(baseTick = this.baseTick, epoch = this.epoch) {
        const A = this.adapter;
        const CONTEXT_AT = (context = {}) => ({
            ...context,
            tick: (context.tick ?? 0) + baseTick,
            membershipEpoch: epoch,
            ...(this._availability
                ? {
                      players: [...this.players],
                      activePlayers: context.players ?? [...this.activePlayers],
                  }
                : {}),
        });
        return {
            saveInto: (out) => A.saveInto(out),
            load: (data, context) => (context ? A.load(data, context) : A.load(data)),
            ...(typeof A.saveJob === 'function'
                ? {
                      saveJob: () => A.saveJob(),
                  }
                : {}),
            ...(typeof A.prepareSnapshotJob === 'function' && typeof A.loadPreparedSnapshot === 'function'
                ? {
                      prepareSnapshotJob: (data, context) => A.prepareSnapshotJob(data, CONTEXT_AT(context)),
                      loadPreparedSnapshot: (prepared, context) =>
                          A.loadPreparedSnapshot(prepared, CONTEXT_AT(context)),
                  }
                : {}),
            ...(typeof A.prepareSnapshot === 'function' && typeof A.loadPreparedSnapshot === 'function'
                ? {
                      prepareSnapshot: (data, context) => A.prepareSnapshot(data, CONTEXT_AT(context)),
                      loadPreparedSnapshot: (prepared, context) =>
                          A.loadPreparedSnapshot(prepared, CONTEXT_AT(context)),
                  }
                : {}),
            validateSnapshot: (data, context = {}) => A.validateSnapshot(data, CONTEXT_AT(context)),
            step: (context) => {
                // runSimulationFrame already supplies owned frame/command copies.
                context.tick += baseTick;
                context.membershipEpoch = epoch;
                for (const FRAME of context.inputs) {
                    for (const COMMAND of FRAME.commands) {
                        COMMAND.executeTick += baseTick;
                        if (COMMAND.executeTick !== context.tick) {
                            throw new Error('reserved command execution tick');
                        }
                    }
                }
                const START = this._availability ? nowMs() : 0;
                try {
                    return A.step(context);
                } finally {
                    if (this._availability && !context.resimulating) {
                        this._availability.measureStep(Math.max(0, nowMs() - START));
                    }
                }
            },
        };
    }
    _exportBootstrap(options) {
        const BOOTSTRAP = this._core.exportConfirmedBootstrap(options);
        return {
            ...BOOTSTRAP,
            roomCommandSequences: {
                ...this._retainedCommandSequences,
                ...BOOTSTRAP.commandSequences,
            },
        };
    }
    _bootstrapCommandSequences(bootstrap, players) {
        const SEQUENCES = bootstrap.roomCommandSequences;
        if (
            !SEQUENCES ||
            Object.keys(SEQUENCES).length !== players.length ||
            players.some((id) => !Object.hasOwn(SEQUENCES, id))
        ) {
            throw new Error('room command sequence roster');
        }
        for (const ID of players) {
            integer(SEQUENCES[ID], 'room command sequence');
        }
        for (const ID of bootstrap.players) {
            if (SEQUENCES[ID] !== bootstrap.commandSequences[ID]) {
                throw new Error('room command sequence baseline');
            }
        }
        return SEQUENCES;
    }
    _startCore(commandState, commandSequences, boundary) {
        if (commandState) {
            const OFFSET = (commandState.tickOffset ?? 0) - this.baseTick;
            commandState = {
                ...commandState,
                sealedThrough: Math.max(-1, (commandState.sealedThrough ?? -1) + OFFSET),
                commands: commandState.commands.map((c) => ({
                    ...c,
                    executeTick: c.executeTick + OFFSET,
                })),
                inputs: (commandState.inputs ?? [])
                    .filter((f) => f.tick + OFFSET >= 0)
                    .map((f) => ({
                        ...f,
                        tick: f.tick + OFFSET,
                    })),
                tickOffset: 0,
            };
            if (commandState.commands.some((c) => c.executeTick < 0)) {
                throw new Error('reserved command precedes accepted boundary; resynchronization required');
            }
        }
        const OPTIONS = {
            players: [...this.activePlayers],
            localPlayerId: this.localPlayerId,
            authorityPlayerId: this.coordinatorId,
            sessionId: this.sessionId + ':' + this.epoch,
            simulationVersion: this.simulationVersion,
            seed: this.seed,
            inputSize: this.inputSize,
            profile: this.profile,
            snapshotTickOffset: this.baseTick,
            adapter: this._adapter(),
            localCommandState: commandState,
            initialCommandSequences: commandSequences
                ? Object.fromEntries(this.activePlayers.map((id) => [id, commandSequences[id] ?? 0]))
                : undefined,
            clock: this.clock,
            recordReplay: this.recordReplay,
            onEvent: (event) => {
                if (event.type !== 'closed') {
                    this._event(event.type, {
                        ...event,
                        tick: event.tick + this.baseTick,
                        ...(event.schedule
                            ? {
                                  schedule: {
                                      ...event.schedule,
                                      baseTick: this.baseTick,
                                  },
                              }
                            : {}),
                        ...(Array.isArray(event.commands)
                            ? {
                                  commands: event.commands.map((c) => ({
                                      ...c,
                                      executeTick: c.executeTick + this.baseTick,
                                  })),
                              }
                            : {}),
                        ...(Number.isSafeInteger(event.executeTick)
                            ? {
                                  executeTick: event.executeTick + this.baseTick,
                              }
                            : {}),
                        ...(['rollback', 'recovered', 'reconciled'].includes(event.type)
                            ? {
                                  from: event.from + this.baseTick,
                                  target: event.target + this.baseTick,
                                  ...(event.restoredFrom === undefined
                                      ? {}
                                      : { restoredFrom: event.restoredFrom + this.baseTick }),
                              }
                            : {}),
                    });
                }
            },
        };
        if (this.localFastPath && boundary) {
            throw new Error('local fast path cannot install a recovery boundary');
        }
        this._core = boundary
            ? createSessionFromBoundary(OPTIONS, boundary.bytes, boundary.hash)
            : this.localFastPath
              ? createLocalFastPathSession(OPTIONS)
              : createSession(OPTIONS);
        // 방 세대(epoch + 1, MAX_EPOCH 65534라 u16 안)를 core가 헤더에 직접 씁니다. 송수신 때 패킷을 복사하지 않습니다.
        this._core._setWireTag(this.epoch + 1);
        if (this._availability) {
            this._core._delegateRoomRecovery(() => {
                this._availability.requested = 'state-mismatch';
            });
        }
        this.profile = this._core.profile;
        for (const [ID, LINK] of this._links) {
            this._attachCore(ID, LINK);
        }
        for (const PAYLOAD of this._pendingBeforeJoin.splice(0)) {
            this._core.queueCommand(PAYLOAD);
        }
    }
    _attachCore(id, link) {
        link.detachCore?.();
        link.detachCore = null;
        if (!this._core || !this.activePlayers.includes(id) || id === this.localPlayerId) {
            return;
        }
        const EPOCH = this.epoch,
            SESSION = this;
        link.detachCore = this._core.attachTransport(id, {
            get state() {
                return link.transport.state ?? 'open';
            },
            send(data) {
                if (SESSION.closed || EPOCH !== SESSION.epoch) {
                    return false;
                }
                // core 패킷의 헤더에는 이미 EPOCH + 1이 들어 있습니다(setWireTag). 받는 쪽이 보관하지 않으므로 그대로 보냅니다.
                const OUT = data;
                if (!SESSION._availability) {
                    return link.transport.send(OUT);
                }
                const CAPACITY = CHUNK_SIZE - BRANCH_HEADER,
                    FRAGMENTED = OUT.length > CAPACITY;
                for (let offset = 0; offset < OUT.length; offset += CAPACITY) {
                    const PART = OUT.subarray(offset, offset + CAPACITY),
                        ENVELOPE = new Uint8Array(PART.length + BRANCH_HEADER),
                        VIEW = new DataView(ENVELOPE.buffer);
                    VIEW.setUint32(0, BRANCH_MAGIC, true);
                    ENVELOPE[4] = 1;
                    ENVELOPE[5] = FRAGMENTED ? 1 : OUT[5];
                    VIEW.setUint32(8, new DataView(OUT.buffer, OUT.byteOffset).getUint32(8, true), true);
                    VIEW.setUint32(12, offset, true);
                    VIEW.setUint32(16, OUT.length, true);
                    ENVELOPE.set(SESSION._availability.wireBranch, 20);
                    ENVELOPE.set(PART, BRANCH_HEADER);
                    if (link.transport.send(ENVELOPE) === false) {
                        return false;
                    }
                }
                return true;
            },
            subscribe(fn) {
                link.coreReceive = fn;
                return () => {
                    if (link.coreReceive === fn) {
                        link.coreReceive = null;
                    }
                };
            },
            subscribeStatus(fn) {
                return link.transport.subscribeStatus?.(fn) ?? (() => {});
            },
        });
        for (const PACKET of link.future.splice(0)) {
            this._receiveWire(id, link, PACKET);
        }
    }
    _availabilityLinkReady(id) {
        if (id === this.localPlayerId) {
            return true;
        }
        const LINK = this._links.get(id);
        if (!LINK || LINK.available === false || this.room?.transports?.get(id) !== LINK.transport) {
            return false;
        }
        const STATE = LINK.transport.state;
        return STATE === undefined || STATE === 'open';
    }
    _currentAvailabilityMessage(message) {
        return (
            !this._availability ||
            !message.link ||
            (this._links.get(message.from) === message.link && this._availabilityLinkReady(message.from))
        );
    }
    _attach(id, transport) {
        if (!RoomSessionRules.idValid(id) || id === this.localPlayerId || !transport?.send || !transport.subscribe) {
            return;
        }
        const OLD = this._links.get(id);
        if (OLD?.transport === transport && OLD?.available !== false) {
            return;
        }
        if (OLD) {
            this._availability?.invalidatePeer(id);
        }
        OLD?.unsubscribe?.();
        OLD?.detachCore?.();
        const LINK = {
            transport,
            available: true,
            queue: [],
            queuedBytes: 0,
            incoming: null,
            coreReceive: null,
            future: [],
            detachCore: null,
            lastControlSerial: 0,
        };
        this._links.set(id, LINK);
        LINK.unsubscribe = transport.subscribe((data) => {
            if (!this.closed && this._links.get(id) === LINK) {
                this._receiveWire(id, LINK, data);
            }
        });
        this._attachCore(id, LINK);
        // The retained Core performs a fresh handshake on a replacement transport.
        if (!this._core && id === this.coordinatorId) {
            this._joinSent = false;
        }
    }
    _boundaryFrozen() {
        if (
            this._availability?.round ||
            this._availability?.recovering ||
            this._availability?.requested === 'state-mismatch'
        ) {
            return true;
        }
        const TR = this._transition;
        return (
            !!TR &&
            (TR.proposal.reason === 'reconnect' || !!TR.stageJob || !!TR.preparedState || TR.applied || !!TR.replay)
        );
    }
    _receiveWire(id, link, raw) {
        if (this._availability && !this._availabilityLinkReady(id)) {
            return;
        }
        try {
            let data = bytes(raw);
            if (
                this._availability &&
                data.length >= BRANCH_HEADER &&
                new DataView(data.buffer, data.byteOffset).getUint32(0, true) === BRANCH_MAGIC
            ) {
                if (
                    data.length > CHUNK_SIZE ||
                    data[4] !== 1 ||
                    this._availability.wireBranch.some((n, i) => data[20 + i] !== n)
                ) {
                    return;
                }
                const ENVELOPE = new DataView(data.buffer, data.byteOffset),
                    SERIAL = ENVELOPE.getUint32(8, true),
                    OFFSET = ENVELOPE.getUint32(12, true),
                    TOTAL = ENVELOPE.getUint32(16, true);
                const PART = data.subarray(BRANCH_HEADER);
                if (!TOTAL || TOTAL > CHUNK_SIZE || OFFSET + PART.length > TOTAL) {
                    throw new Error('branch wire capacity');
                }
                if (!OFFSET && TOTAL === PART.length) {
                    data = PART;
                } else {
                    if (!OFFSET) {
                        link.branchIncoming = {
                            serial: SERIAL,
                            bytes: new Uint8Array(TOTAL),
                            offset: 0,
                            at: this.clock(),
                        };
                    }
                    const PENDING = link.branchIncoming;
                    if (
                        !PENDING ||
                        PENDING.serial !== SERIAL ||
                        PENDING.bytes.length !== TOTAL ||
                        OFFSET !== PENDING.offset
                    ) {
                        return;
                    }
                    PENDING.bytes.set(PART, OFFSET);
                    PENDING.offset += PART.length;
                    if (PENDING.offset !== TOTAL) {
                        return;
                    }
                    data = PENDING.bytes;
                    link.branchIncoming = null;
                }
            } else if (
                this._availability &&
                data.length >= 4 &&
                new DataView(data.buffer, data.byteOffset).getUint32(0, true) === MAGIC
            ) {
                return;
            }
            if (data.length < 12 || data.length > CHUNK_SIZE) {
                throw new Error('room wire size');
            }
            const VIEW = new DataView(data.buffer, data.byteOffset, data.length),
                MAGIC_LOCAL = VIEW.getUint32(0, true);
            if (MAGIC_LOCAL === MAGIC) {
                if (
                    this._availability?.polled &&
                    this.clock() - this._availability.lastPoll > this.availability.resumeGapMs
                ) {
                    this._availability.recovering = true;
                    this._availability.requested = 'resume';
                }
                const EPOCH = VIEW.getUint16(6, true) - 1;
                if (EPOCH === this.epoch && link.coreReceive && !this._boundaryFrozen()) {
                    // core는 같은 세대 tag를 헤더에서 확인하고 필요한 필드만 복사해 읽습니다.
                    link.coreReceive(data);
                } else if (EPOCH === this.epoch + 1 && this._transition && link.future.length < 64) {
                    link.future.push(data.slice());
                }
                return;
            }
            if (MAGIC_LOCAL !== ROOM_MAGIC || data.length < WIRE_HEADER || data[4] !== 1 || data[5] !== 0) {
                throw new Error('room wire protocol');
            }
            const SERIAL = VIEW.getUint32(8, true),
                TOTAL = VIEW.getUint32(12, true),
                OFFSET = VIEW.getUint32(16, true),
                DIGEST = VIEW.getUint32(20, true);
            if (this._availability && SERIAL <= link.lastControlSerial) {
                return;
            }
            if (!TOTAL || TOTAL > this.membership.maxTransferBytes || OFFSET + data.length - WIRE_HEADER > TOTAL) {
                throw new Error('room wire capacity');
            }
            if (OFFSET === 0) {
                if (this._availability && SERIAL <= link.lastControlSerial) {
                    return;
                }
                if (link.incoming) {
                    throw new Error('overlapping room transfer');
                }
                link.incoming = {
                    serial: SERIAL,
                    bytes: new Uint8Array(TOTAL),
                    offset: 0,
                    digest: DIGEST,
                    startedAt: this.clock(),
                };
            }
            const INCOMING = link.incoming;
            if (
                !INCOMING ||
                INCOMING.serial !== SERIAL ||
                INCOMING.offset !== OFFSET ||
                INCOMING.digest !== DIGEST ||
                INCOMING.bytes.length !== TOTAL
            ) {
                throw new Error('room wire order');
            }
            INCOMING.bytes.set(data.subarray(WIRE_HEADER), OFFSET);
            INCOMING.offset += data.length - WIRE_HEADER;
            this._stats.receivedControlBytes += data.length;
            if (INCOMING.offset === TOTAL) {
                link.incoming = null;
                if (hashBytes(INCOMING.bytes) !== DIGEST) {
                    throw new Error('room wire digest');
                }
                link.lastControlSerial = SERIAL;
                const VALUE = this.codec.decode(INCOMING.bytes);
                // A frozen browser can deliver many heartbeat tasks before its first poll.
                // Keep one newest observation per sender, within the same queue budget.
                if (this._availability && VALUE?.op === 'availability-activity') {
                    const PREVIOUS = this._incoming.findIndex((m) => m.from === id && m.value?.op === VALUE.op);
                    if (PREVIOUS >= 0) {
                        this._incomingBytes -= this._incoming[PREVIOUS].size;
                        this._incoming.splice(PREVIOUS, 1);
                    }
                }
                if (
                    this._incoming.length >= 128 ||
                    this._incomingBytes + TOTAL > this.membership.maxTransferBytes * 2
                ) {
                    throw new Error('room control backlog');
                }
                this._incoming.push({
                    from: id,
                    value: VALUE,
                    size: TOTAL,
                    ...(this._availability ? { link } : {}),
                });
                this._incomingBytes += TOTAL;
            }
        } catch (error) {
            link.incoming = null;
            this._stats.rejectedMessages++;
            if (this.players.includes(id)) {
                this._fail('room-protocol-error', {
                    peerId: id,
                    reason: error.message,
                });
            }
        }
    }
    _send(to, op, detail = {}) {
        if (to === this.localPlayerId) {
            this._incoming.push({
                from: to,
                value: {
                    op,
                    sessionId: this.sessionId,
                    contract: this.contract,
                    ...detail,
                },
            });
            return;
        }
        const LINK = this._links.get(to);
        if (!LINK) {
            throw new Error('room peer unavailable: ' + to);
        }
        const BODY = this.codec.encode({
            op,
            sessionId: this.sessionId,
            contract: this.contract,
            ...detail,
        });
        const CHUNKS = Math.ceil(BODY.length / (CHUNK_SIZE - WIRE_HEADER)),
            BUDGET = BODY.length + CHUNKS * WIRE_HEADER;
        if (LINK.queuedBytes + BUDGET > this.membership.maxTransferBytes * 2) {
            throw new Error('room send queue capacity');
        }
        const SERIAL = ++this._messageSequence >>> 0,
            DIGEST = hashBytes(BODY);
        for (let offset = 0; offset < BODY.length; offset += CHUNK_SIZE - WIRE_HEADER) {
            const SLICE = BODY.subarray(offset, offset + CHUNK_SIZE - WIRE_HEADER),
                PACKET = new Uint8Array(WIRE_HEADER + SLICE.length),
                VIEW = new DataView(PACKET.buffer);
            VIEW.setUint32(0, ROOM_MAGIC, true);
            PACKET[4] = 1;
            VIEW.setUint32(8, SERIAL, true);
            VIEW.setUint32(12, BODY.length, true);
            VIEW.setUint32(16, offset, true);
            VIEW.setUint32(20, DIGEST, true);
            PACKET.set(SLICE, WIRE_HEADER);
            LINK.queue.push(PACKET);
            LINK.queuedBytes += PACKET.length;
        }
    }
    _broadcast(ids, op, detail = {}) {
        for (const ID of ids) {
            this._send(ID, op, detail);
        }
    }
    _flush() {
        for (const [ID, LINK] of this._links) {
            if (this._availability && !this._availabilityLinkReady(ID)) {
                continue;
            }
            let count = 0;
            while (LINK.queue.length && count++ < 16) {
                const DATA = LINK.queue[0];
                if (LINK.transport.send(DATA) === false) {
                    break;
                }
                LINK.queue.shift();
                LINK.queuedBytes -= DATA.length;
                this._stats.sentControlBytes += DATA.length;
            }
        }
    }
    _proposal(joined, left, reason, resumingId = null) {
        if (this._transition || this._availability?.round || this.localPlayerId !== this.coordinatorId) {
            throw new Error('membership coordinator busy');
        }
        if (left.includes(this.localPlayerId)) {
            for (const ID of this._admissionQueue.keys()) {
                this._send(ID, 'reject', {
                    reason: 'coordinator-changing',
                });
            }
            this._admissionQueue.clear();
        }
        if (this.epoch >= MAX_EPOCH) {
            throw new Error('room epoch exhausted');
        }
        const PLAYERS = RoomSessionRules.ordered([...this.players.filter((id) => !left.includes(id)), ...joined]);
        if (!PLAYERS.length) {
            this.close();
            return;
        }
        if (PLAYERS.length > this.membership.maxPlayers || new Set(PLAYERS).size !== PLAYERS.length) {
            throw new Error('room capacity');
        }
        const PROPOSAL = {
            epoch: this.epoch + 1,
            oldPlayers: [...this.players],
            players: PLAYERS,
            joined,
            left,
            reason,
            resumingId,
            coordinatorId: PLAYERS.includes(this.coordinatorId) ? this.coordinatorId : PLAYERS[0],
        };
        for (const ID of joined) {
            this._send(ID, 'welcome', {
                epoch: this.epoch,
                players: [...this.players],
            });
        }
        this._acceptProposal(this.localPlayerId, PROPOSAL);
        const TR = this._transition;
        Promise.resolve(this.room?.connectMesh(TR.participants))
            .then(() => {
                if (this.closed || this.failure || this._transition !== TR) {
                    return;
                }
                for (const [ID, TRANSPORT] of this.room?.transports ?? []) {
                    this._attach(ID, TRANSPORT);
                }
                this._broadcast(
                    TR.participants.filter((id) => id !== this.localPlayerId),
                    'propose',
                    {
                        proposal: PROPOSAL,
                    },
                );
            })
            .catch((error) =>
                this._fail('membership-connect-failed', {
                    reason: error.message,
                }),
            );
    }
    _acceptProposal(from, proposal) {
        if (
            from !== this.coordinatorId ||
            this._transition ||
            !proposal ||
            proposal.epoch !== this.epoch + 1 ||
            proposal.epoch > MAX_EPOCH
        ) {
            throw new Error('membership proposal authority/epoch');
        }
        if (
            !Array.isArray(proposal.oldPlayers) ||
            !Array.isArray(proposal.players) ||
            !Array.isArray(proposal.joined) ||
            !Array.isArray(proposal.left)
        ) {
            throw new Error('membership roster shape');
        }
        if (
            !['join', 'leave', 'reconnect'].includes(proposal.reason) ||
            (proposal.reason === 'reconnect' &&
                (!proposal.oldPlayers.includes(proposal.resumingId) || proposal.joined.length || proposal.left.length))
        ) {
            throw new Error('membership reason');
        }
        if (
            !equalIds(proposal.oldPlayers, this.players) ||
            !equalIds(RoomSessionRules.ordered(proposal.players), proposal.players) ||
            !proposal.players.length ||
            proposal.players.length > this.membership.maxPlayers ||
            new Set(proposal.players).size !== proposal.players.length ||
            proposal.players.some((id) => !RoomSessionRules.idValid(id)) ||
            !proposal.players.includes(proposal.coordinatorId) ||
            !equalIds(
                RoomSessionRules.ordered([
                    ...proposal.oldPlayers.filter((id) => !proposal.left.includes(id)),
                    ...proposal.joined,
                ]),
                proposal.players,
            ) ||
            proposal.joined.some((id) => proposal.oldPlayers.includes(id)) ||
            proposal.left.some((id) => !proposal.oldPlayers.includes(id))
        ) {
            throw new Error('membership roster mismatch');
        }
        proposal = Object.freeze({
            ...proposal,
            oldPlayers: Object.freeze([...proposal.oldPlayers]),
            players: Object.freeze([...proposal.players]),
            joined: Object.freeze([...proposal.joined]),
            left: Object.freeze([...proposal.left]),
        });
        const PARTICIPANTS = RoomSessionRules.ordered([...new Set([...proposal.oldPlayers, ...proposal.joined])]);
        if (!PARTICIPANTS.includes(this.localPlayerId)) {
            throw new Error('membership local participant');
        }
        const TR = (this._transition = {
            proposal,
            participants: PARTICIPANTS,
            startedAt: this.clock(),
            prepared: new Map(),
            reached: new Map(),
            installed: new Map(),
            target: null,
            reachedSent: false,
            installSent: false,
            applied: false,
            replay: null,
            commitSent: false,
            committed: new Set(),
        });
        this._event('membership-preparing', {
            proposal,
        });
        Promise.resolve(this.room?.connectMesh(PARTICIPANTS))
            .then(() => {
                if (this.closed || this.failure || this._transition !== TR) {
                    return;
                }
                for (const [ID, TRANSPORT] of this.room?.transports ?? []) {
                    this._attach(ID, TRANSPORT);
                }
                if (this._core?.resimulating) {
                    this._core.poll();
                }
                this._send(from, 'prepared', {
                    epoch: proposal.epoch,
                    tick: this._core ? this.confirmedTick + 1 : -1,
                });
            })
            .catch((error) =>
                this._fail('membership-connect-failed', {
                    reason: error.message,
                }),
            );
    }
    _handle(from, m) {
        if (
            this._availability &&
            m?.op?.startsWith('availability-') &&
            m.sessionId === this.sessionId &&
            m.contract === this.contract
        ) {
            if (this._transition && !this._transition.availability) {
                return;
            }
            this._availability.handle(from, m, this.clock());
            return;
        }
        const PARTICIPANT = this.players.includes(from) || this._transition?.participants.includes(from);
        if (!PARTICIPANT && m?.op !== 'join') {
            this._stats.rejectedMessages++;
            return;
        }
        if (
            [
                'propose',
                'barrier',
                'install',
                'bootstrap',
                'resume-install',
                'commit',
                'reject',
                'leave-busy',
                'welcome',
            ].includes(m?.op) &&
            from !== this.coordinatorId
        ) {
            this._stats.rejectedMessages++;
            return;
        }
        if (!m || m.sessionId !== this.sessionId || m.contract !== this.contract) {
            this._stats.rejectedMessages++;
            if (m?.op === 'join') {
                this._send(from, 'reject', {
                    reason: 'incompatible-session',
                });
            }
            return;
        }
        if (
            m.op === 'welcome' &&
            from === this.coordinatorId &&
            !this._core &&
            !this.room?.resumed &&
            !this._transition
        ) {
            if (
                !Number.isInteger(m.epoch) ||
                m.epoch < this.epoch ||
                m.epoch > MAX_EPOCH ||
                !Array.isArray(m.players) ||
                m.players.length < 1 ||
                m.players.length >= this.membership.maxPlayers ||
                m.players.includes(this.localPlayerId) ||
                !m.players.includes(from) ||
                m.players.some((id) => !RoomSessionRules.idValid(id)) ||
                new Set(m.players).size !== m.players.length ||
                !equalIds(RoomSessionRules.ordered(m.players), m.players)
            ) {
                return;
            }
            this.epoch = m.epoch;
            this.players = Object.freeze([...m.players]);
            this.activePlayers = this.players;
            this.room?.setRoster({
                epoch: this.epoch,
                players: [...this.players],
                coordinatorId: this.coordinatorId,
            });
            return;
        }
        if (m.op === 'retire' && this._departing && from === this.coordinatorId && m.epoch === this.epoch) {
            this._retireApproved = true;
            return;
        }
        if (m.op === 'reject' && from === this.coordinatorId && !this._core) {
            this._fail('join-rejected', {
                reason: m.reason,
            });
            return;
        }
        if (m.op === 'join' && this.localPlayerId === this.coordinatorId) {
            if (this.players.includes(from)) {
                if (m.resume === true && !this._transition) {
                    this._proposal([], [], 'reconnect', from);
                }
                return;
            }
            if (this._transition?.participants.includes(from)) {
                return;
            }
            if (this._availability && this.activePlayers.length !== this.players.length) {
                this._send(from, 'reject', {
                    reason: 'suspended-members',
                });
                return;
            }
            if (this._admissionQueue.has(from)) {
                return;
            }
            const EXPECTED_COUNT = this._transition?.proposal.players.length ?? this.players.length;
            if (EXPECTED_COUNT + this._admissionQueue.size >= this.membership.maxPlayers) {
                this._send(from, 'reject', {
                    reason: 'room-full',
                });
                return;
            }
            this._admissionQueue.set(from, this.clock());
            return;
        }
        if (m.op === 'leave-request' && this.localPlayerId === this.coordinatorId && this.players.includes(from)) {
            if (!this._transition && !this._availability?.round) {
                this._proposal([], [from], 'leave');
            } else {
                this._send(from, 'leave-busy');
            }
            return;
        }
        if (m.op === 'leave-busy' && from === this.coordinatorId) {
            this._leaveReject?.(new Error('membership busy'));
            this._leavePromise = this._leaveResolve = this._leaveReject = null;
            return;
        }
        if (m.op === 'propose') {
            this._acceptProposal(from, m.proposal);
            return;
        }
        const TR = this._transition;
        if (!TR || m.epoch !== TR.proposal.epoch || !TR.participants.includes(from)) {
            return;
        }
        const LEADER = this.coordinatorId === this.localPlayerId;
        if (m.op === 'prepared' && LEADER) {
            if (
                !Number.isSafeInteger(m.tick) ||
                m.tick > 0x7ffffffe ||
                (TR.proposal.oldPlayers.includes(from) && TR.proposal.resumingId !== from
                    ? m.tick < this.baseTick
                    : m.tick !== -1)
            ) {
                throw new Error('membership prepared tick');
            }
            TR.prepared.set(from, m.tick);
            if (TR.prepared.size === TR.participants.length && TR.target === null) {
                const TARGET = Math.max(...TR.prepared.values()),
                    MINIMUM = Math.min(...[...TR.prepared.values()].filter((tick) => tick >= 0));
                // 롤백의 도너는 필요 시 MINIMUM을 재구성할 수 있다. lockstep은 체크섬
                // 체크포인트부터의 입력을 보낼 공간을 남겨 둔다.
                const MARGIN = this.profile.mode === 'rollback' ? 1 : this.profile.checksumInterval;
                if (TARGET - MINIMUM > this.profile.stateHistorySize - MARGIN) {
                    throw new Error('resume boundary exceeds retained history');
                }
                const DONOR = [...TR.prepared]
                    .filter(([, tick]) => tick === TARGET)
                    .map(([id]) => id)
                    .sort(compareIds)[0];
                this._broadcast(TR.participants, 'barrier', {
                    epoch: m.epoch,
                    tick: TARGET,
                    minimum: MINIMUM,
                    donor: DONOR,
                });
            }
        } else if (m.op === 'barrier' && from === this.coordinatorId && TR.target === null) {
            if (
                !Number.isSafeInteger(m.tick) ||
                m.tick > 0x7ffffffe ||
                m.tick < this.baseTick ||
                (this._core && Math.abs(m.tick - this.tick) > this.profile.stateHistorySize - 1)
            ) {
                throw new Error('membership barrier window');
            }
            TR.target = m.tick;
            if (TR.proposal.reason === 'reconnect') {
                TR.donor = m.donor;
                if (!TR.proposal.oldPlayers.includes(TR.donor) || TR.donor === TR.proposal.resumingId) {
                    throw new Error('invalid resume donor');
                }
                if (this.localPlayerId === TR.donor) {
                    this._send(this.coordinatorId, 'resume-source', {
                        epoch: m.epoch,
                        baseTick: this.baseTick,
                        bootstrap: this._exportBootstrap({
                            tick: TR.target - this.baseTick,
                            checkpointAtOrBefore: m.minimum - this.baseTick,
                        }),
                    });
                }
            }
        } else if (m.op === 'reached' && LEADER && TR.proposal.oldPlayers.includes(from)) {
            if (m.tick !== TR.target || !Number.isInteger(m.hash)) {
                throw new Error('membership checkpoint boundary');
            }
            TR.reached.set(from, m.hash);
            if (TR.reached.size === TR.proposal.oldPlayers.length && !TR.installSent) {
                if (new Set(TR.reached.values()).size !== 1) {
                    throw new Error('membership checkpoint mismatch');
                }
                TR.installSent = true;
                const BOOTSTRAP = TR.proposal.joined.length
                    ? this._exportBootstrap({
                          tick: TR.target - this.baseTick,
                      })
                    : null;
                for (const ID of TR.participants) {
                    if (TR.proposal.joined.includes(ID)) {
                        this._send(ID, 'bootstrap', {
                            epoch: m.epoch,
                            baseTick: this.baseTick,
                            bootstrap: BOOTSTRAP,
                            target: TR.target,
                        });
                        this._stats.bootstrapBytes += BOOTSTRAP.checkpoint.bytes.length;
                    } else {
                        this._send(ID, 'install', {
                            epoch: m.epoch,
                            tick: TR.target,
                        });
                    }
                }
            }
        } else if (
            m.op === 'resume-source' &&
            LEADER &&
            from === TR.donor &&
            TR.proposal.reason === 'reconnect' &&
            !TR.installSent
        ) {
            if (m.bootstrap.tick + m.baseTick !== TR.target) {
                throw new Error('resume donor boundary');
            }
            TR.installSent = true;
            this._broadcast(TR.participants, 'resume-install', {
                epoch: m.epoch,
                baseTick: m.baseTick,
                bootstrap: m.bootstrap,
                target: TR.target,
            });
        } else if (
            m.op === 'resume-install' &&
            from === this.coordinatorId &&
            TR.proposal.reason === 'reconnect' &&
            !TR.replay &&
            !TR.stageJob &&
            !TR.preparedState &&
            !TR.applied
        ) {
            this._beginBootstrap(TR, m);
        } else if (
            m.op === 'bootstrap' &&
            from === this.coordinatorId &&
            !this._core &&
            !TR.replay &&
            !TR.stageJob &&
            !TR.preparedState &&
            !TR.applied
        ) {
            this._beginBootstrap(TR, m);
        } else if (m.op === 'install' && from === this.coordinatorId && this._core && !TR.applied) {
            if (m.tick !== TR.target || this.tick < TR.target || this.confirmedTick + 1 < TR.target) {
                throw new Error('membership installation boundary');
            }
            this._applyMembership(TR);
        } else if (m.op === 'installed' && LEADER) {
            if (!Number.isInteger(m.hash)) {
                throw new Error('membership installed hash');
            }
            TR.installed.set(from, m.hash);
            if (TR.installed.size === TR.participants.length && !TR.commitSent) {
                if (new Set(TR.installed.values()).size !== 1) {
                    throw new Error('membership state mismatch');
                }
                TR.commitSent = true;
                this._broadcast(
                    TR.participants.filter((id) => id !== this.localPlayerId),
                    'commit',
                    {
                        epoch: m.epoch,
                        hash: m.hash,
                    },
                );
                // Commit locally only after every reliable control queue accepted the commit bytes.
            }
        } else if (m.op === 'commit' && from === this.coordinatorId) {
            if (!TR.applied || TR.postHash !== m.hash) {
                throw new Error('membership commit without matching preparation');
            }
            this._send(this.coordinatorId, 'committed', {
                epoch: m.epoch,
                hash: TR.postHash,
            });
            this._commit(TR);
        } else if (m.op === 'committed' && LEADER && TR.commitSent && m.hash === TR.postHash) {
            TR.committed.add(from);
        }
    }
    _beginBootstrap(tr, m) {
        return this._boundaryWork('bootstrapPrepareMs', () => this._prepareBootstrap(tr, m));
    }
    _prepareBootstrap(tr, m) {
        if (
            m.target !== tr.target ||
            m.bootstrap.tick + m.baseTick !== tr.target ||
            !Number.isSafeInteger(m.baseTick) ||
            m.baseTick < 0 ||
            (this._core && m.baseTick !== this.baseTick)
        ) {
            throw new Error('bootstrap epoch boundary');
        }
        if (!this._core) {
            this.baseTick = m.baseTick;
        }
        if (this._core && tr.proposal.reason === 'reconnect') {
            this._core.verifyConfirmedBootstrap(m.bootstrap);
        }
        tr.commandSequences = this._bootstrapCommandSequences(m.bootstrap, tr.proposal.oldPlayers);
        tr.boundaryLoaded = true;
        tr.replay = createBootstrapReplay({
            adapter: this._adapter(m.baseTick, this.epoch),
            bootstrap: m.bootstrap,
            maxCatchupSteps: this.membership.maxCatchupSteps,
            maxCatchupMs: this.membership.snapshotBudgetMs,
            maxSnapshotBytes: this.profile.maxSnapshotBytes,
            maxSuffixTicks:
                tr.proposal.reason === 'reconnect' ? this.profile.stateHistorySize : this._bootstrapSuffixLimit,
            maxCommandBytes: this.profile.maxCommandBytes,
            maxPendingCommands: this.profile.maxPendingCommands,
            maxReplayBytes: this.membership.maxTransferBytes,
            simulationVersion: this.simulationVersion,
            inputSize: this.inputSize,
            tickRate: this.profile.tickRate,
            seed: this.seed,
            players: [...this.players],
        });
        this._stats.bootstrapBytes += m.bootstrap.checkpoint.bytes.length;
    }
    _membershipContext(tr) {
        return {
            tick: tr.target,
            membershipEpoch: tr.proposal.epoch,
            simulationVersion: this.simulationVersion,
            tickRate: this.profile.tickRate,
            seed: this.seed,
            players: [...tr.proposal.players],
            ...(tr.proposal.activePlayers
                ? {
                      activePlayers: [...tr.proposal.activePlayers],
                  }
                : {}),
        };
    }
    _boundaryWork(name, work) {
        const STARTED = nowMs();
        try {
            return work();
        } finally {
            const ELAPSED = Math.max(0, nowMs() - STARTED);
            this._stats[name] = ELAPSED;
            this._stats.maxBoundaryTaskMs = Math.max(this._stats.maxBoundaryTaskMs, ELAPSED);
            if (ELAPSED > 50) {
                this._stats.boundaryLongTasks++;
            }
        }
    }
    _applyMembership(tr) {
        return this._boundaryWork('membershipPrepareMs', () => this._prepareMembership(tr));
    }
    _prepareMembership(tr) {
        if (tr.stageJob || tr.preparedState || tr.applied) {
            return;
        }
        if (!tr.boundaryLoaded && this._core && this.tick > tr.target) {
            // 명단 변경은 이미 합의한 정확한 틱에서 적용한다. 저장 간격 사이의 틱은
            // 기존 세대의 core가 확정 입력으로 복원한다. baseTick은 어댑터가 한 번만 더한다.
            const TICK = tr.target - this.baseTick;
            const BOUNDARY =
                this.profile.mode === 'rollback'
                    ? this._core._stateAt(TICK)
                    : this._exportBootstrap({ tick: TICK }).checkpoint;
            if (BOUNDARY?.tick !== TICK) {
                throw new Error('membership boundary snapshot missing');
            }
            this.adapter.load(BOUNDARY.bytes.slice());
            tr.boundaryLoaded = true;
            this._event('rollback', {
                from: tr.target,
                target: this.tick,
                reason: 'membership',
            });
        }
        if (
            typeof this.adapter.prepareMembershipJob === 'function' &&
            typeof this.adapter.loadPreparedSnapshot === 'function'
        ) {
            tr.stageJob = this.adapter.prepareMembershipJob(
                {
                    ...tr.proposal,
                    tick: tr.target,
                },
                this._membershipContext(tr),
            );
            if (!tr.stageJob || typeof tr.stageJob.pulse !== 'function' || typeof tr.stageJob.cancel !== 'function') {
                throw new TypeError('membership preparation job');
            }
            return;
        }
        if (
            typeof this.adapter.prepareMembership === 'function' &&
            typeof this.adapter.loadPreparedSnapshot === 'function'
        ) {
            const CONTEXT = this._membershipContext(tr);
            // The optional adapter capability validates a detached, canonical branch.
            // Live state remains unchanged until the coordinator commits this epoch.
            const STAGED = this.adapter.prepareMembership(
                {
                    ...tr.proposal,
                    tick: tr.target,
                },
                CONTEXT,
            );
            this._acceptPreparedMembership(tr, STAGED);
            return;
        }
        this._snapshotBuffer ??= new ByteBuffer();
        const ROLLBACK = saveSnapshot(this.adapter, this._snapshotBuffer).slice();
        try {
            this.adapter.applyMembership({
                ...tr.proposal,
                tick: tr.target,
            });
            const STATE = saveSnapshot(this.adapter, this._snapshotBuffer);
            if (
                STATE.length > this.profile.maxSnapshotBytes ||
                !this.adapter.validateSnapshot(STATE, {
                    tick: tr.target,
                    membershipEpoch: tr.proposal.epoch,
                })
            ) {
                throw new Error('invalid membership snapshot');
            }
            tr.postHash = hashBytes(STATE);
            tr.postState = STATE.slice();
            this.adapter.load(ROLLBACK);
            tr.applied = true;
            this._installed(tr);
        } catch (error) {
            this.adapter.load(ROLLBACK);
            throw error;
        }
    }
    _acceptPreparedMembership(tr, staged, deferHash = false) {
        const STATE = bytes(staged?.bytes, 'prepared membership snapshot').slice();
        if (!STATE.length || STATE.length > this.profile.maxSnapshotBytes || !staged.prepared) {
            throw new Error('invalid prepared membership snapshot');
        }
        tr.postState = STATE;
        tr.preparedState = staged.prepared;
        if (deferHash) {
            tr.postHash = 2166136261;
            tr.hashOffset = 0;
            return;
        }
        tr.postHash = hashBytes(STATE);
        tr.applied = true;
        this._installed(tr);
    }
    _pulseMembershipPreparation(tr) {
        if (!tr.stageJob && (!tr.preparedState || tr.applied)) {
            return;
        }
        this._boundaryWork('membershipPrepareMs', () => {
            const STARTED = nowMs(),
                BUDGET_MS = this.membership.snapshotBudgetMs;
            if (tr.stageJob) {
                tr.stageJob.pulse({
                    budgetMs: BUDGET_MS,
                });
                if (tr.stageJob.done) {
                    const STAGED = tr.stageJob.result;
                    tr.stageJob = null;
                    this._acceptPreparedMembership(tr, STAGED, true);
                }
            }
            // Use the remainder of this pulse for hashing a completed preparation.
            // For slow pumps, a cheap state must not incur another whole timer interval.
            if (tr.preparedState && !tr.applied && nowMs() - STARTED < BUDGET_MS) {
                do {
                    const END = Math.min(tr.postState.length, tr.hashOffset + 65536);
                    tr.postHash = hashBytes(tr.postState.subarray(tr.hashOffset, END), tr.postHash);
                    tr.hashOffset = END;
                } while (tr.hashOffset < tr.postState.length && nowMs() - STARTED < BUDGET_MS);
                if (tr.hashOffset === tr.postState.length) {
                    tr.applied = true;
                    this._installed(tr);
                }
            }
        });
    }
    _installed(tr) {
        if (tr.availability) {
            this._availability.installed(tr.postHash);
        } else {
            this._send(this.coordinatorId, 'installed', {
                epoch: tr.proposal.epoch,
                hash: tr.postHash,
            });
        }
    }
    _commit(tr) {
        return this._boundaryWork('membershipCommitMs', () => this._commitMembership(tr));
    }
    _commitMembership(tr) {
        const PREVIOUS_COORDINATOR = this.coordinatorId;
        const COMMAND_SEQUENCES = tr.commandSequences ?? {
            ...this._retainedCommandSequences,
            ...this._core?.getCommandSequences(tr.target - this.baseTick),
        };
        let commandState = !tr.discardCommands
            ? (this._core?.exportLocalCommandState({
                  fromTick: Math.min(tr.target - this.baseTick, this._core.confirmedBoundary),
              }) ?? this._suspendedCommands)
            : undefined;
        if (commandState && this._core) {
            commandState = {
                ...commandState,
                tickOffset: this.baseTick,
            };
        }
        commandState ??= COMMAND_SEQUENCES
            ? {
                  sequence: COMMAND_SEQUENCES[this.localPlayerId] ?? 0,
                  lastInput: new Uint8Array(this.inputSize),
                  commands: [],
              }
            : undefined;
        if (commandState && COMMAND_SEQUENCES) {
            const BASELINE = COMMAND_SEQUENCES[this.localPlayerId] ?? 0;
            commandState = {
                ...commandState,
                sequence: Math.max(commandState.sequence, BASELINE),
                commands: commandState.commands.filter((command) => command.sequence > BASELINE),
            };
        }
        if (this.recordReplay && this._core) {
            // Seal this epoch before the post-membership state replaces the adapter state.
            // 경계를 지나 확정까지 간 peer도 구간은 경계(target)에서 끝나야 다음 구간과 겹치지 않습니다.
            this._replaySegments.push(this._replaySegment(tr.target));
        }
        if (tr.preparedState) {
            const PREPARED = tr.preparedState;
            tr.preparedState = null;
            this.adapter.loadPreparedSnapshot(PREPARED, this._membershipContext(tr));
        } else {
            this.adapter.load(tr.postState.slice());
        }
        if (this._core) {
            const METRICS = this._core.metrics;
            for (const K of Object.keys(this._totals)) {
                this._totals[K] += METRICS[K] ?? 0;
            }
            this._core.close();
            this._core = null;
        }
        this.epoch = tr.proposal.epoch;
        this.baseTick = tr.target;
        this.players = Object.freeze([...tr.proposal.players]);
        this.coordinatorId = tr.proposal.coordinatorId;
        this.activePlayers = Object.freeze([...(tr.proposal.activePlayers ?? tr.proposal.players)]);
        this._retainedCommandSequences = Object.fromEntries(
            this.players.map((id) => [id, COMMAND_SEQUENCES?.[id] ?? 0]),
        );
        if (this._availability) {
            for (const ID of this._availability.peers.keys()) {
                if (!this.players.includes(ID)) {
                    this._availability.peers.delete(ID);
                    this._availability.states.delete(ID);
                }
            }
        }
        if (this._availability && !tr.availability) {
            this._availability.tenureAt = this.clock();
            this._availability.anchorId = this.coordinatorId;
        }
        this._transition = null;
        this._interruptedAt = null;
        this._stats.transitions++;
        this._retireAfter = this.clock() + this.membership.transitionTimeoutMs;
        for (const ID of tr.proposal.left) {
            if (ID !== this.localPlayerId) {
                this._retirePeers.set(ID, this._retireAfter);
            }
        }
        for (const ID of this.players) {
            this._retirePeers.delete(ID);
        }
        this.room?.setRoster({
            epoch: this.epoch,
            players: [...this.players],
            coordinatorId: this.coordinatorId,
            ...(this._availability
                ? {
                      allowBranchReconnect: true,
                  }
                : {}),
        });
        this._event('membership-committed', {
            ...tr.proposal,
            tick: tr.target,
        });
        if (!this.players.includes(this.localPlayerId)) {
            this._departing = true;
            this._retireApproved = PREVIOUS_COORDINATOR === this.localPlayerId;
            return;
        }
        if (!this.activePlayers.includes(this.localPlayerId)) {
            this._suspendedCommands = commandState;
            this._suspendedBootstrap = {
                roomCommandSequences: {
                    ...this._retainedCommandSequences,
                },
                version: 1,
                tick: 0,
                checkpoint: {
                    tick: 0,
                    bytes: tr.postState.slice(),
                    hash: tr.postHash,
                },
                players: [...this.activePlayers],
                frames: [],
                hash: tr.postHash,
                inputSize: this.inputSize,
                tickRate: this.profile.tickRate,
                simulationVersion: this.simulationVersion,
                seed: this.seed,
                commandSequences: Object.fromEntries(
                    this.activePlayers.map((id) => [id, COMMAND_SEQUENCES?.[id] ?? 0]),
                ),
            };
            return;
        }
        this._suspendedBootstrap = null;
        this._suspendedCommands = null;
        this._startCore(commandState, COMMAND_SEQUENCES, {
            bytes: tr.postState,
            hash: tr.postHash,
        });
    }
    poll(now = this.clock()) {
        if (this.closed || this.failure) {
            return;
        }
        if (this._departing) {
            while (this._incoming.length) {
                const MESSAGE = this._incoming.shift();
                this._incomingBytes -= MESSAGE.size ?? 0;
                if (MESSAGE.value?.op === 'retire' && this._currentAvailabilityMessage(MESSAGE)) {
                    this._handle(MESSAGE.from, MESSAGE.value);
                }
            }
            this._flush();
            if (now >= this._retireAfter && !this._retireApproved) {
                this._fail('departure-timeout');
                return;
            }
            if (this._retireApproved && this._linksDrained()) {
                this._leaveResolve?.();
                this._leaveResolve = this._leaveReject = null;
                this.close();
            }
            return;
        }
        try {
            this._availability?.poll(now);
            if (
                !this._core &&
                !this._transition &&
                !(this._availability && this.room?.resumed) &&
                (!this._joinSent || now - this._lastJoinAt >= this.membership.joinRetryMs)
            ) {
                if (this.room?.resumed && this.localPlayerId === this.coordinatorId && this._links.size) {
                    this._joinSent = true;
                    this._proposal([], [], 'reconnect', this.localPlayerId);
                } else if (this._links.has(this.coordinatorId)) {
                    this._send(this.coordinatorId, 'join', {
                        resume: !!this.room?.resumed,
                    });
                    this._joinSent = true;
                    this._lastJoinAt = now;
                }
            }
            let count = 0;
            while (
                this._incoming.length &&
                count++ < this.membership.maxControlMessagesPerPulse &&
                !this.failure &&
                !this.closed
            ) {
                const MESSAGE = this._incoming.shift();
                this._incomingBytes -= MESSAGE.size ?? 0;
                if (this._currentAvailabilityMessage(MESSAGE)) {
                    this._handle(MESSAGE.from, MESSAGE.value);
                }
            }
            if (this._departing) {
                // A commit can remove this peer while draining messages; departure must bypass join deadlines.
                this._flush();
                return;
            }
            if (
                this._core &&
                !this._transition &&
                !this._availability?.round &&
                this.coordinatorId === this.localPlayerId &&
                this.activePlayers.length === this.players.length
            ) {
                for (const [ID, REQUESTED_AT] of this._admissionQueue) {
                    const LINK = this._links.get(ID);
                    if (!LINK || now - REQUESTED_AT >= this.membership.transitionTimeoutMs) {
                        if (LINK) {
                            this._send(ID, 'reject', {
                                reason: 'admission-expired',
                            });
                        }
                        this._admissionQueue.delete(ID);
                        continue;
                    }
                    this._admissionQueue.delete(ID);
                    this._proposal([ID], [], 'join');
                    break;
                }
            }
            const TR = this._transition;
            if (TR && !TR.availability) {
                if (now - TR.startedAt >= this.membership.transitionTimeoutMs) {
                    throw new Error('membership deadline exceeded');
                }
                this._pulseMembershipPreparation(TR);
                if (TR.replay) {
                    const RESULT = this._boundaryWork('bootstrapPulseMs', () => TR.replay.pulse());
                    this._stats.bootstrapTicks += RESULT.steps ?? 0;
                    if (TR.replay.done) {
                        TR.replay = null;
                        this._applyMembership(TR);
                    }
                }
                if (
                    this._core &&
                    TR.proposal.reason !== 'reconnect' &&
                    TR.target !== null &&
                    this.tick >= TR.target &&
                    this.confirmedTick + 1 >= TR.target &&
                    !this._core.resimulating &&
                    !TR.reachedSent
                ) {
                    TR.reachedSent = true;
                    this._send(this.coordinatorId, 'reached', {
                        epoch: TR.proposal.epoch,
                        tick: TR.target,
                        hash: this._core.getStateHash(TR.target - this.baseTick),
                    });
                }
            } else if (
                !this._core &&
                !this._suspendedBootstrap &&
                now - this._startedAt >= this.membership.transitionTimeoutMs
            ) {
                throw new Error('join deadline exceeded');
            }
            if (TR?.availability) {
                this._pulseMembershipPreparation(TR);
            }
            for (const [ID, LINK] of this._links) {
                if (LINK.incoming && now - LINK.incoming.startedAt >= this.membership.transitionTimeoutMs) {
                    throw new Error('room transfer timeout: ' + ID);
                }
            }
            for (const LINK of this._links.values()) {
                if (LINK.branchIncoming && now - LINK.branchIncoming.at >= this.membership.transitionTimeoutMs) {
                    LINK.branchIncoming = null;
                }
            }
            if (!this._boundaryFrozen()) {
                this._core?.poll(now);
            }
            if (this._core && !TR && !this._availability) {
                const CORE_STATUS = this._core.status;
                if (CORE_STATUS === 'interrupted' || CORE_STATUS === 'disconnected') {
                    this._interruptedAt ??= now;
                    if (now - this._interruptedAt >= this.membership.reconnectGraceMs) {
                        this._fail('partition-failed', {
                            policy: 'fail-closed',
                            coordinatorId: this.coordinatorId,
                        });
                    }
                } else {
                    this._interruptedAt = null;
                }
            }
            this._flush();
            for (const [ID, DEADLINE] of this._retirePeers) {
                const LINK = this._links.get(ID);
                if (LINK && LINK.transport.state !== 'closed' && LINK.transport.state !== 'failed' && now < DEADLINE) {
                    continue;
                }
                LINK?.unsubscribe?.();
                LINK?.detachCore?.();
                this._links.delete(ID);
                this.room?.disconnect?.(ID);
                this._retirePeers.delete(ID);
            }
            if (
                TR &&
                !TR.availability &&
                TR.commitSent &&
                TR.applied &&
                TR.committed.size === TR.participants.length - 1 &&
                this._linksDrained()
            ) {
                for (const ID of TR.proposal.left) {
                    if (ID !== this.localPlayerId) {
                        this._send(ID, 'retire', {
                            epoch: TR.proposal.epoch,
                        });
                    }
                }
                this._commit(TR);
            }
        } catch (error) {
            this._fail('membership-failed', {
                reason: error.message,
            });
        }
    }
    _linksDrained() {
        for (const LINK of this._links.values()) {
            if (LINK.queue.length) {
                return false;
            }
        }
        return true;
    }
    /** Control-plane participation without submitting input or advancing gameplay. */
    pumpControl() {
        if (this.closed) {
            throw new Error('room session closed');
        }
        this._availability?.notePump(this.clock());
        this.poll();
        return {
            status: this.status,
            tick: this.tick,
            ...(this.failure ? { failure: this.failure } : {}),
        };
    }
    advance(input = this._lastInput, { minimumActivePlayers = 1, commands } = {}) {
        if (this.closed) {
            throw new Error('room session closed');
        }
        if (minimumActivePlayers !== 1) {
            integer(minimumActivePlayers, 'minimumActivePlayers', 1, this.membership.maxPlayers);
        }
        if (commands !== undefined && !Array.isArray(commands)) {
            throw new TypeError('commands');
        }
        const SAMPLE = bytes(input);
        if (SAMPLE.length !== this.inputSize) {
            throw new RangeError('inputSize');
        }
        // Preserve existing held-input behavior on the unguarded/default path.
        // A caller's stronger minimum must not retain a rejected input.
        if (minimumActivePlayers === 1) {
            this._lastInput = SAMPLE.slice();
        }
        this._availability?.notePump(this.clock());
        this.poll();
        if (this.failure) {
            return {
                status: 'failed',
                tick: this.tick,
                failure: this.failure,
            };
        }
        // poll() can commit a different active roster in this very call.
        if (minimumActivePlayers !== 1 && this.activePlayers.length < minimumActivePlayers) {
            return { status: 'held', tick: this.tick };
        }
        const TR = this._transition;
        if (
            !this._core ||
            this._availability?.round ||
            this._availability?.recovering ||
            this._availability?.requested === 'state-mismatch' ||
            (TR && (TR.proposal.reason === 'reconnect' || TR.target === null || this.tick >= TR.target))
        ) {
            return {
                status: this.status,
                tick: this.tick,
            };
        }
        // core 결과는 호출마다 새 객체이므로 전역 tick만 고쳐 그대로 돌려줍니다.
        if (minimumActivePlayers !== 1) {
            this._lastInput = SAMPLE.slice();
        }
        // Reserve a command batch on the checked current Core, never on the
        // earlier membership that the control poll may have replaced.
        const COMMAND_SUBMISSION =
            commands?.length && this.ready && this._core.status === 'running'
                ? this.submitInput(SAMPLE, { commands })
                : null;
        const RESULT = this._core.advance(SAMPLE);
        RESULT.tick = this.tick;
        if (COMMAND_SUBMISSION) {
            RESULT.commandSubmission = COMMAND_SUBMISSION;
        }
        return RESULT;
    }
    submitInput(input, options) {
        if (this.closed || this.failure) {
            throw new Error('room session unavailable');
        }
        const SAMPLE = bytes(input);
        if (SAMPLE.length !== this.inputSize) {
            throw new RangeError('inputSize');
        }
        this._lastInput = SAMPLE.slice();
        if (!this._core) {
            if (options?.commands?.length) {
                throw new Error('player not admitted');
            }
            return {
                status: 'waiting',
                tick: this.tick,
                commandSequences: [],
                commands: [],
            };
        }
        // core 영수증(명령 목록 포함)은 호출마다 새 객체이므로 전역 tick으로 제자리에서 바꿉니다.
        const RESULT = this._core.submitInput(SAMPLE, options);
        RESULT.tick = this.tick;
        RESULT.executeTick += this.baseTick;
        for (let i = 0; i < RESULT.commands.length; i++) {
            RESULT.commands[i].executeTick += this.baseTick;
        }
        return RESULT;
    }
    queueCommand(payload) {
        if (this.closed || this.failure) {
            throw new Error('room session unavailable');
        }
        if (!this._core) {
            throw new Error('player not admitted');
        }
        return this._core.queueCommand(payload);
    }
    releaseInput() {
        this._lastInput = new Uint8Array(this.inputSize);
        this._core?.releaseInput();
    }
    leave() {
        if (this.closed) {
            return Promise.resolve();
        }
        if (this.failure) {
            return Promise.reject(new Error('room session failed'));
        }
        if (this._leavePromise) {
            return this._leavePromise;
        }
        if (!this._core || this.players.length === 1) {
            this.close();
            return Promise.resolve();
        }
        this._leavePromise = new Promise((resolve, reject) => {
            this._leaveResolve = resolve;
            this._leaveReject = reject;
        });
        try {
            this._send(this.coordinatorId, 'leave-request');
        } catch (error) {
            this._leaveReject(error);
        }
        return this._leavePromise;
    }
    close() {
        if (this.closed) {
            return;
        }
        this._availability?.cancel();
        this.closed = true;
        this._core?.close();
        try {
            this._transition?.replay?.cancel();
        } catch {
            // Replay cancellation is best-effort during room teardown.
        }
        try {
            this._transition?.stageJob?.cancel();
        } catch {
            // Staging cancellation is best-effort during room teardown.
        }
        if (this._transition) {
            this._transition.preparedState = null;
            this._transition.stageJob = null;
        }
        this._unsubscribeRoom?.();
        for (const LINK of this._links.values()) {
            LINK.unsubscribe?.();
            LINK.detachCore?.();
        }
        this._links.clear();
        this._incoming.length = 0;
        this._suspendedCommands = null;
        this._suspendedBootstrap = null;
        this.room?.close();
        this._event('closed');
        this._leaveReject?.(new Error('room closed before graceful departure'));
        this._leaveResolve = this._leaveReject = null;
    }
}
