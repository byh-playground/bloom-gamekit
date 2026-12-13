import assert from 'node:assert/strict';
import { quantizeAxis, dequantizeAxis, createAxisInputCodec } from '../../../dist/input.js';

// 소울모리·곡갱이.io와 같은 3바이트 형태입니다.
const CODEC = createAxisInputCodec({ axes: 2, buttons: ['dash'] });
assert.equal(CODEC.size, 3);
assert.deepEqual([...CODEC.encodeHeld([0, 0])], [128, 128, 0]);
assert.deepEqual([...CODEC.encodeHeld([1, -1])], [255, 1, 0]);
assert.deepEqual([...CODEC.encodeEdge('dash')], [128, 128, 1]);
assert.deepEqual(CODEC.decode(CODEC.encodeHeld([0.5, -0.5])), {
    axes: [dequantizeAxis(quantizeAxis(0.5)), dequantizeAxis(quantizeAxis(-0.5))],
});
assert.deepEqual(CODEC.decode(CODEC.encodeEdge('dash')), { edge: 'dash' });
assert.equal(CODEC.decode(Uint8Array.of(0, 128, 0)), null);
assert.equal(CODEC.decode(Uint8Array.of(128, 128, 2)), null);
assert.equal(CODEC.decode(Uint8Array.of(128, 128)), null);
console.log('axis-codec ok');
