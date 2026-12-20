import assert from 'node:assert/strict';

/** A raised stripe casts a local shadow, but never samples beyond the current material frame. */
export async function exercisePbr2DRelief(page) {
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
            heightLighting: true,
            materialCapacity: 8,
            maxShadowSteps: 8,
            maxLights: 2,
            atlas: { width: 64, height: 32, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const MATRIX = [64, 0, 0, 64, 0, 0];
        const MIRROR = [-64, 0, 0, 64, 64, 0];
        function plane(color, ridge = false) {
            const DATA = new Uint8Array(16 * 4 * 4);
            for (let i = 0; i < 64; i++) {
                DATA.set(color, i * 4);
                if (ridge && i % 16 >= 8 && i % 16 < 11) {
                    DATA[i * 4 + 3] = 255;
                }
            }
            return { width: 16, height: 4, data: DATA };
        }
        const RIDGE = PBR.createMaterial({
            textures: { albedo: plane([220, 220, 220, 255]), ormh: plane([255, 255, 0, 0], true) },
            factors: { heightScale: 0.5 },
        });
        const HIGH = PBR.createMaterial({
            textures: { albedo: plane([220, 220, 220, 255]), ormh: plane([255, 255, 0, 128]) },
            factors: { heightScale: 0.5 },
        });
        const GLOW = PBR.createMaterial({
            textures: {
                albedo: plane([220, 220, 220, 255]),
                ormh: plane([255, 255, 0, 0], true),
                emissive: plane([0, 0, 80, 255]),
            },
            factors: { heightScale: 0.5 },
        });
        const RIGHT = {
            type: 'directional',
            direction: [1, 0, 0.35],
            intensity: 3,
            selfShadow: true,
        };
        const LEFT = { ...RIGHT, direction: [-1, 0, 0.35] };
        const POINT = { type: 'point', position: [32, 32, 30], radius: 24, intensity: 2 };
        function pixel(x, y) {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 63 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        }
        function frame(material, options, matrix = MATRIX, crop) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Height scene unavailable');
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 1] });
            PBR.draw([{ material, matrix, frame: crop }], {
                target: TARGET,
                projection: PROJECTION,
                ...options,
            });
            const PIXELS = { left: pixel(16, 32), right: pixel(48, 32), center: pixel(32, 32) };
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { ...PIXELS, error: DEVICE.gl.getError() };
        }
        const RIGHT_ON = { lights: [RIGHT], shadowSteps: 8, ambient: [0.1, 0.1, 0.1] };
        const RESULTS = {
            off: frame(RIDGE, { ...RIGHT_ON, shadowSteps: 0 }),
            right: frame(RIDGE, RIGHT_ON),
            left: frame(RIDGE, { ...RIGHT_ON, lights: [LEFT] }),
            mirror: frame(RIDGE, RIGHT_ON, MIRROR),
            noShadowLight: frame(RIDGE, { ...RIGHT_ON, lights: [{ ...RIGHT, selfShadow: false }] }),
            noHeight: frame(RIDGE, { ...RIGHT_ON, heightStrength: 0 }),
            crop: frame(RIDGE, RIGHT_ON, MATRIX, [0, 0, 8, 4]),
            glow: frame(GLOW, RIGHT_ON),
            low: frame(HIGH, { lights: [POINT], heightStrength: 0 }),
            high: frame(HIGH, { lights: [POINT] }),
        };
        PBR.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        DEVICE.dispose();
        return RESULTS;
    });
    assert.ok(RESULT.off.left[0] > RESULT.right.left[0] + 20, 'A ridge blocks the selected light');
    assert.ok(RESULT.right.left[0] > 0, 'Ambient remains visible');
    assert.equal(RESULT.right.right[0], RESULT.off.right[0]);
    assert.ok(RESULT.left.right[0] < RESULT.off.right[0], 'Shadow follows the light direction');
    assert.ok(
        RESULT.mirror.right[0] > RESULT.mirror.left[0],
        'Mirrored local coordinates follow the world light',
    );
    assert.deepEqual(RESULT.noShadowLight, RESULT.off);
    assert.deepEqual(RESULT.noHeight, RESULT.off);
    assert.ok(
        RESULT.crop.left[0] > RESULT.right.left[0],
        'Crop cannot sample the adjacent raised stripe',
    );
    assert.ok(RESULT.glow.left[2] > RESULT.right.left[2], 'Emission is not shadowed');
    assert.equal(RESULT.low.center[0], 0, 'Flat surface lies outside point radius');
    assert.ok(RESULT.high.center[0] > 0, 'Raised surface enters point radius');
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    return RESULT;
}
