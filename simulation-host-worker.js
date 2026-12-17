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

// modules/simulation-host/runtime.js
var WIRE_VERSION = 2;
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

// modules/simulation-host/worker/index.js
installSimulationWorker();
