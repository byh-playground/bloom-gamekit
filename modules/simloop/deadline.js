/**
 * Owns a single timer for a monotonic, fixed-interval pulse cadence.
 * `due` is the number of regular deadlines represented by a pulse; wake pulses
 * use `due: 0` and do not move the regular deadline. Large gaps discard overdue
 * deadlines and resume with one pulse. Call `rebase()` after pause/resume or a
 * rate change; changing the interval callback alone does not move a deadline.
 *
 * @param {object} options
 * @param {() => number} options.getIntervalMs Positive finite interval; read on
 *   start/rebase. Rebase after changing its effective value.
 * @param {(timestampMs: number, info: {due: number, scheduledAtMs: number|null}) => void} options.pulse
 * @param {number} [options.maxBacklogTicks=8] Maximum regular ticks represented
 *   during a delayed pulse before overdue time is dropped.
 * @param {() => number} [options.now=performance.now] Monotonic millisecond clock.
 * @param {(callback: () => void, delayMs: number) => unknown} [options.setTimer=setTimeout]
 * @param {(handle: unknown) => void} [options.clearTimer=clearTimeout]
 * @param {(gap: {elapsedMs: number, droppedTicks: number, timestamp: number, scheduledAtMs: number}) => void} [options.onGap]
 * @returns {{start: () => void, stop: () => void, wake: () => void, rebase: (nowMs?: number) => void, readonly running: boolean, readonly deadlineMs: number|null}}
 *
 * This is a timer cadence helper, not a simulation accumulator or clock. Timer
 * delivery can be late; it provides no frame-rate or real-time guarantee.
 */
export function createDeadlineScheduler(...args) {
    return new DeadlineScheduler().open(...args);
}
class DeadlineScheduler {
    #getIntervalMs;
    #pulse;
    #maxBacklogTicks;
    #now;
    #clearTimer;
    #onGap;
    #active;
    #timerPending;
    #timerHandle;
    #generation;
    #intervalMs;
    #deadline;
    #lastPulseAt;
    #lastNow;
    #dispatchingWake;
    #arm;
    open({
        getIntervalMs,
        getDeadlineMs,
        pulse,
        maxBacklogTicks = 8,
        now = () => performance.now(),
        setTimer = setTimeout,
        clearTimer = clearTimeout,
        onGap,
    } = {}) {
        const OWNER = this;
        this.#getIntervalMs = getIntervalMs;
        this.#pulse = pulse;
        this.#maxBacklogTicks = maxBacklogTicks;
        this.#now = now;
        this.#clearTimer = clearTimer;
        this.#onGap = onGap;

        if (getDeadlineMs !== undefined) {
            if (this.#getIntervalMs !== undefined) {
                throw new TypeError('choose getDeadlineMs or getIntervalMs');
            }
            return ownedDeadline({
                getDeadlineMs,
                pulse: this.#pulse,
                now: this.#now,
                setTimer,
                clearTimer: this.#clearTimer,
            });
        }
        if (typeof this.#getIntervalMs !== 'function') {
            throw new TypeError('getIntervalMs must be a function');
        }
        if (typeof this.#pulse !== 'function') {
            throw new TypeError('pulse must be a function');
        }
        if (!Number.isSafeInteger(this.#maxBacklogTicks) || this.#maxBacklogTicks < 1) {
            throw new RangeError('maxBacklogTicks must be a positive safe integer');
        }
        if (typeof this.#now !== 'function') {
            throw new TypeError('now must be a function');
        }
        if (typeof setTimer !== 'function') {
            throw new TypeError('setTimer must be a function');
        }
        if (typeof this.#clearTimer !== 'function') {
            throw new TypeError('clearTimer must be a function');
        }
        if (this.#onGap !== undefined && typeof this.#onGap !== 'function') {
            throw new TypeError('onGap must be a function');
        }
        this.#active = false;
        this.#timerPending = false;

        this.#generation = 0;

        this.#deadline = null;
        this.#lastPulseAt = null;
        this.#lastNow = null;
        this.#dispatchingWake = false;

        this.#arm = (token) => {
            if (!this.#active || token !== this.#generation || this.#timerPending) {
                return;
            }
            const TIMESTAMP = this.#readNow();
            const DELAY = Math.max(0, this.#deadline - TIMESTAMP);
            this.#timerPending = true;
            this.#timerHandle = setTimer(() => this.#dispatchRegular(token), DELAY);
        };

        return {
            start: this.#start,
            stop: this.#stop,
            wake: this.#wake,
            rebase: this.#rebase,
            get running() {
                return OWNER.#active;
            },
            get deadlineMs() {
                return OWNER.#deadline;
            },
        };
    }
    #readNow() {
        const VALUE = (0, this.#now)();
        if (!Number.isFinite(VALUE)) {
            throw new RangeError('now() must return a finite timestamp');
        }
        if (this.#lastNow !== null && VALUE < this.#lastNow) {
            throw new RangeError('now() must be monotonic');
        }
        this.#lastNow = VALUE;
        return VALUE;
    }
    #readInterval() {
        const VALUE = (0, this.#getIntervalMs)();
        if (!Number.isFinite(VALUE) || VALUE <= 0) {
            throw new RangeError('getIntervalMs() must return a positive finite interval');
        }
        return VALUE;
    }
    #clearPendingTimer() {
        if (!this.#timerPending) {
            return;
        }
        this.#timerPending = false;
        (0, this.#clearTimer)(this.#timerHandle);
        this.#timerHandle = undefined;
    }
    #dispatchRegular(token) {
        if (!this.#active || token !== this.#generation) {
            return;
        }
        this.#timerPending = false;
        this.#timerHandle = undefined;
        const TIMESTAMP = this.#readNow();
        if (TIMESTAMP < this.#deadline) {
            this.#arm(token);
            return;
        }
        const INTERVAL = this.#intervalMs;
        const LATENESS = TIMESTAMP - this.#deadline;
        if (!Number.isFinite(LATENESS)) {
            throw new RangeError('clock gap is outside the supported range');
        }
        const DUE = Math.floor(LATENESS / INTERVAL) + 1;
        const ELAPSED_MS = this.#lastPulseAt === null ? INTERVAL : TIMESTAMP - this.#lastPulseAt;
        const MAX_GAP_MS = INTERVAL * this.#maxBacklogTicks;
        if (ELAPSED_MS > MAX_GAP_MS) {
            const DROPPED_TICKS = Math.max(0, DUE - 1);
            this.#deadline = TIMESTAMP + INTERVAL;
            if (!Number.isFinite(this.#deadline)) {
                throw new RangeError('next deadline is outside the supported range');
            }
            this.#lastPulseAt = TIMESTAMP;
            (0, this.#onGap)?.({
                elapsedMs: ELAPSED_MS,
                droppedTicks: DROPPED_TICKS,
                timestamp: TIMESTAMP,
                scheduledAtMs: TIMESTAMP,
            });
            if (!this.#active || token !== this.#generation) {
                return;
            }
            (0, this.#pulse)(TIMESTAMP, {
                due: 1,
                scheduledAtMs: TIMESTAMP,
            });
        } else {
            const SCHEDULED_AT_MS = this.#deadline;
            this.#deadline += DUE * INTERVAL;
            if (!Number.isFinite(this.#deadline)) {
                throw new RangeError('next deadline is outside the supported range');
            }
            this.#lastPulseAt = TIMESTAMP;
            (0, this.#pulse)(TIMESTAMP, {
                due: DUE,
                scheduledAtMs: SCHEDULED_AT_MS,
            });
        }
        if (this.#active && token === this.#generation) {
            this.#arm(token);
        }
    }
    #rebase = (timestampMs) => {
        const TIMESTAMP = timestampMs === undefined ? this.#readNow() : timestampMs;
        if (!Number.isFinite(TIMESTAMP)) {
            throw new RangeError('rebase timestamp must be finite');
        }
        if (this.#lastNow !== null && TIMESTAMP < this.#lastNow) {
            throw new RangeError('rebase timestamp must be monotonic');
        }
        this.#lastNow = TIMESTAMP;
        this.#intervalMs = this.#readInterval();
        this.#deadline = TIMESTAMP + this.#intervalMs;
        if (!Number.isFinite(this.#deadline)) {
            throw new RangeError('next deadline is outside the supported range');
        }
        this.#lastPulseAt = TIMESTAMP;
        this.#generation += 1;
        this.#clearPendingTimer();
        if (this.#active) {
            this.#arm(this.#generation);
        }
    };
    #stop = () => {
        this.#generation += 1;
        this.#active = false;
        this.#deadline = null;
        this.#lastPulseAt = null;
        this.#clearPendingTimer();
    };
    #start = () => {
        if (this.#active) {
            return;
        }
        const TIMESTAMP = this.#readNow();
        this.#intervalMs = this.#readInterval();
        this.#deadline = TIMESTAMP + this.#intervalMs;
        if (!Number.isFinite(this.#deadline)) {
            throw new RangeError('next deadline is outside the supported range');
        }
        this.#lastPulseAt = TIMESTAMP;
        this.#active = true;
        this.#generation += 1;
        this.#arm(this.#generation);
    };
    #wake = () => {
        if (!this.#active || this.#dispatchingWake) {
            return;
        }
        const TIMESTAMP = this.#readNow();
        this.#lastPulseAt = TIMESTAMP;
        this.#dispatchingWake = true;
        try {
            (0, this.#pulse)(TIMESTAMP, {
                due: 0,
                scheduledAtMs: null,
            });
        } finally {
            this.#dispatchingWake = false;
        }
    };
}

/** The loop owns elapsed time and backlog. This timer only wakes at its next deadline. */
function ownedDeadline(options, ...args) {
    return new LoopDeadline().open(options, ...args);
}
class LoopDeadline {
    #getDeadlineMs;
    #pulse;
    #now;
    #setTimer;
    #clearTimer;
    #active;
    #handle;
    #generation;
    #deadline;
    #last;
    #dispatching;
    open({ getDeadlineMs, pulse, now, setTimer, clearTimer }) {
        const OWNER = this;
        this.#getDeadlineMs = getDeadlineMs;
        this.#pulse = pulse;
        this.#now = now;
        this.#setTimer = setTimer;
        this.#clearTimer = clearTimer;

        for (const CALLBACK of [this.#getDeadlineMs, this.#pulse, this.#now, this.#setTimer, this.#clearTimer]) {
            if (typeof CALLBACK !== 'function') {
                throw new TypeError('deadline callback');
            }
        }
        this.#active = false;

        this.#generation = 0;
        this.#deadline = null;
        this.#last = -Infinity;
        this.#dispatching = false;

        return {
            start: this.#start,
            stop: this.#stop,
            rebase: this.#rebase,
            wake: this.#wake,
            get running() {
                return OWNER.#active;
            },
            get deadlineMs() {
                return OWNER.#deadline;
            },
        };
    }
    #readNow() {
        const T = (0, this.#now)();
        if (!Number.isFinite(T) || T < this.#last) {
            throw new RangeError('now must be finite and monotonic');
        }
        this.#last = T;
        return T;
    }
    #clear() {
        if (this.#handle !== undefined) {
            (0, this.#clearTimer)(this.#handle);
        }
        this.#handle = undefined;
    }
    #arm() {
        if (!this.#active) {
            return;
        }
        this.#clear();
        const T = this.#readNow(),
            NEXT = (0, this.#getDeadlineMs)();
        if (NEXT !== null && !Number.isFinite(NEXT)) {
            throw new RangeError('deadline must be finite or null');
        }
        this.#deadline = NEXT ?? T;
        const TOKEN = this.#generation;
        this.#handle = (0, this.#setTimer)(
            () => {
                if (!this.#active || TOKEN !== this.#generation) {
                    return;
                }
                this.#handle = undefined;
                const AT = this.#readNow();
                if (AT < this.#deadline) {
                    this.#arm();
                    return;
                }
                this.#dispatching = true;
                try {
                    (0, this.#pulse)(AT, {
                        due: 0,
                        scheduledAtMs: this.#deadline,
                    });
                } finally {
                    this.#dispatching = false;
                    if (this.#active && TOKEN === this.#generation) {
                        this.#arm();
                    }
                }
            },
            Math.max(1, this.#deadline - T),
        );
    }
    #start = () => {
        if (this.#active) {
            return;
        }
        this.#active = true;
        this.#generation++;
        this.#arm();
    };
    #stop = () => {
        this.#active = false;
        this.#generation++;
        this.#clear();
        this.#deadline = null;
    };
    #rebase = () => {
        this.#generation++;
        if (this.#active) {
            this.#arm();
        }
    };
    #wake = () => {
        if (!this.#active || this.#dispatching) {
            return;
        }
        this.#dispatching = true;
        try {
            (0, this.#pulse)(this.#readNow(), {
                due: 0,
                scheduledAtMs: null,
            });
        } finally {
            this.#dispatching = false;
            this.#arm();
        }
    };
}
