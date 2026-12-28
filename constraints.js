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

// modules/constraints/distance.js
var Distance = class {
  /** 같은 질량인 XZ 점의 거리를 XPBD로 한 번 보정한다. 매 서브스텝 첫 반복 전에 lambda를 0으로 둔다. */
  static solveDistanceXZ(link, dtMs, stretch = 1) {
    const { a: A, b: B } = link;
    const DX = B.x - A.x;
    const DZ = B.z - A.z;
    const LENGTH = Math.max(1e-3, hypot(DX, DZ));
    const DT = dtMs / 1e3;
    const ALPHA = link.compliance / (DT * DT);
    const DELTA = (link.rest * stretch - LENGTH - ALPHA * link.lambda) / (2 + ALPHA);
    link.lambda += DELTA;
    A.x -= DX * DELTA / LENGTH;
    A.z -= DZ * DELTA / LENGTH;
    B.x += DX * DELTA / LENGTH;
    B.z += DZ * DELTA / LENGTH;
  }
};
var SOLVE_DISTANCE_XZ = Distance.solveDistanceXZ;

// modules/constraints/index.js
var Constraints = class {
  /** 고정점부터 순차적으로 최대 길이를 투영한다. 각 마디 투영 직후 추가 경계 처리가 가능하다. */
  static projectChain(anchor, links, maxLength, iterations, constrainPoint) {
    for (let pass = 0; pass < iterations; pass++) {
      for (let j = 0; j < links.length; j++) {
        const P = links[j];
        const Q = j ? links[j - 1] : anchor;
        const DX = P.x - Q.x;
        const DZ = P.z - Q.z;
        const R = hypot(DX, DZ);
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
    const DT = dtMs / 1e3;
    body.vx = Math.max(-maxComponent, Math.min(maxComponent, (body.x - previous.x) / DT)) * retention;
    body.vz = Math.max(-maxComponent, Math.min(maxComponent, (body.z - previous.z) / DT)) * retention;
  }
  /** 줄을 최소 길이까지 감고 실제로 감은 길이를 반환한다. */
  static reel(cable, minRadius, rate, dtMs) {
    const WOUND = Math.max(0, Math.min(rate * (dtMs / 1e3), cable.radius - minRadius));
    cable.radius -= WOUND;
    return WOUND;
  }
  /**
   * 줄 길이를 초과할 때만 원 위로 투영한다. 기본 응답은 단위 질량의 각운동량 보존이다.
   * drive는 부호 있는 접선 속도를 받아 보정한다. 느슨하면 null, 팽팽하면 최종 접선 속도를 반환한다.
   */
  static projectCable(body, anchor, radius, maxSpeed = Infinity, drive) {
    if (!(radius > 0)) {
      throw new RangeError("radius must be positive");
    }
    const X = body.x - anchor.x;
    const Z = body.z - anchor.z;
    const R = hypot(X, Z);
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
};
var PROJECT_CHAIN = Constraints.projectChain;
var RECOVER_VELOCITY = Constraints.recoverVelocity;
var REEL = Constraints.reel;
var PROJECT_CABLE = Constraints.projectCable;
export {
  PROJECT_CABLE as projectCable,
  PROJECT_CHAIN as projectChain,
  RECOVER_VELOCITY as recoverVelocity,
  REEL as reel,
  SOLVE_DISTANCE_XZ as solveDistanceXZ
};
