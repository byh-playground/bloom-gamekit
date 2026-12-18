import assert from 'node:assert/strict';
import { createRegionHostAuthority } from '../host-authority.js';
import { createValueCodec } from '../../deterministic/value-codec.js';
import { createRegionRtcRange, decodeRegionRtcRange, readRegionRtcRange } from '../rtc-canonical-range.js';
import { sealRegionRtcControlWindow } from '../rtc-control-window.js';

const ROWS = new Map();
const AUTHORITY = createRegionHostAuthority({
    transaction: async (operation) =>
        operation({
            get: (key) => ROWS.get(key),
            put: (key, value) => ROWS.set(key, value),
        }),
    fallbackHostId: 'relay',
    clock: () => 88,
    leaseMs: 550,
    reserveGraceMs: 200,
});
await AUTHORITY.open({ id: 'raid', hostId: 'host', players: ['host', 'guest'] });
assert.equal((await AUTHORITY.scheduleControl(0, { type: 'offline', playerId: 'guest', tick: 2 })).status, 'scheduled');
assert.equal((await AUTHORITY.grantRtcControlWindow('guest', 0, 5)).status, 'fenced');
const WINDOW = await AUTHORITY.grantRtcControlWindow('host', 0, 5, ['host', 'guest']);
assert.equal(WINDOW.status, 'granted');
assert.equal((await AUTHORITY.scheduleControl(0, { type: 'online', playerId: 'guest', tick: 4 })).status, 'late');
assert.equal((await AUTHORITY.scheduleControl(0, { type: 'online', playerId: 'guest', tick: 5 })).status, 'scheduled');

const PACKET = {
    version: 1,
    groupId: 'raid',
    epoch: 0,
    fromTick: 0,
    toTick: 4,
    commands: [
        { tick: 1, playerId: 'guest', sequence: 0, payload: Uint8Array.of(11) },
        { tick: 2, playerId: 'guest', sequence: 1, payload: Uint8Array.of(12) },
        { tick: 3, playerId: 'host', sequence: 0, payload: Uint8Array.of(23) },
    ],
};
const LOCAL = sealRegionRtcControlWindow(WINDOW, PACKET);
const CERTIFIED = createRegionRtcRange(WINDOW, PACKET);
const RECEIVED = readRegionRtcRange(WINDOW, CERTIFIED.bytes);
assert.deepEqual(RECEIVED, CERTIFIED);
const EDITED = { ...decodeRegionRtcRange(CERTIFIED.bytes), suppressed: [] };
const FALSE_RANGE = createValueCodec().encode(EDITED);
assert.equal(readRegionRtcRange(WINDOW, FALSE_RANGE), null);
const SERVER = await AUTHORITY.commit('host', PACKET);
assert.deepEqual(LOCAL.packet, SERVER.record.packet);
assert.deepEqual(LOCAL.controls, SERVER.record.controls);
assert.deepEqual(LOCAL.suppressed, SERVER.record.suppressed);
assert.equal(LOCAL.window.members.find(({ playerId }) => playerId === 'guest').status, 'offline');
assert.equal(sealRegionRtcControlWindow(LOCAL.window, { ...PACKET, fromTick: 4, toTick: 6, commands: [] }), null);
assert.equal(sealRegionRtcControlWindow(WINDOW, { ...PACKET, epoch: 1 }), null);
console.log('RTC canonicalization uses the same control order, command cutoffs and interval bounds as Worker');
