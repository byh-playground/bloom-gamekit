import assert from 'node:assert/strict';
import { createStarRelayClock } from '../../../dist/game-server.js';
import {
    MultiplayerController,
    REGION_COMMAND_FRAME,
    REGION_WIDE_COMMAND_FRAME,
    createRegionCommandInbox,
    createRegionInputRelay as createStarRelay,
    createRegionInputClient as createStarClient,
    encodeRegionCommands,
    encodeRegionCommandSeal,
} from '../../../dist/multiplayer.js';
import {
    createRegionBatchJournal,
    createRegionCommandInbox as createRegionInbox,
    createRegionInputClient,
    createRegionInputHost,
    createRegionInputRelay,
    createRegionInputReplica,
    createRegionTransition,
    createSingleRegionRecovery,
    RegionInputContinuityError,
} from '../../../dist/region-sync.js';

// Independent worlds -> merge -> shared inputs -> host change -> split.
function group(id, epoch, hostId, players) {
    return { id, epoch, hostId, players };
}

function createWorld(group, tick, initial, options) {
    const STATE = { ...initial };
    const REPLICA = createRegionInputReplica({
        group,
        tick,
        options,
        step({ commands }) {
            for (const COMMAND of commands) {
                STATE[COMMAND.playerId] += COMMAND.payload[0];
            }
            for (const PLAYER of Object.keys(STATE)) {
                STATE[PLAYER]++;
            }
        },
    });
    return { state: STATE, replica: REPLICA };
}

function boundary(world, group) {
    return { groupId: group.id, epoch: group.epoch, tick: world.replica.tick, state: world.state };
}

function compose({ target, sources }) {
    const STATE = Object.assign({}, ...sources.map((source) => source.state));
    return Object.fromEntries(target.players.map((player) => [player, STATE[player] ?? 0]));
}

function advance(host, worlds, tick) {
    const PACKET = host.seal(tick);
    for (const WORLD of worlds) {
        assert.equal(WORLD.replica.receive(host.group.hostId, PACKET), true);
        WORLD.replica.advance(tick);
    }
    return PACKET;
}

const A = group('a', 0, 'alice', ['alice']);
const B = group('b', 0, 'bob', ['bob']);
const AH = createRegionInputHost({ group: A });
const BH = createRegionInputHost({ group: B });
const AW = createWorld(A, 0, { alice: 0 });
const BW = createWorld(B, 0, { bob: 10 });

assert.equal(AH.submit('alice', 0, Uint8Array.of(3)), 2);
assert.equal(AH.submit('alice', 0, Uint8Array.of(99)), false);
assert.equal(BH.submit('bob', 0, Uint8Array.of(5)), 2);
assert.throws(() => AH.stopAt(2));
AH.stopAt(4);
BH.stopAt(4);
AW.replica.stopAt(4);
BW.replica.stopAt(4);
advance(AH, [AW], 4);
advance(BH, [BW], 4);
assert.equal(AH.submit('alice', 1, Uint8Array.of(4)), false);
assert.throws(() => AH.seal(5));

const AB = group('ab', 1, 'alice', ['bob', 'alice']);
const MERGE = createRegionTransition({
    id: 'merge',
    tick: 4,
    sources: [{ group: A }, { group: B }],
    targets: [{ group: AB, sourceIds: ['b', 'a'] }],
});
assert.equal(MERGE.requiresSnapshot('ab'), true);
assert.throws(() => MERGE.commit());
assert.throws(() => MERGE.confirmSource('a', 'alice', 3));
MERGE.confirmSource('a', 'alice', 4);
MERGE.confirmSource('b', 'bob', 4);
const SOURCES = [boundary(BW, B), boundary(AW, A)];
assert.throws(() => MERGE.stage('ab', 'alice', [SOURCES[0], SOURCES[0]], compose));
const MA = createWorld(AB, 4, MERGE.stage('ab', 'alice', SOURCES, compose));
const MB = createWorld(AB, 4, MERGE.stage('ab', 'bob', [...SOURCES].reverse(), compose));
MERGE.ready('ab', 'alice', 4);
assert.throws(() => MERGE.commit());
MERGE.ready('ab', 'bob', 4);
MERGE.commit();
assert.deepEqual(MA.state, { alice: 7, bob: 19 });
assert.deepEqual(MA.state, MB.state);

const HOST = createRegionInputHost({ group: AB, tick: 4 });
const PAYLOAD = Uint8Array.of(9);
assert.equal(HOST.submit('alice', 0, PAYLOAD), 6);
PAYLOAD[0] = 99;
// Bob has no input and his connection is delayed. Alice keeps advancing.
const FIRST = advance(HOST, [MA], 5);
const SECOND = advance(HOST, [MA], 8);
assert.equal(FIRST.commands.length, 0);
assert.equal(SECOND.commands.length, 1);
assert.equal(MB.replica.advance(8), 0);
assert.throws(() => MB.replica.receive('alice', SECOND));
assert.equal(MB.replica.receive('alice', FIRST), true);
assert.equal(MB.replica.receive('alice', FIRST), false);
assert.equal(MB.replica.receive('bob', SECOND), false);
assert.equal(MB.replica.receive('alice', SECOND), true);
MB.replica.advance(8);
assert.deepEqual(MA.state, { alice: 20, bob: 23 });
assert.deepEqual(MA.state, MB.state);
assert.equal(MB.replica.bufferedCount, 0);

// Same world, a different host at the completed boundary. No state transfer.
HOST.stopAt(8);
const NEW = group('ab', 2, 'bob', ['alice', 'bob']);
const MIGRATION = createRegionTransition({
    id: 'host-change',
    tick: 8,
    sources: [{ group: AB, reporterId: 'bob' }],
    targets: [{ group: NEW, sourceIds: ['ab'] }],
});
MIGRATION.confirmSource('ab', 'bob', 8);
assert.equal(MIGRATION.requiresSnapshot('ab'), false);
const NA = createWorld(NEW, 8, MIGRATION.stage('ab', 'alice', [boundary(MA, AB)], compose));
const NB = createWorld(NEW, 8, MIGRATION.stage('ab', 'bob', [boundary(MB, AB)], compose));
MIGRATION.ready('ab', 'alice', 8);
MIGRATION.ready('ab', 'bob', 8);
MIGRATION.commit();

const NH = createRegionInputHost({ group: NEW, tick: 8 });
const REQUEST = { version: 1, groupId: 'ab', epoch: 2, sequence: 0, payload: Uint8Array.of(2) };
assert.equal(NH.receiveInput('bob', { ...REQUEST, epoch: 1 }), false);
assert.equal(NH.receiveInput('bob', REQUEST), 10);
assert.equal(NH.receiveInput('bob', REQUEST), false);
assert.equal(NB.replica.receive('alice', SECOND), false);
NH.stopAt(12);
advance(NH, [NA, NB], 12);
assert.deepEqual(NA.state, NB.state);

const A2 = group('a', 3, 'alice', ['alice']);
const B2 = group('b', 3, 'bob', ['bob']);
const SPLIT = createRegionTransition({
    id: 'split',
    tick: 12,
    sources: [{ group: NEW }],
    targets: [
        { group: A2, sourceIds: ['ab'] },
        { group: B2, sourceIds: ['ab'] },
    ],
});
SPLIT.confirmSource('ab', 'bob', 12);
assert.equal(SPLIT.requiresSnapshot('a'), false);
assert.equal(SPLIT.requiresSnapshot('b'), false);
const SA = createWorld(A2, 12, SPLIT.stage('a', 'alice', [boundary(NA, NEW)], compose));
const SB = createWorld(B2, 12, SPLIT.stage('b', 'bob', [boundary(NB, NEW)], compose));
SPLIT.ready('a', 'alice', 12);
SPLIT.ready('b', 'bob', 12);
SPLIT.commit();
advance(createRegionInputHost({ group: A2, tick: 12 }), [SA], 15);
advance(createRegionInputHost({ group: B2, tick: 12 }), [SB], 14);
assert.deepEqual(SA.state, { alice: 27 });
assert.deepEqual(SB.state, { bob: 31 });
assert.equal(SA.replica.tick, 15);
assert.equal(SB.replica.tick, 14);
// A failed transition can be abandoned without changing the old group's state.
const REJOIN = group('a', 4, 'alice', ['alice', 'carol']);
const ABORTED = createRegionTransition({
    id: 'aborted-join',
    tick: 15,
    sources: [{ group: A2 }],
    targets: [{ group: REJOIN, sourceIds: ['a'] }],
});
assert.equal(ABORTED.requiresSnapshot('a'), true);
ABORTED.confirmSource('a', 'alice', 15);
ABORTED.abort();
assert.throws(() => ABORTED.commit());

// Empty ranges allocate no command records; small buffer limits still advance.
const LIMITS = { maxBatchTicks: 2, maxBufferedTicks: 2, inputDelayTicks: 0 };
const SMALL_HOST = createRegionInputHost({ group: A2, tick: 15, options: LIMITS });
let stepped = 0;
const SMALL_REPLICA = createRegionInputReplica({
    group: A2,
    tick: 15,
    options: LIMITS,
    step({ commands }) {
        assert.equal(commands.length, 0);
        stepped++;
    },
});
assert.equal(SMALL_REPLICA.receive('alice', SMALL_HOST.seal(17)), true);
assert.equal(SMALL_REPLICA.advance(17), 2);
assert.equal(stepped, 2);
SMALL_HOST.stopAt(17);
SMALL_REPLICA.stopAt(17);
SMALL_HOST.resume();
SMALL_REPLICA.resume();
assert.equal(SMALL_REPLICA.receive('alice', SMALL_HOST.seal(18)), true);
assert.equal(SMALL_REPLICA.advance(18), 1);
console.log(
    'Region input sync: independent worlds, merge, delayed peer, host change and split PASS',
);

const RECOVERY_HOST = createRegionInputHost({ group: A2, tick: 30, options: LIMITS });
const RECOVERY_REPLICA = createRegionInputReplica({
    group: A2,
    tick: 30,
    options: LIMITS,
    step() {},
});
RECOVERY_HOST.seal(31);
const GAP = RECOVERY_HOST.seal(32);
assert.throws(() => RECOVERY_REPLICA.receive('alice', GAP), RegionInputContinuityError);
let expire;
let timeouts = 0;
const RECOVERY = createSingleRegionRecovery({
    timeoutMs: 700,
    onTimeout() {
        timeouts++;
    },
    schedule(callback, ms) {
        assert.equal(ms, 700);
        expire = callback;
        return 9;
    },
    cancel(handle) {
        assert.equal(handle, 9);
    },
});
assert.equal(RECOVERY.begin(), true);
assert.equal(RECOVERY.pending, true);
RECOVERY.finish();
expire();
assert.equal(timeouts, 0);
assert.equal(RECOVERY.begin(), false);

const RESUME_SOURCE = {
    id: 'recover-source',
    epoch: 1,
    hostId: 'relay',
    hostKind: 'server',
    players: ['alice', 'bob'],
};
const RESUME_TARGET = { ...RESUME_SOURCE, id: 'recover-target', epoch: 2 };
const WITH_DORMANT_PLAYER = createRegionTransition({
    id: 'keep-dormant-village',
    tick: 50,
    sources: [{ group: RESUME_SOURCE, reporterId: 'alice' }],
    targets: [{ group: RESUME_TARGET, sourceIds: [RESUME_SOURCE.id], readyPlayers: ['alice'] }],
});
WITH_DORMANT_PLAYER.confirmSource(RESUME_SOURCE.id, 'alice', 50);
assert.throws(() => WITH_DORMANT_PLAYER.ready(RESUME_TARGET.id, 'bob', 50), /readiness/);
WITH_DORMANT_PLAYER.ready(RESUME_TARGET.id, 'alice', 50);
assert.deepEqual(WITH_DORMANT_PLAYER.commit()[0].players, ['alice', 'bob']);

// A late observer receives a snapshot taken inside an old sealed batch while existing input keeps flowing.
function connection() {
    const LOCAL = new Set();
    const REMOTE = new Set();
    const ENDPOINT = (incoming, outgoing) => ({
        send(data) {
            for (const RECEIVE of outgoing) {
                RECEIVE(Uint8Array.from(data));
            }
        },
        subscribe(receive) {
            incoming.add(receive);
            return () => incoming.delete(receive);
        },
    });
    return [ENDPOINT(LOCAL, REMOTE), ENDPOINT(REMOTE, LOCAL)];
}

const LIVE_GROUP = { ...RESUME_SOURCE, id: 'live-observer', players: ['alice'] };
const LIVE_OPTIONS = { inputDelayTicks: 0, maxBatchTicks: 8, maxBufferedTicks: 16 };
const LIVE_HOST = createRegionInputHost({ group: LIVE_GROUP, tick: 60, options: LIVE_OPTIONS });
const JOURNAL = createRegionBatchJournal({
    group: LIVE_GROUP,
    maxTicks: 10,
    maxPackets: 8,
    maxBytes: 2048,
});
const LIVE_RELAY = createRegionInputRelay({ host: LIVE_HOST });
const [ALICE_RELAY, ALICE_TRANSPORT] = connection();
const [BOB_RELAY, BOB_TRANSPORT] = connection();
const ALICE_STATE = { ticks: 0, sum: 0, activated: false };
let checkpoint;
const ACTIVATION_TICK = 68;
function stepObservation(state, { tick, commands }) {
    state.ticks++;
    if (tick === ACTIVATION_TICK) {
        state.activated = true;
    }
    for (const COMMAND of commands) {
        state.sum += COMMAND.payload[0];
    }
}
const ALICE_REPLICA = createRegionInputReplica({
    group: LIVE_GROUP,
    tick: 60,
    options: LIVE_OPTIONS,
    step(tickPacket) {
        stepObservation(ALICE_STATE, tickPacket);
        if (tickPacket.tick === 60) {
            checkpoint = { ...ALICE_STATE };
        }
    },
});
const ALICE_LINK = createRegionInputClient({
    replica: ALICE_REPLICA,
    localPlayerId: 'alice',
    transport: ALICE_TRANSPORT,
});
LIVE_RELAY.attach('alice', ALICE_RELAY);
function liveSeals(toTick, observer) {
    const { packet: PACKET, bytes: BYTES, failedPlayers: ERRORS } = LIVE_RELAY.publish(toTick);
    assert.deepEqual(ERRORS, []);
    JOURNAL.append(PACKET, BYTES);
    assert.ok(ALICE_REPLICA.advance(toTick) > 0);
    if (observer) {
        BOB_RELAY.send(BYTES);
        observer.advance(toTick);
    }
}
assert.equal(ALICE_LINK.submit(0, Uint8Array.of(3)), true);
liveSeals(62);
assert.deepEqual(checkpoint, { ticks: 1, sum: 3, activated: false });
assert.equal(ALICE_LINK.submit(1, Uint8Array.of(4)), true);
liveSeals(65); // Snapshot hasn't been delivered to Bob; Alice advances and her command executes.
assert.deepEqual(ALICE_STATE, { ticks: 5, sum: 7, activated: false });
assert.throws(() => LIVE_RELAY.attach('bob', BOB_RELAY), /invalid/i);
const BOB_STATE = { ...checkpoint };
const BOB_REPLICA = createRegionInputReplica({
    group: LIVE_GROUP,
    tick: 61,
    options: LIVE_OPTIONS,
    allowPartialFirstBatch: true,
    step: (tickPacket) => stepObservation(BOB_STATE, tickPacket),
});
const BOB_LINK = createRegionInputClient({
    replica: BOB_REPLICA,
    localPlayerId: 'bob',
    observer: true,
    transport: BOB_TRANSPORT,
});
assert.equal(BOB_LINK.submit(0, Uint8Array.of(99)), false);
const REPLAY = JOURNAL.readFrom(61);
assert.equal(REPLAY.length, 2);
for (const WIRE of REPLAY) {
    BOB_RELAY.send(WIRE);
}
REPLAY[0].fill(0);
assert.notDeepEqual(JOURNAL.readFrom(61)[0], REPLAY[0]); // The observer doesn't own journal bytes.
BOB_REPLICA.advance(65);
assert.deepEqual(BOB_STATE, ALICE_STATE);

LIVE_HOST.authorizePlayerAt('bob', ACTIVATION_TICK);
assert.throws(() => LIVE_HOST.stopAt(ACTIVATION_TICK), /announced admission/);
ALICE_REPLICA.authorizePlayerAt('bob', ACTIVATION_TICK);
BOB_REPLICA.authorizePlayerAt('bob', ACTIVATION_TICK);
assert.equal(BOB_REPLICA.authorizePlayerAt('bob', ACTIVATION_TICK), false);
assert.equal(LIVE_HOST.submit('bob', 0, Uint8Array.of(99)), false);
assert.equal(BOB_LINK.submit(0, Uint8Array.of(99)), false);
assert.equal(ALICE_LINK.submit(2, Uint8Array.of(5)), true);
liveSeals(69, BOB_REPLICA);
assert.equal(BOB_STATE.activated, true);
assert.deepEqual(BOB_STATE, ALICE_STATE);

LIVE_RELAY.attach('bob', BOB_RELAY);
assert.equal(BOB_LINK.submit(0, Uint8Array.of(6)), true);
liveSeals(70);
BOB_REPLICA.advance(70);
assert.deepEqual(BOB_STATE, { ticks: 10, sum: 18, activated: true });
assert.deepEqual(BOB_STATE, ALICE_STATE);
const RESTORED = createRegionInputReplica({
    group: LIVE_GROUP,
    tick: 70,
    options: LIVE_OPTIONS,
    admissions: [{ playerId: 'bob', tick: ACTIVATION_TICK }],
    step() {},
});
assert.equal(RESTORED.isPlayerActive('bob'), true);
assert.deepEqual(LIVE_HOST.group.players, ['alice']); // Opening indices do not change.
liveSeals(73);
assert.equal(JOURNAL.readFrom(61), null); // Lagging observer must acquire a newer snapshot, not pause Alice.
assert.deepEqual(JOURNAL.readFrom(73), []);
assert.equal(JOURNAL.throughTick, 73);
assert.equal(JOURNAL.oldestTick, 65);
LIVE_RELAY.close();
ALICE_LINK.close();
BOB_LINK.close();
console.log(
    'Region live admission: observer snapshot and catch-up, continuous existing input, future activation PASS',
);

// Star rollback: a late server-stamped dodge must correct shared damage, not just an animation.
{
    let clock = 0;
    const CONTROLLER = new MultiplayerController({
        protocol: 'raid-rollback-verification',
        tickRate: 20,
        rollback: { windowTicks: 3, maxHistoryBytes: 1024 },
        now: () => clock,
    });
    const GROUP = { ...group('raid-rollback', 0, 'relay', ['alice', 'bob']), hostKind: 'server' };
    const HOST = CONTROLLER.createHost({ group: GROUP });
    function player(localPlayerId) {
        const EVENTS = [];
        const CONFIRMED = [];
        const STATE = { hp: 100, dashes: 0, order: 0 };
        const ROLLBACK = CONTROLLER.createRollbackReplica({
            group: GROUP,
            localPlayerId,
            adapter: {
                save() {
                    return Uint8Array.of(STATE.hp, STATE.dashes, STATE.order);
                },
                load(bytes) {
                    [STATE.hp, STATE.dashes, STATE.order] = bytes;
                },
                step({ tick, commands }) {
                    let dodged = false;
                    for (const COMMAND of commands) {
                        if (COMMAND.payload[0] === 1) {
                            dodged = true;
                            STATE.dashes++;
                        }
                        STATE.order = (STATE.order * 10 + COMMAND.payload[0]) % 256;
                    }
                    if (tick === 0 && !dodged) {
                        STATE.hp -= 30;
                    }
                },
            },
            onEvent: (event) => EVENTS.push(event),
            onConfirmed: ({ tick }) => CONFIRMED.push(tick),
        });
        return { rollback: ROLLBACK, events: EVENTS, confirmed: CONFIRMED, state: STATE };
    }
    const ALICE = player('alice');
    const BOB = player('bob');
    const AUTHORITY = { hp: 100, dashes: 0, order: 0 };
    const AUTHORITY_REPLICA = CONTROLLER.createReplica({
        group: GROUP,
        step({ tick, commands }) {
            let dodged = false;
            for (const COMMAND of commands) {
                if (COMMAND.payload[0] === 1) {
                    dodged = true;
                    AUTHORITY.dashes++;
                }
                AUTHORITY.order = (AUTHORITY.order * 10 + COMMAND.payload[0]) % 256;
            }
            if (tick === 0 && !dodged) {
                AUTHORITY.hp -= 30;
            }
        },
    });
    function seal(tick) {
        const PACKET = HOST.seal(tick);
        assert.equal(AUTHORITY_REPLICA.receive('relay', PACKET), true);
        AUTHORITY_REPLICA.advance(tick);
        for (const PLAYER of [ALICE, BOB]) {
            assert.equal(PLAYER.rollback.replica.receive('relay', PACKET), true);
            assert.equal(PLAYER.rollback.replica.receive('relay', PACKET), false);
        }
    }
    function frame(player, at, options) {
        clock = at;
        return CONTROLLER.advanceFrame({ now: at, replica: player.rollback, ...options });
    }
    const ORIGINAL = Uint8Array.of(1);
    assert.equal(
        ALICE.rollback.submitLocal(0, ORIGINAL, () => true),
        true,
    );
    ORIGINAL[0] = 99; // Confirmed bytes can't be mutated by the device's next sample.
    assert.equal(frame(ALICE, 0), 1);
    assert.equal(frame(BOB, 0), 1);
    assert.deepEqual(ALICE.state, { hp: 100, dashes: 1, order: 1 });
    assert.equal(BOB.state.hp, 70);
    assert.deepEqual(ALICE.rollback.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(100, 0, 0) });

    seal(1);
    assert.equal(HOST.submit('bob', 0, Uint8Array.of(2)), 1);
    assert.equal(HOST.submit('alice', 0, Uint8Array.of(1)), 1);
    frame(ALICE, 1);
    frame(BOB, 1);
    assert.deepEqual(ALICE.state, { hp: 70, dashes: 0, order: 0 });
    assert.deepEqual(
        ALICE.events.map(({ type }) => type),
        ['rollback', 'reconciled'],
    );
    assert.equal(BOB.events.length, 0); // Matching input before the next snapshot boundary needs no replay.
    assert.deepEqual(ALICE.confirmed, [0]);

    assert.equal(
        ALICE.rollback.submitLocal(
            1,
            Uint8Array.of(3),
            (sequence, payload) => HOST.submit('alice', sequence, payload) !== false,
        ),
        true,
    );
    frame(ALICE, 50);
    frame(BOB, 50);
    assert.equal(ALICE.state.order, 3);
    seal(2);
    frame(ALICE, 51);
    frame(BOB, 51);
    assert.deepEqual(ALICE.state, AUTHORITY);
    assert.deepEqual(BOB.state, AUTHORITY);
    assert.equal(ALICE.state.dashes, 1); // The original one-shot executed exactly once on the sealed tick.
    assert.equal(ALICE.state.order, 213); // Authority arrives in different order; replay uses that order.
    assert.equal(ALICE.events.filter(({ type }) => type === 'rollback').length, 2);
    assert.deepEqual(ALICE.confirmed, [0, 1]);

    frame(ALICE, 100);
    frame(ALICE, 150);
    frame(ALICE, 200);
    assert.equal(ALICE.rollback.tick, 5);
    assert.equal(frame(ALICE, 1000), 0); // No seals: prediction cannot run beyond three ticks.
    assert.equal(ALICE.rollback.confirmedBoundary, 2);
    assert.equal(frame(ALICE, 1001, { hidden: true }), 0);
    assert.equal(ALICE.rollback.tick, 2);
    assert.deepEqual(ALICE.state, AUTHORITY);
    assert.equal(ALICE.events.at(-1).type, 'prediction-reset');
    assert.equal(
        ALICE.rollback.submitLocal(2, Uint8Array.of(9), () => false),
        false,
    );
    frame(ALICE, 1002);
    assert.deepEqual(ALICE.state, AUTHORITY); // Rejected send did not get predicted.
    assert.throws(() => ALICE.rollback.invalidateFrom(1), /already confirmed/);
    // Reset restored two confirmed ticks, but the donor still shares boundary zero.
    assert.deepEqual(ALICE.rollback.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(100, 0, 0) });
    seal(3);
    frame(ALICE, 1003);
    assert.equal(ALICE.rollback.tick, 3);
    const CHECKPOINT = ALICE.rollback.saveConfirmed();
    CHECKPOINT.bytes.fill(0);
    assert.deepEqual(ALICE.rollback.saveConfirmed(), { tick: 3, bytes: Uint8Array.of(70, 1, 213) });
    assert.equal(
        ALICE.rollback.submitLocal(
            2,
            Uint8Array.of(4),
            (sequence, payload) => HOST.submit('alice', sequence, payload) !== false,
        ),
        true,
    );
    frame(ALICE, 1052);
    const BEFORE_MATCH = ALICE.events.length;
    seal(4);
    frame(ALICE, 1053);
    assert.equal(ALICE.events.length, BEFORE_MATCH); // Same accepted local command, not merely an empty seal.
    assert.deepEqual(ALICE.state, AUTHORITY);
    console.log(
        'Region star rollback: speculative dodge, authoritative hit/order, exact match, safety window and reset PASS',
    );
}

// A variable-sized binary history budgets the confirmed checkpoint and all live candidates together.
{
    const CONTROLLER = new MultiplayerController({
        protocol: 'raid-reused-history',
        tickRate: 20,
        rollback: { windowTicks: 3, maxHistoryBytes: 12, confirmedSnapshotIntervalTicks: 1 },
    });
    const GROUP = { ...group('raid-reused-history', 0, 'relay', ['alice']), hostKind: 'server' };
    const HOST = CONTROLLER.createHost({ group: GROUP });
    const LENGTHS = { 11: 6, 12: 1, 13: 1, 14: 1, 15: 2, 16: 7, 17: 1, 20: 3, 21: 10, 22: 10 };
    const SCRATCH = new Uint8Array(12);
    const SAVED = [];
    let value = 11;
    const WORLD = CONTROLLER.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'alice',
        adapter: {
            reuseHistoryBuffers: true,
            save() {
                SAVED.push(value);
                SCRATCH.fill(value);
                return SCRATCH.subarray(0, LENGTHS[value]);
            },
            load(bytes) {
                value = bytes[0];
                bytes.fill(0);
            },
            step({ commands }) {
                value += commands.reduce((sum, command) => sum + command.payload[0], 1);
            },
        },
    });
    function frame(now) {
        CONTROLLER.advanceFrame({ now, replica: WORLD });
        SCRATCH.fill(0);
    }
    frame(0);
    frame(50);
    frame(100);
    WORLD.replica.receive('relay', HOST.seal(3));
    frame(150);
    WORLD.replica.receive('relay', HOST.seal(4));
    frame(200);
    frame(250);
    assert.deepEqual(SAVED, [11, 12, 13, 14, 15, 16, 17]); // Matching seals promote without another copy.
    const CHECKPOINT = WORLD.saveConfirmed();
    assert.deepEqual(CHECKPOINT, { tick: 4, bytes: Uint8Array.of(15, 15) });
    CHECKPOINT.bytes.fill(123);
    assert.equal(HOST.submit('alice', 0, Uint8Array.of(4)), 4);
    WORLD.replica.receive('relay', HOST.seal(5));
    frame(260);
    assert.deepEqual(WORLD.saveConfirmed(), { tick: 5, bytes: Uint8Array.of(20, 20, 20) });
    assert.equal(value, 21);
    // The correction replaced the obsolete candidates with one repaired anchor.
    // Its speculative suffix (value 21) was replayed without capturing another ten bytes.
    assert.deepEqual(SAVED, [11, 12, 13, 14, 15, 16, 17, 20]);
    assert.throws(() => frame(300), {
        code: 'history-capacity',
        requiredBytes: 13,
        maxHistoryBytes: 12,
        snapshotBytes: 10,
    });
    assert.equal(value, 22);
    assert.equal(WORLD.tick, 7);
    assert.equal(WORLD.failed, true);
}

// A slow confirmed-only catch-up must not unconditionally consume a full frame of expensive world steps.
{
    let elapsed = 0;
    const CONTROLLER = new MultiplayerController({
        protocol: 'raid-rollback-budget-verification',
        tickRate: 20,
        rollback: { windowTicks: 3 },
        now: () => elapsed,
        playout: { budgetMs: 8, maxSteps: 4 },
    });
    const GROUP = { ...group('raid-catch-up', 0, 'relay', ['alice']), hostKind: 'server' };
    const HOST = CONTROLLER.createHost({ group: GROUP });
    const WORLD = CONTROLLER.createRollbackReplica({
        group: GROUP,
        localPlayerId: 'alice',
        adapter: {
            save: () => Uint8Array.of(0),
            load() {},
            step() {
                elapsed += 12;
            },
        },
    });
    WORLD.replica.receive('relay', HOST.seal(4));
    assert.equal(CONTROLLER.advanceFrame({ now: 0, replica: WORLD, recovering: true }), 1);
    assert.equal(WORLD.confirmedBoundary, 1);
    assert.equal(WORLD.tick, 1); // Catch-up never adds unconfirmed prediction.
}

// Opt-in timed inputs need not serialize every player's reservation behind the latest future tick.
{
    let now = 0;
    const GROUP = {
        id: 'exact-raid',
        epoch: 1,
        hostId: 'relay',
        hostKind: 'server',
        players: ['a', 'b'],
    };
    const CONTROLLER = new MultiplayerController({
        protocol: 'exact-raid-1',
        topology: 'star-command',
        tickRate: 20,
        inputLimits: { reservationWindowTicks: 4 },
        rollback: { windowTicks: 3, reservationLeadTicks: 0, confirmedSnapshotIntervalTicks: 2 },
        now: () => now,
    });
    const HOST = CONTROLLER.createHost({ group: GROUP });
    const RESERVED = [];
    const RELAY = createStarRelay({
        host: HOST,
        onReservedCommand: (command) => RESERVED.push(command),
    });
    const READY = [];
    function createPlayer(id) {
        let hp = 100;
        let dashes = 0;
        const EVENTS = [];
        const RECEIPTS = [];
        let fromHost = () => {};
        let fromClient = () => {};
        const QUEUED_INPUTS = [];
        const WORLD = CONTROLLER.createRollbackReplica({
            group: GROUP,
            localPlayerId: id,
            adapter: {
                save: () => Uint8Array.of(hp, dashes),
                load: (bytes) => {
                    [hp, dashes] = bytes;
                },
                step({ tick, commands }) {
                    const DODGE = commands.some(({ payload }) => payload[0] === 1);
                    if (DODGE) {
                        dashes++;
                    }
                    if ([0, 1].includes(tick) && !DODGE) {
                        hp -= 30;
                    }
                },
            },
            onEvent: (event) => EVENTS.push(event),
        });
        const COMMAND_INBOX = createRegionCommandInbox({ replica: WORLD.replica });
        RELAY.attach(id, {
            send(data) {
                READY.push(() => fromHost(data));
                return true;
            },
            subscribe(fn) {
                fromClient = fn;
                return () => {};
            },
        });
        const INPUT = createStarClient({
            replica: WORLD.replica,
            localPlayerId: id,
            transport: {
                send(data) {
                    QUEUED_INPUTS.push(data);
                    return true;
                },
                subscribe(fn) {
                    fromHost = fn;
                    return () => {};
                },
            },
            onReservation(receipt) {
                RECEIPTS.push(receipt);
                WORLD.rejectReservation(receipt);
            },
        });
        return {
            WORLD,
            EVENTS,
            RECEIPTS,
            QUEUED_INPUTS,
            COMMAND_INBOX,
            submit: (seq, payload) =>
                WORLD.submitLocal(seq, payload, (...args) => INPUT.submit(...args)),
            deliver: () => fromClient(QUEUED_INPUTS.shift()),
            state: () => [hp, dashes],
        };
    }
    function frame() {
        for (const FN of READY.splice(0)) {
            FN();
        }
        for (const PERSON of [ALICE, BOB]) {
            CONTROLLER.advanceFrame({ now, replica: PERSON.WORLD });
        }
    }
    const ALICE = createPlayer('a');
    const BOB = createPlayer('b');
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(9), 3), 'accepted');
    assert.equal(HOST.reserve('b', 1, Uint8Array.of(9), 2), 'tick-order');
    assert.equal(HOST.reserve('b', 1, Uint8Array.of(9), 4), 'too-far');
    assert.equal(HOST.reserve('spectator', 1, Uint8Array.of(9), 0), 'inactive');
    const WIDE_SEQUENCE = Number.MAX_SAFE_INTEGER;
    assert(ALICE.submit(1, Uint8Array.of(1)));
    assert(ALICE.submit(WIDE_SEQUENCE, Uint8Array.of(8)));
    frame();
    assert.deepEqual(ALICE.state(), [100, 1]);
    assert.deepEqual(BOB.state(), [70, 0]);
    ALICE.deliver();
    const FIRST_ROW = RESERVED.shift();
    const COMPACT = encodeRegionCommands(GROUP.epoch, [FIRST_ROW]);
    assert.equal(COMPACT[0], REGION_COMMAND_FRAME);
    ALICE.deliver();
    const SECOND_ROW = RESERVED.shift();
    const WIDE = encodeRegionCommands(GROUP.epoch, [SECOND_ROW]);
    assert.equal(WIDE[0], REGION_WIDE_COMMAND_FRAME);
    assert.deepEqual(
        [FIRST_ROW, SECOND_ROW].map(({ tick, order, playerIndex, sequence }) => [
            tick,
            order,
            playerIndex,
            sequence,
        ]),
        [
            [0, 0, HOST.playerIndex('a'), 1],
            [0, 1, HOST.playerIndex('a'), WIDE_SEQUENCE],
        ],
    );
    for (const { WORLD, COMMAND_INBOX } of [ALICE, BOB]) {
        assert(COMMAND_INBOX.receive(COMPACT));
        assert(COMMAND_INBOX.receive(WIDE));
        assert.equal(WORLD.replica.sealedThrough, 0);
    }
    now = 5;
    frame();
    assert.deepEqual(BOB.state(), [70, 0]);

    // The observer owns a payload copy. Final journal bytes still contain the accepted inputs.
    SECOND_ROW.payload[0] = 99;
    const {
        packet: FIRST,
        bytes: FULL_BATCH,
        failedPlayers: FAILED,
    } = RELAY.publish(1, { broadcast: false });
    assert.equal(READY.length, 0);
    assert.equal(FULL_BATCH instanceof Uint8Array, true);
    assert.deepEqual(FAILED, []);
    assert.deepEqual(
        FIRST.commands.map(({ tick, playerId, sequence, payload }) => [
            tick,
            playerId,
            sequence,
            payload[0],
        ]),
        [
            [0, 'a', 1, 1],
            [0, 'a', WIDE_SEQUENCE, 8],
        ],
    );
    const SEAL = encodeRegionCommandSeal(
        GROUP.epoch,
        FIRST.fromTick,
        FIRST.toTick,
        FIRST.commands.length,
    );
    for (const { COMMAND_INBOX } of [ALICE, BOB]) {
        assert(COMMAND_INBOX.receive(SEAL));
    }
    frame();
    assert.equal(ALICE.EVENTS.length, 0);
    assert.equal(BOB.EVENTS.filter(({ type }) => type === 'rollback').length, 1);
    assert.deepEqual(ALICE.RECEIPTS, [
        { sequence: 1, tick: 0, status: 'accepted' },
        { sequence: WIDE_SEQUENCE, tick: 0, status: 'accepted' },
    ]);
    assert.deepEqual(ALICE.state(), [100, 1]);
    assert.deepEqual(BOB.state(), [100, 1]);

    const LATE_SEQUENCE = 1;
    assert(BOB.submit(LATE_SEQUENCE, Uint8Array.of(1)));
    now = 50;
    frame();
    assert.deepEqual(BOB.state(), [100, 2]);
    // A late request cannot be re-timed or reopen its old seal.
    assert.deepEqual(RELAY.publish(2).packet.commands, []);
    BOB.deliver();
    now = 55;
    frame();
    assert.deepEqual(BOB.RECEIPTS, [{ sequence: LATE_SEQUENCE, tick: 1, status: 'late' }]);
    assert.equal(RESERVED.length, 0);
    assert.deepEqual(ALICE.state(), [70, 1]);
    assert.deepEqual(BOB.state(), [70, 1]);
    assert.deepEqual(ALICE.WORLD.saveConfirmed(), { tick: 2, bytes: Uint8Array.of(70, 1) });
    assert.deepEqual(ALICE.WORLD.saveConfirmed(), BOB.WORLD.saveConfirmed());
    assert.deepEqual(
        RELAY.publish(4).packet.commands.map(({ tick, playerId }) => [tick, playerId]),
        [[3, 'b']],
    );
    RELAY.close();
    console.log(
        'Region reservations: ordered early frames, exact seals, late edge rollback and wide sequence continuity PASS',
    );
}

// Accepted rows arriving after prediction can fill an already scheduled replay, without scheduling a replay themselves.
{
    const GROUP = {
        id: 'accepted-replay',
        epoch: 1,
        hostId: 'relay',
        hostKind: 'server',
        players: ['a', 'b'],
    };
    const CONTROLLER = new MultiplayerController({
        protocol: 'accepted-replay-1',
        topology: 'star-command',
        tickRate: 30,
        inputLimits: { reservationWindowTicks: 6 },
        rollback: { windowTicks: 6, reservationLeadTicks: 0 },
    });
    const HOST = CONTROLLER.createHost({ group: GROUP });
    function makePlayer() {
        let value = 0;
        const REWINDS = [];
        const REWARDS = [];
        const WORLD = CONTROLLER.createRollbackReplica({
            group: GROUP,
            localPlayerId: 'a',
            adapter: {
                save: () => Uint8Array.of(value >>> 8, value & 255),
                load: ([hi, lo]) => {
                    value = (hi << 8) | lo;
                },
                step({ commands }) {
                    for (const COMMAND of commands) {
                        value = 10 * value + COMMAND.payload[0];
                    }
                },
            },
            onEvent(event) {
                if (event.type === 'rollback') {
                    REWINDS.push(event.from);
                }
            },
            onConfirmed({ tick, commands }) {
                if (tick === 1 && commands.some((command) => command.playerId === 'b')) {
                    REWARDS.push(tick);
                }
            },
        });
        return { WORLD, REWINDS, REWARDS, value: () => value };
    }
    const BASELINE = makePlayer();
    const CANDIDATE = makePlayer();
    const INBOX = createRegionCommandInbox({
        replica: CANDIDATE.WORLD.replica,
        onCommand(command) {
            assert(CANDIDATE.WORLD.receiveAcceptedCommand(command));
        },
    });
    const PLAYERS = [BASELINE, CANDIDATE];
    const FRAME = (now) => {
        for (const { WORLD } of PLAYERS) {
            CONTROLLER.advanceFrame({ now, replica: WORLD });
        }
    };
    FRAME(0);
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(4), 0), 'accepted');
    assert.equal(HOST.reserve('b', 1, Uint8Array.of(5), 1), 'accepted');
    assert(
        CANDIDATE.WORLD.submitLocal(
            0,
            Uint8Array.of(2),
            (...args) => HOST.reserve('a', ...args) === 'accepted',
        ),
    );
    assert(
        BASELINE.WORLD.submitLocal(0, Uint8Array.of(2), (_sequence, _payload, tick) => tick === 1),
    );
    FRAME(34);
    assert.equal(CANDIDATE.WORLD.tick, 2);
    assert.equal(CANDIDATE.value(), 2);
    assert(
        INBOX.receive(
            encodeRegionCommands(GROUP.epoch, [
                {
                    tick: 1,
                    order: 0,
                    playerIndex: HOST.playerIndex('b'),
                    sequence: 1,
                    payload: Uint8Array.of(5),
                },
                {
                    tick: 1,
                    order: 1,
                    playerIndex: HOST.playerIndex('a'),
                    sequence: 0,
                    payload: Uint8Array.of(2),
                },
            ]),
        ),
    );
    FRAME(35);
    assert.equal(CANDIDATE.WORLD.tick, 2);
    assert.equal(CANDIDATE.value(), 2);
    assert.deepEqual(CANDIDATE.REWINDS, []);
    assert.deepEqual(CANDIDATE.REWARDS, []);

    const FIRST = HOST.seal(1);
    for (const { WORLD } of PLAYERS) {
        assert(WORLD.replica.receive('relay', FIRST));
    }
    INBOX.discardThrough(1);
    FRAME(36);
    assert.deepEqual(CANDIDATE.REWINDS, [0]);
    assert.equal(CANDIDATE.value(), 452);
    assert.equal(BASELINE.value(), 42);
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), BASELINE.WORLD.saveConfirmed());
    assert.deepEqual(CANDIDATE.REWARDS, []);

    const SECOND = HOST.seal(2);
    assert(BASELINE.WORLD.replica.receive('relay', SECOND));
    assert(INBOX.receive(encodeRegionCommandSeal(GROUP.epoch, 1, 2, SECOND.commands.length)));
    FRAME(37);
    assert.deepEqual(CANDIDATE.REWINDS, [0]);
    assert.deepEqual(BASELINE.REWINDS, [0, 0]); // The second correction also starts at the shared anchor.
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), BASELINE.WORLD.saveConfirmed());
    assert.deepEqual(CANDIDATE.REWARDS, [1]);
    FRAME(38);
    assert.deepEqual(CANDIDATE.REWARDS, [1]);

    const INITIAL = {
        tick: 2,
        order: 0,
        playerIndex: HOST.playerIndex('b'),
        sequence: 2,
        payload: Uint8Array.of(6),
    };
    const LATER = { ...INITIAL, order: 1, sequence: 3, payload: Uint8Array.of(7) };
    assert.equal(HOST.reserve('b', INITIAL.sequence, INITIAL.payload, INITIAL.tick), 'accepted');
    assert(INBOX.receive(encodeRegionCommands(GROUP.epoch, [INITIAL])));
    FRAME(39);
    assert.equal(CANDIDATE.WORLD.tick, 2);
    FRAME(70);
    assert.equal(CANDIDATE.value(), 4526);
    assert.equal(HOST.reserve('b', LATER.sequence, LATER.payload, LATER.tick), 'accepted');
    assert(INBOX.receive(encodeRegionCommands(GROUP.epoch, [LATER])));
    FRAME(71);
    assert.equal(CANDIDATE.value(), 4526);
    assert.deepEqual(CANDIDATE.REWINDS, [0]);

    // Appending a late row must not change the earlier execution's recorded command list.
    const THIRD = HOST.seal(3);
    assert(BASELINE.WORLD.replica.receive('relay', THIRD));
    assert(INBOX.receive(encodeRegionCommandSeal(GROUP.epoch, 2, 3, THIRD.commands.length)));
    FRAME(72);
    assert.deepEqual(CANDIDATE.REWINDS, [0, 0]);
    assert.equal(CANDIDATE.value(), 45267);
    assert.equal(CANDIDATE.WORLD.saveConfirmed().tick, 3);
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), BASELINE.WORLD.saveConfirmed());
    assert.deepEqual(CANDIDATE.REWARDS, [1]);
    console.log(
        'Region reservations: early hints improve existing replay without advancing authority or duplicating rewards PASS',
    );
}

// Mirror bytes become available between two steps of the existing synchronous replay.
{
    const GROUP = {
        id: 'polled-replay',
        epoch: 1,
        hostId: 'relay',
        hostKind: 'server',
        players: ['a', 'b'],
    };
    const CONTROLLER = new MultiplayerController({
        protocol: 'polled-replay-1',
        topology: 'star-command',
        tickRate: 30,
        rollback: { windowTicks: 6, reservationLeadTicks: 0 },
        inputLimits: { reservationWindowTicks: 6 },
    });
    const HOST = CONTROLLER.createHost({ group: GROUP });
    const WIDE_SEQUENCE = Number.MAX_SAFE_INTEGER - 1;
    const ROWS = [
        {
            tick: 2,
            playerIndex: HOST.playerIndex('b'),
            order: 0,
            sequence: WIDE_SEQUENCE,
            payload: Uint8Array.of(5),
        },
        {
            tick: 2,
            playerIndex: HOST.playerIndex('a'),
            order: 1,
            sequence: 0,
            payload: Uint8Array.of(2),
        },
        {
            tick: 3,
            playerIndex: HOST.playerIndex('b'),
            order: 0,
            sequence: WIDE_SEQUENCE + 1,
            payload: Uint8Array.of(6),
        },
    ];
    const FUTURE = encodeRegionCommands(GROUP.epoch, ROWS);
    const GAP = encodeRegionCommands(GROUP.epoch, [ROWS[1]]);
    const SEALED_COMMAND = encodeRegionCommands(GROUP.epoch, [
        {
            tick: 0,
            playerIndex: HOST.playerIndex('b'),
            order: 0,
            sequence: 0,
            payload: Uint8Array.of(4),
        },
    ]);
    const SEAL = encodeRegionCommandSeal(GROUP.epoch, 1, 4, ROWS.length);
    const INVALID = new Uint8Array(FUTURE.length + 1);
    INVALID.set(FUTURE);

    function makePlayer(polling) {
        let value = 0;
        let stableAccept;
        let polls = 0;
        const QUEUE = [];
        const REWINDS = [];
        const PROMOTIONS = [];
        const CONFIRMATIONS = [];
        const REWARDS = [];
        const WORLD = CONTROLLER.createRollbackReplica({
            group: GROUP,
            localPlayerId: 'a',
            pollAcceptedCommands: polling
                ? (accept) => {
                      polls++;
                      if (stableAccept) {
                          assert.equal(accept, stableAccept);
                      }
                      stableAccept = accept;
                      assert.equal(WORLD.confirmedBoundary, 1);
                      assert.throws(() => WORLD.receiveAcceptedCommand({}), /reentered/);
                      assert.equal(
                          INBOX.receiveCommands(SEAL, () => assert.fail('polled a seal')),
                          false,
                      );
                      assert.equal(
                          INBOX.receiveCommands(INVALID, () =>
                              assert.fail('polled a malformed frame'),
                          ),
                          false,
                      );
                      assert(
                          INBOX.receiveCommands(SEALED_COMMAND, () =>
                              assert.fail('polled a sealed row'),
                          ),
                      );
                      for (const BYTES of QUEUE.splice(0)) {
                          assert(INBOX.receiveCommands(BYTES, accept));
                      }
                  }
                : undefined,
            adapter: {
                save: () => Uint8Array.of(value >>> 8, value & 255),
                load([hi, lo]) {
                    value = (hi << 8) | lo;
                },
                step({ tick, commands, resimulating }) {
                    if (polling && resimulating && tick === 1) {
                        QUEUE.push(GAP, FUTURE);
                    }
                    for (const { payload: PAYLOAD } of commands) {
                        value = value * 10 + PAYLOAD[0];
                    }
                },
            },
            onEvent(event) {
                if (event.type === 'rollback') {
                    REWINDS.push(event.from);
                } else if (event.type === 'snapshot-promoted') {
                    PROMOTIONS.push(event.tick);
                }
            },
            onConfirmed({ tick, commands }) {
                CONFIRMATIONS.push(tick);
                if (tick === 2 && commands.some(({ sequence }) => sequence === WIDE_SEQUENCE)) {
                    REWARDS.push(tick);
                }
            },
        });
        const INBOX = createRegionCommandInbox({
            replica: WORLD.replica,
            onCommand: (command) => WORLD.receiveAcceptedCommand(command),
        });
        return {
            WORLD,
            INBOX,
            REWINDS,
            PROMOTIONS,
            CONFIRMATIONS,
            REWARDS,
            value: () => value,
            polls: () => polls,
            acceptOutsidePoll: () =>
                stableAccept({ tick: 4, sequence: 2, playerId: 'a', payload: Uint8Array.of(8) }),
        };
    }

    const BASELINE = makePlayer(false);
    const CANDIDATE = makePlayer(true);
    const FRAME = (now) => {
        for (const { WORLD } of [BASELINE, CANDIDATE]) {
            CONTROLLER.advanceFrame({ now, replica: WORLD });
        }
    };
    FRAME(0);
    FRAME(34);
    assert.equal(HOST.reserve('b', 0, Uint8Array.of(4), 0), 'accepted');
    assert.equal(HOST.reserve('b', WIDE_SEQUENCE, Uint8Array.of(5), 2), 'accepted');
    assert.equal(HOST.reserve('b', WIDE_SEQUENCE + 1, Uint8Array.of(6), 3), 'accepted');
    assert(
        CANDIDATE.WORLD.submitLocal(
            0,
            Uint8Array.of(2),
            (...args) => HOST.reserve('a', ...args) === 'accepted',
        ),
    );
    assert(
        BASELINE.WORLD.submitLocal(0, Uint8Array.of(2), (_sequence, _payload, tick) => tick === 2),
    );
    FRAME(68);
    FRAME(102);
    assert.equal(CANDIDATE.polls(), 0);
    assert.equal(CANDIDATE.value(), BASELINE.value());

    const FIRST = HOST.seal(1);
    for (const { WORLD } of [BASELINE, CANDIDATE]) {
        assert(WORLD.replica.receive('relay', FIRST));
    }
    FRAME(104);
    assert.equal(CANDIDATE.polls(), 3);
    assert.equal(CANDIDATE.acceptOutsidePoll(), false);
    assert.equal(CANDIDATE.value(), 4526);
    assert.equal(BASELINE.value(), 42);
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), BASELINE.WORLD.saveConfirmed());
    assert.deepEqual(CANDIDATE.REWINDS, [0]);
    assert.deepEqual(CANDIDATE.CONFIRMATIONS, [0]);
    assert.deepEqual(CANDIDATE.REWARDS, []);

    const LAST = HOST.seal(4);
    assert.equal(LAST.commands.length, ROWS.length);
    for (const { INBOX } of [BASELINE, CANDIDATE]) {
        assert(INBOX.receive(FUTURE));
        assert(INBOX.receive(SEAL));
    }
    FRAME(106);
    assert.deepEqual(BASELINE.REWINDS, [0, 0]);
    assert.deepEqual(CANDIDATE.REWINDS, [0]);
    // The first correction invalidated boundary 3. Matching seals cannot recreate it by rewinding.
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), { tick: 0, bytes: Uint8Array.of(0, 0) });
    assert.deepEqual(BASELINE.WORLD.saveConfirmed(), {
        tick: 3,
        bytes: Uint8Array.of(452 >>> 8, 452 & 255),
    });
    assert.equal(CANDIDATE.WORLD.confirmedBoundary, 4);
    assert.equal(CANDIDATE.value(), 4526);
    assert.equal(BASELINE.value(), CANDIDATE.value());
    assert.deepEqual(CANDIDATE.CONFIRMATIONS, [0, 1, 2, 3]);
    assert.deepEqual(CANDIDATE.REWARDS, [2]);
    assert.deepEqual(BASELINE.REWARDS, [2]);
    // Both peers can promote the next forward candidate, without duplicating the reward.
    FRAME(140);
    FRAME(175);
    const NEXT = HOST.seal(6);
    for (const { WORLD } of [BASELINE, CANDIDATE]) {
        assert.equal(WORLD.tick, 6);
        assert(WORLD.replica.receive('relay', NEXT));
    }
    FRAME(176);
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), {
        tick: 6,
        bytes: Uint8Array.of(4526 >>> 8, 4526 & 255),
    });
    assert.deepEqual(CANDIDATE.WORLD.saveConfirmed(), BASELINE.WORLD.saveConfirmed());
    assert.deepEqual(CANDIDATE.REWINDS, [0]);
    assert.deepEqual(CANDIDATE.PROMOTIONS, [6]);
    assert.deepEqual(BASELINE.PROMOTIONS, [6]);
    assert.deepEqual(CANDIDATE.REWARDS, [2]);
    console.log(
        'Region reservations: synchronous replay reads an ordered mirror without double buffering or confirming it PASS',
    );
}

// An accepted input reaches two peers before its tick closes; subsequent empty ticks still close.
for (const [TICK_RATE, INPUT_RELAY_HZ] of [
    [20, 40],
    [30, 60],
]) {
    const CLOCK = createStarRelayClock({ tickRate: TICK_RATE });
    assert.equal(CLOCK.sealHz, TICK_RATE);
    assert.equal(CLOCK.inputRelayHz, INPUT_RELAY_HZ);
    assert.equal(CLOCK.tickMs, 1000 / INPUT_RELAY_HZ);
    const GROUP = { ...group('star-clock', TICK_RATE, 'relay', ['a', 'b']), hostKind: 'server' };
    const OPTIONS = { reservationWindowTicks: 8 };
    const HOST = createRegionInputHost({ group: GROUP, options: OPTIONS });
    const WORLDS = [
        createWorld(GROUP, 0, { a: 0, b: 0 }, OPTIONS),
        createWorld(GROUP, 0, { a: 0, b: 0 }, OPTIONS),
    ];
    const INBOXES = WORLDS.map(({ replica }) => createRegionInbox({ replica }));
    const SEALS = [];
    const COMMANDS = [];
    const RELAY = createRegionInputRelay({
        host: HOST,
        onReservedCommand: (command) => COMMANDS.push(command),
    });
    let fromClient;
    const INPUT = createRegionInputClient({
        replica: WORLDS[0].replica,
        localPlayerId: 'a',
        transport: { send: (bytes) => (fromClient(bytes), true), subscribe: () => () => {} },
    });
    RELAY.attach('a', {
        send: () => true,
        subscribe(listener) {
            fromClient = listener;
            return () => {};
        },
    });
    const PULSE = CLOCK.createPulse({
        forwardInputs() {
            if (COMMANDS.length) {
                const BYTES = encodeRegionCommands(GROUP.epoch, COMMANDS.splice(0));
                for (const INBOX of INBOXES) {
                    assert(INBOX.receive(BYTES));
                }
            }
        },
        sealTick() {
            const { packet: PACKET } = RELAY.publish(HOST.nextTick + 1, { broadcast: false });
            SEALS.push([PACKET.toTick, PACKET.commands.length]);
            const BYTES = encodeRegionCommandSeal(
                GROUP.epoch,
                PACKET.fromTick,
                PACKET.toTick,
                PACKET.commands.length,
            );
            for (const INBOX of INBOXES) {
                assert(INBOX.receive(BYTES));
            }
        },
    });
    assert(INPUT.submit(1, Uint8Array.of(7), 0));
    assert.equal(COMMANDS.length, 1);
    PULSE();
    assert.equal(COMMANDS.length, 0, 'commands forward on the first half-tick');
    assert.equal(HOST.nextTick, 0, 'forwarding does not close the tick');
    assert.deepEqual(
        WORLDS.map(({ replica }) => replica.sealedThrough),
        [0, 0],
    );
    PULSE();
    assert.deepEqual(SEALS, [[1, 1]]);
    PULSE(5); // Delayed timer covers two more seals and one extra relay pulse.
    assert.deepEqual(SEALS, [
        [1, 1],
        [2, 0],
        [3, 0],
    ]);
    PULSE();
    assert.deepEqual(SEALS.at(-1), [4, 0]);
    for (const WORLD of WORLDS) {
        WORLD.replica.advance(4);
        assert.deepEqual(WORLD.state, { a: 11, b: 4 });
    }
}
console.log('Star relay cadence: 20/40 and 30/60, early input followed by one seal per tick PASS');
