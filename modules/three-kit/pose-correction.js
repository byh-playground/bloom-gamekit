function sameVector(a, b) {
    return a.x === b.x && a.y === b.y && a.z === b.z;
}

function sameOrientation(a, b) {
    return (
        (a.w === b.w && sameVector(a, b)) ||
        (a.w === -b.w && a.x === -b.x && a.y === -b.y && a.z === -b.z)
    );
}

/** Smooth a render-only correction against a moving Three.js pose. */
export function createPoseCorrection(three, { durationMs = 100, position = true } = {}) {
    if (typeof three?.Vector3 !== 'function' || typeof three.Quaternion !== 'function') {
        throw new TypeError('Pose correction requires a Three.js namespace');
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0 || typeof position !== 'boolean') {
        throw new RangeError('Invalid pose correction options');
    }
    // 각 변환이 처음 달라질 때만 임시 객체를 만들고 다음 보정에도 재사용한다.
    let shownPosition, basePosition, positionOffset;
    let shownScale, baseScale, scaleOffset;
    let shownRotation, baseRotation, rotationOffset, sampledRotation;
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
                shownPosition ??= new three.Vector3();
                basePosition ??= new three.Vector3();
                positionOffset ??= new three.Vector3();
                shownPosition.copy(shown.position);
                basePosition.copy(target.position);
                positionOffset.subVectors(shownPosition, basePosition);
            }
            if (scaling) {
                shownScale ??= new three.Vector3();
                baseScale ??= new three.Vector3();
                scaleOffset ??= new three.Vector3();
                shownScale.copy(shown.scale);
                baseScale.copy(target.scale);
                scaleOffset.subVectors(shownScale, baseScale);
            }
            if (rotating) {
                shownRotation ??= new three.Quaternion();
                baseRotation ??= new three.Quaternion();
                rotationOffset ??= new three.Quaternion();
                shownRotation.copy(shown.quaternion);
                baseRotation.copy(target.quaternion);
                rotationOffset.copy(baseRotation).invert().multiply(shownRotation).normalize();
                if (rotationOffset.w < 0) {
                    rotationOffset.set(
                        -rotationOffset.x,
                        -rotationOffset.y,
                        -rotationOffset.z,
                        -rotationOffset.w,
                    );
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
                if (PROGRESS === 0 && target.position.equals(basePosition)) {
                    target.position.copy(shownPosition);
                } else {
                    target.position.addScaledVector(positionOffset, REMAINING);
                }
            }
            if (rotating) {
                if (PROGRESS === 0 && target.quaternion.equals(baseRotation)) {
                    target.quaternion.copy(shownRotation);
                } else {
                    sampledRotation ??= new three.Quaternion();
                    sampledRotation.identity().slerp(rotationOffset, REMAINING);
                    target.quaternion.multiply(sampledRotation).normalize();
                }
            }
            if (scaling) {
                if (PROGRESS === 0 && target.scale.equals(baseScale)) {
                    target.scale.copy(shownScale);
                } else {
                    target.scale.addScaledVector(scaleOffset, REMAINING);
                }
            }
            return true;
        },
        reset,
    });
}
