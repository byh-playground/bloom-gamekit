// modules/transport/group-occupancy.js
var GROUP_ROOM_OCCUPANCY_PROBE_MS = 1200;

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

// modules/transport/nostr-crypto.js
var NostrCrypto = class _NostrCrypto {
  static nostrMod(nostrValue, nostrModulus = NOSTR_FIELD) {
    const NOSTR_REMAINDER = nostrValue % nostrModulus;
    return NOSTR_REMAINDER < 0n ? NOSTR_REMAINDER + nostrModulus : NOSTR_REMAINDER;
  }
  static nostrPow(nostrBase, nostrExponent) {
    let nostrResult = 1n;
    nostrBase = _NostrCrypto.nostrMod(nostrBase);
    while (nostrExponent > 0n) {
      if (nostrExponent & 1n) {
        nostrResult = _NostrCrypto.nostrMod(nostrResult * nostrBase);
      }
      nostrBase = _NostrCrypto.nostrMod(nostrBase * nostrBase);
      nostrExponent >>= 1n;
    }
    return nostrResult;
  }
  static nostrDouble(nostrPoint) {
    const [NOSTR_X, NOSTR_Y, NOSTR_Z] = nostrPoint;
    if (NOSTR_Z === 0n || NOSTR_Y === 0n) {
      return NOSTR_INFINITY;
    }
    const NOSTR_A = _NostrCrypto.nostrMod(NOSTR_X * NOSTR_X);
    const NOSTR_B = _NostrCrypto.nostrMod(NOSTR_Y * NOSTR_Y);
    const NOSTR_C = _NostrCrypto.nostrMod(NOSTR_B * NOSTR_B);
    const NOSTR_D = _NostrCrypto.nostrMod(
      2n * (_NostrCrypto.nostrMod((NOSTR_X + NOSTR_B) ** 2n) - NOSTR_A - NOSTR_C)
    );
    const NOSTR_E = _NostrCrypto.nostrMod(3n * NOSTR_A);
    const NOSTR_NEXT_X = _NostrCrypto.nostrMod(NOSTR_E * NOSTR_E - 2n * NOSTR_D);
    return [
      NOSTR_NEXT_X,
      _NostrCrypto.nostrMod(NOSTR_E * (NOSTR_D - NOSTR_NEXT_X) - 8n * NOSTR_C),
      _NostrCrypto.nostrMod(2n * NOSTR_Y * NOSTR_Z)
    ];
  }
  static nostrAdd(nostrLeft, nostrRight) {
    if (nostrLeft[2] === 0n) {
      return nostrRight;
    }
    if (nostrRight[2] === 0n) {
      return nostrLeft;
    }
    const [NOSTR_X1, NOSTR_Y1, NOSTR_Z1] = nostrLeft;
    const [NOSTR_X2, NOSTR_Y2, NOSTR_Z2] = nostrRight;
    const NOSTR_Z1_SQUARED = _NostrCrypto.nostrMod(NOSTR_Z1 * NOSTR_Z1);
    const NOSTR_Z2_SQUARED = _NostrCrypto.nostrMod(NOSTR_Z2 * NOSTR_Z2);
    const NOSTR_U1 = _NostrCrypto.nostrMod(NOSTR_X1 * NOSTR_Z2_SQUARED);
    const NOSTR_U2 = _NostrCrypto.nostrMod(NOSTR_X2 * NOSTR_Z1_SQUARED);
    const NOSTR_S1 = _NostrCrypto.nostrMod(NOSTR_Y1 * NOSTR_Z2_SQUARED * NOSTR_Z2);
    const NOSTR_S2 = _NostrCrypto.nostrMod(NOSTR_Y2 * NOSTR_Z1_SQUARED * NOSTR_Z1);
    if (NOSTR_U1 === NOSTR_U2) {
      return NOSTR_S1 === NOSTR_S2 ? _NostrCrypto.nostrDouble(nostrLeft) : NOSTR_INFINITY;
    }
    const NOSTR_H = _NostrCrypto.nostrMod(NOSTR_U2 - NOSTR_U1);
    const NOSTR_I = _NostrCrypto.nostrMod(4n * NOSTR_H * NOSTR_H);
    const NOSTR_J = _NostrCrypto.nostrMod(NOSTR_H * NOSTR_I);
    const NOSTR_R = _NostrCrypto.nostrMod(2n * (NOSTR_S2 - NOSTR_S1));
    const NOSTR_V = _NostrCrypto.nostrMod(NOSTR_U1 * NOSTR_I);
    const NOSTR_NEXT_X = _NostrCrypto.nostrMod(NOSTR_R * NOSTR_R - NOSTR_J - 2n * NOSTR_V);
    return [
      NOSTR_NEXT_X,
      _NostrCrypto.nostrMod(NOSTR_R * (NOSTR_V - NOSTR_NEXT_X) - 2n * NOSTR_S1 * NOSTR_J),
      _NostrCrypto.nostrMod(((NOSTR_Z1 + NOSTR_Z2) ** 2n - NOSTR_Z1_SQUARED - NOSTR_Z2_SQUARED) * NOSTR_H)
    ];
  }
  static nostrMultiply(nostrScalar, nostrPoint = NOSTR_GENERATOR) {
    let nostrResult = NOSTR_INFINITY;
    while (nostrScalar > 0n) {
      if (nostrScalar & 1n) {
        nostrResult = _NostrCrypto.nostrAdd(nostrResult, nostrPoint);
      }
      nostrPoint = _NostrCrypto.nostrDouble(nostrPoint);
      nostrScalar >>= 1n;
    }
    return nostrResult;
  }
  static nostrAffine(nostrPoint) {
    if (nostrPoint[2] === 0n) {
      return null;
    }
    const NOSTR_INVERSE = _NostrCrypto.nostrPow(nostrPoint[2], NOSTR_FIELD - 2n);
    const NOSTR_INVERSE_SQUARED = _NostrCrypto.nostrMod(NOSTR_INVERSE * NOSTR_INVERSE);
    return [
      _NostrCrypto.nostrMod(nostrPoint[0] * NOSTR_INVERSE_SQUARED),
      _NostrCrypto.nostrMod(nostrPoint[1] * NOSTR_INVERSE_SQUARED * NOSTR_INVERSE)
    ];
  }
  static nostrLiftX(nostrX) {
    if (nostrX >= NOSTR_FIELD) {
      return null;
    }
    const NOSTR_C = _NostrCrypto.nostrMod(nostrX ** 3n + 7n);
    const NOSTR_Y = _NostrCrypto.nostrPow(NOSTR_C, (NOSTR_FIELD + 1n) / 4n);
    if (_NostrCrypto.nostrMod(NOSTR_Y * NOSTR_Y) !== NOSTR_C) {
      return null;
    }
    return [nostrX, NOSTR_Y & 1n ? NOSTR_FIELD - NOSTR_Y : NOSTR_Y, 1n];
  }
  static nostrRequireBytes(nostrValue, nostrLength, nostrName) {
    if (!(nostrValue instanceof Uint8Array) || nostrValue.length !== nostrLength) {
      throw new TypeError(`${nostrName} must be a ${nostrLength}-byte Uint8Array`);
    }
    return new Uint8Array(nostrValue);
  }
  static nostrBytesToNumber(nostrBytes) {
    let nostrValue = 0n;
    for (const NOSTR_BYTE of nostrBytes) {
      nostrValue = nostrValue << 8n | BigInt(NOSTR_BYTE);
    }
    return nostrValue;
  }
  static nostrNumberToBytes(nostrValue) {
    const NOSTR_BYTES = new Uint8Array(32);
    for (let nostrIndex = 31; nostrIndex >= 0; nostrIndex--) {
      NOSTR_BYTES[nostrIndex] = Number(nostrValue & 255n);
      nostrValue >>= 8n;
    }
    return NOSTR_BYTES;
  }
  static nostrToHex(nostrBytes) {
    return Array.from(nostrBytes, (nostrByte) => nostrByte.toString(16).padStart(2, "0")).join("");
  }
  static nostrFromHex(nostrHex) {
    return Uint8Array.from(nostrHex.match(/../g), (nostrByte) => parseInt(nostrByte, 16));
  }
  static nostrConcat(...nostrParts) {
    const NOSTR_BYTES = new Uint8Array(
      nostrParts.reduce((nostrSize, nostrPart) => nostrSize + nostrPart.length, 0)
    );
    let nostrOffset = 0;
    for (const NOSTR_PART of nostrParts) {
      NOSTR_BYTES.set(NOSTR_PART, nostrOffset);
      nostrOffset += NOSTR_PART.length;
    }
    return NOSTR_BYTES;
  }
  static nostrRequireCrypto(nostrCryptoImpl, nostrRandom = false) {
    if (!nostrCryptoImpl?.subtle || typeof nostrCryptoImpl.subtle.digest !== "function" || nostrRandom && typeof nostrCryptoImpl.getRandomValues !== "function") {
      throw new Error("Nostr signaling requires WebCrypto SHA-256 and secure randomness (use HTTPS)");
    }
  }
  static async nostrHash(nostrBytes, nostrCryptoImpl) {
    _NostrCrypto.nostrRequireCrypto(nostrCryptoImpl);
    return new Uint8Array(await nostrCryptoImpl.subtle.digest("SHA-256", nostrBytes));
  }
  static async nostrTaggedHash(nostrTag, nostrBytes, nostrCryptoImpl) {
    const NOSTR_TAG_HASH = await _NostrCrypto.nostrHash(NOSTR_ENCODER.encode(nostrTag), nostrCryptoImpl);
    return _NostrCrypto.nostrHash(
      _NostrCrypto.nostrConcat(NOSTR_TAG_HASH, NOSTR_TAG_HASH, nostrBytes),
      nostrCryptoImpl
    );
  }
  static nostrPublicKey(nostrSecret) {
    const NOSTR_SECRET_COPY = _NostrCrypto.nostrRequireBytes(nostrSecret, 32, "secret");
    try {
      const NOSTR_SCALAR = _NostrCrypto.nostrBytesToNumber(NOSTR_SECRET_COPY);
      if (NOSTR_SCALAR === 0n || NOSTR_SCALAR >= NOSTR_ORDER) {
        throw new RangeError("Invalid secp256k1 secret");
      }
      return _NostrCrypto.nostrNumberToBytes(_NostrCrypto.nostrAffine(_NostrCrypto.nostrMultiply(NOSTR_SCALAR))[0]);
    } finally {
      NOSTR_SECRET_COPY.fill(0);
    }
  }
  static async nostrVerify(nostrSignature, nostrMessage, nostrPublic, nostrCryptoImpl) {
    if (!(nostrSignature instanceof Uint8Array) || nostrSignature.length !== 64 || !(nostrMessage instanceof Uint8Array) || nostrMessage.length !== 32 || !(nostrPublic instanceof Uint8Array) || nostrPublic.length !== 32) {
      return false;
    }
    const NOSTR_SIGNATURE_COPY = new Uint8Array(nostrSignature);
    const NOSTR_MESSAGE_COPY = new Uint8Array(nostrMessage);
    const NOSTR_PUBLIC_COPY = new Uint8Array(nostrPublic);
    const NOSTR_POINT = _NostrCrypto.nostrLiftX(_NostrCrypto.nostrBytesToNumber(NOSTR_PUBLIC_COPY));
    const NOSTR_R = _NostrCrypto.nostrBytesToNumber(NOSTR_SIGNATURE_COPY.subarray(0, 32));
    const NOSTR_S = _NostrCrypto.nostrBytesToNumber(NOSTR_SIGNATURE_COPY.subarray(32));
    if (!NOSTR_POINT || NOSTR_R >= NOSTR_FIELD || NOSTR_S >= NOSTR_ORDER) {
      return false;
    }
    const NOSTR_CHALLENGE = _NostrCrypto.nostrBytesToNumber(
      await _NostrCrypto.nostrTaggedHash(
        "BIP0340/challenge",
        _NostrCrypto.nostrConcat(
          NOSTR_SIGNATURE_COPY.subarray(0, 32),
          NOSTR_PUBLIC_COPY,
          NOSTR_MESSAGE_COPY
        ),
        nostrCryptoImpl
      )
    ) % NOSTR_ORDER;
    const NOSTR_RESULT = _NostrCrypto.nostrAffine(
      _NostrCrypto.nostrAdd(
        _NostrCrypto.nostrMultiply(NOSTR_S),
        _NostrCrypto.nostrMultiply(NOSTR_CHALLENGE, [NOSTR_POINT[0], _NostrCrypto.nostrMod(-NOSTR_POINT[1]), 1n])
      )
    );
    return NOSTR_RESULT !== null && (NOSTR_RESULT[1] & 1n) === 0n && NOSTR_RESULT[0] === NOSTR_R;
  }
  static async nostrSign(nostrMessage, nostrSecret, nostrAuxiliary, nostrCryptoImpl) {
    const NOSTR_MESSAGE_COPY = _NostrCrypto.nostrRequireBytes(nostrMessage, 32, "message");
    const NOSTR_AUXILIARY_COPY = _NostrCrypto.nostrRequireBytes(nostrAuxiliary, 32, "auxiliary randomness");
    const NOSTR_SECRET_COPY = _NostrCrypto.nostrRequireBytes(nostrSecret, 32, "secret");
    let nostrMaskedSecret;
    try {
      const NOSTR_SCALAR = _NostrCrypto.nostrBytesToNumber(NOSTR_SECRET_COPY);
      if (NOSTR_SCALAR === 0n || NOSTR_SCALAR >= NOSTR_ORDER) {
        throw new RangeError("Invalid secp256k1 secret");
      }
      const NOSTR_POINT = _NostrCrypto.nostrAffine(_NostrCrypto.nostrMultiply(NOSTR_SCALAR));
      const NOSTR_NORMALIZED_SECRET = NOSTR_POINT[1] & 1n ? NOSTR_ORDER - NOSTR_SCALAR : NOSTR_SCALAR;
      const NOSTR_PUBLIC = _NostrCrypto.nostrNumberToBytes(NOSTR_POINT[0]);
      const NOSTR_AUXILIARY_HASH = await _NostrCrypto.nostrTaggedHash(
        "BIP0340/aux",
        NOSTR_AUXILIARY_COPY,
        nostrCryptoImpl
      );
      nostrMaskedSecret = _NostrCrypto.nostrNumberToBytes(NOSTR_NORMALIZED_SECRET);
      for (let nostrIndex = 0; nostrIndex < 32; nostrIndex++) {
        nostrMaskedSecret[nostrIndex] ^= NOSTR_AUXILIARY_HASH[nostrIndex];
      }
      const NOSTR_NONCE = _NostrCrypto.nostrBytesToNumber(
        await _NostrCrypto.nostrTaggedHash(
          "BIP0340/nonce",
          _NostrCrypto.nostrConcat(nostrMaskedSecret, NOSTR_PUBLIC, NOSTR_MESSAGE_COPY),
          nostrCryptoImpl
        )
      ) % NOSTR_ORDER;
      if (NOSTR_NONCE === 0n) {
        throw new Error("BIP340 nonce generation failed");
      }
      const NOSTR_NONCE_POINT = _NostrCrypto.nostrAffine(_NostrCrypto.nostrMultiply(NOSTR_NONCE));
      const NOSTR_NORMALIZED_NONCE = NOSTR_NONCE_POINT[1] & 1n ? NOSTR_ORDER - NOSTR_NONCE : NOSTR_NONCE;
      const NOSTR_R = _NostrCrypto.nostrNumberToBytes(NOSTR_NONCE_POINT[0]);
      const NOSTR_CHALLENGE = _NostrCrypto.nostrBytesToNumber(
        await _NostrCrypto.nostrTaggedHash(
          "BIP0340/challenge",
          _NostrCrypto.nostrConcat(NOSTR_R, NOSTR_PUBLIC, NOSTR_MESSAGE_COPY),
          nostrCryptoImpl
        )
      ) % NOSTR_ORDER;
      const NOSTR_SIGNATURE = _NostrCrypto.nostrConcat(
        NOSTR_R,
        _NostrCrypto.nostrNumberToBytes(
          _NostrCrypto.nostrMod(
            NOSTR_NORMALIZED_NONCE + NOSTR_CHALLENGE * NOSTR_NORMALIZED_SECRET,
            NOSTR_ORDER
          )
        )
      );
      if (!await _NostrCrypto.nostrVerify(NOSTR_SIGNATURE, NOSTR_MESSAGE_COPY, NOSTR_PUBLIC, nostrCryptoImpl)) {
        throw new Error("BIP340 signature self-check failed");
      }
      return NOSTR_SIGNATURE;
    } finally {
      NOSTR_SECRET_COPY.fill(0);
      NOSTR_AUXILIARY_COPY.fill(0);
      nostrMaskedSecret?.fill(0);
    }
  }
};
var NOSTR_BYTES_TO_NUMBER = NostrCrypto.nostrBytesToNumber;
var NOSTR_TO_HEX = NostrCrypto.nostrToHex;
var NOSTR_FROM_HEX = NostrCrypto.nostrFromHex;
var NOSTR_REQUIRE_CRYPTO = NostrCrypto.nostrRequireCrypto;
var NOSTR_HASH = NostrCrypto.nostrHash;
var NOSTR_PUBLIC_KEY = NostrCrypto.nostrPublicKey;
var NOSTR_VERIFY = NostrCrypto.nostrVerify;
var NOSTR_SIGN = NostrCrypto.nostrSign;
var NOSTR_FIELD = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
var NOSTR_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
var NOSTR_GENERATOR = [
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
  1n
];
var NOSTR_INFINITY = [0n, 1n, 0n];
var NOSTR_ENCODER = new TextEncoder();
var NOSTR_CRYPTO = Object.freeze({
  publicKey: NostrCrypto.nostrPublicKey,
  sign: (nostrMessage, nostrSecret, nostrAuxiliary) => NostrCrypto.nostrSign(nostrMessage, nostrSecret, nostrAuxiliary, globalThis.crypto),
  verify: (nostrSignature, nostrMessage, nostrPublic) => NostrCrypto.nostrVerify(nostrSignature, nostrMessage, nostrPublic, globalThis.crypto)
});

// modules/transport/nostr.js
var Nostr = class {
  static nostrIsSignalMessage(nostrMessage) {
    return nostrMessage !== null && typeof nostrMessage === "object" && !Array.isArray(nostrMessage) && Object.prototype.hasOwnProperty.call(nostrMessage, "type") && NOSTR_SIGNAL_TYPES.has(nostrMessage.type);
  }
  static nostrListen(nostrSocket, nostrType, nostrHandler) {
    if (typeof nostrSocket.addEventListener === "function") {
      nostrSocket.addEventListener(nostrType, nostrHandler);
      return () => nostrSocket.removeEventListener(nostrType, nostrHandler);
    }
    const NOSTR_PROPERTY = `on${nostrType}`;
    nostrSocket[NOSTR_PROPERTY] = nostrHandler;
    return () => {
      if (nostrSocket[NOSTR_PROPERTY] === nostrHandler) {
        nostrSocket[NOSTR_PROPERTY] = null;
      }
    };
  }
};
var NOSTR_HEX32 = /^[0-9a-f]{64}$/;
var NOSTR_HEX64 = /^[0-9a-f]{128}$/;
var NOSTR_SIGNAL_TYPES = /* @__PURE__ */ new Set(["discover", "presence", "offer", "answer", "ice", "bye", "group"]);
var NOSTR_CONTENT_LIMIT = 128 * 1024;
var NOSTR_FRESH_SECONDS = 120;
var NOSTR_FUTURE_SECONDS = 30;
async function createNostrSignaler(...args) {
  return new NostrSignaler().open(...args);
}
var NostrSignaler = class {
  #room;
  #namespace;
  #timeoutMs;
  #onStatus;
  #cryptoImpl;
  #signal;
  #publishIntervalMs;
  #maxVerificationsPerSecond;
  #verificationBurst;
  #identity;
  #nostrUrls;
  #nostrSecret;
  #nostrId;
  #nostrRoomTag;
  #nostrSubscription;
  #nostrListeners;
  #nostrBacklog;
  #nostrSeen;
  #nostrVerifying;
  #nostrPending;
  #nostrStates;
  #verificationTokens;
  #verificationAt;
  #verificationMetrics;
  #nostrClosed;
  #nostrSending;
  #nostrSendTail;
  #nostrLastPublication;
  #nostrWaiters;
  #nostrHasSubscriber;
  #nostrReadyResolve;
  #nostrReadyReject;
  #nostrInitializationSettled;
  async open({
    room,
    namespace = "rollback-netcode",
    relays = ["wss://relay.primal.net", "wss://relay.damus.io"],
    timeoutMs = 1e4,
    onStatus = () => {
    },
    WebSocketImpl: webSocketImpl = globalThis.WebSocket,
    cryptoImpl = globalThis.crypto,
    signal,
    publishIntervalMs = 500,
    maxVerificationsPerSecond = 16,
    verificationBurst = 8,
    identity
  } = {}) {
    const OWNER = this;
    this.#room = room;
    this.#namespace = namespace;
    this.#timeoutMs = timeoutMs;
    this.#onStatus = onStatus;
    this.#cryptoImpl = cryptoImpl;
    this.#signal = signal;
    this.#publishIntervalMs = publishIntervalMs;
    this.#maxVerificationsPerSecond = maxVerificationsPerSecond;
    this.#verificationBurst = verificationBurst;
    this.#identity = identity;
    if (this.#signal?.aborted) {
      throw new Error("Nostr signaler aborted");
    }
    if (typeof this.#room !== "string" || !/^\d{4}$/.test(this.#room)) {
      throw new TypeError("room must contain exactly four ASCII digits");
    }
    if (typeof this.#namespace !== "string" || this.#namespace.trim().length === 0 || NOSTR_ENCODER.encode(this.#namespace).length > 128) {
      throw new TypeError("namespace must be a nonempty string of at most 128 UTF-8 bytes");
    }
    if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0 || this.#timeoutMs > 12e4) {
      throw new RangeError("timeoutMs must be greater than zero and at most 120000");
    }
    INTEGER(this.#publishIntervalMs, "publishIntervalMs", 0, 1e4);
    INTEGER(this.#maxVerificationsPerSecond, "maxVerificationsPerSecond", 1, 1024);
    INTEGER(this.#verificationBurst, "verificationBurst", 1, 32);
    if (typeof webSocketImpl !== "function") {
      throw new Error("Nostr signaling requires WebSocket support");
    }
    if (typeof this.#onStatus !== "function") {
      throw new TypeError("onStatus must be a function");
    }
    NOSTR_REQUIRE_CRYPTO(this.#cryptoImpl, true);
    if (!Array.isArray(relays) || relays.length === 0 || relays.length > 16) {
      throw new TypeError("relays must contain between 1 and 16 WebSocket URLs");
    }
    this.#nostrUrls = [
      ...new Set(
        relays.map((nostrRelay) => {
          if (typeof nostrRelay !== "string") {
            throw new TypeError("Relay URLs must be strings");
          }
          const NOSTR_URL = new URL(nostrRelay);
          if (!["ws:", "wss:"].includes(NOSTR_URL.protocol) || NOSTR_URL.username || NOSTR_URL.password || NOSTR_URL.hash) {
            throw new TypeError("Relays must be ws:// or wss:// URLs without credentials or fragments");
          }
          return NOSTR_URL.href;
        })
      )
    ];
    if (this.#identity && (!NOSTR_HEX32.test(this.#identity.id) || typeof this.#identity.sign !== "function" || typeof this.#identity.close !== "function")) {
      throw new TypeError("Nostr identity capability");
    }
    this.#nostrSecret = new Uint8Array(32);
    let nostrSecretReady = !!this.#identity;
    for (let nostrAttempt = 0; !nostrSecretReady && nostrAttempt < 16; nostrAttempt++) {
      this.#nostrSecret.set(this.#nostrRandom(32));
      const NOSTR_VALUE = NOSTR_BYTES_TO_NUMBER(this.#nostrSecret);
      if (NOSTR_VALUE > 0n && NOSTR_VALUE < NOSTR_ORDER) {
        nostrSecretReady = true;
        break;
      }
    }
    if (!nostrSecretReady) {
      this.#nostrSecret.fill(0);
      throw new Error("Secure random secret generation failed");
    }
    this.#nostrId = this.#identity?.id ?? NOSTR_TO_HEX(NOSTR_PUBLIC_KEY(this.#nostrSecret));
    this.#nostrRoomTag = `${this.#namespace}:${this.#room}`;
    this.#nostrSubscription = `rn-${NOSTR_TO_HEX(this.#nostrRandom(16))}`;
    this.#nostrListeners = /* @__PURE__ */ new Set();
    this.#nostrBacklog = [];
    this.#nostrSeen = /* @__PURE__ */ new Map();
    this.#nostrVerifying = /* @__PURE__ */ new Set();
    this.#nostrPending = /* @__PURE__ */ new Map();
    this.#nostrStates = [];
    this.#verificationTokens = this.#verificationBurst;
    this.#verificationAt = NOW_MS();
    this.#verificationMetrics = {
      attempted: 0,
      verified: 0,
      throttled: 0,
      totalVerificationMs: 0,
      maxVerificationMs: 0
    };
    this.#nostrClosed = false;
    this.#nostrSending = 0;
    this.#nostrSendTail = Promise.resolve();
    this.#nostrLastPublication = -Infinity;
    this.#nostrWaiters = /* @__PURE__ */ new Map();
    this.#nostrHasSubscriber = false;
    this.#nostrInitializationSettled = false;
    const NOSTR_READY = new Promise((nostrResolve, nostrReject) => {
      this.#nostrReadyResolve = nostrResolve;
      this.#nostrReadyReject = nostrReject;
    });
    this.#signal?.addEventListener("abort", this.#nostrClose, {
      once: true
    });
    for (const NOSTR_URL of this.#nostrUrls) {
      if (this.#nostrClosed) {
        break;
      }
      const NOSTR_STATE = {
        url: NOSTR_URL,
        socket: null,
        ready: false,
        requested: false,
        failed: false,
        remove: [],
        timer: null
      };
      this.#nostrStates.push(NOSTR_STATE);
      this.#nostrStatus("connecting", NOSTR_URL);
      if (this.#nostrClosed) {
        break;
      }
      try {
        const NOSTR_SOCKET = NOSTR_STATE.socket = new webSocketImpl(NOSTR_URL);
        if (this.#nostrClosed) {
          try {
            NOSTR_SOCKET.close();
          } catch {
          }
          break;
        }
        NOSTR_STATE.timer = setTimeout(
          () => this.#nostrFailRelay(NOSTR_STATE, "Nostr connection/subscription timed out"),
          this.#timeoutMs
        );
        const NOSTR_OPEN = () => {
          if (this.#nostrClosed || NOSTR_STATE.failed || NOSTR_STATE.requested) {
            return;
          }
          NOSTR_STATE.requested = true;
          try {
            NOSTR_SOCKET.send(
              JSON.stringify([
                "REQ",
                this.#nostrSubscription,
                {
                  kinds: [20078],
                  "#d": [this.#nostrRoomTag],
                  since: Math.floor(Date.now() / 1e3) - NOSTR_FRESH_SECONDS,
                  limit: 0
                }
              ])
            );
          } catch (nostrError) {
            this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || "Nostr subscription failed");
          }
        };
        NOSTR_STATE.remove.push(
          Nostr.nostrListen(NOSTR_SOCKET, "open", NOSTR_OPEN),
          Nostr.nostrListen(
            NOSTR_SOCKET,
            "message",
            (nostrEvent) => this.#nostrHandleMessage(NOSTR_STATE, nostrEvent.data)
          ),
          Nostr.nostrListen(
            NOSTR_SOCKET,
            "error",
            () => this.#nostrFailRelay(NOSTR_STATE, "Nostr WebSocket error")
          ),
          Nostr.nostrListen(
            NOSTR_SOCKET,
            "close",
            () => this.#nostrFailRelay(NOSTR_STATE, "Nostr relay disconnected")
          )
        );
        if (NOSTR_SOCKET.readyState === 1) {
          NOSTR_OPEN();
        }
      } catch (nostrError) {
        this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || "Nostr connection failed");
      }
    }
    try {
      await NOSTR_READY;
    } catch (nostrError) {
      this.#nostrClose();
      throw nostrError;
    }
    return {
      id: this.#nostrId,
      room: this.#room,
      get metrics() {
        return {
          ...OWNER.#verificationMetrics
        };
      },
      send: this.#send,
      subscribe: this.#subscribe,
      close: this.#nostrClose
    };
  }
  #nostrRandom(nostrLength) {
    return this.#cryptoImpl.getRandomValues(new Uint8Array(nostrLength));
  }
  #nostrStatus(nostrStatusName, nostrRelay, nostrMessage) {
    if (this.#nostrClosed && nostrStatusName !== "closed") {
      return;
    }
    try {
      (0, this.#onStatus)({
        type: "signaler",
        transport: "nostr",
        status: nostrStatusName,
        ...nostrRelay ? {
          relay: nostrRelay
        } : {},
        ...nostrMessage ? {
          message: String(nostrMessage)
        } : {}
      });
    } catch {
    }
  }
  #nostrFinishPublication(nostrEventId, nostrError) {
    const NOSTR_PUBLICATION = this.#nostrPending.get(nostrEventId);
    if (!NOSTR_PUBLICATION) {
      return;
    }
    clearTimeout(NOSTR_PUBLICATION.timer);
    this.#nostrPending.delete(nostrEventId);
    if (nostrError) {
      NOSTR_PUBLICATION.reject(nostrError);
    } else {
      NOSTR_PUBLICATION.resolve();
    }
  }
  #nostrPublicationFailure(nostrState, nostrEventId, nostrReason) {
    const NOSTR_PUBLICATION = this.#nostrPending.get(nostrEventId);
    if (!NOSTR_PUBLICATION || !NOSTR_PUBLICATION.remaining.delete(nostrState)) {
      return;
    }
    NOSTR_PUBLICATION.failures.push(`${nostrState.url}: ${nostrReason}`);
    if (NOSTR_PUBLICATION.remaining.size === 0 && !this.#nostrStates.some((nostrRelay) => !nostrRelay.failed && !nostrRelay.ready)) {
      this.#nostrFinishPublication(
        nostrEventId,
        new Error(`No Nostr relay accepted the event: ${NOSTR_PUBLICATION.failures.join("; ")}`)
      );
    }
  }
  #nostrFailRelay(nostrState, nostrReason) {
    if (nostrState.failed || this.#nostrClosed) {
      return;
    }
    nostrState.failed = true;
    nostrState.ready = false;
    clearTimeout(nostrState.timer);
    for (const NOSTR_REMOVE of nostrState.remove) {
      NOSTR_REMOVE();
    }
    try {
      nostrState.socket?.close();
    } catch {
    }
    for (const NOSTR_EVENT_ID of this.#nostrPending.keys()) {
      this.#nostrPublicationFailure(nostrState, NOSTR_EVENT_ID, nostrReason);
    }
    this.#nostrStatus("error", nostrState.url, nostrReason);
    if (!this.#nostrInitializationSettled && this.#nostrStates.length === this.#nostrUrls.length && this.#nostrStates.every((nostrRelay) => nostrRelay.failed)) {
      this.#nostrInitializationSettled = true;
      this.#nostrReadyReject(new Error(`No Nostr relay became ready: ${nostrReason}`));
    }
  }
  #nostrDeliver(nostrEnvelope) {
    if (this.#nostrClosed) {
      return;
    }
    if (!this.#nostrHasSubscriber) {
      if (this.#nostrBacklog.length === 32) {
        this.#nostrBacklog.shift();
      }
      this.#nostrBacklog.push(nostrEnvelope);
      return;
    }
    for (const NOSTR_HANDLER of [...this.#nostrListeners]) {
      if (this.#nostrClosed) {
        break;
      }
      try {
        const NOSTR_RESULT = NOSTR_HANDLER(nostrEnvelope);
        if (NOSTR_RESULT && typeof NOSTR_RESULT.then === "function") {
          Promise.resolve(NOSTR_RESULT).catch(
            (nostrError) => this.#nostrStatus("error", null, nostrError?.message || "Signaling subscriber failed")
          );
        }
      } catch (nostrError) {
        this.#nostrStatus("error", null, nostrError?.message || "Signaling subscriber failed");
      }
    }
  }
  async #nostrReceive(nostrEvent) {
    if (this.#nostrClosed || !nostrEvent || typeof nostrEvent !== "object" || Array.isArray(nostrEvent) || typeof nostrEvent.id !== "string" || typeof nostrEvent.pubkey !== "string" || typeof nostrEvent.sig !== "string" || !NOSTR_HEX32.test(nostrEvent.id) || !NOSTR_HEX32.test(nostrEvent.pubkey) || !NOSTR_HEX64.test(nostrEvent.sig) || nostrEvent.pubkey === this.#nostrId || nostrEvent.kind !== 20078 || !Number.isSafeInteger(nostrEvent.created_at) || typeof nostrEvent.content !== "string" || nostrEvent.content.length > NOSTR_CONTENT_LIMIT || !Array.isArray(nostrEvent.tags) || nostrEvent.tags.length > 16 || this.#nostrVerifying.size >= 32) {
      return;
    }
    const NOSTR_NOW = Date.now();
    const NOSTR_NOW_SECONDS = Math.floor(NOSTR_NOW / 1e3);
    if (nostrEvent.created_at < NOSTR_NOW_SECONDS - NOSTR_FRESH_SECONDS || nostrEvent.created_at > NOSTR_NOW_SECONDS + NOSTR_FUTURE_SECONDS || NOSTR_ENCODER.encode(nostrEvent.content).length > NOSTR_CONTENT_LIMIT) {
      return;
    }
    for (const [NOSTR_SEEN_ID, NOSTR_EXPIRY] of this.#nostrSeen) {
      if (NOSTR_EXPIRY > NOSTR_NOW) {
        break;
      }
      this.#nostrSeen.delete(NOSTR_SEEN_ID);
    }
    if (this.#nostrSeen.has(nostrEvent.id) || this.#nostrVerifying.has(nostrEvent.id)) {
      return;
    }
    if (!nostrEvent.tags.every(
      (nostrTag) => Array.isArray(nostrTag) && nostrTag.length > 0 && nostrTag.length <= 4 && nostrTag.every(
        (nostrValue) => typeof nostrValue === "string" && NOSTR_ENCODER.encode(nostrValue).length <= 256
      )
    )) {
      return;
    }
    const NOSTR_ROOM_TAGS = nostrEvent.tags.filter((nostrTag) => nostrTag[0] === "d");
    const NOSTR_RECIPIENT_TAGS = nostrEvent.tags.filter((nostrTag) => nostrTag[0] === "p");
    if (NOSTR_ROOM_TAGS.length !== 1 || NOSTR_ROOM_TAGS[0][1] !== this.#nostrRoomTag) {
      return;
    }
    let nostrContent;
    try {
      nostrContent = JSON.parse(nostrEvent.content);
    } catch {
      return;
    }
    if (!nostrContent || nostrContent.v !== 1 || nostrContent.namespace !== this.#namespace || nostrContent.room !== this.#room || nostrContent.from !== nostrEvent.pubkey || typeof nostrContent.nonce !== "string" || !/^[0-9a-f]{32}$/.test(nostrContent.nonce) || nostrContent.to !== "*" && nostrContent.to !== this.#nostrId || !Nostr.nostrIsSignalMessage(nostrContent.message)) {
      return;
    }
    if (nostrContent.to === "*" ? NOSTR_RECIPIENT_TAGS.length !== 0 : NOSTR_RECIPIENT_TAGS.length !== 1 || NOSTR_RECIPIENT_TAGS[0][1] !== nostrContent.to) {
      return;
    }
    const MEASURED_NOW = NOW_MS();
    this.#verificationTokens = Math.min(
      this.#verificationBurst,
      this.#verificationTokens + Math.max(0, MEASURED_NOW - this.#verificationAt) * this.#maxVerificationsPerSecond / 1e3
    );
    this.#verificationAt = MEASURED_NOW;
    if (this.#verificationTokens < 1) {
      this.#verificationMetrics.throttled++;
      return;
    }
    this.#verificationTokens--;
    this.#verificationMetrics.attempted++;
    this.#nostrVerifying.add(nostrEvent.id);
    try {
      const NOSTR_HASH_BYTES = await NOSTR_HASH(
        NOSTR_ENCODER.encode(
          JSON.stringify([
            0,
            nostrEvent.pubkey,
            nostrEvent.created_at,
            nostrEvent.kind,
            nostrEvent.tags,
            nostrEvent.content
          ])
        ),
        this.#cryptoImpl
      );
      if (NOSTR_TO_HEX(NOSTR_HASH_BYTES) !== nostrEvent.id || !await NOSTR_VERIFY(
        NOSTR_FROM_HEX(nostrEvent.sig),
        NOSTR_HASH_BYTES,
        NOSTR_FROM_HEX(nostrEvent.pubkey),
        this.#cryptoImpl
      ) || this.#nostrClosed) {
        return;
      }
      if (this.#nostrSeen.size >= 2048) {
        this.#nostrSeen.delete(this.#nostrSeen.keys().next().value);
      }
      this.#nostrSeen.set(nostrEvent.id, NOSTR_NOW + 3e5);
      this.#verificationMetrics.verified++;
      this.#nostrDeliver({
        from: nostrContent.from,
        to: nostrContent.to,
        message: nostrContent.message
      });
    } catch (nostrError) {
      this.#nostrStatus("error", null, nostrError?.message || "Nostr verification failed");
    } finally {
      this.#nostrVerifying.delete(nostrEvent.id);
      const ELAPSED = NOW_MS() - MEASURED_NOW;
      this.#verificationMetrics.totalVerificationMs += ELAPSED;
      this.#verificationMetrics.maxVerificationMs = Math.max(
        this.#verificationMetrics.maxVerificationMs,
        ELAPSED
      );
    }
  }
  #nostrHandleMessage(nostrState, nostrData) {
    if (this.#nostrClosed || nostrState.failed || typeof nostrData !== "string" || nostrData.length > 1024 * 1024) {
      return;
    }
    let nostrFrame;
    try {
      nostrFrame = JSON.parse(nostrData);
    } catch {
      return;
    }
    if (!Array.isArray(nostrFrame)) {
      return;
    }
    if (nostrFrame[0] === "EOSE" && nostrFrame.length === 2 && nostrFrame[1] === this.#nostrSubscription && nostrState.requested) {
      if (nostrState.ready) {
        return;
      }
      nostrState.ready = true;
      clearTimeout(nostrState.timer);
      this.#nostrStatus("connected", nostrState.url);
      if (!this.#nostrInitializationSettled) {
        this.#nostrInitializationSettled = true;
        this.#nostrReadyResolve();
      }
      for (const NOSTR_PUBLICATION of this.#nostrPending.values()) {
        if (!NOSTR_PUBLICATION.attempted.has(nostrState)) {
          NOSTR_PUBLICATION.attempted.add(nostrState);
          NOSTR_PUBLICATION.remaining.add(nostrState);
          try {
            nostrState.socket.send(NOSTR_PUBLICATION.frame);
          } catch (nostrError) {
            this.#nostrFailRelay(nostrState, nostrError?.message || "Fallback publication failed");
          }
        }
      }
    } else if (nostrFrame[0] === "EVENT" && nostrFrame.length === 3 && nostrFrame[1] === this.#nostrSubscription && nostrState.requested) {
      void this.#nostrReceive(nostrFrame[2]);
    } else if (nostrFrame[0] === "OK" && nostrFrame.length === 4 && typeof nostrFrame[1] === "string" && typeof nostrFrame[2] === "boolean" && typeof nostrFrame[3] === "string") {
      const NOSTR_PUBLICATION = this.#nostrPending.get(nostrFrame[1]);
      if (!NOSTR_PUBLICATION?.remaining.has(nostrState)) {
        return;
      }
      if (nostrFrame[2]) {
        this.#nostrFinishPublication(nostrFrame[1]);
        this.#nostrStatus("published", nostrState.url);
      } else {
        this.#nostrFailRelay(nostrState, nostrFrame[3].slice(0, 256) || "Relay rejected the event");
      }
    } else if (nostrFrame[0] === "CLOSED" && nostrFrame.length === 3 && nostrFrame[1] === this.#nostrSubscription && typeof nostrFrame[2] === "string") {
      this.#nostrFailRelay(nostrState, `Relay ended the signaling subscription: ${nostrFrame[2].slice(0, 256)}`);
    } else if (nostrFrame[0] === "NOTICE" && typeof nostrFrame[1] === "string") {
      this.#nostrStatus("notice", nostrState.url, nostrFrame[1].slice(0, 256));
    }
  }
  #nostrClose = () => {
    if (this.#nostrClosed) {
      return;
    }
    this.#nostrClosed = true;
    this.#signal?.removeEventListener("abort", this.#nostrClose);
    for (const [NOSTR_TIMER, NOSTR_REJECT] of this.#nostrWaiters) {
      clearTimeout(NOSTR_TIMER);
      NOSTR_REJECT(new Error("Nostr signaler closed"));
    }
    this.#nostrWaiters.clear();
    for (const NOSTR_STATE of this.#nostrStates) {
      clearTimeout(NOSTR_STATE.timer);
      if (NOSTR_STATE.socket?.readyState === 1 && NOSTR_STATE.requested) {
        try {
          NOSTR_STATE.socket.send(JSON.stringify(["CLOSE", this.#nostrSubscription]));
        } catch {
        }
      }
      for (const NOSTR_REMOVE of NOSTR_STATE.remove) {
        NOSTR_REMOVE();
      }
      try {
        NOSTR_STATE.socket?.close();
      } catch {
      }
      NOSTR_STATE.ready = false;
    }
    for (const NOSTR_EVENT_ID of this.#nostrPending.keys()) {
      this.#nostrFinishPublication(NOSTR_EVENT_ID, new Error("Nostr signaler closed"));
    }
    if (!this.#nostrInitializationSettled) {
      this.#nostrInitializationSettled = true;
      this.#nostrReadyReject(new Error("Nostr signaler closed"));
    }
    this.#nostrSecret.fill(0);
    this.#identity?.close();
    this.#nostrListeners.clear();
    this.#nostrBacklog.length = 0;
    this.#nostrSeen.clear();
    this.#nostrVerifying.clear();
    this.#nostrStatus("closed");
  };
  #send = async (nostrTo, nostrMessage) => {
    if (this.#nostrClosed) {
      throw new Error("Nostr signaler closed");
    }
    if (nostrTo !== "*" && (typeof nostrTo !== "string" || !NOSTR_HEX32.test(nostrTo))) {
      throw new TypeError("Nostr recipient must be a lowercase public key or *");
    }
    if (!Nostr.nostrIsSignalMessage(nostrMessage)) {
      throw new TypeError("Nostr carries discovery, presence, offer, answer, ice, bye and group signaling only");
    }
    if (this.#nostrSending >= 64) {
      throw new Error("Too many pending Nostr publications");
    }
    if (!this.#nostrStates.some(
      (nostrState) => nostrState.ready && !nostrState.failed && nostrState.socket.readyState === 1
    )) {
      throw new Error("No live Nostr relays");
    }
    this.#nostrSending++;
    const NOSTR_PREVIOUS = this.#nostrSendTail;
    let nostrUnlock;
    this.#nostrSendTail = new Promise((nostrResolve) => {
      nostrUnlock = nostrResolve;
    });
    try {
      let nostrContent;
      try {
        nostrContent = JSON.stringify({
          v: 1,
          namespace: this.#namespace,
          room: this.#room,
          from: this.#nostrId,
          to: nostrTo,
          nonce: NOSTR_TO_HEX(this.#nostrRandom(16)),
          message: nostrMessage
        });
      } catch {
        throw new TypeError("Nostr signaling message must be JSON serializable");
      }
      if (NOSTR_ENCODER.encode(nostrContent).length > NOSTR_CONTENT_LIMIT) {
        throw new RangeError("Nostr signaling content exceeds 128 KiB");
      }
      if (!Nostr.nostrIsSignalMessage(JSON.parse(nostrContent).message)) {
        throw new TypeError("Nostr signaling message serialization changed its type");
      }
      await NOSTR_PREVIOUS;
      if (this.#nostrClosed) {
        throw new Error("Nostr signaler closed");
      }
      const NOSTR_WAIT = this.#publishIntervalMs - (Date.now() - this.#nostrLastPublication);
      if (NOSTR_WAIT > 0) {
        await new Promise((nostrResolve, nostrReject) => {
          const NOSTR_TIMER = setTimeout(() => {
            this.#nostrWaiters.delete(NOSTR_TIMER);
            nostrResolve();
          }, NOSTR_WAIT);
          this.#nostrWaiters.set(NOSTR_TIMER, nostrReject);
        });
      }
      if (this.#nostrClosed) {
        throw new Error("Nostr signaler closed");
      }
      const NOSTR_EVENT = {
        pubkey: this.#nostrId,
        created_at: Math.floor(Date.now() / 1e3),
        kind: 20078,
        tags: [["d", this.#nostrRoomTag], ...nostrTo === "*" ? [] : [["p", nostrTo]]],
        content: nostrContent
      };
      const NOSTR_HASH_BYTES = await NOSTR_HASH(
        NOSTR_ENCODER.encode(
          JSON.stringify([
            0,
            this.#nostrId,
            NOSTR_EVENT.created_at,
            NOSTR_EVENT.kind,
            NOSTR_EVENT.tags,
            nostrContent
          ])
        ),
        this.#cryptoImpl
      );
      if (this.#nostrClosed) {
        throw new Error("Nostr signaler closed");
      }
      const NOSTR_AUXILIARY = this.#nostrRandom(32);
      try {
        NOSTR_EVENT.sig = NOSTR_TO_HEX(
          await (this.#identity ? this.#identity.sign(NOSTR_HASH_BYTES, NOSTR_AUXILIARY, this.#cryptoImpl) : NOSTR_SIGN(NOSTR_HASH_BYTES, this.#nostrSecret, NOSTR_AUXILIARY, this.#cryptoImpl))
        );
      } finally {
        NOSTR_AUXILIARY.fill(0);
      }
      NOSTR_EVENT.id = NOSTR_TO_HEX(NOSTR_HASH_BYTES);
      if (this.#nostrClosed) {
        throw new Error("Nostr signaler closed");
      }
      const NOSTR_AVAILABLE = this.#nostrStates.filter(
        (nostrState) => nostrState.ready && !nostrState.failed && nostrState.socket.readyState === 1
      );
      if (NOSTR_AVAILABLE.length === 0) {
        throw new Error("No live Nostr relays");
      }
      const NOSTR_FRAME = JSON.stringify(["EVENT", NOSTR_EVENT]);
      this.#nostrLastPublication = Date.now();
      await new Promise((nostrResolve, nostrReject) => {
        const NOSTR_PUBLICATION = {
          resolve: nostrResolve,
          reject: nostrReject,
          remaining: new Set(NOSTR_AVAILABLE),
          attempted: new Set(NOSTR_AVAILABLE),
          frame: NOSTR_FRAME,
          failures: [],
          timer: null
        };
        this.#nostrPending.set(NOSTR_EVENT.id, NOSTR_PUBLICATION);
        NOSTR_PUBLICATION.timer = setTimeout(
          () => this.#nostrFinishPublication(
            NOSTR_EVENT.id,
            new Error("Nostr publication timed out without a positive relay OK")
          ),
          this.#timeoutMs
        );
        for (const NOSTR_STATE of NOSTR_AVAILABLE) {
          if (this.#nostrClosed) {
            break;
          }
          try {
            NOSTR_STATE.socket.send(NOSTR_FRAME);
          } catch (nostrError) {
            this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || "Nostr publication failed");
          }
        }
      });
    } finally {
      await NOSTR_PREVIOUS;
      this.#nostrSending--;
      nostrUnlock();
    }
  };
  #subscribe = (nostrHandler) => {
    if (this.#nostrClosed) {
      throw new Error("Nostr signaler closed");
    }
    if (typeof nostrHandler !== "function") {
      throw new TypeError("Signaling subscriber must be a function");
    }
    this.#nostrListeners.add(nostrHandler);
    if (!this.#nostrHasSubscriber) {
      this.#nostrHasSubscriber = true;
      const NOSTR_QUEUED = this.#nostrBacklog.splice(0);
      for (const NOSTR_ENVELOPE of NOSTR_QUEUED) {
        this.#nostrDeliver(NOSTR_ENVELOPE);
      }
    }
    return () => this.#nostrListeners.delete(nostrHandler);
  };
};

// modules/transport/webrtc.js
var WebRTCTransport = class {
  constructor({ inputChannel, controlChannel, highWaterMark = 262144, lowWaterMark = 65536 } = {}) {
    if (!controlChannel || typeof controlChannel.send !== "function") {
      throw new TypeError("controlChannel");
    }
    INTEGER(highWaterMark, "highWaterMark", CHUNK_SIZE, 16 * 1024 * 1024);
    INTEGER(lowWaterMark, "lowWaterMark", 0, highWaterMark);
    this.inputChannel = inputChannel ?? controlChannel;
    this.controlChannel = controlChannel;
    this.highWaterMark = highWaterMark;
    this.listeners = /* @__PURE__ */ new Set();
    this.statusListeners = /* @__PURE__ */ new Set();
    this.closed = false;
    this.connectionState = "connected";
    this._lastStatus = null;
    this.channels = [.../* @__PURE__ */ new Set([this.inputChannel, this.controlChannel])];
    this._onMessage = async (event) => {
      if (this.closed) {
        return;
      }
      let data = event.data;
      if (typeof Blob !== "undefined" && data instanceof Blob) {
        if (data.size > CHUNK_SIZE) {
          return;
        }
        data = await data.arrayBuffer();
      }
      if (this.closed) {
        return;
      }
      try {
        const B = BYTES(data);
        if (B.length > CHUNK_SIZE) {
          return;
        }
        for (const LISTENER of this.listeners) {
          LISTENER(B.slice());
        }
      } catch {
      }
    };
    for (const CHANNEL of this.channels) {
      CHANNEL.binaryType = "arraybuffer";
      CHANNEL.bufferedAmountLowThreshold = lowWaterMark;
      CHANNEL.addEventListener("message", this._onMessage);
      CHANNEL.addEventListener("open", this._onStatus = this._onStatus ?? (() => this._notifyStatus()));
      CHANNEL.addEventListener("close", this._onStatus);
      CHANNEL.addEventListener(
        "error",
        this._onChannelError = this._onChannelError ?? (() => {
          this.connectionState = "failed";
          this._notifyStatus();
        })
      );
    }
  }
  get state() {
    if (this.closed || this.connectionState === "closed" || this.channels.some((c) => c.readyState === "closed" || c.readyState === "closing")) {
      return "closed";
    }
    if (this.connectionState === "failed") {
      return "failed";
    }
    if (this.connectionState === "disconnected") {
      return "interrupted";
    }
    return this.channels.every((c) => c.readyState === "open") ? "open" : "connecting";
  }
  _notifyStatus() {
    const STATE = this.state;
    if (STATE === this._lastStatus) {
      return;
    }
    this._lastStatus = STATE;
    for (const LISTENER of this.statusListeners) {
      try {
        LISTENER(STATE);
      } catch {
      }
    }
  }
  setConnectionState(state) {
    this.connectionState = state;
    this._notifyStatus();
  }
  subscribeStatus(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("status subscriber");
    }
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }
  get bufferedAmount() {
    return this.channels.reduce((n, c) => n + c.bufferedAmount, 0);
  }
  send(data) {
    const B = BYTES(data);
    if (B.length > CHUNK_SIZE) {
      throw new RangeError("DataChannel chunk size");
    }
    const TYPE_LOCAL = B.length >= HEADER ? B[5] : 0;
    const CHANNEL = TYPE_LOCAL === TYPE.INPUT || TYPE_LOCAL === TYPE.CLOCK ? this.inputChannel : this.controlChannel;
    if (this.closed || CHANNEL.readyState !== "open" || this.bufferedAmount + B.length > this.highWaterMark) {
      return false;
    }
    try {
      CHANNEL.send(B);
      return true;
    } catch (error) {
      if (error.name === "OperationError" || error.name === "InvalidStateError") {
        return false;
      }
      throw error;
    }
  }
  subscribe(handler) {
    if (this.closed || typeof handler !== "function") {
      throw new TypeError("transport subscriber");
    }
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }
  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this._notifyStatus();
    for (const CHANNEL of this.channels) {
      CHANNEL.removeEventListener("message", this._onMessage);
      CHANNEL.removeEventListener("open", this._onStatus);
      CHANNEL.removeEventListener("close", this._onStatus);
      CHANNEL.removeEventListener("error", this._onChannelError);
      CHANNEL.close();
    }
    this.listeners.clear();
    this.statusListeners.clear();
  }
};
var DEFAULT_ICE = Object.freeze([
  {
    urls: "stun:stun.l.google.com:19302"
  }
]);
function createWebRTCPeer(...args) {
  return new WebRTCPeer().open(...args);
}
var WebRTCPeer = class {
  #signaler;
  #remoteId;
  #onStatus;
  #signal;
  #pc;
  #inputChannel;
  #controlChannel;
  #transport;
  #unsubscribe;
  #timer;
  #disposed;
  #settled;
  #earlyIce;
  #iceBatch;
  #iceTimer;
  #resolve;
  #reject;
  #result;
  open({
    initiator = false,
    signaler,
    remoteId,
    rtcConfig = {
      iceServers: DEFAULT_ICE
    },
    timeoutMs = 2e4,
    RTCPeerConnectionImpl: rTCPeerConnectionImpl = globalThis.RTCPeerConnection,
    onStatus = () => {
    },
    signal
  } = {}) {
    this.#signaler = signaler;
    this.#remoteId = remoteId;
    this.#onStatus = onStatus;
    this.#signal = signal;
    if (this.#signal?.aborted) {
      return Promise.reject(new Error("connection aborted"));
    }
    if (typeof rTCPeerConnectionImpl !== "function" || typeof this.#signaler?.send !== "function" || typeof this.#signaler.subscribe !== "function" || !this.#remoteId) {
      return Promise.reject(new TypeError("WebRTC and Signaler capabilities required"));
    }
    try {
      INTEGER(timeoutMs, "timeoutMs", 1, 12e4);
      this.#pc = new rTCPeerConnectionImpl(rtcConfig);
    } catch (error) {
      return Promise.reject(error);
    }
    this.#disposed = false;
    this.#settled = false;
    let chain = Promise.resolve();
    this.#earlyIce = [];
    this.#iceBatch = [];
    this.#result = new Promise((yes, no) => {
      this.#resolve = yes;
      this.#reject = no;
    });
    this.#signal?.addEventListener("abort", this.#close, {
      once: true
    });
    this.#pc.addEventListener("datachannel", (event) => this.#channel(event.channel));
    this.#pc.addEventListener("icecandidate", (event) => {
      if (this.#disposed) {
        return;
      }
      if (event.candidate) {
        if (this.#iceBatch.length >= 128) {
          this.#fail(new RangeError("ICE candidate batch capacity"));
          return;
        }
        this.#iceBatch.push(event.candidate.toJSON());
        clearTimeout(this.#iceTimer);
        this.#iceTimer = setTimeout(this.#flushCandidates, 100);
      } else {
        this.#flushCandidates();
      }
    });
    this.#pc.addEventListener("connectionstatechange", () => {
      this.#transport?.setConnectionState(this.#pc.connectionState);
      this.#status({
        type: "connection-state",
        state: this.#pc.connectionState
      });
      if (this.#pc.connectionState === "failed") {
        this.#fail(new Error("P2P connection failed; no automatic TURN fallback"));
      }
    });
    this.#unsubscribe = this.#signaler.subscribe((event) => {
      if (this.#disposed || event.from !== this.#remoteId || event.to !== this.#signaler.id && event.to !== "*") {
        return;
      }
      const MESSAGE = event.message;
      chain = chain.then(async () => {
        if (this.#disposed) {
          return;
        }
        if (MESSAGE?.type === "offer" && !initiator && !this.#pc.remoteDescription) {
          await this.#pc.setRemoteDescription(MESSAGE.description);
          await this.#flushIce();
          await this.#pc.setLocalDescription(await this.#pc.createAnswer());
          await this.#send({
            type: "answer",
            description: this.#pc.localDescription.toJSON()
          });
        } else if (MESSAGE?.type === "answer" && initiator && !this.#pc.remoteDescription) {
          await this.#pc.setRemoteDescription(MESSAGE.description);
          await this.#flushIce();
        } else if (MESSAGE?.type === "ice") {
          const CANDIDATES = MESSAGE.candidates ?? (MESSAGE.candidate ? [MESSAGE.candidate] : []);
          if (!Array.isArray(CANDIDATES) || CANDIDATES.length > 128) {
            throw new RangeError("ICE candidate batch");
          }
          for (const CANDIDATE of CANDIDATES) {
            if (this.#pc.remoteDescription) {
              await this.#pc.addIceCandidate(CANDIDATE);
            } else if (this.#earlyIce.length < 128) {
              this.#earlyIce.push(CANDIDATE);
            } else {
              throw new RangeError("ICE queue capacity");
            }
          }
        } else if (MESSAGE?.type === "bye") {
          this.#close();
        }
      }).catch(this.#fail);
    });
    this.#timer = setTimeout(
      () => this.#fail(new Error("P2P connection timeout")),
      INTEGER(timeoutMs, "timeoutMs", 1, 12e4)
    );
    if (initiator) {
      this.#channel(
        this.#pc.createDataChannel("inputs", {
          ordered: false,
          maxRetransmits: 0
        })
      );
      this.#channel(
        this.#pc.createDataChannel("control", {
          ordered: true
        })
      );
      chain = chain.then(async () => {
        await this.#pc.setLocalDescription(await this.#pc.createOffer());
        await this.#send({
          type: "offer",
          description: this.#pc.localDescription.toJSON()
        });
      }).catch(this.#fail);
    }
    return this.#result;
  }
  #status(value) {
    try {
      (0, this.#onStatus)(value);
    } catch {
    }
  }
  #close = () => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#iceTimer);
    this.#unsubscribe?.();
    this.#signal?.removeEventListener("abort", this.#close);
    this.#transport?.close();
    this.#pc.close();
    if (!this.#settled) {
      this.#settled = true;
      this.#reject(new Error("WebRTC connection closed"));
    }
  };
  #fail = (error) => {
    this.#status({
      type: "connection-error",
      error
    });
    if (!this.#settled) {
      this.#settled = true;
      this.#reject(error);
    }
    this.#close();
  };
  #send(message) {
    return Promise.resolve(this.#signaler.send(this.#remoteId, message));
  }
  #maybeReady = () => {
    if (this.#disposed || this.#settled || this.#inputChannel?.readyState !== "open" || this.#controlChannel?.readyState !== "open") {
      return;
    }
    clearTimeout(this.#timer);
    this.#settled = true;
    this.#transport = new WebRTCTransport({
      inputChannel: this.#inputChannel,
      controlChannel: this.#controlChannel
    });
    this.#status({
      type: "connected"
    });
    this.#resolve({
      transport: this.#transport,
      peerConnection: this.#pc,
      close: this.#close
    });
  };
  #channel(value) {
    if (value.label === "inputs" && !this.#inputChannel) {
      this.#inputChannel = value;
    } else if (value.label === "control" && !this.#controlChannel) {
      this.#controlChannel = value;
    } else {
      value.close();
      return;
    }
    value.addEventListener("open", this.#maybeReady);
    this.#maybeReady();
  }
  #flushCandidates = () => {
    clearTimeout(this.#iceTimer);
    if (this.#disposed || !this.#iceBatch.length) {
      return;
    }
    this.#send({
      type: "ice",
      candidates: this.#iceBatch.splice(0)
    }).catch(this.#fail);
  };
  async #flushIce() {
    while (this.#earlyIce.length) {
      await this.#pc.addIceCandidate(this.#earlyIce.shift());
    }
  }
};

// modules/transport/star-transport.js
var STAR_HEADER = 24;
var STAR_PAYLOAD = CHUNK_SIZE - STAR_HEADER;
var STAR_MAGIC = 827544658;
function createStarTransports(...args) {
  return new StarTransports().open(...args);
}
var StarTransports = class {
  #players;
  #hostPlayerId;
  #physicalTransports;
  #onError;
  #maxQueuedBytes;
  #local;
  #isHost;
  #tag;
  #listeners;
  #statusListeners;
  #queues;
  #assemblies;
  #completed;
  #unsubs;
  #stats;
  #closed;
  #pumping;
  #timer;
  #transports;
  open({
    players,
    localPlayerId,
    hostPlayerId,
    sessionId,
    externalHost = false,
    physicalTransports,
    onError = () => {
    },
    maxQueuedBytes = 5 * 1024 * 1024
  } = {}) {
    const OWNER = this;
    this.#players = players;
    this.#hostPlayerId = hostPlayerId;
    this.#physicalTransports = physicalTransports;
    this.#onError = onError;
    this.#maxQueuedBytes = maxQueuedBytes;
    if (!Array.isArray(this.#players) || this.#players.length < 2 || this.#players.length > 8 || new Set(this.#players).size !== this.#players.length || typeof externalHost !== "boolean" || !this.#players.includes(localPlayerId) && !(externalHost && localPlayerId === this.#hostPlayerId) || typeof sessionId !== "string" || !(this.#physicalTransports instanceof Map) || typeof this.#onError !== "function") {
      throw new TypeError("star transport configuration");
    }
    if (externalHost) {
      if (this.#players.includes(this.#hostPlayerId) || typeof this.#hostPlayerId !== "string" || !this.#hostPlayerId) {
        throw new TypeError("external host must not be a player");
      }
    } else if (!this.#players.includes(this.#hostPlayerId)) {
      throw new TypeError("star host must be a player");
    }
    INTEGER(this.#maxQueuedBytes, "star queue budget", CHUNK_SIZE * 2, 64 * 1024 * 1024);
    this.#local = this.#players.indexOf(localPlayerId);
    const HOST = this.#players.indexOf(this.#hostPlayerId);
    this.#isHost = this.#local === HOST;
    const REQUIRED = this.#isHost ? this.#players.filter((id) => id !== localPlayerId) : [this.#hostPlayerId];
    if (REQUIRED.some(
      (id) => !this.#physicalTransports.get(id)?.subscribe || !this.#physicalTransports.get(id)?.send
    )) {
      throw new TypeError("missing star physical transport");
    }
    this.#tag = HASH_BYTES(new TextEncoder().encode(sessionId));
    this.#listeners = /* @__PURE__ */ new Map();
    this.#statusListeners = /* @__PURE__ */ new Map();
    this.#queues = new Map(REQUIRED.map((id) => [id, []]));
    this.#assemblies = /* @__PURE__ */ new Map();
    this.#completed = /* @__PURE__ */ new Map();
    this.#unsubs = [];
    this.#stats = {
      sentFrames: 0,
      forwardedFrames: 0,
      rejectedFrames: 0,
      queuedBytes: 0,
      queuedFrames: 0,
      assemblyBytes: 0
    };
    this.#closed = false;
    let sequence = 0;
    this.#pumping = false;
    this.#timer = setInterval(this.#pump, 16);
    this.#timer.unref?.();
    this.#transports = /* @__PURE__ */ new Map();
    for (const REMOTE of externalHost && this.#isHost ? [] : this.#players.filter((id) => id !== localPlayerId)) {
      this.#listeners.set(REMOTE, /* @__PURE__ */ new Set());
      this.#statusListeners.set(REMOTE, /* @__PURE__ */ new Set());
      const PHYSICAL = this.#isHost ? REMOTE : this.#hostPlayerId;
      this.#transports.set(REMOTE, {
        get state() {
          return OWNER.#closed ? "closed" : OWNER.#physicalTransports.get(PHYSICAL).state ?? "open";
        },
        send(data) {
          if (OWNER.#closed) {
            return false;
          }
          const PAYLOAD = BYTES(data);
          if (!PAYLOAD.length || PAYLOAD.length > CHUNK_SIZE) {
            throw new RangeError("star packet size");
          }
          sequence = sequence + 1 >>> 0 || 1;
          const ID = sequence, FRAMES = [];
          const LANE = PAYLOAD.length > 5 && [TYPE.INPUT, TYPE.CLOCK].includes(PAYLOAD[5]) ? PAYLOAD[5] : 1;
          for (let offset = 0; offset < PAYLOAD.length; offset += STAR_PAYLOAD) {
            const LENGTH = Math.min(STAR_PAYLOAD, PAYLOAD.length - offset), B = new Uint8Array(STAR_HEADER + LENGTH), V = new DataView(B.buffer);
            V.setUint32(0, STAR_MAGIC, true);
            B[4] = 1;
            B[5] = LANE;
            B[6] = OWNER.#local;
            B[7] = OWNER.#players.indexOf(REMOTE);
            V.setUint32(8, OWNER.#tag, true);
            V.setUint32(12, ID, true);
            V.setUint16(16, PAYLOAD.length, true);
            V.setUint16(18, offset, true);
            V.setUint16(20, LENGTH, true);
            B.set(PAYLOAD.subarray(offset, offset + LENGTH), STAR_HEADER);
            FRAMES.push(B);
          }
          return OWNER.#enqueue(PHYSICAL, FRAMES, false);
        },
        subscribe(fn) {
          if (OWNER.#closed || typeof fn !== "function") {
            throw new TypeError("star subscriber");
          }
          const SET = OWNER.#listeners.get(REMOTE);
          SET.add(fn);
          return () => SET.delete(fn);
        },
        subscribeStatus(fn) {
          if (OWNER.#closed || typeof fn !== "function") {
            throw new TypeError("star status subscriber");
          }
          const SET = OWNER.#statusListeners.get(REMOTE);
          SET.add(fn);
          return () => SET.delete(fn);
        },
        close() {
          OWNER.#listeners.get(REMOTE)?.clear();
          OWNER.#statusListeners.get(REMOTE)?.clear();
        }
      });
    }
    try {
      for (const ID of REQUIRED) {
        const RAW = this.#physicalTransports.get(ID);
        this.#unsubs.push(RAW.subscribe((data) => this.#receive(ID, data)));
        if (RAW.subscribeStatus) {
          this.#unsubs.push(
            RAW.subscribeStatus((state) => {
              for (const [REMOTE, SET] of this.#statusListeners) {
                if (!this.#isHost || REMOTE === ID) {
                  for (const FN of SET) {
                    try {
                      FN(state);
                    } catch {
                    }
                  }
                }
              }
            })
          );
        }
      }
    } catch (error) {
      this.#close();
      throw error;
    }
    return {
      transports: this.#transports,
      close: this.#close,
      get metrics() {
        return {
          ...OWNER.#stats
        };
      }
    };
  }
  #reject() {
    this.#stats.rejectedFrames++;
  }
  #close = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearInterval(this.#timer);
    for (const REMOVE of this.#unsubs.splice(0)) {
      REMOVE();
    }
    this.#queues.forEach((q) => q.length = 0);
    this.#assemblies.clear();
    this.#completed.clear();
    this.#stats.queuedBytes = 0;
    this.#stats.queuedFrames = 0;
    this.#stats.assemblyBytes = 0;
    for (const SET of this.#statusListeners.values()) {
      for (const FN of SET) {
        try {
          FN("closed");
        } catch {
        }
      }
    }
    this.#listeners.clear();
    this.#statusListeners.clear();
  };
  #fail(message) {
    if (this.#closed) {
      return;
    }
    this.#close();
    try {
      (0, this.#onError)(new Error(message));
    } catch {
    }
  }
  #pump = () => {
    if (this.#closed || this.#pumping) {
      return;
    }
    this.#pumping = true;
    try {
      const NOW = NOW_MS();
      for (const [ID, Q] of this.#queues) {
        let work = 0;
        while (Q.length && work++ < 128 && !this.#closed) {
          if (NOW - Q[0].at > 1e4) {
            this.#fail("star forwarding backpressure timeout");
            break;
          }
          if (this.#physicalTransports.get(ID).send(Q[0].bytes) === false) {
            break;
          }
          this.#stats.queuedBytes -= Q.shift().bytes.length;
          this.#stats.queuedFrames--;
          this.#stats.sentFrames++;
        }
      }
      for (const [KEY2, A] of this.#assemblies) {
        if (NOW - A.at > 2e3) {
          this.#assemblies.delete(KEY2);
          this.#stats.assemblyBytes -= A.total;
        }
      }
    } catch (error) {
      this.#fail("star forwarding failed: " + error.message);
    } finally {
      this.#pumping = false;
    }
  };
  #enqueue(id, frames, forwarded) {
    const SIZE = frames.reduce((n, b) => n + b.length, 0), Q = this.#queues.get(id);
    if (this.#closed || !Q || this.#physicalTransports.get(id).state && this.#physicalTransports.get(id).state !== "open") {
      return false;
    }
    if (this.#stats.queuedBytes + SIZE > this.#maxQueuedBytes || this.#stats.queuedFrames + frames.length > 4096) {
      if (forwarded) {
        this.#fail("star forwarding queue capacity");
      }
      return false;
    }
    const AT = NOW_MS();
    for (const B of frames) {
      Q.push({
        bytes: B.slice(),
        at: AT
      });
    }
    this.#stats.queuedBytes += SIZE;
    this.#stats.queuedFrames += frames.length;
    if (forwarded) {
      this.#stats.forwardedFrames += frames.length;
    }
    this.#pump();
    return !this.#closed;
  }
  #deliver(from, id, payload, lane) {
    const ACTUAL_LANE = payload.length > 5 && [TYPE.INPUT, TYPE.CLOCK].includes(payload[5]) ? payload[5] : 1;
    if (ACTUAL_LANE !== lane) {
      this.#reject();
      return;
    }
    let seen = this.#completed.get(from);
    if (!seen) {
      this.#completed.set(from, seen = /* @__PURE__ */ new Set());
    }
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    if (seen.size > 256) {
      seen.delete(seen.values().next().value);
    }
    const TARGET = this.#listeners.get(this.#players[from]);
    if (TARGET?.size) {
      for (const FN of TARGET) {
        FN(payload.slice());
      }
    }
  }
  #receive(physicalId, data) {
    if (this.#closed) {
      return;
    }
    let b;
    try {
      b = BYTES(data);
    } catch {
      this.#reject();
      return;
    }
    if (b.length < STAR_HEADER || b.length > CHUNK_SIZE) {
      this.#reject();
      return;
    }
    const V = new DataView(b.buffer, b.byteOffset, b.byteLength), FROM = b[6], TO = b[7], LANE = b[5];
    const ID = V.getUint32(12, true), TOTAL = V.getUint16(16, true), OFFSET = V.getUint16(18, true), LENGTH = V.getUint16(20, true);
    if (V.getUint32(0, true) !== STAR_MAGIC || b[4] !== 1 || V.getUint32(8, true) !== this.#tag || V.getUint16(22, true) !== 0 || ![1, TYPE.INPUT, TYPE.CLOCK].includes(LANE) || FROM >= this.#players.length || TO >= this.#players.length || FROM === TO || FROM === this.#local || !ID || !TOTAL || TOTAL > CHUNK_SIZE || ![0, STAR_PAYLOAD].includes(OFFSET) || OFFSET >= TOTAL || LENGTH !== Math.min(STAR_PAYLOAD, TOTAL - OFFSET) || b.length !== STAR_HEADER + LENGTH || (this.#isHost ? this.#players[FROM] !== physicalId : physicalId !== this.#hostPlayerId || TO !== this.#local)) {
      this.#reject();
      return;
    }
    if (TO !== this.#local) {
      if (!this.#isHost || !this.#enqueue(this.#players[TO], [b], true)) {
        if (!this.#closed) {
          this.#fail("star destination is not available");
        }
      }
      return;
    }
    if (this.#completed.get(FROM)?.has(ID)) {
      return;
    }
    if (TOTAL <= STAR_PAYLOAD) {
      this.#deliver(FROM, ID, b.slice(STAR_HEADER), LANE);
      return;
    }
    const KEY2 = FROM + ":" + ID;
    let a = this.#assemblies.get(KEY2);
    if (!a) {
      if (this.#assemblies.size >= 32 || this.#stats.assemblyBytes + TOTAL > 512 * 1024) {
        this.#reject();
        return;
      }
      a = {
        total: TOTAL,
        lane: LANE,
        bytes: new Uint8Array(TOTAL),
        seen: /* @__PURE__ */ new Set(),
        at: NOW_MS()
      };
      this.#assemblies.set(KEY2, a);
      this.#stats.assemblyBytes += TOTAL;
    }
    if (a.total !== TOTAL || a.lane !== LANE) {
      this.#reject();
      return;
    }
    if (a.seen.has(OFFSET)) {
      for (let i = 0; i < LENGTH; i++) {
        if (a.bytes[OFFSET + i] !== b[STAR_HEADER + i]) {
          this.#reject();
          return;
        }
      }
      return;
    }
    a.bytes.set(b.subarray(STAR_HEADER), OFFSET);
    a.seen.add(OFFSET);
    if (a.seen.size === 2) {
      this.#assemblies.delete(KEY2);
      this.#stats.assemblyBytes -= TOTAL;
      this.#deliver(FROM, ID, a.bytes, LANE);
    }
  }
};

// modules/transport/group-room.js
var GroupRoom = class {
  static groupRoomId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  }
};
async function createNostrGroupRoom(...args) {
  return new NostrGroupRoom().open(...args);
}
var NostrGroupRoom = class {
  #role;
  #room;
  #playerCount;
  #topology;
  #rtcConfig;
  #timeoutMs;
  #onStatus;
  #signal;
  #peerFactory;
  #peerController;
  #signalController;
  #startedAt;
  #signaler;
  async open({
    role,
    room,
    playerCount = 2,
    topology = "mesh",
    namespace = "rollback-netcode",
    relays,
    rtcConfig,
    timeoutMs = 6e4,
    onStatus = () => {
    },
    signal,
    signalerFactory = createNostrSignaler,
    peerFactory = createWebRTCPeer
  } = {}) {
    this.#role = role;
    this.#room = room;
    this.#playerCount = playerCount;
    this.#topology = topology;
    this.#rtcConfig = rtcConfig;
    this.#timeoutMs = timeoutMs;
    this.#onStatus = onStatus;
    this.#signal = signal;
    this.#peerFactory = peerFactory;
    if (!["host", "join"].includes(this.#role) || !["mesh", "star"].includes(this.#topology)) {
      throw new TypeError("group room role/topology");
    }
    INTEGER(this.#playerCount, "playerCount", 2, 8);
    INTEGER(this.#timeoutMs, "timeoutMs", 1, 12e4);
    if (typeof namespace !== "string" || !namespace.trim() || new TextEncoder().encode(namespace + ":group-v1").length > 128) {
      throw new TypeError("group namespace");
    }
    if ([this.#onStatus, signalerFactory, this.#peerFactory].some((fn) => typeof fn !== "function")) {
      throw new TypeError("group room capability");
    }
    if (this.#signal?.aborted) {
      throw new Error("group room aborted");
    }
    if (!this.#room && this.#role === "host") {
      this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
    }
    if (!/^\d{4}$/.test(this.#room ?? "")) {
      throw new TypeError("four-digit room");
    }
    this.#peerController = new AbortController();
    this.#signalController = new AbortController();
    this.#startedAt = NOW_MS();
    this.#signal?.addEventListener("abort", this.#earlyAbort, {
      once: true
    });
    try {
      this.#signaler = await signalerFactory({
        room: this.#room,
        namespace: namespace + ":group-v1",
        relays,
        signal: this.#signalController.signal,
        timeoutMs: Math.min(this.#timeoutMs, 1e4),
        onStatus: this.#onStatus,
        maxVerificationsPerSecond: Math.max(16, this.#playerCount * 4),
        verificationBurst: this.#playerCount * 4
      });
      if (!GroupRoom.groupRoomId(this.#signaler?.id) || typeof this.#signaler.send !== "function" || typeof this.#signaler.subscribe !== "function" || typeof this.#signaler.close !== "function") {
        throw new TypeError("group signaler capability");
      }
      if (this.#signal?.aborted || this.#signalController.signal.aborted) {
        throw new Error("group room aborted");
      }
    } catch (error) {
      this.#earlyAbort();
      this.#signaler?.close?.();
      this.#signal?.removeEventListener("abort", this.#earlyAbort);
      throw error;
    }
    this.#signal?.removeEventListener("abort", this.#earlyAbort);
    return new Promise(
      (resolve, reject) => new GroupHandshake().open(
        resolve,
        reject,
        this.#role,
        this.#room,
        this.#playerCount,
        this.#topology,
        this.#rtcConfig,
        this.#timeoutMs,
        this.#onStatus,
        this.#signal,
        this.#peerFactory,
        this.#random,
        this.#peerController,
        this.#signalController,
        this.#startedAt,
        this.#signaler
      )
    );
  }
  #random = () => [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((v) => v.toString(16).padStart(2, "0")).join("");
  #earlyAbort = () => {
    this.#peerController.abort();
    this.#signalController.abort();
  };
};
var GroupHandshake = class {
  #resolve;
  #reject;
  #role;
  #room;
  #playerCount;
  #topology;
  #rtcConfig;
  #timeoutMs;
  #onStatus;
  #signal;
  #peerFactory;
  #peerController;
  #signalController;
  #signaler;
  #self;
  #members;
  #departed;
  #acks;
  #ready;
  #starts;
  #peers;
  #subscribers;
  #backlog;
  #controlPending;
  #removers;
  #host;
  #sessionId;
  #roster;
  #rosterKey;
  #phase;
  #disposed;
  #settled;
  #connecting;
  #localReady;
  #unsubscribe;
  #interval;
  #collisionTimer;
  #deadline;
  #router;
  #backlogBytes;
  #startPublished;
  open(resolve, reject, role, room, playerCount, topology, rtcConfig, timeoutMs, onStatus, signal, peerFactory, random, peerController, signalController, startedAt, signaler) {
    this.#resolve = resolve;
    this.#reject = reject;
    this.#role = role;
    this.#room = room;
    this.#playerCount = playerCount;
    this.#topology = topology;
    this.#rtcConfig = rtcConfig;
    this.#timeoutMs = timeoutMs;
    this.#onStatus = onStatus;
    this.#signal = signal;
    this.#peerFactory = peerFactory;
    this.#peerController = peerController;
    this.#signalController = signalController;
    this.#signaler = signaler;
    this.#self = this.#signaler.id;
    this.#members = /* @__PURE__ */ new Set([this.#self]);
    this.#departed = /* @__PURE__ */ new Set();
    this.#acks = /* @__PURE__ */ new Set([this.#self]);
    this.#ready = /* @__PURE__ */ new Set();
    this.#starts = /* @__PURE__ */ new Set([this.#self]);
    this.#peers = /* @__PURE__ */ new Map();
    this.#subscribers = /* @__PURE__ */ new Map();
    this.#backlog = /* @__PURE__ */ new Map();
    this.#controlPending = /* @__PURE__ */ new Map();
    this.#removers = [];
    this.#host = this.#role === "host" ? this.#self : null;
    this.#sessionId = this.#role === "host" ? random() : null;
    this.#roster = null;
    this.#rosterKey = "";
    this.#phase = this.#role === "host" ? "checking" : "discovering";
    this.#disposed = false;
    this.#settled = false;
    this.#connecting = false;
    this.#localReady = false;
    this.#backlogBytes = 0;
    this.#startPublished = false;
    this.#signal?.addEventListener("abort", this.#abort, {
      once: true
    });
    if (this.#signal?.aborted) {
      this.#abort();
      return;
    }
    this.#unsubscribe = this.#signaler.subscribe(this.#receive);
    if (this.#disposed) {
      this.#unsubscribe?.();
      return;
    }
    const REMAINING = this.#timeoutMs - (NOW_MS() - startedAt);
    if (REMAINING <= 0) {
      this.#fail(new Error("group room timeout"));
      return;
    }
    this.#deadline = setTimeout(() => this.#fail(new Error("group room timeout: " + this.#phase)), REMAINING);
    this.#interval = setInterval(() => {
      if (this.#disposed) {
        return;
      }
      if (this.#role === "host") {
        if (this.#phase === "collecting") {
          this.#advertise();
        } else if (this.#phase === "roster") {
          this.#publishRoster();
        } else if (this.#phase === "connecting") {
          this.#send("*", "connect", {
            rosterKey: this.#rosterKey
          });
        } else if (this.#phase === "starting") {
          this.#send("*", "start", {
            rosterKey: this.#rosterKey
          }).then(() => {
            this.#startPublished = true;
            this.#hostProgress();
          });
        }
      } else if (!this.#host) {
        this.#send("*", "discover");
      } else if (!this.#roster) {
        this.#send(this.#host, "join");
      } else if (!this.#connecting) {
        this.#send(this.#host, "ack", {
          rosterKey: this.#rosterKey
        });
      } else if (this.#localReady) {
        this.#send(this.#host, "ready", {
          rosterKey: this.#rosterKey
        });
      }
    }, 1e3);
    this.#status("room");
    if (this.#disposed) {
      return;
    }
    if (this.#role === "host") {
      this.#collisionTimer = setTimeout(() => {
        if (!this.#disposed) {
          this.#phase = "collecting";
          this.#advertise();
        }
      }, GROUP_ROOM_OCCUPANCY_PROBE_MS);
    } else {
      this.#send("*", "discover");
    }
  }
  #status(type, detail = {}) {
    try {
      (0, this.#onStatus)({
        type,
        room: this.#room,
        role: this.#role,
        playerCount: this.#playerCount,
        topology: this.#topology,
        phase: this.#phase,
        ...detail
      });
    } catch {
    }
  }
  #message(op, extra = {}) {
    return {
      type: "group",
      version: 1,
      protocol: PROTOCOL_VERSION,
      op,
      host: this.#host,
      sessionId: this.#sessionId,
      playerCount: this.#playerCount,
      topology: this.#topology,
      ...extra
    };
  }
  #dispose(reason, notify = true) {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    clearInterval(this.#interval);
    clearTimeout(this.#collisionTimer);
    clearTimeout(this.#deadline);
    this.#unsubscribe?.();
    this.#signal?.removeEventListener("abort", this.#abort);
    this.#peerController.abort();
    this.#removers.splice(0).forEach((fn) => fn());
    this.#router?.close();
    this.#peers.forEach((p) => p.close());
    this.#peers.clear();
    this.#subscribers.clear();
    this.#backlog.clear();
    this.#backlogBytes = 0;
    const FINISH = () => {
      this.#signalController.abort();
      this.#signaler.close();
    };
    if (notify && this.#host && this.#sessionId) {
      const GRACE = setTimeout(FINISH, 1500);
      GRACE.unref?.();
      Promise.resolve().then(
        () => this.#signaler.send(
          this.#role === "host" ? "*" : this.#host,
          this.#message("leave", {
            reason
          })
        )
      ).catch(() => {
      }).finally(() => {
        clearTimeout(GRACE);
        FINISH();
      });
    } else {
      FINISH();
    }
  }
  #fail = (error, notify = true) => {
    if (this.#disposed) {
      return;
    }
    const VALUE = error instanceof Error ? error : new Error(String(error));
    const FORMER = this.#phase;
    this.#phase = "failed";
    this.#dispose(VALUE.message, notify);
    this.#status("group-failed", {
      reason: VALUE.message,
      previousPhase: FORMER
    });
    if (!this.#settled) {
      this.#settled = true;
      (0, this.#reject)(VALUE);
    }
  };
  #abort = () => {
    this.#fail(new Error("group room aborted"));
  };
  #send(to, op, extra = {}) {
    if (this.#disposed) {
      return Promise.resolve();
    }
    const KEY2 = to + ":" + op;
    if (this.#controlPending.has(KEY2)) {
      return this.#controlPending.get(KEY2);
    }
    if (this.#controlPending.size >= 32) {
      return Promise.resolve();
    }
    const PENDING = Promise.resolve().then(() => {
      if (!this.#disposed) {
        return this.#signaler.send(to, this.#message(op, extra));
      }
    }).catch((error) => {
      this.#fail(error);
    }).finally(() => this.#controlPending.delete(KEY2));
    this.#controlPending.set(KEY2, PENDING);
    return PENDING;
  }
  #close = () => {
    if (this.#disposed) {
      return;
    }
    const PENDING = !this.#settled;
    this.#phase = "closed";
    this.#dispose("room closed");
    this.#status("group-closed");
    if (PENDING) {
      this.#settled = true;
      (0, this.#reject)(new Error("group room closed"));
    }
  };
  #finish = () => {
    const OWNER = this;
    if (this.#disposed || this.#settled || !this.#localReady) {
      return;
    }
    this.#settled = true;
    this.#phase = "running";
    clearTimeout(this.#deadline);
    clearInterval(this.#interval);
    const PHYSICAL = new Map([...this.#peers].map(([id, peer]) => [id, peer.transport]));
    this.#status("group-started", {
      players: [...this.#roster],
      localPlayerId: this.#self
    });
    if (this.#disposed) {
      (0, this.#reject)(new Error("group room closed by observer"));
      return;
    }
    (0, this.#resolve)({
      room: this.#room,
      sessionId: this.#sessionId,
      playerCount: this.#playerCount,
      topology: this.#topology,
      players: Object.freeze([...this.#roster]),
      localPlayerId: this.#self,
      authorityPlayerId: this.#host,
      hostPlayerId: this.#host,
      transports: new Map(this.#router?.transports ?? PHYSICAL),
      peerConnections: new Map([...this.#peers].map(([id, peer]) => [id, peer.peerConnection])),
      get closed() {
        return OWNER.#disposed;
      },
      get metrics() {
        return OWNER.#router?.metrics ?? null;
      },
      close: this.#close
    });
  };
  // Membership after the start barrier belongs to the session. Closing one
  // mesh edge must not tear down unrelated peers during host transfer.
  #runningMesh() {
    return this.#phase === "running" && this.#topology === "mesh" && this.#playerCount > 2;
  }
  #hostProgress() {
    if (this.#disposed || this.#role !== "host" || !this.#roster) {
      return;
    }
    if (this.#phase === "roster" && this.#acks.size === this.#playerCount) {
      this.#phase = "connecting";
      this.#connect();
      this.#send("*", "connect", {
        rosterKey: this.#rosterKey
      });
    }
    if (this.#phase === "connecting" && this.#ready.size === this.#playerCount) {
      this.#phase = "starting";
      this.#send("*", "start", {
        rosterKey: this.#rosterKey
      }).then(() => {
        this.#startPublished = true;
        this.#hostProgress();
      });
    }
    if (this.#phase === "starting" && this.#startPublished && this.#starts.size === this.#playerCount) {
      this.#finish();
    }
  }
  #wantedPeers() {
    return this.#roster.filter(
      (id) => id !== this.#self && (this.#topology === "mesh" || this.#self === this.#host || id === this.#host)
    );
  }
  #scopedSignaler = (remote) => {
    const OWNER = this;
    return {
      id: this.#self,
      send(to, payload) {
        if (OWNER.#disposed || to !== remote) {
          return Promise.reject(new Error("group peer scope"));
        }
        return OWNER.#signaler.send(to, {
          ...payload,
          groupSession: OWNER.#sessionId
        });
      },
      subscribe(fn) {
        const SET = OWNER.#subscribers.get(remote) ?? /* @__PURE__ */ new Set();
        OWNER.#subscribers.set(remote, SET);
        SET.add(fn);
        const QUEUED = OWNER.#backlog.get(remote) ?? [];
        OWNER.#backlog.delete(remote);
        for (const ITEM of QUEUED) {
          OWNER.#backlogBytes -= ITEM.size;
          if (!OWNER.#disposed) {
            fn(ITEM.envelope);
          }
        }
        return () => SET.delete(fn);
      },
      close() {
      }
    };
  };
  #connect() {
    if (this.#disposed || this.#connecting || !this.#roster) {
      return;
    }
    this.#connecting = true;
    this.#phase = "connecting";
    this.#status("group-connecting", {
      players: [...this.#roster]
    });
    if (this.#disposed) {
      return;
    }
    Promise.all(
      this.#wantedPeers().map(
        (remote) => Promise.resolve().then(() => {
          if (this.#disposed) {
            throw new Error("group room closed");
          }
          return (0, this.#peerFactory)({
            initiator: COMPARE_IDS(this.#self, remote) > 0,
            signaler: this.#scopedSignaler(remote),
            remoteId: remote,
            rtcConfig: this.#rtcConfig,
            timeoutMs: Math.min(this.#timeoutMs, 3e4),
            onStatus: (event) => this.#status("group-peer", {
              peerId: remote,
              event
            }),
            signal: this.#peerController.signal
          });
        }).then((peer) => {
          if (this.#disposed) {
            peer.close();
            return;
          }
          if (!peer?.transport?.send || !peer.transport.subscribe || typeof peer.close !== "function") {
            throw new TypeError("group peer capability");
          }
          this.#peers.set(remote, peer);
          if (peer.transport.subscribeStatus) {
            this.#removers.push(
              peer.transport.subscribeStatus((state) => {
                if (!this.#disposed && !this.#runningMesh() && (state === "closed" || state === "failed" || !this.#settled && state === "interrupted")) {
                  this.#fail(new Error("group peer unavailable: " + remote));
                }
              })
            );
          }
        })
      )
    ).then(() => {
      if (this.#disposed) {
        return;
      }
      if ([...this.#peers.values()].some((p) => p.transport.state && p.transport.state !== "open")) {
        throw new Error("group transport not open");
      }
      if (this.#topology === "star") {
        this.#router = createStarTransports({
          players: this.#roster,
          localPlayerId: this.#self,
          hostPlayerId: this.#host,
          sessionId: this.#sessionId,
          physicalTransports: new Map([...this.#peers].map(([id, p]) => [id, p.transport])),
          onError: this.#fail
        });
      }
      this.#localReady = true;
      this.#status("group-ready", {
        players: [...this.#roster]
      });
      if (this.#disposed) {
        return;
      }
      if (this.#role === "host") {
        this.#ready.add(this.#self);
        this.#hostProgress();
      } else {
        this.#send(this.#host, "ready", {
          rosterKey: this.#rosterKey
        });
      }
    }).catch(this.#fail);
  }
  #publishRoster() {
    this.#send("*", "roster", {
      players: this.#roster,
      rosterKey: this.#rosterKey
    });
  }
  #advertise(to = "*") {
    this.#send(to, "hello", {
      accepting: this.#phase === "collecting",
      memberCount: this.#members.size
    });
  }
  #acceptRoster(from, m) {
    if (from !== this.#host || !Array.isArray(m.players) || m.players.length !== this.#playerCount || m.players.some((id) => !GroupRoom.groupRoomId(id)) || new Set(m.players).size !== this.#playerCount || !m.players.includes(this.#self) || !m.players.includes(this.#host) || m.players.join("\n") !== [...m.players].sort(COMPARE_IDS).join("\n") || m.rosterKey !== m.players.join("\n")) {
      this.#fail(new Error("invalid group roster"));
      return;
    }
    if (this.#roster && this.#rosterKey !== m.rosterKey) {
      this.#fail(new Error("group roster changed"));
      return;
    }
    if (!this.#roster) {
      this.#roster = Object.freeze([...m.players]);
      this.#rosterKey = m.rosterKey;
      this.#phase = "roster";
      this.#status("group-roster", {
        players: [...this.#roster]
      });
    }
    this.#send(this.#host, "ack", {
      rosterKey: this.#rosterKey
    });
  }
  #receive = (envelope) => {
    if (this.#disposed || !envelope || envelope.from === this.#self || !GroupRoom.groupRoomId(envelope.from) || !["*", this.#self].includes(envelope.to) || !envelope.message || typeof envelope.message !== "object") {
      return;
    }
    const { from: FROM, to: TO, message: M } = envelope;
    if (["offer", "answer", "ice", "bye"].includes(M.type)) {
      if (!this.#roster || TO !== this.#self || M.groupSession !== this.#sessionId || !this.#wantedPeers().includes(FROM)) {
        return;
      }
      const SET = this.#subscribers.get(FROM);
      if (SET?.size) {
        for (const FN of SET) {
          FN(envelope);
        }
        return;
      }
      const SIZE = ENCODER.encode(JSON.stringify(M)).length, QUEUED = this.#backlog.get(FROM) ?? [];
      if (QUEUED.length >= 32 || this.#backlogBytes + SIZE > 2 * 1024 * 1024) {
        this.#fail(new Error("group signaling backlog capacity"));
        return;
      }
      QUEUED.push({
        envelope,
        size: SIZE
      });
      this.#backlog.set(FROM, QUEUED);
      this.#backlogBytes += SIZE;
      return;
    }
    if (M.type !== "group" || M.version !== 1 || M.protocol !== PROTOCOL_VERSION) {
      return;
    }
    if (this.#role === "host" && M.op === "hello" && M.host === FROM) {
      if (["checking", "collecting"].includes(this.#phase)) {
        this.#fail(new Error("room code is already in use"));
      } else if (M.accepting !== false) {
        this.#advertise(FROM);
      }
      return;
    }
    if (this.#role === "join" && M.op === "hello" && M.host === FROM && GroupRoom.groupRoomId(M.sessionId)) {
      if (this.#host && (this.#host !== FROM || this.#sessionId !== M.sessionId)) {
        return;
      }
      if (M.playerCount !== this.#playerCount || M.topology !== this.#topology) {
        this.#fail(new Error("group playerCount/topology mismatch"), false);
        return;
      }
      const SELECTED = !!this.#host;
      if (!this.#host) {
        this.#host = FROM;
        this.#sessionId = M.sessionId;
      }
      if (!this.#roster) {
        if (M.accepting === false && !SELECTED) {
          this.#fail(new Error("group room is full or already started"), false);
          return;
        }
        this.#send(this.#host, "join");
      }
      return;
    }
    if (this.#role === "host" && M.op === "discover") {
      if (this.#phase !== "checking") {
        this.#advertise(FROM);
      }
      return;
    }
    if (M.host !== this.#host || M.sessionId !== this.#sessionId || M.playerCount !== this.#playerCount || M.topology !== this.#topology) {
      return;
    }
    if (M.op === "leave" && this.#runningMesh()) {
      return;
    }
    if (this.#role === "host") {
      if (M.op === "join") {
        if (this.#members.has(FROM)) {
          if (this.#roster) {
            this.#publishRoster();
          }
          return;
        }
        if (this.#phase !== "collecting" || this.#departed.has(FROM)) {
          this.#send(FROM, "reject", {
            reason: "group room is full or already started"
          });
          return;
        }
        this.#members.add(FROM);
        this.#status("group-members", {
          players: [...this.#members].sort(COMPARE_IDS)
        });
        if (this.#disposed) {
          return;
        }
        if (this.#members.size === this.#playerCount) {
          this.#roster = Object.freeze([...this.#members].sort(COMPARE_IDS));
          this.#rosterKey = this.#roster.join("\n");
          this.#phase = "roster";
          this.#status("group-roster", {
            players: [...this.#roster]
          });
          this.#publishRoster();
        }
      } else if (M.op === "leave" && this.#members.has(FROM)) {
        if (this.#phase === "collecting") {
          this.#members.delete(FROM);
          this.#departed.add(FROM);
          if (this.#departed.size > 64) {
            this.#fail(new Error("group membership churn limit"));
          } else {
            this.#status("group-members", {
              players: [...this.#members].sort(COMPARE_IDS)
            });
          }
        } else {
          this.#fail(new Error("group participant left"));
        }
      } else if (this.#roster?.includes(FROM) && M.rosterKey === this.#rosterKey) {
        if (M.op === "ack") {
          this.#acks.add(FROM);
        }
        if (M.op === "ready" && ["connecting", "starting"].includes(this.#phase)) {
          this.#ready.add(FROM);
        }
        if (M.op === "start-ack" && this.#phase === "starting") {
          this.#starts.add(FROM);
        }
        this.#hostProgress();
      }
    } else if (FROM === this.#host) {
      if (M.op === "reject") {
        this.#fail(new Error(String(M.reason || "group rejected")), false);
      } else if (M.op === "leave") {
        this.#fail(new Error("group host left"), false);
      } else if (M.op === "roster") {
        this.#acceptRoster(FROM, M);
      } else if (this.#roster && M.rosterKey === this.#rosterKey) {
        if (M.op === "connect") {
          this.#connect();
          if (this.#localReady) {
            this.#send(this.#host, "ready", {
              rosterKey: this.#rosterKey
            });
          }
        }
        if (M.op === "start" && this.#localReady) {
          this.#send(this.#host, "start-ack", {
            rosterKey: this.#rosterKey
          }).then(this.#finish);
        }
      }
    }
  };
};

// modules/transport/room-channels.js
var APP_MESSAGE_LIMIT = 256 * 1024 - 1024;
var APP_HIGH_WATER = 512 * 1024;
var APP_LOW_WATER = 128 * 1024;
var APP_QUEUE_LIMIT = 8 * 1024 * 1024;
function createRoomChannels(options, ...args) {
  return new RoomChannels().open(options, ...args);
}
var RoomChannels = class {
  #onError;
  #onSendFailure;
  #netcodeListeners;
  #appListeners;
  #statusListeners;
  #state;
  #netcode;
  #unsubscribeNetcode;
  #appChannel;
  #queue;
  #queuedBytes;
  #closed;
  #transport;
  #app;
  open({ onError, onSendFailure }) {
    const OWNER = this;
    this.#onError = onError;
    this.#onSendFailure = onSendFailure;
    this.#netcodeListeners = /* @__PURE__ */ new Set();
    this.#appListeners = /* @__PURE__ */ new Set();
    this.#statusListeners = /* @__PURE__ */ new Set();
    this.#state = "connecting";
    this.#netcode = null;
    this.#unsubscribeNetcode = null;
    this.#appChannel = null;
    this.#queue = [];
    this.#queuedBytes = 0;
    this.#closed = false;
    this.#transport = {
      get state() {
        return OWNER.#state;
      },
      get bufferedAmount() {
        return OWNER.#netcode?.bufferedAmount ?? 0;
      },
      send(data) {
        return OWNER.#netcode ? OWNER.#netcode.send(data) : false;
      },
      subscribe: (listener) => this.#listen(this.#netcodeListeners, listener, "transport subscriber"),
      subscribeStatus: (listener) => this.#listen(this.#statusListeners, listener, "status subscriber")
    };
    this.#app = {
      get bufferedAmount() {
        return (OWNER.#appChannel?.bufferedAmount ?? 0) + OWNER.#queuedBytes;
      },
      send(data) {
        const FRAME = BYTES(data, "app message");
        if (FRAME.length > APP_MESSAGE_LIMIT) {
          throw new RangeError("app message size");
        }
        const CHANNEL = OWNER.#appChannel;
        if (!CHANNEL || CHANNEL.readyState !== "open") {
          return false;
        }
        if (OWNER.#queue.length || CHANNEL.bufferedAmount >= APP_HIGH_WATER) {
          if (OWNER.#queuedBytes + FRAME.length > APP_QUEUE_LIMIT) {
            (0, OWNER.#onError)("send-queue-overflow", new RangeError("app send queue overflow"));
            return false;
          }
          OWNER.#queue.push(FRAME.slice());
          OWNER.#queuedBytes += FRAME.length;
          return true;
        }
        try {
          CHANNEL.send(FRAME);
          return true;
        } catch (error) {
          (0, OWNER.#onError)("send-failed", error);
          (0, OWNER.#onSendFailure)();
          return false;
        }
      },
      subscribe: (listener) => this.#listen(this.#appListeners, listener, "app subscriber")
    };
    return {
      transport: this.#transport,
      app: this.#app,
      /** 열린 연결의 세 채널을 창구에 연결합니다. 이전 연결은 먼저 `detach`되어 있어야 합니다. */
      attach: this.#attach,
      /** 세 채널을 닫고 송신 큐를 버립니다. 구독자는 남깁니다. */
      detach: this.#detach,
      setState: this.#setState,
      close: this.#close
    };
  }
  #listen(set, listener, name) {
    if (typeof listener !== "function") {
      throw new TypeError(name);
    }
    if (this.#closed) {
      return () => {
      };
    }
    set.add(listener);
    return () => set.delete(listener);
  }
  #deliver(set, data, code) {
    let first = true;
    for (const LISTENER of [...set]) {
      try {
        LISTENER(first ? data : data.slice());
      } catch (error) {
        (0, this.#onError)(code, error);
      }
      first = false;
    }
  }
  #flush = () => {
    const CHANNEL = this.#appChannel;
    while (CHANNEL && this.#queue.length && CHANNEL.readyState === "open" && CHANNEL.bufferedAmount < APP_HIGH_WATER) {
      const FRAME = this.#queue.shift();
      this.#queuedBytes -= FRAME.length;
      try {
        CHANNEL.send(FRAME);
      } catch (error) {
        (0, this.#onError)("send-failed", error);
        (0, this.#onSendFailure)();
        return;
      }
    }
  };
  #dropQueue() {
    this.#queue = [];
    this.#queuedBytes = 0;
  }
  #attach = ({ inputs, control, app }) => {
    const CARRIER = new WebRTCTransport({ inputChannel: inputs, controlChannel: control });
    this.#netcode = CARRIER;
    this.#unsubscribeNetcode = CARRIER.subscribe(
      (packet) => this.#deliver(this.#netcodeListeners, packet, "listener")
    );
    app.binaryType = "arraybuffer";
    app.bufferedAmountLowThreshold = APP_LOW_WATER;
    app.onbufferedamountlow = this.#flush;
    app.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer) || event.data.byteLength > APP_MESSAGE_LIMIT) {
        (0, this.#onError)(
          "app-frame",
          new TypeError("app frames must be binary and at most " + APP_MESSAGE_LIMIT)
        );
        return;
      }
      this.#deliver(this.#appListeners, new Uint8Array(event.data), "listener");
    };
    this.#appChannel = app;
  };
  #detach = () => {
    this.#unsubscribeNetcode?.();
    this.#unsubscribeNetcode = null;
    this.#netcode?.close();
    this.#netcode = null;
    if (this.#appChannel) {
      this.#appChannel.onbufferedamountlow = this.#appChannel.onmessage = null;
      this.#appChannel.close();
      this.#appChannel = null;
    }
    this.#dropQueue();
  };
  #setState = (next) => {
    if (next === this.#state) {
      return;
    }
    this.#state = next;
    for (const LISTENER of [...this.#statusListeners]) {
      try {
        LISTENER(next);
      } catch (error) {
        (0, this.#onError)("listener", error);
      }
    }
  };
  #close = () => {
    this.#closed = true;
    this.#netcodeListeners.clear();
    this.#appListeners.clear();
    this.#statusListeners.clear();
  };
};

// modules/transport/room.js
var Room = class {
  static randomHex(length) {
    return NOSTR_TO_HEX(globalThis.crypto.getRandomValues(new Uint8Array(length)));
  }
  static deferred() {
    const RESULT = {};
    RESULT.promise = new Promise((resolve, reject) => {
      RESULT.resolve = resolve;
      RESULT.reject = reject;
    });
    RESULT.promise.catch(() => {
    });
    return RESULT;
  }
  static description(value, type) {
    return value !== null && typeof value === "object" && value.type === type && typeof value.sdp === "string" && value.sdp.length <= SDP_LIMIT;
  }
  static isSerial(value) {
    return Number.isSafeInteger(value) && value >= 1;
  }
};
var WIRE_SUFFIX = ":room-v2";
var WATCH_MS = 1e3;
var ICE_BATCH_MS = 100;
var ICE_BATCH_LIMIT = 64;
var ICE_BUFFER_LIMIT = 128;
var SDP_LIMIT = 100 * 1024;
var SESSION_ID = /^[0-9a-f]{32}$/;
var CHANNEL_LABELS = ["inputs", "control", "app"];
function createMemoryIdentity(...args) {
  return new MemoryIdentity(...args);
}
var MemoryIdentity = class {
  #secret;
  #id;
  #released;
  constructor() {
    this.#secret = new Uint8Array(32);
    let valid = false;
    for (let attempt = 0; attempt < 16 && !valid; attempt++) {
      globalThis.crypto.getRandomValues(this.#secret);
      const VALUE = NOSTR_BYTES_TO_NUMBER(this.#secret);
      valid = VALUE > 0n && VALUE < NOSTR_ORDER;
    }
    if (!valid) {
      throw new Error("Secure random secret generation failed");
    }
    this.#id = NOSTR_TO_HEX(NOSTR_PUBLIC_KEY(this.#secret));
    this.#released = false;
    this.id = this.#id;
    this.capability = this.#capability;
    this.release = this.#release;
  }
  #capability = () => {
    const OWNER = this;
    return {
      id: this.#id,
      sign(hash, auxiliary, cryptoImpl) {
        if (OWNER.#released) {
          throw new Error("room identity released");
        }
        return NOSTR_SIGN(hash, OWNER.#secret, auxiliary, cryptoImpl);
      },
      close() {
      }
    };
  };
  #release = () => {
    this.#released = true;
    this.#secret.fill(0);
  };
};
async function createNostrRoom(...args) {
  return new NostrRoom().open(...args);
}
var NostrRoom = class {
  #role;
  #room;
  #version;
  #relays;
  #rtcConfig;
  #timeoutMs;
  #reconnectTimeoutMs;
  #peerTimeoutMs;
  #retryMs;
  #disconnectGraceMs;
  #onStatus;
  #signal;
  #signalerFactory;
  #namespace;
  #host;
  #identity;
  #self;
  #controller;
  #listeners;
  #inflight;
  #hello;
  #state;
  #closed;
  #failure;
  #everOpened;
  #generation;
  #signaler;
  #unsubscribeSignals;
  #signalingEnabled;
  #signalFailures;
  #rebuilding;
  #chain;
  #current;
  #remoteId;
  #sessionId;
  #serialCounter;
  #lastOffer;
  #mismatchKey;
  #openedWaiter;
  #pulseTimer;
  #watchTimer;
  #deadlineTimer;
  #claim;
  #collided;
  #earlyIce;
  #channels;
  async open({
    role,
    room,
    namespace = "rollback-netcode",
    version,
    relays,
    rtcConfig = { iceServers: DEFAULT_ICE },
    timeoutMs = 6e4,
    reconnectTimeoutMs = 6e4,
    peerTimeoutMs = 8e3,
    retryMs = 1e3,
    disconnectGraceMs = 2500,
    collisionCheckMs = 1200,
    onStatus = () => {
    },
    signal,
    signalerFactory = createNostrSignaler
  } = {}) {
    const OWNER = this;
    this.#role = role;
    this.#room = room;
    this.#version = version;
    this.#relays = relays;
    this.#rtcConfig = rtcConfig;
    this.#timeoutMs = timeoutMs;
    this.#reconnectTimeoutMs = reconnectTimeoutMs;
    this.#peerTimeoutMs = peerTimeoutMs;
    this.#retryMs = retryMs;
    this.#disconnectGraceMs = disconnectGraceMs;
    this.#onStatus = onStatus;
    this.#signal = signal;
    this.#signalerFactory = signalerFactory;
    if (!["host", "join"].includes(this.#role)) {
      throw new TypeError("room role");
    }
    if (typeof this.#version !== "string" || this.#version.length < 1 || this.#version.length > 64) {
      throw new TypeError("room version must be a string of 1 to 64 characters");
    }
    INTEGER(this.#timeoutMs, "timeoutMs", 1, 36e5);
    INTEGER(this.#reconnectTimeoutMs, "reconnectTimeoutMs", 1, 36e5);
    INTEGER(this.#peerTimeoutMs, "peerTimeoutMs", 100, 12e4);
    INTEGER(this.#retryMs, "retryMs", 10, 1e4);
    INTEGER(this.#disconnectGraceMs, "disconnectGraceMs", 0, 6e4);
    INTEGER(collisionCheckMs, "collisionCheckMs", 0, 1e4);
    if (typeof namespace !== "string" || !namespace.trim() || NOSTR_ENCODER.encode(namespace + WIRE_SUFFIX).length > 128) {
      throw new TypeError("room namespace");
    }
    if (typeof this.#onStatus !== "function" || typeof this.#signalerFactory !== "function") {
      throw new TypeError("room adapter factories");
    }
    if (typeof globalThis.RTCPeerConnection !== "function" || this.#rtcConfig === null || typeof this.#rtcConfig !== "object") {
      throw new TypeError("WebRTC capability and rtcConfig object required");
    }
    if (this.#signal?.aborted) {
      throw new Error("room aborted");
    }
    if (!this.#room && this.#role === "host") {
      this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
    }
    if (!/^\d{4}$/.test(this.#room ?? "")) {
      throw new TypeError("four-digit room");
    }
    new globalThis.RTCPeerConnection(this.#rtcConfig).close();
    this.#namespace = namespace + WIRE_SUFFIX;
    this.#host = this.#role === "host";
    this.#identity = createMemoryIdentity();
    this.#self = this.#identity.id;
    this.#controller = new AbortController();
    this.#listeners = /* @__PURE__ */ new Set();
    this.#inflight = /* @__PURE__ */ new Map();
    this.#hello = { version: this.#version, protocol: PROTOCOL_VERSION };
    this.#state = "connecting";
    this.#closed = false;
    this.#failure = null;
    this.#everOpened = false;
    this.#generation = 0;
    this.#signaler = null;
    this.#unsubscribeSignals = null;
    this.#signalingEnabled = true;
    this.#signalFailures = 0;
    this.#rebuilding = null;
    this.#chain = Promise.resolve();
    this.#current = null;
    this.#remoteId = null;
    this.#sessionId = this.#host ? Room.randomHex(16) : null;
    this.#serialCounter = 0;
    this.#lastOffer = { peer: null, serial: 0 };
    this.#mismatchKey = "";
    this.#openedWaiter = Room.deferred();
    this.#pulseTimer = 0;
    this.#watchTimer = 0;
    this.#deadlineTimer = 0;
    this.#claim = null;
    this.#collided = false;
    this.#earlyIce = /* @__PURE__ */ new Map();
    this.#channels = createRoomChannels({
      onError: this.#reportError,
      onSendFailure: () => queueMicrotask(() => this.#reconnect({ reason: "send-failed" }))
    });
    this.#signal?.addEventListener("abort", this.#onAbort, { once: true });
    try {
      await this.#openSignaling();
      this.#emit("room", { namespace });
      if (this.#host && collisionCheckMs > 0) {
        await new Promise((resolve) => {
          this.#claim = { resolve };
          this.#claim.timer = setTimeout(resolve, collisionCheckMs);
        });
        clearTimeout(this.#claim.timer);
        this.#claim = null;
        if (this.#closed) {
          throw new Error("room aborted");
        }
        if (this.#collided) {
          throw Object.assign(new Error("room code is already in use; choose another four-digit code"), {
            code: "room-in-use"
          });
        }
      }
    } catch (error) {
      this.#close("creation-failed");
      throw error;
    }
    this.#armDeadline(this.#timeoutMs, true);
    this.#emit("signaling-ready");
    this.#startPairing();
    return Object.freeze({
      get room() {
        return OWNER.#room;
      },
      role: this.#role,
      get sessionId() {
        return OWNER.#sessionId;
      },
      localPlayerId: this.#host ? "a" : "b",
      remotePlayerId: this.#host ? "b" : "a",
      get peerId() {
        return OWNER.#remoteId;
      },
      get state() {
        return OWNER.#state;
      },
      get generation() {
        return OWNER.#generation;
      },
      get failure() {
        return OWNER.#failure;
      },
      get closed() {
        return OWNER.#closed;
      },
      get opened() {
        return OWNER.#openedWaiter.promise;
      },
      get peerConnection() {
        return OWNER.#current?.pc ?? null;
      },
      transport: this.#channels.transport,
      app: this.#channels.app,
      subscribe: this.#subscribe,
      subscribeStatus: this.#subscribeStatus,
      reconnect: this.#reconnect,
      close: this.#close
    });
  }
  #dispatch = (event) => {
    try {
      (0, this.#onStatus)(event);
    } catch {
    }
    for (const LISTENER of [...this.#listeners]) {
      try {
        LISTENER(event);
      } catch {
      }
    }
  };
  #emit(type, detail = {}) {
    this.#dispatch({ type, room: this.#room, role: this.#role, ...detail });
  }
  #reportError = (code, error) => {
    if (!this.#closed) {
      this.#emit("error", { code, error, message: String(error?.message ?? error) });
    }
  };
  #setState(next, detail = {}) {
    if (this.#state === next) {
      return;
    }
    const PREVIOUS = this.#state;
    this.#state = next;
    this.#channels.setState(next);
    this.#emit("state", { state: next, previous: PREVIOUS, generation: this.#generation, ...detail });
  }
  async #openSignaling() {
    const SIGNALER = await (0, this.#signalerFactory)({
      room: this.#room,
      namespace: this.#namespace,
      relays: this.#relays,
      signal: this.#controller.signal,
      timeoutMs: Math.min(this.#timeoutMs, 1e4),
      onStatus: this.#dispatch,
      identity: this.#identity.capability()
    });
    const VALID = SIGNALER && ["send", "subscribe", "close"].every((key) => typeof SIGNALER[key] === "function") && SIGNALER.id === this.#self;
    if (this.#closed || !this.#signalingEnabled || !VALID) {
      SIGNALER?.close?.();
      if (!this.#closed && this.#signalingEnabled) {
        throw new TypeError("room signaler capability: the signaler must use the identity it is given");
      }
      throw new Error("room aborted");
    }
    this.#signaler = SIGNALER;
    this.#signalFailures = 0;
    this.#unsubscribeSignals = SIGNALER.subscribe(this.#onSignal);
  }
  #closeSignaling() {
    this.#unsubscribeSignals?.();
    this.#unsubscribeSignals = null;
    this.#signaler?.close();
    this.#signaler = null;
  }
  #rebuildSignaling() {
    if (this.#rebuilding) {
      return this.#rebuilding;
    }
    this.#closeSignaling();
    this.#rebuilding = (async () => {
      while (this.#signalingEnabled && !this.#closed && !this.#signaler) {
        try {
          await this.#openSignaling();
        } catch (error) {
          if (this.#signalingEnabled && !this.#closed) {
            this.#reportError("signaling-unavailable", error);
            await new Promise((resolve) => setTimeout(resolve, this.#retryMs));
          }
        }
      }
      if (this.#signaler && this.#signalingEnabled && !this.#closed) {
        this.#emit("signaling-ready", { rebuilt: true });
        this.#startPairing();
      }
    })().finally(() => {
      this.#rebuilding = null;
    });
    return this.#rebuilding;
  }
  #publish(to, payload, key = null) {
    const SIGNALER = this.#signaler;
    if (!SIGNALER) {
      return Promise.resolve(false);
    }
    if (key && this.#inflight.has(key)) {
      return this.#inflight.get(key);
    }
    const PROMISE = Promise.resolve().then(() => SIGNALER.send(to, payload)).then(
      () => {
        if (this.#signaler === SIGNALER) {
          this.#signalFailures = 0;
        }
        return true;
      },
      (error) => {
        if (!this.#closed && this.#signaler === SIGNALER) {
          this.#reportError("signal-error", error);
          if (++this.#signalFailures >= 3) {
            this.#rebuildSignaling();
          }
        }
        return false;
      }
    ).finally(() => {
      if (key && this.#inflight.get(key) === PROMISE) {
        this.#inflight.delete(key);
      }
    });
    if (key) {
      this.#inflight.set(key, PROMISE);
    }
    return PROMISE;
  }
  #pulse = () => {
    if (this.#closed || this.#current || !this.#signaler || this.#rebuilding || this.#claim) {
      return;
    }
    if (this.#host) {
      this.#publish("*", { type: "presence", ...this.#hello }, "pulse");
    } else {
      this.#publish(
        this.#remoteId ?? "*",
        {
          type: "discover",
          ...this.#hello,
          accepted: this.#lastOffer.serial,
          acceptedFrom: this.#lastOffer.peer
        },
        "pulse"
      );
    }
  };
  #startPairing() {
    this.#stopPairing();
    if (this.#closed || !this.#signalingEnabled || this.#state === "failed") {
      return;
    }
    this.#pulseTimer = setInterval(this.#pulse, this.#retryMs);
    this.#pulse();
  }
  #stopPairing() {
    clearInterval(this.#pulseTimer);
    this.#pulseTimer = 0;
  }
  #armDeadline(ms, fresh) {
    if (this.#deadlineTimer && !fresh) {
      return;
    }
    clearTimeout(this.#deadlineTimer);
    this.#deadlineTimer = setTimeout(() => this.#fail(this.#everOpened ? "reconnect-timeout" : "timeout"), ms);
  }
  #clearDeadline() {
    clearTimeout(this.#deadlineTimer);
    this.#deadlineTimer = 0;
  }
  #startWatch() {
    this.#stopWatch();
    this.#watchTimer = setInterval(() => {
      const NEG = this.#current;
      if (!NEG?.opened) {
        return;
      }
      if (CHANNEL_LABELS.some((label) => NEG.channels[label].readyState !== "open")) {
        this.#lose(NEG, "datachannel-close");
      } else if (["failed", "closed"].includes(NEG.pc.connectionState)) {
        this.#lose(NEG, "rtc-" + NEG.pc.connectionState);
      }
    }, WATCH_MS);
  }
  #stopWatch() {
    clearInterval(this.#watchTimer);
    this.#watchTimer = 0;
  }
  #dropNegotiation() {
    const NEG = this.#current;
    if (!NEG) {
      return;
    }
    this.#current = null;
    clearTimeout(NEG.timer);
    clearTimeout(NEG.graceTimer);
    clearTimeout(NEG.iceTimer);
    this.#stopWatch();
    if (NEG.opened) {
      this.#channels.detach();
    }
    for (const CHANNEL of Object.values(NEG.channels)) {
      CHANNEL.onopen = CHANNEL.onclose = CHANNEL.onerror = null;
    }
    NEG.pc.onicecandidate = NEG.pc.onconnectionstatechange = NEG.pc.oniceconnectionstatechange = null;
    NEG.pc.ondatachannel = null;
    try {
      NEG.pc.close();
    } catch {
    }
  }
  #lose(neg, reason, { resume = true } = {}) {
    if (this.#closed || neg !== this.#current) {
      return;
    }
    const WAS_OPEN = neg.opened;
    this.#dropNegotiation();
    if (WAS_OPEN) {
      this.#setState("interrupted", { reason });
      this.#armDeadline(this.#reconnectTimeoutMs, false);
    } else {
      this.#emit("attempt-failed", { reason });
    }
    if (resume) {
      this.#startPairing();
    }
  }
  #fail(reason) {
    if (this.#closed || this.#state === "failed") {
      return;
    }
    this.#dropNegotiation();
    this.#stopPairing();
    this.#clearDeadline();
    this.#signalingEnabled = false;
    this.#closeSignaling();
    this.#failure = Object.freeze({ reason, message: "room failed: " + reason });
    this.#setState("failed", { reason });
    if (!this.#everOpened) {
      this.#openedWaiter.reject(Object.assign(new Error(this.#failure.message), { code: reason }));
    }
  }
  #reconnect = ({ reason = "manual", newPeer = false } = {}) => {
    if (typeof reason !== "string" || reason.length < 1 || reason.length > 64 || typeof newPeer !== "boolean") {
      throw new TypeError("reconnect options");
    }
    if (this.#closed) {
      return false;
    }
    const REVIVE = this.#state === "failed";
    this.#dropNegotiation();
    if (newPeer) {
      this.#remoteId = null;
    }
    if (REVIVE) {
      this.#failure = null;
      this.#signalingEnabled = true;
      if (!this.#everOpened) {
        this.#openedWaiter = Room.deferred();
      }
    }
    this.#setState(this.#everOpened ? "interrupted" : "connecting", { reason, forced: true });
    this.#armDeadline(this.#everOpened ? this.#reconnectTimeoutMs : this.#timeoutMs, true);
    if (this.#signaler) {
      this.#startPairing();
    } else {
      this.#rebuildSignaling();
    }
    return true;
  };
  #close = (reason = "closed") => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#signalingEnabled = false;
    this.#signal?.removeEventListener("abort", this.#onAbort);
    this.#clearDeadline();
    this.#stopPairing();
    this.#dropNegotiation();
    this.#closeSignaling();
    this.#controller.abort();
    this.#identity.release();
    this.#claim?.resolve();
    if (!this.#everOpened) {
      this.#openedWaiter.reject(Object.assign(new Error("room closed: " + reason), { code: reason }));
    }
    this.#setState("closed", { reason });
    this.#channels.close();
    this.#listeners.clear();
  };
  #onAbort = () => {
    this.#close("aborted");
  };
  #createNegotiation(number, initiator) {
    const PC = new globalThis.RTCPeerConnection(this.#rtcConfig);
    const NEG = {
      serial: number,
      initiator,
      pc: PC,
      channels: {},
      pendingIce: [],
      outgoingIce: [],
      remoteSet: false,
      opened: false,
      timer: 0,
      graceTimer: 0,
      iceTimer: 0
    };
    this.#current = NEG;
    PC.onicecandidate = (event) => this.#queueCandidate(NEG, event.candidate);
    PC.onconnectionstatechange = PC.oniceconnectionstatechange = () => this.#watchConnection(NEG);
    PC.ondatachannel = (event) => this.#bindChannel(NEG, event.channel);
    if (initiator) {
      this.#bindChannel(NEG, PC.createDataChannel("inputs", { ordered: false, maxRetransmits: 0 }));
      this.#bindChannel(NEG, PC.createDataChannel("control", { ordered: true }));
      this.#bindChannel(NEG, PC.createDataChannel("app", { ordered: true }));
    }
    NEG.timer = setTimeout(() => this.#lose(NEG, "connect-timeout"), this.#peerTimeoutMs);
    return NEG;
  }
  #bindChannel(neg, channel) {
    if (neg !== this.#current || !CHANNEL_LABELS.includes(channel.label) || neg.channels[channel.label]) {
      channel.close();
      return;
    }
    neg.channels[channel.label] = channel;
    channel.onopen = () => this.#maybeOpen(neg);
    channel.onclose = () => this.#lose(neg, "datachannel-close");
    channel.onerror = (event) => {
      if (channel.readyState === "open") {
        this.#reportError("channel-error", event?.error ?? event);
      }
    };
    this.#maybeOpen(neg);
  }
  #maybeOpen(neg) {
    if (neg !== this.#current || neg.opened || CHANNEL_LABELS.some((label) => neg.channels[label]?.readyState !== "open")) {
      return;
    }
    neg.opened = true;
    clearTimeout(neg.timer);
    this.#channels.attach(neg.channels);
    this.#everOpened = true;
    this.#generation++;
    this.#mismatchKey = "";
    this.#clearDeadline();
    this.#stopPairing();
    this.#startWatch();
    this.#openedWaiter.resolve();
    this.#setState("open", { reconnect: this.#generation > 1 });
  }
  #watchConnection(neg) {
    if (this.#closed || neg !== this.#current) {
      return;
    }
    const CONNECTION = neg.pc.connectionState;
    const ICE = neg.pc.iceConnectionState;
    if (CONNECTION === "failed" || CONNECTION === "closed" || ICE === "failed") {
      this.#lose(neg, "rtc-" + (CONNECTION === "closed" ? "closed" : "failed"));
    } else if (CONNECTION === "disconnected" || ICE === "disconnected") {
      if (neg.opened) {
        this.#setState("interrupted", { reason: "rtc-disconnected" });
      }
      if (!neg.graceTimer) {
        neg.graceTimer = setTimeout(() => {
          neg.graceTimer = 0;
          if (neg === this.#current && ["disconnected", "failed", "closed"].includes(neg.pc.connectionState)) {
            this.#lose(neg, "rtc-disconnected");
          }
        }, this.#disconnectGraceMs);
      }
    } else {
      clearTimeout(neg.graceTimer);
      neg.graceTimer = 0;
      if (neg.opened && this.#state === "interrupted") {
        this.#setState("open", { reconnect: true, healed: true });
      }
    }
  }
  #queueCandidate(neg, candidate) {
    if (neg !== this.#current) {
      return;
    }
    if (candidate) {
      if (neg.outgoingIce.length < ICE_BUFFER_LIMIT) {
        neg.outgoingIce.push(candidate.toJSON());
      }
      clearTimeout(neg.iceTimer);
      neg.iceTimer = setTimeout(() => this.#flushCandidates(neg), ICE_BATCH_MS);
    } else {
      this.#flushCandidates(neg);
    }
  }
  #flushCandidates(neg) {
    clearTimeout(neg.iceTimer);
    if (neg !== this.#current || !this.#remoteId) {
      return;
    }
    while (neg.outgoingIce.length) {
      this.#publish(this.#remoteId, {
        type: "ice",
        serial: neg.serial,
        candidates: neg.outgoingIce.splice(0, ICE_BATCH_LIMIT)
      });
    }
  }
  async #addCandidates(neg, candidates) {
    for (const CANDIDATE of candidates) {
      if (neg !== this.#current) {
        return;
      }
      try {
        await neg.pc.addIceCandidate(CANDIDATE);
      } catch (error) {
        if (neg === this.#current) {
          this.#reportError("ice-candidate", error);
        }
      }
    }
  }
  async #settleRemote(neg, remote) {
    await neg.pc.setRemoteDescription({ type: remote.type, sdp: remote.sdp });
    if (neg !== this.#current) {
      return false;
    }
    neg.remoteSet = true;
    await this.#addCandidates(neg, neg.pendingIce.splice(0));
    return neg === this.#current;
  }
  #failNegotiation(neg, error) {
    if (neg === this.#current) {
      this.#reportError("negotiation", error);
      this.#lose(neg, "negotiation-error");
    }
  }
  #mismatchOf(message) {
    if (typeof message.version !== "string" || !Number.isSafeInteger(message.protocol)) {
      return void 0;
    }
    if (message.protocol !== PROTOCOL_VERSION) {
      return { kind: "protocol", local: PROTOCOL_VERSION, remote: message.protocol };
    }
    return message.version === this.#version ? null : { kind: "version", local: this.#version, remote: message.version };
  }
  #reportMismatch(peerId, mismatch) {
    const KEY2 = `${peerId}:${mismatch.kind}:${mismatch.remote}`;
    if (this.#mismatchKey !== KEY2) {
      this.#mismatchKey = KEY2;
      this.#emit("version-mismatch", { peerId, ...mismatch });
    }
  }
  #onSignal = (envelope) => {
    const { from: FROM, to: TO, message: MESSAGE } = envelope ?? {};
    if (this.#closed || !this.#signalingEnabled || FROM === this.#self || TO !== "*" && TO !== this.#self) {
      return;
    }
    if (MESSAGE === null || typeof MESSAGE !== "object" || typeof FROM !== "string") {
      return;
    }
    this.#chain = this.#chain.then(() => this.#handleSignal(FROM, MESSAGE)).catch((error) => this.#reportError("signal", error));
  };
  #handleSignal(from, message) {
    if (this.#closed || !this.#signalingEnabled) {
      return void 0;
    }
    switch (message.type) {
      case "presence":
        return this.#onPresence(from, message);
      case "discover":
        return this.#onDiscover(from, message);
      case "offer":
        return this.#onOffer(from, message);
      case "answer":
        return this.#onAnswer(from, message);
      case "ice":
        return this.#onIce(from, message);
      default:
        return void 0;
    }
  }
  #onPresence(from, message) {
    if (this.#host) {
      this.#collided = this.#collided || !!this.#claim;
      return;
    }
    if (this.#current || this.#remoteId && from !== this.#remoteId) {
      return;
    }
    const MISMATCH = this.#mismatchOf(message);
    if (MISMATCH) {
      this.#reportMismatch(from, MISMATCH);
      this.#fail("version-mismatch");
    }
  }
  async #onDiscover(from, message) {
    if (!this.#host || this.#claim) {
      return;
    }
    const MISMATCH = this.#mismatchOf(message);
    if (MISMATCH === void 0) {
      return;
    }
    if (MISMATCH) {
      this.#reportMismatch(from, MISMATCH);
      this.#publish(from, { type: "presence", ...this.#hello });
      return;
    }
    if (this.#remoteId && from !== this.#remoteId) {
      return;
    }
    if (this.#current) {
      const DEAD = message.acceptedFrom === this.#self && message.accepted >= this.#current.serial;
      if (!DEAD) {
        return;
      }
      this.#lose(this.#current, "peer-restarted", { resume: false });
    }
    this.#remoteId = from;
    const NEG = this.#createNegotiation(++this.#serialCounter, true);
    try {
      await NEG.pc.setLocalDescription(await NEG.pc.createOffer());
      if (NEG !== this.#current) {
        return;
      }
      const SENT = await this.#publish(from, {
        type: "offer",
        ...this.#hello,
        serial: NEG.serial,
        sessionId: this.#sessionId,
        description: NEG.pc.localDescription.toJSON()
      });
      if (!SENT && NEG === this.#current) {
        this.#lose(NEG, "signal-error");
      }
    } catch (error) {
      this.#failNegotiation(NEG, error);
    }
  }
  async #onOffer(from, message) {
    if (this.#host || this.#remoteId && from !== this.#remoteId) {
      return;
    }
    const MISMATCH = this.#mismatchOf(message);
    if (MISMATCH === void 0 || !Room.isSerial(message.serial) || !SESSION_ID.test(message.sessionId ?? "")) {
      return;
    }
    if (MISMATCH) {
      this.#reportMismatch(from, MISMATCH);
      this.#fail("version-mismatch");
      return;
    }
    if (!Room.description(message.description, "offer")) {
      return;
    }
    if (this.#lastOffer.peer === from && message.serial <= this.#lastOffer.serial) {
      return;
    }
    if (this.#current) {
      this.#lose(this.#current, "peer-restarted", { resume: false });
    }
    this.#remoteId = from;
    this.#lastOffer = { peer: from, serial: message.serial };
    this.#sessionId = message.sessionId;
    this.#stopPairing();
    const NEG = this.#createNegotiation(message.serial, false);
    NEG.pendingIce.push(...this.#earlyIce.get(`${from}:${message.serial}`) ?? []);
    this.#earlyIce.clear();
    try {
      if (!await this.#settleRemote(NEG, message.description)) {
        return;
      }
      await NEG.pc.setLocalDescription(await NEG.pc.createAnswer());
      if (NEG !== this.#current) {
        return;
      }
      const SENT = await this.#publish(from, {
        type: "answer",
        serial: NEG.serial,
        description: NEG.pc.localDescription.toJSON()
      });
      if (!SENT && NEG === this.#current) {
        this.#lose(NEG, "signal-error");
      }
    } catch (error) {
      this.#failNegotiation(NEG, error);
    }
  }
  async #onAnswer(from, message) {
    const NEG = this.#current;
    if (!this.#host || !NEG?.initiator || from !== this.#remoteId || message.serial !== NEG.serial || NEG.remoteSet) {
      return;
    }
    if (!Room.description(message.description, "answer")) {
      return;
    }
    try {
      await this.#settleRemote(NEG, message.description);
    } catch (error) {
      this.#failNegotiation(NEG, error);
    }
  }
  async #onIce(from, message) {
    const CANDIDATES = message.candidates;
    if (!Room.isSerial(message.serial) || !Array.isArray(CANDIDATES) || CANDIDATES.length > ICE_BATCH_LIMIT) {
      return;
    }
    const NEG = this.#current;
    if (NEG && from === this.#remoteId && message.serial === NEG.serial) {
      if (NEG.remoteSet) {
        await this.#addCandidates(NEG, CANDIDATES);
      } else if (NEG.pendingIce.length + CANDIDATES.length <= ICE_BUFFER_LIMIT) {
        NEG.pendingIce.push(...CANDIDATES);
      }
      return;
    }
    const NEWER = this.#lastOffer.peer !== from || message.serial > this.#lastOffer.serial;
    const KEY2 = `${from}:${message.serial}`;
    if (!this.#host && NEWER && !(this.#remoteId && from !== this.#remoteId) && (this.#earlyIce.has(KEY2) || this.#earlyIce.size < 8)) {
      const KEPT = this.#earlyIce.get(KEY2) ?? [];
      if (KEPT.length + CANDIDATES.length <= ICE_BUFFER_LIMIT) {
        this.#earlyIce.set(KEY2, [...KEPT, ...CANDIDATES]);
      }
    }
  }
  #subscribe = (listener) => {
    if (typeof listener !== "function") {
      throw new TypeError("room subscriber");
    }
    if (this.#closed) {
      return () => {
      };
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #subscribeStatus = (listener) => this.#channels.transport.subscribeStatus(listener);
};

// modules/transport/invite-link.js
var LIFETIME_MS = 3e5;
var GROUP_LIFETIME_MS = 12e4;
var CLOCK_SKEW_MS = 6e4;
var KEY = /^[a-zA-Z0-9_.-]{1,48}$/;
var MAP_ID = /^[a-zA-Z0-9_.-]{1,24}$/;
var VERSION2 = /^[a-zA-Z0-9_.+-]{1,64}$/;
var InviteLink = class _InviteLink {
  static fail(code = "invalid") {
    throw Object.assign(new Error("Invite link: " + code), { code });
  }
  static page(url) {
    let page;
    try {
      page = new URL(url);
    } catch {
      _InviteLink.fail();
    }
    if (!["https:", "http:"].includes(page.protocol) || page.username || page.password) {
      _InviteLink.fail();
    }
    return page;
  }
  static validate({ playerCount, gameCode, mode, map, version }) {
    if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 8 || ![gameCode, mode].every((value) => typeof value === "string" && KEY.test(value)) || map !== void 0 && (typeof map !== "string" || !MAP_ID.test(map)) || typeof version !== "string" || !VERSION2.test(version)) {
      _InviteLink.fail();
    }
  }
  static issue({ url, gameCode, version, mode = "default", map, playerCount = 2 }) {
    const PAGE = _InviteLink.page(url);
    _InviteLink.validate({ playerCount, gameCode, mode, map, version });
    const NONCE = NOSTR_TO_HEX(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    const EXPIRY = Date.now() + _InviteLink.lifetime(playerCount);
    const FIELDS = [gameCode, version, mode, map, EXPIRY, NONCE];
    if (playerCount > 2) {
      FIELDS.push(playerCount);
    }
    PAGE.search = "";
    PAGE.hash = "invite=" + FIELDS.join("~");
    return _InviteLink.parse(PAGE, gameCode, version, "host");
  }
  static read({ url, gameCode, version }) {
    const PAGE = _InviteLink.page(url);
    if (!/^#invite(?:=|$)/.test(PAGE.hash)) {
      return null;
    }
    return _InviteLink.parse(PAGE, gameCode, version, "join");
  }
  static parse(page, gameCode, version, role) {
    const FIELDS = page.hash.slice("#invite=".length).split("~");
    const [GAME, BUILD, MODE, MAP, EXPIRY, NONCE, COUNT] = FIELDS;
    if (FIELDS.length !== 6 && !(FIELDS.length === 7 && /^[3-8]$/.test(COUNT)) || GAME !== gameCode || !KEY.test(GAME) || !VERSION2.test(BUILD) || !KEY.test(MODE) || MAP && !MAP_ID.test(MAP) || !/^\d{13}$/.test(EXPIRY) || !/^[0-9a-f]{32}$/.test(NONCE)) {
      _InviteLink.fail();
    }
    if (BUILD !== version) {
      _InviteLink.fail("version");
    }
    const EXPIRES_AT = Number(EXPIRY);
    const PLAYER_COUNT = COUNT === void 0 ? 2 : Number(COUNT);
    _InviteLink.remaining(EXPIRES_AT, PLAYER_COUNT);
    return Object.freeze({
      url: page.href,
      gameCode,
      version,
      mode: MODE,
      map: MAP || void 0,
      role,
      playerCount: PLAYER_COUNT,
      expiresAt: EXPIRES_AT,
      matchId: NONCE
    });
  }
  static lifetime(playerCount) {
    return playerCount > 2 ? GROUP_LIFETIME_MS : LIFETIME_MS;
  }
  static remaining(expiresAt, playerCount) {
    const LIMIT = _InviteLink.lifetime(playerCount);
    const LEFT = expiresAt - Date.now();
    if (!Number.isSafeInteger(LEFT) || LEFT > LIMIT + CLOCK_SKEW_MS) {
      _InviteLink.fail();
    }
    if (LEFT <= 0) {
      _InviteLink.fail("expired");
    }
    return Math.min(LEFT, LIMIT);
  }
  static async connect({ invite, signal, roomOptions }) {
    signal?.throwIfAborted();
    const {
      gameCode: GAME,
      version: BUILD,
      mode: MODE,
      map: MAP,
      matchId: NONCE,
      role: ROLE,
      expiresAt: EXPIRY,
      playerCount: COUNT = 2
    } = invite;
    const ROOM_KEY = ["invite", NONCE, GAME, MODE, MAP].join(":");
    const NAMESPACE = COUNT === 2 && GAME.length <= 24 && MODE.length <= 24 ? ROOM_KEY : "invite:" + NOSTR_TO_HEX(
      await NOSTR_HASH(NOSTR_ENCODER.encode([ROOM_KEY, BUILD, COUNT].join(":")), globalThis.crypto)
    );
    signal?.throwIfAborted();
    const LEFT = _InviteLink.remaining(EXPIRY, COUNT);
    const OPTIONS = {
      ...roomOptions,
      role: ROLE,
      namespace: NAMESPACE,
      room: String(parseInt(NONCE.slice(0, 8), 16) % 1e4).padStart(4, "0"),
      signal
    };
    const ROOM = COUNT > 2 ? await createNostrGroupRoom({ ...OPTIONS, playerCount: COUNT, timeoutMs: LEFT }) : await createNostrRoom({
      ...OPTIONS,
      version: BUILD,
      collisionCheckMs: 0,
      timeoutMs: LEFT
    });
    return { room: ROOM, matchId: NONCE };
  }
  static async share({ invite, title, text, clipboardOnly = false }) {
    _InviteLink.remaining(invite.expiresAt, invite.playerCount);
    const NAV = globalThis.navigator;
    if (!clipboardOnly && NAV?.share) {
      try {
        await NAV.share({ title, text, url: invite.url });
        return "shared";
      } catch (error) {
        if (error.name === "AbortError") {
          return "cancelled";
        }
      }
    }
    try {
      if (NAV?.clipboard?.writeText) {
        await NAV.clipboard.writeText(invite.url);
        return "copied";
      }
    } catch {
    }
    return "manual";
  }
};
var CREATE_INVITE_LINK = InviteLink.issue;
var READ_INVITE_LINK = InviteLink.read;
var CONNECT_INVITE = InviteLink.connect;
var SHARE_INVITE = InviteLink.share;

// modules/transport/invite-session.js
var InviteSession = class {
  #view;
  #key;
  #game;
  #version;
  #options;
  #ready;
  #error;
  #status;
  #invite;
  #listeners;
  #attempt;
  #sharing = false;
  #suspended = false;
  #expiry;
  #retry;
  #delay = 500;
  constructor({
    gameCode,
    version,
    scope = "default",
    view = globalThis.window,
    roomOptions,
    onReady,
    onError,
    onStatus
  }) {
    InviteLink.validate({ gameCode, version, mode: "default", playerCount: 2 });
    if (!view?.document || typeof onReady !== "function" || typeof onError !== "function" || onStatus !== void 0 && typeof onStatus !== "function") {
      throw new TypeError("Invalid invite session");
    }
    this.#view = view;
    this.#game = gameCode;
    this.#version = version;
    this.#key = JSON.stringify(["gamekit.invite", view.location.pathname, gameCode, scope]);
    this.#options = roomOptions;
    this.#ready = onReady;
    this.#error = onError;
    this.#status = onStatus;
  }
  // Persist only a validated fragment, never the destination or a live room.
  #remember(invite) {
    try {
      if (invite) {
        this.#view.sessionStorage.setItem(
          this.#key,
          JSON.stringify({ role: invite.role, hash: new URL(invite.url).hash })
        );
      } else {
        this.#view.sessionStorage.removeItem(this.#key);
      }
    } catch {
    }
  }
  /** Consume a saved wait on initial load only. Explicit links use readInviteLink. */
  restore(url) {
    if (this.#invite) {
      return null;
    }
    let saved;
    try {
      saved = JSON.parse(this.#view.sessionStorage.getItem(this.#key));
    } catch {
      this.#remember(null);
    }
    if (!saved) {
      return null;
    }
    this.#remember(null);
    const PAGE = InviteLink.page(url);
    if (PAGE.hash || !["host", "join"].includes(saved.role) || typeof saved.hash !== "string" || !saved.hash.startsWith("#invite=")) {
      return null;
    }
    PAGE.search = "";
    PAGE.hash = saved.hash;
    return InviteLink.parse(PAGE, this.#game, this.#version, saved.role);
  }
  /** Begin waiting. Call share() in the same gesture if issuing a link. */
  begin(invite) {
    if (this.#invite) {
      throw new Error("An invitation is already pending");
    }
    if (!["host", "join"].includes(invite?.role)) {
      InviteLink.fail();
    }
    const PAGE = InviteLink.page(invite.url);
    const PENDING = InviteLink.parse(PAGE, this.#game, this.#version, invite.role);
    this.#invite = PENDING;
    this.#remember(PENDING);
    const SIGNAL = (this.#listeners = new AbortController()).signal;
    const VIEW = this.#view;
    VIEW.document.addEventListener("visibilitychange", this.#sync, { signal: SIGNAL });
    VIEW.document.addEventListener("freeze", this.#suspend, { signal: SIGNAL });
    VIEW.document.addEventListener("resume", this.#resume, { signal: SIGNAL });
    VIEW.addEventListener("pagehide", this.#suspend, { signal: SIGNAL });
    VIEW.addEventListener("pageshow", this.#resume, { signal: SIGNAL });
    VIEW.addEventListener("online", this.#sync, { signal: SIGNAL });
    VIEW.addEventListener("offline", this.#sync, { signal: SIGNAL });
    this.#deadline();
    queueMicrotask(this.#sync);
  }
  #deadline = () => {
    if (!this.#invite) {
      return;
    }
    const LEFT = this.#invite.expiresAt - Date.now();
    if (LEFT > 0) {
      this.#expiry = setTimeout(this.#deadline, LEFT);
    } else {
      this.#fail(Object.assign(new Error("Invite expired"), { code: "expired" }));
    }
  };
  #suspend = () => {
    this.#suspended = true;
    this.#sync();
  };
  #resume = () => {
    this.#suspended = false;
    this.#sync();
  };
  #stopAttempt() {
    const ATTEMPT = this.#attempt;
    this.#attempt = null;
    ATTEMPT?.abort();
  }
  #sync = () => {
    const INVITE = this.#invite;
    if (!INVITE) {
      return;
    }
    if (Date.now() >= INVITE.expiresAt) {
      return this.#deadline();
    }
    const OFFLINE = this.#view.navigator.onLine === false;
    if (this.#suspended || this.#view.document.hidden || this.#sharing || OFFLINE) {
      clearTimeout(this.#retry);
      this.#retry = void 0;
      this.#stopAttempt();
      if (OFFLINE) {
        this.#status?.("offline");
      }
      return;
    }
    if (this.#attempt || this.#retry !== void 0) {
      return;
    }
    const ATTEMPT = new AbortController();
    this.#attempt = ATTEMPT;
    this.#status?.("waiting");
    this.#connect(INVITE, ATTEMPT);
  };
  async #connect(invite, attempt) {
    let match;
    try {
      match = await InviteLink.connect({ invite, signal: attempt.signal, roomOptions: this.#options });
      const ROOM = match.room;
      if (this.#attempt !== attempt) {
        ROOM.close();
        return;
      }
      if (invite.playerCount === 2) {
        const UNSUBSCRIBE = ROOM.subscribe((event) => {
          if (this.#attempt === attempt && event.type === "attempt-failed") {
            ROOM.reconnect({ newPeer: true, reason: "invite-return" });
          }
        });
        try {
          await ROOM.opened;
        } finally {
          UNSUBSCRIBE();
        }
      }
    } catch (error) {
      if (this.#attempt !== attempt) {
        return;
      }
      if (["invalid", "expired", "version", "version-mismatch", "incompatible"].includes(error.code) || error instanceof TypeError || error instanceof RangeError) {
        this.#fail(error);
      } else {
        this.retry();
      }
      return;
    }
    this.#sync();
    if (this.#attempt !== attempt) {
      match.room.close();
      return;
    }
    try {
      this.#ready(match, attempt.signal);
    } catch (error) {
      match.room.close();
      if (this.#attempt === attempt) {
        this.#fail(error);
      }
    }
  }
  /** Retry a dropped room during game-specific pre-start negotiation. */
  retry() {
    if (!this.#attempt) {
      return;
    }
    this.#stopAttempt();
    this.#retry = setTimeout(() => {
      this.#retry = void 0;
      this.#sync();
    }, this.#delay);
    this.#delay = Math.min(4e3, this.#delay * 2);
    this.#status?.("retrying");
  }
  async share({ title, text, clipboardOnly = false } = {}) {
    const INVITE = this.#invite;
    if (this.#sharing) {
      return "cancelled";
    }
    if (INVITE?.role !== "host") {
      InviteLink.fail();
    }
    const NATIVE = !clipboardOnly && !!globalThis.navigator?.share;
    if (NATIVE) {
      this.#sharing = true;
      this.#sync();
    }
    try {
      return await InviteLink.share({ invite: INVITE, title, text, clipboardOnly });
    } finally {
      if (NATIVE && this.#invite === INVITE) {
        this.#sharing = false;
        this.#sync();
      }
    }
  }
  #fail(error) {
    this.cancel();
    this.#error(error);
  }
  #clear() {
    if (!this.#invite) {
      return;
    }
    this.#invite = null;
    this.#listeners.abort();
    this.#remember(null);
    clearTimeout(this.#expiry);
    clearTimeout(this.#retry);
    this.#retry = void 0;
    this.#delay = 500;
    this.#sharing = this.#suspended = false;
  }
  /** Release the established room to the game without aborting its signal. */
  complete() {
    this.#clear();
    this.#attempt = null;
  }
  /** Cancel the pending wait. Safe after handoff. */
  cancel() {
    this.#clear();
    this.#stopAttempt();
  }
};

// modules/transport/matchmaking.js
var Matchmaking = class _Matchmaking {
  /** Read the same queue without joining it or exposing a player profile. */
  static async checkOneToOneQueue({
    url,
    gameCode,
    version,
    mode = DEFAULT_MODE,
    fetchImpl = globalThis.fetch,
    signal,
    timeoutMs = 5e3
  }) {
    const ENDPOINT2 = new URL(url);
    if (!["ws:", "wss:"].includes(ENDPOINT2.protocol) || ENDPOINT2.username || ENDPOINT2.password || typeof fetchImpl !== "function" || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) {
      throw new TypeError("Invalid matchmaking queue probe");
    }
    ENDPOINT2.protocol = ENDPOINT2.protocol === "wss:" ? "https:" : "http:";
    ENDPOINT2.pathname = ENDPOINT2.pathname.replace(/\/$/u, "") + "/status";
    ENDPOINT2.search = new URLSearchParams({ gameCode, version, mode }).toString();
    ENDPOINT2.hash = "";
    signal?.throwIfAborted();
    const TIMEOUT = AbortSignal.timeout(timeoutMs);
    try {
      const RESPONSE = await fetchImpl(ENDPOINT2.href, {
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, TIMEOUT]) : TIMEOUT
      });
      if (RESPONSE.ok) {
        const { waiting: WAITING } = await RESPONSE.json();
        signal?.throwIfAborted();
        if (typeof WAITING === "boolean") {
          return WAITING ? "waiting" : "empty";
        }
      }
    } catch {
    }
    signal?.throwIfAborted();
    return "unknown";
  }
  // Matchmaking only assigns an invite. The existing room owns signaling and WebRTC.
  static findOneToOneRoom(options, ...args) {
    return new MatchmakingRequest().open(options, ...args);
  }
  static async connectOneToOneMatch(options) {
    const { matchId: MATCH_ID, ...INVITE } = await _Matchmaking.findOneToOneRoom(options);
    const ROOM = await createNostrRoom({
      ...options.roomOptions,
      ...INVITE,
      signal: options.signal
    });
    return { matchId: MATCH_ID, room: ROOM };
  }
};
var CHECK_ONE_TO_ONE_QUEUE = Matchmaking.checkOneToOneQueue;
var FIND_ONE_TO_ONE_ROOM = Matchmaking.findOneToOneRoom;
var CONNECT_ONE_TO_ONE_MATCH = Matchmaking.connectOneToOneMatch;
var DEFAULT_MODE = "default";
var MatchmakingRequest = class {
  #url;
  #gameCode;
  #version;
  #mode;
  #webSocketImpl;
  #signal;
  #waitTimeoutMs;
  #onQueued;
  open({
    url,
    gameCode,
    version,
    mode = DEFAULT_MODE,
    WebSocketImpl: webSocketImpl = globalThis.WebSocket,
    signal,
    waitTimeoutMs = 1e5,
    onQueued
  }) {
    const OWNER = this;
    this.#url = url;
    this.#gameCode = gameCode;
    this.#version = version;
    this.#mode = mode;
    this.#webSocketImpl = webSocketImpl;
    this.#signal = signal;
    this.#waitTimeoutMs = waitTimeoutMs;
    this.#onQueued = onQueued;
    return new Promise((resolve, reject) => {
      if (this.#signal?.aborted) {
        reject(Object.assign(new Error("Matchmaking cancelled"), { code: "cancelled" }));
        return;
      }
      const SOCKET = new this.#webSocketImpl(this.#url);
      let assignment;
      let closed = false;
      const TIMER = setTimeout(() => stop("client-timeout"), this.#waitTimeoutMs);
      function send(frame) {
        try {
          SOCKET.send(JSON.stringify(frame));
        } catch {
          stop("connection-closed");
        }
      }
      function stop(reason, result) {
        if (closed) {
          return;
        }
        closed = true;
        clearTimeout(TIMER);
        OWNER.#signal?.removeEventListener("abort", abort);
        if (result) {
          resolve(result);
        } else {
          reject(Object.assign(new Error(`Matchmaking ended: ${reason}`), { code: reason }));
        }
        if (SOCKET.readyState < 2) {
          SOCKET.close();
        }
      }
      function abort() {
        if (SOCKET.readyState === 1) {
          send({ type: "cancel" });
        }
        stop("cancelled");
      }
      this.#signal?.addEventListener("abort", abort, { once: true });
      SOCKET.addEventListener(
        "open",
        () => send({ type: "join", gameCode: this.#gameCode, version: this.#version, mode: this.#mode })
      );
      SOCKET.addEventListener("error", () => stop("unavailable"));
      SOCKET.addEventListener("close", () => stop("connection-closed"));
      SOCKET.addEventListener("message", (event) => {
        if (closed || typeof event.data !== "string" || event.data.length > 2048) {
          return;
        }
        let frame;
        try {
          frame = JSON.parse(event.data);
        } catch {
          stop("invalid-response");
          return;
        }
        if (frame?.type === "queued" && !assignment) {
          try {
            (0, this.#onQueued)?.();
          } catch {
          }
        } else if (frame?.type === "matched" && !assignment && typeof frame.matchId === "string" && frame.matchId.length > 0 && typeof frame.roomCode === "string" && /^[0-9]{4}$/.test(frame.roomCode) && typeof frame.namespace === "string" && frame.namespace === `${this.#gameCode}:match:${frame.matchId}` && ["host", "join"].includes(frame.role)) {
          assignment = {
            matchId: frame.matchId,
            namespace: frame.namespace,
            room: frame.roomCode,
            role: frame.role,
            version: this.#version
          };
          send({ type: "accept", matchId: frame.matchId });
        } else if (frame?.type === "start" && assignment && frame.matchId === assignment.matchId) {
          stop(null, assignment);
        } else if (frame?.type === "ended") {
          stop(frame.reason);
        } else {
          stop("invalid-response");
        }
      });
    });
  }
};

// modules/transport/group-matchmaking.js
var GroupInvite = class {
  static resolve({ capacity, playerCount, room }) {
    INTEGER(capacity, "capacity", 2, 8);
    const SIZES = capacity - 1;
    if (room !== void 0) {
      if (playerCount !== void 0 || typeof room !== "string" || !/^\d{4}$/.test(room)) {
        throw new TypeError("Expected only a four-digit group code");
      }
      return { role: "join", room, playerCount: 1 + Math.ceil((Number(room) + 1) * SIZES / 1e4) };
    }
    INTEGER(playerCount, "playerCount", 2, capacity);
    const FIRST = Math.floor(1e4 * (playerCount - 2) / SIZES);
    const WIDTH = Math.floor(1e4 * (playerCount - 1) / SIZES) - FIRST;
    const SAMPLE = new Uint16Array(1);
    do {
      globalThis.crypto.getRandomValues(SAMPLE);
    } while (SAMPLE[0] >= 65536 - 65536 % WIDTH);
    return { role: "host", room: String(FIRST + SAMPLE[0] % WIDTH).padStart(4, "0"), playerCount };
  }
};
var GROUP_INVITE = GroupInvite.resolve;
async function findGroupRoom(...args) {
  return new GroupRequest().open(...args);
}
var GroupRequest = class {
  #socket;
  #signal;
  #gameCode;
  #observer;
  #resolve;
  #reject;
  #timer;
  #waiting;
  #soloTicket;
  #assignment;
  #closed = false;
  open({
    url,
    gameCode,
    version,
    mode = "default",
    signal,
    onWaiting,
    WebSocketImpl: webSocketImpl = globalThis.WebSocket,
    waitTimeoutMs = 1e5
  }) {
    INTEGER(waitTimeoutMs, "waitTimeoutMs", 1, 2147483647);
    this.#gameCode = gameCode;
    this.#signal = signal;
    this.#observer = onWaiting;
    return new Promise((resolve, reject) => {
      this.#resolve = resolve;
      this.#reject = reject;
      if (signal?.aborted) {
        this.#stop("cancelled");
        return;
      }
      this.#socket = new webSocketImpl(url);
      this.#timer = setTimeout(() => this.#stop("client-timeout"), waitTimeoutMs);
      signal?.addEventListener("abort", this.#abort, { once: true });
      this.#socket.addEventListener("open", () => this.#send({ type: "join", gameCode, version, mode }));
      this.#socket.addEventListener("message", this.#receive);
      this.#socket.addEventListener("error", () => this.#stop("unavailable"));
      this.#socket.addEventListener("close", () => this.#stop("connection-closed"));
    });
  }
  #abort = () => {
    if (this.#socket.readyState === 1) {
      this.#send({ type: "cancel" });
    }
    this.#stop("cancelled");
  };
  #stop(reason, result) {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#signal?.removeEventListener("abort", this.#abort);
    if (this.#socket?.readyState < 2) {
      this.#socket.close();
    }
    if (reason) {
      this.#reject(Object.assign(new Error("Matchmaking ended: " + reason), { code: reason }));
    } else {
      this.#resolve(result);
    }
  }
  #send(packet) {
    if (this.#closed) {
      return false;
    }
    try {
      this.#socket.send(JSON.stringify(packet));
      return true;
    } catch {
      this.#stop("connection-closed");
      return false;
    }
  }
  #notify(value) {
    try {
      (0, this.#observer)?.(value);
    } catch {
    }
  }
  #queue(frame) {
    const { count: COUNT, capacity: CAPACITY, leader: LEADER, canFill: CAN_FILL, ticket: TICKET } = frame;
    if (!Number.isInteger(COUNT) || COUNT < 1 || COUNT >= CAPACITY || typeof LEADER !== "boolean" || typeof CAN_FILL !== "boolean" || CAN_FILL && !LEADER || typeof TICKET !== "string" || !TICKET) {
      this.#stop("invalid-response");
      return;
    }
    this.#assignment = null;
    this.#soloTicket = null;
    this.#waiting = frame;
    this.#notify({
      count: COUNT,
      capacity: CAPACITY,
      leader: LEADER,
      canFill: CAN_FILL,
      fill: () => {
        if (this.#closed || !CAN_FILL || this.#waiting !== frame) {
          return false;
        }
        this.#waiting = null;
        if (COUNT === 1) {
          this.#soloTicket = TICKET;
        }
        return this.#send({ type: "fill", ticket: TICKET });
      }
    });
  }
  #match(frame) {
    const {
      matchId: ID,
      namespace: NAMESPACE,
      roomCode: ROOM,
      role: ROLE,
      playerCount: PLAYERS,
      capacity: CAPACITY,
      countdownMs: COUNTDOWN
    } = frame;
    if (typeof ID !== "string" || !ID || NAMESPACE !== this.#gameCode + ":group:" + ID || typeof ROOM !== "string" || !/^\d{4}$/.test(ROOM) || !["host", "join"].includes(ROLE) || !Number.isInteger(PLAYERS) || PLAYERS < 2 || PLAYERS > CAPACITY || !Number.isSafeInteger(COUNTDOWN) || COUNTDOWN < 0 || COUNTDOWN > 2147483647) {
      this.#stop("invalid-response");
      return;
    }
    this.#waiting = null;
    this.#soloTicket = null;
    this.#assignment = {
      matchId: ID,
      namespace: NAMESPACE,
      room: ROOM,
      role: ROLE,
      playerCount: PLAYERS,
      capacity: CAPACITY,
      countdownMs: COUNTDOWN
    };
    this.#notify(null);
    this.#send({ type: "accept", matchId: ID });
  }
  #receive = ({ data }) => {
    if (this.#closed) {
      return;
    }
    let frame;
    try {
      frame = typeof data === "string" && data.length <= 2048 && JSON.parse(data);
    } catch {
      this.#stop("invalid-response");
      return;
    }
    if (frame?.type === "ended" && typeof frame.reason === "string" && frame.reason) {
      this.#stop(frame.reason);
    } else if (frame?.type === "solo" && this.#soloTicket && frame.ticket === this.#soloTicket) {
      this.#notify(null);
      this.#stop(null, null);
    } else if (frame?.type === "start" && this.#assignment && frame.matchId === this.#assignment.matchId) {
      this.#stop(null, this.#assignment);
    } else if (!Number.isInteger(frame?.capacity) || frame.capacity < 2 || frame.capacity > 8) {
      this.#stop("invalid-response");
    } else if (frame.type === "waiting") {
      this.#queue(frame);
    } else if (frame.type === "matched") {
      this.#match(frame);
    } else {
      this.#stop("invalid-response");
    }
  };
};

// modules/transport/multiplayer-lobby.js
var ENDPOINT = "wss://bloom-matchmaking.byh-playground.workers.dev/matchmaking";
var QUEUE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
var FEEDBACK = {
  expired: "초대 시간이 지났어요. 새 링크로 다시 시도하세요.",
  version: "게임 버전이 달라요. 모두 새로고침해 주세요.",
  invalid: "초대 링크가 올바르지 않아요. 링크를 다시 확인하세요.",
  incompatible: "이 초대는 현재 게임의 모드, 맵 또는 인원과 맞지 않아요.",
  timeout: "상대와 연결하지 못했어요. 다시 시도하세요.",
  "client-timeout": "대기 시간이 지났어요. 다시 매칭해 주세요."
};
var STYLE = `
[data-lobby-state] { font: 600 15px/1.4 system-ui,sans-serif; color: var(--lobby-ink, #eef5ff); background:var(--lobby-surface, #152238); border-radius:18px; padding:14px; max-width:480px; box-sizing:border-box; margin-inline:auto; }
[data-lobby-state] [hidden] { display:none!important }
[data-lobby-state] [data-lobby-row] { display:flex; flex-wrap:wrap; gap:10px }
[data-lobby-state] button { flex:1 1 112px; display:flex; align-items:center; justify-content:center; gap:7px; border:1px solid #ffffff45; color:inherit; background:#ffffff0e; border-radius:12px; padding:8px; min-height:56px; cursor:pointer; font:inherit; white-space:nowrap; touch-action:manipulation }
[data-lobby-state] button:hover { filter:brightness(1.13); border-color:currentColor }
[data-lobby-state] button:active { transform: translateY(1px) }
[data-lobby-state] button:focus-visible, [data-lobby-link]:focus-visible { outline:3px solid #ffd983; outline-offset:2px }
[data-lobby-state] button:is([data-lobby-action="invite"],[data-lobby-action="share"]) { color:var(--lobby-accent-ink,#0b2a32); background:var(--lobby-accent,#71e4c6) }
[data-lobby-state] svg { width:20px; height:20px; flex:none }
[data-lobby-state] [data-lobby-status] { display:block; text-align:center; font-size:14px; margin:0 0 12px; overflow-wrap:anywhere; word-break:keep-all }
[data-lobby-state="error"] [data-lobby-status] { color:#ffce94 }
[data-lobby-state] [data-lobby-link] { display:block; width:100%; font:400 16px/1.35 system-ui,sans-serif; border-radius:8px; background:#060d1d70; color:inherit; border:1px solid #ffffff40; padding:10px; box-sizing:border-box; margin:0 0 10px; user-select:text }
[data-lobby-state] [data-lobby-time] { display:block; text-align:center; font-variant-numeric:tabular-nums; margin-bottom:10px }
[data-lobby-state] [data-lobby-action="cancel"] { width:100%; margin-top:10px; font-size:14px }
`;
var LobbyPanel = class {
  #root;
  #status;
  #idle;
  #sharing;
  #link;
  #timer;
  #cancel;
  constructor(element, action) {
    const ROOT = element.ownerDocument.createElement("section");
    this.#root = ROOT;
    ROOT.setAttribute("aria-label", "온라인 플레이");
    ROOT.innerHTML = `<style>${STYLE}</style>
        <div data-lobby-status role="status" aria-live="polite"></div>
        <div data-lobby-row>
            <button type="button" data-lobby-action="invite"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M19 7v6m-3-3h6"/></svg>친구 초대</button>
            <button type="button" data-lobby-action="public"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20"/></svg>공개 매칭</button>
        </div>
        <div data-lobby-share>
            <span data-lobby-time></span>
            <input data-lobby-link type="text" aria-label="친구 초대 링크" readonly>
            <div data-lobby-row>
                <button type="button" data-lobby-action="share">다시 공유</button>
                <button type="button" data-lobby-action="copy">링크 복사</button>
            </div>
        </div>
        <button type="button" data-lobby-action="cancel">취소</button>`;
    this.#status = ROOT.querySelector("[data-lobby-status]");
    this.#idle = ROOT.querySelector("[data-lobby-row]");
    this.#sharing = ROOT.querySelector("[data-lobby-share]");
    this.#link = ROOT.querySelector("[data-lobby-link]");
    this.#timer = ROOT.querySelector("[data-lobby-time]");
    this.#cancel = ROOT.querySelector('[data-lobby-action="cancel"]');
    this.#link.onclick = () => this.select();
    ROOT.onclick = (event) => {
      const BUTTON = event.target.closest("button[data-lobby-action]");
      if (BUTTON && !BUTTON.closest("[hidden]")) {
        action(BUTTON.dataset.lobbyAction);
      }
    };
    element.append(ROOT);
  }
  show(state, message, url = "") {
    this.#root.dataset.lobbyState = state;
    this.#idle.hidden = state !== "idle" && state !== "error";
    this.#sharing.hidden = state !== "inviting";
    this.#cancel.hidden = !this.#idle.hidden || state === "connected";
    this.#link.value = url;
    this.status(message);
  }
  status(message) {
    this.#status.textContent = message;
  }
  countdown(seconds) {
    this.#timer.textContent = "초대 만료까지 " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }
  select() {
    this.#link.focus();
    this.#link.select();
  }
  remove() {
    this.#root.remove();
  }
};
var MultiplayerLobby = class _MultiplayerLobby {
  static mount(options) {
    const LOBBY = new _MultiplayerLobby(options);
    return Object.freeze({ dispose: LOBBY.dispose, cancel: LOBBY.cancel });
  }
  #game;
  #roomOptions;
  #url;
  #endpoint;
  #panel;
  #onMatch;
  #onError;
  #request;
  #invite;
  #session;
  #clock;
  #view;
  #handedOff = false;
  #disposed = false;
  constructor({
    element,
    gameCode,
    version,
    mode = "default",
    map,
    playerCount = 2,
    matchmakingUrl,
    roomOptions,
    url = globalThis.location.href,
    onMatch,
    onError
  }) {
    InviteLink.validate({ gameCode, version, mode, map, playerCount });
    if (!element?.ownerDocument || typeof onMatch !== "function" || onError !== void 0 && typeof onError !== "function" || !QUEUE_KEY.test(gameCode) || !QUEUE_KEY.test(mode) || map !== void 0 && version.length + 1 + map.length > 64) {
      throw new TypeError("Invalid multiplayer lobby options");
    }
    this.#game = { gameCode, version, mode, map, playerCount };
    this.#url = url;
    this.#endpoint = matchmakingUrl ?? (playerCount === 2 ? ENDPOINT : ENDPOINT + "/group");
    this.#roomOptions = roomOptions;
    this.#onMatch = onMatch;
    this.#onError = onError;
    this.#panel = new LobbyPanel(element, this.#action);
    this.#view = element.ownerDocument.defaultView;
    this.#session = new InviteSession({
      view: this.#view,
      gameCode,
      version,
      roomOptions,
      scope: JSON.stringify([mode, map, playerCount]),
      onReady: (match) => this.#handoff(match),
      onError: (error) => this.#error(error),
      onStatus: (state) => {
        if (state === "offline") {
          this.#panel.status("인터넷에 연결되면 같은 방에 다시 접속해요.");
        }
        if (state === "retrying") {
          this.#panel.status("친구의 방에 다시 연결하고 있어요.");
        }
        if (state === "waiting") {
          this.#panel.status("모두 게임 화면에 돌아오면 시작해요.");
        }
      }
    });
    this.cancel();
    this.#view.addEventListener("hashchange", this.#hashChange);
    this.#incoming(url, true);
  }
  #hashChange = (event) => this.#incoming(event.newURL);
  #incoming(url, initial = false) {
    const GAME = this.#game;
    try {
      const HASH = new URL(url).hash;
      const FROM_LINK = /^#invite(?:=|$)/.test(HASH);
      if (!FROM_LINK && (!initial || HASH)) {
        return;
      }
      const { location: LOCATION, history: HISTORY } = this.#view;
      if (FROM_LINK && LOCATION.hash === HASH) {
        HISTORY.replaceState(HISTORY.state, "", LOCATION.href.split("#")[0]);
      }
      if (this.#request || this.#handedOff || this.#disposed) {
        return;
      }
      const INVITE = FROM_LINK ? READ_INVITE_LINK({ url, ...GAME }) : this.#session.restore(url);
      if (INVITE) {
        if (INVITE.mode !== GAME.mode || INVITE.map !== GAME.map || INVITE.playerCount !== GAME.playerCount) {
          throw Object.assign(new Error("Incompatible invite"), { code: "incompatible" });
        }
        this.#begin(INVITE);
      }
    } catch (error) {
      this.#error(error);
    }
  }
  #action = (action) => {
    if (this.#disposed) {
      return;
    }
    if (action === "cancel") {
      this.cancel();
    } else if (action === "copy" || action === "share") {
      this.#share(action === "copy");
    } else if (!this.#request) {
      if (action === "public") {
        this.#begin(null);
        return;
      }
      try {
        const INVITE = CREATE_INVITE_LINK({ ...this.#game, url: this.#url });
        this.#begin(INVITE);
        this.#share(false);
      } catch (error) {
        this.#error(error);
      }
    }
  };
  async #share(clipboardOnly) {
    const INVITE = this.#invite;
    if (!INVITE) {
      return;
    }
    try {
      const RESULT = await this.#session.share({ clipboardOnly });
      if (this.#invite !== INVITE) {
        return;
      }
      this.#panel.status(
        {
          shared: "모두 게임 화면에 돌아오면 시작해요.",
          copied: "링크를 복사했어요. 친구에게 보내세요.",
          manual: "아래 링크를 선택해 친구에게 보내세요.",
          cancelled: "공유를 취소했어요. 초대 링크는 아직 유효해요."
        }[RESULT]
      );
      if (RESULT === "manual") {
        this.#panel.select();
      }
    } catch (error) {
      if (this.#invite === INVITE) {
        this.#error(error);
      }
    }
  }
  #begin(invite) {
    const REQUEST = new AbortController();
    this.#request = REQUEST;
    this.#invite = invite;
    if (invite?.role === "host") {
      this.#panel.show("inviting", "친구를 기다리고 있어요.", invite.url);
    } else if (invite) {
      this.#panel.show("joining", "친구의 방에 입장하고 있어요.");
    } else {
      this.#panel.show("matching", "함께할 상대를 찾고 있어요.");
    }
    if (invite) {
      const COUNTDOWN = () => {
        const LEFT = Math.ceil((invite.expiresAt - Date.now()) / 1e3);
        if (this.#request !== REQUEST) {
          return;
        }
        if (LEFT > 0) {
          this.#panel.countdown(LEFT);
        }
      };
      this.#clock = setInterval(COUNTDOWN, 1e3);
      COUNTDOWN();
      this.#session.begin(invite);
    } else {
      this.#connect(REQUEST);
    }
  }
  async #publicMatch(signal) {
    const { playerCount: COUNT, gameCode: GAME, version: VERSION3, mode: MODE, map: MAP } = this.#game;
    const OPTIONS = {
      url: this.#endpoint,
      gameCode: GAME,
      mode: MODE,
      version: MAP === void 0 ? VERSION3 : VERSION3 + "~" + MAP,
      signal
    };
    if (COUNT === 2) {
      return CONNECT_ONE_TO_ONE_MATCH({ ...OPTIONS, roomOptions: this.#roomOptions });
    }
    const ASSIGNMENT = await findGroupRoom({
      ...OPTIONS,
      onWaiting: (waiting) => {
        if (waiting && !signal.aborted) {
          this.#panel.status("참가자를 기다리고 있어요. " + waiting.count + " / " + COUNT);
        }
      }
    });
    if (ASSIGNMENT?.playerCount !== COUNT) {
      throw Object.assign(new Error("Unexpected group size"), { code: "incompatible" });
    }
    const ROOM = await createNostrGroupRoom({ ...this.#roomOptions, ...ASSIGNMENT, signal });
    return { room: ROOM, matchId: ASSIGNMENT.matchId };
  }
  async #connect(request) {
    const SIGNAL = request.signal;
    try {
      const MATCH = await this.#publicMatch(SIGNAL);
      if (this.#game.playerCount === 2) {
        await MATCH.room.opened;
      }
      if (this.#request !== request) {
        MATCH.room.close();
        return;
      }
      this.#handoff(MATCH);
    } catch (error) {
      if (this.#request === request) {
        this.#error(error);
      }
    }
  }
  #handoff(match) {
    this.#reset(true);
    this.#handedOff = true;
    this.#panel.show("connected", "연결됐어요.");
    try {
      this.#onMatch({ ...match, ...this.#game });
    } catch (error) {
      match.room.close();
      this.#error(error);
    }
  }
  #reset(handedOff = false) {
    if (handedOff) {
      this.#session.complete();
    } else {
      this.#session.cancel();
    }
    clearInterval(this.#clock);
    const REQUEST = this.#request;
    this.#request = null;
    this.#invite = null;
    return REQUEST;
  }
  #error(error) {
    this.#handedOff = false;
    const EXPIRED2 = this.#invite && Date.now() >= this.#invite.expiresAt;
    this.#reset()?.abort();
    const CODE = EXPIRED2 ? "expired" : error?.code;
    this.#panel.show(
      "error",
      Object.hasOwn(FEEDBACK, CODE) ? FEEDBACK[CODE] : "연결하지 못했어요. 잠시 후 다시 시도하세요."
    );
    this.#onError?.(error);
  }
  cancel = () => {
    if (!this.#disposed) {
      this.#reset()?.abort();
      this.#handedOff = false;
      this.#panel.show("idle", this.#game.playerCount + "인 온라인 플레이");
    }
  };
  dispose = () => {
    if (!this.#disposed) {
      this.#disposed = true;
      this.#view.removeEventListener("hashchange", this.#hashChange);
      this.#reset()?.abort();
      this.#panel.remove();
    }
  };
};
var MOUNT_MULTIPLAYER_LOBBY = MultiplayerLobby.mount;

// modules/transport/local-signaler.js
var LOCAL_BUSES = /* @__PURE__ */ new Map();
var HEX32 = /^[0-9a-f]{64}$/;
async function createLocalSignaler(...args) {
  return new LocalSignaler().open(...args);
}
var LocalSignaler = class {
  #room;
  #signal;
  #identity;
  #key;
  #id;
  #listeners;
  #closed;
  async open({ room, namespace = "rollback-netcode", onStatus = () => {
  }, signal, identity } = {}) {
    this.#room = room;
    this.#signal = signal;
    this.#identity = identity;
    if (this.#signal?.aborted) {
      throw new Error("Local signaler aborted");
    }
    if (typeof this.#room !== "string" || !/^\d{4}$/.test(this.#room)) {
      throw new TypeError("room must contain exactly four ASCII digits");
    }
    if (typeof namespace !== "string" || namespace.trim().length === 0) {
      throw new TypeError("namespace must be a nonempty string");
    }
    if (this.#identity && (!HEX32.test(this.#identity.id) || typeof this.#identity.close !== "function")) {
      throw new TypeError("Local signaler identity capability");
    }
    this.#key = `${namespace}\0${this.#room}`;
    this.#id = this.#identity?.id ?? NOSTR_TO_HEX(globalThis.crypto.getRandomValues(new Uint8Array(32)));
    this.#listeners = /* @__PURE__ */ new Set();
    this.#closed = false;
    const MEMBER = { id: this.#id, deliver: null };
    let members = LOCAL_BUSES.get(this.#key);
    if (!members) {
      members = /* @__PURE__ */ new Map();
      LOCAL_BUSES.set(this.#key, members);
    }
    if (members.has(this.#id)) {
      throw new Error("Local signaler identity is already connected to this room");
    }
    members.set(this.#id, MEMBER);
    MEMBER.deliver = (envelope) => {
      if (this.#closed) {
        return;
      }
      for (const LISTENER of [...this.#listeners]) {
        try {
          LISTENER(envelope);
        } catch (error) {
          onStatus({
            type: "signaler",
            transport: "local",
            status: "error",
            message: String(error?.message ?? error)
          });
        }
      }
    };
    this.#signal?.addEventListener("abort", this.#close, { once: true });
    onStatus({ type: "signaler", transport: "local", status: "connected" });
    return {
      id: this.#id,
      room: this.#room,
      send: this.#send,
      subscribe: this.#subscribe,
      close: this.#close
    };
  }
  #close = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#signal?.removeEventListener("abort", this.#close);
    const CURRENT = LOCAL_BUSES.get(this.#key);
    CURRENT?.delete(this.#id);
    if (CURRENT?.size === 0) {
      LOCAL_BUSES.delete(this.#key);
    }
    this.#listeners.clear();
    this.#identity?.close();
  };
  #send = async (to, message) => {
    if (this.#closed) {
      throw new Error("Local signaler closed");
    }
    if (to !== "*" && !HEX32.test(to)) {
      throw new TypeError("Local recipient must be a lowercase public key or *");
    }
    const COPY = JSON.parse(JSON.stringify(message));
    for (const [PEER_ID, PEER] of LOCAL_BUSES.get(this.#key) ?? []) {
      if (PEER_ID !== this.#id && (to === "*" || to === PEER_ID)) {
        queueMicrotask(() => PEER.deliver({ from: this.#id, to, message: JSON.parse(JSON.stringify(COPY)) }));
      }
    }
  };
  #subscribe = (listener) => {
    if (this.#closed) {
      throw new Error("Local signaler closed");
    }
    if (typeof listener !== "function") {
      throw new TypeError("Signaling subscriber must be a function");
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
};

// modules/save/index.js
var SaveRules = class {
  static record(data, schema, revision) {
    return { ...data, schema, revision };
  }
  static data(record) {
    const COPY = { ...record };
    delete COPY.schema;
    delete COPY.revision;
    return COPY;
  }
  static integer(value) {
    return Number.isSafeInteger(value) && value >= 0;
  }
};
var SaveError = class extends Error {
  constructor(kind, message, cause) {
    super(message, cause === void 0 ? void 0 : { cause });
    this.name = "SaveError";
    this.kind = kind;
  }
};
function createSave(...args) {
  return new Save().open(...args);
}
var Save = class {
  #adapter;
  #key;
  #version;
  #create;
  #validate;
  #migrate;
  #listeners;
  #channel;
  #pending;
  #closed;
  #save;
  open({ adapter, key, version, create, validate, migrate = {} } = {}) {
    this.#adapter = adapter;
    this.#key = key;
    this.#version = version;
    this.#create = create;
    this.#validate = validate;
    this.#migrate = migrate;
    if (!this.#adapter || typeof this.#adapter.transact !== "function") {
      throw new TypeError("save adapter must provide transact");
    }
    if (typeof this.#key !== "string" || this.#key === "") {
      throw new TypeError("save key must be a non-empty string");
    }
    if (!Number.isSafeInteger(this.#version) || this.#version < 1) {
      throw new RangeError("save version must be a positive integer");
    }
    if (typeof this.#create !== "function" || typeof this.#validate !== "function") {
      throw new TypeError("save create and validate must be functions");
    }
    this.#listeners = /* @__PURE__ */ new Set();
    this.#channel = null;
    this.#pending = Promise.resolve();
    this.#closed = false;
    if (this.#adapter.channelName && typeof BroadcastChannel !== "undefined") {
      this.#channel = new BroadcastChannel(`${this.#adapter.channelName}:${this.#key}`);
      this.#channel.onmessage = (event) => {
        const REVISION = event.data?.revision;
        if (SaveRules.integer(REVISION) && this.#save.revision !== null && REVISION > this.#save.revision) {
          for (const LISTENER of this.#listeners) {
            LISTENER({ revision: REVISION });
          }
        }
      };
    }
    this.#save = {
      /** 마지막으로 읽거나 저장한 데이터. 직접 고치지 말고 update로 바꿉니다. */
      data: null,
      revision: null,
      /** 읽지 못한 저장을 만나면 true. 원본을 덮어쓰지 않도록 update를 거부합니다. */
      locked: false,
      /** 저장소에서 다시 읽습니다. 없으면 create로 만들고, 낮은 schema는 이관해 저장합니다. */
      load: this.#load,
      /**
       * 현재 데이터의 복사본을 고쳐 저장합니다. mutate가 false를 반환하면 저장하지 않습니다.
       * 저장소의 revision이 마지막으로 읽은 것과 다르면 아무것도 쓰지 않고 conflict를 던집니다.
       */
      update: this.#update,
      /**
       * 저장된 레코드를 버리고 `create()`로 새로 만들어 저장합니다. 읽지 못한 저장도 덮어쓰고 잠금을 풉니다.
       * 되돌릴 수 없으므로 게임이 사용자 확인을 받은 뒤에만 부릅니다. 다른 탭이 알도록 revision은 이어서 올립니다.
       */
      reset: this.#reset,
      /** 다른 탭이 이 레코드를 저장하면 `{revision}`으로 부릅니다. 해제 함수를 반환합니다. */
      onExternalChange: this.#onExternalChange,
      dispose: this.#dispose
    };
    return this.#save;
  }
  #read(stored) {
    if (stored instanceof SaveError) {
      throw stored;
    }
    if (stored === void 0) {
      const CREATED = (0, this.#create)();
      (0, this.#validate)(CREATED);
      return { record: SaveRules.record(CREATED, this.#version, 0), write: true };
    }
    if (!stored || typeof stored !== "object" || !SaveRules.integer(stored.schema) || !SaveRules.integer(stored.revision)) {
      throw new SaveError("unreadable", "saved record has no schema or revision");
    }
    if (stored.schema > this.#version) {
      throw new SaveError("unreadable", `saved schema ${stored.schema} is newer than ${this.#version}`);
    }
    let data = SaveRules.data(stored);
    for (let schema = stored.schema; schema < this.#version; schema++) {
      if (typeof this.#migrate[schema] !== "function") {
        throw new SaveError("unreadable", `no migration from schema ${schema}`);
      }
      try {
        data = this.#migrate[schema](data);
      } catch (error) {
        throw new SaveError("unreadable", `saved record failed migration from schema ${schema}`, error);
      }
    }
    try {
      (0, this.#validate)(data);
    } catch (error) {
      throw new SaveError("unreadable", "saved record failed validation", error);
    }
    const MIGRATED = stored.schema !== this.#version;
    return { record: SaveRules.record(data, this.#version, stored.revision + (MIGRATED ? 1 : 0)), write: MIGRATED };
  }
  #queue(operation) {
    const RUN = this.#pending.then(() => {
      if (this.#closed) {
        throw new SaveError("closed", "save is closed");
      }
      return operation();
    });
    this.#pending = RUN.catch(() => {
    });
    return RUN;
  }
  #commit(record, written) {
    this.#save.data = SaveRules.data(record);
    this.#save.revision = record.revision;
    if (written) {
      this.#channel?.postMessage({ revision: record.revision });
    }
    return this.#save.data;
  }
  #load = () => {
    return this.#queue(async () => {
      let written = false, record;
      try {
        record = await this.#adapter.transact(this.#key, (stored) => {
          const RESULT = this.#read(stored);
          written = RESULT.write;
          return { value: RESULT.record, write: RESULT.write };
        });
      } catch (error) {
        if (error instanceof SaveError && error.kind === "unreadable") {
          this.#save.locked = true;
        }
        throw error;
      }
      this.#save.locked = false;
      return this.#commit(record, written);
    });
  };
  #update = (mutate) => {
    return this.#queue(async () => {
      if (this.#save.locked) {
        throw new SaveError("unreadable", "saved record is unreadable and preserved");
      }
      if (this.#save.revision === null) {
        throw new Error("load before update");
      }
      let written = false;
      const UPDATED = await this.#adapter.transact(this.#key, (stored) => {
        if (stored instanceof SaveError) {
          throw stored;
        }
        if (!stored || stored.revision !== this.#save.revision || stored.schema !== this.#version) {
          throw new SaveError("conflict", "saved record changed elsewhere");
        }
        const NEXT = structuredClone(SaveRules.data(stored));
        if (mutate(NEXT) === false) {
          return { value: stored, write: false };
        }
        (0, this.#validate)(NEXT);
        written = true;
        return { value: SaveRules.record(NEXT, this.#version, stored.revision + 1), write: true };
      });
      return this.#commit(UPDATED, written);
    });
  };
  #reset = () => {
    return this.#queue(async () => {
      const CREATED = (0, this.#create)();
      (0, this.#validate)(CREATED);
      const RECORD_RESET = await this.#adapter.transact(this.#key, (stored) => ({
        value: SaveRules.record(
          CREATED,
          this.#version,
          SaveRules.integer(stored?.revision) ? stored.revision + 1 : 0
        ),
        write: true
      }));
      this.#save.locked = false;
      return this.#commit(RECORD_RESET, true);
    });
  };
  #onExternalChange = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #dispose = () => {
    this.#closed = true;
    this.#listeners.clear();
    this.#channel?.close();
    this.#channel = null;
    this.#adapter.close?.();
  };
};
function memoryAdapter(...args) {
  return new MemoryAdapter().open(...args);
}
var MemoryAdapter = class {
  #records;
  open(records = {}) {
    this.#records = new Map(Object.entries(structuredClone(records)));
    return {
      channelName: null,
      transact: this.#transact
    };
  }
  #transact = async (key, body) => {
    const { value: VALUE, write: WRITE } = body(structuredClone(this.#records.get(key)));
    if (WRITE) {
      this.#records.set(key, structuredClone(VALUE));
    }
    return structuredClone(VALUE);
  };
};

// modules/transport/room-resume-identity.js
var RoomResumeIdentityRules = class _RoomResumeIdentityRules {
  static scopeNamespace(namespace, fixedGroup = false) {
    if (typeof namespace !== "string" || !namespace.trim() || typeof fixedGroup !== "boolean") {
      throw new TypeError("resume namespace");
    }
    return fixedGroup ? namespace + ":fixed-v1" : namespace;
  }
  static unreadable(error) {
    return error instanceof SaveError && error.kind === "unreadable";
  }
  static identitySave({ adapter, key }, { namespace, room }) {
    return {
      adapter,
      key: key ?? `bloom-gamekit:dynamic-v2:${namespace}:${room}`,
      version: 1,
      create: () => ({ identity: null }),
      validate(data) {
        const VALUE = data?.identity;
        if (VALUE === null) {
          return;
        }
        if (!VALUE || typeof VALUE !== "object" || VALUE.namespace !== namespace || VALUE.room !== room || !HEX322.test(VALUE.id) || !HEX322.test(VALUE.secret) || !Number.isSafeInteger(VALUE.createdAt) || !Number.isSafeInteger(VALUE.expiresAt) || VALUE.expiresAt - VALUE.createdAt > DAY_MS || VALUE.sessionId !== null && (typeof VALUE.sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(VALUE.sessionId)) || !Array.isArray(VALUE.players) || VALUE.players.length > 5 || VALUE.players.some((id) => !HEX322.test(id)) || new Set(VALUE.players).size !== VALUE.players.length || VALUE.fixedHostId !== void 0 && (!VALUE.players.includes(VALUE.fixedHostId) || typeof VALUE.fixedArmed !== "boolean") || !Number.isSafeInteger(VALUE.epoch) || VALUE.epoch < 0 || VALUE.epoch > 65534 || VALUE.coordinatorId !== null && !VALUE.players.includes(VALUE.coordinatorId)) {
          throw new TypeError("resume identity record");
        }
      }
    };
  }
  static resumeOptions({ key, lifetimeMs = 8 * 60 * 60 * 1e3, reset = false } = {}) {
    INTEGER(lifetimeMs, "resume lifetimeMs", 1e3, DAY_MS);
    if (key !== void 0 && (typeof key !== "string" || !key.length || key.length > 512)) {
      throw new TypeError("resume storage key");
    }
    if (typeof reset !== "boolean") {
      throw new TypeError("resume reset");
    }
    return { lifetimeMs, reset };
  }
  /** Discards the stored room identity, readable or not. */
  static async resetRoomResume(resume, { namespace, room, fixedGroup = false }) {
    _RoomResumeIdentityRules.resumeOptions(resume);
    const RECORD = createResumeRecord(
      _RoomResumeIdentityRules.identitySave(resume, {
        namespace: _RoomResumeIdentityRules.scopeNamespace(namespace, fixedGroup),
        room
      })
    );
    try {
      await RECORD.open(true);
    } finally {
      RECORD.release();
    }
  }
};
var RESET_ROOM_RESUME = RoomResumeIdentityRules.resetRoomResume;
var ROOM_RESUME_NAMESPACE = RoomResumeIdentityRules.scopeNamespace;
var HEX322 = /^[0-9a-f]{64}$/;
var DAY_MS = 24 * 60 * 60 * 1e3;
var INVALID = "invalid resume record; explicitly reset for a fresh room";
var EXPIRED = "resume record expired; explicitly reset for a fresh room";
var UNAVAILABLE = "resume storage unavailable";
function createResumeRecord(options, ...args) {
  return new ResumeRecord().open(options, ...args);
}
var ResumeRecord = class {
  #options;
  #save;
  #pending;
  #released;
  open(options) {
    this.#options = options;
    this.#save = null;
    this.#pending = Promise.resolve();
    this.#released = false;
    return {
      /** Reads the record, or discards whatever is stored (readable or not) when `reset` is true. */
      open: this.#open,
      /** Applies a synchronous `mutate` after every earlier write. */
      write: this.#write,
      release: this.#release
    };
  }
  #settle() {
    if (!this.#released) {
      return;
    }
    const LAST = this.#pending;
    LAST.then(() => {
      if (this.#pending === LAST && this.#save) {
        this.#save.dispose();
        this.#save = null;
      }
    });
  }
  #run(operation) {
    const RESULT = this.#pending.then(operation);
    this.#pending = RESULT.then(
      () => {
      },
      () => {
      }
    );
    this.#settle();
    return RESULT;
  }
  #open = (reset) => this.#run(() => {
    this.#save ??= createSave(this.#options);
    return reset ? this.#save.reset() : this.#save.load();
  });
  #write = (mutate) => this.#run(async () => {
    if (!this.#save) {
      this.#save = createSave(this.#options);
      await this.#save.load();
    }
    return this.#save.update(mutate);
  });
  #release = () => {
    this.#released = true;
    this.#settle();
  };
};
async function createRoomResumeIdentity(resume, options1, ...args) {
  return new RoomResumeIdentity().open(resume, options1, ...args);
}
var RoomResumeIdentity = class {
  #onWriteFailure;
  #record;
  #secret;
  #forgotten;
  #closed;
  #id;
  #recordValue;
  #metadata;
  async open(resume, { namespace, room, onWriteFailure }) {
    const OWNER = this;
    this.#onWriteFailure = onWriteFailure;
    const { lifetimeMs: LIFETIME_MS2, reset: RESET } = RoomResumeIdentityRules.resumeOptions(resume);
    if (typeof this.#onWriteFailure !== "function") {
      throw new TypeError("resume onWriteFailure");
    }
    this.#record = createResumeRecord(RoomResumeIdentityRules.identitySave(resume, { namespace, room }));
    let saved;
    this.#forgotten = false;
    this.#closed = false;
    try {
      try {
        ({ identity: saved } = await this.#record.open(RESET));
      } catch (error) {
        throw RoomResumeIdentityRules.unreadable(error) ? new Error(INVALID, { cause: error }) : error;
      }
      const NOW = Date.now();
      if (saved) {
        if (saved.expiresAt <= NOW) {
          throw new Error(EXPIRED);
        }
        this.#secret = NOSTR_FROM_HEX(saved.secret);
        const SCALAR = NOSTR_BYTES_TO_NUMBER(this.#secret);
        if (saved.createdAt > NOW || SCALAR <= 0n || SCALAR >= NOSTR_ORDER || NOSTR_TO_HEX(NOSTR_PUBLIC_KEY(this.#secret)) !== saved.id) {
          throw new Error(INVALID);
        }
      } else {
        this.#secret = new Uint8Array(32);
        let valid = false;
        for (let attempt = 0; attempt < 16; attempt++) {
          globalThis.crypto.getRandomValues(this.#secret);
          const VALUE = NOSTR_BYTES_TO_NUMBER(this.#secret);
          if (VALUE > 0n && VALUE < NOSTR_ORDER) {
            valid = true;
            break;
          }
        }
        if (!valid) {
          throw new Error("resume identity generation failed");
        }
        const FRESH = {
          namespace,
          room,
          id: NOSTR_TO_HEX(NOSTR_PUBLIC_KEY(this.#secret)),
          secret: NOSTR_TO_HEX(this.#secret),
          createdAt: NOW,
          expiresAt: NOW + LIFETIME_MS2,
          sessionId: null,
          coordinatorId: null,
          epoch: 0,
          players: []
        };
        try {
          await this.#record.write((draft) => {
            draft.identity = FRESH;
          });
        } catch (error) {
          throw new Error(UNAVAILABLE, { cause: error });
        }
        saved = FRESH;
      }
    } catch (error) {
      this.#secret?.fill(0);
      this.#record.release();
      throw error;
    }
    this.#id = saved.id;
    this.#recordValue = saved;
    this.#metadata = saved.sessionId === null ? null : {
      sessionId: saved.sessionId,
      coordinatorId: saved.coordinatorId,
      epoch: saved.epoch,
      players: [...saved.players],
      fixedHostId: saved.fixedHostId,
      fixedArmed: saved.fixedArmed
    };
    return {
      metadata: this.#metadata,
      identity: {
        id: this.#id,
        sign(hash, auxiliary, cryptoImpl) {
          if (OWNER.#closed) {
            throw new Error("resume identity closed");
          }
          return NOSTR_SIGN(hash, OWNER.#secret, auxiliary, cryptoImpl);
        },
        close: this.#close
      },
      update: this.#update,
      forget: this.#forget
    };
  }
  #close = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#secret.fill(0);
    this.#recordValue = null;
    this.#record.release();
  };
  #persist(value) {
    return this.#record.write((draft) => {
      draft.identity = value;
    }).then(() => true).catch((error) => {
      this.#close();
      (0, this.#onWriteFailure)(error);
      return false;
    });
  }
  #update = (value) => {
    if (!this.#forgotten && !this.#closed) {
      this.#recordValue = {
        ...this.#recordValue,
        ...value,
        players: [...value.players]
      };
      return this.#persist(this.#recordValue);
    }
    return Promise.resolve(false);
  };
  #forget = () => {
    this.#forgotten = true;
    return this.#persist(null);
  };
};

// modules/transport/fixed-group-barrier.js
var FixedGroupBarrier = class {
  constructor({ count, self: self2, host = null, resumed = null, send, connect, commit, start, fail }) {
    this.count = count;
    this.self = self2;
    this.host = resumed?.fixedHostId ?? host;
    this.players = resumed?.players ?? null;
    this.phase = resumed ? "recovering" : "forming";
    this.ready = /* @__PURE__ */ new Set();
    this.committed = /* @__PURE__ */ new Set();
    this.armed = /* @__PURE__ */ new Set();
    this.released = /* @__PURE__ */ new Set();
    this.send = send;
    this.connect = connect;
    this.commit = commit;
    this.start = start;
    this.fail = fail;
  }
  setHost(host) {
    if (this.host && this.host !== host) {
      throw new Error("fixed group initial host changed");
    }
    this.host = host;
  }
  get committedRoster() {
    return this.phase === "forming" || this.phase === "preparing" ? null : this.players;
  }
  connected(links) {
    return this.players && this.players.every((id) => id === this.self || links.has(id));
  }
  matches(players) {
    return !!this.players && this.players.join("\n") === players?.join("\n");
  }
  pulse(links) {
    if (this.phase === "forming" && this.host === this.self && links.size === this.count - 1) {
      this.players = Object.freeze([this.self, ...links.keys()].sort());
      this.phase = "preparing";
      this.connect(this.players);
    }
    if (this.phase === "preparing") {
      if (this.host === this.self) {
        this.send("*", "fixed-prepare", this.players);
      }
      if (this.connected(links)) {
        if (this.host === this.self) {
          this.ready.add(this.self);
        } else {
          this.send(this.host, "fixed-ready", this.players);
        }
      }
      if (this.host === this.self && this.ready.size === this.count && this.connected(links)) {
        this.install();
      }
    } else if (this.phase === "committing" && this.host === this.self) {
      this.send("*", "fixed-commit", this.players);
    } else if (this.phase === "committed") {
      if (this.host === this.self) {
        this.send("*", "fixed-commit", this.players);
        if (this.committed.size === this.count && this.connected(links)) {
          this.arm();
        }
      } else {
        this.send(this.host, "fixed-committed", this.players);
      }
    } else if (this.phase === "arming" && this.host === this.self) {
      this.send("*", "fixed-arm", this.players);
    } else if (this.phase === "armed") {
      if (this.host === this.self) {
        this.send("*", "fixed-arm", this.players);
        if (this.armed.size === this.count && this.connected(links)) {
          this.phase = "releasing";
          this.released.add(this.self);
        }
      } else {
        this.send(this.host, "fixed-armed", this.players);
      }
    } else if (this.phase === "releasing" && this.host === this.self) {
      this.send("*", "fixed-release", this.players);
      if (this.released.size === this.count) {
        this.phase = "started";
        this.start();
      }
    }
  }
  receive(from, op, players, links) {
    if (op === "fixed-prepare" && from === this.host && this.host !== this.self && this.phase === "forming") {
      this.players = Object.freeze([...players]);
      this.phase = "preparing";
      this.connect(players);
    }
    if (!this.matches(players) || !players.includes(from)) {
      return;
    }
    if (op === "fixed-ready" && this.host === this.self && this.phase === "preparing" && links.has(from)) {
      this.ready.add(from);
    } else if (op === "fixed-commit" && from === this.host && this.phase === "preparing" && this.connected(links)) {
      this.install();
    } else if (op === "fixed-committed" && this.host === this.self && ["committing", "committed"].includes(this.phase)) {
      this.committed.add(from);
    } else if (op === "fixed-arm" && from === this.host && this.phase === "committed" && this.connected(links)) {
      this.arm();
    } else if (op === "fixed-arm" && from === this.host && this.phase === "armed") {
      this.send(this.host, "fixed-armed", this.players);
    } else if (op === "fixed-armed" && this.host === this.self && ["arming", "armed"].includes(this.phase)) {
      this.armed.add(from);
    } else if (op === "fixed-release" && from === this.host && this.phase === "armed") {
      this.phase = "started";
      this.send(this.host, "fixed-released", this.players);
      this.start();
    } else if (op === "fixed-release" && from === this.host && this.phase === "started") {
      this.send(this.host, "fixed-released", this.players);
    } else if (op === "fixed-released" && this.host === this.self && this.phase === "releasing") {
      this.released.add(from);
    }
  }
  install() {
    this.phase = "committing";
    this.commit(this.players, this.host, false).then((saved) => {
      if (!saved) {
        this.fail("fixed group roster persistence failed");
        return;
      }
      this.phase = "committed";
      this.committed.add(this.self);
    }).catch((error) => this.fail(error.message));
  }
  arm() {
    this.phase = "arming";
    this.commit(this.players, this.host, true).then((saved) => {
      if (!saved) {
        this.fail("fixed group arm persistence failed");
        return;
      }
      this.phase = "armed";
      this.armed.add(this.self);
    }).catch((error) => this.fail(error.message));
  }
  authorizeRecovery() {
    if (this.phase === "recovering") {
      this.phase = "started";
    }
  }
};

// modules/transport/dynamic-room.js
var DynamicRoom = class _DynamicRoom {
  static validId(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  }
  static randomId() {
    return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  static roster(value, maxPlayers) {
    if (!Array.isArray(value) || value.length < 1 || value.length > maxPlayers || value.some((id) => !_DynamicRoom.validId(id)) || new Set(value).size !== value.length) {
      throw new TypeError("dynamic room players");
    }
    return Object.freeze([...value].sort(COMPARE_IDS));
  }
};
var SIGNAL_TYPES = /* @__PURE__ */ new Set(["offer", "answer", "ice", "bye"]);
var PROBE_MAGIC = new Uint8Array([66, 77, 68, 89, 78, 80, 82, 49]);
var MAX_SIGNAL_BYTES = 128 * 1024;
var MAX_BACKLOG_BYTES = 2 * 1024 * 1024;
var DynamicTransportInbox = class {
  constructor(retain, overflow) {
    this.awaitingFirst = retain;
    this.overflow = overflow;
    this.handlers = /* @__PURE__ */ new Set();
    this.queue = [];
    this.bytes = 0;
  }
  push(bytes) {
    if (this.awaitingFirst && this.handlers.size === 0) {
      if (this.queue.length >= 32 || this.bytes + bytes.byteLength > MAX_BACKLOG_BYTES) {
        this.overflow();
        return;
      }
      this.queue.push(bytes.slice());
      this.bytes += bytes.byteLength;
      return;
    }
    for (const FN of [...this.handlers]) {
      FN(bytes);
    }
  }
  subscribe = (fn) => {
    if (typeof fn !== "function") {
      throw new TypeError("dynamic transport subscriber");
    }
    this.handlers.add(fn);
    if (this.awaitingFirst) {
      this.awaitingFirst = false;
      for (const BYTES2 of this.queue.splice(0)) {
        fn(BYTES2);
      }
      this.bytes = 0;
    }
    return () => this.handlers.delete(fn);
  };
};
async function createNostrDynamicRoom(...args) {
  return new NostrDynamicRoom().open(...args);
}
var NostrDynamicRoom = class {
  #fixed;
  #fixedMode;
  #fixedProbeUntil;
  #persistedResume;
  #role;
  #room;
  #maxPlayers;
  #maxPendingPeers;
  #peerTimeoutMs;
  #resumeProbeMs;
  #rtcConfig;
  #signal;
  #onStatus;
  #peerFactory;
  #expectedSessionId;
  #authorizeJoin;
  #resumeIdentity;
  #signalController;
  #initializationReject;
  #signaler;
  #self;
  #incarnation;
  #transports;
  #peerConnections;
  #listeners;
  #links;
  #generations;
  #candidates;
  #backlog;
  #publications;
  #resumed;
  #resumeTargets;
  #establishing;
  #incarnations;
  #resumeApproved;
  #resumeChecks;
  #resumePeerId;
  #players;
  #coordinatorId;
  #sessionId;
  #epoch;
  #meshPlayers;
  #meshUntil;
  #hasBeenAdmitted;
  #allowBranchReconnect;
  #disposed;
  #settled;
  #backlogBytes;
  #unsubscribe;
  #interval;
  #deadline;
  #invitation;
  #readyResolve;
  #readyReject;
  #ready;
  #capability;
  async open({
    role,
    room,
    namespace = "rollback-netcode",
    maxPlayers = 5,
    maxPendingPeers = 5,
    timeoutMs = 6e4,
    peerTimeoutMs = 2e4,
    retryMs = 1500,
    advertiseIntervalMs = 5e3,
    resume,
    fixedGroup = false,
    prepareFixedStart,
    resumeProbeMs = 1500,
    relays,
    rtcConfig,
    signal,
    onStatus = () => {
    },
    signalerFactory = createNostrSignaler,
    peerFactory = createWebRTCPeer,
    expectedSessionId,
    authorizeJoin = () => true
  } = {}) {
    const OWNER = this;
    this.#fixedMode = fixedGroup;
    this.#fixedProbeUntil = 0;
    this.#persistedResume = Promise.resolve(false);
    if (typeof fixedGroup !== "boolean" || fixedGroup && (!resume || maxPlayers < 2)) {
      throw new TypeError("fixed group requires 2-5 players and resume storage");
    }
    if (prepareFixedStart !== void 0 && (!fixedGroup || typeof prepareFixedStart !== "function")) {
      throw new TypeError("prepareFixedStart requires fixedGroup and a callback");
    }
    if (fixedGroup) {
      namespace = ROOM_RESUME_NAMESPACE(namespace, true);
    }
    this.#role = role;
    this.#room = room;
    this.#maxPlayers = maxPlayers;
    this.#maxPendingPeers = maxPendingPeers;
    this.#peerTimeoutMs = peerTimeoutMs;
    this.#resumeProbeMs = resumeProbeMs;
    this.#rtcConfig = rtcConfig;
    this.#signal = signal;
    this.#onStatus = onStatus;
    this.#peerFactory = peerFactory;
    this.#expectedSessionId = expectedSessionId;
    this.#authorizeJoin = authorizeJoin;
    if (!["host", "join"].includes(this.#role)) {
      throw new TypeError("dynamic room role");
    }
    INTEGER(this.#maxPlayers, "maxPlayers", 1, 5);
    INTEGER(this.#maxPendingPeers, "maxPendingPeers", 1, 5);
    INTEGER(timeoutMs, "timeoutMs", 1, 12e4);
    INTEGER(this.#peerTimeoutMs, "peerTimeoutMs", 1, 12e4);
    INTEGER(this.#resumeProbeMs, "resumeProbeMs", 10, 1e4);
    INTEGER(retryMs, "retryMs", 10, 1e4);
    INTEGER(advertiseIntervalMs, "advertiseIntervalMs", 10, 12e4);
    if (typeof namespace !== "string" || !namespace.trim() || ENCODER.encode(namespace + ":dynamic-v1").length > 128) {
      throw new TypeError("dynamic room namespace");
    }
    if (this.#expectedSessionId !== void 0 && (!DynamicRoom.validId(this.#expectedSessionId) || this.#expectedSessionId.length > 116)) {
      throw new TypeError("expectedSessionId");
    }
    if ([this.#onStatus, signalerFactory, this.#peerFactory, this.#authorizeJoin].some(
      (fn) => typeof fn !== "function"
    )) {
      throw new TypeError("dynamic room capability");
    }
    if (this.#signal?.aborted) {
      throw new Error("dynamic room aborted");
    }
    if (!this.#room && this.#role === "host") {
      this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
    }
    if (!/^\d{4}$/.test(this.#room ?? "")) {
      throw new TypeError("four-digit room");
    }
    this.#resumeIdentity = resume ? await createRoomResumeIdentity(resume, {
      namespace,
      room: this.#room,
      onWriteFailure: (error) => this.#status("resume-save-failed", {
        record: "identity",
        reason: error.message,
        error
      })
    }) : null;
    const STARTED_AT = NOW_MS();
    this.#signalController = new AbortController();
    const INITIALIZATION_FAILURE = new Promise((_resolve, reject) => {
      this.#initializationReject = reject;
    });
    const INITIALIZATION_TIMER = setTimeout(() => {
      this.#signalController.abort();
      this.#initializationReject(new Error("dynamic room signaling timeout"));
    }, timeoutMs);
    this.#signal?.addEventListener("abort", this.#earlyAbort, {
      once: true
    });
    try {
      const SETUP = Promise.resolve().then(
        () => signalerFactory({
          room: this.#room,
          namespace: namespace + ":dynamic-v1",
          relays,
          signal: this.#signalController.signal,
          timeoutMs: Math.min(timeoutMs, 1e4),
          onStatus: this.#onStatus,
          maxVerificationsPerSecond: 32,
          verificationBurst: 20,
          identity: this.#resumeIdentity?.identity
        })
      ).then((value) => {
        if (this.#signalController.signal.aborted) {
          value?.close?.();
        }
        return value;
      });
      this.#signaler = await Promise.race([SETUP, INITIALIZATION_FAILURE]);
      if (!DynamicRoom.validId(this.#signaler?.id) || ["send", "subscribe", "close"].some((key) => typeof this.#signaler?.[key] !== "function")) {
        throw new TypeError("dynamic signaler capability");
      }
      if (this.#signal?.aborted || this.#signalController.signal.aborted) {
        throw new Error("dynamic room aborted");
      }
    } catch (error) {
      this.#signalController.abort();
      this.#signaler?.close?.();
      this.#resumeIdentity?.identity.close();
      throw error;
    } finally {
      clearTimeout(INITIALIZATION_TIMER);
      this.#signal?.removeEventListener("abort", this.#earlyAbort);
    }
    if (this.#resumeIdentity && this.#signaler.id !== this.#resumeIdentity.identity.id) {
      this.#signaler.close();
      this.#resumeIdentity.identity.close();
      throw new Error("resume signaler identity mismatch");
    }
    this.#self = this.#signaler.id;
    this.#incarnation = DynamicRoom.randomId();
    this.#transports = /* @__PURE__ */ new Map();
    this.#peerConnections = /* @__PURE__ */ new Map();
    this.#listeners = /* @__PURE__ */ new Set();
    this.#links = /* @__PURE__ */ new Map();
    this.#generations = /* @__PURE__ */ new Map();
    this.#candidates = /* @__PURE__ */ new Map();
    this.#backlog = /* @__PURE__ */ new Map();
    this.#publications = /* @__PURE__ */ new Map();
    const SAVED = this.#resumeIdentity?.metadata;
    this.#resumed = !!(SAVED?.sessionId && SAVED.players.includes(this.#self));
    if (SAVED?.sessionId && this.#expectedSessionId !== void 0 && this.#expectedSessionId !== SAVED.sessionId) {
      this.#signaler.close();
      this.#resumeIdentity.identity.close();
      throw new Error("resume session does not match expectedSessionId; explicitly reset");
    }
    if (this.#fixedMode && (this.#expectedSessionId !== void 0 && !this.#resumed || this.#resumed && this.#expectedSessionId === void 0)) {
      this.#signaler.close();
      this.#resumeIdentity.identity.close();
      throw new Error("fixed group resume requires the original identity and expected session; explicitly reset");
    }
    if (this.#fixedMode && SAVED?.sessionId && (!SAVED.fixedArmed || !SAVED.fixedHostId || SAVED.players.length !== this.#maxPlayers || !this.#resumed)) {
      this.#signaler.close();
      this.#resumeIdentity.identity.close();
      throw new Error("incomplete fixed group; explicitly reset");
    }
    this.#resumeTargets = new Set(this.#resumed ? SAVED.players : []);
    this.#establishing = this.#role === "join" || this.#resumed || this.#fixedMode;
    this.#incarnations = /* @__PURE__ */ new Map([[this.#self, this.#incarnation]]);
    this.#resumeApproved = /* @__PURE__ */ new Set();
    this.#resumeChecks = /* @__PURE__ */ new Map();
    this.#resumePeerId = null;
    this.#players = Object.freeze(this.#resumed ? [...SAVED.players] : this.#role === "host" ? [this.#self] : []);
    this.#coordinatorId = this.#resumed ? SAVED.coordinatorId : this.#role === "host" ? this.#self : null;
    this.#sessionId = this.#resumed ? SAVED.sessionId : this.#role === "host" ? DynamicRoom.randomId() : null;
    this.#epoch = this.#resumed ? SAVED.epoch : 0;
    this.#meshPlayers = new Set(this.#players);
    this.#meshUntil = this.#resumed ? Infinity : 0;
    this.#hasBeenAdmitted = this.#players.includes(this.#self);
    this.#allowBranchReconnect = this.#fixedMode && this.#resumed;
    this.#disposed = false;
    this.#settled = false;
    this.#backlogBytes = 0;
    if (this.#fixedMode && !this.#resumed && this.#role === "host") {
      this.#fixedProbeUntil = NOW_MS() + GROUP_ROOM_OCCUPANCY_PROBE_MS;
    }
    if (this.#fixedMode) {
      this.#fixed = new FixedGroupBarrier({
        count: this.#maxPlayers,
        self: this.#self,
        host: this.#coordinatorId,
        resumed: this.#resumed ? SAVED : null,
        send: (to, op, players) => this.#send(to, op, { players }),
        connect: (players) => {
          this.#inviteMesh(players);
          for (const ID of players) {
            if (ID !== this.#self) {
              this.#ensurePeer(ID).catch(() => {
              });
            }
          }
        },
        commit: async (players, host, armed) => {
          if (this.#disposed) {
            return false;
          }
          if (!armed) {
            this.#setRoster({ epoch: 1, players, coordinatorId: host, allowBranchReconnect: true });
          } else if (prepareFixedStart) {
            await prepareFixedStart(
              Object.freeze({
                sessionId: this.#sessionId,
                initialHostId: host,
                localPlayerId: this.#self,
                players: Object.freeze([...players]),
                epoch: this.#epoch,
                room: this.#room
              })
            );
          }
          if (this.#disposed) {
            return false;
          }
          return this.#saveResume({ fixedHostId: host, fixedArmed: armed });
        },
        start: () => this.#finish(),
        fail: this.#close
      });
    }
    let nextAdvertisement = 0;
    this.#ready = new Promise((resolve, reject) => {
      this.#readyResolve = resolve;
      this.#readyReject = reject;
    });
    this.#capability = {
      room: this.#room,
      role: this.#role,
      maxPlayers: this.#maxPlayers,
      resumed: this.#resumed,
      get initialHostId() {
        return OWNER.#fixed?.host;
      },
      get resumePeerId() {
        return OWNER.#resumePeerId;
      },
      localPlayerId: this.#self,
      transports: this.#transports,
      peerConnections: this.#peerConnections,
      get sessionId() {
        return OWNER.#sessionId;
      },
      get coordinatorId() {
        return OWNER.#coordinatorId;
      },
      get players() {
        return OWNER.#players;
      },
      get epoch() {
        return OWNER.#epoch;
      },
      get joining() {
        return !OWNER.#players.includes(OWNER.#self);
      },
      get closed() {
        return OWNER.#disposed;
      },
      get metrics() {
        return {
          activePeerCount: OWNER.#transports.size,
          pendingPeerCount: OWNER.#pendingCount(),
          signalBacklogBytes: OWNER.#backlogBytes
        };
      },
      subscribe(fn) {
        if (OWNER.#disposed || typeof fn !== "function") {
          throw new TypeError("dynamic room subscriber");
        }
        OWNER.#listeners.add(fn);
        return () => OWNER.#listeners.delete(fn);
      },
      setRoster: this.#setRoster,
      connectMesh(value) {
        try {
          if (OWNER.#disposed) {
            throw new Error("dynamic room closed");
          }
          const NEXT = OWNER.#inviteMesh(value);
          return Promise.all(NEXT.filter((id) => id !== OWNER.#self).map((id) => OWNER.#ensurePeer(id))).then(
            () => void 0
          );
        } catch (error) {
          return Promise.reject(error);
        }
      },
      reconnect(id) {
        return OWNER.#ensurePeer(id, true);
      },
      flushResume() {
        return OWNER.#persistedResume;
      },
      forgetResume() {
        OWNER.#persistedResume = OWNER.#resumeIdentity?.forget() ?? Promise.resolve(false);
      },
      disconnect(id) {
        if (!DynamicRoom.validId(id) || id === OWNER.#self) {
          throw new TypeError("dynamic peer id");
        }
        const LINK = OWNER.#links.get(id);
        if (LINK) {
          OWNER.#destroyLink(LINK, "peer disconnected by owner");
        }
        OWNER.#candidates.delete(id);
        OWNER.#meshPlayers.delete(id);
        if (!OWNER.#players.includes(id)) {
          OWNER.#incarnations.delete(id);
        }
        for (const KEY2 of OWNER.#backlog.keys()) {
          if (KEY2.startsWith(id + ":")) {
            OWNER.#forgetBacklog(KEY2);
          }
        }
        return !!LINK;
      },
      close: this.#close
    };
    this.#signal?.addEventListener("abort", this.#abort, {
      once: true
    });
    if (this.#signal?.aborted) {
      this.#abort();
      return this.#ready;
    }
    try {
      this.#unsubscribe = this.#signaler.subscribe((envelope) => {
        try {
          this.#receive(envelope);
        } catch (error) {
          this.#close(error.message);
        }
      });
    } catch (error) {
      this.#close(error.message);
      return this.#ready;
    }
    if (this.#disposed) {
      this.#unsubscribe?.();
      return this.#ready;
    }
    const REMAINING = timeoutMs - (NOW_MS() - STARTED_AT);
    if (REMAINING <= 0) {
      this.#close("dynamic room timeout");
      return this.#ready;
    }
    if (this.#establishing) {
      this.#deadline = setTimeout(() => this.#close("dynamic room join timeout"), REMAINING);
    }
    this.#interval = setInterval(() => {
      const NOW = NOW_MS();
      for (const [ID, UNTIL] of this.#candidates) {
        if (UNTIL <= NOW && !this.#players.includes(ID)) {
          this.#candidates.delete(ID);
          this.#incarnations.delete(ID);
          const LINK = this.#links.get(ID);
          if (LINK) {
            this.#destroyLink(LINK, "dynamic admission timeout");
          }
        }
      }
      for (const [KEY2, QUEUED] of this.#backlog) {
        if (QUEUED.until <= NOW) {
          this.#forgetBacklog(KEY2);
        }
      }
      if (this.#coordinatorId === this.#self && NOW >= nextAdvertisement && NOW >= this.#fixedProbeUntil) {
        nextAdvertisement = NOW + advertiseIntervalMs;
        this.#advertise();
      }
      if (this.#fixed && !this.#resumed && !this.#settled) {
        this.#fixed.pulse(this.#transports);
      }
      if (!this.#settled && this.#establishing && (this.#role !== "host" || this.#resumed) || this.#fixedMode && this.#resumed && this.#transports.size < this.#maxPlayers - 1) {
        if (this.#resumed) {
          this.#send("*", "discover", {
            resumeSession: this.#sessionId
          });
        } else if (!this.#coordinatorId) {
          this.#send("*", "discover");
        } else {
          this.#send(this.#coordinatorId, "join");
          this.#ensurePeer(this.#coordinatorId).catch(() => {
          });
        }
      }
      if (this.#invitation && this.#invitation.until > NOW) {
        this.#send("*", "mesh", {
          players: this.#invitation.players,
          peerIncarnations: Object.fromEntries(this.#incarnations)
        });
      } else {
        this.#invitation = null;
      }
      for (const LINK of this.#links.values()) {
        if (!LINK.peer && NOW >= LINK.nextRetry) {
          LINK.nextRetry = NOW + retryMs;
          if (LINK.waitingIncarnation) {
            if (this.#incarnations.has(LINK.id)) {
              this.#ensurePeer(LINK.id).catch(() => {
              });
            }
            continue;
          }
          if (LINK.resuming && !this.#resumeApproved.has(LINK.id)) {
            this.#send(LINK.id, "resume-request", {
              resumeSession: this.#sessionId
            });
            continue;
          }
          if (this.#leader(LINK.id)) {
            this.#announceLink(LINK);
          } else if (!LINK.connectionId) {
            this.#send(LINK.id, "request", {
              generation: LINK.requestGeneration,
              reconnect: LINK.force
            });
          }
          for (const [TYPE2, MESSAGE] of LINK.outbound) {
            this.#publish(LINK.id, MESSAGE, `${LINK.id}:signal:${LINK.generation}:${TYPE2}`).catch(() => {
            });
          }
        }
      }
    }, retryMs);
    this.#interval.unref?.();
    this.#status("room-ready", {
      localPlayerId: this.#self
    });
    if (!this.#disposed) {
      this.#saveResume();
      if (this.#fixed && !this.#resumed && this.#role === "host") {
        this.#send("*", "discover");
      } else if (!this.#establishing) {
        this.#advertise();
        this.#finish();
      } else {
        this.#send(
          "*",
          "discover",
          this.#resumed ? {
            resumeSession: this.#sessionId
          } : {}
        );
      }
    }
    return this.#ready;
  }
  #earlyAbort = () => {
    this.#signalController.abort();
    this.#initializationReject(new Error("dynamic room aborted"));
  };
  #status(type, detail = {}) {
    const EVENT = {
      type,
      room: this.#room,
      role: this.#role,
      ...detail
    };
    try {
      (0, this.#onStatus)(EVENT);
    } catch {
    }
    for (const FN of [...this.#listeners]) {
      try {
        FN(EVENT);
      } catch {
      }
    }
  }
  #pendingCount() {
    return [...this.#links.values()].filter((link) => !link.peer).length;
  }
  #accepted(id) {
    return this.#players.includes(id) || this.#meshPlayers.has(id) && this.#meshUntil > NOW_MS() || this.#candidates.has(id);
  }
  #leader(id) {
    return COMPARE_IDS(this.#self, id) > 0;
  }
  #control(op, extra = {}) {
    return {
      type: "group",
      mode: "dynamic",
      version: 1,
      protocol: PROTOCOL_VERSION,
      op,
      sessionId: this.#sessionId,
      coordinatorId: this.#coordinatorId,
      epoch: this.#epoch,
      incarnation: this.#incarnation,
      ...extra
    };
  }
  #publish(to, payload, key = to + ":" + payload.op) {
    if (this.#disposed) {
      return Promise.reject(new Error("dynamic room closed"));
    }
    if (this.#publications.has(key)) {
      return this.#publications.get(key);
    }
    if (this.#publications.size >= 32) {
      return Promise.reject(new Error("dynamic signaling publication capacity"));
    }
    const PROMISE = Promise.resolve().then(() => {
      if (this.#disposed) {
        throw new Error("dynamic room closed");
      }
      return this.#signaler.send(to, payload);
    }).finally(() => {
      if (this.#publications.get(key) === PROMISE) {
        this.#publications.delete(key);
      }
    });
    this.#publications.set(key, PROMISE);
    return PROMISE;
  }
  #send(to, op, extra = {}) {
    const PROMISE = this.#publish(
      to,
      this.#control(op, {
        targetIncarnation: this.#incarnations.get(to),
        ...extra
      })
    );
    PROMISE.catch((error) => {
      if (!this.#disposed) {
        this.#status("signal-error", {
          peerId: to,
          reason: error.message
        });
      }
    });
    return PROMISE;
  }
  #forgetBacklog(key) {
    const QUEUED = this.#backlog.get(key);
    if (!QUEUED) {
      return;
    }
    for (const ITEM of QUEUED.items) {
      this.#backlogBytes -= ITEM.size;
    }
    this.#backlog.delete(key);
  }
  #rememberGeneration(id, generation) {
    this.#generations.delete(id);
    this.#generations.set(id, generation);
    for (const OLD of this.#generations.keys()) {
      if (this.#generations.size <= 64) {
        break;
      }
      if (!this.#links.has(OLD) && !this.#accepted(OLD)) {
        this.#generations.delete(OLD);
      }
    }
  }
  #destroyLink(link, reason, notify = true, preserveWaiter = false) {
    if (this.#links.get(link.id) !== link) {
      return;
    }
    this.#links.delete(link.id);
    clearTimeout(link.deadline);
    link.removeStatus?.();
    link.removeRaw?.();
    link.cancelProbe?.();
    link.controller.abort();
    const WAS_CONNECTED = this.#transports.delete(link.id);
    this.#peerConnections.delete(link.id);
    link.peer?.close();
    link.subscribers.clear();
    link.outbound.clear();
    if (!preserveWaiter) {
      link.reject(new Error(reason));
    }
    if (WAS_CONNECTED && notify && !this.#disposed) {
      this.#status("peer-disconnected", {
        peerId: link.id,
        reason
      });
    }
  }
  #finish() {
    if (this.#disposed || this.#settled) {
      return;
    }
    this.#settled = true;
    clearTimeout(this.#deadline);
    this.#readyResolve(this.#capability);
  }
  #close = (reason = "dynamic room closed") => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    clearInterval(this.#interval);
    clearTimeout(this.#deadline);
    this.#unsubscribe?.();
    this.#signal?.removeEventListener("abort", this.#abort);
    for (const LINK of [...this.#links.values()]) {
      this.#destroyLink(LINK, reason, false);
    }
    this.#signalController.abort();
    this.#signaler.close();
    this.#resumeIdentity?.identity.close();
    this.#backlog.clear();
    this.#backlogBytes = 0;
    this.#candidates.clear();
    this.#publications.clear();
    if (!this.#settled) {
      this.#settled = true;
      this.#readyReject(new Error(reason));
    }
    this.#status("room-closed", {
      reason
    });
    this.#listeners.clear();
  };
  #abort = () => {
    this.#close("dynamic room aborted");
  };
  #failLink(link, error) {
    if (this.#disposed || this.#links.get(link.id) !== link) {
      return;
    }
    this.#destroyLink(link, error.message || String(error));
    this.#status("peer-failed", {
      peerId: link.id,
      reason: error.message || String(error)
    });
  }
  #newLink(id, generation, connectionId, prior) {
    if (!prior && (this.#pendingCount() >= this.#maxPendingPeers || this.#links.size >= this.#maxPlayers - 1 + this.#maxPendingPeers)) {
      throw new Error("dynamic pending peer capacity");
    }
    let resolve;
    let reject;
    let promise;
    if (prior && !prior.peer) {
      ({ resolve, reject, promise } = prior);
    } else {
      promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
      });
      promise.catch(() => {
      });
    }
    if (prior) {
      this.#destroyLink(prior, "peer reconnecting", true, !prior.peer);
    }
    const LINK = {
      id,
      generation,
      connectionId,
      resolve,
      reject,
      promise,
      controller: new AbortController(),
      peer: null,
      started: false,
      subscribers: /* @__PURE__ */ new Set(),
      outbound: /* @__PURE__ */ new Map(),
      nextRetry: 0,
      requestGeneration: this.#generations.get(id) ?? 0,
      force: false
    };
    this.#links.set(id, LINK);
    LINK.deadline = setTimeout(() => this.#failLink(LINK, new Error("dynamic peer timeout")), this.#peerTimeoutMs);
    return LINK;
  }
  #scopedSignaler = (link) => {
    const OWNER = this;
    return {
      id: this.#self,
      close() {
      },
      send(to, payload) {
        if (OWNER.#disposed || OWNER.#links.get(link.id) !== link || to !== link.id || !SIGNAL_TYPES.has(payload?.type)) {
          return Promise.reject(new Error("dynamic peer scope"));
        }
        const MESSAGE = {
          ...payload,
          dynamicSession: OWNER.#sessionId,
          dynamicGeneration: link.generation,
          dynamicConnection: link.connectionId,
          dynamicFrom: OWNER.#incarnation,
          dynamicTo: OWNER.#incarnations.get(to)
        };
        if (ENCODER.encode(JSON.stringify(MESSAGE)).length > MAX_SIGNAL_BYTES) {
          return Promise.reject(new RangeError("dynamic signaling message capacity"));
        }
        if (payload.type === "offer" || payload.type === "answer") {
          link.outbound.set(payload.type, MESSAGE);
        }
        return Promise.resolve(link.announcement).then(() => {
          if (OWNER.#disposed || OWNER.#links.get(link.id) !== link) {
            throw new Error("dynamic peer scope");
          }
          return OWNER.#publish(to, MESSAGE, `${to}:signal:${link.generation}:${payload.type}`);
        });
      },
      subscribe(fn) {
        if (typeof fn !== "function") {
          throw new TypeError("dynamic signaling subscriber");
        }
        link.subscribers.add(fn);
        const KEY2 = `${link.id}:${link.generation}:${link.connectionId}`, QUEUED = OWNER.#backlog.get(KEY2);
        if (QUEUED) {
          const ITEMS = QUEUED.items.slice();
          OWNER.#forgetBacklog(KEY2);
          for (const ITEM of ITEMS) {
            if (!OWNER.#disposed) {
              fn(ITEM.envelope);
            }
          }
        }
        return () => link.subscribers.delete(fn);
      }
    };
  };
  #saveResume(fixedOverride) {
    if (this.#fixedMode && !fixedOverride && !this.#fixed?.committedRoster) {
      return Promise.resolve(false);
    }
    if (this.#fixedMode && !fixedOverride && this.#fixed?.phase !== "started") {
      return Promise.resolve(false);
    }
    if (!this.#resumeIdentity || !this.#sessionId) {
      return;
    }
    if (this.#hasBeenAdmitted && !this.#players.includes(this.#self)) {
      this.#resumeIdentity.forget();
      return;
    }
    if (this.#players.includes(this.#self)) {
      this.#hasBeenAdmitted = true;
    }
    this.#persistedResume = this.#resumeIdentity.update({
      sessionId: this.#sessionId,
      coordinatorId: this.#coordinatorId,
      epoch: this.#epoch,
      players: this.#players,
      ...this.#fixedMode ? fixedOverride ?? { fixedHostId: this.#fixed.host, fixedArmed: true } : {}
    });
    return this.#persistedResume;
  }
  #acceptIncarnations(value, next) {
    if (!value || typeof value !== "object") {
      return;
    }
    for (const ID of next) {
      if (ID !== this.#self && DynamicRoom.validId(value[ID])) {
        if (!this.#links.has(ID) || !this.#incarnations.has(ID)) {
          this.#incarnations.set(ID, value[ID]);
        }
      }
    }
  }
  #wrapTransport(link, raw) {
    const INBOX = new DynamicTransportInbox(
      this.#fixedMode,
      () => this.#failLink(link, new Error("fixed group transport startup backlog capacity"))
    );
    link.removeRaw = raw.subscribe((bytes) => {
      if (bytes.length === 25 && PROBE_MAGIC.every((value, i) => bytes[i] === value)) {
        if (bytes[8] === 1) {
          const REPLY = bytes.slice();
          REPLY[8] = 2;
          raw.send(REPLY);
        } else if (bytes[8] === 2) {
          link.onPong?.(bytes.subarray(9));
        }
        return;
      }
      INBOX.push(bytes);
    });
    return {
      get state() {
        return raw.state;
      },
      get bufferedAmount() {
        return raw.bufferedAmount ?? 0;
      },
      send: (data) => raw.send(data),
      close: () => link.peer.close(),
      subscribe: INBOX.subscribe,
      subscribeStatus: (fn) => raw.subscribeStatus?.(fn) ?? (() => {
      })
    };
  }
  #probePeer(link) {
    if (!link?.peer || link.peer.transport.state && link.peer.transport.state !== "open") {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const BYTES2 = new Uint8Array(25);
      BYTES2.set(PROBE_MAGIC);
      BYTES2[8] = 1;
      const NONCE = globalThis.crypto.getRandomValues(new Uint8Array(16));
      BYTES2.set(NONCE, 9);
      let done = false;
      let timer;
      const FINISH = (alive) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        link.onPong = null;
        link.cancelProbe = null;
        resolve(alive);
      };
      link.onPong = (response) => {
        if (NONCE.every((value, i) => response[i] === value)) {
          FINISH(true);
        }
      };
      link.cancelProbe = () => FINISH(false);
      timer = setTimeout(() => FINISH(false), this.#resumeProbeMs);
      if (!link.peer.transport.send(BYTES2)) {
        FINISH(true);
      }
    });
  }
  #approveResume(id, requestedIncarnation) {
    if (this.#incarnations.get(id) === requestedIncarnation) {
      this.#send(id, "resume-accept", {
        generation: this.#links.get(id)?.connectionId ? this.#links.get(id).generation : (this.#generations.get(id) ?? 0) + 1
      });
      return;
    }
    if (this.#resumeChecks.has(id)) {
      return;
    }
    const EXISTING = this.#links.get(id);
    const CHECK = this.#probePeer(EXISTING).then((alive) => {
      if (this.#disposed || this.#links.get(id) !== EXISTING) {
        return;
      }
      if (alive) {
        this.#send(id, "resume-reject", {
          targetIncarnation: requestedIncarnation
        });
        return;
      }
      if (EXISTING?.peer && this.#links.get(id) === EXISTING) {
        this.#destroyLink(EXISTING, "peer resuming");
      }
      this.#incarnations.set(id, requestedIncarnation);
      const GENERATION = (this.#generations.get(id) ?? 0) + 1;
      this.#send(id, "resume-accept", {
        generation: GENERATION,
        targetIncarnation: requestedIncarnation
      });
      this.#status("peer-resuming", {
        peerId: id
      });
      if (this.#leader(id)) {
        try {
          this.#startGeneration(id, GENERATION);
        } catch {
        }
      } else if (EXISTING && this.#links.get(id) === EXISTING) {
        try {
          this.#newLink(id, 0, null, EXISTING);
        } catch {
        }
      }
    }).finally(() => this.#resumeChecks.delete(id));
    this.#resumeChecks.set(id, CHECK);
  }
  #startPeer(link) {
    if (this.#disposed || link.started || this.#links.get(link.id) !== link) {
      return;
    }
    link.started = true;
    Promise.resolve().then(() => {
      if (this.#disposed || this.#links.get(link.id) !== link) {
        throw new Error("dynamic peer superseded");
      }
      return (0, this.#peerFactory)({
        initiator: this.#leader(link.id),
        signaler: this.#scopedSignaler(link),
        remoteId: link.id,
        rtcConfig: this.#rtcConfig,
        timeoutMs: this.#peerTimeoutMs,
        signal: link.controller.signal,
        onStatus: (event) => this.#status("peer-status", {
          peerId: link.id,
          event
        })
      });
    }).then((peer) => {
      if (this.#disposed || this.#links.get(link.id) !== link) {
        peer?.close?.();
        return;
      }
      if (typeof peer?.transport?.send !== "function" || typeof peer.transport.subscribe !== "function" || typeof peer.close !== "function") {
        peer?.close?.();
        throw new TypeError("dynamic peer capability");
      }
      if (peer.transport.state && peer.transport.state !== "open") {
        peer.close();
        throw new Error("dynamic transport not open");
      }
      link.peer = peer;
      clearTimeout(link.deadline);
      link.outbound.clear();
      const TRANSPORT = this.#wrapTransport(link, peer.transport);
      this.#transports.set(link.id, TRANSPORT);
      this.#peerConnections.set(link.id, peer.peerConnection);
      if (peer.transport.subscribeStatus) {
        link.removeStatus = peer.transport.subscribeStatus((state) => {
          if (state === "closed" || state === "failed" || state === "interrupted") {
            this.#failLink(link, new Error("dynamic peer " + state));
          }
        });
      }
      link.resolve(TRANSPORT);
      this.#status("peer-connected", {
        peerId: link.id,
        transport: TRANSPORT,
        generation: link.generation
      });
      if (!this.#disposed && this.#establishing && (!this.#fixedMode || this.#resumed) && (this.#fixedMode ? this.#resumed && this.#resumeApproved.has(link.id) : link.id === this.#coordinatorId || this.#resumed && this.#coordinatorId === this.#self)) {
        this.#resumePeerId ??= link.id;
        this.#fixed?.authorizeRecovery();
        this.#finish();
      }
    }).catch((error) => this.#failLink(link, error));
  }
  #announceLink(link) {
    return this.#send(link.id, "link", {
      generation: link.generation,
      connectionId: link.connectionId
    });
  }
  #startGeneration(id, generation) {
    const LINK = this.#newLink(id, generation, DynamicRoom.randomId(), this.#links.get(id));
    this.#rememberGeneration(id, generation);
    LINK.announcement = this.#announceLink(LINK);
    LINK.announcement.catch((error) => this.#failLink(LINK, error));
    this.#startPeer(LINK);
    return LINK;
  }
  #ensurePeer(id, force = false) {
    if (this.#disposed) {
      return Promise.reject(new Error("dynamic room closed"));
    }
    if (!DynamicRoom.validId(id) || id === this.#self || !this.#accepted(id)) {
      return Promise.reject(new Error("dynamic peer is not invited"));
    }
    const OLD = this.#links.get(id);
    if (this.#resumed && this.#resumeTargets.has(id) && !this.#resumeApproved.has(id)) {
      try {
        const WAITING = OLD ?? this.#newLink(id, 0, null);
        WAITING.resuming = true;
        this.#send(id, "resume-request", {
          resumeSession: this.#sessionId
        });
        return WAITING.promise;
      } catch (error) {
        return Promise.reject(error);
      }
    }
    if (!this.#incarnations.has(id)) {
      try {
        const WAITING = OLD ?? this.#newLink(id, 0, null);
        WAITING.waitingIncarnation = true;
        return WAITING.promise;
      } catch (error) {
        return Promise.reject(error);
      }
    }
    if (OLD && !OLD.waitingIncarnation && (!force || !OLD.peer)) {
      return OLD.promise;
    }
    try {
      if (this.#leader(id)) {
        return this.#startGeneration(id, (this.#generations.get(id) ?? 0) + 1).promise;
      }
      const LINK = this.#newLink(id, 0, null, OLD);
      LINK.force = force;
      this.#send(id, "request", {
        generation: LINK.requestGeneration,
        reconnect: force
      });
      return LINK.promise;
    } catch (error) {
      return Promise.reject(error);
    }
  }
  #advertise(to = "*") {
    if (this.#coordinatorId !== this.#self || NOW_MS() < this.#fixedProbeUntil || this.#resumed && !this.#settled || this.#fixed?.players && this.#fixed.phase !== "started" && (to === "*" || this.#fixed.players.includes(to))) {
      return;
    }
    this.#send(to, "hello", {
      players: this.#players,
      maxPlayers: this.#maxPlayers,
      accepting: this.#players.length < this.#maxPlayers && !this.#fixed?.players
    });
  }
  #inviteMesh(value) {
    const NEXT = DynamicRoom.roster(value, this.#maxPlayers);
    if (this.#fixed?.players && NEXT.some((id) => !this.#fixed.players.includes(id))) {
      throw new Error("fixed mesh must use original roster");
    }
    if (!NEXT.includes(this.#self) || !NEXT.includes(this.#coordinatorId)) {
      throw new TypeError("dynamic mesh requires local player and coordinator");
    }
    this.#meshPlayers = new Set(NEXT);
    this.#meshUntil = NOW_MS() + this.#peerTimeoutMs;
    if (this.#coordinatorId === this.#self) {
      this.#invitation = {
        players: NEXT,
        until: this.#meshUntil
      };
      this.#send("*", "mesh", {
        players: NEXT,
        peerIncarnations: Object.fromEntries(this.#incarnations)
      });
    }
    return NEXT;
  }
  #setRoster = (value) => {
    if (this.#disposed) {
      throw new Error("dynamic room closed");
    }
    const NEXT = DynamicRoom.roster(value?.players, this.#maxPlayers), NEXT_EPOCH = INTEGER(value?.epoch, "epoch", 0, 65534);
    if (this.#fixed?.players && !this.#fixed.matches(NEXT)) {
      throw new Error("fixed roster cannot change");
    }
    if (!DynamicRoom.validId(value?.coordinatorId) || !NEXT.includes(value.coordinatorId)) {
      throw new TypeError("dynamic roster coordinator");
    }
    if (NEXT_EPOCH < this.#epoch) {
      throw new Error("stale dynamic room epoch");
    }
    if (NEXT_EPOCH === this.#epoch && (this.#players.join("\n") !== NEXT.join("\n") || this.#coordinatorId !== value.coordinatorId)) {
      throw new Error("conflicting dynamic room epoch");
    }
    this.#players = NEXT;
    this.#epoch = NEXT_EPOCH;
    this.#coordinatorId = value.coordinatorId;
    if (value.allowBranchReconnect === true) {
      this.#allowBranchReconnect = true;
    }
    this.#meshPlayers = new Set(NEXT);
    this.#meshUntil = Infinity;
    this.#invitation = null;
    for (const ID of this.#candidates.keys()) {
      if (NEXT.includes(ID)) {
        this.#candidates.delete(ID);
      }
    }
    for (const ID of this.#incarnations.keys()) {
      if (ID !== this.#self && !NEXT.includes(ID) && !this.#links.has(ID) && !this.#candidates.has(ID)) {
        this.#incarnations.delete(ID);
      }
    }
    this.#saveResume();
    if (this.#coordinatorId === this.#self) {
      this.#advertise();
    }
  };
  #routeSignal(envelope) {
    const { from: FROM, to: TO, message: M } = envelope;
    if (TO !== this.#self || M.dynamicSession !== this.#sessionId || M.dynamicTo !== this.#incarnation || M.dynamicFrom !== this.#incarnations.get(FROM) || !this.#accepted(FROM) || !Number.isSafeInteger(M.dynamicGeneration) || M.dynamicGeneration < 1 || !DynamicRoom.validId(M.dynamicConnection)) {
      return;
    }
    let size;
    try {
      size = ENCODER.encode(JSON.stringify(M)).length;
    } catch {
      return;
    }
    if (size > MAX_SIGNAL_BYTES) {
      return;
    }
    const LINK = this.#links.get(FROM);
    if (LINK?.generation === M.dynamicGeneration && LINK.connectionId === M.dynamicConnection && LINK.subscribers.size) {
      for (const FN of [...LINK.subscribers]) {
        FN(envelope);
      }
      return;
    }
    const KNOWN = this.#generations.get(FROM) ?? 0;
    if (this.#leader(FROM) || M.dynamicGeneration < KNOWN || M.dynamicGeneration === KNOWN && (!LINK || LINK.generation !== M.dynamicGeneration || LINK.connectionId !== M.dynamicConnection)) {
      return;
    }
    const KEY2 = `${FROM}:${M.dynamicGeneration}:${M.dynamicConnection}`;
    const QUEUED = this.#backlog.get(KEY2) ?? {
      items: [],
      until: NOW_MS() + this.#peerTimeoutMs
    };
    if (QUEUED.items.length >= 32 || !this.#backlog.has(KEY2) && this.#backlog.size >= this.#maxPendingPeers || this.#backlogBytes + size > MAX_BACKLOG_BYTES) {
      return;
    }
    QUEUED.items.push({
      envelope,
      size
    });
    this.#backlogBytes += size;
    this.#backlog.set(KEY2, QUEUED);
  }
  #receive(envelope) {
    if (this.#disposed || !envelope || !DynamicRoom.validId(envelope.from) || envelope.from === this.#self || !["*", this.#self].includes(envelope.to) || !envelope.message || typeof envelope.message !== "object") {
      return;
    }
    const { from: FROM, message: M } = envelope;
    if (SIGNAL_TYPES.has(M.type)) {
      this.#routeSignal(envelope);
      return;
    }
    if (M.type !== "group" || M.mode !== "dynamic" || M.version !== 1 || M.protocol !== PROTOCOL_VERSION) {
      return;
    }
    if (M.targetIncarnation && M.targetIncarnation !== this.#incarnation) {
      return;
    }
    if (M.op === "discover") {
      if (M.resumeSession === this.#sessionId && this.#players.includes(FROM) && (!this.#fixedMode || this.#fixed.phase === "started") && DynamicRoom.validId(M.incarnation)) {
        this.#send(FROM, "resume-hello", {
          targetIncarnation: M.incarnation,
          players: this.#players,
          peerIncarnations: Object.fromEntries(this.#incarnations)
        });
      } else {
        this.#advertise(FROM);
      }
      return;
    }
    if (M.op === "resume-hello" && this.#resumed && (!this.#settled || this.#fixedMode && !this.#transports.has(FROM)) && M.sessionId === this.#sessionId && this.#players.includes(FROM) && DynamicRoom.validId(M.incarnation)) {
      let next;
      try {
        next = DynamicRoom.roster(M.players, this.#maxPlayers);
        INTEGER(M.epoch, "epoch", this.#epoch, 65534);
      } catch {
        return;
      }
      if (!next.includes(this.#self) || !next.includes(FROM) || !next.includes(M.coordinatorId)) {
        return;
      }
      if (this.#fixedMode) {
        if (!this.#fixed.matches(next) || M.targetIncarnation !== this.#incarnation || M.epoch < this.#epoch) {
          return;
        }
        if (this.#resumeApproved.has(FROM)) {
          return;
        }
        this.#incarnations.set(FROM, M.incarnation);
        this.#ensurePeer(FROM).catch(() => {
        });
        return;
      }
      this.#players = next;
      this.#epoch = M.epoch;
      this.#coordinatorId = M.coordinatorId;
      this.#meshPlayers = new Set(next);
      this.#meshUntil = Infinity;
      this.#acceptIncarnations(M.peerIncarnations, next);
      this.#incarnations.set(FROM, M.incarnation);
      this.#saveResume();
      const DONOR = this.#coordinatorId === this.#self ? FROM : this.#coordinatorId;
      if (this.#incarnations.has(DONOR)) {
        this.#ensurePeer(DONOR).catch(() => {
        });
      }
      return;
    }
    if (this.#fixedMode && !this.#resumed && this.#role === "host" && M.op === "hello" && FROM !== this.#self && M.coordinatorId === FROM && DynamicRoom.validId(M.sessionId) && M.sessionId !== this.#sessionId) {
      if (this.#fixed.phase === "forming") {
        this.#close("room code is already in use");
      } else {
        this.#advertise(FROM);
      }
      return;
    }
    if (M.op === "hello" && this.#expectedSessionId !== void 0 && M.sessionId !== this.#expectedSessionId) {
      return;
    }
    if (M.op === "hello" && !this.#fixed?.players && !this.#resumed && !this.#settled && this.#role === "join" && M.coordinatorId === FROM && DynamicRoom.validId(M.sessionId)) {
      if (this.#coordinatorId && (this.#coordinatorId !== FROM || this.#sessionId !== M.sessionId)) {
        return;
      }
      let known;
      try {
        known = DynamicRoom.roster(M.players, this.#maxPlayers);
        INTEGER(M.epoch, "epoch", 0, 65534);
      } catch {
        return;
      }
      if (!known.includes(FROM)) {
        return;
      }
      if (M.maxPlayers !== this.#maxPlayers) {
        this.#close("dynamic room maxPlayers mismatch");
        return;
      }
      if (M.accepting === false && (!known.includes(this.#self) || this.#fixedMode)) {
        this.#close("dynamic room is full");
        return;
      }
      this.#fixed?.setHost(FROM);
      this.#coordinatorId = FROM;
      this.#sessionId = M.sessionId;
      this.#players = known;
      this.#epoch = M.epoch;
      this.#incarnations.set(FROM, M.incarnation);
      this.#meshPlayers = new Set(known);
      this.#meshUntil = Infinity;
      this.#saveResume();
      this.#send(FROM, "join");
      this.#ensurePeer(FROM).catch(() => {
      });
      return;
    }
    const BRANCH_RECONNECT = this.#allowBranchReconnect && this.#players.includes(FROM) && ["request", "link", "resume-request", "resume-accept", "resume-reject"].includes(M.op);
    if (!this.#sessionId || M.sessionId !== this.#sessionId || M.coordinatorId !== this.#coordinatorId && !BRANCH_RECONNECT) {
      return;
    }
    if (this.#fixed && typeof M.op === "string" && M.op.startsWith("fixed-")) {
      if (this.#resumed || M.incarnation !== this.#incarnations.get(FROM) || M.epoch !== 0 && M.epoch !== 1) {
        return;
      }
      let next;
      try {
        next = DynamicRoom.roster(M.players, this.#maxPlayers);
      } catch {
        return;
      }
      if (next.length !== this.#maxPlayers || next.join("\n") !== M.players.join("\n") || !next.includes(FROM) || !next.includes(this.#self) || !next.includes(this.#fixed.host)) {
        return;
      }
      this.#fixed.receive(FROM, M.op, next, this.#transports);
      return;
    }
    if (M.op === "resume-request" && this.#players.includes(FROM) && M.resumeSession === this.#sessionId && (!this.#fixedMode || this.#fixed.phase === "started") && DynamicRoom.validId(M.incarnation) && (!this.#fixedMode || M.targetIncarnation === this.#incarnation)) {
      this.#approveResume(FROM, M.incarnation);
      return;
    }
    if (M.op === "resume-reject" && this.#resumed && this.#players.includes(FROM) && (!this.#fixedMode || M.targetIncarnation === this.#incarnation && this.#links.get(FROM)?.resuming && !this.#resumeApproved.has(FROM))) {
      if (this.#fixedMode || !this.#settled) {
        this.#close("duplicate live resume identity");
      } else if (this.#links.get(FROM)?.resuming) {
        this.#failLink(this.#links.get(FROM), new Error("duplicate live resume identity"));
      }
      return;
    }
    if (M.op === "resume-accept" && this.#resumed && this.#players.includes(FROM) && DynamicRoom.validId(M.incarnation) && Number.isSafeInteger(M.generation) && M.generation > 0 && (!this.#fixedMode || M.targetIncarnation === this.#incarnation)) {
      if (this.#resumeApproved.has(FROM)) {
        return;
      }
      this.#incarnations.set(FROM, M.incarnation);
      this.#resumeApproved.add(FROM);
      if (this.#leader(FROM)) {
        try {
          this.#startGeneration(FROM, Math.max(M.generation, (this.#generations.get(FROM) ?? 0) + 1));
        } catch {
        }
      }
      return;
    }
    if (M.op === "join" && this.#coordinatorId === this.#self) {
      if (!DynamicRoom.validId(M.incarnation)) {
        return;
      }
      if (this.#incarnations.has(FROM) && this.#incarnations.get(FROM) !== M.incarnation) {
        this.#send(FROM, "reject", {
          targetIncarnation: M.incarnation,
          reason: "duplicate live identity; use resume"
        });
        return;
      }
      if (this.#fixed?.players && !this.#fixed.players.includes(FROM)) {
        return;
      }
      if (!this.#players.includes(FROM) && !this.#candidates.has(FROM)) {
        let authorized = false;
        try {
          authorized = (0, this.#authorizeJoin)(FROM, {
            sessionId: this.#sessionId,
            room: this.#room
          }) === true;
        } catch {
        }
        if (!authorized) {
          this.#send(FROM, "reject", {
            targetIncarnation: M.incarnation,
            reason: "dynamic room admission reservation required"
          });
          return;
        }
        if (this.#players.length + this.#candidates.size >= this.#maxPlayers || this.#pendingCount() >= this.#maxPendingPeers) {
          this.#send(FROM, "reject", {
            targetIncarnation: M.incarnation,
            reason: "dynamic room is full"
          });
          return;
        }
        this.#candidates.set(FROM, NOW_MS() + this.#peerTimeoutMs);
      }
      this.#incarnations.set(FROM, M.incarnation);
      this.#ensurePeer(FROM).catch(() => {
      });
      return;
    }
    if (M.op === "reject" && !this.#settled && FROM === this.#coordinatorId) {
      this.#close(typeof M.reason === "string" ? M.reason.slice(0, 256) : "dynamic room rejected");
      return;
    }
    if (M.op === "mesh" && FROM === this.#coordinatorId && M.incarnation === this.#incarnations.get(FROM) && M.epoch === this.#epoch) {
      let next;
      try {
        next = DynamicRoom.roster(M.players, this.#maxPlayers);
      } catch {
        return;
      }
      if (!next.includes(this.#self) || !next.includes(this.#coordinatorId) || this.#fixed?.players && next.some((id) => !this.#fixed.players.includes(id))) {
        return;
      }
      this.#acceptIncarnations(M.peerIncarnations, next);
      this.#meshPlayers = new Set(next);
      this.#meshUntil = NOW_MS() + this.#peerTimeoutMs;
      for (const ID of next) {
        if (ID !== this.#self) {
          this.#ensurePeer(ID).catch(() => {
          });
        }
      }
      return;
    }
    if (!this.#accepted(FROM) || M.incarnation !== this.#incarnations.get(FROM)) {
      return;
    }
    if (this.#fixedMode && this.#resumed && !this.#settled && !this.#resumeApproved.has(FROM)) {
      return;
    }
    if (M.op === "request" && this.#leader(FROM) && Number.isSafeInteger(M.generation) && M.generation >= 0) {
      const LINK = this.#links.get(FROM), GENERATION = this.#generations.get(FROM) ?? 0;
      if (M.generation > GENERATION) {
        return;
      }
      if (!LINK || M.reconnect === true && M.generation === GENERATION && LINK.peer) {
        try {
          this.#startGeneration(FROM, GENERATION + 1);
        } catch {
        }
      } else if (LINK.connectionId) {
        this.#announceLink(LINK);
      }
    } else if (M.op === "link" && !this.#leader(FROM) && Number.isSafeInteger(M.generation) && M.generation > 0 && DynamicRoom.validId(M.connectionId)) {
      const KNOWN = this.#generations.get(FROM) ?? 0, CURRENT = this.#links.get(FROM);
      if (M.generation < KNOWN || M.generation === KNOWN && CURRENT?.connectionId !== M.connectionId) {
        return;
      }
      if (CURRENT?.generation === M.generation && CURRENT.connectionId === M.connectionId) {
        return;
      }
      try {
        const LINK = this.#newLink(FROM, M.generation, M.connectionId, CURRENT);
        this.#rememberGeneration(FROM, M.generation);
        this.#startPeer(LINK);
      } catch {
      }
    }
  }
};

// modules/transport/public-room.js
var PublicRoom = class {
  static idValid(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  }
  static randomId() {
    return [...globalThis.crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  static randomRoom() {
    return String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
  }
  static error(code, message) {
    return Object.assign(new Error(message), {
      code
    });
  }
  /** Advisory, short-lived public room discovery. Only RoomSession commits game admission. */
  static async createNostrPublicRoom(...args) {
    return new PublicRoomSession().open(...args);
  }
};
var CREATE_NOSTR_PUBLIC_ROOM = PublicRoom.createNostrPublicRoom;
var DIRECTORY_LIMIT = 64;
var PUBLICATION_LIMIT = 16;
var PublicRoomSession = class {
  #namespace;
  #simulationVersion;
  #maxPlayers;
  #discoveryMs;
  #totalTimeoutMs;
  #leaseMs;
  #reservationMs;
  #maxAttempts;
  #relays;
  #rtcConfig;
  #resume;
  #signal;
  #onStatus;
  #signalerFactory;
  #dynamicRoomFactory;
  #dynamicOptions;
  #started;
  #startedWallAt;
  #controller;
  #directory;
  #reservations;
  #publications;
  #ephemeral;
  #disposed;
  #everAdmitted;
  #resumeForgotten;
  #room;
  #directorySignaler;
  #removeDirectory;
  #removeRoom;
  #interval;
  #nextAdvertisement;
  #sequence;
  #reservationWaiter;
  #selected;
  #setupTimer;
  #generation;
  #directoryId;
  #pointer;
  #pointerRecord;
  #storedUntil;
  #timerWaiters;
  #observers;
  async open({
    namespace = "rollback-netcode",
    simulationVersion,
    maxPlayers = 5,
    discoveryMs = 1500,
    totalTimeoutMs = 6e4,
    leaseMs = 15e3,
    reservationMs = 3e4,
    maxAttempts = 3,
    relays,
    rtcConfig,
    resume,
    signal,
    onStatus = () => {
    },
    signalerFactory = createNostrSignaler,
    dynamicRoomFactory = createNostrDynamicRoom,
    ...dynamicOptions
  } = {}) {
    const OWNER = this;
    this.#namespace = namespace;
    this.#simulationVersion = simulationVersion;
    this.#maxPlayers = maxPlayers;
    this.#discoveryMs = discoveryMs;
    this.#totalTimeoutMs = totalTimeoutMs;
    this.#leaseMs = leaseMs;
    this.#reservationMs = reservationMs;
    this.#maxAttempts = maxAttempts;
    this.#relays = relays;
    this.#rtcConfig = rtcConfig;
    this.#resume = resume;
    this.#signal = signal;
    this.#onStatus = onStatus;
    this.#signalerFactory = signalerFactory;
    this.#dynamicRoomFactory = dynamicRoomFactory;
    this.#dynamicOptions = dynamicOptions;
    if (typeof this.#namespace !== "string" || !this.#namespace.trim() || ENCODER.encode(this.#namespace + ":public-v1").length > 128) {
      throw new TypeError("public room namespace");
    }
    if (typeof this.#simulationVersion !== "string" || !this.#simulationVersion.length || ENCODER.encode(this.#simulationVersion).length > 128) {
      throw new TypeError("public simulationVersion");
    }
    INTEGER(this.#maxPlayers, "maxPlayers", 1, 5);
    INTEGER(this.#discoveryMs, "discoveryMs", 10, 3e4);
    INTEGER(this.#totalTimeoutMs, "totalTimeoutMs", 10, 12e4);
    INTEGER(this.#leaseMs, "leaseMs", 100, 6e4);
    INTEGER(this.#reservationMs, "reservationMs", 100, 12e4);
    INTEGER(this.#maxAttempts, "maxAttempts", 1, 8);
    if ([this.#onStatus, this.#signalerFactory, this.#dynamicRoomFactory].some((fn) => typeof fn !== "function")) {
      throw new TypeError("public room capability");
    }
    if (this.#resume) {
      INTEGER(this.#resume.lifetimeMs ?? 8 * 60 * 60 * 1e3, "resume lifetimeMs", 1e3, 864e5);
      if (this.#resume.reset !== void 0 && typeof this.#resume.reset !== "boolean") {
        throw new TypeError("resume reset");
      }
      if (this.#resume.key !== void 0 && (typeof this.#resume.key !== "string" || !this.#resume.key.length || this.#resume.key.length > 500)) {
        throw new TypeError("resume key");
      }
    }
    if (this.#signal?.aborted) {
      throw PublicRoom.error("PUBLIC_ABORTED", "public room aborted");
    }
    this.#started = NOW_MS();
    this.#startedWallAt = Date.now();
    this.#controller = new AbortController();
    this.#directory = /* @__PURE__ */ new Map();
    this.#reservations = /* @__PURE__ */ new Map();
    this.#publications = /* @__PURE__ */ new Map();
    this.#ephemeral = await createRoomResumeIdentity(
      {
        adapter: memoryAdapter()
      },
      {
        namespace: this.#namespace,
        room: "0000",
        onWriteFailure: this.#writeFailed("identity")
      }
    );
    this.#disposed = false;
    this.#everAdmitted = false;
    this.#resumeForgotten = false;
    this.#nextAdvertisement = 0;
    this.#sequence = 0;
    this.#generation = 0;
    this.#timerWaiters = /* @__PURE__ */ new Map();
    this.#observers = /* @__PURE__ */ new Set();
    if (this.#resume) {
      const POINTER_KEY = `${this.#resume.key ?? `bloom-gamekit:public-v2:${this.#namespace}:${this.#simulationVersion}`}:pointer`;
      if (POINTER_KEY.length > 512) {
        this.#ephemeral.identity.close();
        throw new TypeError("public resume key");
      }
      this.#pointerRecord = createResumeRecord({
        adapter: this.#resume.adapter,
        key: POINTER_KEY,
        version: 1,
        create: () => ({ pointer: null }),
        validate(data) {
          const VALUE = data?.pointer;
          if (VALUE !== null && (!VALUE || typeof VALUE !== "object" || VALUE.namespace !== OWNER.#namespace || VALUE.simulationVersion !== OWNER.#simulationVersion || !/^\d{4}$/.test(VALUE.room) || !PublicRoom.idValid(VALUE.sessionId) || !Number.isSafeInteger(VALUE.expiresAt))) {
            throw new TypeError("public resume pointer");
          }
        }
      });
      try {
        if (this.#resume.reset) {
          let old = null;
          try {
            ({ pointer: old } = await this.#pointerRecord.open(false));
          } catch (error) {
            if (!(error instanceof SaveError && error.kind === "unreadable")) {
              throw error;
            }
          }
          if (old) {
            await RESET_ROOM_RESUME(this.#scopedResume(old.room), {
              namespace: this.#namespace,
              room: old.room
            });
          }
          await this.#pointerRecord.open(true);
        } else {
          let unreadable = false;
          try {
            ({ pointer: this.#pointer } = await this.#pointerRecord.open(false));
          } catch (error) {
            unreadable = error instanceof SaveError && error.kind === "unreadable";
            if (!unreadable) {
              throw error;
            }
          }
          if (unreadable || this.#pointer && (this.#pointer.expiresAt <= Date.now() || this.#pointer.expiresAt > Date.now() + 864e5)) {
            throw PublicRoom.error(
              "PUBLIC_RESUME_INVALID",
              "invalid or expired public resume pointer; explicitly reset for a fresh room"
            );
          }
          this.#storedUntil = this.#pointer?.expiresAt;
        }
      } catch (error) {
        this.#ephemeral.identity.close();
        this.#pointerRecord.release();
        throw error;
      }
    }
    this.#signal?.addEventListener("abort", this.#abort, {
      once: true
    });
    this.#setupTimer = setTimeout(() => this.#close("public room total timeout"), this.#totalTimeoutMs);
    try {
      await this.#openDirectory(this.#ephemeral.identity);
      if (this.#pointer) {
        this.#status("public-resuming", {
          room: this.#pointer.room
        });
        await this.#connect(this.#pointer, true);
      } else {
        let lastError;
        const TRIED = /* @__PURE__ */ new Set();
        for (let attempt = 0; attempt < this.#maxAttempts && !this.#room; attempt++) {
          const AVAILABLE = await this.#discover(), LEASE = AVAILABLE.find((value) => !TRIED.has(`${value.sessionId}:${value.epoch}`));
          if (!LEASE && AVAILABLE.length) {
            lastError ??= PublicRoom.error(
              "PUBLIC_NO_ROOM",
              "available public rooms did not accept this connection"
            );
            break;
          }
          if (!LEASE) {
            this.#status("public-hosting");
            await this.#connect(null);
            break;
          }
          TRIED.add(`${LEASE.sessionId}:${LEASE.epoch}`);
          this.#status("public-joining", {
            room: LEASE.room,
            sessionId: LEASE.sessionId
          });
          try {
            await this.#connect(LEASE);
          } catch (cause) {
            lastError = cause;
            await this.#release();
            await this.#openDirectory(this.#ephemeral.identity);
            this.#status("public-attempt-failed", {
              reason: cause.message
            });
          }
        }
        if (!this.#room) {
          throw lastError ?? this.#fail();
        }
      }
      await this.#savePointer();
      this.#removeRoom = this.#room.subscribe((event) => {
        if (event.type === "peer-failed" || event.type === "peer-disconnected") {
          if (this.#reservations.delete(event.peerId)) {
            this.#background(this.#advertise());
          }
        }
        if (event.type === "room-closed") {
          this.#close(event.reason);
        }
      });
      await this.#bounded(this.#advertise(), this.#remaining(), this.#fail());
      clearTimeout(this.#setupTimer);
      this.#interval = setInterval(
        () => {
          if (this.#disposed) {
            return;
          }
          this.#prune();
          if (Date.now() >= this.#nextAdvertisement) {
            this.#nextAdvertisement = Date.now() + Math.max(30, Math.floor(this.#leaseMs / 3));
            this.#background(this.#advertise());
          }
        },
        Math.max(10, Math.min(1e3, Math.floor(this.#leaseMs / 3)))
      );
      this.#interval.unref?.();
      const CAPABILITY = {};
      for (const KEY2 of Object.keys(this.#room)) {
        Object.defineProperty(CAPABILITY, KEY2, {
          enumerable: true,
          configurable: true,
          get: () => this.#room[KEY2]
        });
      }
      Object.defineProperties(CAPABILITY, {
        close: {
          enumerable: true,
          configurable: true,
          value: this.#close
        },
        setRoster: {
          enumerable: true,
          configurable: true,
          value(value) {
            OWNER.#room.setRoster(value);
            OWNER.#prune();
            OWNER.#savePointer(true)?.catch(OWNER.#writeFailed("pointer"));
            OWNER.#background(OWNER.#advertise());
          }
        },
        forgetResume: {
          enumerable: true,
          configurable: true,
          value() {
            OWNER.#resumeForgotten = true;
            OWNER.#room.forgetResume?.();
            if (OWNER.#resume) {
              OWNER.#writePointer(null).catch(OWNER.#writeFailed("pointer"));
            }
          }
        },
        publicMetrics: {
          enumerable: true,
          get: () => ({
            directoryEntries: this.#directory.size,
            pendingReservations: this.#reservations.size,
            pendingPublications: this.#publications.size
          })
        },
        subscribe: {
          enumerable: true,
          configurable: true,
          value(fn) {
            if (typeof fn !== "function" || OWNER.#disposed) {
              throw new TypeError("public room subscriber");
            }
            const REMOVE = OWNER.#room.subscribe(fn);
            OWNER.#observers.add(fn);
            return () => {
              REMOVE();
              OWNER.#observers.delete(fn);
            };
          }
        }
      });
      this.#status("public-room-ready", {
        room: this.#room.room,
        sessionId: this.#room.sessionId
      });
      return CAPABILITY;
    } catch (cause) {
      this.#close(cause.message);
      throw cause;
    }
  }
  #writeFailed(record) {
    return (error) => this.#status("resume-save-failed", {
      record,
      reason: error.message,
      error
    });
  }
  #shared(identity) {
    return {
      id: identity.id,
      sign: (...args) => identity.sign(...args),
      close() {
      }
    };
  }
  #status(type, detail = {}) {
    const EVENT = {
      type,
      ...detail
    };
    try {
      (0, this.#onStatus)(EVENT);
    } catch {
    }
    for (const FN of [...this.#observers]) {
      try {
        FN(EVENT);
      } catch {
      }
    }
  }
  #remaining() {
    return Math.max(0, Math.floor(this.#totalTimeoutMs - (NOW_MS() - this.#started)));
  }
  #scopedResume(code) {
    return this.#resume ? {
      ...this.#resume,
      ...this.#resume.key ? {
        key: `${this.#resume.key}:${code}`
      } : {}
    } : void 0;
  }
  #fail(message) {
    return PublicRoom.error("PUBLIC_TIMEOUT", message ?? "public room total timeout");
  }
  #wait(ms) {
    if (this.#disposed) {
      return Promise.reject(PublicRoom.error("PUBLIC_CLOSED", "public room closed"));
    }
    return new Promise((resolve, reject) => {
      const TIMER = setTimeout(
        () => {
          this.#timerWaiters.delete(TIMER);
          resolve();
        },
        Math.max(1, ms)
      );
      this.#timerWaiters.set(TIMER, reject);
    });
  }
  #bounded(promise, ms, reason) {
    let timer;
    const DEADLINE = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(reason), Math.max(1, ms));
      this.#timerWaiters.set(timer, reject);
    });
    return Promise.race([promise, DEADLINE]).finally(() => {
      clearTimeout(timer);
      this.#timerWaiters.delete(timer);
    });
  }
  #close = (reason = "public room closed") => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    clearTimeout(this.#setupTimer);
    clearInterval(this.#interval);
    this.#removeRoom?.();
    this.#removeDirectory?.();
    this.#controller.abort();
    this.#signal?.removeEventListener("abort", this.#abort);
    const PENDING = this.#reservationWaiter;
    this.#reservationWaiter = null;
    PENDING?.reject(PublicRoom.error("PUBLIC_CLOSED", reason));
    for (const [TIMER, REJECT] of this.#timerWaiters) {
      clearTimeout(TIMER);
      REJECT(PublicRoom.error("PUBLIC_CLOSED", reason));
    }
    this.#timerWaiters.clear();
    this.#directorySignaler?.close();
    this.#room?.close();
    this.#ephemeral.forget();
    this.#ephemeral.identity.close();
    this.#pointerRecord?.release();
    this.#directory.clear();
    this.#reservations.clear();
    this.#publications.clear();
    this.#status("public-room-closed", {
      reason
    });
    this.#observers.clear();
  };
  #abort = () => {
    this.#close("public room aborted");
  };
  #publish(to, op, extra = {}, key = `${to}:${op}`) {
    if (this.#disposed || !this.#directorySignaler) {
      return Promise.reject(PublicRoom.error("PUBLIC_CLOSED", "public directory closed"));
    }
    if (this.#publications.has(key)) {
      return this.#publications.get(key);
    }
    if (this.#publications.size >= PUBLICATION_LIMIT) {
      return Promise.reject(PublicRoom.error("PUBLIC_CAPACITY", "public directory publication capacity"));
    }
    const CHANNEL = this.#directorySignaler, PROMISE = Promise.resolve().then(
      () => CHANNEL.send(to, {
        type: "group",
        mode: "public-directory",
        version: 1,
        protocol: PROTOCOL_VERSION,
        simulationVersion: this.#simulationVersion,
        maxPlayers: this.#maxPlayers,
        op,
        ...extra
      })
    ).finally(() => {
      if (this.#publications.get(key) === PROMISE) {
        this.#publications.delete(key);
      }
    });
    this.#publications.set(key, PROMISE);
    return PROMISE;
  }
  #prune() {
    const NOW = Date.now();
    for (const [ID, LEASE] of this.#directory) {
      if ((LEASE.refreshUntil ?? LEASE.expiresAt) <= NOW) {
        this.#directory.delete(ID);
      }
    }
    for (const [ID, SEAT] of this.#reservations) {
      if (!this.#room || this.#room.players.includes(ID) || SEAT.expiresAt <= NOW || this.#room.coordinatorId !== this.#room.localPlayerId) {
        this.#reservations.delete(ID);
        if (this.#room && !this.#room.players.includes(ID)) {
          this.#room.disconnect(ID);
        }
      }
    }
  }
  #advertise(to = "*") {
    if (!this.#room || this.#room.closed || this.#room.joining || this.#room.coordinatorId !== this.#room.localPlayerId) {
      return Promise.resolve();
    }
    this.#prune();
    const ISSUED_AT = Date.now();
    return this.#publish(to, "lease", {
      room: this.#room.room,
      sessionId: this.#room.sessionId,
      coordinatorId: this.#room.coordinatorId,
      players: [...this.#room.players],
      epoch: this.#room.epoch,
      sequence: ++this.#sequence,
      issuedAt: ISSUED_AT,
      expiresAt: ISSUED_AT + this.#leaseMs,
      committed: this.#room.players.length,
      pending: this.#reservations.size
    });
  }
  #background(promise) {
    return promise.catch((cause) => {
      if (!this.#disposed) {
        this.#status("public-directory-error", {
          reason: cause.message
        });
      }
    });
  }
  #receive({ from, to, message: m } = {}) {
    if (this.#disposed || !PublicRoom.idValid(from) || from === this.#directoryId || !["*", this.#directoryId].includes(to) || !m || m.type !== "group" || m.mode !== "public-directory" || m.version !== 1 || m.protocol !== PROTOCOL_VERSION || m.simulationVersion !== this.#simulationVersion || m.maxPlayers !== this.#maxPlayers) {
      return;
    }
    const NOW = Date.now();
    if (m.op === "lease") {
      if (!/^\d{4}$/.test(m.room) || !PublicRoom.idValid(m.sessionId) || m.coordinatorId !== from || !Number.isSafeInteger(m.epoch) || m.epoch < 0 || m.epoch > 65534 || !Number.isSafeInteger(m.sequence) || m.sequence < 1 || !Number.isSafeInteger(m.issuedAt) || m.issuedAt > NOW + 1e3 || !Number.isSafeInteger(m.expiresAt) || m.expiresAt <= NOW || m.expiresAt <= m.issuedAt || m.expiresAt - m.issuedAt > 6e4 || !Array.isArray(m.players) || m.players.length < 1 || m.players.length > this.#maxPlayers || m.players.some((id) => !PublicRoom.idValid(id)) || new Set(m.players).size !== m.players.length || !m.players.includes(from) || m.committed !== m.players.length || !Number.isSafeInteger(m.pending) || m.pending < 0 || m.pending + m.committed > this.#maxPlayers) {
        return;
      }
      this.#prune();
      const PRIOR = this.#directory.get(m.sessionId);
      if (PRIOR && (m.room !== PRIOR.room || m.epoch < PRIOR.epoch || m.epoch === PRIOR.epoch && (PRIOR.refreshAfter || m.coordinatorId !== PRIOR.coordinatorId || m.sequence <= PRIOR.sequence))) {
        return;
      }
      if (PRIOR && m.epoch > PRIOR.epoch && !PRIOR.players.includes(from)) {
        PRIOR.refreshAfter ??= PRIOR.expiresAt;
        PRIOR.refreshUntil ??= PRIOR.refreshAfter + 6e4;
        if (NOW < PRIOR.refreshAfter || m.issuedAt < PRIOR.refreshAfter) {
          return;
        }
      }
      if (!this.#directory.has(m.sessionId) && this.#directory.size >= DIRECTORY_LIMIT) {
        return;
      }
      this.#directory.set(m.sessionId, {
        room: m.room,
        sessionId: m.sessionId,
        coordinatorId: from,
        players: [...m.players],
        epoch: m.epoch,
        sequence: m.sequence,
        issuedAt: m.issuedAt,
        expiresAt: m.expiresAt,
        committed: m.committed,
        pending: m.pending
      });
      return;
    }
    if (m.op === "discover") {
      this.#background(this.#advertise());
      return;
    }
    if (m.op === "grant" || m.op === "deny") {
      const PENDING = this.#reservationWaiter;
      if (!PENDING || to !== this.#directoryId || from !== PENDING.lease.coordinatorId || m.sessionId !== PENDING.lease.sessionId || m.requestId !== PENDING.requestId || m.epoch !== PENDING.lease.epoch) {
        return;
      }
      if (m.op === "deny") {
        this.#reservationWaiter = null;
        PENDING.reject(
          m.reason === "stale-epoch" ? PublicRoom.error("PUBLIC_STALE_LEASE", "public room lease advanced; retry discovery") : PublicRoom.error("PUBLIC_RESERVED", "public room has no available reservation")
        );
      } else if (Number.isSafeInteger(m.expiresAt) && m.expiresAt > NOW && m.expiresAt <= NOW + 12e4) {
        this.#reservationWaiter = null;
        PENDING.resolve({
          expiresAt: m.expiresAt
        });
      }
      return;
    }
    if (!this.#room || this.#room.closed || this.#room.coordinatorId !== this.#room.localPlayerId || m.sessionId !== this.#room.sessionId || to !== this.#directoryId || !PublicRoom.idValid(m.requestId)) {
      return;
    }
    this.#prune();
    if (m.op === "release") {
      const SEAT = this.#reservations.get(from);
      if (SEAT?.requestId === m.requestId) {
        this.#reservations.delete(from);
        if (!this.#room.players.includes(from)) {
          this.#room.disconnect(from);
        }
        this.#background(this.#advertise());
      }
      return;
    }
    if (m.op !== "reserve" || !Number.isSafeInteger(m.expiresAt) || m.expiresAt <= NOW || m.expiresAt > NOW + 12e4) {
      return;
    }
    if (m.epoch !== this.#room.epoch) {
      if (Number.isSafeInteger(m.epoch) && m.epoch >= 0 && m.epoch < this.#room.epoch) {
        this.#background(this.#advertise(from));
        this.#background(
          this.#publish(from, "deny", {
            sessionId: this.#room.sessionId,
            epoch: m.epoch,
            requestId: m.requestId,
            reason: "stale-epoch"
          })
        );
      }
      return;
    }
    let seat = this.#reservations.get(from);
    if (this.#room.players.includes(from)) {
      this.#background(
        this.#publish(from, "grant", {
          sessionId: this.#room.sessionId,
          epoch: this.#room.epoch,
          requestId: m.requestId,
          expiresAt: NOW + this.#reservationMs
        })
      );
      return;
    }
    if (!seat && this.#room.players.length + this.#reservations.size < this.#maxPlayers) {
      seat = {
        requestId: m.requestId,
        expiresAt: Math.min(NOW + this.#reservationMs, m.expiresAt),
        epoch: this.#room.epoch
      };
      this.#reservations.set(from, seat);
    }
    if (seat) {
      seat.requestId = m.requestId;
      this.#background(
        this.#publish(from, "grant", {
          sessionId: this.#room.sessionId,
          epoch: this.#room.epoch,
          requestId: m.requestId,
          expiresAt: seat.expiresAt
        })
      );
    } else {
      this.#background(
        this.#publish(from, "deny", {
          sessionId: this.#room.sessionId,
          epoch: this.#room.epoch,
          requestId: m.requestId
        })
      );
    }
    this.#background(this.#advertise());
  }
  async #openDirectory(identity) {
    if (this.#directorySignaler && this.#directoryId === identity.id) {
      return;
    }
    this.#removeDirectory?.();
    this.#directorySignaler?.close();
    this.#publications.clear();
    const CURRENT = ++this.#generation;
    const SETUP = Promise.resolve().then(
      () => (0, this.#signalerFactory)({
        room: "0000",
        namespace: this.#namespace + ":public-v1",
        relays: this.#relays,
        timeoutMs: Math.max(1, Math.min(1e4, this.#remaining())),
        signal: this.#controller.signal,
        onStatus: this.#onStatus,
        maxVerificationsPerSecond: 32,
        verificationBurst: 20,
        identity: this.#shared(identity)
      })
    ).then((value) => {
      if (this.#disposed || CURRENT !== this.#generation) {
        value?.close?.();
        throw PublicRoom.error("PUBLIC_CLOSED", "public directory closed");
      }
      return value;
    });
    try {
      this.#directorySignaler = await this.#bounded(SETUP, this.#remaining(), this.#fail());
    } catch (cause) {
      throw PublicRoom.error("PUBLIC_RELAY_UNAVAILABLE", "public directory relay unavailable: " + cause.message);
    }
    if (this.#directorySignaler?.id !== identity.id || ["send", "subscribe", "close"].some((k) => typeof this.#directorySignaler?.[k] !== "function")) {
      throw new TypeError("public signaler capability");
    }
    this.#directoryId = identity.id;
    this.#removeDirectory = this.#directorySignaler.subscribe((envelope) => {
      try {
        this.#receive(envelope);
      } catch (cause) {
        this.#status("public-directory-error", {
          reason: cause.message
        });
      }
    });
  }
  async #discover() {
    this.#status("public-discovering");
    try {
      await this.#bounded(this.#publish("*", "discover"), this.#remaining(), this.#fail());
    } catch (cause) {
      throw PublicRoom.error("PUBLIC_RELAY_UNAVAILABLE", "public directory relay unavailable: " + cause.message);
    }
    await this.#wait(Math.min(this.#discoveryMs, this.#remaining()));
    try {
      await this.#bounded(this.#publish("*", "discover"), this.#remaining(), this.#fail());
    } catch (cause) {
      throw PublicRoom.error("PUBLIC_RELAY_UNAVAILABLE", "public directory relay unavailable: " + cause.message);
    }
    this.#prune();
    const AVAILABLE = [...this.#directory.values()].filter((lease) => !lease.refreshAfter && lease.committed + lease.pending < this.#maxPlayers).sort((a, b) => b.committed - a.committed || a.sessionId.localeCompare(b.sessionId));
    if (!AVAILABLE.length && [...this.#directory.values()].some((lease) => lease.refreshAfter)) {
      throw PublicRoom.error(
        "PUBLIC_HANDOVER_PENDING",
        "public room coordinator changed; waiting for a fresh lease after prior expiry"
      );
    }
    return AVAILABLE;
  }
  async #reserve(lease) {
    const REQUEST_ID = PublicRoom.randomId(), EXPIRES_AT = Date.now() + Math.min(this.#remaining(), this.#reservationMs);
    let resolve;
    let reject;
    const RESPONSE = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    this.#reservationWaiter = {
      lease,
      requestId: REQUEST_ID,
      resolve,
      reject
    };
    RESPONSE.catch(() => {
    });
    this.#selected = {
      ...lease,
      requestId: REQUEST_ID
    };
    const ATTEMPT_MS = Math.min(this.#remaining(), Math.max(250, this.#discoveryMs * 2));
    try {
      await this.#bounded(
        this.#publish(lease.coordinatorId, "reserve", {
          sessionId: lease.sessionId,
          epoch: lease.epoch,
          requestId: REQUEST_ID,
          expiresAt: EXPIRES_AT
        }),
        ATTEMPT_MS,
        PublicRoom.error("PUBLIC_RESERVATION_TIMEOUT", "public reservation timeout")
      );
      await this.#bounded(
        RESPONSE,
        ATTEMPT_MS,
        PublicRoom.error("PUBLIC_RESERVATION_TIMEOUT", "public reservation timeout")
      );
    } finally {
      if (this.#reservationWaiter?.requestId === REQUEST_ID) {
        this.#reservationWaiter = null;
      }
    }
  }
  async #release() {
    if (!this.#selected?.requestId || this.#disposed) {
      return;
    }
    const PRIOR = this.#selected;
    this.#selected = null;
    try {
      await this.#bounded(
        this.#publish(PRIOR.coordinatorId, "release", {
          sessionId: PRIOR.sessionId,
          epoch: PRIOR.epoch,
          requestId: PRIOR.requestId
        }),
        Math.min(this.#remaining(), 1e3),
        this.#fail()
      );
    } catch {
    }
  }
  #savePointer(committed = false) {
    if (!this.#resume || !this.#room || this.#resumeForgotten) {
      return void 0;
    }
    if (this.#room.players.includes(this.#room.localPlayerId)) {
      this.#everAdmitted = true;
    }
    if (committed && this.#everAdmitted && !this.#room.players.includes(this.#room.localPlayerId)) {
      this.#resumeForgotten = true;
      return this.#writePointer(null);
    }
    if (this.#room.joining) {
      return void 0;
    }
    this.#storedUntil ??= this.#startedWallAt + (this.#resume.lifetimeMs ?? 8 * 60 * 60 * 1e3);
    return this.#writePointer({
      namespace: this.#namespace,
      simulationVersion: this.#simulationVersion,
      room: this.#room.room,
      sessionId: this.#room.sessionId,
      expiresAt: this.#storedUntil
    });
  }
  #writePointer(value) {
    return this.#pointerRecord.write((draft) => {
      draft.pointer = value;
    });
  }
  async #connect(lease, restoring = false) {
    const CODE = lease?.room ?? PublicRoom.randomRoom();
    let cancelled = false;
    const ATTEMPT_CONTROLLER = new AbortController(), ABORT_ATTEMPT = () => ATTEMPT_CONTROLLER.abort();
    this.#controller.signal.addEventListener("abort", ABORT_ATTEMPT, {
      once: true
    });
    if (this.#controller.signal.aborted) {
      ABORT_ATTEMPT();
    }
    const ATTEMPT_TIMEOUT = Math.max(
      1,
      Math.min(
        this.#remaining(),
        restoring ? this.#totalTimeoutMs : Math.max(this.#discoveryMs * 2, this.#dynamicOptions.peerTimeoutMs ?? 2e4)
      )
    );
    const PENDING = Promise.resolve().then(
      () => (0, this.#dynamicRoomFactory)({
        ...this.#dynamicOptions,
        role: lease ? "join" : "host",
        room: CODE,
        namespace: this.#namespace,
        maxPlayers: this.#maxPlayers,
        timeoutMs: ATTEMPT_TIMEOUT,
        relays: this.#relays,
        rtcConfig: this.#rtcConfig,
        resume: this.#scopedResume(CODE),
        signal: ATTEMPT_CONTROLLER.signal,
        onStatus: this.#onStatus,
        expectedSessionId: lease?.sessionId,
        authorizeJoin: (id) => {
          this.#prune();
          return !!this.#room && this.#room.coordinatorId === this.#room.localPlayerId && this.#reservations.has(id);
        },
        signalerFactory: async (options) => {
          const IDENTITY = options.identity ?? this.#ephemeral.identity;
          await this.#openDirectory(IDENTITY);
          if (ATTEMPT_CONTROLLER.signal.aborted) {
            throw PublicRoom.error("PUBLIC_CLOSED", "public attempt aborted");
          }
          if (lease && !restoring) {
            await this.#reserve(lease);
          }
          const VALUE = await (0, this.#signalerFactory)({
            ...options,
            identity: this.#shared(IDENTITY)
          });
          if (this.#disposed) {
            VALUE?.close?.();
          }
          return VALUE;
        }
      })
    ).then((result2) => {
      if (this.#disposed || cancelled) {
        result2?.close?.();
      }
      return result2;
    });
    let result;
    try {
      result = await this.#bounded(
        PENDING,
        ATTEMPT_TIMEOUT,
        this.#fail("public room connection attempt timeout")
      );
    } catch (cause) {
      cancelled = true;
      ATTEMPT_CONTROLLER.abort();
      this.#controller.signal.removeEventListener("abort", ABORT_ATTEMPT);
      throw cause;
    }
    if (this.#disposed) {
      result?.close?.();
      throw this.#fail();
    }
    this.#room = result;
    if (lease && this.#room.sessionId !== lease.sessionId || this.#room.localPlayerId !== this.#directoryId) {
      this.#room.close();
      this.#room = null;
      throw PublicRoom.error("PUBLIC_SCOPE", "public room identity/session mismatch");
    }
    return this.#room;
  }
};

// modules/transport/websocket.js
function createWebSocketTransport(...args) {
  return new WebSocketTransport().open(...args);
}
var WebSocketTransport = class {
  #socket;
  #maxMessageBytes;
  #maxBufferedBytes;
  #onError;
  #listeners;
  #statusListeners;
  #closed;
  #failed;
  #lastState;
  open({ socket, maxMessageBytes = 1024 * 1024, maxBufferedBytes = 2 * 1024 * 1024, onError = () => {
  } } = {}) {
    const OWNER = this;
    this.#socket = socket;
    this.#maxMessageBytes = maxMessageBytes;
    this.#maxBufferedBytes = maxBufferedBytes;
    this.#onError = onError;
    if (!this.#socket || typeof this.#socket.send !== "function" || typeof this.#socket.addEventListener !== "function" || typeof this.#socket.removeEventListener !== "function" || typeof this.#socket.close !== "function" || typeof this.#onError !== "function") {
      throw new TypeError("WebSocket transport configuration");
    }
    INTEGER(this.#maxMessageBytes, "WebSocket message limit", 1, 16 * 1024 * 1024);
    INTEGER(this.#maxBufferedBytes, "WebSocket buffer limit", this.#maxMessageBytes, 64 * 1024 * 1024);
    this.#listeners = /* @__PURE__ */ new Set();
    this.#statusListeners = /* @__PURE__ */ new Set();
    this.#closed = false;
    this.#failed = false;
    this.#socket.binaryType = "arraybuffer";
    this.#socket.addEventListener("message", this.#onMessage);
    this.#socket.addEventListener("open", this.#notify);
    this.#socket.addEventListener("close", this.#notify);
    this.#socket.addEventListener("error", this.#onSocketError);
    this.#lastState = this.#state();
    return {
      get state() {
        return OWNER.#state();
      },
      get bufferedAmount() {
        return OWNER.#socket.bufferedAmount ?? 0;
      },
      send: this.#send,
      subscribe: this.#subscribeAction,
      subscribeStatus: this.#subscribeStatus,
      close: this.#close
    };
  }
  #report(error) {
    try {
      (0, this.#onError)(error);
    } catch {
    }
  }
  #state() {
    if (this.#closed) {
      return "closed";
    }
    if (this.#failed) {
      return "failed";
    }
    if (this.#socket.readyState === 1) {
      return "open";
    }
    return this.#socket.readyState === 0 ? "connecting" : "closed";
  }
  #notify = () => {
    const STATE = this.#state();
    if (this.#lastState === STATE) {
      return;
    }
    this.#lastState = STATE;
    for (const LISTENER of this.#statusListeners) {
      try {
        LISTENER(STATE);
      } catch (error) {
        this.#report(error);
      }
    }
  };
  #onMessage = (event) => {
    if (this.#state() !== "open") {
      return;
    }
    let data;
    try {
      data = BYTES(event.data);
      if (!data.length || data.length > this.#maxMessageBytes) {
        throw new RangeError("WebSocket message size");
      }
    } catch (error) {
      this.#report(error);
      return;
    }
    for (const LISTENER of this.#listeners) {
      try {
        LISTENER(data.slice());
      } catch (error) {
        this.#report(error);
      }
    }
  };
  #onSocketError = () => {
    this.#failed = true;
    this.#notify();
    this.#report(new Error("WebSocket connection failed"));
  };
  #subscribe(set, listener) {
    if (this.#closed || typeof listener !== "function") {
      throw new TypeError("WebSocket transport subscriber");
    }
    set.add(listener);
    return () => set.delete(listener);
  }
  #send = (data) => {
    const DATA = BYTES(data);
    if (!DATA.length || DATA.length > this.#maxMessageBytes) {
      throw new RangeError("WebSocket message size");
    }
    if (this.#state() !== "open" || (this.#socket.bufferedAmount ?? 0) + DATA.length > this.#maxBufferedBytes) {
      return false;
    }
    try {
      return this.#socket.send(DATA) !== false;
    } catch (error) {
      this.#failed = true;
      this.#notify();
      this.#report(error);
      return false;
    }
  };
  #subscribeAction = (listener) => this.#subscribe(this.#listeners, listener);
  #subscribeStatus = (listener) => this.#subscribe(this.#statusListeners, listener);
  #close = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#socket.removeEventListener("message", this.#onMessage);
    this.#socket.removeEventListener("open", this.#notify);
    this.#socket.removeEventListener("close", this.#notify);
    this.#socket.removeEventListener("error", this.#onSocketError);
    this.#notify();
    this.#listeners.clear();
    this.#statusListeners.clear();
    if (this.#socket.readyState < 2) {
      this.#socket.close();
    }
  };
};

// modules/transport/worker-websocket.js
var WorkerWebsocket = class {
  /** Create one Worker-owned WebSocket, optionally mirroring selected binary frame kinds. */
  static createWorkerWebSocket(url, { mirrorKinds = [], slots = 32, slotBytes = 4096 } = {}) {
    if (!Array.isArray(mirrorKinds) || !mirrorKinds.every((kind) => Number.isInteger(kind) && kind >= 0 && kind <= 255)) {
      throw new TypeError("mirrorKinds must be a list of bytes");
    }
    if (!Number.isSafeInteger(slots) || slots < 1 || slots > 1024 || !Number.isSafeInteger(slotBytes) || slotBytes < 1 || slots * slotBytes > MAX_SHARED_BYTES) {
      throw new RangeError("Invalid WebSocket mirror capacity");
    }
    if (typeof Worker !== "function" || typeof URL.createObjectURL !== "function" || mirrorKinds.length && (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer !== "function")) {
      return null;
    }
    const ADDRESS = new URL(url, globalThis.location?.href);
    if (ADDRESS.protocol === "http:") {
      ADDRESS.protocol = "ws:";
    } else if (ADDRESS.protocol === "https:") {
      ADDRESS.protocol = "wss:";
    }
    if (!["ws:", "wss:"].includes(ADDRESS.protocol) || ADDRESS.hash) {
      throw new DOMException("Invalid WebSocket URL", "SyntaxError");
    }
    let workerUrl;
    let worker;
    try {
      const RING = mirrorKinds.length ? {
        meta: new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * (2 + slots * 2))),
        arrivals: new Float64Array(new SharedArrayBuffer(Float64Array.BYTES_PER_ELEMENT * slots)),
        payloads: new Uint8Array(new SharedArrayBuffer(slots * slotBytes)),
        count: slots,
        slotBytes
      } : null;
      workerUrl = URL.createObjectURL(new Blob([`(${runWorker.toString()})();`], { type: "text/javascript" }));
      worker = new Worker(workerUrl);
      return new WorkerWebSocket(worker, ADDRESS.href, RING, mirrorKinds);
    } catch {
      worker?.terminate();
      return null;
    } finally {
      if (workerUrl !== void 0) {
        URL.revokeObjectURL(workerUrl);
      }
    }
  }
};
var CREATE_WORKER_WEB_SOCKET = WorkerWebsocket.createWorkerWebSocket;
var CONNECTING = 0;
var OPEN = 1;
var CLOSING = 2;
var CLOSED = 3;
var SEQUENCE_LIMIT = 2147483647;
var MAX_SHARED_BYTES = 8 * 1024 * 1024;
function runWorker() {
  let socket;
  let sequence = 0;
  let drainTimer = null;
  function observeDrain() {
    drainTimer = null;
    if (socket.readyState !== 1) {
      return;
    }
    const BUFFERED_AMOUNT = socket.bufferedAmount;
    self.postMessage({ kind: "buffered", bufferedAmount: BUFFERED_AMOUNT });
    if (BUFFERED_AMOUNT > 0) {
      drainTimer = setTimeout(observeDrain, 16);
    }
  }
  function connect(message) {
    const SHARED = message.shared;
    const META = SHARED && new Int32Array(SHARED.meta);
    const ARRIVALS = SHARED && new Float64Array(SHARED.arrivals);
    const PAYLOADS = SHARED && new Uint8Array(SHARED.payloads);
    const MIRROR = new Uint8Array(256);
    for (const KIND of message.mirrorKinds) {
      MIRROR[KIND] = 1;
    }
    try {
      socket = new WebSocket(message.url);
    } catch {
      self.postMessage({ kind: "error" });
      self.postMessage({ kind: "close", code: 1006, reason: "", wasClean: false });
      return;
    }
    socket.binaryType = "arraybuffer";
    socket.onopen = () => self.postMessage({ kind: "open" });
    socket.onerror = () => self.postMessage({ kind: "error" });
    socket.onclose = ({ code, reason, wasClean }) => {
      clearTimeout(drainTimer);
      self.postMessage({ kind: "close", code, reason, wasClean });
    };
    socket.onmessage = ({ data, origin }) => {
      const ARRIVAL = performance.timeOrigin + performance.now();
      const ORDER = ++sequence;
      const BINARY2 = data instanceof ArrayBuffer;
      if (SHARED && ORDER <= 2147483647) {
        if (BINARY2 && data.byteLength <= SHARED.slotBytes && ORDER - Atomics.load(META, 1) <= SHARED.count) {
          const BYTES2 = new Uint8Array(data);
          if (MIRROR[BYTES2[0]]) {
            const SLOT = (ORDER - 1) % SHARED.count;
            PAYLOADS.set(BYTES2, SLOT * SHARED.slotBytes);
            ARRIVALS[SLOT] = ARRIVAL;
            META[3 + SLOT * 2] = BYTES2.length;
            Atomics.store(META, 2 + SLOT * 2, ORDER);
          }
        }
        Atomics.store(META, 0, ORDER);
      }
      self.postMessage(
        { kind: "message", data, origin, workerArrivalEpochMs: ARRIVAL, order: ORDER },
        BINARY2 ? [data] : []
      );
    };
  }
  self.onmessage = ({ data: message }) => {
    if (message.kind === "connect") {
      connect(message);
    } else if (message.kind === "send") {
      if (socket?.readyState === 1) {
        socket.send(message.data);
      }
      const BUFFERED_AMOUNT = socket?.bufferedAmount ?? 0;
      self.postMessage({ kind: "sent", bytes: message.bytes, bufferedAmount: BUFFERED_AMOUNT });
      if (BUFFERED_AMOUNT > 0 && drainTimer === null) {
        drainTimer = setTimeout(observeDrain, 16);
      }
    } else if (message.kind === "close") {
      socket?.close(message.code, message.reason);
    }
  };
}
var WorkerWebSocket = class extends EventTarget {
  #worker;
  #url;
  #state = CONNECTING;
  #binaryType = "blob";
  #pending = 0;
  #workerBuffered = 0;
  #ring;
  #delivered = 0;
  #polled = 0;
  #dispatching = false;
  #polling = false;
  #encoder = new TextEncoder();
  constructor(worker, url, ring, mirrorKinds) {
    super();
    this.#worker = worker;
    this.#url = url;
    this.#ring = ring;
    worker.onmessage = ({ data }) => this.#receive(data);
    worker.onerror = () => {
      this.dispatchEvent(new Event("error"));
      this.#finish({ code: 1006, reason: "", wasClean: false });
    };
    worker.postMessage({
      kind: "connect",
      url,
      mirrorKinds,
      shared: ring && {
        meta: ring.meta.buffer,
        arrivals: ring.arrivals.buffer,
        payloads: ring.payloads.buffer,
        count: ring.count,
        slotBytes: ring.slotBytes
      }
    });
  }
  get url() {
    return this.#url;
  }
  get readyState() {
    return this.#state;
  }
  get binaryType() {
    return this.#binaryType;
  }
  set binaryType(value) {
    if (value === "blob" || value === "arraybuffer") {
      this.#binaryType = value;
    }
  }
  get bufferedAmount() {
    return this.#pending + this.#workerBuffered;
  }
  #releaseReadCursor() {
    if (this.#ring) {
      Atomics.store(this.#ring.meta, 1, Math.min(SEQUENCE_LIMIT, Math.max(this.#delivered, this.#polled)));
    }
  }
  #finish(message) {
    if (this.#state === CLOSED) {
      return;
    }
    this.#state = CLOSED;
    this.#worker.terminate();
    this.#worker = this.#ring = null;
    this.#pending = this.#workerBuffered = 0;
    this.dispatchEvent(new CloseEvent("close", message));
  }
  #receive(message) {
    switch (message.kind) {
      case "open":
        if (this.#state === CONNECTING) {
          this.#state = OPEN;
          this.dispatchEvent(new Event("open"));
        }
        break;
      case "message": {
        if (this.#state !== OPEN) {
          break;
        }
        const DATA = this.#binaryType === "blob" && message.data instanceof ArrayBuffer ? new Blob([message.data]) : message.data;
        const EVENT = new MessageEvent("message", { data: DATA, origin: message.origin });
        Object.defineProperties(EVENT, {
          workerArrivalEpochMs: { value: message.workerArrivalEpochMs },
          workerSequence: { value: message.order }
        });
        this.#dispatching = true;
        try {
          this.dispatchEvent(EVENT);
        } finally {
          this.#dispatching = false;
          this.#delivered = message.order;
          this.#releaseReadCursor();
        }
        break;
      }
      case "close":
        this.#finish(message);
        break;
      case "error":
        this.dispatchEvent(new Event("error"));
        break;
      case "sent":
        this.#pending -= message.bytes;
        this.#workerBuffered = message.bufferedAmount;
        break;
      case "buffered":
        this.#workerBuffered = message.bufferedAmount;
        break;
    }
  }
  /** Synchronously read contiguous mirrors without suppressing their normal message events. */
  pollEarlyFrames(accept) {
    const RING = this.#ring;
    if (!RING || this.#state !== OPEN || this.#dispatching || this.#polling) {
      return 0;
    }
    const LIMIT = Atomics.load(RING.meta, 0);
    let next = Math.max(this.#delivered, this.#polled) + 1;
    let count = 0;
    this.#polling = true;
    try {
      for (; next <= LIMIT && this.#state === OPEN; next++) {
        const SLOT = (next - 1) % RING.count;
        if (Atomics.load(RING.meta, 2 + SLOT * 2) !== next) {
          break;
        }
        const START = SLOT * RING.slotBytes;
        const BYTES2 = RING.payloads.slice(START, START + RING.meta[3 + SLOT * 2]);
        const ARRIVAL = RING.arrivals[SLOT];
        if (accept(BYTES2.buffer, ARRIVAL, next) === false) {
          break;
        }
        this.#polled = next;
        this.#releaseReadCursor();
        count++;
      }
    } finally {
      this.#polling = false;
    }
    return count;
  }
  send(data) {
    if (this.#state === CONNECTING) {
      throw new DOMException("WebSocket is connecting", "InvalidStateError");
    }
    if (this.#state !== OPEN) {
      return;
    }
    if (ArrayBuffer.isView(data) && typeof SharedArrayBuffer === "function" && data.buffer instanceof SharedArrayBuffer) {
      data = Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    }
    let bytes;
    if (typeof data === "string") {
      bytes = this.#encoder.encode(data).length;
    } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      bytes = data.byteLength;
    } else if (data instanceof Blob) {
      bytes = data.size;
    } else {
      throw new TypeError("Invalid WebSocket payload");
    }
    this.#worker.postMessage({ kind: "send", data, bytes });
    this.#pending += bytes;
  }
  close(code, reason) {
    if (code !== void 0 && code !== 1e3 && !(code >= 3e3 && code <= 4999)) {
      throw new DOMException("Invalid WebSocket close code", "InvalidAccessError");
    }
    if (reason !== void 0 && this.#encoder.encode(String(reason)).length > 123) {
      throw new DOMException("WebSocket close reason is too long", "SyntaxError");
    }
    if (this.#state >= CLOSING) {
      return;
    }
    this.#state = CLOSING;
    this.#worker.postMessage({ kind: "close", code, reason });
  }
};

// modules/transport/multiplayer-availability.js
var MultiplayerAvailabilityRules = class {
  /** Interpret a channel relay close without treating unknown failures as expired seats. */
  static classifyChannelClose(code) {
    switch (code) {
      case CHANNEL_JOIN_CLOSE_CODES.versionMismatch:
        return "version-mismatch";
      case CHANNEL_JOIN_CLOSE_CODES.invalidSession:
        return "invalid-session";
      case CHANNEL_JOIN_CLOSE_CODES.retryLater:
        return "retry-later";
      default:
        return "connection-lost";
    }
  }
  /** Compare the expected wire protocol and optional exact game version. */
  static matchesMultiplayerVersion(local, remote) {
    return typeof local?.protocol === "string" && local.protocol.length > 0 && local.protocol === remote?.protocol && (local.version === void 0 || typeof local.version === "string" && local.version.length > 0 && local.version === remote.version);
  }
  static createHttpMultiplayerProbe({ url, fetchImpl = globalThis.fetch } = {}) {
    const ENDPOINT2 = new URL(url);
    if (!["http:", "https:"].includes(ENDPOINT2.protocol) || typeof fetchImpl !== "function") {
      throw new TypeError("HTTP multiplayer health URL required");
    }
    return async ({ signal }) => {
      const RESPONSE = await fetchImpl(ENDPOINT2.href, {
        signal,
        cache: "no-store",
        credentials: "omit",
        redirect: "error"
      });
      return RESPONSE.ok ? RESPONSE.json() : null;
    };
  }
};
var CLASSIFY_CHANNEL_CLOSE = MultiplayerAvailabilityRules.classifyChannelClose;
var MATCHES_MULTIPLAYER_VERSION = MultiplayerAvailabilityRules.matchesMultiplayerVersion;
var CREATE_HTTP_MULTIPLAYER_PROBE = MultiplayerAvailabilityRules.createHttpMultiplayerProbe;
var CHANNEL_JOIN_CLOSE_CODES = Object.freeze({
  versionMismatch: 4409,
  invalidSession: 4410,
  retryLater: 1013
});
function createMultiplayerAvailability(...args) {
  return new MultiplayerAvailability().open(...args);
}
var MultiplayerAvailability = class {
  #probe;
  #timeoutMs;
  #state;
  #pending;
  #poll;
  #closed;
  #listeners;
  #expected;
  open({ probe, protocol, version, timeoutMs = 2500 } = {}) {
    const OWNER = this;
    this.#probe = probe;
    this.#timeoutMs = timeoutMs;
    if (typeof this.#probe !== "function" || typeof protocol !== "string" || !protocol || version !== void 0 && (typeof version !== "string" || !version) || !Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0) {
      throw new TypeError("Invalid multiplayer availability options");
    }
    this.#state = Object.freeze({ status: "idle", canJoin: false });
    this.#pending = null;
    this.#poll = null;
    this.#closed = false;
    this.#listeners = /* @__PURE__ */ new Set();
    this.#expected = { protocol, version };
    return {
      get state() {
        return OWNER.#state;
      },
      check: this.#check,
      subscribe: this.#subscribe,
      start: this.#start,
      stop: this.#stop,
      close: this.#close
    };
  }
  #set(status) {
    if (this.#state.status === status) {
      return this.#state;
    }
    const NEXT = Object.freeze({ status, canJoin: status === "ready" });
    this.#state = NEXT;
    for (const LISTENER of this.#listeners) {
      try {
        LISTENER(NEXT);
      } catch {
      }
    }
    return NEXT;
  }
  #check = () => {
    if (this.#closed) {
      return Promise.resolve(this.#state);
    }
    if (this.#pending) {
      return this.#pending.result;
    }
    const CONTROLLER = new AbortController();
    let timer;
    const CANCEL = () => CONTROLLER.abort();
    const STOPPED = new Promise((resolve) => {
      CONTROLLER.signal.addEventListener("abort", () => resolve("unavailable"), { once: true });
      timer = setTimeout(CANCEL, this.#timeoutMs);
    });
    const REPORT = Promise.resolve().then(() => (0, this.#probe)({ signal: CONTROLLER.signal })).then(
      (report) => {
        if (!report || typeof report.protocol !== "string" || typeof report.available !== "boolean") {
          return "unavailable";
        }
        if (!MultiplayerAvailabilityRules.matchesMultiplayerVersion(this.#expected, report)) {
          return "incompatible";
        }
        return report.available ? "ready" : "unavailable";
      },
      () => "unavailable"
    );
    const RESULT = Promise.race([REPORT, STOPPED]).then((status) => {
      clearTimeout(timer);
      if (this.#pending?.result !== RESULT) {
        return this.#state;
      }
      this.#pending = null;
      return this.#set(status);
    });
    this.#pending = { result: RESULT, cancel: CANCEL };
    if (this.#state.status === "idle") {
      this.#set("checking");
    }
    return RESULT;
  };
  #stop = () => {
    if (this.#poll !== null) {
      clearInterval(this.#poll);
      this.#poll = null;
    }
  };
  #subscribe = (listener) => {
    if (this.#closed || typeof listener !== "function") {
      throw new TypeError("Invalid multiplayer availability subscriber");
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #start = (intervalMs = 5e3) => {
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new RangeError("Invalid health check interval");
    }
    if (this.#closed || this.#poll !== null) {
      return;
    }
    this.#poll = setInterval(this.#check, intervalMs);
    void this.#check();
  };
  #close = () => {
    this.#closed = true;
    this.#stop();
    this.#pending?.cancel();
    this.#pending = null;
    const CLOSED2 = this.#set("closed");
    this.#listeners.clear();
    return CLOSED2;
  };
};

// modules/transport/guest-profile.js
var GuestProfileRules = class _GuestProfileRules {
  static cleanNickname(value) {
    if (typeof value !== "string" || value.length > 64) {
      return null;
    }
    const TEXT2 = value.normalize("NFC");
    if (!NICKNAME_CHARS.test(TEXT2) || /[\r\n\u2028\u2029]/u.test(TEXT2)) {
      return null;
    }
    const NICKNAME = TEXT2.trim().replace(/ +/g, " ");
    if ([...NICKNAME].length > NICKNAME_MAX || NICKNAME && !/[\p{L}\p{N}]/u.test(NICKNAME)) {
      return null;
    }
    return NICKNAME;
  }
  static wordLengthLimit(words) {
    if (!Array.isArray(words) || !words.length) {
      throw new TypeError("Guest nickname word lists must not be empty");
    }
    let maxLength = 0;
    for (const WORD of words) {
      if (!WORD || _GuestProfileRules.cleanNickname(WORD) !== WORD) {
        throw new TypeError("Invalid guest nickname word");
      }
      maxLength = Math.max(maxLength, [...WORD].length);
    }
    return maxLength;
  }
  /** Generate a display name, not an identity. Use createGuestProfile to persist it. */
  static generateGuestNickname({
    locale = globalThis.navigator?.language ?? "en",
    wordList,
    crypto = globalThis.crypto
  } = {}) {
    const LANGUAGE = String(locale).toLowerCase().split("-")[0] === "ko" ? "ko" : "en";
    const { adjectives: ADJECTIVES, nouns: NOUNS } = wordList ?? DEFAULT_WORD_LISTS[LANGUAGE];
    if (_GuestProfileRules.wordLengthLimit(ADJECTIVES) + 1 + _GuestProfileRules.wordLengthLimit(NOUNS) > NICKNAME_MAX) {
      throw new TypeError("Guest nickname combinations must fit in 16 characters");
    }
    const RANDOM = crypto.getRandomValues(new Uint32Array(2));
    return ADJECTIVES[Math.floor(RANDOM[0] * ADJECTIVES.length / 2 ** 32)] + " " + NOUNS[Math.floor(RANDOM[1] * NOUNS.length / 2 ** 32)];
  }
  static isDisplayId(value) {
    return typeof value === "string" && value.length === DISPLAY_ID_LENGTH && DISPLAY_ID.test(value);
  }
  /** The default guest label suffix, including its #. Not an identity or invitation code. */
  static formatGuestDisplayTag(displayId) {
    return _GuestProfileRules.isDisplayId(displayId) ? "#" + displayId : null;
  }
  /** Allow only the two public display fields; neither field authenticates a player. */
  static parseGuestProfile(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const { displayId: ID } = value;
    if (!_GuestProfileRules.isDisplayId(ID)) {
      return null;
    }
    const NICKNAME = _GuestProfileRules.cleanNickname(value.nickname);
    return NICKNAME === null ? null : Object.freeze({ displayId: ID, nickname: NICKNAME });
  }
  static browserStorage() {
    try {
      return globalThis.localStorage;
    } catch {
      return null;
    }
  }
  /** Use only over an already-open P2P app link, never in a queue or discovery packet. */
  static exchangeGuestProfiles(options, ...args) {
    return new ProfileExchange().open(options, ...args);
  }
};
var GENERATE_GUEST_NICKNAME = GuestProfileRules.generateGuestNickname;
var FORMAT_GUEST_DISPLAY_TAG = GuestProfileRules.formatGuestDisplayTag;
var PARSE_GUEST_PROFILE = GuestProfileRules.parseGuestProfile;
var EXCHANGE_GUEST_PROFILES = GuestProfileRules.exchangeGuestProfiles;
var ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
var DISPLAY_ID_LENGTH = 4;
var DISPLAY_ID = /^[0-9A-HJKMNP-TV-Z]{4}$/u;
var LEGACY_DISPLAY_ID = /^[0-9A-HJKMNP-TV-Z]{6}$/u;
var GAME_CODE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}(?![\s\S])/u;
var NICKNAME_CHARS = /^[\p{L}\p{M}\p{N} _-]*$/u;
var NICKNAME_MAX = 16;
var SCOPE = "bloom-guest-profile/2";
var DEFAULT_WORD_LISTS = Object.freeze({
  ko: {
    adjectives: [
      "반짝이는",
      "말랑한",
      "느긋한",
      "씩씩한",
      "날쌘",
      "포근한",
      "수줍은",
      "명랑한",
      "부지런한",
      "유쾌한",
      "조용한",
      "통통 튀는"
    ],
    nouns: [
      "수달",
      "도토리",
      "다람쥐",
      "토끼",
      "펭귄",
      "고슴도치",
      "판다",
      "여우",
      "오리",
      "참새",
      "개구리",
      "해달",
      "꿀벌",
      "달팽이",
      "밤송이",
      "완두콩"
    ]
  },
  en: {
    adjectives: [
      "Bright",
      "Cozy",
      "Calm",
      "Brave",
      "Swift",
      "Sunny",
      "Shy",
      "Merry",
      "Eager",
      "Jolly",
      "Quiet",
      "Bouncy"
    ],
    nouns: [
      "Otter",
      "Acorn",
      "Squirrel",
      "Rabbit",
      "Penguin",
      "Hedgehog",
      "Panda",
      "Fox",
      "Duck",
      "Sparrow",
      "Frog",
      "Seal",
      "Bee",
      "Snail",
      "Chestnut",
      "Pea"
    ]
  }
});
function createGuestProfile(...args) {
  return new GuestProfile().open(...args);
}
var GuestProfile = class {
  #locale;
  #wordList;
  #storage;
  #crypto;
  #key;
  #current;
  #saved;
  open({
    gameCode,
    locale,
    wordList,
    storage = GuestProfileRules.browserStorage(),
    crypto = globalThis.crypto
  } = {}) {
    this.#locale = locale;
    this.#wordList = wordList;
    this.#storage = storage;
    this.#crypto = crypto;
    if (typeof gameCode !== "string" || !GAME_CODE.test(gameCode)) {
      throw new TypeError("Invalid game code");
    }
    this.#key = "bloom-guest-profile:v1:" + gameCode;
    return Object.freeze({ get: this.#get, setNickname: this.#setNickname });
  }
  #read() {
    try {
      const RECORD = JSON.parse(this.#storage?.getItem(this.#key) ?? "null");
      const ID = RECORD?.displayId;
      const LEGACY = typeof ID === "string" && ID.length === 6 && LEGACY_DISPLAY_ID.test(ID);
      const PROFILE = GuestProfileRules.parseGuestProfile(
        LEGACY ? { ...RECORD, displayId: ID.slice(-DISPLAY_ID_LENGTH) } : RECORD
      );
      return PROFILE ? {
        profile: { ...PROFILE, initialNickname: GuestProfileRules.cleanNickname(RECORD.initialNickname) },
        legacy: LEGACY
      } : null;
    } catch {
      return null;
    }
  }
  #persist(profile) {
    this.#current = profile;
    try {
      if (!this.#storage) {
        return;
      }
      this.#storage.setItem(this.#key, JSON.stringify(profile));
      this.#saved = profile;
    } catch {
    }
  }
  #initialNickname() {
    return GuestProfileRules.generateGuestNickname({
      locale: this.#locale,
      wordList: this.#wordList,
      crypto: this.#crypto
    });
  }
  #display(profile) {
    return Object.freeze({ displayId: profile.displayId, nickname: profile.nickname || profile.initialNickname });
  }
  #get = () => {
    const FOUND = this.#read();
    let migrate = false;
    if (FOUND && (!this.#current || this.#saved === this.#current)) {
      this.#current = this.#saved = FOUND.profile;
      migrate = FOUND.legacy;
    }
    if (!this.#current) {
      const BYTES2 = new Uint8Array(DISPLAY_ID_LENGTH);
      this.#crypto.getRandomValues(BYTES2);
      const ID = Array.from(BYTES2, (v) => ALPHABET[v & 31]).join("");
      this.#persist({ displayId: ID, nickname: "", initialNickname: this.#initialNickname() });
    } else if (migrate || !this.#current.initialNickname) {
      this.#persist({
        ...this.#current,
        initialNickname: this.#current.initialNickname || this.#initialNickname()
      });
    }
    return this.#display(this.#current);
  };
  #setNickname = (value) => {
    const NICKNAME = GuestProfileRules.cleanNickname(value);
    if (NICKNAME === null) {
      throw new TypeError("Invalid guest nickname");
    }
    this.#get();
    this.#persist({ ...this.#current, nickname: NICKNAME });
    return this.#display(this.#current);
  };
};
var ProfileExchange = class {
  #send;
  #subscribe;
  #signal;
  #timeoutMs;
  #local;
  open({ profile, send, subscribe, signal, timeoutMs = 5e3 }) {
    const OWNER = this;
    this.#send = send;
    this.#subscribe = subscribe;
    this.#signal = signal;
    this.#timeoutMs = timeoutMs;
    this.#local = GuestProfileRules.parseGuestProfile(profile);
    if (!this.#local || typeof this.#send !== "function" || typeof this.#subscribe !== "function") {
      throw new TypeError("Guest profile exchange requires a profile and app link");
    }
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0 || this.#timeoutMs > 2147483647) {
      throw new TypeError("Guest profile timeout must be positive milliseconds");
    }
    return new Promise((resolve, reject) => {
      let done = false;
      let unsubscribe;
      const TIMER = setTimeout(() => finish(null), this.#timeoutMs);
      function finish(peer, aborted = false) {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(TIMER);
        OWNER.#signal?.removeEventListener("abort", abort);
        unsubscribe?.();
        if (aborted) {
          reject(OWNER.#signal.reason);
        } else {
          resolve(peer);
        }
      }
      function abort() {
        finish(null, true);
      }
      function sendProfile(kind) {
        try {
          return (0, OWNER.#send)({ scope: SCOPE, kind, profile: OWNER.#local }) === true;
        } catch {
          return false;
        }
      }
      if (this.#signal?.aborted) {
        return abort();
      }
      this.#signal?.addEventListener("abort", abort, { once: true });
      try {
        unsubscribe = (0, this.#subscribe)((packet) => {
          if (done || packet?.scope !== SCOPE || !["hello", "reply"].includes(packet.kind)) {
            return;
          }
          const PEER = GuestProfileRules.parseGuestProfile(packet.profile);
          if (!PEER) {
            return;
          }
          if (packet.kind === "hello" && !sendProfile("reply")) {
            return finish(null);
          }
          finish(PEER);
        });
      } catch {
        return finish(null);
      }
      if (done) {
        return unsubscribe?.();
      }
      if (!sendProfile("hello")) {
        finish(null);
      }
    });
  }
};

// modules/transport/mesh-socket.js
var CHUNK_BYTES = 12 * 1024;
var HEADER_BYTES = 5;
var TEXT = 1;
var BINARY = 2;
var CLOSE = 3;
var MORE = 128;
var ENCODER2 = new TextEncoder();
var DECODER2 = new TextDecoder("utf-8", { fatal: true });
var RtcRelaySocket = class extends EventTarget {
  #channel;
  #maxBytes;
  #incoming = null;
  #closed = false;
  binaryType = "arraybuffer";
  constructor(channel, snapshotBytes) {
    super();
    if (!channel.ordered || channel.maxRetransmits != null || channel.maxPacketLifeTime != null) {
      throw new TypeError("Relay requires an ordered, reliable data channel");
    }
    if (!Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1 || snapshotBytes > 2147483647) {
      throw new RangeError("Invalid relay snapshot size");
    }
    this.#maxBytes = snapshotBytes * 2;
    this.#channel = channel;
    channel.binaryType = "arraybuffer";
    channel.addEventListener("message", this.#receive);
    channel.addEventListener("close", this.#disconnect);
    channel.addEventListener("error", this.#disconnect);
  }
  get readyState() {
    if (this.#closed) {
      return 3;
    }
    return { connecting: 0, open: 1, closing: 2, closed: 3 }[this.#channel.readyState] ?? 3;
  }
  get bufferedAmount() {
    return this.#channel.bufferedAmount;
  }
  send(data) {
    if (typeof data === "string") {
      this.#write(TEXT, ENCODER2.encode(data));
    } else if (data instanceof Uint8Array) {
      this.#write(BINARY, data);
    } else if (data instanceof ArrayBuffer) {
      this.#write(BINARY, new Uint8Array(data));
    } else {
      throw new TypeError("Unsupported relay frame");
    }
  }
  #write(type, bytes) {
    const COUNT = Math.max(1, Math.ceil(bytes.length / CHUNK_BYTES));
    if (this.readyState !== 1) {
      throw new Error("Relay channel is not open");
    }
    if (this.bufferedAmount + bytes.length + COUNT * HEADER_BYTES > this.#maxBytes) {
      throw new Error("Relay channel backpressure");
    }
    for (let i = 0; i < COUNT; i++) {
      const PART = bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
      const FRAME = new Uint8Array(HEADER_BYTES + PART.length);
      FRAME[0] = type | (i + 1 < COUNT ? MORE : 0);
      new DataView(FRAME.buffer).setUint32(1, bytes.length);
      FRAME.set(PART, HEADER_BYTES);
      this.#channel.send(FRAME);
    }
  }
  #receive = ({ data }) => {
    try {
      const FRAME = new Uint8Array(data);
      if (FRAME.length < HEADER_BYTES || FRAME.length > CHUNK_BYTES + HEADER_BYTES) {
        throw new Error("Invalid relay frame length");
      }
      const TYPE2 = FRAME[0] & ~MORE;
      const MORE_PARTS = Boolean(FRAME[0] & MORE);
      const SIZE = new DataView(FRAME.buffer).getUint32(1);
      if (TYPE2 !== TEXT && TYPE2 !== BINARY && TYPE2 !== CLOSE || SIZE > this.#maxBytes) {
        throw new Error("Invalid relay frame header");
      }
      const PENDING = this.#incoming ??= { type: TYPE2, bytes: new Uint8Array(SIZE), used: 0 };
      const PART = FRAME.subarray(HEADER_BYTES);
      const END = PENDING.used + PART.length;
      if (PENDING.type !== TYPE2 || PENDING.bytes.length !== SIZE || END > SIZE || MORE_PARTS !== END < SIZE || MORE_PARTS && PART.length !== CHUNK_BYTES) {
        throw new Error("Invalid relay continuation");
      }
      PENDING.bytes.set(PART, PENDING.used);
      PENDING.used = END;
      if (MORE_PARTS) {
        return;
      }
      this.#incoming = null;
      if (TYPE2 === CLOSE) {
        const { code: CODE, reason: REASON } = JSON.parse(DECODER2.decode(PENDING.bytes));
        if (!Number.isInteger(CODE) || CODE < 1e3 || CODE > 4999 || typeof REASON !== "string" || REASON.length > 120) {
          throw new Error("Invalid relay close frame");
        }
        this.#finish(CODE, REASON);
      } else {
        const MESSAGE = TYPE2 === TEXT ? DECODER2.decode(PENDING.bytes) : PENDING.bytes.buffer;
        this.dispatchEvent(new MessageEvent("message", { data: MESSAGE }));
      }
    } catch {
      this.close(1008, "Invalid relay frame");
    }
  };
  #disconnect = () => this.#finish(1006, "");
  close(code = 1e3, reason = "") {
    if (this.#closed) {
      return;
    }
    try {
      this.#write(CLOSE, ENCODER2.encode(JSON.stringify({ code, reason })));
    } catch {
    }
    this.#finish(code, reason);
  }
  #finish(code, reason) {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#incoming = null;
    this.#channel.removeEventListener("message", this.#receive);
    this.#channel.removeEventListener("close", this.#disconnect);
    this.#channel.removeEventListener("error", this.#disconnect);
    this.#channel.close();
    const EVENT = new Event("close");
    Object.assign(EVENT, { code, reason });
    queueMicrotask(() => this.dispatchEvent(EVENT));
  }
};

// modules/transport/mesh-fleet.js
var MeshFleet = class {
  /** Encode a speculative command. The peer's seat is authenticated separately by the connection. */
  static encodeMeshDirect({ tick, sequence, payload }, { payloadBytes, validPayload }) {
    if (!Number.isSafeInteger(tick) || tick < 0 || tick > 4294967295 || !Number.isSafeInteger(sequence) || sequence < 0 || !(payload instanceof Uint8Array) || payload.length !== payloadBytes || !validPayload(payload)) {
      return null;
    }
    const OUTPUT = new Uint8Array(HEADER_BYTES2 + payloadBytes);
    const VIEW = new DataView(OUTPUT.buffer);
    VIEW.setUint8(0, MESH_DIRECT_TAG);
    VIEW.setUint32(1, tick);
    VIEW.setFloat64(5, sequence);
    OUTPUT.set(payload, HEADER_BYTES2);
    return OUTPUT;
  }
  /** Reject malformed or unrelated frames before passing bytes to the game. */
  static readMeshDirect(frame, { payloadBytes, validPayload }) {
    if (!(frame instanceof Uint8Array) || frame.length !== HEADER_BYTES2 + payloadBytes || frame[0] !== MESH_DIRECT_TAG) {
      return null;
    }
    const VIEW = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const SEQUENCE = VIEW.getFloat64(5);
    const PAYLOAD = frame.slice(HEADER_BYTES2);
    if (!Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0 || !validPayload(PAYLOAD)) {
      return null;
    }
    return { sequence: SEQUENCE, tick: VIEW.getUint32(1), payload: PAYLOAD };
  }
  /** Open one authorized edge. Use ordered relay frames on the reliable control channel. */
  static async openMeshRtcPeer({
    id,
    epoch,
    remoteId,
    initiator,
    send,
    subscribe,
    signal,
    rtcConfig,
    signalType,
    snapshotBytes
  }) {
    const PEER = await createWebRTCPeer({
      initiator,
      remoteId,
      rtcConfig,
      signal,
      signaler: {
        id,
        async send(to, message) {
          if (!await send({ type: signalType, epoch, to, message })) {
            throw new Error("Mesh signaling route unavailable");
          }
        },
        subscribe(onSignal) {
          return subscribe((packet) => {
            if (packet?.type === signalType && packet.epoch === epoch && packet.from === remoteId && packet.to === id) {
              onSignal(packet);
            }
          });
        }
      }
    });
    const CHANNEL = PEER.transport.controlChannel;
    try {
      const SOCKET = new RtcRelaySocket(CHANNEL, snapshotBytes);
      CHANNEL.addEventListener("close", PEER.close, { once: true });
      return {
        socket: SOCKET,
        channel: CHANNEL,
        close: PEER.close,
        async readPayloadBytes() {
          const STATS = await PEER.peerConnection.getStats();
          for (const ROW of STATS.values()) {
            if (ROW.type === "data-channel" && ROW.label === "control") {
              return ROW.bytesSent ?? 0;
            }
          }
          return 0;
        }
      };
    } catch (error) {
      PEER.close();
      throw error;
    }
  }
};
var ENCODE_MESH_DIRECT = MeshFleet.encodeMeshDirect;
var READ_MESH_DIRECT = MeshFleet.readMeshDirect;
var OPEN_MESH_RTC_PEER = MeshFleet.openMeshRtcPeer;
var MESH_DIRECT_TAG = 250;
var HEADER_BYTES2 = 13;
var MeshPeerFleet = class {
  #send;
  #hostSend;
  #receiveDirect;
  #local;
  #edges = /* @__PURE__ */ new Map();
  #signaling = /* @__PURE__ */ new Set();
  #host;
  #peerOptions;
  #codec;
  constructor({ send, hostSend, receiveDirect, rtcConfig, signalType, snapshotBytes, payloadBytes, validPayload }) {
    if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 1 || typeof validPayload !== "function") {
      throw new TypeError("Invalid mesh payload contract");
    }
    if (!signalType || !Number.isSafeInteger(snapshotBytes) || snapshotBytes < 1 || [send, hostSend, receiveDirect].some((fn) => typeof fn !== "function")) {
      throw new TypeError("Invalid mesh peer options");
    }
    this.#send = send;
    this.#hostSend = hostSend;
    this.#receiveDirect = receiveDirect;
    this.#peerOptions = { rtcConfig, signalType, snapshotBytes };
    this.#codec = { payloadBytes, validPayload };
  }
  #connect(local, other) {
    const CONTROLLER = new AbortController();
    const EDGE = { binding: other, controller: CONTROLLER };
    this.#edges.set(other.controlSeat, EDGE);
    void MeshFleet.openMeshRtcPeer({
      ...this.#peerOptions,
      id: local.controlSeat,
      remoteId: other.controlSeat,
      epoch: local.epoch,
      initiator: local.playerIndex < other.playerIndex,
      signal: CONTROLLER.signal,
      send: (packet) => this.#send({
        ...packet,
        roomId: local.roomId,
        fromConnection: local.connection,
        toConnection: other.connection
      }),
      subscribe: (callback) => {
        const LISTENER = (packet) => {
          if (packet.roomId === local.roomId && packet.fromConnection === other.connection && packet.toConnection === local.connection) {
            callback(packet);
          }
        };
        this.#signaling.add(LISTENER);
        return () => this.#signaling.delete(LISTENER);
      }
    }).then(
      ({ socket, close }) => {
        if (CONTROLLER.signal.aborted || this.#edges.get(other.controlSeat) !== EDGE) {
          close();
          return;
        }
        const RECEIVE = ({ data }) => {
          if (this.#edges.get(other.controlSeat) !== EDGE || typeof data === "string") {
            return;
          }
          const INPUT = MeshFleet.readMeshDirect(new Uint8Array(data), this.#codec);
          if (INPUT) {
            this.#receiveDirect(EDGE.binding, INPUT);
          }
        };
        EDGE.socket = socket;
        EDGE.close = () => {
          socket.removeEventListener("message", RECEIVE);
          close();
        };
        socket.addEventListener("message", RECEIVE);
      },
      () => {
      }
    );
  }
  roster({ roomId, epoch, seats, you, host }) {
    if (!roomId || !Array.isArray(seats) || !Number.isSafeInteger(epoch)) {
      return null;
    }
    const ACTIVE = new Map(
      seats.map((seat) => [seat.controlSeat, { ...seat, epoch, roomId, playerIndex: seat.index }])
    );
    const NEXT = ACTIVE.get(you) ?? null;
    if (this.#local && (this.#local.roomId !== roomId || this.#local.epoch !== epoch || this.#local.controlSeat !== you || this.#host !== host || !NEXT || NEXT.connection !== this.#local.connection)) {
      this.close();
    }
    this.#local = NEXT;
    this.#host = host;
    for (const [ID, ENTRY] of this.#edges) {
      const CURRENT = ACTIVE.get(ID);
      if (CURRENT && ENTRY.binding.connection === CURRENT.connection) {
        ENTRY.binding = CURRENT;
        continue;
      }
      ENTRY.controller.abort();
      ENTRY.close?.();
      this.#edges.delete(ID);
    }
    if (NEXT && you !== host) {
      for (const [ID, SLOT] of ACTIVE) {
        if (ID !== you && ID !== host && !this.#edges.has(ID)) {
          this.#connect(NEXT, SLOT);
        }
      }
    }
    return { local: NEXT, owner: ACTIVE.get(host) };
  }
  signal(packet) {
    for (const LISTENER of this.#signaling) {
      LISTENER(packet);
    }
  }
  publish(input) {
    if (!this.#local) {
      return false;
    }
    const FRAME = MeshFleet.encodeMeshDirect(input, this.#codec);
    if (!FRAME) {
      return false;
    }
    this.#receiveDirect(this.#local, input);
    if (this.#local.controlSeat === this.#host) {
      this.#hostSend(FRAME);
    } else {
      for (const { socket: SOCKET } of this.#edges.values()) {
        if (SOCKET?.readyState === 1) {
          try {
            SOCKET.send(FRAME);
          } catch {
          }
        }
      }
    }
    return true;
  }
  close() {
    this.#local = null;
    this.#host = null;
    for (const { controller: CONTROLLER, close: CLOSE2 } of this.#edges.values()) {
      CONTROLLER.abort();
      CLOSE2?.();
    }
    this.#edges.clear();
    this.#signaling.clear();
  }
};
export {
  CHANNEL_JOIN_CLOSE_CODES,
  InviteSession,
  MeshPeerFleet,
  RtcRelaySocket,
  WebRTCTransport,
  CHECK_ONE_TO_ONE_QUEUE as checkOneToOneQueue,
  CLASSIFY_CHANNEL_CLOSE as classifyChannelClose,
  CONNECT_INVITE as connectInvite,
  CONNECT_ONE_TO_ONE_MATCH as connectOneToOneMatch,
  createGuestProfile,
  CREATE_HTTP_MULTIPLAYER_PROBE as createHttpMultiplayerProbe,
  CREATE_INVITE_LINK as createInviteLink,
  createLocalSignaler,
  createMultiplayerAvailability,
  createNostrDynamicRoom,
  createNostrGroupRoom,
  CREATE_NOSTR_PUBLIC_ROOM as createNostrPublicRoom,
  createNostrRoom,
  createNostrSignaler,
  createStarTransports,
  createWebRTCPeer,
  createWebSocketTransport,
  CREATE_WORKER_WEB_SOCKET as createWorkerWebSocket,
  ENCODE_MESH_DIRECT as encodeMeshDirect,
  EXCHANGE_GUEST_PROFILES as exchangeGuestProfiles,
  findGroupRoom,
  FIND_ONE_TO_ONE_ROOM as findOneToOneRoom,
  FORMAT_GUEST_DISPLAY_TAG as formatGuestDisplayTag,
  GENERATE_GUEST_NICKNAME as generateGuestNickname,
  GROUP_INVITE as groupInvite,
  MATCHES_MULTIPLAYER_VERSION as matchesMultiplayerVersion,
  MOUNT_MULTIPLAYER_LOBBY as mountMultiplayerLobby,
  NOSTR_CRYPTO as nostrCrypto,
  OPEN_MESH_RTC_PEER as openMeshRtcPeer,
  PARSE_GUEST_PROFILE as parseGuestProfile,
  READ_INVITE_LINK as readInviteLink,
  READ_MESH_DIRECT as readMeshDirect,
  RESET_ROOM_RESUME as resetRoomResume,
  SHARE_INVITE as shareInvite
};
