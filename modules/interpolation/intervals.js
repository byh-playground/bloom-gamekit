class Intervals {
    // Shared simulation-time intervals for both public presentation APIs.
    // A revision is one clock domain. No receipt-time retargeting inside that domain.
    static bufferInterval(
        track,
        old,
        {
            origin,
            timeMs,
            previousTimeMs,
            stepMs,
            delayMs,
            continuous,
            seeded,
            initialTimeMs,
            reset,
            resetAt,
            deferHistory,
        },
    ) {
        const START = continuous ? previousTimeMs : seeded ? (initialTimeMs ?? timeMs - stepMs) : timeMs;
        if (!Number.isFinite(START) || START > timeMs) {
            throw new RangeError('initialTimeMs must be finite and <= timeMs');
        }
        track.startedAt = track.at = origin + START;
        track.durationMs = timeMs - START;
        // Snaps are immediately visible even when catch-up leaves the display behind timeMs - delayMs.
        track.bornAt = continuous ? old.bornAt : reset ? resetAt : origin + START;
        track.removedAt = Infinity;
        track.buffered = true;
        if (!deferHistory) {
            Intervals.commitInterval(track, old, continuous, Math.ceil(delayMs / stepMs) + 2);
        }
        return START;
    }

    // History changes are committed only after all fields and paths in a delayed presentation packet validate.
    // The evicted interval is no longer in the readable window and can become that identity's next spare.
    static commitInterval(track, old, continuous, historyLimit) {
        // A buffered track is replaced, never mutated, so the retired track joins the ring as-is. Detaching its own
        // history keeps the chain flat without copying every field of every entity on every capture.
        const HISTORY = continuous ? (old.history ?? []) : [];
        let retired;
        if (continuous) {
            old.history = undefined;
            HISTORY.push(old);
            const REMOVE = Math.max(0, HISTORY.length - historyLimit);
            if (REMOVE) {
                retired = HISTORY[0];
                HISTORY.copyWithin(0, REMOVE);
                HISTORY.length -= REMOVE;
            }
        }
        track.history = HISTORY;
        return retired;
    }

    static intervalAt(track, at) {
        if (!track || at < track.bornAt || at >= track.removedAt) {
            return null;
        }
        if (at >= track.startedAt) {
            return track;
        }
        // The first interval still running at `at`, as the former find(); no callback per sample.
        const HISTORY = track.history;
        for (let i = 0; i < HISTORY.length; i++) {
            if (at <= HISTORY[i].startedAt + HISTORY[i].durationMs) {
                return HISTORY[i];
            }
        }
        return HISTORY[HISTORY.length - 1] ?? track;
    }

    static retainRemoved(next, previous, { origin, timeMs, nowMs, delayMs }) {
        if (!delayMs) {
            return;
        }
        for (const [ID, OLD] of previous) {
            if (!next.has(ID)) {
                const REMOVED_AT = Number.isFinite(OLD.removedAt) ? OLD.removedAt : origin + timeMs;
                if (nowMs - delayMs < REMOVED_AT) {
                    next.set(ID, {
                        ...OLD,
                        removedAt: REMOVED_AT,
                    });
                }
            }
        }
    }
}
const BUFFER_INTERVAL = Intervals.bufferInterval;
const COMMIT_INTERVAL = Intervals.commitInterval;
const INTERVAL_AT = Intervals.intervalAt;
const RETAIN_REMOVED = Intervals.retainRemoved;
export {
    BUFFER_INTERVAL as bufferInterval,
    COMMIT_INTERVAL as commitInterval,
    INTERVAL_AT as intervalAt,
    RETAIN_REMOVED as retainRemoved,
};
