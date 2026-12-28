import * as libm from '../deterministic/libm.generated.js';

class MotionMath {
    /** 단위 질량의 감쇠 용수철. 오차는 목표값에서 현재값을 뺀 값이다. */
    static springVelocity(error, velocity, stiffness, damping, dtMs) {
        return velocity + (error * stiffness - velocity * damping) * (dtMs / 1000);
    }

    /** 두 축의 속도에만 복원력을 적용한다. 위치 적분은 drift에서 한다. */
    static attract(body, target, stiffness, damping, dtMs) {
        body.vx = MotionMath.springVelocity(target.x - body.x, body.vx, stiffness, damping, dtMs);
        body.vz = MotionMath.springVelocity(target.z - body.z, body.vz, stiffness, damping, dtMs);
    }

    /** 전방 가속과 측방 마찰을 같은 시점의 속도에서 계산한다. yaw는 라디안이다. */
    static steer(body, yaw, throttle, acceleration, lateralDrag, dtMs) {
        const DT = dtMs / 1000;
        const C = libm.cos(yaw);
        const S = libm.sin(yaw);
        const LATERAL = (body.vz * C - body.vx * S) * (1 - libm.exp(-lateralDrag * DT));
        body.vx += C * throttle * DT * acceleration + S * LATERAL;
        body.vz += S * throttle * DT * acceleration - C * LATERAL;
    }

    /** 단위 질량에 순간 충격을 가한다. dt를 다시 곱하지 않는다. */
    static impulse(body, dvx, dvz) {
        body.vx += dvx;
        body.vz += dvz;
    }

    /** 지수 감쇠와 속력 제한을 함께 적용한 뒤 위치를 갱신한다. */
    static drift(body, dtMs, drag = 0, maxSpeed = Infinity, stopSpeed = 0) {
        const DT = dtMs / 1000;
        const SPEED = libm.hypot(body.vx, body.vz);
        const FACTOR = SPEED === 0 || SPEED < stopSpeed ? 0 : Math.min(maxSpeed / SPEED, libm.exp(-drag * DT));
        body.vx *= FACTOR;
        body.vz *= FACTOR;
        body.x += DT * body.vx;
        body.z += DT * body.vz;
    }

    /** 부호 있는 y축 중력으로 속도와 높이를 차례로 적분한다. */
    static gravity(body, acceleration, dtMs) {
        const DT = dtMs / 1000;
        body.vy += acceleration * DT;
        body.y += body.vy * DT;
    }

    /** 같은 반지름과 질량의 두 원을 분리하고 접근 중일 때만 법선 충격량을 교환한다. */
    static collideDiscs(a, b, radius, restitution) {
        const DX = b.x - a.x;
        const DZ = b.z - a.z;
        const DISTANCE = libm.hypot(DX, DZ);
        if (DISTANCE >= 2 * radius) {
            return 0;
        }
        const NX = DISTANCE ? DX / DISTANCE : 1;
        const NZ = DISTANCE ? DZ / DISTANCE : 0;
        const SEPARATION = radius - DISTANCE / 2;
        a.x -= NX * SEPARATION;
        a.z -= NZ * SEPARATION;
        b.x += NX * SEPARATION;
        b.z += NZ * SEPARATION;
        const APPROACH = Math.max(0, (a.vx - b.vx) * NX + (a.vz - b.vz) * NZ);
        const PUSH = ((1 + restitution) / 2) * APPROACH;
        MotionMath.impulse(a, -PUSH * NX, -PUSH * NZ);
        MotionMath.impulse(b, PUSH * NX, PUSH * NZ);
        return PUSH;
    }

    /** 고정점에서 바깥으로 향하는 벡터를 따라 접근 속도를 반사한다. normalGain은 1 + 반발계수다. */
    static reflect(body, dx, dz, normalGain, minDistance = 0) {
        const R = libm.hypot(dx, dz);
        if (R === 0) {
            return;
        }
        const K = Math.min(0, body.vx * dx + body.vz * dz) / Math.max(minDistance * minDistance, R * R);
        MotionMath.impulse(body, -normalGain * K * dx, -normalGain * K * dz);
    }
}
const SPRING_VELOCITY = MotionMath.springVelocity;
const ATTRACT = MotionMath.attract;
const STEER = MotionMath.steer;
const IMPULSE = MotionMath.impulse;
const DRIFT = MotionMath.drift;
const GRAVITY = MotionMath.gravity;
const COLLIDE_DISCS = MotionMath.collideDiscs;
const REFLECT = MotionMath.reflect;
export {
    SPRING_VELOCITY as springVelocity,
    ATTRACT as attract,
    STEER as steer,
    IMPULSE as impulse,
    DRIFT as drift,
    GRAVITY as gravity,
    COLLIDE_DISCS as collideDiscs,
    REFLECT as reflect,
};
