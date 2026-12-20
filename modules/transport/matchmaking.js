import { createNostrRoom } from './room.js';

const DEFAULT_MODE = 'default';

/** Read the same queue without joining it or exposing a player profile. */
export async function checkOneToOneQueue({
    url,
    gameCode,
    version,
    mode = DEFAULT_MODE,
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = 5000,
}) {
    const ENDPOINT = new URL(url);
    if (
        !['ws:', 'wss:'].includes(ENDPOINT.protocol) ||
        ENDPOINT.username ||
        ENDPOINT.password ||
        typeof fetchImpl !== 'function' ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs <= 0 ||
        timeoutMs > 2_147_483_647
    ) {
        throw new TypeError('Invalid matchmaking queue probe');
    }
    ENDPOINT.protocol = ENDPOINT.protocol === 'wss:' ? 'https:' : 'http:';
    ENDPOINT.pathname = ENDPOINT.pathname.replace(/\/$/u, '') + '/status';
    ENDPOINT.search = new URLSearchParams({ gameCode, version, mode }).toString();
    ENDPOINT.hash = '';
    signal?.throwIfAborted();
    const TIMEOUT = AbortSignal.timeout(timeoutMs);
    try {
        const RESPONSE = await fetchImpl(ENDPOINT.href, {
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
            signal: signal ? AbortSignal.any([signal, TIMEOUT]) : TIMEOUT,
        });
        if (RESPONSE.ok) {
            const { waiting: WAITING } = await RESPONSE.json();
            signal?.throwIfAborted();
            if (typeof WAITING === 'boolean') {
                return WAITING ? 'waiting' : 'empty';
            }
        }
    } catch {
        // A failed probe is not evidence that no one is waiting.
    }
    signal?.throwIfAborted();
    return 'unknown';
}

// Matchmaking only assigns an invite. The existing room owns signaling and WebRTC.
export function findOneToOneRoom({
    url,
    gameCode,
    version,
    mode = DEFAULT_MODE,
    WebSocketImpl: webSocketImpl = globalThis.WebSocket,
    signal,
    waitTimeoutMs = 100_000,
    onQueued,
}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(Object.assign(new Error('Matchmaking cancelled'), { code: 'cancelled' }));
            return;
        }
        const SOCKET = new webSocketImpl(url);
        let assignment;
        let closed = false;
        const TIMER = setTimeout(() => stop('client-timeout'), waitTimeoutMs);

        function send(frame) {
            try {
                SOCKET.send(JSON.stringify(frame));
            } catch {
                stop('connection-closed');
            }
        }
        function stop(reason, result) {
            if (closed) {
                return;
            }
            closed = true;
            clearTimeout(TIMER);
            signal?.removeEventListener('abort', abort);
            if (result) {
                resolve(result);
            } else {
                reject(Object.assign(new Error(`Matchmaking ended: ${reason}`), { code: reason }));
            }
            if (SOCKET.readyState < 2) {
                SOCKET.close();
            }
        }
        function abort() {
            if (SOCKET.readyState === 1) {
                send({ type: 'cancel' });
            }
            stop('cancelled');
        }

        signal?.addEventListener('abort', abort, { once: true });
        SOCKET.addEventListener('open', () => send({ type: 'join', gameCode, version, mode }));
        SOCKET.addEventListener('error', () => stop('unavailable'));
        SOCKET.addEventListener('close', () => stop('connection-closed'));
        SOCKET.addEventListener('message', (event) => {
            if (closed || typeof event.data !== 'string' || event.data.length > 2048) {
                return;
            }
            let frame;
            try {
                frame = JSON.parse(event.data);
            } catch {
                stop('invalid-response');
                return;
            }
            if (frame?.type === 'queued' && !assignment) {
                try {
                    onQueued?.();
                } catch {
                    // Observer only.
                }
            } else if (
                frame?.type === 'matched' &&
                !assignment &&
                typeof frame.matchId === 'string' &&
                frame.matchId.length > 0 &&
                typeof frame.roomCode === 'string' &&
                /^[0-9]{4}$/.test(frame.roomCode) &&
                typeof frame.namespace === 'string' &&
                frame.namespace === `${gameCode}:match:${frame.matchId}` &&
                ['host', 'join'].includes(frame.role)
            ) {
                assignment = {
                    matchId: frame.matchId,
                    namespace: frame.namespace,
                    room: frame.roomCode,
                    role: frame.role,
                    version,
                };
                send({ type: 'accept', matchId: frame.matchId });
            } else if (
                frame?.type === 'start' &&
                assignment &&
                frame.matchId === assignment.matchId
            ) {
                stop(null, assignment);
            } else if (frame?.type === 'ended') {
                stop(frame.reason);
            } else {
                stop('invalid-response');
            }
        });
    });
}

export async function connectOneToOneMatch(options) {
    const { matchId: MATCH_ID, ...INVITE } = await findOneToOneRoom(options);
    const ROOM = await createNostrRoom({
        ...options.roomOptions,
        ...INVITE,
        signal: options.signal,
    });
    return { matchId: MATCH_ID, room: ROOM };
}
