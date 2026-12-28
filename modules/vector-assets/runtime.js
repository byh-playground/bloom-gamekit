import { createTimeline } from 'animejs/timeline';
import { validateCompiledAsset } from './schema.js';
import { compilePoseChannels, samplePartTransform, samplePoseChannels } from '../rendering/pose-channels.js';

class VectorAssetsRuntime {
    static now() {
        return globalThis.performance?.now?.() ?? null;
    }

    static finiteTime(value, name) {
        if (!Number.isFinite(value)) {
            throw new TypeError(`${name} must be a finite absolute display time in milliseconds`);
        }
        return value;
    }

    static localMatrix(pivot, pose) {
        const [PX, PY] = pivot,
            COSINE = Math.cos(pose.rotation),
            SINE = Math.sin(pose.rotation);
        const A = COSINE * pose.scaleX,
            B = SINE * pose.scaleX,
            C = -SINE * pose.scaleY,
            D = COSINE * pose.scaleY;
        return [A, B, C, D, PX + pose.x - A * PX - C * PY, PY + pose.y - B * PX - D * PY];
    }

    static multiply(a, b) {
        return [
            a[0] * b[0] + a[2] * b[1],
            a[1] * b[0] + a[3] * b[1],
            a[0] * b[2] + a[2] * b[3],
            a[1] * b[2] + a[3] * b[3],
            a[0] * b[4] + a[2] * b[5] + a[4],
            a[1] * b[4] + a[3] * b[5] + a[5],
        ];
    }

    static transformPoint(matrix, point) {
        return {
            x: matrix[0] * point[0] + matrix[2] * point[1] + matrix[4],
            y: matrix[1] * point[0] + matrix[3] * point[1] + matrix[5],
        };
    }

    static effectivePose(base, authored) {
        return {
            x: base.x + authored.x,
            y: base.y + authored.y,
            rotation: base.rotation + authored.rotation,
            scaleX: base.scaleX * authored.scaleX,
            scaleY: base.scaleY * authored.scaleY,
            opacity: base.opacity * authored.opacity,
        };
    }

    static loopTime(clip, elapsed) {
        if (clip.loop === 'once') {
            return Math.min(clip.durationMs, Math.max(0, elapsed));
        }
        if (clip.loop === 'repeat') {
            return ((elapsed % clip.durationMs) + clip.durationMs) % clip.durationMs;
        }
        const CYCLE = clip.durationMs * 2,
            POINT = ((elapsed % CYCLE) + CYCLE) % CYCLE;
        return POINT <= clip.durationMs ? POINT : CYCLE - POINT;
    }

    static buildClipTimeline(clip, parts) {
        const TRACKS = new Map(
            parts.map((part) => [
                part.id,
                {
                    ...DEFAULT_POSE,
                },
            ]),
        );
        const FIRST = clip.keyframes[0];
        for (const [PART_ID, POSE] of Object.entries(FIRST.parts)) {
            Object.assign(TRACKS.get(PART_ID), POSE);
        }
        const TIMELINE = createTimeline({
            autoplay: false,
        });
        for (let frameIndex = 1; frameIndex < clip.keyframes.length; frameIndex++) {
            const PREVIOUS = clip.keyframes[frameIndex - 1],
                FRAME = clip.keyframes[frameIndex];
            const DURATION = FRAME.timeMs - PREVIOUS.timeMs;
            for (const [PART_ID, POSE] of Object.entries(FRAME.parts)) {
                TIMELINE.add(
                    TRACKS.get(PART_ID),
                    {
                        ...POSE,
                        duration: DURATION,
                        ease: FRAME.easing,
                    },
                    PREVIOUS.timeMs,
                );
            }
        }
        if (!TIMELINE.paused) {
            TIMELINE.pause();
        }
        return {
            timeline: TIMELINE,
            tracks: TRACKS,
        };
    }

    static copyPose(pose) {
        return Object.fromEntries(POSE_FIELDS.map((field) => [field, pose[field]]));
    }

    static authoredMorph(sketch, displayTimeMs) {
        return VectorAssetsRuntime.authoredMorphInto(sketch, displayTimeMs, [0, 0]);
    }

    /** Writes the sketch morph weights of `displayTimeMs` into `out` (two numbers) and returns it. */
    static authoredMorphInto(sketch, displayTimeMs, out) {
        if (!sketch) {
            out[0] = 0;
            out[1] = 0;
            return out;
        }
        const PHASE = ((((displayTimeMs % sketch.periodMs) + sketch.periodMs) % sketch.periodMs) / sketch.periodMs) * 3;
        const SEGMENT = Math.floor(PHASE),
            AMOUNT = PHASE - SEGMENT;
        if (SEGMENT === 0) {
            out[0] = AMOUNT;
            out[1] = 0;
        } else if (SEGMENT === 1) {
            out[0] = 1 - AMOUNT;
            out[1] = AMOUNT;
        } else {
            out[0] = 0;
            out[1] = 1 - AMOUNT;
        }
        return out;
    }

    static blendPoses(from, to, amount, partIds) {
        const OUTPUT = new Map();
        for (const ID of partIds) {
            const A = from.get(ID) ?? DEFAULT_POSE,
                B = to.get(ID) ?? DEFAULT_POSE;
            OUTPUT.set(
                ID,
                Object.fromEntries(POSE_FIELDS.map((field) => [field, A[field] + (B[field] - A[field]) * amount])),
            );
        }
        return OUTPUT;
    }

    /** Atlas bakers take a closed option set; an unknown name (a typo, or an option that no longer exists) is an error. */
    static rejectUnknownOptions(unknownOptions) {
        const NAMES = Object.keys(unknownOptions);
        if (NAMES.length) {
            throw new TypeError(`Unknown option${NAMES.length > 1 ? 's' : ''}: ${NAMES.join(', ')}`);
        }
    }

    /**
     * Keeps the context's GPU mesh, pose source and surfaces of `compiledAsset` resident without an actor, so the last
     * actor disposing and the next one being created does not free and upload them again. `release()` returns this
     * reference; `context.dispose()` frees whatever is left.
     */
    static holdVectorAsset(context, compiledAsset) {
        const { release: RELEASE } = acquireVectorAsset(context, compiledAsset);
        return Object.freeze({ release: RELEASE });
    }

    /** Creates an independent actor (clip, expression and part-pose state) of a compiled SVG on the context. */
    static createVectorActor(context, compiledAsset, options = {}) {
        const { asset: ASSET, release: RELEASE } = acquireVectorAsset(context, compiledAsset);
        try {
            return ASSET.createActor(options, RELEASE);
        } catch (error) {
            RELEASE();
            throw error;
        }
    }
}
const REJECT_UNKNOWN_OPTIONS = VectorAssetsRuntime.rejectUnknownOptions;
const HOLD_VECTOR_ASSET = VectorAssetsRuntime.holdVectorAsset;
const CREATE_VECTOR_ACTOR = VectorAssetsRuntime.createVectorActor;
export {
    REJECT_UNKNOWN_OPTIONS as rejectUnknownOptions,
    HOLD_VECTOR_ASSET as holdVectorAsset,
    CREATE_VECTOR_ACTOR as createVectorActor,
};
const IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);
const WHITE = Object.freeze([1, 1, 1, 1]);
const NO_CLIPS = Object.freeze([]);
const EMPTY_OPTIONS = Object.freeze({});
const DEFAULT_POSE = Object.freeze({
    x: 0,
    y: 0,
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
    opacity: 1,
});
const POSE_FIELDS = Object.keys(DEFAULT_POSE);

/** Owns one retained GPU mesh; its actors own only independent pose/timeline state. */
function retainVectorAsset(meshRenderer, compiledAsset, ...args) {
    return new VectorAsset().open(meshRenderer, compiledAsset, ...args);
}
class VectorAsset {
    #meshRenderer;
    #compiledAsset;
    #metadata;
    #sketchMorphStyle;
    #partIndices;
    #clips;
    #opacityClips;
    #poseProgram;
    #mesh;
    #poseSource;
    #actors;
    #disposed;
    open(meshRenderer, compiledAsset) {
        const OWNER = this;
        this.#meshRenderer = meshRenderer;
        this.#compiledAsset = compiledAsset;

        if (!this.#meshRenderer?.createMesh || !this.#meshRenderer?.drawMesh || !this.#meshRenderer?.deleteMesh) {
            throw new TypeError('A GameKit MeshRenderer is required');
        }
        validateCompiledAsset(this.#compiledAsset);
        this.#metadata = this.#compiledAsset.metadata;
        this.#sketchMorphStyle = this.#metadata.styles?.find((style) => style.kind === 'sketch') ?? null;
        this.#partIndices = new Map(this.#metadata.parts.map((part, index) => [part.id, index]));
        this.#clips = this.#metadata.clips;
        this.#opacityClips = new Set(
            Object.entries(this.#clips)
                .filter(([, definition]) =>
                    definition.keyframes.some((frame) =>
                        Object.values(frame.parts).some((pose) => Object.hasOwn(pose, 'opacity')),
                    ),
                )
                .map(([name]) => name),
        );
        const POSE_API =
            typeof this.#meshRenderer.createPoseSource === 'function' &&
            typeof this.#meshRenderer.createPoseInstance === 'function' &&
            typeof this.#meshRenderer.preparePose === 'function' &&
            typeof this.#meshRenderer.prepareCpuPose === 'function' &&
            typeof this.#meshRenderer.deletePoseInstance === 'function' &&
            typeof this.#meshRenderer.deletePoseSource === 'function';
        const GEOMETRY = this.#compiledAsset.geometry;
        this.#poseProgram = POSE_API ? compilePoseChannels(this.#metadata) : null;
        this.#mesh = null;
        this.#poseSource = null;
        try {
            this.#mesh = GEOMETRY.vertices.length ? this.#meshRenderer.createMesh(GEOMETRY) : null;
            this.#poseSource = this.#poseProgram ? this.#meshRenderer.createPoseSource(this.#poseProgram) : null;
        } catch (error) {
            if (this.#mesh) {
                this.#meshRenderer.deleteMesh(this.#mesh);
            }
            if (this.#poseSource) {
                this.#meshRenderer.deletePoseSource(this.#poseSource);
            }
            throw error;
        }
        this.#actors = new Set();
        this.#disposed = false;

        return Object.freeze({
            id: this.#metadata.id,
            sourceSha256: this.#compiledAsset.sourceSha256,
            schemaVersion: this.#compiledAsset.schemaVersion,
            compilerVersion: this.#compiledAsset.compilerVersion,
            viewBox: Object.freeze([...this.#compiledAsset.viewBox]),
            metadata: this.#metadata,
            mesh: this.#mesh,
            createActor: this.#createActor,
            ownsActor: this.#ownsActor,
            dispose: this.#dispose,
            get disposed() {
                return OWNER.#disposed;
            },
            get actorCount() {
                return OWNER.#actors.size;
            },
        });
    }
    #requireReady() {
        if (this.#disposed) {
            throw new Error('Vector asset is disposed');
        }
    }
    #createActor = ({ clip = Object.keys(this.#clips)[0], startedAtMs = 0 } = {}, release = null) => {
        this.#requireReady();
        if (!Object.hasOwn(this.#clips, clip)) {
            throw new TypeError(`Unknown vector clip: ${clip}`);
        }
        VectorAssetsRuntime.finiteTime(startedAtMs, 'startedAtMs');
        const TIMELINES = new Map();
        for (const [NAME, DEFINITION] of Object.entries(this.#clips)) {
            TIMELINES.set(NAME, VectorAssetsRuntime.buildClipTimeline(DEFINITION, this.#metadata.parts));
        }
        const EXPRESSION_PARTS = new Set(
            Object.values(this.#metadata.expressions).flatMap((expression) => [...expression.show, ...expression.hide]),
        );
        const VISIBLE = new Map(this.#metadata.parts.map((part) => [part.id, !EXPRESSION_PARTS.has(part.id)]));
        const BASE_POSE = new Map(
            this.#metadata.parts.map((part) => [
                part.id,
                {
                    ...DEFAULT_POSE,
                },
            ]),
        );
        const INITIAL = this.#metadata.expressions[this.#metadata.defaultExpression];
        for (const ID of INITIAL.show) {
            VISIBLE.set(ID, true);
        }
        for (const ID of INITIAL.hide) {
            VISIBLE.set(ID, false);
        }
        let rootPlayback = {
            kind: 'clip',
            name: clip,
            startedAtMs,
        };
        let expression = this.#metadata.defaultExpression;
        let visibilityOverridden = false;
        let displayTimeMs = startedAtMs;
        let currentPose = new Map(
            this.#metadata.parts.map((part) => [
                part.id,
                {
                    ...DEFAULT_POSE,
                },
            ]),
        );
        let playbackRevision = 0;
        let sampledPlaybackRevision = -1;
        let soughtPlaybackRevision = -1;
        let sampledTimeMs = NaN;
        let poseRevision = 0;
        let resolvedRevision = -1;
        let resolvedPose = null;
        let preparedPose = null;
        // One reused prepared-pose record per actor; `preparedPose` points at it while it is valid.
        const PREPARED_RECORD = {
            revision: 0,
            frame: 0,
            restores: 0,
            gpuUnavailable: null,
            excludedMask: 0,
            handle: null,
        };
        // Per-actor scratch for GPU pose preparation, read by the pose renderer before it returns.
        const PREPARE_BASES = new Array(this.#metadata.parts.length).fill(null);
        const PREPARE_VISIBLE = new Array(this.#metadata.parts.length).fill(true);
        const PREPARE_MORPH = [0, 0];
        const PREPARE_OPTIONS = {
            clipName: '',
            elapsedMs: 0,
            basePoses: PREPARE_BASES,
            visible: PREPARE_VISIBLE,
            excludedMask: 0,
            morph: PREPARE_MORPH,
        };
        // One reused submit record per actor; the mesh renderer reads it in place before returning.
        const SUBMIT_OPTIONS = {
            projection: undefined,
            viewProjection: undefined,
            worldMatrix: undefined,
            matrix: IDENTITY,
            matrices: undefined,
            count: undefined,
            prefixColor: undefined,
            prefixCount: undefined,
            forceColorPrefixCount: undefined,
            pose: undefined,
            parts: undefined,
            morph: undefined,
            alpha: 1,
            color: WHITE,
            forceColor: false,
            paintRegions: null,
            whiteFlash: false,
            clips: NO_CLIPS,
            stencilRef: null,
            depth: 0,
            depthTest: false,
            depthWrite: false,
            depthFunc: 'lequal',
            depthWriteAlphaThreshold: undefined,
            indexVariant: null,
            strokeViewport: null,
            timeMs: 0,
        };
        // The matrix cache belongs to this actor; public pose results remain detached.
        // Reuse its map instead of allocating another world-map on each lazy sample.
        const RESOLVED_MATRICES = new Map();
        let actorDisposed = false;
        const POSE_INSTANCE = this.#poseSource ? this.#meshRenderer.createPoseInstance(this.#poseSource) : null;
        const POSE_METRICS = {
            fullSamples: 0,
            fullSampleMs: 0,
            partialQueries: 0,
            partialParts: 0,
            partialSampleMs: 0,
            gpuPrepares: 0,
            cpuFallbacks: 0,
            preparedPoseCacheHits: 0,
        };
        const INVALIDATE_POSE = () => {
            poseRevision++;
            preparedPose = null;
        };
        const ASSERT_ACTOR = () => {
            this.#requireReady();
            if (actorDisposed) {
                throw new Error('Vector actor is disposed');
            }
        };
        const SAMPLE_CLIP = (playback, timeMs) => {
            const DEFINITION = this.#clips[playback.name],
                LOCAL_TIME = VectorAssetsRuntime.loopTime(DEFINITION, timeMs - playback.startedAtMs);
            const RECORD = TIMELINES.get(playback.name);
            RECORD.timeline.seek(LOCAL_TIME, true);
            const OUTPUT = new Map();
            for (const [ID, POSE] of RECORD.tracks) {
                OUTPUT.set(ID, VectorAssetsRuntime.copyPose(POSE));
            }
            return OUTPUT;
        };
        const SAMPLE = (playback, timeMs) => {
            if (playback.kind === 'clip') {
                return SAMPLE_CLIP(playback, timeMs);
            }
            const ELAPSED_MS = timeMs - playback.atMs;
            if (ELAPSED_MS < 0) {
                return SAMPLE(playback.from, timeMs);
            }
            if (playback.durationMs === 0) {
                return SAMPLE(playback.to, timeMs);
            }
            if (ELAPSED_MS === 0) {
                return SAMPLE(playback.from, timeMs);
            }
            if (ELAPSED_MS >= playback.durationMs) {
                return SAMPLE(playback.to, timeMs);
            }
            const SOURCE = SAMPLE(playback.from, timeMs);
            const TARGET = SAMPLE(playback.to, timeMs);
            const AMOUNT = ELAPSED_MS / playback.durationMs;
            return VectorAssetsRuntime.blendPoses(
                SOURCE,
                TARGET,
                AMOUNT,
                this.#metadata.parts.map((part) => part.id),
            );
        };
        const ACTIVE_CLIP = (playback, timeMs) => {
            if (playback.kind === 'clip') {
                return playback;
            }
            const ELAPSED = timeMs - playback.atMs;
            if (ELAPSED < 0 || (ELAPSED === 0 && playback.durationMs !== 0)) {
                return ACTIVE_CLIP(playback.from, timeMs);
            }
            if (playback.durationMs === 0 || ELAPSED >= playback.durationMs) {
                return ACTIVE_CLIP(playback.to, timeMs);
            }
            return null;
        };
        const GPU_CLIP = () => {
            const ACTIVE = ACTIVE_CLIP(rootPlayback, displayTimeMs);
            return ACTIVE && this.#poseProgram?.clips[ACTIVE.name]?.supported ? ACTIVE : null;
        };
        const HAS_OPACITY_CHANNEL = (playback, timeMs) => {
            if (playback.kind === 'clip') {
                return this.#opacityClips.has(playback.name);
            }
            const ELAPSED = timeMs - playback.atMs;
            if (ELAPSED <= 0 && playback.durationMs !== 0) {
                return HAS_OPACITY_CHANNEL(playback.from, timeMs);
            }
            if (playback.durationMs === 0 || ELAPSED >= playback.durationMs) {
                return HAS_OPACITY_CHANNEL(playback.to, timeMs);
            }
            return HAS_OPACITY_CHANNEL(playback.from, timeMs) || HAS_OPACITY_CHANNEL(playback.to, timeMs);
        };
        const ENSURE_CURRENT_POSE = () => {
            if (sampledTimeMs !== displayTimeMs || sampledPlaybackRevision !== playbackRevision) {
                const START = VectorAssetsRuntime.now();
                currentPose = SAMPLE(rootPlayback, displayTimeMs);
                if (START !== null) {
                    POSE_METRICS.fullSampleMs += VectorAssetsRuntime.now() - START;
                }
                sampledTimeMs = displayTimeMs;
                sampledPlaybackRevision = playbackRevision;
                POSE_METRICS.fullSamples++;
            }
        };
        const SEEK = (timeMs) => {
            ASSERT_ACTOR();
            const NEXT_TIME_MS = VectorAssetsRuntime.finiteTime(timeMs, 'displayTimeMs');
            if (NEXT_TIME_MS !== displayTimeMs || soughtPlaybackRevision !== playbackRevision) {
                displayTimeMs = NEXT_TIME_MS;
                soughtPlaybackRevision = playbackRevision;
                INVALIDATE_POSE();
            }
            return ACTOR;
        };
        const SET_EXPRESSION = (name) => {
            ASSERT_ACTOR();
            const VARIANT = this.#metadata.expressions[name];
            if (!VARIANT) {
                throw new TypeError(`Unknown vector expression: ${name}`);
            }
            if (name === expression && !visibilityOverridden) {
                return ACTOR;
            }
            for (const ID of EXPRESSION_PARTS) {
                VISIBLE.set(ID, false);
            }
            for (const ID of VARIANT.show) {
                VISIBLE.set(ID, true);
            }
            for (const ID of VARIANT.hide) {
                VISIBLE.set(ID, false);
            }
            expression = name;
            visibilityOverridden = false;
            INVALIDATE_POSE();
            return ACTOR;
        };
        const SET_PART_VISIBLE = (id, isVisible) => {
            ASSERT_ACTOR();
            if (!this.#partIndices.has(id) || typeof isVisible !== 'boolean') {
                throw new TypeError('Known part id and boolean visibility required');
            }
            VISIBLE.set(id, isVisible);
            visibilityOverridden = true;
            INVALIDATE_POSE();
            return ACTOR;
        };
        const SET_BASE_POSE = (id, pose) => {
            ASSERT_ACTOR();
            if (!this.#partIndices.has(id) || !pose || typeof pose !== 'object' || Array.isArray(pose)) {
                throw new TypeError('Known part and pose object required');
            }
            const CURRENT = BASE_POSE.get(id);
            for (const [FIELD, VALUE] of Object.entries(pose)) {
                if (!POSE_FIELDS.includes(FIELD) || !Number.isFinite(VALUE)) {
                    throw new TypeError('Part base poses accept only finite authored numeric pose fields');
                }
                if (FIELD === 'opacity' && (VALUE < 0 || VALUE > 1)) {
                    throw new RangeError('Part opacity must be in [0,1]');
                }
            }
            let changed = false;
            for (const [FIELD, VALUE] of Object.entries(pose)) {
                if (CURRENT[FIELD] !== VALUE) {
                    CURRENT[FIELD] = VALUE;
                    changed = true;
                }
            }
            if (changed) {
                INVALIDATE_POSE();
            }
            return ACTOR;
        };
        const PLAY = (name, atMs = displayTimeMs) => {
            ASSERT_ACTOR();
            if (!Object.hasOwn(this.#clips, name)) {
                throw new TypeError(`Unknown vector clip: ${name}`);
            }
            rootPlayback = {
                kind: 'clip',
                name,
                startedAtMs: VectorAssetsRuntime.finiteTime(atMs, 'atMs'),
            };
            playbackRevision++;
            return SEEK(atMs);
        };
        const TRANSITION_TO = (name, atMs = displayTimeMs, durationMs = 0) => {
            ASSERT_ACTOR();
            if (!Object.hasOwn(this.#clips, name)) {
                throw new TypeError(`Unknown vector clip: ${name}`);
            }
            VectorAssetsRuntime.finiteTime(atMs, 'atMs');
            if (!Number.isFinite(durationMs) || durationMs < 0) {
                throw new RangeError('transition duration must be finite and nonnegative');
            }
            rootPlayback = {
                kind: 'transition',
                from: rootPlayback,
                to: {
                    kind: 'clip',
                    name,
                    startedAtMs: atMs,
                },
                atMs,
                durationMs,
            };
            playbackRevision++;
            return SEEK(atMs);
        };
        const WORLD_MATRICES = () => {
            if (resolvedRevision === poseRevision) {
                return resolvedPose;
            }
            ENSURE_CURRENT_POSE();
            const OUTPUT = RESOLVED_MATRICES;
            OUTPUT.clear();
            const RESOLVE_PART = (id) => {
                if (OUTPUT.has(id)) {
                    return OUTPUT.get(id);
                }
                const DEFINITION = this.#metadata.parts[this.#partIndices.get(id)];
                const POSE = VectorAssetsRuntime.effectivePose(BASE_POSE.get(id), currentPose.get(id));
                const LOCAL = VectorAssetsRuntime.localMatrix(DEFINITION.pivot, POSE);
                const MATRIX =
                    DEFINITION.parent === null
                        ? LOCAL
                        : VectorAssetsRuntime.multiply(RESOLVE_PART(DEFINITION.parent), LOCAL);
                OUTPUT.set(id, MATRIX);
                return MATRIX;
            };
            for (const PART of this.#metadata.parts) {
                RESOLVE_PART(PART.id);
            }
            const PART_POSES = this.#metadata.parts.map((part) => {
                const POSE = RESOLVE_PART_POSE(part, OUTPUT);
                return {
                    transform: POSE.transform,
                    opacity: POSE.opacity,
                    visible: POSE.visible,
                };
            });
            resolvedPose = {
                matrices: OUTPUT,
                parts: PART_POSES,
                morph: VectorAssetsRuntime.authoredMorph(this.#sketchMorphStyle, displayTimeMs),
            };
            resolvedRevision = poseRevision;
            return resolvedPose;
        };
        const PARTIAL_POSE = (id, activeClip) => {
            const START = VectorAssetsRuntime.now();
            const BASE_POSES = this.#metadata.parts.map((part) => BASE_POSE.get(part.id));
            const ELAPSED = displayTimeMs - activeClip.startedAtMs;
            const RESULT = samplePartTransform(
                this.#poseProgram,
                activeClip.name,
                ELAPSED,
                this.#partIndices.get(id),
                BASE_POSES,
            );
            let partId = id;
            let visible = true;
            let sampledParts = 0;
            while (partId !== null) {
                visible &&= VISIBLE.get(partId) !== false;
                sampledParts++;
                partId = this.#metadata.parts[this.#partIndices.get(partId)].parent;
            }
            POSE_METRICS.partialQueries++;
            POSE_METRICS.partialParts += sampledParts;
            if (START !== null) {
                POSE_METRICS.partialSampleMs += VectorAssetsRuntime.now() - START;
            }
            return { ...RESULT, visible };
        };
        const GET_SOCKET = (id) => {
            ASSERT_ACTOR();
            const SOCKET = this.#metadata.sockets[id];
            if (!SOCKET) {
                throw new TypeError(`Unknown vector socket: ${id}`);
            }
            const ACTIVE = GPU_CLIP();
            const MATRIX = ACTIVE
                ? PARTIAL_POSE(SOCKET.part, ACTIVE).transform
                : WORLD_MATRICES().matrices.get(SOCKET.part);
            return VectorAssetsRuntime.transformPoint(MATRIX, SOCKET.point);
        };
        const RESOLVE_PART_POSE = (part, matrices) => {
            let parentVisible = true;
            let opacity = 1;
            let parent = part;
            while (parent) {
                parentVisible &&= VISIBLE.get(parent.id) !== false;
                opacity *= VectorAssetsRuntime.effectivePose(
                    BASE_POSE.get(parent.id),
                    currentPose.get(parent.id),
                ).opacity;
                parent = parent.parent === null ? null : this.#metadata.parts[this.#partIndices.get(parent.parent)];
            }
            return {
                transform: matrices.get(part.id),
                opacity,
                visible: parentVisible,
            };
        };
        const PART_POSES = () => {
            ASSERT_ACTOR();
            const RESOLVED = WORLD_MATRICES();
            return RESOLVED.parts.map((pose, index) => {
                return {
                    transform: pose.transform.slice(),
                    morph: RESOLVED.morph.slice(),
                    opacity: pose.opacity,
                    visible: pose.visible,
                    index,
                };
            });
        };
        const VALIDATE_EXCLUSIONS = (excludeParts) => {
            if (excludeParts === null) {
                return 0;
            }
            if (!(excludeParts instanceof Set)) {
                throw new TypeError('excludeParts must be a Set of known part ids');
            }
            let excludedMask = 0;
            for (const PART_ID of excludeParts) {
                if (!this.#partIndices.has(PART_ID)) {
                    throw new TypeError(`Unknown vector part: ${PART_ID}`);
                }
                excludedMask |= 1 << this.#partIndices.get(PART_ID);
            }
            return excludedMask;
        };
        const PREPARE_POSE = (excludeParts) => {
            ASSERT_ACTOR();
            const EXCLUDED_MASK = VALIDATE_EXCLUSIONS(excludeParts);
            if (!POSE_INSTANCE) {
                return null;
            }
            const DEVICE = this.#meshRenderer.device;
            const FRAME = DEVICE?.stats?.frame;
            const RESTORES = DEVICE?.stats?.restores ?? 0;
            const GPU_UNAVAILABLE = this.#meshRenderer.poseRenderer?.gpuUnavailableReason ?? null;
            const CACHEABLE =
                Number.isSafeInteger(FRAME) &&
                (DEVICE?.state === undefined || DEVICE.state === 'ready') &&
                (this.#meshRenderer.state === undefined || this.#meshRenderer.state === 'ready');
            if (
                CACHEABLE &&
                preparedPose?.revision === poseRevision &&
                preparedPose.frame === FRAME &&
                preparedPose.restores === RESTORES &&
                preparedPose.gpuUnavailable === GPU_UNAVAILABLE &&
                preparedPose.excludedMask === EXCLUDED_MASK
            ) {
                POSE_METRICS.preparedPoseCacheHits++;
                return preparedPose.handle;
            }
            const CACHE_PREPARED = (handle) => {
                if (CACHEABLE && handle) {
                    preparedPose = PREPARED_RECORD;
                    PREPARED_RECORD.revision = poseRevision;
                    PREPARED_RECORD.frame = FRAME;
                    PREPARED_RECORD.restores = RESTORES;
                    PREPARED_RECORD.gpuUnavailable = this.#meshRenderer.poseRenderer?.gpuUnavailableReason ?? null;
                    PREPARED_RECORD.excludedMask = EXCLUDED_MASK;
                    PREPARED_RECORD.handle = handle;
                } else {
                    preparedPose = null;
                }
                return handle;
            };
            const MORPH = VectorAssetsRuntime.authoredMorphInto(this.#sketchMorphStyle, displayTimeMs, PREPARE_MORPH);
            const ACTIVE = GPU_CLIP();
            if (ACTIVE) {
                const PARTS = this.#metadata.parts;
                for (let i = 0; i < PARTS.length; i++) {
                    PREPARE_BASES[i] = BASE_POSE.get(PARTS[i].id);
                    PREPARE_VISIBLE[i] = VISIBLE.get(PARTS[i].id) !== false;
                }
                const PREPARE = PREPARE_OPTIONS;
                PREPARE.clipName = ACTIVE.name;
                PREPARE.elapsedMs = displayTimeMs - ACTIVE.startedAtMs;
                PREPARE.basePoses = PREPARE_BASES;
                PREPARE.visible = PREPARE_VISIBLE;
                PREPARE.excludedMask = EXCLUDED_MASK;
                PREPARE.morph = MORPH;
                const HANDLE = this.#meshRenderer.preparePose(POSE_INSTANCE, PREPARE);
                if (HANDLE) {
                    POSE_METRICS.gpuPrepares++;
                    return CACHE_PREPARED(HANDLE);
                }
            }
            const RESOLVED = WORLD_MATRICES();
            const PARTS = RESOLVED.parts.map((pose, index) => ({
                transform: pose.transform,
                opacity: pose.opacity,
                visible: pose.visible && !excludeParts?.has(this.#metadata.parts[index].id),
            }));
            const ACTIVE_PLAYBACK = ACTIVE_CLIP(rootPlayback, displayTimeMs);
            const REASON = ACTIVE
                ? (this.#meshRenderer.poseRenderer?.gpuUnavailableReason ?? 'gpuUnavailable')
                : ACTIVE_PLAYBACK
                  ? (this.#poseProgram.clips[ACTIVE_PLAYBACK.name]?.reason ?? 'unsupportedClip')
                  : 'transitionBlend';
            POSE_METRICS.cpuFallbacks++;
            return CACHE_PREPARED(this.#meshRenderer.prepareCpuPose(POSE_INSTANCE, PARTS, MORPH, REASON));
        };
        const DRAW_ONE = ({
            projection,
            viewProjection,
            worldMatrix,
            matrix = IDENTITY,
            alpha = 1,
            color = WHITE,
            paintRegions = null,
            forceColor = false,
            whiteFlash = false,
            clips = NO_CLIPS,
            stencilRef = null,
            depth = 0,
            depthTest = false,
            depthWrite = false,
            depthFunc = 'lequal',
            depthWriteAlphaThreshold = null,
            strokeViewport = null,
            excludeParts = null,
            instances = null,
        } = EMPTY_OPTIONS) => {
            ASSERT_ACTOR();
            VALIDATE_EXCLUSIONS(excludeParts);
            if (!this.#mesh && paintRegions !== null) {
                throw new TypeError('This asset has no named mesh fills');
            }
            // Classifying triangles by alpha for the depth write needs ordinary CPU part poses, never a GPU pose.
            const ALPHA_DEPTH = depthWriteAlphaThreshold !== null;
            const POSE = POSE_INSTANCE && !ALPHA_DEPTH ? PREPARE_POSE(excludeParts) : null;
            const WORLD_MODE = viewProjection !== undefined || worldMatrix !== undefined;
            const OPTIONS = SUBMIT_OPTIONS;
            OPTIONS.projection = WORLD_MODE ? undefined : projection;
            OPTIONS.viewProjection = WORLD_MODE ? viewProjection : undefined;
            OPTIONS.worldMatrix = WORLD_MODE ? worldMatrix : undefined;
            OPTIONS.matrix = matrix;
            OPTIONS.alpha = alpha;
            OPTIONS.color = color;
            OPTIONS.forceColor = forceColor;
            OPTIONS.paintRegions = paintRegions;
            OPTIONS.whiteFlash = whiteFlash;
            OPTIONS.clips = clips;
            OPTIONS.stencilRef = stencilRef;
            OPTIONS.depth = depth;
            OPTIONS.depthTest = depthTest;
            OPTIONS.depthWrite = depthWrite;
            OPTIONS.depthFunc = depthFunc;
            OPTIONS.strokeViewport = strokeViewport;
            OPTIONS.timeMs = displayTimeMs;
            OPTIONS.indexVariant =
                !visibilityOverridden && this.#compiledAsset.geometry.expressionIndices?.[expression]
                    ? expression
                    : null;
            if (POSE) {
                OPTIONS.pose = POSE;
                OPTIONS.parts = undefined;
                OPTIONS.morph = undefined;
                OPTIONS.depthWriteAlphaThreshold = undefined;
            } else {
                if (!POSE_INSTANCE || ALPHA_DEPTH) {
                    this.#meshRenderer.recordPoseFallback?.(ALPHA_DEPTH ? 'alphaDepthClassification' : 'uniformPose');
                }
                const RESOLVED = WORLD_MATRICES();
                OPTIONS.pose = undefined;
                OPTIONS.parts = RESOLVED.parts.map((pose, index) => ({
                    transform: pose.transform.slice(),
                    opacity: pose.opacity,
                    visible: pose.visible && !excludeParts?.has(this.#metadata.parts[index].id),
                }));
                OPTIONS.morph = RESOLVED.morph.slice();
                OPTIONS.depthWriteAlphaThreshold = depthWriteAlphaThreshold;
            }
            try {
                // With `instances` (silhouettes) the retained pose is drawn once per packed matrix, in one ordered batch.
                if (instances) {
                    OPTIONS.matrices = instances.matrices;
                    OPTIONS.count = instances.count;
                    OPTIONS.prefixColor = instances.prefixColor;
                    OPTIONS.prefixCount = instances.prefixCount;
                    OPTIONS.forceColorPrefixCount = instances.forceColorPrefixCount;
                    this.#meshRenderer.drawMeshInstances(this.#mesh, OPTIONS);
                } else {
                    this.#meshRenderer.drawMesh(this.#mesh, OPTIONS);
                }
            } finally {
                // Release caller-owned references so the reused record keeps nothing alive between draws.
                OPTIONS.projection = OPTIONS.viewProjection = OPTIONS.worldMatrix = undefined;
                OPTIONS.matrices = OPTIONS.count = OPTIONS.prefixColor = undefined;
                OPTIONS.prefixCount = OPTIONS.forceColorPrefixCount = undefined;
                OPTIONS.pose = OPTIONS.parts = OPTIONS.morph = OPTIONS.paintRegions = undefined;
                OPTIONS.matrix = IDENTITY;
                OPTIONS.color = WHITE;
                OPTIONS.clips = NO_CLIPS;
            }
        };
        /**
         * Draws the actor. With `instances` and `outlineExpression`, the leading `prefixCount` instances (the outline
         * copies) show that expression and the remaining instance (the body) shows the actor's own, as two ordered
         * instanced draws of one retained pose.
         */
        const DRAW = (options = {}) => {
            const { outlineExpression: OUTLINE_EXPRESSION = null, instances: INSTANCES = null } = options;
            if (OUTLINE_EXPRESSION === null) {
                return DRAW_ONE(options);
            }
            if (!INSTANCES || INSTANCES.prefixCount < 1 || INSTANCES.prefixCount >= INSTANCES.count) {
                throw new TypeError('outlineExpression requires silhouette instances');
            }
            if (visibilityOverridden) {
                throw new TypeError('outlineExpression cannot be combined with setPartVisible overrides');
            }
            const BODY_EXPRESSION = expression,
                OUTLINES = INSTANCES.prefixCount;
            SET_EXPRESSION(OUTLINE_EXPRESSION);
            try {
                DRAW_ONE({
                    ...options,
                    instances: {
                        ...INSTANCES,
                        matrices: INSTANCES.matrices.subarray(0, OUTLINES * 6),
                        count: OUTLINES,
                    },
                });
            } finally {
                SET_EXPRESSION(BODY_EXPRESSION);
            }
            DRAW_ONE({
                ...options,
                instances: {
                    matrices: INSTANCES.matrices.subarray(OUTLINES * 6, INSTANCES.count * 6),
                    count: INSTANCES.count - OUTLINES,
                    prefixColor: null,
                    prefixCount: 0,
                    forceColorPrefixCount: 0,
                },
            });
        };
        const GET_PART_POSE = (id) => {
            ASSERT_ACTOR();
            if (!this.#partIndices.has(id)) {
                throw new TypeError(`Unknown vector part: ${id}`);
            }
            const INDEX = this.#partIndices.get(id);
            const ACTIVE = GPU_CLIP();
            const EFFECTIVE = ACTIVE ? PARTIAL_POSE(id, ACTIVE) : WORLD_MATRICES().parts[INDEX];
            const AUTHORED = ACTIVE
                ? samplePoseChannels(this.#poseProgram, ACTIVE.name, displayTimeMs - ACTIVE.startedAtMs, INDEX)
                : currentPose.get(id);
            return {
                ...AUTHORED,
                visible: EFFECTIVE.visible,
                transform: EFFECTIVE.transform.slice(),
            };
        };
        const DISPOSE_ACTOR = () => {
            if (actorDisposed) {
                return false;
            }
            for (const { timeline: TIMELINE } of TIMELINES.values()) {
                TIMELINE.pause();
            }
            TIMELINES.clear();
            if (POSE_INSTANCE) {
                this.#meshRenderer.deletePoseInstance(POSE_INSTANCE);
            }
            this.#actors.delete(ACTOR);
            actorDisposed = true;
            release?.();
            return true;
        };
        const ACTOR = Object.freeze({
            get expression() {
                return expression;
            },
            seek: SEEK,
            play: PLAY,
            transitionTo: TRANSITION_TO,
            setExpression: SET_EXPRESSION,
            setPartVisible: SET_PART_VISIBLE,
            setBasePose: SET_BASE_POSE,
            getPartPose: GET_PART_POSE,
            getSocket: GET_SOCKET,
            partPoses: PART_POSES,
            preparePose: (options = EMPTY_OPTIONS) => PREPARE_POSE(options.excludeParts ?? null),
            draw: DRAW,
            dispose: DISPOSE_ACTOR,
            get currentClip() {
                return rootPlayback.kind === 'clip' ? rootPlayback.name : rootPlayback.to.name;
            },
            get currentExpression() {
                return expression;
            },
            get currentTimeMs() {
                return displayTimeMs;
            },
            get hasOpacityChannel() {
                return HAS_OPACITY_CHANNEL(rootPlayback, displayTimeMs);
            },
            get hasNonUnitBaseOpacity() {
                for (const POSE of BASE_POSE.values()) {
                    if (POSE.opacity < 1) {
                        return true;
                    }
                }
                return false;
            },
            get disposed() {
                return actorDisposed;
            },
            get poseMetrics() {
                return { ...POSE_METRICS };
            },
        });
        this.#actors.add(ACTOR);
        SEEK(startedAtMs);
        return ACTOR;
    };
    #dispose = () => {
        if (this.#disposed) {
            return false;
        }
        for (const ACTOR of [...this.#actors]) {
            ACTOR.dispose();
        }
        if (this.#mesh) {
            this.#meshRenderer.deleteMesh(this.#mesh);
        }
        if (this.#poseSource) {
            this.#meshRenderer.deletePoseSource(this.#poseSource);
        }
        this.#disposed = true;
        return true;
    };
    #ownsActor = (actor) => {
        return this.#actors.has(actor) && !actor.disposed;
    };
}

// Every actor of one compiled SVG on one context shares that context's GPU mesh, pose source and yarn/sketch
// surfaces. The compiled object is the identity: the caller keeps the object it loaded and passes it again.
const SHARED_ASSETS = new WeakMap();

/**
 * Acquires the context's shared GPU resources for `compiledAsset`, creating them for the first holder. `release`
 * returns this reference; the last release frees the resources. `context.dispose()` frees whatever is left.
 */
export function acquireVectorAsset(context, compiledAsset, ...args) {
    return new VectorAssetSession().open(context, compiledAsset, ...args);
}
class VectorAssetSession {
    #compiledAsset;
    #entry;
    #table;
    #released;
    open(context, compiledAsset) {
        this.#compiledAsset = compiledAsset;

        if (!context?.acquireMeshRenderer || !context?.onDispose) {
            throw new TypeError('A GameKit VectorContext is required');
        }
        let table = SHARED_ASSETS.get(context);
        if (!table) {
            table = new Map();
            SHARED_ASSETS.set(context, table);
            const TABLE = table;
            context.onDispose(() => {
                const ENTRIES = [...TABLE.values()];
                TABLE.clear();
                for (const ENTRY of ENTRIES) {
                    ENTRY.asset.dispose();
                }
            });
        }
        let entry = table.get(this.#compiledAsset);
        if (!entry) {
            entry = {
                asset: retainVectorAsset(context.acquireMeshRenderer(), this.#compiledAsset),
                refs: 0,
            };
            table.set(this.#compiledAsset, entry);
        }
        entry.refs++;
        this.#entry = entry;
        this.#table = table;
        this.#released = false;
        return {
            asset: this.#entry.asset,
            release: this.#release,
        };
    }
    #release = () => {
        if (this.#released) {
            return false;
        }
        this.#released = true;
        if (--this.#entry.refs === 0 && this.#table.get(this.#compiledAsset) === this.#entry) {
            this.#table.delete(this.#compiledAsset);
            this.#entry.asset.dispose();
        }
        return true;
    };
}
