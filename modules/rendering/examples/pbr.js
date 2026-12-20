import { Pbr2DRenderer, PostProcess2D, WebGLDevice } from '/dist/rendering.js';
import { makePbrEnvironment, makePbrMaps, showPbrMaps } from './pbr-maps.js';

const CAPACITY = 2048;
const MAX_COUNT = 4097;
const MAX_LIGHTS = 32;
const KINDS = ['floor', 'ceramic', 'metal', 'circuit'];
function field(id) {
    return document.querySelector('#pbr-' + id);
}

// One reusable asynchronous query, at most four samples/s. Never gl.finish or readPixels in the frame loop.
function makeGpuTimer(gl) {
    const EXT = gl.getExtension('EXT_disjoint_timer_query_webgl2'),
        QUERY = EXT ? gl.createQuery() : null;
    let pending = false,
        running = false,
        last = -Infinity,
        ms = null;
    return {
        supported: Boolean(QUERY),
        get ms() {
            return ms;
        },
        begin(now) {
            if (!QUERY) {
                return;
            }
            if (pending && gl.getQueryParameter(QUERY, gl.QUERY_RESULT_AVAILABLE)) {
                ms = gl.getParameter(EXT.GPU_DISJOINT_EXT)
                    ? null
                    : gl.getQueryParameter(QUERY, gl.QUERY_RESULT) / 1e6;
                pending = false;
            }
            if (!pending && now - last >= 250) {
                gl.beginQuery(EXT.TIME_ELAPSED_EXT, QUERY);
                running = true;
                last = now;
            }
        },
        end() {
            if (running) {
                gl.endQuery(EXT.TIME_ELAPSED_EXT);
                running = false;
                pending = true;
            }
        },
        dispose() {
            if (QUERY && !gl.isContextLost()) {
                gl.deleteQuery(QUERY);
            }
        },
    };
}

export function startPbr(canvas, statsElement) {
    const WIDTH = canvas.width,
        HEIGHT = canvas.height,
        PROJECTION = [2 / WIDTH, 0, 0, 0, -2 / HEIGHT, 0, -1, 1, 1];
    const DEVICE = new WebGLDevice(canvas, {
        alpha: false,
        depth: false,
        stencil: false,
        antialias: false,
        preserveDrawingBuffer: true,
    });
    const PBR = new Pbr2DRenderer(DEVICE, {
        maxInstances: CAPACITY,
        maxLights: MAX_LIGHTS,
        lightingModels: ['pbr', 'lit', 'unlit', 'relief'],
        spotLights: true,
        environment: makePbrEnvironment(),
        materialCapacity: 64,
        tiledLights: { width: WIDTH, height: HEIGHT, tileSize: 32 },
        heightLighting: true,
        maxShadowSteps: 16,
        worldShadows: { width: 512, height: 288, maxSteps: 32 },
        atlas: { width: 512, height: 512, layers: 1 },
    });
    // Example-only comparison: prepare both output paths before first interaction. A game needs only one.
    const LDR = new PostProcess2D(DEVICE, { width: WIDTH, height: HEIGHT }),
        HDR = DEVICE.halfFloatRenderTargetsSupported
            ? new PostProcess2D(DEVICE, {
                  width: WIDTH,
                  height: HEIGHT,
                  hdr: true,
                  bloomScale: 0.25,
              })
            : null;
    field('output').value = HDR ? 'hdr' : 'ldr';
    field('output').querySelector('[value="hdr"]').disabled = !HDR;
    field('hdr-support').textContent = HDR ? 'RGBA16F 지원' : 'RGBA16F 미지원 · LDR 비교만 가능';
    const MAPS = KINDS.map(makePbrMaps),
        MATERIALS = [],
        INSTANCES = [],
        CASTERS = [],
        SHADOW_BOUNDS = [0, 0, WIDTH, HEIGHT],
        POOL = Array.from({ length: MAX_COUNT }, () => ({
            material: null,
            matrix: [1, 0, 0, 1, 0, 0],
            z: 0,
        })),
        AMBIENT = [0.24, 0.24, 0.24],
        WHITE = [1, 1, 1],
        NO_LIGHTS = [],
        LIGHTS = [],
        LIGHT_POOL = Array.from({ length: MAX_LIGHTS }, (_, i) => ({
            type: 'point',
            position: [WIDTH * (((i * 17) % 31) / 30), HEIGHT * (((i * 11) % 29) / 28), 115],
            color: i % 2 ? [0.5, 0.76, 1] : [1, 0.76, 0.48],
            intensity: 1,
            radius: 460,
        })),
        PRIMARY = LIGHT_POOL[0],
        MAIN_POS = [WIDTH * 0.5, HEIGHT * 0.25, 115],
        CONTROLS = [
            'count',
            'lights',
            'height',
            'intensity',
            'ambient',
            'environment',
            'normal',
            'ormh',
            'emissive',
            'mode',
            'output',
            'tone',
            'exposure',
            'bloom',
            'relief',
            'shadow-steps',
            'world-steps',
            'cull-lights',
            'tiles',
            'radius',
            'light-type',
            'spot-aim',
            'spot-angle',
        ],
        MARKER = field('marker'),
        MOVE = field('move');
    let count = 4,
        lightCount = 1,
        auto = false,
        visible = false,
        disposed = false,
        frame = 0,
        lastFrame = 0,
        frameInterval = 0,
        lastReport = -Infinity,
        timer = makeGpuTimer(DEVICE.gl);

    // Only the main light casts local shadows. Extra lights still contribute ordinary BRDF lighting.
    PRIMARY.selfShadow = true;
    PRIMARY.castShadow = true;
    PRIMARY.direction = [0, 0, -1];

    function isLit() {
        const MODE = field('mode').value;
        return MODE === 'lit' || MODE === 'fast' || MODE === 'relief';
    }

    function rebuildMaterials() {
        for (const MATERIAL of MATERIALS) {
            PBR.releaseMaterial(MATERIAL);
        }
        MATERIALS.length = 0;
        for (const MAP of MAPS) {
            MATERIALS.push(
                PBR.createMaterial({
                    textures: {
                        albedo: MAP.albedo,
                        normal: field('normal').checked ? MAP.normal : undefined,
                        ormh: field('ormh').checked ? MAP.ormh : undefined,
                        emissive: field('emissive').checked ? MAP.emissive : undefined,
                    },
                    factors: {
                        emissiveIntensity: 3.5,
                        heightScale: field('ormh').checked ? (MAP === MAPS[0] ? 0.12 : 0.28) : 0,
                    },
                }),
            );
        }
    }

    function layout() {
        INSTANCES.length = count;
        CASTERS.length = count - 1;
        const OBJECTS = count - 1,
            COLUMNS = count === 4 ? 3 : Math.ceil(Math.sqrt((OBJECTS * WIDTH) / HEIGHT)),
            ROWS = Math.ceil(OBJECTS / COLUMNS),
            CELL_W = WIDTH / COLUMNS,
            CELL_H = HEIGHT / ROWS,
            SIDE = Math.min(CELL_W, CELL_H) * (count === 4 ? 0.87 : 0.96);
        for (let i = 0; i < count; i++) {
            const ITEM = POOL[i],
                M = ITEM.matrix;
            ITEM.material = MATERIALS[i === 0 ? 0 : 1 + ((i - 1) % 3)];
            ITEM.z = i === 0 ? 0 : 12;
            ITEM.emissiveIntensity = field('mode').value === 'albedo' ? 0 : 1;
            M[0] = i === 0 ? WIDTH : SIDE;
            M[3] = i === 0 ? HEIGHT : SIDE;
            M[4] = i === 0 ? 0 : (((i - 1) % COLUMNS) + 0.5) * CELL_W - SIDE / 2;
            M[5] = i === 0 ? 0 : (Math.floor((i - 1) / COLUMNS) + 0.5) * CELL_H - SIDE / 2;
            INSTANCES[i] = ITEM;
            if (i > 0) {
                CASTERS[i - 1] = ITEM;
            }
        }
    }

    function setLights() {
        lightCount = Number(field('lights').value);
        const INTENSITY = Number(field('intensity').value),
            RADIUS = Number(field('radius').value),
            Z = Number(field('height').value),
            FILL = Number(field('ambient').value);
        LIGHTS.length = lightCount;
        AMBIENT.fill(FILL);
        MAIN_POS[2] = Z;
        PRIMARY.type = field('light-type').value;
        const AIM = Number(field('spot-aim').value) * (Math.PI / 180),
            ANGLE = Number(field('spot-angle').value) * (Math.PI / 180);
        PRIMARY.direction[0] = Math.cos(AIM) * 0.6;
        PRIMARY.direction[1] = Math.sin(AIM) * 0.6;
        PRIMARY.direction[2] = -0.8;
        PRIMARY.innerAngle = ANGLE * 0.65;
        PRIMARY.outerAngle = ANGLE;
        field('spot-aim').disabled = PRIMARY.type !== 'spot';
        field('spot-angle').disabled = PRIMARY.type !== 'spot';
        field('spot-aim-value').textContent = field('spot-aim').value + '°';
        field('spot-angle-value').textContent = field('spot-angle').value + '°';
        for (let i = 0; i < lightCount; i++) {
            const LIGHT = LIGHT_POOL[i];
            LIGHT.position[2] = Z;
            LIGHT.radius = RADIUS;
            LIGHT.intensity =
                i === 0 ? INTENSITY : INTENSITY / Math.max(4, Math.sqrt(lightCount) * 2);
            LIGHTS[i] = LIGHT;
        }
        field('height-value').textContent = String(Z);
        field('radius-value').textContent = String(RADIUS);
        field('intensity-value').textContent = INTENSITY.toFixed(1);
        field('ambient-value').textContent = FILL.toFixed(2);
    }

    function updateMarker() {
        MARKER.hidden = lightCount === 0 || !isLit();
        MARKER.style.left = (MAIN_POS[0] / WIDTH) * 100 + '%';
        MARKER.style.top = (MAIN_POS[1] / HEIGHT) * 100 + '%';
    }

    function report(now, force) {
        if (!force && now - lastReport < 250) {
            return;
        }
        lastReport = now;
        const STATS = DEVICE.stats;
        statsElement.textContent = `${count}개 · 광원 ${EXAMPLE.activeLights}개 · 장면 ${EXAMPLE.draws} draw + 그림자 ${EXAMPLE.shadowDraws} + 후처리 ${EXAMPLE.postDraws}`;
        field('total-draws').textContent = String(STATS.drawCalls);
        field('vao-hits').textContent = STATS.vertexLayoutHits + ' / ' + STATS.vertexLayoutUpdates;
        field('vao-writes').textContent = String(STATS.vertexAttributeWrites);
        field('light-culled').textContent = String(PBR.lightStats.culled);
        field('tile-lights').textContent = PBR.lightStats.tiled
            ? PBR.lightStats.averageTileLights.toFixed(2) + ' / ' + PBR.lightStats.active
            : 'Forward ' + PBR.lightStats.active;
        field('tile-upload').textContent = PBR.lightStats.tileUploadBytes + ' B';
        field('upload').textContent = (STATS.bufferBytes / 1024).toFixed(1) + ' KiB';
        field('memory').textContent =
            ((STATS.gpuTextureBytes + STATS.gpuBufferBytes) / 1048576).toFixed(2) + ' MiB';
        field('cpu').textContent = EXAMPLE.cpuSubmitMs.toFixed(2) + ' ms';
        field('gpu').textContent =
            timer.ms === null
                ? timer.supported
                    ? '계측 중'
                    : '미지원'
                : timer.ms.toFixed(2) + ' ms';
        field('fps').textContent =
            auto && frameInterval > 0 ? (1000 / frameInterval).toFixed(0) + ' FPS' : '정지';
    }

    function drawFrame(now = performance.now(), force = true) {
        if (disposed || DEVICE.state !== 'ready') {
            return 0;
        }
        if (auto) {
            MAIN_POS[0] = WIDTH * (0.5 + 0.34 * Math.cos(now / 1500));
            MAIN_POS[1] = HEIGHT * (0.5 + 0.34 * Math.sin(now / 1500));
        }
        PRIMARY.position[0] = MAIN_POS[0];
        PRIMARY.position[1] = MAIN_POS[1];
        const MODE = field('mode').value,
            MODEL =
                MODE === 'lit'
                    ? 'pbr'
                    : MODE === 'fast'
                      ? 'lit'
                      : MODE === 'relief'
                        ? 'relief'
                        : 'unlit',
            LIT = isLit(),
            EFFECTS = MODE !== 'albedo',
            POST = field('output').value === 'hdr' && HDR ? HDR : LDR,
            START = performance.now();
        const RELIEF = LIT && field('ormh').checked ? Number(field('relief').value) : 0;
        const WORLD_STEPS = LIT && lightCount > 0 ? Number(field('world-steps').value) : 0;
        const STEPS =
            RELIEF > 0 && lightCount > 0 && !WORLD_STEPS ? Number(field('shadow-steps').value) : 0;
        field('environment').disabled = !LIT;
        field('ambient').disabled = MODEL === 'relief';
        field('environment-value').textContent = Number(field('environment').value).toFixed(2);
        field('relief').disabled = !LIT || !field('ormh').checked;
        field('shadow-steps').disabled = RELIEF === 0 || lightCount === 0 || WORLD_STEPS > 0;
        field('world-steps').disabled = !LIT || lightCount === 0;
        field('relief-value').textContent = RELIEF.toFixed(2);
        field('shadow-cost').textContent = WORLD_STEPS
            ? '월드 그림자 광원 1개 · 최대 ' + WORLD_STEPS + ' reads / fragment'
            : STEPS
              ? '그림자 광원 1개 · 최대 ' + STEPS + ' reads / fragment'
              : '자체 그림자 꺼짐';
        field('bloom').disabled = !POST.hdr || !EFFECTS;
        field('exposure-value').textContent = Number(field('exposure').value).toFixed(2);
        field('bloom-value').textContent = Number(field('bloom').value).toFixed(2);
        if (!DEVICE.beginFrame({ clearColor: [0, 0, 0, 1] })) {
            return 0;
        }
        timer.begin(now);
        EXAMPLE.shadowDraws = WORLD_STEPS
            ? PBR.prepareWorldShadows(CASTERS, {
                  bounds: SHADOW_BOUNDS,
                  maxHeight: 128,
                  heightStrength: RELIEF,
              })
            : 0;
        DEVICE.bindRenderTarget(POST.target);
        DEVICE.clear({ color: [0.012, 0.02, 0.03, 1] });
        EXAMPLE.draws = PBR.draw(INSTANCES, {
            target: POST.target,
            projection: PROJECTION,
            lightingModel: MODEL,
            environmentIntensity: LIT ? Number(field('environment').value) : 0,
            ambient: MODEL === 'relief' ? undefined : LIT ? AMBIENT : WHITE,
            lights: LIT ? LIGHTS : NO_LIGHTS,
            cullLights: LIT && field('cull-lights').checked,
            useTiles: LIT && field('tiles').checked,
            heightStrength: RELIEF,
            shadowSteps: STEPS,
            worldShadowSteps: WORLD_STEPS,
            worldShadowBias: 1.5,
        });
        DEVICE.unbindRenderTarget(POST.target);
        EXAMPLE.postDraws = POST.resolve({
            exposure: EFFECTS ? Number(field('exposure').value) : 1,
            toneMapping: EFFECTS ? field('tone').value : 'none',
            bloomIntensity: EFFECTS && POST.hdr ? Number(field('bloom').value) : 0,
        });
        timer.end();
        DEVICE.endFrame();
        EXAMPLE.cpuSubmitMs = performance.now() - START;
        EXAMPLE.activeLights = LIT ? PBR.lightStats.active : 0;
        EXAMPLE.lightingModel = MODEL;
        field('lighting-model').textContent =
            MODEL === 'pbr'
                ? 'Full PBR (GGX)'
                : MODEL === 'lit'
                  ? 'Lit (Phong)'
                  : MODEL === 'relief'
                    ? 'Sprite Relief'
                    : 'Unlit';
        updateMarker();
        report(now, force);
        return EXAMPLE.draws;
    }

    function tick(now) {
        if (!visible || !auto || disposed) {
            return;
        }
        if (lastFrame) {
            const DELTA = now - lastFrame;
            frameInterval = frameInterval ? frameInterval * 0.85 + DELTA * 0.15 : DELTA;
        }
        lastFrame = now;
        drawFrame(now, false);
        frame = requestAnimationFrame(tick);
    }

    function setAuto(on) {
        auto = on;
        MOVE.setAttribute('aria-pressed', String(on));
        cancelAnimationFrame(frame);
        frameInterval = lastFrame = 0;
        if (visible && auto) {
            frame = requestAnimationFrame(tick);
        }
    }

    function setPosition(x, y) {
        setAuto(false);
        MAIN_POS[0] = Math.max(0, Math.min(WIDTH, x));
        MAIN_POS[1] = Math.max(0, Math.min(HEIGHT, y));
        drawFrame();
    }

    function movePointer(event) {
        const RECT = canvas.getBoundingClientRect();
        setPosition(
            ((event.clientX - RECT.left) / RECT.width) * WIDTH,
            ((event.clientY - RECT.top) / RECT.height) * HEIGHT,
        );
    }

    const EXAMPLE = {
        device: DEVICE,
        renderer: PBR,
        draws: 0,
        postDraws: 0,
        shadowDraws: 0,
        activeLights: 0,
        lightingModel: 'pbr',
        cpuSubmitMs: 0,
        get count() {
            return count;
        },
        drawFrame,
        pause() {
            visible = false;
            cancelAnimationFrame(frame);
        },
        resume() {
            visible = true;
            setAuto(auto);
            drawFrame();
        },
        readPixel(x, y) {
            const PIXEL = new Uint8Array(4);
            DEVICE.gl.readPixels(
                x,
                HEIGHT - 1 - y,
                1,
                1,
                DEVICE.gl.RGBA,
                DEVICE.gl.UNSIGNED_BYTE,
                PIXEL,
            );
            return [...PIXEL];
        },
        dispose() {
            disposed = true;
            this.pause();
            timer.dispose();
            PBR.dispose();
            HDR?.dispose();
            LDR.dispose();
            DEVICE.dispose();
        },
    };
    for (const NAME of CONTROLS) {
        field(NAME).addEventListener('input', () => {
            if (DEVICE.state !== 'ready') {
                return;
            }
            if (NAME === 'count') {
                count = Number(field('count').value);
                layout();
            } else if (NAME === 'mode') {
                // Mode changes select a prepared shader and a per-instance emission factor; no texture upload.
                layout();
            } else if (NAME === 'normal' || NAME === 'ormh' || NAME === 'emissive') {
                // PERF: re-register on an explicit user change, never per-frame.
                rebuildMaterials();
                layout();
            } else if (
                [
                    'lights',
                    'height',
                    'intensity',
                    'ambient',
                    'radius',
                    'light-type',
                    'spot-aim',
                    'spot-angle',
                ].includes(NAME)
            ) {
                setLights();
            }
            drawFrame();
        });
    }
    MOVE.addEventListener('click', () => {
        setAuto(!auto);
        drawFrame();
    });
    canvas.addEventListener('pointerdown', (event) => {
        canvas.setPointerCapture(event.pointerId);
        movePointer(event);
    });
    canvas.addEventListener('pointermove', (event) => {
        if (canvas.hasPointerCapture(event.pointerId)) {
            movePointer(event);
        }
    });
    canvas.addEventListener('keydown', (event) => {
        const DX = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0,
            DY = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
        if (DX || DY) {
            event.preventDefault();
            setPosition(MAIN_POS[0] + DX, MAIN_POS[1] + DY);
        }
    });
    canvas.addEventListener('webglcontextlost', () => cancelAnimationFrame(frame));
    canvas.addEventListener('webglcontextrestored', () => {
        if (disposed || DEVICE.state !== 'ready') {
            return;
        }
        timer = makeGpuTimer(DEVICE.gl);
        if (visible) {
            EXAMPLE.resume();
        }
    });
    showPbrMaps(MAPS[3]);
    rebuildMaterials();
    layout();
    setLights();
    return EXAMPLE;
}
