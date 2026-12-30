import { integer } from '../deterministic/utilities.js';

// Divide the public code space among possible human counts. These short
// codes are discovery hints only, never credentials or room guarantees.
class GroupInvite {
    static resolve({ capacity, playerCount, room }) {
        integer(capacity, 'capacity', 2, 8);
        const SIZES = capacity - 1;
        if (room !== undefined) {
            if (playerCount !== undefined || typeof room !== 'string' || !/^\d{4}$/.test(room)) {
                throw new TypeError('Expected only a four-digit group code');
            }
            return { role: 'join', room, playerCount: 1 + Math.ceil(((Number(room) + 1) * SIZES) / 10000) };
        }
        integer(playerCount, 'playerCount', 2, capacity);
        const FIRST = Math.floor((10000 * (playerCount - 2)) / SIZES);
        const WIDTH = Math.floor((10000 * (playerCount - 1)) / SIZES) - FIRST;
        const SAMPLE = new Uint16Array(1);
        do {
            globalThis.crypto.getRandomValues(SAMPLE);
        } while (SAMPLE[0] >= 65536 - (65536 % WIDTH));
        return { role: 'host', room: String(FIRST + (SAMPLE[0] % WIDTH)).padStart(4, '0'), playerCount };
    }
}

const GROUP_INVITE = GroupInvite.resolve;
export { GROUP_INVITE as groupInvite };

/** Exchange a queue ticket for an invitation only. The caller owns the subsequent room. */
export async function findGroupRoom(...args) {
    return new GroupRequest().open(...args);
}

class GroupRequest {
    #socket;
    #signal;
    #gameCode;
    #observer;
    #resolve;
    #reject;
    #timer;
    #waiting;
    #soloTicket;
    #assignment;
    #closed = false;

    open({
        url,
        gameCode,
        version,
        mode = 'default',
        signal,
        onWaiting,
        WebSocketImpl: webSocketImpl = globalThis.WebSocket,
        waitTimeoutMs = 100_000,
    }) {
        integer(waitTimeoutMs, 'waitTimeoutMs', 1, 2147483647);
        this.#gameCode = gameCode;
        this.#signal = signal;
        this.#observer = onWaiting;
        return new Promise((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
            if (signal?.aborted) {
                this.#stop('cancelled');
                return;
            }
            this.#socket = new webSocketImpl(url);
            this.#timer = setTimeout(() => this.#stop('client-timeout'), waitTimeoutMs);
            signal?.addEventListener('abort', this.#abort, { once: true });
            this.#socket.addEventListener('open', () => this.#send({ type: 'join', gameCode, version, mode }));
            this.#socket.addEventListener('message', this.#receive);
            this.#socket.addEventListener('error', () => this.#stop('unavailable'));
            this.#socket.addEventListener('close', () => this.#stop('connection-closed'));
        });
    }

    #abort = () => {
        if (this.#socket.readyState === 1) {
            this.#send({ type: 'cancel' });
        }
        this.#stop('cancelled');
    };

    #stop(reason, result) {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        clearTimeout(this.#timer);
        this.#signal?.removeEventListener('abort', this.#abort);
        if (this.#socket?.readyState < 2) {
            this.#socket.close();
        }
        if (reason) {
            this.#reject(Object.assign(new Error('Matchmaking ended: ' + reason), { code: reason }));
        } else {
            this.#resolve(result);
        }
    }

    #send(packet) {
        if (this.#closed) {
            return false;
        }
        try {
            this.#socket.send(JSON.stringify(packet));
            return true;
        } catch {
            this.#stop('connection-closed');
            return false;
        }
    }

    #notify(value) {
        try {
            (0, this.#observer)?.(value);
        } catch {
            // Rendering the queue is optional and cannot block admission.
        }
    }

    #queue(frame) {
        const { count: COUNT, capacity: CAPACITY, leader: LEADER, canFill: CAN_FILL, ticket: TICKET } = frame;
        if (
            !Number.isInteger(COUNT) ||
            COUNT < 1 ||
            COUNT >= CAPACITY ||
            typeof LEADER !== 'boolean' ||
            typeof CAN_FILL !== 'boolean' ||
            (CAN_FILL && !LEADER) ||
            typeof TICKET !== 'string' ||
            !TICKET
        ) {
            this.#stop('invalid-response');
            return;
        }
        this.#assignment = null;
        this.#soloTicket = null;
        this.#waiting = frame;
        this.#notify({
            count: COUNT,
            capacity: CAPACITY,
            leader: LEADER,
            canFill: CAN_FILL,
            fill: () => {
                if (this.#closed || !CAN_FILL || this.#waiting !== frame) {
                    return false;
                }
                this.#waiting = null;
                if (COUNT === 1) {
                    this.#soloTicket = TICKET;
                }
                return this.#send({ type: 'fill', ticket: TICKET });
            },
        });
    }

    #match(frame) {
        const {
            matchId: ID,
            namespace: NAMESPACE,
            roomCode: ROOM,
            role: ROLE,
            playerCount: PLAYERS,
            capacity: CAPACITY,
            countdownMs: COUNTDOWN,
        } = frame;
        if (
            typeof ID !== 'string' ||
            !ID ||
            NAMESPACE !== this.#gameCode + ':group:' + ID ||
            typeof ROOM !== 'string' ||
            !/^\d{4}$/.test(ROOM) ||
            !['host', 'join'].includes(ROLE) ||
            !Number.isInteger(PLAYERS) ||
            PLAYERS < 2 ||
            PLAYERS > CAPACITY ||
            !Number.isSafeInteger(COUNTDOWN) ||
            COUNTDOWN < 0 ||
            COUNTDOWN > 2147483647
        ) {
            this.#stop('invalid-response');
            return;
        }
        this.#waiting = null;
        this.#soloTicket = null;
        this.#assignment = {
            matchId: ID,
            namespace: NAMESPACE,
            room: ROOM,
            role: ROLE,
            playerCount: PLAYERS,
            capacity: CAPACITY,
            countdownMs: COUNTDOWN,
        };
        this.#notify(null);
        this.#send({ type: 'accept', matchId: ID });
    }

    #receive = ({ data }) => {
        if (this.#closed) {
            return;
        }
        let frame;
        try {
            frame = typeof data === 'string' && data.length <= 2048 && JSON.parse(data);
        } catch {
            this.#stop('invalid-response');
            return;
        }
        if (frame?.type === 'ended' && typeof frame.reason === 'string' && frame.reason) {
            this.#stop(frame.reason);
        } else if (frame?.type === 'solo' && this.#soloTicket && frame.ticket === this.#soloTicket) {
            this.#notify(null);
            this.#stop(null, null);
        } else if (frame?.type === 'start' && this.#assignment && frame.matchId === this.#assignment.matchId) {
            this.#stop(null, this.#assignment);
        } else if (!Number.isInteger(frame?.capacity) || frame.capacity < 2 || frame.capacity > 8) {
            this.#stop('invalid-response');
        } else if (frame.type === 'waiting') {
            this.#queue(frame);
        } else if (frame.type === 'matched') {
            this.#match(frame);
        } else {
            this.#stop('invalid-response');
        }
    };
}
