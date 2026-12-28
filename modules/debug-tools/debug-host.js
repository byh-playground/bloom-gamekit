class DebugHostRules {
    static tick(text) {
        const VALUE = Number(text);
        if (text === '' || !Number.isSafeInteger(VALUE) || VALUE < 0) {
            throw new RangeError(`tick must be a non-negative integer: ${text}`);
        }
        return VALUE;
    }
}

const RESERVED = new Set(['debug', 'scene', 'tick']);
// The virtual clock starts here, so absolute-time animation is the same on every open. A scene must freeze the clock
// before this much real time has passed since the page started, or a time the page already read would run backwards.
const EPOCH_MS = 10_000_000;

/**
 * Replaces `performance.now` with a clock that reads `EPOCH_MS` and moves only by `advance(ms)`. `realTime(fn)` runs fn
 * with the real clock (tick timing); `restore()` puts back exactly what `performance.now` was.
 */

function freezePerformanceNow(...args) {
    return new PerformanceClock().open(...args);
}
class PerformanceClock {
    static #frozen = false;
    #performance;
    #own;
    #real;
    #virtual;
    #restored;
    open() {
        const OWNER = this;

        if (PerformanceClock.#frozen) {
            throw new Error('another debug scene holds the frozen clock; dispose it first');
        }
        this.#performance = globalThis.performance;
        this.#own = Object.getOwnPropertyDescriptor(this.#performance, 'now');
        this.#real = this.#performance.now.bind(this.#performance);
        if (this.#real() >= EPOCH_MS) {
            throw new Error(`the debug clock must be frozen within ${EPOCH_MS} ms of page start`);
        }
        this.#virtual = EPOCH_MS;

        this.#set(this.#virtualNow);
        PerformanceClock.#frozen = true;
        this.#restored = false;

        return {
            clock: {
                now: this.#virtualNow,
                advance(ms) {
                    OWNER.#live();
                    if (!Number.isFinite(ms) || ms < 0) {
                        throw new RangeError(`clock advance must be a finite non-negative number: ${ms}`);
                    }
                    OWNER.#virtual += ms;
                },
                realTime(operation) {
                    OWNER.#live();
                    OWNER.#set(OWNER.#real);
                    try {
                        return operation();
                    } finally {
                        OWNER.#set(OWNER.#virtualNow);
                    }
                },
            },
            restore: this.#restore,
        };
    }
    #virtualNow = () => this.#virtual;
    #set(now) {
        return Object.defineProperty(this.#performance, 'now', { configurable: true, writable: true, value: now });
    }
    #live() {
        if (this.#restored) {
            throw new Error('the debug clock was restored with its scene');
        }
    }
    #restore = () => {
        if (this.#own) {
            Object.defineProperty(this.#performance, 'now', this.#own);
        } else {
            delete this.#performance.now;
        }
        PerformanceClock.#frozen = false;
        this.#restored = true;
    };
}

/**
 * Opens a registered scene from the URL for agent and human inspection: `?debug=1&scene=name&tick=300&...`.
 * The host reads only `debug`, `scene` and `tick`. Every other parameter reaches the scene as the raw string the URL
 * carried; the host declares no types or defaults, so a wrong value fails inside the scene instead of being replaced.
 * A scene that must draw the same picture on every open calls `freezeClock()` from its second argument; the host
 * restores `performance.now` on dispose or failure. Without `debug` nothing is installed and nothing is replaced.
 * On any failure `ready` stays false and `error` holds the message.
 */
export function installDebugHost(...args) {
    return new DebugHost().open(...args);
}
class DebugHost {
    #target;
    #params;
    #name;
    #handle;
    #frozen;
    #pendingStep;
    #debug;
    open({ scenes, search = globalThis.location?.search ?? '', target = globalThis } = {}) {
        const OWNER = this;
        this.#target = target;

        const QUERY = new URLSearchParams(search);
        if (!QUERY.has('debug')) {
            return null;
        }
        this.#params = {};
        for (const [KEY, VALUE] of QUERY) {
            if (!RESERVED.has(KEY)) {
                this.#params[KEY] = VALUE;
            }
        }
        this.#name = QUERY.get('scene');
        this.#handle = null;
        this.#frozen = null;
        this.#pendingStep = false;

        const CONTEXT = {
            freezeClock() {
                OWNER.#frozen ??= freezePerformanceNow();
                return OWNER.#frozen.clock;
            },
        };
        this.#debug = {
            ready: false,
            error: null,
            scene: this.#name,
            params: this.#params,
            tick: 0,
            step: this.#step,
            /** Compact text-able view of what the screen shows. `options` reaches the scene's `state` as given. */
            state: this.#state,
            hash: this.#hash,
            dispose: this.#dispose,
        };
        this.#target.__bloomDebug = this.#debug;
        this.#debug.done = (async () => {
            if (typeof scenes?.[this.#name] !== 'function') {
                throw new Error(`unknown scene: ${this.#name}`);
            }
            this.#handle = (await scenes[this.#name](this.#params, CONTEXT)) ?? {};
            if (QUERY.has('tick')) {
                await this.#debug.step(DebugHostRules.tick(QUERY.get('tick')));
            } else {
                this.#handle.render?.();
            }
            this.#debug.ready = true;
        })().catch((error) => {
            // A scene that failed to open leaves no frozen clock behind; its handle may still need dispose.
            this.#restoreClock();
            this.#debug.error = String(error?.stack || error);
            console.error(error);
        });
        return this.#debug;
    }
    #restoreClock() {
        this.#frozen?.restore();
        this.#frozen = null;
    }
    #step = (count = 1) => {
        if (!this.#handle) {
            throw new Error('scene is not open');
        }
        if (!Number.isSafeInteger(count) || count < 0) {
            throw new RangeError(`step count must be a non-negative integer: ${count}`);
        }
        if (count && typeof this.#handle.step !== 'function') {
            throw new TypeError(`scene ${this.#name} has no step`);
        }
        if (this.#pendingStep) {
            throw new Error('scene step is already in progress');
        }
        const CURRENT = this.#handle;
        const CONTINUE = (from) => {
            for (let index = from; index < count; index++) {
                const RESULT = CURRENT.step();
                if (typeof RESULT?.then === 'function') {
                    return Promise.resolve(RESULT).then(() => {
                        if (this.#handle !== CURRENT) {
                            throw new Error('scene closed while stepping');
                        }
                        this.#debug.tick++;
                        return CONTINUE(index + 1);
                    });
                }
                this.#debug.tick++;
            }
            CURRENT.render?.();
        };
        const RESULT = CONTINUE(0);
        if (RESULT) {
            this.#pendingStep = true;
            return RESULT.finally(() => {
                this.#pendingStep = false;
            });
        }
    };
    #state = (options) => {
        return { scene: this.#name, params: this.#params, tick: this.#debug.tick, ...this.#handle.state?.(options) };
    };
    #hash = () => {
        return this.#handle.hash?.();
    };
    #dispose = () => {
        try {
            this.#handle?.dispose?.();
        } finally {
            this.#handle = null;
            this.#debug.ready = false;
            this.#restoreClock();
            if (this.#target.__bloomDebug === this.#debug) {
                delete this.#target.__bloomDebug;
            }
        }
    };
}
