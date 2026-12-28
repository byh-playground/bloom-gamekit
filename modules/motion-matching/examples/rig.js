import * as THREE from 'three';
import { createMotionRig, driveMotionRig } from '../index.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';
import { solveTwoBone } from '../../kinematics/index.js';

class Rig {
    static v(x = 0, y = 0, z = 0) {
        return new Vector3(x, y, z);
    }

    static q(axis, radians) {
        return new Quaternion().setFromAxisAngle(axis, radians);
    }

    static aim(a, b) {
        return new Quaternion().setFromUnitVectors(Y, b.clone().sub(a).normalize());
    }

    static pose(channels, side, proportion = 0.5, stride) {
        const [X, H, Z, LEAN, YAW, PIVOT, POLE, ROLL, SHIFT, GUARD] = channels;
        const TURN = Rig.q(Y, side * YAW);
        const BASE = Rig.v(SHIFT * 0.08, HEIGHT - 0.045 * SHIFT, -side * 0.11 * SHIFT);
        const TORSO = Rig.q(Rig.v(0, 0, 1), LEAN).multiply(Rig.q(Y, side * YAW * 0.72));
        const TOP = BASE.clone().add(Y.clone().applyQuaternion(TORSO).multiplyScalar(0.48));
        const PARTS = [];
        function add(a, b, radius, parent, rotation = Rig.aim(a, b)) {
            PARTS.push({
                center: a.clone().lerp(b, 0.5),
                rotation,
                length: a.distanceTo(b),
                radius,
                parent,
                anchor: a,
            });
        }
        add(BASE.clone().add(Rig.v(0, -0.08)), BASE.clone().add(Rig.v(0, 0.08)), 0.145, -1, TURN);
        add(BASE, TOP, 0.145, 0, TORSO);
        add(TOP, TOP.clone().add(Rig.v(0, 0.27)), 0.119, 1, Rig.q(Y, side * 0.12 * YAW));
        for (const SIGN of [side, -side]) {
            const ATTACK = SIGN === side;
            const HIP = BASE.clone().add(Rig.v(0, 0, 0.1 * SIGN).applyQuaternion(TURN));
            const ANKLE = ATTACK ? Rig.v(X, HEIGHT + H, Z * side) : Rig.v(-0.12, 0.049, -side * 0.155);
            if (stride) {
                stride(ANKLE, SIGN, ATTACK);
            }
            const BEND = ATTACK ? Rig.v(1, Math.cos(POLE), side * Math.sin(POLE) * 1.7) : Rig.v(1, 0.4, -side * 0.22);
            const IK = solveTwoBone(HIP, ANKLE, BEND, 0.94 * proportion, 0.94 * (1 - proportion));
            const KNEE = Rig.v().copy(IK.joint),
                END = Rig.v().copy(IK.end);
            const I = PARTS.length;
            add(HIP, KNEE, 0.081, 0);
            add(KNEE, END, 0.063, I);
            const ROT = ATTACK
                ? Rig.q(Rig.v(1, 0, 0), side * ROLL).multiply(Rig.q(Rig.v(0, 0, 1), -Math.PI / 2 + ROLL * 0.32))
                : Rig.q(Y, side * PIVOT).multiply(Rig.q(Rig.v(0, 0, 1), -Math.PI / 2));
            add(END, END.clone().add(Y.clone().applyQuaternion(ROT).multiplyScalar(0.18)), 0.057, I + 1, ROT);
        }
        for (const SIGN of [side, -side]) {
            const SHOULDER = TOP.clone().add(Rig.v(0, -0.05, SIGN * 0.19).applyQuaternion(TORSO));
            const ELBOW = SHOULDER.clone().add(
                Rig.v(0.11 - (SIGN === side ? 0.38 : 0) * GUARD, -0.26, SIGN * (0.06 + 0.21 * GUARD))
                    .normalize()
                    .multiplyScalar(0.29),
            );
            const WRIST = ELBOW.clone().add(
                Rig.v(0.16 - (SIGN === side ? 0.4 : 0) * GUARD, 0.26 - 0.22 * GUARD, SIGN * 0.06)
                    .normalize()
                    .multiplyScalar(0.26),
            );
            const I = PARTS.length;
            add(SHOULDER, ELBOW, 0.056, 1);
            add(ELBOW, WRIST, 0.05, I);
            add(WRIST, WRIST.clone().add(Rig.v(0.065, 0.062)), 0.065, I + 1);
        }
        return PARTS;
    }

    static simulate(samples, side, target, options = {}) {
        const WORLD = new RAPIER.World(Rig.v(0, -9.81));
        try {
            WORLD.timestep = 1 / HZ;
            const START = Rig.pose([REST.x, REST.y, REST.z, 0, 0, 0, 0, 0, 0, 0], side, options.proportion);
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
            const BODIES = Rig.createRig(WORLD, START);
            const FRAMES = [];
            let errorZ = 0,
                velocityZ = 0;
            for (const SAMPLE of samples) {
                const TICK = FRAMES.length;
                const CHEST = BODIES[1];
                if (options.impulse && TICK === (options.tick ?? 12)) {
                    CHEST.applyImpulse(Rig.v(0, 0, options.impulse), true);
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
                    PAD.setTranslation(Rig.v(POINT_TARGET.x, POINT_TARGET.y + HEIGHT, POINT_TARGET.z));
                }

                const GOALS = Rig.pose(CHANNELS, side, options.proportion);
                Rig.driveRig(BODIES, GOALS, RESIDUAL);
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
                const FOOT = Rig.v().copy(PARTS[5].p);
                FOOT.y -= HEIGHT;
                const SUPPORT = BODIES[8].collider(0);
                const POINT = BALL
                    ? Rig.v()
                          .copy(BALL.translation())
                          .sub(Rig.v(0, HEIGHT, 0))
                    : POINT_TARGET;
                const CONTACT = BALL
                    ? PAD.contactCollider(BODIES[5].collider(0), 0.003) != null
                    : WORLD.intersectionPair(PAD, BODIES[5].collider(0));
                const COM = Rig.v();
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
                    aim: Rig.v(CHANNELS[0], CHANNELS[1], CHANNELS[2] * side),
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

    static createRig(world, start, both = false) {
        const RIG = start.map((p, i) => ({
            name: 'body' + i,
            parent: p.parent,
            length: p.length,
            radius: p.radius,
            anchor: p.anchor.toArray(),
            rest: [...p.center.toArray(), ...p.rotation.toArray()],
            mass: i < 2 ? 8 : 2,
            groups: i === 5 || (both && i === 8) ? 0x10006 : 0x10002,
        }));
        return createMotionRig({ world, rig: RIG, rapier: RAPIER, three: THREE }).bodies;
    }

    static driveRig(bodies, goals, residual, axis) {
        driveMotionRig(bodies, goals, {
            adjust(i, control) {
                if (i === 1 && !axis) {
                    control.z *= 0.12;
                }
                if (i === 1 || i === 0) {
                    const FORCE = i === 1 ? residual : -residual;
                    if (axis) {
                        control.addScaledVector(axis, FORCE);
                    } else {
                        control.z += FORCE;
                    }
                }
            },
        });
    }
}
const POSE = Rig.pose;
const SIMULATE = Rig.simulate;
const CREATE_RIG = Rig.createRig;
const DRIVE_RIG = Rig.driveRig;
export { POSE as pose, SIMULATE as simulate, CREATE_RIG as createRig, DRIVE_RIG as driveRig };
export const READY = RAPIER.init();

const Y = Rig.v(0, 1, 0);
export const HEIGHT = 0.96;
export const HZ = 120;
export const MITT_RADIUS = 0.11;
export const REST = Rig.v(0.18, -0.89, 0.155);
