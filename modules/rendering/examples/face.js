import { VectorContext, WebGLDevice } from '/dist/rendering.js';
import { FACE_IDS, FaceOverlay } from '/dist/face.js';

// A round blob stands in for a vector-assets body: all FaceOverlay needs from a body is its three face sockets
// (`compiled.metadata.sockets`) and from an actor the posed socket positions (`actor.getSocket`).
const SOCKETS = {
    'face-eye-left': [-22, -8],
    'face-eye-right': [22, -8],
    'face-mouth': [0, 22],
};
const BODY = {
    sourcePath: 'example blob',
    metadata: {
        sockets: Object.fromEntries(Object.entries(SOCKETS).map(([id, point]) => [id, { part: 'body', point }])),
    },
};
const BODY_RADIUS = 56;
const BODY_COLOR = [0.96, 0.84, 0.55, 1];
const RING_COLOR = [0.56, 0.82, 0.92, 1];
const CHEEK_COLORS = [null, '#4f8fe8'];
// The grid of every face (baked images) on the left, the selected face drawn large (paths) on the right.
const COLUMNS = 4;
const CELL_WIDTH = 120;
const CELL_HEIGHT = 100;
const GRID_SCALE = 0.7;
const PREVIEW = { x: 600, y: 200, scale: 1.7 };

// The pose is the squash, lean and bounce the game gives its body; the actor reports where the sockets ended up.
function createActor(...args) {
    return new FaceActor().open(...args);
}
class FaceActor {
    #pose;
    open() {
        this.#pose = [1, 0, 0, 1, 0, 0];
        return {
            pose: this.#pose,
            getSocket: this.#getSocket,
            set: this.#set,
        };
    }
    #getSocket = (id) => {
        const [X, Y] = SOCKETS[id];
        return {
            x: this.#pose[0] * X + this.#pose[2] * Y + this.#pose[4],
            y: this.#pose[1] * X + this.#pose[3] * Y + this.#pose[5],
        };
    };
    #set = (timeMs, phase) => {
        const T = timeMs / 420 + phase;
        this.#pose[0] = 1 + 0.07 * Math.sin(T);
        this.#pose[2] = 0.1 * Math.sin(T * 0.7);
        this.#pose[3] = 1 - 0.07 * Math.sin(T);
        this.#pose[5] = -5 * Math.abs(Math.sin(T * 0.5));
    };
}

export function startFace(canvas, statsElement, ...args) {
    return new Face().open(canvas, statsElement, ...args);
}
class Face {
    #statsElement;
    #width;
    #height;
    #device;
    #context;
    #overlay;
    #actor;
    #play;
    #selected;
    #cheek;
    #playing;
    #timeMs;
    #frame;
    #example;
    open(canvas, statsElement) {
        this.#statsElement = statsElement;

        this.#width = canvas.width;
        this.#height = canvas.height;
        this.#device = new WebGLDevice(canvas, {
            alpha: false,
            antialias: true,
            depth: false,
            stencil: false,
            preserveDrawingBuffer: true,
        });
        this.#context = new VectorContext(this.#device);
        this.#overlay = new FaceOverlay(this.#context);
        this.#overlay.prepare();
        this.#actor = createActor();
        this.#play = document.querySelector('#face-play');
        const NEXT = document.querySelector('#face-next');
        const CHEEK = document.querySelector('#face-cheek');
        const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');
        this.#selected = 0;
        this.#cheek = 0;
        this.#playing = !REDUCED_MOTION.matches;
        this.#timeMs = 0;
        this.#frame = 0;
        // Body, then the face over it with the same screen matrix; returns whether the face used baked images.

        this.#example = {
            device: this.#device,
            context: this.#context,
            overlay: this.#overlay,
            selected: FACE_IDS[this.#selected],
            drawn: { images: 0, paths: 0 },
            drawFrame: this.#drawFrame,
            select: this.#select,
            setPlaying: this.#setPlaying,
            pause: this.#pause,
            resume: this.#resume,
            readPixels: this.#readPixels,
            dispose: this.#dispose,
        };
        this.#play.setAttribute('aria-pressed', String(this.#playing));
        this.#play.addEventListener('click', () => this.#example.setPlaying(!this.#playing));
        NEXT.addEventListener('click', () => this.#example.select(FACE_IDS[(this.#selected + 1) % FACE_IDS.length]));
        CHEEK.addEventListener('click', () => {
            this.#cheek = (this.#cheek + 1) % CHEEK_COLORS.length;
            CHEEK.setAttribute('aria-pressed', String(this.#cheek > 0));
            this.#example.drawFrame();
        });
        // Tapping a face in the grid enlarges it on the right.
        canvas.addEventListener('pointerdown', (event) => {
            const BOX = canvas.getBoundingClientRect(),
                X = ((event.clientX - BOX.left) / BOX.width) * this.#width,
                Y = ((event.clientY - BOX.top) / BOX.height) * this.#height,
                INDEX = Math.floor(Y / CELL_HEIGHT) * COLUMNS + Math.floor(X / CELL_WIDTH);
            if (X < COLUMNS * CELL_WIDTH && INDEX >= 0 && INDEX < FACE_IDS.length) {
                this.#example.select(FACE_IDS[INDEX]);
            }
        });
        this.#example.drawFrame(0);
        return this.#example;
    }
    #drawBlob(faceId, matrix, phase) {
        this.#actor.set(this.#timeMs, phase);
        this.#context.save();
        this.#context.transform(matrix[0], matrix[1], matrix[2], matrix[3], matrix[4], matrix[5]);
        this.#context.transform(...this.#actor.pose);
        this.#context.fillStyle = BODY_COLOR;
        this.#context.beginPath();
        this.#context.arc(0, 0, BODY_RADIUS, 0, Math.PI * 2);
        this.#context.fill();
        this.#context.restore();
        return this.#overlay.draw(BODY, this.#actor, faceId, matrix, 1, CHEEK_COLORS[this.#cheek]);
    }
    #drawFrame = (atMs = this.#timeMs) => {
        this.#timeMs = atMs;
        if (!this.#context.beginFrame({ width: this.#width, height: this.#height, clearColor: [0.06, 0.1, 0.14, 1] })) {
            return false;
        }
        let images = 0,
            paths = 0;
        const COUNT = (baked) => (baked ? images++ : paths++);
        for (const [INDEX, FACE] of FACE_IDS.entries()) {
            const X = ((INDEX % COLUMNS) + 0.5) * CELL_WIDTH,
                Y = (Math.floor(INDEX / COLUMNS) + 0.5) * CELL_HEIGHT;
            if (INDEX === this.#selected) {
                this.#context.strokeStyle = RING_COLOR;
                this.#context.lineWidth = 3;
                this.#context.beginPath();
                this.#context.arc(X, Y, BODY_RADIUS * GRID_SCALE + 8, 0, Math.PI * 2);
                this.#context.stroke();
            }
            COUNT(this.#drawBlob(FACE, [GRID_SCALE, 0, 0, GRID_SCALE, X, Y], INDEX));
        }
        COUNT(
            this.#drawBlob(
                FACE_IDS[this.#selected],
                [PREVIEW.scale, 0, 0, PREVIEW.scale, PREVIEW.x, PREVIEW.y],
                this.#selected,
            ),
        );
        this.#context.endFrame();
        this.#example.drawn = { images, paths };
        this.#statsElement.textContent = `표정 ${FACE_IDS[this.#selected]} · 이미지로 ${images}개 · 경로로 ${paths}개 · 그리기 호출 ${this.#device.stats.drawCalls}회`;
        return true;
    };
    #select = (faceId) => {
        const INDEX = FACE_IDS.indexOf(faceId);
        if (INDEX < 0) {
            throw new RangeError('unknown face: ' + faceId);
        }
        this.#selected = INDEX;
        this.#example.selected = faceId;
        return this.#example.drawFrame();
    };
    #setPlaying = (on) => {
        this.#playing = on;
        this.#play.setAttribute('aria-pressed', String(on));
        this.#example.resume();
    };
    #pause = () => {
        cancelAnimationFrame(this.#frame);
    };
    #resume = () => {
        cancelAnimationFrame(this.#frame);
        if (this.#playing) {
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
        this.#overlay.dispose();
        this.#context.dispose();
        this.#device.dispose();
    };
}
