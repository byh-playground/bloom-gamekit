import * as libm from '../deterministic/libm.generated.js';
// Extreme Learning Machine. 시드로 고정한 tanh 은닉층과 ridge 회귀로 학습한 출력층.
function fit(rows, width, lambda, random) {
    const N = rows[0].x.length,
        M = rows[0].y.length;
    const ARRAY = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const AVG = (f) => rows.reduce((sum, r) => sum + f(r.x), 0) / rows.length;
    const MEAN = ARRAY(N, (i) => AVG((x) => x[i]));
    const SCALE = ARRAY(N, (i) => Math.sqrt(AVG((x) => (x[i] - MEAN[i]) * (x[i] - MEAN[i]))) || 1);
    const HIDDEN = ARRAY(width, () => ARRAY(N + 1, () => (random() * 2 - 1) * 1.2));
    const K = width + 1;
    const MATRIX = ARRAY(K, () => new Float64Array(K + M));
    function features(x) {
        const INPUT = x.map((v, i) => (v - MEAN[i]) / SCALE[i]);
        return [...HIDDEN.map((row) => libm.tanh(INPUT.reduce((s, v, i) => s + v * row[i], row[N]))), 1];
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
export function trainMotion(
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
    let value = seed >>> 0;
    function random() {
        value = (Math.imul(1664525, value) + 1013904223) >>> 0;
        return value / 4294967296;
    }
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
        decompressor: train(decompressor, COUNT + 1, channels.length),
    };
}
// 기준 궤적을 일정 간격으로 표본화한다. 시간은 동작 길이에 대한 비율이다.
export function sampleClips(clips, pose, steps = 100) {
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
