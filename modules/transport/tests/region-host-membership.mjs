import assert from 'node:assert/strict';
import { createRegionHostLinks } from '../region-host-links.js';

const ATTEMPTS = [];
const POOL = createRegionHostLinks({
    roomId: 'raid',
    localPlayerId: 'a-late',
    signalerFor: () => ({}),
    peerFactory: async ({ remoteId }) => {
        ATTEMPTS.push(remoteId);
        return { transport: { state: 'open' }, close() {} };
    },
});
const STATE = {
    group: {
        id: 'raid',
        epoch: 0,
        hostId: 'host',
        hostKind: 'player',
        players: ['host', 'standby', 'a-late'],
    },
    standbyId: 'standby',
};
assert(POOL.reconcile(STATE, ['host', 'standby']));
await Promise.resolve();
assert.deepEqual(ATTEMPTS, []);
assert(POOL.reconcile(STATE, ['host', 'standby', 'a-late']));
await Promise.all([POOL.readyPromise('host'), POOL.readyPromise('standby')]);
assert.deepEqual(POOL.readyIds().sort(), ['host', 'standby']);
assert(POOL.reconcile(STATE, ['host', 'standby']));
assert.deepEqual(POOL.readyIds(), []);
POOL.dispose();
console.log('Only the confirmed online seat opens and retains its two star links.');
