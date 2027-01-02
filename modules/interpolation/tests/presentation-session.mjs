import assert from 'node:assert/strict';
import { ActorRegistry, PointRenderObject, PresentationFrame, PresentationSession, RenderObject } from '../index.js';

class Metadata extends RenderObject {
    static renderSchema = { active: this.STEP, phase: this.STEP };
}

class NodePose extends RenderObject {
    static renderSchema = { x: this.LINEAR };
    static capture(out, node) {
        out.x = node.x;
    }
    static apply(node, pose) {
        node.x = pose.x;
    }
}

class SessionCases {
    static capture(
        session,
        timeMs,
        phase = 'idle',
        generation = 0,
        present = true,
        receiveMs = timeMs,
        revision = 0,
        mode = 'continuous',
    ) {
        return session.capture(
            { timeMs, revision, mode, metadata: { active: present, phase } },
            receiveMs,
            (roster) => {
                if (present) {
                    roster.point('root', { x: timeMs / 10, y: 2, z: 0 }, generation);
                    roster.pose(
                        'hand',
                        { x: timeMs / 10 + 1, y: 3, z: 0 },
                        { x: 0, y: 0, z: 0, w: timeMs % 100 ? -1 : 1 },
                        generation,
                    );
                    roster.scalar('weight', timeMs / 100, generation);
                }
            },
        );
    }

    static schemaAndAtomic() {
        assert.throws(() => new PresentationFrame(), /must be created by its session/);
        assert.throws(() => new PresentationSession({ stepMs: 50, metadataType: PointRenderObject }), /discrete/);
        const SESSION = new PresentationSession({ stepMs: 50, networked: true, metadataType: Metadata });
        assert.equal(SESSION.frame(0), null);
        assert.equal(
            SESSION.present(0, () => assert.fail('draw before first sample')),
            undefined,
        );
        assert.throws(
            () => SESSION.capture({ timeMs: 0, metadata: { active: true, phase: 'idle' } }, 0, async () => {}),
            /synchronous/,
        );
        assert.ok(SessionCases.capture(SESSION, 0));
        assert.equal(SESSION.frame(0), null);
        const BEFORE = SESSION.frame(50);
        assert.equal(BEFORE.require('root').x, 0);
        for (const SOURCE of [
            { x: 5, y: 2 },
            { x: 5, y: 2, z: 0, rawPose: 99 },
        ]) {
            assert.throws(
                () =>
                    SESSION.capture(
                        {
                            timeMs: 50,
                            metadata: { active: true, phase: 'idle' },
                            entities: [{ id: 'root', generation: 0, type: PointRenderObject, source: SOURCE }],
                        },
                        50,
                    ),
                /Missing render field|Undeclared render field/,
            );
            assert.equal(SESSION.latestTime, 0);
            assert.equal(BEFORE.require('root').x, 0);
        }
        assert.throws(
            () =>
                SESSION.capture(
                    { timeMs: 50, metadata: { active: true, phase: 'idle', rawPose: { x: 99 } }, entities: [] },
                    50,
                ),
            /Undeclared render field/,
        );
        assert.throws(
            () =>
                SESSION.capture({ timeMs: 50, metadata: { active: true, phase: 'idle' } }, 50, (roster) => {
                    roster.point('dup', { x: 1, y: 2, z: 3 });
                    roster.point('dup', { x: 1, y: 2, z: 3 });
                }),
            /unique presentation identity/,
        );
        assert.ok(SessionCases.capture(SESSION, 50, 'swing'));
        assert.throws(() => BEFORE.require('root'), /expired/);
        assert.ok(SessionCases.capture(SESSION, 50, 'confirmed'));
        assert.equal(SessionCases.capture(SESSION, 25), false);
        const FRAME = SESSION.frame(100);
        assert.equal(FRAME.metadata.phase, 'confirmed');
        assert.ok(Object.isFrozen(FRAME.metadata));
        assert.equal(FRAME.require('root').x, 5);
        assert.throws(() => FRAME.require('forgotten-sword'), /Unregistered presentation channel/);
        const Q = {},
            P = {};
        FRAME.pose('hand', P, Q);
        assert.equal(P.x, 6);
        assert.ok(Math.abs(Q.w) === 1);
        assert.equal(FRAME.scalar('weight'), 0.5);
        assert.throws(() => FRAME.scalar('hand'), /finite/);
        let escaped;
        SESSION.present(101, (frame) => {
            escaped = frame;
            frame.require('hand');
        });
        assert.throws(() => escaped.require('hand'), /expired/);
    }

    static topologyAndRollback() {
        const SESSION = new PresentationSession({ stepMs: 50, metadataType: Metadata });
        assert.ok(SessionCases.capture(SESSION, 0, 'a'));
        SESSION.frame(0);
        SESSION.frame(40);
        assert.ok(SessionCases.capture(SESSION, 50, 'old'));
        SESSION.frame(75);
        SESSION.frame(90);
        assert.ok(SessionCases.capture(SESSION, 100, 'new', 1));
        const OLD = SESSION.frame(125);
        assert.ok(OLD.has('root', 0));
        assert.equal(OLD.metadata.phase, 'old');
        assert.ok(Number.isFinite(OLD.require('root', 0).x));
        assert.throws(() => OLD.require('root', 1), /Unregistered/);
        // At a fractional display frame immediately before attachment birth, metadata must not select a not-yet-visible track.
        const EDGE = SESSION.frame(150 - 1e-8);
        assert.equal(EDGE.metadata.phase, 'old');
        assert.ok(EDGE.has('root', 0));
        EDGE.require('root', 0);
        const NEXT = SESSION.frame(150);
        assert.ok(NEXT.has('root', 1));
        assert.equal(NEXT.metadata.phase, 'new');
        assert.equal(NEXT.require('root', 1).x, 10);
        assert.ok(SessionCases.capture(SESSION, 150, 'gone', 1, false));
        const GONE = SESSION.frame(200);
        assert.equal(GONE.metadata.phase, 'gone');
        assert.equal(GONE.has('root', 1), false);
        assert.throws(() => GONE.require('root', 1), /Unregistered/);
        assert.throws(() => SessionCases.capture(SESSION, 200, 'invalid-reuse', 1), /new generation/);
        assert.ok(SessionCases.capture(SESSION, 200, 'reborn', 2));
        assert.ok(SessionCases.capture(SESSION, 0, 'rollback', 0, true, 250, 1, 'rollback'));
        assert.equal(SESSION.historySize, 1);
        const ROLLED = SESSION.frame(250);
        assert.equal(ROLLED.metadata.phase, 'rollback');
        assert.ok(ROLLED.has('root', 0));
        assert.throws(() => ROLLED.require('root', 2), /Unregistered/);
        assert.equal(SESSION.frame(250).require('root').x, 0);
        assert.equal(SessionCases.capture(SESSION, 300, 'stale', 2, true, 300), false);
    }

    static motion(tps, fps, networked, jitter, mutation = null) {
        const STEP = 1000 / tps;
        const SESSION = new PresentationSession({ stepMs: STEP, networked });
        const DURATION = 3000,
            CAPTURE = [];
        let lastReceipt = -Infinity;
        for (let i = 0; i <= Math.ceil(DURATION / STEP); i++) {
            const T = i * STEP;
            const RECEIPT = Math.max(
                lastReceipt + 0.001,
                T + (jitter ? [0, 7, 19, 1, 31, 0, 12, 67, 9, 0, 14, 2][i % 12] : 0),
            );
            CAPTURE.push([T, RECEIPT]);
            lastReceipt = RECEIPT;
        }
        let cursor = 0,
            previous = null,
            movement = 0,
            maxError = 0;
        for (let i = 0; i <= Math.floor((DURATION * fps) / 1000); i++) {
            const NOW = (i * 1000) / fps;
            while (cursor < CAPTURE.length && CAPTURE[cursor][1] <= NOW + 1e-7) {
                const [T, RECEIPT] = CAPTURE[cursor++];
                assert.ok(
                    SESSION.capture({ timeMs: T }, RECEIPT, (roster) => {
                        roster.point('root', { x: T * 0.0024, y: 1, z: 0 });
                        roster.pose(
                            'blade',
                            { x: T * 0.0024 + 1, y: 2, z: 0 },
                            { x: 0, y: 0, z: 0, w: cursor % 2 ? 1 : -1 },
                        );
                    }),
                );
            }
            SESSION.present(NOW, (frame) => {
                const ROOT = {},
                    HAND = {},
                    Q = {};
                frame.point('root', ROOT);
                frame.pose('blade', HAND, Q);
                if (mutation === 'raw-blade') {
                    HAND.x = SESSION.latestTime * 0.0024 + 1;
                }
                assert.ok(Math.abs(HAND.x - ROOT.x - 1) < 1e-8, 'attached weapon and root share one displayed clock');
                assert.ok(Math.abs(Math.hypot(Q.x, Q.y, Q.z, Q.w) - 1) < 1e-8);
                if (NOW >= 500) {
                    const EXPECTED = Math.min(SESSION.latestTime, frame.timeMs) * 0.0024;
                    maxError = Math.max(maxError, Math.abs(ROOT.x - EXPECTED));
                    if (previous !== null && ROOT.x > previous + 1e-7) {
                        movement++;
                    }
                    previous = ROOT.x;
                }
            });
        }
        assert.ok(movement > 0, 'the scene actually moved');
        if (!jitter) {
            assert.equal(
                movement,
                Math.round(((DURATION - 500) * fps) / 1000),
                'stable capture must animate every moving display frame',
            );
        }
        assert.ok(maxError < 1e-6, 'moving track was rendered at the sampled time');
        assert.ok(SESSION.historySize <= Math.ceil(networked ? 2.5 : 1) + 4);
        console.log({ tps, fps, networked, jitter, movement, maxError });
    }

    static churn(origin) {
        const SESSION = new PresentationSession({ stepMs: 50, networked: true, metadataType: Metadata });
        let index = 0,
            generation = 0,
            active = false,
            lastReceipt = -Infinity;
        const PACKETS = [];
        for (let tick = 0; tick < 75; tick++) {
            const TIME = tick * 50;
            const RECEIPT = Math.max(lastReceipt + 0.001, origin + TIME + [0, 24, 0, 32, 13, 2][tick % 6]);
            let attached = tick % 5 !== 1 && tick % 5 !== 4;
            if (attached && !active) {
                generation++;
            }
            PACKETS.push({ time: TIME, receipt: RECEIPT, attached, generation });
            lastReceipt = RECEIPT;
            active = attached;
            if (tick > 0 && tick % 7 === 0) {
                // A confirmed correction with the same authority timestamp.
                attached = !active;
                if (attached) {
                    generation++;
                }
                lastReceipt += 0.001;
                PACKETS.push({ time: TIME, receipt: lastReceipt, attached, generation });
                active = attached;
            }
        }
        let observed = 0,
            previous = -Infinity;
        for (let draw = 0; draw <= 450; draw++) {
            const NOW = origin + draw * (1000 / 120);
            while (index < PACKETS.length && PACKETS[index].receipt <= NOW) {
                const PACKET = PACKETS[index++];
                assert.ok(
                    SESSION.capture(
                        {
                            timeMs: PACKET.time,
                            mode: index === 1 ? 'reset' : 'continuous',
                            metadata: { active: PACKET.attached, phase: PACKET.generation },
                        },
                        PACKET.receipt,
                        (roster) => {
                            roster.point('root', { x: PACKET.time, y: 0, z: 0 });
                            if (PACKET.attached) {
                                roster.point('grip', { x: PACKET.time, y: 2, z: 0 }, PACKET.generation);
                            }
                        },
                    ),
                );
            }
            SESSION.present(NOW, (frame) => {
                assert.ok(frame.timeMs >= previous, 'same revision display time cannot reverse');
                previous = frame.timeMs;
                assert.ok(Number.isFinite(frame.require('root').x));
                assert.equal(frame.has('grip', frame.metadata.phase), frame.metadata.active);
                if (frame.metadata.active) {
                    assert.ok(Number.isFinite(frame.require('grip', frame.metadata.phase).x));
                    observed++;
                }
            });
        }
        assert.ok(observed > 100, 'real attachment lifetimes were displayed');
    }

    static retainedModelsAndPackedFields() {
        const SESSION = new PresentationSession({ stepMs: 50, metadataType: Metadata });
        assert.ok(SessionCases.capture(SESSION, 0, 'born', 5));
        SESSION.frame(0);
        SESSION.frame(40);
        assert.ok(SessionCases.capture(SESSION, 50, 'move', 5));
        const FRAME = SESSION.frame(75);
        const MODEL = FRAME.require('root', 5);
        const PACKED = new Float32Array(3);
        assert.equal(FRAME.scalarsInto('root', PACKED, 0, 5), 3);
        assert.deepEqual([...PACKED], [2.5, 2, 0]);
        assert.ok(Object.isFrozen(MODEL));
        const LATER = SESSION.frame(90);
        assert.equal(MODEL.x, 2.5, 'retained frame model does not mutate');
        assert.throws(() => {
            MODEL.x = 999;
        }, TypeError);
        assert.equal(LATER.require('root', 5).x, 4);
        assert.ok(SessionCases.capture(SESSION, 100, 'gone', 5, false));
        assert.throws(() => SessionCases.capture(SESSION, 150, 'older', 4), /new generation/);
        assert.throws(
            () =>
                SESSION.capture({ timeMs: 150, metadata: { active: true, phase: 'flash' } }, 150, (roster) =>
                    roster.register('flash', PointRenderObject, { x: 4, y: 0, z: 0 }, 0, {
                        initialTimeMs: 110,
                        initialSource: { x: 0, y: 0, z: 0 },
                        endTimeMs: 140,
                    }),
                ),
            /Sub-tick actor lifetimes/,
        );
        assert.equal(SESSION.latestTime, 100);
    }

    static registry() {
        const ACTORS = new ActorRegistry({ adapter: NodePose });
        const ROOT = { x: 0 },
            HAND = { x: 10 },
            SECOND = { x: 100 };
        const FIRST = ACTORS.create(ROOT);
        FIRST.add(HAND);
        const SESSION = new PresentationSession({ stepMs: 50 });
        SESSION.captureActors(ACTORS, { timeMs: 0 }, 0);
        SESSION.frame(0);
        SESSION.frame(40);
        ROOT.x = 20;
        HAND.x = 30;
        SESSION.captureActors(ACTORS, { timeMs: 50 }, 50);
        SESSION.present(75, (frame) =>
            ACTORS.presentRequired(frame, (roots, parts) => {
                assert.deepEqual(roots, [ROOT]);
                assert.deepEqual(parts, [ROOT, HAND]);
                assert.equal(ROOT.x, 10);
                assert.equal(HAND.x, 20);
            }),
        );
        assert.equal(ROOT.x, 20);
        assert.equal(HAND.x, 30);
        ACTORS.create(SECOND);
        SESSION.captureActors(ACTORS, { timeMs: 100 }, 100);
        SESSION.present(100, (frame) => ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT])));
        SESSION.present(150, (frame) =>
            ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT, SECOND])),
        );
        ACTORS.destroy(SECOND);
        SESSION.captureActors(ACTORS, { timeMs: 150 }, 150);
        SESSION.present(150, (frame) =>
            ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT, SECOND])),
        );
        SESSION.present(200, (frame) => ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT])));
        FIRST.reset();
        SESSION.captureActors(ACTORS, { timeMs: 200 }, 200);
        SESSION.present(200, (frame) => ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT])));
        SESSION.present(250, (frame) => ACTORS.presentRequired(frame, (roots) => assert.deepEqual(roots, [ROOT])));
        // Fault injection: hand-filtering a registered capture must not masquerade as the bound automatic roster.
        assert.throws(
            () => SESSION.captureActors(ACTORS, { timeMs: 250, entities: ACTORS.capture().slice(0, 1) }, 250),
            /without entities/,
        );
        SESSION.capture({ timeMs: 250, entities: ACTORS.capture().slice(0, 1) }, 250);
        assert.throws(
            () =>
                SESSION.present(300, (frame) =>
                    ACTORS.presentRequired(frame, () => assert.fail('raw render fallback')),
                ),
            /not bound/,
        );
        assert.equal(ROOT.x, 20);
        assert.equal(HAND.x, 30);
        assert.throws(
            () => ACTORS.presentRequired(null, () => assert.fail('raw fallback')),
            /required PresentationSession frame/,
        );
    }
}
SessionCases.schemaAndAtomic();
SessionCases.topologyAndRollback();
for (const TPS of [10, 20, 60]) {
    for (const FPS of [60, 120]) {
        SessionCases.motion(TPS, FPS, false, false);
        SessionCases.motion(TPS, FPS, true, true);
    }
}
assert.throws(() => SessionCases.motion(20, 120, true, false, 'raw-blade'), /share one displayed clock/);
for (const ORIGIN of [0, 20546.174, 1000000000.17]) {
    SessionCases.churn(ORIGIN);
}
SessionCases.retainedModelsAndPackedFields();
SessionCases.registry();
console.log(
    'Presentation contract: strict schema, scoped display, synchronized roster, topology, rollback, jitter and mutation checks passed.',
);
