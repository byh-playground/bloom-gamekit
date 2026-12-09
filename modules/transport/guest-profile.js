const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DISPLAY_ID = /^[0-9A-HJKMNP-TV-Z]{6}$/u;
const GAME_CODE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}(?![\s\S])/u;
const NICKNAME_CHARS = /^[\p{L}\p{M}\p{N} _-]*$/u;
const NICKNAME_MAX = 16;
const SCOPE = 'bloom-guest-profile/1';

function cleanNickname(value) {
    // Bound the work before normalizing input received from an untrusted peer.
    if (typeof value !== 'string' || value.length > 64) {
        return null;
    }
    const TEXT = value.normalize('NFC');
    if (!NICKNAME_CHARS.test(TEXT) || /[\r\n\u2028\u2029]/u.test(TEXT)) {
        return null;
    }
    const NICKNAME = TEXT.trim().replace(/ +/g, ' ');
    if ([...NICKNAME].length > NICKNAME_MAX || (NICKNAME && !/[\p{L}\p{N}]/u.test(NICKNAME))) {
        return null;
    }
    return NICKNAME;
}

/** Allow only the two public display fields; neither field authenticates a player. */
export function parseGuestProfile(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const { displayId: ID } = value;
    if (typeof ID !== 'string' || ID.length !== 6 || !DISPLAY_ID.test(ID)) {
        return null;
    }
    const NICKNAME = cleanNickname(value.nickname);
    return NICKNAME === null ? null : Object.freeze({ displayId: ID, nickname: NICKNAME });
}

function browserStorage() {
    try {
        return globalThis.localStorage;
    } catch {
        return null;
    }
}

/** A local, per-game display profile, intentionally independent of transport and accounts. */
export function createGuestProfile({ gameCode, storage = browserStorage(), crypto = globalThis.crypto } = {}) {
    if (typeof gameCode !== 'string' || !GAME_CODE.test(gameCode)) {
        throw new TypeError('Invalid game code');
    }
    const KEY = 'bloom-guest-profile:v1:' + gameCode;
    let current;
    let saved;
    function read() {
        try {
            return parseGuestProfile(JSON.parse(storage?.getItem(KEY) ?? 'null'));
        } catch {
            return null;
        }
    }
    function persist(profile) {
        current = profile;
        try {
            if (!storage) {
                return;
            }
            storage.setItem(KEY, JSON.stringify(profile));
            saved = profile;
        } catch {
            // Storage denied/full: do not regenerate inside this profile instance.
        }
    }
    function get() {
        const FOUND = read();
        if (FOUND && (!current || saved === current)) {
            current = saved = FOUND;
        }
        if (!current) {
            const BYTES = new Uint8Array(6);
            crypto.getRandomValues(BYTES);
            const ID = Array.from(BYTES, (v) => ALPHABET[v & 31]).join('');
            persist(Object.freeze({ displayId: ID, nickname: '' }));
        }
        return current;
    }
    function setNickname(value) {
        const NICKNAME = cleanNickname(value);
        if (NICKNAME === null) {
            throw new TypeError('Invalid guest nickname');
        }
        const { displayId: ID } = get();
        persist(Object.freeze({ displayId: ID, nickname: NICKNAME }));
        return current;
    }
    return Object.freeze({ get, setNickname });
}

/** Use only over an already-open P2P app link, never in a queue or discovery packet. */
export function exchangeGuestProfiles({ profile, send, subscribe, signal, timeoutMs = 5000 }) {
    const LOCAL = parseGuestProfile(profile);
    if (!LOCAL || typeof send !== 'function' || typeof subscribe !== 'function') {
        throw new TypeError('Guest profile exchange requires a profile and app link');
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
        throw new TypeError('Guest profile timeout must be positive milliseconds');
    }
    return new Promise((resolve, reject) => {
        let done = false;
        let unsubscribe;
        const TIMER = setTimeout(() => finish(null), timeoutMs);
        function finish(peer, aborted = false) {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(TIMER);
            signal?.removeEventListener('abort', abort);
            unsubscribe?.();
            if (aborted) {
                reject(signal.reason);
            } else {
                resolve(peer);
            }
        }
        function abort() {
            finish(null, true);
        }
        function sendProfile(kind) {
            try {
                return send({ scope: SCOPE, kind, profile: LOCAL }) === true;
            } catch {
                return false;
            }
        }
        if (signal?.aborted) {
            return abort();
        }
        signal?.addEventListener('abort', abort, { once: true });
        try {
            unsubscribe = subscribe((packet) => {
                if (done || packet?.scope !== SCOPE || !['hello', 'reply'].includes(packet.kind)) {
                    return;
                }
                const PEER = parseGuestProfile(packet.profile);
                if (!PEER) {
                    return;
                }
                // A reply includes the local profile in case our first hello preceded peer subscription.
                if (packet.kind === 'hello' && !sendProfile('reply')) {
                    return finish(null);
                }
                finish(PEER);
            });
        } catch {
            return finish(null);
        }
        if (done) {
            return unsubscribe?.();
        }
        if (!sendProfile('hello')) {
            finish(null);
        }
    });
}
