// Slots live with the channel, not with its directory or WebSocket router.
export function createChannelSeats({
    capacity,
    reservationMs = 12_000,
    reconnectMs = 30_000,
    now = Date.now,
    token = () => crypto.randomUUID(),
}) {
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
    const SEATS = new Map();
    function sweep(at) {
        for (const [KEY, SEAT] of SEATS) {
            if (SEAT.expiresAt <= at) {
                SEATS.delete(KEY);
            }
        }
    }
    function activate(key) {
        const CONNECTION = token();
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
        cancel(ticket) {
            return SEATS.get(ticket)?.phase === 'reserved' && SEATS.delete(ticket);
        },
    };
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
        assign({ previousChannelId } = {}) {
            return serialized(async () => {
                await READY;
                const PREVIOUS_ROUTE = CHANNELS.get(previousChannelId);
                let unavailable = false;
                for (const ROUTE of CHANNELS.values()) {
                    if (ROUTE === PREVIOUS_ROUTE || !HOSTS.get(ROUTE.instanceId).accepting) {
                        continue;
                    }
                    try {
                        const LEASE = await HOSTS.get(ROUTE.instanceId).port.reserve(ROUTE.channelId);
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
                        const LEASE = await HOST.port.reserve(CHANNEL_ID);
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
                if (PREVIOUS_HOST?.accepting && PREVIOUS_HOST.port.reserveIfReset) {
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
                    .filter(({ port, count, accepting }) => accepting && count < port.maxChannels)
                    .map(({ port, count }) => ({
                        id: port.id,
                        channels: count,
                        maxChannels: port.maxChannels,
                    }));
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
                    const LEASE = await HOST.port.reserve(ROUTE.channelId);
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
            const CHANNEL = CHANNELS.get(channelId);
            if (!CHANNEL) {
                throw new Error('Channel unavailable');
            }
            return CHANNEL.seats.reserve();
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
