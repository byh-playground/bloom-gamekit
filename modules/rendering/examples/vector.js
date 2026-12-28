import { GlyphAtlas, VectorContext, WebGLDevice } from '/dist/rendering.js';

// Prebaked 5x7 bitmap cells: G, F, X. No font rasterization or pixel readback.

class VectorRules {
    static bitmapAtlas(device) {
        const CHARS = Object.keys(BITMAP),
            WIDTH = CHARS.length * CELL_WIDTH,
            DATA = new Uint8Array(WIDTH * CELL_HEIGHT * 4),
            GLYPHS = {};
        CHARS.forEach((char, index) => {
            for (let y = 0; y < CELL_HEIGHT; y++) {
                for (let x = 0; x < 5; x++) {
                    if (BITMAP[char][y] & (1 << (4 - x))) {
                        DATA.set([255, 255, 255, 255], (y * WIDTH + index * CELL_WIDTH + x) * 4);
                    }
                }
            }
            GLYPHS[`U+${char.codePointAt(0).toString(16)}`] = {
                x: index * CELL_WIDTH,
                y: 0,
                width: 5,
                height: CELL_HEIGHT,
                advance: 6,
                bearingY: 7,
            };
        });
        return new GlyphAtlas(device, {
            width: WIDTH,
            height: CELL_HEIGHT,
            data: DATA,
            glyphs: GLYPHS,
            unitsPerEm: 7,
            ascent: 7,
            descent: 0,
            filter: 'nearest',
        });
    }

    static polygon(context, points) {
        context.beginPath();
        context.moveTo(...points[0]);
        for (const POINT of points.slice(1)) {
            context.lineTo(...POINT);
        }
        context.closePath();
        context.fill();
    }
}

const BITMAP = {
    G: [14, 17, 16, 23, 17, 17, 14],
    F: [31, 16, 16, 30, 16, 16, 16],
    X: [17, 17, 10, 4, 10, 17, 17],
};
const CELL_WIDTH = 6;
const CELL_HEIGHT = 7;
const RED = [0.98, 0.14, 0.12, 1];

export function startVector(canvas, statsElement, ...args) {
    return new Vector().open(canvas, statsElement, ...args);
}
class Vector {
    #device;
    #atlas;
    #context;
    #cpuSubmitMs;
    open(canvas, statsElement) {
        this.#device = new WebGLDevice(canvas, {
            alpha: true,
            antialias: true,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: true,
        });
        this.#atlas = VectorRules.bitmapAtlas(this.#device);
        this.#context = new VectorContext(this.#device, { glyphAtlas: this.#atlas });
        const STARTED = performance.now();
        this.#context.beginFrame({ clearColor: [0.035, 0.055, 0.075, 1] });
        // Two overlapping polygons composed once at half opacity: the overlap is not darker than the rest.
        this.#context.withGroupOpacity(
            0.5,
            () => {
                this.#context.fillStyle = RED;
                VectorRules.polygon(this.#context, [
                    [290, 155],
                    [480, 155],
                    [480, 335],
                    [290, 335],
                ]);
                VectorRules.polygon(this.#context, [
                    [420, 155],
                    [610, 155],
                    [610, 335],
                    [420, 335],
                ]);
            },
            { x: 200, y: 80, width: 500, height: 300 },
        );
        this.#context.beginPath();
        this.#context.moveTo(190, 380);
        this.#context.bezierCurveTo(280, 270, 380, 465, 485, 350);
        this.#context.strokeStyle = [0.36, 0.89, 0.68, 1];
        this.#context.lineWidth = 6;
        this.#context.stroke();
        this.#context.save();
        this.#context.beginPath();
        this.#context.rect(660, 100, 160, 250);
        this.#context.clip();
        this.#context.fillStyle = [0.31, 0.63, 0.92, 1];
        this.#context.beginPath();
        this.#context.moveTo(650, 125);
        this.#context.lineTo(840, 125);
        this.#context.lineTo(785, 305);
        this.#context.lineTo(685, 305);
        this.#context.closePath();
        this.#context.fill('evenodd');
        this.#context.restore();
        this.#context.font = '56px sans-serif';
        this.#context.textAlign = 'center';
        this.#context.textBaseline = 'alphabetic';
        this.#context.fillStyle = [0.94, 0.91, 0.64, 1];
        this.#context.fillText('GFX', 690, 365);
        this.#context.endFrame();
        this.#cpuSubmitMs = performance.now() - STARTED;
        statsElement.textContent =
            `${this.#device.stats.drawCalls} draw calls · ${this.#device.stats.vertices} vertices · ` +
            `${this.#device.stats.bufferBytes.toLocaleString()} uploaded bytes · ` +
            `${this.#device.stats.gpuRenderTargetBytes.toLocaleString()} render-target bytes · CPU submit ${this.#cpuSubmitMs.toFixed(2)} ms`;
        return {
            device: this.#device,
            context: this.#context,
            atlas: this.#atlas,
            cpuSubmitMs: this.#cpuSubmitMs,
            dispose: this.#dispose,
        };
    }
    #dispose = () => {
        this.#context.dispose();
        this.#atlas.dispose();
        this.#device.dispose();
    };
}
