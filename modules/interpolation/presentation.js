import { bufferInterval, commitInterval, intervalAt, retainRemoved } from './intervals.js';
import { capturePath, pointAt, samplePath } from './path.js';
import { RenderObject } from './render-object.js';
import {
    compileRenderSchema,
    captureRenderData,
    writeRenderFields,
    writeRenderModel,
} from './render-schema.js';
import { displayClock, finite, ordinal } from './schema.js';
import { evaluate } from './tracks.js';
import { BoundedPlayhead } from './playhead.js';
import {
    isLinearField,
    inferFieldResets,
    inferStateResets,
    positionDiscontinuity,
    seedFieldValues,
} from './render-policies.js';
function fraction(track, now, stepMs) {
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
    return (
        track?.generation === generation && track.plan === plan && !Number.isFinite(track.removedAt)
    );
}
// A spare never crosses identity/generation/schema. Keep its identity for an old #models WeakMap owner, but
// release world/model/path references and invalidate every cache that used the interval or array identity.
function retireInterval(track) {
    track.source = track.model = track.path = track.pathHead = undefined;
    track.history = track.spare = track.previous = undefined;
    track.sampleValues = track.sampledInterval = track.sampledFrom = track.sampledHold = undefined;
    track.movingFor = track.movingFields = track.movingWrites = undefined;
    if (!track.plan?.flatNumeric) {
        track.target?.values.fill(undefined);
        track.target?.shapes.fill(undefined);
        track.from?.fill(undefined);
        track.initialShapes?.fill(undefined);
    }
    track.heldFields?.clear();
}

/**
 * 선언 필드만 소유하는 표시 계층. 시뮬/입력/자체 타이머 없이 일반 중첩 모델을 제공합니다.
 * capture packet은 전체 생존 목록과 명시적인 마지막 표본이며 기존 revision/sequence 계약을 따릅니다.
 */
export class PresentationRuntime {
    #stepMs;
    #tracks = new Map();
    #trackBuffer = new Map();
    #sources = new WeakMap();
    #models = new WeakMap();
    #preview = new Map();
    #previewBuffer = new Map();
    #previewSelection = new Map();
    #previewSources = new WeakMap();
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
        captures: 0,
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
    constructor({
        stepMs,
        snapDistance,
        extrapolation,
        delayMs = 0,
        adaptiveMaxDelayMs,
        clock = 'fixed',
    } = {}) {
        this.#stepMs = finite(stepMs, 'stepMs');
        this.#delayMs = finite(delayMs, 'delayMs');
        if (!['fixed', 'bounded'].includes(clock)) {
            throw new TypeError('unknown presentation clock policy');
        }
        if (clock === 'bounded' && !delayMs) {
            throw new TypeError('bounded clock requires a positive delayMs');
        }
        if (
            adaptiveMaxDelayMs !== undefined &&
            (clock !== 'bounded' ||
                finite(adaptiveMaxDelayMs, 'adaptiveMaxDelayMs') < delayMs ||
                adaptiveMaxDelayMs > stepMs * 16)
        ) {
            throw new RangeError(
                'adaptiveMaxDelayMs requires bounded clock and must be between delayMs and 16 steps',
            );
        }
        this.#playhead =
            clock === 'bounded' ? new BoundedPlayhead(stepMs, delayMs, adaptiveMaxDelayMs) : null;
        if (delayMs < 0 || delayMs > stepMs * 16) {
            throw new RangeError('delayMs must be between 0 and 16 steps');
        }
        if (delayMs && extrapolation) {
            throw new TypeError('delayed authority cannot also extrapolate');
        }
        if (stepMs <= 0) {
            throw new RangeError('stepMs must be positive');
        }
        if (snapDistance !== undefined && finite(snapDistance, 'snapDistance') <= 0) {
            throw new RangeError('snapDistance must be positive');
        }
        this.#snapDistance = snapDistance;
        if (extrapolation) {
            if (
                !Array.isArray(extrapolation.fields) ||
                new Set(extrapolation.fields).size !== extrapolation.fields.length ||
                Array.from(extrapolation.fields).some((x) => typeof x !== 'string')
            ) {
                throw new TypeError('extrapolation.fields must be unique paths');
            }
            if (finite(extrapolation.maxMs, 'maxMs') <= 0) {
                throw new RangeError('maxMs must be positive');
            }
            if (extrapolation.maxMs < stepMs) {
                throw new RangeError('maxMs must cover the correction stepMs');
            }
            this.#extrapolation = {
                fields: new Set(extrapolation.fields),
                maxMs: extrapolation.maxMs,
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
        return FEEDBACK
            ? { reserveFloorMs: FEEDBACK.floorMs, starvationEpisodes: FEEDBACK.episodes }
            : null;
    }

    #displayTime(nowMs) {
        return this.#playhead ? this.#playhead.sample(nowMs) : nowMs - this.#delayMs - this.#origin;
    }
    /** Finish authority and advance the same display clock through a finite effects tail. */
    finish({ tailMs } = {}, nowMs) {
        nowMs = this.#clock(nowMs);
        if (!this.#playhead) {
            throw new Error('terminal presentation requires a bounded clock');
        }
        if (finite(tailMs, 'tailMs') < 0) {
            throw new RangeError('tailMs must be nonnegative');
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
        if (!this.#playhead || finite(rate, 'rate') < 0) {
            throw new RangeError('setRate requires a bounded clock and nonnegative rate');
        }
        if (rate === 0 && this.#playhead.rate !== 0) {
            const AUTHORITY_VIEW = this.#freezeAuthorityView(nowMs),
                DISPLAY_VIEW = this.#freezeView(nowMs);
            this.#pausedAuthorityView = AUTHORITY_VIEW;
            this.#pausedView = DISPLAY_VIEW;
            this.#pausedAt = nowMs;
        } else if (rate > 0) {
            if (this.#pausedView && this.#pausedAt !== null) {
                for (const PREVIEW of this.#preview.values()) {
                    if (PREVIEW.releaseTimeMs === undefined) {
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
        const PREVIEW = this.#preview,
            SELECTION = this.#previewSelection,
            SOURCES = this.#previewSources;
        this.#preview = new Map();
        this.#previewSelection = new Map();
        this.#previewSources = new WeakMap();
        try {
            return this.#freezeView(nowMs);
        } finally {
            this.#preview = PREVIEW;
            this.#previewSelection = SELECTION;
            this.#previewSources = SOURCES;
        }
    }
    #freezeView(nowMs) {
        const FRAME = this.frame(nowMs),
            ITEMS = new Map(),
            MODELS = new WeakMap();
        FRAME.forEach((model, id, generation) => {
            const TRACK = this.#tracks.get(id),
                PREVIEW = this.#preview.get(id),
                SELECTED =
                    PREVIEW &&
                    PREVIEW.generation === generation &&
                    this.#previewSelection.get(id) === generation,
                MODEL = structuredClone(model),
                PATH = [];
            if (TRACK.plan.path && !SELECTED) {
                FRAME.pathInto(id, generation, PATH);
            }
            const ITEM = {
                generation,
                model: MODEL,
                path: PATH,
                hasPath: !!TRACK.plan.path,
                selected: !!SELECTED,
            };
            ITEMS.set(id, ITEM);
            MODELS.set(MODEL, ITEM);
        });
        return { items: ITEMS, models: MODELS };
    }
    get previewMetrics() {
        return {
            ...this.#previewMetrics,
        };
    }
    /** Select game-owned local identities only; remote authoritative tracks remain unchanged. */
    selectPreview(identities) {
        if (this.#playhead && this.#playhead.terminalEnd !== null) {
            throw new Error('terminal presentation cannot start a local preview');
        }
        if (!Array.isArray(identities)) {
            throw new TypeError('preview identities must be an array');
        }
        const NEXT = new Map();
        for (const IDENTITY of identities) {
            if (
                !IDENTITY ||
                typeof IDENTITY.id !== 'string' ||
                !IDENTITY.id ||
                !Number.isSafeInteger(IDENTITY.generation) ||
                IDENTITY.generation < 0 ||
                NEXT.has(IDENTITY.id)
            ) {
                throw new TypeError('invalid preview identity');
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
        this.#previewSources = new WeakMap();
    }
    releasePreview(nowMs) {
        nowMs = this.#clock(nowMs);
        if (this.#delayMs) {
            // Keep a separate local handoff until the buffered clock reaches this
            // checkpoint. Rewriting its historical interval would also corrupt remote
            // shapes/paths; immediately exposing it would rewind the local body.
            for (const [ID, PREVIEW] of this.#preview) {
                if (PREVIEW.releaseAt !== undefined) {
                    continue;
                }
                const TRACK = this.#tracks.get(ID);
                if (!TRACK || TRACK.generation !== PREVIEW.generation) {
                    continue;
                }
                const PAUSED = this.#pausedView?.items.get(ID),
                    FROZEN =
                        PAUSED?.generation === PREVIEW.generation
                            ? captureRenderData(PREVIEW.plan, PAUSED.model)
                            : null,
                    FROM = FROZEN
                        ? FROZEN.values.slice()
                        : PREVIEW.plan.fields.map((_, i) => this.#value(PREVIEW, i, nowMs)),
                    RESET = new Set();
                inferStateResets(
                    PREVIEW.plan.policies,
                    FROZEN ?? PREVIEW.target,
                    TRACK.target,
                    RESET,
                );
                for (const I of RESET) {
                    FROM[I] = TRACK.target.values[I];
                }
                const DISPLAY_TIME = this.#playhead ? this.#displayTime(nowMs) : null,
                    RELEASE_AT = this.#playhead
                        ? Infinity
                        : Math.max(nowMs, this.#origin + TRACK.timeMs + this.#delayMs),
                    START = this.#playhead ? DISPLAY_TIME : nowMs,
                    END = this.#playhead ? Math.max(DISPLAY_TIME, TRACK.timeMs) : RELEASE_AT;
                this.#preview.set(ID, {
                    ...PREVIEW,
                    from: FROM,
                    target: TRACK.target,
                    at: START,
                    durationMs: END - START,
                    releaseAt: RELEASE_AT,
                    releaseTimeMs: this.#playhead ? TRACK.timeMs : undefined,
                    sampledAt: -Infinity,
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
            const TYPE = entity.type ?? entity.source.constructor,
                PLAN = compileRenderSchema(TYPE),
                DATA = captureRenderData(PLAN, entity.source);
            return {
                id: entity.id,
                generation: entity.generation,
                type: TYPE,
                source: writeRenderModel(PLAN, {}, DATA.values, DATA.shapes),
            };
        });
    }
    /** Publish immediate schema-only local fork models. This never replaces authoritative tracks. */
    capturePreview(packet, nowMs) {
        const STARTED = performance.now();
        let bytes = 0;
        nowMs = this.#clock(nowMs);
        if (this.#playhead && this.#playhead.terminalEnd !== null) {
            throw new Error('terminal presentation cannot capture a local preview');
        }
        if (!packet || !Array.isArray(packet.entities)) {
            throw new TypeError('preview packet entities');
        }
        const REVISION = ordinal(packet.revision, 'preview revision'),
            SEQUENCE = ordinal(packet.sequence, 'preview sequence'),
            TIME_MS = finite(packet.timeMs, 'preview timeMs');
        if (
            REVISION !== this.#revision ||
            REVISION < this.#previewRevision ||
            (REVISION === this.#previewRevision && SEQUENCE <= this.#previewSequence) ||
            TIME_MS < this.#previewTimeMs
        ) {
            return false;
        }
        if (TIME_MS < this.#now) {
            return false;
        }
        const NEXT = new Map(),
            SOURCES = new WeakMap();
        for (const ENTITY of packet.entities) {
            if (
                !ENTITY ||
                typeof ENTITY.id !== 'string' ||
                !ENTITY.id ||
                !Number.isSafeInteger(ENTITY.generation) ||
                ENTITY.generation < 0 ||
                NEXT.has(ENTITY.id)
            ) {
                throw new TypeError('invalid preview entity');
            }
            if (this.#previewSelection.get(ENTITY.id) !== ENTITY.generation) {
                continue;
            }
            if (!ENTITY.source || typeof ENTITY.source !== 'object') {
                throw new TypeError('preview source required');
            }
            const PLAN = compileRenderSchema(ENTITY.type ?? ENTITY.source.constructor),
                AUTHORITY = this.#tracks.get(ENTITY.id);
            if (
                !AUTHORITY ||
                Number.isFinite(AUTHORITY.removedAt) ||
                AUTHORITY.generation !== ENTITY.generation ||
                AUTHORITY.plan !== PLAN
            ) {
                throw new TypeError(
                    'preview must match a live authoritative render identity and schema',
                );
            }
            const DATA = captureRenderData(PLAN, ENTITY.source),
                OLD = this.#preview.get(ENTITY.id);
            const INITIAL = ENTITY.initialSource
                ? captureRenderData(PLAN, ENTITY.initialSource)
                : AUTHORITY.target;
            const SAME = OLD && OLD.generation === ENTITY.generation && OLD.plan === PLAN;
            const PAUSED = this.#pausedView?.items.get(ENTITY.id),
                FROZEN =
                    PAUSED?.generation === ENTITY.generation
                        ? captureRenderData(PLAN, PAUSED.model)
                        : null,
                FROM = FROZEN
                    ? FROZEN.values.slice()
                    : SAME
                      ? PLAN.fields.map((_, i) =>
                            this.#value(
                                OLD,
                                i,
                                OLD.releaseTimeMs === undefined ? nowMs : this.#displayTime(nowMs),
                            ),
                        )
                      : PLAN.fields.map((_, i) => this.#value(AUTHORITY, i, nowMs));
            // Preview uses receipt time, but STATE_KEY still marks a semantic boundary.
            // Do not connect a prior displayed pose across that boundary on fork replay.
            const RESET = new Set();
            inferStateResets(PLAN.policies, FROZEN ?? (SAME ? OLD.target : INITIAL), DATA, RESET);
            for (const INDEX of RESET) {
                FROM[INDEX] = DATA.values[INDEX];
            }
            const PHASE_START = finite(packet.phaseStartMs ?? nowMs, 'phaseStartMs'),
                AT = this.#pausedView ? nowMs : SAME ? nowMs : Math.min(nowMs, PHASE_START),
                END = this.#pausedView
                    ? nowMs + Math.max(1, packet.stepMs ?? this.#stepMs)
                    : Math.max(nowMs + 1, PHASE_START + (packet.stepMs ?? this.#stepMs));
            const MODEL = SAME ? OLD.model : {};
            bytes += DATA.values.length * 8 + DATA.shapes.length * 4;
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
                sampleValues: SAME ? OLD.sampleValues : undefined,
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
            const ITEM =
                value && typeof value === 'object' ? this.#pausedView.models.get(value) : null;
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
        // bounded 시계는 표본을 넣을 시각을 고릅니다(BoundedPlayhead.captureAt). 표시 시계를 밀지 않는 것이 기본입니다.
        const OBSERVED_AT = this.#clock(nowMs);
        const RECEIVED_AT =
            this.#playhead?.pacing && receivedAtMs !== null
                ? finite(receivedAtMs, 'receivedAtMs')
                : null;
        nowMs = this.#playhead ? this.#playhead.captureAt(this.#now, OBSERVED_AT) : OBSERVED_AT;
        if (!packet || typeof packet !== 'object') {
            throw new TypeError('packet must be an object');
        }
        const REVISION = ordinal(packet.revision, 'revision'),
            SEQUENCE = ordinal(packet.sequence, 'sequence'),
            TIME_MS = finite(packet.timeMs, 'timeMs');
        const MODE = packet.mode ?? 'continuous';
        if (!['continuous', 'reset', 'load', 'rollback'].includes(MODE)) {
            throw new TypeError('unknown capture mode');
        }
        if (
            REVISION < this.#revision ||
            (REVISION === this.#revision && SEQUENCE <= this.#sequence)
        ) {
            return false;
        }
        const CHANGED = REVISION !== this.#revision;
        if (this.#revision >= 0 && CHANGED && MODE === 'continuous') {
            throw new RangeError('new revision requires reset, load or rollback');
        }
        if (!CHANGED && MODE !== 'continuous') {
            throw new RangeError('reset, load and rollback require a newer revision');
        }
        if (!CHANGED && TIME_MS < this.#timeMs) {
            return false;
        }
        if (!Array.isArray(packet.entities)) {
            throw new TypeError('entities must be an array');
        }
        const ORIGIN = CHANGED ? nowMs - TIME_MS : this.#origin;
        const PLAYHEAD_PLAN = this.#playhead?.prepare(
            TIME_MS,
            nowMs,
            CHANGED,
            MODE !== 'continuous',
        );
        if (PLAYHEAD_PLAN && (!Number.isFinite(ORIGIN) || !Number.isFinite(PLAYHEAD_PLAN.time))) {
            throw new RangeError('bounded presentation clock overflow');
        }
        const NEXT = this.#trackBuffer,
            SOURCES = new WeakMap(),
            PREVIEWS = this.#previewBuffer,
            PREVIEW_SOURCES = new WeakMap(),
            RESET_FIELDS = new Set();
        NEXT.clear();
        PREVIEWS.clear();
        let preparing;
        try {
            for (const ENTITY of packet.entities) {
                if (!ENTITY || typeof ENTITY.id !== 'string' || !ENTITY.id || NEXT.has(ENTITY.id)) {
                    throw new TypeError('entity IDs must be nonempty and unique');
                }
                const GENERATION = ordinal(ENTITY.generation, 'generation'),
                    SOURCE = ENTITY.source;
                if (!SOURCE || typeof SOURCE !== 'object' || SOURCES.has(SOURCE)) {
                    throw new TypeError('entity sources must be unique objects');
                }
                if (ENTITY.teleport !== undefined && typeof ENTITY.teleport !== 'boolean') {
                    throw new TypeError('teleport must be boolean');
                }
                const PLAN = compileRenderSchema(ENTITY.type ?? SOURCE.constructor);
                const OLD = this.#tracks.get(ENTITY.id),
                    PREVIEW = this.#preview.get(ENTITY.id),
                    MATCHES = matchesLiveTrack(OLD, GENERATION, PLAN),
                    SAME = MODE === 'continuous' && MATCHES,
                    REUSABLE = this.#delayMs && MATCHES ? OLD.spare : undefined;
                const TERMINAL = ENTITY.endTimeMs !== undefined,
                    SAMPLE_TIME_MS = TERMINAL ? finite(ENTITY.endTimeMs, 'endTimeMs') : TIME_MS;
                if (TERMINAL) {
                    if (!this.#delayMs || MODE !== 'continuous' || ENTITY.teleport) {
                        throw new TypeError(
                            'terminal samples require continuous delayed presentation',
                        );
                    }
                    const FLOOR = CHANGED ? TIME_MS - this.#stepMs : this.#timeMs;
                    if (SAMPLE_TIME_MS < FLOOR || SAMPLE_TIME_MS > TIME_MS) {
                        throw new RangeError(
                            'endTimeMs must be inside the current capture interval',
                        );
                    }
                    if (!SAME) {
                        if (!ENTITY.initialSource || ENTITY.initialTimeMs === undefined) {
                            throw new TypeError(
                                'a new terminal identity requires initialSource and initialTimeMs',
                            );
                        }
                        const START = finite(ENTITY.initialTimeMs, 'initialTimeMs');
                        if (START < FLOOR || START >= SAMPLE_TIME_MS) {
                            throw new RangeError(
                                'terminal birth must precede its end inside the capture interval',
                            );
                        }
                    }
                }
                preparing = REUSABLE;
                if (this.#extrapolation) {
                    for (const FIELD of PLAN.fields) {
                        if (
                            this.#extrapolation.fields.has(FIELD.name) &&
                            !isLinearField(FIELD.code)
                        ) {
                            throw new TypeError('extrapolation requires LINEAR: ' + FIELD.name);
                        }
                    }
                }
                const TARGET = captureRenderData(PLAN, SOURCE, REUSABLE?.target);
                const INITIAL =
                    ENTITY.initialSource === undefined
                        ? null
                        : captureRenderData(PLAN, ENTITY.initialSource);
                const RESET = this.#delayMs ? (REUSABLE?.heldFields ?? new Set()) : RESET_FIELDS;
                if (!this.#delayMs) {
                    RESET.clear();
                }
                if (ENTITY.resetFields !== undefined) {
                    if (!Array.isArray(ENTITY.resetFields)) {
                        throw new TypeError('resetFields must be an array');
                    }
                    for (const NAME of ENTITY.resetFields) {
                        const INDEX = PLAN.indices.get(NAME);
                        if (INDEX === undefined || RESET.has(INDEX)) {
                            throw new TypeError('resetFields must contain unique declared paths');
                        }
                        RESET.add(INDEX);
                    }
                }
                const SNAP =
                    MODE !== 'continuous' ||
                    ENTITY.teleport === true ||
                    (!!SAME &&
                        !TERMINAL &&
                        positionDiscontinuity(PLAN.policies, OLD, TARGET, this.#snapDistance));
                if (
                    this.#delayMs &&
                    SAME &&
                    !SNAP &&
                    !TERMINAL &&
                    PREVIEW?.generation === GENERATION &&
                    PREVIEW.plan === PLAN
                ) {
                    PREVIEWS.set(ENTITY.id, PREVIEW);
                    PREVIEW_SOURCES.set(PREVIEW.source, PREVIEW);
                }
                if (SAME && !SNAP) {
                    inferFieldResets(PLAN.policies, OLD, TARGET, SAMPLE_TIME_MS, RESET);
                }
                const PREVIEW_SELECTED =
                    SAME &&
                    !SNAP &&
                    !TERMINAL &&
                    PREVIEW?.generation === GENERATION &&
                    this.#previewSelection.get(ENTITY.id) === GENERATION;
                const REUSE_FROM = SAME && !SNAP && !this.#delayMs && !PREVIEW_SELECTED;
                // A buffered continuation starts from the previous target (a preview or reuse never applies there).
                const FROM =
                    this.#delayMs && SAME && !SNAP
                        ? copyFields(OLD.target.values, REUSABLE?.from)
                        : PREVIEW_SELECTED
                          ? this.#previewFrom(PLAN, PREVIEW, nowMs)
                          : REUSE_FROM
                            ? OLD.from
                            : !SAME && !SNAP
                              ? INITIAL
                                  ? INITIAL.values.slice()
                                  : seedFieldValues(PLAN.policies, TARGET.values)
                              : this.#delayMs
                                ? copyFields(TARGET.values, REUSABLE?.from)
                                : TARGET.values.slice();
                const VELOCITY = this.#extrapolation ? new Array(PLAN.fields.length).fill(0) : null;
                if (this.#delayMs) {
                    // Delayed authority never reuses or extrapolates (constructor), so of the per-field rules below only a
                    // rising DECAY restarts from its new value; every other buffered field already holds the prior target.
                    if (SAME && !SNAP) {
                        for (const I of PLAN.policies.decays) {
                            const VALUE = TARGET.values[I],
                                PRIOR = OLD.target.values[I];
                            if (
                                !RESET.has(I) &&
                                typeof VALUE === 'number' &&
                                typeof PRIOR === 'number' &&
                                VALUE > PRIOR
                            ) {
                                FROM[I] = VALUE;
                            }
                        }
                    }
                }
                for (let i = 0; !this.#delayMs && i < PLAN.fields.length; i++) {
                    const FIELD = PLAN.fields[i],
                        VALUE = TARGET.values[i],
                        USE_PREVIOUS_VALUE =
                            REUSE_FROM &&
                            !RESET.has(i) &&
                            typeof VALUE === 'number' &&
                            typeof OLD.target.values[i] === 'number' &&
                            (!PREVIEW || PREVIEW.generation !== GENERATION),
                        PREVIOUS_VALUE = USE_PREVIOUS_VALUE
                            ? this.#value(OLD, i, nowMs)
                            : undefined;
                    if (REUSE_FROM && !USE_PREVIOUS_VALUE) {
                        FROM[i] = VALUE;
                    }
                    // Buffered state changes occur at the target simulation time, not receipt time.
                    if (RESET.has(i) && !this.#delayMs && !REUSE_FROM) {
                        FROM[i] = VALUE;
                    }
                    if (
                        !SAME &&
                        !SNAP &&
                        INITIAL &&
                        this.#extrapolation?.fields.has(FIELD.name) &&
                        typeof FROM[i] === 'number' &&
                        typeof VALUE === 'number'
                    ) {
                        if (!Number.isFinite(FROM[i] - VALUE)) {
                            throw new RangeError(
                                'extrapolation correction overflow: ' + FIELD.name,
                            );
                        }
                    }
                    if (
                        SAME &&
                        !SNAP &&
                        !RESET.has(i) &&
                        typeof VALUE === 'number' &&
                        typeof OLD.target.values[i] === 'number'
                    ) {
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
                                throw new TypeError('extrapolation requires LINEAR: ' + FIELD.name);
                            }
                            const DELTA = TIME_MS - OLD.timeMs;
                            if (DELTA > 0) {
                                const DISTANCE = VALUE - OLD.target.values[i];
                                VELOCITY[i] = !Number.isFinite(DELTA)
                                    ? (VALUE / 2 - OLD.target.values[i] / 2) /
                                      (TIME_MS / 2 - OLD.timeMs / 2)
                                    : !Number.isFinite(DISTANCE)
                                      ? ((VALUE / 2 - OLD.target.values[i] / 2) / DELTA) * 2
                                      : DISTANCE / DELTA;
                            } else {
                                VELOCITY[i] = OLD.velocity[i];
                            }
                            if (!Number.isFinite(VELOCITY[i])) {
                                throw new RangeError(
                                    'extrapolation velocity overflow: ' + FIELD.name,
                                );
                            }
                            if (!Number.isFinite(FROM[i] - VALUE)) {
                                throw new RangeError(
                                    'extrapolation correction overflow: ' + FIELD.name,
                                );
                            }
                        }
                    }
                }
                const TRACK = REUSE_FROM ? OLD : (REUSABLE ?? {}),
                    OLD_PATH = OLD?.path,
                    OLD_TIME_MS = OLD?.timeMs,
                    MODEL = SAME ? OLD.model : {},
                    // 같은 액터의 새 revision도 숫자 작업 배열은 공유할 수 있다.
                    // 첫 표본이 모든 칸을 덮어쓴다. 외부 모델은 위에서 새로 만든다.
                    SAMPLE_VALUES =
                        SAME || (MATCHES && PLAN.flatNumeric) ? OLD.sampleValues : undefined;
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
                        resetAt: PLAYHEAD_PLAN
                            ? ORIGIN + PLAYHEAD_PLAN.time
                            : nowMs - this.#delayMs,
                        seeded:
                            !SNAP &&
                            (!!INITIAL || PLAN.policies.origins.some((i) => i !== undefined)),
                        initialTimeMs: ENTITY.initialTimeMs,
                        deferHistory: true,
                    });
                    if (TERMINAL) {
                        TRACK.removedAt = ORIGIN + SAMPLE_TIME_MS;
                    }
                    TRACK.previous = OLD;
                    TRACK.continuous = SAME && !SNAP;
                    TRACK.initialShapes = PLAN.flatNumeric
                        ? TARGET.shapes
                        : copyFields(
                              SAME && !SNAP
                                  ? OLD.target.shapes
                                  : !SNAP && INITIAL
                                    ? INITIAL.shapes
                                    : TARGET.shapes,
                              TRACK.initialShapes,
                          );
                    // Shape and descendants are one state. Holding only the old shape with reset
                    // target fields can expose {}, or interpolate fields from different phases.
                    TRACK.heldFields = RESET;
                    for (const NODE of PLAN.nodes) {
                        if (
                            NODE.field === undefined &&
                            !Object.is(TRACK.initialShapes[NODE.index], TARGET.shapes[NODE.index])
                        ) {
                            for (const INDEX of NODE.fields) {
                                TRACK.heldFields.add(INDEX);
                            }
                        }
                    }
                    const PRIOR =
                        SAME && !SNAP
                            ? OLD.target.values
                            : !SNAP && INITIAL
                              ? INITIAL.values
                              : TARGET.values;
                    for (const INDEX of TRACK.heldFields) {
                        FROM[INDEX] = PRIOR[INDEX];
                    }
                }
                const PATH_START = this.#delayMs
                    ? intervalStart
                    : SAME && !SNAP
                      ? OLD_TIME_MS
                      : !SNAP && INITIAL
                        ? (ENTITY.initialTimeMs ?? TIME_MS - this.#stepMs)
                        : TIME_MS;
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
                    this.#stepMs,
                );
                TRACK.source = SOURCE;
                NEXT.set(ENTITY.id, TRACK);
                SOURCES.set(SOURCE, TRACK);
                preparing = undefined;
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
            const HISTORY_LIMIT =
                Math.ceil((this.#playhead?.historyDelayMs ?? this.#delayMs) / this.#stepMs) + 2;
            for (const TRACK of NEXT.values()) {
                const OLD = TRACK.previous;
                if (OLD) {
                    OLD.spare = undefined;
                }
                // A reset drops all readable history. Recycle the prior active interval only
                // now that validation is complete, keeping the new revision's model detached.
                const RETIRED =
                    commitInterval(TRACK, OLD, TRACK.continuous, HISTORY_LIMIT) ??
                    (CHANGED && matchesLiveTrack(OLD, TRACK.generation, TRACK.plan)
                        ? OLD
                        : undefined);
                if (RETIRED) {
                    retireInterval(RETIRED);
                }
                TRACK.spare = RETIRED;
                TRACK.previous = undefined;
            }
        }
        if (!CHANGED && MODE === 'continuous') {
            retainRemoved(NEXT, this.#tracks, {
                origin: ORIGIN,
                timeMs: TIME_MS,
                // Paused frames are held separately; prune live history against the
                // latest bounded window instead of retaining an unbounded pause backlog.
                nowMs: PLAYHEAD_PLAN
                    ? ORIGIN +
                      (this.#playhead.rate === 0
                          ? TIME_MS - this.#playhead.historyDelayMs - this.#stepMs
                          : PLAYHEAD_PLAN.time) +
                      this.#delayMs
                    : nowMs,
                delayMs: this.#delayMs,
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
            // Explicit seek/reset while paused is a new scene, not hidden live progress.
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
        const FIELDS = track.plan.fields,
            MOVING = [];
        for (let i = 0; i < FIELDS.length; i++) {
            if (
                track.from[i] != null &&
                track.target.values[i] != null &&
                FIELDS[i].kind !== 'discrete' &&
                !track.heldFields?.has(i)
            ) {
                MOVING.push(i);
            }
        }
        const PATH = track.plan.path,
            WRITES = MOVING.slice();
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
        const FIELDS = track.plan.fields,
            FROM_VALUES = track.from,
            TO_VALUES = track.target.values,
            HELD = track.heldFields,
            HOLD = track.buffered && now < track.at + track.durationMs,
            ALPHA = fraction(track, now, track.durationMs ?? this.#stepMs),
            COUNT = indices ? indices.length : out.length;
        for (let at = 0; at < COUNT; at++) {
            const INDEX = indices ? indices[at] : at,
                FIELD = FIELDS[INDEX],
                FROM = FROM_VALUES[INDEX],
                TO = TO_VALUES[INDEX];
            if (FROM == null || TO == null || FIELD.kind === 'discrete' || HELD?.has(INDEX)) {
                out[INDEX] = HOLD ? FROM : TO;
            } else if (FIELD.code === RenderObject.CYCLE) {
                if (ALPHA === 1) {
                    out[INDEX] = TO;
                } else {
                    const VALUE = evaluate('number', FROM, TO < FROM ? TO + 1 : TO, ALPHA);
                    out[INDEX] = VALUE > 1 ? VALUE - 1 : VALUE;
                }
            } else {
                out[INDEX] = evaluate(FIELD.kind, FROM, TO, ALPHA);
            }
        }
    }
    #value(track, index, now) {
        const FIELD = track.plan.fields[index],
            FROM = track.from[index],
            TO = track.target.values[index];
        if (
            FROM == null ||
            TO == null ||
            FIELD.kind === 'discrete' ||
            track.heldFields?.has(index)
        ) {
            return track.buffered && now < track.at + track.durationMs ? FROM : TO;
        }
        const ALPHA = fraction(track, now, track.durationMs ?? this.#stepMs);
        if (!track.preview && this.#extrapolation?.fields.has(FIELD.name)) {
            const AGE = Math.min(this.#extrapolation.maxMs, Math.max(0, now - track.at));
            // 같은 표현이지만 to + (from-to)는 큰 목표에서 작은 from을 잃습니다.
            const VALUE = evaluate('number', FROM, TO, ALPHA) + track.velocity[index] * AGE;
            if (!Number.isFinite(VALUE)) {
                throw new RangeError('extrapolated render value overflow: ' + FIELD.name);
            }
            return VALUE;
        }
        if (FIELD.code === RenderObject.CYCLE) {
            if (ALPHA === 1) {
                return TO;
            }
            const VALUE = evaluate('number', FROM, TO < FROM ? TO + 1 : TO, ALPHA);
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
        if (
            preview?.releaseAt !== undefined &&
            (preview.releaseTimeMs === undefined
                ? nowMs >= preview.releaseAt
                : this.#displayTime(nowMs) >= preview.releaseTimeMs)
        ) {
            this.#preview.delete(id);
            this.#previewSources.delete(preview.source);
            preview = null;
        }
        if (
            preview &&
            preview.generation === generation &&
            this.#previewSelection.get(id) === generation
        ) {
            if (
                preview.sampledAt !== nowMs ||
                (preview.releaseTimeMs !== undefined &&
                    preview.sampledPlayheadRevision !== this.#playheadRevision)
            ) {
                const VALUES = (preview.sampleValues ??= new Array(preview.plan.fields.length));
                for (let i = 0; i < VALUES.length; i++) {
                    VALUES[i] = this.#value(
                        preview,
                        i,
                        preview.releaseTimeMs === undefined ? nowMs : this.#displayTime(nowMs),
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
        if (
            TRACK.sampledAt !== nowMs ||
            (this.#playhead && TRACK.sampledPlayheadRevision !== this.#playheadRevision)
        ) {
            const VALUES = (TRACK.sampleValues ??= new Array(TRACK.plan.fields.length)),
                HOLD = INTERVAL.buffered && AT < INTERVAL.at + INTERVAL.durationMs,
                PATH = TRACK.plan.path;
            // Inside one interval and hold state, held, discrete and missing fields keep the values already written:
            // only the moving fields (and the path head) change from frame to frame.
            const MOVING_ONLY =
                !this.#extrapolation &&
                TRACK.sampledInterval === INTERVAL &&
                TRACK.sampledFrom === INTERVAL.from &&
                TRACK.sampledHold === HOLD;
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
            if (
                !MOVING_ONLY ||
                !writeRenderFields(TRACK.plan, TRACK.model, VALUES, INTERVAL.movingWrites)
            ) {
                writeRenderModel(
                    TRACK.plan,
                    TRACK.model,
                    VALUES,
                    HOLD ? INTERVAL.initialShapes : INTERVAL.target.shapes,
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
            const MODEL =
                source && typeof source === 'object' ? this.#pausedView.models.get(source) : null;
            const PREVIEW =
                    source && typeof source === 'object' ? this.#previewSources.get(source) : null,
                OWNER =
                    PREVIEW && this.#previewSelection.get(PREVIEW.id) === PREVIEW.generation
                        ? PREVIEW
                        : source && typeof source === 'object'
                          ? this.#sources.get(source)
                          : null;
            const ITEM = MODEL || (OWNER && this.#pausedView.items.get(OWNER.id));
            this.#now = nowMs;
            return ITEM && (!OWNER || ITEM.generation === OWNER.generation) ? ITEM.model : null;
        }
        if (this.isModel(source)) {
            const OWNER = this.#models.get(source);
            return this.sample(OWNER.id, OWNER.generation, nowMs);
        }
        const PREVIEW =
            source && typeof source === 'object' ? this.#previewSources.get(source) : null;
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
        const SERIAL = ++this.#frameSerial,
            DISPLAY_TIME = this.#displayTime(nowMs),
            CHECK = () => {
                if (SERIAL !== this.#frameSerial) {
                    throw new Error('Presentation frame expired');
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
                finite(nextTimeMs, 'nextTimeMs');
                return this.#playhead?.captureDeadlineMs(nextTimeMs, nowMs) ?? null;
            },
            terminalComplete: !!(
                this.#playhead &&
                this.#playhead.terminalEnd !== null &&
                DISPLAY_TIME >= this.#playhead.terminalEnd
            ),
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
                // Map.forEach visits in insertion order like the former entries loop, without an entry array per item.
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
                    throw new TypeError('path output must be an array');
                }
                if (this.#pausedView) {
                    const ITEM = this.#pausedView.items.get(id);
                    if (!ITEM || ITEM.generation !== generation) {
                        out.length = 0;
                        return out;
                    }
                    if (!ITEM.hasPath) {
                        throw new Error('Declare renderPath before reading a path');
                    }
                    if (ITEM.selected) {
                        throw new Error(
                            'Preview path is not supported; attach visuals to the selected model',
                        );
                    }
                    for (let i = 0; i < ITEM.path.length; i++) {
                        Object.assign(out[i] ?? (out[i] = {}), ITEM.path[i]);
                    }
                    out.length = ITEM.path.length;
                    return out;
                }
                const TRACK = this.#tracks.get(id);
                if (
                    !TRACK ||
                    TRACK.generation !== generation ||
                    !this.sample(id, generation, nowMs)
                ) {
                    out.length = 0;
                    return out;
                }
                if (!TRACK.plan.path) {
                    throw new Error('Declare renderPath before reading a path');
                }
                if (this.#preview.has(id) && this.#previewSelection.get(id) === generation) {
                    throw new Error(
                        'Preview path is not supported; attach visuals to the selected model',
                    );
                }
                return samplePath(
                    TRACK.path,
                    this.#displayTime(nowMs),
                    TRACK.plan.path.durationMs,
                    out,
                );
            },
        });
    }

    /** 정상적인 객체 메서드 호출입니다. this/프로토타입을 바꾸지 않습니다. */
    render(source, context, nowMs) {
        if (!(source instanceof RenderObject)) {
            throw new TypeError('render() requires a RenderObject');
        }
        const MODEL = this.modelFor(source, nowMs);
        if (!MODEL) {
            throw new Error('Render object has not been captured');
        }
        source.render(context, MODEL);
        return MODEL;
    }
}
