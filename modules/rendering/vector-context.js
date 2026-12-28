import { VectorRenderer } from './vector-renderer.js';
import { clampAlpha, noteFrameRecovery } from './alpha-contract.js';
import { MeshRenderer } from './mesh-renderer.js';

class VectorContextRules {
    static composeTransform(a, b) {
        return [
            a[0] * b[0] + a[2] * b[1],
            a[1] * b[0] + a[3] * b[1],
            a[0] * b[2] + a[2] * b[3],
            a[1] * b[2] + a[3] * b[3],
            a[0] * b[4] + a[2] * b[5] + a[4],
            a[1] * b[4] + a[3] * b[5] + a[5],
        ];
    }

    static transformedPoint(matrix, x, y) {
        return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
    }

    static isFullArc(start, end, ccw) {
        let sweep = end - start;
        if (!ccw) {
            if (sweep >= TAU) {
                return true;
            }
            while (sweep < 0) {
                sweep += TAU;
            }
        } else {
            if (sweep <= -TAU) {
                return true;
            }
            while (sweep > 0) {
                sweep -= TAU;
            }
        }
        return Math.abs(sweep) >= TAU;
    }

    static clamp(value, min = 0, max = 1) {
        return Math.max(min, Math.min(max, value));
    }

    static finite(value, name) {
        if (!Number.isFinite(value)) {
            throw new TypeError(`${name} must be finite`);
        }
    }

    static cacheColor(key, rgbaValue) {
        if (typeof key === 'string') {
            if (COLOR_CACHE.size >= 512) {
                COLOR_CACHE.clear();
            }
            COLOR_CACHE.set(key, rgbaValue);
        }
        return rgbaValue.slice();
    }

    /** Throws as normalizeColor does for an invalid paint; a cached CSS colour string is accepted without a copy. */
    static validateColor(value) {
        if (typeof value !== 'string' || !COLOR_CACHE.has(value)) {
            VectorContextRules.normalizeColor(value);
        }
    }

    static normalizeColor(value) {
        if (typeof value === 'string') {
            const HIT = COLOR_CACHE.get(value);
            if (HIT) {
                return HIT.slice();
            }
        }
        if (Array.isArray(value) || ArrayBuffer.isView(value)) {
            if (value.length !== 4) {
                throw new TypeError('RGBA paint must have four channels');
            }
            const OUT = Array.from(value);
            // Array paint is linear radiance: RGB may exceed 1 to cross the bloom
            // threshold in an HDR target. Alpha is an opacity ratio: a finite
            // overshoot from animation math clamps to [0,1] (counted, warned once
            // per entrance in dev), while NaN/Infinity still throw. CSS string
            // colours below keep CSS semantics and clamp to [0,1].
            if (OUT.slice(0, 3).some((v) => !Number.isFinite(v) || v < 0)) {
                throw new RangeError(
                    'RGBA paint requires finite RGB >= 0 (linear radiance, may exceed 1) and a finite alpha',
                );
            }
            OUT[3] = clampAlpha(OUT[3], 'normalizeColor');
            return OUT;
        }
        let text = String(value ?? 'black')
            .trim()
            .toLowerCase();
        text = NAMED[text] ?? text;
        if (text === 'currentcolor' && typeof getComputedStyle === 'function') {
            text = getComputedStyle(document.documentElement).color;
        }
        if (text[0] === '#') {
            let hex = text.slice(1);
            if (!/^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) {
                throw new TypeError(`Invalid CSS color: ${value}`);
            }
            if (hex.length < 5) {
                hex = [...hex].map((c) => c + c).join('');
            }
            return VectorContextRules.cacheColor(value, [
                parseInt(hex.slice(0, 2), 16) / 255,
                parseInt(hex.slice(2, 4), 16) / 255,
                parseInt(hex.slice(4, 6), 16) / 255,
                hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
            ]);
        }
        const RGB = text.match(/^rgba?\((.*)\)$/);
        if (RGB) {
            const FIELDS = RGB[1]
                .trim()
                .replace(/\s*\/\s*/, ' ')
                .split(/[\s,]+/)
                .filter(Boolean);
            if (FIELDS.length < 3 || FIELDS.length > 4) {
                throw new TypeError(`Invalid CSS color: ${value}`);
            }
            const CHANNEL = (s) =>
                VectorContextRules.clamp(s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s) / 255);
            const ALPHA =
                FIELDS[3] === undefined
                    ? 1
                    : VectorContextRules.clamp(
                          FIELDS[3].endsWith('%') ? parseFloat(FIELDS[3]) / 100 : parseFloat(FIELDS[3]),
                      );
            const OUT = [...FIELDS.slice(0, 3).map(CHANNEL), ALPHA];
            if (OUT.some(Number.isNaN)) {
                throw new TypeError(`Invalid CSS color: ${value}`);
            }
            return VectorContextRules.cacheColor(value, OUT);
        }
        const HSL = text.match(/^hsla?\((.*)\)$/);
        if (HSL) {
            const FIELDS = HSL[1]
                .trim()
                .replace(/\s*\/\s*/, ' ')
                .split(/[\s,]+/)
                .filter(Boolean);
            if (FIELDS.length < 3 || FIELDS.length > 4) {
                throw new TypeError(`Invalid CSS color: ${value}`);
            }
            const H = (((parseFloat(FIELDS[0]) % 360) + 360) % 360) / 360,
                S = VectorContextRules.clamp(parseFloat(FIELDS[1]) / 100),
                L = VectorContextRules.clamp(parseFloat(FIELDS[2]) / 100),
                A =
                    FIELDS[3] === undefined
                        ? 1
                        : VectorContextRules.clamp(
                              FIELDS[3].endsWith('%') ? parseFloat(FIELDS[3]) / 100 : parseFloat(FIELDS[3]),
                          );
            const F = (n) => {
                const K = (n + H * 12) % 12;
                return L - S * Math.min(L, 1 - L) * Math.max(-1, Math.min(K - 3, 9 - K, 1));
            };
            return VectorContextRules.cacheColor(value, [F(0), F(8), F(4), A]);
        }
        if (typeof document !== 'undefined' && document.createElement && document.body) {
            const PROBE = document.createElement('span');
            PROBE.style.color = '';
            PROBE.style.color = text;
            if (PROBE.style.color) {
                document.body.append(PROBE);
                const RESOLVED = getComputedStyle(PROBE).color;
                PROBE.remove();
                if (RESOLVED !== text) {
                    return VectorContextRules.normalizeColor(RESOLVED);
                }
            }
        }
        throw new TypeError(`Unsupported CSS color: ${value}`);
    }

    static transformed(matrix, x, y) {
        return {
            x: matrix[0] * x + matrix[2] * y + matrix[4],
            y: matrix[1] * x + matrix[3] * y + matrix[5],
        };
    }

    static invert(matrix) {
        const D = matrix[0] * matrix[3] - matrix[1] * matrix[2];
        if (Math.abs(D) < 1e-15) {
            return null;
        }
        return [
            matrix[3] / D,
            -matrix[1] / D,
            -matrix[2] / D,
            matrix[0] / D,
            (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / D,
            (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / D,
        ];
    }

    // Two gradients with the same kind and stops share one ramp texture, so a gradient built again every frame is not
    // rasterized and uploaded again.
    static rampKey(gradient) {
        return (
            (gradient instanceof LinearGradient ? 'L' : 'R') +
            gradient.stops.map((stop) => `${stop.offset}:${stop.color.join(',')}`).join(';')
        );
    }

    /** Canvas-style product `outer · inner` of two six-value affine matrices. */
    static composeAffine(outer, inner) {
        return VectorContextRules.composeAffineInto(outer, inner, new Array(6));
    }

    /** Writes `outer · inner` into `out` (six values) and returns it; `out` may not alias either input. */
    static composeAffineInto(outer, inner, out) {
        const A = inner[0],
            B = inner[1],
            C = inner[2],
            D = inner[3],
            E = inner[4],
            F = inner[5];
        out[0] = outer[0] * A + outer[2] * B;
        out[1] = outer[1] * A + outer[3] * B;
        out[2] = outer[0] * C + outer[2] * D;
        out[3] = outer[1] * C + outer[3] * D;
        out[4] = outer[0] * E + outer[2] * F + outer[4];
        out[5] = outer[1] * E + outer[3] * F + outer[5];
        return out;
    }

    /** Throws `message` unless `values` has `length` finite numbers. */
    static finiteValues(values, length, message) {
        if (values.length !== length) {
            throw new TypeError(message);
        }
        for (let i = 0; i < length; i++) {
            if (!Number.isFinite(values[i])) {
                throw new TypeError(message);
            }
        }
    }

    static unitDirections(sides, rotation) {
        const KEY = `${sides}|${rotation}`;
        let unit = PRIMITIVE_DIRECTIONS.get(KEY);
        if (!unit) {
            unit = Array.from(
                {
                    length: sides,
                },
                (_, i) => [Math.cos(rotation + (i / sides) * TAU), Math.sin(rotation + (i / sides) * TAU)],
            );
            PRIMITIVE_DIRECTIONS.set(KEY, unit);
        }
        return unit;
    }
}
const NORMALIZE_COLOR = VectorContextRules.normalizeColor;
export { NORMALIZE_COLOR as normalizeColor };
const TAU = Math.PI * 2;
const MAX_LINEAR_GRADIENT_STOPS = 32;
const LINEAR_GRADIENT_SIZE = 1024;
const MAX_GRADIENT_TEXTURES = 64;
const SILHOUETTE_OFFSETS = Object.freeze(
    Array.from(
        {
            length: 8,
        },
        (_, i) => Object.freeze([Math.cos((i * TAU) / 8), Math.sin((i * TAU) / 8)]),
    ),
);
const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);
const WHITE = Object.freeze([1, 1, 1, 1]);
const EMPTY_OPTIONS = Object.freeze({});
// The empty primitive path is never changed (only a 'line' path gains its end point), so one frozen record serves all.
const EMPTY_PRIMITIVE = Object.freeze({ type: 'empty' });

const NAMED = Object.freeze({
    black: '#000000',
    white: '#ffffff',
    red: '#ff0000',
    green: '#008000',
    blue: '#0000ff',
    yellow: '#ffff00',
    orange: '#ffa500',
    purple: '#800080',
    pink: '#ffc0cb',
    gray: '#808080',
    grey: '#808080',
    silver: '#c0c0c0',
    maroon: '#800000',
    olive: '#808000',
    lime: '#00ff00',
    aqua: '#00ffff',
    cyan: '#00ffff',
    teal: '#008080',
    navy: '#000080',
    fuchsia: '#ff00ff',
    magenta: '#ff00ff',
    rebeccapurple: '#663399',
    transparent: '#00000000',
});

// CSS color strings parse the same every time, and games repeat a small palette every frame.
// currentcolor and browser-resolved names depend on the document, so only pure parses are cached.
const COLOR_CACHE = new Map();

class RadialGradient {
    constructor(matrix, x0, y0, r0, x1, y1, r1) {
        for (const [N, V] of Object.entries({
            x0,
            y0,
            r0,
            x1,
            y1,
            r1,
        })) {
            VectorContextRules.finite(V, N);
        }
        if (r0 < 0 || r1 < 0) {
            throw new RangeError('Gradient radii must be non-negative');
        }
        this.matrix = matrix.slice();
        this.x0 = x0;
        this.y0 = y0;
        this.r0 = r0;
        this.x1 = x1;
        this.y1 = y1;
        this.r1 = r1;
        this.stops = [];
        this.pixels = null;
        this.revision = 0;
    }
    addColorStop(offset, value) {
        if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
            throw new RangeError('Invalid gradient stop');
        }
        this.stops.push({
            offset,
            color: VectorContextRules.normalizeColor(value),
        });
        this.stops.sort((a, b) => a.offset - b.offset);
        this.pixels = null;
        this.revision++;
    }
    raster() {
        if (this.pixels) {
            return this.pixels;
        }
        const DATA = new Uint8Array(256 * 4),
            STOPS = this.stops.length
                ? this.stops
                : [
                      {
                          offset: 0,
                          color: [0, 0, 0, 0],
                      },
                  ];
        for (let i = 0; i < 256; i++) {
            const T = i / 255;
            let lo = STOPS[0];
            let hi = STOPS.at(-1);
            for (let j = 1; j < STOPS.length; j++) {
                if (T < STOPS[j].offset) {
                    lo = STOPS[j - 1];
                    hi = STOPS[j];
                    break;
                }
            }
            const Q = VectorContextRules.clamp((T - lo.offset) / (hi.offset - lo.offset || 1)),
                ALPHA = lo.color[3] + (hi.color[3] - lo.color[3]) * Q;
            for (let k = 0; k < 3; k++) {
                DATA[i * 4 + k] = Math.min(
                    255,
                    Math.round((lo.color[k] + (hi.color[k] - lo.color[k]) * Q) * ALPHA * 255),
                );
            }
            DATA[i * 4 + 3] = Math.round(ALPHA * 255);
        }
        this.pixels = DATA;
        return DATA;
    }
}
class LinearGradient {
    constructor(matrix, x0, y0, x1, y1) {
        for (const [NAME, VALUE] of Object.entries({
            x0,
            y0,
            x1,
            y1,
        })) {
            VectorContextRules.finite(VALUE, NAME);
        }
        this.matrix = matrix.slice();
        this.x0 = x0;
        this.y0 = y0;
        this.x1 = x1;
        this.y1 = y1;
        this.stops = [];
        this.pixels = null;
        this.revision = 0;
    }
    addColorStop(offset, value) {
        if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
            throw new RangeError('Invalid gradient stop');
        }
        if (this.stops.length >= MAX_LINEAR_GRADIENT_STOPS) {
            throw new RangeError(`Linear gradients support at most ${MAX_LINEAR_GRADIENT_STOPS} color stops`);
        }
        const STOP = {
            offset,
            color: VectorContextRules.normalizeColor(value),
            order: this.stops.length,
        };
        this.stops.push(STOP);
        this.stops.sort((a, b) => a.offset - b.offset || a.order - b.order);
        this.pixels = null;
        this.revision++;
    }
    raster() {
        if (this.pixels) {
            return this.pixels;
        }
        const DATA = new Uint8Array(LINEAR_GRADIENT_SIZE * 4),
            STOPS = this.stops;
        for (let i = 0; i < LINEAR_GRADIENT_SIZE; i++) {
            const T = i / (LINEAR_GRADIENT_SIZE - 1);
            let lo;
            let hi;
            let q;
            if (!STOPS.length) {
                lo = hi = {
                    color: [0, 0, 0, 0],
                };
                q = 0;
            } else if (STOPS.length === 1 || T < STOPS[0].offset) {
                lo = hi = STOPS[0];
                q = 0;
            } else {
                let next = 0;
                while (next < STOPS.length && T >= STOPS[next].offset) {
                    next++;
                }
                if (next === STOPS.length) {
                    lo = hi = STOPS.at(-1);
                    q = 0;
                } else {
                    lo = STOPS[next - 1];
                    hi = STOPS[next];
                    q = (T - lo.offset) / (hi.offset - lo.offset);
                }
            }
            const ALPHA = lo.color[3] + (hi.color[3] - lo.color[3]) * q,
                AT = i * 4;
            for (let k = 0; k < 3; k++) {
                DATA[AT + k] = Math.min(255, Math.round((lo.color[k] + (hi.color[k] - lo.color[k]) * q) * ALPHA * 255));
            }
            DATA[AT + 3] = Math.round(ALPHA * 255);
        }
        this.pixels = DATA;
        return DATA;
    }
}

/** Canvas-style paint/path context over a caller-owned WebGLDevice and shared VectorRenderer. */
export class VectorContext {
    constructor(
        device,
        {
            glyphAtlas = null,
            initialVertices = 4096,
            maxVertices = 262144,
            onError = null,
            safeAlphaRunBatching = true,
            mesh = {},
        } = {},
    ) {
        if (!device?.beginFrame || !device?.endFrame || !device?.createVertexBuffer) {
            throw new TypeError('WebGLDevice is required');
        }
        if (mesh === null || typeof mesh !== 'object') {
            throw new TypeError('mesh must be an option object');
        }
        this.device = device;
        this.canvas = device.canvas;
        this.vector = new VectorRenderer(device, {
            initialVertices,
            maxVertices,
            glyphAtlas,
        });
        this.glyphAtlas = glyphAtlas ?? this.vector.glyphAtlas;
        // Limits for the retained-mesh renderer, which is created with the first mesh or actor that needs it.
        this.meshOptions = mesh;
        // Add-on modules (vector actors) register cleanup here; it runs before the renderers are disposed.
        this.disposers = [];
        this.onError = typeof onError === 'function' ? onError : null;
        if (typeof safeAlphaRunBatching !== 'boolean') {
            throw new TypeError('safeAlphaRunBatching must be a boolean');
        }
        this.safeAlphaRunBatching = safeAlphaRunBatching;
        this.meshRenderer = null;
        this.primitivePath = EMPTY_PRIMITIVE;
        this.active = false;
        this.state = 'ready';
        this.frame = 0;
        this.pathCount = 0;
        this.staticMeshes = new Set();
        this.deferredMeshes = [];
        this.gradientTextures = new Map();
        this.rampCache = new Map();
        this.lostGradientRegions = [];
        this._silhouetteMatrices = new Float32Array(60);
        this._scaledSilhouetteMatrices = new Float32Array(12);
        this._silhouetteColorCache = new Map();
        this.onLost = (event) => {
            event.preventDefault();
            this.active = false;
            this.state = 'lost';
            this.meshRenderer?.discard();
            for (const RAMP of this.rampCache.values()) {
                this.lostGradientRegions.push(RAMP.region);
            }
            this.rampCache.clear();
            this.gradientTextures.clear();
        };
        this.onRestored = () => {
            if (this.state === 'disposed') {
                return;
            }
            try {
                for (const MESH of this.staticMeshes) {
                    this.device.uploadVertices(MESH.buffer, MESH.vertices);
                }
                // Atlas regions cannot be cleared while the context is lost, so the lost frame's ramps are freed here.
                for (const REGION of this.lostGradientRegions.splice(0)) {
                    REGION.atlas.release(REGION);
                }
                this.state = 'ready';
            } catch (error) {
                this.state = 'failed';
                this.onError?.(error, {
                    phase: 'restore',
                });
            }
        };
        this.canvas.addEventListener('webglcontextlost', this.onLost);
        this.canvas.addEventListener('webglcontextrestored', this.onRestored);
        this._fillStyle = '#000';
        this._strokeStyle = '#000';
        this._globalAlpha = 1;
        this._lineWidth = 1;
        this._lineCap = 'butt';
        this._lineJoin = 'round';
        this._miterLimit = 10;
        this._lineDash = [];
        this._lineDashOffset = 0;
        this._font = '10px sans-serif';
        this._textAlign = 'start';
        this._textBaseline = 'alphabetic';
        this._direction = 'inherit';
        this._filter = 'none';
        this._composite = 'source-over';
        this.forceColor = null;
        this.stack = [];
        this.statePool = [];
        this.frameStats = {};
        this.total = {
            frames: 0,
            drawCalls: 0,
            vertices: 0,
            uploadedBytes: 0,
        };
    }
    /** Clip-space depth captured by each paint/image vertex; changing it does not split a batch. */
    get depth() {
        return this.vector.depth;
    }
    set depth(value) {
        this.vector.depth = value;
    }
    get depthTest() {
        return this.vector.depthTest;
    }
    set depthTest(value) {
        this.vector.depthTest = value;
    }
    get depthWrite() {
        return this.vector.depthWrite;
    }
    set depthWrite(value) {
        this.vector.depthWrite = value;
    }
    get depthFunc() {
        return this.vector.depthFunc;
    }
    set depthFunc(value) {
        this.vector.depthFunc = value;
    }
    get globalAlpha() {
        return this._globalAlpha;
    }
    set globalAlpha(v) {
        this._globalAlpha = clampAlpha(v, 'globalAlpha');
    }
    get fillStyle() {
        return this._fillStyle;
    }
    set fillStyle(v) {
        if (!(v instanceof RadialGradient) && !(v instanceof LinearGradient)) {
            VectorContextRules.validateColor(v);
        }
        this._fillStyle = v;
    }
    get strokeStyle() {
        return this._strokeStyle;
    }
    set strokeStyle(v) {
        if (!(v instanceof RadialGradient) && !(v instanceof LinearGradient)) {
            VectorContextRules.validateColor(v);
        }
        this._strokeStyle = v;
    }
    get lineWidth() {
        return this._lineWidth;
    }
    set lineWidth(v) {
        VectorContextRules.finite(v, 'lineWidth');
        if (v >= 0) {
            this._lineWidth = v;
        }
    }
    get lineCap() {
        return this._lineCap;
    }
    set lineCap(v) {
        if (['butt', 'round', 'square'].includes(v)) {
            this._lineCap = v;
        }
    }
    get lineJoin() {
        return this._lineJoin;
    }
    set lineJoin(v) {
        if (['round', 'bevel', 'miter'].includes(v)) {
            this._lineJoin = v;
        }
    }
    get miterLimit() {
        return this._miterLimit;
    }
    set miterLimit(v) {
        VectorContextRules.finite(v, 'miterLimit');
        if (v > 0) {
            this._miterLimit = v;
        }
    }
    get lineDashOffset() {
        return this._lineDashOffset;
    }
    set lineDashOffset(v) {
        VectorContextRules.finite(v, 'lineDashOffset');
        this._lineDashOffset = v;
    }
    get font() {
        return this._font;
    }
    set font(v) {
        this._font = String(v);
    }
    get textAlign() {
        return this._textAlign;
    }
    set textAlign(v) {
        if (['start', 'end', 'left', 'right', 'center'].includes(v)) {
            this._textAlign = v;
        }
    }
    get textBaseline() {
        return this._textBaseline;
    }
    set textBaseline(v) {
        if (['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom'].includes(v)) {
            this._textBaseline = v;
        }
    }
    get direction() {
        return this._direction;
    }
    set direction(v) {
        if (['ltr', 'rtl', 'inherit'].includes(v)) {
            this._direction = v;
        }
    }
    get filter() {
        return this._filter;
    }
    set filter(v) {
        if (v !== 'none' && v !== 'brightness(0) invert(1)') {
            throw new RangeError('VectorContext supports only none and brightness(0) invert(1) filters');
        }
        this._filter = v;
    }
    // Hit flash의 명시 API. CSS filter 문자열을 직접 만지는 대신 이걸 쓴다.
    // 기존 filter 경로는 호환을 위해 그대로 둔다. save/restore에 포함된다.
    get whiteFlash() {
        return this._filter === 'brightness(0) invert(1)';
    }
    set whiteFlash(v) {
        if (typeof v !== 'boolean') {
            throw new TypeError('whiteFlash must be boolean');
        }
        this._filter = v ? 'brightness(0) invert(1)' : 'none';
    }
    get globalCompositeOperation() {
        return this._composite;
    }
    set globalCompositeOperation(v) {
        this._frame();
        if (v !== 'source-over' && v !== 'lighter') {
            throw new RangeError('VectorContext supports only source-over and lighter composite operations');
        }
        this.vector.setBlend(v);
        this._composite = v;
    }
    get stencilRef() {
        return this.vector.stencilDepth || null;
    }
    _frame() {
        if (!this.active || this.device.state !== 'ready') {
            throw new Error('VectorContext frame is unavailable');
        }
    }
    _paint(style) {
        return this._applyPaintState(VectorContextRules.normalizeColor(this._solidPaint(style)));
    }
    /**
     * _paint into one reused array, for fills, strokes and primitives that copy the colour into vertex data before
     * returning. A cached CSS colour string is copied without the cache's defensive slice.
     */
    _paintScratch(style) {
        const SOURCE = this._solidPaint(style),
            OUT = (this._paintScratchColor ??= [0, 0, 0, 1]),
            HIT = typeof SOURCE === 'string' ? COLOR_CACHE.get(SOURCE) : undefined,
            COLOR = HIT ?? VectorContextRules.normalizeColor(SOURCE);
        for (let i = 0; i < 4; i++) {
            OUT[i] = COLOR[i];
        }
        return this._applyPaintState(OUT);
    }
    _solidPaint(style) {
        if (style instanceof RadialGradient || style instanceof LinearGradient) {
            throw new TypeError('Gradient paint must be submitted through a vector fill or stroke');
        }
        return this.forceColor ?? style;
    }
    _applyPaintState(color) {
        color[3] *= this._globalAlpha;
        if (this._filter === 'brightness(0) invert(1)') {
            color[0] = color[1] = color[2] = 1;
        }
        return color;
    }
    _gradientPaint(gradient) {
        let cached = this.gradientTextures.get(gradient);
        if (!cached || cached.revision !== gradient.revision) {
            cached = {
                ramp: this._ramp(gradient),
                revision: gradient.revision,
            };
            this.gradientTextures.set(gradient, cached);
        }
        cached.ramp.lastFrame = this.frame;
        const MATRIX_INVERSE = VectorContextRules.invert(gradient.matrix);
        if (!MATRIX_INVERSE) {
            throw new RangeError('Gradient transform is singular');
        }
        const COLOR = VectorContextRules.normalizeColor(this.forceColor ?? [1, 1, 1, 1]);
        COLOR[3] *= this._globalAlpha;
        if (gradient instanceof LinearGradient) {
            return {
                region: cached.ramp.region,
                kind: 'linear',
                gradient,
                x0: gradient.x0,
                y0: gradient.y0,
                x1: gradient.x1,
                y1: gradient.y1,
                matrixInverse: MATRIX_INVERSE,
                color: COLOR,
                whiteFlash: this._filter === 'brightness(0) invert(1)',
            };
        }
        const DX = gradient.x1 - gradient.x0,
            DY = gradient.y1 - gradient.y0,
            DR = gradient.r1 - gradient.r0,
            SCALE = Math.max(1, Math.hypot(DX, DY), Math.abs(gradient.r0), Math.abs(gradient.r1));
        return {
            region: cached.ramp.region,
            kind: 'radial',
            gradient,
            x0: gradient.x0,
            y0: gradient.y0,
            radialScale: SCALE,
            radialParams: [DX / SCALE, DY / SCALE, gradient.r0 / SCALE, DR / SCALE],
            radialEmpty: DX === 0 && DY === 0 && DR === 0,
            matrixInverse: MATRIX_INVERSE,
            color: COLOR,
            whiteFlash: this._filter === 'brightness(0) invert(1)',
        };
    }
    /** Returns the retained ramp texture for the gradient's stops, rasterizing and uploading it on first use. */
    _ramp(gradient) {
        const KEY = VectorContextRules.rampKey(gradient);
        let ramp = this.rampCache.get(KEY);
        if (ramp) {
            return ramp;
        }
        if (this.rampCache.size >= MAX_GRADIENT_TEXTURES) {
            // Ramps used earlier in this frame may still be referenced by batched draws; only older ones are evictable.
            const EXPIRED = [...this.rampCache].find(([, entry]) => entry.lastFrame < this.frame);
            if (!EXPIRED) {
                throw new RangeError(
                    `VectorContext supports at most ${MAX_GRADIENT_TEXTURES} distinct gradients in one frame`,
                );
            }
            EXPIRED[1].region.atlas.release(EXPIRED[1].region);
            this.rampCache.delete(EXPIRED[0]);
        }
        const WIDTH = gradient instanceof LinearGradient ? LINEAR_GRADIENT_SIZE : 256,
            REGION = this.device.textureAtlas.allocate(WIDTH, 1);
        this.device.textureAtlas.upload(
            REGION,
            { width: WIDTH, height: 1, data: gradient.raster() },
            { premultiplied: true, extendEdges: true },
        );
        gradient.pixels = null;
        ramp = { region: REGION, lastFrame: this.frame };
        this.rampCache.set(KEY, ramp);
        return ramp;
    }
    _releaseGradientTextures() {
        for (const CACHED of this.rampCache.values()) {
            try {
                CACHED.region.atlas.release(CACHED.region);
            } catch (error) {
                try {
                    this.onError?.(error, {
                        phase: 'gradient-release',
                    });
                } catch {
                    // An error observer must not prevent the gradient resources from being released.
                }
            }
        }
        this.rampCache.clear();
        this.gradientTextures.clear();
    }
    beginFrame({ width = this.canvas.width, height = this.canvas.height, clearColor = [0, 0, 0, 0] } = {}) {
        if (this.active) {
            // A drawing throw left the previous frame open. Discard it and
            // recover instead of failing every later frame; strict mode
            // throws the old error. Normal flow still requires endFrame.
            noteFrameRecovery('VectorContext');
            this.active = false;
            this.vector.count = 0;
            try {
                this.device.endFrame();
            } catch {
                // The device frame is discarded either way; recovery continues.
            }
        }
        if (this.state === 'lost' || this.device.state === 'lost') {
            return false;
        }
        if (this.state !== 'ready') {
            throw new Error(`VectorContext is ${this.state}`);
        }
        try {
            const READY = this.device.beginFrame({
                width,
                height,
                clearColor,
            });
            if (!READY) {
                return false;
            }
            this.active = true;
            this.depth = 0;
            this.depthTest = false;
            this.depthWrite = false;
            this.depthFunc = 'lequal';
            this.meshRenderer?.beginFrame();
            this.frame++;
            this.pathCount = 0;
            this.vector.beginPath();
            this.primitivePath = EMPTY_PRIMITIVE;
            return true;
        } catch (error) {
            this.onError?.(error, {
                phase: 'beginFrame',
            });
            throw error;
        }
    }
    endFrame() {
        this._frame();
        try {
            this.flush('frameEnd');
            const STATS = this.device.endFrame();
            this.active = false;
            this.gradientTextures.clear();
            for (const MESH of this.deferredMeshes.splice(0)) {
                this.deleteStaticMesh(MESH);
            }
            this.frameStats = {
                drawCalls: STATS.drawCalls,
                vertices: STATS.vertices,
                uploadedBytes: STATS.bufferBytes ?? STATS.uploadedBytes ?? 0,
                textureUploads: STATS.textureUploads ?? 0,
                textureBytes: STATS.textureBytes ?? 0,
                gpuRenderTargetBytes: STATS.gpuRenderTargetBytes ?? 0,
                paths: this.pathCount,
            };
            this.total.frames++;
            this.total.drawCalls += this.frameStats.drawCalls;
            this.total.vertices += this.frameStats.vertices;
            this.total.uploadedBytes += this.frameStats.uploadedBytes;
            return this.stats();
        } catch (error) {
            this.active = false;
            this.vector.count = 0;
            this.onError?.(error, {
                phase: 'endFrame',
            });
            throw error;
        }
    }
    save() {
        this._frame();
        // One pooled record per stack depth. The dash list and force colour are replaced, never changed in place, so
        // the saved state keeps references.
        const STATE = (this.statePool[this.stack.length] ??= {});
        STATE.fillStyle = this._fillStyle;
        STATE.strokeStyle = this._strokeStyle;
        STATE.globalAlpha = this._globalAlpha;
        STATE.lineWidth = this._lineWidth;
        STATE.lineCap = this._lineCap;
        STATE.lineJoin = this._lineJoin;
        STATE.miterLimit = this._miterLimit;
        STATE.lineDash = this._lineDash;
        STATE.lineDashOffset = this._lineDashOffset;
        STATE.font = this._font;
        STATE.textAlign = this._textAlign;
        STATE.textBaseline = this._textBaseline;
        STATE.direction = this._direction;
        STATE.filter = this._filter;
        STATE.composite = this._composite;
        STATE.forceColor = this.forceColor;
        this.stack.push(STATE);
        this.vector.save();
    }
    restore() {
        this._frame();
        const S = this.stack.pop();
        if (!S) {
            return;
        }
        if (!this.meshRenderer?.ordered) {
            this.meshRenderer?.flush('stateRestore');
        }
        this.vector.restore();
        this._fillStyle = S.fillStyle;
        this._strokeStyle = S.strokeStyle;
        this._globalAlpha = S.globalAlpha;
        this._lineWidth = S.lineWidth;
        this._lineCap = S.lineCap;
        this._lineJoin = S.lineJoin;
        this._miterLimit = S.miterLimit;
        this._lineDash = S.lineDash;
        this._lineDashOffset = S.lineDashOffset;
        this._font = S.font;
        this._textAlign = S.textAlign;
        this._textBaseline = S.textBaseline;
        this._direction = S.direction;
        this._filter = S.filter;
        this._composite = S.composite;
        this.forceColor = S.forceColor;
        this.vector.setBlend(S.composite);
    }
    setTransform(a, b, c, d, e, f) {
        this.vector.setTransform(a, b, c, d, e, f);
    }
    resetTransform() {
        this.vector.setTransform(...IDENTITY);
    }
    getTransform() {
        const M = this.vector.matrix;
        return {
            a: M[0],
            b: M[1],
            c: M[2],
            d: M[3],
            e: M[4],
            f: M[5],
        };
    }
    transform(a, b, c, d, e, f) {
        this.vector.transform(a, b, c, d, e, f);
    }
    translate(x, y) {
        this.vector.translate(x, y);
    }
    rotate(angle) {
        this.vector.rotate(angle);
    }
    scale(x, y) {
        this.vector.scale(x, y);
    }
    beginPath() {
        this._frame();
        this.pathCount++;
        this.vector.beginPath();
        this.primitivePath = EMPTY_PRIMITIVE;
    }
    _materializePrimitivePath() {
        const PATH = this.primitivePath;
        if (PATH?.type !== 'ellipse') {
            return;
        }
        const MATRIX = this.vector.matrix;
        this.primitivePath = null;
        this.vector.matrix = PATH.matrix.slice();
        try {
            const POINTS = this._arcPoints(
                PATH.x,
                PATH.y,
                PATH.rx,
                PATH.ry,
                PATH.rotation,
                PATH.start,
                PATH.end,
                PATH.ccw,
            );
            this.vector.moveTo(...POINTS[0]);
            for (let i = 1; i < POINTS.length; i++) {
                this.vector.lineTo(...POINTS[i]);
            }
        } finally {
            this.vector.matrix = MATRIX;
        }
    }
    moveTo(x, y) {
        this._materializePrimitivePath();
        const POINT = VectorContextRules.transformedPoint(this.vector.matrix, x, y);
        this.primitivePath =
            this.primitivePath?.type === 'empty'
                ? {
                      type: 'line',
                      start: POINT,
                      end: null,
                  }
                : null;
        this.vector.moveTo(x, y);
    }
    lineTo(x, y) {
        this._materializePrimitivePath();
        if (!this.vector.cursor && this.primitivePath?.type === 'empty') {
            this.primitivePath = {
                type: 'line',
                start: VectorContextRules.transformedPoint(this.vector.matrix, x, y),
                end: null,
            };
        } else if (this.primitivePath?.type === 'line' && !this.primitivePath.end) {
            this.primitivePath.end = VectorContextRules.transformedPoint(this.vector.matrix, x, y);
        } else {
            this.primitivePath = null;
        }
        this.vector.lineTo(x, y);
    }
    closePath() {
        this._materializePrimitivePath();
        this.primitivePath = null;
        this.vector.closePath();
    }
    quadraticCurveTo(cx, cy, x, y) {
        this._materializePrimitivePath();
        this.primitivePath = null;
        this.vector.quadraticCurveTo(cx, cy, x, y);
    }
    bezierCurveTo(x1, y1, x2, y2, x, y) {
        this._materializePrimitivePath();
        this.primitivePath = null;
        this.vector.bezierCurveTo(x1, y1, x2, y2, x, y);
    }
    _arcPoints(x, y, rx, ry, rotation, start, end, ccw) {
        if (rx < 0 || ry < 0) {
            throw new RangeError('ellipse radii must be non-negative');
        }
        let sweep = end - start;
        if (!ccw) {
            if (sweep >= TAU) {
                sweep = TAU;
            } else {
                while (sweep < 0) {
                    sweep += TAU;
                }
            }
        } else if (sweep <= -TAU) {
            sweep = -TAU;
        } else {
            while (sweep > 0) {
                sweep -= TAU;
            }
        }
        const M = this.vector.matrix,
            R = Math.max(rx, ry) * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3])),
            STEP = R > 0.2 ? 2 * Math.acos(VectorContextRules.clamp(1 - 0.2 / R, -1, 1)) : Math.PI / 2,
            N = Math.max(1, Math.min(256, Math.ceil(Math.abs(sweep) / Math.max(0.01, STEP)))),
            C = Math.cos(rotation),
            S = Math.sin(rotation),
            OUT = [];
        for (let i = 0; i <= N; i++) {
            const A = start + (sweep * i) / N;
            OUT.push([
                x + Math.cos(A) * rx * C - Math.sin(A) * ry * S,
                y + Math.cos(A) * rx * S + Math.sin(A) * ry * C,
            ]);
        }
        return OUT;
    }
    arc(x, y, r, start, end, ccw = false) {
        this.ellipse(x, y, r, r, 0, start, end, ccw);
    }
    ellipse(x, y, rx, ry, rotation = 0, start = 0, end = TAU, ccw = false) {
        if (rx < 0 || ry < 0) {
            throw new RangeError('ellipse radii must be non-negative');
        }
        this._frame();
        this._materializePrimitivePath();
        const MATRIX = this.vector.matrix.slice();
        const FULL = VectorContextRules.isFullArc(start, end, ccw);
        const FAST =
            this.primitivePath?.type === 'empty' &&
            !this.vector.cursor &&
            FULL &&
            [x, y, rx, ry, rotation, start, end].every(Number.isFinite);
        this.primitivePath = FAST
            ? {
                  type: 'ellipse',
                  x,
                  y,
                  rx,
                  ry,
                  rotation,
                  start,
                  end,
                  ccw,
                  matrix: MATRIX,
              }
            : null;
        if (FAST) {
            return;
        }
        const POINTS = this._arcPoints(x, y, rx, ry, rotation, start, end, ccw);
        if (!this.vector.cursor) {
            this.vector.moveTo(...POINTS[0]);
        } else {
            this.vector.lineTo(...POINTS[0]);
        }
        for (let i = 1; i < POINTS.length; i++) {
            this.vector.lineTo(...POINTS[i]);
        }
    }
    rect(x, y, w, h) {
        this._materializePrimitivePath();
        const MATRIX = this.vector.matrix.slice();
        this.primitivePath =
            this.primitivePath?.type === 'empty' && !this.vector.cursor
                ? {
                      type: 'rect',
                      x,
                      y,
                      w,
                      h,
                      matrix: MATRIX,
                  }
                : null;
        this.vector.moveTo(x, y);
        this.vector.lineTo(x + w, y);
        this.vector.lineTo(x + w, y + h);
        this.vector.lineTo(x, y + h);
        this.vector.closePath();
    }
    roundRect(x, y, w, h, r = 0) {
        this._materializePrimitivePath();
        this.primitivePath = null;
        const RADII = Array.isArray(r) ? r : [r, r, r, r];
        const MAX = Math.min(Math.abs(w) / 2, Math.abs(h) / 2);
        const Q = RADII.map((v) => VectorContextRules.clamp(Number(v) || 0, 0, MAX));
        this.moveTo(x + Q[0], y);
        this.lineTo(x + w - Q[1], y);
        this.arc(x + w - Q[1], y + Q[1], Q[1], -Math.PI / 2, 0);
        this.lineTo(x + w, y + h - Q[2]);
        this.arc(x + w - Q[2], y + h - Q[2], Q[2], 0, Math.PI / 2);
        this.lineTo(x + Q[3], y + h);
        this.arc(x + Q[3], y + h - Q[3], Q[3], Math.PI / 2, Math.PI);
        this.lineTo(x, y + Q[0]);
        this.arc(x + Q[0], y + Q[0], Q[0], Math.PI, Math.PI * 1.5);
        this.closePath();
    }
    _temporaryPath(callback) {
        const V = this.vector,
            PATH = V.path,
            CURSOR = V.cursor,
            SUBPATH = V.subpath,
            PRIMITIVE_PATH = this.primitivePath;
        try {
            this.primitivePath = EMPTY_PRIMITIVE;
            callback();
        } finally {
            V.path = PATH;
            V.cursor = CURSOR;
            V.subpath = SUBPATH;
            this.primitivePath = PRIMITIVE_PATH;
        }
    }
    _primitiveTransform(path) {
        let local;
        if (path.type === 'ellipse') {
            const COS = Math.cos(path.rotation);
            const SIN = Math.sin(path.rotation);
            local = [path.rx * COS, path.rx * SIN, -path.ry * SIN, path.ry * COS, path.x, path.y];
        } else {
            local = [path.w / 2, 0, 0, path.h / 2, path.x + path.w / 2, path.y + path.h / 2];
        }
        return VectorContextRules.composeTransform(path.matrix, local);
    }
    _submitPrimitive(matrix, color, params) {
        this.meshRenderer?.paintBoundary('primitiveBoundary');
        this.vector.drawPrimitive({ matrix, color, params });
        return true;
    }
    _tryPrimitiveFill() {
        const PATH = this.primitivePath;
        if (!PATH || (PATH.type !== 'ellipse' && PATH.type !== 'rect')) {
            return false;
        }
        if (this._fillStyle instanceof RadialGradient || this._fillStyle instanceof LinearGradient) {
            return false;
        }
        if (PATH.type === 'ellipse' && (!PATH.rx || !PATH.ry)) {
            return true;
        }
        if (PATH.type === 'rect' && (!PATH.w || !PATH.h)) {
            return true;
        }
        const TYPE = PATH.type === 'ellipse' ? 0 : 1;
        return this._submitPrimitive(this._primitiveTransform(PATH), this._paintScratch(this._fillStyle), [
            TYPE,
            0,
            0,
            0,
        ]);
    }
    _tryPrimitiveStroke(width) {
        const PATH = this.primitivePath;
        if (!PATH || this._strokeStyle instanceof RadialGradient || this._strokeStyle instanceof LinearGradient) {
            return false;
        }
        if (PATH.type === 'ellipse') {
            if (!PATH.rx || !PATH.ry) {
                return false;
            }
            return this._submitPrimitive(this._primitiveTransform(PATH), this._paintScratch(this._strokeStyle), [
                0,
                1,
                width,
                0,
            ]);
        }
        if (PATH.type === 'rect') {
            if (!PATH.w || !PATH.h) {
                return false;
            }
            const MATRIX = this._primitiveTransform(PATH);
            const SCALE_X = Math.hypot(MATRIX[0], MATRIX[1]);
            const SCALE_Y = Math.hypot(MATRIX[2], MATRIX[3]);
            const DOT = MATRIX[0] * MATRIX[2] + MATRIX[1] * MATRIX[3];
            if (Math.abs(DOT) > 1e-6 * SCALE_X * SCALE_Y) {
                return false;
            }
            if (this._lineJoin === 'miter') {
                if (this._miterLimit < Math.SQRT2) {
                    return false;
                }
            } else if (this._lineJoin !== 'round') {
                return false;
            }
            return this._submitPrimitive(MATRIX, this._paintScratch(this._strokeStyle), [
                1,
                1,
                width,
                this._lineJoin === 'miter' ? 1 : 0,
            ]);
        }
        if (PATH.type === 'line' && PATH.end) {
            const DX = PATH.end[0] - PATH.start[0];
            const DY = PATH.end[1] - PATH.start[1];
            const LENGTH = Math.hypot(DX, DY);
            if (!LENGTH) {
                return false;
            }
            const CAP = this._lineCap === 'butt' ? 0 : this._lineCap === 'square' ? 1 : 2;
            const UNIT_X = DX / LENGTH;
            const UNIT_Y = DY / LENGTH;
            const PAD = CAP === 0 ? 0 : width / 2;
            const HALF_LENGTH = LENGTH / 2 + PAD;
            const MATRIX = [
                UNIT_X * HALF_LENGTH,
                UNIT_Y * HALF_LENGTH,
                (-UNIT_Y * width) / 2,
                (UNIT_X * width) / 2,
                (PATH.start[0] + PATH.end[0]) / 2,
                (PATH.start[1] + PATH.end[1]) / 2,
            ];
            return this._submitPrimitive(MATRIX, this._paintScratch(this._strokeStyle), [2, 1, width, CAP]);
        }
        return false;
    }
    fill(rule = 'nonzero') {
        this._frame();
        if ((rule === 'nonzero' || rule === 'evenodd') && this._tryPrimitiveFill()) {
            return;
        }
        this._materializePrimitivePath();
        this.meshRenderer?.paintBoundary('vectorBoundary');
        if (this._fillStyle instanceof RadialGradient) {
            this.vector.fillRadialGradient({
                ...this._gradientPaint(this._fillStyle),
                rule,
            });
        } else if (this._fillStyle instanceof LinearGradient) {
            this.vector.fillLinearGradient({
                ...this._gradientPaint(this._fillStyle),
                rule,
            });
        } else {
            this.vector.fill(this._paintScratch(this._fillStyle), rule);
        }
    }
    fillRect(x, y, w, h) {
        this._frame();
        this._temporaryPath(() => {
            this.vector.beginPath();
            this.rect(x, y, w, h);
            this.fill();
        });
    }
    stroke() {
        this._frame();
        if (!(this._lineWidth > 0)) {
            return;
        }
        const M = this.vector.matrix,
            WIDTH = this._lineWidth * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3])),
            GRADIENT =
                this._strokeStyle instanceof RadialGradient || this._strokeStyle instanceof LinearGradient
                    ? this._gradientPaint(this._strokeStyle)
                    : null,
            PAINT = GRADIENT ? GRADIENT.color : this._paintScratch(this._strokeStyle),
            // One reused style record: the renderer reads it before stroke() returns.
            STYLE = (this._strokeStyleRecord ??= { lineCap: 'butt', lineJoin: 'miter', miterLimit: 10 }),
            DASH = this._lineDash;
        STYLE.lineCap = this._lineCap;
        STYLE.lineJoin = this._lineJoin;
        STYLE.miterLimit = this._miterLimit;
        let period = 0;
        for (let i = 0; i < DASH.length; i++) {
            period += DASH[i];
        }
        const PERIOD = period;
        if ((!DASH.length || !PERIOD) && !GRADIENT && this._tryPrimitiveStroke(WIDTH)) {
            return;
        }
        this._materializePrimitivePath();
        this.meshRenderer?.paintBoundary('vectorBoundary');
        if (!DASH.length || !PERIOD) {
            this.vector.stroke(PAINT, WIDTH, STYLE, GRADIENT);
            return;
        }
        const V = this.vector,
            ORIGINAL = V.path,
            MATRIX = V.matrix.slice();
        V.beginPath();
        V.setTransform(...IDENTITY);
        let phase = ((this._lineDashOffset % PERIOD) + PERIOD) % PERIOD;
        let index = 0;
        while (phase >= DASH[index] && DASH[index] > 0) {
            phase -= DASH[index];
            index = (index + 1) % DASH.length;
        }
        let remaining = DASH[index] - phase;
        for (const PATH of ORIGINAL) {
            for (let i = 1; i < PATH.length; i++) {
                const A = PATH[i - 1],
                    B = PATH[i],
                    LENGTH = Math.hypot(B.x - A.x, B.y - A.y);
                let at = 0;
                while (at < LENGTH - 1e-7) {
                    if (remaining <= 1e-7) {
                        index = (index + 1) % DASH.length;
                        remaining = DASH[index];
                        continue;
                    }
                    const STOP = Math.min(LENGTH, at + remaining);
                    if (index % 2 === 0) {
                        V.moveTo(A.x + ((B.x - A.x) * at) / LENGTH, A.y + ((B.y - A.y) * at) / LENGTH);
                        V.lineTo(A.x + ((B.x - A.x) * STOP) / LENGTH, A.y + ((B.y - A.y) * STOP) / LENGTH);
                    }
                    remaining -= STOP - at;
                    at = STOP;
                }
            }
        }
        V.stroke(PAINT, WIDTH, STYLE, GRADIENT);
        V.matrix = MATRIX;
        V.path = ORIGINAL;
        V.cursor = ORIGINAL.at(-1)?.at(-1) ?? null;
        V.subpath = ORIGINAL[0]?.[0] ?? null;
    }
    strokeRect(x, y, w, h) {
        this._frame();
        this._temporaryPath(() => {
            this.vector.beginPath();
            this.rect(x, y, w, h);
            this.stroke();
        });
    }
    setLineDash(values) {
        if (!Array.isArray(values) || values.some((v) => !Number.isFinite(v) || v < 0)) {
            throw new TypeError('dash must contain non-negative finite values');
        }
        if (values.length % 2) {
            values = values.concat(values);
        }
        this._lineDash = values.slice();
    }
    getLineDash() {
        return this._lineDash.slice();
    }
    clip(rule = 'nonzero') {
        this._frame();
        this._materializePrimitivePath();
        this.meshRenderer?.flush('clipBoundary');
        if (this.vector.path.filter((p) => p.length >= 3).length > 1) {
            throw new RangeError('clip supports one contour per clip call');
        }
        this.vector.clip(rule);
    }
    createClipPath(points, { rule = 'nonzero' } = {}) {
        return this.vector.createClipPath(points, {
            rule,
        });
    }
    clipPath(handle, { transform = null } = {}) {
        this._frame();
        this.meshRenderer?.flush('stencilChange');
        this.vector.flush();
        this.vector.clipPath(handle, {
            transform,
        });
    }
    deleteClipPath(handle) {
        return this.vector.deleteClipPath(handle);
    }
    clipRect(x, y, w, h) {
        this._frame();
        this.meshRenderer?.flush('clipBoundary');
        this.vector.clipRect(x, y, w, h);
    }
    fillTriangleFan(points, paint = this._fillStyle) {
        this._frame();
        this.meshRenderer?.paintBoundary('vectorBoundary');
        if (points.length < 3) {
            return;
        }
        this.vector.triangleFan(points, this._paint(paint));
    }
    beginGroup(opacity = 1, bounds = null) {
        this._frame();
        if (opacity !== 1) {
            this.meshRenderer?.flush('groupBoundary');
        }
        this.vector.beginGroup(opacity, bounds);
    }
    endGroup() {
        if (!this.vector.groups.at(-1)?.direct) {
            this.meshRenderer?.flush('groupBoundary');
        }
        this.vector.endGroup();
    }
    withGroupOpacity(opacity, callback, bounds = null) {
        this._frame();
        const PREVIOUS = this._globalAlpha;
        this.beginGroup(opacity, bounds);
        this._globalAlpha = 1;
        try {
            return callback();
        } finally {
            try {
                this.endGroup();
            } finally {
                this._globalAlpha = PREVIOUS;
            }
        }
    }
    groupBounds(x, y, radius) {
        const M = this.vector.matrix,
            P = VectorContextRules.transformed(M, x, y),
            R = radius * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3]));
        return {
            x: P.x - R,
            y: P.y - R,
            width: R * 2,
            height: R * 2,
        };
    }
    withColor(color, callback) {
        const PREVIOUS = this.forceColor;
        this.forceColor = VectorContextRules.normalizeColor(color);
        try {
            return callback();
        } finally {
            this.forceColor = PREVIOUS;
        }
    }
    withSilhouette(color, width, paint, radius = 128) {
        const ALPHA = this._globalAlpha,
            BOUNDS = this.groupBounds(0, 0, radius + width);
        return this.withGroupOpacity(
            ALPHA,
            () => {
                this.withColor(color, () => {
                    for (let i = 0; i < 8; i++) {
                        this.save();
                        const A = (i * TAU) / 8;
                        this.translate(Math.cos(A) * width, Math.sin(A) * width);
                        try {
                            paint();
                        } finally {
                            this.restore();
                        }
                    }
                    paint();
                });
                paint();
            },
            BOUNDS,
        );
    }
    _fontSize() {
        const M = this._font.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\s|\/|$)/);
        return M ? Number(M[1]) : 10;
    }
    _align() {
        if (this._textAlign === 'center') {
            return 'center';
        }
        if (
            this._textAlign === 'right' ||
            (this._textAlign === 'end' && this._direction !== 'rtl') ||
            (this._textAlign === 'start' && this._direction === 'rtl')
        ) {
            return 'right';
        }
        return 'left';
    }
    measureText(text) {
        if (!this.glyphAtlas) {
            throw new Error(
                'GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)',
            );
        }
        return this.glyphAtlas.measureText(String(text), {
            fontSize: this._fontSize(),
            align: this._align(),
        });
    }
    fillText(text, x, y, maxWidth) {
        this._frame();
        this.meshRenderer?.paintBoundary('vectorBoundary');
        if (!this.glyphAtlas) {
            throw new Error(
                'GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)',
            );
        }
        const COLOR = this._paint(this._fillStyle),
            FONT_SIZE = this._fontSize(),
            ALIGN = this._align(),
            BASELINE = this._textBaseline,
            MEASURED = this.glyphAtlas.measureText(String(text), {
                fontSize: FONT_SIZE,
            }).width,
            SCALE = maxWidth && Number.isFinite(maxWidth) ? Math.min(1, maxWidth / (MEASURED || 1)) : 1;
        if (SCALE !== 1) {
            this.vector.save();
            this.vector.translate(x, y);
            this.vector.scale(SCALE, 1);
            this.vector.translate(-x, -y);
        }
        try {
            return this.vector.fillText(String(text), x, y, {
                fontSize: FONT_SIZE,
                align: ALIGN,
                baseline: BASELINE,
                color: COLOR,
            });
        } finally {
            if (SCALE !== 1) {
                this.vector.restore();
            }
        }
    }
    strokeText(text, x, y, maxWidth) {
        this._frame();
        this.meshRenderer?.paintBoundary('vectorBoundary');
        if (!this.glyphAtlas) {
            throw new Error(
                'GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)',
            );
        }
        const SCALE =
            maxWidth && Number.isFinite(maxWidth)
                ? Math.min(
                      1,
                      maxWidth /
                          (this.glyphAtlas.measureText(String(text), {
                              fontSize: this._fontSize(),
                          }).width || 1),
                  )
                : 1;
        this.vector.save();
        try {
            if (SCALE !== 1) {
                this.vector.translate(x, y);
                this.vector.scale(SCALE, 1);
                this.vector.translate(-x, -y);
            }
            return this.vector.strokeText(String(text), x, y, {
                fontSize: this._fontSize(),
                align: this._align(),
                baseline: this._textBaseline,
                color: this._paint(this._strokeStyle),
                lineWidth: this._lineWidth,
            });
        } finally {
            this.vector.restore();
        }
    }
    createLinearGradient(x0, y0, x1, y1) {
        return new LinearGradient(this.vector.matrix, x0, y0, x1, y1);
    }
    createRadialGradient(x0, y0, r0, x1, y1, r1) {
        return new RadialGradient(this.vector.matrix, x0, y0, r0, x1, y1, r1);
    }
    /** Retains caller-authored local-space triangles once; caller explicitly releases the handle. */
    createMesh(data) {
        return this.acquireMeshRenderer().createMesh(data);
    }
    /** The retained-mesh renderer this context shares with the vector assets and atlases built on it. */
    acquireMeshRenderer() {
        if (this.state !== 'ready' || this.device.state !== 'ready') {
            throw new Error('VectorContext is not ready');
        }
        this.meshRenderer ??= new MeshRenderer(this.device, {
            ...this.meshOptions,
            safeAlphaRunBatching: this.safeAlphaRunBatching,
        });
        this.vector.beforeSubmit = () => this.meshRenderer.ordered?.flush('vectorBoundary');
        this.vector.submitTriangles = (vertices, count, state) =>
            this.meshRenderer.drawOrderedTriangles(vertices, count, state);
        this.vector.beforeStencilChange = () => this.meshRenderer.flush('stencilChange');
        return this.meshRenderer;
    }
    /** Scope a caller-owned albedo/normal/ORM atlas to native colored meshes only. */
    withMeshDetail(detail, draw) {
        this._frame();
        const MESH = this.acquireMeshRenderer();
        if (!detail || detail === MESH.meshDetail) {
            return draw();
        }
        const PREVIOUS = MESH.meshDetail;
        MESH.flush('meshDetailBoundary');
        MESH.meshDetail = detail;
        try {
            return draw();
        } finally {
            MESH.flush('meshDetailBoundary');
            MESH.meshDetail = PREVIOUS;
        }
    }
    /** Registers cleanup that `dispose()` runs, newest first, before it disposes the renderers it owns. */
    onDispose(callback) {
        if (typeof callback !== 'function') {
            throw new TypeError('onDispose requires a function');
        }
        this.disposers.push(callback);
    }
    /**
     * Atlas rectangles (sprites, baked vector runs, posed parts) on the current transform and clip; they join the
     * vector stream, so they share a draw with the shapes and text around them. See VectorRenderer.drawQuads.
     */
    drawQuads(options) {
        this._frame();
        if (
            this.meshRenderer?.ordered?.indexCount > 0 &&
            options?.pose == null &&
            !this.vector.clips.length &&
            !this.vector.activeTarget
        ) {
            if (this.vector.count) {
                this.vector.flush();
            }
            // Reused quad, state and matrix records: the ordered batch copies every value before returning.
            const MATRIX = VectorContextRules.composeAffineInto(
                    this.vector.matrix,
                    options.matrix ?? IDENTITY,
                    (this._quadMatrix ??= []),
                ),
                QUADS = (this._orderedQuads ??= {}),
                STATE = (this._orderedQuadState ??= {});
            QUADS.layer = options.layer;
            QUADS.uvRects = options.uvRects;
            QUADS.localRects = options.localRects;
            QUADS.matrix = options.matrix;
            QUADS.color = options.color;
            QUADS.alpha = options.alpha;
            QUADS.filter = options.filter;
            QUADS.parts = options.parts;
            QUADS.pose = options.pose;
            QUADS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
            QUADS.forceColor = options.forceColor;
            QUADS.whiteFlash = options.whiteFlash;
            QUADS.depth = this.depth;
            STATE.projection = this.vector.projection;
            STATE.clips = this.vector.clips;
            STATE.stencilRef = this.vector.stencilDepth || null;
            STATE.depth = this.depth;
            STATE.depthTest = this.depthTest;
            STATE.depthWrite = this.depthWrite;
            STATE.depthFunc = this.depthFunc;
            STATE.blend = this.vector.blend;
            try {
                this.meshRenderer.drawOrderedQuads(QUADS, STATE, MATRIX);
            } finally {
                QUADS.uvRects = QUADS.localRects = QUADS.matrix = QUADS.color = QUADS.parts = QUADS.pose = null;
                STATE.clips = null;
            }
        } else {
            this.meshRenderer?.flush('quadBoundary');
            this.vector.drawQuads(options);
        }
    }
    /**
     * Draws a texture atlas region like Canvas `drawImage(image, x, y, width, height)`: top-left anchored on the
     * current transform, in the same stream draw as the surrounding paint. `source` (`[x, y, width, height]` region
     * pixels) selects part of the region. Uses `globalAlpha`, white flash and `forceColor` like other paint.
     */
    drawRegion(region, x, y, width = region?.width, height = region?.height, { source = null } = {}) {
        if (!region?.atlas?.regions?.has(region) || region.atlas !== this.device.textureAtlas) {
            throw new TypeError('A live region of the device texture atlas is required');
        }
        const SX = source ? source[0] : 0,
            SY = source ? source[1] : 0,
            SW = source ? source[2] : region.width,
            SH = source ? source[3] : region.height;
        VectorContextRules.finite(x, 'drawRegion value');
        VectorContextRules.finite(y, 'drawRegion value');
        VectorContextRules.finite(width, 'drawRegion value');
        VectorContextRules.finite(height, 'drawRegion value');
        VectorContextRules.finite(SX, 'drawRegion value');
        VectorContextRules.finite(SY, 'drawRegion value');
        VectorContextRules.finite(SW, 'drawRegion value');
        VectorContextRules.finite(SH, 'drawRegion value');
        if (SX < 0 || SY < 0 || SW <= 0 || SH <= 0 || SX + SW > region.width || SY + SH > region.height) {
            throw new RangeError('source must lie inside the region');
        }
        // Both quad paths copy the rectangles into their own buffers before returning, so one scratch pair serves
        // every region drawn (a crowd draws thousands per frame).
        const ATLAS = region.atlas,
            UV = (this._regionUv ??= new Float32Array(4)),
            LOCAL = (this._regionLocal ??= new Float32Array(4));
        UV[0] = (region.x + SX) / ATLAS.width;
        UV[1] = (region.y + SY) / ATLAS.height;
        UV[2] = SW / ATLAS.width;
        UV[3] = SH / ATLAS.height;
        LOCAL[0] = x;
        LOCAL[1] = y;
        LOCAL[2] = width;
        LOCAL[3] = height;
        this.drawQuads({
            layer: region.layer,
            filter: region.filter,
            uvRects: UV,
            localRects: LOCAL,
            color: this.forceColor === null ? WHITE : VectorContextRules.normalizeColor(this.forceColor),
            forceColor: this.forceColor !== null,
            alpha: this._globalAlpha,
            whiteFlash: this._filter === 'brightness(0) invert(1)',
        });
    }
    deleteMesh(mesh) {
        return this.meshRenderer?.deleteMesh(mesh) ?? false;
    }
    /** Local transform composes with current Canvas-style transform; all paint state is captured by value. */
    drawMesh(mesh, { transform = null, morph = [0, 0], parts = null } = {}) {
        this._frame();
        if (!this.meshRenderer) {
            throw new TypeError('createMesh required');
        }
        this.vector.flush();
        let matrix = this.vector.matrix;
        if (transform) {
            if (transform.length !== 6 || Array.from(transform).some((n) => !Number.isFinite(n))) {
                throw new TypeError('Six finite transform values required');
            }
            matrix = VectorContextRules.composeAffine(matrix, transform);
        }
        this.meshRenderer.drawMesh(mesh, {
            matrix,
            projection: this.vector.projection,
            clips: this.vector.clips,
            morph,
            parts,
            color: this.forceColor ?? [1, 1, 1, 1],
            forceColor: this.forceColor !== null,
            alpha: this._globalAlpha,
            whiteFlash: this._filter === 'brightness(0) invert(1)',
            stencilRef: this.vector.stencilDepth || null,
            depth: this.depth,
            depthTest: this.depthTest,
            depthWrite: this.depthWrite,
            depthFunc: this.depthFunc,
        });
    }
    /** Draw a retained mesh silhouette and body in one ordered instance batch. */
    drawMeshSilhouette(
        mesh,
        {
            transform = null,
            morph = [0, 0],
            parts = null,
            color = 'black',
            width,
            radius = 128,
            outlineScale = null,
        } = {},
    ) {
        this._frame();
        if (!this.meshRenderer) {
            throw new TypeError('createMesh required');
        }
        return this._silhouette({ transform, color, width, radius, outlineScale }, (instances) =>
            this.meshRenderer.drawMeshInstances(mesh, {
                ...instances,
                morph,
                parts,
                color: this.forceColor ?? WHITE,
                forceColor: this.forceColor !== null,
                alpha: this._globalAlpha,
                whiteFlash: this._filter === 'brightness(0) invert(1)',
                clips: this.vector.clips,
                stencilRef: this.vector.stencilDepth || null,
                depth: this.depth,
                depthTest: this.depthTest,
                depthWrite: this.depthWrite,
                depthFunc: this.depthFunc,
            }),
        );
    }
    /**
     * Draw a vector actor's silhouette and body in one ordered instance batch, like drawMeshSilhouette. `matrix` is
     * the actor's local matrix; the other options are drawVectorActor's (no world mode).
     */
    drawVectorActorSilhouette(
        actor,
        { matrix = null, color = 'black', width, radius = 128, outlineScale = null, ...options } = {},
    ) {
        this._frame();
        if (typeof actor?.draw !== 'function') {
            throw new TypeError('A vector actor is required');
        }
        if (options.viewProjection !== undefined || options.worldMatrix !== undefined) {
            throw new TypeError('Actor silhouettes are 2D only');
        }
        return this._silhouette({ transform: matrix, color, width, radius, outlineScale }, (instances) => {
            const PARAMS = this._actorParams(options);
            PARAMS.projection = instances.projection;
            PARAMS.instances = instances;
            try {
                actor.draw(PARAMS);
            } finally {
                this._releaseActorParams(PARAMS);
            }
        });
    }
    /** Silhouette instance transforms for the current context transform; `submit` appends them as one draw. */
    _silhouette({ transform, color, width, radius, outlineScale }, submit) {
        VectorContextRules.finite(width, 'silhouette width');
        VectorContextRules.finite(radius, 'silhouette radius');
        if (width < 0 || radius < 0) {
            throw new RangeError('silhouette dimensions must be non-negative');
        }
        if (outlineScale !== null) {
            VectorContextRules.finite(outlineScale, 'silhouette outlineScale');
            if (outlineScale < 1) {
                throw new RangeError('silhouette outlineScale must be at least one');
            }
        }
        let outline;
        if (typeof color === 'string' && color[0] === '#') {
            outline = this._silhouetteColorCache.get(color);
            if (!outline) {
                outline = VectorContextRules.normalizeColor(color);
                if (this._silhouetteColorCache.size === 16) {
                    this._silhouetteColorCache.delete(this._silhouetteColorCache.keys().next().value);
                }
                this._silhouetteColorCache.set(color, outline);
            }
        } else {
            outline = VectorContextRules.normalizeColor(color);
        }
        const OUTLINE_INSTANCES = outlineScale === null ? 9 : 1,
            COUNT = OUTLINE_INSTANCES + 1,
            MATRICES = outlineScale === null ? this._silhouetteMatrices : this._scaledSilhouetteMatrices;
        const BOUNDS = this.groupBounds(0, 0, Math.max(radius + width, radius * (outlineScale ?? 1)));
        return this.withGroupOpacity(
            this._globalAlpha,
            () => {
                this.vector.flush();
                const SOURCE = this.vector.matrix,
                    A = SOURCE[0],
                    B = SOURCE[1],
                    C = SOURCE[2],
                    D = SOURCE[3],
                    E = SOURCE[4],
                    F = SOURCE[5];
                let ta = 1;
                let tb = 0;
                let tc = 0;
                let td = 1;
                let te = 0;
                let tf = 0;
                if (transform) {
                    if (transform.length !== 6 || Array.from(transform).some((n) => !Number.isFinite(n))) {
                        throw new TypeError('Six finite transform values required');
                    }
                    [ta, tb, tc, td, te, tf] = transform;
                }
                for (let i = 0; i < COUNT; i++) {
                    const OUTLINE_PASS = i < OUTLINE_INSTANCES,
                        OFFSET = outlineScale === null && OUTLINE_PASS && i < 8,
                        DIRECTION = OFFSET ? SILHOUETTE_OFFSETS[i] : null,
                        DX = DIRECTION ? DIRECTION[0] * width : 0,
                        DY = DIRECTION ? DIRECTION[1] * width : 0,
                        SCALE = outlineScale !== null && i === 0 ? outlineScale : 1,
                        AT = i * 6;
                    const E_OFFSET = E + A * DX + C * DY,
                        F_OFFSET = F + B * DX + D * DY;
                    MATRICES[AT] = (A * ta + C * tb) * SCALE;
                    MATRICES[AT + 1] = (B * ta + D * tb) * SCALE;
                    MATRICES[AT + 2] = (A * tc + C * td) * SCALE;
                    MATRICES[AT + 3] = (B * tc + D * td) * SCALE;
                    MATRICES[AT + 4] = A * te + C * tf + E_OFFSET;
                    MATRICES[AT + 5] = B * te + D * tf + F_OFFSET;
                }
                submit({
                    matrices: MATRICES,
                    count: COUNT,
                    projection: this.vector.projection,
                    prefixColor: outline,
                    prefixCount: OUTLINE_INSTANCES,
                    forceColorPrefixCount: OUTLINE_INSTANCES,
                });
            },
            BOUNDS,
        );
    }
    /**
     * Actor draw parameters from the context state: paint state applies and the caller's alpha multiplies. Fills and
     * returns one reused record (the actor reads it before returning); `_releaseActorParams` drops its references.
     */
    _actorParams(options) {
        const FORCED = options.forceColor ?? this.forceColor !== null;
        const PARAMS = (this._actorParamsRecord ??= {});
        // A key the caller set, even to undefined, replaces the context value, as the former object spread did.
        PARAMS.clips = Object.hasOwn(options, 'clips') ? options.clips : this.vector.clips;
        PARAMS.stencilRef = Object.hasOwn(options, 'stencilRef')
            ? options.stencilRef
            : this.vector.stencilDepth || null;
        PARAMS.depth = Object.hasOwn(options, 'depth') ? options.depth : this.depth;
        PARAMS.depthTest = Object.hasOwn(options, 'depthTest') ? options.depthTest : this.depthTest;
        PARAMS.depthWrite = Object.hasOwn(options, 'depthWrite') ? options.depthWrite : this.depthWrite;
        PARAMS.depthFunc = Object.hasOwn(options, 'depthFunc') ? options.depthFunc : this.depthFunc;
        PARAMS.projection = options.projection;
        PARAMS.viewProjection = options.viewProjection;
        PARAMS.worldMatrix = options.worldMatrix;
        PARAMS.matrix = options.matrix;
        PARAMS.paintRegions = options.paintRegions;
        PARAMS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
        PARAMS.strokeViewport = options.strokeViewport;
        PARAMS.excludeParts = options.excludeParts;
        PARAMS.instances = options.instances;
        PARAMS.outlineExpression = options.outlineExpression;
        PARAMS.alpha = (options.alpha ?? 1) * this._globalAlpha;
        PARAMS.forceColor = FORCED;
        PARAMS.color = options.color ?? (this.forceColor && FORCED ? this.forceColor : WHITE);
        PARAMS.whiteFlash = options.whiteFlash ?? this._filter === 'brightness(0) invert(1)';
        return PARAMS;
    }
    _releaseActorParams(params) {
        params.clips = params.projection = params.viewProjection = params.worldMatrix = params.matrix = undefined;
        params.paintRegions = params.excludeParts = params.instances = params.color = params.strokeViewport = undefined;
    }
    /** Submit a vector actor after earlier paint, without flushing a compatible mesh run. */
    drawVectorActor(actor, options = EMPTY_OPTIONS) {
        this._frame();
        if (typeof actor?.draw !== 'function') {
            throw new TypeError('A vector actor is required');
        }
        this.vector.flush();
        const WORLD_MODE = options.viewProjection !== undefined || options.worldMatrix !== undefined,
            PARAMS = this._actorParams(options);
        if (!WORLD_MODE) {
            // The actor's matrix composes with the context transform (the camera), as drawMesh's transform does.
            // The composed matrix is one reused array: the actor copies it into its draw before returning.
            const MATRIX = (this._actorMatrix ??= [1, 0, 0, 1, 0, 0]);
            PARAMS.projection = this.vector.projection;
            if (options.matrix) {
                VectorContextRules.finiteValues(options.matrix, 6, 'Six finite matrix values required');
                VectorContextRules.composeAffineInto(this.vector.matrix, options.matrix, MATRIX);
            } else {
                for (let i = 0; i < 6; i++) {
                    MATRIX[i] = this.vector.matrix[i];
                }
            }
            PARAMS.matrix = MATRIX;
        }
        try {
            actor.draw(PARAMS);
        } finally {
            this._releaseActorParams(PARAMS);
        }
    }
    /** Evaluates every prepared actor pose now, before the actors are submitted. */
    preparePoses() {
        this.meshRenderer?.preparePoses();
    }
    flush(reason = 'explicit') {
        this._frame();
        if (this.meshRenderer?.ordered) {
            this.vector.flush();
            this.meshRenderer.flush(reason);
        } else {
            this.meshRenderer?.flush(reason);
            this.vector.flush();
        }
    }
    createStaticMesh(vertices, { strideFloats = 6 } = {}) {
        if (this.state !== 'ready' || this.device.state !== 'ready') {
            throw new Error('VectorContext is not ready');
        }
        if (
            !(vertices instanceof Float32Array) ||
            !Number.isSafeInteger(strideFloats) ||
            strideFloats < 2 ||
            vertices.length % strideFloats
        ) {
            throw new TypeError('mesh requires Float32Array and a matching strideFloats');
        }
        const BUFFER = this.device.createVertexBuffer({
            capacityBytes: vertices.byteLength,
        });
        this.device.uploadVertices(BUFFER, vertices);
        const MESH = {
            context: this,
            buffer: BUFFER,
            vertices,
            count: vertices.length / strideFloats,
            strideFloats,
        };
        this.staticMeshes.add(MESH);
        return MESH;
    }
    deleteStaticMesh(mesh) {
        if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh)) {
            return false;
        }
        this.device.deleteVertexBuffer(mesh.buffer);
        this.staticMeshes.delete(mesh);
        return true;
    }
    deferDeleteStaticMesh(mesh) {
        if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh) || this.deferredMeshes.includes(mesh)) {
            return false;
        }
        this.deferredMeshes.push(mesh);
        return true;
    }
    drawStaticMesh(
        mesh,
        { pipeline, projection, uniforms = {}, textures = [], blend = 'source-over', depth = null } = {},
    ) {
        this._frame();
        if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh) || !pipeline) {
            throw new TypeError('mesh owned by this context and caller pipeline are required');
        }
        this.flush('staticMeshBoundary');
        const VALUES = {
            ...uniforms,
        };
        if (projection) {
            VALUES.u_projection = projection;
        }
        this.device.draw({
            pipeline,
            buffer: mesh.buffer,
            count: mesh.count,
            uniforms: VALUES,
            textures,
            blend,
            depth,
            stencil: this.vector.stencilDepth
                ? {
                      func: 'equal',
                      ref: this.vector.stencilDepth,
                      mask: 255,
                      writeMask: 0,
                      pass: 'keep',
                  }
                : false,
        });
    }
    stats() {
        return {
            backend: 'webgl2',
            available: this.device.state === 'ready',
            contextLost: this.device.state === 'lost',
            failure: this.device.failure ?? null,
            frame: this.frame,
            ...this.frameStats,
            mesh: this.meshRenderer?.stats() ?? null,
            stagingBytes: this.vector.vertices.byteLength,
            gpuBufferBytes: this.device.stats.gpuBufferBytes ?? 0,
            gpuRenderTargetBytes: this.device.stats.gpuRenderTargetBytes ?? 0,
            textureCount: this.device.stats.textureCount ?? 0,
            activeGradientTextureCount: this.gradientTextures.size,
            retainedGradientRampCount: this.rampCache.size,
            renderTargetCount: this.device.stats.renderTargetCount ?? 0,
            bufferAllocations: this.device.stats.bufferAllocations ?? 0,
            totals: {
                ...this.total,
            },
        };
    }
    dispose() {
        if (this.state === 'disposed') {
            return;
        }
        this.vector.count = 0;
        this.canvas.removeEventListener('webglcontextlost', this.onLost);
        this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
        for (const CALLBACK of this.disposers.splice(0).reverse()) {
            CALLBACK();
        }
        this.meshRenderer?.dispose();
        for (const MESH of this.staticMeshes) {
            this.device.deleteVertexBuffer(MESH.buffer);
        }
        this._releaseGradientTextures();
        this.staticMeshes.clear();
        this.deferredMeshes.length = 0;
        this.vector.dispose();
        this.active = false;
        this.state = 'disposed';
    }
}

/** Reusable low-poly primitive emitters; art-specific recipes remain with the caller. */
export class PrimitivePainter {
    constructor(target, { point = null, alphaMultiplier = 1 } = {}) {
        if (!target?.fillTriangleFan && !(target?.beginPath && target?.fill)) {
            throw new TypeError('VectorContext or native Canvas2D context is required');
        }
        this.context = target;
        this.pointTransform = point;
        this.alphaMultiplier = alphaMultiplier;
    }
    point(x, y) {
        const RESULT = this.pointTransform ? this.pointTransform(x, y) : [x, y];
        return Array.isArray(RESULT) ? RESULT : [RESULT.x, RESULT.y];
    }
    _paint(points, paint) {
        if (points.length < 3) {
            return;
        }
        const CTX = this.context,
            OLD_ALPHA = CTX.globalAlpha ?? 1,
            MUL = typeof this.alphaMultiplier === 'function' ? this.alphaMultiplier() : this.alphaMultiplier;
        CTX.globalAlpha = OLD_ALPHA * clampAlpha(MUL, 'PrimitivePainter alphaMultiplier');
        try {
            if (typeof CTX.fillTriangleFan === 'function') {
                CTX.fillTriangleFan(
                    points.map((p) => this.point(p[0], p[1])),
                    paint,
                );
                return;
            }
            const RGBA = VectorContextRules.normalizeColor(paint);
            CTX.fillStyle = `rgba(${Math.min(255, Math.round(RGBA[0] * 255))},${Math.min(255, Math.round(RGBA[1] * 255))},${Math.min(255, Math.round(RGBA[2] * 255))},${RGBA[3]})`;
            CTX.beginPath();
            const A = this.point(points[0][0], points[0][1]);
            for (let i = 1; i < points.length - 1; i++) {
                const B = this.point(points[i][0], points[i][1]),
                    C = this.point(points[i + 1][0], points[i + 1][1]);
                CTX.moveTo(A[0], A[1]);
                CTX.lineTo(B[0], B[1]);
                CTX.lineTo(C[0], C[1]);
                CTX.closePath();
            }
            CTX.fill();
        } finally {
            CTX.globalAlpha = OLD_ALPHA;
        }
    }
    poly(points, paint) {
        this._paint(points, paint);
    }
    tri(x1, y1, x2, y2, x3, y3, paint) {
        this.poly(
            [
                [x1, y1],
                [x2, y2],
                [x3, y3],
            ],
            paint,
        );
    }
    quad(x1, y1, x2, y2, x3, y3, x4, y4, paint) {
        this.poly(
            [
                [x1, y1],
                [x2, y2],
                [x3, y3],
                [x4, y4],
            ],
            paint,
        );
    }
    regularPolygon(x, y, radius, paint, sides = 10, rotation = 0) {
        if (sides < 3 || radius <= 0) {
            return;
        }
        this.poly(
            VectorContextRules.unitDirections(sides, rotation).map((p) => [x + p[0] * radius, y + p[1] * radius]),
            paint,
        );
    }
    ellipse(x, y, radiusX, radiusY, paint, segments = 24, rotation = 0) {
        if (segments < 3 || radiusX <= 0 || radiusY <= 0) {
            return;
        }
        const COS = Math.cos(rotation),
            SIN = Math.sin(rotation);
        this.poly(
            VectorContextRules.unitDirections(segments, 0).map((p) => {
                const PX = p[0] * radiusX,
                    PY = p[1] * radiusY;
                return [x + PX * COS - PY * SIN, y + PX * SIN + PY * COS];
            }),
            paint,
        );
    }
    box(centerX, centerY, width, height, paint, angle = 0) {
        const HALF_W = width / 2,
            HALF_H = height / 2,
            COS = Math.cos(angle),
            SIN = Math.sin(angle),
            CORNER = (dx, dy) => [centerX + dx * COS - dy * SIN, centerY + dx * SIN + dy * COS];
        this.poly(
            [CORNER(-HALF_W, -HALF_H), CORNER(HALF_W, -HALF_H), CORNER(HALF_W, HALF_H), CORNER(-HALF_W, HALF_H)],
            paint,
        );
    }
    circle(x, y, radius, paint, segments = 10) {
        this.regularPolygon(x, y, radius, paint, segments, 0);
    }
    hex(x, y, radius, paint) {
        this.regularPolygon(x, y, radius, paint, 6, Math.PI / 6);
    }
    line(x0, y0, x1, y1, width, paint) {
        const DX = x1 - x0,
            DY = y1 - y0,
            LENGTH = Math.hypot(DX, DY) || 1,
            NX = ((-DY / LENGTH) * width) / 2,
            NY = ((DX / LENGTH) * width) / 2;
        this.quad(x0 + NX, y0 + NY, x1 + NX, y1 + NY, x1 - NX, y1 - NY, x0 - NX, y0 - NY, paint);
    }
    fan(points, paint) {
        this.poly(points, paint);
    }
}
const PRIMITIVE_DIRECTIONS = new Map();
