import * as libm from '../deterministic/libm.generated.js';

class Distance {
    /** 같은 질량인 XZ 점의 거리를 XPBD로 한 번 보정한다. 매 서브스텝 첫 반복 전에 lambda를 0으로 둔다. */
    static solveDistanceXZ(link, dtMs, stretch = 1) {
        const { a: A, b: B } = link;
        const DX = B.x - A.x;
        const DZ = B.z - A.z;
        const LENGTH = Math.max(0.001, libm.hypot(DX, DZ));
        const DT = dtMs / 1000;
        const ALPHA = link.compliance / (DT * DT);
        const DELTA = (link.rest * stretch - LENGTH - ALPHA * link.lambda) / (2 + ALPHA);
        link.lambda += DELTA;
        A.x -= (DX * DELTA) / LENGTH;
        A.z -= (DZ * DELTA) / LENGTH;
        B.x += (DX * DELTA) / LENGTH;
        B.z += (DZ * DELTA) / LENGTH;
    }
}
const SOLVE_DISTANCE_XZ = Distance.solveDistanceXZ;
export { SOLVE_DISTANCE_XZ as solveDistanceXZ };
