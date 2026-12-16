// Data maps are numeric samples, not DOM images. Never premultiply or color-convert their channels.
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const MAX_PIXELS = 4096 * 4096;

function paeth(a, b, c) {
    const P = a + b - c;
    const A = Math.abs(P - a),
        B = Math.abs(P - b),
        C = Math.abs(P - c);
    return A <= B && A <= C ? a : B <= C ? b : c;
}

async function inflate(chunks, length) {
    const READER = new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
    const DATA = new Uint8Array(length);
    let offset = 0;
    try {
        while (true) {
            const { value: VALUE, done: DONE } = await READER.read();
            if (DONE) {
                break;
            }
            if (offset + VALUE.length > length) {
                await READER.cancel();
                throw new RangeError('PNG data exceeds its declared dimensions');
            }
            DATA.set(VALUE, offset);
            offset += VALUE.length;
        }
    } finally {
        READER.releaseLock();
    }
    if (offset !== length) {
        throw new RangeError('Incomplete PNG image data');
    }
    return DATA;
}

// A deliberately limited PNG data-map contract: 8-bit, non-interlaced grayscale/RGB/GA/RGBA.
// Ancillary color metadata is ignored because the bytes already represent authored linear values.
export async function decodeDataPng(buffer) {
    const BYTES = new Uint8Array(buffer);
    const VIEW = new DataView(buffer);
    if (!SIGNATURE.every((value, i) => BYTES[i] === value)) {
        throw new TypeError('Expected PNG data map');
    }
    const CHUNKS = [];
    let width = 0,
        height = 0,
        channels = 0,
        ended = false;
    for (let offset = 8; offset + 12 <= BYTES.length; ) {
        const LENGTH = VIEW.getUint32(offset);
        const START = offset + 8;
        const END = START + LENGTH;
        if (END + 4 > BYTES.length) {
            throw new RangeError('Truncated PNG chunk');
        }
        const TYPE = String.fromCharCode(...BYTES.subarray(offset + 4, START));
        if (TYPE === 'IHDR') {
            if (offset !== 8 || LENGTH !== 13) {
                throw new TypeError('Invalid PNG header');
            }
            width = VIEW.getUint32(START);
            height = VIEW.getUint32(START + 4);
            const COLOR = BYTES[START + 9];
            channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[COLOR];
            if (
                !width ||
                !height ||
                width * height > MAX_PIXELS ||
                BYTES[START + 8] !== 8 ||
                !channels ||
                BYTES[START + 10] !== 0 ||
                BYTES[START + 11] !== 0 ||
                BYTES[START + 12] !== 0
            ) {
                throw new TypeError('PNG data maps require non-interlaced 8-bit grayscale, RGB, GA or RGBA');
            }
        } else if (!channels) {
            throw new TypeError('Missing PNG header');
        } else if (TYPE === 'IDAT') {
            CHUNKS.push(BYTES.subarray(START, END));
        } else if (TYPE === 'IEND') {
            if (LENGTH !== 0 || END + 4 !== BYTES.length) {
                throw new TypeError('Invalid PNG end');
            }
            ended = true;
            break;
        } else if (TYPE === 'tRNS' || (TYPE !== 'PLTE' && /^[A-Z]/.test(TYPE))) {
            throw new TypeError('Unsupported PNG data-map chunk: ' + TYPE);
        }
        offset = END + 4;
    }
    if (!ended || !CHUNKS.length) {
        throw new TypeError('Incomplete PNG data map');
    }
    const STRIDE = width * channels;
    const FILTERED = await inflate(CHUNKS, height * (STRIDE + 1));
    const PIXELS = new Uint8Array(width * height * 4);
    const ROW = new Uint8Array(STRIDE);
    const PREVIOUS = new Uint8Array(STRIDE);
    for (let y = 0; y < height; y++) {
        const OFFSET = y * (STRIDE + 1);
        const FILTER = FILTERED[OFFSET];
        if (FILTER > 4) {
            throw new TypeError('Invalid PNG row filter');
        }
        for (let x = 0; x < STRIDE; x++) {
            const A = x >= channels ? ROW[x - channels] : 0;
            const B = PREVIOUS[x];
            const C = x >= channels ? PREVIOUS[x - channels] : 0;
            const PREDICTOR =
                FILTER === 0 ? 0 : FILTER === 1 ? A : FILTER === 2 ? B : FILTER === 3 ? (A + B) >> 1 : paeth(A, B, C);
            ROW[x] = FILTERED[OFFSET + 1 + x] + PREDICTOR;
        }
        for (let x = 0; x < width; x++) {
            const SRC = x * channels;
            const DST = (y * width + x) * 4;
            PIXELS[DST] = ROW[SRC];
            PIXELS[DST + 1] = channels < 3 ? ROW[SRC] : ROW[SRC + 1];
            PIXELS[DST + 2] = channels < 3 ? ROW[SRC] : ROW[SRC + 2];
            PIXELS[DST + 3] = channels === 2 || channels === 4 ? ROW[SRC + channels - 1] : 255;
        }
        PREVIOUS.set(ROW);
    }
    return { width, height, data: PIXELS };
}
