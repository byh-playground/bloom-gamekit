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
