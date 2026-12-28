class MultiplayerAvailabilityRules {
    /** Interpret a channel relay close without treating unknown failures as expired seats. */
    static classifyChannelClose(code) {
        switch (code) {
            case CHANNEL_JOIN_CLOSE_CODES.versionMismatch:
                return 'version-mismatch';
            case CHANNEL_JOIN_CLOSE_CODES.invalidSession:
                return 'invalid-session';
            case CHANNEL_JOIN_CLOSE_CODES.retryLater:
                return 'retry-later';
            default:
                return 'connection-lost';
        }
    }

    /** Compare the expected wire protocol and optional exact game version. */
    static matchesMultiplayerVersion(local, remote) {
        return (
            typeof local?.protocol === 'string' &&
            local.protocol.length > 0 &&
            local.protocol === remote?.protocol &&
            (local.version === undefined ||
                (typeof local.version === 'string' && local.version.length > 0 && local.version === remote.version))
        );
    }

    static createHttpMultiplayerProbe({ url, fetchImpl = globalThis.fetch } = {}) {
        const ENDPOINT = new URL(url);
        if (!['http:', 'https:'].includes(ENDPOINT.protocol) || typeof fetchImpl !== 'function') {
            throw new TypeError('HTTP multiplayer health URL required');
        }
        return async ({ signal }) => {
            const RESPONSE = await fetchImpl(ENDPOINT.href, {
                signal,
                cache: 'no-store',
                credentials: 'omit',
                redirect: 'error',
            });
            return RESPONSE.ok ? RESPONSE.json() : null;
        };
    }
}
const CLASSIFY_CHANNEL_CLOSE = MultiplayerAvailabilityRules.classifyChannelClose;
const MATCHES_MULTIPLAYER_VERSION = MultiplayerAvailabilityRules.matchesMultiplayerVersion;
const CREATE_HTTP_MULTIPLAYER_PROBE = MultiplayerAvailabilityRules.createHttpMultiplayerProbe;
export {
    CLASSIFY_CHANNEL_CLOSE as classifyChannelClose,
    MATCHES_MULTIPLAYER_VERSION as matchesMultiplayerVersion,
    CREATE_HTTP_MULTIPLAYER_PROBE as createHttpMultiplayerProbe,
};
export const CHANNEL_JOIN_CLOSE_CODES = Object.freeze({
    versionMismatch: 4409,
    invalidSession: 4410,
    retryLater: 1013,
});

// A health probe is a port. Any provider may implement ({ signal }) => report.
export function createMultiplayerAvailability(...args) {
    return new MultiplayerAvailability().open(...args);
}
class MultiplayerAvailability {
    #probe;
    #timeoutMs;
    #state;
    #pending;
    #poll;
    #closed;
    #listeners;
    #expected;
    open({ probe, protocol, version, timeoutMs = 2500 } = {}) {
        const OWNER = this;
        this.#probe = probe;
        this.#timeoutMs = timeoutMs;

        if (
            typeof this.#probe !== 'function' ||
            typeof protocol !== 'string' ||
            !protocol ||
            (version !== undefined && (typeof version !== 'string' || !version)) ||
            !Number.isFinite(this.#timeoutMs) ||
            this.#timeoutMs <= 0
        ) {
            throw new TypeError('Invalid multiplayer availability options');
        }
        this.#state = Object.freeze({ status: 'idle', canJoin: false });
        this.#pending = null;
        this.#poll = null;
        this.#closed = false;
        this.#listeners = new Set();
        this.#expected = { protocol, version };

        return {
            get state() {
                return OWNER.#state;
            },
            check: this.#check,
            subscribe: this.#subscribe,
            start: this.#start,
            stop: this.#stop,
            close: this.#close,
        };
    }
    #set(status) {
        if (this.#state.status === status) {
            return this.#state;
        }
        const NEXT = Object.freeze({ status, canJoin: status === 'ready' });
        this.#state = NEXT;
        for (const LISTENER of this.#listeners) {
            try {
                LISTENER(NEXT);
            } catch {
                // A UI observer must not interrupt checks or teardown.
            }
        }
        return NEXT;
    }
    #check = () => {
        if (this.#closed) {
            return Promise.resolve(this.#state);
        }
        if (this.#pending) {
            return this.#pending.result;
        }
        const CONTROLLER = new AbortController();
        let timer;
        const CANCEL = () => CONTROLLER.abort();
        const STOPPED = new Promise((resolve) => {
            CONTROLLER.signal.addEventListener('abort', () => resolve('unavailable'), { once: true });
            timer = setTimeout(CANCEL, this.#timeoutMs);
        });
        const REPORT = Promise.resolve()
            .then(() => (0, this.#probe)({ signal: CONTROLLER.signal }))
            .then(
                (report) => {
                    if (!report || typeof report.protocol !== 'string' || typeof report.available !== 'boolean') {
                        return 'unavailable';
                    }
                    if (!MultiplayerAvailabilityRules.matchesMultiplayerVersion(this.#expected, report)) {
                        return 'incompatible';
                    }
                    return report.available ? 'ready' : 'unavailable';
                },
                () => 'unavailable',
            );
        const RESULT = Promise.race([REPORT, STOPPED]).then((status) => {
            clearTimeout(timer);
            if (this.#pending?.result !== RESULT) {
                return this.#state;
            }
            this.#pending = null;
            return this.#set(status);
        });
        this.#pending = { result: RESULT, cancel: CANCEL };
        if (this.#state.status === 'idle') {
            this.#set('checking');
        }
        return RESULT;
    };
    #stop = () => {
        if (this.#poll !== null) {
            clearInterval(this.#poll);
            this.#poll = null;
        }
    };
    #subscribe = (listener) => {
        if (this.#closed || typeof listener !== 'function') {
            throw new TypeError('Invalid multiplayer availability subscriber');
        }
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
    #start = (intervalMs = 5000) => {
        if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
            throw new RangeError('Invalid health check interval');
        }
        if (this.#closed || this.#poll !== null) {
            return;
        }
        this.#poll = setInterval(this.#check, intervalMs);
        void this.#check();
    };
    #close = () => {
        this.#closed = true;
        this.#stop();
        this.#pending?.cancel();
        this.#pending = null;
        const CLOSED = this.#set('closed');
        this.#listeners.clear();
        return CLOSED;
    };
}
