import { bytes, integer } from '../deterministic/utilities.js';

/** Reliable binary carrier for an already-created WebSocket. No retry queue or game state. */
export function createWebSocketTransport({
    socket,
    maxMessageBytes = 1024 * 1024,
    maxBufferedBytes = 2 * 1024 * 1024,
    onError = () => {},
} = {}) {
    if (
        !socket ||
        typeof socket.send !== 'function' ||
        typeof socket.addEventListener !== 'function' ||
        typeof socket.removeEventListener !== 'function' ||
        typeof socket.close !== 'function' ||
        typeof onError !== 'function'
    ) {
        throw new TypeError('WebSocket transport configuration');
    }
    integer(maxMessageBytes, 'WebSocket message limit', 1, 16 * 1024 * 1024);
    integer(maxBufferedBytes, 'WebSocket buffer limit', maxMessageBytes, 64 * 1024 * 1024);
    const LISTENERS = new Set();
    const STATUS_LISTENERS = new Set();
    let closed = false;
    let failed = false;
    let lastState;
    socket.binaryType = 'arraybuffer';

    function report(error) {
        try {
            onError(error);
        } catch {
            // An observer cannot interrupt delivery or teardown.
        }
    }

    function state() {
        if (closed) {
            return 'closed';
        }
        if (failed) {
            return 'failed';
        }
        if (socket.readyState === 1) {
            return 'open';
        }
        return socket.readyState === 0 ? 'connecting' : 'closed';
    }

    function notify() {
        const STATE = state();
        if (lastState === STATE) {
            return;
        }
        lastState = STATE;
        for (const LISTENER of STATUS_LISTENERS) {
            try {
                LISTENER(STATE);
            } catch (error) {
                report(error);
            }
        }
    }

    function onMessage(event) {
        if (state() !== 'open') {
            return;
        }
        let data;
        try {
            data = bytes(event.data);
            if (!data.length || data.length > maxMessageBytes) {
                throw new RangeError('WebSocket message size');
            }
        } catch (error) {
            report(error);
            return;
        }
        for (const LISTENER of LISTENERS) {
            try {
                LISTENER(data.slice());
            } catch (error) {
                report(error);
            }
        }
    }

    function onSocketError() {
        failed = true;
        notify();
        report(new Error('WebSocket connection failed'));
    }

    function subscribe(set, listener) {
        if (closed || typeof listener !== 'function') {
            throw new TypeError('WebSocket transport subscriber');
        }
        set.add(listener);
        return () => set.delete(listener);
    }

    socket.addEventListener('message', onMessage);
    socket.addEventListener('open', notify);
    socket.addEventListener('close', notify);
    socket.addEventListener('error', onSocketError);
    lastState = state();
    return {
        get state() {
            return state();
        },
        get bufferedAmount() {
            return socket.bufferedAmount ?? 0;
        },
        send(data) {
            const DATA = bytes(data);
            if (!DATA.length || DATA.length > maxMessageBytes) {
                throw new RangeError('WebSocket message size');
            }
            if (
                state() !== 'open' ||
                (socket.bufferedAmount ?? 0) + DATA.length > maxBufferedBytes
            ) {
                return false;
            }
            try {
                return socket.send(DATA) !== false;
            } catch (error) {
                failed = true;
                notify();
                report(error);
                return false;
            }
        },
        subscribe: (listener) => subscribe(LISTENERS, listener),
        subscribeStatus: (listener) => subscribe(STATUS_LISTENERS, listener),
        close() {
            if (closed) {
                return;
            }
            closed = true;
            socket.removeEventListener('message', onMessage);
            socket.removeEventListener('open', notify);
            socket.removeEventListener('close', notify);
            socket.removeEventListener('error', onSocketError);
            notify();
            LISTENERS.clear();
            STATUS_LISTENERS.clear();
            if (socket.readyState < 2) {
                socket.close();
            }
        },
    };
}
