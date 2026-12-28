// 복제본 동등성 하네스입니다.
//
// synctest(runSyncTest)는 고정 로스터·매 틱 전원 인풋 전제라 동적 멤버십
// 게임(소울모리 30명 채널, 핀모리 리전 병합/분리)과 맞지 않습니다.
// 이 하네스는 어댑터만 주면 두 복제본에 같은 명령·멤버십 이벤트를
// 적용하고 매 틱 스냅샷을 비교해, 처음 갈라지는 틱과 차이 경로를
// 돌려줍니다. deepEqual 스모크를 대체하는 용도입니다.

class ReplicaHarness {
    static firstDiff(a, b, path) {
        if (Object.is(a, b)) {
            return null;
        }
        if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
            return { path, a, b };
        }
        if (Array.isArray(a) !== Array.isArray(b)) {
            return { path, a, b };
        }
        const KEYS = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const KEY of [...KEYS].sort()) {
            const DIFF = ReplicaHarness.firstDiff(a[KEY], b[KEY], path ? path + '.' + KEY : KEY);
            if (DIFF) {
                return DIFF;
            }
        }
        return null;
    }

    // create(): 복제본 생성. step(replica, tick, events): 한 틱 적용.
    // snapshot(replica): 비교 가능한 plain data. events: 틱별 이벤트 배열
    // (명령·멤버십을 게임이 원하는 형태로). compareEvery로 비교 주기 조절.
    static runReplicaEquivalence({ create, step, snapshot, events, compareEvery = 1 }) {
        if (typeof create !== 'function' || typeof step !== 'function' || typeof snapshot !== 'function') {
            throw new TypeError('create, step, and snapshot callbacks are required');
        }
        if (!Array.isArray(events)) {
            throw new TypeError('events must be an array of per-tick event lists');
        }
        const A = create();
        const B = create();
        for (let tick = 0; tick < events.length; tick++) {
            step(A, tick, events[tick]);
            step(B, tick, events[tick]);
            if (tick % compareEvery !== 0 && tick !== events.length - 1) {
                continue;
            }
            const DIFF = ReplicaHarness.firstDiff(snapshot(A), snapshot(B), '');
            if (DIFF) {
                return { ok: false, tick, diff: DIFF };
            }
        }
        return { ok: true, ticks: events.length };
    }

    // 체크포인트 복원 동등성: 복원한 복제본이 원본과 같은 궤적을 이어가는지
    // 검사합니다. restore(snapshotData): 복제본. events는 복원 시점 이후분.
    static runRestoreEquivalence({ create, step, snapshot, restore, warmup, events }) {
        const ORIGINAL = create();
        for (let tick = 0; tick < warmup.length; tick++) {
            step(ORIGINAL, tick, warmup[tick]);
        }
        const RESTORED = restore(snapshot(ORIGINAL));
        for (let i = 0; i < events.length; i++) {
            const TICK = warmup.length + i;
            step(ORIGINAL, TICK, events[i]);
            step(RESTORED, TICK, events[i]);
            const DIFF = ReplicaHarness.firstDiff(snapshot(ORIGINAL), snapshot(RESTORED), '');
            if (DIFF) {
                return { ok: false, tick: TICK, diff: DIFF };
            }
        }
        return { ok: true, ticks: warmup.length + events.length };
    }
}
const RUN_REPLICA_EQUIVALENCE = ReplicaHarness.runReplicaEquivalence;
const RUN_RESTORE_EQUIVALENCE = ReplicaHarness.runRestoreEquivalence;
export { RUN_REPLICA_EQUIVALENCE as runReplicaEquivalence, RUN_RESTORE_EQUIVALENCE as runRestoreEquivalence };
