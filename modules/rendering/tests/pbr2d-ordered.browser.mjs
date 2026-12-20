import assert from 'node:assert/strict';

/** Submit overlapping parts across render-state, GPU pose owner and instance limits. */
export async function exercisePbr2DOrdered(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            WebGLDevice: DEVICE_CLASS,
            Pbr2DRenderer: PBR_CLASS,
            PoseRenderer: POSE_CLASS,
            compilePoseChannels: COMPILE_POSES,
        } = await import('/dist/rendering.js');
        const SIZE = 32;
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = SIZE;
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
        });
        const PBR = new PBR_CLASS(DEVICE, {
            maxInstances: 3,
            lightingModels: ['pbr', 'unlit'],
            gpuPoses: true,
            atlas: { width: 16, height: 16, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(SIZE, SIZE);
        const PROJECTION = Float32Array.of(2 / SIZE, 0, 0, 0, -2 / SIZE, 0, -1, 1, 1);
        const LIT = { target: TARGET, projection: PROJECTION, ambient: [0.4, 0.4, 0.4] };
        const UNLIT = { target: TARGET, projection: PROJECTION, lightingModel: 'unlit' };
        const POSE_ASSET = COMPILE_POSES({
            parts: [{ id: 'body', parent: null, pivot: [0, 0] }],
            clips: {
                stretch: {
                    durationMs: 100,
                    loop: 'once',
                    keyframes: [
                        { timeMs: 0, parts: { body: { scaleX: 1 } } },
                        { timeMs: 100, parts: { body: { scaleX: 1.5 } } },
                    ],
                },
            },
        });
        function createPose() {
            const OWNER = new POSE_CLASS(DEVICE);
            const SOURCE = OWNER.createSource(POSE_ASSET);
            const POSE = OWNER.createInstance(SOURCE);
            return { owner: OWNER, source: SOURCE, pose: POSE };
        }
        const A = createPose();
        const B = createPose();
        function material(r, g, b) {
            return PBR.createMaterial({
                textures: { albedo: { width: 1, height: 1, data: Uint8Array.of(r, g, b, 255) } },
            });
        }
        const RED = material(255, 0, 0);
        const GREEN = material(0, 255, 0);
        const BLUE = material(0, 0, 255);
        const SPRITE = (material, x = 3, opacity = 0.55) => ({
            material,
            matrix: [24, 0, 0, 24, x, 4],
            opacity,
        });
        const POSED = ({ pose }, material, x) => ({
            material,
            matrix: [1, 0, 0, 1, x, 6],
            localRect: [0, 0, 15, 19],
            opacity: 0.45,
            pose,
            part: 0,
        });
        const COMMANDS = [
            { instance: SPRITE(RED), options: LIT },
            { instance: SPRITE(GREEN, 6), options: LIT },
            { instance: SPRITE(BLUE), options: LIT },
            { instance: SPRITE(RED, 1), options: LIT },
            { instance: SPRITE(BLUE, 2, 0.7), options: UNLIT },
            { instance: SPRITE(GREEN), options: LIT },
            { instance: POSED(A, GREEN, 6), options: LIT },
            { instance: POSED(B, RED, 10), options: LIT },
            { instance: SPRITE(RED, 0, 0.3), options: LIT },
        ];
        function frame(commands, ordered) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Ordered PBR frame unavailable');
            }
            for (const { owner: OWNER, pose: POSE } of [A, B]) {
                OWNER.beginFrame();
                if (
                    !OWNER.prepare(POSE, {
                        clipName: 'stretch',
                        elapsedMs: 55,
                        basePoses: [{ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1 }],
                        visible: [true],
                        morph: [0, 0],
                    })
                ) {
                    throw new Error('GPU pose unavailable');
                }
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            let report;
            if (ordered) {
                report = PBR.drawOrdered(commands);
            } else {
                for (const { instance: INSTANCE, options: OPTIONS } of commands) {
                    PBR.draw([INSTANCE], OPTIONS);
                }
            }
            const PIXELS = new Uint8Array(SIZE * SIZE * 4);
            DEVICE.gl.readPixels(0, 0, SIZE, SIZE, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
            DEVICE.unbindRenderTarget(TARGET);
            const DRAWS = DEVICE.endFrame().drawCalls;
            return { pixels: [...PIXELS], draws: DRAWS, error: DEVICE.gl.getError(), report };
        }
        const DIRECT = frame(COMMANDS, false);
        const ORDERED = frame(COMMANDS, true);
        const REORDERED = frame(
            [...COMMANDS.filter((command) => command.options === LIT), COMMANDS[4]],
            false,
        );
        for (const { owner: OWNER, source: SOURCE, pose: POSE } of [A, B]) {
            OWNER.deleteInstance(POSE);
            OWNER.deleteSource(SOURCE);
            OWNER.dispose();
        }
        PBR.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        DEVICE.dispose();
        return { direct: DIRECT, ordered: ORDERED, reordered: REORDERED };
    });
    assert.equal(RESULT.direct.draws, 9);
    assert.equal(RESULT.ordered.draws, 5);
    assert.deepEqual(RESULT.ordered.report, {
        instances: 9,
        runs: 5,
        draws: 5,
        splits: { options: 2, poseOwner: 1, capacity: 1 },
    });
    assert.deepEqual(
        RESULT.ordered.pixels,
        RESULT.direct.pixels,
        'Adjacent batching preserves the framebuffer exactly',
    );
    assert.notDeepEqual(
        RESULT.reordered.pixels,
        RESULT.direct.pixels,
        'Grouping across A–B–A changes visible overlap',
    );
    assert.equal(RESULT.ordered.error, 0);
    assert.equal(RESULT.direct.error, 0);
    assert.equal(RESULT.reordered.error, 0);
    return { directDraws: RESULT.direct.draws, ...RESULT.ordered.report, pixelsMatch: true };
}
