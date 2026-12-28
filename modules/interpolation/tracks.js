class Tracks {
    static wrap(angle) {
        const VALUE = angle % TAU;
        const POSITIVE = VALUE < 0 ? VALUE + TAU : VALUE;
        return POSITIVE >= TAU || POSITIVE === 0 ? 0 : POSITIVE;
    }

    static evaluate(kind, from, to, alpha) {
        if (kind === 'discrete') {
            return to;
        }
        if (alpha === 1) {
            return kind === 'angle' ? Tracks.wrap(to) : to;
        }
        if (alpha === 0) {
            return kind === 'angle' ? Tracks.wrap(from) : from;
        }
        if (kind === 'angle') {
            const START = Tracks.wrap(from);
            let delta = Tracks.wrap(to) - START;
            if (Math.abs(Math.abs(delta) - Math.PI) <= Number.EPSILON * TAU) {
                delta = -Math.PI;
            } else if (delta > Math.PI) {
                delta -= TAU;
            } else if (delta < -Math.PI) {
                delta += TAU;
            }
            return Tracks.wrap(START + delta * alpha);
        }
        // Avoid overflowing (to - from) for finite, opposite-sign extremes.
        return Math.sign(from) === Math.sign(to) ? from + (to - from) * alpha : from * (1 - alpha) + to * alpha;
    }

    static fraction(track, now, stepMs) {
        return Math.min(1, Math.max(0, (now - track.startedAt) / stepMs));
    }

    static retarget(fields, old, target, generation, now, stepMs, snap, initial, resetFields) {
        const CONTINUED = old && old.generation === generation;
        // initial is already a private validated scalar copy; never retain input values.
        const FROM = !CONTINUED && !snap && initial ? initial : target.slice();
        if (CONTINUED && !snap) {
            const ALPHA = Tracks.fraction(old, now, stepMs);
            for (let i = 0; i < fields.length; i++) {
                FROM[i] = Tracks.evaluate(fields[i][1], old.from[i], old.target[i], ALPHA);
            }
        }
        if (resetFields) {
            for (const INDEX of resetFields) {
                FROM[INDEX] = target[INDEX];
            }
        }
        return {
            generation,
            from: FROM,
            target,
            startedAt: now,
        };
    }
}
const EVALUATE = Tracks.evaluate;
const FRACTION = Tracks.fraction;
const RETARGET = Tracks.retarget;
export { EVALUATE as evaluate, FRACTION as fraction, RETARGET as retarget };
const TAU = Math.PI * 2;
