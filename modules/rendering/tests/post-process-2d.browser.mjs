import assert from 'node:assert/strict';

/** A bright emissive part on a linear opaque scene, followed by display resolve and optional bloom. */
export async function exercisePostProcess2D(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            WebGLDevice: DEVICE_CLASS,
            Pbr2DRenderer: PBR_CLASS,
            PostProcess2D: POST_CLASS,
        } = await import('/dist/rendering.js');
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
        const PBR = new PBR_CLASS(DEVICE, { atlas: { width: 16, height: 16, layers: 1 } });
        const LDR = new POST_CLASS(DEVICE, { width: 64, height: 64 });
        const HDR = new POST_CLASS(DEVICE, { width: 64, height: 64, hdr: true, bloomScale: 0.5 });
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const PLANE = (r, g, b, a = 255) => ({
            width: 1,
            height: 1,
            data: Uint8Array.of(r, g, b, a),
        });
        const GLOW = PBR.createMaterial({
            textures: { albedo: PLANE(0, 0, 0, 128), emissive: PLANE(255, 128, 0) },
            factors: { emissiveIntensity: 6 },
        });
        const INSTANCES = [{ material: GLOW, matrix: [8, 0, 0, 8, 28, 28] }];
        function pixel(x, y) {
            const DATA = new Uint8Array(4);
            DEVICE.gl.readPixels(x, 63 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, DATA);
            return [...DATA];
        }
        function frame(post, options) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Post process frame unavailable');
            }
            DEVICE.bindRenderTarget(post.target);
            DEVICE.clear({ color: [0, 0, 0, 1] });
            PBR.draw(INSTANCES, { target: post.target, projection: PROJECTION });
            DEVICE.unbindRenderTarget(post.target);
            post.resolve(options);
            const PIXELS = { center: pixel(32, 32), outside: pixel(40, 32), far: pixel(0, 0) };
            DEVICE.endFrame();
            return { ...PIXELS, error: DEVICE.gl.getError() };
        }
        const RESULTS = {
            ldr: frame(LDR, { exposure: 0.25 }),
            hdr: frame(HDR, { exposure: 0.25 }),
            filmic: frame(HDR, { exposure: 0.25, toneMapping: 'filmic' }),
            bloom: frame(HDR, { exposure: 0.25, bloomIntensity: 1 }),
            off: frame(HDR, { exposure: 0.25 }),
        };
        window.__postProcessProbe = {
            device: DEVICE,
            canvas: CANVAS,
            pbr: PBR,
            ldr: LDR,
            hdr: HDR,
            frame: () => frame(HDR, { exposure: 0.25, bloomIntensity: 1 }),
            loss: DEVICE.gl.getExtension('WEBGL_lose_context'),
        };
        return RESULTS;
    });
    // Premultiplied 6*128/255 red is ~3 in HDR, but clips to 1 in LDR before exposure.
    assert.ok(Math.abs(RESULT.ldr.center[0] - 137) <= 2);
    assert.ok(Math.abs(RESULT.hdr.center[0] - 225) <= 3);
    assert.notDeepEqual(RESULT.filmic.center, RESULT.hdr.center);
    assert.equal(RESULT.hdr.outside[0], 0);
    assert.ok(RESULT.bloom.outside[0] > 0, 'Bloom spreads high radiance into surrounding pixels');
    assert.equal(RESULT.bloom.far[0], 0, 'Bloom has a bounded neighborhood');
    assert.deepEqual(RESULT.off, RESULT.hdr, 'Disabling bloom does not leave a stale halo');
    for (const ROW of Object.values(RESULT)) {
        assert.equal(ROW.error, 0);
    }
    assert.equal(
        await page.evaluate(() => {
            const PROBE = window.__postProcessProbe;
            if (!PROBE.loss) {
                return false;
            }
            PROBE.loss.loseContext();
            return true;
        }),
        true,
    );
    await page.waitForFunction(() => window.__postProcessProbe.device.state === 'lost');
    await page.evaluate(() => window.__postProcessProbe.loss.restoreContext());
    await page.waitForFunction(() => window.__postProcessProbe.device.state === 'ready');
    const RESTORED = await page.evaluate(() => {
        const PROBE = window.__postProcessProbe,
            FRAME = PROBE.frame();
        PROBE.hdr.dispose();
        PROBE.ldr.dispose();
        PROBE.pbr.dispose();
        const REMAINING = PROBE.device.stats.gpuTextureBytes + PROBE.device.stats.gpuBufferBytes;
        PROBE.device.dispose();
        PROBE.canvas.remove();
        delete window.__postProcessProbe;
        return { frame: FRAME, remaining: REMAINING };
    });
    assert.deepEqual(RESTORED.frame, RESULT.bloom);
    assert.equal(RESTORED.remaining, 0);
    return { ...RESULT, restored: RESTORED };
}
