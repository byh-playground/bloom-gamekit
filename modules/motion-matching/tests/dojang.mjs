import assert from 'node:assert/strict';
import { READY } from '../examples/rig.js';
import { createDojang } from '../examples/dojang/simulation.js';
await READY;
function strike(steps, y, jump = false, strafe = false) {
    const GAME = createDojang();
    try {
        let frame;
        for (let i = 0; i < Math.abs(steps); i++) {
            GAME.advance({ dt: 1 / 60, x: Math.sign(steps), z: 0 });
        }
        for (let i = 0; i < 60; i++) {
            frame = GAME.advance({
                dt: 1 / 60,
                x: 0,
                z: strafe && i < 17 ? 1 : 0,
                jump: jump && i === 0,
                target: i === 0 ? { x: 0.328, y, z: 0 } : null,
            });
        }
        assert.equal(frame.root[1], 0);
        assert.equal(frame.hits, Number(frame.last.hit));
        return frame.last;
    } finally {
        GAME.free();
    }
}
const LABELS = new Set(),
    ERRORS = [];
for (const STEPS of [0, 4, 8, 11]) {
    for (const Y of [0.83, 1.29, 1.75]) {
        const LAST = strike(STEPS, Y);
        assert.ok(LAST.hit);
        LABELS.add(LAST.label);
        ERRORS.push(Math.abs(LAST.impact.y - Y));
    }
}
assert.equal(LABELS.size, 4);
assert.ok(Math.max(...ERRORS) < 0.21);
console.log(
    'mean / max vertical foot error (m)',
    ERRORS.reduce((a, b) => a + b, 0) / ERRORS.length,
    Math.max(...ERRORS),
);
assert.equal(strike(-26, 1.29).hit, false);
assert.equal(strike(0, 1.29, false, true).hit, true);
const AIR = strike(0, 1.75, true);
assert.ok(AIR.air && AIR.hit);
