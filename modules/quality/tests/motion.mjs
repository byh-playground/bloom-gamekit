import assert from 'node:assert/strict';
import { createMotionTraceRecorder, evaluateMotionTrace } from '../index.js';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
// 같은 센서 계약으로 재생되는 작은 정상 시나리오와 결함 돌연변이. 실제 게임 플레이 증거가 아니다.
const CONTRACT = {
    version: 1,
    specRef: 'fixture kinematics & cylindrical colliders',
    expectedBuild: 'v1',
    unmeasuredRequirements: [],
    expectedScenario: 'horizontal contact',
    scene: 'room',
    unitPrecision: 0.001,
    featureSize: 1,
    specRevision: 'a'.repeat(40),
    scope: { motion: true, contact: true, transfer: true, dynamics: true },
    claims: [
        {
            id: 'walk',
            family: 'motion',
            actor: 'a',
            from: 0,
            to: 20,
            tickMs: 10,
            frameMs: 5,
            maxAgeMs: 25,
            maxSpeed: 110,
            maxTurn: 5,
            angleUnit: 0.001,
        },
        { id: 'hit', family: 'contact', actor: 'a', target: 'b', effect: 'damage', from: 0, to: 20 },
        { id: 'collect', tickMs: 10, family: 'transfer', actor: 'a', target: 'b', from: 0, to: 20, maxSpeed: 110 },
        {
            id: 'coast',
            family: 'dynamics',
            actor: 'a',
            from: 0,
            to: 20,
            acceleration: [0, 0, 0],
            velocityPrecision: 0.001,
        },
    ],
};
const REC = createMotionTraceRecorder(
    { build: 'v1', run: 'single', scene: 'room', scenario: 'horizontal contact', input: 'walk-1', source: 'fixture' },
    { contactCoverage: 'complete' },
);
REC.input({ t: 0, type: 'move' });
const SUBJECT = (x) => ({ p: [x, 0, 0], yaw: 0, r: 0.5, h: 1, v: [100, 0, 0], owner: x === 2 ? 'b' : 'ground' });
for (const T of [0, 10, 20]) {
    REC.sim({ t: T, tick: T / 10, entities: { a: SUBJECT(T / 10), b: { ...SUBJECT(3), p: [3, 0, 0] } } });
}
for (const T of [0, 5, 10, 15, 20]) {
    REC.frame({ t: T + 20, sourceT: T, entities: { a: SUBJECT(T / 10) } });
}
REC.contact({ t: 20, action: 'hit-1', actor: 'a', target: 'b' });
REC.event({ t: 20, type: 'damage', action: 'hit-1', actor: 'a', target: 'b' });
REC.event({ t: 20, type: 'attach', actor: 'a', target: 'b' });
REC.event({ t: 0, type: 'action-start', action: 'hit-1', actor: 'a' });
const ORIGINAL = REC.snapshot();
const CHECK = (fn, expect, issue) => {
    const T = structuredClone(ORIGINAL);
    fn(T);
    const R = evaluateMotionTrace(CONTRACT, T);
    assert.equal(R.status, expect, JSON.stringify(R));
    if (issue) {
        assert.ok(
            R.results.flatMap((x) => x.issues).some((x) => x.kind === issue),
            JSON.stringify(R),
        );
    }
};
CHECK(() => {}, 'pass');
CHECK(
    (t) => {
        t.frames[1].entities.a.p[0] = 0;
    },
    'fail',
    'presented-pose-discontinuity',
);
CHECK(
    (t) => {
        t.frames[1].t = t.frames[0].t;
    },
    'fail',
    'invalid-or-duplicate-sample',
);
CHECK(
    (t) => {
        t.sim[1].entities.a.p[0] = 50;
    },
    'fail',
    'unapproved-sim-snap',
);
CHECK(
    (t) => {
        t.sim[2].entities.a.p[2] = 3;
    },
    'fail',
    'early-effect-or-separated-colliders',
);
CHECK(
    (t) => {
        t.events[0].t = 10;
    },
    'fail',
    'early-effect-or-separated-colliders',
);
CHECK(
    (t) => {
        t.sim[1].entities.a.p[0] = -100;
    },
    'fail',
    'transfer-without-arrival',
);
CHECK(
    (t) => {
        delete t.sim[1].entities.a;
    },
    'unmeasured',
    'lost-object-or-ownership-evidence',
);
CHECK(
    (t) => {
        t.contacts = [];
        t.contactCoverage = 'unknown';
    },
    'unmeasured',
    'unobserved-contact',
);
CHECK(
    (t) => {
        t.contacts = [];
    },
    'fail',
    'effect-without-contact',
);
CHECK(
    (t) => {
        t.frames = [];
    },
    'unmeasured',
    'missing-stream',
);
CHECK(
    (t) => {
        t.sim[0].entities.a.v[0] = Infinity;
    },
    'unmeasured',
    'missing-dynamic-pose',
);
CHECK(
    (t) => {
        t.overflow = true;
    },
    'unmeasured',
    'capture-truncated',
);
const WARP = structuredClone(ORIGINAL);
WARP.events.push({ type: 'warp', actor: 'a', reason: 'portal', t: 20 });
WARP.sim[2].entities.a.p[0] = 90;
WARP.frames[4].entities.a.p[0] = 90;
const LIMIT = {
    exclusions: {
        contact: 'portal visual only',
        transfer: 'no ownership in portal scenario',
        dynamics: 'instant portal',
    },
    ...CONTRACT,
    scope: { motion: true, contact: false, transfer: false, dynamics: false },
    claims: [{ ...CONTRACT.claims[0], allowedWarps: ['portal'] }],
};
assert.equal(evaluateMotionTrace(LIMIT, WARP).status, 'pass');
assert.notEqual(evaluateMotionTrace({}, {}).status, 'pass');
CHECK(
    (t) => {
        delete t.frames[2].entities.a;
    },
    'unmeasured',
    'missing-render-pose',
);
CHECK(
    (t) => {
        t.sim[1].tick = 99;
    },
    'unmeasured',
    'missing-or-invalid-tick',
);
CHECK(
    (t) => {
        t.contacts = [null];
    },
    'fail',
    'malformed-contact',
);
CHECK(
    (t) => {
        t.frames.splice(3, 1);
    },
    'unmeasured',
    'unobserved-moving-interval',
);
assert.equal(evaluateMotionTrace({ ...CONTRACT, unitPrecision: 100 }, ORIGINAL).status, 'unmeasured');
const PAIR = {
    ...CONTRACT,
    scope: { motion: false, contact: false, transfer: false, dynamics: true },
    exclusions: { motion: 'sim-only', contact: 'controlled impulse probe', transfer: 'no inventory' },
    claims: [
        {
            id: 'equal-push',
            family: 'dynamics',
            mode: 'impulse-pair',
            actor: 'a',
            peer: 'b',
            from: 0,
            to: 10,
            velocityPrecision: 0.001,
        },
    ],
};
const IMP = structuredClone(ORIGINAL);
IMP.sim = IMP.sim.slice(0, 2);
for (const [ACTOR, MASS] of [
    ['a', 1],
    ['b', 2],
]) {
    IMP.sim[0].entities[ACTOR].mass = MASS;
    IMP.sim[1].entities[ACTOR].mass = MASS;
    IMP.sim[0].entities[ACTOR].v = [0, 0, 0];
    IMP.sim[1].entities[ACTOR].v = [10 / MASS, 0, 0];
    IMP.events.push({ t: 10, type: 'impulse', actor: ACTOR, j: [10, 0, 0] });
}
assert.equal(evaluateMotionTrace(PAIR, IMP).status, 'pass');
IMP.sim[1].entities.b.v = [10, 0, 0];
assert.equal(evaluateMotionTrace(PAIR, IMP).status, 'fail');
assert.equal(
    evaluateMotionTrace(
        { ...CONTRACT, unmeasuredRequirements: ['stop distance on rough/slick ground', 'input-to-recovery'] },
        ORIGINAL,
    ).status,
    'unmeasured',
);
CHECK(
    (t) => {
        t.events.push({ type: 'action-start', t: 10, actor: 'a', action: 'hit-1' });
    },
    'fail',
    'ambiguous-reused-action-id',
);
assert.notEqual(evaluateMotionTrace(PAIR, { ...IMP, events: null }).status, 'pass');
const DA = mkdtempSync(join(tmpdir(), 'quality-motion-'));
const C = join(DA, 'c.json'),
    T = join(DA, 't.json');
writeFileSync(C, JSON.stringify(CONTRACT));
writeFileSync(T, JSON.stringify(ORIGINAL));
const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
const ARGS = [CLI, 'motion', '--contract', C, '--trace', T];
assert.equal(spawnSync(process.execPath, ARGS).status, 0);
writeFileSync(T, '{}');
assert.equal(spawnSync(process.execPath, ARGS).status, 1);
console.log('observed motion scenario + CLI ok');
