class DebugTools {
    static bound(value, name, min = 1, max = 100000) {
        if (!Number.isInteger(value) || value < min || value > max) {
            throw new RangeError(`${name} outside supported range`);
        }
        return value;
    }

    static field(object, key) {
        try {
            return object?.[key];
        } catch {
            return undefined;
        }
    }

    static diagnosticVisibility(visibility, fatal) {
        if (visibility !== undefined && !DIAGNOSTIC_VISIBILITIES.has(visibility)) {
            throw new TypeError('visibility must be log, notice, blocking, or fatal');
        }
        // `fatal` predates visibility and remains authoritative for existing consumers.
        return fatal || visibility === 'fatal' ? 'fatal' : (visibility ?? 'blocking');
    }

    /** Best-effort text redaction, not a guarantee that a report is safe to publish. Review before sharing. */
    static redactDiagnostic(value, limit = 1600) {
        DebugTools.bound(limit, 'limit');
        const TEXT =
            typeof value === 'string'
                ? value
                : typeof value === 'number' || typeof value === 'boolean'
                  ? String(value)
                  : '';
        return (
            TEXT.replace(/\{[\s\S]*\}/g, '[structured data omitted]')
                .replace(
                    /(?:["']?(?:password|token|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|secret|cookie)["']?\s*[=:]\s*)(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|[^\s,;]+)/gi,
                    '[redacted]',
                )
                .replace(/\b(?:https?|blob|file):[^\r\n)\]<>"']+/gi, '[source]')
                .replace(/(?:[A-Za-z]:[\\/]|\/(?!\/)[A-Za-z0-9_.~-]+\/)[^\r\n)\]<>"']*/g, '[local source]')
                .replace(/\b(?:Bearer\s+\S+|sk-[A-Za-z0-9_-]+)/gi, '[redacted]')
                .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
                // eslint-disable-next-line no-control-regex -- Strip non-printable control characters from diagnostic text.
                .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
                .slice(0, limit)
        );
    }

    static profileName(value) {
        if (typeof value !== 'string' || !value || value.length > 96) {
            throw new TypeError('profile stage name must be a non-empty string up to 96 characters');
        }
        return DebugTools.redactDiagnostic(value, 96);
    }

    static profileMeta(value) {
        if (value === undefined) {
            return {};
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError('profile metadata must be an object');
        }
        const ENTRIES = Object.entries(value);
        if (ENTRIES.length > 8) {
            throw new RangeError('profile metadata supports up to 8 fields');
        }
        const RESULT = {};
        for (const [KEY, ITEM] of ENTRIES) {
            if (typeof KEY !== 'string' || !KEY || KEY.length > 48) {
                throw new TypeError('profile metadata key is invalid');
            }
            if (typeof ITEM === 'string') {
                RESULT[DebugTools.redactDiagnostic(KEY, 48)] = DebugTools.redactDiagnostic(ITEM, 160);
            } else if (typeof ITEM === 'boolean' || ITEM === null) {
                RESULT[DebugTools.redactDiagnostic(KEY, 48)] = ITEM;
            } else if (typeof ITEM === 'number' && Number.isFinite(ITEM)) {
                RESULT[DebugTools.redactDiagnostic(KEY, 48)] = ITEM;
            } else {
                throw new TypeError('profile metadata values must be primitive');
            }
        }
        return RESULT;
    }

    static profileSummary(values) {
        if (!values.length) {
            return {
                count: 0,
                totalMs: 0,
                minMs: 0,
                maxMs: 0,
                p50Ms: 0,
                p95Ms: 0,
            };
        }
        const TOTAL_MS = values.reduce((sum, value) => sum + value, 0);
        values.sort((a, b) => a - b);
        return {
            count: values.length,
            totalMs: TOTAL_MS,
            minMs: values[0],
            maxMs: values[values.length - 1],
            p50Ms: values[Math.floor((values.length - 1) * 0.5)],
            p95Ms: values[Math.floor((values.length - 1) * 0.95)],
        };
    }

    /** A caller-supplied textarea remains selected if clipboard is denied. Never claims copy success on selection alone. */
    static async copyDiagnostic(text, { clipboard, textarea } = {}) {
        if (typeof text !== 'string') {
            throw new TypeError('text must be string');
        }
        if (clipboard?.writeText) {
            try {
                await clipboard.writeText(text);
                return {
                    copied: true,
                    method: 'clipboard',
                };
            } catch {
                /* manual selection below */
            }
        }
        if (textarea?.select) {
            textarea.value = text;
            textarea.focus();
            textarea.select();
            return {
                copied: false,
                method: 'selection',
                text,
            };
        }
        return {
            copied: false,
            method: 'text',
            text,
        };
    }

    /** Explicit field selectors expose only chosen comparable values, not an automatic world dump. */
    static compareStateFields(left, right, fields, { maxDifferences = 100 } = {}) {
        DebugTools.bound(maxDifferences, 'maxDifferences');
        if (!Array.isArray(fields)) {
            throw new TypeError('fields must be array');
        }
        const DIFFERENCES = [];
        let mismatches = 0;
        for (const FIELD of fields) {
            if (
                typeof FIELD?.name !== 'string' ||
                typeof FIELD?.read !== 'function' ||
                (FIELD.equal !== undefined && typeof FIELD.equal !== 'function')
            ) {
                throw new TypeError('field name/read required');
            }
            const A = FIELD.read(left),
                B = FIELD.read(right),
                EQUAL = FIELD.equal ? FIELD.equal(A, B) : Object.is(A, B);
            if (!EQUAL) {
                mismatches++;
                if (DIFFERENCES.length < maxDifferences) {
                    DIFFERENCES.push({
                        field: DebugTools.redactDiagnostic(FIELD.name, 160),
                        left: DebugTools.redactDiagnostic(A, 300),
                        right: DebugTools.redactDiagnostic(B, 300),
                    });
                }
            }
        }
        return {
            equal: mismatches === 0,
            mismatches,
            truncated: mismatches > DIFFERENCES.length,
            differences: DIFFERENCES,
        };
    }
}
const REDACT_DIAGNOSTIC = DebugTools.redactDiagnostic;
const COPY_DIAGNOSTIC = DebugTools.copyDiagnostic;
const COMPARE_STATE_FIELDS = DebugTools.compareStateFields;
export {
    REDACT_DIAGNOSTIC as redactDiagnostic,
    COPY_DIAGNOSTIC as copyDiagnostic,
    COMPARE_STATE_FIELDS as compareStateFields,
};
export { FrameMetrics } from './frame-metrics.js';
export { installDebugHost } from './debug-host.js';

const DIAGNOSTIC_VISIBILITIES = new Set(['log', 'notice', 'blocking', 'fatal']);

/** @typedef {'log'|'notice'|'blocking'|'fatal'} DiagnosticVisibility */
/**
 * Fixed-capacity local diagnostic ring. No storage, network, game state, or automatic global installation.
 * Reports without visibility remain blocking for compatibility; `fatal: true` remains fatal.
 */
export class DiagnosticRing {
    constructor({ capacity = 20, now = () => performance.now(), release = '' } = {}) {
        DebugTools.bound(capacity, 'capacity', 1, 1000);
        if (typeof now !== 'function') {
            throw new TypeError('now must be function');
        }
        this.capacity = capacity;
        this.now = now;
        this.release = DebugTools.redactDiagnostic(release, 160);
        this.records = new Array(capacity);
        this.start = 0;
        this.size = 0;
        this.total = 0;
        this.dropped = 0;
        this._lastMs = 0;
        this._busy = false;
        this._listeners = new Set();
    }
    /** @param {unknown} error @param {{kind?: string, visibility?: DiagnosticVisibility, fatal?: boolean, origin?: string, source?: string, line?: number, column?: number, workerTimeMs?: number|null, cause?: unknown}} options */
    report(
        error,
        {
            kind = 'exception',
            visibility,
            fatal = false,
            origin = 'main',
            source = '',
            line = 0,
            column = 0,
            workerTimeMs = null,
            cause = '',
        } = {},
    ) {
        if (this._busy) {
            this.dropped++;
            return null;
        }
        this._busy = true;
        try {
            const SEVERITY = DebugTools.diagnosticVisibility(visibility, Boolean(fatal));
            const AT = this.now();
            if (!Number.isFinite(AT)) {
                throw new TypeError('diagnostic clock must be finite');
            }
            this._lastMs = Math.max(this._lastMs, AT);
            const RECORD = {
                kind: DebugTools.redactDiagnostic(kind, 64),
                visibility: SEVERITY,
                fatal: SEVERITY === 'fatal',
                origin: DebugTools.redactDiagnostic(origin, 64),
                message: DebugTools.redactDiagnostic(
                    typeof error === 'string'
                        ? error
                        : (DebugTools.field(error, 'message') ?? 'Non-text error omitted'),
                    500,
                ),
                stack: DebugTools.redactDiagnostic(DebugTools.field(error, 'stack'), 1800),
                source: DebugTools.redactDiagnostic(source, 160),
                line: Number.isSafeInteger(line) && line >= 0 ? line : 0,
                column: Number.isSafeInteger(column) && column >= 0 ? column : 0,
                workerTimeMs: Number.isFinite(workerTimeMs) && workerTimeMs >= 0 ? workerTimeMs : null,
                cause: DebugTools.redactDiagnostic(
                    typeof cause === 'string' && cause
                        ? cause
                        : (DebugTools.field(DebugTools.field(error, 'cause'), 'message') ??
                              DebugTools.field(error, 'cause')),
                    300,
                ),
                firstMs: this._lastMs,
                lastMs: this._lastMs,
                count: 1,
            };
            this.total++;
            for (let i = 0; i < this.size; i++) {
                const OLD = this.records[(this.start + i) % this.capacity];
                if (
                    OLD.kind === RECORD.kind &&
                    OLD.message === RECORD.message &&
                    OLD.stack === RECORD.stack &&
                    OLD.visibility === RECORD.visibility &&
                    OLD.origin === RECORD.origin &&
                    OLD.source === RECORD.source &&
                    OLD.line === RECORD.line &&
                    OLD.column === RECORD.column
                ) {
                    OLD.count++;
                    OLD.lastMs = RECORD.lastMs;
                    return {
                        ...OLD,
                    };
                }
            }
            if (this.size === this.capacity) {
                this.records[this.start] = RECORD;
                this.start = (this.start + 1) % this.capacity;
                this.dropped++;
            } else {
                this.records[(this.start + this.size) % this.capacity] = RECORD;
                this.size++;
            }
            return {
                ...RECORD,
            };
        } finally {
            this._busy = false;
        }
    }
    snapshot() {
        const ERRORS = [];
        for (let i = 0; i < this.size; i++) {
            ERRORS.push({
                ...this.records[(this.start + i) % this.capacity],
            });
        }
        const COUNTS = {
            log: 0,
            notice: 0,
            blocking: 0,
            fatal: 0,
        };
        for (const RECORD of ERRORS) {
            COUNTS[RECORD.visibility] += RECORD.count;
        }
        return {
            format: 'bloom-gamekit diagnostics v2',
            release: this.release,
            total: this.total,
            dropped: this.dropped,
            counts: {
                total: this.total,
                retained: Object.values(COUNTS).reduce((sum, count) => sum + count, 0),
                ...COUNTS,
            },
            blockerCount: COUNTS.blocking + COUNTS.fatal,
            errors: ERRORS,
        };
    }
    format() {
        return JSON.stringify(this.snapshot(), null, 2);
    }
    /** Does not swallow errors or replace onerror. Caller decides whether a fatal error should halt gameplay. */
    installGlobal(target, { onReport } = {}) {
        if (!target?.addEventListener || !target?.removeEventListener) {
            throw new TypeError('EventTarget required');
        }
        if (onReport !== undefined && typeof onReport !== 'function') {
            throw new TypeError('onReport must be function');
        }
        const REPORT = (error, kind) => {
            try {
                const RECORD = this.report(error, {
                    kind,
                });
                onReport?.(RECORD);
            } catch {
                this.dropped++;
            }
        };
        const ERROR = (event) => REPORT(event.error ?? event.message, 'global-error');
        const REJECTION = (event) => REPORT(event.reason, 'unhandled-rejection');
        target.addEventListener('error', ERROR);
        target.addEventListener('unhandledrejection', REJECTION);
        let active = true;
        const DISPOSE = () => {
            if (!active) {
                return;
            }
            active = false;
            target.removeEventListener('error', ERROR);
            target.removeEventListener('unhandledrejection', REJECTION);
            this._listeners.delete(DISPOSE);
        };
        this._listeners.add(DISPOSE);
        return DISPOSE;
    }
    clear() {
        this.records.fill(undefined);
        this.size = this.start = this.total = this.dropped = 0;
    }
    dispose() {
        for (const DISPOSE of this._listeners) {
            DISPOSE();
        }
        this.clear();
    }
}

/**
 * Bounded, opt-in synchronous performance samples for local diagnostics.
 * It retains only stage durations/counters and caller-approved primitive metadata;
 * it never stores game state, snapshots, DOM objects, or sends data anywhere.
 */
export class PerformanceProfiler {
    constructor({ capacity = 120, now = () => performance.now(), maxStages = 64 } = {}) {
        DebugTools.bound(capacity, 'capacity', 1, 1000);
        DebugTools.bound(maxStages, 'maxStages', 1, 256);
        if (typeof now !== 'function') {
            throw new TypeError('now must be function');
        }
        this.capacity = capacity;
        this.maxStages = maxStages;
        this.now = now;
        this.enabled = false;
        this.frames = new Array(capacity);
        this.frameStart = 0;
        this.frameCount = 0;
        this.current = null;
        this.sequence = 0;
    }
    setEnabled(enabled) {
        if (typeof enabled !== 'boolean') {
            throw new TypeError('enabled must be boolean');
        }
        this.enabled = enabled;
        if (!enabled) {
            this.current = null;
        }
        return enabled;
    }
    beginFrame(meta = {}) {
        if (!this.enabled) {
            return false;
        }
        if (this.current) {
            throw new Error('profile frame already active');
        }
        const AT_MS = this.now();
        if (!Number.isFinite(AT_MS)) {
            throw new TypeError('profile clock must be finite');
        }
        this.current = {
            sequence: ++this.sequence,
            startedAtMs: AT_MS,
            meta: DebugTools.profileMeta(meta),
            stages: new Map(),
            counts: new Map(),
        };
        return true;
    }
    stage(name, durationMs, metadata = {}) {
        if (!this.enabled || !this.current) {
            return false;
        }
        const KEY = DebugTools.profileName(name),
            VALUE = Number(durationMs);
        if (!Number.isFinite(VALUE) || VALUE < 0) {
            throw new RangeError('profile duration must be finite and non-negative');
        }
        let stage = this.current.stages.get(KEY);
        if (!stage) {
            if (this.current.stages.size >= this.maxStages) {
                return false;
            }
            stage = {
                ms: 0,
                calls: 0,
                maxMs: 0,
                metadata: {},
            };
            this.current.stages.set(KEY, stage);
        }
        stage.ms += VALUE;
        stage.calls++;
        stage.maxMs = Math.max(stage.maxMs, VALUE);
        Object.assign(stage.metadata, DebugTools.profileMeta(metadata));
        return true;
    }
    count(name, value = 1) {
        if (!this.enabled || !this.current) {
            return false;
        }
        const KEY = DebugTools.profileName(name),
            AMOUNT = Number(value);
        if (!Number.isFinite(AMOUNT) || AMOUNT < 0) {
            throw new RangeError('profile count must be finite and non-negative');
        }
        if (!this.current.counts.has(KEY) && this.current.counts.size >= this.maxStages) {
            return false;
        }
        this.current.counts.set(KEY, (this.current.counts.get(KEY) || 0) + AMOUNT);
        return true;
    }
    measure(name, operation, metadata = {}) {
        if (typeof operation !== 'function') {
            throw new TypeError('profile operation must be function');
        }
        if (!this.enabled || !this.current) {
            return operation();
        }
        const STARTED_AT_MS = this.now();
        try {
            return operation();
        } finally {
            const ENDED_AT_MS = this.now();
            this.stage(name, Math.max(0, ENDED_AT_MS - STARTED_AT_MS), metadata);
        }
    }
    endFrame(meta = {}) {
        if (!this.enabled || !this.current) {
            return null;
        }
        const CURRENT = this.current;
        this.current = null;
        const ENDED_AT_MS = this.now();
        if (!Number.isFinite(ENDED_AT_MS)) {
            throw new TypeError('profile clock must be finite');
        }
        const FRAME = {
            sequence: CURRENT.sequence,
            durationMs: Math.max(0, ENDED_AT_MS - CURRENT.startedAtMs),
            meta: {
                ...CURRENT.meta,
                ...DebugTools.profileMeta(meta),
            },
            stages: Object.fromEntries(
                [...CURRENT.stages].map(([name, value]) => [
                    name,
                    {
                        ms: value.ms,
                        calls: value.calls,
                        maxMs: value.maxMs,
                        metadata: {
                            ...value.metadata,
                        },
                    },
                ]),
            ),
            counts: Object.fromEntries(CURRENT.counts),
        };
        if (this.frameCount === this.capacity) {
            this.frames[this.frameStart] = FRAME;
            this.frameStart = (this.frameStart + 1) % this.capacity;
        } else {
            this.frames[(this.frameStart + this.frameCount) % this.capacity] = FRAME;
            this.frameCount++;
        }
        return FRAME;
    }
    clear() {
        this.frames.fill(undefined);
        this.frameStart = this.frameCount = 0;
        this.current = null;
    }
    snapshot({ limit = Math.min(30, this.capacity) } = {}) {
        DebugTools.bound(limit, 'limit', 0, this.capacity);
        const RETAINED = Array.from(
            {
                length: this.frameCount,
            },
            (_, index) => this.frames[(this.frameStart + index) % this.capacity],
        );
        const FRAMES = RETAINED.slice(RETAINED.length - Math.min(limit, RETAINED.length)).map((frame) => ({
            sequence: frame.sequence,
            durationMs: frame.durationMs,
            meta: {
                ...frame.meta,
            },
            stages: Object.fromEntries(
                Object.entries(frame.stages).map(([name, value]) => [
                    name,
                    {
                        ms: value.ms,
                        calls: value.calls,
                        maxMs: value.maxMs,
                        metadata: {
                            ...value.metadata,
                        },
                    },
                ]),
            ),
            counts: {
                ...frame.counts,
            },
        }));
        const STAGE_VALUES = new Map();
        for (const FRAME of RETAINED) {
            for (const [NAME, STAGE] of Object.entries(FRAME.stages)) {
                const VALUES = STAGE_VALUES.get(NAME) || [];
                VALUES.push(STAGE.ms);
                STAGE_VALUES.set(NAME, VALUES);
            }
        }
        return {
            enabled: this.enabled,
            capacity: this.capacity,
            retainedFrames: this.frameCount,
            frames: FRAMES,
            summary: {
                frames: DebugTools.profileSummary(RETAINED.map((frame) => frame.durationMs)),
                stages: Object.fromEntries(
                    [...STAGE_VALUES].map(([name, values]) => [name, DebugTools.profileSummary(values)]),
                ),
            },
        };
    }
    dispose() {
        this.enabled = false;
        this.clear();
    }
}

/** Delegates all history/seek ownership to a replay adapter; never retains simulation snapshots. */
export class ReplayTimeline {
    constructor(adapter) {
        for (const NAME of ['read', 'seek', 'setPlaying']) {
            if (typeof adapter?.[NAME] !== 'function') {
                throw new TypeError(`replay adapter.${NAME} required`);
            }
        }
        this.adapter = adapter;
    }
    readInto(out) {
        const STATE = this.adapter.read();
        for (const NAME of ['tick', 'firstTick', 'lastTick']) {
            if (!Number.isSafeInteger(STATE[NAME]) || STATE[NAME] < 0) {
                throw new RangeError(`invalid replay ${NAME}`);
            }
        }
        if (STATE.firstTick > STATE.lastTick || STATE.tick < STATE.firstTick || STATE.tick > STATE.lastTick) {
            throw new RangeError('invalid replay bounds');
        }
        out.tick = STATE.tick;
        out.firstTick = STATE.firstTick;
        out.lastTick = STATE.lastTick;
        out.playing = Boolean(STATE.playing);
        return out;
    }
    seek(tick) {
        const STATE = this.readInto({});
        if (!Number.isSafeInteger(tick)) {
            throw new RangeError('tick must be safe integer');
        }
        return this.adapter.seek(Math.max(STATE.firstTick, Math.min(STATE.lastTick, tick)));
    }
    step(delta = 1) {
        if (!Number.isSafeInteger(delta)) {
            throw new RangeError('delta must be safe integer');
        }
        const STATE = this.readInto({});
        this.adapter.setPlaying(false);
        return this.seek(STATE.tick + delta);
    }
    setPlaying(playing) {
        if (typeof playing !== 'boolean') {
            throw new TypeError('playing must be boolean');
        }
        return this.adapter.setPlaying(playing);
    }
}
