export const CHANNEL_JOIN_CLOSE_CODES = Object.freeze({
    versionMismatch: 4409,
    invalidSession: 4410,
    retryLater: 1013,
});

/** Interpret a channel relay close without treating unknown failures as expired seats. */
export function classifyChannelClose(code) {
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
export function matchesMultiplayerVersion(local, remote) {
    return (
        typeof local?.protocol === 'string' &&
        local.protocol.length > 0 &&
        local.protocol === remote?.protocol &&
        (local.version === undefined ||
            (typeof local.version === 'string' &&
                local.version.length > 0 &&
                local.version === remote.version))
    );
}

// A health probe is a port. Any provider may implement ({ signal }) => report.
export function createMultiplayerAvailability({ probe, protocol, version, timeoutMs = 2500 } = {}) {
    if (
        typeof probe !== 'function' ||
        typeof protocol !== 'string' ||
        !protocol ||
        (version !== undefined && (typeof version !== 'string' || !version)) ||
        !Number.isFinite(timeoutMs) ||
        timeoutMs <= 0
    ) {
        throw new TypeError('Invalid multiplayer availability options');
    }
    let state = Object.freeze({ status: 'idle', canJoin: false });
    let pending = null;
    let poll = null;
    let closed = false;
    const LISTENERS = new Set();
    const EXPECTED = { protocol, version };

    function set(status) {
        if (state.status === status) {
            return state;
        }
        const NEXT = Object.freeze({ status, canJoin: status === 'ready' });
        state = NEXT;
        for (const LISTENER of LISTENERS) {
            try {
                LISTENER(NEXT);
            } catch {
                // A UI observer must not interrupt checks or teardown.
            }
        }
        return NEXT;
    }

    function check() {
        if (closed) {
            return Promise.resolve(state);
        }
        if (pending) {
            return pending.result;
        }
        const CONTROLLER = new AbortController();
        let timer;
        const CANCEL = () => CONTROLLER.abort();
        const STOPPED = new Promise((resolve) => {
            CONTROLLER.signal.addEventListener('abort', () => resolve('unavailable'), {
                once: true,
            });
            timer = setTimeout(CANCEL, timeoutMs);
        });
        const REPORT = Promise.resolve()
            .then(() => probe({ signal: CONTROLLER.signal }))
            .then(
                (report) => {
                    if (
                        !report ||
                        typeof report.protocol !== 'string' ||
                        typeof report.available !== 'boolean'
                    ) {
                        return 'unavailable';
                    }
                    if (!matchesMultiplayerVersion(EXPECTED, report)) {
                        return 'incompatible';
                    }
                    return report.available ? 'ready' : 'unavailable';
                },
                () => 'unavailable',
            );
        const RESULT = Promise.race([REPORT, STOPPED]).then((status) => {
            clearTimeout(timer);
            if (pending?.result !== RESULT) {
                return state;
            }
            pending = null;
            return set(status);
        });
        pending = { result: RESULT, cancel: CANCEL };
        if (state.status === 'idle') {
            set('checking');
        }
        return RESULT;
    }

    function stop() {
        if (poll !== null) {
            clearInterval(poll);
            poll = null;
        }
    }

    return {
        get state() {
            return state;
        },
        check,
        subscribe(listener) {
            if (closed || typeof listener !== 'function') {
                throw new TypeError('Invalid multiplayer availability subscriber');
            }
            LISTENERS.add(listener);
            return () => LISTENERS.delete(listener);
        },
        start(intervalMs = 5000) {
            if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
                throw new RangeError('Invalid health check interval');
            }
            if (closed || poll !== null) {
                return;
            }
            poll = setInterval(check, intervalMs);
            void check();
        },
        stop,
        close() {
            closed = true;
            stop();
            pending?.cancel();
            pending = null;
            const CLOSED = set('closed');
            LISTENERS.clear();
            return CLOSED;
        },
    };
}

export function createHttpMultiplayerProbe({ url, fetchImpl = globalThis.fetch } = {}) {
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
