import { createNostrGroupRoom } from './group-room.js';
import { nostrEncoder, nostrHash, nostrToHex } from './nostr-crypto.js';
import { createNostrRoom } from './room.js';

const LIFETIME_MS = 300_000;
const GROUP_LIFETIME_MS = 120_000;
const GUEST_WAIT_MS = 25_000;
const CLOCK_SKEW_MS = 60_000;
const KEY = /^[a-zA-Z0-9_.-]{1,48}$/;
const MAP_ID = /^[a-zA-Z0-9_.-]{1,24}$/;
const VERSION = /^[a-zA-Z0-9_.+-]{1,64}$/;

export class InviteLink {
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

    static validate({ playerCount, gameCode, mode, map, version }) {
        if (
            !Number.isInteger(playerCount) ||
            playerCount < 2 ||
            playerCount > 8 ||
            ![gameCode, mode].every((value) => typeof value === 'string' && KEY.test(value)) ||
            (map !== undefined && (typeof map !== 'string' || !MAP_ID.test(map))) ||
            typeof version !== 'string' ||
            !VERSION.test(version)
        ) {
            InviteLink.fail();
        }
    }

    static issue({ url, gameCode, version, mode = 'default', map, playerCount = 2 }) {
        const PAGE = InviteLink.page(url);
        InviteLink.validate({ playerCount, gameCode, mode, map, version });
        const NONCE = nostrToHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
        const EXPIRY = Date.now() + InviteLink.lifetime(playerCount);
        const FIELDS = [gameCode, version, mode, map, EXPIRY, NONCE];
        if (playerCount > 2) {
            FIELDS.push(playerCount);
        }
        PAGE.search = '';
        PAGE.hash = 'invite=' + FIELDS.join('~');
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
        const [GAME, BUILD, MODE, MAP, EXPIRY, NONCE, COUNT] = FIELDS;
        if (
            (FIELDS.length !== 6 && !(FIELDS.length === 7 && /^[3-8]$/.test(COUNT))) ||
            GAME !== gameCode ||
            !KEY.test(GAME) ||
            !VERSION.test(BUILD) ||
            !KEY.test(MODE) ||
            (MAP && !MAP_ID.test(MAP)) ||
            !/^\d{13}$/.test(EXPIRY) ||
            !/^[0-9a-f]{32}$/.test(NONCE)
        ) {
            InviteLink.fail();
        }
        if (BUILD !== version) {
            InviteLink.fail('version');
        }
        const EXPIRES_AT = Number(EXPIRY);
        const PLAYER_COUNT = COUNT === undefined ? 2 : Number(COUNT);
        InviteLink.remaining(EXPIRES_AT, PLAYER_COUNT);
        return Object.freeze({
            url: page.href,
            gameCode,
            version,
            mode: MODE,
            map: MAP || undefined,
            role,
            playerCount: PLAYER_COUNT,
            expiresAt: EXPIRES_AT,
            matchId: NONCE,
        });
    }

    static lifetime(playerCount) {
        return playerCount > 2 ? GROUP_LIFETIME_MS : LIFETIME_MS;
    }

    static remaining(expiresAt, playerCount) {
        const LIMIT = InviteLink.lifetime(playerCount);
        const LEFT = expiresAt - Date.now();
        if (!Number.isSafeInteger(LEFT) || LEFT > LIMIT + CLOCK_SKEW_MS) {
            InviteLink.fail();
        }
        if (LEFT <= 0) {
            InviteLink.fail('expired');
        }
        return Math.min(LEFT, LIMIT);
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
            playerCount: COUNT = 2,
        } = invite;
        // 기존 1:1 초대는 같은 방에서 만난다. 그룹은 자체 버전 대조가 없어
        // 빌드와 정원까지 포함하고 신호 이름 공간의 128바이트 제한을 지킨다.
        const ROOM_KEY = ['invite', NONCE, GAME, MODE, MAP].join(':');
        const NAMESPACE =
            COUNT === 2 && GAME.length <= 24 && MODE.length <= 24
                ? ROOM_KEY
                : 'invite:' +
                  nostrToHex(
                      await nostrHash(nostrEncoder.encode([ROOM_KEY, BUILD, COUNT].join(':')), globalThis.crypto),
                  );
        signal?.throwIfAborted();
        const LEFT = InviteLink.remaining(EXPIRY, COUNT);
        const OPTIONS = {
            ...roomOptions,
            role: ROLE,
            namespace: NAMESPACE,
            room: String(parseInt(NONCE.slice(0, 8), 16) % 10000).padStart(4, '0'),
            signal,
        };
        const ROOM =
            COUNT > 2
                ? await createNostrGroupRoom({ ...OPTIONS, playerCount: COUNT, timeoutMs: LEFT })
                : await createNostrRoom({
                      ...OPTIONS,
                      version: BUILD,
                      collisionCheckMs: 0,
                      timeoutMs: ROLE === 'host' ? LEFT : Math.min(LEFT, GUEST_WAIT_MS),
                  });
        return { room: ROOM, matchId: NONCE };
    }

    static async share({ invite, title, text, clipboardOnly = false }) {
        InviteLink.remaining(invite.expiresAt, invite.playerCount);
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
