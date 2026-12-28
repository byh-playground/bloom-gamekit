import { log } from 'node:console';
import assert from 'node:assert/strict';
import { MultiplayerController, RenderObject } from '../../../dist/multiplayer.js';

class ThreeProfiles {
    static clock() {
        return wallMs;
    }

    static pinmoriExample() {
        const ONLINE = new MultiplayerController({
            protocol: 'pinmori-expedition-7',
            tickRate: 10,
            topology: 'star-command',
            profile: 'interpolated',
            now: ThreeProfiles.clock,
        });
        class Pose extends RenderObject {
            static renderSchema = { x: Pose.POSITION_X };
        }
        const POSITION = { x: 0 };
        const HOST = ONLINE.createHost({ group: REGION });
        const REPLICA = ONLINE.createReplica({
            group: REGION,
            step: ({ commands }) => {
                POSITION.x += commands[0]?.payload[0] ?? 0;
            },
        });
        const VIEW = ONLINE.createPresentation();
        const CONNECTION = {
            connected: true,
            get confirmedBacklog() {
                return REPLICA.sealedThrough - REPLICA.tick;
            },
            lastTickReceivedAt: 100,
        };
        function capture(now) {
            ONLINE.capturePresentation(
                VIEW,
                {
                    revision: 1,
                    sequence: REPLICA.tick,
                    timeMs: REPLICA.tick * ONLINE.settings.tickMs,
                    mode: REPLICA.tick === 0 ? 'reset' : 'continuous',
                    entities: [{ id: 'pose', generation: 0, type: Pose, source: POSITION }],
                },
                now,
                CONNECTION,
            );
        }
        assert.equal(HOST.submit('a', 0, Uint8Array.of(10)), 0);
        capture(0);
        REPLICA.receive('a', HOST.seal(1));
        assert.equal(ONLINE.advanceFrame({ now: 100, replica: REPLICA, onApplied: capture }), 1);
        assert.equal(ONLINE.readPresentation(VIEW, 120, CONNECTION).modelFor(POSITION).x, 2);
        assert.equal(ONLINE.settings.tickMs, 100);
        assert.throws(() => ONLINE.createPeerSession(), /topology/);
        return 'Pinmori: central command 10 TPS, interpolation and same-bundle RenderObject';
    }

    static discreteExample() {
        const ONLINE = new MultiplayerController({
            protocol: 'arcade-confirmed-1',
            tickRate: 30,
            topology: 'star-command',
            profile: 'discrete',
        });
        const HOST = ONLINE.createHost({ group: REGION });
        const APPLIED = [];
        const REPLICA = ONLINE.createReplica({ group: REGION, step: ({ tick }) => APPLIED.push(tick) });
        const FRAME_MS = ONLINE.settings.tickMs;
        REPLICA.receive('a', HOST.seal(1));
        assert.equal(ONLINE.advanceFrame({ now: 0, replica: REPLICA }), 0);
        REPLICA.receive('a', HOST.seal(2));
        assert.equal(ONLINE.advanceFrame({ now: FRAME_MS, replica: REPLICA }), 1);
        assert.equal(ONLINE.advanceFrame({ now: FRAME_MS + 1, replica: REPLICA }), 0);
        assert.equal(ONLINE.advanceFrame({ now: FRAME_MS * 2, replica: REPLICA }), 1);
        assert.equal(ONLINE.advanceFrame({ now: FRAME_MS * 3, replica: REPLICA }), 0);
        assert.deepEqual(APPLIED, [0, 1]);
        assert.equal(ONLINE.createPresentation(), null);
        assert.equal(ONLINE.settings.playout.maxReserveTicks, 3);
        return '30 TPS discrete: waits for initial reserve, preserves tick order without interpolation';
    }

    static rallyExample() {
        const ONLINE = new MultiplayerController({
            protocol: 'rally-lockstep-example-1',
            tickRate: 20,
            topology: 'peer-lockstep',
            now: ThreeProfiles.clock,
        });
        const MAIL = [[], []];
        const LISTENERS = [null, null];
        const STATES = [new Uint8Array(2), new Uint8Array(2)];
        function link(index) {
            return {
                send(data) {
                    MAIL[1 - index].push(new Uint8Array(data));
                    return true;
                },
                subscribe(fn) {
                    LISTENERS[index] = fn;
                    return () => {
                        LISTENERS[index] = null;
                    };
                },
            };
        }
        function flush(index) {
            for (const PACKET of MAIL[index].splice(0)) {
                LISTENERS[index]?.(PACKET);
            }
        }
        function adapter(index) {
            const STATE = STATES[index];
            return {
                saveInto(out) {
                    out.write(STATE);
                },
                load(bytes) {
                    STATE.set(bytes);
                },
                validateSnapshot: (bytes) => bytes.length === STATE.length,
                step(frame) {
                    assert.equal(
                        frame.inputs.some((input) => input.predicted),
                        false,
                    );
                    STATE[0] = STATE[0] + frame.inputs.reduce((total, input) => total + input.input[0], 0);
                    STATE[1]++;
                },
            };
        }
        const HOST = ONLINE.createPeerSession({
            localPlayerId: 'host',
            sessionId: 'duel-1',
            seed: 1,
            inputSize: 1,
            adapter: adapter(0),
            link: link(0),
        });
        const GUEST = ONLINE.createPeerSession({
            localPlayerId: 'guest',
            sessionId: 'duel-1',
            seed: 1,
            inputSize: 1,
            adapter: adapter(1),
            link: link(1),
        });
        const LOOPS = [HOST, GUEST].map((session, index) =>
            ONLINE.createPeerLoop({
                session,
                getInput: () => Uint8Array.of(index + 1),
            }),
        );
        try {
            assert.equal(HOST.profile.mode, 'lockstep');
            assert.equal(HOST.profile.rollbackWindowTicks, 0);
            assert.equal(HOST.profile.minInputDelayTicks, 2);
            assert.equal(HOST.profile.maxInputDelayTicks, 6);
            assert.throws(() => ONLINE.createReplica({}), /topology/);
            for (wallMs = 0; wallMs <= 2000; wallMs += 50) {
                flush(0);
                flush(1);
                LOOPS[0].pulse(wallMs, { render: false });
                LOOPS[1].pulse(wallMs, { render: false });
            }
            assert(HOST.tick >= 10 && GUEST.tick >= 10);
            const HELD = HOST.tick;
            for (; wallMs <= 2900; wallMs += 50) {
                // Neither side manufactures remote input while the guest is offline.
                LOOPS[0].pulse(wallMs, { render: false });
            }
            assert(HOST.tick < HELD + 10);
            for (; wallMs <= 5100; wallMs += 50) {
                flush(0);
                flush(1);
                LOOPS[0].pulse(wallMs, { render: false });
                LOOPS[1].pulse(wallMs, { render: false });
            }
            assert(HOST.tick > HELD + 10 && GUEST.tick > HELD + 10);
            for (let i = 0; i < 8 && HOST.tick !== GUEST.tick; i++) {
                flush(0);
                flush(1);
                const LOWER = HOST.tick < GUEST.tick ? 0 : 1;
                LOOPS[LOWER].pulse(wallMs, { render: false });
                wallMs += 50;
            }
            assert.equal(HOST.tick, GUEST.tick);
            assert.deepEqual(STATES[0], STATES[1]);
            return 'Rally: strict two-peer 20 TPS lockstep, waits for absent input, resumes without prediction';
        } finally {
            HOST.close();
            GUEST.close();
        }
    }
}

let wallMs = 0;

const REGION = { id: 'field', epoch: 1, hostId: 'a', players: ['a'] };

log('PASS', ThreeProfiles.pinmoriExample());
log('PASS', ThreeProfiles.discreteExample());
log('PASS', ThreeProfiles.rallyExample());
