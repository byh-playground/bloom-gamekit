import { createLatentMatcher, createMotionNetwork } from '../index.js';
import { CLIPS } from './clips.js';
import { HZ, simulate } from './rig.js';

class Taekwondo {
    static condition(i, phase, x, y, z) {
        return [
            ...CLIPS.map((_, j) => Number(i === j)),
            phase,
            Math.sin(phase * Math.PI * 2),
            Math.cos(phase * Math.PI * 2),
            Math.sin(phase * Math.PI * 4),
            Math.cos(phase * Math.PI * 4),
            x,
            y,
            z,
        ];
    }

    static engine(model) {
        if (
            model.version !== 'bloom-strike-1' ||
            model.poseSize !== 10 ||
            model.querySize !== 15 ||
            model.conditionSize !== 12 ||
            model.latentSize !== 8
        ) {
            throw new Error('모델 규격 오류');
        }
        const LMM = createLatentMatcher(model);
        const IMPACT = model.impact ? createMotionNetwork(model.impact, 7, 1) : null;
        const POLICY = createMotionNetwork(model.policy, 2, 1);
        function attempt(target, load = 0.5, forced = '', options = {}) {
            const { speed: SPEED = 0, feedback: FEEDBACK = false, control: CONTROL = true } = options;
            function search(phase, error, velocity, lock, elapsed = 0) {
                const RANKED = [];
                for (const SIDE of lock ? [lock] : options.side ? [options.side] : [1, -1]) {
                    for (const [I, C] of CLIPS.entries()) {
                        const Z = target.z + SPEED * (elapsed + ((C.contact - phase) * C.durationMs) / 1000);
                        const Q = Taekwondo.condition(I, phase, target.x, target.y, Z * SIDE);
                        const MATCH = LMM.project([...Q, SIDE === 1 ? 1 - load : load, error * SIDE, velocity * SIDE]);
                        if (options.power && IMPACT) {
                            MATCH.score += options.power * IMPACT([...Q.slice(0, 4), ...Q.slice(-3)])[0];
                        }
                        RANKED.push({ ...MATCH, side: SIDE, id: C.id, index: I });
                    }
                }
                return RANKED.sort((a, b) => b.score - a.score);
            }
            const RANKED = search(0, 0, 0);
            let choice = RANKED.find((c) => !forced || forced === c.id);
            const SIDE = choice.side;
            let state = choice.state,
                phase = 0,
                queries = 0,
                clip = CLIPS[choice.index];
            const START = clip.id;
            function next({ errorZ, velocityZ }) {
                if (FEEDBACK && !queries && phase < 0.32 && (Math.abs(velocityZ) > 2.5 || Math.abs(errorZ) > 0.05)) {
                    const OPTIONS = search(phase, errorZ, velocityZ, SIDE, time / HZ);
                    choice = OPTIONS.find((c) => !forced || forced === c.id);
                    clip = CLIPS[choice.index];
                    state = choice.state;
                    queries++;
                }
                const PAD = { ...target, z: target.z + (SPEED * time) / HZ };
                const Z = PAD.z + (SPEED * (clip.contact - phase) * clip.durationMs) / 1000;
                const CHANNELS = LMM.sample(state);
                const SAMPLE = {
                    phase,
                    channels: CHANNELS,
                    pad: PAD,
                    id: clip.id,
                    residual: CONTROL ? Math.max(-16, Math.min(16, POLICY([errorZ, velocityZ])[0])) : 0,
                };
                phase = Math.min(1, phase + 1000 / (HZ * clip.durationMs));
                state = LMM.advance(state, Taekwondo.condition(choice.index, phase, target.x, target.y, Z * SIDE));
                time++;
                return SAMPLE;
            }
            let time = 0;
            function* stream() {
                while (phase < 1) {
                    yield next;
                }
                yield next;
            }
            const FRAMES = simulate(stream(), SIDE, target, options);
            const BEST = FRAMES.reduce((a, b) => (a.error <= b.error ? a : b));
            const HIT = FRAMES.find((f) => f.hit);
            return {
                frames: FRAMES,
                ranked: RANKED,
                side: SIDE,
                clip,
                start: START,
                queries,
                error: BEST.error,
                hit: !!HIT,
                valid: FRAMES.some((f) => f.hit && Math.abs(f.phase - clip.contact) <= 0.07),
                first: HIT?.phase,
            };
        }
        return attempt;
    }
}
const CONDITION = Taekwondo.condition;
const ENGINE = Taekwondo.engine;
export { CONDITION as condition, ENGINE as engine };
