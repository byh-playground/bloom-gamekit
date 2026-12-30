import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { createGroupMatchmaker } from '../../../dist/game-server.js';
import { findGroupRoom } from '../../../dist/transport.js';

const QUEUE = { gameCode: 'alpha', mode: 'default', version: 'v1' };
const PROFILES = [
    { gameCode: 'alpha', mode: 'default', capacity: 4, minHumans: 1, allowBotFill: true, countdownMs: 1000 },
    { gameCode: 'alpha', mode: 'team', capacity: 6, minHumans: 2, allowBotFill: true, countdownMs: 0 },
    { gameCode: 'beta', mode: 'default', capacity: 3, minHumans: 1, allowBotFill: false, countdownMs: 0 },
];
const MATCHMAKER = createGroupMatchmaker({ profiles: PROFILES, acceptMs: 1500 });
const SERVER = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(SERVER, 'listening');
const URL = 'ws://127.0.0.1:' + SERVER.address().port;

class Player {
    #socket = new WebSocket(URL);
    #inbox = on(this.#socket, 'message', { close: ['close'], signal: AbortSignal.timeout(15_000) });

    static async join(queue, playerId) {
        const ACCEPT = once(SERVER, 'connection');
        const PLAYER = new Player();
        const [[SOCKET]] = await Promise.all([ACCEPT, once(PLAYER.#socket, 'open')]);
        MATCHMAKER.connect(SOCKET, { playerId });
        PLAYER.send({ type: 'join', ...queue });
        return PLAYER;
    }
    send(packet) {
        this.#socket.send(JSON.stringify(packet));
    }
    leave() {
        this.#socket.close();
    }
    async read(type) {
        const NEXT = await this.#inbox.next();
        assert.ok(!NEXT.done, 'Socket closed before ' + type);
        const PACKET = JSON.parse(NEXT.value[0].toString());
        assert.equal(PACKET.type, type, JSON.stringify(PACKET));
        return PACKET;
    }
}

async function lineup(players, capacity, canFill = true) {
    const PACKETS = await Promise.all(players.map((player) => player.read('waiting')));
    const TICKET = PACKETS[0].ticket;
    assert.ok(TICKET);
    for (const [INDEX, PACKET] of PACKETS.entries()) {
        assert.equal(PACKET.count, players.length);
        assert.equal(PACKET.capacity, capacity);
        assert.equal(PACKET.leader, INDEX === 0);
        assert.equal(PACKET.ticket, TICKET);
        assert.equal(PACKET.canFill, INDEX === 0 && canFill);
    }
    return TICKET;
}

async function invite(players, capacity, countdownMs = 0) {
    const INVITES = await Promise.all(players.map((player) => player.read('matched')));
    const { roomCode: CODE, matchId: MATCH, namespace: NS } = INVITES[0];
    assert.ok(MATCH && NS);
    assert.ok(Buffer.byteLength(NS + ':group-v1') <= 128);
    assert.match(CODE, /^[0-9]{4}$/);
    for (const [INDEX, INVITE] of INVITES.entries()) {
        assert.equal(INVITE.matchId, MATCH);
        assert.equal(INVITE.namespace, NS);
        assert.equal(INVITE.roomCode, CODE);
        assert.equal(INVITE.role, INDEX === 0 ? 'host' : 'join');
        assert.equal(INVITE.playerCount, players.length);
        assert.equal(INVITE.capacity, capacity);
        assert.equal(INVITE.countdownMs, countdownMs);
    }
    return MATCH;
}

async function start(players, matchId) {
    for (const PLAYER of players) {
        PLAYER.send({ type: 'accept', matchId });
    }
    for (const PLAYER of players) {
        assert.equal((await PLAYER.read('start')).matchId, matchId);
    }
}

async function useTransport() {
    SERVER.on('connection', (socket) => MATCHMAKER.connect(socket));
    const OPTIONS = { ...QUEUE, url: URL, WebSocketImpl: WebSocket, waitTimeoutMs: 5000 };
    const ABORT = new AbortController();
    const CANCELLED = findGroupRoom({
        ...OPTIONS,
        version: 'cancel',
        signal: ABORT.signal,
        onWaiting: () => ABORT.abort(),
    });
    await assert.rejects(CANCELLED, { code: 'cancelled' });
    const SOLO = await findGroupRoom({ ...OPTIONS, onWaiting: (offer) => offer?.fill() });
    assert.equal(SOLO, null);

    // The first player sees the second arrival before choosing to fill.
    const QUEUED = Promise.withResolvers();
    let lastOffer;
    const HOST = findGroupRoom({
        ...OPTIONS,
        onWaiting(offer) {
            if (offer?.count === 1) {
                QUEUED.resolve(offer);
            } else if (offer?.count === 2) {
                lastOffer = offer;
                offer.fill();
            }
        },
    });
    const ORIGINAL = await Promise.race([QUEUED.promise, HOST]);
    assert.ok(ORIGINAL.leader && ORIGINAL.canFill);
    const [A, B] = await Promise.all([HOST, findGroupRoom(OPTIONS)]);
    assert.equal(ORIGINAL.fill(), false);
    assert.equal(lastOffer.fill(), false);
    assert.equal(A.role, 'host');
    assert.equal(B.role, 'join');
    assert.equal(A.room, B.room);
    assert.match(A.room, /^[0-9]{4}$/);
    assert.equal(A.namespace, B.namespace);
    assert.equal(A.matchId, B.matchId);
    assert.equal(A.playerCount, 2);
    assert.equal(A.capacity, 4);
    assert.equal(A.countdownMs, 1000);
}

try {
    const TEAM = { ...QUEUE, mode: 'team' };
    const OTHER = { ...QUEUE, version: 'v2' };
    const FULL = { ...QUEUE, gameCode: 'beta' };
    // Keep the original queue open while another game, version and mode complete.
    const FIRST = await Player.join(QUEUE, 'first');
    const SOLO = await lineup([FIRST], 4);
    const CANCELLED = await Player.join(QUEUE);
    await lineup([FIRST, CANCELLED], 4);
    CANCELLED.send({ type: 'cancel' });
    assert.equal((await CANCELLED.read('ended')).reason, 'cancelled');
    await lineup([FIRST], 4);
    assert.deepEqual(MATCHMAKER.status(QUEUE), { waiting: true, count: 1, capacity: 4 });
    const UNKNOWN = await Player.join({ ...QUEUE, gameCode: 'unknown' });
    assert.equal((await UNKNOWN.read('ended')).reason, 'invalid-queue');
    const DUPLICATE = await Player.join(QUEUE, 'first');
    assert.equal((await DUPLICATE.read('ended')).reason, 'duplicate-player');
    const CAPTAIN = await Player.join(TEAM);
    const BELOW_MINIMUM = await lineup([CAPTAIN], 6, false);
    const SOLO_PLAYER = await Player.join(OTHER);
    const OTHER_VERSION = await lineup([SOLO_PLAYER], 4);
    const HOST = await Player.join(FULL);
    const NO_BOTS = await lineup([HOST], 3, false);

    // The server owns the rules, regardless of what a client claims.
    CAPTAIN.send({ type: 'fill', ticket: BELOW_MINIMUM, minHumans: 1 });
    assert.equal((await CAPTAIN.read('waiting')).ticket, BELOW_MINIMUM);
    HOST.send({ type: 'fill', ticket: NO_BOTS, allowBotFill: true });
    assert.equal((await HOST.read('waiting')).ticket, NO_BOTS);
    SOLO_PLAYER.send({ type: 'fill', ticket: OTHER_VERSION });
    assert.equal((await SOLO_PLAYER.read('solo')).ticket, OTHER_VERSION);
    assert.deepEqual(MATCHMAKER.status(OTHER), { waiting: false, count: 0, capacity: 4 });
    assert.equal(MATCHMAKER.status({ ...QUEUE, mode: 'unknown' }), null);
    assert.deepEqual(MATCHMAKER.status(QUEUE), { waiting: true, count: 1, capacity: 4 });

    const SECOND = await Player.join(FULL);
    await lineup([HOST, SECOND], 3, false);
    const THIRD = await Player.join(FULL);
    const AUTO = await invite([HOST, SECOND, THIRD], 3);
    await start([HOST, SECOND, THIRD], AUTO);

    const ABSENT = await Player.join(TEAM);
    const PAIR = await lineup([CAPTAIN, ABSENT], 6);
    ABSENT.send({ type: 'fill', ticket: PAIR, leader: true });
    assert.equal((await ABSENT.read('waiting')).leader, false);
    CAPTAIN.send({ type: 'fill', ticket: PAIR });
    const SIX = await invite([CAPTAIN, ABSENT], 6);
    CAPTAIN.send({ type: 'accept', matchId: SIX });
    CAPTAIN.send({ type: 'accept', matchId: SIX });
    assert.deepEqual(MATCHMAKER.status(TEAM), { waiting: false, count: 0, capacity: 6 });
    assert.equal((await ABSENT.read('ended')).reason, 'accept-timeout');
    await lineup([CAPTAIN], 6, false);
    const REPLACEMENT = await Player.join(TEAM);
    CAPTAIN.send({ type: 'fill', ticket: await lineup([CAPTAIN, REPLACEMENT], 6) });
    const RETRY = await invite([CAPTAIN, REPLACEMENT], 6);
    assert.notEqual(RETRY, SIX);
    await start([CAPTAIN, REPLACEMENT], RETRY);

    // Replacing a guest invalidates the previous offer even if headcount is unchanged.
    const GUEST = await Player.join(QUEUE);
    const ORIGINAL = await lineup([FIRST, GUEST], 4);
    FIRST.send({ type: 'fill', ticket: SOLO });
    assert.equal((await FIRST.read('waiting')).ticket, ORIGINAL);
    GUEST.leave();
    await lineup([FIRST], 4);
    const SUCCESSOR = await Player.join(QUEUE);
    const REPLACED = await lineup([FIRST, SUCCESSOR], 4);
    FIRST.send({ type: 'fill', ticket: ORIGINAL });
    assert.equal((await FIRST.read('waiting')).ticket, REPLACED);
    FIRST.send({ type: 'fill', ticket: REPLACED });
    const FIRST_MATCH = await invite([FIRST, SUCCESSOR], 4, 1000);
    SUCCESSOR.send({ type: 'accept', matchId: FIRST_MATCH });
    const LATE = await Player.join(QUEUE);
    const LATE_SOLO = await lineup([LATE], 4);
    FIRST.leave();
    const PROMOTED = await lineup([SUCCESSOR, LATE], 4);
    LATE.send({ type: 'fill', ticket: LATE_SOLO });
    assert.equal((await LATE.read('waiting')).leader, false);
    SUCCESSOR.send({ type: 'fill', ticket: PROMOTED });
    const SECOND_MATCH = await invite([SUCCESSOR, LATE], 4, 1000);
    assert.notEqual(SECOND_MATCH, FIRST_MATCH);
    await start([SUCCESSOR, LATE], SECOND_MATCH);
    assert.deepEqual(MATCHMAKER.status(QUEUE), { waiting: false, count: 0, capacity: 4 });
    await useTransport();
    console.log(
        'Group matchmaking: 3/4/6 seats, isolated queues, invite acceptance, replacement, leadership and solo PASS',
    );
} finally {
    MATCHMAKER.close();
    for (const SOCKET of SERVER.clients) {
        SOCKET.terminate();
    }
    SERVER.close();
}
