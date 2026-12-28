class WorkerWebsocket {
    /** Create one Worker-owned WebSocket, optionally mirroring selected binary frame kinds. */
    static createWorkerWebSocket(url, { mirrorKinds = [], slots = 32, slotBytes = 4096 } = {}) {
        if (
            !Array.isArray(mirrorKinds) ||
            !mirrorKinds.every((kind) => Number.isInteger(kind) && kind >= 0 && kind <= 255)
        ) {
            throw new TypeError('mirrorKinds must be a list of bytes');
        }
        if (
            !Number.isSafeInteger(slots) ||
            slots < 1 ||
            slots > 1024 ||
            !Number.isSafeInteger(slotBytes) ||
            slotBytes < 1 ||
            slots * slotBytes > MAX_SHARED_BYTES
        ) {
            throw new RangeError('Invalid WebSocket mirror capacity');
        }
        if (
            typeof Worker !== 'function' ||
            typeof URL.createObjectURL !== 'function' ||
            (mirrorKinds.length && (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer !== 'function'))
        ) {
            return null;
        }
        const ADDRESS = new URL(url, globalThis.location?.href);
        if (ADDRESS.protocol === 'http:') {
            ADDRESS.protocol = 'ws:';
        } else if (ADDRESS.protocol === 'https:') {
            ADDRESS.protocol = 'wss:';
        }
        if (!['ws:', 'wss:'].includes(ADDRESS.protocol) || ADDRESS.hash) {
            throw new DOMException('Invalid WebSocket URL', 'SyntaxError');
        }
        let workerUrl;
        let worker;
        try {
            const RING = mirrorKinds.length
                ? {
                      meta: new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * (2 + slots * 2))),
                      arrivals: new Float64Array(new SharedArrayBuffer(Float64Array.BYTES_PER_ELEMENT * slots)),
                      payloads: new Uint8Array(new SharedArrayBuffer(slots * slotBytes)),
                      count: slots,
                      slotBytes,
                  }
                : null;
            workerUrl = URL.createObjectURL(new Blob([`(${runWorker.toString()})();`], { type: 'text/javascript' }));
            worker = new Worker(workerUrl);
            return new WorkerWebSocket(worker, ADDRESS.href, RING, mirrorKinds);
        } catch {
            worker?.terminate();
            // Let the caller create a native socket if isolation or policy blocks setup.
            return null;
        } finally {
            if (workerUrl !== undefined) {
                URL.revokeObjectURL(workerUrl);
            }
        }
    }
}
const CREATE_WORKER_WEB_SOCKET = WorkerWebsocket.createWorkerWebSocket;
export { CREATE_WORKER_WEB_SOCKET as createWorkerWebSocket };
const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;
const SEQUENCE_LIMIT = 0x7fffffff;
const MAX_SHARED_BYTES = 8 * 1024 * 1024;

// Keep this entry point self-contained. Its source becomes a classic Blob Worker.
function runWorker() {
    let socket;
    let sequence = 0;
    let drainTimer = null;
    function observeDrain() {
        drainTimer = null;
        if (socket.readyState !== 1) {
            return;
        }
        const BUFFERED_AMOUNT = socket.bufferedAmount;
        self.postMessage({ kind: 'buffered', bufferedAmount: BUFFERED_AMOUNT });
        if (BUFFERED_AMOUNT > 0) {
            drainTimer = setTimeout(observeDrain, 16);
        }
    }
    function connect(message) {
        const SHARED = message.shared;
        const META = SHARED && new Int32Array(SHARED.meta);
        const ARRIVALS = SHARED && new Float64Array(SHARED.arrivals);
        const PAYLOADS = SHARED && new Uint8Array(SHARED.payloads);
        const MIRROR = new Uint8Array(256);
        for (const KIND of message.mirrorKinds) {
            MIRROR[KIND] = 1;
        }
        try {
            socket = new WebSocket(message.url);
        } catch {
            self.postMessage({ kind: 'error' });
            self.postMessage({ kind: 'close', code: 1006, reason: '', wasClean: false });
            return;
        }
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => self.postMessage({ kind: 'open' });
        socket.onerror = () => self.postMessage({ kind: 'error' });
        socket.onclose = ({ code, reason, wasClean }) => {
            clearTimeout(drainTimer);
            self.postMessage({ kind: 'close', code, reason, wasClean });
        };
        socket.onmessage = ({ data, origin }) => {
            const ARRIVAL = performance.timeOrigin + performance.now();
            const ORDER = ++sequence;
            const BINARY = data instanceof ArrayBuffer;
            if (SHARED && ORDER <= 0x7fffffff) {
                if (BINARY && data.byteLength <= SHARED.slotBytes && ORDER - Atomics.load(META, 1) <= SHARED.count) {
                    const BYTES = new Uint8Array(data);
                    if (MIRROR[BYTES[0]]) {
                        const SLOT = (ORDER - 1) % SHARED.count;
                        PAYLOADS.set(BYTES, SLOT * SHARED.slotBytes);
                        ARRIVALS[SLOT] = ARRIVAL;
                        META[3 + SLOT * 2] = BYTES.length;
                        // Publish the slot only after its payload and metadata have been written.
                        Atomics.store(META, 2 + SLOT * 2, ORDER);
                    }
                }
                // The horizon includes unmirrored barriers and frames that overflowed the ring.
                Atomics.store(META, 0, ORDER);
            }
            self.postMessage(
                { kind: 'message', data, origin, workerArrivalEpochMs: ARRIVAL, order: ORDER },
                BINARY ? [data] : [],
            );
        };
    }
    self.onmessage = ({ data: message }) => {
        if (message.kind === 'connect') {
            connect(message);
        } else if (message.kind === 'send') {
            if (socket?.readyState === 1) {
                socket.send(message.data);
            }
            const BUFFERED_AMOUNT = socket?.bufferedAmount ?? 0;
            self.postMessage({ kind: 'sent', bytes: message.bytes, bufferedAmount: BUFFERED_AMOUNT });
            if (BUFFERED_AMOUNT > 0 && drainTimer === null) {
                drainTimer = setTimeout(observeDrain, 16);
            }
        } else if (message.kind === 'close') {
            socket?.close(message.code, message.reason);
        }
    };
}

class WorkerWebSocket extends EventTarget {
    #worker;
    #url;
    #state = CONNECTING;
    #binaryType = 'blob';
    #pending = 0;
    #workerBuffered = 0;
    #ring;
    #delivered = 0;
    #polled = 0;
    #dispatching = false;
    #polling = false;
    #encoder = new TextEncoder();

    constructor(worker, url, ring, mirrorKinds) {
        super();
        this.#worker = worker;
        this.#url = url;
        this.#ring = ring;
        worker.onmessage = ({ data }) => this.#receive(data);
        worker.onerror = () => {
            this.dispatchEvent(new Event('error'));
            this.#finish({ code: 1006, reason: '', wasClean: false });
        };
        worker.postMessage({
            kind: 'connect',
            url,
            mirrorKinds,
            shared: ring && {
                meta: ring.meta.buffer,
                arrivals: ring.arrivals.buffer,
                payloads: ring.payloads.buffer,
                count: ring.count,
                slotBytes: ring.slotBytes,
            },
        });
    }

    get url() {
        return this.#url;
    }
    get readyState() {
        return this.#state;
    }
    get binaryType() {
        return this.#binaryType;
    }
    set binaryType(value) {
        if (value === 'blob' || value === 'arraybuffer') {
            this.#binaryType = value;
        }
    }
    get bufferedAmount() {
        return this.#pending + this.#workerBuffered;
    }

    #releaseReadCursor() {
        if (this.#ring) {
            Atomics.store(this.#ring.meta, 1, Math.min(SEQUENCE_LIMIT, Math.max(this.#delivered, this.#polled)));
        }
    }

    #finish(message) {
        if (this.#state === CLOSED) {
            return;
        }
        this.#state = CLOSED;
        this.#worker.terminate();
        this.#worker = this.#ring = null;
        this.#pending = this.#workerBuffered = 0;
        this.dispatchEvent(new CloseEvent('close', message));
    }

    #receive(message) {
        switch (message.kind) {
            case 'open':
                if (this.#state === CONNECTING) {
                    this.#state = OPEN;
                    this.dispatchEvent(new Event('open'));
                }
                break;
            case 'message': {
                if (this.#state !== OPEN) {
                    break;
                }
                const DATA =
                    this.#binaryType === 'blob' && message.data instanceof ArrayBuffer
                        ? new Blob([message.data])
                        : message.data;
                const EVENT = new MessageEvent('message', { data: DATA, origin: message.origin });
                Object.defineProperties(EVENT, {
                    workerArrivalEpochMs: { value: message.workerArrivalEpochMs },
                    workerSequence: { value: message.order },
                });
                // Early peek never replaces this normal event. Its consumer owns canonical delivery.
                this.#dispatching = true;
                try {
                    this.dispatchEvent(EVENT);
                } finally {
                    this.#dispatching = false;
                    this.#delivered = message.order;
                    this.#releaseReadCursor();
                }
                break;
            }
            case 'close':
                this.#finish(message);
                break;
            case 'error':
                this.dispatchEvent(new Event('error'));
                break;
            case 'sent':
                this.#pending -= message.bytes;
                this.#workerBuffered = message.bufferedAmount;
                break;
            case 'buffered':
                this.#workerBuffered = message.bufferedAmount;
                break;
        }
    }

    /** Synchronously read contiguous mirrors without suppressing their normal message events. */
    pollEarlyFrames(accept) {
        const RING = this.#ring;
        if (!RING || this.#state !== OPEN || this.#dispatching || this.#polling) {
            return 0;
        }
        const LIMIT = Atomics.load(RING.meta, 0);
        let next = Math.max(this.#delivered, this.#polled) + 1;
        let count = 0;
        this.#polling = true;
        try {
            for (; next <= LIMIT && this.#state === OPEN; next++) {
                const SLOT = (next - 1) % RING.count;
                if (Atomics.load(RING.meta, 2 + SLOT * 2) !== next) {
                    break;
                }
                const START = SLOT * RING.slotBytes;
                const BYTES = RING.payloads.slice(START, START + RING.meta[3 + SLOT * 2]);
                const ARRIVAL = RING.arrivals[SLOT];
                if (accept(BYTES.buffer, ARRIVAL, next) === false) {
                    break;
                }
                this.#polled = next;
                this.#releaseReadCursor();
                count++;
            }
        } finally {
            this.#polling = false;
        }
        return count;
    }

    send(data) {
        if (this.#state === CONNECTING) {
            throw new DOMException('WebSocket is connecting', 'InvalidStateError');
        }
        if (this.#state !== OPEN) {
            return;
        }
        if (
            ArrayBuffer.isView(data) &&
            typeof SharedArrayBuffer === 'function' &&
            data.buffer instanceof SharedArrayBuffer
        ) {
            data = Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        }
        let bytes;
        if (typeof data === 'string') {
            bytes = this.#encoder.encode(data).length;
        } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
            bytes = data.byteLength;
        } else if (data instanceof Blob) {
            bytes = data.size;
        } else {
            throw new TypeError('Invalid WebSocket payload');
        }
        this.#worker.postMessage({ kind: 'send', data, bytes });
        this.#pending += bytes;
    }

    close(code, reason) {
        if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) {
            throw new DOMException('Invalid WebSocket close code', 'InvalidAccessError');
        }
        if (reason !== undefined && this.#encoder.encode(String(reason)).length > 123) {
            throw new DOMException('WebSocket close reason is too long', 'SyntaxError');
        }
        if (this.#state >= CLOSING) {
            return;
        }
        this.#state = CLOSING;
        this.#worker.postMessage({ kind: 'close', code, reason });
    }
}
