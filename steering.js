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
function pow2(n) {
  return POW2[n + 1074];
}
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
var X1P53 = 9007199254740992;
function scalbn(x, n) {
  let y = x;
  if (n > 1023) {
    y *= X1P1023;
    n -= 1023;
    if (n > 1023) {
      y *= X1P1023;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    y *= X1P_1022 * X1P53;
    n += 969;
    if (n < -1022) {
      y *= X1P_1022 * X1P53;
      n += 969;
      if (n < -1022) n = -1022;
    }
  }
  return y * pow2(n);
}
var X1P_120 = fromWords(946864128, 0);
var LN2_HI = 0.6931471803691238;
var LN2_LO = 19082149292705877e-26;
var INVLN2 = 1.4426950408889634;
var P1 = 0.16666666666666602;
var P2 = -0.0027777777777015593;
var P3 = 6613756321437934e-20;
var P4 = -16533902205465252e-22;
var P5 = 41381367970572385e-24;
function exp(x) {
  x = +x;
  const hx0 = high(x);
  const sign = hx0 >>> 31;
  const hx = hx0 & 2147483647;
  if (hx >= 1082532651) {
    if (x !== x) return x;
    if (x > 709.782712893384) return x * X1P1023;
    if (x < -745.1332191019411) return 0;
  }
  let hi;
  let lo;
  let k;
  if (hx > 1071001154) {
    k = hx >= 1072734898 ? INVLN2 * x + (sign === 0 ? 0.5 : -0.5) | 0 : 1 - sign - sign;
    hi = x - k * LN2_HI;
    lo = k * LN2_LO;
    x = hi - lo;
  } else if (hx > 1043333120) {
    k = 0;
    hi = x;
    lo = 0;
  } else return 1 + x;
  const xx = x * x;
  const c = x - xx * (P1 + xx * (P2 + xx * (P3 + xx * (P4 + xx * P5))));
  const y = 1 + (x * c / (2 - c) - lo + hi);
  return k === 0 ? y : scalbn(y, k);
}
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

// modules/steering/index.js
var Steering = class _Steering {
  /** 목표를 향한 가속과 목표에서 멀어지는 일회성 속도 변화를 합친다. */
  static seekXZ(point, target, dtMs, attraction, impulse = 0) {
    const DX = target.x - point.x;
    const DZ = target.z - point.z;
    const DISTANCE = hypot(DX, DZ) || 1;
    const FORCE = attraction * (dtMs / 1e3) - impulse / DISTANCE;
    point.vx += DX * FORCE;
    point.vz += DZ * FORCE;
  }
  /** 분리와 정렬을 배열 순서대로 적용한다. 응집은 지정한 공통 목표나 무리 중심을 향한다. */
  static flockXZ(group, dtMs, { target, attraction = 0, impulse = 0, spacing = 0, separation = 0, alignment = 0, damping = 0 }) {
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
    const DT = dtMs / 1e3;
    for (const P of group) {
      _Steering.seekXZ(P, target, dtMs, attraction, impulse);
      for (const Q of group) {
        if (Q === P) {
          continue;
        }
        const X = Q.x - P.x;
        const Z = Q.z - P.z;
        const DISTANCE = hypot(X, Z) || 0.01;
        const REPEL = Math.min(0, DISTANCE - spacing) * separation / DISTANCE;
        P.vx += (REPEL * X + alignment * (Q.vx - P.vx)) * DT;
        P.vz += (REPEL * Z + alignment * (Q.vz - P.vz)) * DT;
      }
    }
    const DECAY = exp(-damping * DT);
    for (const P of group) {
      P.vx *= DECAY;
      P.vz *= DECAY;
      P.x += P.vx * DT;
      P.z += P.vz * DT;
    }
  }
};
var SEEK_XZ = Steering.seekXZ;
var FLOCK_XZ = Steering.flockXZ;
export {
  FLOCK_XZ as flockXZ,
  SEEK_XZ as seekXZ
};
