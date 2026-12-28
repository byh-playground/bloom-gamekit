import { createSpriteAnimation, VectorContext, WebGLDevice } from '/dist/rendering.js';

class AtlasRules {
    // Page p is a 2x2 sheet of four shapes in one hue; the hue identifies the page on screen.
    static drawPage(page) {
        const SHEET = document.createElement('canvas');
        SHEET.width = SHEET.height = PAGE_SIZE;
        const SHEET_CONTEXT = SHEET.getContext('2d');
        for (let cell = 0; cell < 4; cell++) {
            const X = (cell % 2) * CELL + CELL / 2;
            const Y = Math.floor(cell / 2) * CELL + CELL / 2;
            const R = CELL * 0.42;
            SHEET_CONTEXT.fillStyle = `hsl(${page * 90 + 20}, 80%, ${45 + cell * 6}%)`;
            SHEET_CONTEXT.beginPath();
            if (cell === 0) {
                SHEET_CONTEXT.arc(X, Y, R, 0, Math.PI * 2);
            } else if (cell === 1) {
                SHEET_CONTEXT.rect(X - R, Y - R, R * 2, R * 2);
            } else if (cell === 2) {
                SHEET_CONTEXT.moveTo(X, Y - R);
                SHEET_CONTEXT.lineTo(X + R, Y + R);
                SHEET_CONTEXT.lineTo(X - R, Y + R);
                SHEET_CONTEXT.closePath();
            } else {
                SHEET_CONTEXT.moveTo(X, Y - R);
                SHEET_CONTEXT.lineTo(X + R, Y);
                SHEET_CONTEXT.lineTo(X, Y + R);
                SHEET_CONTEXT.lineTo(X - R, Y);
                SHEET_CONTEXT.closePath();
            }
            SHEET_CONTEXT.fill();
        }
        return SHEET;
    }

    static cellRect(cell) {
        return { x: (cell % 2) * CELL, y: Math.floor(cell / 2) * CELL, width: CELL, height: CELL };
    }
}

const PAGE_COUNT = 4;
const CELL = 32;
const PAGE_SIZE = CELL * 2;
const SPRITE_COUNT = 240;

export function startAtlas(canvas, statsElement, ...args) {
    return new Atlas().open(canvas, statsElement, ...args);
}
class Atlas {
    #statsElement;
    #width;
    #height;
    #device;
    #context;
    #sprites;
    #players;
    #seed;
    #placements;
    #buttons;
    #example;
    open(canvas, statsElement) {
        this.#statsElement = statsElement;

        this.#width = canvas.width;
        this.#height = canvas.height;
        this.#device = new WebGLDevice(canvas, {
            alpha: false,
            antialias: false,
            preserveDrawingBuffer: true,
        });
        this.#context = new VectorContext(this.#device);
        // One atlas region per sheet; the device array holds all four.
        const REGIONS = Array.from({ length: PAGE_COUNT }, (_unused, page) => {
            const REGION = this.#device.textureAtlas.allocate(PAGE_SIZE, PAGE_SIZE, { filter: 'nearest' });
            this.#device.textureAtlas.upload(REGION, AtlasRules.drawPage(page));
            return REGION;
        });
        this.#sprites = REGIONS.map((region) =>
            createSpriteAnimation(this.#context, region, {
                frames: [0, 1, 2, 3].map((cell) => ({ ...AtlasRules.cellRect(cell), durationMs: 100 })),
                clips: Object.fromEntries([0, 1, 2, 3].map((cell) => [`c${cell}`, { frames: [cell] }])),
            }),
        );
        this.#players = Array.from({ length: PAGE_COUNT * 4 }, (_unused, index) =>
            this.#sprites[Math.floor(index / 4)].createActor({ clip: `c${index % 4}` }),
        );
        // Deterministic placement; sprite i uses page i % 4, so consecutive sprites never share a page.
        this.#seed = 12345;

        this.#placements = Array.from({ length: SPRITE_COUNT }, (_unused, index) => ({
            frame: (index % PAGE_COUNT) * 4 + (Math.floor(index / PAGE_COUNT) % 4),
            x: Math.floor(this.#random() * (this.#width - CELL)),
            y: Math.floor(this.#random() * (this.#height - CELL)),
        }));
        this.#buttons = {
            sprites: document.querySelector('#atlas-sprites'),
            mixed: document.querySelector('#atlas-mixed'),
        };
        this.#example = {
            device: this.#device,
            mode: 'sprites',
            drawCalls: 0,
            spriteCount: SPRITE_COUNT,
            setMode: this.#setMode,
            readPixels: this.#readPixels,
            dispose: this.#dispose,
        };
        this.#buttons.sprites.addEventListener('click', () => this.#example.setMode('sprites'));
        this.#buttons.mixed.addEventListener('click', () => this.#example.setMode('mixed'));
        this.#example.setMode('sprites');
        return this.#example;
    }
    #random() {
        this.#seed = (this.#seed * 1664525 + 1013904223) >>> 0;
        return this.#seed / 4294967296;
    }
    #setMode = (mode) => {
        if (mode !== 'sprites' && mode !== 'mixed') {
            throw new TypeError('mode must be sprites or mixed');
        }
        this.#example.mode = mode;
        this.#context.beginFrame({ width: this.#width, height: this.#height, clearColor: [0.06, 0.1, 0.14, 1] });
        for (const PLACEMENT of this.#placements) {
            if (mode === 'mixed') {
                this.#context.fillStyle = 'rgba(255, 255, 255, 0.25)';
                this.#context.fillRect(PLACEMENT.x - 2, PLACEMENT.y - 2, CELL + 4, CELL + 4);
            }
            this.#players[PLACEMENT.frame].draw({
                timeMs: 0,
                matrix: [1, 0, 0, 1, PLACEMENT.x, PLACEMENT.y],
            });
        }
        this.#example.drawCalls = this.#context.endFrame().drawCalls;
        for (const [NAME, BUTTON] of Object.entries(this.#buttons)) {
            BUTTON.setAttribute('aria-pressed', String(NAME === mode));
        }
        this.#statsElement.textContent =
            `그리기 호출 ${this.#example.drawCalls}회 · 스프라이트 ${SPRITE_COUNT}개` +
            (mode === 'mixed' ? ` · 사각형 ${SPRITE_COUNT}개 끼워 그림` : '');
        return this.#example.drawCalls;
    };
    #readPixels = () => {
        const GL = this.#device.gl;
        const PIXELS = new Uint8Array(this.#width * this.#height * 4);
        GL.readPixels(0, 0, this.#width, this.#height, GL.RGBA, GL.UNSIGNED_BYTE, PIXELS);
        return PIXELS;
    };
    #dispose = () => {
        this.#sprites.forEach((sprites) => sprites.dispose());
        this.#context.dispose();
        this.#device.dispose();
    };
}
