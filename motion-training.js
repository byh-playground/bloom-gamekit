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

// modules/motion-training/index.js
function fit(rows, width, lambda, random) {
  const N = rows[0].x.length, M = rows[0].y.length;
  const ARRAY = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const AVG = (f) => rows.reduce((sum, r) => sum + f(r.x), 0) / rows.length;
  const MEAN = ARRAY(N, (i) => AVG((x) => x[i]));
  const SCALE = ARRAY(N, (i) => Math.sqrt(AVG((x) => (x[i] - MEAN[i]) * (x[i] - MEAN[i]))) || 1);
  const HIDDEN = ARRAY(width, () => ARRAY(N + 1, () => (random() * 2 - 1) * 1.2));
  const K = width + 1;
  const MATRIX = ARRAY(K, () => new Float64Array(K + M));
  function features(x) {
    const INPUT = x.map((v, i) => (v - MEAN[i]) / SCALE[i]);
    return [...HIDDEN.map((row) => tanh(INPUT.reduce((s, v, i) => s + v * row[i], row[N]))), 1];
  }
  for (const { x: X, y: Y } of rows) {
    const H = features(X);
    for (let i = 0; i < K; i++) {
      const ROW = MATRIX[i];
      for (let j = 0; j < K; j++) {
        ROW[j] += H[i] * H[j];
      }
      for (let j = 0; j < M; j++) {
        ROW[K + j] += H[i] * Y[j];
      }
    }
  }
  for (let i = 0; i < K; i++) {
    MATRIX[i][i] += lambda;
  }
  for (let i = 0; i < K; i++) {
    const ROW = MATRIX[i], PIVOT = ROW[i];
    if (!(PIVOT > 0)) {
      throw new Error("학습 수치 오류");
    }
    for (let k = i; k < K + M; k++) {
      ROW[k] /= PIVOT;
    }
    for (let j = 0; j < K; j++) {
      if (i === j) {
        continue;
      }
      const FACTOR = MATRIX[j][i];
      for (let k = i; k < K + M; k++) {
        MATRIX[j][k] -= FACTOR * ROW[k];
      }
    }
  }
  const WEIGHTS = ARRAY(M, (j) => ARRAY(K, (i) => MATRIX[i][K + j]));
  if (!WEIGHTS.flat().every(Number.isFinite)) {
    throw new Error("학습 실패");
  }
  return { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS };
}
function trainMotion({ clips, features, channels, projector, stepper, decompressor }, { seed = 42, width = 48, lambda = 1e-3 } = {}) {
  if (!Number.isSafeInteger(seed) || !Number.isInteger(width) || width < 1 || width > 512 || !Number.isFinite(lambda) || lambda <= 0) {
    throw new RangeError("학습 설정 오류");
  }
  let value = seed >>> 0;
  function random() {
    value = Math.imul(1664525, value) + 1013904223 >>> 0;
    return value / 4294967296;
  }
  const COUNT = clips.length;
  function train(rows, n, m) {
    if (!n || !m || !rows.length || !rows.every(({ x, y }) => x.length === n && y.length === m && [...x, ...y].every(Number.isFinite))) {
      throw new TypeError("학습 표본 오류");
    }
    return fit(rows, width, lambda, random);
  }
  return {
    version: 1,
    clips,
    features,
    channels,
    training: { seed, width, lambda, samples: [projector.length, stepper.length, decompressor.length] },
    projector: train(projector, features.length, 2 * COUNT),
    stepper: train(stepper, COUNT + 2, 1),
    decompressor: train(decompressor, COUNT + 1, channels.length)
  };
}
function sampleClips(clips, pose, steps = 100) {
  if (!Number.isInteger(steps) || steps < 2) {
    throw new RangeError("표본 간격 오류");
  }
  const STEPPER = [], DECOMPRESSOR = [];
  clips.forEach((clip, i) => {
    for (let j = 0; j <= steps; j++) {
      const PHASE = j / steps, X = [...clips.map((_, k) => Number(i === k)), PHASE];
      DECOMPRESSOR.push({ x: X, y: pose(clip, PHASE) });
      const LEFT = Math.max(0, clip.contact - PHASE);
      for (const FACTOR of [0.5, 0.75, 1, 1.25, 1.5]) {
        const TIME = LEFT * FACTOR;
        STEPPER.push({ x: [...X, TIME], y: [1 + Math.max(-0.5, Math.min(0.5, (LEFT - TIME) * 2))] });
      }
    }
  });
  return { stepper: STEPPER, decompressor: DECOMPRESSOR };
}
export {
  sampleClips,
  trainMotion
};
