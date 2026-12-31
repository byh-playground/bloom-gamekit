import assert from 'node:assert/strict';
import { createRoomSession, profiles } from '../../../dist/rollback.js';
import { createValueCodec } from '../../../dist/deterministic.js';

class ControlWorld {
    constructor() {
        this.state = { tick: 0, epoch: -1, players: [], active: [], value: 0, commands: [] };
        this.codec = createValueCodec();
        this.maxStepTick = -1;
        this.steps = 0;
    }
    saveInto(out) {
        this.codec.encodeInto(this.state, out);
    }
    load(bytes) {
        this.state = this.codec.decode(bytes);
    }
    validateSnapshot(bytes, context) {
        return this.codec.decode(bytes).tick === context.tick;
    }
    applyMembership(change) {
        assert.equal(change.tick, this.state.tick);
        this.state.epoch = change.epoch;
        this.state.players = [...change.players];
        this.state.active = [...(change.activePlayers ?? change.players)];
    }
    step(frame) {
        assert.equal(frame.tick, this.state.tick);
        assert.equal(frame.membershipEpoch, this.state.epoch);
        this.maxStepTick = Math.max(this.maxStepTick, frame.tick);
        this.steps++;
        this.state.value += frame.inputs.reduce((sum, input) => sum + input.input[0], 0);
        for (const INPUT of frame.inputs) {
            for (const COMMAND of INPUT.commands) {
                assert.equal(COMMAND.executeTick, frame.tick);
                this.state.commands.push({
                    tick: frame.tick,
                    sequence: COMMAND.sequence,
                    from: INPUT.playerId,
                    value: COMMAND.payload[0],
                });
            }
        }
        this.state.tick++;
    }
}
class PumpMesh {
    constructor() {
        this.ids = ['A', 'B', 'C', 'D'];
        this.now = 0;
        this.queue = [];
        this.worlds = this.ids.map(() => new ControlWorld());
        this.rooms = this.ids.map((id) => {
            const LISTENERS = new Set();
            return {
                localPlayerId: id,
                sessionId: 'control-only-mesh',
                coordinatorId: 'A',
                epoch: 0,
                players: [...this.ids],
                transports: new Map(),
                listeners: LISTENERS,
                subscribe: (fn) => {
                    LISTENERS.add(fn);
                    return () => LISTENERS.delete(fn);
                },
                connectMesh: () => Promise.resolve(),
                setRoster(value) {
                    Object.assign(this, value);
                },
                close() {},
            };
        });
        for (let a = 0; a < this.ids.length; a++) {
            for (let b = a + 1; b < this.ids.length; b++) {
                this.connect(a, b);
            }
        }
        this.sessions = this.rooms.map((room, index) => this.createSession(room, index));
    }
    createSession(room, index) {
        return createRoomSession({
            mode: 'online',
            room,
            simulationVersion: 'control-only-v1',
            inputSize: 1,
            profile: {
                ...profiles.action,
                tickRate: 20,
                baseInputDelayTicks: 0,
                adaptiveInputDelay: false,
                pacingPolicy: 'none',
            },
            availability: { mode: 'available' },
            adapter: this.worlds[index],
            clock: () => this.now,
        });
    }
    connect(a, b) {
        const A = this.rooms[a],
            B = this.rooms[b];
        const TO_A = this.transport(B, A),
            TO_B = this.transport(A, B);
        A.transports.set(B.localPlayerId, TO_B);
        B.transports.set(A.localPlayerId, TO_A);
        for (const FN of A.listeners) {
            FN({ type: 'peer-connected', peerId: B.localPlayerId, transport: TO_B });
        }
        for (const FN of B.listeners) {
            FN({ type: 'peer-connected', peerId: A.localPlayerId, transport: TO_A });
        }
    }
    transport(from, to) {
        const LISTENERS = new Set();
        const OWNER = this;
        return {
            state: 'open',
            send(data) {
                const TARGET = to.transports.get(from.localPlayerId);
                if (!TARGET || from.transports.get(to.localPlayerId) !== this) {
                    return false;
                }
                OWNER.queue.push({ to, from, target: TARGET, bytes: data.slice() });
                return true;
            },
            subscribe(fn) {
                LISTENERS.add(fn);
                return () => LISTENERS.delete(fn);
            },
            receive(data) {
                for (const FN of LISTENERS) {
                    FN(data);
                }
            },
        };
    }
    disconnect(a, b) {
        const A = this.rooms[a],
            B = this.rooms[b];
        A.transports.delete(B.localPlayerId);
        B.transports.delete(A.localPlayerId);
        for (const FN of A.listeners) {
            FN({ type: 'peer-disconnected', peerId: B.localPlayerId });
        }
        for (const FN of B.listeners) {
            FN({ type: 'peer-disconnected', peerId: A.localPlayerId });
        }
    }
    partition() {
        for (const A of [0, 1]) {
            for (const B of [2, 3]) {
                this.disconnect(A, B);
            }
        }
    }
    pulse(action) {
        this.sessions.forEach(action);
        for (const P of this.queue.splice(0)) {
            if (P.to.transports.get(P.from.localPlayerId) === P.target) {
                P.target.receive(P.bytes);
            }
        }
        this.now += 50;
        assert.ok(
            this.sessions.every((s) => !s.failure),
            JSON.stringify(this.sessions.map((s) => s.failure)),
        );
    }
    until(action, predicate, max, label) {
        for (let n = 0; n < max; n++) {
            this.pulse(action);
            if (predicate()) {
                return;
            }
        }
        throw new Error(
            label +
                ': ' +
                JSON.stringify(
                    this.sessions.map((s) => ({
                        tick: s.tick,
                        active: s.activePlayers,
                        epoch: s.epoch,
                        branch: s.metrics.branch,
                        pumping: s._availability.summary(this.now).pumping,
                        round: s._availability.round?.participants,
                    })),
                ),
        );
    }
    start() {
        this.until(
            (s) => s.advance(Uint8Array.of(1)),
            () => this.sessions.every((s) => s.confirmedTick >= 20),
            500,
            'four peers advance',
        );
    }
    joinedThree() {
        const JOINED = this.sessions.slice(0, 3);
        return (
            JOINED.every((s) => s.activePlayers.join() === 'A,B,C' && s.status === 'running') &&
            new Set(JOINED.map((s) => s.metrics.branch)).size === 1
        );
    }
    close() {
        this.sessions.forEach((s) => s.close());
    }
}
const POLL_ONLY = new PumpMesh();
try {
    POLL_ONLY.start();
    POLL_ONLY.partition();
    for (let i = 0; i < 200; i++) {
        POLL_ONLY.pulse((s) => s.poll());
    }
    assert.ok(
        POLL_ONLY.sessions.every((s) => !s._availability.summary(POLL_ONLY.now).pumping),
        'poll alone does not keep input participation alive',
    );
    POLL_ONLY.connect(0, 2);
    POLL_ONLY.connect(1, 2);
    for (let i = 0; i < 220; i++) {
        POLL_ONLY.pulse((s) => s.poll());
    }
    assert.equal(POLL_ONLY.joinedThree(), false, 'poll-only reproduction remains without 3-party recovery');
} finally {
    POLL_ONLY.close();
}

const MESH = new PumpMesh();
try {
    MESH.start();
    const LAST_SIM_TICK = Math.max(...MESH.sessions.map((s) => s.tick));
    const HELD = MESH.sessions.map((s) => s._lastInput[0]);
    MESH.partition();
    let guardRace = false;
    for (let i = 0; i < 200; i++) {
        MESH.pulse((s) => {
            const R = s._availability.round;
            const COMMIT_PENDING =
                s._incoming.some((msg) => msg.value?.op === 'availability-commit') &&
                R?.staged.size === R?.participants.length &&
                s._transition?.applied;
            if (!guardRace && s.activePlayers.length === 4 && COMMIT_PENDING) {
                const RESULT = s.advance(Uint8Array.of(255), {
                    minimumActivePlayers: 3,
                    commands: [Uint8Array.of(99)],
                });
                if (s.activePlayers.length < 3) {
                    assert.equal(RESULT.status, 'held', 'post-poll minimum guard stops subquorum simulation');
                    assert.equal(
                        RESULT.commandSubmission,
                        undefined,
                        'guarded rejected command has no reservation receipt',
                    );
                    guardRace = true;
                }
            } else {
                s.pumpControl();
            }
        });
    }
    assert.ok(guardRace, 'actual queued membership commit crossed threshold inside advance');
    assert.ok(
        MESH.sessions.every((s) => s.activePlayers.length === 2),
        'existing availability policy can select 2+2 branches',
    );
    assert.ok(
        MESH.sessions.every((s) => s._availability.summary(MESH.now).pumping),
        'control pump remains participating beyond input grace',
    );
    assert.ok(
        MESH.sessions.every((s) => s.tick <= LAST_SIM_TICK),
        'control-only pump does not advance new simulation ticks',
    );
    assert.ok(
        MESH.worlds.every((w) => w.maxStepTick < LAST_SIM_TICK),
        'only old checkpoint replay possible during control pump',
    );
    assert.deepEqual(
        MESH.sessions.map((s) => s._lastInput[0]),
        HELD,
        'no rejected input retained by post-poll guard',
    );
    // On a stable branch, repeated control pulses also leave the actual capture
    // sequence and adapter step count unchanged (not only the public tick).
    const CAPTURES = MESH.sessions.map((s) => s.localCaptureSequence);
    const STEPS = MESH.worlds.map((w) => w.steps);
    const TICKS = MESH.sessions.map((s) => s.tick);
    for (let i = 0; i < 20; i++) {
        MESH.pulse((s) => s.pumpControl());
    }
    assert.deepEqual(
        MESH.sessions.map((s) => s.localCaptureSequence),
        CAPTURES,
        'pump creates no input captures',
    );
    assert.deepEqual(
        MESH.worlds.map((w) => w.steps),
        STEPS,
        'stable control pump executes no new simulation frames',
    );
    assert.deepEqual(
        MESH.sessions.map((s) => s.tick),
        TICKS,
    );

    MESH.connect(0, 2);
    for (let i = 0; i < 100; i++) {
        MESH.pulse((s) => s.pumpControl());
    }
    assert.equal(MESH.joinedThree(), false, 'partial mesh cannot commit full rejoin');
    MESH.connect(1, 2);
    MESH.until(
        (s) => s.pumpControl(),
        () => MESH.joinedThree(),
        500,
        'three reconnect using control plane only',
    );
    const JOINED = MESH.sessions.slice(0, 3);
    assert.ok(
        JOINED.every((s) => s.tick <= LAST_SIM_TICK),
        'reconnection restores stable progress without speculative advance',
    );
    assert.equal(new Set(JOINED.map((s) => s.getStateHash())).size, 1, 'same confirmed recovered state');
    assert.ok(
        MESH.worlds.slice(0, 3).every((w) => w.state.commands.length === 0),
        'rejected pre-poll one-shot never migrates into restored majority',
    );
    const BEFORE = JOINED[0].tick;
    let receipt;
    MESH.pulse((s, i) => {
        if (i === 0) {
            receipt = s.advance(Uint8Array.of(2), {
                minimumActivePlayers: 3,
                commands: [Uint8Array.of(7)],
            }).commandSubmission;
        } else if (i < 3) {
            s.advance(Uint8Array.of(2), { minimumActivePlayers: 3 });
        } else {
            s.pumpControl();
        }
    });
    assert.equal(receipt?.status, 'submitted', 'healthy majority atomically reserves command batch');
    assert.equal(receipt.commandSequences.length, 1);
    const COMMAND = receipt.commands[0];
    assert.ok(COMMAND.executeTick >= BEFORE, 'receipt exposes global reservation tick');
    MESH.until(
        (s, i) => (i < 3 ? s.advance(Uint8Array.of(2), { minimumActivePlayers: 3 }) : s.pumpControl()),
        () => JOINED.every((s) => s.confirmedTick >= Math.max(BEFORE + 4, COMMAND.executeTick)),
        500,
        'advance resumes above caller quorum',
    );
    assert.ok(JOINED.every((s) => s._lastInput[0] === 2));
    assert.ok(
        MESH.worlds
            .slice(0, 3)
            .every(
                (w) =>
                    w.state.commands.length === 1 &&
                    w.state.commands[0].tick === COMMAND.executeTick &&
                    w.state.commands[0].sequence === COMMAND.sequence &&
                    w.state.commands[0].from === 'A' &&
                    w.state.commands[0].value === 7,
            ),
        'accepted one-shot executes exactly once at its receipt tick, rejected one never executes',
    );

    assert.throws(() => JOINED[0].advance(Uint8Array.of(1), { minimumActivePlayers: 0 }), /minimumActivePlayers/);
    console.log(
        JSON.stringify({
            passed: true,
            guardRace,
            priorTick: LAST_SIM_TICK,
            reconnectedTick: BEFORE,
            advancedTick: JOINED[0].tick,
            acceptedCommandTick: COMMAND.executeTick,
            acceptedCommandSequence: COMMAND.sequence,
            branch: JOINED[0].metrics.branch,
        }),
    );
} finally {
    MESH.close();
}

// A fresh transport resume can report a newer coordinator than the retained
// availability anchor. The certificate must not depend on that local anchor.
const RELOAD = new PumpMesh();
try {
    RELOAD.start();
    RELOAD.partition();
    RELOAD.until(
        (s) => s.pumpControl(),
        () => RELOAD.sessions.every((s) => s.activePlayers.length === 2),
        500,
        'isolated retained branches',
    );
    RELOAD.disconnect(2, 3);
    RELOAD.sessions[2].close();
    RELOAD.worlds[2] = new ControlWorld();
    Object.assign(RELOAD.rooms[2], { coordinatorId: 'B', epoch: 1, resumed: true });
    RELOAD.sessions[2] = RELOAD.createSession(RELOAD.rooms[2], 2);
    assert.equal(RELOAD.sessions[0]._availability.anchorId, 'A');
    assert.equal(RELOAD.sessions[1]._availability.anchorId, 'A');
    assert.equal(RELOAD.sessions[2]._availability.anchorId, 'B');
    assert.ok(RELOAD.sessions[2]._availability.recovering);
    RELOAD.connect(0, 2);
    RELOAD.connect(1, 2);
    RELOAD.until(
        (s) => s.pumpControl(),
        () => RELOAD.joinedThree(),
        500,
        'fresh replica with different local anchor certifies retained decision',
    );
    assert.equal(new Set(RELOAD.sessions.slice(0, 3).map((s) => s.getStateHash())).size, 1);
    console.log('availability fresh replica with different anchor restored exact hash');
} finally {
    RELOAD.close();
}
