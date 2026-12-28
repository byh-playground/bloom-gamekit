import { bytes, integer } from '../deterministic/utilities.js';

/** Reliable binary carrier for an already-created WebSocket. No retry queue or game state. */
export function createWebSocketTransport(...args) {
    return new WebSocketTransport().open(...args);
}
class WebSocketTransport {
    #socket;
    #maxMessageBytes;
    #maxBufferedBytes;
    #onError;
    #listeners;
    #statusListeners;
    #closed;
    #failed;
    #lastState;
    open({ socket, maxMessageBytes = 1024 * 1024, maxBufferedBytes = 2 * 1024 * 1024, onError = () => {} } = {}) {
        const OWNER = this;
        this.#socket = socket;
        this.#maxMessageBytes = maxMessageBytes;
        this.#maxBufferedBytes = maxBufferedBytes;
        this.#onError = onError;

        if (
            !this.#socket ||
            typeof this.#socket.send !== 'function' ||
            typeof this.#socket.addEventListener !== 'function' ||
            typeof this.#socket.removeEventListener !== 'function' ||
            typeof this.#socket.close !== 'function' ||
            typeof this.#onError !== 'function'
        ) {
            throw new TypeError('WebSocket transport configuration');
        }
        integer(this.#maxMessageBytes, 'WebSocket message limit', 1, 16 * 1024 * 1024);
        integer(this.#maxBufferedBytes, 'WebSocket buffer limit', this.#maxMessageBytes, 64 * 1024 * 1024);
        this.#listeners = new Set();
        this.#statusListeners = new Set();
        this.#closed = false;
        this.#failed = false;

        this.#socket.binaryType = 'arraybuffer';

        this.#socket.addEventListener('message', this.#onMessage);
        this.#socket.addEventListener('open', this.#notify);
        this.#socket.addEventListener('close', this.#notify);
        this.#socket.addEventListener('error', this.#onSocketError);
        this.#lastState = this.#state();
        return {
            get state() {
                return OWNER.#state();
            },
            get bufferedAmount() {
                return OWNER.#socket.bufferedAmount ?? 0;
            },
            send: this.#send,
            subscribe: this.#subscribeAction,
            subscribeStatus: this.#subscribeStatus,
            close: this.#close,
        };
    }
    #report(error) {
        try {
            (0, this.#onError)(error);
        } catch {
            // An observer cannot interrupt delivery or teardown.
        }
    }
    #state() {
        if (this.#closed) {
            return 'closed';
        }
        if (this.#failed) {
            return 'failed';
        }
        if (this.#socket.readyState === 1) {
            return 'open';
        }
        return this.#socket.readyState === 0 ? 'connecting' : 'closed';
    }
    #notify = () => {
        const STATE = this.#state();
        if (this.#lastState === STATE) {
            return;
        }
        this.#lastState = STATE;
        for (const LISTENER of this.#statusListeners) {
            try {
                LISTENER(STATE);
            } catch (error) {
                this.#report(error);
            }
        }
    };
    #onMessage = (event) => {
        if (this.#state() !== 'open') {
            return;
        }
        let data;
        try {
            data = bytes(event.data);
            if (!data.length || data.length > this.#maxMessageBytes) {
                throw new RangeError('WebSocket message size');
            }
        } catch (error) {
            this.#report(error);
            return;
        }
        for (const LISTENER of this.#listeners) {
            try {
                LISTENER(data.slice());
            } catch (error) {
                this.#report(error);
            }
        }
    };
    #onSocketError = () => {
        this.#failed = true;
        this.#notify();
        this.#report(new Error('WebSocket connection failed'));
    };
    #subscribe(set, listener) {
        if (this.#closed || typeof listener !== 'function') {
            throw new TypeError('WebSocket transport subscriber');
        }
        set.add(listener);
        return () => set.delete(listener);
    }
    #send = (data) => {
        const DATA = bytes(data);
        if (!DATA.length || DATA.length > this.#maxMessageBytes) {
            throw new RangeError('WebSocket message size');
        }
        if (this.#state() !== 'open' || (this.#socket.bufferedAmount ?? 0) + DATA.length > this.#maxBufferedBytes) {
            return false;
        }
        try {
            return this.#socket.send(DATA) !== false;
        } catch (error) {
            this.#failed = true;
            this.#notify();
            this.#report(error);
            return false;
        }
    };
    #subscribeAction = (listener) => this.#subscribe(this.#listeners, listener);
    #subscribeStatus = (listener) => this.#subscribe(this.#statusListeners, listener);
    #close = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#socket.removeEventListener('message', this.#onMessage);
        this.#socket.removeEventListener('open', this.#notify);
        this.#socket.removeEventListener('close', this.#notify);
        this.#socket.removeEventListener('error', this.#onSocketError);
        this.#notify();
        this.#listeners.clear();
        this.#statusListeners.clear();
        if (this.#socket.readyState < 2) {
            this.#socket.close();
        }
    };
}
