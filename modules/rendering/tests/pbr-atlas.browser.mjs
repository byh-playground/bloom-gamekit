import assert from 'node:assert/strict';

// Two authored frames, all five PNG row filters and a packed ORMH pixel whose height is zero.
export async function exercisePbrAtlas(page) {
    const RESULT = await page.evaluate(async () => {
        const SDK = await import('/dist/rendering.js');
        const {
            WebGLDevice: DEVICE_CLASS,
            Pbr2DRenderer: RENDERER_CLASS,
            loadPbrMaps: LOAD_MAPS,
        } = SDK;
        const PREFIX = 'data:image/png;base64,';
        const ALBEDO =
            PREFIX +
            'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAYAAABvsz2cAAAAJ0lEQVR4nGO446bxX26V239GEMMpRY6BiQEKmPOURRoWGvEzsMBEADAWCXX0le6YAAAAAElFTkSuQmCC';
        const ORMH =
            PREFIX +
            'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAYAAABvsz2cAAAAMElEQVR4nGNgPJHMMNtJ/j+j6PEUhdaaPaeZRP4zKvxnZHzDrJlk4qB78L4GC0wEAG+KEFB0hpD2AAAAAElFTkSuQmCC';
        const ORM =
            PREFIX +
            'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAIAAADg0arLAAAAJ0lEQVR4nGNgPJE820meUfR4SmvNHiaR/4z/GRmZNZNMdA/eZ4HwANNyC+YOPdyOAAAAAElFTkSuQmCC';
        const HEIGHT =
            PREFIX +
            'iVBORw0KGgoAAAANSUhEUgAAAAIAAAAFCAAAAABK2GJAAAAAF0lEQVR4nGNg+M+ocJpJ4Q2zgwaLwhsAIQwEdfyuiFEAAAAASUVORK5CYII=';
        const PACKED = await LOAD_MAPS({ albedo: ALBEDO, ormh: ORMH });
        const SPLIT = await LOAD_MAPS({ albedo: ALBEDO, orm: ORM, height: HEIGHT });
        const CANVAS = document.createElement('canvas');
        CANVAS.width = 64;
        CANVAS.height = 32;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            depth: false,
            stencil: false,
            antialias: false,
            checkGLErrors: true,
        });
        const RENDERER = new RENDERER_CLASS(DEVICE, {
            maxInstances: 4,
            materialCapacity: 4,
            lightingModels: ['pbr', 'unlit'],
            atlas: { width: 32, height: 32, layers: 1 },
        });
        const MAPPING = {
            width: 2,
            height: 5,
            frames: {
                left: { frame: [0, 0, 1, 5], pivot: [0.5, 2] },
                right: { frame: [1, 0, 1, 5], pivot: [1, 3] },
            },
            keys: { alias: 'left' },
        };
        const COMPLETED = [];
        const ATLAS = await RENDERER.loadAtlas({
            albedo: ALBEDO,
            ormh: ORMH,
            mapping: 'data:application/json,' + encodeURIComponent(JSON.stringify(MAPPING)),
            onLoad: (name) => COMPLETED.push(name),
        });
        const LEFT = ATLAS.get('left');
        const RIGHT = ATLAS.get('right');
        const ALIAS = ATLAS.get('alias') === LEFT;
        const TARGET = DEVICE.createRenderTarget(64, 32);
        DEVICE.beginFrame();
        DEVICE.bindRenderTarget(TARGET);
        DEVICE.clear({ color: [0, 0, 0, 1] });
        RENDERER.draw(
            [
                { material: LEFT.material, frame: LEFT.frame, matrix: [32, 0, 0, 32, 0, 0] },
                { material: RIGHT.material, frame: RIGHT.frame, matrix: [32, 0, 0, 32, 32, 0] },
            ],
            {
                target: TARGET,
                projection: Float32Array.of(2 / 64, 0, 0, 0, -2 / 32, 0, -1, 1, 1),
                lightingModel: 'unlit',
            },
        );
        const PIXELS = [new Uint8Array(4), new Uint8Array(4)];
        DEVICE.gl.readPixels(16, 16, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS[0]);
        DEVICE.gl.readPixels(48, 16, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXELS[1]);
        const ERROR = DEVICE.gl.getError();
        DEVICE.unbindRenderTarget(TARGET);
        DEVICE.endFrame();
        const BEFORE = RENDERER.materials.size;
        const REJECTED = [];
        for (const M of [
            { ...MAPPING, width: 3 },
            { ...MAPPING, keys: { alias: 'missing' } },
            { ...MAPPING, keys: { alias: ['left'] } },
            { ...MAPPING, frames: { bad: { frame: Array(4), pivot: [0, 0] } } },
            { ...MAPPING, frames: { bad: { frame: [2, 0, 1, 5], pivot: [0, 0] } } },
        ]) {
            try {
                RENDERER.createAtlas({ textures: PACKED.textures, mapping: M });
                REJECTED.push(false);
            } catch {
                REJECTED.push(true);
            }
        }
        const NO_LEAK = BEFORE === RENDERER.materials.size;
        ATLAS.dispose();
        const RELEASED = RENDERER.materials.size === 0;
        RENDERER.dispose();
        DEVICE.deleteRenderTarget(TARGET);
        DEVICE.dispose();
        CANVAS.remove();
        return {
            packed: [...PACKED.textures.ormh.data],
            split: [...SPLIT.textures.ormh.data],
            completed: COMPLETED.sort(),
            names: ATLAS.names,
            pivot: [LEFT.x, LEFT.y, LEFT.width, LEFT.height],
            alias: ALIAS,
            shared: LEFT.material === RIGHT.material,
            pixels: PIXELS.map((pixel) => [...pixel]),
            error: ERROR,
            rejected: REJECTED,
            noLeak: NO_LEAK,
            released: RELEASED,
        };
    });
    const EXPECTED = [
        [1, 200, 99, 0, 155, 66, 31, 255],
        [21, 199, 100, 32, 154, 67, 32, 235],
        [41, 198, 101, 64, 153, 68, 33, 215],
        [61, 197, 102, 96, 152, 69, 34, 195],
        [81, 196, 103, 128, 151, 70, 35, 175],
    ].flat();
    assert.deepEqual(RESULT.packed, EXPECTED);
    assert.deepEqual(RESULT.split, EXPECTED);
    assert.deepEqual(RESULT.completed, ['albedo', 'mapping', 'ormh']);
    assert.deepEqual(RESULT.names, ['left', 'right', 'alias']);
    assert.deepEqual(RESULT.pivot, [-0.5, -2, 1, 5]);
    assert.equal(RESULT.alias && RESULT.shared && RESULT.noLeak && RESULT.released, true);
    assert.deepEqual(RESULT.rejected, [true, true, true, true, true]);
    assert.equal(RESULT.error, 0);
    assert.ok(RESULT.pixels[0][0] > RESULT.pixels[0][1]);
    assert.ok(RESULT.pixels[1][1] > RESULT.pixels[1][0]);
    return RESULT;
}
