// modules/_rollback-shared/replay-changes.js
function* replayChanges({ inputChanges, inputSize, players, tick }) {
  if (!(inputChanges instanceof Uint8Array) || !Number.isSafeInteger(inputSize) || inputSize < 0 || !Array.isArray(players) || !players.length || !Number.isSafeInteger(tick) || tick < 0) {
    throw new Error("replay segment");
  }
  let at = 0;
  let next = 0;
  while (at < inputChanges.length) {
    for (let shift = 0; ; shift += 7) {
      if (at >= inputChanges.length || shift > 49) {
        throw new Error("replay delta");
      }
      const B = inputChanges[at++];
      next += (B & 127) * 2 ** shift;
      if (B < 128) {
        break;
      }
    }
    const PLAYER = inputChanges[at++];
    if (next >= tick || PLAYER === void 0 || PLAYER >= players.length || at + inputSize > inputChanges.length) {
      throw new Error("replay input changes");
    }
    yield { tick: next, player: PLAYER, input: inputChanges.slice(at, at + inputSize) };
    at += inputSize;
  }
}

// modules/deterministic/utilities.js
function integer(value, name, min = 0, max = 4294967295) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name);
  }
  return value;
}
function bytes(value, name = "bytes") {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${name} must be Uint8Array or ArrayBuffer`);
}
var ByteBuffer = class {
  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(integer(capacity, "capacity", 1, 2147483647));
    this.length = 0;
  }
  reset() {
    this.length = 0;
    return this;
  }
  /** 뒤에 `size` bytes를 쓸 자리를 확보하고 쓰기 시작 위치를 돌려줍니다. 길이는 쓰는 쪽이 늘립니다. */
  reserve(size) {
    const END = this.length + size;
    if (END > this.bytes.length) {
      const NEXT = new Uint8Array(Math.max(END, this.bytes.length * 2));
      NEXT.set(this.bytes.subarray(0, this.length));
      this.bytes = NEXT;
    }
    return this.length;
  }
  write(data) {
    const DATA = bytes(data);
    const AT = this.reserve(DATA.length);
    this.bytes.set(DATA, AT);
    this.length += DATA.length;
    return this;
  }
  /** 쓴 범위의 보기. 다음 reset·write 전까지만 유효합니다. */
  view() {
    return this.bytes.subarray(0, this.length);
  }
  /** 쓴 범위의 독립 복사본. */
  copy() {
    return this.bytes.slice(0, this.length);
  }
  /**
   * 쓴 범위를 소유권째 넘기고 버퍼는 같은 크기의 새 공간으로 바꿉니다(복사 없음).
   * 남는 공간이 쓴 길이의 1/8보다 크면 보관 메모리를 아끼려고 copy()와 같이 복사합니다.
   */
  take() {
    const LENGTH = this.length;
    this.length = 0;
    if (this.bytes.length - LENGTH > LENGTH >> 3) {
      return this.bytes.slice(0, LENGTH);
    }
    const TAKEN = this.bytes.subarray(0, LENGTH);
    this.bytes = new Uint8Array(this.bytes.length);
    return TAKEN;
  }
};
function saveSnapshot(adapter, buffer) {
  adapter.saveInto(buffer.reset());
  return buffer.view();
}
function hashBytes(value, seed = 2166136261) {
  let h = seed >>> 0;
  const DATA = bytes(value);
  for (let i = 0; i < DATA.length; i++) {
    h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
  }
  return h;
}
var SIGNED = (x) => integer(x, "fixed-point result", -2147483648, 2147483647);
var FIXED_POINT = Object.freeze({
  scale: 1024,
  fromNumber: (x) => SIGNED(Math.round(x * 1024)),
  toNumber: (x) => SIGNED(x) / 1024,
  add: (a, b) => SIGNED(SIGNED(a) + SIGNED(b)),
  sub: (a, b) => SIGNED(SIGNED(a) - SIGNED(b)),
  mul: (a, b) => {
    SIGNED(a);
    SIGNED(b);
    const PRODUCT = a * b;
    if (Number.isSafeInteger(PRODUCT)) {
      return SIGNED(Math.trunc(PRODUCT / 1024) || 0);
    }
    return SIGNED(Number(BigInt(a) * BigInt(b) / 1024n));
  },
  div: (a, b) => {
    if (SIGNED(b) === 0) {
      throw new RangeError("fixed-point division by zero");
    }
    return SIGNED(Math.trunc(SIGNED(a) * 1024 / b) || 0);
  }
});

// modules/_rollback-shared/protocol.js
var REPLAY_FORMAT_VERSION = "0.3.0-dev";
var CHUNK_SIZE = 16384;
var DEFAULTS = {
  mode: "rollback",
  inputScheduling: "configured",
  inputSafetyMarginMs: 8,
  inputJitterMultiplier: 2,
  tickRate: 60,
  baseInputDelayTicks: 2,
  minInputDelayTicks: 0,
  maxInputDelayTicks: 8,
  rollbackWindowTicks: 12,
  stateHistorySize: 64,
  predictionPolicy: "hold",
  stallPolicy: "wait",
  tickDriftThreshold: 2,
  pacingPolicy: "hold",
  checksumInterval: 30,
  maxCatchupSteps: 4,
  adaptiveInputDelay: true,
  heartbeatMs: 100,
  adaptationIntervalMs: 1e3,
  maxSnapshotBytes: 4 * 1024 * 1024,
  maxHistoryBytes: 64 * 1024 * 1024,
  maxReplayBytes: 64 * 1024 * 1024,
  maxCommandBytes: 2048,
  maxPendingCommands: 256,
  maxQueuedBytes: 5 * 1024 * 1024,
  recoveryTimeoutMs: 1e4,
  maxRecoveryAttempts: 3,
  peerInterruptMs: 1e3,
  peerTimeoutMs: 1e4
};
var PROFILES = Object.freeze({
  action: Object.freeze({
    ...DEFAULTS
  }),
  rts: Object.freeze({
    ...DEFAULTS,
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 12,
    rollbackWindowTicks: 6,
    stateHistorySize: 32,
    predictionPolicy: "neutral",
    checksumInterval: 20
  }),
  lockstep: Object.freeze({
    ...DEFAULTS,
    mode: "lockstep",
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 20,
    rollbackWindowTicks: 0,
    checksumInterval: 20,
    stateHistorySize: 32,
    predictionPolicy: "neutral"
  })
});
var ENCODER = new TextEncoder();
var DECODER = new TextDecoder("utf-8", {
  fatal: true
});
var TYPE = Object.freeze({
  HELLO: 1,
  INPUT: 2,
  CLOCK: 3,
  HASH: 4,
  REQUEST: 5,
  BEGIN: 6,
  CHUNK: 7,
  INPUT_RESERVATION: 8,
  INPUT_RESERVATION_ACK: 9
});
var HEADER = 12;
var SNAP_CHUNK_BYTES = CHUNK_SIZE - HEADER - 8;
var Writer = class {
  constructor(size = CHUNK_SIZE) {
    this.data = new Uint8Array(size);
    this.view = new DataView(this.data.buffer);
    this.offset = 0;
  }
  room(n) {
    if (this.offset + n > this.data.length) {
      throw new RangeError("packet capacity");
    }
  }
  u8(n) {
    this.room(1);
    this.view.setUint8(this.offset++, n);
  }
  u16(n) {
    this.room(2);
    this.view.setUint16(this.offset, n, true);
    this.offset += 2;
  }
  u32(n) {
    this.room(4);
    this.view.setUint32(this.offset, n, true);
    this.offset += 4;
  }
  i32(n) {
    this.room(4);
    this.view.setInt32(this.offset, n, true);
    this.offset += 4;
  }
  raw(b) {
    this.room(b.length);
    this.data.set(b, this.offset);
    this.offset += b.length;
  }
  finish() {
    return this.data.slice(0, this.offset);
  }
  reset() {
    this.offset = 0;
    return this;
  }
  usedBytes() {
    return this.data.subarray(0, this.offset);
  }
};
var PACKET_WRITER = new Writer();
function runSimulationFrame(adapter, context) {
  const SOURCE = context.inputs, INPUTS = new Array(SOURCE.length);
  for (let i = 0; i < SOURCE.length; i++) {
    const FRAME = SOURCE[i];
    INPUTS[i] = {
      input: FRAME.input.slice(),
      commands: copyCommands(FRAME.commands),
      playerId: FRAME.playerId,
      predicted: !!FRAME.predicted
    };
  }
  context.inputs = INPUTS;
  return adapter.step(context);
}
function copyCommands(commands) {
  const OUT = new Array(commands.length);
  for (let i = 0; i < commands.length; i++) {
    OUT[i] = {
      ...commands[i],
      payload: commands[i].payload.slice()
    };
  }
  return OUT;
}
function decodeReplayFrames({ inputChanges, commands, players, inputSize, tick }) {
  const CURRENT = players.map(() => null);
  const FRAMES = [];
  const CHANGES = replayChanges({ inputChanges: bytes(inputChanges), players, inputSize, tick });
  const READ = () => CHANGES.next().value;
  let pending = READ();
  let c = 0;
  for (let t = 0; t < tick; t++) {
    while (pending && pending.tick === t) {
      CURRENT[pending.player] = pending.input;
      pending = READ();
    }
    if (CURRENT.some((x) => !x)) {
      throw new Error("replay input changes");
    }
    const INPUTS = players.map((playerId, i) => ({ playerId, input: CURRENT[i], commands: [], predicted: false }));
    for (; c < commands.length && commands[c].tick === t; c++) {
      const { tick: OMITTED_TICK, playerId: PLAYER_ID, ...COMMAND } = commands[c];
      COMMAND.payload = bytes(COMMAND.payload);
      INPUTS[players.indexOf(PLAYER_ID)].commands.push(COMMAND);
    }
    FRAMES.push({ tick: t, inputs: INPUTS });
  }
  if (pending || c !== commands.length) {
    throw new Error("replay input changes");
  }
  return FRAMES;
}

// modules/replay/timeline.js
function bytes2(value) {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (typeof value?.$bytes !== "string") {
    throw new TypeError("replay bytes");
  }
  return Uint8Array.from(atob(value.$bytes), (c) => c.charCodeAt(0));
}
function check(ok) {
  if (!ok) {
    throw new RangeError("replay timeline");
  }
}
function checkDuration(seconds, count) {
  check(Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 && count > 0 && count <= 15e4);
}
function replayTimeline(replay) {
  const EVENTS = [];
  let seconds = 0;
  const PARTS = replay.segments ?? [replay];
  check(Array.isArray(PARTS) && PARTS.length > 0 && PARTS.length <= 512);
  let cost = 0;
  for (const PART of PARTS) {
    let add = function(t, player, data, action) {
      check(EVENTS.length < 15e4 && Number.isSafeInteger(t) && t >= 0 && t < TICK && player >= 0);
      EVENTS.push({ time: START + t / RATE, tick: BASE + t, player: player + 1, data, action });
    };
    const { tick: TICK, tickRate: RATE, players: PLAYERS, commands: COMMANDS, inputSize: SIZE } = PART;
    check(Number.isSafeInteger(TICK) && TICK >= 0 && Number.isFinite(RATE) && RATE > 0 && RATE <= 1e3);
    check(Array.isArray(PLAYERS) && PLAYERS.length > 0 && PLAYERS.length <= 64 && Array.isArray(COMMANDS));
    cost += TICK * PLAYERS.length;
    check(cost <= 1e6 && SIZE <= 4096 && SIZE >= 0);
    const START = seconds;
    const BASE = PART.baseTick ?? 0;
    check(Number.isSafeInteger(BASE) && BASE >= 0 && Number.isSafeInteger(BASE + TICK));
    const INITIAL = /* @__PURE__ */ new Set();
    for (const CHANGE of replayChanges({ ...PART, inputChanges: bytes2(PART.inputChanges) })) {
      if (CHANGE.tick === 0) {
        INITIAL.add(CHANGE.player);
      }
      add(CHANGE.tick, CHANGE.player, CHANGE.input, false);
    }
    check(!TICK || INITIAL.size === PLAYERS.length);
    for (const COMMAND of COMMANDS) {
      add(COMMAND.tick, PLAYERS.indexOf(COMMAND.playerId), bytes2(COMMAND.payload), true);
    }
    seconds += TICK / RATE;
  }
  checkDuration(seconds, EVENTS.length);
  const TRUNCATED = replay.truncated === true || PARTS.some((part) => part.truncated === true);
  return { events: EVENTS.sort((a, b) => a.time - b.time), seconds, truncated: TRUNCATED };
}

// modules/metrics/protocol.js
var EVENT_TYPES = Object.freeze(["session_start", "heartbeat", "event", "session_end"]);
var MAX_REPLAY_BYTES = 9e5;
var VIEWPORT_STEPS = Object.freeze([0, 360, 480, 600, 768, 1024, 1280, 1600, 1920]);
var BYTES_KEY = "$bytes";
var SIZE_ENCODER = new TextEncoder();
function toBase64(bytes3) {
  let text = "";
  for (let i = 0; i < bytes3.length; i += 32768) {
    text += String.fromCharCode(...bytes3.subarray(i, i + 32768));
  }
  return btoa(text);
}
function encodeBytes(_key, value) {
  return value instanceof Uint8Array ? { [BYTES_KEY]: toBase64(value) } : value;
}
function reviveBytes(_key, value) {
  if (value && typeof value === "object" && typeof value[BYTES_KEY] === "string" && Object.keys(value).length === 1) {
    return Uint8Array.from(atob(value[BYTES_KEY]), (char) => char.charCodeAt(0));
  }
  return value;
}
function jsonBytes(value) {
  return SIZE_ENCODER.encode(JSON.stringify(value ?? null, encodeBytes)).byteLength;
}

// modules/metrics/game-replay.js
var FORMAT = "gamekit-replay-gzip-v1";
var MAX_RAW_BYTES = 8 * 1024 * 1024;
async function transform(bytes3, stream, limit) {
  const READER = new Blob([bytes3]).stream().pipeThrough(stream).getReader();
  const BUFFER = new Uint8Array(limit);
  let offset = 0;
  try {
    while (true) {
      const { value: VALUE, done: DONE } = await READER.read();
      if (DONE) {
        return BUFFER.subarray(0, offset);
      }
      if (VALUE.length > limit - offset) {
        await READER.cancel();
        throw new RangeError("game replay size");
      }
      BUFFER.set(VALUE, offset);
      offset += VALUE.length;
    }
  } finally {
    READER.releaseLock();
  }
}
function decodeBytes(key, value) {
  const RESULT = reviveBytes(key, value);
  if (RESULT !== value && encodeBytes(key, RESULT).$bytes !== value.$bytes) {
    throw new TypeError("game replay base64");
  }
  return RESULT;
}
async function decodeGameReplay(record) {
  if (record?.format !== FORMAT) {
    return record;
  }
  const { bytes: BYTES, data: DATA } = record;
  if (!Number.isSafeInteger(BYTES) || BYTES < 1 || BYTES > MAX_RAW_BYTES || typeof DATA !== "string" || !DATA.length || DATA.length > MAX_REPLAY_BYTES || Object.keys(record).length !== 3 || jsonBytes(record) > MAX_REPLAY_BYTES) {
    throw new RangeError("game replay envelope");
  }
  const RAW = await transform(decodeBytes("", { $bytes: DATA }), new DecompressionStream("gzip"), BYTES);
  if (RAW.length !== BYTES) {
    throw new RangeError("game replay length");
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(RAW), decodeBytes);
}

// modules/replay/player.js
var PROTOCOL = 1;
function presentation(record, describe, timeline) {
  const TRACK = timeline ? timeline(record) : replayTimeline(record.replay);
  const { seconds: SECONDS, events: EVENTS, truncated: TRUNCATED } = TRACK;
  if (!Array.isArray(EVENTS) || typeof TRUNCATED !== "boolean") {
    throw new TypeError("replay timeline");
  }
  checkDuration(SECONDS, EVENTS.length);
  let previous = 0;
  const ITEMS = EVENTS.map((event) => {
    const { time: TIME, tick: TICK, action: ACTION } = event;
    const LABEL = timeline ? event.label : describe(event, record);
    if (!Number.isFinite(TIME) || TIME < previous || TIME > SECONDS || !Number.isSafeInteger(TICK) || TICK < 0 || typeof ACTION !== "boolean" || typeof LABEL !== "string" || LABEL.length > 256) {
      throw new TypeError("replay event");
    }
    previous = TIME;
    return { time: TIME, tick: TICK, action: ACTION, label: LABEL };
  });
  return { type: "timeline", protocol: PROTOCOL, seconds: SECONDS, events: ITEMS, truncated: TRUNCATED };
}
function installReplayPlayer({ describe, timeline, simulate, draw, width, height, legend = "" }) {
  let opened = false;
  let duration = 0;
  let requested = 0;
  let canvas = null;
  let result;
  function fail(code) {
    canvas = null;
    result = void 0;
    self.postMessage({ type: "error", protocol: PROTOCOL, code });
  }
  function frame() {
    if (!canvas) {
      return;
    }
    try {
      draw(canvas, result, requested);
      const BITMAP = canvas.transferToImageBitmap();
      self.postMessage({ type: "frame", protocol: PROTOCOL, bitmap: BITMAP }, [BITMAP]);
    } catch {
      fail("simulation");
    }
  }
  async function open(input) {
    let record;
    try {
      record = { ...input, replay: await decodeGameReplay(input.replay) };
      const TRACK = presentation(record, describe, timeline);
      duration = TRACK.seconds;
      self.postMessage(TRACK);
    } catch {
      fail("format");
      return;
    }
    try {
      result = await simulate(record);
      canvas = new OffscreenCanvas(width, height);
      self.postMessage({ type: "ready", protocol: PROTOCOL, legend });
      frame();
    } catch (error) {
      fail(error?.message === "hash" ? "hash" : "simulation");
    }
  }
  self.onmessage = ({ data }) => {
    if (data?.protocol !== PROTOCOL) {
      return;
    }
    if (data.type === "open" && !opened) {
      opened = true;
      void open(data.record);
    } else if (data.type === "seek" && opened && Number.isFinite(data.seconds)) {
      requested = Math.max(0, Math.min(duration, data.seconds));
      frame();
    }
  };
}

// modules/replay/index.js
function playReplay({ adapter, replay, simulationVersion = replay?.simulationVersion } = {}) {
  if (replay?.version !== REPLAY_FORMAT_VERSION || replay.simulationVersion !== simulationVersion || !Array.isArray(replay.players) || !Array.isArray(replay.commands)) {
    throw new Error("replay compatibility");
  }
  const FRAMES = decodeReplayFrames(replay);
  const BASE_TICK = replay.baseTick ?? 0;
  adapter.load(bytes(replay.initialState).slice());
  for (const F of FRAMES) {
    runSimulationFrame(adapter, {
      tick: BASE_TICK + F.tick,
      tickRate: replay.tickRate,
      inputs: F.inputs.map((x) => ({
        ...x,
        commands: x.commands.map((c) => ({ ...c, executeTick: c.executeTick + BASE_TICK }))
      })),
      resimulating: true,
      replaying: true,
      ...replay.membershipEpoch === void 0 ? {} : { membershipEpoch: replay.membershipEpoch }
    });
  }
  return {
    tick: FRAMES.length,
    hash: hashBytes(saveSnapshot(adapter, new ByteBuffer()))
  };
}
export {
  decodeGameReplay,
  installReplayPlayer,
  playReplay,
  replayChanges,
  replayTimeline
};
