import { bufferInterval, intervalAt, retainRemoved } from './intervals.js';
import {
    compileSchema,
    displayClock,
    finite,
    ordinal,
    readValues,
    readResetFields,
} from './schema.js';
import { evaluate, fraction, retarget } from './tracks.js';
import { BoundedPlayhead } from './playhead.js';

/** @typedef {{id:string, generation:number, values:Record<string,number|string|boolean|null>, teleport?:boolean, resetFields?:string[], initialTimeMs?:number, initialValues?:Record<string,number|string|boolean|null>}} EntitySample */
/** @typedef {{revision:number, sequence:number, timeMs:number, entities:EntitySample[], mode?:'continuous'|'reset'|'load'|'rollback'}} Snapshot */
/**
 * A renderer-independent, full-snapshot presentation timeline.
 * The caller owns simulation, identity generations and the monotonic receipt/sample clock.
 */
export class InterpolationTimeline {
    #fields;
    #fieldIndices;
    #stepMs;
    #tracks = new Map();
    #now = -Infinity;
    #delayMs;
    #origin = 0;
    #revision = -1;
    #sequence = -1;
    #timeMs = -Infinity;
    #playhead;
    #pausedView = null;
    /** @param {{schema:import('./schema.js').Schema, stepMs:number,delayMs?:number,clock?:'fixed'|'bounded'}} options */
    constructor({ schema, stepMs, delayMs = 0, clock = 'fixed' }) {
        this.#fields = compileSchema(schema);
        this.#fieldIndices = new Map(this.#fields.map((field, index) => [field[0], index]));
        this.#stepMs = finite(stepMs, 'stepMs');
        if (stepMs <= 0) {
            throw new RangeError('stepMs must be positive');
        }
        this.#delayMs = finite(delayMs, 'delayMs');
        if (delayMs < 0 || delayMs > stepMs * 16) {
            throw new RangeError('delayMs must be between 0 and 16 steps');
        }
        if (!['fixed', 'bounded'].includes(clock)) {
            throw new TypeError('unknown presentation clock policy');
        }
        if (clock === 'bounded' && !delayMs) {
            throw new TypeError('bounded clock requires a positive delayMs');
        }
        this.#playhead = clock === 'bounded' ? new BoundedPlayhead(stepMs, delayMs) : null;
    }
    get size() {
        return this.#tracks.size;
    }
    // 표시 시계는 이 객체가 소유하고 되돌아가지 않습니다. 과거 시각(직전 호출보다 오래된 RAF timestamp 등)은
    // 지금 표시 시계로 읽습니다.
    #clock(nowMs) {
        return displayClock(this.#now, nowMs);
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
            this.#now = nowMs;
        }
        return FINISHED;
    }
    #freezeView(nowMs) {
        const VIEW = new Map();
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
        if (!this.#playhead || finite(rate, 'rate') < 0) {
            throw new RangeError('setRate requires a bounded clock and nonnegative rate');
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
            throw new Error('displayTime requires delayed presentation');
        }
        this.#now = nowMs;
        return this.#displayTime(nowMs);
    }
    /** True only when an explicitly requested finite terminal tail has elapsed. */
    isTerminalComplete(nowMs) {
        nowMs = this.#clock(nowMs);
        if (!this.#playhead) {
            throw new Error('terminal presentation requires a bounded clock');
        }
        this.#now = nowMs;
        return (
            this.#playhead.terminalEnd !== null &&
            this.#playhead.sample(nowMs) >= this.#playhead.terminalEnd
        );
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
        // bounded 시계는 표본을 넣을 시각을 고릅니다(BoundedPlayhead.captureAt). 표시 시계를 밀지 않는 것이 기본입니다.
        nowMs = this.#playhead
            ? this.#playhead.captureAt(this.#now, this.#clock(nowMs))
            : this.#clock(nowMs);
        if (!packet || typeof packet !== 'object') {
            throw new TypeError('packet must be an object');
        }
        const REVISION = ordinal(packet.revision, 'revision');
        const SEQUENCE = ordinal(packet.sequence, 'sequence');
        const TIME_MS = finite(packet.timeMs, 'timeMs');
        const MODE = packet.mode ?? 'continuous';
        if (!['continuous', 'reset', 'load', 'rollback'].includes(MODE)) {
            throw new TypeError('unknown snapshot mode');
        }
        if (
            REVISION < this.#revision ||
            (REVISION === this.#revision && SEQUENCE <= this.#sequence)
        ) {
            return false;
        }
        const CHANGED_REVISION = REVISION !== this.#revision;
        if (this.#revision !== -1 && CHANGED_REVISION && MODE === 'continuous') {
            throw new RangeError('new revision requires reset, load or rollback');
        }
        if (!CHANGED_REVISION && MODE !== 'continuous') {
            throw new RangeError('reset, load and rollback require a newer revision');
        }
        if (!CHANGED_REVISION && TIME_MS < this.#timeMs) {
            return false;
        }
        if (!Array.isArray(packet.entities)) {
            throw new TypeError('entities must be an array');
        }
        const NEXT = new Map();
        const ORIGIN = CHANGED_REVISION ? nowMs - TIME_MS : this.#origin;
        const PLAYHEAD_PLAN = this.#playhead?.prepare(
            TIME_MS,
            nowMs,
            CHANGED_REVISION,
            MODE !== 'continuous',
        );
        if (PLAYHEAD_PLAN && (!Number.isFinite(ORIGIN) || !Number.isFinite(PLAYHEAD_PLAN.time))) {
            throw new RangeError('bounded presentation clock overflow');
        }
        for (const ENTITY of packet.entities) {
            if (!ENTITY || typeof ENTITY.id !== 'string' || !ENTITY.id.length) {
                throw new TypeError('id must be a nonempty string');
            }
            if (NEXT.has(ENTITY.id)) {
                throw new TypeError('duplicate entity id');
            }
            const GENERATION = ordinal(ENTITY.generation, 'generation');
            if (ENTITY.teleport !== undefined && typeof ENTITY.teleport !== 'boolean') {
                throw new TypeError('teleport must be boolean');
            }
            const TARGET = readValues(this.#fields, ENTITY.values);
            const INITIAL =
                ENTITY.initialValues === undefined
                    ? null
                    : readValues(this.#fields, ENTITY.initialValues);
            const RESET_FIELDS = readResetFields(this.#fieldIndices, ENTITY.resetFields);
            const OLD = this.#tracks.get(ENTITY.id);
            const SNAP = MODE !== 'continuous' || ENTITY.teleport === true;
            const TRACK = retarget(
                this.#fields,
                OLD,
                TARGET,
                GENERATION,
                nowMs,
                this.#stepMs,
                SNAP,
                INITIAL,
                RESET_FIELDS,
            );
            if (this.#delayMs > 0) {
                const CONTINUED =
                    OLD &&
                    OLD.generation === GENERATION &&
                    !SNAP &&
                    !CHANGED_REVISION &&
                    !Number.isFinite(OLD.removedAt);
                if (CONTINUED) {
                    TRACK.from = OLD.target.slice();
                    if (RESET_FIELDS) {
                        for (const I of RESET_FIELDS) {
                            TRACK.from[I] = TARGET[I];
                        }
                    }
                }
                bufferInterval(TRACK, OLD, {
                    origin: ORIGIN,
                    timeMs: TIME_MS,
                    previousTimeMs: this.#timeMs,
                    stepMs: this.#stepMs,
                    delayMs: this.#delayMs,
                    continuous: CONTINUED,
                    reset: SNAP,
                    resetAt: PLAYHEAD_PLAN ? ORIGIN + PLAYHEAD_PLAN.time : nowMs - this.#delayMs,
                    seeded: !!INITIAL && !SNAP,
                    initialTimeMs: ENTITY.initialTimeMs,
                });
            }
            NEXT.set(ENTITY.id, TRACK);
        }
        if (!CHANGED_REVISION && MODE === 'continuous') {
            retainRemoved(NEXT, this.#tracks, {
                origin: ORIGIN,
                timeMs: TIME_MS,
                nowMs: PLAYHEAD_PLAN
                    ? ORIGIN +
                      (this.#playhead.rate === 0
                          ? TIME_MS - this.#delayMs - this.#stepMs
                          : PLAYHEAD_PLAN.time) +
                      this.#delayMs
                    : nowMs,
                delayMs: this.#delayMs,
            });
        }
        // Commit only after every entity has been validated and all new tracks prepared.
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
        if (!out || typeof out !== 'object') {
            throw new TypeError('out must be a writable object');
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
        const SAMPLE_AT = this.#playhead
            ? this.#origin + this.#displayTime(nowMs)
            : nowMs - this.#delayMs;
        if (this.#delayMs > 0) {
            track = intervalAt(track, SAMPLE_AT);
            if (!track) {
                return false;
            }
        }
        const ALPHA =
            track.durationMs === 0
                ? 1
                : fraction(track, SAMPLE_AT, track.durationMs ?? this.#stepMs);
        for (let i = 0; i < this.#fields.length; i++) {
            const FIELD = this.#fields[i];
            out[FIELD[0]] =
                this.#delayMs > 0 && FIELD[1] === 'discrete' && ALPHA < 1
                    ? track.from[i]
                    : evaluate(FIELD[1], track.from[i], track.target[i], ALPHA);
        }
        return true;
    }
}
