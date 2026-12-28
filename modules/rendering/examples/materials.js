import { buildYarnSurfaceMesh, VectorContext, WebGLDevice } from '/dist/rendering.js';

class MaterialsRules {
    static disc(style, centerX, centerY, color) {
        const OUTLINE = [],
            FILL = [],
            EDGE_COLORS = [];
        for (let i = 0; i < POINTS; i++) {
            const A = (i / POINTS) * Math.PI * 2,
                B = ((i + 1) / POINTS) * Math.PI * 2,
                AX = centerX + Math.cos(A) * 56,
                AY = centerY + Math.sin(A) * 68,
                BX = centerX + Math.cos(B) * 56,
                BY = centerY + Math.sin(B) * 68;
            OUTLINE.push(AX, AY);
            FILL.push(centerX, centerY, ...color, AX, AY, ...color, BX, BY, ...color);
            EDGE_COLORS.push(...color);
        }
        return {
            fillVertices: Float32Array.from(FILL),
            outline: Float32Array.from(OUTLINE),
            edgeColors: Float32Array.from(EDGE_COLORS),
            style,
        };
    }
}

const YARN_STYLE = {
    kind: 'yarn',
    seed: 41,
    stitchWidth: 14.4,
    stitchHeight: 15.6,
    thickness: 0.4102564103,
    irregularity: 0.13,
    contrast: 0.23,
    edgeSpacing: 10,
    edgeRelief: 3.04,
    edgeWidth: 3.92,
    fiberLength: 8.8,
    fiberWidth: 0.88,
    fiberOpacity: 0.65,
    fiberSpacing: 4,
    fiberMax: 155,
    curved: true,
    pattern: true,
    detail: false,
    fiber: true,
};
const SKETCH_STYLE = {
    kind: 'sketch',
    seed: 7,
    periodMs: 800,
    amplitude: 1.2,
    frequency: 2,
    echoX: 2,
    echoY: 1.5,
    echoWidth: 1.4,
    echoOpacity: 0.7,
    hatchAngle: 0.7,
    hatchSpacing: 6,
    hatchWidth: 1.2,
    hatchOpacity: 0.6,
};
const COUNTS = { small: 12, medium: 60, large: 240 };
const POINTS = 72;
// One actor is a pair: a yarn disc on the left and a sketch disc on the right, both surfaces of the same mesh.
const PAIR_WIDTH = 330;
const PAIR_HEIGHT = 180;

export function startMaterials(canvas, statsElement, ...args) {
    return new Materials().open(canvas, statsElement, ...args);
}
class Materials {
    #statsElement;
    #width;
    #height;
    #projection;
    #device;
    #context;
    #meshes;
    #mesh;
    #buttons;
    #play;
    #count;
    #playing;
    #visible;
    #timeMs;
    #frame;
    #example;
    open(canvas, statsElement) {
        this.#statsElement = statsElement;

        this.#width = canvas.width;
        this.#height = canvas.height;
        this.#projection = [2 / this.#width, 0, 0, 0, -2 / this.#height, 0, -1, 1, 1];
        this.#device = new WebGLDevice(canvas, {
            alpha: false,
            antialias: true,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: true,
        });
        this.#context = new VectorContext(this.#device);
        this.#meshes = this.#context.acquireMeshRenderer();
        this.#mesh = this.#meshes.createMesh(
            buildYarnSurfaceMesh([
                MaterialsRules.disc(YARN_STYLE, 80, 90, [0.84, 0.49, 0.29, 1]),
                MaterialsRules.disc(SKETCH_STYLE, 250, 90, [0.46, 0.72, 0.58, 1]),
            ]),
        );
        this.#buttons = {
            small: document.querySelector('#materials-small'),
            medium: document.querySelector('#materials-medium'),
            large: document.querySelector('#materials-large'),
        };
        this.#play = document.querySelector('#materials-play');
        const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');
        this.#count = COUNTS.small;
        this.#playing = !REDUCED_MOTION.matches;
        this.#visible = false;
        this.#timeMs = 0;
        this.#frame = 0;
        this.#example = {
            device: this.#device,
            context: this.#context,
            meshes: this.#meshes,
            mesh: this.#mesh,
            count: this.#count,
            draws: 0,
            surfaces: 0,
            // Draws every actor of the grid with its own display time and returns the draw calls the mesh renderer used.
            drawFrame: this.#drawFrame,
            setCount: this.#setCount,
            setPlaying: this.#setPlaying,
            pause: this.#pause,
            resume: this.#resume,
            readPixels: this.#readPixels,
            dispose: this.#dispose,
        };
        for (const [NAME, BUTTON] of Object.entries(this.#buttons)) {
            BUTTON.addEventListener('click', () => this.#example.setCount(NAME));
        }
        this.#play.setAttribute('aria-pressed', String(this.#playing));
        this.#play.addEventListener('click', () => this.#example.setPlaying(!this.#playing));
        this.#example.drawFrame(0);
        return this.#example;
    }
    #drawFrame = (atMs = this.#timeMs) => {
        this.#timeMs = atMs;
        const COLUMNS = Math.ceil(Math.sqrt((this.#count * this.#width) / this.#height)),
            ROWS = Math.ceil(this.#count / COLUMNS),
            SCALE = Math.min(this.#width / COLUMNS / PAIR_WIDTH, this.#height / ROWS / PAIR_HEIGHT) * 0.94;
        this.#context.beginFrame({ width: this.#width, height: this.#height, clearColor: [0.06, 0.1, 0.14, 1] });
        for (let i = 0; i < this.#count; i++) {
            const X = ((i % COLUMNS) + 0.5) * (this.#width / COLUMNS) - (PAIR_WIDTH / 2) * SCALE,
                Y = (Math.floor(i / COLUMNS) + 0.5) * (this.#height / ROWS) - (PAIR_HEIGHT / 2) * SCALE;
            this.#meshes.drawMesh(this.#mesh, {
                projection: this.#projection,
                matrix: [SCALE, 0, 0, SCALE, X, Y],
                // Every actor has its own time, and they still share the one draw.
                timeMs: atMs + i * 37,
            });
        }
        this.#context.endFrame();
        this.#example.draws = this.#meshes.stats().draws;
        this.#example.surfaces = this.#count * 2;
        this.#statsElement.textContent = `개체 ${this.#count}개 · 표면 ${this.#count * 2}개 · 그리기 호출 ${this.#example.draws}회`;
        return this.#example.draws;
    };
    #setCount = (name) => {
        if (!Object.hasOwn(COUNTS, name)) {
            throw new RangeError('count must be small, medium or large');
        }
        this.#count = COUNTS[name];
        this.#example.count = this.#count;
        for (const [KEY, BUTTON] of Object.entries(this.#buttons)) {
            BUTTON.setAttribute('aria-pressed', String(KEY === name));
        }
        return this.#example.drawFrame();
    };
    #setPlaying = (on) => {
        this.#playing = on;
        this.#play.setAttribute('aria-pressed', String(on));
        this.#example.resume();
    };
    #pause = () => {
        this.#visible = false;
        cancelAnimationFrame(this.#frame);
    };
    #resume = () => {
        this.#visible = true;
        cancelAnimationFrame(this.#frame);
        if (this.#playing && this.#visible) {
            const TICK = (now) => {
                this.#example.drawFrame(now);
                this.#frame = requestAnimationFrame(TICK);
            };
            this.#frame = requestAnimationFrame(TICK);
        }
    };
    #readPixels = () => {
        const PIXELS = new Uint8Array(this.#width * this.#height * 4);
        this.#device.gl.readPixels(
            0,
            0,
            this.#width,
            this.#height,
            this.#device.gl.RGBA,
            this.#device.gl.UNSIGNED_BYTE,
            PIXELS,
        );
        return PIXELS;
    };
    #dispose = () => {
        cancelAnimationFrame(this.#frame);
        this.#context.dispose();
        this.#device.dispose();
    };
}
