import { clampAlpha, clampRgba } from './alpha-contract.js';
// Frozen defaults: validation only reads them.

class QuadData {
    /** Shared validation for the two native atlas-quad submission layouts. */
    static validateQuads({
        layer,
        uvRects,
        localRects,
        matrix = IDENTITY,
        color = WHITE,
        alpha = 1,
        filter = 'linear',
        depthWriteAlphaThreshold = 0,
        parts = null,
        pose = null,
    } = {}) {
        const COUNT = uvRects?.length / 4;
        if (
            !Number.isSafeInteger(layer) ||
            layer < 0 ||
            !Number.isInteger(COUNT) ||
            COUNT < 1 ||
            localRects?.length !== COUNT * 4 ||
            matrix.length !== 6 ||
            (filter !== 'linear' && filter !== 'nearest')
        ) {
            throw new TypeError('drawQuads requires a layer and matching uvRects and localRects');
        }
        QuadData.allFinite(uvRects);
        QuadData.allFinite(localRects);
        QuadData.allFinite(matrix);
        if (
            !Number.isFinite(depthWriteAlphaThreshold) ||
            depthWriteAlphaThreshold < 0 ||
            depthWriteAlphaThreshold > 1
        ) {
            throw new RangeError('depthWriteAlphaThreshold must be in [0,1]');
        }
        if (parts !== null && pose === null) {
            throw new TypeError('parts require a pose');
        }
        // Finite alpha overshoot clamps (counted, dev-warned); callers must use
        // the returned values, the caller's arrays are never mutated.
        return {
            alpha: clampAlpha(alpha, 'drawQuads alpha'),
            color: clampRgba(color, 'drawQuads color'),
        };
    }

    static allFinite(list) {
        for (let i = 0; i < list.length; i++) {
            if (!Number.isFinite(list[i])) {
                throw new TypeError('drawQuads value must be finite');
            }
        }
    }
}
const VALIDATE_QUADS = QuadData.validateQuads;
export { VALIDATE_QUADS as validateQuads };
const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]),
    WHITE = Object.freeze([1, 1, 1, 1]);
