/**
 * Client-local estimate of a remote room's exclusive next tick. Authentication and
 * probe correlation belong to the transport adapter; observe() takes completed
 * probes whose send and receive times come from the same local monotonic clock.
 */
export function createAuthorityTickClock({
    tickRate,
    reservationWindowTicks,
    maxSampleAgeMs = 500,
    maxRttMs = 400,
    minLeadTicks = 1,
    epoch = 0,
} = {}) {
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
    const STEP_MS = 1000 / tickRate;
    let generation = epoch;
    let probe = null;
    let jitterMs = 0;

    function hasFreshProbe(nowMs) {
        return (
            probe !== null &&
            Number.isFinite(nowMs) &&
            nowMs >= probe.receivedAtMs &&
            nowMs - probe.receivedAtMs <= maxSampleAgeMs
        );
    }

    return Object.freeze({
        /** Call only after the authority connector authenticates a new epoch. */
        reset(newEpoch) {
            if (!Number.isSafeInteger(newEpoch) || newEpoch <= generation) {
                return false;
            }
            generation = newEpoch;
            probe = null;
            jitterMs = 0;
            return true;
        },
        observe({ epoch: seenEpoch, tick, sentAtMs, receivedAtMs } = {}) {
            if (
                seenEpoch !== generation ||
                !Number.isSafeInteger(tick) ||
                tick < 0 ||
                !Number.isFinite(sentAtMs) ||
                sentAtMs < 0 ||
                !Number.isFinite(receivedAtMs) ||
                receivedAtMs < sentAtMs ||
                receivedAtMs - sentAtMs > maxRttMs ||
                (probe &&
                    (sentAtMs <= probe.sentAtMs ||
                        receivedAtMs < probe.receivedAtMs ||
                        tick < probe.tick))
            ) {
                return false;
            }
            const RTT_MS = receivedAtMs - sentAtMs;
            if (probe) {
                jitterMs += (Math.abs(RTT_MS - probe.rttMs) - jitterMs) / 4;
            }
            probe = { tick, sentAtMs, receivedAtMs, rttMs: RTT_MS };
            return true;
        },
        /** Advisory host clock. Never advances simulation or certifies an input/tick. */
        readEstimate(nowMs) {
            if (!hasFreshProbe(nowMs)) {
                return null;
            }
            return {
                epoch: generation,
                sampledNextTick: probe.tick,
                estimatedNextTick:
                    probe.tick + (nowMs - probe.sentAtMs - probe.rttMs / 2) / STEP_MS,
                ageMs: nowMs - probe.receivedAtMs,
                rttMs: probe.rttMs,
                jitterMs,
            };
        },
        /**
         * Inclusive caller limits. Estimate a room tick at input arrival from
         * midpoint + estimated uplink + RTT variation; one native tick of
         * default lead covers unknown phase. Never exceed the newest observed
         * host admission window. No fresh/safe target returns null, not a catch-up.
         * It is a scheduling hint, never proof of remote admission; the host
         * still applies its normal late/too-far checks.
         */
        resolveTick({ lowerTick, upperTick } = {}, nowMs) {
            if (
                !hasFreshProbe(nowMs) ||
                !Number.isSafeInteger(lowerTick) ||
                lowerTick < 0 ||
                !Number.isSafeInteger(upperTick) ||
                lowerTick > upperTick
            ) {
                return null;
            }
            const ARRIVAL_TICKS = Math.floor((nowMs - probe.sentAtMs + jitterMs) / STEP_MS);
            const TARGET = Math.max(lowerTick, probe.tick + ARRIVAL_TICKS + minLeadTicks);
            const MAX = Math.min(upperTick, probe.tick + reservationWindowTicks - 1);
            return Number.isSafeInteger(TARGET) && TARGET <= MAX ? TARGET : null;
        },
    });
}
