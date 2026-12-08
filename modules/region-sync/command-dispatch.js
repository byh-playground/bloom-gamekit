// A short queue of uncommitted input. The consumer owns the clock, safe
// execution deadline, and one synchronous commit-and-send operation.
export function createRegionCommandDispatcher({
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
    if (
        typeof dispatch !== 'function' ||
        !['adaptive', 'immediate', 'batch'].includes(mode) ||
        !Number.isFinite(maxWaitMs) ||
        maxWaitMs < 0 ||
        !Number.isInteger(maxQueued) ||
        maxQueued < 1 ||
        !Number.isFinite(sampleMs) ||
        sampleMs <= 0 ||
        highRate <= lowRate ||
        highCPU <= lowCPU ||
        !Number.isInteger(enterWindows) ||
        enterWindows < 1 ||
        !Number.isInteger(exitWindows) ||
        exitWindows < 1
    ) {
        throw new RangeError('Invalid adaptive command dispatch options');
    }
    let queue = [];
    let timer = null;
    let timerAt = Infinity;
    let closed = false;
    let batching = mode === 'batch';
    let high = 0;
    let low = 0;
    let offered = 0;
    let cost = 0;
    let sampleAt = now();
    let firstAt = 0;
    let maxWait = 0;
    let flushes = 0;
    let batched = 0;

    function sample(at) {
        const ELAPSED = at - sampleAt;
        if (mode !== 'adaptive' || ELAPSED < sampleMs) {
            return;
        }
        const RATE = (offered * 1000) / ELAPSED;
        const CPU = cost / ELAPSED;
        high = RATE >= highRate || CPU >= highCPU ? high + 1 : 0;
        low = RATE <= lowRate && CPU <= lowCPU ? low + 1 : 0;
        if (batching && (low >= exitWindows || ELAPSED >= sampleMs * (exitWindows + 1))) {
            batching = false;
        }
        if (!batching && high >= enterWindows) {
            batching = true;
        }
        offered = 0;
        cost = 0;
        sampleAt = at;
    }

    function flush() {
        if (timer !== null) {
            cancel(timer);
        }
        timer = null;
        timerAt = Infinity;
        if (closed || !queue.length) {
            return;
        }
        const ENTRIES = queue;
        queue = [];
        const AT = now();
        maxWait = Math.max(maxWait, AT - firstAt);
        flushes++;
        if (ENTRIES.length > 1) {
            batched += ENTRIES.length;
        }
        dispatch(ENTRIES, AT);
        cost += Math.max(0, now() - AT);
    }

    return Object.freeze({
        enqueue(input, recipients = 1) {
            if (closed) {
                return false;
            }
            const AT = now();
            sample(AT);
            offered += Math.max(0, recipients);
            if (!queue.length) {
                firstAt = AT;
            }
            queue.push(input);
            const WAKE = Math.min(firstAt + maxWaitMs, deadline(AT));
            if (!batching || queue.length >= maxQueued || WAKE <= AT) {
                flush();
            } else if (WAKE < timerAt) {
                if (timer !== null) {
                    cancel(timer);
                }
                timerAt = WAKE;
                timer = schedule(flush, WAKE - AT);
            }
            return true;
        },
        flush,
        sample(at = now()) {
            sample(at);
        },
        snapshot() {
            return { batching, queued: queue.length, maxWaitMs: maxWait, flushes, batched };
        },
        close() {
            closed = true;
            if (timer !== null) {
                cancel(timer);
            }
            timer = null;
            timerAt = Infinity;
            queue = [];
        },
    });
}
