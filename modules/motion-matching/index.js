import * as libm from '../deterministic/libm.generated.js';
// 학습기와 독립적으로 배포되는 단일 은닉층 추론기.
function vector(values, size) {
    if (!Array.isArray(values) || values.length !== size || !values.every(Number.isFinite)) {
        throw new TypeError('입력 차원 또는 유한값 오류');
    }
}
function network(net, n, m) {
    const { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS } = net;
    vector(MEAN, n);
    vector(SCALE, n);
    if (
        !SCALE.every((v) => v > 0) ||
        !Array.isArray(HIDDEN) ||
        !HIDDEN.length ||
        !Array.isArray(WEIGHTS) ||
        WEIGHTS.length !== m
    ) {
        throw new TypeError('모델 차원 오류');
    }
    for (const ROW of HIDDEN) {
        vector(ROW, n + 1);
    }
    for (const ROW of WEIGHTS) {
        vector(ROW, HIDDEN.length + 1);
    }
    const X = new Float64Array(n),
        H = new Float64Array(HIDDEN.length);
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
            H[i] = libm.tanh(linear(HIDDEN[i], X));
        }
        const OUTPUT = WEIGHTS.map((row) => linear(row, H));
        vector(OUTPUT, m);
        return OUTPUT;
    };
}
function unit(x) {
    return Math.min(1, Math.max(0, x));
}
/** 모델은 불변으로 취급한다. 반환된 state는 소비자가 스냅샷에 포함한다. */
export function createMatcher(model) {
    const { clips: CLIPS, features: FEATURES, channels: CHANNELS } = model;
    if (
        model.version !== 1 ||
        ![FEATURES, CHANNELS, CLIPS.map((c) => c.id)].every(
            (list) =>
                Array.isArray(list) &&
                list.length &&
                list.every((x) => typeof x === 'string' && x.length) &&
                new Set(list).size === list.length,
        ) ||
        !CLIPS.every(
            (c) =>
                Number.isFinite(c.durationMs) &&
                c.durationMs > 0 &&
                c.contact > 0 &&
                c.contact < 1 &&
                Number.isFinite(c.contact),
        )
    ) {
        throw new TypeError('동작 스키마 오류');
    }
    const COUNT = CLIPS.length;
    const PROJECT = network(model.projector, FEATURES.length, COUNT * 2);
    const STEP = network(model.stepper, COUNT + 2, 1);
    const POSE = network(model.decompressor, COUNT + 1, CHANNELS.length);
    function encode(state) {
        const I = CLIPS.findIndex((c) => c.id === state.id);
        if (I < 0 || !Number.isFinite(state.phase) || unit(state.phase) !== state.phase) {
            throw new RangeError('동작 상태 오류');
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
            phase: Math.min(clip.contact * 0.95, unit(VALUES[COUNT + i])),
        })).sort((a, b) => b.score - a.score);
    }
    function advance(state, remainingMs, dtMs) {
        if (![remainingMs, dtMs].every((x) => Number.isFinite(x) && x >= 0)) {
            throw new RangeError('시간 단위는 양의 ms 또는 0');
        }
        const INPUT = encode(state);
        const CLIP = CLIPS.find((c) => c.id === state.id);
        const RATE = STEP([...INPUT, remainingMs / CLIP.durationMs])[0];
        return {
            id: state.id,
            phase: unit(state.phase + (dtMs * Math.max(0.5, Math.min(1.5, RATE))) / CLIP.durationMs),
        };
    }
    return { rank, sample, advance };
}

/** 입력 및 출력 순서는 학습 레시피가 결정한다. 모델마다 한 번 생성한다. */
export function createMotionNetwork(net, inputs, outputs) {
    if (
        !Number.isInteger(inputs) ||
        inputs < 1 ||
        !Number.isInteger(outputs) ||
        outputs < 1 ||
        net.hidden.length > 512
    ) {
        throw new RangeError('추론 차원 오류');
    }
    return network(net, inputs, outputs);
}

/** 조건부 잠재 상태를 투영하고 다음 상태로 전진한다. 상태 보관과 재검색 시점은 호출자 소유. */
export function createLatentMatcher(model) {
    const { querySize: Q, conditionSize: C, latentSize: Z, poseSize: P } = model;
    if (![Q, C, Z, P].every((n) => Number.isInteger(n) && n > 0 && n <= 512)) {
        throw new RangeError('잠재 모델 규격 오류');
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
        },
    };
}

import { checkNames, checkPose, checkRig, checkVector, MOTION_VERSION, features, encodePose } from './motion-format.js';
import { createMotionRig, driveMotionRig } from './motion-rig.js';
export { createMotionRig, driveMotionRig };

/** A model owns no playback state. Each controller tracks one actor. */
export function createMotionController(model) {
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
        conditionSize: CONDITION_SIZE,
    } = model;
    if (model.version !== MOTION_VERSION) {
        throw new TypeError('지원하지 않는 동작 모델');
    }
    checkRig(RIG);
    checkNames(GOALS);
    checkNames(ACTIONS);
    if (
        POSE_SIZE !== 7 * RIG.length ||
        BASIS.length !== LATENT_SIZE ||
        CONDITION_SIZE !== GOALS.length + ACTIONS.length + 2 ||
        QUERY_SIZE !== CONDITION_SIZE - 2 + LATENT_SIZE ||
        !Number.isFinite(FEEDBACK) ||
        FEEDBACK < 0 ||
        FEEDBACK > 1
    ) {
        throw new RangeError('모델과 골격 규격 불일치');
    }
    checkVector(CENTER, POSE_SIZE);
    for (const ROW of BASIS) {
        checkVector(ROW, POSE_SIZE);
    }
    const MATCHER = createLatentMatcher(model);
    const DURATION = createMotionNetwork({ ...model.projector, weights: [model.duration] }, QUERY_SIZE, 1);
    const REST = RIG.flatMap((b) => b.rest);
    let state,
        index = -1,
        elapsed = 0,
        durationMs = 0,
        target;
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
            throw new RangeError('예측한 동작 길이 오류');
        }
        elapsed = 0;
        target = goal.slice();
        return { id: ACTIONS[index], score: best, durationMs };
    }
    function step(dtMs, pose, goal = target) {
        if (index < 0) {
            throw new Error('start를 먼저 호출하세요');
        }
        if (!Number.isFinite(dtMs) || dtMs <= 0) {
            throw new RangeError('양의 시간 간격(ms)이 필요합니다');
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
                throw new RangeError('회전을 복원하지 못했습니다');
            }
            for (let k = j; k < j + 4; k++) {
                OUTPUT[k] /= LEN;
            }
        }
        return { id: ACTIONS[index], phase: PHASE, done: elapsed >= durationMs, pose: OUTPUT };
    }
    return { start, step };
}

/** Ready-to-drive 3D actor with its own physical feedback and no scene ownership. */
export function createMotionActor({ model, world, rapier, three, origin = [0, 0, 0], drive = model.drive ?? {} }) {
    const CONTROL = createMotionController(model);
    checkVector(origin, 3);
    const OFFSET = new three.Vector3(...origin);
    const TURN = new three.Quaternion(),
        INVERSE = new three.Quaternion();
    const POS = new three.Vector3(),
        ROT = new three.Quaternion();
    const { leadMs: LEAD = 0, ...SERVO } = drive;
    if (!Number.isFinite(LEAD) || LEAD < 0 || LEAD > 100) {
        throw new RangeError('예측 시간 오류');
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
            const P = POS.copy(B.translation()).sub(OFFSET).applyQuaternion(INVERSE),
                Q = ROT.copy(B.rotation()).premultiply(INVERSE),
                R = model.rig[I].rest;
            const SIGN = Q.x * R[3] + Q.y * R[4] + Q.z * R[5] + Q.w * R[6] < 0 ? -1 : 1;
            POSE.push(P.x, P.y, P.z, SIGN * Q.x, SIGN * Q.y, SIGN * Q.z, SIGN * Q.w);
        }
        return POSE;
    }
    function step(goal) {
        const FRAME = CONTROL.step(world.timestep * 1000, read(), goal);
        for (const [I, G] of GOALS.entries()) {
            G.center.fromArray(FRAME.pose, I * 7);
            if (previous && LEAD) {
                POS.fromArray(previous, I * 7);
                POS.sub(G.center)
                    .multiplyScalar(-LEAD / (world.timestep * 1000))
                    .clampLength(0, 0.2);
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
        step,
    };
}
