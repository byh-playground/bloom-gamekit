import assert from 'node:assert/strict';

/** Compare ordinary Three alpha sorting with batched transparent runs in actual WebGL. */
export async function exerciseOrderedMeshBatch(page) {
    const RESULT = await page.evaluate(async () => {
        const THREE = await import('/node_modules/three/build/three.module.js');
        const { OrderedMeshBatch: ORDERED_BATCH } = await import('/dist/three-kit.js');
        const SIZE = 32;
        const RENDERER = new THREE.WebGLRenderer({ antialias: false });
        const TARGET = new THREE.WebGLRenderTarget(SIZE, SIZE);
        const SCENE = new THREE.Scene();
        const CAMERA = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 40);
        CAMERA.position.z = 12;
        const PLANE = new THREE.PlaneGeometry(1.5, 1.5);
        const TEMPLATE = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
        RENDERER.setRenderTarget(TARGET);
        RENDERER.setClearColor(0x000000, 0);

        function paint(color, opacity, z) {
            const MATERIAL = TEMPLATE.clone();
            MATERIAL.color.setHex(color);
            MATERIAL.opacity = opacity;
            const OBJECT = new THREE.Mesh(PLANE, MATERIAL);
            OBJECT.position.z = z;
            return OBJECT;
        }

        const FAR = paint(0xff0000, 0.25, -2);
        const MID_FAR = paint(0x00ff00, 0.65, -1);
        const BARRIER = paint(0x0000ff, 0.55, 0);
        const MID_NEAR = paint(0xffbb00, 0.6, 1);
        const NEAR = paint(0xff00bb, 0.2, 2);
        const OBJECTS = [NEAR, FAR, BARRIER, MID_NEAR, MID_FAR];
        SCENE.add(...OBJECTS);

        function frame() {
            RENDERER.render(SCENE, CAMERA);
            const PIXELS = new Uint8Array(SIZE * SIZE * 4);
            RENDERER.readRenderTargetPixels(TARGET, 0, 0, SIZE, SIZE, PIXELS);
            return {
                calls: RENDERER.info.render.calls,
                pixels: PIXELS,
                runCounts: SCENE.children
                    .filter((node) => node.isInstancedMesh && node.visible)
                    .map((node) => node.count),
            };
        }

        function samePixels(a, b) {
            return a.pixels.every((value, index) => value === b.pixels[index]);
        }

        const NATIVE = frame();
        BARRIER.position.z = 3;
        const NATIVE_MOVED = frame();
        BARRIER.position.z = 0;
        FAR.visible = false;
        const NATIVE_HIDDEN = frame();
        FAR.visible = true;

        const BATCH = new ORDERED_BATCH(THREE, RENDERER, SCENE);
        const REGISTERED = [FAR, MID_FAR, MID_NEAR, NEAR].every((object) =>
            BATCH.register(object, TEMPLATE),
        );
        SCENE.onBeforeRender = (_renderer, _scene, camera) => BATCH.prepare(camera);
        const ORDERED = frame();
        BARRIER.position.z = 3;
        const ORDERED_MOVED = frame();
        BARRIER.position.z = 0;
        FAR.visible = false;
        const ORDERED_HIDDEN = frame();
        FAR.visible = true;
        BATCH.unregister(MID_FAR);
        const UNREGISTERED = frame();
        BATCH.dispose();
        SCENE.onBeforeRender = () => {};
        const DISPOSED = frame();
        const GL_ERROR = RENDERER.getContext().getError();

        for (const OBJECT of OBJECTS) {
            OBJECT.material.dispose();
        }
        TEMPLATE.dispose();
        PLANE.dispose();
        TARGET.dispose();
        RENDERER.dispose();
        RENDERER.forceContextLoss();
        return {
            registered: REGISTERED,
            calls: {
                native: NATIVE.calls,
                ordered: ORDERED.calls,
                moved: ORDERED_MOVED.calls,
                hidden: ORDERED_HIDDEN.calls,
                unregistered: UNREGISTERED.calls,
                disposed: DISPOSED.calls,
            },
            runs: {
                ordered: ORDERED.runCounts,
                moved: ORDERED_MOVED.runCounts,
                hidden: ORDERED_HIDDEN.runCounts,
                disposed: DISPOSED.runCounts,
            },
            pixels: {
                ordered: samePixels(NATIVE, ORDERED),
                moved: samePixels(NATIVE_MOVED, ORDERED_MOVED),
                hidden: samePixels(NATIVE_HIDDEN, ORDERED_HIDDEN),
                unregistered: samePixels(NATIVE, UNREGISTERED),
                disposed: samePixels(NATIVE, DISPOSED),
                orderChanged: !samePixels(NATIVE, NATIVE_MOVED),
            },
            glError: GL_ERROR,
        };
    });
    assert.equal(RESULT.registered, true);
    assert.deepEqual(RESULT.calls, {
        native: 5,
        ordered: 3,
        moved: 2,
        hidden: 3,
        unregistered: 4,
        disposed: 5,
    });
    assert.deepEqual(RESULT.runs, { ordered: [2, 2], moved: [4], hidden: [2], disposed: [] });
    assert.ok(
        Object.values(RESULT.pixels).every(Boolean),
        'Readback must match normal alpha sorting in every case',
    );
    assert.equal(RESULT.glError, 0);
    return RESULT;
}
