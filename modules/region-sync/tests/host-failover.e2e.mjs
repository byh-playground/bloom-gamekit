import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    createRecoverableRegionInputHost,
    createRecoverableRegionInputOutbox,
    createRecoverableRegionInputReplica,
    selectRegionHostCandidates,
} from '../index.js';
import {
    createCloudflareRegionAuthorityRpc,
    createCloudflareRegionHostAuthority,
} from '../../game-server/adapters/cloudflare/index.js';
import { createRegionFailoverRoom } from '../../game-server/index.js';
import { createValueCodec } from '../../deterministic/value-codec.js';

function createAtomicStore() {
    let persisted = new Map();
    let pending = Promise.resolve();
    return {
        transaction(operation) {
            const RESULT = pending.then(async () => {
                const STAGING = new Map(persisted);
                const VALUE = await operation({
                    get: async (key) => structuredClone(STAGING.get(key)),
                    delete: async (key) => STAGING.delete(key),
                    put: async (key, entry) => {
                        STAGING.set(key, structuredClone(entry));
                    },
                });
                persisted = STAGING;
                return structuredClone(VALUE);
            });
            pending = RESULT.catch(() => {});
            return RESULT;
        },
    };
}

function digest(value) {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

async function play({ size, hasStandby, standbyFailsAfterPromotion = false }) {
    const PLAYERS = Array.from({ length: size }, (_, index) => 'player-' + index);
    const [FIRST, RESERVE, SURVIVOR, ...OTHERS] = PLAYERS;
    const STORE = createAtomicStore();
    let now = 1_000;
    const MAKE_CONTROL = () =>
        createCloudflareRegionHostAuthority(STORE, {
            clock: () => now,
            leaseMs: 450,
            reserveGraceMs: 150,
            fallbackHostId: 'worker',
        });
    let control = MAKE_CONTROL();
    const FIRST_AUTHORITY = await control.open({ id: 'same-room', hostId: FIRST, players: PLAYERS });
    const SELECTION = selectRegionHostCandidates({
        players: PLAYERS,
        reports: [FIRST, RESERVE].flatMap((from) =>
            PLAYERS.filter((to) => to !== from).map((to) => ({
                from,
                to,
                rttMs: from === FIRST ? 20 : 25,
                jitterMs: 1,
                sampledAtMs: now,
                ready: true,
            })),
        ),
        nowMs: now,
        incumbentId: FIRST,
    });
    assert.deepEqual(SELECTION, { hostId: FIRST, standbyId: RESERVE });
    assert(await control.setStandby(0, SELECTION.standbyId));

    const SNAPSHOTS = new Map();
    const SURVIVING_PLAYERS =
        hasStandby && !standbyFailsAfterPromotion ? [RESERVE, SURVIVOR, ...OTHERS] : [SURVIVOR, ...OTHERS];
    const REPLICAS = SURVIVING_PLAYERS.map((player) => {
        const WORLD = [];
        SNAPSHOTS.set(player, WORLD);
        return createRecoverableRegionInputReplica({
            roomId: 'same-room',
            tick: 0,
            readBatch: (tick) => control.readBatch(tick),
            step: ({ tick, commands }) => {
                assert.equal(WORLD.length, tick, 'a final tick may be processed exactly once');
                WORLD.push(commands.map(({ playerId, sequence, payload }) => [playerId, sequence, payload[0]]));
            },
        });
    });
    const DRAIN = async (ticks) => {
        await Promise.all(
            REPLICAS.map(async (replica) => {
                while (replica.tick < ticks) {
                    assert(await replica.readNext());
                }
            }),
        );
    };
    const HOST_AT = (authority, commit = (sender, packet) => control.commit(sender, packet)) =>
        createRecoverableRegionInputHost({ authority, commit, options: { inputDelayTicks: 0 } });
    let lostAck = true;
    const PRIMARY = HOST_AT(FIRST_AUTHORITY, async (sender, packet) => {
        const RESULT = await control.commit(sender, packet);
        if (lostAck) {
            lostAck = false;
            throw new Error('ACK dropped after durable commit');
        }
        return RESULT;
    });

    assert.equal(PRIMARY.submit(SURVIVOR, 7, Uint8Array.of(9)), 0);
    await assert.rejects(PRIMARY.flush(1), /ACK dropped/);
    assert.equal(PRIMARY.confirmedNextTick, 0);
    assert.equal(PRIMARY.hasPendingSeal, true);
    const [PACKET_A, PACKET_B] = await Promise.all([PRIMARY.flush(1), PRIMARY.flush(1)]);
    assert.equal(PACKET_A, PACKET_B, 'concurrent writes must share the pending commit');
    if (hasStandby) {
        await DRAIN(1);
    }
    // A survivor's local action predicts immediately with its stable input id.
    // The primary sees the provisional command but dies before storing it.
    now += 40;
    const PREDICTED = [];
    const OUTBOX = createRecoverableRegionInputOutbox({
        roomId: 'same-room',
        localPlayerId: SURVIVOR,
        predict: (sequence, bytes) => PREDICTED.push([sequence, bytes[0]]),
    });
    const BEFORE_LOSS = await control.state();
    assert(
        OUTBOX.bind(BEFORE_LOSS, ({ playerId, sequence, payload }) => {
            assert.equal(PREDICTED.length, 1, 'prediction runs before network send');
            return PRIMARY.submit(playerId, sequence, payload) !== false;
        }),
    );
    assert.equal(OUTBOX.submit(Uint8Array.of(3)), 8);
    assert.deepEqual(PREDICTED, [[8, 3]]);
    OUTBOX.pause();
    assert.equal((await control.recover(0, { standbyReadyId: RESERVE })).status, 'active');
    PRIMARY.dispose();

    // Simulate eviction of the control process too. Only its durable journal survives.
    control = MAKE_CONTROL();
    now = 1_450;
    let recovered;
    if (hasStandby) {
        assert.equal((await control.recover(0, { standbyReadyId: SURVIVOR })).status, 'waiting');
        const CONTENDERS = await Promise.all([
            control.recover(0, { standbyReadyId: RESERVE }),
            control.recover(0, { standbyReadyId: RESERVE }),
        ]);
        assert.deepEqual(
            CONTENDERS.map(({ status }) => status),
            ['promoted', 'current'],
        );
        recovered = CONTENDERS[0];
        assert.equal(recovered.group.hostId, RESERVE);
        if (standbyFailsAfterPromotion) {
            now += 450;
            recovered = await control.recover(1);
            assert.equal(recovered.group.hostId, 'worker');
        }
    } else {
        assert.equal((await control.recover(0)).status, 'waiting');
        now += 150;
        recovered = await control.recover(0);
        assert.equal(recovered.group.hostId, 'worker');
    }
    assert.equal(recovered.group.id, 'same-room');
    assert.equal(recovered.nextTick, 1);
    assert.equal(recovered.group.epoch, standbyFailsAfterPromotion ? 2 : 1);

    // An old writer cannot claim a new epoch by changing its packet header.
    assert.deepEqual(await control.commit(FIRST, { ...PACKET_A, epoch: recovered.group.epoch }), { status: 'fenced' });
    assert.deepEqual(await control.commit(FIRST, PACKET_A), { status: 'fenced' });

    const NEXT_HOST = HOST_AT(recovered);
    assert.equal(NEXT_HOST.submit(SURVIVOR, 7, Uint8Array.of(9)), false, 'confirmed input retry cannot run twice');
    assert(
        OUTBOX.bind(recovered, ({ playerId, sequence, payload }) => {
            assert.equal(
                NEXT_HOST.submit(playerId, sequence, payload),
                1,
                'unconfirmed input retries at the durable cursor',
            );
            return true;
        }),
    );
    assert.equal((await NEXT_HOST.flush(2)).fromTick, 1);
    OUTBOX.confirmThrough(recovered.group.epoch, 8);
    assert.equal(OUTBOX.pendingCount, 0);
    assert.deepEqual(PREDICTED, [[8, 3]], 'resend never calls local prediction twice');
    assert.equal((await NEXT_HOST.flush(3)).fromTick, 2);
    await DRAIN(3);
    assert(REPLICAS.every((replica) => replica.epoch === recovered.group.epoch));
    assert.equal(new Set([...SNAPSHOTS.values()].map(digest)).size, 1);
    for (const SNAPSHOT of SNAPSHOTS.values()) {
        assert.deepEqual(SNAPSHOT, [[[SURVIVOR, 7, 9]], [[SURVIVOR, 8, 3]], []]);
    }
    // An old authority cannot replace a checkpoint. A catch-up reader cannot
    // mistake a pruned range for an empty tick, even across a control process restart.
    assert.equal((await control.installCheckpoint(0, 2, Uint8Array.of(44))).status, 'fenced');
    assert.equal(
        (await control.installCheckpoint(recovered.group.epoch, 4, Uint8Array.of(44))).status,
        'not-a-confirmed-boundary',
    );
    assert.equal((await control.installCheckpoint(recovered.group.epoch, 2, Uint8Array.of(44))).status, 'checkpointed');
    assert.equal((await control.installCheckpoint(recovered.group.epoch, 2, Uint8Array.of(45))).status, 'conflict');
    assert.deepEqual(await control.pruneBatches(recovered.group.epoch, 0, 1), { deleted: 0, more: false });
    assert(await control.readBatch(0), 'writer ACK not yet observed, do not prune');
    assert.deepEqual(await control.pruneBatches(recovered.group.epoch, 2, 1), { deleted: 1, more: true });
    control = MAKE_CONTROL();
    assert.deepEqual(await control.pruneBatches(recovered.group.epoch, 2, 1), { deleted: 1, more: false });
    assert.equal(await control.readBatch(0), undefined);
    assert.deepEqual(await control.readCatchUp(0), {
        status: 'checkpoint-required',
        checkpoint: { groupId: 'same-room', tick: 2, bytes: Uint8Array.of(44) },
    });
    assert.equal((await control.readCatchUp(2)).packet.fromTick, 2);
    assert.deepEqual(await control.readCatchUp(3), { status: 'caught-up' });
    return { size, recovery: recovered.group.hostKind, replicas: REPLICAS.length, elapsedModelMs: now - 1_000 };
}

async function verifyAdmittedFallback() {
    let now = 10;
    const AUTHORITY = createCloudflareRegionHostAuthority(createAtomicStore(), {
        clock: () => now,
        leaseMs: 400,
        reserveGraceMs: 100,
        fallbackHostId: 'worker',
    });
    const PLAYERS = ['main', 'reserve', 'other', 'player'];
    await AUTHORITY.open({ id: 'rpc-room', hostId: 'main', players: PLAYERS });
    const CANDIDATES = PLAYERS.flatMap((from) =>
        PLAYERS.filter((to) => from !== to).map((to) => ({
            from,
            to,
            rttMs: from === 'reserve' ? 5 : 75,
            jitterMs: 0,
            sampledAtMs: 10,
            ready: true,
        })),
    );
    const PUBLISHED = [];
    const STANDBY = [];
    const ROOM = createRegionFailoverRoom({
        authority: AUTHORITY,
        clock: () => now,
        readRoutes: () => CANDIDATES,
        isWarm: () => false,
        inputOptions: { inputDelayTicks: 0 },
        onCommitted: (packet) => PUBLISHED.push(packet),
        onStandby: ({ standbyId }) => STANDBY.push(standbyId),
    });
    const INITIAL = await ROOM.reconcile();
    assert.equal(INITIAL.group.hostId, 'main', 'better healthy candidate never preempts the active host');
    assert.deepEqual(STANDBY, ['reserve']);
    const WORKER_PUSHES = [];
    const RPC = createCloudflareRegionAuthorityRpc({
        authority: AUTHORITY,
        publishCommitted: (record) => WORKER_PUSHES.push(record),
        admit(request) {
            const ID = request.headers.get('x-test-player');
            return ['player', 'main'].includes(ID) ? { roomId: 'rpc-room', playerId: ID } : null;
        },
        receiveFallbackInput: (playerId, packet) => ROOM.receiveFallbackInput(playerId, packet),
    });
    const CODEC = createValueCodec({ maxBytes: 8192, maxDepth: 16, maxEntries: 1024 });
    const CALL = async (id, envelope) => {
        const RESPONSE = await RPC(
            new Request('https://test.invalid/authority', {
                method: 'POST',
                headers: { 'content-type': 'application/octet-stream', 'x-test-player': id },
                body: CODEC.encode(envelope),
            }),
        );
        return [RESPONSE.status, RESPONSE.ok ? CODEC.decode(new Uint8Array(await RESPONSE.arrayBuffer())) : null];
    };
    assert.deepEqual(await CALL('unadmitted', ['state']), [403, null]);
    assert.deepEqual(await CALL('player', ['recover', 0]), [400, null]);
    assert.deepEqual(await CALL('player', ['commit', {}]), [403, null]);
    const BEFORE_LOSS = {
        version: 1,
        groupId: 'rpc-room',
        epoch: 0,
        fromTick: 0,
        toTick: 1,
        commands: [],
    };
    const [HOST_ACK, HOST_RETRY] = await Promise.all([
        CALL('main', ['commit', BEFORE_LOSS]),
        CALL('main', ['commit', BEFORE_LOSS]),
    ]);
    assert.deepEqual(HOST_ACK, HOST_RETRY);
    assert.equal(HOST_ACK[1].status, 'committed');
    assert.equal(WORKER_PUSHES.length, 1, 'an idempotent acknowledgement retry does not re-emit');
    assert.deepEqual(WORKER_PUSHES[0].packet, BEFORE_LOSS);
    now = 511;
    const PROMOTED = await ROOM.reconcile();
    assert.equal(PROMOTED.group.hostKind, 'server');
    assert.deepEqual(await CALL('player', ['input', { groupId: 'rpc-room', epoch: 0 }]), [200, { status: 'fenced' }]);
    const COMMAND = {
        version: 1,
        groupId: 'rpc-room',
        epoch: PROMOTED.group.epoch,
        playerId: 'main', // Untrusted payload identity must not control the real action.
        sequence: 0,
        payload: Uint8Array.of(4),
    };
    assert.deepEqual(await CALL('player', ['input', COMMAND]), [200, { status: 'received', accepted: 1 }]);
    const SEALED = await ROOM.sealDue(1);
    assert.equal(SEALED.commands[0].playerId, 'player');
    assert.equal(PUBLISHED.length, 1);
    assert.equal((await CALL('player', ['read', 1]))[1].packet.commands[0].payload[0], 4);
    ROOM.dispose();
}

async function verifyPushAndCatchUpAgree() {
    const AUTHORITY = createCloudflareRegionHostAuthority(createAtomicStore(), {
        clock: () => 100,
        leaseMs: 550,
        reserveGraceMs: 200,
        fallbackHostId: 'worker',
    });
    const ASSIGNMENT = await AUTHORITY.open({ id: 'push-room', hostId: 'main', players: ['main', 'reserve'] });
    const HOST = createRecoverableRegionInputHost({
        authority: ASSIGNMENT,
        commit: (sender, packet) => AUTHORITY.commit(sender, packet),
        options: { inputDelayTicks: 0 },
    });
    let release;
    let waitForRead = true;
    const WORLD = [];
    const REPLICA = createRecoverableRegionInputReplica({
        roomId: 'push-room',
        tick: 0,
        step: ({ tick }) => WORLD.push(tick),
        readBatch: async (tick) => {
            const RECORD = await AUTHORITY.readBatch(tick);
            if (waitForRead) {
                waitForRead = false;
                await new Promise((resolve) => {
                    release = resolve;
                });
            }
            return RECORD;
        },
    });
    await HOST.flush(1);
    await HOST.flush(2);
    const [FIRST, SECOND] = await Promise.all([AUTHORITY.readBatch(0), AUTHORITY.readBatch(1)]);
    assert.deepEqual(REPLICA.receiveCommitted(SECOND), { status: 'gap', applied: 0, nextTick: 0 });
    assert.deepEqual(WORLD, []);
    const IN_FLIGHT = REPLICA.readNext();
    while (!release) {
        await Promise.resolve();
    }
    assert.deepEqual(REPLICA.receiveCommitted(FIRST), { status: 'applied', applied: 1, nextTick: 1 });
    release();
    assert.equal(await IN_FLIGHT, 0);
    assert.equal((await AUTHORITY.commit('main', FIRST.packet)).record, undefined);
    assert.equal(await REPLICA.readNext(), 1);
    assert.deepEqual(REPLICA.receiveCommitted(SECOND), { status: 'duplicate', applied: 0, nextTick: 2 });
    assert.deepEqual(WORLD, [0, 1]);
    const RANGE = await HOST.flush(5);
    const INTERIOR = await AUTHORITY.readCatchUp(4);
    assert.equal(INTERIOR.status, 'batch');
    assert.deepEqual(INTERIOR.packet, RANGE);
    assert.deepEqual(await AUTHORITY.readCatchUp(5), { status: 'caught-up' });
}

async function verifyAdmissionDuringAnUnacknowledgedSeal() {
    const GROUP = { id: 'pending-seal', epoch: 0, hostKind: 'player', hostId: 'a', players: ['a'] };
    let resolveCommit;
    const HOST = createRecoverableRegionInputHost({
        authority: { group: GROUP, nextTick: 0, sequences: [] },
        commit: (_sender, proposal) =>
            new Promise((resolve) => {
                resolveCommit = () => resolve({ status: 'committed', receipt: { ...proposal } });
            }),
        options: { inputDelayTicks: 0 },
    });
    const ACTIVE = HOST.flush(7);
    await Promise.resolve();
    assert.equal(HOST.importAdmissions([{ playerId: 'b', tick: 2 }]), true);
    assert.equal(HOST.isPlayerActive('b', 2), false, 'no input is added to the sealed range');
    assert.equal(HOST.isPlayerActive('b', 7), true);
    resolveCommit();
    assert.deepEqual((await ACTIVE).commands, []);
    HOST.dispose();
}

async function verifyTrustedDisconnect({ reserve }) {
    let now = 10;
    const AUTHORITY = createCloudflareRegionHostAuthority(createAtomicStore(), {
        clock: () => now,
        leaseMs: 400,
        reserveGraceMs: 100,
        fallbackHostId: 'worker',
    });
    const CLOSED = new Set();
    await AUTHORITY.open({ id: 'trusted-close', hostId: 'main', players: ['main', 'reserve', 'other'] });
    const ROOM = createRegionFailoverRoom({
        authority: AUTHORITY,
        clock: () => now,
        readRoutes: () => [],
        isWarm: () => reserve === 'warm',
        isDisconnected: (id) => CLOSED.has(id),
    });
    assert.equal((await ROOM.reconcile()).standbyId, 'reserve');
    now = 40;
    assert.equal((await ROOM.reconcile()).group.epoch, 0);
    assert.equal((await AUTHORITY.recover(0, { disconnectedHostId: 'other' })).status, 'active');
    CLOSED.add('main');
    if (reserve === 'closed') {
        CLOSED.add('reserve');
    }
    const AFTER = await ROOM.reconcile();
    if (reserve === 'warming') {
        assert.equal(AFTER.group.epoch, 0);
        assert.equal((await AUTHORITY.state()).leaseUntilMs, 40);
        now = 135;
        assert.equal((await ROOM.reconcile()).group.epoch, 0);
        now = 141;
        assert.equal((await ROOM.reconcile()).group.hostId, 'worker');
    } else {
        assert.equal(AFTER.group.epoch, 1);
        assert.equal(AFTER.nextTick, 0);
        assert.equal(AFTER.group.hostId, reserve === 'warm' ? 'reserve' : 'worker');
    }
    ROOM.dispose();
}

for (const RESERVE of ['warm', 'warming', 'closed']) {
    await verifyTrustedDisconnect({ reserve: RESERVE });
}

async function verifyLivenessIsSeparateFromProgress() {
    let now = 0;
    const OPEN = async (progressTimeoutMs = 1200) => {
        now = 0;
        const AUTHORITY = createCloudflareRegionHostAuthority(createAtomicStore(), {
            clock: () => now,
            leaseMs: 550,
            progressTimeoutMs,
            reserveGraceMs: 200,
            fallbackHostId: 'worker',
        });
        await AUTHORITY.open({ id: 'liveness', hostId: 'a', players: ['a', 'b'] });
        await AUTHORITY.setStandby(0, 'b');
        return AUTHORITY;
    };
    const SEAL = (authority, fromTick) =>
        authority.commit('a', {
            version: 1,
            groupId: 'liveness',
            epoch: 0,
            fromTick,
            toTick: fromTick + 1,
            commands: [],
        });
    const BEAT = (authority, sequence, fields, sender = 'a') =>
        authority.renewLiveness(sender, { groupId: 'liveness', epoch: 0, sequence, observedTick: 0, ...fields });
    const HANDOFF = (authority, fields) => authority.recover(0, { standbyReadyId: 'b', ...fields });

    const BASELINE = await OPEN(550);
    assert.equal((await SEAL(BASELINE, 0)).status, 'committed');
    now = 300;
    assert.equal(await BEAT(BASELINE, 1), false);
    now = 550;
    assert.equal((await HANDOFF(BASELINE)).status, 'promoted');
    now = 587;
    assert.equal((await SEAL(BASELINE, 1)).status, 'fenced');

    const HEALTHY = await OPEN();
    assert.equal((await SEAL(HEALTHY, 0)).status, 'committed');
    now = 150;
    assert.equal(await BEAT(HEALTHY, 1), false, 'fresh commits need no extra durable write');
    now = 300;
    assert.equal(await BEAT(HEALTHY, 2), true);
    now = 550;
    assert.equal((await HANDOFF(HEALTHY)).status, 'active');
    now = 587;
    assert.equal((await SEAL(HEALTHY, 1)).status, 'committed');

    const STALLED = await OPEN();
    now = 300;
    assert.equal(await BEAT(STALLED, 2), true);
    now = 600;
    for (const FIELDS of [{ epoch: 1 }, { groupId: 'another' }, { observedTick: 1 }]) {
        assert.equal(await BEAT(STALLED, 3, FIELDS), false);
    }
    assert.equal(await BEAT(STALLED, 3, {}, 'b'), false);
    assert.equal(await BEAT(STALLED, 2), false);
    assert.equal(await BEAT(STALLED, 3), true);
    now = 900;
    await BEAT(STALLED, 4);
    assert.equal((await STALLED.state()).nextTick, 0);
    now = 1199;
    assert.equal((await HANDOFF(STALLED)).status, 'active');
    now = 1200;
    assert.equal(await BEAT(STALLED, 5), false);
    assert.equal((await HANDOFF(STALLED)).status, 'promoted', 'pulses cannot mask a stopped seal indefinitely');

    const CLOSED = await OPEN();
    now = 300;
    assert.equal(await BEAT(CLOSED, 1), true);
    now = 301;
    assert.equal((await HANDOFF(CLOSED, { disconnectedHostId: 'a' })).status, 'promoted');

    const SILENT = await OPEN();
    now = 300;
    assert.equal(await BEAT(SILENT, 1), true);
    now = 849;
    assert.equal((await HANDOFF(SILENT)).status, 'active');
    now = 850;
    assert.equal((await HANDOFF(SILENT)).status, 'promoted', 'a silent worker gets no implicit renewal');
}

await verifyLivenessIsSeparateFromProgress();

await verifyAdmissionDuringAnUnacknowledgedSeal();

await verifyPushAndCatchUpAgree();

await verifyAdmittedFallback();

const RESULTS = [
    await play({ size: 5, hasStandby: true }),
    await play({ size: 5, hasStandby: false }),
    await play({ size: 5, hasStandby: true, standbyFailsAfterPromotion: true }),
    await play({ size: 30, hasStandby: true }),
];
console.log('Region failover: deterministic journal/epoch test with virtual clock and injected transactional store');
for (const RESULT of RESULTS) {
    console.log(RESULT);
}
