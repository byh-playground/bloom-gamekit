/**
 * Client-local estimate of a remote room's exclusive next tick. Authentication and
 * probe correlation belong to the transport adapter; observe() takes completed
 * probes whose send and receive times come from the same local monotonic clock.
 */
export function createAuthorityTickClock(options = {}) {
    return new AuthorityTickClock(options);
}

class AuthorityTickClock {
    #stepMs;
    #reservationWindowTicks;
    #maxSampleAgeMs;
    #maxRttMs;
    #minLeadTicks;
    #generation;
    #probe = null;
    #jitterMs = 0;

    constructor({
        tickRate,
        reservationWindowTicks,
        maxSampleAgeMs = 500,
        maxRttMs = 400,
        minLeadTicks = 1,
        epoch = 0,
    }) {
        const VALID =
            Number.isSafeInteger(tickRate) &&
            tickRate >= 1 &&
            tickRate <= 240 &&
            Number.isSafeInteger(reservationWindowTicks) &&
            reservationWindowTicks >= 1 &&
            reservationWindowTicks <= 32 &&
            Number.isFinite(maxSampleAgeMs) &&
            maxSampleAgeMs > 0 &&
            Number.isFinite(maxRttMs) &&
            maxRttMs > 0 &&
            Number.isSafeInteger(minLeadTicks) &&
            minLeadTicks >= 0 &&
            minLeadTicks < reservationWindowTicks &&
            Number.isSafeInteger(epoch) &&
            epoch >= 0;
        if (!VALID) {
            throw new RangeError('Invalid authority clock settings');
        }
        this.#stepMs = 1000 / tickRate;
        this.#reservationWindowTicks = reservationWindowTicks;
        this.#maxSampleAgeMs = maxSampleAgeMs;
        this.#maxRttMs = maxRttMs;
        this.#minLeadTicks = minLeadTicks;
        this.#generation = epoch;
        Object.freeze(this);
    }

    #hasFreshProbe(nowMs) {
        return (
            this.#probe !== null &&
            Number.isFinite(nowMs) &&
            nowMs >= this.#probe.receivedAtMs &&
            nowMs - this.#probe.receivedAtMs <= this.#maxSampleAgeMs
        );
    }

    // Standalone callbacks retain their clock even when passed to a transport.
    /** Call only after the authority connector authenticates a new epoch. */
    reset = (newEpoch) => {
        if (!Number.isSafeInteger(newEpoch) || newEpoch <= this.#generation) {
            return false;
        }
        this.#generation = newEpoch;
        this.#probe = null;
        this.#jitterMs = 0;
        return true;
    };
    observe = ({ epoch: seenEpoch, tick, sentAtMs, receivedAtMs } = {}) => {
        if (
            seenEpoch !== this.#generation ||
            !Number.isSafeInteger(tick) ||
            tick < 0 ||
            !Number.isFinite(sentAtMs) ||
            sentAtMs < 0 ||
            !Number.isFinite(receivedAtMs) ||
            receivedAtMs < sentAtMs ||
            receivedAtMs - sentAtMs > this.#maxRttMs ||
            (this.#probe &&
                (sentAtMs <= this.#probe.sentAtMs ||
                    receivedAtMs < this.#probe.receivedAtMs ||
                    tick < this.#probe.tick))
        ) {
            return false;
        }
        const RTT_MS = receivedAtMs - sentAtMs;
        if (this.#probe) {
            this.#jitterMs += (Math.abs(RTT_MS - this.#probe.rttMs) - this.#jitterMs) / 4;
        }
        this.#probe = { tick, sentAtMs, receivedAtMs, rttMs: RTT_MS };
        return true;
    };
    /** Advisory host clock. Never advances simulation or certifies an input/tick. */
    readEstimate = (nowMs) => {
        if (!this.#hasFreshProbe(nowMs)) {
            return null;
        }
        return {
            epoch: this.#generation,
            sampledNextTick: this.#probe.tick,
            estimatedNextTick: this.#probe.tick + (nowMs - this.#probe.sentAtMs - this.#probe.rttMs / 2) / this.#stepMs,
            ageMs: nowMs - this.#probe.receivedAtMs,
            rttMs: this.#probe.rttMs,
            jitterMs: this.#jitterMs,
        };
    };
    /**
     * Inclusive caller limits. Estimate a room tick at input arrival from
     * midpoint + estimated uplink + RTT variation; one native tick of
     * default lead covers unknown phase. Never exceed the newest observed
     * host admission window. No fresh/safe target returns null, not a catch-up.
     * It is a scheduling hint, never proof of remote admission; the host
     * still applies its normal late/too-far checks.
     */
    resolveTick = ({ lowerTick, upperTick } = {}, nowMs) => {
        if (
            !this.#hasFreshProbe(nowMs) ||
            !Number.isSafeInteger(lowerTick) ||
            lowerTick < 0 ||
            !Number.isSafeInteger(upperTick) ||
            lowerTick > upperTick
        ) {
            return null;
        }
        const ARRIVAL_TICKS = Math.floor((nowMs - this.#probe.sentAtMs + this.#jitterMs) / this.#stepMs);
        const TARGET = Math.max(lowerTick, this.#probe.tick + ARRIVAL_TICKS + this.#minLeadTicks);
        const MAX = Math.min(upperTick, this.#probe.tick + this.#reservationWindowTicks - 1);
        return Number.isSafeInteger(TARGET) && TARGET <= MAX ? TARGET : null;
    };
}
