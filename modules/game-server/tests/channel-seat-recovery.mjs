import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createChannelSeats, restoreChannelSeats } from '../channel-pool.js';

function digest(source) {
    return createHash('sha256').update(source).digest('hex');
}

function crashFixture() {
    let at = 1000;
    let counter = 0;
    const OPTIONS = {
        capacity: 3,
        reservationMs: 800,
        reconnectMs: 500,
        now: () => at,
        token: () => 'key-' + ++counter,
    };
    const OLD = createChannelSeats(OPTIONS);
    const ACTIVE = OLD.reserve().ticket;
    const CONNECTION = OLD.claim(ACTIVE).connection;
    const HELD = OLD.reserve().ticket;
    const HELD_CONNECTION = OLD.claim(HELD).connection;
    assert.equal(OLD.disconnect(HELD, HELD_CONNECTION), true);
    const RESERVATION = OLD.reserve().ticket;
    at = 1200;
    const RAW = OLD.captureRecovery({ roomId: 'raid', epoch: 3 });
    const REQUEST = {
        roomId: 'raid',
        epoch: 3,
        nextEpoch: 4,
        cutoffAt: at,
        sha256: digest(RAW),
        options: OPTIONS,
    };
    return {
        active: ACTIVE,
        connection: CONNECTION,
        held: HELD,
        reservation: RESERVATION,
        raw: RAW,
        request: REQUEST,
        issued: () => counter,
        advance: (time) => {
            at = time;
        },
    };
}

test('fenced crash preserves occupancy and old tickets; only resume issues a fresh connection', async () => {
    const F = crashFixture();
    F.advance(1300);
    const ISSUED = F.issued();
    const SEATS = await restoreChannelSeats(F.raw, F.request);
    assert.equal(F.issued(), ISSUED);
    assert.equal(SEATS.size, 3);
    assert.equal(SEATS.reserve(), null);
    assert.equal(SEATS.claim(F.active), null);
    assert.equal(SEATS.tryResume(F.reservation).status, 'invalid-session');
    assert.equal(SEATS.disconnect(F.active, F.connection), false);
    const RESUMED = SEATS.tryResume(F.active);
    assert.equal(RESUMED.status, 'resumed');
    assert.notEqual(RESUMED.connection, F.connection);
    assert.equal(F.issued(), ISSUED + 1);
    assert.equal(SEATS.disconnect(F.active, F.connection), false);
    assert.equal(SEATS.tryResume(F.active).status, 'already-connected');
    assert.ok(SEATS.claim(F.reservation));
    F.advance(1500);
    assert.equal(SEATS.tryResume(F.held).status, 'invalid-session');
    assert.equal(SEATS.size, 2);
});

test('elapsed downtime consumes old held and reservation time, and failed owner active grace', async () => {
    const F = crashFixture();
    F.advance(1750);
    const SEATS = await restoreChannelSeats(F.raw, F.request);
    assert.equal(SEATS.tryResume(F.held).status, 'invalid-session');
    assert.equal(SEATS.tryResume(F.active).status, 'invalid-session');
    assert.equal(SEATS.size, 1);
    F.advance(1800);
    assert.equal(SEATS.claim(F.reservation), null);
    assert.equal(SEATS.size, 0);
});

test('wrong epochs, existing digest tampering and stale connection token reuse fail closed', async () => {
    const F = crashFixture();
    await assert.rejects(
        restoreChannelSeats(F.raw, { ...F.request, nextEpoch: 3 }),
        /newer fenced epoch/,
    );
    await assert.rejects(restoreChannelSeats(F.raw, { ...F.request, epoch: 2 }), /epoch/);
    await assert.rejects(
        restoreChannelSeats(F.raw.replace('key-1', 'key-X'), F.request),
        /digest mismatch/,
    );
    const MUTATED = JSON.parse(F.raw);
    MUTATED.entries[1][0] = MUTATED.entries[0][0];
    const BAD = JSON.stringify(MUTATED);
    await assert.rejects(restoreChannelSeats(BAD, { ...F.request, sha256: digest(BAD) }), /ticket/);
    const RECOVERED = await restoreChannelSeats(F.raw, {
        ...F.request,
        options: { ...F.request.options, token: () => F.connection },
    });
    assert.throws(() => RECOVERED.tryResume(F.active), /reused a fenced connection token/);
    assert.equal(RECOVERED.size, 3);
    F.advance(1100);
    await assert.rejects(restoreChannelSeats(F.raw, F.request), /clock is behind/);
});
