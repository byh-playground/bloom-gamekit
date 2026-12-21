const FRAME_LIMIT = 4096;
const HELLO_TIMEOUT_MS = 5000;
const TRIP_TIMEOUT_MS = 40000;
const MAX_MEMBERS = 20;
const PARTY_KEY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

function validParty(value, limit) {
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

function identifier(value) {
    return typeof value === 'string' && value.length <= 512 && !!value.trim();
}

function read(data) {
    if (typeof data !== 'string' || data.length > FRAME_LIMIT) {
        throw new Error('Invalid party frame');
    }
    return JSON.parse(data);
}

function checkOptions(protocol, version, timeoutMs) {
    if (
        !identifier(protocol) ||
        (version !== undefined && !identifier(version)) ||
        !Number.isFinite(timeoutMs) ||
        timeoutMs <= 0
    ) {
        throw new TypeError('Invalid party protocol or timeout');
    }
}

function failure() {
    return new Error('Party admission cancelled');
}

/** Each connection receives only its own ticket. A disconnect before commit aborts all members. */
export async function openParty({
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
    checkOptions(protocol, version, timeoutMs);
    if (!validParty(party, MAX_MEMBERS) || typeof onAbort !== 'function') {
        throw new TypeError('Invalid party client');
    }
    signal.throwIfAborted();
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
    const SOCKET = new socketClass(URL.href);
    let pending,
        phase = 'joining';
    const TIMER = setTimeout(() => stop(failure()), timeoutMs);
    function abort() {
        stop(signal.reason);
    }
    function stop(error) {
        if (phase === 'closed') {
            return;
        }
        phase = 'closed';
        clearTimeout(TIMER);
        signal.removeEventListener('abort', abort);
        SOCKET.onopen = SOCKET.onmessage = SOCKET.onerror = SOCKET.onclose = null;
        SOCKET.close();
        pending?.reject(error ?? failure());
        pending = null;
        if (error && !signal.aborted) {
            onAbort(error);
        }
    }
    function request(body, expected, next) {
        const REPLY = Promise.withResolvers();
        pending = { ...REPLY, expected, next };
        function send() {
            if (phase === 'closed') {
                return;
            }
            try {
                SOCKET.send(body);
            } catch (error) {
                stop(error);
            }
        }
        if (SOCKET.readyState === 0) {
            SOCKET.onopen = send;
        } else if (SOCKET.readyState === 1) {
            send();
        } else {
            stop(failure());
        }
        return REPLY.promise;
    }
    signal.addEventListener('abort', abort, { once: true });
    SOCKET.onerror = SOCKET.onclose = () => stop(failure());
    SOCKET.onmessage = ({ data }) => {
        let packet;
        try {
            packet = read(data);
        } catch (error) {
            stop(error);
            return;
        }
        if (!pending || packet?.type !== pending.expected) {
            stop(failure());
            return;
        }
        const REPLY = pending;
        pending = null;
        phase = REPLY.next;
        if (phase === 'committed') {
            stop();
        }
        REPLY.resolve(packet);
    };
    const RESULT = await request(HELLO, 'negotiated', 'warming');
    return {
        negotiated: RESULT.value,
        async reserve() {
            if (phase !== 'warming') {
                throw failure();
            }
            phase = 'reserving';
            const SEAT = await request('{"type":"ready"}', 'reserved', 'admitting');
            if (!identifier(SEAT.channel) || !identifier(SEAT.ticket)) {
                stop(failure());
                throw failure();
            }
            return { channel: SEAT.channel, ticket: SEAT.ticket };
        },
        async admitted() {
            if (phase !== 'admitting') {
                throw failure();
            }
            phase = 'committing';
            await request('{"type":"admitted"}', 'committed', 'committed');
        },
        close: () => stop(),
    };
}

/** Bind each newly accepted control socket. The host owns the private channel and seat expiry. */
export function createPartyLobby({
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
    checkOptions(protocol, version, timeoutMs);
    if (
        !Number.isInteger(maxPartySize) ||
        maxPartySize < 2 ||
        maxPartySize > MAX_MEMBERS ||
        ![validateMeta, negotiate, assign, cancel, onError].every((fn) => typeof fn === 'function')
    ) {
        throw new TypeError('Invalid party lobby');
    }
    const TRIPS = new Map();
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
                packet = read(data);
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
                packet.protocol !== protocol ||
                packet.version !== version ||
                !validParty(packet, maxPartySize)
            ) {
                reject('Invalid party hello');
                return;
            }
            try {
                if (validateMeta(packet.meta, packet.slot) !== true) {
                    reject('Invalid party metadata');
                    return;
                }
                if (!TRIPS.has(packet.key)) {
                    TRIPS.set(
                        packet.key,
                        createTrip(packet.size, {
                            negotiate,
                            assign,
                            cancel,
                            onError,
                            timeoutMs,
                            release: () => TRIPS.delete(packet.key),
                        }),
                    );
                }
                clearTimeout(TIMER);
                participant = TRIPS.get(packet.key).add(socket, packet);
                if (!participant) {
                    reject('Party slot unavailable');
                }
            } catch (error) {
                reject('Invalid party operation');
                onError(error);
            }
        });
    };
}

function createTrip(size, { negotiate, assign, cancel, onError, timeoutMs, release }) {
    const PLAYERS = new Map();
    let phase = 'joining',
        value,
        lease;
    const TIMER = setTimeout(() => finish(false), timeoutMs);
    function every(check) {
        return PLAYERS.size === size && [...PLAYERS.values()].every(check);
    }
    function finish(success) {
        if (phase === 'closed') {
            return;
        }
        phase = 'closed';
        clearTimeout(TIMER);
        release();
        if (!success && lease) {
            void Promise.resolve()
                .then(() => cancel(value, lease))
                .catch(onError);
        }
        for (const { socket: SOCKET } of PLAYERS.values()) {
            if (SOCKET.readyState !== 1) {
                continue;
            }
            try {
                SOCKET.send(JSON.stringify({ type: success ? 'committed' : 'cancelled' }));
            } catch (error) {
                onError(error);
            }
            SOCKET.close(1000, 'Party rendezvous finished');
        }
    }
    async function reserve() {
        phase = 'reserving';
        const RESULT = await assign(value, size);
        if (RESULT?.status !== 'assigned') {
            finish(false);
            return;
        }
        // The admission may finish while a remote capacity call is in flight.
        if (phase === 'closed') {
            await cancel(value, RESULT);
            return;
        }
        lease = RESULT;
        const { channel: CHANNEL, tickets: TICKETS } = RESULT;
        if (
            !identifier(CHANNEL) ||
            !Array.isArray(TICKETS) ||
            TICKETS.length !== size ||
            new Set(TICKETS).size !== size ||
            !Array.from(TICKETS).every(identifier) ||
            !every((p) => p.socket.readyState === 1)
        ) {
            finish(false);
            return;
        }
        phase = 'admitting';
        for (const [SLOT, P] of PLAYERS) {
            P.socket.send(JSON.stringify({ type: 'reserved', channel: CHANNEL, ticket: TICKETS[SLOT] }));
        }
    }
    return {
        add(socket, { slot, meta, size: expected }) {
            if (phase !== 'joining' || expected !== size || PLAYERS.has(slot)) {
                return null;
            }
            const MEMBER = { socket, meta };
            PLAYERS.set(slot, MEMBER);
            if (PLAYERS.size === size) {
                try {
                    value = negotiate(Array.from({ length: size }, (_, i) => PLAYERS.get(i).meta));
                    if (value === undefined || value?.then) {
                        throw new TypeError('Expected synchronous party negotiation');
                    }
                    const FRAME = JSON.stringify({ type: 'negotiated', value });
                    if (FRAME.length > FRAME_LIMIT) {
                        throw new RangeError('Party result too large');
                    }
                    phase = 'warming';
                    for (const P of PLAYERS.values()) {
                        P.socket.send(FRAME);
                    }
                } catch (error) {
                    finish(false);
                    onError(error);
                    return null;
                }
            }
            return {
                close: () => finish(false),
                receive(packet) {
                    if (phase === 'closed') {
                        return;
                    }
                    if (phase === 'warming' && packet?.type === 'ready' && !MEMBER.ready) {
                        MEMBER.ready = true;
                        if (every((p) => p.ready)) {
                            void reserve().catch((error) => {
                                finish(false);
                                onError(error);
                            });
                        }
                    } else if (phase === 'admitting' && packet?.type === 'admitted' && !MEMBER.admitted) {
                        MEMBER.admitted = true;
                        if (every((p) => p.admitted && p.socket.readyState === 1)) {
                            finish(true);
                        }
                    } else {
                        finish(false);
                    }
                },
            };
        },
    };
}
