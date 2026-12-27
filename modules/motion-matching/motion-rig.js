import { checkRig, checkVector } from './motion-format.js';

/** Rapier and Three are injected by the consumer. The World is owned and stepped by the game. */
export function createMotionRig({ rapier, three, world, rig, origin = [0, 0, 0] }) {
    checkRig(rig);
    checkVector(origin, 3);

    const PARTS = rig.map((b) => ({
        center: new three.Vector3().fromArray(b.rest),
        rotation: new three.Quaternion().fromArray(b.rest, 3),
    }));
    function local(i, anchor) {
        return new three.Vector3()
            .fromArray(anchor)
            .sub(PARTS[i].center)
            .applyQuaternion(PARTS[i].rotation.clone().invert());
    }
    const BODIES = [];
    function dispose() {
        for (const BODY of BODIES) {
            world.removeRigidBody(BODY);
        }
        BODIES.length = 0;
    }
    try {
        for (const [I, P] of rig.entries()) {
            const BODY = world.createRigidBody(
                rapier.RigidBodyDesc.dynamic()
                    .setTranslation(
                        ...PARTS[I].center
                            .clone()
                            .add(new three.Vector3(...origin))
                            .toArray(),
                    )
                    .setRotation(PARTS[I].rotation)
                    .setCanSleep(false),
            );
            BODIES.push(BODY);
            world.createCollider(
                rapier.ColliderDesc.capsule(Math.max(0.001, P.length / 2 - P.radius * 0.55), P.radius)
                    .setMass(P.mass)
                    .setCollisionGroups(P.groups ?? 0x10002)
                    .setFriction(P.friction ?? 0.85),
                BODY,
            );
            if (P.parent >= 0) {
                const JOINT = rapier.JointData.spherical(local(P.parent, P.anchor), local(I, P.anchor));
                world.createImpulseJoint(JOINT, BODIES[P.parent], BODY, true);
            }
        }
    } catch (error) {
        dispose();
        throw error;
    }
    return { bodies: BODIES, dispose };
}

/** Impulse servo. A game-specific policy may adjust each control impulse before it is applied. */
export function driveMotionRig(
    bodies,
    goals,
    {
        adjust,
        positionGain = 43,
        rotationGain = 96,
        maxSpeed = 12,
        maxAngularSpeed = 28,
        damping = 0.6,
        angularBlend = 0.65,
    } = {},
) {
    if (!bodies.length || goals.length !== bodies.length) {
        throw new RangeError('강체와 자세 수 불일치');
    }
    if (
        ![positionGain, rotationGain, maxSpeed, maxAngularSpeed, damping, angularBlend].every(
            (v) => Number.isFinite(v) && v >= 0,
        ) ||
        angularBlend > 1 ||
        damping > 1
    ) {
        throw new RangeError('관절 구동 설정 오류');
    }
    for (const [I, B] of bodies.entries()) {
        const GOAL = goals[I];
        const DELTA = GOAL.rotation.clone().multiply(GOAL.rotation.clone().copy(B.rotation()).invert());
        const OMEGA = GOAL.center
            .clone()
            .set(DELTA.x, DELTA.y, DELTA.z)
            .multiplyScalar(rotationGain * (DELTA.w < 0 ? -1 : 1))
            .clampLength(0, maxAngularSpeed);
        const VELOCITY = GOAL.center.clone().sub(B.translation()).multiplyScalar(positionGain).clampLength(0, maxSpeed);
        const CONTROL = VELOCITY.sub(B.linvel()).multiplyScalar(B.mass() * damping);
        if (adjust) {
            adjust(I, CONTROL, B);
        }
        B.applyImpulse(CONTROL, true);
        B.setAngvel(GOAL.center.clone().copy(B.angvel()).lerp(OMEGA, angularBlend), true);
    }
}
