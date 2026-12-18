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
