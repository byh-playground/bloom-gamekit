import assert from 'node:assert/strict';

/** Two overlapping casters project across a separate receiver; light movement reverses the shadow. */
export async function exercisePbr2DWorldShadows(page, materialCapacity = 0) {
    const RESULT = await page.evaluate(async (materialCapacity) => {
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
            lightingModels: ['lit'],
            materialCapacity,
            tiledLights: materialCapacity ? { width: 64, height: 64, tileSize: 16 } : null,
            maxLights: 2,
            spotLights: true,
            maxInstances: 1,
            worldShadows: { width: 64, height: 64, maxSteps: 16 },
            atlas: { width: 32, height: 32, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const BOUNDS = [0, 0, 64, 64];
        const PLANE = (r, g, b, a = 255) => ({
            width: 1,
            height: 1,
            data: Uint8Array.of(r, g, b, a),
        });
        const FLOOR = PBR.createMaterial({ textures: { albedo: PLANE(220, 220, 220) } });
        const BLOCK = PBR.createMaterial({ textures: { albedo: PLANE(220, 220, 220) } });
        const CLEAR = PBR.createMaterial({ textures: { albedo: PLANE(255, 255, 255, 0) } });
        const RELIEF = PBR.createMaterial({
            textures: { albedo: PLANE(220, 220, 220), ormh: PLANE(255, 255, 0) },
            factors: { heightScale: 1 },
        });
        const RECEIVER = { material: FLOOR, matrix: [64, 0, 0, 64, 0, 0], z: 0 };
        const HIGH = { material: BLOCK, matrix: [12, 0, 0, 24, 26, 20], z: 24 };
        const LOW = { ...HIGH, z: 4 };
        const HOLE = { ...HIGH, material: CLEAR };
        const HILL = { ...HIGH, material: RELIEF, z: 0 };
        const RIGHT = {
            type: 'directional',
            direction: [1, 0, 0.5],
            intensity: 3,
            castShadow: true,
        };
        const LEFT = { ...RIGHT, direction: [-1, 0, 0.5] };
        const POINT = {
            type: 'point',
            position: [56, 32, 24],
            radius: 100,
            intensity: 4,
            castShadow: true,
        };
        const SPOT = {
            ...POINT,
            type: 'spot',
            direction: [-1, 0, -0.5],
            innerAngle: Math.PI / 4,
            outerAngle: Math.PI / 3,
        };
        const AMBIENT = [0.1, 0.1, 0.1];
        function pixel(x, y) {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 63 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        }
        function frame(casters, lights, steps = 16, receiver = RECEIVER, heightStrength = 1) {
            if (!DEVICE.beginFrame()) {
                throw new Error('World shadow scene unavailable');
            }
            PBR.prepareWorldShadows(casters, { bounds: BOUNDS, maxHeight: 32, heightStrength });
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 1] });
            PBR.draw([receiver], {
                target: TARGET,
                projection: PROJECTION,
                lights,
                ambient: AMBIENT,
                heightStrength,
                worldShadowSteps: steps,
                worldShadowBias: 0.25,
            });
            const PIXELS = { left: pixel(16, 32), right: pixel(48, 32), upper: pixel(16, 4) };
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { ...PIXELS, error: DEVICE.gl.getError() };
        }
        const RESULTS = {
            off: frame([HIGH, LOW], [RIGHT], 0),
            right: frame([HIGH, LOW], [RIGHT]),
            reversed: frame([LOW, HIGH], [RIGHT]),
            left: frame([HIGH], [LEFT]),
            point: frame([HIGH], [POINT]),
            pointOff: frame([HIGH], [POINT], 0),
            spot: frame([HIGH], [SPOT]),
            spotOff: frame([HIGH], [SPOT], 0),
            spotUnselected: frame([HIGH], [{ ...SPOT, castShadow: false }]),
            transparent: frame([HOLE], [RIGHT]),
            hill: frame([HILL], [RIGHT]),
            hillFlat: frame([HILL], [RIGHT], 16, RECEIVER, 0),
            unselected: frame([HIGH], [{ ...RIGHT, castShadow: false }]),
            raised: frame([HIGH], [RIGHT], 16, { ...RECEIVER, z: 28 }),
            empty: frame([], [RIGHT]),
        };
        PBR.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        DEVICE.dispose();
        return RESULTS;
    }, materialCapacity);
    assert.ok(
        RESULT.off.left[0] > RESULT.right.left[0] + 20,
        'Separate caster shadows a lower receiver',
    );
    assert.equal(RESULT.right.right[0], RESULT.off.right[0]);
    assert.equal(RESULT.right.upper[0], RESULT.off.upper[0]);
    assert.deepEqual(
        RESULT.reversed,
        RESULT.right,
        'Maximum height does not depend on caster order',
    );
    assert.ok(RESULT.left.right[0] < RESULT.off.right[0], 'Shadow follows the light');
    assert.ok(RESULT.point.left[0] < RESULT.pointOff.left[0], 'Point rays stop at the light');
    assert.ok(RESULT.spot.left[0] < RESULT.spotOff.left[0], 'Spot shadow follows the point ray');
    assert.deepEqual(
        RESULT.spotUnselected,
        RESULT.spotOff,
        'Spot type bit does not enable world shadows',
    );
    assert.deepEqual(RESULT.transparent, RESULT.off);
    assert.ok(
        RESULT.hill.left[0] < RESULT.hillFlat.left[0],
        'ORMH height contributes to the caster map',
    );
    assert.deepEqual(RESULT.hillFlat, RESULT.off);
    assert.deepEqual(RESULT.unselected, RESULT.off);
    assert.deepEqual(RESULT.raised, RESULT.off, 'Higher receiver remains lit');
    assert.deepEqual(RESULT.empty, RESULT.off, 'No stale occluders after clear');
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    return RESULT;
}
