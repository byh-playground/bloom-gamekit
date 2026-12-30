import { createNostrRoom } from './room.js';

const LIFETIME_MS = 300_000;
const GUEST_WAIT_MS = 25_000;
const CLOCK_SKEW_MS = 60_000;
const ID = /^[a-zA-Z0-9_.-]{1,24}$/;
const VERSION = /^[a-zA-Z0-9_.+-]{1,64}$/;

class InviteLink {
    static fail(code = 'invalid') {
        throw Object.assign(new Error('Invite link: ' + code), { code });
    }

    static page(url) {
        let page;
        try {
            page = new URL(url);
        } catch {
            InviteLink.fail();
        }
        if (!['https:', 'http:'].includes(page.protocol) || page.username || page.password) {
            InviteLink.fail();
        }
        return page;
    }

    static issue({ url, gameCode, version, mode = 'default', map }) {
        const PAGE = InviteLink.page(url);
        if (
            ![gameCode, mode, ...(map === undefined ? [] : [map])].every(
                (value) => typeof value === 'string' && ID.test(value),
            ) ||
            typeof version !== 'string' ||
            !VERSION.test(version)
        ) {
            InviteLink.fail();
        }
        const NONCE = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, '0'),
        ).join('');
        PAGE.search = '';
        PAGE.hash = 'invite=' + [gameCode, version, mode, map, Date.now() + LIFETIME_MS, NONCE].join('~');
        return InviteLink.parse(PAGE, gameCode, version, 'host');
    }

    static read({ url, gameCode, version }) {
        const PAGE = InviteLink.page(url);
        if (!/^#invite(?:=|$)/.test(PAGE.hash)) {
            return null;
        }
        return InviteLink.parse(PAGE, gameCode, version, 'join');
    }

    static parse(page, gameCode, version, role) {
        const FIELDS = page.hash.slice('#invite='.length).split('~');
        const [GAME, BUILD, MODE, MAP, EXPIRY, NONCE] = FIELDS;
        if (
            FIELDS.length !== 6 ||
            GAME !== gameCode ||
            !ID.test(GAME) ||
            !VERSION.test(BUILD) ||
            !ID.test(MODE) ||
            (MAP && !ID.test(MAP)) ||
            !/^\d{13}$/.test(EXPIRY) ||
            !/^[0-9a-f]{32}$/.test(NONCE)
        ) {
            InviteLink.fail();
        }
        if (BUILD !== version) {
            InviteLink.fail('version');
        }
        const EXPIRES_AT = Number(EXPIRY);
        InviteLink.remaining(EXPIRES_AT);
        return Object.freeze({
            url: page.href,
            gameCode,
            version,
            mode: MODE,
            map: MAP || undefined,
            role,
            expiresAt: EXPIRES_AT,
            matchId: NONCE,
        });
    }

    static remaining(expiresAt) {
        const LEFT = expiresAt - Date.now();
        if (!Number.isSafeInteger(LEFT) || LEFT > LIFETIME_MS + CLOCK_SKEW_MS) {
            InviteLink.fail();
        }
        if (LEFT <= 0) {
            InviteLink.fail('expired');
        }
        return Math.min(LEFT, LIFETIME_MS);
    }

    static async connect({ invite, signal, roomOptions }) {
        signal?.throwIfAborted();
        const {
            gameCode: GAME,
            version: BUILD,
            mode: MODE,
            map: MAP,
            matchId: NONCE,
            role: ROLE,
            expiresAt: EXPIRY,
        } = invite;
        const LEFT = InviteLink.remaining(EXPIRY);
        const ROOM = await createNostrRoom({
            ...roomOptions,
            role: ROLE,
            namespace: ['invite', NONCE, GAME, MODE, MAP].join(':'),
            room: String(parseInt(NONCE.slice(0, 8), 16) % 10000).padStart(4, '0'),
            version: BUILD,
            collisionCheckMs: 0,
            timeoutMs: ROLE === 'host' ? LEFT : Math.min(LEFT, GUEST_WAIT_MS),
            signal,
        });
        return { room: ROOM, matchId: NONCE };
    }

    static async share({ invite, title, text, clipboardOnly = false }) {
        InviteLink.remaining(invite.expiresAt);
        const NAV = globalThis.navigator;
        if (!clipboardOnly && NAV?.share) {
            try {
                await NAV.share({ title, text, url: invite.url });
                return 'shared';
            } catch (error) {
                if (error.name === 'AbortError') {
                    return 'cancelled';
                }
            }
        }
        try {
            if (NAV?.clipboard?.writeText) {
                await NAV.clipboard.writeText(invite.url);
                return 'copied';
            }
        } catch {
            // Allow manual selection when the browser denies clipboard access.
        }
        return 'manual';
    }
}

const CREATE_INVITE_LINK = InviteLink.issue;
const READ_INVITE_LINK = InviteLink.read;
const CONNECT_INVITE = InviteLink.connect;
const SHARE_INVITE = InviteLink.share;
export {
    CREATE_INVITE_LINK as createInviteLink,
    READ_INVITE_LINK as readInviteLink,
    CONNECT_INVITE as connectInvite,
    SHARE_INVITE as shareInvite,
};
