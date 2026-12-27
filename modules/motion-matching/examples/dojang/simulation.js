import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';
import { createLatentMatcher, createMotionNetwork } from '../../index.js';
import { CLIPS } from '../clips.js';
import { condition } from '../taekwondo.js';
import { pose, createRig, driveRig, HEIGHT, HZ } from '../rig.js';
import MODEL from '../strike.json' with { type: 'json' };

const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const UP = V(0, 1, 0),
    CENTER = V(0.58, 1.29, 0),
    DT = 1 / HZ;
const LIMIT = (x, a, b) => Math.max(a, Math.min(b, x));
const LMM = createLatentMatcher(MODEL);
const CONTROL = createMotionNetwork(MODEL.policy, 2, 1);
const REST = [0.18, -0.89, 0.155, 0.04, 0, 0, 0, 0, 0, 0.6];
const GRAVITY = 15;
function height(y, vy, t) {
    return Math.max(0, y + vy * t - (GRAVITY * t * t) / 2);
}

export function createDojang() {
    const WORLD = new RAPIER.World(V(0, -9.81));
    WORLD.timestep = DT;
    WORLD.createCollider(
        RAPIER.ColliderDesc.cuboid(8, 0.05, 8).setTranslation(0, -0.05, 0).setCollisionGroups(0x20001),
    );
    const BAG = WORLD.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(...CENTER.toArray())
            .lockRotations()
            .setGravityScale(0)
            .setLinearDamping(3)
            .setCcdEnabled(true),
    );
    const PAD = WORLD.createCollider(
        RAPIER.ColliderDesc.cylinder(0.8, 0.26).setMass(6).setRestitution(0.32).setCollisionGroups(0x40001),
        BAG,
    );
    const ROOT = V(-0.55),
        VELOCITY = V();
    const START = pose(REST, 1);
    for (const P of START) {
        P.center.add(ROOT);
        P.anchor.add(ROOT);
    }
    const BODIES = createRig(WORLD, START, true);
    let action = null,
        buffer = null,
        yaw = 0,
        gait = 0,
        clock = 0,
        remaining = 0,
        hits = 0,
        seq = 0,
        jump = 0,
        last = null,
        lateral = 0,
        rate = 0,
        landing = 0,
        airCount = 0;
    function axis() {
        return V(Math.sin(yaw), 0, Math.cos(yaw));
    }
    function aim(point, side, c, t) {
        const RANGE = Math.hypot(point.x - ROOT.x, point.z - ROOT.z);
        const FORWARD = V(Math.cos(yaw), 0, -Math.sin(yaw));
        const D = V().copy(point).sub(ROOT);
        const LEAD = VELOCITY.clone().setY(0).multiplyScalar(Math.min(t, 0.14));
        const X = Math.max(0, D.dot(FORWARD) - LEAD.dot(FORWARD));
        const Z = D.sub(LEAD).dot(axis()) * side;
        const Y = point.y - HEIGHT - height(ROOT.y, VELOCITY.y, t);
        return condition(
            c,
            LIMIT(action?.phase ?? 0, 0, 1),
            LIMIT(Math.max(X, RANGE * 0.68), 0.22, 1.13),
            LIMIT(Y, -0.3, 0.86),
            LIMIT(Z, -0.53, 0.53),
        );
    }
    function begin(point) {
        yaw = Math.atan2(ROOT.z - point.z, point.x - ROOT.x);
        const LOAD = LIMIT(
            0.5 + Math.sin(gait) * Math.min(0.25, Math.hypot(VELOCITY.x, VELOCITY.z) * 0.1) + lateral,
            0.04,
            0.96,
        );
        const OPTIONS = [];
        for (const SIDE of [1, -1]) {
            for (const [I, C] of CLIPS.entries()) {
                const Q = aim(point, SIDE, I, (C.durationMs * C.contact) / 1300);
                const M = LMM.project([...Q, SIDE === 1 ? 1 - LOAD : LOAD, lateral * SIDE, rate * SIDE]);
                OPTIONS.push({ ...M, side: SIDE, clip: C, index: I });
            }
        }
        const CHOICE = OPTIONS.sort((a, b) => b.score - a.score)[0];
        action = { ...CHOICE, phase: 0, hit: false, point, id: ++seq, air: ROOT.y > 0.01 };
        last = { id: seq, label: CHOICE.clip.label, side: CHOICE.side, hit: false, air: action.air };
    }
    function step(input) {
        clock += DT;
        if (jump > 0 && ROOT.y === 0) {
            VELOCITY.y = 5.05;
            jump = 0;
            airCount++;
        }
        jump = Math.max(0, jump - DT);
        if (buffer && (!action || action.phase >= 0.9)) {
            action = null;
            begin(buffer);
            buffer = null;
        }
        const SPEED = action ? (ROOT.y > 0 ? 1.45 : 0.74) : 2.55;
        const WANT = V(input.x, 0, input.z).clampLength(0, 1).multiplyScalar(SPEED);
        const ACCEL = ROOT.y > 0 ? 0.065 : 0.15;
        VELOCITY.x += (WANT.x - VELOCITY.x) * ACCEL;
        VELOCITY.z += (WANT.z - VELOCITY.z) * ACCEL;
        ROOT.x = LIMIT(ROOT.x + VELOCITY.x * DT, -3.35, 3.35);
        ROOT.z = LIMIT(ROOT.z + VELOCITY.z * DT, -2.35, 2.35);
        const BAG_POS = V().copy(BAG.translation());
        const GAP = ROOT.clone().sub(BAG_POS).setY(0);
        if (GAP.length() < 0.62) {
            ROOT.add(GAP.setLength(0.62 - GAP.length()));
        }
        landing = Math.max(0, landing - DT);
        if (ROOT.y > 0 || VELOCITY.y > 0) {
            ROOT.y = height(ROOT.y, VELOCITY.y, DT);
            VELOCITY.y -= GRAVITY * DT;
            if (ROOT.y === 0) {
                VELOCITY.y = 0;
                landing = 0.16;
            }
        }
        const WALK = Math.hypot(VELOCITY.x, VELOCITY.z);
        gait += WALK * DT * 6.7;
        const SIDE = action?.side ?? 1;
        let channels = REST.slice();
        if (action) {
            const A = action;
            A.air ||= ROOT.y > 0.01;
            last.air = A.air;
            const T = Math.max(0, ((A.clip.contact - A.phase) * A.clip.durationMs) / 1300);
            const Q = aim(A.point, SIDE, A.index, T);
            A.state = LMM.advance(A.state, Q);
            channels = LMM.sample(A.state);
        } else {
            const DIRECTION = Math.atan2(ROOT.z - BAG_POS.z, BAG_POS.x - ROOT.x);
            yaw += Math.atan2(Math.sin(DIRECTION - yaw), Math.cos(DIRECTION - yaw)) * 0.125;
            channels[3] += 0.03 * Math.sin(clock * 3);
        }
        const ROT = new Quaternion().setFromAxisAngle(UP, yaw);
        const MOVE = VELOCITY.clone().setY(0).applyQuaternion(ROT.clone().invert());
        const BLEND = action ? LIMIT(Math.min(action.phase, 1 - action.phase) * 6, 0, 1) : 0;
        const PARTS = pose(channels, SIDE, 0.5, (ankle, sign, attack) => {
            const STEP = Math.sin(gait) * sign;
            const STANCE = V(
                0.135 * sign,
                0.065 + 0.105 * Math.max(0, sign * Math.cos(gait)) * Math.min(1, WALK),
                0.158 * sign,
            ).addScaledVector(MOVE, 0.083 * STEP);
            STANCE.y += Math.min(0.21, ROOT.y * 0.45);
            if (!attack && ROOT.y > 0) {
                ankle.y += Math.min(0.19, ROOT.y * 0.38);
            }
            ankle.lerp(STANCE, 1 - BLEND);
        });
        if (SIDE < 0) {
            for (let i = 3; i < 6; i++) {
                [PARTS[i], PARTS[i + 3]] = [PARTS[i + 3], PARTS[i]];
            }
            for (let i = 9; i < 12; i++) {
                [PARTS[i], PARTS[i + 3]] = [PARTS[i + 3], PARTS[i]];
            }
        }
        for (const P of PARTS) {
            P.center.applyQuaternion(ROT).add(ROOT);
            P.center.y -= 0.016 + 0.04 * Math.sin((landing * Math.PI) / 0.16) + 0.009 * Math.sin(clock * 4);
            P.rotation.premultiply(ROT);
        }
        const AXIS = axis();
        driveRig(BODIES, PARTS, LIMIT(CONTROL([lateral, rate])[0], -10, 10), AXIS);
        BAG.applyImpulse(
            CENTER.clone()
                .sub(BAG_POS)
                .multiplyScalar(360 * DT)
                .addScaledVector(BAG.linvel(), -26 * DT),
            true,
        );
        const FOOT = BODIES[SIDE === 1 ? 5 : 8];
        const INCOMING = V().copy(FOOT.linvel()).sub(BAG.linvel());
        WORLD.step();
        const DIFF = V().copy(BODIES[1].translation()).sub(PARTS[1].center).dot(AXIS);
        rate = (DIFF - lateral) * HZ;
        lateral = DIFF;
        if (action) {
            const A = action;
            const POINT = V().copy(FOOT.translation());
            const NORMAL = BAG_POS.clone().sub(POINT).setY(0).normalize();
            const APPROACH = INCOMING.dot(NORMAL);
            if (
                !A.hit &&
                A.phase > 0.18 &&
                POINT.y > 0.54 &&
                A.phase < A.clip.contact + 0.1 &&
                APPROACH > 0.45 &&
                PAD.contactCollider(FOOT.collider(0), 0.005)
            ) {
                A.hit = true;
                hits++;
                last.hit = true;
                last.impact = POINT;
                last.speed = APPROACH;
            }
            A.phase += (1300 * DT) / A.clip.durationMs;
            if (A.phase >= 1) {
                action = null;
            }
        }
    }
    function advance(input) {
        if (input.jump) {
            jump = 0.12;
        }
        if (input.target) {
            buffer = input.target;
        }
        remaining += Math.min(0.1, input.dt);
        while (remaining >= DT) {
            remaining -= DT;
            step(input);
        }
        return {
            root: ROOT.toArray(),
            bag: BAG.translation(),
            parts: BODIES.map((b) => [b.translation(), b.rotation()]),
            phase: action?.phase ?? 0,
            hits,
            last,
            airCount,
            clock,
        };
    }
    return { advance, free: () => WORLD.free() };
}
