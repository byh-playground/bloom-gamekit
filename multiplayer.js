// modules/interpolation/intervals.js
function bufferInterval(track, old, {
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
    commitInterval(track, old, continuous, Math.ceil(delayMs / stepMs) + 2);
  }
  return START;
}
function commitInterval(track, old, continuous, historyLimit) {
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
function intervalAt(track, at) {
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
function retainRemoved(next, previous, { origin, timeMs, nowMs, delayMs }) {
  if (!delayMs) {
    return;
  }
  for (const [ID2, OLD] of previous) {
    if (!next.has(ID2)) {
      const REMOVED_AT = Number.isFinite(OLD.removedAt) ? OLD.removedAt : origin + timeMs;
      if (nowMs - delayMs < REMOVED_AT) {
        next.set(ID2, {
          ...OLD,
          removedAt: REMOVED_AT
        });
      }
    }
  }
}

// modules/interpolation/schema.js
function finite(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be finite`);
  }
  return value;
}
function displayClock(current, nowMs) {
  return Math.max(current, finite(nowMs, "nowMs"));
}
function ordinal(value, label) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a nonnegative safe integer`);
  }
  return value;
}

// modules/interpolation/tracks.js
var TAU = Math.PI * 2;
function wrap(angle) {
  const VALUE = angle % TAU;
  const POSITIVE = VALUE < 0 ? VALUE + TAU : VALUE;
  return POSITIVE >= TAU || POSITIVE === 0 ? 0 : POSITIVE;
}
function evaluate(kind, from, to, alpha) {
  if (kind === "discrete") {
    return to;
  }
  if (alpha === 1) {
    return kind === "angle" ? wrap(to) : to;
  }
  if (alpha === 0) {
    return kind === "angle" ? wrap(from) : from;
  }
  if (kind === "angle") {
    const START = wrap(from);
    let delta = wrap(to) - START;
    if (Math.abs(Math.abs(delta) - Math.PI) <= Number.EPSILON * TAU) {
      delta = -Math.PI;
    } else if (delta > Math.PI) {
      delta -= TAU;
    } else if (delta < -Math.PI) {
      delta += TAU;
    }
    return wrap(START + delta * alpha);
  }
  return Math.sign(from) === Math.sign(to) ? from + (to - from) * alpha : from * (1 - alpha) + to * alpha;
}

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
    if (finite(durationMs, "durationMs") <= 0) {
      throw new RangeError("durationMs must be positive");
    }
    this.#durationMs = durationMs;
  }
  /** Start from the last presented value at the renderer's monotonic time. */
  correct(previousDisplayed, correctedTarget, nowMs) {
    const NOW = displayClock(this.#nowMs, nowMs);
    const OFFSET = finite(previousDisplayed, "previousDisplayed") - finite(correctedTarget, "correctedTarget");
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
    finite(currentTarget, "currentTarget");
    this.#nowMs = displayClock(this.#nowMs, nowMs);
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
function pathPlan(declaration, indices) {
  if (!declaration) {
    return null;
  }
  const X = indices.get(declaration.x), Y = indices.get(declaration.y), DURATION_MS = finite(declaration.durationMs, "renderPath.durationMs");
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
function capturePath(plan, old, from, target, startMs, timeMs, points, reset, delayMs, stepMs) {
  if (!plan) {
    return null;
  }
  const PATH = reset ? [] : (old ?? []).slice();
  const ADD = (timeMs2, x, y) => {
    finite(timeMs2, "path timeMs");
    finite(x, "path x");
    finite(y, "path y");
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
function pointAt(path, timeMs, out) {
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
function samplePath(path, timeMs, durationMs, out) {
  let count = 0;
  const WRITE = (point) => {
    const ITEM = out[count] ?? (out[count] = {});
    Object.assign(ITEM, point);
    count++;
  };
  const HEAD = {};
  if (!pointAt(path, timeMs, HEAD)) {
    out.length = 0;
    return out;
  }
  const FLOOR = Math.max(path[0].timeMs, HEAD.timeMs - durationMs), TAIL = {};
  pointAt(path, FLOOR, TAIL);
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

// modules/interpolation/render-policies.js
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
function fieldKind(code) {
  return KINDS[code];
}
function isLinearField(code) {
  return code === RenderObject.LINEAR || code >= RenderObject.POSITION_X && code <= RenderObject.SPAWN_LINEAR;
}
function compileFieldPolicies(root, fields) {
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
function inferStateResets(policies, previous, target, reset) {
  for (const KEY of policies.keys) {
    if (!Object.is(previous.values[KEY.index], target.values[KEY.index])) {
      for (const INDEX of KEY.scope) {
        reset.add(INDEX);
      }
    }
  }
}
function inferFieldResets(policies, previous, target, timeMs, reset) {
  inferStateResets(policies, previous.target, target, reset);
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
function positionDiscontinuity(policies, previous, target, distance) {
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
function seedFieldValues(policies, values) {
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

// modules/interpolation/render-schema.js
var UNSAFE = /* @__PURE__ */ new Set(["__proto__", "prototype", "constructor"]);
var CACHE = /* @__PURE__ */ new WeakMap();
var WRITTEN = /* @__PURE__ */ new WeakMap();
var ARRAY_KEY = /^(0|[1-9][0-9]*)$/;
var FLAT_SHAPES = Object.freeze([]);
function copyRenderData(value, seen) {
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
    RESULT[KEY] = copyRenderData(DESCRIPTOR.value, seen);
  }
  seen.delete(value);
  return RESULT;
}
var CHECKED = /* @__PURE__ */ new WeakMap();
function checkedFields(object, node) {
  let entry = CHECKED.get(object);
  if (entry?.node !== node) {
    entry = { node, checked: new Uint8Array(node.list.length) };
    CHECKED.set(object, entry);
  }
  return entry.checked;
}
function fieldAt(object, key, checked, index) {
  if (!Object.hasOwn(object, key)) {
    return void 0;
  }
  if (!checked[index]) {
    dataAt(object, key);
    checked[index] = 1;
  }
  return object[key];
}
function dataAt(source, key) {
  const DESCRIPTOR = Object.getOwnPropertyDescriptor(source, key);
  if (!DESCRIPTOR) {
    return void 0;
  }
  if (!Object.hasOwn(DESCRIPTOR, "value")) {
    throw new TypeError("Render fields must be data properties: " + key);
  }
  return DESCRIPTOR.value;
}
function compileRenderSchema(type) {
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
    if (!Number.isInteger(CODE) || !fieldKind(CODE)) {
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
        kind: fieldKind(CODE),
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
  const POLICIES = compileFieldPolicies(ROOT, FIELDS);
  const PATH = pathPlan(type.renderPath, INDICES);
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
function captureRenderData(plan, source, into) {
  if (!source || typeof source !== "object") {
    throw new TypeError("Render source must be an object");
  }
  if (plan.flatNumeric) {
    const DATA = into ?? { values: new Array(plan.fields.length), shapes: FLAT_SHAPES }, LIST = plan.root.list, CHECKED_FIELDS = checkedFields(source, plan.root);
    for (let i = 0; i < LIST.length; i++) {
      const NODE = LIST[i], VALUE = fieldAt(source, NODE.key, CHECKED_FIELDS, i);
      DATA.values[NODE.field] = VALUE == null ? VALUE : finiteRenderValue(plan.fields[NODE.field], VALUE);
    }
    return DATA;
  }
  return captureStructuredRenderData(plan, source, into);
}
function finiteRenderValue(field, value) {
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
function captureStructuredRenderData(plan, source, into) {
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
        VALUES[node.field] = copyRenderData(value);
      } else {
        VALUES[node.field] = finiteRenderValue(FIELD, value);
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
    const CHECKED_FIELDS = checkedFields(value, node);
    for (let index = 0; index < LIST.length; index++) {
      const CHILD = LIST[index];
      if (ARRAY && CHILD.key === "length") {
        throw new TypeError("Array length belongs to render structure, not a field");
      }
      visit(CHILD, fieldAt(value, CHILD.key, CHECKED_FIELDS, index));
    }
    if (SCALAR_CACHE) {
      const SCALARS = LIST.map((child) => VALUES[child.field]);
      if (SCALARS.every((item) => item === null || typeof item !== "object")) {
        SCALAR_CACHE.set(value, SCALARS);
      }
    }
  }
  const ROOT_LIST = plan.root.list, ROOT_CHECKED = checkedFields(source, plan.root);
  for (let index = 0; index < ROOT_LIST.length; index++) {
    visit(ROOT_LIST[index], fieldAt(source, ROOT_LIST[index].key, ROOT_CHECKED, index));
  }
  return into ?? {
    values: VALUES,
    shapes: SHAPES
  };
}
function writeRenderModel(plan, model, values, shapes) {
  const LAST = WRITTEN.get(model);
  if (LAST?.plan === plan && sameShapes(LAST.shapes, shapes)) {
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
        parent[KEY] = FIELD.kind === "discrete" ? reuseData(parent[KEY], VALUE) : VALUE;
      }
    }
    return model;
  }
  writeWholeModel(plan, model, values, shapes);
  WRITTEN.set(model, { plan, values: values.slice(), shapes: plan.flatNumeric ? FLAT_SHAPES : shapes.slice() });
  return model;
}
function writeRenderFields(plan, model, values, indices) {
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
function sameShapes(a, b) {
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
function writeWholeModel(plan, model, values, shapes) {
  function visit(parent, node) {
    const { key: KEY } = node;
    if (node.field !== void 0) {
      const VALUE = values[node.field];
      if (VALUE === void 0) {
        delete parent[KEY];
      } else {
        parent[KEY] = node.discrete ? reuseData(parent[KEY], VALUE) : VALUE;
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
function reuseData(out, value) {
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
    out[KEY] = reuseData(out[KEY], value[KEY]);
  }
  return out;
}

// modules/interpolation/presentation.js
function fraction2(track, now, stepMs) {
  return stepMs === 0 ? 1 : Math.min(1, Math.max(0, (now - track.at) / stepMs));
}
function copyFields(values, out = []) {
  out.length = values.length;
  for (let i = 0; i < values.length; i++) {
    out[i] = values[i];
  }
  return out;
}
function matchesLiveTrack(track, generation, plan) {
  return track?.generation === generation && track.plan === plan && !Number.isFinite(track.removedAt);
}
function retireInterval(track) {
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
    this.#stepMs = finite(stepMs, "stepMs");
    this.#delayMs = finite(delayMs, "delayMs");
    if (!["fixed", "bounded"].includes(clock)) {
      throw new TypeError("unknown presentation clock policy");
    }
    if (clock === "bounded" && !delayMs) {
      throw new TypeError("bounded clock requires a positive delayMs");
    }
    if (adaptiveMaxDelayMs !== void 0 && (clock !== "bounded" || finite(adaptiveMaxDelayMs, "adaptiveMaxDelayMs") < delayMs || adaptiveMaxDelayMs > stepMs * 16)) {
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
    if (snapDistance !== void 0 && finite(snapDistance, "snapDistance") <= 0) {
      throw new RangeError("snapDistance must be positive");
    }
    this.#snapDistance = snapDistance;
    if (extrapolation) {
      if (!Array.isArray(extrapolation.fields) || new Set(extrapolation.fields).size !== extrapolation.fields.length || Array.from(extrapolation.fields).some((x) => typeof x !== "string")) {
        throw new TypeError("extrapolation.fields must be unique paths");
      }
      if (finite(extrapolation.maxMs, "maxMs") <= 0) {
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
    if (finite(tailMs, "tailMs") < 0) {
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
    if (!this.#playhead || finite(rate, "rate") < 0) {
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
    for (const ID2 of this.#preview.keys()) {
      if (!NEXT.has(ID2) || NEXT.get(ID2) !== this.#preview.get(ID2).generation) {
        this.#preview.delete(ID2);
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
      for (const [ID2, PREVIEW] of this.#preview) {
        if (PREVIEW.releaseAt !== void 0) {
          continue;
        }
        const TRACK = this.#tracks.get(ID2);
        if (!TRACK || TRACK.generation !== PREVIEW.generation) {
          continue;
        }
        const PAUSED = this.#pausedView?.items.get(ID2), FROZEN = PAUSED?.generation === PREVIEW.generation ? captureRenderData(PREVIEW.plan, PAUSED.model) : null, FROM = FROZEN ? FROZEN.values.slice() : PREVIEW.plan.fields.map((_, i) => this.#value(PREVIEW, i, nowMs)), RESET = /* @__PURE__ */ new Set();
        inferStateResets(PREVIEW.plan.policies, FROZEN ?? PREVIEW.target, TRACK.target, RESET);
        for (const I of RESET) {
          FROM[I] = TRACK.target.values[I];
        }
        const DISPLAY_TIME = this.#playhead ? this.#displayTime(nowMs) : null, RELEASE_AT = this.#playhead ? Infinity : Math.max(nowMs, this.#origin + TRACK.timeMs + this.#delayMs), START = this.#playhead ? DISPLAY_TIME : nowMs, END = this.#playhead ? Math.max(DISPLAY_TIME, TRACK.timeMs) : RELEASE_AT;
        this.#preview.set(ID2, {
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
    for (const [ID2, PREVIEW] of this.#preview) {
      const TRACK = this.#tracks.get(ID2);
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
      const TYPE2 = entity.type ?? entity.source.constructor, PLAN = compileRenderSchema(TYPE2), DATA = captureRenderData(PLAN, entity.source);
      return {
        id: entity.id,
        generation: entity.generation,
        type: TYPE2,
        source: writeRenderModel(PLAN, {}, DATA.values, DATA.shapes)
      };
    });
  }
  /** Publish immediate schema-only local fork models. This never replaces authoritative tracks. */
  capturePreview(packet, nowMs) {
    const STARTED = performance.now();
    let bytes2 = 0;
    nowMs = this.#clock(nowMs);
    if (this.#playhead && this.#playhead.terminalEnd !== null) {
      throw new Error("terminal presentation cannot capture a local preview");
    }
    if (!packet || !Array.isArray(packet.entities)) {
      throw new TypeError("preview packet entities");
    }
    const REVISION = ordinal(packet.revision, "preview revision"), SEQUENCE = ordinal(packet.sequence, "preview sequence"), TIME_MS = finite(packet.timeMs, "preview timeMs");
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
      const PLAN = compileRenderSchema(ENTITY.type ?? ENTITY.source.constructor), AUTHORITY = this.#tracks.get(ENTITY.id);
      if (!AUTHORITY || Number.isFinite(AUTHORITY.removedAt) || AUTHORITY.generation !== ENTITY.generation || AUTHORITY.plan !== PLAN) {
        throw new TypeError("preview must match a live authoritative render identity and schema");
      }
      const DATA = captureRenderData(PLAN, ENTITY.source), OLD = this.#preview.get(ENTITY.id);
      const INITIAL = ENTITY.initialSource ? captureRenderData(PLAN, ENTITY.initialSource) : AUTHORITY.target;
      const SAME = OLD && OLD.generation === ENTITY.generation && OLD.plan === PLAN;
      const PAUSED = this.#pausedView?.items.get(ENTITY.id), FROZEN = PAUSED?.generation === ENTITY.generation ? captureRenderData(PLAN, PAUSED.model) : null, FROM = FROZEN ? FROZEN.values.slice() : SAME ? PLAN.fields.map(
        (_, i) => this.#value(OLD, i, OLD.releaseTimeMs === void 0 ? nowMs : this.#displayTime(nowMs))
      ) : PLAN.fields.map((_, i) => this.#value(AUTHORITY, i, nowMs));
      const RESET = /* @__PURE__ */ new Set();
      inferStateResets(PLAN.policies, FROZEN ?? (SAME ? OLD.target : INITIAL), DATA, RESET);
      for (const INDEX of RESET) {
        FROM[INDEX] = DATA.values[INDEX];
      }
      const PHASE_START = finite(packet.phaseStartMs ?? nowMs, "phaseStartMs"), AT = this.#pausedView ? nowMs : SAME ? nowMs : Math.min(nowMs, PHASE_START), END = this.#pausedView ? nowMs + Math.max(1, packet.stepMs ?? this.#stepMs) : Math.max(nowMs + 1, PHASE_START + (packet.stepMs ?? this.#stepMs));
      const MODEL = SAME ? OLD.model : {};
      bytes2 += DATA.values.length * 8 + DATA.shapes.length * 4;
      writeRenderModel(PLAN, MODEL, DATA.values, DATA.shapes);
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
    this.#previewMetrics.captureBytes += bytes2;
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
    return displayClock(this.#now, nowMs);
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
    const RECEIVED_AT = this.#playhead?.pacing && receivedAtMs !== null ? finite(receivedAtMs, "receivedAtMs") : null;
    nowMs = this.#playhead ? this.#playhead.captureAt(this.#now, OBSERVED_AT) : OBSERVED_AT;
    if (!packet || typeof packet !== "object") {
      throw new TypeError("packet must be an object");
    }
    const REVISION = ordinal(packet.revision, "revision"), SEQUENCE = ordinal(packet.sequence, "sequence"), TIME_MS = finite(packet.timeMs, "timeMs");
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
        const GENERATION = ordinal(ENTITY.generation, "generation"), SOURCE = ENTITY.source;
        if (!SOURCE || typeof SOURCE !== "object" || SOURCES.has(SOURCE)) {
          throw new TypeError("entity sources must be unique objects");
        }
        if (ENTITY.teleport !== void 0 && typeof ENTITY.teleport !== "boolean") {
          throw new TypeError("teleport must be boolean");
        }
        const PLAN = compileRenderSchema(ENTITY.type ?? SOURCE.constructor);
        const OLD = this.#tracks.get(ENTITY.id), PREVIEW = this.#preview.get(ENTITY.id), MATCHES = matchesLiveTrack(OLD, GENERATION, PLAN), SAME = MODE === "continuous" && MATCHES, REUSABLE = this.#delayMs && MATCHES ? OLD.spare : void 0;
        const TERMINAL = ENTITY.endTimeMs !== void 0, SAMPLE_TIME_MS = TERMINAL ? finite(ENTITY.endTimeMs, "endTimeMs") : TIME_MS;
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
            const START = finite(ENTITY.initialTimeMs, "initialTimeMs");
            if (START < FLOOR || START >= SAMPLE_TIME_MS) {
              throw new RangeError("terminal birth must precede its end inside the capture interval");
            }
          }
        }
        preparing = REUSABLE;
        if (this.#extrapolation) {
          for (const FIELD of PLAN.fields) {
            if (this.#extrapolation.fields.has(FIELD.name) && !isLinearField(FIELD.code)) {
              throw new TypeError("extrapolation requires LINEAR: " + FIELD.name);
            }
          }
        }
        const TARGET = captureRenderData(PLAN, SOURCE, REUSABLE?.target);
        const INITIAL = ENTITY.initialSource === void 0 ? null : captureRenderData(PLAN, ENTITY.initialSource);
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
        const SNAP = MODE !== "continuous" || ENTITY.teleport === true || !!SAME && !TERMINAL && positionDiscontinuity(PLAN.policies, OLD, TARGET, this.#snapDistance);
        if (this.#delayMs && SAME && !SNAP && !TERMINAL && PREVIEW?.generation === GENERATION && PREVIEW.plan === PLAN) {
          PREVIEWS.set(ENTITY.id, PREVIEW);
          PREVIEW_SOURCES.set(PREVIEW.source, PREVIEW);
        }
        if (SAME && !SNAP) {
          inferFieldResets(PLAN.policies, OLD, TARGET, SAMPLE_TIME_MS, RESET);
        }
        const PREVIEW_SELECTED = SAME && !SNAP && !TERMINAL && PREVIEW?.generation === GENERATION && this.#previewSelection.get(ENTITY.id) === GENERATION;
        const REUSE_FROM = SAME && !SNAP && !this.#delayMs && !PREVIEW_SELECTED;
        const FROM = this.#delayMs && SAME && !SNAP ? copyFields(OLD.target.values, REUSABLE?.from) : PREVIEW_SELECTED ? this.#previewFrom(PLAN, PREVIEW, nowMs) : REUSE_FROM ? OLD.from : !SAME && !SNAP ? INITIAL ? INITIAL.values.slice() : seedFieldValues(PLAN.policies, TARGET.values) : this.#delayMs ? copyFields(TARGET.values, REUSABLE?.from) : TARGET.values.slice();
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
              if (!isLinearField(FIELD.code)) {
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
          intervalStart = bufferInterval(TRACK, OLD, {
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
          TRACK.initialShapes = PLAN.flatNumeric ? TARGET.shapes : copyFields(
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
        TRACK.path = capturePath(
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
          retireInterval(preparing);
        }
        for (const TRACK of NEXT.values()) {
          retireInterval(TRACK);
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
        const RETIRED = commitInterval(TRACK, OLD, TRACK.continuous, HISTORY_LIMIT) ?? (CHANGED && matchesLiveTrack(OLD, TRACK.generation, TRACK.plan) ? OLD : void 0);
        if (RETIRED) {
          retireInterval(RETIRED);
        }
        TRACK.spare = RETIRED;
        TRACK.previous = void 0;
      }
    }
    if (!CHANGED && MODE === "continuous") {
      retainRemoved(NEXT, this.#tracks, {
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
    const FIELDS = track.plan.fields, FROM_VALUES = track.from, TO_VALUES = track.target.values, HELD = track.heldFields, HOLD = track.buffered && now < track.at + track.durationMs, ALPHA = fraction2(track, now, track.durationMs ?? this.#stepMs), COUNT = indices ? indices.length : out.length;
    for (let at = 0; at < COUNT; at++) {
      const INDEX = indices ? indices[at] : at, FIELD = FIELDS[INDEX], FROM = FROM_VALUES[INDEX], TO = TO_VALUES[INDEX];
      if (FROM == null || TO == null || FIELD.kind === "discrete" || HELD?.has(INDEX)) {
        out[INDEX] = HOLD ? FROM : TO;
      } else if (FIELD.code === RenderObject.CYCLE) {
        if (ALPHA === 1) {
          out[INDEX] = TO;
        } else {
          const VALUE = evaluate("number", FROM, TO < FROM ? TO + 1 : TO, ALPHA);
          out[INDEX] = VALUE > 1 ? VALUE - 1 : VALUE;
        }
      } else {
        out[INDEX] = evaluate(FIELD.kind, FROM, TO, ALPHA);
      }
    }
  }
  #value(track, index, now) {
    const FIELD = track.plan.fields[index], FROM = track.from[index], TO = track.target.values[index];
    if (FROM == null || TO == null || FIELD.kind === "discrete" || track.heldFields?.has(index)) {
      return track.buffered && now < track.at + track.durationMs ? FROM : TO;
    }
    const ALPHA = fraction2(track, now, track.durationMs ?? this.#stepMs);
    if (!track.preview && this.#extrapolation?.fields.has(FIELD.name)) {
      const AGE = Math.min(this.#extrapolation.maxMs, Math.max(0, now - track.at));
      const VALUE = evaluate("number", FROM, TO, ALPHA) + track.velocity[index] * AGE;
      if (!Number.isFinite(VALUE)) {
        throw new RangeError("extrapolated render value overflow: " + FIELD.name);
      }
      return VALUE;
    }
    if (FIELD.code === RenderObject.CYCLE) {
      if (ALPHA === 1) {
        return TO;
      }
      const VALUE = evaluate("number", FROM, TO < FROM ? TO + 1 : TO, ALPHA);
      return VALUE > 1 ? VALUE - 1 : VALUE;
    }
    return evaluate(FIELD.kind, FROM, TO, ALPHA);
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
        writeRenderModel(preview.plan, preview.model, VALUES, preview.target.shapes);
        preview.sampledAt = nowMs;
        preview.sampledPlayheadRevision = this.#playheadRevision;
        this.#models.set(preview.model, preview);
      }
      this.#now = nowMs;
      return preview.model;
    }
    const TRACK = this.#tracks.get(id);
    const AT = this.#playhead ? this.#origin + this.#displayTime(nowMs) : nowMs - this.#delayMs;
    const INTERVAL = this.#delayMs ? intervalAt(TRACK, AT) : TRACK;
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
        pointAt(TRACK.path, AT - this.#origin, POINT);
        VALUES[PATH.x] = POINT.x;
        VALUES[PATH.y] = POINT.y;
      }
      if (!MOVING_ONLY || !writeRenderFields(TRACK.plan, TRACK.model, VALUES, INTERVAL.movingWrites)) {
        writeRenderModel(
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
        finite(nextTimeMs, "nextTimeMs");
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
          for (const [ID2, ITEM] of this.#pausedView.items) {
            visit(ITEM.model, ID2, ITEM.generation);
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
        return samplePath(TRACK.path, this.#displayTime(nowMs), TRACK.plan.path.durationMs, out);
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
      compileRenderSchema(type);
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
      reset: () => LIVE() && resetParts(PARTS),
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
      resetParts(ACTOR.parts);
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
function resetParts(parts) {
  for (const PART of parts) {
    PART.generation++;
    PART.source = {};
  }
}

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
  const ID2 = identifier(group.id);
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
    id: ID2,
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
    for (const [ID2, TICK2] of ADMISSIONS) {
      authorizeAdmission(this.#players, this.#group, LIMIT.maxPlayers, ID2, TICK2, 0);
    }
    for (const [ID2, SEQUENCE] of SEQUENCES) {
      if (!this.isPlayerActive(ID2) || this.#sequences.has(ID2)) {
        throw new RangeError("Invalid recovery high-water player");
      }
      this.#sequences.set(ID2, integer(SEQUENCE, "recovery sequence"));
    }
    for (const [ID2, TICK2] of RESERVED_THROUGH) {
      if (!this.#sequences.has(ID2) || this.#reservedThrough.has(ID2)) {
        throw new RangeError("Invalid recovery reservation player");
      }
      this.#reservedThrough.set(ID2, integer(TICK2, "recovery reservation"));
    }
    const PENDING_SEQUENCES = /* @__PURE__ */ new Map();
    for (const [TICK2, PLAYER_ID, SEQUENCE, PAYLOAD] of PENDING) {
      const HIGH = this.#sequences.get(PLAYER_ID);
      integer(TICK2, "recovery pending tick", this.#pending.at(-1)?.tick ?? this.#nextTick);
      if (HIGH === void 0 || TICK2 - this.#nextTick >= LIMIT.maxBufferedTicks || LIMIT.reservationWindowTicks && TICK2 > this.#reservedThrough.get(PLAYER_ID) || !Array.isArray(PAYLOAD) || PAYLOAD.length > LIMIT.maxPayloadBytes) {
        throw new RangeError("Invalid region recovery pending command");
      }
      integer(SEQUENCE, "pending sequence", (PENDING_SEQUENCES.get(PLAYER_ID) ?? -1) + 1, HIGH);
      PENDING_SEQUENCES.set(PLAYER_ID, SEQUENCE);
      this.#pending.push({
        tick: TICK2,
        playerId: PLAYER_ID,
        sequence: SEQUENCE,
        payload: Uint8Array.from(PAYLOAD, (byte) => integer(byte, "pending byte", 0, 255))
      });
    }
    for (const [ID2, SEQUENCE] of PENDING_SEQUENCES) {
      if (this.#sequences.get(ID2) !== SEQUENCE) {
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
    const TICK2 = Math.max(
      integer(this.#nextTick + this.#limits.inputDelayTicks, "execute tick"),
      earliestTick,
      this.#pending.at(-1)?.tick ?? this.#nextTick
    );
    if (TICK2 >= this.#stopTick || TICK2 - this.#nextTick >= this.#limits.maxBufferedTicks || this.#pending.length >= this.#limits.maxPendingCommands) {
      return false;
    }
    this.#accept(senderId, sequence, payload, TICK2);
    return TICK2;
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
      const TICK2 = integer(COMMAND.tick, "command tick", lastTick, packet.toTick - 1);
      const PLAYER = COMMAND.playerId;
      const SEQUENCE = integer(COMMAND.sequence, "sequence");
      if (!this.isPlayerActive(PLAYER, TICK2) || SEQUENCE <= (SEQUENCES.get(PLAYER) ?? this.#sequences.get(PLAYER) ?? -1)) {
        throw new Error("Invalid region command owner or sequence");
      }
      if (TICK2 >= FIRST_TICK) {
        if (!COMMANDS.has(TICK2)) {
          COMMANDS.set(TICK2, []);
        }
        COMMANDS.get(TICK2).push({
          tick: TICK2,
          playerId: PLAYER,
          sequence: SEQUENCE,
          payload: copyPayload(COMMAND.payload, this.#limits.maxPayloadBytes)
        });
        acceptedCount++;
      } else {
        validatePayload(COMMAND.payload, this.#limits.maxPayloadBytes);
      }
      lastTick = TICK2;
      SEQUENCES.set(PLAYER, SEQUENCE);
    }
    for (const [PLAYER, SEQUENCE] of SEQUENCES) {
      this.#sequences.set(PLAYER, SEQUENCE);
    }
    for (const [TICK2, ROW] of COMMANDS) {
      this.#commands.set(TICK2, ROW);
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
  const ENCODER2 = new TextEncoder(), DECODER2 = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true
  });
  let textScratch = new Uint8Array(0);
  function decodeText(bytes2) {
    if (typeof SharedArrayBuffer !== "function" || !(bytes2.buffer instanceof SharedArrayBuffer)) {
      return DECODER2.decode(bytes2);
    }
    if (bytes2.byteLength > SCRATCH_LIMIT) {
      return DECODER2.decode(bytes2.slice());
    }
    if (textScratch.length < bytes2.byteLength) {
      textScratch = new Uint8Array(Math.min(SCRATCH_LIMIT, Math.max(bytes2.byteLength, textScratch.length * 2)));
    }
    textScratch.set(bytes2);
    return DECODER2.decode(textScratch.subarray(0, bytes2.byteLength));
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
      if (DECODER2.decode(ENCODER2.encode(value)) !== value) {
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
    data = ENCODER2.encode(value);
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
      const BYTES = ENCODER2.encode(JSON.stringify(normalize(value)));
      if (BYTES.length > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      return BYTES;
    }
    const NESTED = OUT ? true : encoding;
    if (!OUT) {
      encoding = true;
    }
    let bytes2 = OUT ? OUT.bytes : !NESTED && scratch ? scratch : new Uint8Array(Math.min(1024, maxBytes));
    const START = OUT ? OUT.length : 0;
    let offset = START;
    let view = new DataView(bytes2.buffer);
    let entries = 0;
    const SEEN = /* @__PURE__ */ new Set(), STRINGS = /* @__PURE__ */ new Map();
    function reserve(size) {
      if (offset - START + size > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      if (offset + size > bytes2.length) {
        const GROWN = Math.max(offset + size, bytes2.length * 2);
        const NEXT = new Uint8Array(OUT ? GROWN : Math.min(maxBytes, GROWN));
        NEXT.set(bytes2);
        bytes2 = NEXT;
        view = new DataView(bytes2.buffer);
      }
    }
    function byte(n) {
      reserve(1);
      bytes2[offset++] = n;
    }
    function length(n) {
      reserve(4);
      view.setUint32(offset, n, true);
      offset += 4;
    }
    function raw(data) {
      length(data.length);
      reserve(data.length);
      bytes2.set(data, offset);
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
            bytes2.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), offset);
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
        OUT.bytes = bytes2;
        OUT.length = offset;
        return OUT;
      }
      return bytes2.slice(0, offset);
    } finally {
      if (!OUT && !NESTED) {
        scratch = bytes2.length <= SCRATCH_LIMIT ? bytes2 : null;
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
        const N2 = VIEW.getUint32(offset, true);
        offset += 4;
        return N2;
      }, raw = function() {
        const N2 = length();
        need(N2);
        const DATA = BYTES.subarray(offset, offset + N2);
        offset += N2;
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
          const N3 = VIEW.getFloat64(offset, true);
          offset += 8;
          if (!Number.isFinite(N3) || Object.is(N3, -0) || Number.isInteger(N3) && N3 >= -2147483648 && N3 <= 2147483647) {
            throw new TypeError("Noncanonical number");
          }
          return N3;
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
          const [TYPE2, GET, , SIZE] = TYPED_KINDS[KIND];
          const COUNT = length();
          need(COUNT * SIZE);
          if (LITTLE_ENDIAN) {
            const START = BYTES.byteOffset + offset;
            const ARRAY2 = new TYPE2(BYTES.buffer.slice(START, START + COUNT * SIZE));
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
        const N2 = length();
        if (N2 > maxEntries - entries) {
          throw new RangeError("Value codec budget exceeded");
        }
        if (TAG === 5) {
          const ARR = [];
          for (let i = 0; i < N2; i++) {
            ARR.push(read(depth + 1));
          }
          return ARR;
        }
        const OBJ = {};
        let previous;
        for (let i = 0; i < N2; i++) {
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
  const HEADER2 = [REGION_SYNC_VERSION, GROUP.id, GROUP.epoch];
  CODEC.encode(HEADER2);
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
        executeTick === void 0 ? [...HEADER2, sequence, payload] : [...HEADER2, sequence, payload, executeTick]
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
        ...HEADER2,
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
      return CODEC.encode([...HEADER2, "reservation", sequence, tick, status]);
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
    append(packet, bytes2) {
      if (packet?.groupId !== GROUP_ID || packet.epoch !== EPOCH || !Number.isSafeInteger(packet.fromTick) || packet.fromTick < 0 || !Number.isSafeInteger(packet.toTick) || packet.toTick <= packet.fromTick || throughTick !== null && packet.fromTick !== throughTick) {
        throw new RangeError("Noncontiguous region batch journal append");
      }
      if (!(bytes2 instanceof Uint8Array) || !bytes2.byteLength) {
        throw new TypeError("Invalid region batch journal bytes");
      }
      const { fromTick: FROM_TICK, toTick: TO_TICK } = packet;
      throughTick = TO_TICK;
      if (bytes2.byteLength > maxBytes || TO_TICK - FROM_TICK > maxTicks) {
        ENTRIES.length = 0;
        retainedBytes = 0;
        return;
      }
      ENTRIES.push({ fromTick: FROM_TICK, toTick: TO_TICK, bytes: Uint8Array.from(bytes2) });
      retainedBytes += bytes2.byteLength;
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
    const TICK2 = view.getUint32(at);
    const ORDER = view.getUint16(at + 4);
    const PLAYER_ID = replica.playerIdAt(view.getUint16(at + 6));
    const SEQUENCE = wide ? view.getFloat64(at + 8) : view.getUint32(at + 8);
    const LENGTH = view.getUint16(at + ROW_SIZE - 2);
    at += ROW_SIZE;
    if (!LENGTH || LENGTH > LIMITS.maxPayloadBytes || at + LENGTH > data.length || !PLAYER_ID || !Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0 || TICK2 - replica.tick >= LIMITS.maxBufferedTicks) {
      throw new Error("Invalid stream command");
    }
    const COMMAND = {
      tick: TICK2,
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
    for (const [TICK2, COMMANDS] of BUFFERED) {
      if (TICK2 >= to) {
        continue;
      }
      total -= COMMANDS.length;
      BUFFERED.delete(TICK2);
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
    for (const TICK2 of BY_TICK.keys()) {
      if (TICK2 < latestTick - retainTicks) {
        BY_TICK.delete(TICK2);
        DECIDED.delete(TICK2);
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

// modules/deterministic/utilities.js
var NOW_MS = () => globalThis.performance?.now() ?? Date.now();
var COMPARE_IDS = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function integer2(value, name, min = 0, max = 4294967295) {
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
function equalBytes(a, b) {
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
function equalIds(a, b) {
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
var ByteBuffer = class {
  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(integer2(capacity, "capacity", 1, 2147483647));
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
function hashBytes(value, seed = 2166136261) {
  let h = seed >>> 0;
  const DATA = bytes(value);
  for (let i = 0; i < DATA.length; i++) {
    h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
  }
  return h;
}
var SIGNED = (x) => integer2(x, "fixed-point result", -2147483648, 2147483647);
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

// modules/_rollback-shared/version.js
var VERSION = "0.69.17";

// modules/_rollback-shared/protocol.js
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
    this.data = bytes(data);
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
    const N2 = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return N2;
  }
  u32() {
    this.room(4);
    const N2 = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return N2;
  }
  i32() {
    this.room(4);
    const N2 = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return N2;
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
function beginPacket(type, sequence, tag = 0) {
  const W = PACKET_WRITER.reset();
  W.u32(MAGIC);
  W.u8(PROTOCOL_VERSION);
  W.u8(type);
  W.u16(tag);
  W.u32(sequence);
  return W;
}
function frameEqual(a, b) {
  if (!equalBytes(a.input, b.input) || a.commands.length !== b.commands.length) {
    return false;
  }
  for (let i = 0; i < a.commands.length; i++) {
    if (a.commands[i].sequence !== b.commands[i].sequence || !equalBytes(a.commands[i].payload, b.commands[i].payload)) {
      return false;
    }
  }
  return true;
}
function copyFrame(frame) {
  return {
    input: frame.input.slice(),
    commands: frame.commands.map((c) => ({
      ...c,
      payload: c.payload.slice()
    }))
  };
}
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
      if (LAST && equalBytes(LAST, X.input)) {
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
function assertStateBudget(next, maxBytes, snapshotBytes) {
  if (next > maxBytes) {
    throw Object.assign(new RangeError("state history byte budget"), {
      code: "history-capacity",
      requiredBytes: next,
      maxHistoryBytes: maxBytes,
      snapshotBytes
    });
  }
}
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
    for (const TICK2 of this.records.keys()) {
      if (TICK2 < min) {
        min = TICK2;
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
      for (const TICK2 of this.records.keys()) {
        if (TICK2 < BASE.tick) {
          this.records.delete(TICK2);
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
function replayTicks(from, target, step) {
  for (let tick = from; tick < target; tick++) {
    step(tick);
  }
}

// modules/rollback/core.js
function copyLocalCommandState(state, inputSize, profile, executedSequence = 0) {
  if (!state || typeof state !== "object") {
    throw new TypeError("localCommandState");
  }
  const SEQUENCE = integer2(state.sequence, "local command sequence", executedSequence);
  const LAST_INPUT = bytes(state.lastInput, "local command lastInput");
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
    const NEXT = integer2(command?.sequence, "local command order", 1, SEQUENCE);
    if (NEXT <= previous) {
      throw new RangeError("local command order");
    }
    const PAYLOAD = bytes(command.payload, "local command payload");
    if (!PAYLOAD.length || PAYLOAD.length > MAX_PAYLOAD || (size += PAYLOAD.length) > MAX_BYTES) {
      throw new RangeError("local command capacity");
    }
    const EXECUTE_TICK = integer2(command.executeTick, "reserved execution tick", 0, MAX_TICK);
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
    const TICK2 = integer2(frame.tick, "reserved input tick", 0, MAX_TICK), INPUT_LOCAL = bytes(frame.input);
    if (TICK2 <= inputTick || INPUT_LOCAL.length !== inputSize) {
      throw new RangeError("reserved input order/size");
    }
    inputTick = TICK2;
    return {
      tick: TICK2,
      input: INPUT_LOCAL.slice()
    };
  });
  const SEALED_THROUGH = integer2(state.sealedThrough ?? -1, "sealed input boundary", -1, MAX_TICK);
  return {
    sequence: SEQUENCE,
    lastInput: LAST_INPUT.slice(),
    commands: COMMANDS,
    inputs: INPUTS,
    sealedThrough: SEALED_THROUGH,
    tickOffset: 0
  };
}
function commandSequenceMap(players, initial) {
  if (initial === void 0) {
    return new Map(players.map((id) => [id, 0]));
  }
  if (!initial || typeof initial !== "object" || Array.isArray(initial) || Object.keys(initial).length !== players.length || players.some((id) => !Object.hasOwn(initial, id))) {
    throw new TypeError("initial command sequences roster");
  }
  return new Map(players.map((id) => [id, integer2(initial[id], "initial command sequence")]));
}
function executedSequences(previous, inputs) {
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
var NO_COMMANDS = Object.freeze([]);
var NO_PAYLOADS = Object.freeze([]);
function retainedStateLimit({ mode, stateHistorySize, checksumInterval, confirmedSnapshotIntervalTicks }) {
  if (mode === "lockstep") {
    return Math.ceil(stateHistorySize / checksumInterval) + 2;
  }
  return Math.min(stateHistorySize, Math.ceil(stateHistorySize / confirmedSnapshotIntervalTicks) + 1);
}
function resolveSnapshotInterval(profile) {
  const PERIOD = profile.confirmedSnapshotIntervalTicks;
  if (profile.mode === "lockstep") {
    if (PERIOD !== void 0) {
      throw new TypeError("confirmedSnapshotIntervalTicks requires rollback mode");
    }
    return void 0;
  }
  if (PERIOD !== void 0) {
    return integer2(PERIOD, "confirmedSnapshotIntervalTicks", 1, profile.stateHistorySize);
  }
  for (let n = Math.min(3, profile.stateHistorySize); n > 1; n--) {
    if (profile.checksumInterval % n === 0) {
      return n;
    }
  }
  return 1;
}
function advertised(mask, head, tick) {
  const DELTA = head - tick;
  return DELTA >= 0 && DELTA < mask.length * 8 && Boolean(mask[DELTA >>> 3] & 1 << (DELTA & 7));
}
function readOffer(reader) {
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
function writeOffer(writer, mask) {
  writer.u16(mask.length);
  writer.raw(mask);
}
function profileOf(profile) {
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
    integer2(P[FIELD], FIELD, 1, 2147483647);
  }
  for (const FIELD of [
    "baseInputDelayTicks",
    "minInputDelayTicks",
    "maxInputDelayTicks",
    "rollbackWindowTicks",
    "tickDriftThreshold"
  ]) {
    integer2(P[FIELD], FIELD, 0, 65535);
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
  const INTERVAL = resolveSnapshotInterval(P);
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
function createSession(options) {
  return new RollbackSession(options);
}
var BOUNDARIES = /* @__PURE__ */ new WeakMap();
var RollbackSession = class {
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
    this.seed = integer2(seed, "seed");
    this.inputSize = integer2(inputSize, "inputSize", 1, 1024);
    if (typeof clock !== "function") {
      throw new TypeError("monotonic runtime clock");
    }
    this._clock = clock;
    this.profile = profileOf(profile);
    this._interval = this.profile.confirmedSnapshotIntervalTicks;
    this._snapshotTickOffset = this._interval ? integer2(snapshotTickOffset, "snapshotTickOffset", 0, MAX_TICK) : 0;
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
    this._commandSequences = commandSequenceMap(this.players, initialCommandSequences);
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
      const CARRIED = copyLocalCommandState(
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
      integer2(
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
      const REQUIRED_BYTES = INITIAL.length * retainedStateLimit(this.profile);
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
          input: bytes(ENTRY.input).slice(),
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
      if (STATE.tick <= this.confirmedBoundary && (!result || STATE.tick > result.tick) && advertised(mask, head, STATE.tick)) {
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
      runSimulationFrame(this.adapter, {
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
      state.hash = hashBytes(state.bytes);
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
    const W = beginPacket(TYPE.HELLO, this._nextSequence(), this._wireTag);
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
    integer2(tick, "session tick limit", 0, MAX_TICK);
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
    for (const TICK2 of this._localReservations.keys()) {
      if (TICK2 > max) {
        max = TICK2;
      }
    }
    return max;
  }
  // receipt가 false면 바뀌지 않은 입력에 영수증 객체를 만들지 않습니다(틱마다 부르는 _capture 경로).
  _submit(input, commands, receipt) {
    if (this.closed || this._failure) {
      throw new Error("session unavailable");
    }
    const HELD = bytes(input);
    if (HELD.length !== this.inputSize) {
      throw new RangeError("inputSize");
    }
    if (!Array.isArray(commands) || commands.length > 0 && this._pendingCommands.length + commands.length > this.profile.maxPendingCommands) {
      throw new RangeError("command capacity");
    }
    const PAYLOADS = !commands.length ? NO_PAYLOADS : commands.map((payload) => {
      const VALUE = bytes(payload);
      if (!VALUE.length || VALUE.length > Math.min(this.profile.maxCommandBytes, CHUNK_SIZE - 1024 - this.inputSize - 6)) {
        throw new RangeError("command capacity");
      }
      return VALUE.slice();
    });
    integer2(this._commandSequence + PAYLOADS.length, "command sequence");
    const CHANGED = PAYLOADS.length > 0 || !equalBytes(HELD, this._lastLocalInput);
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
    const TICK2 = integer2(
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
        executeTick: TICK2,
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
    FRAME_AT(TICK2);
    let target = TICK2;
    let sequence = this._commandSequence;
    for (const PAYLOAD of PAYLOADS) {
      let frame = FRAME_AT(target);
      while (frame.commands.length >= this.profile.maxPendingCommands || frame.commands.reduce((n, c) => n + c.payload.length + 6, 0) + PAYLOAD.length + 6 > CHUNK_SIZE - 1024 - this.inputSize) {
        target = integer2(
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
      executeTick: TICK2,
      commandSequences: SCHEDULED.map((c) => c.sequence),
      commands: SCHEDULED.map(({ sequence: sequence2, executeTick }) => ({
        sequence: sequence2,
        executeTick
      }))
    };
  }
  _publishReservation(frame) {
    frame.revision = integer2(++this._reservationRevision, "input reservation revision", 1, MAX_TICK);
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
      const W = beginPacket(TYPE.INPUT_RESERVATION, this._nextSequence(), this._wireTag);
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
    const TICK2 = r.u32(), REVISION = r.u32(), SIZE = r.u16();
    if (!REVISION || REVISION > MAX_TICK || SIZE !== this.inputSize || TICK2 > MAX_TICK || TICK2 > this.tick + this.profile.stateHistorySize * 4 + this.profile.maxInputDelayTicks) {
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
        executeTick: TICK2,
        payload: r.raw(LENGTH)
      });
    }
    r.end();
    const W = beginPacket(TYPE.INPUT_RESERVATION_ACK, this._nextSequence(), this._wireTag);
    W.u32(TICK2);
    W.u32(REVISION);
    this._send(peer, W.finish());
    const ACTUAL = this._inputs[peer.index].get(TICK2);
    if (ACTUAL || TICK2 < Math.max(0, this.tick - this.profile.stateHistorySize + 1)) {
      return;
    }
    peer.reservations ??= /* @__PURE__ */ new Map();
    peer.reservedCommands ??= /* @__PURE__ */ new Map();
    const PRIOR = peer.reservations.get(TICK2);
    if (PRIOR && REVISION <= PRIOR.revision) {
      return;
    }
    for (const COMMAND of COMMANDS) {
      const KNOWN = peer.reservedCommands.get(COMMAND.sequence);
      if (KNOWN && (KNOWN.executeTick !== TICK2 || !equalBytes(KNOWN.payload, COMMAND.payload))) {
        throw new Error("reserved command is immutable");
      }
    }
    if (PRIOR && PRIOR.commands.some(
      (c) => !COMMANDS.some((n) => n.sequence === c.sequence && equalBytes(n.payload, c.payload))
    )) {
      throw new Error("reserved command cannot be removed");
    }
    const FRAME = {
      tick: TICK2,
      input: INPUT_LOCAL,
      commands: COMMANDS,
      revision: REVISION
    };
    peer.reservations.set(TICK2, FRAME);
    for (const COMMAND of COMMANDS) {
      peer.reservedCommands.set(COMMAND.sequence, COMMAND);
    }
    const USED = this._used.get(TICK2)?.[peer.index];
    if (USED && !frameEqual(USED, FRAME)) {
      if (!this._baseAt(TICK2)) {
        this.requestResync(this.confirmedBoundary);
      } else {
        this._rollbackFrom = Math.min(this._rollbackFrom, TICK2);
      }
    }
    this._event("input-received", {
      peerId: peer.id,
      executeTick: TICK2,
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
      if (PRIOR && (PRIOR.executeTick !== command.executeTick || !equalBytes(PRIOR.payload, command.payload))) {
        throw new Error("conflicting local command sequence");
      }
      if (!PRIOR) {
        COMMANDS.set(command.sequence, command);
      }
    };
    for (const [TICK2, FRAME] of this._inputs[this._local]) {
      if (TICK2 >= fromTick) {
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
    for (const [TICK2, FRAME] of this._localReservations) {
      if (TICK2 >= fromTick) {
        INPUTS.set(TICK2, {
          tick: TICK2,
          input: FRAME.input
        });
      }
    }
    return copyLocalCommandState(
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
    integer2(tick, "confirmed command boundary", 0, this.confirmedBoundary);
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
          sequences = executedSequences(sequences, INPUTS);
        }
      }
    }
    if (!sequences) {
      throw new Error("command boundary expired");
    }
    return Object.fromEntries(sequences);
  }
  setInputDelay(ticks) {
    integer2(ticks, "input delay", this.profile.minInputDelayTicks, this.profile.maxInputDelayTicks);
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
    if (this.profile.inputScheduling === "configured" && this._requestedInputDelay < this.inputDelay && equalBytes(this._lastLocalInput, held) && !this._pendingCommands.length) {
      this._applyInputDelay(this.inputDelay - 1);
    }
    const TARGET = integer2(this.tick + this.inputDelay, "session tick limit", 0, MAX_TICK);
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
    const W = beginPacket(TYPE.INPUT, this._nextSequence(), this._wireTag);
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
        if (NEXT.commands.length || !equalBytes(F.input, NEXT.input)) {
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
    const ID2 = this._nextSequence();
    const W = beginPacket(TYPE.CLOCK, ID2, this._wireTag);
    W.u32(this.tick);
    W.i32(this.confirmedTick);
    W.i32(this._through[peer.index]);
    W.u32(replyTo ?? 0);
    W.u8(replyTo === void 0 ? 0 : 1);
    const DATA = W.finish();
    if (this._send(peer, DATA)) {
      if (replyTo === void 0) {
        peer.pendingPings.set(ID2, now);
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
      const B = bytes(data);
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
        if (!equalBytes(HELLO_LOCAL, this._hello)) {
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
        const TICK2 = R.u32(), REVISION = R.u32();
        R.end();
        if (!REVISION || REVISION > this._reservationRevision || TICK2 > MAX_TICK) {
          throw new RangeError("input reservation acknowledgement");
        }
        PEER.reservationAcks ??= /* @__PURE__ */ new Map();
        PEER.reservationAcks.set(TICK2, Math.max(PEER.reservationAcks.get(TICK2) ?? 0, REVISION));
      } else if (TYPE_LOCAL === TYPE.CLOCK) {
        this._receiveClock(PEER, R, SEQUENCE, now);
      } else if (TYPE_LOCAL === TYPE.HASH) {
        const TICK2 = R.u32(), HASH_LOCAL = R.u32(), INPUT_HASH = R.u32();
        const KIND = this._interval ? R.u8() : 0;
        if (KIND > 2) {
          throw new Error("checkpoint hash kind");
        }
        const OFFER = this._interval && KIND === 0 ? readOffer(R) : void 0;
        R.end();
        if (TICK2 <= this.tick + this.profile.stateHistorySize && TICK2 >= Math.max(0, this.tick - this.profile.stateHistorySize + 1)) {
          PEER.hashes.set(TICK2, {
            kind: KIND,
            offer: OFFER,
            hash: HASH_LOCAL,
            inputHash: INPUT_HASH
          });
        }
      } else if (TYPE_LOCAL === TYPE.REQUEST) {
        const TICK2 = R.u32();
        const OFFER = this._interval ? readOffer(R) : void 0;
        R.end();
        this._sendSnapshot(PEER, TICK2, OFFER);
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
      const INPUT_LOCAL = r.rawView(SIZE), N2 = r.u16(), COMMANDS = N2 ? [] : NO_COMMANDS;
      if (N2 > this.profile.maxPendingCommands) {
        throw new RangeError("command count");
      }
      let previous = 0;
      for (let i = 0; i < N2; i++) {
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
        if (RESERVED && (RESERVED.executeTick !== FIRST + i || !equalBytes(RESERVED.payload, COMMAND.payload))) {
          throw new Error("canonical command moved its reserved tick");
        }
      }
      const PRIOR_RESERVATION = peer.reservations?.get(FIRST + i);
      if (PRIOR_RESERVATION?.commands.some(
        (c) => !INCOMING[i].commands.some(
          (n) => n.sequence === c.sequence && equalBytes(n.payload, c.payload)
        )
      )) {
        throw new Error("canonical command missing reservation");
      }
      const OLD = MAP.get(FIRST + i);
      if (OLD && !frameEqual(OLD, INCOMING[i])) {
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
      if (USED && T < this.tick && !frameEqual(USED, INCOMING[i])) {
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
    const TICK2 = r.u32(), CONFIRMED = r.i32(), ACK = r.i32(), ECHO = r.u32(), REPLY = r.u8();
    r.end();
    if (REPLY > 1) {
      throw new RangeError("clock reply flag");
    }
    if (TICK2 > MAX_TICK + 1 || CONFIRMED < -1 || CONFIRMED > ACK || ACK < -1 || ACK > this._through[this._local]) {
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
      peer.tick = TICK2;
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
      const DIFFERENCE2 = Math.abs(SAMPLE - peer.rtt);
      peer.rtt = peer.rtt ? peer.rtt * 0.875 + SAMPLE * 0.125 : SAMPLE;
      peer.jitter = peer.jitter * 0.75 + (peer.rtt === SAMPLE ? 0 : DIFFERENCE2 * 0.25);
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
        prior = bytes(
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
      runSimulationFrame(this.adapter, {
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
    const TICK2 = this.tick, LOCKSTEP = this.profile.mode === "lockstep";
    integer2(TICK2, "session tick limit", 0, MAX_TICK);
    if (LOCKSTEP && this._recordReplay && this._replayBytes + this._replayFrameBytes(inputs) > this.profile.maxReplayBytes) {
      this._replayFinalHash = this.localFastPath ? hashBytes(this._saveView()) : this._stateHash(this._stateAt(TICK2));
      this._recordReplay = false;
      this._event("replay-capacity");
    }
    try {
      runSimulationFrame(this.adapter, {
        tick: TICK2,
        tickRate: this.profile.tickRate,
        inputs,
        resimulating,
        ...maintenance ? { maintenance: true } : {}
      });
      const INPUT_HASH = this.localFastPath ? this._inputHash : this._hashInputFrame(TICK2, inputs, this._inputHash);
      const COMMAND_SEQUENCES = executedSequences(this._commandSequences, inputs);
      if (!this.localFastPath && (resimulating ? TICK2 + 1 === repairTick : this._checkpointDue(TICK2 + 1))) {
        const STATE = this._save();
        this._history.put({
          tick: TICK2 + 1,
          bytes: STATE,
          inputHash: INPUT_HASH,
          commandSequences: COMMAND_SEQUENCES
        });
      }
      if (!LOCKSTEP) {
        this._used.set(TICK2, inputs);
      }
      if (this.localFastPath && this._recordReplay) {
        this._replay.push(TICK2, inputs);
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
          this._restoreUsed(this._baseAt(TICK2), TICK2);
        } else if (LOCKSTEP) {
          this._restoreConfirmedBoundary(TICK2);
        }
        if (LOCKSTEP) {
          this._currentState = {
            tick: TICK2,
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
        replayTicks(FROM, TARGET, (tick) => {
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
    const W = beginPacket(TYPE.HASH, this._nextSequence(), this._wireTag);
    W.u32(state.tick);
    W.u32(this._stateHash(state));
    W.u32(state.inputHash);
    if (this._interval) {
      W.u8(kind);
      if (kind === 0) {
        writeOffer(W, this._checkpointOffer(state.tick));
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
      for (const [TICK2, REMOTE] of PEER.hashes) {
        if (TICK2 > Math.min(this.tick, this.confirmedTick + 1)) {
          continue;
        }
        const LOCAL = this._history.get(TICK2);
        if (!LOCAL) {
          if (this._interval) {
            const COMMON = REMOTE.offer && this._commonCheckpoint(TICK2, REMOTE.offer);
            if (COMMON && COMMON.tick > PEER.lastCompared) {
              if (!this._queueHash(PEER, COMMON, 1)) {
                continue;
              }
            } else {
              this._event("checkpoint-deferred", { peerId: PEER.id, at: TICK2 });
            }
          }
          PEER.hashes.delete(TICK2);
          continue;
        }
        if (REMOTE.kind === 1 && !this._queueHash(PEER, LOCAL, 2)) {
          continue;
        }
        if (this._interval && TICK2 <= PEER.lastCompared) {
          PEER.hashes.delete(TICK2);
          continue;
        }
        if (LOCAL.inputHash !== REMOTE.inputHash) {
          PEER.hashes.delete(TICK2);
          this._event("input-history-mismatch", {
            peerId: PEER.id,
            at: TICK2
          });
          if (this.profile.mode === "lockstep") {
            this._fail("desync-unrecoverable", {
              reason: "input-history-mismatch",
              peerId: PEER.id,
              at: TICK2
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
              at: TICK2
            });
          }
          if (this._roomRecovery) {
            this._roomRecovery(TICK2);
            PEER.hashes.delete(TICK2);
          } else if (this.localPlayerId === this.authorityPlayerId || this.requestResync(TICK2)) {
            PEER.hashes.delete(TICK2);
          }
        } else {
          PEER.lastCompared = TICK2;
          PEER.hashes.delete(TICK2);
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
    integer2(tick, "bootstrap confirmed boundary", 0, this.confirmedBoundary);
    integer2(checkpointAtOrBefore, "bootstrap checkpoint boundary", 0, tick);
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
          ...copyFrame(FRAME),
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
    if (this.closed || this._failure || this.resimulating || !bootstrap || bootstrap.tick < this.confirmedBoundary || bootstrap.tick - bootstrap.checkpoint?.tick > this.profile.stateHistorySize || !Array.isArray(bootstrap.frames) || bootstrap.frames.length !== bootstrap.tick - bootstrap.checkpoint.tick || !equalIds(bootstrap.players, this.players)) {
      throw new Error("resume bootstrap boundary");
    }
    const CHECKPOINT_TICK = bootstrap.checkpoint.tick;
    if (CHECKPOINT_TICK > this.confirmedBoundary) {
      throw new Error("unconfirmed bootstrap checkpoint");
    }
    const BASE = this._interval ? this._stateAt(CHECKPOINT_TICK) : this._history.get(CHECKPOINT_TICK);
    if (!BASE || BASE.tick > this.confirmedBoundary || this._stateHash(BASE) !== bootstrap.checkpoint.hash || !equalBytes(BASE.bytes, bytes(bootstrap.checkpoint.bytes))) {
      throw new Error("resume checkpoint does not match retained agreement");
    }
    const SEQUENCES = BASE.commandSequences ? new Map(BASE.commandSequences) : new Map(Object.entries(this.getCommandSequences(BASE.tick)));
    for (let i = 0; i < bootstrap.frames.length; i++) {
      const FRAME = bootstrap.frames[i], TICK2 = BASE.tick + i;
      if (FRAME.tick !== TICK2 || FRAME.inputs?.length !== this.players.length) {
        throw new Error("resume input suffix shape");
      }
      for (let p = 0; p < this.players.length; p++) {
        const ID2 = this.players[p], INCOMING = FRAME.inputs[p], KNOWN = this._inputs[p].get(TICK2);
        if (INCOMING?.playerId !== ID2 || INCOMING.predicted || !Array.isArray(INCOMING.commands) || !KNOWN && (TICK2 < this.confirmedBoundary || ID2 === this.localPlayerId) || KNOWN && !frameEqual(KNOWN, INCOMING)) {
          throw new Error("resume input conflicts with retained agreement");
        }
        for (const COMMAND of INCOMING.commands) {
          SEQUENCES.set(ID2, Math.max(SEQUENCES.get(ID2), COMMAND.sequence));
        }
      }
    }
    for (const ID2 of this.players) {
      if (bootstrap.commandSequences?.[ID2] !== SEQUENCES.get(ID2)) {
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
    integer2(tick, "recovery tick", 0, Math.min(this.tick, this.confirmedTick + 1));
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
    const W = beginPacket(TYPE.REQUEST, this._nextSequence(), this._wireTag);
    W.u32(tick);
    const OFFER = this._interval ? this._checkpointOffer(tick) : void 0;
    if (OFFER) {
      writeOffer(W, OFFER);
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
    const BEGIN = beginPacket(TYPE.BEGIN, this._nextSequence(), this._wireTag);
    BEGIN.u32(TRANSFER);
    BEGIN.u32(tick);
    BEGIN.u32(STATE.bytes.length);
    BEGIN.u32(this._stateHash(STATE));
    BEGIN.u32(STATE.inputHash);
    BEGIN.u16(COUNT);
    const PACKETS = [BEGIN.finish()];
    let total = PACKETS[0].length;
    for (let i = 0; i < COUNT; i++) {
      const W = beginPacket(TYPE.CHUNK, this._nextSequence(), this._wireTag);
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
    const TRANSFER = r.u32(), TICK2 = r.u32(), TOTAL = r.u32(), HASH_LOCAL = r.u32(), INPUT_HASH = r.u32(), COUNT = r.u16();
    r.end();
    const BUSY = this._incomingSnapshot;
    if (BUSY) {
      if (peer.id === this.authorityPlayerId && TRANSFER === BUSY.transfer && TICK2 === BUSY.tick && TOTAL === BUSY.total && HASH_LOCAL === BUSY.hash && INPUT_HASH === BUSY.inputHash && COUNT === BUSY.count) {
        return;
      }
      throw new Error("another snapshot candidate is active");
    }
    if (peer.id !== this.authorityPlayerId || !this._requestedRecovery || (this._requestedRecovery.offer ? !advertised(this._requestedRecovery.offer, this._requestedRecovery.tick, TICK2) : this._requestedRecovery.tick !== TICK2) || INPUT_HASH !== this._history.get(TICK2)?.inputHash || !this._history.get(TICK2) || TICK2 > this.confirmedTick + 1 || !TOTAL || TOTAL > this.profile.maxSnapshotBytes || COUNT !== Math.ceil(TOTAL / SNAP_CHUNK_BYTES) || this._incomingSnapshot) {
      throw new Error("snapshot candidate metadata");
    }
    this._incomingSnapshot = {
      transfer: TRANSFER,
      tick: TICK2,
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
      if (!equalBytes(CANDIDATE.bytes.subarray(START, START + EXPECTED), CHUNK_LOCAL)) {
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
    if (this.resimulating || !this._history.get(candidate.tick) || hashBytes(candidate.bytes) !== candidate.hash) {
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
      if (!equalBytes(this._saveView(), candidate.bytes)) {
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
        runSimulationFrame(this.adapter, {
          tick: T,
          tickRate: this.profile.tickRate,
          inputs: INPUTS,
          resimulating: true,
          recovering: true
        });
        JOB.inputHash = this._hashInputFrame(T, INPUTS, JOB.inputHash);
        JOB.commandSequences = executedSequences(JOB.commandSequences, INPUTS);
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
          JOB.replayFinalHash = hashBytes(this._saveView());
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
      const N2 = this._replayFrameBytes(FRAMES);
      if (this._replayBytes + N2 > this.profile.maxReplayBytes) {
        this._replayFinalHash = this._stateHash(
          this._replayFinalState ?? (this._interval ? this._stateAt(t) : void 0)
        );
        this._replayFinalState = null;
        this._recordReplay = false;
        this._event("replay-capacity");
        return;
      }
      this._replay.push(t, FRAMES);
      this._replayBytes += N2;
      this._replayFinalState = this._history.get(t + 1);
    }
  }
  exportSyncTestFrames({ maxFrames = 32 } = {}) {
    if (this.localFastPath) {
      throw new Error("replay unavailable in local fast path");
    }
    integer2(maxFrames, "maxFrames", 1, 256);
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
          ...copyFrame(x),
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
    const TICK2 = Math.min(this._replay.ticks, ticks);
    const HASH_LOCAL = TICK2 < this._replay.ticks ? this._stateHash(this._stateAt(TICK2)) : this.localFastPath ? this._recordReplay ? hashBytes(this._saveView()) : this._replayFinalHash : this._stateHash(this._stateAt(TICK2)) ?? this._stateHash(this._replayFinalState) ?? this._replayFinalHash;
    if (TICK2 > 0 && HASH_LOCAL === void 0) {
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
      ...this._replay.export(TICK2),
      tick: TICK2,
      hash: HASH_LOCAL ?? hashBytes(this._initialState),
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
var MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

// modules/simloop/rates.js
var RATE_NAMES = ["baseHz", "tickRate", "inputHz"];
var DERIVED_NAMES = ["simulationDivisor", "inputDivisor"];
function clockRates(rates = {}) {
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
function createLoop({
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
  if (!session || typeof session.poll !== "function" || typeof session.advance !== "function") {
    throw new TypeError("session capability");
  }
  for (const CALLBACK of [
    getInput,
    render,
    beforeFrame,
    canAdvance,
    canObserveInput,
    onAdvance,
    onPreviewError,
    onError,
    onInputRelease,
    onBacklogDrop
  ]) {
    if (typeof CALLBACK !== "function") {
      throw new TypeError("loop callback");
    }
  }
  if (backlogPolicy !== "drop" && backlogPolicy !== "retain" && backlogPolicy !== "defer") {
    throw new RangeError("backlogPolicy");
  }
  if (!Number.isInteger(maxBacklogTicks) || maxBacklogTicks < 1 || maxBacklogTicks > 8192) {
    throw new RangeError("maxBacklogTicks");
  }
  const HAS_SUBMISSION = typeof session.submitInput === "function";
  const CONFIGURED_RATES = rates === void 0 ? null : clockRates({
    ...rates,
    tickRate: session.profile.tickRate
  });
  const PACER = frame === void 0 ? null : new FramePacer(frame);
  const QUANTUM = 1e3 / session.profile.tickRate;
  const MAX_BACKLOG_MS = QUANTUM * maxBacklogTicks;
  const REPORT_BACKLOG_DROP = (elapsedMs, droppedMs, timestamp, reason) => {
    if (droppedMs <= 0) {
      return;
    }
    onBacklogDrop({
      elapsedMs,
      droppedMs,
      droppedTicks: Math.floor(droppedMs / QUANTUM),
      timestamp,
      reason
    });
  };
  let running = false;
  let handle;
  let last;
  let accumulator = 0;
  let generation = 0;
  let timingGeneration = 0;
  let frameAt = null;
  if (inputPreview && typeof inputPreview.observe !== "function") {
    throw new TypeError("inputPreview observation capability");
  }
  let inputSequence = 0;
  let commandObservation = 0;
  let observedAt = -Infinity;
  let cached = null;
  let captureEpoch = -1;
  let captureBaseTick = -1;
  let captureSequence = -1;
  const OBSERVED_COMMANDS = [];
  const OBSERVE_INPUT = (timestamp) => {
    if (!Number.isFinite(timestamp)) {
      throw new TypeError("input observation timestamp");
    }
    if (!canObserveInput()) {
      cached = null;
      inputPreview?.clear?.();
      return null;
    }
    const SAMPLED = getInput(), PACKET = SAMPLED && typeof SAMPLED === "object" && !ArrayBuffer.isView(SAMPLED) && Object.hasOwn(SAMPLED, "input");
    const INPUT = PACKET ? SAMPLED.input : SAMPLED, COMMANDS = PACKET ? SAMPLED.commands ?? [] : [];
    if (!Array.isArray(COMMANDS)) {
      throw new TypeError("input packet commands");
    }
    const HELD = OBSERVED_COMMANDS;
    if (HELD.length + COMMANDS.length > 64) {
      throw new RangeError("unsubmitted input command capacity");
    }
    for (const COMMAND of COMMANDS) {
      if (!COMMAND || COMMAND.payload === void 0) {
        throw new TypeError("command payload required");
      }
      HELD.push({
        observationId: ++commandObservation,
        sequence: null,
        payload: COMMAND.payload.slice?.() ?? structuredClone(COMMAND.payload)
      });
    }
    cached = {
      input: INPUT.slice?.() ?? structuredClone(INPUT),
      commands: HELD,
      predict: !PACKET || SAMPLED.predict !== false || HELD.length > 0 || inputPreview?.active === true,
      continuationKey: PACKET ? SAMPLED.continuationKey : void 0,
      sequence: ++inputSequence
    };
    observedAt = timestamp;
    if (HAS_SUBMISSION) {
      const PENDING = HELD.filter((command) => command.sequence === null);
      const SUBMISSION = session.submitInput(cached.input, {
        commands: PENDING.map((command) => command.payload)
      });
      if (SUBMISSION.commandSequences.length !== PENDING.length) {
        throw new Error("input submission command receipt");
      }
      for (let i = 0; i < PENDING.length; i++) {
        PENDING[i].sequence = SUBMISSION.commandSequences[i];
      }
    }
    if (inputPreview && PACKET && SAMPLED.predict === false && !HELD.length && !inputPreview.active) {
      inputPreview.cancelObservation?.(Math.max(timestamp, performance.now()));
    } else if (inputPreview?.enabled !== false && inputPreview) {
      try {
        inputPreview.observe(cached.input, {
          sequence: cached.sequence,
          tick: session.tick,
          epoch: session.epoch ?? 0,
          continuationKey: cached.continuationKey,
          timeMs: Math.max(timestamp, globalThis.performance?.now?.() ?? timestamp),
          commands: cached.commands
        });
      } catch (error) {
        inputPreview.clear?.();
        onPreviewError(error);
      }
    }
    return cached;
  };
  const RESET_TIMING = (clearPreview = true) => {
    timingGeneration++;
    last = void 0;
    accumulator = 0;
    if (clearPreview) {
      cached = null;
      observedAt = -Infinity;
      inputPreview?.clear?.();
    }
  };
  const RELEASE = () => {
    try {
      onInputRelease();
      session.releaseInput();
      cached = null;
      observedAt = -Infinity;
      inputPreview?.clear?.();
    } catch (error) {
      STOP();
      onError(error);
    }
  };
  const HIDDEN = () => {
    if (globalThis.document?.hidden) {
      RELEASE();
      RESET_TIMING();
    }
  };
  const STOP = () => {
    generation++;
    running = false;
    if (handle !== void 0) {
      cancelFrame?.(handle);
    }
    handle = void 0;
    inputPreview?.clear?.();
    PACER?.rebase();
    globalThis.removeEventListener?.("blur", RELEASE);
    globalThis.document?.removeEventListener("visibilitychange", HIDDEN);
  };
  const RENDER_FRAME = (timestamp) => {
    if (timestamp !== void 0) {
      if (!Number.isFinite(timestamp)) {
        throw new TypeError("frame timestamp");
      }
      frameAt = timestamp;
    }
    render({
      session,
      alpha: Math.min(1, accumulator / QUANTUM),
      resimulating: session.resimulating,
      frameTimeMs: frameAt
    });
  };
  const PULSE = (timestamp, { render: shouldRender = true, input: shouldSampleInput = true } = {}, frameTimestamp = timestamp) => {
    const CURRENT = generation;
    try {
      if (!Number.isFinite(timestamp)) {
        throw new TypeError("frame timestamp");
      }
      if (backlogPolicy === "retain" && last !== void 0 && timestamp < last) {
        throw new RangeError("retained loop timestamp cannot regress");
      }
      if (backlogPolicy === "defer" && last !== void 0 && timestamp < last) {
        throw new RangeError("deferred loop timestamp cannot regress");
      }
      beforeFrame(timestamp);
      if (CURRENT !== generation) {
        return;
      }
      const TIMING = timingGeneration;
      if (last === void 0) {
        last = timestamp;
      }
      const ELAPSED = Math.max(0, timestamp - last);
      if (backlogPolicy === "drop" && ELAPSED > MAX_BACKLOG_MS) {
        const DROPPED_MS = accumulator + ELAPSED;
        accumulator = 0;
        last = timestamp;
        if (typeof inputPreview?.clockGap === "function") {
          inputPreview.clockGap();
        } else {
          inputPreview?.clear?.();
        }
        REPORT_BACKLOG_DROP(ELAPSED, DROPPED_MS, timestamp, "clock-gap");
      } else if (backlogPolicy === "defer" && ELAPSED > MAX_BACKLOG_MS) {
        const DROPPED_MS = accumulator + ELAPSED;
        accumulator = 0;
        last = timestamp;
        if (typeof inputPreview?.clockGap === "function") {
          inputPreview.clockGap();
        } else {
          inputPreview?.clear?.();
        }
        REPORT_BACKLOG_DROP(ELAPSED, DROPPED_MS, timestamp, "clock-gap");
      } else {
        if (backlogPolicy === "retain") {
          accumulator += ELAPSED;
        } else if (backlogPolicy === "defer") {
          const ACCUMULATED_MS = accumulator + ELAPSED;
          if (ACCUMULATED_MS > MAX_BACKLOG_MS) {
            const DROPPED_MS = ACCUMULATED_MS - MAX_BACKLOG_MS;
            accumulator = MAX_BACKLOG_MS;
            if (typeof inputPreview?.clockGap === "function") {
              inputPreview.clockGap();
            } else {
              inputPreview?.clear?.();
            }
            REPORT_BACKLOG_DROP(ELAPSED, DROPPED_MS, timestamp, "backlog-overflow");
          } else {
            accumulator = ACCUMULATED_MS;
          }
        } else {
          const CLAMPED_ELAPSED = Math.min(250, ELAPSED), ACCUMULATED_MS = accumulator + CLAMPED_ELAPSED, MAX_CATCHUP_MS = QUANTUM * session.profile.maxCatchupSteps, INPUT_DROPPED_MS = ELAPSED - CLAMPED_ELAPSED, BACKLOG_DROPPED_MS = Math.max(0, ACCUMULATED_MS - MAX_CATCHUP_MS);
          accumulator = Math.min(ACCUMULATED_MS, MAX_CATCHUP_MS);
          REPORT_BACKLOG_DROP(ELAPSED, INPUT_DROPPED_MS, timestamp, "input-dt-clamp");
          REPORT_BACKLOG_DROP(ELAPSED, BACKLOG_DROPPED_MS, timestamp, "backlog-overflow");
        }
        last = timestamp;
      }
      if (!Number.isFinite(accumulator) || accumulator > Number.MAX_SAFE_INTEGER) {
        throw new RangeError("loop backlog exceeds safe milliseconds");
      }
      session.poll();
      if (CURRENT !== generation || TIMING !== timingGeneration) {
        return;
      }
      if (shouldSampleInput && (inputPreview || HAS_SUBMISSION) && (!cached || timestamp - observedAt >= QUANTUM)) {
        OBSERVE_INPUT(timestamp);
      }
      let work = 0;
      while (!session.closed && !session.resimulating && work < session.profile.maxCatchupSteps) {
        const PACE = session.pace ?? session.metrics.pace;
        if (accumulator + 1e-7 < QUANTUM * PACE) {
          break;
        }
        const ALLOWED = canAdvance();
        if (CURRENT !== generation || TIMING !== timingGeneration) {
          return;
        }
        if (!ALLOWED) {
          if (backlogPolicy === "drop") {
            const DROPPED_MS = Math.max(0, accumulator - QUANTUM);
            accumulator = Math.min(accumulator, QUANTUM);
            REPORT_BACKLOG_DROP(ELAPSED, DROPPED_MS, timestamp, "drop-policy");
          }
          break;
        }
        const SAMPLED = inputPreview || HAS_SUBMISSION || !shouldSampleInput ? cached ?? (shouldSampleInput ? OBSERVE_INPUT(timestamp) : null) : getInput();
        if (!SAMPLED) {
          break;
        }
        if (CURRENT !== generation || TIMING !== timingGeneration) {
          return;
        }
        const PACKET = SAMPLED && typeof SAMPLED === "object" && !ArrayBuffer.isView(SAMPLED) && !(SAMPLED instanceof ArrayBuffer) && Object.hasOwn(SAMPLED, "input");
        const INPUT_VALUE = PACKET ? SAMPLED.input : SAMPLED;
        const INPUT = inputPreview && inputPreview.enabled !== false && ArrayBuffer.isView(INPUT_VALUE) ? new INPUT_VALUE.constructor(INPUT_VALUE) : INPUT_VALUE;
        if (PACKET) {
          const COMMANDS = SAMPLED.commands ?? [];
          if (!Array.isArray(COMMANDS)) {
            throw new TypeError("input packet commands must be an array");
          }
          if (COMMANDS.length && typeof session.queueCommand !== "function") {
            throw new TypeError("session does not support queued input commands");
          }
          for (const COMMAND of COMMANDS) {
            if (!COMMAND || COMMAND.payload === void 0) {
              throw new TypeError("input command payload required");
            }
            const PAYLOAD = ArrayBuffer.isView(COMMAND.payload) ? new COMMAND.payload.constructor(COMMAND.payload) : COMMAND.payload;
            if ((inputPreview || HAS_SUBMISSION || !shouldSampleInput) && COMMAND.sequence !== null && COMMAND.sequence !== void 0) {
              continue;
            }
            const SEQUENCE = session.queueCommand(PAYLOAD);
            if (!Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0) {
              throw new TypeError("session command sequence");
            }
            if (inputPreview || HAS_SUBMISSION || !shouldSampleInput) {
              COMMAND.sequence = SEQUENCE;
            }
          }
        }
        if (!inputPreview && !HAS_SUBMISSION && !shouldSampleInput) {
          OBSERVED_COMMANDS.length = 0;
        }
        const RESULT = session.advance(INPUT);
        work++;
        let submission;
        if (inputPreview || HAS_SUBMISSION) {
          const LATEST = session.localCaptureSequence;
          const EPOCH = LATEST === null ? -1 : session.epoch ?? 0, BASE_TICK = LATEST === null ? -1 : session.baseTick ?? 0;
          if (EPOCH !== captureEpoch || BASE_TICK !== captureBaseTick) {
            captureEpoch = EPOCH;
            captureBaseTick = BASE_TICK;
            captureSequence = -1;
          }
          const CAPTURES = LATEST !== null && LATEST > captureSequence ? session.readLocalCaptures(captureSequence, []) : NO_CAPTURES;
          for (let k = 0; k < CAPTURES.length; k++) {
            const CAPTURE = CAPTURES[k];
            captureSequence = CAPTURE.sequence;
            submission = {
              ...CAPTURE,
              predict: cached?.predict !== false,
              boundaryTick: session.tick,
              epoch: EPOCH,
              timeMs: Math.max(timestamp, performance.now())
            };
            const COMMANDS = CAPTURE.commands;
            for (let c = 0; c < COMMANDS.length; c++) {
              COMMANDS[c].observationId = cached?.commands.find(
                (o) => o.sequence === COMMANDS[c].sequence
              )?.observationId;
            }
            try {
              inputPreview?.commit(submission, submission.timeMs);
            } catch (error) {
              inputPreview.clear?.();
              onPreviewError(error);
            }
            if (COMMANDS.length) {
              for (let i = OBSERVED_COMMANDS.length - 1; i >= 0; i--) {
                for (let c = 0; c < COMMANDS.length; c++) {
                  if (COMMANDS[c].sequence === OBSERVED_COMMANDS[i].sequence) {
                    OBSERVED_COMMANDS.splice(i, 1);
                    break;
                  }
                }
              }
            }
          }
        }
        if (TIMING !== timingGeneration) {
          return;
        }
        if (RESULT.status === "advanced") {
          accumulator = Math.max(0, accumulator - QUANTUM * PACE);
        } else if (backlogPolicy === "drop") {
          const DROPPED_MS = Math.max(0, accumulator - QUANTUM);
          accumulator = Math.min(accumulator, QUANTUM);
          REPORT_BACKLOG_DROP(ELAPSED, DROPPED_MS, timestamp, "drop-policy");
        }
        if (CURRENT !== generation) {
          return;
        }
        onAdvance(RESULT, submission, last - accumulator);
        if (CURRENT !== generation || TIMING !== timingGeneration) {
          return;
        }
        if (RESULT.status !== "advanced") {
          break;
        }
      }
      if (shouldRender) {
        RENDER_FRAME(frameTimestamp);
        return true;
      }
    } catch (error) {
      if (CURRENT === generation) {
        STOP();
      }
      onError(error);
    }
  };
  const FRAME_STEP = (timestamp) => {
    if (PACER && !PACER.accept(timestamp)) {
      return false;
    }
    const TICK_AT = last !== void 0 && timestamp < last ? last : timestamp;
    if (inputPreview || HAS_SUBMISSION) {
      OBSERVE_INPUT(TICK_AT);
    }
    return PULSE(TICK_AT, void 0, timestamp) === true;
  };
  const START = () => {
    if (running) {
      return;
    }
    if (typeof requestFrame !== "function" || typeof cancelFrame !== "function") {
      throw new TypeError("frame scheduler");
    }
    running = true;
    RESET_TIMING(false);
    const CURRENT = ++generation;
    const FRAME = (timestamp) => {
      if (!running || CURRENT !== generation) {
        return;
      }
      FRAME_STEP(timestamp);
      if (running && CURRENT === generation) {
        handle = requestFrame(FRAME);
      }
    };
    globalThis.addEventListener?.("blur", RELEASE);
    globalThis.document?.addEventListener("visibilitychange", HIDDEN);
    handle = requestFrame(FRAME);
  };
  const FLUSH_INPUT = (timestamp) => OBSERVE_INPUT(timestamp);
  const POLL_INPUT = (timestamp) => {
    const SAMPLE = OBSERVE_INPUT(timestamp);
    session.poll();
    return SAMPLE;
  };
  return {
    get simulationTimeMs() {
      return last === void 0 ? null : last - accumulator;
    },
    get rates() {
      return CONFIGURED_RATES;
    },
    get nextDeadlineMs() {
      return last === void 0 ? null : last + Math.max(0, QUANTUM * (session.pace ?? session.metrics.pace) - accumulator);
    },
    start: START,
    stop: STOP,
    pulse(timestamp, options) {
      PULSE(timestamp, options);
    },
    frame: FRAME_STEP,
    render: RENDER_FRAME,
    observeInput: OBSERVE_INPUT,
    flushInput: FLUSH_INPUT,
    pollInput: POLL_INPUT,
    releaseInput: RELEASE,
    resetTiming: RESET_TIMING,
    get running() {
      return running;
    }
  };
}

// modules/multiplayer/star-rollback.js
var EMPTY2 = Object.freeze([]);
function equalCommands(a, b) {
  return a.length === b.length && a.every((command, index) => {
    const OTHER = b[index];
    return command.playerId === OTHER.playerId && command.sequence === OTHER.sequence && command.payload.length === OTHER.payload.length && command.payload.every((byte, offset) => byte === OTHER.payload[offset]);
  });
}
function copyCommand(command) {
  return { ...command, payload: Uint8Array.from(command.payload) };
}
var DEFAULT_CONFIRMED_INTERVAL = 3;
function validateStarRollbackAdapter(adapter) {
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
var StarRollbackReplica = class {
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
    this.#graphMode = validateStarRollbackAdapter(adapter);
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
    this.#replica = createRegionInputReplica({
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
    const TICK2 = this.#tick;
    if (this.#snapshot && (TICK2 <= this.#anchorTick || TICK2 % this.#confirmedSnapshotIntervalTicks !== 0 || this.#provisional.has(TICK2))) {
      throw new Error("Duplicate or off-grid snapshot");
    }
    const UNCONFIRMED = TICK2 > this.confirmedBoundary;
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
      const BYTES = Math.ceil(SIZE ?? 0);
      if (retained + BYTES > LIMIT) {
        throw Object.assign(new RangeError("star rollback graph history byte budget"), {
          code: "history-capacity",
          requiredBytes: retained + BYTES,
          maxHistoryBytes: LIMIT,
          maxGraphHistoryBytes: LIMIT,
          snapshotBytes: BYTES
        });
      }
      record = { tick: TICK2, graph: GRAPH, size: BYTES };
    } else {
      const BYTES = this.#adapter.save();
      if (!(BYTES instanceof Uint8Array)) {
        throw new TypeError("Star rollback save must return Uint8Array bytes");
      }
      assertStateBudget(retained + BYTES.length, this.#maxHistoryBytes, BYTES.length);
      const SPARE = this.#byteBuffer;
      this.#byteBuffer = void 0;
      const COPY = SPARE?.length === BYTES.length ? SPARE : new Uint8Array(BYTES.length);
      COPY.set(BYTES);
      record = { tick: TICK2, bytes: COPY, size: COPY.length };
    }
    if (provisional) {
      this.#provisional.set(TICK2, record);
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
    for (const [TICK2, RECORD] of this.#provisional) {
      if (TICK2 > dirty) {
        this.#provisional.delete(TICK2);
      } else if (TICK2 <= boundary) {
        latest = RECORD;
        this.#provisional.delete(TICK2);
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
      const TICK2 = boundary - boundary % CHECKSUM;
      if (TICK2 > this.#anchorTick) {
        return TICK2;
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
    const BYTES = this.#graphMode ? this.#adapter.exportConfirmed(this.#adapter.saveGraph()) : this.#adapter.save();
    if (!(BYTES instanceof Uint8Array)) {
      throw new TypeError("Exact export must return Uint8Array bytes");
    }
    return { tick: this.#tick, bytes: Uint8Array.from(BYTES) };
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
    const BYTES = this.#graphMode ? this.#adapter.exportConfirmed(this.#snapshot.graph) : this.#snapshot.bytes;
    if (!(BYTES instanceof Uint8Array)) {
      throw new TypeError("exportConfirmed must return Uint8Array bytes");
    }
    return { tick: this.#anchorTick, bytes: Uint8Array.from(BYTES) };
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
      const TICK2 = RESERVED ? REQUESTED : Math.max(this.#tick, this.#replica.sealedThrough + LEAD);
      const LIMIT = this.confirmedBoundary + this.#window;
      const AT_LIVE_LIMIT = this.#primeHeadroomTicks > 0 && TICK2 === this.#tick && TICK2 === LIMIT;
      if (TICK2 >= LIMIT && !AT_LIVE_LIMIT || TICK2 >= this.#replica.stopTick || !this.#replica.isPlayerActive(this.#playerId, TICK2)) {
        return true;
      }
      const ROW = this.#pending.get(TICK2) ?? [];
      let queued = 0;
      for (const COMMANDS of this.#pending.values()) {
        queued += COMMANDS.length;
      }
      if (queued < this.#replica.limits.maxPendingCommands) {
        ROW.push({ tick: TICK2, playerId: this.#playerId, sequence, payload: OWNED });
        this.#pending.set(TICK2, ROW);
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
    for (const [TICK2, COMMANDS] of BUFFER.byTick) {
      if (TICK2 < boundary || TICK2 >= this.#replica.stopTick) {
        BUFFER.byTick.delete(TICK2);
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
    for (const { sequence: SEQUENCE, tick: TICK2 } of QUEUED) {
      this.#applyReceipt(SEQUENCE, TICK2);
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
    this.#adapter.step({ tick, commands: commands.map(copyCommand), predicted, resimulating });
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
      for (const TICK2 of this.#pending.keys()) {
        target = Math.max(target, TICK2 + 1);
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
    for (const TICK2 of this.#predicted.keys()) {
      if (TICK2 >= tick) {
        this.#predicted.delete(TICK2);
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
    for (const [TICK2, COMMANDS] of this.#pending) {
      if (TICK2 < boundary || TICK2 >= this.#replica.stopTick) {
        this.#pending.delete(TICK2);
      } else if (lastConfirmedSequence >= 0) {
        const LEFT = COMMANDS.filter((command) => command.sequence > lastConfirmedSequence);
        if (LEFT.length !== COMMANDS.length) {
          dirtyFrom = Math.min(dirtyFrom, TICK2 < this.#tick ? TICK2 : Infinity);
          if (LEFT.length) {
            this.#pending.set(TICK2, LEFT);
          } else {
            this.#pending.delete(TICK2);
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
      for (const { tick: TICK2, commands: COMMANDS } of SEALED) {
        if (TICK2 < this.#tick && !equalCommands(this.#predicted.get(TICK2) ?? EMPTY2, COMMANDS)) {
          from = Math.min(from, TICK2);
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
        for (const TICK2 of this.#provisional.keys()) {
          if (TICK2 <= from && TICK2 > restoreTick) {
            restoreTick = TICK2;
          }
        }
        this.#restore(restoreTick);
        this.#onEvent?.({ type: "rollback", from: restoreTick, target: TARGET });
        this.#replayConfirmedTail(BOUNDARY, this.#repairTick(BOUNDARY));
        replayTicks(this.#tick, TARGET, (tick) => {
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
        for (const TICK2 of this.#predicted.keys()) {
          if (TICK2 < BOUNDARY) {
            this.#predicted.delete(TICK2);
          }
        }
        for (const FRAME of SEALED) {
          this.#onConfirmed?.({ tick: FRAME.tick, commands: FRAME.commands.map(copyCommand) });
        }
      }
      let count = SEALED.length;
      this.#sealed = SEALED;
      while (this.#tick === this.confirmedBoundary && count < maxSteps && (count === 0 || nowMs() - START < budgetMs) && this.#replica.advance(this.#replica.sealedThrough, 1)) {
        const FRAME = SEALED.at(-1);
        this.#retirePending(this.confirmedBoundary, this.#lastLocalSequence(FRAME.commands));
        this.#advanceConfirmed(FRAME.tick, FRAME.commands);
        this.#onConfirmed?.({ tick: FRAME.tick, commands: FRAME.commands.map(copyCommand) });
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
function measureTickHeadroom(nowMs, needsTickAtMs, pendingTicks = 0) {
  if (!Number.isFinite(nowMs) || !Number.isFinite(needsTickAtMs) || !Number.isSafeInteger(pendingTicks) || pendingTicks < 0) {
    return null;
  }
  const REMAINING = needsTickAtMs - nowMs;
  return pendingTicks > 0 ? Math.max(0, REMAINING) : REMAINING;
}
var N = (value) => Number.isFinite(value) && value >= 0 ? value : null;
var TICK = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
var DIFFERENCE = (a, b) => a === null || b === null ? null : Math.max(0, a - b);
var ROUND = (value) => value === null ? "—" : String(Math.round(value));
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
    const DISPLAY = N(displayedTick);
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
    const RECEIVED = TICK(data.receivedTick);
    const APPLIED = TICK(data.appliedTick);
    const SAME_AUTHORITY = data.epoch != null && data.server?.epoch === data.epoch && Number.isFinite(data.server.at) && now >= data.server.at && now - data.server.at <= this.serverFreshMs;
    const CONFIRMED = SAME_AUTHORITY ? TICK(data.server.confirmedTick) : null;
    const SERVER = CONFIRMED === null ? null : Math.max(CONFIRMED, RECEIVED ?? 0);
    const BACKLOG = DIFFERENCE(RECEIVED, APPLIED);
    const BEHIND = DIFFERENCE(SERVER, APPLIED);
    const DISPLAY = data.interpolated === false ? APPLIED : this.lastFrame?.display ?? null;
    const BUFFER_MS = DIFFERENCE(APPLIED, DISPLAY) === null ? null : DIFFERENCE(APPLIED, DISPLAY) * this.tickMs;
    const ARRIVAL_AGE_MS = N(data.arrivalAgeMs);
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
    const HEADROOM = STOPPED ? null : measureTickHeadroom(now, data.needsTickAtMs, BACKLOG ?? 0);
    const GATE = SAME_AUTHORITY ? data.server.gate : null;
    const STALLED_FRAME = FRAME_P99_MS !== null && FRAME_P99_MS >= 50;
    const STALLED_ARRIVAL = ARRIVAL_AGE_MS !== null && ARRIVAL_AGE_MS >= this.tickMs * 2.5;
    let next = "healthy";
    if (STOPPED) {
      next = STOPPED;
    } else if (BACKLOG > 0 && PREV?.backlog > BACKLOG && APPLIED > PREV.applied) {
      next = "catchingUp";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2 && N(data.simulationP99Ms) !== null && data.simulationP99Ms >= this.tickMs) {
      next = "simulationSlow";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2) {
      next = "backlogged";
    } else if (GATE === "report") {
      next = "reportWait";
    } else if (GATE === "transition") {
      next = "syncing";
    } else if (STALLED_FRAME && STALLED_ARRIVAL) {
      next = "uncertain";
    } else if (SAME_AUTHORITY && N(data.server.clockTps) !== null && data.server.clockTps < 1e3 / this.tickMs * 0.8 && STALLED_ARRIVAL) {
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
      rttMs: N(data.rttMs),
      targetTps: 1e3 / this.tickMs,
      tps: TPS,
      fps: FPS,
      behind: BEHIND,
      tickHeadroomMs: HEADROOM,
      serverTick: SERVER,
      serverClock: SAME_AUTHORITY ? TICK(data.server.clock) : null,
      serverAgeMs: SAME_AUTHORITY ? now - data.server.at : null,
      receivedTick: RECEIVED,
      appliedTick: APPLIED,
      displayedTick: DISPLAY,
      backlog: BACKLOG,
      bufferMs: BUFFER_MS,
      underruns: this.underruns,
      frameP99Ms: FRAME_P99_MS,
      arrivalAgeMs: ARRIVAL_AGE_MS,
      arrivalP99Ms: N(data.arrivalP99Ms),
      simulationP99Ms: N(data.simulationP99Ms),
      responseP99Ms: N(data.responseP99Ms),
      inputApplyP99Ms: N(data.inputApplyP99Ms),
      serverPublishP99Ms: SAME_AUTHORITY ? N(data.server.publishP99Ms) : null,
      serverTps: SAME_AUTHORITY ? N(data.server.tps) : null,
      clockTps: SAME_AUTHORITY ? N(data.server.clockTps) : null,
      queueMaxMs: SAME_AUTHORITY ? N(data.server.queueMaxMs) : null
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
var MS = (value) => value === null ? "—" : `${ROUND(value)} ms`;
var REPLACE = (node, text) => {
  if (node.textContent !== text) {
    node.textContent = text;
  }
};
function mountMultiplayerStatusBadge(root, { locale = "ko", styles = true } = {}) {
  const DOC = root.ownerDocument;
  const DETAILS = DOC.createElement("details");
  DETAILS.className = "gk-multiplayer-status";
  const SUMMARY = DOC.createElement("summary");
  const LINE = DOC.createElement("span");
  LINE.className = "gk-status-line";
  SUMMARY.append(LINE);
  const MAIN_TEXT = DOC.createTextNode("");
  const HEADROOM_TEXT = DOC.createElement("span");
  LINE.append(MAIN_TEXT, HEADROOM_TEXT);
  const STYLE = styles ? DOC.createElement("style") : null;
  if (STYLE) {
    STYLE.textContent = MULTIPLAYER_STATUS_CSS;
    root.append(STYLE);
  }
  let headroomText = "—";
  let dict = locale === "ko" ? KO : EN;
  function updateHeadroom(value) {
    const AMOUNT = Number.isFinite(value) ? Math.round(value) : null;
    const LABEL = AMOUNT === null ? "—" : `${AMOUNT > 0 ? "+" : AMOUNT < 0 ? "−" : ""}${Math.abs(AMOUNT)}ms`;
    headroomText = LABEL;
    REPLACE(HEADROOM_TEXT, `TH ${LABEL}`);
    REPLACE(PAIRS.at(-1)[1], LABEL);
    const WAITING = AMOUNT !== null && AMOUNT < 0;
    if (DETAILS.hasAttribute("data-waiting") !== WAITING) {
      DETAILS.toggleAttribute("data-waiting", WAITING);
    }
  }
  const HEADING = DOC.createElement("strong");
  const LIST = DOC.createElement("dl");
  const PAIRS = Array.from(KO.rows, () => [DOC.createElement("dt"), DOC.createElement("dd")]);
  LIST.append(...PAIRS.flat());
  DETAILS.append(SUMMARY, HEADING, LIST);
  root.append(DETAILS);
  DETAILS.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && DETAILS.open) {
      DETAILS.open = false;
      SUMMARY.focus();
      event.stopPropagation();
    }
  });
  return {
    updateHeadroom,
    update(s, language = locale) {
      if (!s) {
        return;
      }
      dict = language === "ko" ? KO : EN;
      const TITLE = `${dict.label} · ${dict.ping} / TPS / FPS / ${dict.headroom}`;
      if (SUMMARY.title !== TITLE) {
        SUMMARY.title = TITLE;
        SUMMARY.setAttribute("aria-description", TITLE);
      }
      const LATENCY = s.rttMs === null ? "—" : `${ROUND(s.rttMs)}ms`;
      const GAP = s.behind === null ? "—" : s.behind === 0 ? "0" : dict.behind(s.behind);
      const LABEL = `${LATENCY} · ${ROUND(s.tps)}T/${ROUND(s.fps)}F · `;
      if (MAIN_TEXT.data !== LABEL) {
        MAIN_TEXT.data = LABEL;
      }
      updateHeadroom(s.tickHeadroomMs);
      REPLACE(HEADING, dict[s.state] ?? dict.uncertain);
      if (DETAILS.dataset.state !== s.state) {
        DETAILS.dataset.state = s.state;
      }
      const VALUES = [
        s.serverTick,
        s.receivedTick,
        s.appliedTick,
        s.displayedTick === null ? null : s.displayedTick.toFixed(1),
        s.backlog,
        s.serverClock,
        `${ROUND(s.serverTps)} / ${ROUND(s.clockTps)}`,
        MS(s.serverPublishP99Ms),
        `${MS(s.arrivalP99Ms)} / ${MS(s.arrivalAgeMs)}`,
        `${MS(s.simulationP99Ms)} / ${MS(s.frameP99Ms)}`,
        `${MS(s.bufferMs)} / ${s.underruns}`,
        `${MS(s.responseP99Ms)} / ${MS(s.inputApplyP99Ms)}`,
        MS(s.queueMaxMs),
        MS(s.serverAgeMs),
        GAP,
        `${MS(s.rttMs)} / ${ROUND(s.tps)} / ${ROUND(s.fps)}`,
        headroomText
      ];
      PAIRS.forEach(([label, value], i) => {
        REPLACE(label, dict.rows[i]);
        REPLACE(value, VALUES[i] === null ? "—" : String(VALUES[i]));
      });
    },
    close() {
      DETAILS.open = false;
    },
    dispose() {
      DETAILS.remove();
      STYLE?.remove();
    }
  };
}

// modules/multiplayer/input-bridge.js
function requireBytes(payload) {
  if (!(payload instanceof Uint8Array)) {
    throw new TypeError("Input payload must be a Uint8Array");
  }
}
function createMultiplayerInputBridge({ actions, readHeld, encodeEdge = () => null, submit, onRejected } = {}) {
  if (typeof actions?.subscribe !== "function" || typeof readHeld !== "function" || typeof encodeEdge !== "function" || typeof submit !== "function" || typeof onRejected !== "function") {
    throw new TypeError("Input bridge requires action subscription, codec, submission and rejection callbacks");
  }
  let last = null;
  let disposed = false;
  function send(kind, payload) {
    if (submit(payload) === true) {
      return true;
    }
    onRejected({ kind, payload: payload.slice() });
    return false;
  }
  function flush() {
    if (disposed) {
      return false;
    }
    const PAYLOAD = readHeld();
    requireBytes(PAYLOAD);
    if (last?.length === PAYLOAD.length && last.every((value, index) => value === PAYLOAD[index])) {
      return true;
    }
    const COPY = PAYLOAD.slice();
    if (!send("held", PAYLOAD)) {
      return false;
    }
    last = COPY;
    return true;
  }
  function command(payload) {
    if (disposed) {
      return false;
    }
    requireBytes(payload);
    if (!flush()) {
      onRejected({ kind: "edge", payload: payload.slice() });
      return false;
    }
    return send("edge", payload);
  }
  const UNSUBSCRIBE = actions.subscribe((event) => {
    if (disposed) {
      return;
    }
    const EDGE = encodeEdge(event);
    if (EDGE == null) {
      flush();
    } else {
      command(EDGE);
    }
  });
  return Object.freeze({
    flush,
    command,
    dispose() {
      if (!disposed) {
        disposed = true;
        UNSUBSCRIBE();
        last = null;
      }
    }
  });
}

// modules/multiplayer/authority-tick-clock.js
function createAuthorityTickClock({
  tickRate,
  reservationWindowTicks,
  maxSampleAgeMs = 500,
  maxRttMs = 400,
  minLeadTicks = 1,
  epoch = 0
} = {}) {
  const VALID = Number.isSafeInteger(tickRate) && tickRate >= 1 && tickRate <= 240 && Number.isSafeInteger(reservationWindowTicks) && reservationWindowTicks >= 1 && reservationWindowTicks <= 32 && Number.isFinite(maxSampleAgeMs) && maxSampleAgeMs > 0 && Number.isFinite(maxRttMs) && maxRttMs > 0 && Number.isSafeInteger(minLeadTicks) && minLeadTicks >= 0 && minLeadTicks < reservationWindowTicks && Number.isSafeInteger(epoch) && epoch >= 0;
  if (!VALID) {
    throw new RangeError("Invalid authority clock settings");
  }
  const STEP_MS = 1e3 / tickRate;
  let generation = epoch;
  let probe = null;
  let jitterMs = 0;
  function hasFreshProbe(nowMs) {
    return probe !== null && Number.isFinite(nowMs) && nowMs >= probe.receivedAtMs && nowMs - probe.receivedAtMs <= maxSampleAgeMs;
  }
  return Object.freeze({
    /** Call only after the authority connector authenticates a new epoch. */
    reset(newEpoch) {
      if (!Number.isSafeInteger(newEpoch) || newEpoch <= generation) {
        return false;
      }
      generation = newEpoch;
      probe = null;
      jitterMs = 0;
      return true;
    },
    observe({ epoch: seenEpoch, tick, sentAtMs, receivedAtMs } = {}) {
      if (seenEpoch !== generation || !Number.isSafeInteger(tick) || tick < 0 || !Number.isFinite(sentAtMs) || sentAtMs < 0 || !Number.isFinite(receivedAtMs) || receivedAtMs < sentAtMs || receivedAtMs - sentAtMs > maxRttMs || probe && (sentAtMs <= probe.sentAtMs || receivedAtMs < probe.receivedAtMs || tick < probe.tick)) {
        return false;
      }
      const RTT_MS = receivedAtMs - sentAtMs;
      if (probe) {
        jitterMs += (Math.abs(RTT_MS - probe.rttMs) - jitterMs) / 4;
      }
      probe = { tick, sentAtMs, receivedAtMs, rttMs: RTT_MS };
      return true;
    },
    /** Advisory host clock. Never advances simulation or certifies an input/tick. */
    readEstimate(nowMs) {
      if (!hasFreshProbe(nowMs)) {
        return null;
      }
      return {
        epoch: generation,
        sampledNextTick: probe.tick,
        estimatedNextTick: probe.tick + (nowMs - probe.sentAtMs - probe.rttMs / 2) / STEP_MS,
        ageMs: nowMs - probe.receivedAtMs,
        rttMs: probe.rttMs,
        jitterMs
      };
    },
    /**
     * Inclusive caller limits. Estimate a room tick at input arrival from
     * midpoint + estimated uplink + RTT variation; one native tick of
     * default lead covers unknown phase. Never exceed the newest observed
     * host admission window. No fresh/safe target returns null, not a catch-up.
     * It is a scheduling hint, never proof of remote admission; the host
     * still applies its normal late/too-far checks.
     */
    resolveTick({ lowerTick, upperTick } = {}, nowMs) {
      if (!hasFreshProbe(nowMs) || !Number.isSafeInteger(lowerTick) || lowerTick < 0 || !Number.isSafeInteger(upperTick) || lowerTick > upperTick) {
        return null;
      }
      const ARRIVAL_TICKS = Math.floor((nowMs - probe.sentAtMs + jitterMs) / STEP_MS);
      const TARGET = Math.max(lowerTick, probe.tick + ARRIVAL_TICKS + minLeadTicks);
      const MAX = Math.min(upperTick, probe.tick + reservationWindowTicks - 1);
      return Number.isSafeInteger(TARGET) && TARGET <= MAX ? TARGET : null;
    }
  });
}

// modules/multiplayer/mesh-command-wire.js
var FORMAT = 1;
var HEADER_BYTES2 = 13;
var DIGEST_BYTES = 32;
var MAX_ROWS = 256;
var MAX_SEQUENCE_BYTES = 8;
var MAX_MANIFEST_BYTES = HEADER_BYTES2 + MAX_ROWS * (1 + MAX_SEQUENCE_BYTES) + DIGEST_BYTES;
var UINT32_MAX = 4294967295;
function uint(value, max) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError("Mesh command wire integer outside range");
  }
  return value;
}
function checkMeshPayloadBytes(payloadBytes) {
  if (!Number.isInteger(payloadBytes) || payloadBytes < 1 || payloadBytes > 65535) {
    throw new RangeError("Mesh payloadBytes must fit a nonempty region command");
  }
}
function assertPayload(payload, payloadBytes) {
  if (!(payload instanceof Uint8Array) || payload.length !== payloadBytes) {
    throw new TypeError("Mesh command payload length mismatch");
  }
}
function varUintLength(value) {
  uint(value, Number.MAX_SAFE_INTEGER);
  let bytes2 = 1;
  while (value >= 128) {
    value = Math.floor(value / 128);
    bytes2 += 1;
  }
  return bytes2;
}
function writeSequence(bytes2, start, sequence) {
  while (sequence >= 128) {
    bytes2[start++] = sequence % 128 + 128;
    sequence = Math.floor(sequence / 128);
  }
  bytes2[start++] = sequence;
  return start;
}
function readSequence(bytes2, start) {
  let sequence = 0;
  let multiplier = 1;
  for (let at = start; at < Math.min(bytes2.length, start + MAX_SEQUENCE_BYTES); at += 1) {
    const VALUE = bytes2[at];
    sequence += (VALUE & 127) * multiplier;
    if (VALUE < 128) {
      uint(sequence, Number.MAX_SAFE_INTEGER);
      if (at + 1 - start !== varUintLength(sequence)) {
        throw new Error("Non-canonical mesh sequence");
      }
      return { sequence, end: at + 1 };
    }
    multiplier *= 128;
  }
  throw new Error("Incomplete mesh sequence");
}
function checkRefs(rows) {
  if (!Array.isArray(rows) || rows.length > MAX_ROWS) {
    throw new RangeError("Mesh seal rows");
  }
  const SEEN = /* @__PURE__ */ new Set();
  for (const { playerIndex: PLAYER_INDEX, sequence: SEQUENCE } of rows) {
    uint(PLAYER_INDEX, 255);
    uint(SEQUENCE, Number.MAX_SAFE_INTEGER);
    const KEY = PLAYER_INDEX + ":" + SEQUENCE;
    if (SEEN.has(KEY)) {
      throw new Error("Duplicate mesh reference");
    }
    SEEN.add(KEY);
  }
}
function envelope({ epoch, tick, rows }) {
  uint(epoch, UINT32_MAX);
  uint(tick, UINT32_MAX - 1);
  checkRefs(rows);
  const ROWS_BYTES = rows.reduce((size, { sequence }) => size + 1 + varUintLength(sequence), 0);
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
    at = writeSequence(HEADER2, at, SEQUENCE);
  }
  return HEADER2;
}
function readEnvelope(frame, epoch) {
  if (!(frame instanceof Uint8Array) || frame.length < HEADER_BYTES2) {
    throw new Error("Truncated mesh manifest");
  }
  const VIEW = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  if (VIEW.getUint8(0) !== FORMAT || VIEW.getUint32(1) !== epoch) {
    throw new Error("Mesh manifest version or epoch mismatch");
  }
  const TICK2 = uint(VIEW.getUint32(5), UINT32_MAX - 1);
  const COUNT = uint(VIEW.getUint16(9), MAX_ROWS);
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
    const { sequence: SEQUENCE, end: NEXT } = readSequence(HEADER2, at);
    ROWS.push({ playerIndex: PLAYER_INDEX, sequence: SEQUENCE });
    at = NEXT;
  }
  if (at !== END) {
    throw new Error("Trailing mesh references");
  }
  checkRefs(ROWS);
  return { tick: TICK2, rows: ROWS, header: HEADER2, digest: frame.subarray(END) };
}
async function digestFor(header, payloads, payloadBytes) {
  if (payloads.length === 0) {
    return new Uint8Array();
  }
  const BYTES = new Uint8Array(header.length + payloads.length * payloadBytes);
  BYTES.set(header);
  payloads.forEach((payload, i) => {
    assertPayload(payload, payloadBytes);
    BYTES.set(payload, header.length + i * payloadBytes);
  });
  return new Uint8Array(await crypto.subtle.digest("SHA-256", BYTES));
}
async function encodeMeshCommandManifest({ epoch, tick, rows, payloadBytes }) {
  checkMeshPayloadBytes(payloadBytes);
  const HEADER2 = envelope({ epoch, tick, rows });
  const DIGEST = await digestFor(
    HEADER2,
    rows.map(({ payload }) => payload),
    payloadBytes
  );
  const FRAME = new Uint8Array(HEADER2.length + DIGEST.length);
  FRAME.set(HEADER2);
  FRAME.set(DIGEST, HEADER2.length);
  return FRAME;
}
async function reconstructMeshCommandManifest({ frame, epoch, getPayload, getExactPayloads, payloadBytes }) {
  checkMeshPayloadBytes(payloadBytes);
  const { tick: TICK2, rows: ROWS, header: HEADER2, digest: DIGEST } = readEnvelope(frame, epoch);
  const VERIFY = async (payloads2) => {
    if (!Array.isArray(payloads2) || payloads2.length !== ROWS.length || payloads2.some((payload) => !payload)) {
      return false;
    }
    const ACTUAL = await digestFor(HEADER2, payloads2, payloadBytes);
    return ACTUAL.every((byte, i) => byte === DIGEST[i]);
  };
  let payloads = ROWS.map(({ playerIndex, sequence }) => getPayload(TICK2, playerIndex, sequence));
  if (!await VERIFY(payloads)) {
    payloads = await getExactPayloads(TICK2);
    if (!await VERIFY(payloads)) {
      throw new Error("Exact host manifest repair failed");
    }
  }
  return {
    tick: TICK2,
    commands: ROWS.map((row, order) => ({
      tick: TICK2,
      ...row,
      order,
      payload: payloads[order].slice()
    }))
  };
}

// modules/multiplayer/mesh-command-receiver.js
var MAX_PENDING = 512;
var MAX_WAITING_SEALS = 24;
var MAX_LOOKAHEAD_TICKS = 36;
var ID = (tick, index, sequence) => tick + ":" + index + ":" + sequence;
var MeshCommandReceiver = class {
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
    checkMeshPayloadBytes(payloadBytes);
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
    const KEY = ID(tick, PLAYER_INDEX, sequence);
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
      const { tick: TICK2, commands: COMMANDS } = await reconstructMeshCommandManifest({
        frame: MESSAGE,
        payloadBytes: this.#payloadBytes,
        epoch: this.#epoch,
        getPayload: (at, playerIndex, sequence) => this.#pending.get(ID(at, playerIndex, sequence))?.payload,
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
      if (TICK2 !== this.#cursor) {
        throw new Error("Noncontiguous mesh seal");
      }
      if (COMMANDS.length) {
        this.#deliverCanonical(encodeRegionCommands(this.#epoch, COMMANDS));
      }
      this.#deliverCanonical(encodeRegionCommandSeal(this.#epoch, TICK2, TICK2 + 1, COMMANDS.length));
      this.#cursor++;
      for (const [KEY, ROW] of this.#pending) {
        if (ROW.tick <= TICK2) {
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
function tagged(bytes2) {
  const FRAME = new Uint8Array(bytes2.length + 1);
  FRAME[0] = MESH_CANONICAL_TAG;
  FRAME.set(bytes2, 1);
  return FRAME;
}
var MeshHostCommandPort = class {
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
    checkMeshPayloadBytes(payloadBytes);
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
    const TICK2 = packet.fromTick;
    const ROWS = packet.commands.map(({ playerId, sequence, payload }) => ({
      playerIndex: playerIndex(playerId),
      sequence,
      payload: payload.slice()
    }));
    this.#journal.set(TICK2, { epoch: EPOCH, rows: ROWS });
    while (this.#journal.size > MAX_REPAIR_HISTORY) {
      this.#journal.delete(this.#journal.keys().next().value);
    }
    const G = this.#generation;
    const OUTGOING = [];
    this.#serial = this.#serial.then(async () => {
      if (G !== this.#generation || !OUTGOING.length) {
        return;
      }
      const BYTES = tagged(
        await encodeMeshCommandManifest({
          epoch: EPOCH,
          tick: TICK2,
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
        if (!SEND(BYTES)) {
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
        const EXACT = ROWS.map((row, order) => ({ tick: TICK2, ...row, order }));
        if (!EXACT.length || send(encodeRegionCommands(EPOCH, EXACT))) {
          send(encodeRegionCommandSeal(EPOCH, TICK2, TICK2 + 1, EXACT.length));
        }
        return true;
      }
      const { socket: SOCKET } = peer;
      const STREAM = this.#sessions.get(SOCKET);
      if (STREAM?.epoch !== EPOCH || TICK2 < STREAM.boundary) {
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
function number(value, label, min, max) {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}`);
  }
  return value;
}
function integer3(value, label, min, max) {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be an integer`);
  }
  return number(value, label, min, max);
}
var MultiplayerController = class {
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
    const TICK_MS = 1e3 / integer3(tickRate, "tickRate", 1, 240);
    if (profile !== "interpolated" && profile !== "discrete") {
      throw new RangeError("Unknown multiplayer profile");
    }
    if (topology !== "star-command" && topology !== "peer-lockstep") {
      throw new RangeError("Unknown multiplayer topology");
    }
    if (profile === "discrete" && (Object.keys(presentation).length || playout.maxSteps !== void 0 || playout.budgetMs !== void 0) || profile !== "discrete" && (playout.reserveTicks !== void 0 || playout.maxReserveTicks !== void 0) || topology === "peer-lockstep" && (Object.keys(inputLimits).length || Object.keys(playout).length) || topology === "star-command" && Object.keys(lockstep).length) {
      throw new RangeError("Options do not match the multiplayer topology or profile");
    }
    const MAX_BUFFERED = integer3(inputLimits.maxBufferedTicks ?? 120, "maxBufferedTicks", 1, 65536);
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
    const RESERVATION_WINDOW = integer3(
      inputLimits.reservationWindowTicks ?? 0,
      "reservationWindowTicks",
      0,
      Math.min(32, MAX_BUFFERED)
    );
    const ROLLBACK_WINDOW = rollback === null ? 0 : integer3(
      rollback.windowTicks ?? Math.min(3, MAX_BUFFERED),
      "rollback windowTicks",
      1,
      Math.min(32, MAX_BUFFERED)
    );
    if (!RESERVATION_WINDOW && (rollback?.reservationLeadTicks !== void 0 || rollback?.primeHeadroomTicks !== void 0)) {
      throw new RangeError("Reservation lead requires a reservation window");
    }
    const MAX_LEAD = Math.max(0, Math.min(RESERVATION_WINDOW - 1, ROLLBACK_WINDOW - 1));
    const RESERVATION_LEAD = RESERVATION_WINDOW && rollback ? integer3(rollback.reservationLeadTicks ?? Math.min(1, MAX_LEAD), "reservationLeadTicks", 0, MAX_LEAD) : 0;
    const PRIME_HEADROOM = integer3(rollback?.primeHeadroomTicks ?? 0, "primeHeadroomTicks", 0, MAX_LEAD);
    const MAX_HISTORY_BYTES = rollback === null ? 0 : integer3(
      rollback.maxHistoryBytes ?? 64 * 1024 * 1024,
      "rollback maxHistoryBytes",
      1,
      64 * 1024 * 1024
    );
    const MAX_GRAPH_HISTORY_BYTES = rollback?.maxGraphHistoryBytes === void 0 ? void 0 : integer3(rollback.maxGraphHistoryBytes, "rollback maxGraphHistoryBytes", 1, 512 * 1024 * 1024);
    const INTERVAL = rollback?.confirmedSnapshotIntervalTicks === void 0 ? Math.min(DEFAULT_CONFIRMED_INTERVAL, MAX_BUFFERED) : integer3(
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
    const MAX_STEPS = integer3(playout.maxSteps ?? Math.min(4, MAX_BUFFERED), "maxSteps", 1, MAX_BUFFERED);
    const MAX_RESERVE = MAX_BUFFERED - 1;
    const RESERVE = integer3(playout.reserveTicks ?? Math.min(1, MAX_RESERVE), "reserveTicks", 0, MAX_RESERVE);
    const CAP = integer3(
      playout.maxReserveTicks ?? Math.max(RESERVE, Math.min(3, MAX_RESERVE)),
      "maxReserveTicks",
      RESERVE,
      MAX_RESERVE
    );
    const BASE = number(presentation.delayMs ?? TICK_MS, "delayMs", TICK_MS / 16, TICK_MS * 16);
    const UPPER = number(
      presentation.adaptiveMaxDelayMs ?? Math.max(BASE, TICK_MS * 2.5),
      "adaptiveMaxDelayMs",
      BASE,
      TICK_MS * 16
    );
    const SAMPLE_MS = integer3(diagnostics.sampleMs ?? 1e3, "sampleMs", 250, 6e4);
    const PROBE_MS = integer3(diagnostics.probeMs ?? 5e3, "probeMs", 250, 6e4);
    const PEER = topology === "peer-lockstep";
    const BASE_INPUT_DELAY_MS = number(lockstep.baseInputDelayMs ?? 100, "baseInputDelayMs", 0, 1e4);
    const MAX_INPUT_DELAY_MS = number(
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
      capacity: integer3(capacity ?? (PEER ? 2 : 8), "capacity", PEER ? 2 : 1, PEER ? 2 : 256),
      inputLimits: Object.freeze({
        ...inputLimits,
        maxBufferedTicks: MAX_BUFFERED,
        ...RESERVATION_WINDOW ? { reservationWindowTicks: RESERVATION_WINDOW } : {},
        inputDelayTicks: integer3(inputLimits.inputDelayTicks ?? 0, "inputDelayTicks", 0, MAX_BUFFERED - 1)
      }),
      playout: Object.freeze(
        PEER ? { mode: "lockstep" } : profile === "interpolated" ? {
          mode: "immediate",
          maxSteps: MAX_STEPS,
          budgetMs: number(playout.budgetMs ?? 8, "budgetMs", 0, 1e3)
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
        maxCatchupSteps: integer3(lockstep.maxCatchupSteps ?? 3, "maxCatchupSteps", 1, 32),
        maxCommandBytes: integer3(
          lockstep.maxCommandBytes ?? PROFILES.rts.maxCommandBytes,
          "maxCommandBytes",
          1,
          15360
        ),
        maxSnapshotBytes: integer3(
          lockstep.maxSnapshotBytes ?? PROFILES.rts.maxSnapshotBytes,
          "maxSnapshotBytes",
          1,
          64 * 1024 * 1024
        )
      }) : null,
      peerLoop: PEER ? Object.freeze({
        budgetMs: number(lockstep.frameBudgetMs ?? 12, "frameBudgetMs", 0, 1e3),
        maxBacklogTicks: Math.max(
          1,
          Math.ceil(number(lockstep.maxBacklogMs ?? 3e3, "maxBacklogMs", TICK_MS, 6e4) / TICK_MS)
        )
      }) : null,
      presentation: profile === "interpolated" ? Object.freeze({ stepMs: TICK_MS, clock: "bounded", delayMs: BASE, adaptiveMaxDelayMs: UPPER }) : null,
      diagnostics: Object.freeze({
        sampleMs: SAMPLE_MS,
        probeMs: PROBE_MS,
        serverFreshMs: integer3(
          diagnostics.serverFreshMs ?? Math.max(SAMPLE_MS, PROBE_MS + 1500),
          "serverFreshMs",
          SAMPLE_MS,
          12e4
        ),
        headroomRefreshMs: integer3(diagnostics.headroomRefreshMs ?? 125, "headroomRefreshMs", 16, 1e3)
      })
    });
    this.#now = now;
  }
  get settings() {
    return this.#settings;
  }
  createHost({ group, tick } = {}) {
    this.#requireTopology("star-command");
    return createRegionInputHost({ group, tick, options: this.#settings.inputLimits });
  }
  createReplica({ group, tick, step, admissions, allowPartialFirstBatch } = {}) {
    this.#requireTopology("star-command");
    const POLICY = this.#settings.playout;
    const PLAYOUT = POLICY.mode === "immediate" ? { mode: POLICY.mode, maxSteps: POLICY.maxSteps } : POLICY;
    return createRegionInputReplica({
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
    validateStarRollbackAdapter(adapter);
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
    const SESSION = createSession({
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
      this.#badge.updateHeadroom(measureTickHeadroom(now, this.#needAt, PENDING));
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
  createRegionInputHost,
  createRegionInputRelay,
  createRegionInputReplica,
  createRegionTransition,
  createSingleRegionRecovery,
  encodeMeshCommandManifest,
  encodeRegionCommandSeal,
  encodeRegionCommands,
  getRegionCatchUpProgress,
  reconstructMeshCommandManifest
};
