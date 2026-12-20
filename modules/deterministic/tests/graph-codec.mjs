import assert from 'node:assert/strict';
import {
    encodeStateGraph,
    decodeStateGraph,
    stringifyStateGraph,
    parseStateGraph,
    runReplicaEquivalence,
    runRestoreEquivalence,
} from '../../../dist/deterministic.js';

// 공유 참조와 순환이 복원 후에도 동일성을 유지합니다.
const ROCK = { hp: 3, tags: new Set(['a']) };
const WORLD = { chunks: [[ROCK]], active: [ROCK], target: ROCK, byId: new Map([[1, ROCK]]) };
WORLD.self = WORLD;
const RESTORED = parseStateGraph(stringifyStateGraph(WORLD));
assert.equal(RESTORED.chunks[0][0], RESTORED.active[0]);
assert.equal(RESTORED.target, RESTORED.active[0]);
assert.equal(RESTORED.byId.get(1), RESTORED.active[0]);
assert.equal(RESTORED.self, RESTORED);
assert.ok(RESTORED.active[0].tags instanceof Set);

// undefined·NaN·Infinity 보존과 정규 인코딩(키 순서 무관).
const SPECIAL = parseStateGraph(
    stringifyStateGraph({ a: undefined, b: NaN, c: Infinity, d: -Infinity }),
);
assert.equal(SPECIAL.a, undefined);
assert.ok(Number.isNaN(SPECIAL.b));
assert.equal(SPECIAL.c, Infinity);
assert.equal(stringifyStateGraph({ x: 1, y: 2 }), stringifyStateGraph({ y: 2, x: 1 }));
assert.deepEqual(decodeStateGraph(encodeStateGraph({ n: [1, 'a', null, true] })), {
    n: [1, 'a', null, true],
});
assert.throws(() => encodeStateGraph({ f: () => {} }), TypeError);

// 복제본 동등성 하네스: 같은 이벤트면 통과, 갈라지면 첫 차이 경로 보고.
const MAKE = () => ({ tick: 0, members: [], sum: 0 });
const STEP = (replica, tick, events) => {
    replica.tick = tick;
    for (const EVENT of events) {
        if (EVENT.join) {
            replica.members.push(EVENT.join);
        }
        replica.sum += EVENT.add ?? 0;
    }
};
const SNAPSHOT = (replica) => ({
    tick: replica.tick,
    members: [...replica.members],
    sum: replica.sum,
});
const EVENTS = [[{ join: 'a' }], [{ add: 2 }], [{ join: 'b' }, { add: 3 }]];
assert.deepEqual(
    runReplicaEquivalence({ create: MAKE, step: STEP, snapshot: SNAPSHOT, events: EVENTS }),
    {
        ok: true,
        ticks: 3,
    },
);
let calls = 0;
const DIVERGENT = runReplicaEquivalence({
    create: () => ({ value: calls++ }),
    step: () => {},
    snapshot: (replica) => ({ value: replica.value }),
    events: [[]],
});
assert.equal(DIVERGENT.ok, false);
assert.equal(DIVERGENT.diff.path, 'value');

// 복원 동등성: 체크포인트 복원 후 같은 궤적을 이어갑니다.
const RESTORE_RESULT = runRestoreEquivalence({
    create: MAKE,
    step: STEP,
    snapshot: SNAPSHOT,
    restore: (data) => ({ tick: data.tick, members: [...data.members], sum: data.sum }),
    warmup: EVENTS.slice(0, 2),
    events: EVENTS.slice(2),
});
assert.equal(RESTORE_RESULT.ok, true);
console.log('graph-codec ok');
