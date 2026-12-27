import { READY } from '../examples/rig.js';
import { createDojang } from '../examples/dojang/simulation.js';
await READY;
const ROWS = [];
for (let j = 0; j < 48; j++) {
    const GAME = createDojang({
            pace(q) {
                ROWS.push(q);
                return [1, 1];
            },
        }),
        ANGLE = j * 2.4,
        POWER = 750 + (j % 6) * 16;
    for (let t = -42; t < 257; t++) {
        GAME.advance({
            dt: 1 / 120,
            x: t < 0 ? 0.5 * Math.sin(j * 2) : 0,
            z: 0,
            jump: j % 3 === 1 && t === -27,
            push: t === 0 ? { x: POWER * Math.cos(ANGLE), z: POWER * Math.sin(ANGLE) } : null,
            target: j % 3 === 2 && t === -29 ? { x: 0.328, y: 1.51, z: 0 } : null,
        });
    }
    GAME.free();
}
console.log(JSON.stringify(ROWS));
