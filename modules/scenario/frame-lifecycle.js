/** Mount one disposable frame. The consumer supplies its readiness protocol and isolation policy. */
export function mountScenarioFrame(...args) {
    return new ScenarioFrame().open(...args);
}
class ScenarioFrame {
    #frame;
    #controller;
    #signal;
    #onLoad;
    #onError;
    #onAbort;
    #ready;
    open({
        container,
        src,
        configure = () => {},
        prepare,
        timeoutMs = 15000,
        timeoutAfterLoad = false,
        loadMessage = 'scenario frame load failed',
        timeoutMessage = 'scenario frame readiness timed out',
    } = {}) {
        if (!container || typeof container.append !== 'function' || !src || typeof configure !== 'function') {
            throw new TypeError('scenario frame container/src');
        }
        if (prepare !== undefined && typeof prepare !== 'function') {
            throw new TypeError('scenario frame prepare');
        }
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || typeof timeoutAfterLoad !== 'boolean') {
            throw new RangeError('scenario frame timeout');
        }
        this.#frame = document.createElement('iframe');
        this.#controller = new AbortController();
        this.#signal = this.#controller.signal;
        let timer;

        const LOADED = new Promise((resolve, reject) => {
            this.#onLoad = () => resolve(true);
            this.#onError = () => reject(new Error(loadMessage));
            this.#onAbort = () => resolve(false);
            this.#frame.addEventListener('load', this.#onLoad, { once: true });
            this.#frame.addEventListener('error', this.#onError, { once: true });
            this.#signal.addEventListener('abort', this.#onAbort, { once: true });
        });

        // A consumer may report ready before the iframe's load event. Keep `loaded`
        // independently live until load, error, or disposal settles it.
        LOADED.then(this.#cleanLoadListeners, this.#cleanLoadListeners);
        const CANCELLED = new Promise((resolve) =>
            this.#signal.addEventListener('abort', () => resolve(false), { once: true }),
        );
        let finished = false;
        const TIMEOUT = new Promise((_, reject) => {
            const START = () => {
                if (!finished && !this.#signal.aborted) {
                    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
                }
            };
            if (timeoutAfterLoad) {
                LOADED.then(
                    (loaded) => {
                        if (loaded) {
                            START();
                        }
                    },
                    () => {},
                );
            } else {
                START();
            }
        });

        try {
            configure(this.#frame);
            // Register a message-based readiness listener before navigation can begin.
            const PREPARED = prepare
                ? Promise.resolve(prepare({ frame: this.#frame, loaded: LOADED, signal: this.#signal }))
                : LOADED;
            this.#frame.src = src;
            container.append(this.#frame);
            const LOAD_FAILURE = LOADED.then(() => new Promise(() => {}));
            this.#ready = Promise.race([PREPARED.then(() => !this.#signal.aborted), LOAD_FAILURE, CANCELLED, TIMEOUT])
                .catch((error) => {
                    this.#dispose();
                    throw error;
                })
                .finally(() => {
                    finished = true;
                    clearTimeout(timer);
                });
        } catch (error) {
            clearTimeout(timer);
            this.#dispose();
            throw error;
        }
        return { frame: this.#frame, ready: this.#ready, dispose: this.#dispose };
    }
    #cleanLoadListeners = () => {
        this.#frame.removeEventListener('load', this.#onLoad);
        this.#frame.removeEventListener('error', this.#onError);
        this.#signal.removeEventListener('abort', this.#onAbort);
    };
    #dispose = () => {
        this.#controller.abort();
        this.#frame.remove();
    };
}
