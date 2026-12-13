import assert from 'node:assert/strict';
import { createDesyncVote, createCheckpointCatchUp } from '../../../dist/region-sync.js';

// 다수결: 과반 보고로 확정되고 소수가 지목됩니다.
const VOTE = createDesyncVote();
assert.equal(VOTE.report('a', 150, 'h1', 4), null);
assert.equal(VOTE.report('b', 150, 'h1', 4), null);
assert.equal(VOTE.report('c', 150, 'h2', 4), null);
const VERDICT = VOTE.report('d', 150, 'h1', 4);
assert.equal(VERDICT.hash, 'h1');
assert.deepEqual(VERDICT.minority, ['c']);

// 동률이면 늦게 보고한 쪽이 소수입니다.
const TIE = createDesyncVote();
assert.equal(TIE.report('a', 10, 'h1', 2), null);
const TIE_VERDICT = TIE.report('b', 10, 'h2', 2);
assert.equal(TIE_VERDICT.hash, 'h1');
assert.deepEqual(TIE_VERDICT.minority, ['b']);

// 체크포인트 조율: 오래된 체크포인트는 버리고 다음 도너로 넘어갑니다.
const REQUESTS = [];
let ready = null;
const CATCH_UP = createCheckpointCatchUp({
    leadTicks: 3,
    schedule: () => 0,
    cancel: () => {},
    onRequestSnapshot: (donorId, joinerId) => REQUESTS.push([donorId, joinerId]),
    onReady: (joinerId, result) => {
        ready = [joinerId, result];
    },
});
assert.equal(CATCH_UP.request('joiner', ['donor-a', 'donor-b']), true);
assert.deepEqual(REQUESTS, [['donor-a', 'joiner']]);
assert.equal(
    CATCH_UP.acceptSnapshot('joiner', 'donor-a', {
        tick: 10,
        headTick: 100,
        journalOldestTick: 50,
        snapshot: 'stale',
    }),
    true,
);
assert.deepEqual(REQUESTS[1], ['donor-b', 'joiner']);
assert.equal(
    CATCH_UP.acceptSnapshot('joiner', 'donor-b', {
        tick: 90,
        headTick: 100,
        journalOldestTick: 50,
        snapshot: 'fresh',
    }),
    true,
);
assert.equal(ready[0], 'joiner');
assert.equal(ready[1].activateAtTick, 103);
assert.equal(ready[1].snapshot, 'fresh');
console.log('desync-catchup ok');
