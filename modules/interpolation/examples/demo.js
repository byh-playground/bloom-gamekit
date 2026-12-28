import { createLoop } from '../../../dist/simloop.js';
import { InterpolationTimeline } from '../../../dist/interpolation.js';
import { WebGLDevice, VectorContext } from '../../../dist/rendering.js';
import { ActionState, createDOMInput } from '../../../dist/input.js';
import { OrthographicProjection, CameraViewport } from '../../../dist/camera.js';
import { PresentationEventQueue } from '../../../dist/presentation-events.js';
import { DOMHud } from '../../../dist/hud.js';
import { DiagnosticRing } from '../../../dist/debug-tools.js';

// This adapter is owned by the game. A Worker timestamp is simulation metadata only.
export function createPresentation(...args) {
    return new DemoPresentation().open(...args);
}
class DemoPresentation {
    #timeline;
    #pose;
    open(stepMs = 100) {
        this.#timeline = new InterpolationTimeline({
            stepMs,
            schema: {
                x: 'number',
                y: 'number',
                z: 'number',
                health: 'number',
                angle: 'angle',
                state: 'discrete',
            },
        });
        this.#pose = {}; // Shared by camera, body and shadow. Reused every frame.
        return {
            timeline: this.#timeline,
            pose: this.#pose,
            receive: this.#receive,
            frame: this.#frame,
        };
    }
    #receive = (packet, receiptMs) => {
        return this.#timeline.accept(packet, receiptMs);
    };
    #frame = (nowMs) => {
        return this.#timeline.sampleInto('actor', 0, nowMs, this.#pose) ? this.#pose : null;
    };
}

// The game owns its rules and local session capability. simloop owns scheduling;
// this offline scene does not create a network session or invent rollback behavior.
const STEP_MS = 100,
    WORLD_WIDTH = 720,
    WORLD_HEIGHT = 400;
const COLORS = Object.freeze({
    clear: [0.035, 0.065, 0.09, 1],
    grid: [0.12, 0.2, 0.23, 1],
    shadow: [0, 0, 0, 0.35],
    body: [0.24, 0.85, 0.66, 1],
    satellite: [0.3, 0.55, 0.95, 0.85],
    healthBack: [0.12, 0.18, 0.2, 1],
    health: [0.67, 0.94, 0.43, 1],
    target: [1, 0.8, 0.3, 0.6],
});

/** Returns controls/diagnostics; dispose stops its own loop and all DOM/GPU resources. */
export function startDemo(canvas, status, ...args) {
    return new InterpolationDemo().open(canvas, status, ...args);
}
class InterpolationDemo {
    #canvas;
    #status;
    #device;
    #renderer;
    #projection;
    #camera;
    #debug;
    #hudRoot;
    #wrapper;
    #hud;
    #effects;
    #projected;
    #app;
    #actions;
    #sampled;
    #actor;
    #sprite;
    #poses;
    #records;
    #target;
    #running;
    #sequence;
    #tick;
    #rollUntilMs;
    #lastMs;
    #zoom;
    #paused;
    #lastMetricMs;
    #metricFrames;
    #fps;
    #cpuMs;
    #diagnostics;
    #input;
    #sorted;
    #loop;
    open(canvas, status, { autoStart = true } = {}) {
        const OWNER = this;
        this.#canvas = canvas;
        this.#status = status;

        this.#device = new WebGLDevice(this.#canvas);
        this.#renderer = new VectorContext(this.#device);
        this.#projection = new OrthographicProjection();
        this.#camera = new CameraViewport({
            projection: this.#projection,
        });
        this.#debug = new DiagnosticRing({
            release: 'composed gamekit example',
        });
        this.#debug.installGlobal(window);
        this.#hudRoot = document.createElement('div');
        this.#hudRoot.style.cssText = 'position:absolute;inset:0;pointer-events:none';
        this.#wrapper = document.createElement('div');
        this.#wrapper.style.position = 'relative';
        this.#canvas.before(this.#wrapper);
        this.#wrapper.append(this.#canvas, this.#hudRoot);
        this.#hud = new DOMHud({
            camera: this.#camera,
            root: this.#hudRoot,
        });
        this.#hud.add('actor', {
            anchor: {
                x: 280,
                y: 210,
                z: 8,
                offsetY: -28,
            },
            text: 'actor',
        });
        this.#effects = new PresentationEventQueue({
            adapters: {
                roll: {
                    reversible: true,
                    start(event) {
                        return OWNER.#hud.add(event.sequence, {
                            anchor: {
                                ...event.payload,
                                offsetY: -55,
                            },
                            text: 'roll',
                        });
                    },
                    update(_handle, ageMs, event) {
                        OWNER.#hud.setAnchor(event.sequence, {
                            ...event.payload,
                            offsetY: -55 - ageMs / 30,
                        });
                    },
                    stop(_handle, _reason, event) {
                        OWNER.#hud.remove(event.sequence);
                    },
                },
            },
        });
        this.#projected = {};
        this.#app = createPresentation(STEP_MS);
        this.#actions = new ActionState();
        this.#sampled = {
            left: {},
            right: {},
            up: {},
            down: {},
            roll: {},
        };
        const WORLD_POINT = {};
        this.#actor = {
            x: 280,
            y: 210,
            z: 8,
            angle: 0,
            health: 100,
            state: 'idle',
        };
        // Small static RGBA asset uploaded once into the shared atlas. Never uploads a rasterized world canvas.
        this.#sprite = this.#device.textureAtlas.allocate(2, 2, { filter: 'nearest' });
        this.#device.textureAtlas.upload(this.#sprite, {
            width: 2,
            height: 2,
            data: new Uint8Array([255, 255, 255, 255, 255, 166, 80, 255, 255, 166, 80, 255, 255, 255, 255, 255]),
        });
        /** Center-anchored rectangle rotated by `angle` radians, in the current camera transform. */

        this.#poses = Array.from(
            {
                length: 25,
            },
            () => ({}),
        );
        this.#records = this.#poses.map((_, i) => ({
            id: i === 0 ? 'actor' : `orbiter-${i}`,
            generation: 0,
            values: {},
        }));
        this.#target = null;
        this.#running = true;
        this.#sequence = 0;
        this.#tick = 0;
        this.#rollUntilMs = 0;
        this.#lastMs = performance.now();
        this.#zoom = 1;
        this.#paused = false;
        this.#lastMetricMs = this.#lastMs;
        this.#metricFrames = 0;
        this.#fps = 0;
        this.#cpuMs = 0;
        this.#diagnostics = {
            frames: 0,
            tick: 0,
            authorityX: this.#actor.x,
            authorityY: this.#actor.y,
            poseX: this.#actor.x,
            poseY: this.#actor.y,
            rolls: 0,
            fps: 0,
            cpuSubmitMs: 0,
            stepMs: STEP_MS,
            frameIntervals: [],
            renderer: this.#renderer,
        };
        this.#input = createDOMInput({
            target: this.#canvas,
            state: this.#actions,
            keys: {
                KeyA: 'left',
                ArrowLeft: 'left',
                KeyD: 'right',
                ArrowRight: 'right',
                KeyW: 'up',
                ArrowUp: 'up',
                KeyS: 'down',
                ArrowDown: 'down',
                Space: 'roll',
            },
            gestures: {
                tap: 'move',
                doubleTap: 'roll',
                doubleTapMs: 300,
                tapMs: 400,
                dragSlop: 12,
                doubleTapSlop: 32,
            },
            onGesture(event) {
                if (event.type === 'tap') {
                    OWNER.#camera.screenToGroundInto(event.x, event.y, WORLD_POINT);
                    OWNER.#target = {
                        x: WORLD_POINT.x,
                        y: WORLD_POINT.y,
                    }; // Game command, consumed by the next fixed step.
                }
            },
        });

        this.#sorted = [];
        this.#resize();
        this.#receive(this.#lastMs);
        const LOCAL_SESSION = {
            inputSize: 1,
            profile: {
                tickRate: 1000 / STEP_MS,
                maxCatchupSteps: 3,
            },
            metrics: {
                pace: 1,
            },
            get closed() {
                return !OWNER.#running;
            },
            resimulating: false,
            poll() {},
            releaseInput() {
                OWNER.#input.releaseAll();
            },
            advance() {
                OWNER.#authorityStep();
                return {
                    status: 'advanced',
                    tick: OWNER.#tick,
                };
            },
        };
        this.#loop = createLoop({
            session: LOCAL_SESSION,
            canAdvance: () => !this.#paused,
            beforeFrame(timestamp) {
                if (!OWNER.#paused && OWNER.#diagnostics.frameIntervals.length < 180) {
                    OWNER.#diagnostics.frameIntervals.push(Math.max(0, Math.min(250, timestamp - OWNER.#lastMs)));
                }
                OWNER.#lastMs = timestamp;
            },
            // 게시에는 틱 예정 시각을, 표시에는 화면 프레임 시각을 그대로 넘깁니다. 보간이 표시 시계를 소유하므로
            // 프레임 시각이 직전 게시 시각보다 오래돼도 됩니다.
            onAdvance(_result, _submission, tickTimeMs) {
                OWNER.#receive(tickTimeMs);
            },
            render({ frameTimeMs }) {
                if (!OWNER.#paused) {
                    OWNER.#render(frameTimeMs);
                }
            },
        });
        window.addEventListener('resize', this.#resize);
        if (autoStart) {
            this.#loop.start();
        }
        return {
            actions: this.#actions,
            input: this.#input,
            renderer: this.#renderer,
            diagnostics: this.#diagnostics,
            camera: this.#camera,
            hud: this.#hud,
            effects: this.#effects,
            debug: this.#debug,
            setZoom: this.#setZoom,
            pause: this.#pause,
            dispose: this.#dispose,
        };
    }
    #fillCentered(x, y, width, height, paint, angle = 0) {
        this.#renderer.fillStyle = paint;
        this.#renderer.save();
        this.#renderer.translate(x, y);
        this.#renderer.rotate(angle);
        this.#renderer.fillRect(-width / 2, -height / 2, width, height);
        this.#renderer.restore();
    }
    #resize = () => {
        if (this.#renderer.state !== 'ready' || this.#device.state !== 'ready') {
            return;
        }
        const RECT = this.#canvas.getBoundingClientRect();
        this.#camera.setViewport({
            width: RECT.width,
            height: RECT.height,
            dpr: Math.min(window.devicePixelRatio || 1, 2),
            left: RECT.left,
            top: RECT.top,
        });
        this.#camera.resizeCanvas(this.#canvas);
    };
    #authorityStep() {
        this.#tick++;
        for (const KEY of Object.keys(this.#sampled)) {
            this.#actions.sampleInto(KEY, this.#sampled[KEY]);
        }
        if (this.#sampled.roll.pressed) {
            this.#rollUntilMs = this.#tick * STEP_MS + 300;
            this.#diagnostics.rolls++;
            this.#effects.emit({
                tick: this.#tick,
                sequence: this.#diagnostics.rolls,
                entityId: 'actor',
                generation: 0,
                kind: 'roll',
                policy: 'speculative',
                durationMs: 600,
                payload: {
                    x: this.#actor.x,
                    y: this.#actor.y,
                    z: this.#actor.z,
                },
            });
        }
        this.#effects.confirmThrough(this.#tick);
        let dx = Number(this.#sampled.right.held) - Number(this.#sampled.left.held);
        let dy = Number(this.#sampled.down.held) - Number(this.#sampled.up.held);
        if (dx || dy) {
            this.#target = null;
        } else if (this.#target) {
            dx = this.#target.x - this.#actor.x;
            dy = this.#target.y - this.#actor.y;
        }
        const LENGTH = Math.hypot(dx, dy),
            ROLLING = this.#tick * STEP_MS < this.#rollUntilMs;
        const DISTANCE = Math.min(LENGTH, ((ROLLING ? 220 : 90) * STEP_MS) / 1000);
        if (LENGTH) {
            // Keyboard directions have unit magnitude, but targets have world distance.
            const SCALE = this.#target ? DISTANCE / LENGTH : ((ROLLING ? 220 : 90) * STEP_MS) / 1000 / LENGTH;
            this.#actor.x = Math.max(24, Math.min(WORLD_WIDTH - 24, this.#actor.x + dx * SCALE));
            this.#actor.y = Math.max(45, Math.min(WORLD_HEIGHT - 24, this.#actor.y + dy * SCALE));
            this.#actor.angle = Math.atan2(dy, dx);
            this.#actor.state = ROLLING ? 'rolling' : 'walking';
            if (this.#target && LENGTH <= DISTANCE) {
                this.#target = null;
            }
        } else {
            this.#actor.state = 'idle';
        }
        this.#actor.z = ROLLING ? 18 : 8;
        this.#actions.consume(); // Only fixed-step command collection clears edges, never rendering.
    }
    #receive(now) {
        Object.assign(this.#records[0].values, this.#actor);
        for (let i = 1; i < this.#records.length; i++) {
            const PHASE = (this.#tick * STEP_MS) / 1800 + (i * Math.PI * 2) / 24;
            Object.assign(this.#records[i].values, {
                x: 360 + Math.cos(PHASE) * (110 + (i % 3) * 32),
                y: 210 + Math.sin(PHASE) * 105,
                z: 8 + Math.sin(PHASE * 2) * 5,
                health: 50 + i * 2,
                angle: PHASE,
                state: 'orbiting',
            });
        }
        this.#app.receive(
            {
                revision: 0,
                sequence: this.#sequence++,
                timeMs: this.#tick * STEP_MS,
                entities: this.#records,
            },
            now,
        );
    }
    #render(now) {
        const START = performance.now();
        const POSE = this.#app.frame(now);
        if (!POSE || !this.#renderer.beginFrame({ clearColor: COLORS.clear })) {
            return;
        }
        const SCALE = Math.min(this.#camera.width / WORLD_WIDTH, this.#camera.height / WORLD_HEIGHT) * this.#zoom;
        this.#camera.setCamera({
            x: 360 + (POSE.x - 360) * 0.15,
            y: 200 * this.#projection.K,
            zoom: SCALE,
        });
        this.#camera.applyToContext(this.#renderer);
        this.#renderer.strokeStyle = COLORS.grid;
        this.#renderer.lineWidth = 1;
        this.#renderer.beginPath();
        for (let x = 0; x <= WORLD_WIDTH; x += 40) {
            this.#renderer.moveTo(x, 0);
            this.#renderer.lineTo(x, WORLD_HEIGHT * this.#projection.K);
        }
        for (let y = 0; y <= WORLD_HEIGHT; y += 40) {
            this.#renderer.moveTo(0, y * this.#projection.K);
            this.#renderer.lineTo(WORLD_WIDTH, y * this.#projection.K);
        }
        this.#renderer.stroke();
        if (this.#target) {
            this.#renderer.fillStyle = COLORS.target;
            this.#renderer.beginPath();
            this.#renderer.ellipse(this.#target.x, this.#target.y * this.#projection.K, 8, 4);
            this.#renderer.fill();
        }
        // Game chooses explicit painter order: all shadows, then sorted body + health.
        for (let i = 0; i < this.#records.length; i++) {
            this.#app.timeline.sampleInto(this.#records[i].id, 0, now, this.#poses[i]);
            this.#poses[i].actor = i === 0;
            this.#renderer.fillStyle = COLORS.shadow;
            this.#renderer.beginPath();
            this.#renderer.ellipse(this.#poses[i].x, this.#poses[i].y * this.#projection.K, i ? 9 : 16, i ? 4 : 6);
            this.#renderer.fill();
        }
        // Reuse sortable view; pose sampling/authority are not sorted or mutated by renderer.
        this.#sorted.length = 0;
        for (const ITEM of this.#poses) {
            this.#sorted.push(ITEM);
        }
        this.#sorted.sort((a, b) => a.y - b.y);
        for (const ITEM of this.#sorted) {
            this.#projection.projectInto(ITEM.x, ITEM.y, ITEM.z, this.#projected);
            this.#fillCentered(
                this.#projected.x,
                this.#projected.y - 8,
                ITEM.actor ? 24 : 14,
                ITEM.actor ? 24 : 14,
                ITEM.actor ? COLORS.body : COLORS.satellite,
                ITEM.angle,
            );
            this.#fillCentered(this.#projected.x, this.#projected.y - 28, 26, 3, COLORS.healthBack);
            this.#fillCentered(
                this.#projected.x - 13 + (13 * ITEM.health) / 100,
                this.#projected.y - 28,
                (26 * ITEM.health) / 100,
                3,
                COLORS.health,
            );
        }
        this.#renderer.save();
        this.#renderer.translate(640, 65);
        this.#renderer.rotate((this.#tick * STEP_MS) / 1000);
        this.#renderer.drawRegion(this.#sprite, -17, -17, 34, 34);
        this.#renderer.restore();
        const STATS = this.#renderer.endFrame();
        this.#effects.update(now);
        this.#hud.setAnchor('actor', {
            x: POSE.x,
            y: POSE.y,
            z: POSE.z,
        });
        this.#hud.update();
        this.#cpuMs = performance.now() - START;
        this.#diagnostics.frames++;
        this.#diagnostics.tick = this.#tick;
        this.#diagnostics.authorityX = this.#actor.x;
        this.#diagnostics.authorityY = this.#actor.y;
        this.#diagnostics.poseX = POSE.x;
        this.#diagnostics.poseY = POSE.y;
        this.#diagnostics.cpuSubmitMs = this.#cpuMs;
        this.#canvas.dataset.frames = String(this.#diagnostics.frames);
        this.#canvas.dataset.x = String(POSE.x);
        this.#metricFrames++;
        if (now - this.#lastMetricMs >= 500) {
            this.#fps = (this.#metricFrames * 1000) / (now - this.#lastMetricMs);
            this.#metricFrames = 0;
            this.#lastMetricMs = now;
        }
        this.#diagnostics.fps = this.#fps;
        this.#status.textContent = `${STEP_MS}ms fixed step (${1000 / STEP_MS} TPS) → ${this.#fps.toFixed(1)} observed FPS | ${STATS.drawCalls} draws · ${STATS.vertices} vertices · ${STATS.uploadedBytes} B/frame · ${STATS.textureUploads} texture uploads/frame | CPU submit ${this.#cpuMs.toFixed(2)}ms`;
    }
    #setZoom = (value) => {
        if (!Number.isFinite(value) || value < 0.5 || value > 2) {
            throw new RangeError('zoom must be 0.5..2');
        }
        this.#zoom = value;
    };
    #pause = (value = true) => {
        this.#paused = value;
        this.#lastMs = performance.now();
        this.#loop.resetTiming();
    };
    #dispose = () => {
        if (!this.#running) {
            return;
        }
        this.#running = false;
        this.#loop.stop();
        this.#input.dispose();
        this.#effects.dispose();
        this.#hud.dispose();
        this.#debug.dispose();
        this.#hudRoot.remove();
        this.#wrapper.before(this.#canvas);
        this.#wrapper.remove();
        this.#renderer.dispose();
        this.#device.dispose();
        window.removeEventListener('resize', this.#resize);
    };
}
