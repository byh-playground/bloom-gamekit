import { createSharedFrameLane, createSharedFrameReader, createTransferFrameReader } from './frame-lanes.js';
import { bindSimulationEndpoint, WIRE_VERSION } from './runtime.js';
export { installSimulationWorker } from './runtime.js';

const MODES = ['shared', 'transfer', 'inline'];
const CLOSE_TIMEOUT_MS = 500;
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

// Prepare allocates transport only. A start request is the point of no return:
// at this point the game factory may open a socket or create authoritative state.
function connect(port, stop, mode, options, markStarted, canTransfer = mode === 'transfer') {
    const SHARED = mode === 'shared' ? createSharedFrameLane(options.frameBytes) : null;
    let reader = SHARED
        ? createSharedFrameReader(SHARED)
        : createTransferFrameReader(options.frameBytes, (buffer) => {
              port.postMessage({ kind: 'recycle', buffer }, canTransfer ? [buffer] : []);
          });
    return new Promise((resolve, reject) => {
        let phase = 'preparing';
        let notifyClosed;
        let transferProven = !canTransfer;
        let closePromise;
        const START_TIMEOUT = setTimeout(
            () => fail(new Error('Simulation startup timed out')),
            options.startupTimeoutMs,
        );
        let closeTimeout = null;

        function dispose() {
            phase = 'closed';
            clearTimeout(START_TIMEOUT);
            clearTimeout(closeTimeout);
            port.onmessage = port.onmessageerror = null;
            if ('onerror' in port) {
                port.onerror = null;
            }
            // The endpoint is already closing. Do not send newly recycled buffers into a dead worker.
            reader = null;
            try {
                stop();
            } finally {
                notifyClosed?.();
            }
        }
        function fail(error) {
            const PREVIOUS = phase;
            if (PREVIOUS === 'closed') {
                return;
            }
            dispose();
            if (PREVIOUS === 'running') {
                options.onError(error);
            } else if (PREVIOUS !== 'closing') {
                reject(error);
            }
        }
        const API = Object.freeze({
            mode,
            send(command) {
                if (phase !== 'running') {
                    return false;
                }
                port.postMessage({ kind: 'command', command });
                return true;
            },
            readFrame(visit) {
                return phase === 'running' && reader.read(visit);
            },
            close() {
                if (closePromise) {
                    return closePromise;
                }
                if (phase === 'closed') {
                    return Promise.resolve();
                }
                phase = 'closing';
                closePromise = new Promise((done) => {
                    notifyClosed = done;
                    closeTimeout = setTimeout(dispose, CLOSE_TIMEOUT_MS);
                    try {
                        port.postMessage({ kind: 'close' });
                    } catch {
                        // A dead transport cannot reply; clean up immediately.
                        dispose();
                    }
                });
                return closePromise;
            },
        });
        port.onmessage = ({ data }) => {
            if (data?.kind === 'error') {
                fail(new Error(data.message));
            } else if (phase === 'closing' && data?.kind === 'closed') {
                dispose();
            } else if (data?.kind === 'transfer-proof' && phase === 'preparing') {
                transferProven = data.probe instanceof ArrayBuffer && data.probe.byteLength === 1;
            } else if (data?.kind === 'prepared' && phase === 'preparing') {
                if (!transferProven) {
                    fail(new Error('Simulation endpoint cannot transfer buffers'));
                    return;
                }
                if (data.version !== WIRE_VERSION) {
                    fail(new Error('Simulation endpoint version mismatch'));
                    return;
                }
                try {
                    port.postMessage({ kind: 'start', init: options.init });
                    markStarted();
                    phase = 'starting';
                } catch (error) {
                    fail(error);
                }
            } else if (data?.kind === 'ready' && phase === 'starting') {
                phase = 'running';
                clearTimeout(START_TIMEOUT);
                resolve(API);
            } else if (phase === 'running' || phase === 'starting') {
                if (data?.kind === 'frame' && !SHARED) {
                    try {
                        reader.receive(data.buffer);
                    } catch (error) {
                        fail(error);
                    }
                } else if (data?.kind === 'event') {
                    options.onEvent(data.event);
                }
            }
        };
        port.onmessageerror = () => fail(new Error('Simulation message could not be decoded'));
        if ('onerror' in port) {
            port.onerror = (event) => fail(new Error(event.message || 'Simulation worker failed'));
        }
        try {
            const PROBE = canTransfer ? new ArrayBuffer(1) : null;
            port.postMessage(
                {
                    kind: 'prepare',
                    version: WIRE_VERSION,
                    frameBytes: options.frameBytes,
                    shared: SHARED,
                    probe: PROBE,
                },
                PROBE ? [PROBE] : [],
            );
            if (PROBE?.byteLength) {
                fail(new Error('Simulation buffer transfer did not detach its sender'));
            }
        } catch (error) {
            fail(error);
        }
    });
}

function supportsLocalTransfer() {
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
function startInline(options, markStarted) {
    const CHANNEL = new MessageChannel();
    const CLOSE = bindSimulationEndpoint(CHANNEL.port2, options.createRuntime);
    return connect(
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
        supportsLocalTransfer(),
    );
}

/**
 * Run one game-owned simulation instance. Auto-downgrade is permitted before
 * sending start only; a live authority is never replaced by an empty fallback.
 */
export async function createSimulationHost({
    workerUrl,
    frameBytes,
    createRuntime,
    loadInlineRuntime,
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
    if (
        (createRuntime !== undefined && typeof createRuntime !== 'function') ||
        (loadInlineRuntime !== undefined && typeof loadInlineRuntime !== 'function') ||
        (createRuntime !== undefined && loadInlineRuntime !== undefined)
    ) {
        throw new TypeError('Supply one valid inline runtime factory or lazy loader');
    }
    const CAN_WORKER = workerUrl != null && typeof globalThis.Worker === 'function';
    const CAN_SHARE = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function';
    const OPTIONS = { frameBytes, onEvent, onError, init, startupTimeoutMs };
    const FALLBACK = mode === 'auto' ? MODES : [mode];
    let failure;
    for (const CANDIDATE of FALLBACK) {
        if (CANDIDATE === 'inline' && !createRuntime && !loadInlineRuntime) {
            continue;
        }
        if (CANDIDATE !== 'inline' && (!CAN_WORKER || (CANDIDATE === 'shared' && !CAN_SHARE))) {
            continue;
        }
        let worker;
        let started = false;
        function markStarted() {
            started = true;
        }
        try {
            if (CANDIDATE === 'inline') {
                const FACTORY = createRuntime ?? (await loadInlineRuntime());
                if (typeof FACTORY !== 'function') {
                    throw new TypeError('loadInlineRuntime must resolve to the inline runtime factory');
                }
                return await startInline({ ...OPTIONS, createRuntime: FACTORY }, markStarted);
            }
            worker = new Worker(workerUrl, { type: 'module', name: 'gamekit-simulation' });
            return await connect(
                worker,
                () => {
                    worker.terminate();
                    worker = null;
                },
                CANDIDATE,
                OPTIONS,
                markStarted,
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
