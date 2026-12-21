import assert from 'node:assert/strict';
import test from 'node:test';
import { createPartyChains, createReadyRoom, selectRoomProfile } from '../../../dist/game-server.js';

test('Two chains enter one hall, change equipment, count down once and disperse', () => {
    const CHAINS = createPartyChains({ capacity: 20 });
    const MODES = [
        { minPlayers: 1, maxPlayers: 1, actions: ['solo', 'multi'] },
        { minPlayers: 2, maxPlayers: 20, actions: ['equipment', 'ready'], startAction: 'multi' },
    ];
    const IDS = Array.from({ length: 20 }, (_, i) => 'p' + i);
    for (let i = 0; i < 20; i += 2) {
        assert.ok(CHAINS.connect(IDS[i], IDS[i + 1]));
    }
    for (let i = 1; i < 19; i += 2) {
        assert.ok(CHAINS.connect(IDS[i], IDS[i + 1]));
    }
    assert.equal(CHAINS.connect('p0', 'p20'), false);
    assert.equal(CHAINS.connect('p0', 'p19'), false);
    assert.ok(CHAINS.leave('p9'));
    const MEMBERS = CHAINS.members('p2');
    assert.deepEqual(
        MEMBERS,
        IDS.filter((id) => id !== 'p9'),
    );
    assert.equal(selectRoomProfile(MODES, 21), null);
    assert.equal(selectRoomProfile(MODES, MEMBERS.length).startAction, 'multi');
    let time = 0;
    const ROOM = createReadyRoom({ members: MEMBERS, now: () => time });
    assert.ok(CHAINS.dissolve('p2'));
    assert.deepEqual(CHAINS.members('p0'), ['p0']);
    assert.deepEqual(ROOM.snapshot().ready, []);
    for (const ID of MEMBERS) {
        ROOM.toggle(ID);
    }
    time = 2999;
    assert.ok(!ROOM.start());
    ROOM.unready('p1');
    time = 3000;
    assert.ok(!ROOM.start());
    ROOM.toggle('p1');
    time = 6000;
    assert.ok(ROOM.start());
    assert.ok(!ROOM.start());
    ROOM.reset();
    assert.deepEqual(ROOM.snapshot().ready, []);
    for (const ID of MEMBERS.slice(1)) {
        ROOM.leave(ID);
    }
    assert.deepEqual(selectRoomProfile(MODES, ROOM.snapshot().members.length).actions, ['solo', 'multi']);
});
