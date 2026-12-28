class PoseCorrectionRules {
    static sameVector(a, b) {
        return a.x === b.x && a.y === b.y && a.z === b.z;
    }

    static sameOrientation(a, b) {
        return (
            (a.w === b.w && PoseCorrectionRules.sameVector(a, b)) ||
            (a.w === -b.w && a.x === -b.x && a.y === -b.y && a.z === -b.z)
        );
    }
}

/** Smooth a render-only correction against a moving Three.js pose. */
export function createPoseCorrection(three, ...args) {
    return new PoseCorrection().open(three, ...args);
}
class PoseCorrection {
    #three;
    #durationMs;
    #position;
    #shownPosition;
    #basePosition;
    #positionOffset;
    #shownScale;
    #baseScale;
    #scaleOffset;
    #shownRotation;
    #baseRotation;
    #rotationOffset;
    #sampledRotation;
    #startedAt;
    #lastTime;
    #translating;
    #rotating;
    #scaling;
    open(three, { durationMs = 100, position = true } = {}) {
        this.#three = three;
        this.#durationMs = durationMs;
        this.#position = position;

        if (typeof this.#three?.Vector3 !== 'function' || typeof this.#three.Quaternion !== 'function') {
            throw new TypeError('Pose correction requires a Three.js namespace');
        }
        if (!Number.isFinite(this.#durationMs) || this.#durationMs <= 0 || typeof this.#position !== 'boolean') {
            throw new RangeError('Invalid pose correction options');
        }
        // 각 변환이 처음 달라질 때만 임시 객체를 만들고 다음 보정에도 재사용한다.

        this.#startedAt = 0;
        this.#lastTime = -Infinity;
        this.#translating = false;
        this.#rotating = false;
        this.#scaling = false;

        return Object.freeze({
            correct: this.#correct,
            apply: this.#apply,
            reset: this.#reset,
        });
    }
    #clock(nowMs) {
        if (!Number.isFinite(nowMs)) {
            throw new TypeError('Pose correction requires a finite frame time');
        }
        this.#lastTime = Math.max(this.#lastTime, nowMs);
        return this.#lastTime;
    }
    #reset = () => {
        this.#translating = this.#rotating = this.#scaling = false;
    };
    #correct = (shown, target, nowMs) => {
        this.#startedAt = this.#clock(nowMs);
        this.#translating = this.#position && !PoseCorrectionRules.sameVector(shown.position, target.position);
        this.#scaling = !PoseCorrectionRules.sameVector(shown.scale, target.scale);
        this.#rotating = !PoseCorrectionRules.sameOrientation(shown.quaternion, target.quaternion);
        if (this.#translating) {
            this.#shownPosition ??= new this.#three.Vector3();
            this.#basePosition ??= new this.#three.Vector3();
            this.#positionOffset ??= new this.#three.Vector3();
            this.#shownPosition.copy(shown.position);
            this.#basePosition.copy(target.position);
            this.#positionOffset.subVectors(this.#shownPosition, this.#basePosition);
        }
        if (this.#scaling) {
            this.#shownScale ??= new this.#three.Vector3();
            this.#baseScale ??= new this.#three.Vector3();
            this.#scaleOffset ??= new this.#three.Vector3();
            this.#shownScale.copy(shown.scale);
            this.#baseScale.copy(target.scale);
            this.#scaleOffset.subVectors(this.#shownScale, this.#baseScale);
        }
        if (this.#rotating) {
            this.#shownRotation ??= new this.#three.Quaternion();
            this.#baseRotation ??= new this.#three.Quaternion();
            this.#rotationOffset ??= new this.#three.Quaternion();
            this.#shownRotation.copy(shown.quaternion);
            this.#baseRotation.copy(target.quaternion);
            this.#rotationOffset.copy(this.#baseRotation).invert().multiply(this.#shownRotation).normalize();
            if (this.#rotationOffset.w < 0) {
                this.#rotationOffset.set(
                    -this.#rotationOffset.x,
                    -this.#rotationOffset.y,
                    -this.#rotationOffset.z,
                    -this.#rotationOffset.w,
                );
            }
        }
        return this.#translating || this.#rotating || this.#scaling;
    };
    #apply = (target, nowMs) => {
        const PROGRESS = (this.#clock(nowMs) - this.#startedAt) / this.#durationMs;
        if (!this.#translating && !this.#rotating && !this.#scaling) {
            return false;
        }
        if (PROGRESS >= 1) {
            this.#reset();
            return false;
        }
        const REMAINING = 1 - PROGRESS;
        if (this.#translating) {
            if (PROGRESS === 0 && target.position.equals(this.#basePosition)) {
                target.position.copy(this.#shownPosition);
            } else {
                target.position.addScaledVector(this.#positionOffset, REMAINING);
            }
        }
        if (this.#rotating) {
            if (PROGRESS === 0 && target.quaternion.equals(this.#baseRotation)) {
                target.quaternion.copy(this.#shownRotation);
            } else {
                this.#sampledRotation ??= new this.#three.Quaternion();
                this.#sampledRotation.identity().slerp(this.#rotationOffset, REMAINING);
                target.quaternion.multiply(this.#sampledRotation).normalize();
            }
        }
        if (this.#scaling) {
            if (PROGRESS === 0 && target.scale.equals(this.#baseScale)) {
                target.scale.copy(this.#shownScale);
            } else {
                target.scale.addScaledVector(this.#scaleOffset, REMAINING);
            }
        }
        return true;
    };
}
