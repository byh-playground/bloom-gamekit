import { cases, trial } from './scenarios.js';
import { READY, HEIGHT } from './rig.js';
import { engine } from './taekwondo.js';
import DEFAULT_MODEL from './strike.json' with { type: 'json' };
class MotionMatchingWorkerSession {
    start() {
        let model = DEFAULT_MODEL;
        let run = engine(model);
        self.onmessage = async ({ data }) => {
            try {
                await READY;
                if (data.bench) {
                    const ITEMS = cases(918627, 100);
                    for (const MODE of ['pad', 'move', 'ball', 'aim', 'open', 'control', 'loop']) {
                        const TIMES = [],
                            ACTIONS = new Set();
                        let hits = 0,
                            forward = 0,
                            err = 0,
                            rms = 0,
                            changes = 0;
                        for (const [I, ITEM] of ITEMS.entries()) {
                            const START = performance.now();
                            const A = trial(run, MODE, ITEM);
                            TIMES.push(performance.now() - START);
                            hits += Number(A.hit);
                            forward += Number(A.frames.at(-1).ballSpeed > 1);
                            changes += Number(A.start !== A.clip.id);
                            err += A.error;
                            ACTIONS.add(A.clip.id + A.side);
                            for (const F of A.frames.slice(ITEM.tick, ITEM.tick + 24)) {
                                rms += F.errorZ ** 2;
                            }
                            if (I % 10 === 9) {
                                self.postMessage({ bench: MODE, progress: I + 1 });
                            }
                        }
                        self.postMessage({
                            bench: MODE,
                            hits,
                            forward,
                            changes,
                            cm: (100 * err) / ITEMS.length,
                            rms: 100 * Math.sqrt(rms / (24 * ITEMS.length)),
                            actions: ACTIONS.size,
                            p95: TIMES.sort((a, b) => a - b)[94],
                        });
                    }
                    self.postMessage({ bench: 'end' });
                    return;
                }
                if (data.save) {
                    self.postMessage({ model });
                    return;
                }
                const NEXT = data.model ?? model;
                if (
                    !NEXT.impact ||
                    ['policy', 'decoder', 'projector', 'stepper', 'impact'].some((k) => NEXT[k].hidden.length > 256)
                ) {
                    throw new Error('모델 규격 오류');
                }
                const ATTEMPT = NEXT === model ? run : engine(NEXT);
                const START = performance.now();
                const RESULT = ATTEMPT(data.target, data.load, data.forced, data.options);
                const COST = performance.now() - START;
                const COMPARE = data.options.ball
                    ? { ...data.options, power: 0 }
                    : { ...data.options, control: false, feedback: false };
                const BASE = ATTEMPT(data.target, data.load, data.forced, COMPARE);
                function measure(a) {
                    if (data.options.ball) {
                        return a.frames.at(-1).ballSpeed;
                    }
                    const RANGE = a.frames.slice(12, 36);
                    return 100 * Math.sqrt(RANGE.reduce((s, f) => s + f.errorZ ** 2, 0) / RANGE.length);
                }
                model = NEXT;
                run = ATTEMPT;
                self.postMessage({
                    target: data.target,
                    height: HEIGHT,
                    width: model.stepper.hidden.length,
                    loaded: !!data.model,
                    options: data.options,
                    cost: COST,
                    baseline: measure(BASE),
                    value: measure(RESULT),
                    ...RESULT,
                });
            } catch (error) {
                self.postMessage({ failure: error.message });
            }
        };

        return;
    }
}

new MotionMatchingWorkerSession().start();
