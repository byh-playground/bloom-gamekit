import assert from 'node:assert/strict';

/** Shared-light scene with real texture arrays, ordered alpha, and measured device draw/upload counters. */
export async function exercisePbr2D(page) {
    const RESULT = await page.evaluate(async () => {
        const { WebGLDevice: DEVICE_CLASS, Pbr2DRenderer: RENDERER_CLASS } = await import('/dist/rendering.js');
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
            maxInstances: 2048,
            maxLights: 32,
            atlas: { width: 32, height: 32, layers: 1 },
        });
        const TARGET = DEVICE.createRenderTarget(64, 64);
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const WHITE = [1, 1, 1];
        const BLACK = [0, 0, 0];
        const MATRIX = [64, 0, 0, 64, 0, 0];
        const MIRROR = [-64, 0, 0, 64, 64, 0];
        const PLANE = (r, g, b, a = 255) => ({ width: 1, height: 1, data: Uint8Array.of(r, g, b, a) });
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
        const POINT_LIGHTS = Array.from({ length: 32 }, (_, i) => ({
            type: 'point',
            position: [8 + i * 6, 32, 20],
            color: [1, 0.8, 0.5],
            intensity: 0.5,
            radius: 48,
        }));
        function render(instances, ambient = WHITE, lights = []) {
            const UPLOADS = DEVICE.stats.imageTexUploadCount;
            if (!DEVICE.beginFrame()) {
                throw new Error('Unexpected lost context');
            }
            DEVICE.bindRenderTarget(TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            const DRAWS = RENDERER.draw(instances, { target: TARGET, projection: PROJECTION, ambient, lights });
            const PIXELS = new Uint8Array(4);
            DEVICE.gl.readPixels(32, 32, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS);
            DEVICE.unbindRenderTarget(TARGET);
            const STATS = DEVICE.endFrame();
            return {
                pixel: [...PIXELS],
                draws: STATS.drawCalls,
                reportedDraws: DRAWS,
                bytes: STATS.bufferBytes,
                uploads: DEVICE.stats.imageTexUploadCount - UPLOADS,
                error: DEVICE.gl.getError(),
            };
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
            population: [],
        };
        for (const COUNT of [1, 100, 500, 1000, 2000, 2048, 2049, 4097]) {
            const INSTANCES = Array.from({ length: COUNT }, (_, i) => ({
                material: i % 2 ? PLAIN : OCCLUDED,
                matrix: [1, 0, 0, 1, i % 64, Math.floor(i / 64) % 64],
            }));
            for (const LIGHT_COUNT of [0, 1, 4, 8, 20, 32]) {
                RESULTS.population.push({
                    count: COUNT,
                    lights: LIGHT_COUNT,
                    ...render(INSTANCES, BLACK, POINT_LIGHTS.slice(0, LIGHT_COUNT)),
                });
            }
        }
        window.__pbr2dProbe = {
            canvas: CANVAS,
            device: DEVICE,
            renderer: RENDERER,
            target: TARGET,
            render: () => render([OCCLUDED_INSTANCE]),
            loss: DEVICE.gl.getExtension('WEBGL_lose_context'),
        };
        return RESULTS;
    });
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
    for (const ROW of RESULT.population) {
        assert.equal(ROW.draws, Math.ceil(ROW.count / 2048));
        assert.equal(ROW.reportedDraws, ROW.draws);
        assert.equal(ROW.bytes, ROW.count * 160);
        assert.equal(ROW.uploads, 0);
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
    near(RESTORED.pixel, RESULT.occluded.pixel);
    assert.equal(RESTORED.error, 0);
    assert.equal(RESTORED.remainingTextureBytes, 0);
    return { ...RESULT, restored: RESTORED };
}
