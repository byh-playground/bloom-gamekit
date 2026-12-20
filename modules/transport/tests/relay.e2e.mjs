import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { ActionState } from '../../../dist/input.js';
import { createMultiplayerInputBridge } from '../../../dist/multiplayer.js';
import {
    createHttpMultiplayerProbe,
    createMultiplayerAvailability,
    createStarTransports,
    createWebSocketTransport,
    matchesMultiplayerVersion,
} from '../../../dist/transport.js';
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
const RELAY = createRegionInputRelay({
    host: HOST,
    onPeerError: (_error, playerId) => ERRORS.push(playerId),
});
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
    const CLIENT = createRegionInputClient({
        replica: REPLICA,
        localPlayerId: PLAYER,
        transport: LINK.b,
    });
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

async function verifyImmediateInput() {
    const GROUP = {
        id: 'immediate',
        epoch: 0,
        hostId: 'relay',
        hostKind: 'server',
        players: ['a', 'b'],
    };
    const HOST = createRegionInputHost({ group: GROUP, options: { inputDelayTicks: 0 } });
    const RELAY = createRegionInputRelay({ host: HOST });
    const CLIENTS = GROUP.players.map((localPlayerId) => {
        const LINK = pair();
        const APPLIED = [];
        const REPLICA = createRegionInputReplica({
            group: GROUP,
            step({ commands }) {
                APPLIED.push(...commands.map((command) => Array.from(command.payload)));
            },
        });
        RELAY.attach(localPlayerId, LINK.a);
        const CLIENT = createRegionInputClient({
            replica: REPLICA,
            localPlayerId,
            transport: LINK.b,
        });
        return { link: LINK, replica: REPLICA, client: CLIENT, applied: APPLIED };
    });
    const PLAYER = CLIENTS[0];
    const ACTIONS = new ActionState();
    const REJECTED = [];
    let sequence = 0;
    let analog = 0;
    const BRIDGE = createMultiplayerInputBridge({
        actions: ACTIONS,
        readHeld: () => Uint8Array.of(1, Number(ACTIONS.sample('move').held), analog),
        encodeEdge(event) {
            if (event.action === 'dash' && event.kind !== 'released') {
                return Uint8Array.of(2);
            }
            return null;
        },
        submit: (payload) => PLAYER.client.submit(++sequence, payload),
        onRejected: (event) => REJECTED.push(event.kind),
    });
    try {
        assert.equal(BRIDGE.flush(), true);
        ACTIONS.set('move', 'KeyW', true);
        ACTIONS.set('move', 'KeyW', true);
        ACTIONS.set('move', 'ArrowUp', true);
        ACTIONS.releaseSource('KeyW');
        ACTIONS.pulse('dash');
        ACTIONS.pulse('dash');
        analog = 2;
        BRIDGE.flush();
        BRIDGE.flush();
        analog = 0;
        ACTIONS.releaseAll();
        assert.equal(PLAYER.link.bSocket.sentFrames, 6);
        assert.equal(HOST.nextTick, 0);
        assert.deepEqual(ACTIONS.sample('dash'), { held: false, pressed: true, released: true });
        await flush();
        assert.equal(HOST.pendingCount, 6);
        RELAY.publish(1);
        await flush();
        for (const ENTRY of CLIENTS) {
            assert.equal(ENTRY.replica.advance(1), 1);
            assert.equal(ENTRY.applied.join(';'), '1,0,0;1,1,0;2;2;1,1,2;1,0,0');
        }
        PLAYER.link.bSocket.bufferedAmount = 2 * 1024 * 1024;
        assert.equal(BRIDGE.command(Uint8Array.of(2)), false);
        assert.deepEqual(REJECTED, ['edge']);
        PLAYER.link.bSocket.bufferedAmount = 0;
        BRIDGE.dispose();
        ACTIONS.pulse('dash');
        assert.equal(BRIDGE.flush(), false);
        await flush();
        assert.equal(HOST.pendingCount, 0);
    } finally {
        BRIDGE.dispose();
        RELAY.close();
        for (const ENTRY of CLIENTS) {
            ENTRY.client.close();
            ENTRY.link.a.close();
            ENTRY.link.b.close();
        }
    }
    console.log(
        'Immediate input before seal; ordered edges, held dedupe, release and rejection: PASS',
    );
}
await verifyImmediateInput();

// Versioned clients recheck a live endpoint as the relay changes deployment and availability.
async function verifyMultiplayerAdmission() {
    const PROTOCOL = 'test-game-1';
    const LOCAL = { protocol: PROTOCOL, version: '2.3.4' };
    const OTHER_VERSION = { protocol: PROTOCOL, version: '2.3.5' };
    const OTHER_PROTOCOL = { ...LOCAL, protocol: 'test-game-2' };
    const LEGACY = { protocol: PROTOCOL };
    const READY = { ...LOCAL, available: true };
    let report = READY;
    const HTTP = createServer((_request, response) => {
        response.writeHead(report ? 200 : 503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(report));
    });
    HTTP.listen(0, '127.0.0.1');
    await once(HTTP, 'listening');
    const PROBE = createHttpMultiplayerProbe({
        url: `http://127.0.0.1:${HTTP.address().port}/health`,
    });
    const VERSIONED_GATE = createMultiplayerAvailability({ ...LOCAL, probe: PROBE });
    const LEGACY_GATE = createMultiplayerAvailability({ ...LEGACY, probe: PROBE });
    try {
        const CASES = [
            [READY, 'ready', 'ready'],
            [{ ...LOCAL, available: false }, 'unavailable', 'unavailable'],
            [{ ...OTHER_VERSION, available: true }, 'incompatible', 'ready'],
            [{ ...OTHER_VERSION, available: false }, 'incompatible', 'unavailable'],
            [{ ...LEGACY, available: false }, 'incompatible', 'unavailable'],
            [{ ...LEGACY, available: true }, 'incompatible', 'ready'],
            [{ ...OTHER_PROTOCOL, available: true }, 'incompatible', 'incompatible'],
            [null, 'unavailable', 'unavailable'],
            [READY, 'ready', 'ready'],
        ];
        for (const [BODY, EXPECTED_VERSIONED, EXPECTED_LEGACY] of CASES) {
            report = BODY;
            const [VERSIONED, UNVERSIONED] = await Promise.all([
                VERSIONED_GATE.check(),
                LEGACY_GATE.check(),
            ]);
            assert.deepEqual(VERSIONED, {
                status: EXPECTED_VERSIONED,
                canJoin: EXPECTED_VERSIONED === 'ready',
            });
            assert.deepEqual(UNVERSIONED, {
                status: EXPECTED_LEGACY,
                canJoin: EXPECTED_LEGACY === 'ready',
            });
        }
        assert.equal(matchesMultiplayerVersion(LOCAL, { ...LOCAL }), true);
        for (const REMOTE of [OTHER_VERSION, OTHER_PROTOCOL, LEGACY, undefined]) {
            assert.equal(matchesMultiplayerVersion(LOCAL, REMOTE), false);
        }
        assert.equal(matchesMultiplayerVersion(LEGACY, OTHER_VERSION), true);
        console.log(
            'Multiplayer admission: exact HTTP readiness, shared handshake match and legacy protocol gate PASS',
        );
    } finally {
        VERSIONED_GATE.close();
        LEGACY_GATE.close();
        await new Promise((resolve) => HTTP.close(resolve));
    }
}
await verifyMultiplayerAdmission();
