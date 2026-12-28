import { createVectorActor } from '../index.js';
import { styleSamples } from './styles.compiled.js';

class StyleSamples {
    /** Creates an actor of one of the SVG-authored yarn/sketch comparison assets. */
    static createStyleSample(id, context, options) {
        const SAMPLE = styleSamples[id];
        if (!SAMPLE) {
            throw new TypeError('Unknown vector style sample: ' + id);
        }
        return createVectorActor(context, SAMPLE.asset, options);
    }
}
const CREATE_STYLE_SAMPLE = StyleSamples.createStyleSample;
export { CREATE_STYLE_SAMPLE as createStyleSample };
export { styleSamples };
