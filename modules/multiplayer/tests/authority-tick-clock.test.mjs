import assert from 'node:assert/strict';
import test from 'node:test';
import { MultiplayerController, createAuthorityTickClock } from '../../../dist/multiplayer.js';

const GROUP = { id: 'authority-clock', epoch: 1, hostId: 'relay', hostKind: 'server', players: ['a', 'b'] };

test('clock uses local probe times, phase margin, RTT variation, inclusive caps, and age', () => {
    const CLOCK = createAuthorityTickClock({ tickRate: 20, reservationWindowTicks: 8, epoch: 1 });
    assert.equal(CLOCK.resolveTick({ lowerTick: 100, upperTick: 115 }, 1000), null);
    assert.equal(CLOCK.observe({ epoch: 1, tick: 100, sentAtMs: 1000, receivedAtMs: 1040 }), true);
    assert.equal(CLOCK.resolveTick({ lowerTick: 99, upperTick: 115 }, 1040), 101);
    assert.deepEqual(CLOCK.readEstimate(1040), {
        epoch: 1,
        sampledNextTick: 100,
        estimatedNextTick: 100.4,
        ageMs: 0,
        rttMs: 40,
        jitterMs: 0,
    });
    assert.equal(CLOCK.readEstimate(1541), null);
    assert.equal(CLOCK.resolveTick({ lowerTick: 106, upperTick: 106 }, 1040), 106);
    assert.equal(CLOCK.resolveTick({ lowerTick: 108, upperTick: 115 }, 1040), null);
    assert.equal(CLOCK.observe({ epoch: 1, tick: 104, sentAtMs: 1200, receivedAtMs: 1350 }), true);
    assert.equal(CLOCK.resolveTick({ lowerTick: 100, upperTick: 116 }, 1350), 108);
    assert.equal(CLOCK.resolveTick({ lowerTick: 100, upperTick: 107 }, 1350), null);
    assert.equal(CLOCK.resolveTick({ lowerTick: 100, upperTick: 115 }, 1851), null);
});
test('clock rejects uncorrelated epoch, reordered/rewound samples, and high RTT; epoch reset is explicit', () => {
    const CLOCK = createAuthorityTickClock({ tickRate: 20, reservationWindowTicks: 9, epoch: 2 });
    assert.equal(CLOCK.observe({ epoch: 2, tick: 800, sentAtMs: 12, receivedAtMs: 71 }), true);
    assert.equal(CLOCK.resolveTick({ lowerTick: 50, upperTick: 825 }, 71), 802);
    assert.equal(CLOCK.observe({ epoch: 3, tick: 801, sentAtMs: 24, receivedAtMs: 90 }), false);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 805, sentAtMs: 11, receivedAtMs: 80 }), false);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 799, sentAtMs: 26, receivedAtMs: 90 }), false);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 801, sentAtMs: 100, receivedAtMs: 505 }), false);
    assert.equal(CLOCK.reset(1), false);
    assert.equal(CLOCK.reset(3), true);
    assert.equal(CLOCK.resolveTick({ lowerTick: 50, upperTick: 825 }, 100), null);
    assert.equal(CLOCK.observe({ epoch: 2, tick: 800, sentAtMs: 105, receivedAtMs: 120 }), false);
    assert.equal(CLOCK.observe({ epoch: 3, tick: 801, sentAtMs: 105, receivedAtMs: 120 }), true);
    assert.equal(CLOCK.resolveTick({ lowerTick: 820, upperTick: 825 }, 120), null);
});
function createFixture(resolveReservationTick, resolvePredictionTarget) {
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
        localPlayerId: 'a',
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
    const SEND = (sequence, payload, tick) => tick === 2 && HOST.reserve('a', sequence, payload, tick) === 'accepted';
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

test('equal RTT does not prove phase under asymmetric legs; different monotonic origins and drift remain bounded', () => {
    const OPTIONS = { tickRate: 20, reservationWindowTicks: 12, epoch: 1 };
    const OUTBOUND_SLOW = createAuthorityTickClock(OPTIONS);
    const INBOUND_SLOW = createAuthorityTickClock(OPTIONS);
    const DIFFERENT_ORIGIN = createAuthorityTickClock(OPTIONS);
    // Same wall-clock 120ms RTT, host's tick sampled by the request handler.
    // 100ms outbound sampled tick 102; 20ms outbound sampled tick 100.
    assert.equal(OUTBOUND_SLOW.observe({ epoch: 1, tick: 102, sentAtMs: 0, receivedAtMs: 120 }), true);
    assert.equal(INBOUND_SLOW.observe({ epoch: 1, tick: 100, sentAtMs: 0, receivedAtMs: 120 }), true);
    assert.equal(DIFFERENT_ORIGIN.observe({ epoch: 1, tick: 100, sentAtMs: 8100, receivedAtMs: 8220 }), true);
    assert.equal(OUTBOUND_SLOW.readEstimate(120).estimatedNextTick, 103.2);
    assert.equal(INBOUND_SLOW.readEstimate(120).estimatedNextTick, 101.2);
    assert.equal(DIFFERENT_ORIGIN.readEstimate(8220).estimatedNextTick, 101.2);
    const DEMAND = { lowerTick: 101, upperTick: 105 };
    assert.equal(OUTBOUND_SLOW.resolveTick(DEMAND, 120), 105);
    assert.equal(INBOUND_SLOW.resolveTick(DEMAND, 120), 103);
    assert.equal(DIFFERENT_ORIGIN.resolveTick(DEMAND, 8220), 103);
    // A later observation anchors fresh host time even with shifted local origin and clock drift.
    assert.equal(DIFFERENT_ORIGIN.observe({ epoch: 1, tick: 104, sentAtMs: 8304, receivedAtMs: 8426.4 }), true);
    assert.equal(DIFFERENT_ORIGIN.readEstimate(8426.4).sampledNextTick, 104);
    assert.equal(DIFFERENT_ORIGIN.resolveTick({ lowerTick: 107, upperTick: 107 }, 8426.4), 107);
    assert.equal(DIFFERENT_ORIGIN.resolveTick({ lowerTick: 106, upperTick: 106 }, 8426.4), null);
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
