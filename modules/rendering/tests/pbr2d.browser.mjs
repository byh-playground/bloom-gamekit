import assert from 'node:assert/strict';

/** Shared-light scene with real texture arrays, ordered alpha and context restoration. */
export async function exercisePbr2D(page, materialCapacity = 0) {
    const RESULT = await page.evaluate(async (materialCapacity) => {
        const { WebGLDevice: DEVICE_CLASS, Pbr2DRenderer: RENDERER_CLASS } =
            await import('/dist/rendering.js');
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 64;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: false,
            checkGLErrors: true,
        });
        const RENDERER = new RENDERER_CLASS(DEVICE, {
            maxInstances: 1,
            maxLights: 2,
            lightingModels: ['pbr', 'lit', 'unlit'],
            materialCapacity,
            environment: {
                reflection: { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) },
                blurred: { width: 1, height: 1, data: Uint8Array.of(0, 255, 0, 255) },
                diffuse: [0.1, 0.2, 0.3],
            },
            atlas: { width: 32, height: 32, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const WHITE = [1, 1, 1];
        const BLACK = [0, 0, 0];
        const MATRIX = [64, 0, 0, 64, 0, 0];
        const MIRROR = [-64, 0, 0, 64, 64, 0];
        const PLANE = (r, g, b, a = 255) => ({
            width: 1,
            height: 1,
            data: Uint8Array.of(r, g, b, a),
        });
        const PLAIN = RENDERER.createMaterial({ textures: { albedo: PLANE(128, 128, 128) } });
        const OCCLUDED = RENDERER.createMaterial({
            textures: { albedo: PLANE(128, 128, 128), ormh: PLANE(128, 255, 0, 0) },
        });
        const GLOW = RENDERER.createMaterial({
            textures: { albedo: PLANE(0, 0, 0), emissive: PLANE(0, 128, 255, 0) },
            factors: { emissiveIntensity: 0.5 },
        });
        const RED = RENDERER.createMaterial({ textures: { albedo: PLANE(255, 0, 0, 128) } });
        const BLUE = RENDERER.createMaterial({ textures: { albedo: PLANE(0, 0, 255, 128) } });
        const NORMAL = RENDERER.createMaterial({
            textures: { albedo: PLANE(255, 255, 255), normal: PLANE(255, 128, 180, 0) },
        });
        const SIDE_LIGHT = [{ type: 'directional', direction: [1, 0, 0] }];
        const POINT_LIGHT = [{ type: 'point', position: [32, 32, 20], radius: 48, intensity: 2 }];
        const DISTANT_LIGHT = [
            { type: 'point', position: [128, 128, 20], radius: 48, intensity: 2 },
        ];
        function render(
            instances,
            ambient = WHITE,
            lights = [],
            lightingModel = 'pbr',
            environmentIntensity = 0,
        ) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Unexpected lost context');
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            RENDERER.draw(instances, {
                target: TARGET,
                projection: PROJECTION,
                ambient,
                lights,
                lightingModel,
                environmentIntensity,
            });
            const PIXELS = new Uint8Array(4);
            DEVICE.gl.readPixels(32, 32, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { pixel: [...PIXELS], error: DEVICE.gl.getError() };
        }
        const PLAIN_INSTANCE = { material: PLAIN, matrix: MATRIX };
        const OCCLUDED_INSTANCE = { material: OCCLUDED, matrix: MATRIX };
        const RESULTS = {
            plain: render([PLAIN_INSTANCE]),
            occluded: render([OCCLUDED_INSTANCE]),
            emission: render([{ material: GLOW, matrix: MATRIX }], BLACK),
            alpha: render([
                { material: RED, matrix: MATRIX },
                { material: BLUE, matrix: MATRIX },
            ]),
            normal: render([{ material: NORMAL, matrix: MATRIX }], BLACK, SIDE_LIGHT),
            mirrored: render([{ material: NORMAL, matrix: MIRROR }], BLACK, SIDE_LIGHT),
            point: render([PLAIN_INSTANCE], BLACK, POINT_LIGHT),
            distant: render([PLAIN_INSTANCE], BLACK, DISTANT_LIGHT),
            litNormal: render([{ material: NORMAL, matrix: MATRIX }], BLACK, SIDE_LIGHT, 'lit'),
            litMirrored: render([{ material: NORMAL, matrix: MIRROR }], BLACK, SIDE_LIGHT, 'lit'),
            litPoint: render([PLAIN_INSTANCE], BLACK, POINT_LIGHT, 'lit'),
            litDistant: render([PLAIN_INSTANCE], BLACK, DISTANT_LIGHT, 'lit'),
            litAO: render([OCCLUDED_INSTANCE], WHITE, [], 'lit'),
            litEmission: render([{ material: GLOW, matrix: MATRIX }], BLACK, [], 'lit'),
            unlit: render([PLAIN_INSTANCE], BLACK, POINT_LIGHT, 'unlit'),
            unlitNoLights: render([PLAIN_INSTANCE], WHITE, [], 'unlit'),
            unlitAO: render([OCCLUDED_INSTANCE], BLACK, SIDE_LIGHT, 'unlit'),
            unlitEmission: render([{ material: GLOW, matrix: MATRIX }], BLACK, [], 'unlit'),
            unlitAlpha: render(
                [
                    { material: RED, matrix: MATRIX },
                    { material: BLUE, matrix: MATRIX },
                ],
                BLACK,
                POINT_LIGHT,
                'unlit',
            ),
        };
        const SPRITE = new RENDERER_CLASS(DEVICE, {
            lightingProfile: 'sprite',
            materialCapacity,
            atlas: { width: 8, height: 8, layers: 1 },
        });
        const SPRITE_MATERIAL = SPRITE.createMaterial({
            textures: { albedo: PLANE(128, 96, 64), normal: PLANE(255, 128, 180, 0) },
        });
        function readSprite(matrix, lights) {
            DEVICE.beginFrame();
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            SPRITE.draw([{ material: SPRITE_MATERIAL, matrix }], {
                target: TARGET,
                projection: PROJECTION,
                lights,
            });
            const PIXELS = new Uint8Array(4);
            DEVICE.gl.readPixels(32, 32, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
            DEVICE.unbindRenderTarget(TARGET);
            DEVICE.endFrame();
            return { pixel: [...PIXELS], error: DEVICE.gl.getError() };
        }
        RESULTS.spriteAlbedo = readSprite(MATRIX, []);
        RESULTS.spriteFront = readSprite(MATRIX, SIDE_LIGHT);
        RESULTS.spriteBack = readSprite(MIRROR, SIDE_LIGHT);
        SPRITE.dispose();
        const SHEET = RENDERER.createMaterial({
            textures: {
                albedo: {
                    width: 2,
                    height: 1,
                    data: Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255),
                },
            },
        });
        RESULTS.crop = render(
            [{ material: SHEET, matrix: MATRIX, frame: [1, 0, 1, 1] }],
            WHITE,
            [],
            'unlit',
        );
        RESULTS.dimEmission = render(
            [{ material: GLOW, matrix: MATRIX, emissiveIntensity: 0.5 }],
            BLACK,
            [],
            'unlit',
        );
        RENDERER.releaseMaterial(SHEET);
        const REPLACED = RENDERER.createMaterial({ textures: { albedo: PLANE(255, 255, 0) } });
        RESULTS.reused = render([{ material: REPLACED, matrix: MATRIX }], WHITE, [], 'unlit');
        RENDERER.releaseMaterial(REPLACED);
        const ROUGH = RENDERER.createMaterial({
            textures: { albedo: PLANE(255, 255, 255) },
            factors: { metallic: 1, roughness: 1 },
        });
        RESULTS.environmentRough = render(
            [{ material: ROUGH, matrix: MATRIX }],
            BLACK,
            [],
            'pbr',
            1,
        );
        RENDERER.releaseMaterial(ROUGH);
        const SHINY = RENDERER.createMaterial({
            textures: { albedo: PLANE(255, 255, 255) },
            factors: { metallic: 1, roughness: 0 },
        });
        const METAL = [{ material: SHINY, matrix: MATRIX }];
        RESULTS.environmentShiny = render(METAL, BLACK, [], 'pbr', 1);
        RESULTS.environmentOff = render(METAL, BLACK, [], 'pbr', 0);
        RESULTS.environmentLit = render(METAL, BLACK, [], 'lit', 1);
        RESULTS.environmentUnlit = render(METAL, BLACK, [], 'unlit', 1);
        RESULTS.environmentDiffuse = render([PLAIN_INSTANCE], BLACK, [], 'pbr', 1);
        window.__pbr2dProbe = {
            canvas: CANVAS,
            device: DEVICE,
            renderer: RENDERER,
            target: TARGET,
            render: () => render(METAL, BLACK, [], 'pbr', 1),
            loss: DEVICE.gl.getExtension('WEBGL_lose_context'),
        };
        return RESULTS;
    }, materialCapacity);
    function near(actual, expected) {
        assert.ok(
            actual.every((value, i) => Math.abs(value - expected[i]) <= 2),
            actual + ' expected ' + expected,
        );
    }
    near(RESULT.plain.pixel, [55, 55, 55, 255]);
    near(RESULT.occluded.pixel, [28, 28, 28, 255]);
    near(RESULT.emission.pixel, [0, 28, 128, 255]);
    near(RESULT.alpha.pixel, [64, 0, 128, 192]);
    assert.ok(RESULT.normal.pixel[0] > 30, 'Normal faces the side light');
    near(RESULT.mirrored.pixel, [0, 0, 0, 255]);
    assert.ok(RESULT.point.pixel[0] > 0, 'Point light illuminates its radius');
    near(RESULT.distant.pixel, [0, 0, 0, 255]);
    assert.ok(RESULT.litNormal.pixel[0] > 30, 'Lit follows the normal direction');
    near(RESULT.litMirrored.pixel, [0, 0, 0, 255]);
    assert.ok(RESULT.litPoint.pixel[0] > 0);
    near(RESULT.litDistant.pixel, [0, 0, 0, 255]);
    near(RESULT.litAO.pixel, RESULT.occluded.pixel);
    near(RESULT.litEmission.pixel, RESULT.emission.pixel);
    near(RESULT.unlit.pixel, RESULT.plain.pixel);
    near(RESULT.unlitNoLights.pixel, RESULT.unlit.pixel);
    near(RESULT.unlitAO.pixel, RESULT.plain.pixel);
    near(RESULT.unlitEmission.pixel, RESULT.emission.pixel);
    near(RESULT.unlitAlpha.pixel, RESULT.alpha.pixel);
    near(RESULT.spriteAlbedo.pixel, [55, 30, 13, 255]);
    near(RESULT.spriteBack.pixel, [44, 24, 10, 255]);
    assert.ok(
        RESULT.spriteFront.pixel[0] > RESULT.spriteAlbedo.pixel[0],
        'Relief brightens the light-facing normal',
    );
    near(RESULT.crop.pixel, [0, 255, 0, 255]);
    near(RESULT.dimEmission.pixel, [0, 14, 64, 255]);
    near(RESULT.reused.pixel, [255, 255, 0, 255]);
    near(RESULT.environmentShiny.pixel, [254, 1, 0, 255]);
    near(RESULT.environmentRough.pixel, [0, 255, 0, 255]);
    near(RESULT.environmentOff.pixel, [0, 0, 0, 255]);
    near(RESULT.environmentLit.pixel, RESULT.environmentShiny.pixel);
    near(RESULT.environmentUnlit.pixel, [255, 255, 255, 255]);
    assert.ok(RESULT.environmentDiffuse.pixel.slice(0, 3).every((v) => v > 0));
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    assert.equal(
        await page.evaluate(() => {
            const PROBE = window.__pbr2dProbe;
            if (!PROBE.loss) {
                return false;
            }
            PROBE.loss.loseContext();
            return true;
        }),
        true,
        'PBR material restoration requires WEBGL_lose_context',
    );
    await page.waitForFunction(() => window.__pbr2dProbe.device.state === 'lost');
    await page.evaluate(() => window.__pbr2dProbe.loss.restoreContext());
    await page.waitForFunction(() => window.__pbr2dProbe.device.state === 'ready');
    const RESTORED = await page.evaluate(() => {
        const PROBE = window.__pbr2dProbe;
        const RESULT = PROBE.render();
        PROBE.renderer.dispose();
        PROBE.device.deleteRenderTarget(PROBE.target);
        const BYTES = PROBE.device.stats.gpuTextureBytes;
        PROBE.device.dispose();
        PROBE.canvas.remove();
        delete window.__pbr2dProbe;
        return { ...RESULT, remainingTextureBytes: BYTES };
    });
    near(RESTORED.pixel, RESULT.environmentShiny.pixel);
    assert.equal(RESTORED.error, 0);
    assert.equal(RESTORED.remainingTextureBytes, 0);
    return { ...RESULT, restored: RESTORED };
}
