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
function low(x) {
  f64[0] = x;
  return u32[LO];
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
var X1P24 = 16777216;
var X1P_24 = 5960464477539063e-23;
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
var TO_INT = 6755399441055744;
var INV_PIO2 = 0.6366197723675814;
var PIO2_1 = 1.5707963267341256;
var PIO2_1T = 6077100506506192e-26;
var PIO2_2 = 6077100506303966e-26;
var PIO2_2T = 20222662487959506e-37;
var PIO2_3 = 20222662487111665e-37;
var PIO2_3T = 84784276603689e-45;
var REM = /* @__PURE__ */ new Float64Array(2);
function medium(x, ix) {
  const fn = x * INV_PIO2 + TO_INT - TO_INT;
  const n = fn | 0;
  let r = x - fn * PIO2_1;
  let w = fn * PIO2_1T;
  let y0 = r - w;
  const ex = ix >>> 20;
  if (ex - (high(y0) >>> 20 & 2047) > 16) {
    let t = r;
    w = fn * PIO2_2;
    r = t - w;
    w = fn * PIO2_2T - (t - r - w);
    y0 = r - w;
    if (ex - (high(y0) >>> 20 & 2047) > 49) {
      t = r;
      w = fn * PIO2_3;
      r = t - w;
      w = fn * PIO2_3T - (t - r - w);
      y0 = r - w;
    }
  }
  REM[0] = y0;
  REM[1] = r - y0 - w;
  return n;
}
function near(x, sign, k) {
  if (sign === 0) {
    const z2 = x - k * PIO2_1;
    REM[0] = z2 - k * PIO2_1T;
    REM[1] = z2 - REM[0] - k * PIO2_1T;
    return k;
  }
  const z = x + k * PIO2_1;
  REM[0] = z + k * PIO2_1T;
  REM[1] = z - REM[0] + k * PIO2_1T;
  return -k;
}
function remPio2(x) {
  const hx = high(x);
  const sign = hx >>> 31;
  const ix = hx & 2147483647;
  if (ix <= 1074752122) {
    if ((ix & 1048575) === 598523) return medium(x, ix);
    return near(x, sign, ix <= 1073928572 ? 1 : 2);
  }
  if (ix <= 1075594811) {
    if (ix <= 1075183036) return ix === 1074977148 ? medium(x, ix) : near(x, sign, 3);
    return ix === 1075388923 ? medium(x, ix) : near(x, sign, 4);
  }
  if (ix < 1094263291) return medium(x, ix);
  if (ix >= 2146435072) {
    REM[0] = REM[1] = x - x;
    return 0;
  }
  let z = fromWords(hx & 1048575 | 1046 << 20, low(x));
  const tx = [
    0,
    0,
    0
  ];
  for (let i2 = 0; i2 < 2; i2++) {
    tx[i2] = z | 0;
    z = (z - tx[i2]) * X1P24;
  }
  tx[2] = z;
  let i = 2;
  while (i !== 0 && tx[i] === 0) i--;
  const ty = [0, 0];
  const n = remPio2Large(tx.slice(0, i + 1), ty, (ix >> 20) - 1046);
  if (sign !== 0) {
    REM[0] = -ty[0];
    REM[1] = -ty[1];
    return -n;
  }
  REM[0] = ty[0];
  REM[1] = ty[1];
  return n;
}
var IPIO2 = [
  10680707,
  7228996,
  1387004,
  2578385,
  16069853,
  12639074,
  9804092,
  4427841,
  16666979,
  11263675,
  12935607,
  2387514,
  4345298,
  14681673,
  3074569,
  13734428,
  16653803,
  1880361,
  10960616,
  8533493,
  3062596,
  8710556,
  7349940,
  6258241,
  3772886,
  3769171,
  3798172,
  8675211,
  12450088,
  3874808,
  9961438,
  366607,
  15675153,
  9132554,
  7151469,
  3571407,
  2607881,
  12013382,
  4155038,
  6285869,
  7677882,
  13102053,
  15825725,
  473591,
  9065106,
  15363067,
  6271263,
  9264392,
  5636912,
  4652155,
  7056368,
  13614112,
  10155062,
  1944035,
  9527646,
  15080200,
  6658437,
  6231200,
  6832269,
  16767104,
  5075751,
  3212806,
  1398474,
  7579849,
  6349435,
  12618859
];
var PIO2 = [
  1.570796251296997,
  7549789415861596e-23,
  5390302529957765e-30,
  3282003415807913e-37,
  1270655753080676e-44,
  12293330898111133e-52,
  27337005381646456e-60,
  21674168387780482e-67
];
function remPio2Large(x, y, e0) {
  const jk = 4;
  const jp = jk;
  const f = new Array(20).fill(0);
  const fq = new Array(20).fill(0);
  const q = new Array(20).fill(0);
  const iq = new Array(20).fill(0);
  const jx = x.length - 1;
  let jv = (e0 - 3) / 24 | 0;
  if (jv < 0) jv = 0;
  let q0 = e0 - 24 * (jv + 1);
  let j = jv - jx;
  for (let i = 0; i <= jx + jk; i++, j++) f[i] = j < 0 ? 0 : IPIO2[j];
  for (let i = 0; i <= jk; i++) {
    let fw2 = 0;
    for (let k = 0; k <= jx; k++) fw2 += x[k] * f[jx + i - k];
    q[i] = fw2;
  }
  let jz = jk;
  let z;
  let n;
  let ih;
  for (; ; ) {
    let i = 0;
    z = q[jz];
    for (let k = jz; k > 0; k--) {
      const fw2 = X1P_24 * z | 0;
      iq[i] = z - X1P24 * fw2 | 0;
      z = q[k - 1] + fw2;
      i++;
    }
    z = scalbn(z, q0);
    z -= 8 * Math.floor(z * 0.125);
    n = z | 0;
    z -= n;
    ih = 0;
    if (q0 > 0) {
      i = iq[jz - 1] >> 24 - q0;
      n += i;
      iq[jz - 1] = iq[jz - 1] - (i << 24 - q0);
      ih = iq[jz - 1] >> 23 - q0;
    } else if (q0 === 0) ih = iq[jz - 1] >> 23;
    else if (z >= 0.5) ih = 2;
    if (ih > 0) {
      n += 1;
      let carry = 0;
      for (let k = 0; k < jz; k++) {
        const v = iq[k];
        if (carry === 0) {
          if (v !== 0) {
            carry = 1;
            iq[k] = 16777216 - v;
          }
        } else iq[k] = 16777215 - v;
      }
      if (q0 === 1) iq[jz - 1] = iq[jz - 1] & 8388607;
      else if (q0 === 2) iq[jz - 1] = iq[jz - 1] & 4194303;
      if (ih === 2) {
        z = 1 - z;
        if (carry !== 0) z -= scalbn(1, q0);
      }
    }
    if (z === 0) {
      let any = 0;
      for (let k = jz - 1; k >= jk; k--) any |= iq[k];
      if (any === 0) {
        let k = 1;
        while (iq[jk - k] === 0) k++;
        for (let m = jz + 1; m <= jz + k; m++) {
          f[jx + m] = IPIO2[jv + m];
          let fw2 = 0;
          for (let l = 0; l <= jx; l++) fw2 += x[l] * f[jx + m - l];
          q[m] = fw2;
        }
        jz += k;
        continue;
      }
    }
    break;
  }
  if (z === 0) {
    jz -= 1;
    q0 -= 24;
    while (iq[jz] === 0) {
      jz--;
      q0 -= 24;
    }
  } else {
    z = scalbn(z, -q0);
    if (z >= X1P24) {
      const fw2 = X1P_24 * z | 0;
      iq[jz] = z - X1P24 * fw2 | 0;
      jz++;
      q0 += 24;
      iq[jz] = fw2;
    } else iq[jz] = z | 0;
  }
  let fw = scalbn(1, q0);
  for (let i = jz; i >= 0; i--) {
    q[i] = fw * iq[i];
    fw *= X1P_24;
  }
  for (let i = jz; i >= 0; i--) {
    fw = 0;
    for (let k = 0; k <= jp && k <= jz - i; k++) fw += PIO2[k] * q[i + k];
    fq[jz - i] = fw;
  }
  fw = 0;
  for (let i = jz; i >= 0; i--) fw += fq[i];
  y[0] = ih === 0 ? fw : -fw;
  fw = fq[0] - fw;
  for (let i = 1; i <= jz; i++) fw += fq[i];
  y[1] = ih === 0 ? fw : -fw;
  return n & 7;
}
var S1 = -0.16666666666666632;
var S2 = 0.00833333333332249;
var S3 = -1984126982985795e-19;
var S4 = 27557313707070068e-22;
var S5 = -25050760253406863e-24;
var S6 = 158969099521155e-24;
function kSin(x, y, iy) {
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  if (iy === 0) return x + v * (S1 + z * r);
  return x - (z * (0.5 * y - v * r) - y - v * S1);
}
var C1 = 0.0416666666666666;
var C2 = -0.001388888888887411;
var C3 = 2480158728947673e-20;
var C4 = -27557314351390663e-23;
var C5 = 2087572321298175e-24;
var C6 = -11359647557788195e-27;
function kCos(x, y) {
  const z = x * x;
  const w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  const v = 1 - hz;
  return v + (1 - v - hz + (z * r - x * y));
}
function sin(x) {
  x = +x;
  const ix = high(x) & 2147483647;
  if (ix <= 1072243195) {
    if (ix < 1045430272) return x;
    return kSin(x, 0, 0);
  }
  if (ix >= 2146435072) return x - x;
  const n = remPio2(x);
  const y0 = REM[0];
  const y1 = REM[1];
  switch (n & 3) {
    case 0:
      return kSin(y0, y1, 1);
    case 1:
      return kCos(y0, y1);
    case 2:
      return -kSin(y0, y1, 1);
    default:
      return -kCos(y0, y1);
  }
}
function cos(x) {
  x = +x;
  const ix = high(x) & 2147483647;
  if (ix <= 1072243195) {
    if (ix < 1044816030) return 1;
    return kCos(x, 0);
  }
  if (ix >= 2146435072) return x - x;
  const n = remPio2(x);
  const y0 = REM[0];
  const y1 = REM[1];
  switch (n & 3) {
    case 0:
      return kCos(y0, y1);
    case 1:
      return -kSin(y0, y1, 1);
    case 2:
      return -kCos(y0, y1);
    default:
      return kSin(y0, y1, 1);
  }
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

// modules/soft-body/index.js
var SoftBody = class _SoftBody {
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
      throw new RangeError("꼭짓점이 3개 이상이고 반지름이 양수여야 합니다.");
    }
    const TAU = Math.PI * 2;
    const RIM = Array.from({ length: count }, (_, k) => ({
      x: radius * cos(k * TAU / count),
      z: radius * sin(k * TAU / count),
      vx: 0,
      vz: 0
    }));
    const LINKS = [];
    for (const [SPAN, COMPLIANCE] of bands) {
      if (!Number.isInteger(SPAN) || SPAN < 1 || SPAN > count / 2 || !(COMPLIANCE >= 0)) {
        throw new RangeError("꼭짓점 간격 또는 유연도를 확인하세요.");
      }
      const REST = 2 * radius * sin(Math.PI * SPAN / count);
      const LIMIT = SPAN === count / 2 ? count / 2 : count;
      for (let j = 0; j < LIMIT; j++) {
        LINKS.push({ a: RIM[j], b: RIM[(j + SPAN) % count], rest: REST, compliance: COMPLIANCE, lambda: 0 });
      }
    }
    const BODY = {
      rim: RIM,
      links: LINKS,
      restArea: count * radius * radius * sin(TAU / count) / 2,
      center: {}
    };
    _SoftBody.measure(BODY);
    return BODY;
  }
  /** 한 서브스텝 동안 위치를 예측하고 거리와 면적, 외부 접촉 순으로 풀어 속도를 갱신한다. */
  static stepXZ(body, dtMs, { iterations, areaCompliance, stretch = 1, damping = 0, maxSpeed = Infinity, accelerate, contact }) {
    if (!(dtMs > 0) || !Number.isInteger(iterations) || iterations < 1 || !(areaCompliance >= 0)) {
      throw new RangeError("시간 간격, 반복 횟수와 면적 유연도를 확인하세요.");
    }
    const DT = dtMs / 1e3;
    const DECAY = exp(-DT * damping);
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
        SOLVE_DISTANCE_XZ(LINK, dtMs, stretch);
      }
      _SoftBody.measure(body);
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
    _SoftBody.measure(body);
    for (const P of body.rim) {
      P.vx = Math.max(-maxSpeed, Math.min(maxSpeed, (P.x - P.px) / DT));
      P.vz = Math.max(-maxSpeed, Math.min(maxSpeed, (P.z - P.pz) / DT));
    }
  }
  /** 기준 부피를 현재 단면적으로 나눈다. 단면이 무너질 때의 면적 하한은 게임이 정한다. */
  static volumeHeight(body, restHeight, minArea) {
    return restHeight * body.restArea / Math.max(minArea, body.center.area);
  }
};
var CREATE_RING_XZ = SoftBody.createRingXZ;
var STEP_XZ = SoftBody.stepXZ;
var VOLUME_HEIGHT = SoftBody.volumeHeight;
export {
  CREATE_RING_XZ as createRingXZ,
  STEP_XZ as stepXZ,
  VOLUME_HEIGHT as volumeHeight
};
