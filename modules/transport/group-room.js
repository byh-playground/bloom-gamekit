import { GROUP_ROOM_OCCUPANCY_PROBE_MS } from './group-occupancy.js';
import { PROTOCOL_VERSION, encoder } from '../_rollback-shared/protocol.js';
import { compareIds, integer, nowMs } from '../deterministic/utilities.js';
import { createNostrSignaler } from './nostr.js';
import { createWebRTCPeer } from './webrtc.js';
import { createStarTransports } from './star-transport.js';

class GroupRoom {
    static groupRoomId(value) {
        return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    }
}

/** Fixed-roster 2..8-player room. Topology changes transports, never the simulation Core. */
export async function createNostrGroupRoom(...args) {
    return new NostrGroupRoom().open(...args);
}
class NostrGroupRoom {
    #role;
    #room;
    #playerCount;
    #topology;
    #rtcConfig;
    #timeoutMs;
    #onStatus;
    #signal;
    #peerFactory;
    #peerController;
    #signalController;
    #startedAt;
    #signaler;
    async open({
        role,
        room,
        playerCount = 2,
        topology = 'mesh',
        namespace = 'rollback-netcode',
        relays,
        rtcConfig,
        timeoutMs = 60000,
        onStatus = () => {},
        signal,
        signalerFactory = createNostrSignaler,
        peerFactory = createWebRTCPeer,
    } = {}) {
        this.#role = role;
        this.#room = room;
        this.#playerCount = playerCount;
        this.#topology = topology;
        this.#rtcConfig = rtcConfig;
        this.#timeoutMs = timeoutMs;
        this.#onStatus = onStatus;
        this.#signal = signal;
        this.#peerFactory = peerFactory;

        if (!['host', 'join'].includes(this.#role) || !['mesh', 'star'].includes(this.#topology)) {
            throw new TypeError('group room role/topology');
        }
        integer(this.#playerCount, 'playerCount', 2, 8);
        integer(this.#timeoutMs, 'timeoutMs', 1, 120000);
        if (
            typeof namespace !== 'string' ||
            !namespace.trim() ||
            new TextEncoder().encode(namespace + ':group-v1').length > 128
        ) {
            throw new TypeError('group namespace');
        }
        if ([this.#onStatus, signalerFactory, this.#peerFactory].some((fn) => typeof fn !== 'function')) {
            throw new TypeError('group room capability');
        }
        if (this.#signal?.aborted) {
            throw new Error('group room aborted');
        }

        if (!this.#room && this.#role === 'host') {
            this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
        }
        if (!/^\d{4}$/.test(this.#room ?? '')) {
            throw new TypeError('four-digit room');
        }
        this.#peerController = new AbortController();
        this.#signalController = new AbortController();
        this.#startedAt = nowMs();

        this.#signal?.addEventListener('abort', this.#earlyAbort, {
            once: true,
        });

        try {
            this.#signaler = await signalerFactory({
                room: this.#room,
                namespace: namespace + ':group-v1',
                relays,
                signal: this.#signalController.signal,
                timeoutMs: Math.min(this.#timeoutMs, 10000),
                onStatus: this.#onStatus,
                maxVerificationsPerSecond: Math.max(16, this.#playerCount * 4),
                verificationBurst: this.#playerCount * 4,
            });
            if (
                !GroupRoom.groupRoomId(this.#signaler?.id) ||
                typeof this.#signaler.send !== 'function' ||
                typeof this.#signaler.subscribe !== 'function' ||
                typeof this.#signaler.close !== 'function'
            ) {
                throw new TypeError('group signaler capability');
            }
            if (this.#signal?.aborted || this.#signalController.signal.aborted) {
                throw new Error('group room aborted');
            }
        } catch (error) {
            this.#earlyAbort();
            this.#signaler?.close?.();
            this.#signal?.removeEventListener('abort', this.#earlyAbort);
            throw error;
        }
        this.#signal?.removeEventListener('abort', this.#earlyAbort);
        return new Promise((resolve, reject) =>
            new GroupHandshake().open(
                resolve,
                reject,
                this.#role,
                this.#room,
                this.#playerCount,
                this.#topology,
                this.#rtcConfig,
                this.#timeoutMs,
                this.#onStatus,
                this.#signal,
                this.#peerFactory,
                this.#random,
                this.#peerController,
                this.#signalController,
                this.#startedAt,
                this.#signaler,
            ),
        );
    }
    #random = () =>
        [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((v) => v.toString(16).padStart(2, '0')).join('');
    #earlyAbort = () => {
        this.#peerController.abort();
        this.#signalController.abort();
    };
}

class GroupHandshake {
    #resolve;
    #reject;
    #role;
    #room;
    #playerCount;
    #topology;
    #rtcConfig;
    #timeoutMs;
    #onStatus;
    #signal;
    #peerFactory;
    #peerController;
    #signalController;
    #signaler;
    #self;
    #members;
    #departed;
    #acks;
    #ready;
    #starts;
    #peers;
    #subscribers;
    #backlog;
    #controlPending;
    #removers;
    #host;
    #sessionId;
    #roster;
    #rosterKey;
    #phase;
    #disposed;
    #settled;
    #connecting;
    #localReady;
    #unsubscribe;
    #interval;
    #collisionTimer;
    #deadline;
    #router;
    #backlogBytes;
    #startPublished;
    open(
        resolve,
        reject,
        role,
        room,
        playerCount,
        topology,
        rtcConfig,
        timeoutMs,
        onStatus,
        signal,
        peerFactory,
        random,
        peerController,
        signalController,
        startedAt,
        signaler,
    ) {
        this.#resolve = resolve;
        this.#reject = reject;
        this.#role = role;
        this.#room = room;
        this.#playerCount = playerCount;
        this.#topology = topology;
        this.#rtcConfig = rtcConfig;
        this.#timeoutMs = timeoutMs;
        this.#onStatus = onStatus;
        this.#signal = signal;
        this.#peerFactory = peerFactory;
        this.#peerController = peerController;
        this.#signalController = signalController;
        this.#signaler = signaler;

        this.#self = this.#signaler.id;
        this.#members = new Set([this.#self]);
        this.#departed = new Set();
        this.#acks = new Set([this.#self]);
        this.#ready = new Set();
        this.#starts = new Set([this.#self]);
        this.#peers = new Map();
        this.#subscribers = new Map();
        this.#backlog = new Map();
        this.#controlPending = new Map();
        this.#removers = [];
        this.#host = this.#role === 'host' ? this.#self : null;
        this.#sessionId = this.#role === 'host' ? random() : null;
        this.#roster = null;
        this.#rosterKey = '';
        this.#phase = this.#role === 'host' ? 'checking' : 'discovering';
        this.#disposed = false;
        this.#settled = false;
        this.#connecting = false;
        this.#localReady = false;

        this.#backlogBytes = 0;
        this.#startPublished = false;

        this.#signal?.addEventListener('abort', this.#abort, {
            once: true,
        });
        if (this.#signal?.aborted) {
            this.#abort();
            return;
        }
        this.#unsubscribe = this.#signaler.subscribe(this.#receive);
        if (this.#disposed) {
            this.#unsubscribe?.();
            return;
        }
        const REMAINING = this.#timeoutMs - (nowMs() - startedAt);
        if (REMAINING <= 0) {
            this.#fail(new Error('group room timeout'));
            return;
        }
        this.#deadline = setTimeout(() => this.#fail(new Error('group room timeout: ' + this.#phase)), REMAINING);
        this.#interval = setInterval(() => {
            if (this.#disposed) {
                return;
            }
            if (this.#role === 'host') {
                if (this.#phase === 'collecting') {
                    this.#advertise();
                } else if (this.#phase === 'roster') {
                    this.#publishRoster();
                } else if (this.#phase === 'connecting') {
                    this.#send('*', 'connect', {
                        rosterKey: this.#rosterKey,
                    });
                } else if (this.#phase === 'starting') {
                    this.#send('*', 'start', {
                        rosterKey: this.#rosterKey,
                    }).then(() => {
                        this.#startPublished = true;
                        this.#hostProgress();
                    });
                }
            } else if (!this.#host) {
                this.#send('*', 'discover');
            } else if (!this.#roster) {
                this.#send(this.#host, 'join');
            } else if (!this.#connecting) {
                this.#send(this.#host, 'ack', {
                    rosterKey: this.#rosterKey,
                });
            } else if (this.#localReady) {
                this.#send(this.#host, 'ready', {
                    rosterKey: this.#rosterKey,
                });
            }
        }, 1000);
        this.#status('room');
        if (this.#disposed) {
            return;
        }
        if (this.#role === 'host') {
            this.#collisionTimer = setTimeout(() => {
                if (!this.#disposed) {
                    this.#phase = 'collecting';
                    this.#advertise();
                }
            }, GROUP_ROOM_OCCUPANCY_PROBE_MS);
        } else {
            this.#send('*', 'discover');
        }
    }
    #status(type, detail = {}) {
        try {
            (0, this.#onStatus)({
                type,
                room: this.#room,
                role: this.#role,
                playerCount: this.#playerCount,
                topology: this.#topology,
                phase: this.#phase,
                ...detail,
            });
        } catch {
            // Status observers must not interrupt connection setup or cleanup.
        }
    }
    #message(op, extra = {}) {
        return {
            type: 'group',
            version: 1,
            protocol: PROTOCOL_VERSION,
            op,
            host: this.#host,
            sessionId: this.#sessionId,
            playerCount: this.#playerCount,
            topology: this.#topology,
            ...extra,
        };
    }
    #dispose(reason, notify = true) {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        clearInterval(this.#interval);
        clearTimeout(this.#collisionTimer);
        clearTimeout(this.#deadline);
        this.#unsubscribe?.();
        this.#signal?.removeEventListener('abort', this.#abort);
        this.#peerController.abort();
        this.#removers.splice(0).forEach((fn) => fn());
        this.#router?.close();
        this.#peers.forEach((p) => p.close());
        this.#peers.clear();
        this.#subscribers.clear();
        this.#backlog.clear();
        this.#backlogBytes = 0;
        // Give a departure publication a bounded grace period; RTC closes immediately.
        const FINISH = () => {
            this.#signalController.abort();
            this.#signaler.close();
        };
        if (notify && this.#host && this.#sessionId) {
            const GRACE = setTimeout(FINISH, 1500);
            GRACE.unref?.();
            Promise.resolve()
                .then(() =>
                    this.#signaler.send(
                        this.#role === 'host' ? '*' : this.#host,
                        this.#message('leave', {
                            reason,
                        }),
                    ),
                )
                .catch(() => {})
                .finally(() => {
                    clearTimeout(GRACE);
                    FINISH();
                });
        } else {
            FINISH();
        }
    }
    #fail = (error, notify = true) => {
        if (this.#disposed) {
            return;
        }
        const VALUE = error instanceof Error ? error : new Error(String(error));
        const FORMER = this.#phase;
        this.#phase = 'failed';
        this.#dispose(VALUE.message, notify);
        this.#status('group-failed', {
            reason: VALUE.message,
            previousPhase: FORMER,
        });
        if (!this.#settled) {
            this.#settled = true;
            (0, this.#reject)(VALUE);
        }
    };
    #abort = () => {
        this.#fail(new Error('group room aborted'));
    };
    #send(to, op, extra = {}) {
        if (this.#disposed) {
            return Promise.resolve();
        }
        const KEY = to + ':' + op;
        if (this.#controlPending.has(KEY)) {
            return this.#controlPending.get(KEY);
        }
        if (this.#controlPending.size >= 32) {
            return Promise.resolve();
        }
        const PENDING = Promise.resolve()
            .then(() => {
                if (!this.#disposed) {
                    return this.#signaler.send(to, this.#message(op, extra));
                }
            })
            .catch((error) => {
                this.#fail(error);
            })
            .finally(() => this.#controlPending.delete(KEY));
        this.#controlPending.set(KEY, PENDING);
        return PENDING;
    }
    #close = () => {
        if (this.#disposed) {
            return;
        }
        const PENDING = !this.#settled;
        this.#phase = 'closed';
        this.#dispose('room closed');
        this.#status('group-closed');
        if (PENDING) {
            this.#settled = true;
            (0, this.#reject)(new Error('group room closed'));
        }
    };
    #finish = () => {
        const OWNER = this;
        if (this.#disposed || this.#settled || !this.#localReady) {
            return;
        }
        this.#settled = true;
        this.#phase = 'running';
        clearTimeout(this.#deadline);
        clearInterval(this.#interval);
        const PHYSICAL = new Map([...this.#peers].map(([id, peer]) => [id, peer.transport]));
        this.#status('group-started', {
            players: [...this.#roster],
            localPlayerId: this.#self,
        });
        // A status observer is allowed to close/abort before the result is exposed.
        if (this.#disposed) {
            (0, this.#reject)(new Error('group room closed by observer'));
            return;
        }
        (0, this.#resolve)({
            room: this.#room,
            sessionId: this.#sessionId,
            playerCount: this.#playerCount,
            topology: this.#topology,
            players: Object.freeze([...this.#roster]),
            localPlayerId: this.#self,
            authorityPlayerId: this.#host,
            hostPlayerId: this.#host,
            transports: new Map(this.#router?.transports ?? PHYSICAL),
            peerConnections: new Map([...this.#peers].map(([id, peer]) => [id, peer.peerConnection])),
            get closed() {
                return OWNER.#disposed;
            },
            get metrics() {
                return OWNER.#router?.metrics ?? null;
            },
            close: this.#close,
        });
    };
    // Membership after the start barrier belongs to the session. Closing one
    // mesh edge must not tear down unrelated peers during host transfer.
    #runningMesh() {
        return this.#phase === 'running' && this.#topology === 'mesh' && this.#playerCount > 2;
    }
    #hostProgress() {
        if (this.#disposed || this.#role !== 'host' || !this.#roster) {
            return;
        }
        if (this.#phase === 'roster' && this.#acks.size === this.#playerCount) {
            this.#phase = 'connecting';
            this.#connect();
            this.#send('*', 'connect', {
                rosterKey: this.#rosterKey,
            });
        }
        if (this.#phase === 'connecting' && this.#ready.size === this.#playerCount) {
            this.#phase = 'starting';
            this.#send('*', 'start', {
                rosterKey: this.#rosterKey,
            }).then(() => {
                this.#startPublished = true;
                this.#hostProgress();
            });
        }
        if (this.#phase === 'starting' && this.#startPublished && this.#starts.size === this.#playerCount) {
            this.#finish();
        }
    }
    #wantedPeers() {
        return this.#roster.filter(
            (id) => id !== this.#self && (this.#topology === 'mesh' || this.#self === this.#host || id === this.#host),
        );
    }
    #scopedSignaler = (remote) => {
        const OWNER = this;
        return {
            id: this.#self,
            send(to, payload) {
                if (OWNER.#disposed || to !== remote) {
                    return Promise.reject(new Error('group peer scope'));
                }
                return OWNER.#signaler.send(to, {
                    ...payload,
                    groupSession: OWNER.#sessionId,
                });
            },
            subscribe(fn) {
                const SET = OWNER.#subscribers.get(remote) ?? new Set();
                OWNER.#subscribers.set(remote, SET);
                SET.add(fn);
                const QUEUED = OWNER.#backlog.get(remote) ?? [];
                OWNER.#backlog.delete(remote);
                for (const ITEM of QUEUED) {
                    OWNER.#backlogBytes -= ITEM.size;
                    if (!OWNER.#disposed) {
                        fn(ITEM.envelope);
                    }
                }
                return () => SET.delete(fn);
            },
            close() {},
        };
    };
    #connect() {
        if (this.#disposed || this.#connecting || !this.#roster) {
            return;
        }
        this.#connecting = true;
        this.#phase = 'connecting';
        this.#status('group-connecting', {
            players: [...this.#roster],
        });
        if (this.#disposed) {
            return;
        }
        Promise.all(
            this.#wantedPeers().map((remote) =>
                Promise.resolve()
                    .then(() => {
                        if (this.#disposed) {
                            throw new Error('group room closed');
                        }
                        return (0, this.#peerFactory)({
                            initiator: compareIds(this.#self, remote) > 0,
                            signaler: this.#scopedSignaler(remote),
                            remoteId: remote,
                            rtcConfig: this.#rtcConfig,
                            timeoutMs: Math.min(this.#timeoutMs, 30000),
                            onStatus: (event) =>
                                this.#status('group-peer', {
                                    peerId: remote,
                                    event,
                                }),
                            signal: this.#peerController.signal,
                        });
                    })
                    .then((peer) => {
                        if (this.#disposed) {
                            peer.close();
                            return;
                        }
                        if (!peer?.transport?.send || !peer.transport.subscribe || typeof peer.close !== 'function') {
                            throw new TypeError('group peer capability');
                        }
                        this.#peers.set(remote, peer);
                        if (peer.transport.subscribeStatus) {
                            this.#removers.push(
                                peer.transport.subscribeStatus((state) => {
                                    if (
                                        !this.#disposed &&
                                        !this.#runningMesh() &&
                                        (state === 'closed' ||
                                            state === 'failed' ||
                                            (!this.#settled && state === 'interrupted'))
                                    ) {
                                        this.#fail(new Error('group peer unavailable: ' + remote));
                                    }
                                }),
                            );
                        }
                    }),
            ),
        )
            .then(() => {
                if (this.#disposed) {
                    return;
                }
                if ([...this.#peers.values()].some((p) => p.transport.state && p.transport.state !== 'open')) {
                    throw new Error('group transport not open');
                }
                if (this.#topology === 'star') {
                    this.#router = createStarTransports({
                        players: this.#roster,
                        localPlayerId: this.#self,
                        hostPlayerId: this.#host,
                        sessionId: this.#sessionId,
                        physicalTransports: new Map([...this.#peers].map(([id, p]) => [id, p.transport])),
                        onError: this.#fail,
                    });
                }
                this.#localReady = true;
                this.#status('group-ready', {
                    players: [...this.#roster],
                });
                if (this.#disposed) {
                    return;
                }
                if (this.#role === 'host') {
                    this.#ready.add(this.#self);
                    this.#hostProgress();
                } else {
                    this.#send(this.#host, 'ready', {
                        rosterKey: this.#rosterKey,
                    });
                }
            })
            .catch(this.#fail);
    }
    #publishRoster() {
        this.#send('*', 'roster', {
            players: this.#roster,
            rosterKey: this.#rosterKey,
        });
    }
    #advertise(to = '*') {
        this.#send(to, 'hello', {
            accepting: this.#phase === 'collecting',
            memberCount: this.#members.size,
        });
    }
    #acceptRoster(from, m) {
        if (
            from !== this.#host ||
            !Array.isArray(m.players) ||
            m.players.length !== this.#playerCount ||
            m.players.some((id) => !GroupRoom.groupRoomId(id)) ||
            new Set(m.players).size !== this.#playerCount ||
            !m.players.includes(this.#self) ||
            !m.players.includes(this.#host) ||
            m.players.join('\n') !== [...m.players].sort(compareIds).join('\n') ||
            m.rosterKey !== m.players.join('\n')
        ) {
            this.#fail(new Error('invalid group roster'));
            return;
        }
        if (this.#roster && this.#rosterKey !== m.rosterKey) {
            this.#fail(new Error('group roster changed'));
            return;
        }
        if (!this.#roster) {
            this.#roster = Object.freeze([...m.players]);
            this.#rosterKey = m.rosterKey;
            this.#phase = 'roster';
            this.#status('group-roster', {
                players: [...this.#roster],
            });
        }
        this.#send(this.#host, 'ack', {
            rosterKey: this.#rosterKey,
        });
    }
    #receive = (envelope) => {
        if (
            this.#disposed ||
            !envelope ||
            envelope.from === this.#self ||
            !GroupRoom.groupRoomId(envelope.from) ||
            !['*', this.#self].includes(envelope.to) ||
            !envelope.message ||
            typeof envelope.message !== 'object'
        ) {
            return;
        }
        const { from: FROM, to: TO, message: M } = envelope;
        if (['offer', 'answer', 'ice', 'bye'].includes(M.type)) {
            if (
                !this.#roster ||
                TO !== this.#self ||
                M.groupSession !== this.#sessionId ||
                !this.#wantedPeers().includes(FROM)
            ) {
                return;
            }
            const SET = this.#subscribers.get(FROM);
            if (SET?.size) {
                for (const FN of SET) {
                    FN(envelope);
                }
                return;
            }
            const SIZE = encoder.encode(JSON.stringify(M)).length,
                QUEUED = this.#backlog.get(FROM) ?? [];
            if (QUEUED.length >= 32 || this.#backlogBytes + SIZE > 2 * 1024 * 1024) {
                this.#fail(new Error('group signaling backlog capacity'));
                return;
            }
            QUEUED.push({
                envelope,
                size: SIZE,
            });
            this.#backlog.set(FROM, QUEUED);
            this.#backlogBytes += SIZE;
            return;
        }
        if (M.type !== 'group' || M.version !== 1 || M.protocol !== PROTOCOL_VERSION) {
            return;
        }
        if (this.#role === 'host' && M.op === 'hello' && M.host === FROM) {
            if (['checking', 'collecting'].includes(this.#phase)) {
                this.#fail(new Error('room code is already in use'));
            } else if (M.accepting !== false) {
                this.#advertise(FROM);
            }
            return;
        }
        if (this.#role === 'join' && M.op === 'hello' && M.host === FROM && GroupRoom.groupRoomId(M.sessionId)) {
            if (this.#host && (this.#host !== FROM || this.#sessionId !== M.sessionId)) {
                return;
            }
            if (M.playerCount !== this.#playerCount || M.topology !== this.#topology) {
                this.#fail(new Error('group playerCount/topology mismatch'), false);
                return;
            }
            const SELECTED = !!this.#host;
            if (!this.#host) {
                this.#host = FROM;
                this.#sessionId = M.sessionId;
            }
            if (!this.#roster) {
                if (M.accepting === false && !SELECTED) {
                    this.#fail(new Error('group room is full or already started'), false);
                    return;
                }
                this.#send(this.#host, 'join');
            }
            return;
        }
        if (this.#role === 'host' && M.op === 'discover') {
            if (this.#phase !== 'checking') {
                this.#advertise(FROM);
            }
            return;
        }
        if (
            M.host !== this.#host ||
            M.sessionId !== this.#sessionId ||
            M.playerCount !== this.#playerCount ||
            M.topology !== this.#topology
        ) {
            return;
        }
        if (M.op === 'leave' && this.#runningMesh()) {
            return;
        }
        if (this.#role === 'host') {
            if (M.op === 'join') {
                if (this.#members.has(FROM)) {
                    if (this.#roster) {
                        this.#publishRoster();
                    }
                    return;
                }
                if (this.#phase !== 'collecting' || this.#departed.has(FROM)) {
                    this.#send(FROM, 'reject', {
                        reason: 'group room is full or already started',
                    });
                    return;
                }
                this.#members.add(FROM);
                this.#status('group-members', {
                    players: [...this.#members].sort(compareIds),
                });
                if (this.#disposed) {
                    return;
                }
                if (this.#members.size === this.#playerCount) {
                    this.#roster = Object.freeze([...this.#members].sort(compareIds));
                    this.#rosterKey = this.#roster.join('\n');
                    this.#phase = 'roster';
                    this.#status('group-roster', {
                        players: [...this.#roster],
                    });
                    this.#publishRoster();
                }
            } else if (M.op === 'leave' && this.#members.has(FROM)) {
                if (this.#phase === 'collecting') {
                    this.#members.delete(FROM);
                    this.#departed.add(FROM);
                    if (this.#departed.size > 64) {
                        this.#fail(new Error('group membership churn limit'));
                    } else {
                        this.#status('group-members', {
                            players: [...this.#members].sort(compareIds),
                        });
                    }
                } else {
                    this.#fail(new Error('group participant left'));
                }
            } else if (this.#roster?.includes(FROM) && M.rosterKey === this.#rosterKey) {
                if (M.op === 'ack') {
                    this.#acks.add(FROM);
                }
                if (M.op === 'ready' && ['connecting', 'starting'].includes(this.#phase)) {
                    this.#ready.add(FROM);
                }
                if (M.op === 'start-ack' && this.#phase === 'starting') {
                    this.#starts.add(FROM);
                }
                this.#hostProgress();
            }
        } else if (FROM === this.#host) {
            if (M.op === 'reject') {
                this.#fail(new Error(String(M.reason || 'group rejected')), false);
            } else if (M.op === 'leave') {
                this.#fail(new Error('group host left'), false);
            } else if (M.op === 'roster') {
                this.#acceptRoster(FROM, M);
            } else if (this.#roster && M.rosterKey === this.#rosterKey) {
                if (M.op === 'connect') {
                    this.#connect();
                    if (this.#localReady) {
                        this.#send(this.#host, 'ready', {
                            rosterKey: this.#rosterKey,
                        });
                    }
                }
                if (M.op === 'start' && this.#localReady) {
                    this.#send(this.#host, 'start-ack', {
                        rosterKey: this.#rosterKey,
                    }).then(this.#finish);
                }
            }
        }
    };
}
