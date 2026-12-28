import { encodeRegionCommands, encodeRegionCommandSeal } from '../region-sync/index.js';
import { checkMeshPayloadBytes, encodeMeshCommandManifest } from './mesh-command-wire.js';

const MAX_REPAIR_HISTORY = 24;
const MAX_OUTGOING = 24;
export const MESH_CANONICAL_TAG = 251;

// This transport adapter observes already selected commands from the authoritative input host.
// Neither an RTC peer's readiness nor an async digest can hold the authority clock.
class MeshHostCommandPort {
    static #tagged(bytes) {
        const FRAME = new Uint8Array(bytes.length + 1);
        FRAME[0] = MESH_CANONICAL_TAG;
        FRAME.set(bytes, 1);
        return FRAME;
    }

    #sessions = new Map();
    #journal = new Map();
    #serial = Promise.resolve();
    #generation = 0;
    #onSeat;
    #local;

    #payloadBytes;
    #sendLocal;
    #prefix;
    #connectionOf;
    constructor({ onSeat = () => {}, payloadBytes, sendLocal, messagePrefix, connectionOf } = {}) {
        checkMeshPayloadBytes(payloadBytes);
        if (
            typeof sendLocal !== 'function' ||
            typeof messagePrefix !== 'string' ||
            !messagePrefix ||
            typeof connectionOf !== 'function' ||
            typeof onSeat !== 'function'
        ) {
            throw new TypeError('Invalid mesh host adapter');
        }
        this.#payloadBytes = payloadBytes;
        this.#sendLocal = sendLocal;
        this.#prefix = messagePrefix;
        this.#connectionOf = connectionOf;
        this.#onSeat = onSeat;
    }

    startLocal(peer) {
        this.#local = peer;
    }

    startGuest(peer, group, boundary, send) {
        const SOCKET = peer.socket;
        if (!SOCKET || !Number.isSafeInteger(boundary) || this.#sessions.has(SOCKET)) {
            return;
        }
        this.#sessions.set(SOCKET, {
            boundary,
            epoch: group.epoch,
            lastRepair: boundary - 1,
            queued: 0,
        });
        // Initial checkpoint/tail precedes this marker on the same reliable channel.
        if (!send({ type: this.#prefix + '-stream', groupId: group.id, epoch: group.epoch, boundary })) {
            SOCKET.close(1012, 'Mesh stream unavailable');
        }
    }

    acceptProvisional(command, epoch) {
        this.localAccepted(command, epoch);
        return true;
    }

    checkpointProvisional() {
        return []; // Cold entry uses canonical history only; exact repair handles missing bytes.
    }

    localAccepted(command, epoch) {
        if (!this.#local?.socket) {
            return;
        }
        this.#sendLocal(this.#local, {
            type: this.#prefix + '-local-provisional',
            epoch,
            ...command,
            payload: [...command.payload],
        });
    }

    pong(at, host) {
        return {
            type: 'pong',
            at,
            ...(host
                ? {
                      authority: {
                          epoch: host.group.epoch,
                          tick: host.nextTick,
                      },
                  }
                : {}),
        };
    }

    seatActivated(peer, info) {
        this.#onSeat(peer.socket, {
            ...info,
            playerId: peer.id,
            activeAt: peer.activation,
            connection: this.#connectionOf(peer),
        });
    }
    seal({ group, canonical: packet, playerIndex }) {
        const { epoch: EPOCH } = group;
        const TICK = packet.fromTick;
        const ROWS = packet.commands.map(({ playerId, sequence, payload }) => ({
            playerIndex: playerIndex(playerId),
            sequence,
            payload: payload.slice(),
        }));
        this.#journal.set(TICK, { epoch: EPOCH, rows: ROWS });
        while (this.#journal.size > MAX_REPAIR_HISTORY) {
            this.#journal.delete(this.#journal.keys().next().value);
        }
        const G = this.#generation;
        // Freeze the recipient list synchronously with the original seal. Serial hashing
        // orders outgoing manifests, but does not await any recipient or repair.
        const DELIVERY = new MeshHostCommandPort.#Delivery(this, EPOCH, TICK, ROWS);
        this.#serial = this.#serial
            .then(async () => {
                if (G !== this.#generation || !DELIVERY.outgoing.length) {
                    return;
                }
                const BYTES = MeshHostCommandPort.#tagged(
                    await encodeMeshCommandManifest({
                        epoch: EPOCH,
                        tick: TICK,
                        rows: ROWS,
                        payloadBytes: this.#payloadBytes,
                    }),
                );
                if (G !== this.#generation) {
                    return;
                }
                for (const { socket: SOCKET, stream: STREAM, send: SEND } of DELIVERY.outgoing) {
                    if (this.#sessions.get(SOCKET) !== STREAM) {
                        continue;
                    }
                    STREAM.queued--;
                    if (!SEND(BYTES)) {
                        SOCKET.close(1012, 'Mesh manifest unavailable');
                    }
                }
            })
            .catch(() => {
                for (const { socket: SOCKET, stream: STREAM } of DELIVERY.outgoing) {
                    if (this.#sessions.get(SOCKET) === STREAM) {
                        SOCKET.close(1012, 'Mesh manifest invalid');
                    }
                }
            });
        return DELIVERY.add;
    }

    static #Delivery = class SealDelivery {
        outgoing = [];
        #port;
        #epoch;
        #tick;
        #rows;
        constructor(port, epoch, tick, rows) {
            this.#port = port;
            this.#epoch = epoch;
            this.#tick = tick;
            this.#rows = rows;
        }
        add = (peer, send) => {
            if (peer === this.#port.#local) {
                // Same-tab Worker canonical handoff only, not a player-to-player relay.
                const EXACT = this.#rows.map((row, order) => ({ tick: this.#tick, ...row, order }));
                if (!EXACT.length || send(encodeRegionCommands(this.#epoch, EXACT))) {
                    send(encodeRegionCommandSeal(this.#epoch, this.#tick, this.#tick + 1, EXACT.length));
                }
                return true;
            }
            const { socket: SOCKET } = peer;
            const STREAM = this.#port.#sessions.get(SOCKET);
            if (STREAM?.epoch !== this.#epoch || this.#tick < STREAM.boundary) {
                return false;
            }
            if (STREAM.queued >= MAX_OUTGOING) {
                SOCKET.close(1012, 'Mesh transport backlog');
            } else {
                STREAM.queued++;
                this.outgoing.push({ socket: SOCKET, stream: STREAM, send });
            }
            return true;
        };
    };
    receive(peer, request, send) {
        if (request?.type !== this.#prefix + '-repair') {
            return false;
        }
        const STREAM = this.#sessions.get(peer.socket);
        const STORED = this.#journal.get(request.tick);
        if (
            !STREAM ||
            !Number.isSafeInteger(request.tick) ||
            request.epoch !== STREAM.epoch ||
            STORED?.epoch !== STREAM.epoch ||
            request.tick <= STREAM.lastRepair ||
            request.tick < STREAM.boundary
        ) {
            return true;
        }
        STREAM.lastRepair = request.tick;
        send({
            type: this.#prefix + '-exact',
            epoch: STREAM.epoch,
            tick: request.tick,
            payloads: STORED.rows.map(({ payload }) => [...payload]),
        });
        return true;
    }
    detach(socket) {
        this.#sessions.delete(socket);
        if (this.#local?.socket === socket) {
            this.#local = null;
        }
    }
    reset() {
        this.#generation++;
        this.#local = null;
        this.#sessions.clear();
        this.#journal.clear();
        this.#serial = Promise.resolve();
    }
}
export function createMeshHostCommandPort(options) {
    return new MeshHostCommandPort(options);
}
