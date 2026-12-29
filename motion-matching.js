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

// modules/motion-matching/motion-rig.js
var MotionRig = class _MotionRig {
  #world;
  #bodies = [];
  bodies = this.#bodies;
  dispose = () => {
    for (const BODY of this.#bodies) {
      this.#world.removeRigidBody(BODY);
    }
    this.#bodies.length = 0;
  };
  static #local(three, parts, i, anchor) {
    return new three.Vector3().fromArray(anchor).sub(parts[i].center).applyQuaternion(parts[i].rotation.clone().invert());
  }
  constructor({ rapier, three, world, rig, origin = [0, 0, 0] }) {
    MotionFormat.checkRig(rig);
    MotionFormat.checkVector(origin, 3);
    const PARTS = rig.map((b) => ({
      center: new three.Vector3().fromArray(b.rest),
      rotation: new three.Quaternion().fromArray(b.rest, 3)
    }));
    this.#world = world;
    try {
      for (const [I, P] of rig.entries()) {
        const BODY = world.createRigidBody(
          rapier.RigidBodyDesc.dynamic().setTranslation(
            ...PARTS[I].center.clone().add(new three.Vector3(...origin)).toArray()
          ).setRotation(PARTS[I].rotation).setCanSleep(false)
        );
        this.#bodies.push(BODY);
        world.createCollider(
          rapier.ColliderDesc.capsule(Math.max(1e-3, P.length / 2 - P.radius * 0.55), P.radius).setMass(P.mass).setCollisionGroups(P.groups ?? 65538).setFriction(P.friction ?? 0.85),
          BODY
        );
        if (P.parent >= 0) {
          const JOINT = rapier.JointData.spherical(
            _MotionRig.#local(three, PARTS, P.parent, P.anchor),
            _MotionRig.#local(three, PARTS, I, P.anchor)
          );
          world.createImpulseJoint(JOINT, this.#bodies[P.parent], BODY, true);
        }
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** Impulse servo. A game-specific policy may adjust each control impulse before it is applied. */
  static driveMotionRig(bodies, goals, {
    adjust,
    positionGain = 43,
    rotationGain = 96,
    maxSpeed = 12,
    maxAngularSpeed = 28,
    damping = 0.6,
    angularBlend = 0.65
  } = {}) {
    if (!bodies.length || goals.length !== bodies.length) {
      throw new RangeError("강체와 자세 수 불일치");
    }
    if (![positionGain, rotationGain, maxSpeed, maxAngularSpeed, damping, angularBlend].every(
      (v) => Number.isFinite(v) && v >= 0
    ) || angularBlend > 1 || damping > 1) {
      throw new RangeError("관절 구동 설정 오류");
    }
    for (const [I, B] of bodies.entries()) {
      const GOAL = goals[I];
      const DELTA = GOAL.rotation.clone().multiply(GOAL.rotation.clone().copy(B.rotation()).invert());
      const OMEGA = GOAL.center.clone().set(DELTA.x, DELTA.y, DELTA.z).multiplyScalar(rotationGain * (DELTA.w < 0 ? -1 : 1)).clampLength(0, maxAngularSpeed);
      const VELOCITY = GOAL.center.clone().sub(B.translation()).multiplyScalar(positionGain).clampLength(0, maxSpeed);
      const CONTROL = VELOCITY.sub(B.linvel()).multiplyScalar(B.mass() * damping);
      if (adjust) {
        adjust(I, CONTROL, B);
      }
      B.applyImpulse(CONTROL, true);
      B.setAngvel(GOAL.center.clone().copy(B.angvel()).lerp(OMEGA, angularBlend), true);
    }
  }
};
function createMotionRig(options) {
  return new MotionRig(options);
}
var DRIVE_MOTION_RIG = MotionRig.driveMotionRig;

// modules/motion-matching/index.js
var MotionNetwork = class _MotionNetwork {
  static normalizePose(output) {
    for (let j = 3; j < output.length; j += 7) {
      const LEN = Math.hypot(...output.slice(j, j + 4));
      if (LEN < 1e-8) {
        throw new RangeError("회전을 복원하지 못했습니다");
      }
      for (let k = j; k < j + 4; k++) {
        output[k] /= LEN;
      }
    }
  }
  #mean;
  #scale;
  #hidden;
  #weights;
  #inputs;
  #activations;
  #outputs;
  static vector(values, size) {
    if (!Array.isArray(values) || values.length !== size || !values.every(Number.isFinite)) {
      throw new TypeError("입력 차원 또는 유한값 오류");
    }
  }
  static checked(net, inputs, outputs) {
    if (!Number.isInteger(inputs) || inputs < 1 || !Number.isInteger(outputs) || outputs < 1 || net.hidden.length > 512) {
      throw new RangeError("추론 차원 오류");
    }
    return new _MotionNetwork(net, inputs, outputs);
  }
  constructor(net, n, m) {
    const { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS } = net;
    _MotionNetwork.vector(MEAN, n);
    _MotionNetwork.vector(SCALE, n);
    if (!SCALE.every((v) => v > 0) || !Array.isArray(HIDDEN) || !HIDDEN.length || !Array.isArray(WEIGHTS) || WEIGHTS.length !== m) {
      throw new TypeError("모델 차원 오류");
    }
    for (const ROW of HIDDEN) {
      _MotionNetwork.vector(ROW, n + 1);
    }
    for (const ROW of WEIGHTS) {
      _MotionNetwork.vector(ROW, HIDDEN.length + 1);
    }
    this.#mean = MEAN;
    this.#scale = SCALE;
    this.#hidden = HIDDEN;
    this.#weights = WEIGHTS;
    this.#inputs = new Float64Array(n);
    this.#activations = new Float64Array(HIDDEN.length);
    this.#outputs = m;
  }
  static #linear(row, features) {
    let sum = row[features.length];
    for (let j = 0; j < features.length; j++) {
      sum += row[j] * features[j];
    }
    return sum;
  }
  infer = (input) => {
    const X = this.#inputs, H = this.#activations;
    _MotionNetwork.vector(input, X.length);
    for (let j = 0; j < X.length; j++) {
      X[j] = (input[j] - this.#mean[j]) / this.#scale[j];
    }
    for (let i = 0; i < H.length; i++) {
      H[i] = tanh(_MotionNetwork.#linear(this.#hidden[i], X));
    }
    const OUTPUT = this.#weights.map((row) => _MotionNetwork.#linear(row, H));
    _MotionNetwork.vector(OUTPUT, this.#outputs);
    return OUTPUT;
  };
};
function createMotionNetwork(net, inputs, outputs) {
  return MotionNetwork.checked(net, inputs, outputs).infer;
}
var ClipMatcher = class _ClipMatcher {
  #clips;
  #count;
  #projector;
  #stepper;
  #decoder;
  static #unit(x) {
    return Math.min(1, Math.max(0, x));
  }
  constructor(model) {
    const { clips: CLIPS, features: FEATURES, channels: CHANNELS } = model;
    if (model.version !== 1 || ![FEATURES, CHANNELS, CLIPS.map((c) => c.id)].every(
      (list) => Array.isArray(list) && list.length && list.every((x) => typeof x === "string" && x.length) && new Set(list).size === list.length
    ) || !CLIPS.every(
      (c) => Number.isFinite(c.durationMs) && c.durationMs > 0 && c.contact > 0 && c.contact < 1 && Number.isFinite(c.contact)
    )) {
      throw new TypeError("동작 스키마 오류");
    }
    const COUNT = CLIPS.length;
    this.#clips = CLIPS;
    this.#count = COUNT;
    this.#projector = new MotionNetwork(model.projector, FEATURES.length, COUNT * 2);
    this.#stepper = new MotionNetwork(model.stepper, COUNT + 2, 1);
    this.#decoder = new MotionNetwork(model.decompressor, COUNT + 1, CHANNELS.length);
  }
  #encode(state) {
    const I = this.#clips.findIndex((c) => c.id === state.id);
    if (I < 0 || !Number.isFinite(state.phase) || _ClipMatcher.#unit(state.phase) !== state.phase) {
      throw new RangeError("동작 상태 오류");
    }
    return [...this.#clips.map((_, j) => Number(j === I)), state.phase];
  }
  sample = (state) => {
    return this.#decoder.infer(this.#encode(state));
  };
  rank = (query) => {
    const VALUES = this.#projector.infer(query);
    return this.#clips.map((clip, i) => ({
      id: clip.id,
      score: VALUES[i],
      phase: Math.min(clip.contact * 0.95, _ClipMatcher.#unit(VALUES[this.#count + i]))
    })).sort((a, b) => b.score - a.score);
  };
  advance = (state, remainingMs, dtMs) => {
    if (![remainingMs, dtMs].every((x) => Number.isFinite(x) && x >= 0)) {
      throw new RangeError("시간 단위는 양의 ms 또는 0");
    }
    const INPUT = this.#encode(state);
    const CLIP = this.#clips.find((c) => c.id === state.id);
    const RATE = this.#stepper.infer([...INPUT, remainingMs / CLIP.durationMs])[0];
    return {
      id: state.id,
      phase: _ClipMatcher.#unit(state.phase + dtMs * Math.max(0.5, Math.min(1.5, RATE)) / CLIP.durationMs)
    };
  };
};
function createMatcher(model) {
  return new ClipMatcher(model);
}
var LatentMatcher = class {
  #projector;
  #stepper;
  #decoder;
  #latentSize;
  #conditionSize;
  constructor(model) {
    const { querySize: Q, conditionSize: C, latentSize: Z, poseSize: P } = model;
    if (![Q, C, Z, P].every((n) => Number.isInteger(n) && n > 0 && n <= 512)) {
      throw new RangeError("잠재 모델 규격 오류");
    }
    this.#latentSize = Z;
    this.#conditionSize = C;
    this.#projector = MotionNetwork.checked(model.projector, Q, Z + 1);
    this.#stepper = MotionNetwork.checked(model.stepper, C + Z, Z);
    this.#decoder = MotionNetwork.checked(model.decoder, Z, P);
  }
  project = (query) => {
    const [SCORE, ...STATE] = this.#projector.infer(query);
    return { score: SCORE, state: STATE };
  };
  advance = (state, condition) => {
    MotionNetwork.vector(state, this.#latentSize);
    MotionNetwork.vector(condition, this.#conditionSize);
    return this.#stepper.infer([...state, ...condition]);
  };
  sample = (state) => this.#decoder.infer(state);
};
function createLatentMatcher(model) {
  return new LatentMatcher(model);
}
var MotionController = class _MotionController {
  static create(model) {
    return model.version === PHASE_VERSION ? new PhaseController(model) : new _MotionController(model);
  }
  #model;
  #rig;
  #goals;
  #actions;
  #feedback;
  #matcher;
  #duration;
  #rest;
  #state;
  #index = -1;
  #elapsed = 0;
  #durationMs = 0;
  #target;
  constructor(model) {
    const {
      rig: RIG,
      goals: GOALS,
      actions: ACTIONS,
      feedback: FEEDBACK,
      basis: BASIS,
      center: CENTER,
      poseSize: POSE_SIZE,
      latentSize: LATENT_SIZE,
      querySize: QUERY_SIZE,
      conditionSize: CONDITION_SIZE
    } = model;
    if (model.version !== MOTION_VERSION) {
      throw new TypeError("지원하지 않는 동작 모델");
    }
    MotionFormat.checkRig(RIG);
    MotionFormat.checkNames(GOALS);
    MotionFormat.checkNames(ACTIONS);
    if (POSE_SIZE !== 7 * RIG.length || BASIS.length !== LATENT_SIZE || CONDITION_SIZE !== GOALS.length + ACTIONS.length + 2 || QUERY_SIZE !== CONDITION_SIZE - 2 + LATENT_SIZE || !Number.isFinite(FEEDBACK) || FEEDBACK < 0 || FEEDBACK > 1) {
      throw new RangeError("모델과 골격 규격 불일치");
    }
    MotionFormat.checkVector(CENTER, POSE_SIZE);
    for (const ROW of BASIS) {
      MotionFormat.checkVector(ROW, POSE_SIZE);
    }
    this.#model = model;
    this.#rig = RIG;
    this.#goals = GOALS;
    this.#actions = ACTIONS;
    this.#feedback = FEEDBACK;
    this.#matcher = new LatentMatcher(model);
    this.#duration = MotionNetwork.checked({ ...model.projector, weights: [model.duration] }, QUERY_SIZE, 1);
    this.#rest = RIG.flatMap((b) => b.rest);
  }
  start = (goal, pose = this.#rest) => {
    MotionFormat.checkVector(goal, this.#goals.length);
    MotionFormat.checkPose(pose, this.#rig.length);
    const CURRENT = MotionFormat.encodePose(this.#model, pose);
    let best = -Infinity;
    for (let i = 0; i < this.#actions.length; i++) {
      const QUERY = [...MotionFormat.features(this.#actions, i, goal, 0).slice(0, -2), ...CURRENT];
      const M = this.#matcher.project(QUERY);
      if (M.score > best) {
        best = M.score;
        this.#index = i;
        this.#state = M.state;
        this.#durationMs = Math.exp(this.#duration.infer(QUERY)[0]);
      }
    }
    if (!Number.isFinite(this.#durationMs) || this.#durationMs <= 0) {
      throw new RangeError("예측한 동작 길이 오류");
    }
    this.#elapsed = 0;
    this.#target = goal.slice();
    return { id: this.#actions[this.#index], score: best, durationMs: this.#durationMs };
  };
  step = (dtMs, pose, goal = this.#target) => {
    if (this.#index < 0) {
      throw new Error("start를 먼저 호출하세요");
    }
    if (!Number.isFinite(dtMs) || dtMs <= 0) {
      throw new RangeError("양의 시간 간격(ms)이 필요합니다");
    }
    MotionFormat.checkVector(goal, this.#goals.length);
    this.#target = goal.slice();
    if (pose) {
      MotionFormat.checkPose(pose, this.#rig.length);
      const ACTUAL = MotionFormat.encodePose(this.#model, pose);
      this.#state = this.#state.map((v, i) => v + this.#feedback * (ACTUAL[i] - v));
    }
    this.#elapsed = Math.min(this.#durationMs, this.#elapsed + dtMs);
    const PHASE = this.#elapsed / this.#durationMs;
    this.#state = this.#matcher.advance(
      this.#state,
      MotionFormat.features(this.#actions, this.#index, goal, PHASE)
    );
    const OUTPUT = this.#matcher.sample(this.#state);
    MotionNetwork.normalizePose(OUTPUT);
    return { id: this.#actions[this.#index], phase: PHASE, done: this.#elapsed >= this.#durationMs, pose: OUTPUT };
  };
};
var PhaseController = class {
  #model;
  #stepper;
  #decoder;
  #index = -1;
  #elapsed = 0;
  constructor(model) {
    const { rig: RIG, actions: ACTIONS, goals: GOALS, latentSize: Z } = model;
    MotionFormat.checkRig(RIG);
    MotionFormat.checkNames(GOALS);
    MotionFormat.checkNames(ACTIONS);
    MotionFormat.checkPrototypes(model.prototypes, ACTIONS, GOALS);
    this.#model = model;
    this.#stepper = MotionNetwork.checked(model.stepper, ACTIONS.length + GOALS.length + 2, Z);
    this.#decoder = MotionNetwork.checked(model.decoder, Z, RIG.length * 7);
  }
  start(goal, pose) {
    MotionFormat.checkVector(goal, this.#model.goals.length);
    if (pose) {
      MotionFormat.checkPose(pose, this.#model.rig.length);
    }
    let best = Infinity;
    for (const [I, P] of this.#model.prototypes.entries()) {
      const DIST = Math.hypot(...goal.map((v, j) => v - P.goal[j]));
      if (DIST < best) {
        best = DIST;
        this.#index = I;
      }
    }
    if (!Number.isFinite(best)) {
      throw new RangeError("목표 거리 초과");
    }
    this.#elapsed = 0;
    return {
      id: this.#model.actions[this.#index],
      score: -best,
      durationMs: this.#model.prototypes[this.#index].durationMs
    };
  }
  step(dtMs, pose, goal) {
    if (this.#index < 0 || !Number.isFinite(dtMs) || dtMs <= 0) {
      throw new RangeError("동작 시작과 양의 시간 간격이 필요합니다");
    }
    if (pose) {
      MotionFormat.checkPose(pose, this.#model.rig.length);
    }
    if (goal !== void 0) {
      MotionFormat.checkVector(goal, this.#model.goals.length);
    }
    const P = this.#model.prototypes[this.#index];
    this.#elapsed = Math.min(P.durationMs, this.#elapsed + dtMs);
    const PHASE = this.#elapsed / P.durationMs;
    const STATE = this.#stepper.infer(MotionFormat.features(this.#model.actions, this.#index, P.goal, PHASE));
    const OUTPUT = this.#decoder.infer(STATE);
    MotionNetwork.normalizePose(OUTPUT);
    return { id: this.#model.actions[this.#index], phase: PHASE, done: PHASE === 1, pose: OUTPUT };
  }
};
var CREATE_MOTION_CONTROLLER = MotionController.create;
var MotionActor = class {
  #model;
  #world;
  #control;
  #offset;
  #turn;
  #inverse;
  #position;
  #rotation;
  #lead;
  #servo;
  #previous = null;
  #rig;
  #goals;
  constructor({ model, world, rapier, three, origin = [0, 0, 0], drive = model.drive ?? {} }) {
    this.#model = model;
    this.#world = world;
    this.#control = MotionController.create(model);
    MotionFormat.checkVector(origin, 3);
    this.#offset = new three.Vector3(...origin);
    this.#turn = new three.Quaternion();
    this.#inverse = new three.Quaternion();
    this.#position = new three.Vector3();
    this.#rotation = new three.Quaternion();
    const { leadMs: LEAD = 0, ...SERVO } = drive;
    if (!Number.isFinite(LEAD) || LEAD < 0 || LEAD > 100) {
      throw new RangeError("예측 시간 오류");
    }
    this.#lead = LEAD;
    this.#servo = SERVO;
    this.#rig = new MotionRig({ world, rapier, three, rig: model.rig, origin });
    this.bodies = this.#rig.bodies;
    this.dispose = this.#rig.dispose;
    this.#goals = model.rig.map(() => ({ center: new three.Vector3(), rotation: new three.Quaternion() }));
  }
  start = (goal) => {
    this.#previous = null;
    return this.#control.start(goal, this.read());
  };
  setRoot = (position, rotation = [0, 0, 0, 1]) => {
    MotionFormat.checkVector(position, 3);
    MotionFormat.checkVector(rotation, 4);
    MotionFormat.checkPose([...position, ...rotation], 1);
    this.#offset.fromArray(position);
    this.#turn.fromArray(rotation);
    this.#inverse.copy(this.#turn).invert();
  };
  read = () => {
    const POSE = [];
    for (const [I, B] of this.#rig.bodies.entries()) {
      const P = this.#position.copy(B.translation()).sub(this.#offset).applyQuaternion(this.#inverse), Q = this.#rotation.copy(B.rotation()).premultiply(this.#inverse), R = this.#model.rig[I].rest;
      const SIGN = Q.x * R[3] + Q.y * R[4] + Q.z * R[5] + Q.w * R[6] < 0 ? -1 : 1;
      POSE.push(P.x, P.y, P.z, SIGN * Q.x, SIGN * Q.y, SIGN * Q.z, SIGN * Q.w);
    }
    return POSE;
  };
  step = (goal) => {
    const FRAME = this.#control.step(this.#world.timestep * 1e3, this.read(), goal);
    for (const [I, G] of this.#goals.entries()) {
      G.center.fromArray(FRAME.pose, I * 7);
      if (this.#previous && this.#lead) {
        this.#position.fromArray(this.#previous, I * 7);
        this.#position.sub(G.center).multiplyScalar(-this.#lead / (this.#world.timestep * 1e3)).clampLength(0, 0.2);
        G.center.add(this.#position);
      }
      G.center.applyQuaternion(this.#turn).add(this.#offset);
      G.rotation.fromArray(FRAME.pose, I * 7 + 3).premultiply(this.#turn);
    }
    this.#previous = FRAME.pose.slice();
    MotionRig.driveMotionRig(this.#rig.bodies, this.#goals, this.#servo);
    return FRAME;
  };
};
function createMotionActor(options) {
  return new MotionActor(options);
}
export {
  createLatentMatcher,
  createMatcher,
  createMotionActor,
  CREATE_MOTION_CONTROLLER as createMotionController,
  createMotionNetwork,
  createMotionRig,
  DRIVE_MOTION_RIG as driveMotionRig
};
