// modules/_rollback-shared/replay-changes.js
var ReplayChanges = class {
  /**
   * 확정 입력이 바뀐 지점만 읽습니다. 원본이 잘리거나 손상되면 프레임을 만들기 전에 중단합니다.
   * @param {{inputChanges: Uint8Array, inputSize: number, players: unknown[], tick: number}} segment
   */
  static *replayChanges({ inputChanges, inputSize, players, tick }) {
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
};
var REPLAY_CHANGES = ReplayChanges.replayChanges;

// modules/deterministic/utilities.js
var DeterministicPrimitives = class _DeterministicPrimitives {
  static nowMs() {
    return globalThis.performance?.now() ?? Date.now();
  }
  static compareIds(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }
  static integer(value, name, min = 0, max = 4294967295) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(name);
    }
    return value;
  }
  static bytes(value, name = "bytes") {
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
  static equalBytes(a, b) {
    if (a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }
  /** 문자열 ID 배열을 원소끼리 비교합니다(JSON 문자열을 만들지 않음). */
  static equalIds(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return false;
      }
    }
    return true;
  }
  /** adapter.saveInto로 `buffer`를 다시 채우고 쓴 범위의 보기를 돌려줍니다(보관하려면 slice). */
  static saveSnapshot(adapter, buffer) {
    adapter.saveInto(buffer.reset());
    return buffer.view();
  }
  static hashBytes(value, seed = 2166136261) {
    let h = seed >>> 0;
    const DATA = _DeterministicPrimitives.bytes(value);
    for (let i = 0; i < DATA.length; i++) {
      h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
    }
    return h;
  }
  static statelessRandom(seed, eventId) {
    let x = (seed ^ Math.imul(_DeterministicPrimitives.integer(eventId, "eventId"), 2654435769)) >>> 0;
    x = Math.imul(x ^ x >>> 16, 2246822507);
    x = Math.imul(x ^ x >>> 13, 3266489909);
    return (x ^ x >>> 16) >>> 0;
  }
  static signed(x) {
    return _DeterministicPrimitives.integer(x, "fixed-point result", -2147483648, 2147483647);
  }
};
var NOW_MS = DeterministicPrimitives.nowMs;
var COMPARE_IDS = DeterministicPrimitives.compareIds;
var INTEGER = DeterministicPrimitives.integer;
var BYTES = DeterministicPrimitives.bytes;
var EQUAL_BYTES = DeterministicPrimitives.equalBytes;
var EQUAL_IDS = DeterministicPrimitives.equalIds;
var SAVE_SNAPSHOT = DeterministicPrimitives.saveSnapshot;
var HASH_BYTES = DeterministicPrimitives.hashBytes;
var STATELESS_RANDOM = DeterministicPrimitives.statelessRandom;
var ByteBuffer = class {
  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(DeterministicPrimitives.integer(capacity, "capacity", 1, 2147483647));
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
    const DATA = DeterministicPrimitives.bytes(data);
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
var FIXED_POINT = Object.freeze({
  scale: 1024,
  fromNumber: (x) => DeterministicPrimitives.signed(Math.round(x * 1024)),
  toNumber: (x) => DeterministicPrimitives.signed(x) / 1024,
  add: (a, b) => DeterministicPrimitives.signed(DeterministicPrimitives.signed(a) + DeterministicPrimitives.signed(b)),
  sub: (a, b) => DeterministicPrimitives.signed(DeterministicPrimitives.signed(a) - DeterministicPrimitives.signed(b)),
  mul: (a, b) => {
    DeterministicPrimitives.signed(a);
    DeterministicPrimitives.signed(b);
    const PRODUCT = a * b;
    if (Number.isSafeInteger(PRODUCT)) {
      return DeterministicPrimitives.signed(Math.trunc(PRODUCT / 1024) || 0);
    }
    return DeterministicPrimitives.signed(Number(BigInt(a) * BigInt(b) / 1024n));
  },
  div: (a, b) => {
    if (DeterministicPrimitives.signed(b) === 0) {
      throw new RangeError("fixed-point division by zero");
    }
    return DeterministicPrimitives.signed(Math.trunc(DeterministicPrimitives.signed(a) * 1024 / b) || 0);
  }
});

// modules/_rollback-shared/protocol.js
var RollbackSharedProtocol = class _RollbackSharedProtocol {
  /** 헤더를 쓴 공유 Writer를 돌려줍니다. 본문을 쓴 뒤 바로 finish()로 꺼냅니다. tag는 헤더의 예약 u16입니다. */
  static beginPacket(type, sequence, tag = 0) {
    const W = PACKET_WRITER.reset();
    W.u32(MAGIC);
    W.u8(PROTOCOL_VERSION);
    W.u8(type);
    W.u16(tag);
    W.u32(sequence);
    return W;
  }
  static frameEqual(a, b) {
    if (!EQUAL_BYTES(a.input, b.input) || a.commands.length !== b.commands.length) {
      return false;
    }
    for (let i = 0; i < a.commands.length; i++) {
      if (a.commands[i].sequence !== b.commands[i].sequence || !EQUAL_BYTES(a.commands[i].payload, b.commands[i].payload)) {
        return false;
      }
    }
    return true;
  }
  static copyFrame(frame) {
    return {
      input: frame.input.slice(),
      commands: frame.commands.map((c) => ({
        ...c,
        payload: c.payload.slice()
      }))
    };
  }
  // Every live, recovery, replay and diagnostic execution crosses this same boundary.
  // 호출자는 매번 새 context 리터럴을 넘기므로 inputs 자리에 소유 복사본을 넣어 그대로 넘깁니다.
  // 어댑터가 받는 frame·command는 항상 새 복사본입니다(키 순서: input, commands, playerId, predicted).
  static runSimulationFrame(adapter, context) {
    const SOURCE = context.inputs, INPUTS = new Array(SOURCE.length);
    for (let i = 0; i < SOURCE.length; i++) {
      const FRAME = SOURCE[i];
      INPUTS[i] = {
        input: FRAME.input.slice(),
        commands: _RollbackSharedProtocol.copyCommands(FRAME.commands),
        playerId: FRAME.playerId,
        predicted: !!FRAME.predicted
      };
    }
    context.inputs = INPUTS;
    return adapter.step(context);
  }
  static copyCommands(commands) {
    const OUT = new Array(commands.length);
    for (let i = 0; i < commands.length; i++) {
      OUT[i] = {
        ...commands[i],
        payload: commands[i].payload.slice()
      };
    }
    return OUT;
  }
  static decodeReplayFrames({ inputChanges, commands, players, inputSize, tick }) {
    const CURRENT = players.map(() => null);
    const FRAMES = [];
    const CHANGES = REPLAY_CHANGES({ inputChanges: BYTES(inputChanges), players, inputSize, tick });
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
      const INPUTS = players.map((playerId, i) => ({
        playerId,
        input: CURRENT[i],
        commands: [],
        predicted: false
      }));
      for (; c < commands.length && commands[c].tick === t; c++) {
        const { tick: OMITTED_TICK, playerId: PLAYER_ID, ...COMMAND } = commands[c];
        COMMAND.payload = BYTES(COMMAND.payload);
        INPUTS[players.indexOf(PLAYER_ID)].commands.push(COMMAND);
      }
      FRAMES.push({ tick: t, inputs: INPUTS });
    }
    if (pending || c !== commands.length) {
      throw new Error("replay input changes");
    }
    return FRAMES;
  }
};
var BEGIN_PACKET = RollbackSharedProtocol.beginPacket;
var FRAME_EQUAL = RollbackSharedProtocol.frameEqual;
var COPY_FRAME = RollbackSharedProtocol.copyFrame;
var RUN_SIMULATION_FRAME = RollbackSharedProtocol.runSimulationFrame;
var DECODE_REPLAY_FRAMES = RollbackSharedProtocol.decodeReplayFrames;
var REPLAY_FORMAT_VERSION = "0.3.0-dev";
var PROTOCOL_VERSION = 3;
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
var MAGIC = 827015762;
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

// modules/replay/timeline.js
var Timeline = class _Timeline {
  static bytes(value) {
    if (value instanceof Uint8Array) {
      return value;
    }
    if (typeof value?.$bytes !== "string") {
      throw new TypeError("replay bytes");
    }
    return Uint8Array.from(atob(value.$bytes), (c) => c.charCodeAt(0));
  }
  static check(ok) {
    if (!ok) {
      throw new RangeError("replay timeline");
    }
  }
  static checkDuration(seconds, count) {
    _Timeline.check(Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 && count > 0 && count <= 15e4);
  }
  /** 세션의 확정 입력과 명령을 바뀐 시각에만 펼칩니다. 구간 전역 tick과 경기 시작 기준 초를 함께 반환합니다. */
  static replayTimeline(replay) {
    const EVENTS = [];
    let seconds = 0;
    const PARTS = replay.segments ?? [replay];
    _Timeline.check(Array.isArray(PARTS) && PARTS.length > 0 && PARTS.length <= 512);
    let cost = 0;
    for (const PART of PARTS) {
      let add = function(t, player, data, action) {
        _Timeline.check(EVENTS.length < 15e4 && Number.isSafeInteger(t) && t >= 0 && t < TICK && player >= 0);
        EVENTS.push({ time: START + t / RATE, tick: BASE + t, player: player + 1, data, action });
      };
      const { tick: TICK, tickRate: RATE, players: PLAYERS, commands: COMMANDS, inputSize: SIZE } = PART;
      _Timeline.check(
        Number.isSafeInteger(TICK) && TICK >= 0 && Number.isFinite(RATE) && RATE > 0 && RATE <= 1e3
      );
      _Timeline.check(
        Array.isArray(PLAYERS) && PLAYERS.length > 0 && PLAYERS.length <= 64 && Array.isArray(COMMANDS)
      );
      cost += TICK * PLAYERS.length;
      _Timeline.check(cost <= 1e6 && SIZE <= 4096 && SIZE >= 0);
      const START = seconds;
      const BASE = PART.baseTick ?? 0;
      _Timeline.check(Number.isSafeInteger(BASE) && BASE >= 0 && Number.isSafeInteger(BASE + TICK));
      const INITIAL = /* @__PURE__ */ new Set();
      for (const CHANGE of REPLAY_CHANGES({ ...PART, inputChanges: _Timeline.bytes(PART.inputChanges) })) {
        if (CHANGE.tick === 0) {
          INITIAL.add(CHANGE.player);
        }
        add(CHANGE.tick, CHANGE.player, CHANGE.input, false);
      }
      _Timeline.check(!TICK || INITIAL.size === PLAYERS.length);
      for (const COMMAND of COMMANDS) {
        add(COMMAND.tick, PLAYERS.indexOf(COMMAND.playerId), _Timeline.bytes(COMMAND.payload), true);
      }
      seconds += TICK / RATE;
    }
    _Timeline.checkDuration(seconds, EVENTS.length);
    const TRUNCATED = replay.truncated === true || PARTS.some((part) => part.truncated === true);
    return { events: EVENTS.sort((a, b) => a.time - b.time), seconds, truncated: TRUNCATED };
  }
};
var CHECK_DURATION = Timeline.checkDuration;
var REPLAY_TIMELINE = Timeline.replayTimeline;

// modules/metrics/protocol.js
var MetricsProtocol = class _MetricsProtocol {
  /** game·build·sessionId·matchId·category·target·action·mode에 쓰는 이름: 1~MAX_NAME_LENGTH자 문자열 */
  static isName(value) {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH;
  }
  /** props·summary: 배열이 아닌 JSON 객체 */
  static isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  static toBase64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) {
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(text);
  }
  /** JSON.stringify replacer: Uint8Array를 `{ $bytes: base64 }`로 바꿉니다. rollback replay의 입력·초기 상태가 바이트입니다. */
  static encodeBytes(_key, value) {
    return value instanceof Uint8Array ? { [BYTES_KEY]: _MetricsProtocol.toBase64(value) } : value;
  }
  /** JSON.parse reviver: 저장된 경기 기록을 다시 계산할 때 `{ $bytes }`를 Uint8Array로 되돌립니다. */
  static reviveBytes(_key, value) {
    if (value && typeof value === "object" && typeof value[BYTES_KEY] === "string" && Object.keys(value).length === 1) {
      return Uint8Array.from(atob(value[BYTES_KEY]), (char) => char.charCodeAt(0));
    }
    return value;
  }
  /** 값 하나를 배치에 넣었을 때의 JSON 크기(UTF-8 바이트). 클라이언트·서버가 같은 식으로 상한을 잽니다. undefined는 null로 셉니다. */
  static jsonBytes(value) {
    return SIZE_ENCODER.encode(JSON.stringify(value ?? null, _MetricsProtocol.encodeBytes)).byteLength;
  }
};
var IS_NAME = MetricsProtocol.isName;
var IS_RECORD = MetricsProtocol.isRecord;
var ENCODE_BYTES = MetricsProtocol.encodeBytes;
var REVIVE_BYTES = MetricsProtocol.reviveBytes;
var JSON_BYTES = MetricsProtocol.jsonBytes;
var EVENT_TYPES = Object.freeze(["session_start", "heartbeat", "event", "session_end"]);
var MAX_NAME_LENGTH = 64;
var MAX_REPLAY_BYTES = 9e5;
var VIEWPORT_STEPS = Object.freeze([0, 360, 480, 600, 768, 1024, 1280, 1600, 1920]);
var BYTES_KEY = "$bytes";
var SIZE_ENCODER = new TextEncoder();

// modules/metrics/game-replay.js
var GameReplay = class _GameReplay {
  // The compressed input is not trusted. Stop reading as soon as output exceeds
  // the envelope's declared size, even when a large expansion would fit in memory.
  static async transform(bytes, stream, limit) {
    const READER = new Blob([bytes]).stream().pipeThrough(stream).getReader();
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
  static encodeValue(key, value) {
    if (value instanceof Uint8Array) {
      if (value.byteLength > MAX_RAW_BYTES) {
        throw new RangeError("game replay bytes");
      }
      return ENCODE_BYTES(key, value);
    }
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
      return value;
    }
    if (Array.isArray(value)) {
      return value;
    }
    if (typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || typeof value.$bytes === "string" && Object.keys(value).length === 1) {
      throw new TypeError("game replay JSON");
    }
    return value;
  }
  static async encodeGameReplay(payload) {
    const RAW = new TextEncoder().encode(JSON.stringify(payload, _GameReplay.encodeValue));
    if (RAW.length > MAX_RAW_BYTES) {
      throw new RangeError("game replay size");
    }
    const GZIP = await _GameReplay.transform(RAW, new CompressionStream("gzip"), MAX_REPLAY_BYTES);
    const RECORD = { format: FORMAT, bytes: RAW.length, data: ENCODE_BYTES("", GZIP).$bytes };
    if (JSON_BYTES(RECORD) > MAX_REPLAY_BYTES) {
      throw new RangeError("game replay encoded size");
    }
    return Object.freeze(RECORD);
  }
  static decodeBytes(key, value) {
    const RESULT = REVIVE_BYTES(key, value);
    if (RESULT !== value && ENCODE_BYTES(key, RESULT).$bytes !== value.$bytes) {
      throw new TypeError("game replay base64");
    }
    return RESULT;
  }
  /** 기존 세션 기록은 원형을 유지한다. 압축 기록은 시간축을 생성하기 전에 한 번만 해제한다. */
  static async decodeGameReplay(record) {
    if (record?.format !== FORMAT) {
      return record;
    }
    const { bytes: BYTES2, data: DATA } = record;
    if (!Number.isSafeInteger(BYTES2) || BYTES2 < 1 || BYTES2 > MAX_RAW_BYTES || typeof DATA !== "string" || !DATA.length || DATA.length > MAX_REPLAY_BYTES || Object.keys(record).length !== 3 || JSON_BYTES(record) > MAX_REPLAY_BYTES) {
      throw new RangeError("game replay envelope");
    }
    const RAW = await _GameReplay.transform(
      _GameReplay.decodeBytes("", { $bytes: DATA }),
      new DecompressionStream("gzip"),
      BYTES2
    );
    if (RAW.length !== BYTES2) {
      throw new RangeError("game replay length");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(RAW), _GameReplay.decodeBytes);
  }
};
var ENCODE_GAME_REPLAY = GameReplay.encodeGameReplay;
var DECODE_GAME_REPLAY = GameReplay.decodeGameReplay;
var FORMAT = "gamekit-replay-gzip-v1";
var MAX_RAW_BYTES = 8 * 1024 * 1024;

// modules/replay/player.js
var Player = class {
  static presentation(record, describe, timeline) {
    const TRACK = timeline ? timeline(record) : REPLAY_TIMELINE(record.replay);
    const { seconds: SECONDS, events: EVENTS, truncated: TRUNCATED } = TRACK;
    if (!Array.isArray(EVENTS) || typeof TRUNCATED !== "boolean") {
      throw new TypeError("replay timeline");
    }
    CHECK_DURATION(SECONDS, EVENTS.length);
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
  /** 전용 Worker 하나가 한 경기를 재생합니다. 게임이 검증을 마친 뒤부터만 화면을 전달합니다. */
  static installReplayPlayer(options, ...args) {
    return new ReplayPlayer().open(options, ...args);
  }
};
var INSTALL_REPLAY_PLAYER = Player.installReplayPlayer;
var PROTOCOL = 1;
var ReplayPlayer = class {
  #describe;
  #timeline;
  #simulate;
  #draw;
  #width;
  #height;
  #legend;
  #opened;
  #duration;
  #requested;
  #canvas;
  #result;
  open({ describe, timeline, simulate, draw, width, height, legend = "" }) {
    this.#describe = describe;
    this.#timeline = timeline;
    this.#simulate = simulate;
    this.#draw = draw;
    this.#width = width;
    this.#height = height;
    this.#legend = legend;
    this.#opened = false;
    this.#duration = 0;
    this.#requested = 0;
    this.#canvas = null;
    self.onmessage = ({ data }) => {
      if (data?.protocol !== PROTOCOL) {
        return;
      }
      if (data.type === "open" && !this.#opened) {
        this.#opened = true;
        void this.#open(data.record);
      } else if (data.type === "seek" && this.#opened && Number.isFinite(data.seconds)) {
        this.#requested = Math.max(0, Math.min(this.#duration, data.seconds));
        this.#frame();
      }
    };
  }
  #fail(code) {
    this.#canvas = null;
    this.#result = void 0;
    self.postMessage({ type: "error", protocol: PROTOCOL, code });
  }
  #frame() {
    if (!this.#canvas) {
      return;
    }
    try {
      (0, this.#draw)(this.#canvas, this.#result, this.#requested);
      const BITMAP = this.#canvas.transferToImageBitmap();
      self.postMessage({ type: "frame", protocol: PROTOCOL, bitmap: BITMAP }, [BITMAP]);
    } catch {
      this.#fail("simulation");
    }
  }
  async #open(input) {
    let record;
    try {
      record = { ...input, replay: await DECODE_GAME_REPLAY(input.replay) };
      const TRACK = Player.presentation(record, this.#describe, this.#timeline);
      this.#duration = TRACK.seconds;
      self.postMessage(TRACK);
    } catch {
      this.#fail("format");
      return;
    }
    try {
      this.#result = await (0, this.#simulate)(record);
      this.#canvas = new OffscreenCanvas(this.#width, this.#height);
      self.postMessage({ type: "ready", protocol: PROTOCOL, legend: this.#legend });
      this.#frame();
    } catch (error) {
      this.#fail(error?.message === "hash" ? "hash" : "simulation");
    }
  }
};

// modules/replay/index.js
var Replay = class {
  static playReplay({ adapter, replay, simulationVersion = replay?.simulationVersion } = {}) {
    if (replay?.version !== REPLAY_FORMAT_VERSION || replay.simulationVersion !== simulationVersion || !Array.isArray(replay.players) || !Array.isArray(replay.commands)) {
      throw new Error("replay compatibility");
    }
    const FRAMES = DECODE_REPLAY_FRAMES(replay);
    const BASE_TICK = replay.baseTick ?? 0;
    adapter.load(BYTES(replay.initialState).slice());
    for (const F of FRAMES) {
      RUN_SIMULATION_FRAME(adapter, {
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
      hash: HASH_BYTES(SAVE_SNAPSHOT(adapter, new ByteBuffer()))
    };
  }
};
var PLAY_REPLAY = Replay.playReplay;
export {
  DECODE_GAME_REPLAY as decodeGameReplay,
  INSTALL_REPLAY_PLAYER as installReplayPlayer,
  PLAY_REPLAY as playReplay,
  REPLAY_CHANGES as replayChanges,
  REPLAY_TIMELINE as replayTimeline
};
