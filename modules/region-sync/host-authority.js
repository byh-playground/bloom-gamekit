import { REGION_SYNC_VERSION } from './core.js';

const AUTHORITY_KEY = 'authority';
const CHECKPOINT_KEY = 'checkpoint';
const MAX_BATCHES_PER_PRUNE = 64;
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
    } = room;
    return {
        group: GROUP,
        standbyId: STANDBY_ID,
        nextTick: NEXT_TICK,
        baseTick: BASE_TICK,
        leaseUntilMs: LEASE_UNTIL_MS,
        sequences: SEQUENCES,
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
    reserveGraceMs,
    fallbackHostId,
    maxBatchTicks = 64,
    maxCommands = 256,
    maxPayloadBytes = 1024,
    maxCheckpointBytes = 1024 * 1024,
} = {}) {
    if (
        typeof transaction !== 'function' ||
        typeof clock !== 'function' ||
        !validId(fallbackHostId) ||
        !validTick(reserveGraceMs) ||
        ![leaseMs, maxBatchTicks, maxCommands, maxPayloadBytes, maxCheckpointBytes].every((n) => validTick(n) && n > 0)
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

    return Object.freeze({
        open({ id, hostId, players, tick = 0 }) {
            if (
                !validId(id) ||
                !validId(hostId) ||
                !Array.isArray(players) ||
                players.length < 2 ||
                players.length > 256 ||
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
                    sequences: [],
                    standbyId: null,
                    leaseUntilMs: clock() + leaseMs,
                };
                await txn.put(AUTHORITY_KEY, ROOM);
                return inspect(ROOM);
            });
        },
        state() {
            return transaction(async (txn) => inspect(await txn.get(AUTHORITY_KEY)));
        },
        setStandby(epoch, standbyId) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM || ROOM.group.epoch !== epoch || ROOM.group.hostKind === 'server') {
                    return false;
                }
                if (
                    standbyId !== null &&
                    (standbyId === ROOM.group.hostId || !ROOM.group.players.includes(standbyId))
                ) {
                    throw new RangeError('Invalid standby for current epoch');
                }
                await txn.put(AUTHORITY_KEY, { ...ROOM, standbyId });
                return true;
            });
        },
        commit(senderId, proposedPacket) {
            const PACKET = acceptPacket(proposedPacket);
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                const NOW = clock();
                if (
                    !ROOM ||
                    PACKET.groupId !== ROOM.group.id ||
                    PACKET.epoch !== ROOM.group.epoch ||
                    senderId !== ROOM.group.hostId ||
                    (ROOM.group.hostKind === 'player' && NOW >= ROOM.leaseUntilMs)
                ) {
                    return { status: 'fenced' };
                }
                if (PACKET.fromTick < ROOM.nextTick) {
                    const RETAINED = (await txn.get(BATCH_KEY(PACKET.fromTick)))?.packet;
                    return sameBatch(RETAINED, PACKET)
                        ? { status: 'committed', receipt: receipt(ROOM, RETAINED) }
                        : { status: 'conflict' };
                }
                if (PACKET.fromTick !== ROOM.nextTick) {
                    return { status: 'gap', nextTick: ROOM.nextTick };
                }

                const SEQUENCES = new Map(ROOM.sequences);
                const PLAYERS = new Set(ROOM.group.players);
                for (const COMMAND of PACKET.commands) {
                    if (!PLAYERS.has(COMMAND.playerId) || COMMAND.sequence <= (SEQUENCES.get(COMMAND.playerId) ?? -1)) {
                        return { status: 'invalid-command' };
                    }
                    SEQUENCES.set(COMMAND.playerId, COMMAND.sequence);
                }
                const UPDATED = {
                    ...ROOM,
                    nextTick: PACKET.toTick,
                    leaseUntilMs: ROOM.group.hostKind === 'server' ? null : NOW + leaseMs,
                    sequences: [...SEQUENCES],
                };
                const RECORD = { group: ROOM.group, packet: PACKET };
                await txn.put(BATCH_KEY(PACKET.fromTick), RECORD);
                await txn.put(AUTHORITY_KEY, UPDATED);
                // An idempotent retry gets its receipt but does not publish again.
                return { status: 'committed', receipt: receipt(UPDATED, PACKET), record: RECORD };
            });
        },
        recover(epoch, { standbyReadyId = null } = {}) {
            return transaction(async (txn) => {
                const ROOM = await txn.get(AUTHORITY_KEY);
                if (!ROOM) {
                    return { status: 'missing' };
                }
                if (ROOM.group.epoch !== epoch || ROOM.group.hostKind === 'server') {
                    return { status: 'current', ...inspect(ROOM) };
                }
                const NOW = clock();
                if (NOW < ROOM.leaseUntilMs) {
                    return { status: 'active', leaseUntilMs: ROOM.leaseUntilMs };
                }
                const DEADLINE = ROOM.leaseUntilMs + reserveGraceMs;
                const PROMOTED = ROOM.standbyId !== null && standbyReadyId === ROOM.standbyId && NOW <= DEADLINE;
                if (!PROMOTED && ROOM.standbyId !== null && NOW < DEADLINE) {
                    return { status: 'waiting', untilMs: DEADLINE };
                }
                if (epoch === Number.MAX_SAFE_INTEGER) {
                    throw new RangeError('Region authority epoch exhausted');
                }
                const GROUP = {
                    ...ROOM.group,
                    hostId: PROMOTED ? ROOM.standbyId : fallbackHostId,
                    hostKind: PROMOTED ? 'player' : 'server',
                    epoch: epoch + 1,
                };
                const NEXT = {
                    ...ROOM,
                    group: GROUP,
                    standbyId: null,
                    leaseUntilMs: PROMOTED ? NOW + leaseMs : null,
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
            return transaction((txn) => txn.get(BATCH_KEY(fromTick)));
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
                const ENTRY = await txn.get(BATCH_KEY(fromTick));
                return ENTRY ? { status: 'batch', ...ENTRY } : { status: 'unavailable' };
            });
        },
    });
}
