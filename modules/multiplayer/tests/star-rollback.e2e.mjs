import assert from 'node:assert/strict';
import { createCowComponent } from '../../../dist/deterministic.js';
import { MultiplayerController } from '../../../dist/multiplayer.js';

const GROUP = { id: 'star-rollback', epoch: 1, hostId: 'relay', hostKind: 'server', players: ['a', 'b'] };
function controller(rollback) {
    return new MultiplayerController({
        protocol: 'star-rollback-verification',
        topology: 'star-command',
        tickRate: 20,
        inputLimits: { reservationWindowTicks: 4 },
        rollback,
        now: () => 0,
    });
}

// An in-process transport can deliver the reservation receipt synchronously
// inside submitLocal's send, before the command is registered as pending.
// The receipt must queue and cancel the prediction, not throw into the input path.
{
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0 });
    const HOST = ONLINE.createHost({ group: GROUP });
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            save: () => Uint8Array.of(value),
            load: (bytes) => (value = bytes[0]),
            step({ commands }) {
                value = value * 10 + commands.reduce((sum, command) => sum + command.payload[0], 0);
            },
        },
    });
    assert.equal(
        WORLD.submitLocal(0, Uint8Array.of(7), (sequence, _payload, tick) => {
            assert.equal(WORLD.rejectReservation({ sequence, tick, status: 'late' }), true);
            return true;
        }),
        true,
    );
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    assert.equal(value, 0); // The synchronously rejected command was never predicted.
    assert.equal(
        WORLD.submitLocal(1, Uint8Array.of(3), () => true),
        true,
    );
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.equal(value, 3); // Later accepted input still predicts normally.
    WORLD.replica.receive('relay', HOST.seal(1));
    HOST.submit('a', 1, Uint8Array.of(3));
    WORLD.replica.receive('relay', HOST.seal(2));
    ONLINE.advanceFrame({ now: 51, replica: WORLD });
    assert.equal(WORLD.confirmedBoundary, 2);
    assert.equal(value, 3);
    console.log('Star rollback receipts: synchronous in-send rejection queues and cancels prediction PASS');
}

// A world whose snapshot is a large object graph predicts from graphs instead
// of encoding bytes every tick. Rollback restores the exact graph, and the
// confirmed export encodes the retained confirmed graph, never the head.
{
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0, maxHistoryBytes: 1024 });
    const HOST = ONLINE.createHost({ group: GROUP });
    const STATE = { hp: 100, dashes: 0 };
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ ...STATE }),
            loadGraph(graph) {
                STATE.hp = graph.hp;
                STATE.dashes = graph.dashes;
            },
            estimateGraphBytes: () => 16,
            exportConfirmed: (graph) => Uint8Array.of(graph.hp, graph.dashes),
            step({ tick, commands }) {
                const DODGE = commands.some((command) => command.payload[0] === 1);
                if (DODGE) {
                    STATE.dashes++;
                }
                if (tick === 0 && !DODGE) {
                    STATE.hp -= 30;
                }
            },
        },
    });
    assert.equal(
        WORLD.submitLocal(0, Uint8Array.of(1), () => true),
        true,
    );
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    assert.deepEqual(STATE, { hp: 100, dashes: 1 });
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(100, 0) });
    WORLD.replica.receive('relay', HOST.seal(1)); // The dodge never confirmed.
    ONLINE.advanceFrame({ now: 1, replica: WORLD });
    assert.deepEqual(STATE, { hp: 70, dashes: 0 });
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 1, bytes: Uint8Array.of(70, 0) });

    // Without exportConfirmed there are no donor bytes to hand out.
    const NO_EXPORT = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: { saveGraph: () => ({}), loadGraph() {}, step() {} },
    });
    assert.throws(() => NO_EXPORT.saveConfirmed(), /exportConfirmed/);
    // Byte and graph snapshot forms cannot be mixed in one adapter.
    assert.throws(
        () =>
            ONLINE.createRollbackReplica({
                group: GROUP,
                localPlayerId: 'a',
                adapter: {
                    save: () => new Uint8Array(),
                    load() {},
                    saveGraph: () => ({}),
                    loadGraph() {},
                    step() {},
                },
            }),
        TypeError,
    );
    console.log('Star rollback graphs: exact restore, confirmed-only export, form validation PASS');
}

// 회복을 예측한 뒤 두 틱 동안 독 피해를 받는다. 서버가 회복 없이 첫 틱을
// 확정하면 합류자는 보정된 첫 틱을, 기존 플레이어는 재예측한 두 번째 틱을 본다.
{
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0 });
    const HOST = ONLINE.createHost({ group: GROUP });
    const HP = createCowComponent({ capacity: 4, blockSize: 2, ArrayType: Uint8Array });
    for (let id = 0; id < 4; id++) {
        HP.set(id, 0, 60);
    }
    let potions = 1;
    let exportsRequested = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ hp: HP.snapshot(), potions }),
            loadGraph(graph) {
                HP.restore(graph.hp);
                potions = graph.potions;
            },
            estimateGraphBytes: () => HP.byteLength + 128,
            step({ commands }) {
                if (potions > 0 && commands.some((cmd) => cmd.payload[0] === 1)) {
                    HP.set(0, 0, Math.min(100, HP.get(0) + 30));
                    potions--;
                }
                HP.set(0, 0, Math.max(0, HP.get(0) - 5));
            },
            exportConfirmed(graph) {
                exportsRequested++;
                const BYTES = new Uint8Array(5);
                BYTES.set(HP.copyValues(graph.hp));
                BYTES[4] = graph.potions;
                return BYTES;
            },
        },
    });
    assert.equal(
        WORLD.submitLocal(0, Uint8Array.of(1), () => true),
        true,
    );
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.deepEqual([HP.get(0), potions], [80, 0]);
    assert.equal(HP.copiedBlocks, 2); // 첫 틱의 회복과 독 피해가 한 번의 블록 복사를 공유한다.
    assert.equal(exportsRequested, 0);
    WORLD.replica.receive('relay', HOST.seal(1));
    ONLINE.advanceFrame({ now: 51, replica: WORLD });
    assert.deepEqual([HP.get(0), potions], [50, 1]);
    assert.equal(HP.copiedBytes, 8); // 최초 예측 두 틱 + 보정 두 틱에서 각각 2바이트. 2·3번은 계속 공유한다.
    assert.equal(exportsRequested, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 1, bytes: Uint8Array.of(55, 60, 60, 60, 1) });
    assert.equal(exportsRequested, 1);
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual([HP.get(0), potions], [55, 1]);
    console.log('Star rollback COW: corrected potion, replayed poison and confirmed-only join PASS');
}

// 합류자는 오래된 확정본과 서버 이력을, 기존 참가자는 짧은 로컬 이력을 쓴다.
// 같은 전투를 매 예측 저장 모드와 병행해 확정·예측·재접속 결과를 비교한다.
{
    const POLICY = { windowTicks: 4, reservationLeadTicks: 0, primeHeadroomTicks: 3 };
    function player(extra) {
        const ONLINE = controller({ ...POLICY, ...extra });
        const SAVES = [];
        const CONFIRMED = [];
        const CORRECTIONS = [];
        const MEMBERS = new Map([
            [1, 7],
            [8, 5],
        ]);
        let state = { tick: 0, score: 0 };
        const WORLD = ONLINE.createRollbackReplica({
            group: GROUP,
            localPlayerId: 'a',
            adapter: {
                saveGraph() {
                    SAVES.push(state.tick);
                    if (extra.confirmedReplayTicks) {
                        assert.equal(state.tick, WORLD.confirmedBoundary);
                    }
                    return { ...state };
                },
                loadGraph(graph) {
                    state = { ...graph };
                },
                estimateGraphBytes: () => 100,
                exportConfirmed: (graph) => Uint8Array.of(graph.tick, graph.score),
                step({ tick, commands }) {
                    assert.equal(state.tick++, tick);
                    state.score += MEMBERS.get(tick) ?? 0;
                    for (const COMMAND of commands) {
                        state.score += COMMAND.payload[0];
                    }
                },
            },
            onEvent(event) {
                if (event.type === 'reconciled') {
                    CORRECTIONS.push(event.maintenance === true);
                }
            },
            onConfirmed({ tick }) {
                CONFIRMED.push(tick);
                for (const AT of MEMBERS.keys()) {
                    if (AT < WORLD.rollbackBaseTick) {
                        MEMBERS.delete(AT);
                    }
                }
            },
        });
        return {
            online: ONLINE,
            world: WORLD,
            saves: SAVES,
            confirmed: CONFIRMED,
            corrections: CORRECTIONS,
            read: () => ({ ...state }),
        };
    }
    const FULL = player({});
    const SPARSE = player({ confirmedReplayTicks: 4, joinSnapshotTicks: 8, maxGraphHistoryBytes: 200 });
    const HOST = FULL.online.createHost({ group: GROUP });
    const WORLD = SPARSE.world;
    const JOURNAL = new Map([[0, FULL.world.saveConfirmed()]]);
    // 첫 예측 전 요청도 처리하고, 응답을 수정해도 보관한 그래프가 바뀌지 않는다.
    WORLD.saveJoinSnapshot().bytes.fill(255);
    assert.deepEqual(WORLD.saveJoinSnapshot(), JOURNAL.get(0));
    for (const CLIENT of [FULL, SPARSE]) {
        CLIENT.online.advanceFrame({ now: 0, replica: CLIENT.world });
    }
    assert.deepEqual(SPARSE.saves, [0]);
    for (let tick = 0; tick < 24; tick++) {
        if (tick === 3 || tick === 8 || tick === 16) {
            assert.equal(HOST.reserve('b', tick, Uint8Array.of(11), tick), 'accepted');
        }
        const BATCH = HOST.seal(tick + 1);
        for (const CLIENT of [FULL, SPARSE]) {
            CLIENT.world.replica.receive('relay', BATCH);
            CLIENT.online.advanceFrame({ now: (tick + 1) * 50, replica: CLIENT.world });
        }
        JOURNAL.set(tick + 1, FULL.world.saveConfirmed());
        assert.deepEqual(SPARSE.read(), FULL.read());
        assert.ok(WORLD.confirmedBoundary - WORLD.rollbackBaseTick < 4);
        const BEFORE = SPARSE.saves.length;
        const JOIN_TICK = WORLD.joinSnapshotTick;
        assert.ok(tick + 1 - JOIN_TICK < 12);
        assert.deepEqual(WORLD.saveJoinSnapshot(), JOURNAL.get(JOIN_TICK));
        assert.equal(SPARSE.saves.length, BEFORE);
        if (tick === 5) {
            assert.equal(JOIN_TICK, 0);
            assert.deepEqual(SPARSE.corrections, [false]);
            assert.deepEqual(WORLD.saveConfirmed(), JOURNAL.get(6));
            assert.deepEqual(SPARSE.corrections, [false, true]);
            assert.deepEqual(SPARSE.read(), FULL.read());
        }
        if (tick === 10) {
            assert.ok(JOIN_TICK >= 8);
            assert.equal(WORLD.resetPrediction(), true);
            assert.equal(FULL.world.resetPrediction(), true);
            assert.deepEqual(SPARSE.read(), FULL.read());
        }
    }
    assert.deepEqual(SPARSE.confirmed, FULL.confirmed);
    assert.ok(SPARSE.corrections.filter(Boolean).length > 1);
    assert.ok(SPARSE.saves.length < 12);
    // 합류본과 로컬 복원본이 갈라지면 두 그래프를 모두 예산에 포함한다.
    const LIMITED = player({ confirmedReplayTicks: 1, joinSnapshotTicks: 8, maxGraphHistoryBytes: 150 });
    LIMITED.online.advanceFrame({ now: 0, replica: LIMITED.world });
    LIMITED.world.replica.receive('relay', LIMITED.online.createHost({ group: GROUP }).seal(1));
    assert.throws(() => LIMITED.online.advanceFrame({ now: 50, replica: LIMITED.world }), {
        code: 'history-capacity',
        requiredBytes: 200,
    });
    assert.throws(() => controller({ joinSnapshotTicks: 8 }), /confirmedReplayTicks/);
    assert.throws(() => controller({ confirmedReplayTicks: 0 }), RangeError);
    console.log('Star confirmed graphs: join journal, exact export, membership replay and budget PASS');
}

// 이력 정리 도중 수락된 명령이 도착하면 실제 보정으로 취급한다.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        primeHeadroomTicks: 3,
        confirmedReplayTicks: 1,
    });
    const HOST = ONLINE.createHost({ group: GROUP });
    const CORRECTIONS = [];
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        pollAcceptedCommands(accept) {
            accept({ tick: 1, playerId: 'b', payload: Uint8Array.of(5), sequence: 0 });
        },
        onEvent(event) {
            if (event.type === 'reconciled') {
                CORRECTIONS.push(event.maintenance === true);
            }
        },
        adapter: {
            saveGraph: () => ({ value }),
            loadGraph: (graph) => (value = graph.value),
            step({ commands }) {
                for (const COMMAND of commands) {
                    value += COMMAND.payload[0];
                }
            },
        },
    });
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    WORLD.replica.receive('relay', HOST.seal(1));
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.deepEqual(CORRECTIONS, [false]);
    assert.equal(value, 5);
}

// Estimated graph bytes enforce maxHistoryBytes with the same explicit
// history-capacity failure as byte snapshots, instead of growing silently.
{
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0, maxHistoryBytes: 150 });
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ value }),
            loadGraph: (graph) => (value = graph.value),
            estimateGraphBytes: () => 100,
            step() {
                value++;
            },
        },
    });
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    assert.throws(() => ONLINE.advanceFrame({ now: 50, replica: WORLD }), {
        code: 'history-capacity',
        requiredBytes: 200,
        maxHistoryBytes: 150,
        snapshotBytes: 100,
    });
    assert.equal(WORLD.failed, true);
    assert.throws(() => WORLD.rejectReservation({ sequence: 0, tick: 0, status: 'late' }), /failed/);
    console.log('Star rollback graphs: estimate budget fails explicitly, failed receipts still throw PASS');
}

// Graph estimates get their own budget: maxGraphHistoryBytes may exceed the
// 64 MiB byte cap (the SDK only accounts estimates, it allocates no graph
// bytes), and exceeding it still fails explicitly. Estimates alone drive
// this; nothing here allocates the declared sizes.
{
    const MIB = 1024 * 1024;
    const ONLINE = controller({ windowTicks: 12, reservationLeadTicks: 0, maxGraphHistoryBytes: 192 * MIB });
    assert.equal(ONLINE.settings.rollback.maxHistoryBytes, 64 * MIB);
    assert.equal(ONLINE.settings.rollback.maxGraphHistoryBytes, 192 * MIB);
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ value }),
            loadGraph: (graph) => (value = graph.value),
            estimateGraphBytes: () => 50 * MIB,
            step() {
                value++;
            },
        },
    });
    // Three retained graphs estimate 150 MiB: past the 64 MiB byte cap, within
    // the graph budget, so prediction proceeds.
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(value, 3);
    assert.throws(() => ONLINE.advanceFrame({ now: 150, replica: WORLD }), {
        code: 'history-capacity',
        requiredBytes: 200 * MIB,
        maxHistoryBytes: 192 * MIB,
        maxGraphHistoryBytes: 192 * MIB,
        snapshotBytes: 50 * MIB,
    });
    assert.equal(WORLD.failed, true);
    console.log('Star rollback graphs: maxGraphHistoryBytes past 64 MiB allowed, overflow fails explicitly PASS');
}

// The byte budget keeps its 64 MiB cap, the graph budget caps at 512 MiB, and
// setting the graph option on a byte adapter is an explicit misconfiguration.
{
    const MIB = 1024 * 1024;
    assert.throws(() => controller({ windowTicks: 3, maxHistoryBytes: 64 * MIB + 1 }), RangeError);
    assert.throws(() => controller({ windowTicks: 3, maxGraphHistoryBytes: 512 * MIB + 1 }), RangeError);
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0, maxGraphHistoryBytes: 512 * MIB });
    assert.throws(
        () =>
            ONLINE.createRollbackReplica({
                group: GROUP,
                localPlayerId: 'a',
                adapter: { save: () => new Uint8Array(), load() {}, step() {} },
            }),
        /maxGraphHistoryBytes requires a graph snapshot adapter/,
    );
    // Unset, the graph budget follows maxHistoryBytes (no settings entry).
    assert.equal('maxGraphHistoryBytes' in controller({ windowTicks: 3 }).settings.rollback, false);
    console.log('Star rollback budgets: byte cap kept, graph cap 512 MiB, byte-adapter misconfiguration rejected PASS');
}
