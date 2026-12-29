// The same schema and feature order are bundled into both standalone entry points.
export const MOTION_VERSION = 'bloom-motion-controller-1';
export const PHASE_VERSION = 'bloom-phase-controller-1';
export class MotionFormat {
    static checkPrototypes(clips, actions, goals) {
        if (
            clips.length !== actions.length ||
            new Set(clips.map((c) => JSON.stringify(c.goal))).size !== clips.length
        ) {
            throw new RangeError('목표와 동작은 일대일이어야 합니다');
        }
        for (const CLIP of clips) {
            MotionFormat.checkVector(CLIP.goal, goals.length);
            if (!Number.isFinite(CLIP.durationMs) || CLIP.durationMs <= 0) {
                throw new RangeError('동작 길이 오류');
            }
        }
    }

    static checkVector(a, n) {
        if (!Array.isArray(a) || a.length !== n || !a.every(Number.isFinite)) {
            throw new TypeError('동작 벡터 길이 또는 수치 오류');
        }
        return a;
    }
    static checkNames(names) {
        if (
            !Array.isArray(names) ||
            !names.length ||
            new Set(names).size !== names.length ||
            names.some((x) => typeof x !== 'string' || !x.trim())
        ) {
            throw new TypeError('중복 또는 빈 이름');
        }
    }
    static checkPose(pose, size) {
        MotionFormat.checkVector(pose, size * 7);
        for (let i = 3; i < pose.length; i += 7) {
            if (Math.abs(Math.hypot(...pose.slice(i, i + 4)) - 1) > 0.001) {
                throw new RangeError('회전은 단위 쿼터니언이어야 합니다');
            }
        }
    }
    static checkRig(rig) {
        MotionFormat.checkNames(rig.map((b) => b.name));
        if (rig.length > 72) {
            throw new RangeError('골격 크기 초과');
        }
        for (const [I, B] of rig.entries()) {
            if (!Number.isInteger(B.parent) || (I === 0 ? B.parent !== -1 : B.parent < 0 || B.parent >= I)) {
                throw new RangeError('부모가 자식보다 먼저 와야 합니다');
            }
            MotionFormat.checkVector(B.anchor, 3);
            MotionFormat.checkPose(B.rest, 1);
            if (
                ![B.length, B.radius, B.mass].every((x) => Number.isFinite(x) && x > 0) ||
                (B.friction !== undefined && (!Number.isFinite(B.friction) || B.friction < 0)) ||
                (B.groups !== undefined && (!Number.isInteger(B.groups) || B.groups < 0 || B.groups > 0xffffffff))
            ) {
                throw new RangeError('강체 규격 오류');
            }
        }
    }
    static features(actions, index, goal, phase) {
        return [...actions.map((_, i) => Number(i === index)), ...goal, phase, phase * phase];
    }
    static encodePose({ basis, center }, pose) {
        return basis.map((row) => row.reduce((sum, v, i) => sum + v * (pose[i] - center[i]), 0));
    }
}
