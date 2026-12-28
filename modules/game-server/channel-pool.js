class ChannelPool {
    // Slots live with the channel, not with its directory or WebSocket router.
    static createChannelSeats(options) {
        return createSeats(options);
    }

    static assertPartySize(size) {
        if (!Number.isSafeInteger(size) || size < 2) {
            throw new RangeError('A party must contain at least two players');
        }
    }

    static validSeatToken(value) {
        return typeof value === 'string' && value.length > 0 && value.length <= 512;
    }

    static assertSeatBoundary(roomId, epoch, cutoffAt) {
        if (
            !ChannelPool.validSeatToken(roomId) ||
            !Number.isSafeInteger(epoch) ||
            epoch < 0 ||
            !Number.isFinite(cutoffAt)
        ) {
            throw new RangeError('Invalid seat recovery boundary');
        }
    }

    static recoverSeatEntries(entries, capacity, cutoffAt, reconnectMs, reservationMs, restoredAt) {
        if (!Array.isArray(entries) || entries.length > capacity) {
            throw new RangeError('Invalid seat recovery occupancy');
        }
        const SEATS = new Map();
        for (const ROW of entries) {
            if (!Array.isArray(ROW) || ROW.length !== 4) {
                throw new RangeError('Invalid seat recovery record');
            }
            const [TICKET, PHASE, EXPIRY, CONNECTION] = ROW;
            if (!ChannelPool.validSeatToken(TICKET) || SEATS.has(TICKET)) {
                throw new RangeError('Invalid seat recovery ticket');
            }
            if (PHASE === 'active') {
                if (EXPIRY !== null || !ChannelPool.validSeatToken(CONNECTION)) {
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
                    (CONNECTION !== null && (PHASE !== 'held' || !ChannelPool.validSeatToken(CONNECTION)))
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
    static async restoreChannelSeats(raw, { roomId, epoch, nextEpoch, cutoffAt, sha256, options }) {
        ChannelPool.assertSeatBoundary(roomId, epoch, cutoffAt);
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
            ChannelPool.recoverSeatEntries(SNAPSHOT.entries, CAPACITY, cutoffAt, RECONNECT_MS, RESERVATION_MS, AT),
        );
    }
}
const CREATE_CHANNEL_SEATS = ChannelPool.createChannelSeats;
const RESTORE_CHANNEL_SEATS = ChannelPool.restoreChannelSeats;
export { CREATE_CHANNEL_SEATS as createChannelSeats, RESTORE_CHANNEL_SEATS as restoreChannelSeats };

function createSeats(options, ...args) {
    return new Seats().open(options, ...args);
}
class Seats {
    #capacity;
    #reservationMs;
    #reconnectMs;
    #now;
    #token;
    #seats;
    open(
        { capacity, reservationMs = 12_000, reconnectMs = 30_000, now = Date.now, token = () => crypto.randomUUID() },
        entries = [],
    ) {
        const OWNER = this;
        this.#capacity = capacity;
        this.#reservationMs = reservationMs;
        this.#reconnectMs = reconnectMs;
        this.#now = now;
        this.#token = token;

        if (
            !Number.isSafeInteger(this.#capacity) ||
            this.#capacity < 1 ||
            !Number.isFinite(this.#reservationMs) ||
            this.#reservationMs <= 0 ||
            !Number.isFinite(this.#reconnectMs) ||
            this.#reconnectMs < 0
        ) {
            throw new RangeError('Invalid channel seat options');
        }
        this.#seats = new Map(entries);

        return {
            /** Capture only a certified cutoff; contains bearer tickets and must stay in trusted RAM. */
            captureRecovery: this.#captureRecovery,
            get size() {
                OWNER.#sweep((0, OWNER.#now)());
                return OWNER.#seats.size;
            },
            reserve: this.#reserve,
            reserveParty: this.#reserveParty,
            cancelParty: this.#cancelParty,
            claim: this.#claim,
            tryResume: this.#tryResume,
            resume: this.#resume,
            disconnect: this.#disconnect,
            cancel: this.#cancel,
        };
    }
    #sweep(at) {
        for (const [KEY, SEAT] of this.#seats) {
            if (SEAT.expiresAt <= at) {
                this.#seats.delete(KEY);
            }
        }
    }
    #reserveParty = (size) => {
        ChannelPool.assertPartySize(size);
        const AT = (0, this.#now)();
        this.#sweep(AT);
        if (size > this.#capacity - this.#seats.size) {
            return null;
        }
        // Issue every ticket before publishing any seat. The issuer may throw or repeat a token.
        const TICKETS = new Set();
        for (let i = 0; i < size; i++) {
            const TICKET = (0, this.#token)();
            if (!ChannelPool.validSeatToken(TICKET) || this.#seats.has(TICKET) || TICKETS.has(TICKET)) {
                throw new Error('Invalid or duplicate seat ticket');
            }
            TICKETS.add(TICKET);
        }
        const EXPIRES_AT = AT + this.#reservationMs;
        for (const TICKET of TICKETS) {
            this.#seats.set(TICKET, { phase: 'reserved', expiresAt: EXPIRES_AT });
        }
        return { tickets: [...TICKETS], expiresAt: EXPIRES_AT };
    };
    #cancel = (ticket) => {
        return this.#seats.get(ticket)?.phase === 'reserved' && this.#seats.delete(ticket);
    };
    #activate(key) {
        const CONNECTION = (0, this.#token)();
        const RETIRED = this.#seats.get(key)?.retiredConnection;
        if (RETIRED !== undefined && RETIRED === CONNECTION) {
            throw new Error('Connection issuer reused a fenced connection token');
        }
        this.#seats.set(key, { phase: 'active', expiresAt: Infinity, connection: CONNECTION });
        return CONNECTION;
    }
    #tryResume = (ticket) => {
        this.#sweep((0, this.#now)());
        const SEAT = this.#seats.get(ticket);
        if (SEAT?.phase === 'active') {
            return { status: 'already-connected' };
        }
        if (SEAT?.phase !== 'held') {
            return { status: 'invalid-session' };
        }
        return { status: 'resumed', connection: this.#activate(ticket) };
    };
    #captureRecovery = ({ roomId, epoch }) => {
        const CUTOFF_AT = (0, this.#now)();
        ChannelPool.assertSeatBoundary(roomId, epoch, CUTOFF_AT);
        this.#sweep(CUTOFF_AT);
        return JSON.stringify({
            schema: 1,
            roomId,
            epoch,
            cutoffAt: CUTOFF_AT,
            capacity: this.#capacity,
            reservationMs: this.#reservationMs,
            reconnectMs: this.#reconnectMs,
            entries: [...this.#seats].map(([ticket, seat]) => [
                ticket,
                seat.phase,
                seat.phase === 'active' ? null : seat.expiresAt,
                seat.phase === 'active' ? seat.connection : (seat.retiredConnection ?? null),
            ]),
        });
    };
    #reserve = () => {
        const AT = (0, this.#now)();
        this.#sweep(AT);
        if (this.#seats.size >= this.#capacity) {
            return null;
        }
        const TICKET = (0, this.#token)();
        const EXPIRES_AT = AT + this.#reservationMs;
        this.#seats.set(TICKET, { phase: 'reserved', expiresAt: EXPIRES_AT });
        return { ticket: TICKET, expiresAt: EXPIRES_AT };
    };
    #cancelParty = (tickets) => {
        if (!Array.isArray(tickets)) {
            throw new TypeError('Expected a list of party tickets');
        }
        this.#sweep((0, this.#now)());
        let count = 0;
        for (const TICKET of tickets) {
            if (this.#cancel(TICKET)) {
                count++;
            }
        }
        return count;
    };
    #claim = (ticket) => {
        this.#sweep((0, this.#now)());
        return this.#seats.get(ticket)?.phase === 'reserved' ? { connection: this.#activate(ticket) } : null;
    };
    #resume = (ticket) => {
        const RESULT = this.#tryResume(ticket);
        return RESULT.status === 'resumed' ? { connection: RESULT.connection } : null;
    };
    #disconnect = (ticket, connection, { hold = true } = {}) => {
        const SEAT = this.#seats.get(ticket);
        if (SEAT?.phase !== 'active' || SEAT.connection !== connection) {
            return false;
        }
        if (!hold || !this.#reconnectMs) {
            this.#seats.delete(ticket);
        } else {
            this.#seats.set(ticket, { phase: 'held', expiresAt: (0, this.#now)() + this.#reconnectMs });
        }
        return true;
    };
}

// Exactly one writer per pool. Instance ports can be local or remote.
export function createChannelDirectory(options, ...args) {
    return new ChannelDirectory().open(options, ...args);
}
class ChannelDirectory {
    #nextChannelId;
    #selectInstance;
    #hosts;
    #channels;
    #limit;
    #pending;
    #opening;
    #ready;
    open({
        instances,
        maxChannels,
        mode = 'auto',
        nextChannelId = () => crypto.randomUUID(),
        placements = [],
        selectInstance = (candidates) => candidates[0]?.id,
    }) {
        this.#nextChannelId = nextChannelId;
        this.#selectInstance = selectInstance;

        if (
            !Array.isArray(instances) ||
            !Number.isSafeInteger(maxChannels) ||
            maxChannels < 1 ||
            !['single', 'auto'].includes(mode)
        ) {
            throw new TypeError('Invalid channel directory options');
        }
        this.#hosts = new Map();
        this.#channels = new Map();
        this.#limit = mode === 'single' ? 1 : maxChannels;

        for (const PORT of instances) {
            this.#register(PORT);
        }
        this.#pending = Promise.resolve();

        this.#opening = new Map();

        this.#ready = this.#serialized(async () => {
            if (placements.length > this.#limit) {
                throw new RangeError('Too many channel placements');
            }
            for (const { channelId: CHANNEL_ID, instanceId: INSTANCE_ID } of placements) {
                const HOST = this.#hosts.get(INSTANCE_ID);
                if (!HOST || HOST.count >= HOST.port.maxChannels) {
                    throw new RangeError('Instance placement is unavailable');
                }
                await this.#open(CHANNEL_ID, HOST);
            }
        });
        return {
            ready: this.#ready,
            registerInstance: this.#registerInstance,
            setAccepting: this.#setAccepting,
            assign: this.#assign,
            // Reconnect uses the original route, never ordinary assignment.
            route: this.#route,
            list: this.#list,
            retire: this.#retire,
        };
    }
    #register(port) {
        if (
            typeof port.id !== 'string' ||
            !port.id ||
            this.#hosts.has(port.id) ||
            !Number.isSafeInteger(port.maxChannels) ||
            port.maxChannels < 1 ||
            ['open', 'reserve', 'retire'].some((name) => typeof port[name] !== 'function') ||
            (port.reserveParty !== undefined && typeof port.reserveParty !== 'function') ||
            (port.reserveIfReset !== undefined && typeof port.reserveIfReset !== 'function')
        ) {
            throw new TypeError('Invalid channel instance');
        }
        this.#hosts.set(port.id, { port, count: 0, accepting: true });
    }
    #serialized(run) {
        const OPERATION = this.#pending.then(run);
        this.#pending = OPERATION.catch(() => {});
        return OPERATION;
    }
    async #open(id, host) {
        if (!id || this.#channels.has(id)) {
            throw new Error('Duplicate or missing channel ID');
        }
        if (!this.#opening.has(id)) {
            this.#opening.set(id, host);
            host.count++;
        } else if (this.#opening.get(id) !== host) {
            throw new Error('Channel already allocated');
        }
        await host.port.open(id);
        this.#opening.delete(id);
        const ROUTE = Object.freeze({ channelId: id, instanceId: host.port.id });
        this.#channels.set(id, ROUTE);
        return ROUTE;
    }
    #registerInstance = (port) => {
        return this.#serialized(async () => {
            await this.#ready;
            this.#register(port);
        });
    };
    #setAccepting = (instanceId, accepting) => {
        return this.#serialized(async () => {
            await this.#ready;
            const HOST = this.#hosts.get(instanceId);
            if (!HOST) {
                return false;
            }
            HOST.accepting = Boolean(accepting);
            return true;
        });
    };
    #assign = ({ previousChannelId, partySize } = {}) => {
        return this.#serialized(async () => {
            await this.#ready;
            const PARTY = partySize !== undefined;
            if (PARTY) {
                ChannelPool.assertPartySize(partySize);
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
                    !TICKETS.every(ChannelPool.validSeatToken) ||
                    !Number.isFinite(LEASE.expiresAt)
                ) {
                    throw new Error('Invalid party lease');
                }
                return { tickets: TICKETS, expiresAt: LEASE.expiresAt };
            }
            const PREVIOUS_ROUTE = this.#channels.get(previousChannelId);
            let unavailable = false;
            for (const ROUTE of this.#channels.values()) {
                if (ROUTE === PREVIOUS_ROUTE || !this.#hosts.get(ROUTE.instanceId).accepting) {
                    continue;
                }
                try {
                    const LEASE = await reserve(this.#hosts.get(ROUTE.instanceId).port, ROUTE.channelId);
                    if (LEASE) {
                        return { status: 'assigned', route: ROUTE, ...LEASE };
                    }
                } catch {
                    unavailable = true;
                }
            }
            for (const [CHANNEL_ID, HOST] of this.#opening) {
                if (CHANNEL_ID === previousChannelId || !HOST.accepting) {
                    continue;
                }
                try {
                    const ROUTE = await this.#open(CHANNEL_ID, HOST);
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
                ? this.#hosts.get(PREVIOUS_ROUTE.instanceId)
                : this.#opening.get(previousChannelId);
            if (!PARTY && PREVIOUS_HOST?.accepting && PREVIOUS_HOST.port.reserveIfReset) {
                try {
                    const ROUTE = PREVIOUS_ROUTE ?? (await this.#open(previousChannelId, PREVIOUS_HOST));
                    const LEASE = await PREVIOUS_HOST.port.reserveIfReset(ROUTE.channelId);
                    if (LEASE) {
                        return { status: 'assigned', route: ROUTE, ...LEASE };
                    }
                } catch {
                    unavailable = true;
                }
            }
            const CANDIDATES = [...this.#hosts.values()]
                .filter(
                    ({ port, count, accepting }) =>
                        accepting && count < port.maxChannels && (!PARTY || port.reserveParty),
                )
                .map(({ port, count }) => ({
                    id: port.id,
                    channels: count,
                    maxChannels: port.maxChannels,
                }));
            if (PARTY && !CANDIDATES.length && ![...this.#hosts.values()].some(({ port }) => port.reserveParty)) {
                return { status: 'unavailable' };
            }
            if (this.#channels.size + this.#opening.size >= this.#limit || !CANDIDATES.length) {
                return { status: unavailable ? 'unavailable' : 'full' };
            }
            const ID = (0, this.#selectInstance)(CANDIDATES);
            const HOST = CANDIDATES.some((candidate) => candidate.id === ID) && this.#hosts.get(ID);
            if (!HOST) {
                return { status: 'unavailable' };
            }
            try {
                const ROUTE = await this.#open((0, this.#nextChannelId)(), HOST);
                const LEASE = await reserve(HOST.port, ROUTE.channelId);
                return LEASE ? { status: 'assigned', route: ROUTE, ...LEASE } : { status: 'full' };
            } catch {
                return { status: 'unavailable' };
            }
        });
    };
    #route = (channelId) => {
        return this.#channels.get(channelId) ?? null;
    };
    #list = () => {
        return [...this.#channels.values()];
    };
    #retire = (channelId) => {
        return this.#serialized(async () => {
            await this.#ready;
            const ROUTE = this.#channels.get(channelId);
            if (!ROUTE) {
                return false;
            }
            const HOST = this.#hosts.get(ROUTE.instanceId);
            if (!(await HOST.port.retire(channelId))) {
                return false;
            }
            this.#channels.delete(channelId);
            HOST.count--;
            return true;
        });
    };
}

export function createMemoryChannelInstance(options, ...args) {
    return new MemoryChannelInstance().open(options, ...args);
}
class MemoryChannelInstance {
    #id;
    #maxChannels;
    #createChannel;
    #seatOptions;
    #channels;
    open({ id, maxChannels, createChannel, seatOptions }) {
        this.#id = id;
        this.#maxChannels = maxChannels;
        this.#createChannel = createChannel;
        this.#seatOptions = seatOptions;

        if (!Number.isSafeInteger(this.#maxChannels) || this.#maxChannels < 1) {
            throw new RangeError('Invalid instance capacity');
        }
        this.#channels = new Map();

        return {
            id: this.#id,
            maxChannels: this.#maxChannels,
            open: this.#open,
            get: this.#get,
            reserve: this.#reserve,
            reserveParty: this.#reserveParty,
            retire: this.#retire,
        };
    }
    #seatsOf(channelId) {
        const CHANNEL = this.#channels.get(channelId);
        if (!CHANNEL) {
            throw new Error('Channel unavailable');
        }
        return CHANNEL.seats;
    }
    #open = (channelId) => {
        if (this.#channels.has(channelId)) {
            return;
        }
        if (this.#channels.size >= this.#maxChannels) {
            throw new Error('Instance full');
        }
        const SEATS = ChannelPool.createChannelSeats(this.#seatOptions);
        this.#channels.set(channelId, { seats: SEATS, runtime: (0, this.#createChannel)(channelId) });
    };
    #get = (channelId) => {
        return this.#channels.get(channelId) ?? null;
    };
    #reserve = (channelId) => {
        return this.#seatsOf(channelId).reserve();
    };
    #reserveParty = (channelId, size) => {
        return this.#seatsOf(channelId).reserveParty(size);
    };
    #retire = (channelId) => {
        const CHANNEL = this.#channels.get(channelId);
        if (!CHANNEL) {
            return true;
        }
        if (CHANNEL.seats.size) {
            return false;
        }
        CHANNEL.runtime.close();
        this.#channels.delete(channelId);
        return true;
    };
}
