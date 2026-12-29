import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { solveTwoBone } from '../../../dist/kinematics.js';
import { trainMotionController, tuneMotionDrive } from '../../../dist/motion-training.js';
import { createMotionActor, createMotionController } from '../../../dist/motion-matching.js';

// Joint indices belong to MotionVideo.estimate, not to the consumer's capsule rig.
class LimbFit {
    static median(points, a, b) {
        const LENGTHS = points.map((p) => p[a].distanceTo(p[b])).sort((x, y) => x - y);
        const MID = (LENGTHS.length - 1) / 2;
        return (LENGTHS[Math.floor(MID)] + LENGTHS[Math.ceil(MID)]) / 2;
    }
    static solve(joints) {
        if (!Array.isArray(joints) || !joints.length) {
            throw new TypeError('joints가 비었습니다');
        }
        const POINTS = joints.map((frame) => {
            if (!Array.isArray(frame) || frame.length !== 22) {
                throw new TypeError('프레임마다 22관절이 필요합니다');
            }
            return frame.map((p) => {
                if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
                    throw new TypeError('관절 좌표 오류');
                }
                return new THREE.Vector3(...p);
            });
        });
        for (const [A, B, C, TOE] of [
            [1, 4, 7, 10],
            [2, 5, 8, 11],
            [16, 18, 20],
            [17, 19, 21],
        ]) {
            const UPPER = LimbFit.median(POINTS, A, B);
            const LOWER = LimbFit.median(POINTS, B, C);
            for (const P of POINTS) {
                const IK = solveTwoBone(P[A], P[C], P[B].clone().sub(P[A]), UPPER, LOWER);
                if (TOE !== undefined) {
                    P[TOE].sub(P[C]).add(IK.end);
                }
                P[B].copy(IK.joint);
                P[C].copy(IK.end);
            }
        }
        return POINTS.map((frame) => frame.map((p) => p.toArray()));
    }
}

class Trial {
    static measure(source, physics, effector) {
        let body = 0,
            tip = 0,
            peak = 0;
        for (const [I, POSE] of source.entries()) {
            const ACTUAL = physics[I];
            for (let j = 0; j < POSE.length; j += 7) {
                const D = 100 * Math.hypot(...[0, 1, 2].map((k) => ACTUAL[j + k] - POSE[j + k]));
                body += D;
                if (j === effector * 7) {
                    tip += D;
                    peak = Math.max(peak, D);
                }
            }
        }
        if (!Number.isFinite(body)) {
            throw new Error('물리 결과가 유한하지 않습니다');
        }
        return {
            body_cm: body / (source.length * (source[0].length / 7)),
            effector_cm: tip / source.length,
            peak_cm: peak,
        };
    }

    static replay(model, { id, goal, frames: source, effector, durationMs }) {
        const WORLD = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
        try {
            WORLD.timestep = 1 / model.driveHz;
            const ACTOR = createMotionActor({ model, world: WORLD, rapier: RAPIER, three: THREE });
            const CONTROL = createMotionController(model);
            CONTROL.start(goal, ACTOR.read());
            const CHOICE = ACTOR.start(goal);
            const DT = WORLD.timestep * 1000;
            const NETWORK = [ACTOR.read()],
                PHYSICS = [ACTOR.read()];
            let done = false;
            // Keep the source clock even if a controller predicts a different duration.
            for (let tick = 0; tick < Math.ceil(durationMs / DT); tick++) {
                NETWORK.push(CONTROL.step(DT).pose);
                done = ACTOR.step().done;
                WORLD.step();
                PHYSICS.push(ACTOR.read());
            }
            const SAMPLE = (poses) =>
                source.map((_, i) => poses[Math.round(((i / (source.length - 1)) * durationMs) / DT)]);
            const FRAMES = { source, network: SAMPLE(NETWORK), physics: SAMPLE(PHYSICS) };
            const METRICS = {
                id,
                selected: CHOICE.id,
                done,
                durationMs: CHOICE.durationMs,
                ...Trial.measure(source, FRAMES.physics, effector),
            };
            return { id, goal, effector, durationMs, frames: FRAMES, metrics: METRICS };
        } finally {
            WORLD.free();
        }
    }
}

class Study {
    static validate({ clips, rig, goals }, heldOut) {
        if (
            !Array.isArray(clips) ||
            !clips.length ||
            !Array.isArray(heldOut) ||
            !Array.isArray(goals) ||
            !Array.isArray(rig)
        ) {
            throw new TypeError('rig, goals, clips와 검증 배열을 확인하세요');
        }
        const ACTIONS = new Set(clips.map((c) => c.id));
        if (ACTIONS.size !== clips.length) {
            throw new RangeError('두 방식 비교에는 기술 id마다 대표 클립 하나가 필요합니다');
        }
        const OWNERS = new Map();
        const TRAINING = new Set(clips.map((c) => JSON.stringify(c.frames)));
        for (const C of [...clips, ...heldOut]) {
            if (!ACTIONS.has(C.id)) {
                throw new RangeError('검증 기술 id가 학습 목록에 없습니다');
            }
            if (!Array.isArray(C.goal) || C.goal.length !== goals.length || !C.goal.every(Number.isFinite)) {
                throw new RangeError('goal과 goals 축을 일치시키세요');
            }
            const KEY = JSON.stringify(C.goal);
            if (OWNERS.has(KEY) && OWNERS.get(KEY) !== C.id) {
                throw new RangeError('서로 다른 기술의 goal이 같습니다. 게임에서 구별 가능한 목표 축을 추가하세요');
            }
            OWNERS.set(KEY, C.id);
            if (!Number.isInteger(C.effector) || C.effector < 0 || C.effector >= rig.length) {
                throw new RangeError('effector는 0부터 시작하는 강체 인덱스입니다');
            }
            if (
                !Number.isFinite(C.durationMs) ||
                C.durationMs <= 0 ||
                !Array.isArray(C.frames) ||
                C.frames.length !== 101 ||
                C.frames.some((p) => !Array.isArray(p) || p.length !== rig.length * 7 || !p.every(Number.isFinite))
            ) {
                throw new RangeError('양의 durationMs와 골격에 맞는 101개 자세가 필요합니다');
            }
        }
        if (heldOut.some((c) => TRAINING.has(JSON.stringify(c.frames)))) {
            throw new RangeError('학습 표본을 heldOut에 재사용할 수 없습니다');
        }
    }
    static candidate(data, { hz, ...config }, mode, heldOut) {
        const ORIGINAL = trainMotionController(data, { ...config, phaseLocked: mode === 'phase' });
        const TUNED = tuneMotionDrive(ORIGINAL, {
            clips: data.clips,
            hz,
            rapier: RAPIER,
            three: THREE,
            createActor: createMotionActor,
        });
        const MODEL = JSON.parse(JSON.stringify(TUNED.model));
        const CLIPS = data.clips.map((c) => Trial.replay(MODEL, c));
        const VALIDATION = heldOut.map((c) => Trial.replay(MODEL, c));
        const METRICS = (VALIDATION.length ? VALIDATION : CLIPS).map((c) => c.metrics);
        const MEAN = (key) => METRICS.reduce((s, m) => s + m[key], 0) / METRICS.length;
        const SUMMARY = {
            mode,
            correct: METRICS.filter((m) => m.selected === m.id).length,
            completedCorrect: METRICS.filter((m) => m.selected === m.id && m.done).length,
            total: METRICS.length,
            body_cm: MEAN('body_cm'),
            effector_cm: MEAN('effector_cm'),
            peak_cm: Math.max(...METRICS.map((m) => m.peak_cm)),
            metrics: METRICS,
        };
        return { summary: SUMMARY, model: MODEL, clips: CLIPS, heldOut: VALIDATION };
    }
    static async train({
        rig,
        goals,
        clips,
        heldOut = [],
        options: { width = Math.max(4, Math.round(128 / clips.length)) * clips.length, seed, latentSize, hz } = {},
    }) {
        const DATA = { rig, goals, clips };
        Study.validate(DATA, heldOut);

        await RAPIER.init();
        const RESULTS = ['phase', 'continuous'].map((mode) =>
            Study.candidate(DATA, { width, seed, latentSize, hz }, mode, heldOut),
        );
        const ORDER = (a, b) =>
            b.correct - a.correct ||
            b.completedCorrect - a.completedCorrect ||
            a.body_cm - b.body_cm ||
            a.effector_cm - b.effector_cm;
        const BEST = RESULTS.slice().sort((a, b) => ORDER(a.summary, b.summary))[0];
        return {
            model: BEST.model,
            selected: BEST.summary.mode,
            runs: RESULTS.map((r) => r.summary),
            evaluation: heldOut.length ? 'heldOut' : 'training',
            clips: BEST.clips,
            heldOut: BEST.heldOut,
        };
    }
}

try {
    const INPUT = JSON.parse(readFileSync(0, 'utf8'));
    if (INPUT.operation !== 'train' && INPUT.operation !== 'solve') {
        throw new TypeError('operation은 solve 또는 train입니다');
    }
    const RESULT = INPUT.operation === 'solve' ? LimbFit.solve(INPUT.joints) : await Study.train(INPUT);
    process.stdout.write(JSON.stringify(RESULT));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
