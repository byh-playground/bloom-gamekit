// A new explicit session is required to replenish a spent recovery attempt.
export function createSingleRegionRecovery(options, ...args) {
    return new SingleRegionRecovery().open(options, ...args);
}
class SingleRegionRecovery {
    #timeoutMs;
    #onTimeout;
    #schedule;
    #cancel;
    #used;
    #pending;
    #timer;
    open({ timeoutMs, onTimeout, schedule = setTimeout, cancel = clearTimeout }) {
        const OWNER = this;
        this.#timeoutMs = timeoutMs;
        this.#onTimeout = onTimeout;
        this.#schedule = schedule;
        this.#cancel = cancel;

        if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0 || typeof this.#onTimeout !== 'function') {
            throw new TypeError('Invalid region recovery policy');
        }
        this.#used = false;
        this.#pending = false;

        return Object.freeze({
            get pending() {
                return OWNER.#pending;
            },
            begin: this.#begin,
            finish: this.#finish,
        });
    }
    #finish = () => {
        if (!this.#pending) {
            return;
        }
        this.#pending = false;
        (0, this.#cancel)(this.#timer);
        this.#timer = undefined;
    };
    #begin = () => {
        if (this.#used) {
            return false;
        }
        this.#used = true;
        this.#pending = true;
        this.#timer = (0, this.#schedule)(() => {
            if (!this.#pending) {
                return;
            }
            this.#pending = false;
            this.#timer = undefined;
            (0, this.#onTimeout)();
        }, this.#timeoutMs);
        return true;
    };
}
