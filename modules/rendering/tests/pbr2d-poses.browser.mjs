import assert from 'node:assert/strict';

/** A sprite-only GPU pose owner drives animated PBR parts and their world shadows, including restoration. */
export async function exercisePbr2DPoses(page, materialCapacity = 0) {
    const RESULT = await page.evaluate(async (materialCapacity) => {
        const {
            WebGLDevice: DEVICE_CLASS,
            PoseRenderer: POSE_CLASS,
            Pbr2DRenderer: PBR_CLASS,
            compilePoseChannels: COMPILE_POSES,
        } = await import('/dist/rendering.js');
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 64;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
        });
        const POSES = new POSE_CLASS(DEVICE);
        const PBR = new PBR_CLASS(DEVICE, {
            gpuPoses: true,
            lightingModels: ['pbr', 'lit', 'unlit'],
            materialCapacity,
            tiledLights: materialCapacity ? { width: 64, height: 64, tileSize: 16 } : null,
            heightLighting: true,
            maxShadowSteps: 4,
            maxInstances: 2,
            maxLights: 2,
            worldShadows: { width: 64, height: 64, maxSteps: 16 },
            atlas: { width: 16, height: 16, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const SOURCE = POSES.createSource(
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
        const A = POSES.createInstance(SOURCE);
        const B = POSES.createInstance(SOURCE);
        const BASE = Array.from({ length: 2 }, () => ({
            x: 0,
            y: 0,
            rotation: 0,
            scaleX: 1,
            scaleY: 1,
            opacity: 1,
        }));
        const OPTIONS = {
            clipName: 'rotate',
            basePoses: BASE,
            visible: [true, true],
            morph: [0, 0],
        };
        const PLANE = (r, g, b) => ({ width: 1, height: 1, data: Uint8Array.of(r, g, b, 255) });
        const BODY = PBR.createMaterial({ textures: { albedo: PLANE(0, 0, 255) } });
        const ARM = PBR.createMaterial({
            textures: { albedo: PLANE(255, 255, 255), normal: PLANE(255, 128, 180) },
        });
        const STATIC = { material: BODY, matrix: [4, 0, 0, 4, 0, 0] };
        const FIRST = {
            material: ARM,
            matrix: [1, 0, 0, 1, 32, 16],
            pose: A,
            part: 1,
            localRect: [0, -8, 16, 16],
        };
        const SECOND = { ...FIRST, matrix: [1, 0, 0, 1, 32, 48], pose: B };
        const GROUND = { material: BODY, matrix: [64, 0, 0, 64, 0, 0] };
        const CASTER = { ...FIRST, z: 24 };
        const CAST_LIGHT = [
            { type: 'directional', direction: [1, 0, 0.5], intensity: 2, castShadow: true },
        ];
        const WHITE = [1, 1, 1];
        const SIDE = [{ type: 'directional', direction: [1, 0, 0], intensity: 2 }];
        function pixel(x, y) {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 63 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        }
        function frame(
            instances,
            aTime,
            bTime,
            ambient,
            lights,
            visible = true,
            cast = false,
            model = 'pbr',
        ) {
            if (!DEVICE.beginFrame()) {
                throw new Error('PBR pose frame failed');
            }
            POSES.beginFrame();
            if (
                !POSES.prepare(A, { ...OPTIONS, elapsedMs: aTime, visible: [true, visible] }) ||
                !POSES.prepare(B, { ...OPTIONS, elapsedMs: bTime })
            ) {
                throw new Error('GPU keyframes unavailable');
            }
            if (cast) {
                PBR.prepareWorldShadows([CASTER], { bounds: [0, 0, 64, 64], maxHeight: 32 });
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            PBR.draw(instances, {
                target: TARGET,
                projection: PROJECTION,
                lightingModel: model,
                ambient,
                lights,
                worldShadowSteps: cast ? 16 : 0,
                worldShadowBias: 0.25,
            });
            const PIXELS = [
                pixel(40, 16),
                pixel(24, 16),
                pixel(40, 48),
                pixel(24, 48),
                pixel(2, 2),
            ];
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { pixels: PIXELS, error: DEVICE.gl.getError() };
        }
        const FIRST_FRAME = frame([STATIC, FIRST, SECOND], 0, 100, WHITE, []);
        const SECOND_FRAME = frame([STATIC, FIRST, SECOND], 100, 0, WHITE, []);
        const LIT = frame([FIRST, SECOND], 0, 100, [0, 0, 0], SIDE);
        const HIDDEN = frame([FIRST, SECOND], 0, 0, WHITE, [], false);
        const STATIC_FRAME = frame([STATIC], 0, 100, WHITE, []);
        const CAST_RIGHT = frame([GROUND], 0, 100, [0.1, 0.1, 0.1], CAST_LIGHT, true, true);
        const CAST_LEFT = frame([GROUND], 100, 0, [0.1, 0.1, 0.1], CAST_LIGHT, true, true);
        const CAST_HIDDEN = frame([GROUND], 0, 100, [0.1, 0.1, 0.1], CAST_LIGHT, false, true);
        const FAST = frame([FIRST, SECOND], 0, 100, [0, 0, 0], SIDE, true, false, 'lit');
        const UNLIT = frame([STATIC, FIRST, SECOND], 0, 100, [0, 0, 0], SIDE, true, false, 'unlit');
        window.__pbrPoseProbe = {
            device: DEVICE,
            loss: DEVICE.gl.getExtension('WEBGL_lose_context'),
            render: () => frame([GROUND], 0, 100, [0.1, 0.1, 0.1], CAST_LIGHT, true, true),
            dispose() {
                POSES.deleteInstance(A);
                POSES.deleteInstance(B);
                POSES.deleteSource(SOURCE);
                POSES.dispose();
                PBR.dispose();
                DEVICE.deleteRenderTarget(TARGET);
                const REMAINING = DEVICE.stats.gpuTextureBytes + DEVICE.stats.gpuBufferBytes;
                DEVICE.dispose();
                CANVAS.remove();
                return REMAINING;
            },
        };
        return {
            first: FIRST_FRAME,
            second: SECOND_FRAME,
            lit: LIT,
            hidden: HIDDEN,
            static: STATIC_FRAME,
            castRight: CAST_RIGHT,
            castLeft: CAST_LEFT,
            castHidden: CAST_HIDDEN,
            fast: FAST,
            unlit: UNLIT,
        };
    }, materialCapacity);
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
    assert.ok(RESULT.fast.pixels[0][0] > 30, 'Lit GPU pose rotates normal');
    assert.equal(RESULT.fast.pixels[3][0], 0);
    assert.deepEqual(
        RESULT.unlit.pixels,
        RESULT.first.pixels,
        'Unlit GPU pose shares the same transform',
    );
    assert.equal(RESULT.hidden.pixels[0][3], 0, 'Pose visibility is applied');
    assert.equal(RESULT.hidden.pixels[2][0], 255);
    assert.equal(RESULT.static.pixels[4][2], 255, 'Static rendering remains available');
    assert.ok(
        RESULT.castLeft.pixels[0][2] > RESULT.castRight.pixels[0][2] + 20,
        'Animated caster rotates its shadow',
    );
    assert.deepEqual(
        RESULT.castLeft.pixels[0],
        RESULT.castHidden.pixels[0],
        'Hidden caster does not block light',
    );
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    assert.equal(
        await page.evaluate(() => {
            const PROBE = window.__pbrPoseProbe;
            if (!PROBE.loss) {
                return false;
            }
            PROBE.loss.loseContext();
            return true;
        }),
        true,
    );
    await page.waitForFunction(() => window.__pbrPoseProbe.device.state === 'lost');
    await page.evaluate(() => window.__pbrPoseProbe.loss.restoreContext());
    await page.waitForFunction(() => window.__pbrPoseProbe.device.state === 'ready');
    const RESTORED = await page.evaluate(() => {
        const PROBE = window.__pbrPoseProbe;
        const FRAME = PROBE.render();
        const REMAINING = PROBE.dispose();
        delete window.__pbrPoseProbe;
        return { frame: FRAME, remaining: REMAINING };
    });
    assert.deepEqual(RESTORED.frame, RESULT.castRight);
    assert.equal(RESTORED.remaining, 0);
    return { ...RESULT, restored: RESTORED };
}
