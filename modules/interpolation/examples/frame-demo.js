import { RenderObject as R, PresentationRuntime } from '../../../dist/interpolation.js';
import { WebGLDevice, VectorContext } from '../../../dist/rendering.js';
class Shot extends R {
    static renderSchema = {
        x: R.POSITION_X,
        y: R.POSITION_Y,
        color: R.STEP,
    };
    static renderPath = {
        x: 'x',
        y: 'y',
        durationMs: 600,
        maxPoints: 64,
    };
}
// Shape, bend and lifetime are game rules. The module owns display-time sampling.
export function startFrameDemo(canvas, status, ...args) {
    return new FrameDemo().open(canvas, status, ...args);
}
class FrameDemo {
    #status;
    #device;
    #context;
    #view;
    #path;
    #shot;
    #sequence;
    #revision;
    #generation;
    #timeMs;
    #age;
    #alive;
    #stopped;
    #timer;
    open(canvas, status) {
        this.#status = status;

        this.#device = new WebGLDevice(canvas);
        this.#context = new VectorContext(this.#device);
        this.#view = new PresentationRuntime({
            stepMs: 100,
            delayMs: 200,
        });
        this.#path = [];
        this.#shot = {
            x: 0,
            y: 0,
            color: 'cyan',
        };
        this.#sequence = 0;
        this.#revision = 0;
        this.#generation = 0;
        this.#timeMs = 0;
        this.#age = 0;
        this.#alive = false;
        this.#stopped = false;
        const EPOCH = performance.now();
        this.#view.capture(
            {
                revision: this.#revision,
                sequence: this.#sequence,
                timeMs: this.#timeMs,
                entities: [],
            },
            EPOCH,
        );

        this.#timer = setInterval(() => {
            const INITIAL = {
                ...this.#shot,
            };
            this.#timeMs += 100;
            this.#sequence++;
            if (this.#alive) {
                this.#age += 100;
                this.#shot.x += 20;
                this.#shot.y = 100 + Math.max(0, Math.min(100, (this.#age - 500) / 5));
                if (this.#age >= 2000) {
                    this.#alive = false;
                }
            }
            this.#view.capture(
                {
                    revision: this.#revision,
                    sequence: this.#sequence,
                    timeMs: this.#timeMs,
                    entities: this.#alive
                        ? [
                              {
                                  id: 'shot',
                                  generation: this.#generation,
                                  type: Shot,
                                  source: this.#shot,
                                  ...(this.#age === 100
                                      ? {
                                            initialSource: INITIAL,
                                            initialTimeMs: this.#timeMs - 100,
                                        }
                                      : {}),
                              },
                          ]
                        : [],
                },
                performance.now(),
            );
        }, 100);

        requestAnimationFrame(this.#paint);
        this.#spawn();
        return {
            spawn: this.#spawn,
            rollback: this.#rollback,
            dispose: this.#dispose,
        };
    }
    #spawn = () => {
        this.#generation++;
        this.#alive = true;
        this.#age = 0;
        this.#shot.x = 80;
        this.#shot.y = 100;
    };
    #rollback = () => {
        this.#revision++;
        this.#generation++;
        this.#sequence = 0;
        this.#shot.x = 80;
        this.#shot.y = 100;
        this.#age = 0;
        this.#alive = true;
        this.#view.capture(
            {
                revision: this.#revision,
                sequence: this.#sequence,
                timeMs: this.#timeMs,
                mode: 'rollback',
                entities: [
                    {
                        id: 'shot',
                        generation: this.#generation,
                        type: Shot,
                        source: this.#shot,
                    },
                ],
            },
            performance.now(),
        );
    };
    #paint = () => {
        if (this.#stopped) {
            return;
        }
        const NOW = performance.now(),
            FRAME = this.#view.frame(NOW);
        let count = 0;
        if (this.#context.beginFrame({ clearColor: [0.03, 0.06, 0.09, 1] })) {
            this.#context.strokeStyle = [0.2, 0.7, 0.9, 0.7];
            this.#context.lineWidth = 3;
            this.#context.fillStyle = [0.3, 1, 0.8, 1];
            FRAME.forEach((model, id, generation) => {
                count++;
                FRAME.pathInto(id, generation, this.#path);
                if (this.#path.length > 1) {
                    this.#context.beginPath();
                    this.#context.moveTo(this.#path[0].x, this.#path[0].y);
                    for (let i = 1; i < this.#path.length; i++) {
                        this.#context.lineTo(this.#path[i].x, this.#path[i].y);
                    }
                    this.#context.stroke();
                }
                this.#context.fillRect(model.x - 6, model.y - 6, 12, 12);
            });
            this.#context.endFrame();
        }
        this.#status.textContent = `authority alive: ${this.#alive} / displayed: ${count} / display ms: ${FRAME.timeMs.toFixed(0)}`;
        requestAnimationFrame(this.#paint);
    };
    #dispose = () => {
        this.#stopped = true;
        clearInterval(this.#timer);
        this.#context.dispose();
        this.#device.dispose();
    };
}
