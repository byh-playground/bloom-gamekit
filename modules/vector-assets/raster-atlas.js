import { acquireVectorAsset, rejectUnknownOptions } from './runtime.js';

class RasterAtlasRules {
    static now() {
        return globalThis.performance?.now?.() ?? null;
    }

    static nextPowerOfTwo(value) {
        return 2 ** Math.ceil(Math.log2(value));
    }

    static sourceRuns(geometry) {
        const { vertices: VERTICES, indices: INDICES, partCount: PART_COUNT } = geometry;
        if (!(INDICES instanceof Uint16Array)) {
            return null;
        }
        const RUNS = [];
        for (let offset = 0; offset < INDICES.length; offset += 3) {
            const A = INDICES[offset],
                B = INDICES[offset + 1],
                C = INDICES[offset + 2],
                PART = VERTICES[A * 11 + 10];
            if (
                !Number.isSafeInteger(PART) ||
                PART < 0 ||
                PART >= PART_COUNT ||
                VERTICES[B * 11 + 10] !== PART ||
                VERTICES[C * 11 + 10] !== PART
            ) {
                return null;
            }
            let run = RUNS.at(-1);
            if (!run || run.partIndex !== PART) {
                run = {
                    partIndex: PART,
                    firstIndex: offset,
                    indexCount: 0,
                    minX: Infinity,
                    minY: Infinity,
                    maxX: -Infinity,
                    maxY: -Infinity,
                };
                RUNS.push(run);
            }
            run.indexCount += 3;
            for (const VERTEX of [A, B, C]) {
                const X = VERTICES[VERTEX * 11],
                    Y = VERTICES[VERTEX * 11 + 1];
                run.minX = Math.min(run.minX, X);
                run.minY = Math.min(run.minY, Y);
                run.maxX = Math.max(run.maxX, X);
                run.maxY = Math.max(run.maxY, Y);
            }
        }
        return RUNS;
    }

    static wholeRunExpressions(geometry, runs) {
        const SOURCE = geometry.indices;
        for (const VARIANT of Object.values(geometry.expressionIndices ?? {})) {
            let offset = 0;
            for (const RUN of runs) {
                if (offset + RUN.indexCount > VARIANT.length) {
                    continue;
                }
                let matches = true;
                for (let index = 0; index < RUN.indexCount; index++) {
                    if (VARIANT[offset + index] !== SOURCE[RUN.firstIndex + index]) {
                        matches = false;
                        break;
                    }
                }
                if (matches) {
                    offset += RUN.indexCount;
                }
            }
            if (offset !== VARIANT.length) {
                return false;
            }
        }
        return true;
    }

    static packRuns(runs, maxWidth, maxHeight) {
        const WIDEST = Math.max(...runs.map((run) => run.tileWidth));
        if (WIDEST > maxWidth || runs.some((run) => run.tileHeight > maxHeight)) {
            return null;
        }
        const WIDTHS = new Set([WIDEST, maxWidth]);
        for (let width = RasterAtlasRules.nextPowerOfTwo(WIDEST); width < maxWidth; width *= 2) {
            WIDTHS.add(width);
        }
        let best = null;
        for (const WIDTH of WIDTHS) {
            let x = 0,
                y = 0,
                rowHeight = 0;
            const POSITIONS = [];
            for (const RUN of runs) {
                if (x + RUN.tileWidth > WIDTH) {
                    x = 0;
                    y += rowHeight;
                    rowHeight = 0;
                }
                POSITIONS.push([x, y]);
                x += RUN.tileWidth;
                rowHeight = Math.max(rowHeight, RUN.tileHeight);
            }
            const HEIGHT = y + rowHeight;
            const BYTES = WIDTH * HEIGHT * 4;
            if (HEIGHT > maxHeight || (best && BYTES >= best.bytes)) {
                continue;
            }
            best = { width: WIDTH, height: HEIGHT, bytes: BYTES, positions: POSITIONS };
        }
        return best;
    }

    /**
     * One atlas rectangle per run: the UV rectangle selects the run's tile inside the shared array (rendered content is
     * stored bottom-up, so v runs downward from the region's top texture row) and the local rectangle places it in asset space.
     */
    static runTables(runs, packed, region, pixelsPerUnit, padding) {
        const ATLAS = region.atlas,
            UV_RECTS = new Float32Array(runs.length * 4),
            LOCAL_RECTS = new Float32Array(runs.length * 4),
            PARTS = new Float32Array(runs.length);
        for (let runIndex = 0; runIndex < runs.length; runIndex++) {
            const RUN = runs[runIndex],
                [TILE_X, TILE_Y] = packed.positions[runIndex];
            UV_RECTS.set(
                [
                    (region.x + TILE_X) / ATLAS.width,
                    (region.y + region.height - TILE_Y) / ATLAS.height,
                    RUN.tileWidth / ATLAS.width,
                    -RUN.tileHeight / ATLAS.height,
                ],
                runIndex * 4,
            );
            LOCAL_RECTS.set(
                [
                    RUN.minX - padding / pixelsPerUnit,
                    RUN.minY - padding / pixelsPerUnit,
                    RUN.tileWidth / pixelsPerUnit,
                    RUN.tileHeight / pixelsPerUnit,
                ],
                runIndex * 4,
            );
            PARTS[runIndex] = RUN.partIndex;
        }
        return { uvRects: UV_RECTS, localRects: LOCAL_RECTS, parts: PARTS };
    }

    /**
     * Bakes a compiled SVG into one region of the device's shared texture atlas and draws its actors as atlas
     * rectangles in the context's vector stream, so every baked asset, shape and glyph of one state is one draw.
     * The atlas shares the context's GPU resources for `compiledAsset` and owns its region until `dispose`.
     */
    static createVectorRasterAtlas(context, compiledAsset, options = {}) {
        const { asset: ASSET, release: RELEASE } = acquireVectorAsset(context, compiledAsset);
        try {
            return bakeRasterAtlas(context, ASSET, RELEASE, compiledAsset, options);
        } catch (error) {
            RELEASE();
            throw error;
        }
    }
}
const CREATE_VECTOR_RASTER_ATLAS = RasterAtlasRules.createVectorRasterAtlas;
export { CREATE_VECTOR_RASTER_ATLAS as createVectorRasterAtlas };
const IDENTITY_MATRIX = Object.freeze([1, 0, 0, 1, 0, 0]);

function bakeRasterAtlas(context, asset, release, compiledAsset, ...args) {
    return new RasterAtlas().open(context, asset, release, compiledAsset, ...args);
}
class RasterAtlas {
    #context;
    #asset;
    #release;
    #pixelsPerUnit;
    #padding;
    #device;
    #meshes;
    #atlas;
    #unsupportedReason;
    #runs;
    #bakeScale;
    #packed;
    #region;
    #tables;
    #target;
    #bakedRestores;
    #failedFrame;
    #failedRestores;
    #lastFailure;
    #disposed;
    #bakeCount;
    #bakeCpuMs;
    #rasterDraws;
    #vectorDraws;
    #fallbackReasons;
    open(context, asset, release, compiledAsset, { pixelsPerUnit = 1, padding = 2, ...unknownOptions } = {}) {
        const OWNER = this;
        this.#context = context;
        this.#asset = asset;
        this.#release = release;
        this.#pixelsPerUnit = pixelsPerUnit;
        this.#padding = padding;

        rejectUnknownOptions(unknownOptions);
        this.#device = this.#context.device;
        this.#meshes = this.#context.meshRenderer;
        if (
            !this.#context.drawQuads ||
            !this.#context.drawVectorActor ||
            !this.#device?.createTextureLayerTarget ||
            !this.#device?.blitRenderTarget ||
            !this.#device?.bindRenderTarget ||
            !this.#device?.unbindRenderTarget
        ) {
            throw new TypeError('A VectorContext is required');
        }
        if (
            !Number.isFinite(this.#pixelsPerUnit) ||
            this.#pixelsPerUnit <= 0 ||
            !Number.isSafeInteger(this.#padding) ||
            this.#padding < 1
        ) {
            throw new TypeError('A positive pixel scale and padding are required');
        }
        this.#atlas = this.#device.textureAtlas;
        const GEOMETRY = compiledAsset.geometry;
        this.#unsupportedReason = null;
        if (GEOMETRY.morphCount) {
            this.#unsupportedReason = 'morphTargets';
        } else if (GEOMETRY.materials) {
            this.#unsupportedReason = 'shaderSurfaces';
        } else if (GEOMETRY.nonScalingStroke) {
            this.#unsupportedReason = 'nonScalingStroke';
        }
        this.#runs = this.#unsupportedReason ? [] : RasterAtlasRules.sourceRuns(GEOMETRY);
        if (!this.#unsupportedReason && (!this.#runs || !this.#runs.length)) {
            this.#unsupportedReason = 'partTriangles';
        } else if (!this.#unsupportedReason && !RasterAtlasRules.wholeRunExpressions(GEOMETRY, this.#runs)) {
            this.#unsupportedReason = 'expressionRunSelection';
        }
        if (!this.#unsupportedReason) {
            for (const RUN of this.#runs) {
                RUN.tileWidth = Math.max(1, Math.ceil((RUN.maxX - RUN.minX) * this.#pixelsPerUnit)) + this.#padding * 2;
                RUN.tileHeight =
                    Math.max(1, Math.ceil((RUN.maxY - RUN.minY) * this.#pixelsPerUnit)) + this.#padding * 2;
                if (!Number.isSafeInteger(RUN.tileWidth) || !Number.isSafeInteger(RUN.tileHeight)) {
                    this.#unsupportedReason = 'atlasLimit';
                    break;
                }
            }
        }
        // The offscreen target has no canvas MSAA. Bake at twice the final resolution,
        // then average each 2x2 footprint so triangle edges retain coverage.
        this.#bakeScale = 2;
        this.#packed = this.#unsupportedReason
            ? null
            : RasterAtlasRules.packRuns(
                  this.#runs,
                  Math.min(
                      this.#atlas.width - this.#atlas.gutter * 2,
                      Math.floor(this.#device.maxTextureSize / this.#bakeScale),
                  ),
                  Math.min(
                      this.#atlas.height - this.#atlas.gutter * 2,
                      Math.floor(this.#device.maxTextureSize / this.#bakeScale),
                  ),
              );
        if (!this.#unsupportedReason && !this.#packed) {
            this.#unsupportedReason = 'atlasLimit';
        }
        this.#region = null;
        if (!this.#unsupportedReason) {
            try {
                this.#region = this.#atlas.allocate(this.#packed.width, this.#packed.height);
            } catch (error) {
                if (!(error instanceof RangeError)) {
                    throw error;
                }
                this.#unsupportedReason = 'atlasLimit';
            }
        }
        this.#tables = this.#region
            ? RasterAtlasRules.runTables(this.#runs, this.#packed, this.#region, this.#pixelsPerUnit, this.#padding)
            : null;
        this.#target = null;
        this.#bakedRestores = -1;
        this.#failedFrame = -1;
        this.#failedRestores = -1;
        this.#lastFailure = null;
        this.#disposed = false;
        this.#bakeCount = 0;
        this.#bakeCpuMs = 0;
        this.#rasterDraws = 0;
        this.#vectorDraws = 0;
        this.#fallbackReasons = Object.create(null);

        return Object.freeze({
            bake: this.#bake,
            draw: this.#draw,
            dispose: this.#dispose,
            get stats() {
                return {
                    baked: Boolean(
                        !OWNER.#disposed &&
                        !OWNER.#asset.disposed &&
                        OWNER.#target &&
                        OWNER.#bakedRestores === (OWNER.#device.stats.restores ?? 0),
                    ),
                    disposed: OWNER.#disposed,
                    reason: OWNER.#unsupportedReason ?? (OWNER.#lastFailure ? 'bakeFailed' : null),
                    lastError: OWNER.#lastFailure,
                    layer: OWNER.#region?.layer ?? null,
                    runCount: OWNER.#runs?.length ?? 0,
                    // The packed runs' region of the shared atlas array.
                    atlasWidth: OWNER.#packed?.width ?? 0,
                    atlasHeight: OWNER.#packed?.height ?? 0,
                    atlasBytes: OWNER.#packed?.bytes ?? 0,
                    allocatedBytes: !OWNER.#disposed && OWNER.#target ? (OWNER.#packed?.bytes ?? 0) : 0,
                    bakeCount: OWNER.#bakeCount,
                    bakeCpuMs: OWNER.#bakeCpuMs,
                    rasterDraws: OWNER.#rasterDraws,
                    vectorDraws: OWNER.#vectorDraws,
                    fallbackReasons: { ...OWNER.#fallbackReasons },
                };
            },
        });
    }
    #fallback(actor, options, reason) {
        this.#vectorDraws++;
        this.#fallbackReasons[reason] = (this.#fallbackReasons[reason] ?? 0) + 1;
        this.#context.drawVectorActor(actor, options);
        return { backend: 'vector', reason };
    }
    #releaseTarget() {
        const TARGET = this.#target;
        this.#target = null;
        if (TARGET) {
            this.#device.deleteRenderTarget(TARGET);
        }
    }
    #bake = () => {
        if (this.#disposed || this.#asset.disposed) {
            throw new Error('Vector raster atlas or source asset is disposed');
        }
        if (this.#unsupportedReason) {
            return { backend: 'vector', reason: this.#unsupportedReason };
        }
        if (!this.#device.active || this.#device.state !== 'ready') {
            return { backend: 'vector', reason: 'frameUnavailable' };
        }
        const RESTORES = this.#device.stats.restores ?? 0;
        if (this.#target && this.#bakedRestores === RESTORES && this.#device.isRenderTargetAvailable(this.#target)) {
            return { backend: 'raster', reason: null };
        }
        if (this.#failedFrame === this.#device.stats.frame && this.#failedRestores === RESTORES) {
            return { backend: 'vector', reason: 'bakeFailed' };
        }
        const START = RasterAtlasRules.now();
        let bound = false;
        let bakeTarget = null;
        try {
            this.#device.flushBatchers('rasterAtlasBakeBoundary');
            if (this.#target && !this.#device.isRenderTargetAvailable(this.#target)) {
                this.#releaseTarget();
            }
            this.#target ??= this.#device.createTextureLayerTarget(this.#atlas.texture, this.#region.layer);
            // The region is cleared in texture space; its gutter stays transparent so linear taps never bleed.
            this.#device.clearTextureRegion(
                this.#atlas.texture,
                this.#region.layer,
                this.#region.paddedX,
                this.#region.paddedY,
                this.#region.width + this.#atlas.gutter * 2,
                this.#region.height + this.#atlas.gutter * 2,
            );
            bakeTarget = this.#device.createRenderTarget(
                this.#packed.width * this.#bakeScale,
                this.#packed.height * this.#bakeScale,
                {
                    format: 'rgba',
                    filter: 'linear',
                },
            );
            this.#device.bindRenderTarget(bakeTarget);
            bound = true;
            this.#device.clear({ color: [0, 0, 0, 0] });
            for (let index = 0; index < this.#runs.length; index++) {
                const RUN = this.#runs[index],
                    [TILE_X, TILE_Y] = this.#packed.positions[index],
                    TX = TILE_X + this.#padding - this.#pixelsPerUnit * RUN.minX,
                    TY = TILE_Y + this.#padding - this.#pixelsPerUnit * RUN.minY;
                this.#meshes.drawMesh(this.#asset.mesh, {
                    projection: [
                        (2 * this.#pixelsPerUnit) / this.#packed.width,
                        0,
                        0,
                        0,
                        (-2 * this.#pixelsPerUnit) / this.#packed.height,
                        0,
                        (2 * TX) / this.#packed.width - 1,
                        1 - (2 * TY) / this.#packed.height,
                        1,
                    ],
                    indexRange: [RUN.firstIndex, RUN.indexCount],
                });
            }
            this.#meshes.flush('rasterAtlasBake');
            this.#device.unbindRenderTarget(bakeTarget);
            bound = false;
            this.#device.blitRenderTarget(bakeTarget, this.#target, {
                x: this.#region.x,
                y: this.#region.y,
                width: this.#packed.width,
                height: this.#packed.height,
            });
            this.#bakedRestores = RESTORES;
            this.#bakeCount++;
            if (START !== null) {
                this.#bakeCpuMs += RasterAtlasRules.now() - START;
            }
            this.#lastFailure = null;
            return { backend: 'raster', reason: null };
        } catch (error) {
            if (bound) {
                this.#meshes.discard();
                try {
                    this.#device.unbindRenderTarget(bakeTarget);
                } catch {
                    // Context loss may prevent restoring a framebuffer binding.
                }
            }
            try {
                this.#releaseTarget();
            } catch {
                // Preserve the original bake error for diagnostics and vector fallback.
            }
            this.#bakedRestores = -1;
            this.#failedFrame = this.#device.stats.frame;
            this.#failedRestores = this.#device.stats.restores ?? 0;
            this.#lastFailure = error.message;
            return { backend: 'vector', reason: 'bakeFailed' };
        } finally {
            if (bakeTarget) {
                this.#device.deleteRenderTarget(bakeTarget);
            }
        }
    };
    #draw = (actor, options = {}) => {
        if (this.#disposed || this.#asset.disposed) {
            throw new Error('Vector raster atlas or source asset is disposed');
        }
        if (!this.#asset.ownsActor(actor)) {
            throw new TypeError('A live actor owned by this vector asset is required');
        }
        if (this.#unsupportedReason) {
            return this.#fallback(actor, options, this.#unsupportedReason);
        }
        if (options.forceColor === true) {
            return this.#fallback(actor, options, 'forceColor');
        }
        if ((options.alpha !== undefined && options.alpha < 1) || options.color?.[3] < 1) {
            return this.#fallback(actor, options, 'globalOpacity');
        }
        if (actor.hasOpacityChannel) {
            return this.#fallback(actor, options, 'opacityChannel');
        }
        if (actor.hasNonUnitBaseOpacity) {
            return this.#fallback(actor, options, 'baseOpacity');
        }
        if (options.depthWriteAlphaThreshold != null) {
            return this.#fallback(actor, options, 'depthWriteAlphaThreshold');
        }
        const RESULT = this.#bake();
        if (RESULT.backend !== 'raster') {
            return this.#fallback(actor, options, RESULT.reason);
        }
        const { excludeParts: EXCLUDE_PARTS = null, matrix: MATRIX = IDENTITY_MATRIX, ...DRAW_OPTIONS } = options;
        const POSE = actor.preparePose({ excludeParts: EXCLUDE_PARTS });
        if (!POSE) {
            return this.#fallback(actor, options, 'poseUnavailable');
        }
        this.#context.drawQuads({
            ...DRAW_OPTIONS,
            matrix: MATRIX,
            layer: this.#region.layer,
            filter: this.#region.filter,
            pose: POSE,
            ...this.#tables,
        });
        this.#rasterDraws++;
        return { backend: 'raster', reason: null };
    };
    #dispose = () => {
        if (this.#disposed) {
            return false;
        }
        if (this.#device.state === 'ready' && this.#device.active) {
            this.#device.flushBatchers('rasterAtlasDispose');
        }
        this.#disposed = true;
        try {
            this.#releaseTarget();
        } finally {
            try {
                if (this.#region && this.#device.state === 'ready') {
                    this.#atlas.release(this.#region);
                }
            } finally {
                (0, this.#release)();
            }
        }
        return true;
    };
}
