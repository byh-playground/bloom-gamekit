// Slots live with the channel, not with its directory or WebSocket router.
export function createChannelSeats(options) {
    return createSeats(options);
}

function assertPartySize(size) {
    if (!Number.isSafeInteger(size) || size < 2) {
        throw new RangeError('A party must contain at least two players');
    }
}

function createSeats(
    { capacity, reservationMs = 12_000, reconnectMs = 30_000, now = Date.now, token = () => crypto.randomUUID() },
    entries = [],
) {
    if (
        !Number.isSafeInteger(capacity) ||
        capacity < 1 ||
        !Number.isFinite(reservationMs) ||
        reservationMs <= 0 ||
        !Number.isFinite(reconnectMs) ||
        reconnectMs < 0
    ) {
        throw new RangeError('Invalid channel seat options');
    }
    const SEATS = new Map(entries);
    function sweep(at) {
        for (const [KEY, SEAT] of SEATS) {
            if (SEAT.expiresAt <= at) {
                SEATS.delete(KEY);
            }
        }
    }
    function reserveParty(size) {
        assertPartySize(size);
        const AT = now();
        sweep(AT);
        if (size > capacity - SEATS.size) {
            return null;
        }
        // Issue every ticket before publishing any seat. The issuer may throw or repeat a token.
        const TICKETS = new Set();
        for (let i = 0; i < size; i++) {
            const TICKET = token();
            if (!validSeatToken(TICKET) || SEATS.has(TICKET) || TICKETS.has(TICKET)) {
                throw new Error('Invalid or duplicate seat ticket');
            }
            TICKETS.add(TICKET);
        }
        const EXPIRES_AT = AT + reservationMs;
        for (const TICKET of TICKETS) {
            SEATS.set(TICKET, { phase: 'reserved', expiresAt: EXPIRES_AT });
        }
        return { tickets: [...TICKETS], expiresAt: EXPIRES_AT };
    }
    function cancel(ticket) {
        return SEATS.get(ticket)?.phase === 'reserved' && SEATS.delete(ticket);
    }
    function activate(key) {
        const CONNECTION = token();
        const RETIRED = SEATS.get(key)?.retiredConnection;
        if (RETIRED !== undefined && RETIRED === CONNECTION) {
            throw new Error('Connection issuer reused a fenced connection token');
        }
        SEATS.set(key, { phase: 'active', expiresAt: Infinity, connection: CONNECTION });
        return CONNECTION;
    }
    function tryResume(ticket) {
        sweep(now());
        const SEAT = SEATS.get(ticket);
        if (SEAT?.phase === 'active') {
            return { status: 'already-connected' };
        }
        if (SEAT?.phase !== 'held') {
            return { status: 'invalid-session' };
        }
        return { status: 'resumed', connection: activate(ticket) };
    }
    return {
        /** Capture only a certified cutoff; contains bearer tickets and must stay in trusted RAM. */
        captureRecovery({ roomId, epoch }) {
            const CUTOFF_AT = now();
            assertSeatBoundary(roomId, epoch, CUTOFF_AT);
            sweep(CUTOFF_AT);
            return JSON.stringify({
                schema: 1,
                roomId,
                epoch,
                cutoffAt: CUTOFF_AT,
                capacity,
                reservationMs,
                reconnectMs,
                entries: [...SEATS].map(([ticket, seat]) => [
                    ticket,
                    seat.phase,
                    seat.phase === 'active' ? null : seat.expiresAt,
                    seat.phase === 'active' ? seat.connection : (seat.retiredConnection ?? null),
                ]),
            });
        },
        get size() {
            sweep(now());
            return SEATS.size;
        },
        reserve() {
            const AT = now();
            sweep(AT);
            if (SEATS.size >= capacity) {
                return null;
            }
            const TICKET = token();
            const EXPIRES_AT = AT + reservationMs;
            SEATS.set(TICKET, { phase: 'reserved', expiresAt: EXPIRES_AT });
            return { ticket: TICKET, expiresAt: EXPIRES_AT };
        },
        reserveParty,
        cancelParty(tickets) {
            if (!Array.isArray(tickets)) {
                throw new TypeError('Expected a list of party tickets');
            }
            sweep(now());
            let count = 0;
            for (const TICKET of tickets) {
                if (cancel(TICKET)) {
                    count++;
                }
            }
            return count;
        },
        claim(ticket) {
            sweep(now());
            return SEATS.get(ticket)?.phase === 'reserved' ? { connection: activate(ticket) } : null;
        },
        tryResume,
        resume(ticket) {
            const RESULT = tryResume(ticket);
            return RESULT.status === 'resumed' ? { connection: RESULT.connection } : null;
        },
        disconnect(ticket, connection, { hold = true } = {}) {
            const SEAT = SEATS.get(ticket);
            if (SEAT?.phase !== 'active' || SEAT.connection !== connection) {
                return false;
            }
            if (!hold || !reconnectMs) {
                SEATS.delete(ticket);
            } else {
                SEATS.set(ticket, { phase: 'held', expiresAt: now() + reconnectMs });
            }
            return true;
        },
        cancel,
    };
}

function validSeatToken(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 512;
}

function assertSeatBoundary(roomId, epoch, cutoffAt) {
    if (!validSeatToken(roomId) || !Number.isSafeInteger(epoch) || epoch < 0 || !Number.isFinite(cutoffAt)) {
        throw new RangeError('Invalid seat recovery boundary');
    }
}

function recoverSeatEntries(entries, capacity, cutoffAt, reconnectMs, reservationMs, restoredAt) {
    if (!Array.isArray(entries) || entries.length > capacity) {
        throw new RangeError('Invalid seat recovery occupancy');
    }
    const SEATS = new Map();
    for (const ROW of entries) {
        if (!Array.isArray(ROW) || ROW.length !== 4) {
            throw new RangeError('Invalid seat recovery record');
        }
        const [TICKET, PHASE, EXPIRY, CONNECTION] = ROW;
        if (!validSeatToken(TICKET) || SEATS.has(TICKET)) {
            throw new RangeError('Invalid seat recovery ticket');
        }
        if (PHASE === 'active') {
            if (EXPIRY !== null || !validSeatToken(CONNECTION)) {
                throw new RangeError('Invalid seat recovery connection');
            }
            const HELD_UNTIL = cutoffAt + reconnectMs;
            SEATS.set(
                TICKET,
                HELD_UNTIL > restoredAt
                    ? { phase: 'held', expiresAt: HELD_UNTIL, retiredConnection: CONNECTION }
                    : null,
            );
        } else if (PHASE === 'held' || PHASE === 'reserved') {
            if (
                !Number.isFinite(EXPIRY) ||
                EXPIRY <= cutoffAt ||
                EXPIRY > cutoffAt + (PHASE === 'held' ? reconnectMs : reservationMs) ||
                (CONNECTION !== null && (PHASE !== 'held' || !validSeatToken(CONNECTION)))
            ) {
                throw new RangeError('Invalid seat recovery expiry');
            }
            SEATS.set(
                TICKET,
                EXPIRY > restoredAt
                    ? { phase: PHASE, expiresAt: EXPIRY, retiredConnection: CONNECTION ?? undefined }
                    : null,
            );
        } else {
            throw new RangeError('Invalid seat recovery phase');
        }
    }
    return [...SEATS].filter(([, seat]) => seat !== null);
}

/**
 * Recover seats after an explicitly fenced owner crash. No new ticket is issued.
 * The authenticated caller must prove the original cutoff is exact and fence the original owner before restore.
 * The digest must not come from the same untrusted candidate bytes. Clocks must share the same time basis.
 */
export async function restoreChannelSeats(raw, { roomId, epoch, nextEpoch, cutoffAt, sha256, options }) {
    assertSeatBoundary(roomId, epoch, cutoffAt);
    if (!Number.isSafeInteger(nextEpoch) || nextEpoch <= epoch) {
        throw new RangeError('Seat recovery requires a newer fenced epoch');
    }
    const {
        capacity: CAPACITY,
        reservationMs: RESERVATION_MS = 12_000,
        reconnectMs: RECONNECT_MS = 30_000,
        now: CLOCK = Date.now,
    } = options;
    // Validate limits before decoding any caller-supplied entries.
    createSeats(options);
    const MAX_SIZE = Math.min(16 * 1024 * 1024, 4096 + CAPACITY * 6300);
    if (typeof raw !== 'string' || raw.length > MAX_SIZE || !/^[0-9a-f]{64}$/.test(sha256 ?? '')) {
        throw new TypeError('Invalid seat recovery proof');
    }
    const HASH = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
    const ACTUAL = [...new Uint8Array(HASH)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    if (ACTUAL !== sha256) {
        throw new Error('Seat recovery digest mismatch');
    }
    const SNAPSHOT = JSON.parse(raw);
    if (
        SNAPSHOT?.schema !== 1 ||
        SNAPSHOT.roomId !== roomId ||
        SNAPSHOT.epoch !== epoch ||
        SNAPSHOT.cutoffAt !== cutoffAt ||
        SNAPSHOT.capacity !== CAPACITY ||
        SNAPSHOT.reservationMs !== RESERVATION_MS ||
        SNAPSHOT.reconnectMs !== RECONNECT_MS
    ) {
        throw new Error('Seat recovery room, epoch, boundary, or limits mismatch');
    }
    const AT = CLOCK();
    if (!Number.isFinite(AT) || AT < cutoffAt) {
        throw new RangeError('Seat recovery clock is behind the certified cutoff');
    }
    return createSeats(
        options,
        recoverSeatEntries(SNAPSHOT.entries, CAPACITY, cutoffAt, RECONNECT_MS, RESERVATION_MS, AT),
    );
}

// Exactly one writer per pool. Instance ports can be local or remote.
export function createChannelDirectory({
    instances,
    maxChannels,
    mode = 'auto',
    nextChannelId = () => crypto.randomUUID(),
    placements = [],
    selectInstance = (candidates) => candidates[0]?.id,
}) {
    if (
        !Array.isArray(instances) ||
        !Number.isSafeInteger(maxChannels) ||
        maxChannels < 1 ||
        !['single', 'auto'].includes(mode)
    ) {
        throw new TypeError('Invalid channel directory options');
    }
    const HOSTS = new Map();
    const CHANNELS = new Map();
    const LIMIT = mode === 'single' ? 1 : maxChannels;
    function register(port) {
        if (
            typeof port.id !== 'string' ||
            !port.id ||
            HOSTS.has(port.id) ||
            !Number.isSafeInteger(port.maxChannels) ||
            port.maxChannels < 1 ||
            ['open', 'reserve', 'retire'].some((name) => typeof port[name] !== 'function') ||
            (port.reserveParty !== undefined && typeof port.reserveParty !== 'function') ||
            (port.reserveIfReset !== undefined && typeof port.reserveIfReset !== 'function')
        ) {
            throw new TypeError('Invalid channel instance');
        }
        HOSTS.set(port.id, { port, count: 0, accepting: true });
    }
    for (const PORT of instances) {
        register(PORT);
    }
    let pending = Promise.resolve();
    function serialized(run) {
        const OPERATION = pending.then(run);
        pending = OPERATION.catch(() => {});
        return OPERATION;
    }
    const OPENING = new Map();
    async function open(id, host) {
        if (!id || CHANNELS.has(id)) {
            throw new Error('Duplicate or missing channel ID');
        }
        if (!OPENING.has(id)) {
            OPENING.set(id, host);
            host.count++;
        } else if (OPENING.get(id) !== host) {
            throw new Error('Channel already allocated');
        }
        await host.port.open(id);
        OPENING.delete(id);
        const ROUTE = Object.freeze({ channelId: id, instanceId: host.port.id });
        CHANNELS.set(id, ROUTE);
        return ROUTE;
    }
    const READY = serialized(async () => {
        if (placements.length > LIMIT) {
            throw new RangeError('Too many channel placements');
        }
        for (const { channelId: CHANNEL_ID, instanceId: INSTANCE_ID } of placements) {
            const HOST = HOSTS.get(INSTANCE_ID);
            if (!HOST || HOST.count >= HOST.port.maxChannels) {
                throw new RangeError('Instance placement is unavailable');
            }
            await open(CHANNEL_ID, HOST);
        }
    });
    return {
        ready: READY,
        registerInstance(port) {
            return serialized(async () => {
                await READY;
                register(port);
            });
        },
        setAccepting(instanceId, accepting) {
            return serialized(async () => {
                await READY;
                const HOST = HOSTS.get(instanceId);
                if (!HOST) {
                    return false;
                }
                HOST.accepting = Boolean(accepting);
                return true;
            });
        },
        assign({ previousChannelId, partySize } = {}) {
            return serialized(async () => {
                await READY;
                const PARTY = partySize !== undefined;
                if (PARTY) {
                    assertPartySize(partySize);
                }
                async function reserve(port, channelId) {
                    if (!PARTY) {
                        return port.reserve(channelId);
                    }
                    const LEASE = await port.reserveParty(channelId, partySize);
                    if (LEASE === null) {
                        return null;
                    }
                    const TICKETS = LEASE?.tickets;
                    if (
                        !Array.isArray(TICKETS) ||
                        TICKETS.length !== partySize ||
                        new Set(TICKETS).size !== partySize ||
                        !TICKETS.every(validSeatToken) ||
                        !Number.isFinite(LEASE.expiresAt)
                    ) {
                        throw new Error('Invalid party lease');
                    }
                    return { tickets: TICKETS, expiresAt: LEASE.expiresAt };
                }
                const PREVIOUS_ROUTE = CHANNELS.get(previousChannelId);
                let unavailable = false;
                for (const ROUTE of CHANNELS.values()) {
                    if (ROUTE === PREVIOUS_ROUTE || !HOSTS.get(ROUTE.instanceId).accepting) {
                        continue;
                    }
                    try {
                        const LEASE = await reserve(HOSTS.get(ROUTE.instanceId).port, ROUTE.channelId);
                        if (LEASE) {
                            return { status: 'assigned', route: ROUTE, ...LEASE };
                        }
                    } catch {
                        unavailable = true;
                    }
                }
                for (const [CHANNEL_ID, HOST] of OPENING) {
                    if (CHANNEL_ID === previousChannelId || !HOST.accepting) {
                        continue;
                    }
                    try {
                        const ROUTE = await open(CHANNEL_ID, HOST);
                        const LEASE = await reserve(HOST.port, CHANNEL_ID);
                        if (LEASE) {
                            return { status: 'assigned', route: ROUTE, ...LEASE };
                        }
                    } catch {
                        unavailable = true;
                    }
                }
                // Let the room owner check the battle state and reserve in one operation.
                const PREVIOUS_HOST = PREVIOUS_ROUTE
                    ? HOSTS.get(PREVIOUS_ROUTE.instanceId)
                    : OPENING.get(previousChannelId);
                if (!PARTY && PREVIOUS_HOST?.accepting && PREVIOUS_HOST.port.reserveIfReset) {
                    try {
                        const ROUTE = PREVIOUS_ROUTE ?? (await open(previousChannelId, PREVIOUS_HOST));
                        const LEASE = await PREVIOUS_HOST.port.reserveIfReset(ROUTE.channelId);
                        if (LEASE) {
                            return { status: 'assigned', route: ROUTE, ...LEASE };
                        }
                    } catch {
                        unavailable = true;
                    }
                }
                const CANDIDATES = [...HOSTS.values()]
                    .filter(
                        ({ port, count, accepting }) =>
                            accepting && count < port.maxChannels && (!PARTY || port.reserveParty),
                    )
                    .map(({ port, count }) => ({
                        id: port.id,
                        channels: count,
                        maxChannels: port.maxChannels,
                    }));
                if (PARTY && !CANDIDATES.length && ![...HOSTS.values()].some(({ port }) => port.reserveParty)) {
                    return { status: 'unavailable' };
                }
                if (CHANNELS.size + OPENING.size >= LIMIT || !CANDIDATES.length) {
                    return { status: unavailable ? 'unavailable' : 'full' };
                }
                const ID = selectInstance(CANDIDATES);
                const HOST = CANDIDATES.some((candidate) => candidate.id === ID) && HOSTS.get(ID);
                if (!HOST) {
                    return { status: 'unavailable' };
                }
                try {
                    const ROUTE = await open(nextChannelId(), HOST);
                    const LEASE = await reserve(HOST.port, ROUTE.channelId);
                    return LEASE ? { status: 'assigned', route: ROUTE, ...LEASE } : { status: 'full' };
                } catch {
                    return { status: 'unavailable' };
                }
            });
        },
        // Reconnect uses the original route, never ordinary assignment.
        route(channelId) {
            return CHANNELS.get(channelId) ?? null;
        },
        list() {
            return [...CHANNELS.values()];
        },
        retire(channelId) {
            return serialized(async () => {
                await READY;
                const ROUTE = CHANNELS.get(channelId);
                if (!ROUTE) {
                    return false;
                }
                const HOST = HOSTS.get(ROUTE.instanceId);
                if (!(await HOST.port.retire(channelId))) {
                    return false;
                }
                CHANNELS.delete(channelId);
                HOST.count--;
                return true;
            });
        },
    };
}

export function createMemoryChannelInstance({ id, maxChannels, createChannel, seatOptions }) {
    if (!Number.isSafeInteger(maxChannels) || maxChannels < 1) {
        throw new RangeError('Invalid instance capacity');
    }
    const CHANNELS = new Map();
    function seatsOf(channelId) {
        const CHANNEL = CHANNELS.get(channelId);
        if (!CHANNEL) {
            throw new Error('Channel unavailable');
        }
        return CHANNEL.seats;
    }
    return {
        id,
        maxChannels,
        open(channelId) {
            if (CHANNELS.has(channelId)) {
                return;
            }
            if (CHANNELS.size >= maxChannels) {
                throw new Error('Instance full');
            }
            const SEATS = createChannelSeats(seatOptions);
            CHANNELS.set(channelId, { seats: SEATS, runtime: createChannel(channelId) });
        },
        get(channelId) {
            return CHANNELS.get(channelId) ?? null;
        },
        reserve(channelId) {
            return seatsOf(channelId).reserve();
        },
        reserveParty(channelId, size) {
            return seatsOf(channelId).reserveParty(size);
        },
        retire(channelId) {
            const CHANNEL = CHANNELS.get(channelId);
            if (!CHANNEL) {
                return true;
            }
            if (CHANNEL.seats.size) {
                return false;
            }
            CHANNEL.runtime.close();
            CHANNELS.delete(channelId);
            return true;
        },
    };
}
