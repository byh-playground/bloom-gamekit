import { solveTwoBone } from '../../kinematics/index.js';
import { sampleClips, trainMotion } from '../../motion-training/index.js';
import { createMatcher } from '../index.js';
export const CLIPS = [
    { id: 'front', label: '앞차기', durationMs: 600, contact: 0.55, x: 0.6, y: 0.14, z: 0 },
    { id: 'round', label: '돌려차기', durationMs: 750, contact: 0.61, x: 0.63, y: 0.48, z: 0.28 },
    { id: 'side', label: '옆차기', durationMs: 750, contact: 0.58, x: 0.89, y: 0.1, z: 0.16 },
    { id: 'axe', label: '내려차기', durationMs: 900, contact: 0.68, x: 0.42, y: 0.72, z: 0 },
];
const CHANNELS = ['forward', 'up', 'lateral', 'lean', 'chamber'];
const FEATURES = ['forward', 'up', 'lateral', 'load'];
const LENGTH = 0.5;
export const REST = { x: 0.18, y: -0.96, z: 0.1 };
export function reference(clip, t) {
    const U = Math.min(1, t / clip.contact);
    const EXTEND = Math.sin((U * Math.PI) / 2) ** 2;
    const RETURN = t <= clip.contact ? 1 : Math.cos((((t - clip.contact) / (1 - clip.contact)) * Math.PI) / 2) ** 2;
    const REACH = EXTEND * RETURN;
    const BEND = Math.sin(Math.PI * U) ** 2;
    const ARC = clip.id === 'axe' ? Math.sin(Math.PI * U ** 2) ** 2 * 0.74 : BEND * 0.39;
    return [
        REST.x + (clip.x - REST.x) * REACH - 0.12 * BEND,
        REST.y + (clip.y - REST.y) * REACH + ARC,
        REST.z + (clip.z - REST.z) * REACH + (clip.id === 'round' ? 0.38 : 0) * BEND,
        -0.28 * REACH * clip.x,
        BEND,
    ];
}
function leg(point, bend) {
    const { joint: J, end: E } = solveTwoBone({ x: 0, y: 0, z: 0 }, point, { x: 1, y: 1, z: bend }, LENGTH);
    return [Math.atan2(J.x, -J.y), Math.atan2(E.x - J.x, J.y - E.y), J.z, E.z - J.z];
}
function motor() {
    const Q = leg(REST, 0),
        V = Q.map(() => 0);
    return (point, bend) => {
        const GOAL = leg(point, bend);
        for (let i = 0; i < Q.length; i++) {
            const ERROR = i < 2 ? Math.atan2(Math.sin(GOAL[i] - Q[i]), Math.cos(GOAL[i] - Q[i])) : GOAL[i] - Q[i];
            V[i] += Math.max(-300, Math.min(300, 900 * ERROR - 50 * V[i])) / 120;
            Q[i] += V[i] / 120;
        }
        const BONE = (a, z) => {
            const R = Math.sqrt(Math.max(0, LENGTH ** 2 - z ** 2));
            return { x: Math.sin(a) * R, y: -Math.cos(a) * R, z };
        };
        const KNEE = BONE(Q[0], Q[2]),
            SHIN = BONE(Q[1], Q[3]);
        return { knee: KNEE, foot: { x: KNEE.x + SHIN.x, y: KNEE.y + SHIN.y, z: KNEE.z + SHIN.z } };
    };
}
const DIST = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
function teacher() {
    const CONTACTS = CLIPS.map((c) => {
        const DRIVE = motor();
        let foot;
        for (let i = 0; i <= Math.round(c.durationMs * c.contact * 0.12); i++) {
            const [X, Y, Z, , BEND] = reference(c, i / (c.durationMs * 0.12));
            foot = DRIVE({ x: X, y: Y, z: Z }, BEND).foot;
        }
        return foot;
    });
    return ([x, y, z, load]) => [
        ...CONTACTS.map((p) => 1 - DIST(p, { x, y, z }) - 0.32 * load),
        ...CLIPS.map((c) => 0.12 * c.contact * (1 - load)),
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
            MATCH.rank([target.x, target.y, target.z * side, side === 1 ? load : 1 - load]).map((c) => ({
                ...c,
                side,
            })),
        )
        .sort((a, b) => b.score - a.score);
    let state = RANKED.find((c) => !forced || forced === c.id);
    const { side: SIDE } = state;
    const CLIP = model.clips.find((c) => c.id === state.id);
    const DRIVE = motor(),
        FRAMES = [];
    const CONTACT = MATCH.sample({ id: state.id, phase: CLIP.contact });
    const DELTA = [target.x - CONTACT[0], target.y - CONTACT[1], target.z * SIDE - CONTACT[2]];
    const SCALE = Math.min(1, 0.28 / Math.max(0.001, Math.hypot(...DELTA)));
    const INITIAL = state.phase;
    for (let i = 0; i <= Math.ceil(CLIP.durationMs * 0.24); i++) {
        const [X, Y, Z, LEAN, BEND] = MATCH.sample(state);
        const BLEND = SCALE * Math.max(0, 1 - Math.abs(state.phase - CLIP.contact) / 0.32) ** 2;
        const AIM = { x: X + DELTA[0] * BLEND, y: Y + DELTA[1] * BLEND, z: Z + DELTA[2] * BLEND };
        const { foot: FOOT, knee: KNEE } = DRIVE(AIM, BEND);
        for (const POINT of [FOOT, KNEE, AIM]) {
            POINT.z *= SIDE;
        }
        FRAMES.push({ foot: FOOT, knee: KNEE, aim: AIM, lean: LEAN, phase: state.phase, error: DIST(FOOT, target) });
        if (state.phase === 1) {
            break;
        }
        state = MATCH.advance(
            state,
            Math.max(0, (CLIP.contact - INITIAL) * CLIP.durationMs - (i * 1000) / 120),
            1000 / 120,
        );
    }
    const BEST = FRAMES.reduce((a, b) => (a.error <= b.error ? a : b));
    return { clip: CLIP, side: SIDE, frames: FRAMES, ranked: RANKED, error: BEST.error, hit: BEST.error <= 0.12 };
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
            LABEL([TARGET.x, TARGET.y, TARGET.z * side, side === 1 ? 0.35 : 0.65]).slice(0, CLIPS.length),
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
