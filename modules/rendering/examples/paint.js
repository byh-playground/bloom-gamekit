import { VectorContext, WebGLDevice } from '/dist/rendering.js';

// A retained concave "L" clip: a plain convex clip cannot express the notch.
const CLIP_POINTS = new Float32Array([380, 40, 680, 40, 680, 150, 500, 150, 500, 360, 380, 360]);

export function startPaint(canvas, statsElement, ...args) {
    return new Paint().open(canvas, statsElement, ...args);
}
class Paint {
    #statsElement;
    #width;
    #height;
    #device;
    #context;
    #clip;
    #button;
    #example;
    open(canvas, statsElement) {
        this.#statsElement = statsElement;

        this.#width = canvas.width;
        this.#height = canvas.height;
        this.#device = new WebGLDevice(canvas, {
            alpha: false,
            antialias: true,
            depth: false,
            stencil: true,
            preserveDrawingBuffer: true,
        });
        this.#context = new VectorContext(this.#device);
        // Retained clips are created outside a frame, once.
        this.#clip = this.#context.createClipPath(CLIP_POINTS);
        this.#button = document.querySelector('#paint-clip');
        this.#example = {
            device: this.#device,
            context: this.#context,
            clipped: true,
            drawCalls: 0,
            draw: this.#draw,
            readPixels: this.#readPixels,
            dispose: this.#dispose,
        };
        this.#button.addEventListener('click', () => this.#example.draw(!this.#example.clipped));
        this.#example.draw(true);
        return this.#example;
    }
    #draw = (clipped = this.#example.clipped) => {
        this.#example.clipped = clipped;
        this.#context.beginFrame({ width: this.#width, height: this.#height, clearColor: [0.06, 0.1, 0.14, 1] });
        const LINEAR = this.#context.createLinearGradient(30, 0, 330, 0);
        LINEAR.addColorStop(0, '#ed5445');
        LINEAR.addColorStop(0.5, 'rgba(248, 198, 72, 0.7)');
        LINEAR.addColorStop(1, '#344cda');
        this.#context.fillStyle = LINEAR;
        this.#context.beginPath();
        this.#context.roundRect(30, 40, 300, 120, 14);
        this.#context.fill();
        const RADIAL = this.#context.createRadialGradient(180, 280, 4, 180, 280, 86);
        RADIAL.addColorStop(0, '#fff8d0');
        RADIAL.addColorStop(1, '#fff8d000');
        this.#context.fillStyle = RADIAL;
        this.#context.beginPath();
        this.#context.arc(180, 280, 86, 0, Math.PI * 2);
        this.#context.fill();
        // The same gradient painted through the concave clip: only the "L" shape receives color.
        this.#context.save();
        if (clipped) {
            this.#context.clipPath(this.#clip);
        }
        const WIDE = this.#context.createLinearGradient(380, 0, 680, 0);
        WIDE.addColorStop(0, '#5ce3ad');
        WIDE.addColorStop(1, '#4fa0eb');
        this.#context.fillStyle = WIDE;
        this.#context.fillRect(360, 20, 340, 360);
        this.#context.restore();
        this.#example.drawCalls = this.#context.endFrame().drawCalls;
        this.#button.setAttribute('aria-pressed', String(clipped));
        this.#button.textContent = clipped ? '클립 경로 끄기' : '클립 경로 켜기';
        this.#statsElement.textContent = `그리기 호출 ${this.#example.drawCalls}회 · 클립 경로 ${clipped ? '적용' : '없음'}`;
        return this.#example.drawCalls;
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
        this.#context.deleteClipPath(this.#clip);
        this.#context.dispose();
        this.#device.dispose();
    };
}
