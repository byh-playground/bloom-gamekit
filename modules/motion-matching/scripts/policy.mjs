import { engine } from '../examples/taekwondo.js';
import { READY } from '../examples/rig.js';
import { readFile, writeFile } from 'node:fs/promises';

class Policy {
    static cost(position, velocity) {
        WEIGHTS[0] = position;
        WEIGHTS[1] = velocity;
        const RUN = engine(MODEL);
        let sum = 0;
        for (const [X, Y, Z] of [
            [0.56, 0.23, 0.08],
            [0.76, 0.38, -0.14],
        ]) {
            for (const IMPULSE of [0, 32, -32, 64, -64]) {
                const RESULT = RUN({ x: X, y: Y, z: Z }, 0.5, '', { impulse: IMPULSE, tick: 12 });
                for (const F of RESULT.frames.slice(12, 36)) {
                    sum += F.errorZ ** 2 + 0.0000004 * F.residual ** 2;
                }
            }
        }
        return sum;
    }
}

await READY;
const MODEL = JSON.parse(await readFile(process.argv[2], 'utf8'));
const WEIGHTS = MODEL.policy.weights[0];

// 직접 정책 탐색. 같은 시드와 초기 조건에서 쌍으로 비교한다.
let p = 0,
    v = 0,
    best = Policy.cost(p, v);
console.log('initial', best);
for (const STEP of [8, 4, 2, 1, 0.5]) {
    for (const [A, B] of [
        [0, -1],
        [0, 1],
        [-1, 0],
        [1, 0],
        [-1, -1],
        [1, 1],
    ]) {
        const X = p + A * STEP,
            Y = v + B * STEP;
        const LOSS = Policy.cost(X, Y);
        if (LOSS < best) {
            p = X;
            v = Y;
            best = LOSS;
        }
    }
    console.log('best', p, v, best);
}
WEIGHTS[0] = p;
WEIGHTS[1] = v;
await writeFile(process.argv[3], JSON.stringify(MODEL) + '\n', { flag: 'wx' });
