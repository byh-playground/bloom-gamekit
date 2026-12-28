import { HeadroomFeedback } from '../_playout/headroom-feedback.js';

// Transport, clock and world state are supplied by the game.

class RegionSyncCore {
    static integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
        if (!Number.isSafeInteger(value) || value < min || value > max) {
            throw new RangeError(name);
        }
        return value;
    }

    static identifier(value) {
        if (typeof value !== 'string' || !value.length || value.length > 128) {
            throw new TypeError('Invalid region or player id');
        }
        return value;
    }

    static limits(options = {}) {
        const RESULT = { ...DEFAULT_LIMITS, ...options };
        for (const KEY of Object.keys(RESULT)) {
            if (!Object.hasOwn(DEFAULT_LIMITS, KEY)) {
                throw new TypeError('Unknown region limit: ' + KEY);
            }
            const MINIMUM = KEY === 'inputDelayTicks' || KEY === 'reservationWindowTicks' ? 0 : 1;
            const MAXIMUM = KEY === 'maxPlayers' ? 256 : KEY === 'reservationWindowTicks' ? 32 : 65536;
            RegionSyncCore.integer(RESULT[KEY], KEY, MINIMUM, MAXIMUM);
        }
        if (
            RESULT.maxBatchTicks > RESULT.maxBufferedTicks ||
            RESULT.reservationWindowTicks > RESULT.maxBufferedTicks ||
            RESULT.maxPendingCommands > RESULT.maxBufferedCommands
        ) {
            throw new RangeError('Inconsistent region limits');
        }
        return Object.freeze(RESULT);
    }

    static normalizeGroup(group, maxPlayers = DEFAULT_LIMITS.maxPlayers) {
        const ID = RegionSyncCore.identifier(group.id);
        const EPOCH = RegionSyncCore.integer(group.epoch, 'epoch');
        const HOST_ID = RegionSyncCore.identifier(group.hostId);
        if (!Array.isArray(group.players) || !group.players.length || group.players.length > maxPlayers) {
            throw new RangeError('Invalid region roster size');
        }
        const PLAYERS = group.players.map(RegionSyncCore.identifier).sort();
        const HOST_KIND = group.hostKind ?? 'player';
        if (
            !['player', 'server'].includes(HOST_KIND) ||
            new Set(PLAYERS).size !== PLAYERS.length ||
            PLAYERS.includes(HOST_ID) !== (HOST_KIND === 'player')
        ) {
            throw new TypeError('Invalid region roster');
        }
        return Object.freeze({
            id: ID,
            epoch: EPOCH,
            hostId: HOST_ID,
            ...(HOST_KIND === 'server' ? { hostKind: HOST_KIND } : {}),
            players: Object.freeze(PLAYERS),
        });
    }

    static validatePayload(payload, maxBytes) {
        if (!(payload instanceof Uint8Array) || payload.byteLength > maxBytes) {
            throw new TypeError('Invalid region command payload');
        }
    }

    static copyPayload(payload, maxBytes) {
        RegionSyncCore.validatePayload(payload, maxBytes);
        return Uint8Array.from(payload);
    }

    static createRegionInputHost(options) {
        return new RegionInputHost(options);
    }

    static createRegionInputReplica(options) {
        return new RegionInputReplica(options);
    }

    static groupMap(entries) {
        const GROUPS = new Map();
        const PLAYERS = new Set();
        for (const ENTRY of entries) {
            const GROUP = RegionSyncCore.normalizeGroup(ENTRY.group);
            if (GROUPS.has(GROUP.id) || GROUP.players.some((player) => PLAYERS.has(player))) {
                throw new Error('Duplicate region or player');
            }
            for (const PLAYER of GROUP.players) {
                PLAYERS.add(PLAYER);
            }
            GROUPS.set(GROUP.id, GROUP);
        }
        return GROUPS;
    }
}
const CREATE_REGION_INPUT_HOST = RegionSyncCore.createRegionInputHost;
const CREATE_REGION_INPUT_REPLICA = RegionSyncCore.createRegionInputReplica;
export { CREATE_REGION_INPUT_HOST as createRegionInputHost, CREATE_REGION_INPUT_REPLICA as createRegionInputReplica };
export const REGION_SYNC_VERSION = 1;

export class RegionInputContinuityError extends RangeError {
    name = 'RegionInputContinuityError';
}
const EMPTY = Object.freeze([]);
const DEFAULT_LIMITS = Object.freeze({
    inputDelayTicks: 2,
    reservationWindowTicks: 0,
    maxBatchTicks: 64,
    maxBufferedTicks: 128,
    maxPendingCommands: 256,
    maxBufferedCommands: 4096,
    maxPayloadBytes: 1024,
    maxPlayers: 256,
});

/** The host seals command ranges without waiting for any player. */
class RegionAdmissions {
    #indices;
    #ids;
    #ticks;
    constructor(group) {
        this.#indices = new Map(group.players.map((id, index) => [id, index]));
        this.#ids = [...group.players];
        this.#ticks = group.players.map(() => 0);
    }
    get size() {
        return this.#ids.length;
    }
    indexOf(id) {
        return this.#indices.get(id);
    }
    playerAt(index) {
        return this.#ids[index];
    }
    startOf(id) {
        return this.#ticks[this.indexOf(id)];
    }
    snapshot(group) {
        return this.#ids.slice(group.players.length).map((id) => [id, this.startOf(id)]);
    }
    wouldDiscard(group, stopTick) {
        return this.#ticks.slice(group.players.length).some((tick) => tick >= stopTick);
    }
    authorize(group, maximum, playerId, tick, earliest) {
        RegionSyncCore.identifier(playerId);
        RegionSyncCore.integer(tick, 'activation tick');
        const INDEX = this.#indices.get(playerId);
        if (this.#ticks[INDEX] === tick) {
            return false;
        }
        if (playerId === group.hostId || INDEX !== undefined || this.#ids.length >= maximum) {
            throw new RangeError('Invalid or conflicting region admission');
        }
        RegionSyncCore.integer(tick, 'activation tick', earliest);
        this.#indices.set(playerId, this.#ids.length);
        this.#ids.push(playerId);
        this.#ticks.push(tick);
        return true;
    }
}

export class RegionInputHost {
    #group;
    #limits;
    #nextTick;
    #stopTick = Infinity;
    #pending = [];
    #sequences = new Map();
    #reservedThrough = new Map();
    #players;

    constructor({ group, tick = 0, options }) {
        this.#limits = RegionSyncCore.limits(options);
        this.#group = RegionSyncCore.normalizeGroup(group, this.#limits.maxPlayers);
        this.#players = new RegionAdmissions(this.#group);
        this.#nextTick = RegionSyncCore.integer(tick, 'tick');
    }

    /** Cold-path copy for successor transport to replay already accepted ordered inputs. */
    readOpenReservations() {
        let tick = -1;
        let order = 0;
        return this.#pending.map((command) => {
            if (command.tick !== tick) {
                tick = command.tick;
                order = 0;
            }
            return Object.freeze({
                tick,
                order: order++,
                playerIndex: this.playerIndex(command.playerId),
                sequence: command.sequence,
                payload: command.payload.slice(),
            });
        });
    }

    /** Cold-path RAM capture. Bind its exact bytes to trusted checkpoint evidence outside the host. */
    captureRecovery() {
        return JSON.stringify({
            schema: 1,
            group: this.#group,
            limits: this.#limits,
            nextTick: this.#nextTick,
            stopTick: Number.isFinite(this.#stopTick) ? this.#stopTick : null,
            admissions: this.#players.snapshot(this.#group),
            sequences: [...this.#sequences],
            reservedThrough: [...this.#reservedThrough],
            pending: this.#pending.map(({ tick, playerId, sequence, payload }) => [
                tick,
                playerId,
                sequence,
                [...payload],
            ]),
        });
    }

    /**
     * Restore an exact same-epoch host snapshot while fenced. The caller must obtain the digest from independent,
     * authenticated boundary evidence, not from the same untrusted payload. This does not grant ownership or prove
     * that a crashed host never produced a newer boundary.
     */
    static async restoreRecovery(raw, { group, nextTick, sha256, options } = {}) {
        const HOST = new RegionInputHost({ group, tick: nextTick, options });
        RegionSyncCore.integer(nextTick, 'recovery boundary');
        const LIMIT = HOST.#limits;
        const MAX_SIZE = Math.min(
            16 * 1024 * 1024,
            4096 + LIMIT.maxPlayers * 3200 + LIMIT.maxPendingCommands * (4 * LIMIT.maxPayloadBytes + 1024),
        );
        if (typeof raw !== 'string' || raw.length > MAX_SIZE || !/^[0-9a-f]{64}$/.test(sha256 ?? '')) {
            throw new TypeError('Invalid region recovery proof');
        }
        const HASH = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
        const ACTUAL = [...new Uint8Array(HASH)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
        if (ACTUAL !== sha256) {
            throw new Error('Region recovery digest mismatch');
        }
        const SNAPSHOT = JSON.parse(raw);
        if (
            SNAPSHOT?.schema !== 1 ||
            SNAPSHOT.nextTick !== HOST.nextTick ||
            JSON.stringify(SNAPSHOT.group) !== JSON.stringify(HOST.group) ||
            !Object.keys(LIMIT).every((key) => LIMIT[key] === SNAPSHOT.limits?.[key])
        ) {
            throw new Error('Region recovery boundary, epoch, group, or limits mismatch');
        }
        HOST.#restoreRecoveryState(SNAPSHOT);
        if (HOST.captureRecovery() !== raw) {
            throw new Error('Region recovery not canonical');
        }
        return HOST;
    }

    #restoreRecoveryState(snapshot) {
        const LIMIT = this.#limits;
        const {
            admissions: ADMISSIONS,
            sequences: SEQUENCES,
            reservedThrough: RESERVED_THROUGH,
            pending: PENDING,
            stopTick: STOP_TICK,
        } = snapshot;
        if (
            !Array.isArray(ADMISSIONS) ||
            !Array.isArray(SEQUENCES) ||
            !Array.isArray(RESERVED_THROUGH) ||
            !Array.isArray(PENDING) ||
            ADMISSIONS.length > LIMIT.maxPlayers - this.#players.size ||
            SEQUENCES.length > LIMIT.maxPlayers ||
            RESERVED_THROUGH.length !== (LIMIT.reservationWindowTicks ? SEQUENCES.length : 0) ||
            PENDING.length > LIMIT.maxPendingCommands
        ) {
            throw new TypeError('Invalid region recovery state');
        }
        for (const [ID, TICK] of ADMISSIONS) {
            this.#players.authorize(this.#group, LIMIT.maxPlayers, ID, TICK, 0);
        }
        for (const [ID, SEQUENCE] of SEQUENCES) {
            if (!this.isPlayerActive(ID) || this.#sequences.has(ID)) {
                throw new RangeError('Invalid recovery high-water player');
            }
            this.#sequences.set(ID, RegionSyncCore.integer(SEQUENCE, 'recovery sequence'));
        }
        for (const [ID, TICK] of RESERVED_THROUGH) {
            if (!this.#sequences.has(ID) || this.#reservedThrough.has(ID)) {
                throw new RangeError('Invalid recovery reservation player');
            }
            this.#reservedThrough.set(ID, RegionSyncCore.integer(TICK, 'recovery reservation'));
        }
        const PENDING_SEQUENCES = new Map();
        for (const [TICK, PLAYER_ID, SEQUENCE, PAYLOAD] of PENDING) {
            const HIGH = this.#sequences.get(PLAYER_ID);
            RegionSyncCore.integer(TICK, 'recovery pending tick', this.#pending.at(-1)?.tick ?? this.#nextTick);
            if (
                HIGH === undefined ||
                TICK - this.#nextTick >= LIMIT.maxBufferedTicks ||
                (LIMIT.reservationWindowTicks && TICK > this.#reservedThrough.get(PLAYER_ID)) ||
                !Array.isArray(PAYLOAD) ||
                PAYLOAD.length > LIMIT.maxPayloadBytes
            ) {
                throw new RangeError('Invalid region recovery pending command');
            }
            RegionSyncCore.integer(SEQUENCE, 'pending sequence', (PENDING_SEQUENCES.get(PLAYER_ID) ?? -1) + 1, HIGH);
            PENDING_SEQUENCES.set(PLAYER_ID, SEQUENCE);
            this.#pending.push({
                tick: TICK,
                playerId: PLAYER_ID,
                sequence: SEQUENCE,
                payload: Uint8Array.from(PAYLOAD, (byte) => RegionSyncCore.integer(byte, 'pending byte', 0, 255)),
            });
        }
        for (const [ID, SEQUENCE] of PENDING_SEQUENCES) {
            if (this.#sequences.get(ID) !== SEQUENCE) {
                throw new RangeError('Incomplete region recovery pending sequence');
            }
        }
        if (STOP_TICK !== null) {
            this.stopAt(STOP_TICK);
        }
    }

    get group() {
        return this.#group;
    }

    get limits() {
        return this.#limits;
    }

    get nextTick() {
        return this.#nextTick;
    }

    get lastPendingTick() {
        return this.#pending.at(-1)?.tick ?? null;
    }

    get pendingCount() {
        return this.#pending.length;
    }

    authorizePlayerAt(playerId, tick) {
        if (tick >= this.#stopTick) {
            throw new RangeError('Region admission crosses stop boundary');
        }
        return this.#players.authorize(this.#group, this.#limits.maxPlayers, playerId, tick, this.#nextTick);
    }

    isPlayerActive(playerId, tick = this.#nextTick) {
        const START = this.#players.startOf(playerId);
        return START !== undefined && START <= tick;
    }

    playerIndex(playerId) {
        return this.#players.indexOf(playerId);
    }

    playerIdAt(index) {
        return this.#players.playerAt(index);
    }

    // Sender identity comes from the transport. Rejection does not consume sequence.
    submit(senderId, sequence, payload, earliestTick = this.#nextTick) {
        if (!this.isPlayerActive(senderId)) {
            return false;
        }
        RegionSyncCore.integer(sequence, 'sequence');
        if (sequence <= (this.#sequences.get(senderId) ?? -1)) {
            return false;
        }
        RegionSyncCore.integer(earliestTick, 'earliest execute tick', this.#nextTick);
        const TICK = Math.max(
            RegionSyncCore.integer(this.#nextTick + this.#limits.inputDelayTicks, 'execute tick'),
            earliestTick,
            this.#pending.at(-1)?.tick ?? this.#nextTick,
        );
        if (
            TICK >= this.#stopTick ||
            TICK - this.#nextTick >= this.#limits.maxBufferedTicks ||
            this.#pending.length >= this.#limits.maxPendingCommands
        ) {
            return false;
        }
        this.#accept(senderId, sequence, payload, TICK);
        return TICK;
    }

    #accept(senderId, sequence, payload, tick) {
        const COMMAND = {
            tick,
            playerId: senderId,
            sequence,
            payload: RegionSyncCore.copyPayload(payload, this.#limits.maxPayloadBytes),
        };
        // Tick order is authoritative. Equal ticks keep the host's receive order.
        let index = this.#pending.length;
        while (index > 0 && this.#pending[index - 1].tick > tick) {
            index--;
        }
        if (index === this.#pending.length) {
            this.#pending.push(COMMAND);
        } else {
            this.#pending.splice(index, 0, COMMAND);
        }
        this.#sequences.set(senderId, sequence);
        if (this.#limits.reservationWindowTicks) {
            this.#reservedThrough.set(senderId, tick);
        }
        return index;
    }

    /** Accept exactly one requested tick, or reject without changing sequence or authority. */
    reserve(senderId, sequence, payload, executeTick, onAccepted) {
        RegionSyncCore.integer(sequence, 'sequence');
        RegionSyncCore.integer(executeTick, 'execute tick');
        RegionSyncCore.validatePayload(payload, this.#limits.maxPayloadBytes);
        if (!this.#limits.reservationWindowTicks) {
            return 'disabled';
        }
        if (executeTick < this.#nextTick) {
            return 'late';
        }
        if (executeTick - this.#nextTick >= this.#limits.reservationWindowTicks) {
            return 'too-far';
        }
        if (executeTick >= this.#stopTick) {
            return 'boundary';
        }
        if (!this.isPlayerActive(senderId)) {
            return 'inactive';
        }
        if (sequence <= (this.#sequences.get(senderId) ?? -1)) {
            return 'sequence';
        }
        if (executeTick < (this.#reservedThrough.get(senderId) ?? 0)) {
            return 'tick-order';
        }
        if (this.#pending.length >= this.#limits.maxPendingCommands) {
            return 'capacity';
        }
        const INDEX = this.#accept(senderId, sequence, payload, executeTick);
        if (onAccepted) {
            let first = INDEX;
            while (first > 0 && this.#pending[first - 1].tick === executeTick) {
                first--;
            }
            onAccepted(
                Object.freeze({
                    tick: executeTick,
                    order: INDEX - first,
                    playerIndex: this.playerIndex(senderId),
                    sequence,
                    payload: this.#pending[INDEX].payload.slice(),
                }),
            );
        }
        return 'accepted';
    }

    receiveReservation(senderId, packet, onAccepted) {
        if (packet?.groupId !== this.#group.id || packet.epoch !== this.#group.epoch) {
            return null;
        }
        if (packet.version !== REGION_SYNC_VERSION) {
            throw new Error('Region protocol version mismatch');
        }
        return this.reserve(senderId, packet.sequence, packet.payload, packet.executeTick, onAccepted);
    }

    // Network requests are fenced in both directions by the group and epoch.
    receiveInput(senderId, packet, earliestTick = this.#nextTick) {
        if (packet?.groupId !== this.#group.id || packet.epoch !== this.#group.epoch) {
            return false;
        }
        if (packet.version !== REGION_SYNC_VERSION) {
            throw new Error('Region protocol version mismatch');
        }
        return this.submit(senderId, packet.sequence, packet.payload, earliestTick);
    }

    // No accepted input may be lost at the exclusive transition boundary.
    stopAt(tick) {
        RegionSyncCore.integer(tick, 'stop tick', this.#nextTick);
        if (this.#players.wouldDiscard(this.#group, tick)) {
            throw new RangeError('Region boundary would discard an announced admission');
        }
        if (tick > this.#stopTick || this.#pending.some((command) => command.tick >= tick)) {
            throw new RangeError('Region boundary would discard accepted inputs');
        }
        this.#stopTick = tick;
    }

    resume() {
        this.#stopTick = Infinity;
    }

    // Even a range with no commands must be sealed. No world state is transmitted.
    seal(toTick) {
        RegionSyncCore.integer(toTick, 'seal tick', this.#nextTick + 1);
        if (toTick > this.#stopTick || toTick - this.#nextTick > this.#limits.maxBatchTicks) {
            throw new RangeError('Invalid region seal range');
        }
        let count = 0;
        while (count < this.#pending.length && this.#pending[count].tick < toTick) {
            count++;
        }
        const PACKET = {
            version: REGION_SYNC_VERSION,
            groupId: this.#group.id,
            epoch: this.#group.epoch,
            fromTick: this.#nextTick,
            toTick,
            commands: this.#pending.splice(0, count),
        };
        this.#nextTick = toTick;
        return PACKET;
    }
}

/** A replica only advances over sealed ranges. A missing range is never a no-op. */
export class RegionInputReplica {
    #group;
    #limits;
    #tick;
    #sealedThrough;
    #stopTick = Infinity;
    #commands = new Map();
    #sequences = new Map();
    #players;
    #bufferedCount = 0;
    #step;
    #failed = false;
    #advancing = false;
    #allowPartialFirstBatch;
    #playout;
    #nextFrameTickAt = null;
    #missingFrameTickAt = null;
    #playoutFeedback = null;
    #lastFrameAt = -Infinity;

    constructor({ group, tick = 0, step, options, admissions = [], allowPartialFirstBatch = false, playout = {} }) {
        this.#limits = RegionSyncCore.limits(options);
        const {
            mode: MODE = 'immediate',
            tickMs: TICK_MS,
            reserveTicks: RESERVE,
            maxReserveTicks: MAX_RESERVE,
            maxSteps: MAX_STEPS,
        } = playout;
        if (MODE === 'immediate' && TICK_MS === undefined && RESERVE === undefined && MAX_RESERVE === undefined) {
            this.#playout = {
                mode: MODE,
                maxSteps: RegionSyncCore.integer(
                    MAX_STEPS ?? Math.min(8, this.#limits.maxBufferedTicks),
                    'playout maxSteps',
                    1,
                    this.#limits.maxBufferedTicks,
                ),
            };
        } else if (MODE === 'buffered' && Number.isFinite(TICK_MS) && TICK_MS > 0 && MAX_STEPS === undefined) {
            this.#playout = {
                mode: MODE,
                tickMs: TICK_MS,
                reserveTicks: RegionSyncCore.integer(
                    RESERVE ?? 1,
                    'playout reserveTicks',
                    0,
                    this.#limits.maxBufferedTicks - 1,
                ),
            };
            if (MAX_RESERVE !== undefined) {
                const BASE_RESERVE = this.#playout.reserveTicks;
                const CAP = RegionSyncCore.integer(
                    MAX_RESERVE,
                    'playout maxReserveTicks',
                    BASE_RESERVE,
                    this.#limits.maxBufferedTicks - 1,
                );
                this.#playoutFeedback = new HeadroomFeedback(TICK_MS, BASE_RESERVE * TICK_MS, CAP * TICK_MS);
            }
        } else {
            throw new RangeError('Invalid region playout options');
        }
        this.#group = RegionSyncCore.normalizeGroup(group, this.#limits.maxPlayers);
        this.#players = new RegionAdmissions(this.#group);
        this.#tick = RegionSyncCore.integer(tick, 'tick');
        if (
            !Array.isArray(admissions) ||
            admissions.length > this.#limits.maxPlayers - this.#players.size ||
            typeof allowPartialFirstBatch !== 'boolean'
        ) {
            throw new TypeError('Invalid region snapshot options');
        }
        for (const { playerId: PLAYER_ID, tick: ACTIVATION_TICK } of admissions) {
            this.#players.authorize(this.#group, this.#limits.maxPlayers, PLAYER_ID, ACTIVATION_TICK, 0);
        }
        this.#allowPartialFirstBatch = allowPartialFirstBatch;
        this.#sealedThrough = this.#tick;
        if (typeof step !== 'function') {
            throw new TypeError('Region step callback required');
        }
        this.#step = step;
    }

    get group() {
        return this.#group;
    }

    get limits() {
        return this.#limits;
    }

    get tick() {
        return this.#tick;
    }

    get sealedThrough() {
        return this.#sealedThrough;
    }

    get stopTick() {
        return this.#stopTick;
    }

    get bufferedCount() {
        return this.#bufferedCount;
    }

    get failed() {
        return this.#failed;
    }

    #assertIdle() {
        if (this.#failed || this.#advancing) {
            throw new Error('Region replica failed or reentered');
        }
    }

    stopAt(tick) {
        this.#assertIdle();
        RegionSyncCore.integer(tick, 'stop tick', this.#sealedThrough);
        if (this.#players.wouldDiscard(this.#group, tick)) {
            throw new RangeError('Region boundary would discard an announced admission');
        }
        if (tick > this.#stopTick) {
            throw new RangeError('Region already has an earlier boundary');
        }
        this.#stopTick = tick;
    }

    resume() {
        this.#assertIdle();
        this.#stopTick = Infinity;
        this.resetPlayout();
    }

    /** Forget the local schedule, not authoritative state or confirmed input. */
    resetPlayout() {
        this.#assertIdle();
        this.#nextFrameTickAt = null;
        this.#missingFrameTickAt = null;
        this.#lastFrameAt = -Infinity;
        this.#playoutFeedback?.reset();
    }

    /** Local buffered scheduler status on the same clock as advanceFrame. */
    get playoutStatus() {
        if (this.#playout.mode !== 'buffered') {
            return null;
        }
        const READY = Math.max(0, Math.min(this.#sealedThrough, this.#stopTick) - this.#tick);
        const DEADLINE = this.#nextFrameTickAt;
        return {
            reserveTicks: this.#playoutFeedback
                ? Math.round(this.#playoutFeedback.floorMs / this.#playout.tickMs)
                : this.#playout.reserveTicks,
            needsTickAtMs:
                this.#tick >= this.#stopTick
                    ? null
                    : DEADLINE === null
                      ? READY === 0
                          ? this.#missingFrameTickAt
                          : null
                      : DEADLINE + READY * this.#playout.tickMs,
            starvationEpisodes: this.#playoutFeedback?.episodes ?? 0,
        };
    }

    authorizePlayerAt(playerId, tick) {
        this.#assertIdle();
        if (tick >= this.#stopTick) {
            throw new RangeError('Region admission crosses stop boundary');
        }
        return this.#players.authorize(this.#group, this.#limits.maxPlayers, playerId, tick, this.#sealedThrough);
    }

    isPlayerActive(playerId, tick = this.#tick) {
        const START = this.#players.startOf(playerId);
        return START !== undefined && START <= tick;
    }

    playerIndex(playerId) {
        return this.#players.indexOf(playerId);
    }

    playerIdAt(index) {
        return this.#players.playerAt(index);
    }

    // Reliable ordered stream. Gaps require retransmission or explicit recovery.
    receive(senderId, packet) {
        this.#assertIdle();
        if (
            senderId !== this.#group.hostId ||
            packet?.groupId !== this.#group.id ||
            packet.epoch !== this.#group.epoch
        ) {
            return false;
        }
        if (packet.version !== REGION_SYNC_VERSION) {
            throw new Error('Region protocol version mismatch');
        }
        RegionSyncCore.integer(packet.fromTick, 'from tick');
        RegionSyncCore.integer(packet.toTick, 'to tick', packet.fromTick + 1);
        if (packet.toTick <= this.#sealedThrough) {
            return false;
        }
        const FIRST_TICK = this.#sealedThrough;
        const PARTIAL = this.#allowPartialFirstBatch && packet.fromTick < FIRST_TICK;
        if (
            (packet.fromTick !== FIRST_TICK && !PARTIAL) ||
            packet.toTick > this.#stopTick ||
            packet.toTick - packet.fromTick > this.#limits.maxBatchTicks ||
            packet.toTick - this.#tick > this.#limits.maxBufferedTicks ||
            !Array.isArray(packet.commands) ||
            packet.commands.length > this.#limits.maxPendingCommands ||
            this.#bufferedCount + packet.commands.length > this.#limits.maxBufferedCommands
        ) {
            throw new RegionInputContinuityError('Region input gap, boundary or capacity exceeded');
        }
        if (packet.commands.length === 0) {
            this.#allowPartialFirstBatch = false;
            this.#sealedThrough = packet.toTick;
            return true;
        }
        // Validate the whole packet before changing the accepted range.
        const SEQUENCES = new Map();
        const COMMANDS = new Map();
        let lastTick = packet.fromTick;
        let acceptedCount = 0;
        for (const COMMAND of packet.commands) {
            const TICK = RegionSyncCore.integer(COMMAND.tick, 'command tick', lastTick, packet.toTick - 1);
            const PLAYER = COMMAND.playerId;
            const SEQUENCE = RegionSyncCore.integer(COMMAND.sequence, 'sequence');
            if (
                !this.isPlayerActive(PLAYER, TICK) ||
                SEQUENCE <= (SEQUENCES.get(PLAYER) ?? this.#sequences.get(PLAYER) ?? -1)
            ) {
                throw new Error('Invalid region command owner or sequence');
            }
            if (TICK >= FIRST_TICK) {
                if (!COMMANDS.has(TICK)) {
                    COMMANDS.set(TICK, []);
                }
                COMMANDS.get(TICK).push({
                    tick: TICK,
                    playerId: PLAYER,
                    sequence: SEQUENCE,
                    payload: RegionSyncCore.copyPayload(COMMAND.payload, this.#limits.maxPayloadBytes),
                });
                acceptedCount++;
            } else {
                RegionSyncCore.validatePayload(COMMAND.payload, this.#limits.maxPayloadBytes);
            }
            lastTick = TICK;
            SEQUENCES.set(PLAYER, SEQUENCE);
        }
        for (const [PLAYER, SEQUENCE] of SEQUENCES) {
            this.#sequences.set(PLAYER, SEQUENCE);
        }
        for (const [TICK, ROW] of COMMANDS) {
            this.#commands.set(TICK, ROW);
        }
        this.#bufferedCount += acceptedCount;
        this.#allowPartialFirstBatch = false;
        this.#sealedThrough = packet.toTick;
        return true;
    }

    /** Apply confirmed input on the caller's monotonic frame clock. */
    advanceFrame(nowMs) {
        this.#assertIdle();
        if (!Number.isFinite(nowMs) || nowMs < this.#lastFrameAt) {
            throw new RangeError('Invalid region frame timestamp');
        }
        this.#lastFrameAt = nowMs;
        const PLAYOUT = this.#playout;
        if (PLAYOUT.mode === 'immediate') {
            return this.advance(this.#sealedThrough, PLAYOUT.maxSteps);
        }
        const DEADLINE = this.#nextFrameTickAt;
        if (DEADLINE !== null && nowMs < DEADLINE) {
            this.#playoutFeedback?.observe(nowMs, null);
            return 0;
        }
        const READY = Math.min(this.#sealedThrough, this.#stopTick) - this.#tick;
        if (READY <= 0) {
            if (this.#tick < this.#stopTick) {
                this.#missingFrameTickAt ??= DEADLINE;
            }
            this.#playoutFeedback?.observe(nowMs, this.#tick < this.#stopTick ? this.#missingFrameTickAt : null);
            this.#nextFrameTickAt = null;
            return 0;
        }
        this.#playoutFeedback?.observe(nowMs, null);
        this.#missingFrameTickAt = null;
        // A fully sealed transition boundary must drain even if it leaves
        // fewer ticks than the ordinary startup reserve below that boundary.
        const RESERVE = this.#playoutFeedback
            ? Math.round(this.#playoutFeedback.floorMs / PLAYOUT.tickMs)
            : PLAYOUT.reserveTicks;
        if (DEADLINE === null && READY <= RESERVE && this.#sealedThrough < this.#stopTick) {
            return 0;
        }
        const STEP = PLAYOUT.tickMs;
        // Keep phase under ordinary rAF quantization. A long suspension never
        // creates a burst of due steps; re-anchor to the current frame instead.
        const BASE = DEADLINE === null || nowMs - DEADLINE >= STEP / 2 ? nowMs : DEADLINE;
        this.#nextFrameTickAt = BASE + STEP;
        return this.advance(this.#tick + 1, 1);
    }

    advance(targetTick, maxSteps = Math.min(8, this.#limits.maxBufferedTicks)) {
        this.#assertIdle();
        RegionSyncCore.integer(targetTick, 'target tick', this.#tick);
        RegionSyncCore.integer(maxSteps, 'max steps', 1, this.#limits.maxBufferedTicks);
        const END = Math.min(targetTick, this.#sealedThrough, this.#stopTick, this.#tick + maxSteps);
        let count = 0;
        this.#advancing = true;
        try {
            while (this.#tick < END) {
                const COMMANDS = this.#commands.get(this.#tick) ?? EMPTY;
                this.#step({ tick: this.#tick, commands: COMMANDS });
                this.#commands.delete(this.#tick);
                this.#bufferedCount -= COMMANDS.length;
                this.#tick++;
                count++;
            }
        } catch (error) {
            // A partially mutated world must not execute the failed tick again.
            this.#failed = true;
            throw error;
        } finally {
            this.#advancing = false;
        }
        return count;
    }
}

/** One coordinator stages a change at a common completed-tick boundary. */
export function createRegionTransition(options, ...args) {
    return new RegionTransition().open(options, ...args);
}
class RegionTransition {
    #id;
    #tick;
    #sourceGroups;
    #targetGroups;
    #reporters;
    #targetSources;
    #confirmed;
    #ready;
    #required;
    #status;
    open({ id, tick, sources, targets }) {
        const OWNER = this;
        this.#id = id;
        this.#tick = tick;

        RegionSyncCore.identifier(this.#id);
        RegionSyncCore.integer(this.#tick, 'transition tick');
        if (!Array.isArray(sources) || !Array.isArray(targets) || !sources.length || !targets.length) {
            throw new TypeError('A region transition needs source and target groups');
        }
        this.#sourceGroups = RegionSyncCore.groupMap(sources);
        this.#targetGroups = RegionSyncCore.groupMap(targets);
        const MAX_EPOCH = Math.max(...[...this.#sourceGroups.values()].map((group) => group.epoch));
        this.#reporters = new Map();
        this.#targetSources = new Map();
        this.#confirmed = new Set();
        this.#ready = new Map();
        this.#required = new Map();
        this.#status = 'preparing';

        for (const ENTRY of sources) {
            const GROUP = this.#sourceGroups.get(ENTRY.group.id);
            const REPORTER = ENTRY.reporterId ?? (GROUP.hostKind === 'server' ? GROUP.players[0] : GROUP.hostId);
            if (!GROUP.players.includes(REPORTER)) {
                throw new Error('Invalid source reporter');
            }
            this.#reporters.set(GROUP.id, REPORTER);
        }
        for (const ENTRY of targets) {
            const GROUP = this.#targetGroups.get(ENTRY.group.id);
            if (
                GROUP.epoch <= MAX_EPOCH ||
                !Array.isArray(ENTRY.sourceIds) ||
                new Set(ENTRY.sourceIds).size !== ENTRY.sourceIds.length ||
                ENTRY.sourceIds.some((sourceId) => !this.#sourceGroups.has(sourceId))
            ) {
                throw new Error('Invalid target epoch or source dependencies');
            }
            for (const SOURCE of this.#sourceGroups.values()) {
                if (
                    SOURCE.players.some((player) => GROUP.players.includes(player)) &&
                    !ENTRY.sourceIds.includes(SOURCE.id)
                ) {
                    throw new Error('Target omitted its player source');
                }
            }
            this.#targetSources.set(GROUP.id, Object.freeze([...ENTRY.sourceIds].sort()));
            const PLAYERS = ENTRY.readyPlayers ?? GROUP.players;
            if (
                !Array.isArray(PLAYERS) ||
                !PLAYERS.length ||
                new Set(PLAYERS).size !== PLAYERS.length ||
                PLAYERS.some((player) => !GROUP.players.includes(player)) ||
                (GROUP.hostKind !== 'server' && !PLAYERS.includes(GROUP.hostId))
            ) {
                throw new Error('Invalid target ready roster');
            }
            this.#required.set(GROUP.id, new Set(PLAYERS));
            this.#ready.set(GROUP.id, new Set());
        }

        return Object.freeze({
            id: this.#id,
            tick: this.#tick,
            get status() {
                return OWNER.#status;
            },
            get sourcesReady() {
                return OWNER.#confirmed.size === OWNER.#sourceGroups.size;
            },
            confirmSource: this.#confirmSource,
            requiresSnapshot: this.#requiresSnapshot,
            // The game provides boundary state (local reference or received snapshot).
            // compose is synchronous and must not mutate the source states.
            stage: this.#stage,
            ready: this.#readyAction,
            commit: this.#commit,
            abort: this.#abort,
        });
    }
    #getTarget(targetId) {
        const GROUP = this.#targetGroups.get(targetId);
        if (!GROUP) {
            throw new Error('Unknown transition target');
        }
        return GROUP;
    }
    #assertPreparing() {
        if (this.#status !== 'preparing') {
            throw new Error('Transition already resolved');
        }
    }
    #confirmSource = (sourceId, reporterId, boundaryTick) => {
        this.#assertPreparing();
        if (
            this.#reporters.get(sourceId) !== reporterId ||
            boundaryTick !== this.#tick ||
            !this.#sourceGroups.has(sourceId)
        ) {
            throw new Error('Invalid source boundary acknowledgement');
        }
        this.#confirmed.add(sourceId);
    };
    #requiresSnapshot = (targetId) => {
        const GROUP = this.#getTarget(targetId);
        const IDS = this.#targetSources.get(targetId);
        return (
            IDS.length !== 1 || GROUP.players.some((player) => !this.#sourceGroups.get(IDS[0]).players.includes(player))
        );
    };
    #stage = (targetId, playerId, sourceStates, compose) => {
        this.#assertPreparing();
        const GROUP = this.#getTarget(targetId);
        const IDS = this.#targetSources.get(targetId);
        if (
            this.#confirmed.size !== this.#sourceGroups.size ||
            !GROUP.players.includes(playerId) ||
            !Array.isArray(sourceStates) ||
            sourceStates.length !== IDS.length ||
            typeof compose !== 'function'
        ) {
            throw new Error('Region sources are not ready');
        }
        const BY_ID = new Map();
        for (const RECORD of sourceStates) {
            const SOURCE = this.#sourceGroups.get(RECORD.groupId);
            if (
                !IDS.includes(RECORD.groupId) ||
                !SOURCE ||
                RECORD.epoch !== SOURCE.epoch ||
                RECORD.tick !== this.#tick ||
                BY_ID.has(RECORD.groupId) ||
                !Object.hasOwn(RECORD, 'state')
            ) {
                throw new Error('Invalid source state at transition boundary');
            }
            BY_ID.set(RECORD.groupId, RECORD);
        }
        return compose({
            tick: this.#tick,
            target: GROUP,
            sources: IDS.map((sourceId) => BY_ID.get(sourceId)),
        });
    };
    #readyAction = (targetId, playerId, boundaryTick) => {
        this.#assertPreparing();
        const GROUP = this.#getTarget(targetId);
        if (
            this.#confirmed.size !== this.#sourceGroups.size ||
            !this.#required.get(GROUP.id).has(playerId) ||
            boundaryTick !== this.#tick
        ) {
            throw new Error('Invalid target readiness');
        }
        this.#ready.get(targetId).add(playerId);
    };
    #commit = () => {
        this.#assertPreparing();
        if (
            this.#confirmed.size !== this.#sourceGroups.size ||
            [...this.#targetGroups.values()].some(
                (group) => this.#ready.get(group.id).size !== this.#required.get(group.id).size,
            )
        ) {
            throw new Error('Transition is not ready');
        }
        this.#status = 'committed';
        return Object.freeze([...this.#targetGroups.values()]);
    };
    #abort = () => {
        this.#assertPreparing();
        this.#status = 'aborted';
    };
}
