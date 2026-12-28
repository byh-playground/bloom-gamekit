import { validateCompiledAsset } from './schema.js';
import { acquireVectorAsset, rejectUnknownOptions } from './runtime.js';
import { packPaintRegions } from '../rendering/paint-regions.js';

class SpriteAtlasRules {
    static now() {
        return globalThis.performance?.now?.() ?? null;
    }

    static sampleFrames(clip, interval) {
        const COUNT = Math.ceil(clip.durationMs / interval);
        if (!Number.isSafeInteger(COUNT) || COUNT < 1 || COUNT > MAX_FRAMES) {
            return null;
        }
        return Array.from({ length: COUNT }, (_, index) => {
            const START = index * interval,
                DURATION = Math.min(interval, clip.durationMs - START);
            return {
                timeMs: clip.loop === 'once' && index === COUNT - 1 ? clip.durationMs : START + DURATION / 2,
                durationMs: DURATION,
            };
        });
    }

    static sampledBounds(actor, geometry, samples) {
        const VERTICES = geometry.vertices;
        let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
        for (const SAMPLE of samples) {
            actor.seek(SAMPLE.timeMs);
            const POSES = actor.partPoses();
            for (let offset = 0; offset < VERTICES.length; offset += 11) {
                const POSE = POSES[VERTICES[offset + 10]];
                if (!POSE.visible || POSE.opacity <= 0) {
                    continue;
                }
                const X =
                        VERTICES[offset] + VERTICES[offset + 6] * POSE.morph[0] + VERTICES[offset + 8] * POSE.morph[1],
                    Y =
                        VERTICES[offset + 1] +
                        VERTICES[offset + 7] * POSE.morph[0] +
                        VERTICES[offset + 9] * POSE.morph[1],
                    M = POSE.transform,
                    TX = M[0] * X + M[2] * Y + M[4],
                    TY = M[1] * X + M[3] * Y + M[5];
                minX = Math.min(minX, TX);
                minY = Math.min(minY, TY);
                maxX = Math.max(maxX, TX);
                maxY = Math.max(maxY, TY);
            }
        }
        return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
    }

    static packFrames(count, tileWidth, tileHeight, maxWidth, maxHeight) {
        if (tileWidth > maxWidth || tileHeight > maxHeight) {
            return null;
        }
        let best = null;
        for (let columns = 1; columns <= count && columns * tileWidth <= maxWidth; columns++) {
            const ROWS = Math.ceil(count / columns),
                WIDTH = columns * tileWidth,
                HEIGHT = ROWS * tileHeight,
                BYTES = WIDTH * HEIGHT * 4;
            if (HEIGHT > maxHeight || (best && BYTES >= best.bytes)) {
                continue;
            }
            best = { columns, width: WIDTH, height: HEIGHT, bytes: BYTES };
        }
        return best;
    }

    static spriteDefinition(clipName, clip, samples, packed, contentWidth, contentHeight, padding, bounds, ppu) {
        const FRAMES = samples.map((sample, index) => ({
            x: (index % packed.columns) * (contentWidth + padding * 2) + padding,
            y: Math.floor(index / packed.columns) * (contentHeight + padding * 2) + padding,
            width: contentWidth,
            height: contentHeight,
            durationMs: sample.durationMs,
            sourceX: 0,
            sourceY: 0,
            sourceWidth: contentWidth,
            sourceHeight: contentHeight,
            pivotX: -bounds.minX * ppu,
            pivotY: -bounds.minY * ppu,
            gutter: padding,
        }));
        const ORDER = FRAMES.map((_, index) => index);
        if (clip.loop === 'alternate') {
            ORDER.push(...ORDER.slice().reverse());
        }
        return Object.freeze({
            textureOrigin: 'bottom-left',
            sourceWidth: contentWidth,
            sourceHeight: contentHeight,
            gutter: padding,
            frames: Object.freeze(FRAMES.map((frame) => Object.freeze(frame))),
            clips: Object.freeze({
                [clipName]: Object.freeze({
                    frames: Object.freeze(ORDER),
                    loop: clip.loop === 'once' ? 'once' : 'loop',
                }),
            }),
        });
    }

    /**
     * Samples one authored clip at bake time; shares the context's GPU resources for `compiledAsset` and owns a
     * ref-counted bake into one region of the device's shared texture atlas. Play it with
     * createSpriteAnimation(context, atlas.region, atlas.definition).
     */
    static createVectorSpriteAtlas(context, compiledAsset, options = {}) {
        const { asset: ASSET, release: RELEASE } = acquireVectorAsset(context, compiledAsset);
        try {
            return bakeSpriteAtlas(context, ASSET, RELEASE, compiledAsset, options);
        } catch (error) {
            RELEASE();
            throw error;
        }
    }
}
const CREATE_VECTOR_SPRITE_ATLAS = SpriteAtlasRules.createVectorSpriteAtlas;
export { CREATE_VECTOR_SPRITE_ATLAS as createVectorSpriteAtlas };
const CACHE = new WeakMap();
const MAX_FRAMES = 512;

function bakeSpriteAtlas(context, asset, release, compiledAsset, ...args) {
    return new SpriteAtlas().open(context, asset, release, compiledAsset, ...args);
}
class SpriteAtlas {
    #asset;
    #release;
    #clip;
    #expression;
    #sampleIntervalMs;
    #pixelsPerUnit;
    #supersample;
    #device;
    #meshes;
    #workingFactor;
    #capturedPaint;
    #key;
    #atlas;
    #cached;
    #record;
    #disposed;
    open(
        context,
        asset,
        release,
        compiledAsset,
        {
            clip,
            expression = compiledAsset?.metadata?.defaultExpression,
            sampleIntervalMs = 100,
            pixelsPerUnit = 1,
            padding = 2,
            paintRegions = null,
            supersample = 1,
            ...unknownOptions
        } = {},
    ) {
        const OWNER = this;
        this.#asset = asset;
        this.#release = release;
        this.#clip = clip;
        this.#expression = expression;
        this.#sampleIntervalMs = sampleIntervalMs;
        this.#pixelsPerUnit = pixelsPerUnit;
        this.#supersample = supersample;

        rejectUnknownOptions(unknownOptions);
        validateCompiledAsset(compiledAsset);
        this.#device = context.device;
        this.#meshes = context.meshRenderer;
        const GEOMETRY = compiledAsset.geometry;
        if (
            !context.drawQuads ||
            !this.#device?.createRenderTarget ||
            !this.#device?.blitRenderTarget ||
            !this.#device?.createTextureLayerTarget ||
            !this.#device?.bindRenderTarget ||
            !this.#device?.unbindRenderTarget
        ) {
            throw new TypeError('A VectorContext is required');
        }
        if (
            !Object.hasOwn(compiledAsset.metadata.clips, this.#clip) ||
            !Object.hasOwn(compiledAsset.metadata.expressions, this.#expression)
        ) {
            throw new TypeError('Known authored clip and expression required');
        }
        if (
            !Number.isFinite(this.#sampleIntervalMs) ||
            this.#sampleIntervalMs <= 0 ||
            !Number.isFinite(this.#pixelsPerUnit) ||
            this.#pixelsPerUnit <= 0 ||
            !Number.isSafeInteger(padding) ||
            padding < 1
        ) {
            throw new TypeError('Finite positive sample interval, pixel scale and padding required');
        }
        if (![1, 2, 4].includes(this.#supersample)) {
            throw new RangeError('Sprite bake supersample must be 1, 2 or 4');
        }
        // Includes the persistent image and simultaneously live preparation targets.
        this.#workingFactor = this.#supersample === 1 ? 1 : this.#supersample === 2 ? 5 : 21;
        // Capture and validate named RGB values before caching; caller mutation must
        // never recolour a later bake or its context-restoration bake.
        const PAINT_NAMES = GEOMETRY.paintRegions?.names ?? [];
        const PAINT = packPaintRegions(PAINT_NAMES, paintRegions, new Float32Array((PAINT_NAMES.length + 1) * 4));
        this.#capturedPaint = Object.fromEntries(
            PAINT_NAMES.flatMap((name, index) => {
                const AT = (index + 1) * 4;
                return PAINT[AT + 3] ? [[name, Array.from(PAINT.subarray(AT, AT + 3))]] : [];
            }),
        );
        this.#key = JSON.stringify([
            this.#clip,
            this.#expression,
            this.#sampleIntervalMs,
            this.#pixelsPerUnit,
            padding,
            Array.from(PAINT),
            this.#supersample,
        ]);
        this.#atlas = this.#device.textureAtlas;
        this.#cached = CACHE.get(this.#asset);
        if (!this.#cached) {
            this.#cached = new Map();
            CACHE.set(this.#asset, this.#cached);
        }
        this.#record = this.#cached.get(this.#key);
        if (!this.#record) {
            const DEFINITION = compiledAsset.metadata.clips[this.#clip];
            let reason = null;
            if (GEOMETRY.materials) {
                reason = 'shaderSurfaces';
            } else if (GEOMETRY.morphCount && compiledAsset.metadata.styles?.some((style) => style.kind === 'sketch')) {
                reason = 'timeDependentMorph';
            } else if (GEOMETRY.nonScalingStroke) {
                reason = 'nonScalingStroke';
            } else if (!this.#asset.mesh) {
                reason = 'sourceMeshUnavailable';
            }
            const SAMPLES = reason ? null : SpriteAtlasRules.sampleFrames(DEFINITION, this.#sampleIntervalMs);
            if (!reason && !SAMPLES) {
                reason = 'frameLimit';
            }
            const ACTOR = reason ? null : this.#asset.createActor({ clip: this.#clip, startedAtMs: 0 });
            if (ACTOR && this.#expression !== compiledAsset.metadata.defaultExpression) {
                ACTOR.setExpression(this.#expression);
            }
            const BOUNDS = ACTOR ? SpriteAtlasRules.sampledBounds(ACTOR, GEOMETRY, SAMPLES) : null;
            if (!reason && !BOUNDS) {
                reason = 'emptyFrames';
            }
            const CONTENT_WIDTH = BOUNDS
                    ? Math.max(1, Math.ceil((BOUNDS.maxX - BOUNDS.minX) * this.#pixelsPerUnit))
                    : 0,
                CONTENT_HEIGHT = BOUNDS ? Math.max(1, Math.ceil((BOUNDS.maxY - BOUNDS.minY) * this.#pixelsPerUnit)) : 0,
                TILE_WIDTH = CONTENT_WIDTH + padding * 2,
                TILE_HEIGHT = CONTENT_HEIGHT + padding * 2;
            const PACKED = reason
                ? null
                : SpriteAtlasRules.packFrames(
                      SAMPLES.length,
                      TILE_WIDTH,
                      TILE_HEIGHT,
                      Math.min(
                          this.#atlas.width - this.#atlas.gutter * 2,
                          Math.floor(this.#device.maxTextureSize / this.#supersample),
                      ),
                      Math.min(
                          this.#atlas.height - this.#atlas.gutter * 2,
                          Math.floor(this.#device.maxTextureSize / this.#supersample),
                      ),
                  );
            if (!reason && !PACKED) {
                reason = 'atlasLimit';
            }
            let region = null;
            if (!reason) {
                try {
                    region = this.#atlas.allocate(PACKED.width, PACKED.height);
                } catch (error) {
                    if (!(error instanceof RangeError)) {
                        throw error;
                    }
                    reason = 'atlasLimit';
                }
            }
            if (reason) {
                ACTOR?.dispose();
            }
            this.#record = {
                key: this.#key,
                refs: 0,
                reason,
                lastError: null,
                actor: reason ? null : ACTOR,
                samples: SAMPLES,
                bounds: BOUNDS,
                packed: PACKED,
                definition: reason
                    ? null
                    : SpriteAtlasRules.spriteDefinition(
                          this.#clip,
                          DEFINITION,
                          SAMPLES,
                          PACKED,
                          CONTENT_WIDTH,
                          CONTENT_HEIGHT,
                          padding,
                          BOUNDS,
                          this.#pixelsPerUnit,
                      ),
                region,
                target: null,
                bakedRestores: -1,
                failedFrame: -1,
                failedRestores: -1,
                bakeCount: 0,
                bakeCpuMs: 0,
            };
            this.#cached.set(this.#key, this.#record);
        }
        this.#record.refs++;
        this.#disposed = false;

        return Object.freeze({
            bake: this.#bake,
            dispose: this.#dispose,
            /** The shared-atlas region holding the baked frames; pass it to createSpriteAnimation. */
            get region() {
                return OWNER.#disposed || !OWNER.#record.target ? null : OWNER.#record.region;
            },
            get definition() {
                return OWNER.#disposed ? null : OWNER.#record.definition;
            },
            get stats() {
                return {
                    disposed: OWNER.#disposed,
                    reason: OWNER.#record.reason ?? (OWNER.#record.lastError ? 'bakeFailed' : null),
                    lastError: OWNER.#record.lastError,
                    cacheKey: OWNER.#key,
                    refCount: OWNER.#record.refs,
                    clip: OWNER.#clip,
                    expression: OWNER.#expression,
                    pixelsPerUnit: OWNER.#pixelsPerUnit,
                    supersample: OWNER.#supersample,
                    bakeWorkingBytes: (OWNER.#record.packed?.bytes ?? 0) * OWNER.#workingFactor,
                    sampleIntervalMs: OWNER.#sampleIntervalMs,
                    sampleTimesMs: OWNER.#record.samples?.map((sample) => sample.timeMs) ?? [],
                    sampleDurationsMs: OWNER.#record.samples?.map((sample) => sample.durationMs) ?? [],
                    sampledDurationMs: OWNER.#record.samples?.reduce((sum, sample) => sum + sample.durationMs, 0) ?? 0,
                    frameCount: OWNER.#record.samples?.length ?? 0,
                    atlasWidth: OWNER.#record.packed?.width ?? 0,
                    atlasHeight: OWNER.#record.packed?.height ?? 0,
                    // Planned RGBA capacity; allocatedBytes tracks the live shared texture.
                    atlasBytes: OWNER.#record.packed?.bytes ?? 0,
                    allocatedBytes: !OWNER.#disposed && OWNER.#record.target ? (OWNER.#record.packed?.bytes ?? 0) : 0,
                    bakeCount: OWNER.#record.bakeCount,
                    bakeCpuMs: OWNER.#record.bakeCpuMs,
                    baked: Boolean(
                        !OWNER.#disposed &&
                        !OWNER.#asset.disposed &&
                        OWNER.#record.target &&
                        OWNER.#record.bakedRestores === (OWNER.#device.stats.restores ?? 0),
                    ),
                };
            },
        });
    }
    #bake = () => {
        if (this.#disposed || this.#asset.disposed) {
            throw new Error('Vector sprite atlas or source asset is disposed');
        }
        if (this.#record.reason) {
            return { backend: 'vector', reason: this.#record.reason };
        }
        if (!this.#device.active || this.#device.state !== 'ready') {
            return { backend: 'vector', reason: 'frameUnavailable' };
        }
        const RESTORES = this.#device.stats.restores ?? 0;
        if (
            this.#record.target &&
            this.#record.bakedRestores === RESTORES &&
            this.#device.isRenderTargetAvailable(this.#record.target)
        ) {
            return { backend: 'sprite', reason: null };
        }
        if (this.#record.failedFrame === this.#device.stats.frame && this.#record.failedRestores === RESTORES) {
            return { backend: 'vector', reason: 'bakeFailed' };
        }
        const START = SpriteAtlasRules.now();
        let boundTarget = null;
        const TRANSIENTS = new Set();
        try {
            this.#device.flushBatchers('spriteAtlasBakeBoundary');
            if (this.#record.target && !this.#device.isRenderTargetAvailable(this.#record.target)) {
                this.#device.deleteRenderTarget(this.#record.target);
                this.#record.target = null;
            }
            const REGION = this.#record.region;
            this.#record.target ??= this.#device.createTextureLayerTarget(this.#atlas.texture, REGION.layer);
            let source = this.#record.target;
            if (this.#supersample > 1) {
                source = this.#device.createRenderTarget(
                    this.#record.packed.width * this.#supersample,
                    this.#record.packed.height * this.#supersample,
                    {
                        format: 'rgba',
                        filter: 'linear',
                    },
                );
                TRANSIENTS.add(source);
            } else {
                this.#device.clearTextureRegion(
                    this.#atlas.texture,
                    REGION.layer,
                    REGION.paddedX,
                    REGION.paddedY,
                    REGION.width + this.#atlas.gutter * 2,
                    REGION.height + this.#atlas.gutter * 2,
                );
            }
            this.#device.bindRenderTarget(source);
            boundTarget = source;
            if (this.#supersample > 1) {
                this.#device.clear({ color: [0, 0, 0, 0] });
            }
            const { minX: MIN_X, minY: MIN_Y } = this.#record.bounds;
            // Without supersampling the samples land straight in the layer: the region's top edge sits `top` pixels
            // below the layer's top edge because rendered rows run bottom-up. Otherwise the source target is region-sized.
            const DIRECT = this.#supersample === 1,
                BAKE_WIDTH = DIRECT ? this.#atlas.width : this.#record.packed.width,
                BAKE_HEIGHT = DIRECT ? this.#atlas.height : this.#record.packed.height,
                ORIGIN_X = DIRECT ? REGION.x : 0,
                ORIGIN_Y = DIRECT ? this.#atlas.height - (REGION.y + REGION.height) : 0;
            for (let index = 0; index < this.#record.samples.length; index++) {
                const SAMPLE = this.#record.samples[index],
                    FRAME = this.#record.definition.frames[index],
                    TX = ORIGIN_X + FRAME.x - this.#pixelsPerUnit * MIN_X,
                    TY = ORIGIN_Y + FRAME.y - this.#pixelsPerUnit * MIN_Y;
                this.#record.actor.seek(SAMPLE.timeMs);
                this.#record.actor.draw({
                    paintRegions: this.#capturedPaint,
                    projection: [
                        (2 * this.#pixelsPerUnit) / BAKE_WIDTH,
                        0,
                        0,
                        0,
                        (-2 * this.#pixelsPerUnit) / BAKE_HEIGHT,
                        0,
                        (2 * TX) / BAKE_WIDTH - 1,
                        1 - (2 * TY) / BAKE_HEIGHT,
                        1,
                    ],
                });
                // One actor reuses one pose row; dispatch before seeking the next sampled time.
                this.#meshes.flush('spriteAtlasSample');
            }
            this.#device.unbindRenderTarget(source);
            boundTarget = null;
            // Each 2:1 linear blit averages exactly a 2x2 texel footprint. A single 4:1 bilinear
            // resize would skip samples and retain aliasing.
            for (let scale = this.#supersample / 2; this.#supersample > 1 && scale >= 1; scale /= 2) {
                if (scale === 1) {
                    this.#device.blitRenderTarget(source, this.#record.target, {
                        x: REGION.x,
                        y: REGION.y,
                        width: this.#record.packed.width,
                        height: this.#record.packed.height,
                    });
                    break;
                }
                const TARGET = this.#device.createRenderTarget(
                    this.#record.packed.width * scale,
                    this.#record.packed.height * scale,
                    {
                        format: 'rgba',
                        filter: 'linear',
                    },
                );
                TRANSIENTS.add(TARGET);
                this.#device.blitRenderTarget(source, TARGET);
                this.#device.deleteRenderTarget(source);
                TRANSIENTS.delete(source);
                source = TARGET;
            }
            this.#record.bakedRestores = RESTORES;
            this.#record.bakeCount++;
            if (START !== null) {
                this.#record.bakeCpuMs += SpriteAtlasRules.now() - START;
            }
            this.#record.lastError = null;
            return { backend: 'sprite', reason: null };
        } catch (error) {
            if (boundTarget) {
                this.#meshes.discard();
                try {
                    this.#device.unbindRenderTarget(boundTarget);
                } catch {
                    // Context loss can prevent restoring a framebuffer binding.
                }
            }
            try {
                if (this.#record.target) {
                    this.#device.deleteRenderTarget(this.#record.target);
                    this.#record.target = null;
                }
            } catch {
                // Keep the original bake failure as the diagnostic.
            }
            this.#record.bakedRestores = -1;
            this.#record.failedFrame = this.#device.stats.frame;
            this.#record.failedRestores = this.#device.stats.restores ?? 0;
            this.#record.lastError = error.message;
            return { backend: 'vector', reason: 'bakeFailed' };
        } finally {
            for (const TARGET of TRANSIENTS) {
                this.#device.deleteRenderTarget(TARGET);
            }
        }
    };
    #dispose = () => {
        if (this.#disposed) {
            return false;
        }
        this.#disposed = true;
        this.#record.refs--;
        if (this.#record.refs === 0) {
            try {
                if (this.#device.state === 'ready' && this.#device.active) {
                    this.#device.flushBatchers('spriteAtlasDispose');
                }
                if (this.#record.target) {
                    this.#device.deleteRenderTarget(this.#record.target);
                    this.#record.target = null;
                }
            } finally {
                if (this.#record.region && this.#device.state === 'ready') {
                    this.#atlas.release(this.#record.region);
                }
                this.#record.actor?.dispose();
                this.#cached.delete(this.#key);
                if (this.#cached.size === 0) {
                    CACHE.delete(this.#asset);
                }
            }
        }
        (0, this.#release)();
        return true;
    };
}
