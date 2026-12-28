import { ActionState, createDOMInput } from '../../../../dist/input.js';
import { WebGLDevice, VectorContext } from '../../../../dist/rendering.js';
import { CameraViewport } from '../../../../dist/camera.js';
import { PresentationRuntime, RenderObject } from '../../../../dist/interpolation.js';
import { LocalInputPreview, createLoop } from '../../../../dist/simloop.js';
import { createSession, profiles } from '../../../../dist/rollback.js';
import { hashBytes } from '../../../../dist/deterministic.js';

class SimloopDemo {
    static stepUnit(unit, input, commands = []) {
        const AXIS = input[0] === 1 ? -1 : input[0] === 2 ? 1 : 0;
        if (AXIS) {
            unit.direction = AXIS;
        }
        unit.x += AXIS * 20;
        if (commands.some((c) => c.payload[0] === 1)) {
            unit.x += unit.direction * 22;
            unit.roll.progress = 0.01;
            unit.flash = 1;
        } else {
            unit.roll.progress = (unit.roll.progress + 0.18) % 1;
            unit.flash = Math.max(0, unit.flash - 0.2);
        }
        if (unit.x < 24 || unit.x > 696) {
            unit.x = Math.max(24, Math.min(696, unit.x));
            unit.direction *= -1;
            unit.flash = 1;
        }
    }
}

const DT = 100,
    ENCODER = new TextEncoder(),
    DECODER = new TextDecoder();
class Unit extends RenderObject {
    constructor(color) {
        super();
        this.x = 80;
        this.y = 100;
        this.direction = 1;
        this.roll = {
            progress: 0,
        };
        this.flash = 0;
        this.color = color;
    }
    static renderSchema = {
        x: this.POSITION_X,
        y: this.POSITION_Y,
        direction: this.STEP,
        'roll.progress': this.CYCLE,
        flash: this.DECAY,
        color: this.STEP,
    };
    render(r, m) {
        r.fillStyle = m.flash ? [1, 0.65, 0.2, 1] : m.color;
        r.fillRect(m.x - 12, m.y - 14, 24, 28);
        r.fillStyle = [1, 1, 1, 0.85];
        r.fillRect(m.x + m.direction * 13 - 5.5, m.y - 20.5, 11, 3);
    }
}

export function startInputPreviewDemo(canvas, status, ...args) {
    return new InputPreviewDemo().open(canvas, status, ...args);
}
class InputPreviewDemo {
    #status;
    #device;
    #renderer;
    #camera;
    #actions;
    #input;
    #unit;
    #remote;
    #presentation;
    #preview;
    #session;
    #loop;
    #disposed;
    #enabled;
    #frames;
    #pose;
    #captureSequence;
    #worldTick;
    #forkCreates;
    #forkRestores;
    #continuationKey;
    open(canvas, status) {
        const OWNER = this;
        this.#status = status;

        this.#device = new WebGLDevice(canvas, {
            antialias: false,
            preserveDrawingBuffer: true,
        });
        this.#renderer = new VectorContext(this.#device);
        this.#camera = new CameraViewport({
            width: canvas.clientWidth,
            height: canvas.clientHeight,
            dpr: devicePixelRatio || 1,
            x: canvas.width / 2,
            y: canvas.height / 2,
        }).resizeCanvas(canvas);
        this.#actions = new ActionState();
        this.#input = createDOMInput({
            target: canvas,
            state: this.#actions,
            keys: {
                KeyA: 'left',
                ArrowLeft: 'left',
                KeyD: 'right',
                ArrowRight: 'right',
                Space: 'roll',
            },
        });

        this.#disposed = false;
        this.#enabled = true;
        this.#frames = 0;
        this.#pose = {};
        this.#captureSequence = 0;
        this.#worldTick = 0;
        this.#forkCreates = 0;
        this.#forkRestores = 0;

        this.#continuationKey = 'remote-inputs:stable';

        this.#start();
        return {
            renderer: this.#renderer,
            get presentation() {
                return OWNER.#presentation;
            },
            get preview() {
                return OWNER.#preview;
            },
            get session() {
                return OWNER.#session;
            },
            get diagnostics() {
                return {
                    authorityX: OWNER.#unit.x,
                    displayedX: OWNER.#pose.x,
                    displayFlash: OWNER.#pose.flash,
                    remoteX: OWNER.#remote.x,
                    authorityTick: OWNER.#session.tick,
                    authorityHash: hashBytes(OWNER.#snapshot()),
                    frames: OWNER.#frames,
                    pending: OWNER.#preview.pendingCount,
                    forkCreates: OWNER.#forkCreates,
                    forkRestores: OWNER.#forkRestores,
                    metrics: OWNER.#preview.metrics,
                    presentationMetrics: OWNER.#presentation.previewMetrics,
                    confirmedCommandSequence: OWNER.#session.localInputState.executedCommandSequence,
                };
            },
            setPreview: this.#setPreview,
            forceCollision: this.#forceCollision,
            clockGap: this.#clockGap,
            restart: this.#restart,
            dispose: this.#dispose,
        };
    }
    #snapshot = () =>
        ENCODER.encode(
            JSON.stringify({
                unit: this.#unit,
                tick: this.#worldTick,
            }),
        );
    #checkpoint(mode) {
        return this.#preview.reconcile({
            snapshot: this.#snapshot(),
            input: this.#session.localInputState.replayInput ?? this.#session.localInputState.executedInput,
            revision: 0,
            tick: this.#session.tick,
            epoch: 0,
            continuationKey: this.#continuationKey,
            timeMs: performance.now(),
            mode,
            confirmedCommandSequence: this.#session.localInputState.executedCommandSequence,
        });
    }
    #start = () => {
        const OWNER = this;
        this.#unit = new Unit([0.25, 0.55, 1, 1]);
        this.#remote = new Unit([0.9, 0.25, 0.25, 1]);
        this.#remote.x = 575;
        this.#remote.y = 150;
        this.#captureSequence = 0;
        this.#worldTick = 0;
        this.#presentation = new PresentationRuntime({
            stepMs: DT,
            snapDistance: 180,
        });
        const ADAPTER = {
            saveInto: (out) => out.write(this.#snapshot()),
            validateSnapshot(bytes) {
                try {
                    const DATA = JSON.parse(DECODER.decode(bytes)),
                        U = DATA.unit;
                    return (
                        Number.isSafeInteger(DATA.tick) &&
                        DATA.tick >= 0 &&
                        [U.x, U.y, U.direction, U.roll?.progress, U.flash].every(Number.isFinite) &&
                        Array.isArray(U.color) &&
                        U.color.length === 4 &&
                        U.color.every(Number.isFinite)
                    );
                } catch {
                    return false;
                }
            },
            load(bytes) {
                const DATA = JSON.parse(DECODER.decode(bytes));
                Object.assign(OWNER.#unit, DATA.unit);
                OWNER.#worldTick = DATA.tick;
            },
            step(frame) {
                if (frame.tick !== OWNER.#worldTick) {
                    throw Error('Authority tick boundary');
                }
                SimloopDemo.stepUnit(OWNER.#unit, frame.inputs[0].input, frame.inputs[0].commands);
                OWNER.#worldTick++;
            },
        };
        this.#session = createSession({
            players: ['local'],
            localPlayerId: 'local',
            sessionId: 'preview',
            simulationVersion: 'preview-v2',
            seed: 1,
            inputSize: 1,
            adapter: ADAPTER,
            recordReplay: false,
            profile: {
                ...profiles.lockstep,
                tickRate: 10,
                maxCatchupSteps: 1,
                baseInputDelayTicks: 2,
                minInputDelayTicks: 2,
                maxInputDelayTicks: 2,
                adaptiveInputDelay: false,
                pacingPolicy: 'none',
                checksumInterval: 1,
            },
        });
        const ENTITIES = () => [
            {
                id: 'local',
                generation: 0,
                source: this.#unit,
            },
            {
                id: 'remote',
                generation: 0,
                source: this.#remote,
            },
        ];
        this.#presentation.capture(
            {
                revision: 0,
                sequence: 0,
                timeMs: 0,
                entities: ENTITIES(),
            },
            performance.now(),
        );
        this.#preview = new LocalInputPreview({
            presentation: this.#presentation,
            isActive: (fork) => fork.unit.flash > 0,
            stepMs: DT,
            maxPendingInputs: 8,
            maxFutureTicks: 8,
            maxAgeMs: 1500,
            captureSnapshot: this.#snapshot,
            createFork: (bytes) => {
                this.#forkCreates++;
                const FORK = new Unit([0.15, 1, 0.55, 1]);
                let forkTick;
                const RESTORE = (b) => {
                    this.#forkRestores++;
                    const DATA = JSON.parse(DECODER.decode(b));
                    Object.assign(FORK, DATA.unit);
                    forkTick = DATA.tick;
                    FORK.color = [0.15, 1, 0.55, 1];
                };
                RESTORE(bytes);
                return {
                    unit: FORK,
                    restore: RESTORE,
                    step: (bytes, ctx) => {
                        if (ctx.tick !== forkTick) {
                            throw Error('Detached replay compressed a tick gap');
                        }
                        for (const COMMAND of ctx.commands) {
                            if (COMMAND.executeTick !== undefined && COMMAND.executeTick !== forkTick) {
                                throw Error('Canonical command executed at wrong preview tick');
                            }
                        }
                        SimloopDemo.stepUnit(FORK, bytes, ctx.commands);
                        forkTick++;
                    },
                };
            },
            readEntities: (fork) => [
                {
                    id: 'local',
                    generation: 0,
                    source: fork.unit,
                },
            ],
        });
        this.#checkpoint('reset');
        this.#loop = createLoop({
            session: this.#session,
            inputPreview: this.#preview,
            getInput() {
                const LEFT = OWNER.#actions.sample('left').held,
                    RIGHT = OWNER.#actions.sample('right').held,
                    ROLL = OWNER.#actions.sample('roll').pressed;
                OWNER.#actions.consume();
                return {
                    input: Uint8Array.of(LEFT === RIGHT ? 0 : LEFT ? 1 : 2),
                    commands: ROLL
                        ? [
                              {
                                  payload: Uint8Array.of(1),
                              },
                          ]
                        : [],
                    predict: LEFT || RIGHT || ROLL,
                    continuationKey: OWNER.#continuationKey,
                };
            },
            onPreviewError: (error) => {
                throw error;
            },
            onAdvance(result) {
                if (result.status !== 'advanced') {
                    return;
                }
                OWNER.#presentation.capture(
                    {
                        revision: 0,
                        sequence: ++OWNER.#captureSequence,
                        timeMs: OWNER.#session.tick * DT,
                        entities: ENTITIES(),
                    },
                    performance.now(),
                );
                const METADATA = OWNER.#session.localInputState;
                const CONTINUED = OWNER.#preview.continueFromCheckpoint({
                    input: METADATA.replayInput ?? METADATA.executedInput,
                    revision: 0,
                    tick: OWNER.#session.tick,
                    epoch: METADATA.epoch,
                    continuationKey: OWNER.#continuationKey,
                    timeMs: performance.now(),
                    confirmedCommandSequence: METADATA.executedCommandSequence ?? undefined,
                });
                if (!CONTINUED) {
                    OWNER.#checkpoint('continuous');
                }
            },
            render() {
                OWNER.#frames++;
                const NOW = performance.now();
                OWNER.#renderer.beginFrame({ clearColor: [0.035, 0.07, 0.09, 1] });
                OWNER.#camera.applyToContext(OWNER.#renderer);
                OWNER.#renderer.fillStyle = [0.25, 0.36, 0.4, 1];
                OWNER.#renderer.fillRect(35, 114, 650, 2);
                OWNER.#presentation.render(OWNER.#unit, OWNER.#renderer, NOW);
                OWNER.#presentation.render(OWNER.#remote, OWNER.#renderer, NOW);
                OWNER.#renderer.endFrame();
                OWNER.#pose = OWNER.#presentation.modelFor(OWNER.#unit, NOW);
                OWNER.#status.textContent = `authority tick=${OWNER.#session.tick} · x=${OWNER.#unit.x.toFixed(1)} · displayed=${OWNER.#pose.x.toFixed(1)} · pending=${OWNER.#preview.pendingCount} · preview=${OWNER.#enabled}`;
            },
        });
        this.#loop.start();
    };
    #setPreview = (value) => {
        this.#enabled = !!value;
        this.#preview.setEnabled(this.#enabled);
        if (this.#enabled) {
            this.#checkpoint('reset');
        }
    };
    #forceCollision = () => {
        this.#unit.x = 695;
        this.#presentation.capture(
            {
                revision: 0,
                sequence: ++this.#captureSequence,
                timeMs: this.#session.tick * DT,
                entities: [
                    {
                        id: 'local',
                        generation: 0,
                        source: this.#unit,
                    },
                    {
                        id: 'remote',
                        generation: 0,
                        source: this.#remote,
                    },
                ],
            },
            performance.now(),
        );
        this.#checkpoint('reset');
    };
    #clockGap = () => {
        this.#loop.resetTiming(false);
        this.#preview.clockGap();
    };
    #restart = () => {
        this.#loop.stop();
        this.#preview.dispose();
        this.#session.close();
        this.#start();
    };
    #dispose = () => {
        // The owner can be disposed explicitly before pagehide calls it again.
        // Stop the loop while its preview is live; never clear a disposed preview.
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#loop.stop();
        this.#preview.dispose();
        this.#session.close();
        this.#input.dispose();
        this.#renderer.dispose();
        this.#device.dispose();
    };
}
