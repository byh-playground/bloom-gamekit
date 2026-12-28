import { clockRates } from './rates.js';
import { FramePacer } from './frame-pacer.js';
const NO_CAPTURES = Object.freeze([]);
/** Fixed Simulation dt, separately adjustable real-time scheduling. No import side effects. */
export function createLoop(...args) {
    return new SimulationLoop().open(...args);
}
class SimulationLoop {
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
        render = () => {},
        inputPreview,
        rates,
        frame,
        backlogPolicy = 'drop',
        beforeFrame = () => {},
        canAdvance = () => true,
        canObserveInput = () => true,
        onAdvance = () => {},
        onPreviewError = () => {},
        onError = (error) => {
            throw error;
        },
        onInputRelease = () => {},
        onBacklogDrop = () => {},
        maxBacklogTicks = 8,
        requestFrame = globalThis.requestAnimationFrame?.bind(globalThis),
        cancelFrame = globalThis.cancelAnimationFrame?.bind(globalThis),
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

        if (!this.#session || typeof this.#session.poll !== 'function' || typeof this.#session.advance !== 'function') {
            throw new TypeError('session capability');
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
            this.#onBacklogDrop,
        ]) {
            if (typeof CALLBACK !== 'function') {
                throw new TypeError('loop callback');
            }
        }
        if (this.#backlogPolicy !== 'drop' && this.#backlogPolicy !== 'retain' && this.#backlogPolicy !== 'defer') {
            throw new RangeError('backlogPolicy');
        }
        if (!Number.isInteger(maxBacklogTicks) || maxBacklogTicks < 1 || maxBacklogTicks > 8192) {
            throw new RangeError('maxBacklogTicks');
        }
        this.#hasSubmission = typeof this.#session.submitInput === 'function';
        this.#configuredRates =
            rates === undefined
                ? null
                : clockRates({
                      ...rates,
                      tickRate: this.#session.profile.tickRate,
                  });
        // 프레임 제한: 자동 RAF와 frame(timestamp)이 같은 판정기를 씁니다. 없으면 RAF마다 그립니다.
        this.#pacer = frame === undefined ? null : new FramePacer(frame);
        this.#quantum = 1000 / this.#session.profile.tickRate;
        this.#maxBacklogMs = this.#quantum * maxBacklogTicks;

        this.#running = false;

        this.#accumulator = 0;
        this.#generation = 0;
        this.#timingGeneration = 0;
        // 마지막으로 그리기에 넘긴 화면 프레임 시각. 한 번도 없으면 null입니다.
        this.#frameAt = null;
        if (this.#inputPreview && typeof this.#inputPreview.observe !== 'function') {
            throw new TypeError('inputPreview observation capability');
        }
        this.#inputSequence = 0;
        this.#commandObservation = 0;
        this.#observedAt = -Infinity;
        this.#cached = null;
        this.#captureEpoch = -1;
        this.#captureBaseTick = -1;
        this.#captureSequence = -1;
        this.#observedCommands = [];

        // frameTimestamp: 그리기에 넘길 화면 프레임 시각. frame()은 RAF timestamp 그대로, 그 밖에는 pulse의 시각입니다.

        // rAF 한 번분: (프레임 제한 판정 →) 입력 관찰 → 밀린 틱 진행 → 그리기. 진행이 실패(stop·onError)하면 그리지 않습니다.
        // timestamp는 RAF timestamp입니다. 그렸으면 true입니다. 프레임 제한이 건너뛴 프레임은 아무것도 하지 않고 false를 돌려줍니다.

        return {
            get simulationTimeMs() {
                return OWNER.#last === undefined ? null : OWNER.#last - OWNER.#accumulator;
            },
            get rates() {
                return OWNER.#configuredRates;
            },
            get nextDeadlineMs() {
                return OWNER.#last === undefined
                    ? null
                    : OWNER.#last +
                          Math.max(
                              0,
                              OWNER.#quantum * (OWNER.#session.pace ?? OWNER.#session.metrics.pace) -
                                  OWNER.#accumulator,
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
            },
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
            reason,
        });
    }
    #observeInput = (timestamp) => {
        if (!Number.isFinite(timestamp)) {
            throw new TypeError('input observation timestamp');
        }
        if (!(0, this.#canObserveInput)()) {
            this.#cached = null;
            this.#inputPreview?.clear?.();
            return null;
        }
        const SAMPLED = (0, this.#getInput)(),
            PACKET =
                SAMPLED &&
                typeof SAMPLED === 'object' &&
                !ArrayBuffer.isView(SAMPLED) &&
                Object.hasOwn(SAMPLED, 'input');
        const INPUT = PACKET ? SAMPLED.input : SAMPLED,
            COMMANDS = PACKET ? (SAMPLED.commands ?? []) : [];
        if (!Array.isArray(COMMANDS)) {
            throw new TypeError('input packet commands');
        }
        const HELD = this.#observedCommands;
        if (HELD.length + COMMANDS.length > 64) {
            throw new RangeError('unsubmitted input command capacity');
        }
        for (const COMMAND of COMMANDS) {
            if (!COMMAND || COMMAND.payload === undefined) {
                throw new TypeError('command payload required');
            }
            HELD.push({
                observationId: ++this.#commandObservation,
                sequence: null,
                payload: COMMAND.payload.slice?.() ?? structuredClone(COMMAND.payload),
            });
        }
        this.#cached = {
            input: INPUT.slice?.() ?? structuredClone(INPUT),
            commands: HELD,
            predict: !PACKET || SAMPLED.predict !== false || HELD.length > 0 || this.#inputPreview?.active === true,
            continuationKey: PACKET ? SAMPLED.continuationKey : undefined,
            sequence: ++this.#inputSequence,
        };
        this.#observedAt = timestamp;
        if (this.#hasSubmission) {
            const PENDING = HELD.filter((command) => command.sequence === null);
            const SUBMISSION = this.#session.submitInput(this.#cached.input, {
                commands: PENDING.map((command) => command.payload),
            });
            if (SUBMISSION.commandSequences.length !== PENDING.length) {
                throw new Error('input submission command receipt');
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
                    commands: this.#cached.commands,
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
        this.#last = undefined;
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
        if (this.#handle !== undefined) {
            (0, this.#cancelFrame)?.(this.#handle);
        }
        this.#handle = undefined;
        this.#inputPreview?.clear?.();
        this.#pacer?.rebase();
        globalThis.removeEventListener?.('blur', this.#release);
        globalThis.document?.removeEventListener('visibilitychange', this.#hidden);
    };
    #renderFrame = (timestamp) => {
        if (timestamp !== undefined) {
            if (!Number.isFinite(timestamp)) {
                throw new TypeError('frame timestamp');
            }
            this.#frameAt = timestamp;
        }
        (0, this.#render)({
            session: this.#session,
            alpha: Math.min(1, this.#accumulator / this.#quantum),
            resimulating: this.#session.resimulating,
            frameTimeMs: this.#frameAt,
        });
    };
    #pulse(
        timestamp,
        { render: shouldRender = true, input: shouldSampleInput = true } = {},
        frameTimestamp = timestamp,
    ) {
        const CURRENT = this.#generation;
        try {
            if (!Number.isFinite(timestamp)) {
                throw new TypeError('frame timestamp');
            }
            if (this.#backlogPolicy === 'retain' && this.#last !== undefined && timestamp < this.#last) {
                throw new RangeError('retained loop timestamp cannot regress');
            }
            if (this.#backlogPolicy === 'defer' && this.#last !== undefined && timestamp < this.#last) {
                throw new RangeError('deferred loop timestamp cannot regress');
            }
            (0, this.#beforeFrame)(timestamp);
            if (CURRENT !== this.#generation) {
                return;
            }
            const TIMING = this.#timingGeneration;
            if (this.#last === undefined) {
                this.#last = timestamp;
            }
            const ELAPSED = Math.max(0, timestamp - this.#last);
            if (this.#backlogPolicy === 'drop' && ELAPSED > this.#maxBacklogMs) {
                const DROPPED_MS = this.#accumulator + ELAPSED;
                this.#accumulator = 0;
                this.#last = timestamp;
                if (typeof this.#inputPreview?.clockGap === 'function') {
                    this.#inputPreview.clockGap();
                } else {
                    this.#inputPreview?.clear?.();
                }
                this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, 'clock-gap');
            } else if (this.#backlogPolicy === 'defer' && ELAPSED > this.#maxBacklogMs) {
                const DROPPED_MS = this.#accumulator + ELAPSED;
                this.#accumulator = 0;
                this.#last = timestamp;
                if (typeof this.#inputPreview?.clockGap === 'function') {
                    this.#inputPreview.clockGap();
                } else {
                    this.#inputPreview?.clear?.();
                }
                this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, 'clock-gap');
            } else {
                if (this.#backlogPolicy === 'retain') {
                    this.#accumulator += ELAPSED;
                } else if (this.#backlogPolicy === 'defer') {
                    const ACCUMULATED_MS = this.#accumulator + ELAPSED;
                    if (ACCUMULATED_MS > this.#maxBacklogMs) {
                        const DROPPED_MS = ACCUMULATED_MS - this.#maxBacklogMs;
                        this.#accumulator = this.#maxBacklogMs;
                        if (typeof this.#inputPreview?.clockGap === 'function') {
                            this.#inputPreview.clockGap();
                        } else {
                            this.#inputPreview?.clear?.();
                        }
                        this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, 'backlog-overflow');
                    } else {
                        this.#accumulator = ACCUMULATED_MS;
                    }
                } else {
                    const CLAMPED_ELAPSED = Math.min(250, ELAPSED),
                        ACCUMULATED_MS = this.#accumulator + CLAMPED_ELAPSED,
                        MAX_CATCHUP_MS = this.#quantum * this.#session.profile.maxCatchupSteps,
                        INPUT_DROPPED_MS = ELAPSED - CLAMPED_ELAPSED,
                        BACKLOG_DROPPED_MS = Math.max(0, ACCUMULATED_MS - MAX_CATCHUP_MS);
                    this.#accumulator = Math.min(ACCUMULATED_MS, MAX_CATCHUP_MS);
                    this.#reportBacklogDrop(ELAPSED, INPUT_DROPPED_MS, timestamp, 'input-dt-clamp');
                    this.#reportBacklogDrop(ELAPSED, BACKLOG_DROPPED_MS, timestamp, 'backlog-overflow');
                }
                this.#last = timestamp;
            }
            if (!Number.isFinite(this.#accumulator) || this.#accumulator > Number.MAX_SAFE_INTEGER) {
                throw new RangeError('loop backlog exceeds safe milliseconds');
            }
            this.#session.poll();
            if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
                return;
            }
            // A manual deadline must not depend on another RAF arriving to refresh devices.
            if (
                shouldSampleInput &&
                (this.#inputPreview || this.#hasSubmission) &&
                (!this.#cached || timestamp - this.#observedAt >= this.#quantum)
            ) {
                this.#observeInput(timestamp);
            }
            let work = 0;
            while (
                !this.#session.closed &&
                !this.#session.resimulating &&
                work < this.#session.profile.maxCatchupSteps
            ) {
                // Scalar capability avoids allocating a complete metrics snapshot per pacing read.
                const PACE = this.#session.pace ?? this.#session.metrics.pace;
                if (this.#accumulator + 1e-7 < this.#quantum * PACE) {
                    break;
                }
                const ALLOWED = (0, this.#canAdvance)();
                if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
                    return;
                }
                if (!ALLOWED) {
                    if (this.#backlogPolicy === 'drop') {
                        const DROPPED_MS = Math.max(0, this.#accumulator - this.#quantum);
                        this.#accumulator = Math.min(this.#accumulator, this.#quantum);
                        this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, 'drop-policy');
                    }
                    break;
                }
                const SAMPLED =
                    this.#inputPreview || this.#hasSubmission || !shouldSampleInput
                        ? (this.#cached ?? (shouldSampleInput ? this.#observeInput(timestamp) : null))
                        : (0, this.#getInput)();
                if (!SAMPLED) {
                    break;
                }
                if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
                    return;
                }
                const PACKET =
                    SAMPLED &&
                    typeof SAMPLED === 'object' &&
                    !ArrayBuffer.isView(SAMPLED) &&
                    !(SAMPLED instanceof ArrayBuffer) &&
                    Object.hasOwn(SAMPLED, 'input');
                const INPUT_VALUE = PACKET ? SAMPLED.input : SAMPLED;
                const INPUT =
                    this.#inputPreview && this.#inputPreview.enabled !== false && ArrayBuffer.isView(INPUT_VALUE)
                        ? new INPUT_VALUE.constructor(INPUT_VALUE)
                        : INPUT_VALUE;
                if (PACKET) {
                    const COMMANDS = SAMPLED.commands ?? [];
                    if (!Array.isArray(COMMANDS)) {
                        throw new TypeError('input packet commands must be an array');
                    }
                    if (COMMANDS.length && typeof this.#session.queueCommand !== 'function') {
                        throw new TypeError('session does not support queued input commands');
                    }
                    for (const COMMAND of COMMANDS) {
                        if (!COMMAND || COMMAND.payload === undefined) {
                            throw new TypeError('input command payload required');
                        }
                        const PAYLOAD = ArrayBuffer.isView(COMMAND.payload)
                            ? new COMMAND.payload.constructor(COMMAND.payload)
                            : COMMAND.payload;
                        if (
                            (this.#inputPreview || this.#hasSubmission || !shouldSampleInput) &&
                            COMMAND.sequence !== null &&
                            COMMAND.sequence !== undefined
                        ) {
                            continue;
                        }
                        const SEQUENCE = this.#session.queueCommand(PAYLOAD);
                        if (!Number.isSafeInteger(SEQUENCE) || SEQUENCE < 0) {
                            throw new TypeError('session command sequence');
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
                    // capture 구간은 (epoch, baseTick)으로 가릅니다. core가 없으면(null) 별도 구간으로 보고 sequence를 다시 셉니다.
                    // 문자열 키 대신 두 정수를 따로 비교합니다(epoch·baseTick은 0 이상, 없음은 -1).
                    const LATEST = this.#session.localCaptureSequence;
                    const EPOCH = LATEST === null ? -1 : (this.#session.epoch ?? 0),
                        BASE_TICK = LATEST === null ? -1 : (this.#session.baseTick ?? 0);
                    if (EPOCH !== this.#captureEpoch || BASE_TICK !== this.#captureBaseTick) {
                        this.#captureEpoch = EPOCH;
                        this.#captureBaseTick = BASE_TICK;
                        this.#captureSequence = -1;
                    }
                    const CAPTURES =
                        LATEST !== null && LATEST > this.#captureSequence
                            ? this.#session.readLocalCaptures(this.#captureSequence, [])
                            : NO_CAPTURES;
                    for (let k = 0; k < CAPTURES.length; k++) {
                        const CAPTURE = CAPTURES[k];
                        this.#captureSequence = CAPTURE.sequence;
                        submission = {
                            ...CAPTURE,
                            predict: this.#cached?.predict !== false,
                            boundaryTick: this.#session.tick,
                            epoch: EPOCH,
                            timeMs: Math.max(timestamp, performance.now()),
                        };
                        const COMMANDS = CAPTURE.commands;
                        for (let c = 0; c < COMMANDS.length; c++) {
                            COMMANDS[c].observationId = this.#cached?.commands.find(
                                (o) => o.sequence === COMMANDS[c].sequence,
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
                // A completed tick still consumes debt after stop(), but never touches a reset/new run.
                if (TIMING !== this.#timingGeneration) {
                    return;
                }
                if (RESULT.status === 'advanced') {
                    this.#accumulator = Math.max(0, this.#accumulator - this.#quantum * PACE);
                } else if (this.#backlogPolicy === 'drop') {
                    const DROPPED_MS = Math.max(0, this.#accumulator - this.#quantum);
                    this.#accumulator = Math.min(this.#accumulator, this.#quantum);
                    this.#reportBacklogDrop(ELAPSED, DROPPED_MS, timestamp, 'drop-policy');
                }
                if (CURRENT !== this.#generation) {
                    return;
                }
                // 세 번째 값은 방금 끝난 틱의 예정 시각(simulationTimeMs와 같은 값)입니다. 표시 capture에 그대로 넘깁니다.
                (0, this.#onAdvance)(RESULT, submission, this.#last - this.#accumulator);
                if (CURRENT !== this.#generation || TIMING !== this.#timingGeneration) {
                    return;
                }
                if (RESULT.status !== 'advanced') {
                    break;
                }
            }
            // Rendering continues when the session is waiting for input or connection recovery.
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
        // RAF timestamp는 보조 타이머가 performance.now()로 먼저 진행한 시각보다 과거일 수 있습니다.
        // 틱 진행에는 루프가 본 마지막 시각보다 뒤로 가지 않는 시각을 쓰고(같은 시간을 두 번 세지 않게), 그리기에는 받은 시각을 그대로 넘깁니다.
        const TICK_AT = this.#last !== undefined && timestamp < this.#last ? this.#last : timestamp;
        if (this.#inputPreview || this.#hasSubmission) {
            this.#observeInput(TICK_AT);
        }
        return this.#pulse(TICK_AT, undefined, timestamp) === true;
    };
    #start = () => {
        if (this.#running) {
            return;
        }
        if (typeof this.#requestFrame !== 'function' || typeof this.#cancelFrame !== 'function') {
            throw new TypeError('frame scheduler');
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
        globalThis.addEventListener?.('blur', this.#release);
        globalThis.document?.addEventListener('visibilitychange', this.#hidden);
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
}
