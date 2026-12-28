import { PROTOCOL_VERSION, encoder } from '../_rollback-shared/protocol.js';
import { integer, nowMs } from '../deterministic/utilities.js';
import { createNostrSignaler } from './nostr.js';
import { createNostrDynamicRoom } from './dynamic-room.js';
import { createResumeRecord, createRoomResumeIdentity, resetRoomResume } from './room-resume-identity.js';
import { memoryAdapter as MEMORY_ADAPTER, SaveError as SAVE_ERROR } from '../save/index.js';

class PublicRoom {
    static idValid(value) {
        return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
    }

    static randomId() {
        return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
            .map((n) => n.toString(16).padStart(2, '0'))
            .join('');
    }

    static randomRoom() {
        return String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
    }

    static error(code, message) {
        return Object.assign(new Error(message), {
            code,
        });
    }

    /** Advisory, short-lived public room discovery. Only RoomSession commits game admission. */
    static async createNostrPublicRoom(...args) {
        return new PublicRoomSession().open(...args);
    }
}
const CREATE_NOSTR_PUBLIC_ROOM = PublicRoom.createNostrPublicRoom;
export { CREATE_NOSTR_PUBLIC_ROOM as createNostrPublicRoom };

const DIRECTORY_LIMIT = 64,
    PUBLICATION_LIMIT = 16;

class PublicRoomSession {
    #namespace;
    #simulationVersion;
    #maxPlayers;
    #discoveryMs;
    #totalTimeoutMs;
    #leaseMs;
    #reservationMs;
    #maxAttempts;
    #relays;
    #rtcConfig;
    #resume;
    #signal;
    #onStatus;
    #signalerFactory;
    #dynamicRoomFactory;
    #dynamicOptions;
    #started;
    #startedWallAt;
    #controller;
    #directory;
    #reservations;
    #publications;
    #ephemeral;
    #disposed;
    #everAdmitted;
    #resumeForgotten;
    #room;
    #directorySignaler;
    #removeDirectory;
    #removeRoom;
    #interval;
    #nextAdvertisement;
    #sequence;
    #reservationWaiter;
    #selected;
    #setupTimer;
    #generation;
    #directoryId;
    #pointer;
    #pointerRecord;
    #storedUntil;
    #timerWaiters;
    #observers;
    async open({
        namespace = 'rollback-netcode',
        simulationVersion,
        maxPlayers = 5,
        discoveryMs = 1500,
        totalTimeoutMs = 60000,
        leaseMs = 15000,
        reservationMs = 30000,
        maxAttempts = 3,
        relays,
        rtcConfig,
        resume,
        signal,
        onStatus = () => {},
        signalerFactory = createNostrSignaler,
        dynamicRoomFactory = createNostrDynamicRoom,
        ...dynamicOptions
    } = {}) {
        const OWNER = this;
        this.#namespace = namespace;
        this.#simulationVersion = simulationVersion;
        this.#maxPlayers = maxPlayers;
        this.#discoveryMs = discoveryMs;
        this.#totalTimeoutMs = totalTimeoutMs;
        this.#leaseMs = leaseMs;
        this.#reservationMs = reservationMs;
        this.#maxAttempts = maxAttempts;
        this.#relays = relays;
        this.#rtcConfig = rtcConfig;
        this.#resume = resume;
        this.#signal = signal;
        this.#onStatus = onStatus;
        this.#signalerFactory = signalerFactory;
        this.#dynamicRoomFactory = dynamicRoomFactory;
        this.#dynamicOptions = dynamicOptions;

        if (
            typeof this.#namespace !== 'string' ||
            !this.#namespace.trim() ||
            encoder.encode(this.#namespace + ':public-v1').length > 128
        ) {
            throw new TypeError('public room namespace');
        }
        if (
            typeof this.#simulationVersion !== 'string' ||
            !this.#simulationVersion.length ||
            encoder.encode(this.#simulationVersion).length > 128
        ) {
            throw new TypeError('public simulationVersion');
        }
        integer(this.#maxPlayers, 'maxPlayers', 1, 5);
        integer(this.#discoveryMs, 'discoveryMs', 10, 30000);
        integer(this.#totalTimeoutMs, 'totalTimeoutMs', 10, 120000);
        integer(this.#leaseMs, 'leaseMs', 100, 60000);
        integer(this.#reservationMs, 'reservationMs', 100, 120000);
        integer(this.#maxAttempts, 'maxAttempts', 1, 8);
        if ([this.#onStatus, this.#signalerFactory, this.#dynamicRoomFactory].some((fn) => typeof fn !== 'function')) {
            throw new TypeError('public room capability');
        }
        if (this.#resume) {
            integer(this.#resume.lifetimeMs ?? 8 * 60 * 60 * 1000, 'resume lifetimeMs', 1000, 86400000);
            if (this.#resume.reset !== undefined && typeof this.#resume.reset !== 'boolean') {
                throw new TypeError('resume reset');
            }
            if (
                this.#resume.key !== undefined &&
                (typeof this.#resume.key !== 'string' || !this.#resume.key.length || this.#resume.key.length > 500)
            ) {
                throw new TypeError('resume key');
            }
        }
        if (this.#signal?.aborted) {
            throw PublicRoom.error('PUBLIC_ABORTED', 'public room aborted');
        }
        this.#started = nowMs();
        this.#startedWallAt = Date.now();
        this.#controller = new AbortController();
        this.#directory = new Map();
        this.#reservations = new Map();
        this.#publications = new Map();
        // Resume writes run from synchronous handlers; a failed one is reported as a status event.

        this.#ephemeral = await createRoomResumeIdentity(
            {
                adapter: MEMORY_ADAPTER(),
            },
            {
                namespace: this.#namespace,
                room: '0000',
                onWriteFailure: this.#writeFailed('identity'),
            },
        );
        // A private in-memory identity is shared only by this room attempt's signalers.

        this.#disposed = false;
        this.#everAdmitted = false;
        this.#resumeForgotten = false;

        this.#nextAdvertisement = 0;
        this.#sequence = 0;

        this.#generation = 0;

        this.#timerWaiters = new Map();
        this.#observers = new Set();

        if (this.#resume) {
            const POINTER_KEY = `${this.#resume.key ?? `bloom-gamekit:public-v2:${this.#namespace}:${this.#simulationVersion}`}:pointer`;
            if (POINTER_KEY.length > 512) {
                this.#ephemeral.identity.close();
                throw new TypeError('public resume key');
            }
            this.#pointerRecord = createResumeRecord({
                adapter: this.#resume.adapter,
                key: POINTER_KEY,
                version: 1,
                create: () => ({ pointer: null }),
                validate(data) {
                    const VALUE = data?.pointer;
                    if (
                        VALUE !== null &&
                        (!VALUE ||
                            typeof VALUE !== 'object' ||
                            VALUE.namespace !== OWNER.#namespace ||
                            VALUE.simulationVersion !== OWNER.#simulationVersion ||
                            !/^\d{4}$/.test(VALUE.room) ||
                            !PublicRoom.idValid(VALUE.sessionId) ||
                            !Number.isSafeInteger(VALUE.expiresAt))
                    ) {
                        throw new TypeError('public resume pointer');
                    }
                },
            });
            try {
                if (this.#resume.reset) {
                    let old = null;
                    try {
                        ({ pointer: old } = await this.#pointerRecord.open(false));
                    } catch (error) {
                        // An unreadable pointer names no room record to clear; the pointer itself is still reset.
                        if (!(error instanceof SAVE_ERROR && error.kind === 'unreadable')) {
                            throw error;
                        }
                    }
                    if (old) {
                        await resetRoomResume(this.#scopedResume(old.room), {
                            namespace: this.#namespace,
                            room: old.room,
                        });
                    }
                    await this.#pointerRecord.open(true);
                } else {
                    let unreadable = false;
                    try {
                        ({ pointer: this.#pointer } = await this.#pointerRecord.open(false));
                    } catch (error) {
                        unreadable = error instanceof SAVE_ERROR && error.kind === 'unreadable';
                        if (!unreadable) {
                            throw error;
                        }
                    }
                    if (
                        unreadable ||
                        (this.#pointer &&
                            (this.#pointer.expiresAt <= Date.now() || this.#pointer.expiresAt > Date.now() + 86400000))
                    ) {
                        throw PublicRoom.error(
                            'PUBLIC_RESUME_INVALID',
                            'invalid or expired public resume pointer; explicitly reset for a fresh room',
                        );
                    }
                    this.#storedUntil = this.#pointer?.expiresAt;
                }
            } catch (error) {
                this.#ephemeral.identity.close();
                this.#pointerRecord.release();
                throw error;
            }
        }

        this.#signal?.addEventListener('abort', this.#abort, {
            once: true,
        });
        this.#setupTimer = setTimeout(() => this.#close('public room total timeout'), this.#totalTimeoutMs);

        /** Returns the queued pointer write, or undefined when nothing is written. */

        try {
            await this.#openDirectory(this.#ephemeral.identity);
            if (this.#pointer) {
                this.#status('public-resuming', {
                    room: this.#pointer.room,
                });
                // DynamicRoom's stored roster and live-peer challenge decide resume. No
                // fresh world or identity is silently substituted when resume fails.
                await this.#connect(this.#pointer, true);
            } else {
                let lastError;
                const TRIED = new Set();
                for (let attempt = 0; attempt < this.#maxAttempts && !this.#room; attempt++) {
                    const AVAILABLE = await this.#discover(),
                        LEASE = AVAILABLE.find((value) => !TRIED.has(`${value.sessionId}:${value.epoch}`));
                    if (!LEASE && AVAILABLE.length) {
                        lastError ??= PublicRoom.error(
                            'PUBLIC_NO_ROOM',
                            'available public rooms did not accept this connection',
                        );
                        break;
                    }
                    if (!LEASE) {
                        this.#status('public-hosting');
                        await this.#connect(null);
                        break;
                    }
                    TRIED.add(`${LEASE.sessionId}:${LEASE.epoch}`);
                    this.#status('public-joining', {
                        room: LEASE.room,
                        sessionId: LEASE.sessionId,
                    });
                    try {
                        await this.#connect(LEASE);
                    } catch (cause) {
                        lastError = cause;
                        await this.#release();
                        await this.#openDirectory(this.#ephemeral.identity);
                        this.#status('public-attempt-failed', {
                            reason: cause.message,
                        });
                    }
                }
                if (!this.#room) {
                    throw lastError ?? this.#fail();
                }
            }
            await this.#savePointer();
            this.#removeRoom = this.#room.subscribe((event) => {
                if (event.type === 'peer-failed' || event.type === 'peer-disconnected') {
                    if (this.#reservations.delete(event.peerId)) {
                        this.#background(this.#advertise());
                    }
                }
                if (event.type === 'room-closed') {
                    this.#close(event.reason);
                }
            });
            await this.#bounded(this.#advertise(), this.#remaining(), this.#fail());
            clearTimeout(this.#setupTimer);
            this.#interval = setInterval(
                () => {
                    if (this.#disposed) {
                        return;
                    }
                    this.#prune();
                    if (Date.now() >= this.#nextAdvertisement) {
                        this.#nextAdvertisement = Date.now() + Math.max(30, Math.floor(this.#leaseMs / 3));
                        this.#background(this.#advertise());
                    }
                },
                Math.max(10, Math.min(1000, Math.floor(this.#leaseMs / 3))),
            );
            this.#interval.unref?.();
            const CAPABILITY = {};
            for (const KEY of Object.keys(this.#room)) {
                Object.defineProperty(CAPABILITY, KEY, {
                    enumerable: true,
                    configurable: true,
                    get: () => this.#room[KEY],
                });
            }
            Object.defineProperties(CAPABILITY, {
                close: {
                    enumerable: true,
                    configurable: true,
                    value: this.#close,
                },
                setRoster: {
                    enumerable: true,
                    configurable: true,
                    value(value) {
                        OWNER.#room.setRoster(value);
                        OWNER.#prune();
                        OWNER.#savePointer(true)?.catch(OWNER.#writeFailed('pointer'));
                        OWNER.#background(OWNER.#advertise());
                    },
                },
                forgetResume: {
                    enumerable: true,
                    configurable: true,
                    value() {
                        OWNER.#resumeForgotten = true;
                        OWNER.#room.forgetResume?.();
                        if (OWNER.#resume) {
                            OWNER.#writePointer(null).catch(OWNER.#writeFailed('pointer'));
                        }
                    },
                },
                publicMetrics: {
                    enumerable: true,
                    get: () => ({
                        directoryEntries: this.#directory.size,
                        pendingReservations: this.#reservations.size,
                        pendingPublications: this.#publications.size,
                    }),
                },
                subscribe: {
                    enumerable: true,
                    configurable: true,
                    value(fn) {
                        if (typeof fn !== 'function' || OWNER.#disposed) {
                            throw new TypeError('public room subscriber');
                        }
                        const REMOVE = OWNER.#room.subscribe(fn);
                        OWNER.#observers.add(fn);
                        return () => {
                            REMOVE();
                            OWNER.#observers.delete(fn);
                        };
                    },
                },
            });
            this.#status('public-room-ready', {
                room: this.#room.room,
                sessionId: this.#room.sessionId,
            });
            return CAPABILITY;
        } catch (cause) {
            this.#close(cause.message);
            throw cause;
        }
    }
    #writeFailed(record) {
        return (error) =>
            this.#status('resume-save-failed', {
                record,
                reason: error.message,
                error,
            });
    }
    #shared(identity) {
        return {
            id: identity.id,
            sign: (...args) => identity.sign(...args),
            close() {},
        };
    }
    #status(type, detail = {}) {
        const EVENT = {
            type,
            ...detail,
        };
        try {
            (0, this.#onStatus)(EVENT);
        } catch {
            // Status observers must not interrupt the public room state machine.
        }
        for (const FN of [...this.#observers]) {
            try {
                FN(EVENT);
            } catch {
                // One observer must not prevent the remaining observers from being notified.
            }
        }
    }
    #remaining() {
        return Math.max(0, Math.floor(this.#totalTimeoutMs - (nowMs() - this.#started)));
    }
    #scopedResume(code) {
        return this.#resume
            ? {
                  ...this.#resume,
                  ...(this.#resume.key
                      ? {
                            key: `${this.#resume.key}:${code}`,
                        }
                      : {}),
              }
            : undefined;
    }
    #fail(message) {
        return PublicRoom.error('PUBLIC_TIMEOUT', message ?? 'public room total timeout');
    }
    #wait(ms) {
        if (this.#disposed) {
            return Promise.reject(PublicRoom.error('PUBLIC_CLOSED', 'public room closed'));
        }
        return new Promise((resolve, reject) => {
            const TIMER = setTimeout(
                () => {
                    this.#timerWaiters.delete(TIMER);
                    resolve();
                },
                Math.max(1, ms),
            );
            this.#timerWaiters.set(TIMER, reject);
        });
    }
    #bounded(promise, ms, reason) {
        let timer;
        const DEADLINE = new Promise((_resolve, reject) => {
            timer = setTimeout(() => reject(reason), Math.max(1, ms));
            this.#timerWaiters.set(timer, reject);
        });
        return Promise.race([promise, DEADLINE]).finally(() => {
            clearTimeout(timer);
            this.#timerWaiters.delete(timer);
        });
    }
    #close = (reason = 'public room closed') => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        clearTimeout(this.#setupTimer);
        clearInterval(this.#interval);
        this.#removeRoom?.();
        this.#removeDirectory?.();
        this.#controller.abort();
        this.#signal?.removeEventListener('abort', this.#abort);
        const PENDING = this.#reservationWaiter;
        this.#reservationWaiter = null;
        PENDING?.reject(PublicRoom.error('PUBLIC_CLOSED', reason));
        for (const [TIMER, REJECT] of this.#timerWaiters) {
            clearTimeout(TIMER);
            REJECT(PublicRoom.error('PUBLIC_CLOSED', reason));
        }
        this.#timerWaiters.clear();
        this.#directorySignaler?.close();
        this.#room?.close();
        this.#ephemeral.forget();
        this.#ephemeral.identity.close();
        this.#pointerRecord?.release();
        this.#directory.clear();
        this.#reservations.clear();
        this.#publications.clear();
        this.#status('public-room-closed', {
            reason,
        });
        this.#observers.clear();
    };
    #abort = () => {
        this.#close('public room aborted');
    };
    #publish(to, op, extra = {}, key = `${to}:${op}`) {
        if (this.#disposed || !this.#directorySignaler) {
            return Promise.reject(PublicRoom.error('PUBLIC_CLOSED', 'public directory closed'));
        }
        if (this.#publications.has(key)) {
            return this.#publications.get(key);
        }
        if (this.#publications.size >= PUBLICATION_LIMIT) {
            return Promise.reject(PublicRoom.error('PUBLIC_CAPACITY', 'public directory publication capacity'));
        }
        const CHANNEL = this.#directorySignaler,
            PROMISE = Promise.resolve()
                .then(() =>
                    CHANNEL.send(to, {
                        type: 'group',
                        mode: 'public-directory',
                        version: 1,
                        protocol: PROTOCOL_VERSION,
                        simulationVersion: this.#simulationVersion,
                        maxPlayers: this.#maxPlayers,
                        op,
                        ...extra,
                    }),
                )
                .finally(() => {
                    if (this.#publications.get(key) === PROMISE) {
                        this.#publications.delete(key);
                    }
                });
        this.#publications.set(key, PROMISE);
        return PROMISE;
    }
    #prune() {
        const NOW = Date.now();
        for (const [ID, LEASE] of this.#directory) {
            if ((LEASE.refreshUntil ?? LEASE.expiresAt) <= NOW) {
                this.#directory.delete(ID);
            }
        }
        for (const [ID, SEAT] of this.#reservations) {
            if (
                !this.#room ||
                this.#room.players.includes(ID) ||
                SEAT.expiresAt <= NOW ||
                this.#room.coordinatorId !== this.#room.localPlayerId
            ) {
                this.#reservations.delete(ID);
                if (this.#room && !this.#room.players.includes(ID)) {
                    this.#room.disconnect(ID);
                }
            }
        }
    }
    #advertise(to = '*') {
        if (
            !this.#room ||
            this.#room.closed ||
            this.#room.joining ||
            this.#room.coordinatorId !== this.#room.localPlayerId
        ) {
            return Promise.resolve();
        }
        this.#prune();
        const ISSUED_AT = Date.now();
        return this.#publish(to, 'lease', {
            room: this.#room.room,
            sessionId: this.#room.sessionId,
            coordinatorId: this.#room.coordinatorId,
            players: [...this.#room.players],
            epoch: this.#room.epoch,
            sequence: ++this.#sequence,
            issuedAt: ISSUED_AT,
            expiresAt: ISSUED_AT + this.#leaseMs,
            committed: this.#room.players.length,
            pending: this.#reservations.size,
        });
    }
    #background(promise) {
        return promise.catch((cause) => {
            if (!this.#disposed) {
                this.#status('public-directory-error', {
                    reason: cause.message,
                });
            }
        });
    }
    #receive({ from, to, message: m } = {}) {
        if (
            this.#disposed ||
            !PublicRoom.idValid(from) ||
            from === this.#directoryId ||
            !['*', this.#directoryId].includes(to) ||
            !m ||
            m.type !== 'group' ||
            m.mode !== 'public-directory' ||
            m.version !== 1 ||
            m.protocol !== PROTOCOL_VERSION ||
            m.simulationVersion !== this.#simulationVersion ||
            m.maxPlayers !== this.#maxPlayers
        ) {
            return;
        }
        const NOW = Date.now();
        if (m.op === 'lease') {
            if (
                !/^\d{4}$/.test(m.room) ||
                !PublicRoom.idValid(m.sessionId) ||
                m.coordinatorId !== from ||
                !Number.isSafeInteger(m.epoch) ||
                m.epoch < 0 ||
                m.epoch > 65534 ||
                !Number.isSafeInteger(m.sequence) ||
                m.sequence < 1 ||
                !Number.isSafeInteger(m.issuedAt) ||
                m.issuedAt > NOW + 1000 ||
                !Number.isSafeInteger(m.expiresAt) ||
                m.expiresAt <= NOW ||
                m.expiresAt <= m.issuedAt ||
                m.expiresAt - m.issuedAt > 60000 ||
                !Array.isArray(m.players) ||
                m.players.length < 1 ||
                m.players.length > this.#maxPlayers ||
                m.players.some((id) => !PublicRoom.idValid(id)) ||
                new Set(m.players).size !== m.players.length ||
                !m.players.includes(from) ||
                m.committed !== m.players.length ||
                !Number.isSafeInteger(m.pending) ||
                m.pending < 0 ||
                m.pending + m.committed > this.#maxPlayers
            ) {
                return;
            }
            this.#prune();
            const PRIOR = this.#directory.get(m.sessionId);
            if (
                PRIOR &&
                (m.room !== PRIOR.room ||
                    m.epoch < PRIOR.epoch ||
                    (m.epoch === PRIOR.epoch &&
                        (PRIOR.refreshAfter ||
                            m.coordinatorId !== PRIOR.coordinatorId ||
                            m.sequence <= PRIOR.sequence)))
            ) {
                return;
            }
            if (PRIOR && m.epoch > PRIOR.epoch && !PRIOR.players.includes(from)) {
                // A receiver may miss the membership lease that introduced a successor.
                // Quarantine the old coordinator rather than adopting an unknown signer
                // or treating this known room as healthy-empty. The gap expires in a
                // bounded 60s; after the original lease expires, only a newly issued lease
                // can establish the same first-seen advisory trust used by a new client.
                PRIOR.refreshAfter ??= PRIOR.expiresAt;
                PRIOR.refreshUntil ??= PRIOR.refreshAfter + 60000;
                if (NOW < PRIOR.refreshAfter || m.issuedAt < PRIOR.refreshAfter) {
                    return;
                }
            }
            if (!this.#directory.has(m.sessionId) && this.#directory.size >= DIRECTORY_LIMIT) {
                return;
            }
            this.#directory.set(m.sessionId, {
                room: m.room,
                sessionId: m.sessionId,
                coordinatorId: from,
                players: [...m.players],
                epoch: m.epoch,
                sequence: m.sequence,
                issuedAt: m.issuedAt,
                expiresAt: m.expiresAt,
                committed: m.committed,
                pending: m.pending,
            });
            return;
        }
        if (m.op === 'discover') {
            this.#background(this.#advertise());
            return;
        }
        if (m.op === 'grant' || m.op === 'deny') {
            const PENDING = this.#reservationWaiter;
            if (
                !PENDING ||
                to !== this.#directoryId ||
                from !== PENDING.lease.coordinatorId ||
                m.sessionId !== PENDING.lease.sessionId ||
                m.requestId !== PENDING.requestId ||
                m.epoch !== PENDING.lease.epoch
            ) {
                return;
            }
            if (m.op === 'deny') {
                this.#reservationWaiter = null;
                PENDING.reject(
                    m.reason === 'stale-epoch'
                        ? PublicRoom.error('PUBLIC_STALE_LEASE', 'public room lease advanced; retry discovery')
                        : PublicRoom.error('PUBLIC_RESERVED', 'public room has no available reservation'),
                );
            } else if (Number.isSafeInteger(m.expiresAt) && m.expiresAt > NOW && m.expiresAt <= NOW + 120000) {
                this.#reservationWaiter = null;
                PENDING.resolve({
                    expiresAt: m.expiresAt,
                });
            }
            return;
        }
        if (
            !this.#room ||
            this.#room.closed ||
            this.#room.coordinatorId !== this.#room.localPlayerId ||
            m.sessionId !== this.#room.sessionId ||
            to !== this.#directoryId ||
            !PublicRoom.idValid(m.requestId)
        ) {
            return;
        }
        this.#prune();
        if (m.op === 'release') {
            const SEAT = this.#reservations.get(from);
            if (SEAT?.requestId === m.requestId) {
                this.#reservations.delete(from);
                if (!this.#room.players.includes(from)) {
                    this.#room.disconnect(from);
                }
                this.#background(this.#advertise());
            }
            return;
        }
        if (
            m.op !== 'reserve' ||
            !Number.isSafeInteger(m.expiresAt) ||
            m.expiresAt <= NOW ||
            m.expiresAt > NOW + 120000
        ) {
            return;
        }
        if (m.epoch !== this.#room.epoch) {
            if (Number.isSafeInteger(m.epoch) && m.epoch >= 0 && m.epoch < this.#room.epoch) {
                // Admission can advance while a discovered requester opens its signer.
                // Reply in the request epoch, and advertise the current scope for retry.
                this.#background(this.#advertise(from));
                this.#background(
                    this.#publish(from, 'deny', {
                        sessionId: this.#room.sessionId,
                        epoch: m.epoch,
                        requestId: m.requestId,
                        reason: 'stale-epoch',
                    }),
                );
            }
            return;
        }
        let seat = this.#reservations.get(from);
        if (this.#room.players.includes(from)) {
            this.#background(
                this.#publish(from, 'grant', {
                    sessionId: this.#room.sessionId,
                    epoch: this.#room.epoch,
                    requestId: m.requestId,
                    expiresAt: NOW + this.#reservationMs,
                }),
            );
            return;
        }
        if (!seat && this.#room.players.length + this.#reservations.size < this.#maxPlayers) {
            seat = {
                requestId: m.requestId,
                expiresAt: Math.min(NOW + this.#reservationMs, m.expiresAt),
                epoch: this.#room.epoch,
            };
            this.#reservations.set(from, seat);
        }
        if (seat) {
            seat.requestId = m.requestId;
            // One identity owns one seat. Duplicate requests never extend its lifetime.
            this.#background(
                this.#publish(from, 'grant', {
                    sessionId: this.#room.sessionId,
                    epoch: this.#room.epoch,
                    requestId: m.requestId,
                    expiresAt: seat.expiresAt,
                }),
            );
        } else {
            this.#background(
                this.#publish(from, 'deny', {
                    sessionId: this.#room.sessionId,
                    epoch: this.#room.epoch,
                    requestId: m.requestId,
                }),
            );
        }
        this.#background(this.#advertise());
    }
    async #openDirectory(identity) {
        if (this.#directorySignaler && this.#directoryId === identity.id) {
            return;
        }
        this.#removeDirectory?.();
        this.#directorySignaler?.close();
        this.#publications.clear();
        const CURRENT = ++this.#generation;
        const SETUP = Promise.resolve()
            .then(() =>
                (0, this.#signalerFactory)({
                    room: '0000',
                    namespace: this.#namespace + ':public-v1',
                    relays: this.#relays,
                    timeoutMs: Math.max(1, Math.min(10000, this.#remaining())),
                    signal: this.#controller.signal,
                    onStatus: this.#onStatus,
                    maxVerificationsPerSecond: 32,
                    verificationBurst: 20,
                    identity: this.#shared(identity),
                }),
            )
            .then((value) => {
                if (this.#disposed || CURRENT !== this.#generation) {
                    value?.close?.();
                    throw PublicRoom.error('PUBLIC_CLOSED', 'public directory closed');
                }
                return value;
            });
        try {
            this.#directorySignaler = await this.#bounded(SETUP, this.#remaining(), this.#fail());
        } catch (cause) {
            throw PublicRoom.error('PUBLIC_RELAY_UNAVAILABLE', 'public directory relay unavailable: ' + cause.message);
        }
        if (
            this.#directorySignaler?.id !== identity.id ||
            ['send', 'subscribe', 'close'].some((k) => typeof this.#directorySignaler?.[k] !== 'function')
        ) {
            throw new TypeError('public signaler capability');
        }
        this.#directoryId = identity.id;
        this.#removeDirectory = this.#directorySignaler.subscribe((envelope) => {
            try {
                this.#receive(envelope);
            } catch (cause) {
                this.#status('public-directory-error', {
                    reason: cause.message,
                });
            }
        });
    }
    async #discover() {
        this.#status('public-discovering');
        try {
            await this.#bounded(this.#publish('*', 'discover'), this.#remaining(), this.#fail());
        } catch (cause) {
            throw PublicRoom.error('PUBLIC_RELAY_UNAVAILABLE', 'public directory relay unavailable: ' + cause.message);
        }
        await this.#wait(Math.min(this.#discoveryMs, this.#remaining()));
        // A positive relay OK after the observation window distinguishes an empty
        // healthy directory from a subscription that silently lost all relays.
        try {
            await this.#bounded(this.#publish('*', 'discover'), this.#remaining(), this.#fail());
        } catch (cause) {
            throw PublicRoom.error('PUBLIC_RELAY_UNAVAILABLE', 'public directory relay unavailable: ' + cause.message);
        }
        this.#prune();
        const AVAILABLE = [...this.#directory.values()]
            .filter((lease) => !lease.refreshAfter && lease.committed + lease.pending < this.#maxPlayers)
            .sort((a, b) => b.committed - a.committed || a.sessionId.localeCompare(b.sessionId));
        if (!AVAILABLE.length && [...this.#directory.values()].some((lease) => lease.refreshAfter)) {
            throw PublicRoom.error(
                'PUBLIC_HANDOVER_PENDING',
                'public room coordinator changed; waiting for a fresh lease after prior expiry',
            );
        }
        return AVAILABLE;
    }
    async #reserve(lease) {
        const REQUEST_ID = PublicRoom.randomId(),
            EXPIRES_AT = Date.now() + Math.min(this.#remaining(), this.#reservationMs);
        let resolve;
        let reject;
        const RESPONSE = new Promise((yes, no) => {
            resolve = yes;
            reject = no;
        });
        this.#reservationWaiter = {
            lease,
            requestId: REQUEST_ID,
            resolve,
            reject,
        };
        RESPONSE.catch(() => {});
        this.#selected = {
            ...lease,
            requestId: REQUEST_ID,
        };
        const ATTEMPT_MS = Math.min(this.#remaining(), Math.max(250, this.#discoveryMs * 2));
        try {
            await this.#bounded(
                this.#publish(lease.coordinatorId, 'reserve', {
                    sessionId: lease.sessionId,
                    epoch: lease.epoch,
                    requestId: REQUEST_ID,
                    expiresAt: EXPIRES_AT,
                }),
                ATTEMPT_MS,
                PublicRoom.error('PUBLIC_RESERVATION_TIMEOUT', 'public reservation timeout'),
            );
            await this.#bounded(
                RESPONSE,
                ATTEMPT_MS,
                PublicRoom.error('PUBLIC_RESERVATION_TIMEOUT', 'public reservation timeout'),
            );
        } finally {
            if (this.#reservationWaiter?.requestId === REQUEST_ID) {
                this.#reservationWaiter = null;
            }
        }
    }
    async #release() {
        if (!this.#selected?.requestId || this.#disposed) {
            return;
        }
        const PRIOR = this.#selected;
        this.#selected = null;
        try {
            await this.#bounded(
                this.#publish(PRIOR.coordinatorId, 'release', {
                    sessionId: PRIOR.sessionId,
                    epoch: PRIOR.epoch,
                    requestId: PRIOR.requestId,
                }),
                Math.min(this.#remaining(), 1000),
                this.#fail(),
            );
        } catch {
            // Releasing a reservation is best-effort within its bounded timeout.
        }
    }
    #savePointer(committed = false) {
        if (!this.#resume || !this.#room || this.#resumeForgotten) {
            return undefined;
        }
        if (this.#room.players.includes(this.#room.localPlayerId)) {
            this.#everAdmitted = true;
        }
        if (committed && this.#everAdmitted && !this.#room.players.includes(this.#room.localPlayerId)) {
            this.#resumeForgotten = true;
            return this.#writePointer(null);
        }
        if (this.#room.joining) {
            return undefined;
        }
        this.#storedUntil ??= this.#startedWallAt + (this.#resume.lifetimeMs ?? 8 * 60 * 60 * 1000);
        return this.#writePointer({
            namespace: this.#namespace,
            simulationVersion: this.#simulationVersion,
            room: this.#room.room,
            sessionId: this.#room.sessionId,
            expiresAt: this.#storedUntil,
        });
    }
    #writePointer(value) {
        return this.#pointerRecord.write((draft) => {
            draft.pointer = value;
        });
    }
    async #connect(lease, restoring = false) {
        const CODE = lease?.room ?? PublicRoom.randomRoom();
        let cancelled = false;
        const ATTEMPT_CONTROLLER = new AbortController(),
            ABORT_ATTEMPT = () => ATTEMPT_CONTROLLER.abort();
        this.#controller.signal.addEventListener('abort', ABORT_ATTEMPT, {
            once: true,
        });
        if (this.#controller.signal.aborted) {
            ABORT_ATTEMPT();
        }
        const ATTEMPT_TIMEOUT = Math.max(
            1,
            Math.min(
                this.#remaining(),
                restoring
                    ? this.#totalTimeoutMs
                    : Math.max(this.#discoveryMs * 2, this.#dynamicOptions.peerTimeoutMs ?? 20000),
            ),
        );
        const PENDING = Promise.resolve()
            .then(() =>
                (0, this.#dynamicRoomFactory)({
                    ...this.#dynamicOptions,
                    role: lease ? 'join' : 'host',
                    room: CODE,
                    namespace: this.#namespace,
                    maxPlayers: this.#maxPlayers,
                    timeoutMs: ATTEMPT_TIMEOUT,
                    relays: this.#relays,
                    rtcConfig: this.#rtcConfig,
                    resume: this.#scopedResume(CODE),
                    signal: ATTEMPT_CONTROLLER.signal,
                    onStatus: this.#onStatus,
                    expectedSessionId: lease?.sessionId,
                    authorizeJoin: (id) => {
                        this.#prune();
                        return (
                            !!this.#room &&
                            this.#room.coordinatorId === this.#room.localPlayerId &&
                            this.#reservations.has(id)
                        );
                    },
                    signalerFactory: async (options) => {
                        const IDENTITY = options.identity ?? this.#ephemeral.identity;
                        await this.#openDirectory(IDENTITY);
                        if (ATTEMPT_CONTROLLER.signal.aborted) {
                            throw PublicRoom.error('PUBLIC_CLOSED', 'public attempt aborted');
                        }
                        if (lease && !restoring) {
                            await this.#reserve(lease);
                        }
                        const VALUE = await (0, this.#signalerFactory)({
                            ...options,
                            identity: this.#shared(IDENTITY),
                        });
                        if (this.#disposed) {
                            VALUE?.close?.();
                        }
                        return VALUE;
                    },
                }),
            )
            .then((result) => {
                if (this.#disposed || cancelled) {
                    result?.close?.();
                }
                return result;
            });
        let result;
        try {
            result = await this.#bounded(
                PENDING,
                ATTEMPT_TIMEOUT,
                this.#fail('public room connection attempt timeout'),
            );
        } catch (cause) {
            cancelled = true;
            ATTEMPT_CONTROLLER.abort();
            this.#controller.signal.removeEventListener('abort', ABORT_ATTEMPT);
            throw cause;
        }
        if (this.#disposed) {
            result?.close?.();
            throw this.#fail();
        }
        this.#room = result;
        if ((lease && this.#room.sessionId !== lease.sessionId) || this.#room.localPlayerId !== this.#directoryId) {
            this.#room.close();
            this.#room = null;
            throw PublicRoom.error('PUBLIC_SCOPE', 'public room identity/session mismatch');
        }
        return this.#room;
    }
}
