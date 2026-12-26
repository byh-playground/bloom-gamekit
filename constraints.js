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

// modules/constraints/index.js
function projectChain(anchor, links, maxLength, iterations, constrainPoint) {
  for (let pass = 0; pass < iterations; pass++) {
    for (let j = 0; j < links.length; j++) {
      const P = links[j];
      const Q = j ? links[j - 1] : anchor;
      const DX = P.x - Q.x;
      const DZ = P.z - Q.z;
      const R = Math.hypot(DX, DZ);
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
function recoverVelocity(body, previous, dtMs, maxComponent = Infinity, retention = 1) {
  if (dtMs <= 0) {
    return;
  }
  const DT = dtMs / 1e3;
  body.vx = Math.max(-maxComponent, Math.min(maxComponent, (body.x - previous.x) / DT)) * retention;
  body.vz = Math.max(-maxComponent, Math.min(maxComponent, (body.z - previous.z) / DT)) * retention;
}
function reel(cable, minRadius, rate, dtMs) {
  const WOUND = Math.max(0, Math.min(rate * (dtMs / 1e3), cable.radius - minRadius));
  cable.radius -= WOUND;
  return WOUND;
}
function projectCable(body, anchor, radius, maxSpeed = Infinity, drive) {
  if (!(radius > 0)) {
    throw new RangeError("radius must be positive");
  }
  const X = body.x - anchor.x;
  const Z = body.z - anchor.z;
  const R = Math.hypot(X, Z);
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
export {
  projectCable,
  projectChain,
  recoverVelocity,
  reel,
  solveDistanceXZ
};
