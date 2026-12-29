// Only the two published SDK entry points participate in this consumer.
import { trainMotionController, tuneMotionDrive } from '../../../dist/motion-training.js';
import { createMotionActor, createMotionController, MotionTrack } from '../../../dist/motion-matching.js';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
await RAPIER.init();
// A chain of vertical capsules turning in the XY or ZY plane. Positions in metres.
function dataset(count, plane) {
    const LENGTH = 0.32;
    function frame(angle) {
        const POSE = [];
        let p = [0, 1, 0];
        for (let i = 0; i < count; i++) {
            const A = (angle * i) / (count - 1);
            const DIR = [Math.sin(A) * plane[0], Math.cos(A), Math.sin(A) * plane[1]];
            POSE.push(
                ...p.map((v, k) => v + LENGTH * 0.5 * DIR[k]),
                Math.sin(A / 2) * plane[1],
                0,
                -Math.sin(A / 2) * plane[0],
                Math.cos(A / 2),
            );
            p = p.map((v, k) => v + LENGTH * DIR[k]);
        }
        return POSE;
    }
    const RIG = Array.from({ length: count }, (_, i) => ({
        name: 'part' + i,
        parent: i - 1,
        anchor: [0, 1 + i * LENGTH, 0],
        length: LENGTH,
        radius: 0.055,
        mass: i ? 1 : 4,
        rest: frame(0).slice(7 * i, 7 * i + 7),
    }));
    const CLIPS = [];
    for (const TARGET of [-1, -0.75, -0.5, 0.5, 0.75, 1]) {
        CLIPS.push({
            id: TARGET > 0 ? 'positive' : 'negative',
            goal: [TARGET],
            durationMs: 800,
            frames: Array.from({ length: 97 }, (_, i) => frame(TARGET * 1.35 * Math.sin((Math.PI * i) / 96) ** 2)),
        });
    }
    return { rig: RIG, goals: ['reach'], clips: CLIPS };
}
for (const [COUNT, PLANE] of [
    [3, [1, 0]],
    [5, [0, 1]],
]) {
    const DATA = dataset(COUNT, PLANE);
    const MODEL = trainMotionController(DATA, {
        width: 96,
        reward: ({ goal, example }) => -Math.abs(goal[0] - example.goal[0]),
    });
    const TUNED = tuneMotionDrive(MODEL, {
        clips: DATA.clips,
        rapier: RAPIER,
        three: THREE,
        createActor: createMotionActor,
    });
    assert.ok(TUNED.scores[TUNED.best] > TUNED.scores[0]);
    const SAVED = JSON.parse(JSON.stringify(TUNED.model));
    assert.ok(!('clips' in SAVED));
    const ERRORS = [];
    for (const T of [-0.93, -0.83, -0.64, -0.55, 0.55, 0.64, 0.83, 0.93]) {
        const WORLD = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
        WORLD.timestep = 1 / 120;
        const ACTOR = createMotionActor({
            model: SAVED,
            world: WORLD,
            rapier: RAPIER,
            three: THREE,
            origin: [2, 0, -3],
        });
        assert.equal(ACTOR.start([T]).id, T > 0 ? 'positive' : 'negative');
        for (let i = 1; i <= 96; i++) {
            ACTOR.step();
            WORLD.step();
            const P = ACTOR.read(),
                J = P.length - 7 + (COUNT === 3 ? 0 : 2);
            let expected = 0;
            for (let k = 0; k < COUNT; k++) {
                expected +=
                    0.32 *
                    (k === COUNT - 1 ? 0.5 : 1) *
                    Math.sin((1.35 * T * Math.sin((Math.PI * i) / 96) ** 2 * k) / (COUNT - 1));
            }
            ERRORS.push(Math.abs(P[J] - expected));
        }
        ACTOR.dispose();
        assert.equal(WORLD.bodies.len(), 0);
        WORLD.free();
    }
    const ERROR = ERRORS.reduce((a, b) => a + b) / ERRORS.length;
    console.log({ bodies: COUNT, axisErrorMeters: ERROR, drive: TUNED.best });
    assert.ok(ERROR < 0.035);
    const CONTROL = createMotionController(SAVED);
    assert.throws(() => CONTROL.start([NaN]));
    assert.throws(() => createMotionController({ ...SAVED, version: 'bad' }));
}

// Six independent actions sharing one network. Select with perturbed goals only.
const BANK = dataset(3, [1, 0]);
for (const [I, CLIP] of BANK.clips.entries()) {
    CLIP.id = 'reach' + I;
}
const PHASE = trainMotionController(BANK, { phaseLocked: true, width: 144 });
const SAVED_BANK = JSON.parse(
    JSON.stringify(
        tuneMotionDrive(PHASE, { clips: BANK.clips, rapier: RAPIER, three: THREE, createActor: createMotionActor })
            .model,
    ),
);
for (const CLIP of BANK.clips) {
    const WORLD = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    WORLD.timestep = 1 / 120;
    try {
        const ACTOR = createMotionActor({ model: SAVED_BANK, world: WORLD, rapier: RAPIER, three: THREE });
        assert.equal(ACTOR.start([CLIP.goal[0] + 0.01]).id, CLIP.id);
        let error = 0;
        for (let i = 1; i <= 96; i++) {
            const FRAME = ACTOR.step();
            WORLD.step();
            error += Math.hypot(
                ...ACTOR.read()
                    .slice(14, 17)
                    .map((v, j) => v - CLIP.frames[i][14 + j]),
            );
            assert.equal(FRAME.id, CLIP.id);
        }
        assert.ok(error / 96 < 0.09);
    } finally {
        WORLD.free();
    }
}

// A moving performer turns a full circle while reaching for a changing target.
// Bake, JSON round-trip, play and seek the same take at two different event times.
for (const SIGN of [-1, 1]) {
    const FRAMES = Array.from({ length: 17 }, (_, i) => {
        const ROT = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (SIGN * Math.PI * i) / 8);
        const X = 5 + i / 8,
            Y = 1 + i / 16;
        const BODY = (x, y, z) => [X + x, Y + y, z, ...ROT.toArray()];
        return [...BODY(0, 0, 0), ...BODY(0, 0.5, 0), ...BODY(0, 1 - Math.abs(i - 6) / 4, 1), ...BODY(0, -1, -0.25)];
    });
    const BAKE = {
        frames: FRAMES,
        three: THREE,
        root: 0,
        torso: 1,
        effector: 2,
        support: 3,
        halfSteps: 4,
        filterRadius: 1,
    };
    const ROWS = MotionTrack.bake(BAKE);
    // A marker on the descending path must override the observed apex.
    const LATER = new MotionTrack(MotionTrack.bake({ ...BAKE, anchorFrame: 10 }));
    assert.equal(LATER.sample(0.7, 0.7).rise, 0.625);
    assert.equal(LATER.sample(0.7, 0.7).y, 0);
    assert.throws(() => MotionTrack.bake({ ...BAKE, anchorFrame: 17 }), RangeError);
    const TRACK = new MotionTrack(JSON.parse(JSON.stringify(ROWS)));
    for (const CONTACT of [0.45, 0.7]) {
        const PLAY = (phase) => {
            const FRAME = TRACK.sample(phase, CONTACT);
            const TARGET = new THREE.Vector3(1.25, 0.75, -0.1);
            const WEIGHT = MotionTrack.weight(FRAME.progress, 0.5, 0.9, 1.05, 1.3);
            MotionTrack.warpReach(TARGET, FRAME, 1 - WEIGHT, 0.8, FRAME.y, SIGN);
            return {
                target: TARGET.toArray(),
                yaw: TRACK.blendYaw(phase, 0, FRAME.yaw, MotionTrack.weight(phase, 0, 0.1, 0.85, 1), 0.8),
                frame: FRAME,
            };
        };
        const TRACE = [0, CONTACT / 2, CONTACT, 0.8, 1].map(PLAY);
        assert.deepEqual(TRACE[2].target, [1.25, 0.75, -0.1]);
        assert.equal(TRACE[0].target[0], 0.8);
        assert.equal(TRACE[2].frame.rise, 0.375);
        assert.equal(TRACE[2].frame.supportX, -0.25);
        assert.equal(TRACE[2].frame.y, 0.833);
        assert.ok(Math.abs(TRACE[2].yaw - (SIGN * 6 * Math.PI) / 8) < 0.001);
        assert.ok(SIGN * TRACE[3].yaw > Math.PI);
        assert.equal(TRACE[4].yaw, SIGN * 2 * Math.PI);
        assert.deepEqual(PLAY(CONTACT / 2), TRACE[1]);
    }
}
