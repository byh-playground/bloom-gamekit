class Party {
    static validParty(value, limit) {
        return (
            typeof value?.key === 'string' &&
            PARTY_KEY.test(value.key) &&
            Number.isInteger(value.size) &&
            value.size >= 2 &&
            value.size <= limit &&
            Number.isInteger(value.slot) &&
            value.slot >= 0 &&
            value.slot < value.size
        );
    }

    static identifier(value) {
        return typeof value === 'string' && value.length <= 512 && !!value.trim();
    }

    static read(data) {
        if (typeof data !== 'string' || data.length > FRAME_LIMIT) {
            throw new Error('Invalid party frame');
        }
        return JSON.parse(data);
    }

    static checkOptions(protocol, version, timeoutMs) {
        if (
            !Party.identifier(protocol) ||
            (version !== undefined && !Party.identifier(version)) ||
            !Number.isFinite(timeoutMs) ||
            timeoutMs <= 0
        ) {
            throw new TypeError('Invalid party protocol or timeout');
        }
    }

    static failure() {
        return new Error('Party admission cancelled');
    }
}

const FRAME_LIMIT = 4096;
const HELLO_TIMEOUT_MS = 5000;
const TRIP_TIMEOUT_MS = 40000;
const MAX_MEMBERS = 20;
const PARTY_KEY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

/** Each connection receives only its own ticket. A disconnect before commit aborts all members. */
export async function openParty(options, ...args) {
    return new CommunityParty().open(options, ...args);
}
class CommunityParty {
    #signal;
    #onAbort;
    #socket;
    #pending;
    #phase;
    #timer;
    #result;
    async open({
        healthUrl,
        party,
        protocol,
        version,
        meta = null,
        signal,
        onAbort = () => {},
        timeoutMs = TRIP_TIMEOUT_MS + 2000,
        WebSocketClass: socketClass = globalThis.WebSocket,
    }) {
        this.#signal = signal;
        this.#onAbort = onAbort;

        Party.checkOptions(protocol, version, timeoutMs);
        if (!Party.validParty(party, MAX_MEMBERS) || typeof this.#onAbort !== 'function') {
            throw new TypeError('Invalid party client');
        }
        this.#signal.throwIfAborted();
        const URL = new globalThis.URL('/party', healthUrl);
        if (!['http:', 'https:', 'ws:', 'wss:'].includes(URL.protocol)) {
            throw new TypeError('Invalid party endpoint');
        }
        URL.protocol = URL.protocol === 'https:' || URL.protocol === 'wss:' ? 'wss:' : 'ws:';
        const HELLO = JSON.stringify({
            type: 'join',
            protocol,
            version,
            key: party.key,
            slot: party.slot,
            size: party.size,
            meta,
        });
        if (HELLO.length > FRAME_LIMIT) {
            throw new RangeError('Party metadata too large');
        }
        this.#socket = new socketClass(URL.href);
        this.#phase = 'joining';
        this.#timer = setTimeout(() => this.#stop(Party.failure()), timeoutMs);

        this.#signal.addEventListener('abort', this.#abort, { once: true });
        this.#socket.onerror = this.#socket.onclose = () => this.#stop(Party.failure());
        this.#socket.onmessage = ({ data }) => {
            let packet;
            try {
                packet = Party.read(data);
            } catch (error) {
                this.#stop(error);
                return;
            }
            if (!this.#pending || packet?.type !== this.#pending.expected) {
                this.#stop(Party.failure());
                return;
            }
            const REPLY = this.#pending;
            this.#pending = null;
            this.#phase = REPLY.next;
            if (this.#phase === 'committed') {
                this.#stop();
            }
            REPLY.resolve(packet);
        };
        this.#result = await this.#request(HELLO, 'negotiated', 'warming');
        return {
            negotiated: this.#result.value,
            reserve: this.#reserve,
            admitted: this.#admitted,
            close: this.#close,
        };
    }
    #abort = () => {
        this.#stop(this.#signal.reason);
    };
    #stop(error) {
        if (this.#phase === 'closed') {
            return;
        }
        this.#phase = 'closed';
        clearTimeout(this.#timer);
        this.#signal.removeEventListener('abort', this.#abort);
        this.#socket.onopen = this.#socket.onmessage = this.#socket.onerror = this.#socket.onclose = null;
        this.#socket.close();
        this.#pending?.reject(error ?? Party.failure());
        this.#pending = null;
        if (error && !this.#signal.aborted) {
            (0, this.#onAbort)(error);
        }
    }
    #request = (body, expected, next) => {
        const OWNER = this;
        const REPLY = Promise.withResolvers();
        this.#pending = { ...REPLY, expected, next };
        function send() {
            if (OWNER.#phase === 'closed') {
                return;
            }
            try {
                OWNER.#socket.send(body);
            } catch (error) {
                OWNER.#stop(error);
            }
        }
        if (this.#socket.readyState === 0) {
            this.#socket.onopen = send;
        } else if (this.#socket.readyState === 1) {
            send();
        } else {
            this.#stop(Party.failure());
        }
        return REPLY.promise;
    };
    #reserve = async () => {
        if (this.#phase !== 'warming') {
            throw Party.failure();
        }
        this.#phase = 'reserving';
        const SEAT = await this.#request('{"type":"ready"}', 'reserved', 'admitting');
        if (!Party.identifier(SEAT.channel) || !Party.identifier(SEAT.ticket)) {
            this.#stop(Party.failure());
            throw Party.failure();
        }
        return { channel: SEAT.channel, ticket: SEAT.ticket };
    };
    #admitted = async () => {
        if (this.#phase !== 'admitting') {
            throw Party.failure();
        }
        this.#phase = 'committing';
        await this.#request('{"type":"admitted"}', 'committed', 'committed');
    };
    #close = () => this.#stop();
}

/** Bind each newly accepted control socket. The host owns the private channel and seat expiry. */
export function createPartyLobby(options, ...args) {
    return new PartyLobby().open(options, ...args);
}
class PartyLobby {
    #protocol;
    #version;
    #maxPartySize;
    #validateMeta;
    #negotiate;
    #assign;
    #cancel;
    #onError;
    #timeoutMs;
    #trips;
    open({
        protocol,
        version,
        maxPartySize,
        validateMeta = (meta) => meta === null,
        negotiate = () => null,
        assign,
        cancel,
        onError = (error) => console.error(error),
        timeoutMs = TRIP_TIMEOUT_MS,
    }) {
        this.#protocol = protocol;
        this.#version = version;
        this.#maxPartySize = maxPartySize;
        this.#validateMeta = validateMeta;
        this.#negotiate = negotiate;
        this.#assign = assign;
        this.#cancel = cancel;
        this.#onError = onError;
        this.#timeoutMs = timeoutMs;

        Party.checkOptions(this.#protocol, this.#version, this.#timeoutMs);
        if (
            !Number.isInteger(this.#maxPartySize) ||
            this.#maxPartySize < 2 ||
            this.#maxPartySize > MAX_MEMBERS ||
            ![this.#validateMeta, this.#negotiate, this.#assign, this.#cancel, this.#onError].every(
                (fn) => typeof fn === 'function',
            )
        ) {
            throw new TypeError('Invalid party lobby');
        }
        this.#trips = new Map();
        return (socket) => {
            let participant,
                closed = false;
            const TIMER = setTimeout(() => reject('Missing party hello'), HELLO_TIMEOUT_MS);
            function drop() {
                if (closed) {
                    return;
                }
                closed = true;
                clearTimeout(TIMER);
                participant?.close();
            }
            function reject(reason) {
                drop();
                if (socket.readyState === 1) {
                    socket.close(1008, reason);
                }
            }
            socket.addEventListener('close', drop);
            socket.addEventListener('error', drop);
            socket.addEventListener('message', ({ data }) => {
                if (closed) {
                    return;
                }
                let packet;
                try {
                    packet = Party.read(data);
                } catch {
                    reject('Invalid party frame');
                    return;
                }
                if (participant) {
                    participant.receive(packet);
                    return;
                }
                if (
                    packet?.type !== 'join' ||
                    packet.protocol !== this.#protocol ||
                    packet.version !== this.#version ||
                    !Party.validParty(packet, this.#maxPartySize)
                ) {
                    reject('Invalid party hello');
                    return;
                }
                try {
                    if ((0, this.#validateMeta)(packet.meta, packet.slot) !== true) {
                        reject('Invalid party metadata');
                        return;
                    }
                    if (!this.#trips.has(packet.key)) {
                        this.#trips.set(
                            packet.key,
                            createTrip(packet.size, {
                                negotiate: this.#negotiate,
                                assign: this.#assign,
                                cancel: this.#cancel,
                                onError: this.#onError,
                                timeoutMs: this.#timeoutMs,
                                release: () => this.#trips.delete(packet.key),
                            }),
                        );
                    }
                    clearTimeout(TIMER);
                    participant = this.#trips.get(packet.key).add(socket, packet);
                    if (!participant) {
                        reject('Party slot unavailable');
                    }
                } catch (error) {
                    reject('Invalid party operation');
                    (0, this.#onError)(error);
                }
            });
        };
    }
}

function createTrip(size, options1, ...args) {
    return new PartyTrip().open(size, options1, ...args);
}
class PartyTrip {
    #size;
    #negotiate;
    #assign;
    #cancel;
    #onError;
    #release;
    #players;
    #phase;
    #value;
    #lease;
    #timer;
    open(size, { negotiate, assign, cancel, onError, timeoutMs, release }) {
        this.#size = size;
        this.#negotiate = negotiate;
        this.#assign = assign;
        this.#cancel = cancel;
        this.#onError = onError;
        this.#release = release;

        this.#players = new Map();
        this.#phase = 'joining';
        this.#timer = setTimeout(() => this.#finish(false), timeoutMs);

        return {
            add: this.#add,
        };
    }
    #every(check) {
        return this.#players.size === this.#size && [...this.#players.values()].every(check);
    }
    #finish(success) {
        if (this.#phase === 'closed') {
            return;
        }
        this.#phase = 'closed';
        clearTimeout(this.#timer);
        (0, this.#release)();
        if (!success && this.#lease) {
            void Promise.resolve()
                .then(() => (0, this.#cancel)(this.#value, this.#lease))
                .catch(this.#onError);
        }
        for (const { socket: SOCKET } of this.#players.values()) {
            if (SOCKET.readyState !== 1) {
                continue;
            }
            try {
                SOCKET.send(JSON.stringify({ type: success ? 'committed' : 'cancelled' }));
            } catch (error) {
                (0, this.#onError)(error);
            }
            SOCKET.close(1000, 'Party rendezvous finished');
        }
    }
    async #reserve() {
        this.#phase = 'reserving';
        const RESULT = await (0, this.#assign)(this.#value, this.#size);
        if (RESULT?.status !== 'assigned') {
            this.#finish(false);
            return;
        }
        // The admission may finish while a remote capacity call is in flight.
        if (this.#phase === 'closed') {
            await (0, this.#cancel)(this.#value, RESULT);
            return;
        }
        this.#lease = RESULT;
        const { channel: CHANNEL, tickets: TICKETS } = RESULT;
        if (
            !Party.identifier(CHANNEL) ||
            !Array.isArray(TICKETS) ||
            TICKETS.length !== this.#size ||
            new Set(TICKETS).size !== this.#size ||
            !Array.from(TICKETS).every(Party.identifier) ||
            !this.#every((p) => p.socket.readyState === 1)
        ) {
            this.#finish(false);
            return;
        }
        this.#phase = 'admitting';
        for (const [SLOT, P] of this.#players) {
            P.socket.send(JSON.stringify({ type: 'reserved', channel: CHANNEL, ticket: TICKETS[SLOT] }));
        }
    }
    #add = (socket, { slot, meta, size: expected }) => {
        const OWNER = this;
        if (this.#phase !== 'joining' || expected !== this.#size || this.#players.has(slot)) {
            return null;
        }
        const MEMBER = { socket, meta };
        this.#players.set(slot, MEMBER);
        if (this.#players.size === this.#size) {
            try {
                this.#value = (0, this.#negotiate)(
                    Array.from({ length: this.#size }, (_, i) => this.#players.get(i).meta),
                );
                if (this.#value === undefined || this.#value?.then) {
                    throw new TypeError('Expected synchronous party negotiation');
                }
                const FRAME = JSON.stringify({ type: 'negotiated', value: this.#value });
                if (FRAME.length > FRAME_LIMIT) {
                    throw new RangeError('Party result too large');
                }
                this.#phase = 'warming';
                for (const P of this.#players.values()) {
                    P.socket.send(FRAME);
                }
            } catch (error) {
                this.#finish(false);
                (0, this.#onError)(error);
                return null;
            }
        }
        return {
            close: () => this.#finish(false),
            receive(packet) {
                if (OWNER.#phase === 'closed') {
                    return;
                }
                if (OWNER.#phase === 'warming' && packet?.type === 'ready' && !MEMBER.ready) {
                    MEMBER.ready = true;
                    if (OWNER.#every((p) => p.ready)) {
                        void OWNER.#reserve().catch((error) => {
                            OWNER.#finish(false);
                            (0, OWNER.#onError)(error);
                        });
                    }
                } else if (OWNER.#phase === 'admitting' && packet?.type === 'admitted' && !MEMBER.admitted) {
                    MEMBER.admitted = true;
                    if (OWNER.#every((p) => p.admitted && p.socket.readyState === 1)) {
                        OWNER.#finish(true);
                    }
                } else {
                    OWNER.#finish(false);
                }
            },
        };
    };
}
