import assert from 'node:assert/strict';

/** Existing VectorContext/MeshRenderer GPU poses feed the PBR pipeline without CPU part evaluation. */
export async function exercisePbr2DPoses(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            WebGLDevice: DEVICE_CLASS,
            VectorContext: CONTEXT_CLASS,
            Pbr2DRenderer: PBR_CLASS,
            compilePoseChannels: COMPILE_POSES,
        } = await import('/dist/rendering.js');
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 64;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, { alpha: false, antialias: false, depth: false, stencil: false });
        const CONTEXT = new CONTEXT_CLASS(DEVICE);
        const MESHES = CONTEXT.acquireMeshRenderer();
        const PBR = new PBR_CLASS(DEVICE, {
            gpuPoses: true,
            maxLights: 32,
            atlas: { width: 16, height: 16, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const SOURCE = MESHES.createPoseSource(
            COMPILE_POSES({
                parts: [
                    { id: 'body', parent: null, pivot: [0, 0] },
                    { id: 'arm', parent: 'body', pivot: [0, 0] },
                ],
                clips: {
                    rotate: {
                        durationMs: 100,
                        loop: 'once',
                        keyframes: [
                            { timeMs: 0, parts: { arm: { rotation: 0, opacity: 1 } } },
                            { timeMs: 100, parts: { arm: { rotation: Math.PI, opacity: 1 } } },
                        ],
                    },
                },
            }),
        );
        const A = MESHES.createPoseInstance(SOURCE);
        const B = MESHES.createPoseInstance(SOURCE);
        const BASE = Array.from({ length: 2 }, () => ({
            x: 0,
            y: 0,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            opacity: 1,
        }));
        const OPTIONS = { clipName: 'rotate', basePoses: BASE, visible: [true, true], morph: [0, 0] };
        const PLANE = (r, g, b) => ({ width: 1, height: 1, data: Uint8Array.of(r, g, b, 255) });
        const BODY = PBR.createMaterial({ textures: { albedo: PLANE(0, 0, 255) } });
        const ARM = PBR.createMaterial({
            textures: { albedo: PLANE(255, 255, 255), normal: PLANE(255, 128, 180) },
        });
        const STATIC = { material: BODY, matrix: [4, 0, 0, 4, 0, 0] };
        const FIRST = { material: ARM, matrix: [1, 0, 0, 1, 32, 16], pose: A, part: 1, localRect: [0, -8, 16, 16] };
        const SECOND = { ...FIRST, matrix: [1, 0, 0, 1, 32, 48], pose: B };
        const WHITE = [1, 1, 1];
        const SIDE = [{ type: 'directional', direction: [1, 0, 0], intensity: 2 }];
        function pixel(x, y) {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 63 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        }
        function frame(instances, aTime, bTime, ambient, lights, visible = true) {
            if (!CONTEXT.beginFrame()) {
                throw new Error('PBR pose frame failed');
            }
            if (
                !MESHES.preparePose(A, { ...OPTIONS, elapsedMs: aTime, visible: [true, visible] }) ||
                !MESHES.preparePose(B, { ...OPTIONS, elapsedMs: bTime })
            ) {
                throw new Error('GPU keyframes unavailable');
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            const DRAWS = PBR.draw(instances, { target: TARGET, projection: PROJECTION, ambient, lights });
            const PIXELS = [pixel(40, 16), pixel(24, 16), pixel(40, 48), pixel(24, 48), pixel(2, 2)];
            DEVICE.unbindRenderTarget(TARGET);
            CONTEXT.endFrame();
            const STATS = DEVICE.stats;
            return {
                draws: DRAWS,
                total: STATS.drawCalls,
                bytes: STATS.bufferBytes,
                pixels: PIXELS,
                pose: MESHES.poseStats(),
                error: DEVICE.gl.getError(),
            };
        }
        const FIRST_FRAME = frame([STATIC, FIRST, SECOND], 0, 100, WHITE, []);
        const SECOND_FRAME = frame([STATIC, FIRST, SECOND], 100, 0, WHITE, []);
        const LIT = frame([FIRST, SECOND], 0, 100, [0, 0, 0], SIDE);
        const HIDDEN = frame([FIRST, SECOND], 0, 0, WHITE, [], false);
        const POPULATION = Array.from({ length: 2049 }, (_, i) =>
            i % 2
                ? { ...FIRST, matrix: [0.0625, 0, 0, 0.0625, i % 64, (i >> 6) % 64] }
                : { ...SECOND, matrix: [0.0625, 0, 0, 0.0625, i % 64, (i >> 6) % 64] },
        );
        const LIGHTS = Array.from({ length: 20 }, (_, i) => ({
            type: 'point',
            position: [i * 3, 16, 25],
            radius: 48,
            intensity: 0.3,
        }));
        const STRESS = frame(POPULATION, 0, 100, WHITE, LIGHTS);
        const STATIC_FRAME = frame([STATIC], 0, 100, WHITE, []);
        MESHES.deletePoseInstance(A);
        MESHES.deletePoseInstance(B);
        MESHES.deletePoseSource(SOURCE);
        PBR.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        CONTEXT.dispose();
        const REMAINING = DEVICE.stats.gpuTextureBytes + DEVICE.stats.gpuBufferBytes;
        DEVICE.dispose();
        CANVAS.remove();
        return {
            first: FIRST_FRAME,
            second: SECOND_FRAME,
            lit: LIT,
            hidden: HIDDEN,
            stress: STRESS,
            static: STATIC_FRAME,
            remaining: REMAINING,
        };
    });
    assert.equal(RESULT.first.pixels[0][0], 255);
    assert.equal(RESULT.first.pixels[1][3], 0);
    assert.equal(RESULT.first.pixels[2][3], 0);
    assert.equal(RESULT.first.pixels[3][0], 255);
    assert.equal(RESULT.first.pixels[4][2], 255);
    assert.equal(RESULT.second.pixels[0][3], 0);
    assert.equal(RESULT.second.pixels[1][0], 255);
    assert.equal(RESULT.second.pixels[2][0], 255);
    assert.equal(RESULT.second.pixels[3][3], 0);
    assert.ok(RESULT.lit.pixels[0][0] > 30, 'Normal follows the arm facing the light');
    assert.equal(RESULT.lit.pixels[3][0], 0, 'Rotated normal faces away');
    assert.equal(RESULT.hidden.pixels[0][3], 0, 'Pose visibility is applied');
    assert.equal(RESULT.hidden.pixels[2][0], 255);
    assert.equal(RESULT.first.total, 1, 'Static and animated parts share one draw');
    assert.equal(RESULT.first.bytes, 3 * 184);
    assert.equal(RESULT.stress.draws, 2);
    assert.equal(RESULT.stress.total, 2, '20 lights and GPU poses do not multiply draw calls');
    assert.equal(RESULT.stress.bytes, 2049 * 184);
    assert.equal(RESULT.static.total, 1);
    assert.equal(RESULT.remaining, 0);
    for (const ROW of [RESULT.first, RESULT.second, RESULT.lit, RESULT.hidden, RESULT.stress, RESULT.static]) {
        assert.equal(ROW.error, 0);
        assert.equal(ROW.pose.cpuDrawInstances, 0);
        assert.equal(ROW.pose.cpuPoseUploadBytes, 0);
    }
    return RESULT;
}
