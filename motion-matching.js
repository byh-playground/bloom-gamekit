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
function checkVector(a, n) {
  if (!Array.isArray(a) || a.length !== n || !a.every(Number.isFinite)) {
    throw new TypeError("동작 벡터 길이 또는 수치 오류");
  }
  return a;
}
function checkNames(names) {
  if (!Array.isArray(names) || !names.length || new Set(names).size !== names.length || names.some((x) => typeof x !== "string" || !x.trim())) {
    throw new TypeError("중복 또는 빈 이름");
  }
}
function checkPose(pose, size) {
  checkVector(pose, size * 7);
  for (let i = 3; i < pose.length; i += 7) {
    if (Math.abs(Math.hypot(...pose.slice(i, i + 4)) - 1) > 1e-3) {
      throw new RangeError("회전은 단위 쿼터니언이어야 합니다");
    }
  }
}
function checkRig(rig) {
  checkNames(rig.map((b) => b.name));
  if (rig.length > 72) {
    throw new RangeError("골격 크기 초과");
  }
  for (const [I, B] of rig.entries()) {
    if (!Number.isInteger(B.parent) || (I === 0 ? B.parent !== -1 : B.parent < 0 || B.parent >= I)) {
      throw new RangeError("부모가 자식보다 먼저 와야 합니다");
    }
    checkVector(B.anchor, 3);
    checkPose(B.rest, 1);
    if (![B.length, B.radius, B.mass].every((x) => Number.isFinite(x) && x > 0) || B.friction !== void 0 && (!Number.isFinite(B.friction) || B.friction < 0) || B.groups !== void 0 && (!Number.isInteger(B.groups) || B.groups < 0 || B.groups > 4294967295)) {
      throw new RangeError("강체 규격 오류");
    }
  }
}
function features(actions, index, goal, phase) {
  return [...actions.map((_, i) => Number(i === index)), ...goal, phase, phase * phase];
}
function encodePose({ basis, center }, pose) {
  return basis.map((row) => row.reduce((sum, v, i) => sum + v * (pose[i] - center[i]), 0));
}

// modules/motion-matching/motion-rig.js
function createMotionRig({ rapier, three, world, rig, origin = [0, 0, 0] }) {
  checkRig(rig);
  checkVector(origin, 3);
  const PARTS = rig.map((b) => ({
    center: new three.Vector3().fromArray(b.rest),
    rotation: new three.Quaternion().fromArray(b.rest, 3)
  }));
  function local(i, anchor) {
    return new three.Vector3().fromArray(anchor).sub(PARTS[i].center).applyQuaternion(PARTS[i].rotation.clone().invert());
  }
  const BODIES = [];
  function dispose() {
    for (const BODY of BODIES) {
      world.removeRigidBody(BODY);
    }
    BODIES.length = 0;
  }
  try {
    for (const [I, P] of rig.entries()) {
      const BODY = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic().setTranslation(
          ...PARTS[I].center.clone().add(new three.Vector3(...origin)).toArray()
        ).setRotation(PARTS[I].rotation).setCanSleep(false)
      );
      BODIES.push(BODY);
      world.createCollider(
        rapier.ColliderDesc.capsule(Math.max(1e-3, P.length / 2 - P.radius * 0.55), P.radius).setMass(P.mass).setCollisionGroups(P.groups ?? 65538).setFriction(P.friction ?? 0.85),
        BODY
      );
      if (P.parent >= 0) {
        const JOINT = rapier.JointData.spherical(local(P.parent, P.anchor), local(I, P.anchor));
        world.createImpulseJoint(JOINT, BODIES[P.parent], BODY, true);
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }
  return { bodies: BODIES, dispose };
}
function driveMotionRig(bodies, goals, {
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
  function linear(row, features2) {
    let sum = row[features2.length];
    for (let j = 0; j < features2.length; j++) {
      sum += row[j] * features2[j];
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
function createMotionController(model) {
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
  checkRig(RIG);
  checkNames(GOALS);
  checkNames(ACTIONS);
  if (POSE_SIZE !== 7 * RIG.length || BASIS.length !== LATENT_SIZE || CONDITION_SIZE !== GOALS.length + ACTIONS.length + 2 || QUERY_SIZE !== CONDITION_SIZE - 2 + LATENT_SIZE || !Number.isFinite(FEEDBACK) || FEEDBACK < 0 || FEEDBACK > 1) {
    throw new RangeError("모델과 골격 규격 불일치");
  }
  checkVector(CENTER, POSE_SIZE);
  for (const ROW of BASIS) {
    checkVector(ROW, POSE_SIZE);
  }
  const MATCHER = createLatentMatcher(model);
  const DURATION = createMotionNetwork({ ...model.projector, weights: [model.duration] }, QUERY_SIZE, 1);
  const REST = RIG.flatMap((b) => b.rest);
  let state, index = -1, elapsed = 0, durationMs = 0, target;
  function start(goal, pose = REST) {
    checkVector(goal, GOALS.length);
    checkPose(pose, RIG.length);
    const CURRENT = encodePose(model, pose);
    let best = -Infinity;
    for (let i = 0; i < ACTIONS.length; i++) {
      const QUERY = [...features(ACTIONS, i, goal, 0).slice(0, -2), ...CURRENT];
      const M = MATCHER.project(QUERY);
      if (M.score > best) {
        best = M.score;
        index = i;
        state = M.state;
        durationMs = Math.exp(DURATION(QUERY)[0]);
      }
    }
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
      throw new RangeError("예측한 동작 길이 오류");
    }
    elapsed = 0;
    target = goal.slice();
    return { id: ACTIONS[index], score: best, durationMs };
  }
  function step(dtMs, pose, goal = target) {
    if (index < 0) {
      throw new Error("start를 먼저 호출하세요");
    }
    if (!Number.isFinite(dtMs) || dtMs <= 0) {
      throw new RangeError("양의 시간 간격(ms)이 필요합니다");
    }
    checkVector(goal, GOALS.length);
    target = goal.slice();
    if (pose) {
      checkPose(pose, RIG.length);
      const ACTUAL = encodePose(model, pose);
      state = state.map((v, i) => v + FEEDBACK * (ACTUAL[i] - v));
    }
    elapsed = Math.min(durationMs, elapsed + dtMs);
    const PHASE = elapsed / durationMs;
    state = MATCHER.advance(state, features(ACTIONS, index, goal, PHASE));
    const OUTPUT = MATCHER.sample(state);
    for (let j = 3; j < POSE_SIZE; j += 7) {
      const LEN = Math.hypot(...OUTPUT.slice(j, j + 4));
      if (LEN < 1e-8) {
        throw new RangeError("회전을 복원하지 못했습니다");
      }
      for (let k = j; k < j + 4; k++) {
        OUTPUT[k] /= LEN;
      }
    }
    return { id: ACTIONS[index], phase: PHASE, done: elapsed >= durationMs, pose: OUTPUT };
  }
  return { start, step };
}
function createMotionActor({ model, world, rapier, three, origin = [0, 0, 0], drive = model.drive ?? {} }) {
  const CONTROL = createMotionController(model);
  checkVector(origin, 3);
  const OFFSET = new three.Vector3(...origin);
  const TURN = new three.Quaternion(), INVERSE = new three.Quaternion();
  const POS = new three.Vector3(), ROT = new three.Quaternion();
  const { leadMs: LEAD = 0, ...SERVO } = drive;
  if (!Number.isFinite(LEAD) || LEAD < 0 || LEAD > 100) {
    throw new RangeError("예측 시간 오류");
  }
  function setRoot(position, rotation = [0, 0, 0, 1]) {
    checkVector(position, 3);
    checkVector(rotation, 4);
    checkPose([...position, ...rotation], 1);
    OFFSET.fromArray(position);
    TURN.fromArray(rotation);
    INVERSE.copy(TURN).invert();
  }
  let previous = null;
  const RIG = createMotionRig({ world, rapier, three, rig: model.rig, origin });
  const GOALS = model.rig.map(() => ({ center: new three.Vector3(), rotation: new three.Quaternion() }));
  function read() {
    const POSE = [];
    for (const [I, B] of RIG.bodies.entries()) {
      const P = POS.copy(B.translation()).sub(OFFSET).applyQuaternion(INVERSE), Q = ROT.copy(B.rotation()).premultiply(INVERSE), R = model.rig[I].rest;
      const SIGN = Q.x * R[3] + Q.y * R[4] + Q.z * R[5] + Q.w * R[6] < 0 ? -1 : 1;
      POSE.push(P.x, P.y, P.z, SIGN * Q.x, SIGN * Q.y, SIGN * Q.z, SIGN * Q.w);
    }
    return POSE;
  }
  function step(goal) {
    const FRAME = CONTROL.step(world.timestep * 1e3, read(), goal);
    for (const [I, G] of GOALS.entries()) {
      G.center.fromArray(FRAME.pose, I * 7);
      if (previous && LEAD) {
        POS.fromArray(previous, I * 7);
        POS.sub(G.center).multiplyScalar(-LEAD / (world.timestep * 1e3)).clampLength(0, 0.2);
        G.center.add(POS);
      }
      G.center.applyQuaternion(TURN).add(OFFSET);
      G.rotation.fromArray(FRAME.pose, I * 7 + 3).premultiply(TURN);
    }
    previous = FRAME.pose.slice();
    driveMotionRig(RIG.bodies, GOALS, SERVO);
    return FRAME;
  }
  return {
    ...RIG,
    read,
    setRoot,
    start(goal) {
      previous = null;
      return CONTROL.start(goal, read());
    },
    step
  };
}
export {
  createLatentMatcher,
  createMatcher,
  createMotionActor,
  createMotionController,
  createMotionNetwork,
  createMotionRig,
  driveMotionRig
};
