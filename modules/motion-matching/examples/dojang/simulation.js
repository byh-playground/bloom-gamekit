import { createRecovery } from './recovery.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { Vector3, Quaternion } from 'three';
import { createLatentMatcher, createMotionNetwork } from '../../index.js';
import { CLIPS } from '../clips.js';
import { condition } from '../taekwondo.js';
import { pose, createRig, driveRig, HEIGHT, HZ } from '../rig.js';
import RESPONSE from './reaction.json' with { type: 'json' };
import FOOTWORK from './footwork.json' with { type: 'json' };
import MODEL from '../strike.json' with { type: 'json' };

class Simulation {
    static v(x = 0, y = 0, z = 0) {
        return new Vector3(x, y, z);
    }

    static limit(x, a, b) {
        return Math.max(a, Math.min(b, x));
    }

    static height(y, vy, t) {
        return Math.max(0, y + vy * t - (GRAVITY * t * t) / 2);
    }
}

const UP = Simulation.v(0, 1, 0),
    CENTER = Simulation.v(0.58, 1.29, 0),
    DT = 1 / HZ;

const LMM = createLatentMatcher(MODEL);
const CONTROL = createMotionNetwork(MODEL.policy, 2, 1);
const PLANT = createMotionNetwork(RESPONSE.plant, 5, 1);
const TRANSITION = createMotionNetwork(RESPONSE.transition, 4, 2);
const REACTION = createMotionNetwork(RESPONSE.reaction, 4, 3);
const DRIVE = createMotionNetwork(FOOTWORK.drive, 5, 2);
const STRIDE = createMotionNetwork(FOOTWORK.stride, 7, 7);
const BALANCE = createMotionNetwork(FOOTWORK.balance, 8, 4);
const REST = [0.18, -0.89, 0.155, 0.04, 0, 0, 0, 0, 0, 0.6];
const GRAVITY = 15;

export function createDojang(...args) {
    return new Dojang().open(...args);
}
class Dojang {
    #world;
    #bag;
    #pad;
    #plants;
    #root;
    #velocity;
    #bodies;
    #recovery;
    #action;
    #buffer;
    #yaw;
    #gait;
    #clock;
    #remaining;
    #hits;
    #seq;
    #jump;
    #last;
    #lateral;
    #rate;
    #landing;
    #airCount;
    #push;
    #reference;
    #risk;
    #ready;
    #feedbackTicks;
    #pulse;
    #elapsed;
    open({ pace } = {}) {
        this.#world = new RAPIER.World(Simulation.v(0, -9.81));
        this.#world.timestep = DT;
        const FLOOR = this.#world.createCollider(
            RAPIER.ColliderDesc.cuboid(8, 0.05, 8).setTranslation(0, -0.05, 0).setCollisionGroups(0x20001),
        );
        // Keep a passive body inside the mat even when it is hit again on the ground.
        for (const SIGN of [-1, 1]) {
            this.#world.createCollider(
                RAPIER.ColliderDesc.cuboid(0.12, 3, 4)
                    .setTranslation(SIGN * 4.12, 3, 0)
                    .setCollisionGroups(0x20001),
            );
            this.#world.createCollider(
                RAPIER.ColliderDesc.cuboid(5, 3, 0.12)
                    .setTranslation(0, 3, SIGN * 3.12)
                    .setCollisionGroups(0x20001),
            );
        }
        this.#bag = this.#world.createRigidBody(
            RAPIER.RigidBodyDesc.dynamic()
                .setTranslation(...CENTER.toArray())
                .lockRotations()
                .setGravityScale(0)
                .setLinearDamping(3)
                .setCcdEnabled(true),
        );
        this.#pad = this.#world.createCollider(
            RAPIER.ColliderDesc.cylinder(0.8, 0.26).setMass(6).setRestitution(0.32).setCollisionGroups(0x40001),
            this.#bag,
        );
        this.#plants = [null, null];
        this.#root = Simulation.v(-0.55);
        this.#velocity = Simulation.v();
        const START = pose(REST, 1);
        for (const P of START) {
            P.center.add(this.#root);
            P.anchor.add(this.#root);
        }
        this.#bodies = createRig(this.#world, START, true);
        this.#recovery = createRecovery(this.#root, this.#velocity, this.#bodies, FLOOR, pace);
        this.#action = null;
        this.#buffer = null;
        this.#yaw = 0;
        this.#gait = 0;
        this.#clock = 0;
        this.#remaining = 0;
        this.#hits = 0;
        this.#seq = 0;
        this.#jump = 0;
        this.#last = null;
        this.#lateral = 0;
        this.#rate = 0;
        this.#landing = 0;
        this.#airCount = 0;

        // Integrate N·s over eight fixed ticks, independent of display frame rate.
        this.#push = Simulation.v();
        this.#reference = [Simulation.v(), Simulation.v()];
        this.#risk = 0;
        this.#ready = 1;
        this.#feedbackTicks = 0;
        // Compare commanded momentum to measured momentum. Joint impulses cancel in the sum.

        this.#pulse = 0;
        this.#elapsed = Infinity;

        return { advance: this.#advance, free: this.#free };
    }
    #axis() {
        return Simulation.v(Math.sin(this.#yaw), 0, Math.cos(this.#yaw));
    }
    #aim(point, side, c, t) {
        const RANGE = Math.hypot(point.x - this.#root.x, point.z - this.#root.z);
        const FORWARD = Simulation.v(Math.cos(this.#yaw), 0, -Math.sin(this.#yaw));
        const D = Simulation.v().copy(point).sub(this.#root);
        const LEAD = this.#velocity.clone().setY(0).multiplyScalar(Math.min(t, 0.14));
        const X = Math.max(0, D.dot(FORWARD) - LEAD.dot(FORWARD));
        const Z = D.sub(LEAD).dot(this.#axis()) * side;
        const Y = point.y - HEIGHT - Simulation.height(this.#root.y, this.#velocity.y, t);
        return condition(
            c,
            Simulation.limit(this.#action?.phase ?? 0, 0, 1),
            Simulation.limit(Math.max(X, RANGE * 0.68), 0.22, 1.13),
            Simulation.limit(Y, -0.3, 0.86),
            Simulation.limit(Z, -0.53, 0.53),
        );
    }
    #begin(point) {
        this.#yaw = Math.atan2(this.#root.z - point.z, point.x - this.#root.x);
        const LOAD = Simulation.limit(
            0.5 +
                Math.sin(this.#gait) * Math.min(0.25, Math.hypot(this.#velocity.x, this.#velocity.z) * 0.1) +
                this.#lateral,
            0.04,
            0.96,
        );
        const OPTIONS = [];
        for (const SIDE of [1, -1]) {
            for (const [I, C] of CLIPS.entries()) {
                const Q = this.#aim(point, SIDE, I, (C.durationMs * C.contact) / 1300);
                const M = LMM.project([...Q, SIDE === 1 ? 1 - LOAD : LOAD, this.#lateral * SIDE, this.#rate * SIDE]);
                OPTIONS.push({ ...M, side: SIDE, clip: C, index: I });
            }
        }
        const CHOICE = OPTIONS.sort((a, b) => b.score - a.score)[0];
        this.#action = { ...CHOICE, phase: 0, hit: false, point, id: ++this.#seq, air: this.#root.y > 0.01 };
        this.#last = { id: this.#seq, label: CHOICE.clip.label, side: CHOICE.side, hit: false, air: this.#action.air };
    }
    #momentum() {
        const M = Simulation.v();
        for (const B of this.#bodies) {
            M.addScaledVector(B.linvel(), B.mass());
        }
        return M.setY(0);
    }
    #feedback(axis) {
        const P = this.#bodies[0],
            C = this.#bodies[1];
        const X = Simulation.limit(P.translation()[axis] - this.#reference[0][axis], -0.26, 0.26);
        const Y = Simulation.limit(C.translation()[axis] - this.#reference[1][axis], -0.31, 0.31);
        const D = Simulation.limit(C.linvel()[axis] - this.#velocity[axis], -7, 7);
        return REACTION([X, Y, D, Number(this.#root.y > 0)]);
    }
    #step = (input) => {
        const OWNER = this;
        this.#clock += DT;
        const ASSIST = this.#recovery.update(this.#bag.translation(), this.#buffer, input);
        const RUN = Math.min(1, Math.hypot(this.#velocity.x, this.#velocity.z) / 2.55);
        const SUPPORT = Simulation.limit(this.#lateral * 10, -1, 1);
        const LAUNCH = this.#jump > 0 && this.#root.y === 0 && !this.#recovery.mode;
        if (LAUNCH) {
            this.#velocity.y = Simulation.limit(DRIVE([0, 0, 1, RUN, SUPPORT])[1], 4, 5.3);
            this.#landing = 0;
            this.#jump = 0;
            this.#airCount++;
        }
        this.#jump = Math.max(0, this.#jump - DT);
        const FX = this.#feedbackTicks > 0 ? this.#feedback('x') : [0, 0, 0];
        const FZ = this.#feedbackTicks > 0 ? this.#feedback('z') : [0, 0, 0];
        this.#risk = Simulation.limit(Math.max(FX[2], FZ[2]), 0, 1);
        if (
            !this.#recovery.mode &&
            this.#buffer &&
            (!this.#action || this.#ready > 0.5) &&
            this.#risk < 0.45 &&
            !this.#pulse
        ) {
            this.#action = null;
            this.#begin(this.#buffer);
            this.#buffer = null;
        }
        const SPEED = this.#action ? (this.#root.y > 0 ? 1.45 : 0.74) : 2.55;
        const WANT = ASSIST ?? Simulation.v(input.x, 0, input.z).clampLength(0, 1).multiplyScalar(SPEED);
        function accelerate(error) {
            if (Math.abs(error) < 0.01) {
                return error;
            }
            const DV = DRIVE([error, Number(OWNER.#root.y > 0), 0, RUN, SUPPORT])[0];
            return Simulation.limit(DV, Math.min(0, error), Math.max(0, error));
        }
        this.#velocity.x += accelerate(WANT.x - this.#velocity.x);
        this.#velocity.z += accelerate(WANT.z - this.#velocity.z);
        this.#root.x = Simulation.limit(this.#root.x + this.#velocity.x * DT, -3.35, 3.35);
        this.#root.z = Simulation.limit(this.#root.z + this.#velocity.z * DT, -2.35, 2.35);
        const BAG_POS = Simulation.v().copy(this.#bag.translation());
        const GAP = this.#root.clone().sub(BAG_POS).setY(0);
        if (GAP.length() < 0.62) {
            this.#root.add(GAP.setLength(0.62 - GAP.length()));
        }
        this.#landing = Math.max(0, this.#landing - DT);
        if (this.#root.y > 0 || this.#velocity.y > 0) {
            this.#root.y = Simulation.height(this.#root.y, this.#velocity.y, DT);
            this.#velocity.y -= GRAVITY * DT;
            if (this.#root.y === 0) {
                this.#velocity.y = 0;
                this.#landing = 0.16;
            }
        }
        const WALK = Math.hypot(this.#velocity.x, this.#velocity.z);
        this.#gait += WALK * DT * 6.7;
        const SIDE = this.#action?.side ?? 1;
        let channels = REST.slice();
        if (this.#action) {
            const A = this.#action;
            A.air ||= this.#root.y > 0.01;
            this.#last.air = A.air;
            const T = Math.max(0, ((A.clip.contact - A.phase) * A.clip.durationMs) / 1300);
            const Q = this.#aim(A.point, SIDE, A.index, T);
            A.state = LMM.advance(A.state, Q);
            channels = LMM.sample(A.state);
        } else {
            const DIRECTION = Math.atan2(this.#root.z - BAG_POS.z, BAG_POS.x - this.#root.x);
            this.#yaw += Math.atan2(Math.sin(DIRECTION - this.#yaw), Math.cos(DIRECTION - this.#yaw)) * 0.125;
            channels[3] += 0.03 * Math.sin(this.#clock * 3);
        }
        const ROT = new Quaternion().setFromAxisAngle(UP, this.#yaw);
        const MOVE = this.#velocity.clone().setY(0).applyQuaternion(ROT.clone().invert());
        const [WEIGHT, RELEASE] = this.#action
            ? TRANSITION([this.#action.phase, RUN, Number(this.#root.y > 0), this.#risk])
            : [0, 1];
        const BLEND = Simulation.limit(WEIGHT, 0, 1);
        this.#ready = RELEASE;
        // Body feedback in the character frame, measured before setting this tick's targets.
        const LOCAL = ROT.clone().invert();
        const OFFSET = Simulation.v()
            .copy(this.#bodies[1].translation())
            .sub(this.#bodies[0].translation())
            .applyQuaternion(LOCAL);
        const ERROR = Simulation.v().copy(this.#bodies[0].translation()).sub(this.#root).applyQuaternion(LOCAL);
        const DRIFT = Simulation.v().copy(this.#bodies[0].linvel()).sub(this.#velocity).applyQuaternion(LOCAL);
        const [DX, DY, DZ, LEAN] =
            this.#landing > 0
                ? BALANCE([
                      this.#landing / 0.16,
                      Simulation.limit(ERROR.z, -0.18, 0.18),
                      Simulation.limit(ERROR.x, -0.18, 0.18),
                      Simulation.limit(ERROR.y - HEIGHT + 0.016, -0.15, 0.15),
                      Simulation.limit(DRIFT.z, -3, 3),
                      Simulation.limit(DRIFT.x, -3, 3),
                      Simulation.limit(DRIFT.y, -5, 5),
                      Simulation.limit(OFFSET.x, -0.1, 0.1),
                  ])
                : [0, 0, 0, 0];
        const CORRECTION = Simulation.v(DX, DY, DZ)
            .multiplyScalar(0.1 * (1 - BLEND))
            .applyQuaternion(ROT);
        const STEPS = [1, -1].map((sign) =>
            STRIDE([
                sign * Math.sin(this.#gait),
                sign * Math.cos(this.#gait),
                MOVE.x / 2.55,
                MOVE.z / 2.55,
                WALK / 2.55,
                this.#root.y,
                this.#velocity.y / 5,
            ]),
        );
        const DROP = Simulation.limit(STEPS[0][5], 0, 0.1) * (1 - BLEND);
        for (const I of [3, 4, 5, 8, 9]) {
            channels[I] = REST[I] + (channels[I] - REST[I]) * BLEND;
        }
        channels[3] += LEAN * 0.1 * (1 - BLEND);
        channels[4] += SIDE * STEPS[0][6] * (1 - BLEND);
        channels[3] += this.#recovery.lean;
        const PARTS = pose(channels, SIDE, 0.5, (ankle, sign, attack) => {
            const INDEX = sign === 1 ? 0 : 1;
            const [X, Z, LIFT, TUCK, CONTACT] = STEPS[INDEX];
            const STANCE = Simulation.v(0.135 * sign + X, 0.065 + Math.max(0, LIFT) + DROP, 0.158 * sign + Z);
            // Predict retained world offset directly. The previous output is the next memory.
            const GOAL = STANCE.clone().applyQuaternion(ROT).add(this.#root);
            const DELTA = (this.#plants[INDEX] ?? GOAL).clone().sub(GOAL);
            function retain(d) {
                const Q = [CONTACT, RUN, OWNER.#root.y, BLEND, Simulation.limit(d, -0.24, 0.24)];
                const POS = PLANT(Q)[0];
                Q[4] *= -1;
                return (POS - PLANT(Q)[0]) / 16;
            }
            const HOLD = Simulation.v(retain(DELTA.x), 0, retain(DELTA.z));
            this.#plants[INDEX] = GOAL.add(HOLD);
            STANCE.add(HOLD.applyQuaternion(LOCAL));
            if (!attack && this.#root.y > 0) {
                ankle.y += Math.max(0, TUCK);
            }
            STANCE.y += this.#recovery.mode === 'rise' ? this.#recovery.lowering : 0;
            this.#recovery.foot(STANCE, sign, LOCAL);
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
        const AXIS = this.#axis();
        for (const P of PARTS) {
            P.center.applyQuaternion(ROT).add(this.#root);
            P.center.y -= 0.016 + DROP + this.#recovery.lowering;
            P.center.add(CORRECTION);
            P.rotation.premultiply(ROT);
        }
        this.#reference[0].copy(PARTS[0].center);
        this.#reference[1].copy(PARTS[1].center);
        if (this.#feedbackTicks > 0) {
            const SHIFT = Simulation.v(FX[0], 0, FZ[0]).multiplyScalar(0.125);
            const BRACE = Simulation.v(FX[1], 0, FZ[1]).multiplyScalar(0.125);
            for (const [I, P] of PARTS.entries()) {
                if (I === 5 || I === 8) {
                    continue;
                }
                P.center.add(SHIFT);
                if (I === 1 || I === 2 || I >= 9) {
                    P.center.add(BRACE);
                }
            }
        }
        this.#recovery.adjust(PARTS);
        if (this.#recovery.mode === 'fall') {
            this.#recovery.coast();
        } else {
            driveRig(this.#bodies, PARTS, Simulation.limit(CONTROL([this.#lateral, this.#rate])[0], -10, 10), AXIS);
        }
        this.#bag.applyImpulse(
            CENTER.clone()
                .sub(BAG_POS)
                .multiplyScalar(360 * DT)
                .addScaledVector(this.#bag.linvel(), -26 * DT),
            true,
        );
        const FOOT = this.#bodies[SIDE === 1 ? 5 : 8];
        const INCOMING = Simulation.v().copy(FOOT.linvel()).sub(this.#bag.linvel());
        const BEFORE = this.#momentum();
        if (this.#pulse > 0) {
            this.#bodies[1].applyImpulse(this.#push, true);
            this.#pulse--;
        }
        this.#world.step();
        const CHANGE = this.#momentum().sub(BEFORE);
        if (this.#recovery.observe(CHANGE)) {
            this.#action = null;
            this.#plants.fill(null);
            this.#velocity.x = 0;
            this.#velocity.z = 0;
        }
        const IMPULSE = CHANGE.length();
        this.#feedbackTicks = IMPULSE > 13 ? 24 : Math.max(0, this.#feedbackTicks - 1);
        this.#elapsed += DT;
        const DIFF = Simulation.v().copy(this.#bodies[1].translation()).sub(PARTS[1].center).dot(AXIS);
        this.#rate = (DIFF - this.#lateral) * HZ;
        this.#lateral = DIFF;
        if (this.#action) {
            const A = this.#action;
            const POINT = Simulation.v().copy(FOOT.translation());
            const NORMAL = BAG_POS.clone().sub(POINT).setY(0).normalize();
            const APPROACH = INCOMING.dot(NORMAL);
            if (
                !A.hit &&
                A.phase > 0.34 &&
                POINT.y > 0.54 &&
                A.phase < A.clip.contact + 0.1 &&
                APPROACH > 0.45 &&
                this.#pad.contactCollider(FOOT.collider(0), 0.005)
            ) {
                A.hit = true;
                this.#hits++;
                this.#last.hit = true;
                this.#last.impact = POINT;
                this.#last.speed = APPROACH;
            }
            A.phase += (1300 * DT) / A.clip.durationMs;
            if (A.phase >= 1) {
                this.#action = null;
            }
        }
    };
    #advance = (input) => {
        if (input.push && Number.isFinite(input.push.x) && Number.isFinite(input.push.z)) {
            this.#push
                .set(input.push.x, 0, input.push.z)
                .clampLength(0, 840)
                .multiplyScalar(1 / 8);
            this.#pulse = 8;
            this.#elapsed = 0;
        }
        if (input.jump) {
            this.#jump = 0.12;
        }
        if (input.target) {
            this.#buffer = { ...input.target };
        }
        this.#remaining += Math.min(0.1, input.dt);
        while (this.#remaining >= DT) {
            this.#remaining -= DT;
            this.#step(input);
        }
        return {
            root: this.#root.toArray(),
            bag: this.#bag.translation(),
            parts: this.#bodies.map((b) => [b.translation(), b.rotation()]),
            phase: this.#action?.phase ?? 0,
            hits: this.#hits,
            queued: !!this.#buffer,
            recovery: this.#recovery.mode,
            groundedFall: this.#recovery.down,

            sincePush: this.#elapsed,
            last: this.#last,
            airCount: this.#airCount,
            clock: this.#clock,
        };
    };
    #free = () => this.#world.free();
}
