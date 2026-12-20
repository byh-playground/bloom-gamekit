import assert from 'node:assert/strict';

// Start with a hidden actor, warm its offscreen pass and reveal it in a real frame.
export async function exerciseWarmUp(page) {
    const RESULT = await page.evaluate(async () => {
        const THREE = await import('/node_modules/three/build/three.module.js');
        const { warmUp: WARM_UP, waitForGpu: WAIT } = await import('/dist/three-kit.js');
        const RENDERER = new THREE.WebGLRenderer();
        RENDERER.setPixelRatio(2);
        RENDERER.setSize(4, 4);
        RENDERER.toneMapping = THREE.ACESFilmicToneMapping;
        const BACK = new THREE.WebGLRenderTarget(4, 4);
        const SCRATCH = new THREE.WebGLRenderTarget(4, 4);
        const SCENE = new THREE.Scene();
        const CAMERA = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 5);
        CAMERA.position.z = 2;
        const ACTOR = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
        ACTOR.visible = false;
        SCENE.add(ACTOR);
        try {
            RENDERER.setRenderTarget(SCRATCH);
            RENDERER.setClearColor(0xff0000);
            RENDERER.clear();
            SCRATCH.viewport.set(1, 2, 2, 2);
            SCRATCH.scissor.set(1, 1, 2, 2);
            BACK.scissor.set(2, 1, 2, 1);
            BACK.scissorTest = true;
            RENDERER.setRenderTarget(BACK);
            RENDERER.setClearColor(0x0000ff);
            WARM_UP(RENDERER, SCENE, CAMERA, { target: SCRATCH });
            const GL = RENDERER.getContext();
            const RESTORED =
                RENDERER.getRenderTarget() === BACK &&
                GL.isEnabled(GL.SCISSOR_TEST) &&
                BACK.scissor.equals(
                    new THREE.Vector4().fromArray(GL.getParameter(GL.SCISSOR_BOX)),
                ) &&
                !SCRATCH.scissorTest &&
                SCRATCH.scissor.equals(new THREE.Vector4(1, 1, 2, 2)) &&
                !ACTOR.visible &&
                ACTOR.frustumCulled;
            const READY = await WAIT(RENDERER);
            const PIXELS = new Uint8Array(4 * 4 * 4);
            RENDERER.readRenderTargetPixels(SCRATCH, 0, 0, 4, 4, PIXELS);
            const CLEARED = [];
            for (let i = 0; i < 16; i++) {
                if (PIXELS[i * 4 + 2] === 255) {
                    CLEARED.push(i);
                }
            }
            const PROGRAMS = RENDERER.info.programs.length;
            ACTOR.visible = true;
            RENDERER.render(SCENE, CAMERA);
            return {
                restored: RESTORED,
                ready: READY,
                cleared: CLEARED,
                reused: PROGRAMS > 0 && PROGRAMS === RENDERER.info.programs.length,
                error: GL.getError(),
            };
        } finally {
            RENDERER.setRenderTarget(null);
            ACTOR.geometry.dispose();
            ACTOR.material.dispose();
            SCRATCH.dispose();
            BACK.dispose();
            RENDERER.dispose();
        }
    });
    assert.deepEqual(RESULT, { restored: true, ready: true, cleared: [9], reused: true, error: 0 });
    return RESULT;
}
