import assert from 'node:assert/strict';
import { Availability } from '../availability.js';

// Same certificate on every peer, but a returning peer initializes its local
// anchor from the room coordinator rather than the retained branch anchor.
const ROSTER = ['A', 'B', 'C', 'D'];
const VOTE = (anchorId, coordinatorId, tick, eligible, hash = 1) => ({
    anchorId,
    coordinatorId,
    tick,
    hash,
    eligible,
    pumping: true,
    recovering: !eligible,
    retainedBoundary: eligible,
    epoch: eligible ? 4 : 1,
});
const ROUND = (entries, reason = 'liveness') => ({ reason, votes: new Map(entries) });
const CHOOSE = (anchorId, certificate) =>
    Availability.prototype.choose.call({ anchorId, session: { players: ROSTER } }, certificate);

const REJOIN = ROUND([
    ['A', VOTE('A', 'B', 50, true, 2)],
    ['B', VOTE('A', 'B', 51, true, 3)],
    ['C', VOTE('B', 'B', 0, false)],
]);
const EXPECTED = CHOOSE('A', REJOIN);
assert.equal(EXPECTED.donor, 'A', 'retained agreed responsive anchor wins');
assert.equal(EXPECTED.basis, 'responsive-coordinator');
assert.deepEqual(CHOOSE('B', REJOIN), EXPECTED, 'fresh returning peer must certify identical decision');
assert.deepEqual(CHOOSE('C', REJOIN), EXPECTED, 'arbitrary local anchor cannot change a certificate');

const CONFLICT = ROUND([
    ['A', VOTE('A', 'A', 50, true)],
    ['B', VOTE('B', 'B', 51, true)],
    ['C', VOTE('C', 'B', 0, false)],
]);
const FALLBACK = CHOOSE('A', CONFLICT);
assert.equal(FALLBACK.donor, 'B', 'conflicting anchors fall back to latest eligible branch');
assert.equal(FALLBACK.basis, 'active-branch');
assert.deepEqual(CHOOSE('B', CONFLICT), FALLBACK);

const MAJORITY = ROUND([
    ['A', VOTE('A', 'A', 50, true)],
    ['B', VOTE('B', 'B', 50, true)],
    ['C', VOTE('C', 'C', 50, true)],
    ['D', VOTE('D', 'D', 99, true)],
]);
const M = CHOOSE('D', MAJORITY);
assert.equal(M.donor, 'A');
assert.equal(M.basis, 'roster-majority');

const RESUMED = ROUND(
    ROSTER.map((id, i) => [id, { ...VOTE(i ? 'B' : 'A', 'B', 50 + i, false), retainedBoundary: true }]),
    'all-resume',
);
assert.equal(CHOOSE('A', RESUMED).donor, 'D', 'all-resume keeps furthest retained progress');
assert.deepEqual(CHOOSE('B', RESUMED), CHOOSE('A', RESUMED));
console.log('availability certificate decision: common anchor, conflicting anchors, majority, all-resume');
