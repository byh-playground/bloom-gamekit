import assert from 'node:assert/strict';
import { createMemoryRegionHostAuthority } from '../../game-server/region-memory-authority.js';
import { decodeRegionRtcRange } from '../rtc-canonical-range.js';
import { RegionRtcConfirmation } from '../rtc-confirmation.js';

const PLAYERS = ['host', 'warm', 'keeper', 'slow', 'observer'];
const VOTERS = PLAYERS.slice(0, 4);
const AUTHORITY = createMemoryRegionHostAuthority({
    fallbackHostId: 'worker',
    clock: () => 100,
    leaseMs: 500,
    reserveGraceMs: 150,
});
await AUTHORITY.open({ id: 'raid', hostId: 'host', players: PLAYERS, tick: 8 });
await AUTHORITY.scheduleControl(0, { type: 'offline', playerId: 'observer', tick: 9 });
const WINDOW = await AUTHORITY.grantRtcControlWindow('host', 0, 12, VOTERS);
const LINKS = new Map();
const QUEUE = [];
const WORLD = new Map();
for (const ID of PLAYERS) {
    WORLD.set(ID, []);
    LINKS.set(
        ID,
        new RegionRtcConfirmation({
            playerId: ID,
            send: (id, frame) => QUEUE.push({ to: id, from: ID, frame }),
            publish: (record) => WORLD.get(ID).push(record),
        }),
    );
    assert(LINKS.get(ID).adopt(WINDOW));
}
const PACKET = {
    version: 1,
    groupId: 'raid',
    epoch: 0,
    fromTick: 8,
    toTick: 10,
    commands: [{ tick: 9, playerId: 'observer', sequence: 2, payload: Uint8Array.of(13) }],
};
assert(await LINKS.get('host').propose(PACKET));
assert.equal(LINKS.get('host').take(), null);
while (QUEUE.length) {
    const { from: FROM, to: TO, frame: FRAME } = QUEUE.shift();
    if (TO !== 'slow') {
        assert(await LINKS.get(TO).receive(FROM, FRAME));
    }
}
const COMMIT = LINKS.get('host').take();
assert(COMMIT);
assert.deepEqual(COMMIT.record.packet.commands, []);
assert.equal(COMMIT.record.controls[0].type, 'offline');
assert.equal((await AUTHORITY.state()).nextTick, 8);
assert(await LINKS.get('observer').receive('host', COMMIT.frame));
assert.equal(await LINKS.get('observer').receive('host', COMMIT.frame), false);
assert.equal(WORLD.get('observer').length, 1);
const BARRIER = await AUTHORITY.beginRtcHandoff(0, { nonce: 'test', disconnectedHostId: 'host' });
assert(BARRIER.report('slow', LINKS.get('slow').freeze(BARRIER.request)));
assert.equal((await AUTHORITY.finishRtcHandoff(BARRIER, decodeRegionRtcRange)).status, 'waiting');
assert(BARRIER.report('keeper', LINKS.get('keeper').freeze(BARRIER.request)));
const ADOPTED = await AUTHORITY.finishRtcHandoff(BARRIER, decodeRegionRtcRange);
assert.equal(ADOPTED.status, 'reconciled');
assert.equal(ADOPTED.nextTick, 10);
assert.deepEqual(ADOPTED.records[0].packet, COMMIT.record.packet);
assert.deepEqual(ADOPTED.records[0].controls, COMMIT.record.controls);
console.log(
    'Five clients: old confirmation before Worker mirror, no slow-witness wait, exact control cutoff, one-time adoption',
);

const GROWING = createMemoryRegionHostAuthority({
    fallbackHostId: 'worker',
    clock: () => 100,
    leaseMs: 500,
    reserveGraceMs: 150,
});
await GROWING.open({ id: 'raid', hostId: 'host', players: PLAYERS, tick: 8 });
const OLD_WINDOW = await GROWING.grantRtcControlWindow('host', 0, 10, ['host', 'warm']);
assert.equal((await GROWING.grantRtcControlWindow('host', 0, 12, PLAYERS)).status, 'drain-witness-window');
assert.deepEqual((await GROWING.state()).rtcVoters, ['host', 'warm']);
const OLD_LINKS = new Map();
const TRAFFIC = [];
for (const ID of PLAYERS) {
    const ADAPTER = new RegionRtcConfirmation({
        playerId: ID,
        send: (to, bytes) => TRAFFIC.push({ from: ID, to, bytes }),
        publish() {},
    });
    ADAPTER.adopt(OLD_WINDOW);
    OLD_LINKS.set(ID, ADAPTER);
}
const ACTIVE = OLD_LINKS.get('host');
const RANGE_PACKET = (fromTick, toTick) => ({ ...PACKET, fromTick, toTick, commands: [] });
async function drain(excluded = []) {
    while (TRAFFIC.length) {
        const { from: FROM, to: TO, bytes: BYTES } = TRAFFIC.shift();
        if (!excluded.includes(TO)) {
            assert(await OLD_LINKS.get(TO).receive(FROM, BYTES));
        }
    }
}
assert(await ACTIVE.propose(RANGE_PACKET(8, 10)));
await drain();
const OLD_COMMIT = ACTIVE.take();
assert(OLD_COMMIT);
assert.equal(
    (await GROWING.commit('host', RANGE_PACKET(8, 10), { rtcRange: decodeRegionRtcRange(OLD_COMMIT.bytes) })).status,
    'committed',
);
const NEW_WINDOW = await GROWING.grantRtcControlWindow('host', 0, 13, PLAYERS);
assert.equal(NEW_WINDOW.status, 'granted');
assert.equal(NEW_WINDOW.nextTick, 10);
for (const ADAPTER of OLD_LINKS.values()) {
    assert(ADAPTER.adopt(NEW_WINDOW));
}
assert.equal(await OLD_LINKS.get('keeper').receive('host', OLD_COMMIT.frame), false);
assert(await ACTIVE.propose(RANGE_PACKET(10, 11)));
await drain(['warm']);
assert(ACTIVE.take(), 'another ready holder can confirm after an early standby goes slow');
const EXTEND = { roomId: 'raid', epoch: 0, nextTick: 10, throughTick: 15, controlRevision: NEW_WINDOW.controlRevision };
assert.equal(ACTIVE.extend({ ...EXTEND, controlRevision: NEW_WINDOW.controlRevision + 1 }), false);
assert.equal(await ACTIVE.propose(RANGE_PACKET(11, 14)), false);
for (const ADAPTER of OLD_LINKS.values()) {
    assert(ADAPTER.extend(EXTEND));
}
assert(await ACTIVE.propose(RANGE_PACKET(11, 14)));
await drain(['warm']);
assert(ACTIVE.take());
console.log('Two-seat startup expands at a fully mirrored boundary without a host or epoch change');
