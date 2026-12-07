import assert from 'node:assert/strict';
import { createStarTransports, createWebSocketTransport } from '../../../dist/transport.js';
import {
    createRegionInputHost,
    createRegionInputReplica,
    createRegionInputRelay,
    createRegionInputClient,
    createRegionTransition,
} from '../../../dist/region-sync.js';

// Deterministic in-memory WebSocket-shaped links, not real network measurement.
class MemorySocket extends EventTarget {
    readyState = 1;
    bufferedAmount = 0;
    sentBytes = 0;
    sentFrames = 0;
    send(data) {
        this.sentBytes += data.byteLength;
        this.sentFrames++;
        const COPY = Uint8Array.from(data);
        queueMicrotask(() => {
            if (this.peer.readyState === 1) {
                this.peer.dispatchEvent(new MessageEvent('message', { data: COPY.buffer }));
            }
        });
    }
    close() {
        this.readyState = 3;
        this.dispatchEvent(new Event('close'));
    }
}

function pair() {
    const A = new MemorySocket();
    const B = new MemorySocket();
    A.peer = B;
    B.peer = A;
    return {
        a: createWebSocketTransport({ socket: A }),
        b: createWebSocketTransport({ socket: B }),
        aSocket: A,
        bSocket: B,
    };
}

async function flush() {
    for (let i = 0; i < 4; i++) {
        await Promise.resolve();
    }
}

const PLAYERS = ['alice', 'bob', 'carol'];
const PHYSICAL = new Map();
const ROUTERS = new Map();
const PAIRS = new Map();
try {
    for (const PLAYER of PLAYERS) {
        const LINK = pair();
        PAIRS.set(PLAYER, LINK);
        PHYSICAL.set(PLAYER, LINK.a);
    }
    const RELAY = createStarTransports({
        players: PLAYERS,
        localPlayerId: 'relay',
        hostPlayerId: 'relay',
        externalHost: true,
        sessionId: 'fixed-game',
        physicalTransports: PHYSICAL,
    });
    ROUTERS.set('relay', RELAY);
    assert.equal(RELAY.transports.size, 0);
    for (const PLAYER of PLAYERS) {
        ROUTERS.set(
            PLAYER,
            createStarTransports({
                players: PLAYERS,
                localPlayerId: PLAYER,
                hostPlayerId: 'relay',
                externalHost: true,
                sessionId: 'fixed-game',
                physicalTransports: new Map([['relay', PAIRS.get(PLAYER).b]]),
            }),
        );
    }
    const DELIVERED = [];
    for (const PLAYER of PLAYERS) {
        assert.equal(ROUTERS.get(PLAYER).transports.size, 2);
        for (const [REMOTE, TRANSPORT] of ROUTERS.get(PLAYER).transports) {
            TRANSPORT.subscribe((data) => DELIVERED.push([REMOTE, PLAYER, data.length, data[0]]));
        }
    }
    // The unchanged rollback transport contract also carries large control/snapshot chunks.
    const LARGE = new Uint8Array(16384);
    LARGE[0] = 7;
    assert.equal(ROUTERS.get('alice').transports.get('carol').send(LARGE), true);
    assert.equal(ROUTERS.get('bob').transports.get('alice').send(Uint8Array.of(9)), true);
    await flush();
    assert.deepEqual(DELIVERED, [
        ['alice', 'carol', 16384, 7],
        ['bob', 'alice', 1, 9],
    ]);
    assert.equal(RELAY.metrics.forwardedFrames, 3);
} finally {
    for (const ROUTER of ROUTERS.values()) {
        ROUTER.close();
    }
    for (const LINK of PAIRS.values()) {
        LINK.a.close();
        LINK.b.close();
    }
}

// A dedicated sequencer is never a player, and no server world is created.
const GROUP = { id: 'region', epoch: 5, hostId: 'relay', hostKind: 'server', players: PLAYERS };
const HOST = createRegionInputHost({ group: GROUP });
assert.equal(HOST.submit('relay', 0, Uint8Array.of(9)), false);
const ERRORS = [];
const RELAY = createRegionInputRelay({ host: HOST, onPeerError: (_error, playerId) => ERRORS.push(playerId) });
const CLIENTS = new Map();
for (const PLAYER of PLAYERS) {
    const LINK = pair();
    let total = 0;
    const REPLICA = createRegionInputReplica({
        group: GROUP,
        step({ commands }) {
            total++;
            for (const COMMAND of commands) {
                total += COMMAND.payload[0];
            }
        },
    });
    RELAY.attach(PLAYER, LINK.a);
    const CLIENT = createRegionInputClient({ replica: REPLICA, localPlayerId: PLAYER, transport: LINK.b });
    CLIENTS.set(PLAYER, { client: CLIENT, replica: REPLICA, link: LINK, total: () => total });
}
assert.equal(CLIENTS.get('alice').client.submit(0, Uint8Array.of(3)), true);
assert.equal(CLIENTS.get('bob').client.submit(0, Uint8Array.of(5)), true);
await flush();
assert.equal(HOST.pendingCount, 2);
const FIRST = RELAY.publish(3);
assert.equal(FIRST.packet.commands.length, 2);
assert.deepEqual(FIRST.failedPlayers, []);
await flush();
for (const ENTRY of CLIENTS.values()) {
    ENTRY.replica.advance(3);
    assert.equal(ENTRY.total(), 11);
}
// One slow link must not stop other clients or the sequencer.
const SLOW = CLIENTS.get('carol');
SLOW.link.aSocket.bufferedAmount = 2 * 1024 * 1024;
const SECOND = RELAY.publish(4);
assert.deepEqual(SECOND.failedPlayers, ['carol']);
assert.deepEqual(ERRORS, ['carol']);
assert.equal(RELAY.size, 2);
await flush();
for (const PLAYER of ['alice', 'bob']) {
    const ENTRY = CLIENTS.get(PLAYER);
    ENTRY.replica.advance(4);
    assert.equal(ENTRY.total(), 12);
}
assert.equal(SLOW.replica.advance(4), 0);
assert.equal(HOST.nextTick, 4);
const CHANGE = createRegionTransition({
    id: 'split',
    tick: 4,
    sources: [{ group: GROUP }],
    targets: [
        {
            group: { ...GROUP, id: 'new-region', epoch: 6, players: ['alice', 'bob'] },
            sourceIds: ['region'],
        },
    ],
});
CHANGE.confirmSource('region', 'alice', 4);
assert.equal(CHANGE.requiresSnapshot('new-region'), false);
CHANGE.abort();
RELAY.close();
for (const ENTRY of CLIENTS.values()) {
    ENTRY.client.close();
    ENTRY.link.a.close();
    ENTRY.link.b.close();
}
console.log('External rollback relay and input-only server host: PASS');
