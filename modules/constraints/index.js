import * as libm from '../deterministic/libm.generated.js';

class Constraints {
    /** 고정점부터 순차적으로 최대 길이를 투영한다. 각 마디 투영 직후 추가 경계 처리가 가능하다. */
    static projectChain(anchor, links, maxLength, iterations, constrainPoint) {
        for (let pass = 0; pass < iterations; pass++) {
            for (let j = 0; j < links.length; j++) {
                const P = links[j];
                const Q = j ? links[j - 1] : anchor;
                const DX = P.x - Q.x;
                const DZ = P.z - Q.z;
                const R = libm.hypot(DX, DZ);
                if (R > maxLength) {
                    const F = (1 - maxLength / R) / (j ? 2 : 1);
                    P.x -= DX * F;
                    P.z -= DZ * F;
                    if (j) {
                        Q.x += DX * F;
                        Q.z += DZ * F;
                    }
                }
                constrainPoint?.(P);
            }
        }
    }

    /** 투영 뒤 변위에서 속도를 복원한다. 축별 제한 후 감쇠를 적용한다. */
    static recoverVelocity(body, previous, dtMs, maxComponent = Infinity, retention = 1) {
        if (dtMs <= 0) {
            return;
        }
        const DT = dtMs / 1000;
        body.vx = Math.max(-maxComponent, Math.min(maxComponent, (body.x - previous.x) / DT)) * retention;
        body.vz = Math.max(-maxComponent, Math.min(maxComponent, (body.z - previous.z) / DT)) * retention;
    }

    /** 줄을 최소 길이까지 감고 실제로 감은 길이를 반환한다. */
    static reel(cable, minRadius, rate, dtMs) {
        const WOUND = Math.max(0, Math.min(rate * (dtMs / 1000), cable.radius - minRadius));
        cable.radius -= WOUND;
        return WOUND;
    }

    /**
     * 줄 길이를 초과할 때만 원 위로 투영한다. 기본 응답은 단위 질량의 각운동량 보존이다.
     * drive는 부호 있는 접선 속도를 받아 보정한다. 느슨하면 null, 팽팽하면 최종 접선 속도를 반환한다.
     */
    static projectCable(body, anchor, radius, maxSpeed = Infinity, drive) {
        if (!(radius > 0)) {
            throw new RangeError('radius must be positive');
        }
        const X = body.x - anchor.x;
        const Z = body.z - anchor.z;
        const R = libm.hypot(X, Z);
        if (R <= radius) {
            return null;
        }
        const NX = X / R;
        const NZ = Z / R;
        const TANGENT = (X * body.vz - Z * body.vx) / radius;
        const SPEED = Math.max(-maxSpeed, Math.min(maxSpeed, drive ? drive(TANGENT) : TANGENT));
        body.x = anchor.x + NX * radius;
        body.z = anchor.z + NZ * radius;
        body.vx = -NZ * SPEED;
        body.vz = NX * SPEED;
        return SPEED;
    }
}
const PROJECT_CHAIN = Constraints.projectChain;
const RECOVER_VELOCITY = Constraints.recoverVelocity;
const REEL = Constraints.reel;
const PROJECT_CABLE = Constraints.projectCable;
export {
    PROJECT_CHAIN as projectChain,
    RECOVER_VELOCITY as recoverVelocity,
    REEL as reel,
    PROJECT_CABLE as projectCable,
};
export { solveDistanceXZ } from './distance.js';
