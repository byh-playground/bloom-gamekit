import { InviteLink } from './invite-link.js';

// An invitation outlives an individual signaling attempt. An owner accepts
// the connected room with complete(), or cancels it before handing it off.
export class InviteSession {
    #view;
    #key;
    #game;
    #version;
    #options;
    #ready;
    #error;
    #status;
    #invite;
    #listeners;
    #attempt;
    #sharing = false;
    #suspended = false;
    #expiry;
    #retry;
    #delay = 500;

    constructor({
        gameCode,
        version,
        scope = 'default',
        view = globalThis.window,
        roomOptions,
        onReady,
        onError,
        onStatus,
    }) {
        InviteLink.validate({ gameCode, version, mode: 'default', playerCount: 2 });
        if (
            !view?.document ||
            typeof onReady !== 'function' ||
            typeof onError !== 'function' ||
            (onStatus !== undefined && typeof onStatus !== 'function')
        ) {
            throw new TypeError('Invalid invite session');
        }
        this.#view = view;
        this.#game = gameCode;
        this.#version = version;
        this.#key = JSON.stringify(['gamekit.invite', view.location.pathname, gameCode, scope]);
        this.#options = roomOptions;
        this.#ready = onReady;
        this.#error = onError;
        this.#status = onStatus;
    }

    // Persist only a validated fragment, never the destination or a live room.
    #remember(invite) {
        try {
            if (invite) {
                this.#view.sessionStorage.setItem(
                    this.#key,
                    JSON.stringify({ role: invite.role, hash: new URL(invite.url).hash }),
                );
            } else {
                this.#view.sessionStorage.removeItem(this.#key);
            }
        } catch {
            // In-app browsers may allow the current document but deny storage.
        }
    }

    /** Consume a saved wait on initial load only. Explicit links use readInviteLink. */
    restore(url) {
        if (this.#invite) {
            return null;
        }
        let saved;
        try {
            saved = JSON.parse(this.#view.sessionStorage.getItem(this.#key));
        } catch {
            this.#remember(null);
        }
        if (!saved) {
            return null;
        }
        this.#remember(null);
        const PAGE = InviteLink.page(url);
        if (
            PAGE.hash ||
            !['host', 'join'].includes(saved.role) ||
            typeof saved.hash !== 'string' ||
            !saved.hash.startsWith('#invite=')
        ) {
            return null;
        }
        PAGE.search = '';
        PAGE.hash = saved.hash;
        return InviteLink.parse(PAGE, this.#game, this.#version, saved.role);
    }

    /** Begin waiting. Call share() in the same gesture if issuing a link. */
    begin(invite) {
        if (this.#invite) {
            throw new Error('An invitation is already pending');
        }
        if (!['host', 'join'].includes(invite?.role)) {
            InviteLink.fail();
        }
        const PAGE = InviteLink.page(invite.url);
        const PENDING = InviteLink.parse(PAGE, this.#game, this.#version, invite.role);
        this.#invite = PENDING;
        this.#remember(PENDING);
        const SIGNAL = (this.#listeners = new AbortController()).signal;
        const VIEW = this.#view;
        VIEW.document.addEventListener('visibilitychange', this.#sync, { signal: SIGNAL });
        VIEW.document.addEventListener('freeze', this.#suspend, { signal: SIGNAL });
        VIEW.document.addEventListener('resume', this.#resume, { signal: SIGNAL });
        VIEW.addEventListener('pagehide', this.#suspend, { signal: SIGNAL });
        VIEW.addEventListener('pageshow', this.#resume, { signal: SIGNAL });
        VIEW.addEventListener('online', this.#sync, { signal: SIGNAL });
        VIEW.addEventListener('offline', this.#sync, { signal: SIGNAL });
        this.#deadline();
        // Let the synchronous click handler open the native share sheet first.
        queueMicrotask(this.#sync);
    }
    #deadline = () => {
        if (!this.#invite) {
            return;
        }
        const LEFT = this.#invite.expiresAt - Date.now();
        if (LEFT > 0) {
            this.#expiry = setTimeout(this.#deadline, LEFT);
        } else {
            this.#fail(Object.assign(new Error('Invite expired'), { code: 'expired' }));
        }
    };
    #suspend = () => {
        this.#suspended = true;
        this.#sync();
    };
    #resume = () => {
        this.#suspended = false;
        this.#sync();
    };
    #stopAttempt() {
        const ATTEMPT = this.#attempt;
        this.#attempt = null;
        ATTEMPT?.abort();
    }
    #sync = () => {
        const INVITE = this.#invite;
        if (!INVITE) {
            return;
        }
        if (Date.now() >= INVITE.expiresAt) {
            return this.#deadline();
        }
        const OFFLINE = this.#view.navigator.onLine === false;
        if (this.#suspended || this.#view.document.hidden || this.#sharing || OFFLINE) {
            clearTimeout(this.#retry);
            this.#retry = undefined;
            this.#stopAttempt();
            if (OFFLINE) {
                this.#status?.('offline');
            }
            return;
        }
        if (this.#attempt || this.#retry !== undefined) {
            return;
        }
        const ATTEMPT = new AbortController();
        this.#attempt = ATTEMPT;
        this.#status?.('waiting');
        this.#connect(INVITE, ATTEMPT);
    };
    async #connect(invite, attempt) {
        let match;
        try {
            match = await InviteLink.connect({ invite, signal: attempt.signal, roomOptions: this.#options });
            const ROOM = match.room;
            if (this.#attempt !== attempt) {
                ROOM.close();
                return;
            }
            if (invite.playerCount === 2) {
                const UNSUBSCRIBE = ROOM.subscribe((event) => {
                    if (this.#attempt === attempt && event.type === 'attempt-failed') {
                        // A resumed page may have a new signaling identity.
                        ROOM.reconnect({ newPeer: true, reason: 'invite-return' });
                    }
                });
                try {
                    await ROOM.opened;
                } finally {
                    UNSUBSCRIBE();
                }
            }
        } catch (error) {
            if (this.#attempt !== attempt) {
                return;
            }
            if (
                ['invalid', 'expired', 'version', 'version-mismatch', 'incompatible'].includes(error.code) ||
                error instanceof TypeError ||
                error instanceof RangeError
            ) {
                this.#fail(error);
            } else {
                this.retry();
            }
            return;
        }
        this.#sync();
        if (this.#attempt !== attempt) {
            match.room.close();
            return;
        }
        try {
            this.#ready(match, attempt.signal);
        } catch (error) {
            match.room.close();
            if (this.#attempt === attempt) {
                this.#fail(error);
            }
        }
    }
    /** Retry a dropped room during game-specific pre-start negotiation. */
    retry() {
        if (!this.#attempt) {
            return;
        }
        this.#stopAttempt();
        this.#retry = setTimeout(() => {
            this.#retry = undefined;
            this.#sync();
        }, this.#delay);
        this.#delay = Math.min(4000, this.#delay * 2);
        this.#status?.('retrying');
    }
    async share({ title, text, clipboardOnly = false } = {}) {
        const INVITE = this.#invite;
        if (this.#sharing) {
            return 'cancelled';
        }
        if (INVITE?.role !== 'host') {
            InviteLink.fail();
        }
        const NATIVE = !clipboardOnly && !!globalThis.navigator?.share;
        if (NATIVE) {
            this.#sharing = true;
            this.#sync();
        }
        try {
            return await InviteLink.share({ invite: INVITE, title, text, clipboardOnly });
        } finally {
            if (NATIVE && this.#invite === INVITE) {
                this.#sharing = false;
                this.#sync();
            }
        }
    }
    #fail(error) {
        this.cancel();
        this.#error(error);
    }
    #clear() {
        if (!this.#invite) {
            return;
        }
        this.#invite = null;
        this.#listeners.abort();
        this.#remember(null);
        clearTimeout(this.#expiry);
        clearTimeout(this.#retry);
        this.#retry = undefined;
        this.#delay = 500;
        this.#sharing = this.#suspended = false;
    }
    /** Release the established room to the game without aborting its signal. */
    complete() {
        this.#clear();
        this.#attempt = null;
    }
    /** Cancel the pending wait. Safe after handoff. */
    cancel() {
        this.#clear();
        this.#stopAttempt();
    }
}
