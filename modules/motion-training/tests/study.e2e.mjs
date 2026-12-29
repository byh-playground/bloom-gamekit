import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EXECUTE = (input) =>
    spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/study.mjs', import.meta.url))], {
        encoding: 'utf8',
        input: JSON.stringify(input),
        maxBuffer: 8 * 1024 * 1024,
    });
const RUN = (input) => {
    const JOB = EXECUTE(input);
    assert.equal(JOB.status, 0, JOB.stderr);
    return JSON.parse(JOB.stdout);
};

// Tracking temporarily overestimates the left leg. Keep the toe relative to the solved ankle.
const JOINTS = Array.from({ length: 3 }, () => Array.from({ length: 22 }, (_, i) => [0, i / 10, 0]));
JOINTS[1][7][1] += 0.2;
JOINTS[1][10][1] += 0.2;
const SOLVED = RUN({ operation: 'solve', joints: JOINTS });
assert.ok(Math.abs(SOLVED[1][7][1] - 0.7) < 1e-8);
assert.ok(Math.abs(SOLVED[1][10][1] - 1) < 1e-8);

// A one-body slider keeps this independent of the video adapter's skeleton.
const RIG = [
    { name: 'slider', parent: -1, anchor: [0, 1, 0], length: 0.4, radius: 0.04, mass: 1, rest: [0, 1, 0, 0, 0, 0, 1] },
];
const CLIP = (id, x) => ({
    id,
    goal: [x],
    durationMs: 500,
    effector: 0,
    frames: Array.from({ length: 101 }, (_, i) => [x * Math.sin((i * Math.PI) / 100), 1, 0, 0, 0, 0, 1]),
});
const DATA = {
    operation: 'train',
    goals: ['reach'],
    rig: RIG,
    clips: [CLIP('left', -0.5)],
    options: { width: 24, seed: 7 },
};
const SINGLE = RUN(DATA);
assert.equal(SINGLE.evaluation, 'training');
assert.equal(SINGLE.runs.length, 2);
assert.equal(SINGLE.clips[0].metrics.selected, 'left');
const MULTIPLE = { ...DATA, clips: [...DATA.clips, CLIP('right', 0.5)], heldOut: [CLIP('left', -0.45)] };
const VALIDATED = RUN(MULTIPLE);
assert.equal(VALIDATED.model.training.frames, 202);
assert.equal(VALIDATED.evaluation, 'heldOut');
assert.deepEqual(
    VALIDATED.runs.map((r) => r.mode),
    ['phase', 'continuous'],
);
const WINNER = VALIDATED.runs.find((r) => r.mode === VALIDATED.selected);
for (const RUN of VALIDATED.runs) {
    assert.equal(RUN.completedCorrect, RUN.metrics.filter((m) => m.done && m.selected === m.id).length);
    if (RUN.correct === WINNER.correct) {
        assert.ok(WINNER.completedCorrect >= RUN.completedCorrect);
    }
}
assert.equal(WINNER.total, 1);
assert.equal(WINNER.correct, 1);
assert.equal(WINNER.body_cm, VALIDATED.heldOut[0].metrics.effector_cm);
for (const C of [...VALIDATED.clips, ...VALIDATED.heldOut]) {
    for (const CHANNEL of ['source', 'network', 'physics']) {
        assert.equal(C.frames[CHANNEL].length, 101);
        assert.ok(C.frames[CHANNEL].every((p) => p.length === 7 && p.every(Number.isFinite)));
    }
}
assert.match(EXECUTE({ ...MULTIPLE, heldOut: DATA.clips }).stderr, /heldOut/);
assert.match(EXECUTE({ ...MULTIPLE, clips: [...DATA.clips, CLIP('right', -0.5)] }).stderr, /goal/);
console.log('study: IK, single and multiple actions, held-out validation and input conflicts passed');
