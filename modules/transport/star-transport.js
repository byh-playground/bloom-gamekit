import { CHUNK_SIZE, TYPE } from '../_rollback-shared/protocol.js';
import { bytes, hashBytes, nowMs, integer } from '../deterministic/utilities.js';
const STAR_HEADER = 24,
    STAR_PAYLOAD = CHUNK_SIZE - STAR_HEADER,
    STAR_MAGIC = 0x31535452;
/** Logical peer transports over one physical host link per guest. Owns framing, not game state. */
export function createStarTransports(...args) {
    return new StarTransports().open(...args);
}
class StarTransports {
    #players;
    #hostPlayerId;
    #physicalTransports;
    #onError;
    #maxQueuedBytes;
    #local;
    #isHost;
    #tag;
    #listeners;
    #statusListeners;
    #queues;
    #assemblies;
    #completed;
    #unsubs;
    #stats;
    #closed;
    #pumping;
    #timer;
    #transports;
    open({
        players,
        localPlayerId,
        hostPlayerId,
        sessionId,
        externalHost = false,
        physicalTransports,
        onError = () => {},
        maxQueuedBytes = 5 * 1024 * 1024,
    } = {}) {
        const OWNER = this;
        this.#players = players;
        this.#hostPlayerId = hostPlayerId;
        this.#physicalTransports = physicalTransports;
        this.#onError = onError;
        this.#maxQueuedBytes = maxQueuedBytes;

        if (
            !Array.isArray(this.#players) ||
            this.#players.length < 2 ||
            this.#players.length > 8 ||
            new Set(this.#players).size !== this.#players.length ||
            typeof externalHost !== 'boolean' ||
            (!this.#players.includes(localPlayerId) && !(externalHost && localPlayerId === this.#hostPlayerId)) ||
            typeof sessionId !== 'string' ||
            !(this.#physicalTransports instanceof Map) ||
            typeof this.#onError !== 'function'
        ) {
            throw new TypeError('star transport configuration');
        }
        if (externalHost) {
            if (
                this.#players.includes(this.#hostPlayerId) ||
                typeof this.#hostPlayerId !== 'string' ||
                !this.#hostPlayerId
            ) {
                throw new TypeError('external host must not be a player');
            }
        } else if (!this.#players.includes(this.#hostPlayerId)) {
            throw new TypeError('star host must be a player');
        }
        integer(this.#maxQueuedBytes, 'star queue budget', CHUNK_SIZE * 2, 64 * 1024 * 1024);
        this.#local = this.#players.indexOf(localPlayerId);
        const HOST = this.#players.indexOf(this.#hostPlayerId);
        this.#isHost = this.#local === HOST;
        const REQUIRED = this.#isHost ? this.#players.filter((id) => id !== localPlayerId) : [this.#hostPlayerId];
        if (
            REQUIRED.some(
                (id) => !this.#physicalTransports.get(id)?.subscribe || !this.#physicalTransports.get(id)?.send,
            )
        ) {
            throw new TypeError('missing star physical transport');
        }
        this.#tag = hashBytes(new TextEncoder().encode(sessionId));
        this.#listeners = new Map();
        this.#statusListeners = new Map();
        this.#queues = new Map(REQUIRED.map((id) => [id, []]));
        this.#assemblies = new Map();
        this.#completed = new Map();
        this.#unsubs = [];
        this.#stats = {
            sentFrames: 0,
            forwardedFrames: 0,
            rejectedFrames: 0,
            queuedBytes: 0,
            queuedFrames: 0,
            assemblyBytes: 0,
        };
        this.#closed = false;
        let sequence = 0;
        this.#pumping = false;

        this.#timer = setInterval(this.#pump, 16);
        this.#timer.unref?.();
        this.#transports = new Map();
        for (const REMOTE of externalHost && this.#isHost ? [] : this.#players.filter((id) => id !== localPlayerId)) {
            this.#listeners.set(REMOTE, new Set());
            this.#statusListeners.set(REMOTE, new Set());
            const PHYSICAL = this.#isHost ? REMOTE : this.#hostPlayerId;
            this.#transports.set(REMOTE, {
                get state() {
                    return OWNER.#closed ? 'closed' : (OWNER.#physicalTransports.get(PHYSICAL).state ?? 'open');
                },
                send(data) {
                    if (OWNER.#closed) {
                        return false;
                    }
                    const PAYLOAD = bytes(data);
                    if (!PAYLOAD.length || PAYLOAD.length > CHUNK_SIZE) {
                        throw new RangeError('star packet size');
                    }
                    sequence = (sequence + 1) >>> 0 || 1;
                    const ID = sequence,
                        FRAMES = [];
                    const LANE = PAYLOAD.length > 5 && [TYPE.INPUT, TYPE.CLOCK].includes(PAYLOAD[5]) ? PAYLOAD[5] : 1;
                    for (let offset = 0; offset < PAYLOAD.length; offset += STAR_PAYLOAD) {
                        const LENGTH = Math.min(STAR_PAYLOAD, PAYLOAD.length - offset),
                            B = new Uint8Array(STAR_HEADER + LENGTH),
                            V = new DataView(B.buffer);
                        V.setUint32(0, STAR_MAGIC, true);
                        B[4] = 1;
                        B[5] = LANE;
                        B[6] = OWNER.#local;
                        B[7] = OWNER.#players.indexOf(REMOTE);
                        V.setUint32(8, OWNER.#tag, true);
                        V.setUint32(12, ID, true);
                        V.setUint16(16, PAYLOAD.length, true);
                        V.setUint16(18, offset, true);
                        V.setUint16(20, LENGTH, true);
                        B.set(PAYLOAD.subarray(offset, offset + LENGTH), STAR_HEADER);
                        FRAMES.push(B);
                    }
                    return OWNER.#enqueue(PHYSICAL, FRAMES, false);
                },
                subscribe(fn) {
                    if (OWNER.#closed || typeof fn !== 'function') {
                        throw new TypeError('star subscriber');
                    }
                    const SET = OWNER.#listeners.get(REMOTE);
                    SET.add(fn);
                    return () => SET.delete(fn);
                },
                subscribeStatus(fn) {
                    if (OWNER.#closed || typeof fn !== 'function') {
                        throw new TypeError('star status subscriber');
                    }
                    const SET = OWNER.#statusListeners.get(REMOTE);
                    SET.add(fn);
                    return () => SET.delete(fn);
                },
                close() {
                    OWNER.#listeners.get(REMOTE)?.clear();
                    OWNER.#statusListeners.get(REMOTE)?.clear();
                },
            });
        }
        try {
            for (const ID of REQUIRED) {
                const RAW = this.#physicalTransports.get(ID);
                this.#unsubs.push(RAW.subscribe((data) => this.#receive(ID, data)));
                if (RAW.subscribeStatus) {
                    this.#unsubs.push(
                        RAW.subscribeStatus((state) => {
                            for (const [REMOTE, SET] of this.#statusListeners) {
                                if (!this.#isHost || REMOTE === ID) {
                                    for (const FN of SET) {
                                        try {
                                            FN(state);
                                        } catch {
                                            // One status listener must not block the remaining listeners.
                                        }
                                    }
                                }
                            }
                        }),
                    );
                }
            }
        } catch (error) {
            this.#close();
            throw error;
        }
        return {
            transports: this.#transports,
            close: this.#close,
            get metrics() {
                return {
                    ...OWNER.#stats,
                };
            },
        };
    }
    #reject() {
        this.#stats.rejectedFrames++;
    }
    #close = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        clearInterval(this.#timer);
        for (const REMOVE of this.#unsubs.splice(0)) {
            REMOVE();
        }
        this.#queues.forEach((q) => (q.length = 0));
        this.#assemblies.clear();
        this.#completed.clear();
        this.#stats.queuedBytes = 0;
        this.#stats.queuedFrames = 0;
        this.#stats.assemblyBytes = 0;
        for (const SET of this.#statusListeners.values()) {
            for (const FN of SET) {
                try {
                    FN('closed');
                } catch {
                    // One status listener must not block transport teardown.
                }
            }
        }
        this.#listeners.clear();
        this.#statusListeners.clear();
    };
    #fail(message) {
        if (this.#closed) {
            return;
        }
        this.#close();
        try {
            (0, this.#onError)(new Error(message));
        } catch {
            // An error observer must not replace the original transport failure.
        }
    }
    #pump = () => {
        if (this.#closed || this.#pumping) {
            return;
        }
        this.#pumping = true;
        try {
            const NOW = nowMs();
            for (const [ID, Q] of this.#queues) {
                let work = 0;
                while (Q.length && work++ < 128 && !this.#closed) {
                    if (NOW - Q[0].at > 10000) {
                        this.#fail('star forwarding backpressure timeout');
                        break;
                    }
                    if (this.#physicalTransports.get(ID).send(Q[0].bytes) === false) {
                        break;
                    }
                    this.#stats.queuedBytes -= Q.shift().bytes.length;
                    this.#stats.queuedFrames--;
                    this.#stats.sentFrames++;
                }
            }
            for (const [KEY, A] of this.#assemblies) {
                if (NOW - A.at > 2000) {
                    this.#assemblies.delete(KEY);
                    this.#stats.assemblyBytes -= A.total;
                }
            }
        } catch (error) {
            this.#fail('star forwarding failed: ' + error.message);
        } finally {
            this.#pumping = false;
        }
    };
    #enqueue(id, frames, forwarded) {
        const SIZE = frames.reduce((n, b) => n + b.length, 0),
            Q = this.#queues.get(id);
        if (
            this.#closed ||
            !Q ||
            (this.#physicalTransports.get(id).state && this.#physicalTransports.get(id).state !== 'open')
        ) {
            return false;
        }
        if (this.#stats.queuedBytes + SIZE > this.#maxQueuedBytes || this.#stats.queuedFrames + frames.length > 4096) {
            if (forwarded) {
                this.#fail('star forwarding queue capacity');
            }
            return false;
        }
        const AT = nowMs();
        for (const B of frames) {
            Q.push({
                bytes: B.slice(),
                at: AT,
            });
        }
        this.#stats.queuedBytes += SIZE;
        this.#stats.queuedFrames += frames.length;
        if (forwarded) {
            this.#stats.forwardedFrames += frames.length;
        }
        this.#pump();
        return !this.#closed;
    }
    #deliver(from, id, payload, lane) {
        const ACTUAL_LANE = payload.length > 5 && [TYPE.INPUT, TYPE.CLOCK].includes(payload[5]) ? payload[5] : 1;
        if (ACTUAL_LANE !== lane) {
            this.#reject();
            return;
        }
        let seen = this.#completed.get(from);
        if (!seen) {
            this.#completed.set(from, (seen = new Set()));
        }
        if (seen.has(id)) {
            return;
        }
        seen.add(id);
        if (seen.size > 256) {
            seen.delete(seen.values().next().value);
        }
        const TARGET = this.#listeners.get(this.#players[from]);
        if (TARGET?.size) {
            for (const FN of TARGET) {
                FN(payload.slice());
            }
        }
        // Core HELLO/input retransmission owns delivery before a consumer subscribes.
    }
    #receive(physicalId, data) {
        if (this.#closed) {
            return;
        }
        let b;
        try {
            b = bytes(data);
        } catch {
            this.#reject();
            return;
        }
        if (b.length < STAR_HEADER || b.length > CHUNK_SIZE) {
            this.#reject();
            return;
        }
        const V = new DataView(b.buffer, b.byteOffset, b.byteLength),
            FROM = b[6],
            TO = b[7],
            LANE = b[5];
        const ID = V.getUint32(12, true),
            TOTAL = V.getUint16(16, true),
            OFFSET = V.getUint16(18, true),
            LENGTH = V.getUint16(20, true);
        if (
            V.getUint32(0, true) !== STAR_MAGIC ||
            b[4] !== 1 ||
            V.getUint32(8, true) !== this.#tag ||
            V.getUint16(22, true) !== 0 ||
            ![1, TYPE.INPUT, TYPE.CLOCK].includes(LANE) ||
            FROM >= this.#players.length ||
            TO >= this.#players.length ||
            FROM === TO ||
            FROM === this.#local ||
            !ID ||
            !TOTAL ||
            TOTAL > CHUNK_SIZE ||
            ![0, STAR_PAYLOAD].includes(OFFSET) ||
            OFFSET >= TOTAL ||
            LENGTH !== Math.min(STAR_PAYLOAD, TOTAL - OFFSET) ||
            b.length !== STAR_HEADER + LENGTH ||
            (this.#isHost
                ? this.#players[FROM] !== physicalId
                : physicalId !== this.#hostPlayerId || TO !== this.#local)
        ) {
            this.#reject();
            return;
        }
        if (TO !== this.#local) {
            if (!this.#isHost || !this.#enqueue(this.#players[TO], [b], true)) {
                if (!this.#closed) {
                    this.#fail('star destination is not available');
                }
            }
            return;
        }
        if (this.#completed.get(FROM)?.has(ID)) {
            return;
        }
        if (TOTAL <= STAR_PAYLOAD) {
            this.#deliver(FROM, ID, b.slice(STAR_HEADER), LANE);
            return;
        }
        const KEY = FROM + ':' + ID;
        let a = this.#assemblies.get(KEY);
        if (!a) {
            if (this.#assemblies.size >= 32 || this.#stats.assemblyBytes + TOTAL > 512 * 1024) {
                this.#reject();
                return;
            }
            a = {
                total: TOTAL,
                lane: LANE,
                bytes: new Uint8Array(TOTAL),
                seen: new Set(),
                at: nowMs(),
            };
            this.#assemblies.set(KEY, a);
            this.#stats.assemblyBytes += TOTAL;
        }
        if (a.total !== TOTAL || a.lane !== LANE) {
            this.#reject();
            return;
        }
        if (a.seen.has(OFFSET)) {
            for (let i = 0; i < LENGTH; i++) {
                if (a.bytes[OFFSET + i] !== b[STAR_HEADER + i]) {
                    this.#reject();
                    return;
                }
            }
            return;
        }
        a.bytes.set(b.subarray(STAR_HEADER), OFFSET);
        a.seen.add(OFFSET);
        if (a.seen.size === 2) {
            this.#assemblies.delete(KEY);
            this.#stats.assemblyBytes -= TOTAL;
            this.#deliver(FROM, ID, a.bytes, LANE);
        }
    }
}
