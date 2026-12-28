// modules/simulation-host/frame-lanes.js
var LATEST = 0;
var SLOT_OFFSET = 1;
var NO_FRAME = -1;
var FREE = 0;
var BUSY = 1;
var FrameLane = class _FrameLane {
  static assertLayout(frameBytes, slots) {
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
  /** Allocate a structured-cloneable lane for exactly one writer and one reader. */
  static createShared(frameBytes, slots = 3) {
    _FrameLane.assertLayout(frameBytes, slots);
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
  static sharedViews(lane) {
    const {
      metadata: METADATA,
      storage: STORAGE,
      barriers: BARRIERS,
      frameBytes: FRAME_BYTES,
      slots: SLOTS
    } = lane;
    _FrameLane.assertLayout(FRAME_BYTES, SLOTS);
    if (typeof SharedArrayBuffer !== "function" || !(METADATA instanceof SharedArrayBuffer) || !(STORAGE instanceof SharedArrayBuffer) || !(BARRIERS instanceof SharedArrayBuffer) || BARRIERS.byteLength !== SLOTS * Float64Array.BYTES_PER_ELEMENT || METADATA.byteLength !== (SLOTS + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT || STORAGE.byteLength !== FRAME_BYTES * SLOTS) {
      throw new TypeError("Invalid shared frame lane storage");
    }
    return {
      meta: new Int32Array(METADATA),
      barriers: new Float64Array(BARRIERS),
      views: Array.from({ length: SLOTS }, (_, slot) => new Uint8Array(STORAGE, slot * FRAME_BYTES, FRAME_BYTES))
    };
  }
  static assertFrame(buffer, frameBytes) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== frameBytes) {
      throw new TypeError("Invalid transferable frame buffer");
    }
  }
};
var SharedFrameWriter = class {
  #slots;
  #cursor = 0;
  #writing = false;
  constructor(lane) {
    this.#slots = FrameLane.sharedViews(lane);
  }
  /** The view is exclusively writable only during this synchronous callback. */
  publish = (write, barrier = 0) => {
    if (this.#writing) {
      throw new Error("Cannot publish from a frame write callback");
    }
    for (let i = 0; i < this.#slots.views.length; i++) {
      const SLOT = (this.#cursor + i) % this.#slots.views.length;
      if (Atomics.compareExchange(this.#slots.meta, SLOT_OFFSET + SLOT, FREE, BUSY) !== FREE) {
        continue;
      }
      this.#cursor = (SLOT + 1) % this.#slots.views.length;
      this.#writing = true;
      try {
        write(this.#slots.views[SLOT]);
      } catch (error) {
        Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
        throw error;
      } finally {
        this.#writing = false;
      }
      this.#slots.barriers[SLOT] = barrier;
      const DISPLACED = Atomics.exchange(this.#slots.meta, LATEST, SLOT);
      if (DISPLACED !== NO_FRAME) {
        Atomics.store(this.#slots.meta, SLOT_OFFSET + DISPLACED, FREE);
      }
      return true;
    }
    return false;
  };
};
var TransferFrameWriter = class {
  #available;
  #post;
  #frameBytes;
  #outstanding = 0;
  #writing = false;
  constructor(frameBytes, post, slots = 3) {
    FrameLane.assertLayout(frameBytes, slots);
    this.#frameBytes = frameBytes;
    this.#post = (buffer) => post(buffer);
    this.#available = Array.from({ length: slots }, () => new ArrayBuffer(frameBytes));
  }
  /** Write synchronously, then give ownership to post(buffer). */
  publish = (write) => {
    if (this.#writing) {
      throw new Error("Cannot publish from a frame write callback");
    }
    const BUFFER = this.#available.pop();
    if (!BUFFER) {
      return false;
    }
    this.#writing = true;
    try {
      write(new Uint8Array(BUFFER));
    } catch (error) {
      this.#available.push(BUFFER);
      throw error;
    } finally {
      this.#writing = false;
    }
    this.#outstanding++;
    try {
      this.#post(BUFFER);
    } catch (error) {
      this.#outstanding--;
      this.#available.push(BUFFER.byteLength === this.#frameBytes ? BUFFER : new ArrayBuffer(this.#frameBytes));
      throw error;
    }
    return true;
  };
  /** Return a buffer once, after the reader has finished with it. */
  release = (buffer) => {
    FrameLane.assertFrame(buffer, this.#frameBytes);
    if (!this.#outstanding || this.#available.includes(buffer)) {
      throw new Error("Unexpected frame buffer return");
    }
    this.#outstanding--;
    this.#available.push(buffer);
  };
};

// modules/simulation-host/runtime.js
var WIRE_VERSION = 2;
var SimulationEndpoint = class {
  #phase = "new";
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
  constructor(port) {
    this.#port = port;
    this.#io = Object.freeze({
      publish: this.#publish,
      emit: this.#emit,
      emitFrameBoundary: this.#emitFrameBoundary
    });
    port.onmessage = this.#receive;
    port.onmessageerror = () => this.#fail(new Error("Simulation endpoint could not decode a message"));
    this.#post({ kind: "boot", version: WIRE_VERSION });
  }
  #post(message, transfer = []) {
    this.#port.postMessage(message, transfer);
  }
  #publish = (write) => {
    if (this.#phase !== "starting" && this.#phase !== "running") {
      return false;
    }
    if (this.#writingFrame) {
      throw new Error("Cannot publish from a frame write callback");
    }
    this.#writingFrame = true;
    try {
      return this.#writer.publish(write, this.#frameBoundary);
    } finally {
      this.#writingFrame = false;
    }
  };
  #emit = (event) => {
    if (this.#phase === "starting" || this.#phase === "running") {
      this.#post({ kind: "event", event });
    }
  };
  #emitFrameBoundary = (event) => {
    if (this.#phase !== "starting" && this.#phase !== "running") {
      return;
    }
    if (this.#writingFrame) {
      throw new Error("Emit a simulation frame boundary before writing the frame");
    }
    const NEXT = this.#frameBoundary + 1;
    if (!Number.isSafeInteger(NEXT)) {
      throw new RangeError("Simulation frame boundary sequence exhausted");
    }
    this.#post({ kind: "frame-boundary", event, boundary: NEXT });
    this.#frameBoundary = NEXT;
  };
  close = () => {
    if (this.#phase === "closed") {
      return;
    }
    this.#phase = "closed";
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
        this.#post({ kind: "error", error: ORIGINAL });
      } catch {
        this.#post({
          kind: "error",
          original: { name: ORIGINAL.name, message: ORIGINAL.message, stack: ORIGINAL.stack }
        });
      }
    }
  }
  #receive = async ({ data }) => {
    try {
      if (data?.kind === "prepare" && this.#phase === "new") {
        if (data.version !== WIRE_VERSION) {
          throw new Error("Simulation host version mismatch");
        }
        const PROBE = data.probe;
        const CAN_TRANSFER = PROBE instanceof ArrayBuffer && PROBE.byteLength === 1;
        if (CAN_TRANSFER) {
          this.#post({ kind: "transfer-proof", probe: PROBE }, [PROBE]);
          if (PROBE.byteLength !== 0) {
            throw new Error("Simulation buffer transfer did not detach its worker");
          }
        } else if (PROBE !== null) {
          throw new Error("Invalid simulation buffer probe");
        }
        this.#writer = data.shared ? new SharedFrameWriter(data.shared) : new TransferFrameWriter(data.frameBytes, (buffer) => {
          this.#post(
            { kind: "frame", buffer, boundary: this.#frameBoundary },
            CAN_TRANSFER ? [buffer] : []
          );
        });
        this.#phase = "loading";
        const MODULE = await import(data.runtimeModuleUrl);
        if (this.#phase !== "loading") {
          return;
        }
        this.#createRuntime = MODULE.createSimulationRuntime;
        if (typeof this.#createRuntime !== "function") {
          throw new TypeError("Runtime module must export createSimulationRuntime");
        }
        this.#phase = "prepared";
        this.#post({ kind: "prepared", version: WIRE_VERSION });
      } else if (data?.kind === "start" && this.#phase === "prepared") {
        this.#phase = "starting";
        const CREATE_RUNTIME = this.#createRuntime;
        this.#runtime = CREATE_RUNTIME(this.#io, data.init);
        if (typeof this.#runtime?.command !== "function" || typeof this.#runtime.close !== "function") {
          throw new TypeError("Simulation factory must synchronously return command and close methods");
        }
        this.#phase = "running";
        this.#post({ kind: "ready" });
      } else if (data?.kind === "command" && this.#phase === "running") {
        this.#runtime.command(data.command);
      } else if (data?.kind === "recycle" && this.#phase === "running") {
        this.#writer.release?.(data.buffer);
      } else if (data?.kind === "close") {
        this.close();
        this.#post({ kind: "closed" });
      }
    } catch (error) {
      if (this.#phase !== "closed" || data?.kind === "close") {
        this.#fail(error);
      }
    }
  };
};
function installSimulationWorker() {
  if (typeof globalThis.DedicatedWorkerGlobalScope !== "function" || !(globalThis instanceof globalThis.DedicatedWorkerGlobalScope)) {
    throw new Error("Install the simulation endpoint in a dedicated worker");
  }
  new SimulationEndpoint(globalThis);
}

// modules/simulation-host/worker/index.js
installSimulationWorker();
