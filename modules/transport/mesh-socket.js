const CHUNK_BYTES = 12 * 1024;
const HEADER_BYTES = 5;
const TEXT = 1;
const BINARY = 2;
const CLOSE = 3;
const MORE = 128;
const ENCODER = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: true });

/** WebSocket-like text, binary and close messages over ordered reliable RTC. */
export class RtcRelaySocket extends EventTarget {
    #channel;
    #maxBytes;
    #incoming = null;
    #closed = false;
    binaryType = 'arraybuffer';

    constructor(channel, snapshotBytes) {
        super();
        if (!channel.ordered || channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
            throw new TypeError('Relay requires an ordered, reliable data channel');
        }
        if (!Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1 || snapshotBytes > 0x7fff_ffff) {
            throw new RangeError('Invalid relay snapshot size');
        }
        this.#maxBytes = snapshotBytes * 2;
        this.#channel = channel;
        channel.binaryType = 'arraybuffer';
        channel.addEventListener('message', this.#receive);
        channel.addEventListener('close', this.#disconnect);
        channel.addEventListener('error', this.#disconnect);
    }

    get readyState() {
        if (this.#closed) {
            return 3;
        }
        return { connecting: 0, open: 1, closing: 2, closed: 3 }[this.#channel.readyState] ?? 3;
    }

    get bufferedAmount() {
        return this.#channel.bufferedAmount;
    }

    send(data) {
        if (typeof data === 'string') {
            this.#write(TEXT, ENCODER.encode(data));
        } else if (data instanceof Uint8Array) {
            this.#write(BINARY, data);
        } else if (data instanceof ArrayBuffer) {
            this.#write(BINARY, new Uint8Array(data));
        } else {
            throw new TypeError('Unsupported relay frame');
        }
    }

    #write(type, bytes) {
        const COUNT = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
        if (this.readyState !== 1) {
            throw new Error('Relay channel is not open');
        }
        if (this.bufferedAmount + bytes.length + COUNT * HEADER_BYTES > this.#maxBytes) {
            throw new Error('Relay channel backpressure');
        }
        for (let i = 0; i < COUNT; i++) {
            const PART = bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
            const FRAME = new Uint8Array(HEADER_BYTES + PART.length);
            FRAME[0] = type | (i + 1 < COUNT ? MORE : 0);
            new DataView(FRAME.buffer).setUint32(1, bytes.length);
            FRAME.set(PART, HEADER_BYTES);
            this.#channel.send(FRAME);
        }
    }

    #receive = ({ data }) => {
        try {
            const FRAME = new Uint8Array(data);
            if (FRAME.length < HEADER_BYTES || FRAME.length > CHUNK_BYTES + HEADER_BYTES) {
                throw new Error('Invalid relay frame length');
            }
            const TYPE = FRAME[0] & ~MORE;
            const MORE_PARTS = Boolean(FRAME[0] & MORE);
            const SIZE = new DataView(FRAME.buffer).getUint32(1);
            if ((TYPE !== TEXT && TYPE !== BINARY && TYPE !== CLOSE) || SIZE > this.#maxBytes) {
                throw new Error('Invalid relay frame header');
            }
            const PENDING = (this.#incoming ??= { type: TYPE, bytes: new Uint8Array(SIZE), used: 0 });
            const PART = FRAME.subarray(HEADER_BYTES);
            const END = PENDING.used + PART.length;
            if (
                PENDING.type !== TYPE ||
                PENDING.bytes.length !== SIZE ||
                END > SIZE ||
                MORE_PARTS !== END < SIZE ||
                (MORE_PARTS && PART.length !== CHUNK_BYTES)
            ) {
                throw new Error('Invalid relay continuation');
            }
            PENDING.bytes.set(PART, PENDING.used);
            PENDING.used = END;
            if (MORE_PARTS) {
                return;
            }
            this.#incoming = null;
            if (TYPE === CLOSE) {
                const { code: CODE, reason: REASON } = JSON.parse(DECODER.decode(PENDING.bytes));
                if (
                    !Number.isInteger(CODE) ||
                    CODE < 1000 ||
                    CODE > 4999 ||
                    typeof REASON !== 'string' ||
                    REASON.length > 120
                ) {
                    throw new Error('Invalid relay close frame');
                }
                this.#finish(CODE, REASON);
            } else {
                const MESSAGE = TYPE === TEXT ? DECODER.decode(PENDING.bytes) : PENDING.bytes.buffer;
                this.dispatchEvent(new MessageEvent('message', { data: MESSAGE }));
            }
        } catch {
            this.close(1008, 'Invalid relay frame');
        }
    };

    #disconnect = () => this.#finish(1006, '');

    close(code = 1000, reason = '') {
        if (this.#closed) {
            return;
        }
        try {
            this.#write(CLOSE, ENCODER.encode(JSON.stringify({ code, reason })));
        } catch {
            // A congested or disconnected edge cannot send its last frame.
        }
        this.#finish(code, reason);
    }

    #finish(code, reason) {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#incoming = null;
        this.#channel.removeEventListener('message', this.#receive);
        this.#channel.removeEventListener('close', this.#disconnect);
        this.#channel.removeEventListener('error', this.#disconnect);
        this.#channel.close();
        const EVENT = new Event('close');
        Object.assign(EVENT, { code, reason });
        // Avoid mutating seats during the current broadcast.
        queueMicrotask(() => this.dispatchEvent(EVENT));
    }
}
