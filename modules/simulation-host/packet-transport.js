import { WorkerPacketRoute } from './worker-packet-route.js';
const TYPE = 'gamekit-simulation-packet-v1';
const DEFAULT_LIMIT = 1024 * 1024;
const MESSAGE_LIMIT = 256;
const RETRY_MS = 8;
const MAX_STALL_MS = 2000;
const STATES = new Set(['connecting', 'open', 'interrupted', 'closed', 'failed']);
const STOPPED = new Set(['closed', 'failed']);

class PacketProtocol {
    static checkOptions(id, post, limit) {
        if (typeof id !== 'string' || !id.length || typeof post !== 'function') {
            throw new TypeError('Simulation packet transport requires link ID and post callback');
        }
        if (!Number.isSafeInteger(limit) || limit < 1) {
            throw new RangeError('Simulation packet transport requires a positive byte credit limit');
        }
    }

    static frame(id, kind, detail) {
        return { type: TYPE, id, kind, ...detail };
    }

    static owns(message, id) {
        return message?.type === TYPE && message.id === id;
    }

    static packetBytes(packet) {
        if (packet instanceof Uint8Array) {
            // postMessage clones the whole backing buffer, not just a subarray.
            return packet.byteLength === packet.buffer.byteLength ? packet : packet.slice();
        }
        if (packet instanceof ArrayBuffer) {
            return new Uint8Array(packet);
        }
        throw new TypeError('Simulation packet must be a Uint8Array or ArrayBuffer');
    }

    static subscribeTo(listeners, listener) {
        if (typeof listener !== 'function') {
            throw new TypeError('Simulation packet listener');
        }
        listeners.add(listener);
        return () => listeners.delete(listener);
    }
}

/** Worker-side rollback transport. Only byte/lifecycle messages cross this boundary. */
class SimulationPacketTransport {
    #route;
    #id;
    #post;
    #maxInFlightBytes;
    #packets = new Set();
    #status = new Set();
    #pending = new Map();
    #state = 'connecting';
    #next = 0;
    #pendingBytes = 0;
    #disposed = false;

    constructor({ id, post, channel, maxInFlightBytes = DEFAULT_LIMIT } = {}) {
        PacketProtocol.checkOptions(id, post, maxInFlightBytes);
        this.#id = id;
        this.#post = (message) => post(message);
        this.#maxInFlightBytes = maxInFlightBytes;
        if (channel) {
            this.#route = new WorkerPacketRoute(
                channel,
                (bytes) => {
                    if (this.#state === 'open' && !this.#disposed) {
                        for (const LISTENER of this.#packets) {
                            LISTENER(bytes.slice());
                        }
                    }
                },
                maxInFlightBytes,
                () => this.#pendingBytes,
            );
        }
    }

    get direct() {
        return this.#route?.active ?? false;
    }
    get state() {
        return this.#state;
    }
    get bufferedAmount() {
        return this.#pendingBytes + (this.#route?.bufferedAmount ?? 0);
    }
    #changeState(nextState) {
        if (this.#state === nextState) {
            return;
        }
        this.#state = nextState;
        if (STOPPED.has(this.#state)) {
            this.#pending.clear();
            this.#pendingBytes = 0;
        }
        for (const LISTENER of [...this.#status]) {
            LISTENER(this.#state);
        }
    }

    send = (packet) => {
        if (this.#disposed || this.#state !== 'open') {
            return false;
        }
        const BYTES = PacketProtocol.packetBytes(packet);
        if (
            !BYTES.length ||
            this.#pending.size >= MESSAGE_LIMIT ||
            this.bufferedAmount + BYTES.length > this.#maxInFlightBytes
        ) {
            return false;
        }
        if (this.#route?.send(BYTES)) {
            return true;
        }
        if (this.bufferedAmount + BYTES.length > this.#maxInFlightBytes) {
            return false;
        }
        const SEQ = ++this.#next;
        this.#pending.set(SEQ, BYTES.length);
        this.#pendingBytes += BYTES.length;
        try {
            if (this.#post(PacketProtocol.frame(this.#id, 'send', { seq: SEQ, bytes: BYTES })) !== false) {
                return true;
            }
        } catch (error) {
            this.#pending.delete(SEQ);
            this.#pendingBytes -= BYTES.length;
            throw error;
        }
        this.#pending.delete(SEQ);
        this.#pendingBytes -= BYTES.length;
        return false;
    };
    subscribe = (listener) => {
        return this.#disposed ? () => {} : PacketProtocol.subscribeTo(this.#packets, listener);
    };
    subscribeStatus = (listener) => {
        return this.#disposed ? () => {} : PacketProtocol.subscribeTo(this.#status, listener);
    };
    receive = (message) => {
        if (!PacketProtocol.owns(message, this.#id)) {
            return false;
        }
        if (message.kind === 'packet') {
            try {
                if (!this.#disposed && !STOPPED.has(this.#state)) {
                    this.#route?.peerReady();
                    let first = true;
                    for (const LISTENER of [...this.#packets]) {
                        LISTENER(first ? message.bytes : message.bytes.slice());
                        first = false;
                    }
                }
            } finally {
                // Return ingress credit even when a queued packet crosses a link
                // shutdown or there is no longer a consumer for that packet.
                this.#post(PacketProtocol.frame(this.#id, 'received', { seq: message.seq }));
            }
            return true;
        }
        if (this.#disposed) {
            return true;
        }
        if (message.kind === 'state') {
            if (!STATES.has(message.state)) {
                throw new TypeError('Unknown simulation packet state');
            }
            this.#changeState(message.state);
        } else if (message.kind === 'sent') {
            const EXPECTED = this.#pending.get(message.seq);
            if (EXPECTED === undefined) {
                return true;
            }
            this.#pendingBytes -= EXPECTED;
            this.#pending.delete(message.seq);
        }
        return true;
    };
    close = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#route?.close();
        try {
            this.#post(PacketProtocol.frame(this.#id, 'release'));
        } finally {
            this.#changeState('closed');
            this.#packets.clear();
            this.#status.clear();
        }
    };
}

/** Relay the actual browser-owned carrier without making the Window a simulation authority. */
class SimulationPacketBridge {
    #id;
    #post;
    #transport;
    #onError;
    #maxInFlightBytes;
    #queue = [];
    #ingress = new Map();
    #inboundSeq = 0;
    #inboundBytes = 0;
    #pendingBytes = 0;
    #retry = null;
    #waitingSince = null;
    #state;
    #closed = false;
    #unsubPackets;
    #unsubStatus;
    constructor({ id, transport, post, maxInFlightBytes = DEFAULT_LIMIT, onError = () => {} } = {}) {
        PacketProtocol.checkOptions(id, post, maxInFlightBytes);
        if (!transport || typeof transport.send !== 'function' || typeof transport.subscribe !== 'function') {
            throw new TypeError('Simulation packet transport requires a carrier');
        }
        this.#id = id;
        this.#post = (message) => post(message);
        this.#transport = transport;
        this.#onError = onError;
        this.#maxInFlightBytes = maxInFlightBytes;
        this.#state = transport.state ?? 'open';
        this.#attach();
    }
    #attach() {
        if (this.#post(PacketProtocol.frame(this.#id, 'state', { state: this.#state })) === false) {
            this.#finish('closed');
        } else if (STOPPED.has(this.#state)) {
            this.#closed = true;
        } else {
            this.#unsubPackets = this.#transport.subscribe((packet) => {
                if (this.#closed) {
                    return;
                }
                const BYTES = PacketProtocol.packetBytes(packet);
                if (
                    !BYTES.length ||
                    this.#ingress.size >= MESSAGE_LIMIT ||
                    this.#inboundBytes + BYTES.length > this.#maxInFlightBytes
                ) {
                    this.#finish('failed', new RangeError('Simulation packet receive credit exhausted'));
                    return;
                }
                const SEQ = ++this.#inboundSeq;
                this.#ingress.set(SEQ, BYTES.byteLength);
                this.#inboundBytes += BYTES.byteLength;
                if (this.#post(PacketProtocol.frame(this.#id, 'packet', { seq: SEQ, bytes: BYTES })) === false) {
                    this.#finish('closed');
                }
            });
            this.#unsubStatus = this.#transport.subscribeStatus?.((next) => {
                if (this.#closed || next === this.#state) {
                    return;
                }
                if (STOPPED.has(next)) {
                    this.#finish(next);
                    return;
                }
                this.#state = next;
                if (this.#post(PacketProtocol.frame(this.#id, 'state', { state: this.#state })) === false) {
                    this.#finish('closed');
                } else if (this.#state === 'open') {
                    this.#drain();
                }
            });
        }
    }
    #finish(finalState, error) {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        clearTimeout(this.#retry);
        this.#queue.length = 0;
        this.#pendingBytes = 0;
        this.#ingress.clear();
        this.#inboundBytes = 0;
        const UNSUB_PACKETS = this.#unsubPackets;
        const UNSUB_STATUS = this.#unsubStatus;
        UNSUB_PACKETS?.();
        UNSUB_STATUS?.();
        this.#post(PacketProtocol.frame(this.#id, 'state', { state: finalState }));
        if (error) {
            const ON_ERROR = this.#onError;
            ON_ERROR(error);
        }
    }

    #retrySend() {
        if (this.#retry === null) {
            this.#retry = setTimeout(() => {
                this.#retry = null;
                this.#drain();
            }, RETRY_MS);
        }
    }

    #drain() {
        while (!this.#closed && this.#queue.length) {
            const NEXT = this.#queue[0];
            if (this.#state === 'open') {
                let sent;
                try {
                    sent = this.#transport.send(NEXT.bytes);
                } catch (error) {
                    this.#finish('failed', error);
                    return;
                }
                if (sent !== false) {
                    this.#queue.shift();
                    this.#pendingBytes -= NEXT.bytes.byteLength;
                    this.#waitingSince = null;
                    if (this.#post(PacketProtocol.frame(this.#id, 'sent', { seq: NEXT.seq })) === false) {
                        this.#finish('closed');
                    }
                    continue;
                }
            }
            const NOW = performance.now();
            this.#waitingSince ??= NOW;
            if (NOW - this.#waitingSince >= MAX_STALL_MS) {
                this.#finish('failed', new Error('Simulation packet carrier did not accept queued bytes'));
                return;
            }
            this.#retrySend();
            return;
        }
        clearTimeout(this.#retry);
        this.#retry = null;
    }

    receive = (message) => {
        if (!PacketProtocol.owns(message, this.#id)) {
            return false;
        }
        if (!this.#closed && message.kind === 'received') {
            const EXPECTED = this.#ingress.get(message.seq);
            if (EXPECTED !== undefined) {
                this.#inboundBytes -= EXPECTED;
                this.#ingress.delete(message.seq);
            }
        } else if (!this.#closed && message.kind === 'send') {
            const BYTES = PacketProtocol.packetBytes(message.bytes);
            if (
                !BYTES.length ||
                this.#queue.length >= MESSAGE_LIMIT ||
                this.#pendingBytes + BYTES.length > this.#maxInFlightBytes
            ) {
                this.#finish('failed', new RangeError('Simulation packet exceeded its link credit'));
                return true;
            }
            this.#queue.push({ seq: message.seq, bytes: BYTES });
            this.#pendingBytes += BYTES.length;
            this.#drain();
        } else if (!this.#closed && message.kind === 'release') {
            // Endpoint releases this bridge, not the browser's shared room.
            this.#finish('closed');
        }
        return true;
    };
    close = () => {
        this.#finish('closed');
    };
}
// Preserve the frozen, enumerable public contract and detached callbacks.
export function createSimulationPacketTransport(options = {}) {
    const LINK = new SimulationPacketTransport(options);
    return Object.freeze({
        get direct() {
            return LINK.direct;
        },
        get state() {
            return LINK.state;
        },
        get bufferedAmount() {
            return LINK.bufferedAmount;
        },
        send: LINK.send,
        subscribe: LINK.subscribe,
        subscribeStatus: LINK.subscribeStatus,
        receive: LINK.receive,
        close: LINK.close,
    });
}
export function bindSimulationPacketTransport(options = {}) {
    const BRIDGE = new SimulationPacketBridge(options);
    return Object.freeze({ receive: BRIDGE.receive, close: BRIDGE.close });
}
