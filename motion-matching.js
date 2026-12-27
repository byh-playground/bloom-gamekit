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
var X1P_120 = fromWords(946864128, 0);
var LN2_HI = 0.6931471803691238;
var LN2_LO = 19082149292705877e-26;
var INVLN2 = 1.4426950408889634;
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
var X1P700 = fromWords(1806696448, 0);
var X1P_700 = fromWords(338690048, 0);
var KLN2 = fromWords(1083580518, 354082187);
var EXPO2_SCALE = fromWords(2044 << 20, 0);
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

// modules/motion-matching/index.js
function vector(values, size) {
  if (!Array.isArray(values) || values.length !== size || !values.every(Number.isFinite)) {
    throw new TypeError("입력 차원 또는 유한값 오류");
  }
}
function network(net, n, m) {
  const { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS } = net;
  vector(MEAN, n);
  vector(SCALE, n);
  if (!SCALE.every((v) => v > 0) || !Array.isArray(HIDDEN) || !HIDDEN.length || !Array.isArray(WEIGHTS) || WEIGHTS.length !== m) {
    throw new TypeError("모델 차원 오류");
  }
  for (const ROW of HIDDEN) {
    vector(ROW, n + 1);
  }
  for (const ROW of WEIGHTS) {
    vector(ROW, HIDDEN.length + 1);
  }
  const X = new Float64Array(n), H = new Float64Array(HIDDEN.length);
  function linear(row, features) {
    let sum = row[features.length];
    for (let j = 0; j < features.length; j++) {
      sum += row[j] * features[j];
    }
    return sum;
  }
  return (input) => {
    vector(input, n);
    for (let j = 0; j < n; j++) {
      X[j] = (input[j] - MEAN[j]) / SCALE[j];
    }
    for (let i = 0; i < H.length; i++) {
      H[i] = tanh(linear(HIDDEN[i], X));
    }
    const OUTPUT = WEIGHTS.map((row) => linear(row, H));
    vector(OUTPUT, m);
    return OUTPUT;
  };
}
function unit(x) {
  return Math.min(1, Math.max(0, x));
}
function createMatcher(model) {
  const { clips: CLIPS, features: FEATURES, channels: CHANNELS } = model;
  if (model.version !== 1 || ![FEATURES, CHANNELS, CLIPS.map((c) => c.id)].every(
    (list) => Array.isArray(list) && list.length && list.every((x) => typeof x === "string" && x.length) && new Set(list).size === list.length
  ) || !CLIPS.every(
    (c) => Number.isFinite(c.durationMs) && c.durationMs > 0 && c.contact > 0 && c.contact < 1 && Number.isFinite(c.contact)
  )) {
    throw new TypeError("동작 스키마 오류");
  }
  const COUNT = CLIPS.length;
  const PROJECT = network(model.projector, FEATURES.length, COUNT * 2);
  const STEP = network(model.stepper, COUNT + 2, 1);
  const POSE = network(model.decompressor, COUNT + 1, CHANNELS.length);
  function encode(state) {
    const I = CLIPS.findIndex((c) => c.id === state.id);
    if (I < 0 || !Number.isFinite(state.phase) || unit(state.phase) !== state.phase) {
      throw new RangeError("동작 상태 오류");
    }
    return [...CLIPS.map((_, j) => Number(j === I)), state.phase];
  }
  function sample(state) {
    return POSE(encode(state));
  }
  function rank(query) {
    const VALUES = PROJECT(query);
    return CLIPS.map((clip, i) => ({
      id: clip.id,
      score: VALUES[i],
      phase: Math.min(clip.contact * 0.95, unit(VALUES[COUNT + i]))
    })).sort((a, b) => b.score - a.score);
  }
  function advance(state, remainingMs, dtMs) {
    if (![remainingMs, dtMs].every((x) => Number.isFinite(x) && x >= 0)) {
      throw new RangeError("시간 단위는 양의 ms 또는 0");
    }
    const INPUT = encode(state);
    const CLIP = CLIPS.find((c) => c.id === state.id);
    const RATE = STEP([...INPUT, remainingMs / CLIP.durationMs])[0];
    return {
      id: state.id,
      phase: unit(state.phase + dtMs * Math.max(0.5, Math.min(1.5, RATE)) / CLIP.durationMs)
    };
  }
  return { rank, sample, advance };
}
function createMotionNetwork(net, inputs, outputs) {
  if (!Number.isInteger(inputs) || inputs < 1 || !Number.isInteger(outputs) || outputs < 1 || net.hidden.length > 512) {
    throw new RangeError("추론 차원 오류");
  }
  return network(net, inputs, outputs);
}
function createLatentMatcher(model) {
  const { querySize: Q, conditionSize: C, latentSize: Z, poseSize: P } = model;
  if (![Q, C, Z, P].every((n) => Number.isInteger(n) && n > 0 && n <= 512)) {
    throw new RangeError("잠재 모델 규격 오류");
  }
  const PROJECT = createMotionNetwork(model.projector, Q, Z + 1);
  const STEP = createMotionNetwork(model.stepper, C + Z, Z);
  const DECODE = createMotionNetwork(model.decoder, Z, P);
  return {
    project(query) {
      const [SCORE, ...STATE] = PROJECT(query);
      return { score: SCORE, state: STATE };
    },
    advance(state, condition) {
      vector(state, Z);
      vector(condition, C);
      return STEP([...state, ...condition]);
    },
    sample(state) {
      return DECODE(state);
    }
  };
}
export {
  createLatentMatcher,
  createMatcher,
  createMotionNetwork
};
