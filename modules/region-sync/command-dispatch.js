// A short queue of uncommitted input. The consumer owns the clock, safe
// execution deadline, and one synchronous commit-and-send operation.
export function createRegionCommandDispatcher(...args) {
    return new RegionCommandDispatcher().open(...args);
}
class RegionCommandDispatcher {
    #dispatch;
    #now;
    #schedule;
    #cancel;
    #deadline;
    #mode;
    #maxWaitMs;
    #maxQueued;
    #sampleMs;
    #highRate;
    #lowRate;
    #highCPU;
    #lowCPU;
    #enterWindows;
    #exitWindows;
    #queue;
    #timer;
    #timerAt;
    #closed;
    #batching;
    #high;
    #low;
    #offered;
    #cost;
    #sampleAt;
    #firstAt;
    #maxWait;
    #flushes;
    #batched;
    open({
        dispatch,
        now = () => performance.now(),
        schedule = setTimeout,
        cancel = clearTimeout,
        deadline = () => Infinity,
        mode = 'adaptive',
        maxWaitMs = 8,
        maxQueued = 128,
        sampleMs = 250,
        highRate = 300,
        lowRate = 120,
        highCPU = 0.12,
        lowCPU = 0.04,
        enterWindows = 2,
        exitWindows = 4,
    } = {}) {
        this.#dispatch = dispatch;
        this.#now = now;
        this.#schedule = schedule;
        this.#cancel = cancel;
        this.#deadline = deadline;
        this.#mode = mode;
        this.#maxWaitMs = maxWaitMs;
        this.#maxQueued = maxQueued;
        this.#sampleMs = sampleMs;
        this.#highRate = highRate;
        this.#lowRate = lowRate;
        this.#highCPU = highCPU;
        this.#lowCPU = lowCPU;
        this.#enterWindows = enterWindows;
        this.#exitWindows = exitWindows;

        if (
            typeof this.#dispatch !== 'function' ||
            !['adaptive', 'immediate', 'batch'].includes(this.#mode) ||
            !Number.isFinite(this.#maxWaitMs) ||
            this.#maxWaitMs < 0 ||
            !Number.isInteger(this.#maxQueued) ||
            this.#maxQueued < 1 ||
            !Number.isFinite(this.#sampleMs) ||
            this.#sampleMs <= 0 ||
            this.#highRate <= this.#lowRate ||
            this.#highCPU <= this.#lowCPU ||
            !Number.isInteger(this.#enterWindows) ||
            this.#enterWindows < 1 ||
            !Number.isInteger(this.#exitWindows) ||
            this.#exitWindows < 1
        ) {
            throw new RangeError('Invalid adaptive command dispatch options');
        }
        this.#queue = [];
        this.#timer = null;
        this.#timerAt = Infinity;
        this.#closed = false;
        this.#batching = this.#mode === 'batch';
        this.#high = 0;
        this.#low = 0;
        this.#offered = 0;
        this.#cost = 0;
        this.#sampleAt = (0, this.#now)();
        this.#firstAt = 0;
        this.#maxWait = 0;
        this.#flushes = 0;
        this.#batched = 0;

        return Object.freeze({
            enqueue: this.#enqueue,
            flush: this.#flush,
            sample: this.#sampleAction,
            snapshot: this.#snapshot,
            close: this.#close,
        });
    }
    #sample(at) {
        const ELAPSED = at - this.#sampleAt;
        if (this.#mode !== 'adaptive' || ELAPSED < this.#sampleMs) {
            return;
        }
        const RATE = (this.#offered * 1000) / ELAPSED;
        const CPU = this.#cost / ELAPSED;
        this.#high = RATE >= this.#highRate || CPU >= this.#highCPU ? this.#high + 1 : 0;
        this.#low = RATE <= this.#lowRate && CPU <= this.#lowCPU ? this.#low + 1 : 0;
        if (this.#batching && (this.#low >= this.#exitWindows || ELAPSED >= this.#sampleMs * (this.#exitWindows + 1))) {
            this.#batching = false;
        }
        if (!this.#batching && this.#high >= this.#enterWindows) {
            this.#batching = true;
        }
        this.#offered = 0;
        this.#cost = 0;
        this.#sampleAt = at;
    }
    #flush = () => {
        if (this.#timer !== null) {
            (0, this.#cancel)(this.#timer);
        }
        this.#timer = null;
        this.#timerAt = Infinity;
        if (this.#closed || !this.#queue.length) {
            return;
        }
        const ENTRIES = this.#queue;
        this.#queue = [];
        const AT = (0, this.#now)();
        this.#maxWait = Math.max(this.#maxWait, AT - this.#firstAt);
        this.#flushes++;
        if (ENTRIES.length > 1) {
            this.#batched += ENTRIES.length;
        }
        (0, this.#dispatch)(ENTRIES, AT);
        this.#cost += Math.max(0, (0, this.#now)() - AT);
    };
    #enqueue = (input, recipients = 1) => {
        if (this.#closed) {
            return false;
        }
        const AT = (0, this.#now)();
        this.#sample(AT);
        this.#offered += Math.max(0, recipients);
        if (!this.#queue.length) {
            this.#firstAt = AT;
        }
        this.#queue.push(input);
        const WAKE = Math.min(this.#firstAt + this.#maxWaitMs, (0, this.#deadline)(AT));
        if (!this.#batching || this.#queue.length >= this.#maxQueued || WAKE <= AT) {
            this.#flush();
        } else if (WAKE < this.#timerAt) {
            if (this.#timer !== null) {
                (0, this.#cancel)(this.#timer);
            }
            this.#timerAt = WAKE;
            this.#timer = (0, this.#schedule)(this.#flush, WAKE - AT);
        }
        return true;
    };
    #sampleAction = (at = (0, this.#now)()) => {
        this.#sample(at);
    };
    #snapshot = () => {
        return {
            batching: this.#batching,
            queued: this.#queue.length,
            maxWaitMs: this.#maxWait,
            flushes: this.#flushes,
            batched: this.#batched,
        };
    };
    #close = () => {
        this.#closed = true;
        if (this.#timer !== null) {
            (0, this.#cancel)(this.#timer);
        }
        this.#timer = null;
        this.#timerAt = Infinity;
        this.#queue = [];
    };
}
