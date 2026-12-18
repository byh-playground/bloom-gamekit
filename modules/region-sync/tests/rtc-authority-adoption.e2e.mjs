import assert from 'node:assert/strict';
import { createRegionRtcRange, decodeRegionRtcRange } from '../rtc-canonical-range.js';
import { createMemoryRegionHostAuthority } from '../../game-server/region-memory-authority.js';
const MEMBERS = ['host', 'warm', 'guest1', 'guest2', 'guest3'];
const ROOM_PLAYERS = [...MEMBERS, ...Array.from({ length: 25 }, (_, index) => 'room-' + index)];
for (const OBSERVED of [20, 21]) {
    let now = 100;
    const AUTHORITY = createMemoryRegionHostAuthority({
        fallbackHostId: 'server',
        clock: () => now,
        leaseMs: 500,
        reserveGraceMs: 150,
    });
    const SCOPE = { roomId: 'soul', epoch: 0, nonce: 'freeze:0' };
    const PACKET = {
        version: 1,
        groupId: 'soul',
        epoch: 0,
        fromTick: 20,
        toTick: 21,
        commands: [{ tick: 20, playerId: 'guest1', sequence: 1, payload: Uint8Array.of(42) }],
    };
    await AUTHORITY.open({ id: 'soul', hostId: 'host', players: ROOM_PLAYERS, tick: 20 });
    await AUTHORITY.setStandby(0, 'warm');
    const WINDOW = await AUTHORITY.grantRtcControlWindow('host', 0, 25, MEMBERS);
    assert.equal(WINDOW.status, 'granted');
    assert.equal(
        (await AUTHORITY.grantRtcControlWindow('host', 0, 24, ['host', 'guest1'])).status,
        'invalid-witness-roster',
    );
    assert.equal(await AUTHORITY.beginRtcHandoff(0, { voters: MEMBERS, nonce: SCOPE.nonce }), null);
    const FREEZE = await AUTHORITY.beginRtcHandoff(0, {
        voters: MEMBERS,
        nonce: SCOPE.nonce,
        disconnectedHostId: 'host',
    });
    assert(FREEZE);
    assert.equal(FREEZE.report('room-0', { ...SCOPE, observedNextTick: 21, ranges: [] }), false);
    assert.equal((await AUTHORITY.commit('host', PACKET)).status, 'fenced');
    assert.equal(
        (await AUTHORITY.recover(0, { disconnectedHostId: 'host', standbyUnavailable: true })).status,
        'rtc-tail-required',
    );
    for (const ID of ['guest2', 'guest3']) {
        assert(FREEZE.report(ID, { ...SCOPE, observedNextTick: 20, ranges: [] }));
    }
    assert.equal((await AUTHORITY.finishRtcHandoff(FREEZE, decodeRegionRtcRange)).status, 'waiting');
    assert.equal((await AUTHORITY.state()).nextTick, 20);
    assert(
        FREEZE.report('guest1', {
            ...SCOPE,
            observedNextTick: OBSERVED,
            ranges: [
                {
                    fromTick: 20,
                    toTick: 21,
                    bytes: createRegionRtcRange(WINDOW, PACKET).bytes,
                },
            ],
        }),
    );
    const ADOPTED = await AUTHORITY.finishRtcHandoff(FREEZE, decodeRegionRtcRange);
    assert.equal(ADOPTED.status, 'reconciled');
    assert.equal(ADOPTED.nextTick, 21);
    assert.deepEqual(
        ADOPTED.records.map(({ packet }) => packet),
        [PACKET],
    );
    assert.equal((await AUTHORITY.finishRtcHandoff(FREEZE, decodeRegionRtcRange)).status, 'fenced');
    now += 1;
    const REPLACEMENT = await AUTHORITY.recover(0, { disconnectedHostId: 'host', standbyUnavailable: true });
    assert.equal(REPLACEMENT.status, 'promoted');
    assert.equal(REPLACEMENT.group.hostId, 'server');
    assert.equal(REPLACEMENT.nextTick, 21);
    assert.deepEqual((await AUTHORITY.readBatch(20)).packet, PACKET);
    assert.equal((await AUTHORITY.commit('host', PACKET)).status, 'fenced');
    assert.equal(
        (await AUTHORITY.commit('server', { ...PACKET, epoch: 1, fromTick: 21, toTick: 22, commands: [] })).status,
        'committed',
    );
    assert.equal((await AUTHORITY.state()).nextTick, 22);
}
console.log(
    'Atomic RAM authority accepts late sole holder exactly once before fallback; stale writer and premature promotion fenced',
);
