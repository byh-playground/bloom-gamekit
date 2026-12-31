import { PROTOCOL_VERSION, encoder } from '../_rollback-shared/protocol.js';
import { compareIds, integer, nowMs } from '../deterministic/utilities.js';
import { createNostrSignaler } from './nostr.js';
import { createWebRTCPeer } from './webrtc.js';
import { createRoomResumeIdentity, roomResumeNamespace } from './room-resume-identity.js';
import { FixedGroupBarrier } from './fixed-group-barrier.js';
import { GROUP_ROOM_OCCUPANCY_PROBE_MS } from './group-occupancy.js';

class DynamicRoom {
    static validId(value) {
        return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    }

    static randomId() {
        return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('');
    }

    static roster(value, maxPlayers) {
        if (
            !Array.isArray(value) ||
            value.length < 1 ||
            value.length > maxPlayers ||
            value.some((id) => !DynamicRoom.validId(id)) ||
            new Set(value).size !== value.length
        ) {
            throw new TypeError('dynamic room players');
        }
        return Object.freeze([...value].sort(compareIds));
    }
}

const SIGNAL_TYPES = new Set(['offer', 'answer', 'ice', 'bye']);
const PROBE_MAGIC = new Uint8Array([66, 77, 68, 89, 78, 80, 82, 49]);
const MAX_SIGNAL_BYTES = 128 * 1024,
    MAX_BACKLOG_BYTES = 2 * 1024 * 1024;

class DynamicTransportInbox {
    constructor(retain, overflow) {
        this.awaitingFirst = retain;
        this.overflow = overflow;
        this.handlers = new Set();
        this.queue = [];
        this.bytes = 0;
    }
    push(bytes) {
        if (this.awaitingFirst && this.handlers.size === 0) {
            if (this.queue.length >= 32 || this.bytes + bytes.byteLength > MAX_BACKLOG_BYTES) {
                this.overflow();
                return;
            }
            this.queue.push(bytes.slice());
            this.bytes += bytes.byteLength;
            return;
        }
        for (const FN of [...this.handlers]) {
            FN(bytes);
        }
    }
    subscribe = (fn) => {
        if (typeof fn !== 'function') {
            throw new TypeError('dynamic transport subscriber');
        }
        this.handlers.add(fn);
        if (this.awaitingFirst) {
            this.awaitingFirst = false;
            for (const BYTES of this.queue.splice(0)) {
                fn(BYTES);
            }
            this.bytes = 0;
        }
        return () => this.handlers.delete(fn);
    };
}

/** Ongoing 1..5-player mesh connectivity. RTC connection is not roster admission.
 * A RoomSession owns admission, snapshots, committed epochs and graceful succession.
 * Optional resume keeps the room-scoped signing identity in a save record across reload.
 */
export async function createNostrDynamicRoom(...args) {
    return new NostrDynamicRoom().open(...args);
}
class NostrDynamicRoom {
    #fixed;
    #fixedMode;
    #fixedProbeUntil;
    #persistedResume;
    #role;
    #room;
    #maxPlayers;
    #maxPendingPeers;
    #peerTimeoutMs;
    #resumeProbeMs;
    #rtcConfig;
    #signal;
    #onStatus;
    #peerFactory;
    #expectedSessionId;
    #authorizeJoin;
    #resumeIdentity;
    #signalController;
    #initializationReject;
    #signaler;
    #self;
    #incarnation;
    #transports;
    #peerConnections;
    #listeners;
    #links;
    #generations;
    #candidates;
    #backlog;
    #publications;
    #resumed;
    #resumeTargets;
    #establishing;
    #incarnations;
    #resumeApproved;
    #resumeChecks;
    #resumePeerId;
    #players;
    #coordinatorId;
    #sessionId;
    #epoch;
    #meshPlayers;
    #meshUntil;
    #hasBeenAdmitted;
    #allowBranchReconnect;
    #disposed;
    #settled;
    #backlogBytes;
    #unsubscribe;
    #interval;
    #deadline;
    #invitation;
    #readyResolve;
    #readyReject;
    #ready;
    #capability;
    async open({
        role,
        room,
        namespace = 'rollback-netcode',
        maxPlayers = 5,
        maxPendingPeers = 5,
        timeoutMs = 60000,
        peerTimeoutMs = 20000,
        retryMs = 1500,
        advertiseIntervalMs = 5000,
        resume,
        fixedGroup = false,
        prepareFixedStart,
        resumeProbeMs = 1500,
        relays,
        rtcConfig,
        signal,
        onStatus = () => {},
        signalerFactory = createNostrSignaler,
        peerFactory = createWebRTCPeer,
        expectedSessionId,
        authorizeJoin = () => true,
    } = {}) {
        const OWNER = this;
        this.#fixedMode = fixedGroup;
        this.#fixedProbeUntil = 0;
        this.#persistedResume = Promise.resolve(false);
        if (typeof fixedGroup !== 'boolean' || (fixedGroup && (!resume || maxPlayers < 2))) {
            throw new TypeError('fixed group requires 2-5 players and resume storage');
        }
        if (prepareFixedStart !== undefined && (!fixedGroup || typeof prepareFixedStart !== 'function')) {
            throw new TypeError('prepareFixedStart requires fixedGroup and a callback');
        }
        if (fixedGroup) {
            namespace = roomResumeNamespace(namespace, true);
        }
        this.#role = role;
        this.#room = room;
        this.#maxPlayers = maxPlayers;
        this.#maxPendingPeers = maxPendingPeers;
        this.#peerTimeoutMs = peerTimeoutMs;
        this.#resumeProbeMs = resumeProbeMs;
        this.#rtcConfig = rtcConfig;
        this.#signal = signal;
        this.#onStatus = onStatus;
        this.#peerFactory = peerFactory;
        this.#expectedSessionId = expectedSessionId;
        this.#authorizeJoin = authorizeJoin;

        if (!['host', 'join'].includes(this.#role)) {
            throw new TypeError('dynamic room role');
        }
        integer(this.#maxPlayers, 'maxPlayers', 1, 5);
        integer(this.#maxPendingPeers, 'maxPendingPeers', 1, 5);
        integer(timeoutMs, 'timeoutMs', 1, 120000);
        integer(this.#peerTimeoutMs, 'peerTimeoutMs', 1, 120000);
        integer(this.#resumeProbeMs, 'resumeProbeMs', 10, 10000);
        integer(retryMs, 'retryMs', 10, 10000);
        integer(advertiseIntervalMs, 'advertiseIntervalMs', 10, 120000);
        if (
            typeof namespace !== 'string' ||
            !namespace.trim() ||
            encoder.encode(namespace + ':dynamic-v1').length > 128
        ) {
            throw new TypeError('dynamic room namespace');
        }
        if (
            this.#expectedSessionId !== undefined &&
            (!DynamicRoom.validId(this.#expectedSessionId) || this.#expectedSessionId.length > 116)
        ) {
            throw new TypeError('expectedSessionId');
        }
        if (
            [this.#onStatus, signalerFactory, this.#peerFactory, this.#authorizeJoin].some(
                (fn) => typeof fn !== 'function',
            )
        ) {
            throw new TypeError('dynamic room capability');
        }
        if (this.#signal?.aborted) {
            throw new Error('dynamic room aborted');
        }
        if (!this.#room && this.#role === 'host') {
            this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
        }
        if (!/^\d{4}$/.test(this.#room ?? '')) {
            throw new TypeError('four-digit room');
        }
        // A queued resume write that fails closes the identity and is reported as a status event.
        this.#resumeIdentity = resume
            ? await createRoomResumeIdentity(resume, {
                  namespace,
                  room: this.#room,
                  onWriteFailure: (error) =>
                      this.#status('resume-save-failed', {
                          record: 'identity',
                          reason: error.message,
                          error,
                      }),
              })
            : null;
        const STARTED_AT = nowMs();
        this.#signalController = new AbortController();

        const INITIALIZATION_FAILURE = new Promise((_resolve, reject) => {
            this.#initializationReject = reject;
        });
        const INITIALIZATION_TIMER = setTimeout(() => {
            this.#signalController.abort();
            this.#initializationReject(new Error('dynamic room signaling timeout'));
        }, timeoutMs);

        this.#signal?.addEventListener('abort', this.#earlyAbort, {
            once: true,
        });

        try {
            const SETUP = Promise.resolve()
                .then(() =>
                    signalerFactory({
                        room: this.#room,
                        namespace: namespace + ':dynamic-v1',
                        relays,
                        signal: this.#signalController.signal,
                        timeoutMs: Math.min(timeoutMs, 10000),
                        onStatus: this.#onStatus,
                        maxVerificationsPerSecond: 32,
                        verificationBurst: 20,
                        identity: this.#resumeIdentity?.identity,
                    }),
                )
                .then((value) => {
                    if (this.#signalController.signal.aborted) {
                        value?.close?.();
                    }
                    return value;
                });
            this.#signaler = await Promise.race([SETUP, INITIALIZATION_FAILURE]);
            if (
                !DynamicRoom.validId(this.#signaler?.id) ||
                ['send', 'subscribe', 'close'].some((key) => typeof this.#signaler?.[key] !== 'function')
            ) {
                throw new TypeError('dynamic signaler capability');
            }
            if (this.#signal?.aborted || this.#signalController.signal.aborted) {
                throw new Error('dynamic room aborted');
            }
        } catch (error) {
            this.#signalController.abort();
            this.#signaler?.close?.();
            this.#resumeIdentity?.identity.close();
            throw error;
        } finally {
            clearTimeout(INITIALIZATION_TIMER);
            this.#signal?.removeEventListener('abort', this.#earlyAbort);
        }
        if (this.#resumeIdentity && this.#signaler.id !== this.#resumeIdentity.identity.id) {
            this.#signaler.close();
            this.#resumeIdentity.identity.close();
            throw new Error('resume signaler identity mismatch');
        }
        this.#self = this.#signaler.id;
        this.#incarnation = DynamicRoom.randomId();
        this.#transports = new Map();
        this.#peerConnections = new Map();
        this.#listeners = new Set();
        this.#links = new Map();
        this.#generations = new Map();
        this.#candidates = new Map();
        this.#backlog = new Map();
        this.#publications = new Map();
        const SAVED = this.#resumeIdentity?.metadata;
        this.#resumed = !!(SAVED?.sessionId && SAVED.players.includes(this.#self));
        if (SAVED?.sessionId && this.#expectedSessionId !== undefined && this.#expectedSessionId !== SAVED.sessionId) {
            this.#signaler.close();
            this.#resumeIdentity.identity.close();
            throw new Error('resume session does not match expectedSessionId; explicitly reset');
        }
        if (
            this.#fixedMode &&
            ((this.#expectedSessionId !== undefined && !this.#resumed) ||
                (this.#resumed && this.#expectedSessionId === undefined))
        ) {
            this.#signaler.close();
            this.#resumeIdentity.identity.close();
            throw new Error('fixed group resume requires the original identity and expected session; explicitly reset');
        }
        if (
            this.#fixedMode &&
            SAVED?.sessionId &&
            (!SAVED.fixedArmed || !SAVED.fixedHostId || SAVED.players.length !== this.#maxPlayers || !this.#resumed)
        ) {
            this.#signaler.close();
            this.#resumeIdentity.identity.close();
            throw new Error('incomplete fixed group; explicitly reset');
        }
        this.#resumeTargets = new Set(this.#resumed ? SAVED.players : []);
        this.#establishing = this.#role === 'join' || this.#resumed || this.#fixedMode;
        this.#incarnations = new Map([[this.#self, this.#incarnation]]);
        this.#resumeApproved = new Set();
        this.#resumeChecks = new Map();
        this.#resumePeerId = null;
        this.#players = Object.freeze(this.#resumed ? [...SAVED.players] : this.#role === 'host' ? [this.#self] : []);
        this.#coordinatorId = this.#resumed ? SAVED.coordinatorId : this.#role === 'host' ? this.#self : null;
        this.#sessionId = this.#resumed ? SAVED.sessionId : this.#role === 'host' ? DynamicRoom.randomId() : null;
        this.#epoch = this.#resumed ? SAVED.epoch : 0;
        this.#meshPlayers = new Set(this.#players);
        this.#meshUntil = this.#resumed ? Infinity : 0;
        this.#hasBeenAdmitted = this.#players.includes(this.#self);
        this.#allowBranchReconnect = this.#fixedMode && this.#resumed;
        this.#disposed = false;
        this.#settled = false;
        this.#backlogBytes = 0;

        if (this.#fixedMode && !this.#resumed && this.#role === 'host') {
            this.#fixedProbeUntil = nowMs() + GROUP_ROOM_OCCUPANCY_PROBE_MS;
        }
        if (this.#fixedMode) {
            this.#fixed = new FixedGroupBarrier({
                count: this.#maxPlayers,
                self: this.#self,
                host: this.#coordinatorId,
                resumed: this.#resumed ? SAVED : null,
                send: (to, op, players) => this.#send(to, op, { players }),
                connect: (players) => {
                    this.#inviteMesh(players);
                    for (const ID of players) {
                        if (ID !== this.#self) {
                            this.#ensurePeer(ID).catch(() => {});
                        }
                    }
                },
                commit: async (players, host, armed) => {
                    if (this.#disposed) {
                        return false;
                    }
                    if (!armed) {
                        this.#setRoster({ epoch: 1, players, coordinatorId: host, allowBranchReconnect: true });
                    } else if (prepareFixedStart) {
                        await prepareFixedStart(
                            Object.freeze({
                                sessionId: this.#sessionId,
                                initialHostId: host,
                                localPlayerId: this.#self,
                                players: Object.freeze([...players]),
                                epoch: this.#epoch,
                                room: this.#room,
                            }),
                        );
                    }
                    if (this.#disposed) {
                        return false;
                    }
                    return this.#saveResume({ fixedHostId: host, fixedArmed: armed });
                },
                start: () => this.#finish(),
                fail: this.#close,
            });
        }

        let nextAdvertisement = 0;

        this.#ready = new Promise((resolve, reject) => {
            this.#readyResolve = resolve;
            this.#readyReject = reject;
        });
        // Hosts return before any peers exist. Background failures are observable events.

        this.#capability = {
            room: this.#room,
            role: this.#role,
            maxPlayers: this.#maxPlayers,
            resumed: this.#resumed,
            get initialHostId() {
                return OWNER.#fixed?.host;
            },
            get resumePeerId() {
                return OWNER.#resumePeerId;
            },
            localPlayerId: this.#self,
            transports: this.#transports,
            peerConnections: this.#peerConnections,
            get sessionId() {
                return OWNER.#sessionId;
            },
            get coordinatorId() {
                return OWNER.#coordinatorId;
            },
            get players() {
                return OWNER.#players;
            },
            get epoch() {
                return OWNER.#epoch;
            },
            get joining() {
                return !OWNER.#players.includes(OWNER.#self);
            },
            get closed() {
                return OWNER.#disposed;
            },
            get metrics() {
                return {
                    activePeerCount: OWNER.#transports.size,
                    pendingPeerCount: OWNER.#pendingCount(),
                    signalBacklogBytes: OWNER.#backlogBytes,
                };
            },
            subscribe(fn) {
                if (OWNER.#disposed || typeof fn !== 'function') {
                    throw new TypeError('dynamic room subscriber');
                }
                OWNER.#listeners.add(fn);
                return () => OWNER.#listeners.delete(fn);
            },
            setRoster: this.#setRoster,
            connectMesh(value) {
                try {
                    if (OWNER.#disposed) {
                        throw new Error('dynamic room closed');
                    }
                    const NEXT = OWNER.#inviteMesh(value);
                    return Promise.all(NEXT.filter((id) => id !== OWNER.#self).map((id) => OWNER.#ensurePeer(id))).then(
                        () => undefined,
                    );
                } catch (error) {
                    return Promise.reject(error);
                }
            },
            reconnect(id) {
                return OWNER.#ensurePeer(id, true);
            },
            flushResume() {
                return OWNER.#persistedResume;
            },
            forgetResume() {
                OWNER.#persistedResume = OWNER.#resumeIdentity?.forget() ?? Promise.resolve(false);
            },
            disconnect(id) {
                if (!DynamicRoom.validId(id) || id === OWNER.#self) {
                    throw new TypeError('dynamic peer id');
                }
                const LINK = OWNER.#links.get(id);
                if (LINK) {
                    OWNER.#destroyLink(LINK, 'peer disconnected by owner');
                }
                OWNER.#candidates.delete(id);
                OWNER.#meshPlayers.delete(id);
                if (!OWNER.#players.includes(id)) {
                    OWNER.#incarnations.delete(id);
                }
                for (const KEY of OWNER.#backlog.keys()) {
                    if (KEY.startsWith(id + ':')) {
                        OWNER.#forgetBacklog(KEY);
                    }
                }
                return !!LINK;
            },
            close: this.#close,
        };

        this.#signal?.addEventListener('abort', this.#abort, {
            once: true,
        });
        if (this.#signal?.aborted) {
            this.#abort();
            return this.#ready;
        }
        try {
            this.#unsubscribe = this.#signaler.subscribe((envelope) => {
                try {
                    this.#receive(envelope);
                } catch (error) {
                    this.#close(error.message);
                }
            });
        } catch (error) {
            this.#close(error.message);
            return this.#ready;
        }
        if (this.#disposed) {
            this.#unsubscribe?.();
            return this.#ready;
        }
        const REMAINING = timeoutMs - (nowMs() - STARTED_AT);
        if (REMAINING <= 0) {
            this.#close('dynamic room timeout');
            return this.#ready;
        }
        if (this.#establishing) {
            this.#deadline = setTimeout(() => this.#close('dynamic room join timeout'), REMAINING);
        }
        this.#interval = setInterval(() => {
            const NOW = nowMs();
            for (const [ID, UNTIL] of this.#candidates) {
                if (UNTIL <= NOW && !this.#players.includes(ID)) {
                    this.#candidates.delete(ID);
                    this.#incarnations.delete(ID);
                    const LINK = this.#links.get(ID);
                    if (LINK) {
                        this.#destroyLink(LINK, 'dynamic admission timeout');
                    }
                }
            }
            for (const [KEY, QUEUED] of this.#backlog) {
                if (QUEUED.until <= NOW) {
                    this.#forgetBacklog(KEY);
                }
            }
            if (this.#coordinatorId === this.#self && NOW >= nextAdvertisement && NOW >= this.#fixedProbeUntil) {
                nextAdvertisement = NOW + advertiseIntervalMs;
                this.#advertise();
            }
            if (this.#fixed && !this.#resumed && !this.#settled) {
                this.#fixed.pulse(this.#transports);
            }
            if (
                (!this.#settled && this.#establishing && (this.#role !== 'host' || this.#resumed)) ||
                (this.#fixedMode && this.#resumed && this.#transports.size < this.#maxPlayers - 1)
            ) {
                if (this.#resumed) {
                    this.#send('*', 'discover', {
                        resumeSession: this.#sessionId,
                    });
                } else if (!this.#coordinatorId) {
                    this.#send('*', 'discover');
                } else {
                    this.#send(this.#coordinatorId, 'join');
                    this.#ensurePeer(this.#coordinatorId).catch(() => {});
                }
            }
            if (this.#invitation && this.#invitation.until > NOW) {
                this.#send('*', 'mesh', {
                    players: this.#invitation.players,
                    peerIncarnations: Object.fromEntries(this.#incarnations),
                });
            } else {
                this.#invitation = null;
            }
            for (const LINK of this.#links.values()) {
                if (!LINK.peer && NOW >= LINK.nextRetry) {
                    LINK.nextRetry = NOW + retryMs;
                    if (LINK.waitingIncarnation) {
                        if (this.#incarnations.has(LINK.id)) {
                            this.#ensurePeer(LINK.id).catch(() => {});
                        }
                        continue;
                    }
                    if (LINK.resuming && !this.#resumeApproved.has(LINK.id)) {
                        this.#send(LINK.id, 'resume-request', {
                            resumeSession: this.#sessionId,
                        });
                        continue;
                    }
                    if (this.#leader(LINK.id)) {
                        this.#announceLink(LINK);
                    } else if (!LINK.connectionId) {
                        this.#send(LINK.id, 'request', {
                            generation: LINK.requestGeneration,
                            reconnect: LINK.force,
                        });
                    }
                    for (const [TYPE, MESSAGE] of LINK.outbound) {
                        this.#publish(LINK.id, MESSAGE, `${LINK.id}:signal:${LINK.generation}:${TYPE}`).catch(() => {});
                    }
                }
            }
        }, retryMs);
        this.#interval.unref?.();
        this.#status('room-ready', {
            localPlayerId: this.#self,
        });
        if (!this.#disposed) {
            this.#saveResume();
            if (this.#fixed && !this.#resumed && this.#role === 'host') {
                this.#send('*', 'discover');
            } else if (!this.#establishing) {
                this.#advertise();
                this.#finish();
            } else {
                this.#send(
                    '*',
                    'discover',
                    this.#resumed
                        ? {
                              resumeSession: this.#sessionId,
                          }
                        : {},
                );
            }
        }
        return this.#ready;
    }
    #earlyAbort = () => {
        this.#signalController.abort();
        this.#initializationReject(new Error('dynamic room aborted'));
    };
    #status(type, detail = {}) {
        const EVENT = {
            type,
            room: this.#room,
            role: this.#role,
            ...detail,
        };
        try {
            (0, this.#onStatus)(EVENT);
        } catch {
            /* Observers never own room state. */
        }
        for (const FN of [...this.#listeners]) {
            try {
                FN(EVENT);
            } catch {
                /* Observer only. */
            }
        }
    }
    #pendingCount() {
        return [...this.#links.values()].filter((link) => !link.peer).length;
    }
    #accepted(id) {
        return (
            this.#players.includes(id) ||
            (this.#meshPlayers.has(id) && this.#meshUntil > nowMs()) ||
            this.#candidates.has(id)
        );
    }
    #leader(id) {
        return compareIds(this.#self, id) > 0;
    }
    #control(op, extra = {}) {
        return {
            type: 'group',
            mode: 'dynamic',
            version: 1,
            protocol: PROTOCOL_VERSION,
            op,
            sessionId: this.#sessionId,
            coordinatorId: this.#coordinatorId,
            epoch: this.#epoch,
            incarnation: this.#incarnation,
            ...extra,
        };
    }
    #publish(to, payload, key = to + ':' + payload.op) {
        if (this.#disposed) {
            return Promise.reject(new Error('dynamic room closed'));
        }
        if (this.#publications.has(key)) {
            return this.#publications.get(key);
        }
        if (this.#publications.size >= 32) {
            return Promise.reject(new Error('dynamic signaling publication capacity'));
        }
        const PROMISE = Promise.resolve()
            .then(() => {
                if (this.#disposed) {
                    throw new Error('dynamic room closed');
                }
                return this.#signaler.send(to, payload);
            })
            .finally(() => {
                if (this.#publications.get(key) === PROMISE) {
                    this.#publications.delete(key);
                }
            });
        this.#publications.set(key, PROMISE);
        return PROMISE;
    }
    #send(to, op, extra = {}) {
        const PROMISE = this.#publish(
            to,
            this.#control(op, {
                targetIncarnation: this.#incarnations.get(to),
                ...extra,
            }),
        );
        PROMISE.catch((error) => {
            if (!this.#disposed) {
                this.#status('signal-error', {
                    peerId: to,
                    reason: error.message,
                });
            }
        });
        return PROMISE;
    }
    #forgetBacklog(key) {
        const QUEUED = this.#backlog.get(key);
        if (!QUEUED) {
            return;
        }
        for (const ITEM of QUEUED.items) {
            this.#backlogBytes -= ITEM.size;
        }
        this.#backlog.delete(key);
    }
    #rememberGeneration(id, generation) {
        this.#generations.delete(id);
        this.#generations.set(id, generation);
        // Only disconnected tombstones are evicted; live peers always retain their scope.
        for (const OLD of this.#generations.keys()) {
            if (this.#generations.size <= 64) {
                break;
            }
            if (!this.#links.has(OLD) && !this.#accepted(OLD)) {
                this.#generations.delete(OLD);
            }
        }
    }
    #destroyLink(link, reason, notify = true, preserveWaiter = false) {
        if (this.#links.get(link.id) !== link) {
            return;
        }
        this.#links.delete(link.id);
        clearTimeout(link.deadline);
        link.removeStatus?.();
        link.removeRaw?.();
        link.cancelProbe?.();
        link.controller.abort();
        const WAS_CONNECTED = this.#transports.delete(link.id);
        this.#peerConnections.delete(link.id);
        link.peer?.close();
        link.subscribers.clear();
        link.outbound.clear();
        if (!preserveWaiter) {
            link.reject(new Error(reason));
        }
        if (WAS_CONNECTED && notify && !this.#disposed) {
            this.#status('peer-disconnected', {
                peerId: link.id,
                reason,
            });
        }
    }
    #finish() {
        if (this.#disposed || this.#settled) {
            return;
        }
        this.#settled = true;
        clearTimeout(this.#deadline);
        this.#readyResolve(this.#capability);
    }
    #close = (reason = 'dynamic room closed') => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        clearInterval(this.#interval);
        clearTimeout(this.#deadline);
        this.#unsubscribe?.();
        this.#signal?.removeEventListener('abort', this.#abort);
        for (const LINK of [...this.#links.values()]) {
            this.#destroyLink(LINK, reason, false);
        }
        this.#signalController.abort();
        this.#signaler.close();
        this.#resumeIdentity?.identity.close();
        this.#backlog.clear();
        this.#backlogBytes = 0;
        this.#candidates.clear();
        this.#publications.clear();
        if (!this.#settled) {
            this.#settled = true;
            this.#readyReject(new Error(reason));
        }
        this.#status('room-closed', {
            reason,
        });
        this.#listeners.clear();
    };
    #abort = () => {
        this.#close('dynamic room aborted');
    };
    #failLink(link, error) {
        if (this.#disposed || this.#links.get(link.id) !== link) {
            return;
        }
        this.#destroyLink(link, error.message || String(error));
        this.#status('peer-failed', {
            peerId: link.id,
            reason: error.message || String(error),
        });
        // Initial join is bounded by its own deadline and may retry this link.
    }
    #newLink(id, generation, connectionId, prior) {
        if (
            !prior &&
            (this.#pendingCount() >= this.#maxPendingPeers ||
                this.#links.size >= this.#maxPlayers - 1 + this.#maxPendingPeers)
        ) {
            throw new Error('dynamic pending peer capacity');
        }
        let resolve;
        let reject;
        let promise;
        if (prior && !prior.peer) {
            ({ resolve, reject, promise } = prior);
        } else {
            promise = new Promise((yes, no) => {
                resolve = yes;
                reject = no;
            });
            promise.catch(() => {});
        }
        if (prior) {
            this.#destroyLink(prior, 'peer reconnecting', true, !prior.peer);
        }
        const LINK = {
            id,
            generation,
            connectionId,
            resolve,
            reject,
            promise,
            controller: new AbortController(),
            peer: null,
            started: false,
            subscribers: new Set(),
            outbound: new Map(),
            nextRetry: 0,
            requestGeneration: this.#generations.get(id) ?? 0,
            force: false,
        };
        this.#links.set(id, LINK);
        LINK.deadline = setTimeout(() => this.#failLink(LINK, new Error('dynamic peer timeout')), this.#peerTimeoutMs);
        return LINK;
    }
    #scopedSignaler = (link) => {
        const OWNER = this;
        return {
            id: this.#self,
            close() {},
            send(to, payload) {
                if (
                    OWNER.#disposed ||
                    OWNER.#links.get(link.id) !== link ||
                    to !== link.id ||
                    !SIGNAL_TYPES.has(payload?.type)
                ) {
                    return Promise.reject(new Error('dynamic peer scope'));
                }
                const MESSAGE = {
                    ...payload,
                    dynamicSession: OWNER.#sessionId,
                    dynamicGeneration: link.generation,
                    dynamicConnection: link.connectionId,
                    dynamicFrom: OWNER.#incarnation,
                    dynamicTo: OWNER.#incarnations.get(to),
                };
                if (encoder.encode(JSON.stringify(MESSAGE)).length > MAX_SIGNAL_BYTES) {
                    return Promise.reject(new RangeError('dynamic signaling message capacity'));
                }
                // Offers and answers are safe to replay. ICE is bounded by createWebRTCPeer.
                if (payload.type === 'offer' || payload.type === 'answer') {
                    link.outbound.set(payload.type, MESSAGE);
                }
                return Promise.resolve(link.announcement).then(() => {
                    if (OWNER.#disposed || OWNER.#links.get(link.id) !== link) {
                        throw new Error('dynamic peer scope');
                    }
                    return OWNER.#publish(to, MESSAGE, `${to}:signal:${link.generation}:${payload.type}`);
                });
            },
            subscribe(fn) {
                if (typeof fn !== 'function') {
                    throw new TypeError('dynamic signaling subscriber');
                }
                link.subscribers.add(fn);
                const KEY = `${link.id}:${link.generation}:${link.connectionId}`,
                    QUEUED = OWNER.#backlog.get(KEY);
                if (QUEUED) {
                    const ITEMS = QUEUED.items.slice();
                    OWNER.#forgetBacklog(KEY);
                    for (const ITEM of ITEMS) {
                        if (!OWNER.#disposed) {
                            fn(ITEM.envelope);
                        }
                    }
                }
                return () => link.subscribers.delete(fn);
            },
        };
    };
    #saveResume(fixedOverride) {
        if (this.#fixedMode && !fixedOverride && !this.#fixed?.committedRoster) {
            return Promise.resolve(false);
        }
        if (this.#fixedMode && !fixedOverride && this.#fixed?.phase !== 'started') {
            return Promise.resolve(false);
        }
        if (!this.#resumeIdentity || !this.#sessionId) {
            return;
        }
        if (this.#hasBeenAdmitted && !this.#players.includes(this.#self)) {
            this.#resumeIdentity.forget();
            return;
        }
        if (this.#players.includes(this.#self)) {
            this.#hasBeenAdmitted = true;
        }
        this.#persistedResume = this.#resumeIdentity.update({
            sessionId: this.#sessionId,
            coordinatorId: this.#coordinatorId,
            epoch: this.#epoch,
            players: this.#players,
            ...(this.#fixedMode ? (fixedOverride ?? { fixedHostId: this.#fixed.host, fixedArmed: true }) : {}),
        });
        return this.#persistedResume;
    }
    #acceptIncarnations(value, next) {
        if (!value || typeof value !== 'object') {
            return;
        }
        for (const ID of next) {
            if (ID !== this.#self && DynamicRoom.validId(value[ID])) {
                // Existing and pending connections require their own resume challenge before replacement.
                if (!this.#links.has(ID) || !this.#incarnations.has(ID)) {
                    this.#incarnations.set(ID, value[ID]);
                }
            }
        }
    }
    #wrapTransport(link, raw) {
        const INBOX = new DynamicTransportInbox(this.#fixedMode, () =>
            this.#failLink(link, new Error('fixed group transport startup backlog capacity')),
        );
        link.removeRaw = raw.subscribe((bytes) => {
            if (bytes.length === 25 && PROBE_MAGIC.every((value, i) => bytes[i] === value)) {
                if (bytes[8] === 1) {
                    const REPLY = bytes.slice();
                    REPLY[8] = 2;
                    raw.send(REPLY);
                } else if (bytes[8] === 2) {
                    link.onPong?.(bytes.subarray(9));
                }
                return;
            }
            INBOX.push(bytes);
        });
        return {
            get state() {
                return raw.state;
            },
            get bufferedAmount() {
                return raw.bufferedAmount ?? 0;
            },
            send: (data) => raw.send(data),
            close: () => link.peer.close(),
            subscribe: INBOX.subscribe,
            subscribeStatus: (fn) => raw.subscribeStatus?.(fn) ?? (() => {}),
        };
    }
    #probePeer(link) {
        if (!link?.peer || (link.peer.transport.state && link.peer.transport.state !== 'open')) {
            return Promise.resolve(false);
        }
        return new Promise((resolve) => {
            const BYTES = new Uint8Array(25);
            BYTES.set(PROBE_MAGIC);
            BYTES[8] = 1;
            const NONCE = globalThis.crypto.getRandomValues(new Uint8Array(16));
            BYTES.set(NONCE, 9);
            let done = false;
            let timer;
            const FINISH = (alive) => {
                if (done) {
                    return;
                }
                done = true;
                clearTimeout(timer);
                link.onPong = null;
                link.cancelProbe = null;
                resolve(alive);
            };
            link.onPong = (response) => {
                if (NONCE.every((value, i) => response[i] === value)) {
                    FINISH(true);
                }
            };
            link.cancelProbe = () => FINISH(false);
            timer = setTimeout(() => FINISH(false), this.#resumeProbeMs);
            // Backpressure is not evidence of death: reject the duplicate conservatively.
            if (!link.peer.transport.send(BYTES)) {
                FINISH(true);
            }
        });
    }
    #approveResume(id, requestedIncarnation) {
        if (this.#incarnations.get(id) === requestedIncarnation) {
            this.#send(id, 'resume-accept', {
                generation: this.#links.get(id)?.connectionId
                    ? this.#links.get(id).generation
                    : (this.#generations.get(id) ?? 0) + 1,
            });
            return;
        }
        if (this.#resumeChecks.has(id)) {
            return;
        }
        const EXISTING = this.#links.get(id);
        const CHECK = this.#probePeer(EXISTING)
            .then((alive) => {
                if (this.#disposed || this.#links.get(id) !== EXISTING) {
                    return;
                }
                if (alive) {
                    this.#send(id, 'resume-reject', {
                        targetIncarnation: requestedIncarnation,
                    });
                    return;
                }
                // A mesh transition may already be awaiting this reconnect. Keep that
                // pending promise attached to its replacement; rejecting it would fail
                // the whole RoomSession before the approved incarnation can connect.
                if (EXISTING?.peer && this.#links.get(id) === EXISTING) {
                    this.#destroyLink(EXISTING, 'peer resuming');
                }
                this.#incarnations.set(id, requestedIncarnation);
                const GENERATION = (this.#generations.get(id) ?? 0) + 1;
                this.#send(id, 'resume-accept', {
                    generation: GENERATION,
                    targetIncarnation: requestedIncarnation,
                });
                this.#status('peer-resuming', {
                    peerId: id,
                });
                if (this.#leader(id)) {
                    try {
                        this.#startGeneration(id, GENERATION);
                    } catch {
                        // The connection attempt reports failure through its existing status/cleanup path.
                    }
                } else if (EXISTING && this.#links.get(id) === EXISTING) {
                    try {
                        this.#newLink(id, 0, null, EXISTING);
                    } catch {
                        // The replacement attempt reports failure through its existing status/cleanup path.
                    }
                }
            })
            .finally(() => this.#resumeChecks.delete(id));
        this.#resumeChecks.set(id, CHECK);
    }
    #startPeer(link) {
        if (this.#disposed || link.started || this.#links.get(link.id) !== link) {
            return;
        }
        link.started = true;
        Promise.resolve()
            .then(() => {
                if (this.#disposed || this.#links.get(link.id) !== link) {
                    throw new Error('dynamic peer superseded');
                }
                return (0, this.#peerFactory)({
                    initiator: this.#leader(link.id),
                    signaler: this.#scopedSignaler(link),
                    remoteId: link.id,
                    rtcConfig: this.#rtcConfig,
                    timeoutMs: this.#peerTimeoutMs,
                    signal: link.controller.signal,
                    onStatus: (event) =>
                        this.#status('peer-status', {
                            peerId: link.id,
                            event,
                        }),
                });
            })
            .then((peer) => {
                if (this.#disposed || this.#links.get(link.id) !== link) {
                    peer?.close?.();
                    return;
                }
                if (
                    typeof peer?.transport?.send !== 'function' ||
                    typeof peer.transport.subscribe !== 'function' ||
                    typeof peer.close !== 'function'
                ) {
                    peer?.close?.();
                    throw new TypeError('dynamic peer capability');
                }
                if (peer.transport.state && peer.transport.state !== 'open') {
                    peer.close();
                    throw new Error('dynamic transport not open');
                }
                link.peer = peer;
                clearTimeout(link.deadline);
                link.outbound.clear();
                const TRANSPORT = this.#wrapTransport(link, peer.transport);
                this.#transports.set(link.id, TRANSPORT);
                this.#peerConnections.set(link.id, peer.peerConnection);
                if (peer.transport.subscribeStatus) {
                    link.removeStatus = peer.transport.subscribeStatus((state) => {
                        if (state === 'closed' || state === 'failed' || state === 'interrupted') {
                            this.#failLink(link, new Error('dynamic peer ' + state));
                        }
                    });
                }
                link.resolve(TRANSPORT);
                this.#status('peer-connected', {
                    peerId: link.id,
                    transport: TRANSPORT,
                    generation: link.generation,
                });
                if (
                    !this.#disposed &&
                    this.#establishing &&
                    (!this.#fixedMode || this.#resumed) &&
                    (this.#fixedMode
                        ? this.#resumed && this.#resumeApproved.has(link.id)
                        : link.id === this.#coordinatorId || (this.#resumed && this.#coordinatorId === this.#self))
                ) {
                    this.#resumePeerId ??= link.id;
                    this.#fixed?.authorizeRecovery();
                    this.#finish();
                }
            })
            .catch((error) => this.#failLink(link, error));
    }
    #announceLink(link) {
        return this.#send(link.id, 'link', {
            generation: link.generation,
            connectionId: link.connectionId,
        });
    }
    #startGeneration(id, generation) {
        const LINK = this.#newLink(id, generation, DynamicRoom.randomId(), this.#links.get(id));
        this.#rememberGeneration(id, generation);
        LINK.announcement = this.#announceLink(LINK);
        // Errors here fail the individual attempt, not an already running room.
        LINK.announcement.catch((error) => this.#failLink(LINK, error));
        this.#startPeer(LINK);
        return LINK;
    }
    #ensurePeer(id, force = false) {
        if (this.#disposed) {
            return Promise.reject(new Error('dynamic room closed'));
        }
        if (!DynamicRoom.validId(id) || id === this.#self || !this.#accepted(id)) {
            return Promise.reject(new Error('dynamic peer is not invited'));
        }
        const OLD = this.#links.get(id);
        if (this.#resumed && this.#resumeTargets.has(id) && !this.#resumeApproved.has(id)) {
            try {
                const WAITING = OLD ?? this.#newLink(id, 0, null);
                WAITING.resuming = true;
                this.#send(id, 'resume-request', {
                    resumeSession: this.#sessionId,
                });
                return WAITING.promise;
            } catch (error) {
                return Promise.reject(error);
            }
        }
        if (!this.#incarnations.has(id)) {
            try {
                const WAITING = OLD ?? this.#newLink(id, 0, null);
                WAITING.waitingIncarnation = true;
                return WAITING.promise;
            } catch (error) {
                return Promise.reject(error);
            }
        }
        if (OLD && !OLD.waitingIncarnation && (!force || !OLD.peer)) {
            return OLD.promise;
        }
        try {
            if (this.#leader(id)) {
                return this.#startGeneration(id, (this.#generations.get(id) ?? 0) + 1).promise;
            }
            const LINK = this.#newLink(id, 0, null, OLD);
            LINK.force = force;
            this.#send(id, 'request', {
                generation: LINK.requestGeneration,
                reconnect: force,
            });
            return LINK.promise;
        } catch (error) {
            return Promise.reject(error);
        }
    }
    #advertise(to = '*') {
        if (
            this.#coordinatorId !== this.#self ||
            nowMs() < this.#fixedProbeUntil ||
            (this.#resumed && !this.#settled) ||
            (this.#fixed?.players &&
                this.#fixed.phase !== 'started' &&
                (to === '*' || this.#fixed.players.includes(to)))
        ) {
            return;
        }
        this.#send(to, 'hello', {
            players: this.#players,
            maxPlayers: this.#maxPlayers,
            accepting: this.#players.length < this.#maxPlayers && !this.#fixed?.players,
        });
    }
    #inviteMesh(value) {
        const NEXT = DynamicRoom.roster(value, this.#maxPlayers);
        if (this.#fixed?.players && NEXT.some((id) => !this.#fixed.players.includes(id))) {
            throw new Error('fixed mesh must use original roster');
        }
        if (!NEXT.includes(this.#self) || !NEXT.includes(this.#coordinatorId)) {
            throw new TypeError('dynamic mesh requires local player and coordinator');
        }
        this.#meshPlayers = new Set(NEXT);
        this.#meshUntil = nowMs() + this.#peerTimeoutMs;
        if (this.#coordinatorId === this.#self) {
            this.#invitation = {
                players: NEXT,
                until: this.#meshUntil,
            };
            this.#send('*', 'mesh', {
                players: NEXT,
                peerIncarnations: Object.fromEntries(this.#incarnations),
            });
        }
        return NEXT;
    }
    #setRoster = (value) => {
        if (this.#disposed) {
            throw new Error('dynamic room closed');
        }
        const NEXT = DynamicRoom.roster(value?.players, this.#maxPlayers),
            NEXT_EPOCH = integer(value?.epoch, 'epoch', 0, 65534);
        if (this.#fixed?.players && !this.#fixed.matches(NEXT)) {
            throw new Error('fixed roster cannot change');
        }
        if (!DynamicRoom.validId(value?.coordinatorId) || !NEXT.includes(value.coordinatorId)) {
            throw new TypeError('dynamic roster coordinator');
        }
        if (NEXT_EPOCH < this.#epoch) {
            throw new Error('stale dynamic room epoch');
        }
        if (
            NEXT_EPOCH === this.#epoch &&
            (this.#players.join('\n') !== NEXT.join('\n') || this.#coordinatorId !== value.coordinatorId)
        ) {
            throw new Error('conflicting dynamic room epoch');
        }
        this.#players = NEXT;
        this.#epoch = NEXT_EPOCH;
        this.#coordinatorId = value.coordinatorId;
        if (value.allowBranchReconnect === true) {
            this.#allowBranchReconnect = true;
        }
        this.#meshPlayers = new Set(NEXT);
        this.#meshUntil = Infinity;
        this.#invitation = null;
        for (const ID of this.#candidates.keys()) {
            if (NEXT.includes(ID)) {
                this.#candidates.delete(ID);
            }
        }
        for (const ID of this.#incarnations.keys()) {
            if (ID !== this.#self && !NEXT.includes(ID) && !this.#links.has(ID) && !this.#candidates.has(ID)) {
                this.#incarnations.delete(ID);
            }
        }
        this.#saveResume();
        // Existing RTC links deliberately remain open until RoomSession delivers commit.
        if (this.#coordinatorId === this.#self) {
            this.#advertise();
        }
    };
    #routeSignal(envelope) {
        const { from: FROM, to: TO, message: M } = envelope;
        if (
            TO !== this.#self ||
            M.dynamicSession !== this.#sessionId ||
            M.dynamicTo !== this.#incarnation ||
            M.dynamicFrom !== this.#incarnations.get(FROM) ||
            !this.#accepted(FROM) ||
            !Number.isSafeInteger(M.dynamicGeneration) ||
            M.dynamicGeneration < 1 ||
            !DynamicRoom.validId(M.dynamicConnection)
        ) {
            return;
        }
        let size;
        try {
            size = encoder.encode(JSON.stringify(M)).length;
        } catch {
            return;
        }
        if (size > MAX_SIGNAL_BYTES) {
            return;
        }
        const LINK = this.#links.get(FROM);
        if (
            LINK?.generation === M.dynamicGeneration &&
            LINK.connectionId === M.dynamicConnection &&
            LINK.subscribers.size
        ) {
            for (const FN of [...LINK.subscribers]) {
                FN(envelope);
            }
            return;
        }
        // Only a future deterministic initiator may precede its link announcement.
        const KNOWN = this.#generations.get(FROM) ?? 0;
        if (
            this.#leader(FROM) ||
            M.dynamicGeneration < KNOWN ||
            (M.dynamicGeneration === KNOWN &&
                (!LINK || LINK.generation !== M.dynamicGeneration || LINK.connectionId !== M.dynamicConnection))
        ) {
            return;
        }
        const KEY = `${FROM}:${M.dynamicGeneration}:${M.dynamicConnection}`;
        const QUEUED = this.#backlog.get(KEY) ?? {
            items: [],
            until: nowMs() + this.#peerTimeoutMs,
        };
        if (
            QUEUED.items.length >= 32 ||
            (!this.#backlog.has(KEY) && this.#backlog.size >= this.#maxPendingPeers) ||
            this.#backlogBytes + size > MAX_BACKLOG_BYTES
        ) {
            return;
        }
        QUEUED.items.push({
            envelope,
            size,
        });
        this.#backlogBytes += size;
        this.#backlog.set(KEY, QUEUED);
    }
    #receive(envelope) {
        if (
            this.#disposed ||
            !envelope ||
            !DynamicRoom.validId(envelope.from) ||
            envelope.from === this.#self ||
            !['*', this.#self].includes(envelope.to) ||
            !envelope.message ||
            typeof envelope.message !== 'object'
        ) {
            return;
        }
        const { from: FROM, message: M } = envelope;
        if (SIGNAL_TYPES.has(M.type)) {
            this.#routeSignal(envelope);
            return;
        }
        if (M.type !== 'group' || M.mode !== 'dynamic' || M.version !== 1 || M.protocol !== PROTOCOL_VERSION) {
            return;
        }
        if (M.targetIncarnation && M.targetIncarnation !== this.#incarnation) {
            return;
        }
        if (M.op === 'discover') {
            if (
                M.resumeSession === this.#sessionId &&
                this.#players.includes(FROM) &&
                (!this.#fixedMode || this.#fixed.phase === 'started') &&
                DynamicRoom.validId(M.incarnation)
            ) {
                this.#send(FROM, 'resume-hello', {
                    targetIncarnation: M.incarnation,
                    players: this.#players,
                    peerIncarnations: Object.fromEntries(this.#incarnations),
                });
            } else {
                this.#advertise(FROM);
            }
            return;
        }
        if (
            M.op === 'resume-hello' &&
            this.#resumed &&
            (!this.#settled || (this.#fixedMode && !this.#transports.has(FROM))) &&
            M.sessionId === this.#sessionId &&
            this.#players.includes(FROM) &&
            DynamicRoom.validId(M.incarnation)
        ) {
            let next;
            try {
                next = DynamicRoom.roster(M.players, this.#maxPlayers);
                integer(M.epoch, 'epoch', this.#epoch, 65534);
            } catch {
                return;
            }
            if (!next.includes(this.#self) || !next.includes(FROM) || !next.includes(M.coordinatorId)) {
                return;
            }
            if (this.#fixedMode) {
                if (!this.#fixed.matches(next) || M.targetIncarnation !== this.#incarnation || M.epoch < this.#epoch) {
                    return;
                }
                // Do not install a single peer's coordinator/epoch as committed state; RoomSession decides.
                if (this.#resumeApproved.has(FROM)) {
                    return;
                }
                this.#incarnations.set(FROM, M.incarnation);
                this.#ensurePeer(FROM).catch(() => {});
                return;
            }
            this.#players = next;
            this.#epoch = M.epoch;
            this.#coordinatorId = M.coordinatorId;
            this.#meshPlayers = new Set(next);
            this.#meshUntil = Infinity;
            this.#acceptIncarnations(M.peerIncarnations, next);
            this.#incarnations.set(FROM, M.incarnation);
            this.#saveResume();
            const DONOR = this.#coordinatorId === this.#self ? FROM : this.#coordinatorId;
            if (this.#incarnations.has(DONOR)) {
                this.#ensurePeer(DONOR).catch(() => {});
            }
            return;
        }
        if (
            this.#fixedMode &&
            !this.#resumed &&
            this.#role === 'host' &&
            M.op === 'hello' &&
            FROM !== this.#self &&
            M.coordinatorId === FROM &&
            DynamicRoom.validId(M.sessionId) &&
            M.sessionId !== this.#sessionId
        ) {
            if (this.#fixed.phase === 'forming') {
                this.#close('room code is already in use');
            } else {
                this.#advertise(FROM);
            }
            return;
        }
        if (M.op === 'hello' && this.#expectedSessionId !== undefined && M.sessionId !== this.#expectedSessionId) {
            return;
        }
        if (
            M.op === 'hello' &&
            !this.#fixed?.players &&
            !this.#resumed &&
            !this.#settled &&
            this.#role === 'join' &&
            M.coordinatorId === FROM &&
            DynamicRoom.validId(M.sessionId)
        ) {
            if (this.#coordinatorId && (this.#coordinatorId !== FROM || this.#sessionId !== M.sessionId)) {
                return;
            }
            let known;
            try {
                known = DynamicRoom.roster(M.players, this.#maxPlayers);
                integer(M.epoch, 'epoch', 0, 65534);
            } catch {
                return;
            }
            if (!known.includes(FROM)) {
                return;
            }
            if (M.maxPlayers !== this.#maxPlayers) {
                this.#close('dynamic room maxPlayers mismatch');
                return;
            }
            if (M.accepting === false && (!known.includes(this.#self) || this.#fixedMode)) {
                this.#close('dynamic room is full');
                return;
            }
            this.#fixed?.setHost(FROM);
            this.#coordinatorId = FROM;
            this.#sessionId = M.sessionId;
            this.#players = known;
            this.#epoch = M.epoch;
            this.#incarnations.set(FROM, M.incarnation);
            this.#meshPlayers = new Set(known);
            this.#meshUntil = Infinity;
            this.#saveResume();
            this.#send(FROM, 'join');
            this.#ensurePeer(FROM).catch(() => {});
            return;
        }
        const BRANCH_RECONNECT =
            this.#allowBranchReconnect &&
            this.#players.includes(FROM) &&
            ['request', 'link', 'resume-request', 'resume-accept', 'resume-reject'].includes(M.op);
        if (
            !this.#sessionId ||
            M.sessionId !== this.#sessionId ||
            (M.coordinatorId !== this.#coordinatorId && !BRANCH_RECONNECT)
        ) {
            return;
        }
        if (this.#fixed && typeof M.op === 'string' && M.op.startsWith('fixed-')) {
            if (this.#resumed || M.incarnation !== this.#incarnations.get(FROM) || (M.epoch !== 0 && M.epoch !== 1)) {
                return;
            }
            let next;
            try {
                next = DynamicRoom.roster(M.players, this.#maxPlayers);
            } catch {
                return;
            }
            if (
                next.length !== this.#maxPlayers ||
                next.join('\n') !== M.players.join('\n') ||
                !next.includes(FROM) ||
                !next.includes(this.#self) ||
                !next.includes(this.#fixed.host)
            ) {
                return;
            }
            this.#fixed.receive(FROM, M.op, next, this.#transports);
            return;
        }
        if (
            M.op === 'resume-request' &&
            this.#players.includes(FROM) &&
            M.resumeSession === this.#sessionId &&
            (!this.#fixedMode || this.#fixed.phase === 'started') &&
            DynamicRoom.validId(M.incarnation) &&
            (!this.#fixedMode || M.targetIncarnation === this.#incarnation)
        ) {
            this.#approveResume(FROM, M.incarnation);
            return;
        }
        if (
            M.op === 'resume-reject' &&
            this.#resumed &&
            this.#players.includes(FROM) &&
            (!this.#fixedMode ||
                (M.targetIncarnation === this.#incarnation &&
                    this.#links.get(FROM)?.resuming &&
                    !this.#resumeApproved.has(FROM)))
        ) {
            if (this.#fixedMode || !this.#settled) {
                this.#close('duplicate live resume identity');
            } else if (this.#links.get(FROM)?.resuming) {
                this.#failLink(this.#links.get(FROM), new Error('duplicate live resume identity'));
            }
            return;
        }
        if (
            M.op === 'resume-accept' &&
            this.#resumed &&
            this.#players.includes(FROM) &&
            DynamicRoom.validId(M.incarnation) &&
            Number.isSafeInteger(M.generation) &&
            M.generation > 0 &&
            (!this.#fixedMode || M.targetIncarnation === this.#incarnation)
        ) {
            if (this.#resumeApproved.has(FROM)) {
                return;
            }
            this.#incarnations.set(FROM, M.incarnation);
            this.#resumeApproved.add(FROM);
            if (this.#leader(FROM)) {
                try {
                    this.#startGeneration(FROM, Math.max(M.generation, (this.#generations.get(FROM) ?? 0) + 1));
                } catch {
                    // The new generation reports failure through its existing status/cleanup path.
                }
            }
            return;
        }
        if (M.op === 'join' && this.#coordinatorId === this.#self) {
            if (!DynamicRoom.validId(M.incarnation)) {
                return;
            }
            if (this.#incarnations.has(FROM) && this.#incarnations.get(FROM) !== M.incarnation) {
                this.#send(FROM, 'reject', {
                    targetIncarnation: M.incarnation,
                    reason: 'duplicate live identity; use resume',
                });
                return;
            }
            if (this.#fixed?.players && !this.#fixed.players.includes(FROM)) {
                return;
            }
            if (!this.#players.includes(FROM) && !this.#candidates.has(FROM)) {
                let authorized = false;
                try {
                    authorized =
                        (0, this.#authorizeJoin)(FROM, {
                            sessionId: this.#sessionId,
                            room: this.#room,
                        }) === true;
                } catch {
                    /* Admission callbacks fail closed. */
                }
                if (!authorized) {
                    this.#send(FROM, 'reject', {
                        targetIncarnation: M.incarnation,
                        reason: 'dynamic room admission reservation required',
                    });
                    return;
                }
                if (
                    this.#players.length + this.#candidates.size >= this.#maxPlayers ||
                    this.#pendingCount() >= this.#maxPendingPeers
                ) {
                    this.#send(FROM, 'reject', {
                        targetIncarnation: M.incarnation,
                        reason: 'dynamic room is full',
                    });
                    return;
                }
                this.#candidates.set(FROM, nowMs() + this.#peerTimeoutMs);
            }
            this.#incarnations.set(FROM, M.incarnation);
            this.#ensurePeer(FROM).catch(() => {});
            return;
        }
        if (M.op === 'reject' && !this.#settled && FROM === this.#coordinatorId) {
            this.#close(typeof M.reason === 'string' ? M.reason.slice(0, 256) : 'dynamic room rejected');
            return;
        }
        if (
            M.op === 'mesh' &&
            FROM === this.#coordinatorId &&
            M.incarnation === this.#incarnations.get(FROM) &&
            M.epoch === this.#epoch
        ) {
            let next;
            try {
                next = DynamicRoom.roster(M.players, this.#maxPlayers);
            } catch {
                return;
            }
            if (
                !next.includes(this.#self) ||
                !next.includes(this.#coordinatorId) ||
                (this.#fixed?.players && next.some((id) => !this.#fixed.players.includes(id)))
            ) {
                return;
            }
            this.#acceptIncarnations(M.peerIncarnations, next);
            this.#meshPlayers = new Set(next);
            this.#meshUntil = nowMs() + this.#peerTimeoutMs;
            for (const ID of next) {
                if (ID !== this.#self) {
                    this.#ensurePeer(ID).catch(() => {});
                }
            }
            return;
        }
        if (!this.#accepted(FROM) || M.incarnation !== this.#incarnations.get(FROM)) {
            return;
        }
        if (this.#fixedMode && this.#resumed && !this.#settled && !this.#resumeApproved.has(FROM)) {
            return;
        }
        if (M.op === 'request' && this.#leader(FROM) && Number.isSafeInteger(M.generation) && M.generation >= 0) {
            const LINK = this.#links.get(FROM),
                GENERATION = this.#generations.get(FROM) ?? 0;
            if (M.generation > GENERATION) {
                return;
            }
            if (!LINK || (M.reconnect === true && M.generation === GENERATION && LINK.peer)) {
                try {
                    this.#startGeneration(FROM, GENERATION + 1);
                } catch {
                    /* Pending capacity is bounded. */
                }
            } else if (LINK.connectionId) {
                this.#announceLink(LINK);
            }
        } else if (
            M.op === 'link' &&
            !this.#leader(FROM) &&
            Number.isSafeInteger(M.generation) &&
            M.generation > 0 &&
            DynamicRoom.validId(M.connectionId)
        ) {
            const KNOWN = this.#generations.get(FROM) ?? 0,
                CURRENT = this.#links.get(FROM);
            if (M.generation < KNOWN || (M.generation === KNOWN && CURRENT?.connectionId !== M.connectionId)) {
                return;
            }
            if (CURRENT?.generation === M.generation && CURRENT.connectionId === M.connectionId) {
                return;
            }
            try {
                const LINK = this.#newLink(FROM, M.generation, M.connectionId, CURRENT);
                this.#rememberGeneration(FROM, M.generation);
                this.#startPeer(LINK);
            } catch {
                /* Pending capacity is bounded. */
            }
        }
    }
}
