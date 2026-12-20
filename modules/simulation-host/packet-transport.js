const TYPE = 'gamekit-simulation-packet-v1';
const DEFAULT_LIMIT = 1024 * 1024;
const MESSAGE_LIMIT = 256;
const RETRY_MS = 8;
const MAX_STALL_MS = 2000;
const STATES = new Set(['connecting', 'open', 'interrupted', 'closed', 'failed']);
const STOPPED = new Set(['closed', 'failed']);

function checkOptions(id, post, limit) {
    if (typeof id !== 'string' || !id.length || typeof post !== 'function') {
        throw new TypeError('Simulation packet transport requires link ID and post callback');
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new RangeError('Simulation packet transport requires a positive byte credit limit');
    }
}

function frame(id, kind, detail) {
    return { type: TYPE, id, kind, ...detail };
}

function owns(message, id) {
    return message?.type === TYPE && message.id === id;
}

function packetBytes(packet) {
    if (packet instanceof Uint8Array) {
        // postMessage clones the whole backing buffer, not just a subarray.
        return packet.byteLength === packet.buffer.byteLength ? packet : packet.slice();
    }
    if (packet instanceof ArrayBuffer) {
        return new Uint8Array(packet);
    }
    throw new TypeError('Simulation packet must be a Uint8Array or ArrayBuffer');
}

function subscribeTo(listeners, listener) {
    if (typeof listener !== 'function') {
        throw new TypeError('Simulation packet listener');
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Create the worker-side rollback Transport. Only byte/lifecycle messages cross this boundary. */
export function createSimulationPacketTransport({
    id,
    post,
    maxInFlightBytes = DEFAULT_LIMIT,
} = {}) {
    checkOptions(id, post, maxInFlightBytes);
    const PACKETS = new Set();
    const STATUS = new Set();
    const PENDING = new Map();
    let state = 'connecting';
    let next = 0;
    let pendingBytes = 0;
    let disposed = false;

    function changeState(nextState) {
        if (state === nextState) {
            return;
        }
        state = nextState;
        if (STOPPED.has(state)) {
            PENDING.clear();
            pendingBytes = 0;
        }
        for (const LISTENER of [...STATUS]) {
            LISTENER(state);
        }
    }

    return Object.freeze({
        get state() {
            return state;
        },
        get bufferedAmount() {
            return pendingBytes;
        },
        send(packet) {
            if (disposed || state !== 'open') {
                return false;
            }
            const BYTES = packetBytes(packet);
            if (
                !BYTES.length ||
                PENDING.size >= MESSAGE_LIMIT ||
                pendingBytes + BYTES.length > maxInFlightBytes
            ) {
                return false;
            }
            const SEQ = ++next;
            PENDING.set(SEQ, BYTES.length);
            pendingBytes += BYTES.length;
            try {
                if (post(frame(id, 'send', { seq: SEQ, bytes: BYTES })) !== false) {
                    return true;
                }
            } catch (error) {
                PENDING.delete(SEQ);
                pendingBytes -= BYTES.length;
                throw error;
            }
            PENDING.delete(SEQ);
            pendingBytes -= BYTES.length;
            return false;
        },
        subscribe(listener) {
            return disposed ? () => {} : subscribeTo(PACKETS, listener);
        },
        subscribeStatus(listener) {
            return disposed ? () => {} : subscribeTo(STATUS, listener);
        },
        receive(message) {
            if (!owns(message, id)) {
                return false;
            }
            if (message.kind === 'packet') {
                try {
                    if (!disposed && !STOPPED.has(state)) {
                        let first = true;
                        for (const LISTENER of [...PACKETS]) {
                            LISTENER(first ? message.bytes : message.bytes.slice());
                            first = false;
                        }
                    }
                } finally {
                    // Return ingress credit even when a queued packet crosses a link
                    // shutdown or there is no longer a consumer for that packet.
                    post(frame(id, 'received', { seq: message.seq }));
                }
                return true;
            }
            if (disposed) {
                return true;
            }
            if (message.kind === 'state') {
                if (!STATES.has(message.state)) {
                    throw new TypeError('Unknown simulation packet state');
                }
                changeState(message.state);
            } else if (message.kind === 'sent') {
                const EXPECTED = PENDING.get(message.seq);
                if (EXPECTED === undefined) {
                    return true;
                }
                pendingBytes -= EXPECTED;
                PENDING.delete(message.seq);
            }
            return true;
        },
        close() {
            if (disposed) {
                return;
            }
            disposed = true;
            try {
                post(frame(id, 'release'));
            } finally {
                changeState('closed');
                PACKETS.clear();
                STATUS.clear();
            }
        },
    });
}

/** Relay the actual browser-owned carrier without making the Window a simulation authority. */
export function bindSimulationPacketTransport({
    id,
    transport,
    post,
    maxInFlightBytes = DEFAULT_LIMIT,
    onError = () => {},
} = {}) {
    checkOptions(id, post, maxInFlightBytes);
    if (
        !transport ||
        typeof transport.send !== 'function' ||
        typeof transport.subscribe !== 'function'
    ) {
        throw new TypeError('Simulation packet transport requires a carrier');
    }
    const QUEUE = [];
    const INGRESS = new Map();
    let inboundSeq = 0;
    let inboundBytes = 0;
    let pendingBytes = 0;
    let retry = null;
    let waitingSince = null;
    let state = transport.state ?? 'open';
    let closed = false;
    let unsubPackets;
    let unsubStatus;

    function finish(finalState, error) {
        if (closed) {
            return;
        }
        closed = true;
        clearTimeout(retry);
        QUEUE.length = 0;
        pendingBytes = 0;
        INGRESS.clear();
        inboundBytes = 0;
        unsubPackets?.();
        unsubStatus?.();
        post(frame(id, 'state', { state: finalState }));
        if (error) {
            onError(error);
        }
    }

    function retrySend() {
        if (retry === null) {
            retry = setTimeout(() => {
                retry = null;
                drain();
            }, RETRY_MS);
        }
    }

    function drain() {
        while (!closed && QUEUE.length) {
            const NEXT = QUEUE[0];
            if (state === 'open') {
                let sent;
                try {
                    sent = transport.send(NEXT.bytes);
                } catch (error) {
                    finish('failed', error);
                    return;
                }
                if (sent !== false) {
                    QUEUE.shift();
                    pendingBytes -= NEXT.bytes.byteLength;
                    waitingSince = null;
                    if (post(frame(id, 'sent', { seq: NEXT.seq })) === false) {
                        finish('closed');
                    }
                    continue;
                }
            }
            const NOW = performance.now();
            waitingSince ??= NOW;
            if (NOW - waitingSince >= MAX_STALL_MS) {
                finish(
                    'failed',
                    new Error('Simulation packet carrier did not accept queued bytes'),
                );
                return;
            }
            retrySend();
            return;
        }
        clearTimeout(retry);
        retry = null;
    }

    if (post(frame(id, 'state', { state })) === false) {
        finish('closed');
    } else if (STOPPED.has(state)) {
        closed = true;
    } else {
        unsubPackets = transport.subscribe((packet) => {
            if (closed) {
                return;
            }
            const BYTES = packetBytes(packet);
            if (
                !BYTES.length ||
                INGRESS.size >= MESSAGE_LIMIT ||
                inboundBytes + BYTES.length > maxInFlightBytes
            ) {
                finish('failed', new RangeError('Simulation packet receive credit exhausted'));
                return;
            }
            const SEQ = ++inboundSeq;
            INGRESS.set(SEQ, BYTES.byteLength);
            inboundBytes += BYTES.byteLength;
            if (post(frame(id, 'packet', { seq: SEQ, bytes: BYTES })) === false) {
                finish('closed');
            }
        });
        unsubStatus = transport.subscribeStatus?.((next) => {
            if (closed || next === state) {
                return;
            }
            if (STOPPED.has(next)) {
                finish(next);
                return;
            }
            state = next;
            if (post(frame(id, 'state', { state })) === false) {
                finish('closed');
            } else if (state === 'open') {
                drain();
            }
        });
    }

    return Object.freeze({
        receive(message) {
            if (!owns(message, id)) {
                return false;
            }
            if (!closed && message.kind === 'received') {
                const EXPECTED = INGRESS.get(message.seq);
                if (EXPECTED !== undefined) {
                    inboundBytes -= EXPECTED;
                    INGRESS.delete(message.seq);
                }
            } else if (!closed && message.kind === 'send') {
                const BYTES = packetBytes(message.bytes);
                if (
                    !BYTES.length ||
                    QUEUE.length >= MESSAGE_LIMIT ||
                    pendingBytes + BYTES.length > maxInFlightBytes
                ) {
                    finish('failed', new RangeError('Simulation packet exceeded its link credit'));
                    return true;
                }
                QUEUE.push({ seq: message.seq, bytes: BYTES });
                pendingBytes += BYTES.length;
                drain();
            } else if (!closed && message.kind === 'release') {
                // Endpoint releases this bridge, not the browser's shared room.
                finish('closed');
            }
            return true;
        },
        close() {
            finish('closed');
        },
    });
}
