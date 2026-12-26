// modules/constraints/distance.js
function solveDistanceXZ(link, dtMs, stretch = 1) {
  const { a: A, b: B } = link;
  const DX = B.x - A.x;
  const DZ = B.z - A.z;
  const LENGTH = Math.max(1e-3, Math.hypot(DX, DZ));
  const DT = dtMs / 1e3;
  const ALPHA = link.compliance / (DT * DT);
  const DELTA = (link.rest * stretch - LENGTH - ALPHA * link.lambda) / (2 + ALPHA);
  link.lambda += DELTA;
  A.x -= DX * DELTA / LENGTH;
  A.z -= DZ * DELTA / LENGTH;
  B.x += DX * DELTA / LENGTH;
  B.z += DZ * DELTA / LENGTH;
}

// modules/soft-body/index.js
function measure(body) {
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
function createRingXZ(count, radius, bands) {
  if (!Number.isInteger(count) || count < 3 || !(radius > 0)) {
    throw new RangeError("꼭짓점이 3개 이상이고 반지름이 양수여야 합니다.");
  }
  const TAU = Math.PI * 2;
  const RIM = Array.from({ length: count }, (_, k) => ({
    x: radius * Math.cos(k * TAU / count),
    z: radius * Math.sin(k * TAU / count),
    vx: 0,
    vz: 0
  }));
  const LINKS = [];
  for (const [SPAN, COMPLIANCE] of bands) {
    if (!Number.isInteger(SPAN) || SPAN < 1 || SPAN > count / 2 || !(COMPLIANCE >= 0)) {
      throw new RangeError("꼭짓점 간격 또는 유연도를 확인하세요.");
    }
    const REST = 2 * radius * Math.sin(Math.PI * SPAN / count);
    const LIMIT = SPAN === count / 2 ? count / 2 : count;
    for (let j = 0; j < LIMIT; j++) {
      LINKS.push({ a: RIM[j], b: RIM[(j + SPAN) % count], rest: REST, compliance: COMPLIANCE, lambda: 0 });
    }
  }
  const BODY = {
    rim: RIM,
    links: LINKS,
    restArea: count * radius * radius * Math.sin(TAU / count) / 2,
    center: {}
  };
  measure(BODY);
  return BODY;
}
function stepXZ(body, dtMs, { iterations, areaCompliance, stretch = 1, damping = 0, maxSpeed = Infinity, accelerate, contact }) {
  if (!(dtMs > 0) || !Number.isInteger(iterations) || iterations < 1 || !(areaCompliance >= 0)) {
    throw new RangeError("시간 간격, 반복 횟수와 면적 유연도를 확인하세요.");
  }
  const DT = dtMs / 1e3;
  const DECAY = Math.exp(-DT * damping);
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
    measure(body);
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
  measure(body);
  for (const P of body.rim) {
    P.vx = Math.max(-maxSpeed, Math.min(maxSpeed, (P.x - P.px) / DT));
    P.vz = Math.max(-maxSpeed, Math.min(maxSpeed, (P.z - P.pz) / DT));
  }
}
function volumeHeight(body, restHeight, minArea) {
  return restHeight * body.restArea / Math.max(minArea, body.center.area);
}
export {
  createRingXZ,
  stepXZ,
  volumeHeight
};
