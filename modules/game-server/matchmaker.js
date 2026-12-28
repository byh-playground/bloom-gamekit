// One writer owns a waiting pool. This core never handles game traffic.
const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
const FRAME_LIMIT = 2048;
const BACKLOG_LIMIT = 256 * 1024;
const PACKET_LIMIT = 8;

export function createOneToOneMatchmaker(...args) {
    return new OneToOneMatchmaker().open(...args);
}
class OneToOneMatchmaker {
    #maxConnections;
    #joinMs;
    #waitMs;
    #acceptMs;
    #allowed;
    #clients;
    #queues;
    #closed;
    open({ games, maxConnections = 256, joinMs = 5_000, waitMs = 90_000, acceptMs = 5_000 } = {}) {
        const OWNER = this;
        this.#maxConnections = maxConnections;
        this.#joinMs = joinMs;
        this.#waitMs = waitMs;
        this.#acceptMs = acceptMs;

        if (
            !Array.isArray(games) ||
            games.length === 0 ||
            games.some((code) => typeof code !== 'string' || !KEY_PATTERN.test(code)) ||
            ![this.#maxConnections, this.#joinMs, this.#waitMs, this.#acceptMs].every(
                (value) => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647,
            )
        ) {
            throw new TypeError('Invalid 1:1 matchmaking options');
        }
        this.#allowed = new Set(games);
        this.#clients = new Set();
        this.#queues = new Map();
        this.#closed = false;

        return {
            get size() {
                return OWNER.#clients.size;
            },
            hasWaiting: this.#hasWaiting,
            connect: this.#connect,
            close: this.#close,
        };
    }
    #send(client, frame) {
        try {
            if (client.socket.readyState !== 1 || client.socket.bufferedAmount > BACKLOG_LIMIT) {
                return false;
            }
            client.socket.send(JSON.stringify(frame));
            return true;
        } catch {
            return false;
        }
    }
    #remove(client) {
        this.#clients.delete(client);
        clearTimeout(client.timer);
        const QUEUE = this.#queues.get(client.key);
        QUEUE?.delete(client);
        if (QUEUE?.size === 0) {
            this.#queues.delete(client.key);
        }
        client.socket.removeEventListener('message', client.onMessage);
        client.socket.removeEventListener('close', client.onClose);
        client.socket.removeEventListener('error', client.onClose);
    }
    #end(client, result) {
        if (!this.#clients.has(client)) {
            return;
        }
        const OTHER = client.peer?.other;
        this.#remove(client);
        if (result !== 'complete') {
            this.#send(client, { type: 'ended', reason: result });
        }
        try {
            client.socket.close(1000, result);
        } catch {
            // Socket is already gone.
        }
        if (OTHER && this.#clients.has(OTHER)) {
            this.#end(OTHER, result === 'complete' ? 'complete' : 'peer-left');
        }
    }
    #deadline(client, ms, reason) {
        clearTimeout(client.timer);
        client.timer = setTimeout(() => this.#end(client, reason), ms);
    }
    #queueKey({ gameCode, version, mode = 'default' }) {
        if (
            !this.#allowed.has(gameCode) ||
            typeof version !== 'string' ||
            !version.trim() ||
            version.length > 64 ||
            typeof mode !== 'string' ||
            !KEY_PATTERN.test(mode)
        ) {
            return null;
        }
        return JSON.stringify([gameCode, version, mode]);
    }
    #queue(client, frame) {
        const KEY = this.#queueKey(frame);
        if (!KEY) {
            this.#end(client, 'invalid-queue');
            return;
        }
        client.key = KEY;
        let waiting = this.#queues.get(KEY);
        if (!waiting) {
            waiting = new Set();
            this.#queues.set(KEY, waiting);
        }
        for (const CANDIDATE of waiting) {
            if (CANDIDATE.socket.readyState !== 1) {
                this.#remove(CANDIDATE);
                continue;
            }
            if (CANDIDATE.playerId != null && CANDIDATE.playerId === client.playerId) {
                this.#end(client, 'duplicate-player');
                return;
            }
            waiting.delete(CANDIDATE);
            if (waiting.size === 0) {
                this.#queues.delete(KEY);
            }
            const MATCH_ID = crypto.randomUUID();
            const ROOM_CODE = String(crypto.getRandomValues(new Uint32Array(1))[0] % 10_000).padStart(4, '0');
            const INVITE = { matchId: MATCH_ID, roomCode: ROOM_CODE, namespace: `${frame.gameCode}:match:${MATCH_ID}` };
            CANDIDATE.peer = { other: client, role: 'host', invite: INVITE };
            client.peer = { other: CANDIDATE, role: 'join', invite: INVITE };
            for (const MEMBER of [CANDIDATE, client]) {
                this.#deadline(MEMBER, this.#acceptMs, 'accept-timeout');
                if (
                    !this.#send(MEMBER, {
                        type: 'matched',
                        ...INVITE,
                        role: MEMBER.peer.role,
                    })
                ) {
                    this.#end(MEMBER, 'peer-left');
                    return;
                }
            }
            return;
        }
        this.#queues.set(KEY, waiting);
        waiting.add(client);
        this.#deadline(client, this.#waitMs, 'queue-timeout');
        if (!this.#send(client, { type: 'queued' })) {
            this.#end(client, 'queue-closed');
        }
    }
    #receive(client, data) {
        if (!this.#clients.has(client)) {
            return;
        }
        if (typeof data !== 'string' || data.length > FRAME_LIMIT || ++client.packets > PACKET_LIMIT) {
            this.#end(client, 'invalid-frame');
            return;
        }
        let frame;
        try {
            frame = JSON.parse(data);
        } catch {
            this.#end(client, 'invalid-frame');
            return;
        }
        if (frame?.type === 'cancel') {
            this.#end(client, 'cancelled');
        } else if (!client.key && frame?.type === 'join') {
            this.#queue(client, frame);
        } else if (client.peer && frame?.type === 'accept' && frame.matchId === client.peer.invite.matchId) {
            client.ready = true;
            if (client.peer.other.ready) {
                const OTHER = client.peer.other;
                if (client.socket.readyState !== 1 || OTHER.socket.readyState !== 1) {
                    this.#end(client, 'peer-left');
                    return;
                }
                for (const MEMBER of [OTHER, client]) {
                    if (!this.#send(MEMBER, { type: 'start', matchId: MEMBER.peer.invite.matchId })) {
                        this.#end(MEMBER, 'peer-left');
                        return;
                    }
                }
                this.#end(client, 'complete');
            }
        } else {
            this.#end(client, 'invalid-frame');
        }
    }
    #hasWaiting = (queue) => {
        const KEY = this.#queueKey(queue);
        if (!KEY) {
            return null;
        }
        for (const CLIENT of this.#queues.get(KEY) ?? []) {
            if (CLIENT.socket.readyState === 1) {
                return true;
            }
        }
        return false;
    };
    #connect = (socket, { playerId } = {}) => {
        if (this.#closed || this.#clients.size >= this.#maxConnections) {
            this.#send({ socket }, { type: 'ended', reason: 'busy' });
            socket.close(1000, 'busy');
            return false;
        }
        const CLIENT = { socket, playerId, packets: 0 };
        CLIENT.onMessage = (event) => this.#receive(CLIENT, event.data);
        CLIENT.onClose = () => this.#end(CLIENT, 'queue-closed');
        this.#clients.add(CLIENT);
        socket.addEventListener('message', CLIENT.onMessage);
        socket.addEventListener('close', CLIENT.onClose);
        socket.addEventListener('error', CLIENT.onClose);
        this.#deadline(CLIENT, this.#joinMs, 'join-timeout');
        return true;
    };
    #close = () => {
        this.#closed = true;
        for (const CLIENT of this.#clients) {
            this.#end(CLIENT, 'server-closed');
        }
    };
}
