// A health probe is a port. Any provider may implement ({ signal }) => report.
export function createMultiplayerAvailability({ probe, protocol, timeoutMs = 2500 } = {}) {
    if (
        typeof probe !== 'function' ||
        typeof protocol !== 'string' ||
        !protocol ||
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
            CONTROLLER.signal.addEventListener('abort', () => resolve('unavailable'), { once: true });
            timer = setTimeout(CANCEL, timeoutMs);
        });
        const REPORT = Promise.resolve()
            .then(() => probe({ signal: CONTROLLER.signal }))
            .then(
                (report) => {
                    if (!report || typeof report.protocol !== 'string' || typeof report.available !== 'boolean') {
                        return 'unavailable';
                    }
                    if (report.protocol !== protocol) {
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
