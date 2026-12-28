// Mesh transport only. The GameKit RegionInputHost owns acceptance and ordering.
const FORMAT = 1;
const HEADER_BYTES = 13;
const DIGEST_BYTES = 32;

const MAX_ROWS = 256;
const MAX_SEQUENCE_BYTES = 8;
export const MAX_MANIFEST_BYTES = HEADER_BYTES + MAX_ROWS * (1 + MAX_SEQUENCE_BYTES) + DIGEST_BYTES;
const UINT32_MAX = 0xffff_ffff;

class MeshCommandWire {
    static #uint(value, max) {
        if (!Number.isSafeInteger(value) || value < 0 || value > max) {
            throw new RangeError('Mesh command wire integer outside range');
        }
        return value;
    }

    static checkMeshPayloadBytes(payloadBytes) {
        if (!Number.isInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > 0xffff) {
            throw new RangeError('Mesh payloadBytes must fit a nonempty region command');
        }
    }

    static #assertPayload(payload, payloadBytes) {
        if (!(payload instanceof Uint8Array) || payload.length !== payloadBytes) {
            throw new TypeError('Mesh command payload length mismatch');
        }
    }

    static #varUintLength(value) {
        MeshCommandWire.#uint(value, Number.MAX_SAFE_INTEGER);
        let bytes = 1;
        while (value >= 128) {
            value = Math.floor(value / 128);
            bytes += 1;
        }
        return bytes;
    }

    static #writeSequence(bytes, start, sequence) {
        while (sequence >= 128) {
            bytes[start++] = (sequence % 128) + 128;
            sequence = Math.floor(sequence / 128);
        }
        bytes[start++] = sequence;
        return start;
    }

    static #readSequence(bytes, start) {
        let sequence = 0;
        let multiplier = 1;
        for (let at = start; at < Math.min(bytes.length, start + MAX_SEQUENCE_BYTES); at += 1) {
            const VALUE = bytes[at];
            sequence += (VALUE & 127) * multiplier;
            if (VALUE < 128) {
                MeshCommandWire.#uint(sequence, Number.MAX_SAFE_INTEGER);
                if (at + 1 - start !== MeshCommandWire.#varUintLength(sequence)) {
                    throw new Error('Non-canonical mesh sequence');
                }
                return { sequence, end: at + 1 };
            }
            multiplier *= 128;
        }
        throw new Error('Incomplete mesh sequence');
    }

    static #checkRefs(rows) {
        if (!Array.isArray(rows) || rows.length > MAX_ROWS) {
            throw new RangeError('Mesh seal rows');
        }
        const SEEN = new Set();
        for (const { playerIndex: PLAYER_INDEX, sequence: SEQUENCE } of rows) {
            MeshCommandWire.#uint(PLAYER_INDEX, 255);
            MeshCommandWire.#uint(SEQUENCE, Number.MAX_SAFE_INTEGER);
            const KEY = PLAYER_INDEX + ':' + SEQUENCE;
            if (SEEN.has(KEY)) {
                throw new Error('Duplicate mesh reference');
            }
            SEEN.add(KEY);
        }
    }

    static #envelope({ epoch, tick, rows }) {
        MeshCommandWire.#uint(epoch, UINT32_MAX);
        MeshCommandWire.#uint(tick, UINT32_MAX - 1);
        MeshCommandWire.#checkRefs(rows);
        const ROWS_BYTES = rows.reduce((size, { sequence }) => size + 1 + MeshCommandWire.#varUintLength(sequence), 0);
        const HEADER = new Uint8Array(HEADER_BYTES + ROWS_BYTES);
        const VIEW = new DataView(HEADER.buffer);
        VIEW.setUint8(0, FORMAT);
        VIEW.setUint32(1, epoch);
        VIEW.setUint32(5, tick);
        VIEW.setUint16(9, rows.length);
        VIEW.setUint16(11, ROWS_BYTES);
        let at = HEADER_BYTES;
        for (const { playerIndex: PLAYER_INDEX, sequence: SEQUENCE } of rows) {
            HEADER[at++] = PLAYER_INDEX;
            at = MeshCommandWire.#writeSequence(HEADER, at, SEQUENCE);
        }
        return HEADER;
    }

    static #readEnvelope(frame, epoch) {
        if (!(frame instanceof Uint8Array) || frame.length < HEADER_BYTES) {
            throw new Error('Truncated mesh manifest');
        }
        const VIEW = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
        if (VIEW.getUint8(0) !== FORMAT || VIEW.getUint32(1) !== epoch) {
            throw new Error('Mesh manifest version or epoch mismatch');
        }
        const TICK = MeshCommandWire.#uint(VIEW.getUint32(5), UINT32_MAX - 1);
        const COUNT = MeshCommandWire.#uint(VIEW.getUint16(9), MAX_ROWS);
        const END = HEADER_BYTES + VIEW.getUint16(11);
        if (frame.length !== END + (COUNT ? DIGEST_BYTES : 0)) {
            throw new Error('Incorrect mesh manifest size');
        }
        const HEADER = frame.subarray(0, END);
        let at = HEADER_BYTES;
        const ROWS = [];
        for (let i = 0; i < COUNT; i += 1) {
            if (at >= END) {
                throw new Error('Incomplete mesh slot');
            }
            const PLAYER_INDEX = HEADER[at++];
            const { sequence: SEQUENCE, end: NEXT } = MeshCommandWire.#readSequence(HEADER, at);
            ROWS.push({ playerIndex: PLAYER_INDEX, sequence: SEQUENCE });
            at = NEXT;
        }
        if (at !== END) {
            throw new Error('Trailing mesh references');
        }
        MeshCommandWire.#checkRefs(ROWS);
        return { tick: TICK, rows: ROWS, header: HEADER, digest: frame.subarray(END) };
    }

    static async #digestFor(header, payloads, payloadBytes) {
        if (payloads.length === 0) {
            return new Uint8Array();
        }
        const BYTES = new Uint8Array(header.length + payloads.length * payloadBytes);
        BYTES.set(header);
        payloads.forEach((payload, i) => {
            MeshCommandWire.#assertPayload(payload, payloadBytes);
            BYTES.set(payload, header.length + i * payloadBytes);
        });
        return new Uint8Array(await crypto.subtle.digest('SHA-256', BYTES));
    }

    static async encodeMeshCommandManifest({ epoch, tick, rows, payloadBytes }) {
        MeshCommandWire.checkMeshPayloadBytes(payloadBytes);
        const HEADER = MeshCommandWire.#envelope({ epoch, tick, rows });
        const DIGEST = await MeshCommandWire.#digestFor(
            HEADER,
            rows.map(({ payload }) => payload),
            payloadBytes,
        );
        const FRAME = new Uint8Array(HEADER.length + DIGEST.length);
        FRAME.set(HEADER);
        FRAME.set(DIGEST, HEADER.length);
        return FRAME;
    }

    static async reconstructMeshCommandManifest({ frame, epoch, getPayload, getExactPayloads, payloadBytes }) {
        MeshCommandWire.checkMeshPayloadBytes(payloadBytes);
        const { tick: TICK, rows: ROWS, header: HEADER, digest: DIGEST } = MeshCommandWire.#readEnvelope(frame, epoch);
        const VERIFY = async (payloads) => {
            if (!Array.isArray(payloads) || payloads.length !== ROWS.length || payloads.some((payload) => !payload)) {
                return false;
            }
            const ACTUAL = await MeshCommandWire.#digestFor(HEADER, payloads, payloadBytes);
            return ACTUAL.every((byte, i) => byte === DIGEST[i]);
        };
        let payloads = ROWS.map(({ playerIndex, sequence }) => getPayload(TICK, playerIndex, sequence));
        if (!(await VERIFY(payloads))) {
            payloads = await getExactPayloads(TICK);
            if (!(await VERIFY(payloads))) {
                throw new Error('Exact host manifest repair failed');
            }
        }
        return {
            tick: TICK,
            commands: ROWS.map((row, order) => ({
                tick: TICK,
                ...row,
                order,
                payload: payloads[order].slice(),
            })),
        };
    }
}

// Preserve the published ESM function bindings without duplicating wire logic.
const CHECK_MESH_PAYLOAD_BYTES = MeshCommandWire.checkMeshPayloadBytes;
export { CHECK_MESH_PAYLOAD_BYTES as checkMeshPayloadBytes };
const ENCODE_MESH_COMMAND_MANIFEST = MeshCommandWire.encodeMeshCommandManifest;
export { ENCODE_MESH_COMMAND_MANIFEST as encodeMeshCommandManifest };
const RECONSTRUCT_MESH_COMMAND_MANIFEST = MeshCommandWire.reconstructMeshCommandManifest;
export { RECONSTRUCT_MESH_COMMAND_MANIFEST as reconstructMeshCommandManifest };
