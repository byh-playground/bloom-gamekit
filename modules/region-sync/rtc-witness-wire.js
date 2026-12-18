import { CHUNK_SIZE } from '../_rollback-shared/protocol.js';
import { createValueCodec } from '../deterministic/value-codec.js';

const MARKER = 0xf3;
const DIGEST_BYTES = 32;
const KINDS = ['hold', 'held', 'seal'];
const HEADER_BYTES = 6;
const MAX_RECORD_BYTES = CHUNK_SIZE - HEADER_BYTES - 1024;

function tick(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function validRef(roomId, epoch, fromTick, toTick) {
    return (
        typeof roomId === 'string' &&
        roomId.length > 0 &&
        roomId.length <= 128 &&
        tick(epoch) &&
        tick(fromTick) &&
        tick(toTick) &&
        toTick > fromTick
    );
}

export class RegionRtcWitnessWire {
    #codec;
    #maxBytes;

    constructor(maxBytes = MAX_RECORD_BYTES) {
        if (!tick(maxBytes) || maxBytes < 64 || maxBytes > MAX_RECORD_BYTES) {
            throw new RangeError('Invalid RTC witness frame capacity');
        }
        this.#maxBytes = maxBytes;
        this.#codec = createValueCodec({ maxBytes: maxBytes + 1024, maxEntries: 16, maxDepth: 3 });
    }

    encode({ kind, roomId, epoch, fromTick, toTick, digest, bytes }) {
        if (
            !validRef(roomId, epoch, fromTick, toTick) ||
            !(digest instanceof Uint8Array) ||
            digest.byteLength !== DIGEST_BYTES ||
            !KINDS.includes(kind) ||
            (kind !== 'held' &&
                (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > this.#maxBytes)) ||
            (kind === 'held' && bytes !== undefined)
        ) {
            throw new TypeError('Invalid RTC witness frame');
        }
        const BODY = this.#codec.encode(
            kind === 'held'
                ? [1, roomId, epoch, fromTick, toTick, digest]
                : [KINDS.indexOf(kind), roomId, epoch, fromTick, toTick, digest, bytes],
        );
        const FRAME = new Uint8Array(BODY.length + HEADER_BYTES);
        FRAME[0] = MARKER;
        FRAME[1] = 1;
        // Byte five stays zero so the existing WebRTC adapter uses the reliable control lane.
        FRAME.set(BODY, HEADER_BYTES);
        return FRAME;
    }

    decode(frame) {
        if (!(frame instanceof Uint8Array) || frame[0] !== MARKER) {
            return null;
        }
        if (frame.length > CHUNK_SIZE || frame.length > this.#maxBytes + 1024 + HEADER_BYTES) {
            throw new RangeError('RTC witness frame exceeds capacity');
        }
        if (frame[1] !== 1 || frame[5] !== 0) {
            throw new TypeError('Invalid RTC witness header');
        }
        const BODY = this.#codec.decode(frame.subarray(HEADER_BYTES));
        if (!Array.isArray(BODY)) {
            throw new TypeError('Invalid RTC witness envelope');
        }
        const [OP, ROOM_ID, EPOCH, FROM, TO, DIGEST, BYTES] = BODY;
        if (
            !validRef(ROOM_ID, EPOCH, FROM, TO) ||
            !(DIGEST instanceof Uint8Array) ||
            DIGEST.length !== DIGEST_BYTES ||
            !(
                ((OP === 0 || OP === 2) &&
                    BODY.length === 7 &&
                    BYTES instanceof Uint8Array &&
                    BYTES.length > 0 &&
                    BYTES.length <= this.#maxBytes) ||
                (OP === 1 && BODY.length === 6)
            )
        ) {
            throw new TypeError('Invalid RTC witness payload');
        }
        return {
            kind: KINDS[OP],
            roomId: ROOM_ID,
            epoch: EPOCH,
            fromTick: FROM,
            toTick: TO,
            digest: DIGEST,
            bytes: BYTES,
        };
    }
}
