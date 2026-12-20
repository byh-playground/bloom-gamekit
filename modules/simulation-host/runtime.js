import { createSharedFrameWriter, createTransferFrameWriter } from './frame-lanes.js';

export const WIRE_VERSION = 2;

export function readSimulationError(message) {
    if (message.error instanceof Error) {
        return message.error;
    }
    const ORIGINAL = message.original;
    if (!ORIGINAL || typeof ORIGINAL.message !== 'string') {
        return new Error('Simulation endpoint sent an invalid error');
    }
    // Engines that do not clone Error over postMessage can still retain the original diagnostics.
    const ERROR = new Error(ORIGINAL.message);
    ERROR.name = ORIGINAL.name;
    if (ORIGINAL.stack) {
        ERROR.stack = ORIGINAL.stack;
    }
    return ERROR;
}

/** One endpoint, owned by a worker or by its inline MessagePort. */
export function bindSimulationEndpoint(port) {
    let phase = 'new';
    let writer;
    let runtime;
    let createRuntime;
    let frameBoundary = 0;
    let writingFrame = false;
    const POST = (message, transfer) => port.postMessage(message, transfer ?? []);
    const IO = Object.freeze({
        publish(write) {
            if (phase !== 'starting' && phase !== 'running') {
                return false;
            }
            if (writingFrame) {
                throw new Error('Cannot publish from a frame write callback');
            }
            writingFrame = true;
            try {
                return writer.publish(write, frameBoundary);
            } finally {
                writingFrame = false;
            }
        },
        emit(event) {
            if (phase === 'starting' || phase === 'running') {
                POST({ kind: 'event', event });
            }
        },
        emitFrameBoundary(event) {
            if (phase !== 'starting' && phase !== 'running') {
                return;
            }
            if (writingFrame) {
                throw new Error('Emit a simulation frame boundary before writing the frame');
            }
            const NEXT = frameBoundary + 1;
            if (!Number.isSafeInteger(NEXT)) {
                throw new RangeError('Simulation frame boundary sequence exhausted');
            }
            POST({ kind: 'frame-boundary', event, boundary: NEXT });
            frameBoundary = NEXT;
        },
    });

    function close() {
        if (phase === 'closed') {
            return;
        }
        phase = 'closed';
        port.onmessage = port.onmessageerror = null;
        const ACTIVE = runtime;
        runtime = null;
        ACTIVE?.close?.();
    }
    function fail(error) {
        try {
            close();
        } finally {
            const ORIGINAL =
                error instanceof Error ? error : new Error(String(error), { cause: error });
            try {
                POST({ kind: 'error', error: ORIGINAL });
            } catch {
                POST({
                    kind: 'error',
                    original: {
                        name: ORIGINAL.name,
                        message: ORIGINAL.message,
                        stack: ORIGINAL.stack,
                    },
                });
            }
        }
    }

    port.onmessage = async ({ data }) => {
        try {
            if (data?.kind === 'prepare' && phase === 'new') {
                if (data.version !== WIRE_VERSION) {
                    throw new Error('Simulation host version mismatch');
                }
                const PROBE = data.probe;
                const CAN_TRANSFER = PROBE instanceof ArrayBuffer && PROBE.byteLength === 1;
                if (CAN_TRANSFER) {
                    POST({ kind: 'transfer-proof', probe: PROBE }, [PROBE]);
                    if (PROBE.byteLength !== 0) {
                        throw new Error('Simulation buffer transfer did not detach its worker');
                    }
                } else if (PROBE !== null) {
                    throw new Error('Invalid simulation buffer probe');
                }
                writer = data.shared
                    ? createSharedFrameWriter(data.shared)
                    : createTransferFrameWriter(data.frameBytes, (buffer) => {
                          POST(
                              { kind: 'frame', buffer, boundary: frameBoundary },
                              CAN_TRANSFER ? [buffer] : [],
                          );
                      });
                phase = 'loading';
                const MODULE = await import(data.runtimeModuleUrl);
                if (phase !== 'loading') {
                    return;
                }
                createRuntime = MODULE.createSimulationRuntime;
                if (typeof createRuntime !== 'function') {
                    throw new TypeError('Runtime module must export createSimulationRuntime');
                }
                phase = 'prepared';
                POST({ kind: 'prepared', version: WIRE_VERSION });
            } else if (data?.kind === 'start' && phase === 'prepared') {
                phase = 'starting';
                runtime = createRuntime(IO, data.init);
                if (typeof runtime?.command !== 'function' || typeof runtime.close !== 'function') {
                    throw new TypeError(
                        'Simulation factory must synchronously return command and close methods',
                    );
                }
                phase = 'running';
                POST({ kind: 'ready' });
            } else if (data?.kind === 'command' && phase === 'running') {
                runtime.command(data.command);
            } else if (data?.kind === 'recycle' && phase === 'running') {
                writer.release?.(data.buffer);
            } else if (data?.kind === 'close') {
                close();
                POST({ kind: 'closed' });
            }
        } catch (error) {
            if (phase !== 'closed' || data?.kind === 'close') {
                fail(error);
            }
        }
    };
    port.onmessageerror = () => fail(new Error('Simulation endpoint could not decode a message'));
    // A static dependency can suspend module evaluation. Start the handshake only once the listener is live.
    POST({ kind: 'boot', version: WIRE_VERSION });
    return close;
}

export function installSimulationWorker() {
    if (
        typeof globalThis.DedicatedWorkerGlobalScope !== 'function' ||
        !(globalThis instanceof globalThis.DedicatedWorkerGlobalScope)
    ) {
        throw new Error('Install the simulation endpoint in a dedicated worker');
    }
    bindSimulationEndpoint(globalThis);
}
