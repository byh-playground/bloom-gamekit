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
    const ONLINE = controller({
        windowTicks: 3,
        reservationLeadTicks: 0,
        maxHistoryBytes: 1024,
        confirmedSnapshotIntervalTicks: 1,
    });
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
    const ONLINE = controller({ windowTicks: 3, reservationLeadTicks: 0, confirmedSnapshotIntervalTicks: 1 });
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
    assert.equal(HP.copiedBlocks, 1); // 두 예측 틱은 하나의 확정본에서 갈라진 같은 분기다.
    assert.equal(exportsRequested, 0);
    WORLD.replica.receive('relay', HOST.seal(1));
    ONLINE.advanceFrame({ now: 51, replica: WORLD });
    assert.deepEqual([HP.get(0), potions], [50, 1]);
    assert.equal(HP.copiedBytes, 6); // 최초 예측, 확정 재계산, 새 확정본에서 재예측할 때만 2바이트씩 복사한다.
    assert.equal(exportsRequested, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 1, bytes: Uint8Array.of(55, 60, 60, 60, 1) });
    assert.equal(exportsRequested, 1);
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual([HP.get(0), potions], [55, 1]);
    console.log('Star rollback COW: corrected potion, replayed poison and confirmed-only join PASS');
}

// 예측하면서 두 틱씩 확정한다. 먼저 표시한 효과, 중간 합류 요청, 뒤늦은
// 보정, 예측 초기화가 새 확정본의 개수나 전투 결과를 바꾸면 안 된다.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        primeHeadroomTicks: 3,
        confirmedSnapshotIntervalTicks: 1,
        maxGraphHistoryBytes: 100, // 그래프 하나만 보관할 수 있다.
    });
    const HOST = ONLINE.createHost({ group: GROUP });
    function player({ tick = 0, score = 0 } = {}) {
        let state = { tick, score };
        const SAVES = [];
        const CONFIRMED = [];
        const CORRECTIONS = [];
        const EFFECTS = [];
        const WORLD = ONLINE.createRollbackReplica({
            group: GROUP,
            tick,
            localPlayerId: 'a',
            adapter: {
                saveGraph() {
                    SAVES.push(state.tick);
                    return { ...state };
                },
                loadGraph(graph) {
                    state = { ...graph };
                },
                estimateGraphBytes: () => 100,
                exportConfirmed: (graph) => Uint8Array.of(graph.tick, graph.score),
                step({ tick, commands, resimulating }) {
                    assert.equal(state.tick, tick);
                    state.tick++;
                    if (!resimulating) {
                        EFFECTS.push(tick);
                    }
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
            onConfirmed(frame) {
                CONFIRMED.push(frame.tick);
            },
        });
        return {
            world: WORLD,
            saves: SAVES,
            confirmed: CONFIRMED,
            corrections: CORRECTIONS,
            effects: EFFECTS,
            advance: (now, recovering = false) => ONLINE.advanceFrame({ now, replica: WORLD, recovering }),
            read: () => ({ ...state }),
        };
    }
    const P = player();
    const WORLD = P.world;
    WORLD.saveConfirmed().bytes.fill(255);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(0, 0) });
    P.advance(0);
    assert.deepEqual(P.saves, [0]);
    assert.equal(WORLD.tick, 4);
    WORLD.replica.receive('relay', HOST.seal(2));
    P.advance(50);
    assert.deepEqual(P.saves, [0, 1, 2]);
    assert.deepEqual(P.corrections, [true]);
    const DONOR = WORLD.saveConfirmed();
    assert.deepEqual(DONOR, { tick: 2, bytes: Uint8Array.of(2, 0) });
    const JOINER = player({ tick: DONOR.tick, score: DONOR.bytes[1] });
    WORLD.invalidateFrom(3);
    P.advance(51);
    assert.deepEqual(P.saves, [0, 1, 2]); // 새 확정 없이 순수 재예측만 실행했다.
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(7), 3), 'accepted');
    const PACKET = HOST.seal(4);
    WORLD.replica.receive('relay', PACKET);
    JOINER.world.replica.receive('relay', PACKET);
    P.advance(100);
    JOINER.advance(100, true);
    assert.deepEqual(P.corrections, [true, false, false]);
    assert.deepEqual(P.confirmed, [0, 1, 2, 3]);
    assert.deepEqual(P.effects, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 4, bytes: Uint8Array.of(4, 7) });
    assert.deepEqual(WORLD.saveConfirmed(), JOINER.world.saveConfirmed());
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(P.read(), JOINER.read());
    assert.deepEqual(WORLD.saveConfirmed(), JOINER.world.saveConfirmed());
    assert.deepEqual(P.saves, [0, 1, 2, 3, 4]);
    assert.deepEqual(JOINER.saves, [2, 3, 4]); // 합류 시점의 첫 기준점과 새로 확정한 두 틱.
    assert.throws(() => controller({ confirmedSnapshotIntervalTicks: 0 }), RangeError);
    for (const LIMIT of [1, 2]) {
        const SMALL = new MultiplayerController({
            protocol: 'small-journal',
            topology: 'star-command',
            tickRate: 30,
            inputLimits: { maxBufferedTicks: LIMIT },
            rollback: {},
        });
        assert.equal(SMALL.settings.rollback.confirmedSnapshotIntervalTicks, LIMIT);
    }
    console.log('Star confirmed ticks: one save per seal, joined recovery, replay and reset PASS');
}

// 기본 옵션 회귀 방지. 같은 입력을 세 어댑터에 보낸다. 저장 횟수만 비교하면
// 예측 상태가 확정본을 덮는 실수를 놓치므로 캡처가 일어난 틱과 내용도 검사한다.
for (const MODE of ['graph', 'bytes', 'reused-bytes']) {
    const ONLINE = controller({ windowTicks: 4, reservationLeadTicks: 0, primeHeadroomTicks: 3 });
    assert.equal(ONLINE.settings.rollback.confirmedSnapshotIntervalTicks, 3);
    const HOST = ONLINE.createHost({ group: GROUP });
    const SAVED = [];
    const MEMBERS = new Map([[1, 5]]);
    let state = { tick: 0, score: 0 };
    let replayed = 0;
    function capture() {
        SAVED.push({ ...state });
        return { ...state };
    }
    function encode(graph) {
        return Uint8Array.of(graph.tick, graph.score);
    }
    const STORAGE =
        MODE === 'graph'
            ? { saveGraph: capture, loadGraph: (graph) => (state = { ...graph }), exportConfirmed: encode }
            : {
                  reuseHistoryBuffers: MODE === 'reused-bytes',
                  save: () => encode(capture()),
                  load: (bytes) => (state = { tick: bytes[0], score: bytes[1] }),
              };
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            ...STORAGE,
            step({ tick, commands, predicted, resimulating }) {
                assert.equal(state.tick, tick);
                if (predicted && resimulating) {
                    replayed++;
                }
                state.tick++;
                state.score += MEMBERS.get(tick) ?? 0;
                for (const COMMAND of commands) {
                    state.score += COMMAND.payload[0];
                }
            },
        },
        onConfirmed() {
            for (const TICK of MEMBERS.keys()) {
                if (TICK < WORLD.rollbackBaseTick) {
                    MEMBERS.delete(TICK);
                }
            }
        },
    });
    function advance(now) {
        ONLINE.advanceFrame({ now, replica: WORLD });
    }
    function expectAnchor(tick, score) {
        WORLD.saveConfirmed().bytes.fill(255);
        assert.deepEqual(WORLD.saveConfirmed(), { tick, bytes: Uint8Array.of(tick, score) }, MODE);
        assert.equal(WORLD.rollbackBaseTick, tick);
        assert.equal(SAVED.length, 1 + tick / 3, MODE);
    }
    advance(0);
    assert.equal(WORLD.tick, 4);
    expectAnchor(0, 0);
    // 먼저 받은 상대 입력으로 이미 표시한 구간을 반복 보정한다. 새 확정은 없다.
    const EARLY = { tick: 2, playerId: 'b', sequence: 0, payload: Uint8Array.of(7) };
    assert.equal(HOST.reserve('b', 0, EARLY.payload, 2), 'accepted');
    assert.equal(WORLD.receiveAcceptedCommand(EARLY), true);
    for (let i = 1; i <= 3; i++) {
        WORLD.invalidateFrom(2);
        advance(i);
        assert.equal(state.score, 12);
        expectAnchor(0, 0);
    }
    assert.ok(replayed >= 6, '실제로 여러 틱의 예측을 반복 실행해야 한다');
    WORLD.replica.receive('relay', HOST.seal(2));
    advance(50);
    assert.equal(WORLD.confirmedBoundary, 2);
    expectAnchor(0, 0);
    // 2~3번 입력을 함께 확정한다. 3번의 늦은 입력은 3틱 시작 상태에 들어가면 안 된다.
    assert.equal(HOST.reserve('b', 1, Uint8Array.of(9), 3), 'accepted');
    WORLD.replica.receive('relay', HOST.seal(4));
    advance(100);
    expectAnchor(3, 12);
    assert.equal(MEMBERS.size, 0);
    assert.equal(state.score, 21);
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(state, { tick: 4, score: 21 });
    expectAnchor(3, 12);
    MEMBERS.set(4, 13);
    WORLD.replica.receive('relay', HOST.seal(6));
    advance(150);
    expectAnchor(6, 34);
    assert.deepEqual(SAVED, [
        { tick: 0, score: 0 },
        { tick: 3, score: 12 },
        { tick: 6, score: 34 },
    ]);
    console.log('Star rollback default: prediction and replay save nothing; shared confirmed snapshots', MODE, 'PASS');
}

// 도중 합류로 7틱에서 시작한다. 다음 저장은 7+3이며 8틱의 멤버십은
// 확정됐더라도 그때까지 재실행에 필요하다. 9~10틱 배치는 저장 경계를 통과한다.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        primeHeadroomTicks: 3,
        confirmedSnapshotIntervalTicks: 3,
    });
    const HOST = ONLINE.createHost({ group: GROUP, tick: 7 });
    let state = { tick: 7, score: 0 };
    const MEMBERS = new Map([[8, 5]]);
    const SAVES = [];
    let restores = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        tick: 7,
        localPlayerId: 'a',
        adapter: {
            saveGraph() {
                SAVES.push(state.tick);
                return { ...state };
            },
            loadGraph(graph) {
                restores++;
                state = { ...graph };
            },
            exportConfirmed: (graph) => Uint8Array.of(graph.tick, graph.score),
            step({ tick, commands }) {
                assert.equal(state.tick, tick);
                state.tick++;
                state.score += MEMBERS.get(tick) ?? 0;
                for (const COMMAND of commands) {
                    state.score += COMMAND.payload[0];
                }
            },
        },
        onConfirmed() {
            for (const TICK of MEMBERS.keys()) {
                if (TICK < WORLD.rollbackBaseTick) {
                    MEMBERS.delete(TICK);
                }
            }
        },
    });
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    WORLD.replica.receive('relay', HOST.seal(9));
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.equal(restores, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 7, bytes: Uint8Array.of(7, 0) });
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(state, { tick: 9, score: 5 });
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 7, bytes: Uint8Array.of(7, 0) });
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(11), 10), 'accepted');
    WORLD.replica.receive('relay', HOST.seal(11));
    ONLINE.advanceFrame({ now: 150, replica: WORLD });
    assert.deepEqual(SAVES, [7, 10]);
    assert.equal(WORLD.rollbackBaseTick, 10);
    assert.equal(MEMBERS.size, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 10, bytes: Uint8Array.of(10, 5) });
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(state, { tick: 11, score: 16 });
    assert.deepEqual(SAVES, [7, 10]);
    console.log('Star confirmed interval: retained join graph, sealed membership tail and exact reset PASS');
}

// 이력 갱신 도중 수락된 명령이 도착하면 실제 보정으로 취급한다.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        primeHeadroomTicks: 3,
        confirmedSnapshotIntervalTicks: 1,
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
    const HOST = ONLINE.createHost({ group: GROUP });
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ value }),
            loadGraph: (graph) => (value = graph.value),
            estimateGraphBytes: (graph) => (graph.value < 3 ? 100 : 200),
            step() {
                value++;
            },
        },
    });
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    WORLD.replica.receive('relay', HOST.seal(3));
    assert.throws(() => ONLINE.advanceFrame({ now: 100, replica: WORLD }), {
        code: 'history-capacity',
        requiredBytes: 200,
        maxHistoryBytes: 150,
        snapshotBytes: 200,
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
    const HOST = ONLINE.createHost({ group: GROUP });
    assert.equal(ONLINE.settings.rollback.maxHistoryBytes, 64 * MIB);
    assert.equal(ONLINE.settings.rollback.maxGraphHistoryBytes, 192 * MIB);
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            saveGraph: () => ({ value }),
            loadGraph: (graph) => (value = graph.value),
            estimateGraphBytes: (graph) => (graph.value < 3 ? 150 : 200) * MIB,
            step() {
                value++;
            },
        },
    });
    // The retained graph is larger than the byte cap. Only the next confirmed
    // graph can exceed the graph budget, even if predictions run ahead.
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(value, 3);
    WORLD.replica.receive('relay', HOST.seal(3));
    assert.throws(() => ONLINE.advanceFrame({ now: 150, replica: WORLD }), {
        code: 'history-capacity',
        requiredBytes: 200 * MIB,
        maxHistoryBytes: 192 * MIB,
        maxGraphHistoryBytes: 192 * MIB,
        snapshotBytes: 200 * MIB,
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
