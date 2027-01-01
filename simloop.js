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

// modules/simloop/input-preview.js
var InputPreview = class _InputPreview {
  static equalInput(a, b) {
    if (a === b) {
      return true;
    }
    if (!a || !b || typeof a !== "object" || typeof b !== "object") {
      return false;
    }
    if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
      if (a.byteLength !== b.byteLength) {
        return false;
      }
      const X = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), Y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      return X.every((v, i) => v === Y[i]);
    }
    const KEYS = Object.keys(a);
    return KEYS.length === Object.keys(b).length && KEYS.every((key) => Object.hasOwn(b, key) && _InputPreview.equalInput(a[key], b[key]));
  }
  static equalCommands(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i++) {
      if (!_InputPreview.equalInput(a[i]?.payload, b[i]?.payload)) {
        return false;
      }
      if (a[i]?.observationId !== void 0 || b[i]?.observationId !== void 0) {
        if (a[i]?.observationId !== b[i]?.observationId) {
          return false;
        }
      } else if (a[i]?.sequence !== b[i]?.sequence) {
        return false;
      }
    }
    return true;
  }
  static copyInput(input, seen = /* @__PURE__ */ new Set()) {
    if (input instanceof Uint8Array) {
      return input.slice();
    }
    if (input instanceof DataView) {
      return new DataView(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
    }
    if (ArrayBuffer.isView(input)) {
      return new input.constructor(input);
    }
    if (input instanceof ArrayBuffer) {
      return input.slice(0);
    }
    if (Array.isArray(input) || input && typeof input === "object" && (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null)) {
      if (seen.has(input)) {
        throw new TypeError("preview input cannot contain cycles");
      }
      seen.add(input);
      const COPY = Array.isArray(input) ? new Array(input.length) : {};
      for (const KEY of Object.keys(input)) {
        if (["__proto__", "prototype", "constructor"].includes(KEY)) {
          throw new TypeError("unsafe preview input key");
        }
        const DESCRIPTOR = Object.getOwnPropertyDescriptor(input, KEY);
        if (!DESCRIPTOR || !Object.hasOwn(DESCRIPTOR, "value")) {
          throw new TypeError("preview input accessors are not supported");
        }
        COPY[KEY] = _InputPreview.copyInput(DESCRIPTOR.value, seen);
      }
      seen.delete(input);
      return COPY;
    }
    if (input === null || ["string", "number", "boolean", "undefined"].includes(typeof input)) {
      return input;
    }
    throw new TypeError("preview input must be immutable plain data or bytes");
  }
  static byteLength(value, seen = /* @__PURE__ */ new Set()) {
    if (value == null) {
      return 0;
    }
    if (ArrayBuffer.isView(value)) {
      return value.byteLength;
    }
    if (value instanceof ArrayBuffer) {
      return value.byteLength;
    }
    if (typeof value === "string") {
      return value.length * 2;
    }
    if (typeof value !== "object" || seen.has(value)) {
      return 8;
    }
    seen.add(value);
    let size = Array.isArray(value) ? 8 : 16;
    for (const [KEY, ITEM] of Object.entries(value)) {
      size += KEY.length * 2 + _InputPreview.byteLength(ITEM, seen);
    }
    return size;
  }
};
var MODES = /* @__PURE__ */ new Set(["continuous", "rollback", "load", "reset", "teleport", "join", "resync"]);
var LocalInputPreview = class {
  #isActive;
  #forkFactory;
  #cloneSnapshot;
  #captureSnapshot;
  #readEntities;
  #presentation;
  #maxPending;
  #maxFutureTicks;
  #maxAgeMs;
  #stepMs;
  #snapshot = null;
  #snapshotTick = -1;
  #fork = null;
  #forkTick = -1;
  #forkCurrent = false;
  #clockGap = false;
  #forecast = [];
  #pending = [];
  #observed = null;
  #baseInput;
  #continuationKey;
  #revision = -1;
  #tick = -1;
  #epoch = -1;
  #generation = 0;
  #sequence = 0;
  #phaseStartMs = 0;
  #timeMs = -Infinity;
  #disposed = false;
  #enabled = true;
  #captureSequence = -1;
  #confirmedCommandSequence;
  #confirmedOnlySteps = 0;
  #metrics = {
    snapshotBytes: 0,
    correctionBytes: 0,
    replayBytes: 0,
    snapshotCloneMs: 0,
    forkMs: 0,
    replayMs: 0,
    replayedInputs: 0,
    replayGapSteps: 0,
    corrections: 0,
    correctionMs: 0,
    continuedCheckpoints: 0,
    continuationRejectedDisabled: 0,
    continuationRejectedTick: 0,
    continuationRejectedRevision: 0,
    continuationRejectedEpoch: 0,
    continuationRejectedKey: 0,
    continuationRejectedObserved: 0,
    continuationRejectedForecast: 0,
    continuationRejectedInput: 0,
    continuationRejectedFork: 0,
    continuationRejectedCommands: 0,
    forkRebuilds: 0,
    snapshotRefreshes: 0,
    forecastReuses: 0,
    forecastExtensions: 0,
    currentForkExtensions: 0,
    clockGaps: 0,
    confirmedAdvances: 0,
    confirmedAdvanceRejected: 0,
    confirmedAdvanceRejectedDisabled: 0,
    confirmedAdvanceRejectedKey: 0,
    confirmedAdvanceRejectedTick: 0,
    confirmedAdvanceRejectedRevision: 0,
    confirmedAdvanceRejectedEpoch: 0,
    confirmedAdvanceRejectedInput: 0,
    confirmedAdvanceRejectedCommands: 0,
    confirmedAdvanceRejectedFork: 0,
    confirmedAdvanceRejectedPending: 0,
    confirmedAdvanceRejectedLimit: 0,
    confirmedAdvanceMs: 0,
    previewPublishes: 0,
    rejectedEpoch: 0,
    rejectedHorizon: 0,
    rejectedAge: 0,
    rejectedCapacity: 0
  };
  /** @param {{createFork:(snapshot:unknown)=>{step:(input:unknown,context:object)=>void},cloneSnapshot?:(snapshot:unknown)=>unknown,captureSnapshot?:()=>unknown,isActive?:(fork:unknown)=>boolean,readEntities:(fork:unknown)=>Array, presentation?:{selectPreview:(ids:Array)=>void,capturePreview:(packet:object,nowMs:number)=>boolean,clearPreview?:()=>void},maxPendingInputs?:number,maxFutureTicks?:number,maxAgeMs?:number}} options */
  constructor({
    createFork,
    cloneSnapshot = (value) => structuredClone(value),
    captureSnapshot,
    readEntities,
    presentation,
    isActive,
    maxPendingInputs = 8,
    maxFutureTicks = 8,
    maxAgeMs = 250,
    stepMs = 100
  } = {}) {
    if (typeof createFork !== "function" || typeof readEntities !== "function") {
      throw new TypeError("preview fork and entity reader are required");
    }
    if (presentation && (typeof presentation.selectPreview !== "function" || typeof presentation.capturePreview !== "function")) {
      throw new TypeError("presentation preview capability");
    }
    if (!Number.isInteger(maxPendingInputs) || maxPendingInputs < 1 || maxPendingInputs > 64) {
      throw new RangeError("maxPendingInputs");
    }
    if (!Number.isInteger(maxFutureTicks) || maxFutureTicks < 1 || maxFutureTicks > 64) {
      throw new RangeError("maxFutureTicks");
    }
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || maxAgeMs > 2e3) {
      throw new RangeError("maxAgeMs");
    }
    if (!Number.isFinite(stepMs) || stepMs <= 0) {
      throw new RangeError("stepMs");
    }
    this.#forkFactory = createFork;
    this.#cloneSnapshot = cloneSnapshot;
    this.#captureSnapshot = captureSnapshot;
    this.#readEntities = readEntities;
    this.#presentation = presentation;
    this.#maxPending = maxPendingInputs;
    this.#maxFutureTicks = maxFutureTicks;
    this.#maxAgeMs = maxAgeMs;
    this.#stepMs = stepMs;
    if (isActive !== void 0 && typeof isActive !== "function") {
      throw new TypeError("isActive");
    }
    this.#isActive = isActive;
    if (typeof cloneSnapshot !== "function") {
      throw new TypeError("cloneSnapshot");
    }
    if (captureSnapshot !== void 0 && typeof captureSnapshot !== "function") {
      throw new TypeError("captureSnapshot");
    }
  }
  /** Ongoing detached action intent, independent of newly observed device commands. */
  get active() {
    return this.ready && !!this.#isActive && (this.#isActive(this.#fork) || this.#pending.some((frame) => frame.commands?.length) || !!this.#observed?.commands.length);
  }
  get pendingCount() {
    return this.#pending.length;
  }
  get enabled() {
    return this.#enabled;
  }
  get ready() {
    return !!this.#snapshot && !!this.#fork && this.#enabled && !this.#disposed && performance.now() - this.#timeMs <= this.#maxAgeMs;
  }
  get metrics() {
    return {
      ...this.#metrics,
      pendingCount: this.#pending.length,
      epoch: this.#epoch,
      generation: this.#generation
    };
  }
  #clear() {
    this.#pending.length = 0;
    this.#observed = null;
    this.#forecast.length = 0;
    this.#fork = null;
    this.#snapshot = null;
    this.#snapshotTick = this.#forkTick = -1;
    this.#forkCurrent = false;
    this.#clockGap = false;
    this.#baseInput = void 0;
    this.#continuationKey = void 0;
    this.#confirmedCommandSequence = void 0;
    this.#confirmedOnlySteps = 0;
    this.#captureSequence = -1;
    this.#presentation?.clearPreview?.();
    this.#presentation?.selectPreview([]);
  }
  /**
   * Install an already detached authoritative checkpoint. rollback preserves and replays
   * only unacknowledged inputs; other discontinuities intentionally discard speculation.
   * @param {{snapshot:unknown,revision:number,tick:number,epoch:number,confirmedSequence?:number,continuationKey?:string,timeMs:number,mode?:string,reset?:boolean}} checkpoint
   */
  reconcile(checkpoint) {
    this.#assertLive();
    const START = performance.now();
    if (!checkpoint || !MODES.has(checkpoint.mode ?? "continuous")) {
      throw new TypeError("preview reconciliation mode");
    }
    for (const KEY of ["revision", "tick", "epoch"]) {
      if (!Number.isSafeInteger(checkpoint[KEY]) || checkpoint[KEY] < 0) {
        throw new RangeError("checkpoint " + KEY);
      }
    }
    if (!Number.isFinite(checkpoint.timeMs) || checkpoint.timeMs < this.#timeMs) {
      throw new RangeError("checkpoint timeMs must be monotonic");
    }
    if (checkpoint.phaseStartMs !== void 0 && (!Number.isFinite(checkpoint.phaseStartMs) || checkpoint.phaseStartMs > checkpoint.timeMs)) {
      throw new RangeError("checkpoint phaseStartMs must not exceed timeMs");
    }
    const MODE = checkpoint.mode ?? "continuous";
    if (checkpoint.revision < this.#revision) {
      throw new RangeError("checkpoint revision cannot regress");
    }
    if (checkpoint.continuationKey !== void 0 && (typeof checkpoint.continuationKey !== "string" || checkpoint.continuationKey.length > 65536)) {
      throw new TypeError("checkpoint continuationKey");
    }
    const CHANGED_REVISION = this.#revision >= 0 && checkpoint.revision !== this.#revision;
    if (CHANGED_REVISION && !["rollback", "load", "reset", "teleport", "join", "resync"].includes(MODE)) {
      throw new RangeError("new preview revision requires an explicit lifecycle mode");
    }
    for (const KEY of ["confirmedSequence", "confirmedCommandSequence"]) {
      if (checkpoint[KEY] !== void 0 && (!Number.isSafeInteger(checkpoint[KEY]) || checkpoint[KEY] < 0)) {
        throw new RangeError("checkpoint " + KEY);
      }
    }
    const DISCONTINUITY = checkpoint.reset || ["load", "reset", "teleport", "join", "resync"].includes(MODE) || this.#epoch >= 0 && checkpoint.epoch !== this.#epoch;
    if (DISCONTINUITY) {
      this.#pending.length = 0;
      this.#observed = null;
      this.#forecast.length = 0;
      this.#forkCurrent = false;
      this.#captureSequence = -1;
    } else {
      this.#pending = this.#pending.filter(
        (input) => input.executeTick >= checkpoint.tick && input.executeTick - checkpoint.tick < this.#maxFutureTicks
      ).map((input) => ({
        ...input,
        commands: checkpoint.confirmedCommandSequence === void 0 ? input.commands : input.commands.filter(
          (command) => command.sequence > checkpoint.confirmedCommandSequence
        )
      }));
    }
    const CLONED_AT = performance.now();
    const SNAPSHOT = this.#cloneSnapshot(checkpoint.snapshot);
    this.#metrics.snapshotCloneMs += performance.now() - CLONED_AT;
    const SNAPSHOT_SIZE = InputPreview.byteLength(SNAPSHOT);
    this.#metrics.snapshotBytes += SNAPSHOT_SIZE;
    this.#metrics.correctionBytes += SNAPSHOT_SIZE;
    this.#snapshot = SNAPSHOT;
    this.#snapshotTick = checkpoint.tick;
    this.#continuationKey = checkpoint.continuationKey;
    this.#clockGap = false;
    this.#revision = checkpoint.revision;
    this.#tick = checkpoint.tick;
    this.#epoch = checkpoint.epoch;
    this.#forkCurrent = false;
    this.#forkTick = -1;
    this.#forecast.length = 0;
    this.#baseInput = checkpoint.input === void 0 ? void 0 : InputPreview.copyInput(checkpoint.input);
    this.#confirmedCommandSequence = checkpoint.confirmedCommandSequence;
    this.#confirmedOnlySteps = 0;
    this.#timeMs = checkpoint.timeMs;
    this.#phaseStartMs = checkpoint.phaseStartMs ?? checkpoint.timeMs;
    this.#generation++;
    if (this.#pending.length || this.#observed || !this.#fork) {
      this.#rebuild(checkpoint.timeMs);
    }
    this.#metrics.corrections++;
    this.#metrics.correctionMs += performance.now() - START;
    if (!this.#pending.length && !this.#observed) {
      this.#forecast.length = 0;
      this.#forkCurrent = false;
      if (DISCONTINUITY || MODE === "rollback") {
        this.#presentation?.clearPreview?.();
      } else {
        this.#presentation?.releasePreview?.(checkpoint.timeMs);
      }
      return true;
    }
    return true;
  }
  /**
   * Confirm one already-predicted authority step without reinstalling a full snapshot.
   * The host supplies an exact key for remote inputs/commands; any discontinuity returns false.
   */
  continueFromCheckpoint(checkpoint) {
    this.#assertLive();
    const REJECT = (reason) => {
      this.#metrics["continuationRejected" + reason]++;
      return false;
    };
    if (!this.#enabled) {
      return REJECT("Disabled");
    }
    if (!checkpoint || typeof checkpoint.continuationKey !== "string") {
      return REJECT("Key");
    }
    for (const KEY of ["revision", "tick", "epoch"]) {
      if (!Number.isSafeInteger(checkpoint[KEY]) || checkpoint[KEY] < 0) {
        throw new RangeError("checkpoint " + KEY);
      }
    }
    if (!Number.isFinite(checkpoint.timeMs) || checkpoint.timeMs < this.#timeMs) {
      throw new RangeError("checkpoint timeMs must be monotonic");
    }
    if (checkpoint.tick !== this.#tick + 1) {
      return REJECT("Tick");
    }
    if (checkpoint.revision !== this.#revision) {
      return REJECT("Revision");
    }
    if (checkpoint.epoch !== this.#epoch) {
      return REJECT("Epoch");
    }
    if (checkpoint.continuationKey !== this.#continuationKey) {
      return REJECT("Key");
    }
    if (this.#observed) {
      return REJECT("Observed");
    }
    if (checkpoint.input === void 0) {
      return REJECT("Input");
    }
    if (!this.#fork) {
      return REJECT("Fork");
    }
    const PREDICTED = this.#forecast.find((step) => step.tick === this.#tick);
    if (!PREDICTED) {
      return REJECT("Forecast");
    }
    if (!InputPreview.equalInput(PREDICTED.input, checkpoint.input)) {
      return REJECT("Input");
    }
    if (this.#forkTick < checkpoint.tick) {
      return REJECT("Fork");
    }
    const COMMANDS = PREDICTED.commands || [];
    if (COMMANDS.length && (checkpoint.confirmedCommandSequence === void 0 || !Number.isSafeInteger(checkpoint.confirmedCommandSequence) || COMMANDS.some(
      (command) => !Number.isSafeInteger(command.sequence) || command.sequence > checkpoint.confirmedCommandSequence
    ))) {
      return REJECT("Commands");
    }
    this.#pending = this.#pending.filter(
      (input) => input.executeTick >= checkpoint.tick && input.executeTick - checkpoint.tick < this.#maxFutureTicks
    ).map((input) => ({
      ...input,
      commands: checkpoint.confirmedCommandSequence === void 0 ? input.commands : input.commands.filter((command) => command.sequence > checkpoint.confirmedCommandSequence)
    }));
    this.#forecast = this.#forecast.filter((step) => step.tick >= checkpoint.tick);
    this.#tick = checkpoint.tick;
    this.#epoch = checkpoint.epoch;
    this.#revision = checkpoint.revision;
    this.#baseInput = InputPreview.copyInput(checkpoint.input);
    this.#timeMs = checkpoint.timeMs;
    this.#phaseStartMs = checkpoint.phaseStartMs ?? checkpoint.timeMs;
    this.#generation++;
    this.#continuationKey = checkpoint.continuationKey;
    this.#confirmedCommandSequence = checkpoint.confirmedCommandSequence ?? this.#confirmedCommandSequence;
    this.#confirmedOnlySteps = 0;
    this.#forkCurrent = this.#forkTick === this.#tick && !this.#pending.length;
    this.#clockGap = false;
    this.#metrics.continuedCheckpoints++;
    if (!this.#pending.length && !this.#observed) {
      if (this.#forecast.some((step) => step.kind === "observed" && step.tick >= checkpoint.tick)) {
        this.#publish(checkpoint.timeMs);
      } else {
        this.#presentation?.clearPreview?.();
      }
    }
    return true;
  }
  /**
   * Advance one exact confirmed local frame when no speculative frame was available.
   * Only a contiguous fork with no pending work or newly confirmed command can use this path;
   * one step maximum keeps non-local state staleness bounded before snapshot rebase.
   * @param {{input:unknown,revision:number,tick:number,epoch:number,continuationKey:string,confirmedCommandSequence?:number,timeMs:number}} checkpoint
   * @returns {boolean} Whether the detached fork advanced without installing a full snapshot.
   */
  advanceConfirmedCheckpoint(checkpoint) {
    this.#assertLive();
    const REJECT = (reason) => {
      this.#metrics.confirmedAdvanceRejected++;
      this.#metrics["confirmedAdvanceRejected" + reason]++;
      return false;
    };
    if (!this.#enabled) {
      return REJECT("Disabled");
    }
    if (!checkpoint || typeof checkpoint.continuationKey !== "string") {
      return REJECT("Key");
    }
    for (const KEY of ["revision", "tick", "epoch"]) {
      if (!Number.isSafeInteger(checkpoint[KEY]) || checkpoint[KEY] < 0) {
        throw new RangeError("checkpoint " + KEY);
      }
    }
    if (!Number.isFinite(checkpoint.timeMs) || checkpoint.timeMs < this.#timeMs) {
      throw new RangeError("checkpoint timeMs must be monotonic");
    }
    if (checkpoint.confirmedCommandSequence !== void 0 && (!Number.isSafeInteger(checkpoint.confirmedCommandSequence) || checkpoint.confirmedCommandSequence < 0)) {
      throw new RangeError("checkpoint confirmedCommandSequence");
    }
    if (checkpoint.tick !== this.#tick + 1) {
      return REJECT("Tick");
    }
    if (checkpoint.revision !== this.#revision) {
      return REJECT("Revision");
    }
    if (checkpoint.epoch !== this.#epoch) {
      return REJECT("Epoch");
    }
    if (checkpoint.continuationKey !== this.#continuationKey) {
      return REJECT("Key");
    }
    if (checkpoint.input === void 0) {
      return REJECT("Input");
    }
    if (checkpoint.confirmedCommandSequence !== this.#confirmedCommandSequence) {
      return REJECT("Commands");
    }
    if (!this.#fork || !this.#forkCurrent || this.#forkTick !== this.#tick) {
      return REJECT("Fork");
    }
    if (this.#pending.length || this.#observed || this.#forecast.length) {
      return REJECT("Pending");
    }
    if (this.#confirmedOnlySteps >= 1) {
      return REJECT("Limit");
    }
    const STARTED = performance.now(), INPUT = InputPreview.copyInput(checkpoint.input);
    this.#fork.step(InputPreview.copyInput(INPUT), {
      tick: this.#tick,
      epoch: this.#epoch,
      commands: [],
      speculative: true,
      confirmedReplay: true
    });
    this.#metrics.confirmedAdvanceMs += performance.now() - STARTED;
    this.#metrics.confirmedAdvances++;
    this.#baseInput = InputPreview.copyInput(INPUT);
    this.#tick = checkpoint.tick;
    this.#epoch = checkpoint.epoch;
    this.#revision = checkpoint.revision;
    this.#timeMs = checkpoint.timeMs;
    this.#continuationKey = checkpoint.continuationKey;
    this.#forkTick = checkpoint.tick;
    this.#forkCurrent = true;
    this.#confirmedOnlySteps++;
    this.#generation++;
    this.#presentation?.clearPreview?.();
    return true;
  }
  /** Observe a coalesced future frame BEFORE authority advances. Provisional IDs are not SDK command sequences. */
  observe(input, { sequence, tick, epoch, timeMs, continuationKey, commands = [] }) {
    this.#assertLive();
    if (!this.#enabled) {
      return false;
    }
    if (!this.#snapshot || !this.#fork) {
      return false;
    }
    for (const [NAME, VALUE] of Object.entries({
      sequence,
      tick,
      epoch,
      timeMs
    })) {
      if (NAME === "timeMs" ? !Number.isFinite(VALUE) : !Number.isSafeInteger(VALUE) || VALUE < 0) {
        throw new RangeError("preview submission " + NAME);
      }
    }
    if (epoch !== this.#epoch) {
      this.#metrics.rejectedEpoch++;
      this.#clear();
      return false;
    }
    const FUTURE_END = Math.max(this.#tick, ...this.#pending.map((frame) => frame.executeTick + 1));
    if (tick < this.#tick || FUTURE_END - this.#tick + 1 > this.#maxFutureTicks) {
      this.#metrics.rejectedHorizon++;
      this.#clear();
      return false;
    }
    const SAME_CHECKPOINT_AFTER_GAP = this.#clockGap && tick === this.#tick && (continuationKey ?? this.#continuationKey) === this.#continuationKey;
    if (timeMs - this.#timeMs > this.#maxAgeMs && !SAME_CHECKPOINT_AFTER_GAP) {
      this.#metrics.rejectedAge++;
      this.#clear();
      return false;
    }
    if (this.#pending.length >= this.#maxPending) {
      this.#metrics.rejectedCapacity++;
      this.#clear();
      return false;
    }
    if (!Array.isArray(commands)) {
      throw new TypeError("preview commands must be an array");
    }
    const OWNED = {
      sequence,
      tick,
      epoch,
      timeMs,
      input: InputPreview.copyInput(input),
      commands: InputPreview.copyInput(commands)
    };
    const SAME = this.#observed && InputPreview.equalInput(this.#observed.input, OWNED.input) && InputPreview.equalInput(this.#observed.commands, OWNED.commands);
    if (SAME) {
      if (this.#clockGap) {
        this.#clockGap = false;
        this.#publish(timeMs);
      }
      return true;
    }
    let conflictingObserved = false;
    for (let i = this.#forecast.length - 1; i >= 0; i--) {
      const STEP = this.#forecast[i];
      if (STEP.kind === "observed" && STEP.tick >= tick) {
        if (InputPreview.equalInput(STEP.input, OWNED.input) && InputPreview.equalCommands(STEP.commands, OWNED.commands)) {
          this.#observed = OWNED;
          STEP.sequence = OWNED.sequence;
          this.#metrics.forecastReuses++;
          this.#clockGap = false;
          this.#publish(timeMs);
          return true;
        }
        conflictingObserved = true;
        break;
      }
    }
    if (this.#forkCurrent && this.#forkTick === this.#tick && !this.#pending.length) {
      const STARTED = performance.now(), STEP_INPUT = InputPreview.copyInput(OWNED.input), STEP_COMMANDS = InputPreview.copyInput(OWNED.commands);
      this.#fork.step(STEP_INPUT, {
        sequence: OWNED.sequence,
        tick: this.#tick,
        epoch: this.#epoch,
        commands: STEP_COMMANDS,
        speculative: true
      });
      this.#metrics.replayMs += performance.now() - STARTED;
      this.#metrics.replayedInputs++;
      this.#metrics.replayBytes += InputPreview.byteLength(OWNED.input) + InputPreview.byteLength(OWNED.commands);
      this.#forecast.push({
        tick: this.#tick,
        input: InputPreview.copyInput(OWNED.input),
        commands: InputPreview.copyInput(OWNED.commands),
        sequence: OWNED.sequence,
        kind: "observed"
      });
      this.#observed = OWNED;
      this.#forkTick = this.#tick + 1;
      this.#forkCurrent = false;
      this.#clockGap = false;
      this.#metrics.currentForkExtensions++;
      this.#publish(timeMs);
      return true;
    }
    if (!conflictingObserved && tick === this.#tick && this.#fork && this.#forkTick > this.#tick) {
      const STARTED = performance.now(), STEP_INPUT = InputPreview.copyInput(OWNED.input), STEP_COMMANDS = InputPreview.copyInput(OWNED.commands), TICK = this.#forkTick;
      this.#fork.step(STEP_INPUT, {
        sequence: OWNED.sequence,
        tick: TICK,
        epoch: this.#epoch,
        commands: STEP_COMMANDS,
        speculative: true
      });
      this.#metrics.replayMs += performance.now() - STARTED;
      this.#metrics.replayedInputs++;
      this.#metrics.replayBytes += InputPreview.byteLength(OWNED.input) + InputPreview.byteLength(OWNED.commands);
      this.#forecast.push({
        tick: TICK,
        input: InputPreview.copyInput(OWNED.input),
        commands: InputPreview.copyInput(OWNED.commands),
        sequence: OWNED.sequence,
        kind: "observed"
      });
      this.#observed = OWNED;
      this.#forkTick++;
      this.#forkCurrent = false;
      this.#clockGap = false;
      this.#metrics.forecastExtensions++;
      this.#publish(timeMs);
      return true;
    }
    this.#observed = OWNED;
    this.#rebuild(timeMs);
    return true;
  }
  /** Bind provisional observations once to immutable SDK captures, including their real execution ticks. */
  commit(capture, nowMs) {
    this.#assertLive();
    if (!this.#enabled) {
      return false;
    }
    if (!this.#snapshot || !capture || capture.sequence === this.#captureSequence) {
      return false;
    }
    if (!Number.isSafeInteger(capture.executeTick) || capture.executeTick < this.#tick) {
      return false;
    }
    if (capture.executeTick - this.#tick >= this.#maxFutureTicks) {
      this.#metrics.rejectedHorizon++;
      this.#clear();
      return false;
    }
    this.#captureSequence = capture.sequence;
    this.#pending = this.#pending.filter((frame) => frame.executeTick !== capture.executeTick);
    if (capture.predict !== false || capture.commands?.length) {
      this.#pending.push({
        ...capture,
        input: InputPreview.copyInput(capture.input),
        commands: InputPreview.copyInput(capture.commands ?? []),
        timeMs: nowMs
      });
    }
    const FORECAST = this.#forecast.find((step) => step.tick === capture.executeTick);
    if (FORECAST) {
      FORECAST.input = InputPreview.copyInput(capture.input);
      FORECAST.commands = InputPreview.copyInput(capture.commands ?? []);
      FORECAST.sequence = capture.sequence;
      FORECAST.executeTick = capture.executeTick;
      FORECAST.kind = "pending";
    }
    if (Number.isSafeInteger(capture.boundaryTick)) {
      this.#pending = this.#pending.filter((frame) => frame.executeTick >= capture.boundaryTick);
    }
    this.#observed = null;
    if (this.#pending.length > this.#maxPending) {
      this.#metrics.rejectedCapacity++;
      this.#clear();
      return false;
    }
    return true;
  }
  /** No active device intent: preserve immutable future captures and release the coalesced slot smoothly. */
  cancelObservation(nowMs) {
    const CHANGED = !!this.#observed;
    this.#observed = null;
    if (!this.#pending.length) {
      if (CHANGED) {
        this.#forecast.length = 0;
        this.#forkCurrent = false;
      }
      this.#presentation?.releasePreview?.(nowMs);
    } else if (CHANGED) {
      this.#rebuild(nowMs);
    }
  }
  /** A main-thread clock gap drops frame timing; keep the fork only for exact next-tick confirmation. */
  clockGap() {
    this.#assertLive();
    if (!this.#enabled || !this.#snapshot || !this.#fork) {
      return false;
    }
    this.#clockGap = true;
    this.#metrics.clockGaps++;
    this.#presentation?.clearPreview?.();
    this.#presentation?.selectPreview([]);
    return true;
  }
  #rebuild(timeMs) {
    if (!this.#snapshot) {
      this.#fork = null;
      return;
    }
    if (this.#snapshotTick !== this.#tick) {
      if (!this.#captureSnapshot) {
        throw new Error("A fresh authoritative snapshot is required to rebase the preview fork");
      }
      const CAPTURED = this.#captureSnapshot(), CLONED_AT = performance.now();
      this.#snapshot = this.#cloneSnapshot(CAPTURED);
      this.#snapshotTick = this.#tick;
      this.#metrics.snapshotCloneMs += performance.now() - CLONED_AT;
      this.#metrics.snapshotBytes += InputPreview.byteLength(this.#snapshot);
      this.#metrics.snapshotRefreshes++;
    }
    const STARTED = performance.now();
    this.#metrics.forkRebuilds++;
    this.#clockGap = false;
    this.#forecast.length = 0;
    this.#forkCurrent = false;
    if (this.#fork?.restore) {
      this.#fork.restore(this.#cloneSnapshot(this.#snapshot));
    } else {
      this.#fork = this.#forkFactory(this.#cloneSnapshot(this.#snapshot));
    }
    if (!this.#fork || typeof this.#fork.step !== "function") {
      throw new TypeError("fork must expose step(input, context)");
    }
    this.#metrics.forkMs += performance.now() - STARTED;
    let tick = this.#tick;
    let held = this.#baseInput;
    for (const ENTRY of this.#pending.slice().sort((a, b) => a.executeTick - b.executeTick)) {
      while (tick < ENTRY.executeTick) {
        if (held === void 0) {
          throw new TypeError("Replay gaps require explicit confirmed checkpoint input");
        }
        const GAP_INPUT = InputPreview.copyInput(held), GAP_AT = performance.now();
        this.#forecast.push({
          tick,
          input: InputPreview.copyInput(GAP_INPUT),
          commands: [],
          kind: "gap"
        });
        this.#fork.step(GAP_INPUT, {
          tick: tick++,
          epoch: this.#epoch,
          commands: [],
          speculative: true,
          replay: true,
          gap: true
        });
        this.#metrics.replayMs += performance.now() - GAP_AT;
        this.#metrics.replayedInputs++;
        this.#metrics.replayGapSteps++;
        this.#metrics.replayBytes += InputPreview.byteLength(held);
      }
      const REPLAY_AT = performance.now();
      const REPLAY_INPUT = InputPreview.copyInput(ENTRY.input), REPLAY_COMMANDS = InputPreview.copyInput(ENTRY.commands);
      this.#forecast.push({
        tick,
        input: InputPreview.copyInput(REPLAY_INPUT),
        commands: InputPreview.copyInput(REPLAY_COMMANDS),
        sequence: ENTRY.sequence,
        executeTick: ENTRY.executeTick,
        kind: "pending"
      });
      this.#fork.step(REPLAY_INPUT, {
        sequence: ENTRY.sequence,
        tick: tick++,
        executeTick: ENTRY.executeTick,
        epoch: this.#epoch,
        commands: REPLAY_COMMANDS,
        speculative: true,
        replay: true
      });
      held = ENTRY.input;
      this.#metrics.replayMs += performance.now() - REPLAY_AT;
      this.#metrics.replayBytes += InputPreview.byteLength(ENTRY.input) + InputPreview.byteLength(ENTRY.commands);
      this.#metrics.replayedInputs++;
    }
    if (this.#observed) {
      const ENTRY = this.#observed, REPLAY_AT = performance.now();
      const OBSERVED_INPUT = InputPreview.copyInput(ENTRY.input), OBSERVED_COMMANDS = InputPreview.copyInput(ENTRY.commands);
      this.#forecast.push({
        tick,
        input: InputPreview.copyInput(OBSERVED_INPUT),
        commands: InputPreview.copyInput(OBSERVED_COMMANDS),
        sequence: ENTRY.sequence,
        kind: "observed"
      });
      this.#fork.step(OBSERVED_INPUT, {
        sequence: ENTRY.sequence,
        tick,
        epoch: this.#epoch,
        commands: OBSERVED_COMMANDS,
        speculative: true
      });
      this.#metrics.replayMs += performance.now() - REPLAY_AT;
      this.#metrics.replayedInputs++;
      this.#metrics.replayBytes += InputPreview.byteLength(ENTRY.input) + InputPreview.byteLength(ENTRY.commands);
    }
    this.#forkTick = tick + (this.#observed ? 1 : 0);
    this.#forkCurrent = this.#forkTick === this.#tick && !this.#pending.length && !this.#observed;
    if (this.#pending.length || this.#observed) {
      this.#publish(timeMs);
    }
  }
  #publish(timeMs, initial) {
    if (!this.#enabled) {
      return false;
    }
    if (!this.#presentation || !this.#fork) {
      return true;
    }
    const ENTITIES = this.#readEntities(this.#fork);
    if (!Array.isArray(ENTITIES) || ENTITIES.some(
      (entity) => !entity || typeof entity.id !== "string" || !Number.isSafeInteger(entity.generation) || !entity.source
    )) {
      throw new TypeError("preview entities must be schema-backed identities");
    }
    this.#presentation.selectPreview(
      ENTITIES.map(({ id, generation }) => ({
        id,
        generation
      }))
    );
    const STARTS = new Map((initial ?? []).map((entity) => [entity.id, entity.source]));
    const ACCEPTED = this.#presentation.capturePreview(
      {
        revision: this.#revision,
        sequence: ++this.#sequence,
        timeMs,
        phaseStartMs: this.#phaseStartMs,
        stepMs: Math.max(1, this.#forkTick - this.#tick) * this.#stepMs,
        entities: ENTITIES.map((entity) => ({
          ...entity,
          initialSource: STARTS.get(entity.id)
        }))
      },
      timeMs
    );
    if (ACCEPTED) {
      this.#metrics.previewPublishes++;
    }
    return ACCEPTED;
  }
  /** Clear prediction at pause, blur, clock gap, lifecycle reset, or when preview is disabled. */
  clear() {
    this.#assertLive();
    this.#clear();
  }
  setEnabled(enabled) {
    this.#assertLive();
    if (typeof enabled !== "boolean") {
      throw new TypeError("enabled");
    }
    this.#enabled = enabled;
    if (!enabled) {
      this.#clear();
    }
  }
  dispose() {
    if (this.#disposed) {
      return;
    }
    this.#clear();
    this.#disposed = true;
  }
  #assertLive() {
    if (this.#disposed) {
      throw new Error("input preview disposed");
    }
  }
};

// modules/simloop/deadline.js
function createDeadlineScheduler(...args) {
  return new DeadlineScheduler().open(...args);
}
var DeadlineScheduler = class {
  #getIntervalMs;
  #pulse;
  #maxBacklogTicks;
  #now;
  #clearTimer;
  #onGap;
  #active;
  #timerPending;
  #timerHandle;
  #generation;
  #intervalMs;
  #deadline;
  #lastPulseAt;
  #lastNow;
  #dispatchingWake;
  #arm;
  open({
    getIntervalMs,
    getDeadlineMs,
    pulse,
    maxBacklogTicks = 8,
    now = () => performance.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    onGap
  } = {}) {
    const OWNER = this;
    this.#getIntervalMs = getIntervalMs;
    this.#pulse = pulse;
    this.#maxBacklogTicks = maxBacklogTicks;
    this.#now = now;
    this.#clearTimer = clearTimer;
    this.#onGap = onGap;
    if (getDeadlineMs !== void 0) {
      if (this.#getIntervalMs !== void 0) {
        throw new TypeError("choose getDeadlineMs or getIntervalMs");
      }
      return ownedDeadline({
        getDeadlineMs,
        pulse: this.#pulse,
        now: this.#now,
        setTimer,
        clearTimer: this.#clearTimer
      });
    }
    if (typeof this.#getIntervalMs !== "function") {
      throw new TypeError("getIntervalMs must be a function");
    }
    if (typeof this.#pulse !== "function") {
      throw new TypeError("pulse must be a function");
    }
    if (!Number.isSafeInteger(this.#maxBacklogTicks) || this.#maxBacklogTicks < 1) {
      throw new RangeError("maxBacklogTicks must be a positive safe integer");
    }
    if (typeof this.#now !== "function") {
      throw new TypeError("now must be a function");
    }
    if (typeof setTimer !== "function") {
      throw new TypeError("setTimer must be a function");
    }
    if (typeof this.#clearTimer !== "function") {
      throw new TypeError("clearTimer must be a function");
    }
    if (this.#onGap !== void 0 && typeof this.#onGap !== "function") {
      throw new TypeError("onGap must be a function");
    }
    this.#active = false;
    this.#timerPending = false;
    this.#generation = 0;
    this.#deadline = null;
    this.#lastPulseAt = null;
    this.#lastNow = null;
    this.#dispatchingWake = false;
    this.#arm = (token) => {
      if (!this.#active || token !== this.#generation || this.#timerPending) {
        return;
      }
      const TIMESTAMP = this.#readNow();
      const DELAY = Math.max(0, this.#deadline - TIMESTAMP);
      this.#timerPending = true;
      this.#timerHandle = setTimer(() => this.#dispatchRegular(token), DELAY);
    };
    return {
      start: this.#start,
      stop: this.#stop,
      wake: this.#wake,
      rebase: this.#rebase,
      get running() {
        return OWNER.#active;
      },
      get deadlineMs() {
        return OWNER.#deadline;
      }
    };
  }
  #readNow() {
    const VALUE = (0, this.#now)();
    if (!Number.isFinite(VALUE)) {
      throw new RangeError("now() must return a finite timestamp");
    }
    if (this.#lastNow !== null && VALUE < this.#lastNow) {
      throw new RangeError("now() must be monotonic");
    }
    this.#lastNow = VALUE;
    return VALUE;
  }
  #readInterval() {
    const VALUE = (0, this.#getIntervalMs)();
    if (!Number.isFinite(VALUE) || VALUE <= 0) {
      throw new RangeError("getIntervalMs() must return a positive finite interval");
    }
    return VALUE;
  }
  #clearPendingTimer() {
    if (!this.#timerPending) {
      return;
    }
    this.#timerPending = false;
    (0, this.#clearTimer)(this.#timerHandle);
    this.#timerHandle = void 0;
  }
  #dispatchRegular(token) {
    if (!this.#active || token !== this.#generation) {
      return;
    }
    this.#timerPending = false;
    this.#timerHandle = void 0;
    const TIMESTAMP = this.#readNow();
    if (TIMESTAMP < this.#deadline) {
      this.#arm(token);
      return;
    }
    const INTERVAL = this.#intervalMs;
    const LATENESS = TIMESTAMP - this.#deadline;
    if (!Number.isFinite(LATENESS)) {
      throw new RangeError("clock gap is outside the supported range");
    }
    const DUE = Math.floor(LATENESS / INTERVAL) + 1;
    const ELAPSED_MS = this.#lastPulseAt === null ? INTERVAL : TIMESTAMP - this.#lastPulseAt;
    const MAX_GAP_MS = INTERVAL * this.#maxBacklogTicks;
    if (ELAPSED_MS > MAX_GAP_MS) {
      const DROPPED_TICKS = Math.max(0, DUE - 1);
      this.#deadline = TIMESTAMP + INTERVAL;
      if (!Number.isFinite(this.#deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      this.#lastPulseAt = TIMESTAMP;
      (0, this.#onGap)?.({
        elapsedMs: ELAPSED_MS,
        droppedTicks: DROPPED_TICKS,
        timestamp: TIMESTAMP,
        scheduledAtMs: TIMESTAMP
      });
      if (!this.#active || token !== this.#generation) {
        return;
      }
      (0, this.#pulse)(TIMESTAMP, {
        due: 1,
        scheduledAtMs: TIMESTAMP
      });
    } else {
      const SCHEDULED_AT_MS = this.#deadline;
      this.#deadline += DUE * INTERVAL;
      if (!Number.isFinite(this.#deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      this.#lastPulseAt = TIMESTAMP;
      (0, this.#pulse)(TIMESTAMP, {
        due: DUE,
        scheduledAtMs: SCHEDULED_AT_MS
      });
    }
    if (this.#active && token === this.#generation) {
      this.#arm(token);
    }
  }
  #rebase = (timestampMs) => {
    const TIMESTAMP = timestampMs === void 0 ? this.#readNow() : timestampMs;
    if (!Number.isFinite(TIMESTAMP)) {
      throw new RangeError("rebase timestamp must be finite");
    }
    if (this.#lastNow !== null && TIMESTAMP < this.#lastNow) {
      throw new RangeError("rebase timestamp must be monotonic");
    }
    this.#lastNow = TIMESTAMP;
    this.#intervalMs = this.#readInterval();
    this.#deadline = TIMESTAMP + this.#intervalMs;
    if (!Number.isFinite(this.#deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    this.#lastPulseAt = TIMESTAMP;
    this.#generation += 1;
    this.#clearPendingTimer();
    if (this.#active) {
      this.#arm(this.#generation);
    }
  };
  #stop = () => {
    this.#generation += 1;
    this.#active = false;
    this.#deadline = null;
    this.#lastPulseAt = null;
    this.#clearPendingTimer();
  };
  #start = () => {
    if (this.#active) {
      return;
    }
    const TIMESTAMP = this.#readNow();
    this.#intervalMs = this.#readInterval();
    this.#deadline = TIMESTAMP + this.#intervalMs;
    if (!Number.isFinite(this.#deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    this.#lastPulseAt = TIMESTAMP;
    this.#active = true;
    this.#generation += 1;
    this.#arm(this.#generation);
  };
  #wake = () => {
    if (!this.#active || this.#dispatchingWake) {
      return;
    }
    const TIMESTAMP = this.#readNow();
    this.#lastPulseAt = TIMESTAMP;
    this.#dispatchingWake = true;
    try {
      (0, this.#pulse)(TIMESTAMP, {
        due: 0,
        scheduledAtMs: null
      });
    } finally {
      this.#dispatchingWake = false;
    }
  };
};
function ownedDeadline(options, ...args) {
  return new LoopDeadline().open(options, ...args);
}
var LoopDeadline = class {
  #getDeadlineMs;
  #pulse;
  #now;
  #setTimer;
  #clearTimer;
  #active;
  #handle;
  #generation;
  #deadline;
  #last;
  #dispatching;
  open({ getDeadlineMs, pulse, now, setTimer, clearTimer }) {
    const OWNER = this;
    this.#getDeadlineMs = getDeadlineMs;
    this.#pulse = pulse;
    this.#now = now;
    this.#setTimer = setTimer;
    this.#clearTimer = clearTimer;
    for (const CALLBACK of [this.#getDeadlineMs, this.#pulse, this.#now, this.#setTimer, this.#clearTimer]) {
      if (typeof CALLBACK !== "function") {
        throw new TypeError("deadline callback");
      }
    }
    this.#active = false;
    this.#generation = 0;
    this.#deadline = null;
    this.#last = -Infinity;
    this.#dispatching = false;
    return {
      start: this.#start,
      stop: this.#stop,
      rebase: this.#rebase,
      wake: this.#wake,
      get running() {
        return OWNER.#active;
      },
      get deadlineMs() {
        return OWNER.#deadline;
      }
    };
  }
  #readNow() {
    const T = (0, this.#now)();
    if (!Number.isFinite(T) || T < this.#last) {
      throw new RangeError("now must be finite and monotonic");
    }
    this.#last = T;
    return T;
  }
  #clear() {
    if (this.#handle !== void 0) {
      (0, this.#clearTimer)(this.#handle);
    }
    this.#handle = void 0;
  }
  #arm() {
    if (!this.#active) {
      return;
    }
    this.#clear();
    const T = this.#readNow(), NEXT = (0, this.#getDeadlineMs)();
    if (NEXT !== null && !Number.isFinite(NEXT)) {
      throw new RangeError("deadline must be finite or null");
    }
    this.#deadline = NEXT ?? T;
    const TOKEN = this.#generation;
    this.#handle = (0, this.#setTimer)(
      () => {
        if (!this.#active || TOKEN !== this.#generation) {
          return;
        }
        this.#handle = void 0;
        const AT = this.#readNow();
        if (AT < this.#deadline) {
          this.#arm();
          return;
        }
        this.#dispatching = true;
        try {
          (0, this.#pulse)(AT, {
            due: 0,
            scheduledAtMs: this.#deadline
          });
        } finally {
          this.#dispatching = false;
          if (this.#active && TOKEN === this.#generation) {
            this.#arm();
          }
        }
      },
      Math.max(1, this.#deadline - T)
    );
  }
  #start = () => {
    if (this.#active) {
      return;
    }
    this.#active = true;
    this.#generation++;
    this.#arm();
  };
  #stop = () => {
    this.#active = false;
    this.#generation++;
    this.#clear();
    this.#deadline = null;
  };
  #rebase = () => {
    this.#generation++;
    if (this.#active) {
      this.#arm();
    }
  };
  #wake = () => {
    if (!this.#active || this.#dispatching) {
      return;
    }
    this.#dispatching = true;
    try {
      (0, this.#pulse)(this.#readNow(), {
        due: 0,
        scheduledAtMs: null
      });
    } finally {
      this.#dispatching = false;
      this.#arm();
    }
  };
};

// modules/simloop/presentation-stages.js
var PresentationStages = class {
  #prepare;
  #publish;
  #pending = null;
  #busy = false;
  /** @param {{prepare:(source:Source)=>Prepared, publish:(prepared:Prepared)=>void}} options */
  constructor({ prepare, publish } = {}) {
    if (typeof prepare !== "function" || typeof publish !== "function") {
      throw new TypeError("presentation callbacks");
    }
    this.#prepare = prepare;
    this.#publish = publish;
  }
  get pending() {
    return this.#pending !== null;
  }
  /** @param {Source} source 복사하지 않는다. 처리 중인 표본은 덮어쓰지 않는다. */
  enqueue(source) {
    if (this.#busy || this.pending) {
      throw new Error("unfinished presentation");
    }
    this.#pending = { value: source, prepared: false };
  }
  /**
   * 그리기 직전에 한 번 부른다. 이전 표본이 이번 표시 시각까지 버티지 못하면 바로 게시한다.
   * @param {number} frameTimeMs 이번에 그릴 표시 시계의 입력 시각
   * @param {number|null} nextTickNeededAtMs 직전 보간 프레임에서 읽은 같은 시계의 마감. null이면 즉시 게시
   * @param {{advanced?:boolean}} [options] 이번 프레임에서 틱을 처리했다면 여유가 있을 때만 준비를 미룬다.
   * @returns {boolean} 이번 호출에서 게시했는지
   */
  frame(frameTimeMs, nextTickNeededAtMs, { advanced = false } = {}) {
    if (this.#busy) {
      throw new Error("recursive presentation");
    }
    if (!Number.isFinite(frameTimeMs) || nextTickNeededAtMs !== null && !Number.isFinite(nextTickNeededAtMs)) {
      throw new TypeError("presentation timestamp");
    }
    if (nextTickNeededAtMs === null || frameTimeMs >= nextTickNeededAtMs) {
      return this.flush();
    }
    return !advanced && this.#step();
  }
  #step() {
    if (this.#busy) {
      throw new Error("recursive presentation");
    }
    const JOB = this.#pending;
    if (!JOB) {
      return false;
    }
    this.#busy = true;
    try {
      if (JOB.prepared) {
        this.#pending = null;
        const RESULT = this.#publish(JOB.value);
        if (typeof RESULT?.then === "function") {
          throw new TypeError("presentation publication must be synchronous");
        }
        return true;
      }
      JOB.value = this.#prepare(JOB.value);
      if (typeof JOB.value?.then === "function") {
        throw new TypeError("presentation preparation must be synchronous");
      }
      JOB.prepared = true;
      return false;
    } catch (error) {
      this.cancel();
      throw error;
    } finally {
      this.#busy = false;
    }
  }
  /** 다음 틱이 먼저 왔을 때 현재 표본의 남은 단계를 동기로 마친다. */
  flush() {
    if (this.#pending && !this.#pending.prepared) {
      this.#step();
    }
    return this.#step();
  }
  /** 경기 종료·시점 이동 시 아직 게시하지 않은 표본을 버린다. */
  cancel() {
    this.#pending = null;
  }
};

// modules/simloop/response.js
var ResponseClock = class {
  #next;
  #period;
  #early;
  #retry = false;
  constructor(rate, earlyMs = 0) {
    if (!(Number.isFinite(rate) && rate > 0 && Number.isFinite(earlyMs) && earlyMs >= 0 && earlyMs < 1e3 / rate)) {
      throw new RangeError("Response clock rate or lead");
    }
    this.#period = 1e3 / rate;
    this.#early = earlyMs;
  }
  reset(now) {
    this.#next = now;
    this.#retry = false;
  }
  advance(now, edge, step) {
    this.#next ??= now;
    if (now + (edge ? this.#early : 0) < this.#next && !this.#retry) {
      return;
    }
    const RESULT = step();
    this.#retry = RESULT?.status === "stalled" || RESULT?.status === "resimulating";
    if (!this.#retry) {
      this.#next = Math.max(now - this.#period, this.#next) + this.#period;
    }
    return RESULT;
  }
};
var ResponseSamples = class {
  #samples;
  #count = 0;
  constructor(capacity = 256) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError("Sample capacity");
    }
    this.#samples = new Float64Array(capacity);
  }
  record(ms) {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError("Elapsed milliseconds");
    }
    this.#samples[this.#count++ % this.#samples.length] = ms;
  }
  summary() {
    const VALUES = this.#samples.slice(0, this.#count).sort();
    const AT = (fraction) => VALUES[Math.ceil(VALUES.length * fraction) - 1] ?? null;
    return { count: VALUES.length, p50: AT(0.5), p95: AT(0.95), p99: AT(0.99) };
  }
};
var SampleAxis = class {
  #last;
  #unit;
  constructor(unit) {
    if (!Number.isFinite(unit) || unit <= 0) {
      throw new RangeError("Axis resolution");
    }
    this.#unit = unit;
  }
  sample(value) {
    if (this.#last === void 0 || Math.abs(value - this.#last) >= this.#unit) {
      this.#last = Math.round(value / this.#unit) * this.#unit;
    }
    return this.#last;
  }
  reset() {
    this.#last = void 0;
  }
};
var RenderBudget = class {
  #gl;
  #fence;
  constructor(gl) {
    this.#gl = gl;
  }
  available() {
    if (this.#fence && this.#gl.clientWaitSync(this.#fence, 0, 0) === this.#gl.TIMEOUT_EXPIRED) {
      return false;
    }
    this.reset();
    return true;
  }
  submitted() {
    this.reset();
    this.#fence = this.#gl.fenceSync?.(this.#gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  }
  reset() {
    if (this.#fence) {
      this.#gl.deleteSync(this.#fence);
      this.#fence = null;
    }
  }
};
export {
  FramePacer,
  LocalInputPreview,
  PresentationStages,
  RenderBudget,
  ResponseClock,
  ResponseSamples,
  SampleAxis,
  CLOCK_RATES as clockRates,
  createDeadlineScheduler,
  createLoop
};
