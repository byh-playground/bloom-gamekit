import { PresentationRuntime } from './presentation.js';
import { RenderObject } from './render-object.js';
import { compileRenderSchema, snapshotRenderModel } from './render-schema.js';
import { finite, ordinal } from './schema.js';

/** Complete projected display data, not the authority object. */
class PresentationContract {
    static validate(type, source) {
        const PLAN = compileRenderSchema(type);
        PresentationContract.validateNode(PLAN.root, source, '');
        return PLAN;
    }

    static validateNode(node, value, path) {
        if (!value || typeof value !== 'object') {
            throw new TypeError('Expected render data at ' + (path || '<root>'));
        }
        for (const KEY in value) {
            if (Object.hasOwn(value, KEY) && !node.children.has(KEY)) {
                throw new TypeError('Undeclared render field: ' + path + KEY);
            }
        }
        for (const CHILD of node.list) {
            const KEY = CHILD.key;
            const FIELD = Object.getOwnPropertyDescriptor(value, KEY);
            const NAME = path + KEY;
            if (!FIELD || !('value' in FIELD)) {
                throw new TypeError('Missing render field: ' + NAME);
            }
            if (CHILD.list.length) {
                PresentationContract.validateNode(CHILD, FIELD.value, NAME + '.');
            } else if (!CHILD.discrete) {
                finite(FIELD.value, NAME);
            }
        }
    }

    static metadataType(type) {
        if (!type) {
            return;
        }
        const PLAN = compileRenderSchema(type);
        if (PLAN.fields.some((field) => field.code !== RenderObject.STEP && field.code !== RenderObject.STATE_KEY)) {
            throw new TypeError('Presentation metadata must declare discrete STEP or STATE_KEY fields');
        }
    }

    static metadata(type, source) {
        if (!type) {
            if (source !== undefined) {
                throw new TypeError('Declare metadataType before capturing discrete display metadata');
            }
            return undefined;
        }
        PresentationContract.validate(type, source);
        return PresentationContract.freeze(snapshotRenderModel(type, source));
    }

    static freeze(value) {
        if (value && typeof value === 'object' && !Object.isFrozen(value)) {
            for (const CHILD of Object.values(value)) {
                PresentationContract.freeze(CHILD);
            }
            Object.freeze(value);
        }
        return value;
    }

    static track(id, generation) {
        return generation + ':' + id;
    }
}

export class PointRenderObject extends RenderObject {
    static renderSchema = {
        x: this.POSITION_X,
        y: this.POSITION_Y,
        z: this.POSITION_Z,
    };
}

export class PoseRenderObject extends PointRenderObject {
    static renderSchema = {
        qx: this.LINEAR,
        qy: this.LINEAR,
        qz: this.LINEAR,
        qw: this.LINEAR,
    };
}

export class ScalarRenderObject extends RenderObject {
    static renderSchema = { value: this.LINEAR };
}

/** A projected roster is rebuilt from the authoritative actor list each tick.
 * Stable IDs and generations establish the tracks automatically. Parts are
 * collected when their owner is enumerated, not registered again by a renderer. */
export class PresentationRoster {
    #entities = [];
    #ids = new Set();

    register(id, type, source, generation = 0, options = {}) {
        if (typeof id !== 'string' || !id || this.#ids.has(id)) {
            throw new TypeError('Expected unique presentation identity: ' + id);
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
            generation,
        );
    }

    scalar(id, value, generation = 0) {
        return this.register(id, ScalarRenderObject, { value }, generation);
    }

    get entities() {
        return this.#entities;
    }
}

const FRAME_OWNER = Symbol('PresentationSession frame');

/** A frame scoped to the displayed time and its actor roster. A missing
 * dynamic channel is a contract violation, never an invitation to draw raw. */
export class PresentationFrame {
    #view;
    #roster;
    #actors;
    #models = new Map();
    #active = true;

    constructor(owner, view, current, next, timeMs) {
        if (owner !== FRAME_OWNER) {
            throw new TypeError('PresentationFrame must be created by its session');
        }
        this.#view = view;
        this.#roster = current.roster;
        this.#actors = current.actors;
        this.timeMs = timeMs;
        this.metadata = current.metadata;
        this.nextMetadata = next.metadata;
        this.alpha =
            next.timeMs === current.timeMs
                ? 0
                : Math.min(1, Math.max(0, (timeMs - current.timeMs) / (next.timeMs - current.timeMs)));
        Object.freeze(this);
    }

    close() {
        this.#active = false;
        this.#models.clear();
    }

    #check() {
        if (!this.#active) {
            throw new Error('Presentation frame expired');
        }
    }

    has(id, generation = 0) {
        this.#check();
        return this.#roster.get(id)?.generation === generation;
    }

    actorParts(registry) {
        this.#check();
        if (!this.#actors || this.#actors.registry !== registry) {
            throw new Error('Presentation frame is not bound to this actor registry; use captureActors');
        }
        return this.#actors.parts;
    }

    #entry(id, generation) {
        this.#check();
        const ENTRY = this.#roster.get(id);
        if (!ENTRY || ENTRY.generation !== generation) {
            throw new Error('Unregistered presentation channel: ' + id + '/' + generation);
        }
        return ENTRY;
    }

    #sample(entry, id) {
        const MODEL = this.#view.sample(entry.track, entry.generation);
        if (!MODEL) {
            throw new Error('Missing presentation sample: ' + id + '/' + entry.generation);
        }
        return MODEL;
    }

    require(id, generation = 0) {
        const ENTRY = this.#entry(id, generation);
        let model = this.#models.get(id);
        if (!model) {
            // A caller retaining a display DTO cannot corrupt later sampling.
            // The numeric point/pose/packed paths read privately into caller
            // storage without this allocation.
            model = PresentationContract.freeze(snapshotRenderModel(ENTRY.type, this.#sample(ENTRY, id)));
            this.#models.set(id, model);
        }
        return model;
    }

    /** Copy a flat numeric schema into reusable packed float storage in
     * declared field order. No borrowed render model or per-entity DTO leaks. */
    scalarsInto(id, out, offset = 0, generation = 0) {
        const ENTRY = this.#entry(id, generation);
        const PLAN = compileRenderSchema(ENTRY.type);
        ordinal(offset, 'offset');
        if (
            !PLAN.flatNumeric ||
            !(out instanceof Float32Array || out instanceof Float64Array) ||
            offset + PLAN.fields.length > out.length
        ) {
            throw new TypeError('scalarsInto requires flat numeric fields and sufficient packed float storage');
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
        out.x = finite(MODEL.x, id + '.x');
        out.y = finite(MODEL.y, id + '.y');
        out.z = finite(MODEL.z, id + '.z');
        return out;
    }

    pose(id, point, rotation, generation = 0) {
        const SOURCE = this.#sample(this.#entry(id, generation), id);
        point.x = finite(SOURCE.x, id + '.x');
        point.y = finite(SOURCE.y, id + '.y');
        point.z = finite(SOURCE.z, id + '.z');
        const N = Math.hypot(SOURCE.qx, SOURCE.qy, SOURCE.qz, SOURCE.qw);
        if (!(N > 0) || !Number.isFinite(N)) {
            throw new Error('Missing quaternion presentation channel: ' + id);
        }
        rotation.x = SOURCE.qx / N;
        rotation.y = SOURCE.qy / N;
        rotation.z = SOURCE.qz / N;
        rotation.w = SOURCE.qw / N;
        return point;
    }

    scalar(id, generation = 0) {
        return finite(this.#sample(this.#entry(id, generation), id).value, id + '.value');
    }

    forEach(visit) {
        this.#check();
        for (const [ID, ENTRY] of this.#roster) {
            visit(this.require(ID, ENTRY.generation), ID, ENTRY.generation);
        }
    }
}

/** One session for both local and remote authority. Only the authority cadence
 * differs. Interpolation uses the existing runtime, with a bounded display
 * clock. Discrete topology is owned by the same displayed snapshot interval. */
export class PresentationSession {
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
    #poseSigns = new Map();

    // Shared with MultiplayerController; one authority tick by default.
    static timing(stepMs, networked = false, { delayMs, adaptiveMaxDelayMs } = {}) {
        const STEP = finite(stepMs, 'stepMs');
        if (STEP <= 0 || typeof networked !== 'boolean') {
            throw new TypeError('Presentation requires positive stepMs and a boolean networked mode');
        }
        const DELAY = delayMs ?? STEP;
        if (!networked && adaptiveMaxDelayMs !== undefined) {
            throw new TypeError('Adaptive display delay requires a networked authority');
        }
        return {
            stepMs: STEP,
            delayMs: DELAY,
            clock: 'bounded',
            ...(networked ? { adaptiveMaxDelayMs: adaptiveMaxDelayMs ?? Math.max(DELAY, STEP * 2.5) } : {}),
        };
    }

    constructor({ stepMs, networked = false, metadataType, delayMs, adaptiveMaxDelayMs } = {}) {
        const TIMING = PresentationSession.timing(stepMs, networked, { delayMs, adaptiveMaxDelayMs });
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
            throw new TypeError('Pose quaternion must be nonzero and finite: ' + id);
        }
        const SIGN =
            prev && prev.qx * source.qx + prev.qy * source.qy + prev.qz * source.qz + prev.qw * source.qw < 0 ? -1 : 1;
        return {
            ...source,
            qx: (SIGN * source.qx) / N,
            qy: (SIGN * source.qy) / N,
            qz: (SIGN * source.qz) / N,
            qw: (SIGN * source.qw) / N,
        };
    }

    capture(packet, receivedAt, collect) {
        return this.#capture(packet, receivedAt, collect);
    }

    /** Shared-node consumers register at creation time and capture the complete
     * actor list together. Do not accept a hand-filtered actor snapshot. */
    captureActors(registry, packet, receivedAt) {
        if (!registry || typeof registry.captureRequired !== 'function' || !packet || packet.entities !== undefined) {
            throw new TypeError('captureActors requires a registry and a packet header without entities');
        }
        const CAPTURE = registry.captureRequired();
        return this.#capture({ ...packet, entities: CAPTURE.entities }, receivedAt, undefined, {
            registry,
            parts: CAPTURE.parts,
        });
    }

    #capture(packet, receivedAt, collect, actors) {
        if (!packet || typeof packet !== 'object') {
            throw new TypeError('A presentation packet is required');
        }
        const REVISION = ordinal(packet.revision ?? Math.max(0, this.#revision), 'revision');
        const CHANGED = REVISION !== this.#revision;
        const SEQUENCE = ordinal(packet.sequence ?? (CHANGED ? 0 : this.#sequence + 1), 'sequence');
        const TIME = finite(packet.timeMs, 'timeMs');
        if (REVISION < this.#revision || (!CHANGED && (SEQUENCE <= this.#sequence || TIME < this.#latestTime))) {
            return false;
        }
        let entities = packet.entities;
        if (collect) {
            if (entities !== undefined) {
                throw new TypeError('Use either the snapshot roster or the collector, not both');
            }
            const ROSTER = new PresentationRoster();
            if (typeof collect !== 'function') {
                throw new TypeError('Presentation collector must be a function');
            }
            const RESULT = collect(ROSTER);
            if (RESULT && typeof RESULT.then === 'function') {
                throw new TypeError('Presentation collector must be synchronous');
            }
            entities = ROSTER.entities;
        }
        if (!Array.isArray(entities)) {
            throw new TypeError('A complete presentation roster is required');
        }
        const META = PresentationContract.metadata(this.#metadataType, packet.metadata);
        // Most frames carry the same stable ECS roster. Reuse its immutable
        // identity plan and the packet slots, rather than allocating N maps,
        // track strings and DTO wrappers every advancing tick.
        const PREVIOUS = CHANGED ? null : this.#history.at(-1)?.roster;
        const SAME_ROSTER =
            !!PREVIOUS &&
            entities.length === PREVIOUS.size &&
            entities.every((entity) => {
                const PRIOR = PREVIOUS.get(entity.id);
                return PRIOR?.generation === (entity.generation ?? 0) && PRIOR.type === entity.type;
            });
        const ROSTER = SAME_ROSTER ? PREVIOUS : new Map();
        const SIGNS = new Map();
        const CHANNELS = this.#channels;
        CHANNELS.length = entities.length;
        try {
            for (let index = 0; index < entities.length; index++) {
                const ENTITY = entities[index];
                const { id: ID, type: TYPE, source: SOURCE, generation: GENERATION = 0 } = ENTITY;
                if (typeof ID !== 'string' || !ID || (!SAME_ROSTER && ROSTER.has(ID))) {
                    throw new TypeError('Expected unique presentation identity: ' + ID);
                }
                ordinal(GENERATION, 'generation');
                if (
                    ENTITY.initialSource !== undefined ||
                    ENTITY.initialTimeMs !== undefined ||
                    ENTITY.endTimeMs !== undefined
                ) {
                    throw new TypeError(
                        'Sub-tick actor lifetimes require the explicit presentation event or low-level timeline contract',
                    );
                }
                PresentationContract.validate(TYPE, SOURCE);
                const LAST = PREVIOUS?.get(ID);
                const PRIOR = LAST?.generation === GENERATION ? LAST : null;
                if (LAST && GENERATION < LAST.generation) {
                    throw new Error('Presentation generation went backwards: ' + ID);
                }
                if (
                    !CHANGED &&
                    !PRIOR &&
                    this.#history.some((row) => (row.roster.get(ID)?.generation ?? -1) >= GENERATION)
                ) {
                    throw new Error('Reused presentation identity without a new generation: ' + ID);
                }
                if (PRIOR && PRIOR.type !== TYPE) {
                    throw new Error('Presentation schema changed without a new generation: ' + ID);
                }
                const TRACK = PRIOR?.track ?? PresentationContract.track(ID, GENERATION);
                const IS_POSE = TYPE === PoseRenderObject || TYPE.prototype instanceof PoseRenderObject;
                const POSE = IS_POSE
                    ? this.#normalizePose(SOURCE, CHANGED ? null : this.#poseSigns.get(TRACK), ID)
                    : SOURCE;
                if (IS_POSE) {
                    SIGNS.set(TRACK, POSE);
                }
                if (!SAME_ROSTER) {
                    ROSTER.set(ID, PRIOR ?? { track: TRACK, generation: GENERATION, type: TYPE });
                }
                // GameKit owns the transport DTO fields; nothing from the
                // authority object is stored in the display roster.
                const CHANNEL = CHANNELS[index] ?? (CHANNELS[index] = {});
                CHANNEL.id = TRACK;
                CHANNEL.generation = GENERATION;
                CHANNEL.type = TYPE;
                CHANNEL.source = POSE;
                CHANNEL.teleport = ENTITY.teleport;
                CHANNEL.resetFields = ENTITY.resetFields;
                CHANNEL.pathPoints = ENTITY.pathPoints;
            }
            if (
                !this.#runtime.capture(
                    { revision: REVISION, sequence: SEQUENCE, timeMs: TIME, mode: packet.mode, entities: CHANNELS },
                    receivedAt,
                )
            ) {
                return false;
            }
        } finally {
            // Runtime captured the values synchronously; scratch slots must
            // not keep raw authority/temporary roster references alive.
            for (const CHANNEL of CHANNELS) {
                if (CHANNEL) {
                    CHANNEL.source = CHANNEL.resetFields = CHANNEL.pathPoints = undefined;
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
        // Until the first captured identity is on the delayed playhead,
        // there is nothing to render. Never substitute the raw startup pose.
        if (!VIEW.atOrAfter(this.#firstTime)) {
            this.#frame = null;
            return null;
        }
        if (!VIEW.atOrAfter(this.#history[0].timeMs)) {
            throw new Error('Presentation history does not cover the display clock');
        }
        let index = this.#history.length - 1;
        while (index > 0 && !VIEW.atOrAfter(this.#history[index].timeMs)) {
            index--;
        }
        const CURRENT = this.#history[index],
            NEXT = this.#history[index + 1] ?? CURRENT;
        this.#frame = new PresentationFrame(FRAME_OWNER, VIEW, CURRENT, NEXT, TIME);
        return this.#frame;
    }

    present(nowMs, draw) {
        const FRAME = this.frame(nowMs);
        if (!FRAME) {
            return undefined;
        }
        try {
            const RESULT = draw(FRAME);
            if (RESULT && typeof RESULT.then === 'function') {
                throw new TypeError('Presentation draw must be synchronous');
            }
            return RESULT;
        } finally {
            FRAME.close();
        }
    }
}
