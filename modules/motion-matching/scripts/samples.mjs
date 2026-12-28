import { CLIPS } from '../examples/clips.js';
import { condition } from '../examples/taekwondo.js';
import { reference, LIBRARY } from './reference.mjs';
import { READY, simulate } from '../examples/rig.js';

class Samples {
    static rand() {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 4294967296;
    }
}

await READY;
let seed = 237;

const ROWS = [];
for (const [I, C] of CLIPS.entries()) {
    const [X, Y, Z] = LIBRARY[I];
    const CLIP = { ...C, x: X, y: Y, z: Z };
    const BASIS = Array.from({ length: 120 }, (_, i) => ({ phase: i / 120, channels: reference(CLIP, i / 120) }));
    const CONTACT = simulate(BASIS, 1, CLIP)
        .filter((f) => Math.abs(f.phase - C.contact) < 0.08)
        .reduce((a, b) => (a.error < b.error ? a : b)).foot;
    for (let i = 0; i < 4200; i++) {
        const T = Samples.rand(),
            A = 0.22 + Samples.rand() * 0.91,
            B = -0.3 + Samples.rand() * 1.16,
            D = Samples.rand() * 1.06 - 0.53;
        const LOAD = Samples.rand(),
            E = (Samples.rand() - 0.5) * 0.16,
            V = (Samples.rand() - 0.5) * 12;
        const DIST = Math.hypot(A - CONTACT.x, B - CONTACT.y, D - CONTACT.z - E - V * 0.035);
        function pose(t) {
            const P = reference(CLIP, t);
            const BLEND = Math.cos((Math.min(1, Math.abs(t - C.contact) / 0.265) * Math.PI) / 2) ** 2;
            const SCALE = BLEND * Math.min(1, 0.44 / Math.max(0.001, Math.hypot(A - X, B - Y, D - Z)));
            P[0] += (A - X) * SCALE;
            P[1] += (B - Y) * SCALE;
            P[2] += (D - Z) * SCALE;
            return P;
        }
        const START = i % 4 === 0 ? 0 : Samples.rand() * 0.32;
        const ENTRY = pose(START);
        ENTRY[2] += START * (E + V * 0.012);
        ENTRY[3] += START * E;
        ROWS.push([
            ...condition(I, START, A, B, D),
            LOAD,
            E,
            V,
            1 - DIST - 0.32 * LOAD,
            ...ENTRY,
            ...condition(I, T, A, B, D),
            ...pose(Math.max(0, T - 1000 / (120 * C.durationMs))),
            ...pose(T),
        ]);
    }
}
console.log(JSON.stringify(ROWS));
