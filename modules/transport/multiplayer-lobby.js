import { InviteSession } from './invite-session.js';
import { InviteLink, createInviteLink, readInviteLink } from './invite-link.js';
import { connectOneToOneMatch } from './matchmaking.js';
import { findGroupRoom } from './group-matchmaking.js';
import { createNostrGroupRoom } from './group-room.js';

const ENDPOINT = 'wss://bloom-matchmaking.byh-playground.workers.dev/matchmaking';
const QUEUE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
const FEEDBACK = {
    expired: '초대 시간이 지났어요. 새 링크로 다시 시도하세요.',
    version: '게임 버전이 달라요. 모두 새로고침해 주세요.',
    invalid: '초대 링크가 올바르지 않아요. 링크를 다시 확인하세요.',
    incompatible: '이 초대는 현재 게임의 모드, 맵 또는 인원과 맞지 않아요.',
    timeout: '상대와 연결하지 못했어요. 다시 시도하세요.',
    'client-timeout': '대기 시간이 지났어요. 다시 매칭해 주세요.',
};
const STYLE = `
[data-lobby-state] { font: 600 15px/1.4 system-ui,sans-serif; color: var(--lobby-ink, #eef5ff); background:var(--lobby-surface, #152238); border-radius:18px; padding:14px; max-width:480px; box-sizing:border-box; margin-inline:auto; }
[data-lobby-state] [hidden] { display:none!important }
[data-lobby-state] [data-lobby-row] { display:flex; flex-wrap:wrap; gap:10px }
[data-lobby-state] button { flex:1 1 112px; display:flex; align-items:center; justify-content:center; gap:7px; border:1px solid #ffffff45; color:inherit; background:#ffffff0e; border-radius:12px; padding:8px; min-height:56px; cursor:pointer; font:inherit; white-space:nowrap; touch-action:manipulation }
[data-lobby-state] button:hover { filter:brightness(1.13); border-color:currentColor }
[data-lobby-state] button:active { transform: translateY(1px) }
[data-lobby-state] button:focus-visible, [data-lobby-link]:focus-visible { outline:3px solid #ffd983; outline-offset:2px }
[data-lobby-state] button:is([data-lobby-action="invite"],[data-lobby-action="share"]) { color:var(--lobby-accent-ink,#0b2a32); background:var(--lobby-accent,#71e4c6) }
[data-lobby-state] svg { width:20px; height:20px; flex:none }
[data-lobby-state] [data-lobby-status] { display:block; text-align:center; font-size:14px; margin:0 0 12px; overflow-wrap:anywhere; word-break:keep-all }
[data-lobby-state="error"] [data-lobby-status] { color:#ffce94 }
[data-lobby-state] [data-lobby-link] { display:block; width:100%; font:400 16px/1.35 system-ui,sans-serif; border-radius:8px; background:#060d1d70; color:inherit; border:1px solid #ffffff40; padding:10px; box-sizing:border-box; margin:0 0 10px; user-select:text }
[data-lobby-state] [data-lobby-time] { display:block; text-align:center; font-variant-numeric:tabular-nums; margin-bottom:10px }
[data-lobby-state] [data-lobby-action="cancel"] { width:100%; margin-top:10px; font-size:14px }
`;

class LobbyPanel {
    #root;
    #status;
    #idle;
    #sharing;
    #link;
    #timer;
    #cancel;
    constructor(element, action) {
        const ROOT = element.ownerDocument.createElement('section');
        this.#root = ROOT;
        ROOT.setAttribute('aria-label', '온라인 플레이');
        // All dynamic values go through textContent or input.value.
        ROOT.innerHTML = `<style>${STYLE}</style>
        <div data-lobby-status role="status" aria-live="polite"></div>
        <div data-lobby-row>
            <button type="button" data-lobby-action="invite"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M19 7v6m-3-3h6"/></svg>친구 초대</button>
            <button type="button" data-lobby-action="public"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20"/></svg>공개 매칭</button>
        </div>
        <div data-lobby-share>
            <span data-lobby-time></span>
            <input data-lobby-link type="text" aria-label="친구 초대 링크" readonly>
            <div data-lobby-row>
                <button type="button" data-lobby-action="share">다시 공유</button>
                <button type="button" data-lobby-action="copy">링크 복사</button>
            </div>
        </div>
        <button type="button" data-lobby-action="cancel">취소</button>`;
        this.#status = ROOT.querySelector('[data-lobby-status]');
        this.#idle = ROOT.querySelector('[data-lobby-row]');
        this.#sharing = ROOT.querySelector('[data-lobby-share]');
        this.#link = ROOT.querySelector('[data-lobby-link]');
        this.#timer = ROOT.querySelector('[data-lobby-time]');
        this.#cancel = ROOT.querySelector('[data-lobby-action="cancel"]');
        this.#link.onclick = () => this.select();
        ROOT.onclick = (event) => {
            const BUTTON = event.target.closest('button[data-lobby-action]');
            if (BUTTON && !BUTTON.closest('[hidden]')) {
                action(BUTTON.dataset.lobbyAction);
            }
        };
        element.append(ROOT);
    }
    show(state, message, url = '') {
        this.#root.dataset.lobbyState = state;
        this.#idle.hidden = state !== 'idle' && state !== 'error';
        this.#sharing.hidden = state !== 'inviting';
        this.#cancel.hidden = !this.#idle.hidden || state === 'connected';
        this.#link.value = url;
        this.status(message);
    }
    status(message) {
        this.#status.textContent = message;
    }
    countdown(seconds) {
        this.#timer.textContent =
            '초대 만료까지 ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    }
    select() {
        this.#link.focus();
        this.#link.select();
    }
    remove() {
        this.#root.remove();
    }
}

class MultiplayerLobby {
    static mount(options) {
        const LOBBY = new MultiplayerLobby(options);
        return Object.freeze({ dispose: LOBBY.dispose, cancel: LOBBY.cancel });
    }
    #game;
    #roomOptions;
    #url;
    #endpoint;
    #panel;
    #onMatch;
    #onError;
    #request;
    #invite;
    #session;
    #clock;
    #view;
    #handedOff = false;
    #disposed = false;
    constructor({
        element,
        gameCode,
        version,
        mode = 'default',
        map,
        playerCount = 2,
        matchmakingUrl,
        roomOptions,
        url = globalThis.location.href,
        onMatch,
        onError,
    }) {
        InviteLink.validate({ gameCode, version, mode, map, playerCount });
        if (
            !element?.ownerDocument ||
            typeof onMatch !== 'function' ||
            (onError !== undefined && typeof onError !== 'function') ||
            !QUEUE_KEY.test(gameCode) ||
            !QUEUE_KEY.test(mode) ||
            (map !== undefined && version.length + 1 + map.length > 64)
        ) {
            throw new TypeError('Invalid multiplayer lobby options');
        }
        this.#game = { gameCode, version, mode, map, playerCount };
        this.#url = url;
        this.#endpoint = matchmakingUrl ?? (playerCount === 2 ? ENDPOINT : ENDPOINT + '/group');
        this.#roomOptions = roomOptions;
        this.#onMatch = onMatch;
        this.#onError = onError;
        this.#panel = new LobbyPanel(element, this.#action);
        this.#view = element.ownerDocument.defaultView;
        this.#session = new InviteSession({
            view: this.#view,
            gameCode,
            version,
            roomOptions,
            scope: JSON.stringify([mode, map, playerCount]),
            onReady: (match) => this.#handoff(match),
            onError: (error) => this.#error(error),
            onStatus: (state) => {
                if (state === 'offline') {
                    this.#panel.status('인터넷에 연결되면 같은 방에 다시 접속해요.');
                }
                if (state === 'retrying') {
                    this.#panel.status('친구의 방에 다시 연결하고 있어요.');
                }
                if (state === 'waiting') {
                    this.#panel.status('모두 게임 화면에 돌아오면 시작해요.');
                }
            },
        });
        this.cancel();
        this.#view.addEventListener('hashchange', this.#hashChange);
        this.#incoming(url, true);
    }

    #hashChange = (event) => this.#incoming(event.newURL);

    #incoming(url, initial = false) {
        const GAME = this.#game;
        try {
            // Capture the original URL even if another router has already consumed it.
            const HASH = new URL(url).hash;
            const FROM_LINK = /^#invite(?:=|$)/.test(HASH);
            if (!FROM_LINK && (!initial || HASH)) {
                return;
            }
            const { location: LOCATION, history: HISTORY } = this.#view;
            if (FROM_LINK && LOCATION.hash === HASH) {
                HISTORY.replaceState(HISTORY.state, '', LOCATION.href.split('#')[0]);
            }
            if (this.#request || this.#handedOff || this.#disposed) {
                return;
            }
            const INVITE = FROM_LINK ? readInviteLink({ url, ...GAME }) : this.#session.restore(url);
            if (INVITE) {
                if (INVITE.mode !== GAME.mode || INVITE.map !== GAME.map || INVITE.playerCount !== GAME.playerCount) {
                    throw Object.assign(new Error('Incompatible invite'), { code: 'incompatible' });
                }
                this.#begin(INVITE);
            }
        } catch (error) {
            this.#error(error);
        }
    }

    #action = (action) => {
        if (this.#disposed) {
            return;
        }
        if (action === 'cancel') {
            this.cancel();
        } else if (action === 'copy' || action === 'share') {
            this.#share(action === 'copy');
        } else if (!this.#request) {
            if (action === 'public') {
                this.#begin(null);
                return;
            }
            try {
                const INVITE = createInviteLink({ ...this.#game, url: this.#url });
                this.#begin(INVITE);
                // Retain transient browser activation. Do not await signaling.
                this.#share(false);
            } catch (error) {
                this.#error(error);
            }
        }
    };
    async #share(clipboardOnly) {
        const INVITE = this.#invite;
        if (!INVITE) {
            return;
        }
        try {
            const RESULT = await this.#session.share({ clipboardOnly });
            if (this.#invite !== INVITE) {
                return;
            }
            this.#panel.status(
                {
                    shared: '모두 게임 화면에 돌아오면 시작해요.',
                    copied: '링크를 복사했어요. 친구에게 보내세요.',
                    manual: '아래 링크를 선택해 친구에게 보내세요.',
                    cancelled: '공유를 취소했어요. 초대 링크는 아직 유효해요.',
                }[RESULT],
            );
            if (RESULT === 'manual') {
                this.#panel.select();
            }
        } catch (error) {
            if (this.#invite === INVITE) {
                this.#error(error);
            }
        }
    }
    #begin(invite) {
        const REQUEST = new AbortController();
        this.#request = REQUEST;
        this.#invite = invite;
        if (invite?.role === 'host') {
            this.#panel.show('inviting', '친구를 기다리고 있어요.', invite.url);
        } else if (invite) {
            this.#panel.show('joining', '친구의 방에 입장하고 있어요.');
        } else {
            this.#panel.show('matching', '함께할 상대를 찾고 있어요.');
        }
        if (invite) {
            const COUNTDOWN = () => {
                const LEFT = Math.ceil((invite.expiresAt - Date.now()) / 1000);
                if (this.#request !== REQUEST) {
                    return;
                }
                if (LEFT > 0) {
                    this.#panel.countdown(LEFT);
                }
            };
            this.#clock = setInterval(COUNTDOWN, 1000);
            COUNTDOWN();
            this.#session.begin(invite);
        } else {
            this.#connect(REQUEST);
        }
    }

    async #publicMatch(signal) {
        const { playerCount: COUNT, gameCode: GAME, version: VERSION, mode: MODE, map: MAP } = this.#game;
        const OPTIONS = {
            url: this.#endpoint,
            gameCode: GAME,
            mode: MODE,
            version: MAP === undefined ? VERSION : VERSION + '~' + MAP,
            signal,
        };
        if (COUNT === 2) {
            return connectOneToOneMatch({ ...OPTIONS, roomOptions: this.#roomOptions });
        }
        const ASSIGNMENT = await findGroupRoom({
            ...OPTIONS,
            onWaiting: (waiting) => {
                if (waiting && !signal.aborted) {
                    this.#panel.status('참가자를 기다리고 있어요. ' + waiting.count + ' / ' + COUNT);
                }
            },
        });
        if (ASSIGNMENT?.playerCount !== COUNT) {
            throw Object.assign(new Error('Unexpected group size'), { code: 'incompatible' });
        }
        const ROOM = await createNostrGroupRoom({ ...this.#roomOptions, ...ASSIGNMENT, signal });
        return { room: ROOM, matchId: ASSIGNMENT.matchId };
    }

    async #connect(request) {
        const SIGNAL = request.signal;
        try {
            const MATCH = await this.#publicMatch(SIGNAL);
            if (this.#game.playerCount === 2) {
                await MATCH.room.opened;
            }
            if (this.#request !== request) {
                MATCH.room.close();
                return;
            }
            this.#handoff(MATCH);
        } catch (error) {
            if (this.#request === request) {
                this.#error(error);
            }
        }
    }
    #handoff(match) {
        this.#reset(true);
        this.#handedOff = true;
        this.#panel.show('connected', '연결됐어요.');
        try {
            this.#onMatch({ ...match, ...this.#game });
        } catch (error) {
            match.room.close();
            this.#error(error);
        }
    }
    #reset(handedOff = false) {
        if (handedOff) {
            this.#session.complete();
        } else {
            this.#session.cancel();
        }
        clearInterval(this.#clock);
        const REQUEST = this.#request;
        this.#request = null;
        this.#invite = null;
        return REQUEST;
    }
    #error(error) {
        this.#handedOff = false;
        const EXPIRED = this.#invite && Date.now() >= this.#invite.expiresAt;
        this.#reset()?.abort();
        const CODE = EXPIRED ? 'expired' : error?.code;
        this.#panel.show(
            'error',
            Object.hasOwn(FEEDBACK, CODE) ? FEEDBACK[CODE] : '연결하지 못했어요. 잠시 후 다시 시도하세요.',
        );
        this.#onError?.(error);
    }
    cancel = () => {
        if (!this.#disposed) {
            this.#reset()?.abort();
            this.#handedOff = false;
            this.#panel.show('idle', this.#game.playerCount + '인 온라인 플레이');
        }
    };
    dispose = () => {
        if (!this.#disposed) {
            this.#disposed = true;
            this.#view.removeEventListener('hashchange', this.#hashChange);
            this.#reset()?.abort();
            this.#panel.remove();
        }
    };
}

/** Mount a friend link and a public queue. Hand off only established rooms. */
const MOUNT_MULTIPLAYER_LOBBY = MultiplayerLobby.mount;
export { MOUNT_MULTIPLAYER_LOBBY as mountMultiplayerLobby };
