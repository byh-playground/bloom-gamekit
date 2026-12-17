// modules/simulation-host/frame-lanes.js
var LATEST = 0;
var SLOT_OFFSET = 1;
var NO_FRAME = -1;
var FREE = 0;
var BUSY = 1;
function assertLayout(frameBytes, slots) {
  if (!Number.isSafeInteger(frameBytes) || frameBytes < 1) {
    throw new RangeError("frameBytes must be a positive safe integer");
  }
  if (!Number.isSafeInteger(slots) || slots < 2 || slots > 64) {
    throw new RangeError("slots must be an integer between 2 and 64");
  }
  if (!Number.isSafeInteger(frameBytes * slots)) {
    throw new RangeError("frame storage exceeds safe integer range");
  }
}
function createSharedFrameLane(frameBytes, slots = 3) {
  assertLayout(frameBytes, slots);
  const META = new Int32Array(new SharedArrayBuffer((slots + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT));
  Atomics.store(META, LATEST, NO_FRAME);
  return {
    metadata: META.buffer,
    storage: new SharedArrayBuffer(frameBytes * slots),
    barriers: new SharedArrayBuffer(slots * Float64Array.BYTES_PER_ELEMENT),
    frameBytes,
    slots
  };
}
function sharedViews(lane) {
  const { metadata: METADATA, storage: STORAGE, barriers: BARRIERS, frameBytes: FRAME_BYTES, slots: SLOTS } = lane;
  assertLayout(FRAME_BYTES, SLOTS);
  if (typeof SharedArrayBuffer !== "function" || !(METADATA instanceof SharedArrayBuffer) || !(STORAGE instanceof SharedArrayBuffer) || !(BARRIERS instanceof SharedArrayBuffer) || BARRIERS.byteLength !== SLOTS * Float64Array.BYTES_PER_ELEMENT || METADATA.byteLength !== (SLOTS + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT || STORAGE.byteLength !== FRAME_BYTES * SLOTS) {
    throw new TypeError("Invalid shared frame lane storage");
  }
  return {
    meta: new Int32Array(METADATA),
    barriers: new Float64Array(BARRIERS),
    views: Array.from({ length: SLOTS }, (_, slot) => new Uint8Array(STORAGE, slot * FRAME_BYTES, FRAME_BYTES))
  };
}
function createSharedFrameWriter(lane) {
  const { meta: META, barriers: BARRIERS, views: VIEWS } = sharedViews(lane);
  let cursor = 0;
  let writing = false;
  return {
    /** The view is exclusively writable only during this synchronous callback. */
    publish(write, barrier = 0) {
      if (writing) {
        throw new Error("Cannot publish from a frame write callback");
      }
      for (let i = 0; i < VIEWS.length; i++) {
        const SLOT = (cursor + i) % VIEWS.length;
        if (Atomics.compareExchange(META, SLOT_OFFSET + SLOT, FREE, BUSY) !== FREE) {
          continue;
        }
        cursor = (SLOT + 1) % VIEWS.length;
        writing = true;
        try {
          write(VIEWS[SLOT]);
        } catch (error) {
          Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
          throw error;
        } finally {
          writing = false;
        }
        BARRIERS[SLOT] = barrier;
        const DISPLACED = Atomics.exchange(META, LATEST, SLOT);
        if (DISPLACED !== NO_FRAME) {
          Atomics.store(META, SLOT_OFFSET + DISPLACED, FREE);
        }
        return true;
      }
      return false;
    }
  };
}
function createSharedFrameReader(lane) {
  const { meta: META, barriers: BARRIERS, views: VIEWS } = sharedViews(lane);
  let reading = false;
  return {
    /** The view is read-only by contract; do not retain it after the callback. */
    read(visit, handledBarrier = 0) {
      if (reading) {
        throw new Error("Cannot read from a frame visit callback");
      }
      const SLOT = Atomics.exchange(META, LATEST, NO_FRAME);
      if (SLOT === NO_FRAME) {
        return false;
      }
      if (BARRIERS[SLOT] > handledBarrier) {
        if (Atomics.compareExchange(META, LATEST, NO_FRAME, SLOT) !== NO_FRAME) {
          Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
        }
        return false;
      }
      if (BARRIERS[SLOT] < handledBarrier) {
        Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
        return false;
      }
      reading = true;
      try {
        visit(VIEWS[SLOT]);
        return true;
      } finally {
        reading = false;
        Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
      }
    }
  };
}
function assertFrame(buffer, frameBytes) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== frameBytes) {
    throw new TypeError("Invalid transferable frame buffer");
  }
}
function createTransferFrameWriter(frameBytes, post, slots = 3) {
  assertLayout(frameBytes, slots);
  const AVAILABLE = Array.from({ length: slots }, () => new ArrayBuffer(frameBytes));
  let outstanding = 0;
  let writing = false;
  return {
    /** Write synchronously, then give ownership to post(buffer). */
    publish(write) {
      if (writing) {
        throw new Error("Cannot publish from a frame write callback");
      }
      const BUFFER = AVAILABLE.pop();
      if (!BUFFER) {
        return false;
      }
      writing = true;
      try {
        write(new Uint8Array(BUFFER));
      } catch (error) {
        AVAILABLE.push(BUFFER);
        throw error;
      } finally {
        writing = false;
      }
      outstanding++;
      try {
        post(BUFFER);
      } catch (error) {
        outstanding--;
        AVAILABLE.push(BUFFER.byteLength === frameBytes ? BUFFER : new ArrayBuffer(frameBytes));
        throw error;
      }
      return true;
    },
    /** Return a buffer once, after the reader has finished with it. */
    release(buffer) {
      assertFrame(buffer, frameBytes);
      if (!outstanding || AVAILABLE.includes(buffer)) {
        throw new Error("Unexpected frame buffer return");
      }
      outstanding--;
      AVAILABLE.push(buffer);
    }
  };
}
function createTransferFrameReader(frameBytes, recycle) {
  assertLayout(frameBytes, 2);
  let latest = null;
  let latestBoundary = 0;
  let reading = false;
  let closed = false;
  return {
    receive(buffer, boundary = 0) {
      assertFrame(buffer, frameBytes);
      if (closed) {
        recycle(buffer);
        return;
      }
      const DISPLACED = latest;
      latest = buffer;
      latestBoundary = boundary;
      if (DISPLACED) {
        recycle(DISPLACED);
      }
    },
    /** The view is read-only by contract; do not retain it after the callback. */
    read(visit, handledBoundary = 0) {
      if (reading) {
        throw new Error("Cannot read from a frame visit callback");
      }
      const BUFFER = latest;
      if (!BUFFER) {
        return false;
      }
      if (latestBoundary > handledBoundary) {
        return false;
      }
      latest = null;
      if (latestBoundary < handledBoundary) {
        recycle(BUFFER);
        return false;
      }
      reading = true;
      try {
        visit(new Uint8Array(BUFFER));
        return true;
      } finally {
        reading = false;
        recycle(BUFFER);
      }
    },
    close() {
      closed = true;
      const BUFFER = latest;
      latest = null;
      if (BUFFER) {
        recycle(BUFFER);
      }
    }
  };
}

// modules/simulation-host/runtime.js
var WIRE_VERSION = 2;
function readSimulationError(message) {
  if (message.error instanceof Error) {
    return message.error;
  }
  const ORIGINAL = message.original;
  if (!ORIGINAL || typeof ORIGINAL.message !== "string") {
    return new Error("Simulation endpoint sent an invalid error");
  }
  const ERROR = new Error(ORIGINAL.message);
  ERROR.name = ORIGINAL.name;
  if (ORIGINAL.stack) {
    ERROR.stack = ORIGINAL.stack;
  }
  return ERROR;
}
function bindSimulationEndpoint(port) {
  let phase = "new";
  let writer;
  let runtime;
  let createRuntime;
  let frameBoundary = 0;
  let writingFrame = false;
  const POST = (message, transfer) => port.postMessage(message, transfer ?? []);
  const IO = Object.freeze({
    publish(write) {
      if (phase !== "starting" && phase !== "running") {
        return false;
      }
      if (writingFrame) {
        throw new Error("Cannot publish from a frame write callback");
      }
      writingFrame = true;
      try {
        return writer.publish(write, frameBoundary);
      } finally {
        writingFrame = false;
      }
    },
    emit(event) {
      if (phase === "starting" || phase === "running") {
        POST({ kind: "event", event });
      }
    },
    emitFrameBoundary(event) {
      if (phase !== "starting" && phase !== "running") {
        return;
      }
      if (writingFrame) {
        throw new Error("Emit a simulation frame boundary before writing the frame");
      }
      const NEXT = frameBoundary + 1;
      if (!Number.isSafeInteger(NEXT)) {
        throw new RangeError("Simulation frame boundary sequence exhausted");
      }
      POST({ kind: "frame-boundary", event, boundary: NEXT });
      frameBoundary = NEXT;
    }
  });
  function close() {
    if (phase === "closed") {
      return;
    }
    phase = "closed";
    port.onmessage = port.onmessageerror = null;
    const ACTIVE = runtime;
    runtime = null;
    ACTIVE?.close?.();
  }
  function fail(error) {
    try {
      close();
    } finally {
      const ORIGINAL = error instanceof Error ? error : new Error(String(error), { cause: error });
      try {
        POST({ kind: "error", error: ORIGINAL });
      } catch {
        POST({
          kind: "error",
          original: { name: ORIGINAL.name, message: ORIGINAL.message, stack: ORIGINAL.stack }
        });
      }
    }
  }
  port.onmessage = async ({ data }) => {
    try {
      if (data?.kind === "prepare" && phase === "new") {
        if (data.version !== WIRE_VERSION) {
          throw new Error("Simulation host version mismatch");
        }
        const PROBE = data.probe;
        const CAN_TRANSFER = PROBE instanceof ArrayBuffer && PROBE.byteLength === 1;
        if (CAN_TRANSFER) {
          POST({ kind: "transfer-proof", probe: PROBE }, [PROBE]);
          if (PROBE.byteLength !== 0) {
            throw new Error("Simulation buffer transfer did not detach its worker");
          }
        } else if (PROBE !== null) {
          throw new Error("Invalid simulation buffer probe");
        }
        writer = data.shared ? createSharedFrameWriter(data.shared) : createTransferFrameWriter(data.frameBytes, (buffer) => {
          POST({ kind: "frame", buffer, boundary: frameBoundary }, CAN_TRANSFER ? [buffer] : []);
        });
        phase = "loading";
        const MODULE = await import(data.runtimeModuleUrl);
        if (phase !== "loading") {
          return;
        }
        createRuntime = MODULE.createSimulationRuntime;
        if (typeof createRuntime !== "function") {
          throw new TypeError("Runtime module must export createSimulationRuntime");
        }
        phase = "prepared";
        POST({ kind: "prepared", version: WIRE_VERSION });
      } else if (data?.kind === "start" && phase === "prepared") {
        phase = "starting";
        runtime = createRuntime(IO, data.init);
        if (typeof runtime?.command !== "function" || typeof runtime.close !== "function") {
          throw new TypeError("Simulation factory must synchronously return command and close methods");
        }
        phase = "running";
        POST({ kind: "ready" });
      } else if (data?.kind === "command" && phase === "running") {
        runtime.command(data.command);
      } else if (data?.kind === "recycle" && phase === "running") {
        writer.release?.(data.buffer);
      } else if (data?.kind === "close") {
        close();
        POST({ kind: "closed" });
      }
    } catch (error) {
      if (phase !== "closed" || data?.kind === "close") {
        fail(error);
      }
    }
  };
  port.onmessageerror = () => fail(new Error("Simulation endpoint could not decode a message"));
  POST({ kind: "boot", version: WIRE_VERSION });
  return close;
}
function installSimulationWorker() {
  if (typeof globalThis.DedicatedWorkerGlobalScope !== "function" || !(globalThis instanceof globalThis.DedicatedWorkerGlobalScope)) {
    throw new Error("Install the simulation endpoint in a dedicated worker");
  }
  bindSimulationEndpoint(globalThis);
}

// modules/simulation-host/index.js
var MODES = ["shared", "transfer", "inline"];
var CLOSE_TIMEOUT_MS = 500;
var MAX_FRAME_BYTES = 8 * 1024 * 1024;
function connect(port, stop, mode, options, markStarted, canTransfer = mode === "transfer") {
  const SHARED = mode === "shared" ? createSharedFrameLane(options.frameBytes) : null;
  let reader = SHARED ? createSharedFrameReader(SHARED) : createTransferFrameReader(options.frameBytes, (buffer) => {
    port.postMessage({ kind: "recycle", buffer }, canTransfer ? [buffer] : []);
  });
  return new Promise((resolve, reject) => {
    let phase = "booting";
    let notifyClosed;
    let handledBoundary = 0;
    let handlingBoundary = false;
    let transferProven = !canTransfer;
    let closePromise;
    const START_TIMEOUT = setTimeout(
      () => fail(new Error("Simulation startup timed out")),
      options.startupTimeoutMs
    );
    let closeTimeout = null;
    function dispose() {
      phase = "closed";
      clearTimeout(START_TIMEOUT);
      clearTimeout(closeTimeout);
      port.onmessage = port.onmessageerror = null;
      if ("onerror" in port) {
        port.onerror = null;
      }
      reader = null;
      try {
        stop();
        return null;
      } catch (error) {
        return error;
      } finally {
        notifyClosed?.();
      }
    }
    function closeTransport() {
      const ERROR = dispose();
      if (ERROR) {
        options.onError(ERROR);
      }
    }
    function fail(error) {
      const PREVIOUS = phase;
      if (PREVIOUS === "closed") {
        return;
      }
      const CLEANUP_ERROR = dispose();
      const FAILURE = CLEANUP_ERROR ? new AggregateError([error, CLEANUP_ERROR], error.message) : error;
      if (PREVIOUS === "running" || PREVIOUS === "closing") {
        options.onError(FAILURE);
      } else {
        reject(FAILURE);
      }
    }
    const API = Object.freeze({
      mode,
      send(command) {
        if (phase !== "running") {
          return false;
        }
        port.postMessage({ kind: "command", command });
        return true;
      },
      readFrame(visit) {
        return phase === "running" && !handlingBoundary && reader.read(visit, handledBoundary);
      },
      close() {
        if (closePromise) {
          return closePromise;
        }
        if (phase === "closed") {
          return Promise.resolve();
        }
        phase = "closing";
        closePromise = new Promise((done) => {
          notifyClosed = done;
          closeTimeout = setTimeout(closeTransport, CLOSE_TIMEOUT_MS);
          try {
            port.postMessage({ kind: "close" });
          } catch {
            closeTransport();
          }
        });
        return closePromise;
      }
    });
    function prepare(data) {
      if (data.version !== WIRE_VERSION) {
        fail(new Error("Simulation endpoint version mismatch"));
        return;
      }
      phase = "preparing";
      try {
        const PROBE = canTransfer ? new ArrayBuffer(1) : null;
        port.postMessage(
          {
            kind: "prepare",
            version: WIRE_VERSION,
            frameBytes: options.frameBytes,
            shared: SHARED,
            probe: PROBE,
            runtimeModuleUrl: options.runtimeModuleUrl
          },
          PROBE ? [PROBE] : []
        );
        if (PROBE?.byteLength) {
          fail(new Error("Simulation buffer transfer did not detach its sender"));
        }
      } catch (error) {
        fail(error);
      }
    }
    port.onmessage = ({ data }) => {
      if (data?.kind === "error") {
        fail(readSimulationError(data));
      } else if (phase === "closing" && data?.kind === "closed") {
        closeTransport();
      } else if (data?.kind === "boot" && phase === "booting") {
        prepare(data);
      } else if (data?.kind === "transfer-proof" && phase === "preparing") {
        transferProven = data.probe instanceof ArrayBuffer && data.probe.byteLength === 1;
      } else if (data?.kind === "prepared" && phase === "preparing") {
        if (!transferProven) {
          fail(new Error("Simulation endpoint cannot transfer buffers"));
          return;
        }
        if (data.version !== WIRE_VERSION) {
          fail(new Error("Simulation endpoint version mismatch"));
          return;
        }
        try {
          port.postMessage({ kind: "start", init: options.init });
          markStarted();
          phase = "starting";
        } catch (error) {
          fail(error);
        }
      } else if (data?.kind === "ready" && phase === "starting") {
        phase = "running";
        clearTimeout(START_TIMEOUT);
        resolve(API);
      } else if (phase === "running" || phase === "starting") {
        if (data?.kind === "frame" && !SHARED) {
          try {
            reader.receive(data.buffer, data.boundary);
          } catch (error) {
            fail(error);
          }
        } else if (data?.kind === "frame-boundary") {
          if (data.boundary !== handledBoundary + 1) {
            fail(new Error("Simulation frame boundary is out of order"));
            return;
          }
          handlingBoundary = true;
          try {
            const RESULT = options.onEvent(data.event);
            if (typeof RESULT?.then === "function") {
              throw new TypeError("Simulation frame boundary must be applied synchronously");
            }
            handledBoundary = data.boundary;
          } catch (error) {
            fail(error);
          } finally {
            handlingBoundary = false;
          }
        } else if (data?.kind === "event") {
          options.onEvent(data.event);
        }
      }
    };
    port.onmessageerror = () => fail(new Error("Simulation message could not be decoded"));
    if ("onerror" in port) {
      port.onerror = (event) => fail(event.error ?? new Error(event.message || "Simulation worker failed"));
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
    return false;
  } finally {
    CHANNEL.port1.close();
    CHANNEL.port2.close();
  }
}
function startInline(options, markStarted) {
  const CHANNEL = new MessageChannel();
  const CLOSE = bindSimulationEndpoint(CHANNEL.port2);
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
    "inline",
    options,
    markStarted,
    supportsLocalTransfer()
  );
}
async function createSimulationHost({
  workerUrl = new URL("./simulation-host-worker.js", import.meta.url),
  runtimeModuleUrl,
  frameBytes,
  onEvent = () => {
  },
  onError = () => {
  },
  init,
  mode = "auto",
  startupTimeoutMs = 4e3
} = {}) {
  if (!Number.isSafeInteger(frameBytes) || frameBytes < 1 || frameBytes > MAX_FRAME_BYTES) {
    throw new RangeError("Simulation frameBytes must be an integer from 1 through 8388608");
  }
  if (mode !== "auto" && !MODES.includes(mode)) {
    throw new RangeError("Unknown simulation mode");
  }
  if (typeof onEvent !== "function" || typeof onError !== "function" || !Number.isFinite(startupTimeoutMs) || startupTimeoutMs <= 0) {
    throw new TypeError("Invalid simulation host callbacks or timeout");
  }
  if (runtimeModuleUrl == null) {
    throw new TypeError("A simulation runtime module URL is required for every adapter");
  }
  const RUNTIME_URL = new URL(runtimeModuleUrl, globalThis.location?.href);
  if (!["http:", "https:", "blob:"].includes(RUNTIME_URL.protocol)) {
    throw new TypeError("Simulation runtime must have a browser module URL");
  }
  const CAN_WORKER = workerUrl != null && typeof globalThis.Worker === "function";
  const CAN_SHARE = globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === "function";
  const OPTIONS = { frameBytes, onEvent, onError, init, startupTimeoutMs, runtimeModuleUrl: RUNTIME_URL.href };
  const FALLBACK = mode === "auto" ? MODES : [mode];
  let failure;
  for (const CANDIDATE of FALLBACK) {
    let markStarted = function() {
      started = true;
    };
    if (CANDIDATE !== "inline" && (!CAN_WORKER || CANDIDATE === "shared" && !CAN_SHARE)) {
      continue;
    }
    let worker;
    let started = false;
    try {
      if (CANDIDATE === "inline") {
        return await startInline(OPTIONS, markStarted);
      }
      worker = new Worker(workerUrl, { type: "module", name: "gamekit-simulation" });
      return await connect(
        worker,
        () => {
          worker.terminate();
          worker = null;
        },
        CANDIDATE,
        OPTIONS,
        markStarted
      );
    } catch (error) {
      worker?.terminate();
      if (started || mode !== "auto") {
        throw error;
      }
      failure = error;
    }
  }
  throw failure ?? new Error("No supported simulation adapter");
}
export {
  createSimulationHost,
  installSimulationWorker
};
