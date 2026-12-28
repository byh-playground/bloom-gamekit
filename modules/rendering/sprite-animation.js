/**
 * Frame clips over one region of the device's shared texture atlas; the region stays owned by the caller.
 * Frame x/y/width/height are top-left pixel coordinates inside the region's content rectangle.
 * sourceX/Y and sourceWidth/Height describe the trimmed image in its untrimmed
 * viewport; pivotX/Y are viewport pixels, defaulting to the top-left origin.
 * gutter is transparent padding OUTSIDE the frame rect and only validates region
 * bounds: UVs span the full content rect, without a half-texel shrink.
 * textureOrigin defaults to top-left for uploaded DOM sheets. Select
 * bottom-left for raw pixel data or GPU render targets whose first row is bottom.
 * Draws join the context's vector stream (VectorContext.drawQuads), so every sprite of any region shares
 * one draw with the shapes and text of the same blend and clip state.
 *
 * An actor's timeMs is an absolute caller clock. Before startedAtMs it displays
 * the first frame. Loop clips wrap at their total duration; once clips hold their
 * final frame. seek(elapsedMs,timeMs) scrubs the clip at an absolute clock point;
 * pausing and rate changes anchor to that same clock without a phase jump.
 */
const EMPTY_OPTIONS = Object.freeze({});
export function createSpriteAnimation(context, region, definition) {
    return new SpriteAnimation(context, region, definition);
}
class SpriteAnimation {
    #context;
    #region;
    #frames;
    #frameRects;
    #clips;
    #actorCount = 0;
    #frameCount;
    #clipCount;
    #disposed = false;
    constructor(context, region, definition) {
        this.#context = context;
        this.#region = region;

        if (!this.#context?.drawQuads || !this.#context?.device?.textureAtlas) {
            throw new TypeError('A VectorContext is required');
        }
        if (
            !this.#region?.atlas?.regions?.has(this.#region) ||
            this.#region.atlas !== this.#context.device.textureAtlas
        ) {
            throw new TypeError('A live region of the device texture atlas is required');
        }
        const ATLAS_WIDTH = this.#region.atlas.width;
        const ATLAS_HEIGHT = this.#region.atlas.height;
        const REGION_WIDTH = this.#region.width;
        const REGION_HEIGHT = this.#region.height;
        const INPUT_FRAMES = definition?.frames;
        const INPUT_CLIPS = definition?.clips;
        const TEXTURE_ORIGIN = definition?.textureOrigin ?? 'top-left';
        if (TEXTURE_ORIGIN !== 'top-left' && TEXTURE_ORIGIN !== 'bottom-left') {
            throw new TypeError('textureOrigin must be top-left or bottom-left');
        }
        if (!Array.isArray(INPUT_FRAMES) || INPUT_FRAMES.length < 1 || INPUT_FRAMES.length > 4096) {
            throw new RangeError('Sprite animation requires 1..4096 atlas frames');
        }
        if (!INPUT_CLIPS || typeof INPUT_CLIPS !== 'object' || Array.isArray(INPUT_CLIPS)) {
            throw new TypeError('Named sprite clips are required');
        }
        this.#frames = [];
        this.#frameRects = [];

        for (let index = 0; index < INPUT_FRAMES.length; index++) {
            const FRAME = INPUT_FRAMES[index];
            const X = FRAME?.x;
            const Y = FRAME?.y;
            const WIDTH = FRAME?.width;
            const HEIGHT = FRAME?.height;
            const GUTTER = FRAME?.gutter ?? definition.gutter ?? 0;
            const SOURCE_WIDTH = FRAME?.sourceWidth ?? definition.sourceWidth ?? WIDTH;
            const SOURCE_HEIGHT = FRAME?.sourceHeight ?? definition.sourceHeight ?? HEIGHT;
            const SOURCE_X = FRAME?.sourceX ?? 0;
            const SOURCE_Y = FRAME?.sourceY ?? 0;
            const PIVOT_X = FRAME?.pivotX ?? definition.pivotX ?? 0;
            const PIVOT_Y = FRAME?.pivotY ?? definition.pivotY ?? 0;
            const DURATION_MS = FRAME?.durationMs;
            for (const [NAME, VALUE, MINIMUM] of [
                ['frame x', X, 0],
                ['frame y', Y, 0],
                ['frame width', WIDTH, 1],
                ['frame height', HEIGHT, 1],
                ['frame gutter', GUTTER, 0],
                ['source width', SOURCE_WIDTH, 1],
                ['source height', SOURCE_HEIGHT, 1],
                ['source x', SOURCE_X, 0],
                ['source y', SOURCE_Y, 0],
            ]) {
                SpriteAnimation.#integer(VALUE, NAME, MINIMUM);
            }
            if (
                X - GUTTER < 0 ||
                Y - GUTTER < 0 ||
                X + WIDTH + GUTTER > REGION_WIDTH ||
                Y + HEIGHT + GUTTER > REGION_HEIGHT ||
                SOURCE_X + WIDTH > SOURCE_WIDTH ||
                SOURCE_Y + HEIGHT > SOURCE_HEIGHT
            ) {
                throw new RangeError('Sprite frame, its gutter, or its trim exceeds its region/source viewport');
            }
            if (!Number.isFinite(PIVOT_X) || !Number.isFinite(PIVOT_Y)) {
                throw new TypeError('Sprite pivot coordinates must be finite');
            }
            if (!Number.isFinite(DURATION_MS) || DURATION_MS <= 0 || DURATION_MS > 1_000_000_000) {
                throw new RangeError('Sprite frame durationMs must be positive and at most 1,000,000,000');
            }
            const LEFT = SOURCE_X - PIVOT_X;
            const TOP = SOURCE_Y - PIVOT_Y;
            // Rendered content is stored upside down: its first row is the region's bottom texture row.
            const BOTTOM_UP = TEXTURE_ORIGIN === 'bottom-left';
            const U0 = (this.#region.x + X) / ATLAS_WIDTH;
            const V0 = BOTTOM_UP
                ? (this.#region.y + REGION_HEIGHT - Y) / ATLAS_HEIGHT
                : (this.#region.y + Y) / ATLAS_HEIGHT;
            const V_HEIGHT = (BOTTOM_UP ? -HEIGHT : HEIGHT) / ATLAS_HEIGHT;
            this.#frameRects.push(
                Object.freeze({
                    localRect: Float32Array.of(LEFT, TOP, WIDTH, HEIGHT),
                    uvRect: Float32Array.of(U0, V0, WIDTH / ATLAS_WIDTH, V_HEIGHT),
                }),
            );
            this.#frames.push(
                Object.freeze({
                    index,
                    x: X,
                    y: Y,
                    width: WIDTH,
                    height: HEIGHT,
                    sourceX: SOURCE_X,
                    sourceY: SOURCE_Y,
                    sourceWidth: SOURCE_WIDTH,
                    sourceHeight: SOURCE_HEIGHT,
                    pivotX: PIVOT_X,
                    pivotY: PIVOT_Y,
                    gutter: GUTTER,
                    durationMs: DURATION_MS,
                }),
            );
        }
        this.#clips = new Map();
        for (const [NAME, INPUT] of Object.entries(INPUT_CLIPS)) {
            if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(NAME) || !INPUT || typeof INPUT !== 'object') {
                throw new TypeError('Valid named sprite clips are required');
            }
            if (!Array.isArray(INPUT.frames) || !INPUT.frames.length || INPUT.frames.length > 4096) {
                throw new RangeError('A sprite clip must reference 1..4096 frames');
            }
            const LOOP = INPUT.loop ?? 'loop';
            if (LOOP !== 'loop' && LOOP !== 'once') {
                throw new TypeError('Sprite clip loop must be loop or once');
            }
            let durationMs = 0;
            // The validated frame set fits in 12 bits. Preserve cumulative JS number boundaries.
            const INDICES = new Uint16Array(INPUT.frames.length);
            const ENDS = new Float64Array(INDICES.length);
            let uniform = true;
            for (let slot = 0; slot < INDICES.length; slot++) {
                const INDEX = INPUT.frames[slot];
                SpriteAnimation.#integer(INDEX, 'clip frame index');
                if (INDEX >= this.#frames.length) {
                    throw new RangeError('Clip frame index exceeds atlas frame count');
                }
                INDICES[slot] = INDEX;
                const STEP = this.#frames[INDEX].durationMs;
                if (slot && STEP !== ENDS[0]) {
                    uniform = false;
                }
                durationMs += STEP;
                if (!Number.isFinite(durationMs) || durationMs > Number.MAX_SAFE_INTEGER) {
                    throw new RangeError('Sprite clip duration exceeds safe milliseconds');
                }
                ENDS[slot] = durationMs;
            }
            this.#clips.set(
                NAME,
                Object.freeze({
                    name: NAME,
                    frames: INDICES,
                    ends: ENDS,
                    step: uniform ? ENDS[0] : 0,
                    loop: LOOP,
                    durationMs,
                }),
            );
        }
        if (!this.#clips.size) {
            throw new TypeError('At least one sprite clip is required');
        }
        this.#frameCount = this.#frames.length;
        this.#clipCount = this.#clips.size;
        Object.freeze(this);
    }
    static #integer(value, name, minimum = 0) {
        if (!Number.isSafeInteger(value) || value < minimum) {
            throw new TypeError(`${name} must be an integer >= ${minimum}`);
        }
    }
    #ready() {
        if (this.#disposed) {
            throw new Error('Sprite animation disposed');
        }
    }
    #getClip(name) {
        const CLIP = this.#clips.get(name);
        if (!CLIP) {
            throw new TypeError('Known sprite clip required');
        }
        return CLIP;
    }
    static #clock(value) {
        if (!Number.isFinite(value)) {
            throw new TypeError('Finite absolute timeMs required');
        }
    }

    createActor = ({ clip = this.#clips.keys().next().value, startedAtMs = 0, rate = 1 } = EMPTY_OPTIONS) => {
        this.#ready();
        SpriteAnimation.#clock(startedAtMs);
        if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) {
            throw new RangeError('Sprite playback rate must be in (0,1000]');
        }
        const ACTOR = new SpriteAnimation.#Actor(this, this.#getClip(clip), startedAtMs, rate);
        this.#actorCount++;
        return ACTOR;
    };

    // This private class shares the atlas and clip tables without publishing mutable typed arrays.
    static #Actor = class SpriteActor {
        #animation;
        #selectedClip;
        #anchorMs;
        #offsetMs = 0;
        #playbackRate;
        #paused = false;
        #sample = { clip: '', frameIndex: 0, frame: null, elapsedMs: 0, finished: false };
        #quads;
        constructor(animation, clip, startedAtMs, rate) {
            this.#animation = animation;
            this.#selectedClip = clip;
            this.#anchorMs = startedAtMs;
            this.#playbackRate = rate;
            this.#quads = {
                uvRects: null,
                localRects: null,
                layer: animation.#region.layer,
                filter: animation.#region.filter,
                matrix: undefined,
                color: undefined,
                alpha: undefined,
                whiteFlash: undefined,
                forceColor: undefined,
                depthWriteAlphaThreshold: undefined,
                parts: undefined,
                pose: undefined,
            };

            Object.freeze(this);
        }
        #actorReady() {
            if (!this.#animation) {
                throw new Error('Sprite actor disposed');
            }
            this.#animation.#ready();
        }
        #elapsed(timeMs) {
            this.#actorReady();
            SpriteAnimation.#clock(timeMs);
            const VALUE = Math.max(
                0,
                this.#offsetMs + (this.#paused ? 0 : (timeMs - this.#anchorMs) * this.#playbackRate),
            );
            if (!Number.isFinite(VALUE)) {
                throw new RangeError('Sprite elapsed time exceeds finite milliseconds');
            }
            return VALUE;
        }
        static #slot(clip, time) {
            const ENDS = clip.ends;
            let last = ENDS.length - 1;
            if (clip.step) {
                // Fractional steps accumulate rounding. Trust the stored boundary on either side of the estimate.
                const SLOT = Math.min(last, Math.floor(time / clip.step));
                if (SLOT && time < ENDS[SLOT - 1]) {
                    return SLOT - 1;
                }
                return SLOT < last && time >= ENDS[SLOT] ? SLOT + 1 : SLOT;
            }
            let first = 0;
            while (first < last) {
                const MID = (first + last) >>> 1;
                if (time < ENDS[MID]) {
                    last = MID;
                } else {
                    first = MID + 1;
                }
            }
            return first;
        }
        /**
         * Writes the frame shown at absolute `timeMs` into `out` (clip, frameIndex, frame, elapsedMs,
         * finished) and returns `out`.
         */
        sampleInto(timeMs, out) {
            if (!out || typeof out !== 'object') {
                throw new TypeError('A sample record to write is required');
            }
            const ELAPSED_MS = this.#elapsed(timeMs);
            const TIME =
                this.#selectedClip.loop === 'loop'
                    ? ELAPSED_MS % this.#selectedClip.durationMs
                    : Math.min(ELAPSED_MS, this.#selectedClip.durationMs);
            const FRAME_INDEX = this.#selectedClip.frames[SpriteActor.#slot(this.#selectedClip, TIME)];
            out.clip = this.#selectedClip.name;
            out.frameIndex = FRAME_INDEX;
            out.frame = this.#animation.#frames[FRAME_INDEX];
            out.elapsedMs = ELAPSED_MS;
            out.finished = this.#selectedClip.loop === 'once' && ELAPSED_MS >= this.#selectedClip.durationMs;
            return out;
        }
        /**
         * options: timeMs, matrix (composed with the context transform), color, alpha, whiteFlash, forceColor,
         * depthWriteAlphaThreshold, parts, pose. Returns this actor's draw sample record, rewritten by the next draw().
         */
        draw(options = EMPTY_OPTIONS) {
            const SAMPLE = this.sampleInto(options.timeMs, this.#sample);
            this.#actorReady();
            const RECTS = this.#animation.#frameRects[SAMPLE.frameIndex];
            const QUADS = this.#quads;
            QUADS.uvRects = RECTS.uvRect;
            QUADS.localRects = RECTS.localRect;
            QUADS.matrix = options.matrix;
            QUADS.color = options.color;
            QUADS.alpha = options.alpha;
            QUADS.whiteFlash = options.whiteFlash;
            QUADS.forceColor = options.forceColor;
            QUADS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
            QUADS.parts = options.parts;
            QUADS.pose = options.pose;
            try {
                this.#animation.#context.drawQuads(QUADS);
            } finally {
                QUADS.matrix = QUADS.color = QUADS.parts = QUADS.pose = undefined;
            }
            return SAMPLE;
        }
        seek(elapsedMs, timeMs) {
            this.#actorReady();
            SpriteAnimation.#clock(elapsedMs);
            SpriteAnimation.#clock(timeMs);
            if (elapsedMs < 0) {
                throw new RangeError('Sprite seek elapsedMs must be nonnegative');
            }
            this.#offsetMs = elapsedMs;
            this.#anchorMs = timeMs;
            return this;
        }
        setPaused(value, timeMs) {
            this.#actorReady();
            if (typeof value !== 'boolean') {
                throw new TypeError('Sprite paused state must be boolean');
            }
            const CURRENT = this.#elapsed(timeMs);
            this.#offsetMs = CURRENT;
            this.#anchorMs = timeMs;
            this.#paused = value;
            return this;
        }
        setRate(value, timeMs) {
            this.#actorReady();
            if (!Number.isFinite(value) || value <= 0 || value > 1000) {
                throw new RangeError('Sprite playback rate must be in (0,1000]');
            }
            const CURRENT = this.#elapsed(timeMs);
            this.#offsetMs = CURRENT;
            this.#anchorMs = timeMs;
            this.#playbackRate = value;
            return this;
        }
        setClip(name, timeMs) {
            this.#actorReady();
            SpriteAnimation.#clock(timeMs);
            this.#selectedClip = this.#animation.#getClip(name);
            this.#offsetMs = 0;
            this.#anchorMs = timeMs;
            return this;
        }

        dispose() {
            if (!this.#animation) {
                return false;
            }
            if (!this.#animation.#disposed) {
                this.#animation.#actorCount--;
            }
            this.#animation = this.#selectedClip = this.#sample = this.#quads = null;
            return true;
        }
    };
    stats = () => {
        return Object.freeze({
            frameCount: this.#frameCount,
            clipCount: this.#clipCount,
            actorCount: this.#actorCount,
            retainedBytes: 0,
            textureOwned: false,
        });
    };
    dispose = () => {
        if (this.#disposed) {
            return false;
        }
        this.#disposed = true;
        this.#actorCount = 0;
        this.#context = this.#region = this.#frames = this.#frameRects = null;
        this.#clips.clear();
        return true;
    };
}
