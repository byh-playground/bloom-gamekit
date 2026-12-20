import { PoseMatrixCache } from './pose-matrix-cache.js';
import { DirtyRows } from './dirty-rows.js';

const MAX_PARTS = 16;
const POSE_WIDTH = MAX_PARTS * 3;
const OVERRIDE_WIDTH = MAX_PARTS * 2;
const PROGRAM_WIDTH = 256;
const OWNERS = new WeakMap();
/** The PoseRenderer that issued a pose handle, so any renderer can resolve and submit it. */
export function poseRendererOf(handle) {
    return OWNERS.get(handle) ?? null;
}
/**
 * Numeric animation data and stable player rows, independent of mesh or sprite geometry.
 * A direct sprite consumer owns this renderer and calls beginFrame after WebGLDevice.beginFrame.
 * Prepare sources and the live instance pool during loading; submit poses in the caller's painter order.
 */
export class PoseRenderer {
    constructor(
        device,
        {
            backend = 'auto',
            onBoundary = () => device.flushBatchers('poseResourceBoundary'),
            cacheMatrices = false,
        } = {},
    ) {
        if (!['auto', 'cpu', 'uniform'].includes(backend)) {
            throw new TypeError('poseBackend must be auto, cpu or uniform');
        }
        if (typeof cacheMatrices !== 'boolean') {
            throw new TypeError('cacheMatrices must be a boolean');
        }
        this.device = device;
        this.backend = backend;
        this.matrixCache = cacheMatrices ? new PoseMatrixCache(device, POSE_WIDTH) : null;
        this.onBoundary = onBoundary;
        this.sources = new Map();
        this.instances = new Map();
        this.rows = [];
        this.freeRows = [];
        this.capacity = 0;
        this.programTexture = null;
        this.stateTexture = null;
        this.overrideTexture = null;
        this.cpuTexture = null;
        this.cpuData = null;
        // Rows whose bytes are newer than their texture, so a flush costs the changed rows, not every live instance.
        this.dirty = { state: new DirtyRows(), override: new DirtyRows(), cpu: new DirtyRows() };
        this.frameMetrics = {};
        this.pendingUpdates = false;
        this.disposed = false;
        // The default evaluates keyframes per vertex; the optional GPU cache needs a supported float target.
        this.gpuUnavailableReason = backend !== 'auto' ? 'cpuRequested' : null;
        this.onRestored = () => {
            for (const RECORD of this.instances.values()) {
                this._markAll(RECORD);
                RECORD.usedFrame = -1;
            }
            this.pendingUpdates = true;
        };
        device.canvas.addEventListener('webglcontextrestored', this.onRestored);
        this.beginFrame();
    }
    _ready() {
        if (this.disposed) {
            throw new Error('Pose renderer is disposed');
        }
    }
    beginFrame() {
        this.matrixCache?.beginFrame();
        this.frameMetrics = {
            gpuDrawInstances: 0,
            cpuDrawInstances: 0,
            uniformDrawInstances: 0,
            cpuPoseUploadBytes: 0,
            stateUploadBytes: 0,
            overrideUploadBytes: 0,
            fallbackReasons: Object.create(null),
            flushCalls: 0,
            flushRecordVisits: 0,
            cleanFlushSkips: 0,
        };
    }
    _markAll(record) {
        this.dirty.state.add(record.row);
        this.dirty.override.add(record.row);
        if (record.mode === 'cpu') {
            this.dirty.cpu.add(record.row);
        }
    }
    _boundary() {
        if (this.device.active) {
            this.onBoundary();
        }
    }
    createSource(program) {
        this._ready();
        if (this.backend === 'uniform') {
            return null;
        }
        if (
            !program ||
            !(program.data instanceof Float32Array) ||
            !Number.isSafeInteger(program.partCount) ||
            program.partCount < 1 ||
            program.partCount > MAX_PARTS ||
            program.data.length % 4
        ) {
            throw new TypeError('A compiled pose channel program with 1..16 parts is required');
        }
        this._boundary();
        const HANDLE = Object.freeze({});
        this.sources.set(HANDLE, { program, offset: 0 });
        try {
            this._rebuildPrograms();
        } catch (error) {
            this.sources.delete(HANDLE);
            throw error;
        }
        return HANDLE;
    }
    _rebuildPrograms() {
        let length = 0;
        const OFFSETS = new Map();
        for (const SOURCE of this.sources.values()) {
            OFFSETS.set(SOURCE, length / 4);
            length += SOURCE.program.data.length;
        }
        if (!length) {
            if (this.programTexture) {
                this.device.deleteTexture(this.programTexture);
                this.programTexture = null;
            }
            return;
        }
        const WIDTH = Math.min(PROGRAM_WIDTH, this.device.maxTextureSize);
        const HEIGHT = Math.ceil(length / (WIDTH * 4));
        if (HEIGHT > this.device.maxTextureSize) {
            throw new RangeError('Pose programs exceed data texture capacity');
        }
        const DATA = new Float32Array(WIDTH * HEIGHT * 4);
        for (const SOURCE of this.sources.values()) {
            DATA.set(SOURCE.program.data, OFFSETS.get(SOURCE) * 4);
        }
        const TEXTURE = this.device.createDataTexture(WIDTH, HEIGHT, { data: DATA });
        // Commit offsets only after the replacement texture owns the matching bytes.
        for (const [SOURCE, OFFSET] of OFFSETS) {
            SOURCE.offset = OFFSET;
        }
        if (this.programTexture) {
            this.device.deleteTexture(this.programTexture);
        }
        this.programTexture = TEXTURE;
        // Rows carry their source offset, so a compacted program texture must refresh them.
        for (const RECORD of this.instances.values()) {
            if (this.stateData) {
                this.stateData[RECORD.row * 8 + 7] = this.sources.get(RECORD.source).offset;
            }
            this.dirty.state.add(RECORD.row);
        }
        this.pendingUpdates = true;
    }
    deleteSource(handle) {
        if (!this.sources.has(handle)) {
            return false;
        }
        if ([...this.instances.values()].some((record) => record.source === handle)) {
            throw new Error('Dispose pose instances before their source');
        }
        this._boundary();
        this.sources.delete(handle);
        // Releasing an asset must not allocate a replacement texture. Live offsets
        // remain valid; the next registration compacts holes transactionally.
        if (!this.sources.size && this.programTexture) {
            this.device.deleteTexture(this.programTexture);
            this.programTexture = null;
        }
        return true;
    }
    _releaseAtlas() {
        this.matrixCache?.clear();
        for (const KEY of ['stateTexture', 'overrideTexture', 'cpuTexture']) {
            if (this[KEY]) {
                this.device.deleteTexture(this[KEY]);
                this[KEY] = null;
            }
        }
        this.stateData = null;
        this.overrideData = null;
        this.cpuData = null;
        this.dirty.state.clear();
        this.dirty.override.clear();
        this.dirty.cpu.clear();
    }
    _ensureCapacity(required) {
        if (required <= this.capacity) {
            return;
        }
        if (required > this.device.maxTextureSize) {
            throw new RangeError('Pose instance rows exceed GPU texture capacity');
        }
        this._boundary();
        const CAPACITY = Math.min(
            this.device.maxTextureSize,
            Math.max(32, this.capacity * 2, required),
        );
        const STATE = new Float32Array(CAPACITY * 8);
        const OVERRIDES = new Float32Array(CAPACITY * OVERRIDE_WIDTH * 4);
        // PERF: GPU-only sprites never reserve the CPU matrix plane (48 RGBA32F texels = 768B/row).
        // A consumer that explicitly selects CPU retains its existing loading-time reservation.
        const CPU =
            this.cpuData || this.backend === 'cpu'
                ? new Float32Array(CAPACITY * POSE_WIDTH * 4)
                : null;
        if (this.capacity) {
            STATE.set(this.stateData);
            OVERRIDES.set(this.overrideData);
            if (this.cpuData) {
                CPU.set(this.cpuData);
            }
        }
        let stateTexture = null;
        let overrideTexture = null;
        try {
            stateTexture = this.device.createDataTexture(2, CAPACITY, { data: STATE });
            overrideTexture = this.device.createDataTexture(OVERRIDE_WIDTH, CAPACITY, {
                data: OVERRIDES,
            });
        } catch (error) {
            for (const TEXTURE of [stateTexture, overrideTexture]) {
                if (TEXTURE) {
                    this.device.deleteTexture(TEXTURE);
                }
            }
            throw error;
        }
        this._releaseAtlas();
        this.capacity = CAPACITY;
        this.stateData = STATE;
        this.overrideData = OVERRIDES;
        this.cpuData = CPU;
        this.stateTexture = stateTexture;
        this.overrideTexture = overrideTexture;
        for (const RECORD of this.instances.values()) {
            this._markAll(RECORD);
        }
        this.pendingUpdates = true;
    }
    createInstance(source) {
        this._ready();
        const SOURCE = this.sources.get(source);
        if (!SOURCE) {
            throw new TypeError('A pose source owned by this renderer is required');
        }
        const ROW = this.freeRows.length ? this.freeRows.pop() : this.rows.length;
        this._ensureCapacity(ROW + 1);
        const HANDLE = Object.freeze({});
        const RECORD = {
            source,
            row: ROW,
            mode: null,
            usedFrame: -1,
            reason: null,
            // Compare and write only authored parts. The shared GPU row stride remains fixed.
            baseScratch: new Float32Array(SOURCE.program.partCount * 8),
            stateScratch: new Float32Array(8),
            // resolve() hands out one of these per mode instead of a new object per draw; fields are rewritten.
            resolved: null,
        };
        this.instances.set(HANDLE, RECORD);
        OWNERS.set(HANDLE, this);
        this.rows[ROW] = RECORD;
        this._markAll(RECORD);
        this.pendingUpdates = true;
        return HANDLE;
    }
    deleteInstance(handle) {
        const RECORD = this.instances.get(handle);
        if (!RECORD) {
            return false;
        }
        this._boundary();
        this.instances.delete(handle);
        OWNERS.delete(handle);
        this.matrixCache?.forget(RECORD.row);
        this.dirty.state.delete(RECORD.row);
        this.dirty.override.delete(RECORD.row);
        this.dirty.cpu.delete(RECORD.row);
        this.rows[RECORD.row] = null;
        this.freeRows.push(RECORD.row);
        if (!this.instances.size) {
            this._releaseAtlas();
            this.capacity = 0;
            this.rows = [];
            this.freeRows = [];
        }
        return true;
    }
    _instance(handle) {
        this._ready();
        const RECORD = this.instances.get(handle);
        if (!RECORD) {
            throw new TypeError('A live pose instance owned by this renderer is required');
        }
        return RECORD;
    }
    prepare(handle, { clipName, elapsedMs, basePoses, visible, excludedMask = 0, morph }) {
        const RECORD = this._instance(handle);
        const SOURCE = this.sources.get(RECORD.source);
        const CLIP = SOURCE.program.clips[clipName];
        if (this.gpuUnavailableReason || !CLIP?.supported) {
            return null;
        }
        if (
            !Number.isFinite(elapsedMs) ||
            basePoses.length !== SOURCE.program.partCount ||
            visible.length !== basePoses.length ||
            !morph ||
            morph.length !== 2 ||
            !Number.isFinite(morph[0]) ||
            !Number.isFinite(morph[1]) ||
            !Number.isSafeInteger(excludedMask) ||
            excludedMask < 0 ||
            excludedMask >= 1 << MAX_PARTS
        ) {
            throw new TypeError(
                'Finite pose time, matching part overrides, a part bit mask and two morph values required',
            );
        }
        // Reduce only the display clock before Float32 storage, never CPU-evaluate a pose.
        // This keeps long-running sessions from losing sub-frame time precision.
        const CYCLE = CLIP.durationMs * (CLIP.loop === 'alternate' ? 2 : 1);
        const LOCAL_TIME =
            CLIP.loop === 'once'
                ? Math.min(CLIP.durationMs, Math.max(0, elapsedMs))
                : ((elapsedMs % CYCLE) + CYCLE) % CYCLE;
        // Slot 7 is where this source's keyframes start in the shared program texture.
        const STATE = RECORD.stateScratch;
        STATE[0] = CLIP.headerBase;
        STATE[1] = LOCAL_TIME;
        STATE[2] = CLIP.loop === 'once' ? 0 : CLIP.loop === 'repeat' ? 1 : 2;
        STATE[3] = CLIP.durationMs;
        STATE[4] = morph[0];
        STATE[5] = morph[1];
        STATE[6] = excludedMask;
        STATE[7] = SOURCE.offset;
        const BASE = RECORD.baseScratch;
        for (let i = 0; i < basePoses.length; i++) {
            const POSE = basePoses[i];
            const OFFSET_LOCAL = i * 8;
            BASE[OFFSET_LOCAL] = POSE.x;
            BASE[OFFSET_LOCAL + 1] = POSE.y;
            BASE[OFFSET_LOCAL + 2] = POSE.rotation;
            BASE[OFFSET_LOCAL + 3] = POSE.scaleX;
            BASE[OFFSET_LOCAL + 4] = POSE.scaleY;
            BASE[OFFSET_LOCAL + 5] = POSE.opacity;
            BASE[OFFSET_LOCAL + 6] = visible[i] ? 1 : 0;
            BASE[OFFSET_LOCAL + 7] = 0;
        }
        const OFFSET = RECORD.row * 8;
        const BASE_OFFSET = RECORD.row * OVERRIDE_WIDTH * 4;
        const STATE_DATA = this.stateData,
            OVERRIDE_DATA = this.overrideData;
        let stateChanged = false;
        for (let i = 0; !stateChanged && i < 8; i++) {
            stateChanged = STATE[i] !== STATE_DATA[OFFSET + i];
        }
        let baseChanged = false;
        for (let i = 0; !baseChanged && i < BASE.length; i++) {
            baseChanged = BASE[i] !== OVERRIDE_DATA[BASE_OFFSET + i];
        }
        const STATE_CHANGED = stateChanged,
            BASE_CHANGED = baseChanged;
        if (
            (STATE_CHANGED || BASE_CHANGED || RECORD.mode !== 'gpu') &&
            RECORD.usedFrame === this.device.stats.frame
        ) {
            this._boundary();
        }
        if (STATE_CHANGED) {
            this.stateData.set(STATE, OFFSET);
            this.dirty.state.add(RECORD.row);
        }
        if (BASE_CHANGED) {
            this.overrideData.set(BASE, BASE_OFFSET);
            this.dirty.override.add(RECORD.row);
        }
        this.pendingUpdates ||= STATE_CHANGED || BASE_CHANGED;
        if (RECORD.mode !== 'gpu') {
            this.matrixCache?.markDirty(RECORD.row, SOURCE.program.partCount);
        }
        RECORD.mode = 'gpu';
        RECORD.reason = null;
        return handle;
    }
    prepareCpu(handle, parts, morph, reason) {
        const RECORD = this._instance(handle);
        const PART_COUNT = this.sources.get(RECORD.source).program.partCount;
        if (!Array.isArray(parts) || parts.length !== PART_COUNT || !morph || morph.length !== 2) {
            throw new TypeError('Matching CPU part poses and morph weights required');
        }
        if (RECORD.usedFrame === this.device.stats.frame) {
            this._boundary();
        }
        // The mixed GPU/CPU path still supports its existing explicit CPU fallback.
        // Reserve this staging plane only if that path is actually used; GPU-only actors never reach it.
        const DATA = (this.cpuData ??= new Float32Array(this.capacity * POSE_WIDTH * 4));
        const OFFSET = RECORD.row * POSE_WIDTH * 4;
        for (let i = 0; i < PART_COUNT; i++) {
            const POSE = parts[i];
            const MATRIX = POSE.transform,
                AT = OFFSET + i * 12;
            DATA[AT] = MATRIX[0];
            DATA[AT + 1] = MATRIX[2];
            DATA[AT + 2] = MATRIX[4];
            DATA[AT + 3] = 0;
            DATA[AT + 4] = MATRIX[1];
            DATA[AT + 5] = MATRIX[3];
            DATA[AT + 6] = MATRIX[5];
            DATA[AT + 7] = 0;
            DATA[AT + 8] = morph[0] + (POSE.morph?.[0] ?? 0);
            DATA[AT + 9] = morph[1] + (POSE.morph?.[1] ?? 0);
            DATA[AT + 10] = POSE.visible === false ? 0 : (POSE.opacity ?? 1);
            DATA[AT + 11] = POSE.depth ?? 0;
        }
        this.matrixCache?.forget(RECORD.row);
        RECORD.mode = 'cpu';
        RECORD.reason = reason;
        this.dirty.cpu.add(RECORD.row);
        this.pendingUpdates = true;
        return handle;
    }
    resolve(handle, { program = false } = {}) {
        if (typeof program !== 'boolean') {
            throw new TypeError('program must be a boolean');
        }
        const RECORD = this._instance(handle);
        if (!RECORD.mode) {
            throw new Error('Prepare a player pose before drawing');
        }
        if (RECORD.mode === 'cpu' && !this.cpuTexture) {
            this.cpuTexture = this.device.createDataTexture(POSE_WIDTH, this.capacity, {
                data: this.cpuData,
            });
            this.dirty.cpu.clear();
        }
        const PART_COUNT = this.sources.get(RECORD.source).program.partCount;
        // One result object per instance, rewritten on each call: callers read it before the next resolve of the
        // same instance and keep only the texture list, which is shared and never mutated.
        const OUT = (RECORD.resolved ??= {
            row: 0,
            kind: 'matrix',
            gpu: false,
            texture: null,
            textures: null,
            programWidth: 0,
            partCount: 0,
        });
        OUT.row = RECORD.row;
        OUT.partCount = PART_COUNT;
        if (RECORD.mode === 'gpu') {
            const CACHED = !program && this.matrixCache?.ensure(this.capacity);
            if (CACHED) {
                OUT.kind = 'matrix';
                OUT.gpu = true;
                OUT.texture = CACHED;
                OUT.textures = this._textureList(CACHED, null, null);
                OUT.programWidth = 0;
                return OUT;
            }
            // The vertex shader reads keyframes (program), playback state and per-part overrides directly.
            OUT.kind = 'program';
            OUT.gpu = false;
            OUT.texture = this.programTexture;
            OUT.textures = this._textureList(
                this.programTexture,
                this.stateTexture,
                this.overrideTexture,
            );
            OUT.programWidth = this.programTexture.width;
            return OUT;
        }
        OUT.kind = 'matrix';
        OUT.gpu = false;
        OUT.texture = this.cpuTexture;
        OUT.textures = this._textureList(this.cpuTexture, null, null);
        OUT.programWidth = 0;
        return OUT;
    }
    /** A frozen texture list reused while its textures are unchanged, so draws compare lists without allocating. */
    _textureList(a, b, c) {
        const LISTS = (this.textureLists ??= []);
        for (let i = 0; i < LISTS.length; i++) {
            const LIST = LISTS[i];
            if (
                LIST[0] === a &&
                LIST.length === (b ? 3 : 1) &&
                (!b || (LIST[1] === b && LIST[2] === c))
            ) {
                return LIST;
            }
        }
        const LIST = Object.freeze(b ? [a, b, c] : [a]);
        // Textures are replaced rarely (capacity growth, restore); keep the few most recent lists.
        if (LISTS.length === 8) {
            LISTS.shift();
        }
        LISTS.push(LIST);
        return LIST;
    }
    noteDraw(handle) {
        const RECORD = this._instance(handle);
        RECORD.usedFrame = this.device.stats.frame;
        if (RECORD.mode === 'gpu') {
            this.frameMetrics.gpuDrawInstances++;
        } else {
            this.frameMetrics.cpuDrawInstances++;
            this._fallback(RECORD.reason ?? 'cpuPose');
        }
    }
    _fallback(reason) {
        this.frameMetrics.fallbackReasons[reason] =
            (this.frameMetrics.fallbackReasons[reason] ?? 0) + 1;
    }
    recordFallback(reason) {
        this.frameMetrics.uniformDrawInstances++;
        this._fallback(reason);
    }
    _uploadRows(key, dirty, texture, width, metric) {
        if (!dirty.size) {
            return;
        }
        let first = Infinity;
        let last = -1;
        for (let i = 0; i < dirty.size; i++) {
            this.frameMetrics.flushRecordVisits++;
            first = Math.min(first, dirty.rows[i]);
            last = Math.max(last, dirty.rows[i]);
        }
        const DATA = this[key].subarray(first * width * 4, (last + 1) * width * 4);
        this.device.updateDataTexture(texture, DATA, { y: first, width, height: last - first + 1 });
        dirty.clear();
        this.frameMetrics[metric] += DATA.byteLength;
    }
    /** Marks the GPU-mode rows of one dirty list in the matrix cache. */
    _markMatrixRows(dirty) {
        for (let i = 0; i < dirty.size; i++) {
            const RECORD = this.rows[dirty.rows[i]];
            if (RECORD.mode === 'gpu') {
                this.matrixCache.markDirty(
                    RECORD.row,
                    this.sources.get(RECORD.source).program.partCount,
                );
            }
        }
    }
    flushUpdates() {
        this._ready();
        this.frameMetrics.flushCalls++;
        if (!this.instances.size) {
            this.pendingUpdates = false;
            return;
        }
        if (!this.pendingUpdates) {
            if (!this.matrixCache?.pending) {
                this.frameMetrics.cleanFlushSkips++;
            }
            this._flushMatrixCache();
            return;
        }
        if (this.matrixCache) {
            this._markMatrixRows(this.dirty.state);
            this._markMatrixRows(this.dirty.override);
        }
        if (this.cpuTexture) {
            this._uploadRows(
                'cpuData',
                this.dirty.cpu,
                this.cpuTexture,
                POSE_WIDTH,
                'cpuPoseUploadBytes',
            );
        }
        this._uploadRows('stateData', this.dirty.state, this.stateTexture, 2, 'stateUploadBytes');
        this._uploadRows(
            'overrideData',
            this.dirty.override,
            this.overrideTexture,
            OVERRIDE_WIDTH,
            'overrideUploadBytes',
        );
        this.pendingUpdates = false;
        this._flushMatrixCache();
    }
    _flushMatrixCache() {
        if (this.matrixCache && this.programTexture) {
            this.matrixCache.flush(
                this._textureList(this.programTexture, this.stateTexture, this.overrideTexture),
                this.programTexture.width,
                this.capacity,
            );
        }
    }
    stats() {
        const TOTAL =
            this.frameMetrics.gpuDrawInstances +
            this.frameMetrics.cpuDrawInstances +
            this.frameMetrics.uniformDrawInstances;
        return {
            ...this.frameMetrics,
            fallbackReasons: { ...this.frameMetrics.fallbackReasons },
            totalDrawInstances: TOTAL,
            cpuFallbackRatio: TOTAL
                ? (this.frameMetrics.cpuDrawInstances + this.frameMetrics.uniformDrawInstances) /
                  TOTAL
                : 0,
            liveInstances: this.instances.size,
            sources: this.sources.size,
            capacity: this.capacity,
            gpuUnavailableReason: this.gpuUnavailableReason,
            matrixCache: this.matrixCache?.stats() ?? null,
            stateBytes: this.capacity * (8 + OVERRIDE_WIDTH * 4) * 4,
            cpuPoseBytes: this.cpuTexture ? POSE_WIDTH * this.capacity * 16 : 0,
            cpuPoseStagingBytes: this.cpuData?.byteLength ?? 0,
            programBytes: this.programTexture
                ? this.programTexture.width * this.programTexture.height * 16
                : 0,
        };
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this._boundary();
        this._releaseAtlas();
        this.matrixCache?.dispose();
        if (this.programTexture) {
            this.device.deleteTexture(this.programTexture);
            this.programTexture = null;
        }
        for (const HANDLE of this.instances.keys()) {
            OWNERS.delete(HANDLE);
        }
        this.instances.clear();
        this.sources.clear();
        this.rows.length = 0;
        this.freeRows.length = 0;
        this.capacity = 0;
        this.textureLists = null;
        this.device.canvas.removeEventListener('webglcontextrestored', this.onRestored);
        this.disposed = true;
    }
}
