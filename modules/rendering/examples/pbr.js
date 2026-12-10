import { Pbr2DRenderer, WebGLDevice } from '/dist/rendering.js';
import { makePbrMaps, showPbrMaps } from './pbr-maps.js';

const CAPACITY = 2048;
const MAX_COUNT = 4097;
const MAX_LIGHTS = 32;
const KINDS = ['floor', 'ceramic', 'metal', 'circuit'];
const QUAD = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1);
const RESOLVE_VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
out vec2 v_uv;
void main() {
    v_uv = a_corner;
    gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
const RESOLVE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_scene;
in vec2 v_uv;
out vec4 fragColor;
void main() {
    vec3 c = clamp(texture(u_scene, v_uv).rgb, 0.0, 1.0);
    vec3 encoded = mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
    fragColor = vec4(encoded, 1.0);
}
`;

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
                ms = gl.getParameter(EXT.GPU_DISJOINT_EXT) ? null : gl.getQueryParameter(QUERY, gl.QUERY_RESULT) / 1e6;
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
        atlas: { width: 512, height: 512, layers: 1 },
    });
    // PERF: one linear RGBA8 target (720x400x4 = 1,152,000B) and one full-screen sRGB resolve draw.
    // LDR clips values >1; this example is not HDR, Bloom, shadow or a real-device benchmark.
    const TARGET = DEVICE.createRenderTarget(WIDTH, HEIGHT),
        RESOLVE = DEVICE.createPipeline({
            vertex: RESOLVE_VERTEX,
            fragment: RESOLVE_FRAGMENT,
            stride: 8,
            attributes: [{ name: 'a_corner', size: 2, offset: 0 }],
            uniforms: { u_scene: '1i' },
        }),
        BUFFER = DEVICE.createVertexBuffer({ capacityBytes: QUAD.byteLength });
    DEVICE.uploadVertices(BUFFER, QUAD);
    const RESOLVE_DRAW = {
        pipeline: RESOLVE,
        buffer: BUFFER,
        count: 6,
        uniforms: { u_scene: 0 },
        textures: [TARGET],
        blend: false,
    };
    const MAPS = KINDS.map(makePbrMaps),
        MATERIALS = [],
        INSTANCES = [],
        POOL = Array.from({ length: MAX_COUNT }, () => ({ material: null, matrix: [1, 0, 0, 1, 0, 0], z: 0 })),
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
        CONTROLS = ['count', 'lights', 'height', 'intensity', 'ambient', 'normal', 'ormh', 'emissive', 'mode'],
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

    function rebuildMaterials() {
        for (const MATERIAL of MATERIALS) {
            PBR.releaseMaterial(MATERIAL);
        }
        MATERIALS.length = 0;
        const LIT = field('mode').value === 'lit';
        for (const MAP of MAPS) {
            MATERIALS.push(
                PBR.createMaterial({
                    textures: {
                        albedo: MAP.albedo,
                        normal: LIT && field('normal').checked ? MAP.normal : undefined,
                        ormh: LIT && field('ormh').checked ? MAP.ormh : undefined,
                        emissive: LIT && field('emissive').checked ? MAP.emissive : undefined,
                    },
                    factors: { emissiveIntensity: 0.95 },
                }),
            );
        }
    }

    function layout() {
        INSTANCES.length = count;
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
            M[0] = i === 0 ? WIDTH : SIDE;
            M[3] = i === 0 ? HEIGHT : SIDE;
            M[4] = i === 0 ? 0 : (((i - 1) % COLUMNS) + 0.5) * CELL_W - SIDE / 2;
            M[5] = i === 0 ? 0 : (Math.floor((i - 1) / COLUMNS) + 0.5) * CELL_H - SIDE / 2;
            INSTANCES[i] = ITEM;
        }
    }

    function setLights() {
        lightCount = Number(field('lights').value);
        const INTENSITY = Number(field('intensity').value),
            Z = Number(field('height').value),
            FILL = Number(field('ambient').value);
        LIGHTS.length = lightCount;
        AMBIENT.fill(FILL);
        MAIN_POS[2] = Z;
        for (let i = 0; i < lightCount; i++) {
            const LIGHT = LIGHT_POOL[i];
            LIGHT.position[2] = Z;
            LIGHT.intensity = i === 0 ? INTENSITY : INTENSITY / Math.max(4, Math.sqrt(lightCount) * 2);
            LIGHTS[i] = LIGHT;
        }
        field('height-value').textContent = String(Z);
        field('intensity-value').textContent = INTENSITY.toFixed(1);
        field('ambient-value').textContent = FILL.toFixed(2);
    }

    function updateMarker() {
        MARKER.hidden = lightCount === 0 || field('mode').value !== 'lit';
        MARKER.style.left = (MAIN_POS[0] / WIDTH) * 100 + '%';
        MARKER.style.top = (MAIN_POS[1] / HEIGHT) * 100 + '%';
    }

    function report(now, force) {
        if (!force && now - lastReport < 250) {
            return;
        }
        lastReport = now;
        const STATS = DEVICE.stats;
        statsElement.textContent =
            count + '개 · 광원 ' + EXAMPLE.activeLights + '개 · 장면 ' + EXAMPLE.draws + ' draw + 화면 출력 1 draw';
        field('total-draws').textContent = String(STATS.drawCalls);
        field('upload').textContent = (STATS.bufferBytes / 1024).toFixed(1) + ' KiB';
        field('memory').textContent = ((STATS.gpuTextureBytes + STATS.gpuBufferBytes) / 1048576).toFixed(2) + ' MiB';
        field('cpu').textContent = EXAMPLE.cpuSubmitMs.toFixed(2) + ' ms';
        field('gpu').textContent =
            timer.ms === null ? (timer.supported ? '계측 중' : '미지원') : timer.ms.toFixed(2) + ' ms';
        field('fps').textContent = auto && frameInterval > 0 ? (1000 / frameInterval).toFixed(0) + ' FPS' : '정지';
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
        const LIT = field('mode').value === 'lit',
            START = performance.now();
        if (!DEVICE.beginFrame({ clearColor: [0, 0, 0, 1] })) {
            return 0;
        }
        timer.begin(now);
        DEVICE.bindRenderTarget(TARGET);
        DEVICE.clear({ color: [0.012, 0.02, 0.03, 1] });
        EXAMPLE.draws = PBR.draw(INSTANCES, {
            target: TARGET,
            projection: PROJECTION,
            ambient: LIT ? AMBIENT : WHITE,
            lights: LIT ? LIGHTS : NO_LIGHTS,
        });
        DEVICE.unbindRenderTarget(TARGET);
        DEVICE.draw(RESOLVE_DRAW);
        timer.end();
        DEVICE.endFrame();
        EXAMPLE.cpuSubmitMs = performance.now() - START;
        EXAMPLE.activeLights = LIT ? lightCount : 0;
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
        activeLights: 0,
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
            DEVICE.gl.readPixels(x, HEIGHT - 1 - y, 1, 1, DEVICE.gl.RGBA, DEVICE.gl.UNSIGNED_BYTE, PIXEL);
            return [...PIXEL];
        },
        dispose() {
            disposed = true;
            this.pause();
            timer.dispose();
            PBR.dispose();
            DEVICE.deleteRenderTarget(TARGET);
            DEVICE.deletePipeline(RESOLVE);
            DEVICE.deleteVertexBuffer(BUFFER);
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
            } else if (NAME === 'normal' || NAME === 'ormh' || NAME === 'emissive' || NAME === 'mode') {
                // PERF: re-register on an explicit user change, never per-frame.
                rebuildMaterials();
                layout();
            } else {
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
        DEVICE.uploadVertices(BUFFER, QUAD);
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
