import { cases, trial } from '../examples/scenarios.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { engine } from '../examples/taekwondo.js';
import { READY, HZ } from '../examples/rig.js';
import { CLIPS } from '../examples/clips.js';
import { createLatentMatcher } from '../index.js';
import { reference, LIBRARY } from './reference.mjs';
import { condition } from '../examples/taekwondo.js';

class Bench {
    static quantile(values, p) {
        return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
    }
}

await READY;
const RAW = await readFile(process.argv[2] || new URL('../examples/strike.json', import.meta.url));
const MODEL = JSON.parse(RAW),
    RUN = engine(MODEL);
const LMM = createLatentMatcher(MODEL);
console.log(process.version, createHash('sha256').update(RAW).digest('hex'), RAW.length, 'bytes');

const TIMES = [];
let poseError = 0,
    total = 0;
for (const [I, C] of CLIPS.entries()) {
    const [X, Y, Z] = LIBRARY[I];
    let state = LMM.project([...condition(I, 0, X, Y, Z), 0.5, 0, 0]).state;
    for (let i = 0; i < (C.durationMs * HZ) / 1000; i++) {
        const T = (i * 1000) / (HZ * C.durationMs);
        if (i) {
            state = LMM.advance(state, condition(I, T, X, Y, Z));
        }
        const FRAME = LMM.sample(state),
            GT = reference({ ...C, x: X, y: Y, z: Z }, T);
        poseError += Math.hypot(...GT.slice(0, 3).map((v, j) => v - FRAME[j]));
        total++;
    }
}
console.log('reference ankle MAE cm', (100 * poseError) / total);
const INPUT = condition(0, 0.35, 0.6, 0.3, 0.1);
const Z = LMM.project([...INPUT, 0.5, 0, 0]).state;
for (let i = 0; i < 550; i++) {
    const START = performance.now();
    for (let j = 0; j < 20; j++) {
        LMM.sample(LMM.advance(Z, INPUT));
    }
    if (i >= 50) {
        TIMES.push((performance.now() - START) * 50);
    }
}
console.log('step + decode microseconds per frame (20-frame batch P95)', Bench.quantile(TIMES, 0.95));
const CASES = cases(Number(process.argv[3] ?? 95481) >>> 0, 100);
for (const MODE of ['pad', 'move', 'ball', 'aim', 'open', 'control', 'loop', 'shortThigh', 'longThigh']) {
    const MS = [],
        ERROR = [],
        ACTIONS = new Set(),
        OUTGOING = [];
    let hits = 0,
        valid = 0,
        forward = 0,
        switched = 0,
        queries = 0,
        err = 0,
        loss = 0,
        failed = 0;
    for (const ITEM of CASES) {
        const TICK = ITEM.tick;
        const START = performance.now();
        const A = trial(RUN, MODE, ITEM);
        MS.push(performance.now() - START);
        ERROR.push(A.error * 100);
        const VX = A.frames.at(-1).ballSpeed;
        OUTGOING.push(VX);
        forward += Number(VX > 1);
        switched += Number(A.clip.id !== A.start);
        queries += A.queries;
        hits += Number(A.hit);
        valid += Number(A.valid);
        for (const F of A.frames.slice(TICK, TICK + 24)) {
            err += F.errorZ ** 2;
        }
        loss += Number(A.frames.some((f) => !f.grounded));
        failed += Number(!Number.isFinite(A.error));
        ACTIONS.add(A.clip.id + A.side);
    }
    console.log(
        MODE,
        JSON.stringify({
            hits,
            valid,
            forward,
            medianVx: Bench.quantile(OUTGOING, 0.5),
            meanCm: ERROR.reduce((a, b) => a + b) / ERROR.length,
            p95Cm: Bench.quantile(ERROR, 0.95),
            rmsTorsoCm: 100 * Math.sqrt(err / (24 * CASES.length)),
            queries,
            switched,
            actions: ACTIONS.size,
            lostSupport: loss,
            failed,
            p95Ms: Bench.quantile(MS, 0.95),
        }),
    );
}
console.log('unreachable', RUN({ x: 2, y: 0.32, z: 0.12 }).hit);
