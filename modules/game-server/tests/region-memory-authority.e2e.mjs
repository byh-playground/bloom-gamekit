import assert from 'node:assert/strict';
import { createMemoryRegionHostAuthority } from '../region-memory-authority.js';

const ROOM = 'room';
const A = 'host';
const B = 'warm';
const C = 'guest';
const WORKER = 'relay';
let now = 1_000;
const MAKE = () =>
    createMemoryRegionHostAuthority({
        clock: () => now,
        leaseMs: 550,
        reserveGraceMs: 200,
        fallbackHostId: WORKER,
    });
const PACKET = {
    version: 1,
    groupId: ROOM,
    epoch: 0,
    fromTick: 0,
    toTick: 1,
    commands: [{ tick: 0, playerId: C, sequence: 1, payload: Uint8Array.of(7) }],
};
const LIVE = MAKE();
await LIVE.open({ id: ROOM, hostId: A, players: [A, B, C] });
await LIVE.setStandby(0, B);
const ACKS = await Promise.all([LIVE.commit(A, PACKET), LIVE.commit(A, PACKET)]);
assert(ACKS.every(({ status }) => status === 'committed'));
assert.equal(ACKS.filter(({ record }) => record).length, 1);
now += 1_000;
const FALLBACK = await LIVE.recover(0, { standbyUnavailable: true });
assert.equal(FALLBACK.status, 'promoted');
assert.equal(FALLBACK.group.hostId, WORKER);
assert.equal(FALLBACK.nextTick, 1);
assert.equal((await LIVE.commit(A, { ...PACKET, fromTick: 1, toTick: 2, commands: [] })).status, 'fenced');
const REPLAY = await LIVE.readCatchUp(0);
assert.equal(REPLAY.status, 'batch');
assert.deepEqual(REPLAY.packet, PACKET);

const RESTARTED = MAKE();
assert.equal(await RESTARTED.state(), null);
assert.equal((await LIVE.state()).nextTick, 1);
console.log(
    'RAM-only authority: one commit, same-room Worker takeover, late host fenced, replay intact; new process has no room state',
);
