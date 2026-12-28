import * as libm from '../deterministic/libm.generated.js';
import { solveDistanceXZ } from '../constraints/distance.js';

class SoftBody {
    static measure(body) {
        const { rim: RIM, center: CENTER } = body;
        const COUNT = RIM.length;
        let x = 0;
        let z = 0;
        let area = 0;
        for (let j = 0; j < COUNT; j++) {
            const P = RIM[j];
            const NEXT = RIM[(j + 1) % COUNT];
            const PREV = RIM[(j + COUNT - 1) % COUNT];
            area += (P.x * NEXT.z - NEXT.x * P.z) / 2;
            P.gx = (NEXT.z - PREV.z) / 2;
            P.gz = (PREV.x - NEXT.x) / 2;
            x += P.x;
            z += P.z;
        }
        CENTER.x = x / COUNT;
        CENTER.z = z / COUNT;
        CENTER.area = area;
    }

    /** 원점에 정다각형을 만들고 [꼭짓점 간격, 유연도] 순서대로 거리 제약을 연결한다. */
    static createRingXZ(count, radius, bands) {
        if (!Number.isInteger(count) || count < 3 || !(radius > 0)) {
            throw new RangeError('꼭짓점이 3개 이상이고 반지름이 양수여야 합니다.');
        }
        const TAU = Math.PI * 2;
        const RIM = Array.from({ length: count }, (_, k) => ({
            x: radius * libm.cos((k * TAU) / count),
            z: radius * libm.sin((k * TAU) / count),
            vx: 0,
            vz: 0,
        }));
        const LINKS = [];
        for (const [SPAN, COMPLIANCE] of bands) {
            if (!Number.isInteger(SPAN) || SPAN < 1 || SPAN > count / 2 || !(COMPLIANCE >= 0)) {
                throw new RangeError('꼭짓점 간격 또는 유연도를 확인하세요.');
            }
            const REST = 2 * radius * libm.sin((Math.PI * SPAN) / count);
            const LIMIT = SPAN === count / 2 ? count / 2 : count;
            for (let j = 0; j < LIMIT; j++) {
                LINKS.push({ a: RIM[j], b: RIM[(j + SPAN) % count], rest: REST, compliance: COMPLIANCE, lambda: 0 });
            }
        }
        const BODY = {
            rim: RIM,
            links: LINKS,
            restArea: (count * radius * radius * libm.sin(TAU / count)) / 2,
            center: {},
        };
        SoftBody.measure(BODY);
        return BODY;
    }

    /** 한 서브스텝 동안 위치를 예측하고 거리와 면적, 외부 접촉 순으로 풀어 속도를 갱신한다. */
    static stepXZ(
        body,
        dtMs,
        { iterations, areaCompliance, stretch = 1, damping = 0, maxSpeed = Infinity, accelerate, contact },
    ) {
        if (!(dtMs > 0) || !Number.isInteger(iterations) || iterations < 1 || !(areaCompliance >= 0)) {
            throw new RangeError('시간 간격, 반복 횟수와 면적 유연도를 확인하세요.');
        }
        const DT = dtMs / 1000;
        const DECAY = libm.exp(-DT * damping);
        const SOFTNESS = areaCompliance / (DT * DT);
        const TARGET = body.restArea * stretch * stretch;
        for (const P of body.rim) {
            P.ax = 0;
            P.az = 0;
            accelerate?.(P);
            P.px = P.x;
            P.pz = P.z;
            P.x += (P.vx + P.ax * DT) * DECAY * DT;
            P.z += (P.vz + P.az * DT) * DECAY * DT;
        }
        for (const LINK of body.links) {
            LINK.lambda = 0;
        }
        let pressure = 0;
        for (let pass = 0; pass < iterations; pass++) {
            for (const LINK of body.links) {
                solveDistanceXZ(LINK, dtMs, stretch);
            }
            SoftBody.measure(body);
            let norm = 0;
            for (const P of body.rim) {
                norm += P.gx * P.gx + P.gz * P.gz;
            }
            const DENOMINATOR = norm + SOFTNESS;
            const CORRECTION = DENOMINATOR ? (TARGET - body.center.area - SOFTNESS * pressure) / DENOMINATOR : 0;
            pressure += CORRECTION;
            for (const P of body.rim) {
                P.x += P.gx * CORRECTION;
                P.z += P.gz * CORRECTION;
                contact?.(P);
            }
        }
        SoftBody.measure(body);
        for (const P of body.rim) {
            P.vx = Math.max(-maxSpeed, Math.min(maxSpeed, (P.x - P.px) / DT));
            P.vz = Math.max(-maxSpeed, Math.min(maxSpeed, (P.z - P.pz) / DT));
        }
    }

    /** 기준 부피를 현재 단면적으로 나눈다. 단면이 무너질 때의 면적 하한은 게임이 정한다. */
    static volumeHeight(body, restHeight, minArea) {
        return (restHeight * body.restArea) / Math.max(minArea, body.center.area);
    }
}
const CREATE_RING_XZ = SoftBody.createRingXZ;
const STEP_XZ = SoftBody.stepXZ;
const VOLUME_HEIGHT = SoftBody.volumeHeight;
export { CREATE_RING_XZ as createRingXZ, STEP_XZ as stepXZ, VOLUME_HEIGHT as volumeHeight };
