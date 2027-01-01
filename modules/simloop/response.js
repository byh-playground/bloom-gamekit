// A discrete edge can borrow part of the following interval. Keep the
// absolute deadline so repeated clicks cannot speed up the simulation.
export class ResponseClock {
    #next;
    #period;
    #early;
    #retry = false;
    constructor(rate, earlyMs = 0) {
        if (!(Number.isFinite(rate) && rate > 0 && Number.isFinite(earlyMs) && earlyMs >= 0 && earlyMs < 1000 / rate)) {
            throw new RangeError('Response clock rate or lead');
        }
        this.#period = 1000 / rate;
        this.#early = earlyMs;
    }
    reset(now) {
        this.#next = now;
        this.#retry = false;
    }
    advance(now, edge, step) {
        this.#next ??= now;
        if (now + (edge ? this.#early : 0) < this.#next && !this.#retry) {
            return;
        }
        const RESULT = step();
        this.#retry = RESULT?.status === 'stalled' || RESULT?.status === 'resimulating';
        if (!this.#retry) {
            this.#next = Math.max(now - this.#period, this.#next) + this.#period;
        }
        return RESULT;
    }
}

export class ResponseSamples {
    #samples;
    #count = 0;
    constructor(capacity = 256) {
        if (!Number.isSafeInteger(capacity) || capacity < 1) {
            throw new RangeError('Sample capacity');
        }
        this.#samples = new Float64Array(capacity);
    }
    record(ms) {
        if (!Number.isFinite(ms) || ms < 0) {
            throw new RangeError('Elapsed milliseconds');
        }
        this.#samples[this.#count++ % this.#samples.length] = ms;
    }
    summary() {
        const VALUES = this.#samples.slice(0, this.#count).sort();
        const AT = (fraction) => VALUES[Math.ceil(VALUES.length * fraction) - 1] ?? null;
        return { count: VALUES.length, p50: AT(0.5), p95: AT(0.95), p99: AT(0.99) };
    }
}

// Quantize a continuous axis with a dead band around the last published sample.
export class SampleAxis {
    #last;
    #unit;
    constructor(unit) {
        if (!Number.isFinite(unit) || unit <= 0) {
            throw new RangeError('Axis resolution');
        }
        this.#unit = unit;
    }
    sample(value) {
        if (this.#last === undefined || Math.abs(value - this.#last) >= this.#unit) {
            this.#last = Math.round(value / this.#unit) * this.#unit;
        }
        return this.#last;
    }
    reset() {
        this.#last = undefined;
    }
}

// Avoid blocking on an already busy GPU. Never wait synchronously.
export class RenderBudget {
    #gl;
    #fence;
    constructor(gl) {
        this.#gl = gl;
    }
    available() {
        if (this.#fence && this.#gl.clientWaitSync(this.#fence, 0, 0) === this.#gl.TIMEOUT_EXPIRED) {
            return false;
        }
        this.reset();
        return true;
    }
    submitted() {
        this.reset();
        this.#fence = this.#gl.fenceSync?.(this.#gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    }
    reset() {
        if (this.#fence) {
            this.#gl.deleteSync(this.#fence);
            this.#fence = null;
        }
    }
}
