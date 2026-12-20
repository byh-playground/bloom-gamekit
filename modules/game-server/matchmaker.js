// One writer owns a waiting pool. This core never handles game traffic.
const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
const FRAME_LIMIT = 2048;
const BACKLOG_LIMIT = 256 * 1024;
const PACKET_LIMIT = 8;

export function createOneToOneMatchmaker({
    games,
    maxConnections = 256,
    joinMs = 5_000,
    waitMs = 90_000,
    acceptMs = 5_000,
} = {}) {
    if (
        !Array.isArray(games) ||
        games.length === 0 ||
        games.some((code) => typeof code !== 'string' || !KEY_PATTERN.test(code)) ||
        ![maxConnections, joinMs, waitMs, acceptMs].every(
            (value) => Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647,
        )
    ) {
        throw new TypeError('Invalid 1:1 matchmaking options');
    }
    const ALLOWED = new Set(games);
    const CLIENTS = new Set();
    const QUEUES = new Map();
    let closed = false;

    function send(client, frame) {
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

    function remove(client) {
        CLIENTS.delete(client);
        clearTimeout(client.timer);
        const QUEUE = QUEUES.get(client.key);
        QUEUE?.delete(client);
        if (QUEUE?.size === 0) {
            QUEUES.delete(client.key);
        }
        client.socket.removeEventListener('message', client.onMessage);
        client.socket.removeEventListener('close', client.onClose);
        client.socket.removeEventListener('error', client.onClose);
    }

    function end(client, result) {
        if (!CLIENTS.has(client)) {
            return;
        }
        const OTHER = client.peer?.other;
        remove(client);
        if (result !== 'complete') {
            send(client, { type: 'ended', reason: result });
        }
        try {
            client.socket.close(1000, result);
        } catch {
            // Socket is already gone.
        }
        if (OTHER && CLIENTS.has(OTHER)) {
            end(OTHER, result === 'complete' ? 'complete' : 'peer-left');
        }
    }

    function deadline(client, ms, reason) {
        clearTimeout(client.timer);
        client.timer = setTimeout(() => end(client, reason), ms);
    }

    function queueKey({ gameCode, version, mode = 'default' }) {
        if (
            !ALLOWED.has(gameCode) ||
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

    function queue(client, frame) {
        const KEY = queueKey(frame);
        if (!KEY) {
            end(client, 'invalid-queue');
            return;
        }
        client.key = KEY;
        let waiting = QUEUES.get(KEY);
        if (!waiting) {
            waiting = new Set();
            QUEUES.set(KEY, waiting);
        }
        for (const CANDIDATE of waiting) {
            if (CANDIDATE.socket.readyState !== 1) {
                remove(CANDIDATE);
                continue;
            }
            if (CANDIDATE.playerId != null && CANDIDATE.playerId === client.playerId) {
                end(client, 'duplicate-player');
                return;
            }
            waiting.delete(CANDIDATE);
            if (waiting.size === 0) {
                QUEUES.delete(KEY);
            }
            const MATCH_ID = crypto.randomUUID();
            const ROOM_CODE = String(
                crypto.getRandomValues(new Uint32Array(1))[0] % 10_000,
            ).padStart(4, '0');
            const INVITE = {
                matchId: MATCH_ID,
                roomCode: ROOM_CODE,
                namespace: `${frame.gameCode}:match:${MATCH_ID}`,
            };
            CANDIDATE.peer = { other: client, role: 'host', invite: INVITE };
            client.peer = { other: CANDIDATE, role: 'join', invite: INVITE };
            for (const MEMBER of [CANDIDATE, client]) {
                deadline(MEMBER, acceptMs, 'accept-timeout');
                if (
                    !send(MEMBER, {
                        type: 'matched',
                        ...INVITE,
                        role: MEMBER.peer.role,
                    })
                ) {
                    end(MEMBER, 'peer-left');
                    return;
                }
            }
            return;
        }
        QUEUES.set(KEY, waiting);
        waiting.add(client);
        deadline(client, waitMs, 'queue-timeout');
        if (!send(client, { type: 'queued' })) {
            end(client, 'queue-closed');
        }
    }

    function receive(client, data) {
        if (!CLIENTS.has(client)) {
            return;
        }
        if (
            typeof data !== 'string' ||
            data.length > FRAME_LIMIT ||
            ++client.packets > PACKET_LIMIT
        ) {
            end(client, 'invalid-frame');
            return;
        }
        let frame;
        try {
            frame = JSON.parse(data);
        } catch {
            end(client, 'invalid-frame');
            return;
        }
        if (frame?.type === 'cancel') {
            end(client, 'cancelled');
        } else if (!client.key && frame?.type === 'join') {
            queue(client, frame);
        } else if (
            client.peer &&
            frame?.type === 'accept' &&
            frame.matchId === client.peer.invite.matchId
        ) {
            client.ready = true;
            if (client.peer.other.ready) {
                const OTHER = client.peer.other;
                if (client.socket.readyState !== 1 || OTHER.socket.readyState !== 1) {
                    end(client, 'peer-left');
                    return;
                }
                for (const MEMBER of [OTHER, client]) {
                    if (!send(MEMBER, { type: 'start', matchId: MEMBER.peer.invite.matchId })) {
                        end(MEMBER, 'peer-left');
                        return;
                    }
                }
                end(client, 'complete');
            }
        } else {
            end(client, 'invalid-frame');
        }
    }

    return {
        get size() {
            return CLIENTS.size;
        },
        hasWaiting(queue) {
            const KEY = queueKey(queue);
            if (!KEY) {
                return null;
            }
            for (const CLIENT of QUEUES.get(KEY) ?? []) {
                if (CLIENT.socket.readyState === 1) {
                    return true;
                }
            }
            return false;
        },
        connect(socket, { playerId } = {}) {
            if (closed || CLIENTS.size >= maxConnections) {
                send({ socket }, { type: 'ended', reason: 'busy' });
                socket.close(1000, 'busy');
                return false;
            }
            const CLIENT = { socket, playerId, packets: 0 };
            CLIENT.onMessage = (event) => receive(CLIENT, event.data);
            CLIENT.onClose = () => end(CLIENT, 'queue-closed');
            CLIENTS.add(CLIENT);
            socket.addEventListener('message', CLIENT.onMessage);
            socket.addEventListener('close', CLIENT.onClose);
            socket.addEventListener('error', CLIENT.onClose);
            deadline(CLIENT, joinMs, 'join-timeout');
            return true;
        },
        close() {
            closed = true;
            for (const CLIENT of CLIENTS) {
                end(CLIENT, 'server-closed');
            }
        },
    };
}
