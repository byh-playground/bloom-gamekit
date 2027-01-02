// modules/interpolation/intervals.js
var Intervals = class _Intervals {
  // Shared simulation-time intervals for both public presentation APIs.
  // A revision is one clock domain. No receipt-time retargeting inside that domain.
  static bufferInterval(track, old, {
    origin,
    timeMs,
    previousTimeMs,
    stepMs,
    delayMs,
    continuous,
    seeded,
    initialTimeMs,
    reset,
    resetAt,
    deferHistory
  }) {
    const START = continuous ? previousTimeMs : seeded ? initialTimeMs ?? timeMs - stepMs : timeMs;
    if (!Number.isFinite(START) || START > timeMs) {
      throw new RangeError("initialTimeMs must be finite and <= timeMs");
    }
    track.startedAt = track.at = origin + START;
    track.durationMs = timeMs - START;
    track.bornAt = continuous ? old.bornAt : reset ? resetAt : origin + START;
    track.removedAt = Infinity;
    track.buffered = true;
    if (!deferHistory) {
      _Intervals.commitInterval(track, old, continuous, Math.ceil(delayMs / stepMs) + 2);
    }
    return START;
  }
  // History changes are committed only after all fields and paths in a delayed presentation packet validate.
  // The evicted interval is no longer in the readable window and can become that identity's next spare.
  static commitInterval(track, old, continuous, historyLimit) {
    const HISTORY = continuous ? old.history ?? [] : [];
    let retired;
    if (continuous) {
      old.history = void 0;
      HISTORY.push(old);
      const REMOVE = Math.max(0, HISTORY.length - historyLimit);
      if (REMOVE) {
        retired = HISTORY[0];
        HISTORY.copyWithin(0, REMOVE);
        HISTORY.length -= REMOVE;
      }
    }
    track.history = HISTORY;
    return retired;
  }
  static intervalAt(track, at) {
    if (!track || at < track.bornAt || at >= track.removedAt) {
      return null;
    }
    if (at >= track.startedAt) {
      return track;
    }
    const HISTORY = track.history;
    for (let i = 0; i < HISTORY.length; i++) {
      if (at <= HISTORY[i].startedAt + HISTORY[i].durationMs) {
        return HISTORY[i];
      }
    }
    return HISTORY[HISTORY.length - 1] ?? track;
  }
  static retainRemoved(next, previous, { origin, timeMs, nowMs, delayMs }) {
    if (!delayMs) {
      return;
    }
    for (const [ID, OLD] of previous) {
      if (!next.has(ID)) {
        const REMOVED_AT = Number.isFinite(OLD.removedAt) ? OLD.removedAt : origin + timeMs;
        if (nowMs - delayMs < REMOVED_AT) {
          next.set(ID, {
            ...OLD,
            removedAt: REMOVED_AT
          });
        }
      }
    }
  }
};
var BUFFER_INTERVAL = Intervals.bufferInterval;
var COMMIT_INTERVAL = Intervals.commitInterval;
var INTERVAL_AT = Intervals.intervalAt;
var RETAIN_REMOVED = Intervals.retainRemoved;

// modules/interpolation/schema.js
var InterpolationSchema = class _InterpolationSchema {
  /** Validate and privately copy the small declaration, never an entity snapshot. */
  static compileSchema(schema) {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
      throw new TypeError("schema must be an object");
    }
    const FIELDS = Object.entries(schema);
    if (!FIELDS.length) {
      throw new TypeError("schema must declare at least one field");
    }
    for (const [NAME, KIND] of FIELDS) {
      if (["__proto__", "prototype", "constructor"].includes(NAME)) {
        throw new TypeError("unsafe field name");
      }
      if (!["number", "angle", "discrete"].includes(KIND)) {
        throw new TypeError(`unknown kind: ${KIND}`);
      }
    }
    return FIELDS;
  }
  static finite(value, label) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(`${label} must be finite`);
    }
    return value;
  }
  /**
   * 표시 시계는 되돌아가지 않습니다. 과거 시각은 크기와 상관없이 지금 표시 시계(current)로 읽습니다.
   * 틱 예정 시각은 표시 시계보다 얼마든지 과거일 수 있어(밀린 틱을 오래된 것부터 처리) 거리로 시계 오용을 가리지 않습니다.
   */
  static displayClock(current, nowMs) {
    return Math.max(current, _InterpolationSchema.finite(nowMs, "nowMs"));
  }
  static ordinal(value, label) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`${label} must be a nonnegative safe integer`);
    }
    return value;
  }
  static readValues(fields, values) {
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      throw new TypeError("values must be an object");
    }
    return fields.map(([name, kind]) => {
      if (!Object.hasOwn(values, name)) {
        throw new TypeError(`missing field: ${name}; sparse patches are not supported`);
      }
      const VALUE = values[name];
      if (kind !== "discrete") {
        return _InterpolationSchema.finite(VALUE, name);
      }
      if (VALUE !== null && !["string", "boolean", "number"].includes(typeof VALUE)) {
        throw new TypeError(`${name} must be a scalar`);
      }
      if (typeof VALUE === "number") {
        _InterpolationSchema.finite(VALUE, name);
      }
      return VALUE;
    });
  }
  /** Validate the optional field reset mask without retaining caller-owned arrays. */
  static readResetFields(indices, names) {
    if (names === void 0) {
      return null;
    }
    if (!Array.isArray(names)) {
      throw new TypeError("resetFields must be an array");
    }
    const RESET = /* @__PURE__ */ new Set();
    for (const NAME of names) {
      if (typeof NAME !== "string" || !indices.has(NAME)) {
        throw new TypeError("resetFields must name declared fields");
      }
      const INDEX = indices.get(NAME);
      if (RESET.has(INDEX)) {
        throw new TypeError("duplicate resetFields field");
      }
      RESET.add(INDEX);
    }
    return RESET;
  }
};
var COMPILE_SCHEMA = InterpolationSchema.compileSchema;
var FINITE = InterpolationSchema.finite;
var DISPLAY_CLOCK = InterpolationSchema.displayClock;
var ORDINAL = InterpolationSchema.ordinal;
var READ_VALUES = InterpolationSchema.readValues;
var READ_RESET_FIELDS = InterpolationSchema.readResetFields;

// modules/interpolation/tracks.js
var Tracks = class _Tracks {
  static wrap(angle) {
    const VALUE = angle % TAU;
    const POSITIVE = VALUE < 0 ? VALUE + TAU : VALUE;
    return POSITIVE >= TAU || POSITIVE === 0 ? 0 : POSITIVE;
  }
  static evaluate(kind, from, to, alpha) {
    if (kind === "discrete") {
      return to;
    }
    if (alpha === 1) {
      return kind === "angle" ? _Tracks.wrap(to) : to;
    }
    if (alpha === 0) {
      return kind === "angle" ? _Tracks.wrap(from) : from;
    }
    if (kind === "angle") {
      const START = _Tracks.wrap(from);
      let delta = _Tracks.wrap(to) - START;
      if (Math.abs(Math.abs(delta) - Math.PI) <= Number.EPSILON * TAU) {
        delta = -Math.PI;
      } else if (delta > Math.PI) {
        delta -= TAU;
      } else if (delta < -Math.PI) {
        delta += TAU;
      }
      return _Tracks.wrap(START + delta * alpha);
    }
    return Math.sign(from) === Math.sign(to) ? from + (to - from) * alpha : from * (1 - alpha) + to * alpha;
  }
  static fraction(track, now, stepMs) {
    return Math.min(1, Math.max(0, (now - track.startedAt) / stepMs));
  }
  static retarget(fields, old, target, generation, now, stepMs, snap, initial, resetFields) {
    const CONTINUED = old && old.generation === generation;
    const FROM = !CONTINUED && !snap && initial ? initial : target.slice();
    if (CONTINUED && !snap) {
      const ALPHA = _Tracks.fraction(old, now, stepMs);
      for (let i = 0; i < fields.length; i++) {
        FROM[i] = _Tracks.evaluate(fields[i][1], old.from[i], old.target[i], ALPHA);
      }
    }
    if (resetFields) {
      for (const INDEX of resetFields) {
        FROM[INDEX] = target[INDEX];
      }
    }
    return {
      generation,
      from: FROM,
      target,
      startedAt: now
    };
  }
};
var EVALUATE = Tracks.evaluate;
var FRACTION = Tracks.fraction;
var RETARGET = Tracks.retarget;
var TAU = Math.PI * 2;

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

// modules/interpolation/adaptive-pacing.js
var SAMPLE_COUNT = 128;
var RECOVERY_MS = 12e3;
var WINDOW_MS = 6e3;
var UPDATE_MS = 500;
var RATE_DELTA = 0.05;
var BURST_RATE_DELTA = 0.1;
var AdaptivePacing = class {
  constructor(stepMs, baseMs, maxMs) {
    this.stepMs = stepMs;
    this.baseMs = baseMs;
    this.maxMs = maxMs;
    this.observed = new Float64Array(SAMPLE_COUNT);
    this.offsets = new Float64Array(SAMPLE_COUNT);
    this.scratch = new Float64Array(SAMPLE_COUNT);
    this.feedback = new HeadroomFeedback(stepMs, baseMs, maxMs, {
      incrementMs: stepMs / 2,
      maxIncreaseMs: stepMs * 1.5,
      maxAdjustableWaitMs: maxMs
    });
    this.reset();
  }
  reset() {
    this.size = 0;
    this.next = 0;
    this.lastAt = -Infinity;
    this.lastTime = -Infinity;
    this.lastUnstable = -Infinity;
    this.nextUpdate = 0;
    this.baseline = null;
    this.targetMs = this.baseMs;
    this.jitterTargetMs = this.baseMs;
    this.feedback.reset();
    this.rate = 1;
  }
  observe(timeMs, atMs, displayAtMs, displayedMs) {
    if (timeMs <= this.lastTime || atMs < this.lastAt) {
      return;
    }
    if (atMs === this.lastAt) {
      this.offsets[(this.next + SAMPLE_COUNT - 1) % SAMPLE_COUNT] = atMs - timeMs;
    } else {
      if (atMs - this.lastAt - (timeMs - this.lastTime) > this.stepMs / 2) {
        this.lastUnstable = atMs;
      }
      this.observed[this.next] = atMs;
      this.offsets[this.next] = atMs - timeMs;
      this.next = (this.next + 1) % SAMPLE_COUNT;
      this.size = Math.min(SAMPLE_COUNT, this.size + 1);
    }
    this.lastAt = atMs;
    this.lastTime = timeMs;
    if (atMs >= this.nextUpdate) {
      this.nextUpdate = atMs + UPDATE_MS;
      let size = 0;
      for (let i = 0; i < this.size; i++) {
        if (atMs - this.observed[i] <= WINDOW_MS) {
          this.scratch[size++] = this.offsets[i];
        }
      }
      if (size >= 12) {
        const SAMPLES = this.scratch.subarray(0, size).sort();
        this.baseline = SAMPLES[Math.ceil(size * 0.2) - 1];
        const SPREAD = SAMPLES[Math.ceil(size * 0.95) - 1] - this.baseline;
        const JITTER = Math.max(0, SPREAD - this.stepMs / 4);
        this.jitterTargetMs = Math.min(this.maxMs, this.baseMs + JITTER);
        if (JITTER > 0) {
          this.lastUnstable = atMs;
        }
      }
    }
    this.targetMs = Math.max(this.jitterTargetMs, this.feedback.floorMs);
    if (this.baseline === null || !Number.isFinite(displayedMs)) {
      return;
    }
    const DELAY = displayAtMs - this.baseline - displayedMs;
    const DEAD_BAND = Math.min(16, this.stepMs / 5);
    const SHORTFALL = this.targetMs - DELAY - DEAD_BAND;
    const EXCESS = DELAY - this.targetMs - DEAD_BAND;
    this.rate = 1;
    const HEADROOM = timeMs - displayedMs;
    if (HEADROOM > Math.max(this.targetMs + this.stepMs, this.maxMs + this.stepMs / 4) && this.feedback.canDrainBurst(displayAtMs)) {
      this.rate += Math.min(BURST_RATE_DELTA, (HEADROOM - this.targetMs) / 1e3);
    } else if (this.targetMs > this.baseMs && SHORTFALL > 0) {
      this.rate -= Math.min(RATE_DELTA, SHORTFALL / 1e3);
    } else if (atMs - this.lastUnstable >= RECOVERY_MS && EXCESS > 0) {
      this.rate += Math.min(RATE_DELTA, EXCESS / 1e3);
    }
  }
};

// modules/interpolation/playhead.js
var BoundedPlayhead = class {
  constructor(stepMs, delayMs, adaptiveMaxDelayMs) {
    this.stepMs = stepMs;
    this.delayMs = delayMs;
    this.historyDelayMs = adaptiveMaxDelayMs ?? delayMs;
    this.pacing = adaptiveMaxDelayMs === void 0 ? null : new AdaptivePacing(stepMs, delayMs, adaptiveMaxDelayMs);
    this.latest = -Infinity;
    this.time = 0;
    this.wall = 0;
    this.rate = 1;
    this.terminalEnd = null;
    this.hasInterval = false;
  }
  get effectiveRate() {
    return this.rate === 1 && this.terminalEnd === null ? this.pacing?.rate ?? 1 : this.rate;
  }
  // View-only: the wall-clock boundary at which the bounded timeline cannot advance.
  nextTickNeededAt() {
    if (!this.hasInterval || this.terminalEnd !== null || this.effectiveRate <= 0) {
      return null;
    }
    return this.wall + (this.latest - this.time) / this.effectiveRate;
  }
  // 새 표본을 넣을 때 현재 표시 시각이 밀리는지 prepare와 같은 하한으로 판정한다.
  #historyFloor(timeMs) {
    return timeMs - this.historyDelayMs - this.stepMs;
  }
  captureDeadlineMs(nextTimeMs, nowMs) {
    if (this.pacing || this.rate !== 1 || nextTimeMs <= this.latest) {
      return null;
    }
    const DEADLINE = this.nextTickNeededAt();
    if (!Number.isFinite(DEADLINE) || DEADLINE <= nowMs || this.sample(nowMs) < this.#historyFloor(nextTimeMs)) {
      return null;
    }
    return DEADLINE;
  }
  observeFrame(nowMs, waitingForTick) {
    if (!this.pacing || waitingForTick === void 0 || this.rate !== 1 || this.terminalEnd !== null) {
      return;
    }
    this.pacing.feedback.observe(nowMs, waitingForTick ? this.nextTickNeededAt() : null);
  }
  sample(nowMs) {
    if (!Number.isFinite(this.latest)) {
      return null;
    }
    if (this.rate === 0) {
      return this.time;
    }
    return Math.min(this.terminalEnd ?? this.latest, this.time + (nowMs - this.wall) * this.effectiveRate);
  }
  // 표본을 넣을 시각. displayMs는 지금 표시 시계(마지막으로 읽은 프레임 시각), nowMs는 표본이 나온 시각
  // (틱 예정 시각·수신 시각, displayMs보다 과거가 아닌 값)입니다.
  //   - 표시가 최신 표본을 향해 흐르는 중: 표시 시계에 넣습니다. 표시 시각·자세·개체 이력이 모두 같은 시각을
  //     쓰고, 표본이 나온 시각이 다음 프레임 시각보다 뒤여도 표시는 프레임 시각이 늘어난 만큼만 흐릅니다.
  //   - 표시가 최신 표본에 닿아 멈춰 있거나 첫 표본: 표본이 나온 시각에 넣습니다(표시 시계도 그 시각으로 갑니다).
  //     이전 프레임 시각에 넣으면 표시가 표본 예정보다 최대 한 프레임 앞서 나중에 한 번 더 멈춥니다.
  captureAt(displayMs, nowMs) {
    if (!Number.isFinite(displayMs) || !Number.isFinite(this.latest)) {
      return nowMs;
    }
    return this.sample(displayMs) >= this.latest ? nowMs : displayMs;
  }
  prepare(timeMs, nowMs, newEpoch, snap) {
    if (this.terminalEnd !== null && !newEpoch) {
      throw new Error("terminal presentation requires a new revision before capture");
    }
    let time = newEpoch ? snap ? timeMs : timeMs - this.delayMs : this.sample(nowMs);
    if (!newEpoch && this.rate > 0) {
      time = Math.max(time, this.#historyFloor(timeMs));
    }
    return { latest: timeMs, time: Math.min(timeMs, time), wall: nowMs };
  }
  commit(plan, newEpoch, observedAt, displayAt) {
    const PACE = this.pacing;
    const DISPLAYED = PACE && this.sample(displayAt);
    this.hasInterval = !newEpoch && (this.hasInterval || plan.latest > this.latest);
    this.latest = plan.latest;
    this.time = plan.time;
    this.wall = plan.wall;
    this.terminalEnd = null;
    if (PACE && newEpoch) {
      PACE.reset();
    }
    if (PACE && this.rate === 1 && observedAt !== null) {
      PACE.observe(plan.latest, observedAt, displayAt, newEpoch ? plan.time : DISPLAYED);
    }
  }
  finish(tailMs, nowMs) {
    if (!Number.isFinite(this.latest)) {
      throw new Error("terminal presentation requires an authoritative snapshot");
    }
    if (this.terminalEnd !== null) {
      return false;
    }
    const END = this.latest + tailMs, DISPLAYED = this.sample(nowMs);
    if (!Number.isFinite(END)) {
      throw new RangeError("terminal presentation clock overflow");
    }
    this.time = DISPLAYED;
    this.wall = nowMs;
    this.terminalEnd = END;
    return true;
  }
  setRate(rate, nowMs) {
    const DISPLAYED = this.sample(nowMs);
    if (DISPLAYED !== null) {
      this.time = rate > 0 ? Math.max(DISPLAYED, this.#historyFloor(this.latest)) : DISPLAYED;
      this.wall = nowMs;
    }
    if (rate !== this.rate) {
      this.pacing?.reset();
    }
    this.rate = rate;
  }
};

// modules/interpolation/timeline.js
var InterpolationTimeline = class {
  #fields;
  #fieldIndices;
  #stepMs;
  #tracks = /* @__PURE__ */ new Map();
  #now = -Infinity;
  #delayMs;
  #origin = 0;
  #revision = -1;
  #sequence = -1;
  #timeMs = -Infinity;
  #playhead;
  #pausedView = null;
  /** @param {{schema:import('./schema.js').Schema, stepMs:number,delayMs?:number,clock?:'fixed'|'bounded'}} options */
  constructor({ schema, stepMs, delayMs = 0, clock = "fixed" }) {
    this.#fields = COMPILE_SCHEMA(schema);
    this.#fieldIndices = new Map(this.#fields.map((field, index) => [field[0], index]));
    this.#stepMs = FINITE(stepMs, "stepMs");
    if (stepMs <= 0) {
      throw new RangeError("stepMs must be positive");
    }
    this.#delayMs = FINITE(delayMs, "delayMs");
    if (delayMs < 0 || delayMs > stepMs * 16) {
      throw new RangeError("delayMs must be between 0 and 16 steps");
    }
    if (!["fixed", "bounded"].includes(clock)) {
      throw new TypeError("unknown presentation clock policy");
    }
    if (clock === "bounded" && !delayMs) {
      throw new TypeError("bounded clock requires a positive delayMs");
    }
    this.#playhead = clock === "bounded" ? new BoundedPlayhead(stepMs, delayMs) : null;
  }
  get size() {
    return this.#tracks.size;
  }
  // 표시 시계는 이 객체가 소유하고 되돌아가지 않습니다. 과거 시각(직전 호출보다 오래된 RAF timestamp 등)은
  // 지금 표시 시계로 읽습니다.
  #clock(nowMs) {
    return DISPLAY_CLOCK(this.#now, nowMs);
  }
  #displayTime(nowMs) {
    return this.#playhead ? this.#playhead.sample(nowMs) : nowMs - this.#delayMs - this.#origin;
  }
  /** Finish authority and advance the same display clock through a finite effects tail. */
  finish({ tailMs } = {}, nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#playhead) {
      throw new Error("terminal presentation requires a bounded clock");
    }
    if (FINITE(tailMs, "tailMs") < 0) {
      throw new RangeError("tailMs must be nonnegative");
    }
    const FINISHED = this.#playhead.finish(tailMs, nowMs);
    if (FINISHED) {
      this.#now = nowMs;
    }
    return FINISHED;
  }
  #freezeView(nowMs) {
    const VIEW = /* @__PURE__ */ new Map();
    for (const [ID, TRACK] of this.#tracks) {
      const VALUES = {};
      if (this.sampleInto(ID, TRACK.generation, nowMs, VALUES)) {
        VIEW.set(ID, { generation: TRACK.generation, values: VALUES });
      }
    }
    return VIEW;
  }
  /** Change the bounded display rate after accounting for the previous rate through nowMs. */
  setRate(rate, nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#playhead || FINITE(rate, "rate") < 0) {
      throw new RangeError("setRate requires a bounded clock and nonnegative rate");
    }
    if (rate === 0 && this.#playhead.rate !== 0) {
      this.#pausedView = this.#freezeView(nowMs);
    } else if (rate > 0) {
      this.#pausedView = null;
    }
    this.#playhead.setRate(rate, nowMs);
    this.#now = nowMs;
  }
  /** Simulation time used by every sample at the supplied monotonic clock time. */
  displayTime(nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#delayMs) {
      throw new Error("displayTime requires delayed presentation");
    }
    this.#now = nowMs;
    return this.#displayTime(nowMs);
  }
  /** True only when an explicitly requested finite terminal tail has elapsed. */
  isTerminalComplete(nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#playhead) {
      throw new Error("terminal presentation requires a bounded clock");
    }
    this.#now = nowMs;
    return this.#playhead.terminalEnd !== null && this.#playhead.sample(nowMs) >= this.#playhead.terminalEnd;
  }
  /**
   * Accept one complete authoritative snapshot. Returns false for obsolete packets.
   * Invalid packets throw without changing tracks, revision, or presentation time.
   * timeMs is simulation time; nowMs is local receipt time. delayMs establishes a per-revision clock mapping.
   * resetFields snaps only named fields. initialValues seeds new identities in continuous mode.
   * Explicit teleport/reset/load/rollback overrides seeds; all supplied options are validated.
   * @param {Snapshot} packet @param {number} nowMs @returns {boolean}
   */
  accept(packet, nowMs) {
    nowMs = this.#playhead ? this.#playhead.captureAt(this.#now, this.#clock(nowMs)) : this.#clock(nowMs);
    if (!packet || typeof packet !== "object") {
      throw new TypeError("packet must be an object");
    }
    const REVISION = ORDINAL(packet.revision, "revision");
    const SEQUENCE = ORDINAL(packet.sequence, "sequence");
    const TIME_MS = FINITE(packet.timeMs, "timeMs");
    const MODE = packet.mode ?? "continuous";
    if (!["continuous", "reset", "load", "rollback"].includes(MODE)) {
      throw new TypeError("unknown snapshot mode");
    }
    if (REVISION < this.#revision || REVISION === this.#revision && SEQUENCE <= this.#sequence) {
      return false;
    }
    const CHANGED_REVISION = REVISION !== this.#revision;
    if (this.#revision !== -1 && CHANGED_REVISION && MODE === "continuous") {
      throw new RangeError("new revision requires reset, load or rollback");
    }
    if (!CHANGED_REVISION && MODE !== "continuous") {
      throw new RangeError("reset, load and rollback require a newer revision");
    }
    if (!CHANGED_REVISION && TIME_MS < this.#timeMs) {
      return false;
    }
    if (!Array.isArray(packet.entities)) {
      throw new TypeError("entities must be an array");
    }
    const NEXT = /* @__PURE__ */ new Map();
    const ORIGIN = CHANGED_REVISION ? nowMs - TIME_MS : this.#origin;
    const PLAYHEAD_PLAN = this.#playhead?.prepare(TIME_MS, nowMs, CHANGED_REVISION, MODE !== "continuous");
    if (PLAYHEAD_PLAN && (!Number.isFinite(ORIGIN) || !Number.isFinite(PLAYHEAD_PLAN.time))) {
      throw new RangeError("bounded presentation clock overflow");
    }
    for (const ENTITY of packet.entities) {
      if (!ENTITY || typeof ENTITY.id !== "string" || !ENTITY.id.length) {
        throw new TypeError("id must be a nonempty string");
      }
      if (NEXT.has(ENTITY.id)) {
        throw new TypeError("duplicate entity id");
      }
      const GENERATION = ORDINAL(ENTITY.generation, "generation");
      if (ENTITY.teleport !== void 0 && typeof ENTITY.teleport !== "boolean") {
        throw new TypeError("teleport must be boolean");
      }
      const TARGET = READ_VALUES(this.#fields, ENTITY.values);
      const INITIAL = ENTITY.initialValues === void 0 ? null : READ_VALUES(this.#fields, ENTITY.initialValues);
      const RESET_FIELDS = READ_RESET_FIELDS(this.#fieldIndices, ENTITY.resetFields);
      const OLD = this.#tracks.get(ENTITY.id);
      const SNAP = MODE !== "continuous" || ENTITY.teleport === true;
      const TRACK = RETARGET(
        this.#fields,
        OLD,
        TARGET,
        GENERATION,
        nowMs,
        this.#stepMs,
        SNAP,
        INITIAL,
        RESET_FIELDS
      );
      if (this.#delayMs > 0) {
        const CONTINUED = OLD && OLD.generation === GENERATION && !SNAP && !CHANGED_REVISION && !Number.isFinite(OLD.removedAt);
        if (CONTINUED) {
          TRACK.from = OLD.target.slice();
          if (RESET_FIELDS) {
            for (const I of RESET_FIELDS) {
              TRACK.from[I] = TARGET[I];
            }
          }
        }
        BUFFER_INTERVAL(TRACK, OLD, {
          origin: ORIGIN,
          timeMs: TIME_MS,
          previousTimeMs: this.#timeMs,
          stepMs: this.#stepMs,
          delayMs: this.#delayMs,
          continuous: CONTINUED,
          reset: SNAP,
          resetAt: PLAYHEAD_PLAN ? ORIGIN + PLAYHEAD_PLAN.time : nowMs - this.#delayMs,
          seeded: !!INITIAL && !SNAP,
          initialTimeMs: ENTITY.initialTimeMs
        });
      }
      NEXT.set(ENTITY.id, TRACK);
    }
    if (!CHANGED_REVISION && MODE === "continuous") {
      RETAIN_REMOVED(NEXT, this.#tracks, {
        origin: ORIGIN,
        timeMs: TIME_MS,
        nowMs: PLAYHEAD_PLAN ? ORIGIN + (this.#playhead.rate === 0 ? TIME_MS - this.#delayMs - this.#stepMs : PLAYHEAD_PLAN.time) + this.#delayMs : nowMs,
        delayMs: this.#delayMs
      });
    }
    this.#tracks = NEXT;
    this.#origin = ORIGIN;
    if (PLAYHEAD_PLAN) {
      this.#playhead.commit(PLAYHEAD_PLAN);
    }
    this.#revision = REVISION;
    this.#sequence = SEQUENCE;
    this.#timeMs = TIME_MS;
    this.#now = nowMs;
    if (this.#pausedView && CHANGED_REVISION) {
      this.#pausedView = null;
      this.#pausedView = this.#freezeView(nowMs);
    }
    return true;
  }
  /**
   * Write declared fields into a caller-owned reusable object; no pose allocation.
   * Returns false for absent identities and leaves out untouched.
   * Supply the same nowMs for camera, body, shadow, and every entity in a frame.
   * @param {string} id @param {number} generation @param {number} nowMs
   * @param {Record<string,number|string|boolean|null>} out @returns {boolean}
   */
  sampleInto(id, generation, nowMs, out) {
    nowMs = this.#clock(nowMs);
    if (!out || typeof out !== "object") {
      throw new TypeError("out must be a writable object");
    }
    if (this.#pausedView) {
      const ITEM = this.#pausedView.get(id);
      this.#now = nowMs;
      if (!ITEM || ITEM.generation !== generation) {
        return false;
      }
      Object.assign(out, ITEM.values);
      return true;
    }
    let track = this.#tracks.get(id);
    this.#now = nowMs;
    if (!track || track.generation !== generation) {
      return false;
    }
    const SAMPLE_AT = this.#playhead ? this.#origin + this.#displayTime(nowMs) : nowMs - this.#delayMs;
    if (this.#delayMs > 0) {
      track = INTERVAL_AT(track, SAMPLE_AT);
      if (!track) {
        return false;
      }
    }
    const ALPHA = track.durationMs === 0 ? 1 : FRACTION(track, SAMPLE_AT, track.durationMs ?? this.#stepMs);
    for (let i = 0; i < this.#fields.length; i++) {
      const FIELD = this.#fields[i];
      out[FIELD[0]] = this.#delayMs > 0 && FIELD[1] === "discrete" && ALPHA < 1 ? track.from[i] : EVALUATE(FIELD[1], track.from[i], track.target[i], ALPHA);
    }
    return true;
  }
};

// modules/interpolation/correction-offset.js
var CorrectionOffset = class {
  #durationMs;
  #nowMs = -Infinity;
  #startedAtMs = 0;
  #offset = 0;
  #previousDisplayed = 0;
  #correctedTarget = 0;
  /** @param {{durationMs:number}} options */
  constructor({ durationMs }) {
    if (FINITE(durationMs, "durationMs") <= 0) {
      throw new RangeError("durationMs must be positive");
    }
    this.#durationMs = durationMs;
  }
  /** Start from the last presented value at the renderer's monotonic time. */
  correct(previousDisplayed, correctedTarget, nowMs) {
    const NOW = DISPLAY_CLOCK(this.#nowMs, nowMs);
    const OFFSET = FINITE(previousDisplayed, "previousDisplayed") - FINITE(correctedTarget, "correctedTarget");
    if (!Number.isFinite(OFFSET)) {
      throw new RangeError("render correction offset overflow");
    }
    this.#offset = OFFSET;
    this.#nowMs = this.#startedAtMs = NOW;
    this.#previousDisplayed = previousDisplayed;
    this.#correctedTarget = correctedTarget;
  }
  /** Follow the current target while decaying the last correction's offset. */
  sample(currentTarget, nowMs) {
    FINITE(currentTarget, "currentTarget");
    this.#nowMs = DISPLAY_CLOCK(this.#nowMs, nowMs);
    if (!this.#offset) {
      return currentTarget;
    }
    const PROGRESS = (this.#nowMs - this.#startedAtMs) / this.#durationMs;
    if (PROGRESS >= 1) {
      this.reset();
      return currentTarget;
    }
    if (PROGRESS === 0 && currentTarget === this.#correctedTarget) {
      return this.#previousDisplayed;
    }
    const VALUE = currentTarget + this.#offset * (1 - PROGRESS);
    if (!Number.isFinite(VALUE)) {
      throw new RangeError("render correction value overflow");
    }
    return VALUE;
  }
  /** Clear the correction for a visual discontinuity without changing the display clock. */
  reset() {
    this.#offset = 0;
  }
};

// modules/interpolation/render-object.js
var RenderObject = class {
  static LINEAR = 0;
  static ANGLE = 1;
  static STEP = 2;
  // 타격 flash처럼 값이 증가하면 새 표현으로 즉시 시작합니다.
  static DECAY = 3;
  // 0..1 진행률이 1에서 0으로 순환하는 필드. 종료 때 역방향 보간하지 않습니다.
  static CYCLE = 4;
  static COUNTDOWN_MS = 5;
  static COUNTDOWN_SECONDS = 6;
  // 해당 필드의 부모 객체가 어떤 표시 상태인지 구분하는 scalar 키입니다.
  static STATE_KEY = 7;
  static POSITION_X = 8;
  static POSITION_Y = 9;
  static POSITION_Z = 10;
  static ORIGIN_X = 11;
  static ORIGIN_Y = 12;
  static ORIGIN_Z = 13;
  static SPAWN_LINEAR = 14;
  /** Optional bounded world-space path: {x:'x',y:'y',durationMs:400,maxPoints:64}.
   * Position fields must be declared. Shape/attachments remain game-owned. */
  static renderPath = null;
  static renderSchema = Object.freeze({});
  /** @param {unknown} context @param {object} model */
  render(_context, _model) {
    throw new Error("RenderObject 하위 타입은 render(context, model)을 구현해야 합니다.");
  }
};

// modules/interpolation/path.js
var Path = class _Path {
  // A bounded path belongs to the presentation identity, not to a renderer or effect engine.
  static pathPlan(declaration, indices) {
    if (!declaration) {
      return null;
    }
    const X = indices.get(declaration.x), Y = indices.get(declaration.y), DURATION_MS = FINITE(declaration.durationMs, "renderPath.durationMs");
    const MAX_POINTS = declaration.maxPoints ?? 64;
    if (X === void 0 || Y === void 0 || DURATION_MS <= 0 || !Number.isSafeInteger(MAX_POINTS) || MAX_POINTS < 2 || MAX_POINTS > 4096) {
      throw new TypeError("invalid renderPath");
    }
    return {
      x: X,
      y: Y,
      durationMs: DURATION_MS,
      maxPoints: MAX_POINTS
    };
  }
  static capturePath(plan, old, from, target, startMs, timeMs, points, reset, delayMs, stepMs) {
    if (!plan) {
      return null;
    }
    const PATH = reset ? [] : (old ?? []).slice();
    const ADD = (timeMs2, x, y) => {
      FINITE(timeMs2, "path timeMs");
      FINITE(x, "path x");
      FINITE(y, "path y");
      if (PATH.length && timeMs2 < PATH.at(-1).timeMs) {
        throw new RangeError("path points must be ordered");
      }
      if (PATH.length && timeMs2 === PATH.at(-1).timeMs) {
        PATH[PATH.length - 1] = {
          timeMs: timeMs2,
          x,
          y
        };
      } else {
        PATH.push({
          timeMs: timeMs2,
          x,
          y
        });
      }
    };
    if (!PATH.length) {
      ADD(startMs, from[plan.x], from[plan.y]);
    }
    if (points !== void 0) {
      if (!Array.isArray(points)) {
        throw new TypeError("pathPoints must be an array");
      }
      for (const POINT of points) {
        if (POINT.timeMs < startMs || POINT.timeMs > timeMs) {
          throw new RangeError("pathPoints must be inside this capture interval");
        }
        ADD(POINT.timeMs, POINT.x, POINT.y);
      }
    }
    ADD(timeMs, target[plan.x], target[plan.y]);
    const FLOOR = timeMs - plan.durationMs - delayMs - stepMs;
    while (PATH.length > 2 && PATH[1].timeMs < FLOOR) {
      PATH.shift();
    }
    return PATH.slice(-plan.maxPoints);
  }
  static pointAt(path, timeMs, out) {
    if (!path?.length) {
      return false;
    }
    let a = path[0];
    let b = a;
    for (let i = 1; i < path.length; i++) {
      b = path[i];
      if (timeMs <= b.timeMs) {
        break;
      }
      a = b;
    }
    const T = b.timeMs === a.timeMs ? 1 : Math.max(0, Math.min(1, (timeMs - a.timeMs) / (b.timeMs - a.timeMs)));
    out.timeMs = Math.max(path[0].timeMs, Math.min(timeMs, path.at(-1).timeMs));
    out.x = a.x + (b.x - a.x) * T;
    out.y = a.y + (b.y - a.y) * T;
    return true;
  }
  static samplePath(path, timeMs, durationMs, out) {
    let count = 0;
    const WRITE = (point) => {
      const ITEM = out[count] ?? (out[count] = {});
      Object.assign(ITEM, point);
      count++;
    };
    const HEAD = {};
    if (!_Path.pointAt(path, timeMs, HEAD)) {
      out.length = 0;
      return out;
    }
    const FLOOR = Math.max(path[0].timeMs, HEAD.timeMs - durationMs), TAIL = {};
    _Path.pointAt(path, FLOOR, TAIL);
    WRITE(TAIL);
    for (const POINT of path) {
      if (POINT.timeMs > FLOOR && POINT.timeMs < HEAD.timeMs) {
        WRITE(POINT);
      }
    }
    if (HEAD.timeMs > FLOOR) {
      WRITE(HEAD);
    }
    out.length = count;
    return out;
  }
};
var PATH_PLAN = Path.pathPlan;
var CAPTURE_PATH = Path.capturePath;
var POINT_AT = Path.pointAt;
var SAMPLE_PATH = Path.samplePath;

// modules/interpolation/render-policies.js
var RenderPolicies = class _RenderPolicies {
  static fieldKind(code) {
    return KINDS[code];
  }
  static isLinearField(code) {
    return code === RenderObject.LINEAR || code >= RenderObject.POSITION_X && code <= RenderObject.SPAWN_LINEAR;
  }
  /** 필드 이름을 검사하지 않습니다. 선언된 코드와 부모 경로만 컴파일합니다. */
  static compileFieldPolicies(root, fields) {
    function descendants(node) {
      node.fields = node.field === void 0 ? [] : [node.field];
      for (const CHILD of node.children.values()) {
        node.fields.push(...descendants(CHILD));
      }
      return node.fields;
    }
    descendants(root);
    const KEYS = [], CLOCKS = [], POSITIONS = new Array(3), ORIGINS = new Array(3), BIRTHS = [], DECAYS = [];
    for (let index = 0; index < fields.length; index++) {
      const FIELD = fields[index];
      if (FIELD.code === RenderObject.DECAY) {
        DECAYS.push(index);
      }
      if (FIELD.code === RenderObject.STATE_KEY) {
        KEYS.push({
          index,
          scope: FIELD.owner.fields
        });
      }
      if (FIELD.code === RenderObject.COUNTDOWN_MS || FIELD.code === RenderObject.COUNTDOWN_SECONDS) {
        CLOCKS.push({
          index,
          scope: FIELD.owner.fields,
          unitsPerMs: FIELD.code === RenderObject.COUNTDOWN_MS ? 1 : 1e-3
        });
      }
      if (FIELD.code >= RenderObject.POSITION_X && FIELD.code <= RenderObject.POSITION_Z) {
        const AXIS = FIELD.code - RenderObject.POSITION_X;
        if (POSITIONS[AXIS] !== void 0) {
          throw new TypeError("Duplicate render position axis");
        }
        POSITIONS[AXIS] = index;
      }
      if (FIELD.code >= RenderObject.ORIGIN_X && FIELD.code <= RenderObject.ORIGIN_Z) {
        const AXIS = FIELD.code - RenderObject.ORIGIN_X;
        if (ORIGINS[AXIS] !== void 0) {
          throw new TypeError("Duplicate render origin axis");
        }
        ORIGINS[AXIS] = index;
      }
      if (FIELD.code === RenderObject.SPAWN_LINEAR) {
        BIRTHS.push(index);
      }
    }
    return {
      keys: KEYS,
      clocks: CLOCKS,
      positions: POSITIONS,
      origins: ORIGINS,
      births: BIRTHS,
      decays: DECAYS
    };
  }
  /** Receipt-time preview에도 적용 가능한 상태 구간 경계. */
  static inferStateResets(policies, previous, target, reset) {
    for (const KEY of policies.keys) {
      if (!Object.is(previous.values[KEY.index], target.values[KEY.index])) {
        for (const INDEX of KEY.scope) {
          reset.add(INDEX);
        }
      }
    }
  }
  /** STATE_KEY 전환과 countdown 재시작은 부모 범위만 새 표본으로 연결합니다. */
  static inferFieldResets(policies, previous, target, timeMs, reset) {
    _RenderPolicies.inferStateResets(policies, previous.target, target, reset);
    const ELAPSED = timeMs - previous.timeMs;
    for (const CLOCK of policies.clocks) {
      const FROM = previous.target.values[CLOCK.index], TO = target.values[CLOCK.index];
      if (typeof FROM !== "number" || typeof TO !== "number") {
        continue;
      }
      const PASSED = Number.isFinite(ELAPSED) ? ELAPSED * CLOCK.unitsPerMs : timeMs * CLOCK.unitsPerMs - previous.timeMs * CLOCK.unitsPerMs;
      const EXPECTED = Math.max(0, FROM - PASSED);
      const TOLERANCE = 1e-6 * CLOCK.unitsPerMs + Number.EPSILON * 16 * Math.max(1, FROM, TO) + Number.EPSILON * 16 * Math.max(Math.abs(timeMs), Math.abs(previous.timeMs)) * CLOCK.unitsPerMs;
      if (Math.abs(TO - EXPECTED) > TOLERANCE) {
        for (const INDEX of CLOCK.scope) {
          reset.add(INDEX);
        }
      }
    }
  }
  /** 설정한 위치 축만 사용합니다. x/y/z 같은 소스 필드명을 추측하지 않습니다. */
  static positionDiscontinuity(policies, previous, target, distance) {
    if (distance === void 0) {
      return false;
    }
    let count = 0;
    let a = 0;
    let b = 0;
    let c = 0;
    for (let axis = 0; axis < 3; axis++) {
      const INDEX = policies.positions[axis];
      if (INDEX === void 0) {
        continue;
      }
      const FROM = previous.target.values[INDEX], TO = target.values[INDEX];
      if (typeof FROM !== "number" || typeof TO !== "number") {
        continue;
      }
      const DELTA = TO - FROM;
      if (axis === 0) {
        a = DELTA;
      } else if (axis === 1) {
        b = DELTA;
      } else {
        c = DELTA;
      }
      count++;
    }
    return count > 0 && Math.hypot(a, b, c) > distance;
  }
  /** 새 identity의 시작점/0 seed도 필드 역할로만 결정합니다. */
  static seedFieldValues(policies, values) {
    const FROM = values.slice();
    for (let axis = 0; axis < 3; axis++) {
      const POSITION2 = policies.positions[axis], ORIGIN = policies.origins[axis];
      if (POSITION2 !== void 0 && ORIGIN !== void 0 && typeof values[POSITION2] === "number" && typeof values[ORIGIN] === "number") {
        FROM[POSITION2] = values[ORIGIN];
      }
    }
    for (const INDEX of policies.births) {
      if (typeof values[INDEX] === "number") {
        FROM[INDEX] = 0;
      }
    }
    return FROM;
  }
};
var FIELD_KIND = RenderPolicies.fieldKind;
var IS_LINEAR_FIELD = RenderPolicies.isLinearField;
var COMPILE_FIELD_POLICIES = RenderPolicies.compileFieldPolicies;
var INFER_STATE_RESETS = RenderPolicies.inferStateResets;
var INFER_FIELD_RESETS = RenderPolicies.inferFieldResets;
var POSITION_DISCONTINUITY = RenderPolicies.positionDiscontinuity;
var SEED_FIELD_VALUES = RenderPolicies.seedFieldValues;
var KINDS = [
  "number",
  "angle",
  "discrete",
  "number",
  "cycle",
  "number",
  "number",
  "discrete",
  "number",
  "number",
  "number",
  "number",
  "number",
  "number",
  "number"
];

// modules/interpolation/render-schema.js
var RenderSchema = class _RenderSchema {
  /** STEP는 원본 참조가 아닌 분리된 plain-data 표본입니다. getter와 순환 그래프는 거부합니다. */
  static copyRenderData(value, seen) {
    if (value === null || value === void 0 || typeof value === "string" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return value;
    }
    if (typeof value !== "object" || !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError("Render STEP requires finite scalar or plain data");
    }
    if (seen === void 0) {
      seen = /* @__PURE__ */ new Set();
    }
    if (seen.has(value)) {
      throw new TypeError("Render STEP cannot contain cycles; use an entity ID");
    }
    seen.add(value);
    const RESULT = Array.isArray(value) ? new Array(value.length) : {};
    for (const KEY of Object.keys(value)) {
      if (UNSAFE.has(KEY)) {
        throw new TypeError("Unsafe render data key: " + KEY);
      }
      const DESCRIPTOR = Object.getOwnPropertyDescriptor(value, KEY);
      if (!Object.hasOwn(DESCRIPTOR, "value")) {
        throw new TypeError("Render data accessors are not supported");
      }
      RESULT[KEY] = _RenderSchema.copyRenderData(DESCRIPTOR.value, seen);
    }
    seen.delete(value);
    return RESULT;
  }
  static checkedFields(object, node) {
    let entry = CHECKED.get(object);
    if (entry?.node !== node) {
      entry = { node, checked: new Uint8Array(node.list.length) };
      CHECKED.set(object, entry);
    }
    return entry.checked;
  }
  // Same result as dataAt: undefined when not an own property, an accessor rejected the first time the field exists.
  static fieldAt(object, key, checked, index) {
    if (!Object.hasOwn(object, key)) {
      return void 0;
    }
    if (!checked[index]) {
      _RenderSchema.dataAt(object, key);
      checked[index] = 1;
    }
    return object[key];
  }
  static dataAt(source, key) {
    const DESCRIPTOR = Object.getOwnPropertyDescriptor(source, key);
    if (!DESCRIPTOR) {
      return void 0;
    }
    if (!Object.hasOwn(DESCRIPTOR, "value")) {
      throw new TypeError("Render fields must be data properties: " + key);
    }
    return DESCRIPTOR.value;
  }
  /** 타입당 한 번 점 경로를 트리로 해석합니다. 상속 스키마는 같은 경로에서 하위 타입이 우선합니다. */
  static compileRenderSchema(type) {
    if (typeof type !== "function" || type !== RenderObject && !(type.prototype instanceof RenderObject)) {
      throw new TypeError("Render type must extend RenderObject");
    }
    if (CACHE.has(type)) {
      return CACHE.get(type);
    }
    const MERGED = {};
    const CHAIN = [];
    for (let current = type; current && current !== Function.prototype; current = Object.getPrototypeOf(current)) {
      CHAIN.unshift(current);
    }
    for (const CURRENT of CHAIN) {
      if (!Object.hasOwn(CURRENT, "renderSchema")) {
        continue;
      }
      const DECLARATION = Object.getOwnPropertyDescriptor(CURRENT, "renderSchema");
      if (!Object.hasOwn(DECLARATION, "value")) {
        throw new TypeError("renderSchema cannot be an accessor");
      }
      const SCHEMA = DECLARATION.value;
      if (!SCHEMA || typeof SCHEMA !== "object" || Array.isArray(SCHEMA)) {
        throw new TypeError("renderSchema must be a field-path map");
      }
      for (const NAME of Object.keys(SCHEMA)) {
        const DESCRIPTOR = Object.getOwnPropertyDescriptor(SCHEMA, NAME);
        if (!Object.hasOwn(DESCRIPTOR, "value")) {
          throw new TypeError("renderSchema cannot contain accessors");
        }
        Object.defineProperty(MERGED, NAME, {
          value: DESCRIPTOR.value,
          enumerable: true,
          configurable: true
        });
      }
    }
    const FIELDS = [], NODES = [], INDICES = /* @__PURE__ */ new Map(), ROOT = {
      children: /* @__PURE__ */ new Map()
    };
    for (const [NAME, CODE] of Object.entries(MERGED)) {
      const PATH2 = NAME.split(".");
      if (PATH2.some((key) => !key || UNSAFE.has(key))) {
        throw new TypeError("Unsafe or empty render path: " + NAME);
      }
      if (!Number.isInteger(CODE) || !FIELD_KIND(CODE)) {
        throw new TypeError("Unknown render interpolation: " + NAME);
      }
      let node = ROOT;
      for (const KEY of PATH2) {
        if (node.field !== void 0) {
          throw new TypeError("Overlapping render paths: " + NAME);
        }
        if (!node.children.has(KEY)) {
          const CHILD = {
            key: KEY,
            children: /* @__PURE__ */ new Map(),
            index: NODES.length,
            parent: node
          };
          node.children.set(KEY, CHILD);
          NODES.push(CHILD);
        }
        node = node.children.get(KEY);
      }
      if (node.children.size) {
        throw new TypeError("Overlapping render paths: " + NAME);
      }
      node.field = FIELDS.length;
      INDICES.set(NAME, FIELDS.length);
      FIELDS.push(
        Object.freeze({
          name: NAME,
          code: CODE,
          kind: FIELD_KIND(CODE),
          path: Object.freeze(PATH2),
          owner: node.parent
        })
      );
    }
    if (!FIELDS.length) {
      throw new TypeError("renderSchema must declare at least one field");
    }
    for (const NODE of [ROOT, ...NODES]) {
      NODE.list = [...NODE.children.values()];
      NODE.arrayIndex = ARRAY_KEY.test(NODE.key ?? "") ? Number(NODE.key) : -1;
      NODE.discrete = NODE.field !== void 0 && FIELDS[NODE.field].kind === "discrete";
      if (NODE !== ROOT && NODE.children.size && NODE.list.every((child) => child.field !== void 0)) {
        NODE.scalarCache = /* @__PURE__ */ new WeakMap();
      }
    }
    const POLICIES = COMPILE_FIELD_POLICIES(ROOT, FIELDS);
    const PATH = PATH_PLAN(type.renderPath, INDICES);
    const PLAN = {
      path: PATH,
      fields: Object.freeze(FIELDS),
      indices: INDICES,
      root: ROOT,
      nodes: NODES,
      policies: POLICIES,
      flatNumeric: ROOT.list.every((node) => node.field !== void 0 && !node.discrete)
    };
    CACHE.set(type, PLAN);
    return PLAN;
  }
  /** 누락·null 부모와 배열 구조를 기록합니다. into는 같은 schema의 비활성 구간이 비워 둔 배열입니다. */
  static captureRenderData(plan, source, into) {
    if (!source || typeof source !== "object") {
      throw new TypeError("Render source must be an object");
    }
    if (plan.flatNumeric) {
      const DATA = into ?? { values: new Array(plan.fields.length), shapes: FLAT_SHAPES }, LIST = plan.root.list, CHECKED_FIELDS = _RenderSchema.checkedFields(source, plan.root);
      for (let i = 0; i < LIST.length; i++) {
        const NODE = LIST[i], VALUE = _RenderSchema.fieldAt(source, NODE.key, CHECKED_FIELDS, i);
        DATA.values[NODE.field] = VALUE == null ? VALUE : _RenderSchema.finiteRenderValue(plan.fields[NODE.field], VALUE);
      }
      return DATA;
    }
    return _RenderSchema.captureStructuredRenderData(plan, source, into);
  }
  static finiteRenderValue(field, value) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError("Render field must be finite: " + field.name);
    }
    if (field.code === RenderObject.CYCLE && (value < 0 || value > 1)) {
      throw new RangeError("Render CYCLE requires 0..1: " + field.name);
    }
    if ((field.code === RenderObject.COUNTDOWN_MS || field.code === RenderObject.COUNTDOWN_SECONDS) && value < 0) {
      throw new RangeError("Render countdown must be nonnegative: " + field.name);
    }
    return value;
  }
  static captureStructuredRenderData(plan, source, into) {
    const VALUES = into?.values ?? new Array(plan.fields.length), SHAPES = into?.shapes ?? new Array(plan.nodes.length);
    function visit(node, value) {
      if (node.field !== void 0) {
        const FIELD = plan.fields[node.field];
        if (value == null) {
          VALUES[node.field] = value;
        } else if (node.discrete) {
          if (FIELD.code === RenderObject.STATE_KEY && typeof value !== "number" && typeof value !== "boolean" && typeof value !== "string") {
            throw new TypeError("STATE_KEY requires a scalar: " + FIELD.name);
          }
          VALUES[node.field] = _RenderSchema.copyRenderData(value);
        } else {
          VALUES[node.field] = _RenderSchema.finiteRenderValue(FIELD, value);
        }
        return;
      }
      if (value == null) {
        SHAPES[node.index] = value;
        return;
      }
      if (typeof value !== "object") {
        throw new TypeError("Render parent must be an object: " + node.key);
      }
      const ARRAY = Array.isArray(value), SCALAR_CACHE = node.scalarCache && !ARRAY && Object.isFrozen(value) ? node.scalarCache : null, CACHED = SCALAR_CACHE?.get(value);
      SHAPES[node.index] = ARRAY ? value.length : -1;
      const LIST = node.list;
      if (CACHED) {
        for (let index = 0; index < LIST.length; index++) {
          VALUES[LIST[index].field] = CACHED[index];
        }
        return;
      }
      const CHECKED_FIELDS = _RenderSchema.checkedFields(value, node);
      for (let index = 0; index < LIST.length; index++) {
        const CHILD = LIST[index];
        if (ARRAY && CHILD.key === "length") {
          throw new TypeError("Array length belongs to render structure, not a field");
        }
        visit(CHILD, _RenderSchema.fieldAt(value, CHILD.key, CHECKED_FIELDS, index));
      }
      if (SCALAR_CACHE) {
        const SCALARS = LIST.map((child) => VALUES[child.field]);
        if (SCALARS.every((item) => item === null || typeof item !== "object")) {
          SCALAR_CACHE.set(value, SCALARS);
        }
      }
    }
    const ROOT_LIST = plan.root.list, ROOT_CHECKED = _RenderSchema.checkedFields(source, plan.root);
    for (let index = 0; index < ROOT_LIST.length; index++) {
      visit(ROOT_LIST[index], _RenderSchema.fieldAt(source, ROOT_LIST[index].key, ROOT_CHECKED, index));
    }
    return into ?? {
      values: VALUES,
      shapes: SHAPES
    };
  }
  /** 명시적인 고정 이벤트 anchor용 표본입니다. 생존 객체의 보간 fallback으로 사용하지 않습니다. */
  static snapshotRenderModel(type, source) {
    const PLAN = _RenderSchema.compileRenderSchema(type), DATA = _RenderSchema.captureRenderData(PLAN, source);
    return _RenderSchema.writeRenderModel(PLAN, {}, DATA.values, DATA.shapes);
  }
  /** 모델에만 씁니다. 원본 prototype/메서드/숨은 필드를 렌더에 전달하지 않습니다. */
  static writeRenderModel(plan, model, values, shapes) {
    const LAST = WRITTEN.get(model);
    if (LAST?.plan === plan && _RenderSchema.sameShapes(LAST.shapes, shapes)) {
      const PRIOR = LAST.values;
      for (let index = 0; index < values.length; index++) {
        const VALUE = values[index];
        if (Object.is(VALUE, PRIOR[index])) {
          continue;
        }
        PRIOR[index] = VALUE;
        const FIELD = plan.fields[index], PATH = FIELD.path;
        let parent = model;
        for (let depth = 0; depth < PATH.length - 1; depth++) {
          parent = parent[PATH[depth]];
        }
        const KEY = PATH[PATH.length - 1];
        if (VALUE === void 0) {
          delete parent[KEY];
        } else {
          parent[KEY] = FIELD.kind === "discrete" ? _RenderSchema.reuseData(parent[KEY], VALUE) : VALUE;
        }
      }
      return model;
    }
    _RenderSchema.writeWholeModel(plan, model, values, shapes);
    WRITTEN.set(model, { plan, values: values.slice(), shapes: plan.flatNumeric ? FLAT_SHAPES : shapes.slice() });
    return model;
  }
  /** Rewrites only the listed numeric fields of a model whose last write had the same plan and shapes; false otherwise. */
  static writeRenderFields(plan, model, values, indices) {
    const LAST = WRITTEN.get(model);
    if (LAST?.plan !== plan) {
      return false;
    }
    const PRIOR = LAST.values;
    for (let at = 0; at < indices.length; at++) {
      const INDEX = indices[at], VALUE = values[INDEX];
      if (Object.is(VALUE, PRIOR[INDEX])) {
        continue;
      }
      PRIOR[INDEX] = VALUE;
      const PATH = plan.fields[INDEX].path;
      let parent = model;
      for (let depth = 0; depth < PATH.length - 1; depth++) {
        parent = parent[PATH[depth]];
      }
      parent[PATH[PATH.length - 1]] = VALUE;
    }
    return true;
  }
  static sameShapes(a, b) {
    if (a.length !== b.length) {
      return false;
    }
    for (let index = 0; index < a.length; index++) {
      if (!Object.is(a[index], b[index])) {
        return false;
      }
    }
    return true;
  }
  static writeWholeModel(plan, model, values, shapes) {
    function visit(parent, node) {
      const { key: KEY } = node;
      if (node.field !== void 0) {
        const VALUE = values[node.field];
        if (VALUE === void 0) {
          delete parent[KEY];
        } else {
          parent[KEY] = node.discrete ? _RenderSchema.reuseData(parent[KEY], VALUE) : VALUE;
        }
        return;
      }
      const SHAPE = shapes[node.index];
      if (SHAPE === void 0) {
        delete parent[KEY];
        return;
      }
      if (SHAPE === null) {
        parent[KEY] = null;
        return;
      }
      const ARRAY = SHAPE >= 0;
      let target = parent[KEY];
      if (!target || typeof target !== "object" || Array.isArray(target) !== ARRAY) {
        target = parent[KEY] = ARRAY ? [] : {};
      }
      if (ARRAY) {
        target.length = SHAPE;
      }
      const LIST = node.list;
      for (let index = 0; index < LIST.length; index++) {
        if (!ARRAY || LIST[index].arrayIndex < SHAPE) {
          visit(target, LIST[index]);
        }
      }
    }
    const ROOT_LIST = plan.root.list;
    for (let index = 0; index < ROOT_LIST.length; index++) {
      visit(model, ROOT_LIST[index]);
    }
  }
  static reuseData(out, value) {
    if (value === null || typeof value !== "object") {
      return value;
    }
    const ARRAY = Array.isArray(value);
    if (!out || typeof out !== "object" || Array.isArray(out) !== ARRAY) {
      out = ARRAY ? [] : {};
    }
    for (const KEY of Object.keys(out)) {
      if (!Object.hasOwn(value, KEY)) {
        delete out[KEY];
      }
    }
    if (ARRAY) {
      out.length = value.length;
    }
    for (const KEY of Object.keys(value)) {
      out[KEY] = _RenderSchema.reuseData(out[KEY], value[KEY]);
    }
    return out;
  }
};
var COPY_RENDER_DATA = RenderSchema.copyRenderData;
var COMPILE_RENDER_SCHEMA = RenderSchema.compileRenderSchema;
var CAPTURE_RENDER_DATA = RenderSchema.captureRenderData;
var SNAPSHOT_RENDER_MODEL = RenderSchema.snapshotRenderModel;
var WRITE_RENDER_MODEL = RenderSchema.writeRenderModel;
var WRITE_RENDER_FIELDS = RenderSchema.writeRenderFields;
var UNSAFE = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
var CACHE = /* @__PURE__ */ new WeakMap();
var WRITTEN = /* @__PURE__ */ new WeakMap();
var ARRAY_KEY = /^(0|[1-9][0-9]*)$/;
var FLAT_SHAPES = Object.freeze([]);
var CHECKED = /* @__PURE__ */ new WeakMap();

// modules/interpolation/presentation.js
var Presentation = class {
  static fraction(track, now, stepMs) {
    return stepMs === 0 ? 1 : Math.min(1, Math.max(0, (now - track.at) / stepMs));
  }
  static copyFields(values, out = []) {
    out.length = values.length;
    for (let i = 0; i < values.length; i++) {
      out[i] = values[i];
    }
    return out;
  }
  static matchesLiveTrack(track, generation, plan) {
    return track?.generation === generation && track.plan === plan && !Number.isFinite(track.removedAt);
  }
  // A spare never crosses identity/generation/schema. Keep its identity for an old #models WeakMap owner, but
  // release world/model/path references and invalidate every cache that used the interval or array identity.
  static retireInterval(track) {
    track.source = track.model = track.path = track.pathHead = void 0;
    track.history = track.spare = track.previous = void 0;
    track.sampleValues = track.sampledInterval = track.sampledFrom = track.sampledHold = void 0;
    track.movingFor = track.movingFields = track.movingWrites = void 0;
    if (!track.plan?.flatNumeric) {
      track.target?.values.fill(void 0);
      track.target?.shapes.fill(void 0);
      track.from?.fill(void 0);
      track.initialShapes?.fill(void 0);
    }
    track.heldFields?.clear();
  }
};
var PresentationRuntime = class {
  #stepMs;
  #tracks = /* @__PURE__ */ new Map();
  #trackBuffer = /* @__PURE__ */ new Map();
  #sources = /* @__PURE__ */ new WeakMap();
  #models = /* @__PURE__ */ new WeakMap();
  #preview = /* @__PURE__ */ new Map();
  #previewBuffer = /* @__PURE__ */ new Map();
  #previewSelection = /* @__PURE__ */ new Map();
  #previewSources = /* @__PURE__ */ new WeakMap();
  #now = -Infinity;
  #revision = -1;
  #sequence = -1;
  #timeMs = -Infinity;
  #previewRevision = -1;
  #previewSequence = -1;
  #previewTimeMs = -Infinity;
  #previewMetrics = {
    captureMs: 0,
    captureBytes: 0,
    captures: 0
  };
  #extrapolation;
  #snapDistance;
  #delayMs;
  #origin = 0;
  #frameSerial = 0;
  #playhead;
  #playheadRevision = 0;
  #pausedView = null;
  #pausedAuthorityView = null;
  #pausedAt = null;
  /** @param {{stepMs:number, delayMs?:number, adaptiveMaxDelayMs?:number, clock?:'fixed'|'bounded', snapDistance?:number, extrapolation?:{fields:string[],maxMs:number}}} options */
  constructor({ stepMs, snapDistance, extrapolation, delayMs = 0, adaptiveMaxDelayMs, clock = "fixed" } = {}) {
    this.#stepMs = FINITE(stepMs, "stepMs");
    this.#delayMs = FINITE(delayMs, "delayMs");
    if (!["fixed", "bounded"].includes(clock)) {
      throw new TypeError("unknown presentation clock policy");
    }
    if (clock === "bounded" && !delayMs) {
      throw new TypeError("bounded clock requires a positive delayMs");
    }
    if (adaptiveMaxDelayMs !== void 0 && (clock !== "bounded" || FINITE(adaptiveMaxDelayMs, "adaptiveMaxDelayMs") < delayMs || adaptiveMaxDelayMs > stepMs * 16)) {
      throw new RangeError("adaptiveMaxDelayMs requires bounded clock and must be between delayMs and 16 steps");
    }
    this.#playhead = clock === "bounded" ? new BoundedPlayhead(stepMs, delayMs, adaptiveMaxDelayMs) : null;
    if (delayMs < 0 || delayMs > stepMs * 16) {
      throw new RangeError("delayMs must be between 0 and 16 steps");
    }
    if (delayMs && extrapolation) {
      throw new TypeError("delayed authority cannot also extrapolate");
    }
    if (stepMs <= 0) {
      throw new RangeError("stepMs must be positive");
    }
    if (snapDistance !== void 0 && FINITE(snapDistance, "snapDistance") <= 0) {
      throw new RangeError("snapDistance must be positive");
    }
    this.#snapDistance = snapDistance;
    if (extrapolation) {
      if (!Array.isArray(extrapolation.fields) || new Set(extrapolation.fields).size !== extrapolation.fields.length || Array.from(extrapolation.fields).some((x) => typeof x !== "string")) {
        throw new TypeError("extrapolation.fields must be unique paths");
      }
      if (FINITE(extrapolation.maxMs, "maxMs") <= 0) {
        throw new RangeError("maxMs must be positive");
      }
      if (extrapolation.maxMs < stepMs) {
        throw new RangeError("maxMs must cover the correction stepMs");
      }
      this.#extrapolation = {
        fields: new Set(extrapolation.fields),
        maxMs: extrapolation.maxMs
      };
    }
  }
  get pacing() {
    const PACING = this.#playhead?.pacing;
    return PACING ? { targetMs: PACING.targetMs, rate: this.#playhead.effectiveRate } : null;
  }
  get size() {
    return this.#tracks.size;
  }
  get headroomFeedback() {
    const FEEDBACK = this.#playhead?.pacing?.feedback;
    return FEEDBACK ? { reserveFloorMs: FEEDBACK.floorMs, starvationEpisodes: FEEDBACK.episodes } : null;
  }
  #displayTime(nowMs) {
    return this.#playhead ? this.#playhead.sample(nowMs) : nowMs - this.#delayMs - this.#origin;
  }
  /** Finish authority and advance the same display clock through a finite effects tail. */
  finish({ tailMs } = {}, nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#playhead) {
      throw new Error("terminal presentation requires a bounded clock");
    }
    if (FINITE(tailMs, "tailMs") < 0) {
      throw new RangeError("tailMs must be nonnegative");
    }
    const FINISHED = this.#playhead.finish(tailMs, nowMs);
    if (FINISHED) {
      this.clearPreview();
      if (this.#pausedAuthorityView) {
        this.#pausedView = this.#pausedAuthorityView;
      }
      this.#pausedAuthorityView = null;
      this.#playheadRevision++;
      this.#frameSerial++;
      this.#now = nowMs;
    }
    return FINISHED;
  }
  /** Change the bounded display rate after accounting for the previous rate through nowMs. */
  setRate(rate, nowMs) {
    nowMs = this.#clock(nowMs);
    if (!this.#playhead || FINITE(rate, "rate") < 0) {
      throw new RangeError("setRate requires a bounded clock and nonnegative rate");
    }
    if (rate === 0 && this.#playhead.rate !== 0) {
      const AUTHORITY_VIEW = this.#freezeAuthorityView(nowMs), DISPLAY_VIEW = this.#freezeView(nowMs);
      this.#pausedAuthorityView = AUTHORITY_VIEW;
      this.#pausedView = DISPLAY_VIEW;
      this.#pausedAt = nowMs;
    } else if (rate > 0) {
      if (this.#pausedView && this.#pausedAt !== null) {
        for (const PREVIEW of this.#preview.values()) {
          if (PREVIEW.releaseTimeMs === void 0) {
            PREVIEW.at += Math.max(0, nowMs - Math.max(this.#pausedAt, PREVIEW.at));
            PREVIEW.sampledAt = -Infinity;
          }
        }
      }
      this.#pausedView = null;
      this.#pausedAuthorityView = null;
      this.#pausedAt = null;
    }
    this.#playhead.setRate(rate, nowMs);
    this.#playheadRevision++;
    this.#frameSerial++;
    this.#now = nowMs;
  }
  #freezeAuthorityView(nowMs) {
    if (!this.#preview.size || !this.#previewSelection.size) {
      return null;
    }
    const PREVIEW = this.#preview, SELECTION = this.#previewSelection, SOURCES = this.#previewSources;
    this.#preview = /* @__PURE__ */ new Map();
    this.#previewSelection = /* @__PURE__ */ new Map();
    this.#previewSources = /* @__PURE__ */ new WeakMap();
    try {
      return this.#freezeView(nowMs);
    } finally {
      this.#preview = PREVIEW;
      this.#previewSelection = SELECTION;
      this.#previewSources = SOURCES;
    }
  }
  #freezeView(nowMs) {
    const FRAME = this.frame(nowMs), ITEMS = /* @__PURE__ */ new Map(), MODELS = /* @__PURE__ */ new WeakMap();
    FRAME.forEach((model, id, generation) => {
      const TRACK = this.#tracks.get(id), PREVIEW = this.#preview.get(id), SELECTED = PREVIEW && PREVIEW.generation === generation && this.#previewSelection.get(id) === generation, MODEL = structuredClone(model), PATH = [];
      if (TRACK.plan.path && !SELECTED) {
        FRAME.pathInto(id, generation, PATH);
      }
      const ITEM = { generation, model: MODEL, path: PATH, hasPath: !!TRACK.plan.path, selected: !!SELECTED };
      ITEMS.set(id, ITEM);
      MODELS.set(MODEL, ITEM);
    });
    return { items: ITEMS, models: MODELS };
  }
  get previewMetrics() {
    return {
      ...this.#previewMetrics
    };
  }
  /** Select game-owned local identities only; remote authoritative tracks remain unchanged. */
  selectPreview(identities) {
    if (this.#playhead && this.#playhead.terminalEnd !== null) {
      throw new Error("terminal presentation cannot start a local preview");
    }
    if (!Array.isArray(identities)) {
      throw new TypeError("preview identities must be an array");
    }
    const NEXT = /* @__PURE__ */ new Map();
    for (const IDENTITY of identities) {
      if (!IDENTITY || typeof IDENTITY.id !== "string" || !IDENTITY.id || !Number.isSafeInteger(IDENTITY.generation) || IDENTITY.generation < 0 || NEXT.has(IDENTITY.id)) {
        throw new TypeError("invalid preview identity");
      }
      NEXT.set(IDENTITY.id, IDENTITY.generation);
    }
    this.#frameSerial++;
    this.#previewSelection = NEXT;
    for (const ID of this.#preview.keys()) {
      if (!NEXT.has(ID) || NEXT.get(ID) !== this.#preview.get(ID).generation) {
        this.#preview.delete(ID);
      }
    }
  }
  clearPreview() {
    this.#frameSerial++;
    this.#preview.clear();
    this.#previewSelection.clear();
    this.#previewSources = /* @__PURE__ */ new WeakMap();
  }
  releasePreview(nowMs) {
    nowMs = this.#clock(nowMs);
    if (this.#delayMs) {
      for (const [ID, PREVIEW] of this.#preview) {
        if (PREVIEW.releaseAt !== void 0) {
          continue;
        }
        const TRACK = this.#tracks.get(ID);
        if (!TRACK || TRACK.generation !== PREVIEW.generation) {
          continue;
        }
        const PAUSED = this.#pausedView?.items.get(ID), FROZEN = PAUSED?.generation === PREVIEW.generation ? CAPTURE_RENDER_DATA(PREVIEW.plan, PAUSED.model) : null, FROM = FROZEN ? FROZEN.values.slice() : PREVIEW.plan.fields.map((_, i) => this.#value(PREVIEW, i, nowMs)), RESET = /* @__PURE__ */ new Set();
        INFER_STATE_RESETS(PREVIEW.plan.policies, FROZEN ?? PREVIEW.target, TRACK.target, RESET);
        for (const I of RESET) {
          FROM[I] = TRACK.target.values[I];
        }
        const DISPLAY_TIME = this.#playhead ? this.#displayTime(nowMs) : null, RELEASE_AT = this.#playhead ? Infinity : Math.max(nowMs, this.#origin + TRACK.timeMs + this.#delayMs), START = this.#playhead ? DISPLAY_TIME : nowMs, END = this.#playhead ? Math.max(DISPLAY_TIME, TRACK.timeMs) : RELEASE_AT;
        this.#preview.set(ID, {
          ...PREVIEW,
          from: FROM,
          target: TRACK.target,
          at: START,
          durationMs: END - START,
          releaseAt: RELEASE_AT,
          releaseTimeMs: this.#playhead ? TRACK.timeMs : void 0,
          sampledAt: -Infinity
        });
      }
      this.#frameSerial++;
      this.#now = nowMs;
      return;
    }
    for (const [ID, PREVIEW] of this.#preview) {
      const TRACK = this.#tracks.get(ID);
      if (!TRACK || TRACK.generation !== PREVIEW.generation) {
        continue;
      }
      TRACK.from = TRACK.plan.fields.map((_, i) => this.#value(PREVIEW, i, nowMs));
      TRACK.at = nowMs;
      TRACK.sampledAt = -Infinity;
    }
    this.clearPreview();
    this.#now = nowMs;
  }
  /** Detached declared-field baselines for the next fork step; no source references retained. */
  snapshotPreview(entities) {
    return entities.map((entity) => {
      const TYPE = entity.type ?? entity.source.constructor, PLAN = COMPILE_RENDER_SCHEMA(TYPE), DATA = CAPTURE_RENDER_DATA(PLAN, entity.source);
      return {
        id: entity.id,
        generation: entity.generation,
        type: TYPE,
        source: WRITE_RENDER_MODEL(PLAN, {}, DATA.values, DATA.shapes)
      };
    });
  }
  /** Publish immediate schema-only local fork models. This never replaces authoritative tracks. */
  capturePreview(packet, nowMs) {
    const STARTED = performance.now();
    let bytes = 0;
    nowMs = this.#clock(nowMs);
    if (this.#playhead && this.#playhead.terminalEnd !== null) {
      throw new Error("terminal presentation cannot capture a local preview");
    }
    if (!packet || !Array.isArray(packet.entities)) {
      throw new TypeError("preview packet entities");
    }
    const REVISION = ORDINAL(packet.revision, "preview revision"), SEQUENCE = ORDINAL(packet.sequence, "preview sequence"), TIME_MS = FINITE(packet.timeMs, "preview timeMs");
    if (REVISION !== this.#revision || REVISION < this.#previewRevision || REVISION === this.#previewRevision && SEQUENCE <= this.#previewSequence || TIME_MS < this.#previewTimeMs) {
      return false;
    }
    if (TIME_MS < this.#now) {
      return false;
    }
    const NEXT = /* @__PURE__ */ new Map(), SOURCES = /* @__PURE__ */ new WeakMap();
    for (const ENTITY of packet.entities) {
      if (!ENTITY || typeof ENTITY.id !== "string" || !ENTITY.id || !Number.isSafeInteger(ENTITY.generation) || ENTITY.generation < 0 || NEXT.has(ENTITY.id)) {
        throw new TypeError("invalid preview entity");
      }
      if (this.#previewSelection.get(ENTITY.id) !== ENTITY.generation) {
        continue;
      }
      if (!ENTITY.source || typeof ENTITY.source !== "object") {
        throw new TypeError("preview source required");
      }
      const PLAN = COMPILE_RENDER_SCHEMA(ENTITY.type ?? ENTITY.source.constructor), AUTHORITY = this.#tracks.get(ENTITY.id);
      if (!AUTHORITY || Number.isFinite(AUTHORITY.removedAt) || AUTHORITY.generation !== ENTITY.generation || AUTHORITY.plan !== PLAN) {
        throw new TypeError("preview must match a live authoritative render identity and schema");
      }
      const DATA = CAPTURE_RENDER_DATA(PLAN, ENTITY.source), OLD = this.#preview.get(ENTITY.id);
      const INITIAL = ENTITY.initialSource ? CAPTURE_RENDER_DATA(PLAN, ENTITY.initialSource) : AUTHORITY.target;
      const SAME = OLD && OLD.generation === ENTITY.generation && OLD.plan === PLAN;
      const PAUSED = this.#pausedView?.items.get(ENTITY.id), FROZEN = PAUSED?.generation === ENTITY.generation ? CAPTURE_RENDER_DATA(PLAN, PAUSED.model) : null, FROM = FROZEN ? FROZEN.values.slice() : SAME ? PLAN.fields.map(
        (_, i) => this.#value(OLD, i, OLD.releaseTimeMs === void 0 ? nowMs : this.#displayTime(nowMs))
      ) : PLAN.fields.map((_, i) => this.#value(AUTHORITY, i, nowMs));
      const RESET = /* @__PURE__ */ new Set();
      INFER_STATE_RESETS(PLAN.policies, FROZEN ?? (SAME ? OLD.target : INITIAL), DATA, RESET);
      for (const INDEX of RESET) {
        FROM[INDEX] = DATA.values[INDEX];
      }
      const PHASE_START = FINITE(packet.phaseStartMs ?? nowMs, "phaseStartMs"), AT = this.#pausedView ? nowMs : SAME ? nowMs : Math.min(nowMs, PHASE_START), END = this.#pausedView ? nowMs + Math.max(1, packet.stepMs ?? this.#stepMs) : Math.max(nowMs + 1, PHASE_START + (packet.stepMs ?? this.#stepMs));
      const MODEL = SAME ? OLD.model : {};
      bytes += DATA.values.length * 8 + DATA.shapes.length * 4;
      WRITE_RENDER_MODEL(PLAN, MODEL, DATA.values, DATA.shapes);
      const ENTRY = {
        id: ENTITY.id,
        generation: ENTITY.generation,
        plan: PLAN,
        data: DATA,
        target: DATA,
        from: FROM,
        at: AT,
        durationMs: END - AT,
        preview: true,
        model: MODEL,
        source: ENTITY.source,
        sequence: SEQUENCE,
        sampledAt: -Infinity,
        sampleValues: SAME ? OLD.sampleValues : void 0
      };
      NEXT.set(ENTITY.id, ENTRY);
      SOURCES.set(ENTITY.source, ENTRY);
    }
    this.#frameSerial++;
    this.#preview = NEXT;
    this.#previewSources = SOURCES;
    this.#previewRevision = REVISION;
    this.#previewSequence = SEQUENCE;
    this.#previewTimeMs = TIME_MS;
    this.#now = nowMs;
    this.#previewMetrics.captureMs += performance.now() - STARTED;
    this.#previewMetrics.captureBytes += bytes;
    this.#previewMetrics.captures++;
    return true;
  }
  isModel(value) {
    if (this.#pausedView) {
      const ITEM = value && typeof value === "object" ? this.#pausedView.models.get(value) : null;
      return !!ITEM && ITEM.model === value;
    }
    const OWNER = value && this.#models.get(value);
    const PREVIEW = OWNER && this.#preview.get(OWNER.id);
    if (PREVIEW?.model === value && this.#previewSelection.get(OWNER.id) === OWNER.generation) {
      return true;
    }
    const CURRENT = OWNER && this.#tracks.get(OWNER.id);
    return !!CURRENT && CURRENT.generation === OWNER.generation && CURRENT.model === value;
  }
  // 표시 시계는 이 객체가 소유하고 되돌아가지 않습니다. 과거 시각(직전 호출보다 오래된 RAF timestamp 등)은
  // 지금 표시 시계로 읽습니다.
  #clock(nowMs) {
    return DISPLAY_CLOCK(this.#now, nowMs);
  }
  /**
   * Full authoritative snapshot. timeMs/initialTimeMs/pathPoints use simulation milliseconds.
   * delayMs buffers intervals and removal; a continuous new identity may seed its first interval
   * with initialSource at initialTimeMs (default timeMs-stepMs). Reset/rollback/teleport discard history.
   * renderPath captures endpoints automatically. Supply within-tick bends as ordered pathPoints;
   * the module cannot infer a collision/orbit curve between simulation endpoints.
   * With positive delayMs, endTimeMs declares a final source at that simulation time.
   * A short-lived identity uses initialSource/initialTimeMs and endTimeMs in one capture.
   * The game supplies the actual birth/end anchors; no collision or event inference occurs.
   * @param {{revision:number,sequence:number,timeMs:number,mode?:string,entities:Array<{id:string,generation:number,source:object,type?:typeof RenderObject,teleport?:boolean,resetFields?:string[],initialSource?:object,initialTimeMs?:number,endTimeMs?:number,pathPoints?:Array<{timeMs:number,x:number,y:number}>}>}} packet
   * @param {number} nowMs
   */
  /** Pass receivedAtMs for an independent receipt clock sample, or null for replayed ticks. */
  capture(packet, nowMs, receivedAtMs = nowMs) {
    const OBSERVED_AT = this.#clock(nowMs);
    const RECEIVED_AT = this.#playhead?.pacing && receivedAtMs !== null ? FINITE(receivedAtMs, "receivedAtMs") : null;
    nowMs = this.#playhead ? this.#playhead.captureAt(this.#now, OBSERVED_AT) : OBSERVED_AT;
    if (!packet || typeof packet !== "object") {
      throw new TypeError("packet must be an object");
    }
    const REVISION = ORDINAL(packet.revision, "revision"), SEQUENCE = ORDINAL(packet.sequence, "sequence"), TIME_MS = FINITE(packet.timeMs, "timeMs");
    const MODE = packet.mode ?? "continuous";
    if (!["continuous", "reset", "load", "rollback"].includes(MODE)) {
      throw new TypeError("unknown capture mode");
    }
    if (REVISION < this.#revision || REVISION === this.#revision && SEQUENCE <= this.#sequence) {
      return false;
    }
    const CHANGED = REVISION !== this.#revision;
    if (this.#revision >= 0 && CHANGED && MODE === "continuous") {
      throw new RangeError("new revision requires reset, load or rollback");
    }
    if (!CHANGED && MODE !== "continuous") {
      throw new RangeError("reset, load and rollback require a newer revision");
    }
    if (!CHANGED && TIME_MS < this.#timeMs) {
      return false;
    }
    if (!Array.isArray(packet.entities)) {
      throw new TypeError("entities must be an array");
    }
    const ORIGIN = CHANGED ? nowMs - TIME_MS : this.#origin;
    const PLAYHEAD_PLAN = this.#playhead?.prepare(TIME_MS, nowMs, CHANGED, MODE !== "continuous");
    if (PLAYHEAD_PLAN && (!Number.isFinite(ORIGIN) || !Number.isFinite(PLAYHEAD_PLAN.time))) {
      throw new RangeError("bounded presentation clock overflow");
    }
    const NEXT = this.#trackBuffer, SOURCES = /* @__PURE__ */ new WeakMap(), PREVIEWS = this.#previewBuffer, PREVIEW_SOURCES = /* @__PURE__ */ new WeakMap(), RESET_FIELDS = /* @__PURE__ */ new Set();
    NEXT.clear();
    PREVIEWS.clear();
    let preparing;
    try {
      for (const ENTITY of packet.entities) {
        if (!ENTITY || typeof ENTITY.id !== "string" || !ENTITY.id || NEXT.has(ENTITY.id)) {
          throw new TypeError("entity IDs must be nonempty and unique");
        }
        const GENERATION = ORDINAL(ENTITY.generation, "generation"), SOURCE = ENTITY.source;
        if (!SOURCE || typeof SOURCE !== "object" || SOURCES.has(SOURCE)) {
          throw new TypeError("entity sources must be unique objects");
        }
        if (ENTITY.teleport !== void 0 && typeof ENTITY.teleport !== "boolean") {
          throw new TypeError("teleport must be boolean");
        }
        const PLAN = COMPILE_RENDER_SCHEMA(ENTITY.type ?? SOURCE.constructor);
        const OLD = this.#tracks.get(ENTITY.id), PREVIEW = this.#preview.get(ENTITY.id), MATCHES = Presentation.matchesLiveTrack(OLD, GENERATION, PLAN), SAME = MODE === "continuous" && MATCHES, REUSABLE = this.#delayMs && MATCHES ? OLD.spare : void 0;
        const TERMINAL = ENTITY.endTimeMs !== void 0, SAMPLE_TIME_MS = TERMINAL ? FINITE(ENTITY.endTimeMs, "endTimeMs") : TIME_MS;
        if (TERMINAL) {
          if (!this.#delayMs || MODE !== "continuous" || ENTITY.teleport) {
            throw new TypeError("terminal samples require continuous delayed presentation");
          }
          const FLOOR = CHANGED ? TIME_MS - this.#stepMs : this.#timeMs;
          if (SAMPLE_TIME_MS < FLOOR || SAMPLE_TIME_MS > TIME_MS) {
            throw new RangeError("endTimeMs must be inside the current capture interval");
          }
          if (!SAME) {
            if (!ENTITY.initialSource || ENTITY.initialTimeMs === void 0) {
              throw new TypeError("a new terminal identity requires initialSource and initialTimeMs");
            }
            const START = FINITE(ENTITY.initialTimeMs, "initialTimeMs");
            if (START < FLOOR || START >= SAMPLE_TIME_MS) {
              throw new RangeError("terminal birth must precede its end inside the capture interval");
            }
          }
        }
        preparing = REUSABLE;
        if (this.#extrapolation) {
          for (const FIELD of PLAN.fields) {
            if (this.#extrapolation.fields.has(FIELD.name) && !IS_LINEAR_FIELD(FIELD.code)) {
              throw new TypeError("extrapolation requires LINEAR: " + FIELD.name);
            }
          }
        }
        const TARGET = CAPTURE_RENDER_DATA(PLAN, SOURCE, REUSABLE?.target);
        const INITIAL = ENTITY.initialSource === void 0 ? null : CAPTURE_RENDER_DATA(PLAN, ENTITY.initialSource);
        const RESET = this.#delayMs ? REUSABLE?.heldFields ?? /* @__PURE__ */ new Set() : RESET_FIELDS;
        if (!this.#delayMs) {
          RESET.clear();
        }
        if (ENTITY.resetFields !== void 0) {
          if (!Array.isArray(ENTITY.resetFields)) {
            throw new TypeError("resetFields must be an array");
          }
          for (const NAME of ENTITY.resetFields) {
            const INDEX = PLAN.indices.get(NAME);
            if (INDEX === void 0 || RESET.has(INDEX)) {
              throw new TypeError("resetFields must contain unique declared paths");
            }
            RESET.add(INDEX);
          }
        }
        const SNAP = MODE !== "continuous" || ENTITY.teleport === true || !!SAME && !TERMINAL && POSITION_DISCONTINUITY(PLAN.policies, OLD, TARGET, this.#snapDistance);
        if (this.#delayMs && SAME && !SNAP && !TERMINAL && PREVIEW?.generation === GENERATION && PREVIEW.plan === PLAN) {
          PREVIEWS.set(ENTITY.id, PREVIEW);
          PREVIEW_SOURCES.set(PREVIEW.source, PREVIEW);
        }
        if (SAME && !SNAP) {
          INFER_FIELD_RESETS(PLAN.policies, OLD, TARGET, SAMPLE_TIME_MS, RESET);
        }
        const PREVIEW_SELECTED = SAME && !SNAP && !TERMINAL && PREVIEW?.generation === GENERATION && this.#previewSelection.get(ENTITY.id) === GENERATION;
        const REUSE_FROM = SAME && !SNAP && !this.#delayMs && !PREVIEW_SELECTED;
        const FROM = this.#delayMs && SAME && !SNAP ? Presentation.copyFields(OLD.target.values, REUSABLE?.from) : PREVIEW_SELECTED ? this.#previewFrom(PLAN, PREVIEW, nowMs) : REUSE_FROM ? OLD.from : !SAME && !SNAP ? INITIAL ? INITIAL.values.slice() : SEED_FIELD_VALUES(PLAN.policies, TARGET.values) : this.#delayMs ? Presentation.copyFields(TARGET.values, REUSABLE?.from) : TARGET.values.slice();
        const VELOCITY = this.#extrapolation ? new Array(PLAN.fields.length).fill(0) : null;
        if (this.#delayMs) {
          if (SAME && !SNAP) {
            for (const I of PLAN.policies.decays) {
              const VALUE = TARGET.values[I], PRIOR = OLD.target.values[I];
              if (!RESET.has(I) && typeof VALUE === "number" && typeof PRIOR === "number" && VALUE > PRIOR) {
                FROM[I] = VALUE;
              }
            }
          }
        }
        for (let i = 0; !this.#delayMs && i < PLAN.fields.length; i++) {
          const FIELD = PLAN.fields[i], VALUE = TARGET.values[i], USE_PREVIOUS_VALUE = REUSE_FROM && !RESET.has(i) && typeof VALUE === "number" && typeof OLD.target.values[i] === "number" && (!PREVIEW || PREVIEW.generation !== GENERATION), PREVIOUS_VALUE = USE_PREVIOUS_VALUE ? this.#value(OLD, i, nowMs) : void 0;
          if (REUSE_FROM && !USE_PREVIOUS_VALUE) {
            FROM[i] = VALUE;
          }
          if (RESET.has(i) && !this.#delayMs && !REUSE_FROM) {
            FROM[i] = VALUE;
          }
          if (!SAME && !SNAP && INITIAL && this.#extrapolation?.fields.has(FIELD.name) && typeof FROM[i] === "number" && typeof VALUE === "number") {
            if (!Number.isFinite(FROM[i] - VALUE)) {
              throw new RangeError("extrapolation correction overflow: " + FIELD.name);
            }
          }
          if (SAME && !SNAP && !RESET.has(i) && typeof VALUE === "number" && typeof OLD.target.values[i] === "number") {
            if (this.#delayMs) {
              FROM[i] = OLD.target.values[i];
            } else if (!PREVIEW || PREVIEW.generation !== GENERATION) {
              FROM[i] = REUSE_FROM ? PREVIOUS_VALUE : this.#value(OLD, i, nowMs);
            }
            if (FIELD.code === RenderObject.DECAY && VALUE > OLD.target.values[i]) {
              FROM[i] = VALUE;
            }
            if (this.#extrapolation?.fields.has(FIELD.name)) {
              if (!IS_LINEAR_FIELD(FIELD.code)) {
                throw new TypeError("extrapolation requires LINEAR: " + FIELD.name);
              }
              const DELTA = TIME_MS - OLD.timeMs;
              if (DELTA > 0) {
                const DISTANCE = VALUE - OLD.target.values[i];
                VELOCITY[i] = !Number.isFinite(DELTA) ? (VALUE / 2 - OLD.target.values[i] / 2) / (TIME_MS / 2 - OLD.timeMs / 2) : !Number.isFinite(DISTANCE) ? (VALUE / 2 - OLD.target.values[i] / 2) / DELTA * 2 : DISTANCE / DELTA;
              } else {
                VELOCITY[i] = OLD.velocity[i];
              }
              if (!Number.isFinite(VELOCITY[i])) {
                throw new RangeError("extrapolation velocity overflow: " + FIELD.name);
              }
              if (!Number.isFinite(FROM[i] - VALUE)) {
                throw new RangeError("extrapolation correction overflow: " + FIELD.name);
              }
            }
          }
        }
        const TRACK = REUSE_FROM ? OLD : REUSABLE ?? {}, OLD_PATH = OLD?.path, OLD_TIME_MS = OLD?.timeMs, MODEL = SAME ? OLD.model : {}, SAMPLE_VALUES = SAME || MATCHES && PLAN.flatNumeric ? OLD.sampleValues : void 0;
        TRACK.id = ENTITY.id;
        TRACK.generation = GENERATION;
        TRACK.plan = PLAN;
        TRACK.target = TARGET;
        TRACK.from = FROM;
        TRACK.velocity = VELOCITY;
        TRACK.at = nowMs;
        TRACK.timeMs = SAMPLE_TIME_MS;
        TRACK.model = MODEL;
        TRACK.sampleValues = SAMPLE_VALUES;
        TRACK.sampledAt = -Infinity;
        let intervalStart;
        if (this.#delayMs) {
          intervalStart = BUFFER_INTERVAL(TRACK, OLD, {
            origin: ORIGIN,
            timeMs: SAMPLE_TIME_MS,
            previousTimeMs: this.#timeMs,
            stepMs: this.#stepMs,
            delayMs: this.#delayMs,
            continuous: SAME && !SNAP,
            reset: SNAP,
            resetAt: PLAYHEAD_PLAN ? ORIGIN + PLAYHEAD_PLAN.time : nowMs - this.#delayMs,
            seeded: !SNAP && (!!INITIAL || PLAN.policies.origins.some((i) => i !== void 0)),
            initialTimeMs: ENTITY.initialTimeMs,
            deferHistory: true
          });
          if (TERMINAL) {
            TRACK.removedAt = ORIGIN + SAMPLE_TIME_MS;
          }
          TRACK.previous = OLD;
          TRACK.continuous = SAME && !SNAP;
          TRACK.initialShapes = PLAN.flatNumeric ? TARGET.shapes : Presentation.copyFields(
            SAME && !SNAP ? OLD.target.shapes : !SNAP && INITIAL ? INITIAL.shapes : TARGET.shapes,
            TRACK.initialShapes
          );
          TRACK.heldFields = RESET;
          for (const NODE of PLAN.nodes) {
            if (NODE.field === void 0 && !Object.is(TRACK.initialShapes[NODE.index], TARGET.shapes[NODE.index])) {
              for (const INDEX of NODE.fields) {
                TRACK.heldFields.add(INDEX);
              }
            }
          }
          const PRIOR = SAME && !SNAP ? OLD.target.values : !SNAP && INITIAL ? INITIAL.values : TARGET.values;
          for (const INDEX of TRACK.heldFields) {
            FROM[INDEX] = PRIOR[INDEX];
          }
        }
        const PATH_START = this.#delayMs ? intervalStart : SAME && !SNAP ? OLD_TIME_MS : !SNAP && INITIAL ? ENTITY.initialTimeMs ?? TIME_MS - this.#stepMs : TIME_MS;
        TRACK.path = CAPTURE_PATH(
          PLAN.path,
          OLD_PATH,
          FROM,
          TARGET.values,
          PATH_START,
          SAMPLE_TIME_MS,
          ENTITY.pathPoints,
          !SAME || SNAP,
          this.#delayMs,
          this.#stepMs
        );
        TRACK.source = SOURCE;
        NEXT.set(ENTITY.id, TRACK);
        SOURCES.set(SOURCE, TRACK);
        preparing = void 0;
      }
    } catch (error) {
      if (this.#delayMs) {
        if (preparing) {
          Presentation.retireInterval(preparing);
        }
        for (const TRACK of NEXT.values()) {
          Presentation.retireInterval(TRACK);
        }
      }
      NEXT.clear();
      PREVIEWS.clear();
      throw error;
    }
    if (this.#delayMs) {
      const HISTORY_LIMIT = Math.ceil((this.#playhead?.historyDelayMs ?? this.#delayMs) / this.#stepMs) + 2;
      for (const TRACK of NEXT.values()) {
        const OLD = TRACK.previous;
        if (OLD) {
          OLD.spare = void 0;
        }
        const RETIRED = COMMIT_INTERVAL(TRACK, OLD, TRACK.continuous, HISTORY_LIMIT) ?? (CHANGED && Presentation.matchesLiveTrack(OLD, TRACK.generation, TRACK.plan) ? OLD : void 0);
        if (RETIRED) {
          Presentation.retireInterval(RETIRED);
        }
        TRACK.spare = RETIRED;
        TRACK.previous = void 0;
      }
    }
    if (!CHANGED && MODE === "continuous") {
      RETAIN_REMOVED(NEXT, this.#tracks, {
        origin: ORIGIN,
        timeMs: TIME_MS,
        // Paused frames are held separately; prune live history against the
        // latest bounded window instead of retaining an unbounded pause backlog.
        nowMs: PLAYHEAD_PLAN ? ORIGIN + (this.#playhead.rate === 0 ? TIME_MS - this.#playhead.historyDelayMs - this.#stepMs : PLAYHEAD_PLAN.time) + this.#delayMs : nowMs,
        delayMs: this.#delayMs
      });
    }
    this.#origin = ORIGIN;
    if (PLAYHEAD_PLAN) {
      this.#playhead.commit(PLAYHEAD_PLAN, CHANGED, RECEIVED_AT, OBSERVED_AT);
      this.#playheadRevision++;
    }
    this.#frameSerial++;
    this.#trackBuffer = this.#tracks;
    this.#tracks = NEXT;
    this.#sources = SOURCES;
    this.#previewBuffer = this.#preview;
    this.#preview = PREVIEWS;
    this.#previewSources = PREVIEW_SOURCES;
    this.#revision = REVISION;
    this.#sequence = SEQUENCE;
    this.#timeMs = TIME_MS;
    this.#now = nowMs;
    if (this.#pausedView && CHANGED) {
      this.#pausedView = null;
      this.#pausedAuthorityView = this.#freezeAuthorityView(nowMs);
      this.#pausedView = this.#freezeView(nowMs);
    }
    return true;
  }
  #previewFrom(plan, preview, nowMs) {
    const VALUES = new Array(plan.fields.length);
    for (let i = 0; i < VALUES.length; i++) {
      VALUES[i] = this.#value(preview, i, nowMs);
    }
    return VALUES;
  }
  // The fields #valuesInto interpolates for this interval (both ends numeric, not discrete, not held), and those
  // plus the path axes for writing. Fixed for the interval's from/target, so computed once per interval, and only
  // when an interval is sampled a second time (a display slower than the tick rate never reuses one).
  #prepareMoving(track) {
    if (track.movingFor === track.from) {
      return;
    }
    const FIELDS = track.plan.fields, MOVING = [];
    for (let i = 0; i < FIELDS.length; i++) {
      if (track.from[i] != null && track.target.values[i] != null && FIELDS[i].kind !== "discrete" && !track.heldFields?.has(i)) {
        MOVING.push(i);
      }
    }
    const PATH = track.plan.path, WRITES = MOVING.slice();
    if (PATH) {
      for (const AXIS of [PATH.x, PATH.y]) {
        if (!WRITES.includes(AXIS)) {
          WRITES.push(AXIS);
        }
      }
    }
    track.movingFields = MOVING;
    track.movingWrites = WRITES;
    track.movingFor = track.from;
  }
  // #value for every field (or only `indices`), with the per-track parts (clock fraction, buffered hold) read once.
  #valuesInto(track, now, out, indices = null) {
    if (this.#extrapolation) {
      for (let i = 0; i < out.length; i++) {
        out[i] = this.#value(track, i, now);
      }
      return;
    }
    const FIELDS = track.plan.fields, FROM_VALUES = track.from, TO_VALUES = track.target.values, HELD = track.heldFields, HOLD = track.buffered && now < track.at + track.durationMs, ALPHA = Presentation.fraction(track, now, track.durationMs ?? this.#stepMs), COUNT = indices ? indices.length : out.length;
    for (let at = 0; at < COUNT; at++) {
      const INDEX = indices ? indices[at] : at, FIELD = FIELDS[INDEX], FROM = FROM_VALUES[INDEX], TO = TO_VALUES[INDEX];
      if (FROM == null || TO == null || FIELD.kind === "discrete" || HELD?.has(INDEX)) {
        out[INDEX] = HOLD ? FROM : TO;
      } else if (FIELD.code === RenderObject.CYCLE) {
        if (ALPHA === 1) {
          out[INDEX] = TO;
        } else {
          const VALUE = EVALUATE("number", FROM, TO < FROM ? TO + 1 : TO, ALPHA);
          out[INDEX] = VALUE > 1 ? VALUE - 1 : VALUE;
        }
      } else {
        out[INDEX] = EVALUATE(FIELD.kind, FROM, TO, ALPHA);
      }
    }
  }
  #value(track, index, now) {
    const FIELD = track.plan.fields[index], FROM = track.from[index], TO = track.target.values[index];
    if (FROM == null || TO == null || FIELD.kind === "discrete" || track.heldFields?.has(index)) {
      return track.buffered && now < track.at + track.durationMs ? FROM : TO;
    }
    const ALPHA = Presentation.fraction(track, now, track.durationMs ?? this.#stepMs);
    if (!track.preview && this.#extrapolation?.fields.has(FIELD.name)) {
      const AGE = Math.min(this.#extrapolation.maxMs, Math.max(0, now - track.at));
      const VALUE = EVALUATE("number", FROM, TO, ALPHA) + track.velocity[index] * AGE;
      if (!Number.isFinite(VALUE)) {
        throw new RangeError("extrapolated render value overflow: " + FIELD.name);
      }
      return VALUE;
    }
    if (FIELD.code === RenderObject.CYCLE) {
      if (ALPHA === 1) {
        return TO;
      }
      const VALUE = EVALUATE("number", FROM, TO < FROM ? TO + 1 : TO, ALPHA);
      return VALUE > 1 ? VALUE - 1 : VALUE;
    }
    return EVALUATE(FIELD.kind, FROM, TO, ALPHA);
  }
  /** 유효 identity가 아니면 null. 원본 fallback은 없습니다. 모델은 프레임 간 재사용됩니다. */
  sample(id, generation, nowMs) {
    nowMs = this.#clock(nowMs);
    if (this.#pausedView) {
      const ITEM = this.#pausedView.items.get(id);
      this.#now = nowMs;
      return ITEM?.generation === generation ? ITEM.model : null;
    }
    let preview = this.#preview.get(id);
    if (preview?.releaseAt !== void 0 && (preview.releaseTimeMs === void 0 ? nowMs >= preview.releaseAt : this.#displayTime(nowMs) >= preview.releaseTimeMs)) {
      this.#preview.delete(id);
      this.#previewSources.delete(preview.source);
      preview = null;
    }
    if (preview && preview.generation === generation && this.#previewSelection.get(id) === generation) {
      if (preview.sampledAt !== nowMs || preview.releaseTimeMs !== void 0 && preview.sampledPlayheadRevision !== this.#playheadRevision) {
        const VALUES = preview.sampleValues ??= new Array(preview.plan.fields.length);
        for (let i = 0; i < VALUES.length; i++) {
          VALUES[i] = this.#value(
            preview,
            i,
            preview.releaseTimeMs === void 0 ? nowMs : this.#displayTime(nowMs)
          );
        }
        WRITE_RENDER_MODEL(preview.plan, preview.model, VALUES, preview.target.shapes);
        preview.sampledAt = nowMs;
        preview.sampledPlayheadRevision = this.#playheadRevision;
        this.#models.set(preview.model, preview);
      }
      this.#now = nowMs;
      return preview.model;
    }
    const TRACK = this.#tracks.get(id);
    const AT = this.#playhead ? this.#origin + this.#displayTime(nowMs) : nowMs - this.#delayMs;
    const INTERVAL = this.#delayMs ? INTERVAL_AT(TRACK, AT) : TRACK;
    if (!INTERVAL || !TRACK || TRACK.generation !== generation) {
      this.#now = nowMs;
      return null;
    }
    if (TRACK.sampledAt !== nowMs || this.#playhead && TRACK.sampledPlayheadRevision !== this.#playheadRevision) {
      const VALUES = TRACK.sampleValues ??= new Array(TRACK.plan.fields.length), HOLD = INTERVAL.buffered && AT < INTERVAL.at + INTERVAL.durationMs, PATH = TRACK.plan.path;
      const MOVING_ONLY = !this.#extrapolation && TRACK.sampledInterval === INTERVAL && TRACK.sampledFrom === INTERVAL.from && TRACK.sampledHold === HOLD;
      if (MOVING_ONLY) {
        this.#prepareMoving(INTERVAL);
        this.#valuesInto(INTERVAL, AT, VALUES, INTERVAL.movingFields);
      } else {
        this.#valuesInto(INTERVAL, AT, VALUES);
      }
      if (PATH) {
        const POINT = TRACK.pathHead ?? (TRACK.pathHead = {});
        POINT_AT(TRACK.path, AT - this.#origin, POINT);
        VALUES[PATH.x] = POINT.x;
        VALUES[PATH.y] = POINT.y;
      }
      if (!MOVING_ONLY || !WRITE_RENDER_FIELDS(TRACK.plan, TRACK.model, VALUES, INTERVAL.movingWrites)) {
        WRITE_RENDER_MODEL(
          TRACK.plan,
          TRACK.model,
          VALUES,
          HOLD ? INTERVAL.initialShapes : INTERVAL.target.shapes
        );
        TRACK.sampledInterval = INTERVAL;
        TRACK.sampledFrom = INTERVAL.from;
        TRACK.sampledHold = HOLD;
      }
      TRACK.sampledAt = nowMs;
      TRACK.sampledPlayheadRevision = this.#playheadRevision;
      this.#models.set(TRACK.model, TRACK);
    }
    this.#now = nowMs;
    return TRACK.model;
  }
  /** 등록된 원본 객체나 유효한 모델만 받습니다. 삭제·세대 변경된 모델은 다시 그리지 않습니다. */
  modelFor(source, nowMs) {
    nowMs = this.#clock(nowMs);
    if (this.#pausedView) {
      const MODEL = source && typeof source === "object" ? this.#pausedView.models.get(source) : null;
      const PREVIEW2 = source && typeof source === "object" ? this.#previewSources.get(source) : null, OWNER = PREVIEW2 && this.#previewSelection.get(PREVIEW2.id) === PREVIEW2.generation ? PREVIEW2 : source && typeof source === "object" ? this.#sources.get(source) : null;
      const ITEM = MODEL || OWNER && this.#pausedView.items.get(OWNER.id);
      this.#now = nowMs;
      return ITEM && (!OWNER || ITEM.generation === OWNER.generation) ? ITEM.model : null;
    }
    if (this.isModel(source)) {
      const OWNER = this.#models.get(source);
      return this.sample(OWNER.id, OWNER.generation, nowMs);
    }
    const PREVIEW = source && typeof source === "object" ? this.#previewSources.get(source) : null;
    if (PREVIEW && this.#previewSelection.get(PREVIEW.id) === PREVIEW.generation) {
      return this.sample(PREVIEW.id, PREVIEW.generation, nowMs);
    }
    const TRACK = this.#sources.get(source);
    if (TRACK) {
      return this.sample(TRACK.id, TRACK.generation, nowMs);
    }
    this.#now = nowMs;
    return null;
  }
  /**
   * One synchronous display frame. All reads share one nowMs and preview selection.
   * Enumerate this frame, not the current simulation collection: delayed removals stay visible.
   * Models are reused, declared data only; do not retain/mutate them or read raw simulation in draw code.
   * A new frame/capture invalidates this handle. No per-field proxy or deep copy on RAF.
   */
  frame(nowMs, { waitingForTick } = {}) {
    nowMs = this.#clock(nowMs);
    this.#playhead?.observeFrame(nowMs, waitingForTick);
    this.#now = nowMs;
    const SERIAL = ++this.#frameSerial, DISPLAY_TIME = this.#displayTime(nowMs), CHECK = () => {
      if (SERIAL !== this.#frameSerial) {
        throw new Error("Presentation frame expired");
      }
    };
    return Object.freeze({
      nowMs,
      revision: this.#revision,
      timeMs: DISPLAY_TIME,
      // Track birth/removal compares in this exact coordinate space.
      // Discrete consumers must use the same comparison, not a separate
      // epsilon or rounded logical tick (especially with a nonzero origin).
      atOrAfter: (timeMs) => {
        CHECK();
        FINITE(timeMs, "authority timeMs");
        const SAMPLE_AT = this.#playhead ? this.#origin + DISPLAY_TIME : nowMs - this.#delayMs;
        return SAMPLE_AT >= this.#origin + timeMs;
      },
      nextTickNeededAtMs: this.#playhead?.nextTickNeededAt() ?? null,
      /**
       * 같은 revision의 다음 연속 표본에 한해, 시계와 보간 이력이 허용하는 게시 마감을 읽는다.
       * @param {number} nextTimeMs 다음 packet.timeMs (시뮬레이션 ms)
       * @returns {number|null} frameTimeMs와 같은 시간축의 절대 시각. null이면 이월하지 않는다.
       */
      captureDeadlineMs: (nextTimeMs) => {
        CHECK();
        FINITE(nextTimeMs, "nextTimeMs");
        return this.#playhead?.captureDeadlineMs(nextTimeMs, nowMs) ?? null;
      },
      terminalComplete: !!(this.#playhead && this.#playhead.terminalEnd !== null && DISPLAY_TIME >= this.#playhead.terminalEnd),
      sample: (id, generation) => {
        CHECK();
        return this.sample(id, generation, nowMs);
      },
      modelFor: (source) => {
        CHECK();
        return this.modelFor(source, nowMs);
      },
      forEach: (visit) => {
        CHECK();
        if (this.#pausedView) {
          for (const [ID, ITEM] of this.#pausedView.items) {
            visit(ITEM.model, ID, ITEM.generation);
          }
          return;
        }
        this.#tracks.forEach((track, id) => {
          const MODEL = this.sample(id, track.generation, nowMs);
          if (MODEL) {
            visit(MODEL, id, track.generation);
          }
        });
      },
      pathInto: (id, generation, out) => {
        CHECK();
        if (!Array.isArray(out)) {
          throw new TypeError("path output must be an array");
        }
        if (this.#pausedView) {
          const ITEM = this.#pausedView.items.get(id);
          if (!ITEM || ITEM.generation !== generation) {
            out.length = 0;
            return out;
          }
          if (!ITEM.hasPath) {
            throw new Error("Declare renderPath before reading a path");
          }
          if (ITEM.selected) {
            throw new Error("Preview path is not supported; attach visuals to the selected model");
          }
          for (let i = 0; i < ITEM.path.length; i++) {
            Object.assign(out[i] ?? (out[i] = {}), ITEM.path[i]);
          }
          out.length = ITEM.path.length;
          return out;
        }
        const TRACK = this.#tracks.get(id);
        if (!TRACK || TRACK.generation !== generation || !this.sample(id, generation, nowMs)) {
          out.length = 0;
          return out;
        }
        if (!TRACK.plan.path) {
          throw new Error("Declare renderPath before reading a path");
        }
        if (this.#preview.has(id) && this.#previewSelection.get(id) === generation) {
          throw new Error("Preview path is not supported; attach visuals to the selected model");
        }
        return SAMPLE_PATH(TRACK.path, this.#displayTime(nowMs), TRACK.plan.path.durationMs, out);
      }
    });
  }
  /** 정상적인 객체 메서드 호출입니다. this/프로토타입을 바꾸지 않습니다. */
  render(source, context, nowMs) {
    if (!(source instanceof RenderObject)) {
      throw new TypeError("render() requires a RenderObject");
    }
    const MODEL = this.modelFor(source, nowMs);
    if (!MODEL) {
      throw new Error("Render object has not been captured");
    }
    source.render(context, MODEL);
    return MODEL;
  }
};

// modules/interpolation/presentation-session.js
var PresentationContract = class _PresentationContract {
  static validate(type, source) {
    const PLAN = COMPILE_RENDER_SCHEMA(type);
    _PresentationContract.validateNode(PLAN.root, source, "");
    return PLAN;
  }
  static validateNode(node, value, path) {
    if (!value || typeof value !== "object") {
      throw new TypeError("Expected render data at " + (path || "<root>"));
    }
    for (const KEY in value) {
      if (Object.hasOwn(value, KEY) && !node.children.has(KEY)) {
        throw new TypeError("Undeclared render field: " + path + KEY);
      }
    }
    for (const CHILD of node.list) {
      const KEY = CHILD.key;
      const FIELD = Object.getOwnPropertyDescriptor(value, KEY);
      const NAME = path + KEY;
      if (!FIELD || !("value" in FIELD)) {
        throw new TypeError("Missing render field: " + NAME);
      }
      if (CHILD.list.length) {
        _PresentationContract.validateNode(CHILD, FIELD.value, NAME + ".");
      } else if (!CHILD.discrete) {
        FINITE(FIELD.value, NAME);
      }
    }
  }
  static metadataType(type) {
    if (!type) {
      return;
    }
    const PLAN = COMPILE_RENDER_SCHEMA(type);
    if (PLAN.fields.some((field) => field.code !== RenderObject.STEP && field.code !== RenderObject.STATE_KEY)) {
      throw new TypeError("Presentation metadata must declare discrete STEP or STATE_KEY fields");
    }
  }
  static metadata(type, source) {
    if (!type) {
      if (source !== void 0) {
        throw new TypeError("Declare metadataType before capturing discrete display metadata");
      }
      return void 0;
    }
    _PresentationContract.validate(type, source);
    return _PresentationContract.freeze(SNAPSHOT_RENDER_MODEL(type, source));
  }
  static freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      for (const CHILD of Object.values(value)) {
        _PresentationContract.freeze(CHILD);
      }
      Object.freeze(value);
    }
    return value;
  }
  static track(id, generation) {
    return generation + ":" + id;
  }
};
var PointRenderObject = class extends RenderObject {
  static renderSchema = {
    x: this.POSITION_X,
    y: this.POSITION_Y,
    z: this.POSITION_Z
  };
};
var PoseRenderObject = class extends PointRenderObject {
  static renderSchema = {
    qx: this.LINEAR,
    qy: this.LINEAR,
    qz: this.LINEAR,
    qw: this.LINEAR
  };
};
var ScalarRenderObject = class extends RenderObject {
  static renderSchema = { value: this.LINEAR };
};
var PresentationRoster = class {
  #entities = [];
  #ids = /* @__PURE__ */ new Set();
  register(id, type, source, generation = 0, options = {}) {
    if (typeof id !== "string" || !id || this.#ids.has(id)) {
      throw new TypeError("Expected unique presentation identity: " + id);
    }
    this.#ids.add(id);
    this.#entities.push({ ...options, id, generation, type, source });
    return this;
  }
  point(id, point, generation = 0) {
    return this.register(id, PointRenderObject, { x: point.x, y: point.y, z: point.z }, generation);
  }
  pose(id, point, rotation, generation = 0) {
    return this.register(
      id,
      PoseRenderObject,
      { x: point.x, y: point.y, z: point.z, qx: rotation.x, qy: rotation.y, qz: rotation.z, qw: rotation.w },
      generation
    );
  }
  scalar(id, value, generation = 0) {
    return this.register(id, ScalarRenderObject, { value }, generation);
  }
  get entities() {
    return this.#entities;
  }
};
var FRAME_OWNER = /* @__PURE__ */ Symbol("PresentationSession frame");
var PresentationFrame = class {
  #view;
  #roster;
  #actors;
  #models = /* @__PURE__ */ new Map();
  #active = true;
  constructor(owner, view, current, next, timeMs) {
    if (owner !== FRAME_OWNER) {
      throw new TypeError("PresentationFrame must be created by its session");
    }
    this.#view = view;
    this.#roster = current.roster;
    this.#actors = current.actors;
    this.timeMs = timeMs;
    this.metadata = current.metadata;
    this.nextMetadata = next.metadata;
    this.alpha = next.timeMs === current.timeMs ? 0 : Math.min(1, Math.max(0, (timeMs - current.timeMs) / (next.timeMs - current.timeMs)));
    Object.freeze(this);
  }
  close() {
    this.#active = false;
    this.#models.clear();
  }
  #check() {
    if (!this.#active) {
      throw new Error("Presentation frame expired");
    }
  }
  has(id, generation = 0) {
    this.#check();
    return this.#roster.get(id)?.generation === generation;
  }
  actorParts(registry) {
    this.#check();
    if (!this.#actors || this.#actors.registry !== registry) {
      throw new Error("Presentation frame is not bound to this actor registry; use captureActors");
    }
    return this.#actors.parts;
  }
  #entry(id, generation) {
    this.#check();
    const ENTRY = this.#roster.get(id);
    if (!ENTRY || ENTRY.generation !== generation) {
      throw new Error("Unregistered presentation channel: " + id + "/" + generation);
    }
    return ENTRY;
  }
  #sample(entry, id) {
    const MODEL = this.#view.sample(entry.track, entry.generation);
    if (!MODEL) {
      throw new Error("Missing presentation sample: " + id + "/" + entry.generation);
    }
    return MODEL;
  }
  require(id, generation = 0) {
    const ENTRY = this.#entry(id, generation);
    let model = this.#models.get(id);
    if (!model) {
      model = PresentationContract.freeze(SNAPSHOT_RENDER_MODEL(ENTRY.type, this.#sample(ENTRY, id)));
      this.#models.set(id, model);
    }
    return model;
  }
  /** Copy a flat numeric schema into reusable packed float storage in
   * declared field order. No borrowed render model or per-entity DTO leaks. */
  scalarsInto(id, out, offset = 0, generation = 0) {
    const ENTRY = this.#entry(id, generation);
    const PLAN = COMPILE_RENDER_SCHEMA(ENTRY.type);
    ORDINAL(offset, "offset");
    if (!PLAN.flatNumeric || !(out instanceof Float32Array || out instanceof Float64Array) || offset + PLAN.fields.length > out.length) {
      throw new TypeError("scalarsInto requires flat numeric fields and sufficient packed float storage");
    }
    const MODEL = this.#sample(ENTRY, id);
    for (let index = 0; index < PLAN.fields.length; index++) {
      out[offset + index] = MODEL[PLAN.fields[index].name];
    }
    return PLAN.fields.length;
  }
  forEachIdentity(visit) {
    this.#check();
    for (const [ID, ENTRY] of this.#roster) {
      visit(ID, ENTRY.generation);
    }
  }
  point(id, out, generation = 0) {
    const MODEL = this.#sample(this.#entry(id, generation), id);
    out.x = FINITE(MODEL.x, id + ".x");
    out.y = FINITE(MODEL.y, id + ".y");
    out.z = FINITE(MODEL.z, id + ".z");
    return out;
  }
  pose(id, point, rotation, generation = 0) {
    const SOURCE = this.#sample(this.#entry(id, generation), id);
    point.x = FINITE(SOURCE.x, id + ".x");
    point.y = FINITE(SOURCE.y, id + ".y");
    point.z = FINITE(SOURCE.z, id + ".z");
    const N = Math.hypot(SOURCE.qx, SOURCE.qy, SOURCE.qz, SOURCE.qw);
    if (!(N > 0) || !Number.isFinite(N)) {
      throw new Error("Missing quaternion presentation channel: " + id);
    }
    rotation.x = SOURCE.qx / N;
    rotation.y = SOURCE.qy / N;
    rotation.z = SOURCE.qz / N;
    rotation.w = SOURCE.qw / N;
    return point;
  }
  scalar(id, generation = 0) {
    return FINITE(this.#sample(this.#entry(id, generation), id).value, id + ".value");
  }
  forEach(visit) {
    this.#check();
    for (const [ID, ENTRY] of this.#roster) {
      visit(this.require(ID, ENTRY.generation), ID, ENTRY.generation);
    }
  }
};
var PresentationSession = class _PresentationSession {
  #runtime;
  #history = [];
  #historyLimit;
  #metadataType;
  #revision = -1;
  #sequence = -1;
  #latestTime = -Infinity;
  #firstTime;
  #frame;
  #channels = [];
  #poseSigns = /* @__PURE__ */ new Map();
  // Shared with MultiplayerController; one authority tick by default.
  static timing(stepMs, networked = false, { delayMs, adaptiveMaxDelayMs } = {}) {
    const STEP = FINITE(stepMs, "stepMs");
    if (STEP <= 0 || typeof networked !== "boolean") {
      throw new TypeError("Presentation requires positive stepMs and a boolean networked mode");
    }
    const DELAY = delayMs ?? STEP;
    if (!networked && adaptiveMaxDelayMs !== void 0) {
      throw new TypeError("Adaptive display delay requires a networked authority");
    }
    return {
      stepMs: STEP,
      delayMs: DELAY,
      clock: "bounded",
      ...networked ? { adaptiveMaxDelayMs: adaptiveMaxDelayMs ?? Math.max(DELAY, STEP * 2.5) } : {}
    };
  }
  constructor({ stepMs, networked = false, metadataType, delayMs, adaptiveMaxDelayMs } = {}) {
    const TIMING = _PresentationSession.timing(stepMs, networked, { delayMs, adaptiveMaxDelayMs });
    this.#metadataType = metadataType;
    PresentationContract.metadataType(metadataType);
    this.#historyLimit = Math.ceil((TIMING.adaptiveMaxDelayMs ?? TIMING.delayMs) / TIMING.stepMs) + 4;
    this.#runtime = new PresentationRuntime(TIMING);
  }
  get latestTime() {
    return this.#latestTime;
  }
  get pacing() {
    return this.#runtime.pacing;
  }
  get historySize() {
    return this.#history.length;
  }
  #normalizePose(source, prev, id) {
    const N = Math.hypot(source.qx, source.qy, source.qz, source.qw);
    if (!(N > 0) || !Number.isFinite(N)) {
      throw new TypeError("Pose quaternion must be nonzero and finite: " + id);
    }
    const SIGN = prev && prev.qx * source.qx + prev.qy * source.qy + prev.qz * source.qz + prev.qw * source.qw < 0 ? -1 : 1;
    return {
      ...source,
      qx: SIGN * source.qx / N,
      qy: SIGN * source.qy / N,
      qz: SIGN * source.qz / N,
      qw: SIGN * source.qw / N
    };
  }
  capture(packet, receivedAt, collect) {
    return this.#capture(packet, receivedAt, collect);
  }
  /** Shared-node consumers register at creation time and capture the complete
   * actor list together. Do not accept a hand-filtered actor snapshot. */
  captureActors(registry, packet, receivedAt) {
    if (!registry || typeof registry.captureRequired !== "function" || !packet || packet.entities !== void 0) {
      throw new TypeError("captureActors requires a registry and a packet header without entities");
    }
    const CAPTURE = registry.captureRequired();
    return this.#capture({ ...packet, entities: CAPTURE.entities }, receivedAt, void 0, {
      registry,
      parts: CAPTURE.parts
    });
  }
  #capture(packet, receivedAt, collect, actors) {
    if (!packet || typeof packet !== "object") {
      throw new TypeError("A presentation packet is required");
    }
    const REVISION = ORDINAL(packet.revision ?? Math.max(0, this.#revision), "revision");
    const CHANGED = REVISION !== this.#revision;
    const SEQUENCE = ORDINAL(packet.sequence ?? (CHANGED ? 0 : this.#sequence + 1), "sequence");
    const TIME = FINITE(packet.timeMs, "timeMs");
    if (REVISION < this.#revision || !CHANGED && (SEQUENCE <= this.#sequence || TIME < this.#latestTime)) {
      return false;
    }
    let entities = packet.entities;
    if (collect) {
      if (entities !== void 0) {
        throw new TypeError("Use either the snapshot roster or the collector, not both");
      }
      const ROSTER2 = new PresentationRoster();
      if (typeof collect !== "function") {
        throw new TypeError("Presentation collector must be a function");
      }
      const RESULT = collect(ROSTER2);
      if (RESULT && typeof RESULT.then === "function") {
        throw new TypeError("Presentation collector must be synchronous");
      }
      entities = ROSTER2.entities;
    }
    if (!Array.isArray(entities)) {
      throw new TypeError("A complete presentation roster is required");
    }
    const META = PresentationContract.metadata(this.#metadataType, packet.metadata);
    const PREVIOUS = CHANGED ? null : this.#history.at(-1)?.roster;
    const SAME_ROSTER = !!PREVIOUS && entities.length === PREVIOUS.size && entities.every((entity) => {
      const PRIOR = PREVIOUS.get(entity.id);
      return PRIOR?.generation === (entity.generation ?? 0) && PRIOR.type === entity.type;
    });
    const ROSTER = SAME_ROSTER ? PREVIOUS : /* @__PURE__ */ new Map();
    const SIGNS = /* @__PURE__ */ new Map();
    const CHANNELS = this.#channels;
    CHANNELS.length = entities.length;
    try {
      for (let index = 0; index < entities.length; index++) {
        const ENTITY = entities[index];
        const { id: ID, type: TYPE, source: SOURCE, generation: GENERATION = 0 } = ENTITY;
        if (typeof ID !== "string" || !ID || !SAME_ROSTER && ROSTER.has(ID)) {
          throw new TypeError("Expected unique presentation identity: " + ID);
        }
        ORDINAL(GENERATION, "generation");
        if (ENTITY.initialSource !== void 0 || ENTITY.initialTimeMs !== void 0 || ENTITY.endTimeMs !== void 0) {
          throw new TypeError(
            "Sub-tick actor lifetimes require the explicit presentation event or low-level timeline contract"
          );
        }
        PresentationContract.validate(TYPE, SOURCE);
        const LAST = PREVIOUS?.get(ID);
        const PRIOR = LAST?.generation === GENERATION ? LAST : null;
        if (LAST && GENERATION < LAST.generation) {
          throw new Error("Presentation generation went backwards: " + ID);
        }
        if (!CHANGED && !PRIOR && this.#history.some((row) => (row.roster.get(ID)?.generation ?? -1) >= GENERATION)) {
          throw new Error("Reused presentation identity without a new generation: " + ID);
        }
        if (PRIOR && PRIOR.type !== TYPE) {
          throw new Error("Presentation schema changed without a new generation: " + ID);
        }
        const TRACK = PRIOR?.track ?? PresentationContract.track(ID, GENERATION);
        const IS_POSE = TYPE === PoseRenderObject || TYPE.prototype instanceof PoseRenderObject;
        const POSE = IS_POSE ? this.#normalizePose(SOURCE, CHANGED ? null : this.#poseSigns.get(TRACK), ID) : SOURCE;
        if (IS_POSE) {
          SIGNS.set(TRACK, POSE);
        }
        if (!SAME_ROSTER) {
          ROSTER.set(ID, PRIOR ?? { track: TRACK, generation: GENERATION, type: TYPE });
        }
        const CHANNEL = CHANNELS[index] ?? (CHANNELS[index] = {});
        CHANNEL.id = TRACK;
        CHANNEL.generation = GENERATION;
        CHANNEL.type = TYPE;
        CHANNEL.source = POSE;
        CHANNEL.teleport = ENTITY.teleport;
        CHANNEL.resetFields = ENTITY.resetFields;
        CHANNEL.pathPoints = ENTITY.pathPoints;
      }
      if (!this.#runtime.capture(
        { revision: REVISION, sequence: SEQUENCE, timeMs: TIME, mode: packet.mode, entities: CHANNELS },
        receivedAt
      )) {
        return false;
      }
    } finally {
      for (const CHANNEL of CHANNELS) {
        if (CHANNEL) {
          CHANNEL.source = CHANNEL.resetFields = CHANNEL.pathPoints = void 0;
        }
      }
    }
    this.#poseSigns = SIGNS;
    this.#frame?.close();
    this.#frame = null;
    if (CHANGED) {
      this.#history.length = 0;
      this.#firstTime = TIME;
    }
    const ENTRY = { timeMs: TIME, metadata: META, roster: ROSTER, actors };
    if (this.#history.at(-1)?.timeMs === TIME) {
      this.#history[this.#history.length - 1] = ENTRY;
    } else {
      this.#history.push(ENTRY);
    }
    if (this.#history.length > this.#historyLimit) {
      this.#history.shift();
    }
    this.#latestTime = TIME;
    this.#sequence = SEQUENCE;
    this.#revision = REVISION;
    return true;
  }
  frame(nowMs) {
    if (!this.#history.length) {
      return null;
    }
    this.#frame?.close();
    const VIEW = this.#runtime.frame(nowMs);
    const TIME = Math.max(this.#firstTime, VIEW.timeMs);
    if (!VIEW.atOrAfter(this.#firstTime)) {
      this.#frame = null;
      return null;
    }
    if (!VIEW.atOrAfter(this.#history[0].timeMs)) {
      throw new Error("Presentation history does not cover the display clock");
    }
    let index = this.#history.length - 1;
    while (index > 0 && !VIEW.atOrAfter(this.#history[index].timeMs)) {
      index--;
    }
    const CURRENT = this.#history[index], NEXT = this.#history[index + 1] ?? CURRENT;
    this.#frame = new PresentationFrame(FRAME_OWNER, VIEW, CURRENT, NEXT, TIME);
    return this.#frame;
  }
  present(nowMs, draw) {
    const FRAME = this.frame(nowMs);
    if (!FRAME) {
      return void 0;
    }
    try {
      const RESULT = draw(FRAME);
      if (RESULT && typeof RESULT.then === "function") {
        throw new TypeError("Presentation draw must be synchronous");
      }
      return RESULT;
    } finally {
      FRAME.close();
    }
  }
};

// modules/interpolation/actor-registry.js
var ActorRegistryRules = class {
  static resetParts(parts) {
    for (const PART of parts) {
      PART.generation++;
      PART.source = {};
    }
  }
};
var ActorRegistry = class {
  #adapter;
  #actors = /* @__PURE__ */ new Map();
  #nodes = /* @__PURE__ */ new Set();
  #nextId = 0;
  #entities = [];
  #applied = [];
  #drawing = false;
  /** @param {{adapter: typeof import('./render-object.js').RenderObject}} options 기본 포즈 어댑터 */
  constructor({ adapter }) {
    this.#adapter = adapter;
  }
  /** 루트와 부품은 같은 세대와 표시 정책을 사용합니다. predicted는 현재 값을 그대로 그립니다. */
  create(root, { mode = "interpolated", adapter = this.#adapter } = {}) {
    if (mode !== "interpolated" && mode !== "predicted") {
      throw new TypeError("unknown actor mode");
    }
    const PARTS = [];
    const ADD = (node, type = this.#adapter) => {
      if (!node || this.#nodes.has(node)) {
        throw new Error("expected a unique actor node");
      }
      if (typeof type?.capture !== "function" || typeof type.apply !== "function") {
        throw new TypeError("pose adapter requires capture and apply");
      }
      COMPILE_RENDER_SCHEMA(type);
      PARTS.push({ node, root, type, id: String(++this.#nextId), generation: 0, source: {}, restore: {} });
      this.#nodes.add(node);
    };
    ADD(root, adapter);
    const ACTOR = { mode, parts: PARTS };
    this.#actors.set(root, ACTOR);
    const LIVE = () => this.#actors.get(root) === ACTOR;
    return {
      root,
      add(node, type) {
        if (!LIVE()) {
          throw new Error("actor already destroyed");
        }
        ADD(node, type);
      },
      reset: () => LIVE() && ActorRegistryRules.resetParts(PARTS),
      destroy: () => LIVE() && this.destroy(root)
    };
  }
  has(root) {
    return this.#actors.has(root);
  }
  destroy(root) {
    const ACTOR = this.#actors.get(root);
    if (!ACTOR) {
      return false;
    }
    for (const PART of ACTOR.parts) {
      this.#nodes.delete(PART.node);
    }
    return this.#actors.delete(root);
  }
  /**
   * 방 교체처럼 모든 액터의 세대를 끊을 때 호출합니다.
   * 같은 방의 보정은 생존 액터를 유지하고 새 revision의 reset 또는 rollback 패킷을 캡처합니다.
   */
  reset() {
    for (const ACTOR of this.#actors.values()) {
      ActorRegistryRules.resetParts(ACTOR.parts);
    }
  }
  forEach(visit) {
    for (const [ROOT, ACTOR] of this.#actors) {
      visit(ROOT, ACTOR.mode);
    }
  }
  /** 즉시 PresentationRuntime.capture에 넘길 재사용 목록. 시각·revision·sequence는 호출자가 정합니다. */
  capture() {
    if (this.#drawing) {
      throw new Error("cannot capture during presentation");
    }
    this.#entities.length = 0;
    for (const ACTOR of this.#actors.values()) {
      if (ACTOR.mode === "predicted") {
        continue;
      }
      for (const PART of ACTOR.parts) {
        PART.type.capture(PART.source, PART.node, "snapshot");
        this.#entities.push(PART);
      }
    }
    return this.#entities;
  }
  /** One complete strict capture, including the visual-node lifetime roster.
   * Capture only once via PresentationSession.captureActors. */
  captureRequired() {
    for (const ACTOR of this.#actors.values()) {
      if (ACTOR.mode === "predicted") {
        throw new Error("Predicted nodes must use a declared presentation sample");
      }
    }
    const ENTITIES = this.capture();
    const PARTS = ENTITIES.map(
      ({ root, node, type, id, generation, restore }) => Object.freeze({ root, node, type, id, generation, restore })
    );
    return { entities: ENTITIES, parts: Object.freeze(PARTS) };
  }
  /** 루트의 추가 표시 채널(예: 발사체 진행률)을 같은 프레임에서 읽습니다. */
  modelFor(frame, root) {
    const ACTOR = this.#actors.get(root);
    return ACTOR && frame?.modelFor(ACTOR.parts[0].source);
  }
  /** 동기 draw 동안만 표시 포즈를 적용하고 예외가 나더라도 역순으로 복원합니다. */
  /** Strict display uses the captured visual-node roster, not the current
   * authority registry. Draw only the roots/parts supplied to the callback;
   * removed nodes retain display lifetime until their captured frame expires. */
  presentRequired(frame, draw) {
    if (!(frame instanceof PresentationFrame)) {
      throw new TypeError("A required PresentationSession frame is needed");
    }
    if (this.#drawing) {
      throw new Error("nested actor presentation");
    }
    this.#drawing = true;
    try {
      const PARTS = frame.actorParts(this);
      const ROOTS = /* @__PURE__ */ new Set();
      for (const PART of PARTS) {
        const POSE = frame.require(PART.id, PART.generation);
        PART.type.capture(PART.restore, PART.node, "restore");
        this.#applied.push(PART);
        PART.type.apply(PART.node, POSE);
        ROOTS.add(PART.root);
      }
      const RESULT = draw(
        [...ROOTS],
        PARTS.map((part) => part.node)
      );
      if (RESULT && typeof RESULT.then === "function") {
        throw new TypeError("Actor presentation draw must be synchronous");
      }
      return RESULT;
    } finally {
      this.#restore();
    }
  }
  /** Existing low-level presentation contract for unmigrated consumers. */
  present(frame, draw) {
    if (this.#drawing) {
      throw new Error("nested actor presentation");
    }
    this.#drawing = true;
    try {
      if (frame) {
        for (const ACTOR of this.#actors.values()) {
          if (ACTOR.mode === "predicted") {
            continue;
          }
          for (const PART of ACTOR.parts) {
            const POSE = frame.modelFor(PART.source);
            if (POSE) {
              PART.type.capture(PART.restore, PART.node, "restore");
              this.#applied.push(PART);
              PART.type.apply(PART.node, POSE);
            }
          }
        }
      }
      return draw();
    } finally {
      this.#restore();
    }
  }
  #restore() {
    this.#drawing = false;
    while (this.#applied.length) {
      const PART = this.#applied.pop();
      PART.type.apply(PART.node, PART.restore);
    }
  }
};

// modules/interpolation/transform-pose.js
var POSITION = {
  x: RenderObject.POSITION_X,
  y: RenderObject.POSITION_Y,
  z: RenderObject.POSITION_Z
};
var TransformPose = class extends RenderObject {
  static renderSchema = { ...POSITION, rx: this.ANGLE, ry: this.ANGLE, rz: this.ANGLE };
  static capture(out, node) {
    out.x = node.position.x;
    out.y = node.position.y;
    out.z = node.position.z;
    out.rx = node.rotation.x;
    out.ry = node.rotation.y;
    out.rz = node.rotation.z;
    return out;
  }
  static apply(node, pose) {
    node.position.set(pose.x, pose.y, pose.z);
    const ROTATION = node.rotation;
    if (!Object.is(ROTATION.x, pose.rx) || !Object.is(ROTATION.y, pose.ry) || !Object.is(ROTATION.z, pose.rz)) {
      ROTATION.set(pose.rx, pose.ry, pose.rz);
    }
  }
};
var SpritePose = class extends RenderObject {
  static renderSchema = { ...POSITION, rotation: this.ANGLE };
  static capture(out, sprite) {
    out.x = sprite.x;
    out.y = sprite.y;
    out.z = sprite.z;
    out.rotation = sprite.rotation;
    return out;
  }
  static apply(sprite, pose) {
    sprite.x = pose.x;
    sprite.y = pose.y;
    sprite.z = pose.z;
    sprite.rotation = pose.rotation;
  }
  /** Pbr2DRenderer 단위 사각형의 로컬 원점 (0, 0)을 (x, y)에 놓습니다. z는 인스턴스에 따로 전달합니다. */
  static writeMatrix(matrix, pose, width, height) {
    const COS = Math.cos(pose.rotation);
    const SIN = Math.sin(pose.rotation);
    matrix[0] = COS * width;
    matrix[1] = SIN * width;
    matrix[2] = -SIN * height;
    matrix[3] = COS * height;
    matrix[4] = pose.x;
    matrix[5] = pose.y;
    return matrix;
  }
};
export {
  ActorRegistry,
  CorrectionOffset,
  InterpolationTimeline,
  PointRenderObject,
  PoseRenderObject,
  PresentationFrame,
  PresentationRoster,
  PresentationRuntime,
  PresentationSession,
  RenderObject,
  ScalarRenderObject,
  SpritePose,
  TransformPose,
  SNAPSHOT_RENDER_MODEL as snapshotRenderModel
};
