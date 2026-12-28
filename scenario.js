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

// modules/scenario/scenario.js
function createScenario(...args) {
  return new Scenario().open(...args);
}
var Scenario = class {
  #definition;
  #createRun;
  #canAdvance;
  #onEnd;
  #endTick;
  #repeat;
  #dtMs;
  #timeline;
  #state;
  #tick;
  #cursor;
  #iteration;
  #scope;
  #controller;
  #generation;
  #driving;
  #empty;
  #scheduler;
  open({ definition, createRun, requestFrame, cancelFrame, canAdvance = () => true, onEnd = () => {
  } } = {}) {
    const OWNER = this;
    this.#definition = definition;
    this.#createRun = createRun;
    this.#canAdvance = canAdvance;
    this.#onEnd = onEnd;
    if (!this.#definition || typeof this.#createRun !== "function" || typeof this.#onEnd !== "function" || typeof this.#canAdvance !== "function") {
      throw new TypeError("scenario definition/factory");
    }
    this.#definition = structuredClone(this.#definition);
    const { tickRate: TICK_RATE, endTick: END_TICK, loop: REPEAT = false } = this.#definition;
    this.#endTick = END_TICK;
    this.#repeat = REPEAT;
    if (!Number.isFinite(TICK_RATE) || TICK_RATE <= 0 || !Number.isSafeInteger(this.#endTick) || this.#endTick < 1) {
      throw new RangeError("tickRate/endTick");
    }
    this.#dtMs = 1e3 / TICK_RATE;
    this.#timeline = (this.#definition.timeline ?? []).map((event, order) => {
      if (event.tick === void 0 === (event.atMs === void 0)) {
        throw new TypeError("exactly one of tick/atMs");
      }
      const TICK = event.tick ?? Math.ceil(event.atMs / this.#dtMs);
      if (!Number.isSafeInteger(TICK) || TICK < 0 || TICK > this.#endTick || event.atMs !== void 0 && (!Number.isFinite(event.atMs) || event.atMs < 0)) {
        throw new RangeError("event time");
      }
      return {
        tick: TICK,
        order,
        event: structuredClone(event)
      };
    }).sort((a, b) => a.tick - b.tick || a.order - b.order);
    this.#state = "idle";
    this.#tick = 0;
    this.#cursor = 0;
    this.#iteration = 0;
    this.#scope = null;
    this.#controller = null;
    this.#generation = 0;
    this.#driving = false;
    this.#empty = Object.freeze([]);
    this.#scheduler = createLoop({
      session: {
        inputSize: 0,
        profile: {
          tickRate: TICK_RATE,
          maxCatchupSteps: 5
        },
        pace: 1,
        poll() {
        },
        releaseInput() {
        },
        get closed() {
          return OWNER.#state !== "playing";
        },
        advance: this.#advance
      },
      getInput: () => this.#empty,
      canAdvance: this.#canAdvance,
      canObserveInput: () => false,
      render({ alpha }) {
        if (OWNER.#scope && OWNER.#state !== "disposed") {
          OWNER.#scope.render?.({
            tick: OWNER.#tick,
            timeMs: OWNER.#tick * OWNER.#dtMs,
            alpha,
            iteration: OWNER.#iteration
          });
        }
      },
      requestFrame,
      cancelFrame,
      onError(error) {
        OWNER.#state = "stopped";
        OWNER.#release();
        throw error;
      }
    });
    return {
      play: this.#play,
      pause: this.#pause,
      restart: this.#restart,
      stop: this.#stop,
      // Manual QA/export driver: exactly one fixed tick, no wall-clock accumulator.
      step: this.#step,
      pulse: this.#pulse,
      render: this.#render,
      snapshot: this.#snapshot,
      get state() {
        return OWNER.#state;
      },
      dispose: this.#dispose
    };
  }
  #frame(at, alpha = 0) {
    const EVENTS = [];
    while (this.#cursor < this.#timeline.length && this.#timeline[this.#cursor].tick <= at) {
      EVENTS.push(structuredClone(this.#timeline[this.#cursor++].event));
    }
    return {
      tick: at,
      timeMs: at * this.#dtMs,
      dtMs: at === 0 ? 0 : this.#dtMs,
      alpha,
      iteration: this.#iteration,
      events: EVENTS.length ? EVENTS : this.#empty
    };
  }
  #release() {
    this.#generation++;
    this.#scheduler.stop();
    this.#controller?.abort();
    this.#controller = null;
    const OLD = this.#scope;
    this.#scope = null;
    OLD?.dispose();
  }
  #initialize() {
    this.#tick = 0;
    this.#cursor = 0;
    this.#controller = new AbortController();
    this.#scope = (0, this.#createRun)({
      seed: this.#definition.seed,
      initialState: structuredClone(this.#definition.initialState),
      scene: structuredClone(this.#definition.scene),
      signal: this.#controller.signal,
      iteration: this.#iteration
    });
    if (!this.#scope || typeof this.#scope.step !== "function" || typeof this.#scope.dispose !== "function") {
      throw new TypeError("isolated run step/dispose");
    }
    const INITIAL = this.#frame(0);
    if (INITIAL.events.length && typeof this.#scope.initialize !== "function") {
      throw new TypeError("tick zero events require initialize");
    }
    this.#scope.initialize?.(INITIAL);
  }
  #advance = () => {
    if (this.#state !== "playing") {
      return {
        status: "held",
        tick: this.#tick
      };
    }
    const TOKEN = this.#generation;
    this.#scope.step(this.#frame(++this.#tick));
    if (TOKEN !== this.#generation) {
      return {
        status: "advanced",
        tick: this.#tick
      };
    }
    if (this.#tick === this.#endTick || this.#scope.isComplete?.()) {
      this.#state = "ended";
      this.#scheduler.stop();
      this.#scope.pause?.();
      (0, this.#onEnd)(this.#snapshot());
      if (TOKEN === this.#generation && this.#scope) {
        this.#scope.render?.({
          tick: this.#tick,
          timeMs: this.#tick * this.#dtMs,
          alpha: 0,
          iteration: this.#iteration
        });
      }
      if (TOKEN === this.#generation && this.#state === "ended" && this.#repeat) {
        const AUTOMATIC = this.#driving;
        this.#release();
        this.#iteration++;
        this.#initialize();
        this.#state = "playing";
        if (AUTOMATIC) {
          this.#scheduler.start();
        }
      }
    }
    return {
      status: "advanced",
      tick: this.#tick
    };
  };
  #snapshot = () => {
    return {
      state: this.#state,
      tick: this.#tick,
      timeMs: this.#tick * this.#dtMs,
      iteration: this.#iteration
    };
  };
  #play = ({ automatic = true } = {}) => {
    if (this.#state === "disposed" || this.#state === "playing" || this.#state === "ended") {
      return;
    }
    try {
      if (!this.#scope) {
        this.#initialize();
      }
      this.#state = "playing";
      this.#driving = automatic;
      this.#scheduler.resetTiming();
      if (automatic) {
        this.#scheduler.start();
      }
    } catch (error) {
      this.#state = "stopped";
      this.#release();
      throw error;
    }
  };
  #pause = () => {
    if (this.#state !== "playing") {
      return;
    }
    this.#state = "paused";
    this.#scheduler.stop();
    this.#scheduler.resetTiming();
    this.#scope?.pause?.();
  };
  #restart = ({ automatic = true } = {}) => {
    if (this.#state === "disposed") {
      return;
    }
    this.#state = "stopped";
    this.#release();
    this.#iteration = 0;
    this.#play({
      automatic
    });
  };
  #stop = () => {
    if (this.#state === "disposed") {
      return;
    }
    this.#state = "stopped";
    this.#release();
  };
  #step = () => {
    if (this.#driving && this.#scheduler.running) {
      throw new Error("pause automatic scheduling before manual stepping");
    }
    try {
      if (this.#state === "playing" && !(0, this.#canAdvance)()) {
        return { status: "held", tick: this.#tick };
      }
      return this.#advance();
    } catch (error) {
      this.#state = "stopped";
      this.#release();
      throw error;
    }
  };
  #pulse = (timestamp, options) => {
    if (this.#state === "playing" && !this.#driving) {
      this.#scheduler.pulse(timestamp, options);
    }
  };
  #render = () => {
    if (this.#scope) {
      this.#scheduler.render();
    }
  };
  #dispose = () => {
    if (this.#state === "disposed") {
      return;
    }
    this.#state = "disposed";
    this.#release();
  };
};

// modules/scenario/frame-lifecycle.js
function mountScenarioFrame(...args) {
  return new ScenarioFrame().open(...args);
}
var ScenarioFrame = class {
  #frame;
  #controller;
  #signal;
  #onLoad;
  #onError;
  #onAbort;
  #ready;
  open({
    container,
    src,
    configure = () => {
    },
    prepare,
    timeoutMs = 15e3,
    timeoutAfterLoad = false,
    loadMessage = "scenario frame load failed",
    timeoutMessage = "scenario frame readiness timed out"
  } = {}) {
    if (!container || typeof container.append !== "function" || !src || typeof configure !== "function") {
      throw new TypeError("scenario frame container/src");
    }
    if (prepare !== void 0 && typeof prepare !== "function") {
      throw new TypeError("scenario frame prepare");
    }
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || typeof timeoutAfterLoad !== "boolean") {
      throw new RangeError("scenario frame timeout");
    }
    this.#frame = document.createElement("iframe");
    this.#controller = new AbortController();
    this.#signal = this.#controller.signal;
    let timer;
    const LOADED = new Promise((resolve, reject) => {
      this.#onLoad = () => resolve(true);
      this.#onError = () => reject(new Error(loadMessage));
      this.#onAbort = () => resolve(false);
      this.#frame.addEventListener("load", this.#onLoad, { once: true });
      this.#frame.addEventListener("error", this.#onError, { once: true });
      this.#signal.addEventListener("abort", this.#onAbort, { once: true });
    });
    LOADED.then(this.#cleanLoadListeners, this.#cleanLoadListeners);
    const CANCELLED = new Promise(
      (resolve) => this.#signal.addEventListener("abort", () => resolve(false), { once: true })
    );
    let finished = false;
    const TIMEOUT = new Promise((_, reject) => {
      const START = () => {
        if (!finished && !this.#signal.aborted) {
          timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
        }
      };
      if (timeoutAfterLoad) {
        LOADED.then(
          (loaded) => {
            if (loaded) {
              START();
            }
          },
          () => {
          }
        );
      } else {
        START();
      }
    });
    try {
      configure(this.#frame);
      const PREPARED = prepare ? Promise.resolve(prepare({ frame: this.#frame, loaded: LOADED, signal: this.#signal })) : LOADED;
      this.#frame.src = src;
      container.append(this.#frame);
      const LOAD_FAILURE = LOADED.then(() => new Promise(() => {
      }));
      this.#ready = Promise.race([PREPARED.then(() => !this.#signal.aborted), LOAD_FAILURE, CANCELLED, TIMEOUT]).catch((error) => {
        this.#dispose();
        throw error;
      }).finally(() => {
        finished = true;
        clearTimeout(timer);
      });
    } catch (error) {
      clearTimeout(timer);
      this.#dispose();
      throw error;
    }
    return { frame: this.#frame, ready: this.#ready, dispose: this.#dispose };
  }
  #cleanLoadListeners = () => {
    this.#frame.removeEventListener("load", this.#onLoad);
    this.#frame.removeEventListener("error", this.#onError);
    this.#signal.removeEventListener("abort", this.#onAbort);
  };
  #dispose = () => {
    this.#controller.abort();
    this.#frame.remove();
  };
};

// modules/scenario/showcase-host.js
var ShowcaseHost = class _ShowcaseHost {
  static element(name, className = "", label = "") {
    const NODE = document.createElement(name);
    if (className) {
      NODE.className = className;
    }
    if (label) {
      NODE.textContent = label;
    }
    return NODE;
  }
  static sendKey(win, code, down) {
    const KEY = code === "Space" ? " " : code.startsWith("Key") ? code.slice(3).toLowerCase() : code.startsWith("Digit") ? code.slice(5) : code;
    const EVENT = new win.KeyboardEvent(down ? "keydown" : "keyup", {
      bubbles: true,
      cancelable: true,
      code,
      key: KEY,
      repeat: false
    });
    win.document.dispatchEvent(EVENT);
  }
  static point(win, selector, phase, u = 0.5, v = 0.5) {
    const TARGET = win.document.querySelector(selector);
    if (!TARGET) {
      return false;
    }
    const BOUNDS = TARGET.getBoundingClientRect();
    if (!BOUNDS.width || !BOUNDS.height) {
      return false;
    }
    const X = BOUNDS.left + BOUNDS.width * u;
    const Y = BOUNDS.top + BOUNDS.height * v;
    const EVENT = new win.PointerEvent(phase, {
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 71,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: phase === "pointerup" ? 0 : 1,
      clientX: X,
      clientY: Y
    });
    TARGET.dispatchEvent(EVENT);
    return true;
  }
  static execute(win, event, custom) {
    if (event.action === "chapter") {
      return true;
    }
    if (event.action === "custom") {
      return custom ? custom(event.name, win) !== false : true;
    }
    if (event.action === "click") {
      const TARGET = win.document.querySelector(event.selector);
      if (!TARGET || TARGET.disabled) {
        return false;
      }
      TARGET.click();
      return true;
    }
    if (event.action === "select") {
      const TARGET = win.document.querySelector(event.selector);
      if (!TARGET) {
        return false;
      }
      TARGET.value = event.value;
      TARGET.dispatchEvent(new win.Event("input", { bubbles: true }));
      TARGET.dispatchEvent(new win.Event("change", { bubbles: true }));
      return true;
    }
    if (event.action === "key") {
      _ShowcaseHost.sendKey(win, event.code, event.down);
      return true;
    }
    if (event.action === "pointer") {
      return _ShowcaseHost.point(win, event.selector, event.phase, event.u, event.v);
    }
    if (event.action === "draw") {
      const TARGET = win.document.querySelector(event.selector);
      if (!TARGET) {
        return false;
      }
      const SHAPE = event.shape || "circle";
      const TOTAL = SHAPE === "line" ? 18 : 48;
      for (let index = 0; index <= TOTAL; index++) {
        const T = index / TOTAL;
        const U = SHAPE === "line" ? 0.24 + T * 0.5 : 0.51 + Math.cos(T * Math.PI * 2) * 0.1;
        const V = SHAPE === "line" ? 0.6 - T * 0.26 : 0.47 + Math.sin(T * Math.PI * 2) * 0.14;
        const PHASE = index === 0 ? "pointerdown" : index === TOTAL ? "pointerup" : "pointermove";
        if (!_ShowcaseHost.point(win, event.selector, PHASE, U, V)) {
          return false;
        }
      }
      return true;
    }
    return true;
  }
  static style() {
    const TAG = document.createElement("style");
    TAG.textContent = `
    /* Match the Bounko film-like introduction: gameplay is the entire scene, not a boxed preview. */
    .bloom-showcase-link{min-height:44px;min-width:44px;touch-action:manipulation;cursor:pointer;border:1px solid currentColor;border-radius:10px;background:transparent;color:inherit;padding:10px 18px;font:inherit;font-weight:700;opacity:.95}
    .bloom-showcase-link:hover{opacity:1;filter:brightness(1.15)}
    #bloom-showcase{position:fixed;z-index:2147483000;inset:0;display:block;overflow:hidden;background:#071920;color:#e9fff9;font-family:system-ui,-apple-system,"Malgun Gothic",sans-serif;isolation:isolate}
    #bloom-showcase[hidden]{display:none!important}
    #bloom-showcase *{box-sizing:border-box}
    .bloom-showcase-shell{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}
    .bloom-showcase-stage{position:absolute;inset:0;overflow:hidden;background:#091b20}
    .bloom-showcase-stage iframe{display:block;width:100%;height:100%;border:0;pointer-events:none}
    .bloom-showcase-stage::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(180deg,#071920d9 0%,#0719206c 13%,transparent 34%,transparent 53%,#07192070 78%,#071920dd 100%)}
    .bloom-showcase-head{position:absolute;z-index:2;top:0;left:0;right:0;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:calc(16px + env(safe-area-inset-top,0px)) 20px 14px;pointer-events:none}
    .bloom-showcase-name{padding-top:8px;font-size:clamp(11px,1.4vw,14px);font-weight:800;letter-spacing:.12em;color:#a0e8db;text-shadow:0 2px 12px #061922}
    .bloom-showcase-controls{display:flex;gap:8px;align-items:center;pointer-events:auto}
    .bloom-showcase-controls button,.bloom-showcase-actions button{min-height:44px;min-width:44px;padding:9px 14px;border:1px solid #99ddd94d;border-radius:10px;background:#0d2834dc;color:#e2fff8;font:inherit;font-size:12px;font-weight:700;cursor:pointer;touch-action:manipulation;backdrop-filter:blur(8px)}
    .bloom-showcase-controls button:hover,.bloom-showcase-actions button:hover{filter:brightness(1.16)}
    .bloom-showcase-foot{position:absolute;z-index:2;right:0;bottom:0;left:0;display:grid;justify-items:center;gap:10px;padding:56px clamp(18px,4vw,56px) calc(15px + env(safe-area-inset-bottom,0px));background:linear-gradient(transparent,#071920d9 48%,#071920ec);text-align:center;pointer-events:none}
    .bloom-showcase-caption{max-width:min(980px,100%)}
    .bloom-showcase-caption h2{margin:0 0 8px;font-size:clamp(27px,4.7vw,52px);font-weight:900;letter-spacing:-.045em;line-height:1.13;text-shadow:0 2px 20px #061922}
    .bloom-showcase-caption p{margin:0;font-size:clamp(12px,1.5vw,15px);color:#b2ddd3;line-height:1.5;text-shadow:0 1px 12px #061922}
    .bloom-showcase-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;pointer-events:auto}
    .bloom-showcase-actions .bloom-showcase-play{min-width:160px;border-color:#a5f3bc;background:#a5f3bc;color:#102d30;font-size:15px;font-weight:850;backdrop-filter:none}
    .bloom-showcase-track{width:100%;height:3px;margin-top:7px;overflow:hidden;border-radius:3px;background:#244b53}
    .bloom-showcase-track span{display:block;width:0;height:100%;background:#99fbd6;transition:width .08s linear}
    .bloom-showcase-time{font-size:10px;font-weight:600;color:#a5c8be;font-variant-numeric:tabular-nums}
    #bloom-showcase[data-chapter=final] .bloom-showcase-caption h2{font-size:clamp(45px,10vw,86px);letter-spacing:-.065em}
    #bloom-showcase button:focus-visible{outline:3px solid #a5f3bc;outline-offset:3px}
    @media(max-width:450px){.bloom-showcase-head{padding-left:14px;padding-right:14px}.bloom-showcase-name{max-width:44%;font-size:10px;letter-spacing:.04em}.bloom-showcase-controls{gap:5px}.bloom-showcase-controls button{padding:8px 10px;font-size:11px}.bloom-showcase-foot{padding-left:17px;padding-right:17px}}
    @media(max-height:540px){.bloom-showcase-head{padding-top:calc(5px + env(safe-area-inset-top,0px));padding-bottom:4px}.bloom-showcase-foot{gap:4px;padding-top:18px;padding-bottom:calc(5px + env(safe-area-inset-bottom,0px))}.bloom-showcase-caption h2{margin-bottom:2px;font-size:clamp(20px,3.5vw,33px)}.bloom-showcase-caption p{font-size:11px}.bloom-showcase-actions button{min-height:40px;padding:7px 12px}.bloom-showcase-track{margin-top:2px}}
    @media(prefers-reduced-motion:reduce){.bloom-showcase-track span{transition:none}}
    `;
    document.head.append(TAG);
    return TAG;
  }
};
var DEMO_PARAMETER = "showcaseDemo";
var ROUTE = "#/showcase";
var TEXT = Object.freeze({
  ko: Object.freeze({
    dialog: (title) => title + " 소개",
    name: (title) => title + " · 플레이 소개",
    frame: (title) => title + " 격리된 실제 플레이",
    launch: "▶ 소개 보기",
    launchLabel: (title) => title + " 플레이 소개 보기",
    controls: "소개 재생 제어",
    pause: "일시정지",
    resume: "이어 보기",
    close: "닫기",
    play: "직접 플레이",
    replay: "다시 보기",
    heading: "실제 플레이 소개",
    preparing: "게임을 준비하는 중입니다.",
    time: (elapsed, total) => elapsed + " / " + total + "초",
    ended: "소개가 끝났습니다. 바로 플레이하거나 다시 볼 수 있습니다.",
    failed: "소개를 실행하지 못했습니다",
    loadFailed: "소개 게임을 불러오지 못했습니다",
    readyTimeout: "실제 게임 준비 시간이 초과되었습니다"
  }),
  en: Object.freeze({
    dialog: (title) => title + " introduction",
    name: (title) => title + " · Gameplay intro",
    frame: (title) => title + " isolated live gameplay",
    launch: "▶ Watch intro",
    launchLabel: (title) => "Watch the " + title + " gameplay intro",
    controls: "Intro playback controls",
    pause: "Pause",
    resume: "Resume",
    close: "Close",
    play: "Play now",
    replay: "Watch again",
    heading: "Live gameplay intro",
    preparing: "Getting the game ready.",
    time: (elapsed, total) => elapsed + " / " + total + "s",
    ended: "The intro has ended. Play now or watch it again.",
    failed: "The intro could not run",
    loadFailed: "The intro game could not be loaded",
    readyTimeout: "The live game took too long to get ready"
  })
});
function installShowcase(...args) {
  return new Showcase().open(...args);
}
var Showcase = class {
  #title;
  #locale;
  #launcher;
  #timeline;
  #durationMs;
  #readyTimeoutMs;
  #custom;
  #ready;
  #t;
  #css;
  #root;
  #viewport;
  #heading;
  #subtitle;
  #progress;
  #time;
  #pauseButton;
  #launchButton;
  #frame;
  #frameScope;
  #runner;
  #focus;
  #previousUrl;
  #held;
  #restored;
  #observer;
  open({
    title,
    locale,
    launcher,
    timeline,
    durationMs = 27e3,
    readyTimeoutMs = 15e3,
    playSelector,
    custom,
    ready = () => true
  } = {}) {
    const OWNER = this;
    this.#title = title;
    this.#locale = locale;
    this.#launcher = launcher;
    this.#timeline = timeline;
    this.#durationMs = durationMs;
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#custom = custom;
    this.#ready = ready;
    if (new URLSearchParams(location.search).get(DEMO_PARAMETER) === "1") {
      return null;
    }
    if (!this.#title || !this.#launcher || !Array.isArray(this.#timeline) || this.#durationMs < 1e3 || !Object.hasOwn(TEXT, this.#locale)) {
      throw new TypeError("showcase configuration");
    }
    this.#t = TEXT[this.#locale];
    this.#css = ShowcaseHost.style();
    this.#root = ShowcaseHost.element("section");
    this.#root.id = "bloom-showcase";
    this.#root.hidden = true;
    this.#root.setAttribute("role", "dialog");
    this.#root.setAttribute("aria-modal", "true");
    this.#root.setAttribute("aria-label", this.#t.dialog(this.#title));
    this.#root.innerHTML = `
       <div class="bloom-showcase-shell">
         <div class="bloom-showcase-stage" data-viewport></div>
         <header class="bloom-showcase-head"><strong class="bloom-showcase-name"></strong>
           <nav class="bloom-showcase-controls" aria-label="${this.#t.controls}">
             <button type="button" data-action="pause">${this.#t.pause}</button>
             <button type="button" data-action="close">${this.#t.close}</button>
           </nav>
         </header>
         <footer class="bloom-showcase-foot">
           <div class="bloom-showcase-caption"><h2 data-copy>${this.#t.heading}</h2><p data-sub role="status" aria-live="polite">${this.#t.preparing}</p></div>
           <div class="bloom-showcase-actions">
             <button class="bloom-showcase-play" type="button" data-action="play">${this.#t.play}</button>
             <button type="button" data-action="replay">${this.#t.replay}</button>
           </div>
           <div class="bloom-showcase-track" aria-hidden="true"><span data-progress></span></div>
           <small class="bloom-showcase-time" data-time></small>
         </footer>
       </div>`;
    document.body.append(this.#root);
    this.#viewport = this.#pick("[data-viewport]");
    const NAME = this.#pick(".bloom-showcase-name");
    this.#heading = this.#pick("[data-copy]");
    this.#subtitle = this.#pick("[data-sub]");
    this.#progress = this.#pick("[data-progress]");
    this.#time = this.#pick("[data-time]");
    this.#pauseButton = this.#pick("[data-action=pause]");
    NAME.textContent = this.#t.name(this.#title);
    this.#launchButton = ShowcaseHost.element("button", "bloom-showcase-link", this.#t.launch);
    this.#launchButton.type = "button";
    this.#launchButton.setAttribute("aria-label", this.#t.launchLabel(this.#title));
    this.#frame = null;
    this.#frameScope = null;
    this.#runner = null;
    this.#focus = null;
    this.#previousUrl = null;
    this.#held = /* @__PURE__ */ new Set();
    this.#restored = [];
    this.#launchButton.onclick = () => this.#open(true);
    this.#pick("[data-action=close]").onclick = () => this.#stop();
    this.#pick("[data-action=replay]").onclick = () => {
      if (this.#isOpen()) {
        void this.#mount().catch((error) => {
          this.#subtitle.textContent = String(error.message || error);
        });
      }
    };
    this.#pauseButton.onclick = () => {
      if (!this.#runner) {
        return;
      }
      if (this.#runner.state === "playing") {
        this.#runner.pause();
      } else if (this.#runner.state === "paused") {
        this.#runner.play();
      }
      this.#pauseButton.textContent = this.#runner.state === "playing" ? this.#t.pause : this.#t.resume;
    };
    this.#pick("[data-action=play]").onclick = () => {
      this.#stop();
      const TARGET = playSelector && document.querySelector(playSelector);
      if (TARGET && !TARGET.disabled) {
        TARGET.click();
      } else {
        this.#launchButton.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", this.#onKey, true);
    window.addEventListener("popstate", this.#syncRoute);
    window.addEventListener("hashchange", this.#syncRoute);
    this.#observer = new MutationObserver(() => this.#attach());
    this.#observer.observe(document.body, { subtree: true, childList: true });
    this.#attach();
    queueMicrotask(this.#syncRoute);
    return {
      open: this.#openAction,
      close: this.#stop,
      dispose: this.#dispose,
      get active() {
        return OWNER.#isOpen();
      }
    };
  }
  #pick(s) {
    return this.#root.querySelector(s);
  }
  #isOpen() {
    return !this.#root.hidden;
  }
  #contentWindow() {
    return this.#frame?.contentWindow || null;
  }
  #restoreBackground() {
    for (const [NODE, VALUE] of this.#restored) {
      NODE.inert = VALUE;
    }
    this.#restored = [];
  }
  #destroy() {
    this.#runner?.dispose();
    this.#runner = null;
    const WIN = this.#contentWindow();
    if (WIN && WIN.document) {
      for (const CODE of this.#held) {
        ShowcaseHost.sendKey(WIN, CODE, false);
      }
    }
    this.#held = /* @__PURE__ */ new Set();
    this.#frameScope?.dispose();
    this.#frameScope = null;
    this.#frame = null;
    this.#viewport.replaceChildren();
  }
  #stop = (clearRoute = true) => {
    if (!this.#isOpen()) {
      return;
    }
    this.#destroy();
    this.#root.hidden = true;
    this.#restoreBackground();
    if (clearRoute && location.hash === ROUTE) {
      history.replaceState(null, "", this.#previousUrl || location.pathname + location.search);
    }
    this.#focus?.focus?.({ preventScroll: true });
    this.#focus = null;
    window.dispatchEvent(new Event("bloom-showcase-closed"));
  };
  #mount = async () => {
    const OWNER = this;
    this.#destroy();
    this.#root.dataset.chapter = "opening";
    this.#heading.textContent = this.#t.heading;
    this.#subtitle.textContent = this.#t.preparing;
    this.#time.textContent = this.#t.time(0, Math.ceil(this.#durationMs / 1e3));
    this.#progress.style.width = "0%";
    this.#pauseButton.textContent = this.#t.pause;
    const INTRO_URL = new URL(location.href);
    INTRO_URL.searchParams.set(DEMO_PARAMETER, "1");
    INTRO_URL.searchParams.set("lang", this.#locale);
    INTRO_URL.hash = "";
    const NEXT_SCOPE = mountScenarioFrame({
      container: this.#viewport,
      src: INTRO_URL.href,
      timeoutMs: this.#readyTimeoutMs,
      timeoutAfterLoad: true,
      loadMessage: this.#t.loadFailed,
      timeoutMessage: this.#t.readyTimeout,
      configure(next) {
        next.title = OWNER.#t.frame(OWNER.#title);
        next.tabIndex = -1;
        next.allow = "autoplay";
      },
      async prepare({ frame: next, loaded, signal }) {
        await loaded;
        while (!signal.aborted) {
          try {
            if ((0, OWNER.#ready)(next.contentWindow)) {
              return;
            }
          } catch {
          }
          await new Promise((resolve) => {
            const FINISH = () => {
              cancelAnimationFrame(ID);
              signal.removeEventListener("abort", FINISH);
              resolve();
            };
            const ID = requestAnimationFrame(FINISH);
            signal.addEventListener("abort", FINISH, { once: true });
          });
        }
      }
    });
    this.#frameScope = NEXT_SCOPE;
    this.#frame = NEXT_SCOPE.frame;
    if (!await NEXT_SCOPE.ready || !this.#isOpen() || NEXT_SCOPE !== this.#frameScope) {
      return;
    }
    const WIN = this.#contentWindow();
    const QUEUE = [];
    this.#runner = createScenario({
      definition: {
        seed: 28101,
        tickRate: 30,
        endTick: Math.ceil(this.#durationMs * 30 / 1e3),
        timeline: this.#timeline
      },
      createRun() {
        return {
          initialize({ events }) {
            QUEUE.push(...events);
          },
          step({ events, timeMs }) {
            QUEUE.push(...events);
            for (let i = 0; i < QUEUE.length; ) {
              const EVENT = QUEUE[i];
              if (EVENT.action === "chapter") {
                OWNER.#root.dataset.chapter = String(EVENT.index ?? "scene");
                OWNER.#heading.textContent = EVENT.title || OWNER.#title;
                OWNER.#subtitle.textContent = EVENT.caption || "";
                QUEUE.splice(i, 1);
                continue;
              }
              if (ShowcaseHost.execute(WIN, EVENT, OWNER.#custom)) {
                if (EVENT.action === "key") {
                  if (EVENT.down) {
                    OWNER.#held.add(EVENT.code);
                  } else {
                    OWNER.#held.delete(EVENT.code);
                  }
                }
                QUEUE.splice(i, 1);
                continue;
              }
              if (timeMs - (EVENT.atMs || 0) > 6e3) {
                QUEUE.splice(i, 1);
                continue;
              }
              break;
            }
          },
          render({ timeMs }) {
            const ELAPSED = Math.min(OWNER.#durationMs, timeMs);
            OWNER.#time.textContent = OWNER.#t.time(
              Math.floor(ELAPSED / 1e3),
              Math.ceil(OWNER.#durationMs / 1e3)
            );
            OWNER.#progress.style.width = Math.min(100, ELAPSED / OWNER.#durationMs * 100) + "%";
          },
          pause() {
            OWNER.#pauseButton.textContent = OWNER.#t.resume;
          },
          dispose() {
            QUEUE.length = 0;
          }
        };
      },
      onEnd() {
        if (!OWNER.#isOpen()) {
          return;
        }
        OWNER.#root.dataset.chapter = "final";
        OWNER.#heading.textContent = OWNER.#title;
        OWNER.#subtitle.textContent = OWNER.#t.ended;
        OWNER.#pauseButton.disabled = true;
      }
    });
    this.#pauseButton.disabled = false;
    this.#runner.play();
  };
  #open(viaButton) {
    if (this.#isOpen()) {
      return;
    }
    this.#previousUrl = viaButton ? location.href : location.pathname + location.search;
    this.#focus = viaButton ? this.#launchButton : document.activeElement;
    if (viaButton) {
      history.pushState(null, "", location.pathname + location.search + ROUTE);
    }
    this.#root.hidden = false;
    this.#restored = [...document.body.children].filter((n) => n !== this.#root && n.tagName !== "SCRIPT").map((n) => [n, n.inert]);
    for (const [NODE] of this.#restored) {
      NODE.inert = true;
    }
    this.#pick("[data-action=close]").focus({ preventScroll: true });
    window.dispatchEvent(new Event("bloom-showcase-opened"));
    void this.#mount().catch((error) => {
      if (!this.#isOpen()) {
        return;
      }
      this.#root.dataset.chapter = "error";
      this.#heading.textContent = this.#t.failed;
      this.#subtitle.textContent = String(error.message || error);
      console.warn("[BLOOM showcase]", error);
    });
  }
  #syncRoute = () => {
    if (location.hash === ROUTE) {
      if (!this.#isOpen()) {
        this.#open(false);
      }
    } else if (this.#isOpen()) {
      this.#stop(false);
    }
  };
  #onKey = (event) => {
    if (!this.#isOpen()) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.#stop();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const BUTTONS = [...this.#root.querySelectorAll("button:not(:disabled)")];
    const FIRST = BUTTONS[0], LAST = BUTTONS.at(-1);
    if (event.shiftKey && document.activeElement === FIRST) {
      event.preventDefault();
      LAST.focus();
    } else if (!event.shiftKey && document.activeElement === LAST) {
      event.preventDefault();
      FIRST.focus();
    }
  };
  #attach() {
    if (this.#launchButton.isConnected) {
      return;
    }
    const ANCHOR = document.querySelector(this.#launcher);
    if (ANCHOR && !ANCHOR.closest("#bloom-showcase")) {
      ANCHOR.insertAdjacentElement("afterend", this.#launchButton);
    }
  }
  #openAction = () => this.#open(true);
  #dispose = () => {
    this.#stop();
    this.#observer.disconnect();
    document.removeEventListener("keydown", this.#onKey, true);
    window.removeEventListener("popstate", this.#syncRoute);
    window.removeEventListener("hashchange", this.#syncRoute);
    this.#launchButton.remove();
    this.#root.remove();
    this.#css.remove();
  };
};

// modules/scenario/surface-lifecycle.js
function createMountHandle(setActive, dispose, presented, ...args) {
  return new MountHandle().open(setActive, dispose, presented, ...args);
}
var MountHandle = class {
  #setActive;
  #dispose;
  #presented;
  open(setActive, dispose, presented) {
    this.#setActive = setActive;
    this.#dispose = dispose;
    this.#presented = presented;
    return {
      ready: null,
      presented: this.#presented,
      setActive: this.#setActiveAction,
      dispose: this.#disposeAction
    };
  }
  #setActiveAction = (active) => {
    if (typeof active !== "boolean") {
      throw new TypeError("scenario surface active");
    }
    (0, this.#setActive)?.(active);
  };
  #disposeAction = () => {
    const CLEANUP = this.#dispose;
    this.#setActive = this.#dispose = null;
    CLEANUP?.();
  };
};
function createPresentationSignal(onPresent, ...args) {
  return new PresentationSignal().open(onPresent, ...args);
}
var PresentationSignal = class {
  #onPresent;
  #resolve;
  #presented;
  open(onPresent) {
    this.#onPresent = onPresent;
    this.#presented = new Promise((resolvePresentation) => {
      this.#resolve = resolvePresentation;
    });
    return {
      presented: this.#presented,
      present: this.#present,
      finish: this.#finish
    };
  }
  #present = () => (0, this.#onPresent)?.();
  #finish = (value) => {
    this.#onPresent = null;
    this.#resolve(value);
  };
};
function createScenarioSurface(...args) {
  return new ScenarioSurface().open(...args);
}
var ScenarioSurface = class {
  #createSurface;
  #prepare;
  #surface;
  #current;
  #disposed;
  open({ createSurface, prepare } = {}) {
    this.#createSurface = createSurface;
    this.#prepare = prepare;
    if (typeof this.#createSurface !== "function" || typeof this.#prepare !== "function") {
      throw new TypeError("scenario surface createSurface/prepare");
    }
    this.#disposed = false;
    return { mount: this.#mount, dispose: this.#dispose };
  }
  #mount = ({ container, scene, active = false } = {}) => {
    if (this.#disposed) {
      throw new Error("scenario surface is disposed");
    }
    if (!container || typeof container.append !== "function" || typeof active !== "boolean") {
      throw new TypeError("scenario surface container/active");
    }
    if (!this.#surface) {
      const CREATED = (0, this.#createSurface)();
      if (typeof CREATED?.element?.remove !== "function") {
        throw new TypeError("scenario surface element");
      }
      if (!CREATED.element.style) {
        throw new TypeError("scenario surface element style");
      }
      this.#surface = CREATED;
    }
    return new ScenarioMount(this.#surface, this.#prepare, active).attach(container, scene, this);
  };
  replace(handle) {
    const PREVIOUS = this.#current;
    this.#current = handle;
    PREVIOUS?.dispose();
  }
  owns(handle) {
    return this.#current === handle;
  }
  get empty() {
    return this.#current === null;
  }
  release(handle) {
    if (!this.owns(handle)) {
      return false;
    }
    this.#current = null;
    return true;
  }
  #dispose = () => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    const SURFACE = this.#surface;
    this.#surface = this.#createSurface = this.#prepare = null;
    try {
      this.#current?.dispose();
    } finally {
      SURFACE?.dispose?.();
    }
  };
};
var ScenarioMount = class {
  #controller = new AbortController();
  #surface;
  #prepare;
  #active;
  #host;
  #handle;
  #run;
  #playing = false;
  #prepared = false;
  #firstFrame = false;
  #visibility;
  #presentation = createPresentationSignal(() => {
    this.#firstFrame = true;
    this.#reveal();
  });
  constructor(surface, prepare, active) {
    this.#surface = surface;
    this.#prepare = prepare;
    this.#active = active;
  }
  #restoreVisibility() {
    if (this.#visibility) {
      this.#surface.element.style.setProperty("visibility", this.#visibility.value, this.#visibility.priority);
      this.#visibility = null;
    }
  }
  #reveal() {
    if (!this.#visibility || !this.#firstFrame || !this.#prepared || this.#controller.signal.aborted || !this.#host.owns(this.#handle)) {
      return;
    }
    this.#restoreVisibility();
    this.#presentation.finish(true);
  }
  #sync() {
    if (!this.#run || this.#controller.signal.aborted || this.#playing === this.#active) {
      return;
    }
    if (this.#active) {
      this.#run.play();
    } else {
      this.#run.pause();
    }
    this.#playing = this.#active;
  }
  #setActive = (active) => {
    this.#active = active;
    this.#sync();
  };
  #dispose = () => {
    const RUN = this.#run;
    this.#run = null;
    const WAS_CURRENT = this.#host.release(this.#handle);
    this.#restoreVisibility();
    this.#presentation.finish(false);
    this.#controller.abort();
    try {
      if (WAS_CURRENT && this.#host.empty) {
        this.#surface.element.remove();
      }
    } finally {
      RUN?.dispose?.();
    }
  };
  attach(container, scene, host) {
    this.#host = host;
    const SIGNAL = this.#controller.signal;
    const SURFACE = this.#surface;
    const HANDLE = createMountHandle(this.#setActive, this.#dispose, this.#presentation.presented);
    this.#handle = HANDLE;
    const CANCELLED = new Promise((resolve) => {
      SIGNAL.addEventListener("abort", () => resolve(false), { once: true });
    });
    const PREPARED = Promise.resolve().then(async () => {
      if (SIGNAL.aborted) {
        return false;
      }
      const PREPARED_RUN = await (0, this.#prepare)({
        surface: SURFACE,
        scene,
        signal: SIGNAL,
        present: this.#presentation.present
      });
      if (SIGNAL.aborted) {
        PREPARED_RUN?.dispose?.();
        return false;
      }
      this.#run = PREPARED_RUN;
      if (typeof this.#run?.play !== "function" || typeof this.#run.pause !== "function" || typeof this.#run.dispose !== "function") {
        throw new TypeError("scenario surface run play/pause/dispose");
      }
      this.#sync();
      this.#prepared = true;
      this.#reveal();
      return !SIGNAL.aborted;
    });
    HANDLE.ready = Promise.race([PREPARED, CANCELLED]).catch((error) => {
      try {
        HANDLE.dispose();
      } catch {
      }
      throw error;
    });
    try {
      host.replace(HANDLE);
      if (!SIGNAL.aborted) {
        const STYLE = SURFACE.element.style;
        this.#visibility = {
          value: STYLE.getPropertyValue("visibility"),
          priority: STYLE.getPropertyPriority("visibility")
        };
        STYLE.setProperty("visibility", "hidden", "important");
        container.append(SURFACE.element);
      }
    } catch (error) {
      try {
        HANDLE.dispose();
      } catch {
      }
      throw error;
    }
    return HANDLE;
  }
};
export {
  createScenario,
  createScenarioSurface,
  installShowcase,
  mountScenarioFrame
};
