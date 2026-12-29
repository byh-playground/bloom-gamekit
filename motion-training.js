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

// modules/motion-matching/motion-format.js
var MOTION_VERSION = "bloom-motion-controller-1";
var PHASE_VERSION = "bloom-phase-controller-1";
var MotionFormat = class _MotionFormat {
  static checkPrototypes(clips, actions, goals) {
    if (clips.length !== actions.length || new Set(clips.map((c) => JSON.stringify(c.goal))).size !== clips.length) {
      throw new RangeError("목표와 동작은 일대일이어야 합니다");
    }
    for (const CLIP of clips) {
      _MotionFormat.checkVector(CLIP.goal, goals.length);
      if (!Number.isFinite(CLIP.durationMs) || CLIP.durationMs <= 0) {
        throw new RangeError("동작 길이 오류");
      }
    }
  }
  static checkVector(a, n) {
    if (!Array.isArray(a) || a.length !== n || !a.every(Number.isFinite)) {
      throw new TypeError("동작 벡터 길이 또는 수치 오류");
    }
    return a;
  }
  static checkNames(names) {
    if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length || names.some((x) => typeof x !== "string" || !x.trim())) {
      throw new TypeError("중복 또는 빈 이름");
    }
  }
  static checkPose(pose, size) {
    _MotionFormat.checkVector(pose, size * 7);
    for (let i = 3; i < pose.length; i += 7) {
      if (Math.abs(Math.hypot(...pose.slice(i, i + 4)) - 1) > 1e-3) {
        throw new RangeError("회전은 단위 쿼터니언이어야 합니다");
      }
    }
  }
  static checkRig(rig) {
    _MotionFormat.checkNames(rig.map((b) => b.name));
    if (rig.length > 72) {
      throw new RangeError("골격 크기 초과");
    }
    for (const [I, B] of rig.entries()) {
      if (!Number.isInteger(B.parent) || (I === 0 ? B.parent !== -1 : B.parent < 0 || B.parent >= I)) {
        throw new RangeError("부모가 자식보다 먼저 와야 합니다");
      }
      _MotionFormat.checkVector(B.anchor, 3);
      _MotionFormat.checkPose(B.rest, 1);
      if (![B.length, B.radius, B.mass].every((x) => Number.isFinite(x) && x > 0) || B.friction !== void 0 && (!Number.isFinite(B.friction) || B.friction < 0) || B.groups !== void 0 && (!Number.isInteger(B.groups) || B.groups < 0 || B.groups > 4294967295)) {
        throw new RangeError("강체 규격 오류");
      }
    }
  }
  static features(actions, index, goal, phase) {
    return [...actions.map((_, i) => Number(i === index)), ...goal, phase, phase * phase];
  }
  static encodePose({ basis, center }, pose) {
    return basis.map((row) => row.reduce((sum, v, i) => sum + v * (pose[i] - center[i]), 0));
  }
};

// modules/motion-training/index.js
var TrainingSequence = class {
  #value;
  constructor(seed) {
    this.#value = seed >>> 0;
  }
  next = () => {
    this.#value = Math.imul(1664525, this.#value) + 1013904223 >>> 0;
    return this.#value / 4294967296;
  };
};
var MotionTrainer = class _MotionTrainer {
  // Extreme Learning Machine. 시드로 고정한 tanh 은닉층과 ridge 회귀로 학습한 출력층.
  static #fit(rows, width, lambda, random, amplitude = 1.2, phaseBank) {
    const N = rows[0].x.length, M = rows[0].y.length;
    const ARRAY = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const AVG = (f) => rows.reduce((sum, r) => sum + f(r.x), 0) / rows.length;
    const MEAN = ARRAY(N, (i) => AVG((x) => x[i]));
    const SCALE = ARRAY(N, (i) => Math.sqrt(AVG((x) => (x[i] - MEAN[i]) * (x[i] - MEAN[i]))) || 1);
    for (let j = 0; j < N; j++) {
      if (SCALE[j] < 1e-8) {
        SCALE[j] = 1;
      }
    }
    const HIDDEN = ARRAY(width, () => ARRAY(N + 1, () => (random() * 2 - 1) * amplitude));
    if (phaseBank) {
      const { count: COUNT, offset: OFFSET } = phaseBank;
      const PER = phaseBank.locked ? Math.floor(width / COUNT) : Math.min(28, Math.floor(width * 0.7 / COUNT));
      for (let i = 0; i < COUNT; i++) {
        for (let j = 0; j < PER; j++) {
          const ROW = HIDDEN[i * PER + j];
          ROW.fill(0);
          const P = N - 2, A = OFFSET + i, SLOPE = PER * 1.22;
          ROW[P] = SLOPE * SCALE[P];
          ROW[A] = (SLOPE + 7) * SCALE[A];
          ROW[N] = SLOPE * (MEAN[P] - (j + 0.5) / PER) + (SLOPE + 7) * (MEAN[A] - 1);
        }
      }
    }
    const K = width + 1;
    const MATRIX = ARRAY(K, () => new Float64Array(K + M));
    function hiddenFeatures(x) {
      const INPUT = x.map((v, i) => (v - MEAN[i]) / SCALE[i]);
      return [...HIDDEN.map((row) => tanh(INPUT.reduce((s, v, i) => s + v * row[i], row[N]))), 1];
    }
    for (const { x: X, y: Y } of rows) {
      const H = hiddenFeatures(X);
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
  /** 게임이 만든 교사 표본을 세 개의 독립적인 신경망으로 학습한다. */
  static trainMotion({ clips, features, channels, projector, stepper, decompressor }, { seed = 42, width = 48, lambda = 1e-3 } = {}) {
    if (!Number.isSafeInteger(seed) || !Number.isInteger(width) || width < 1 || width > 512 || !Number.isFinite(lambda) || lambda <= 0) {
      throw new RangeError("학습 설정 오류");
    }
    const RANDOM = new TrainingSequence(seed).next;
    const COUNT = clips.length;
    function train(rows, n, m) {
      if (!n || !m || !rows.length || !rows.every(({ x, y }) => x.length === n && y.length === m && [...x, ...y].every(Number.isFinite))) {
        throw new TypeError("학습 표본 오류");
      }
      return _MotionTrainer.#fit(rows, width, lambda, RANDOM);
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
  // 기준 궤적을 일정 간격으로 표본화한다. 시간은 동작 길이에 대한 비율이다.
  static sampleClips(clips, pose, steps = 100) {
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
  // Principal components of the pose covariance. Orthogonal iteration also handles rigid channels.
  static #principal(rows, limit) {
    const N = rows[0].length;
    const CENTER = Array.from({ length: N }, (_, j) => rows.reduce((s, x) => s + x[j], 0) / rows.length);
    const MATRIX = CENTER.map(() => new Float64Array(N));
    for (const X of rows) {
      for (let i = 0; i < N; i++) {
        const V = (X[i] - CENTER[i]) / rows.length;
        if (V) {
          for (let j = 0; j < N; j++) {
            MATRIX[i][j] += V * (X[j] - CENTER[j]);
          }
        }
      }
    }
    const BASIS = [];
    const VARIANCE = MATRIX.reduce((s, r, i) => s + r[i], 0);
    let captured = 0;
    const DOT = (x, y) => x.reduce((s, v, i) => s + v * y[i], 0);
    for (let k = 0; k < limit; k++) {
      let q = CENTER.map((_, i) => (Math.imul(i + 1, (k + 1) * 2654435761) >>> 0) / 2147483648 - 1);
      for (let t = 0; t < 36; t++) {
        q = MATRIX.map((row) => DOT(row, q));
        for (const B of BASIS) {
          const PROJ = DOT(q, B);
          q = q.map((v, i) => v - PROJ * B[i]);
        }
        const NORM = Math.hypot(...q);
        if (NORM < 1e-11) {
          break;
        }
        q = q.map((v) => v / NORM);
      }
      if (Math.hypot(...q) < 0.99) {
        break;
      }
      BASIS.push(q);
      captured += DOT(
        q,
        MATRIX.map((row) => DOT(row, q))
      );
      if (captured >= VARIANCE * 0.9995) {
        break;
      }
    }
    if (!BASIS.length) {
      throw new RangeError("동작 변화가 없는 데이터");
    }
    return { center: CENTER, basis: BASIS };
  }
  /** Train standalone projector, stepper and decoder from equally spaced skeletal samples. */
  static trainMotionController({ rig, goals, clips }, {
    seed = 42,
    width = 128,
    lambda = 1e-4,
    latentSize = 12,
    reward,
    phaseLocked = false,
    feedback = phaseLocked ? 0 : 0.25
  } = {}) {
    MotionFormat.checkRig(rig);
    MotionFormat.checkNames(goals);
    if (!Number.isSafeInteger(seed) || !Number.isInteger(width) || width < 4 || width > 512 || !Number.isFinite(lambda) || lambda <= 0 || !Number.isInteger(latentSize) || latentSize < 1 || latentSize > 128 || !Number.isFinite(feedback) || feedback < 0 || feedback > 1) {
      throw new RangeError("학습 설정 오류");
    }
    const RANDOM = new TrainingSequence(seed).next;
    const ACTIONS = Array.from(new Set(clips.map((c) => c.id)));
    MotionFormat.checkNames(ACTIONS);
    if (phaseLocked) {
      MotionFormat.checkPrototypes(clips, ACTIONS, goals);
      if (reward || feedback !== 0 || width < ACTIONS.length * 4 || width % ACTIONS.length) {
        throw new RangeError(
          "진행률 학습에는 동작별 동일한 폭(최소 4), 피드백 0과 고정 선택 기준이 필요합니다"
        );
      }
    }
    const POSES = [];
    const DATA = clips.map((c) => {
      MotionFormat.checkVector(c.goal, goals.length);
      if (!Number.isFinite(c.durationMs) || c.durationMs <= 0 || !Array.isArray(c.frames) || c.frames.length < 3) {
        throw new RangeError("동작 길이 또는 표본 수 오류");
      }
      let prev = rig.flatMap((b) => b.rest);
      const FRAMES = c.frames.map((p) => {
        MotionFormat.checkPose(p, rig.length);
        const X = p.slice();
        for (let i = 3; i < X.length; i += 7) {
          if (X.slice(i, i + 4).reduce((s, v, j) => s + v * prev[i + j], 0) < 0) {
            for (let j = i; j < i + 4; j++) {
              X[j] *= -1;
            }
          }
        }
        prev = X;
        POSES.push(X);
        return X;
      });
      return { ...c, frames: FRAMES };
    });
    const PCA = _MotionTrainer.#principal(POSES, latentSize);
    const Z = PCA.basis.length;
    const C = ACTIONS.length + goals.length + 2;
    if (C + Z > 512) {
      throw new RangeError("목표 또는 동작 수 초과");
    }
    const PROJECT = [], STEP = [], DECODE = [];
    const REST = rig.flatMap((b) => b.rest);
    const SCORE = reward ?? (({ goal, example }) => -goal.reduce((s, v, i) => s + (v - example.goal[i]) ** 2, 0));
    for (const EX of DATA) {
      const I = ACTIONS.indexOf(EX.id);
      const STATES = EX.frames.map((p) => MotionFormat.encodePose(PCA, p));
      for (let j = 0; j < STATES.length; j++) {
        const STATE = STATES[j];
        DECODE.push({ x: STATE, y: EX.frames[j] });
        const PHASE = j / (STATES.length - 1);
        const F = MotionFormat.features(ACTIONS, I, EX.goal, PHASE);
        if (phaseLocked) {
          STEP.push({ x: F, y: STATE });
          continue;
        }
        const LAST = STATES[Math.max(0, j - 1)];
        for (let r = 0; r < 5; r++) {
          const INPUT = LAST.map(
            (v, k) => v + (r === 0 ? 0 : (RANDOM() - 0.5) * (0.09 + Math.abs(STATE[k] - v) * 3))
          );
          STEP.push({ x: [...INPUT, ...F], y: STATE });
        }
      }
    }
    if (phaseLocked) {
      return {
        version: PHASE_VERSION,
        rig: structuredClone(rig),
        goals: goals.slice(),
        actions: ACTIONS,
        prototypes: DATA.map((c) => ({ goal: c.goal.slice(), durationMs: c.durationMs })),
        latentSize: Z,
        training: { seed, width, lambda, frames: POSES.length },
        stepper: _MotionTrainer.#fit(STEP, width, lambda, RANDOM, 0.28, {
          count: ACTIONS.length,
          offset: 0,
          locked: true
        }),
        decoder: _MotionTrainer.#fit(DECODE, width, lambda, RANDOM, 0.14)
      };
    }
    const GROUPS = ACTIONS.map((id) => DATA.filter((c) => c.id === id));
    for (let n = 0; n < Math.max(192, DATA.length * 12); n++) {
      const A = DATA[n % DATA.length], B = DATA[Math.floor(RANDOM() * DATA.length)];
      const T = n < DATA.length ? 0 : RANDOM();
      const GOAL = A.goal.map((v, i) => v + (B.goal[i] - v) * T);
      const POSE = n % 3 ? REST : POSES[Math.floor(RANDOM() * POSES.length)];
      const CURRENT = MotionFormat.encodePose(PCA, POSE);
      for (const [I, GROUP] of GROUPS.entries()) {
        let best = -Infinity, entry;
        for (const EXAMPLE of GROUP) {
          const S = SCORE({ goal: GOAL, example: EXAMPLE, state: CURRENT, pose: POSE, rig });
          if (!Number.isFinite(S)) {
            throw new TypeError("유한한 보상 필요");
          }
          if (S > best) {
            best = S;
            entry = EXAMPLE;
          }
        }
        PROJECT.push({
          x: [...MotionFormat.features(ACTIONS, I, GOAL, 0).slice(0, -2), ...CURRENT],
          y: [best, ...MotionFormat.encodePose(PCA, entry.frames[0]), Math.log(entry.durationMs)]
        });
      }
    }
    const LEARN = (rows, amp = 0.42) => _MotionTrainer.#fit(rows, width, lambda, RANDOM, amp);
    const RAW = LEARN(PROJECT);
    const DURATION = RAW.weights.at(-1);
    const MODEL = {
      version: MOTION_VERSION,
      rig: structuredClone(rig),
      goals: goals.slice(),
      actions: ACTIONS,
      feedback,
      ...PCA,
      latentSize: Z,
      conditionSize: C,
      querySize: C - 2 + Z,
      poseSize: rig.length * 7,
      training: { seed, width, lambda, frames: POSES.length },
      duration: DURATION,
      projector: { ...RAW, weights: RAW.weights.slice(0, -1) },
      stepper: _MotionTrainer.#fit(STEP, width, lambda, RANDOM, 0.28, { count: ACTIONS.length, offset: Z }),
      decoder: LEARN(DECODE, 0.14)
    };
    return MODEL;
  }
  /** Evaluate actual fixed-tick physics rollouts outside the browser. No physics dependency is bundled. */
  static tuneMotionDrive(model, {
    clips,
    rapier,
    three,
    createActor,
    hz = 120,
    setup,
    reward,
    candidates = [
      {},
      { positionGain: 58, leadMs: 9 },
      { positionGain: 52, leadMs: 16 },
      { positionGain: 62, leadMs: 21 }
    ]
  }) {
    if (![MOTION_VERSION, PHASE_VERSION].includes(model.version) || !Array.isArray(clips) || !clips.length || !Array.isArray(candidates) || !candidates.length || !Number.isFinite(hz) || hz < 15 || hz > 1e3) {
      throw new RangeError("물리 학습 조건 오류");
    }
    const SCORES = [];
    for (const DRIVE of candidates) {
      if (!DRIVE || Object.values(DRIVE).some((v) => !Number.isFinite(v))) {
        throw new TypeError("수치형 구동 후보만 허용합니다");
      }
      let total = 0;
      for (const EX of clips) {
        MotionFormat.checkVector(EX.goal, model.goals.length);
        if (!Number.isFinite(EX.durationMs) || EX.durationMs <= 0 || !EX.frames.length) {
          throw new TypeError("평가 동작 오류");
        }
        for (const POSE of EX.frames) {
          MotionFormat.checkPose(POSE, model.rig.length);
        }
        const WORLD = new rapier.World({ x: 0, y: -9.81, z: 0 });
        try {
          WORLD.timestep = 1 / hz;
          const ACTOR = createActor({ model, rapier, three, world: WORLD, drive: DRIVE });
          const BEFORE = setup?.({ actor: ACTOR, world: WORLD, example: EX });
          const CHOICE = ACTOR.start(EX.goal);
          const COUNT = Math.ceil(EX.durationMs * hz / 1e3);
          let score = 0;
          for (let tick = 0; tick < COUNT; tick++) {
            const FRAME = ACTOR.step();
            BEFORE?.({ tick, frame: FRAME, actor: ACTOR, world: WORLD });
            WORLD.step();
            const EXPECTED = EX.frames[Math.round((EX.frames.length - 1) * (tick + 1) / COUNT)];
            const ACTUAL = ACTOR.read();
            const VALUE = reward ? reward({
              expected: EXPECTED,
              actual: ACTUAL,
              frame: FRAME,
              example: EX,
              tick,
              choice: CHOICE,
              world: WORLD,
              actor: ACTOR
            }) : -ACTUAL.reduce((sum, v, i) => sum + (i % 7 < 3 ? (v - EXPECTED[i]) ** 2 : 0), 0) / model.rig.length;
            if (!Number.isFinite(VALUE)) {
              throw new TypeError("물리 보상 오류");
            }
            score += VALUE;
          }
          total += score / COUNT;
        } finally {
          WORLD.free();
        }
      }
      SCORES.push(total / clips.length);
    }
    const BEST = SCORES.indexOf(Math.max(...SCORES));
    return { model: { ...model, drive: { ...candidates[BEST] }, driveHz: hz }, scores: SCORES, best: BEST };
  }
};
var TRAIN_MOTION = MotionTrainer.trainMotion;
var SAMPLE_CLIPS = MotionTrainer.sampleClips;
var TRAIN_MOTION_CONTROLLER = MotionTrainer.trainMotionController;
var TUNE_MOTION_DRIVE = MotionTrainer.tuneMotionDrive;
export {
  SAMPLE_CLIPS as sampleClips,
  TRAIN_MOTION as trainMotion,
  TRAIN_MOTION_CONTROLLER as trainMotionController,
  TUNE_MOTION_DRIVE as tuneMotionDrive
};
