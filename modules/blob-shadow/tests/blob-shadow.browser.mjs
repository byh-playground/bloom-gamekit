import assert from 'node:assert/strict';

/** Blob shadow height attenuation, batch budget/pixels, Canvas2D painter, paper overlay. */
export async function exerciseBlobShadow(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            blobShadowInto: INTO,
            BlobShadowBatch: BATCH_CLASS,
            drawBlobShadow2D: DRAW_2D,
        } = await import('/dist/blob-shadow.js');
        const {
            WebGLDevice: DEVICE_CLASS,
            PostProcess2D: POST_CLASS,
            VectorContext: VECTOR_CLASS,
            SurfaceDepthRenderer: SURFACE_CLASS,
            VISUAL_FLOOR_QUALITY_PRESETS: PRESETS,
        } = await import('/dist/rendering.js');
        const OUT = {};

        // 높이 감쇠: 높을수록 옅어지고 퍼지고 경계가 흐려진다. heightScale에서 알파 절반.
        const GROUND = INTO({ x: 100, y: 200, height: 0, radius: 40 }, {});
        const AT_SCALE = INTO({ x: 100, y: 200, height: 88, radius: 40 }, {});
        const HIGH = INTO({ x: 100, y: 200, height: 400, radius: 40 }, {});
        const GONE = INTO({ x: 100, y: 200, height: 20000, radius: 40 }, {});
        OUT.attenuation = {
            groundAlpha: GROUND.alpha,
            atScaleAlpha: AT_SCALE.alpha,
            groundRadiusX: GROUND.radiusX,
            highRadiusX: HIGH.radiusX,
            highSoftness: HIGH.softness,
            groundSoftness: GROUND.softness,
            goneVisible: GONE.visible,
            squashRatio: GROUND.radiusY / GROUND.radiusX,
        };
        // 광원 오프셋: 비스듬한 광원이면 높이에 비례해 그림자가 밀린다
        const OFFSET = INTO({ x: 100, y: 200, height: 100, radius: 40, lightX: 0.5, lightY: 0.1 }, {});
        OUT.lightOffset = [OFFSET.x - 100, OFFSET.y - 200];

        // 배치: 밝은 바닥 위에 어두운 타원, 예산 초과는 dropped로 드러난다
        const CANVAS = document.createElement('canvas');
        CANVAS.width = 320;
        CANVAS.height = 240;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            depth: false,
            stencil: false,
            antialias: false,
            preserveDrawingBuffer: true,
            checkGLErrors: true,
        });
        const VIEW = Float32Array.of(2 / 320, 0, 0, 0, -2 / 240, 0, -1, 1, 1);
        const BATCH = new BATCH_CLASS(DEVICE, { capacity: 3 });
        const PIXEL = (x, y) => {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 239 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        };
        DEVICE.beginFrame({ clearColor: [0.6, 0.6, 0.6, 1] });
        OUT.emptyDraws = BATCH.draw(VIEW);
        BATCH.begin();
        OUT.accepted = [
            BATCH.addActor({ x: 160, y: 120, height: 0, radius: 60 }),
            BATCH.addActor({ x: 60, y: 60, height: 0, radius: 30 }),
            BATCH.addActor({ x: 260, y: 60, height: 0, radius: 30 }),
            BATCH.addActor({ x: 260, y: 180, height: 0, radius: 30 }),
            BATCH.addActor({ x: 160, y: 120, height: 20000, radius: 60 }),
        ];
        OUT.draws = BATCH.draw(VIEW);
        OUT.center = PIXEL(160, 120);
        OUT.edge = PIXEL(160 + 52, 120);
        OUT.outside = PIXEL(160, 30);
        OUT.stats = BATCH.stats;
        DEVICE.endFrame();
        OUT.glError = DEVICE.gl.getError();
        const PRESET_BATCH = new BATCH_CLASS(DEVICE, { preset: PRESETS.med });
        OUT.presetCapacity = PRESET_BATCH.capacity;
        PRESET_BATCH.dispose();
        BATCH.dispose();

        // Canvas2D 페인터: 중심이 어둡고 밖은 그대로
        const C2 = document.createElement('canvas');
        C2.width = 200;
        C2.height = 200;
        const CTX = C2.getContext('2d');
        CTX.fillStyle = 'rgb(180,180,180)';
        CTX.fillRect(0, 0, 200, 200);
        OUT.painted = DRAW_2D(CTX, INTO({ x: 100, y: 100, height: 0, radius: 60 }, {}));
        OUT.paintedGone = DRAW_2D(CTX, GONE);
        const CENTER_2D = [...CTX.getImageData(100, 100, 1, 1).data];
        const OUTSIDE_2D = [...CTX.getImageData(100, 10, 1, 1).data];
        OUT.canvas2d = { center: CENTER_2D[0], outside: OUTSIDE_2D[0] };

        // 종이 질감: 기본 0은 평평한 색 그대로, 켜면 픽셀 분산이 생긴다.
        // 프리셋 전 티어 0 고정(선택 옵션, 기본값 아님)도 함께 확인한다.
        const POST = new POST_CLASS(DEVICE, { width: 320, height: 240 });
        const FLAT_ROW = (options) => {
            DEVICE.beginFrame({ clearColor: [0, 0, 0, 1] });
            DEVICE.bindRenderTarget(POST.target);
            DEVICE.clear({ color: [0.45, 0.45, 0.45, 1] });
            DEVICE.unbindRenderTarget(POST.target);
            POST.resolve(options);
            const ROW = [];
            for (let x = 20; x < 300; x += 7) {
                ROW.push(PIXEL(x, 120)[0]);
            }
            DEVICE.endFrame();
            return ROW;
        };
        const SPREAD = (row) => Math.max(...row) - Math.min(...row);
        OUT.paper = {
            offSpread: SPREAD(FLAT_ROW({})),
            onSpread: SPREAD(FLAT_ROW({ paperTexture: 0.9 })),
            presetValues: [PRESETS.low.paperTexture, PRESETS.med.paperTexture, PRESETS.high.paperTexture],
            shadowLimits: [PRESETS.low.shadowLimit, PRESETS.med.shadowLimit, PRESETS.high.shadowLimit],
        };
        POST.dispose();
        // The same actual shadow spans upper and lower support. Only the
        // real lower plane must darken; a shadow never becomes depth occluder.
        const VECTOR = new VECTOR_CLASS(DEVICE);
        const DEPTH_POST = new POST_CLASS(DEVICE, {
            width: 320,
            height: 240,
            hdr: true,
            bloomScale: 0.25,
            depth: true,
        });
        const DEPTH_BATCH = new BATCH_CLASS(DEVICE, { capacity: 2, depthAware: true, color: [0, 0, 0] });
        VECTOR.beginFrame({ width: 320, height: 240, clearColor: [0, 0, 0, 1] });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        const FILL = (color, depth, x, y, width, height) => {
            VECTOR.depthTest = VECTOR.depthWrite = true;
            VECTOR.depth = depth;
            VECTOR.fillStyle = color;
            VECTOR.fillRect(x, y, width, height);
            VECTOR.flush();
        };
        FILL([0.6, 0.6, 0.6, 1], 0.6, 0, 0, 320, 240);
        FILL([0.6, 0.6, 0.6, 1], -0.4, 0, 0, 160, 240);
        FILL([0.6, 0.6, 0.6, 1], -0.55, 0, 0, 320, 70);
        DEPTH_BATCH.begin();
        let missingPlane = false;
        try {
            DEPTH_BATCH.addActor({ x: 160, y: 120, radius: 65 });
        } catch {
            missingPlane = true;
        }
        const VALID = DEPTH_BATCH.addActor(
            { x: 160, y: 120, radius: 65, alpha: 0.8, squash: 0.8 },
            null,
            [0.3, 0.001, 0.001],
        );
        const SLOPE_VALID = DEPTH_BATCH.addActor(
            { x: 156.5, y: 50, height: 20, heightScale: 1000, lightX: 0.5, radius: 40, alpha: 0.8, squash: 0.3 },
            null,
            [-0.578, 0.008, 0],
        );
        const DEPTH_DRAWS = DEPTH_BATCH.draw(VIEW);
        // This opaque rock is between the true shadow plane and lower ground.
        // A read-only shadow pass cannot occlude it.
        FILL([0, 0.6, 0, 1], 0.5, 186, 108, 15, 24);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        VECTOR.depthTest = VECTOR.depthWrite = false;
        const RESOLVE_DRAWS = DEPTH_POST.resolve({ bloomIntensity: 1 });
        OUT.depth = {
            upper: PIXEL(142, 120),
            lower: PIXEL(178, 120),
            outside: PIXEL(250, 120),
            rock: PIXEL(193, 120),
            missingPlane,
            accepted: VALID && SLOPE_VALID,
            slopeNear: PIXEL(159, 50),
            slopeFar: PIXEL(160, 50),
            draws: DEPTH_DRAWS,
            resolveDraws: RESOLVE_DRAWS,
            count: DEPTH_BATCH.stats.count,
            error: DEVICE.gl.getError(),
        };
        VECTOR.endFrame();
        // Every previously observed mathematical co-plane value and its
        // adjacent RGB24 code on either side. The shader must agree without bias.
        const TEST_WIDTH = 103,
            TEST_HEIGHT = 3,
            CLIP_VALUES = Float64Array.from({ length: 103 }, (_, i) =>
                i < 101 ? -0.95 + i * 0.019 : i === 101 ? -0.5 : 0.874,
            ),
            COLOR = DEVICE.createTextureArray(TEST_WIDTH, TEST_HEIGHT, 1, { filter: 'nearest' }),
            DEPTH = DEVICE.createTextureArray(TEST_WIDTH, TEST_HEIGHT, 1, { filter: 'nearest', contentKind: 'data' }),
            COLOR_BYTES = new Uint8Array(TEST_WIDTH * TEST_HEIGHT * 4),
            DEPTH_BYTES = new Uint8Array(COLOR_BYTES.length),
            DEPTH_SURFACE = new SURFACE_CLASS(DEVICE, { capacityVertices: 6 }),
            TIE_BATCH = new BATCH_CLASS(DEVICE, {
                capacity: TEST_WIDTH * TEST_HEIGHT,
                depthAware: true,
                color: [0, 0, 0],
            });
        for (let y = 0; y < TEST_HEIGHT; y++) {
            for (let x = 0; x < TEST_WIDTH; x++) {
                const AT = (y * TEST_WIDTH + x) * 4,
                    P = CLIP_VALUES[x],
                    CODE = Math.round(((P + 1) / 2) * 16777215) + (y === 0 ? 0 : y === 1 ? -1 : 1);
                COLOR_BYTES.set([153, 153, 153, 255], AT);
                SURFACE_CLASS.encodeDepth(CODE / 16777215, DEPTH_BYTES, AT);
            }
        }
        DEVICE.updateTextureLayer(COLOR, 0, { width: TEST_WIDTH, height: TEST_HEIGHT, data: COLOR_BYTES });
        DEVICE.updateTextureLayer(DEPTH, 0, { width: TEST_WIDTH, height: TEST_HEIGHT, data: DEPTH_BYTES });
        const VERTICES = Float32Array.of(
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            309,
            0,
            1,
            0,
            1,
            0,
            0,
            0,
            309,
            90,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            309,
            90,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            90,
            0,
            1,
            0,
            1,
            0,
            0,
        );
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        DEVICE.gl.depthRange(0.2, 0.8);
        DEPTH_SURFACE.draw({ vertices: VERTICES, projection: VIEW, colorTexture: COLOR, depthTexture: DEPTH });
        TIE_BATCH.begin();
        for (let y = 0; y < TEST_HEIGHT; y++) {
            for (let x = 0; x < TEST_WIDTH; x++) {
                TIE_BATCH.addActor({ x: x * 3 + 1.5, y: y * 30 + 15.5, radius: 1.4, squash: 0.9, alpha: 1 }, null, [
                    CLIP_VALUES[x],
                    0,
                    0,
                ]);
            }
        }
        const TIE_DRAWS = TIE_BATCH.draw(VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        const PIXELS = new Uint8Array(320 * 240 * 4);
        DEVICE.gl.readPixels(0, 0, 320, 240, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
        const COVERAGE = [0, 0, 0];
        for (let y = 0; y < TEST_HEIGHT; y++) {
            for (let x = 0; x < TEST_WIDTH; x++) {
                const AT = ((239 - (y * 30 + 15)) * 320 + x * 3 + 1) * 4;
                COVERAGE[y] += Number(PIXELS[AT] < 100);
            }
        }
        OUT.tie = {
            coverage: COVERAGE,
            draws: TIE_DRAWS,
            error: DEVICE.gl.getError(),
            range: Array.from(DEVICE.gl.getParameter(DEVICE.gl.DEPTH_RANGE)),
        };
        DEVICE.gl.depthRange(0, 1);
        VECTOR.endFrame();
        TIE_BATCH.dispose();
        DEPTH_SURFACE.dispose();
        DEVICE.deleteTexture(COLOR);
        DEVICE.deleteTexture(DEPTH);
        const SIZE = 32,
            TILES = 9,
            WIDTH = SIZE * TILES,
            PLANES = [
                [-0.279, 0.003, 0],
                [0.31, 0.001, 0],
                [0.523, 0.002, 0.003],
            ],
            SLOPE_COLOR = DEVICE.createTextureArray(WIDTH, SIZE, 1, { filter: 'nearest' }),
            SLOPE_DEPTH = DEVICE.createTextureArray(WIDTH, SIZE, 1, { filter: 'nearest', contentKind: 'data' }),
            SLOPE_BYTES = new Uint8Array(WIDTH * SIZE * 4),
            SLOPE_RGBA = new Uint8Array(SLOPE_BYTES.length),
            SLOPE_SURFACE = new SURFACE_CLASS(DEVICE, { capacityVertices: 6 }),
            SLOPE_BATCH = new BATCH_CLASS(DEVICE, { capacity: TILES, depthAware: true, color: [0, 0, 0] });
        SLOPE_BATCH.begin();
        for (let tile = 0; tile < TILES; tile++) {
            const [P, SX, SY] = PLANES[Math.floor(tile / 3)],
                DELTA = [0, -1, 1][tile % 3];
            SLOPE_BATCH.addActor({ x: tile * SIZE + 16, y: 16, radius: 10, squash: 1, alpha: 1 }, null, [P, SX, SY]);
            for (let y = 0; y < SIZE; y++) {
                for (let x = 0; x < SIZE; x++) {
                    const AT = (y * WIDTH + tile * SIZE + x) * 4;
                    const CODE =
                        Math.round((P + SX * (x + 0.5 - 16) + SY * (y + 0.5 - 16) + 1) * 0.5 * 16777215) + DELTA;
                    SLOPE_RGBA.set([153, 153, 153, 255], AT);
                    SURFACE_CLASS.encodeDepth(CODE / 16777215, SLOPE_BYTES, AT);
                }
            }
        }
        DEVICE.updateTextureLayer(SLOPE_COLOR, 0, { width: WIDTH, height: SIZE, data: SLOPE_RGBA });
        DEVICE.updateTextureLayer(SLOPE_DEPTH, 0, { width: WIDTH, height: SIZE, data: SLOPE_BYTES });
        const SLOPE_VERTICES = Float32Array.of(
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            WIDTH,
            0,
            1,
            0,
            1,
            0,
            0,
            0,
            WIDTH,
            SIZE,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            WIDTH,
            SIZE,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            SIZE,
            0,
            1,
            0,
            1,
            0,
            0,
        );
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        SLOPE_SURFACE.draw({
            vertices: SLOPE_VERTICES,
            projection: VIEW,
            colorTexture: SLOPE_COLOR,
            depthTexture: SLOPE_DEPTH,
        });
        SLOPE_BATCH.draw(VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        DEVICE.gl.readPixels(0, 0, 320, 240, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
        OUT.slopeTie = [];
        for (let tile = 0; tile < TILES; tile++) {
            let darker = 0;
            for (let y = 12; y < 20; y++) {
                for (let x = 12; x < 20; x++) {
                    darker += Number(PIXELS[((239 - y) * 320 + tile * SIZE + x) * 4] < 100);
                }
            }
            OUT.slopeTie.push(darker);
        }
        OUT.slopeTieError = DEVICE.gl.getError();
        VECTOR.endFrame();
        const MAPPED_BATCH = new BATCH_CLASS(DEVICE, {
            capacity: TILES,
            depthAware: true,
            receiverTexture: SLOPE_DEPTH,
            color: [0, 0, 0],
        });
        MAPPED_BATCH.begin();
        for (let tile = 0; tile < TILES; tile++) {
            const FIRST = tile - (tile % 3);
            MAPPED_BATCH.addActor({ x: tile * SIZE + 16, y: 16, radius: 10, squash: 1, alpha: 1 }, null, null, {
                transform: [1, -1, (FIRST - tile) * SIZE, 240],
                bounds: [FIRST * SIZE, 0, (FIRST + 1) * SIZE, SIZE],
                layer: 0,
            });
        }
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        SLOPE_SURFACE.draw({
            vertices: SLOPE_VERTICES,
            projection: VIEW,
            colorTexture: SLOPE_COLOR,
            depthTexture: SLOPE_DEPTH,
            sample: { transform: [1, -1, 0, 240], bounds: [0, 0, WIDTH, SIZE], layer: 0 },
        });
        MAPPED_BATCH.draw(VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        DEVICE.gl.readPixels(0, 0, 320, 240, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
        OUT.mappedSlope = [];
        for (let tile = 0; tile < TILES; tile++) {
            let darker = 0;
            for (let y = 12; y < 20; y++) {
                for (let x = 12; x < 20; x++) {
                    darker += Number(PIXELS[((239 - y) * 320 + tile * SIZE + x) * 4] < 100);
                }
            }
            OUT.mappedSlope.push(darker);
        }
        OUT.mappedError = DEVICE.gl.getError();
        VECTOR.endFrame();
        const RECEIVER_BATCH = new BATCH_CLASS(DEVICE, {
            capacity: TILES,
            depthAware: true,
            receiverTexture: SLOPE_DEPTH,
            receiverOnly: true,
            color: [0, 0, 0],
        });
        let missingReceiver = false;
        try {
            RECEIVER_BATCH.addActor({ x: 16, y: 16, radius: 10 }, null, [0, 0, 0]);
        } catch {
            missingReceiver = true;
        }
        RECEIVER_BATCH.begin();
        for (let tile = 0; tile < TILES; tile++) {
            const FIRST = tile - (tile % 3);
            RECEIVER_BATCH.addActor({ x: tile * SIZE + 16, y: 16, radius: 10, squash: 1, alpha: 1 }, null, null, {
                transform: [1, -1, (FIRST - tile) * SIZE, 240],
                bounds: [FIRST * SIZE, 0, (FIRST + 1) * SIZE, SIZE],
                layer: 0,
            });
        }
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        SLOPE_SURFACE.draw({
            vertices: SLOPE_VERTICES,
            projection: VIEW,
            colorTexture: SLOPE_COLOR,
            depthTexture: SLOPE_DEPTH,
            sample: { transform: [1, -1, 0, 240], bounds: [0, 0, WIDTH, SIZE], layer: 0 },
        });
        RECEIVER_BATCH.draw(VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        DEVICE.gl.readPixels(0, 0, 320, 240, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
        OUT.receiverOnly = [];
        for (let tile = 0; tile < TILES; tile++) {
            let darker = 0;
            for (let y = 12; y < 20; y++) {
                for (let x = 12; x < 20; x++) {
                    darker += Number(PIXELS[((239 - y) * 320 + tile * SIZE + x) * 4] < 100);
                }
            }
            OUT.receiverOnly.push(darker);
        }
        OUT.missingReceiver = missingReceiver;
        VECTOR.endFrame();
        // Valid receiver code but absent opaque coverage: cutaway and alpha0.
        // A farther real plane is still visible and must remain unshadowed.
        SLOPE_RGBA[(16 * WIDTH + 22) * 4 + 3] = 0;
        DEVICE.updateTextureLayer(SLOPE_COLOR, 0, { width: WIDTH, height: SIZE, data: SLOPE_RGBA });
        RECEIVER_BATCH.begin();
        RECEIVER_BATCH.addActor({ x: 16, y: 16, radius: 12, squash: 1, alpha: 1 }, null, null, {
            transform: [1, -1, 0, 240],
            bounds: [0, 0, SIZE, SIZE],
            layer: 0,
        });
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        FILL([0.6, 0.6, 0.6, 1], 0.9, 0, 0, 320, 240);
        VECTOR.depthTest = VECTOR.depthWrite = false;
        SLOPE_SURFACE.draw({
            vertices: SLOPE_VERTICES,
            projection: VIEW,
            colorTexture: SLOPE_COLOR,
            depthTexture: SLOPE_DEPTH,
            aperture: { x: 16, y: 16, radiusX: 4, radiusY: 4, depth: 1, opacity: 0 },
            sample: { transform: [1, -1, 0, 240], bounds: [0, 0, WIDTH, SIZE], layer: 0 },
        });
        RECEIVER_BATCH.draw(VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        OUT.receiverCoverage = [PIXEL(16, 16)[0], PIXEL(22, 16)[0], PIXEL(16, 22)[0]];
        OUT.receiverError = DEVICE.gl.getError();
        VECTOR.endFrame();
        RECEIVER_BATCH.dispose();
        // A second pass with a shifted/scaled viewport and an actual absent
        // support sample. The farther surface remains visible but cannot borrow
        // a receiver depth from a hole or the neighboring atlas tile.
        SLOPE_BYTES[(16 * WIDTH + 16) * 4 + 3] = 0;
        DEVICE.updateTextureLayer(SLOPE_DEPTH, 0, { width: WIDTH, height: SIZE, data: SLOPE_BYTES });
        const SHIFT_VIEW = Float32Array.of(
            (2 * 0.8) / 320,
            0,
            0,
            0,
            (-2 * 1.4) / 240,
            0,
            -1 + (2 * 7) / 320,
            1 - (2 * 13) / 240,
            1,
        );
        const SX_MAP = 1 / 0.8,
            SY_MAP = -1 / 1.4,
            BX = -7 / 0.8,
            BY = (240 - 13) / 1.4;
        const SHIFTED_SAMPLE = { transform: [SX_MAP, SY_MAP, BX, BY], bounds: [0, 0, WIDTH, SIZE], layer: 0 };
        MAPPED_BATCH.begin();
        MAPPED_BATCH.addActor({ x: 2 * SIZE + 16, y: 16, radius: 10, squash: 1, alpha: 1 }, null, null, {
            transform: [SX_MAP, SY_MAP, BX - 2 * SIZE, BY],
            bounds: [0, 0, SIZE, SIZE],
            layer: 0,
        });
        // Half-open atlas boundary: same actual source identity only.
        MAPPED_BATCH.addActor({ x: 5 * SIZE + 16, y: 16, radius: 10, squash: 1, alpha: 1 }, null, null, {
            transform: [SX_MAP, SY_MAP, BX - 2 * SIZE, BY],
            bounds: [3 * SIZE, 0, 3 * SIZE + 16, SIZE],
            layer: 0,
        });
        VECTOR.beginFrame({ width: 320, height: 240 });
        DEVICE.bindRenderTarget(DEPTH_POST.target);
        DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
        SLOPE_SURFACE.draw({
            vertices: SLOPE_VERTICES,
            projection: SHIFT_VIEW,
            colorTexture: SLOPE_COLOR,
            depthTexture: SLOPE_DEPTH,
            sample: SHIFTED_SAMPLE,
        });
        MAPPED_BATCH.draw(SHIFT_VIEW);
        DEVICE.unbindRenderTarget(DEPTH_POST.target);
        DEPTH_POST.resolve();
        DEVICE.gl.readPixels(0, 0, 320, 240, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
        const SAMPLE_GRAY = (x, y) => PIXELS[((239 - y) * 320 + x) * 4];
        const SCREEN_X = (tx) => Math.floor(7 + 0.8 * tx),
            SCREEN_Y = (ty) => Math.floor(13 + 1.4 * ty);
        OUT.shiftedMapped = [
            SAMPLE_GRAY(SCREEN_X(2 * SIZE + 16.5), SCREEN_Y(16.5)),
            SAMPLE_GRAY(SCREEN_X(2 * SIZE + 14.5), SCREEN_Y(16.5)),
            SAMPLE_GRAY(SCREEN_X(5 * SIZE + 14.5), SCREEN_Y(16.5)),
            SAMPLE_GRAY(SCREEN_X(5 * SIZE + 17.5), SCREEN_Y(16.5)),
        ];
        OUT.shiftedError = DEVICE.gl.getError();
        VECTOR.endFrame();
        MAPPED_BATCH.dispose();
        SLOPE_BATCH.dispose();
        SLOPE_SURFACE.dispose();
        DEVICE.deleteTexture(SLOPE_COLOR);
        DEVICE.deleteTexture(SLOPE_DEPTH);
        DEPTH_BATCH.dispose();
        DEPTH_POST.dispose();
        VECTOR.dispose();
        return OUT;
    });
    assert.ok(
        Math.abs(RESULT.attenuation.atScaleAlpha - RESULT.attenuation.groundAlpha / 2) < 1e-9,
        'alpha halves at heightScale',
    );
    assert.ok(RESULT.attenuation.highRadiusX > RESULT.attenuation.groundRadiusX, 'shadow spreads with height');
    assert.ok(RESULT.attenuation.highRadiusX <= RESULT.attenuation.groundRadiusX * 1.9 + 1e-9, 'growth is bounded');
    assert.ok(RESULT.attenuation.highSoftness > RESULT.attenuation.groundSoftness, 'edge softens with height');
    assert.equal(RESULT.attenuation.goneVisible, false, 'very high shadow is culled');
    assert.ok(Math.abs(RESULT.attenuation.squashRatio - 0.42) < 1e-9, 'default squash');
    assert.ok(
        Math.abs(RESULT.lightOffset[0] - 17.5) < 1e-9 && Math.abs(RESULT.lightOffset[1] - 3.5) < 1e-9,
        'light offset scales with height',
    );
    assert.equal(RESULT.emptyDraws, 0, 'empty batch draws nothing');
    assert.deepEqual(RESULT.accepted, [true, true, true, false, false], 'capacity and invisible rejected');
    assert.equal(RESULT.draws, 1, 'one instanced draw');
    assert.ok(RESULT.center[0] < RESULT.outside[0] - 40, 'shadow center darkens ground');
    assert.ok(RESULT.edge[0] > RESULT.center[0], 'edge is softer than center');
    assert.equal(RESULT.stats.dropped, 1, 'overflow counted, not silent');
    assert.equal(RESULT.glError, 0, 'no GL error');
    assert.equal(RESULT.presetCapacity, 256, 'med preset shadowLimit');
    assert.equal(RESULT.painted, true);
    assert.equal(RESULT.paintedGone, false, 'invisible shadow not painted');
    assert.ok(RESULT.canvas2d.center < RESULT.canvas2d.outside - 30, 'Canvas2D shadow darkens center');
    assert.equal(RESULT.paper.offSpread, 0, 'paper off keeps flat color');
    assert.ok(RESULT.paper.onSpread >= 6, 'paper on adds texture variance');
    assert.deepEqual(RESULT.paper.presetValues, [0, 0, 0], 'paper is opt-in in every tier');
    assert.deepEqual(RESULT.paper.shadowLimits, [128, 256, 512], 'tier shadow budgets');
    assert.deepEqual(RESULT.depth.upper, RESULT.depth.outside, 'upper terrain occludes lower plane shadow');
    assert.ok(RESULT.depth.lower[0] < RESULT.depth.upper[0] - 40, 'lower support receives actual shadow');
    assert.equal(RESULT.depth.rock[0], 0, 'shadow does not write depth over later rock');
    assert.equal(RESULT.depth.rock[1], RESULT.depth.outside[1], 'shadow does not darken nearer rock');
    assert.equal(RESULT.depth.rock[2], 0);
    assert.equal(RESULT.depth.missingPlane, true);
    assert.equal(RESULT.depth.accepted, true);
    assert.equal(RESULT.depth.count, 2);
    assert.ok(RESULT.depth.slopeNear[0] < RESULT.depth.slopeFar[0] - 40, 'actual support depth slope interpolates');
    assert.deepEqual(RESULT.depth.slopeFar, RESULT.depth.outside);
    assert.equal(RESULT.depth.draws, 1);
    assert.equal(RESULT.depth.resolveDraws, 4);
    assert.equal(RESULT.depth.error, 0);
    assert.deepEqual(RESULT.tie.coverage, [103, 0, 103], 'exact RGB24 coplanar and adjacent depth codes');
    assert.equal(RESULT.tie.draws, 1);
    assert.equal(RESULT.tie.error, 0);
    assert.ok(Math.abs(RESULT.tie.range[0] - 0.2) < 1e-6 && Math.abs(RESULT.tie.range[1] - 0.8) < 1e-6);
    assert.deepEqual(
        RESULT.mappedSlope,
        [64, 0, 64, 64, 0, 64, 64, 0, 64],
        'mapped sloped same sample and adjacent code',
    );
    assert.equal(RESULT.mappedError, 0);
    assert.deepEqual(RESULT.receiverOnly, [64, 0, 0, 64, 0, 0, 64, 0, 0]);
    assert.equal(RESULT.missingReceiver, true);
    assert.ok(
        RESULT.receiverCoverage[0] >= 150 && RESULT.receiverCoverage[1] >= 150 && RESULT.receiverCoverage[2] < 100,
        JSON.stringify(RESULT.receiverCoverage),
    );
    assert.equal(RESULT.receiverError, 0);
    assert.ok(
        RESULT.shiftedMapped[0] >= 150 &&
            RESULT.shiftedMapped[1] < 100 &&
            RESULT.shiftedMapped[2] < 100 &&
            RESULT.shiftedMapped[3] >= 150,
        JSON.stringify(RESULT.shiftedMapped),
    );
    assert.equal(RESULT.shiftedError, 0);
    assert.equal(RESULT.slopeTieError, 0);
    return RESULT;
}
