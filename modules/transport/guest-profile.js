const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DISPLAY_ID_LENGTH = 4;
const DISPLAY_ID = /^[0-9A-HJKMNP-TV-Z]{4}$/u;
const LEGACY_DISPLAY_ID = /^[0-9A-HJKMNP-TV-Z]{6}$/u;
const GAME_CODE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}(?![\s\S])/u;
const NICKNAME_CHARS = /^[\p{L}\p{M}\p{N} _-]*$/u;
const NICKNAME_MAX = 16;
const SCOPE = 'bloom-guest-profile/2';
const DEFAULT_WORD_LISTS = Object.freeze({
    ko: {
        adjectives: [
            '반짝이는',
            '말랑한',
            '느긋한',
            '씩씩한',
            '날쌘',
            '포근한',
            '수줍은',
            '명랑한',
            '부지런한',
            '유쾌한',
            '조용한',
            '통통 튀는',
        ],
        nouns: [
            '수달',
            '도토리',
            '다람쥐',
            '토끼',
            '펭귄',
            '고슴도치',
            '판다',
            '여우',
            '오리',
            '참새',
            '개구리',
            '해달',
            '꿀벌',
            '달팽이',
            '밤송이',
            '완두콩',
        ],
    },
    en: {
        adjectives: [
            'Bright',
            'Cozy',
            'Calm',
            'Brave',
            'Swift',
            'Sunny',
            'Shy',
            'Merry',
            'Eager',
            'Jolly',
            'Quiet',
            'Bouncy',
        ],
        nouns: [
            'Otter',
            'Acorn',
            'Squirrel',
            'Rabbit',
            'Penguin',
            'Hedgehog',
            'Panda',
            'Fox',
            'Duck',
            'Sparrow',
            'Frog',
            'Seal',
            'Bee',
            'Snail',
            'Chestnut',
            'Pea',
        ],
    },
});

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

function wordLengthLimit(words) {
    if (!Array.isArray(words) || !words.length) {
        throw new TypeError('Guest nickname word lists must not be empty');
    }
    let maxLength = 0;
    for (const WORD of words) {
        if (!WORD || cleanNickname(WORD) !== WORD) {
            throw new TypeError('Invalid guest nickname word');
        }
        maxLength = Math.max(maxLength, [...WORD].length);
    }
    return maxLength;
}

/** Generate a display name, not an identity. Use createGuestProfile to persist it. */
export function generateGuestNickname({
    locale = globalThis.navigator?.language ?? 'en',
    wordList,
    crypto = globalThis.crypto,
} = {}) {
    const LANGUAGE = String(locale).toLowerCase().split('-')[0] === 'ko' ? 'ko' : 'en';
    const { adjectives: ADJECTIVES, nouns: NOUNS } = wordList ?? DEFAULT_WORD_LISTS[LANGUAGE];
    if (wordLengthLimit(ADJECTIVES) + 1 + wordLengthLimit(NOUNS) > NICKNAME_MAX) {
        throw new TypeError('Guest nickname combinations must fit in 16 characters');
    }
    const RANDOM = crypto.getRandomValues(new Uint32Array(2));
    return (
        ADJECTIVES[Math.floor((RANDOM[0] * ADJECTIVES.length) / 2 ** 32)] +
        ' ' +
        NOUNS[Math.floor((RANDOM[1] * NOUNS.length) / 2 ** 32)]
    );
}

function isDisplayId(value) {
    return (
        typeof value === 'string' && value.length === DISPLAY_ID_LENGTH && DISPLAY_ID.test(value)
    );
}

/** The default guest label suffix, including its #. Not an identity or invitation code. */
export function formatGuestDisplayTag(displayId) {
    return isDisplayId(displayId) ? '#' + displayId : null;
}

/** Allow only the two public display fields; neither field authenticates a player. */
export function parseGuestProfile(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }
    const { displayId: ID } = value;
    if (!isDisplayId(ID)) {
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
export function createGuestProfile({
    gameCode,
    locale,
    wordList,
    storage = browserStorage(),
    crypto = globalThis.crypto,
} = {}) {
    if (typeof gameCode !== 'string' || !GAME_CODE.test(gameCode)) {
        throw new TypeError('Invalid game code');
    }
    const KEY = 'bloom-guest-profile:v1:' + gameCode;
    let current;
    let saved;
    function read() {
        try {
            const RECORD = JSON.parse(storage?.getItem(KEY) ?? 'null');
            const ID = RECORD?.displayId;
            const LEGACY = typeof ID === 'string' && ID.length === 6 && LEGACY_DISPLAY_ID.test(ID);
            // Only local records migrate. The public parser and P2P accept four characters only.
            const PROFILE = parseGuestProfile(
                LEGACY ? { ...RECORD, displayId: ID.slice(-DISPLAY_ID_LENGTH) } : RECORD,
            );
            return PROFILE
                ? {
                      profile: {
                          ...PROFILE,
                          initialNickname: cleanNickname(RECORD.initialNickname),
                      },
                      legacy: LEGACY,
                  }
                : null;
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
    function initialNickname() {
        return generateGuestNickname({ locale, wordList, crypto });
    }
    function display(profile) {
        return Object.freeze({
            displayId: profile.displayId,
            nickname: profile.nickname || profile.initialNickname,
        });
    }
    function get() {
        const FOUND = read();
        let migrate = false;
        if (FOUND && (!current || saved === current)) {
            current = saved = FOUND.profile;
            migrate = FOUND.legacy;
        }
        if (!current) {
            const BYTES = new Uint8Array(DISPLAY_ID_LENGTH);
            crypto.getRandomValues(BYTES);
            const ID = Array.from(BYTES, (v) => ALPHABET[v & 31]).join('');
            persist({ displayId: ID, nickname: '', initialNickname: initialNickname() });
        } else if (migrate || !current.initialNickname) {
            persist({ ...current, initialNickname: current.initialNickname || initialNickname() });
        }
        return display(current);
    }
    function setNickname(value) {
        const NICKNAME = cleanNickname(value);
        if (NICKNAME === null) {
            throw new TypeError('Invalid guest nickname');
        }
        get();
        persist({ ...current, nickname: NICKNAME });
        return display(current);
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
