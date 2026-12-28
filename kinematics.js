// modules/deterministic/libm.generated.js
/*!
MIT License

Copyright (c) 2026 The Hopple authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

------------------------------------------------------------------------------

The functions in src/math.ts are a port of the FreeBSD msun library, by way of
musl and Rust's libm, and carry its notice:

Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.

Developed at SunPro, a Sun Microsystems, Inc. business.
Permission to use, copy, modify, and distribute this
software is freely granted, provided that this notice
is preserved.
*/
var f64 = /* @__PURE__ */ new Float64Array(1);
var u32 = new Uint32Array(f64.buffer);
var LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
var HI = LITTLE ? 1 : 0;
var LO = LITTLE ? 0 : 1;
function high(x) {
  f64[0] = x;
  return u32[HI];
}
function fromWords(hi, lo) {
  u32[HI] = hi;
  u32[LO] = lo;
  return f64[0];
}
var POW2 = /* @__PURE__ */ new Float64Array(2099);
POW2[1074] = 1;
for (let i = 1075; i < 2099; i++) POW2[i] = POW2[i - 1] * 2;
for (let i = 1073; i >= 0; i--) POW2[i] = POW2[i + 1] / 2;
/*!
* @hopple/deterministic's math is a port of the FreeBSD msun library, by way
* of musl and Rust's libm, and carries its notice:
*
* Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
*
* Developed at SunPro, a Sun Microsystems, Inc. business.
* Permission to use, copy, modify, and distribute this
* software is freely granted, provided that this notice
* is preserved.
*/
var X1P1023 = fromWords(2145386496, 0);
var X1P_1022 = fromWords(1048576, 0);
var X1P_120 = fromWords(946864128, 0);
var SPLIT = 134217729;
var X1P700 = fromWords(1806696448, 0);
var X1P_700 = fromWords(338690048, 0);
function hypot2(x, y) {
  x = Math.abs(x);
  y = Math.abs(y);
  if (x === Infinity || y === Infinity) return Infinity;
  if (x !== x || y !== y) return NaN;
  if (x < y) {
    const swap = x;
    x = y;
    y = swap;
  }
  if (y === 0) return x;
  const ex = high(x) >>> 20;
  const ey = high(y) >>> 20;
  if (ex - ey > 64) return x + y;
  let z = 1;
  if (ex > 1533) {
    z = X1P700;
    x *= X1P_700;
    y *= X1P_700;
  } else if (ey < 573) {
    z = X1P_700;
    x *= X1P700;
    y *= X1P700;
  }
  let c = x * SPLIT;
  const xhi = x - c + c;
  const xlo = x - xhi;
  const hx = x * x;
  const lx = xhi * xhi - hx + 2 * xhi * xlo + xlo * xlo;
  c = y * SPLIT;
  const yhi = y - c + c;
  const ylo = y - yhi;
  const hy = y * y;
  const ly = yhi * yhi - hy + 2 * yhi * ylo + ylo * ylo;
  return z * Math.sqrt(ly + lx + hy + hx);
}
function hypot(...values) {
  if (values.length === 2) return hypot2(+values[0], +values[1]);
  let sum = 0;
  for (const value of values) sum = hypot2(sum, +value);
  return sum;
}
var KLN2 = fromWords(1083580518, 354082187);
var EXPO2_SCALE = fromWords(2044 << 20, 0);

// modules/kinematics/index.js
var Kinematics = class _Kinematics {
  /**
   * 두 뼈의 길이를 유지하며 pole 방향으로 굽힌다. 좌표와 방향은 같은 3차원 공간을 쓴다.
   * 도달하지 못하면 end는 가장 가까운 도달점이다. 입력 벡터는 변경하지 않는다.
   */
  static solveTwoBone(root, target, pole, upper, lower = upper) {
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
      const NORM = hypot(pole.x, pole.y, pole.z);
      const X = NORM ? pole.x / NORM : 1;
      const Y = NORM ? pole.y / NORM : 0;
      const Z = NORM ? pole.z / NORM : 0;
      return {
        joint: _Kinematics.offset(root, X, Y, Z, upper < lower ? -upper : upper),
        end: _Kinematics.offset(root, X, Y, Z, MIN),
        reachable: MIN === 0
      };
    }
    if (DISTANCE >= MAX || DISTANCE <= MIN) {
      const REACH = DISTANCE >= MAX ? MAX : MIN;
      const SIGN = DISTANCE <= MIN && lower > upper ? -1 : 1;
      return {
        joint: _Kinematics.offset(root, DX, DY, DZ, SIGN * upper / DISTANCE),
        end: REACH === DISTANCE ? { ...target } : _Kinematics.offset(root, DX, DY, DZ, REACH / DISTANCE),
        reachable: REACH === DISTANCE
      };
    }
    const FRACTION = upper === lower ? 0.5 : (SQUARED + (upper - lower) * (upper + lower)) / (2 * SQUARED);
    const RADIUS = Math.sqrt(Math.max(0, upper * upper - SQUARED * FRACTION * FRACTION));
    const DOT = (DX * pole.x + DY * pole.y + DZ * pole.z) / SQUARED;
    let x = pole.x - DOT * DX;
    let y = pole.y - DOT * DY;
    let z = pole.z - DOT * DZ;
    let norm = hypot(x, y, z);
    if (norm <= 1e-10 * hypot(pole.x, pole.y, pole.z)) {
      if (Math.abs(DX) > Math.abs(DZ)) {
        x = -DY;
        y = DX;
        z = 0;
      } else {
        x = 0;
        y = -DZ;
        z = DY;
      }
      norm = hypot(x, y, z);
    }
    const CENTER = _Kinematics.offset(root, DX, DY, DZ, FRACTION);
    return { joint: _Kinematics.offset(CENTER, x, y, z, RADIUS / norm), end: { ...target }, reachable: true };
  }
  static offset(origin, x, y, z, scale) {
    return { x: origin.x + x * scale, y: origin.y + y * scale, z: origin.z + z * scale };
  }
};
var SOLVE_TWO_BONE = Kinematics.solveTwoBone;
export {
  SOLVE_TWO_BONE as solveTwoBone
};
