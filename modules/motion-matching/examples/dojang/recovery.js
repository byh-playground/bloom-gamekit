import PACING from './pace.json' with { type: 'json' };
import { Vector3, Quaternion } from 'three';
import { createMotionNetwork } from '../../index.js';
import DATA from './recover.json' with { type: 'json' };

class RecoveryRules {
    static v() {
        return new Vector3();
    }

    static clip(x, a = 0, b = 1) {
        return Math.max(a, Math.min(b, x));
    }
}

const PACE = createMotionNetwork(PACING, 6, 2);
const DECIDE = createMotionNetwork(DATA.decision, 3, 3);
const STEP = createMotionNetwork(DATA.stride, 3, 6);
const RISE = createMotionNetwork(DATA.stand, 3, 4);
const CLOSE = createMotionNetwork(DATA.approach, 2, 1);

export function createRecovery(root, velocity, bodies, floor, ...args) {
    return new Recovery().open(root, velocity, bodies, floor, ...args);
}
class Recovery {
    #root;
    #velocity;
    #bodies;
    #floor;
    #pace;
    #impulse;
    #dir;
    #start;
    #limbs;
    #progress;
    #ticks;
    #age;
    #mode;
    #length;
    #lead;
    #run;
    #transfer;
    #rise;
    #down;
    #approach;
    open(root, velocity, bodies, floor, pace = PACE) {
        const OWNER = this;
        this.#root = root;
        this.#velocity = velocity;
        this.#bodies = bodies;
        this.#floor = floor;
        this.#pace = pace;

        this.#impulse = RecoveryRules.v();
        this.#dir = RecoveryRules.v();
        this.#start = RecoveryRules.v();
        this.#limbs = [];
        this.#progress = 0;
        this.#ticks = 0;
        this.#age = 0;
        this.#mode = '';
        this.#length = 0;
        this.#lead = 1;
        this.#run = 0;
        this.#transfer = null;
        this.#rise = null;
        this.#down = false;
        this.#approach = false;

        return {
            observe: this.#observe,
            update: this.#update,
            foot: this.#foot,
            adjust: this.#adjust,
            coast: this.#coast,
            get mode() {
                return OWNER.#mode;
            },
            get down() {
                return OWNER.#down;
            },
            get lean() {
                return OWNER.#rise ? OWNER.#rise[1] : 0;
            },
            get lowering() {
                return OWNER.#rise
                    ? 0.944 - RecoveryRules.clip(OWNER.#rise[0], 0.18, 0.944)
                    : OWNER.#transfer
                      ? RecoveryRules.clip(OWNER.#transfer[5]) * 0.13
                      : 0;
            },
        };
    }
    #enter(next) {
        this.#mode = next;
        this.#age = 0;
        this.#transfer = null;
        this.#rise = null;
    }
    #observe = (delta) => {
        // Use only measured changes of system momentum, including ground reactions.
        if (this.#mode === 'fall') {
            return false;
        }
        if (!this.#ticks && delta.length() > 30) {
            this.#ticks = 8;
            this.#impulse.set(0, 0, 0);
        }
        if (!this.#ticks) {
            return false;
        }
        this.#impulse.add(delta);
        this.#ticks--;
        if (this.#ticks > 1) {
            return false;
        }
        this.#run = RecoveryRules.clip(Math.hypot(this.#velocity.x, this.#velocity.z) / 2.55);
        const [MOVE, FALL, DISTANCE] = DECIDE([
            RecoveryRules.clip(this.#impulse.length() / 1000),
            this.#run,
            RecoveryRules.clip(this.#root.y),
        ]);
        if (this.#ticks && FALL <= 0.5) {
            return false;
        }
        this.#ticks = 0;
        if (MOVE < 0.5 || (this.#mode === 'rise' && FALL <= 0.5)) {
            return false;
        }
        this.#dir.copy(this.#impulse).normalize();
        this.#length = RecoveryRules.clip(DISTANCE, 0.1, 0.48);
        this.#start.copy(this.#root);
        const SPAN = RecoveryRules.v().copy(this.#bodies[5].translation()).sub(this.#bodies[8].translation());
        this.#lead = SPAN.dot(this.#dir) > 0 ? 1 : -1;
        this.#approach = true;
        this.#down = false;
        this.#enter(FALL > 0.5 ? 'fall' : 'step');
        return true;
    };
    #observation(p) {
        const HIP = this.#bodies[0].translation(),
            TOP = this.#bodies[1].translation();
        return [
            p,
            HIP.y,
            Math.hypot(TOP.x - HIP.x, TOP.z - HIP.z) / 0.24,
            Math.min(4, Math.abs(this.#bodies[0].linvel().y)),
            Math.min(12, RecoveryRules.v().copy(this.#bodies[1].angvel()).length()),
            Math.min(this.#bodies[5].translation().y, this.#bodies[8].translation().y),
        ];
    }
    #update = (bag, goal, input) => {
        this.#age++;
        const MANUAL = Math.hypot(input.x, input.z) > 0.1;
        if (MANUAL || (goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) >= 0.38)) {
            this.#approach = false;
        }
        if (!this.#mode && this.#approach && goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) < 0.38) {
            this.#enter('close');
        }
        if (this.#mode === 'close') {
            const D = RecoveryRules.v().copy(bag).sub(this.#root).setY(0);
            const GAP = D.length() - 1.125;
            if (MANUAL || !goal || this.#age > 250 || GAP < 0.055) {
                if (goal && !MANUAL) {
                    D.normalize();
                    goal.x = bag.x - D.x * 0.252;
                    goal.z = bag.z - D.z * 0.252;
                }
                this.#approach = false;
                this.#enter('');
                return null;
            }
            const SPEED = CLOSE([
                RecoveryRules.clip(GAP, 0, 3),
                RecoveryRules.clip(Math.hypot(this.#velocity.x, this.#velocity.z), 0, 3),
            ])[0];
            return D.setLength(RecoveryRules.clip(SPEED, 1.1, 2.48));
        }
        if (!this.#mode) {
            return null;
        }
        if (this.#mode === 'step') {
            const P = RecoveryRules.clip(this.#age / 30);
            this.#transfer = STEP([P, this.#length, this.#run]);
            const POS = this.#start
                .clone()
                .addScaledVector(this.#dir, this.#length * RecoveryRules.clip(this.#transfer[0]));
            this.#root.x = POS.x;
            this.#root.z = POS.z;
            if (P >= 1 && this.#root.y === 0) {
                this.#enter('settle');
            }
        } else if (this.#mode === 'fall') {
            const HIP = this.#bodies[0].translation(),
                CHEST = this.#bodies[1].translation();
            this.#root.set(HIP.x, 0, HIP.z);
            this.#velocity.y = 0;
            if (
                HIP.y < 0.38 &&
                CHEST.y < 0.43 &&
                [0, 1, 2].some((i) => this.#floor.contactCollider(this.#bodies[i].collider(0), 0.005))
            ) {
                this.#down = true;
            }
            const [READY] = (0, this.#pace)(this.#observation(0));
            if (
                this.#down &&
                this.#age > 64 &&
                HIP.y < 0.38 &&
                Math.abs(this.#bodies[0].linvel().y) < 1.5 &&
                READY > 0.56
            ) {
                this.#progress = 0;
                this.#limbs.length = 0;
                for (const B of this.#bodies) {
                    this.#limbs.push({
                        center: RecoveryRules.v().copy(B.translation()),
                        rotation: new Quaternion().copy(B.rotation()),
                    });
                }
                this.#enter('rise');
            }
        } else if (this.#mode === 'rise') {
            const [, RATE] = (0, this.#pace)(this.#observation(this.#progress));
            this.#progress = RecoveryRules.clip(this.#progress + RecoveryRules.clip(RATE, 0.58, 1.3) / 126);
            const P = this.#progress;
            const HIP = this.#bodies[0].translation(),
                CHEST = this.#bodies[1].translation();
            this.#rise = RISE([
                P,
                RecoveryRules.clip(HIP.y),
                RecoveryRules.clip(Math.hypot(CHEST.x - HIP.x, CHEST.z - HIP.z) / 0.24),
            ]);
            if (P >= 1 && HIP.y > 0.87) {
                this.#enter('settle');
            }
        } else if (this.#mode === 'settle') {
            const HIP = this.#bodies[0].translation(),
                CHEST = this.#bodies[1].translation();
            if (
                this.#age >= 6 &&
                HIP.y > 0.86 &&
                CHEST.y > 1.05 &&
                Math.hypot(HIP.x - this.#root.x, HIP.z - this.#root.z) < 0.1
            ) {
                this.#enter(this.#approach && goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) < 0.38 ? 'close' : '');
            }
        }
        return RecoveryRules.v();
    };
    #foot = (stance, sign, local) => {
        if (this.#transfer) {
            const FIRST = sign === this.#lead;
            stance.addScaledVector(
                this.#dir.clone().applyQuaternion(local),
                this.#length * this.#transfer[FIRST ? 1 : 2],
            );
            stance.y += RecoveryRules.clip(this.#transfer[FIRST ? 3 : 4]) * 0.2;
            stance.y += RecoveryRules.clip(this.#transfer[5]) * 0.13;
        } else if (this.#rise) {
            stance.x += this.#rise[2];
        }
    };
    #adjust = (parts) => {
        if (!this.#rise) {
            return;
        }
        const GAIN = RecoveryRules.clip(this.#rise[3]);
        for (const [I, P] of parts.entries()) {
            P.center.lerp(this.#limbs[I].center, 1 - GAIN);
            P.rotation.slerp(this.#limbs[I].rotation, 1 - GAIN);
        }
    };
    #coast = () => {
        // Passive articulated fall. Remove servo drive, damp residual spin without teleporting.
        for (const B of this.#bodies) {
            const L = RecoveryRules.v().copy(B.linvel());
            B.applyImpulse(L.multiplyScalar(-0.017 * B.mass()), true);
            B.setAngvel(RecoveryRules.v().copy(B.angvel()).multiplyScalar(0.977), true);
        }
    };
}
