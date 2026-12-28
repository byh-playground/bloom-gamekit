import { engine } from '../examples/taekwondo.js';
import { CLIPS } from '../examples/clips.js';
import { READY, HZ } from '../examples/rig.js';
import { readFile } from 'node:fs/promises';

class Impact {
    static rand() {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    }
}

await READY;
const RUN = engine(JSON.parse(await readFile(process.argv[2], 'utf8')));
const ROWS = [];
let seed = 783;

for (let i = 0; i < 280; i++) {
    const PAD = { x: 0.28 + Impact.rand() * 0.77, y: -0.22 + Impact.rand() * 0.99, z: Impact.rand() * 0.9 - 0.45 };
    for (const [J, C] of CLIPS.entries()) {
        const { frames: F } = RUN(PAD, 0.5, C.id, { side: 1 });
        const K = F.findIndex((f) => f.hit);
        let score = -0.65;
        if (K > 0) {
            const N = F[K].foot.clone().sub(PAD).normalize().negate();
            const V = F[K].foot
                .clone()
                .sub(F[K - 1].foot)
                .multiplyScalar(HZ);
            score =
                Math.max(-1, Math.min(1, (N.x * V.dot(N)) / 5)) - Math.min(0.6, Math.abs(F[K].phase - C.contact) * 2);
        }
        ROWS.push([...CLIPS.map((_, k) => Number(J === k)), PAD.x, PAD.y, PAD.z, score]);
    }
}
console.log(JSON.stringify(ROWS));
