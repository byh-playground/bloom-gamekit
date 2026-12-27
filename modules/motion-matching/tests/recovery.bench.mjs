import assert from 'node:assert/strict';
import { READY } from '../examples/rig.js';
import { createDojang } from '../examples/dojang/simulation.js';
await READY;
const TIMES = [],
    STEPS = [];
const MEAN = (a) => a.reduce((s, t) => s + t, 0) / a.length;
for (const CASE of ['idle', 'strafe', 'jump', 'kick', 'step']) {
    for (let i = 0; i < 8; i++) {
        const GAME = createDojang(),
            ANGLE = ((i + 0.37) * Math.PI) / 4,
            POWER = CASE === 'step' ? 440 : 780;
        let down = false,
            up = false,
            hit = false,
            lift = 0,
            shift = 0,
            heel = false,
            ready = null;
        try {
            for (let t = -50; t < 625; t++) {
                const F = GAME.advance({
                    dt: 1 / 120,
                    x: 0,
                    z: CASE === 'strafe' && t < 0 ? 0.65 : 0,
                    jump: CASE === 'jump' && t === -35,
                    push: t === 0 ? { x: POWER * Math.cos(ANGLE), z: POWER * Math.sin(ANGLE) } : null,
                    target:
                        (CASE === 'idle' ? t === 395 : t === 16) || (CASE === 'kick' && t === -37)
                            ? { x: 0.328, y: 1.29, z: 0 }
                            : null,
                });
                if (t < 0) {
                    continue;
                }
                const HIP = F.parts[0][0],
                    CHEST = F.parts[1][0],
                    A = F.parts[5][0],
                    B = F.parts[8][0];
                if (F.recovery === 'step') {
                    lift = Math.max(lift, A.y, B.y);
                    heel ||= Math.min(A.y, B.y) < 0.09 && Math.max(A.y, B.y) > 0.13;
                }
                if (F.groundedFall && HIP.y < 0.4 && CHEST.y < 0.46) {
                    down = true;
                }
                if (F.recovery === 'settle' && HIP.y > 0.85 && CHEST.y > 1.05) {
                    shift = Math.hypot(F.root[0] + 0.55, F.root[2]);
                    if (CASE === 'step' || down) {
                        up = true;
                        ready ??= t;
                    }
                }
                if (F.last?.id === (CASE === 'kick' ? 2 : 1) && F.last.hit) {
                    assert.ok(up, 'must recover support before strike');
                    hit = true;
                    break;
                }
            }
            assert.ok(hit, CASE + ' direction ' + i);
            if (CASE === 'step') {
                assert.ok(heel && lift > 0.13 && shift > 0.1 && !down);
                STEPS.push(shift);
            } else {
                assert.ok(down);
                TIMES.push(ready / 120);
            }
        } finally {
            GAME.free();
        }
    }
}
console.log({
    steps: STEPS.length,
    meanStepM: MEAN(STEPS),
    getUps: TIMES.length,
    meanSeconds: MEAN(TIMES),
    maxSeconds: Math.max(...TIMES),
});
