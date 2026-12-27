import assert from 'node:assert/strict';
import { READY } from '../examples/rig.js';
import { createDojang } from '../examples/dojang/simulation.js';

await READY;
const MEAN = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const PEAK = [],
    STABLE = [],
    HITS = [],
    RETRY = [],
    DELAY = [];
function impulse(angle, power) {
    return { x: power * Math.cos(angle), z: power * Math.sin(angle) };
}
for (let i = 0; i < 8; i++) {
    const ANGLE = ((i + 0.5) * Math.PI) / 4;
    for (const POWER of [160, 320, 440]) {
        const GAME = createDojang();
        let peak = 0,
            last = -1,
            hits = 0;
        for (let tick = -24; tick < 116; tick++) {
            const F = GAME.advance({
                x: 0,
                z: 0,
                dt: 1 / 120,
                push: tick === 0 ? impulse(ANGLE, POWER) : null,
                target: tick === 36 ? { x: 0.328, y: 1.29, z: 0 } : null,
            });
            if (tick >= 0 && tick < 36) {
                const A = F.parts[1][0],
                    B = F.parts[0][0];
                const TORSO = Math.hypot(A.x - F.root[0] + 0.0096, A.z - F.root[2]);
                const PELVIS = Math.hypot(B.x - F.root[0], B.z - F.root[2]);
                peak = Math.max(peak, TORSO);
                if (TORSO > 0.025 || PELVIS > 0.025) {
                    last = tick;
                }
            }
            hits = F.hits;
        }
        GAME.free();
        PEAK.push(peak);
        STABLE.push(((last + 1) * 1000) / 120);
        HITS.push(hits);
    }
    // Queue a second click 50 ms after impact during wind-up, extension or landing.
    for (const T of [12, 46, 83]) {
        const GAME = createDojang();
        let retry = false,
            delay = null;
        for (let tick = 0; tick < 208; tick++) {
            const F = GAME.advance({
                x: 0,
                z: 0,
                dt: 1 / 120,
                jump: T === 83 && tick === 10,
                push: tick === T ? impulse(ANGLE, 400) : null,
                target:
                    tick === 10 || tick === T + 6 ? { x: 0.328, y: T === 83 && tick === 10 ? 1.75 : 1.29, z: 0 } : null,
            });
            if (F.last?.id === 2) {
                delay ??= tick - T - 6;
                retry ||= F.last.hit;
            }
        }
        GAME.free();
        if (T === 83) {
            DELAY.push((delay * 1000) / 120);
        }
        RETRY.push(retry);
    }
}
console.log({
    meanPeakMeters: MEAN(PEAK),
    meanSettleMs: MEAN(STABLE),
    standingHits: HITS.filter(Boolean).length,
    secondHits: RETRY.filter(Boolean).length,
    landingClickDelayMs: MEAN(DELAY),
});
assert.ok(MEAN(PEAK) < 0.055 && MEAN(STABLE) < 75);
assert.ok(HITS.every((x) => x === 1) && RETRY.every(Boolean));
