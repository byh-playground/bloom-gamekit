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
    return RESULT;
}
