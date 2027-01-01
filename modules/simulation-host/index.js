import { FrameLane, SharedFrameReader, TransferFrameReader } from './frame-lanes.js';
import { SimulationEndpoint, WIRE_VERSION } from './runtime.js';
export { installSimulationWorker } from './runtime.js';
export { bindSimulationPacketTransport, createSimulationPacketTransport } from './packet-transport.js';

const MODES = ['shared', 'transfer', 'inline'];
const CLOSE_TIMEOUT_MS = 500;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

// Prepare allocates transport only. A start request is the point of no return:
// at this point the game factory may open a socket or create authoritative state.
class SimulationConnection {
    #port;
    #stop;
    #options;
    #markStarted;
    #canTransfer;
    #shared;
    #reader;
    #phase = 'booting';
    #notifyClosed;
    #handledBoundary = 0;
    #handlingBoundary = false;
    #transferProven;
    #closePromise;
    #closeTimeout = null;
    #startTimeout;
    #resolve;
    #reject;
    // The handle itself is immutable. The three public callbacks can be passed detached.
    mode;

    static connect(port, stop, mode, options, markStarted, canTransfer) {
        return new SimulationConnection(port, stop, mode, options, markStarted, canTransfer).#connect();
    }

    constructor(port, stop, mode, options, markStarted, canTransfer = mode === 'transfer') {
        this.#port = port;
        this.#stop = stop;
        this.#options = options;
        this.#markStarted = markStarted;
        this.#canTransfer = canTransfer;
        this.#transferProven = !canTransfer;
        this.#shared = mode === 'shared' ? FrameLane.createShared(options.frameBytes) : null;
        this.#reader = this.#shared
            ? new SharedFrameReader(this.#shared)
            : new TransferFrameReader(options.frameBytes, (buffer) => {
                  port.postMessage({ kind: 'recycle', buffer }, canTransfer ? [buffer] : []);
              });
        this.mode = mode;
        Object.freeze(this);
    }
    #connect() {
        return new Promise((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
            this.#startTimeout = setTimeout(
                () => this.#fail(new Error('Simulation startup timed out')),
                this.#options.startupTimeoutMs,
            );
            this.#port.onmessage = this.#receive;
            this.#port.onmessageerror = () => this.#fail(new Error('Simulation message could not be decoded'));
            if ('onerror' in this.#port) {
                this.#port.onerror = (event) =>
                    this.#fail(event.error ?? new Error(event.message || 'Simulation worker failed'));
            }
        });
    }
    #dispose() {
        this.#phase = 'closed';
        clearTimeout(this.#startTimeout);
        clearTimeout(this.#closeTimeout);
        this.#port.onmessage = this.#port.onmessageerror = null;
        if ('onerror' in this.#port) {
            this.#port.onerror = null;
        }
        // The endpoint is already closing. Do not send newly recycled buffers into a dead worker.
        this.#reader = null;
        this.#shared = null;
        try {
            this.#stop();
            return null;
        } catch (error) {
            return error;
        } finally {
            this.#port = this.#stop = this.#options = this.#markStarted = null;
            this.#startTimeout = this.#closeTimeout = null;
            this.#resolve = this.#reject = null;
            this.#notifyClosed?.();
            this.#notifyClosed = null;
        }
    }
    #closeTransport() {
        const OPTIONS = this.#options;
        const ERROR = this.#dispose();
        if (ERROR) {
            OPTIONS.onError(ERROR);
        }
    }
    #fail(error) {
        const PREVIOUS = this.#phase;
        if (PREVIOUS === 'closed') {
            return;
        }
        const OPTIONS = this.#options;
        const REJECT = this.#reject;
        const CLEANUP_ERROR = this.#dispose();
        const FAILURE = CLEANUP_ERROR ? new AggregateError([error, CLEANUP_ERROR], error.message) : error;
        if (PREVIOUS === 'running' || PREVIOUS === 'closing') {
            OPTIONS.onError(FAILURE);
        } else {
            REJECT(FAILURE);
        }
    }

    send = (command, transfer = []) => {
        if (this.#phase !== 'running') {
            return false;
        }
        this.#port.postMessage({ kind: 'command', command }, transfer);
        return true;
    };
    readFrame = (visit) => {
        return this.#phase === 'running' && !this.#handlingBoundary && this.#reader.read(visit, this.#handledBoundary);
    };
    close = () => {
        if (this.#closePromise) {
            return this.#closePromise;
        }
        if (this.#phase === 'closed') {
            return Promise.resolve();
        }
        this.#phase = 'closing';
        this.#closePromise = new Promise((done) => {
            this.#notifyClosed = done;
            this.#closeTimeout = setTimeout(() => this.#closeTransport(), CLOSE_TIMEOUT_MS);
            try {
                this.#port.postMessage({ kind: 'close' });
            } catch {
                // A dead transport cannot reply; clean up immediately.
                this.#closeTransport();
            }
        });
        return this.#closePromise;
    };

    #prepare(data) {
        if (data.version !== WIRE_VERSION) {
            this.#fail(new Error('Simulation endpoint version mismatch'));
            return;
        }
        this.#phase = 'preparing';
        try {
            const PROBE = this.#canTransfer ? new ArrayBuffer(1) : null;
            this.#port.postMessage(
                {
                    kind: 'prepare',
                    version: WIRE_VERSION,
                    frameBytes: this.#options.frameBytes,
                    shared: this.#shared,
                    probe: PROBE,
                    runtimeModuleUrl: this.#options.runtimeModuleUrl,
                },
                PROBE ? [PROBE] : [],
            );
            if (PROBE?.byteLength) {
                this.#fail(new Error('Simulation buffer transfer did not detach its sender'));
            }
        } catch (error) {
            this.#fail(error);
        }
    }

    #receive = ({ data }) => {
        if (data?.kind === 'error') {
            this.#fail(SimulationEndpoint.readError(data));
        } else if (this.#phase === 'closing' && data?.kind === 'closed') {
            this.#closeTransport();
        } else if (data?.kind === 'boot' && this.#phase === 'booting') {
            this.#prepare(data);
        } else if (data?.kind === 'transfer-proof' && this.#phase === 'preparing') {
            this.#transferProven = data.probe instanceof ArrayBuffer && data.probe.byteLength === 1;
        } else if (data?.kind === 'prepared' && this.#phase === 'preparing') {
            if (!this.#transferProven) {
                this.#fail(new Error('Simulation endpoint cannot transfer buffers'));
                return;
            }
            if (data.version !== WIRE_VERSION) {
                this.#fail(new Error('Simulation endpoint version mismatch'));
                return;
            }
            try {
                this.#port.postMessage({ kind: 'start', init: this.#options.init });
                this.#markStarted();
                // postMessage cloned the payload. Only failed pre-start attempts need it for retry.
                this.#options.init = undefined;
                this.#markStarted = null;
                this.#phase = 'starting';
            } catch (error) {
                this.#fail(error);
            }
        } else if (data?.kind === 'ready' && this.#phase === 'starting') {
            this.#phase = 'running';
            clearTimeout(this.#startTimeout);
            this.#startTimeout = null;
            this.#resolve(this);
            this.#resolve = this.#reject = null;
        } else if (this.#phase === 'running' || this.#phase === 'starting') {
            if (data?.kind === 'frame' && !this.#shared) {
                try {
                    this.#reader.receive(data.buffer, data.boundary);
                } catch (error) {
                    this.#fail(error);
                }
            } else if (data?.kind === 'frame-boundary') {
                if (data.boundary !== this.#handledBoundary + 1) {
                    this.#fail(new Error('Simulation frame boundary is out of order'));
                    return;
                }
                this.#handlingBoundary = true;
                try {
                    const RESULT = this.#options.onEvent(data.event);
                    if (typeof RESULT?.then === 'function') {
                        throw new TypeError('Simulation frame boundary must be applied synchronously');
                    }
                    this.#handledBoundary = data.boundary;
                } catch (error) {
                    this.#fail(error);
                } finally {
                    this.#handlingBoundary = false;
                }
            } else if (data?.kind === 'event') {
                this.#options.onEvent(data.event);
            }
        }
    };
}

class SimulationHost {
    static #supportsLocalTransfer() {
        const CHANNEL = new MessageChannel();
        try {
            const PROBE = new ArrayBuffer(1);
            CHANNEL.port1.postMessage(PROBE, [PROBE]);
            return PROBE.byteLength === 0;
        } catch {
            // A browser can support MessageChannel without transferable buffers.
            return false;
        } finally {
            CHANNEL.port1.close();
            CHANNEL.port2.close();
        }
    }
    static #startInline(options, markStarted) {
        const CHANNEL = new MessageChannel();
        const CLOSE = new SimulationEndpoint(CHANNEL.port2).close;
        return SimulationConnection.connect(
            CHANNEL.port1,
            () => {
                try {
                    CLOSE();
                } finally {
                    CHANNEL.port1.close();
                    CHANNEL.port2.close();
                }
            },
            'inline',
            options,
            markStarted,
            SimulationHost.#supportsLocalTransfer(),
        );
    }

    /**
     * Run one game-owned simulation instance. Auto-downgrade is permitted before
     * sending start only; a live authority is never replaced by an empty fallback.
     */
    static async createSimulationHost({
        workerUrl = new URL('./simulation-host-worker.js', import.meta.url),
        runtimeModuleUrl,
        frameBytes,
        onEvent = () => {},
        onError = () => {},
        init,
        mode = 'auto',
        startupTimeoutMs = 4000,
    } = {}) {
        if (!Number.isSafeInteger(frameBytes) || frameBytes < 1 || frameBytes > MAX_FRAME_BYTES) {
            throw new RangeError('Simulation frameBytes must be an integer from 1 through 8388608');
        }
        if (mode !== 'auto' && !MODES.includes(mode)) {
            throw new RangeError('Unknown simulation mode');
        }
        if (
            typeof onEvent !== 'function' ||
            typeof onError !== 'function' ||
            !Number.isFinite(startupTimeoutMs) ||
            startupTimeoutMs <= 0
        ) {
            throw new TypeError('Invalid simulation host callbacks or timeout');
        }
        if (runtimeModuleUrl == null) {
            throw new TypeError('A simulation runtime module URL is required for every adapter');
        }
        const RUNTIME_URL = new URL(runtimeModuleUrl, globalThis.location?.href);
        if (!['http:', 'https:', 'blob:'].includes(RUNTIME_URL.protocol)) {
            throw new TypeError('Simulation runtime must have a browser module URL');
        }
        const CAN_WORKER = workerUrl != null && typeof globalThis.Worker === 'function';
        const CAN_SHARE = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
        const OPTIONS = { frameBytes, onEvent, onError, init, startupTimeoutMs, runtimeModuleUrl: RUNTIME_URL.href };
        const FALLBACK = mode === 'auto' ? MODES : [mode];
        let failure;
        for (const CANDIDATE of FALLBACK) {
            if (CANDIDATE !== 'inline' && (!CAN_WORKER || (CANDIDATE === 'shared' && !CAN_SHARE))) {
                continue;
            }
            let worker;
            let started = false;
            const MARK_STARTED = () => {
                started = true;
            };
            try {
                if (CANDIDATE === 'inline') {
                    return await SimulationHost.#startInline(OPTIONS, MARK_STARTED);
                }
                worker = new Worker(workerUrl, { type: 'module', name: 'gamekit-simulation' });
                return await SimulationConnection.connect(
                    worker,
                    () => {
                        worker.terminate();
                        worker = null;
                    },
                    CANDIDATE,
                    OPTIONS,
                    MARK_STARTED,
                );
            } catch (error) {
                worker?.terminate();
                if (started || mode !== 'auto') {
                    throw error;
                }
                failure = error;
            }
        }
        throw failure ?? new Error('No supported simulation adapter');
    }
}
const { createSimulationHost: CREATE_SIMULATION_HOST } = SimulationHost;
export { CREATE_SIMULATION_HOST as createSimulationHost };

export { WorkerPacketRoute } from './worker-packet-route.js';
