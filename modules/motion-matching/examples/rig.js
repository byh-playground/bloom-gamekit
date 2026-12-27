import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';
import { solveTwoBone } from '../../kinematics/index.js';
export const READY = RAPIER.init();
const V = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const Y = V(0, 1, 0);
export const HEIGHT = 0.96;
export const HZ = 120;
export const MITT_RADIUS = 0.11;
export const REST = V(0.18, -0.89, 0.155);
const Q = (axis, radians) => new Quaternion().setFromAxisAngle(axis, radians);
const AIM = (a, b) => new Quaternion().setFromUnitVectors(Y, b.clone().sub(a).normalize());
export function pose(channels, side, proportion = 0.5, stride) {
    const [X, H, Z, LEAN, YAW, PIVOT, POLE, ROLL, SHIFT, GUARD] = channels;
    const TURN = Q(Y, side * YAW);
    const BASE = V(SHIFT * 0.08, HEIGHT - 0.045 * SHIFT, -side * 0.11 * SHIFT);
    const TORSO = Q(V(0, 0, 1), LEAN).multiply(Q(Y, side * YAW * 0.72));
    const TOP = BASE.clone().add(Y.clone().applyQuaternion(TORSO).multiplyScalar(0.48));
    const PARTS = [];
    function add(a, b, radius, parent, rotation = AIM(a, b)) {
        PARTS.push({ center: a.clone().lerp(b, 0.5), rotation, length: a.distanceTo(b), radius, parent, anchor: a });
    }
    add(BASE.clone().add(V(0, -0.08)), BASE.clone().add(V(0, 0.08)), 0.145, -1, TURN);
    add(BASE, TOP, 0.145, 0, TORSO);
    add(TOP, TOP.clone().add(V(0, 0.27)), 0.119, 1, Q(Y, side * 0.12 * YAW));
    for (const SIGN of [side, -side]) {
        const ATTACK = SIGN === side;
        const HIP = BASE.clone().add(V(0, 0, 0.1 * SIGN).applyQuaternion(TURN));
        const ANKLE = ATTACK ? V(X, HEIGHT + H, Z * side) : V(-0.12, 0.049, -side * 0.155);
        if (stride) {
            stride(ANKLE, SIGN, ATTACK);
        }
        const BEND = ATTACK ? V(1, Math.cos(POLE), side * Math.sin(POLE) * 1.7) : V(1, 0.4, -side * 0.22);
        const IK = solveTwoBone(HIP, ANKLE, BEND, 0.94 * proportion, 0.94 * (1 - proportion));
        const KNEE = V().copy(IK.joint),
            END = V().copy(IK.end);
        const I = PARTS.length;
        add(HIP, KNEE, 0.081, 0);
        add(KNEE, END, 0.063, I);
        const ROT = ATTACK
            ? Q(V(1, 0, 0), side * ROLL).multiply(Q(V(0, 0, 1), -Math.PI / 2 + ROLL * 0.32))
            : Q(Y, side * PIVOT).multiply(Q(V(0, 0, 1), -Math.PI / 2));
        add(END, END.clone().add(Y.clone().applyQuaternion(ROT).multiplyScalar(0.18)), 0.057, I + 1, ROT);
    }
    for (const SIGN of [side, -side]) {
        const SHOULDER = TOP.clone().add(V(0, -0.05, SIGN * 0.19).applyQuaternion(TORSO));
        const ELBOW = SHOULDER.clone().add(
            V(0.11 - (SIGN === side ? 0.38 : 0) * GUARD, -0.26, SIGN * (0.06 + 0.21 * GUARD))
                .normalize()
                .multiplyScalar(0.29),
        );
        const WRIST = ELBOW.clone().add(
            V(0.16 - (SIGN === side ? 0.4 : 0) * GUARD, 0.26 - 0.22 * GUARD, SIGN * 0.06)
                .normalize()
                .multiplyScalar(0.26),
        );
        const I = PARTS.length;
        add(SHOULDER, ELBOW, 0.056, 1);
        add(ELBOW, WRIST, 0.05, I);
        add(WRIST, WRIST.clone().add(V(0.065, 0.062)), 0.065, I + 1);
    }
    return PARTS;
}
function local(part, point) {
    return point.clone().sub(part.center).applyQuaternion(part.rotation.clone().invert());
}
export function simulate(samples, side, target, options = {}) {
    const WORLD = new RAPIER.World(V(0, -9.81));
    try {
        WORLD.timestep = 1 / HZ;
        const START = pose([REST.x, REST.y, REST.z, 0, 0, 0, 0, 0, 0, 0], side, options.proportion);
        const MAT = WORLD.createCollider(
            RAPIER.ColliderDesc.cuboid(4, 0.04, 4).setTranslation(0, -0.04, 0).setCollisionGroups(0x20001),
        );
        const BALL = options.ball
            ? WORLD.createRigidBody(
                  RAPIER.RigidBodyDesc.dynamic()
                      .setTranslation(target.x, target.y + HEIGHT, target.z)
                      .setGravityScale(0)
                      .setLinvel(0, 0, options.speed ?? 0)
                      .setCcdEnabled(true),
              )
            : null;
        const SHAPE = RAPIER.ColliderDesc.ball(MITT_RADIUS).setCollisionGroups(0x40001);
        const PAD = BALL
            ? WORLD.createCollider(SHAPE.setMass(0.32).setRestitution(0.42), BALL)
            : WORLD.createCollider(SHAPE.setTranslation(target.x, target.y + HEIGHT, target.z).setSensor(true));
        const BODIES = createRig(WORLD, START);
        const FRAMES = [];
        let errorZ = 0,
            velocityZ = 0;
        for (const SAMPLE of samples) {
            const TICK = FRAMES.length;
            const CHEST = BODIES[1];
            if (options.impulse && TICK === (options.tick ?? 12)) {
                CHEST.applyImpulse(V(0, 0, options.impulse), true);
            }
            const OBS = { errorZ, velocityZ: velocityZ + (CHEST.linvel().z - (FRAMES.at(-1)?.vz ?? 0)) };
            const {
                channels: CHANNELS,
                phase: PHASE,
                pad: POINT_TARGET = target,
                residual: RESIDUAL = 0,
                id: ID,
            } = typeof SAMPLE === 'function' ? SAMPLE(OBS) : SAMPLE;
            if (!BALL) {
                PAD.setTranslation(V(POINT_TARGET.x, POINT_TARGET.y + HEIGHT, POINT_TARGET.z));
            }

            const GOALS = pose(CHANNELS, side, options.proportion);
            driveRig(BODIES, GOALS, RESIDUAL);
            WORLD.step();
            const LAST = errorZ;
            errorZ = CHEST.translation().z - GOALS[1].center.z;
            velocityZ = (errorZ - LAST) * HZ;
            const PARTS = BODIES.map((b, i) => ({
                p: b.translation(),
                q: b.rotation(),
                length: START[i].length,
                radius: START[i].radius,
            }));
            const FOOT = V().copy(PARTS[5].p);
            FOOT.y -= HEIGHT;
            const SUPPORT = BODIES[8].collider(0);
            const POINT = BALL
                ? V()
                      .copy(BALL.translation())
                      .sub(V(0, HEIGHT, 0))
                : POINT_TARGET;
            const CONTACT = BALL
                ? PAD.contactCollider(BODIES[5].collider(0), 0.003) != null
                : WORLD.intersectionPair(PAD, BODIES[5].collider(0));
            const COM = V();
            let mass = 0;
            for (const B of BODIES) {
                COM.addScaledVector(B.translation(), B.mass());
                mass += B.mass();
            }
            COM.divideScalar(mass);
            FRAMES.push({
                parts: PARTS,
                errorZ,
                vz: CHEST.linvel().z,
                pad: POINT,
                ballSpeed: BALL?.linvel().x ?? 0,
                id: ID,
                residual: RESIDUAL,
                com: COM,
                foot: FOOT,
                aim: V(CHANNELS[0], CHANNELS[1], CHANNELS[2] * side),
                phase: PHASE,
                hit: CONTACT,
                grounded: SUPPORT.contactCollider(MAT, 0.015) != null,
                error: FOOT.distanceTo(POINT),
            });
        }
        return FRAMES;
    } finally {
        WORLD.free();
    }
}

export function createRig(world, start, both = false) {
    const BODIES = [];
    for (const [I, P] of start.entries()) {
        const BODY = world.createRigidBody(
            RAPIER.RigidBodyDesc.dynamic()
                .setTranslation(...P.center.toArray())
                .setRotation(P.rotation)
                .setCanSleep(false),
        );
        world.createCollider(
            RAPIER.ColliderDesc.capsule(Math.max(0.001, P.length / 2 - P.radius * 0.55), P.radius)
                .setMass(I < 2 ? 8 : 2)
                .setCollisionGroups(I === 5 || (both && I === 8) ? 0x10006 : 0x10002)
                .setFriction(0.85),
            BODY,
        );
        if (P.parent >= 0) {
            const JOINT = RAPIER.JointData.spherical(local(start[P.parent], P.anchor), local(P, P.anchor));
            world.createImpulseJoint(JOINT, BODIES[P.parent], BODY, true);
        }
        BODIES.push(BODY);
    }
    return BODIES;
}
export function driveRig(bodies, goals, residual, axis) {
    for (const [I, B] of bodies.entries()) {
        const GOAL = goals[I];
        const DELTA = GOAL.rotation.clone().multiply(new Quaternion().copy(B.rotation()).invert());
        const OMEGA = V(DELTA.x, DELTA.y, DELTA.z)
            .multiplyScalar(96 * (DELTA.w < 0 ? -1 : 1))
            .clampLength(0, 28);
        const VELOCITY = GOAL.center.clone().sub(B.translation()).multiplyScalar(43).clampLength(0, 12);
        const CONTROL = VELOCITY.sub(B.linvel()).multiplyScalar(B.mass() * 0.6);
        if (I === 1) {
            if (!axis) {
                CONTROL.z *= 0.12;
            }
            if (axis) {
                CONTROL.addScaledVector(axis, residual);
            } else {
                CONTROL.z += residual;
            }
        }
        if (I === 0) {
            if (axis) {
                CONTROL.addScaledVector(axis, -residual);
            } else {
                CONTROL.z -= residual;
            }
        }
        B.applyImpulse(CONTROL, true);
        B.setAngvel(V().copy(B.angvel()).lerp(OMEGA, 0.65), true);
    }
}
