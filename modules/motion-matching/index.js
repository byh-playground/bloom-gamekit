import * as libm from '../deterministic/libm.generated.js';
import { PHASE_VERSION, MotionFormat, MOTION_VERSION } from './motion-format.js';
import { MotionRig } from './motion-rig.js';
export { createMotionRig, driveMotionRig } from './motion-rig.js';
export { MotionTrack } from './motion-track.js';

// 학습기와 독립적으로 배포되는 단일 은닉층 추론기.
class MotionNetwork {
    static normalizePose(output) {
        for (let j = 3; j < output.length; j += 7) {
            const LEN = Math.hypot(...output.slice(j, j + 4));
            if (LEN < 1e-8) {
                throw new RangeError('회전을 복원하지 못했습니다');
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
            throw new TypeError('입력 차원 또는 유한값 오류');
        }
    }
    static checked(net, inputs, outputs) {
        if (
            !Number.isInteger(inputs) ||
            inputs < 1 ||
            !Number.isInteger(outputs) ||
            outputs < 1 ||
            net.hidden.length > 512
        ) {
            throw new RangeError('추론 차원 오류');
        }
        return new MotionNetwork(net, inputs, outputs);
    }

    constructor(net, n, m) {
        const { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS } = net;
        MotionNetwork.vector(MEAN, n);
        MotionNetwork.vector(SCALE, n);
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
            MotionNetwork.vector(ROW, n + 1);
        }
        for (const ROW of WEIGHTS) {
            MotionNetwork.vector(ROW, HIDDEN.length + 1);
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
        const X = this.#inputs,
            H = this.#activations;
        MotionNetwork.vector(input, X.length);
        for (let j = 0; j < X.length; j++) {
            X[j] = (input[j] - this.#mean[j]) / this.#scale[j];
        }
        for (let i = 0; i < H.length; i++) {
            H[i] = libm.tanh(MotionNetwork.#linear(this.#hidden[i], X));
        }
        const OUTPUT = this.#weights.map((row) => MotionNetwork.#linear(row, H));
        MotionNetwork.vector(OUTPUT, this.#outputs);
        return OUTPUT;
    };
}
/** 입력 및 출력 순서는 학습 레시피가 결정한다. 모델마다 한 번 생성한다. */
export function createMotionNetwork(net, inputs, outputs) {
    return MotionNetwork.checked(net, inputs, outputs).infer;
}

/** 모델은 불변으로 취급한다. 반환된 state는 소비자가 스냅샷에 포함한다. */
class ClipMatcher {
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
        this.#clips = CLIPS;
        this.#count = COUNT;
        this.#projector = new MotionNetwork(model.projector, FEATURES.length, COUNT * 2);
        this.#stepper = new MotionNetwork(model.stepper, COUNT + 2, 1);
        this.#decoder = new MotionNetwork(model.decompressor, COUNT + 1, CHANNELS.length);
    }
    #encode(state) {
        const I = this.#clips.findIndex((c) => c.id === state.id);
        if (I < 0 || !Number.isFinite(state.phase) || ClipMatcher.#unit(state.phase) !== state.phase) {
            throw new RangeError('동작 상태 오류');
        }
        return [...this.#clips.map((_, j) => Number(j === I)), state.phase];
    }
    sample = (state) => {
        return this.#decoder.infer(this.#encode(state));
    };
    rank = (query) => {
        const VALUES = this.#projector.infer(query);
        return this.#clips
            .map((clip, i) => ({
                id: clip.id,
                score: VALUES[i],
                phase: Math.min(clip.contact * 0.95, ClipMatcher.#unit(VALUES[this.#count + i])),
            }))
            .sort((a, b) => b.score - a.score);
    };
    advance = (state, remainingMs, dtMs) => {
        if (![remainingMs, dtMs].every((x) => Number.isFinite(x) && x >= 0)) {
            throw new RangeError('시간 단위는 양의 ms 또는 0');
        }
        const INPUT = this.#encode(state);
        const CLIP = this.#clips.find((c) => c.id === state.id);
        const RATE = this.#stepper.infer([...INPUT, remainingMs / CLIP.durationMs])[0];
        return {
            id: state.id,
            phase: ClipMatcher.#unit(state.phase + (dtMs * Math.max(0.5, Math.min(1.5, RATE))) / CLIP.durationMs),
        };
    };
}
export function createMatcher(model) {
    return new ClipMatcher(model);
}

/** 조건부 잠재 상태를 투영하고 다음 상태로 전진한다. 상태 보관과 재검색 시점은 호출자 소유. */
class LatentMatcher {
    #projector;
    #stepper;
    #decoder;
    #latentSize;
    #conditionSize;
    constructor(model) {
        const { querySize: Q, conditionSize: C, latentSize: Z, poseSize: P } = model;
        if (![Q, C, Z, P].every((n) => Number.isInteger(n) && n > 0 && n <= 512)) {
            throw new RangeError('잠재 모델 규격 오류');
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
}
export function createLatentMatcher(model) {
    return new LatentMatcher(model);
}

/** A model owns no playback state. Each controller tracks one actor. */
class MotionController {
    static create(model) {
        return model.version === PHASE_VERSION ? new PhaseController(model) : new MotionController(model);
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
            conditionSize: CONDITION_SIZE,
        } = model;
        if (model.version !== MOTION_VERSION) {
            throw new TypeError('지원하지 않는 동작 모델');
        }
        MotionFormat.checkRig(RIG);
        MotionFormat.checkNames(GOALS);
        MotionFormat.checkNames(ACTIONS);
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
            throw new RangeError('예측한 동작 길이 오류');
        }
        this.#elapsed = 0;
        this.#target = goal.slice();
        return { id: this.#actions[this.#index], score: best, durationMs: this.#durationMs };
    };
    step = (dtMs, pose, goal = this.#target) => {
        if (this.#index < 0) {
            throw new Error('start를 먼저 호출하세요');
        }
        if (!Number.isFinite(dtMs) || dtMs <= 0) {
            throw new RangeError('양의 시간 간격(ms)이 필요합니다');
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
            MotionFormat.features(this.#actions, this.#index, goal, PHASE),
        );
        const OUTPUT = this.#matcher.sample(this.#state);
        MotionNetwork.normalizePose(OUTPUT);
        return { id: this.#actions[this.#index], phase: PHASE, done: this.#elapsed >= this.#durationMs, pose: OUTPUT };
    };
}

// A discrete goal selects a learned phase trajectory once at onset. Physics remains dynamic.
class PhaseController {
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
            throw new RangeError('목표 거리 초과');
        }
        this.#elapsed = 0;
        return {
            id: this.#model.actions[this.#index],
            score: -best,
            durationMs: this.#model.prototypes[this.#index].durationMs,
        };
    }
    step(dtMs, pose, goal) {
        if (this.#index < 0 || !Number.isFinite(dtMs) || dtMs <= 0) {
            throw new RangeError('동작 시작과 양의 시간 간격이 필요합니다');
        }
        if (pose) {
            MotionFormat.checkPose(pose, this.#model.rig.length);
        }
        if (goal !== undefined) {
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
}
const CREATE_MOTION_CONTROLLER = MotionController.create;
export { CREATE_MOTION_CONTROLLER as createMotionController };

/** Ready-to-drive 3D actor with its own physical feedback and no scene ownership. */
class MotionActor {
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
            throw new RangeError('예측 시간 오류');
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
            const P = this.#position.copy(B.translation()).sub(this.#offset).applyQuaternion(this.#inverse),
                Q = this.#rotation.copy(B.rotation()).premultiply(this.#inverse),
                R = this.#model.rig[I].rest;
            const SIGN = Q.x * R[3] + Q.y * R[4] + Q.z * R[5] + Q.w * R[6] < 0 ? -1 : 1;
            POSE.push(P.x, P.y, P.z, SIGN * Q.x, SIGN * Q.y, SIGN * Q.z, SIGN * Q.w);
        }
        return POSE;
    };
    step = (goal) => {
        const FRAME = this.#control.step(this.#world.timestep * 1000, this.read(), goal);
        for (const [I, G] of this.#goals.entries()) {
            G.center.fromArray(FRAME.pose, I * 7);
            if (this.#previous && this.#lead) {
                this.#position.fromArray(this.#previous, I * 7);
                this.#position
                    .sub(G.center)
                    .multiplyScalar(-this.#lead / (this.#world.timestep * 1000))
                    .clampLength(0, 0.2);
                G.center.add(this.#position);
            }
            G.center.applyQuaternion(this.#turn).add(this.#offset);
            G.rotation.fromArray(FRAME.pose, I * 7 + 3).premultiply(this.#turn);
        }
        this.#previous = FRAME.pose.slice();
        MotionRig.driveMotionRig(this.#rig.bodies, this.#goals, this.#servo);
        return FRAME;
    };
}
export function createMotionActor(options) {
    return new MotionActor(options);
}
