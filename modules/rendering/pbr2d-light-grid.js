class Pbr2dLightGrid {
    // All lighting is in world XY; gl_FragCoord uses bottom-left screen pixels.
    // Conservative sphere-to-clip rectangles deliberately ignore Z: a light touching the view is never culled by height.
    static prepareLightProjection(projection, out) {
        const W = Math.fround(projection[8]);
        if (Math.fround(projection[2]) !== 0 || Math.fround(projection[5]) !== 0 || W <= 0) {
            return false;
        }
        out[0] = Math.fround(projection[0]) / W;
        out[1] = Math.fround(projection[1]) / W;
        out[2] = Math.fround(projection[3]) / W;
        out[3] = Math.fround(projection[4]) / W;
        out[4] = Math.fround(projection[6]) / W;
        out[5] = Math.fround(projection[7]) / W;
        out[6] = Math.hypot(out[0], out[2]);
        out[7] = Math.hypot(out[1], out[3]);
        return true;
    }

    static projectedPointBounds(clip, position, radius, out, offset = 0) {
        const X = Math.fround(position[offset]),
            Y = Math.fround(position[offset + 1]),
            AX = clip[0] * X,
            BX = clip[2] * Y,
            AY = clip[1] * X,
            BY = clip[3] * Y,
            RX = Math.fround(radius) * clip[6],
            RY = Math.fround(radius) * clip[7],
            CX = AX + BX + clip[4],
            CY = AY + BY + clip[5];
        // Conservative Float32 projection margin, including cancellation of large translations.
        const PAD_X = 0.00001 * (Math.abs(AX) + Math.abs(BX) + Math.abs(clip[4]) + RX + 1),
            PAD_Y = 0.00001 * (Math.abs(AY) + Math.abs(BY) + Math.abs(clip[5]) + RY + 1);
        out[0] = CX - RX - PAD_X;
        out[1] = CY - RY - PAD_Y;
        out[2] = CX + RX + PAD_X;
        out[3] = CY + RY + PAD_Y;
    }

    static offscreenLight(bounds) {
        return bounds[2] < -1 || bounds[0] > 1 || bounds[3] < -1 || bounds[1] > 1;
    }
}
const PREPARE_LIGHT_PROJECTION = Pbr2dLightGrid.prepareLightProjection;
const PROJECTED_POINT_BOUNDS = Pbr2dLightGrid.projectedPointBounds;
const OFFSCREEN_LIGHT = Pbr2dLightGrid.offscreenLight;
export {
    PREPARE_LIGHT_PROJECTION as prepareLightProjection,
    PROJECTED_POINT_BOUNDS as projectedPointBounds,
    OFFSCREEN_LIGHT as offscreenLight,
};

/** Fixed-capacity 32-light tile masks. One RGBA32F texel per tile; two exact uint16 halves in R/G. */
export class Pbr2DLightGrid {
    constructor(device, { width, height, tileSize = 32 } = {}) {
        if (
            !Number.isSafeInteger(width) ||
            !Number.isSafeInteger(height) ||
            width < 1 ||
            height < 1 ||
            ![16, 32, 64, 128].includes(tileSize)
        ) {
            throw new RangeError('Tiled lights require a valid target size and tileSize 16/32/64/128');
        }
        const COLUMNS = Math.ceil(width / tileSize),
            ROWS = Math.ceil(height / tileSize),
            TILES = COLUMNS * ROWS;
        if (COLUMNS > device.maxTextureSize || ROWS > device.maxTextureSize || TILES * 16 > device.maxBufferBytes) {
            throw new RangeError('Tiled light grid exceeds device capacity');
        }
        this.device = device;
        this.width = width;
        this.height = height;
        this.tileSize = tileSize;
        this.columns = COLUMNS;
        this.masks = new Uint32Array(TILES);
        this.data = new Float32Array(TILES * 4);
        this.bounds = new Float64Array(4);
        this.texture = device.createDataTexture(COLUMNS, ROWS);
        this.tileCount = 0;
        this.averageLights = 0;
        this.uploadBytes = 0;
        this.dirty = false;
    }

    /**
     * PERF: O(tiles + light/tile memberships), no allocation. A changed full grid costs 16B/tile.
     * 1920x1080 with 32px tiles: 60x34 = 2040 texels, 32640B GPU + retained CPU plane,
     * 40800B CPU staging (mask+float plane). Identical masks require no updateDataTexture.
     */
    prepare(clip, width, height, positions, colors, count) {
        if (
            !Number.isSafeInteger(width) ||
            !Number.isSafeInteger(height) ||
            width < 1 ||
            height < 1 ||
            width > this.width ||
            height > this.height
        ) {
            throw new RangeError('Tiled lights target exceeds prepared dimensions');
        }
        const COLS = Math.ceil(width / this.tileSize),
            ROWS = Math.ceil(height / this.tileSize),
            MASKS = this.masks,
            DATA = this.data;
        MASKS.fill(0);
        let directional = 0,
            directionalCount = 0;
        for (let i = 0; i < count; i++) {
            if ((colors[i * 4 + 3] & 1) !== 0) {
                directional |= 1 << i;
                directionalCount++;
            }
        }
        if (directionalCount) {
            for (let y = 0; y < ROWS; y++) {
                const START = y * this.columns;
                MASKS.fill(directional, START, START + COLS);
            }
        }
        let memberships = directionalCount * COLS * ROWS;
        for (let i = 0; i < count; i++) {
            const OFFSET = i * 4;
            if ((colors[OFFSET + 3] & 1) !== 0) {
                continue;
            }
            Pbr2dLightGrid.projectedPointBounds(clip, positions, positions[OFFSET + 3], this.bounds, OFFSET);
            if (Pbr2dLightGrid.offscreenLight(this.bounds)) {
                continue;
            }
            const LEFT = Math.max(0, Math.floor(((this.bounds[0] + 1) * 0.5 * width) / this.tileSize)),
                RIGHT = Math.min(COLS - 1, Math.floor(((this.bounds[2] + 1) * 0.5 * width) / this.tileSize)),
                BOTTOM = Math.max(0, Math.floor(((this.bounds[1] + 1) * 0.5 * height) / this.tileSize)),
                TOP = Math.min(ROWS - 1, Math.floor(((this.bounds[3] + 1) * 0.5 * height) / this.tileSize)),
                BIT = 1 << i;
            if (LEFT > RIGHT || BOTTOM > TOP) {
                continue;
            }
            memberships += (RIGHT - LEFT + 1) * (TOP - BOTTOM + 1);
            for (let y = BOTTOM; y <= TOP; y++) {
                const START = y * this.columns;
                for (let x = LEFT; x <= RIGHT; x++) {
                    MASKS[START + x] |= BIT;
                }
            }
        }
        let changed = false;
        for (let i = 0; i < MASKS.length; i++) {
            const LOW = MASKS[i] & 65535,
                HIGH = MASKS[i] >>> 16,
                OFFSET = i * 4;
            if (DATA[OFFSET] !== LOW || DATA[OFFSET + 1] !== HIGH) {
                DATA[OFFSET] = LOW;
                DATA[OFFSET + 1] = HIGH;
                changed = true;
            }
        }
        this.uploadBytes = 0;
        this.dirty ||= changed;
        if (this.dirty) {
            this.device.updateDataTexture(this.texture, DATA);
            this.dirty = false;
            this.uploadBytes = DATA.byteLength;
        }
        this.tileCount = COLS * ROWS;
        this.averageLights = memberships / this.tileCount;
    }

    dispose() {
        this.device.deleteTexture(this.texture);
    }
}
