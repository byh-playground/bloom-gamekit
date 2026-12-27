import PACING from './pace.json' with { type: 'json' };
import { Vector3, Quaternion } from 'three';
import { createMotionNetwork } from '../../index.js';
import DATA from './recover.json' with { type: 'json' };
const PACE = createMotionNetwork(PACING, 6, 2);
const DECIDE = createMotionNetwork(DATA.decision, 3, 3);
const STEP = createMotionNetwork(DATA.stride, 3, 6);
const RISE = createMotionNetwork(DATA.stand, 3, 4);
const CLOSE = createMotionNetwork(DATA.approach, 2, 1);
const V = () => new Vector3();
const CLIP = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));

export function createRecovery(root, velocity, bodies, floor, pace = PACE) {
    const IMPULSE = V(),
        DIR = V(),
        START = V(),
        LIMBS = [];
    let progress = 0,
        ticks = 0,
        age = 0,
        mode = '',
        length = 0,
        lead = 1,
        run = 0,
        transfer = null,
        rise = null,
        down = false,
        approach = false;
    function enter(next) {
        mode = next;
        age = 0;
        transfer = null;
        rise = null;
    }
    function observe(delta) {
        // Use only measured changes of system momentum, including ground reactions.
        if (mode === 'fall') {
            return false;
        }
        if (!ticks && delta.length() > 30) {
            ticks = 8;
            IMPULSE.set(0, 0, 0);
        }
        if (!ticks) {
            return false;
        }
        IMPULSE.add(delta);
        ticks--;
        if (ticks > 1) {
            return false;
        }
        run = CLIP(Math.hypot(velocity.x, velocity.z) / 2.55);
        const [MOVE, FALL, DISTANCE] = DECIDE([CLIP(IMPULSE.length() / 1000), run, CLIP(root.y)]);
        if (ticks && FALL <= 0.5) {
            return false;
        }
        ticks = 0;
        if (MOVE < 0.5 || (mode === 'rise' && FALL <= 0.5)) {
            return false;
        }
        DIR.copy(IMPULSE).normalize();
        length = CLIP(DISTANCE, 0.1, 0.48);
        START.copy(root);
        const SPAN = V().copy(bodies[5].translation()).sub(bodies[8].translation());
        lead = SPAN.dot(DIR) > 0 ? 1 : -1;
        approach = true;
        down = false;
        enter(FALL > 0.5 ? 'fall' : 'step');
        return true;
    }
    function observation(p) {
        const HIP = bodies[0].translation(),
            TOP = bodies[1].translation();
        return [
            p,
            HIP.y,
            Math.hypot(TOP.x - HIP.x, TOP.z - HIP.z) / 0.24,
            Math.min(4, Math.abs(bodies[0].linvel().y)),
            Math.min(12, V().copy(bodies[1].angvel()).length()),
            Math.min(bodies[5].translation().y, bodies[8].translation().y),
        ];
    }
    function update(bag, goal, input) {
        age++;
        const MANUAL = Math.hypot(input.x, input.z) > 0.1;
        if (MANUAL || (goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) >= 0.38)) {
            approach = false;
        }
        if (!mode && approach && goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) < 0.38) {
            enter('close');
        }
        if (mode === 'close') {
            const D = V().copy(bag).sub(root).setY(0);
            const GAP = D.length() - 1.125;
            if (MANUAL || !goal || age > 250 || GAP < 0.055) {
                if (goal && !MANUAL) {
                    D.normalize();
                    goal.x = bag.x - D.x * 0.252;
                    goal.z = bag.z - D.z * 0.252;
                }
                approach = false;
                enter('');
                return null;
            }
            const SPEED = CLOSE([CLIP(GAP, 0, 3), CLIP(Math.hypot(velocity.x, velocity.z), 0, 3)])[0];
            return D.setLength(CLIP(SPEED, 1.1, 2.48));
        }
        if (!mode) {
            return null;
        }
        if (mode === 'step') {
            const P = CLIP(age / 30);
            transfer = STEP([P, length, run]);
            const POS = START.clone().addScaledVector(DIR, length * CLIP(transfer[0]));
            root.x = POS.x;
            root.z = POS.z;
            if (P >= 1 && root.y === 0) {
                enter('settle');
            }
        } else if (mode === 'fall') {
            const HIP = bodies[0].translation(),
                CHEST = bodies[1].translation();
            root.set(HIP.x, 0, HIP.z);
            velocity.y = 0;
            if (
                HIP.y < 0.38 &&
                CHEST.y < 0.43 &&
                [0, 1, 2].some((i) => floor.contactCollider(bodies[i].collider(0), 0.005))
            ) {
                down = true;
            }
            const [READY] = pace(observation(0));
            if (down && age > 64 && HIP.y < 0.38 && Math.abs(bodies[0].linvel().y) < 1.5 && READY > 0.56) {
                progress = 0;
                LIMBS.length = 0;
                for (const B of bodies) {
                    LIMBS.push({ center: V().copy(B.translation()), rotation: new Quaternion().copy(B.rotation()) });
                }
                enter('rise');
            }
        } else if (mode === 'rise') {
            const [, RATE] = pace(observation(progress));
            progress = CLIP(progress + CLIP(RATE, 0.58, 1.3) / 126);
            const P = progress;
            const HIP = bodies[0].translation(),
                CHEST = bodies[1].translation();
            rise = RISE([P, CLIP(HIP.y), CLIP(Math.hypot(CHEST.x - HIP.x, CHEST.z - HIP.z) / 0.24)]);
            if (P >= 1 && HIP.y > 0.87) {
                enter('settle');
            }
        } else if (mode === 'settle') {
            const HIP = bodies[0].translation(),
                CHEST = bodies[1].translation();
            if (age >= 6 && HIP.y > 0.86 && CHEST.y > 1.05 && Math.hypot(HIP.x - root.x, HIP.z - root.z) < 0.1) {
                enter(approach && goal && Math.hypot(goal.x - bag.x, goal.z - bag.z) < 0.38 ? 'close' : '');
            }
        }
        return V();
    }
    function foot(stance, sign, local) {
        if (transfer) {
            const FIRST = sign === lead;
            stance.addScaledVector(DIR.clone().applyQuaternion(local), length * transfer[FIRST ? 1 : 2]);
            stance.y += CLIP(transfer[FIRST ? 3 : 4]) * 0.2;
            stance.y += CLIP(transfer[5]) * 0.13;
        } else if (rise) {
            stance.x += rise[2];
        }
    }
    function adjust(parts) {
        if (!rise) {
            return;
        }
        const GAIN = CLIP(rise[3]);
        for (const [I, P] of parts.entries()) {
            P.center.lerp(LIMBS[I].center, 1 - GAIN);
            P.rotation.slerp(LIMBS[I].rotation, 1 - GAIN);
        }
    }
    function coast() {
        // Passive articulated fall. Remove servo drive, damp residual spin without teleporting.
        for (const B of bodies) {
            const L = V().copy(B.linvel());
            B.applyImpulse(L.multiplyScalar(-0.017 * B.mass()), true);
            B.setAngvel(V().copy(B.angvel()).multiplyScalar(0.977), true);
        }
    }
    return {
        observe,
        update,
        foot,
        adjust,
        coast,
        get mode() {
            return mode;
        },
        get down() {
            return down;
        },
        get lean() {
            return rise ? rise[1] : 0;
        },
        get lowering() {
            return rise ? 0.944 - CLIP(rise[0], 0.18, 0.944) : transfer ? CLIP(transfer[5]) * 0.13 : 0;
        },
    };
}
