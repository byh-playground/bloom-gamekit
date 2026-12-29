import * as libm from '../deterministic/libm.generated.js';
import { MotionFormat } from './motion-format.js';

// One row = yaw, lean, effector XYZ, support XYZ, support height and root rise.
// Positions are millimetres, angles are unwrapped milliradians.
const CHANNELS = 10;
const SCALE = 1000;

/** Root-relative trajectory sampled on either side of a clip-specific contact phase. */
export class MotionTrack {
    #rows;
    #middle;
    #turn;

    /** Store an independent copy of an odd number of fixed-point samples. */
    constructor(rows) {
        if (!Array.isArray(rows) || rows.length < 3 || rows.length % 2 !== 1) {
            throw new RangeError('A motion track needs an odd number of samples and a central event');
        }
        this.#rows = Array.from(rows, (row) => {
            if (!Array.isArray(row) || row.length !== CHANNELS || !Array.from(row).every(Number.isSafeInteger)) {
                throw new TypeError('Expected ten integer motion channels');
            }
            return row.slice();
        });
        this.#middle = (rows.length - 1) / 2;
        this.#turn = Math.sign(this.#rows.at(-1)[0]) * 2 * Math.PI;
    }

    /**
     * Offline Y-up, +X-forward clip conversion. Each frame stores 7 numbers
     * per body (metres, then XYZW). The optional zero-based anchorFrame defaults
     * to the first highest effector frame. Half-steps count intervals, filterRadius counts frames.
     */
    static bake({ frames, three, root, torso, effector, support, halfSteps, filterRadius, anchorFrame }) {
        if (
            !Array.isArray(frames) ||
            frames.length < 3 ||
            !Number.isSafeInteger(halfSteps) ||
            halfSteps < 1 ||
            !Number.isSafeInteger(filterRadius) ||
            filterRadius < 0
        ) {
            throw new RangeError('Invalid motion track sampling parameters');
        }
        const COUNT = frames[0]?.length / 7;
        if (
            !Number.isInteger(COUNT) ||
            [root, torso, effector, support].some((i) => !Number.isInteger(i) || i < 0 || i >= COUNT)
        ) {
            throw new RangeError('Invalid motion track body index');
        }
        for (const FRAME of frames) {
            MotionFormat.checkPose(FRAME, COUNT);
        }
        if (
            anchorFrame !== undefined &&
            (!Number.isInteger(anchorFrame) || anchorFrame < 0 || anchorFrame >= frames.length)
        ) {
            throw new RangeError('Invalid anchorFrame in motion track');
        }
        const ANCHOR =
            anchorFrame ??
            frames.reduce((best, f, i) => (f[effector * 7 + 1] > frames[best][effector * 7 + 1] ? i : best), 0);
        const STRIKE = MotionTrack.#offset(three, frames[ANCHOR], effector, root);
        const HEADING = libm.atan2(STRIKE.z, STRIKE.x);
        const ALIGN = new three.Quaternion(0, libm.sin(HEADING / 2), 0, libm.cos(HEADING / 2));
        const ROWS = [];
        let yaw = 0;
        for (const FRAME of frames) {
            const FORWARD = new three.Vector3(1, 0, 0).applyQuaternion(
                new three.Quaternion().fromArray(FRAME, root * 7 + 3),
            );
            const ANGLE = libm.atan2(-FORWARD.z, FORWARD.x);
            yaw += libm.atan2(libm.sin(ANGLE - yaw), libm.cos(ANGLE - yaw));
            const TORSO = MotionTrack.#offset(three, FRAME, torso, root).applyQuaternion(ALIGN);
            ROWS.push([
                yaw,
                libm.atan2(-TORSO.x, TORSO.y),
                ...MotionTrack.#offset(three, FRAME, effector, root).applyQuaternion(ALIGN).toArray(),
                ...MotionTrack.#offset(three, FRAME, support, root).applyQuaternion(ALIGN).toArray(),
                FRAME[support * 7 + 1],
                FRAME[root * 7 + 1] - frames[0][root * 7 + 1],
            ]);
        }
        return MotionTrack.#resample(ROWS, ANCHOR, halfSteps, filterRadius);
    }

    static #offset(three, frame, body, root) {
        return new three.Vector3().fromArray(frame, body * 7).sub(new three.Vector3().fromArray(frame, root * 7));
    }

    static #resample(rows, anchor, halfSteps, radius) {
        return Array.from({ length: 2 * halfSteps + 1 }, (_, i) => {
            const CENTER = Math.round(
                i <= halfSteps
                    ? (anchor * i) / halfSteps
                    : anchor + ((rows.length - 1 - anchor) * (i - halfSteps)) / halfSteps,
            );
            const BLOCK = rows.slice(Math.max(0, CENTER - radius), CENTER + radius + 1);
            return rows[0].map((_, j) =>
                Math.round((SCALE * BLOCK.reduce((sum, row) => sum + row[j], 0)) / BLOCK.length),
            );
        });
    }

    /** Map the game's event onto the central sample without wrapping angles. */
    sample(phase, contact) {
        if (
            !(phase >= 0 && phase <= 1 && contact > 0 && contact < 1) ||
            !Number.isFinite(phase) ||
            !Number.isFinite(contact)
        ) {
            throw new RangeError('Expected a phase in [0,1] and contact in (0,1)');
        }
        const PROGRESS = phase / contact;
        const POSITION =
            phase < contact
                ? this.#middle * PROGRESS
                : this.#middle + (this.#middle * (phase - contact)) / (1 - contact);
        const INDEX = Math.min(this.#rows.length - 2, Math.floor(POSITION));
        const A = this.#rows[INDEX],
            B = this.#rows[INDEX + 1],
            T = POSITION - INDEX;
        return {
            progress: PROGRESS,
            yaw: MotionTrack.#channel(A, B, T, 0),
            lean: MotionTrack.#channel(A, B, T, 1),
            x: MotionTrack.#channel(A, B, T, 2),
            y: MotionTrack.#channel(A, B, T, 3),
            z: MotionTrack.#channel(A, B, T, 4),
            supportX: MotionTrack.#channel(A, B, T, 5),
            supportY: MotionTrack.#channel(A, B, T, 6),
            supportZ: MotionTrack.#channel(A, B, T, 7),
            supportHeight: MotionTrack.#channel(A, B, T, 8),
            rise: MotionTrack.#channel(A, B, T, 9),
        };
    }

    static #channel(a, b, t, i) {
        return ((1 - t) * a[i] + t * b[i]) * (1 / SCALE);
    }

    /** Fade to a base yaw one full turn away only after the game-selected turn phase. */
    blendYaw(phase, baseYaw, sampleYaw, weight, turnAt = 1) {
        if (
            !(phase >= 0 && phase <= 1 && weight >= 0 && weight <= 1 && turnAt >= 0 && turnAt <= 1) ||
            !Number.isFinite(phase) ||
            !Number.isFinite(weight) ||
            !Number.isFinite(turnAt) ||
            !Number.isFinite(baseYaw) ||
            !Number.isFinite(sampleYaw)
        ) {
            throw new RangeError('Invalid motion yaw blend');
        }
        const END = phase > turnAt ? this.#turn : 0;
        return (1 - weight) * (baseYaw + END) + weight * sampleYaw;
    }

    /** Smooth ease-in/hold/ease-out on any normalized phase clock. */
    static weight(phase, enter, full, release, exit) {
        if (
            !(enter < full && full <= release && release < exit) ||
            !Number.isFinite(phase) ||
            !Number.isFinite(enter) ||
            !Number.isFinite(full) ||
            !Number.isFinite(release) ||
            !Number.isFinite(exit)
        ) {
            throw new RangeError('Invalid motion blend window');
        }
        const A = Math.max(0, Math.min(1, (phase - enter) / (full - enter)));
        const B = Math.max(0, Math.min(1, (phase - release) / (exit - release)));
        return A * A * (3 - 2 * A) * (1 - B * B * (3 - 2 * B));
    }

    /** Blend the captured effector offset into an existing IK target, scaling reach along +X. */
    static warpReach(target, sample, weight, reachScale, targetHeight, side) {
        if (
            !Number.isFinite(weight) ||
            weight < 0 ||
            weight > 1 ||
            !Number.isFinite(reachScale) ||
            !Number.isFinite(targetHeight) ||
            (side !== -1 && side !== 1) ||
            !Number.isFinite(sample.x) ||
            !Number.isFinite(sample.z) ||
            !Number.isFinite(target.x) ||
            !Number.isFinite(target.y) ||
            !Number.isFinite(target.z)
        ) {
            throw new RangeError('Invalid motion reach blend');
        }
        target.x = (1 - weight) * target.x + weight * (sample.x * reachScale);
        target.y = (1 - weight) * target.y + weight * targetHeight;
        target.z = (1 - weight) * target.z + weight * (side * sample.z);
    }
}
