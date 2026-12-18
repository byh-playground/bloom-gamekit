import { REGION_SYNC_VERSION } from './core.js';
import { matchesRegionRtcRange } from './rtc-canonical-range.js';
import { RegionRtcHandoffTail } from './rtc-handoff-tail.js';
import {
    createRoomControls,
    inspectRoomControls,
    isConfirmedRoomMember,
    isRoomControlType,
    planRoomControl,
    sealRoomControls,
} from './host-room-controls.js';

const AUTHORITY_KEY = 'authority';
const CHECKPOINT_KEY = 'checkpoint';
const MAX_BATCHES_PER_PRUNE = 64;
const TEXT = new TextEncoder();
const BATCH_KEY = (tick) => 'tick:' + tick;

function validId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function validTick(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function samePayload(a, b) {
    return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameBatch(a, b) {
    return (
        a?.epoch === b.epoch &&
        a.toTick === b.toTick &&
        a.commands.length === b.commands.length &&
        a.commands.every((command, index) => {
            const OTHER = b.commands[index];
            return (
                command.tick === OTHER.tick &&
                command.playerId === OTHER.playerId &&
                command.sequence === OTHER.sequence &&
                samePayload(command.payload, OTHER.payload)
            );
        })
    );
}

function receipt(room, packet) {
    const { groupId: GROUP_ID, epoch: EPOCH, fromTick: FROM_TICK, toTick: TO_TICK } = packet;
    return { groupId: GROUP_ID, epoch: EPOCH, fromTick: FROM_TICK, toTick: TO_TICK, cursor: room.nextTick };
}

function publicBatch(entry) {
    if (!entry?.proposal) {
        return entry;
    }
    return {
        group: entry.group,
        packet: entry.packet,
        controls: entry.controls,
        suppressed: entry.suppressed,
        ...(entry.admissions ? { admissions: entry.admissions } : {}),
    };
}

function canonicalReceipt(record) {
    return record.suppressed ? { canonicalPacket: record.packet, suppressed: record.suppressed } : {};
}

function inspect(room) {
    if (!room) {
        return null;
    }
    const {
        group: GROUP,
        standbyId: STANDBY_ID,
        nextTick: NEXT_TICK,
        baseTick: BASE_TICK,
        leaseUntilMs: LEASE_UNTIL_MS,
        sequences: SEQUENCES,
        rtcGrantedThrough: RTC_GRANTED_THROUGH,
        rtcVoters: RTC_VOTERS,
    } = room;
    return {
        group: GROUP,
        standbyId: STANDBY_ID,
        nextTick: NEXT_TICK,
        baseTick: BASE_TICK,
        leaseUntilMs: LEASE_UNTIL_MS,
        sequences: SEQUENCES,
        controlRevision: room.membership.issuedThrough,
        ...(RTC_GRANTED_THROUGH === undefined ? {} : { rtcGrantedThrough: RTC_GRANTED_THROUGH, rtcVoters: RTC_VOTERS }),
        ...inspectRoomControls(room.membership, GROUP),
    };
}

/**
 * Only the room server may use this API. Sender IDs, server time and the result of
 * standby transport readiness must come from its admission/control plane, not the peer.
 * Storage commits the room watermark and immutable batch in the same transaction.
 * The exclusive nextTick is the only boundary at which a new authority may start.
 */
export function createRegionHostAuthority({
    transaction,
    clock = Date.now,
    leaseMs,
    progressTimeoutMs = leaseMs,
    reserveGraceMs,
    fallbackHostId,
    maxBatchTicks = 64,
    maxCommands = 256,
    maxPayloadBytes = 1024,
    maxCheckpointBytes = 1024 * 1024,
    maxPlayers = 256,
    maxPendingControls = 64,
    maxControlPayloadBytes = 8192,
} = {}) {
    if (
        typeof transaction !== 'function' ||
        typeof clock !== 'function' ||
        !validId(fallbackHostId) ||
        !validTick(reserveGraceMs) ||
        !(progressTimeoutMs >= leaseMs) ||
        maxPlayers > 256 ||
        ![
            leaseMs,
            progressTimeoutMs,
            maxBatchTicks,
            maxCommands,
            maxPayloadBytes,
            maxCheckpointBytes,
            maxPlayers,
            maxPendingControls,
            maxControlPayloadBytes,
        ].every((n) => validTick(n) && n > 0)
    ) {
        throw new TypeError('Invalid region authority configuration');
    }

    function acceptPacket(packet) {
        if (
            packet?.version !== REGION_SYNC_VERSION ||
            !validId(packet.groupId) ||
            !validTick(packet.epoch) ||
            !validTick(packet.fromTick) ||
            !validTick(packet.toTick) ||
            packet.toTick <= packet.fromTick ||
            packet.toTick - packet.fromTick > maxBatchTicks ||
            !Array.isArray(packet.commands) ||
            packet.commands.length > maxCommands
        ) {
            throw new TypeError('Invalid region authority batch');
        }
        let prevTick = packet.fromTick;
        const COMMANDS = packet.commands.map((command) => {
            const { tick: TICK, playerId: PLAYER_ID, sequence: SEQUENCE, payload: PAYLOAD } = command ?? {};
            if (
                !validTick(TICK) ||
                TICK < prevTick ||
                TICK >= packet.toTick ||
                !validId(PLAYER_ID) ||
                !validTick(SEQUENCE) ||
                !(PAYLOAD instanceof Uint8Array) ||
                PAYLOAD.byteLength > maxPayloadBytes
            ) {
                throw new TypeError('Invalid region authority command');
            }
            prevTick = TICK;
            return { tick: TICK, playerId: PLAYER_ID, sequence: SEQUENCE, payload: Uint8Array.from(PAYLOAD) };
        });
        return {
            version: REGION_SYNC_VERSION,
            groupId: packet.groupId,
            epoch: packet.epoch,
            fromTick: packet.fromTick,
            toTick: packet.toTick,
            commands: COMMANDS,
        };
    }

    function prepareRecord(room, packet, now, senderId) {
        const SEALED = sealRoomControls(room.membership, packet);
        if (!SEALED) {
            return null;
        }
        const SEQUENCES = new Map(room.sequences);
        for (const COMMAND of packet.commands) {
            if (COMMAND.sequence <= (SEQUENCES.get(COMMAND.playerId) ?? -1)) {
                return null;
            }
            SEQUENCES.set(COMMAND.playerId, COMMAND.sequence);
        }
        const UPDATED = {
            ...room,
            nextTick: packet.toTick,
            lastProgressAtMs: now,
            leaseUntilMs:
                room.group.hostKind === 'server'
                    ? null
                    : now + (isConfirmedRoomMember(SEALED.next, senderId) ? leaseMs : 0),
            sequences: [...SEQUENCES],
            membership: SEALED.next,
        };
        const RECORD = { group: room.group, packet: packet };
        if (SEALED.controls.length) {
            RECORD.controls = SEALED.controls;
        }
        if (packet.fromTick === room.epochStartTick) {
            const ADMISSIONS = inspectRoomControls(room.membership, room.group).admissions;
            if (ADMISSIONS.length) {
                RECORD.admissions = ADMISSIONS;
            }
        }
        if (SEALED.suppressed.length) {
            RECORD.packet = { ...packet, commands: SEALED.commands };
            RECORD.suppressed = SEALED.suppressed;
        }
        return {
            record: RECORD,
            next: UPDATED,
            entry: SEALED.suppressed.length ? { ...RECORD, proposal: packet } : RECORD,
        };
    }

    let activeBarrier;

    return Object.freeze({
        open({ id, hostId, players, tick = 0 }) {
            if (
                !validId(id) ||
                !validId(hostId) ||
                !Array.isArray(players) ||
                players.length < 1 ||
                players.length > maxPlayers ||
                !players.every(validId) ||
                !players.includes(hostId) ||
                players.includes(fallbackHostId) ||
                new Set(players).size !== players.length ||
                !validTick(tick)
            ) {
                throw new TypeError('Invalid initial region roster');
            }
            const GROUP = { id, hostId, hostKind: 'player', players: [...players], epoch: 0 };
            return transaction(async (txn) => {
                if (await txn.get(AUTHORITY_KEY)) {
                    throw new Error('Room authority already exists');
                }
                const ROOM = {
                    group: GROUP,
                    baseTick: tick,
                    pruneTick: tick,
                    nextTick: tick,
                    epochStartTick: tick,
                    sequences: [],
                    membership: createRoomControls(players, tick),
                    standbyId: null,
                    leaseUntilMs: clock() + leaseMs,
                    heartbeatSequence: 0,
                };
                await txn.put(AUTHORITY_KEY, ROOM);
                return inspect(ROOM);
            });
        },
        state() {
            return transaction(async (txn) => inspect(await txn.get(AUTHORITY_KEY)));
        },
        // Internal policy call; only the room owner authenticates senderId.
        // Controls issued later cannot be inserted into a granted exclusive range.
        grantRtcControlWindow(senderId, epoch, throughTick, voters) {
            if (!validTick(throughTick)) {
                return Promise.resolve({ status: 'invalid-window' });
            }
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (
                    !ROOM ||
                    ROOM.group.epoch !== epoch ||
                    ROOM.group.hostKind !== 'player' ||
                    activeBarrier?.epoch === epoch ||
                    ROOM.group.hostId !== senderId ||
                    clock() >= ROOM.leaseUntilMs
                ) {
                    return { status: 'fenced' };
                }
                if (throughTick <= ROOM.nextTick || throughTick - ROOM.nextTick > maxBatchTicks) {
                    return { status: 'invalid-window' };
                }
                const CURRENT = ROOM.rtcVoters;
                const ROSTER = voters ?? CURRENT;
                if (
                    !Array.isArray(ROSTER) ||
                    ROSTER.length > 5 ||
                    new Set(ROSTER).size !== ROSTER.length ||
                    !ROSTER.includes(senderId)
                ) {
                    return { status: 'invalid-witness-roster' };
                }
                const CHANGED =
                    CURRENT &&
                    (CURRENT.length !== ROSTER.length || !ROSTER.every((id, index) => id === CURRENT[index]));
                if (CHANGED && ROSTER.length <= CURRENT.length) {
                    return { status: 'invalid-witness-roster' };
                }
                if ((!CURRENT || CHANGED) && ROSTER.some((id) => !isConfirmedRoomMember(ROOM.membership, id))) {
                    return { status: 'invalid-witness-roster' };
                }
                // A larger witness set can take over only once the exact old
                // window is fully mirrored. No old frame can overlap the new grant.
                if (CHANGED && ROOM.nextTick < ROOM.rtcGrantedThrough) {
                    return { status: 'drain-witness-window', ...inspect(ROOM) };
                }
                const HIGH = Math.max(throughTick, ROOM.rtcGrantedThrough ?? ROOM.nextTick);
                const NEXT = { ...ROOM, rtcGrantedThrough: HIGH, rtcVoters: [...ROSTER] };
                if (HIGH !== ROOM.rtcGrantedThrough || CHANGED) {
                    await txn.put(AUTHORITY_KEY, NEXT);
                }
                return { status: 'granted', throughTick: HIGH, ...inspect(NEXT) };
            });
        },
        setStandby(epoch, standbyId) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || ROOM.group.epoch !== epoch || ROOM.group.hostKind === 'server') {
                    return false;
                }
                if (
                    standbyId !== null &&
                    (standbyId === ROOM.group.hostId || !isConfirmedRoomMember(ROOM.membership, standbyId))
                ) {
                    throw new RangeError('Invalid standby for current epoch');
                }
                await txn.put(AUTHORITY_KEY, { ...ROOM, standbyId });
                return true;
            });
        },
        // Schedule through the trusted room control plane, never over the player RPC.
        async scheduleControl(epoch, { type, playerId, tick, payload, sequenceFloor } = {}) {
            if (
                !validTick(epoch) ||
                !isRoomControlType(type) ||
                !validId(playerId) ||
                playerId === fallbackHostId ||
                !validTick(tick) ||
                (sequenceFloor !== undefined && (!validTick(sequenceFloor) || !['join', 'online'].includes(type)))
            ) {
                throw new TypeError('Invalid region room control');
            }
            const CONTROL = { type, playerId, tick };
            if (sequenceFloor !== undefined) {
                CONTROL.sequenceFloor = sequenceFloor;
            }
            if (payload !== undefined) {
                const JSON_PAYLOAD = JSON.stringify(payload);
                const BYTES = JSON_PAYLOAD === undefined ? null : TEXT.encode(JSON_PAYLOAD);
                if (!BYTES || BYTES.byteLength > maxControlPayloadBytes) {
                    throw new TypeError('Invalid region room control payload');
                }
                const SIGNATURE = new Uint8Array(await crypto.subtle.digest('SHA-256', BYTES));
                CONTROL.payloadSignature = Array.from(SIGNATURE, (byte) => byte.toString(16).padStart(2, '0')).join('');
                CONTROL.payload = JSON.parse(JSON_PAYLOAD);
            }
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || ROOM.group.epoch !== epoch) {
                    return { status: 'fenced' };
                }
                const CONFIRMED = ROOM.sequences.find(([id]) => id === playerId)?.[1] ?? -1;
                const { next: NEXT, ...RESULT } = planRoomControl(ROOM.membership, CONTROL, {
                    nextTick: Math.max(ROOM.nextTick, ROOM.rtcGrantedThrough ?? 0),
                    maxPlayers,
                    maxPendingControls,
                    confirmedSequence: CONFIRMED,
                });
                if (NEXT) {
                    await txn.put(AUTHORITY_KEY, { ...ROOM, membership: NEXT });
                }
                return RESULT;
            });
        },
        // Use only with a sender bound to the current admitted connection.
        // A liveness pulse is not a seal and cannot advance the durable watermark.
        renewLiveness(senderId, { groupId, epoch, sequence, observedTick } = {}) {
            if (
                progressTimeoutMs === leaseMs ||
                !validId(senderId) ||
                !validId(groupId) ||
                !validTick(epoch) ||
                !validTick(sequence) ||
                sequence === 0 ||
                !validTick(observedTick)
            ) {
                return Promise.resolve(false);
            }
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                const NOW = clock();
                if (
                    !ROOM ||
                    ROOM.group.hostKind !== 'player' ||
                    activeBarrier?.epoch === epoch ||
                    ROOM.group.hostId !== senderId ||
                    ROOM.group.id !== groupId ||
                    ROOM.group.epoch !== epoch ||
                    NOW >= ROOM.leaseUntilMs ||
                    !isConfirmedRoomMember(ROOM.membership, senderId) ||
                    sequence <= (ROOM.heartbeatSequence ?? 0) ||
                    observedTick < ROOM.epochStartTick ||
                    observedTick > Math.max(ROOM.nextTick, ROOM.rtcGrantedThrough ?? 0)
                ) {
                    return false;
                }
                // On the RTC route the applied cursor can be ahead of its async
                // mirror. Accept bounded liveness, not input progress or authority.
                // This never extends the hard deadline set by the last mirror.
                // Ordinary commits keep the lease fresh; don't store each pulse.
                if (ROOM.leaseUntilMs - NOW > leaseMs * 0.55) {
                    return false;
                }
                const LAST_PROGRESS = ROOM.lastProgressAtMs ?? ROOM.leaseUntilMs - leaseMs;
                const DEADLINE = Math.min(NOW + leaseMs, LAST_PROGRESS + progressTimeoutMs);
                if (DEADLINE <= ROOM.leaseUntilMs) {
                    return false;
                }
                await txn.put(AUTHORITY_KEY, {
                    ...ROOM,
                    lastProgressAtMs: LAST_PROGRESS,
                    heartbeatSequence: sequence,
                    leaseUntilMs: DEADLINE,
                });
                return true;
            });
        },
        commit(senderId, proposedPacket, { rtcRange } = {}) {
            const PACKET = acceptPacket(proposedPacket);
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                const NOW = clock();
                if (
                    !ROOM ||
                    activeBarrier?.epoch === ROOM.group.epoch ||
                    PACKET.groupId !== ROOM.group.id ||
                    PACKET.epoch !== ROOM.group.epoch ||
                    senderId !== ROOM.group.hostId ||
                    (ROOM.group.hostKind === 'player' &&
                        (NOW >= ROOM.leaseUntilMs || !isConfirmedRoomMember(ROOM.membership, senderId)))
                ) {
                    return { status: 'fenced' };
                }
                if (rtcRange && PACKET.toTick > (ROOM.rtcGrantedThrough ?? 0)) {
                    return { status: 'invalid-window' };
                }
                if (PACKET.fromTick < ROOM.nextTick) {
                    const RETAINED = await txn.get(BATCH_KEY(PACKET.fromTick));
                    return sameBatch(RETAINED?.proposal ?? RETAINED?.packet, PACKET) &&
                        (!rtcRange || matchesRegionRtcRange(rtcRange, publicBatch(RETAINED)))
                        ? {
                              status: 'committed',
                              receipt: receipt(ROOM, RETAINED.packet),
                              ...canonicalReceipt(RETAINED),
                          }
                        : { status: 'conflict' };
                }
                if (PACKET.fromTick !== ROOM.nextTick) {
                    return { status: 'gap', nextTick: ROOM.nextTick };
                }

                const WRITE = prepareRecord(ROOM, PACKET, NOW, senderId);
                if (!WRITE || (rtcRange && !matchesRegionRtcRange(rtcRange, WRITE.record))) {
                    return { status: 'invalid-command' };
                }
                await txn.put(BATCH_KEY(PACKET.fromTick), WRITE.entry);
                await txn.put(AUTHORITY_KEY, WRITE.next);
                const { record: RECORD, next: UPDATED } = WRITE;
                // An idempotent retry gets its receipt but does not publish again.
                return {
                    status: 'committed',
                    receipt: receipt(UPDATED, RECORD.packet),
                    record: RECORD,
                    ...canonicalReceipt(RECORD),
                };
            });
        },
        // Call only after the room owner verifies socket closure or the authority lease expires.
        beginRtcHandoff(epoch, { nonce, disconnectedHostId = null } = {}) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (
                    !ROOM ||
                    ROOM.group.epoch !== epoch ||
                    ROOM.group.hostKind !== 'player' ||
                    ROOM.rtcGrantedThrough === undefined ||
                    (disconnectedHostId !== ROOM.group.hostId && clock() < ROOM.leaseUntilMs)
                ) {
                    return null;
                }
                if (activeBarrier) {
                    return activeBarrier.epoch === epoch ? activeBarrier.barrier : null;
                }
                const BARRIER = new RegionRtcHandoffTail({
                    group: ROOM.group,
                    voters: ROOM.rtcVoters,
                    nonce,
                    anchorTick: ROOM.nextTick,
                    throughTick: Math.max(ROOM.nextTick, ROOM.rtcGrantedThrough),
                });
                activeBarrier = { epoch, anchor: ROOM.nextTick, barrier: BARRIER };
                return BARRIER;
            });
        },
        // decode() is the consumer's exact prepared record codec, used on frozen authenticated reports.
        finishRtcHandoff(barrier, decode) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                const ACTIVE = activeBarrier;
                if (
                    !ACTIVE ||
                    ACTIVE.barrier !== barrier ||
                    typeof decode !== 'function' ||
                    !ROOM ||
                    ROOM.group.epoch !== ACTIVE.epoch ||
                    ROOM.nextTick !== ACTIVE.anchor
                ) {
                    return { status: 'fenced' };
                }
                const RESOLVED = barrier.resolve();
                if (RESOLVED.status !== 'ready') {
                    return RESOLVED;
                }
                let next = ROOM;
                const WRITES = [];
                for (const RANGE of RESOLVED.ranges) {
                    let packet;
                    let envelope;
                    try {
                        envelope = decode(RANGE.bytes);
                        packet = acceptPacket(envelope.proposal ?? envelope);
                    } catch {
                        // An invalid retained record never mutates the committed prefix.
                        return { status: 'invalid-tail' };
                    }
                    if (
                        packet.groupId !== ROOM.group.id ||
                        packet.epoch !== ACTIVE.epoch ||
                        packet.fromTick !== next.nextTick ||
                        packet.fromTick !== RANGE.fromTick ||
                        packet.toTick !== RANGE.toTick
                    ) {
                        return { status: 'invalid-tail' };
                    }
                    const WRITE = prepareRecord(next, packet, clock(), ROOM.group.hostId);
                    if (!WRITE || (envelope.proposal && !matchesRegionRtcRange(envelope, WRITE.record))) {
                        return { status: 'invalid-tail' };
                    }
                    WRITES.push({ key: BATCH_KEY(packet.fromTick), value: WRITE.entry, record: WRITE.record });
                    next = WRITE.next;
                }
                for (const WRITE of WRITES) {
                    await txn.put(WRITE.key, WRITE.value);
                }
                const CLOSED = { ...next, leaseUntilMs: clock(), rtcGrantedThrough: next.nextTick };
                await txn.put(AUTHORITY_KEY, CLOSED);
                activeBarrier = undefined;
                return { status: 'reconciled', nextTick: CLOSED.nextTick, records: WRITES.map(({ record }) => record) };
            });
        },
        recover(epoch, { standbyReadyId = null, disconnectedHostId = null, standbyUnavailable = false } = {}) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM) {
                    return { status: 'missing' };
                }
                if (ROOM.group.epoch !== epoch || ROOM.group.hostKind === 'server') {
                    return { status: 'current', ...inspect(ROOM) };
                }
                if (activeBarrier?.epoch === epoch || (ROOM.rtcGrantedThrough ?? 0) > ROOM.nextTick) {
                    return { status: 'rtc-tail-required', nextTick: ROOM.nextTick };
                }
                const NOW = clock();
                // The room owner can attest to transport closure. A remote peer's
                // timeout or link report must never be passed as this observation.
                const DISCONNECTED = disconnectedHostId === ROOM.group.hostId;
                if (!DISCONNECTED && NOW < ROOM.leaseUntilMs) {
                    return { status: 'active', leaseUntilMs: ROOM.leaseUntilMs };
                }
                const DEADLINE = Math.min(ROOM.leaseUntilMs, DISCONNECTED ? NOW : Infinity) + reserveGraceMs;
                const STANDBY = ROOM.standbyId !== null && isConfirmedRoomMember(ROOM.membership, ROOM.standbyId);
                const PROMOTED = STANDBY && standbyReadyId === ROOM.standbyId && NOW <= DEADLINE;
                if (!PROMOTED && STANDBY && !standbyUnavailable && NOW < DEADLINE) {
                    if (DISCONNECTED && NOW < ROOM.leaseUntilMs) {
                        await txn.put(AUTHORITY_KEY, { ...ROOM, leaseUntilMs: NOW });
                    }
                    return { status: 'waiting', untilMs: DEADLINE };
                }
                if (epoch === Number.MAX_SAFE_INTEGER) {
                    throw new RangeError('Region authority epoch exhausted');
                }
                const GROUP = {
                    ...ROOM.group,
                    hostId: PROMOTED ? ROOM.standbyId : fallbackHostId,
                    hostKind: PROMOTED ? 'player' : 'server',
                    players:
                        PROMOTED && !ROOM.group.players.includes(ROOM.standbyId)
                            ? [...ROOM.group.players, ROOM.standbyId]
                            : ROOM.group.players,
                    epoch: epoch + 1,
                };
                const NEXT = {
                    ...ROOM,
                    group: GROUP,
                    epochStartTick: ROOM.nextTick,
                    rtcGrantedThrough: undefined,
                    rtcVoters: undefined,
                    standbyId: null,
                    leaseUntilMs: PROMOTED ? NOW + leaseMs : null,
                    lastProgressAtMs: NOW,
                    heartbeatSequence: 0,
                };
                await txn.put(AUTHORITY_KEY, NEXT);
                return { status: 'promoted', ...inspect(NEXT) };
            });
        },
        // Internal room controller only. The game validates the binary world checkpoint
        // (including the donor and state checksum) against this already confirmed boundary.
        installCheckpoint(epoch, tick, bytes) {
            if (
                !validTick(epoch) ||
                !validTick(tick) ||
                !(bytes instanceof Uint8Array) ||
                !bytes.byteLength ||
                bytes.byteLength > maxCheckpointBytes
            ) {
                throw new TypeError('Invalid confirmed region checkpoint');
            }
            const COPY = Uint8Array.from(bytes);
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || ROOM.group.epoch !== epoch) {
                    return { status: 'fenced' };
                }
                if (
                    tick < ROOM.baseTick ||
                    tick > ROOM.nextTick ||
                    (tick < ROOM.nextTick && !(await txn.get(BATCH_KEY(tick))))
                ) {
                    return { status: 'not-a-confirmed-boundary' };
                }
                const EXISTING = await txn.get(CHECKPOINT_KEY);
                if (EXISTING?.tick === tick) {
                    return { status: samePayload(EXISTING.bytes, COPY) ? 'checkpointed' : 'conflict' };
                }
                await txn.put(CHECKPOINT_KEY, { groupId: ROOM.group.id, tick, bytes: COPY });
                await txn.put(AUTHORITY_KEY, { ...ROOM, baseTick: tick });
                return { status: 'checkpointed' };
            });
        },
        // The room's authenticated active writer must already have received its
        // ACK through this cursor. Otherwise pruning could erase an ACK retry.
        pruneBatches(epoch, writerConfirmedTick, limit = MAX_BATCHES_PER_PRUNE) {
            if (
                !validTick(epoch) ||
                !validTick(writerConfirmedTick) ||
                !validTick(limit) ||
                limit < 1 ||
                limit > MAX_BATCHES_PER_PRUNE
            ) {
                throw new RangeError('Invalid region journal pruning limit');
            }
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || ROOM.group.epoch !== epoch || writerConfirmedTick > ROOM.nextTick) {
                    return { deleted: 0, more: false };
                }
                const LIMIT_TICK = Math.min(ROOM.baseTick, writerConfirmedTick);
                let cursor = ROOM.pruneTick;
                let deleted = 0;
                while (cursor < LIMIT_TICK && deleted < limit) {
                    const KEY = BATCH_KEY(cursor);
                    const ENTRY = await txn.get(KEY);
                    if (!ENTRY || ENTRY.packet.fromTick !== cursor || ENTRY.packet.toTick > ROOM.baseTick) {
                        throw new RangeError('Region journal cannot prune an unverified range');
                    }
                    if (ENTRY.packet.toTick > LIMIT_TICK) {
                        break;
                    }
                    await txn.delete(KEY);
                    cursor = ENTRY.packet.toTick;
                    deleted++;
                }
                if (deleted) {
                    await txn.put(AUTHORITY_KEY, { ...ROOM, pruneTick: cursor });
                }
                return { deleted, more: deleted === limit && cursor < LIMIT_TICK };
            });
        },
        readBatch(fromTick) {
            if (!validTick(fromTick)) {
                throw new TypeError('Invalid region journal cursor');
            }
            return transaction(async (txn) => publicBatch(await txn.get(BATCH_KEY(fromTick))));
        },
        readCatchUp(fromTick) {
            if (!validTick(fromTick)) {
                throw new TypeError('Invalid region catch-up cursor');
            }
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || fromTick > ROOM.nextTick) {
                    return { status: 'unavailable' };
                }
                if (fromTick < ROOM.baseTick) {
                    const CHECKPOINT = await txn.get(CHECKPOINT_KEY);
                    return CHECKPOINT
                        ? { status: 'checkpoint-required', checkpoint: CHECKPOINT }
                        : { status: 'unavailable' };
                }
                if (fromTick === ROOM.nextTick) {
                    return { status: 'caught-up' };
                }
                const START = Math.max(ROOM.baseTick, fromTick - maxBatchTicks + 1);
                for (let cursor = fromTick; cursor >= START; cursor--) {
                    const ENTRY = await txn.get(BATCH_KEY(cursor));
                    if (ENTRY) {
                        if (ENTRY.packet.toTick > fromTick) {
                            return { status: 'batch', ...publicBatch(ENTRY) };
                        }
                        break;
                    }
                }
                return { status: 'unavailable' };
            });
        },
    });
}
