var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// modules/deterministic/libm.generated.js
var libm_generated_exports = {};
__export(libm_generated_exports, {
  acos: () => acos,
  acosh: () => acosh,
  asin: () => asin,
  asinh: () => asinh,
  atan: () => atan,
  atan2: () => atan2,
  atanh: () => atanh,
  cbrt: () => cbrt,
  cos: () => cos,
  cosh: () => cosh,
  exp: () => exp,
  expm1: () => expm1,
  hypot: () => hypot,
  log: () => log,
  log10: () => log10,
  log1p: () => log1p,
  log2: () => log2,
  pow: () => pow,
  sin: () => sin,
  sinh: () => sinh,
  tan: () => tan,
  tanh: () => tanh
});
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
function withHigh(x, hi) {
  f64[0] = x;
  u32[HI] = hi;
  return f64[0];
}
var POW2 = /* @__PURE__ */ new Float64Array(2099);
POW2[1074] = 1;
for (let i = 1075; i < 2099; i++) POW2[i] = POW2[i - 1] * 2;
for (let i = 1073; i >= 0; i--) POW2[i] = POW2[i + 1] / 2;
function pow2(n) {
  return POW2[n + 1074];
}
function fromHigh(hi) {
  const e = hi >>> 20 & 2047;
  if (e === 0 || e === 2047) return fromWords(hi, 0);
  const v = (1 + (hi & 1048575) * 95367431640625e-20) * POW2[e - 1023 + 1074];
  return hi >>> 31 !== 0 ? -v : v;
}
function clearLow(x) {
  const hi = high(x);
  const e = hi >>> 20 & 2047;
  if (e === 2047) return x;
  const part = low(x) * POW2[(e === 0 ? 1 : e) - 1075 + 1074];
  if (hi >>> 31 === 0) return x - part;
  const cleared = x + part;
  return cleared === 0 ? -0 : cleared;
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
var X1P54 = 18014398509481984;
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
var T = [
  0.3333333333333341,
  0.13333333333320124,
  0.05396825397622605,
  0.021869488294859542,
  0.0088632398235993,
  0.0035920791075913124,
  0.0014562094543252903,
  5880412408202641e-19,
  2464631348184699e-19,
  7817944429395571e-20,
  7140724913826082e-20,
  -18558637485527546e-21,
  2590730518636337e-20
];
var PIO4 = 0.7853981633974483;
var PIO4_LO = 3061616997868383e-32;
function kTan(x, y, odd) {
  const hx = high(x);
  const big = (hx & 2147483647) >= 1072010280;
  const negative = hx >>> 31 !== 0;
  if (big) {
    if (negative) {
      x = -x;
      y = -y;
    }
    x = PIO4 - x + (PIO4_LO - y);
    y = 0;
  }
  const z = x * x;
  const w = z * z;
  const r0 = T[1] + w * (T[3] + w * (T[5] + w * (T[7] + w * (T[9] + w * T[11]))));
  const v0 = z * (T[2] + w * (T[4] + w * (T[6] + w * (T[8] + w * (T[10] + w * T[12])))));
  const s = z * x;
  const r = y + z * (s * (r0 + v0) + y) + s * T[0];
  const sum = x + r;
  if (big) {
    const sg = 1 - 2 * odd;
    const v2 = sg - 2 * (x + (r - sum * sum / (sum + sg)));
    return negative ? -v2 : v2;
  }
  if (odd === 0) return sum;
  const w0 = clearLow(sum);
  const v = r - (w0 - x);
  const a = -1 / sum;
  const a0 = clearLow(a);
  return a0 + a * (1 + a0 * w0 + a0 * v);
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
function tan(x) {
  x = +x;
  const ix = high(x) & 2147483647;
  if (ix <= 1072243195) {
    if (ix < 1044381696) return x;
    return kTan(x, 0, 0);
  }
  if (ix >= 2146435072) return x - x;
  const n = remPio2(x);
  return kTan(REM[0], REM[1], n & 1);
}
var PIO2_HI = 1.5707963267948966;
var PIO2_LO = 6123233995736766e-32;
var PS0 = 0.16666666666666666;
var PS1 = -0.3255658186224009;
var PS2 = 0.20121253213486293;
var PS3 = -0.04005553450067941;
var PS4 = 7915349942898145e-19;
var PS5 = 3479331075960212e-20;
var QS1 = -2.403394911734414;
var QS2 = 2.0209457602335057;
var QS3 = -0.6882839716054533;
var QS4 = 0.07703815055590194;
var X1P_120 = fromWords(946864128, 0);
function arcR(z) {
  return z * (PS0 + z * (PS1 + z * (PS2 + z * (PS3 + z * (PS4 + z * PS5))))) / (1 + z * (QS1 + z * (QS2 + z * (QS3 + z * QS4))));
}
function asin(x) {
  x = +x;
  const hx = high(x);
  const ix = hx & 2147483647;
  if (ix >= 1072693248) {
    if ((ix - 1072693248 | low(x)) === 0) return x * PIO2_HI + X1P_120;
    return 0 / (x - x);
  }
  if (ix < 1071644672) {
    if (ix >= 1048576 && ix < 1045430272) return x;
    return x + x * arcR(x * x);
  }
  const z = (1 - Math.abs(x)) * 0.5;
  const s = Math.sqrt(z);
  const r = arcR(z);
  let y;
  if (ix >= 1072640819) y = PIO2_HI - (2 * (s + s * r) - PIO2_LO);
  else {
    const f = clearLow(s);
    const c = (z - f * f) / (s + f);
    y = 0.5 * PIO2_HI - (2 * s * r - (PIO2_LO - 2 * c) - (0.5 * PIO2_HI - 2 * f));
  }
  return hx >>> 31 !== 0 ? -y : y;
}
function acos(x) {
  x = +x;
  const hx = high(x);
  const ix = hx & 2147483647;
  if (ix >= 1072693248) {
    if ((ix - 1072693248 | low(x)) === 0) return hx >>> 31 !== 0 ? 2 * PIO2_HI + X1P_120 : 0;
    return 0 / (x - x);
  }
  if (ix < 1071644672) {
    if (ix <= 1012924416) return PIO2_HI + X1P_120;
    return PIO2_HI - (x - (PIO2_LO - x * arcR(x * x)));
  }
  if (hx >>> 31 !== 0) {
    const z2 = (1 + x) * 0.5;
    const s2 = Math.sqrt(z2);
    const w = arcR(z2) * s2 - PIO2_LO;
    return 2 * (PIO2_HI - (s2 + w));
  }
  const z = (1 - x) * 0.5;
  const s = Math.sqrt(z);
  const df = clearLow(s);
  const c = (z - df * df) / (s + df);
  return 2 * (df + (arcR(z) * s + c));
}
var ATANHI = [
  0.4636476090008061,
  0.7853981633974483,
  0.982793723247329,
  1.5707963267948966
];
var ATANLO = [
  22698777452961687e-33,
  3061616997868383e-32,
  13903311031230998e-33,
  6123233995736766e-32
];
var AT = [
  0.3333333333333293,
  -0.19999999999876483,
  0.14285714272503466,
  -0.11111110405462356,
  0.09090887133436507,
  -0.0769187620504483,
  0.06661073137387531,
  -0.058335701337905735,
  0.049768779946159324,
  -0.036531572744216916,
  0.016285820115365782
];
function atan(x) {
  x = +x;
  const hx = high(x);
  const negative = hx >>> 31 !== 0;
  const ix = hx & 2147483647;
  if (ix >= 1141899264) {
    if (x !== x) return x;
    return negative ? -ATANHI[3] : ATANHI[3];
  }
  let id;
  if (ix < 1071382528) {
    if (ix < 1044381696) return x;
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 1072889856) {
      if (ix < 1072037888) {
        id = 0;
        x = (2 * x - 1) / (2 + x);
      } else {
        id = 1;
        x = (x - 1) / (x + 1);
      }
    } else if (ix < 1073971200) {
      id = 2;
      x = (x - 1.5) / (1 + 1.5 * x);
    } else {
      id = 3;
      x = -1 / x;
    }
  }
  const z = x * x;
  const w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  if (id < 0) return x - x * (s1 + s2);
  const y = ATANHI[id] - (x * (s1 + s2) - ATANLO[id] - x);
  return negative ? -y : y;
}
var PI = 3.141592653589793;
var PI_LO = 12246467991473532e-32;
function atan2(y, x) {
  y = +y;
  x = +x;
  if (x !== x || y !== y) return x + y;
  let ix = high(x);
  const lx = low(x);
  let iy = high(y);
  const ly = low(y);
  if ((ix - 1072693248 >>> 0 | lx) === 0) return atan(y);
  const m = iy >>> 31 & 1 | ix >>> 30 & 2;
  ix &= 2147483647;
  iy &= 2147483647;
  if ((iy | ly) === 0) {
    if (m < 2) return y;
    return m === 2 ? PI : -3.141592653589793;
  }
  if ((ix | lx) === 0) return m & 1 ? -3.141592653589793 / 2 : PI / 2;
  if (ix === 2146435072) {
    if (iy === 2146435072) switch (m) {
      case 0:
        return PI / 4;
      case 1:
        return -3.141592653589793 / 4;
      case 2:
        return 3 * PI / 4;
      default:
        return -3 * PI / 4;
    }
    switch (m) {
      case 0:
        return 0;
      case 1:
        return -0;
      case 2:
        return PI;
      default:
        return -3.141592653589793;
    }
  }
  if (ix + (64 << 20) < iy || iy === 2146435072) return m & 1 ? -3.141592653589793 / 2 : PI / 2;
  const z = m & 2 && iy + (64 << 20) < ix ? 0 : atan(Math.abs(y / x));
  switch (m) {
    case 0:
      return z;
    case 1:
      return -z;
    case 2:
      return PI - (z - PI_LO);
    default:
      return z - PI_LO - PI;
  }
}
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
var O_THRESHOLD = 709.782712893384;
var Q1 = -0.03333333333333313;
var Q2 = 0.0015873015872548146;
var Q3 = -793650757867488e-19;
var Q4 = 4008217827329362e-21;
var Q5 = -20109921818362437e-23;
function expm1(x) {
  x = +x;
  const hx0 = high(x);
  const hx = hx0 & 2147483647;
  const sign = hx0 >>> 31;
  if (hx >= 1078159482) {
    if (x !== x) return x;
    if (sign !== 0) return -1;
    if (x > O_THRESHOLD) return x * X1P1023;
  }
  let c;
  let k;
  if (hx > 1071001154) {
    let hi;
    let lo;
    if (hx < 1072734898) {
      if (sign === 0) {
        hi = x - LN2_HI;
        lo = LN2_LO;
        k = 1;
      } else {
        hi = x + LN2_HI;
        lo = -19082149292705877e-26;
        k = -1;
      }
    } else {
      k = INVLN2 * x + (sign !== 0 ? -0.5 : 0.5) | 0;
      hi = x - k * LN2_HI;
      lo = k * LN2_LO;
    }
    x = hi - lo;
    c = hi - x - lo;
  } else if (hx < 1016070144) return x;
  else {
    c = 0;
    k = 0;
  }
  const hfx = 0.5 * x;
  const hxs = x * hfx;
  const r1 = 1 + hxs * (Q1 + hxs * (Q2 + hxs * (Q3 + hxs * (Q4 + hxs * Q5))));
  const t = 3 - r1 * hfx;
  let e = hxs * ((r1 - t) / (6 - x * t));
  if (k === 0) return x - (x * e - hxs);
  e = x * (e - c) - c;
  e -= hxs;
  if (k === -1) return 0.5 * (x - e) - 0.5;
  if (k === 1) {
    if (x < -0.25) return -2 * (e - (x + 0.5));
    return 1 + 2 * (x - e);
  }
  const twopk = pow2(k);
  if (k < 0 || k > 56) {
    let y = x - e + 1;
    y = k === 1024 ? y * 2 * X1P1023 : y * twopk;
    return y - 1;
  }
  const uf = pow2(-k);
  return k < 20 ? (x - e + (1 - uf)) * twopk : (x - (e + uf) + 1) * twopk;
}
var LG1 = 0.6666666666666735;
var LG2 = 0.3999999999940942;
var LG3 = 0.2857142874366239;
var LG4 = 0.22222198432149784;
var LG5 = 0.1818357216161805;
var LG6 = 0.15313837699209373;
var LG7 = 0.14798198605116586;
var LOG = /* @__PURE__ */ new Float64Array(2);
function logReduce(x) {
  let k = 0;
  let hx = high(x);
  if (hx < 1048576) {
    k -= 54;
    x *= X1P54;
    hx = high(x);
  }
  const shift = (hx + 614242 >>> 20) - 1023;
  LOG[0] = x * pow2(-shift) - 1;
  return k + shift;
}
function logSpecial(x) {
  return !(x > 0 && x < Infinity) || x === 1;
}
function logOfSpecial(x) {
  if (x !== x || x === Infinity) return x;
  if (x === 0) return -Infinity;
  if (x < 0) return NaN;
  return 0;
}
function log(x) {
  x = +x;
  if (logSpecial(x)) return logOfSpecial(x);
  const k = logReduce(x);
  const f = LOG[0];
  const hfsq = 0.5 * f * f;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  return s * (hfsq + (z * (LG1 + w * (LG3 + w * (LG5 + w * LG7))) + t1)) + k * LN2_LO - hfsq + f + k * LN2_HI;
}
function log1p(x) {
  x = +x;
  const hx = high(x);
  let k = 1;
  let c = 0;
  let f = 0;
  if (hx < 1071284858 || hx >>> 31 !== 0) {
    if (hx >= 3220176896) {
      if (x === -1) return -Infinity;
      return NaN;
    }
    if (hx << 1 >>> 0 < 2034237440) return x;
    if (hx <= 3218259652) {
      k = 0;
      f = x;
    }
  } else if (hx >= 2146435072) return x;
  if (k > 0) {
    const u = 1 + x;
    k = (high(u) + 614242 >>> 20) - 1023;
    if (k < 54) {
      c = k >= 2 ? 1 - (u - x) : x - (u - 1);
      c /= u;
    }
    f = u * pow2(-k) - 1;
  }
  const hfsq = 0.5 * f * f;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  return s * (hfsq + (z * (LG1 + w * (LG3 + w * (LG5 + w * LG7))) + t1)) + (k * LN2_LO + c) - hfsq + f + k * LN2_HI;
}
function logSplit(f) {
  const hfsq = 0.5 * f * f;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const r = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7))) + t1;
  const hi = clearLow(f - hfsq);
  LOG[0] = hi;
  LOG[1] = f - hi - hfsq + s * (hfsq + r);
}
var IVLN2HI = 1.4426950407214463;
var IVLN2LO = 16751713164886512e-26;
function log2(x) {
  x = +x;
  if (logSpecial(x)) return logOfSpecial(x);
  const k = logReduce(x);
  logSplit(LOG[0]);
  const hi = LOG[0];
  const lo = LOG[1];
  let valHi = hi * IVLN2HI;
  let valLo = (lo + hi) * IVLN2LO + lo * IVLN2HI;
  const w = k + valHi;
  valLo += k - w + valHi;
  valHi = w;
  return valLo + valHi;
}
var IVLN10HI = 0.4342944818781689;
var IVLN10LO = 25082946711645275e-27;
var LOG10_2HI = 0.30102999566361177;
var LOG10_2LO = 3694239077158931e-28;
function log10(x) {
  x = +x;
  if (logSpecial(x)) return logOfSpecial(x);
  const k = logReduce(x);
  logSplit(LOG[0]);
  const hi = LOG[0];
  const lo = LOG[1];
  let valHi = hi * IVLN10HI;
  const y = k * LOG10_2HI;
  let valLo = k * LOG10_2LO + (lo + hi) * IVLN10LO + lo * IVLN10HI;
  const w = y + valHi;
  valLo += y - w + valHi;
  valHi = w;
  return valLo + valHi;
}
var BP = [1, 1.5];
var DP_H = [0, 0.5849624872207642];
var DP_L = [0, 1350039202129749e-23];
var TWO53 = 9007199254740992;
var HUGE = 1e300;
var TINY = 1e-300;
var L1 = 0.5999999999999946;
var L2 = 0.4285714285785502;
var L3 = 0.33333332981837743;
var L4 = 0.272728123808534;
var L5 = 0.23066074577556175;
var L6 = 0.20697501780033842;
var LG2_ = 0.6931471805599453;
var LG2_H = 0.6931471824645996;
var LG2_L = -1904654299957768e-24;
var OVT = 8008566259537294e-32;
var CP = 0.9617966939259756;
var CP_H = 0.9617967009544373;
var CP_L = -7028461650952758e-24;
var IVLN2 = 1.4426950408889634;
var IVLN2_H = 1.4426950216293335;
var IVLN2_L = 19259629911266175e-24;
function pow(x, y) {
  x = +x;
  y = +y;
  if (y !== y) return NaN;
  if (y === 0) return 1;
  if (x !== x) return NaN;
  if ((x === 1 || x === -1) && (y === Infinity || y === -Infinity)) return NaN;
  const hx = high(x) | 0;
  const lx = low(x);
  const hy = high(y) | 0;
  const ly = low(y);
  let ix = hx & 2147483647;
  const iy = hy & 2147483647;
  if (hx === 1072693248 && lx === 0) return 1;
  let yisint = 0;
  if (hx < 0) {
    if (iy >= 1128267776) yisint = 2;
    else if (iy >= 1072693248) {
      const k2 = (iy >> 20) - 1023;
      if (k2 > 20) {
        const j2 = ly >>> 52 - k2 | 0;
        if (j2 << 52 - k2 === (ly | 0)) yisint = 2 - (j2 & 1);
      } else if (ly === 0) {
        const j2 = iy >> 20 - k2;
        if (j2 << 20 - k2 === iy) yisint = 2 - (j2 & 1);
      }
    }
  }
  if (ly === 0) {
    if (iy === 2146435072) {
      if (ix >= 1072693248) return hy >= 0 ? y : 0;
      return hy >= 0 ? 0 : -y;
    }
    if (iy === 1072693248) return hy >= 0 ? x : 1 / x;
    if (hy === 1073741824) return x * x;
    if (hy === 1071644672 && hx >= 0) return Math.sqrt(x);
  }
  let ax = Math.abs(x);
  if (lx === 0 && (ix === 2146435072 || ix === 0 || ix === 1072693248)) {
    let z2 = ax;
    if (hy < 0) z2 = 1 / z2;
    if (hx < 0) {
      if ((ix - 1072693248 | yisint) === 0) z2 = NaN;
      else if (yisint === 1) z2 = -z2;
    }
    return z2;
  }
  let s = 1;
  if (hx < 0) {
    if (yisint === 0) return NaN;
    if (yisint === 1) s = -1;
  }
  let t1;
  let t2;
  if (iy > 1105199104) {
    if (iy > 1139802112) {
      if (ix <= 1072693247) return hy < 0 ? HUGE * HUGE : TINY * TINY;
      if (ix >= 1072693248) return hy > 0 ? HUGE * HUGE : TINY * TINY;
    }
    if (ix < 1072693247) return hy < 0 ? s * HUGE * HUGE : s * TINY * TINY;
    if (ix > 1072693248) return hy > 0 ? s * HUGE * HUGE : s * TINY * TINY;
    const t3 = ax - 1;
    const w2 = t3 * t3 * (0.5 - t3 * (0.3333333333333333 - t3 * 0.25));
    const u2 = IVLN2_H * t3;
    const v2 = t3 * IVLN2_L - w2 * IVLN2;
    t1 = clearLow(u2 + v2);
    t2 = v2 - (t1 - u2);
  } else {
    let n2 = 0;
    if (ix < 1048576) {
      ax *= TWO53;
      n2 -= 53;
      ix = high(ax) | 0;
    }
    let shift = (ix >> 20) - 1023;
    n2 += shift;
    const j2 = ix & 1048575;
    let k2;
    ix = j2 | 1072693248;
    if (j2 <= 235662) k2 = 0;
    else if (j2 < 767610) k2 = 1;
    else {
      k2 = 0;
      n2 += 1;
      shift += 1;
      ix -= 1048576;
    }
    ax *= pow2(-shift);
    const u2 = ax - BP[k2];
    const v2 = 1 / (ax + BP[k2]);
    const ss = u2 * v2;
    const sh = clearLow(ss);
    let th = fromHigh((ix >>> 1 | 536870912) + 524288 + (k2 << 18) >>> 0);
    let tl = ax - (th - BP[k2]);
    const sl = v2 * (u2 - sh * th - sh * tl);
    let s2 = ss * ss;
    let r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += sl * (sh + ss);
    s2 = sh * sh;
    th = clearLow(3 + s2 + r);
    tl = r - (th - 3 - s2);
    const u22 = sh * th;
    const v22 = sl * th + tl * ss;
    const ph2 = clearLow(u22 + v22);
    const pl2 = v22 - (ph2 - u22);
    const zh = CP_H * ph2;
    const zl = CP_L * ph2 + pl2 * CP + DP_L[k2];
    const t3 = n2;
    t1 = clearLow(zh + zl + DP_H[k2] + t3);
    t2 = zl - (t1 - t3 - DP_H[k2] - zh);
  }
  const y1 = clearLow(y);
  const pl = (y - y1) * t1 + y * t2;
  let ph = y1 * t1;
  let z = pl + ph;
  let j = high(z) | 0;
  const i = low(z) | 0;
  if (j >= 1083179008) {
    if ((j - 1083179008 | i) !== 0) return s * HUGE * HUGE;
    if (pl + OVT > z - ph) return s * HUGE * HUGE;
  } else if ((j & 2147483647) >= 1083231232) {
    if (((j >>> 0) - 3230714880 | i) !== 0) return s * TINY * TINY;
    if (pl <= z - ph) return s * TINY * TINY;
  }
  const i2 = j & 2147483647;
  let k = (i2 >> 20) - 1023;
  let n = 0;
  if (i2 > 1071644672) {
    n = j + (1048576 >> k + 1);
    k = ((n & 2147483647) >> 20) - 1023;
    const t3 = fromHigh((n & ~(1048575 >> k)) >>> 0);
    n = (n & 1048575 | 1048576) >> 20 - k;
    if (j < 0) n = -n;
    ph -= t3;
  }
  const t = clearLow(pl + ph);
  const u = t * LG2_H;
  const v = (pl - (t - ph)) * LG2_ + t * LG2_L;
  z = u + v;
  const w = v - (z - u);
  const tt = z * z;
  const tt1 = z - tt * (P1 + tt * (P2 + tt * (P3 + tt * (P4 + tt * P5))));
  z = 1 - (z * tt1 / (tt1 - 2) - (w + z * w) - z);
  return s * scalbn(z, n);
}
var B1 = 715094163;
var B2 = 696219795;
var CB_C = 0.5428571428571428;
var CB_D = -0.7053061224489796;
var CB_E = 1.4142857142857144;
var CB_F = 1.6071428571428572;
var CB_G = 0.35714285714285715;
function cbrt(x) {
  x = +x;
  let hx = high(x);
  const sign = hx & 2147483648;
  hx &= 2147483647;
  if (hx >= 2146435072) return x + x;
  if ((hx | low(x)) === 0) return x;
  x = Math.abs(x);
  let t;
  if (hx < 1048576) {
    t = X1P54 * x;
    t = withHigh(t, Math.floor(high(t) / 3) + B2);
  } else t = fromHigh(Math.floor(hx / 3) + B1);
  let r = t * t / x;
  let s = CB_C + r * t;
  t *= CB_G + CB_F / (s + CB_E + CB_D / s);
  t = fromHigh(high(t) + 1);
  s = t * t;
  r = x / s;
  const w = t + t;
  r = (r - t) / (w + r);
  t = t + t * r;
  return sign !== 0 ? -t : t;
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
function expo2(x) {
  return exp(x - KLN2) * EXPO2_SCALE * EXPO2_SCALE;
}
function sinh(x) {
  x = +x;
  const h = high(x) >>> 31 !== 0 ? -0.5 : 0.5;
  const absx = Math.abs(x);
  const w = high(absx);
  if (w < 1082535490) {
    const t = expm1(absx);
    if (w < 1072693248) {
      if (w < 1072693248 - (26 << 20)) return x;
      return h * (2 * t - t * t / (t + 1));
    }
    return h * (t + t / (t + 1));
  }
  return 2 * h * expo2(absx);
}
function cosh(x) {
  x = Math.abs(+x);
  const w = high(x);
  if (w < 1072049730) {
    if (w < 1072693248 - (26 << 20)) return 1;
    const t = expm1(x);
    return 1 + t * t / (2 * (1 + t));
  }
  if (w < 1082535490) {
    const t = exp(x);
    return 0.5 * (t + 1 / t);
  }
  return expo2(x);
}
function tanh(x) {
  x = +x;
  const jx = high(x);
  const ix = jx & 2147483647;
  const negative = jx >>> 31 !== 0;
  if (ix >= 2146435072) return negative ? 1 / x - 1 : 1 / x + 1;
  let z;
  if (ix < 1077280768) {
    if (ix < 1015021568) return x * (1 + x);
    if (ix >= 1072693248) z = 1 - 2 / (expm1(2 * Math.abs(x)) + 2);
    else {
      const t = expm1(-2 * Math.abs(x));
      z = -t / (t + 2);
    }
  } else z = 1;
  return negative ? -z : z;
}
var LN2 = 0.6931471805599453;
function asinh(x) {
  x = +x;
  const hx = high(x);
  const e = hx >>> 20 & 2047;
  const negative = hx >>> 31 !== 0;
  x = Math.abs(x);
  if (e >= 1049) x = log(x) + LN2;
  else if (e >= 1024) x = log(2 * x + 1 / (Math.sqrt(x * x + 1) + x));
  else if (e >= 997) x = log1p(x + x * x / (Math.sqrt(x * x + 1) + 1));
  return negative ? -x : x;
}
function acosh(x) {
  x = +x;
  const e = high(x) >>> 20 & 2047;
  if (e < 1024) return log1p(x - 1 + Math.sqrt((x - 1) * (x - 1) + 2 * (x - 1)));
  if (e < 1049) return log(2 * x - 1 / (x + Math.sqrt(x * x - 1)));
  return log(x) + LN2;
}
function atanh(x) {
  x = +x;
  const hx = high(x);
  const e = hx >>> 20 & 2047;
  const negative = hx >>> 31 !== 0;
  let y = Math.abs(x);
  if (e < 1022) {
    if (e >= 991) y = 0.5 * log1p(2 * y + 2 * y * y / (1 - y));
  } else y = 0.5 * log1p(2 * (y / (1 - y)));
  return negative ? -y : y;
}

// modules/deterministic/math.js
var DETERMINISTIC_MATH_VERSION = "1";
var DETERMINISTIC_MATH = Object.freeze({
  E: Math.E,
  LN10: Math.LN10,
  LN2: Math.LN2,
  LOG10E: Math.LOG10E,
  LOG2E: Math.LOG2E,
  PI: Math.PI,
  SQRT1_2: Math.SQRT1_2,
  SQRT2: Math.SQRT2,
  abs: Math.abs,
  ceil: Math.ceil,
  clz32: Math.clz32,
  floor: Math.floor,
  fround: Math.fround,
  imul: Math.imul,
  max: Math.max,
  min: Math.min,
  round: Math.round,
  sign: Math.sign,
  sqrt: Math.sqrt,
  trunc: Math.trunc,
  ...libm_generated_exports
});

// modules/deterministic/cow-component.js
var NUMERIC_ARRAYS = /* @__PURE__ */ new Set([
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array
]);
function createCowComponent(options, ...args) {
  return new CowComponent().open(options, ...args);
}
var CowComponent = class {
  #capacity;
  #width;
  #blockSize;
  #arrayType;
  #byteLength;
  #owner;
  #blocks;
  #tables;
  #copiedBlocks;
  #copiedBytes;
  open({ capacity, width = 1, blockSize = 32, ArrayType: arrayType = Float64Array }) {
    const OWNER = this;
    this.#capacity = capacity;
    this.#width = width;
    this.#blockSize = blockSize;
    this.#arrayType = arrayType;
    if (!NUMERIC_ARRAYS.has(this.#arrayType)) {
      throw new TypeError("ArrayType must be a numeric TypedArray constructor");
    }
    this.#byteLength = this.#capacity * this.#width * this.#arrayType.BYTES_PER_ELEMENT;
    for (const SIZE of [this.#capacity, this.#width, this.#blockSize, this.#byteLength]) {
      if (!Number.isSafeInteger(SIZE) || SIZE < 1) {
        throw new RangeError("Component dimensions and byte length must be positive safe integers");
      }
    }
    this.#owner = {};
    this.#blocks = Array.from({ length: Math.ceil(this.#capacity / this.#blockSize) }, (_unused, index) => ({
      owner: this.#owner,
      values: new this.#arrayType(
        Math.min(this.#blockSize, this.#capacity - index * this.#blockSize) * this.#width
      )
    }));
    this.#tables = /* @__PURE__ */ new WeakMap();
    this.#copiedBlocks = 0;
    this.#copiedBytes = 0;
    return {
      byteLength: this.#byteLength,
      /** 현재 슬롯의 숫자 하나를 읽습니다. */
      get: this.#get,
      /** 최초 쓰기에만 복사합니다. 값의 반올림과 범위 변환은 지정한 TypedArray 규칙을 따릅니다. */
      set: this.#set,
      /** 이 인스턴스에서만 유효한 불변 핸들입니다. 전송에는 copyValues를 사용하세요. */
      snapshot: this.#snapshot,
      /** 복원 직후의 첫 쓰기도 새 분기입니다. 같은 핸들로 여러 번 재실행할 수 있습니다. */
      restore: this.#restore,
      /** 합류 요청 등에서 보관 중인 시점의 전체 값을 슬롯 순으로 독립 복사합니다. */
      copyValues: this.#copyValues,
      /** 누적 COW 복사량입니다. 참조 표와 전송용 복사는 제외하며 롤백해도 감소하지 않습니다. */
      get copiedBlocks() {
        return OWNER.#copiedBlocks;
      },
      get copiedBytes() {
        return OWNER.#copiedBytes;
      }
    };
  }
  #saved(handle) {
    const TABLE = this.#tables.get(handle);
    if (!TABLE) {
      throw new TypeError("Expected a snapshot from this component");
    }
    return TABLE;
  }
  #offset(id, field) {
    if (!Number.isInteger(id) || id < 0 || id >= this.#capacity || !Number.isInteger(field) || field < 0 || field >= this.#width) {
      throw new RangeError("Component slot or field out of range");
    }
    return id % this.#blockSize * this.#width + field;
  }
  #get = (id, field = 0) => {
    const OFFSET = this.#offset(id, field);
    return this.#blocks[Math.floor(id / this.#blockSize)].values[OFFSET];
  };
  #set = (id, field, value) => {
    const OFFSET = this.#offset(id, field);
    if (typeof value !== "number") {
      throw new TypeError("Component value must be a number");
    }
    const INDEX = Math.floor(id / this.#blockSize);
    if (!this.#owner) {
      this.#blocks = this.#blocks.slice();
      this.#owner = {};
    }
    let block = this.#blocks[INDEX];
    if (block.owner !== this.#owner) {
      block = { owner: this.#owner, values: block.values.slice() };
      this.#blocks[INDEX] = block;
      this.#copiedBlocks++;
      this.#copiedBytes += block.values.byteLength;
    }
    block.values[OFFSET] = value;
  };
  #snapshot = () => {
    const HANDLE = Object.freeze({});
    this.#tables.set(HANDLE, this.#blocks);
    this.#owner = null;
    return HANDLE;
  };
  #restore = (handle) => {
    this.#blocks = this.#saved(handle);
    this.#owner = null;
  };
  #copyValues = (handle) => {
    const RESULT = new this.#arrayType(this.#capacity * this.#width);
    let start = 0;
    for (const BLOCK of this.#saved(handle)) {
      RESULT.set(BLOCK.values, start);
      start += BLOCK.values.length;
    }
    return RESULT;
  };
};

// modules/deterministic/utilities.js
var DeterministicPrimitives = class _DeterministicPrimitives {
  static nowMs() {
    return globalThis.performance?.now() ?? Date.now();
  }
  static compareIds(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  static integer(value, name, min = 0, max = 4294967295) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(name);
    }
    return value;
  }
  static bytes(value, name = "bytes") {
    if (value instanceof Uint8Array) {
      return value;
    }
    if (value instanceof ArrayBuffer) {
      return new Uint8Array(value);
    }
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    throw new TypeError(`${name} must be Uint8Array or ArrayBuffer`);
  }
  static equalBytes(a, b) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }
  /** 문자열 ID 배열을 원소끼리 비교합니다(JSON 문자열을 만들지 않음). */
  static equalIds(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }
  /** adapter.saveInto로 `buffer`를 다시 채우고 쓴 범위의 보기를 돌려줍니다(보관하려면 slice). */
  static saveSnapshot(adapter, buffer) {
    adapter.saveInto(buffer.reset());
    return buffer.view();
  }
  static hashBytes(value, seed = 2166136261) {
    let h = seed >>> 0;
    const DATA = _DeterministicPrimitives.bytes(value);
    for (let i = 0; i < DATA.length; i++) {
      h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
    }
    return h;
  }
  static statelessRandom(seed, eventId) {
    let x = (seed ^ Math.imul(_DeterministicPrimitives.integer(eventId, "eventId"), 2654435769)) >>> 0;
    x = Math.imul(x ^ x >>> 16, 2246822507);
    x = Math.imul(x ^ x >>> 13, 3266489909);
    return (x ^ x >>> 16) >>> 0;
  }
  static signed(x) {
    return _DeterministicPrimitives.integer(x, "fixed-point result", -2147483648, 2147483647);
  }
};
var NOW_MS = DeterministicPrimitives.nowMs;
var COMPARE_IDS = DeterministicPrimitives.compareIds;
var INTEGER = DeterministicPrimitives.integer;
var BYTES = DeterministicPrimitives.bytes;
var EQUAL_BYTES = DeterministicPrimitives.equalBytes;
var EQUAL_IDS = DeterministicPrimitives.equalIds;
var SAVE_SNAPSHOT = DeterministicPrimitives.saveSnapshot;
var HASH_BYTES = DeterministicPrimitives.hashBytes;
var STATELESS_RANDOM = DeterministicPrimitives.statelessRandom;
var ByteBuffer = class {
  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(DeterministicPrimitives.integer(capacity, "capacity", 1, 2147483647));
    this.length = 0;
  }
  reset() {
    this.length = 0;
    return this;
  }
  /** 뒤에 `size` bytes를 쓸 자리를 확보하고 쓰기 시작 위치를 돌려줍니다. 길이는 쓰는 쪽이 늘립니다. */
  reserve(size) {
    const END = this.length + size;
    if (END > this.bytes.length) {
      const NEXT = new Uint8Array(Math.max(END, this.bytes.length * 2));
      NEXT.set(this.bytes.subarray(0, this.length));
      this.bytes = NEXT;
    }
    return this.length;
  }
  write(data) {
    const DATA = DeterministicPrimitives.bytes(data);
    const AT2 = this.reserve(DATA.length);
    this.bytes.set(DATA, AT2);
    this.length += DATA.length;
    return this;
  }
  /** 쓴 범위의 보기. 다음 reset·write 전까지만 유효합니다. */
  view() {
    return this.bytes.subarray(0, this.length);
  }
  /** 쓴 범위의 독립 복사본. */
  copy() {
    return this.bytes.slice(0, this.length);
  }
  /**
   * 쓴 범위를 소유권째 넘기고 버퍼는 같은 크기의 새 공간으로 바꿉니다(복사 없음).
   * 남는 공간이 쓴 길이의 1/8보다 크면 보관 메모리를 아끼려고 copy()와 같이 복사합니다.
   */
  take() {
    const LENGTH = this.length;
    this.length = 0;
    if (this.bytes.length - LENGTH > LENGTH >> 3) {
      return this.bytes.slice(0, LENGTH);
    }
    const TAKEN = this.bytes.subarray(0, LENGTH);
    this.bytes = new Uint8Array(this.bytes.length);
    return TAKEN;
  }
};
var SeededPRNG = class {
  constructor(seed = 1) {
    this.state = DeterministicPrimitives.integer(seed, "seed") >>> 0;
  }
  nextUint32() {
    this.state = this.state + 1831565813 >>> 0;
    let t = this.state;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return (t ^ t >>> 14) >>> 0;
  }
  nextInt(bound) {
    DeterministicPrimitives.integer(bound, "bound", 1, 4294967296);
    const LIMIT = Math.floor(4294967296 / bound) * bound;
    let x;
    do {
      x = this.nextUint32();
    } while (x >= LIMIT);
    return x % bound;
  }
};
var FIXED_POINT = Object.freeze({
  scale: 1024,
  fromNumber: (x) => DeterministicPrimitives.signed(Math.round(x * 1024)),
  toNumber: (x) => DeterministicPrimitives.signed(x) / 1024,
  add: (a, b) => DeterministicPrimitives.signed(DeterministicPrimitives.signed(a) + DeterministicPrimitives.signed(b)),
  sub: (a, b) => DeterministicPrimitives.signed(DeterministicPrimitives.signed(a) - DeterministicPrimitives.signed(b)),
  mul: (a, b) => {
    DeterministicPrimitives.signed(a);
    DeterministicPrimitives.signed(b);
    const PRODUCT = a * b;
    if (Number.isSafeInteger(PRODUCT)) {
      return DeterministicPrimitives.signed(Math.trunc(PRODUCT / 1024) || 0);
    }
    return DeterministicPrimitives.signed(Number(BigInt(a) * BigInt(b) / 1024n));
  },
  div: (a, b) => {
    if (DeterministicPrimitives.signed(b) === 0) {
      throw new RangeError("fixed-point division by zero");
    }
    return DeterministicPrimitives.signed(Math.trunc(DeterministicPrimitives.signed(a) * 1024 / b) || 0);
  }
});

// modules/deterministic/pseudo-random-distribution.js
var PseudoRandomDistributionRules = class _PseudoRandomDistributionRules {
  static validateProbability(probability) {
    if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1 || probability > 0 && probability < MIN_POSITIVE_PROBABILITY) {
      throw new RangeError("probability must be 0 or between 0.0001 and 1");
    }
    return probability;
  }
  static meanWait(coefficient) {
    let survival = 1;
    let mean = 1;
    for (let failures = 1; survival > TAIL_CUTOFF; failures++) {
      const HAZARD = Math.min(1, failures * coefficient);
      if (HAZARD === 1) {
        break;
      }
      survival *= 1 - HAZARD;
      mean += survival;
    }
    return mean;
  }
  static coefficientFor(probability) {
    if (COEFFICIENT_CACHE.has(probability)) {
      return COEFFICIENT_CACHE.get(probability);
    }
    const TARGET_MEAN = 1 / probability;
    let low2 = 0;
    let high2 = 1;
    for (let iteration = 0; iteration < 64; iteration++) {
      const MID = (low2 + high2) / 2;
      if (_PseudoRandomDistributionRules.meanWait(MID) > TARGET_MEAN) {
        low2 = MID;
      } else {
        high2 = MID;
      }
    }
    const COEFFICIENT = (low2 + high2) / 2;
    COEFFICIENT_CACHE.set(probability, COEFFICIENT);
    return COEFFICIENT;
  }
  static createWaitDistribution(coefficient, failures) {
    const MAX_WAIT = Math.max(1, Math.ceil(1 / coefficient) - failures);
    const THRESHOLDS = [];
    const WAITS = [];
    let survival = 1;
    let cumulative = 0;
    let previousThreshold = 0;
    let terminalWait = 0;
    for (let wait = 1; wait <= MAX_WAIT; wait++) {
      const HAZARD = Math.min(1, (failures + wait) * coefficient);
      cumulative += survival * HAZARD;
      survival *= 1 - HAZARD;
      const THRESHOLD = Math.ceil(cumulative * UINT32_RANGE);
      if (THRESHOLD > previousThreshold && THRESHOLD < UINT32_RANGE) {
        THRESHOLDS.push(THRESHOLD);
        WAITS.push(wait);
      }
      if (THRESHOLD >= UINT32_RANGE || HAZARD === 1) {
        terminalWait = wait;
        break;
      }
      previousThreshold = THRESHOLD;
    }
    if (terminalWait === 0) {
      throw new RangeError("probability distribution exceeds the supported counter range");
    }
    return {
      thresholds: new Uint32Array(THRESHOLDS),
      waits: new Uint32Array(WAITS),
      terminalWait
    };
  }
  static sampleWait(distribution, rng) {
    const RANDOM = INTEGER(rng.nextUint32(), "rng.nextUint32", 0, 4294967295);
    let low2 = 0;
    let high2 = distribution.thresholds.length;
    while (low2 < high2) {
      const MID = Math.floor((low2 + high2) / 2);
      if (RANDOM < distribution.thresholds[MID]) {
        high2 = MID;
      } else {
        low2 = MID + 1;
      }
    }
    return low2 < distribution.waits.length ? distribution.waits[low2] : distribution.terminalWait;
  }
  static captureRandomState(rng) {
    const STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(rng, "state");
    if (!STATE_DESCRIPTOR || !Object.hasOwn(STATE_DESCRIPTOR, "value") || !STATE_DESCRIPTOR.writable) {
      throw new TypeError("resumable jobs require rng.state to be a writable own property");
    }
    return INTEGER(STATE_DESCRIPTOR.value, "rng.state", 0, 4294967295);
  }
  static parseDistributionState(state) {
    const STATE_KEYS = ["version", "probability", "consecutiveFailures", "pendingTrials"];
    if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).length !== STATE_KEYS.length || !STATE_KEYS.every((key) => Object.hasOwn(state, key))) {
      throw new TypeError("state must be a captured pseudo-random distribution state");
    }
    if (state.version !== 1) {
      throw new RangeError("unsupported pseudo-random distribution state version");
    }
    const PROBABILITY = _PseudoRandomDistributionRules.validateProbability(state.probability);
    const FAILURES = INTEGER(state.consecutiveFailures, "consecutiveFailures", 0, MAX_SAFE_INTEGER);
    const PENDING_TRIALS = INTEGER(state.pendingTrials, "pendingTrials", 0, MAX_SAFE_INTEGER);
    const COEFFICIENT = _PseudoRandomDistributionRules.coefficientFor(PROBABILITY);
    if ((PROBABILITY === 0 || PROBABILITY === 1) && PENDING_TRIALS !== 0 || PENDING_TRIALS > 0 && FAILURES === 0 || PROBABILITY > 0 && PROBABILITY < 1 && PENDING_TRIALS > Math.max(1, Math.ceil(1 / COEFFICIENT) - FAILURES)) {
      throw new RangeError("state contains an invalid pending wait");
    }
    const DISTRIBUTION = PROBABILITY > 0 && PROBABILITY < 1 ? _PseudoRandomDistributionRules.createWaitDistribution(COEFFICIENT, 0) : null;
    const CONDITIONED_DISTRIBUTION = PROBABILITY > 0 && PROBABILITY < 1 && FAILURES > 0 && PENDING_TRIALS === 0 ? _PseudoRandomDistributionRules.createWaitDistribution(COEFFICIENT, FAILURES) : null;
    return {
      probability: PROBABILITY,
      coefficient: COEFFICIENT,
      distribution: DISTRIBUTION,
      conditionedDistribution: CONDITIONED_DISTRIBUTION,
      failures: FAILURES,
      pendingTrials: PENDING_TRIALS
    };
  }
};
var UINT32_RANGE = 4294967296;
var MIN_POSITIVE_PROBABILITY = 1e-4;
var TAIL_CUTOFF = 1e-16;
var MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
var COEFFICIENT_CACHE = /* @__PURE__ */ new Map([
  [0, 0],
  [1, 1]
]);
var PseudoRandomDistribution = class {
  #coefficient = 0;
  #distribution = null;
  #conditionedDistribution = null;
  #failures = 0;
  #pendingTrials = 0;
  #probability = 0;
  #rng;
  #closed = false;
  #activeJob = null;
  /**
   * @param {{ probability: number; rng: { nextUint32(): number } }} options 확률은 0 또는 0.0001~1이어야 합니다.
   */
  constructor(options) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("options must be an object");
    }
    const RNG = options.rng;
    if (!RNG || typeof RNG.nextUint32 !== "function") {
      throw new TypeError("rng.nextUint32 must be a function");
    }
    this.#rng = RNG;
    this.#configureProbability(options.probability);
  }
  get probability() {
    this.#assertOpen();
    return this.#probability;
  }
  get consecutiveFailures() {
    this.#assertOpen();
    return this.#failures;
  }
  /** 성공하면 true를 반환합니다. */
  roll() {
    return this.rollMany(1) === 1;
  }
  /**
   * 성공 사이의 실패 간격을 건너뛰며 배치의 성공 횟수를 계산합니다.
   * 처리량은 실제 표본 성공 횟수와 누적분포 조회 비용에 비례합니다.
   */
  rollMany(draws) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    INTEGER(draws, "draws", 0, MAX_SAFE_INTEGER);
    return this.#consumeTrials(draws, MAX_SAFE_INTEGER);
  }
  /** 성공 건수만 집계하고 고정 작업 단위로 진행할 수 있는 batch job을 만듭니다. */
  createRollJob(draws) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    INTEGER(draws, "draws", 0, MAX_SAFE_INTEGER);
    PseudoRandomDistributionRules.captureRandomState(this.#rng);
    return this.#createRollJobCursor({
      totalTrials: draws,
      processedTrials: 0,
      remainingTrials: draws,
      successes: 0
    });
  }
  /** snapshot의 PRD 상태, 난수 진행, 추첨 cursor와 성공 누계를 함께 복원합니다. */
  restoreRollJob(state) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    const STATE_KEYS = [
      "version",
      "totalTrials",
      "processedTrials",
      "remainingTrials",
      "successes",
      "distributionState",
      "rngState"
    ];
    if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).length !== STATE_KEYS.length || !STATE_KEYS.every((key) => Object.hasOwn(state, key))) {
      throw new TypeError("state must be a captured pseudo-random distribution job state");
    }
    if (state.version !== 1) {
      throw new RangeError("unsupported pseudo-random distribution job state version");
    }
    const TOTAL_TRIALS = INTEGER(state.totalTrials, "totalTrials", 0, MAX_SAFE_INTEGER);
    const PROCESSED_TRIALS = INTEGER(state.processedTrials, "processedTrials", 0, TOTAL_TRIALS);
    const REMAINING_TRIALS = INTEGER(state.remainingTrials, "remainingTrials", 0, TOTAL_TRIALS);
    const SUCCESSES = INTEGER(state.successes, "successes", 0, PROCESSED_TRIALS);
    if (REMAINING_TRIALS !== TOTAL_TRIALS - PROCESSED_TRIALS) {
      throw new RangeError("job state has inconsistent trial counters");
    }
    const DISTRIBUTION_STATE = PseudoRandomDistributionRules.parseDistributionState(state.distributionState);
    const RNG_STATE = INTEGER(state.rngState, "rngState", 0, 4294967295);
    PseudoRandomDistributionRules.captureRandomState(this.#rng);
    this.#rng.state = RNG_STATE;
    this.#applyDistributionState(DISTRIBUTION_STATE);
    return this.#createRollJobCursor({
      totalTrials: TOTAL_TRIALS,
      processedTrials: PROCESSED_TRIALS,
      remainingTrials: REMAINING_TRIALS,
      successes: SUCCESSES
    });
  }
  /**
   * 실패 이력을 지우지 않고 장기 평균 확률을 변경합니다.
   * 이전 확률에서 뽑아 둔 대기는 버리고 다음 추첨 때 보존된 실패 횟수에
   * 조건부인 새 대기를 표본화합니다.
   */
  setProbability(probability) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    const NEXT_PROBABILITY = PseudoRandomDistributionRules.validateProbability(probability);
    if (NEXT_PROBABILITY === this.#probability) {
      return;
    }
    this.#configureProbability(NEXT_PROBABILITY);
    this.#pendingTrials = 0;
  }
  /** PRD 상태를 저장합니다. 호출자가 소유한 RNG 상태는 별도로 저장해야 합니다. */
  capture() {
    this.#assertOpen();
    this.#assertNoActiveJob();
    return this.#captureState();
  }
  /** 저장한 PRD 상태를 복원합니다. RNG 스트림은 호출자가 별도로 복원해야 합니다. */
  restore(state) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    this.#applyDistributionState(PseudoRandomDistributionRules.parseDistributionState(state));
  }
  /** 난수 스트림을 되감지 않고 실패 이력과 표본 대기를 지웁니다. */
  reset() {
    this.#assertOpen();
    this.#assertNoActiveJob();
    this.#failures = 0;
    this.#pendingTrials = 0;
    this.#conditionedDistribution = null;
  }
  /** 인스턴스가 보유한 참조를 해제합니다. 여러 번 호출해도 안전합니다. */
  dispose() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#activeJob = null;
    this.#rng = null;
    this.#distribution = null;
    this.#conditionedDistribution = null;
    this.#pendingTrials = 0;
    this.#failures = 0;
  }
  #configureProbability(probability) {
    const NEXT_PROBABILITY = PseudoRandomDistributionRules.validateProbability(probability);
    const COEFFICIENT = PseudoRandomDistributionRules.coefficientFor(NEXT_PROBABILITY);
    const DISTRIBUTION = NEXT_PROBABILITY > 0 && NEXT_PROBABILITY < 1 ? PseudoRandomDistributionRules.createWaitDistribution(COEFFICIENT, 0) : null;
    const CONDITIONED_DISTRIBUTION = NEXT_PROBABILITY > 0 && NEXT_PROBABILITY < 1 && this.#failures > 0 ? PseudoRandomDistributionRules.createWaitDistribution(COEFFICIENT, this.#failures) : null;
    this.#probability = NEXT_PROBABILITY;
    this.#coefficient = COEFFICIENT;
    this.#distribution = DISTRIBUTION;
    this.#conditionedDistribution = CONDITIONED_DISTRIBUTION;
  }
  #sampleNextSuccessWait() {
    if (this.#failures * this.#coefficient >= 1) {
      return 1;
    }
    const DISTRIBUTION = this.#failures === 0 ? this.#distribution : this.#conditionedDistribution;
    if (!DISTRIBUTION) {
      throw new Error("conditioned wait distribution is unavailable");
    }
    const WAIT = PseudoRandomDistributionRules.sampleWait(DISTRIBUTION, this.#rng);
    if (this.#failures > 0) {
      this.#conditionedDistribution = null;
    }
    return WAIT;
  }
  #consumeTrials(draws, maxIntervals, includeProgress = false) {
    if (draws === 0) {
      return includeProgress ? { trialsConsumed: 0, successes: 0, unitsUsed: 0 } : 0;
    }
    if (this.#probability === 0) {
      this.#addFailures(draws);
      return includeProgress ? { trialsConsumed: draws, successes: 0, unitsUsed: 1 } : 0;
    }
    if (this.#probability === 1) {
      this.#failures = 0;
      this.#pendingTrials = 0;
      this.#conditionedDistribution = null;
      return includeProgress ? { trialsConsumed: draws, successes: draws, unitsUsed: 1 } : draws;
    }
    let remaining = draws;
    let successes = 0;
    let unitsUsed = 0;
    while (remaining > 0 && unitsUsed < maxIntervals) {
      unitsUsed++;
      if (this.#pendingTrials === 0) {
        this.#pendingTrials = this.#sampleNextSuccessWait();
      }
      if (this.#pendingTrials > remaining) {
        this.#pendingTrials -= remaining;
        this.#addFailures(remaining);
        remaining = 0;
        break;
      }
      remaining -= this.#pendingTrials;
      this.#pendingTrials = 0;
      this.#failures = 0;
      this.#conditionedDistribution = null;
      successes++;
    }
    return includeProgress ? { trialsConsumed: draws - remaining, successes, unitsUsed } : successes;
  }
  #createRollJobCursor(progress) {
    const TOKEN = {};
    this.#activeJob = TOKEN;
    const TOTAL_TRIALS = progress.totalTrials;
    let processedTrials = progress.processedTrials;
    let remainingTrials = progress.remainingTrials;
    let successes = progress.successes;
    let closed = false;
    let terminalStepPending = remainingTrials === 0;
    let finalState = null;
    const MAKE_STATE = () => Object.freeze({
      version: 1,
      totalTrials: TOTAL_TRIALS,
      processedTrials,
      remainingTrials,
      successes,
      distributionState: this.#captureState(),
      rngState: PseudoRandomDistributionRules.captureRandomState(this.#rng)
    });
    const ASSERT_ACTIVE = () => {
      this.#assertOpen();
      if (closed || this.#activeJob !== TOKEN) {
        throw new Error("PseudoRandomDistribution job is no longer active");
      }
    };
    const RELEASE = () => {
      if (this.#activeJob === TOKEN) {
        this.#activeJob = null;
      }
    };
    const FINISH = () => {
      RELEASE();
      finalState = MAKE_STATE();
    };
    if (remainingTrials === 0) {
      FINISH();
    }
    return Object.freeze({
      step: (maxUnits) => {
        if (closed) {
          throw new Error("PseudoRandomDistribution job is disposed");
        }
        INTEGER(maxUnits, "maxUnits", 1, MAX_SAFE_INTEGER);
        if (remainingTrials === 0) {
          const UNITS_USED = terminalStepPending ? 1 : 0;
          terminalStepPending = false;
          return Object.freeze({
            done: true,
            unitsUsed: UNITS_USED,
            processedTrials,
            remainingTrials,
            successes
          });
        }
        ASSERT_ACTIVE();
        const RESULT = this.#consumeTrials(remainingTrials, maxUnits, true);
        if (RESULT.trialsConsumed < 1 || RESULT.unitsUsed < 1) {
          throw new Error("PseudoRandomDistribution job step made no progress");
        }
        processedTrials += RESULT.trialsConsumed;
        remainingTrials -= RESULT.trialsConsumed;
        successes += RESULT.successes;
        const DONE = remainingTrials === 0;
        if (DONE) {
          terminalStepPending = false;
          FINISH();
        }
        return Object.freeze({
          done: DONE,
          unitsUsed: RESULT.unitsUsed,
          processedTrials,
          remainingTrials,
          successes
        });
      },
      capture: () => {
        if (closed) {
          throw new Error("PseudoRandomDistribution job is disposed");
        }
        if (finalState) {
          return finalState;
        }
        ASSERT_ACTIVE();
        return MAKE_STATE();
      },
      dispose: () => {
        if (closed) {
          return;
        }
        RELEASE();
        closed = true;
        finalState = null;
      },
      get done() {
        return remainingTrials === 0;
      },
      get processedTrials() {
        return processedTrials;
      },
      get remainingTrials() {
        return remainingTrials;
      },
      get successes() {
        return successes;
      }
    });
  }
  #captureState() {
    return Object.freeze({
      version: 1,
      probability: this.#probability,
      consecutiveFailures: this.#failures,
      pendingTrials: this.#pendingTrials
    });
  }
  #applyDistributionState(state) {
    this.#probability = state.probability;
    this.#coefficient = state.coefficient;
    this.#distribution = state.distribution;
    this.#conditionedDistribution = state.conditionedDistribution;
    this.#failures = state.failures;
    this.#pendingTrials = state.pendingTrials;
  }
  #addFailures(count) {
    if (count > MAX_SAFE_INTEGER - this.#failures) {
      throw new RangeError("consecutiveFailures exceeds the safe integer range");
    }
    this.#failures += count;
  }
  #assertOpen() {
    if (this.#closed) {
      throw new Error("PseudoRandomDistribution is disposed");
    }
  }
  #assertNoActiveJob() {
    if (this.#activeJob !== null) {
      throw new Error("dispose or finish the resumable job before using the PRD directly");
    }
  }
};

// modules/deterministic/value-codec.js
var ValueCodecRules = class {
  static typedKindOf(value) {
    if (!ArrayBuffer.isView(value)) {
      return -1;
    }
    for (let i = 0; i < TYPED_KINDS.length; i++) {
      if (value instanceof TYPED_KINDS[i][0]) {
        return i;
      }
    }
    return -1;
  }
  /**
   * 메모리 표현을 그대로 쓸 수 있는지 봅니다. 정수는 항상, 실수는 모두 유한하고 -0이 없을 때만(-0은 0으로 써야 함).
   * 유한하지 않은 값은 false를 돌려 요소별 경로가 같은 오류를 내게 합니다.
   */
  static bulkTyped(value, kind) {
    if (kind < FLOAT_KIND_START) {
      return true;
    }
    for (let i = 0; i < value.length; i++) {
      const ELEMENT = value[i];
      if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
        return false;
      }
    }
    return true;
  }
};
var TYPED_KINDS = [
  [Int8Array, "getInt8", "setInt8", 1],
  [Int16Array, "getInt16", "setInt16", 2],
  [Uint16Array, "getUint16", "setUint16", 2],
  [Int32Array, "getInt32", "setInt32", 4],
  [Uint32Array, "getUint32", "setUint32", 4],
  [Float32Array, "getFloat32", "setFloat32", 4],
  [Float64Array, "getFloat64", "setFloat64", 8]
];
var FLOAT_KIND_START = 5;
var SCRATCH_LIMIT = 8 * 1024 * 1024;
var LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
function createValueCodec(...args) {
  return new ValueCodec().open(...args);
}
var ValueCodec = class {
  #format;
  #maxBytes;
  #maxDepth;
  #maxEntries;
  #omitUndefined;
  #encoder;
  #decoder;
  #textScratch;
  #scratch;
  #encoding;
  #stringCache;
  #cachedStringBytes;
  open({
    format = "binary",
    maxBytes = 16 * 1024 * 1024,
    maxDepth = 128,
    maxEntries = 1e6,
    omitUndefined = false
  } = {}) {
    this.#format = format;
    this.#maxBytes = maxBytes;
    this.#maxDepth = maxDepth;
    this.#maxEntries = maxEntries;
    this.#omitUndefined = omitUndefined;
    if (!["binary", "json"].includes(this.#format)) {
      throw new TypeError("Unknown codec format");
    }
    if (typeof this.#omitUndefined !== "boolean") {
      throw new TypeError("omitUndefined must be boolean");
    }
    for (const LIMIT of [this.#maxBytes, this.#maxDepth, this.#maxEntries]) {
      if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
        throw new RangeError("Invalid codec limit");
      }
    }
    this.#encoder = new TextEncoder();
    this.#decoder = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true
    });
    this.#textScratch = new Uint8Array(0);
    this.#scratch = null;
    this.#encoding = false;
    this.#stringCache = /* @__PURE__ */ new Map();
    this.#cachedStringBytes = 0;
    return Object.freeze({
      format: this.#format,
      encode: this.#encode,
      encodeInto: this.#encodeInto,
      decode: this.#decode
    });
  }
  #keysOf(value) {
    const KEYS = Object.keys(value);
    if (this.#omitUndefined) {
      let kept = 0;
      for (let i = 0; i < KEYS.length; i++) {
        if (value[KEYS[i]] !== void 0) {
          KEYS[kept++] = KEYS[i];
        }
      }
      KEYS.length = kept;
    }
    for (let i = 1; i < KEYS.length; i++) {
      if (!(KEYS[i - 1] < KEYS[i])) {
        return KEYS.sort();
      }
    }
    return KEYS;
  }
  #decodeText(bytes) {
    if (typeof SharedArrayBuffer !== "function" || !(bytes.buffer instanceof SharedArrayBuffer)) {
      return this.#decoder.decode(bytes);
    }
    if (bytes.byteLength > SCRATCH_LIMIT) {
      return this.#decoder.decode(bytes.slice());
    }
    if (this.#textScratch.length < bytes.byteLength) {
      this.#textScratch = new Uint8Array(
        Math.min(SCRATCH_LIMIT, Math.max(bytes.byteLength, this.#textScratch.length * 2))
      );
    }
    this.#textScratch.set(bytes);
    return this.#decoder.decode(this.#textScratch.subarray(0, bytes.byteLength));
  }
  #normalize(value, depth = 0, seen = /* @__PURE__ */ new Set(), budget = {
    count: 0
  }) {
    if (depth > this.#maxDepth || ++budget.count > this.#maxEntries) {
      throw new RangeError("Value codec budget exceeded");
    }
    if (value === null || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new TypeError("Finite numbers required");
      }
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === "string") {
      if (this.#decoder.decode(this.#encoder.encode(value)) !== value) {
        throw new TypeError("Invalid Unicode string");
      }
      return value;
    }
    if (!value || typeof value !== "object" || seen.has(value)) {
      throw new TypeError("Unsupported or cyclic value");
    }
    seen.add(value);
    let result;
    if (value instanceof Uint8Array || ValueCodecRules.typedKindOf(value) >= 0) {
      if (this.#format === "json") {
        throw new TypeError("JSON codec does not support byte values");
      }
      result = value;
    } else if (Array.isArray(value)) {
      result = Array.from(value, (item) => this.#normalize(item, depth + 1, seen, budget));
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError("Plain records required");
      }
      result = {};
      for (const KEY of this.#keysOf(value)) {
        this.#normalize(KEY, depth + 1, seen, budget);
        Object.defineProperty(result, KEY, {
          value: this.#normalize(value[KEY], depth + 1, seen, budget),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
    }
    seen.delete(value);
    return result;
  }
  #stringBytes(value) {
    let data = this.#stringCache.get(value);
    if (data) {
      return data;
    }
    for (let i = 0; i < value.length; i++) {
      const C = value.charCodeAt(i);
      if (C >= 55296 && C <= 56319) {
        const NEXT = value.charCodeAt(++i);
        if (!(NEXT >= 56320 && NEXT <= 57343)) {
          throw new TypeError("Invalid Unicode string");
        }
      } else if (C >= 56320 && C <= 57343) {
        throw new TypeError("Invalid Unicode string");
      }
    }
    data = this.#encoder.encode(value);
    if (data.length <= 256 && this.#stringCache.size < 1024 && this.#cachedStringBytes + data.length <= 131072) {
      this.#stringCache.set(value, data);
      this.#cachedStringBytes += data.length;
    }
    return data;
  }
  #encode = (value) => {
    return this.#encodeTo(value, null);
  };
  #encodeInto = (value, out) => {
    if (!out || typeof out.reserve !== "function") {
      throw new TypeError("encodeInto requires a ByteBuffer");
    }
    if (this.#format === "json") {
      return out.write(this.#encodeTo(value, null));
    }
    return this.#encodeTo(value, out);
  };
  #encodeTo = (value, out) => {
    const OWNER = this;
    const OUT = out;
    if (this.#format === "json") {
      const BYTES2 = this.#encoder.encode(JSON.stringify(this.#normalize(value)));
      if (BYTES2.length > this.#maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      return BYTES2;
    }
    const NESTED = OUT ? true : this.#encoding;
    if (!OUT) {
      this.#encoding = true;
    }
    let bytes = OUT ? OUT.bytes : !NESTED && this.#scratch ? this.#scratch : new Uint8Array(Math.min(1024, this.#maxBytes));
    const START = OUT ? OUT.length : 0;
    let offset = START;
    let view = new DataView(bytes.buffer);
    let entries = 0;
    const SEEN = /* @__PURE__ */ new Set(), STRINGS = /* @__PURE__ */ new Map();
    function reserve(size) {
      if (offset - START + size > OWNER.#maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      if (offset + size > bytes.length) {
        const GROWN = Math.max(offset + size, bytes.length * 2);
        const NEXT = new Uint8Array(OUT ? GROWN : Math.min(OWNER.#maxBytes, GROWN));
        NEXT.set(bytes);
        bytes = NEXT;
        view = new DataView(bytes.buffer);
      }
    }
    function byte(n) {
      reserve(1);
      bytes[offset++] = n;
    }
    function length(n) {
      reserve(4);
      view.setUint32(offset, n, true);
      offset += 4;
    }
    function raw(data) {
      length(data.length);
      reserve(data.length);
      bytes.set(data, offset);
      offset += data.length;
    }
    function variable(n) {
      while (n >= 128) {
        byte(n % 128 + 128);
        n = Math.floor(n / 128);
      }
      byte(n);
    }
    function write(v, depth = 0) {
      if (depth > OWNER.#maxDepth || ++entries > OWNER.#maxEntries) {
        throw new RangeError("Value codec budget exceeded");
      }
      if (v === null) {
        byte(0);
      } else if (v === false) {
        byte(1);
      } else if (v === true) {
        byte(2);
      } else if (typeof v === "number") {
        if (!Number.isFinite(v)) {
          throw new TypeError("Finite numbers required");
        }
        if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) {
          byte(8);
          variable(v < 0 ? -v * 2 - 1 : v * 2);
        } else {
          byte(3);
          reserve(8);
          view.setFloat64(offset, v, true);
          offset += 8;
        }
      } else if (typeof v === "string") {
        const REF = STRINGS.get(v);
        if (REF !== void 0) {
          byte(9);
          variable(REF);
        } else {
          STRINGS.set(v, STRINGS.size);
          byte(4);
          raw(OWNER.#stringBytes(v));
        }
      } else {
        if (!v || typeof v !== "object" || SEEN.has(v)) {
          throw new TypeError("Unsupported or cyclic value");
        }
        if (v instanceof Uint8Array) {
          byte(7);
          raw(v);
          return;
        }
        const KIND = ValueCodecRules.typedKindOf(v);
        if (KIND >= 0) {
          const [, , SET, SIZE] = TYPED_KINDS[KIND];
          byte(10);
          byte(KIND);
          length(v.length);
          reserve(v.length * SIZE);
          if (LITTLE_ENDIAN && ValueCodecRules.bulkTyped(v, KIND)) {
            bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), offset);
            offset += v.byteLength;
            return;
          }
          for (let i = 0; i < v.length; i++) {
            let element = v[i];
            if (KIND >= FLOAT_KIND_START) {
              if (!Number.isFinite(element)) {
                throw new TypeError("Finite numbers required");
              }
              if (element === 0) {
                element = 0;
              }
            }
            view[SET](offset, element, true);
            offset += SIZE;
          }
          return;
        }
        SEEN.add(v);
        if (Array.isArray(v)) {
          byte(5);
          length(v.length);
          for (const ITEM of v) {
            write(ITEM, depth + 1);
          }
        } else {
          const PROTOTYPE = Object.getPrototypeOf(v);
          if (PROTOTYPE !== Object.prototype && PROTOTYPE !== null) {
            throw new TypeError("Plain records required");
          }
          byte(6);
          const KEYS = OWNER.#keysOf(v);
          length(KEYS.length);
          for (const KEY of KEYS) {
            write(KEY, depth + 1);
            write(v[KEY], depth + 1);
          }
        }
        SEEN.delete(v);
      }
    }
    try {
      byte(82);
      byte(86);
      byte(1);
      write(value);
      if (OUT) {
        OUT.bytes = bytes;
        OUT.length = offset;
        return OUT;
      }
      return bytes.slice(0, offset);
    } finally {
      if (!OUT && !NESTED) {
        this.#scratch = bytes.length <= SCRATCH_LIMIT ? bytes : null;
        this.#encoding = false;
      }
    }
  };
  #decode = (input) => {
    const OWNER = this;
    const BYTES2 = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
    if (!BYTES2 || BYTES2.length > this.#maxBytes) {
      throw new RangeError("Invalid codec bytes");
    }
    let result;
    if (this.#format === "json") {
      result = this.#normalize(JSON.parse(this.#decodeText(BYTES2)));
    } else {
      let need = function(n) {
        if (n > BYTES2.length - offset) {
          throw new RangeError("Truncated codec bytes");
        }
      }, byte = function() {
        need(1);
        return BYTES2[offset++];
      }, length = function() {
        need(4);
        const N = VIEW.getUint32(offset, true);
        offset += 4;
        return N;
      }, raw = function() {
        const N = length();
        need(N);
        const DATA = BYTES2.subarray(offset, offset + N);
        offset += N;
        return DATA;
      }, read = function(depth = 0) {
        if (depth > OWNER.#maxDepth || ++entries > OWNER.#maxEntries) {
          throw new RangeError("Value codec budget exceeded");
        }
        const TAG2 = byte();
        if (TAG2 === 0) {
          return null;
        }
        if (TAG2 === 1) {
          return false;
        }
        if (TAG2 === 2) {
          return true;
        }
        if (TAG2 === 3) {
          need(8);
          const N2 = VIEW.getFloat64(offset, true);
          offset += 8;
          if (!Number.isFinite(N2) || Object.is(N2, -0) || Number.isInteger(N2) && N2 >= -2147483648 && N2 <= 2147483647) {
            throw new TypeError("Noncanonical number");
          }
          return N2;
        }
        if (TAG2 === 8 || TAG2 === 9) {
          let n = 0;
          let scale = 1;
          let part;
          for (let i = 0; i < 5; i++) {
            part = byte();
            n += (part & 127) * scale;
            if (n > 4294967295) {
              throw new TypeError("Integer overflow");
            }
            if (part < 128) {
              if (i && part === 0) {
                throw new TypeError("Noncanonical integer");
              }
              if (TAG2 === 9) {
                if (n >= STRINGS.length) {
                  throw new TypeError("Invalid string reference");
                }
                return STRINGS[n];
              }
              return n % 2 ? -(n + 1) / 2 : n / 2;
            }
            scale *= 128;
          }
          throw new TypeError("Invalid integer");
        }
        if (TAG2 === 4) {
          const VALUE = OWNER.#decodeText(raw());
          if (STRING_SET.has(VALUE)) {
            throw new TypeError("Noncanonical repeated string");
          }
          STRING_SET.add(VALUE);
          STRINGS.push(VALUE);
          return VALUE;
        }
        if (TAG2 === 7) {
          return raw().slice();
        }
        if (TAG2 === 10) {
          const KIND = byte();
          if (KIND >= TYPED_KINDS.length) {
            throw new TypeError("Invalid typed array kind");
          }
          const [TYPE2, GET, , SIZE] = TYPED_KINDS[KIND];
          const COUNT = length();
          need(COUNT * SIZE);
          if (LITTLE_ENDIAN) {
            const START = BYTES2.byteOffset + offset;
            const ARRAY2 = new TYPE2(BYTES2.buffer.slice(START, START + COUNT * SIZE));
            if (KIND >= FLOAT_KIND_START) {
              for (let i = 0; i < COUNT; i++) {
                const ELEMENT = ARRAY2[i];
                if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
                  throw new TypeError("Noncanonical typed array number");
                }
              }
            }
            offset += COUNT * SIZE;
            return ARRAY2;
          }
          const ARRAY = new TYPE2(COUNT);
          for (let i = 0; i < COUNT; i++) {
            const ELEMENT = VIEW[GET](offset, true);
            if (KIND >= FLOAT_KIND_START && (!Number.isFinite(ELEMENT) || Object.is(ELEMENT, -0))) {
              throw new TypeError("Noncanonical typed array number");
            }
            ARRAY[i] = ELEMENT;
            offset += SIZE;
          }
          return ARRAY;
        }
        if (TAG2 !== 5 && TAG2 !== 6) {
          throw new TypeError("Invalid codec tag");
        }
        const N = length();
        if (N > OWNER.#maxEntries - entries) {
          throw new RangeError("Value codec budget exceeded");
        }
        if (TAG2 === 5) {
          const ARR = [];
          for (let i = 0; i < N; i++) {
            ARR.push(read(depth + 1));
          }
          return ARR;
        }
        const OBJ = {};
        let previous;
        for (let i = 0; i < N; i++) {
          const KEY = read(depth + 1);
          if (typeof KEY !== "string" || i && KEY <= previous) {
            throw new TypeError("Noncanonical record key");
          }
          if (KEY === "__proto__") {
            Object.defineProperty(OBJ, KEY, {
              value: read(depth + 1),
              enumerable: true,
              writable: true,
              configurable: true
            });
          } else {
            OBJ[KEY] = read(depth + 1);
          }
          previous = KEY;
        }
        return OBJ;
      };
      let offset = 0;
      let entries = 0;
      const STRINGS = [], STRING_SET = /* @__PURE__ */ new Set();
      const VIEW = new DataView(BYTES2.buffer, BYTES2.byteOffset, BYTES2.byteLength);
      if (byte() !== 82 || byte() !== 86 || byte() !== 1) {
        throw new TypeError("Invalid codec header");
      }
      result = read();
      if (offset !== BYTES2.length) {
        throw new TypeError("Trailing codec bytes");
      }
    }
    if (this.#format === "json") {
      const CANONICAL = this.#encode(result);
      if (CANONICAL.length !== BYTES2.length || CANONICAL.some((v, i) => v !== BYTES2[i])) {
        throw new TypeError("Noncanonical codec bytes");
      }
    }
    return result;
  };
};
var BINARY_CODEC = createValueCodec();
var JSON_CODEC = createValueCodec({
  format: "json"
});

// modules/_rollback-shared/replay-changes.js
var ReplayChanges = class {
  /**
   * 확정 입력이 바뀐 지점만 읽습니다. 원본이 잘리거나 손상되면 프레임을 만들기 전에 중단합니다.
   * @param {{inputChanges: Uint8Array, inputSize: number, players: unknown[], tick: number}} segment
   */
  static *replayChanges({ inputChanges, inputSize, players, tick }) {
    if (!(inputChanges instanceof Uint8Array) || !Number.isSafeInteger(inputSize) || inputSize < 0 || !Array.isArray(players) || !players.length || !Number.isSafeInteger(tick) || tick < 0) {
      throw new Error("replay segment");
    }
    let at = 0;
    let next = 0;
    while (at < inputChanges.length) {
      for (let shift = 0; ; shift += 7) {
        if (at >= inputChanges.length || shift > 49) {
          throw new Error("replay delta");
        }
        const B = inputChanges[at++];
        next += (B & 127) * 2 ** shift;
        if (B < 128) {
          break;
        }
      }
      const PLAYER = inputChanges[at++];
      if (next >= tick || PLAYER === void 0 || PLAYER >= players.length || at + inputSize > inputChanges.length) {
        throw new Error("replay input changes");
      }
      yield { tick: next, player: PLAYER, input: inputChanges.slice(at, at + inputSize) };
      at += inputSize;
    }
  }
};
var REPLAY_CHANGES = ReplayChanges.replayChanges;

// modules/_rollback-shared/protocol.js
var RollbackSharedProtocol = class _RollbackSharedProtocol {
  /** 헤더를 쓴 공유 Writer를 돌려줍니다. 본문을 쓴 뒤 바로 finish()로 꺼냅니다. tag는 헤더의 예약 u16입니다. */
  static beginPacket(type, sequence, tag = 0) {
    const W = PACKET_WRITER.reset();
    W.u32(MAGIC);
    W.u8(PROTOCOL_VERSION);
    W.u8(type);
    W.u16(tag);
    W.u32(sequence);
    return W;
  }
  static frameEqual(a, b) {
    if (!EQUAL_BYTES(a.input, b.input) || a.commands.length !== b.commands.length) {
      return false;
    }
    for (let i = 0; i < a.commands.length; i++) {
      if (a.commands[i].sequence !== b.commands[i].sequence || !EQUAL_BYTES(a.commands[i].payload, b.commands[i].payload)) {
        return false;
      }
    }
    return true;
  }
  static copyFrame(frame) {
    return {
      input: frame.input.slice(),
      commands: frame.commands.map((c) => ({
        ...c,
        payload: c.payload.slice()
      }))
    };
  }
  // Every live, recovery, replay and diagnostic execution crosses this same boundary.
  // 호출자는 매번 새 context 리터럴을 넘기므로 inputs 자리에 소유 복사본을 넣어 그대로 넘깁니다.
  // 어댑터가 받는 frame·command는 항상 새 복사본입니다(키 순서: input, commands, playerId, predicted).
  static runSimulationFrame(adapter, context) {
    const SOURCE = context.inputs, INPUTS = new Array(SOURCE.length);
    for (let i = 0; i < SOURCE.length; i++) {
      const FRAME = SOURCE[i];
      INPUTS[i] = {
        input: FRAME.input.slice(),
        commands: _RollbackSharedProtocol.copyCommands(FRAME.commands),
        playerId: FRAME.playerId,
        predicted: !!FRAME.predicted
      };
    }
    context.inputs = INPUTS;
    return adapter.step(context);
  }
  static copyCommands(commands) {
    const OUT = new Array(commands.length);
    for (let i = 0; i < commands.length; i++) {
      OUT[i] = {
        ...commands[i],
        payload: commands[i].payload.slice()
      };
    }
    return OUT;
  }
  static decodeReplayFrames({ inputChanges, commands, players, inputSize, tick }) {
    const CURRENT = players.map(() => null);
    const FRAMES = [];
    const CHANGES = REPLAY_CHANGES({ inputChanges: BYTES(inputChanges), players, inputSize, tick });
    const READ = () => CHANGES.next().value;
    let pending = READ();
    let c = 0;
    for (let t = 0; t < tick; t++) {
      while (pending && pending.tick === t) {
        CURRENT[pending.player] = pending.input;
        pending = READ();
      }
      if (CURRENT.some((x) => !x)) {
        throw new Error("replay input changes");
      }
      const INPUTS = players.map((playerId, i) => ({
        playerId,
        input: CURRENT[i],
        commands: [],
        predicted: false
      }));
      for (; c < commands.length && commands[c].tick === t; c++) {
        const { tick: OMITTED_TICK, playerId: PLAYER_ID, ...COMMAND } = commands[c];
        COMMAND.payload = BYTES(COMMAND.payload);
        INPUTS[players.indexOf(PLAYER_ID)].commands.push(COMMAND);
      }
      FRAMES.push({ tick: t, inputs: INPUTS });
    }
    if (pending || c !== commands.length) {
      throw new Error("replay input changes");
    }
    return FRAMES;
  }
};
var BEGIN_PACKET = RollbackSharedProtocol.beginPacket;
var FRAME_EQUAL = RollbackSharedProtocol.frameEqual;
var COPY_FRAME = RollbackSharedProtocol.copyFrame;
var RUN_SIMULATION_FRAME = RollbackSharedProtocol.runSimulationFrame;
var DECODE_REPLAY_FRAMES = RollbackSharedProtocol.decodeReplayFrames;
var PROTOCOL_VERSION = 3;
var CHUNK_SIZE = 16384;
var MAX_TICK = 2147483646;
var DEFAULTS = {
  mode: "rollback",
  inputScheduling: "configured",
  inputSafetyMarginMs: 8,
  inputJitterMultiplier: 2,
  tickRate: 60,
  baseInputDelayTicks: 2,
  minInputDelayTicks: 0,
  maxInputDelayTicks: 8,
  rollbackWindowTicks: 12,
  stateHistorySize: 64,
  predictionPolicy: "hold",
  stallPolicy: "wait",
  tickDriftThreshold: 2,
  pacingPolicy: "hold",
  checksumInterval: 30,
  maxCatchupSteps: 4,
  adaptiveInputDelay: true,
  heartbeatMs: 100,
  adaptationIntervalMs: 1e3,
  maxSnapshotBytes: 4 * 1024 * 1024,
  maxHistoryBytes: 64 * 1024 * 1024,
  maxReplayBytes: 64 * 1024 * 1024,
  maxCommandBytes: 2048,
  maxPendingCommands: 256,
  maxQueuedBytes: 5 * 1024 * 1024,
  recoveryTimeoutMs: 1e4,
  maxRecoveryAttempts: 3,
  peerInterruptMs: 1e3,
  peerTimeoutMs: 1e4
};
var PROFILES = Object.freeze({
  action: Object.freeze({
    ...DEFAULTS
  }),
  rts: Object.freeze({
    ...DEFAULTS,
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 12,
    rollbackWindowTicks: 6,
    stateHistorySize: 32,
    predictionPolicy: "neutral",
    checksumInterval: 20
  }),
  lockstep: Object.freeze({
    ...DEFAULTS,
    mode: "lockstep",
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 20,
    rollbackWindowTicks: 0,
    checksumInterval: 20,
    stateHistorySize: 32,
    predictionPolicy: "neutral"
  })
});
var ENCODER = new TextEncoder();
var DECODER = new TextDecoder("utf-8", {
  fatal: true
});
var MAGIC = 827015762;
var TYPE = Object.freeze({
  HELLO: 1,
  INPUT: 2,
  CLOCK: 3,
  HASH: 4,
  REQUEST: 5,
  BEGIN: 6,
  CHUNK: 7,
  INPUT_RESERVATION: 8,
  INPUT_RESERVATION_ACK: 9
});
var HEADER = 12;
var SNAP_CHUNK_BYTES = CHUNK_SIZE - HEADER - 8;
var Writer = class {
  constructor(size = CHUNK_SIZE) {
    this.data = new Uint8Array(size);
    this.view = new DataView(this.data.buffer);
    this.offset = 0;
  }
  room(n) {
    if (this.offset + n > this.data.length) {
      throw new RangeError("packet capacity");
    }
  }
  u8(n) {
    this.room(1);
    this.view.setUint8(this.offset++, n);
  }
  u16(n) {
    this.room(2);
    this.view.setUint16(this.offset, n, true);
    this.offset += 2;
  }
  u32(n) {
    this.room(4);
    this.view.setUint32(this.offset, n, true);
    this.offset += 4;
  }
  i32(n) {
    this.room(4);
    this.view.setInt32(this.offset, n, true);
    this.offset += 4;
  }
  raw(b) {
    this.room(b.length);
    this.data.set(b, this.offset);
    this.offset += b.length;
  }
  finish() {
    return this.data.slice(0, this.offset);
  }
  reset() {
    this.offset = 0;
    return this;
  }
  usedBytes() {
    return this.data.subarray(0, this.offset);
  }
};
var PACKET_WRITER = new Writer();

// modules/_rollback-shared/history.js
var History = class {
  static assertStateBudget(next, maxBytes, snapshotBytes) {
    if (next > maxBytes) {
      throw Object.assign(new RangeError("state history byte budget"), {
        code: "history-capacity",
        requiredBytes: next,
        maxHistoryBytes: maxBytes,
        snapshotBytes
      });
    }
  }
};
var ASSERT_STATE_BUDGET = History.assertStateBudget;
var StateHistory = class {
  constructor(size, maxBytes = 64 * 1024 * 1024) {
    this.slots = new Array(size);
    this.size = size;
    this.maxBytes = maxBytes;
    this.byteLength = 0;
  }
  get(tick) {
    const S = this.slots[tick % this.size];
    return S?.tick === tick ? S : void 0;
  }
  put(state) {
    const I = state.tick % this.size, NEXT = this.byteLength - (this.slots[I]?.bytes.length ?? 0) + state.bytes.length;
    History.assertStateBudget(NEXT, this.maxBytes, state.bytes.length);
    this.slots[I] = state;
    this.byteLength = NEXT;
  }
  putCopy(tick, bytes) {
    this.put({ tick, bytes: Uint8Array.from(bytes) });
  }
  discardBefore(tick) {
    for (let i = 0; i < this.size; i++) {
      if (this.slots[i]?.tick < tick) {
        this.byteLength -= this.slots[i].bytes.length;
        this.slots[i] = void 0;
      }
    }
  }
  invalidateAfter(tick) {
    for (let i = 0; i < this.size; i++) {
      if (this.slots[i]?.tick > tick) {
        this.byteLength -= this.slots[i].bytes.length;
        this.slots[i] = void 0;
      }
    }
  }
};

// modules/deterministic/synctest.js
var Synctest = class _Synctest {
  static createSyncTestSession(options) {
    return new SyncTestSession(options);
  }
  static beginSyncTestBatch(frames, options) {
    if (!Array.isArray(frames)) {
      throw new TypeError("frames");
    }
    return {
      initial: SAVE_SNAPSHOT(options.adapter, new ByteBuffer()).slice(),
      session: _Synctest.createSyncTestSession(options)
    };
  }
  static advanceSyncTestBatch(session, frame) {
    if (frame.tick !== session.tick) {
      throw new TypeError("non-contiguous test frames");
    }
    session.advance(frame.inputs);
  }
  static syncTestBatchResult(session) {
    return {
      tick: session.tick,
      checkedTicks: session.checkedTicks,
      resimulatedTicks: session.resimulatedTicks,
      hash: session.getStateHash(),
      metrics: session.metrics
    };
  }
  static syncTestBatchFailure(session, error) {
    const FAILURE = error instanceof Error ? error : new Error(String(error));
    session.failure ??= FAILURE;
    FAILURE.syncTestMetrics = session.metrics;
    return FAILURE;
  }
  static checkSyncTestAbort(signal) {
    if (signal?.aborted) {
      if (signal.reason instanceof Error) {
        throw signal.reason;
      }
      const ERROR = new Error(signal.reason === void 0 ? "Synctest aborted" : String(signal.reason));
      ERROR.name = "AbortError";
      throw ERROR;
    }
  }
  /** Batch check. Restores the caller's initial serialized state on completion/failure. */
  static runSyncTest({ frames, ...options } = {}) {
    const { initial: INITIAL, session: SESSION } = _Synctest.beginSyncTestBatch(frames, options);
    try {
      for (const FRAME of frames) {
        _Synctest.advanceSyncTestBatch(SESSION, FRAME);
      }
      return _Synctest.syncTestBatchResult(SESSION);
    } catch (error) {
      throw _Synctest.syncTestBatchFailure(SESSION, error);
    } finally {
      SESSION.close();
      options.adapter.load(INITIAL);
    }
  }
  /** Cooperative batch check using the same session and frame boundary as the synchronous API. */
  static async runSyncTestAsync({
    frames,
    yieldControl = () => new Promise((resolve) => setTimeout(resolve, 0)),
    signal,
    ...options
  } = {}) {
    if (typeof yieldControl !== "function") {
      throw new TypeError("yieldControl");
    }
    const { initial: INITIAL, session: SESSION } = _Synctest.beginSyncTestBatch(frames, options);
    try {
      _Synctest.checkSyncTestAbort(signal);
      for (const FRAME of frames) {
        await yieldControl();
        _Synctest.checkSyncTestAbort(signal);
        _Synctest.advanceSyncTestBatch(SESSION, FRAME);
        await yieldControl();
        _Synctest.checkSyncTestAbort(signal);
      }
      return _Synctest.syncTestBatchResult(SESSION);
    } catch (error) {
      throw _Synctest.syncTestBatchFailure(SESSION, error);
    } finally {
      SESSION.close();
      options.adapter.load(INITIAL);
    }
  }
};
var CREATE_SYNC_TEST_SESSION = Synctest.createSyncTestSession;
var RUN_SYNC_TEST = Synctest.runSyncTest;
var RUN_SYNC_TEST_ASYNC = Synctest.runSyncTestAsync;
var DeterminismError = class extends Error {
  constructor({ tick, checkpointTick, expected, actual, inputs }) {
    let offset = 0;
    while (offset < Math.min(expected.length, actual.length) && expected[offset] === actual[offset]) {
      offset++;
    }
    super(`Determinism mismatch at state S[${tick}], first byte ${offset}, checkpoint S[${checkpointTick}]`);
    this.name = "DeterminismError";
    this.code = "determinism-mismatch";
    this.tick = tick;
    this.checkpointTick = checkpointTick;
    this.firstDifference = offset;
    this.expectedHash = HASH_BYTES(expected);
    this.actualHash = HASH_BYTES(actual);
    this.expectedState = expected.slice();
    this.actualState = actual.slice();
    this.inputs = inputs.map((frame) => ({
      ...COPY_FRAME(frame),
      playerId: frame.playerId,
      predicted: false
    }));
  }
};
var SyncTestSession = class {
  constructor({
    adapter,
    players,
    inputSize,
    tickRate = 60,
    initialTick = 0,
    checkDistance = 1,
    maxSnapshotBytes = 4 * 1024 * 1024,
    maxHistoryBytes = 64 * 1024 * 1024,
    now = () => globalThis.performance?.now() ?? Date.now()
  } = {}) {
    if (!adapter || ["saveInto", "load", "step", "validateSnapshot"].some((key) => typeof adapter[key] !== "function")) {
      throw new TypeError("Simulation Adapter capabilities");
    }
    if (!Array.isArray(players) || !players.length || players.length > 8 || players.some((id) => typeof id !== "string" || !id.length) || new Set(players).size !== players.length) {
      throw new TypeError("fixed player roster");
    }
    if (typeof now !== "function") {
      throw new TypeError("diagnostic clock");
    }
    this._now = now;
    this._cost = {
      forwardCostMs: 0,
      resimulationCostMs: 0,
      totalCostMs: 0
    };
    this.adapter = adapter;
    this.players = Object.freeze([...players].sort(COMPARE_IDS));
    this.inputSize = INTEGER(inputSize, "inputSize", 1, 1024);
    this.tickRate = INTEGER(tickRate, "tickRate", 1, 240);
    this.checkDistance = INTEGER(checkDistance, "checkDistance", 1, 256);
    this._tick = INTEGER(initialTick, "initialTick", 0, MAX_TICK);
    this.initialTick = this.tick;
    this.maxSnapshotBytes = INTEGER(maxSnapshotBytes, "maxSnapshotBytes", 1, 64 * 1024 * 1024);
    INTEGER(maxHistoryBytes, "maxHistoryBytes", 1, 2147483647);
    this._history = new StateHistory(checkDistance + 1, maxHistoryBytes);
    this._frames = /* @__PURE__ */ new Map();
    this.failure = null;
    this.closed = false;
    this.resimulatedTicks = 0;
    this.checkedTicks = 0;
    const INITIAL = this._save();
    if (INITIAL.length * (checkDistance + 1) > maxHistoryBytes) {
      throw new RangeError("synctest history byte budget");
    }
    if (adapter.validateSnapshot(INITIAL.slice(), {
      tick: this.tick
    }) !== true) {
      throw new TypeError("initial snapshot validation");
    }
    this._history.put({
      tick: this.tick,
      bytes: INITIAL
    });
  }
  get tick() {
    return this._tick;
  }
  get status() {
    return this.closed ? "closed" : this.failure ? "failed" : "running";
  }
  get metrics() {
    const ERROR = this.failure;
    const FAILURE = ERROR ? Object.freeze({
      name: ERROR.name ?? "Error",
      message: String(ERROR.message ?? ERROR),
      code: ERROR.code ?? null,
      tick: ERROR.tick ?? null,
      checkpointTick: ERROR.checkpointTick ?? null,
      firstDifference: ERROR.firstDifference ?? null,
      expectedHash: ERROR.expectedHash ?? null,
      actualHash: ERROR.actualHash ?? null
    }) : null;
    return Object.freeze({
      status: this.status,
      tick: this.tick,
      checkDistance: this.checkDistance,
      checkedTicks: this.checkedTicks,
      resimulatedTicks: this.resimulatedTicks,
      stateHash: this.closed ? null : this.getStateHash() ?? null,
      historyBytes: this._history.byteLength,
      failure: FAILURE,
      ...this._cost
    });
  }
  _save() {
    this._snapshotBuffer ??= new ByteBuffer();
    const VALUE = SAVE_SNAPSHOT(this.adapter, this._snapshotBuffer).slice();
    if (!VALUE.length || VALUE.length > this.maxSnapshotBytes) {
      throw new RangeError("snapshot size");
    }
    return VALUE;
  }
  _inputs(inputs) {
    if (!Array.isArray(inputs) || inputs.length !== this.players.length) {
      throw new TypeError("all local player inputs required");
    }
    const ORDERED = [...inputs].sort((a, b) => COMPARE_IDS(a.playerId, b.playerId));
    return ORDERED.map((frame, index) => {
      if (frame.playerId !== this.players[index] || BYTES(frame.input).length !== this.inputSize) {
        throw new TypeError("player/inputSize");
      }
      const COMMANDS = frame.commands ?? [];
      if (!Array.isArray(COMMANDS) || COMMANDS.length > 256) {
        throw new TypeError("commands");
      }
      const SORTED = [...COMMANDS].sort((a, b) => a.sequence - b.sequence);
      let previous = 0;
      for (const COMMAND of SORTED) {
        INTEGER(COMMAND.sequence, "command sequence", 1);
        if (COMMAND.sequence <= previous || COMMAND.executeTick !== this.tick) {
          throw new TypeError("command ordering/executeTick");
        }
        const PAYLOAD = BYTES(COMMAND.payload);
        if (!PAYLOAD.length || PAYLOAD.length > 15360) {
          throw new RangeError("command payload");
        }
        previous = COMMAND.sequence;
      }
      return {
        ...COPY_FRAME({
          input: BYTES(frame.input),
          commands: SORTED
        }),
        playerId: frame.playerId,
        predicted: false
      };
    });
  }
  advance(inputs) {
    if (this.closed) {
      throw new Error("sync test closed");
    }
    if (this.failure) {
      throw this.failure;
    }
    INTEGER(this.tick + 1, "tick limit", 0, MAX_TICK);
    const FRAMES = this._inputs(inputs), BEFORE = this._history.get(this.tick), FRAME_TICK = this.tick;
    let forward = BEFORE.bytes;
    const STARTED = this._now();
    let replayStarted;
    try {
      RUN_SIMULATION_FRAME(this.adapter, {
        tick: FRAME_TICK,
        tickRate: this.tickRate,
        inputs: FRAMES,
        resimulating: false,
        synctesting: true
      });
      const NEXT = this._save();
      this._history.put({
        tick: FRAME_TICK + 1,
        bytes: NEXT
      });
      forward = NEXT;
      this._frames.set(FRAME_TICK, FRAMES);
      this._tick++;
      replayStarted = this._now();
      this._cost.forwardCostMs += Math.max(0, replayStarted - STARTED);
      const FROM = Math.max(this.initialTick, this.tick - this.checkDistance);
      this.adapter.load(this._history.get(FROM).bytes.slice());
      for (let tick = FROM; tick < this.tick; tick++) {
        const INPUT = this._frames.get(tick);
        RUN_SIMULATION_FRAME(this.adapter, {
          tick,
          tickRate: this.tickRate,
          inputs: INPUT,
          resimulating: true,
          synctesting: true
        });
        const ACTUAL = this._save(), EXPECTED = this._history.get(tick + 1).bytes;
        this.resimulatedTicks++;
        if (!EQUAL_BYTES(ACTUAL, EXPECTED)) {
          throw new DeterminismError({
            tick: tick + 1,
            checkpointTick: FROM,
            expected: EXPECTED,
            actual: ACTUAL,
            inputs: INPUT
          });
        }
      }
      this.checkedTicks++;
      for (const TICK of this._frames.keys()) {
        if (TICK < FROM) {
          this._frames.delete(TICK);
        }
      }
    } catch (error) {
      this.failure = error;
      throw error;
    } finally {
      try {
        this.adapter.load(forward.slice());
      } catch (error) {
        if (this.failure) {
          this.failure.restoreError = error;
        } else {
          this.failure = error;
          throw error;
        }
      } finally {
        const FINISHED = this._now();
        if (replayStarted !== void 0) {
          this._cost.resimulationCostMs += Math.max(0, FINISHED - replayStarted);
        } else {
          this._cost.forwardCostMs += Math.max(0, FINISHED - STARTED);
        }
        this._cost.totalCostMs += Math.max(0, FINISHED - STARTED);
      }
    }
    return {
      tick: this.tick,
      checkedTicks: this.checkedTicks,
      resimulatedTicks: this.resimulatedTicks
    };
  }
  getStateHash() {
    const STATE = this._history.get(this.tick);
    if (!STATE) {
      return void 0;
    }
    if (STATE.hash === void 0) {
      STATE.hash = HASH_BYTES(STATE.bytes);
    }
    return STATE.hash;
  }
  close() {
    this.closed = true;
    this._frames.clear();
    this._history.slots.fill(void 0);
    this._history.byteLength = 0;
  }
};

// modules/deterministic/tick-time.js
var TickTimeRules = class {
  static positiveMs(ms, name) {
    if (!Number.isSafeInteger(ms) || ms <= 0) {
      throw new RangeError(`${name} must be a positive integer ms`);
    }
    return ms;
  }
  static nonNegativeMs(ms, name) {
    if (!Number.isSafeInteger(ms) || ms < 0) {
      throw new RangeError(`${name} must be a non-negative integer ms`);
    }
    return ms;
  }
  static counter(value, name) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`${name} must be a non-negative safe integer`);
    }
    return value;
  }
};
var STEP = 1e3;
function tickTime(...args) {
  return new TickTime().open(...args);
}
var TickTime = class {
  #tickRate;
  open({ tickRate } = {}) {
    this.#tickRate = tickRate;
    if (!Number.isSafeInteger(this.#tickRate) || this.#tickRate <= 0) {
      throw new RangeError("tickRate must be a positive integer");
    }
    return Object.freeze({
      tickRate: this.#tickRate,
      /** 한 틱의 ms(1000 / tickRate, 소수 가능). 표시·보간 전용이며 시뮬레이션 판정에 쓰지 않습니다. */
      stepMs: STEP / this.#tickRate,
      /**
       * 주기 누적값을 한 틱 진행하고 새 누적값을 돌려줍니다. 이번 틱에 주기가 n번 들어가면 `fn(arg)`를 n번 부릅니다.
       * 처음 누적값은 0이고, 0에서 시작하면 첫 실행은 periodMs가 지난 첫 틱입니다.
       */
      every: this.#everyAction,
      /** `every`와 같은 누적값을 돌려주되 이번 틱에 여러 번 들어가도 `fn(arg)`는 한 번만 부릅니다(최신 상태만 필요한 갱신). */
      everyOnce: this.#everyOnce,
      /** 이번 틱에 주기가 몇 번 들어가는지. 같은 틱의 `every(acc, periodMs)`보다 먼저 부릅니다. */
      fires: this.#fires,
      /**
       * 조건이 맞을 때만 쓰는 쿨다운(게이지)을 한 틱 채웁니다. `charged`면 쓸 수 있고, 쓰면 `spend`가 주기만큼 빼며
       * **넘친 시간은 다음 쿨다운으로 이월**합니다. 틱 경계 때문에 쿨다운이 늘 올림되는 것(650ms가 700ms가 되는 것)을 막아
       * 평균 주기가 periodMs로 유지됩니다. 오래 기다려도 쌓이는 이월은 한 틱 미만으로 제한됩니다(몰아서 쓰는 일이 없음).
       * 처음 값은 0이고, 0에서 시작하면 periodMs가 지난 첫 틱에 `charged`가 됩니다.
       */
      charge: this.#charge,
      /** `charge`한 값이 한 주기 이상인지(쓸 수 있는지). */
      charged: this.#charged,
      /** 한 주기를 쓰고 남은 값(이월)을 돌려줍니다. 아직 `charged`가 아니면 RangeError입니다. */
      spend: this.#spend,
      /** 지속·지연·쿨다운을 시작한 "남은 시간" 값. 0ms는 이미 끝난 값(0)입니다. */
      start: this.#start,
      /**
       * 남은 시간을 한 틱 줄입니다(0에서 멈춤). 이번 틱에 0이 되면 `fn(arg)`를 한 번 부릅니다.
       * 끝난 값(0)은 그대로 0이라 매 틱 불러도 됩니다. 넘친 부분은 버립니다(반복 주기는 `every`).
       */
      advance: this.#advance,
      /** 끝났거나 시작하지 않은 값인지(쿨다운이면 "다시 쓸 수 있음"). */
      done: this.#done,
      /** 남은 ms(소수 가능). 표시 전용. */
      remainingMs: this.#remainingMs,
      /** 시작한 길이 `totalMs` 중 지난 ms(소수 가능, 0~totalMs). 표시 전용. */
      elapsedMs: this.#elapsedMs,
      /**
       * ms를 덮는 최소 틱 개수(올림). 틱 개수를 요구하는 외부 API·프로토콜 경계에서 한 번만 씁니다.
       * 0번 틱(시각 0)부터 세면 ms 시각을 지난 첫 틱 번호와 같습니다.
       */
      ceilTicks: this.#ceilTicks,
      /** 틱 번호의 경과 ms(소수 가능). 표시 전용. */
      tickToMs: this.#tickToMs
    });
  }
  #units(ms, name) {
    const VALUE = ms * this.#tickRate;
    if (!Number.isSafeInteger(VALUE)) {
      throw new RangeError(`${name} × tickRate exceeds the safe integer range`);
    }
    return VALUE;
  }
  #period(ms) {
    return this.#units(TickTimeRules.positiveMs(ms, "periodMs"), "periodMs");
  }
  #every(acc, periodMs, fn, arg, once) {
    const LIMIT = this.#period(periodMs);
    const SUM = TickTimeRules.counter(acc, "accumulator") + STEP;
    if (SUM < LIMIT) {
      return SUM;
    }
    const COUNT = Math.floor(SUM / LIMIT);
    const CALLS = fn ? once ? 1 : COUNT : 0;
    for (let i = 0; i < CALLS; i++) {
      fn(arg);
    }
    return SUM - COUNT * LIMIT;
  }
  #everyAction = (acc, periodMs, fn, arg) => this.#every(acc, periodMs, fn, arg, false);
  #everyOnce = (acc, periodMs, fn, arg) => this.#every(acc, periodMs, fn, arg, true);
  #fires = (acc, periodMs) => Math.floor((TickTimeRules.counter(acc, "accumulator") + STEP) / this.#period(periodMs));
  #charge = (acc, periodMs) => Math.min(TickTimeRules.counter(acc, "accumulator") + STEP, this.#period(periodMs) + STEP - 1);
  #charged = (acc, periodMs) => TickTimeRules.counter(acc, "accumulator") >= this.#period(periodMs);
  #spend = (acc, periodMs) => {
    const LIMIT = this.#period(periodMs);
    if (TickTimeRules.counter(acc, "accumulator") < LIMIT) {
      throw new RangeError("accumulator is not charged");
    }
    return acc - LIMIT;
  };
  #start = (ms) => this.#units(TickTimeRules.nonNegativeMs(ms, "ms"), "ms");
  #advance = (remaining, fn, arg) => {
    if (TickTimeRules.counter(remaining, "remaining") === 0) {
      return 0;
    }
    if (remaining > STEP) {
      return remaining - STEP;
    }
    if (fn) {
      fn(arg);
    }
    return 0;
  };
  #done = (remaining) => TickTimeRules.counter(remaining, "remaining") === 0;
  #remainingMs = (remaining) => TickTimeRules.counter(remaining, "remaining") / this.#tickRate;
  #elapsedMs = (remaining, totalMs) => Math.max(
    0,
    TickTimeRules.nonNegativeMs(totalMs, "totalMs") - TickTimeRules.counter(remaining, "remaining") / this.#tickRate
  );
  #ceilTicks = (ms) => {
    const VALUE = this.#units(TickTimeRules.nonNegativeMs(ms, "ms"), "ms");
    const REST = VALUE % STEP;
    return (VALUE - REST) / STEP + (REST === 0 ? 0 : 1);
  };
  #tickToMs = (tick) => TickTimeRules.counter(tick, "tick") * STEP / this.#tickRate;
};

// modules/deterministic/graph-codec.js
var GraphCodec = class _GraphCodec {
  static isPlainObject(value) {
    if (!value || typeof value !== "object") {
      return false;
    }
    const PROTO = Object.getPrototypeOf(value);
    return PROTO === Object.prototype || PROTO === null;
  }
  static encodeStateGraph(root, { transform } = {}) {
    const IDS = /* @__PURE__ */ new Map();
    let nextId = 0;
    function encode(value) {
      if (value === void 0) {
        return { [TAG]: "u" };
      }
      if (value === null || typeof value === "string" || typeof value === "boolean") {
        return value;
      }
      if (typeof value === "number") {
        if (Number.isFinite(value)) {
          return value;
        }
        return { [TAG]: "n", v: Number.isNaN(value) ? "NaN" : value > 0 ? "Inf" : "-Inf" };
      }
      if (typeof value !== "object") {
        throw new TypeError("State graph cannot encode " + typeof value);
      }
      const KNOWN = IDS.get(value);
      if (KNOWN !== void 0) {
        return { [TAG]: "r", id: KNOWN };
      }
      const ID = nextId++;
      IDS.set(value, ID);
      if (Array.isArray(value)) {
        return { [TAG]: "a", id: ID, items: value.map(encode) };
      }
      if (value instanceof Map) {
        return {
          [TAG]: "m",
          id: ID,
          entries: Array.from(value, ([key, entry]) => [encode(key), encode(entry)])
        };
      }
      if (value instanceof Set) {
        return { [TAG]: "s", id: ID, items: Array.from(value, encode) };
      }
      if (!_GraphCodec.isPlainObject(value)) {
        throw new TypeError("State graph only encodes plain objects, arrays, Maps, Sets");
      }
      const SOURCE = transform ? transform(value) : value;
      const FIELDS = {};
      for (const KEY of Object.keys(SOURCE).sort()) {
        if (KEY === TAG) {
          throw new TypeError('State graph field name "$" is reserved');
        }
        FIELDS[KEY] = encode(SOURCE[KEY]);
      }
      return { [TAG]: "o", id: ID, fields: FIELDS };
    }
    return encode(root);
  }
  static decodeStateGraph(encoded) {
    const NODES = /* @__PURE__ */ new Map();
    function decode(value) {
      if (value === null || typeof value !== "object") {
        return value;
      }
      if (Array.isArray(value)) {
        throw new TypeError("State graph arrays must be tagged");
      }
      const VALUE_TAG = value[TAG];
      if (VALUE_TAG === void 0) {
        const OUT = {};
        for (const KEY of Object.keys(value)) {
          OUT[KEY] = decode(value[KEY]);
        }
        return OUT;
      }
      switch (VALUE_TAG) {
        case "u":
          return void 0;
        case "n":
          return value.v === "NaN" ? NaN : value.v === "Inf" ? Infinity : -Infinity;
        case "r": {
          if (!NODES.has(value.id)) {
            throw new TypeError("State graph dangling reference");
          }
          return NODES.get(value.id);
        }
        case "a": {
          const OUT = [];
          NODES.set(value.id, OUT);
          for (const ITEM of value.items) {
            OUT.push(decode(ITEM));
          }
          return OUT;
        }
        case "m": {
          const OUT = /* @__PURE__ */ new Map();
          NODES.set(value.id, OUT);
          for (const [KEY, ENTRY] of value.entries) {
            OUT.set(decode(KEY), decode(ENTRY));
          }
          return OUT;
        }
        case "s": {
          const OUT = /* @__PURE__ */ new Set();
          NODES.set(value.id, OUT);
          for (const ITEM of value.items) {
            OUT.add(decode(ITEM));
          }
          return OUT;
        }
        case "o": {
          const OUT = {};
          NODES.set(value.id, OUT);
          for (const KEY of Object.keys(value.fields)) {
            OUT[KEY] = decode(value.fields[KEY]);
          }
          return OUT;
        }
        default:
          throw new TypeError("State graph unknown tag " + VALUE_TAG);
      }
    }
    return decode(encoded);
  }
  // 정규 JSON: 정렬된 키와 안정적인 노드 id 덕에 같은 상태는 클라이언트마다
  // 같은 문자열이 됩니다. 디싱크 해시 입력으로 씁니다.
  static stringifyStateGraph(root, options) {
    return JSON.stringify(_GraphCodec.encodeStateGraph(root, options));
  }
  static parseStateGraph(text) {
    return _GraphCodec.decodeStateGraph(JSON.parse(text));
  }
};
var ENCODE_STATE_GRAPH = GraphCodec.encodeStateGraph;
var DECODE_STATE_GRAPH = GraphCodec.decodeStateGraph;
var STRINGIFY_STATE_GRAPH = GraphCodec.stringifyStateGraph;
var PARSE_STATE_GRAPH = GraphCodec.parseStateGraph;
var TAG = "$";

// modules/deterministic/replica-harness.js
var ReplicaHarness = class _ReplicaHarness {
  static firstDiff(a, b, path) {
    if (Object.is(a, b)) {
      return null;
    }
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
      return { path, a, b };
    }
    if (Array.isArray(a) !== Array.isArray(b)) {
      return { path, a, b };
    }
    const KEYS = /* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const KEY of [...KEYS].sort()) {
      const DIFF = _ReplicaHarness.firstDiff(a[KEY], b[KEY], path ? path + "." + KEY : KEY);
      if (DIFF) {
        return DIFF;
      }
    }
    return null;
  }
  // create(): 복제본 생성. step(replica, tick, events): 한 틱 적용.
  // snapshot(replica): 비교 가능한 plain data. events: 틱별 이벤트 배열
  // (명령·멤버십을 게임이 원하는 형태로). compareEvery로 비교 주기 조절.
  static runReplicaEquivalence({ create, step, snapshot, events, compareEvery = 1 }) {
    if (typeof create !== "function" || typeof step !== "function" || typeof snapshot !== "function") {
      throw new TypeError("create, step, and snapshot callbacks are required");
    }
    if (!Array.isArray(events)) {
      throw new TypeError("events must be an array of per-tick event lists");
    }
    const A = create();
    const B = create();
    for (let tick = 0; tick < events.length; tick++) {
      step(A, tick, events[tick]);
      step(B, tick, events[tick]);
      if (tick % compareEvery !== 0 && tick !== events.length - 1) {
        continue;
      }
      const DIFF = _ReplicaHarness.firstDiff(snapshot(A), snapshot(B), "");
      if (DIFF) {
        return { ok: false, tick, diff: DIFF };
      }
    }
    return { ok: true, ticks: events.length };
  }
  // 체크포인트 복원 동등성: 복원한 복제본이 원본과 같은 궤적을 이어가는지
  // 검사합니다. restore(snapshotData): 복제본. events는 복원 시점 이후분.
  static runRestoreEquivalence({ create, step, snapshot, restore, warmup, events }) {
    const ORIGINAL = create();
    for (let tick = 0; tick < warmup.length; tick++) {
      step(ORIGINAL, tick, warmup[tick]);
    }
    const RESTORED = restore(snapshot(ORIGINAL));
    for (let i = 0; i < events.length; i++) {
      const TICK = warmup.length + i;
      step(ORIGINAL, TICK, events[i]);
      step(RESTORED, TICK, events[i]);
      const DIFF = _ReplicaHarness.firstDiff(snapshot(ORIGINAL), snapshot(RESTORED), "");
      if (DIFF) {
        return { ok: false, tick: TICK, diff: DIFF };
      }
    }
    return { ok: true, ticks: warmup.length + events.length };
  }
};
var RUN_REPLICA_EQUIVALENCE = ReplicaHarness.runReplicaEquivalence;
var RUN_RESTORE_EQUIVALENCE = ReplicaHarness.runRestoreEquivalence;
export {
  ByteBuffer,
  DETERMINISTIC_MATH_VERSION,
  DeterminismError,
  PseudoRandomDistribution,
  SeededPRNG,
  SyncTestSession,
  BINARY_CODEC as binaryCodec,
  createCowComponent,
  CREATE_SYNC_TEST_SESSION as createSyncTestSession,
  createValueCodec,
  DECODE_STATE_GRAPH as decodeStateGraph,
  DETERMINISTIC_MATH as deterministicMath,
  ENCODE_STATE_GRAPH as encodeStateGraph,
  FIXED_POINT as fixedPoint,
  HASH_BYTES as hashBytes,
  JSON_CODEC as jsonCodec,
  PARSE_STATE_GRAPH as parseStateGraph,
  RUN_REPLICA_EQUIVALENCE as runReplicaEquivalence,
  RUN_RESTORE_EQUIVALENCE as runRestoreEquivalence,
  RUN_SYNC_TEST as runSyncTest,
  RUN_SYNC_TEST_ASYNC as runSyncTestAsync,
  STATELESS_RANDOM as statelessRandom,
  STRINGIFY_STATE_GRAPH as stringifyStateGraph,
  tickTime
};
