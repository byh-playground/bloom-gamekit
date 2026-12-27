import { READY, HEIGHT } from './rig.js';
import { engine } from './taekwondo.js';
import DEFAULT_MODEL from './strike.json' with { type: 'json' };
let model = DEFAULT_MODEL,
    run = engine(model);
self.onmessage = async ({ data }) => {
    try {
        await READY;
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
