import { createLoop } from '../simloop/loop.js';

/** Deterministic timeline/lifetime; the factory owns isolated simulation and rendering. */
export function createScenario(...args) {
    return new Scenario().open(...args);
}
class Scenario {
    #definition;
    #createRun;
    #canAdvance;
    #onEnd;
    #endTick;
    #repeat;
    #dtMs;
    #timeline;
    #state;
    #tick;
    #cursor;
    #iteration;
    #scope;
    #controller;
    #generation;
    #driving;
    #empty;
    #scheduler;
    open({ definition, createRun, requestFrame, cancelFrame, canAdvance = () => true, onEnd = () => {} } = {}) {
        const OWNER = this;
        this.#definition = definition;
        this.#createRun = createRun;
        this.#canAdvance = canAdvance;
        this.#onEnd = onEnd;

        if (
            !this.#definition ||
            typeof this.#createRun !== 'function' ||
            typeof this.#onEnd !== 'function' ||
            typeof this.#canAdvance !== 'function'
        ) {
            throw new TypeError('scenario definition/factory');
        }
        this.#definition = structuredClone(this.#definition);
        const { tickRate: TICK_RATE, endTick: END_TICK, loop: REPEAT = false } = this.#definition;
        this.#endTick = END_TICK;
        this.#repeat = REPEAT;
        if (
            !Number.isFinite(TICK_RATE) ||
            TICK_RATE <= 0 ||
            !Number.isSafeInteger(this.#endTick) ||
            this.#endTick < 1
        ) {
            throw new RangeError('tickRate/endTick');
        }
        this.#dtMs = 1000 / TICK_RATE;
        this.#timeline = (this.#definition.timeline ?? [])
            .map((event, order) => {
                if ((event.tick === undefined) === (event.atMs === undefined)) {
                    throw new TypeError('exactly one of tick/atMs');
                }
                const TICK = event.tick ?? Math.ceil(event.atMs / this.#dtMs);
                if (
                    !Number.isSafeInteger(TICK) ||
                    TICK < 0 ||
                    TICK > this.#endTick ||
                    (event.atMs !== undefined && (!Number.isFinite(event.atMs) || event.atMs < 0))
                ) {
                    throw new RangeError('event time');
                }
                return {
                    tick: TICK,
                    order,
                    event: structuredClone(event),
                };
            })
            .sort((a, b) => a.tick - b.tick || a.order - b.order);
        this.#state = 'idle';
        this.#tick = 0;
        this.#cursor = 0;
        this.#iteration = 0;
        this.#scope = null;
        this.#controller = null;
        this.#generation = 0;
        this.#driving = false;
        this.#empty = Object.freeze([]);

        this.#scheduler = createLoop({
            session: {
                inputSize: 0,
                profile: {
                    tickRate: TICK_RATE,
                    maxCatchupSteps: 5,
                },
                pace: 1,
                poll() {},
                releaseInput() {},
                get closed() {
                    return OWNER.#state !== 'playing';
                },
                advance: this.#advance,
            },
            getInput: () => this.#empty,
            canAdvance: this.#canAdvance,
            canObserveInput: () => false,
            render({ alpha }) {
                if (OWNER.#scope && OWNER.#state !== 'disposed') {
                    OWNER.#scope.render?.({
                        tick: OWNER.#tick,
                        timeMs: OWNER.#tick * OWNER.#dtMs,
                        alpha,
                        iteration: OWNER.#iteration,
                    });
                }
            },
            requestFrame,
            cancelFrame,
            onError(error) {
                OWNER.#state = 'stopped';
                OWNER.#release();
                throw error;
            },
        });

        return {
            play: this.#play,
            pause: this.#pause,
            restart: this.#restart,
            stop: this.#stop,
            // Manual QA/export driver: exactly one fixed tick, no wall-clock accumulator.
            step: this.#step,
            pulse: this.#pulse,
            render: this.#render,
            snapshot: this.#snapshot,
            get state() {
                return OWNER.#state;
            },
            dispose: this.#dispose,
        };
    }
    #frame(at, alpha = 0) {
        const EVENTS = [];
        while (this.#cursor < this.#timeline.length && this.#timeline[this.#cursor].tick <= at) {
            EVENTS.push(structuredClone(this.#timeline[this.#cursor++].event));
        }
        return {
            tick: at,
            timeMs: at * this.#dtMs,
            dtMs: at === 0 ? 0 : this.#dtMs,
            alpha,
            iteration: this.#iteration,
            events: EVENTS.length ? EVENTS : this.#empty,
        };
    }
    #release() {
        this.#generation++;
        this.#scheduler.stop();
        this.#controller?.abort();
        this.#controller = null;
        const OLD = this.#scope;
        this.#scope = null;
        OLD?.dispose();
    }
    #initialize() {
        this.#tick = 0;
        this.#cursor = 0;
        this.#controller = new AbortController();
        this.#scope = (0, this.#createRun)({
            seed: this.#definition.seed,
            initialState: structuredClone(this.#definition.initialState),
            scene: structuredClone(this.#definition.scene),
            signal: this.#controller.signal,
            iteration: this.#iteration,
        });
        if (!this.#scope || typeof this.#scope.step !== 'function' || typeof this.#scope.dispose !== 'function') {
            throw new TypeError('isolated run step/dispose');
        }
        const INITIAL = this.#frame(0);
        if (INITIAL.events.length && typeof this.#scope.initialize !== 'function') {
            throw new TypeError('tick zero events require initialize');
        }
        this.#scope.initialize?.(INITIAL);
    }
    #advance = () => {
        if (this.#state !== 'playing') {
            return {
                status: 'held',
                tick: this.#tick,
            };
        }
        const TOKEN = this.#generation;
        this.#scope.step(this.#frame(++this.#tick));
        if (TOKEN !== this.#generation) {
            return {
                status: 'advanced',
                tick: this.#tick,
            };
        }
        if (this.#tick === this.#endTick || this.#scope.isComplete?.()) {
            this.#state = 'ended';
            this.#scheduler.stop();
            this.#scope.pause?.();
            (0, this.#onEnd)(this.#snapshot());
            if (TOKEN === this.#generation && this.#scope) {
                this.#scope.render?.({
                    tick: this.#tick,
                    timeMs: this.#tick * this.#dtMs,
                    alpha: 0,
                    iteration: this.#iteration,
                });
            }
            if (TOKEN === this.#generation && this.#state === 'ended' && this.#repeat) {
                const AUTOMATIC = this.#driving;
                this.#release();
                this.#iteration++;
                this.#initialize();
                this.#state = 'playing';
                if (AUTOMATIC) {
                    this.#scheduler.start();
                }
            }
        }
        return {
            status: 'advanced',
            tick: this.#tick,
        };
    };
    #snapshot = () => {
        return {
            state: this.#state,
            tick: this.#tick,
            timeMs: this.#tick * this.#dtMs,
            iteration: this.#iteration,
        };
    };
    #play = ({ automatic = true } = {}) => {
        if (this.#state === 'disposed' || this.#state === 'playing' || this.#state === 'ended') {
            return;
        }
        try {
            if (!this.#scope) {
                this.#initialize();
            }
            this.#state = 'playing';
            this.#driving = automatic;
            this.#scheduler.resetTiming();
            if (automatic) {
                this.#scheduler.start();
            }
        } catch (error) {
            this.#state = 'stopped';
            this.#release();
            throw error;
        }
    };
    #pause = () => {
        if (this.#state !== 'playing') {
            return;
        }
        this.#state = 'paused';
        this.#scheduler.stop();
        this.#scheduler.resetTiming();
        this.#scope?.pause?.();
    };
    #restart = ({ automatic = true } = {}) => {
        if (this.#state === 'disposed') {
            return;
        }
        this.#state = 'stopped';
        this.#release();
        this.#iteration = 0;
        this.#play({
            automatic,
        });
    };
    #stop = () => {
        if (this.#state === 'disposed') {
            return;
        }
        this.#state = 'stopped';
        this.#release();
    };
    #step = () => {
        if (this.#driving && this.#scheduler.running) {
            throw new Error('pause automatic scheduling before manual stepping');
        }
        try {
            if (this.#state === 'playing' && !(0, this.#canAdvance)()) {
                return { status: 'held', tick: this.#tick };
            }
            return this.#advance();
        } catch (error) {
            this.#state = 'stopped';
            this.#release();
            throw error;
        }
    };
    #pulse = (timestamp, options) => {
        if (this.#state === 'playing' && !this.#driving) {
            this.#scheduler.pulse(timestamp, options);
        }
    };
    #render = () => {
        if (this.#scope) {
            this.#scheduler.render();
        }
    };
    #dispose = () => {
        if (this.#state === 'disposed') {
            return;
        }
        this.#state = 'disposed';
        this.#release();
    };
}
