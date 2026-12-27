import { READY } from '../examples/rig.js';
import { createDojang } from '../examples/dojang/simulation.js';
import assert from 'node:assert/strict';

await READY;
const TICK = 1 / 120;
const MEAN = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const SLIDE = [],
    SPEED = [],
    OFFSET = [],
    HITS = [],
    HEIGHTS = [],
    COST = [],
    STABLE = [];
for (let a = 0; a < 8; a++) {
    const GAME = createDojang();
    const ANGLE = ((a + 0.5) * Math.PI) / 4;
    let previous;
    for (let i = 0; i < 124; i++) {
        const F = GAME.advance({ dt: TICK, x: Math.cos(ANGLE), z: Math.sin(ANGLE) });
        if (i > 24) {
            for (const J of [5, 8]) {
                const B = F.parts[J][0],
                    C = previous.parts[J][0];
                if (B.y < 0.083 && C.y < 0.083) {
                    SLIDE.push(Math.hypot(B.x - C.x, B.z - C.z) / TICK);
                }
            }
        }
        previous = F;
    }
    GAME.free();
}
for (let j = 0; j < 12; j++) {
    const GAME = createDojang();
    let previous,
        landing = 0,
        top = 0,
        lastOutside = -1;
    const VY = [],
        ERROR = [];
    for (let i = 0; i < 240; i++) {
        const START = performance.now();
        const F = GAME.advance({
            dt: TICK,
            x: 0,
            z: i < 12 ? ((j % 3) - 1) * 0.82 : 0,
            jump: i === 0,
            target:
                i === 2 + Math.floor(j / 3) * 5
                    ? { x: 0.328, y: 1.68, z: 0 }
                    : i === 104
                      ? { x: 0.328, y: 1.29, z: 0 }
                      : null,
        });
        COST.push(performance.now() - START);
        top = Math.max(top, F.root[1]);
        if (i > 0 && F.root[1] === 0 && !landing) {
            landing = i;
        }
        if (landing && i < 104) {
            const B = F.parts[0][0],
                C = previous.parts[0][0];
            VY.push((B.y - C.y) / TICK);
            ERROR.push(Math.hypot(B.x - F.root[0], B.z - F.root[2]));
            if (Math.abs(B.y - 0.944) > 0.025 || ERROR.at(-1) > 0.04) {
                lastOutside = i;
            }
        }
        previous = F;
    }
    GAME.free();
    HITS.push(previous.hits);
    HEIGHTS.push(top);
    STABLE.push(Math.min(104 - landing, 104 - lastOutside - 1) * 1000 * TICK);
    SPEED.push(Math.sqrt(MEAN(VY.map((x) => x * x))));
    OFFSET.push(MEAN(ERROR));
}
console.log(
    JSON.stringify({
        nearFloorSamples: SLIDE.length,
        footSpeed: MEAN(SLIDE),
        hits: HITS.reduce((a, b) => a + b),
        jumpHeight: MEAN(HEIGHTS),
        stableMsBeforeNextInput: MEAN(STABLE),
        verticalRms: MEAN(SPEED),
        horizontalError: MEAN(OFFSET),
        p95Ms: COST.sort((a, b) => a - b)[Math.floor(0.95 * COST.length)],
    }),
);
assert.ok(HITS.every((x) => x === 2) && HEIGHTS.every((x) => x > 0.75 && x < 0.95));
assert.ok(MEAN(SLIDE) < 0.85 && MEAN(OFFSET) < 0.05);
