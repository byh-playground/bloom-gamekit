import { SharedFrameWriter, TransferFrameWriter } from './frame-lanes.js';

export const WIRE_VERSION = 2;

/** One endpoint, owned by a worker or by its inline MessagePort. */
export class SimulationEndpoint {
    #phase = 'new';
    #writer;
    #runtime;
    #createRuntime;
    #frameBoundary = 0;
    #writingFrame = false;
    #port;
    #io;
    static readError(message) {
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

    constructor(port) {
        this.#port = port;
        this.#io = Object.freeze({
            publish: this.#publish,
            emit: this.#emit,
            emitFrameBoundary: this.#emitFrameBoundary,
        });
        port.onmessage = this.#receive;
        port.onmessageerror = () => this.#fail(new Error('Simulation endpoint could not decode a message'));
        // A static dependency can suspend module evaluation. Start the handshake only once the listener is live.
        this.#post({ kind: 'boot', version: WIRE_VERSION });
    }
    #post(message, transfer = []) {
        this.#port.postMessage(message, transfer);
    }

    #publish = (write) => {
        if (this.#phase !== 'starting' && this.#phase !== 'running') {
            return false;
        }
        if (this.#writingFrame) {
            throw new Error('Cannot publish from a frame write callback');
        }
        this.#writingFrame = true;
        try {
            return this.#writer.publish(write, this.#frameBoundary);
        } finally {
            this.#writingFrame = false;
        }
    };
    #emit = (event) => {
        if (this.#phase === 'starting' || this.#phase === 'running') {
            this.#post({ kind: 'event', event });
        }
    };
    #emitFrameBoundary = (event) => {
        if (this.#phase !== 'starting' && this.#phase !== 'running') {
            return;
        }
        if (this.#writingFrame) {
            throw new Error('Emit a simulation frame boundary before writing the frame');
        }
        const NEXT = this.#frameBoundary + 1;
        if (!Number.isSafeInteger(NEXT)) {
            throw new RangeError('Simulation frame boundary sequence exhausted');
        }
        this.#post({ kind: 'frame-boundary', event, boundary: NEXT });
        this.#frameBoundary = NEXT;
    };

    close = () => {
        if (this.#phase === 'closed') {
            return;
        }
        this.#phase = 'closed';
        this.#port.onmessage = this.#port.onmessageerror = null;
        const ACTIVE = this.#runtime;
        this.#runtime = null;
        this.#writer = null;
        this.#createRuntime = null;
        ACTIVE?.close?.();
    };
    #fail(error) {
        try {
            this.close();
        } finally {
            const ORIGINAL = error instanceof Error ? error : new Error(String(error), { cause: error });
            try {
                this.#post({ kind: 'error', error: ORIGINAL });
            } catch {
                this.#post({
                    kind: 'error',
                    original: { name: ORIGINAL.name, message: ORIGINAL.message, stack: ORIGINAL.stack },
                });
            }
        }
    }

    #receive = async ({ data }) => {
        try {
            if (data?.kind === 'prepare' && this.#phase === 'new') {
                if (data.version !== WIRE_VERSION) {
                    throw new Error('Simulation host version mismatch');
                }
                const PROBE = data.probe;
                const CAN_TRANSFER = PROBE instanceof ArrayBuffer && PROBE.byteLength === 1;
                if (CAN_TRANSFER) {
                    this.#post({ kind: 'transfer-proof', probe: PROBE }, [PROBE]);
                    if (PROBE.byteLength !== 0) {
                        throw new Error('Simulation buffer transfer did not detach its worker');
                    }
                } else if (PROBE !== null) {
                    throw new Error('Invalid simulation buffer probe');
                }
                this.#writer = data.shared
                    ? new SharedFrameWriter(data.shared)
                    : new TransferFrameWriter(data.frameBytes, (buffer) => {
                          this.#post(
                              { kind: 'frame', buffer, boundary: this.#frameBoundary },
                              CAN_TRANSFER ? [buffer] : [],
                          );
                      });
                this.#phase = 'loading';
                const MODULE = await import(data.runtimeModuleUrl);
                if (this.#phase !== 'loading') {
                    return;
                }
                this.#createRuntime = MODULE.createSimulationRuntime;
                if (typeof this.#createRuntime !== 'function') {
                    throw new TypeError('Runtime module must export createSimulationRuntime');
                }
                this.#phase = 'prepared';
                this.#post({ kind: 'prepared', version: WIRE_VERSION });
            } else if (data?.kind === 'start' && this.#phase === 'prepared') {
                this.#phase = 'starting';
                const CREATE_RUNTIME = this.#createRuntime;
                this.#runtime = CREATE_RUNTIME(this.#io, data.init);
                if (typeof this.#runtime?.command !== 'function' || typeof this.#runtime.close !== 'function') {
                    throw new TypeError('Simulation factory must synchronously return command and close methods');
                }
                this.#phase = 'running';
                this.#post({ kind: 'ready' });
            } else if (data?.kind === 'command' && this.#phase === 'running') {
                this.#runtime.command(data.command);
            } else if (data?.kind === 'recycle' && this.#phase === 'running') {
                this.#writer.release?.(data.buffer);
            } else if (data?.kind === 'close') {
                this.close();
                this.#post({ kind: 'closed' });
            }
        } catch (error) {
            if (this.#phase !== 'closed' || data?.kind === 'close') {
                this.#fail(error);
            }
        }
    };
}
export function installSimulationWorker() {
    if (
        typeof globalThis.DedicatedWorkerGlobalScope !== 'function' ||
        !(globalThis instanceof globalThis.DedicatedWorkerGlobalScope)
    ) {
        throw new Error('Install the simulation endpoint in a dedicated worker');
    }
    new SimulationEndpoint(globalThis);
}
