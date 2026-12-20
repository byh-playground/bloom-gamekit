import assert from 'node:assert/strict';
import { createCowComponent } from '../../../dist/deterministic.js';
import { MultiplayerController } from '../../../dist/multiplayer.js';

const GROUP = {
    id: 'star-rollback',
    epoch: 1,
    hostId: 'relay',
    hostKind: 'server',
    players: ['a', 'b'],
};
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
    console.log(
        'Star rollback receipts: synchronous in-send rejection queues and cancels prediction PASS',
    );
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
    const ONLINE = controller({
        windowTicks: 3,
        reservationLeadTicks: 0,
        confirmedSnapshotIntervalTicks: 1,
    });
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
    assert.equal(HP.copiedBlocks, 2); // 각 틱의 첫 쓰기만 복사한다. 회복과 독 피해는 같은 블록을 쓴다.
    assert.equal(exportsRequested, 0);
    WORLD.replica.receive('relay', HOST.seal(1));
    ONLINE.advanceFrame({ now: 51, replica: WORLD });
    assert.deepEqual([HP.get(0), potions], [50, 1]);
    assert.equal(HP.copiedBytes, 8); // 첫 예측 두 틱, 확정 보정 한 틱과 재예측 한 틱에서 각각 2바이트.
    assert.equal(exportsRequested, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 1, bytes: Uint8Array.of(55, 60, 60, 60, 1) });
    assert.equal(exportsRequested, 1);
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual([HP.get(0), potions], [55, 1]);
    console.log(
        'Star rollback COW: corrected potion, replayed poison and confirmed-only join PASS',
    );
}

// 예측하면서 두 틱씩 확정한다. 먼저 표시한 효과, 중간 합류 요청, 뒤늦은
// 보정, 예측 초기화가 새 확정본의 개수나 전투 결과를 바꾸면 안 된다.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        primeHeadroomTicks: 3,
        confirmedSnapshotIntervalTicks: 1,
        maxGraphHistoryBytes: 500, // 한 확정본과 최대 네 개의 임시본.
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
            advance: (now, recovering = false) =>
                ONLINE.advanceFrame({ now, replica: WORLD, recovering }),
            read: () => ({ ...state }),
        };
    }
    const P = player();
    const WORLD = P.world;
    WORLD.saveConfirmed().bytes.fill(255);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(0, 0) });
    P.advance(0);
    assert.deepEqual(P.saves, [0, 1, 2, 3, 4]);
    assert.equal(WORLD.tick, 4);
    WORLD.replica.receive('relay', HOST.seal(2));
    P.advance(50);
    assert.deepEqual(P.saves, [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(P.corrections, []);
    const DONOR = WORLD.saveConfirmed();
    assert.deepEqual(DONOR, { tick: 2, bytes: Uint8Array.of(2, 0) });
    const JOINER = player({ tick: DONOR.tick, score: DONOR.bytes[1] });
    WORLD.invalidateFrom(3);
    P.advance(51);
    assert.deepEqual(P.saves, [0, 1, 2, 3, 4, 5, 6]); // 새 확정 없이 순수 재예측만 실행했다.
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(7), 3), 'accepted');
    const PACKET = HOST.seal(4);
    WORLD.replica.receive('relay', PACKET);
    JOINER.world.replica.receive('relay', PACKET);
    P.advance(100);
    JOINER.advance(100, true);
    assert.deepEqual(P.corrections, [false, false]);
    assert.deepEqual(P.confirmed, [0, 1, 2, 3]);
    assert.deepEqual(P.effects, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 4, bytes: Uint8Array.of(4, 7) });
    assert.deepEqual(WORLD.saveConfirmed(), JOINER.world.saveConfirmed());
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(P.read(), JOINER.read());
    assert.deepEqual(WORLD.saveConfirmed(), JOINER.world.saveConfirmed());
    assert.deepEqual(P.saves, [0, 1, 2, 3, 4, 5, 6, 4, 7, 8]); // 4만 보충하고 5·6은 건너뛴다.
    assert.deepEqual(JOINER.saves, [2, 3, 4]); // 합류 시점의 첫 기준점과 새로 확정한 두 틱.
    assert.throws(() => controller({ confirmedSnapshotIntervalTicks: 0 }), RangeError);
    assert.throws(
        () => controller({ confirmedSnapshotIntervalTicks: 3, checksumIntervalTicks: 5 }),
        RangeError,
    );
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
    console.log('Star confirmed ticks: promoted state, joined recovery, replay and reset PASS');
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
            ? {
                  saveGraph: capture,
                  loadGraph: (graph) => (state = { ...graph }),
                  exportConfirmed: encode,
              }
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
        assert.equal(SAVED.length, 2);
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
        { tick: 3, score: 5 }, // 2번의 조기 입력 전
        { tick: 6, score: 12 }, // 3번의 늦은 입력 전
        { tick: 3, score: 12 }, // 보정 중 새로 확정할 3번 경계 하나만 저장
        { tick: 6, score: 34 },
    ]);
    console.log(
        'Star rollback default: no speculative replay saves; shared confirmed snapshots',
        MODE,
        'PASS',
    );
}

// 7틱에 들어온 플레이어가 절대 경계 9·12·15를 미리 지난다.
// 한 번에 9틱을 확정해 이후의 정상 진행과 보정 중 저장을 분리해서 센다.
function promotionMatch(mode, options = {}) {
    const ONLINE = new MultiplayerController({
        protocol: 'promote-raid',
        topology: 'star-command',
        tickRate: 20,
        inputLimits: { reservationWindowTicks: 12 },
        playout: { maxSteps: 9 },
        rollback: {
            windowTicks: 12,
            reservationLeadTicks: 0,
            primeHeadroomTicks: 8,
            confirmedSnapshotIntervalTicks: 3,
            maxHistoryBytes: 8,
            ...options,
        },
        now: () => 0,
    });
    const HOST = ONLINE.createHost({ group: GROUP, tick: 7 });
    const SAVES = [];
    const LOADS = [];
    const PROMOTIONS = [];
    const GRAPHS = new Map();
    const MEMBERS = new Map();
    const SCRATCH = new Uint8Array(2);
    let state = { tick: 7, score: 7 };
    let replays = 0;
    function capture() {
        SAVES.push(state.tick);
        const GRAPH = Object.freeze({ ...state });
        GRAPHS.set(state.tick, GRAPH);
        return GRAPH;
    }
    function restore(snapshot) {
        LOADS.push(snapshot.tick);
        state = { ...snapshot };
    }
    function encode(graph) {
        // 세 가지 보관 방식 모두 게임이 다음 저장에서 이 메모리를 덮어쓸 수 있다.
        SCRATCH.set([graph.tick, graph.score]);
        return SCRATCH;
    }
    const STORAGE =
        mode === 'graph'
            ? {
                  saveGraph: capture,
                  loadGraph: restore,
                  estimateGraphBytes: () => 2,
                  exportConfirmed(graph) {
                      assert.equal(
                          graph,
                          GRAPHS.get(graph.tick),
                          '승격할 때 새 그래프를 만들지 않는다',
                      );
                      return encode(graph);
                  },
              }
            : {
                  reuseHistoryBuffers: mode === 'reused-bytes',
                  save: () => encode(capture()),
                  load: (bytes) => restore({ tick: bytes[0], score: bytes[1] }),
              };
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        tick: 7,
        localPlayerId: 'a',
        adapter: {
            ...STORAGE,
            step({ tick, commands, resimulating }) {
                assert.equal(state.tick, tick);
                if (resimulating) {
                    replays++;
                }
                state.tick++;
                state.score += 1 + (MEMBERS.get(tick) ?? 0);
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
        onEvent(event) {
            if (event.type === 'snapshot-promoted') {
                PROMOTIONS.push(event.tick);
            }
        },
    });
    return {
        world: WORLD,
        host: HOST,
        members: MEMBERS,
        saves: SAVES,
        loads: LOADS,
        promotions: PROMOTIONS,
        read: () => ({ ...state }),
        replays: () => replays,
        advance: (now) => ONLINE.advanceFrame({ now, replica: WORLD }),
        seal: (through) => WORLD.replica.receive('relay', HOST.seal(through)),
        expectConfirmed(tick, score) {
            WORLD.saveConfirmed().bytes.fill(255);
            assert.deepEqual(WORLD.saveConfirmed(), { tick, bytes: Uint8Array.of(tick, score) });
            assert.equal(WORLD.rollbackBaseTick, tick);
        },
    };
}

for (const MODE of ['graph', 'bytes', 'reused-bytes']) {
    const MATCH = promotionMatch(MODE);
    MATCH.advance(0);
    assert.deepEqual(MATCH.read(), { tick: 16, score: 16 });
    assert.deepEqual(MATCH.saves, [7, 9, 12, 15]);
    MATCH.expectConfirmed(7, 7);
    MATCH.seal(16);
    MATCH.advance(1);
    MATCH.expectConfirmed(15, 15);
    assert.deepEqual(MATCH.promotions, [15]);
    assert.deepEqual(MATCH.loads, []);
    assert.equal(MATCH.replays(), 0);
    assert.deepEqual(MATCH.saves, [7, 9, 12, 15]);
    // 승격 후 만료된 슬롯의 예산은 다음 예측에 재사용한다.
    MATCH.advance(2);
    assert.deepEqual(MATCH.saves, [7, 9, 12, 15, 18, 21, 24]);
    assert.equal(MATCH.world.resetPrediction(), true);
    assert.deepEqual(MATCH.read(), { tick: 16, score: 16 });
    MATCH.expectConfirmed(15, 15);

    // 조기 멤버십 변경으로 모든 임시본이 틀렸다. 이후 입력이 맞아도 과거로
    // 되감아 저장하지 않으며, 만료된 예측본을 합류자에게 보낼 수도 없다.
    const INVALID = promotionMatch(MODE);
    INVALID.advance(0);
    for (const BONUS of [4, 8]) {
        INVALID.members.set(7, BONUS);
        INVALID.world.invalidateFrom(7);
        INVALID.advance(BONUS);
        assert.deepEqual(INVALID.read(), { tick: 16, score: 16 + BONUS });
        INVALID.expectConfirmed(7, 7);
    }
    const REPLAYED = INVALID.replays();
    assert.ok(REPLAYED >= 18);
    INVALID.seal(16);
    INVALID.advance(10);
    assert.equal(INVALID.replays(), REPLAYED);
    INVALID.expectConfirmed(7, 7);
    assert.deepEqual(INVALID.saves, [7, 9, 12, 15]);
    assert.deepEqual(INVALID.promotions, []);
    INVALID.advance(50);
    INVALID.seal(25);
    INVALID.advance(51);
    INVALID.expectConfirmed(24, 32);
    assert.deepEqual(INVALID.saves, [7, 9, 12, 15, 18, 21, 24]);
    assert.deepEqual(INVALID.promotions, [24]);

    // 12번 입력만 바뀌면 12틱 시작 상태까지는 유효하다. 훗날 15를 확정해도
    // 잘못된 15틱 임시본을 승격하거나 그 지점을 위한 재실행을 해서는 안 된다.
    const PARTIAL = promotionMatch(MODE);
    PARTIAL.advance(0);
    PARTIAL.members.set(12, 7);
    PARTIAL.world.invalidateFrom(12);
    PARTIAL.advance(1);
    PARTIAL.expectConfirmed(7, 7);
    const STEPS = PARTIAL.replays();
    PARTIAL.seal(16);
    PARTIAL.advance(2);
    PARTIAL.expectConfirmed(12, 12);
    assert.deepEqual(PARTIAL.promotions, [12]);
    assert.equal(PARTIAL.replays(), STEPS);
    assert.deepEqual(PARTIAL.saves, [7, 9, 12, 15]);
    PARTIAL.advance(3);
    assert.equal(PARTIAL.world.resetPrediction(), true);
    assert.deepEqual(PARTIAL.read(), { tick: 16, score: 23 });
    PARTIAL.expectConfirmed(12, 12);

    // 세 경계를 지나도 한 번만 보충한다. 12틱의 저장은 그 틱 입력을 처리하기 전이다.
    for (const CHECKSUM of [false, true]) {
        const FIX = promotionMatch(MODE, CHECKSUM ? { checksumIntervalTicks: 6 } : {});
        FIX.advance(0);
        assert.equal(FIX.host.reserve('b', 0, Uint8Array.of(10), 7), 'accepted');
        assert.equal(FIX.host.reserve('b', 1, Uint8Array.of(4), 12), 'accepted');
        FIX.seal(16);
        FIX.advance(1);
        assert.deepEqual(FIX.read(), { tick: 16, score: 30 });
        assert.deepEqual(FIX.saves, [7, 9, 12, 15, CHECKSUM ? 12 : 15]);
        FIX.expectConfirmed(CHECKSUM ? 12 : 15, CHECKSUM ? 22 : 29);
        assert.deepEqual(FIX.promotions, []);
        FIX.advance(2);
        const COUNT = FIX.saves.length;
        assert.equal(FIX.world.resetPrediction(), true);
        assert.deepEqual(FIX.read(), { tick: 16, score: 30 });
        assert.equal(FIX.saves.length, COUNT);
    }
    const FULL = promotionMatch(MODE, { maxHistoryBytes: 7 });
    assert.throws(() => FULL.advance(0), { code: 'history-capacity', requiredBytes: 8 });
    assert.equal(FULL.world.failed, true);
    console.log(
        'Star snapshot promotion: no save-only replay, one repair, reset and retained budget',
        MODE,
        'PASS',
    );
}

// 7틱에 입장했어도 첫 정규 저장은 9다. 8틱 멤버십을 적용한 뒤 9틱을 승격한다.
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
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 9, bytes: Uint8Array.of(9, 5) });
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(state, { tick: 9, score: 5 });
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 9, bytes: Uint8Array.of(9, 5) });
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(11), 10), 'accepted');
    WORLD.replica.receive('relay', HOST.seal(11));
    ONLINE.advanceFrame({ now: 150, replica: WORLD });
    assert.deepEqual(SAVES, [7, 9, 12, 12, 15]);
    assert.equal(WORLD.rollbackBaseTick, 9);
    assert.equal(MEMBERS.size, 0);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 9, bytes: Uint8Array.of(9, 5) });
    assert.equal(WORLD.resetPrediction(), true);
    assert.deepEqual(state, { tick: 11, score: 16 });
    assert.deepEqual(SAVES, [7, 9, 12, 12, 15]);
    console.log(
        'Star confirmed interval: retained join graph, sealed membership tail and exact reset PASS',
    );
}

// 강제 무효화로 재실행하는 도중 새로 수락된 명령도 즉시 처리한다.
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
    WORLD.invalidateFrom(1);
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
    assert.throws(
        () => WORLD.rejectReservation({ sequence: 0, tick: 0, status: 'late' }),
        /failed/,
    );
    console.log(
        'Star rollback graphs: estimate budget fails explicitly, failed receipts still throw PASS',
    );
}

// Graph estimates get their own budget: maxGraphHistoryBytes may exceed the
// 64 MiB byte cap (the SDK only accounts estimates, it allocates no graph
// bytes), and exceeding it still fails explicitly. Estimates alone drive
// this; nothing here allocates the declared sizes.
{
    const MIB = 1024 * 1024;
    const ONLINE = controller({
        windowTicks: 12,
        reservationLeadTicks: 0,
        maxGraphHistoryBytes: 192 * MIB,
    });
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
    // The 150 MiB confirmed graph and 200 MiB provisional graph must both fit.
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.throws(() => ONLINE.advanceFrame({ now: 100, replica: WORLD }), {
        code: 'history-capacity',
        requiredBytes: 350 * MIB,
        maxHistoryBytes: 192 * MIB,
        maxGraphHistoryBytes: 192 * MIB,
        snapshotBytes: 200 * MIB,
    });
    assert.equal(WORLD.failed, true);
    console.log(
        'Star rollback graphs: maxGraphHistoryBytes past 64 MiB allowed, overflow fails explicitly PASS',
    );
}

// The byte budget keeps its 64 MiB cap, the graph budget caps at 512 MiB, and
// setting the graph option on a byte adapter is an explicit misconfiguration.
{
    const MIB = 1024 * 1024;
    assert.throws(() => controller({ windowTicks: 3, maxHistoryBytes: 64 * MIB + 1 }), RangeError);
    assert.throws(
        () => controller({ windowTicks: 3, maxGraphHistoryBytes: 512 * MIB + 1 }),
        RangeError,
    );
    const ONLINE = controller({
        windowTicks: 3,
        reservationLeadTicks: 0,
        maxGraphHistoryBytes: 512 * MIB,
    });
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
    console.log(
        'Star rollback budgets: byte cap kept, graph cap 512 MiB, byte-adapter misconfiguration rejected PASS',
    );
}

// Handoff asks for the exact applied cutoff even between retained checkpoint grid points.
{
    const ONLINE = controller({
        windowTicks: 4,
        reservationLeadTicks: 0,
        confirmedSnapshotIntervalTicks: 4,
    });
    const HOST = ONLINE.createHost({ group: GROUP });
    let value = 0;
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'a',
        adapter: {
            save: () => Uint8Array.of(value),
            load: (bytes) => (value = bytes[0]),
            step() {
                value++;
            },
        },
    });
    WORLD.replica.receive('relay', HOST.seal(2));
    for (let frame = 0; frame < 4; frame++) {
        ONLINE.advanceFrame({ now: frame * 50, replica: WORLD });
    }
    assert.equal(WORLD.confirmedBoundary, 2);
    assert.ok(WORLD.tick > 2);
    assert.equal(WORLD.saveExactConfirmed(3), null);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(0) });
    assert.deepEqual(WORLD.saveExactConfirmed(2), { tick: 2, bytes: Uint8Array.of(2) });
    assert.equal(WORLD.tick, 2);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(0) });
    console.log(
        'Star rollback cutover: exact confirmed export between grids without retaining extra snapshots PASS',
    );
}
