function sameVector(a, b) {
    return a.x === b.x && a.y === b.y && a.z === b.z;
}

function sameOrientation(a, b) {
    return (a.w === b.w && sameVector(a, b)) || (a.w === -b.w && a.x === -b.x && a.y === -b.y && a.z === -b.z);
}

/** Smooth a render-only correction against a moving Three.js pose. */
export function createPoseCorrection(three, { durationMs = 100, position = true } = {}) {
    if (typeof three?.Vector3 !== 'function' || typeof three.Quaternion !== 'function') {
        throw new TypeError('Pose correction requires a Three.js namespace');
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0 || typeof position !== 'boolean') {
        throw new RangeError('Invalid pose correction options');
    }
    const SHOWN_POSITION = position ? new three.Vector3() : null;
    const BASE_POSITION = position ? new three.Vector3() : null;
    const POSITION_OFFSET = position ? new three.Vector3() : null;
    const SHOWN_SCALE = new three.Vector3();
    const BASE_SCALE = new three.Vector3();
    const SCALE_OFFSET = new three.Vector3();
    const SHOWN_ROTATION = new three.Quaternion();
    const BASE_ROTATION = new three.Quaternion();
    const ROTATION_OFFSET = new three.Quaternion();
    const SAMPLED_ROTATION = new three.Quaternion();
    let startedAt = 0;
    let lastTime = -Infinity;
    let translating = false;
    let rotating = false;
    let scaling = false;

    function clock(nowMs) {
        if (!Number.isFinite(nowMs)) {
            throw new TypeError('Pose correction requires a finite frame time');
        }
        lastTime = Math.max(lastTime, nowMs);
        return lastTime;
    }

    function reset() {
        translating = rotating = scaling = false;
    }

    return Object.freeze({
        correct(shown, target, nowMs) {
            startedAt = clock(nowMs);
            translating = position && !sameVector(shown.position, target.position);
            scaling = !sameVector(shown.scale, target.scale);
            rotating = !sameOrientation(shown.quaternion, target.quaternion);
            if (translating) {
                SHOWN_POSITION.copy(shown.position);
                BASE_POSITION.copy(target.position);
                POSITION_OFFSET.subVectors(SHOWN_POSITION, BASE_POSITION);
            }
            if (scaling) {
                SHOWN_SCALE.copy(shown.scale);
                BASE_SCALE.copy(target.scale);
                SCALE_OFFSET.subVectors(SHOWN_SCALE, BASE_SCALE);
            }
            if (rotating) {
                SHOWN_ROTATION.copy(shown.quaternion);
                BASE_ROTATION.copy(target.quaternion);
                ROTATION_OFFSET.copy(BASE_ROTATION).invert().multiply(SHOWN_ROTATION).normalize();
                if (ROTATION_OFFSET.w < 0) {
                    ROTATION_OFFSET.set(-ROTATION_OFFSET.x, -ROTATION_OFFSET.y, -ROTATION_OFFSET.z, -ROTATION_OFFSET.w);
                }
            }
            return translating || rotating || scaling;
        },
        apply(target, nowMs) {
            const PROGRESS = (clock(nowMs) - startedAt) / durationMs;
            if (!translating && !rotating && !scaling) {
                return false;
            }
            if (PROGRESS >= 1) {
                reset();
                return false;
            }
            const REMAINING = 1 - PROGRESS;
            if (translating) {
                if (PROGRESS === 0 && target.position.equals(BASE_POSITION)) {
                    target.position.copy(SHOWN_POSITION);
                } else {
                    target.position.addScaledVector(POSITION_OFFSET, REMAINING);
                }
            }
            if (rotating) {
                if (PROGRESS === 0 && target.quaternion.equals(BASE_ROTATION)) {
                    target.quaternion.copy(SHOWN_ROTATION);
                } else {
                    SAMPLED_ROTATION.identity().slerp(ROTATION_OFFSET, REMAINING);
                    target.quaternion.multiply(SAMPLED_ROTATION).normalize();
                }
            }
            if (scaling) {
                if (PROGRESS === 0 && target.scale.equals(BASE_SCALE)) {
                    target.scale.copy(SHOWN_SCALE);
                } else {
                    target.scale.addScaledVector(SCALE_OFFSET, REMAINING);
                }
            }
            return true;
        },
        reset,
    });
}
