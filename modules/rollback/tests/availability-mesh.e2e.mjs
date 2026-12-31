import assert from 'node:assert/strict';
import { createRoomSession } from '../../../dist/rollback.js';

class PartialMeshFixture {
    constructor() {
        this.now = 0;
        this.events = [];
        this.sent = [];
        this.world = 9;
        this.listeners = new Set();
        this.room = {
            localPlayerId: 'B',
            sessionId: 'partial-mesh',
            coordinatorId: 'A',
            epoch: 2,
            resumed: true,
            players: ['A', 'B', 'C', 'D'],
            transports: new Map(),
            subscribe: (fn) => {
                this.listeners.add(fn);
                return () => this.listeners.delete(fn);
            },
            connectMesh: () => Promise.resolve(),
            setRoster: () => {},
            close: () => {},
        };
        this.connect('A');
        this.session = createRoomSession({
            mode: 'online',
            room: this.room,
            simulationVersion: 'partial-mesh-v1',
            inputSize: 1,
            clock: () => this.now,
            adapter: {
                saveInto: (out) => out.write(Uint8Array.of(this.world)),
                load: (bytes) => {
                    this.world = bytes[0];
                },
                validateSnapshot: () => true,
                applyMembership: () => {},
                step: () => {},
            },
            availability: { mode: 'available' },
            onEvent: (event) => this.events.push(event),
        });
    }
    connect(id) {
        const TRANSPORT = {
            ...(id === 'A' ? {} : { state: 'open' }),
            send: (bytes) => {
                this.sent.push({ id, bytes });
                return true;
            },
            subscribe: () => () => {},
        };
        this.room.transports.set(id, TRANSPORT);
        for (const FN of this.listeners) {
            FN({ type: 'peer-connected', peerId: id, transport: TRANSPORT });
        }
    }
    disconnect(id) {
        this.room.transports.delete(id);
        for (const FN of this.listeners) {
            FN({ type: 'peer-disconnected', peerId: id });
        }
    }
    probe(nonce, leader = 'A', participants = ['A', 'B', 'C']) {
        this.session._incoming.push({
            from: leader,
            value: {
                op: 'availability-probe',
                sessionId: this.session.sessionId,
                contract: this.session.contract,
                round: nonce,
                participants,
                leader,
                reason: 'resume',
            },
        });
        this.session.poll(this.now);
    }
}
const FIXTURE = new PartialMeshFixture();
try {
    FIXTURE.probe('1'.repeat(32));
    assert.ok(!FIXTURE.session.failure, 'partial mesh must not cause membership failure');
    assert.equal(FIXTURE.session._availability.round, null, 'partial mesh cannot enter round/vote');
    FIXTURE.connect('C');
    FIXTURE.probe('2'.repeat(32), 'C', ['B', 'C']);
    assert.ok(!FIXTURE.session.failure);
    assert.equal(FIXTURE.session._availability.round?.id, '2'.repeat(32), 'complete mesh admits next probe');
    FIXTURE.probe('4'.repeat(32), 'A', ['A', 'B', 'C', 'D']);
    assert.equal(
        FIXTURE.session._availability.round?.id,
        '2'.repeat(32),
        'incomplete lower-ID probe cannot displace healthy current round',
    );
    // A boundary may have prepared/staged state before the required edge drops.
    let cancelled = false;
    FIXTURE.session._transition = {
        availability: true,
        applied: true,
        stageJob: {
            cancel() {
                cancelled = true;
            },
        },
    };
    FIXTURE.session._availability.round.pendingCommit = { hash: 0 };
    FIXTURE.world = 42;
    const OLD_LINK = FIXTURE.session._links.get('C');
    const ACTIVITY = {
        ...FIXTURE.session._availability.summary(FIXTURE.now),
        op: 'availability-activity',
        sessionId: FIXTURE.session.sessionId,
        contract: FIXTURE.session.contract,
    };
    FIXTURE.session._availability.handle('C', ACTIVITY, FIXTURE.now);
    assert.equal(FIXTURE.session._availability.peers.has('C'), true);
    FIXTURE.session._incoming.push({ from: 'C', link: OLD_LINK, value: ACTIVITY });
    FIXTURE.disconnect('C');
    assert.equal(FIXTURE.session._availability.peers.has('C'), false);
    FIXTURE.connect('C');
    FIXTURE.now += 10;
    FIXTURE.session.poll(FIXTURE.now);
    assert.ok(!FIXTURE.session.failure, 'mid-round lost edge is recoverable');
    assert.equal(FIXTURE.session._availability.round, null, 'lost edge invalidates active round');
    assert.equal(FIXTURE.session._transition, null, 'staged transition discarded');
    assert.equal(cancelled, true, 'pending stage job cancelled');
    assert.equal(FIXTURE.world, 9, 'pre-probe original snapshot restored');
    assert.equal(FIXTURE.session.epoch, 2, 'committed epoch unchanged');
    assert.equal(
        FIXTURE.session._availability.peers.has('C'),
        false,
        'old queued activity cannot authenticate new edge',
    );
    FIXTURE.probe('3'.repeat(32));
    assert.ok(!FIXTURE.session.failure);
    assert.equal(FIXTURE.session._availability.round?.id, '3'.repeat(32), 'subsequent full mesh can retry');
    console.log('Availability partial mesh: deferred probe, lost edge cancellation, healthy retry');
} finally {
    FIXTURE.session.close();
}
