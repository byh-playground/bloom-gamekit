// Sockets, routing, and concrete game rules are injected by the consumer.
export function createRelayRuntime(...args) {
    return new RelayRuntime().open(...args);
}
class RelayRuntime {
    #createCore;
    #tickMs;
    #onError;
    #schedule;
    #cancel;
    #core;
    #timer;
    #closed;
    open({ createCore, tickMs, onError = () => {}, schedule = setInterval, cancel = clearInterval } = {}) {
        this.#createCore = createCore;
        this.#tickMs = tickMs;
        this.#onError = onError;
        this.#schedule = schedule;
        this.#cancel = cancel;

        if (typeof this.#createCore !== 'function' || !Number.isFinite(this.#tickMs) || this.#tickMs <= 0) {
            throw new TypeError('Invalid relay runtime options');
        }
        this.#core = null;
        this.#timer = null;
        this.#closed = false;

        return {
            connect: this.#connect,
            inspect: this.#getCore,
            close: this.#close,
        };
    }
    #stopTimer() {
        if (this.#timer !== null) {
            (0, this.#cancel)(this.#timer);
            this.#timer = null;
        }
    }
    #report(error) {
        try {
            (0, this.#onError)(error);
        } catch {
            // A failed logger must not prevent connection and timer cleanup.
        }
    }
    #release() {
        this.#stopTimer();
        const OLD = this.#core;
        this.#core = null;
        try {
            OLD?.close();
        } catch (error) {
            this.#report(error);
        }
    }
    #pulse = (due) => {
        try {
            if (due === undefined) {
                this.#core.pulse();
            } else {
                if (!Number.isSafeInteger(due) || due < 1) {
                    throw new RangeError('Relay pulse due must be a positive safe integer');
                }
                this.#core.pulse(due);
            }
            if (!this.#core.size) {
                this.#stopTimer();
            }
        } catch (error) {
            this.#release();
            this.#report(error);
        }
    };
    #getCore = () => {
        if (this.#closed) {
            throw new Error('Relay closed');
        }
        if (!this.#core) {
            this.#core = (0, this.#createCore)();
        }
        return this.#core;
    };
    #connect = (socket) => {
        const CORE = this.#getCore();
        try {
            const CONNECTED = CORE.connect(socket);
            if (CORE.size && this.#timer === null) {
                this.#timer = (0, this.#schedule)(this.#pulse, this.#tickMs);
            }
            return CONNECTED;
        } catch (error) {
            this.#release();
            this.#report(error);
            throw error;
        }
    };
    #close = () => {
        this.#closed = true;
        this.#release();
    };
}
