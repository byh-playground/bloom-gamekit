import assert from 'node:assert/strict';
import {
    createRegionBatchJournal,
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

function createWorld(group, tick, initial) {
    const STATE = { ...initial };
    const REPLICA = createRegionInputReplica({
        group,
        tick,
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
console.log('Region input sync: independent worlds, merge, delayed peer, host change and split PASS');

const RECOVERY_HOST = createRegionInputHost({ group: A2, tick: 30, options: LIMITS });
const RECOVERY_REPLICA = createRegionInputReplica({ group: A2, tick: 30, options: LIMITS, step() {} });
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
const JOURNAL = createRegionBatchJournal({ group: LIVE_GROUP, maxTicks: 10, maxPackets: 8, maxBytes: 2048 });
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
console.log('Region live admission: observer snapshot and catch-up, continuous existing input, future activation PASS');
