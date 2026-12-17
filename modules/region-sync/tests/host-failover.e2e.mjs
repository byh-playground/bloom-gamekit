import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
    createRecoverableRegionInputHost,
    createRecoverableRegionInputOutbox,
    createRecoverableRegionInputReplica,
    selectRegionHostCandidates,
} from '../index.js';
import { createCloudflareRegionHostAuthority } from '../../game-server/adapters/cloudflare/index.js';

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
