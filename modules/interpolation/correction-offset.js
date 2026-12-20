import { displayClock, finite } from './schema.js';

/** A detached scalar offset for smoothing a render-only correction against a moving target. */
export class CorrectionOffset {
    #durationMs;
    #nowMs = -Infinity;
    #startedAtMs = 0;
    #offset = 0;
    #previousDisplayed = 0;
    #correctedTarget = 0;

    /** @param {{durationMs:number}} options */
    constructor({ durationMs }) {
        if (finite(durationMs, 'durationMs') <= 0) {
            throw new RangeError('durationMs must be positive');
        }
        this.#durationMs = durationMs;
    }

    /** Start from the last presented value at the renderer's monotonic time. */
    correct(previousDisplayed, correctedTarget, nowMs) {
        const NOW = displayClock(this.#nowMs, nowMs);
        const OFFSET =
            finite(previousDisplayed, 'previousDisplayed') -
            finite(correctedTarget, 'correctedTarget');
        if (!Number.isFinite(OFFSET)) {
            throw new RangeError('render correction offset overflow');
        }
        this.#offset = OFFSET;
        this.#nowMs = this.#startedAtMs = NOW;
        this.#previousDisplayed = previousDisplayed;
        this.#correctedTarget = correctedTarget;
    }

    /** Follow the current target while decaying the last correction's offset. */
    sample(currentTarget, nowMs) {
        finite(currentTarget, 'currentTarget');
        this.#nowMs = displayClock(this.#nowMs, nowMs);
        if (!this.#offset) {
            return currentTarget;
        }
        const PROGRESS = (this.#nowMs - this.#startedAtMs) / this.#durationMs;
        if (PROGRESS >= 1) {
            this.reset();
            return currentTarget;
        }
        if (PROGRESS === 0 && currentTarget === this.#correctedTarget) {
            return this.#previousDisplayed;
        }
        const VALUE = currentTarget + this.#offset * (1 - PROGRESS);
        if (!Number.isFinite(VALUE)) {
            throw new RangeError('render correction value overflow');
        }
        return VALUE;
    }

    /** Clear the correction for a visual discontinuity without changing the display clock. */
    reset() {
        this.#offset = 0;
    }
}
