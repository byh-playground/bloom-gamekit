import { MAX_REPLAY_BYTES, encodeBytes, jsonBytes, reviveBytes } from './protocol.js';

class GameReplay {
    // The compressed input is not trusted. Stop reading as soon as output exceeds
    // the envelope's declared size, even when a large expansion would fit in memory.
    static async transform(bytes, stream, limit) {
        const READER = new Blob([bytes]).stream().pipeThrough(stream).getReader();
        const BUFFER = new Uint8Array(limit);
        let offset = 0;
        try {
            while (true) {
                const { value: VALUE, done: DONE } = await READER.read();
                if (DONE) {
                    return BUFFER.subarray(0, offset);
                }
                if (VALUE.length > limit - offset) {
                    await READER.cancel();
                    throw new RangeError('game replay size');
                }
                BUFFER.set(VALUE, offset);
                offset += VALUE.length;
            }
        } finally {
            READER.releaseLock();
        }
    }

    static encodeValue(key, value) {
        if (value instanceof Uint8Array) {
            if (value.byteLength > MAX_RAW_BYTES) {
                throw new RangeError('game replay bytes');
            }
            return encodeBytes(key, value);
        }
        if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) {
            return value;
        }
        if (Array.isArray(value)) {
            return value;
        }
        if (
            typeof value !== 'object' ||
            ArrayBuffer.isView(value) ||
            value instanceof ArrayBuffer ||
            (typeof value.$bytes === 'string' && Object.keys(value).length === 1)
        ) {
            throw new TypeError('game replay JSON');
        }
        return value;
    }

    static async encodeGameReplay(payload) {
        const RAW = new TextEncoder().encode(JSON.stringify(payload, GameReplay.encodeValue));
        if (RAW.length > MAX_RAW_BYTES) {
            throw new RangeError('game replay size');
        }
        const GZIP = await GameReplay.transform(RAW, new CompressionStream('gzip'), MAX_REPLAY_BYTES);
        const RECORD = { format: FORMAT, bytes: RAW.length, data: encodeBytes('', GZIP).$bytes };
        if (jsonBytes(RECORD) > MAX_REPLAY_BYTES) {
            throw new RangeError('game replay encoded size');
        }
        return Object.freeze(RECORD);
    }

    static decodeBytes(key, value) {
        const RESULT = reviveBytes(key, value);
        if (RESULT !== value && encodeBytes(key, RESULT).$bytes !== value.$bytes) {
            throw new TypeError('game replay base64');
        }
        return RESULT;
    }

    /** 기존 세션 기록은 원형을 유지한다. 압축 기록은 시간축을 생성하기 전에 한 번만 해제한다. */
    static async decodeGameReplay(record) {
        if (record?.format !== FORMAT) {
            return record;
        }
        const { bytes: BYTES, data: DATA } = record;
        if (
            !Number.isSafeInteger(BYTES) ||
            BYTES < 1 ||
            BYTES > MAX_RAW_BYTES ||
            typeof DATA !== 'string' ||
            !DATA.length ||
            DATA.length > MAX_REPLAY_BYTES ||
            Object.keys(record).length !== 3 ||
            jsonBytes(record) > MAX_REPLAY_BYTES
        ) {
            throw new RangeError('game replay envelope');
        }
        const RAW = await GameReplay.transform(
            GameReplay.decodeBytes('', { $bytes: DATA }),
            new DecompressionStream('gzip'),
            BYTES,
        );
        if (RAW.length !== BYTES) {
            throw new RangeError('game replay length');
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(RAW), GameReplay.decodeBytes);
    }
}
const ENCODE_GAME_REPLAY = GameReplay.encodeGameReplay;
const DECODE_GAME_REPLAY = GameReplay.decodeGameReplay;
export { ENCODE_GAME_REPLAY as encodeGameReplay, DECODE_GAME_REPLAY as decodeGameReplay };
const FORMAT = 'gamekit-replay-gzip-v1';
const MAX_RAW_BYTES = 8 * 1024 * 1024;
