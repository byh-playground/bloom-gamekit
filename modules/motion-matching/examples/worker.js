import { train, evaluate, attempt, validateModel } from './taekwondo.js';
let model, stats, baseline;
self.onmessage = ({ data }) => {
    try {
        if (data.width || Object.hasOwn(data, 'model')) {
            const NEXT = Object.hasOwn(data, 'model') ? data.model : train(data.width);
            validateModel(NEXT);
            const METRICS = evaluate(NEXT);
            baseline ??= evaluate(train(12));
            model = NEXT;
            stats = METRICS;
        }
        if (data.save) {
            self.postMessage({ model });
            return;
        }
        const RESULT = attempt(model, data.target, data.load, data.forced);
        self.postMessage({ stats, baseline, width: model.training.width, ...RESULT });
    } catch (error) {
        self.postMessage({ failure: error.message });
    }
};
