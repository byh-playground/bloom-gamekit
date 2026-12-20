function requireBytes(payload) {
    if (!(payload instanceof Uint8Array)) {
        throw new TypeError('Input payload must be a Uint8Array');
    }
}

/**
 * Bridges effective device changes to an existing command submission path, without owning
 * simulation time, player sequence, transport or input encoding. Call flush() for analog changes.
 * submit(payload) must return true on local send acceptance. A rejected edge is reported, never replayed.
 */
export function createMultiplayerInputBridge({
    actions,
    readHeld,
    encodeEdge = () => null,
    submit,
    onRejected,
} = {}) {
    if (
        typeof actions?.subscribe !== 'function' ||
        typeof readHeld !== 'function' ||
        typeof encodeEdge !== 'function' ||
        typeof submit !== 'function' ||
        typeof onRejected !== 'function'
    ) {
        throw new TypeError(
            'Input bridge requires action subscription, codec, submission and rejection callbacks',
        );
    }
    let last = null;
    let disposed = false;

    function send(kind, payload) {
        if (submit(payload) === true) {
            return true;
        }
        onRejected({ kind, payload: payload.slice() });
        return false;
    }

    function flush() {
        if (disposed) {
            return false;
        }
        const PAYLOAD = readHeld();
        requireBytes(PAYLOAD);
        if (
            last?.length === PAYLOAD.length &&
            last.every((value, index) => value === PAYLOAD[index])
        ) {
            return true;
        }
        const COPY = PAYLOAD.slice();
        if (!send('held', PAYLOAD)) {
            return false;
        }
        last = COPY;
        return true;
    }

    function command(payload) {
        if (disposed) {
            return false;
        }
        requireBytes(payload);
        if (!flush()) {
            onRejected({ kind: 'edge', payload: payload.slice() });
            return false;
        }
        return send('edge', payload);
    }

    const UNSUBSCRIBE = actions.subscribe((event) => {
        if (disposed) {
            return;
        }
        const EDGE = encodeEdge(event);
        if (EDGE == null) {
            flush();
        } else {
            command(EDGE);
        }
    });

    return Object.freeze({
        flush,
        command,
        dispose() {
            if (!disposed) {
                disposed = true;
                UNSUBSCRIBE();
                last = null;
            }
        },
    });
}
