import { REST } from '../examples/rig.js';

class Reference {
    static reference(clip, t) {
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
}
const REFERENCE = Reference.reference;
export { REFERENCE as reference };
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

export const LIBRARY = [
    [0.61, 0.12, 0.06],
    [0.62, 0.46, 0.27],
    [0.9, 0.16, 0.04],
    [0.39, 0.67, 0.04],
];
