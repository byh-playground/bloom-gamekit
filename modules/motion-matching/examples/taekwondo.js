import { sampleClips, trainMotion } from '../../motion-training/index.js';
import { createMatcher } from '../index.js';
import { simulate, REST, HZ } from './rig.js';
import { CLIPS } from './clips.js';
const CHANNELS = ['ankleX', 'ankleY', 'ankleZ', 'lean', 'hipYaw', 'pivot', 'kneePole', 'roll', 'shift', 'guard'];
const FEATURES = ['forward', 'up', 'lateral', 'load'];
const REST_POSE = [REST.x, REST.y, REST.z, 0, 0, 0, 0, 0, 0, 0];
// 골반 기준 발목과 몸통·골반·지지발·무릎·발목·중심 이동·팔의 기준 자세
const KEYS = {
    front: [
        [0.16, -0.24, 0.12, 0.07, 0.03, 0.14, 0, 0, 0.6, 0.05],
        [0.34, 0.035, 0.1, 0.15, 0.08, 0.22, 0, 0.04, 0.94, 0.14],
        [0.22, 0.12, 0.31, 0, 0.08, 1, 0.18],
    ],
    side: [
        [-0.08, -0.24, 0.29, 0.16, 0.8, 1.1, 1.23, 0.45, 0.68, 0.5],
        [0.1, -0.03, 0.35, 0.43, 1.43, 2.2, 1.43, 0.55, 1, 0.88],
        [0.55, 1.55, 2.55, 1.45, 0.48, 1, 1],
    ],
    round: [
        [0.03, -0.35, 0.48, 0.15, 0.36, 0.68, 1.45, 0.48, 0.6, 0.42],
        [0.24, 0.08, 0.77, 0.34, 0.81, 1.4, 1.26, 0.95, 0.93, 0.84],
        [0.32, 1.18, 1.86, 0.86, 1.14, 1, 0.93],
    ],
    axe: [
        [0.45, -0.31, 0.2, 0.16, 0.18, 0.3, 0.28, 0.18, 0.56, 0.16],
        [0.29, 0.86, 0.12, 0.34, 0.22, 0.52, 0.22, 0.1, 1, 0.44],
        [0.14, 0.25, 0.6, 0.14, -0.45, 1, 0.5],
    ],
};
export function reference(clip, t) {
    const [LIFT, CHAMBER, TURN] = KEYS[clip.id];
    const STRIKE = [clip.x - 0.085, clip.y, clip.z, ...TURN];
    const K = clip.contact;
    const FOLLOW = STRIKE.slice();
    if (clip.id === 'axe') {
        FOLLOW[1] -= 0.6;
    }
    if (clip.id === 'round') {
        FOLLOW[2] -= 0.38;
        FOLLOW[4] += 0.28;
    }
    const TRACK = [
        [0, REST_POSE],
        [K * 0.42, LIFT],
        [K * 0.69, CHAMBER],
        [K, STRIKE],
        [K + 0.07, FOLLOW],
        [K + 0.19, clip.id === 'axe' ? LIFT : CHAMBER],
        [1, REST_POSE],
    ];
    const I = TRACK.findIndex(([time], i) => i > 0 && time >= t);
    const [START, A] = TRACK[I - 1],
        [END, B] = TRACK[I];
    const F = (1 - Math.cos((Math.PI * (t - START)) / (END - START))) / 2;
    return A.map((v, j) => v + (B[j] - v) * F);
}
let contacts;
function teacher() {
    contacts ??= CLIPS.map((c) => {
        const SAMPLES = Array.from({ length: Math.ceil((c.durationMs * HZ) / 1000) }, (_, i) => {
            const T = (i * 1000) / (c.durationMs * HZ);
            return { phase: T, channels: reference(c, T) };
        });
        const FRAMES = simulate(SAMPLES, 1, c);
        const BEST = FRAMES.filter((f) => Math.abs(f.phase - c.contact) < 0.1).reduce((a, b) =>
            a.error < b.error ? a : b,
        );
        return { point: BEST.foot, hit: FRAMES.some((f) => f.hit) };
    });
    return ([x, y, z, load]) => [
        ...contacts.map(
            ({ point, hit }) => 1 - Math.hypot(point.x - x, point.y - y, point.z - z) - 0.32 * load + (hit ? 0.04 : 0),
        ),
        ...CLIPS.map((c) => 0.04 * c.contact * (1 - load)),
    ];
}
export function train(width = 48) {
    const LABEL = teacher(),
        PROJECTOR = [];
    for (let i = 0; i < 1800; i++) {
        const X = [
            0.15 + ((i * 31) % 101) / 100,
            -0.4 + ((i * 17) % 103) / 75,
            ((i * 23) % 107) / 100 - 0.53,
            (i % 11) / 10,
        ];
        PROJECTOR.push({ x: X, y: LABEL(X) });
    }
    return trainMotion(
        {
            features: FEATURES,
            channels: CHANNELS,
            clips: CLIPS,
            projector: PROJECTOR,
            ...sampleClips(CLIPS, reference),
        },
        { width },
    );
}
export function attempt(model, target, load = 0.5, forced = '') {
    const MATCH = createMatcher(model);
    const RANKED = [1, -1]
        .flatMap((side) =>
            MATCH.rank([target.x, target.y, target.z * side, side === -1 ? load : 1 - load]).map((c) => ({
                ...c,
                side,
            })),
        )
        .sort((a, b) => b.score - a.score);
    let state = RANKED.find((c) => !forced || forced === c.id);
    const { side: SIDE } = state;
    const CLIP = model.clips.find((c) => c.id === state.id);
    const SAMPLES = [];
    const CONTACT = MATCH.sample({ id: state.id, phase: CLIP.contact });
    const DELTA = [target.x - CONTACT[0] - 0.085, target.y - CONTACT[1], target.z * SIDE - CONTACT[2]];
    const SCALE = Math.min(1, 0.42 / Math.max(0.001, Math.hypot(...DELTA)));
    const INITIAL = state.phase;
    for (let i = 0; i <= Math.ceil((CLIP.durationMs * HZ) / 500); i++) {
        const VALUES = MATCH.sample(state);
        const BLEND = SCALE * Math.cos((Math.min(1, Math.abs(state.phase - CLIP.contact) / 0.255) * Math.PI) / 2) ** 2;
        for (let j = 0; j < 3; j++) {
            VALUES[j] += DELTA[j] * BLEND;
        }
        SAMPLES.push({ channels: VALUES, phase: state.phase });
        if (state.phase === 1) {
            break;
        }
        state = MATCH.advance(
            state,
            Math.max(0, (CLIP.contact - INITIAL) * CLIP.durationMs - (i * 1000) / HZ),
            1000 / HZ,
        );
    }
    const FRAMES = simulate(SAMPLES, SIDE, target);
    const BEST = FRAMES.reduce((a, b) => (a.error <= b.error ? a : b));
    return {
        clip: CLIP,
        side: SIDE,
        frames: FRAMES,
        ranked: RANKED,
        error: BEST.error,
        hit: FRAMES.some((f) => f.hit),
    };
}
export function evaluate(model) {
    const LABEL = teacher();
    let correct = 0,
        hits = 0,
        error = 0,
        pose = 0;
    const COUNT = 80;
    for (let i = 0; i < COUNT; i++) {
        const TARGET = { x: 0.32 + (i % 10) * 0.065, y: -0.12 + Math.floor(i / 10) * 0.115, z: i % 2 ? 0.16 : -0.16 };
        const RESULT = attempt(model, TARGET, 0.35);
        const SCORES = [1, -1].flatMap((side) =>
            LABEL([TARGET.x, TARGET.y, TARGET.z * side, side === -1 ? 0.35 : 0.65]).slice(0, CLIPS.length),
        );
        const BEST = SCORES.indexOf(Math.max(...SCORES));
        correct += Number(
            CLIPS[BEST % CLIPS.length].id === RESULT.clip.id && (BEST < CLIPS.length ? 1 : -1) === RESULT.side,
        );
        hits += Number(RESULT.hit);
        error += RESULT.error;
        const C = CLIPS[i % CLIPS.length],
            T = (i + 0.5) / COUNT;
        const P = createMatcher(model).sample({ id: C.id, phase: T });
        pose += reference(C, T).reduce((s, v, j) => s + Math.abs(v - P[j]), 0) / P.length;
    }
    return { count: COUNT, agreement: correct / COUNT, hits, meanError: error / COUNT, poseMae: pose / COUNT };
}

export function validateModel(model) {
    for (const [KEY, EXPECTED] of Object.entries({ features: FEATURES, channels: CHANNELS, clips: CLIPS })) {
        if (JSON.stringify(model[KEY]) !== JSON.stringify(EXPECTED)) {
            throw new Error('태권도 학습 규격이 다릅니다');
        }
    }
    if (
        ![12, 48, 96].includes(model.training.width) ||
        ![model.projector, model.stepper, model.decompressor].every((n) => n.hidden.length === model.training.width)
    ) {
        throw new Error('지원하지 않는 모델 크기');
    }
    createMatcher(model);
}
