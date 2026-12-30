// A single writer owns each game/version/mode queue. Only the server profile
// decides which lineups can start. A vacant seat has an ID, never a socket.

const KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
class Profiles {
    static key(value) {
        return typeof value === 'string' && KEY.test(value);
    }
    static positive(value) {
        return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
    }
    #rules = new Map();
    constructor(profiles) {
        if (!Array.isArray(profiles) || !profiles.length) {
            throw new TypeError('Missing matchmaking profiles');
        }
        for (const PROFILE of profiles) {
            this.#add(PROFILE);
        }
    }
    #add({ gameCode, mode = 'default', capacity, minHumans = capacity, allowBotFill = false, countdownMs = 5000 }) {
        if (
            !Profiles.key(gameCode) ||
            !Profiles.key(mode) ||
            !Profiles.positive(capacity) ||
            capacity < 2 ||
            capacity > 8 ||
            !Profiles.positive(minHumans) ||
            minHumans > capacity ||
            typeof allowBotFill !== 'boolean' ||
            !(countdownMs === 0 || Profiles.positive(countdownMs))
        ) {
            throw new TypeError('Invalid group matchmaking profile');
        }
        const ID = gameCode + ':' + mode;
        if (this.#rules.has(ID)) {
            throw new TypeError('Duplicate group matchmaking profile');
        }
        this.#rules.set(ID, { gameCode, capacity, minHumans, allowBotFill, countdownMs });
    }
    lookup({ gameCode, mode = 'default', version }) {
        if (
            !Profiles.key(gameCode) ||
            !Profiles.key(mode) ||
            typeof version !== 'string' ||
            !version.trim() ||
            version.length > 128
        ) {
            return null;
        }
        const RULE = this.#rules.get(gameCode + ':' + mode);
        return RULE && { rule: RULE, key: JSON.stringify([gameCode, version, mode]) };
    }
}

// The matching socket closes after delivery. Discovery, SDP and ICE use
// the same independent invitation channel as a manually shared code.
class Invitation {
    #timer;
    #accepted = new Set();
    #done;
    constructor(members, timeout, done) {
        this.members = members;
        this.matchId = crypto.randomUUID();
        this.#done = done;
        const RULE = members[0].rule;
        this.invite = {
            type: 'matched',
            matchId: this.matchId,
            roomCode: String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0'),
            namespace: RULE.gameCode + ':group:' + this.matchId,
            playerCount: members.length,
            capacity: RULE.capacity,
            countdownMs: RULE.countdownMs,
        };
        this.#timer = setTimeout(
            () =>
                done(
                    this,
                    'accept-timeout',
                    members.filter((c) => !this.#accepted.has(c)),
                ),
            timeout,
        );
    }
    cancel() {
        clearTimeout(this.#timer);
    }
    accept(client) {
        this.#accepted.add(client);
        if (this.#accepted.size === this.members.length) {
            this.#done(this, 'start', []);
        }
    }
}

class GroupMatchmaker {
    #clients = new Set();
    #queues = new Map();
    #profiles;
    #max;
    #join;
    #wait;
    #accept;
    #closed = false;
    constructor({ profiles, maxConnections = 256, joinMs = 5000, waitMs = 90000, acceptMs = 5000 }) {
        this.#profiles = new Profiles(profiles);
        if (![maxConnections, joinMs, waitMs, acceptMs].every(Profiles.positive)) {
            throw new TypeError('Invalid matchmaking limits');
        }
        this.#max = maxConnections;
        this.#join = joinMs;
        this.#wait = waitMs;
        this.#accept = acceptMs;
    }
    get size() {
        return this.#clients.size;
    }
    status(query) {
        const ENTRY = this.#profiles.lookup(query);
        if (!ENTRY) {
            return null;
        }
        const COUNT = this.#waiting(ENTRY.key).length;
        return { waiting: COUNT > 0, count: COUNT, capacity: ENTRY.rule.capacity };
    }
    #waiting(key) {
        return [...(this.#queues.get(key) ?? [])].filter((c) => !c.group && c.socket.readyState === 1);
    }
    #remove(client, reason) {
        if (!this.#clients.delete(client)) {
            return;
        }
        clearTimeout(client.timer);
        const QUEUE = this.#queues.get(client.key);
        QUEUE?.delete(client);
        if (QUEUE?.size === 0) {
            this.#queues.delete(client.key);
        }
        const SOCKET = client.socket;
        SOCKET.removeEventListener('message', client.receive);
        SOCKET.removeEventListener('error', client.leave);
        SOCKET.removeEventListener('close', client.leave);
        if (reason) {
            client.send({ type: 'ended', reason });
        }
        if (SOCKET.readyState === 1) {
            SOCKET.close(1000, reason ?? 'complete');
        }
    }
    #end(client, reason) {
        if (!this.#clients.has(client)) {
            return;
        }
        if (client.group) {
            this.#finish(client.group, reason, [client]);
        } else {
            this.#remove(client, reason);
            this.#pack(client.key);
        }
    }
    #finish = (group, reason, removed) => {
        group.cancel();
        const MEMBERS = group.members;
        if (MEMBERS[0].group !== group) {
            return;
        }
        const LOST = MEMBERS.filter((c) => c.socket.readyState !== 1);
        const START = reason === 'start' && !LOST.length;
        for (const MEMBER of MEMBERS) {
            MEMBER.group = null;
            if (START) {
                MEMBER.send({ type: 'start', matchId: group.matchId });
                this.#remove(MEMBER);
            } else if (removed.includes(MEMBER) || LOST.includes(MEMBER)) {
                this.#remove(MEMBER, reason);
            }
        }
        if (!START) {
            this.#pack(MEMBERS[0].key);
        }
    };
    #admit(members) {
        const GROUP = new Invitation(members, this.#accept, this.#finish);
        for (const MEMBER of members) {
            clearTimeout(MEMBER.timer);
            MEMBER.offer = null;
            MEMBER.group = GROUP;
            MEMBER.send({
                ...GROUP.invite,
                role: MEMBER === members[0] ? 'host' : 'join',
            });
        }
    }
    #canFill(client) {
        return (
            client.offer.members[0] === client &&
            client.rule.allowBotFill &&
            client.offer.members.length >= client.rule.minHumans
        );
    }
    #show(client) {
        const OFFER = client.offer;
        client.send({
            type: 'waiting',
            count: OFFER.members.length,
            capacity: client.rule.capacity,
            leader: OFFER.members[0] === client,
            ticket: OFFER.ticket,
            canFill: this.#canFill(client),
        });
    }
    #pack(key) {
        const WAITING = this.#waiting(key);
        if (!WAITING.length) {
            return;
        }
        const CAPACITY = WAITING[0].rule.capacity;
        while (WAITING.length >= CAPACITY) {
            this.#admit(WAITING.splice(0, CAPACITY));
        }
        const PREVIOUS = WAITING[0]?.offer?.members;
        if (!WAITING.length || (PREVIOUS?.length === WAITING.length && WAITING.every((c, i) => c === PREVIOUS[i]))) {
            return;
        }
        const OFFER = { members: WAITING, ticket: crypto.randomUUID() };
        for (const MEMBER of WAITING) {
            if (!MEMBER.offer) {
                MEMBER.timer = setTimeout(() => this.#end(MEMBER, 'queue-timeout'), this.#wait);
            }
            MEMBER.offer = OFFER;
            this.#show(MEMBER);
        }
    }
    #joinQueue(client, frame) {
        const ENTRY = this.#profiles.lookup(frame);
        if (!ENTRY) {
            this.#end(client, 'invalid-queue');
            return;
        }
        const QUEUE = this.#queues.get(ENTRY.key) ?? new Set();
        if (client.playerId != null && [...QUEUE].some((c) => c.playerId === client.playerId)) {
            this.#end(client, 'duplicate-player');
            return;
        }
        clearTimeout(client.timer);
        Object.assign(client, ENTRY);
        QUEUE.add(client);
        this.#queues.set(ENTRY.key, QUEUE);
        this.#pack(ENTRY.key);
    }
    #fill(client, ticket) {
        const MEMBERS = client.offer.members;
        if (MEMBERS.some((c) => c.socket.readyState !== 1)) {
            this.#pack(client.key);
        } else if (ticket !== client.offer.ticket || !this.#canFill(client)) {
            this.#show(client);
        } else if (MEMBERS.length === 1) {
            client.send({ type: 'solo', ticket });
            this.#remove(client);
        } else {
            this.#admit(MEMBERS);
        }
    }
    #receive(client, frame) {
        if (frame?.type === 'cancel') {
            this.#end(client, 'cancelled');
        } else if (!client.key) {
            if (frame?.type === 'join') {
                this.#joinQueue(client, frame);
            } else {
                this.#end(client, 'invalid-frame');
            }
        } else if (client.offer && frame?.type === 'fill') {
            this.#fill(client, frame.ticket);
        } else if (client.group && frame?.matchId === client.group.matchId) {
            if (frame.type === 'accept') {
                client.group.accept(client);
            } else {
                this.#end(client, 'invalid-frame');
            }
        }
    }
    connect(socket, { playerId } = {}) {
        if (this.#closed || this.size >= this.#max) {
            socket.close(1013, 'busy');
            return false;
        }
        const CLIENT = { socket, playerId };
        CLIENT.leave = () => this.#end(CLIENT, 'disconnected');
        CLIENT.send = (frame) => {
            try {
                if (socket.readyState === 1 && !(socket.bufferedAmount > 262144)) {
                    socket.send(JSON.stringify(frame));
                    return;
                }
            } catch {
                // Drop a failed transport after the current roster mutation.
            }
            queueMicrotask(CLIENT.leave);
        };
        let packets = 0;
        CLIENT.receive = ({ data }) => {
            if (typeof data !== 'string' || data.length > 2048 || ++packets > 64) {
                this.#end(CLIENT, 'invalid-frame');
                return;
            }
            let frame;
            try {
                frame = JSON.parse(data);
            } catch {
                this.#end(CLIENT, 'invalid-frame');
                return;
            }
            this.#receive(CLIENT, frame);
        };
        this.#clients.add(CLIENT);
        CLIENT.timer = setTimeout(() => this.#end(CLIENT, 'join-timeout'), this.#join);
        socket.addEventListener('message', CLIENT.receive);
        socket.addEventListener('error', CLIENT.leave);
        socket.addEventListener('close', CLIENT.leave);
        return true;
    }
    close() {
        this.#closed = true;
        for (const CLIENT of this.#clients) {
            CLIENT.group?.cancel();
            this.#remove(CLIENT, 'server-closed');
        }
    }
}

export function createGroupMatchmaker(options) {
    return new GroupMatchmaker(options);
}
