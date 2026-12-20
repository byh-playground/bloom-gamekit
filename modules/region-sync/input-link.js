import { createValueCodec } from '../deterministic/value-codec.js';
import { REGION_SYNC_VERSION, RegionInputHost, RegionInputReplica } from './core.js';

// Positional binary values avoid repeated field names and player ID strings.
// Both sides use the same sorted epoch roster and existing bounded value codec.
const RESERVATION_STATUS = new Set([
    'accepted',
    'disabled',
    'late',
    'too-far',
    'boundary',
    'inactive',
    'sequence',
    'tick-order',
    'capacity',
]);

function validTick(tick) {
    return Number.isSafeInteger(tick) && tick >= 0;
}

function createWire(session, maxPacketBytes) {
    const LIMITS = session.limits;
    if (
        !Number.isSafeInteger(maxPacketBytes) ||
        maxPacketBytes > 16 * 1024 * 1024 ||
        maxPacketBytes < 1024 + LIMITS.maxPendingCommands * (LIMITS.maxPayloadBytes + 64)
    ) {
        throw new RangeError('Region wire capacity must fit a full sealed command batch');
    }
    const CODEC = createValueCodec({
        maxBytes: maxPacketBytes,
        maxDepth: 8,
        maxEntries: LIMITS.maxPendingCommands * 16 + 64,
    });
    const GROUP = session.group;
    const HEADER = [REGION_SYNC_VERSION, GROUP.id, GROUP.epoch];
    // Validate identifiers before the first irreversible seal.
    CODEC.encode(HEADER);

    function unpack(data, length, alternateLength) {
        const FRAME = CODEC.decode(data);
        if (
            !Array.isArray(FRAME) ||
            (FRAME.length !== length && FRAME.length !== alternateLength)
        ) {
            throw new TypeError('Invalid region wire frame');
        }
        if (FRAME[1] !== GROUP.id || FRAME[2] !== GROUP.epoch) {
            return null;
        }
        if (FRAME[0] !== REGION_SYNC_VERSION) {
            throw new Error('Region wire version mismatch');
        }
        return FRAME;
    }

    return {
        input(sequence, payload, executeTick) {
            if (
                !Number.isSafeInteger(sequence) ||
                sequence < 0 ||
                !(payload instanceof Uint8Array) ||
                payload.length > LIMITS.maxPayloadBytes ||
                (executeTick !== undefined && !validTick(executeTick))
            ) {
                throw new TypeError('Invalid region input');
            }
            return CODEC.encode(
                executeTick === undefined
                    ? [...HEADER, sequence, payload]
                    : [...HEADER, sequence, payload, executeTick],
            );
        },
        readInput(data) {
            const FRAME = unpack(data, 5, 6);
            return (
                FRAME && {
                    version: FRAME[0],
                    groupId: FRAME[1],
                    epoch: FRAME[2],
                    sequence: FRAME[3],
                    payload: FRAME[4],
                    ...(FRAME.length === 6 ? { executeTick: FRAME[5] } : {}),
                }
            );
        },
        batch(packet) {
            return CODEC.encode([
                ...HEADER,
                packet.fromTick,
                packet.toTick,
                packet.commands.map((command) => [
                    command.tick,
                    session.playerIndex(command.playerId),
                    command.sequence,
                    command.payload,
                ]),
            ]);
        },
        reservation(sequence, tick, status) {
            return CODEC.encode([...HEADER, 'reservation', sequence, tick, status]);
        },
        readServer(data) {
            const FRAME = unpack(data, 6, 7);
            if (!FRAME) {
                return null;
            }
            if (FRAME.length === 7) {
                if (
                    FRAME[3] !== 'reservation' ||
                    !validTick(FRAME[4]) ||
                    !validTick(FRAME[5]) ||
                    !RESERVATION_STATUS.has(FRAME[6])
                ) {
                    throw new TypeError('Invalid region reservation receipt');
                }
                return { receipt: { sequence: FRAME[4], tick: FRAME[5], status: FRAME[6] } };
            }
            if (!Array.isArray(FRAME[5]) || FRAME[5].length > LIMITS.maxPendingCommands) {
                throw new RangeError('Invalid region wire command count');
            }
            return {
                version: FRAME[0],
                groupId: FRAME[1],
                epoch: FRAME[2],
                fromTick: FRAME[3],
                toTick: FRAME[4],
                commands: FRAME[5].map((row) => {
                    if (
                        !Array.isArray(row) ||
                        row.length !== 4 ||
                        !Number.isInteger(row[1]) ||
                        row[1] < 0
                    ) {
                        throw new TypeError('Invalid region wire command');
                    }
                    const PLAYER_ID = session.playerIdAt(row[1]);
                    if (PLAYER_ID === undefined) {
                        throw new TypeError('Unknown region wire player index');
                    }
                    return { tick: row[0], playerId: PLAYER_ID, sequence: row[2], payload: row[3] };
                }),
            };
        },
    };
}

function transportCheck(transport) {
    if (typeof transport?.send !== 'function' || typeof transport?.subscribe !== 'function') {
        throw new TypeError('Region input needs a reliable ordered transport');
    }
}

function report(callback, error, playerId) {
    try {
        callback(error, playerId);
    } catch {
        // A failing observer must not stop the other participants.
    }
}

/** Same input sequencer for a player host or a server with no simulation. */
export function createRegionInputRelay({
    host,
    maxPacketBytes = 1024 * 1024,
    onPeerError = () => {},
    onReservedCommand,
} = {}) {
    if (
        !(host instanceof RegionInputHost) ||
        typeof onPeerError !== 'function' ||
        (onReservedCommand !== undefined && typeof onReservedCommand !== 'function')
    ) {
        throw new TypeError('Region input host required');
    }
    const WIRE = createWire(host, maxPacketBytes);
    const LINKS = new Map();
    let closed = false;

    function detach(playerId, link) {
        if (LINKS.get(playerId) !== link) {
            return false;
        }
        LINKS.delete(playerId);
        link.unsubscribe?.();
        return true;
    }

    function fail(playerId, link, error) {
        detach(playerId, link);
        report(onPeerError, error, playerId);
    }

    return Object.freeze({
        get size() {
            return LINKS.size;
        },
        attach(playerId, transport) {
            transportCheck(transport);
            if (
                closed ||
                !host.isPlayerActive(playerId) ||
                playerId === host.group.hostId ||
                LINKS.has(playerId)
            ) {
                throw new Error('Invalid or duplicate region input link');
            }
            const LINK = { transport, unsubscribe: null };
            LINKS.set(playerId, LINK);
            try {
                LINK.unsubscribe = transport.subscribe((data) => {
                    if (LINKS.get(playerId) !== LINK) {
                        return;
                    }
                    try {
                        const PACKET = WIRE.readInput(data);
                        if (PACKET && Object.hasOwn(PACKET, 'executeTick')) {
                            let accepted;
                            const CAPTURE = onReservedCommand
                                ? (command) => (accepted = command)
                                : undefined;
                            const STATUS = host.receiveReservation(playerId, PACKET, CAPTURE);
                            let sent = true;
                            try {
                                if (accepted) {
                                    onReservedCommand(accepted);
                                }
                            } finally {
                                if (STATUS !== null) {
                                    sent =
                                        transport.send(
                                            WIRE.reservation(
                                                PACKET.sequence,
                                                PACKET.executeTick,
                                                STATUS,
                                            ),
                                        ) !== false;
                                }
                            }
                            if (!sent) {
                                throw new Error('Region reservation receipt unavailable');
                            }
                        } else if (PACKET) {
                            if (host.limits.reservationWindowTicks) {
                                throw new Error('Region reservation tick required');
                            }
                            host.receiveInput(playerId, PACKET);
                        }
                    } catch (error) {
                        fail(playerId, LINK, error);
                    }
                });
                if (LINKS.get(playerId) !== LINK) {
                    LINK.unsubscribe();
                }
            } catch (error) {
                LINKS.delete(playerId);
                throw error;
            }
            return () => detach(playerId, LINK);
        },
        publish(toTick, { broadcast = true } = {}) {
            if (closed) {
                throw new Error('Region relay closed');
            }
            const PACKET = host.seal(toTick);
            const DATA = WIRE.batch(PACKET);
            const FAILED_PLAYERS = [];
            if (broadcast) {
                for (const [PLAYER, LINK] of LINKS) {
                    try {
                        if (LINK.transport.send(DATA) === false) {
                            throw new Error('Region input send unavailable');
                        }
                    } catch (error) {
                        FAILED_PLAYERS.push(PLAYER);
                        fail(PLAYER, LINK, error);
                    }
                }
            }
            // A player host consumes packet in its own replica. A server just sends bytes.
            return { packet: PACKET, bytes: DATA, failedPlayers: FAILED_PLAYERS };
        },
        close() {
            closed = true;
            for (const [PLAYER, LINK] of LINKS) {
                detach(PLAYER, LINK);
            }
        },
    });
}

/** Client sends commands and receives only host-sealed input ranges. */
export function createRegionInputClient({
    replica,
    localPlayerId,
    transport,
    observer = false,
    maxPacketBytes = 1024 * 1024,
    onError = () => {},
    onReservation = () => {},
} = {}) {
    if (
        !(replica instanceof RegionInputReplica) ||
        typeof localPlayerId !== 'string' ||
        !localPlayerId.length ||
        localPlayerId.length > 128 ||
        typeof observer !== 'boolean' ||
        (!observer && !replica.isPlayerActive(localPlayerId)) ||
        replica.group.hostId === localPlayerId ||
        typeof onError !== 'function' ||
        typeof onReservation !== 'function'
    ) {
        throw new TypeError('Region input replica or local player');
    }
    transportCheck(transport);
    const WIRE = createWire(replica, maxPacketBytes);
    let closed = false;
    let failed = false;
    const UNSUBSCRIBE = transport.subscribe((data) => {
        if (closed || failed) {
            return;
        }
        try {
            const PACKET = WIRE.readServer(data);
            if (PACKET?.receipt) {
                if (!replica.limits.reservationWindowTicks) {
                    throw new Error('Unexpected reservation receipt');
                }
                onReservation(PACKET.receipt);
            } else if (PACKET) {
                replica.receive(replica.group.hostId, PACKET);
            }
        } catch (error) {
            failed = true;
            report(onError, error, localPlayerId);
        }
    });
    return Object.freeze({
        get failed() {
            return failed;
        },
        submit(sequence, payload, executeTick) {
            const RESERVED = Boolean(replica.limits.reservationWindowTicks);
            if ((executeTick !== undefined) !== RESERVED) {
                throw new TypeError('Region reservation setting and tick must match');
            }
            if (closed || failed || !replica.isPlayerActive(localPlayerId)) {
                return false;
            }
            // True is local send acceptance, not an ACK of host scheduling.
            return transport.send(WIRE.input(sequence, payload, executeTick)) !== false;
        },
        close() {
            if (!closed) {
                closed = true;
                UNSUBSCRIBE();
            }
        },
    });
}
