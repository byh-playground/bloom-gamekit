// modules/input/actions.js
var ActionValidation = class {
  static actionName(action) {
    if (typeof action !== "string" || !action.length) {
      throw new TypeError("action must be a nonempty string");
    }
  }
  static sourceId(source) {
    if ((typeof source !== "string" || !source.length) && typeof source !== "symbol") {
      throw new TypeError("source must be a nonempty string or symbol");
    }
  }
};
var ActionState = class {
  #actions = /* @__PURE__ */ new Map();
  #sources = /* @__PURE__ */ new Map();
  #changes = null;
  /** Observe each effective hold transition and each pulse without consuming tick edges. */
  subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("listener must be a function");
    }
    const EVENTS = this.#changes ??= new EventTarget();
    const HANDLE = (event) => listener(event.detail);
    EVENTS.addEventListener("change", HANDLE);
    return () => EVENTS.removeEventListener("change", HANDLE);
  }
  #notify(action, kind, held) {
    this.#changes?.dispatchEvent(new CustomEvent("change", { detail: Object.freeze({ action, kind, held }) }));
  }
  #entry(action) {
    let entry = this.#actions.get(action);
    if (!entry) {
      entry = {
        sources: /* @__PURE__ */ new Set(),
        pressed: false,
        released: false
      };
      this.#actions.set(action, entry);
    }
    return entry;
  }
  /**
   * 실제 장치/source의 눌림을 갱신합니다. 반복 down/up은 무시합니다.
   * 첫 source가 눌리면 pressed, 마지막 source가 해제되면 released가 생깁니다.
   * @param {string} action @param {string|symbol} source @param {boolean} down
   */
  set(action, source, down) {
    ActionValidation.actionName(action);
    ActionValidation.sourceId(source);
    if (typeof down !== "boolean") {
      throw new TypeError("down must be boolean");
    }
    const ENTRY = down ? this.#entry(action) : this.#actions.get(action);
    if (!ENTRY || ENTRY.sources.has(source) === down) {
      return;
    }
    const WAS_HELD = ENTRY.sources.size > 0;
    if (down) {
      if (!ENTRY.sources.size) {
        ENTRY.pressed = true;
      }
      ENTRY.sources.add(source);
      let actions = this.#sources.get(source);
      if (!actions) {
        this.#sources.set(source, actions = /* @__PURE__ */ new Set());
      }
      actions.add(action);
    } else {
      ENTRY.sources.delete(source);
      if (!ENTRY.sources.size) {
        ENTRY.released = true;
      }
      const ACTIONS = this.#sources.get(source);
      ACTIONS.delete(action);
      if (!ACTIONS.size) {
        this.#sources.delete(source);
      }
    }
    const HELD = ENTRY.sources.size > 0;
    if (HELD !== WAS_HELD) {
      this.#notify(action, HELD ? "pressed" : "released", HELD);
    }
  }
  /**
   * tap 같은 이산 행동의 pressed/released를 함께 표시합니다. 기존 hold는 유지합니다.
   * 같은 consume 구간의 반복 pulse는 bool 하나로 합쳐집니다. 횟수/좌표는 호출자가 큐에 보관합니다.
   * @param {string} action
   */
  pulse(action) {
    ActionValidation.actionName(action);
    const ENTRY = this.#entry(action);
    ENTRY.pressed = true;
    ENTRY.released = true;
    this.#notify(action, "pulse", ENTRY.sources.size > 0);
  }
  /** 해당 source의 hold만 해제합니다. 다른 장치/어댑터의 hold는 유지합니다. @param {string|symbol} source */
  releaseSource(source) {
    ActionValidation.sourceId(source);
    const ACTIONS = this.#sources.get(source);
    if (!ACTIONS) {
      return;
    }
    for (const ACTION of ACTIONS) {
      this.set(ACTION, source, false);
    }
  }
  /** 모든 source를 해제합니다. 남아 있는 edge는 consume() 전까지 유지됩니다. */
  releaseAll() {
    for (const SOURCE of this.#sources.keys()) {
      this.releaseSource(SOURCE);
    }
  }
  /** 소비 없이 재사용 가능한 out을 갱신합니다. 모르는 액션은 모두 false입니다. @param {string} action @param {ActionSample} out @returns {ActionSample} */
  sampleInto(action, out) {
    ActionValidation.actionName(action);
    if (!out || typeof out !== "object") {
      throw new TypeError("out must be a writable object");
    }
    const ENTRY = this.#actions.get(action);
    out.held = !!ENTRY?.sources.size;
    out.pressed = ENTRY?.pressed ?? false;
    out.released = ENTRY?.released ?? false;
    return out;
  }
  /** 새 객체가 필요한 편의 함수. 매 프레임에는 sampleInto를 쓰세요. @param {string} action @returns {ActionSample} */
  sample(action) {
    return this.sampleInto(action, {});
  }
  /** 게임의 입력 제출/simulation tick 경계에서만 명시적으로 호출합니다. hold는 유지합니다. */
  consume() {
    for (const ENTRY of this.#actions.values()) {
      ENTRY.pressed = false;
      ENTRY.released = false;
    }
  }
};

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

// modules/input/dom.js
var PointerBindings = class _PointerBindings {
  static bindings(value, name, pointer = false) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError(`${name} must be an object`);
    }
    const MAP = /* @__PURE__ */ new Map();
    for (const [KEY, ACTION] of Object.entries(value)) {
      if (!KEY.length || typeof ACTION !== "string" || !ACTION.length) {
        throw new TypeError(`${name} requires nonempty action names`);
      }
      if (pointer && !/^[0-4]$/.test(KEY)) {
        throw new RangeError("pointerButtons keys must be 0..4");
      }
      MAP.set(pointer ? Number(KEY) : KEY, ACTION);
    }
    return MAP;
  }
  static positive(value, name) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`${name} must be a finite nonnegative number`);
    }
    return value;
  }
  static gestureOptions(value) {
    if (value === void 0 || value === null) {
      return null;
    }
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("gestures must be an object");
    }
    const RESULT = {
      tap: value.tap,
      doubleTap: value.doubleTap,
      hold: value.hold,
      holdMs: value.holdMs ?? 500,
      track: value.track ?? false,
      pointerType: value.pointerType,
      button: value.button ?? 0,
      tapMs: value.tapMs ?? (value.hold ? value.holdMs ?? 500 : 400),
      doubleTapMs: value.doubleTapMs ?? 300,
      dragSlop: value.dragSlop ?? 12,
      doubleTapSlop: value.doubleTapSlop ?? 32
    };
    for (const NAME of ["tap", "doubleTap", "hold"]) {
      if (RESULT[NAME] !== void 0 && (typeof RESULT[NAME] !== "string" || !RESULT[NAME].length)) {
        throw new TypeError(`gestures.${NAME} must be a nonempty action name`);
      }
    }
    if (!RESULT.tap && !RESULT.doubleTap && !RESULT.hold) {
      throw new TypeError("gestures needs tap, doubleTap or hold");
    }
    if (RESULT.pointerType !== void 0 && !["touch", "mouse", "pen"].includes(RESULT.pointerType)) {
      throw new TypeError("gestures.pointerType must be touch, mouse or pen");
    }
    if (typeof RESULT.track !== "boolean" || RESULT.track && !RESULT.hold) {
      throw new TypeError("gestures.track requires hold");
    }
    if (!Number.isFinite(RESULT.holdMs) || RESULT.holdMs <= 0 || RESULT.holdMs > 2147483647) {
      throw new RangeError("gestures.holdMs must be a positive timer interval");
    }
    if (!Number.isInteger(RESULT.button) || RESULT.button < 0 || RESULT.button > 4) {
      throw new RangeError("gestures.button must be 0..4");
    }
    for (const NAME of ["tapMs", "doubleTapMs", "dragSlop", "doubleTapSlop"]) {
      _PointerBindings.positive(RESULT[NAME], `gestures.${NAME}`);
    }
    return RESULT;
  }
  /**
   * client 좌표를 target의 CSS bounding rect 기준 x/y와 정규화 u/v로 변환합니다.
   * clamp·DPR 배율·월드/카메라 역투영은 하지 않습니다. 크기 0/비정상 좌표는 false이며 out을 보존합니다.
   * target은 회전/기울임 없는 border/padding 0 표면을 권장합니다.
   * @param {{clientX:number,clientY:number}} event
   * @param {{getBoundingClientRect:Function}} target
   * @param {{x:number,y:number,u:number,v:number}} out @returns {boolean}
   */
  static pointerPositionInto(event, target, out) {
    if (!out || typeof out !== "object") {
      throw new TypeError("out must be a writable object");
    }
    const RECT = target.getBoundingClientRect();
    if (!Number.isFinite(event.clientX) || !Number.isFinite(event.clientY) || !Number.isFinite(RECT.left) || !Number.isFinite(RECT.top) || !Number.isFinite(RECT.width) || !Number.isFinite(RECT.height) || RECT.width <= 0 || RECT.height <= 0) {
      return false;
    }
    out.x = event.clientX - RECT.left;
    out.y = event.clientY - RECT.top;
    out.u = out.x / RECT.width;
    out.v = out.y / RECT.height;
    return true;
  }
};
var POINTER_POSITION_INTO = PointerBindings.pointerPositionInto;
var UI_TARGETS = 'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [data-gamekit-ui]';
var BUTTON_BITS = [1, 4, 2, 8, 16];
function createDOMInput(...args) {
  return new DOMInput().open(...args);
}
var DOMInput = class {
  #target;
  #state;
  #excludeTarget;
  #preventDefault;
  #touchAction;
  #onGesture;
  #onHoldChange;
  #hold = null;
  #onPointer;
  #onRelease;
  #doc;
  #keyMap;
  #buttonMap;
  #gesture;
  #activeKeys;
  #pointers;
  #removers;
  #latest;
  #lastTap;
  #disposed;
  #oldTouchAction;
  open({
    target,
    state = new ActionState(),
    keys = {},
    pointerButtons = {},
    keyboardTarget = target?.ownerDocument,
    excludeTarget = UI_TARGETS,
    preventDefault = true,
    touchAction,
    gestures,
    onGesture,
    onHoldChange,
    onPointer,
    onRelease
  } = {}) {
    const OWNER = this;
    this.#target = target;
    this.#state = state;
    this.#excludeTarget = excludeTarget;
    this.#preventDefault = preventDefault;
    this.#touchAction = touchAction;
    this.#onGesture = onGesture;
    this.#onHoldChange = onHoldChange;
    this.#onPointer = onPointer;
    this.#onRelease = onRelease;
    this.#doc = this.#target?.ownerDocument;
    if (!this.#target?.addEventListener || !this.#target?.getBoundingClientRect || !this.#doc?.addEventListener || !keyboardTarget?.addEventListener) {
      throw new TypeError("target needs a DOM ownerDocument; keyboardTarget must be an EventTarget");
    }
    if (!(this.#state instanceof ActionState)) {
      throw new TypeError("state must be an ActionState");
    }
    if (typeof this.#excludeTarget !== "string" && typeof this.#excludeTarget !== "function" && this.#excludeTarget !== false) {
      throw new TypeError("excludeTarget must be a selector, predicate or false");
    }
    if (typeof this.#preventDefault !== "boolean") {
      throw new TypeError("preventDefault must be boolean");
    }
    if (this.#touchAction !== void 0 && typeof this.#touchAction !== "string") {
      throw new TypeError("touchAction must be a string");
    }
    if (this.#onGesture !== void 0 && typeof this.#onGesture !== "function") {
      throw new TypeError("onGesture must be a function");
    }
    for (const [NAME, CALLBACK] of Object.entries({
      onPointer: this.#onPointer,
      onHoldChange: this.#onHoldChange,
      onRelease: this.#onRelease
    })) {
      if (CALLBACK !== void 0 && typeof CALLBACK !== "function") {
        throw new TypeError(`${NAME} must be a function`);
      }
    }
    this.#keyMap = PointerBindings.bindings(keys, "keys");
    this.#buttonMap = PointerBindings.bindings(pointerButtons, "pointerButtons", true);
    this.#gesture = PointerBindings.gestureOptions(gestures);
    if (typeof this.#excludeTarget === "string" && this.#excludeTarget) {
      this.#target.matches?.(this.#excludeTarget);
    }
    this.#activeKeys = /* @__PURE__ */ new Map();
    this.#pointers = /* @__PURE__ */ new Map();
    this.#removers = [];
    this.#latest = null;
    this.#lastTap = null;
    this.#disposed = false;
    this.#oldTouchAction = this.#target.style?.touchAction;
    this.#listen(keyboardTarget, "keydown", this.#keydown);
    this.#listen(this.#doc, "keyup", this.#keyup, true);
    this.#listen(this.#target, "pointerdown", this.#pointerdown, {
      passive: false
    });
    this.#listen(this.#doc, "pointerdown", this.#unrelatedDown, true);
    this.#listen(this.#doc, "pointermove", this.#pointermove, {
      capture: true,
      passive: false
    });
    this.#listen(this.#doc, "pointerup", (event) => this.#pointerend(event, false), {
      capture: true,
      passive: false
    });
    this.#listen(this.#doc, "pointercancel", (event) => this.#pointerend(event, true), true);
    this.#listen(this.#target, "lostpointercapture", this.#lostcapture);
    this.#listen(this.#doc, "visibilitychange", (event) => {
      if (this.#doc.hidden) {
        this.#releaseAll(event);
      }
    });
    if (this.#doc.defaultView) {
      this.#listen(this.#doc.defaultView, "blur", this.#releaseAll);
      this.#listen(this.#doc.defaultView, "pagehide", this.#releaseAll);
    }
    if (this.#preventDefault && (this.#buttonMap.has(2) || this.#gesture?.button === 2)) {
      this.#listen(this.#target, "contextmenu", (event) => {
        if (!this.#excluded(event)) {
          this.#prevent(event);
        }
      });
    }
    if (this.#touchAction !== void 0 && this.#target.style) {
      this.#target.style.touchAction = this.#touchAction;
    }
    return {
      state: this.#state,
      get disposed() {
        return OWNER.#disposed;
      },
      samplePointerInto: this.#samplePointerInto,
      sampleLatestPointerInto: this.#sampleLatestPointerInto,
      cancelGestures: this.#cancelGestures,
      releaseAll: this.#releaseAll,
      dispose: this.#dispose
    };
  }
  #listen(owner, type, callback, options) {
    owner.addEventListener(type, callback, options);
    this.#removers.push(() => owner.removeEventListener(type, callback, options));
  }
  #prevent(event) {
    if (this.#preventDefault && event.cancelable) {
      event.preventDefault();
    }
  }
  #inside(event) {
    return event.composedPath?.().includes(this.#target) || event.target === this.#target || this.#target.contains?.(event.target);
  }
  #excluded(event) {
    if (this.#excludeTarget === false || this.#excludeTarget === "") {
      return false;
    }
    if (typeof this.#excludeTarget === "function") {
      return !!(0, this.#excludeTarget)(event.target, event);
    }
    const PATH = event.composedPath?.() ?? [event.target];
    return PATH.some((node) => node?.closest?.(this.#excludeTarget));
  }
  #sample(record, out) {
    if (!record) {
      return false;
    }
    if (!out || typeof out !== "object") {
      throw new TypeError("out must be a writable object");
    }
    out.pointerId = record.pointerId;
    out.pointerType = record.pointerType;
    out.x = record.x;
    out.y = record.y;
    out.u = record.u;
    out.v = record.v;
    out.buttons = record.buttons;
    out.timeMs = record.timeMs;
    out.active = record.active;
    return true;
  }
  #notifyPointer(type, record, originalEvent, reason) {
    if (!this.#onPointer) {
      return;
    }
    const VALUE = {
      type,
      originalEvent,
      reason
    };
    this.#sample(record, VALUE);
    (0, this.#onPointer)(VALUE);
  }
  #updatePosition(record, event) {
    if (!PointerBindings.pointerPositionInto(event, this.#target, record)) {
      return false;
    }
    record.buttons = event.buttons;
    record.timeMs = event.timeStamp;
    this.#latest = record;
    return true;
  }
  #syncButtons(record, event) {
    for (const [BUTTON, ACTION] of this.#buttonMap) {
      const DOWN = (event.buttons & BUTTON_BITS[BUTTON]) !== 0;
      let source = record.sources.get(BUTTON);
      if (DOWN && !source) {
        source = /* @__PURE__ */ Symbol(`pointer:${event.pointerId}:${BUTTON}`);
        record.sources.set(BUTTON, source);
        this.#state.set(ACTION, source, true);
      } else if (!DOWN && source) {
        this.#state.releaseSource(source);
        record.sources.delete(BUTTON);
      }
    }
  }
  #releaseCapture(id) {
    try {
      if (this.#target.hasPointerCapture?.(id)) {
        this.#target.releasePointerCapture(id);
      }
    } catch {
    }
  }
  #dropPointer(record) {
    this.#pointers.delete(record.pointerId);
    record.active = false;
    for (const SOURCE of record.sources.values()) {
      this.#state.releaseSource(SOURCE);
    }
    record.sources.clear();
    this.#releaseCapture(record.pointerId);
    this.#stopHold(record);
  }
  #releaseAll = (event) => {
    const RELEASED = this.#onPointer ? [...this.#pointers.values()] : [];
    for (const SOURCE of this.#activeKeys.values()) {
      this.#state.releaseSource(SOURCE);
    }
    this.#activeKeys.clear();
    for (const RECORD of this.#pointers.values()) {
      this.#dropPointer(RECORD);
    }
    this.#lastTap = null;
    this.#latest = null;
    const REASON = typeof event === "string" ? event : event?.type ?? "releaseAll";
    const ERRORS = [];
    for (const RECORD of RELEASED) {
      try {
        this.#notifyPointer("cancel", RECORD, event?.type ? event : null, REASON);
      } catch (error) {
        ERRORS.push(error);
      }
    }
    try {
      (0, this.#onRelease)?.({
        reason: REASON,
        originalEvent: event?.type ? event : null
      });
    } catch (error) {
      ERRORS.push(error);
    }
    if (ERRORS.length) {
      throw new AggregateError(ERRORS, "input release callbacks failed");
    }
  };
  #cancelGestures = () => {
    this.#lastTap = null;
    for (const RECORD of this.#pointers.values()) {
      this.#cancelGesture(RECORD);
    }
  };
  #stopHold(record) {
    if (this.#hold?.record !== record) {
      return;
    }
    clearTimeout(this.#hold.timer);
    this.#hold = null;
    this.#onHoldChange?.(null);
  }
  #previewHold(record) {
    if (!this.#onHoldChange) {
      return;
    }
    const POINT = {};
    this.#sample(record, POINT);
    this.#onHoldChange(POINT);
  }
  #startHold(record) {
    const TIMER = setTimeout(() => {
      if (this.#hold?.record !== record) {
        return;
      }
      this.#cancelGesture(record);
      if (!this.#doc.hidden && !this.#disposed) {
        this.#emitGesture("hold", record, record.startMs + this.#gesture.holdMs);
      }
    }, this.#gesture.holdMs);
    this.#hold = { record, timer: TIMER };
    this.#previewHold(record);
  }
  #cancelGesture(record) {
    record.gestureCanceled = true;
    this.#stopHold(record);
    this.#lastTap = null;
  }
  #moved(record, event) {
    return hypot(event.clientX - record.startX, event.clientY - record.startY) > this.#gesture.dragSlop;
  }
  #checkGesture(record, event) {
    if (!this.#gesture || record.gestureCanceled) {
      return;
    }
    if (!this.#gesture.track && this.#moved(record, event) || this.#gesture.hold && (record.u < 0 || record.u > 1 || record.v < 0 || record.v > 1) || (event.buttons & ~BUTTON_BITS[this.#gesture.button]) !== 0) {
      this.#cancelGesture(record);
    }
  }
  #keydown = (event) => {
    const ACTION = this.#keyMap.get(event.code);
    if (!ACTION || this.#doc.hidden || this.#excluded(event)) {
      return;
    }
    if (!this.#activeKeys.has(event.code)) {
      if (event.repeat) {
        return;
      }
      const SOURCE = /* @__PURE__ */ Symbol(`key:${event.code}`);
      this.#activeKeys.set(event.code, SOURCE);
      this.#state.set(ACTION, SOURCE, true);
    }
    this.#prevent(event);
  };
  #keyup = (event) => {
    const SOURCE = this.#activeKeys.get(event.code);
    if (!SOURCE) {
      return;
    }
    this.#state.releaseSource(SOURCE);
    this.#activeKeys.delete(event.code);
    if (!this.#excluded(event)) {
      this.#prevent(event);
    }
  };
  #pointerdown = (event) => {
    if (this.#doc.hidden || this.#excluded(event) || this.#pointers.has(event.pointerId)) {
      return;
    }
    if (!this.#buttonMap.has(event.button) && (!this.#gesture || event.button !== this.#gesture.button)) {
      return;
    }
    const RECORD = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      active: true,
      sources: /* @__PURE__ */ new Map(),
      startX: event.clientX,
      startY: event.clientY,
      startMs: event.timeStamp,
      gestureCanceled: !this.#gesture || event.button !== this.#gesture.button || this.#gesture.pointerType !== void 0 && event.pointerType !== this.#gesture.pointerType || (this.#gesture.track ? !!this.#hold : this.#pointers.size > 0)
    };
    if (!this.#updatePosition(RECORD, event)) {
      return;
    }
    if (this.#pointers.size && !this.#gesture?.track) {
      for (const OTHER of this.#pointers.values()) {
        this.#cancelGesture(OTHER);
      }
    }
    this.#pointers.set(event.pointerId, RECORD);
    this.#syncButtons(RECORD, event);
    this.#checkGesture(RECORD, event);
    try {
      this.#target.setPointerCapture?.(event.pointerId);
    } catch {
    }
    this.#prevent(event);
    if (this.#gesture?.hold && !RECORD.gestureCanceled) {
      this.#startHold(RECORD);
    }
    this.#notifyPointer("down", RECORD, event);
  };
  #pointermove = (event) => {
    const RECORD = this.#pointers.get(event.pointerId);
    if (!RECORD) {
      if (this.#inside(event) && !this.#excluded(event)) {
        const HOVER = this.#latest && !this.#latest.active && this.#latest.pointerId === event.pointerId ? this.#latest : {
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          active: false
        };
        if (this.#updatePosition(HOVER, event)) {
          this.#notifyPointer("move", HOVER, event);
        }
      }
      return;
    }
    if (!this.#updatePosition(RECORD, event)) {
      this.#cancelGesture(RECORD);
    }
    this.#checkGesture(RECORD, event);
    this.#syncButtons(RECORD, event);
    this.#prevent(event);
    if (this.#hold?.record === RECORD) {
      this.#previewHold(RECORD);
    }
    this.#notifyPointer("move", RECORD, event);
  };
  #pointerend(event, canceled) {
    const RECORD = this.#pointers.get(event.pointerId);
    if (!RECORD) {
      return;
    }
    const VALID_POSITION = this.#updatePosition(RECORD, event);
    this.#checkGesture(RECORD, event);
    this.#dropPointer(RECORD);
    if (!canceled) {
      this.#prevent(event);
    }
    this.#notifyPointer(canceled ? "cancel" : "up", RECORD, event, canceled ? "pointercancel" : void 0);
    if (!this.#gesture) {
      return;
    }
    const DURATION = event.timeStamp - RECORD.startMs;
    if (canceled || !VALID_POSITION || RECORD.gestureCanceled || !Number.isFinite(DURATION) || DURATION < 0 || RECORD.u < 0 || RECORD.u > 1 || RECORD.v < 0 || RECORD.v > 1) {
      this.#lastTap = null;
      return;
    }
    if (this.#gesture.hold && DURATION >= this.#gesture.holdMs) {
      this.#lastTap = null;
      this.#emitGesture("hold", RECORD, RECORD.timeMs);
      return;
    }
    if (DURATION > this.#gesture.tapMs || !this.#gesture.tap && !this.#gesture.doubleTap) {
      this.#lastTap = null;
      return;
    }
    const GAP = this.#lastTap ? event.timeStamp - this.#lastTap.timeMs : Infinity;
    const DOUBLE = !!this.#gesture.doubleTap && !!this.#lastTap && this.#lastTap.pointerType === RECORD.pointerType && GAP >= 0 && GAP <= this.#gesture.doubleTapMs && hypot(event.clientX - this.#lastTap.clientX, event.clientY - this.#lastTap.clientY) <= this.#gesture.doubleTapSlop;
    const TYPE = DOUBLE ? "doubleTap" : "tap";
    this.#lastTap = DOUBLE ? null : {
      timeMs: event.timeStamp,
      clientX: event.clientX,
      clientY: event.clientY,
      pointerType: RECORD.pointerType
    };
    this.#emitGesture(TYPE, RECORD, RECORD.timeMs);
  }
  #emitGesture(type, record, timeMs) {
    const ACTION = this.#gesture[type];
    if (ACTION) {
      this.#state.pulse(ACTION);
    }
    (0, this.#onGesture)?.({
      type,
      action: ACTION ?? null,
      pointerId: record.pointerId,
      pointerType: record.pointerType,
      x: record.x,
      y: record.y,
      u: record.u,
      v: record.v,
      timeMs
    });
  }
  #unrelatedDown = (event) => {
    if (this.#gesture?.track) {
      if (!this.#inside(event) || this.#pointers.size) {
        this.#lastTap = null;
      }
      return;
    }
    if (!this.#inside(event) || this.#excluded(event) || !this.#buttonMap.has(event.button) && this.#gesture && event.button !== this.#gesture.button) {
      this.#lastTap = null;
      for (const RECORD of this.#pointers.values()) {
        this.#cancelGesture(RECORD);
      }
    }
  };
  #lostcapture = (event) => {
    const RECORD = this.#pointers.get(event.pointerId);
    if (!RECORD) {
      return;
    }
    this.#dropPointer(RECORD);
    this.#lastTap = null;
    this.#notifyPointer("cancel", RECORD, event, "lostpointercapture");
  };
  #samplePointerInto = (pointerId, out) => {
    return this.#sample(this.#pointers.get(pointerId), out);
  };
  #sampleLatestPointerInto = (out) => {
    return this.#sample(this.#latest, out);
  };
  #dispose = () => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    for (const REMOVE of this.#removers) {
      REMOVE();
    }
    try {
      this.#releaseAll("dispose");
    } finally {
      if (this.#touchAction !== void 0 && this.#target.style?.touchAction === this.#touchAction) {
        this.#target.style.touchAction = this.#oldTouchAction;
      }
    }
  };
};

// modules/input/axis-codec.js
var AxisQuantization = class {
  static quantizeAxis(axis) {
    const CLAMPED = Math.min(1, Math.max(-1, Number.isFinite(axis) ? axis : 0));
    return Math.round(CENTRE + CLAMPED * SCALE);
  }
  static dequantizeAxis(byte) {
    return (byte - CENTRE) / SCALE;
  }
};
var QUANTIZE_AXIS = AxisQuantization.quantizeAxis;
var DEQUANTIZE_AXIS = AxisQuantization.dequantizeAxis;
var CENTRE = 128;
var SCALE = 127;
function createAxisInputCodec(...args) {
  return new AxisInputCodec(...args);
}
var AxisInputCodec = class {
  #axes;
  #buttons;
  #size;
  constructor({ axes = 2, buttons = [] } = {}) {
    this.#axes = axes;
    this.#buttons = buttons;
    if (!Number.isSafeInteger(this.#axes) || this.#axes < 1 || this.#axes > 8) {
      throw new RangeError("axes must be an integer between 1 and 8");
    }
    if (!Array.isArray(this.#buttons) || this.#buttons.length > 8) {
      throw new RangeError("buttons must be an array of at most 8 names");
    }
    this.#size = this.#axes + 1;
    this.size = this.#size;
    this.encodeHeld = this.#encodeHeld;
    this.encodeEdge = this.#encodeEdge;
    this.decode = this.#decode;
  }
  #encode(values, mask) {
    const PAYLOAD = new Uint8Array(this.#size);
    for (let i = 0; i < this.#axes; i++) {
      PAYLOAD[i] = AxisQuantization.quantizeAxis(values?.[i] ?? 0);
    }
    PAYLOAD[this.#axes] = mask;
    return PAYLOAD;
  }
  #encodeHeld = (values) => {
    return this.#encode(values, 0);
  };
  #encodeEdge = (button) => {
    const INDEX = this.#buttons.indexOf(button);
    if (INDEX < 0) {
      throw new TypeError("Unknown button " + button);
    }
    return this.#encode(null, 1 << INDEX);
  };
  #decode = (payload) => {
    if (!payload || payload.length !== this.#size) {
      return null;
    }
    for (let i = 0; i < this.#axes; i++) {
      if (payload[i] === 0) {
        return null;
      }
    }
    const MASK = payload[this.#axes];
    if (MASK !== 0) {
      if (MASK & MASK - 1) {
        return null;
      }
      const INDEX = 31 - Math.clz32(MASK);
      if (INDEX >= this.#buttons.length) {
        return null;
      }
      return { edge: this.#buttons[INDEX] };
    }
    const VALUES = [];
    for (let i = 0; i < this.#axes; i++) {
      VALUES.push(AxisQuantization.dequantizeAxis(payload[i]));
    }
    return { axes: VALUES };
  };
};

// modules/input/gestures.js
var PointerGestures = class {
  /** 두 방향 사이의 부호 있는 최단 회전각. 라디안이며 회전 중심의 무시 반경은 호출자가 결정한다. */
  static angleDelta(current, previous) {
    const DIFFERENCE = current - previous;
    return atan2(sin(DIFFERENCE), cos(DIFFERENCE));
  }
  /** 축 이름과 무관한 평면 드래그. 변위와 길이 제한 비율을 분리해 게임이 발사와 표시 양쪽에 사용할 수 있다. */
  static dragInto(startX, startY, x, y, limit, out) {
    if (!(limit >= 0)) {
      throw new RangeError("limit must be non-negative");
    }
    out.dx = x - startX;
    out.dy = y - startY;
    out.distance = hypot(out.dx, out.dy);
    out.scale = out.distance > limit ? limit / out.distance : 1;
    return out;
  }
};
var ANGLE_DELTA = PointerGestures.angleDelta;
var DRAG_INTO = PointerGestures.dragInto;

// modules/input/virtual-stick.js
var VirtualStick = class {
  #radius;
  #deadzone;
  #owner = null;
  #drag = {};
  #x = 0;
  #y = 0;
  constructor({ radius = 0.5, deadzone = 0 } = {}) {
    if (!Number.isFinite(radius) || radius <= 0 || radius > 0.5) {
      throw new RangeError("radius must be in (0, 0.5]");
    }
    if (!Number.isFinite(deadzone) || deadzone < 0 || deadzone >= radius) {
      throw new RangeError("deadzone must be in [0, radius)");
    }
    this.#radius = radius;
    this.#deadzone = deadzone;
  }
  get active() {
    return this.#owner !== null;
  }
  get x() {
    return this.#x;
  }
  get y() {
    return this.#y;
  }
  /** createDOMInput의 onPointer 표본을 받아 이 스틱이 처리한 경우에만 true를 반환한다. */
  handle({ type, pointerId, u, v, active }) {
    if (!this.active) {
      if (type !== "down" || !active || !Number.isSafeInteger(pointerId)) {
        return false;
      }
      this.#owner = pointerId;
    }
    if (this.#owner !== pointerId) {
      return false;
    }
    if (type === "up" || type === "cancel" || !active || !Number.isFinite(u) || !Number.isFinite(v)) {
      this.reset();
      return true;
    }
    const DRAG = DRAG_INTO(0.5, 0.5, u, v, this.#radius, this.#drag);
    if (DRAG.distance <= this.#deadzone) {
      this.#x = this.#y = 0;
    } else {
      const STRENGTH = DRAG.scale < 1 ? 1 : (DRAG.distance - this.#deadzone) / (this.#radius - this.#deadzone);
      this.#x = DRAG.dx / DRAG.distance * STRENGTH;
      this.#y = DRAG.dy / DRAG.distance * STRENGTH;
    }
    return true;
  }
  reset() {
    this.#owner = null;
    this.#x = this.#y = 0;
  }
};

// modules/input/timed-edge.js
var TimedEdgeBuffer = class {
  #pending = null;
  #window;
  #followUp;
  #copy;
  /**
   * 설정은 ms, 시뮬레이션 시계와 command.age는 초. 복사 함수는 유효하지 않은 명령에 null을 반환한다.
   * @param {{windowMs:number, followUpMs?:number, copy?:(command:object)=>object|null}} options
   */
  constructor({ windowMs, followUpMs = windowMs, copy = (command) => structuredClone(command) }) {
    if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(followUpMs) || followUpMs < windowMs) {
      throw new RangeError("Expected 0 < windowMs <= followUpMs");
    }
    if (typeof copy !== "function") {
      throw new TypeError("Expected a command copy function");
    }
    this.#window = windowMs / 1e3;
    this.#followUp = followUpMs / 1e3;
    this.#copy = copy;
  }
  /** 새 입력이 이미 만료됐다면 이전 입력도 지운다. 잘못된 입력은 무시한다. */
  put(command, nowSeconds) {
    if (!command || typeof command !== "object") {
      return;
    }
    const AGE = command.age ?? 0;
    if (!Number.isFinite(AGE) || AGE < 0 || !Number.isFinite(nowSeconds)) {
      return;
    }
    const COPY = this.#copy(command);
    if (COPY) {
      this.#pending = AGE < this.#window ? { command: COPY, at: nowSeconds - AGE } : null;
    }
  }
  #isExpired(nowSeconds) {
    const EDGE = this.#pending;
    return EDGE !== null && nowSeconds - EDGE.at >= (EDGE.followUp ? this.#followUp : this.#window);
  }
  /** 연계 허용은 기한만 바꾼다. 이미 만료된 입력을 되살리거나 입력 시각을 갱신하지 않는다. */
  holdForChain(nowSeconds) {
    if (this.#pending && !this.#isExpired(nowSeconds)) {
      this.#pending.followUp = true;
    }
  }
  /** 연계가 끊겼으면 원래 기한을 즉시 다시 적용한다. */
  endChain(nowSeconds) {
    if (this.#pending) {
      this.#pending.followUp = false;
    }
    this.expire(nowSeconds);
  }
  /** 읽기 전용. 다음 단계로 보낼 때도 누적 경과 시간은 유지한다. */
  peek(nowSeconds) {
    const EDGE = this.#pending;
    if (!EDGE || this.#isExpired(nowSeconds)) {
      return null;
    }
    return { ...this.#copy(EDGE.command), age: Math.max(0, nowSeconds - EDGE.at) };
  }
  expire(nowSeconds) {
    if (this.#isExpired(nowSeconds)) {
      this.clear();
    }
  }
  take(nowSeconds) {
    const COMMAND = this.peek(nowSeconds);
    this.clear();
    return COMMAND;
  }
  clear() {
    this.#pending = null;
  }
  capture() {
    return structuredClone(this.#pending);
  }
  load(data) {
    this.#pending = structuredClone(data);
  }
};
export {
  ActionState,
  TimedEdgeBuffer,
  VirtualStick,
  ANGLE_DELTA as angleDelta,
  createAxisInputCodec,
  createDOMInput,
  DEQUANTIZE_AXIS as dequantizeAxis,
  DRAG_INTO as dragInto,
  POINTER_POSITION_INTO as pointerPositionInto,
  QUANTIZE_AXIS as quantizeAxis
};
