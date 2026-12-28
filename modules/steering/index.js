import * as libm from '../deterministic/libm.generated.js';

class Steering {
    /** 목표를 향한 가속과 목표에서 멀어지는 일회성 속도 변화를 합친다. */
    static seekXZ(point, target, dtMs, attraction, impulse = 0) {
        const DX = target.x - point.x;
        const DZ = target.z - point.z;
        const DISTANCE = libm.hypot(DX, DZ) || 1;
        const FORCE = attraction * (dtMs / 1000) - impulse / DISTANCE;
        point.vx += DX * FORCE;
        point.vz += DZ * FORCE;
    }

    /** 분리와 정렬을 배열 순서대로 적용한다. 응집은 지정한 공통 목표나 무리 중심을 향한다. */
    static flockXZ(
        group,
        dtMs,
        { target, attraction = 0, impulse = 0, spacing = 0, separation = 0, alignment = 0, damping = 0 },
    ) {
        if (!group.length) {
            return;
        }
        if (!target) {
            let x = 0;
            let z = 0;
            for (const P of group) {
                x += P.x;
                z += P.z;
            }
            target = { x: x / group.length, z: z / group.length };
        }
        const DT = dtMs / 1000;
        for (const P of group) {
            Steering.seekXZ(P, target, dtMs, attraction, impulse);
            for (const Q of group) {
                if (Q === P) {
                    continue;
                }
                const X = Q.x - P.x;
                const Z = Q.z - P.z;
                const DISTANCE = libm.hypot(X, Z) || 0.01;
                const REPEL = (Math.min(0, DISTANCE - spacing) * separation) / DISTANCE;
                P.vx += (REPEL * X + alignment * (Q.vx - P.vx)) * DT;
                P.vz += (REPEL * Z + alignment * (Q.vz - P.vz)) * DT;
            }
        }
        const DECAY = libm.exp(-damping * DT);
        for (const P of group) {
            P.vx *= DECAY;
            P.vz *= DECAY;
            P.x += P.vx * DT;
            P.z += P.vz * DT;
        }
    }
}
const SEEK_XZ = Steering.seekXZ;
const FLOCK_XZ = Steering.flockXZ;
export { SEEK_XZ as seekXZ, FLOCK_XZ as flockXZ };
