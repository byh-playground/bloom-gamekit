// modules/_playout/headroom-feedback.js
var REPEAT_MS = 8e3;
var STABLE_MS = 12e3;
var REFILL_GRACE_MS = 1200;
var HeadroomFeedback = class {
  constructor(stepMs, baseMs, maxMs, { incrementMs = stepMs, maxIncreaseMs = incrementMs, maxAdjustableWaitMs = Infinity } = {}) {
    this.stepMs = stepMs;
    this.baseMs = baseMs;
    this.maxMs = maxMs;
    this.incrementMs = incrementMs;
    this.maxIncreaseMs = maxIncreaseMs;
    this.maxAdjustableWaitMs = maxAdjustableWaitMs;
    this.reset();
  }
  reset() {
    this.floorMs = this.baseMs;
    this.startedAt = null;
    this.lastFrameAt = null;
    this.previousEnd = null;
    this.lastEnd = null;
    this.lastRaisedAt = null;
    this.lastRepeatAt = null;
    this.nextDecayAt = Infinity;
    this.episodes = 0;
  }
  /** deadline and now are local monotonic times. null means no data wait on this frame. */
  observe(now, deadline) {
    if (!Number.isFinite(now) || this.lastFrameAt !== null && now < this.lastFrameAt) {
      return;
    }
    if (this.lastFrameAt !== null && now - this.lastFrameAt > Math.max(250, this.stepMs * 3)) {
      this.startedAt = null;
      this.previousEnd = null;
      this.lastFrameAt = now;
      return;
    }
    const PREVIOUS_FRAME = this.lastFrameAt ?? now;
    this.lastFrameAt = now;
    if (Number.isFinite(deadline) && deadline < now) {
      this.startedAt ??= Math.max(PREVIOUS_FRAME, deadline);
      return;
    }
    if (this.startedAt !== null) {
      const DURATION = now - this.startedAt;
      this.startedAt = null;
      if (DURATION >= Math.max(25, this.stepMs / 4)) {
        this.episodes++;
        const REPEATED = this.previousEnd !== null && now - this.previousEnd <= REPEAT_MS;
        const CAN_RAISE = this.lastRaisedAt === null || now - this.lastRaisedAt >= this.stepMs * 10;
        if (REPEATED) {
          this.lastRepeatAt = now;
        }
        if (REPEATED && CAN_RAISE && DURATION <= this.maxAdjustableWaitMs) {
          this.floorMs = Math.min(
            this.maxMs,
            this.floorMs + Math.min(this.maxIncreaseMs, Math.max(this.incrementMs, DURATION / 2))
          );
          this.lastRaisedAt = now;
        }
        this.previousEnd = now;
        this.lastEnd = now;
        this.nextDecayAt = now + STABLE_MS;
      }
    }
    if (now >= this.nextDecayAt) {
      this.floorMs = Math.max(this.baseMs, this.floorMs - this.incrementMs);
      this.nextDecayAt = this.floorMs > this.baseMs ? now + STABLE_MS : Infinity;
    }
  }
  canDrainBurst(now) {
    return this.floorMs === this.baseMs && (this.lastRepeatAt === null || now - this.lastRepeatAt > REPEAT_MS) && this.startedAt === null && this.lastEnd !== null && now - this.lastEnd >= REFILL_GRACE_MS && now - this.lastEnd <= REPEAT_MS;
  }
};

// modules/region-sync/core.js
var REGION_SYNC_VERSION = 1;
var RegionInputContinuityError = class extends RangeError {
  name = "RegionInputContinuityError";
};
var EMPTY = Object.freeze([]);
var DEFAULT_LIMITS = Object.freeze({
  inputDelayTicks: 2,
  reservationWindowTicks: 0,
  maxBatchTicks: 64,
  maxBufferedTicks: 128,
  maxPendingCommands: 256,
  maxBufferedCommands: 4096,
  maxPayloadBytes: 1024,
  maxPlayers: 256
});
function integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name);
  }
  return value;
}
function identifier(value) {
  if (typeof value !== "string" || !value.length || value.length > 128) {
    throw new TypeError("Invalid region or player id");
  }
  return value;
}
function limits(options = {}) {
  const RESULT = { ...DEFAULT_LIMITS, ...options };
  for (const KEY of Object.keys(RESULT)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, KEY)) {
      throw new TypeError("Unknown region limit: " + KEY);
    }
    const MINIMUM = KEY === "inputDelayTicks" || KEY === "reservationWindowTicks" ? 0 : 1;
    const MAXIMUM = KEY === "maxPlayers" ? 256 : KEY === "reservationWindowTicks" ? 32 : 65536;
    integer(RESULT[KEY], KEY, MINIMUM, MAXIMUM);
  }
  if (RESULT.maxBatchTicks > RESULT.maxBufferedTicks || RESULT.reservationWindowTicks > RESULT.maxBufferedTicks || RESULT.maxPendingCommands > RESULT.maxBufferedCommands) {
    throw new RangeError("Inconsistent region limits");
  }
  return Object.freeze(RESULT);
}
function normalizeGroup(group, maxPlayers = DEFAULT_LIMITS.maxPlayers) {
  const ID = identifier(group.id);
  const EPOCH = integer(group.epoch, "epoch");
  const HOST_ID = identifier(group.hostId);
  if (!Array.isArray(group.players) || !group.players.length || group.players.length > maxPlayers) {
    throw new RangeError("Invalid region roster size");
  }
  const PLAYERS = group.players.map(identifier).sort();
  const HOST_KIND = group.hostKind ?? "player";
  if (!["player", "server"].includes(HOST_KIND) || new Set(PLAYERS).size !== PLAYERS.length || PLAYERS.includes(HOST_ID) !== (HOST_KIND === "player")) {
    throw new TypeError("Invalid region roster");
  }
  return Object.freeze({
    id: ID,
    epoch: EPOCH,
    hostId: HOST_ID,
    ...HOST_KIND === "server" ? { hostKind: HOST_KIND } : {},
    players: Object.freeze(PLAYERS)
  });
}
function createAdmissions(group) {
  return {
    indices: new Map(group.players.map((id, index) => [id, index])),
    ids: [...group.players],
    ticks: group.players.map(() => 0)
  };
}
function authorizeAdmission(players, group, maximum, playerId, tick, earliest) {
  identifier(playerId);
  integer(tick, "activation tick");
  const INDEX = players.indices.get(playerId);
  if (players.ticks[INDEX] === tick) {
    return false;
  }
  if (playerId === group.hostId || INDEX !== void 0 || players.ids.length >= maximum) {
    throw new RangeError("Invalid or conflicting region admission");
  }
  integer(tick, "activation tick", earliest);
  players.indices.set(playerId, players.ids.length);
  players.ids.push(playerId);
  players.ticks.push(tick);
  return true;
}
function validatePayload(payload, maxBytes) {
  if (!(payload instanceof Uint8Array) || payload.byteLength > maxBytes) {
    throw new TypeError("Invalid region command payload");
  }
}
function copyPayload(payload, maxBytes) {
  validatePayload(payload, maxBytes);
  return Uint8Array.from(payload);
}
function wouldDiscardAdmission(players, group, stopTick) {
  return players.ticks.slice(group.players.length).some((tick) => tick >= stopTick);
}
var RegionInputHost = class _RegionInputHost {
  #group;
  #limits;
  #nextTick;
  #stopTick = Infinity;
  #pending = [];
  #sequences = /* @__PURE__ */ new Map();
  #reservedThrough = /* @__PURE__ */ new Map();
  #players;
  constructor({ group, tick = 0, options }) {
    this.#limits = limits(options);
    this.#group = normalizeGroup(group, this.#limits.maxPlayers);
    this.#players = createAdmissions(this.#group);
    this.#nextTick = integer(tick, "tick");
  }
  /** Cold-path copy for successor transport to replay already accepted ordered inputs. */
  readOpenReservations() {
    let tick = -1;
    let order = 0;
    return this.#pending.map((command) => {
      if (command.tick !== tick) {
        tick = command.tick;
        order = 0;
      }
      return Object.freeze({
        tick,
        order: order++,
        playerIndex: this.playerIndex(command.playerId),
        sequence: command.sequence,
        payload: command.payload.slice()
      });
    });
  }
  /** Cold-path RAM capture. Bind its exact bytes to trusted checkpoint evidence outside the host. */
  captureRecovery() {
    return JSON.stringify({
      schema: 1,
      group: this.#group,
      limits: this.#limits,
      nextTick: this.#nextTick,
      stopTick: Number.isFinite(this.#stopTick) ? this.#stopTick : null,
      admissions: this.#players.ids.slice(this.#group.players.length).map((playerId) => [playerId, this.#players.ticks[this.playerIndex(playerId)]]),
      sequences: [...this.#sequences],
      reservedThrough: [...this.#reservedThrough],
      pending: this.#pending.map(({ tick, playerId, sequence, payload }) => [
        tick,
        playerId,
        sequence,
        [...payload]
      ])
    });
  }
  /**
   * Restore an exact same-epoch host snapshot while fenced. The caller must obtain the digest from independent,
   * authenticated boundary evidence, not from the same untrusted payload. This does not grant ownership or prove
   * that a crashed host never produced a newer boundary.
   */
  static async restoreRecovery(raw, { group, nextTick, sha256, options } = {}) {
    const HOST = new _RegionInputHost({ group, tick: nextTick, options });
    integer(nextTick, "recovery boundary");
    const LIMIT = HOST.#limits;
    const MAX_SIZE = Math.min(
      16 * 1024 * 1024,
      4096 + LIMIT.maxPlayers * 3200 + LIMIT.maxPendingCommands * (4 * LIMIT.maxPayloadBytes + 1024)
    );
    if (typeof raw !== "string" || raw.length > MAX_SIZE || !/^[0-9a-f]{64}$/.test(sha256 ?? "")) {
      throw new TypeError("Invalid region recovery proof");
    }
    const HASH = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const ACTUAL = [...new Uint8Array(HASH)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (ACTUAL !== sha256) {
      throw new Error("Region recovery digest mismatch");
    }
    const SNAPSHOT = JSON.parse(raw);
    if (SNAPSHOT?.schema !== 1 || SNAPSHOT.nextTick !== HOST.nextTick || JSON.stringify(SNAPSHOT.group) !== JSON.stringify(HOST.group) || !Object.keys(LIMIT).every((key) => LIMIT[key] === SNAPSHOT.limits?.[key])) {
      throw new Error("Region recovery boundary, epoch, group, or limits mismatch");
    }
    HOST.#restoreRecoveryState(SNAPSHOT);
    if (HOST.captureRecovery() !== raw) {
      throw new Error("Region recovery not canonical");
    }
    return HOST;
  }
  #restoreRecoveryState(snapshot) {
    const LIMIT = this.#limits;
    const {
      admissions: ADMISSIONS,
      sequences: SEQUENCES,
      reservedThrough: RESERVED_THROUGH,
      pending: PENDING,
      stopTick: STOP_TICK
    } = snapshot;
    if (!Array.isArray(ADMISSIONS) || !Array.isArray(SEQUENCES) || !Array.isArray(RESERVED_THROUGH) || !Array.isArray(PENDING) || ADMISSIONS.length > LIMIT.maxPlayers - this.#players.ids.length || SEQUENCES.length > LIMIT.maxPlayers || RESERVED_THROUGH.length !== (LIMIT.reservationWindowTicks ? SEQUENCES.length : 0) || PENDING.length > LIMIT.maxPendingCommands) {
      throw new TypeError("Invalid region recovery state");
    }
    for (const [ID, TICK] of ADMISSIONS) {
      authorizeAdmission(this.#players, this.#group, LIMIT.maxPlayers, ID, TICK, 0);
    }
    for (const [ID, SEQUENCE] of SEQUENCES) {
      if (!this.isPlayerActive(ID) || this.#sequences.has(ID)) {
        throw new RangeError("Invalid recovery high-water player");
      }
      this.#sequences.set(ID, integer(SEQUENCE, "recovery sequence"));
    }
    for (const [ID, TICK] of RESERVED_THROUGH) {
      if (!this.#sequences.has(ID) || this.#reservedThrough.has(ID)) {
        throw new RangeError("Invalid recovery reservation player");
      }
      this.#reservedThrough.set(ID, integer(TICK, "recovery reservation"));
    }
    const PENDING_SEQUENCES = /* @__PURE__ */ new Map();
    for (const [TICK, PLAYER_ID, SEQUENCE, PAYLOAD] of PENDING) {
      const HIGH = this.#sequences.get(PLAYER_ID);
      integer(TICK, "recovery pending tick", this.#pending.at(-1)?.tick ?? this.#nextTick);
      if (HIGH === void 0 || TICK - this.#nextTick >= LIMIT.maxBufferedTicks || LIMIT.reservationWindowTicks && TICK > this.#reservedThrough.get(PLAYER_ID) || !Array.isArray(PAYLOAD) || PAYLOAD.length > LIMIT.maxPayloadBytes) {
        throw new RangeError("Invalid region recovery pending command");
      }
      integer(SEQUENCE, "pending sequence", (PENDING_SEQUENCES.get(PLAYER_ID) ?? -1) + 1, HIGH);
      PENDING_SEQUENCES.set(PLAYER_ID, SEQUENCE);
      this.#pending.push({
        tick: TICK,
        playerId: PLAYER_ID,
        sequence: SEQUENCE,
        payload: Uint8Array.from(PAYLOAD, (byte) => integer(byte, "pending byte", 0, 255))
      });
    }
    for (const [ID, SEQUENCE] of PENDING_SEQUENCES) {
      if (this.#sequences.get(ID) !== SEQUENCE) {
        throw new RangeError("Incomplete region recovery pending sequence");
      }
    }
    if (STOP_TICK !== null) {
      this.stopAt(STOP_TICK);
    }
  }
  get group() {
    return this.#group;
  }
  get limits() {
    return this.#limits;
  }
  get nextTick() {
    return this.#nextTick;
  }
  get lastPendingTick() {
    return this.#pending.at(-1)?.tick ?? null;
  }
  get pendingCount() {
    return this.#pending.length;
  }
  authorizePlayerAt(playerId, tick) {
    if (tick >= this.#stopTick) {
      throw new RangeError("Region admission crosses stop boundary");
    }
    return authorizeAdmission(this.#players, this.#group, this.#limits.maxPlayers, playerId, tick, this.#nextTick);
  }
  isPlayerActive(playerId, tick = this.#nextTick) {
    const START = this.#players.ticks[this.playerIndex(playerId)];
    return START !== void 0 && START <= tick;
  }
  playerIndex(playerId) {
    return this.#players.indices.get(playerId);
  }
  playerIdAt(index) {
    return this.#players.ids[index];
  }
  // Sender identity comes from the transport. Rejection does not consume sequence.
  submit(senderId, sequence, payload, earliestTick = this.#nextTick) {
    if (!this.isPlayerActive(senderId)) {
      return false;
    }
    integer(sequence, "sequence");
    if (sequence <= (this.#sequences.get(senderId) ?? -1)) {
      return false;
    }
    integer(earliestTick, "earliest execute tick", this.#nextTick);
    const TICK = Math.max(
      integer(this.#nextTick + this.#limits.inputDelayTicks, "execute tick"),
      earliestTick,
      this.#pending.at(-1)?.tick ?? this.#nextTick
    );
    if (TICK >= this.#stopTick || TICK - this.#nextTick >= this.#limits.maxBufferedTicks || this.#pending.length >= this.#limits.maxPendingCommands) {
      return false;
    }
    this.#accept(senderId, sequence, payload, TICK);
    return TICK;
  }
  #accept(senderId, sequence, payload, tick) {
    const COMMAND = {
      tick,
      playerId: senderId,
      sequence,
      payload: copyPayload(payload, this.#limits.maxPayloadBytes)
    };
    let index = this.#pending.length;
    while (index > 0 && this.#pending[index - 1].tick > tick) {
      index--;
    }
    if (index === this.#pending.length) {
      this.#pending.push(COMMAND);
    } else {
      this.#pending.splice(index, 0, COMMAND);
    }
    this.#sequences.set(senderId, sequence);
    if (this.#limits.reservationWindowTicks) {
      this.#reservedThrough.set(senderId, tick);
    }
    return index;
  }
  /** Accept exactly one requested tick, or reject without changing sequence or authority. */
  reserve(senderId, sequence, payload, executeTick, onAccepted) {
    integer(sequence, "sequence");
    integer(executeTick, "execute tick");
    validatePayload(payload, this.#limits.maxPayloadBytes);
    if (!this.#limits.reservationWindowTicks) {
      return "disabled";
    }
    if (executeTick < this.#nextTick) {
      return "late";
    }
    if (executeTick - this.#nextTick >= this.#limits.reservationWindowTicks) {
      return "too-far";
    }
    if (executeTick >= this.#stopTick) {
      return "boundary";
    }
    if (!this.isPlayerActive(senderId)) {
      return "inactive";
    }
    if (sequence <= (this.#sequences.get(senderId) ?? -1)) {
      return "sequence";
    }
    if (executeTick < (this.#reservedThrough.get(senderId) ?? 0)) {
      return "tick-order";
    }
    if (this.#pending.length >= this.#limits.maxPendingCommands) {
      return "capacity";
    }
    const INDEX = this.#accept(senderId, sequence, payload, executeTick);
    if (onAccepted) {
      let first = INDEX;
      while (first > 0 && this.#pending[first - 1].tick === executeTick) {
        first--;
      }
      onAccepted(
        Object.freeze({
          tick: executeTick,
          order: INDEX - first,
          playerIndex: this.playerIndex(senderId),
          sequence,
          payload: this.#pending[INDEX].payload.slice()
        })
      );
    }
    return "accepted";
  }
  receiveReservation(senderId, packet, onAccepted) {
    if (packet?.groupId !== this.#group.id || packet.epoch !== this.#group.epoch) {
      return null;
    }
    if (packet.version !== REGION_SYNC_VERSION) {
      throw new Error("Region protocol version mismatch");
    }
    return this.reserve(senderId, packet.sequence, packet.payload, packet.executeTick, onAccepted);
  }
  // Network requests are fenced in both directions by the group and epoch.
  receiveInput(senderId, packet, earliestTick = this.#nextTick) {
    if (packet?.groupId !== this.#group.id || packet.epoch !== this.#group.epoch) {
      return false;
    }
    if (packet.version !== REGION_SYNC_VERSION) {
      throw new Error("Region protocol version mismatch");
    }
    return this.submit(senderId, packet.sequence, packet.payload, earliestTick);
  }
  // No accepted input may be lost at the exclusive transition boundary.
  stopAt(tick) {
    integer(tick, "stop tick", this.#nextTick);
    if (wouldDiscardAdmission(this.#players, this.#group, tick)) {
      throw new RangeError("Region boundary would discard an announced admission");
    }
    if (tick > this.#stopTick || this.#pending.some((command) => command.tick >= tick)) {
      throw new RangeError("Region boundary would discard accepted inputs");
    }
    this.#stopTick = tick;
  }
  resume() {
    this.#stopTick = Infinity;
  }
  // Even a range with no commands must be sealed. No world state is transmitted.
  seal(toTick) {
    integer(toTick, "seal tick", this.#nextTick + 1);
    if (toTick > this.#stopTick || toTick - this.#nextTick > this.#limits.maxBatchTicks) {
      throw new RangeError("Invalid region seal range");
    }
    let count = 0;
    while (count < this.#pending.length && this.#pending[count].tick < toTick) {
      count++;
    }
    const PACKET = {
      version: REGION_SYNC_VERSION,
      groupId: this.#group.id,
      epoch: this.#group.epoch,
      fromTick: this.#nextTick,
      toTick,
      commands: this.#pending.splice(0, count)
    };
    this.#nextTick = toTick;
    return PACKET;
  }
};
var RegionInputReplica = class {
  #group;
  #limits;
  #tick;
  #sealedThrough;
  #stopTick = Infinity;
  #commands = /* @__PURE__ */ new Map();
  #sequences = /* @__PURE__ */ new Map();
  #players;
  #bufferedCount = 0;
  #step;
  #failed = false;
  #advancing = false;
  #allowPartialFirstBatch;
  #playout;
  #nextFrameTickAt = null;
  #missingFrameTickAt = null;
  #playoutFeedback = null;
  #lastFrameAt = -Infinity;
  constructor({ group, tick = 0, step, options, admissions = [], allowPartialFirstBatch = false, playout = {} }) {
    this.#limits = limits(options);
    const {
      mode: MODE = "immediate",
      tickMs: TICK_MS,
      reserveTicks: RESERVE,
      maxReserveTicks: MAX_RESERVE,
      maxSteps: MAX_STEPS
    } = playout;
    if (MODE === "immediate" && TICK_MS === void 0 && RESERVE === void 0 && MAX_RESERVE === void 0) {
      this.#playout = {
        mode: MODE,
        maxSteps: integer(
          MAX_STEPS ?? Math.min(8, this.#limits.maxBufferedTicks),
          "playout maxSteps",
          1,
          this.#limits.maxBufferedTicks
        )
      };
    } else if (MODE === "buffered" && Number.isFinite(TICK_MS) && TICK_MS > 0 && MAX_STEPS === void 0) {
      this.#playout = {
        mode: MODE,
        tickMs: TICK_MS,
        reserveTicks: integer(RESERVE ?? 1, "playout reserveTicks", 0, this.#limits.maxBufferedTicks - 1)
      };
      if (MAX_RESERVE !== void 0) {
        const BASE_RESERVE = this.#playout.reserveTicks;
        const CAP = integer(
          MAX_RESERVE,
          "playout maxReserveTicks",
          BASE_RESERVE,
          this.#limits.maxBufferedTicks - 1
        );
        this.#playoutFeedback = new HeadroomFeedback(TICK_MS, BASE_RESERVE * TICK_MS, CAP * TICK_MS);
      }
    } else {
      throw new RangeError("Invalid region playout options");
    }
    this.#group = normalizeGroup(group, this.#limits.maxPlayers);
    this.#players = createAdmissions(this.#group);
    this.#tick = integer(tick, "tick");
    if (!Array.isArray(admissions) || admissions.length > this.#limits.maxPlayers - this.#players.ids.length || typeof allowPartialFirstBatch !== "boolean") {
      throw new TypeError("Invalid region snapshot options");
    }
    for (const { playerId: PLAYER_ID, tick: ACTIVATION_TICK } of admissions) {
      authorizeAdmission(this.#players, this.#group, this.#limits.maxPlayers, PLAYER_ID, ACTIVATION_TICK, 0);
    }
    this.#allowPartialFirstBatch = allowPartialFirstBatch;
    this.#sealedThrough = this.#tick;
    if (typeof step !== "function") {
      throw new TypeError("Region step callback required");
    }
    this.#step = step;
  }
  get group() {
    return this.#group;
  }
  get limits() {
    return this.#limits;
  }
  get tick() {
    return this.#tick;
  }
  get sealedThrough() {
    return this.#sealedThrough;
  }
  get stopTick() {
    return this.#stopTick;
  }
  get bufferedCount() {
    return this.#bufferedCount;
  }
  get failed() {
    return this.#failed;
  }
  #assertIdle() {
    if (this.#failed || this.#advancing) {
      throw new Error("Region replica failed or reentered");
    }
  }
  stopAt(tick) {
    this.#assertIdle();
    integer(tick, "stop tick", this.#sealedThrough);
    if (wouldDiscardAdmission(this.#players, this.#group, tick)) {
      throw new RangeError("Region boundary would discard an announced admission");
    }
    if (tick > this.#stopTick) {
      throw new RangeError("Region already has an earlier boundary");
    }
    this.#stopTick = tick;
  }
  resume() {
    this.#assertIdle();
    this.#stopTick = Infinity;
    this.resetPlayout();
  }
  /** Forget the local schedule, not authoritative state or confirmed input. */
  resetPlayout() {
    this.#assertIdle();
    this.#nextFrameTickAt = null;
    this.#missingFrameTickAt = null;
    this.#lastFrameAt = -Infinity;
    this.#playoutFeedback?.reset();
  }
  /** Local buffered scheduler status on the same clock as advanceFrame. */
  get playoutStatus() {
    if (this.#playout.mode !== "buffered") {
      return null;
    }
    const READY = Math.max(0, Math.min(this.#sealedThrough, this.#stopTick) - this.#tick);
    const DEADLINE = this.#nextFrameTickAt;
    return {
      reserveTicks: this.#playoutFeedback ? Math.round(this.#playoutFeedback.floorMs / this.#playout.tickMs) : this.#playout.reserveTicks,
      needsTickAtMs: this.#tick >= this.#stopTick ? null : DEADLINE === null ? READY === 0 ? this.#missingFrameTickAt : null : DEADLINE + READY * this.#playout.tickMs,
      starvationEpisodes: this.#playoutFeedback?.episodes ?? 0
    };
  }
  authorizePlayerAt(playerId, tick) {
    this.#assertIdle();
    if (tick >= this.#stopTick) {
      throw new RangeError("Region admission crosses stop boundary");
    }
    return authorizeAdmission(
      this.#players,
      this.#group,
      this.#limits.maxPlayers,
      playerId,
      tick,
      this.#sealedThrough
    );
  }
  isPlayerActive(playerId, tick = this.#tick) {
    const START = this.#players.ticks[this.playerIndex(playerId)];
    return START !== void 0 && START <= tick;
  }
  playerIndex(playerId) {
    return this.#players.indices.get(playerId);
  }
  playerIdAt(index) {
    return this.#players.ids[index];
  }
  // Reliable ordered stream. Gaps require retransmission or explicit recovery.
  receive(senderId, packet) {
    this.#assertIdle();
    if (senderId !== this.#group.hostId || packet?.groupId !== this.#group.id || packet.epoch !== this.#group.epoch) {
      return false;
    }
    if (packet.version !== REGION_SYNC_VERSION) {
      throw new Error("Region protocol version mismatch");
    }
    integer(packet.fromTick, "from tick");
    integer(packet.toTick, "to tick", packet.fromTick + 1);
    if (packet.toTick <= this.#sealedThrough) {
      return false;
    }
    const FIRST_TICK = this.#sealedThrough;
    const PARTIAL = this.#allowPartialFirstBatch && packet.fromTick < FIRST_TICK;
    if (packet.fromTick !== FIRST_TICK && !PARTIAL || packet.toTick > this.#stopTick || packet.toTick - packet.fromTick > this.#limits.maxBatchTicks || packet.toTick - this.#tick > this.#limits.maxBufferedTicks || !Array.isArray(packet.commands) || packet.commands.length > this.#limits.maxPendingCommands || this.#bufferedCount + packet.commands.length > this.#limits.maxBufferedCommands) {
      throw new RegionInputContinuityError("Region input gap, boundary or capacity exceeded");
    }
    if (packet.commands.length === 0) {
      this.#allowPartialFirstBatch = false;
      this.#sealedThrough = packet.toTick;
      return true;
    }
    const SEQUENCES = /* @__PURE__ */ new Map();
    const COMMANDS = /* @__PURE__ */ new Map();
    let lastTick = packet.fromTick;
    let acceptedCount = 0;
    for (const COMMAND of packet.commands) {
      const TICK = integer(COMMAND.tick, "command tick", lastTick, packet.toTick - 1);
      const PLAYER = COMMAND.playerId;
      const SEQUENCE = integer(COMMAND.sequence, "sequence");
      if (!this.isPlayerActive(PLAYER, TICK) || SEQUENCE <= (SEQUENCES.get(PLAYER) ?? this.#sequences.get(PLAYER) ?? -1)) {
        throw new Error("Invalid region command owner or sequence");
      }
      if (TICK >= FIRST_TICK) {
        if (!COMMANDS.has(TICK)) {
          COMMANDS.set(TICK, []);
        }
        COMMANDS.get(TICK).push({
          tick: TICK,
          playerId: PLAYER,
          sequence: SEQUENCE,
          payload: copyPayload(COMMAND.payload, this.#limits.maxPayloadBytes)
        });
        acceptedCount++;
      } else {
        validatePayload(COMMAND.payload, this.#limits.maxPayloadBytes);
      }
      lastTick = TICK;
      SEQUENCES.set(PLAYER, SEQUENCE);
    }
    for (const [PLAYER, SEQUENCE] of SEQUENCES) {
      this.#sequences.set(PLAYER, SEQUENCE);
    }
    for (const [TICK, ROW] of COMMANDS) {
      this.#commands.set(TICK, ROW);
    }
    this.#bufferedCount += acceptedCount;
    this.#allowPartialFirstBatch = false;
    this.#sealedThrough = packet.toTick;
    return true;
  }
  /** Apply confirmed input on the caller's monotonic frame clock. */
  advanceFrame(nowMs) {
    this.#assertIdle();
    if (!Number.isFinite(nowMs) || nowMs < this.#lastFrameAt) {
      throw new RangeError("Invalid region frame timestamp");
    }
    this.#lastFrameAt = nowMs;
    const PLAYOUT = this.#playout;
    if (PLAYOUT.mode === "immediate") {
      return this.advance(this.#sealedThrough, PLAYOUT.maxSteps);
    }
    const DEADLINE = this.#nextFrameTickAt;
    if (DEADLINE !== null && nowMs < DEADLINE) {
      this.#playoutFeedback?.observe(nowMs, null);
      return 0;
    }
    const READY = Math.min(this.#sealedThrough, this.#stopTick) - this.#tick;
    if (READY <= 0) {
      if (this.#tick < this.#stopTick) {
        this.#missingFrameTickAt ??= DEADLINE;
      }
      this.#playoutFeedback?.observe(nowMs, this.#tick < this.#stopTick ? this.#missingFrameTickAt : null);
      this.#nextFrameTickAt = null;
      return 0;
    }
    this.#playoutFeedback?.observe(nowMs, null);
    this.#missingFrameTickAt = null;
    const RESERVE = this.#playoutFeedback ? Math.round(this.#playoutFeedback.floorMs / PLAYOUT.tickMs) : PLAYOUT.reserveTicks;
    if (DEADLINE === null && READY <= RESERVE && this.#sealedThrough < this.#stopTick) {
      return 0;
    }
    const STEP = PLAYOUT.tickMs;
    const BASE = DEADLINE === null || nowMs - DEADLINE >= STEP / 2 ? nowMs : DEADLINE;
    this.#nextFrameTickAt = BASE + STEP;
    return this.advance(this.#tick + 1, 1);
  }
  advance(targetTick, maxSteps = Math.min(8, this.#limits.maxBufferedTicks)) {
    this.#assertIdle();
    integer(targetTick, "target tick", this.#tick);
    integer(maxSteps, "max steps", 1, this.#limits.maxBufferedTicks);
    const END = Math.min(targetTick, this.#sealedThrough, this.#stopTick, this.#tick + maxSteps);
    let count = 0;
    this.#advancing = true;
    try {
      while (this.#tick < END) {
        const COMMANDS = this.#commands.get(this.#tick) ?? EMPTY;
        this.#step({ tick: this.#tick, commands: COMMANDS });
        this.#commands.delete(this.#tick);
        this.#bufferedCount -= COMMANDS.length;
        this.#tick++;
        count++;
      }
    } catch (error) {
      this.#failed = true;
      throw error;
    } finally {
      this.#advancing = false;
    }
    return count;
  }
};
function createRegionInputHost(options) {
  return new RegionInputHost(options);
}
function createRegionInputReplica(options) {
  return new RegionInputReplica(options);
}
function groupMap(entries) {
  const GROUPS = /* @__PURE__ */ new Map();
  const PLAYERS = /* @__PURE__ */ new Set();
  for (const ENTRY of entries) {
    const GROUP = normalizeGroup(ENTRY.group);
    if (GROUPS.has(GROUP.id) || GROUP.players.some((player) => PLAYERS.has(player))) {
      throw new Error("Duplicate region or player");
    }
    for (const PLAYER of GROUP.players) {
      PLAYERS.add(PLAYER);
    }
    GROUPS.set(GROUP.id, GROUP);
  }
  return GROUPS;
}
function createRegionTransition({ id, tick, sources, targets }) {
  identifier(id);
  integer(tick, "transition tick");
  if (!Array.isArray(sources) || !Array.isArray(targets) || !sources.length || !targets.length) {
    throw new TypeError("A region transition needs source and target groups");
  }
  const SOURCE_GROUPS = groupMap(sources);
  const TARGET_GROUPS = groupMap(targets);
  const MAX_EPOCH = Math.max(...[...SOURCE_GROUPS.values()].map((group) => group.epoch));
  const REPORTERS = /* @__PURE__ */ new Map();
  const TARGET_SOURCES = /* @__PURE__ */ new Map();
  const CONFIRMED = /* @__PURE__ */ new Set();
  const READY = /* @__PURE__ */ new Map();
  const REQUIRED = /* @__PURE__ */ new Map();
  let status = "preparing";
  for (const ENTRY of sources) {
    const GROUP = SOURCE_GROUPS.get(ENTRY.group.id);
    const REPORTER = ENTRY.reporterId ?? (GROUP.hostKind === "server" ? GROUP.players[0] : GROUP.hostId);
    if (!GROUP.players.includes(REPORTER)) {
      throw new Error("Invalid source reporter");
    }
    REPORTERS.set(GROUP.id, REPORTER);
  }
  for (const ENTRY of targets) {
    const GROUP = TARGET_GROUPS.get(ENTRY.group.id);
    if (GROUP.epoch <= MAX_EPOCH || !Array.isArray(ENTRY.sourceIds) || new Set(ENTRY.sourceIds).size !== ENTRY.sourceIds.length || ENTRY.sourceIds.some((sourceId) => !SOURCE_GROUPS.has(sourceId))) {
      throw new Error("Invalid target epoch or source dependencies");
    }
    for (const SOURCE of SOURCE_GROUPS.values()) {
      if (SOURCE.players.some((player) => GROUP.players.includes(player)) && !ENTRY.sourceIds.includes(SOURCE.id)) {
        throw new Error("Target omitted its player source");
      }
    }
    TARGET_SOURCES.set(GROUP.id, Object.freeze([...ENTRY.sourceIds].sort()));
    const PLAYERS = ENTRY.readyPlayers ?? GROUP.players;
    if (!Array.isArray(PLAYERS) || !PLAYERS.length || new Set(PLAYERS).size !== PLAYERS.length || PLAYERS.some((player) => !GROUP.players.includes(player)) || GROUP.hostKind !== "server" && !PLAYERS.includes(GROUP.hostId)) {
      throw new Error("Invalid target ready roster");
    }
    REQUIRED.set(GROUP.id, new Set(PLAYERS));
    READY.set(GROUP.id, /* @__PURE__ */ new Set());
  }
  function getTarget(targetId) {
    const GROUP = TARGET_GROUPS.get(targetId);
    if (!GROUP) {
      throw new Error("Unknown transition target");
    }
    return GROUP;
  }
  function assertPreparing() {
    if (status !== "preparing") {
      throw new Error("Transition already resolved");
    }
  }
  return Object.freeze({
    id,
    tick,
    get status() {
      return status;
    },
    get sourcesReady() {
      return CONFIRMED.size === SOURCE_GROUPS.size;
    },
    confirmSource(sourceId, reporterId, boundaryTick) {
      assertPreparing();
      if (REPORTERS.get(sourceId) !== reporterId || boundaryTick !== tick || !SOURCE_GROUPS.has(sourceId)) {
        throw new Error("Invalid source boundary acknowledgement");
      }
      CONFIRMED.add(sourceId);
    },
    requiresSnapshot(targetId) {
      const GROUP = getTarget(targetId);
      const IDS = TARGET_SOURCES.get(targetId);
      return IDS.length !== 1 || GROUP.players.some((player) => !SOURCE_GROUPS.get(IDS[0]).players.includes(player));
    },
    // The game provides boundary state (local reference or received snapshot).
    // compose is synchronous and must not mutate the source states.
    stage(targetId, playerId, sourceStates, compose) {
      assertPreparing();
      const GROUP = getTarget(targetId);
      const IDS = TARGET_SOURCES.get(targetId);
      if (CONFIRMED.size !== SOURCE_GROUPS.size || !GROUP.players.includes(playerId) || !Array.isArray(sourceStates) || sourceStates.length !== IDS.length || typeof compose !== "function") {
        throw new Error("Region sources are not ready");
      }
      const BY_ID = /* @__PURE__ */ new Map();
      for (const RECORD of sourceStates) {
        const SOURCE = SOURCE_GROUPS.get(RECORD.groupId);
        if (!IDS.includes(RECORD.groupId) || !SOURCE || RECORD.epoch !== SOURCE.epoch || RECORD.tick !== tick || BY_ID.has(RECORD.groupId) || !Object.hasOwn(RECORD, "state")) {
          throw new Error("Invalid source state at transition boundary");
        }
        BY_ID.set(RECORD.groupId, RECORD);
      }
      return compose({
        tick,
        target: GROUP,
        sources: IDS.map((sourceId) => BY_ID.get(sourceId))
      });
    },
    ready(targetId, playerId, boundaryTick) {
      assertPreparing();
      const GROUP = getTarget(targetId);
      if (CONFIRMED.size !== SOURCE_GROUPS.size || !REQUIRED.get(GROUP.id).has(playerId) || boundaryTick !== tick) {
        throw new Error("Invalid target readiness");
      }
      READY.get(targetId).add(playerId);
    },
    commit() {
      assertPreparing();
      if (CONFIRMED.size !== SOURCE_GROUPS.size || [...TARGET_GROUPS.values()].some((group) => READY.get(group.id).size !== REQUIRED.get(group.id).size)) {
        throw new Error("Transition is not ready");
      }
      status = "committed";
      return Object.freeze([...TARGET_GROUPS.values()]);
    },
    abort() {
      assertPreparing();
      status = "aborted";
    }
  });
}

// modules/deterministic/value-codec.js
var TYPED_KINDS = [
  [Int8Array, "getInt8", "setInt8", 1],
  [Int16Array, "getInt16", "setInt16", 2],
  [Uint16Array, "getUint16", "setUint16", 2],
  [Int32Array, "getInt32", "setInt32", 4],
  [Uint32Array, "getUint32", "setUint32", 4],
  [Float32Array, "getFloat32", "setFloat32", 4],
  [Float64Array, "getFloat64", "setFloat64", 8]
];
var FLOAT_KIND_START = 5;
var SCRATCH_LIMIT = 8 * 1024 * 1024;
var LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
function typedKindOf(value) {
  if (!ArrayBuffer.isView(value)) {
    return -1;
  }
  for (let i = 0; i < TYPED_KINDS.length; i++) {
    if (value instanceof TYPED_KINDS[i][0]) {
      return i;
    }
  }
  return -1;
}
function bulkTyped(value, kind) {
  if (kind < FLOAT_KIND_START) {
    return true;
  }
  for (let i = 0; i < value.length; i++) {
    const ELEMENT = value[i];
    if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
      return false;
    }
  }
  return true;
}
function createValueCodec({
  format = "binary",
  maxBytes = 16 * 1024 * 1024,
  maxDepth = 128,
  maxEntries = 1e6,
  omitUndefined = false
} = {}) {
  if (!["binary", "json"].includes(format)) {
    throw new TypeError("Unknown codec format");
  }
  if (typeof omitUndefined !== "boolean") {
    throw new TypeError("omitUndefined must be boolean");
  }
  function keysOf(value) {
    const KEYS = Object.keys(value);
    if (omitUndefined) {
      let kept = 0;
      for (let i = 0; i < KEYS.length; i++) {
        if (value[KEYS[i]] !== void 0) {
          KEYS[kept++] = KEYS[i];
        }
      }
      KEYS.length = kept;
    }
    for (let i = 1; i < KEYS.length; i++) {
      if (!(KEYS[i - 1] < KEYS[i])) {
        return KEYS.sort();
      }
    }
    return KEYS;
  }
  for (const LIMIT of [maxBytes, maxDepth, maxEntries]) {
    if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
      throw new RangeError("Invalid codec limit");
    }
  }
  const ENCODER = new TextEncoder(), DECODER = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true
  });
  let textScratch = new Uint8Array(0);
  function decodeText(bytes) {
    if (typeof SharedArrayBuffer !== "function" || !(bytes.buffer instanceof SharedArrayBuffer)) {
      return DECODER.decode(bytes);
    }
    if (bytes.byteLength > SCRATCH_LIMIT) {
      return DECODER.decode(bytes.slice());
    }
    if (textScratch.length < bytes.byteLength) {
      textScratch = new Uint8Array(Math.min(SCRATCH_LIMIT, Math.max(bytes.byteLength, textScratch.length * 2)));
    }
    textScratch.set(bytes);
    return DECODER.decode(textScratch.subarray(0, bytes.byteLength));
  }
  function normalize(value, depth = 0, seen = /* @__PURE__ */ new Set(), budget = {
    count: 0
  }) {
    if (depth > maxDepth || ++budget.count > maxEntries) {
      throw new RangeError("Value codec budget exceeded");
    }
    if (value === null || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new TypeError("Finite numbers required");
      }
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === "string") {
      if (DECODER.decode(ENCODER.encode(value)) !== value) {
        throw new TypeError("Invalid Unicode string");
      }
      return value;
    }
    if (!value || typeof value !== "object" || seen.has(value)) {
      throw new TypeError("Unsupported or cyclic value");
    }
    seen.add(value);
    let result;
    if (value instanceof Uint8Array || typedKindOf(value) >= 0) {
      if (format === "json") {
        throw new TypeError("JSON codec does not support byte values");
      }
      result = value;
    } else if (Array.isArray(value)) {
      result = Array.from(value, (item) => normalize(item, depth + 1, seen, budget));
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError("Plain records required");
      }
      result = {};
      for (const KEY of keysOf(value)) {
        normalize(KEY, depth + 1, seen, budget);
        Object.defineProperty(result, KEY, {
          value: normalize(value[KEY], depth + 1, seen, budget),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
    }
    seen.delete(value);
    return result;
  }
  let scratch = null, encoding = false;
  const STRING_CACHE = /* @__PURE__ */ new Map();
  let cachedStringBytes = 0;
  function stringBytes(value) {
    let data = STRING_CACHE.get(value);
    if (data) {
      return data;
    }
    for (let i = 0; i < value.length; i++) {
      const C = value.charCodeAt(i);
      if (C >= 55296 && C <= 56319) {
        const NEXT = value.charCodeAt(++i);
        if (!(NEXT >= 56320 && NEXT <= 57343)) {
          throw new TypeError("Invalid Unicode string");
        }
      } else if (C >= 56320 && C <= 57343) {
        throw new TypeError("Invalid Unicode string");
      }
    }
    data = ENCODER.encode(value);
    if (data.length <= 256 && STRING_CACHE.size < 1024 && cachedStringBytes + data.length <= 131072) {
      STRING_CACHE.set(value, data);
      cachedStringBytes += data.length;
    }
    return data;
  }
  function encode(value) {
    return encodeTo(value, null);
  }
  function encodeInto(value, out) {
    if (!out || typeof out.reserve !== "function") {
      throw new TypeError("encodeInto requires a ByteBuffer");
    }
    if (format === "json") {
      return out.write(encodeTo(value, null));
    }
    return encodeTo(value, out);
  }
  function encodeTo(value, out) {
    const OUT = out;
    if (format === "json") {
      const BYTES = ENCODER.encode(JSON.stringify(normalize(value)));
      if (BYTES.length > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      return BYTES;
    }
    const NESTED = OUT ? true : encoding;
    if (!OUT) {
      encoding = true;
    }
    let bytes = OUT ? OUT.bytes : !NESTED && scratch ? scratch : new Uint8Array(Math.min(1024, maxBytes));
    const START = OUT ? OUT.length : 0;
    let offset = START;
    let view = new DataView(bytes.buffer);
    let entries = 0;
    const SEEN = /* @__PURE__ */ new Set(), STRINGS = /* @__PURE__ */ new Map();
    function reserve(size) {
      if (offset - START + size > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      if (offset + size > bytes.length) {
        const GROWN = Math.max(offset + size, bytes.length * 2);
        const NEXT = new Uint8Array(OUT ? GROWN : Math.min(maxBytes, GROWN));
        NEXT.set(bytes);
        bytes = NEXT;
        view = new DataView(bytes.buffer);
      }
    }
    function byte(n) {
      reserve(1);
      bytes[offset++] = n;
    }
    function length(n) {
      reserve(4);
      view.setUint32(offset, n, true);
      offset += 4;
    }
    function raw(data) {
      length(data.length);
      reserve(data.length);
      bytes.set(data, offset);
      offset += data.length;
    }
    function variable(n) {
      while (n >= 128) {
        byte(n % 128 + 128);
        n = Math.floor(n / 128);
      }
      byte(n);
    }
    function write(v, depth = 0) {
      if (depth > maxDepth || ++entries > maxEntries) {
        throw new RangeError("Value codec budget exceeded");
      }
      if (v === null) {
        byte(0);
      } else if (v === false) {
        byte(1);
      } else if (v === true) {
        byte(2);
      } else if (typeof v === "number") {
        if (!Number.isFinite(v)) {
          throw new TypeError("Finite numbers required");
        }
        if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) {
          byte(8);
          variable(v < 0 ? -v * 2 - 1 : v * 2);
        } else {
          byte(3);
          reserve(8);
          view.setFloat64(offset, v, true);
          offset += 8;
        }
      } else if (typeof v === "string") {
        const REF = STRINGS.get(v);
        if (REF !== void 0) {
          byte(9);
          variable(REF);
        } else {
          STRINGS.set(v, STRINGS.size);
          byte(4);
          raw(stringBytes(v));
        }
      } else {
        if (!v || typeof v !== "object" || SEEN.has(v)) {
          throw new TypeError("Unsupported or cyclic value");
        }
        if (v instanceof Uint8Array) {
          byte(7);
          raw(v);
          return;
        }
        const KIND = typedKindOf(v);
        if (KIND >= 0) {
          const [, , SET, SIZE] = TYPED_KINDS[KIND];
          byte(10);
          byte(KIND);
          length(v.length);
          reserve(v.length * SIZE);
          if (LITTLE_ENDIAN && bulkTyped(v, KIND)) {
            bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), offset);
            offset += v.byteLength;
            return;
          }
          for (let i = 0; i < v.length; i++) {
            let element = v[i];
            if (KIND >= FLOAT_KIND_START) {
              if (!Number.isFinite(element)) {
                throw new TypeError("Finite numbers required");
              }
              if (element === 0) {
                element = 0;
              }
            }
            view[SET](offset, element, true);
            offset += SIZE;
          }
          return;
        }
        SEEN.add(v);
        if (Array.isArray(v)) {
          byte(5);
          length(v.length);
          for (const ITEM of v) {
            write(ITEM, depth + 1);
          }
        } else {
          const PROTOTYPE = Object.getPrototypeOf(v);
          if (PROTOTYPE !== Object.prototype && PROTOTYPE !== null) {
            throw new TypeError("Plain records required");
          }
          byte(6);
          const KEYS = keysOf(v);
          length(KEYS.length);
          for (const KEY of KEYS) {
            write(KEY, depth + 1);
            write(v[KEY], depth + 1);
          }
        }
        SEEN.delete(v);
      }
    }
    try {
      byte(82);
      byte(86);
      byte(1);
      write(value);
      if (OUT) {
        OUT.bytes = bytes;
        OUT.length = offset;
        return OUT;
      }
      return bytes.slice(0, offset);
    } finally {
      if (!OUT && !NESTED) {
        scratch = bytes.length <= SCRATCH_LIMIT ? bytes : null;
        encoding = false;
      }
    }
  }
  function decode(input) {
    const BYTES = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
    if (!BYTES || BYTES.length > maxBytes) {
      throw new RangeError("Invalid codec bytes");
    }
    let result;
    if (format === "json") {
      result = normalize(JSON.parse(decodeText(BYTES)));
    } else {
      let need = function(n) {
        if (n > BYTES.length - offset) {
          throw new RangeError("Truncated codec bytes");
        }
      }, byte = function() {
        need(1);
        return BYTES[offset++];
      }, length = function() {
        need(4);
        const N = VIEW.getUint32(offset, true);
        offset += 4;
        return N;
      }, raw = function() {
        const N = length();
        need(N);
        const DATA = BYTES.subarray(offset, offset + N);
        offset += N;
        return DATA;
      }, read = function(depth = 0) {
        if (depth > maxDepth || ++entries > maxEntries) {
          throw new RangeError("Value codec budget exceeded");
        }
        const TAG = byte();
        if (TAG === 0) {
          return null;
        }
        if (TAG === 1) {
          return false;
        }
        if (TAG === 2) {
          return true;
        }
        if (TAG === 3) {
          need(8);
          const N2 = VIEW.getFloat64(offset, true);
          offset += 8;
          if (!Number.isFinite(N2) || Object.is(N2, -0) || Number.isInteger(N2) && N2 >= -2147483648 && N2 <= 2147483647) {
            throw new TypeError("Noncanonical number");
          }
          return N2;
        }
        if (TAG === 8 || TAG === 9) {
          let n = 0;
          let scale = 1;
          let part;
          for (let i = 0; i < 5; i++) {
            part = byte();
            n += (part & 127) * scale;
            if (n > 4294967295) {
              throw new TypeError("Integer overflow");
            }
            if (part < 128) {
              if (i && part === 0) {
                throw new TypeError("Noncanonical integer");
              }
              if (TAG === 9) {
                if (n >= STRINGS.length) {
                  throw new TypeError("Invalid string reference");
                }
                return STRINGS[n];
              }
              return n % 2 ? -(n + 1) / 2 : n / 2;
            }
            scale *= 128;
          }
          throw new TypeError("Invalid integer");
        }
        if (TAG === 4) {
          const VALUE = decodeText(raw());
          if (STRING_SET.has(VALUE)) {
            throw new TypeError("Noncanonical repeated string");
          }
          STRING_SET.add(VALUE);
          STRINGS.push(VALUE);
          return VALUE;
        }
        if (TAG === 7) {
          return raw().slice();
        }
        if (TAG === 10) {
          const KIND = byte();
          if (KIND >= TYPED_KINDS.length) {
            throw new TypeError("Invalid typed array kind");
          }
          const [TYPE, GET, , SIZE] = TYPED_KINDS[KIND];
          const COUNT = length();
          need(COUNT * SIZE);
          if (LITTLE_ENDIAN) {
            const START = BYTES.byteOffset + offset;
            const ARRAY2 = new TYPE(BYTES.buffer.slice(START, START + COUNT * SIZE));
            if (KIND >= FLOAT_KIND_START) {
              for (let i = 0; i < COUNT; i++) {
                const ELEMENT = ARRAY2[i];
                if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
                  throw new TypeError("Noncanonical typed array number");
                }
              }
            }
            offset += COUNT * SIZE;
            return ARRAY2;
          }
          const ARRAY = new TYPE(COUNT);
          for (let i = 0; i < COUNT; i++) {
            const ELEMENT = VIEW[GET](offset, true);
            if (KIND >= FLOAT_KIND_START && (!Number.isFinite(ELEMENT) || Object.is(ELEMENT, -0))) {
              throw new TypeError("Noncanonical typed array number");
            }
            ARRAY[i] = ELEMENT;
            offset += SIZE;
          }
          return ARRAY;
        }
        if (TAG !== 5 && TAG !== 6) {
          throw new TypeError("Invalid codec tag");
        }
        const N = length();
        if (N > maxEntries - entries) {
          throw new RangeError("Value codec budget exceeded");
        }
        if (TAG === 5) {
          const ARR = [];
          for (let i = 0; i < N; i++) {
            ARR.push(read(depth + 1));
          }
          return ARR;
        }
        const OBJ = {};
        let previous;
        for (let i = 0; i < N; i++) {
          const KEY = read(depth + 1);
          if (typeof KEY !== "string" || i && KEY <= previous) {
            throw new TypeError("Noncanonical record key");
          }
          if (KEY === "__proto__") {
            Object.defineProperty(OBJ, KEY, {
              value: read(depth + 1),
              enumerable: true,
              writable: true,
              configurable: true
            });
          } else {
            OBJ[KEY] = read(depth + 1);
          }
          previous = KEY;
        }
        return OBJ;
      };
      let offset = 0;
      let entries = 0;
      const STRINGS = [], STRING_SET = /* @__PURE__ */ new Set();
      const VIEW = new DataView(BYTES.buffer, BYTES.byteOffset, BYTES.byteLength);
      if (byte() !== 82 || byte() !== 86 || byte() !== 1) {
        throw new TypeError("Invalid codec header");
      }
      result = read();
      if (offset !== BYTES.length) {
        throw new TypeError("Trailing codec bytes");
      }
    }
    if (format === "json") {
      const CANONICAL = encode(result);
      if (CANONICAL.length !== BYTES.length || CANONICAL.some((v, i) => v !== BYTES[i])) {
        throw new TypeError("Noncanonical codec bytes");
      }
    }
    return result;
  }
  return Object.freeze({
    format,
    encode,
    encodeInto,
    decode
  });
}
var BINARY_CODEC = createValueCodec();
var JSON_CODEC = createValueCodec({
  format: "json"
});

// modules/region-sync/input-link.js
var RESERVATION_STATUS = /* @__PURE__ */ new Set([
  "accepted",
  "disabled",
  "late",
  "too-far",
  "boundary",
  "inactive",
  "sequence",
  "tick-order",
  "capacity"
]);
function validTick(tick) {
  return Number.isSafeInteger(tick) && tick >= 0;
}
function createWire(session, maxPacketBytes) {
  const LIMITS = session.limits;
  if (!Number.isSafeInteger(maxPacketBytes) || maxPacketBytes > 16 * 1024 * 1024 || maxPacketBytes < 1024 + LIMITS.maxPendingCommands * (LIMITS.maxPayloadBytes + 64)) {
    throw new RangeError("Region wire capacity must fit a full sealed command batch");
  }
  const CODEC = createValueCodec({
    maxBytes: maxPacketBytes,
    maxDepth: 8,
    maxEntries: LIMITS.maxPendingCommands * 16 + 64
  });
  const GROUP = session.group;
  const HEADER = [REGION_SYNC_VERSION, GROUP.id, GROUP.epoch];
  CODEC.encode(HEADER);
  function unpack(data, length, alternateLength) {
    const FRAME = CODEC.decode(data);
    if (!Array.isArray(FRAME) || FRAME.length !== length && FRAME.length !== alternateLength) {
      throw new TypeError("Invalid region wire frame");
    }
    if (FRAME[1] !== GROUP.id || FRAME[2] !== GROUP.epoch) {
      return null;
    }
    if (FRAME[0] !== REGION_SYNC_VERSION) {
      throw new Error("Region wire version mismatch");
    }
    return FRAME;
  }
  return {
    input(sequence, payload, executeTick) {
      if (!Number.isSafeInteger(sequence) || sequence < 0 || !(payload instanceof Uint8Array) || payload.length > LIMITS.maxPayloadBytes || executeTick !== void 0 && !validTick(executeTick)) {
        throw new TypeError("Invalid region input");
      }
      return CODEC.encode(
        executeTick === void 0 ? [...HEADER, sequence, payload] : [...HEADER, sequence, payload, executeTick]
      );
    },
    readInput(data) {
      const FRAME = unpack(data, 5, 6);
      return FRAME && {
        version: FRAME[0],
        groupId: FRAME[1],
        epoch: FRAME[2],
        sequence: FRAME[3],
        payload: FRAME[4],
        ...FRAME.length === 6 ? { executeTick: FRAME[5] } : {}
      };
    },
    batch(packet) {
      return CODEC.encode([
        ...HEADER,
        packet.fromTick,
        packet.toTick,
        packet.commands.map((command) => [
          command.tick,
          session.playerIndex(command.playerId),
          command.sequence,
          command.payload
        ])
      ]);
    },
    reservation(sequence, tick, status) {
      return CODEC.encode([...HEADER, "reservation", sequence, tick, status]);
    },
    readServer(data) {
      const FRAME = unpack(data, 6, 7);
      if (!FRAME) {
        return null;
      }
      if (FRAME.length === 7) {
        if (FRAME[3] !== "reservation" || !validTick(FRAME[4]) || !validTick(FRAME[5]) || !RESERVATION_STATUS.has(FRAME[6])) {
          throw new TypeError("Invalid region reservation receipt");
        }
        return { receipt: { sequence: FRAME[4], tick: FRAME[5], status: FRAME[6] } };
      }
      if (!Array.isArray(FRAME[5]) || FRAME[5].length > LIMITS.maxPendingCommands) {
        throw new RangeError("Invalid region wire command count");
      }
      return {
        version: FRAME[0],
        groupId: FRAME[1],
        epoch: FRAME[2],
        fromTick: FRAME[3],
        toTick: FRAME[4],
        commands: FRAME[5].map((row) => {
          if (!Array.isArray(row) || row.length !== 4 || !Number.isInteger(row[1]) || row[1] < 0) {
            throw new TypeError("Invalid region wire command");
          }
          const PLAYER_ID = session.playerIdAt(row[1]);
          if (PLAYER_ID === void 0) {
            throw new TypeError("Unknown region wire player index");
          }
          return { tick: row[0], playerId: PLAYER_ID, sequence: row[2], payload: row[3] };
        })
      };
    }
  };
}
function transportCheck(transport) {
  if (typeof transport?.send !== "function" || typeof transport?.subscribe !== "function") {
    throw new TypeError("Region input needs a reliable ordered transport");
  }
}
function report(callback, error, playerId) {
  try {
    callback(error, playerId);
  } catch {
  }
}
function createRegionInputRelay({
  host,
  maxPacketBytes = 1024 * 1024,
  onPeerError = () => {
  },
  onReservedCommand
} = {}) {
  if (!(host instanceof RegionInputHost) || typeof onPeerError !== "function" || onReservedCommand !== void 0 && typeof onReservedCommand !== "function") {
    throw new TypeError("Region input host required");
  }
  const WIRE = createWire(host, maxPacketBytes);
  const LINKS = /* @__PURE__ */ new Map();
  let closed = false;
  function detach(playerId, link) {
    if (LINKS.get(playerId) !== link) {
      return false;
    }
    LINKS.delete(playerId);
    link.unsubscribe?.();
    return true;
  }
  function fail(playerId, link, error) {
    detach(playerId, link);
    report(onPeerError, error, playerId);
  }
  return Object.freeze({
    get size() {
      return LINKS.size;
    },
    attach(playerId, transport) {
      transportCheck(transport);
      if (closed || !host.isPlayerActive(playerId) || playerId === host.group.hostId || LINKS.has(playerId)) {
        throw new Error("Invalid or duplicate region input link");
      }
      const LINK = { transport, unsubscribe: null };
      LINKS.set(playerId, LINK);
      try {
        LINK.unsubscribe = transport.subscribe((data) => {
          if (LINKS.get(playerId) !== LINK) {
            return;
          }
          try {
            const PACKET = WIRE.readInput(data);
            if (PACKET && Object.hasOwn(PACKET, "executeTick")) {
              let accepted;
              const CAPTURE = onReservedCommand ? (command) => accepted = command : void 0;
              const STATUS = host.receiveReservation(playerId, PACKET, CAPTURE);
              let sent = true;
              try {
                if (accepted) {
                  onReservedCommand(accepted);
                }
              } finally {
                if (STATUS !== null) {
                  sent = transport.send(
                    WIRE.reservation(PACKET.sequence, PACKET.executeTick, STATUS)
                  ) !== false;
                }
              }
              if (!sent) {
                throw new Error("Region reservation receipt unavailable");
              }
            } else if (PACKET) {
              if (host.limits.reservationWindowTicks) {
                throw new Error("Region reservation tick required");
              }
              host.receiveInput(playerId, PACKET);
            }
          } catch (error) {
            fail(playerId, LINK, error);
          }
        });
        if (LINKS.get(playerId) !== LINK) {
          LINK.unsubscribe();
        }
      } catch (error) {
        LINKS.delete(playerId);
        throw error;
      }
      return () => detach(playerId, LINK);
    },
    publish(toTick, { broadcast = true } = {}) {
      if (closed) {
        throw new Error("Region relay closed");
      }
      const PACKET = host.seal(toTick);
      const DATA = WIRE.batch(PACKET);
      const FAILED_PLAYERS = [];
      if (broadcast) {
        for (const [PLAYER, LINK] of LINKS) {
          try {
            if (LINK.transport.send(DATA) === false) {
              throw new Error("Region input send unavailable");
            }
          } catch (error) {
            FAILED_PLAYERS.push(PLAYER);
            fail(PLAYER, LINK, error);
          }
        }
      }
      return { packet: PACKET, bytes: DATA, failedPlayers: FAILED_PLAYERS };
    },
    close() {
      closed = true;
      for (const [PLAYER, LINK] of LINKS) {
        detach(PLAYER, LINK);
      }
    }
  });
}
function createRegionInputClient({
  replica,
  localPlayerId,
  transport,
  observer = false,
  maxPacketBytes = 1024 * 1024,
  onError = () => {
  },
  onReservation = () => {
  }
} = {}) {
  if (!(replica instanceof RegionInputReplica) || typeof localPlayerId !== "string" || !localPlayerId.length || localPlayerId.length > 128 || typeof observer !== "boolean" || !observer && !replica.isPlayerActive(localPlayerId) || replica.group.hostId === localPlayerId || typeof onError !== "function" || typeof onReservation !== "function") {
    throw new TypeError("Region input replica or local player");
  }
  transportCheck(transport);
  const WIRE = createWire(replica, maxPacketBytes);
  let closed = false;
  let failed = false;
  const UNSUBSCRIBE = transport.subscribe((data) => {
    if (closed || failed) {
      return;
    }
    try {
      const PACKET = WIRE.readServer(data);
      if (PACKET?.receipt) {
        if (!replica.limits.reservationWindowTicks) {
          throw new Error("Unexpected reservation receipt");
        }
        onReservation(PACKET.receipt);
      } else if (PACKET) {
        replica.receive(replica.group.hostId, PACKET);
      }
    } catch (error) {
      failed = true;
      report(onError, error, localPlayerId);
    }
  });
  return Object.freeze({
    get failed() {
      return failed;
    },
    submit(sequence, payload, executeTick) {
      const RESERVED = Boolean(replica.limits.reservationWindowTicks);
      if (executeTick !== void 0 !== RESERVED) {
        throw new TypeError("Region reservation setting and tick must match");
      }
      if (closed || failed || !replica.isPlayerActive(localPlayerId)) {
        return false;
      }
      return transport.send(WIRE.input(sequence, payload, executeTick)) !== false;
    },
    close() {
      if (!closed) {
        closed = true;
        UNSUBSCRIBE();
      }
    }
  });
}

// modules/region-sync/recovery.js
function createSingleRegionRecovery({ timeoutMs, onTimeout, schedule = setTimeout, cancel = clearTimeout }) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || typeof onTimeout !== "function") {
    throw new TypeError("Invalid region recovery policy");
  }
  let used = false;
  let pending = false;
  let timer;
  function finish() {
    if (!pending) {
      return;
    }
    pending = false;
    cancel(timer);
    timer = void 0;
  }
  return Object.freeze({
    get pending() {
      return pending;
    },
    begin() {
      if (used) {
        return false;
      }
      used = true;
      pending = true;
      timer = schedule(() => {
        if (!pending) {
          return;
        }
        pending = false;
        timer = void 0;
        onTimeout();
      }, timeoutMs);
      return true;
    },
    finish
  });
}

// modules/region-sync/catch-up-progress.js
function getRegionCatchUpProgress({ startTick, appliedTick, targetTick }) {
  if (![startTick, appliedTick, targetTick].every((tick) => Number.isSafeInteger(tick) && tick >= 0) || targetTick <= startTick) {
    return null;
  }
  const TOTAL_TICKS = targetTick - startTick;
  const COMPLETED_TICKS = Math.max(0, Math.min(TOTAL_TICKS, appliedTick - startTick));
  return { completedTicks: COMPLETED_TICKS, totalTicks: TOTAL_TICKS, fraction: COMPLETED_TICKS / TOTAL_TICKS };
}

// modules/region-sync/batch-journal.js
function createRegionBatchJournal({ group, maxTicks = 120, maxPackets = 120, maxBytes = 2 * 1024 * 1024 } = {}) {
  if (typeof group?.id !== "string" || !group.id.length || !Number.isSafeInteger(group.epoch) || group.epoch < 0 || ![maxTicks, maxPackets, maxBytes].every((limit) => Number.isSafeInteger(limit) && limit > 0)) {
    throw new RangeError("Invalid region batch journal configuration");
  }
  const { id: GROUP_ID, epoch: EPOCH } = group;
  const ENTRIES = [];
  let throughTick = null;
  let retainedBytes = 0;
  return Object.freeze({
    get throughTick() {
      return throughTick;
    },
    get oldestTick() {
      return ENTRIES[0]?.fromTick ?? throughTick;
    },
    append(packet, bytes) {
      if (packet?.groupId !== GROUP_ID || packet.epoch !== EPOCH || !Number.isSafeInteger(packet.fromTick) || packet.fromTick < 0 || !Number.isSafeInteger(packet.toTick) || packet.toTick <= packet.fromTick || throughTick !== null && packet.fromTick !== throughTick) {
        throw new RangeError("Noncontiguous region batch journal append");
      }
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) {
        throw new TypeError("Invalid region batch journal bytes");
      }
      const { fromTick: FROM_TICK, toTick: TO_TICK } = packet;
      throughTick = TO_TICK;
      if (bytes.byteLength > maxBytes || TO_TICK - FROM_TICK > maxTicks) {
        ENTRIES.length = 0;
        retainedBytes = 0;
        return;
      }
      ENTRIES.push({ fromTick: FROM_TICK, toTick: TO_TICK, bytes: Uint8Array.from(bytes) });
      retainedBytes += bytes.byteLength;
      while (ENTRIES.length > maxPackets || retainedBytes > maxBytes || TO_TICK - ENTRIES[0].fromTick > maxTicks) {
        retainedBytes -= ENTRIES.shift().bytes.byteLength;
      }
    },
    readFrom(tick) {
      if (!Number.isSafeInteger(tick) || tick < 0) {
        throw new RangeError("Invalid region replay tick");
      }
      if (tick === throughTick) {
        return [];
      }
      const FIRST = ENTRIES.findIndex((entry) => entry.fromTick <= tick && tick < entry.toTick);
      return FIRST === -1 ? null : ENTRIES.slice(FIRST).map((entry) => Uint8Array.from(entry.bytes));
    }
  });
}

// modules/region-sync/command-dispatch.js
function createRegionCommandDispatcher({
  dispatch,
  now = () => performance.now(),
  schedule = setTimeout,
  cancel = clearTimeout,
  deadline = () => Infinity,
  mode = "adaptive",
  maxWaitMs = 8,
  maxQueued = 128,
  sampleMs = 250,
  highRate = 300,
  lowRate = 120,
  highCPU = 0.12,
  lowCPU = 0.04,
  enterWindows = 2,
  exitWindows = 4
} = {}) {
  if (typeof dispatch !== "function" || !["adaptive", "immediate", "batch"].includes(mode) || !Number.isFinite(maxWaitMs) || maxWaitMs < 0 || !Number.isInteger(maxQueued) || maxQueued < 1 || !Number.isFinite(sampleMs) || sampleMs <= 0 || highRate <= lowRate || highCPU <= lowCPU || !Number.isInteger(enterWindows) || enterWindows < 1 || !Number.isInteger(exitWindows) || exitWindows < 1) {
    throw new RangeError("Invalid adaptive command dispatch options");
  }
  let queue = [];
  let timer = null;
  let timerAt = Infinity;
  let closed = false;
  let batching = mode === "batch";
  let high = 0;
  let low = 0;
  let offered = 0;
  let cost = 0;
  let sampleAt = now();
  let firstAt = 0;
  let maxWait = 0;
  let flushes = 0;
  let batched = 0;
  function sample(at) {
    const ELAPSED = at - sampleAt;
    if (mode !== "adaptive" || ELAPSED < sampleMs) {
      return;
    }
    const RATE = offered * 1e3 / ELAPSED;
    const CPU = cost / ELAPSED;
    high = RATE >= highRate || CPU >= highCPU ? high + 1 : 0;
    low = RATE <= lowRate && CPU <= lowCPU ? low + 1 : 0;
    if (batching && (low >= exitWindows || ELAPSED >= sampleMs * (exitWindows + 1))) {
      batching = false;
    }
    if (!batching && high >= enterWindows) {
      batching = true;
    }
    offered = 0;
    cost = 0;
    sampleAt = at;
  }
  function flush() {
    if (timer !== null) {
      cancel(timer);
    }
    timer = null;
    timerAt = Infinity;
    if (closed || !queue.length) {
      return;
    }
    const ENTRIES = queue;
    queue = [];
    const AT = now();
    maxWait = Math.max(maxWait, AT - firstAt);
    flushes++;
    if (ENTRIES.length > 1) {
      batched += ENTRIES.length;
    }
    dispatch(ENTRIES, AT);
    cost += Math.max(0, now() - AT);
  }
  return Object.freeze({
    enqueue(input, recipients = 1) {
      if (closed) {
        return false;
      }
      const AT = now();
      sample(AT);
      offered += Math.max(0, recipients);
      if (!queue.length) {
        firstAt = AT;
      }
      queue.push(input);
      const WAKE = Math.min(firstAt + maxWaitMs, deadline(AT));
      if (!batching || queue.length >= maxQueued || WAKE <= AT) {
        flush();
      } else if (WAKE < timerAt) {
        if (timer !== null) {
          cancel(timer);
        }
        timerAt = WAKE;
        timer = schedule(flush, WAKE - AT);
      }
      return true;
    },
    flush,
    sample(at = now()) {
      sample(at);
    },
    snapshot() {
      return { batching, queued: queue.length, maxWaitMs: maxWait, flushes, batched };
    },
    close() {
      closed = true;
      if (timer !== null) {
        cancel(timer);
      }
      timer = null;
      timerAt = Infinity;
      queue = [];
    }
  });
}

// modules/region-sync/command-stream.js
var REGION_WIDE_COMMAND_FRAME = 252;
var REGION_COMMAND_FRAME = 253;
var REGION_SEAL_FRAME = 254;
var HEADER_BYTES = 7;
var ROW_BYTES = 14;
var WIDE_ROW_BYTES = 18;
var SEAL_BYTES = 15;
function unsigned(value, max) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError("Stream field out of range");
  }
  return value;
}
function encodeRegionCommands(epoch, commands) {
  unsigned(epoch, 4294967295);
  unsigned(commands.length, 65535);
  if (!commands.length) {
    throw new RangeError("Empty command frame");
  }
  let payloadBytes = 0;
  let wide = false;
  for (const COMMAND of commands) {
    if (!(COMMAND.payload instanceof Uint8Array) || !COMMAND.payload.length) {
      throw new TypeError("Missing command payload");
    }
    payloadBytes += unsigned(COMMAND.payload.length, 65535);
    wide = unsigned(COMMAND.sequence, Number.MAX_SAFE_INTEGER) > 4294967295 || wide;
  }
  const ROW_SIZE = wide ? WIDE_ROW_BYTES : ROW_BYTES;
  const DATA = new Uint8Array(HEADER_BYTES + commands.length * ROW_SIZE + payloadBytes);
  const VIEW = new DataView(DATA.buffer);
  VIEW.setUint8(0, wide ? REGION_WIDE_COMMAND_FRAME : REGION_COMMAND_FRAME);
  VIEW.setUint32(1, epoch);
  VIEW.setUint16(5, commands.length);
  let at = HEADER_BYTES;
  for (const C of commands) {
    VIEW.setUint32(at, unsigned(C.tick, 4294967295));
    VIEW.setUint16(at + 4, unsigned(C.order, 65535));
    VIEW.setUint16(at + 6, unsigned(C.playerIndex, 65535));
    if (wide) {
      VIEW.setFloat64(at + 8, C.sequence);
    } else {
      VIEW.setUint32(at + 8, C.sequence);
    }
    VIEW.setUint16(at + ROW_SIZE - 2, C.payload.length);
    DATA.set(C.payload, at + ROW_SIZE);
    at += ROW_SIZE + C.payload.length;
  }
  return DATA;
}
function encodeRegionCommandSeal(epoch, from, to, count) {
  const DATA = new Uint8Array(SEAL_BYTES);
  const VIEW = new DataView(DATA.buffer);
  VIEW.setUint8(0, REGION_SEAL_FRAME);
  VIEW.setUint32(1, unsigned(epoch, 4294967295));
  VIEW.setUint32(5, unsigned(from, 4294967295));
  VIEW.setUint32(9, unsigned(to, 4294967295));
  VIEW.setUint16(13, unsigned(count, 65535));
  return DATA;
}
function readCommandRows(data, view, wide, count, replica, onRow) {
  const ROW_SIZE = wide ? WIDE_ROW_BYTES : ROW_BYTES;
  const LIMITS = replica.limits;
  let at = HEADER_BYTES;
  for (let index = 0; index < count; index++) {
    if (at + ROW_SIZE > data.length) {
      throw new Error("Truncated stream command");
    }
    const TICK = view.getUint32(at);
    const ORDER = view.getUint16(at + 4);
    const PLAYER_ID = replica.playerIdAt(view.getUint16(at + 6));
    const SEQUENCE = wide ? view.getFloat64(at + 8) : view.getUint32(at + 8);
    const LENGTH = view.getUint16(at + ROW_SIZE - 2);
    at += ROW_SIZE;
    if (!LENGTH || LENGTH > LIMITS.maxPayloadBytes || at + LENGTH > data.length || !PLAYER_ID || !Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0 || TICK - replica.tick >= LIMITS.maxBufferedTicks) {
      throw new Error("Invalid stream command");
    }
    const COMMAND = {
      tick: TICK,
      playerId: PLAYER_ID,
      sequence: SEQUENCE,
      payload: data.slice(at, at + LENGTH)
    };
    onRow(COMMAND, ORDER);
    at += LENGTH;
  }
  if (at !== data.length) {
    throw new Error("Unexpected stream bytes");
  }
}
function createRegionCommandInbox({ replica, onCommand = () => {
} }) {
  const BUFFERED = /* @__PURE__ */ new Map();
  let total = 0;
  const LIMITS = replica.limits;
  function discardThrough(to) {
    for (const [TICK, COMMANDS] of BUFFERED) {
      if (TICK >= to) {
        continue;
      }
      total -= COMMANDS.length;
      BUFFERED.delete(TICK);
    }
  }
  return Object.freeze({
    discardThrough,
    /** Read provisional copies; the ordered carrier must still deliver the original frames to receive(). */
    receiveCommands(data, accept) {
      const WIDE = data[0] === REGION_WIDE_COMMAND_FRAME;
      if (!WIDE && data[0] !== REGION_COMMAND_FRAME || data.length < HEADER_BYTES) {
        return false;
      }
      const VIEW = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const COUNT = VIEW.getUint16(5);
      if (VIEW.getUint32(1) !== replica.group.epoch || !COUNT || COUNT > LIMITS.maxBufferedCommands) {
        return false;
      }
      const ROWS = [];
      try {
        readCommandRows(data, VIEW, WIDE, COUNT, replica, (command, order) => {
          if (command.tick >= replica.sealedThrough && order < LIMITS.maxPendingCommands) {
            ROWS.push({ ...command, order });
          }
        });
      } catch {
        return false;
      }
      for (const ROW of ROWS) {
        accept(ROW);
      }
      return true;
    },
    receive(data) {
      const WIDE = data[0] === REGION_WIDE_COMMAND_FRAME;
      const COMMAND_FRAME = WIDE || data[0] === REGION_COMMAND_FRAME;
      if (!COMMAND_FRAME && data[0] !== REGION_SEAL_FRAME) {
        return false;
      }
      const SIZE = COMMAND_FRAME ? HEADER_BYTES : SEAL_BYTES;
      if (data.length < SIZE) {
        throw new Error("Truncated stream frame");
      }
      const VIEW = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const EPOCH = VIEW.getUint32(1);
      if (EPOCH !== replica.group.epoch) {
        throw new Error("Region command epoch mismatch");
      }
      if (COMMAND_FRAME) {
        const COUNT2 = VIEW.getUint16(5);
        if (!COUNT2 || total + COUNT2 > LIMITS.maxBufferedCommands) {
          throw new Error("Region command inbox capacity");
        }
        readCommandRows(data, VIEW, WIDE, COUNT2, replica, (command, order) => {
          if (command.tick < replica.sealedThrough) {
            throw new Error("Invalid stream command");
          }
          const ROW = BUFFERED.get(command.tick) ?? [];
          if (order !== ROW.length || order >= LIMITS.maxPendingCommands) {
            throw new Error("Stream command gap");
          }
          ROW.push(command);
          BUFFERED.set(command.tick, ROW);
          total++;
          onCommand(command);
        });
        return true;
      }
      if (data.length !== SEAL_BYTES) {
        throw new Error("Invalid stream seal length");
      }
      const FROM_TICK = VIEW.getUint32(5);
      const TO_TICK = VIEW.getUint32(9);
      const COUNT = VIEW.getUint16(13);
      if (FROM_TICK !== replica.sealedThrough || TO_TICK <= FROM_TICK || TO_TICK - FROM_TICK > LIMITS.maxBatchTicks) {
        throw new Error("Invalid stream seal");
      }
      const COMMANDS = [];
      for (let tick = FROM_TICK; tick < TO_TICK; tick++) {
        COMMANDS.push(...BUFFERED.get(tick) ?? []);
      }
      if (COMMANDS.length !== COUNT) {
        throw new Error("Missing command at stream seal");
      }
      replica.receive(replica.group.hostId, {
        version: REGION_SYNC_VERSION,
        groupId: replica.group.id,
        epoch: EPOCH,
        fromTick: FROM_TICK,
        toTick: TO_TICK,
        commands: COMMANDS
      });
      discardThrough(TO_TICK);
      return true;
    }
  });
}

// modules/region-sync/desync-vote.js
function createDesyncVote({ retainTicks = 4 } = {}) {
  if (!Number.isSafeInteger(retainTicks) || retainTicks < 1) {
    throw new RangeError("retainTicks must be a positive integer");
  }
  const BY_TICK = /* @__PURE__ */ new Map();
  const DECIDED = /* @__PURE__ */ new Map();
  function prune(latestTick) {
    for (const TICK of BY_TICK.keys()) {
      if (TICK < latestTick - retainTicks) {
        BY_TICK.delete(TICK);
        DECIDED.delete(TICK);
      }
    }
  }
  function decide(tick, reports, streamingCount) {
    const GROUPS = /* @__PURE__ */ new Map();
    for (const [PEER_ID, HASH] of reports) {
      const GROUP = GROUPS.get(HASH) ?? [];
      GROUP.push(PEER_ID);
      GROUPS.set(HASH, GROUP);
    }
    const RANKED = [...GROUPS.entries()].sort((a, b) => b[1].length - a[1].length);
    const REPORTED = reports.size;
    const CLEAR_LEAD = RANKED.length === 1 || RANKED[1][1].length < RANKED[0][1].length;
    if (REPORTED < streamingCount && !(CLEAR_LEAD && RANKED[0][1].length > streamingCount / 2)) {
      return null;
    }
    let majorityHash = RANKED[0][0];
    let majority = RANKED[0][1];
    if (!CLEAR_LEAD) {
      const FIRST_HASH = reports.values().next().value;
      majorityHash = FIRST_HASH;
      majority = GROUPS.get(FIRST_HASH);
    }
    const MAJORITY_HASH = majorityHash;
    const MAJORITY = majority;
    const MINORITY = [...reports.entries()].filter(([, hash]) => hash !== MAJORITY_HASH).map(([peerId]) => peerId);
    return { tick, hash: MAJORITY_HASH, majority: MAJORITY, minority: MINORITY };
  }
  return {
    // 해시 보고를 기록합니다. 판정이 확정되는 보고에서만 verdict를
    // 돌려주고, 그 외에는 null입니다. 같은 틱의 재판정은 없습니다.
    report(peerId, tick, hash, streamingCount) {
      if (typeof peerId !== "string" || !peerId) {
        throw new TypeError("peerId must be a non-empty string");
      }
      if (!Number.isSafeInteger(tick) || tick < 0) {
        throw new RangeError("tick must be a non-negative integer");
      }
      if (!Number.isSafeInteger(streamingCount) || streamingCount < 1) {
        throw new RangeError("streamingCount must be a positive integer");
      }
      prune(tick);
      if (DECIDED.has(tick)) {
        return null;
      }
      let reports = BY_TICK.get(tick);
      if (!reports) {
        reports = /* @__PURE__ */ new Map();
        BY_TICK.set(tick, reports);
      }
      if (!reports.has(peerId)) {
        reports.set(peerId, hash);
      }
      const VERDICT = decide(tick, reports, streamingCount);
      if (VERDICT) {
        DECIDED.set(tick, VERDICT);
      }
      return VERDICT;
    },
    verdict(tick) {
      return DECIDED.get(tick) ?? null;
    },
    forget(peerId) {
      for (const REPORTS of BY_TICK.values()) {
        REPORTS.delete(peerId);
      }
    },
    clear() {
      BY_TICK.clear();
      DECIDED.clear();
    }
  };
}

// modules/region-sync/checkpoint-catchup.js
function createCheckpointCatchUp({
  leadTicks = 3,
  requestTimeoutMs = 5e3,
  schedule = setTimeout,
  cancel = clearTimeout,
  onRequestSnapshot,
  onReady,
  onFailed
} = {}) {
  if (!Number.isSafeInteger(leadTicks) || leadTicks < 0) {
    throw new RangeError("leadTicks must be a non-negative integer");
  }
  if (typeof onRequestSnapshot !== "function" || typeof onReady !== "function") {
    throw new TypeError("onRequestSnapshot and onReady callbacks are required");
  }
  const PENDING = /* @__PURE__ */ new Map();
  const TRIED = /* @__PURE__ */ new Map();
  function fail(joinerId, reason) {
    const ENTRY = PENDING.get(joinerId);
    if (ENTRY?.timer !== void 0) {
      cancel(ENTRY.timer);
    }
    PENDING.delete(joinerId);
    TRIED.delete(joinerId);
    onFailed?.(joinerId, reason);
  }
  function askNext(joinerId, donors) {
    const TRIED_SET = TRIED.get(joinerId) ?? /* @__PURE__ */ new Set();
    TRIED.set(joinerId, TRIED_SET);
    const DONOR_ID = donors.find((id) => id !== joinerId && !TRIED_SET.has(id));
    if (DONOR_ID === void 0) {
      fail(joinerId, "no-donor");
      return false;
    }
    TRIED_SET.add(DONOR_ID);
    const TIMER = schedule(() => {
      if (PENDING.get(joinerId)?.donorId === DONOR_ID) {
        askNext(joinerId, donors);
      }
    }, requestTimeoutMs);
    PENDING.set(joinerId, { donorId: DONOR_ID, donors, timer: TIMER });
    onRequestSnapshot(DONOR_ID, joinerId);
    return true;
  }
  return {
    // 합류자마다 한 번 호출합니다. donors는 스트리밍 중인 피어 id를
    // 선호 순서대로 넘깁니다(예: 해시 다수결 보유자 우선).
    request(joinerId, donors) {
      if (PENDING.has(joinerId)) {
        return false;
      }
      return askNext(joinerId, [...donors]);
    },
    // 도너 체크포인트 도착. journalOldestTick보다 오래된 체크포인트는
    // 테일이 닿지 않으므로 버리고 다음 도너를 시도합니다.
    acceptSnapshot(joinerId, donorId, { tick, headTick, journalOldestTick, snapshot }) {
      const ENTRY = PENDING.get(joinerId);
      if (!ENTRY || ENTRY.donorId !== donorId) {
        return false;
      }
      if (tick < journalOldestTick || tick > headTick) {
        cancel(ENTRY.timer);
        return askNext(joinerId, ENTRY.donors);
      }
      cancel(ENTRY.timer);
      PENDING.delete(joinerId);
      TRIED.delete(joinerId);
      onReady(joinerId, {
        donorId,
        snapshot,
        tick,
        activateAtTick: headTick + leadTicks
      });
      return true;
    },
    // 도너 거절·이탈 시 다음 도너로 넘어갑니다.
    donorUnavailable(joinerId, donorId) {
      const ENTRY = PENDING.get(joinerId);
      if (!ENTRY || ENTRY.donorId !== donorId) {
        return false;
      }
      cancel(ENTRY.timer);
      return askNext(joinerId, ENTRY.donors);
    },
    cancel(joinerId) {
      const ENTRY = PENDING.get(joinerId);
      if (!ENTRY) {
        return false;
      }
      cancel(ENTRY.timer);
      PENDING.delete(joinerId);
      TRIED.delete(joinerId);
      return true;
    },
    pending(joinerId) {
      return PENDING.get(joinerId)?.donorId ?? null;
    }
  };
}
export {
  REGION_COMMAND_FRAME,
  REGION_SEAL_FRAME,
  REGION_SYNC_VERSION,
  REGION_WIDE_COMMAND_FRAME,
  RegionInputContinuityError,
  RegionInputHost,
  RegionInputReplica,
  createCheckpointCatchUp,
  createDesyncVote,
  createRegionBatchJournal,
  createRegionCommandDispatcher,
  createRegionCommandInbox,
  createRegionInputClient,
  createRegionInputHost,
  createRegionInputRelay,
  createRegionInputReplica,
  createRegionTransition,
  createSingleRegionRecovery,
  encodeRegionCommandSeal,
  encodeRegionCommands,
  getRegionCatchUpProgress
};
