// modules/kinematics/index.js
function solveTwoBone(root, target, pole, upper, lower = upper) {
  if (!(upper > 0 && lower > 0 && Number.isFinite(upper + lower))) {
    throw new RangeError("뼈 길이는 유한한 양수여야 합니다.");
  }
  const DX = target.x - root.x;
  const DY = target.y - root.y;
  const DZ = target.z - root.z;
  const SQUARED = DX * DX + DY * DY + DZ * DZ;
  const DISTANCE = Math.sqrt(SQUARED);
  const MIN = Math.abs(upper - lower);
  const MAX = upper + lower;
  if (DISTANCE === 0) {
    const NORM = Math.hypot(pole.x, pole.y, pole.z);
    const X = NORM ? pole.x / NORM : 1;
    const Y = NORM ? pole.y / NORM : 0;
    const Z = NORM ? pole.z / NORM : 0;
    return {
      joint: offset(root, X, Y, Z, upper < lower ? -upper : upper),
      end: offset(root, X, Y, Z, MIN),
      reachable: MIN === 0
    };
  }
  if (DISTANCE >= MAX || DISTANCE <= MIN) {
    const REACH = DISTANCE >= MAX ? MAX : MIN;
    const SIGN = DISTANCE <= MIN && lower > upper ? -1 : 1;
    return {
      joint: offset(root, DX, DY, DZ, SIGN * upper / DISTANCE),
      end: REACH === DISTANCE ? { ...target } : offset(root, DX, DY, DZ, REACH / DISTANCE),
      reachable: REACH === DISTANCE
    };
  }
  const FRACTION = upper === lower ? 0.5 : (SQUARED + (upper - lower) * (upper + lower)) / (2 * SQUARED);
  const RADIUS = Math.sqrt(Math.max(0, upper * upper - SQUARED * FRACTION * FRACTION));
  const DOT = (DX * pole.x + DY * pole.y + DZ * pole.z) / SQUARED;
  let x = pole.x - DOT * DX;
  let y = pole.y - DOT * DY;
  let z = pole.z - DOT * DZ;
  let norm = Math.hypot(x, y, z);
  if (norm <= 1e-10 * Math.hypot(pole.x, pole.y, pole.z)) {
    if (Math.abs(DX) > Math.abs(DZ)) {
      x = -DY;
      y = DX;
      z = 0;
    } else {
      x = 0;
      y = -DZ;
      z = DY;
    }
    norm = Math.hypot(x, y, z);
  }
  const CENTER = offset(root, DX, DY, DZ, FRACTION);
  return { joint: offset(CENTER, x, y, z, RADIUS / norm), end: { ...target }, reachable: true };
}
function offset(origin, x, y, z, scale) {
  return { x: origin.x + x * scale, y: origin.y + y * scale, z: origin.z + z * scale };
}
export {
  solveTwoBone
};
