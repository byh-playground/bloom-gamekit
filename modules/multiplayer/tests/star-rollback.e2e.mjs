import assert from 'node:assert/strict';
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
