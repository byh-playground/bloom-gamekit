import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommunityDuel, createDuelRelay } from '../../../dist/community.js';

test('two hall members negotiate, ignore outsiders and stale launches, and disconnect', async () => {
    const KEY = crypto.randomUUID();
    const SEATS = Array.from({ length: 2 }, () => ({ socket: { readyState: 1 } }));
    const ROUTE = createDuelRelay('room', KEY, SEATS, (socket, frame) => socket.receive(frame.packet));
    const PAIRS = SEATS.map((seat, slot) =>
        createCommunityDuel({
            party: { key: KEY, size: 2, slot },
            signal: new AbortController().signal,
            sendSignal: (packet) => ROUTE(seat, { roomId: 'room', key: KEY, packet }),
            onSignal: (receive) => {
                seat.socket.receive = receive;
                return () => {
                    seat.socket.receive = () => {};
                };
            },
        }),
    );
    assert.deepEqual(
        PAIRS.map((p) => p.role),
        ['host', 'join'],
    );
    assert.equal(PAIRS[0].room, PAIRS[1].room);
    const [A, B] = PAIRS.map((p) => p.signalerFactory({ signal: new AbortController().signal }));
    const GOT = [];
    B.subscribe((p) => GOT.push(p.message.type));
    await A.send('*', { type: 'presence' });
    await B.send('*', { type: 'discover' });
    await A.send(B.id, { type: 'group', version: 1, mode: 'dynamic', op: 'hello' });
    const FRAME = { roomId: 'room', key: KEY, packet: { from: A.id, to: B.id, message: { type: 'answer' } } };
    ROUTE({}, FRAME);
    ROUTE(SEATS[0], { ...FRAME, key: 'previous' });
    ROUTE(SEATS[0], { ...FRAME, roomId: 'other' });
    ROUTE(SEATS[0], { ...FRAME, packet: { ...FRAME.packet, message: { type: 'game' } } });
    await A.send(B.id, { type: 'offer' });
    B.close();
    ROUTE(SEATS[0], FRAME);
    assert.deepEqual(GOT, ['presence', 'group', 'offer']);
    A.close();
});
