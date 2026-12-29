import * as libm from '../deterministic/libm.generated.js';
import { PHASE_VERSION, MOTION_VERSION, MotionFormat } from '../motion-matching/motion-format.js';

// 학습마다 고유한 시드의 수열을 사용한다. 은닉층과 샘플링은 이 순서를 공유한다.
class TrainingSequence {
    #value;
    constructor(seed) {
        this.#value = seed >>> 0;
    }
    next = () => {
        this.#value = (Math.imul(1664525, this.#value) + 1013904223) >>> 0;
        return this.#value / 4294967296;
    };
}

class MotionTrainer {
    // Extreme Learning Machine. 시드로 고정한 tanh 은닉층과 ridge 회귀로 학습한 출력층.
    static #fit(rows, width, lambda, random, amplitude = 1.2, phaseBank) {
        const N = rows[0].x.length,
            M = rows[0].y.length;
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
        // Local phase units are gated by action identity, alongside dense state/goal units.
        if (phaseBank) {
            const { count: COUNT, offset: OFFSET } = phaseBank;
            const PER = phaseBank.locked ? Math.floor(width / COUNT) : Math.min(28, Math.floor((width * 0.7) / COUNT));
            for (let i = 0; i < COUNT; i++) {
                for (let j = 0; j < PER; j++) {
                    const ROW = HIDDEN[i * PER + j];
                    ROW.fill(0);
                    const P = N - 2,
                        A = OFFSET + i,
                        SLOPE = PER * 1.22;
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
            return [...HIDDEN.map((row) => libm.tanh(INPUT.reduce((s, v, i) => s + v * row[i], row[N]))), 1];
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
        // HᵀH + λI는 양의 정부호다. 같은 분해로 모든 채널을 푼다.
        for (let i = 0; i < K; i++) {
            const ROW = MATRIX[i],
                PIVOT = ROW[i];
            if (!(PIVOT > 0)) {
                throw new Error('학습 수치 오류');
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
            throw new Error('학습 실패');
        }
        return { mean: MEAN, scale: SCALE, hidden: HIDDEN, weights: WEIGHTS };
    }
    /** 게임이 만든 교사 표본을 세 개의 독립적인 신경망으로 학습한다. */
    static trainMotion(
        { clips, features, channels, projector, stepper, decompressor },
        { seed = 42, width = 48, lambda = 0.001 } = {},
    ) {
        if (
            !Number.isSafeInteger(seed) ||
            !Number.isInteger(width) ||
            width < 1 ||
            width > 512 ||
            !Number.isFinite(lambda) ||
            lambda <= 0
        ) {
            throw new RangeError('학습 설정 오류');
        }
        const RANDOM = new TrainingSequence(seed).next;
        const COUNT = clips.length;
        function train(rows, n, m) {
            if (
                !n ||
                !m ||
                !rows.length ||
                !rows.every(({ x, y }) => x.length === n && y.length === m && [...x, ...y].every(Number.isFinite))
            ) {
                throw new TypeError('학습 표본 오류');
            }
            return MotionTrainer.#fit(rows, width, lambda, RANDOM);
        }
        return {
            version: 1,
            clips,
            features,
            channels,
            training: { seed, width, lambda, samples: [projector.length, stepper.length, decompressor.length] },
            projector: train(projector, features.length, 2 * COUNT),
            stepper: train(stepper, COUNT + 2, 1),
            decompressor: train(decompressor, COUNT + 1, channels.length),
        };
    }
    // 기준 궤적을 일정 간격으로 표본화한다. 시간은 동작 길이에 대한 비율이다.
    static sampleClips(clips, pose, steps = 100) {
        if (!Number.isInteger(steps) || steps < 2) {
            throw new RangeError('표본 간격 오류');
        }
        const STEPPER = [],
            DECOMPRESSOR = [];
        clips.forEach((clip, i) => {
            for (let j = 0; j <= steps; j++) {
                const PHASE = j / steps,
                    X = [...clips.map((_, k) => Number(i === k)), PHASE];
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
                MATRIX.map((row) => DOT(row, q)),
            );
            if (captured >= VARIANCE * 0.9995) {
                break;
            }
        }
        if (!BASIS.length) {
            throw new RangeError('동작 변화가 없는 데이터');
        }
        return { center: CENTER, basis: BASIS };
    }

    /** Train standalone projector, stepper and decoder from equally spaced skeletal samples. */
    static trainMotionController(
        { rig, goals, clips },
        {
            seed = 42,
            width = 128,
            lambda = 0.0001,
            latentSize = 12,
            reward,
            phaseLocked = false,
            feedback = phaseLocked ? 0 : 0.25,
        } = {},
    ) {
        MotionFormat.checkRig(rig);
        MotionFormat.checkNames(goals);
        if (
            !Number.isSafeInteger(seed) ||
            !Number.isInteger(width) ||
            width < 4 ||
            width > 512 ||
            !Number.isFinite(lambda) ||
            lambda <= 0 ||
            !Number.isInteger(latentSize) ||
            latentSize < 1 ||
            latentSize > 128 ||
            !Number.isFinite(feedback) ||
            feedback < 0 ||
            feedback > 1
        ) {
            throw new RangeError('학습 설정 오류');
        }
        const RANDOM = new TrainingSequence(seed).next;
        const ACTIONS = Array.from(new Set(clips.map((c) => c.id)));
        MotionFormat.checkNames(ACTIONS);
        if (phaseLocked) {
            MotionFormat.checkPrototypes(clips, ACTIONS, goals);
            if (reward || feedback !== 0 || width < ACTIONS.length * 4 || width % ACTIONS.length) {
                throw new RangeError(
                    '진행률 학습에는 동작별 동일한 폭(최소 4), 피드백 0과 고정 선택 기준이 필요합니다',
                );
            }
        }
        const POSES = [];
        const DATA = clips.map((c) => {
            MotionFormat.checkVector(c.goal, goals.length);
            if (
                !Number.isFinite(c.durationMs) ||
                c.durationMs <= 0 ||
                !Array.isArray(c.frames) ||
                c.frames.length < 3
            ) {
                throw new RangeError('동작 길이 또는 표본 수 오류');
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
        const PCA = MotionTrainer.#principal(POSES, latentSize);
        const Z = PCA.basis.length;
        const C = ACTIONS.length + goals.length + 2;
        if (C + Z > 512) {
            throw new RangeError('목표 또는 동작 수 초과');
        }
        const PROJECT = [],
            STEP = [],
            DECODE = [];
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
                        (v, k) => v + (r === 0 ? 0 : (RANDOM() - 0.5) * (0.09 + Math.abs(STATE[k] - v) * 3)),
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
                stepper: MotionTrainer.#fit(STEP, width, lambda, RANDOM, 0.28, {
                    count: ACTIONS.length,
                    offset: 0,
                    locked: true,
                }),
                decoder: MotionTrainer.#fit(DECODE, width, lambda, RANDOM, 0.14),
            };
        }
        // For each goal/action pair use the highest-reward demonstration for that action.
        const GROUPS = ACTIONS.map((id) => DATA.filter((c) => c.id === id));
        for (let n = 0; n < Math.max(192, DATA.length * 12); n++) {
            const A = DATA[n % DATA.length],
                B = DATA[Math.floor(RANDOM() * DATA.length)];
            const T = n < DATA.length ? 0 : RANDOM();
            const GOAL = A.goal.map((v, i) => v + (B.goal[i] - v) * T);
            const POSE = n % 3 ? REST : POSES[Math.floor(RANDOM() * POSES.length)];
            const CURRENT = MotionFormat.encodePose(PCA, POSE);
            for (const [I, GROUP] of GROUPS.entries()) {
                let best = -Infinity,
                    entry;
                for (const EXAMPLE of GROUP) {
                    const S = SCORE({ goal: GOAL, example: EXAMPLE, state: CURRENT, pose: POSE, rig });
                    if (!Number.isFinite(S)) {
                        throw new TypeError('유한한 보상 필요');
                    }
                    if (S > best) {
                        best = S;
                        entry = EXAMPLE;
                    }
                }
                PROJECT.push({
                    x: [...MotionFormat.features(ACTIONS, I, GOAL, 0).slice(0, -2), ...CURRENT],
                    y: [best, ...MotionFormat.encodePose(PCA, entry.frames[0]), Math.log(entry.durationMs)],
                });
            }
        }
        const LEARN = (rows, amp = 0.42) => MotionTrainer.#fit(rows, width, lambda, RANDOM, amp);
        const RAW = LEARN(PROJECT);
        // The final output is duration; expose a projector compatible with createLatentMatcher.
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
            stepper: MotionTrainer.#fit(STEP, width, lambda, RANDOM, 0.28, { count: ACTIONS.length, offset: Z }),
            decoder: LEARN(DECODE, 0.14),
        };
        return MODEL;
    }

    /** Evaluate actual fixed-tick physics rollouts outside the browser. No physics dependency is bundled. */
    static tuneMotionDrive(
        model,
        {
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
                { positionGain: 62, leadMs: 21 },
            ],
        },
    ) {
        if (
            ![MOTION_VERSION, PHASE_VERSION].includes(model.version) ||
            !Array.isArray(clips) ||
            !clips.length ||
            !Array.isArray(candidates) ||
            !candidates.length ||
            !Number.isFinite(hz) ||
            hz < 15 ||
            hz > 1000
        ) {
            throw new RangeError('물리 학습 조건 오류');
        }
        const SCORES = [];
        for (const DRIVE of candidates) {
            if (!DRIVE || Object.values(DRIVE).some((v) => !Number.isFinite(v))) {
                throw new TypeError('수치형 구동 후보만 허용합니다');
            }
            let total = 0;
            for (const EX of clips) {
                MotionFormat.checkVector(EX.goal, model.goals.length);
                if (!Number.isFinite(EX.durationMs) || EX.durationMs <= 0 || !EX.frames.length) {
                    throw new TypeError('평가 동작 오류');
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
                    const COUNT = Math.ceil((EX.durationMs * hz) / 1000);
                    let score = 0;
                    for (let tick = 0; tick < COUNT; tick++) {
                        const FRAME = ACTOR.step();
                        BEFORE?.({ tick, frame: FRAME, actor: ACTOR, world: WORLD });
                        WORLD.step();
                        const EXPECTED = EX.frames[Math.round(((EX.frames.length - 1) * (tick + 1)) / COUNT)];
                        const ACTUAL = ACTOR.read();
                        const VALUE = reward
                            ? reward({
                                  expected: EXPECTED,
                                  actual: ACTUAL,
                                  frame: FRAME,
                                  example: EX,
                                  tick,
                                  choice: CHOICE,
                                  world: WORLD,
                                  actor: ACTOR,
                              })
                            : -ACTUAL.reduce((sum, v, i) => sum + (i % 7 < 3 ? (v - EXPECTED[i]) ** 2 : 0), 0) /
                              model.rig.length;
                        if (!Number.isFinite(VALUE)) {
                            throw new TypeError('물리 보상 오류');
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
}
const TRAIN_MOTION = MotionTrainer.trainMotion;
export { TRAIN_MOTION as trainMotion };
const SAMPLE_CLIPS = MotionTrainer.sampleClips;
export { SAMPLE_CLIPS as sampleClips };
const TRAIN_MOTION_CONTROLLER = MotionTrainer.trainMotionController;
export { TRAIN_MOTION_CONTROLLER as trainMotionController };
const TUNE_MOTION_DRIVE = MotionTrainer.tuneMotionDrive;
export { TUNE_MOTION_DRIVE as tuneMotionDrive };
