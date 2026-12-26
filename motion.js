// modules/motion/index.js
function springVelocity(error, velocity, stiffness, damping, dtMs) {
  return velocity + (error * stiffness - velocity * damping) * (dtMs / 1e3);
}
function attract(body, target, stiffness, damping, dtMs) {
  body.vx = springVelocity(target.x - body.x, body.vx, stiffness, damping, dtMs);
  body.vz = springVelocity(target.z - body.z, body.vz, stiffness, damping, dtMs);
}
function steer(body, yaw, throttle, acceleration, lateralDrag, dtMs) {
  const DT = dtMs / 1e3;
  const C = Math.cos(yaw);
  const S = Math.sin(yaw);
  const LATERAL = (body.vz * C - body.vx * S) * (1 - Math.exp(-lateralDrag * DT));
  body.vx += C * throttle * DT * acceleration + S * LATERAL;
  body.vz += S * throttle * DT * acceleration - C * LATERAL;
}
function impulse(body, dvx, dvz) {
  body.vx += dvx;
  body.vz += dvz;
}
function drift(body, dtMs, drag = 0, maxSpeed = Infinity, stopSpeed = 0) {
  const DT = dtMs / 1e3;
  const SPEED = Math.hypot(body.vx, body.vz);
  const FACTOR = SPEED === 0 || SPEED < stopSpeed ? 0 : Math.min(maxSpeed / SPEED, Math.exp(-drag * DT));
  body.vx *= FACTOR;
  body.vz *= FACTOR;
  body.x += DT * body.vx;
  body.z += DT * body.vz;
}
function gravity(body, acceleration, dtMs) {
  const DT = dtMs / 1e3;
  body.vy += acceleration * DT;
  body.y += body.vy * DT;
}
function collideDiscs(a, b, radius, restitution) {
  const DX = b.x - a.x;
  const DZ = b.z - a.z;
  const DISTANCE = Math.hypot(DX, DZ);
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
  const PUSH = (1 + restitution) / 2 * APPROACH;
  impulse(a, -PUSH * NX, -PUSH * NZ);
  impulse(b, PUSH * NX, PUSH * NZ);
  return PUSH;
}
function reflect(body, dx, dz, normalGain, minDistance = 0) {
  const R = Math.hypot(dx, dz);
  if (R === 0) {
    return;
  }
  const K = Math.min(0, body.vx * dx + body.vz * dz) / Math.max(minDistance * minDistance, R * R);
  impulse(body, -normalGain * K * dx, -normalGain * K * dz);
}
export {
  attract,
  collideDiscs,
  drift,
  gravity,
  impulse,
  reflect,
  springVelocity,
  steer
};
