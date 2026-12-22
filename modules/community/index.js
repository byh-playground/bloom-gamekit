function randomPeerId() {
    const BYTES = globalThis.crypto.getRandomValues(new Uint8Array(32));
    return Array.from(BYTES, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// The hall routes these envelopes to the other authenticated seat only. GameKit
// still owns peer identities, discovery, negotiation, version checks and recovery.
function hallSignaler(connection, { identity, signal }) {
    signal.throwIfAborted();
    connection.signal.throwIfAborted();
    const ID = identity?.id ?? randomPeerId();
    const LISTENERS = new Set();
    let closed = false;
    const UNSUBSCRIBE = connection.onSignal((packet) => {
        if (closed || packet.from === ID || (packet.to !== '*' && packet.to !== ID)) {
            return;
        }
        for (const LISTENER of LISTENERS) {
            LISTENER(packet);
        }
    });
    function close() {
        if (closed) {
            return;
        }
        closed = true;
        UNSUBSCRIBE();
        LISTENERS.clear();
        signal.removeEventListener('abort', close);
        connection.signal.removeEventListener('abort', close);
        identity?.close();
    }
    signal.addEventListener('abort', close, { once: true });
    connection.signal.addEventListener('abort', close, { once: true });
    return {
        id: ID,
        close,
        subscribe(listener) {
            if (closed) {
                throw Error('Community signaling has ended');
            }
            LISTENERS.add(listener);
            return () => LISTENERS.delete(listener);
        },
        async send(to, message) {
            if (closed || (await connection.sendSignal({ from: ID, to, message })) === false) {
                throw Error('Community signal unavailable');
            }
        },
    };
}

/** One private duel. Route negotiation through the authenticated pair, never a public queue. */
export function createCommunityDuel(connection) {
    const PARTY = connection?.party;
    if (
        PARTY?.size !== 2 ||
        ![0, 1].includes(PARTY.slot) ||
        typeof PARTY.key !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(PARTY.key) ||
        typeof connection.sendSignal !== 'function' ||
        typeof connection.onSignal !== 'function'
    ) {
        throw new TypeError('Expected a two-seat Community activation');
    }
    connection.signal.throwIfAborted();
    // The 4-digit display code must not disclose the launch capability.
    const ROOM = String(parseInt(PARTY.key.slice(0, 8), 16) % 10000).padStart(4, '0');
    return Object.freeze({
        role: PARTY.slot === 0 ? 'host' : 'join',
        room: ROOM,
        namespace: 'bloom-community',
        collisionCheckMs: 0,
        signalerFactory: (options) => hallSignaler(connection, options),
    });
}

const PEER_ID = /^[0-9a-f]{64}$/u;
const SIGNAL_TYPES = new Set(['presence', 'discover', 'offer', 'answer', 'ice', 'bye']);

// Keep the game connection scoped to the two seats at launch, not whichever
// seats happen to remain later. GameKit owns negotiation and gameplay.
export function createDuelRelay(roomId, key, participants, send) {
    if (participants.length !== 2 || participants[0] === participants[1]) {
        throw new TypeError('Expected two distinct seats');
    }
    const SEATS = [...participants];
    const IDS = new Map();
    return (member, frame) => {
        if (frame.roomId !== roomId || frame.key !== key || !frame.packet) {
            return;
        }
        const OTHER = SEATS.find((seat) => seat !== member);
        if (!SEATS.includes(member) || OTHER.socket?.readyState !== 1) {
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
            (IDS.has(member) && IDS.get(member) !== FROM) ||
            IDS.get(OTHER) === FROM ||
            (TO !== '*' && IDS.get(OTHER) !== TO)
        ) {
            return;
        }
        IDS.set(member, FROM);
        send(OTHER.socket, { type: 'game-signal', roomId, key, packet: { from: FROM, to: TO, message: MESSAGE } });
    };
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
