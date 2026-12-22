import assert from 'node:assert/strict';

/** A bright emissive part on a linear opaque scene, followed by display resolve and optional bloom. */
export async function exercisePostProcess2D(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            WebGLDevice: DEVICE_CLASS,
            Pbr2DRenderer: PBR_CLASS,
            PostProcess2D: POST_CLASS,
            POST_PROCESS_QUALITY_PRESETS: PRESETS,
            resolvePostProcessPreset: RESOLVE_PRESET,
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
        const PLANE = (r, g, b, a = 255) => ({ width: 1, height: 1, data: Uint8Array.of(r, g, b, a) });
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
            const PIXELS = { center: pixel(32, 32), outside: pixel(40, 32), far: pixel(0, 0), edge: pixel(35, 32) };
            DEVICE.endFrame();
            return { ...PIXELS, error: DEVICE.gl.getError() };
        }
        const RESULTS = {
            ldr: frame(LDR, { exposure: 0.25 }),
            hdr: frame(HDR, { exposure: 0.25 }),
            filmic: frame(HDR, { exposure: 0.25, toneMapping: 'filmic' }),
            bloom: frame(HDR, { exposure: 0.25, bloomIntensity: 1 }),
            off: frame(HDR, { exposure: 0.25 }),
            // Neutral grading defaults must not move a single pixel.
            neutralGrade: frame(HDR, {
                exposure: 0.25,
                vignette: 0,
                chromaticAberration: 0,
                saturation: 1,
                contrast: 1,
                splitTone: 0,
                grain: 0,
            }),
            chromatic: frame(HDR, { exposure: 0.25, chromaticAberration: 16 }),
        };
        // Uniform linear color scene for grading checks that need a lit corner and shadow/highlight range.
        function flatFrame(options, clear = [0.5, 0.25, 0.125, 1]) {
            if (!DEVICE.beginFrame()) {
                throw new Error('Post process frame unavailable');
            }
            DEVICE.bindRenderTarget(LDR.target);
            DEVICE.clear({ color: clear });
            DEVICE.unbindRenderTarget(LDR.target);
            LDR.resolve(options);
            const ROW = [];
            for (let x = 8; x < 56; x += 8) {
                ROW.push(pixel(x, 32)[0]);
            }
            const PIXELS = { center: pixel(32, 32), corner: pixel(1, 1), row: ROW };
            DEVICE.endFrame();
            return PIXELS;
        }
        RESULTS.flat = flatFrame({});
        RESULTS.vignette = flatFrame({ vignette: 0.6 });
        RESULTS.desaturated = flatFrame({ saturation: 0 });
        RESULTS.contrast = flatFrame({ contrast: 2 });
        RESULTS.splitShadow = flatFrame({ splitTone: 1 }, [0.04, 0.04, 0.04, 1]);
        RESULTS.splitHighlight = flatFrame({ splitTone: 1 }, [0.9, 0.9, 0.9, 1]);
        RESULTS.grainA = flatFrame({ grain: 0.4 });
        RESULTS.grainB = flatFrame({ grain: 0.4 });
        // Preset resolution: HDR fallback, backing-pixel cap, DPR cap, overrides.
        const NO_HDR = { halfFloatRenderTargetsSupported: false, maxTextures: 16 },
            HDR_CAPS = { halfFloatRenderTargetsSupported: true, maxTextures: 16 };
        RESULTS.presets = {
            med: RESOLVE_PRESET(HDR_CAPS, { width: 390, height: 844, devicePixelRatio: 3 }),
            fallback: RESOLVE_PRESET(NO_HDR, { tier: 'high', overrides: { hdr: true, vignette: 0.1 } }),
            capped: RESOLVE_PRESET(HDR_CAPS, {
                tier: 'high',
                width: 1920,
                height: 1080,
                devicePixelRatio: 2,
            }),
            high: RESOLVE_PRESET(HDR_CAPS, { tier: 'high', width: 390, height: 844, devicePixelRatio: 2 }),
            lowDpr: RESOLVE_PRESET(HDR_CAPS, { tier: 'low', devicePixelRatio: 3 }).dpr,
            frozen: Object.isFrozen(PRESETS.med),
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
    assert.deepEqual(RESULT.neutralGrade, RESULT.hdr, 'Neutral grading defaults are pixel-identical');
    assert.ok(RESULT.chromatic.edge[0] < RESULT.hdr.edge[0], 'Chromatic aberration pulls red outward at the edge');
    assert.ok(RESULT.vignette.corner[0] < RESULT.flat.corner[0] - 20, 'Vignette darkens corners');
    assert.ok(Math.abs(RESULT.vignette.center[0] - RESULT.flat.center[0]) <= 2, 'Vignette leaves the center alone');
    const DESAT = RESULT.desaturated.center;
    assert.ok(Math.abs(DESAT[0] - DESAT[1]) <= 1 && Math.abs(DESAT[1] - DESAT[2]) <= 1, 'Saturation 0 is grayscale');
    assert.ok(RESULT.contrast.center[1] < RESULT.flat.center[1] - 20, 'Contrast pushes below-mid tones down');
    assert.ok(RESULT.splitShadow.center[2] > RESULT.splitShadow.center[0], 'Split tone cools shadows');
    assert.ok(RESULT.splitHighlight.center[0] > RESULT.splitHighlight.center[2], 'Split tone warms highlights');
    assert.notDeepEqual(RESULT.grainA.row, RESULT.grainB.row, 'Grain animates between frames');
    assert.equal(RESULT.presets.med.tier, 'med');
    assert.equal(RESULT.presets.med.dpr, 2, 'Med caps DPR at 2');
    assert.equal(RESULT.presets.med.bloomIntensity, 0.35);
    assert.equal(RESULT.presets.fallback.tier, 'low', 'No HDR support forces low');
    assert.equal(RESULT.presets.fallback.hdr, false, 'Overrides cannot resurrect unsupported HDR');
    assert.equal(RESULT.presets.fallback.vignette, 0.1, 'Other overrides still apply');
    assert.equal(RESULT.presets.capped.tier, 'med', 'Large backing size caps high at med');
    assert.equal(RESULT.presets.high.tier, 'high');
    assert.equal(RESULT.presets.lowDpr, 1.5);
    assert.equal(RESULT.presets.frozen, true);
    for (const ROW of Object.values(RESULT)) {
        if ('error' in ROW) {
            assert.equal(ROW.error, 0);
        }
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
