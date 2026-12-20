// Shared policy for a local clock that waits for confirmed state.
// One long absence is one episode, not one event per render frame.
const REPEAT_MS = 8000;
const STABLE_MS = 12000;
const REFILL_GRACE_MS = 1200;

export class HeadroomFeedback {
    constructor(
        stepMs,
        baseMs,
        maxMs,
        { incrementMs = stepMs, maxIncreaseMs = incrementMs, maxAdjustableWaitMs = Infinity } = {},
    ) {
        this.stepMs = stepMs;
        this.baseMs = baseMs;
        this.maxMs = maxMs;
        this.incrementMs = incrementMs;
        this.maxIncreaseMs = maxIncreaseMs;
        this.maxAdjustableWaitMs = maxAdjustableWaitMs;
        this.reset();
    }

    reset() {
        this.floorMs = this.baseMs;
        this.startedAt = null;
        this.lastFrameAt = null;
        this.previousEnd = null;
        this.lastEnd = null;
        this.lastRaisedAt = null;
        this.lastRepeatAt = null;
        this.nextDecayAt = Infinity;
        this.episodes = 0;
    }

    /** deadline and now are local monotonic times. null means no data wait on this frame. */
    observe(now, deadline) {
        if (!Number.isFinite(now) || (this.lastFrameAt !== null && now < this.lastFrameAt)) {
            return;
        }
        if (this.lastFrameAt !== null && now - this.lastFrameAt > Math.max(250, this.stepMs * 3)) {
            this.startedAt = null;
            this.previousEnd = null;
            this.lastFrameAt = now;
            return; // no frame evidence during suspension
        }
        const PREVIOUS_FRAME = this.lastFrameAt ?? now;
        this.lastFrameAt = now;
        if (Number.isFinite(deadline) && deadline < now) {
            this.startedAt ??= Math.max(PREVIOUS_FRAME, deadline);
            return;
        }
        if (this.startedAt !== null) {
            const DURATION = now - this.startedAt;
            this.startedAt = null;
            if (DURATION >= Math.max(25, this.stepMs / 4)) {
                this.episodes++;
                const REPEATED = this.previousEnd !== null && now - this.previousEnd <= REPEAT_MS;
                const CAN_RAISE =
                    this.lastRaisedAt === null || now - this.lastRaisedAt >= this.stepMs * 10;
                if (REPEATED) {
                    this.lastRepeatAt = now;
                }
                // An outage larger than the playable reserve is not a useful target.
                if (REPEATED && CAN_RAISE && DURATION <= this.maxAdjustableWaitMs) {
                    this.floorMs = Math.min(
                        this.maxMs,
                        this.floorMs +
                            Math.min(this.maxIncreaseMs, Math.max(this.incrementMs, DURATION / 2)),
                    );
                    this.lastRaisedAt = now;
                }
                this.previousEnd = now;
                this.lastEnd = now;
                this.nextDecayAt = now + STABLE_MS;
            }
        }
        if (now >= this.nextDecayAt) {
            this.floorMs = Math.max(this.baseMs, this.floorMs - this.incrementMs);
            this.nextDecayAt = this.floorMs > this.baseMs ? now + STABLE_MS : Infinity;
        }
    }

    canDrainBurst(now) {
        return (
            this.floorMs === this.baseMs &&
            (this.lastRepeatAt === null || now - this.lastRepeatAt > REPEAT_MS) &&
            this.startedAt === null &&
            this.lastEnd !== null &&
            now - this.lastEnd >= REFILL_GRACE_MS &&
            now - this.lastEnd <= REPEAT_MS
        );
    }
}
