import assert from 'node:assert/strict';

/** Shared light grid preserves actual rendered pixels, including tile boundaries and bit 31. */
export async function exercisePbr2DLightGrid(page) {
    const RESULT = await page.evaluate(async () => {
        const { WebGLDevice: DEVICE_CLASS, Pbr2DRenderer: PBR_CLASS } =
            await import('/dist/rendering.js');
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 64;
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            checkGLErrors: true,
        });
        const PBR = new PBR_CLASS(DEVICE, {
            maxLights: 32,
            spotLights: true,
            lightingModels: ['pbr', 'lit'],
            materialCapacity: 4,
            tiledLights: { width: 64, height: 64, tileSize: 16 },
            atlas: { width: 16, height: 16, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const ROTATED = Float32Array.of(0, -2 / 64, 0, -2 / 64, 0, 0, 1, 1, 1);
        const PROJECTIVE = Float32Array.of(2 / 64, 0, 0.001, 0, -2 / 64, 0, -1, 1, 1);
        const MATERIAL = PBR.createMaterial({
            textures: { albedo: { width: 1, height: 1, data: Uint8Array.of(170, 170, 170, 255) } },
        });
        const INSTANCES = [{ material: MATERIAL, matrix: [64, 0, 0, 64, 0, 0] }];
        const POINT = { type: 'point', position: [32, 32, 8], radius: 20, intensity: 3 };
        const EDGE = { type: 'point', position: [-4, 32, 6], radius: 24, intensity: 3 };
        const FAR = { type: 'point', position: [200, 200, 6], radius: 12, intensity: 2 };
        const RIGHT = { type: 'point', position: [55, 16, 6], radius: 18, color: [1, 0.5, 0.2] };
        const DIRECTIONAL = { type: 'directional', direction: [0, 0, 1], intensity: 0.25 };
        const SPOT = {
            type: 'spot',
            position: [32, 32, 16],
            radius: 60,
            intensity: 3,
            direction: [0, 0, -1],
            innerAngle: Math.PI / 9,
            outerAngle: (55 * Math.PI) / 180,
        };
        const VISIBLE = [DIRECTIONAL, EDGE, POINT, RIGHT];
        const MANY = [...Array.from({ length: 32 }, () => FAR), ...VISIBLE];
        const BIT31 = [...Array.from({ length: 31 }, () => FAR), POINT];
        function frame(
            lights,
            cullLights,
            useTiles,
            projection = PROJECTION,
            lightingModel = 'pbr',
        ) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Light grid frame unavailable');
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 1] });
            PBR.draw(INSTANCES, {
                target: TARGET,
                projection,
                lights,
                cullLights,
                useTiles,
                lightingModel,
            });
            const PIXELS = [];
            for (const [X, Y] of [
                [2, 32],
                [15, 32],
                [16, 32],
                [31, 32],
                [32, 32],
                [47, 32],
                [48, 32],
                [55, 16],
                [60, 60],
            ]) {
                const DATA = new Uint8Array(4);
                DEVICE.gl.readPixels(
                    X,
                    63 - Y,
                    1,
                    1,
                    DEVICE.gl.RGBA,
                    DEVICE.gl.UNSIGNED_BYTE,
                    DATA,
                );
                PIXELS.push([...DATA]);
            }
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { pixels: PIXELS, stats: { ...PBR.lightStats }, error: DEVICE.gl.getError() };
        }
        const RESULTS = {
            forward: frame(VISIBLE, false, false),
            cull: frame(MANY, true, false),
            tiled: frame(MANY, true, true),
            bit31Forward: frame(BIT31, false, false),
            bit31Tiled: frame(BIT31, false, true),
            rotatedForward: frame(VISIBLE, false, false, ROTATED),
            rotatedTiled: frame(MANY, true, true, ROTATED),
            projectiveForward: frame(VISIBLE, false, false, PROJECTIVE),
            projectiveFallback: frame(VISIBLE, true, true, PROJECTIVE),
            litForward: frame(VISIBLE, false, false, PROJECTION, 'lit'),
            litTiled: frame(MANY, true, true, PROJECTION, 'lit'),
            spotForward: frame([SPOT], false, false),
            spotTiled: frame([SPOT], true, true),
            spotPoint: frame([{ ...SPOT, type: 'point' }], false, false),
            spotTurned: frame([{ ...SPOT, direction: [1, 0, -1] }], true, true),
            dark: frame([], true, true),
        };
        PBR.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        DEVICE.dispose();
        return RESULTS;
    });
    function same(a, b) {
        assert.deepEqual(a.pixels, b.pixels);
    }
    same(RESULT.forward, RESULT.cull);
    same(RESULT.forward, RESULT.tiled);
    same(RESULT.bit31Forward, RESULT.bit31Tiled);
    same(RESULT.rotatedForward, RESULT.rotatedTiled);
    same(RESULT.projectiveForward, RESULT.projectiveFallback);
    same(RESULT.litForward, RESULT.litTiled);
    same(RESULT.spotForward, RESULT.spotTiled);
    assert.equal(RESULT.spotForward.pixels[0][0], 0, 'Outside cone is dark');
    assert.deepEqual(
        RESULT.spotForward.pixels[4],
        RESULT.spotPoint.pixels[4],
        'Inner cone retains point intensity',
    );
    assert.ok(
        RESULT.spotForward.pixels[5][0] > 0 &&
            RESULT.spotForward.pixels[5][0] < RESULT.spotPoint.pixels[5][0],
    );
    assert.ok(
        RESULT.spotTurned.pixels[5][0] > RESULT.spotForward.pixels[5][0],
        'Cone follows direction',
    );
    assert.equal(RESULT.cull.stats.culled, 32, 'Only fully offscreen candidates are removed');
    assert.equal(
        RESULT.cull.stats.active,
        4,
        'The offscreen center whose radius touches the view remains',
    );
    assert.equal(RESULT.tiled.stats.tiled, true);
    assert.equal(RESULT.projectiveFallback.stats.tiled, false);
    assert.equal(RESULT.bit31Tiled.stats.active, 32);
    assert.ok(RESULT.bit31Tiled.pixels[4][0] > 0, 'The highest mask bit contributes to the center');
    assert.equal(RESULT.dark.pixels[4][0], 0, 'Empty masks contribute no stale lights');
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    return RESULT;
}
