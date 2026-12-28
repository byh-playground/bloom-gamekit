import * as libm from '../deterministic/libm.generated.js';

class ProceduralMotion {
    static withinReach(root, foot, reach) {
        return libm.hypot(root.x - foot.x, root.z - foot.z, root.y) < reach;
    }

    static planStep(root, target, reach) {
        const DX = target.x - root.x;
        const DZ = target.z - root.z;
        const LIMIT = Math.sqrt(Math.max(0, reach * reach - root.y * root.y));
        const DISTANCE = libm.hypot(DX, DZ);
        if (DISTANCE > LIMIT) {
            const RATIO = LIMIT / DISTANCE;
            return { x: root.x + DX * RATIO, y: 0, z: root.z + DZ * RATIO };
        }
        return { x: target.x, y: 0, z: target.z };
    }

    static advanceSwing(foot, progress, lift) {
        const S = foot.swing;
        S.t = Math.min(1, S.t + progress);
        const U = S.t * S.t * (3 - 2 * S.t);
        foot.p = {
            x: S.from.x + (S.to.x - S.from.x) * U,
            y: lift * 16 * U * U * (1 - U) * (1 - U),
            z: S.from.z + (S.to.z - S.from.z) * U,
        };
        if (S.t === 1) {
            foot.swing = null;
        }
    }
}

/**
 * 수평 지면 위의 교대 보행. feet의 p와 swing만 갱신한다.
 * root, home은 현재 자세에서의 다리 시작점과 기본 접지점이다.
 * step에 전달하는 target은 예상 자세에서의 착지 후보를 돌려준다.
 */
export function createGait(feet, options1, ...args) {
    return new Gait().open(feet, options1, ...args);
}
class Gait {
    #feet;
    #periodMs;
    #lift;
    #threshold;
    #maxReach;
    #stepReach;
    #root;
    #home;
    #state;
    #teams;
    open(feet, { periodMs, lift, threshold, maxReach, stepReach = maxReach, root, home, state = { next: 0 } }) {
        this.#feet = feet;
        this.#periodMs = periodMs;
        this.#lift = lift;
        this.#threshold = threshold;
        this.#maxReach = maxReach;
        this.#stepReach = stepReach;
        this.#root = root;
        this.#home = home;
        this.#state = state;

        if (!(
            Number.isFinite(this.#periodMs) &&
            this.#periodMs > 0 &&
            Number.isFinite(this.#maxReach) &&
            this.#maxReach >= this.#stepReach &&
            this.#stepReach > 0 &&
            Number.isFinite(this.#lift) &&
            this.#lift >= 0 &&
            Number.isFinite(this.#threshold) &&
            this.#threshold >= 0 &&
            this.#feet.length > 0
        )) {
            throw new RangeError('발 목록과 보행 설정을 확인하세요.');
        }
        this.#teams = [...new Set(this.#feet.map((f) => f.team))];
        if (!Number.isInteger(this.#state.next) || this.#state.next < 0 || this.#state.next >= this.#teams.length) {
            throw new RangeError('보행 조 순서가 범위를 벗어났습니다.');
        }

        // 몸통 이동 전, 현재 발과 이미 정해진 착지점을 모두 지킬 수 있는지 검사한다.

        return { canMove: this.#canMove, swinging: this.#swinging, step: this.#step };
    }
    #swinging = () => {
        return this.#feet.some((f) => f.swing);
    };
    #canMove = (proposedRoot) => {
        return this.#feet.every((f) => {
            const P = proposedRoot(f);
            return (
                ProceduralMotion.withinReach(P, f.p, this.#maxReach) &&
                (!f.swing || ProceduralMotion.withinReach(P, f.swing.to, this.#maxReach))
            );
        });
    };
    #needsStep(f) {
        const HOME = (0, this.#home)(f);
        return libm.hypot(HOME.x - f.p.x, HOME.z - f.p.z) > this.#threshold;
    }
    #step = (dtMs, target = this.#home) => {
        if (!Number.isFinite(dtMs) || dtMs < 0) {
            throw new RangeError('경과 시간은 0 이상의 밀리초여야 합니다.');
        }
        // 초 단위로 적분하던 호출부와 같은 경계 틱에 착지하도록 나눗셈 순서를 유지한다.
        const PROGRESS = dtMs / 1000 / (this.#periodMs / 1000);
        for (const F of this.#feet) {
            if (F.swing) {
                ProceduralMotion.advanceSwing(F, PROGRESS, this.#lift);
            }
        }
        if (target === null || this.#swinging()) {
            return;
        }
        for (let index = 0; index < this.#teams.length; index++) {
            const TEAM = this.#teams[this.#state.next];
            this.#state.next = (this.#state.next + 1) % this.#teams.length;
            if (!this.#feet.some((f) => f.team === TEAM && this.#needsStep(f))) {
                continue;
            }
            for (const F of this.#feet) {
                if (F.team === TEAM) {
                    const TO = ProceduralMotion.planStep((0, this.#root)(F), target(F), this.#stepReach);
                    F.swing = { t: 0, from: F.p, to: TO };
                }
            }
            return;
        }
    };
}
