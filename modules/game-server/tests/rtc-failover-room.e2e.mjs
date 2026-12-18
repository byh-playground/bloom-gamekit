import assert from 'node:assert/strict';
import { createValueCodec } from '../../deterministic/value-codec.js';
import { createMemoryRegionHostAuthority } from '../region-memory-authority.js';
import { createRegionFailoverRoom } from '../region-failover-room.js';
const VOTERS = ['host', 'warm', 'guest1', 'guest2', 'guest3'];
const CODEC = createValueCodec();
const REMOVED = new Set();
const EVENTS = [];
let now = 100;
let freeze;
let publishFailure = true;
const AUTHORITY = createMemoryRegionHostAuthority({
    fallbackHostId: 'server',
    clock: () => now,
    leaseMs: 500,
    reserveGraceMs: 150,
});
const ROOM = createRegionFailoverRoom({
    authority: AUTHORITY,
    readRoutes: () => [],
    isWarm: () => false,
    isEligible: (id) => !REMOVED.has(id),
    isDisconnected: (id) => REMOVED.has(id),
    clock: () => now,
    onAuthority: (state) => EVENTS.push(['epoch', state.group.epoch, state.nextTick]),
    rtcTail: {
        nonce: () => 'freeze:0',
        decode: CODEC.decode,
        onFreeze: (request) => {
            freeze = request;
            EVENTS.push(['freeze', request.anchorTick]);
        },
        onRecovered(records) {
            if (publishFailure) {
                publishFailure = false;
                throw Error('Synthetic publication pre-send failure');
            }
            for (const RECORD of records) {
                EVENTS.push(['old-tail', RECORD.packet.epoch, RECORD.packet.fromTick, RECORD.packet.toTick]);
            }
        },
    },
});
await AUTHORITY.open({ id: 'soul', hostId: 'host', players: VOTERS, tick: 20 });
await AUTHORITY.setStandby(0, 'warm');
await AUTHORITY.grantRtcControlWindow('host', 0, 25, VOTERS);
await ROOM.reconcile();
REMOVED.add('host');
REMOVED.add('warm');
now += 1;
assert.equal((await ROOM.reconcile()).group.epoch, 0);
assert.equal(freeze.anchorTick, 20);
for (const ID of ['guest2', 'guest3']) {
    assert(ROOM.acceptRtcReport(ID, { ...freeze, observedNextTick: 20, ranges: [] }));
}
assert.equal((await ROOM.reconcile()).group.epoch, 0);
const PACKET = { version: 1, groupId: 'soul', epoch: 0, fromTick: 20, toTick: 21, commands: [] };
assert(
    ROOM.acceptRtcReport('guest1', {
        ...freeze,
        observedNextTick: 21,
        ranges: [
            {
                fromTick: 20,
                toTick: 21,
                bytes: CODEC.encode(PACKET),
            },
        ],
    }),
);
assert.equal((await ROOM.reconcile()).group.epoch, 0);
await assert.rejects(ROOM.reconcile(), /Synthetic publication/);
assert.equal((await AUTHORITY.state()).group.epoch, 0);
assert.equal((await ROOM.reconcile()).group.epoch, 1);
assert.deepEqual(EVENTS, [
    ['epoch', 0, 20],
    ['freeze', 20],
    ['old-tail', 0, 20, 21],
    ['epoch', 1, 21],
]);
assert.equal(ROOM.acceptRtcReport('guest1', { ...freeze, observedNextTick: 21, ranges: [] }), false);
ROOM.dispose();
console.log(
    'GameKit failover-room publishes delayed old tail before new authority, retries failed publication, then resumes exact cursor',
);
