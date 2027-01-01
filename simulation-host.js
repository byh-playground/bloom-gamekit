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
var SharedFrameReader = class {
  #slots;
  #reading = false;
  constructor(lane) {
    this.#slots = FrameLane.sharedViews(lane);
  }
  /** The view is read-only by contract; do not retain it after the callback. */
  read = (visit, handledBarrier = 0) => {
    if (this.#reading) {
      throw new Error("Cannot read from a frame visit callback");
    }
    const SLOT = Atomics.exchange(this.#slots.meta, LATEST, NO_FRAME);
    if (SLOT === NO_FRAME) {
      return false;
    }
    if (this.#slots.barriers[SLOT] > handledBarrier) {
      if (Atomics.compareExchange(this.#slots.meta, LATEST, NO_FRAME, SLOT) !== NO_FRAME) {
        Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
      }
      return false;
    }
    if (this.#slots.barriers[SLOT] < handledBarrier) {
      Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
      return false;
    }
    this.#reading = true;
    try {
      visit(this.#slots.views[SLOT]);
      return true;
    } finally {
      this.#reading = false;
      Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
    }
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
var TransferFrameReader = class {
  #frameBytes;
  #recycle;
  #latest = null;
  #latestBoundary = 0;
  #reading = false;
  #closed = false;
  constructor(frameBytes, recycle) {
    FrameLane.assertLayout(frameBytes, 2);
    this.#frameBytes = frameBytes;
    this.#recycle = (buffer) => recycle(buffer);
  }
  receive = (buffer, boundary = 0) => {
    FrameLane.assertFrame(buffer, this.#frameBytes);
    if (this.#closed) {
      this.#recycle(buffer);
      return;
    }
    const DISPLACED = this.#latest;
    this.#latest = buffer;
    this.#latestBoundary = boundary;
    if (DISPLACED) {
      this.#recycle(DISPLACED);
    }
  };
  /** The view is read-only by contract; do not retain it after the callback. */
  read = (visit, handledBoundary = 0) => {
    if (this.#reading) {
      throw new Error("Cannot read from a frame visit callback");
    }
    const BUFFER = this.#latest;
    if (!BUFFER) {
      return false;
    }
    if (this.#latestBoundary > handledBoundary) {
      return false;
    }
    this.#latest = null;
    if (this.#latestBoundary < handledBoundary) {
      this.#recycle(BUFFER);
      return false;
    }
    this.#reading = true;
    try {
      visit(new Uint8Array(BUFFER));
      return true;
    } finally {
      this.#reading = false;
      this.#recycle(BUFFER);
    }
  };
  close = () => {
    this.#closed = true;
    const BUFFER = this.#latest;
    this.#latest = null;
    if (BUFFER) {
      this.#recycle(BUFFER);
    }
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

// modules/simulation-host/worker-packet-route.js
var WorkerPacketRoute = class {
  static offer(connection, id, post) {
    if (!connection || !Number.isInteger(id) || id < 0 || id > 65534) {
      return false;
    }
    let channel;
    try {
      channel = connection.createDataChannel("simulation-" + id, { negotiated: true, id, ordered: true });
      if (post(channel, [channel]) !== false) {
        return true;
      }
    } catch {
    }
    channel?.close();
    return false;
  }
  #channel;
  #ready = false;
  #seen = false;
  #next = 0;
  #onPacket;
  #limit;
  #pending;
  constructor(channel, onPacket, limit, pending = () => 0) {
    this.#pending = pending;
    this.#onPacket = onPacket;
    this.#limit = limit;
    this.#channel = channel;
    channel.binaryType = "arraybuffer";
    channel.onmessage = ({ data }) => {
      if (data === "probe") {
        this.#write("ack");
        this.peerReady();
      } else if (data === "ack") {
        this.#ready = true;
      } else if (data instanceof ArrayBuffer && data.byteLength && data.byteLength <= limit) {
        this.#onPacket(new Uint8Array(data));
      }
    };
    channel.onclose = channel.onerror = () => this.close();
    channel.onopen = () => this.#probe();
  }
  // A negotiated SCTP stream may open locally before the peer creates
  // its matching ID. An early write can reset that stream permanently.
  peerReady() {
    if (!this.#seen) {
      this.#seen = true;
      this.#probe();
    }
  }
  get active() {
    return this.#ready && this.#channel.readyState === "open";
  }
  get bufferedAmount() {
    return this.#channel?.bufferedAmount ?? 0;
  }
  #write(data) {
    if (this.#pending() + this.bufferedAmount + data.length > this.#limit) {
      return false;
    }
    try {
      this.#channel.send(data);
      return true;
    } catch {
      this.close();
      return false;
    }
  }
  #probe() {
    if (this.#seen && this.#channel?.readyState === "open" && performance.now() >= this.#next) {
      this.#next = performance.now() + 250;
      this.#write("probe");
    }
  }
  send(bytes) {
    if (!this.active) {
      this.#probe();
      return false;
    }
    return this.bufferedAmount + bytes.length <= this.#limit && this.#write(bytes);
  }
  close() {
    this.#ready = false;
    const CHANNEL = this.#channel;
    if (CHANNEL) {
      this.#channel = null;
      CHANNEL.onopen = CHANNEL.onmessage = CHANNEL.onerror = CHANNEL.onclose = null;
      CHANNEL.close();
    }
  }
};

// modules/simulation-host/packet-transport.js
var TYPE = "gamekit-simulation-packet-v1";
var DEFAULT_LIMIT = 1024 * 1024;
var MESSAGE_LIMIT = 256;
var RETRY_MS = 8;
var MAX_STALL_MS = 2e3;
var STATES = /* @__PURE__ */ new Set(["connecting", "open", "interrupted", "closed", "failed"]);
var STOPPED = /* @__PURE__ */ new Set(["closed", "failed"]);
var PacketProtocol = class {
  static checkOptions(id, post, limit) {
    if (typeof id !== "string" || !id.length || typeof post !== "function") {
      throw new TypeError("Simulation packet transport requires link ID and post callback");
    }
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new RangeError("Simulation packet transport requires a positive byte credit limit");
    }
  }
  static frame(id, kind, detail) {
    return { type: TYPE, id, kind, ...detail };
  }
  static owns(message, id) {
    return message?.type === TYPE && message.id === id;
  }
  static packetBytes(packet) {
    if (packet instanceof Uint8Array) {
      return packet.byteLength === packet.buffer.byteLength ? packet : packet.slice();
    }
    if (packet instanceof ArrayBuffer) {
      return new Uint8Array(packet);
    }
    throw new TypeError("Simulation packet must be a Uint8Array or ArrayBuffer");
  }
  static subscribeTo(listeners, listener) {
    if (typeof listener !== "function") {
      throw new TypeError("Simulation packet listener");
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
};
var SimulationPacketTransport = class {
  #route;
  #id;
  #post;
  #maxInFlightBytes;
  #packets = /* @__PURE__ */ new Set();
  #status = /* @__PURE__ */ new Set();
  #pending = /* @__PURE__ */ new Map();
  #state = "connecting";
  #next = 0;
  #pendingBytes = 0;
  #disposed = false;
  constructor({ id, post, channel, maxInFlightBytes = DEFAULT_LIMIT } = {}) {
    PacketProtocol.checkOptions(id, post, maxInFlightBytes);
    this.#id = id;
    this.#post = (message) => post(message);
    this.#maxInFlightBytes = maxInFlightBytes;
    if (channel) {
      this.#route = new WorkerPacketRoute(
        channel,
        (bytes) => {
          if (this.#state === "open" && !this.#disposed) {
            for (const LISTENER of this.#packets) {
              LISTENER(bytes.slice());
            }
          }
        },
        maxInFlightBytes,
        () => this.#pendingBytes
      );
    }
  }
  get direct() {
    return this.#route?.active ?? false;
  }
  get state() {
    return this.#state;
  }
  get bufferedAmount() {
    return this.#pendingBytes + (this.#route?.bufferedAmount ?? 0);
  }
  #changeState(nextState) {
    if (this.#state === nextState) {
      return;
    }
    this.#state = nextState;
    if (STOPPED.has(this.#state)) {
      this.#pending.clear();
      this.#pendingBytes = 0;
    }
    for (const LISTENER of [...this.#status]) {
      LISTENER(this.#state);
    }
  }
  send = (packet) => {
    if (this.#disposed || this.#state !== "open") {
      return false;
    }
    const BYTES = PacketProtocol.packetBytes(packet);
    if (!BYTES.length || this.#pending.size >= MESSAGE_LIMIT || this.bufferedAmount + BYTES.length > this.#maxInFlightBytes) {
      return false;
    }
    if (this.#route?.send(BYTES)) {
      return true;
    }
    if (this.bufferedAmount + BYTES.length > this.#maxInFlightBytes) {
      return false;
    }
    const SEQ = ++this.#next;
    this.#pending.set(SEQ, BYTES.length);
    this.#pendingBytes += BYTES.length;
    try {
      if (this.#post(PacketProtocol.frame(this.#id, "send", { seq: SEQ, bytes: BYTES })) !== false) {
        return true;
      }
    } catch (error) {
      this.#pending.delete(SEQ);
      this.#pendingBytes -= BYTES.length;
      throw error;
    }
    this.#pending.delete(SEQ);
    this.#pendingBytes -= BYTES.length;
    return false;
  };
  subscribe = (listener) => {
    return this.#disposed ? () => {
    } : PacketProtocol.subscribeTo(this.#packets, listener);
  };
  subscribeStatus = (listener) => {
    return this.#disposed ? () => {
    } : PacketProtocol.subscribeTo(this.#status, listener);
  };
  receive = (message) => {
    if (!PacketProtocol.owns(message, this.#id)) {
      return false;
    }
    if (message.kind === "packet") {
      try {
        if (!this.#disposed && !STOPPED.has(this.#state)) {
          this.#route?.peerReady();
          let first = true;
          for (const LISTENER of [...this.#packets]) {
            LISTENER(first ? message.bytes : message.bytes.slice());
            first = false;
          }
        }
      } finally {
        this.#post(PacketProtocol.frame(this.#id, "received", { seq: message.seq }));
      }
      return true;
    }
    if (this.#disposed) {
      return true;
    }
    if (message.kind === "state") {
      if (!STATES.has(message.state)) {
        throw new TypeError("Unknown simulation packet state");
      }
      this.#changeState(message.state);
    } else if (message.kind === "sent") {
      const EXPECTED = this.#pending.get(message.seq);
      if (EXPECTED === void 0) {
        return true;
      }
      this.#pendingBytes -= EXPECTED;
      this.#pending.delete(message.seq);
    }
    return true;
  };
  close = () => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#route?.close();
    try {
      this.#post(PacketProtocol.frame(this.#id, "release"));
    } finally {
      this.#changeState("closed");
      this.#packets.clear();
      this.#status.clear();
    }
  };
};
var SimulationPacketBridge = class {
  #id;
  #post;
  #transport;
  #onError;
  #maxInFlightBytes;
  #queue = [];
  #ingress = /* @__PURE__ */ new Map();
  #inboundSeq = 0;
  #inboundBytes = 0;
  #pendingBytes = 0;
  #retry = null;
  #waitingSince = null;
  #state;
  #closed = false;
  #unsubPackets;
  #unsubStatus;
  constructor({ id, transport, post, maxInFlightBytes = DEFAULT_LIMIT, onError = () => {
  } } = {}) {
    PacketProtocol.checkOptions(id, post, maxInFlightBytes);
    if (!transport || typeof transport.send !== "function" || typeof transport.subscribe !== "function") {
      throw new TypeError("Simulation packet transport requires a carrier");
    }
    this.#id = id;
    this.#post = (message) => post(message);
    this.#transport = transport;
    this.#onError = onError;
    this.#maxInFlightBytes = maxInFlightBytes;
    this.#state = transport.state ?? "open";
    this.#attach();
  }
  #attach() {
    if (this.#post(PacketProtocol.frame(this.#id, "state", { state: this.#state })) === false) {
      this.#finish("closed");
    } else if (STOPPED.has(this.#state)) {
      this.#closed = true;
    } else {
      this.#unsubPackets = this.#transport.subscribe((packet) => {
        if (this.#closed) {
          return;
        }
        const BYTES = PacketProtocol.packetBytes(packet);
        if (!BYTES.length || this.#ingress.size >= MESSAGE_LIMIT || this.#inboundBytes + BYTES.length > this.#maxInFlightBytes) {
          this.#finish("failed", new RangeError("Simulation packet receive credit exhausted"));
          return;
        }
        const SEQ = ++this.#inboundSeq;
        this.#ingress.set(SEQ, BYTES.byteLength);
        this.#inboundBytes += BYTES.byteLength;
        if (this.#post(PacketProtocol.frame(this.#id, "packet", { seq: SEQ, bytes: BYTES })) === false) {
          this.#finish("closed");
        }
      });
      this.#unsubStatus = this.#transport.subscribeStatus?.((next) => {
        if (this.#closed || next === this.#state) {
          return;
        }
        if (STOPPED.has(next)) {
          this.#finish(next);
          return;
        }
        this.#state = next;
        if (this.#post(PacketProtocol.frame(this.#id, "state", { state: this.#state })) === false) {
          this.#finish("closed");
        } else if (this.#state === "open") {
          this.#drain();
        }
      });
    }
  }
  #finish(finalState, error) {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearTimeout(this.#retry);
    this.#queue.length = 0;
    this.#pendingBytes = 0;
    this.#ingress.clear();
    this.#inboundBytes = 0;
    const UNSUB_PACKETS = this.#unsubPackets;
    const UNSUB_STATUS = this.#unsubStatus;
    UNSUB_PACKETS?.();
    UNSUB_STATUS?.();
    this.#post(PacketProtocol.frame(this.#id, "state", { state: finalState }));
    if (error) {
      const ON_ERROR = this.#onError;
      ON_ERROR(error);
    }
  }
  #retrySend() {
    if (this.#retry === null) {
      this.#retry = setTimeout(() => {
        this.#retry = null;
        this.#drain();
      }, RETRY_MS);
    }
  }
  #drain() {
    while (!this.#closed && this.#queue.length) {
      const NEXT = this.#queue[0];
      if (this.#state === "open") {
        let sent;
        try {
          sent = this.#transport.send(NEXT.bytes);
        } catch (error) {
          this.#finish("failed", error);
          return;
        }
        if (sent !== false) {
          this.#queue.shift();
          this.#pendingBytes -= NEXT.bytes.byteLength;
          this.#waitingSince = null;
          if (this.#post(PacketProtocol.frame(this.#id, "sent", { seq: NEXT.seq })) === false) {
            this.#finish("closed");
          }
          continue;
        }
      }
      const NOW = performance.now();
      this.#waitingSince ??= NOW;
      if (NOW - this.#waitingSince >= MAX_STALL_MS) {
        this.#finish("failed", new Error("Simulation packet carrier did not accept queued bytes"));
        return;
      }
      this.#retrySend();
      return;
    }
    clearTimeout(this.#retry);
    this.#retry = null;
  }
  receive = (message) => {
    if (!PacketProtocol.owns(message, this.#id)) {
      return false;
    }
    if (!this.#closed && message.kind === "received") {
      const EXPECTED = this.#ingress.get(message.seq);
      if (EXPECTED !== void 0) {
        this.#inboundBytes -= EXPECTED;
        this.#ingress.delete(message.seq);
      }
    } else if (!this.#closed && message.kind === "send") {
      const BYTES = PacketProtocol.packetBytes(message.bytes);
      if (!BYTES.length || this.#queue.length >= MESSAGE_LIMIT || this.#pendingBytes + BYTES.length > this.#maxInFlightBytes) {
        this.#finish("failed", new RangeError("Simulation packet exceeded its link credit"));
        return true;
      }
      this.#queue.push({ seq: message.seq, bytes: BYTES });
      this.#pendingBytes += BYTES.length;
      this.#drain();
    } else if (!this.#closed && message.kind === "release") {
      this.#finish("closed");
    }
    return true;
  };
  close = () => {
    this.#finish("closed");
  };
};
function createSimulationPacketTransport(options = {}) {
  const LINK = new SimulationPacketTransport(options);
  return Object.freeze({
    get direct() {
      return LINK.direct;
    },
    get state() {
      return LINK.state;
    },
    get bufferedAmount() {
      return LINK.bufferedAmount;
    },
    send: LINK.send,
    subscribe: LINK.subscribe,
    subscribeStatus: LINK.subscribeStatus,
    receive: LINK.receive,
    close: LINK.close
  });
}
function bindSimulationPacketTransport(options = {}) {
  const BRIDGE = new SimulationPacketBridge(options);
  return Object.freeze({ receive: BRIDGE.receive, close: BRIDGE.close });
}

// modules/simulation-host/index.js
var MODES = ["shared", "transfer", "inline"];
var CLOSE_TIMEOUT_MS = 500;
var MAX_FRAME_BYTES = 8 * 1024 * 1024;
var SimulationConnection = class _SimulationConnection {
  #port;
  #stop;
  #options;
  #markStarted;
  #canTransfer;
  #shared;
  #reader;
  #phase = "booting";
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
    return new _SimulationConnection(port, stop, mode, options, markStarted, canTransfer).#connect();
  }
  constructor(port, stop, mode, options, markStarted, canTransfer = mode === "transfer") {
    this.#port = port;
    this.#stop = stop;
    this.#options = options;
    this.#markStarted = markStarted;
    this.#canTransfer = canTransfer;
    this.#transferProven = !canTransfer;
    this.#shared = mode === "shared" ? FrameLane.createShared(options.frameBytes) : null;
    this.#reader = this.#shared ? new SharedFrameReader(this.#shared) : new TransferFrameReader(options.frameBytes, (buffer) => {
      port.postMessage({ kind: "recycle", buffer }, canTransfer ? [buffer] : []);
    });
    this.mode = mode;
    Object.freeze(this);
  }
  #connect() {
    return new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
      this.#startTimeout = setTimeout(
        () => this.#fail(new Error("Simulation startup timed out")),
        this.#options.startupTimeoutMs
      );
      this.#port.onmessage = this.#receive;
      this.#port.onmessageerror = () => this.#fail(new Error("Simulation message could not be decoded"));
      if ("onerror" in this.#port) {
        this.#port.onerror = (event) => this.#fail(event.error ?? new Error(event.message || "Simulation worker failed"));
      }
    });
  }
  #dispose() {
    this.#phase = "closed";
    clearTimeout(this.#startTimeout);
    clearTimeout(this.#closeTimeout);
    this.#port.onmessage = this.#port.onmessageerror = null;
    if ("onerror" in this.#port) {
      this.#port.onerror = null;
    }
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
    if (PREVIOUS === "closed") {
      return;
    }
    const OPTIONS = this.#options;
    const REJECT = this.#reject;
    const CLEANUP_ERROR = this.#dispose();
    const FAILURE = CLEANUP_ERROR ? new AggregateError([error, CLEANUP_ERROR], error.message) : error;
    if (PREVIOUS === "running" || PREVIOUS === "closing") {
      OPTIONS.onError(FAILURE);
    } else {
      REJECT(FAILURE);
    }
  }
  send = (command, transfer = []) => {
    if (this.#phase !== "running") {
      return false;
    }
    this.#port.postMessage({ kind: "command", command }, transfer);
    return true;
  };
  readFrame = (visit) => {
    return this.#phase === "running" && !this.#handlingBoundary && this.#reader.read(visit, this.#handledBoundary);
  };
  close = () => {
    if (this.#closePromise) {
      return this.#closePromise;
    }
    if (this.#phase === "closed") {
      return Promise.resolve();
    }
    this.#phase = "closing";
    this.#closePromise = new Promise((done) => {
      this.#notifyClosed = done;
      this.#closeTimeout = setTimeout(() => this.#closeTransport(), CLOSE_TIMEOUT_MS);
      try {
        this.#port.postMessage({ kind: "close" });
      } catch {
        this.#closeTransport();
      }
    });
    return this.#closePromise;
  };
  #prepare(data) {
    if (data.version !== WIRE_VERSION) {
      this.#fail(new Error("Simulation endpoint version mismatch"));
      return;
    }
    this.#phase = "preparing";
    try {
      const PROBE = this.#canTransfer ? new ArrayBuffer(1) : null;
      this.#port.postMessage(
        {
          kind: "prepare",
          version: WIRE_VERSION,
          frameBytes: this.#options.frameBytes,
          shared: this.#shared,
          probe: PROBE,
          runtimeModuleUrl: this.#options.runtimeModuleUrl
        },
        PROBE ? [PROBE] : []
      );
      if (PROBE?.byteLength) {
        this.#fail(new Error("Simulation buffer transfer did not detach its sender"));
      }
    } catch (error) {
      this.#fail(error);
    }
  }
  #receive = ({ data }) => {
    if (data?.kind === "error") {
      this.#fail(SimulationEndpoint.readError(data));
    } else if (this.#phase === "closing" && data?.kind === "closed") {
      this.#closeTransport();
    } else if (data?.kind === "boot" && this.#phase === "booting") {
      this.#prepare(data);
    } else if (data?.kind === "transfer-proof" && this.#phase === "preparing") {
      this.#transferProven = data.probe instanceof ArrayBuffer && data.probe.byteLength === 1;
    } else if (data?.kind === "prepared" && this.#phase === "preparing") {
      if (!this.#transferProven) {
        this.#fail(new Error("Simulation endpoint cannot transfer buffers"));
        return;
      }
      if (data.version !== WIRE_VERSION) {
        this.#fail(new Error("Simulation endpoint version mismatch"));
        return;
      }
      try {
        this.#port.postMessage({ kind: "start", init: this.#options.init });
        this.#markStarted();
        this.#options.init = void 0;
        this.#markStarted = null;
        this.#phase = "starting";
      } catch (error) {
        this.#fail(error);
      }
    } else if (data?.kind === "ready" && this.#phase === "starting") {
      this.#phase = "running";
      clearTimeout(this.#startTimeout);
      this.#startTimeout = null;
      this.#resolve(this);
      this.#resolve = this.#reject = null;
    } else if (this.#phase === "running" || this.#phase === "starting") {
      if (data?.kind === "frame" && !this.#shared) {
        try {
          this.#reader.receive(data.buffer, data.boundary);
        } catch (error) {
          this.#fail(error);
        }
      } else if (data?.kind === "frame-boundary") {
        if (data.boundary !== this.#handledBoundary + 1) {
          this.#fail(new Error("Simulation frame boundary is out of order"));
          return;
        }
        this.#handlingBoundary = true;
        try {
          const RESULT = this.#options.onEvent(data.event);
          if (typeof RESULT?.then === "function") {
            throw new TypeError("Simulation frame boundary must be applied synchronously");
          }
          this.#handledBoundary = data.boundary;
        } catch (error) {
          this.#fail(error);
        } finally {
          this.#handlingBoundary = false;
        }
      } else if (data?.kind === "event") {
        this.#options.onEvent(data.event);
      }
    }
  };
};
var SimulationHost = class _SimulationHost {
  static #supportsLocalTransfer() {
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
      "inline",
      options,
      markStarted,
      _SimulationHost.#supportsLocalTransfer()
    );
  }
  /**
   * Run one game-owned simulation instance. Auto-downgrade is permitted before
   * sending start only; a live authority is never replaced by an empty fallback.
   */
  static async createSimulationHost({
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
      if (CANDIDATE !== "inline" && (!CAN_WORKER || CANDIDATE === "shared" && !CAN_SHARE)) {
        continue;
      }
      let worker;
      let started = false;
      const MARK_STARTED = () => {
        started = true;
      };
      try {
        if (CANDIDATE === "inline") {
          return await _SimulationHost.#startInline(OPTIONS, MARK_STARTED);
        }
        worker = new Worker(workerUrl, { type: "module", name: "gamekit-simulation" });
        return await SimulationConnection.connect(
          worker,
          () => {
            worker.terminate();
            worker = null;
          },
          CANDIDATE,
          OPTIONS,
          MARK_STARTED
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
};
var { createSimulationHost: CREATE_SIMULATION_HOST } = SimulationHost;
export {
  WorkerPacketRoute,
  bindSimulationPacketTransport,
  CREATE_SIMULATION_HOST as createSimulationHost,
  createSimulationPacketTransport,
  installSimulationWorker
};
