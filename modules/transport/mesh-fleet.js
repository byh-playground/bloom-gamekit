import { RtcRelaySocket } from './mesh-socket.js';
import { createWebRTCPeer } from './webrtc.js';

class MeshFleet {
    /** Encode a speculative command. The peer's seat is authenticated separately by the connection. */
    static encodeMeshDirect({ tick, sequence, payload }, { payloadBytes, validPayload }) {
        if (
            !Number.isSafeInteger(tick) ||
            tick < 0 ||
            tick > 0xffff_ffff ||
            !Number.isSafeInteger(sequence) ||
            sequence < 0 ||
            !(payload instanceof Uint8Array) ||
            payload.length !== payloadBytes ||
            !validPayload(payload)
        ) {
            return null;
        }
        const OUTPUT = new Uint8Array(HEADER_BYTES + payloadBytes);
        const VIEW = new DataView(OUTPUT.buffer);
        VIEW.setUint8(0, MESH_DIRECT_TAG);
        VIEW.setUint32(1, tick);
        VIEW.setFloat64(5, sequence);
        OUTPUT.set(payload, HEADER_BYTES);
        return OUTPUT;
    }

    /** Reject malformed or unrelated frames before passing bytes to the game. */
    static readMeshDirect(frame, { payloadBytes, validPayload }) {
        if (
            !(frame instanceof Uint8Array) ||
            frame.length !== HEADER_BYTES + payloadBytes ||
            frame[0] !== MESH_DIRECT_TAG
        ) {
            return null;
        }
        const VIEW = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        const SEQUENCE = VIEW.getFloat64(5);
        const PAYLOAD = frame.slice(HEADER_BYTES);
        if (!Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0 || !validPayload(PAYLOAD)) {
            return null;
        }
        return { sequence: SEQUENCE, tick: VIEW.getUint32(1), payload: PAYLOAD };
    }

    /** Open one authorized edge. Use ordered relay frames on the reliable control channel. */
    static async openMeshRtcPeer({
        id,
        epoch,
        remoteId,
        initiator,
        send,
        subscribe,
        signal,
        rtcConfig,
        signalType,
        snapshotBytes,
    }) {
        const PEER = await createWebRTCPeer({
            initiator,
            remoteId,
            rtcConfig,
            signal,
            signaler: {
                id,
                async send(to, message) {
                    if (!(await send({ type: signalType, epoch, to, message }))) {
                        throw new Error('Mesh signaling route unavailable');
                    }
                },
                subscribe(onSignal) {
                    return subscribe((packet) => {
                        if (
                            packet?.type === signalType &&
                            packet.epoch === epoch &&
                            packet.from === remoteId &&
                            packet.to === id
                        ) {
                            onSignal(packet);
                        }
                    });
                },
            },
        });
        const CHANNEL = PEER.transport.controlChannel;
        try {
            const SOCKET = new RtcRelaySocket(CHANNEL, snapshotBytes);
            CHANNEL.addEventListener('close', PEER.close, { once: true });
            return {
                socket: SOCKET,
                channel: CHANNEL,
                close: PEER.close,
                async readPayloadBytes() {
                    const STATS = await PEER.peerConnection.getStats();
                    for (const ROW of STATS.values()) {
                        if (ROW.type === 'data-channel' && ROW.label === 'control') {
                            return ROW.bytesSent ?? 0;
                        }
                    }
                    return 0;
                },
            };
        } catch (error) {
            PEER.close();
            throw error;
        }
    }
}
const ENCODE_MESH_DIRECT = MeshFleet.encodeMeshDirect;
const READ_MESH_DIRECT = MeshFleet.readMeshDirect;
const OPEN_MESH_RTC_PEER = MeshFleet.openMeshRtcPeer;
export {
    ENCODE_MESH_DIRECT as encodeMeshDirect,
    READ_MESH_DIRECT as readMeshDirect,
    OPEN_MESH_RTC_PEER as openMeshRtcPeer,
};
const MESH_DIRECT_TAG = 250;
const HEADER_BYTES = 13;

/** Own guest-to-guest edges only. The host uses its existing authority links. */
export class MeshPeerFleet {
    #send;
    #hostSend;
    #receiveDirect;
    #local;
    #edges = new Map();
    #signaling = new Set();
    #host;
    #peerOptions;
    #codec;

    constructor({ send, hostSend, receiveDirect, rtcConfig, signalType, snapshotBytes, payloadBytes, validPayload }) {
        if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 1 || typeof validPayload !== 'function') {
            throw new TypeError('Invalid mesh payload contract');
        }
        if (
            !signalType ||
            !Number.isSafeInteger(snapshotBytes) ||
            snapshotBytes < 1 ||
            [send, hostSend, receiveDirect].some((fn) => typeof fn !== 'function')
        ) {
            throw new TypeError('Invalid mesh peer options');
        }
        this.#send = send;
        this.#hostSend = hostSend;
        this.#receiveDirect = receiveDirect;
        this.#peerOptions = { rtcConfig, signalType, snapshotBytes };
        this.#codec = { payloadBytes, validPayload };
    }

    #connect(local, other) {
        const CONTROLLER = new AbortController();
        const EDGE = { binding: other, controller: CONTROLLER };
        this.#edges.set(other.controlSeat, EDGE);
        void MeshFleet.openMeshRtcPeer({
            ...this.#peerOptions,
            id: local.controlSeat,
            remoteId: other.controlSeat,
            epoch: local.epoch,
            initiator: local.playerIndex < other.playerIndex,
            signal: CONTROLLER.signal,
            send: (packet) =>
                this.#send({
                    ...packet,
                    roomId: local.roomId,
                    fromConnection: local.connection,
                    toConnection: other.connection,
                }),
            subscribe: (callback) => {
                const LISTENER = (packet) => {
                    if (
                        packet.roomId === local.roomId &&
                        packet.fromConnection === other.connection &&
                        packet.toConnection === local.connection
                    ) {
                        callback(packet);
                    }
                };
                this.#signaling.add(LISTENER);
                return () => this.#signaling.delete(LISTENER);
            },
        }).then(
            ({ socket, close }) => {
                if (CONTROLLER.signal.aborted || this.#edges.get(other.controlSeat) !== EDGE) {
                    close();
                    return;
                }
                const RECEIVE = ({ data }) => {
                    if (this.#edges.get(other.controlSeat) !== EDGE || typeof data === 'string') {
                        return;
                    }
                    const INPUT = MeshFleet.readMeshDirect(new Uint8Array(data), this.#codec);
                    if (INPUT) {
                        this.#receiveDirect(EDGE.binding, INPUT);
                    }
                };
                EDGE.socket = socket;
                EDGE.close = () => {
                    socket.removeEventListener('message', RECEIVE);
                    close();
                };
                socket.addEventListener('message', RECEIVE);
            },
            () => {
                // A missing direct edge does not stall confirmation. Recipients repair from the authority.
            },
        );
    }

    roster({ roomId, epoch, seats, you, host }) {
        if (!roomId || !Array.isArray(seats) || !Number.isSafeInteger(epoch)) {
            return null;
        }
        const ACTIVE = new Map(
            seats.map((seat) => [seat.controlSeat, { ...seat, epoch, roomId, playerIndex: seat.index }]),
        );
        const NEXT = ACTIVE.get(you) ?? null;
        if (
            this.#local &&
            (this.#local.roomId !== roomId ||
                this.#local.epoch !== epoch ||
                this.#local.controlSeat !== you ||
                this.#host !== host ||
                !NEXT ||
                NEXT.connection !== this.#local.connection)
        ) {
            this.close();
        }
        this.#local = NEXT;
        this.#host = host;
        for (const [ID, ENTRY] of this.#edges) {
            const CURRENT = ACTIVE.get(ID);
            if (CURRENT && ENTRY.binding.connection === CURRENT.connection) {
                ENTRY.binding = CURRENT;
                continue;
            }
            ENTRY.controller.abort();
            ENTRY.close?.();
            this.#edges.delete(ID);
        }
        if (NEXT && you !== host) {
            for (const [ID, SLOT] of ACTIVE) {
                if (ID !== you && ID !== host && !this.#edges.has(ID)) {
                    this.#connect(NEXT, SLOT);
                }
            }
        }
        return { local: NEXT, owner: ACTIVE.get(host) };
    }

    signal(packet) {
        for (const LISTENER of this.#signaling) {
            LISTENER(packet);
        }
    }

    publish(input) {
        if (!this.#local) {
            return false;
        }
        const FRAME = MeshFleet.encodeMeshDirect(input, this.#codec);
        if (!FRAME) {
            return false;
        }
        this.#receiveDirect(this.#local, input);
        if (this.#local.controlSeat === this.#host) {
            this.#hostSend(FRAME);
        } else {
            for (const { socket: SOCKET } of this.#edges.values()) {
                if (SOCKET?.readyState === 1) {
                    try {
                        SOCKET.send(FRAME);
                    } catch {
                        // A congested edge can recover its missing input from the authority.
                    }
                }
            }
        }
        return true;
    }

    close() {
        this.#local = null;
        this.#host = null;
        for (const { controller: CONTROLLER, close: CLOSE } of this.#edges.values()) {
            CONTROLLER.abort();
            CLOSE?.();
        }
        this.#edges.clear();
        this.#signaling.clear();
    }
}
