import { CorrectionOffset, PresentationRuntime, PresentationSession, RenderObject } from '../interpolation/index.js';
import { createRegionInputHost, createRegionInputReplica } from '../region-sync/index.js';
import { createSession } from '../rollback/core.js';
import { profiles } from '../_rollback-shared/protocol.js';
import { createLoop } from '../simloop/index.js';
import { DEFAULT_CONFIRMED_INTERVAL, StarRollbackReplica, validateStarRollbackAdapter } from './star-rollback.js';
import { measureTickHeadroom, mountMultiplayerStatusBadge, MultiplayerStatus } from '../hud/index.js';

export {
    ActorRegistry,
    TransformPose,
    SpritePose,
    PresentationFrame,
    PresentationRoster,
    PointRenderObject,
    PoseRenderObject,
    ScalarRenderObject,
} from '../interpolation/index.js';
export { CorrectionOffset, PresentationRuntime, PresentationSession, RenderObject };
export { createMultiplayerInputBridge } from './input-bridge.js';
export * from '../region-sync/index.js';
export { createAuthorityTickClock } from './authority-tick-clock.js';

/**
 * Single entry point for central confirmed-tick and two-peer strict lockstep games. Set the same
 * protocol, tickRate and inputLimits on host and clients. The profile,
 * playout budget, presentation and diagnostics are client-local policies.
 * Construct once per game runtime; world transitions create fresh replicas.
 * The game still owns its world rules, state transfer and network adapter.
 *
 * @example The three runnable profiles (Pinmori-style star command with interpolation,
 * discrete confirmed ticks, and two-peer strict lockstep) live in
 * modules/multiplayer/examples/three-profiles.mjs, the single source for the call order.
 * After building, run: node modules/multiplayer/examples/three-profiles.mjs
 */
export class MultiplayerController {
    static #number(value, label, min, max) {
        if (!Number.isFinite(value) || value < min || value > max) {
            throw new RangeError(`${label} must be between ${min} and ${max}`);
        }
        return value;
    }
    static #integer(value, label, min, max) {
        if (!Number.isSafeInteger(value)) {
            throw new RangeError(`${label} must be an integer`);
        }
        return MultiplayerController.#number(value, label, min, max);
    }

    #settings;
    #now;
    #peerSessions = new WeakSet();
    #starRollbackReplicas = new WeakSet();
    #status = null;
    #badge = null;
    #badgeRoot = null;
    #badgeSession = null;
    #badgePhase = null;
    #badgeAt = -Infinity;
    #headroomAt = -Infinity;
    #needAt = null;
    #needEpoch = null;

    constructor({
        protocol,
        tickRate,
        profile = 'interpolated',
        topology = 'star-command',
        capacity,
        lockstep = {},
        rollback = null,
        inputLimits = {},
        playout = {},
        presentation = {},
        diagnostics = {},
        now = () => performance.now(),
    } = {}) {
        if (typeof protocol !== 'string' || protocol.trim() !== protocol || !protocol || typeof now !== 'function') {
            throw new TypeError('A nonempty protocol and monotonic clock are required');
        }
        const TICK_MS = 1000 / MultiplayerController.#integer(tickRate, 'tickRate', 1, 240);
        if (profile !== 'interpolated' && profile !== 'discrete') {
            throw new RangeError('Unknown multiplayer profile');
        }
        if (topology !== 'star-command' && topology !== 'peer-lockstep') {
            throw new RangeError('Unknown multiplayer topology');
        }
        if (
            (profile === 'discrete' &&
                (Object.keys(presentation).length ||
                    playout.maxSteps !== undefined ||
                    playout.budgetMs !== undefined)) ||
            (profile !== 'discrete' && (playout.reserveTicks !== undefined || playout.maxReserveTicks !== undefined)) ||
            (topology === 'peer-lockstep' && (Object.keys(inputLimits).length || Object.keys(playout).length)) ||
            (topology === 'star-command' && Object.keys(lockstep).length)
        ) {
            throw new RangeError('Options do not match the multiplayer topology or profile');
        }
        const MAX_BUFFERED = MultiplayerController.#integer(
            inputLimits.maxBufferedTicks ?? 120,
            'maxBufferedTicks',
            1,
            65536,
        );
        if (
            rollback !== null &&
            (topology !== 'star-command' ||
                typeof rollback !== 'object' ||
                Array.isArray(rollback) ||
                Object.keys(rollback).some(
                    (key) =>
                        ![
                            'windowTicks',
                            'maxHistoryBytes',
                            'maxGraphHistoryBytes',
                            'confirmedSnapshotIntervalTicks',
                            'checksumIntervalTicks',
                            'reservationLeadTicks',
                            'primeHeadroomTicks',
                        ].includes(key),
                ))
        ) {
            throw new TypeError('Invalid star rollback settings');
        }
        const RESERVATION_WINDOW = MultiplayerController.#integer(
            inputLimits.reservationWindowTicks ?? 0,
            'reservationWindowTicks',
            0,
            Math.min(32, MAX_BUFFERED),
        );
        const ROLLBACK_WINDOW =
            rollback === null
                ? 0
                : MultiplayerController.#integer(
                      rollback.windowTicks ?? Math.min(3, MAX_BUFFERED),
                      'rollback windowTicks',
                      1,
                      Math.min(32, MAX_BUFFERED),
                  );
        if (
            !RESERVATION_WINDOW &&
            (rollback?.reservationLeadTicks !== undefined || rollback?.primeHeadroomTicks !== undefined)
        ) {
            throw new RangeError('Reservation lead requires a reservation window');
        }
        const MAX_LEAD = Math.max(0, Math.min(RESERVATION_WINDOW - 1, ROLLBACK_WINDOW - 1));
        const RESERVATION_LEAD =
            RESERVATION_WINDOW && rollback
                ? MultiplayerController.#integer(
                      rollback.reservationLeadTicks ?? Math.min(1, MAX_LEAD),
                      'reservationLeadTicks',
                      0,
                      MAX_LEAD,
                  )
                : 0;
        const PRIME_HEADROOM = MultiplayerController.#integer(
            rollback?.primeHeadroomTicks ?? 0,
            'primeHeadroomTicks',
            0,
            MAX_LEAD,
        );
        // Byte snapshots are real bytes the SDK retains, so their budget stays
        // capped at 64 MiB. Graph snapshots are only estimate-accounted (the
        // game owns the heap), so they get a separate, larger budget that
        // defaults to maxHistoryBytes when unset.
        const MAX_HISTORY_BYTES =
            rollback === null
                ? 0
                : MultiplayerController.#integer(
                      rollback.maxHistoryBytes ?? 64 * 1024 * 1024,
                      'rollback maxHistoryBytes',
                      1,
                      64 * 1024 * 1024,
                  );
        const MAX_GRAPH_HISTORY_BYTES =
            rollback?.maxGraphHistoryBytes === undefined
                ? undefined
                : MultiplayerController.#integer(
                      rollback.maxGraphHistoryBytes,
                      'rollback maxGraphHistoryBytes',
                      1,
                      512 * 1024 * 1024,
                  );
        const INTERVAL =
            rollback?.confirmedSnapshotIntervalTicks === undefined
                ? Math.min(DEFAULT_CONFIRMED_INTERVAL, MAX_BUFFERED)
                : MultiplayerController.#integer(
                      rollback.confirmedSnapshotIntervalTicks,
                      'rollback confirmedSnapshotIntervalTicks',
                      1,
                      MAX_BUFFERED,
                  );
        const CHECKSUM = rollback?.checksumIntervalTicks;
        if (
            CHECKSUM !== undefined &&
            (!Number.isSafeInteger(CHECKSUM) || CHECKSUM < INTERVAL || CHECKSUM % INTERVAL !== 0)
        ) {
            throw new RangeError(
                'rollback checksumIntervalTicks must be a positive multiple of confirmedSnapshotIntervalTicks',
            );
        }
        if (PRIME_HEADROOM > 0 && PRIME_HEADROOM < RESERVATION_LEAD) {
            throw new RangeError('Prediction headroom must cover the reservation lead');
        }
        const MAX_STEPS = MultiplayerController.#integer(
            playout.maxSteps ?? Math.min(4, MAX_BUFFERED),
            'maxSteps',
            1,
            MAX_BUFFERED,
        );
        const MAX_RESERVE = MAX_BUFFERED - 1;
        const RESERVE = MultiplayerController.#integer(
            playout.reserveTicks ?? Math.min(1, MAX_RESERVE),
            'reserveTicks',
            0,
            MAX_RESERVE,
        );
        const CAP = MultiplayerController.#integer(
            playout.maxReserveTicks ?? Math.max(RESERVE, Math.min(3, MAX_RESERVE)),
            'maxReserveTicks',
            RESERVE,
            MAX_RESERVE,
        );
        const BASE = MultiplayerController.#number(
            presentation.delayMs ?? PresentationSession.timing(TICK_MS, true).delayMs,
            'delayMs',
            TICK_MS / 16,
            TICK_MS * 16,
        );
        const UPPER = MultiplayerController.#number(
            presentation.adaptiveMaxDelayMs ??
                PresentationSession.timing(TICK_MS, true, { delayMs: BASE }).adaptiveMaxDelayMs,
            'adaptiveMaxDelayMs',
            BASE,
            TICK_MS * 16,
        );
        const SAMPLE_MS = MultiplayerController.#integer(diagnostics.sampleMs ?? 1000, 'sampleMs', 250, 60000);
        const PROBE_MS = MultiplayerController.#integer(diagnostics.probeMs ?? 5000, 'probeMs', 250, 60000);
        const PEER = topology === 'peer-lockstep';
        const BASE_INPUT_DELAY_MS = MultiplayerController.#number(
            lockstep.baseInputDelayMs ?? 100,
            'baseInputDelayMs',
            0,
            10000,
        );
        const MAX_INPUT_DELAY_MS = MultiplayerController.#number(
            lockstep.maxInputDelayMs ?? Math.max(300, BASE_INPUT_DELAY_MS),
            'maxInputDelayMs',
            BASE_INPUT_DELAY_MS,
            10000,
        );
        const BASE_INPUT_TICKS = Math.ceil((BASE_INPUT_DELAY_MS * tickRate) / 1000);
        const MAX_INPUT_TICKS = Math.max(BASE_INPUT_TICKS, Math.floor((MAX_INPUT_DELAY_MS * tickRate) / 1000));
        this.#settings = Object.freeze({
            protocol,
            tickRate,
            tickMs: TICK_MS,
            profile,
            topology,
            capacity: MultiplayerController.#integer(
                capacity ?? (PEER ? 2 : 8),
                'capacity',
                PEER ? 2 : 1,
                PEER ? 2 : 256,
            ),
            inputLimits: Object.freeze({
                ...inputLimits,
                maxBufferedTicks: MAX_BUFFERED,
                ...(RESERVATION_WINDOW ? { reservationWindowTicks: RESERVATION_WINDOW } : {}),
                inputDelayTicks: MultiplayerController.#integer(
                    inputLimits.inputDelayTicks ?? 0,
                    'inputDelayTicks',
                    0,
                    MAX_BUFFERED - 1,
                ),
            }),
            playout: Object.freeze(
                PEER
                    ? { mode: 'lockstep' }
                    : profile === 'interpolated'
                      ? {
                            mode: 'immediate',
                            maxSteps: MAX_STEPS,
                            budgetMs: MultiplayerController.#number(playout.budgetMs ?? 8, 'budgetMs', 0, 1000),
                        }
                      : { mode: 'buffered', tickMs: TICK_MS, reserveTicks: RESERVE, maxReserveTicks: CAP },
            ),
            rollback:
                rollback === null
                    ? null
                    : Object.freeze({
                          windowTicks: ROLLBACK_WINDOW,
                          ...(RESERVATION_WINDOW ? { reservationLeadTicks: RESERVATION_LEAD } : {}),
                          primeHeadroomTicks: PRIME_HEADROOM,
                          maxHistoryBytes: MAX_HISTORY_BYTES,
                          confirmedSnapshotIntervalTicks: INTERVAL,
                          ...(CHECKSUM === undefined ? {} : { checksumIntervalTicks: CHECKSUM }),
                          ...(MAX_GRAPH_HISTORY_BYTES === undefined
                              ? {}
                              : { maxGraphHistoryBytes: MAX_GRAPH_HISTORY_BYTES }),
                      }),
            lockstep: PEER
                ? Object.freeze({
                      ...profiles.rts,
                      mode: 'lockstep',
                      rollbackWindowTicks: 0,
                      tickRate,
                      minInputDelayTicks: BASE_INPUT_TICKS,
                      baseInputDelayTicks: BASE_INPUT_TICKS,
                      maxInputDelayTicks: MAX_INPUT_TICKS,
                      maxCatchupSteps: MultiplayerController.#integer(
                          lockstep.maxCatchupSteps ?? 3,
                          'maxCatchupSteps',
                          1,
                          32,
                      ),
                      maxCommandBytes: MultiplayerController.#integer(
                          lockstep.maxCommandBytes ?? profiles.rts.maxCommandBytes,
                          'maxCommandBytes',
                          1,
                          15360,
                      ),
                      maxSnapshotBytes: MultiplayerController.#integer(
                          lockstep.maxSnapshotBytes ?? profiles.rts.maxSnapshotBytes,
                          'maxSnapshotBytes',
                          1,
                          64 * 1024 * 1024,
                      ),
                  })
                : null,
            peerLoop: PEER
                ? Object.freeze({
                      budgetMs: MultiplayerController.#number(lockstep.frameBudgetMs ?? 12, 'frameBudgetMs', 0, 1000),
                      maxBacklogTicks: Math.max(
                          1,
                          Math.ceil(
                              MultiplayerController.#number(
                                  lockstep.maxBacklogMs ?? 3000,
                                  'maxBacklogMs',
                                  TICK_MS,
                                  60000,
                              ) / TICK_MS,
                          ),
                      ),
                  })
                : null,
            presentation:
                profile === 'interpolated'
                    ? Object.freeze({ stepMs: TICK_MS, clock: 'bounded', delayMs: BASE, adaptiveMaxDelayMs: UPPER })
                    : null,
            diagnostics: Object.freeze({
                sampleMs: SAMPLE_MS,
                probeMs: PROBE_MS,
                serverFreshMs: MultiplayerController.#integer(
                    diagnostics.serverFreshMs ?? Math.max(SAMPLE_MS, PROBE_MS + 1500),
                    'serverFreshMs',
                    SAMPLE_MS,
                    120000,
                ),
                headroomRefreshMs: MultiplayerController.#integer(
                    diagnostics.headroomRefreshMs ?? 125,
                    'headroomRefreshMs',
                    16,
                    1000,
                ),
            }),
        });
        this.#now = now;
    }

    get settings() {
        return this.#settings;
    }

    createHost({ group, tick } = {}) {
        this.#requireTopology('star-command');
        return createRegionInputHost({ group, tick, options: this.#settings.inputLimits });
    }

    createReplica({ group, tick, step, admissions, allowPartialFirstBatch } = {}) {
        this.#requireTopology('star-command');
        const POLICY = this.#settings.playout;
        const PLAYOUT = POLICY.mode === 'immediate' ? { mode: POLICY.mode, maxSteps: POLICY.maxSteps } : POLICY;
        return createRegionInputReplica({
            group,
            tick,
            step,
            admissions,
            allowPartialFirstBatch,
            options: this.#settings.inputLimits,
            playout: PLAYOUT,
        });
    }

    /**
     * Opt into bounded full-world prediction, leaving the host and wire contract unchanged.
     * The adapter provides step plus exactly one snapshot form: save/load bytes, or
     * saveGraph/loadGraph graphs (with optional estimateGraphBytes/exportConfirmed).
     * rollback.maxHistoryBytes (default and cap 64 MiB) budgets retained byte
     * snapshots; graph estimates use rollback.maxGraphHistoryBytes (cap 512 MiB,
     * defaults to maxHistoryBytes), which a byte adapter must not set.
     * Normal advances save on absolute multiples of confirmedSnapshotIntervalTicks
     * (default min(3, maxBufferedTicks)). Matching predictions promote in place.
     * A real correction may repair one confirmed checkpoint, preferring multiples
     * of checksumIntervalTicks when configured. Never save the speculative replay.
     * Keep membership from rollbackBaseTick. Send input from saveConfirmed().tick;
     * missing checkpoints can leave this more than N-1 ticks behind.
     * Reservation receipts may be delivered synchronously inside a submit's send;
     * rejectReservation queues them while the replica is busy instead of throwing.
     */
    createRollbackReplica({
        group,
        tick,
        admissions,
        allowPartialFirstBatch,
        localPlayerId,
        adapter,
        pollAcceptedCommands,
        resolveReservationTick,
        resolvePredictionTarget,
        onEvent,
        onConfirmed,
    } = {}) {
        this.#requireTopology('star-command');
        const POLICY = this.#settings.rollback;
        if (!POLICY) {
            throw new Error('Configure rollback on this MultiplayerController to create a rollback replica');
        }
        validateStarRollbackAdapter(adapter);
        const REPLICA = new StarRollbackReplica({
            region: {
                group,
                tick,
                admissions,
                allowPartialFirstBatch,
                options: this.#settings.inputLimits,
            },
            localPlayerId,
            adapter,
            pollAcceptedCommands,
            resolveReservationTick,
            resolvePredictionTarget,
            onEvent,
            onConfirmed,
            tickMs: this.#settings.tickMs,
            ...POLICY,
        });
        this.#starRollbackReplicas.add(REPLICA);
        return REPLICA;
    }

    #requireTopology(topology) {
        if (this.#settings.topology !== topology) {
            throw new Error(`Method requires topology: ${topology}`);
        }
    }

    createPeerSession({ localPlayerId, sessionId, seed, inputSize, adapter, link, clock, onEvent } = {}) {
        this.#requireTopology('peer-lockstep');
        if (localPlayerId !== 'host' && localPlayerId !== 'guest') {
            throw new RangeError('A two-peer lockstep player is host or guest');
        }
        const SESSION = createSession({
            players: ['host', 'guest'],
            localPlayerId,
            authorityPlayerId: 'host',
            sessionId,
            simulationVersion: this.#settings.protocol,
            seed,
            inputSize,
            adapter,
            profile: this.#settings.lockstep,
            clock: clock ?? this.#now,
            onEvent,
        });
        if (link) {
            try {
                SESSION.attachTransport(localPlayerId === 'host' ? 'guest' : 'host', link);
            } catch (error) {
                SESSION.close();
                throw error;
            }
        }
        this.#peerSessions.add(SESSION);
        return SESSION;
    }

    createPeerLoop({ session, beforeFrame, canAdvance, onAdvance, ...callbacks } = {}) {
        this.#requireTopology('peer-lockstep');
        if (!this.#peerSessions.has(session)) {
            throw new Error('Peer loop requires a session from this controller');
        }
        const POLICY = this.#settings.peerLoop;
        let frameStart = 0;
        let advanced = false;
        return createLoop({
            ...callbacks,
            session,
            backlogPolicy: 'defer',
            maxBacklogTicks: POLICY.maxBacklogTicks,
            beforeFrame: (now) => {
                frameStart = this.#now();
                advanced = false;
                beforeFrame?.(now);
            },
            canAdvance: () => (!advanced || this.#now() - frameStart < POLICY.budgetMs) && (canAdvance?.() ?? true),
            onAdvance: (result, submission, tickTimeMs) => {
                advanced ||= result.status === 'advanced';
                onAdvance?.(result, submission, tickTimeMs);
            },
        });
    }

    createPresentation() {
        return this.#settings.presentation ? new PresentationRuntime(this.#settings.presentation) : null;
    }

    /** Strict common local/online display contract; discrete games have no moving timeline. */
    createPresentationSession({ metadataType } = {}) {
        const TIMING = this.#settings.presentation;
        return TIMING
            ? new PresentationSession({
                  stepMs: TIMING.stepMs,
                  delayMs: TIMING.delayMs,
                  adaptiveMaxDelayMs: TIMING.adaptiveMaxDelayMs,
                  networked: true,
                  metadataType,
              })
            : null;
    }

    connectionPhase(connection, hidden = false) {
        if (hidden || connection?.returning || connection?.transitioning || connection?.recovering) {
            return 'syncing';
        }
        return connection?.connected ? 'playing' : 'connecting';
    }

    capturePresentation(view, packet, now, connection, { hidden = false } = {}) {
        const RECEIVED = connection?.lastTickReceivedAt;
        view.capture(
            packet,
            now,
            this.connectionPhase(connection, hidden) === 'playing' &&
                connection.confirmedBacklog === 0 &&
                Number.isFinite(RECEIVED)
                ? RECEIVED
                : null,
        );
    }

    readPresentation(view, now, connection, { hidden = false } = {}) {
        return view.frame(now, {
            waitingForTick:
                this.connectionPhase(connection, hidden) === 'playing' ? connection.confirmedBacklog === 0 : undefined,
        });
    }

    /**
     * Interpolated games can supply an adapter which advances exactly one confirmed tick
     * (including their own transition hooks). Discrete games use the replica's buffered clock.
     * The first tick is allowed even if it could be expensive; a started tick is never preempted.
     */
    advanceFrame({ now, replica, readyTicks, advance, onApplied, hidden = false, recovering = false } = {}) {
        this.#requireTopology('star-command');
        if (replica instanceof StarRollbackReplica) {
            if (!this.#starRollbackReplicas.has(replica) || advance || readyTicks !== undefined) {
                throw new Error('Use the owning controller and native region input with star rollback');
            }
            if (hidden) {
                if (replica.resetPrediction()) {
                    onApplied?.(now);
                }
                return 0;
            }
            const PLAYOUT = this.#settings.playout;
            const RESULT = replica.advanceFrame(now, {
                nowMs: this.#now,
                maxSteps: PLAYOUT.maxSteps ?? Math.min(4, this.#settings.inputLimits.maxBufferedTicks),
                budgetMs: PLAYOUT.budgetMs ?? 8,
                recovering,
            });
            if (RESULT.changed) {
                onApplied?.(now);
            }
            return RESULT.count;
        }
        if (hidden) {
            return 0;
        }
        const PLAYOUT = this.#settings.playout;
        if (PLAYOUT.mode === 'buffered') {
            const COUNT = replica.advanceFrame(now);
            if (COUNT) {
                onApplied?.(now);
            }
            return COUNT;
        }
        const READY = readyTicks ?? (replica ? replica.sealedThrough - replica.tick : 0);
        const LIMIT = recovering ? PLAYOUT.maxSteps : Math.min(PLAYOUT.maxSteps, Math.max(0, READY));
        if (!LIMIT) {
            return 0;
        }
        let count = 0;
        const START = this.#now();
        while (count < LIMIT && (count === 0 || this.#now() - START < PLAYOUT.budgetMs)) {
            if (!(advance ? advance() : replica.advance(replica.sealedThrough, 1))) {
                break;
            }
            count++;
            onApplied?.(now);
        }
        return count;
    }

    mountBadge(root, options) {
        this.#badge?.dispose();
        this.#badgeRoot = root;
        this.#badge = mountMultiplayerStatusBadge(root, options);
        this.#status = new MultiplayerStatus({
            tickMs: this.#settings.tickMs,
            sampleMs: this.#settings.diagnostics.sampleMs,
            serverFreshMs: this.#settings.diagnostics.serverFreshMs,
        });
        this.#badgeSession = null;
        this.resetDiagnostics();
    }

    resetDiagnostics() {
        this.#status?.reset();
        this.#badgePhase = null;
        this.#badgeAt = this.#headroomAt = -Infinity;
        this.#needAt = this.#needEpoch = null;
        this.#badge?.updateHeadroom(null);
    }

    updateBadge({ now, connection, visible, hidden = false, locale, metrics } = {}) {
        if (!this.#badge) {
            return;
        }
        this.#badgeRoot.hidden = !visible;
        if (!visible) {
            if (this.#badgeSession) {
                this.#badgeSession = null;
                this.resetDiagnostics();
                this.#badge.close();
            }
            return;
        }
        if (this.#badgeSession !== connection) {
            this.#badgeSession = connection;
            this.resetDiagnostics();
        }
        const PHASE = this.connectionPhase(connection, hidden);
        if (PHASE !== 'playing') {
            this.#needAt = this.#needEpoch = null;
        }
        if (this.#badgePhase === PHASE && now - this.#badgeAt < this.#status.sampleMs) {
            return;
        }
        this.#badgePhase = PHASE;
        this.#badgeAt = now;
        const DATA = metrics?.() ?? connection?.badgeMetrics?.();
        this.#badge.update(
            this.#status.sample(now, {
                ...DATA,
                phase: PHASE,
                interpolated: this.#settings.profile === 'interpolated',
                needsTickAtMs: this.#needEpoch === DATA?.epoch ? this.#needAt : null,
            }),
            locale,
        );
    }

    noteRendered({ now, frame, replica, appliedTick, elapsedMs, connection, hidden = false } = {}) {
        if (!this.#status || hidden || !Number.isSafeInteger(appliedTick)) {
            return;
        }
        const INTERPOLATED = this.#settings.profile === 'interpolated';
        if (INTERPOLATED && (!frame || !Number.isFinite(frame.timeMs) || !Number.isFinite(elapsedMs))) {
            return;
        }
        const DISPLAYED = INTERPOLATED ? appliedTick - (elapsedMs - frame.timeMs) / this.#settings.tickMs : appliedTick;
        this.#status.frame(now, DISPLAYED, appliedTick, INTERPOLATED);
        const DEADLINE = INTERPOLATED ? frame.nextTickNeededAtMs : replica?.playoutStatus?.needsTickAtMs;
        this.#needAt = this.#badgePhase === 'playing' ? (DEADLINE ?? null) : null;
        this.#needEpoch = this.#needAt === null ? null : (connection?.epoch ?? replica?.group?.epoch);
        if (now - this.#headroomAt >= this.#settings.diagnostics.headroomRefreshMs) {
            this.#headroomAt = now;
            const PENDING = connection?.confirmedBacklog ?? (replica ? replica.sealedThrough - replica.tick : 0);
            this.#badge.updateHeadroom(measureTickHeadroom(now, this.#needAt, PENDING));
        }
    }

    disposeBadge() {
        this.#badge?.dispose();
        this.#badge = this.#badgeRoot = this.#status = this.#badgeSession = null;
        this.resetDiagnostics();
    }
}

export { encodeMeshCommandManifest, reconstructMeshCommandManifest } from './mesh-command-wire.js';
export { MeshCommandReceiver } from './mesh-command-receiver.js';
export { createMeshHostCommandPort, MESH_CANONICAL_TAG } from './mesh-host-command-port.js';
