import { Pbr2DRenderer, PostProcess2D, WebGLDevice } from '/dist/rendering.js';
import { makePbrEnvironment, makePbrMaps, showPbrMaps } from './pbr-maps.js';

class PbrRules {
    static field(id) {
        return document.querySelector('#pbr-' + id);
    }
}

const CAPACITY = 2048;
const MAX_COUNT = 4097;
const MAX_LIGHTS = 32;
const KINDS = ['floor', 'ceramic', 'metal', 'circuit'];

// One reusable asynchronous query, at most four samples/s. Never gl.finish or readPixels in the frame loop.
function makeGpuTimer(gl, ...args) {
    return new GpuTimer().open(gl, ...args);
}
class GpuTimer {
    #gl;
    #ext;
    #query;
    #pending;
    #running;
    #last;
    #ms;
    open(gl) {
        const OWNER = this;
        this.#gl = gl;

        this.#ext = this.#gl.getExtension('EXT_disjoint_timer_query_webgl2');
        this.#query = this.#ext ? this.#gl.createQuery() : null;
        this.#pending = false;
        this.#running = false;
        this.#last = -Infinity;
        this.#ms = null;
        return {
            supported: Boolean(this.#query),
            get ms() {
                return OWNER.#ms;
            },
            begin: this.#begin,
            end: this.#end,
            dispose: this.#dispose,
        };
    }
    #begin = (now) => {
        if (!this.#query) {
            return;
        }
        if (this.#pending && this.#gl.getQueryParameter(this.#query, this.#gl.QUERY_RESULT_AVAILABLE)) {
            this.#ms = this.#gl.getParameter(this.#ext.GPU_DISJOINT_EXT)
                ? null
                : this.#gl.getQueryParameter(this.#query, this.#gl.QUERY_RESULT) / 1e6;
            this.#pending = false;
        }
        if (!this.#pending && now - this.#last >= 250) {
            this.#gl.beginQuery(this.#ext.TIME_ELAPSED_EXT, this.#query);
            this.#running = true;
            this.#last = now;
        }
    };
    #end = () => {
        if (this.#running) {
            this.#gl.endQuery(this.#ext.TIME_ELAPSED_EXT);
            this.#running = false;
            this.#pending = true;
        }
    };
    #dispose = () => {
        if (this.#query && !this.#gl.isContextLost()) {
            this.#gl.deleteQuery(this.#query);
        }
    };
}

export function startPbr(canvas, statsElement, ...args) {
    return new Pbr().open(canvas, statsElement, ...args);
}
class Pbr {
    #canvas;
    #statsElement;
    #width;
    #height;
    #projection;
    #device;
    #pbr;
    #ldr;
    #hdr;
    #maps;
    #materials;
    #instances;
    #casters;
    #shadowBounds;
    #pool;
    #ambient;
    #white;
    #noLights;
    #lights;
    #lightPool;
    #primary;
    #mainPos;
    #marker;
    #move;
    #count;
    #lightCount;
    #auto;
    #visible;
    #disposed;
    #frame;
    #lastFrame;
    #frameInterval;
    #lastReport;
    #timer;
    #example;
    open(canvas, statsElement) {
        const OWNER = this;
        this.#canvas = canvas;
        this.#statsElement = statsElement;

        this.#width = this.#canvas.width;
        this.#height = this.#canvas.height;
        this.#projection = [2 / this.#width, 0, 0, 0, -2 / this.#height, 0, -1, 1, 1];
        this.#device = new WebGLDevice(this.#canvas, {
            alpha: false,
            depth: false,
            stencil: false,
            antialias: false,
            preserveDrawingBuffer: true,
        });
        this.#pbr = new Pbr2DRenderer(this.#device, {
            maxInstances: CAPACITY,
            maxLights: MAX_LIGHTS,
            lightingModels: ['pbr', 'lit', 'unlit', 'relief'],
            spotLights: true,
            environment: makePbrEnvironment(),
            materialCapacity: 64,
            tiledLights: { width: this.#width, height: this.#height, tileSize: 32 },
            heightLighting: true,
            maxShadowSteps: 16,
            worldShadows: { width: 512, height: 288, maxSteps: 32 },
            atlas: { width: 512, height: 512, layers: 1 },
        });
        // Example-only comparison: prepare both output paths before first interaction. A game needs only one.
        this.#ldr = new PostProcess2D(this.#device, { width: this.#width, height: this.#height });
        this.#hdr = this.#device.halfFloatRenderTargetsSupported
            ? new PostProcess2D(this.#device, { width: this.#width, height: this.#height, hdr: true, bloomScale: 0.25 })
            : null;
        PbrRules.field('output').value = this.#hdr ? 'hdr' : 'ldr';
        PbrRules.field('output').querySelector('[value="hdr"]').disabled = !this.#hdr;
        PbrRules.field('hdr-support').textContent = this.#hdr ? 'RGBA16F 지원' : 'RGBA16F 미지원 · LDR 비교만 가능';
        this.#maps = KINDS.map(makePbrMaps);
        this.#materials = [];
        this.#instances = [];
        this.#casters = [];
        this.#shadowBounds = [0, 0, this.#width, this.#height];
        this.#pool = Array.from({ length: MAX_COUNT }, () => ({ material: null, matrix: [1, 0, 0, 1, 0, 0], z: 0 }));
        this.#ambient = [0.24, 0.24, 0.24];
        this.#white = [1, 1, 1];
        this.#noLights = [];
        this.#lights = [];
        this.#lightPool = Array.from({ length: MAX_LIGHTS }, (_, i) => ({
            type: 'point',
            position: [this.#width * (((i * 17) % 31) / 30), this.#height * (((i * 11) % 29) / 28), 115],
            color: i % 2 ? [0.5, 0.76, 1] : [1, 0.76, 0.48],
            intensity: 1,
            radius: 460,
        }));
        this.#primary = this.#lightPool[0];
        this.#mainPos = [this.#width * 0.5, this.#height * 0.25, 115];
        const CONTROLS = [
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
        ];
        this.#marker = PbrRules.field('marker');
        this.#move = PbrRules.field('move');
        this.#count = 4;
        this.#lightCount = 1;
        this.#auto = false;
        this.#visible = false;
        this.#disposed = false;
        this.#frame = 0;
        this.#lastFrame = 0;
        this.#frameInterval = 0;
        this.#lastReport = -Infinity;
        this.#timer = makeGpuTimer(this.#device.gl);

        // Only the main light casts local shadows. Extra lights still contribute ordinary BRDF lighting.
        this.#primary.selfShadow = true;
        this.#primary.castShadow = true;
        this.#primary.direction = [0, 0, -1];

        this.#example = {
            device: this.#device,
            renderer: this.#pbr,
            draws: 0,
            postDraws: 0,
            shadowDraws: 0,
            activeLights: 0,
            lightingModel: 'pbr',
            cpuSubmitMs: 0,
            get count() {
                return OWNER.#count;
            },
            drawFrame: this.#drawFrame,
            pause: this.#pause,
            resume: this.#resume,
            readPixel: this.#readPixel,
            dispose: this.#dispose,
        };
        for (const NAME of CONTROLS) {
            PbrRules.field(NAME).addEventListener('input', () => {
                if (this.#device.state !== 'ready') {
                    return;
                }
                if (NAME === 'count') {
                    this.#count = Number(PbrRules.field('count').value);
                    this.#layout();
                } else if (NAME === 'mode') {
                    // Mode changes select a prepared shader and a per-instance emission factor; no texture upload.
                    this.#layout();
                } else if (NAME === 'normal' || NAME === 'ormh' || NAME === 'emissive') {
                    // PERF: re-register on an explicit user change, never per-frame.
                    this.#rebuildMaterials();
                    this.#layout();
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
                    this.#setLights();
                }
                this.#drawFrame();
            });
        }
        this.#move.addEventListener('click', () => {
            this.#setAuto(!this.#auto);
            this.#drawFrame();
        });
        this.#canvas.addEventListener('pointerdown', (event) => {
            this.#canvas.setPointerCapture(event.pointerId);
            this.#movePointer(event);
        });
        this.#canvas.addEventListener('pointermove', (event) => {
            if (this.#canvas.hasPointerCapture(event.pointerId)) {
                this.#movePointer(event);
            }
        });
        this.#canvas.addEventListener('keydown', (event) => {
            const DX = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0,
                DY = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
            if (DX || DY) {
                event.preventDefault();
                this.#setPosition(this.#mainPos[0] + DX, this.#mainPos[1] + DY);
            }
        });
        this.#canvas.addEventListener('webglcontextlost', () => cancelAnimationFrame(this.#frame));
        this.#canvas.addEventListener('webglcontextrestored', () => {
            if (this.#disposed || this.#device.state !== 'ready') {
                return;
            }
            this.#timer = makeGpuTimer(this.#device.gl);
            if (this.#visible) {
                this.#example.resume();
            }
        });
        showPbrMaps(this.#maps[3]);
        this.#rebuildMaterials();
        this.#layout();
        this.#setLights();
        return this.#example;
    }
    #isLit() {
        const MODE = PbrRules.field('mode').value;
        return MODE === 'lit' || MODE === 'fast' || MODE === 'relief';
    }
    #rebuildMaterials() {
        for (const MATERIAL of this.#materials) {
            this.#pbr.releaseMaterial(MATERIAL);
        }
        this.#materials.length = 0;
        for (const MAP of this.#maps) {
            this.#materials.push(
                this.#pbr.createMaterial({
                    textures: {
                        albedo: MAP.albedo,
                        normal: PbrRules.field('normal').checked ? MAP.normal : undefined,
                        ormh: PbrRules.field('ormh').checked ? MAP.ormh : undefined,
                        emissive: PbrRules.field('emissive').checked ? MAP.emissive : undefined,
                    },
                    factors: {
                        emissiveIntensity: 3.5,
                        heightScale: PbrRules.field('ormh').checked ? (MAP === this.#maps[0] ? 0.12 : 0.28) : 0,
                    },
                }),
            );
        }
    }
    #layout() {
        this.#instances.length = this.#count;
        this.#casters.length = this.#count - 1;
        const OBJECTS = this.#count - 1,
            COLUMNS = this.#count === 4 ? 3 : Math.ceil(Math.sqrt((OBJECTS * this.#width) / this.#height)),
            ROWS = Math.ceil(OBJECTS / COLUMNS),
            CELL_W = this.#width / COLUMNS,
            CELL_H = this.#height / ROWS,
            SIDE = Math.min(CELL_W, CELL_H) * (this.#count === 4 ? 0.87 : 0.96);
        for (let i = 0; i < this.#count; i++) {
            const ITEM = this.#pool[i],
                M = ITEM.matrix;
            ITEM.material = this.#materials[i === 0 ? 0 : 1 + ((i - 1) % 3)];
            ITEM.z = i === 0 ? 0 : 12;
            ITEM.emissiveIntensity = PbrRules.field('mode').value === 'albedo' ? 0 : 1;
            M[0] = i === 0 ? this.#width : SIDE;
            M[3] = i === 0 ? this.#height : SIDE;
            M[4] = i === 0 ? 0 : (((i - 1) % COLUMNS) + 0.5) * CELL_W - SIDE / 2;
            M[5] = i === 0 ? 0 : (Math.floor((i - 1) / COLUMNS) + 0.5) * CELL_H - SIDE / 2;
            this.#instances[i] = ITEM;
            if (i > 0) {
                this.#casters[i - 1] = ITEM;
            }
        }
    }
    #setLights() {
        this.#lightCount = Number(PbrRules.field('lights').value);
        const INTENSITY = Number(PbrRules.field('intensity').value),
            RADIUS = Number(PbrRules.field('radius').value),
            Z = Number(PbrRules.field('height').value),
            FILL = Number(PbrRules.field('ambient').value);
        this.#lights.length = this.#lightCount;
        this.#ambient.fill(FILL);
        this.#mainPos[2] = Z;
        this.#primary.type = PbrRules.field('light-type').value;
        const AIM = Number(PbrRules.field('spot-aim').value) * (Math.PI / 180),
            ANGLE = Number(PbrRules.field('spot-angle').value) * (Math.PI / 180);
        this.#primary.direction[0] = Math.cos(AIM) * 0.6;
        this.#primary.direction[1] = Math.sin(AIM) * 0.6;
        this.#primary.direction[2] = -0.8;
        this.#primary.innerAngle = ANGLE * 0.65;
        this.#primary.outerAngle = ANGLE;
        PbrRules.field('spot-aim').disabled = this.#primary.type !== 'spot';
        PbrRules.field('spot-angle').disabled = this.#primary.type !== 'spot';
        PbrRules.field('spot-aim-value').textContent = PbrRules.field('spot-aim').value + '°';
        PbrRules.field('spot-angle-value').textContent = PbrRules.field('spot-angle').value + '°';
        for (let i = 0; i < this.#lightCount; i++) {
            const LIGHT = this.#lightPool[i];
            LIGHT.position[2] = Z;
            LIGHT.radius = RADIUS;
            LIGHT.intensity = i === 0 ? INTENSITY : INTENSITY / Math.max(4, Math.sqrt(this.#lightCount) * 2);
            this.#lights[i] = LIGHT;
        }
        PbrRules.field('height-value').textContent = String(Z);
        PbrRules.field('radius-value').textContent = String(RADIUS);
        PbrRules.field('intensity-value').textContent = INTENSITY.toFixed(1);
        PbrRules.field('ambient-value').textContent = FILL.toFixed(2);
    }
    #updateMarker() {
        this.#marker.hidden = this.#lightCount === 0 || !this.#isLit();
        this.#marker.style.left = (this.#mainPos[0] / this.#width) * 100 + '%';
        this.#marker.style.top = (this.#mainPos[1] / this.#height) * 100 + '%';
    }
    #report(now, force) {
        if (!force && now - this.#lastReport < 250) {
            return;
        }
        this.#lastReport = now;
        const STATS = this.#device.stats;
        this.#statsElement.textContent = `${this.#count}개 · 광원 ${this.#example.activeLights}개 · 장면 ${this.#example.draws} draw + 그림자 ${this.#example.shadowDraws} + 후처리 ${this.#example.postDraws}`;
        PbrRules.field('total-draws').textContent = String(STATS.drawCalls);
        PbrRules.field('vao-hits').textContent = STATS.vertexLayoutHits + ' / ' + STATS.vertexLayoutUpdates;
        PbrRules.field('vao-writes').textContent = String(STATS.vertexAttributeWrites);
        PbrRules.field('light-culled').textContent = String(this.#pbr.lightStats.culled);
        PbrRules.field('tile-lights').textContent = this.#pbr.lightStats.tiled
            ? this.#pbr.lightStats.averageTileLights.toFixed(2) + ' / ' + this.#pbr.lightStats.active
            : 'Forward ' + this.#pbr.lightStats.active;
        PbrRules.field('tile-upload').textContent = this.#pbr.lightStats.tileUploadBytes + ' B';
        PbrRules.field('upload').textContent = (STATS.bufferBytes / 1024).toFixed(1) + ' KiB';
        PbrRules.field('memory').textContent =
            ((STATS.gpuTextureBytes + STATS.gpuBufferBytes) / 1048576).toFixed(2) + ' MiB';
        PbrRules.field('cpu').textContent = this.#example.cpuSubmitMs.toFixed(2) + ' ms';
        PbrRules.field('gpu').textContent =
            this.#timer.ms === null
                ? this.#timer.supported
                    ? '계측 중'
                    : '미지원'
                : this.#timer.ms.toFixed(2) + ' ms';
        PbrRules.field('fps').textContent =
            this.#auto && this.#frameInterval > 0 ? (1000 / this.#frameInterval).toFixed(0) + ' FPS' : '정지';
    }
    #drawFrame = (now = performance.now(), force = true) => {
        if (this.#disposed || this.#device.state !== 'ready') {
            return 0;
        }
        if (this.#auto) {
            this.#mainPos[0] = this.#width * (0.5 + 0.34 * Math.cos(now / 1500));
            this.#mainPos[1] = this.#height * (0.5 + 0.34 * Math.sin(now / 1500));
        }
        this.#primary.position[0] = this.#mainPos[0];
        this.#primary.position[1] = this.#mainPos[1];
        const MODE = PbrRules.field('mode').value,
            MODEL = MODE === 'lit' ? 'pbr' : MODE === 'fast' ? 'lit' : MODE === 'relief' ? 'relief' : 'unlit',
            LIT = this.#isLit(),
            EFFECTS = MODE !== 'albedo',
            POST = PbrRules.field('output').value === 'hdr' && this.#hdr ? this.#hdr : this.#ldr,
            START = performance.now();
        const RELIEF = LIT && PbrRules.field('ormh').checked ? Number(PbrRules.field('relief').value) : 0;
        const WORLD_STEPS = LIT && this.#lightCount > 0 ? Number(PbrRules.field('world-steps').value) : 0;
        const STEPS =
            RELIEF > 0 && this.#lightCount > 0 && !WORLD_STEPS ? Number(PbrRules.field('shadow-steps').value) : 0;
        PbrRules.field('environment').disabled = !LIT;
        PbrRules.field('ambient').disabled = MODEL === 'relief';
        PbrRules.field('environment-value').textContent = Number(PbrRules.field('environment').value).toFixed(2);
        PbrRules.field('relief').disabled = !LIT || !PbrRules.field('ormh').checked;
        PbrRules.field('shadow-steps').disabled = RELIEF === 0 || this.#lightCount === 0 || WORLD_STEPS > 0;
        PbrRules.field('world-steps').disabled = !LIT || this.#lightCount === 0;
        PbrRules.field('relief-value').textContent = RELIEF.toFixed(2);
        PbrRules.field('shadow-cost').textContent = WORLD_STEPS
            ? '월드 그림자 광원 1개 · 최대 ' + WORLD_STEPS + ' reads / fragment'
            : STEPS
              ? '그림자 광원 1개 · 최대 ' + STEPS + ' reads / fragment'
              : '자체 그림자 꺼짐';
        PbrRules.field('bloom').disabled = !POST.hdr || !EFFECTS;
        PbrRules.field('exposure-value').textContent = Number(PbrRules.field('exposure').value).toFixed(2);
        PbrRules.field('bloom-value').textContent = Number(PbrRules.field('bloom').value).toFixed(2);
        if (!this.#device.beginFrame({ clearColor: [0, 0, 0, 1] })) {
            return 0;
        }
        this.#timer.begin(now);
        this.#example.shadowDraws = WORLD_STEPS
            ? this.#pbr.prepareWorldShadows(this.#casters, {
                  bounds: this.#shadowBounds,
                  maxHeight: 128,
                  heightStrength: RELIEF,
              })
            : 0;
        this.#device.bindRenderTarget(POST.target);
        this.#device.clear({ color: [0.012, 0.02, 0.03, 1] });
        this.#example.draws = this.#pbr.draw(this.#instances, {
            target: POST.target,
            projection: this.#projection,
            lightingModel: MODEL,
            environmentIntensity: LIT ? Number(PbrRules.field('environment').value) : 0,
            ambient: MODEL === 'relief' ? undefined : LIT ? this.#ambient : this.#white,
            lights: LIT ? this.#lights : this.#noLights,
            cullLights: LIT && PbrRules.field('cull-lights').checked,
            useTiles: LIT && PbrRules.field('tiles').checked,
            heightStrength: RELIEF,
            shadowSteps: STEPS,
            worldShadowSteps: WORLD_STEPS,
            worldShadowBias: 1.5,
        });
        this.#device.unbindRenderTarget(POST.target);
        this.#example.postDraws = POST.resolve({
            exposure: EFFECTS ? Number(PbrRules.field('exposure').value) : 1,
            toneMapping: EFFECTS ? PbrRules.field('tone').value : 'none',
            bloomIntensity: EFFECTS && POST.hdr ? Number(PbrRules.field('bloom').value) : 0,
        });
        this.#timer.end();
        this.#device.endFrame();
        this.#example.cpuSubmitMs = performance.now() - START;
        this.#example.activeLights = LIT ? this.#pbr.lightStats.active : 0;
        this.#example.lightingModel = MODEL;
        PbrRules.field('lighting-model').textContent =
            MODEL === 'pbr'
                ? 'Full PBR (GGX)'
                : MODEL === 'lit'
                  ? 'Lit (Phong)'
                  : MODEL === 'relief'
                    ? 'Sprite Relief'
                    : 'Unlit';
        this.#updateMarker();
        this.#report(now, force);
        return this.#example.draws;
    };
    #tick = (now) => {
        if (!this.#visible || !this.#auto || this.#disposed) {
            return;
        }
        if (this.#lastFrame) {
            const DELTA = now - this.#lastFrame;
            this.#frameInterval = this.#frameInterval ? this.#frameInterval * 0.85 + DELTA * 0.15 : DELTA;
        }
        this.#lastFrame = now;
        this.#drawFrame(now, false);
        this.#frame = requestAnimationFrame(this.#tick);
    };
    #setAuto(on) {
        this.#auto = on;
        this.#move.setAttribute('aria-pressed', String(on));
        cancelAnimationFrame(this.#frame);
        this.#frameInterval = this.#lastFrame = 0;
        if (this.#visible && this.#auto) {
            this.#frame = requestAnimationFrame(this.#tick);
        }
    }
    #setPosition(x, y) {
        this.#setAuto(false);
        this.#mainPos[0] = Math.max(0, Math.min(this.#width, x));
        this.#mainPos[1] = Math.max(0, Math.min(this.#height, y));
        this.#drawFrame();
    }
    #movePointer(event) {
        const RECT = this.#canvas.getBoundingClientRect();
        this.#setPosition(
            ((event.clientX - RECT.left) / RECT.width) * this.#width,
            ((event.clientY - RECT.top) / RECT.height) * this.#height,
        );
    }
    #pause = () => {
        this.#visible = false;
        cancelAnimationFrame(this.#frame);
    };
    #resume = () => {
        this.#visible = true;
        this.#setAuto(this.#auto);
        this.#drawFrame();
    };
    #readPixel = (x, y) => {
        const PIXEL = new Uint8Array(4);
        this.#device.gl.readPixels(
            x,
            this.#height - 1 - y,
            1,
            1,
            this.#device.gl.RGBA,
            this.#device.gl.UNSIGNED_BYTE,
            PIXEL,
        );
        return [...PIXEL];
    };
    #dispose = () => {
        this.#disposed = true;
        this.#pause();
        this.#timer.dispose();
        this.#pbr.dispose();
        this.#hdr?.dispose();
        this.#ldr.dispose();
        this.#device.dispose();
    };
}
