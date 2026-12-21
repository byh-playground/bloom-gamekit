import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createChannelDirectory, createMemoryChannelInstance, createRelayRuntime } from '../../../dist/game-server.js';

let now = 1000;
let sequence = 0;
// A single vacancy must never split a party. Exercise a competing admission,
// a cancelled trip and the expiry boundary with the published channel adapter.
{
    let at = 1000;
    const INSTANCE = createMemoryChannelInstance({
        id: 'plaza',
        maxChannels: 2,
        seatOptions: { capacity: 3, reservationMs: 100, now: () => at },
        createChannel: () => ({ close() {} }),
    });
    const DIRECTORY = createChannelDirectory({
        instances: [INSTANCE],
        maxChannels: 2,
        placements: ['a', 'b'].map((channelId) => ({ channelId, instanceId: INSTANCE.id })),
    });
    await DIRECTORY.ready;
    const A = INSTANCE.get('a').seats,
        B = INSTANCE.get('b').seats;
    A.claim(A.reserve().ticket);
    A.claim(A.reserve().ticket);
    const [PAIR, FULL] = await Promise.all([DIRECTORY.assign({ partySize: 2 }), DIRECTORY.assign({ partySize: 2 })]);
    assert.equal(PAIR.route.channelId, 'b');
    assert.equal(FULL.status, 'full');
    assert.equal(A.size, 2);
    assert.equal(B.size, 2);
    assert.equal(new Set(PAIR.tickets).size, 2);
    assert.equal(B.cancelParty(PAIR.tickets), 2);
    const RETRY = await DIRECTORY.assign({ partySize: 2 });
    assert.ok(B.claim(RETRY.tickets[0]));
    assert.equal(B.claim(RETRY.tickets[0]), null);
    assert.equal(B.cancelParty(RETRY.tickets), 1);
    const LAST = await DIRECTORY.assign({ partySize: 2 });
    at = LAST.expiresAt;
    assert.equal(B.claim(LAST.tickets[1]), null);
    assert.equal(B.size, 1);
    console.log('Party admission: atomic routing, contention, rollback, single use and TTL PASS');
}
const SERVERS = [];
const HOSTS = [];
const ROUTES = new Map();

async function serveHost(id, maxChannels) {
    const HOST = createMemoryChannelInstance({
        id,
        maxChannels,
        seatOptions: { capacity: 8, reservationMs: 50, reconnectMs: 100, now: () => now },
        createChannel(channelId) {
            let current = 0;
            let fail = false;
            let battleActive = false;
            const RUNTIME = createRelayRuntime({
                tickMs: 10,
                createCore: () => ({
                    size: 0,
                    connect() {
                        this.size++;
                        return true;
                    },
                    pulse() {
                        if (fail) {
                            throw new Error('Test channel stopped');
                        }
                        current++;
                    },
                    close() {
                        this.size = 0;
                    },
                }),
            });
            ROUTES.set(channelId, {
                runtime: RUNTIME,
                tick: () => current,
                fail: () => (fail = true),
                startBattle: () => (battleActive = true),
                resetBattle: () => (battleActive = false),
                isBattleReset: () => !battleActive,
            });
            return RUNTIME;
        },
    });
    HOSTS.push(HOST);
    const SERVER = createServer(async (request, response) => {
        const ROOM = decodeURIComponent(request.url.split('/').pop());
        const OP = request.url.split('/')[1];
        try {
            let result = true;
            if (OP === 'open') {
                HOST.open(ROOM);
            } else if (OP === 'reserve' || OP === 'reserve-if-reset') {
                const CAN_RESERVE = OP === 'reserve' || ROUTES.get(ROOM).isBattleReset();
                result = CAN_RESERVE ? HOST.reserve(ROOM) : null;
            } else if (OP === 'retire') {
                result = HOST.retire(ROOM);
            }
            response.end(JSON.stringify(result));
        } catch {
            response.writeHead(503).end();
        }
    });
    SERVER.listen(0, '127.0.0.1');
    SERVERS.push(SERVER);
    await once(SERVER, 'listening');
    const ENDPOINT = `http://127.0.0.1:${SERVER.address().port}`;
    async function invoke(op, room) {
        const RESULT = await fetch(`${ENDPOINT}/${op}/${encodeURIComponent(room)}`, {
            method: 'POST',
            signal: AbortSignal.timeout(1000),
        });
        if (!RESULT.ok) {
            throw new Error('Instance unavailable');
        }
        return RESULT.json();
    }
    return {
        id,
        maxChannels,
        open: (room) => invoke('open', room),
        reserve: (room) => invoke('reserve', room),
        reserveIfReset: (room) => invoke('reserve-if-reset', room),
        retire: (room) => invoke('retire', room),
    };
}

function seat(entry) {
    return HOSTS.find((host) => host.id === entry.route.instanceId).get(entry.route.channelId).seats;
}
function claim(entry) {
    assert.equal(entry.status, 'assigned');
    const RESULT = seat(entry).claim(entry.ticket);
    assert.ok(RESULT);
    assert.equal(seat(entry).claim(entry.ticket), null);
    return RESULT;
}
try {
    const A = await serveHost('node-a', 2);
    const B = await serveHost('node-b', 1);
    const DIRECTORY = createChannelDirectory({
        instances: [A],
        maxChannels: 3,
        nextChannelId: () => `room-${++sequence}`,
    });
    await DIRECTORY.registerInstance(B);
    const ENTRIES = await Promise.all(Array.from({ length: 24 }, () => DIRECTORY.assign()));
    assert.deepEqual(
        ENTRIES.map((entry) => entry.route.channelId),
        [...Array(8).fill('room-1'), ...Array(8).fill('room-2'), ...Array(8).fill('room-3')],
    );
    assert.deepEqual(
        DIRECTORY.list().map((route) => route.instanceId),
        ['node-a', 'node-a', 'node-b'],
    );
    assert.equal((await DIRECTORY.assign()).status, 'full');

    const CONNECTIONS = ENTRIES.map(claim);
    const [FIRST] = ENTRIES;
    assert.deepEqual(seat(FIRST).tryResume(FIRST.ticket), { status: 'already-connected' });
    assert.equal(seat(FIRST).resume(FIRST.ticket), null);
    assert.equal(seat(FIRST).disconnect(FIRST.ticket, CONNECTIONS[0].connection), true);
    assert.equal((await DIRECTORY.assign()).status, 'full');
    const RESUMED = seat(FIRST).tryResume(FIRST.ticket);
    assert.equal(RESUMED.status, 'resumed');
    const SECOND = ENTRIES[1];
    assert.equal(seat(SECOND).disconnect(SECOND.ticket, CONNECTIONS[1].connection), true);
    assert.equal(seat(FIRST).disconnect(FIRST.ticket, CONNECTIONS[0].connection), false);
    assert.equal(DIRECTORY.route(FIRST.route.channelId), FIRST.route);
    assert.equal(await DIRECTORY.retire(FIRST.route.channelId), false);
    assert.equal(seat(FIRST).disconnect(FIRST.ticket, RESUMED.connection, { hold: false }), true);
    assert.deepEqual(seat(FIRST).tryResume(FIRST.ticket), { status: 'invalid-session' });
    const RACE = await Promise.all([DIRECTORY.assign(), DIRECTORY.assign()]);
    assert.deepEqual(
        RACE.map((entry) => entry.status),
        ['assigned', 'full'],
    );
    now += 51;
    assert.equal(seat(RACE[0]).claim(RACE[0].ticket), null);
    const REPLACEMENT = await DIRECTORY.assign();
    assert.equal(REPLACEMENT.route.channelId, FIRST.route.channelId);
    assert.equal(seat(REPLACEMENT).cancel(REPLACEMENT.ticket), true);
    now += 49;
    assert.deepEqual(seat(SECOND).tryResume(SECOND.ticket), { status: 'invalid-session' });

    const ROOM1 = ROUTES.get('room-1');
    const ROOM2 = ROUTES.get('room-2');
    ROOM1.runtime.connect({});
    ROOM2.runtime.connect({});
    ROOM1.fail();
    await new Promise((resolve) => setTimeout(resolve, 65));
    assert.equal(ROOM1.runtime.inspect().size, 0);
    assert.ok(ROOM2.tick() > ROOM1.tick());

    assert.equal(await DIRECTORY.setAccepting('node-a', false), true);
    assert.equal(DIRECTORY.route('room-1'), FIRST.route);
    assert.equal((await DIRECTORY.assign()).status, 'full');
    for (const [I, ENTRY] of ENTRIES.entries()) {
        if (ENTRY.route.channelId === 'room-3') {
            seat(ENTRY).disconnect(ENTRY.ticket, CONNECTIONS[I].connection, { hold: false });
        }
    }
    assert.equal(await DIRECTORY.retire('room-3'), true);

    const C = await serveHost('node-c', 2);
    let lost = false;
    const SINGLE = createChannelDirectory({
        instances: [
            {
                ...C,
                async open(id) {
                    await C.open(id);
                    if (!lost) {
                        lost = true;
                        throw new Error('Lost open reply');
                    }
                },
            },
        ],
        nextChannelId: () => `solo-${++sequence}`,
        mode: 'single',
        maxChannels: 2,
    });
    assert.equal((await SINGLE.assign()).status, 'unavailable');
    const SOLO_REENTRY = { previousChannelId: 'solo-4' };
    const SOLO_BATTLE = ROUTES.get(SOLO_REENTRY.previousChannelId);
    SOLO_BATTLE.startBattle();
    assert.equal((await SINGLE.assign(SOLO_REENTRY)).status, 'full');
    SOLO_BATTLE.resetBattle();
    await SINGLE.setAccepting(C.id, false);
    assert.equal((await SINGLE.assign(SOLO_REENTRY)).status, 'full');
    await SINGLE.setAccepting(C.id, true);

    const SOLO_ENTRIES = await Promise.all(Array.from({ length: 9 }, () => SINGLE.assign(SOLO_REENTRY)));
    assert.deepEqual(
        SOLO_ENTRIES.map((entry) => entry.status),
        [...Array(8).fill('assigned'), 'full'],
    );
    assert(SOLO_ENTRIES.slice(0, 8).every((entry) => entry.route.channelId === SOLO_REENTRY.previousChannelId));
    assert.equal(SINGLE.list().length, 1);

    const D = await serveHost('node-d', 2);
    const RAID = createChannelDirectory({
        instances: [D],
        maxChannels: 2,
        placements: [
            { channelId: 'raid-previous', instanceId: D.id },
            { channelId: 'raid-alternate', instanceId: D.id },
        ],
    });
    const RAID_REENTRY = { previousChannelId: 'raid-previous' };
    const ORIGINAL = await RAID.assign();
    assert.equal(ORIGINAL.route.channelId, RAID_REENTRY.previousChannelId);
    const ORIGINAL_CONNECTION = claim(ORIGINAL);
    const ORIGINAL_BATTLE = ROUTES.get(ORIGINAL.route.channelId);
    ORIGINAL_BATTLE.startBattle();
    assert(seat(ORIGINAL).disconnect(ORIGINAL.ticket, ORIGINAL_CONNECTION.connection));
    now += 100;
    assert.deepEqual(seat(ORIGINAL).tryResume(ORIGINAL.ticket), { status: 'invalid-session' });
    const ALTERNATE = await RAID.assign(RAID_REENTRY);
    assert.equal(ALTERNATE.route.channelId, 'raid-alternate');
    ORIGINAL_BATTLE.resetBattle();
    const PREFERRED = await RAID.assign(RAID_REENTRY);
    assert.equal(PREFERRED.route.channelId, ALTERNATE.route.channelId);

    const E = await serveHost('node-e', 1);
    const LEGACY = createChannelDirectory({
        instances: [{ ...E, reserveIfReset: undefined }],
        maxChannels: 1,
        placements: [{ channelId: 'legacy', instanceId: E.id }],
    });
    assert.equal((await LEGACY.assign({ previousChannelId: 'legacy' })).status, 'full');
    assert.equal((await LEGACY.assign({ previousChannelId: 'unknown' })).status, 'assigned');

    console.log('24 concurrent admissions: 3 channels across 2 HTTP instances, no overbooking');
    console.log('Original-channel reconnect, single slot race, expiry, retirement, tick isolation: PASS');
    console.log('Expired reentry, live battle avoidance, reset reuse, and legacy port: PASS');
} finally {
    for (const { runtime: RUNTIME } of ROUTES.values()) {
        RUNTIME.close();
    }
    for (const SERVER of SERVERS) {
        SERVER.close();
    }
}
