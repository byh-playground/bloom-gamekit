class Community {
    static randomPeerId() {
        const BYTES = globalThis.crypto.getRandomValues(new Uint8Array(32));
        return Array.from(BYTES, (byte) => byte.toString(16).padStart(2, '0')).join('');
    }
}

// The hall routes these envelopes to the other authenticated seat only. GameKit
// still owns peer identities, discovery, negotiation, version checks and recovery.
function hallSignaler(connection, options1, ...args) {
    return new HallSignaler().open(connection, options1, ...args);
}
class HallSignaler {
    #connection;
    #identity;
    #signal;
    #id;
    #listeners;
    #closed;
    #unsubscribe;
    open(connection, { identity, signal }) {
        this.#connection = connection;
        this.#identity = identity;
        this.#signal = signal;

        this.#signal.throwIfAborted();
        this.#connection.signal.throwIfAborted();
        this.#id = this.#identity?.id ?? Community.randomPeerId();
        this.#listeners = new Set();
        this.#closed = false;
        this.#unsubscribe = this.#connection.onSignal((packet) => {
            if (this.#closed || packet.from === this.#id || (packet.to !== '*' && packet.to !== this.#id)) {
                return;
            }
            for (const LISTENER of this.#listeners) {
                LISTENER(packet);
            }
        });

        this.#signal.addEventListener('abort', this.#close, { once: true });
        this.#connection.signal.addEventListener('abort', this.#close, { once: true });
        return {
            id: this.#id,
            close: this.#close,
            subscribe: this.#subscribe,
            send: this.#send,
        };
    }
    #close = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#unsubscribe();
        this.#listeners.clear();
        this.#signal.removeEventListener('abort', this.#close);
        this.#connection.signal.removeEventListener('abort', this.#close);
        this.#identity?.close();
    };
    #subscribe = (listener) => {
        if (this.#closed) {
            throw Error('Community signaling has ended');
        }
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
    #send = async (to, message) => {
        if (this.#closed || (await this.#connection.sendSignal({ from: this.#id, to, message })) === false) {
            throw Error('Community signal unavailable');
        }
    };
}

/** One private duel. Route negotiation through the authenticated pair, never a public queue. */
export function createCommunityDuel(connection, ...args) {
    return new CommunityDuel().open(connection, ...args);
}
class CommunityDuel {
    #connection;
    #party;
    #room;
    open(connection) {
        this.#connection = connection;

        this.#party = this.#connection?.party;
        if (
            this.#party?.size !== 2 ||
            ![0, 1].includes(this.#party.slot) ||
            typeof this.#party.key !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(this.#party.key) ||
            typeof this.#connection.sendSignal !== 'function' ||
            typeof this.#connection.onSignal !== 'function'
        ) {
            throw new TypeError('Expected a two-seat Community activation');
        }
        this.#connection.signal.throwIfAborted();
        // The 4-digit display code must not disclose the launch capability.
        this.#room = String(parseInt(this.#party.key.slice(0, 8), 16) % 10000).padStart(4, '0');
        return Object.freeze({
            role: this.#party.slot === 0 ? 'host' : 'join',
            room: this.#room,
            namespace: 'bloom-community',
            collisionCheckMs: 0,
            signalerFactory: this.#signalerFactory,
        });
    }
    #signalerFactory = (options) => hallSignaler(this.#connection, options);
}

const PEER_ID = /^[0-9a-f]{64}$/u;
const SIGNAL_TYPES = new Set(['presence', 'discover', 'offer', 'answer', 'ice', 'bye']);

// Keep the game connection scoped to the two seats at launch, not whichever
// seats happen to remain later. GameKit owns negotiation and gameplay.
export function createDuelRelay(roomId, key, participants, send, ...args) {
    return new DuelRelay().open(roomId, key, participants, send, ...args);
}
class DuelRelay {
    #roomId;
    #key;
    #send;
    #seats;
    #ids;
    open(roomId, key, participants, send) {
        this.#roomId = roomId;
        this.#key = key;
        this.#send = send;

        if (participants.length !== 2 || participants[0] === participants[1]) {
            throw new TypeError('Expected two distinct seats');
        }
        this.#seats = [...participants];
        this.#ids = new Map();
        return (member, frame) => {
            if (frame.roomId !== this.#roomId || frame.key !== this.#key || !frame.packet) {
                return;
            }
            const OTHER = this.#seats.find((seat) => seat !== member);
            if (!this.#seats.includes(member) || OTHER.socket?.readyState !== 1) {
                return;
            }
            const { from: FROM, to: TO, message: MESSAGE } = frame.packet;
            if (
                typeof FROM !== 'string' ||
                !PEER_ID.test(FROM) ||
                typeof TO !== 'string' ||
                (TO !== '*' && !PEER_ID.test(TO)) ||
                (!SIGNAL_TYPES.has(MESSAGE?.type) &&
                    !(
                        MESSAGE?.type === 'group' &&
                        MESSAGE.mode === 'dynamic' &&
                        MESSAGE.version === 1 &&
                        typeof MESSAGE.op === 'string'
                    )) ||
                FROM === TO ||
                (this.#ids.has(member) && this.#ids.get(member) !== FROM) ||
                this.#ids.get(OTHER) === FROM ||
                (TO !== '*' && this.#ids.get(OTHER) !== TO)
            ) {
                return;
            }
            this.#ids.set(member, FROM);
            (0, this.#send)(OTHER.socket, {
                type: 'game-signal',
                roomId: this.#roomId,
                key: this.#key,
                packet: { from: FROM, to: TO, message: MESSAGE },
            });
        };
    }
}

export { createPartyLobby, openParty } from './party.js';

export {
    bindShowcasePause,
    createCommunityShowcase,
    SHOWCASE_DEFAULT_SRC,
    SHOWCASE_PAUSED_ATTRIBUTE,
    SHOWCASE_PAUSE_EVENT,
    SHOWCASE_READY_ATTRIBUTE,
    SHOWCASE_RESUME_EVENT,
} from './showcase.js';
