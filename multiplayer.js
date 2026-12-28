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
      const TYPE2 = entity.type ?? entity.source.constructor, PLAN = COMPILE_RENDER_SCHEMA(TYPE2), DATA = CAPTURE_RENDER_DATA(PLAN, entity.source);
      return {
        id: entity.id,
        generation: entity.generation,
        type: TYPE2,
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
      PARTS.push({ node, type, id: String(++this.#nextId), generation: 0, source: {}, restore: {} });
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
  /** 루트의 추가 표시 채널(예: 발사체 진행률)을 같은 프레임에서 읽습니다. */
  modelFor(frame, root) {
    const ACTOR = this.#actors.get(root);
    return ACTOR && frame?.modelFor(ACTOR.parts[0].source);
  }
  /** 동기 draw 동안만 표시 포즈를 적용하고 예외가 나더라도 역순으로 복원합니다. */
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
      this.#drawing = false;
      while (this.#applied.length) {
        const PART = this.#applied.pop();
        PART.type.apply(PART.node, PART.restore);
      }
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

// modules/region-sync/core.js
var RegionSyncCore = class _RegionSyncCore {
  static integer(value, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new RangeError(name);
    }
    return value;
  }
  static identifier(value) {
    if (typeof value !== "string" || !value.length || value.length > 128) {
      throw new TypeError("Invalid region or player id");
    }
    return value;
  }
  static limits(options = {}) {
    const RESULT = { ...DEFAULT_LIMITS, ...options };
    for (const KEY of Object.keys(RESULT)) {
      if (!Object.hasOwn(DEFAULT_LIMITS, KEY)) {
        throw new TypeError("Unknown region limit: " + KEY);
      }
      const MINIMUM = KEY === "inputDelayTicks" || KEY === "reservationWindowTicks" ? 0 : 1;
      const MAXIMUM = KEY === "maxPlayers" ? 256 : KEY === "reservationWindowTicks" ? 32 : 65536;
      _RegionSyncCore.integer(RESULT[KEY], KEY, MINIMUM, MAXIMUM);
    }
    if (RESULT.maxBatchTicks > RESULT.maxBufferedTicks || RESULT.reservationWindowTicks > RESULT.maxBufferedTicks || RESULT.maxPendingCommands > RESULT.maxBufferedCommands) {
      throw new RangeError("Inconsistent region limits");
    }
    return Object.freeze(RESULT);
  }
  static normalizeGroup(group, maxPlayers = DEFAULT_LIMITS.maxPlayers) {
    const ID = _RegionSyncCore.identifier(group.id);
    const EPOCH = _RegionSyncCore.integer(group.epoch, "epoch");
    const HOST_ID = _RegionSyncCore.identifier(group.hostId);
    if (!Array.isArray(group.players) || !group.players.length || group.players.length > maxPlayers) {
      throw new RangeError("Invalid region roster size");
    }
    const PLAYERS = group.players.map(_RegionSyncCore.identifier).sort();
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
  static validatePayload(payload, maxBytes) {
    if (!(payload instanceof Uint8Array) || payload.byteLength > maxBytes) {
      throw new TypeError("Invalid region command payload");
    }
  }
  static copyPayload(payload, maxBytes) {
    _RegionSyncCore.validatePayload(payload, maxBytes);
    return Uint8Array.from(payload);
  }
  static createRegionInputHost(options) {
    return new RegionInputHost(options);
  }
  static createRegionInputReplica(options) {
    return new RegionInputReplica(options);
  }
  static groupMap(entries) {
    const GROUPS = /* @__PURE__ */ new Map();
    const PLAYERS = /* @__PURE__ */ new Set();
    for (const ENTRY of entries) {
      const GROUP = _RegionSyncCore.normalizeGroup(ENTRY.group);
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
};
var CREATE_REGION_INPUT_HOST = RegionSyncCore.createRegionInputHost;
var CREATE_REGION_INPUT_REPLICA = RegionSyncCore.createRegionInputReplica;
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
var RegionAdmissions = class {
  #indices;
  #ids;
  #ticks;
  constructor(group) {
    this.#indices = new Map(group.players.map((id, index) => [id, index]));
    this.#ids = [...group.players];
    this.#ticks = group.players.map(() => 0);
  }
  get size() {
    return this.#ids.length;
  }
  indexOf(id) {
    return this.#indices.get(id);
  }
  playerAt(index) {
    return this.#ids[index];
  }
  startOf(id) {
    return this.#ticks[this.indexOf(id)];
  }
  snapshot(group) {
    return this.#ids.slice(group.players.length).map((id) => [id, this.startOf(id)]);
  }
  wouldDiscard(group, stopTick) {
    return this.#ticks.slice(group.players.length).some((tick) => tick >= stopTick);
  }
  authorize(group, maximum, playerId, tick, earliest) {
    RegionSyncCore.identifier(playerId);
    RegionSyncCore.integer(tick, "activation tick");
    const INDEX = this.#indices.get(playerId);
    if (this.#ticks[INDEX] === tick) {
      return false;
    }
    if (playerId === group.hostId || INDEX !== void 0 || this.#ids.length >= maximum) {
      throw new RangeError("Invalid or conflicting region admission");
    }
    RegionSyncCore.integer(tick, "activation tick", earliest);
    this.#indices.set(playerId, this.#ids.length);
    this.#ids.push(playerId);
    this.#ticks.push(tick);
    return true;
  }
};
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
    this.#limits = RegionSyncCore.limits(options);
    this.#group = RegionSyncCore.normalizeGroup(group, this.#limits.maxPlayers);
    this.#players = new RegionAdmissions(this.#group);
    this.#nextTick = RegionSyncCore.integer(tick, "tick");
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
      admissions: this.#players.snapshot(this.#group),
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
    RegionSyncCore.integer(nextTick, "recovery boundary");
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
    if (!Array.isArray(ADMISSIONS) || !Array.isArray(SEQUENCES) || !Array.isArray(RESERVED_THROUGH) || !Array.isArray(PENDING) || ADMISSIONS.length > LIMIT.maxPlayers - this.#players.size || SEQUENCES.length > LIMIT.maxPlayers || RESERVED_THROUGH.length !== (LIMIT.reservationWindowTicks ? SEQUENCES.length : 0) || PENDING.length > LIMIT.maxPendingCommands) {
      throw new TypeError("Invalid region recovery state");
    }
    for (const [ID, TICK] of ADMISSIONS) {
      this.#players.authorize(this.#group, LIMIT.maxPlayers, ID, TICK, 0);
    }
    for (const [ID, SEQUENCE] of SEQUENCES) {
      if (!this.isPlayerActive(ID) || this.#sequences.has(ID)) {
        throw new RangeError("Invalid recovery high-water player");
      }
      this.#sequences.set(ID, RegionSyncCore.integer(SEQUENCE, "recovery sequence"));
    }
    for (const [ID, TICK] of RESERVED_THROUGH) {
      if (!this.#sequences.has(ID) || this.#reservedThrough.has(ID)) {
        throw new RangeError("Invalid recovery reservation player");
      }
      this.#reservedThrough.set(ID, RegionSyncCore.integer(TICK, "recovery reservation"));
    }
    const PENDING_SEQUENCES = /* @__PURE__ */ new Map();
    for (const [TICK, PLAYER_ID, SEQUENCE, PAYLOAD] of PENDING) {
      const HIGH = this.#sequences.get(PLAYER_ID);
      RegionSyncCore.integer(TICK, "recovery pending tick", this.#pending.at(-1)?.tick ?? this.#nextTick);
      if (HIGH === void 0 || TICK - this.#nextTick >= LIMIT.maxBufferedTicks || LIMIT.reservationWindowTicks && TICK > this.#reservedThrough.get(PLAYER_ID) || !Array.isArray(PAYLOAD) || PAYLOAD.length > LIMIT.maxPayloadBytes) {
        throw new RangeError("Invalid region recovery pending command");
      }
      RegionSyncCore.integer(SEQUENCE, "pending sequence", (PENDING_SEQUENCES.get(PLAYER_ID) ?? -1) + 1, HIGH);
      PENDING_SEQUENCES.set(PLAYER_ID, SEQUENCE);
      this.#pending.push({
        tick: TICK,
        playerId: PLAYER_ID,
        sequence: SEQUENCE,
        payload: Uint8Array.from(PAYLOAD, (byte) => RegionSyncCore.integer(byte, "pending byte", 0, 255))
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
    return this.#players.authorize(this.#group, this.#limits.maxPlayers, playerId, tick, this.#nextTick);
  }
  isPlayerActive(playerId, tick = this.#nextTick) {
    const START = this.#players.startOf(playerId);
    return START !== void 0 && START <= tick;
  }
  playerIndex(playerId) {
    return this.#players.indexOf(playerId);
  }
  playerIdAt(index) {
    return this.#players.playerAt(index);
  }
  // Sender identity comes from the transport. Rejection does not consume sequence.
  submit(senderId, sequence, payload, earliestTick = this.#nextTick) {
    if (!this.isPlayerActive(senderId)) {
      return false;
    }
    RegionSyncCore.integer(sequence, "sequence");
    if (sequence <= (this.#sequences.get(senderId) ?? -1)) {
      return false;
    }
    RegionSyncCore.integer(earliestTick, "earliest execute tick", this.#nextTick);
    const TICK = Math.max(
      RegionSyncCore.integer(this.#nextTick + this.#limits.inputDelayTicks, "execute tick"),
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
      payload: RegionSyncCore.copyPayload(payload, this.#limits.maxPayloadBytes)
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
    RegionSyncCore.integer(sequence, "sequence");
    RegionSyncCore.integer(executeTick, "execute tick");
    RegionSyncCore.validatePayload(payload, this.#limits.maxPayloadBytes);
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
    RegionSyncCore.integer(tick, "stop tick", this.#nextTick);
    if (this.#players.wouldDiscard(this.#group, tick)) {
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
    RegionSyncCore.integer(toTick, "seal tick", this.#nextTick + 1);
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
    this.#limits = RegionSyncCore.limits(options);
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
        maxSteps: RegionSyncCore.integer(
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
        reserveTicks: RegionSyncCore.integer(
          RESERVE ?? 1,
          "playout reserveTicks",
          0,
          this.#limits.maxBufferedTicks - 1
        )
      };
      if (MAX_RESERVE !== void 0) {
        const BASE_RESERVE = this.#playout.reserveTicks;
        const CAP = RegionSyncCore.integer(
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
    this.#group = RegionSyncCore.normalizeGroup(group, this.#limits.maxPlayers);
    this.#players = new RegionAdmissions(this.#group);
    this.#tick = RegionSyncCore.integer(tick, "tick");
    if (!Array.isArray(admissions) || admissions.length > this.#limits.maxPlayers - this.#players.size || typeof allowPartialFirstBatch !== "boolean") {
      throw new TypeError("Invalid region snapshot options");
    }
    for (const { playerId: PLAYER_ID, tick: ACTIVATION_TICK } of admissions) {
      this.#players.authorize(this.#group, this.#limits.maxPlayers, PLAYER_ID, ACTIVATION_TICK, 0);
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
    RegionSyncCore.integer(tick, "stop tick", this.#sealedThrough);
    if (this.#players.wouldDiscard(this.#group, tick)) {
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
    return this.#players.authorize(this.#group, this.#limits.maxPlayers, playerId, tick, this.#sealedThrough);
  }
  isPlayerActive(playerId, tick = this.#tick) {
    const START = this.#players.startOf(playerId);
    return START !== void 0 && START <= tick;
  }
  playerIndex(playerId) {
    return this.#players.indexOf(playerId);
  }
  playerIdAt(index) {
    return this.#players.playerAt(index);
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
    RegionSyncCore.integer(packet.fromTick, "from tick");
    RegionSyncCore.integer(packet.toTick, "to tick", packet.fromTick + 1);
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
      const TICK = RegionSyncCore.integer(COMMAND.tick, "command tick", lastTick, packet.toTick - 1);
      const PLAYER = COMMAND.playerId;
      const SEQUENCE = RegionSyncCore.integer(COMMAND.sequence, "sequence");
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
          payload: RegionSyncCore.copyPayload(COMMAND.payload, this.#limits.maxPayloadBytes)
        });
        acceptedCount++;
      } else {
        RegionSyncCore.validatePayload(COMMAND.payload, this.#limits.maxPayloadBytes);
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
    RegionSyncCore.integer(targetTick, "target tick", this.#tick);
    RegionSyncCore.integer(maxSteps, "max steps", 1, this.#limits.maxBufferedTicks);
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
function createRegionTransition(options, ...args) {
  return new RegionTransition().open(options, ...args);
}
var RegionTransition = class {
  #id;
  #tick;
  #sourceGroups;
  #targetGroups;
  #reporters;
  #targetSources;
  #confirmed;
  #ready;
  #required;
  #status;
  open({ id, tick, sources, targets }) {
    const OWNER = this;
    this.#id = id;
    this.#tick = tick;
    RegionSyncCore.identifier(this.#id);
    RegionSyncCore.integer(this.#tick, "transition tick");
    if (!Array.isArray(sources) || !Array.isArray(targets) || !sources.length || !targets.length) {
      throw new TypeError("A region transition needs source and target groups");
    }
    this.#sourceGroups = RegionSyncCore.groupMap(sources);
    this.#targetGroups = RegionSyncCore.groupMap(targets);
    const MAX_EPOCH2 = Math.max(...[...this.#sourceGroups.values()].map((group) => group.epoch));
    this.#reporters = /* @__PURE__ */ new Map();
    this.#targetSources = /* @__PURE__ */ new Map();
    this.#confirmed = /* @__PURE__ */ new Set();
    this.#ready = /* @__PURE__ */ new Map();
    this.#required = /* @__PURE__ */ new Map();
    this.#status = "preparing";
    for (const ENTRY of sources) {
      const GROUP = this.#sourceGroups.get(ENTRY.group.id);
      const REPORTER = ENTRY.reporterId ?? (GROUP.hostKind === "server" ? GROUP.players[0] : GROUP.hostId);
      if (!GROUP.players.includes(REPORTER)) {
        throw new Error("Invalid source reporter");
      }
      this.#reporters.set(GROUP.id, REPORTER);
    }
    for (const ENTRY of targets) {
      const GROUP = this.#targetGroups.get(ENTRY.group.id);
      if (GROUP.epoch <= MAX_EPOCH2 || !Array.isArray(ENTRY.sourceIds) || new Set(ENTRY.sourceIds).size !== ENTRY.sourceIds.length || ENTRY.sourceIds.some((sourceId) => !this.#sourceGroups.has(sourceId))) {
        throw new Error("Invalid target epoch or source dependencies");
      }
      for (const SOURCE of this.#sourceGroups.values()) {
        if (SOURCE.players.some((player) => GROUP.players.includes(player)) && !ENTRY.sourceIds.includes(SOURCE.id)) {
          throw new Error("Target omitted its player source");
        }
      }
      this.#targetSources.set(GROUP.id, Object.freeze([...ENTRY.sourceIds].sort()));
      const PLAYERS = ENTRY.readyPlayers ?? GROUP.players;
      if (!Array.isArray(PLAYERS) || !PLAYERS.length || new Set(PLAYERS).size !== PLAYERS.length || PLAYERS.some((player) => !GROUP.players.includes(player)) || GROUP.hostKind !== "server" && !PLAYERS.includes(GROUP.hostId)) {
        throw new Error("Invalid target ready roster");
      }
      this.#required.set(GROUP.id, new Set(PLAYERS));
      this.#ready.set(GROUP.id, /* @__PURE__ */ new Set());
    }
    return Object.freeze({
      id: this.#id,
      tick: this.#tick,
      get status() {
        return OWNER.#status;
      },
      get sourcesReady() {
        return OWNER.#confirmed.size === OWNER.#sourceGroups.size;
      },
      confirmSource: this.#confirmSource,
      requiresSnapshot: this.#requiresSnapshot,
      // The game provides boundary state (local reference or received snapshot).
      // compose is synchronous and must not mutate the source states.
      stage: this.#stage,
      ready: this.#readyAction,
      commit: this.#commit,
      abort: this.#abort
    });
  }
  #getTarget(targetId) {
    const GROUP = this.#targetGroups.get(targetId);
    if (!GROUP) {
      throw new Error("Unknown transition target");
    }
    return GROUP;
  }
  #assertPreparing() {
    if (this.#status !== "preparing") {
      throw new Error("Transition already resolved");
    }
  }
  #confirmSource = (sourceId, reporterId, boundaryTick) => {
    this.#assertPreparing();
    if (this.#reporters.get(sourceId) !== reporterId || boundaryTick !== this.#tick || !this.#sourceGroups.has(sourceId)) {
      throw new Error("Invalid source boundary acknowledgement");
    }
    this.#confirmed.add(sourceId);
  };
  #requiresSnapshot = (targetId) => {
    const GROUP = this.#getTarget(targetId);
    const IDS = this.#targetSources.get(targetId);
    return IDS.length !== 1 || GROUP.players.some((player) => !this.#sourceGroups.get(IDS[0]).players.includes(player));
  };
  #stage = (targetId, playerId, sourceStates, compose) => {
    this.#assertPreparing();
    const GROUP = this.#getTarget(targetId);
    const IDS = this.#targetSources.get(targetId);
    if (this.#confirmed.size !== this.#sourceGroups.size || !GROUP.players.includes(playerId) || !Array.isArray(sourceStates) || sourceStates.length !== IDS.length || typeof compose !== "function") {
      throw new Error("Region sources are not ready");
    }
    const BY_ID = /* @__PURE__ */ new Map();
    for (const RECORD of sourceStates) {
      const SOURCE = this.#sourceGroups.get(RECORD.groupId);
      if (!IDS.includes(RECORD.groupId) || !SOURCE || RECORD.epoch !== SOURCE.epoch || RECORD.tick !== this.#tick || BY_ID.has(RECORD.groupId) || !Object.hasOwn(RECORD, "state")) {
        throw new Error("Invalid source state at transition boundary");
      }
      BY_ID.set(RECORD.groupId, RECORD);
    }
    return compose({
      tick: this.#tick,
      target: GROUP,
      sources: IDS.map((sourceId) => BY_ID.get(sourceId))
    });
  };
  #readyAction = (targetId, playerId, boundaryTick) => {
    this.#assertPreparing();
    const GROUP = this.#getTarget(targetId);
    if (this.#confirmed.size !== this.#sourceGroups.size || !this.#required.get(GROUP.id).has(playerId) || boundaryTick !== this.#tick) {
      throw new Error("Invalid target readiness");
    }
    this.#ready.get(targetId).add(playerId);
  };
  #commit = () => {
    this.#assertPreparing();
    if (this.#confirmed.size !== this.#sourceGroups.size || [...this.#targetGroups.values()].some(
      (group) => this.#ready.get(group.id).size !== this.#required.get(group.id).size
    )) {
      throw new Error("Transition is not ready");
    }
    this.#status = "committed";
    return Object.freeze([...this.#targetGroups.values()]);
  };
  #abort = () => {
    this.#assertPreparing();
    this.#status = "aborted";
  };
};

// modules/deterministic/value-codec.js
var ValueCodecRules = class {
  static typedKindOf(value) {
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
  /**
   * 메모리 표현을 그대로 쓸 수 있는지 봅니다. 정수는 항상, 실수는 모두 유한하고 -0이 없을 때만(-0은 0으로 써야 함).
   * 유한하지 않은 값은 false를 돌려 요소별 경로가 같은 오류를 내게 합니다.
   */
  static bulkTyped(value, kind) {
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
};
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
function createValueCodec(...args) {
  return new ValueCodec().open(...args);
}
var ValueCodec = class {
  #format;
  #maxBytes;
  #maxDepth;
  #maxEntries;
  #omitUndefined;
  #encoder;
  #decoder;
  #textScratch;
  #scratch;
  #encoding;
  #stringCache;
  #cachedStringBytes;
  open({
    format = "binary",
    maxBytes = 16 * 1024 * 1024,
    maxDepth = 128,
    maxEntries = 1e6,
    omitUndefined = false
  } = {}) {
    this.#format = format;
    this.#maxBytes = maxBytes;
    this.#maxDepth = maxDepth;
    this.#maxEntries = maxEntries;
    this.#omitUndefined = omitUndefined;
    if (!["binary", "json"].includes(this.#format)) {
      throw new TypeError("Unknown codec format");
    }
    if (typeof this.#omitUndefined !== "boolean") {
      throw new TypeError("omitUndefined must be boolean");
    }
    for (const LIMIT of [this.#maxBytes, this.#maxDepth, this.#maxEntries]) {
      if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
        throw new RangeError("Invalid codec limit");
      }
    }
    this.#encoder = new TextEncoder();
    this.#decoder = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true
    });
    this.#textScratch = new Uint8Array(0);
    this.#scratch = null;
    this.#encoding = false;
    this.#stringCache = /* @__PURE__ */ new Map();
    this.#cachedStringBytes = 0;
    return Object.freeze({
      format: this.#format,
      encode: this.#encode,
      encodeInto: this.#encodeInto,
      decode: this.#decode
    });
  }
  #keysOf(value) {
    const KEYS = Object.keys(value);
    if (this.#omitUndefined) {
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
  #decodeText(bytes) {
    if (typeof SharedArrayBuffer !== "function" || !(bytes.buffer instanceof SharedArrayBuffer)) {
      return this.#decoder.decode(bytes);
    }
    if (bytes.byteLength > SCRATCH_LIMIT) {
      return this.#decoder.decode(bytes.slice());
    }
    if (this.#textScratch.length < bytes.byteLength) {
      this.#textScratch = new Uint8Array(
        Math.min(SCRATCH_LIMIT, Math.max(bytes.byteLength, this.#textScratch.length * 2))
      );
    }
    this.#textScratch.set(bytes);
    return this.#decoder.decode(this.#textScratch.subarray(0, bytes.byteLength));
  }
  #normalize(value, depth = 0, seen = /* @__PURE__ */ new Set(), budget = {
    count: 0
  }) {
    if (depth > this.#maxDepth || ++budget.count > this.#maxEntries) {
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
      if (this.#decoder.decode(this.#encoder.encode(value)) !== value) {
        throw new TypeError("Invalid Unicode string");
      }
      return value;
    }
    if (!value || typeof value !== "object" || seen.has(value)) {
      throw new TypeError("Unsupported or cyclic value");
    }
    seen.add(value);
    let result;
    if (value instanceof Uint8Array || ValueCodecRules.typedKindOf(value) >= 0) {
      if (this.#format === "json") {
        throw new TypeError("JSON codec does not support byte values");
      }
      result = value;
    } else if (Array.isArray(value)) {
      result = Array.from(value, (item) => this.#normalize(item, depth + 1, seen, budget));
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError("Plain records required");
      }
      result = {};
      for (const KEY of this.#keysOf(value)) {
        this.#normalize(KEY, depth + 1, seen, budget);
        Object.defineProperty(result, KEY, {
          value: this.#normalize(value[KEY], depth + 1, seen, budget),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
    }
    seen.delete(value);
    return result;
  }
  #stringBytes(value) {
    let data = this.#stringCache.get(value);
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
    data = this.#encoder.encode(value);
    if (data.length <= 256 && this.#stringCache.size < 1024 && this.#cachedStringBytes + data.length <= 131072) {
      this.#stringCache.set(value, data);
      this.#cachedStringBytes += data.length;
    }
    return data;
  }
  #encode = (value) => {
    return this.#encodeTo(value, null);
  };
  #encodeInto = (value, out) => {
    if (!out || typeof out.reserve !== "function") {
      throw new TypeError("encodeInto requires a ByteBuffer");
    }
    if (this.#format === "json") {
      return out.write(this.#encodeTo(value, null));
    }
    return this.#encodeTo(value, out);
  };
  #encodeTo = (value, out) => {
    const OWNER = this;
    const OUT = out;
    if (this.#format === "json") {
      const BYTES2 = this.#encoder.encode(JSON.stringify(this.#normalize(value)));
      if (BYTES2.length > this.#maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      return BYTES2;
    }
    const NESTED = OUT ? true : this.#encoding;
    if (!OUT) {
      this.#encoding = true;
    }
    let bytes = OUT ? OUT.bytes : !NESTED && this.#scratch ? this.#scratch : new Uint8Array(Math.min(1024, this.#maxBytes));
    const START = OUT ? OUT.length : 0;
    let offset = START;
    let view = new DataView(bytes.buffer);
    let entries = 0;
    const SEEN = /* @__PURE__ */ new Set(), STRINGS = /* @__PURE__ */ new Map();
    function reserve(size) {
      if (offset - START + size > OWNER.#maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      if (offset + size > bytes.length) {
        const GROWN = Math.max(offset + size, bytes.length * 2);
        const NEXT = new Uint8Array(OUT ? GROWN : Math.min(OWNER.#maxBytes, GROWN));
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
      if (depth > OWNER.#maxDepth || ++entries > OWNER.#maxEntries) {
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
          raw(OWNER.#stringBytes(v));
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
        const KIND = ValueCodecRules.typedKindOf(v);
        if (KIND >= 0) {
          const [, , SET, SIZE] = TYPED_KINDS[KIND];
          byte(10);
          byte(KIND);
          length(v.length);
          reserve(v.length * SIZE);
          if (LITTLE_ENDIAN && ValueCodecRules.bulkTyped(v, KIND)) {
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
          const KEYS = OWNER.#keysOf(v);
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
        this.#scratch = bytes.length <= SCRATCH_LIMIT ? bytes : null;
        this.#encoding = false;
      }
    }
  };
  #decode = (input) => {
    const OWNER = this;
    const BYTES2 = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
    if (!BYTES2 || BYTES2.length > this.#maxBytes) {
      throw new RangeError("Invalid codec bytes");
    }
    let result;
    if (this.#format === "json") {
      result = this.#normalize(JSON.parse(this.#decodeText(BYTES2)));
    } else {
      let need = function(n) {
        if (n > BYTES2.length - offset) {
          throw new RangeError("Truncated codec bytes");
        }
      }, byte = function() {
        need(1);
        return BYTES2[offset++];
      }, length = function() {
        need(4);
        const N = VIEW.getUint32(offset, true);
        offset += 4;
        return N;
      }, raw = function() {
        const N = length();
        need(N);
        const DATA = BYTES2.subarray(offset, offset + N);
        offset += N;
        return DATA;
      }, read = function(depth = 0) {
        if (depth > OWNER.#maxDepth || ++entries > OWNER.#maxEntries) {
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
          const VALUE = OWNER.#decodeText(raw());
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
          const [TYPE2, GET, , SIZE] = TYPED_KINDS[KIND];
          const COUNT = length();
          need(COUNT * SIZE);
          if (LITTLE_ENDIAN) {
            const START = BYTES2.byteOffset + offset;
            const ARRAY2 = new TYPE2(BYTES2.buffer.slice(START, START + COUNT * SIZE));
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
          const ARRAY = new TYPE2(COUNT);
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
        if (N > OWNER.#maxEntries - entries) {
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
      const VIEW = new DataView(BYTES2.buffer, BYTES2.byteOffset, BYTES2.byteLength);
      if (byte() !== 82 || byte() !== 86 || byte() !== 1) {
        throw new TypeError("Invalid codec header");
      }
      result = read();
      if (offset !== BYTES2.length) {
        throw new TypeError("Trailing codec bytes");
      }
    }
    if (this.#format === "json") {
      const CANONICAL = this.#encode(result);
      if (CANONICAL.length !== BYTES2.length || CANONICAL.some((v, i) => v !== BYTES2[i])) {
        throw new TypeError("Noncanonical codec bytes");
      }
    }
    return result;
  };
};
var BINARY_CODEC = createValueCodec();
var JSON_CODEC = createValueCodec({
  format: "json"
});

// modules/region-sync/input-link.js
var InputLink = class {
  static validTick(tick) {
    return Number.isSafeInteger(tick) && tick >= 0;
  }
  static transportCheck(transport) {
    if (typeof transport?.send !== "function" || typeof transport?.subscribe !== "function") {
      throw new TypeError("Region input needs a reliable ordered transport");
    }
  }
  static report(callback, error, playerId) {
    try {
      callback(error, playerId);
    } catch {
    }
  }
};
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
function createWire(session, maxPacketBytes, ...args) {
  return new RegionWire().open(session, maxPacketBytes, ...args);
}
var RegionWire = class {
  #session;
  #limits;
  #codec;
  #group;
  #header;
  open(session, maxPacketBytes) {
    this.#session = session;
    this.#limits = this.#session.limits;
    if (!Number.isSafeInteger(maxPacketBytes) || maxPacketBytes > 16 * 1024 * 1024 || maxPacketBytes < 1024 + this.#limits.maxPendingCommands * (this.#limits.maxPayloadBytes + 64)) {
      throw new RangeError("Region wire capacity must fit a full sealed command batch");
    }
    this.#codec = createValueCodec({
      maxBytes: maxPacketBytes,
      maxDepth: 8,
      maxEntries: this.#limits.maxPendingCommands * 16 + 64
    });
    this.#group = this.#session.group;
    this.#header = [REGION_SYNC_VERSION, this.#group.id, this.#group.epoch];
    this.#codec.encode(this.#header);
    return {
      input: this.#input,
      readInput: this.#readInput,
      batch: this.#batch,
      reservation: this.#reservation,
      readServer: this.#readServer
    };
  }
  #unpack(data, length, alternateLength) {
    const FRAME = this.#codec.decode(data);
    if (!Array.isArray(FRAME) || FRAME.length !== length && FRAME.length !== alternateLength) {
      throw new TypeError("Invalid region wire frame");
    }
    if (FRAME[1] !== this.#group.id || FRAME[2] !== this.#group.epoch) {
      return null;
    }
    if (FRAME[0] !== REGION_SYNC_VERSION) {
      throw new Error("Region wire version mismatch");
    }
    return FRAME;
  }
  #input = (sequence, payload, executeTick) => {
    if (!Number.isSafeInteger(sequence) || sequence < 0 || !(payload instanceof Uint8Array) || payload.length > this.#limits.maxPayloadBytes || executeTick !== void 0 && !InputLink.validTick(executeTick)) {
      throw new TypeError("Invalid region input");
    }
    return this.#codec.encode(
      executeTick === void 0 ? [...this.#header, sequence, payload] : [...this.#header, sequence, payload, executeTick]
    );
  };
  #readInput = (data) => {
    const FRAME = this.#unpack(data, 5, 6);
    return FRAME && {
      version: FRAME[0],
      groupId: FRAME[1],
      epoch: FRAME[2],
      sequence: FRAME[3],
      payload: FRAME[4],
      ...FRAME.length === 6 ? { executeTick: FRAME[5] } : {}
    };
  };
  #batch = (packet) => {
    return this.#codec.encode([
      ...this.#header,
      packet.fromTick,
      packet.toTick,
      packet.commands.map((command) => [
        command.tick,
        this.#session.playerIndex(command.playerId),
        command.sequence,
        command.payload
      ])
    ]);
  };
  #reservation = (sequence, tick, status) => {
    return this.#codec.encode([...this.#header, "reservation", sequence, tick, status]);
  };
  #readServer = (data) => {
    const FRAME = this.#unpack(data, 6, 7);
    if (!FRAME) {
      return null;
    }
    if (FRAME.length === 7) {
      if (FRAME[3] !== "reservation" || !InputLink.validTick(FRAME[4]) || !InputLink.validTick(FRAME[5]) || !RESERVATION_STATUS.has(FRAME[6])) {
        throw new TypeError("Invalid region reservation receipt");
      }
      return { receipt: { sequence: FRAME[4], tick: FRAME[5], status: FRAME[6] } };
    }
    if (!Array.isArray(FRAME[5]) || FRAME[5].length > this.#limits.maxPendingCommands) {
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
        const PLAYER_ID = this.#session.playerIdAt(row[1]);
        if (PLAYER_ID === void 0) {
          throw new TypeError("Unknown region wire player index");
        }
        return { tick: row[0], playerId: PLAYER_ID, sequence: row[2], payload: row[3] };
      })
    };
  };
};
function createRegionInputRelay(...args) {
  return new RegionInputRelay().open(...args);
}
var RegionInputRelay = class {
  #host;
  #onPeerError;
  #onReservedCommand;
  #wire;
  #links;
  #closed;
  open({ host, maxPacketBytes = 1024 * 1024, onPeerError = () => {
  }, onReservedCommand } = {}) {
    const OWNER = this;
    this.#host = host;
    this.#onPeerError = onPeerError;
    this.#onReservedCommand = onReservedCommand;
    if (!(this.#host instanceof RegionInputHost) || typeof this.#onPeerError !== "function" || this.#onReservedCommand !== void 0 && typeof this.#onReservedCommand !== "function") {
      throw new TypeError("Region input host required");
    }
    this.#wire = createWire(this.#host, maxPacketBytes);
    this.#links = /* @__PURE__ */ new Map();
    this.#closed = false;
    return Object.freeze({
      get size() {
        return OWNER.#links.size;
      },
      attach: this.#attach,
      publish: this.#publish,
      close: this.#close
    });
  }
  #detach(playerId, link) {
    if (this.#links.get(playerId) !== link) {
      return false;
    }
    this.#links.delete(playerId);
    link.unsubscribe?.();
    return true;
  }
  #fail(playerId, link, error) {
    this.#detach(playerId, link);
    InputLink.report(this.#onPeerError, error, playerId);
  }
  #attach = (playerId, transport) => {
    InputLink.transportCheck(transport);
    if (this.#closed || !this.#host.isPlayerActive(playerId) || playerId === this.#host.group.hostId || this.#links.has(playerId)) {
      throw new Error("Invalid or duplicate region input link");
    }
    const LINK = { transport, unsubscribe: null };
    this.#links.set(playerId, LINK);
    try {
      LINK.unsubscribe = transport.subscribe((data) => {
        if (this.#links.get(playerId) !== LINK) {
          return;
        }
        try {
          const PACKET = this.#wire.readInput(data);
          if (PACKET && Object.hasOwn(PACKET, "executeTick")) {
            let accepted;
            const CAPTURE = this.#onReservedCommand ? (command) => accepted = command : void 0;
            const STATUS = this.#host.receiveReservation(playerId, PACKET, CAPTURE);
            let sent = true;
            try {
              if (accepted) {
                (0, this.#onReservedCommand)(accepted);
              }
            } finally {
              if (STATUS !== null) {
                sent = transport.send(
                  this.#wire.reservation(PACKET.sequence, PACKET.executeTick, STATUS)
                ) !== false;
              }
            }
            if (!sent) {
              throw new Error("Region reservation receipt unavailable");
            }
          } else if (PACKET) {
            if (this.#host.limits.reservationWindowTicks) {
              throw new Error("Region reservation tick required");
            }
            this.#host.receiveInput(playerId, PACKET);
          }
        } catch (error) {
          this.#fail(playerId, LINK, error);
        }
      });
      if (this.#links.get(playerId) !== LINK) {
        LINK.unsubscribe();
      }
    } catch (error) {
      this.#links.delete(playerId);
      throw error;
    }
    return () => this.#detach(playerId, LINK);
  };
  #publish = (toTick, { broadcast = true } = {}) => {
    if (this.#closed) {
      throw new Error("Region relay closed");
    }
    const PACKET = this.#host.seal(toTick);
    const DATA = this.#wire.batch(PACKET);
    const FAILED_PLAYERS = [];
    if (broadcast) {
      for (const [PLAYER, LINK] of this.#links) {
        try {
          if (LINK.transport.send(DATA) === false) {
            throw new Error("Region input send unavailable");
          }
        } catch (error) {
          FAILED_PLAYERS.push(PLAYER);
          this.#fail(PLAYER, LINK, error);
        }
      }
    }
    return { packet: PACKET, bytes: DATA, failedPlayers: FAILED_PLAYERS };
  };
  #close = () => {
    this.#closed = true;
    for (const [PLAYER, LINK] of this.#links) {
      this.#detach(PLAYER, LINK);
    }
  };
};
function createRegionInputClient(...args) {
  return new RegionInputClient().open(...args);
}
var RegionInputClient = class {
  #replica;
  #localPlayerId;
  #transport;
  #wire;
  #closed;
  #failed;
  #unsubscribe;
  open({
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
    const OWNER = this;
    this.#replica = replica;
    this.#localPlayerId = localPlayerId;
    this.#transport = transport;
    if (!(this.#replica instanceof RegionInputReplica) || typeof this.#localPlayerId !== "string" || !this.#localPlayerId.length || this.#localPlayerId.length > 128 || typeof observer !== "boolean" || !observer && !this.#replica.isPlayerActive(this.#localPlayerId) || this.#replica.group.hostId === this.#localPlayerId || typeof onError !== "function" || typeof onReservation !== "function") {
      throw new TypeError("Region input replica or local player");
    }
    InputLink.transportCheck(this.#transport);
    this.#wire = createWire(this.#replica, maxPacketBytes);
    this.#closed = false;
    this.#failed = false;
    this.#unsubscribe = this.#transport.subscribe((data) => {
      if (this.#closed || this.#failed) {
        return;
      }
      try {
        const PACKET = this.#wire.readServer(data);
        if (PACKET?.receipt) {
          if (!this.#replica.limits.reservationWindowTicks) {
            throw new Error("Unexpected reservation receipt");
          }
          onReservation(PACKET.receipt);
        } else if (PACKET) {
          this.#replica.receive(this.#replica.group.hostId, PACKET);
        }
      } catch (error) {
        this.#failed = true;
        InputLink.report(onError, error, this.#localPlayerId);
      }
    });
    return Object.freeze({
      get failed() {
        return OWNER.#failed;
      },
      submit: this.#submit,
      close: this.#close
    });
  }
  #submit = (sequence, payload, executeTick) => {
    const RESERVED = Boolean(this.#replica.limits.reservationWindowTicks);
    if (executeTick !== void 0 !== RESERVED) {
      throw new TypeError("Region reservation setting and tick must match");
    }
    if (this.#closed || this.#failed || !this.#replica.isPlayerActive(this.#localPlayerId)) {
      return false;
    }
    return this.#transport.send(this.#wire.input(sequence, payload, executeTick)) !== false;
  };
  #close = () => {
    if (!this.#closed) {
      this.#closed = true;
      this.#unsubscribe();
    }
  };
};

// modules/region-sync/recovery.js
function createSingleRegionRecovery(options, ...args) {
  return new SingleRegionRecovery().open(options, ...args);
}
var SingleRegionRecovery = class {
  #timeoutMs;
  #onTimeout;
  #schedule;
  #cancel;
  #used;
  #pending;
  #timer;
  open({ timeoutMs, onTimeout, schedule = setTimeout, cancel = clearTimeout }) {
    const OWNER = this;
    this.#timeoutMs = timeoutMs;
    this.#onTimeout = onTimeout;
    this.#schedule = schedule;
    this.#cancel = cancel;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs <= 0 || typeof this.#onTimeout !== "function") {
      throw new TypeError("Invalid region recovery policy");
    }
    this.#used = false;
    this.#pending = false;
    return Object.freeze({
      get pending() {
        return OWNER.#pending;
      },
      begin: this.#begin,
      finish: this.#finish
    });
  }
  #finish = () => {
    if (!this.#pending) {
      return;
    }
    this.#pending = false;
    (0, this.#cancel)(this.#timer);
    this.#timer = void 0;
  };
  #begin = () => {
    if (this.#used) {
      return false;
    }
    this.#used = true;
    this.#pending = true;
    this.#timer = (0, this.#schedule)(() => {
      if (!this.#pending) {
        return;
      }
      this.#pending = false;
      this.#timer = void 0;
      (0, this.#onTimeout)();
    }, this.#timeoutMs);
    return true;
  };
};

// modules/region-sync/catch-up-progress.js
var CatchUpProgress = class {
  /**
   * Measure replay of a fixed, already sealed tick range. All three values are
   * next-to-execute tick boundaries, not estimates of network or decode time.
   * Keep the original range while new live batches arrive.
   * @returns {{completedTicks: number, totalTicks: number, fraction: number} | null}
   */
  static getRegionCatchUpProgress({ startTick, appliedTick, targetTick }) {
    if (![startTick, appliedTick, targetTick].every((tick) => Number.isSafeInteger(tick) && tick >= 0) || targetTick <= startTick) {
      return null;
    }
    const TOTAL_TICKS = targetTick - startTick;
    const COMPLETED_TICKS = Math.max(0, Math.min(TOTAL_TICKS, appliedTick - startTick));
    return { completedTicks: COMPLETED_TICKS, totalTicks: TOTAL_TICKS, fraction: COMPLETED_TICKS / TOTAL_TICKS };
  }
};
var GET_REGION_CATCH_UP_PROGRESS = CatchUpProgress.getRegionCatchUpProgress;

// modules/region-sync/batch-journal.js
function createRegionBatchJournal(...args) {
  return new RegionBatchJournal().open(...args);
}
var RegionBatchJournal = class {
  #maxTicks;
  #maxPackets;
  #maxBytes;
  #groupId;
  #epoch;
  #entries;
  #throughTick;
  #retainedBytes;
  open({ group, maxTicks = 120, maxPackets = 120, maxBytes = 2 * 1024 * 1024 } = {}) {
    const OWNER = this;
    this.#maxTicks = maxTicks;
    this.#maxPackets = maxPackets;
    this.#maxBytes = maxBytes;
    if (typeof group?.id !== "string" || !group.id.length || !Number.isSafeInteger(group.epoch) || group.epoch < 0 || ![this.#maxTicks, this.#maxPackets, this.#maxBytes].every(
      (limit) => Number.isSafeInteger(limit) && limit > 0
    )) {
      throw new RangeError("Invalid region batch journal configuration");
    }
    const { id: GROUP_ID, epoch: EPOCH } = group;
    this.#groupId = GROUP_ID;
    this.#epoch = EPOCH;
    this.#entries = [];
    this.#throughTick = null;
    this.#retainedBytes = 0;
    return Object.freeze({
      get throughTick() {
        return OWNER.#throughTick;
      },
      get oldestTick() {
        return OWNER.#entries[0]?.fromTick ?? OWNER.#throughTick;
      },
      append: this.#append,
      readFrom: this.#readFrom
    });
  }
  #append = (packet, bytes) => {
    if (packet?.groupId !== this.#groupId || packet.epoch !== this.#epoch || !Number.isSafeInteger(packet.fromTick) || packet.fromTick < 0 || !Number.isSafeInteger(packet.toTick) || packet.toTick <= packet.fromTick || this.#throughTick !== null && packet.fromTick !== this.#throughTick) {
      throw new RangeError("Noncontiguous region batch journal append");
    }
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength) {
      throw new TypeError("Invalid region batch journal bytes");
    }
    const { fromTick: FROM_TICK, toTick: TO_TICK } = packet;
    this.#throughTick = TO_TICK;
    if (bytes.byteLength > this.#maxBytes || TO_TICK - FROM_TICK > this.#maxTicks) {
      this.#entries.length = 0;
      this.#retainedBytes = 0;
      return;
    }
    this.#entries.push({ fromTick: FROM_TICK, toTick: TO_TICK, bytes: Uint8Array.from(bytes) });
    this.#retainedBytes += bytes.byteLength;
    while (this.#entries.length > this.#maxPackets || this.#retainedBytes > this.#maxBytes || TO_TICK - this.#entries[0].fromTick > this.#maxTicks) {
      this.#retainedBytes -= this.#entries.shift().bytes.byteLength;
    }
  };
  #readFrom = (tick) => {
    if (!Number.isSafeInteger(tick) || tick < 0) {
      throw new RangeError("Invalid region replay tick");
    }
    if (tick === this.#throughTick) {
      return [];
    }
    const FIRST = this.#entries.findIndex((entry) => entry.fromTick <= tick && tick < entry.toTick);
    return FIRST === -1 ? null : this.#entries.slice(FIRST).map((entry) => Uint8Array.from(entry.bytes));
  };
};

// modules/region-sync/command-dispatch.js
function createRegionCommandDispatcher(...args) {
  return new RegionCommandDispatcher().open(...args);
}
var RegionCommandDispatcher = class {
  #dispatch;
  #now;
  #schedule;
  #cancel;
  #deadline;
  #mode;
  #maxWaitMs;
  #maxQueued;
  #sampleMs;
  #highRate;
  #lowRate;
  #highCPU;
  #lowCPU;
  #enterWindows;
  #exitWindows;
  #queue;
  #timer;
  #timerAt;
  #closed;
  #batching;
  #high;
  #low;
  #offered;
  #cost;
  #sampleAt;
  #firstAt;
  #maxWait;
  #flushes;
  #batched;
  open({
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
    this.#dispatch = dispatch;
    this.#now = now;
    this.#schedule = schedule;
    this.#cancel = cancel;
    this.#deadline = deadline;
    this.#mode = mode;
    this.#maxWaitMs = maxWaitMs;
    this.#maxQueued = maxQueued;
    this.#sampleMs = sampleMs;
    this.#highRate = highRate;
    this.#lowRate = lowRate;
    this.#highCPU = highCPU;
    this.#lowCPU = lowCPU;
    this.#enterWindows = enterWindows;
    this.#exitWindows = exitWindows;
    if (typeof this.#dispatch !== "function" || !["adaptive", "immediate", "batch"].includes(this.#mode) || !Number.isFinite(this.#maxWaitMs) || this.#maxWaitMs < 0 || !Number.isInteger(this.#maxQueued) || this.#maxQueued < 1 || !Number.isFinite(this.#sampleMs) || this.#sampleMs <= 0 || this.#highRate <= this.#lowRate || this.#highCPU <= this.#lowCPU || !Number.isInteger(this.#enterWindows) || this.#enterWindows < 1 || !Number.isInteger(this.#exitWindows) || this.#exitWindows < 1) {
      throw new RangeError("Invalid adaptive command dispatch options");
    }
    this.#queue = [];
    this.#timer = null;
    this.#timerAt = Infinity;
    this.#closed = false;
    this.#batching = this.#mode === "batch";
    this.#high = 0;
    this.#low = 0;
    this.#offered = 0;
    this.#cost = 0;
    this.#sampleAt = (0, this.#now)();
    this.#firstAt = 0;
    this.#maxWait = 0;
    this.#flushes = 0;
    this.#batched = 0;
    return Object.freeze({
      enqueue: this.#enqueue,
      flush: this.#flush,
      sample: this.#sampleAction,
      snapshot: this.#snapshot,
      close: this.#close
    });
  }
  #sample(at) {
    const ELAPSED = at - this.#sampleAt;
    if (this.#mode !== "adaptive" || ELAPSED < this.#sampleMs) {
      return;
    }
    const RATE = this.#offered * 1e3 / ELAPSED;
    const CPU = this.#cost / ELAPSED;
    this.#high = RATE >= this.#highRate || CPU >= this.#highCPU ? this.#high + 1 : 0;
    this.#low = RATE <= this.#lowRate && CPU <= this.#lowCPU ? this.#low + 1 : 0;
    if (this.#batching && (this.#low >= this.#exitWindows || ELAPSED >= this.#sampleMs * (this.#exitWindows + 1))) {
      this.#batching = false;
    }
    if (!this.#batching && this.#high >= this.#enterWindows) {
      this.#batching = true;
    }
    this.#offered = 0;
    this.#cost = 0;
    this.#sampleAt = at;
  }
  #flush = () => {
    if (this.#timer !== null) {
      (0, this.#cancel)(this.#timer);
    }
    this.#timer = null;
    this.#timerAt = Infinity;
    if (this.#closed || !this.#queue.length) {
      return;
    }
    const ENTRIES = this.#queue;
    this.#queue = [];
    const AT = (0, this.#now)();
    this.#maxWait = Math.max(this.#maxWait, AT - this.#firstAt);
    this.#flushes++;
    if (ENTRIES.length > 1) {
      this.#batched += ENTRIES.length;
    }
    (0, this.#dispatch)(ENTRIES, AT);
    this.#cost += Math.max(0, (0, this.#now)() - AT);
  };
  #enqueue = (input, recipients = 1) => {
    if (this.#closed) {
      return false;
    }
    const AT = (0, this.#now)();
    this.#sample(AT);
    this.#offered += Math.max(0, recipients);
    if (!this.#queue.length) {
      this.#firstAt = AT;
    }
    this.#queue.push(input);
    const WAKE = Math.min(this.#firstAt + this.#maxWaitMs, (0, this.#deadline)(AT));
    if (!this.#batching || this.#queue.length >= this.#maxQueued || WAKE <= AT) {
      this.#flush();
    } else if (WAKE < this.#timerAt) {
      if (this.#timer !== null) {
        (0, this.#cancel)(this.#timer);
      }
      this.#timerAt = WAKE;
      this.#timer = (0, this.#schedule)(this.#flush, WAKE - AT);
    }
    return true;
  };
  #sampleAction = (at = (0, this.#now)()) => {
    this.#sample(at);
  };
  #snapshot = () => {
    return {
      batching: this.#batching,
      queued: this.#queue.length,
      maxWaitMs: this.#maxWait,
      flushes: this.#flushes,
      batched: this.#batched
    };
  };
  #close = () => {
    this.#closed = true;
    if (this.#timer !== null) {
      (0, this.#cancel)(this.#timer);
    }
    this.#timer = null;
    this.#timerAt = Infinity;
    this.#queue = [];
  };
};

// modules/region-sync/command-stream.js
var CommandStream = class _CommandStream {
  static unsigned(value, max) {
    if (!Number.isInteger(value) || value < 0 || value > max) {
      throw new RangeError("Stream field out of range");
    }
    return value;
  }
  static encodeRegionCommands(epoch, commands) {
    _CommandStream.unsigned(epoch, 4294967295);
    _CommandStream.unsigned(commands.length, 65535);
    if (!commands.length) {
      throw new RangeError("Empty command frame");
    }
    let payloadBytes = 0;
    let wide = false;
    for (const COMMAND of commands) {
      if (!(COMMAND.payload instanceof Uint8Array) || !COMMAND.payload.length) {
        throw new TypeError("Missing command payload");
      }
      payloadBytes += _CommandStream.unsigned(COMMAND.payload.length, 65535);
      wide = _CommandStream.unsigned(COMMAND.sequence, Number.MAX_SAFE_INTEGER) > 4294967295 || wide;
    }
    const ROW_SIZE = wide ? WIDE_ROW_BYTES : ROW_BYTES;
    const DATA = new Uint8Array(HEADER_BYTES + commands.length * ROW_SIZE + payloadBytes);
    const VIEW = new DataView(DATA.buffer);
    VIEW.setUint8(0, wide ? REGION_WIDE_COMMAND_FRAME : REGION_COMMAND_FRAME);
    VIEW.setUint32(1, epoch);
    VIEW.setUint16(5, commands.length);
    let at = HEADER_BYTES;
    for (const C of commands) {
      VIEW.setUint32(at, _CommandStream.unsigned(C.tick, 4294967295));
      VIEW.setUint16(at + 4, _CommandStream.unsigned(C.order, 65535));
      VIEW.setUint16(at + 6, _CommandStream.unsigned(C.playerIndex, 65535));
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
  static encodeRegionCommandSeal(epoch, from, to, count) {
    const DATA = new Uint8Array(SEAL_BYTES);
    const VIEW = new DataView(DATA.buffer);
    VIEW.setUint8(0, REGION_SEAL_FRAME);
    VIEW.setUint32(1, _CommandStream.unsigned(epoch, 4294967295));
    VIEW.setUint32(5, _CommandStream.unsigned(from, 4294967295));
    VIEW.setUint32(9, _CommandStream.unsigned(to, 4294967295));
    VIEW.setUint16(13, _CommandStream.unsigned(count, 65535));
    return DATA;
  }
  static readCommandRows(data, view, wide, count, replica, onRow) {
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
};
var ENCODE_REGION_COMMANDS = CommandStream.encodeRegionCommands;
var ENCODE_REGION_COMMAND_SEAL = CommandStream.encodeRegionCommandSeal;
var REGION_WIDE_COMMAND_FRAME = 252;
var REGION_COMMAND_FRAME = 253;
var REGION_SEAL_FRAME = 254;
var HEADER_BYTES = 7;
var ROW_BYTES = 14;
var WIDE_ROW_BYTES = 18;
var SEAL_BYTES = 15;
function createRegionCommandInbox(options, ...args) {
  return new RegionCommandInbox().open(options, ...args);
}
var RegionCommandInbox = class {
  #replica;
  #onCommand;
  #buffered;
  #total;
  #limits;
  open({ replica, onCommand = () => {
  } }) {
    this.#replica = replica;
    this.#onCommand = onCommand;
    this.#buffered = /* @__PURE__ */ new Map();
    this.#total = 0;
    this.#limits = this.#replica.limits;
    return Object.freeze({
      discardThrough: this.#discardThrough,
      /** Read provisional copies; the ordered carrier must still deliver the original frames to receive(). */
      receiveCommands: this.#receiveCommands,
      receive: this.#receive
    });
  }
  #discardThrough = (to) => {
    for (const [TICK, COMMANDS] of this.#buffered) {
      if (TICK >= to) {
        continue;
      }
      this.#total -= COMMANDS.length;
      this.#buffered.delete(TICK);
    }
  };
  #receiveCommands = (data, accept) => {
    const WIDE = data[0] === REGION_WIDE_COMMAND_FRAME;
    if (!WIDE && data[0] !== REGION_COMMAND_FRAME || data.length < HEADER_BYTES) {
      return false;
    }
    const VIEW = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const COUNT = VIEW.getUint16(5);
    if (VIEW.getUint32(1) !== this.#replica.group.epoch || !COUNT || COUNT > this.#limits.maxBufferedCommands) {
      return false;
    }
    const ROWS = [];
    try {
      CommandStream.readCommandRows(data, VIEW, WIDE, COUNT, this.#replica, (command, order) => {
        if (command.tick >= this.#replica.sealedThrough && order < this.#limits.maxPendingCommands) {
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
  };
  #receive = (data) => {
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
    if (EPOCH !== this.#replica.group.epoch) {
      throw new Error("Region command epoch mismatch");
    }
    if (COMMAND_FRAME) {
      const COUNT2 = VIEW.getUint16(5);
      if (!COUNT2 || this.#total + COUNT2 > this.#limits.maxBufferedCommands) {
        throw new Error("Region command inbox capacity");
      }
      CommandStream.readCommandRows(data, VIEW, WIDE, COUNT2, this.#replica, (command, order) => {
        if (command.tick < this.#replica.sealedThrough) {
          throw new Error("Invalid stream command");
        }
        const ROW = this.#buffered.get(command.tick) ?? [];
        if (order !== ROW.length || order >= this.#limits.maxPendingCommands) {
          throw new Error("Stream command gap");
        }
        ROW.push(command);
        this.#buffered.set(command.tick, ROW);
        this.#total++;
        (0, this.#onCommand)(command);
      });
      return true;
    }
    if (data.length !== SEAL_BYTES) {
      throw new Error("Invalid stream seal length");
    }
    const FROM_TICK = VIEW.getUint32(5);
    const TO_TICK = VIEW.getUint32(9);
    const COUNT = VIEW.getUint16(13);
    if (FROM_TICK !== this.#replica.sealedThrough || TO_TICK <= FROM_TICK || TO_TICK - FROM_TICK > this.#limits.maxBatchTicks) {
      throw new Error("Invalid stream seal");
    }
    const COMMANDS = [];
    for (let tick = FROM_TICK; tick < TO_TICK; tick++) {
      COMMANDS.push(...this.#buffered.get(tick) ?? []);
    }
    if (COMMANDS.length !== COUNT) {
      throw new Error("Missing command at stream seal");
    }
    this.#replica.receive(this.#replica.group.hostId, {
      version: REGION_SYNC_VERSION,
      groupId: this.#replica.group.id,
      epoch: EPOCH,
      fromTick: FROM_TICK,
      toTick: TO_TICK,
      commands: COMMANDS
    });
    this.#discardThrough(TO_TICK);
    return true;
  };
};

// modules/region-sync/desync-vote.js
function createDesyncVote(...args) {
  return new DesyncVote().open(...args);
}
var DesyncVote = class {
  #retainTicks;
  #byTick;
  #decided;
  open({ retainTicks = 4 } = {}) {
    this.#retainTicks = retainTicks;
    if (!Number.isSafeInteger(this.#retainTicks) || this.#retainTicks < 1) {
      throw new RangeError("retainTicks must be a positive integer");
    }
    this.#byTick = /* @__PURE__ */ new Map();
    this.#decided = /* @__PURE__ */ new Map();
    return {
      // 해시 보고를 기록합니다. 판정이 확정되는 보고에서만 verdict를
      // 돌려주고, 그 외에는 null입니다. 같은 틱의 재판정은 없습니다.
      report: this.#report,
      verdict: this.#verdict,
      forget: this.#forget,
      clear: this.#clear
    };
  }
  #prune(latestTick) {
    for (const TICK of this.#byTick.keys()) {
      if (TICK < latestTick - this.#retainTicks) {
        this.#byTick.delete(TICK);
        this.#decided.delete(TICK);
      }
    }
  }
  #decide(tick, reports, streamingCount) {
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
  #report = (peerId, tick, hash, streamingCount) => {
    if (typeof peerId !== "string" || !peerId) {
      throw new TypeError("peerId must be a non-empty string");
    }
    if (!Number.isSafeInteger(tick) || tick < 0) {
      throw new RangeError("tick must be a non-negative integer");
    }
    if (!Number.isSafeInteger(streamingCount) || streamingCount < 1) {
      throw new RangeError("streamingCount must be a positive integer");
    }
    this.#prune(tick);
    if (this.#decided.has(tick)) {
      return null;
    }
    let reports = this.#byTick.get(tick);
    if (!reports) {
      reports = /* @__PURE__ */ new Map();
      this.#byTick.set(tick, reports);
    }
    if (!reports.has(peerId)) {
      reports.set(peerId, hash);
    }
    const VERDICT = this.#decide(tick, reports, streamingCount);
    if (VERDICT) {
      this.#decided.set(tick, VERDICT);
    }
    return VERDICT;
  };
  #verdict = (tick) => {
    return this.#decided.get(tick) ?? null;
  };
  #forget = (peerId) => {
    for (const REPORTS of this.#byTick.values()) {
      REPORTS.delete(peerId);
    }
  };
  #clear = () => {
    this.#byTick.clear();
    this.#decided.clear();
  };
};

// modules/region-sync/checkpoint-catchup.js
function createCheckpointCatchUp(...args) {
  return new CheckpointCatchUp().open(...args);
}
var CheckpointCatchUp = class {
  #leadTicks;
  #requestTimeoutMs;
  #schedule;
  #cancel;
  #onRequestSnapshot;
  #onReady;
  #onFailed;
  #pending;
  #tried;
  open({
    leadTicks = 3,
    requestTimeoutMs = 5e3,
    schedule = setTimeout,
    cancel = clearTimeout,
    onRequestSnapshot,
    onReady,
    onFailed
  } = {}) {
    this.#leadTicks = leadTicks;
    this.#requestTimeoutMs = requestTimeoutMs;
    this.#schedule = schedule;
    this.#cancel = cancel;
    this.#onRequestSnapshot = onRequestSnapshot;
    this.#onReady = onReady;
    this.#onFailed = onFailed;
    if (!Number.isSafeInteger(this.#leadTicks) || this.#leadTicks < 0) {
      throw new RangeError("leadTicks must be a non-negative integer");
    }
    if (typeof this.#onRequestSnapshot !== "function" || typeof this.#onReady !== "function") {
      throw new TypeError("onRequestSnapshot and onReady callbacks are required");
    }
    this.#pending = /* @__PURE__ */ new Map();
    this.#tried = /* @__PURE__ */ new Map();
    return {
      // 합류자마다 한 번 호출합니다. donors는 스트리밍 중인 피어 id를
      // 선호 순서대로 넘깁니다(예: 해시 다수결 보유자 우선).
      request: this.#request,
      // 도너 체크포인트 도착. journalOldestTick보다 오래된 체크포인트는
      // 테일이 닿지 않으므로 버리고 다음 도너를 시도합니다.
      acceptSnapshot: this.#acceptSnapshot,
      // 도너 거절·이탈 시 다음 도너로 넘어갑니다.
      donorUnavailable: this.#donorUnavailable,
      cancel: this.#cancelAction,
      pending: this.#pendingAction
    };
  }
  #fail(joinerId, reason) {
    const ENTRY = this.#pending.get(joinerId);
    if (ENTRY?.timer !== void 0) {
      (0, this.#cancel)(ENTRY.timer);
    }
    this.#pending.delete(joinerId);
    this.#tried.delete(joinerId);
    (0, this.#onFailed)?.(joinerId, reason);
  }
  #askNext(joinerId, donors) {
    const TRIED_SET = this.#tried.get(joinerId) ?? /* @__PURE__ */ new Set();
    this.#tried.set(joinerId, TRIED_SET);
    const DONOR_ID = donors.find((id) => id !== joinerId && !TRIED_SET.has(id));
    if (DONOR_ID === void 0) {
      this.#fail(joinerId, "no-donor");
      return false;
    }
    TRIED_SET.add(DONOR_ID);
    const TIMER = (0, this.#schedule)(() => {
      if (this.#pending.get(joinerId)?.donorId === DONOR_ID) {
        this.#askNext(joinerId, donors);
      }
    }, this.#requestTimeoutMs);
    this.#pending.set(joinerId, { donorId: DONOR_ID, donors, timer: TIMER });
    (0, this.#onRequestSnapshot)(DONOR_ID, joinerId);
    return true;
  }
  #request = (joinerId, donors) => {
    if (this.#pending.has(joinerId)) {
      return false;
    }
    return this.#askNext(joinerId, [...donors]);
  };
  #acceptSnapshot = (joinerId, donorId, { tick, headTick, journalOldestTick, snapshot }) => {
    const ENTRY = this.#pending.get(joinerId);
    if (!ENTRY || ENTRY.donorId !== donorId) {
      return false;
    }
    if (tick < journalOldestTick || tick > headTick) {
      (0, this.#cancel)(ENTRY.timer);
      return this.#askNext(joinerId, ENTRY.donors);
    }
    (0, this.#cancel)(ENTRY.timer);
    this.#pending.delete(joinerId);
    this.#tried.delete(joinerId);
    (0, this.#onReady)(joinerId, {
      donorId,
      snapshot,
      tick,
      activateAtTick: headTick + this.#leadTicks
    });
    return true;
  };
  #donorUnavailable = (joinerId, donorId) => {
    const ENTRY = this.#pending.get(joinerId);
    if (!ENTRY || ENTRY.donorId !== donorId) {
      return false;
    }
    (0, this.#cancel)(ENTRY.timer);
    return this.#askNext(joinerId, ENTRY.donors);
  };
  #cancelAction = (joinerId) => {
    const ENTRY = this.#pending.get(joinerId);
    if (!ENTRY) {
      return false;
    }
    (0, this.#cancel)(ENTRY.timer);
    this.#pending.delete(joinerId);
    this.#tried.delete(joinerId);
    return true;
  };
  #pendingAction = (joinerId) => {
    return this.#pending.get(joinerId)?.donorId ?? null;
  };
};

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

// modules/_rollback-shared/version.js
var VERSION = "0.82.1";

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
var MAX_TICK = 2147483646;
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
var Reader = class {
  constructor(data) {
    this.data = BYTES(data);
    this.view = new DataView(this.data.buffer, this.data.byteOffset, this.data.byteLength);
    this.offset = 0;
  }
  room(n) {
    if (this.offset + n > this.data.length) {
      throw new RangeError("truncated packet");
    }
  }
  u8() {
    this.room(1);
    return this.view.getUint8(this.offset++);
  }
  u16() {
    this.room(2);
    const N = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return N;
  }
  u32() {
    this.room(4);
    const N = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return N;
  }
  i32() {
    this.room(4);
    const N = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return N;
  }
  raw(n) {
    this.room(n);
    const B = this.data.slice(this.offset, this.offset + n);
    this.offset += n;
    return B;
  }
  /** 복사 없는 보기. 패킷 buffer를 가리키므로 보관하기 전에 복사합니다. */
  rawView(n) {
    this.room(n);
    const B = this.data.subarray(this.offset, this.offset + n);
    this.offset += n;
    return B;
  }
  end() {
    if (this.offset !== this.data.length) {
      throw new RangeError("trailing packet bytes");
    }
  }
};
var PACKET_WRITER = new Writer();
var ReplayLog = class {
  /** `boundaryWindow`: 지난 몇 틱까지 그 틱 경계로 잘라 내보낼 수 있는지(링 버퍼 크기). */
  constructor(players, keepFrames = 0, boundaryWindow = 1) {
    this.players = players;
    this.ticks = 0;
    this.keepFrames = keepFrames;
    this.frames = [];
    this._last = players.map(() => null);
    this._previous = 0;
    this._bytes = new Uint8Array(1024);
    this._length = 0;
    this._commands = [];
    this._window = boundaryWindow;
    this._startLength = new Int32Array(boundaryWindow);
    this._startCommands = new Int32Array(boundaryWindow);
  }
  _reserve(n) {
    if (this._length + n > this._bytes.length) {
      const NEXT = new Uint8Array(Math.max(this._length + n, this._bytes.length * 2));
      NEXT.set(this._bytes.subarray(0, this._length));
      this._bytes = NEXT;
    }
  }
  /** inputs는 players 순서의 { input, commands }이며 바뀌지 않는 원본으로 다룹니다. 배열은 보관하지 않습니다. */
  push(tick, inputs) {
    if (tick !== this.ticks) {
      throw new RangeError("replay tick order");
    }
    this._startLength[tick % this._window] = this._length;
    this._startCommands[tick % this._window] = this._commands.length;
    for (let p = 0; p < inputs.length; p++) {
      const X = inputs[p];
      for (let c = 0; c < X.commands.length; c++) {
        this._commands.push({ ...X.commands[c], tick, playerId: this.players[p] });
      }
      const LAST = this._last[p];
      if (LAST && EQUAL_BYTES(LAST, X.input)) {
        continue;
      }
      this._reserve(6 + X.input.length);
      for (let d = tick - this._previous; ; d >>>= 7) {
        if (d < 128) {
          this._bytes[this._length++] = d;
          break;
        }
        this._bytes[this._length++] = d & 127 | 128;
      }
      this._bytes[this._length++] = p;
      this._bytes.set(X.input, this._length);
      this._length += X.input.length;
      this._last[p] = X.input;
      this._previous = tick;
    }
    if (this.frames.length < this.keepFrames) {
      this.frames.push({ tick, inputs: inputs.slice() });
    }
    this.ticks++;
  }
  /** 기록한 틱 수와 `ticks` 중 작은 쪽까지 내보냅니다. 내보내는 값은 매번 새 복사본입니다. */
  export(ticks = this.ticks) {
    let length = this._length, commands = this._commands.length;
    if (ticks < this.ticks) {
      if (ticks < 0 || this.ticks - ticks > this._window) {
        throw new RangeError("replay boundary outside window");
      }
      length = this._startLength[ticks % this._window];
      commands = this._startCommands[ticks % this._window];
    }
    const COMMANDS = new Array(commands);
    for (let i = 0; i < commands; i++) {
      const C = this._commands[i];
      COMMANDS[i] = { ...C, payload: C.payload.slice() };
    }
    return { inputChanges: this._bytes.slice(0, length), commands: COMMANDS };
  }
};

// modules/_rollback-shared/history.js
var History = class {
  static assertStateBudget(next, maxBytes, snapshotBytes) {
    if (next > maxBytes) {
      throw Object.assign(new RangeError("state history byte budget"), {
        code: "history-capacity",
        requiredBytes: next,
        maxHistoryBytes: maxBytes,
        snapshotBytes
      });
    }
  }
};
var ASSERT_STATE_BUDGET = History.assertStateBudget;
var CheckpointHistory = class {
  constructor(size, maxBytes) {
    this.size = size;
    this.maxBytes = maxBytes;
    this.records = /* @__PURE__ */ new Map();
    this.byteLength = 0;
  }
  get slots() {
    return this.records.values();
  }
  get(tick) {
    return this.records.get(tick);
  }
  atOrBefore(tick) {
    let result;
    for (const STATE of this.records.values()) {
      if (STATE.tick <= tick && (!result || STATE.tick > result.tick)) {
        result = STATE;
      }
    }
    return result;
  }
  /** 보관 중인 가장 이른 tick, 비었으면 Infinity(Math.min()과 같음). */
  get oldestTick() {
    let min = Infinity;
    for (const TICK of this.records.keys()) {
      if (TICK < min) {
        min = TICK;
      }
    }
    return min;
  }
  put(state) {
    const OLDEST = Math.max(0, state.tick - this.size + 1);
    const BASE = this.atOrBefore(OLDEST);
    let expiredBytes = 0;
    if (BASE) {
      for (const S of this.records.values()) {
        if (S.tick < BASE.tick) {
          expiredBytes += S.bytes.length;
        }
      }
    }
    const NEXT = this.byteLength - expiredBytes - (this.records.get(state.tick)?.bytes.length ?? 0) + state.bytes.length;
    if (NEXT > this.maxBytes) {
      throw Object.assign(new RangeError("checkpoint history byte budget"), {
        code: "history-capacity",
        requiredBytes: NEXT,
        maxHistoryBytes: this.maxBytes,
        snapshotBytes: state.bytes.length
      });
    }
    if (BASE) {
      for (const TICK of this.records.keys()) {
        if (TICK < BASE.tick) {
          this.records.delete(TICK);
        }
      }
    }
    this.records.set(state.tick, state);
    this.byteLength = NEXT;
  }
  invalidateAfter(tick) {
    for (const [T, STATE] of this.records) {
      if (T > tick) {
        this.records.delete(T);
        this.byteLength -= STATE.bytes.length;
      }
    }
  }
};

// modules/_rollback-shared/replay-ticks.js
var ReplayTicks = class {
  // Restore is caller owned; both authority protocols replay the same fixed tick boundaries.
  static replayTicks(from, target, step) {
    for (let tick = from; tick < target; tick++) {
      step(tick);
    }
  }
};
var REPLAY_TICKS = ReplayTicks.replayTicks;

// modules/rollback/core.js
var RollbackProtocol = class _RollbackProtocol {
  static copyLocalCommandState(state, inputSize, profile, executedSequence = 0) {
    if (!state || typeof state !== "object") {
      throw new TypeError("localCommandState");
    }
    const SEQUENCE = INTEGER(state.sequence, "local command sequence", executedSequence);
    const LAST_INPUT = BYTES(state.lastInput, "local command lastInput");
    if (LAST_INPUT.length !== inputSize) {
      throw new RangeError("local command inputSize");
    }
    const MAX_COMMANDS = profile.maxPendingCommands * (profile.maxInputDelayTicks + profile.stateHistorySize + 2);
    if (!Array.isArray(state.commands) || state.commands.length > MAX_COMMANDS) {
      throw new RangeError("local command capacity");
    }
    const MAX_PAYLOAD = Math.min(profile.maxCommandBytes, CHUNK_SIZE - 1024 - inputSize - 6);
    const MAX_BYTES = profile.maxPendingCommands * MAX_PAYLOAD + (profile.maxInputDelayTicks + profile.stateHistorySize + 1) * (CHUNK_SIZE - 1024 - inputSize);
    let previous = executedSequence;
    let previousTick = -1;
    let size = 0;
    const COMMANDS = Array.from(state.commands, (command) => {
      const NEXT = INTEGER(command?.sequence, "local command order", 1, SEQUENCE);
      if (NEXT <= previous) {
        throw new RangeError("local command order");
      }
      const PAYLOAD = BYTES(command.payload, "local command payload");
      if (!PAYLOAD.length || PAYLOAD.length > MAX_PAYLOAD || (size += PAYLOAD.length) > MAX_BYTES) {
        throw new RangeError("local command capacity");
      }
      const EXECUTE_TICK = INTEGER(command.executeTick, "reserved execution tick", 0, MAX_TICK);
      if (EXECUTE_TICK < previousTick) {
        throw new RangeError("reserved execution order");
      }
      previous = NEXT;
      previousTick = EXECUTE_TICK;
      return {
        sequence: NEXT,
        executeTick: EXECUTE_TICK,
        payload: PAYLOAD.slice()
      };
    });
    let inputTick = -1;
    const FRAMES = state.inputs ?? [];
    if (!Array.isArray(FRAMES) || FRAMES.length > profile.stateHistorySize * 4 + profile.maxInputDelayTicks + 1) {
      throw new RangeError("reserved input capacity");
    }
    const INPUTS = FRAMES.map((frame) => {
      const TICK = INTEGER(frame.tick, "reserved input tick", 0, MAX_TICK), INPUT_LOCAL = BYTES(frame.input);
      if (TICK <= inputTick || INPUT_LOCAL.length !== inputSize) {
        throw new RangeError("reserved input order/size");
      }
      inputTick = TICK;
      return {
        tick: TICK,
        input: INPUT_LOCAL.slice()
      };
    });
    const SEALED_THROUGH = INTEGER(state.sealedThrough ?? -1, "sealed input boundary", -1, MAX_TICK);
    return {
      sequence: SEQUENCE,
      lastInput: LAST_INPUT.slice(),
      commands: COMMANDS,
      inputs: INPUTS,
      sealedThrough: SEALED_THROUGH,
      tickOffset: 0
    };
  }
  static commandSequenceMap(players, initial) {
    if (initial === void 0) {
      return new Map(players.map((id) => [id, 0]));
    }
    if (!initial || typeof initial !== "object" || Array.isArray(initial) || Object.keys(initial).length !== players.length || players.some((id) => !Object.hasOwn(initial, id))) {
      throw new TypeError("initial command sequences roster");
    }
    return new Map(players.map((id) => [id, INTEGER(initial[id], "initial command sequence")]));
  }
  // Snapshot records share a command map until a command executes.
  static executedSequences(previous, inputs) {
    let next = previous;
    for (let i = 0; i < inputs.length; i++) {
      const FRAME = inputs[i];
      for (let c = 0; c < FRAME.commands.length; c++) {
        if (next === previous) {
          next = new Map(previous);
        }
        next.set(FRAME.playerId, Math.max(next.get(FRAME.playerId), FRAME.commands[c].sequence));
      }
    }
    return next;
  }
  // 입력 보관 구간의 두 저장 주기와 구간 직전 복원점 하나를 예산에 반영한다.
  static retainedStateLimit({ mode, stateHistorySize, checksumInterval, confirmedSnapshotIntervalTicks }) {
    if (mode === "lockstep") {
      return Math.ceil(stateHistorySize / checksumInterval) + 2;
    }
    return Math.min(stateHistorySize, Math.ceil(stateHistorySize / confirmedSnapshotIntervalTicks) + 1);
  }
  static resolveSnapshotInterval(profile) {
    const PERIOD = profile.confirmedSnapshotIntervalTicks;
    if (profile.mode === "lockstep") {
      if (PERIOD !== void 0) {
        throw new TypeError("confirmedSnapshotIntervalTicks requires rollback mode");
      }
      return void 0;
    }
    if (PERIOD !== void 0) {
      return INTEGER(PERIOD, "confirmedSnapshotIntervalTicks", 1, profile.stateHistorySize);
    }
    for (let n = Math.min(3, profile.stateHistorySize); n > 1; n--) {
      if (profile.checksumInterval % n === 0) {
        return n;
      }
    }
    return 1;
  }
  // 경계 T−i 보유 여부를 비트 하나로 광고한다. 아직 확정되지 않은 상태는 넣지 않는다.
  static advertised(mask, head, tick) {
    const DELTA = head - tick;
    return DELTA >= 0 && DELTA < mask.length * 8 && Boolean(mask[DELTA >>> 3] & 1 << (DELTA & 7));
  }
  static readOffer(reader) {
    const SIZE = reader.u16();
    if (SIZE < 1 || SIZE > 1024) {
      throw new RangeError("checkpoint offer size");
    }
    const MASK = reader.raw(SIZE);
    if (!(MASK[0] & 1)) {
      throw new Error("missing offered checkpoint");
    }
    return MASK;
  }
  static writeOffer(writer, mask) {
    writer.u16(mask.length);
    writer.raw(mask);
  }
  static profileOf(profile) {
    const P = {
      ...DEFAULTS,
      ...profile
    };
    for (const [KEY, MAX] of [
      ["inputSafetyMarginMs", 1e3],
      ["inputJitterMultiplier", 8]
    ]) {
      if (!Number.isFinite(P[KEY]) || P[KEY] < 0 || P[KEY] > MAX) {
        throw new RangeError(KEY);
      }
    }
    if (!["configured", "network"].includes(P.inputScheduling)) {
      throw new TypeError("inputScheduling");
    }
    if (!["rollback", "lockstep"].includes(P.mode)) {
      throw new TypeError("session mode");
    }
    if (P.mode === "lockstep") {
      P.rollbackWindowTicks = 0;
    }
    for (const FIELD of [
      "tickRate",
      "stateHistorySize",
      "checksumInterval",
      "maxCatchupSteps",
      "heartbeatMs",
      "adaptationIntervalMs",
      "maxSnapshotBytes",
      "maxHistoryBytes",
      "maxReplayBytes",
      "maxCommandBytes",
      "maxPendingCommands",
      "maxQueuedBytes",
      "recoveryTimeoutMs",
      "maxRecoveryAttempts",
      "peerInterruptMs",
      "peerTimeoutMs"
    ]) {
      INTEGER(P[FIELD], FIELD, 1, 2147483647);
    }
    for (const FIELD of [
      "baseInputDelayTicks",
      "minInputDelayTicks",
      "maxInputDelayTicks",
      "rollbackWindowTicks",
      "tickDriftThreshold"
    ]) {
      INTEGER(P[FIELD], FIELD, 0, 65535);
    }
    if (P.minInputDelayTicks > P.baseInputDelayTicks || P.baseInputDelayTicks > P.maxInputDelayTicks) {
      throw new RangeError("input delay bounds");
    }
    if (P.peerTimeoutMs <= P.peerInterruptMs) {
      throw new RangeError("peerTimeoutMs must exceed peerInterruptMs");
    }
    if (P.stateHistorySize < P.rollbackWindowTicks + 2) {
      throw new RangeError("stateHistorySize must exceed rollback window by two");
    }
    if (P.mode === "lockstep" && P.checksumInterval > P.stateHistorySize) {
      throw new RangeError("lockstep checksumInterval must fit input history window");
    }
    const INTERVAL = _RollbackProtocol.resolveSnapshotInterval(P);
    if (INTERVAL !== void 0) {
      P.confirmedSnapshotIntervalTicks = INTERVAL;
    }
    if (P.stateHistorySize > 8192) {
      throw new RangeError("stateHistorySize capacity (8192)");
    }
    if (P.tickRate > 240 || P.maxCommandBytes > CHUNK_SIZE - 1024 || P.maxSnapshotBytes > 64 * 1024 * 1024) {
      throw new RangeError("profile size limit");
    }
    if (!["hold", "neutral"].includes(P.predictionPolicy) && typeof P.predictionPolicy !== "function") {
      throw new TypeError("predictionPolicy");
    }
    if (!["none", "hold", "dilation"].includes(P.pacingPolicy) || P.stallPolicy !== "wait") {
      throw new TypeError("pacing/stall policy");
    }
    return Object.freeze(P);
  }
  static createSession(options) {
    return new RollbackSession(options);
  }
  // RoomSession's explicitly opted-in local single-player path has no peer,
  // replay, recovery, or state-hash consumer. Keep this constructor internal to
  // the public aggregate API so generic RollbackSession defaults don't change.
  static createLocalFastPathSession(options) {
    return new RollbackSession(options, void 0, true);
  }
  static createSessionFromBoundary(options, state, hash) {
    const TOKEN = {};
    BOUNDARIES.set(TOKEN, {
      adapter: options.adapter,
      state,
      hash
    });
    return new RollbackSession(options, TOKEN);
  }
};
var RESOLVE_SNAPSHOT_INTERVAL = RollbackProtocol.resolveSnapshotInterval;
var CREATE_SESSION = RollbackProtocol.createSession;
var CREATE_LOCAL_FAST_PATH_SESSION = RollbackProtocol.createLocalFastPathSession;
var CREATE_SESSION_FROM_BOUNDARY = RollbackProtocol.createSessionFromBoundary;
var NO_COMMANDS = Object.freeze([]);
var NO_PAYLOADS = Object.freeze([]);
var BOUNDARIES = /* @__PURE__ */ new WeakMap();
var RollbackSession = class {
  // RoomSession이 경계 선택 정책과 패킷 세대만 설정한다. 일반 생성 옵션으로 노출하지 않는다.
  _delegateRoomRecovery(selectBoundary) {
    this._roomRecovery = selectBoundary;
  }
  _setWireTag(tag) {
    this._wireTag = INTEGER(tag, "wire tag", 0, 65535);
  }
  constructor({
    players,
    localPlayerId,
    sessionId,
    simulationVersion,
    seed = 1,
    inputSize,
    profile = PROFILES.action,
    snapshotTickOffset = 0,
    adapter,
    authorityPlayerId,
    onEvent = () => {
    },
    recordReplay = true,
    clock = NOW_MS,
    localCommandState,
    initialCommandSequences
  } = {}, boundaryToken, localFastPath = false) {
    if (!Array.isArray(players) || players.length < 1 || players.length > 8 || players.some((p) => typeof p !== "string" || !p.length || p.length > 128) || new Set(players).size !== players.length) {
      throw new TypeError("fixed player roster (1..8 unique IDs)");
    }
    this.players = Object.freeze([...players].sort(COMPARE_IDS));
    if (!this.players.includes(localPlayerId)) {
      throw new TypeError("localPlayerId");
    }
    this._playerIndex = new Map(this.players.map((id, index) => [id, index]));
    this._local = this._playerIndex.get(localPlayerId);
    this._wireTag = 0;
    if (typeof sessionId !== "string" || !sessionId.length || sessionId.length > 128 || typeof simulationVersion !== "string" || !simulationVersion.length || simulationVersion.length > 128) {
      throw new TypeError("sessionId/simulationVersion");
    }
    if (!adapter || ["saveInto", "load", "step", "validateSnapshot"].some((n) => typeof adapter[n] !== "function")) {
      throw new TypeError("Simulation Adapter must save, load, step, validateSnapshot");
    }
    this.localPlayerId = localPlayerId;
    this.sessionId = sessionId;
    this.simulationVersion = simulationVersion;
    this.seed = INTEGER(seed, "seed");
    this.inputSize = INTEGER(inputSize, "inputSize", 1, 1024);
    if (typeof clock !== "function") {
      throw new TypeError("monotonic runtime clock");
    }
    this._clock = clock;
    this.profile = RollbackProtocol.profileOf(profile);
    this._interval = this.profile.confirmedSnapshotIntervalTicks;
    this._snapshotTickOffset = this._interval ? INTEGER(snapshotTickOffset, "snapshotTickOffset", 0, MAX_TICK) : 0;
    this.adapter = adapter;
    this.onEvent = onEvent;
    this.localFastPath = localFastPath;
    if (localFastPath && (this.players.length !== 1 || this.profile.mode !== "lockstep" || boundaryToken)) {
      throw new TypeError("local fast path requires one-player lockstep without a recovery boundary");
    }
    this.authorityPlayerId = authorityPlayerId ?? this.players[0];
    if (!this.players.includes(this.authorityPlayerId)) {
      throw new TypeError("authorityPlayerId");
    }
    this._tick = 0;
    this._inputDelay = this.profile.inputScheduling === "network" ? this.profile.minInputDelayTicks : this.profile.baseInputDelayTicks;
    this._requestedInputDelay = this._inputDelay;
    this.closed = false;
    this._failure = null;
    this._history = this.localFastPath ? null : this._newHistory();
    this._inputWriter = this.localFastPath ? null : new Writer(CHUNK_SIZE * this.players.length);
    this._snapshotBuffer = new ByteBuffer();
    this._inputs = this.players.map(() => /* @__PURE__ */ new Map());
    this._through = this.players.map(() => -1);
    this._usedPruned = 0;
    this._inputsPruned = this.players.map(() => 0);
    this._used = /* @__PURE__ */ new Map();
    this._peers = /* @__PURE__ */ new Map();
    this._pendingCommands = [];
    this._commandSequences = RollbackProtocol.commandSequenceMap(this.players, initialCommandSequences);
    this._commandSequence = this._commandSequences.get(localPlayerId);
    this._sequence = 0;
    this._captureTick = -1;
    this._lastLocalInput = new Uint8Array(this.inputSize);
    this._localCapture = null;
    this._localCaptureSequence = 0;
    this._localReservations = /* @__PURE__ */ new Map();
    this._reservationRevision = 0;
    this._localCaptures = [];
    this._localExecutedInput = null;
    let carriedInputs = [];
    let carriedThrough = -1;
    if (localCommandState !== void 0) {
      const CARRIED = RollbackProtocol.copyLocalCommandState(
        localCommandState,
        this.inputSize,
        this.profile,
        this._commandSequence
      );
      this._commandSequence = CARRIED.sequence;
      this._lastLocalInput = CARRIED.lastInput;
      this._pendingCommands = CARRIED.commands;
      carriedInputs = CARRIED.inputs;
      carriedThrough = CARRIED.sealedThrough;
      INTEGER(
        carriedThrough,
        "sealed input horizon",
        -1,
        this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks
      );
      for (let tick = 0; tick <= carriedThrough; tick++) {
        if (carriedInputs[tick]?.tick !== tick) {
          throw new RangeError("missing sealed input");
        }
      }
    }
    this._rollbackFrom = Infinity;
    this._replaying = false;
    this._inputHash = 2166136261;
    this._lastHashTick = -1;
    this._nextTransfer = 0;
    this._recoveryAttempts = 0;
    this._incomingSnapshot = null;
    this._requestedRecovery = null;
    this._lastAdaptation = null;
    this._stableWindows = 0;
    this._pace = 1;
    this._window = {
      advances: 0,
      received: 0,
      late: 0,
      depth: 0,
      rollback: 0,
      stall: 0,
      cost: 0,
      costSamples: 0
    };
    this._metrics = {
      rollbacks: 0,
      resimulatedTicks: 0,
      maxRollbackDepth: 0,
      stalls: 0,
      holds: 0,
      recoveries: 0,
      rejectedSnapshots: 0,
      rejectedPackets: 0,
      sentBytes: 0,
      receivedBytes: 0,
      predictedTicks: 0,
      hashMismatches: 0,
      latestResimulationMs: 0,
      smoothedRTT: 0,
      jitter: 0,
      lateInputRate: 0,
      rollbackFrequency: 0,
      stallFrequency: 0,
      resimulationCostMs: 0,
      stateHashComputations: 0,
      hashedStateBytes: 0,
      snapshotSaves: 0,
      serializedSnapshotBytes: 0,
      inputReservations: 0,
      inputReservationSentBytes: 0,
      inputReservationReceivedBytes: 0
    };
    this._recordReplay = recordReplay;
    this._replay = new ReplayLog(this.players, 256, this.profile.stateHistorySize + 1);
    this._replayBytes = 0;
    this._replayFinalHash = void 0;
    const BOUNDARY = BOUNDARIES.get(boundaryToken);
    if (BOUNDARY) {
      BOUNDARIES.delete(boundaryToken);
    }
    if (BOUNDARY && BOUNDARY.adapter !== adapter) {
      throw new Error("initial boundary adapter");
    }
    if (this.localFastPath) {
      this._initialState = recordReplay ? this._save() : null;
      this._currentState = null;
      this._hello = null;
    } else {
      const INITIAL = BOUNDARY ? BOUNDARY.state : this._save();
      if (!INITIAL.length || INITIAL.length > this.profile.maxSnapshotBytes) {
        throw new RangeError("snapshot size");
      }
      const REQUIRED_BYTES = INITIAL.length * RollbackProtocol.retainedStateLimit(this.profile);
      if (REQUIRED_BYTES > this.profile.maxHistoryBytes) {
        throw Object.assign(new RangeError("initial snapshot cannot fill retained history byte budget"), {
          code: "history-capacity",
          snapshotBytes: INITIAL.length,
          requiredBytes: REQUIRED_BYTES,
          maxHistoryBytes: this.profile.maxHistoryBytes
        });
      }
      this._initialState = BOUNDARY ? INITIAL : INITIAL.slice();
      const INITIAL_RECORD = {
        tick: 0,
        bytes: INITIAL,
        inputHash: this._inputHash,
        commandSequences: this._commandSequences,
        ...BOUNDARY ? {
          hash: BOUNDARY.hash
        } : {}
      };
      this._history.put(INITIAL_RECORD);
      this._currentState = INITIAL_RECORD;
      this._hello = ENCODER.encode(
        JSON.stringify({
          protocol: PROTOCOL_VERSION,
          library: VERSION,
          sessionId,
          simulationVersion,
          seed,
          players: this.players,
          tickRate: this.profile.tickRate,
          inputSize,
          authorityPlayerId: this.authorityPlayerId,
          mode: this.profile.mode,
          baseInputDelayTicks: this.profile.mode === "lockstep" ? this.profile.baseInputDelayTicks : null,
          checksumInterval: this.profile.checksumInterval,
          ...this._interval ? {
            confirmedSnapshotIntervalTicks: this._interval,
            snapshotTickOffset: this._snapshotTickOffset
          } : {},
          initialHash: this._stateHash(INITIAL_RECORD)
        })
      );
    }
    this._neutral = new Uint8Array(this.inputSize);
    const NEUTRAL = this._neutral;
    if (localCommandState) {
      for (const ENTRY of carriedInputs) {
        this._localReservations.set(ENTRY.tick, {
          tick: ENTRY.tick,
          input: BYTES(ENTRY.input).slice(),
          commands: [],
          revision: ++this._reservationRevision,
          packet: null
        });
      }
      for (const COMMAND of this._pendingCommands) {
        if (!this._localReservations.has(COMMAND.executeTick)) {
          this._localReservations.set(COMMAND.executeTick, {
            tick: COMMAND.executeTick,
            input: this._lastLocalInput.slice(),
            commands: [],
            revision: ++this._reservationRevision,
            packet: null
          });
        }
        this._localReservations.get(COMMAND.executeTick).commands.push(COMMAND);
      }
    }
    for (let t = 0; t <= Math.max(this.inputDelay - 1, carriedThrough); t++) {
      this._sealLocal(t, NEUTRAL);
    }
  }
  get tick() {
    return this._tick;
  }
  get inputDelay() {
    return this._inputDelay;
  }
  get confirmedTick() {
    let min = this._through[0];
    for (let i = 1; i < this._through.length; i++) {
      if (this._through[i] < min) {
        min = this._through[i];
      }
    }
    return min;
  }
  get confirmedBoundary() {
    return Math.min(this.tick, this.confirmedTick + 1);
  }
  /** Detached metadata about immutable local captures, not a simulation snapshot. */
  get localInputState() {
    const FRAME = this._localCapture;
    return {
      epoch: 0,
      baseTick: 0,
      tick: this.tick,
      confirmedTick: Math.min(this.tick - 1, this.confirmedTick),
      inputDelay: this.inputDelay,
      commandSequence: this._commandSequence,
      executedInput: this._localExecutedInput?.slice() ?? null,
      replayInput: (this._inputs[this._local].get(this.tick)?.input ?? this._localExecutedInput)?.slice() ?? null,
      executedCommandSequence: this.profile.mode === "lockstep" ? this._commandSequences.get(this.localPlayerId) : null,
      captures: this._localCaptures.map((c) => ({
        ...c,
        input: c.input.slice(),
        commands: c.commands.map((command) => ({
          ...command,
          payload: command.payload.slice()
        }))
      })),
      capture: FRAME ? {
        ...FRAME,
        input: FRAME.input.slice(),
        commands: FRAME.commands.map((c) => ({
          ...c,
          payload: c.payload.slice()
        }))
      } : null
    };
  }
  /** 마지막으로 봉인한 로컬 capture의 sequence. 새 capture가 있는지 객체를 만들지 않고 확인합니다. */
  get localCaptureSequence() {
    return this._localCaptureSequence;
  }
  /**
   * sequence가 `afterSequence`보다 큰 보관 capture를 `out`에 채워 돌려줍니다(`out`은 먼저 비움).
   * 항목은 localInputState.captures와 같은 모양의 소유 복사본입니다.
   */
  readLocalCaptures(afterSequence, out) {
    out.length = 0;
    const CAPTURES = this._localCaptures;
    for (let i = 0; i < CAPTURES.length; i++) {
      const C = CAPTURES[i];
      if (C.sequence <= afterSequence) {
        continue;
      }
      const COMMANDS = new Array(C.commands.length);
      for (let c = 0; c < C.commands.length; c++) {
        COMMANDS[c] = { ...C.commands[c], payload: C.commands[c].payload.slice() };
      }
      out.push({ ...C, input: C.input.slice(), commands: COMMANDS });
    }
    return out;
  }
  get resimulating() {
    return this._replaying || this._rollbackFrom !== Infinity;
  }
  get failure() {
    return this._failure;
  }
  get requestedInputDelay() {
    return this._requestedInputDelay;
  }
  get ready() {
    if (this.closed || this._failure) {
      return false;
    }
    for (let i = 0; i < this.players.length; i++) {
      if (i === this._local) {
        continue;
      }
      const PEER = this._peers.get(this.players[i]);
      if (!PEER?.ready || PEER.connectionState !== "connected") {
        return false;
      }
    }
    return true;
  }
  get status() {
    if (this.closed) {
      return "closed";
    }
    if (this._failure) {
      return "failed";
    }
    const CONNECTION = this._worstConnection();
    if (CONNECTION) {
      return CONNECTION;
    }
    if (!this.ready) {
      return "synchronizing";
    }
    if (this._requestedRecovery) {
      return "recovering";
    }
    return this.resimulating ? "resimulating" : "running";
  }
  /** 'disconnected', 'interrupted' 순으로 가장 나쁜 peer 연결 상태, 없으면 null. */
  _worstConnection() {
    let interrupted = false;
    for (const PEER of this._peers.values()) {
      if (PEER.connectionState === "disconnected") {
        return "disconnected";
      }
      if (PEER.connectionState === "interrupted") {
        interrupted = true;
      }
    }
    return interrupted ? "interrupted" : null;
  }
  getPeerState(peerId) {
    const PEER = this._peers.get(peerId);
    if (!PEER) {
      return void 0;
    }
    return Object.freeze({
      peerId,
      state: PEER.connectionState,
      handshakeComplete: PEER.ready,
      lastReceivedAt: PEER.lastReceivedAt,
      simTick: PEER.tick,
      confirmedInputTick: PEER.confirmed,
      ackTick: PEER.ack,
      rtt: PEER.rtt,
      jitter: PEER.jitter
    });
  }
  /** Current scheduling multiplier without allocating a diagnostic metrics snapshot. */
  get pace() {
    return this._pace;
  }
  get metrics() {
    return {
      ...this._metrics,
      inputDelay: this.inputDelay,
      requestedInputDelay: this.requestedInputDelay,
      confirmedTick: this.confirmedTick,
      tick: this.tick,
      pace: this._pace,
      retainedSnapshotBytes: this._history?.byteLength ?? 0
    };
  }
  _newHistory() {
    return new CheckpointHistory(this.profile.stateHistorySize, this.profile.maxHistoryBytes);
  }
  _boundaryAtOrBefore(tick, interval) {
    return tick - (tick + this._snapshotTickOffset) % interval;
  }
  // 정상 진행에서만 N틱 격자에 임시 저장한다. 확정 경계가 따라오면 같은 객체가
  // 그대로 유효해진다. 입력이 일치할 때 저장을 위해 월드를 되감지 않는다.
  _checkpointDue(tick) {
    return (tick + this._snapshotTickOffset) % (this._interval ?? this.profile.checksumInterval) === 0;
  }
  _repairTick(from, target) {
    const THROUGH = Math.min(target, this.confirmedTick + 1);
    const CHECK = this._boundaryAtOrBefore(THROUGH, this.profile.checksumInterval);
    const PREFERRED = CHECK > 0 ? this._boundaryAtOrBefore(CHECK, this._interval) : 0;
    const REPAIR = PREFERRED > from ? PREFERRED : this._boundaryAtOrBefore(THROUGH, this._interval);
    return REPAIR > from ? REPAIR : -1;
  }
  _baseAt(tick) {
    return this._history.atOrBefore(tick);
  }
  _checkpointOffer(tick) {
    const MASK = new Uint8Array(Math.ceil(Math.min(tick + 1, this.profile.stateHistorySize) / 8));
    for (const STATE of this._history.slots) {
      const DELTA = tick - STATE.tick;
      if (DELTA >= 0 && DELTA < this.profile.stateHistorySize) {
        MASK[DELTA >>> 3] |= 1 << (DELTA & 7);
      }
    }
    return MASK;
  }
  _commonCheckpoint(head, mask) {
    let result;
    for (const STATE of this._history.slots) {
      if (STATE.tick <= this.confirmedBoundary && (!result || STATE.tick > result.tick) && RollbackProtocol.advertised(mask, head, STATE.tick)) {
        result = STATE;
      }
    }
    return result;
  }
  // 저장하지 않은 틱의 명시적 조회나 오류 복원에만 사용한다. 현재 새로 들어온
  // 입력으로 다시 예측하지 않고 실제로 실행했던 입력을 사용한다.
  _restoreUsed(base, tick) {
    this.adapter.load(base.bytes.slice(), { maintenance: true });
    for (let t = base.tick; t < tick; t++) {
      const INPUTS = this._used.get(t);
      if (!INPUTS) {
        throw new Error("reconstruction input expired");
      }
      RUN_SIMULATION_FRAME(this.adapter, {
        tick: t,
        tickRate: this.profile.tickRate,
        inputs: INPUTS,
        resimulating: true,
        recovering: true,
        maintenance: true
      });
    }
  }
  _materialize(tick) {
    const BASE = this._history.atOrBefore(tick);
    if (!BASE || tick > this.tick || !Number.isSafeInteger(tick)) {
      return void 0;
    }
    const ORIGINAL = this._save();
    this._replaying = true;
    try {
      this._restoreUsed(BASE, tick);
      return { tick, bytes: this._save() };
    } finally {
      this._restoreAfterQuery(ORIGINAL);
    }
  }
  _restoreAfterQuery(original) {
    try {
      this.adapter.load(original, { maintenance: true });
    } catch (error) {
      this._fail("fatal", { error, restoreUnavailable: true });
      throw error;
    } finally {
      this._replaying = false;
    }
  }
  _stateAt(tick) {
    if (this.localFastPath) {
      return void 0;
    }
    const RETAINED = this._history.get(tick);
    if (RETAINED) {
      return RETAINED;
    }
    if (this._interval && !this.resimulating && !this._failure && tick !== this.tick) {
      return this._materialize(tick);
    }
    if (tick !== this.tick || this.resimulating) {
      return void 0;
    }
    if (this._currentState?.tick === tick) {
      return this._currentState;
    }
    if (this._failure?.type === "fatal") {
      return void 0;
    }
    if (this._currentState?.tick !== tick) {
      this._currentState = {
        tick,
        bytes: this._save(),
        inputHash: this._inputHash,
        commandSequences: this._commandSequences
      };
    }
    return this._currentState;
  }
  _stateHash(state) {
    if (!state) {
      return void 0;
    }
    if (state.hash === void 0) {
      state.hash = HASH_BYTES(state.bytes);
      this._metrics.stateHashComputations++;
      this._metrics.hashedStateBytes += state.bytes.length;
    }
    return state.hash;
  }
  _hashInputFrame(tick, inputs, previousHash) {
    const W = this._inputWriter.reset();
    W.u32(tick);
    for (let i = 0; i < inputs.length; i++) {
      const F = inputs[i];
      W.raw(F.input);
      W.u16(F.commands.length);
      for (let c = 0; c < F.commands.length; c++) {
        const C = F.commands[c];
        W.u32(C.sequence);
        W.u16(C.payload.length);
        W.raw(C.payload);
      }
    }
    const DATA = W.data, END = W.offset;
    let h = previousHash >>> 0;
    for (let i = 0; i < END; i++) {
      h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
    }
    return h;
  }
  _event(type, detail = {}) {
    try {
      this.onEvent({
        type,
        tick: this.tick,
        ...detail
      });
    } catch {
    }
  }
  _fail(type, detail = {}) {
    if (this._failure || this.closed) {
      return;
    }
    this._failure = Object.freeze({
      type,
      ...detail
    });
    this._event(type, detail);
  }
  _peerTransition(peer, state, type, detail = {}) {
    if (peer.connectionState === state) {
      return;
    }
    const PREVIOUS = peer.connectionState;
    peer.connectionState = state;
    if (type) {
      this._event(type, {
        peerId: peer.id,
        previous: PREVIOUS,
        state,
        ...detail
      });
    }
  }
  _transportStatus(peer, state) {
    const VALUE = typeof state === "string" ? state : state?.state;
    peer.transportState = VALUE;
    if (VALUE === "closed" || VALUE === "failed") {
      this._peerTransition(peer, "disconnected", "peer-disconnected", {
        reason: "transport-" + VALUE
      });
    } else if (VALUE === "interrupted") {
      this._peerTransition(peer, "interrupted", "peer-interrupted", {
        reason: "transport-interrupted"
      });
    }
  }
  _peerAlive(peer, sequence, now) {
    if (peer.transportState === "closed" || peer.transportState === "failed") {
      return;
    }
    const DELTA = peer.lastReceivedSequence === null ? 1 : sequence - peer.lastReceivedSequence >>> 0;
    if (DELTA === 0 || DELTA >= 2147483648) {
      return;
    }
    peer.lastReceivedSequence = sequence;
    peer.lastReceivedAt = now;
    this._peerTransition(peer, "connected", peer.connectionState === "connecting" ? null : "peer-resumed");
  }
  _peerLiveness(peer, now) {
    if (peer.transportState === "closed" || peer.transportState === "failed") {
      return;
    }
    const SILENCE = Math.max(0, now - peer.lastReceivedAt);
    if (SILENCE >= this.profile.peerTimeoutMs) {
      this._peerTransition(peer, "disconnected", "peer-timeout", {
        silenceMs: SILENCE
      });
    } else if (SILENCE >= this.profile.peerInterruptMs && peer.connectionState !== "disconnected" && // A peer that has not sent a valid packet yet is still joining, not interrupted.
    peer.connectionState !== "connecting") {
      this._peerTransition(peer, "interrupted", "peer-interrupted", {
        reason: "silence",
        silenceMs: SILENCE
      });
    }
  }
  /** 보관할 snapshot 복사본. */
  _save() {
    this._saveView();
    return this._snapshotBuffer.take();
  }
  /** hash·비교에만 쓰는 snapshot 보기. 다음 저장 전까지만 유효합니다. */
  _saveView() {
    const BUFFER = this._snapshotBuffer.reset();
    this.adapter.saveInto(BUFFER);
    const STATE = BUFFER.view();
    if (!STATE.length || STATE.length > this.profile.maxSnapshotBytes) {
      throw new RangeError("snapshot size");
    }
    this._metrics.snapshotSaves++;
    this._metrics.serializedSnapshotBytes += STATE.length;
    return STATE;
  }
  _nextSequence() {
    this._sequence = this._sequence + 1 >>> 0;
    return this._sequence;
  }
  attachTransport(peerId, transport) {
    if (this.localFastPath) {
      throw new Error("transport unavailable in local fast path");
    }
    if (this.closed) {
      throw new Error("session closed");
    }
    if (this._failure) {
      throw new Error("session failed: " + this._failure.type);
    }
    if (peerId === this.localPlayerId || !this.players.includes(peerId) || this._peers.has(peerId)) {
      throw new TypeError("peerId already attached or outside roster");
    }
    if (typeof transport?.send !== "function" || typeof transport.subscribe !== "function") {
      throw new TypeError("Transport capability: send and subscribe");
    }
    const PEER = {
      id: peerId,
      index: this._playerIndex.get(peerId),
      transport,
      ready: false,
      ack: -1,
      tick: 0,
      confirmed: -1,
      clockSequence: null,
      clockAt: 0,
      lastSent: -Infinity,
      lastHello: -Infinity,
      pendingPings: /* @__PURE__ */ new Map(),
      echo: 0,
      rtt: 0,
      jitter: 0,
      hashes: /* @__PURE__ */ new Map(),
      controls: [],
      queuedBytes: 0,
      lastHashQueued: 0,
      lastCompared: 0,
      unsubscribe: null,
      unsubscribeStatus: null,
      connectionState: "connecting",
      transportState: void 0,
      lastReceivedAt: this._clock(),
      lastReceivedSequence: null
    };
    this._peers.set(peerId, PEER);
    let detached = false;
    const CURRENT = () => !this.closed && !detached && this._peers.get(peerId) === PEER;
    PEER.detach = () => {
      if (detached) {
        return;
      }
      detached = true;
      if (this._peers.get(peerId) === PEER) {
        this._peers.delete(peerId);
      }
      const UNSUBSCRIBE = PEER.unsubscribe, UNSUBSCRIBE_STATUS = PEER.unsubscribeStatus;
      PEER.unsubscribe = PEER.unsubscribeStatus = null;
      try {
        UNSUBSCRIBE?.();
      } finally {
        UNSUBSCRIBE_STATUS?.();
      }
    };
    PEER.unsubscribe = transport.subscribe((data) => {
      if (CURRENT()) {
        this.receive(peerId, data);
      }
    });
    PEER.unsubscribeStatus = transport.subscribeStatus?.((state) => {
      if (CURRENT()) {
        this._transportStatus(PEER, state);
      }
    });
    if (transport.state) {
      this._transportStatus(PEER, transport.state);
    }
    this._sendHello(PEER, this._clock());
    return PEER.detach;
  }
  _send(peer, data) {
    try {
      if (peer.transport.send(data) === false) {
        return false;
      }
      this._metrics.sentBytes += data.length;
      return true;
    } catch (error) {
      this._event("transport-error", {
        peerId: peer.id,
        error
      });
      return false;
    }
  }
  _sendHello(peer, now) {
    const W = BEGIN_PACKET(TYPE.HELLO, this._nextSequence(), this._wireTag);
    W.raw(this._hello);
    if (this._send(peer, W.finish())) {
      peer.lastHello = now;
    }
  }
  _queue(peer, data) {
    if (peer.queuedBytes + data.length > this.profile.maxQueuedBytes) {
      return false;
    }
    peer.controls.push(data);
    peer.queuedBytes += data.length;
    return true;
  }
  _commitLocal(tick, input, commands) {
    INTEGER(tick, "session tick limit", 0, MAX_TICK);
    const FRAME = {
      input,
      commands
    };
    const MAP = this._inputs[this._local];
    if (MAP.has(tick)) {
      throw new Error("committed input is immutable");
    }
    MAP.set(tick, FRAME);
    this._through[this._local] = tick;
  }
  queueCommand(payload) {
    return this.submitInput(this._lastLocalInput, {
      commands: [payload]
    }).commandSequences[0];
  }
  _schedulingDelay(now = this._clock(), details) {
    if (this.profile.inputScheduling !== "network") {
      return this.inputDelay;
    }
    const RATE = this.profile.tickRate / 1e3;
    let delay = this.profile.minInputDelayTicks;
    for (const PEER of this._peers.values()) {
      if (PEER.ready) {
        const ONE_WAY_MS = PEER.rtt / 2, JITTER_MARGIN_MS = PEER.jitter / 2 * this.profile.inputJitterMultiplier;
        const LEAD = (ONE_WAY_MS + JITTER_MARGIN_MS + this.profile.inputSafetyMarginMs) * RATE;
        const AGE = PEER.clockSequence === null ? 0 : Math.min(Math.max(0, now - PEER.clockAt), this.profile.heartbeatMs * 2) * RATE;
        const REMOTE_TICK = PEER.clockSequence === null ? this.tick : PEER.tick + AGE + PEER.rtt / 2 * RATE;
        const PEER_LEAD_TICKS = Math.ceil(Math.floor(REMOTE_TICK) + LEAD - this.tick);
        delay = Math.max(delay, Math.ceil(LEAD), PEER_LEAD_TICKS);
        details?.push({
          peerId: PEER.id,
          rttMs: PEER.rtt,
          oneWayMs: ONE_WAY_MS,
          rttJitterMs: PEER.jitter,
          jitterMarginMs: JITTER_MARGIN_MS,
          safetyMarginMs: this.profile.inputSafetyMarginMs,
          reportedTick: PEER.tick,
          reportAgeMs: AGE / RATE,
          estimatedPeerTick: REMOTE_TICK,
          integerPeerTick: Math.floor(REMOTE_TICK),
          leadTicks: LEAD,
          peerLeadTicks: PEER_LEAD_TICKS
        });
      }
    }
    return Math.min(this.profile.maxInputDelayTicks, delay);
  }
  /** Reserve execution ticks at the event boundary; frame sealing cannot move them. */
  submitInput(input, { commands = [] } = {}) {
    return this._submit(input, commands, true);
  }
  /** 가장 늦은 로컬 예약 틱, 없으면 fallback. */
  _lastReservedTick(fallback) {
    let max = fallback;
    for (const TICK of this._localReservations.keys()) {
      if (TICK > max) {
        max = TICK;
      }
    }
    return max;
  }
  // receipt가 false면 바뀌지 않은 입력에 영수증 객체를 만들지 않습니다(틱마다 부르는 _capture 경로).
  _submit(input, commands, receipt) {
    if (this.closed || this._failure) {
      throw new Error("session unavailable");
    }
    const HELD = BYTES(input);
    if (HELD.length !== this.inputSize) {
      throw new RangeError("inputSize");
    }
    if (!Array.isArray(commands) || commands.length > 0 && this._pendingCommands.length + commands.length > this.profile.maxPendingCommands) {
      throw new RangeError("command capacity");
    }
    const PAYLOADS = !commands.length ? NO_PAYLOADS : commands.map((payload) => {
      const VALUE = BYTES(payload);
      if (!VALUE.length || VALUE.length > Math.min(this.profile.maxCommandBytes, CHUNK_SIZE - 1024 - this.inputSize - 6)) {
        throw new RangeError("command capacity");
      }
      return VALUE.slice();
    });
    INTEGER(this._commandSequence + PAYLOADS.length, "command sequence");
    const CHANGED = PAYLOADS.length > 0 || !EQUAL_BYTES(HELD, this._lastLocalInput);
    const SCHEDULE = CHANGED ? {
      policy: this.profile.inputScheduling,
      localTick: this.tick,
      nextOpenTick: this._through[this._local] + 1,
      lastReservedTick: this._lastReservedTick(-1),
      peers: []
    } : void 0;
    const DELAY = this._schedulingDelay(this._clock(), SCHEDULE?.peers);
    if (SCHEDULE) {
      SCHEDULE.delayTicks = DELAY;
    }
    if (this.profile.inputScheduling === "network") {
      this._requestedInputDelay = DELAY;
      if (DELAY !== this.inputDelay) {
        this._applyInputDelay(DELAY);
      }
    }
    const TICK = INTEGER(
      Math.max(this.tick + DELAY, this._through[this._local] + 1, this._lastReservedTick(-Infinity)),
      "input reservation tick",
      0,
      MAX_TICK
    );
    if (!CHANGED) {
      if (!receipt) {
        return void 0;
      }
      return {
        status: "unchanged",
        tick: this.tick,
        executeTick: TICK,
        commandSequences: [],
        commands: []
      };
    }
    const UPDATES = /* @__PURE__ */ new Map(), SCHEDULED = [];
    const FRAME_AT = (t) => {
      if (!UPDATES.has(t)) {
        const PRIOR = this._localReservations.get(t);
        UPDATES.set(t, {
          tick: t,
          input: HELD.slice(),
          commands: PRIOR?.commands.slice() ?? [],
          schedule: {
            ...SCHEDULE,
            executeTick: t
          }
        });
      }
      return UPDATES.get(t);
    };
    FRAME_AT(TICK);
    let target = TICK;
    let sequence = this._commandSequence;
    for (const PAYLOAD of PAYLOADS) {
      let frame = FRAME_AT(target);
      while (frame.commands.length >= this.profile.maxPendingCommands || frame.commands.reduce((n, c) => n + c.payload.length + 6, 0) + PAYLOAD.length + 6 > CHUNK_SIZE - 1024 - this.inputSize) {
        target = INTEGER(
          target + 1,
          "command reservation horizon",
          0,
          Math.min(MAX_TICK, this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks)
        );
        frame = FRAME_AT(target);
      }
      const COMMAND = {
        sequence: ++sequence,
        executeTick: target,
        payload: PAYLOAD
      };
      frame.commands.push(COMMAND);
      SCHEDULED.push(COMMAND);
    }
    this._commandSequence = sequence;
    this._lastLocalInput = HELD.slice();
    this._pendingCommands.push(...SCHEDULED);
    for (const FRAME of UPDATES.values()) {
      this._publishReservation(FRAME);
    }
    return {
      status: "submitted",
      tick: this.tick,
      executeTick: TICK,
      commandSequences: SCHEDULED.map((c) => c.sequence),
      commands: SCHEDULED.map(({ sequence: sequence2, executeTick }) => ({
        sequence: sequence2,
        executeTick
      }))
    };
  }
  _publishReservation(frame) {
    frame.revision = INTEGER(++this._reservationRevision, "input reservation revision", 1, MAX_TICK);
    frame.packet = null;
    this._localReservations.set(frame.tick, frame);
    this._metrics.inputReservations++;
    for (const PEER of this._peers.values()) {
      if (PEER.ready) {
        this._sendReservation(PEER, frame, this._clock());
      }
    }
    this._event("input-submitted", {
      executeTick: frame.tick,
      revision: frame.revision,
      schedule: frame.schedule,
      commands: frame.commands.map(({ sequence, executeTick }) => ({
        sequence,
        executeTick
      }))
    });
  }
  _sendReservation(peer, frame, now) {
    if ((peer.reservationAcks?.get(frame.tick) ?? 0) >= frame.revision) {
      return;
    }
    if (!frame.packet) {
      const W = BEGIN_PACKET(TYPE.INPUT_RESERVATION, this._nextSequence(), this._wireTag);
      W.u32(frame.tick);
      W.u32(frame.revision);
      W.u16(this.inputSize);
      W.raw(frame.input);
      W.u16(frame.commands.length);
      for (let i = 0; i < frame.commands.length; i++) {
        const COMMAND = frame.commands[i];
        W.u32(COMMAND.sequence);
        W.u16(COMMAND.payload.length);
        W.raw(COMMAND.payload);
      }
      frame.packet = W.finish();
    }
    if (this._send(peer, frame.packet)) {
      peer.lastReservationSent = now;
      this._metrics.inputReservationSentBytes += frame.packet.length;
    }
  }
  _receiveReservation(peer, r) {
    const TICK = r.u32(), REVISION = r.u32(), SIZE = r.u16();
    if (!REVISION || REVISION > MAX_TICK || SIZE !== this.inputSize || TICK > MAX_TICK || TICK > this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks) {
      throw new RangeError("input reservation timeline");
    }
    const INPUT_LOCAL = r.raw(SIZE), COUNT = r.u16(), COMMANDS = [];
    if (COUNT > this.profile.maxPendingCommands) {
      throw new RangeError("input reservation commands");
    }
    let previous = 0;
    for (let n = 0; n < COUNT; n++) {
      const SEQUENCE = r.u32(), LENGTH = r.u16();
      if (!SEQUENCE || SEQUENCE <= previous || !LENGTH || LENGTH > this.profile.maxCommandBytes) {
        throw new RangeError("input reservation command order");
      }
      previous = SEQUENCE;
      COMMANDS.push({
        sequence: SEQUENCE,
        executeTick: TICK,
        payload: r.raw(LENGTH)
      });
    }
    r.end();
    const W = BEGIN_PACKET(TYPE.INPUT_RESERVATION_ACK, this._nextSequence(), this._wireTag);
    W.u32(TICK);
    W.u32(REVISION);
    this._send(peer, W.finish());
    const ACTUAL = this._inputs[peer.index].get(TICK);
    if (ACTUAL || TICK < Math.max(0, this.tick - this.profile.stateHistorySize + 1)) {
      return;
    }
    peer.reservations ??= /* @__PURE__ */ new Map();
    peer.reservedCommands ??= /* @__PURE__ */ new Map();
    const PRIOR = peer.reservations.get(TICK);
    if (PRIOR && REVISION <= PRIOR.revision) {
      return;
    }
    for (const COMMAND of COMMANDS) {
      const KNOWN = peer.reservedCommands.get(COMMAND.sequence);
      if (KNOWN && (KNOWN.executeTick !== TICK || !EQUAL_BYTES(KNOWN.payload, COMMAND.payload))) {
        throw new Error("reserved command is immutable");
      }
    }
    if (PRIOR && PRIOR.commands.some(
      (c) => !COMMANDS.some((n) => n.sequence === c.sequence && EQUAL_BYTES(n.payload, c.payload))
    )) {
      throw new Error("reserved command cannot be removed");
    }
    const FRAME = {
      tick: TICK,
      input: INPUT_LOCAL,
      commands: COMMANDS,
      revision: REVISION
    };
    peer.reservations.set(TICK, FRAME);
    for (const COMMAND of COMMANDS) {
      peer.reservedCommands.set(COMMAND.sequence, COMMAND);
    }
    const USED = this._used.get(TICK)?.[peer.index];
    if (USED && !FRAME_EQUAL(USED, FRAME)) {
      if (!this._baseAt(TICK)) {
        this.requestResync(this.confirmedBoundary);
      } else {
        this._rollbackFrom = Math.min(this._rollbackFrom, TICK);
      }
    }
    this._event("input-received", {
      peerId: peer.id,
      executeTick: TICK,
      revision: REVISION,
      provisional: true
    });
  }
  /** Copy unexecuted local commands for a new fixed-roster epoch. */
  exportLocalCommandState({ fromTick = this.confirmedBoundary } = {}) {
    if (this.closed || this.resimulating) {
      throw new Error("local command state is unavailable");
    }
    const BASELINE = this.getCommandSequences(fromTick)[this.localPlayerId];
    const COMMANDS = /* @__PURE__ */ new Map();
    const INCLUDE = (command) => {
      const PRIOR = COMMANDS.get(command.sequence);
      if (PRIOR && (PRIOR.executeTick !== command.executeTick || !EQUAL_BYTES(PRIOR.payload, command.payload))) {
        throw new Error("conflicting local command sequence");
      }
      if (!PRIOR) {
        COMMANDS.set(command.sequence, command);
      }
    };
    for (const [TICK, FRAME] of this._inputs[this._local]) {
      if (TICK >= fromTick) {
        for (const COMMAND of FRAME.commands) {
          INCLUDE(COMMAND);
        }
      }
    }
    for (const COMMAND of this._pendingCommands) {
      INCLUDE(COMMAND);
    }
    const INPUTS = new Map(
      [...this._inputs[this._local]].filter(([tick]) => tick >= fromTick).map(([tick, frame]) => [
        tick,
        {
          tick,
          input: frame.input
        }
      ])
    );
    for (const [TICK, FRAME] of this._localReservations) {
      if (TICK >= fromTick) {
        INPUTS.set(TICK, {
          tick: TICK,
          input: FRAME.input
        });
      }
    }
    return RollbackProtocol.copyLocalCommandState(
      {
        sequence: this._commandSequence,
        lastInput: this._lastLocalInput,
        sealedThrough: this._through[this._local],
        inputs: [...INPUTS.values()].sort((a, b) => a.tick - b.tick),
        commands: [...COMMANDS.values()].sort((a, b) => a.sequence - b.sequence)
      },
      this.inputSize,
      this.profile,
      BASELINE
    );
  }
  /** Command maxima immediately before a confirmed boundary in either mode. */
  getCommandSequences(tick = this.confirmedBoundary) {
    INTEGER(tick, "confirmed command boundary", 0, this.confirmedBoundary);
    if (this.resimulating) {
      throw new Error("confirmed command boundary is unavailable");
    }
    let sequences = tick === this.tick ? this._commandSequences : this._history.get(tick)?.commandSequences;
    if (!sequences) {
      const BASE = this._history.atOrBefore(tick);
      if (BASE) {
        sequences = BASE.commandSequences;
        for (let t = BASE.tick; t < tick; t++) {
          const INPUTS = this.players.map((id, index) => {
            const FRAME = this._inputs[index].get(t);
            return FRAME ? {
              ...FRAME,
              playerId: id
            } : void 0;
          });
          if (INPUTS.some((frame) => !frame)) {
            throw new Error("command boundary inputs expired");
          }
          sequences = RollbackProtocol.executedSequences(sequences, INPUTS);
        }
      }
    }
    if (!sequences) {
      throw new Error("command boundary expired");
    }
    return Object.fromEntries(sequences);
  }
  setInputDelay(ticks) {
    INTEGER(ticks, "input delay", this.profile.minInputDelayTicks, this.profile.maxInputDelayTicks);
    this._requestedInputDelay = ticks;
    if (ticks > this.inputDelay) {
      this._applyInputDelay(ticks);
    }
  }
  _applyInputDelay(ticks) {
    const PREVIOUS = this.inputDelay;
    this._inputDelay = ticks;
    this._event("input-delay", {
      previous: PREVIOUS,
      value: ticks
    });
  }
  _sealLocal(tick, fallback) {
    const RESERVED = this._localReservations.get(tick);
    const INPUT_LOCAL = RESERVED?.input ?? fallback;
    let commands = NO_COMMANDS;
    const PENDING = this._pendingCommands;
    if (PENDING.length) {
      let due = 0;
      for (let i = 0; i < PENDING.length; i++) {
        if (PENDING[i].executeTick < tick) {
          throw new Error("reserved command missed its execution tick");
        }
        if (PENDING[i].executeTick === tick) {
          due++;
        }
      }
      if (due) {
        commands = [];
        let kept2 = 0;
        for (let i = 0; i < PENDING.length; i++) {
          if (PENDING[i].executeTick === tick) {
            commands.push(PENDING[i]);
          } else {
            PENDING[kept2++] = PENDING[i];
          }
        }
        PENDING.length = kept2;
      }
    }
    this._commitLocal(tick, INPUT_LOCAL, commands);
    this._localReservations.delete(tick);
    this._localCapture = {
      sequence: ++this._localCaptureSequence,
      captureTick: this.tick,
      executeTick: tick,
      input: INPUT_LOCAL,
      commands
    };
    const CAPTURES = this._localCaptures, MIN_TICK = Math.max(0, this.tick - 1);
    CAPTURES.push(this._localCapture);
    let kept = 0;
    for (let i = 0; i < CAPTURES.length; i++) {
      if (CAPTURES[i].executeTick >= MIN_TICK) {
        CAPTURES[kept++] = CAPTURES[i];
      }
    }
    CAPTURES.length = kept;
    return INPUT_LOCAL;
  }
  _capture(input) {
    this._submit(input, NO_PAYLOADS, false);
    if (this._captureTick === this.tick) {
      return;
    }
    this._captureTick = this.tick;
    const THROUGH = this._through[this._local];
    let held = this._inputs[this._local].get(THROUGH)?.input ?? this._lastLocalInput;
    if (this.profile.inputScheduling === "configured" && this._requestedInputDelay < this.inputDelay && EQUAL_BYTES(this._lastLocalInput, held) && !this._pendingCommands.length) {
      this._applyInputDelay(this.inputDelay - 1);
    }
    const TARGET = INTEGER(this.tick + this.inputDelay, "session tick limit", 0, MAX_TICK);
    for (let t = THROUGH + 1; t <= TARGET; t++) {
      held = this._sealLocal(t, held);
    }
  }
  releaseInput() {
    if (this.closed || this._failure) {
      return;
    }
    const RECEIPT = this.submitInput(new Uint8Array(this.inputSize));
    let held = this._inputs[this._local].get(this._through[this._local])?.input ?? this._lastLocalInput;
    for (let t = this._through[this._local] + 1; t <= RECEIPT.executeTick; t++) {
      held = this._sealLocal(t, held);
    }
    for (const PEER of this._peers.values()) {
      if (PEER.ready) {
        this._sendInputs(PEER);
      }
    }
    this._event("input-release", {
      executeTick: RECEIPT.executeTick
    });
  }
  _sendInputs(peer) {
    const MAP = this._inputs[this._local];
    const FIRST = peer.ack + 1;
    if (!MAP.has(FIRST)) {
      return;
    }
    let count = 0;
    let cost = HEADER + 16;
    for (; count < 128; count++) {
      const F = MAP.get(FIRST + count);
      if (!F) {
        break;
      }
      let n = 7 + this.inputSize;
      for (let c = 0; c < F.commands.length; c++) {
        n += 6 + F.commands[c].payload.length;
      }
      if (cost + n > CHUNK_SIZE) {
        break;
      }
      cost += n;
    }
    if (!count) {
      return;
    }
    const W = BEGIN_PACKET(TYPE.INPUT, this._nextSequence(), this._wireTag);
    W.u32(FIRST);
    W.u16(count);
    W.u16(this.inputSize);
    W.i32(this._through[peer.index]);
    W.u32(this.tick);
    for (let i = 0; i < count; ) {
      const F = MAP.get(FIRST + i);
      let run = 1;
      while (i + run < count) {
        const NEXT = MAP.get(FIRST + i + run);
        if (NEXT.commands.length || !EQUAL_BYTES(F.input, NEXT.input)) {
          break;
        }
        run++;
      }
      W.u16(run);
      W.raw(F.input);
      W.u16(F.commands.length);
      for (let c = 0; c < F.commands.length; c++) {
        const C = F.commands[c];
        W.u32(C.sequence);
        W.u16(C.payload.length);
        W.raw(C.payload);
      }
      i += run;
    }
    this._send(peer, W.finish());
  }
  _sendClock(peer, now, replyTo) {
    const ID = this._nextSequence();
    const W = BEGIN_PACKET(TYPE.CLOCK, ID, this._wireTag);
    W.u32(this.tick);
    W.i32(this.confirmedTick);
    W.i32(this._through[peer.index]);
    W.u32(replyTo ?? 0);
    W.u8(replyTo === void 0 ? 0 : 1);
    const DATA = W.finish();
    if (this._send(peer, DATA)) {
      if (replyTo === void 0) {
        peer.pendingPings.set(ID, now);
        peer.lastSent = now;
      }
      while (peer.pendingPings.size > 32) {
        peer.pendingPings.delete(peer.pendingPings.keys().next().value);
      }
    }
  }
  poll(now = this._clock()) {
    if (this.closed || this._failure) {
      return;
    }
    if (!Number.isFinite(now)) {
      throw new TypeError("network time");
    }
    for (const PEER of this._peers.values()) {
      this._peerLiveness(PEER, now);
      if (!PEER.ready) {
        if (now - PEER.lastHello >= this.profile.heartbeatMs) {
          this._sendHello(PEER, now);
        }
        continue;
      }
      if (now - (PEER.lastReservationSent ?? -Infinity) >= this.profile.heartbeatMs) {
        for (const FRAME of this._localReservations.values()) {
          this._sendReservation(PEER, FRAME, now);
        }
      }
      if (now - PEER.lastSent >= this.profile.heartbeatMs) {
        this._sendInputs(PEER);
        this._sendClock(PEER, now);
      }
      let sent = 0;
      while (PEER.controls.length && sent < 65536) {
        const DATA = PEER.controls[0];
        if (!this._send(PEER, DATA)) {
          break;
        }
        PEER.controls.shift();
        PEER.queuedBytes -= DATA.length;
        sent += DATA.length;
      }
    }
    if (this._incomingSnapshot && now - this._incomingSnapshot.started > this.profile.recoveryTimeoutMs) {
      this._rejectSnapshot("snapshot timeout");
    }
    if (this._requestedRecovery && now - this._requestedRecovery.at > this.profile.recoveryTimeoutMs) {
      this._requestedRecovery = null;
      this._event("recovery-timeout");
      this._recoveryExhausted("timeout");
    }
    if (this._failure) {
      return;
    }
    if (this.resimulating) {
      this._rollback();
    }
    if (this._failure) {
      return;
    }
    this._adapt(now);
    this._sendHashes();
    this._checkHashes();
    this._recordConfirmed();
  }
  receive(peerId, data, now = this._clock()) {
    if (this.closed || this._failure) {
      return false;
    }
    const PEER = this._peers.get(peerId);
    if (!PEER || PEER.transportState === "closed" || PEER.transportState === "failed") {
      return false;
    }
    try {
      const B = BYTES(data);
      if (B.length < HEADER || B.length > CHUNK_SIZE) {
        throw new RangeError("packet size");
      }
      const R = new Reader(B);
      if (R.u32() !== MAGIC) {
        throw new Error("protocol magic");
      }
      const PROTOCOL_VERSION_LOCAL = R.u8();
      if (PROTOCOL_VERSION_LOCAL !== PROTOCOL_VERSION) {
        this._event("version-mismatch", {
          peerId,
          field: "protocol",
          expected: PROTOCOL_VERSION,
          received: PROTOCOL_VERSION_LOCAL
        });
        throw new Error("protocol version");
      }
      const TYPE_LOCAL = R.u8();
      if (R.u16() !== this._wireTag) {
        throw new Error("reserved header");
      }
      const SEQUENCE = R.u32();
      this._metrics.receivedBytes += B.length;
      if (TYPE_LOCAL === TYPE.HELLO) {
        const HELLO_LOCAL = R.raw(B.length - HEADER);
        R.end();
        if (!EQUAL_BYTES(HELLO_LOCAL, this._hello)) {
          const EXPECTED = JSON.parse(DECODER.decode(this._hello)), RECEIVED = JSON.parse(DECODER.decode(HELLO_LOCAL));
          const FIELDS = [.../* @__PURE__ */ new Set([...Object.keys(EXPECTED), ...Object.keys(RECEIVED ?? {})])].filter(
            (field) => JSON.stringify(EXPECTED[field]) !== JSON.stringify(RECEIVED?.[field])
          );
          if (!FIELDS.length) {
            throw new Error("noncanonical HELLO");
          }
          const TYPE_LOCAL2 = FIELDS.some(
            (field) => ["protocol", "library", "simulationVersion"].includes(field)
          ) ? "version-mismatch" : "handshake-mismatch";
          this._fail(TYPE_LOCAL2, {
            peerId,
            fields: Object.freeze(FIELDS),
            mismatches: Object.freeze(
              FIELDS.map(
                (field) => Object.freeze({
                  field,
                  expected: EXPECTED[field],
                  received: RECEIVED?.[field]
                })
              )
            )
          });
          return false;
        }
        const WAS_READY = PEER.ready;
        PEER.ready = true;
        this._peerAlive(PEER, SEQUENCE, now);
        if (!WAS_READY) {
          this._sendHello(PEER, now);
          this._event("peer-ready", {
            peerId
          });
        }
        return true;
      }
      if (!PEER.ready) {
        return false;
      }
      if (TYPE_LOCAL === TYPE.INPUT) {
        this._receiveInputs(PEER, R, SEQUENCE, now);
      } else if (TYPE_LOCAL === TYPE.INPUT_RESERVATION) {
        this._receiveReservation(PEER, R);
        this._metrics.inputReservationReceivedBytes += B.length;
      } else if (TYPE_LOCAL === TYPE.INPUT_RESERVATION_ACK) {
        const TICK = R.u32(), REVISION = R.u32();
        R.end();
        if (!REVISION || REVISION > this._reservationRevision || TICK > MAX_TICK) {
          throw new RangeError("input reservation acknowledgement");
        }
        PEER.reservationAcks ??= /* @__PURE__ */ new Map();
        PEER.reservationAcks.set(TICK, Math.max(PEER.reservationAcks.get(TICK) ?? 0, REVISION));
      } else if (TYPE_LOCAL === TYPE.CLOCK) {
        this._receiveClock(PEER, R, SEQUENCE, now);
      } else if (TYPE_LOCAL === TYPE.HASH) {
        const TICK = R.u32(), HASH_LOCAL = R.u32(), INPUT_HASH = R.u32();
        const KIND = this._interval ? R.u8() : 0;
        if (KIND > 2) {
          throw new Error("checkpoint hash kind");
        }
        const OFFER = this._interval && KIND === 0 ? RollbackProtocol.readOffer(R) : void 0;
        R.end();
        if (TICK <= this.tick + this.profile.stateHistorySize && TICK >= Math.max(0, this.tick - this.profile.stateHistorySize + 1)) {
          PEER.hashes.set(TICK, {
            kind: KIND,
            offer: OFFER,
            hash: HASH_LOCAL,
            inputHash: INPUT_HASH
          });
        }
      } else if (TYPE_LOCAL === TYPE.REQUEST) {
        const TICK = R.u32();
        const OFFER = this._interval ? RollbackProtocol.readOffer(R) : void 0;
        R.end();
        this._sendSnapshot(PEER, TICK, OFFER);
      } else if (TYPE_LOCAL === TYPE.BEGIN) {
        this._beginSnapshot(PEER, R, now);
      } else if (TYPE_LOCAL === TYPE.CHUNK) {
        this._snapshotChunk(PEER, R);
      } else {
        throw new Error("unknown packet type");
      }
      this._peerAlive(PEER, SEQUENCE, now);
      if (this.resimulating && !this._replaying && (!this._requestedRecovery || this._interval)) {
        this._rollback();
      }
      return true;
    } catch (error) {
      this._metrics.rejectedPackets++;
      this._event("protocol-error", {
        peerId,
        error
      });
      return false;
    }
  }
  _receiveInputs(peer, r, sequence, now) {
    const FIRST = r.u32(), COUNT = r.u16(), SIZE = r.u16(), ACK = r.i32(), SIM_TICK = r.u32();
    if (!COUNT || COUNT > 128 || SIZE !== this.inputSize || FIRST + COUNT - 1 > MAX_TICK || FIRST + COUNT > this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks + 1) {
      throw new RangeError("input timeline");
    }
    if (ACK < -1 || ACK > this._through[this._local]) {
      throw new RangeError("ack");
    }
    const INCOMING = [];
    while (INCOMING.length < COUNT) {
      const RUN = r.u16();
      if (!RUN || INCOMING.length + RUN > COUNT) {
        throw new RangeError("input run");
      }
      const INPUT_LOCAL = r.rawView(SIZE), N = r.u16(), COMMANDS = N ? [] : NO_COMMANDS;
      if (N > this.profile.maxPendingCommands) {
        throw new RangeError("command count");
      }
      let previous = 0;
      for (let i = 0; i < N; i++) {
        const SEQUENCE = r.u32(), LEN = r.u16();
        if (!SEQUENCE || SEQUENCE <= previous || !LEN || LEN > this.profile.maxCommandBytes) {
          throw new RangeError("command shape/order");
        }
        previous = SEQUENCE;
        COMMANDS.push({
          sequence: SEQUENCE,
          executeTick: FIRST + INCOMING.length,
          payload: r.raw(LEN)
        });
      }
      INCOMING.push({
        input: INPUT_LOCAL,
        commands: COMMANDS
      });
      for (let j = 1; j < RUN; j++) {
        INCOMING.push({
          input: INPUT_LOCAL,
          commands: NO_COMMANDS
        });
      }
    }
    r.end();
    const MAP = this._inputs[peer.index];
    for (let i = 0; i < COUNT; i++) {
      const INCOMING_COMMANDS = INCOMING[i].commands;
      for (let c = 0; c < INCOMING_COMMANDS.length; c++) {
        const COMMAND = INCOMING_COMMANDS[c];
        const RESERVED = peer.reservedCommands?.get(COMMAND.sequence);
        if (RESERVED && (RESERVED.executeTick !== FIRST + i || !EQUAL_BYTES(RESERVED.payload, COMMAND.payload))) {
          throw new Error("canonical command moved its reserved tick");
        }
      }
      const PRIOR_RESERVATION = peer.reservations?.get(FIRST + i);
      if (PRIOR_RESERVATION?.commands.some(
        (c) => !INCOMING[i].commands.some(
          (n) => n.sequence === c.sequence && EQUAL_BYTES(n.payload, c.payload)
        )
      )) {
        throw new Error("canonical command missing reservation");
      }
      const OLD = MAP.get(FIRST + i);
      if (OLD && !FRAME_EQUAL(OLD, INCOMING[i])) {
        if (this.profile.mode === "lockstep" && FIRST + i < this.tick) {
          this._fail("desync-unrecoverable", {
            reason: "conflicting-confirmed-input",
            peerId: peer.id,
            inputTick: FIRST + i
          });
        }
        throw new Error("conflicting committed input");
      }
    }
    peer.ack = Math.max(peer.ack, ACK);
    if (peer.progressSequence === void 0 || sequence - peer.progressSequence >>> 0 < 2147483648 && sequence !== peer.progressSequence) {
      peer.progressSequence = sequence;
      peer.tick = SIM_TICK;
      peer.clockAt = now;
    }
    const OLDEST = Math.max(0, this.tick - this.profile.stateHistorySize + 1);
    let viewed = null, owned = null;
    for (let i = 0; i < COUNT; i++) {
      const T = FIRST + i;
      if (MAP.has(T) || T < OLDEST) {
        continue;
      }
      peer.reservedCommands ??= /* @__PURE__ */ new Map();
      const FRAME = INCOMING[i];
      for (let c = 0; c < FRAME.commands.length; c++) {
        peer.reservedCommands.set(FRAME.commands[c].sequence, FRAME.commands[c]);
      }
      if (FRAME.input !== viewed) {
        viewed = FRAME.input;
        owned = viewed.slice();
      }
      FRAME.input = owned;
      MAP.set(T, FRAME);
      peer.reservations?.delete(T);
      this._window.received++;
      if (T < this.tick) {
        this._window.late++;
      }
      const USED = this._used.get(T)?.[peer.index];
      if (USED && T < this.tick && !FRAME_EQUAL(USED, INCOMING[i])) {
        if (this.profile.mode === "lockstep") {
          this._fail("desync-unrecoverable", {
            reason: "conflicting-confirmed-input",
            peerId: peer.id,
            inputTick: T
          });
          return;
        }
        if (!this._baseAt(T)) {
          this._event("history-exhausted", {
            inputTick: T
          });
          this.requestResync(Math.min(this.confirmedTick + 1, this.tick));
        } else {
          this._rollbackFrom = Math.min(this._rollbackFrom, T);
        }
      }
    }
    let through = this._through[peer.index];
    while (MAP.has(through + 1)) {
      through++;
    }
    this._through[peer.index] = through;
  }
  _receiveClock(peer, r, sequence, now) {
    const TICK = r.u32(), CONFIRMED = r.i32(), ACK = r.i32(), ECHO = r.u32(), REPLY = r.u8();
    r.end();
    if (REPLY > 1) {
      throw new RangeError("clock reply flag");
    }
    if (TICK > MAX_TICK + 1 || CONFIRMED < -1 || CONFIRMED > ACK || ACK < -1 || ACK > this._through[this._local]) {
      throw new RangeError("clock/ack");
    }
    const FRESH = peer.clockSequence === null || sequence - peer.clockSequence >>> 0 < 2147483648 && sequence !== peer.clockSequence;
    if (!FRESH) {
      return;
    }
    peer.clockSequence = sequence;
    peer.confirmed = CONFIRMED;
    if (peer.progressSequence === void 0 || sequence - peer.progressSequence >>> 0 < 2147483648 && sequence !== peer.progressSequence) {
      peer.progressSequence = sequence;
      peer.tick = TICK;
      peer.clockAt = now;
    }
    peer.ack = Math.max(peer.ack, ACK);
    peer.echo = sequence;
    if (!REPLY) {
      this._sendClock(peer, now, sequence);
    }
    const SENT = REPLY ? peer.pendingPings.get(ECHO) : void 0;
    if (SENT !== void 0 && now >= SENT) {
      const SAMPLE = now - SENT;
      peer.pendingPings.delete(ECHO);
      const DIFFERENCE = Math.abs(SAMPLE - peer.rtt);
      peer.rtt = peer.rtt ? peer.rtt * 0.875 + SAMPLE * 0.125 : SAMPLE;
      peer.jitter = peer.jitter * 0.75 + (peer.rtt === SAMPLE ? 0 : DIFFERENCE * 0.25);
      let rtt = -Infinity, jitter = -Infinity;
      for (const PEER of this._peers.values()) {
        rtt = Math.max(rtt, PEER.rtt);
        jitter = Math.max(jitter, PEER.jitter);
      }
      this._metrics.smoothedRTT = rtt;
      this._metrics.jitter = jitter;
    }
  }
  // 돌려주는 frame은 내부 원본 bytes를 참조합니다. 어댑터에는 runSimulationFrame이 복사본을 넘기고,
  // 기록(_used·리플레이)은 이 원본을 고치지 않고 보관합니다. 순서는 this.players와 같습니다.
  _resolve(tick) {
    const OUT = new Array(this.players.length);
    for (let i = 0; i < this.players.length; i++) {
      const PLAYER_ID = this.players[i], ACTUAL = this._inputs[i].get(tick);
      if (ACTUAL) {
        OUT[i] = {
          playerId: PLAYER_ID,
          input: ACTUAL.input,
          commands: ACTUAL.commands,
          predicted: false
        };
        continue;
      }
      if (this.profile.mode === "lockstep") {
        throw new Error("lockstep input is not confirmed");
      }
      const RESERVED = this._peers.get(PLAYER_ID)?.reservations?.get(tick);
      if (RESERVED) {
        OUT[i] = {
          playerId: PLAYER_ID,
          input: RESERVED.input,
          commands: RESERVED.commands,
          predicted: true
        };
        continue;
      }
      let prior = this._used.get(tick - 1)?.[i]?.input ?? this._neutral;
      const POLICY = this.profile.predictionPolicy;
      if (typeof POLICY === "function") {
        prior = BYTES(
          POLICY({
            playerId: PLAYER_ID,
            tick,
            previousInput: prior.slice(),
            lastConfirmedTick: this._through[i]
          })
        ).slice();
      } else if (POLICY === "neutral") {
        prior = this._neutral;
      }
      if (prior.length !== this.inputSize) {
        throw new RangeError("predictor inputSize");
      }
      OUT[i] = {
        playerId: PLAYER_ID,
        input: prior,
        commands: NO_COMMANDS,
        predicted: true
      };
    }
    return OUT;
  }
  _restoreConfirmedBoundary(tick) {
    const BASE = this._history.atOrBefore(tick);
    if (!BASE) {
      throw new Error("lockstep recovery base expired");
    }
    this.adapter.load(BASE.bytes.slice());
    for (let t = BASE.tick; t < tick; t++) {
      RUN_SIMULATION_FRAME(this.adapter, {
        tick: t,
        tickRate: this.profile.tickRate,
        inputs: this._resolve(t),
        resimulating: true,
        recovering: true
      });
    }
  }
  _replayFrameBytes(inputs) {
    let n = 16;
    for (let i = 0; i < inputs.length; i++) {
      const F = inputs[i];
      n += F.input.length;
      for (let c = 0; c < F.commands.length; c++) {
        n += F.commands[c].payload.length + 12;
      }
    }
    return n;
  }
  _step(inputs, resimulating, maintenance = false, repairTick = -1) {
    const BEFORE = this._history?.get(this.tick);
    const TICK = this.tick, LOCKSTEP = this.profile.mode === "lockstep";
    INTEGER(TICK, "session tick limit", 0, MAX_TICK);
    if (LOCKSTEP && this._recordReplay && this._replayBytes + this._replayFrameBytes(inputs) > this.profile.maxReplayBytes) {
      this._replayFinalHash = this.localFastPath ? HASH_BYTES(this._saveView()) : this._stateHash(this._stateAt(TICK));
      this._recordReplay = false;
      this._event("replay-capacity");
    }
    try {
      RUN_SIMULATION_FRAME(this.adapter, {
        tick: TICK,
        tickRate: this.profile.tickRate,
        inputs,
        resimulating,
        ...maintenance ? { maintenance: true } : {}
      });
      const INPUT_HASH = this.localFastPath ? this._inputHash : this._hashInputFrame(TICK, inputs, this._inputHash);
      const COMMAND_SEQUENCES = RollbackProtocol.executedSequences(this._commandSequences, inputs);
      if (!this.localFastPath && (resimulating ? TICK + 1 === repairTick : this._checkpointDue(TICK + 1))) {
        const STATE = this._save();
        this._history.put({
          tick: TICK + 1,
          bytes: STATE,
          inputHash: INPUT_HASH,
          commandSequences: COMMAND_SEQUENCES
        });
      }
      if (!LOCKSTEP) {
        this._used.set(TICK, inputs);
      }
      if (this.localFastPath && this._recordReplay) {
        this._replay.push(TICK, inputs);
        this._replayBytes += this._replayFrameBytes(inputs);
      }
      this._tick++;
      this._inputHash = INPUT_HASH;
      this._currentState = null;
      const LOCAL_FRAME = inputs[this._local];
      if (LOCAL_FRAME) {
        this._localExecutedInput = LOCAL_FRAME.input;
      }
      this._commandSequences = COMMAND_SEQUENCES;
    } catch (error) {
      if (this.localFastPath) {
        this._currentState = null;
        this._fail("fatal", {
          error,
          restoreUnavailable: true
        });
        throw error;
      }
      try {
        if (BEFORE) {
          this.adapter.load(BEFORE.bytes.slice());
        } else if (this._interval) {
          this._restoreUsed(this._baseAt(TICK), TICK);
        } else if (LOCKSTEP) {
          this._restoreConfirmedBoundary(TICK);
        }
        if (LOCKSTEP) {
          this._currentState = {
            tick: TICK,
            bytes: this._save(),
            inputHash: this._inputHash
          };
        }
      } catch (restoreError) {
        this._currentState = null;
        this._fail("fatal", {
          error,
          restoreError
        });
        throw error;
      }
      this._fail("fatal", {
        error
      });
      throw error;
    }
  }
  _rollback() {
    const STARTED = NOW_MS();
    let reconciled;
    this._replaying = true;
    try {
      const DIRTY = this._rollbackFrom;
      if (DIRTY !== Infinity) {
        const TARGET = this.tick;
        const CHANGED = Math.min(this._rollbackFrom, TARGET);
        const SAVED = this._baseAt(DIRTY);
        if (!SAVED) {
          throw new Error("rollback state expired");
        }
        const FROM = SAVED.tick;
        const REPAIR = this._repairTick(FROM, TARGET);
        this.adapter.load(SAVED.bytes.slice());
        this._tick = FROM;
        this._inputHash = SAVED.inputHash;
        this._commandSequences = SAVED.commandSequences;
        this._history.invalidateAfter(FROM);
        this._rollbackFrom = Infinity;
        this._metrics.rollbacks++;
        this._window.rollback++;
        this._metrics.maxRollbackDepth = Math.max(this._metrics.maxRollbackDepth, TARGET - FROM);
        this._window.depth = Math.max(this._window.depth, TARGET - FROM);
        const RANGE = {
          from: CHANGED,
          target: TARGET,
          restoredFrom: FROM
        };
        this._event("rollback", RANGE);
        REPLAY_TICKS(FROM, TARGET, (tick) => {
          const INPUTS = tick < CHANGED && tick > this.confirmedTick ? this._used.get(tick) : this._resolve(tick);
          this._step(INPUTS, true, tick < CHANGED, REPAIR);
          this._metrics.resimulatedTicks++;
        });
        reconciled = RANGE;
      }
      return true;
    } finally {
      this._replaying = false;
      this._metrics.latestResimulationMs = NOW_MS() - STARTED;
      this._window.cost += this._metrics.latestResimulationMs;
      this._window.costSamples++;
      if (reconciled) {
        this._event("reconciled", reconciled);
      }
    }
  }
  _frameAdvantage(now) {
    let advantage = -Infinity;
    for (const PEER of this._peers.values()) {
      if (PEER.ready && PEER.clockSequence !== null) {
        const AGE = Math.max(0, Math.min(1e3 / this.profile.tickRate, now - PEER.clockAt));
        const ESTIMATED = PEER.tick + (AGE + PEER.rtt / 2) * this.profile.tickRate / 1e3;
        advantage = Math.max(advantage, this.tick - ESTIMATED);
      }
    }
    return Number.isFinite(advantage) ? advantage : 0;
  }
  advance(input = this._lastLocalInput) {
    if (this.closed) {
      throw new Error("session closed");
    }
    const NOW = this._clock();
    this.poll(NOW);
    if (this._failure) {
      return {
        status: "failed",
        tick: this.tick,
        failure: this.failure
      };
    }
    const CONNECTION = this._worstConnection();
    if (CONNECTION) {
      return {
        status: CONNECTION,
        tick: this.tick
      };
    }
    if (this._requestedRecovery) {
      return {
        status: "recovering",
        tick: this.tick
      };
    }
    if (this.resimulating) {
      return {
        status: "resimulating",
        tick: this.tick
      };
    }
    this._capture(input);
    for (const PEER of this._peers.values()) {
      if (PEER.ready) {
        this._sendInputs(PEER);
      }
    }
    if (!this.ready) {
      return {
        status: "synchronizing",
        tick: this.tick
      };
    }
    const ADVANTAGE = this._frameAdvantage(NOW);
    const THRESHOLD = this.profile.tickDriftThreshold;
    const HOLD = this.profile.pacingPolicy === "hold" && ADVANTAGE > THRESHOLD || this.profile.pacingPolicy === "dilation" && ADVANTAGE > Math.max(4, THRESHOLD * 3);
    if (HOLD) {
      this._metrics.holds++;
      return {
        status: "held",
        tick: this.tick
      };
    }
    if (this.profile.mode === "lockstep" && !this._allInputsAt(this.tick)) {
      this._metrics.stalls++;
      this._window.stall++;
      return {
        status: "stalled",
        tick: this.tick
      };
    }
    const INPUTS = this._resolve(this.tick);
    let predicted = false;
    for (let i = 0; i < INPUTS.length; i++) {
      predicted ||= INPUTS[i].predicted;
    }
    const PREDICTED = predicted;
    const MIN_ACK = this._minAck();
    if (PREDICTED && this.tick - (this.confirmedTick + 1) >= this.profile.rollbackWindowTicks || this._through[this._local] - MIN_ACK >= this.profile.stateHistorySize * 4) {
      this._metrics.stalls++;
      this._window.stall++;
      return {
        status: "stalled",
        tick: this.tick
      };
    }
    this._step(INPUTS, false);
    this._window.advances++;
    if (PREDICTED) {
      this._metrics.predictedTicks++;
    }
    this._recordConfirmed();
    this._sendHashes();
    this._checkHashes();
    this._prune();
    return {
      status: "advanced",
      tick: this.tick
    };
  }
  _allInputsAt(tick) {
    for (let i = 0; i < this._inputs.length; i++) {
      if (!this._inputs[i].has(tick)) {
        return false;
      }
    }
    return true;
  }
  /** 연결된 peer가 받았다고 알린 로컬 입력 틱의 최솟값, peer가 없으면 현재 tick. */
  _minAck() {
    if (!this._peers.size) {
      return this.tick;
    }
    let min = Infinity;
    for (const PEER of this._peers.values()) {
      if (PEER.ack < min) {
        min = PEER.ack;
      }
    }
    return min;
  }
  _adapt(now) {
    if (this._lastAdaptation === null) {
      this._lastAdaptation = now;
      return;
    }
    if (now - this._lastAdaptation < this.profile.adaptationIntervalMs) {
      return;
    }
    const SECONDS = (now - this._lastAdaptation) / 1e3;
    this._lastAdaptation = now;
    const W = this._window;
    const LATE_RATE = W.received ? W.late / W.received : 0;
    this._metrics.lateInputRate = this._metrics.lateInputRate * 0.75 + LATE_RATE * 0.25;
    this._metrics.rollbackFrequency = this._metrics.rollbackFrequency * 0.75 + W.rollback / SECONDS * 0.25;
    this._metrics.stallFrequency = this._metrics.stallFrequency * 0.75 + W.stall / SECONDS * 0.25;
    const COST = W.costSamples ? W.cost / W.costSamples : 0;
    this._metrics.resimulationCostMs = this._metrics.resimulationCostMs * 0.75 + COST * 0.25;
    if (this.profile.adaptiveInputDelay && this.profile.inputScheduling === "configured") {
      const MEASURED = Math.ceil(
        (this._metrics.smoothedRTT / 2 + 2 * this._metrics.jitter) * this.profile.tickRate / 1e3
      );
      const PRESSURE = this._metrics.lateInputRate > 0.1 || this._metrics.rollbackFrequency > 2 || W.depth > 3 || this._metrics.stallFrequency > 2 || this._metrics.resimulationCostMs > 1e3 / this.profile.tickRate;
      if (PRESSURE || MEASURED > this.inputDelay + 1) {
        this.setInputDelay(Math.min(this.profile.maxInputDelayTicks, Math.max(this.inputDelay + 1, MEASURED)));
        this._stableWindows = 0;
      } else if (W.advances > 0 && !W.late && !W.stall && MEASURED <= this.inputDelay - 1) {
        if (++this._stableWindows >= 3) {
          this.setInputDelay(Math.max(this.profile.minInputDelayTicks, this.inputDelay - 1));
          this._stableWindows = 0;
        }
      } else {
        this._stableWindows = 0;
      }
    }
    if (this.profile.pacingPolicy === "dilation") {
      const DRIFT = this._frameAdvantage(now);
      const TARGET = Math.abs(DRIFT) < 0.5 ? 1 : Math.max(0.98, Math.min(1.05, 1 + DRIFT * 5e-3));
      const CHANGE = Math.max(-5e-3, Math.min(5e-3, (TARGET - this._pace) * 0.2));
      this._pace = Math.max(0.98, Math.min(1.05, this._pace + CHANGE));
    }
    this._window = {
      advances: 0,
      received: 0,
      late: 0,
      depth: 0,
      rollback: 0,
      stall: 0,
      cost: 0,
      costSamples: 0
    };
  }
  _queueHash(peer, state, kind = 0) {
    const W = BEGIN_PACKET(TYPE.HASH, this._nextSequence(), this._wireTag);
    W.u32(state.tick);
    W.u32(this._stateHash(state));
    W.u32(state.inputHash);
    if (this._interval) {
      W.u8(kind);
      if (kind === 0) {
        RollbackProtocol.writeOffer(W, this._checkpointOffer(state.tick));
      }
    }
    return this._queue(peer, W.finish());
  }
  _sendHashes() {
    if (this.localFastPath || this.resimulating) {
      return;
    }
    const T = this._boundaryAtOrBefore(this.confirmedBoundary, this.profile.checksumInterval);
    if (T <= 0) {
      return;
    }
    for (const PEER of this._peers.values()) {
      if (!PEER.ready || PEER.lastHashQueued >= T) {
        continue;
      }
      const S = this._interval ? this._baseAt(T) : this._history.get(T);
      if (this._interval && (!S || S.tick <= PEER.lastCompared)) {
        this._event("checkpoint-deferred", { peerId: PEER.id, at: T });
        PEER.lastHashQueued = T;
      } else if (S && this._queueHash(PEER, S)) {
        PEER.lastHashQueued = T;
      }
    }
  }
  _checkHashes() {
    if (this.localFastPath || this.resimulating) {
      return;
    }
    for (const PEER of this._peers.values()) {
      for (const [TICK, REMOTE] of PEER.hashes) {
        if (TICK > Math.min(this.tick, this.confirmedTick + 1)) {
          continue;
        }
        const LOCAL = this._history.get(TICK);
        if (!LOCAL) {
          if (this._interval) {
            const COMMON = REMOTE.offer && this._commonCheckpoint(TICK, REMOTE.offer);
            if (COMMON && COMMON.tick > PEER.lastCompared) {
              if (!this._queueHash(PEER, COMMON, 1)) {
                continue;
              }
            } else {
              this._event("checkpoint-deferred", { peerId: PEER.id, at: TICK });
            }
          }
          PEER.hashes.delete(TICK);
          continue;
        }
        if (REMOTE.kind === 1 && !this._queueHash(PEER, LOCAL, 2)) {
          continue;
        }
        if (this._interval && TICK <= PEER.lastCompared) {
          PEER.hashes.delete(TICK);
          continue;
        }
        if (LOCAL.inputHash !== REMOTE.inputHash) {
          PEER.hashes.delete(TICK);
          this._event("input-history-mismatch", {
            peerId: PEER.id,
            at: TICK
          });
          if (this.profile.mode === "lockstep") {
            this._fail("desync-unrecoverable", {
              reason: "input-history-mismatch",
              peerId: PEER.id,
              at: TICK
            });
          }
          continue;
        }
        if (this._stateHash(LOCAL) !== REMOTE.hash) {
          if (!REMOTE.notified) {
            REMOTE.notified = true;
            this._metrics.hashMismatches++;
            this._event("desync", {
              peerId: PEER.id,
              at: TICK
            });
          }
          if (this._roomRecovery) {
            this._roomRecovery(TICK);
            PEER.hashes.delete(TICK);
          } else if (this.localPlayerId === this.authorityPlayerId || this.requestResync(TICK)) {
            PEER.hashes.delete(TICK);
          }
        } else {
          PEER.lastCompared = TICK;
          PEER.hashes.delete(TICK);
        }
      }
    }
  }
  getStateHash(tick = this.tick) {
    return this._stateHash(this._stateAt(tick));
  }
  /** Export the requested confirmed boundary, never the predicted present. */
  exportConfirmedBootstrap({ tick = this.confirmedBoundary, checkpointAtOrBefore = tick } = {}) {
    if (this.localFastPath) {
      throw new Error("confirmed bootstrap unavailable in local fast path");
    }
    if (this.closed || this._failure || this.resimulating || this._requestedRecovery) {
      throw new Error("confirmed boundary is required");
    }
    INTEGER(tick, "bootstrap confirmed boundary", 0, this.confirmedBoundary);
    INTEGER(checkpointAtOrBefore, "bootstrap checkpoint boundary", 0, tick);
    let checkpoint = this._baseAt(checkpointAtOrBefore);
    if (this._interval && checkpoint && tick - checkpoint.tick > this.profile.stateHistorySize && tick - checkpointAtOrBefore <= this.profile.stateHistorySize) {
      checkpoint = this._stateAt(checkpointAtOrBefore);
    }
    const CHECKPOINT = checkpoint;
    if (!CHECKPOINT || tick - CHECKPOINT.tick > this.profile.stateHistorySize) {
      throw new Error("bootstrap checkpoint is unavailable");
    }
    const FRAMES = [];
    for (let frameTick = CHECKPOINT.tick; frameTick < tick; frameTick++) {
      const INPUTS = this.players.map((playerId, index) => {
        const FRAME = this._inputs[index].get(frameTick);
        if (!FRAME) {
          throw new Error("confirmed bootstrap input is unavailable");
        }
        return {
          playerId,
          ...COPY_FRAME(FRAME),
          predicted: false
        };
      });
      FRAMES.push({
        tick: frameTick,
        inputs: INPUTS
      });
    }
    return {
      version: 1,
      tick,
      checkpoint: {
        tick: CHECKPOINT.tick,
        bytes: CHECKPOINT.bytes.slice(),
        hash: this._stateHash(CHECKPOINT)
      },
      players: [...this.players],
      frames: FRAMES,
      hash: this.getStateHash(tick),
      inputSize: this.inputSize,
      tickRate: this.profile.tickRate,
      simulationVersion: this.simulationVersion,
      seed: this.seed,
      commandSequences: this.getCommandSequences(tick)
    };
  }
  /** Fence a donor against retained confirmed history and immutable local inputs. */
  verifyConfirmedBootstrap(bootstrap) {
    if (this.localFastPath) {
      throw new Error("confirmed bootstrap unavailable in local fast path");
    }
    if (this.closed || this._failure || this.resimulating || !bootstrap || bootstrap.tick < this.confirmedBoundary || bootstrap.tick - bootstrap.checkpoint?.tick > this.profile.stateHistorySize || !Array.isArray(bootstrap.frames) || bootstrap.frames.length !== bootstrap.tick - bootstrap.checkpoint.tick || !EQUAL_IDS(bootstrap.players, this.players)) {
      throw new Error("resume bootstrap boundary");
    }
    const CHECKPOINT_TICK = bootstrap.checkpoint.tick;
    if (CHECKPOINT_TICK > this.confirmedBoundary) {
      throw new Error("unconfirmed bootstrap checkpoint");
    }
    const BASE = this._interval ? this._stateAt(CHECKPOINT_TICK) : this._history.get(CHECKPOINT_TICK);
    if (!BASE || BASE.tick > this.confirmedBoundary || this._stateHash(BASE) !== bootstrap.checkpoint.hash || !EQUAL_BYTES(BASE.bytes, BYTES(bootstrap.checkpoint.bytes))) {
      throw new Error("resume checkpoint does not match retained agreement");
    }
    const SEQUENCES = BASE.commandSequences ? new Map(BASE.commandSequences) : new Map(Object.entries(this.getCommandSequences(BASE.tick)));
    for (let i = 0; i < bootstrap.frames.length; i++) {
      const FRAME = bootstrap.frames[i], TICK = BASE.tick + i;
      if (FRAME.tick !== TICK || FRAME.inputs?.length !== this.players.length) {
        throw new Error("resume input suffix shape");
      }
      for (let p = 0; p < this.players.length; p++) {
        const ID = this.players[p], INCOMING = FRAME.inputs[p], KNOWN = this._inputs[p].get(TICK);
        if (INCOMING?.playerId !== ID || INCOMING.predicted || !Array.isArray(INCOMING.commands) || !KNOWN && (TICK < this.confirmedBoundary || ID === this.localPlayerId) || KNOWN && !FRAME_EQUAL(KNOWN, INCOMING)) {
          throw new Error("resume input conflicts with retained agreement");
        }
        for (const COMMAND of INCOMING.commands) {
          SEQUENCES.set(ID, Math.max(SEQUENCES.get(ID), COMMAND.sequence));
        }
      }
    }
    for (const ID of this.players) {
      if (bootstrap.commandSequences?.[ID] !== SEQUENCES.get(ID)) {
        throw new Error("resume command sequence conflicts with retained agreement");
      }
    }
    if (bootstrap.tick === this.confirmedBoundary && bootstrap.hash !== this.getStateHash(bootstrap.tick)) {
      throw new Error("resume final state conflicts with confirmed boundary");
    }
    return true;
  }
  requestResync(tick) {
    if (this.localFastPath) {
      return false;
    }
    if (this.closed || this._failure) {
      return false;
    }
    INTEGER(tick, "recovery tick", 0, Math.min(this.tick, this.confirmedTick + 1));
    if (this.localPlayerId === this.authorityPlayerId) {
      return false;
    }
    const PEER = this._peers.get(this.authorityPlayerId);
    if (!PEER?.ready || this._requestedRecovery) {
      return false;
    }
    if (this._recoveryExhausted("attempt-limit")) {
      return false;
    }
    const STATE = this._baseAt(tick);
    if (!STATE) {
      return false;
    }
    tick = STATE.tick;
    const W = BEGIN_PACKET(TYPE.REQUEST, this._nextSequence(), this._wireTag);
    W.u32(tick);
    const OFFER = this._interval ? this._checkpointOffer(tick) : void 0;
    if (OFFER) {
      RollbackProtocol.writeOffer(W, OFFER);
    }
    if (!this._queue(PEER, W.finish())) {
      return false;
    }
    this._requestedRecovery = {
      tick,
      offer: OFFER,
      inputHash: STATE.inputHash,
      at: this._clock()
    };
    this._recoveryAttempts++;
    return true;
  }
  _sendSnapshot(peer, tick, offer) {
    if (this.localPlayerId !== this.authorityPlayerId || this.resimulating || !offer && tick > this.confirmedTick + 1) {
      return;
    }
    const STATE = offer ? this._commonCheckpoint(tick, offer) : this._history.get(tick);
    if (!STATE) {
      if (offer) {
        this._event("checkpoint-deferred", { peerId: peer.id, at: tick });
      }
      return;
    }
    tick = STATE.tick;
    const TRANSFER = ++this._nextTransfer >>> 0, COUNT = Math.ceil(STATE.bytes.length / SNAP_CHUNK_BYTES);
    const BEGIN = BEGIN_PACKET(TYPE.BEGIN, this._nextSequence(), this._wireTag);
    BEGIN.u32(TRANSFER);
    BEGIN.u32(tick);
    BEGIN.u32(STATE.bytes.length);
    BEGIN.u32(this._stateHash(STATE));
    BEGIN.u32(STATE.inputHash);
    BEGIN.u16(COUNT);
    const PACKETS = [BEGIN.finish()];
    let total = PACKETS[0].length;
    for (let i = 0; i < COUNT; i++) {
      const W = BEGIN_PACKET(TYPE.CHUNK, this._nextSequence(), this._wireTag);
      W.u32(TRANSFER);
      W.u32(i);
      W.raw(STATE.bytes.subarray(i * SNAP_CHUNK_BYTES, (i + 1) * SNAP_CHUNK_BYTES));
      PACKETS.push(W.finish());
      total += PACKETS[i + 1].length;
    }
    if (peer.queuedBytes + total > this.profile.maxQueuedBytes) {
      this._event("recovery-backpressure", {
        peerId: peer.id
      });
      return;
    }
    for (const P of PACKETS) {
      this._queue(peer, P);
    }
  }
  _beginSnapshot(peer, r, now) {
    const TRANSFER = r.u32(), TICK = r.u32(), TOTAL = r.u32(), HASH_LOCAL = r.u32(), INPUT_HASH = r.u32(), COUNT = r.u16();
    r.end();
    const BUSY = this._incomingSnapshot;
    if (BUSY) {
      if (peer.id === this.authorityPlayerId && TRANSFER === BUSY.transfer && TICK === BUSY.tick && TOTAL === BUSY.total && HASH_LOCAL === BUSY.hash && INPUT_HASH === BUSY.inputHash && COUNT === BUSY.count) {
        return;
      }
      throw new Error("another snapshot candidate is active");
    }
    if (peer.id !== this.authorityPlayerId || !this._requestedRecovery || (this._requestedRecovery.offer ? !RollbackProtocol.advertised(this._requestedRecovery.offer, this._requestedRecovery.tick, TICK) : this._requestedRecovery.tick !== TICK) || INPUT_HASH !== this._history.get(TICK)?.inputHash || !this._history.get(TICK) || TICK > this.confirmedTick + 1 || !TOTAL || TOTAL > this.profile.maxSnapshotBytes || COUNT !== Math.ceil(TOTAL / SNAP_CHUNK_BYTES) || this._incomingSnapshot) {
      throw new Error("snapshot candidate metadata");
    }
    this._incomingSnapshot = {
      transfer: TRANSFER,
      tick: TICK,
      total: TOTAL,
      hash: HASH_LOCAL,
      inputHash: INPUT_HASH,
      count: COUNT,
      bytes: new Uint8Array(TOTAL),
      seen: new Uint8Array(COUNT),
      received: 0,
      started: now
    };
  }
  _snapshotChunk(peer, r) {
    const TRANSFER = r.u32(), INDEX = r.u32(), CANDIDATE = this._incomingSnapshot;
    if (peer.id !== this.authorityPlayerId || !CANDIDATE || TRANSFER !== CANDIDATE.transfer || INDEX >= CANDIDATE.count) {
      throw new Error("snapshot transfer");
    }
    const CHUNK_LOCAL = r.raw(r.data.length - r.offset);
    r.end();
    const EXPECTED = Math.min(SNAP_CHUNK_BYTES, CANDIDATE.total - INDEX * SNAP_CHUNK_BYTES);
    if (CHUNK_LOCAL.length !== EXPECTED) {
      throw new RangeError("snapshot chunk length");
    }
    const START = INDEX * SNAP_CHUNK_BYTES;
    if (CANDIDATE.seen[INDEX]) {
      if (!EQUAL_BYTES(CANDIDATE.bytes.subarray(START, START + EXPECTED), CHUNK_LOCAL)) {
        throw new Error("conflicting snapshot chunk");
      }
      return;
    }
    CANDIDATE.bytes.set(CHUNK_LOCAL, START);
    CANDIDATE.seen[INDEX] = 1;
    CANDIDATE.received++;
    if (CANDIDATE.received === CANDIDATE.count) {
      this._commitSnapshot(CANDIDATE);
    }
  }
  _rejectSnapshot(reason) {
    this._incomingSnapshot = null;
    this._requestedRecovery = null;
    this._metrics.rejectedSnapshots++;
    this._event("recovery-rejected", {
      reason
    });
    this._recoveryExhausted(reason);
  }
  _recoveryExhausted(reason) {
    if (this._recoveryAttempts < this.profile.maxRecoveryAttempts) {
      return false;
    }
    this._fail("desync-unrecoverable", {
      reason,
      attempts: this._recoveryAttempts,
      authorityPlayerId: this.authorityPlayerId
    });
    return true;
  }
  _commitSnapshot(candidate) {
    if (this.resimulating || !this._history.get(candidate.tick) || HASH_BYTES(candidate.bytes) !== candidate.hash) {
      this._rejectSnapshot("expired or corrupt candidate");
      return;
    }
    const STARTED = NOW_MS(), ORIGINAL = this._save();
    this._replaying = true;
    try {
      if (this.adapter.validateSnapshot(candidate.bytes.slice(), {
        tick: candidate.tick
      }) !== true) {
        throw new Error("adapter rejected candidate");
      }
      this.adapter.load(candidate.bytes.slice());
      if (!EQUAL_BYTES(this._saveView(), candidate.bytes)) {
        throw new Error("snapshot round-trip changed candidate");
      }
      const JOB = {
        candidate,
        original: ORIGINAL,
        current: this.tick,
        next: candidate.tick,
        inputHash: candidate.inputHash,
        commandSequences: this._history.get(candidate.tick).commandSequences,
        state: candidate.bytes.slice(),
        staged: [],
        stagedInputs: [],
        stageBytes: 0
      };
      this._incomingSnapshot = null;
      const REPAIR = this._interval ? this._repairTick(candidate.tick, JOB.current) : -1;
      while (JOB.next < JOB.current) {
        const T = JOB.next, INPUTS = this._resolve(T);
        RUN_SIMULATION_FRAME(this.adapter, {
          tick: T,
          tickRate: this.profile.tickRate,
          inputs: INPUTS,
          resimulating: true,
          recovering: true
        });
        JOB.inputHash = this._hashInputFrame(T, INPUTS, JOB.inputHash);
        JOB.commandSequences = RollbackProtocol.executedSequences(JOB.commandSequences, INPUTS);
        const LOCKSTEP = this.profile.mode === "lockstep";
        if (LOCKSTEP ? this._checkpointDue(T + 1) : T + 1 === REPAIR) {
          JOB.state = this._save();
          JOB.staged.push({
            tick: T + 1,
            bytes: JOB.state,
            inputHash: JOB.inputHash,
            commandSequences: JOB.commandSequences
          });
          JOB.stageBytes += JOB.state.length;
        }
        if (!LOCKSTEP) {
          JOB.stagedInputs.push([T, INPUTS]);
        }
        if (!this._recordReplay && T + 1 === this._replay.ticks) {
          JOB.replayFinalHash = HASH_BYTES(this._saveView());
        }
        JOB.next++;
        this._metrics.resimulatedTicks++;
        if (JOB.stageBytes > this.profile.maxHistoryBytes) {
          throw new RangeError("candidate replay byte budget");
        }
      }
      const REPLACEMENT = this._newHistory();
      for (const STATE of this._history.slots) {
        if (STATE && STATE.tick < JOB.candidate.tick) {
          REPLACEMENT.put(STATE);
        }
      }
      REPLACEMENT.put({
        tick: JOB.candidate.tick,
        bytes: JOB.candidate.bytes,
        hash: JOB.candidate.hash,
        inputHash: JOB.candidate.inputHash,
        commandSequences: this._history.get(JOB.candidate.tick).commandSequences
      });
      for (const STATE of JOB.staged) {
        REPLACEMENT.put(STATE);
      }
      const USED = new Map(this._used);
      for (const [T, INPUTS] of JOB.stagedInputs) {
        USED.set(T, INPUTS);
      }
      this._commandSequences = JOB.commandSequences;
      this._history = REPLACEMENT;
      this._used = USED;
      this._inputHash = JOB.inputHash;
      this._currentState = null;
      this._replayFinalState = null;
      if (!this._recordReplay && JOB.candidate.tick === this._replay.ticks) {
        this._replayFinalHash = JOB.candidate.hash;
      }
      if (JOB.replayFinalHash !== void 0) {
        this._replayFinalHash = JOB.replayFinalHash;
      }
      this._requestedRecovery = null;
      this._recoveryAttempts = 0;
      this._metrics.recoveries++;
      this._event("recovered", {
        from: JOB.candidate.tick,
        target: JOB.current
      });
    } catch (error) {
      this.adapter.load(ORIGINAL.slice());
      this._rejectSnapshot(error.message);
    } finally {
      this._replaying = false;
      this._metrics.latestResimulationMs = NOW_MS() - STARTED;
      this._window.cost += this._metrics.latestResimulationMs;
      this._window.costSamples++;
    }
  }
  _recordConfirmed() {
    if (this.localFastPath || !this._recordReplay || this.resimulating || this._failure) {
      return;
    }
    this._replayFinalState = this._history.get(this._replay.ticks) ?? this._replayFinalState;
    const THROUGH = Math.min(this.confirmedTick, this.tick - 1);
    const FRAMES = this._replayScratch ??= new Array(this.players.length);
    for (let t = this._replay.ticks; t <= THROUGH; t++) {
      for (let i = 0; i < FRAMES.length; i++) {
        FRAMES[i] = this._inputs[i].get(t);
      }
      const N = this._replayFrameBytes(FRAMES);
      if (this._replayBytes + N > this.profile.maxReplayBytes) {
        this._replayFinalHash = this._stateHash(
          this._replayFinalState ?? (this._interval ? this._stateAt(t) : void 0)
        );
        this._replayFinalState = null;
        this._recordReplay = false;
        this._event("replay-capacity");
        return;
      }
      this._replay.push(t, FRAMES);
      this._replayBytes += N;
      this._replayFinalState = this._history.get(t + 1);
    }
  }
  exportSyncTestFrames({ maxFrames = 32 } = {}) {
    if (this.localFastPath) {
      throw new Error("replay unavailable in local fast path");
    }
    INTEGER(maxFrames, "maxFrames", 1, 256);
    if (this.resimulating) {
      throw new Error("finish rollback before exporting synctest frames");
    }
    this._recordConfirmed();
    return {
      initialState: this._initialState.slice(),
      players: [...this.players],
      inputSize: this.inputSize,
      tickRate: this.profile.tickRate,
      initialTick: 0,
      frames: this._replay.frames.slice(0, maxFrames).map((f) => ({
        tick: f.tick,
        inputs: f.inputs.map((x, index) => ({
          ...COPY_FRAME(x),
          playerId: this.players[index],
          predicted: false
        }))
      }))
    };
  }
  exportReplay() {
    return this._exportReplay(Infinity);
  }
  /** `ticks`보다 뒤에 기록된 확정 틱은 빼고 내보냅니다(RoomSession 세대 경계). */
  _exportReplay(ticks) {
    if (this.localFastPath && !this._initialState) {
      throw new Error("replay unavailable in local fast path without recordReplay");
    }
    if (this.resimulating) {
      throw new Error("finish rollback before exporting replay");
    }
    this._recordConfirmed();
    const TICK = Math.min(this._replay.ticks, ticks);
    const HASH_LOCAL = TICK < this._replay.ticks ? this._stateHash(this._stateAt(TICK)) : this.localFastPath ? this._recordReplay ? HASH_BYTES(this._saveView()) : this._replayFinalHash : this._stateHash(this._stateAt(TICK)) ?? this._stateHash(this._replayFinalState) ?? this._replayFinalHash;
    if (TICK > 0 && HASH_LOCAL === void 0) {
      throw new Error("replay final boundary is unavailable after fatal restoration failure");
    }
    return {
      version: REPLAY_FORMAT_VERSION,
      simulationVersion: this.simulationVersion,
      seed: this.seed,
      players: [...this.players],
      inputSize: this.inputSize,
      tickRate: this.profile.tickRate,
      initialState: this._initialState.slice(),
      ...this._replay.export(TICK),
      tick: TICK,
      hash: HASH_LOCAL ?? HASH_BYTES(this._initialState),
      truncated: !this._recordReplay
    };
  }
  _prune() {
    const WINDOW_OLDEST = Math.max(0, this.tick - this.profile.stateHistorySize + 1);
    const OLDEST = Math.min(WINDOW_OLDEST, this._history?.oldestTick ?? WINDOW_OLDEST);
    const USED_LIMIT = OLDEST - 1;
    for (let t = this._usedPruned; t < USED_LIMIT; t++) {
      this._used.delete(t);
    }
    this._usedPruned = Math.max(this._usedPruned, USED_LIMIT);
    for (const PEER of this._peers.values()) {
      if (PEER.reservations) {
        for (const T of PEER.reservations.keys()) {
          if (T < OLDEST) {
            PEER.reservations.delete(T);
          }
        }
      }
      if (PEER.reservedCommands) {
        for (const [SEQ, C] of PEER.reservedCommands) {
          if (C.executeTick < OLDEST) {
            PEER.reservedCommands.delete(SEQ);
          }
        }
      }
      if (PEER.reservationAcks) {
        for (const T of PEER.reservationAcks.keys()) {
          if (T < OLDEST) {
            PEER.reservationAcks.delete(T);
          }
        }
      }
    }
    const MIN_ACK = this._minAck();
    for (let i = 0; i < this._inputs.length; i++) {
      const LIMIT = i === this._local ? Math.min(OLDEST, MIN_ACK + 1) : OLDEST;
      const MAP = this._inputs[i];
      for (let t = this._inputsPruned[i]; t < LIMIT; t++) {
        MAP.delete(t);
      }
      this._inputsPruned[i] = Math.max(this._inputsPruned[i], LIMIT);
    }
  }
  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const PEER of this._peers.values()) {
      try {
        PEER.detach();
      } finally {
        PEER.transport.close?.();
      }
    }
    this._peers.clear();
    this._localReservations.clear();
    this._localCaptures.length = 0;
    this._incomingSnapshot = null;
    this._pendingCommands.length = 0;
    this._event("closed");
  }
};

// modules/rollback/bootstrap.js
var Bootstrap = class _Bootstrap {
  static roster(value, name) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 8 || Array.from(value).some((id) => typeof id !== "string" || !id.length || id.length > 128) || new Set(value).size !== value.length) {
      throw new TypeError(name);
    }
    return value.slice();
  }
  static validateBootstrap(bootstrap, limits, expected, deferCheckpointHash = false) {
    if (!bootstrap || bootstrap.version !== 1) {
      throw new Error("bootstrap version");
    }
    const TICK = INTEGER(bootstrap.tick, "bootstrap tick", 0, MAX_TICK + 1);
    const INPUT_SIZE = INTEGER(bootstrap.inputSize, "bootstrap inputSize", 1, 1024);
    const TICK_RATE = INTEGER(bootstrap.tickRate, "bootstrap tickRate", 1, 240);
    const SEED = INTEGER(bootstrap.seed, "bootstrap seed");
    const SIMULATION_VERSION = bootstrap.simulationVersion;
    if (typeof SIMULATION_VERSION !== "string" || !SIMULATION_VERSION.length || SIMULATION_VERSION.length > 128) {
      throw new TypeError("bootstrap simulationVersion");
    }
    const PLAYERS = _Bootstrap.roster(bootstrap.players, "bootstrap players");
    if (PLAYERS.some((id, index) => index > 0 && COMPARE_IDS(PLAYERS[index - 1], id) >= 0)) {
      throw new Error("bootstrap player order");
    }
    const PROVIDED_SEQUENCES = bootstrap.commandSequences;
    if (!PROVIDED_SEQUENCES || typeof PROVIDED_SEQUENCES !== "object" || Array.isArray(PROVIDED_SEQUENCES) || Object.keys(PROVIDED_SEQUENCES).length !== PLAYERS.length || PLAYERS.some((id) => !Object.hasOwn(PROVIDED_SEQUENCES, id))) {
      throw new TypeError("bootstrap command sequences roster");
    }
    const COMMAND_SEQUENCES = Object.fromEntries(
      PLAYERS.map((id) => [id, INTEGER(PROVIDED_SEQUENCES[id], "bootstrap command sequence boundary")])
    );
    for (const FIELD of ["simulationVersion", "inputSize", "tickRate", "seed"]) {
      if (expected[FIELD] !== void 0 && expected[FIELD] !== bootstrap[FIELD]) {
        throw new Error(`bootstrap ${FIELD} mismatch`);
      }
    }
    if (expected.players !== void 0) {
      const WANTED = _Bootstrap.roster(expected.players, "expected players").sort(COMPARE_IDS);
      if (WANTED.length !== PLAYERS.length || WANTED.some((id, index) => id !== PLAYERS[index])) {
        throw new Error("bootstrap players mismatch");
      }
    }
    const CHECKPOINT = bootstrap.checkpoint;
    const START = INTEGER(CHECKPOINT?.tick, "bootstrap checkpoint tick", 0, TICK);
    const DATA = BYTES(CHECKPOINT?.bytes, "bootstrap checkpoint");
    if (!DATA.length || DATA.length > limits.maxSnapshotBytes) {
      throw new RangeError("bootstrap snapshot size");
    }
    const CHECKPOINT_BYTES = DATA.slice();
    const CHECKPOINT_HASH = INTEGER(CHECKPOINT.hash, "bootstrap checkpoint hash");
    if (!deferCheckpointHash && HASH_BYTES(CHECKPOINT_BYTES) !== CHECKPOINT_HASH) {
      throw new Error("bootstrap checkpoint hash mismatch");
    }
    const HASH = INTEGER(bootstrap.hash, "bootstrap final hash");
    if (!Array.isArray(bootstrap.frames) || bootstrap.frames.length !== TICK - START || TICK - START > limits.maxSuffixTicks) {
      throw new RangeError("bootstrap suffix length");
    }
    if (START === TICK && CHECKPOINT_HASH !== HASH) {
      throw new Error("bootstrap final hash mismatch");
    }
    let totalBytes = DATA.length;
    if (totalBytes > limits.maxReplayBytes) {
      throw new RangeError("bootstrap replay byte budget");
    }
    const SEQUENCES = new Map(PLAYERS.map((id) => [id, 0]));
    const FRAMES = Array.from(bootstrap.frames, (frame, index) => {
      const FRAME_TICK = START + index;
      if (frame?.tick !== FRAME_TICK) {
        throw new Error("non-contiguous bootstrap suffix");
      }
      if (!Array.isArray(frame.inputs) || frame.inputs.length !== PLAYERS.length) {
        throw new Error("bootstrap input roster");
      }
      totalBytes += 16;
      const INPUTS = Array.from(frame.inputs, (inputFrame, player) => {
        if (inputFrame?.playerId !== PLAYERS[player] || inputFrame.predicted !== false) {
          throw new Error("bootstrap confirmed input order");
        }
        const INPUT = BYTES(inputFrame.input, "bootstrap input");
        if (INPUT.length !== INPUT_SIZE) {
          throw new RangeError("bootstrap inputSize");
        }
        if (!Array.isArray(inputFrame.commands) || inputFrame.commands.length > limits.maxPendingCommands) {
          throw new RangeError("bootstrap command count");
        }
        let commandBytes = 0;
        totalBytes += INPUT_SIZE;
        const COMMANDS = Array.from(inputFrame.commands, (command) => {
          const SEQUENCE = INTEGER(command?.sequence, "bootstrap command sequence", 1);
          if (SEQUENCE <= SEQUENCES.get(PLAYERS[player]) || command.executeTick !== FRAME_TICK) {
            throw new Error("bootstrap command order/tick");
          }
          SEQUENCES.set(PLAYERS[player], SEQUENCE);
          const PAYLOAD = BYTES(command.payload, "bootstrap command payload");
          commandBytes += PAYLOAD.length + 6;
          totalBytes += PAYLOAD.length + 12;
          if (!PAYLOAD.length || PAYLOAD.length > limits.maxCommandBytes || commandBytes > CHUNK_SIZE - 1024 - INPUT_SIZE) {
            throw new RangeError("bootstrap command size");
          }
          if (totalBytes > limits.maxReplayBytes) {
            throw new RangeError("bootstrap replay byte budget");
          }
          return {
            sequence: SEQUENCE,
            executeTick: FRAME_TICK,
            payload: PAYLOAD.slice()
          };
        });
        if (totalBytes > limits.maxReplayBytes) {
          throw new RangeError("bootstrap replay byte budget");
        }
        return {
          playerId: PLAYERS[player],
          input: INPUT.slice(),
          commands: COMMANDS,
          predicted: false
        };
      });
      return {
        tick: FRAME_TICK,
        inputs: INPUTS
      };
    });
    for (const [ID, SEQUENCE] of SEQUENCES) {
      if (SEQUENCE && SEQUENCE !== COMMAND_SEQUENCES[ID]) {
        throw new Error("bootstrap command sequence boundary mismatch");
      }
    }
    return {
      version: 1,
      tick: TICK,
      checkpoint: {
        tick: START,
        bytes: CHECKPOINT_BYTES,
        hash: CHECKPOINT_HASH
      },
      players: PLAYERS,
      frames: FRAMES,
      hash: HASH,
      inputSize: INPUT_SIZE,
      tickRate: TICK_RATE,
      simulationVersion: SIMULATION_VERSION,
      seed: SEED,
      commandSequences: COMMAND_SEQUENCES
    };
  }
};
var MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
var MAX_SUFFIX_TICKS = 8192;
function createBootstrapReplay(...args) {
  return new BootstrapReplay().open(...args);
}
var BootstrapReplay = class {
  #adapter;
  #maxCatchupSteps;
  #maxCatchupMs;
  #clock;
  #maxSnapshotBytes;
  #candidate;
  #snapshotBuffer;
  #original;
  #tick;
  #status;
  #result;
  #failure;
  #preparedPath;
  open({
    adapter,
    bootstrap,
    maxCatchupSteps = 8,
    maxCatchupMs = 8,
    clock = NOW_MS,
    maxSnapshotBytes = DEFAULTS.maxSnapshotBytes,
    maxSuffixTicks = MAX_SUFFIX_TICKS,
    maxCommandBytes = DEFAULTS.maxCommandBytes,
    maxPendingCommands = DEFAULTS.maxPendingCommands,
    maxReplayBytes = DEFAULTS.maxReplayBytes,
    simulationVersion,
    inputSize,
    tickRate,
    players,
    seed
  } = {}) {
    const OWNER = this;
    this.#adapter = adapter;
    this.#maxCatchupSteps = maxCatchupSteps;
    this.#maxCatchupMs = maxCatchupMs;
    this.#clock = clock;
    this.#maxSnapshotBytes = maxSnapshotBytes;
    if (!this.#adapter || ["saveInto", "load", "step", "validateSnapshot"].some((name) => typeof this.#adapter[name] !== "function")) {
      throw new TypeError("Simulation Adapter must saveInto, load, step, validateSnapshot");
    }
    INTEGER(this.#maxCatchupSteps, "maxCatchupSteps", 1, MAX_SUFFIX_TICKS);
    if (!Number.isFinite(this.#maxCatchupMs) || this.#maxCatchupMs <= 0 || typeof this.#clock !== "function") {
      throw new TypeError("bootstrap time budget");
    }
    INTEGER(this.#maxSnapshotBytes, "maxSnapshotBytes", 1, MAX_SNAPSHOT_BYTES);
    INTEGER(maxSuffixTicks, "maxSuffixTicks", 0, MAX_SUFFIX_TICKS);
    INTEGER(maxCommandBytes, "maxCommandBytes", 1, CHUNK_SIZE - 1024);
    INTEGER(maxPendingCommands, "maxPendingCommands", 1, 2147483647);
    INTEGER(maxReplayBytes, "maxReplayBytes", 1, 2147483647);
    const COOPERATIVE = typeof this.#adapter.saveJob === "function" && typeof this.#adapter.prepareSnapshotJob === "function" && typeof this.#adapter.loadPreparedSnapshot === "function";
    this.#candidate = Bootstrap.validateBootstrap(
      bootstrap,
      {
        maxSnapshotBytes: this.#maxSnapshotBytes,
        maxSuffixTicks,
        maxCommandBytes,
        maxPendingCommands,
        maxReplayBytes
      },
      {
        simulationVersion,
        inputSize,
        tickRate,
        players,
        seed
      },
      COOPERATIVE
    );
    this.#snapshotBuffer = new ByteBuffer();
    if (COOPERATIVE) {
      return createCooperativeReplay({
        adapter: this.#adapter,
        candidate: this.#candidate,
        context: this.#context,
        maxSnapshotBytes: this.#maxSnapshotBytes,
        maxCatchupSteps: this.#maxCatchupSteps,
        maxCatchupMs: this.#maxCatchupMs,
        clock: this.#clock
      });
    }
    this.#original = this.#save();
    this.#tick = this.#candidate.checkpoint.tick;
    this.#status = "catching-up";
    this.#result = null;
    this.#failure = null;
    this.#preparedPath = typeof this.#adapter.prepareSnapshot === "function" && typeof this.#adapter.loadPreparedSnapshot === "function";
    const PREPARED = this.#preparedPath ? this.#adapter.prepareSnapshot(this.#candidate.checkpoint.bytes.slice(), this.#context(this.#tick)) : null;
    if (this.#preparedPath ? !PREPARED : this.#adapter.validateSnapshot(
      this.#candidate.checkpoint.bytes.slice(),
      this.#context(this.#tick)
    ) !== true) {
      throw new Error("adapter rejected bootstrap checkpoint");
    }
    try {
      if (this.#preparedPath) {
        this.#adapter.loadPreparedSnapshot(PREPARED, this.#context(this.#tick));
      } else {
        this.#adapter.load(this.#candidate.checkpoint.bytes.slice());
        if (!EQUAL_BYTES(this.#save(), this.#candidate.checkpoint.bytes)) {
          throw new Error("bootstrap checkpoint round-trip mismatch");
        }
      }
    } catch (error) {
      this.#restore(error);
    }
    return Object.freeze({
      get tick() {
        return OWNER.#tick;
      },
      get targetTick() {
        return OWNER.#candidate.tick;
      },
      get status() {
        return OWNER.#status;
      },
      get done() {
        return OWNER.#status === "done";
      },
      get result() {
        return OWNER.#result;
      },
      get failure() {
        return OWNER.#failure;
      },
      pulse: this.#pulse,
      cancel: this.#cancel
    });
  }
  #save() {
    const DATA = SAVE_SNAPSHOT(this.#adapter, this.#snapshotBuffer);
    if (!DATA.length || DATA.length > this.#maxSnapshotBytes) {
      throw new RangeError("bootstrap adapter snapshot size");
    }
    return DATA.slice();
  }
  #context = (tick) => ({
    tick,
    tickRate: this.#candidate.tickRate,
    players: this.#candidate.players.slice(),
    simulationVersion: this.#candidate.simulationVersion,
    seed: this.#candidate.seed
  });
  #restore(error) {
    this.#failure = error instanceof Error ? error : new Error(String(error));
    this.#status = "failed";
    try {
      this.#adapter.load(this.#original.slice());
    } catch (restoreError) {
      this.#failure = new AggregateError(
        [this.#failure, restoreError],
        "bootstrap replay failed and original snapshot restoration failed"
      );
    }
    throw this.#failure;
  }
  #pulse = () => {
    if (this.#failure) {
      throw this.#failure;
    }
    if (this.#status !== "catching-up") {
      return Object.freeze({
        status: this.#status,
        tick: this.#tick,
        targetTick: this.#candidate.tick,
        steps: 0,
        ...this.#result ?? {}
      });
    }
    let steps = 0;
    const STARTED = (0, this.#clock)();
    try {
      while (this.#tick < this.#candidate.tick && steps < this.#maxCatchupSteps && (steps === 0 || (0, this.#clock)() - STARTED < this.#maxCatchupMs)) {
        const FRAME = this.#candidate.frames[this.#tick - this.#candidate.checkpoint.tick];
        RUN_SIMULATION_FRAME(this.#adapter, {
          tick: this.#tick,
          tickRate: this.#candidate.tickRate,
          inputs: FRAME.inputs,
          resimulating: true,
          recovering: true,
          replaying: true
        });
        this.#tick++;
        steps++;
      }
      if (this.#tick === this.#candidate.tick) {
        const UNCHANGED = this.#preparedPath && this.#candidate.tick === this.#candidate.checkpoint.tick;
        const FINAL = UNCHANGED ? this.#candidate.checkpoint.bytes : this.#save();
        if (!UNCHANGED && HASH_BYTES(FINAL) !== this.#candidate.hash) {
          throw new Error("bootstrap final hash mismatch");
        }
        if (!UNCHANGED && this.#adapter.validateSnapshot(FINAL.slice(), this.#context(this.#tick)) !== true) {
          throw new Error("adapter rejected bootstrap final state");
        }
        this.#status = "done";
        this.#result = Object.freeze({
          tick: this.#tick,
          hash: this.#candidate.hash
        });
      }
      return Object.freeze({
        status: this.#status,
        tick: this.#tick,
        targetTick: this.#candidate.tick,
        steps,
        ...this.#result ?? {}
      });
    } catch (error) {
      return this.#restore(error);
    }
  };
  #cancel = () => {
    if (this.#failure) {
      throw this.#failure;
    }
    if (this.#status === "catching-up") {
      try {
        this.#adapter.load(this.#original.slice());
        this.#status = "cancelled";
      } catch (error) {
        return this.#restore(error);
      }
    }
    return Object.freeze({
      status: this.#status,
      tick: this.#tick,
      targetTick: this.#candidate.tick,
      steps: 0,
      ...this.#result ?? {}
    });
  };
};
function createCooperativeReplay(options, ...args) {
  return new CooperativeReplay().open(options, ...args);
}
var CooperativeReplay = class {
  #adapter;
  #candidate;
  #context;
  #maxSnapshotBytes;
  #maxCatchupSteps;
  #maxCatchupMs;
  #clock;
  #tick;
  #status;
  #phase;
  #result;
  #failure;
  #original;
  #final;
  #loaded;
  #job;
  #hash;
  #hashOffset;
  open({ adapter, candidate, context, maxSnapshotBytes, maxCatchupSteps, maxCatchupMs, clock }) {
    const OWNER = this;
    this.#adapter = adapter;
    this.#candidate = candidate;
    this.#context = context;
    this.#maxSnapshotBytes = maxSnapshotBytes;
    this.#maxCatchupSteps = maxCatchupSteps;
    this.#maxCatchupMs = maxCatchupMs;
    this.#clock = clock;
    this.#tick = this.#candidate.checkpoint.tick;
    this.#status = "catching-up";
    this.#phase = "checkpoint-hash";
    this.#result = null;
    this.#failure = null;
    this.#loaded = false;
    this.#hash = 2166136261;
    this.#hashOffset = 0;
    return Object.freeze({
      get tick() {
        return OWNER.#tick;
      },
      get targetTick() {
        return OWNER.#candidate.tick;
      },
      get status() {
        return OWNER.#status;
      },
      get done() {
        return OWNER.#status === "done";
      },
      get result() {
        return OWNER.#result;
      },
      get failure() {
        return OWNER.#failure;
      },
      pulse: this.#pulse,
      cancel: this.#cancel
    });
  }
  #own(value) {
    const DATA = BYTES(value, "bootstrap job snapshot");
    if (!DATA.length || DATA.length > this.#maxSnapshotBytes) {
      throw new RangeError("bootstrap adapter snapshot size");
    }
    return DATA.slice();
  }
  #checkJob(value) {
    if (!value || typeof value.pulse !== "function" || typeof value.cancel !== "function") {
      throw new TypeError("snapshot preparation job");
    }
    return value;
  }
  #fail(error) {
    this.#failure = error instanceof Error ? error : new Error(String(error));
    this.#status = "failed";
    try {
      this.#job?.cancel();
    } catch {
    }
    this.#job = null;
    if (this.#loaded && this.#original) {
      try {
        this.#adapter.load(this.#original.slice());
      } catch (restoreError) {
        this.#failure = new AggregateError(
          [this.#failure, restoreError],
          "bootstrap replay failed and original snapshot restoration failed"
        );
      }
    }
    this.#original = this.#final = null;
    throw this.#failure;
  }
  #finish() {
    this.#status = "done";
    this.#phase = "done";
    this.#result = Object.freeze({
      tick: this.#tick,
      hash: this.#candidate.hash
    });
    this.#original = this.#final = null;
  }
  #response(steps) {
    return Object.freeze({
      status: this.#status,
      tick: this.#tick,
      targetTick: this.#candidate.tick,
      steps,
      ...this.#result ?? {}
    });
  }
  #pulse = () => {
    if (this.#failure) {
      throw this.#failure;
    }
    if (this.#status !== "catching-up") {
      return this.#response(0);
    }
    let steps = 0;
    const STARTED = (0, this.#clock)();
    try {
      if (this.#phase === "checkpoint-hash") {
        do {
          const END = Math.min(this.#candidate.checkpoint.bytes.length, this.#hashOffset + 65536);
          this.#hash = HASH_BYTES(
            this.#candidate.checkpoint.bytes.subarray(this.#hashOffset, END),
            this.#hash
          );
          this.#hashOffset = END;
        } while (this.#hashOffset < this.#candidate.checkpoint.bytes.length && (0, this.#clock)() - STARTED < this.#maxCatchupMs);
        if (this.#hashOffset === this.#candidate.checkpoint.bytes.length) {
          if (this.#hash !== this.#candidate.checkpoint.hash) {
            throw new Error("bootstrap checkpoint hash mismatch");
          }
          this.#hash = 2166136261;
          this.#hashOffset = 0;
          this.#phase = "original";
        }
      } else if (this.#phase === "original" || this.#phase === "final") {
        this.#job ??= this.#checkJob(this.#adapter.saveJob());
        this.#job.pulse({
          budgetMs: this.#maxCatchupMs
        });
        if (this.#job.done) {
          const DATA = this.#own(this.#job.result);
          this.#job = null;
          if (this.#phase === "original") {
            this.#original = DATA;
            this.#phase = "prepare";
          } else {
            this.#final = DATA;
            this.#phase = "hash";
          }
        }
      } else if (this.#phase === "prepare" || this.#phase === "validate") {
        this.#job ??= this.#checkJob(
          this.#adapter.prepareSnapshotJob(
            (this.#phase === "prepare" ? this.#candidate.checkpoint.bytes : this.#final).slice(),
            (0, this.#context)(this.#tick)
          )
        );
        this.#job.pulse({
          budgetMs: this.#maxCatchupMs
        });
        if (this.#job.done) {
          const TOKEN = this.#job.result;
          this.#job = null;
          if (!TOKEN) {
            throw new Error("adapter rejected bootstrap snapshot");
          }
          if (this.#phase === "validate") {
            this.#finish();
          } else {
            this.#final = TOKEN;
            this.#phase = "install";
          }
        }
      } else if (this.#phase === "install") {
        const TOKEN = this.#final;
        this.#final = null;
        this.#loaded = true;
        this.#adapter.loadPreparedSnapshot(TOKEN, (0, this.#context)(this.#tick));
        if (this.#tick === this.#candidate.tick) {
          this.#finish();
        } else {
          this.#phase = "replay";
        }
      } else if (this.#phase === "replay") {
        while (this.#tick < this.#candidate.tick && steps < this.#maxCatchupSteps && (steps === 0 || (0, this.#clock)() - STARTED < this.#maxCatchupMs)) {
          RUN_SIMULATION_FRAME(this.#adapter, {
            tick: this.#tick,
            tickRate: this.#candidate.tickRate,
            inputs: this.#candidate.frames[this.#tick - this.#candidate.checkpoint.tick].inputs,
            resimulating: true,
            recovering: true,
            replaying: true
          });
          this.#tick++;
          steps++;
        }
        if (this.#tick === this.#candidate.tick) {
          this.#phase = "final";
        }
      } else if (this.#phase === "hash") {
        do {
          const END = Math.min(this.#final.length, this.#hashOffset + 65536);
          this.#hash = HASH_BYTES(this.#final.subarray(this.#hashOffset, END), this.#hash);
          this.#hashOffset = END;
        } while (this.#hashOffset < this.#final.length && (0, this.#clock)() - STARTED < this.#maxCatchupMs);
        if (this.#hashOffset === this.#final.length) {
          if (this.#hash !== this.#candidate.hash) {
            throw new Error("bootstrap final hash mismatch");
          }
          this.#phase = "validate";
        }
      }
      return this.#response(steps);
    } catch (error) {
      return this.#fail(error);
    }
  };
  #cancel = () => {
    if (this.#failure) {
      throw this.#failure;
    }
    if (this.#status === "catching-up") {
      try {
        this.#job?.cancel();
        this.#job = null;
        if (this.#loaded) {
          this.#adapter.load(this.#original.slice());
        }
      } catch (error) {
        return this.#fail(error);
      }
      this.#status = "cancelled";
      this.#original = this.#final = null;
    }
    return this.#response(0);
  };
};

// modules/rollback/availability.js
var AvailabilityRules = class {
  static sorted(ids) {
    return [...ids].sort(COMPARE_IDS);
  }
  // 결정 인증서처럼 JSON 값 의미(undefined 생략 등)로 비교해야 하는 드문 경로에만 씁니다. ID 배열은 equalIds.
  static equal(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  static nonce() {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((n) => n.toString(16).padStart(2, "0")).join("");
  }
  static branchValid(value) {
    return typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  }
  static availabilityConfig(value = {}) {
    const CONFIG = {
      mode: "strict",
      heartbeatMs: 250,
      silenceMs: 3e3,
      inputGraceMs: 3e3,
      resumeGapMs: 3e3,
      roundTimeoutMs: 5e3,
      retryMs: 500,
      ...value
    };
    if (!["strict", "available"].includes(CONFIG.mode)) {
      throw new TypeError("availability mode");
    }
    CONFIG.autoTransfer = Object.freeze({
      enabled: false,
      intervalMs: 1e4,
      minTenureMs: 3e4,
      minImprovementMs: 10,
      minSamples: 10,
      rttWeight: 1,
      jitterWeight: 2,
      stepWeight: 4,
      stepEmaAlpha: 0.1,
      ...value.autoTransfer
    });
    for (const KEY of ["heartbeatMs", "silenceMs", "inputGraceMs", "resumeGapMs", "roundTimeoutMs", "retryMs"]) {
      INTEGER(CONFIG[KEY], KEY, 1);
    }
    if (CONFIG.silenceMs < CONFIG.heartbeatMs * 2 || CONFIG.inputGraceMs < CONFIG.heartbeatMs * 2) {
      throw new RangeError("availability grace must cover two heartbeats");
    }
    if (typeof CONFIG.autoTransfer.enabled !== "boolean") {
      throw new TypeError("autoTransfer enabled");
    }
    for (const [KEY, N] of Object.entries(CONFIG.autoTransfer)) {
      if (KEY !== "enabled") {
        if (!Number.isFinite(N) || N < 0 || ["intervalMs", "minTenureMs", "minSamples"].includes(KEY) && (!Number.isSafeInteger(N) || N < 1)) {
          throw new RangeError("autoTransfer " + KEY);
        }
      }
    }
    if (CONFIG.autoTransfer.stepEmaAlpha <= 0 || CONFIG.autoTransfer.stepEmaAlpha > 1) {
      throw new RangeError("autoTransfer stepEmaAlpha");
    }
    return Object.freeze(CONFIG);
  }
};
var AVAILABILITY_CONFIG = AvailabilityRules.availabilityConfig;
var Availability = class {
  constructor(session) {
    this.session = session;
    this.config = session.availability;
    this.peers = /* @__PURE__ */ new Map();
    this.round = null;
    this.branch = "0".repeat(32);
    this.wireBranch = new Uint8Array(16);
    this.anchorId = session.coordinatorId;
    this.recovering = !!session.room?.resumed;
    this.lastPoll = session.clock();
    this.lastAdvance = this.lastPoll;
    this.lastHeartbeat = -Infinity;
    this.tenureAt = this.lastPoll;
    this.lastEvaluation = this.lastPoll;
    this.retryAt = 0;
    this.stepMs = 0;
    this.samples = 0;
    this.requested = this.recovering ? "resume" : null;
    this.states = /* @__PURE__ */ new Map();
  }
  get metrics() {
    return {
      branch: this.branch,
      coordinatorId: this.session.coordinatorId,
      activePlayers: [...this.session.activePlayers],
      suspendedPlayers: this.session.players.filter((id) => !this.session.activePlayers.includes(id)),
      recoveryRequired: this.recovering,
      availabilityDeadlineMs: this.round ? this.round.started + this.config.roundTimeoutMs : null,
      simulationStepMs: this.stepMs,
      simulationSamples: this.samples,
      availabilityPeers: [...this.peers].map(([peerId, observation]) => ({
        peerId,
        state: this.states.get(peerId),
        observedAtMs: observation.at,
        silenceDeadlineMs: observation.at + this.config.silenceMs,
        rttMs: observation.value.rtt,
        jitterMs: observation.value.jitter,
        stepMs: observation.value.stepMs,
        samples: observation.value.samples
      }))
    };
  }
  measureStep(elapsed) {
    const ALPHA = this.config.autoTransfer.stepEmaAlpha;
    this.stepMs = this.samples ? this.stepMs * (1 - ALPHA) + elapsed * ALPHA : elapsed;
    this.samples++;
  }
  summary(now) {
    const S = this.session, NETWORK = S.activePlayers.filter((id) => id !== S.localPlayerId).map((id) => S._core?.getPeerState(id)).filter((p) => p?.handshakeComplete);
    return {
      branch: this.branch,
      epoch: S.epoch,
      tick: S.confirmedTick + 1,
      coordinatorId: S.coordinatorId,
      anchorId: this.anchorId,
      retainedBoundary: !!S._suspendedBootstrap || !!S._core && !S._core.failure && !S._core.resimulating && S._core.confirmedBoundary >= 0,
      activePlayers: [...S.activePlayers],
      pumping: now - this.lastAdvance <= this.config.inputGraceMs,
      eligible: !this.recovering && now - this.lastAdvance <= this.config.inputGraceMs,
      requested: this.requested,
      recovering: this.recovering,
      inputIdleMs: Math.max(0, now - this.lastAdvance),
      stepMs: this.stepMs,
      samples: this.samples,
      rtt: NETWORK.length ? Math.max(...NETWORK.map((p) => p.rtt)) : 0,
      jitter: NETWORK.length ? Math.max(...NETWORK.map((p) => p.jitter)) : 0
    };
  }
  live(now) {
    const S = this.session;
    return AvailabilityRules.sorted(
      S.players.filter(
        (id) => id === S.localPlayerId || this.peers.has(id) && now - this.peers.get(id).at < this.config.silenceMs
      )
    );
  }
  send(ids, op, detail) {
    this.session._broadcast(ids, "availability-" + op, detail);
  }
  poll(now) {
    const S = this.session;
    if (!this.polled) {
      this.polled = true;
      this.lastPoll = now;
      this.lastAdvance = now;
      this.tenureAt = now;
    }
    if (now - this.lastPoll > this.config.resumeGapMs && S.players.length > 1) {
      this.recovering = true;
      this.requested = "resume";
      S.releaseInput();
      S._event("resynchronizing", {
        reason: "pump-gap"
      });
    }
    this.lastPoll = now;
    if (!S._core && !S._suspendedBootstrap && !S.room?.resumed || S._transition && !S._transition.availability) {
      return;
    }
    if (now - this.lastHeartbeat >= this.config.heartbeatMs) {
      this.lastHeartbeat = now;
      this.send(
        S.players.filter((id) => id !== S.localPlayerId && S._links.has(id)),
        "activity",
        this.summary(now)
      );
    }
    const LIVE = this.live(now), SUMMARIES = new Map([
      [S.localPlayerId, this.summary(now)],
      ...[...this.peers].map(([id, p]) => [id, p.value])
    ]);
    for (const ID of S.players) {
      const STATE = !LIVE.includes(ID) ? "unresponsive" : SUMMARIES.get(ID)?.recovering ? "resynchronizing" : !SUMMARIES.get(ID)?.eligible || !S.activePlayers.includes(ID) ? "suspended" : "active";
      if (this.states.get(ID) !== STATE) {
        this.states.set(ID, STATE);
        S._event("participant-state", {
          peerId: ID,
          state: STATE,
          deadlineMs: (this.peers.get(ID)?.at ?? now) + this.config.silenceMs
        });
      }
    }
    const ROUND = this.round;
    if (ROUND) {
      if (now - ROUND.started >= this.config.roundTimeoutMs) {
        this.cancel();
        this.retryAt = now + this.config.retryMs;
        this.requested = "round-timeout";
        S._event("availability-retry");
        return;
      }
      this.drain(now);
      if (this.round !== ROUND) {
        return;
      }
      if (ROUND.replay) {
        const RESULT = S._boundaryWork("bootstrapPulseMs", () => ROUND.replay.pulse());
        S._stats.bootstrapTicks += RESULT.steps ?? 0;
        if (ROUND.replay.done) {
          ROUND.replay = null;
          S._applyMembership(S._transition);
        }
      }
      if (ROUND.leader === S.localPlayerId && ROUND.votes.size === ROUND.participants.length && !ROUND.decision) {
        const CHOICE = this.choose(ROUND);
        ROUND.decision = {
          ...CHOICE,
          branch: ROUND.id,
          epoch: Math.max(S.epoch, ...[...ROUND.votes.values()].map((v) => v.epoch)) + 1
        };
        this.send(ROUND.participants, "decision", {
          round: ROUND.id,
          decision: ROUND.decision
        });
      }
      if (ROUND.leader === S.localPlayerId && ROUND.staged.size === ROUND.participants.length && !ROUND.commitSent) {
        if (new Set(ROUND.staged.values()).size !== 1) {
          throw new Error("availability installation mismatch");
        }
        ROUND.commitSent = true;
        this.send(ROUND.participants, "commit", {
          round: ROUND.id,
          hash: ROUND.staged.get(S.localPlayerId)
        });
      }
      return;
    }
    const ELIGIBLE = LIVE.filter((id) => SUMMARIES.get(id)?.eligible);
    const PARTICIPANTS = LIVE.filter((id) => SUMMARIES.get(id)?.pumping);
    const ALL_RESUMED = !ELIGIBLE.length && LIVE.length === S.players.length && LIVE.every((id) => SUMMARIES.get(id)?.retainedBoundary) && PARTICIPANTS.some((id) => SUMMARIES.get(id)?.recovering);
    const LEADERS = ALL_RESUMED ? PARTICIPANTS : ELIGIBLE;
    if (!LEADERS.length || now < this.retryAt) {
      return;
    }
    if (S.players.some((id) => id !== S.localPlayerId && !this.peers.has(id)) && now - this.tenureAt < this.config.silenceMs) {
      return;
    }
    let reason = ALL_RESUMED ? "all-resume" : this.requested;
    reason ??= PARTICIPANTS.map((id) => SUMMARIES.get(id)?.requested).find(Boolean);
    if (!EQUAL_IDS(ELIGIBLE, S.activePlayers) || PARTICIPANTS.some((id) => SUMMARIES.get(id)?.branch !== this.branch)) {
      reason ??= "liveness";
    }
    let transferTo = null;
    const CONFIG = this.config.autoTransfer;
    if (!reason && CONFIG.enabled && now - this.lastEvaluation >= CONFIG.intervalMs && now - this.tenureAt >= CONFIG.minTenureMs) {
      this.lastEvaluation = now;
      const SCORE = (v) => v.rtt * CONFIG.rttWeight + v.jitter * CONFIG.jitterWeight + v.stepMs * CONFIG.stepWeight;
      const CANDIDATES = ELIGIBLE.filter((id) => SUMMARIES.get(id).samples >= CONFIG.minSamples).sort(
        (a, b) => SCORE(SUMMARIES.get(a)) - SCORE(SUMMARIES.get(b)) || COMPARE_IDS(a, b)
      );
      const CURRENT = SUMMARIES.get(S.coordinatorId), BEST = CANDIDATES[0];
      if (CURRENT?.samples >= CONFIG.minSamples && BEST && BEST !== S.coordinatorId && SCORE(CURRENT) > SCORE(SUMMARIES.get(BEST)) && SCORE(CURRENT) - SCORE(SUMMARIES.get(BEST)) >= CONFIG.minImprovementMs) {
        reason = "auto-transfer";
        transferTo = BEST;
      }
    }
    if (reason && LEADERS[0] === S.localPlayerId) {
      const VOTERS = ALL_RESUMED ? LIVE : PARTICIPANTS;
      this.requested = null;
      this.send(VOTERS, "probe", {
        round: AvailabilityRules.nonce(),
        participants: VOTERS,
        leader: S.localPlayerId,
        reason,
        transferTo
      });
    }
  }
  choose(round) {
    const S = this.session;
    let votes = [...round.votes].filter(([, v]) => v.eligible);
    const ALL_RESUMED = !votes.length;
    if (ALL_RESUMED) {
      if (round.reason !== "all-resume" || round.votes.size !== S.players.length || [...round.votes.values()].some((v) => !v.retainedBoundary) || ![...round.votes.values()].some((v) => v.pumping && v.recovering)) {
        throw new Error("availability has no active donor");
      }
      votes = [...round.votes];
    }
    const GROUPS = /* @__PURE__ */ new Map();
    for (const [ID, V2] of votes) {
      let byHash = GROUPS.get(V2.tick);
      if (!byHash) {
        byHash = /* @__PURE__ */ new Map();
        GROUPS.set(V2.tick, byHash);
      }
      let ids = byHash.get(V2.hash);
      if (!ids) {
        ids = [];
        byHash.set(V2.hash, ids);
      }
      ids.push(ID);
    }
    let majority;
    for (const BY_HASH of GROUPS.values()) {
      for (const IDS of BY_HASH.values()) {
        if (IDS.length > S.players.length / 2 && (!majority || IDS.length > majority.length)) {
          majority = IDS;
        }
      }
    }
    const MAJORITY = majority;
    let donor = MAJORITY?.sort(COMPARE_IDS)[0];
    const LATEST_TICK = Math.max(...votes.map(([, v]) => v.tick));
    const ANCHOR = votes.find(([id, v]) => id === this.anchorId && (!ALL_RESUMED || v.tick === LATEST_TICK))?.[0];
    if (!donor) {
      donor = ANCHOR ?? votes.sort((a, b) => b[1].tick - a[1].tick || COMPARE_IDS(a[0], b[0]))[0][0];
    }
    const V = round.votes.get(donor), ACTIVE_PLAYERS = AvailabilityRules.sorted(
      [...round.votes].filter(([, value]) => value.pumping).map(([id]) => id)
    );
    const COORDINATOR_ID = round.transferTo && ACTIVE_PLAYERS.includes(round.transferTo) ? round.transferTo : ACTIVE_PLAYERS.includes(V.coordinatorId) ? V.coordinatorId : ACTIVE_PLAYERS.includes(donor) ? donor : ACTIVE_PLAYERS[0];
    return {
      donor,
      tick: V.tick,
      hash: V.hash,
      coordinatorId: COORDINATOR_ID,
      activePlayers: ACTIVE_PLAYERS,
      basis: MAJORITY ? "roster-majority" : ANCHOR ? "responsive-coordinator" : "active-branch",
      votes: MAJORITY?.length ?? 0,
      rosterSize: S.players.length
    };
  }
  handle(from, m, now) {
    const S = this.session, OP = m.op.slice("availability-".length);
    if (!S.players.includes(from)) {
      return;
    }
    if (OP === "activity") {
      if (!AvailabilityRules.branchValid(m.branch) || !Number.isSafeInteger(m.tick) || m.tick < 0 || !Number.isInteger(m.epoch) || m.epoch < 0 || !Array.isArray(m.activePlayers) || m.activePlayers.length > S.membership.maxPlayers || typeof m.eligible !== "boolean" || typeof m.retainedBoundary !== "boolean" || ["stepMs", "rtt", "jitter", "samples", "inputIdleMs"].some((k) => !Number.isFinite(m[k]) || m[k] < 0)) {
        throw new Error("invalid availability observation");
      }
      if (!S.players.includes(m.coordinatorId) || m.activePlayers.some((id) => !S.players.includes(id))) {
        return;
      }
      this.peers.set(from, {
        at: now,
        value: m
      });
      return;
    }
    if (OP === "probe") {
      if (!AvailabilityRules.branchValid(m.round) || m.leader !== from || !Array.isArray(m.participants) || !EQUAL_IDS(AvailabilityRules.sorted([...new Set(m.participants)]), m.participants) || !m.participants.includes(S.localPlayerId) || m.participants.some((id) => !S.players.includes(id))) {
        return;
      }
      if (S._transition && !S._transition.availability) {
        return;
      }
      if (this.round?.id === m.round || this.round && COMPARE_IDS(this.round.leader, from) <= 0) {
        return;
      }
      this.cancel();
      if (S._core?.resimulating) {
        S._core.poll();
      }
      const ROUND2 = this.round = {
        id: m.round,
        leader: from,
        participants: m.participants,
        reason: m.reason,
        transferTo: m.transferTo,
        started: now,
        votes: /* @__PURE__ */ new Map(),
        staged: /* @__PURE__ */ new Map(),
        decision: null,
        replay: null
      };
      ROUND2.bootstrap = S._core ? S._exportBootstrap() : S._suspendedBootstrap;
      const VOTE = {
        ...this.summary(now),
        hash: ROUND2.bootstrap?.hash ?? 0
      };
      ROUND2.sourceBaseTick = S.baseTick;
      ROUND2.sourceEpoch = S.epoch;
      ROUND2.original = SAVE_SNAPSHOT(S.adapter, new ByteBuffer()).slice();
      if (ROUND2.reason === "all-resume" && VOTE.retainedBoundary && VOTE.tick === S.tick) {
        if (!ROUND2.bootstrap || HASH_BYTES(ROUND2.original) !== VOTE.hash) {
          throw new Error("availability retained boundary changed");
        }
        ROUND2.bootstrap = {
          ...ROUND2.bootstrap,
          checkpoint: {
            tick: ROUND2.bootstrap.tick,
            bytes: ROUND2.original.slice(),
            hash: VOTE.hash
          },
          frames: []
        };
      }
      this.send(ROUND2.participants, "vote", {
        round: ROUND2.id,
        vote: VOTE
      });
      S._event("availability-preparing", {
        reason: ROUND2.reason,
        deadlineMs: now + this.config.roundTimeoutMs
      });
      return;
    }
    const ROUND = this.round;
    if (!ROUND || m.round !== ROUND.id || !ROUND.participants.includes(from)) {
      return;
    }
    if (OP === "vote") {
      const V = m.vote;
      if (!AvailabilityRules.branchValid(V?.branch) || !Number.isSafeInteger(V.tick) || V.tick < 0 || !Number.isInteger(V.hash) || V.hash < 0 || V.hash > 4294967295 || !Number.isInteger(V.epoch) || V.epoch < 0 || V.epoch > 65534 || typeof V.eligible !== "boolean" || typeof V.pumping !== "boolean" || typeof V.recovering !== "boolean" || typeof V.retainedBoundary !== "boolean" || V.eligible && !V.pumping || !Array.isArray(V.activePlayers) || V.activePlayers.some((id) => !S.players.includes(id)) || !S.players.includes(V.coordinatorId)) {
        throw new Error("invalid availability vote");
      }
      ROUND.votes.set(from, V);
      return;
    }
    if (OP === "decision" && from === ROUND.leader && !S._transition) {
      if (ROUND.votes.size !== ROUND.participants.length) {
        ROUND.pendingDecision = m;
        return;
      }
      const EXPECTED = this.choose(ROUND), D = m.decision;
      if (!AvailabilityRules.equal(EXPECTED, Object.fromEntries(Object.keys(EXPECTED).map((k) => [k, D?.[k]]))) || D.branch !== ROUND.id || D.epoch !== Math.max(S.epoch, ...[...ROUND.votes.values()].map((v) => v.epoch)) + 1 || D.epoch > 65534) {
        throw new Error("availability decision certificate");
      }
      ROUND.decision = D;
      if (S.localPlayerId === D.donor) {
        this.send(ROUND.participants, "checkpoint", {
          round: ROUND.id,
          bootstrap: ROUND.bootstrap,
          baseTick: ROUND.sourceBaseTick,
          sourceEpoch: ROUND.sourceEpoch
        });
      }
      S._event("branch-selected", {
        ...D,
        reason: ROUND.reason,
        discardedTick: S.tick
      });
      return;
    }
    if (OP === "checkpoint" && !ROUND.decision) {
      ROUND.pendingCheckpoint = {
        from,
        message: m
      };
      return;
    }
    if (OP === "checkpoint" && from === ROUND.decision?.donor && !S._transition) {
      const D = ROUND.decision;
      if (m.bootstrap?.hash !== D.hash || m.baseTick + m.bootstrap?.tick !== D.tick || m.sourceEpoch !== ROUND.votes.get(from).epoch || !EQUAL_IDS(m.bootstrap.players, ROUND.votes.get(from).activePlayers)) {
        throw new Error("availability checkpoint certificate");
      }
      S._transition = {
        availability: true,
        proposal: {
          epoch: D.epoch,
          oldPlayers: [...S.players],
          players: [...S.players],
          joined: [],
          left: [],
          activePlayers: D.activePlayers,
          coordinatorId: D.coordinatorId,
          reason: ROUND.reason,
          branch: D.branch
        },
        participants: ROUND.participants,
        target: D.tick,
        startedAt: now,
        applied: false,
        boundaryLoaded: true,
        commandSequences: S._bootstrapCommandSequences(m.bootstrap, S.players)
      };
      ROUND.replay = createBootstrapReplay({
        adapter: S._adapter(m.baseTick, m.sourceEpoch),
        bootstrap: m.bootstrap,
        maxCatchupSteps: S.membership.maxCatchupSteps,
        maxCatchupMs: S.membership.snapshotBudgetMs,
        maxSnapshotBytes: S.profile.maxSnapshotBytes,
        maxSuffixTicks: S._bootstrapSuffixLimit,
        maxCommandBytes: S.profile.maxCommandBytes,
        maxPendingCommands: S.profile.maxPendingCommands,
        maxReplayBytes: S.membership.maxTransferBytes,
        simulationVersion: S.simulationVersion,
        inputSize: S.inputSize,
        tickRate: S.profile.tickRate,
        seed: S.seed
      });
      S._stats.bootstrapBytes += m.bootstrap.checkpoint.bytes.length;
      return;
    }
    if (OP === "staged") {
      if (!Number.isInteger(m.hash)) {
        throw new Error("availability staged hash");
      }
      ROUND.staged.set(from, m.hash);
      return;
    }
    if (OP === "commit" && from === ROUND.leader) {
      if (ROUND.staged.size !== ROUND.participants.length || !S._transition?.applied) {
        ROUND.pendingCommit = m;
        return;
      }
      if ([...ROUND.staged.values()].some((hash) => hash !== m.hash) || S._transition.postHash !== m.hash) {
        throw new Error("availability commit certificate");
      }
      const TR = S._transition;
      if (ROUND.reason === "auto-transfer" || ROUND.participants.length === S.players.length) {
        this.anchorId = TR.proposal.coordinatorId;
      }
      this.branch = TR.proposal.branch;
      this.recovering = false;
      this.tenureAt = now;
      this.lastEvaluation = now;
      this.retryAt = now + this.config.retryMs;
      this.wireBranch = Uint8Array.from(this.branch.match(/../g), (hex) => parseInt(hex, 16));
      this.requested = null;
      if (ROUND.votes.get(S.localPlayerId).pumping) {
        this.lastAdvance = now;
      }
      TR.discardCommands = ROUND.votes.get(S.localPlayerId).branch !== ROUND.votes.get(ROUND.decision.donor).branch || ROUND.votes.get(S.localPlayerId).tick === ROUND.decision.tick && ROUND.votes.get(S.localPlayerId).hash !== ROUND.decision.hash;
      const PREVIOUS_COORDINATOR = S.coordinatorId;
      this.round = null;
      S._commit(TR);
      if (S.coordinatorId !== PREVIOUS_COORDINATOR) {
        S._event("coordinator-changed", {
          previousCoordinatorId: PREVIOUS_COORDINATOR,
          coordinatorId: S.coordinatorId,
          reason: ROUND.reason
        });
      }
      return;
    }
  }
  installed(hash) {
    this.send(this.round.participants, "staged", {
      round: this.round.id,
      hash
    });
  }
  drain(now) {
    const R = this.round;
    if (R?.pendingDecision && R.votes.size === R.participants.length) {
      const M = R.pendingDecision;
      R.pendingDecision = null;
      this.handle(R.leader, M, now);
    }
    if (R?.pendingCheckpoint && R.decision) {
      const P = R.pendingCheckpoint;
      R.pendingCheckpoint = null;
      this.handle(P.from, P.message, now);
    }
    if (R?.pendingCommit && R.staged.size === R.participants.length && this.session._transition?.applied) {
      const M = R.pendingCommit;
      R.pendingCommit = null;
      this.handle(R.leader, M, now);
    }
  }
  cancel() {
    this.round?.replay?.cancel();
    const S = this.session, TR = S._transition;
    if (TR?.availability) {
      TR.stageJob?.cancel();
      if (this.round?.original) {
        S.adapter.load(this.round.original);
      }
      S._transition = null;
    }
    this.round = null;
  }
};

// modules/rollback/room-session.js
var RoomSessionRules = class {
  static ordered(ids) {
    return [...ids].sort(COMPARE_IDS);
  }
  static idValid(id) {
    return typeof id === "string" && id.length > 0 && id.length <= 128;
  }
  /** A membership boundary composes fixed-roster sessions, never game worlds. */
  static createRoomSession(options) {
    return new RoomSession(options);
  }
};
var CREATE_ROOM_SESSION = RoomSessionRules.createRoomSession;
var ROOM_MAGIC = 827477316;
var WIRE_HEADER = 24;
var MAX_EPOCH = 65534;
var BRANCH_MAGIC = 843205956;
var BRANCH_HEADER = 36;
var RoomSession = class {
  constructor({
    mode = "local",
    room,
    localPlayerId = room?.localPlayerId ?? "local",
    sessionId = room?.sessionId ?? "local",
    simulationVersion,
    seed = 1,
    inputSize,
    profile = PROFILES.lockstep,
    adapter,
    membership = {},
    clock = NOW_MS,
    onEvent = () => {
    },
    availability = {},
    roomOwnerId = room?.coordinatorId ?? localPlayerId,
    localFastPath = false,
    recordReplay = false
  } = {}) {
    if (!["local", "online"].includes(mode) || !RoomSessionRules.idValid(localPlayerId) || !RoomSessionRules.idValid(sessionId)) {
      throw new TypeError("room session identity/mode");
    }
    if (typeof localFastPath !== "boolean" || typeof recordReplay !== "boolean") {
      throw new TypeError("localFastPath/recordReplay");
    }
    INTEGER(inputSize, "inputSize", 1, 1024);
    if (!RoomSessionRules.idValid(simulationVersion) || sessionId.length > 116) {
      throw new TypeError("room simulationVersion/sessionId");
    }
    if (mode === "local" && room) {
      throw new TypeError("local room cannot own online transport");
    }
    if (profile.mode && !["lockstep", "rollback"].includes(profile.mode)) {
      throw new TypeError("session mode");
    }
    if (!adapter || ["step", "saveInto", "load", "validateSnapshot", "applyMembership"].some(
      (k) => typeof adapter[k] !== "function"
    )) {
      throw new TypeError("room simulation adapter");
    }
    if (mode === "online" && (!room || typeof room.subscribe !== "function" || typeof room.connectMesh !== "function" || typeof room.setRoster !== "function")) {
      throw new TypeError("dynamic room capability");
    }
    if (typeof clock !== "function" || typeof onEvent !== "function") {
      throw new TypeError("room session capability");
    }
    this.mode = mode;
    this.room = room;
    this.localPlayerId = localPlayerId;
    this.sessionId = sessionId;
    this.simulationVersion = simulationVersion;
    this.seed = seed;
    this.inputSize = inputSize;
    this.adapter = adapter;
    this.clock = clock;
    this.onEvent = onEvent;
    this.membership = Object.freeze({
      maxPlayers: 5,
      transitionTimeoutMs: 15e3,
      reconnectGraceMs: 1e4,
      joinRetryMs: 500,
      maxCatchupSteps: 4,
      maxTransferBytes: 8 * 1024 * 1024,
      maxControlMessagesPerPulse: 32,
      snapshotBudgetMs: 8,
      ...membership
    });
    for (const [K, V] of Object.entries(this.membership)) {
      INTEGER(V, K, 1, 2147483647);
    }
    INTEGER(this.membership.maxCatchupSteps, "maxCatchupSteps", 1, 8192);
    INTEGER(this.membership.maxPlayers, "maxPlayers", 1, 8);
    INTEGER(this.membership.maxTransferBytes, "maxTransferBytes", CHUNK_SIZE, 128 * 1024 * 1024);
    const SIMULATION_MODE = profile.mode ?? "lockstep";
    if (localFastPath && (mode !== "local" || SIMULATION_MODE !== "lockstep")) {
      throw new TypeError("localFastPath requires a local lockstep RoomSession");
    }
    const PROFILE = {
      ...SIMULATION_MODE === "rollback" ? PROFILES.action : PROFILES.lockstep,
      ...profile,
      mode: SIMULATION_MODE,
      adaptiveInputDelay: SIMULATION_MODE === "rollback" ? profile.adaptiveInputDelay ?? true : false
    };
    const INTERVAL = RESOLVE_SNAPSHOT_INTERVAL(PROFILE);
    if (INTERVAL !== void 0) {
      PROFILE.confirmedSnapshotIntervalTicks = INTERVAL;
    }
    this.profile = Object.freeze(PROFILE);
    this.localFastPath = localFastPath;
    this.availability = AVAILABILITY_CONFIG(availability);
    if (localFastPath && this.availability.mode !== "strict") {
      throw new TypeError("localFastPath requires strict availability");
    }
    if (recordReplay && this.availability.mode !== "strict") {
      throw new TypeError("recordReplay requires strict availability");
    }
    this.recordReplay = recordReplay;
    this._replaySegments = [];
    if (!RoomSessionRules.idValid(roomOwnerId)) {
      throw new TypeError("roomOwnerId");
    }
    this.roomOwnerId = roomOwnerId;
    this.codec = createValueCodec({
      maxBytes: this.membership.maxTransferBytes,
      maxEntries: Math.min(this.membership.maxTransferBytes, 1e6),
      maxDepth: 32
    });
    this.contract = HASH_BYTES(
      this.codec.encode({
        version: SIMULATION_MODE === "rollback" ? 3 : 2,
        protocol: PROTOCOL_VERSION,
        mode: this.profile.mode,
        rollbackWindowTicks: this.profile.rollbackWindowTicks,
        stateHistorySize: this.profile.stateHistorySize,
        simulationVersion,
        seed,
        inputSize,
        maxPlayers: this.membership.maxPlayers,
        tickRate: this.profile.tickRate,
        baseInputDelayTicks: this.profile.baseInputDelayTicks,
        checksumInterval: this.profile.checksumInterval,
        ...INTERVAL === void 0 ? {} : { confirmedSnapshotIntervalTicks: INTERVAL },
        ...this.availability.mode === "available" ? {
          availability: this.availability
        } : {}
      })
    );
    this.epoch = room?.epoch ?? 0;
    this.baseTick = 0;
    this.coordinatorId = room?.coordinatorId ?? localPlayerId;
    this.players = Object.freeze(RoomSessionRules.ordered(mode === "online" ? room.players : [localPlayerId]));
    this.activePlayers = this.players;
    this._availability = this.availability.mode === "available" ? new Availability(this) : null;
    this._retainedCommandSequences = Object.fromEntries(this.players.map((id) => [id, 0]));
    this._suspendedCommands = null;
    this.closed = false;
    this._failure = null;
    this._core = null;
    this._transition = null;
    this._links = /* @__PURE__ */ new Map();
    this._retirePeers = /* @__PURE__ */ new Map();
    this._admissionQueue = /* @__PURE__ */ new Map();
    this._incoming = [];
    this._incomingBytes = 0;
    this._lastInput = new Uint8Array(inputSize);
    this._pendingBeforeJoin = [];
    this._messageSequence = 0;
    this._joinSent = false;
    this._startedAt = clock();
    this._interruptedAt = null;
    this._leavePromise = null;
    this._leaveResolve = null;
    this._leaveReject = null;
    this._stats = {
      transitions: 0,
      bootstrapBytes: 0,
      bootstrapTicks: 0,
      rejectedMessages: 0,
      sentControlBytes: 0,
      receivedControlBytes: 0,
      membershipPrepareMs: 0,
      membershipCommitMs: 0,
      bootstrapPrepareMs: 0,
      bootstrapPulseMs: 0,
      maxBoundaryTaskMs: 0,
      boundaryLongTasks: 0
    };
    this._totals = {
      snapshotSaves: 0,
      serializedSnapshotBytes: 0,
      stateHashComputations: 0,
      hashedStateBytes: 0
    };
    if (mode === "local" || this.players.includes(localPlayerId) && !room?.resumed) {
      this.adapter.applyMembership({
        epoch: this.epoch,
        tick: 0,
        players: [...this.players],
        joined: [...this.players],
        left: [],
        coordinatorId: this.coordinatorId,
        reason: "initial"
      });
      this._startCore();
    }
    if (room) {
      this._unsubscribeRoom = room.subscribe((event) => {
        if (this.closed || this.failure) {
          return;
        }
        if (event.type === "peer-connected") {
          this._attach(event.peerId, event.transport);
        }
        if (event.type === "peer-disconnected") {
          if (!this.players.includes(event.peerId) && !this._transition?.participants.includes(event.peerId)) {
            const LINK = this._links.get(event.peerId);
            LINK?.unsubscribe?.();
            LINK?.detachCore?.();
            this._links.delete(event.peerId);
          }
          this._event("peer-disconnected", {
            peerId: event.peerId,
            reason: event.reason
          });
        }
        if (event.type === "room-failed") {
          this._fail("transport-failed", {
            reason: event.reason
          });
        }
      });
      for (const [ID, TRANSPORT] of room.transports) {
        this._attach(ID, TRANSPORT);
      }
    }
  }
  get tick() {
    return this.baseTick + (this._core?.tick ?? 0);
  }
  get confirmedTick() {
    return this._core ? this.baseTick + Math.min(this._core.tick - 1, this._core.confirmedTick) : this.baseTick - 1;
  }
  // 예측이 빗나가면 해당 구간의 임시 저장본이 폐기되어 확정본 간격이 N보다 길 수 있다.
  get _bootstrapSuffixLimit() {
    return this.profile.mode === "rollback" ? this.profile.stateHistorySize : this.profile.checksumInterval;
  }
  get inputDelay() {
    return this._core?.inputDelay ?? this.profile.baseInputDelayTicks;
  }
  /** Global tick metadata; command sequences retain their core-assigned values. */
  get localInputState() {
    const STATE = this._core?.localInputState;
    if (!STATE) {
      return null;
    }
    return {
      ...STATE,
      epoch: this.epoch,
      baseTick: this.baseTick,
      tick: this.tick,
      confirmedTick: this.confirmedTick,
      captures: STATE.captures.map((c) => ({
        ...c,
        captureTick: c.captureTick + this.baseTick,
        executeTick: c.executeTick + this.baseTick,
        commands: c.commands.map((command) => ({
          ...command,
          executeTick: command.executeTick + this.baseTick
        }))
      })),
      capture: STATE.capture ? {
        ...STATE.capture,
        captureTick: STATE.capture.captureTick + this.baseTick,
        executeTick: STATE.capture.executeTick + this.baseTick,
        commands: STATE.capture.commands.map((c) => ({
          ...c,
          executeTick: c.executeTick + this.baseTick
        }))
      } : null
    };
  }
  /** core가 없으면 null. 있으면 마지막 로컬 capture sequence(core마다 새로 셈). */
  get localCaptureSequence() {
    return this._core ? this._core.localCaptureSequence : null;
  }
  /** core의 readLocalCaptures 결과를 전역 tick으로 제자리에서 바꿉니다(항목은 호출마다 새 복사본). */
  readLocalCaptures(afterSequence, out) {
    out.length = 0;
    if (!this._core) {
      return out;
    }
    this._core.readLocalCaptures(afterSequence, out);
    for (let i = 0; i < out.length; i++) {
      const C = out[i];
      C.captureTick += this.baseTick;
      C.executeTick += this.baseTick;
      for (let c = 0; c < C.commands.length; c++) {
        C.commands[c].executeTick += this.baseTick;
      }
    }
    return out;
  }
  get failure() {
    return this._failure ?? this._core?.failure;
  }
  get ready() {
    return !this.closed && !this.failure && !this._availability?.round && !this._availability?.recovering && this._availability?.requested !== "state-mismatch" && !this._transition && !!this._core?.ready;
  }
  get resimulating() {
    return !!this._availability?.round || this._transition?.proposal.reason === "reconnect" || !!this._transition?.replay || !!this._core?.resimulating;
  }
  get pace() {
    return this._core?.pace ?? 1;
  }
  get status() {
    if (this.closed) {
      return "closed";
    }
    if (this.failure) {
      return "failed";
    }
    if (this._availability?.round || this._availability?.recovering || this._availability?.requested === "state-mismatch") {
      return "resynchronizing";
    }
    if (!this.activePlayers.includes(this.localPlayerId) && this.players.includes(this.localPlayerId)) {
      return "suspended";
    }
    if (this._transition?.replay) {
      return "catching-up";
    }
    if (this._transition) {
      return "membership";
    }
    return this._core?.status ?? "joining";
  }
  get metrics() {
    const CORE = this._core?.metrics ?? {};
    const SUMS = Object.fromEntries(Object.entries(this._totals).map(([k, v]) => [k, v + (CORE[k] ?? 0)]));
    return {
      ...CORE,
      ...SUMS,
      ...this._stats,
      ...this._availability?.metrics,
      tick: this.tick,
      confirmedTick: this.confirmedTick,
      epoch: this.epoch,
      pendingAdmissions: this._admissionQueue.size,
      controlIncomingBytes: this._incomingBytes,
      controlQueuedBytes: [...this._links.values()].reduce((n, l) => n + l.queuedBytes, 0),
      controlReceivingBytes: [...this._links.values()].reduce((n, l) => n + (l.incoming?.bytes.length ?? 0), 0)
    };
  }
  getPeerState(id) {
    return this._core?.getPeerState(id);
  }
  /** `throughTick`(전역 tick)이 있으면 그 경계 뒤에 확정된 틱은 이 세대 구간에 넣지 않습니다. */
  _replaySegment(throughTick = null) {
    return {
      ...throughTick === null ? this._core.exportReplay() : this._core._exportReplay(throughTick - this.baseTick),
      baseTick: this.baseTick,
      membershipEpoch: this.epoch
    };
  }
  exportReplay() {
    if (!this.recordReplay) {
      throw new Error("replay requires recordReplay");
    }
    if (this.resimulating) {
      throw new Error("finish rollback before exporting replay");
    }
    return {
      seed: this.seed,
      players: [...this.players],
      segments: [...this._replaySegments, ...this._core ? [this._replaySegment()] : []]
    };
  }
  getStateHash(tick = this.tick) {
    return this.resimulating ? void 0 : this._core?.getStateHash(tick - this.baseTick);
  }
  _event(type, detail = {}) {
    try {
      this.onEvent({
        type,
        tick: this.tick,
        epoch: this.epoch,
        ...detail
      });
    } catch {
    }
  }
  _fail(type, detail = {}) {
    if (this.closed || this._failure) {
      return;
    }
    this._failure = Object.freeze({
      type,
      ...detail
    });
    try {
      this._availability?.cancel();
    } catch (error) {
      this._failure = Object.freeze({
        type,
        ...detail,
        restoreError: error.message
      });
    }
    try {
      this._transition?.replay?.cancel();
    } catch {
    }
    try {
      this._transition?.stageJob?.cancel();
    } catch {
    }
    if (this._transition) {
      this._transition.preparedState = null;
      this._transition.stageJob = null;
    }
    this._leaveReject?.(new Error(type));
    this._leaveResolve = this._leaveReject = null;
    this._unsubscribeRoom?.();
    for (const LINK of this._links.values()) {
      LINK.unsubscribe?.();
      LINK.detachCore?.();
    }
    this._links.clear();
    this._incoming.length = 0;
    this._incomingBytes = 0;
    this.room?.close();
    this._event(type, detail);
  }
  _adapter(baseTick = this.baseTick, epoch = this.epoch) {
    const A = this.adapter;
    const CONTEXT_AT = (context = {}) => ({
      ...context,
      tick: (context.tick ?? 0) + baseTick,
      membershipEpoch: epoch,
      ...this._availability ? {
        players: [...this.players],
        activePlayers: context.players ?? [...this.activePlayers]
      } : {}
    });
    return {
      saveInto: (out) => A.saveInto(out),
      load: (data, context) => context ? A.load(data, context) : A.load(data),
      ...typeof A.saveJob === "function" ? {
        saveJob: () => A.saveJob()
      } : {},
      ...typeof A.prepareSnapshotJob === "function" && typeof A.loadPreparedSnapshot === "function" ? {
        prepareSnapshotJob: (data, context) => A.prepareSnapshotJob(data, CONTEXT_AT(context)),
        loadPreparedSnapshot: (prepared, context) => A.loadPreparedSnapshot(prepared, CONTEXT_AT(context))
      } : {},
      ...typeof A.prepareSnapshot === "function" && typeof A.loadPreparedSnapshot === "function" ? {
        prepareSnapshot: (data, context) => A.prepareSnapshot(data, CONTEXT_AT(context)),
        loadPreparedSnapshot: (prepared, context) => A.loadPreparedSnapshot(prepared, CONTEXT_AT(context))
      } : {},
      validateSnapshot: (data, context = {}) => A.validateSnapshot(data, CONTEXT_AT(context)),
      step: (context) => {
        context.tick += baseTick;
        context.membershipEpoch = epoch;
        for (const FRAME of context.inputs) {
          for (const COMMAND of FRAME.commands) {
            COMMAND.executeTick += baseTick;
            if (COMMAND.executeTick !== context.tick) {
              throw new Error("reserved command execution tick");
            }
          }
        }
        const START = this._availability ? NOW_MS() : 0;
        try {
          return A.step(context);
        } finally {
          if (this._availability && !context.resimulating) {
            this._availability.measureStep(Math.max(0, NOW_MS() - START));
          }
        }
      }
    };
  }
  _exportBootstrap(options) {
    const BOOTSTRAP = this._core.exportConfirmedBootstrap(options);
    return {
      ...BOOTSTRAP,
      roomCommandSequences: {
        ...this._retainedCommandSequences,
        ...BOOTSTRAP.commandSequences
      }
    };
  }
  _bootstrapCommandSequences(bootstrap, players) {
    const SEQUENCES = bootstrap.roomCommandSequences;
    if (!SEQUENCES || Object.keys(SEQUENCES).length !== players.length || players.some((id) => !Object.hasOwn(SEQUENCES, id))) {
      throw new Error("room command sequence roster");
    }
    for (const ID of players) {
      INTEGER(SEQUENCES[ID], "room command sequence");
    }
    for (const ID of bootstrap.players) {
      if (SEQUENCES[ID] !== bootstrap.commandSequences[ID]) {
        throw new Error("room command sequence baseline");
      }
    }
    return SEQUENCES;
  }
  _startCore(commandState, commandSequences, boundary) {
    if (commandState) {
      const OFFSET = (commandState.tickOffset ?? 0) - this.baseTick;
      commandState = {
        ...commandState,
        sealedThrough: Math.max(-1, (commandState.sealedThrough ?? -1) + OFFSET),
        commands: commandState.commands.map((c) => ({
          ...c,
          executeTick: c.executeTick + OFFSET
        })),
        inputs: (commandState.inputs ?? []).filter((f) => f.tick + OFFSET >= 0).map((f) => ({
          ...f,
          tick: f.tick + OFFSET
        })),
        tickOffset: 0
      };
      if (commandState.commands.some((c) => c.executeTick < 0)) {
        throw new Error("reserved command precedes accepted boundary; resynchronization required");
      }
    }
    const OPTIONS = {
      players: [...this.activePlayers],
      localPlayerId: this.localPlayerId,
      authorityPlayerId: this.coordinatorId,
      sessionId: this.sessionId + ":" + this.epoch,
      simulationVersion: this.simulationVersion,
      seed: this.seed,
      inputSize: this.inputSize,
      profile: this.profile,
      snapshotTickOffset: this.baseTick,
      adapter: this._adapter(),
      localCommandState: commandState,
      initialCommandSequences: commandSequences ? Object.fromEntries(this.activePlayers.map((id) => [id, commandSequences[id] ?? 0])) : void 0,
      clock: this.clock,
      recordReplay: this.recordReplay,
      onEvent: (event) => {
        if (event.type !== "closed") {
          this._event(event.type, {
            ...event,
            tick: event.tick + this.baseTick,
            ...event.schedule ? {
              schedule: {
                ...event.schedule,
                baseTick: this.baseTick
              }
            } : {},
            ...Array.isArray(event.commands) ? {
              commands: event.commands.map((c) => ({
                ...c,
                executeTick: c.executeTick + this.baseTick
              }))
            } : {},
            ...Number.isSafeInteger(event.executeTick) ? {
              executeTick: event.executeTick + this.baseTick
            } : {},
            ...["rollback", "recovered", "reconciled"].includes(event.type) ? {
              from: event.from + this.baseTick,
              target: event.target + this.baseTick,
              ...event.restoredFrom === void 0 ? {} : { restoredFrom: event.restoredFrom + this.baseTick }
            } : {}
          });
        }
      }
    };
    if (this.localFastPath && boundary) {
      throw new Error("local fast path cannot install a recovery boundary");
    }
    this._core = boundary ? CREATE_SESSION_FROM_BOUNDARY(OPTIONS, boundary.bytes, boundary.hash) : this.localFastPath ? CREATE_LOCAL_FAST_PATH_SESSION(OPTIONS) : CREATE_SESSION(OPTIONS);
    this._core._setWireTag(this.epoch + 1);
    if (this._availability) {
      this._core._delegateRoomRecovery(() => {
        this._availability.requested = "state-mismatch";
      });
    }
    this.profile = this._core.profile;
    for (const [ID, LINK] of this._links) {
      this._attachCore(ID, LINK);
    }
    for (const PAYLOAD of this._pendingBeforeJoin.splice(0)) {
      this._core.queueCommand(PAYLOAD);
    }
  }
  _attachCore(id, link) {
    link.detachCore?.();
    link.detachCore = null;
    if (!this._core || !this.activePlayers.includes(id) || id === this.localPlayerId) {
      return;
    }
    const EPOCH = this.epoch, SESSION = this;
    link.detachCore = this._core.attachTransport(id, {
      get state() {
        return link.transport.state ?? "open";
      },
      send(data) {
        if (SESSION.closed || EPOCH !== SESSION.epoch) {
          return false;
        }
        const OUT = data;
        if (!SESSION._availability) {
          return link.transport.send(OUT);
        }
        const CAPACITY = CHUNK_SIZE - BRANCH_HEADER, FRAGMENTED = OUT.length > CAPACITY;
        for (let offset = 0; offset < OUT.length; offset += CAPACITY) {
          const PART = OUT.subarray(offset, offset + CAPACITY), ENVELOPE = new Uint8Array(PART.length + BRANCH_HEADER), VIEW = new DataView(ENVELOPE.buffer);
          VIEW.setUint32(0, BRANCH_MAGIC, true);
          ENVELOPE[4] = 1;
          ENVELOPE[5] = FRAGMENTED ? 1 : OUT[5];
          VIEW.setUint32(8, new DataView(OUT.buffer, OUT.byteOffset).getUint32(8, true), true);
          VIEW.setUint32(12, offset, true);
          VIEW.setUint32(16, OUT.length, true);
          ENVELOPE.set(SESSION._availability.wireBranch, 20);
          ENVELOPE.set(PART, BRANCH_HEADER);
          if (link.transport.send(ENVELOPE) === false) {
            return false;
          }
        }
        return true;
      },
      subscribe(fn) {
        link.coreReceive = fn;
        return () => {
          if (link.coreReceive === fn) {
            link.coreReceive = null;
          }
        };
      },
      subscribeStatus(fn) {
        return link.transport.subscribeStatus?.(fn) ?? (() => {
        });
      }
    });
    for (const PACKET of link.future.splice(0)) {
      this._receiveWire(id, link, PACKET);
    }
  }
  _attach(id, transport) {
    if (!RoomSessionRules.idValid(id) || id === this.localPlayerId || !transport?.send || !transport.subscribe) {
      return;
    }
    const OLD = this._links.get(id);
    if (OLD?.transport === transport) {
      return;
    }
    OLD?.unsubscribe?.();
    OLD?.detachCore?.();
    const LINK = {
      transport,
      queue: [],
      queuedBytes: 0,
      incoming: null,
      coreReceive: null,
      future: [],
      detachCore: null,
      lastControlSerial: 0
    };
    this._links.set(id, LINK);
    LINK.unsubscribe = transport.subscribe((data) => {
      if (!this.closed && this._links.get(id) === LINK) {
        this._receiveWire(id, LINK, data);
      }
    });
    this._attachCore(id, LINK);
    if (!this._core && id === this.coordinatorId) {
      this._joinSent = false;
    }
  }
  _boundaryFrozen() {
    if (this._availability?.round || this._availability?.recovering || this._availability?.requested === "state-mismatch") {
      return true;
    }
    const TR = this._transition;
    return !!TR && (TR.proposal.reason === "reconnect" || !!TR.stageJob || !!TR.preparedState || TR.applied || !!TR.replay);
  }
  _receiveWire(id, link, raw) {
    try {
      let data = BYTES(raw);
      if (this._availability && data.length >= BRANCH_HEADER && new DataView(data.buffer, data.byteOffset).getUint32(0, true) === BRANCH_MAGIC) {
        if (data.length > CHUNK_SIZE || data[4] !== 1 || this._availability.wireBranch.some((n, i) => data[20 + i] !== n)) {
          return;
        }
        const ENVELOPE = new DataView(data.buffer, data.byteOffset), SERIAL2 = ENVELOPE.getUint32(8, true), OFFSET2 = ENVELOPE.getUint32(12, true), TOTAL2 = ENVELOPE.getUint32(16, true);
        const PART = data.subarray(BRANCH_HEADER);
        if (!TOTAL2 || TOTAL2 > CHUNK_SIZE || OFFSET2 + PART.length > TOTAL2) {
          throw new Error("branch wire capacity");
        }
        if (!OFFSET2 && TOTAL2 === PART.length) {
          data = PART;
        } else {
          if (!OFFSET2) {
            link.branchIncoming = {
              serial: SERIAL2,
              bytes: new Uint8Array(TOTAL2),
              offset: 0,
              at: this.clock()
            };
          }
          const PENDING = link.branchIncoming;
          if (!PENDING || PENDING.serial !== SERIAL2 || PENDING.bytes.length !== TOTAL2 || OFFSET2 !== PENDING.offset) {
            return;
          }
          PENDING.bytes.set(PART, OFFSET2);
          PENDING.offset += PART.length;
          if (PENDING.offset !== TOTAL2) {
            return;
          }
          data = PENDING.bytes;
          link.branchIncoming = null;
        }
      } else if (this._availability && data.length >= 4 && new DataView(data.buffer, data.byteOffset).getUint32(0, true) === MAGIC) {
        return;
      }
      if (data.length < 12 || data.length > CHUNK_SIZE) {
        throw new Error("room wire size");
      }
      const VIEW = new DataView(data.buffer, data.byteOffset, data.length), MAGIC_LOCAL = VIEW.getUint32(0, true);
      if (MAGIC_LOCAL === MAGIC) {
        if (this._availability?.polled && this.clock() - this._availability.lastPoll > this.availability.resumeGapMs) {
          this._availability.recovering = true;
          this._availability.requested = "resume";
        }
        const EPOCH = VIEW.getUint16(6, true) - 1;
        if (EPOCH === this.epoch && link.coreReceive && !this._boundaryFrozen()) {
          link.coreReceive(data);
        } else if (EPOCH === this.epoch + 1 && this._transition && link.future.length < 64) {
          link.future.push(data.slice());
        }
        return;
      }
      if (MAGIC_LOCAL !== ROOM_MAGIC || data.length < WIRE_HEADER || data[4] !== 1 || data[5] !== 0) {
        throw new Error("room wire protocol");
      }
      const SERIAL = VIEW.getUint32(8, true), TOTAL = VIEW.getUint32(12, true), OFFSET = VIEW.getUint32(16, true), DIGEST = VIEW.getUint32(20, true);
      if (this._availability && SERIAL <= link.lastControlSerial) {
        return;
      }
      if (!TOTAL || TOTAL > this.membership.maxTransferBytes || OFFSET + data.length - WIRE_HEADER > TOTAL) {
        throw new Error("room wire capacity");
      }
      if (OFFSET === 0) {
        if (this._availability && SERIAL <= link.lastControlSerial) {
          return;
        }
        if (link.incoming) {
          throw new Error("overlapping room transfer");
        }
        link.incoming = {
          serial: SERIAL,
          bytes: new Uint8Array(TOTAL),
          offset: 0,
          digest: DIGEST,
          startedAt: this.clock()
        };
      }
      const INCOMING = link.incoming;
      if (!INCOMING || INCOMING.serial !== SERIAL || INCOMING.offset !== OFFSET || INCOMING.digest !== DIGEST || INCOMING.bytes.length !== TOTAL) {
        throw new Error("room wire order");
      }
      INCOMING.bytes.set(data.subarray(WIRE_HEADER), OFFSET);
      INCOMING.offset += data.length - WIRE_HEADER;
      this._stats.receivedControlBytes += data.length;
      if (INCOMING.offset === TOTAL) {
        link.incoming = null;
        if (HASH_BYTES(INCOMING.bytes) !== DIGEST) {
          throw new Error("room wire digest");
        }
        link.lastControlSerial = SERIAL;
        const VALUE = this.codec.decode(INCOMING.bytes);
        if (this._availability && VALUE?.op === "availability-activity") {
          const PREVIOUS = this._incoming.findIndex((m) => m.from === id && m.value?.op === VALUE.op);
          if (PREVIOUS >= 0) {
            this._incomingBytes -= this._incoming[PREVIOUS].size;
            this._incoming.splice(PREVIOUS, 1);
          }
        }
        if (this._incoming.length >= 128 || this._incomingBytes + TOTAL > this.membership.maxTransferBytes * 2) {
          throw new Error("room control backlog");
        }
        this._incoming.push({
          from: id,
          value: VALUE,
          size: TOTAL
        });
        this._incomingBytes += TOTAL;
      }
    } catch (error) {
      link.incoming = null;
      this._stats.rejectedMessages++;
      if (this.players.includes(id)) {
        this._fail("room-protocol-error", {
          peerId: id,
          reason: error.message
        });
      }
    }
  }
  _send(to, op, detail = {}) {
    if (to === this.localPlayerId) {
      this._incoming.push({
        from: to,
        value: {
          op,
          sessionId: this.sessionId,
          contract: this.contract,
          ...detail
        }
      });
      return;
    }
    const LINK = this._links.get(to);
    if (!LINK) {
      throw new Error("room peer unavailable: " + to);
    }
    const BODY = this.codec.encode({
      op,
      sessionId: this.sessionId,
      contract: this.contract,
      ...detail
    });
    const CHUNKS = Math.ceil(BODY.length / (CHUNK_SIZE - WIRE_HEADER)), BUDGET = BODY.length + CHUNKS * WIRE_HEADER;
    if (LINK.queuedBytes + BUDGET > this.membership.maxTransferBytes * 2) {
      throw new Error("room send queue capacity");
    }
    const SERIAL = ++this._messageSequence >>> 0, DIGEST = HASH_BYTES(BODY);
    for (let offset = 0; offset < BODY.length; offset += CHUNK_SIZE - WIRE_HEADER) {
      const SLICE = BODY.subarray(offset, offset + CHUNK_SIZE - WIRE_HEADER), PACKET = new Uint8Array(WIRE_HEADER + SLICE.length), VIEW = new DataView(PACKET.buffer);
      VIEW.setUint32(0, ROOM_MAGIC, true);
      PACKET[4] = 1;
      VIEW.setUint32(8, SERIAL, true);
      VIEW.setUint32(12, BODY.length, true);
      VIEW.setUint32(16, offset, true);
      VIEW.setUint32(20, DIGEST, true);
      PACKET.set(SLICE, WIRE_HEADER);
      LINK.queue.push(PACKET);
      LINK.queuedBytes += PACKET.length;
    }
  }
  _broadcast(ids, op, detail = {}) {
    for (const ID of ids) {
      this._send(ID, op, detail);
    }
  }
  _flush() {
    for (const LINK of this._links.values()) {
      let count = 0;
      while (LINK.queue.length && count++ < 16) {
        const DATA = LINK.queue[0];
        if (LINK.transport.send(DATA) === false) {
          break;
        }
        LINK.queue.shift();
        LINK.queuedBytes -= DATA.length;
        this._stats.sentControlBytes += DATA.length;
      }
    }
  }
  _proposal(joined, left, reason, resumingId = null) {
    if (this._transition || this._availability?.round || this.localPlayerId !== this.coordinatorId) {
      throw new Error("membership coordinator busy");
    }
    if (left.includes(this.localPlayerId)) {
      for (const ID of this._admissionQueue.keys()) {
        this._send(ID, "reject", {
          reason: "coordinator-changing"
        });
      }
      this._admissionQueue.clear();
    }
    if (this.epoch >= MAX_EPOCH) {
      throw new Error("room epoch exhausted");
    }
    const PLAYERS = RoomSessionRules.ordered([...this.players.filter((id) => !left.includes(id)), ...joined]);
    if (!PLAYERS.length) {
      this.close();
      return;
    }
    if (PLAYERS.length > this.membership.maxPlayers || new Set(PLAYERS).size !== PLAYERS.length) {
      throw new Error("room capacity");
    }
    const PROPOSAL = {
      epoch: this.epoch + 1,
      oldPlayers: [...this.players],
      players: PLAYERS,
      joined,
      left,
      reason,
      resumingId,
      coordinatorId: PLAYERS.includes(this.coordinatorId) ? this.coordinatorId : PLAYERS[0]
    };
    for (const ID of joined) {
      this._send(ID, "welcome", {
        epoch: this.epoch,
        players: [...this.players]
      });
    }
    this._acceptProposal(this.localPlayerId, PROPOSAL);
    const TR = this._transition;
    Promise.resolve(this.room?.connectMesh(TR.participants)).then(() => {
      if (this.closed || this.failure || this._transition !== TR) {
        return;
      }
      for (const [ID, TRANSPORT] of this.room?.transports ?? []) {
        this._attach(ID, TRANSPORT);
      }
      this._broadcast(
        TR.participants.filter((id) => id !== this.localPlayerId),
        "propose",
        {
          proposal: PROPOSAL
        }
      );
    }).catch(
      (error) => this._fail("membership-connect-failed", {
        reason: error.message
      })
    );
  }
  _acceptProposal(from, proposal) {
    if (from !== this.coordinatorId || this._transition || !proposal || proposal.epoch !== this.epoch + 1 || proposal.epoch > MAX_EPOCH) {
      throw new Error("membership proposal authority/epoch");
    }
    if (!Array.isArray(proposal.oldPlayers) || !Array.isArray(proposal.players) || !Array.isArray(proposal.joined) || !Array.isArray(proposal.left)) {
      throw new Error("membership roster shape");
    }
    if (!["join", "leave", "reconnect"].includes(proposal.reason) || proposal.reason === "reconnect" && (!proposal.oldPlayers.includes(proposal.resumingId) || proposal.joined.length || proposal.left.length)) {
      throw new Error("membership reason");
    }
    if (!EQUAL_IDS(proposal.oldPlayers, this.players) || !EQUAL_IDS(RoomSessionRules.ordered(proposal.players), proposal.players) || !proposal.players.length || proposal.players.length > this.membership.maxPlayers || new Set(proposal.players).size !== proposal.players.length || proposal.players.some((id) => !RoomSessionRules.idValid(id)) || !proposal.players.includes(proposal.coordinatorId) || !EQUAL_IDS(
      RoomSessionRules.ordered([
        ...proposal.oldPlayers.filter((id) => !proposal.left.includes(id)),
        ...proposal.joined
      ]),
      proposal.players
    ) || proposal.joined.some((id) => proposal.oldPlayers.includes(id)) || proposal.left.some((id) => !proposal.oldPlayers.includes(id))) {
      throw new Error("membership roster mismatch");
    }
    proposal = Object.freeze({
      ...proposal,
      oldPlayers: Object.freeze([...proposal.oldPlayers]),
      players: Object.freeze([...proposal.players]),
      joined: Object.freeze([...proposal.joined]),
      left: Object.freeze([...proposal.left])
    });
    const PARTICIPANTS = RoomSessionRules.ordered([.../* @__PURE__ */ new Set([...proposal.oldPlayers, ...proposal.joined])]);
    if (!PARTICIPANTS.includes(this.localPlayerId)) {
      throw new Error("membership local participant");
    }
    const TR = this._transition = {
      proposal,
      participants: PARTICIPANTS,
      startedAt: this.clock(),
      prepared: /* @__PURE__ */ new Map(),
      reached: /* @__PURE__ */ new Map(),
      installed: /* @__PURE__ */ new Map(),
      target: null,
      reachedSent: false,
      installSent: false,
      applied: false,
      replay: null,
      commitSent: false,
      committed: /* @__PURE__ */ new Set()
    };
    this._event("membership-preparing", {
      proposal
    });
    Promise.resolve(this.room?.connectMesh(PARTICIPANTS)).then(() => {
      if (this.closed || this.failure || this._transition !== TR) {
        return;
      }
      for (const [ID, TRANSPORT] of this.room?.transports ?? []) {
        this._attach(ID, TRANSPORT);
      }
      if (this._core?.resimulating) {
        this._core.poll();
      }
      this._send(from, "prepared", {
        epoch: proposal.epoch,
        tick: this._core ? this.confirmedTick + 1 : -1
      });
    }).catch(
      (error) => this._fail("membership-connect-failed", {
        reason: error.message
      })
    );
  }
  _handle(from, m) {
    if (this._availability && m?.op?.startsWith("availability-") && m.sessionId === this.sessionId && m.contract === this.contract) {
      if (this._transition && !this._transition.availability) {
        return;
      }
      this._availability.handle(from, m, this.clock());
      return;
    }
    const PARTICIPANT = this.players.includes(from) || this._transition?.participants.includes(from);
    if (!PARTICIPANT && m?.op !== "join") {
      this._stats.rejectedMessages++;
      return;
    }
    if ([
      "propose",
      "barrier",
      "install",
      "bootstrap",
      "resume-install",
      "commit",
      "reject",
      "leave-busy",
      "welcome"
    ].includes(m?.op) && from !== this.coordinatorId) {
      this._stats.rejectedMessages++;
      return;
    }
    if (!m || m.sessionId !== this.sessionId || m.contract !== this.contract) {
      this._stats.rejectedMessages++;
      if (m?.op === "join") {
        this._send(from, "reject", {
          reason: "incompatible-session"
        });
      }
      return;
    }
    if (m.op === "welcome" && from === this.coordinatorId && !this._core && !this.room?.resumed && !this._transition) {
      if (!Number.isInteger(m.epoch) || m.epoch < this.epoch || m.epoch > MAX_EPOCH || !Array.isArray(m.players) || m.players.length < 1 || m.players.length >= this.membership.maxPlayers || m.players.includes(this.localPlayerId) || !m.players.includes(from) || m.players.some((id) => !RoomSessionRules.idValid(id)) || new Set(m.players).size !== m.players.length || !EQUAL_IDS(RoomSessionRules.ordered(m.players), m.players)) {
        return;
      }
      this.epoch = m.epoch;
      this.players = Object.freeze([...m.players]);
      this.activePlayers = this.players;
      this.room?.setRoster({
        epoch: this.epoch,
        players: [...this.players],
        coordinatorId: this.coordinatorId
      });
      return;
    }
    if (m.op === "retire" && this._departing && from === this.coordinatorId && m.epoch === this.epoch) {
      this._retireApproved = true;
      return;
    }
    if (m.op === "reject" && from === this.coordinatorId && !this._core) {
      this._fail("join-rejected", {
        reason: m.reason
      });
      return;
    }
    if (m.op === "join" && this.localPlayerId === this.coordinatorId) {
      if (this.players.includes(from)) {
        if (m.resume === true && !this._transition) {
          this._proposal([], [], "reconnect", from);
        }
        return;
      }
      if (this._transition?.participants.includes(from)) {
        return;
      }
      if (this._availability && this.activePlayers.length !== this.players.length) {
        this._send(from, "reject", {
          reason: "suspended-members"
        });
        return;
      }
      if (this._admissionQueue.has(from)) {
        return;
      }
      const EXPECTED_COUNT = this._transition?.proposal.players.length ?? this.players.length;
      if (EXPECTED_COUNT + this._admissionQueue.size >= this.membership.maxPlayers) {
        this._send(from, "reject", {
          reason: "room-full"
        });
        return;
      }
      this._admissionQueue.set(from, this.clock());
      return;
    }
    if (m.op === "leave-request" && this.localPlayerId === this.coordinatorId && this.players.includes(from)) {
      if (!this._transition && !this._availability?.round) {
        this._proposal([], [from], "leave");
      } else {
        this._send(from, "leave-busy");
      }
      return;
    }
    if (m.op === "leave-busy" && from === this.coordinatorId) {
      this._leaveReject?.(new Error("membership busy"));
      this._leavePromise = this._leaveResolve = this._leaveReject = null;
      return;
    }
    if (m.op === "propose") {
      this._acceptProposal(from, m.proposal);
      return;
    }
    const TR = this._transition;
    if (!TR || m.epoch !== TR.proposal.epoch || !TR.participants.includes(from)) {
      return;
    }
    const LEADER = this.coordinatorId === this.localPlayerId;
    if (m.op === "prepared" && LEADER) {
      if (!Number.isSafeInteger(m.tick) || m.tick > 2147483646 || (TR.proposal.oldPlayers.includes(from) && TR.proposal.resumingId !== from ? m.tick < this.baseTick : m.tick !== -1)) {
        throw new Error("membership prepared tick");
      }
      TR.prepared.set(from, m.tick);
      if (TR.prepared.size === TR.participants.length && TR.target === null) {
        const TARGET = Math.max(...TR.prepared.values()), MINIMUM = Math.min(...[...TR.prepared.values()].filter((tick) => tick >= 0));
        const MARGIN = this.profile.mode === "rollback" ? 1 : this.profile.checksumInterval;
        if (TARGET - MINIMUM > this.profile.stateHistorySize - MARGIN) {
          throw new Error("resume boundary exceeds retained history");
        }
        const DONOR = [...TR.prepared].filter(([, tick]) => tick === TARGET).map(([id]) => id).sort(COMPARE_IDS)[0];
        this._broadcast(TR.participants, "barrier", {
          epoch: m.epoch,
          tick: TARGET,
          minimum: MINIMUM,
          donor: DONOR
        });
      }
    } else if (m.op === "barrier" && from === this.coordinatorId && TR.target === null) {
      if (!Number.isSafeInteger(m.tick) || m.tick > 2147483646 || m.tick < this.baseTick || this._core && Math.abs(m.tick - this.tick) > this.profile.stateHistorySize - 1) {
        throw new Error("membership barrier window");
      }
      TR.target = m.tick;
      if (TR.proposal.reason === "reconnect") {
        TR.donor = m.donor;
        if (!TR.proposal.oldPlayers.includes(TR.donor) || TR.donor === TR.proposal.resumingId) {
          throw new Error("invalid resume donor");
        }
        if (this.localPlayerId === TR.donor) {
          this._send(this.coordinatorId, "resume-source", {
            epoch: m.epoch,
            baseTick: this.baseTick,
            bootstrap: this._exportBootstrap({
              tick: TR.target - this.baseTick,
              checkpointAtOrBefore: m.minimum - this.baseTick
            })
          });
        }
      }
    } else if (m.op === "reached" && LEADER && TR.proposal.oldPlayers.includes(from)) {
      if (m.tick !== TR.target || !Number.isInteger(m.hash)) {
        throw new Error("membership checkpoint boundary");
      }
      TR.reached.set(from, m.hash);
      if (TR.reached.size === TR.proposal.oldPlayers.length && !TR.installSent) {
        if (new Set(TR.reached.values()).size !== 1) {
          throw new Error("membership checkpoint mismatch");
        }
        TR.installSent = true;
        const BOOTSTRAP = TR.proposal.joined.length ? this._exportBootstrap({
          tick: TR.target - this.baseTick
        }) : null;
        for (const ID of TR.participants) {
          if (TR.proposal.joined.includes(ID)) {
            this._send(ID, "bootstrap", {
              epoch: m.epoch,
              baseTick: this.baseTick,
              bootstrap: BOOTSTRAP,
              target: TR.target
            });
            this._stats.bootstrapBytes += BOOTSTRAP.checkpoint.bytes.length;
          } else {
            this._send(ID, "install", {
              epoch: m.epoch,
              tick: TR.target
            });
          }
        }
      }
    } else if (m.op === "resume-source" && LEADER && from === TR.donor && TR.proposal.reason === "reconnect" && !TR.installSent) {
      if (m.bootstrap.tick + m.baseTick !== TR.target) {
        throw new Error("resume donor boundary");
      }
      TR.installSent = true;
      this._broadcast(TR.participants, "resume-install", {
        epoch: m.epoch,
        baseTick: m.baseTick,
        bootstrap: m.bootstrap,
        target: TR.target
      });
    } else if (m.op === "resume-install" && from === this.coordinatorId && TR.proposal.reason === "reconnect" && !TR.replay && !TR.stageJob && !TR.preparedState && !TR.applied) {
      this._beginBootstrap(TR, m);
    } else if (m.op === "bootstrap" && from === this.coordinatorId && !this._core && !TR.replay && !TR.stageJob && !TR.preparedState && !TR.applied) {
      this._beginBootstrap(TR, m);
    } else if (m.op === "install" && from === this.coordinatorId && this._core && !TR.applied) {
      if (m.tick !== TR.target || this.tick < TR.target || this.confirmedTick + 1 < TR.target) {
        throw new Error("membership installation boundary");
      }
      this._applyMembership(TR);
    } else if (m.op === "installed" && LEADER) {
      if (!Number.isInteger(m.hash)) {
        throw new Error("membership installed hash");
      }
      TR.installed.set(from, m.hash);
      if (TR.installed.size === TR.participants.length && !TR.commitSent) {
        if (new Set(TR.installed.values()).size !== 1) {
          throw new Error("membership state mismatch");
        }
        TR.commitSent = true;
        this._broadcast(
          TR.participants.filter((id) => id !== this.localPlayerId),
          "commit",
          {
            epoch: m.epoch,
            hash: m.hash
          }
        );
      }
    } else if (m.op === "commit" && from === this.coordinatorId) {
      if (!TR.applied || TR.postHash !== m.hash) {
        throw new Error("membership commit without matching preparation");
      }
      this._send(this.coordinatorId, "committed", {
        epoch: m.epoch,
        hash: TR.postHash
      });
      this._commit(TR);
    } else if (m.op === "committed" && LEADER && TR.commitSent && m.hash === TR.postHash) {
      TR.committed.add(from);
    }
  }
  _beginBootstrap(tr, m) {
    return this._boundaryWork("bootstrapPrepareMs", () => this._prepareBootstrap(tr, m));
  }
  _prepareBootstrap(tr, m) {
    if (m.target !== tr.target || m.bootstrap.tick + m.baseTick !== tr.target || !Number.isSafeInteger(m.baseTick) || m.baseTick < 0 || this._core && m.baseTick !== this.baseTick) {
      throw new Error("bootstrap epoch boundary");
    }
    if (!this._core) {
      this.baseTick = m.baseTick;
    }
    if (this._core && tr.proposal.reason === "reconnect") {
      this._core.verifyConfirmedBootstrap(m.bootstrap);
    }
    tr.commandSequences = this._bootstrapCommandSequences(m.bootstrap, tr.proposal.oldPlayers);
    tr.boundaryLoaded = true;
    tr.replay = createBootstrapReplay({
      adapter: this._adapter(m.baseTick, this.epoch),
      bootstrap: m.bootstrap,
      maxCatchupSteps: this.membership.maxCatchupSteps,
      maxCatchupMs: this.membership.snapshotBudgetMs,
      maxSnapshotBytes: this.profile.maxSnapshotBytes,
      maxSuffixTicks: tr.proposal.reason === "reconnect" ? this.profile.stateHistorySize : this._bootstrapSuffixLimit,
      maxCommandBytes: this.profile.maxCommandBytes,
      maxPendingCommands: this.profile.maxPendingCommands,
      maxReplayBytes: this.membership.maxTransferBytes,
      simulationVersion: this.simulationVersion,
      inputSize: this.inputSize,
      tickRate: this.profile.tickRate,
      seed: this.seed,
      players: [...this.players]
    });
    this._stats.bootstrapBytes += m.bootstrap.checkpoint.bytes.length;
  }
  _membershipContext(tr) {
    return {
      tick: tr.target,
      membershipEpoch: tr.proposal.epoch,
      simulationVersion: this.simulationVersion,
      tickRate: this.profile.tickRate,
      seed: this.seed,
      players: [...tr.proposal.players],
      ...tr.proposal.activePlayers ? {
        activePlayers: [...tr.proposal.activePlayers]
      } : {}
    };
  }
  _boundaryWork(name, work) {
    const STARTED = NOW_MS();
    try {
      return work();
    } finally {
      const ELAPSED = Math.max(0, NOW_MS() - STARTED);
      this._stats[name] = ELAPSED;
      this._stats.maxBoundaryTaskMs = Math.max(this._stats.maxBoundaryTaskMs, ELAPSED);
      if (ELAPSED > 50) {
        this._stats.boundaryLongTasks++;
      }
    }
  }
  _applyMembership(tr) {
    return this._boundaryWork("membershipPrepareMs", () => this._prepareMembership(tr));
  }
  _prepareMembership(tr) {
    if (tr.stageJob || tr.preparedState || tr.applied) {
      return;
    }
    if (!tr.boundaryLoaded && this._core && this.tick > tr.target) {
      const TICK = tr.target - this.baseTick;
      const BOUNDARY = this.profile.mode === "rollback" ? this._core._stateAt(TICK) : this._exportBootstrap({ tick: TICK }).checkpoint;
      if (BOUNDARY?.tick !== TICK) {
        throw new Error("membership boundary snapshot missing");
      }
      this.adapter.load(BOUNDARY.bytes.slice());
      tr.boundaryLoaded = true;
      this._event("rollback", {
        from: tr.target,
        target: this.tick,
        reason: "membership"
      });
    }
    if (typeof this.adapter.prepareMembershipJob === "function" && typeof this.adapter.loadPreparedSnapshot === "function") {
      tr.stageJob = this.adapter.prepareMembershipJob(
        {
          ...tr.proposal,
          tick: tr.target
        },
        this._membershipContext(tr)
      );
      if (!tr.stageJob || typeof tr.stageJob.pulse !== "function" || typeof tr.stageJob.cancel !== "function") {
        throw new TypeError("membership preparation job");
      }
      return;
    }
    if (typeof this.adapter.prepareMembership === "function" && typeof this.adapter.loadPreparedSnapshot === "function") {
      const CONTEXT = this._membershipContext(tr);
      const STAGED = this.adapter.prepareMembership(
        {
          ...tr.proposal,
          tick: tr.target
        },
        CONTEXT
      );
      this._acceptPreparedMembership(tr, STAGED);
      return;
    }
    this._snapshotBuffer ??= new ByteBuffer();
    const ROLLBACK = SAVE_SNAPSHOT(this.adapter, this._snapshotBuffer).slice();
    try {
      this.adapter.applyMembership({
        ...tr.proposal,
        tick: tr.target
      });
      const STATE = SAVE_SNAPSHOT(this.adapter, this._snapshotBuffer);
      if (STATE.length > this.profile.maxSnapshotBytes || !this.adapter.validateSnapshot(STATE, {
        tick: tr.target,
        membershipEpoch: tr.proposal.epoch
      })) {
        throw new Error("invalid membership snapshot");
      }
      tr.postHash = HASH_BYTES(STATE);
      tr.postState = STATE.slice();
      this.adapter.load(ROLLBACK);
      tr.applied = true;
      this._installed(tr);
    } catch (error) {
      this.adapter.load(ROLLBACK);
      throw error;
    }
  }
  _acceptPreparedMembership(tr, staged, deferHash = false) {
    const STATE = BYTES(staged?.bytes, "prepared membership snapshot").slice();
    if (!STATE.length || STATE.length > this.profile.maxSnapshotBytes || !staged.prepared) {
      throw new Error("invalid prepared membership snapshot");
    }
    tr.postState = STATE;
    tr.preparedState = staged.prepared;
    if (deferHash) {
      tr.postHash = 2166136261;
      tr.hashOffset = 0;
      return;
    }
    tr.postHash = HASH_BYTES(STATE);
    tr.applied = true;
    this._installed(tr);
  }
  _pulseMembershipPreparation(tr) {
    if (!tr.stageJob && (!tr.preparedState || tr.applied)) {
      return;
    }
    this._boundaryWork("membershipPrepareMs", () => {
      const STARTED = NOW_MS(), BUDGET_MS = this.membership.snapshotBudgetMs;
      if (tr.stageJob) {
        tr.stageJob.pulse({
          budgetMs: BUDGET_MS
        });
        if (tr.stageJob.done) {
          const STAGED = tr.stageJob.result;
          tr.stageJob = null;
          this._acceptPreparedMembership(tr, STAGED, true);
        }
      }
      if (tr.preparedState && !tr.applied && NOW_MS() - STARTED < BUDGET_MS) {
        do {
          const END = Math.min(tr.postState.length, tr.hashOffset + 65536);
          tr.postHash = HASH_BYTES(tr.postState.subarray(tr.hashOffset, END), tr.postHash);
          tr.hashOffset = END;
        } while (tr.hashOffset < tr.postState.length && NOW_MS() - STARTED < BUDGET_MS);
        if (tr.hashOffset === tr.postState.length) {
          tr.applied = true;
          this._installed(tr);
        }
      }
    });
  }
  _installed(tr) {
    if (tr.availability) {
      this._availability.installed(tr.postHash);
    } else {
      this._send(this.coordinatorId, "installed", {
        epoch: tr.proposal.epoch,
        hash: tr.postHash
      });
    }
  }
  _commit(tr) {
    return this._boundaryWork("membershipCommitMs", () => this._commitMembership(tr));
  }
  _commitMembership(tr) {
    const PREVIOUS_COORDINATOR = this.coordinatorId;
    const COMMAND_SEQUENCES = tr.commandSequences ?? {
      ...this._retainedCommandSequences,
      ...this._core?.getCommandSequences(tr.target - this.baseTick)
    };
    let commandState = !tr.discardCommands ? this._core?.exportLocalCommandState({
      fromTick: Math.min(tr.target - this.baseTick, this._core.confirmedBoundary)
    }) ?? this._suspendedCommands : void 0;
    if (commandState && this._core) {
      commandState = {
        ...commandState,
        tickOffset: this.baseTick
      };
    }
    commandState ??= COMMAND_SEQUENCES ? {
      sequence: COMMAND_SEQUENCES[this.localPlayerId] ?? 0,
      lastInput: new Uint8Array(this.inputSize),
      commands: []
    } : void 0;
    if (commandState && COMMAND_SEQUENCES) {
      const BASELINE = COMMAND_SEQUENCES[this.localPlayerId] ?? 0;
      commandState = {
        ...commandState,
        sequence: Math.max(commandState.sequence, BASELINE),
        commands: commandState.commands.filter((command) => command.sequence > BASELINE)
      };
    }
    if (this.recordReplay && this._core) {
      this._replaySegments.push(this._replaySegment(tr.target));
    }
    if (tr.preparedState) {
      const PREPARED = tr.preparedState;
      tr.preparedState = null;
      this.adapter.loadPreparedSnapshot(PREPARED, this._membershipContext(tr));
    } else {
      this.adapter.load(tr.postState.slice());
    }
    if (this._core) {
      const METRICS = this._core.metrics;
      for (const K of Object.keys(this._totals)) {
        this._totals[K] += METRICS[K] ?? 0;
      }
      this._core.close();
      this._core = null;
    }
    this.epoch = tr.proposal.epoch;
    this.baseTick = tr.target;
    this.players = Object.freeze([...tr.proposal.players]);
    this.coordinatorId = tr.proposal.coordinatorId;
    this.activePlayers = Object.freeze([...tr.proposal.activePlayers ?? tr.proposal.players]);
    this._retainedCommandSequences = Object.fromEntries(
      this.players.map((id) => [id, COMMAND_SEQUENCES?.[id] ?? 0])
    );
    if (this._availability) {
      for (const ID of this._availability.peers.keys()) {
        if (!this.players.includes(ID)) {
          this._availability.peers.delete(ID);
          this._availability.states.delete(ID);
        }
      }
    }
    if (this._availability && !tr.availability) {
      this._availability.tenureAt = this.clock();
      this._availability.anchorId = this.coordinatorId;
    }
    this._transition = null;
    this._interruptedAt = null;
    this._stats.transitions++;
    this._retireAfter = this.clock() + this.membership.transitionTimeoutMs;
    for (const ID of tr.proposal.left) {
      if (ID !== this.localPlayerId) {
        this._retirePeers.set(ID, this._retireAfter);
      }
    }
    for (const ID of this.players) {
      this._retirePeers.delete(ID);
    }
    this.room?.setRoster({
      epoch: this.epoch,
      players: [...this.players],
      coordinatorId: this.coordinatorId,
      ...this._availability ? {
        allowBranchReconnect: true
      } : {}
    });
    this._event("membership-committed", {
      ...tr.proposal,
      tick: tr.target
    });
    if (!this.players.includes(this.localPlayerId)) {
      this._departing = true;
      this._retireApproved = PREVIOUS_COORDINATOR === this.localPlayerId;
      return;
    }
    if (!this.activePlayers.includes(this.localPlayerId)) {
      this._suspendedCommands = commandState;
      this._suspendedBootstrap = {
        roomCommandSequences: {
          ...this._retainedCommandSequences
        },
        version: 1,
        tick: 0,
        checkpoint: {
          tick: 0,
          bytes: tr.postState.slice(),
          hash: tr.postHash
        },
        players: [...this.activePlayers],
        frames: [],
        hash: tr.postHash,
        inputSize: this.inputSize,
        tickRate: this.profile.tickRate,
        simulationVersion: this.simulationVersion,
        seed: this.seed,
        commandSequences: Object.fromEntries(
          this.activePlayers.map((id) => [id, COMMAND_SEQUENCES?.[id] ?? 0])
        )
      };
      return;
    }
    this._suspendedBootstrap = null;
    this._suspendedCommands = null;
    this._startCore(commandState, COMMAND_SEQUENCES, {
      bytes: tr.postState,
      hash: tr.postHash
    });
  }
  poll(now = this.clock()) {
    if (this.closed || this.failure) {
      return;
    }
    if (this._departing) {
      while (this._incoming.length) {
        const MESSAGE = this._incoming.shift();
        this._incomingBytes -= MESSAGE.size ?? 0;
        if (MESSAGE.value?.op === "retire") {
          this._handle(MESSAGE.from, MESSAGE.value);
        }
      }
      this._flush();
      if (now >= this._retireAfter && !this._retireApproved) {
        this._fail("departure-timeout");
        return;
      }
      if (this._retireApproved && this._linksDrained()) {
        this._leaveResolve?.();
        this._leaveResolve = this._leaveReject = null;
        this.close();
      }
      return;
    }
    try {
      this._availability?.poll(now);
      if (!this._core && !this._transition && !(this._availability && this.room?.resumed) && (!this._joinSent || now - this._lastJoinAt >= this.membership.joinRetryMs)) {
        if (this.room?.resumed && this.localPlayerId === this.coordinatorId && this._links.size) {
          this._joinSent = true;
          this._proposal([], [], "reconnect", this.localPlayerId);
        } else if (this._links.has(this.coordinatorId)) {
          this._send(this.coordinatorId, "join", {
            resume: !!this.room?.resumed
          });
          this._joinSent = true;
          this._lastJoinAt = now;
        }
      }
      let count = 0;
      while (this._incoming.length && count++ < this.membership.maxControlMessagesPerPulse && !this.failure && !this.closed) {
        const MESSAGE = this._incoming.shift();
        this._incomingBytes -= MESSAGE.size ?? 0;
        this._handle(MESSAGE.from, MESSAGE.value);
      }
      if (this._departing) {
        this._flush();
        return;
      }
      if (this._core && !this._transition && !this._availability?.round && this.coordinatorId === this.localPlayerId && this.activePlayers.length === this.players.length) {
        for (const [ID, REQUESTED_AT] of this._admissionQueue) {
          const LINK = this._links.get(ID);
          if (!LINK || now - REQUESTED_AT >= this.membership.transitionTimeoutMs) {
            if (LINK) {
              this._send(ID, "reject", {
                reason: "admission-expired"
              });
            }
            this._admissionQueue.delete(ID);
            continue;
          }
          this._admissionQueue.delete(ID);
          this._proposal([ID], [], "join");
          break;
        }
      }
      const TR = this._transition;
      if (TR && !TR.availability) {
        if (now - TR.startedAt >= this.membership.transitionTimeoutMs) {
          throw new Error("membership deadline exceeded");
        }
        this._pulseMembershipPreparation(TR);
        if (TR.replay) {
          const RESULT = this._boundaryWork("bootstrapPulseMs", () => TR.replay.pulse());
          this._stats.bootstrapTicks += RESULT.steps ?? 0;
          if (TR.replay.done) {
            TR.replay = null;
            this._applyMembership(TR);
          }
        }
        if (this._core && TR.proposal.reason !== "reconnect" && TR.target !== null && this.tick >= TR.target && this.confirmedTick + 1 >= TR.target && !this._core.resimulating && !TR.reachedSent) {
          TR.reachedSent = true;
          this._send(this.coordinatorId, "reached", {
            epoch: TR.proposal.epoch,
            tick: TR.target,
            hash: this._core.getStateHash(TR.target - this.baseTick)
          });
        }
      } else if (!this._core && !this._suspendedBootstrap && now - this._startedAt >= this.membership.transitionTimeoutMs) {
        throw new Error("join deadline exceeded");
      }
      if (TR?.availability) {
        this._pulseMembershipPreparation(TR);
      }
      for (const [ID, LINK] of this._links) {
        if (LINK.incoming && now - LINK.incoming.startedAt >= this.membership.transitionTimeoutMs) {
          throw new Error("room transfer timeout: " + ID);
        }
      }
      for (const LINK of this._links.values()) {
        if (LINK.branchIncoming && now - LINK.branchIncoming.at >= this.membership.transitionTimeoutMs) {
          LINK.branchIncoming = null;
        }
      }
      if (!this._boundaryFrozen()) {
        this._core?.poll(now);
      }
      if (this._core && !TR && !this._availability) {
        const CORE_STATUS = this._core.status;
        if (CORE_STATUS === "interrupted" || CORE_STATUS === "disconnected") {
          this._interruptedAt ??= now;
          if (now - this._interruptedAt >= this.membership.reconnectGraceMs) {
            this._fail("partition-failed", {
              policy: "fail-closed",
              coordinatorId: this.coordinatorId
            });
          }
        } else {
          this._interruptedAt = null;
        }
      }
      this._flush();
      for (const [ID, DEADLINE] of this._retirePeers) {
        const LINK = this._links.get(ID);
        if (LINK && LINK.transport.state !== "closed" && LINK.transport.state !== "failed" && now < DEADLINE) {
          continue;
        }
        LINK?.unsubscribe?.();
        LINK?.detachCore?.();
        this._links.delete(ID);
        this.room?.disconnect?.(ID);
        this._retirePeers.delete(ID);
      }
      if (TR && !TR.availability && TR.commitSent && TR.applied && TR.committed.size === TR.participants.length - 1 && this._linksDrained()) {
        for (const ID of TR.proposal.left) {
          if (ID !== this.localPlayerId) {
            this._send(ID, "retire", {
              epoch: TR.proposal.epoch
            });
          }
        }
        this._commit(TR);
      }
    } catch (error) {
      this._fail("membership-failed", {
        reason: error.message
      });
    }
  }
  _linksDrained() {
    for (const LINK of this._links.values()) {
      if (LINK.queue.length) {
        return false;
      }
    }
    return true;
  }
  advance(input = this._lastInput) {
    if (this.closed) {
      throw new Error("room session closed");
    }
    const SAMPLE = BYTES(input);
    if (SAMPLE.length !== this.inputSize) {
      throw new RangeError("inputSize");
    }
    this._lastInput = SAMPLE.slice();
    if (this._availability) {
      this._availability.lastAdvance = this.clock();
      if (!this.activePlayers.includes(this.localPlayerId)) {
        this._availability.recovering = true;
        this._availability.requested = "resume";
      }
    }
    this.poll();
    if (this.failure) {
      return {
        status: "failed",
        tick: this.tick,
        failure: this.failure
      };
    }
    const TR = this._transition;
    if (!this._core || this._availability?.round || this._availability?.recovering || this._availability?.requested === "state-mismatch" || TR && (TR.proposal.reason === "reconnect" || TR.target === null || this.tick >= TR.target)) {
      return {
        status: this.status,
        tick: this.tick
      };
    }
    const RESULT = this._core.advance(SAMPLE);
    RESULT.tick = this.tick;
    return RESULT;
  }
  submitInput(input, options) {
    if (this.closed || this.failure) {
      throw new Error("room session unavailable");
    }
    const SAMPLE = BYTES(input);
    if (SAMPLE.length !== this.inputSize) {
      throw new RangeError("inputSize");
    }
    this._lastInput = SAMPLE.slice();
    if (!this._core) {
      if (options?.commands?.length) {
        throw new Error("player not admitted");
      }
      return {
        status: "waiting",
        tick: this.tick,
        commandSequences: [],
        commands: []
      };
    }
    const RESULT = this._core.submitInput(SAMPLE, options);
    RESULT.tick = this.tick;
    RESULT.executeTick += this.baseTick;
    for (let i = 0; i < RESULT.commands.length; i++) {
      RESULT.commands[i].executeTick += this.baseTick;
    }
    return RESULT;
  }
  queueCommand(payload) {
    if (this.closed || this.failure) {
      throw new Error("room session unavailable");
    }
    if (!this._core) {
      throw new Error("player not admitted");
    }
    return this._core.queueCommand(payload);
  }
  releaseInput() {
    this._lastInput = new Uint8Array(this.inputSize);
    this._core?.releaseInput();
  }
  leave() {
    if (this.closed) {
      return Promise.resolve();
    }
    if (this.failure) {
      return Promise.reject(new Error("room session failed"));
    }
    if (this._leavePromise) {
      return this._leavePromise;
    }
    if (!this._core || this.players.length === 1) {
      this.close();
      return Promise.resolve();
    }
    this._leavePromise = new Promise((resolve, reject) => {
      this._leaveResolve = resolve;
      this._leaveReject = reject;
    });
    try {
      this._send(this.coordinatorId, "leave-request");
    } catch (error) {
      this._leaveReject(error);
    }
    return this._leavePromise;
  }
  close() {
    if (this.closed) {
      return;
    }
    this._availability?.cancel();
    this.closed = true;
    this._core?.close();
    try {
      this._transition?.replay?.cancel();
    } catch {
    }
    try {
      this._transition?.stageJob?.cancel();
    } catch {
    }
    if (this._transition) {
      this._transition.preparedState = null;
      this._transition.stageJob = null;
    }
    this._unsubscribeRoom?.();
    for (const LINK of this._links.values()) {
      LINK.unsubscribe?.();
      LINK.detachCore?.();
    }
    this._links.clear();
    this._incoming.length = 0;
    this._suspendedCommands = null;
    this._suspendedBootstrap = null;
    this.room?.close();
    this._event("closed");
    this._leaveReject?.(new Error("room closed before graceful departure"));
    this._leaveResolve = this._leaveReject = null;
  }
};

// modules/simloop/rates.js
var ClockRates = class {
  /** Configured frequencies share integer divisions; physical RAF/timers may be irregular. */
  static clockRates(rates = {}) {
    for (const NAME of Object.keys(rates)) {
      if (!RATE_NAMES.includes(NAME) && !DERIVED_NAMES.includes(NAME)) {
        throw new TypeError(`unknown clock rate: ${NAME}`);
      }
    }
    const BASE_HZ = rates.baseHz;
    for (const NAME of RATE_NAMES) {
      const VALUE = rates[NAME];
      if (!Number.isSafeInteger(VALUE) || VALUE <= 0) {
        throw new RangeError(`${NAME} must be a positive integer frequency`);
      }
      if (NAME !== "baseHz" && BASE_HZ % VALUE !== 0) {
        throw new RangeError(`${NAME} (${VALUE}) must divide baseHz (${BASE_HZ}) exactly`);
      }
    }
    return Object.freeze({
      baseHz: BASE_HZ,
      tickRate: rates.tickRate,
      inputHz: rates.inputHz,
      simulationDivisor: BASE_HZ / rates.tickRate,
      inputDivisor: BASE_HZ / rates.inputHz
    });
  }
};
var CLOCK_RATES = ClockRates.clockRates;
var RATE_NAMES = ["baseHz", "tickRate", "inputHz"];
var DERIVED_NAMES = ["simulationDivisor", "inputDivisor"];

// modules/simloop/frame-pacer.js
var REFRESH_SAMPLES = 15;
var STRIDE_TOLERANCE = 0.05;
var STRIDE_MARGIN = 0.05;
var STRIDE_LEAD = 0.5;
var TARGET_LEAD = 0.95;
var FramePacer = class {
  #targetMs;
  #gaps = new Float64Array(REFRESH_SAMPLES);
  #sorted = new Float64Array(REFRESH_SAMPLES);
  #gapCount = 0;
  #seenAt = null;
  #drawnAt = -Infinity;
  #refreshMs = 0;
  #stride = 1;
  /** @param {{minHz:number}} options 이 빈도 이상으로 그립니다(화면 주사율이 더 낮으면 주사율대로). */
  constructor({ minHz } = {}) {
    if (!Number.isFinite(minHz) || minHz <= 0) {
      throw new RangeError("minHz must be a positive frequency");
    }
    this.#targetMs = 1e3 / minHz;
  }
  /** 추정한 화면 주사 간격(ms). 표본이 차기 전에는 0입니다. */
  get refreshMs() {
    return this.#refreshMs;
  }
  /** 화면 주사 몇 번마다 그리는지(k). */
  get stride() {
    return this.#stride;
  }
  /**
   * 화면 프레임 하나를 받습니다. true면 이 프레임을 그리고(그린 것으로 기록), false면 건너뜁니다.
   * RAF 콜백마다 한 번, 그 콜백의 timestamp로 부릅니다.
   */
  accept(timestampMs) {
    if (!Number.isFinite(timestampMs)) {
      throw new TypeError("frame timestamp");
    }
    this.#observe(timestampMs);
    const DUE_MS = Math.min((this.#stride - STRIDE_LEAD) * this.#refreshMs, TARGET_LEAD * this.#targetMs);
    if (timestampMs - this.#drawnAt < DUE_MS) {
      return false;
    }
    this.#drawnAt = timestampMs;
    return true;
  }
  /** RAF를 멈췄다 다시 시작할 때: 멈춘 동안의 간격을 표본에 넣지 않습니다. 추정과 k는 유지합니다. */
  rebase() {
    this.#seenAt = null;
  }
  // RAF 간격 하나를 표본에 넣고, 표본이 다 차 있으면 중앙값을 주사 간격으로 삼아 k를 맞춥니다.
  #observe(timestampMs) {
    const GAP = this.#seenAt === null ? 0 : timestampMs - this.#seenAt;
    this.#seenAt = timestampMs;
    if (GAP <= 0) {
      return;
    }
    this.#gaps[this.#gapCount % REFRESH_SAMPLES] = GAP;
    this.#gapCount++;
    if (this.#gapCount < REFRESH_SAMPLES) {
      return;
    }
    this.#sorted.set(this.#gaps);
    this.#sorted.sort();
    const DECIDED = this.#refreshMs > 0;
    this.#refreshMs = this.#sorted[REFRESH_SAMPLES >> 1];
    const RATIO = this.#targetMs / this.#refreshMs + STRIDE_TOLERANCE, MARGIN = DECIDED ? STRIDE_MARGIN : 0, UP = Math.floor(RATIO - MARGIN), DOWN = Math.floor(RATIO + MARGIN);
    if (UP > this.#stride) {
      this.#stride = UP;
    } else if (DOWN < this.#stride) {
      this.#stride = Math.max(1, DOWN);
    }
  }
};

// modules/simloop/loop.js
var NO_CAPTURES = Object.freeze([]);
function createLoop(...args) {
  return new SimulationLoop().open(...args);
}
var SimulationLoop = class {
  #session;
  #getInput;
  #render;
  #inputPreview;
  #backlogPolicy;
  #beforeFrame;
  #canAdvance;
  #canObserveInput;
  #onAdvance;
  #onPreviewError;
  #onError;
  #onInputRelease;
  #onBacklogDrop;
  #requestFrame;
  #cancelFrame;
  #hasSubmission;
  #configuredRates;
  #pacer;
  #quantum;
  #maxBacklogMs;
  #running;
  #handle;
  #last;
  #accumulator;
  #generation;
  #timingGeneration;
  #frameAt;
  #inputSequence;
  #commandObservation;
  #observedAt;
  #cached;
  #captureEpoch;
  #captureBaseTick;
  #captureSequence;
  #observedCommands;
  open({
    session,
    getInput = () => new Uint8Array(session.inputSize),
    render = () => {
    },
    inputPreview,
    rates,
    frame,
    backlogPolicy = "drop",
    beforeFrame = () => {
    },
    canAdvance = () => true,
    canObserveInput = () => true,
    onAdvance = () => {
    },
    onPreviewError = () => {
    },
    onError = (error) => {
      throw error;
    },
    onInputRelease = () => {
    },
    onBacklogDrop = () => {
    },
    maxBacklogTicks = 8,
    requestFrame = globalThis.requestAnimationFrame?.bind(globalThis),
    cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis)
  } = {}) {
    const OWNER = this;
    this.#session = session;
    this.#getInput = getInput;
    this.#render = render;
    this.#inputPreview = inputPreview;
    this.#backlogPolicy = backlogPolicy;
    this.#beforeFrame = beforeFrame;
    this.#canAdvance = canAdvance;
    this.#canObserveInput = canObserveInput;
    this.#onAdvance = onAdvance;
    this.#onPreviewError = onPreviewError;
    this.#onError = onError;
    this.#onInputRelease = onInputRelease;
    this.#onBacklogDrop = onBacklogDrop;
    this.#requestFrame = requestFrame;
    this.#cancelFrame = cancelFrame;
    if (!this.#session || typeof this.#session.poll !== "function" || typeof this.#session.advance !== "function") {
      throw new TypeError("session capability");
    }
    for (const CALLBACK of [
      this.#getInput,
      this.#render,
      this.#beforeFrame,
      this.#canAdvance,
      this.#canObserveInput,
      this.#onAdvance,
      this.#onPreviewError,
      this.#onError,
      this.#onInputRelease,
      this.#onBacklogDrop
    ]) {
      if (typeof CALLBACK !== "function") {
        throw new TypeError("loop callback");
      }
    }
    if (this.#backlogPolicy !== "drop" && this.#backlogPolicy !== "retain" && this.#backlogPolicy !== "defer") {
      throw new RangeError("backlogPolicy");
    }
    if (!Number.isInteger(maxBacklogTicks) || maxBacklogTicks < 1 || maxBacklogTicks > 8192) {
      throw new RangeError("maxBacklogTicks");
    }
    this.#hasSubmission = typeof this.#session.submitInput === "function";
    this.#configuredRates = rates === void 0 ? null : CLOCK_RATES({
      ...rates,
      tickRate: this.#session.profile.tickRate
    });
    this.#pacer = frame === void 0 ? null : new FramePacer(frame);
    this.#quantum = 1e3 / this.#session.profile.tickRate;
    this.#maxBacklogMs = this.#quantum * maxBacklogTicks;
    this.#running = false;
    this.#accumulator = 0;
    this.#generation = 0;
    this.#timingGeneration = 0;
    this.#frameAt = null;
    if (this.#inputPreview && typeof this.#inputPreview.observe !== "function") {
      throw new TypeError("inputPreview observation capability");
    }
    this.#inputSequence = 0;
    this.#commandObservation = 0;
    this.#observedAt = -Infinity;
    this.#cached = null;
    this.#captureEpoch = -1;
    this.#captureBaseTick = -1;
    this.#captureSequence = -1;
    this.#observedCommands = [];
    return {
      get simulationTimeMs() {
        return OWNER.#last === void 0 ? null : OWNER.#last - OWNER.#accumulator;
      },
      get rates() {
        return OWNER.#configuredRates;
      },
      get nextDeadlineMs() {
        return OWNER.#last === void 0 ? null : OWNER.#last + Math.max(
          0,
          OWNER.#quantum * (OWNER.#session.pace ?? OWNER.#session.metrics.pace) - OWNER.#accumulator
        );
      },
      start: this.#start,
      stop: this.#stop,
      pulse: this.#pulseAction,
      frame: this.#frameStep,
      render: this.#renderFrame,
      observeInput: this.#observeInput,
      flushInput: this.#flushInput,
      pollInput: this.#pollInput,
      releaseInput: this.#release,
      resetTiming: this.#resetTiming,
      get running() {
        return OWNER.#running;
      }
    };
  }
  #reportBacklogDrop(elapsedMs, droppedMs, timestamp, reason) {
    if (droppedMs <= 0) {
      return;
    }
    (0, this.#onBacklogDrop)({
      elapsedMs,
      droppedMs,
      droppedTicks: Math.floor(droppedMs / this.#quantum),
      timestamp,
      reason
    });
  }
  #observeInput = (timestamp) => {
    if (!Number.isFinite(timestamp)) {
      throw new TypeError("input observation timestamp");
    }
    if (!(0, this.#canObserveInput)()) {
      this.#cached = null;
      this.#inputPreview?.clear?.();
      return null;
    }
    const SAMPLED = (0, this.#getInput)(), PACKET = SAMPLED && typeof SAMPLED === "object" && !ArrayBuffer.isView(SAMPLED) && Object.hasOwn(SAMPLED, "input");
    const INPUT = PACKET ? SAMPLED.input : SAMPLED, COMMANDS = PACKET ? SAMPLED.commands ?? [] : [];
    if (!Array.isArray(COMMANDS)) {
      throw new TypeError("input packet commands");
    }
    const HELD = this.#observedCommands;
    if (HELD.length + COMMANDS.length > 64) {
      throw new RangeError("unsubmitted input command capacity");
    }
    for (const COMMAND of COMMANDS) {
      if (!COMMAND || COMMAND.payload === void 0) {
        throw new TypeError("command payload required");
      }
      HELD.push({
        observationId: ++this.#commandObservation,
        sequence: null,
        payload: COMMAND.payload.slice?.() ?? structuredClone(COMMAND.payload)
      });
    }
    this.#cached = {
      input: INPUT.slice?.() ?? structuredClone(INPUT),
      commands: HELD,
      predict: !PACKET || SAMPLED.predict !== false || HELD.length > 0 || this.#inputPreview?.active === true,
      continuationKey: PACKET ? SAMPLED.continuationKey : void 0,
      sequence: ++this.#inputSequence
    };
    this.#observedAt = timestamp;
    if (this.#hasSubmission) {
      const PENDING = HELD.filter((command) => command.sequence === null);
      const SUBMISSION = this.#session.submitInput(this.#cached.input, {
        commands: PENDING.map((command) => command.payload)
      });
      if (SUBMISSION.commandSequences.length !== PENDING.length) {
        throw new Error("input submission command receipt");
      }
      for (let i = 0; i < PENDING.length; i++) {
        PENDING[i].sequence = SUBMISSION.commandSequences[i];
      }
    }
    if (this.#inputPreview && PACKET && SAMPLED.predict === false && !HELD.length && !this.#inputPreview.active) {
      this.#inputPreview.cancelObservation?.(Math.max(timestamp, performance.now()));
    } else if (this.#inputPreview?.enabled !== false && this.#inputPreview) {
      try {
        this.#inputPreview.observe(this.#cached.input, {
          sequence: this.#cached.sequence,
          tick: this.#session.tick,
          epoch: this.#session.epoch ?? 0,
          continuationKey: this.#cached.continuationKey,
          timeMs: Math.max(timestamp, globalThis.performance?.now?.() ?? timestamp),
          commands: this.#cached.commands
        });
      } catch (error) {
        this.#inputPreview.clear?.();
        (0, this.#onPreviewError)(error);
      }
    }
    return this.#cached;
  };
  #resetTiming = (clearPreview = true) => {
    this.#timingGeneration++;
    this.#last = void 0;
    this.#accumulator = 0;
    if (clearPreview) {
      this.#cached = null;
      this.#observedAt = -Infinity;
      this.#inputPreview?.clear?.();
    }
  };
  #release = () => {
    try {
      (0, this.#onInputRelease)();
      this.#session.releaseInput();
      this.#cached = null;
      this.#observedAt = -Infinity;
      this.#inputPreview?.clear?.();
    } catch (error) {
      this.#stop();
      (0, this.#onError)(error);
    }
  };
  #hidden = () => {
    if (globalThis.document?.hidden) {
      this.#release();
      this.#resetTiming();
    }
  };
  #stop = () => {
    this.#generation++;
    this.#running = false;
    if (this.#handle !== void 0) {
      (0, this.#cancelFrame)?.(this.#handle);
    }
    this.#handle = void 0;
    this.#inputPreview?.clear?.();
    this.#pacer?.rebase();
    globalThis.removeEventListener?.("blur", this.#release);
    globalThis.document?.removeEventListener("visibilitychange", this.#hidden);
  };
  #renderFrame = (timestamp) => {
    if (timestamp !== void 0) {
      if (!Number.isFinite(timestamp)) {
        throw new TypeError("frame timestamp");
      }
      this.#frameAt = timestamp;
    }
    (0, this.#render)({
      session: this.#session,
      alpha: Math.min(1, this.#accumulator / this.#quantum),
      resimulating: this.#session.resimulating,
      frameTimeMs: this.#frameAt
    });
  };
  #pulse(timestamp, { render: shouldRender = true, input: shouldSampleInput = true } = {}, frameTimestamp = timestamp) {
    const CURRENT = this.#generation;
    try {
      if (!Number.isFinite(timestamp)) {
        throw new TypeError("frame timestamp");
      }
      if (this.#backlogPolicy === "retain" && this.#last !== void 0 && timestamp < this.#last) {
        throw new RangeError("retained loop timestamp cannot regress");
      }
      if (this.#backlogPolicy === "defer" && this.#last !== void 0 && timestamp < this.#last) {
        throw new RangeError("deferred loop timestamp cannot regress");
      }
      (0, this.#beforeFrame)(timestamp);
      if (CURRENT !== this.#generation) {
        return;
      }
      const TIMING = this.#timingGeneration;
      if (this.#last === void 0) {
        this.#last = timestamp;
      }
      const ELAPSED = Math.max(0, timestamp - this.#last);
      if (this.#backlogPolicy === "drop" && ELAPSED > this.#maxBacklogMs) {
        const DROPPED_MS = this.#accumulator + ELAPSED;
        this.#accumulator = 0;
        this.#last = timestamp;
        if (typeof this.#inputPreview?.clockGap === "function") {
          this.#inputPreview.clockGap();
        } else {
          this.#inputPreview?.clear?.();
        }
        this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, "clock-gap");
      } else if (this.#backlogPolicy === "defer" && ELAPSED > this.#maxBacklogMs) {
        const DROPPED_MS = this.#accumulator + ELAPSED;
        this.#accumulator = 0;
        this.#last = timestamp;
        if (typeof this.#inputPreview?.clockGap === "function") {
          this.#inputPreview.clockGap();
        } else {
          this.#inputPreview?.clear?.();
        }
        this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, "clock-gap");
      } else {
        if (this.#backlogPolicy === "retain") {
          this.#accumulator += ELAPSED;
        } else if (this.#backlogPolicy === "defer") {
          const ACCUMULATED_MS = this.#accumulator + ELAPSED;
          if (ACCUMULATED_MS > this.#maxBacklogMs) {
            const DROPPED_MS = ACCUMULATED_MS - this.#maxBacklogMs;
            this.#accumulator = this.#maxBacklogMs;
            if (typeof this.#inputPreview?.clockGap === "function") {
              this.#inputPreview.clockGap();
            } else {
              this.#inputPreview?.clear?.();
            }
            this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, "backlog-overflow");
          } else {
            this.#accumulator = ACCUMULATED_MS;
          }
        } else {
          const CLAMPED_ELAPSED = Math.min(250, ELAPSED), ACCUMULATED_MS = this.#accumulator + CLAMPED_ELAPSED, MAX_CATCHUP_MS = this.#quantum * this.#session.profile.maxCatchupSteps, INPUT_DROPPED_MS = ELAPSED - CLAMPED_ELAPSED, BACKLOG_DROPPED_MS = Math.max(0, ACCUMULATED_MS - MAX_CATCHUP_MS);
          this.#accumulator = Math.min(ACCUMULATED_MS, MAX_CATCHUP_MS);
          this.#reportBacklogDrop(ELAPSED, INPUT_DROPPED_MS, timestamp, "input-dt-clamp");
          this.#reportBacklogDrop(ELAPSED, BACKLOG_DROPPED_MS, timestamp, "backlog-overflow");
        }
        this.#last = timestamp;
      }
      if (!Number.isFinite(this.#accumulator) || this.#accumulator > Number.MAX_SAFE_INTEGER) {
        throw new RangeError("loop backlog exceeds safe milliseconds");
      }
      this.#session.poll();
      if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
        return;
      }
      if (shouldSampleInput && (this.#inputPreview || this.#hasSubmission) && (!this.#cached || timestamp - this.#observedAt >= this.#quantum)) {
        this.#observeInput(timestamp);
      }
      let work = 0;
      while (!this.#session.closed && !this.#session.resimulating && work < this.#session.profile.maxCatchupSteps) {
        const PACE = this.#session.pace ?? this.#session.metrics.pace;
        if (this.#accumulator + 1e-7 < this.#quantum * PACE) {
          break;
        }
        const ALLOWED = (0, this.#canAdvance)();
        if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
          return;
        }
        if (!ALLOWED) {
          if (this.#backlogPolicy === "drop") {
            const DROPPED_MS = Math.max(0, this.#accumulator - this.#quantum);
            this.#accumulator = Math.min(this.#accumulator, this.#quantum);
            this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, "drop-policy");
          }
          break;
        }
        const SAMPLED = this.#inputPreview || this.#hasSubmission || !shouldSampleInput ? this.#cached ?? (shouldSampleInput ? this.#observeInput(timestamp) : null) : (0, this.#getInput)();
        if (!SAMPLED) {
          break;
        }
        if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
          return;
        }
        const PACKET = SAMPLED && typeof SAMPLED === "object" && !ArrayBuffer.isView(SAMPLED) && !(SAMPLED instanceof ArrayBuffer) && Object.hasOwn(SAMPLED, "input");
        const INPUT_VALUE = PACKET ? SAMPLED.input : SAMPLED;
        const INPUT = this.#inputPreview && this.#inputPreview.enabled !== false && ArrayBuffer.isView(INPUT_VALUE) ? new INPUT_VALUE.constructor(INPUT_VALUE) : INPUT_VALUE;
        if (PACKET) {
          const COMMANDS = SAMPLED.commands ?? [];
          if (!Array.isArray(COMMANDS)) {
            throw new TypeError("input packet commands must be an array");
          }
          if (COMMANDS.length && typeof this.#session.queueCommand !== "function") {
            throw new TypeError("session does not support queued input commands");
          }
          for (const COMMAND of COMMANDS) {
            if (!COMMAND || COMMAND.payload === void 0) {
              throw new TypeError("input command payload required");
            }
            const PAYLOAD = ArrayBuffer.isView(COMMAND.payload) ? new COMMAND.payload.constructor(COMMAND.payload) : COMMAND.payload;
            if ((this.#inputPreview || this.#hasSubmission || !shouldSampleInput) && COMMAND.sequence !== null && COMMAND.sequence !== void 0) {
              continue;
            }
            const SEQUENCE = this.#session.queueCommand(PAYLOAD);
            if (!Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0) {
              throw new TypeError("session command sequence");
            }
            if (this.#inputPreview || this.#hasSubmission || !shouldSampleInput) {
              COMMAND.sequence = SEQUENCE;
            }
          }
        }
        if (!this.#inputPreview && !this.#hasSubmission && !shouldSampleInput) {
          this.#observedCommands.length = 0;
        }
        const RESULT = this.#session.advance(INPUT);
        work++;
        let submission;
        if (this.#inputPreview || this.#hasSubmission) {
          const LATEST = this.#session.localCaptureSequence;
          const EPOCH = LATEST === null ? -1 : this.#session.epoch ?? 0, BASE_TICK = LATEST === null ? -1 : this.#session.baseTick ?? 0;
          if (EPOCH !== this.#captureEpoch || BASE_TICK !== this.#captureBaseTick) {
            this.#captureEpoch = EPOCH;
            this.#captureBaseTick = BASE_TICK;
            this.#captureSequence = -1;
          }
          const CAPTURES = LATEST !== null && LATEST > this.#captureSequence ? this.#session.readLocalCaptures(this.#captureSequence, []) : NO_CAPTURES;
          for (let k = 0; k < CAPTURES.length; k++) {
            const CAPTURE = CAPTURES[k];
            this.#captureSequence = CAPTURE.sequence;
            submission = {
              ...CAPTURE,
              predict: this.#cached?.predict !== false,
              boundaryTick: this.#session.tick,
              epoch: EPOCH,
              timeMs: Math.max(timestamp, performance.now())
            };
            const COMMANDS = CAPTURE.commands;
            for (let c = 0; c < COMMANDS.length; c++) {
              COMMANDS[c].observationId = this.#cached?.commands.find(
                (o) => o.sequence === COMMANDS[c].sequence
              )?.observationId;
            }
            try {
              this.#inputPreview?.commit(submission, submission.timeMs);
            } catch (error) {
              this.#inputPreview.clear?.();
              (0, this.#onPreviewError)(error);
            }
            if (COMMANDS.length) {
              for (let i = this.#observedCommands.length - 1; i >= 0; i--) {
                for (let c = 0; c < COMMANDS.length; c++) {
                  if (COMMANDS[c].sequence === this.#observedCommands[i].sequence) {
                    this.#observedCommands.splice(i, 1);
                    break;
                  }
                }
              }
            }
          }
        }
        if (TIMING !== this.#timingGeneration) {
          return;
        }
        if (RESULT.status === "advanced") {
          this.#accumulator = Math.max(0, this.#accumulator - this.#quantum * PACE);
        } else if (this.#backlogPolicy === "drop") {
          const DROPPED_MS = Math.max(0, this.#accumulator - this.#quantum);
          this.#accumulator = Math.min(this.#accumulator, this.#quantum);
          this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, "drop-policy");
        }
        if (CURRENT !== this.#generation) {
          return;
        }
        (0, this.#onAdvance)(RESULT, submission, this.#last - this.#accumulator);
        if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
          return;
        }
        if (RESULT.status !== "advanced") {
          break;
        }
      }
      if (shouldRender) {
        this.#renderFrame(frameTimestamp);
        return true;
      }
    } catch (error) {
      if (CURRENT === this.#generation) {
        this.#stop();
      }
      (0, this.#onError)(error);
    }
  }
  #frameStep = (timestamp) => {
    if (this.#pacer && !this.#pacer.accept(timestamp)) {
      return false;
    }
    const TICK_AT = this.#last !== void 0 && timestamp < this.#last ? this.#last : timestamp;
    if (this.#inputPreview || this.#hasSubmission) {
      this.#observeInput(TICK_AT);
    }
    return this.#pulse(TICK_AT, void 0, timestamp) === true;
  };
  #start = () => {
    if (this.#running) {
      return;
    }
    if (typeof this.#requestFrame !== "function" || typeof this.#cancelFrame !== "function") {
      throw new TypeError("frame scheduler");
    }
    this.#running = true;
    this.#resetTiming(false);
    const CURRENT = ++this.#generation;
    const FRAME = (timestamp) => {
      if (!this.#running || CURRENT !== this.#generation) {
        return;
      }
      this.#frameStep(timestamp);
      if (this.#running && CURRENT === this.#generation) {
        this.#handle = (0, this.#requestFrame)(FRAME);
      }
    };
    globalThis.addEventListener?.("blur", this.#release);
    globalThis.document?.addEventListener("visibilitychange", this.#hidden);
    this.#handle = (0, this.#requestFrame)(FRAME);
  };
  #flushInput = (timestamp) => this.#observeInput(timestamp);
  #pollInput = (timestamp) => {
    const SAMPLE = this.#observeInput(timestamp);
    this.#session.poll();
    return SAMPLE;
  };
  #pulseAction = (timestamp, options) => {
    this.#pulse(timestamp, options);
  };
};

// modules/multiplayer/star-rollback.js
var EMPTY2 = Object.freeze([]);
var DEFAULT_CONFIRMED_INTERVAL = 3;
var StarRollbackReplica = class _StarRollbackReplica {
  static #equalCommands(a, b) {
    return a.length === b.length && a.every((command, index) => {
      const OTHER = b[index];
      return command.playerId === OTHER.playerId && command.sequence === OTHER.sequence && command.payload.length === OTHER.payload.length && command.payload.every((byte, offset) => byte === OTHER.payload[offset]);
    });
  }
  static #copyCommand(command) {
    return { ...command, payload: Uint8Array.from(command.payload) };
  }
  /**
   * A rollback adapter is exactly one snapshot form plus step: byte snapshots
   * (save/load, optionally reuseHistoryBuffers) or graph snapshots
   * (saveGraph/loadGraph, optionally estimateGraphBytes/exportConfirmed).
   * Mixing forms is rejected instead of silently picking one. Returns true for
   * the graph form.
   */
  static validateStarRollbackAdapter(adapter) {
    const BYTE = adapter?.save !== void 0 || adapter?.load !== void 0;
    const GRAPH = adapter?.saveGraph !== void 0 || adapter?.loadGraph !== void 0;
    const VALID = typeof adapter?.step === "function" && BYTE !== GRAPH && (BYTE ? typeof adapter.save === "function" && typeof adapter.load === "function" && adapter.estimateGraphBytes === void 0 && adapter.exportConfirmed === void 0 : typeof adapter.saveGraph === "function" && typeof adapter.loadGraph === "function" && (adapter.estimateGraphBytes === void 0 || typeof adapter.estimateGraphBytes === "function") && (adapter.exportConfirmed === void 0 || typeof adapter.exportConfirmed === "function") && adapter.reuseHistoryBuffers !== true);
    if (!VALID) {
      throw new TypeError(
        "Star rollback requires a deterministic step adapter with exactly one snapshot form: save/load bytes or saveGraph/loadGraph"
      );
    }
    return GRAPH;
  }
  #replica;
  #adapter;
  #playerId;
  #window;
  #tickMs;
  #reservationLeadTicks;
  #resolveReservationTick;
  #resolvePredictionTarget;
  #predictionReady = false;
  #lastReservedTick = -1;
  #primeHeadroomTicks;
  #maxHistoryBytes;
  #maxGraphHistoryBytes;
  #onEvent;
  #onConfirmed;
  #snapshot;
  #provisional = /* @__PURE__ */ new Map();
  #checksumIntervalTicks;
  #byteBuffer;
  #graphMode;
  #confirmedSnapshotIntervalTicks;
  #anchorTick;
  #confirmedCommands = [];
  #reuseHistoryBuffers;
  #tick;
  #nextPredictionAt = null;
  #lastFrameAt = -Infinity;
  #lastSubmitted = -1;
  #dirtyFrom = Infinity;
  #pending = /* @__PURE__ */ new Map();
  #accepted = null;
  #pollAcceptedCommands;
  #acceptPolledCommand;
  #pollingAcceptedCommands = false;
  #predicted = /* @__PURE__ */ new Map();
  #sealed = null;
  #busy = false;
  #failed = false;
  #queuedReceipts = [];
  constructor({
    region,
    localPlayerId,
    adapter,
    windowTicks,
    tickMs,
    maxHistoryBytes,
    maxGraphHistoryBytes,
    confirmedSnapshotIntervalTicks,
    checksumIntervalTicks,
    reservationLeadTicks,
    resolveReservationTick,
    resolvePredictionTarget,
    primeHeadroomTicks = 0,
    pollAcceptedCommands,
    onEvent,
    onConfirmed
  }) {
    if (typeof localPlayerId !== "string" || !localPlayerId.length || localPlayerId.length > 128 || pollAcceptedCommands !== void 0 && typeof pollAcceptedCommands !== "function" || onEvent != null && typeof onEvent !== "function" || onConfirmed != null && typeof onConfirmed !== "function") {
      throw new TypeError("Star rollback requires a local ID and deterministic callbacks");
    }
    this.#graphMode = _StarRollbackReplica.validateStarRollbackAdapter(adapter);
    if (!Number.isSafeInteger(confirmedSnapshotIntervalTicks) || confirmedSnapshotIntervalTicks < 1) {
      throw new RangeError("Missing or invalid confirmed snapshot interval");
    }
    this.#confirmedSnapshotIntervalTicks = confirmedSnapshotIntervalTicks;
    this.#checksumIntervalTicks = checksumIntervalTicks;
    if (!this.#graphMode && maxGraphHistoryBytes !== void 0) {
      throw new TypeError(
        "rollback maxGraphHistoryBytes requires a graph snapshot adapter (saveGraph/loadGraph); byte snapshots use maxHistoryBytes"
      );
    }
    this.#replica = CREATE_REGION_INPUT_REPLICA({
      ...region,
      step: (frame) => {
        if (!this.#sealed) {
          throw new Error("Drive a star rollback replica through MultiplayerController.advanceFrame");
        }
        this.#sealed.push(frame);
      }
    });
    this.#adapter = adapter;
    this.#playerId = localPlayerId;
    this.#window = windowTicks;
    this.#tickMs = tickMs;
    if (resolveReservationTick !== void 0 && (typeof resolveReservationTick !== "function" || reservationLeadTicks === void 0)) {
      throw new TypeError("Reservation target resolver requires reserved star input");
    }
    this.#resolveReservationTick = resolveReservationTick;
    if (resolvePredictionTarget !== void 0 && typeof resolvePredictionTarget !== "function") {
      throw new TypeError("Invalid prediction target resolver");
    }
    this.#resolvePredictionTarget = resolvePredictionTarget;
    this.#reservationLeadTicks = reservationLeadTicks;
    this.#primeHeadroomTicks = primeHeadroomTicks;
    this.#maxHistoryBytes = maxHistoryBytes;
    this.#maxGraphHistoryBytes = maxGraphHistoryBytes;
    this.#reuseHistoryBuffers = adapter.reuseHistoryBuffers === true;
    this.#pollAcceptedCommands = pollAcceptedCommands;
    if (pollAcceptedCommands) {
      this.#acceptPolledCommand = (command) => this.#pollingAcceptedCommands && this.#stageAcceptedCommand(command);
    }
    this.#onEvent = onEvent;
    this.#onConfirmed = onConfirmed;
    this.#tick = this.#replica.tick;
    this.#anchorTick = this.#tick;
  }
  /** Pass to the normal region transport. Do not advance it independently. */
  get replica() {
    return this.#replica;
  }
  /** Next tick of the live world; this head may include prediction. */
  get tick() {
    return this.#tick;
  }
  /** Next tick of the applied canonical world (exclusive boundary). */
  get confirmedBoundary() {
    return this.#replica.tick;
  }
  /** Oldest game-owned timeline tick still needed for replay and the tick exported by saveConfirmed(). */
  get rollbackBaseTick() {
    return this.#anchorTick;
  }
  /** True once the live world has reached its preferred execution headroom. */
  get primed() {
    if (this.#resolvePredictionTarget) {
      return this.#predictionReady;
    }
    return this.#primeHeadroomTicks === 0 || this.#tick >= this.#replica.sealedThrough + this.#primeHeadroomTicks;
  }
  get failed() {
    return this.#failed || this.#replica.failed;
  }
  #checkFailed() {
    if (this.failed) {
      throw new Error("Star rollback failed");
    }
  }
  #checkIdle() {
    this.#checkFailed();
    if (this.#busy) {
      throw new Error("Star rollback reentered");
    }
  }
  // 정상 전진에서만 임시본을 만든다. 같은 틱을 재실행할 때는 호출하지 않는다.
  #capture(provisional = false) {
    const TICK = this.#tick;
    if (this.#snapshot && (TICK <= this.#anchorTick || TICK % this.#confirmedSnapshotIntervalTicks !== 0 || this.#provisional.has(TICK))) {
      throw new Error("Duplicate or off-grid snapshot");
    }
    const UNCONFIRMED = TICK > this.confirmedBoundary;
    if (provisional !== UNCONFIRMED) {
      throw new Error("Snapshot confirmation boundary mismatch");
    }
    let retained = provisional ? this.#snapshot.size : 0;
    for (const RECORD of this.#provisional.values()) {
      retained += RECORD.size;
    }
    let record;
    if (this.#graphMode) {
      const GRAPH = this.#adapter.saveGraph();
      const SIZE = this.#adapter.estimateGraphBytes?.(GRAPH);
      if (this.#adapter.estimateGraphBytes && (!Number.isFinite(SIZE) || SIZE < 0)) {
        throw new TypeError("estimateGraphBytes must return a nonnegative finite byte estimate");
      }
      const LIMIT = this.#maxGraphHistoryBytes ?? this.#maxHistoryBytes;
      const BYTES2 = Math.ceil(SIZE ?? 0);
      if (retained + BYTES2 > LIMIT) {
        throw Object.assign(new RangeError("star rollback graph history byte budget"), {
          code: "history-capacity",
          requiredBytes: retained + BYTES2,
          maxHistoryBytes: LIMIT,
          maxGraphHistoryBytes: LIMIT,
          snapshotBytes: BYTES2
        });
      }
      record = { tick: TICK, graph: GRAPH, size: BYTES2 };
    } else {
      const BYTES2 = this.#adapter.save();
      if (!(BYTES2 instanceof Uint8Array)) {
        throw new TypeError("Star rollback save must return Uint8Array bytes");
      }
      ASSERT_STATE_BUDGET(retained + BYTES2.length, this.#maxHistoryBytes, BYTES2.length);
      const SPARE = this.#byteBuffer;
      this.#byteBuffer = void 0;
      const COPY = SPARE?.length === BYTES2.length ? SPARE : new Uint8Array(BYTES2.length);
      COPY.set(BYTES2);
      record = { tick: TICK, bytes: COPY, size: COPY.length };
    }
    if (provisional) {
      this.#provisional.set(TICK, record);
    } else {
      this.#commit(record);
    }
  }
  #commit(record) {
    if (this.#reuseHistoryBuffers && this.#snapshot) {
      let reserved = record.size + this.#snapshot.size;
      for (const OTHER of this.#provisional.values()) {
        reserved += OTHER.size;
      }
      this.#byteBuffer = reserved <= this.#maxHistoryBytes ? this.#snapshot.bytes : void 0;
    }
    this.#confirmedCommands.splice(0, record.tick - this.#anchorTick);
    this.#snapshot = record;
    this.#anchorTick = record.tick;
  }
  // 경계 t는 t번 입력 직전이다. t번 입력이 달라져도 t 자체는 여전히 유효하다.
  #settlePredictions(boundary, dirty) {
    let latest;
    for (const [TICK, RECORD] of this.#provisional) {
      if (TICK > dirty) {
        this.#provisional.delete(TICK);
      } else if (TICK <= boundary) {
        latest = RECORD;
        this.#provisional.delete(TICK);
      }
    }
    if (latest) {
      this.#commit(latest);
      this.#onEvent?.({ type: "snapshot-promoted", tick: latest.tick });
    }
  }
  #repairTick(boundary) {
    const CHECKSUM = this.#checksumIntervalTicks;
    if (CHECKSUM) {
      const TICK = boundary - boundary % CHECKSUM;
      if (TICK > this.#anchorTick) {
        return TICK;
      }
    }
    const GRID = boundary - boundary % this.#confirmedSnapshotIntervalTicks;
    return GRID > this.#anchorTick ? GRID : void 0;
  }
  /** Cold path only: export the exact applied terminal boundary, rather than the periodic grid anchor. */
  saveExactConfirmed(expectedBoundary) {
    this.#checkIdle();
    if (!Number.isSafeInteger(expectedBoundary) || expectedBoundary !== this.confirmedBoundary) {
      return null;
    }
    this.resetPrediction();
    if (this.#tick !== expectedBoundary) {
      return null;
    }
    if (this.#graphMode && typeof this.#adapter.exportConfirmed !== "function") {
      throw new Error("Graph rollback exact export requires adapter.exportConfirmed");
    }
    const BYTES2 = this.#graphMode ? this.#adapter.exportConfirmed(this.#adapter.saveGraph()) : this.#adapter.save();
    if (!(BYTES2 instanceof Uint8Array)) {
      throw new TypeError("Exact export must return Uint8Array bytes");
    }
    return { tick: this.#tick, bytes: Uint8Array.from(BYTES2) };
  }
  /** Export the retained confirmed state. Send the journal starting at the returned tick. */
  saveConfirmed() {
    this.#checkIdle();
    if (this.#graphMode && typeof this.#adapter.exportConfirmed !== "function") {
      throw new Error("Graph rollback saveConfirmed requires adapter.exportConfirmed");
    }
    if (!this.#snapshot) {
      this.#capture();
    }
    const BYTES2 = this.#graphMode ? this.#adapter.exportConfirmed(this.#snapshot.graph) : this.#snapshot.bytes;
    if (!(BYTES2 instanceof Uint8Array)) {
      throw new TypeError("exportConfirmed must return Uint8Array bytes");
    }
    return { tick: this.#anchorTick, bytes: Uint8Array.from(BYTES2) };
  }
  /**
   * True means the existing reliable transport accepted the input; a local guess isn't a server ACK.
   * Full slots still submit to the host, but don't add an unbounded speculative queue.
   */
  submitLocal(sequence, payload, send) {
    this.#checkIdle();
    if (!Number.isSafeInteger(sequence) || sequence <= this.#lastSubmitted || !(payload instanceof Uint8Array) || payload.length > this.#replica.limits.maxPayloadBytes || typeof send !== "function") {
      throw new TypeError("Invalid star rollback command or transport");
    }
    const RESERVED = this.#reservationLeadTicks !== void 0;
    const LEAD = this.#reservationLeadTicks ?? this.#replica.limits.inputDelayTicks;
    const OWNED = Uint8Array.from(payload);
    this.#busy = true;
    try {
      const DEFAULT_TICK = Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
      const REQUESTED = this.#chooseReservationTick(sequence, DEFAULT_TICK);
      if (REQUESTED === null) {
        return false;
      }
      const OUTBOUND = Uint8Array.from(OWNED);
      if ((RESERVED ? send(sequence, OUTBOUND, REQUESTED) : send(sequence, OUTBOUND)) !== true) {
        return false;
      }
      this.#lastSubmitted = sequence;
      if (this.#resolveReservationTick) {
        this.#lastReservedTick = REQUESTED;
      }
      const TICK = RESERVED ? REQUESTED : Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
      const LIMIT = this.confirmedBoundary + this.#window;
      const AT_LIVE_LIMIT = this.#primeHeadroomTicks > 0 && TICK === this.#tick && TICK === LIMIT;
      if (TICK >= LIMIT && !AT_LIVE_LIMIT || TICK >= this.#replica.stopTick || !this.#replica.isPlayerActive(this.#playerId, TICK)) {
        return true;
      }
      const ROW = this.#pending.get(TICK) ?? [];
      let queued = 0;
      for (const COMMANDS of this.#pending.values()) {
        queued += COMMANDS.length;
      }
      if (queued < this.#replica.limits.maxPendingCommands) {
        ROW.push({ tick: TICK, playerId: this.#playerId, sequence, payload: OWNED });
        this.#pending.set(TICK, ROW);
      }
      return true;
    } finally {
      this.#busy = false;
      this.#drainReceipts();
    }
  }
  #chooseReservationTick(sequence, defaultTick) {
    if (!this.#resolveReservationTick) {
      return defaultTick;
    }
    const LOWER = Math.max(this.#tick, this.#replica.sealedThrough, this.#lastReservedTick);
    const LIMIT = this.confirmedBoundary + this.#window;
    const SPEC_MAX = LIMIT - Number(!(this.#primeHeadroomTicks > 0 && this.#tick === LIMIT));
    const UPPER = Math.min(SPEC_MAX, this.#replica.stopTick - 1);
    if (LOWER > UPPER) {
      return null;
    }
    const CHOSEN = this.#resolveReservationTick({
      sequence,
      localTick: this.#tick,
      sealedThrough: this.#replica.sealedThrough,
      confirmedBoundary: this.confirmedBoundary,
      defaultTick,
      lowerTick: LOWER,
      upperTick: UPPER
    });
    if (!Number.isSafeInteger(CHOSEN) || CHOSEN < LOWER || CHOSEN > UPPER || !this.#replica.isPlayerActive(this.#playerId, CHOSEN)) {
      return null;
    }
    return CHOSEN;
  }
  /** Stage an ordered reservation for future speculative work without advancing or invalidating the world. */
  receiveAcceptedCommand(command) {
    this.#checkIdle();
    return this.#stageAcceptedCommand(command);
  }
  #stageAcceptedCommand({ tick, playerId, sequence, payload, order } = {}) {
    const LIMITS = this.#replica.limits;
    if (this.#reservationLeadTicks === void 0 || !Number.isSafeInteger(tick) || tick < this.#replica.sealedThrough || tick >= this.#replica.stopTick || tick - this.confirmedBoundary >= LIMITS.maxBufferedTicks || !Number.isSafeInteger(sequence) || sequence < 0 || !(payload instanceof Uint8Array) || payload.length > LIMITS.maxPayloadBytes || !this.#replica.isPlayerActive(playerId, tick)) {
      return false;
    }
    const BUFFER = this.#accepted ??= { byTick: /* @__PURE__ */ new Map(), count: 0, skippedThrough: -1 };
    const COMMANDS = BUFFER.byTick.get(tick) ?? [];
    if (tick <= BUFFER.skippedThrough || order !== void 0 && order !== COMMANDS.length || COMMANDS.some((command) => command.playerId === playerId && command.sequence === sequence)) {
      return false;
    }
    if (BUFFER.count >= LIMITS.maxBufferedCommands) {
      BUFFER.skippedThrough = tick;
      return false;
    }
    COMMANDS.push({ tick, playerId, sequence, payload: Uint8Array.from(payload) });
    BUFFER.byTick.set(tick, COMMANDS);
    BUFFER.count++;
    return true;
  }
  #pollReplayCommands(tick) {
    if (!this.#pollAcceptedCommands || tick < this.#replica.sealedThrough) {
      return;
    }
    this.#pollingAcceptedCommands = true;
    try {
      this.#pollAcceptedCommands(this.#acceptPolledCommand);
    } finally {
      this.#pollingAcceptedCommands = false;
    }
  }
  #predictionCommands(tick) {
    const LOCAL = this.#pending.get(tick) ?? EMPTY2;
    const ACCEPTED = this.#accepted?.byTick.get(tick);
    if (!ACCEPTED) {
      return LOCAL;
    }
    const COMMANDS = ACCEPTED.slice();
    for (const COMMAND of LOCAL) {
      if (!ACCEPTED.some(
        (accepted) => accepted.playerId === this.#playerId && accepted.sequence === COMMAND.sequence
      )) {
        COMMANDS.push(COMMAND);
      }
    }
    return COMMANDS;
  }
  #retireAccepted(boundary) {
    const BUFFER = this.#accepted;
    if (!BUFFER) {
      return;
    }
    for (const [TICK, COMMANDS] of BUFFER.byTick) {
      if (TICK < boundary || TICK >= this.#replica.stopTick) {
        BUFFER.byTick.delete(TICK);
        BUFFER.count -= COMMANDS.length;
      }
    }
    if (BUFFER.count === 0 && BUFFER.skippedThrough < boundary) {
      this.#accepted = null;
    }
  }
  /**
   * Negative receipts cancel only the matching speculative command, never a
   * seal. A receipt can arrive synchronously inside submitLocal's send() (or
   * an advanceFrame/resetPrediction callback) before the command it rejects
   * is even registered as pending; while busy it is queued in arrival order
   * and applied when the busy call unwinds, instead of throwing into the
   * transport. Returns true when the receipt was applied or queued; a
   * queued receipt can still no-op at drain time if its command was never
   * predicted or has since confirmed. A failed replica still throws.
   */
  rejectReservation({ sequence, tick, status } = {}) {
    this.#checkFailed();
    if (this.#reservationLeadTicks === void 0 || typeof status !== "string" || status === "accepted" || !Number.isSafeInteger(sequence) || !Number.isSafeInteger(tick)) {
      return false;
    }
    if (this.#busy) {
      this.#queuedReceipts.push({ sequence, tick });
      return true;
    }
    return this.#applyReceipt(sequence, tick);
  }
  #applyReceipt(sequence, tick) {
    const ROW = this.#pending.get(tick);
    if (!ROW || !ROW.some((command) => command.sequence === sequence)) {
      return false;
    }
    const LEFT = ROW.filter((command) => command.sequence !== sequence);
    if (LEFT.length) {
      this.#pending.set(tick, LEFT);
    } else {
      this.#pending.delete(tick);
    }
    if (tick < this.#tick) {
      this.#dirtyFrom = Math.min(this.#dirtyFrom, tick);
    }
    return true;
  }
  #drainReceipts() {
    if (!this.#queuedReceipts.length) {
      return;
    }
    const QUEUED = this.#queuedReceipts;
    this.#queuedReceipts = [];
    if (this.failed) {
      return;
    }
    for (const { sequence: SEQUENCE, tick: TICK } of QUEUED) {
      this.#applyReceipt(SEQUENCE, TICK);
    }
  }
  /**
   * Notify that game-owned, deterministic timeline data (e.g. membership) changed.
   * The adapter must consult its updated timeline on each step, including replay.
   */
  invalidateFrom(tick) {
    this.#checkIdle();
    if (!Number.isSafeInteger(tick) || tick < this.confirmedBoundary) {
      throw new RangeError("Cannot invalidate an already confirmed tick");
    }
    if (tick < this.#tick) {
      this.#dirtyFrom = Math.min(this.#dirtyFrom, tick);
    }
  }
  // 한 틱의 시뮬레이션에는 저장을 넣지 않는다. 전진과 보정이 각자 저장 시점을 정한다.
  #apply(tick, commands, predicted, resimulating) {
    if (predicted) {
      this.#predicted.set(tick, commands);
    }
    this.#adapter.step({ tick, commands: commands.map(_StarRollbackReplica.#copyCommand), predicted, resimulating });
    this.#tick = tick + 1;
  }
  #advanceConfirmed(tick, commands) {
    this.#apply(tick, commands, false, false);
    if (this.#tick % this.#confirmedSnapshotIntervalTicks === 0) {
      this.#capture();
    } else {
      this.#confirmedCommands[tick - this.#anchorTick] = commands;
    }
  }
  #predictionTarget(nowMs, maxTargetTick) {
    if (!this.#resolvePredictionTarget) {
      return maxTargetTick;
    }
    const NEXT = this.#resolvePredictionTarget({
      nowMs,
      localTick: this.#tick,
      sealedThrough: this.#replica.sealedThrough,
      confirmedBoundary: this.confirmedBoundary,
      defaultTargetTick: Math.min(this.#replica.sealedThrough + this.#primeHeadroomTicks, maxTargetTick),
      maxTargetTick
    });
    if (!Number.isSafeInteger(NEXT) || NEXT < 0) {
      return null;
    }
    let target = NEXT;
    if (NEXT >= this.#tick) {
      for (const TICK of this.#pending.keys()) {
        target = Math.max(target, TICK + 1);
      }
    }
    return Math.min(target, maxTargetTick);
  }
  #advancePrediction() {
    this.#apply(this.#tick, this.#predictionCommands(this.#tick), true, false);
    if (this.#tick % this.#confirmedSnapshotIntervalTicks === 0) {
      this.#capture(true);
    }
  }
  #replayConfirmedTail(boundary, repairTick) {
    while (this.#tick < boundary) {
      this.#apply(this.#tick, this.#confirmedCommands[this.#tick - this.#anchorTick], false, true);
      if (this.#tick === repairTick) {
        this.#capture();
      }
    }
  }
  #restore(tick) {
    const RECORD = tick === this.#anchorTick ? this.#snapshot : this.#provisional.get(tick);
    if (!RECORD) {
      throw new Error("Star rollback history lost its required boundary");
    }
    if (this.#graphMode) {
      this.#adapter.loadGraph(RECORD.graph);
    } else {
      this.#adapter.load(RECORD.bytes.slice());
    }
    this.#tick = tick;
    for (const TICK of this.#predicted.keys()) {
      if (TICK >= tick) {
        this.#predicted.delete(TICK);
      }
    }
  }
  /** Restore the confirmed world and discard local guesses; do not discard received authority. */
  resetPrediction() {
    this.#checkIdle();
    this.#busy = true;
    try {
      const FROM = this.confirmedBoundary;
      const TARGET = this.#tick;
      if (TARGET > FROM) {
        this.#restore(this.rollbackBaseTick);
        this.#replayConfirmedTail(FROM);
      }
      this.#provisional.clear();
      this.#predicted.clear();
      this.#pending.clear();
      this.#accepted = null;
      this.#dirtyFrom = Infinity;
      this.#nextPredictionAt = null;
      this.#lastFrameAt = -Infinity;
      if (TARGET > FROM) {
        this.#onEvent?.({ type: "prediction-reset", from: FROM, target: TARGET });
        return true;
      }
      return false;
    } catch (error) {
      this.#failed = true;
      throw error;
    } finally {
      this.#busy = false;
      this.#drainReceipts();
    }
  }
  #retirePending(boundary, lastConfirmedSequence) {
    let dirtyFrom = Infinity;
    for (const [TICK, COMMANDS] of this.#pending) {
      if (TICK < boundary || TICK >= this.#replica.stopTick) {
        this.#pending.delete(TICK);
      } else if (lastConfirmedSequence >= 0) {
        const LEFT = COMMANDS.filter((command) => command.sequence > lastConfirmedSequence);
        if (LEFT.length !== COMMANDS.length) {
          dirtyFrom = Math.min(dirtyFrom, TICK < this.#tick ? TICK : Infinity);
          if (LEFT.length) {
            this.#pending.set(TICK, LEFT);
          } else {
            this.#pending.delete(TICK);
          }
        }
      }
    }
    return dirtyFrom;
  }
  #lastLocalSequence(commands, current = -1) {
    let last = current;
    for (const COMMAND of commands) {
      if (COMMAND.playerId === this.#playerId) {
        last = Math.max(last, COMMAND.sequence);
      }
    }
    return last;
  }
  advanceFrame(now, { nowMs, maxSteps, budgetMs, recovering }) {
    this.#checkIdle();
    if (!Number.isFinite(now) || now < this.#lastFrameAt) {
      throw new RangeError("Invalid star rollback frame clock");
    }
    const RESET = recovering && (this.#tick > this.confirmedBoundary || this.#pending.size > 0 || this.#accepted);
    const RESET_CHANGED = RESET && this.resetPrediction();
    this.#lastFrameAt = now;
    this.#busy = true;
    try {
      const BASE = this.confirmedBoundary;
      const SEALED = [];
      this.#sealed = SEALED;
      const START = nowMs();
      if (!this.#snapshot) {
        this.#capture();
      }
      const COMPARE = Math.min(maxSteps, Math.max(1, this.#tick - BASE));
      while (SEALED.length < COMPARE && (SEALED.length === 0 || nowMs() - START < budgetMs)) {
        if (!this.#replica.advance(this.#replica.sealedThrough, 1)) {
          break;
        }
      }
      this.#sealed = null;
      const BOUNDARY = this.confirmedBoundary;
      const TARGET = Math.max(BOUNDARY, Math.min(this.#tick, this.#replica.stopTick));
      let from = Math.min(this.#dirtyFrom, TARGET < this.#tick ? TARGET : Infinity);
      let lastConfirmedSequence = -1;
      for (const { tick: TICK, commands: COMMANDS } of SEALED) {
        if (TICK < this.#tick && !_StarRollbackReplica.#equalCommands(this.#predicted.get(TICK) ?? EMPTY2, COMMANDS)) {
          from = Math.min(from, TICK);
        }
        lastConfirmedSequence = this.#lastLocalSequence(COMMANDS, lastConfirmedSequence);
      }
      from = Math.min(from, this.#retirePending(BOUNDARY, lastConfirmedSequence));
      this.#dirtyFrom = Infinity;
      let changed = RESET_CHANGED;
      if (this.#tick > BASE) {
        this.#settlePredictions(BOUNDARY, from);
        for (const FRAME of SEALED) {
          if (FRAME.tick >= this.#anchorTick) {
            this.#confirmedCommands[FRAME.tick - this.#anchorTick] = FRAME.commands;
          }
        }
      }
      if (from < this.#tick) {
        let restoreTick = this.#anchorTick;
        for (const TICK of this.#provisional.keys()) {
          if (TICK <= from && TICK > restoreTick) {
            restoreTick = TICK;
          }
        }
        this.#restore(restoreTick);
        this.#onEvent?.({ type: "rollback", from: restoreTick, target: TARGET });
        this.#replayConfirmedTail(BOUNDARY, this.#repairTick(BOUNDARY));
        REPLAY_TICKS(this.#tick, TARGET, (tick) => {
          this.#pollReplayCommands(tick);
          this.#apply(tick, this.#predictionCommands(tick), true, true);
        });
        this.#onEvent?.({ type: "reconciled", from: restoreTick, target: TARGET });
        changed = true;
      } else {
        while (this.#tick < BOUNDARY) {
          this.#advanceConfirmed(this.#tick, SEALED[this.#tick - BASE].commands);
          changed = true;
        }
      }
      if (SEALED.length) {
        for (const TICK of this.#predicted.keys()) {
          if (TICK < BOUNDARY) {
            this.#predicted.delete(TICK);
          }
        }
        for (const FRAME of SEALED) {
          this.#onConfirmed?.({
            tick: FRAME.tick,
            commands: FRAME.commands.map(_StarRollbackReplica.#copyCommand)
          });
        }
      }
      let count = SEALED.length;
      this.#sealed = SEALED;
      while (this.#tick === this.confirmedBoundary && count < maxSteps && (count === 0 || nowMs() - START < budgetMs) && this.#replica.advance(this.#replica.sealedThrough, 1)) {
        const FRAME = SEALED.at(-1);
        this.#retirePending(this.confirmedBoundary, this.#lastLocalSequence(FRAME.commands));
        this.#advanceConfirmed(FRAME.tick, FRAME.commands);
        this.#onConfirmed?.({
          tick: FRAME.tick,
          commands: FRAME.commands.map(_StarRollbackReplica.#copyCommand)
        });
        changed = true;
        count++;
      }
      this.#sealed = null;
      this.#retireAccepted(this.confirmedBoundary);
      const CAN_PREDICT = !recovering && (this.#replica.group.players.includes(this.#playerId) || this.#replica.isPlayerActive(this.#playerId, this.confirmedBoundary - 1));
      const MAX_TARGET = Math.min(this.confirmedBoundary + this.#window, this.#replica.stopTick);
      const PREDICTION_TARGET = CAN_PREDICT ? this.#predictionTarget(now, MAX_TARGET) : null;
      if ((this.#primeHeadroomTicks > 0 || this.#resolvePredictionTarget) && PREDICTION_TARGET !== null) {
        const FLOOR = this.#resolvePredictionTarget ? PREDICTION_TARGET : Math.min(this.#replica.sealedThrough + this.#primeHeadroomTicks, MAX_TARGET);
        while (this.#tick < FLOOR && this.#tick >= this.#replica.sealedThrough && count < maxSteps && (count === 0 || nowMs() - START < budgetMs)) {
          this.#advancePrediction();
          changed = true;
          count++;
        }
      }
      const IMMEDIATE_INPUT = this.#primeHeadroomTicks > 0 && this.#pending.has(this.#tick);
      if (PREDICTION_TARGET !== null && this.#tick < PREDICTION_TARGET && count < maxSteps && this.#tick >= this.#replica.sealedThrough && this.#tick < this.#replica.stopTick && this.#tick - this.confirmedBoundary < this.#window && (IMMEDIATE_INPUT || this.#nextPredictionAt === null || this.#nextPredictionAt <= now) && (count === 0 || nowMs() - START < budgetMs)) {
        const DUE = this.#nextPredictionAt;
        this.#nextPredictionAt = (DUE !== null && DUE <= now && now - DUE < this.#tickMs ? DUE : now) + this.#tickMs;
        this.#advancePrediction();
        changed = true;
        count++;
      }
      this.#predictionReady = PREDICTION_TARGET !== null && this.#tick >= PREDICTION_TARGET;
      return { count, changed };
    } catch (error) {
      this.#failed = true;
      throw error;
    } finally {
      this.#sealed = null;
      this.#busy = false;
      this.#drainReceipts();
    }
  }
};
var VALIDATE_STAR_ROLLBACK_ADAPTER = StarRollbackReplica.validateStarRollbackAdapter;

// modules/hud/status-style.js
var MULTIPLAYER_STATUS_CSS = `
:where(.gk-multiplayer-status) {
    position: relative; color: var(--gk-status-text, #f4f5f7);
    font: 500 11px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
}
:where(.gk-multiplayer-status) > :where(summary) {
    display: flex; align-items: center; width: fit-content; max-width: 100%;
    min-height: 30px; padding: 0; cursor: pointer; list-style: none; pointer-events: auto;
}
:where(.gk-multiplayer-status) > :where(summary)::-webkit-details-marker { display: none; }
:where(.gk-status-line) {
    display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px;
    border-radius: 4px; background: var(--gk-status-bg, #181a20dc);
    font-size: var(--gk-status-font-size, 10px); line-height: 1.4;
    overflow-wrap: anywhere;
}
:where(.gk-status-line)::after { content: '▾'; opacity: .85; }
:where(.gk-multiplayer-status[open]) :where(.gk-status-line)::after { content: '▴'; }
:where(.gk-multiplayer-status[data-waiting]) :where(.gk-status-line) { color: var(--gk-status-wait, #ffda9e); }
:where(.gk-multiplayer-status) > :where(summary:focus-visible) { outline: 2px solid currentColor; outline-offset: 1px; }
:where(.gk-multiplayer-status) > :where(strong, dl) {
    display: block; margin: 0; background: var(--gk-status-panel, #181a20f5);
}
:where(.gk-multiplayer-status) > :where(strong) {
    border-radius: 6px 6px 0 0; padding: 7px 9px 2px;
}
:where(.gk-multiplayer-status) > :where(dl) {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 7px;
    padding: 5px 9px 8px; max-height: min(52vh, 345px);
    overflow: auto; border-radius: 0 0 6px 6px; pointer-events: auto;
}
:where(.gk-multiplayer-status) :where(dd) { margin: 0; text-align: right; }
`;

// modules/hud/multiplayer-status.js
var MultiplayerStatusRules = class _MultiplayerStatusRules {
  /** For a discrete game: first due tick plus the complete contiguous queue, without inventing an extra tick. */
  static fixedTickNeedAt(nextTickAtMs, readyTicks, tickMs) {
    if (!Number.isFinite(nextTickAtMs) || !Number.isSafeInteger(readyTicks) || readyTicks < 0 || !Number.isFinite(tickMs) || tickMs <= 0) {
      return null;
    }
    return nextTickAtMs + readyTicks * tickMs;
  }
  /** A negative value is data starvation rather than already received work that has not run. */
  static measureTickHeadroom(nowMs, needsTickAtMs, pendingTicks = 0) {
    if (!Number.isFinite(nowMs) || !Number.isFinite(needsTickAtMs) || !Number.isSafeInteger(pendingTicks) || pendingTicks < 0) {
      return null;
    }
    const REMAINING = needsTickAtMs - nowMs;
    return pendingTicks > 0 ? Math.max(0, REMAINING) : REMAINING;
  }
  static n(value) {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  static tick(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  static difference(a, b) {
    return a === null || b === null ? null : Math.max(0, a - b);
  }
  static round(value) {
    return value === null ? "—" : String(Math.round(value));
  }
  static ms(value) {
    return value === null ? "—" : `${_MultiplayerStatusRules.round(value)} ms`;
  }
  static replace(node, text) {
    if (node.textContent !== text) {
      node.textContent = text;
    }
  }
};
var FIXED_TICK_NEED_AT = MultiplayerStatusRules.fixedTickNeedAt;
var MEASURE_TICK_HEADROOM = MultiplayerStatusRules.measureTickHeadroom;
var MultiplayerStatus = class {
  constructor({ tickMs, sampleMs = 1e3, serverFreshMs = 6500 } = {}) {
    if (!Number.isFinite(tickMs) || tickMs <= 0 || !Number.isFinite(sampleMs) || sampleMs < 250 || !Number.isFinite(serverFreshMs) || serverFreshMs < sampleMs) {
      throw new RangeError("invalid status timing");
    }
    Object.assign(this, { tickMs, sampleMs, serverFreshMs });
    this.frames = new Float64Array(256);
    this.reset();
  }
  reset() {
    this.previous = null;
    this.current = null;
    this.lastFrame = null;
    this.frameCount = 0;
    this.frameIndex = 0;
    this.viewHoldMs = 0;
    this.underruns = 0;
    this.holding = false;
    this.candidate = null;
    this.votes = 0;
  }
  /** Call only after a successful draw submission; displayedTick may be fractional. */
  frame(now, displayedTick, appliedTick, interpolated = true) {
    const BEFORE = this.lastFrame;
    if (!Number.isFinite(now) || BEFORE && now <= BEFORE.now) {
      return;
    }
    const DISPLAY = MultiplayerStatusRules.n(displayedTick);
    if (BEFORE) {
      const DT = now - BEFORE.now;
      this.frames[this.frameIndex++ % this.frames.length] = DT;
      this.frameCount++;
      const HELD = interpolated && DISPLAY !== null && Number.isFinite(appliedTick) && BEFORE.display === DISPLAY && appliedTick - DISPLAY <= 0.01;
      if (HELD && !this.holding) {
        this.underruns++;
      }
      this.viewHoldMs = HELD ? this.viewHoldMs + DT : 0;
      this.holding = HELD;
    }
    this.lastFrame = { now, display: DISPLAY };
  }
  /** now and server.at use the same client monotonic clock. */
  sample(now, data = {}) {
    const PHASE = data.phase ?? "playing";
    const OLD = this.previous;
    const CHANGED = OLD && (OLD.epoch !== data.epoch || OLD.phase !== PHASE);
    if (CHANGED) {
      this.reset();
    }
    if (this.previous && now - this.previous.now < this.sampleMs) {
      return this.current;
    }
    const PREV = this.previous;
    const RECEIVED = MultiplayerStatusRules.tick(data.receivedTick);
    const APPLIED = MultiplayerStatusRules.tick(data.appliedTick);
    const SAME_AUTHORITY = data.epoch != null && data.server?.epoch === data.epoch && Number.isFinite(data.server.at) && now >= data.server.at && now - data.server.at <= this.serverFreshMs;
    const CONFIRMED = SAME_AUTHORITY ? MultiplayerStatusRules.tick(data.server.confirmedTick) : null;
    const SERVER = CONFIRMED === null ? null : Math.max(CONFIRMED, RECEIVED ?? 0);
    const BACKLOG = MultiplayerStatusRules.difference(RECEIVED, APPLIED);
    const BEHIND = MultiplayerStatusRules.difference(SERVER, APPLIED);
    const DISPLAY = data.interpolated === false ? APPLIED : this.lastFrame?.display ?? null;
    const BUFFER_MS = MultiplayerStatusRules.difference(APPLIED, DISPLAY) === null ? null : MultiplayerStatusRules.difference(APPLIED, DISPLAY) * this.tickMs;
    const ARRIVAL_AGE_MS = MultiplayerStatusRules.n(data.arrivalAgeMs);
    const FRAME_WINDOW = Math.min(this.frames.length, this.frameCount - (PREV?.frameCount ?? this.frameCount));
    const FRAME_GAPS = [];
    for (let i = 0; i < FRAME_WINDOW; i++) {
      FRAME_GAPS.push(this.frames[(this.frameIndex - 1 - i) % this.frames.length]);
    }
    FRAME_GAPS.sort((a, b) => a - b);
    const FRAME_P99_MS = FRAME_GAPS[Math.ceil(FRAME_GAPS.length * 0.99) - 1] ?? null;
    const SECONDS = PREV ? (now - PREV.now) / 1e3 : null;
    const TPS = SECONDS && APPLIED !== null && PREV.applied !== null && APPLIED >= PREV.applied ? (APPLIED - PREV.applied) / SECONDS : null;
    const FPS = SECONDS ? (this.frameCount - PREV.frameCount) / SECONDS : null;
    const STOPPED = PHASE !== "playing" ? PHASE : null;
    const HEADROOM = STOPPED ? null : MultiplayerStatusRules.measureTickHeadroom(now, data.needsTickAtMs, BACKLOG ?? 0);
    const GATE = SAME_AUTHORITY ? data.server.gate : null;
    const STALLED_FRAME = FRAME_P99_MS !== null && FRAME_P99_MS >= 50;
    const STALLED_ARRIVAL = ARRIVAL_AGE_MS !== null && ARRIVAL_AGE_MS >= this.tickMs * 2.5;
    let next = "healthy";
    if (STOPPED) {
      next = STOPPED;
    } else if (BACKLOG > 0 && PREV?.backlog > BACKLOG && APPLIED > PREV.applied) {
      next = "catchingUp";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2 && MultiplayerStatusRules.n(data.simulationP99Ms) !== null && data.simulationP99Ms >= this.tickMs) {
      next = "simulationSlow";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2) {
      next = "backlogged";
    } else if (GATE === "report") {
      next = "reportWait";
    } else if (GATE === "transition") {
      next = "syncing";
    } else if (STALLED_FRAME && STALLED_ARRIVAL) {
      next = "uncertain";
    } else if (SAME_AUTHORITY && MultiplayerStatusRules.n(data.server.clockTps) !== null && data.server.clockTps < 1e3 / this.tickMs * 0.8 && STALLED_ARRIVAL) {
      next = "serverSlow";
    } else if (BACKLOG === 0 && (HEADROOM !== null ? HEADROOM < 0 : STALLED_ARRIVAL && (this.holding || data.interpolated === false))) {
      next = "tickWait";
    } else if (STALLED_ARRIVAL) {
      next = "arrivalSlow";
    } else if (STALLED_FRAME) {
      next = "frameSlow";
    }
    if (next !== this.candidate) {
      this.candidate = next;
      this.votes = 0;
    }
    this.votes++;
    const IMMEDIATE = STOPPED || CHANGED || ["catchingUp", "tickWait", "reportWait", "syncing"].includes(next);
    const STATE = IMMEDIATE || this.votes >= 2 ? next : this.current?.state ?? "healthy";
    this.previous = {
      now,
      epoch: data.epoch,
      phase: PHASE,
      applied: APPLIED,
      backlog: BACKLOG,
      frameCount: this.frameCount
    };
    this.current = {
      state: STATE,
      rttMs: MultiplayerStatusRules.n(data.rttMs),
      targetTps: 1e3 / this.tickMs,
      tps: TPS,
      fps: FPS,
      behind: BEHIND,
      tickHeadroomMs: HEADROOM,
      serverTick: SERVER,
      serverClock: SAME_AUTHORITY ? MultiplayerStatusRules.tick(data.server.clock) : null,
      serverAgeMs: SAME_AUTHORITY ? now - data.server.at : null,
      receivedTick: RECEIVED,
      appliedTick: APPLIED,
      displayedTick: DISPLAY,
      backlog: BACKLOG,
      bufferMs: BUFFER_MS,
      underruns: this.underruns,
      frameP99Ms: FRAME_P99_MS,
      arrivalAgeMs: ARRIVAL_AGE_MS,
      arrivalP99Ms: MultiplayerStatusRules.n(data.arrivalP99Ms),
      simulationP99Ms: MultiplayerStatusRules.n(data.simulationP99Ms),
      responseP99Ms: MultiplayerStatusRules.n(data.responseP99Ms),
      inputApplyP99Ms: MultiplayerStatusRules.n(data.inputApplyP99Ms),
      serverPublishP99Ms: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.publishP99Ms) : null,
      serverTps: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.tps) : null,
      clockTps: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.clockTps) : null,
      queueMaxMs: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.queueMaxMs) : null
    };
    return this.current;
  }
};
var KO = {
  label: "멀티플레이 상태",
  ping: "핑",
  headroom: "틱 여유",
  behind: (n) => `서버보다 ${n}틱 뒤`,
  healthy: "연결 상태",
  connecting: "연결 중",
  syncing: "동기화 중",
  catchingUp: "따라잡는 중",
  tickWait: "다음 틱 대기",
  arrivalSlow: "틱 수신 지연",
  uncertain: "원인 확인 중",
  frameSlow: "기기 프레임 저하",
  simulationSlow: "기기 시뮬 지연",
  backlogged: "받은 틱 처리 대기",
  reportWait: "진행 보고 대기",
  serverSlow: "서버 틱 지연",
  rows: [
    "내 영역 서버 확정 틱",
    "클라 수신 틱",
    "시뮬 적용 틱",
    "화면 표시 틱",
    "시뮬 대기 틱",
    "서버 전체 시계",
    "내 영역 확정 TPS / 서버 시계 TPS",
    "서버 발행 간격 p99",
    "수신 간격 p99 / 마지막 수신 경과",
    "시뮬 처리 p99 / 프레임 간격 p99",
    "보간 여유 / 소진 횟수",
    "입력→확정 응답 / 적용 p99",
    "서버 입력 배치 대기 최대",
    "서버 정보 나이",
    "서버 확정과 적용 차이",
    "핑 / 적용 TPS / 그리기 FPS",
    "틱 여유"
  ]
};
var EN = {
  label: "Multiplayer status",
  ping: "Ping",
  headroom: "Tick headroom",
  behind: (n) => `${n} ticks behind server`,
  healthy: "Connection status",
  connecting: "Connecting",
  syncing: "Synchronizing",
  catchingUp: "Catching up",
  tickWait: "Waiting for next tick",
  arrivalSlow: "Delayed tick arrivals",
  uncertain: "Checking cause",
  frameSlow: "Low frame rate",
  simulationSlow: "Slow local simulation",
  backlogged: "Received ticks queued",
  reportWait: "Waiting for progress report",
  serverSlow: "Slow server clock",
  rows: [
    "Region sealed tick",
    "Received tick",
    "Applied tick",
    "Displayed tick",
    "Queued ticks",
    "Server clock",
    "Region sealed TPS / server clock TPS",
    "Server publish gap p99",
    "Receive gap p99 / time since last receive",
    "Simulation p99 / frame interval p99",
    "Presentation headroom / underruns",
    "Input→response / application p99",
    "Server input batch max wait",
    "Server sample age",
    "Server confirmed vs applied",
    "Ping / applied TPS / submitted FPS",
    "Tick headroom"
  ]
};
function mountMultiplayerStatusBadge(root, ...args) {
  return new MultiplayerStatusBadge().open(root, ...args);
}
var MultiplayerStatusBadge = class {
  #locale;
  #details;
  #summary;
  #mainText;
  #headroomText;
  #style;
  #headroomTextValue;
  #dict;
  #heading;
  #pairs;
  open(root, { locale = "ko", styles = true } = {}) {
    this.#locale = locale;
    const DOC = root.ownerDocument;
    this.#details = DOC.createElement("details");
    this.#details.className = "gk-multiplayer-status";
    this.#summary = DOC.createElement("summary");
    const LINE = DOC.createElement("span");
    LINE.className = "gk-status-line";
    this.#summary.append(LINE);
    this.#mainText = DOC.createTextNode("");
    this.#headroomText = DOC.createElement("span");
    LINE.append(this.#mainText, this.#headroomText);
    this.#style = styles ? DOC.createElement("style") : null;
    if (this.#style) {
      this.#style.textContent = MULTIPLAYER_STATUS_CSS;
      root.append(this.#style);
    }
    this.#headroomTextValue = "—";
    this.#dict = this.#locale === "ko" ? KO : EN;
    this.#heading = DOC.createElement("strong");
    const LIST = DOC.createElement("dl");
    this.#pairs = Array.from(KO.rows, () => [DOC.createElement("dt"), DOC.createElement("dd")]);
    LIST.append(...this.#pairs.flat());
    this.#details.append(this.#summary, this.#heading, LIST);
    root.append(this.#details);
    this.#details.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.#details.open) {
        this.#details.open = false;
        this.#summary.focus();
        event.stopPropagation();
      }
    });
    return {
      updateHeadroom: this.#updateHeadroom,
      update: this.#update,
      close: this.#close,
      dispose: this.#dispose
    };
  }
  #updateHeadroom = (value) => {
    const AMOUNT = Number.isFinite(value) ? Math.round(value) : null;
    const LABEL = AMOUNT === null ? "—" : `${AMOUNT > 0 ? "+" : AMOUNT < 0 ? "−" : ""}${Math.abs(AMOUNT)}ms`;
    this.#headroomTextValue = LABEL;
    MultiplayerStatusRules.replace(this.#headroomText, `TH ${LABEL}`);
    MultiplayerStatusRules.replace(this.#pairs.at(-1)[1], LABEL);
    const WAITING = AMOUNT !== null && AMOUNT < 0;
    if (this.#details.hasAttribute("data-waiting") !== WAITING) {
      this.#details.toggleAttribute("data-waiting", WAITING);
    }
  };
  #update = (s, language = this.#locale) => {
    if (!s) {
      return;
    }
    this.#dict = language === "ko" ? KO : EN;
    const TITLE = `${this.#dict.label} · ${this.#dict.ping} / TPS / FPS / ${this.#dict.headroom}`;
    if (this.#summary.title !== TITLE) {
      this.#summary.title = TITLE;
      this.#summary.setAttribute("aria-description", TITLE);
    }
    const LATENCY = s.rttMs === null ? "—" : `${MultiplayerStatusRules.round(s.rttMs)}ms`;
    const GAP = s.behind === null ? "—" : s.behind === 0 ? "0" : this.#dict.behind(s.behind);
    const LABEL = `${LATENCY} · ${MultiplayerStatusRules.round(s.tps)}T/${MultiplayerStatusRules.round(s.fps)}F · `;
    if (this.#mainText.data !== LABEL) {
      this.#mainText.data = LABEL;
    }
    this.#updateHeadroom(s.tickHeadroomMs);
    MultiplayerStatusRules.replace(this.#heading, this.#dict[s.state] ?? this.#dict.uncertain);
    if (this.#details.dataset.state !== s.state) {
      this.#details.dataset.state = s.state;
    }
    const VALUES = [
      s.serverTick,
      s.receivedTick,
      s.appliedTick,
      s.displayedTick === null ? null : s.displayedTick.toFixed(1),
      s.backlog,
      s.serverClock,
      `${MultiplayerStatusRules.round(s.serverTps)} / ${MultiplayerStatusRules.round(s.clockTps)}`,
      MultiplayerStatusRules.ms(s.serverPublishP99Ms),
      `${MultiplayerStatusRules.ms(s.arrivalP99Ms)} / ${MultiplayerStatusRules.ms(s.arrivalAgeMs)}`,
      `${MultiplayerStatusRules.ms(s.simulationP99Ms)} / ${MultiplayerStatusRules.ms(s.frameP99Ms)}`,
      `${MultiplayerStatusRules.ms(s.bufferMs)} / ${s.underruns}`,
      `${MultiplayerStatusRules.ms(s.responseP99Ms)} / ${MultiplayerStatusRules.ms(s.inputApplyP99Ms)}`,
      MultiplayerStatusRules.ms(s.queueMaxMs),
      MultiplayerStatusRules.ms(s.serverAgeMs),
      GAP,
      `${MultiplayerStatusRules.ms(s.rttMs)} / ${MultiplayerStatusRules.round(s.tps)} / ${MultiplayerStatusRules.round(s.fps)}`,
      this.#headroomTextValue
    ];
    this.#pairs.forEach(([label, value], i) => {
      MultiplayerStatusRules.replace(label, this.#dict.rows[i]);
      MultiplayerStatusRules.replace(value, VALUES[i] === null ? "—" : String(VALUES[i]));
    });
  };
  #close = () => {
    this.#details.open = false;
  };
  #dispose = () => {
    this.#details.remove();
    this.#style?.remove();
  };
};

// modules/hud/index.js
var Hud = class _Hud {
  static finite(value, name) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${name} must be finite`);
    }
    return value;
  }
  /** Shared sampled-pose anchor. Offsets are CSS pixels, independent of world zoom. */
  static resolveAnchorInto(camera, anchor, out) {
    const SPACE = anchor.space ?? "world";
    if (SPACE === "world") {
      camera.worldToScreenInto(anchor.x, anchor.y, anchor.z ?? 0, out);
    } else if (SPACE === "screen") {
      out.x = _Hud.finite(anchor.x, "x");
      out.y = _Hud.finite(anchor.y, "y");
    } else {
      throw new RangeError("anchor.space must be world or screen");
    }
    out.x += _Hud.finite(anchor.offsetX ?? 0, "offsetX");
    out.y += _Hud.finite(anchor.offsetY ?? 0, "offsetY");
    const MARGIN = _Hud.finite(anchor.margin ?? 0, "margin");
    if (MARGIN < 0 || MARGIN * 2 > Math.min(camera.width, camera.height)) {
      throw new RangeError("margin outside viewport");
    }
    out.onScreen = out.x >= MARGIN && out.x <= camera.width - MARGIN && out.y >= MARGIN && out.y <= camera.height - MARGIN;
    out.visible = anchor.visible !== false && (anchor.clamp === true || out.onScreen);
    if (anchor.clamp === true) {
      out.x = Math.max(MARGIN, Math.min(camera.width - MARGIN, out.x));
      out.y = Math.max(MARGIN, Math.min(camera.height - MARGIN, out.y));
    }
    return out;
  }
  /** Canvas/WebGL callers reuse anchor output and choose their own text/shape adapter. */
  static paintAnchored(camera, anchor, out, paint) {
    if (typeof paint !== "function") {
      throw new TypeError("paint required");
    }
    _Hud.resolveAnchorInto(camera, anchor, out);
    if (out.visible) {
      paint(out);
    }
    return out.visible;
  }
};
var RESOLVE_ANCHOR_INTO = Hud.resolveAnchorInto;
var PAINT_ANCHORED = Hud.paintAnchored;

// modules/multiplayer/input-bridge.js
function createMultiplayerInputBridge(options = {}) {
  return new MultiplayerInputBridge(options);
}
var MultiplayerInputBridge = class _MultiplayerInputBridge {
  #readHeld;
  #encodeEdge;
  #submit;
  #onRejected;
  #unsubscribe;
  #last = null;
  #disposed = false;
  constructor({ actions, readHeld, encodeEdge = () => null, submit, onRejected }) {
    if (typeof actions?.subscribe !== "function" || typeof readHeld !== "function" || typeof encodeEdge !== "function" || typeof submit !== "function" || typeof onRejected !== "function") {
      throw new TypeError("Input bridge requires action subscription, codec, submission and rejection callbacks");
    }
    this.#readHeld = readHeld;
    this.#encodeEdge = encodeEdge;
    this.#submit = submit;
    this.#onRejected = onRejected;
    this.#unsubscribe = actions.subscribe((event) => this.#onAction(event));
    Object.freeze(this);
  }
  static #requireBytes(payload) {
    if (!(payload instanceof Uint8Array)) {
      throw new TypeError("Input payload must be a Uint8Array");
    }
  }
  #onAction(event) {
    if (this.#disposed) {
      return;
    }
    const ENCODE = this.#encodeEdge;
    const EDGE = ENCODE(event);
    if (EDGE == null) {
      this.flush();
    } else {
      this.command(EDGE);
    }
  }
  #reject(kind, payload) {
    const NOTIFY = this.#onRejected;
    NOTIFY({ kind, payload: payload.slice() });
    return false;
  }
  #send(kind, payload) {
    const SUBMIT = this.#submit;
    return SUBMIT(payload) === true || this.#reject(kind, payload);
  }
  // Public operations also work as standalone callbacks on the frozen handle.
  flush = () => {
    if (this.#disposed) {
      return false;
    }
    const READ_HELD = this.#readHeld;
    const PAYLOAD = READ_HELD();
    _MultiplayerInputBridge.#requireBytes(PAYLOAD);
    if (this.#last?.length === PAYLOAD.length && this.#last.every((value, index) => value === PAYLOAD[index])) {
      return true;
    }
    const COPY = PAYLOAD.slice();
    if (!this.#send("held", PAYLOAD)) {
      return false;
    }
    this.#last = COPY;
    return true;
  };
  command = (payload) => {
    if (this.#disposed) {
      return false;
    }
    _MultiplayerInputBridge.#requireBytes(payload);
    if (!this.flush()) {
      return this.#reject("edge", payload);
    }
    return this.#send("edge", payload);
  };
  dispose = () => {
    if (!this.#disposed) {
      this.#disposed = true;
      const UNSUBSCRIBE = this.#unsubscribe;
      UNSUBSCRIBE();
      this.#last = null;
    }
  };
};

// modules/multiplayer/authority-tick-clock.js
function createAuthorityTickClock(options = {}) {
  return new AuthorityTickClock(options);
}
var AuthorityTickClock = class {
  #stepMs;
  #reservationWindowTicks;
  #maxSampleAgeMs;
  #maxRttMs;
  #minLeadTicks;
  #generation;
  #probe = null;
  #jitterMs = 0;
  constructor({
    tickRate,
    reservationWindowTicks,
    maxSampleAgeMs = 500,
    maxRttMs = 400,
    minLeadTicks = 1,
    epoch = 0
  }) {
    const VALID = Number.isSafeInteger(tickRate) && tickRate >= 1 && tickRate <= 240 && Number.isSafeInteger(reservationWindowTicks) && reservationWindowTicks >= 1 && reservationWindowTicks <= 32 && Number.isFinite(maxSampleAgeMs) && maxSampleAgeMs > 0 && Number.isFinite(maxRttMs) && maxRttMs > 0 && Number.isSafeInteger(minLeadTicks) && minLeadTicks >= 0 && minLeadTicks < reservationWindowTicks && Number.isSafeInteger(epoch) && epoch >= 0;
    if (!VALID) {
      throw new RangeError("Invalid authority clock settings");
    }
    this.#stepMs = 1e3 / tickRate;
    this.#reservationWindowTicks = reservationWindowTicks;
    this.#maxSampleAgeMs = maxSampleAgeMs;
    this.#maxRttMs = maxRttMs;
    this.#minLeadTicks = minLeadTicks;
    this.#generation = epoch;
    Object.freeze(this);
  }
  #hasFreshProbe(nowMs) {
    return this.#probe !== null && Number.isFinite(nowMs) && nowMs >= this.#probe.receivedAtMs && nowMs - this.#probe.receivedAtMs <= this.#maxSampleAgeMs;
  }
  // Standalone callbacks retain their clock even when passed to a transport.
  /** Call only after the authority connector authenticates a new epoch. */
  reset = (newEpoch) => {
    if (!Number.isSafeInteger(newEpoch) || newEpoch <= this.#generation) {
      return false;
    }
    this.#generation = newEpoch;
    this.#probe = null;
    this.#jitterMs = 0;
    return true;
  };
  observe = ({ epoch: seenEpoch, tick, sentAtMs, receivedAtMs } = {}) => {
    if (seenEpoch !== this.#generation || !Number.isSafeInteger(tick) || tick < 0 || !Number.isFinite(sentAtMs) || sentAtMs < 0 || !Number.isFinite(receivedAtMs) || receivedAtMs < sentAtMs || receivedAtMs - sentAtMs > this.#maxRttMs || this.#probe && (sentAtMs <= this.#probe.sentAtMs || receivedAtMs < this.#probe.receivedAtMs || tick < this.#probe.tick)) {
      return false;
    }
    const RTT_MS = receivedAtMs - sentAtMs;
    if (this.#probe) {
      this.#jitterMs += (Math.abs(RTT_MS - this.#probe.rttMs) - this.#jitterMs) / 4;
    }
    this.#probe = { tick, sentAtMs, receivedAtMs, rttMs: RTT_MS };
    return true;
  };
  /** Advisory host clock. Never advances simulation or certifies an input/tick. */
  readEstimate = (nowMs) => {
    if (!this.#hasFreshProbe(nowMs)) {
      return null;
    }
    return {
      epoch: this.#generation,
      sampledNextTick: this.#probe.tick,
      estimatedNextTick: this.#probe.tick + (nowMs - this.#probe.sentAtMs - this.#probe.rttMs / 2) / this.#stepMs,
      ageMs: nowMs - this.#probe.receivedAtMs,
      rttMs: this.#probe.rttMs,
      jitterMs: this.#jitterMs
    };
  };
  /**
   * Inclusive caller limits. Estimate a room tick at input arrival from
   * midpoint + estimated uplink + RTT variation; one native tick of
   * default lead covers unknown phase. Never exceed the newest observed
   * host admission window. No fresh/safe target returns null, not a catch-up.
   * It is a scheduling hint, never proof of remote admission; the host
   * still applies its normal late/too-far checks.
   */
  resolveTick = ({ lowerTick, upperTick } = {}, nowMs) => {
    if (!this.#hasFreshProbe(nowMs) || !Number.isSafeInteger(lowerTick) || lowerTick < 0 || !Number.isSafeInteger(upperTick) || lowerTick > upperTick) {
      return null;
    }
    const ARRIVAL_TICKS = Math.floor((nowMs - this.#probe.sentAtMs + this.#jitterMs) / this.#stepMs);
    const TARGET = Math.max(lowerTick, this.#probe.tick + ARRIVAL_TICKS + this.#minLeadTicks);
    const MAX = Math.min(upperTick, this.#probe.tick + this.#reservationWindowTicks - 1);
    return Number.isSafeInteger(TARGET) && TARGET <= MAX ? TARGET : null;
  };
};

// modules/multiplayer/mesh-command-wire.js
var FORMAT = 1;
var HEADER_BYTES2 = 13;
var DIGEST_BYTES = 32;
var MAX_ROWS = 256;
var MAX_SEQUENCE_BYTES = 8;
var MAX_MANIFEST_BYTES = HEADER_BYTES2 + MAX_ROWS * (1 + MAX_SEQUENCE_BYTES) + DIGEST_BYTES;
var UINT32_MAX = 4294967295;
var MeshCommandWire = class _MeshCommandWire {
  static #uint(value, max) {
    if (!Number.isSafeInteger(value) || value < 0 || value > max) {
      throw new RangeError("Mesh command wire integer outside range");
    }
    return value;
  }
  static checkMeshPayloadBytes(payloadBytes) {
    if (!Number.isInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > 65535) {
      throw new RangeError("Mesh payloadBytes must fit a nonempty region command");
    }
  }
  static #assertPayload(payload, payloadBytes) {
    if (!(payload instanceof Uint8Array) || payload.length !== payloadBytes) {
      throw new TypeError("Mesh command payload length mismatch");
    }
  }
  static #varUintLength(value) {
    _MeshCommandWire.#uint(value, Number.MAX_SAFE_INTEGER);
    let bytes = 1;
    while (value >= 128) {
      value = Math.floor(value / 128);
      bytes += 1;
    }
    return bytes;
  }
  static #writeSequence(bytes, start, sequence) {
    while (sequence >= 128) {
      bytes[start++] = sequence % 128 + 128;
      sequence = Math.floor(sequence / 128);
    }
    bytes[start++] = sequence;
    return start;
  }
  static #readSequence(bytes, start) {
    let sequence = 0;
    let multiplier = 1;
    for (let at = start; at < Math.min(bytes.length, start + MAX_SEQUENCE_BYTES); at += 1) {
      const VALUE = bytes[at];
      sequence += (VALUE & 127) * multiplier;
      if (VALUE < 128) {
        _MeshCommandWire.#uint(sequence, Number.MAX_SAFE_INTEGER);
        if (at + 1 - start !== _MeshCommandWire.#varUintLength(sequence)) {
          throw new Error("Non-canonical mesh sequence");
        }
        return { sequence, end: at + 1 };
      }
      multiplier *= 128;
    }
    throw new Error("Incomplete mesh sequence");
  }
  static #checkRefs(rows) {
    if (!Array.isArray(rows) || rows.length > MAX_ROWS) {
      throw new RangeError("Mesh seal rows");
    }
    const SEEN = /* @__PURE__ */ new Set();
    for (const { playerIndex: PLAYER_INDEX, sequence: SEQUENCE } of rows) {
      _MeshCommandWire.#uint(PLAYER_INDEX, 255);
      _MeshCommandWire.#uint(SEQUENCE, Number.MAX_SAFE_INTEGER);
      const KEY = PLAYER_INDEX + ":" + SEQUENCE;
      if (SEEN.has(KEY)) {
        throw new Error("Duplicate mesh reference");
      }
      SEEN.add(KEY);
    }
  }
  static #envelope({ epoch, tick, rows }) {
    _MeshCommandWire.#uint(epoch, UINT32_MAX);
    _MeshCommandWire.#uint(tick, UINT32_MAX - 1);
    _MeshCommandWire.#checkRefs(rows);
    const ROWS_BYTES = rows.reduce((size, { sequence }) => size + 1 + _MeshCommandWire.#varUintLength(sequence), 0);
    const HEADER2 = new Uint8Array(HEADER_BYTES2 + ROWS_BYTES);
    const VIEW = new DataView(HEADER2.buffer);
    VIEW.setUint8(0, FORMAT);
    VIEW.setUint32(1, epoch);
    VIEW.setUint32(5, tick);
    VIEW.setUint16(9, rows.length);
    VIEW.setUint16(11, ROWS_BYTES);
    let at = HEADER_BYTES2;
    for (const { playerIndex: PLAYER_INDEX, sequence: SEQUENCE } of rows) {
      HEADER2[at++] = PLAYER_INDEX;
      at = _MeshCommandWire.#writeSequence(HEADER2, at, SEQUENCE);
    }
    return HEADER2;
  }
  static #readEnvelope(frame, epoch) {
    if (!(frame instanceof Uint8Array) || frame.length < HEADER_BYTES2) {
      throw new Error("Truncated mesh manifest");
    }
    const VIEW = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    if (VIEW.getUint8(0) !== FORMAT || VIEW.getUint32(1) !== epoch) {
      throw new Error("Mesh manifest version or epoch mismatch");
    }
    const TICK = _MeshCommandWire.#uint(VIEW.getUint32(5), UINT32_MAX - 1);
    const COUNT = _MeshCommandWire.#uint(VIEW.getUint16(9), MAX_ROWS);
    const END = HEADER_BYTES2 + VIEW.getUint16(11);
    if (frame.length !== END + (COUNT ? DIGEST_BYTES : 0)) {
      throw new Error("Incorrect mesh manifest size");
    }
    const HEADER2 = frame.subarray(0, END);
    let at = HEADER_BYTES2;
    const ROWS = [];
    for (let i = 0; i < COUNT; i += 1) {
      if (at >= END) {
        throw new Error("Incomplete mesh slot");
      }
      const PLAYER_INDEX = HEADER2[at++];
      const { sequence: SEQUENCE, end: NEXT } = _MeshCommandWire.#readSequence(HEADER2, at);
      ROWS.push({ playerIndex: PLAYER_INDEX, sequence: SEQUENCE });
      at = NEXT;
    }
    if (at !== END) {
      throw new Error("Trailing mesh references");
    }
    _MeshCommandWire.#checkRefs(ROWS);
    return { tick: TICK, rows: ROWS, header: HEADER2, digest: frame.subarray(END) };
  }
  static async #digestFor(header, payloads, payloadBytes) {
    if (payloads.length === 0) {
      return new Uint8Array();
    }
    const BYTES2 = new Uint8Array(header.length + payloads.length * payloadBytes);
    BYTES2.set(header);
    payloads.forEach((payload, i) => {
      _MeshCommandWire.#assertPayload(payload, payloadBytes);
      BYTES2.set(payload, header.length + i * payloadBytes);
    });
    return new Uint8Array(await crypto.subtle.digest("SHA-256", BYTES2));
  }
  static async encodeMeshCommandManifest({ epoch, tick, rows, payloadBytes }) {
    _MeshCommandWire.checkMeshPayloadBytes(payloadBytes);
    const HEADER2 = _MeshCommandWire.#envelope({ epoch, tick, rows });
    const DIGEST = await _MeshCommandWire.#digestFor(
      HEADER2,
      rows.map(({ payload }) => payload),
      payloadBytes
    );
    const FRAME = new Uint8Array(HEADER2.length + DIGEST.length);
    FRAME.set(HEADER2);
    FRAME.set(DIGEST, HEADER2.length);
    return FRAME;
  }
  static async reconstructMeshCommandManifest({ frame, epoch, getPayload, getExactPayloads, payloadBytes }) {
    _MeshCommandWire.checkMeshPayloadBytes(payloadBytes);
    const { tick: TICK, rows: ROWS, header: HEADER2, digest: DIGEST } = _MeshCommandWire.#readEnvelope(frame, epoch);
    const VERIFY = async (payloads2) => {
      if (!Array.isArray(payloads2) || payloads2.length !== ROWS.length || payloads2.some((payload) => !payload)) {
        return false;
      }
      const ACTUAL = await _MeshCommandWire.#digestFor(HEADER2, payloads2, payloadBytes);
      return ACTUAL.every((byte, i) => byte === DIGEST[i]);
    };
    let payloads = ROWS.map(({ playerIndex, sequence }) => getPayload(TICK, playerIndex, sequence));
    if (!await VERIFY(payloads)) {
      payloads = await getExactPayloads(TICK);
      if (!await VERIFY(payloads)) {
        throw new Error("Exact host manifest repair failed");
      }
    }
    return {
      tick: TICK,
      commands: ROWS.map((row, order) => ({
        tick: TICK,
        ...row,
        order,
        payload: payloads[order].slice()
      }))
    };
  }
};
var CHECK_MESH_PAYLOAD_BYTES = MeshCommandWire.checkMeshPayloadBytes;
var ENCODE_MESH_COMMAND_MANIFEST = MeshCommandWire.encodeMeshCommandManifest;
var RECONSTRUCT_MESH_COMMAND_MANIFEST = MeshCommandWire.reconstructMeshCommandManifest;

// modules/multiplayer/mesh-command-receiver.js
var MAX_PENDING = 512;
var MAX_WAITING_SEALS = 24;
var MAX_LOOKAHEAD_TICKS = 36;
var MeshCommandReceiver = class _MeshCommandReceiver {
  static #commandKey(tick, index, sequence) {
    return tick + ":" + index + ":" + sequence;
  }
  #epoch;
  #readBinding;
  #payloadBytes;
  #validCommand;
  #deliverProvisional;
  #deliverCanonical;
  #requestExact;
  #pending = /* @__PURE__ */ new Map();
  #queue = Promise.resolve();
  #queued = 0;
  #cursor;
  #closed = false;
  constructor({
    epoch,
    startTick,
    readBinding,
    deliverProvisional,
    deliverCanonical,
    requestExact,
    payloadBytes,
    validCommand
  }) {
    CHECK_MESH_PAYLOAD_BYTES(payloadBytes);
    this.#payloadBytes = payloadBytes;
    this.#validCommand = validCommand;
    if (typeof validCommand !== "function" || !Number.isSafeInteger(epoch) || epoch > 4294967295 || epoch < 0 || !Number.isSafeInteger(startTick) || startTick < 0 || typeof readBinding !== "function" || typeof deliverProvisional !== "function" || typeof deliverCanonical !== "function" || typeof requestExact !== "function") {
      throw new TypeError("Invalid mesh receiver adapter");
    }
    this.#epoch = epoch;
    this.#cursor = startTick;
    this.#readBinding = readBinding;
    this.#deliverProvisional = deliverProvisional;
    this.#deliverCanonical = deliverCanonical;
    this.#requestExact = requestExact;
  }
  direct(sender, { tick, sequence, payload } = {}) {
    if (this.#closed || !Number.isSafeInteger(tick) || tick < this.#cursor || tick - this.#cursor >= MAX_LOOKAHEAD_TICKS || !Number.isSafeInteger(sequence) || sequence < 0 || !(payload instanceof Uint8Array) || payload.length !== this.#payloadBytes || !this.#validCommand(payload)) {
      return false;
    }
    const BINDING = this.#readBinding(sender);
    if (!BINDING || BINDING.epoch !== this.#epoch || !Number.isInteger(BINDING.playerIndex) || BINDING.playerIndex < 0 || BINDING.playerIndex > 255 || !Number.isSafeInteger(BINDING.activeAt) || tick < BINDING.activeAt) {
      return false;
    }
    const { playerIndex: PLAYER_INDEX } = BINDING;
    const KEY = _MeshCommandReceiver.#commandKey(tick, PLAYER_INDEX, sequence);
    if (this.#pending.has(KEY) || this.#pending.size >= MAX_PENDING) {
      return false;
    }
    const ROW = { tick, playerIndex: PLAYER_INDEX, sequence, payload: Uint8Array.from(payload) };
    this.#pending.set(KEY, ROW);
    this.#deliverProvisional({ ...ROW, payload: ROW.payload.slice() });
    return true;
  }
  seal(frame) {
    if (this.#closed) {
      return Promise.resolve(false);
    }
    if (!(frame instanceof Uint8Array) || frame.length > MAX_MANIFEST_BYTES || this.#queued >= MAX_WAITING_SEALS) {
      this.close();
      return Promise.reject(new Error("Mesh seal receiver capacity or frame error"));
    }
    const MESSAGE = Uint8Array.from(frame);
    this.#queued++;
    this.#queue = this.#queue.then(async () => {
      if (this.#closed) {
        return false;
      }
      const { tick: TICK, commands: COMMANDS } = await RECONSTRUCT_MESH_COMMAND_MANIFEST({
        frame: MESSAGE,
        payloadBytes: this.#payloadBytes,
        epoch: this.#epoch,
        getPayload: (at, playerIndex, sequence) => this.#pending.get(_MeshCommandReceiver.#commandKey(at, playerIndex, sequence))?.payload,
        getExactPayloads: (at) => {
          if (at !== this.#cursor || this.#closed) {
            throw new Error("Unexpected mesh seal boundary");
          }
          return this.#requestExact(at);
        }
      });
      if (this.#closed) {
        return false;
      }
      if (TICK !== this.#cursor) {
        throw new Error("Noncontiguous mesh seal");
      }
      if (COMMANDS.length) {
        this.#deliverCanonical(ENCODE_REGION_COMMANDS(this.#epoch, COMMANDS));
      }
      this.#deliverCanonical(ENCODE_REGION_COMMAND_SEAL(this.#epoch, TICK, TICK + 1, COMMANDS.length));
      this.#cursor++;
      for (const [KEY, ROW] of this.#pending) {
        if (ROW.tick <= TICK) {
          this.#pending.delete(KEY);
        }
      }
      return true;
    }).catch((error) => {
      this.close();
      throw error;
    }).finally(() => {
      this.#queued--;
    });
    return this.#queue;
  }
  close() {
    this.#closed = true;
    this.#pending.clear();
  }
};

// modules/multiplayer/mesh-host-command-port.js
var MAX_REPAIR_HISTORY = 24;
var MAX_OUTGOING = 24;
var MESH_CANONICAL_TAG = 251;
var MeshHostCommandPort = class _MeshHostCommandPort {
  static #tagged(bytes) {
    const FRAME = new Uint8Array(bytes.length + 1);
    FRAME[0] = MESH_CANONICAL_TAG;
    FRAME.set(bytes, 1);
    return FRAME;
  }
  #sessions = /* @__PURE__ */ new Map();
  #journal = /* @__PURE__ */ new Map();
  #serial = Promise.resolve();
  #generation = 0;
  #onSeat;
  #local;
  #payloadBytes;
  #sendLocal;
  #prefix;
  #connectionOf;
  constructor({ onSeat = () => {
  }, payloadBytes, sendLocal, messagePrefix, connectionOf } = {}) {
    CHECK_MESH_PAYLOAD_BYTES(payloadBytes);
    if (typeof sendLocal !== "function" || typeof messagePrefix !== "string" || !messagePrefix || typeof connectionOf !== "function" || typeof onSeat !== "function") {
      throw new TypeError("Invalid mesh host adapter");
    }
    this.#payloadBytes = payloadBytes;
    this.#sendLocal = sendLocal;
    this.#prefix = messagePrefix;
    this.#connectionOf = connectionOf;
    this.#onSeat = onSeat;
  }
  startLocal(peer) {
    this.#local = peer;
  }
  startGuest(peer, group, boundary, send) {
    const SOCKET = peer.socket;
    if (!SOCKET || !Number.isSafeInteger(boundary) || this.#sessions.has(SOCKET)) {
      return;
    }
    this.#sessions.set(SOCKET, {
      boundary,
      epoch: group.epoch,
      lastRepair: boundary - 1,
      queued: 0
    });
    if (!send({ type: this.#prefix + "-stream", groupId: group.id, epoch: group.epoch, boundary })) {
      SOCKET.close(1012, "Mesh stream unavailable");
    }
  }
  acceptProvisional(command, epoch) {
    this.localAccepted(command, epoch);
    return true;
  }
  checkpointProvisional() {
    return [];
  }
  localAccepted(command, epoch) {
    if (!this.#local?.socket) {
      return;
    }
    this.#sendLocal(this.#local, {
      type: this.#prefix + "-local-provisional",
      epoch,
      ...command,
      payload: [...command.payload]
    });
  }
  pong(at, host) {
    return {
      type: "pong",
      at,
      ...host ? {
        authority: {
          epoch: host.group.epoch,
          tick: host.nextTick
        }
      } : {}
    };
  }
  seatActivated(peer, info) {
    this.#onSeat(peer.socket, {
      ...info,
      playerId: peer.id,
      activeAt: peer.activation,
      connection: this.#connectionOf(peer)
    });
  }
  seal({ group, canonical: packet, playerIndex }) {
    const { epoch: EPOCH } = group;
    const TICK = packet.fromTick;
    const ROWS = packet.commands.map(({ playerId, sequence, payload }) => ({
      playerIndex: playerIndex(playerId),
      sequence,
      payload: payload.slice()
    }));
    this.#journal.set(TICK, { epoch: EPOCH, rows: ROWS });
    while (this.#journal.size > MAX_REPAIR_HISTORY) {
      this.#journal.delete(this.#journal.keys().next().value);
    }
    const G = this.#generation;
    const OUTGOING = [];
    this.#serial = this.#serial.then(async () => {
      if (G !== this.#generation || !OUTGOING.length) {
        return;
      }
      const BYTES2 = _MeshHostCommandPort.#tagged(
        await ENCODE_MESH_COMMAND_MANIFEST({
          epoch: EPOCH,
          tick: TICK,
          rows: ROWS,
          payloadBytes: this.#payloadBytes
        })
      );
      if (G !== this.#generation) {
        return;
      }
      for (const { socket: SOCKET, stream: STREAM, send: SEND } of OUTGOING) {
        if (this.#sessions.get(SOCKET) !== STREAM) {
          continue;
        }
        STREAM.queued--;
        if (!SEND(BYTES2)) {
          SOCKET.close(1012, "Mesh manifest unavailable");
        }
      }
    }).catch(() => {
      for (const { socket: SOCKET, stream: STREAM } of OUTGOING) {
        if (this.#sessions.get(SOCKET) === STREAM) {
          SOCKET.close(1012, "Mesh manifest invalid");
        }
      }
    });
    return (peer, send) => {
      if (peer === this.#local) {
        const EXACT = ROWS.map((row, order) => ({ tick: TICK, ...row, order }));
        if (!EXACT.length || send(ENCODE_REGION_COMMANDS(EPOCH, EXACT))) {
          send(ENCODE_REGION_COMMAND_SEAL(EPOCH, TICK, TICK + 1, EXACT.length));
        }
        return true;
      }
      const { socket: SOCKET } = peer;
      const STREAM = this.#sessions.get(SOCKET);
      if (STREAM?.epoch !== EPOCH || TICK < STREAM.boundary) {
        return false;
      }
      if (STREAM.queued >= MAX_OUTGOING) {
        SOCKET.close(1012, "Mesh transport backlog");
      } else {
        STREAM.queued++;
        OUTGOING.push({ socket: SOCKET, stream: STREAM, send });
      }
      return true;
    };
  }
  receive(peer, request, send) {
    if (request?.type !== this.#prefix + "-repair") {
      return false;
    }
    const STREAM = this.#sessions.get(peer.socket);
    const STORED = this.#journal.get(request.tick);
    if (!STREAM || !Number.isSafeInteger(request.tick) || request.epoch !== STREAM.epoch || STORED?.epoch !== STREAM.epoch || request.tick <= STREAM.lastRepair || request.tick < STREAM.boundary) {
      return true;
    }
    STREAM.lastRepair = request.tick;
    send({
      type: this.#prefix + "-exact",
      epoch: STREAM.epoch,
      tick: request.tick,
      payloads: STORED.rows.map(({ payload }) => [...payload])
    });
    return true;
  }
  detach(socket) {
    this.#sessions.delete(socket);
    if (this.#local?.socket === socket) {
      this.#local = null;
    }
  }
  reset() {
    this.#generation++;
    this.#local = null;
    this.#sessions.clear();
    this.#journal.clear();
    this.#serial = Promise.resolve();
  }
};
function createMeshHostCommandPort(options) {
  return new MeshHostCommandPort(options);
}

// modules/multiplayer/index.js
var MultiplayerController = class _MultiplayerController {
  static #number(value, label, min, max) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(`${label} must be between ${min} and ${max}`);
    }
    return value;
  }
  static #integer(value, label, min, max) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`${label} must be an integer`);
    }
    return _MultiplayerController.#number(value, label, min, max);
  }
  #settings;
  #now;
  #peerSessions = /* @__PURE__ */ new WeakSet();
  #starRollbackReplicas = /* @__PURE__ */ new WeakSet();
  #status = null;
  #badge = null;
  #badgeRoot = null;
  #badgeSession = null;
  #badgePhase = null;
  #badgeAt = -Infinity;
  #headroomAt = -Infinity;
  #needAt = null;
  #needEpoch = null;
  constructor({
    protocol,
    tickRate,
    profile = "interpolated",
    topology = "star-command",
    capacity,
    lockstep = {},
    rollback = null,
    inputLimits = {},
    playout = {},
    presentation = {},
    diagnostics = {},
    now = () => performance.now()
  } = {}) {
    if (typeof protocol !== "string" || protocol.trim() !== protocol || !protocol || typeof now !== "function") {
      throw new TypeError("A nonempty protocol and monotonic clock are required");
    }
    const TICK_MS = 1e3 / _MultiplayerController.#integer(tickRate, "tickRate", 1, 240);
    if (profile !== "interpolated" && profile !== "discrete") {
      throw new RangeError("Unknown multiplayer profile");
    }
    if (topology !== "star-command" && topology !== "peer-lockstep") {
      throw new RangeError("Unknown multiplayer topology");
    }
    if (profile === "discrete" && (Object.keys(presentation).length || playout.maxSteps !== void 0 || playout.budgetMs !== void 0) || profile !== "discrete" && (playout.reserveTicks !== void 0 || playout.maxReserveTicks !== void 0) || topology === "peer-lockstep" && (Object.keys(inputLimits).length || Object.keys(playout).length) || topology === "star-command" && Object.keys(lockstep).length) {
      throw new RangeError("Options do not match the multiplayer topology or profile");
    }
    const MAX_BUFFERED = _MultiplayerController.#integer(
      inputLimits.maxBufferedTicks ?? 120,
      "maxBufferedTicks",
      1,
      65536
    );
    if (rollback !== null && (topology !== "star-command" || typeof rollback !== "object" || Array.isArray(rollback) || Object.keys(rollback).some(
      (key) => ![
        "windowTicks",
        "maxHistoryBytes",
        "maxGraphHistoryBytes",
        "confirmedSnapshotIntervalTicks",
        "checksumIntervalTicks",
        "reservationLeadTicks",
        "primeHeadroomTicks"
      ].includes(key)
    ))) {
      throw new TypeError("Invalid star rollback settings");
    }
    const RESERVATION_WINDOW = _MultiplayerController.#integer(
      inputLimits.reservationWindowTicks ?? 0,
      "reservationWindowTicks",
      0,
      Math.min(32, MAX_BUFFERED)
    );
    const ROLLBACK_WINDOW = rollback === null ? 0 : _MultiplayerController.#integer(
      rollback.windowTicks ?? Math.min(3, MAX_BUFFERED),
      "rollback windowTicks",
      1,
      Math.min(32, MAX_BUFFERED)
    );
    if (!RESERVATION_WINDOW && (rollback?.reservationLeadTicks !== void 0 || rollback?.primeHeadroomTicks !== void 0)) {
      throw new RangeError("Reservation lead requires a reservation window");
    }
    const MAX_LEAD = Math.max(0, Math.min(RESERVATION_WINDOW - 1, ROLLBACK_WINDOW - 1));
    const RESERVATION_LEAD = RESERVATION_WINDOW && rollback ? _MultiplayerController.#integer(
      rollback.reservationLeadTicks ?? Math.min(1, MAX_LEAD),
      "reservationLeadTicks",
      0,
      MAX_LEAD
    ) : 0;
    const PRIME_HEADROOM = _MultiplayerController.#integer(
      rollback?.primeHeadroomTicks ?? 0,
      "primeHeadroomTicks",
      0,
      MAX_LEAD
    );
    const MAX_HISTORY_BYTES = rollback === null ? 0 : _MultiplayerController.#integer(
      rollback.maxHistoryBytes ?? 64 * 1024 * 1024,
      "rollback maxHistoryBytes",
      1,
      64 * 1024 * 1024
    );
    const MAX_GRAPH_HISTORY_BYTES = rollback?.maxGraphHistoryBytes === void 0 ? void 0 : _MultiplayerController.#integer(
      rollback.maxGraphHistoryBytes,
      "rollback maxGraphHistoryBytes",
      1,
      512 * 1024 * 1024
    );
    const INTERVAL = rollback?.confirmedSnapshotIntervalTicks === void 0 ? Math.min(DEFAULT_CONFIRMED_INTERVAL, MAX_BUFFERED) : _MultiplayerController.#integer(
      rollback.confirmedSnapshotIntervalTicks,
      "rollback confirmedSnapshotIntervalTicks",
      1,
      MAX_BUFFERED
    );
    const CHECKSUM = rollback?.checksumIntervalTicks;
    if (CHECKSUM !== void 0 && (!Number.isSafeInteger(CHECKSUM) || CHECKSUM < INTERVAL || CHECKSUM % INTERVAL !== 0)) {
      throw new RangeError(
        "rollback checksumIntervalTicks must be a positive multiple of confirmedSnapshotIntervalTicks"
      );
    }
    if (PRIME_HEADROOM > 0 && PRIME_HEADROOM < RESERVATION_LEAD) {
      throw new RangeError("Prediction headroom must cover the reservation lead");
    }
    const MAX_STEPS = _MultiplayerController.#integer(
      playout.maxSteps ?? Math.min(4, MAX_BUFFERED),
      "maxSteps",
      1,
      MAX_BUFFERED
    );
    const MAX_RESERVE = MAX_BUFFERED - 1;
    const RESERVE = _MultiplayerController.#integer(
      playout.reserveTicks ?? Math.min(1, MAX_RESERVE),
      "reserveTicks",
      0,
      MAX_RESERVE
    );
    const CAP = _MultiplayerController.#integer(
      playout.maxReserveTicks ?? Math.max(RESERVE, Math.min(3, MAX_RESERVE)),
      "maxReserveTicks",
      RESERVE,
      MAX_RESERVE
    );
    const BASE = _MultiplayerController.#number(
      presentation.delayMs ?? TICK_MS,
      "delayMs",
      TICK_MS / 16,
      TICK_MS * 16
    );
    const UPPER = _MultiplayerController.#number(
      presentation.adaptiveMaxDelayMs ?? Math.max(BASE, TICK_MS * 2.5),
      "adaptiveMaxDelayMs",
      BASE,
      TICK_MS * 16
    );
    const SAMPLE_MS = _MultiplayerController.#integer(diagnostics.sampleMs ?? 1e3, "sampleMs", 250, 6e4);
    const PROBE_MS = _MultiplayerController.#integer(diagnostics.probeMs ?? 5e3, "probeMs", 250, 6e4);
    const PEER = topology === "peer-lockstep";
    const BASE_INPUT_DELAY_MS = _MultiplayerController.#number(
      lockstep.baseInputDelayMs ?? 100,
      "baseInputDelayMs",
      0,
      1e4
    );
    const MAX_INPUT_DELAY_MS = _MultiplayerController.#number(
      lockstep.maxInputDelayMs ?? Math.max(300, BASE_INPUT_DELAY_MS),
      "maxInputDelayMs",
      BASE_INPUT_DELAY_MS,
      1e4
    );
    const BASE_INPUT_TICKS = Math.ceil(BASE_INPUT_DELAY_MS * tickRate / 1e3);
    const MAX_INPUT_TICKS = Math.max(BASE_INPUT_TICKS, Math.floor(MAX_INPUT_DELAY_MS * tickRate / 1e3));
    this.#settings = Object.freeze({
      protocol,
      tickRate,
      tickMs: TICK_MS,
      profile,
      topology,
      capacity: _MultiplayerController.#integer(
        capacity ?? (PEER ? 2 : 8),
        "capacity",
        PEER ? 2 : 1,
        PEER ? 2 : 256
      ),
      inputLimits: Object.freeze({
        ...inputLimits,
        maxBufferedTicks: MAX_BUFFERED,
        ...RESERVATION_WINDOW ? { reservationWindowTicks: RESERVATION_WINDOW } : {},
        inputDelayTicks: _MultiplayerController.#integer(
          inputLimits.inputDelayTicks ?? 0,
          "inputDelayTicks",
          0,
          MAX_BUFFERED - 1
        )
      }),
      playout: Object.freeze(
        PEER ? { mode: "lockstep" } : profile === "interpolated" ? {
          mode: "immediate",
          maxSteps: MAX_STEPS,
          budgetMs: _MultiplayerController.#number(playout.budgetMs ?? 8, "budgetMs", 0, 1e3)
        } : { mode: "buffered", tickMs: TICK_MS, reserveTicks: RESERVE, maxReserveTicks: CAP }
      ),
      rollback: rollback === null ? null : Object.freeze({
        windowTicks: ROLLBACK_WINDOW,
        ...RESERVATION_WINDOW ? { reservationLeadTicks: RESERVATION_LEAD } : {},
        primeHeadroomTicks: PRIME_HEADROOM,
        maxHistoryBytes: MAX_HISTORY_BYTES,
        confirmedSnapshotIntervalTicks: INTERVAL,
        ...CHECKSUM === void 0 ? {} : { checksumIntervalTicks: CHECKSUM },
        ...MAX_GRAPH_HISTORY_BYTES === void 0 ? {} : { maxGraphHistoryBytes: MAX_GRAPH_HISTORY_BYTES }
      }),
      lockstep: PEER ? Object.freeze({
        ...PROFILES.rts,
        mode: "lockstep",
        rollbackWindowTicks: 0,
        tickRate,
        minInputDelayTicks: BASE_INPUT_TICKS,
        baseInputDelayTicks: BASE_INPUT_TICKS,
        maxInputDelayTicks: MAX_INPUT_TICKS,
        maxCatchupSteps: _MultiplayerController.#integer(
          lockstep.maxCatchupSteps ?? 3,
          "maxCatchupSteps",
          1,
          32
        ),
        maxCommandBytes: _MultiplayerController.#integer(
          lockstep.maxCommandBytes ?? PROFILES.rts.maxCommandBytes,
          "maxCommandBytes",
          1,
          15360
        ),
        maxSnapshotBytes: _MultiplayerController.#integer(
          lockstep.maxSnapshotBytes ?? PROFILES.rts.maxSnapshotBytes,
          "maxSnapshotBytes",
          1,
          64 * 1024 * 1024
        )
      }) : null,
      peerLoop: PEER ? Object.freeze({
        budgetMs: _MultiplayerController.#number(lockstep.frameBudgetMs ?? 12, "frameBudgetMs", 0, 1e3),
        maxBacklogTicks: Math.max(
          1,
          Math.ceil(
            _MultiplayerController.#number(
              lockstep.maxBacklogMs ?? 3e3,
              "maxBacklogMs",
              TICK_MS,
              6e4
            ) / TICK_MS
          )
        )
      }) : null,
      presentation: profile === "interpolated" ? Object.freeze({ stepMs: TICK_MS, clock: "bounded", delayMs: BASE, adaptiveMaxDelayMs: UPPER }) : null,
      diagnostics: Object.freeze({
        sampleMs: SAMPLE_MS,
        probeMs: PROBE_MS,
        serverFreshMs: _MultiplayerController.#integer(
          diagnostics.serverFreshMs ?? Math.max(SAMPLE_MS, PROBE_MS + 1500),
          "serverFreshMs",
          SAMPLE_MS,
          12e4
        ),
        headroomRefreshMs: _MultiplayerController.#integer(
          diagnostics.headroomRefreshMs ?? 125,
          "headroomRefreshMs",
          16,
          1e3
        )
      })
    });
    this.#now = now;
  }
  get settings() {
    return this.#settings;
  }
  createHost({ group, tick } = {}) {
    this.#requireTopology("star-command");
    return CREATE_REGION_INPUT_HOST({ group, tick, options: this.#settings.inputLimits });
  }
  createReplica({ group, tick, step, admissions, allowPartialFirstBatch } = {}) {
    this.#requireTopology("star-command");
    const POLICY = this.#settings.playout;
    const PLAYOUT = POLICY.mode === "immediate" ? { mode: POLICY.mode, maxSteps: POLICY.maxSteps } : POLICY;
    return CREATE_REGION_INPUT_REPLICA({
      group,
      tick,
      step,
      admissions,
      allowPartialFirstBatch,
      options: this.#settings.inputLimits,
      playout: PLAYOUT
    });
  }
  /**
   * Opt into bounded full-world prediction, leaving the host and wire contract unchanged.
   * The adapter provides step plus exactly one snapshot form: save/load bytes, or
   * saveGraph/loadGraph graphs (with optional estimateGraphBytes/exportConfirmed).
   * rollback.maxHistoryBytes (default and cap 64 MiB) budgets retained byte
   * snapshots; graph estimates use rollback.maxGraphHistoryBytes (cap 512 MiB,
   * defaults to maxHistoryBytes), which a byte adapter must not set.
   * Normal advances save on absolute multiples of confirmedSnapshotIntervalTicks
   * (default min(3, maxBufferedTicks)). Matching predictions promote in place.
   * A real correction may repair one confirmed checkpoint, preferring multiples
   * of checksumIntervalTicks when configured. Never save the speculative replay.
   * Keep membership from rollbackBaseTick. Send input from saveConfirmed().tick;
   * missing checkpoints can leave this more than N-1 ticks behind.
   * Reservation receipts may be delivered synchronously inside a submit's send;
   * rejectReservation queues them while the replica is busy instead of throwing.
   */
  createRollbackReplica({
    group,
    tick,
    admissions,
    allowPartialFirstBatch,
    localPlayerId,
    adapter,
    pollAcceptedCommands,
    resolveReservationTick,
    resolvePredictionTarget,
    onEvent,
    onConfirmed
  } = {}) {
    this.#requireTopology("star-command");
    const POLICY = this.#settings.rollback;
    if (!POLICY) {
      throw new Error("Configure rollback on this MultiplayerController to create a rollback replica");
    }
    VALIDATE_STAR_ROLLBACK_ADAPTER(adapter);
    const REPLICA = new StarRollbackReplica({
      region: {
        group,
        tick,
        admissions,
        allowPartialFirstBatch,
        options: this.#settings.inputLimits
      },
      localPlayerId,
      adapter,
      pollAcceptedCommands,
      resolveReservationTick,
      resolvePredictionTarget,
      onEvent,
      onConfirmed,
      tickMs: this.#settings.tickMs,
      ...POLICY
    });
    this.#starRollbackReplicas.add(REPLICA);
    return REPLICA;
  }
  #requireTopology(topology) {
    if (this.#settings.topology !== topology) {
      throw new Error(`Method requires topology: ${topology}`);
    }
  }
  createPeerSession({ localPlayerId, sessionId, seed, inputSize, adapter, link, clock, onEvent } = {}) {
    this.#requireTopology("peer-lockstep");
    if (localPlayerId !== "host" && localPlayerId !== "guest") {
      throw new RangeError("A two-peer lockstep player is host or guest");
    }
    const SESSION = CREATE_SESSION({
      players: ["host", "guest"],
      localPlayerId,
      authorityPlayerId: "host",
      sessionId,
      simulationVersion: this.#settings.protocol,
      seed,
      inputSize,
      adapter,
      profile: this.#settings.lockstep,
      clock: clock ?? this.#now,
      onEvent
    });
    if (link) {
      try {
        SESSION.attachTransport(localPlayerId === "host" ? "guest" : "host", link);
      } catch (error) {
        SESSION.close();
        throw error;
      }
    }
    this.#peerSessions.add(SESSION);
    return SESSION;
  }
  createPeerLoop({ session, beforeFrame, canAdvance, onAdvance, ...callbacks } = {}) {
    this.#requireTopology("peer-lockstep");
    if (!this.#peerSessions.has(session)) {
      throw new Error("Peer loop requires a session from this controller");
    }
    const POLICY = this.#settings.peerLoop;
    let frameStart = 0;
    let advanced = false;
    return createLoop({
      ...callbacks,
      session,
      backlogPolicy: "defer",
      maxBacklogTicks: POLICY.maxBacklogTicks,
      beforeFrame: (now) => {
        frameStart = this.#now();
        advanced = false;
        beforeFrame?.(now);
      },
      canAdvance: () => (!advanced || this.#now() - frameStart < POLICY.budgetMs) && (canAdvance?.() ?? true),
      onAdvance: (result, submission, tickTimeMs) => {
        advanced ||= result.status === "advanced";
        onAdvance?.(result, submission, tickTimeMs);
      }
    });
  }
  createPresentation() {
    return this.#settings.presentation ? new PresentationRuntime(this.#settings.presentation) : null;
  }
  connectionPhase(connection, hidden = false) {
    if (hidden || connection?.returning || connection?.transitioning || connection?.recovering) {
      return "syncing";
    }
    return connection?.connected ? "playing" : "connecting";
  }
  capturePresentation(view, packet, now, connection, { hidden = false } = {}) {
    const RECEIVED = connection?.lastTickReceivedAt;
    view.capture(
      packet,
      now,
      this.connectionPhase(connection, hidden) === "playing" && connection.confirmedBacklog === 0 && Number.isFinite(RECEIVED) ? RECEIVED : null
    );
  }
  readPresentation(view, now, connection, { hidden = false } = {}) {
    return view.frame(now, {
      waitingForTick: this.connectionPhase(connection, hidden) === "playing" ? connection.confirmedBacklog === 0 : void 0
    });
  }
  /**
   * Interpolated games can supply an adapter which advances exactly one confirmed tick
   * (including their own transition hooks). Discrete games use the replica's buffered clock.
   * The first tick is allowed even if it could be expensive; a started tick is never preempted.
   */
  advanceFrame({ now, replica, readyTicks, advance, onApplied, hidden = false, recovering = false } = {}) {
    this.#requireTopology("star-command");
    if (replica instanceof StarRollbackReplica) {
      if (!this.#starRollbackReplicas.has(replica) || advance || readyTicks !== void 0) {
        throw new Error("Use the owning controller and native region input with star rollback");
      }
      if (hidden) {
        if (replica.resetPrediction()) {
          onApplied?.(now);
        }
        return 0;
      }
      const PLAYOUT2 = this.#settings.playout;
      const RESULT = replica.advanceFrame(now, {
        nowMs: this.#now,
        maxSteps: PLAYOUT2.maxSteps ?? Math.min(4, this.#settings.inputLimits.maxBufferedTicks),
        budgetMs: PLAYOUT2.budgetMs ?? 8,
        recovering
      });
      if (RESULT.changed) {
        onApplied?.(now);
      }
      return RESULT.count;
    }
    if (hidden) {
      return 0;
    }
    const PLAYOUT = this.#settings.playout;
    if (PLAYOUT.mode === "buffered") {
      const COUNT = replica.advanceFrame(now);
      if (COUNT) {
        onApplied?.(now);
      }
      return COUNT;
    }
    const READY = readyTicks ?? (replica ? replica.sealedThrough - replica.tick : 0);
    const LIMIT = recovering ? PLAYOUT.maxSteps : Math.min(PLAYOUT.maxSteps, Math.max(0, READY));
    if (!LIMIT) {
      return 0;
    }
    let count = 0;
    const START = this.#now();
    while (count < LIMIT && (count === 0 || this.#now() - START < PLAYOUT.budgetMs)) {
      if (!(advance ? advance() : replica.advance(replica.sealedThrough, 1))) {
        break;
      }
      count++;
      onApplied?.(now);
    }
    return count;
  }
  mountBadge(root, options) {
    this.#badge?.dispose();
    this.#badgeRoot = root;
    this.#badge = mountMultiplayerStatusBadge(root, options);
    this.#status = new MultiplayerStatus({
      tickMs: this.#settings.tickMs,
      sampleMs: this.#settings.diagnostics.sampleMs,
      serverFreshMs: this.#settings.diagnostics.serverFreshMs
    });
    this.#badgeSession = null;
    this.resetDiagnostics();
  }
  resetDiagnostics() {
    this.#status?.reset();
    this.#badgePhase = null;
    this.#badgeAt = this.#headroomAt = -Infinity;
    this.#needAt = this.#needEpoch = null;
    this.#badge?.updateHeadroom(null);
  }
  updateBadge({ now, connection, visible, hidden = false, locale, metrics } = {}) {
    if (!this.#badge) {
      return;
    }
    this.#badgeRoot.hidden = !visible;
    if (!visible) {
      if (this.#badgeSession) {
        this.#badgeSession = null;
        this.resetDiagnostics();
        this.#badge.close();
      }
      return;
    }
    if (this.#badgeSession !== connection) {
      this.#badgeSession = connection;
      this.resetDiagnostics();
    }
    const PHASE = this.connectionPhase(connection, hidden);
    if (PHASE !== "playing") {
      this.#needAt = this.#needEpoch = null;
    }
    if (this.#badgePhase === PHASE && now - this.#badgeAt < this.#status.sampleMs) {
      return;
    }
    this.#badgePhase = PHASE;
    this.#badgeAt = now;
    const DATA = metrics?.() ?? connection?.badgeMetrics?.();
    this.#badge.update(
      this.#status.sample(now, {
        ...DATA,
        phase: PHASE,
        interpolated: this.#settings.profile === "interpolated",
        needsTickAtMs: this.#needEpoch === DATA?.epoch ? this.#needAt : null
      }),
      locale
    );
  }
  noteRendered({ now, frame, replica, appliedTick, elapsedMs, connection, hidden = false } = {}) {
    if (!this.#status || hidden || !Number.isSafeInteger(appliedTick)) {
      return;
    }
    const INTERPOLATED = this.#settings.profile === "interpolated";
    if (INTERPOLATED && (!frame || !Number.isFinite(frame.timeMs) || !Number.isFinite(elapsedMs))) {
      return;
    }
    const DISPLAYED = INTERPOLATED ? appliedTick - (elapsedMs - frame.timeMs) / this.#settings.tickMs : appliedTick;
    this.#status.frame(now, DISPLAYED, appliedTick, INTERPOLATED);
    const DEADLINE = INTERPOLATED ? frame.nextTickNeededAtMs : replica?.playoutStatus?.needsTickAtMs;
    this.#needAt = this.#badgePhase === "playing" ? DEADLINE ?? null : null;
    this.#needEpoch = this.#needAt === null ? null : connection?.epoch ?? replica?.group?.epoch;
    if (now - this.#headroomAt >= this.#settings.diagnostics.headroomRefreshMs) {
      this.#headroomAt = now;
      const PENDING = connection?.confirmedBacklog ?? (replica ? replica.sealedThrough - replica.tick : 0);
      this.#badge.updateHeadroom(MEASURE_TICK_HEADROOM(now, this.#needAt, PENDING));
    }
  }
  disposeBadge() {
    this.#badge?.dispose();
    this.#badge = this.#badgeRoot = this.#status = this.#badgeSession = null;
    this.resetDiagnostics();
  }
};
export {
  ActorRegistry,
  CorrectionOffset,
  MESH_CANONICAL_TAG,
  MeshCommandReceiver,
  MultiplayerController,
  PresentationRuntime,
  REGION_COMMAND_FRAME,
  REGION_SEAL_FRAME,
  REGION_SYNC_VERSION,
  REGION_WIDE_COMMAND_FRAME,
  RegionInputContinuityError,
  RegionInputHost,
  RegionInputReplica,
  RenderObject,
  SpritePose,
  TransformPose,
  createAuthorityTickClock,
  createCheckpointCatchUp,
  createDesyncVote,
  createMeshHostCommandPort,
  createMultiplayerInputBridge,
  createRegionBatchJournal,
  createRegionCommandDispatcher,
  createRegionCommandInbox,
  createRegionInputClient,
  CREATE_REGION_INPUT_HOST as createRegionInputHost,
  createRegionInputRelay,
  CREATE_REGION_INPUT_REPLICA as createRegionInputReplica,
  createRegionTransition,
  createSingleRegionRecovery,
  ENCODE_MESH_COMMAND_MANIFEST as encodeMeshCommandManifest,
  ENCODE_REGION_COMMAND_SEAL as encodeRegionCommandSeal,
  ENCODE_REGION_COMMANDS as encodeRegionCommands,
  GET_REGION_CATCH_UP_PROGRESS as getRegionCatchUpProgress,
  RECONSTRUCT_MESH_COMMAND_MANIFEST as reconstructMeshCommandManifest
};
