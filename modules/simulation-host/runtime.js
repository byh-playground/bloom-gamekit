import { createSharedFrameWriter, createTransferFrameWriter } from './frame-lanes.js';

export const WIRE_VERSION = 1;

/** One endpoint, owned by a worker or by its inline MessagePort. */
export function bindSimulationEndpoint(port, createRuntime) {
    if (typeof createRuntime !== 'function') {
        throw new TypeError('Simulation runtime factory is required');
    }
    let phase = 'new';
    let writer;
    let runtime;
    const POST = (message, transfer) => port.postMessage(message, transfer ?? []);
    const IO = Object.freeze({
        publish(write) {
            return (phase === 'starting' || phase === 'running') && writer.publish(write);
        },
        emit(event) {
            if (phase === 'starting' || phase === 'running') {
                POST({ kind: 'event', event });
            }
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
            POST({ kind: 'error', message: String(error?.message ?? error) });
        }
    }

    port.onmessage = ({ data }) => {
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
                          POST({ kind: 'frame', buffer }, CAN_TRANSFER ? [buffer] : []);
                      });
                phase = 'prepared';
                POST({ kind: 'prepared', version: WIRE_VERSION });
            } else if (data?.kind === 'start' && phase === 'prepared') {
                phase = 'starting';
                runtime = createRuntime(IO, data.init);
                if (typeof runtime?.command !== 'function' || typeof runtime.close !== 'function') {
                    throw new TypeError('Simulation factory must synchronously return command and close methods');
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
            fail(error);
        }
    };
    port.onmessageerror = () => fail(new Error('Simulation endpoint could not decode a message'));
    return close;
}

export function installSimulationWorker(createRuntime) {
    if (
        typeof globalThis.DedicatedWorkerGlobalScope !== 'function' ||
        !(globalThis instanceof globalThis.DedicatedWorkerGlobalScope)
    ) {
        throw new Error('Install the simulation endpoint in a dedicated worker');
    }
    bindSimulationEndpoint(globalThis, createRuntime);
}
