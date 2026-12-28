/**
 * Bridges effective device changes to an existing command submission path, without owning
 * simulation time, player sequence, transport or input encoding. Call flush() for analog changes.
 * submit(payload) must return true on local send acceptance. A rejected edge is reported, never replayed.
 */
export function createMultiplayerInputBridge(options = {}) {
    return new MultiplayerInputBridge(options);
}

class MultiplayerInputBridge {
    #readHeld;
    #encodeEdge;
    #submit;
    #onRejected;
    #unsubscribe;
    #last = null;
    #disposed = false;

    constructor({ actions, readHeld, encodeEdge = () => null, submit, onRejected }) {
        if (
            typeof actions?.subscribe !== 'function' ||
            typeof readHeld !== 'function' ||
            typeof encodeEdge !== 'function' ||
            typeof submit !== 'function' ||
            typeof onRejected !== 'function'
        ) {
            throw new TypeError('Input bridge requires action subscription, codec, submission and rejection callbacks');
        }
        this.#readHeld = readHeld;
        this.#encodeEdge = encodeEdge;
        this.#submit = submit;
        this.#onRejected = onRejected;
        this.#unsubscribe = actions.subscribe((event) => this.#onAction(event));
        Object.freeze(this);
    }

    static #requireBytes(payload) {
        if (!(payload instanceof Uint8Array)) {
            throw new TypeError('Input payload must be a Uint8Array');
        }
    }

    #onAction(event) {
        if (this.#disposed) {
            return;
        }
        const ENCODE = this.#encodeEdge;
        const EDGE = ENCODE(event);
        if (EDGE == null) {
            this.flush();
        } else {
            this.command(EDGE);
        }
    }

    #reject(kind, payload) {
        const NOTIFY = this.#onRejected;
        NOTIFY({ kind, payload: payload.slice() });
        return false;
    }

    #send(kind, payload) {
        const SUBMIT = this.#submit;
        return SUBMIT(payload) === true || this.#reject(kind, payload);
    }

    // Public operations also work as standalone callbacks on the frozen handle.
    flush = () => {
        if (this.#disposed) {
            return false;
        }
        const READ_HELD = this.#readHeld;
        const PAYLOAD = READ_HELD();
        MultiplayerInputBridge.#requireBytes(PAYLOAD);
        if (this.#last?.length === PAYLOAD.length && this.#last.every((value, index) => value === PAYLOAD[index])) {
            return true;
        }
        const COPY = PAYLOAD.slice();
        if (!this.#send('held', PAYLOAD)) {
            return false;
        }
        this.#last = COPY;
        return true;
    };

    command = (payload) => {
        if (this.#disposed) {
            return false;
        }
        MultiplayerInputBridge.#requireBytes(payload);
        if (!this.flush()) {
            return this.#reject('edge', payload);
        }
        return this.#send('edge', payload);
    };

    dispose = () => {
        if (!this.#disposed) {
            this.#disposed = true;
            const UNSUBSCRIBE = this.#unsubscribe;
            UNSUBSCRIBE();
            this.#last = null;
        }
    };
}
