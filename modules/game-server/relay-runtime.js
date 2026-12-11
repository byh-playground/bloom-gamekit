// Sockets, routing, and concrete game rules are injected by the consumer.
export function createRelayRuntime({
    createCore,
    tickMs,
    onError = () => {},
    schedule = setInterval,
    cancel = clearInterval,
} = {}) {
    if (typeof createCore !== 'function' || !Number.isFinite(tickMs) || tickMs <= 0) {
        throw new TypeError('Invalid relay runtime options');
    }
    let core = null;
    let timer = null;
    let closed = false;

    function stopTimer() {
        if (timer !== null) {
            cancel(timer);
            timer = null;
        }
    }

    function report(error) {
        try {
            onError(error);
        } catch {
            // A failed logger must not prevent connection and timer cleanup.
        }
    }

    function release() {
        stopTimer();
        const OLD = core;
        core = null;
        try {
            OLD?.close();
        } catch (error) {
            report(error);
        }
    }

    function pulse(due) {
        try {
            if (due === undefined) {
                core.pulse();
            } else {
                if (!Number.isSafeInteger(due) || due < 1) {
                    throw new RangeError('Relay pulse due must be a positive safe integer');
                }
                core.pulse(due);
            }
            if (!core.size) {
                stopTimer();
            }
        } catch (error) {
            release();
            report(error);
        }
    }

    function getCore() {
        if (closed) {
            throw new Error('Relay closed');
        }
        if (!core) {
            core = createCore();
        }
        return core;
    }

    return {
        connect(socket) {
            const CORE = getCore();
            try {
                const CONNECTED = CORE.connect(socket);
                if (CORE.size && timer === null) {
                    timer = schedule(pulse, tickMs);
                }
                return CONNECTED;
            } catch (error) {
                release();
                report(error);
                throw error;
            }
        },
        inspect: getCore,
        close() {
            closed = true;
            release();
        },
    };
}
