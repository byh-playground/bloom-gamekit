import assert from 'node:assert/strict';

/** Actual WebGL2 depth scene, with lower objects, cutaway, and an upper lip. */
export async function exerciseSurfaceDepth(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            WebGLDevice: DEVICE_CLASS,
            VectorContext: CONTEXT_CLASS,
            SurfaceDepthRenderer: SURFACE_CLASS,
            PostProcess2D: POST_CLASS,
            MeshBuilder: BUILDER_CLASS,
        } = await import('/dist/rendering.js');
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 64;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            antialias: false,
            depth: false,
            stencil: true,
            preserveDrawingBuffer: true,
            checkGLErrors: true,
        });
        const CTX = new CONTEXT_CLASS(DEVICE);
        const SPRITE = DEVICE.textureAtlas.allocate(2, 1, { filter: 'nearest' });
        DEVICE.textureAtlas.upload(SPRITE, {
            width: 2,
            height: 1,
            data: Uint8Array.of(255, 255, 0, 255, 0, 0, 0, 0),
        });
        const BUILDER = new BUILDER_CLASS();
        BUILDER.fillTriangleFan(
            [
                [16, 0],
                [48, 0],
                [48, 32],
                [16, 32],
            ],
            [1, 0, 1, 1],
        );
        const MESHES = CTX.acquireMeshRenderer();
        const MESH = MESHES.createMesh(BUILDER.build());
        const SURFACE = new SURFACE_CLASS(DEVICE, { capacityVertices: 6 });
        const POST = new POST_CLASS(DEVICE, { width: 64, height: 64, depth: true, stencil: true });
        const COLOR_ONLY = DEVICE.createRenderTarget(64, 64);
        const DEPTH_ONLY = DEVICE.createRenderTarget(64, 64, { depth: true });
        const COLOR = DEVICE.createTextureArray(4, 1, 1, { filter: 'nearest' });
        const DEPTH = DEVICE.createTextureArray(4, 1, 1, { filter: 'nearest', contentKind: 'data' });
        const INK = Uint8Array.of(255, 0, 0, 255, 255, 0, 0, 0, 255, 0, 0, 128, 255, 0, 0, 255);
        const Z = new Uint8Array(16);
        for (let i = 0; i < 4; i++) {
            SURFACE_CLASS.encodeDepth(i === 3 ? 0.75 : 0.25, Z, i * 4);
        }
        DEVICE.updateTextureLayer(COLOR, 0, { width: 4, height: 1, data: INK });
        DEVICE.updateTextureLayer(DEPTH, 0, { width: 4, height: 1, data: Z });
        const V = Float32Array.of(
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            64,
            0,
            1,
            0,
            1,
            0,
            0,
            0,
            64,
            64,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            0,
            64,
            64,
            1,
            1,
            1,
            1,
            0,
            0,
            0,
            64,
            0,
            1,
            0,
            1,
            0,
            0,
        );
        const PROJECTION = Float32Array.of(2 / 64, 0, 0, 0, -2 / 64, 0, -1, 1, 1);
        const GL = DEVICE.gl;
        const READ = (x, y) => {
            const PIXEL = new Uint8Array(4);
            GL.readPixels(x, 63 - y, 1, 1, GL.RGBA, GL.UNSIGNED_BYTE, PIXEL);
            return Array.from(PIXEL);
        };
        const FILL = (color, depth, x = 0, y = 0, width = 64, height = 64) => {
            CTX.depth = depth;
            CTX.depthTest = true;
            CTX.depthWrite = true;
            CTX.fillStyle = color;
            CTX.fillRect(x, y, width, height);
            CTX.flush();
        };
        const DRAW = (pass, aperture = null) =>
            SURFACE.draw({
                vertices: V,
                projection: PROJECTION,
                colorTexture: COLOR,
                depthTexture: DEPTH,
                pass,
                aperture,
            });
        const APERTURE = { x: 8, y: 32, radiusX: 5, radiusY: 5, depth: 0.5, opacity: 0.35 };
        const FRAME = (reverse = false) => {
            CTX.beginFrame({ width: 64, height: 64, clearColor: [0, 0, 0, 1] });
            const DEFAULT = DEVICE.activeDepthAvailable;
            DEVICE.bindRenderTarget(POST.target);
            const PACKED = DEVICE.activeDepthAvailable && DEVICE.activeStencilAvailable;
            DEVICE.clear({ color: [0, 0, 0, 1], depth: 1, stencil: 0 });
            if (!reverse) {
                DRAW('opaque', APERTURE);
            }
            FILL([0, 0, 1, 1], 0);
            FILL([0, 1, 0, 1], -0.8, 50, 20, 10, 10);
            if (reverse) {
                DRAW('opaque', APERTURE);
            }
            DRAW('translucent', APERTURE);
            const SCENE = [READ(8, 12), READ(8, 32), READ(24, 32), READ(40, 32), READ(48, 32), READ(54, 24)];
            // Nested targets have independent capabilities and preserve the scene depth.
            DEVICE.bindRenderTarget(COLOR_ONLY);
            let rejected = false;
            try {
                DRAW('opaque');
            } catch {
                rejected = true;
            }
            const COLOR_CAP = DEVICE.activeDepthAvailable;
            DEVICE.unbindRenderTarget(COLOR_ONLY);
            DEVICE.bindRenderTarget(DEPTH_ONLY);
            const DEPTH_CAP = DEVICE.activeDepthAvailable && !DEVICE.activeStencilAvailable;
            DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
            FILL([0, 1, 0, 1], -0.5);
            FILL([1, 0, 0, 1], 0.5);
            const NESTED = READ(8, 12);
            CTX.depth = -0.75;
            CTX.drawRegion(SPRITE, 0, 32, 64, 32);
            CTX.flush();
            MESHES.drawMesh(MESH, {
                projection: PROJECTION,
                depth: -0.75,
                depthTest: true,
                depthWrite: true,
            });
            MESHES.flush();
            const INTEROP = [READ(8, 40), READ(56, 40), READ(24, 12), READ(8, 12)];
            DEVICE.unbindRenderTarget(DEPTH_ONLY);
            FILL([1, 1, 0, 1], 0.5);
            // No implicit depth clear on bind or nested unbind: front red stays.
            const AFTER = READ(8, 12);
            CTX.save();
            CTX.beginPath();
            CTX.rect(0, 0, 16, 16);
            CTX.clip();
            FILL([0, 1, 1, 1], -0.9);
            CTX.restore();
            const CLIPPED = [READ(8, 12), READ(8, 24)];
            // Restore color for the display parity check, not the depth buffer.
            CTX.depthTest = false;
            CTX.depthWrite = false;
            CTX.fillStyle = [1, 0, 0, 1];
            CTX.fillRect(0, 0, 16, 16);
            CTX.flush();
            DEVICE.unbindRenderTarget(POST.target);
            CTX.depthTest = false;
            CTX.depthWrite = false;
            POST.resolve();
            const DISPLAY = READ(8, 12);
            CTX.endFrame();
            return {
                scene: SCENE,
                defaultDepth: DEFAULT,
                packed: PACKED,
                colorCap: COLOR_CAP,
                depthCap: DEPTH_CAP,
                rejected,
                nested: NESTED,
                interop: INTEROP,
                clipped: CLIPPED,
                after: AFTER,
                display: DISPLAY,
                error: GL.getError(),
            };
        };
        const INITIAL = FRAME();
        const REVERSED = FRAME(true);
        // Actual local alpha mask target, physically offset within the active
        // framebuffer. Zero/half/full coverage and outside the logical rect.
        const MASK_SURFACE = new SURFACE_CLASS(DEVICE, { capacityVertices: 6, apertureMask: true }),
            MASK_TARGET = DEVICE.createRenderTarget(20, 20),
            MASK_COLOR = DEVICE.createTextureArray(1, 1, 1, { filter: 'nearest' }),
            MASK_DEPTH = DEVICE.createTextureArray(1, 1, 1, { filter: 'nearest', contentKind: 'data' }),
            MASK_Z = new Uint8Array(4);
        SURFACE_CLASS.encodeDepth(0.25, MASK_Z);
        DEVICE.updateTextureLayer(MASK_COLOR, 0, { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) });
        DEVICE.updateTextureLayer(MASK_DEPTH, 0, { width: 1, height: 1, data: MASK_Z });
        const MASK_FRAME = () => {
            CTX.beginFrame({ width: 64, height: 64 });
            DEVICE.bindRenderTarget(DEPTH_ONLY);
            DEVICE.clear({ color: [0, 0, 0, 1], depth: 1 });
            FILL([0, 0, 1, 1], 0.6);
            CTX.depthTest = CTX.depthWrite = false;
            DEVICE.bindRenderTarget(MASK_TARGET);
            DEVICE.clear({ color: [0, 0, 0, 0] });
            // Existing vector projection to 64x64, target viewport 20x20.
            CTX.fillStyle = [1, 1, 1, 0.5];
            CTX.fillRect(12.8, 0, 12.8, 64);
            CTX.fillStyle = [1, 1, 1, 1];
            CTX.fillRect(25.6, 0, 12.8, 64);
            CTX.flush();
            DEVICE.unbindRenderTarget(MASK_TARGET);
            const MASK = { texture: MASK_TARGET, x: 12, y: 20, width: 16, height: 16, depth: 0.5, opacity: 0.32 };
            const DRAW_MASK = (pass) =>
                MASK_SURFACE.draw({
                    vertices: V,
                    projection: PROJECTION,
                    colorTexture: MASK_COLOR,
                    depthTexture: MASK_DEPTH,
                    pass,
                    mask: MASK,
                });
            let rejectedMask = false;
            try {
                SURFACE.draw({
                    vertices: V,
                    projection: PROJECTION,
                    colorTexture: MASK_COLOR,
                    depthTexture: MASK_DEPTH,
                    mask: MASK,
                });
            } catch {
                rejectedMask = true;
            }
            let rejectedFeedback = false,
                rejectedBounds = false;
            try {
                MASK_SURFACE.draw({
                    vertices: V,
                    projection: PROJECTION,
                    colorTexture: MASK_COLOR,
                    depthTexture: MASK_DEPTH,
                    mask: { ...MASK, texture: DEPTH_ONLY },
                });
            } catch {
                rejectedFeedback = true;
            }
            try {
                MASK_SURFACE.draw({
                    vertices: V,
                    projection: PROJECTION,
                    colorTexture: MASK_COLOR,
                    depthTexture: MASK_DEPTH,
                    mask: { ...MASK, width: 21 },
                });
            } catch {
                rejectedBounds = true;
            }
            DRAW_MASK('opaque');
            FILL([0, 1, 0, 1], -0.8, 22, 32, 2, 8); // genuinely nearer opaque actor
            CTX.depthTest = CTX.depthWrite = false;
            DRAW_MASK('translucent');
            const MASK_PIXELS = [READ(8, 35), READ(14, 35), READ(18, 35), READ(21, 35), READ(23, 35), READ(29, 35)];
            const MASK_ERROR = GL.getError();
            DEVICE.unbindRenderTarget(DEPTH_ONLY);
            CTX.endFrame();
            return { maskPixels: MASK_PIXELS, maskError: MASK_ERROR, rejectedMask, rejectedFeedback, rejectedBounds };
        };
        const MASK_RESULT = MASK_FRAME();
        const BYTES = DEVICE.stats.gpuRenderTargetBytes;
        const REPLACEMENT = DEVICE.createRenderTarget(32, 32, { depth: true });
        const DELTA = DEVICE.stats.gpuRenderTargetBytes - BYTES;
        DEVICE.deleteRenderTarget(REPLACEMENT);
        window.__surfaceDepthProbe = {
            device: DEVICE,
            context: CTX,
            surface: SURFACE,
            post: POST,
            frame: FRAME,
            color: COLOR,
            depth: DEPTH,
            colorOnly: COLOR_ONLY,
            depthOnly: DEPTH_ONLY,
            extension: GL.getExtension('WEBGL_lose_context'),
            canvas: CANVAS,
            maskFrame: MASK_FRAME,
            maskSurface: MASK_SURFACE,
            maskTarget: MASK_TARGET,
            maskColor: MASK_COLOR,
            maskDepth: MASK_DEPTH,
        };
        return {
            ...INITIAL,
            reversed: REVERSED.scene,
            delta: DELTA,
            restoredBytes: DEVICE.stats.gpuRenderTargetBytes === BYTES,
            ...MASK_RESULT,
        };
    });
    assert.equal(RESULT.defaultDepth, false);
    assert.equal(RESULT.packed, true);
    assert.equal(RESULT.colorCap, false);
    assert.equal(RESULT.depthCap, true);
    assert.equal(RESULT.rejected, true);
    assert.deepEqual(RESULT.scene[0], [255, 0, 0, 255]);
    assert.ok(Math.abs(RESULT.scene[1][0] - 89) <= 1 && Math.abs(RESULT.scene[1][2] - 166) <= 1);
    assert.deepEqual(RESULT.scene[2], [0, 0, 255, 255]);
    assert.ok(Math.abs(RESULT.scene[3][0] - 128) <= 1 && Math.abs(RESULT.scene[3][2] - 127) <= 1);
    assert.deepEqual(RESULT.scene[4], [0, 0, 255, 255]);
    assert.deepEqual(RESULT.scene[5], [0, 255, 0, 255]);
    assert.deepEqual(RESULT.nested, [0, 255, 0, 255]);
    assert.deepEqual(RESULT.interop, [
        [255, 255, 0, 255],
        [0, 255, 0, 255],
        [255, 0, 255, 255],
        [0, 255, 0, 255],
    ]);
    assert.deepEqual(RESULT.clipped, [
        [0, 255, 255, 255],
        [255, 0, 0, 255],
    ]);
    assert.deepEqual(RESULT.after, RESULT.scene[0]);
    assert.deepEqual(RESULT.display, RESULT.scene[0]);
    assert.deepEqual(RESULT.reversed, RESULT.scene);
    assert.equal(RESULT.error, 0);
    assert.equal(RESULT.delta, 32 * 32 * 8);
    assert.equal(RESULT.restoredBytes, true);
    assert.deepEqual(RESULT.maskPixels[0], [255, 0, 0, 255]);
    assert.deepEqual(RESULT.maskPixels[1], [255, 0, 0, 255]);
    assert.ok(Math.abs(RESULT.maskPixels[2][0] - 168) <= 1 && Math.abs(RESULT.maskPixels[2][2] - 87) <= 1);
    assert.ok(Math.abs(RESULT.maskPixels[3][0] - 82) <= 1 && Math.abs(RESULT.maskPixels[3][2] - 173) <= 1);
    assert.deepEqual(RESULT.maskPixels[4], [0, 255, 0, 255]);
    assert.deepEqual(RESULT.maskPixels[5], [255, 0, 0, 255]);
    assert.equal(RESULT.rejectedMask, true);
    assert.equal(RESULT.rejectedFeedback, true);
    assert.equal(RESULT.rejectedBounds, true);
    assert.equal(RESULT.maskError, 0);
    const LOSS_SUPPORTED = await page.evaluate(() => Boolean(window.__surfaceDepthProbe.extension));
    let restored = false;
    if (LOSS_SUPPORTED) {
        await page.evaluate(() => window.__surfaceDepthProbe.extension.loseContext());
        await page.waitForFunction(() => window.__surfaceDepthProbe.device.state === 'lost');
        await page.evaluate(() => window.__surfaceDepthProbe.extension.restoreContext());
        await page.waitForFunction(() => window.__surfaceDepthProbe.device.state === 'ready');
        const REPAINT = await page.evaluate(() => window.__surfaceDepthProbe.frame());
        assert.deepEqual(REPAINT.scene, RESULT.scene);
        assert.deepEqual(REPAINT.interop, RESULT.interop);
        assert.deepEqual(REPAINT.clipped, RESULT.clipped);
        assert.equal(REPAINT.error, 0);
        const MASK_REPAINT = await page.evaluate(() => window.__surfaceDepthProbe.maskFrame());
        assert.deepEqual(MASK_REPAINT.maskPixels, RESULT.maskPixels);
        assert.equal(MASK_REPAINT.maskError, 0);
        restored = true;
    }
    await page.evaluate(() => {
        const P = window.__surfaceDepthProbe;
        P.maskSurface.dispose();
        P.device.deleteRenderTarget(P.maskTarget);
        P.device.deleteTexture(P.maskColor);
        P.device.deleteTexture(P.maskDepth);
        P.surface.dispose();
        P.post.dispose();
        P.device.deleteRenderTarget(P.colorOnly);
        P.device.deleteRenderTarget(P.depthOnly);
        P.device.deleteTexture(P.color);
        P.device.deleteTexture(P.depth);
        P.context.dispose();
        P.device.dispose();
        P.canvas.remove();
        delete window.__surfaceDepthProbe;
    });
    return { ...RESULT, restored };
}
