import * as libm from '../deterministic/libm.generated.js';

class Kinematics {
    /**
     * 두 뼈의 길이를 유지하며 pole 방향으로 굽힌다. 좌표와 방향은 같은 3차원 공간을 쓴다.
     * 도달하지 못하면 end는 가장 가까운 도달점이다. 입력 벡터는 변경하지 않는다.
     */
    static solveTwoBone(root, target, pole, upper, lower = upper) {
        if (!(upper > 0 && lower > 0 && Number.isFinite(upper + lower))) {
            throw new RangeError('뼈 길이는 유한한 양수여야 합니다.');
        }
        const DX = target.x - root.x;
        const DY = target.y - root.y;
        const DZ = target.z - root.z;
        const SQUARED = DX * DX + DY * DY + DZ * DZ;
        const DISTANCE = Math.sqrt(SQUARED);
        const MIN = Math.abs(upper - lower);
        const MAX = upper + lower;
        // 목표가 원점과 겹치면 긴 뼈를 pole 방향으로 둔다.
        if (DISTANCE === 0) {
            const NORM = libm.hypot(pole.x, pole.y, pole.z);
            const X = NORM ? pole.x / NORM : 1;
            const Y = NORM ? pole.y / NORM : 0;
            const Z = NORM ? pole.z / NORM : 0;
            return {
                joint: Kinematics.offset(root, X, Y, Z, upper < lower ? -upper : upper),
                end: Kinematics.offset(root, X, Y, Z, MIN),
                reachable: MIN === 0,
            };
        }
        if (DISTANCE >= MAX || DISTANCE <= MIN) {
            const REACH = DISTANCE >= MAX ? MAX : MIN;
            const SIGN = DISTANCE <= MIN && lower > upper ? -1 : 1;
            return {
                joint: Kinematics.offset(root, DX, DY, DZ, (SIGN * upper) / DISTANCE),
                end: REACH === DISTANCE ? { ...target } : Kinematics.offset(root, DX, DY, DZ, REACH / DISTANCE),
                reachable: REACH === DISTANCE,
            };
        }
        // 두 구면의 교선인 원의 중심과 반지름. 등길이에서는 중점으로 직접 계산한다.
        const FRACTION = upper === lower ? 0.5 : (SQUARED + (upper - lower) * (upper + lower)) / (2 * SQUARED);
        const RADIUS = Math.sqrt(Math.max(0, upper * upper - SQUARED * FRACTION * FRACTION));
        const DOT = (DX * pole.x + DY * pole.y + DZ * pole.z) / SQUARED;
        let x = pole.x - DOT * DX;
        let y = pole.y - DOT * DY;
        let z = pole.z - DOT * DZ;
        let norm = libm.hypot(x, y, z);
        if (norm <= 1e-10 * libm.hypot(pole.x, pole.y, pole.z)) {
            // 평행하거나 영벡터인 경우 축과의 외적 중 충분히 긴 것을 택한다.
            if (Math.abs(DX) > Math.abs(DZ)) {
                x = -DY;
                y = DX;
                z = 0;
            } else {
                x = 0;
                y = -DZ;
                z = DY;
            }
            norm = libm.hypot(x, y, z);
        }
        const CENTER = Kinematics.offset(root, DX, DY, DZ, FRACTION);
        return { joint: Kinematics.offset(CENTER, x, y, z, RADIUS / norm), end: { ...target }, reachable: true };
    }

    static offset(origin, x, y, z, scale) {
        return { x: origin.x + x * scale, y: origin.y + y * scale, z: origin.z + z * scale };
    }
}
const SOLVE_TWO_BONE = Kinematics.solveTwoBone;
export { SOLVE_TWO_BONE as solveTwoBone };
