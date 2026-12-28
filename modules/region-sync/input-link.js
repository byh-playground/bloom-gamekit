import { createValueCodec } from '../deterministic/value-codec.js';
import { REGION_SYNC_VERSION, RegionInputHost, RegionInputReplica } from './core.js';

// Positional binary values avoid repeated field names and player ID strings.
// Both sides use the same sorted epoch roster and existing bounded value codec.

class InputLink {
    static validTick(tick) {
        return Number.isSafeInteger(tick) && tick >= 0;
    }

    static transportCheck(transport) {
        if (typeof transport?.send !== 'function' || typeof transport?.subscribe !== 'function') {
            throw new TypeError('Region input needs a reliable ordered transport');
        }
    }

    static report(callback, error, playerId) {
        try {
            callback(error, playerId);
        } catch {
            // A failing observer must not stop the other participants.
        }
    }
}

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

function createWire(session, maxPacketBytes, ...args) {
    return new RegionWire().open(session, maxPacketBytes, ...args);
}
class RegionWire {
    #session;
    #limits;
    #codec;
    #group;
    #header;
    open(session, maxPacketBytes) {
        this.#session = session;

        this.#limits = this.#session.limits;
        if (
            !Number.isSafeInteger(maxPacketBytes) ||
            maxPacketBytes > 16 * 1024 * 1024 ||
            maxPacketBytes < 1024 + this.#limits.maxPendingCommands * (this.#limits.maxPayloadBytes + 64)
        ) {
            throw new RangeError('Region wire capacity must fit a full sealed command batch');
        }
        this.#codec = createValueCodec({
            maxBytes: maxPacketBytes,
            maxDepth: 8,
            maxEntries: this.#limits.maxPendingCommands * 16 + 64,
        });
        this.#group = this.#session.group;
        this.#header = [REGION_SYNC_VERSION, this.#group.id, this.#group.epoch];
        // Validate identifiers before the first irreversible seal.
        this.#codec.encode(this.#header);

        return {
            input: this.#input,
            readInput: this.#readInput,
            batch: this.#batch,
            reservation: this.#reservation,
            readServer: this.#readServer,
        };
    }
    #unpack(data, length, alternateLength) {
        const FRAME = this.#codec.decode(data);
        if (!Array.isArray(FRAME) || (FRAME.length !== length && FRAME.length !== alternateLength)) {
            throw new TypeError('Invalid region wire frame');
        }
        if (FRAME[1] !== this.#group.id || FRAME[2] !== this.#group.epoch) {
            return null;
        }
        if (FRAME[0] !== REGION_SYNC_VERSION) {
            throw new Error('Region wire version mismatch');
        }
        return FRAME;
    }
    #input = (sequence, payload, executeTick) => {
        if (
            !Number.isSafeInteger(sequence) ||
            sequence < 0 ||
            !(payload instanceof Uint8Array) ||
            payload.length > this.#limits.maxPayloadBytes ||
            (executeTick !== undefined && !InputLink.validTick(executeTick))
        ) {
            throw new TypeError('Invalid region input');
        }
        return this.#codec.encode(
            executeTick === undefined
                ? [...this.#header, sequence, payload]
                : [...this.#header, sequence, payload, executeTick],
        );
    };
    #readInput = (data) => {
        const FRAME = this.#unpack(data, 5, 6);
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
    };
    #batch = (packet) => {
        return this.#codec.encode([
            ...this.#header,
            packet.fromTick,
            packet.toTick,
            packet.commands.map((command) => [
                command.tick,
                this.#session.playerIndex(command.playerId),
                command.sequence,
                command.payload,
            ]),
        ]);
    };
    #reservation = (sequence, tick, status) => {
        return this.#codec.encode([...this.#header, 'reservation', sequence, tick, status]);
    };
    #readServer = (data) => {
        const FRAME = this.#unpack(data, 6, 7);
        if (!FRAME) {
            return null;
        }
        if (FRAME.length === 7) {
            if (
                FRAME[3] !== 'reservation' ||
                !InputLink.validTick(FRAME[4]) ||
                !InputLink.validTick(FRAME[5]) ||
                !RESERVATION_STATUS.has(FRAME[6])
            ) {
                throw new TypeError('Invalid region reservation receipt');
            }
            return { receipt: { sequence: FRAME[4], tick: FRAME[5], status: FRAME[6] } };
        }
        if (!Array.isArray(FRAME[5]) || FRAME[5].length > this.#limits.maxPendingCommands) {
            throw new RangeError('Invalid region wire command count');
        }
        return {
            version: FRAME[0],
            groupId: FRAME[1],
            epoch: FRAME[2],
            fromTick: FRAME[3],
            toTick: FRAME[4],
            commands: FRAME[5].map((row) => {
                if (!Array.isArray(row) || row.length !== 4 || !Number.isInteger(row[1]) || row[1] < 0) {
                    throw new TypeError('Invalid region wire command');
                }
                const PLAYER_ID = this.#session.playerIdAt(row[1]);
                if (PLAYER_ID === undefined) {
                    throw new TypeError('Unknown region wire player index');
                }
                return { tick: row[0], playerId: PLAYER_ID, sequence: row[2], payload: row[3] };
            }),
        };
    };
}

/** Same input sequencer for a player host or a server with no simulation. */
export function createRegionInputRelay(...args) {
    return new RegionInputRelay().open(...args);
}
class RegionInputRelay {
    #host;
    #onPeerError;
    #onReservedCommand;
    #wire;
    #links;
    #closed;
    open({ host, maxPacketBytes = 1024 * 1024, onPeerError = () => {}, onReservedCommand } = {}) {
        const OWNER = this;
        this.#host = host;
        this.#onPeerError = onPeerError;
        this.#onReservedCommand = onReservedCommand;

        if (
            !(this.#host instanceof RegionInputHost) ||
            typeof this.#onPeerError !== 'function' ||
            (this.#onReservedCommand !== undefined && typeof this.#onReservedCommand !== 'function')
        ) {
            throw new TypeError('Region input host required');
        }
        this.#wire = createWire(this.#host, maxPacketBytes);
        this.#links = new Map();
        this.#closed = false;

        return Object.freeze({
            get size() {
                return OWNER.#links.size;
            },
            attach: this.#attach,
            publish: this.#publish,
            close: this.#close,
        });
    }
    #detach(playerId, link) {
        if (this.#links.get(playerId) !== link) {
            return false;
        }
        this.#links.delete(playerId);
        link.unsubscribe?.();
        return true;
    }
    #fail(playerId, link, error) {
        this.#detach(playerId, link);
        InputLink.report(this.#onPeerError, error, playerId);
    }
    #attach = (playerId, transport) => {
        InputLink.transportCheck(transport);
        if (
            this.#closed ||
            !this.#host.isPlayerActive(playerId) ||
            playerId === this.#host.group.hostId ||
            this.#links.has(playerId)
        ) {
            throw new Error('Invalid or duplicate region input link');
        }
        const LINK = { transport, unsubscribe: null };
        this.#links.set(playerId, LINK);
        try {
            LINK.unsubscribe = transport.subscribe((data) => {
                if (this.#links.get(playerId) !== LINK) {
                    return;
                }
                try {
                    const PACKET = this.#wire.readInput(data);
                    if (PACKET && Object.hasOwn(PACKET, 'executeTick')) {
                        let accepted;
                        const CAPTURE = this.#onReservedCommand ? (command) => (accepted = command) : undefined;
                        const STATUS = this.#host.receiveReservation(playerId, PACKET, CAPTURE);
                        let sent = true;
                        try {
                            if (accepted) {
                                (0, this.#onReservedCommand)(accepted);
                            }
                        } finally {
                            if (STATUS !== null) {
                                sent =
                                    transport.send(
                                        this.#wire.reservation(PACKET.sequence, PACKET.executeTick, STATUS),
                                    ) !== false;
                            }
                        }
                        if (!sent) {
                            throw new Error('Region reservation receipt unavailable');
                        }
                    } else if (PACKET) {
                        if (this.#host.limits.reservationWindowTicks) {
                            throw new Error('Region reservation tick required');
                        }
                        this.#host.receiveInput(playerId, PACKET);
                    }
                } catch (error) {
                    this.#fail(playerId, LINK, error);
                }
            });
            if (this.#links.get(playerId) !== LINK) {
                LINK.unsubscribe();
            }
        } catch (error) {
            this.#links.delete(playerId);
            throw error;
        }
        return () => this.#detach(playerId, LINK);
    };
    #publish = (toTick, { broadcast = true } = {}) => {
        if (this.#closed) {
            throw new Error('Region relay closed');
        }
        const PACKET = this.#host.seal(toTick);
        const DATA = this.#wire.batch(PACKET);
        const FAILED_PLAYERS = [];
        if (broadcast) {
            for (const [PLAYER, LINK] of this.#links) {
                try {
                    if (LINK.transport.send(DATA) === false) {
                        throw new Error('Region input send unavailable');
                    }
                } catch (error) {
                    FAILED_PLAYERS.push(PLAYER);
                    this.#fail(PLAYER, LINK, error);
                }
            }
        }
        // A player host consumes packet in its own replica. A server just sends bytes.
        return { packet: PACKET, bytes: DATA, failedPlayers: FAILED_PLAYERS };
    };
    #close = () => {
        this.#closed = true;
        for (const [PLAYER, LINK] of this.#links) {
            this.#detach(PLAYER, LINK);
        }
    };
}

/** Client sends commands and receives only host-sealed input ranges. */
export function createRegionInputClient(...args) {
    return new RegionInputClient().open(...args);
}
class RegionInputClient {
    #replica;
    #localPlayerId;
    #transport;
    #wire;
    #closed;
    #failed;
    #unsubscribe;
    open({
        replica,
        localPlayerId,
        transport,
        observer = false,
        maxPacketBytes = 1024 * 1024,
        onError = () => {},
        onReservation = () => {},
    } = {}) {
        const OWNER = this;
        this.#replica = replica;
        this.#localPlayerId = localPlayerId;
        this.#transport = transport;

        if (
            !(this.#replica instanceof RegionInputReplica) ||
            typeof this.#localPlayerId !== 'string' ||
            !this.#localPlayerId.length ||
            this.#localPlayerId.length > 128 ||
            typeof observer !== 'boolean' ||
            (!observer && !this.#replica.isPlayerActive(this.#localPlayerId)) ||
            this.#replica.group.hostId === this.#localPlayerId ||
            typeof onError !== 'function' ||
            typeof onReservation !== 'function'
        ) {
            throw new TypeError('Region input replica or local player');
        }
        InputLink.transportCheck(this.#transport);
        this.#wire = createWire(this.#replica, maxPacketBytes);
        this.#closed = false;
        this.#failed = false;
        this.#unsubscribe = this.#transport.subscribe((data) => {
            if (this.#closed || this.#failed) {
                return;
            }
            try {
                const PACKET = this.#wire.readServer(data);
                if (PACKET?.receipt) {
                    if (!this.#replica.limits.reservationWindowTicks) {
                        throw new Error('Unexpected reservation receipt');
                    }
                    onReservation(PACKET.receipt);
                } else if (PACKET) {
                    this.#replica.receive(this.#replica.group.hostId, PACKET);
                }
            } catch (error) {
                this.#failed = true;
                InputLink.report(onError, error, this.#localPlayerId);
            }
        });
        return Object.freeze({
            get failed() {
                return OWNER.#failed;
            },
            submit: this.#submit,
            close: this.#close,
        });
    }
    #submit = (sequence, payload, executeTick) => {
        const RESERVED = Boolean(this.#replica.limits.reservationWindowTicks);
        if ((executeTick !== undefined) !== RESERVED) {
            throw new TypeError('Region reservation setting and tick must match');
        }
        if (this.#closed || this.#failed || !this.#replica.isPlayerActive(this.#localPlayerId)) {
            return false;
        }
        // True is local send acceptance, not an ACK of host scheduling.
        return this.#transport.send(this.#wire.input(sequence, payload, executeTick)) !== false;
    };
    #close = () => {
        if (!this.#closed) {
            this.#closed = true;
            this.#unsubscribe();
        }
    };
}
