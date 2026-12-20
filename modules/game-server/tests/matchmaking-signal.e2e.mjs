import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';
import { attachMatchmakingEndpoint } from '../scripts/matchmaking-serve.mjs';

const ORIGIN = 'http://localhost:8080';
const SERVER = createServer();
SERVER.listen(0, '127.0.0.1');
await once(SERVER, 'listening');
const URL =
    process.env.MATCHMAKING_TEST_URL ?? `ws://127.0.0.1:${SERVER.address().port}/matchmaking`;
const LOCAL = process.env.MATCHMAKING_TEST_URL
    ? null
    : attachMatchmakingEndpoint(SERVER, { games: ['numori', 'volley'], origins: [ORIGIN] });
const CLIENTS = new Set();

async function client(gameCode, version = 'v1', mode = 'default') {
    const SOCKET = new WebSocket(URL, { origin: ORIGIN });
    CLIENTS.add(SOCKET);
    const INBOX = [];
    SOCKET.on('message', (body) => INBOX.push(JSON.parse(body.toString())));
    const CLOSED = once(SOCKET, 'close');
    await once(SOCKET, 'open');
    function send(packet) {
        SOCKET.send(JSON.stringify(packet));
    }
    send({ type: 'join', gameCode, version, mode });
    return {
        send,
        inbox: INBOX,
        closed: CLOSED,
        async take(type) {
            const DEADLINE = Date.now() + 3000;
            while (!INBOX.length && Date.now() < DEADLINE) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            const FRAME = INBOX.shift();
            assert.equal(FRAME?.type, type, JSON.stringify(FRAME));
            return FRAME;
        },
    };
}

try {
    const A = await client('numori');
    await A.take('queued');
    const V = await client('volley');
    await V.take('queued');
    const OLD = await client('numori', 'v2');
    await OLD.take('queued');
    const RANKED = await client('numori', 'v1', 'ranked');
    await RANKED.take('queued');
    const CANCELLED = await client('numori', 'v1', 'cancelled');
    await CANCELLED.take('queued');
    CANCELLED.send({ type: 'cancel' });
    assert.equal((await CANCELLED.take('ended')).reason, 'cancelled');
    await CANCELLED.closed;
    const UNKNOWN = await client('unknown');
    assert.equal((await UNKNOWN.take('ended')).reason, 'invalid-queue');

    const B = await client('numori');
    const [HOST, GUEST] = await Promise.all([A.take('matched'), B.take('matched')]);
    assert.equal(HOST.role, 'host');
    assert.equal(GUEST.role, 'join');
    assert.match(HOST.roomCode, /^[0-9]{4}$/);
    assert.equal(HOST.roomCode, GUEST.roomCode);
    assert.equal(HOST.namespace, GUEST.namespace);
    assert.equal(HOST.matchId, GUEST.matchId);
    A.send({ type: 'accept', matchId: HOST.matchId });
    assert.deepEqual(B.inbox, []);
    B.send({ type: 'accept', matchId: GUEST.matchId });
    assert.equal((await A.take('start')).matchId, HOST.matchId);
    assert.equal((await B.take('start')).matchId, GUEST.matchId);
    await Promise.all([A.closed, B.closed]);
    assert.deepEqual(V.inbox, []);
    assert.deepEqual(OLD.inbox, []);
    assert.deepEqual(RANKED.inbox, []);

    const VV = await client('volley');
    assert.equal((await V.take('matched')).matchId, (await VV.take('matched')).matchId);
    VV.send({ type: 'cancel' });
    assert.equal((await V.take('ended')).reason, 'peer-left');
    console.log(
        'WebSocket: concurrent games, version and mode isolation, cancellation, shared invite, bilateral acceptance and teardown PASS',
    );
} finally {
    for (const SOCKET of CLIENTS) {
        SOCKET.terminate();
    }
    LOCAL?.close();
    SERVER.close();
}
