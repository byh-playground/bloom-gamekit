import assert from 'node:assert/strict';
import { RegionRtcHandoffTail } from '../rtc-handoff-tail.js';
const VOTERS = ['host', 'warm', 'guest1', 'guest2', 'guest3'];
const SCOPE = { roomId: 'raid', epoch: 5, nonce: 'room-owned:1' };
const FINAL = { fromTick: 20, toTick: 21, bytes: Uint8Array.of(24, 42) };
const MAKE = () =>
    new RegionRtcHandoffTail({
        group: { id: SCOPE.roomId, epoch: SCOPE.epoch, hostId: 'host' },
        voters: VOTERS,
        anchorTick: 20,
        throughTick: 24,
        nonce: SCOPE.nonce,
    });

for (const WAS_VISIBLE of [true, false]) {
    const HANDOFF = MAKE();
    const LOWER = { ...SCOPE, observedNextTick: 20, ranges: [] };
    assert(HANDOFF.report('guest2', LOWER));
    assert(HANDOFF.report('guest3', LOWER));
    assert.equal(HANDOFF.report('guest3', LOWER), false);
    assert.equal(HANDOFF.report('unknown', LOWER), false);
    assert.deepEqual(HANDOFF.resolve(), { status: 'waiting' });
    assert(HANDOFF.report('guest1', { ...SCOPE, observedNextTick: WAS_VISIBLE ? 21 : 20, ranges: [FINAL] }));
    const RESULT = HANDOFF.resolve();
    assert.equal(RESULT.status, 'ready');
    assert.equal(RESULT.nextTick, 21);
    assert.equal(RESULT.observedNextTick, WAS_VISIBLE ? 21 : 20);
    assert.deepEqual(RESULT.ranges, [FINAL]);
    RESULT.ranges[0].bytes[0] = 0;
    assert.deepEqual(HANDOFF.resolve().ranges, [FINAL]);
}

const MISSING = MAKE();
for (const ID of VOTERS.slice(2)) {
    assert(MISSING.report(ID, { ...SCOPE, observedNextTick: 21, ranges: [] }));
}
assert.equal(MISSING.resolve().status, 'gap');

const FORK = MAKE();
assert(FORK.report('guest1', { ...SCOPE, observedNextTick: 21, ranges: [FINAL] }));
assert(FORK.report('guest2', { ...SCOPE, observedNextTick: 20, ranges: [{ ...FINAL, bytes: Uint8Array.of(1) }] }));
assert(FORK.report('guest3', { ...SCOPE, observedNextTick: 20, ranges: [] }));
assert.equal(FORK.resolve().status, 'conflict');
console.log(
    'Delayed sole holder: old prefix cannot advance without it, certified/held-only are distinguished, unknown or contradictory tails fenced',
);
