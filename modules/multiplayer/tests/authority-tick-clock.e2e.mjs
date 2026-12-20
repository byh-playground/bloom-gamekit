import assert from 'node:assert/strict';
import test from 'node:test';
import { MultiplayerController, createAuthorityTickClock } from '../../../dist/multiplayer.js';

const GROUP = {
    id: 'authority-clock',
    epoch: 1,
    hostId: 'relay',
    hostKind: 'server',
    players: ['a', 'b'],
};

function createFixture(resolveReservationTick, resolvePredictionTarget, localPlayerId = 'a') {
    const ONLINE = new MultiplayerController({
        protocol: 'test',
        tickRate: 20,
        topology: 'star-command',
        inputLimits: { reservationWindowTicks: 8 },
        rollback: { windowTicks: 4, reservationLeadTicks: 0 },
        playout: { maxSteps: 2 },
    });
    const HOST = ONLINE.createHost({ group: GROUP });
    const STATE = { value: 0 };
    const WORLD = ONLINE.createRollbackReplica({
        group: GROUP,
        localPlayerId,
        resolveReservationTick,
        resolvePredictionTarget,
        adapter: {
            save: () => Uint8Array.of(STATE.value),
            load: (bytes) => {
                STATE.value = bytes[0];
            },
            step({ tick, commands }) {
                for (const COMMAND of commands) {
                    STATE.value += 10 * tick + COMMAND.payload[0];
                }
            },
        },
    });
    return { ONLINE, HOST, WORLD, STATE };
}
test('one selected target is used for host acceptance and local prediction; sent sequence cannot be reused', () => {
    let selected = 2;
    const { ONLINE, HOST, WORLD, STATE } = createFixture(() => selected);
    const SEND = (sequence, payload, tick) =>
        tick === 2 && HOST.reserve('a', sequence, payload, tick) === 'accepted';
    assert.equal(WORLD.submitLocal(1, Uint8Array.of(7), SEND), true);
    selected = 1;
    let sends = 0;
    assert.equal(
        WORLD.submitLocal(2, Uint8Array.of(9), () => ++sends > 0),
        false,
    );
    assert.equal(sends, 0);
    assert.throws(() => WORLD.submitLocal(1, Uint8Array.of(9), SEND), /Invalid star rollback/);
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.equal(STATE.value, 0);
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(STATE.value, 27);
    WORLD.replica.receive('relay', HOST.seal(3));
    ONLINE.advanceFrame({ now: 150, replica: WORLD });
    ONLINE.advanceFrame({ now: 200, replica: WORLD });
    assert.equal(WORLD.confirmedBoundary, 3);
    assert.equal(STATE.value, 27);
});
test('out-of-budget or stale target never transmits; ordinary star default remains unchanged', () => {
    const { WORLD } = createFixture(({ upperTick }) => upperTick + 1);
    let sends = 0;
    assert.equal(
        WORLD.submitLocal(0, Uint8Array.of(1), () => ++sends > 0),
        false,
    );
    assert.equal(sends, 0);
    const STANDARD = createFixture(undefined);
    assert.equal(
        STANDARD.WORLD.submitLocal(0, Uint8Array.of(1), (_sequence, _payload, tick) => tick === 0),
        true,
    );
});

test('adaptive head catches up only within per-frame limits, never rewinds from clock, and does not block seals', () => {
    let target = null;
    const { ONLINE, HOST, WORLD, STATE } = createFixture(undefined, () => target);
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    assert.equal(WORLD.tick, 0);
    assert.equal(WORLD.primed, false);
    target = 99;
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.equal(WORLD.tick, 2);
    assert.equal(WORLD.primed, false);
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(WORLD.tick, 4);
    assert.equal(WORLD.primed, true);
    target = 1;
    ONLINE.advanceFrame({ now: 150, replica: WORLD });
    assert.equal(WORLD.tick, 4);
    target = null;
    assert.equal(HOST.reserve('a', 1, Uint8Array.of(7), 0), 'accepted');
    WORLD.replica.receive('relay', HOST.seal(2));
    ONLINE.advanceFrame({ now: 200, replica: WORLD });
    assert.equal(WORLD.confirmedBoundary, 2);
    assert.equal(STATE.value, 7);
    assert.equal(WORLD.primed, false);
});

test('a fresh forecast cannot hide a bounded already scheduled local input; a stale forecast can', () => {
    let target = 1;
    const { ONLINE, WORLD, STATE } = createFixture(
        () => 2,
        () => target,
    );
    assert.equal(
        WORLD.submitLocal(1, Uint8Array.of(7), (_sequence, _payload, tick) => tick === 2),
        true,
    );
    ONLINE.advanceFrame({ now: 0, replica: WORLD });
    assert.equal(WORLD.tick, 2);
    assert.equal(STATE.value, 0);
    target = null;
    ONLINE.advanceFrame({ now: 50, replica: WORLD });
    assert.equal(WORLD.tick, 2);
    assert.equal(STATE.value, 0);
    target = 2;
    ONLINE.advanceFrame({ now: 100, replica: WORLD });
    assert.equal(WORLD.tick, 3);
    assert.equal(STATE.value, 27);
});

test('host seal keeps adaptive and unmodified peers identical after a stale clock and a late prediction', () => {
    const CLOCK = createAuthorityTickClock({
        tickRate: 20,
        reservationWindowTicks: 8,
        maxSampleAgeMs: 75,
        epoch: GROUP.epoch,
    });
    let now = 0;
    const ADAPTIVE = createFixture(
        (limits) => CLOCK.resolveTick(limits, now),
        ({ nowMs }) => {
            const ESTIMATE = CLOCK.readEstimate(nowMs);
            return ESTIMATE && Math.floor(ESTIMATE.estimatedNextTick) + 3;
        },
    );
    const LEGACY = createFixture(undefined, undefined, 'b');
    const HOST = ADAPTIVE.HOST;
    const ADVANCE = () => {
        for (const PEER of [ADAPTIVE, LEGACY]) {
            PEER.ONLINE.advanceFrame({ now, replica: PEER.WORLD });
        }
    };
    const SEAL = (tick) => {
        const PACKET = HOST.seal(tick);
        for (const PEER of [ADAPTIVE, LEGACY]) {
            PEER.WORLD.replica.receive('relay', PACKET);
        }
    };

    assert.equal(CLOCK.observe({ epoch: 2, tick: 0, sentAtMs: 0, receivedAtMs: 20 }), false);
    ADVANCE();
    assert.equal(ADAPTIVE.WORLD.tick, 0);
    assert.equal(CLOCK.observe({ epoch: 1, tick: 0, sentAtMs: 0, receivedAtMs: 20 }), true);
    now = 20;
    assert.equal(
        ADAPTIVE.WORLD.submitLocal(1, Uint8Array.of(7), (sequence, payload, tick) => {
            assert.equal(tick, 1);
            return HOST.reserve('a', sequence, payload, tick) === 'accepted';
        }),
        true,
    );
    ADVANCE();
    assert.equal(ADAPTIVE.STATE.value, 17);
    assert.equal(LEGACY.STATE.value, 0);

    now = 150;
    assert.equal(CLOCK.readEstimate(now), null);
    assert.equal(
        ADAPTIVE.WORLD.submitLocal(2, Uint8Array.of(9), () =>
            assert.fail('stale clock must not send'),
        ),
        false,
    );
    assert.equal(HOST.reserve('b', 1, Uint8Array.of(3), 1), 'accepted');
    SEAL(2);
    ADVANCE();
    for (const PEER of [ADAPTIVE, LEGACY]) {
        assert.equal(PEER.WORLD.confirmedBoundary, 2);
        assert.deepEqual(PEER.WORLD.saveExactConfirmed(2)?.bytes, Uint8Array.of(30));
    }

    assert.equal(CLOCK.reset(2), true);
    assert.equal(CLOCK.observe({ epoch: 1, tick: 2, sentAtMs: 201, receivedAtMs: 221 }), false);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 2, sentAtMs: 201, receivedAtMs: 221 }), true);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 1, sentAtMs: 202, receivedAtMs: 222 }), false);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 2, sentAtMs: 300, receivedAtMs: 709 }), false);
});
