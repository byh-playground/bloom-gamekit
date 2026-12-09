import { HeadroomFeedback } from '../_playout/headroom-feedback.js';

// Estimates variation, not RTT or wall-clock offset between peers. The clock
// never asks authority to wait and never displays a tick it has not captured.
const SAMPLE_COUNT = 128;
const RECOVERY_MS = 12000;
const WINDOW_MS = 6000;
const UPDATE_MS = 500;
const RATE_DELTA = 0.05;
const BURST_RATE_DELTA = 0.1;

export class AdaptivePacing {
    constructor(stepMs, baseMs, maxMs) {
        this.stepMs = stepMs;
        this.baseMs = baseMs;
        this.maxMs = maxMs;
        this.observed = new Float64Array(SAMPLE_COUNT);
        this.offsets = new Float64Array(SAMPLE_COUNT);
        this.scratch = new Float64Array(SAMPLE_COUNT);
        this.feedback = new HeadroomFeedback(stepMs, baseMs, maxMs, {
            incrementMs: stepMs / 2,
            maxIncreaseMs: stepMs * 1.5,
            maxAdjustableWaitMs: maxMs,
        });
        this.reset();
    }

    reset() {
        this.size = 0;
        this.next = 0;
        this.lastAt = -Infinity;
        this.lastTime = -Infinity;
        this.lastUnstable = -Infinity;
        this.nextUpdate = 0;
        this.baseline = null;
        this.targetMs = this.baseMs;
        this.jitterTargetMs = this.baseMs;
        this.feedback.reset();
        this.rate = 1;
    }

    observe(timeMs, atMs, displayAtMs, displayedMs) {
        if (timeMs <= this.lastTime || atMs < this.lastAt) {
            return;
        }
        // Several ticks consumed during the same frame provide a single
        // receipt observation. Keep the newest tick in that group.
        if (atMs === this.lastAt) {
            this.offsets[(this.next + SAMPLE_COUNT - 1) % SAMPLE_COUNT] = atMs - timeMs;
        } else {
            if (atMs - this.lastAt - (timeMs - this.lastTime) > this.stepMs / 2) {
                this.lastUnstable = atMs;
            }
            this.observed[this.next] = atMs;
            this.offsets[this.next] = atMs - timeMs;
            this.next = (this.next + 1) % SAMPLE_COUNT;
            this.size = Math.min(SAMPLE_COUNT, this.size + 1);
        }
        this.lastAt = atMs;
        this.lastTime = timeMs;
        if (atMs >= this.nextUpdate) {
            this.nextUpdate = atMs + UPDATE_MS;
            let size = 0;
            for (let i = 0; i < this.size; i++) {
                if (atMs - this.observed[i] <= WINDOW_MS) {
                    this.scratch[size++] = this.offsets[i];
                }
            }
            if (size >= 12) {
                const SAMPLES = this.scratch.subarray(0, size).sort();
                this.baseline = SAMPLES[Math.ceil(size * 0.2) - 1];
                const SPREAD = SAMPLES[Math.ceil(size * 0.95) - 1] - this.baseline;
                const JITTER = Math.max(0, SPREAD - this.stepMs / 4);
                this.jitterTargetMs = Math.min(this.maxMs, this.baseMs + JITTER);
                if (JITTER > 0) {
                    this.lastUnstable = atMs;
                }
            }
        }
        this.targetMs = Math.max(this.jitterTargetMs, this.feedback.floorMs);
        if (this.baseline === null || !Number.isFinite(displayedMs)) {
            return;
        }
        const DELAY = displayAtMs - this.baseline - displayedMs;
        const DEAD_BAND = Math.min(16, this.stepMs / 5);
        const SHORTFALL = this.targetMs - DELAY - DEAD_BAND;
        const EXCESS = DELAY - this.targetMs - DEAD_BAND;
        this.rate = 1;
        const HEADROOM = timeMs - displayedMs;
        if (
            HEADROOM > Math.max(this.targetMs + this.stepMs, this.maxMs + this.stepMs / 4) &&
            this.feedback.canDrainBurst(displayAtMs)
        ) {
            // Refill bursts can create excess even though the target never increased.
            // Only accelerate while confirmed states cover more than the current target.
            this.rate += Math.min(BURST_RATE_DELTA, (HEADROOM - this.targetMs) / 1000);
        } else if (this.targetMs > this.baseMs && SHORTFALL > 0) {
            this.rate -= Math.min(RATE_DELTA, SHORTFALL / 1000);
        } else if (atMs - this.lastUnstable >= RECOVERY_MS && EXCESS > 0) {
            this.rate += Math.min(RATE_DELTA, EXCESS / 1000);
        }
    }
}
