import * as libm from '../deterministic/libm.generated.js';
/**
 * 수평 지면 위의 교대 보행. feet의 p와 swing만 갱신한다.
 * root, home은 현재 자세에서의 다리 시작점과 기본 접지점이다.
 * step에 전달하는 target은 예상 자세에서의 착지 후보를 돌려준다.
 */
export function createGait(
    feet,
    { periodMs, lift, threshold, maxReach, stepReach = maxReach, root, home, state = { next: 0 } },
) {
    if (!(
        Number.isFinite(periodMs) &&
        periodMs > 0 &&
        Number.isFinite(maxReach) &&
        maxReach >= stepReach &&
        stepReach > 0 &&
        Number.isFinite(lift) &&
        lift >= 0 &&
        Number.isFinite(threshold) &&
        threshold >= 0 &&
        feet.length > 0
    )) {
        throw new RangeError('발 목록과 보행 설정을 확인하세요.');
    }
    const TEAMS = [...new Set(feet.map((f) => f.team))];
    if (!Number.isInteger(state.next) || state.next < 0 || state.next >= TEAMS.length) {
        throw new RangeError('보행 조 순서가 범위를 벗어났습니다.');
    }

    function swinging() {
        return feet.some((f) => f.swing);
    }

    // 몸통 이동 전, 현재 발과 이미 정해진 착지점을 모두 지킬 수 있는지 검사한다.
    function canMove(proposedRoot) {
        return feet.every((f) => {
            const P = proposedRoot(f);
            return withinReach(P, f.p, maxReach) && (!f.swing || withinReach(P, f.swing.to, maxReach));
        });
    }

    function needsStep(f) {
        const HOME = home(f);
        return libm.hypot(HOME.x - f.p.x, HOME.z - f.p.z) > threshold;
    }

    function step(dtMs, target = home) {
        if (!Number.isFinite(dtMs) || dtMs < 0) {
            throw new RangeError('경과 시간은 0 이상의 밀리초여야 합니다.');
        }
        // 초 단위로 적분하던 호출부와 같은 경계 틱에 착지하도록 나눗셈 순서를 유지한다.
        const PROGRESS = dtMs / 1000 / (periodMs / 1000);
        for (const F of feet) {
            if (F.swing) {
                advanceSwing(F, PROGRESS, lift);
            }
        }
        if (target === null || swinging()) {
            return;
        }
        for (let index = 0; index < TEAMS.length; index++) {
            const TEAM = TEAMS[state.next];
            state.next = (state.next + 1) % TEAMS.length;
            if (!feet.some((f) => f.team === TEAM && needsStep(f))) {
                continue;
            }
            for (const F of feet) {
                if (F.team === TEAM) {
                    const TO = planStep(root(F), target(F), stepReach);
                    F.swing = { t: 0, from: F.p, to: TO };
                }
            }
            return;
        }
    }

    return { canMove, swinging, step };
}

function withinReach(root, foot, reach) {
    return libm.hypot(root.x - foot.x, root.z - foot.z, root.y) < reach;
}

function planStep(root, target, reach) {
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

function advanceSwing(foot, progress, lift) {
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
