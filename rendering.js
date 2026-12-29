// modules/rendering/texture-atlas.js
var TextureAtlas = class _TextureAtlas {
  // Shared by live allocation and the CPU-only startup planner so their packing order cannot drift.
  static placeOnShelves(layers, width, height, paddedWidth, paddedHeight) {
    for (let layer = 0; layer < layers.length; layer++) {
      const STATE = layers[layer];
      for (const SHELF of STATE.shelves) {
        if (SHELF.height >= paddedHeight && SHELF.x + paddedWidth <= width) {
          const X = SHELF.x;
          SHELF.x += paddedWidth;
          return { layer, x: X, y: SHELF.y };
        }
      }
      if (paddedWidth <= width && STATE.usedHeight + paddedHeight <= height) {
        const SHELF = { y: STATE.usedHeight, height: paddedHeight, x: paddedWidth };
        STATE.shelves.push(SHELF);
        STATE.usedHeight += paddedHeight;
        return { layer, x: 0, y: SHELF.y };
      }
    }
    return null;
  }
  /** Plans the minimum initial layers for regions allocated in the given order, without creating a GPU texture. */
  static estimateTextureAtlasLayers(regions, { width = 2048, height = 1024, gutter = 1 } = {}) {
    if (!Array.isArray(regions)) {
      throw new TypeError("regions must be an array");
    }
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
      throw new RangeError("Atlas dimensions must be positive integers");
    }
    if (!Number.isSafeInteger(gutter) || gutter < 0) {
      throw new RangeError("gutter must be a non-negative integer");
    }
    const LAYERS = [{ shelves: [], usedHeight: 0 }];
    for (const REGION of regions) {
      if (!Number.isSafeInteger(REGION?.width) || REGION.width < 1 || !Number.isSafeInteger(REGION?.height) || REGION.height < 1) {
        throw new RangeError("Region size must be positive integers");
      }
      const PW = REGION.width + gutter * 2, PH = REGION.height + gutter * 2;
      if (PW > width || PH > height) {
        throw new RangeError("Region does not fit in a texture atlas layer");
      }
      if (!_TextureAtlas.placeOnShelves(LAYERS, width, height, PW, PH)) {
        LAYERS.push({ shelves: [], usedHeight: 0 });
        _TextureAtlas.placeOnShelves(LAYERS, width, height, PW, PH);
      }
    }
    return LAYERS.length;
  }
};
var ESTIMATE_TEXTURE_ATLAS_LAYERS = TextureAtlas.estimateTextureAtlasLayers;
var TextureAtlasArray = class {
  constructor(device, { width = 2048, height = 1024, layers = 2, gutter = 1, filter = "linear", contentKind = "image" } = {}) {
    if (!device?.createTextureArray || !device.updateTextureRegion) {
      throw new TypeError("A WebGLDevice with texture arrays is required");
    }
    if (!Number.isSafeInteger(gutter) || gutter < 0) {
      throw new RangeError("gutter must be a non-negative integer");
    }
    this.device = device;
    this.gutter = gutter;
    this.width = width;
    this.height = height;
    this.contentKind = contentKind;
    this.texture = device.createTextureArray(width, height, layers, { filter, contentKind });
    this.layerShelves = Array.from({ length: layers }, () => ({ shelves: [], usedHeight: 0 }));
    this.free = /* @__PURE__ */ new Map();
    this.regions = /* @__PURE__ */ new Set();
    this.written = /* @__PURE__ */ new WeakSet();
    this.disposed = false;
  }
  /** Reserves width x height content pixels. Returns the content rectangle, its normalized `uvRect` and its sampling `filter`
   * (`nearest` snaps the lookup to texel centers in the shader, since the array has one hardware filter). */
  allocate(width, height, { filter = "linear" } = {}) {
    this._live();
    if (filter !== "nearest" && filter !== "linear") {
      throw new TypeError("filter must be nearest or linear");
    }
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
      throw new RangeError("Region size must be positive integers");
    }
    const G = this.gutter, PW = width + G * 2, PH = height + G * 2, KEY = `${PW}x${PH}`, REUSED = this.free.get(KEY)?.pop();
    if (REUSED) {
      return this._region(REUSED.layer, REUSED.x, REUSED.y, width, height, filter);
    }
    const PLACEMENT = TextureAtlas.placeOnShelves(this.layerShelves, this.width, this.height, PW, PH);
    if (PLACEMENT) {
      return this._region(PLACEMENT.layer, PLACEMENT.x, PLACEMENT.y, width, height, filter);
    }
    throw new RangeError("Texture atlas array is full");
  }
  _region(layer, paddedX, paddedY, width, height, filter) {
    const G = this.gutter, REGION = Object.freeze({
      layer,
      x: paddedX + G,
      y: paddedY + G,
      width,
      height,
      filter,
      atlas: this,
      paddedX,
      paddedY,
      uvRect: Object.freeze([
        (paddedX + G) / this.width,
        (paddedY + G) / this.height,
        width / this.width,
        height / this.height
      ])
    });
    this.regions.add(REGION);
    return REGION;
  }
  /**
   * Writes the region's pixels. `source` is a DOM image/canvas or `{ width, height, data }` RGBA bytes. A source
   * of the region size fills it; a smaller source at content offset `x`, `y` updates only that rectangle.
   * With `extendEdges`, a whole-region byte source also fills the gutter with its edge pixels (clamp-to-edge look).
   */
  upload(region, source, { premultiplied = false, extendEdges = false, x = 0, y = 0 } = {}) {
    this._live();
    if (!this.regions.has(region)) {
      throw new TypeError("A live region from this atlas is required");
    }
    if (this.contentKind !== "image") {
      const DATA = source?.data;
      if (premultiplied || !(DATA instanceof Uint8Array || DATA instanceof Uint8ClampedArray) || DATA.length !== source.width * source.height * 4) {
        throw new TypeError("Data and sRGB atlases require raw RGBA byte planes");
      }
    }
    if (this.written.has(region) && this.device.active) {
      this.device.flushBatchers("atlasRegionUpdate");
    }
    this.written.add(region);
    const G = this.gutter, WIDTH = source?.naturalWidth ?? source?.width, HEIGHT = source?.naturalHeight ?? source?.height;
    if (x !== 0 || y !== 0 || WIDTH !== region.width || HEIGHT !== region.height) {
      if (extendEdges) {
        throw new TypeError("extendEdges requires a whole-region upload");
      }
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || !(x + WIDTH <= region.width) || !(y + HEIGHT <= region.height)) {
        throw new RangeError("Upload rectangle must lie inside the region");
      }
      this.device.updateTextureRegion(this.texture, region.layer, region.x + x, region.y + y, source, {
        premultiplied
      });
      return;
    }
    if (source.data === void 0) {
      if (extendEdges) {
        throw new TypeError("extendEdges requires RGBA byte data");
      }
      this.device.updateTextureRegion(this.texture, region.layer, region.x, region.y, source, { premultiplied });
      return;
    }
    if (!G) {
      this.device.updateTextureRegion(this.texture, region.layer, region.x, region.y, source, { premultiplied });
      return;
    }
    const PW = region.width + G * 2, PH = region.height + G * 2, PADDED = new Uint8Array(PW * PH * 4);
    for (let y2 = 0; y2 < PH; y2++) {
      for (let x2 = 0; x2 < PW; x2++) {
        const SX = x2 - G, SY = y2 - G;
        const INSIDE = SX >= 0 && SY >= 0 && SX < region.width && SY < region.height;
        if (!INSIDE && !extendEdges) {
          continue;
        }
        const FROM = (Math.min(region.height - 1, Math.max(0, SY)) * region.width + Math.min(region.width - 1, Math.max(0, SX))) * 4;
        PADDED.set(source.data.subarray(FROM, FROM + 4), (y2 * PW + x2) * 4);
      }
    }
    this.device.updateTextureRegion(
      this.texture,
      region.layer,
      region.paddedX,
      region.paddedY,
      { width: PW, height: PH, data: PADDED },
      { premultiplied }
    );
  }
  /**
   * Frees the region. Its pixels are cleared and the rectangle is reused for the next same-size allocation; when
   * the last region goes, the array itself is deleted and the device creates a fresh one on next use.
   */
  release(region) {
    if (this.disposed || !this.regions.delete(region)) {
      return false;
    }
    if (!this.regions.size) {
      this.dispose();
      return true;
    }
    if (this.device.active) {
      this.device.flushBatchers("atlasRegionRelease");
    }
    const G = this.gutter, PW = region.width + G * 2, PH = region.height + G * 2;
    this.device.clearTextureRegion(this.texture, region.layer, region.paddedX, region.paddedY, PW, PH);
    const KEY = `${PW}x${PH}`;
    if (!this.free.has(KEY)) {
      this.free.set(KEY, []);
    }
    this.free.get(KEY).push({ layer: region.layer, x: region.paddedX, y: region.paddedY });
    return true;
  }
  get stats() {
    return {
      layers: this.layerShelves.length,
      liveRegions: this.regions.size,
      bytes: this.width * this.height * 4 * this.layerShelves.length
    };
  }
  _live() {
    if (this.disposed) {
      throw new Error("TextureAtlasArray is disposed");
    }
  }
  dispose() {
    if (this.disposed) {
      return false;
    }
    this.disposed = true;
    this.regions.clear();
    this.device.textureAtlasDisposed(this);
    return true;
  }
};

// modules/rendering/alpha-contract.js
var LOCAL_HOSTS = /* @__PURE__ */ new Set(["localhost", "127.0.0.1", "[::1]", "::1", ""]);
var AlphaContract = class {
  #strict = false;
  #dev = typeof location === "object" && location !== null && (location.protocol === "file:" || LOCAL_HOSTS.has(location.hostname));
  #counters = {
    alphaClamps: 0,
    frameRecoveries: 0
  };
  #warned = /* @__PURE__ */ new Set();
  /**
   * Configures the rendering contract. `strict: true` makes alpha overshoot
   * and an unclosed frame throw again (development and contract tests).
   * `dev: true` warns once per entrance when a clamp or recovery happens;
   * it defaults on for file:// and localhost pages and off elsewhere.
   */
  configureRenderingContract = ({ strict: nextStrict, dev: nextDev } = {}) => {
    if (nextStrict !== void 0) {
      this.#strict = Boolean(nextStrict);
    }
    if (nextDev !== void 0) {
      this.#dev = Boolean(nextDev);
    }
    return this.renderingContractStats();
  };
  /** Counts of absorbed contract violations, plus the current mode. */
  renderingContractStats = () => {
    return {
      alphaClamps: this.#counters.alphaClamps,
      frameRecoveries: this.#counters.frameRecoveries,
      strict: this.#strict,
      dev: this.#dev
    };
  };
  warnOnce = (key, message) => {
    if (!this.#dev || this.#warned.has(key)) {
      return;
    }
    this.#warned.add(key);
    console.warn(`[GameKit rendering] ${message}`, new Error().stack);
  };
  /**
   * Clamps a finite alpha to [0,1], counting and (in dev) warning once per
   * entrance. Throws for NaN/Infinity, and for any overshoot in strict mode.
   */
  clampAlpha = (value, site) => {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${site} alpha must be finite`);
    }
    if (value >= 0 && value <= 1) {
      return value;
    }
    if (this.#strict) {
      throw new RangeError(`${site} alpha must be in [0,1] (strict rendering contract)`);
    }
    this.#counters.alphaClamps++;
    const CLAMPED = value < 0 ? 0 : 1;
    this.warnOnce(
      `alpha:${site}`,
      `${site} alpha ${value} is outside [0,1] and was clamped to ${CLAMPED}. Fix the caller math; enable strict mode with configureRenderingContract({ strict: true }) to throw instead.`
    );
    return CLAMPED;
  };
  /**
   * Validates an RGBA paint value: finite RGB >= 0 (linear radiance, may
   * exceed 1) and a finite alpha, clamped to [0,1]. Returns the input
   * unchanged when already valid, otherwise a clamped copy; the caller's
   * array is never mutated.
   */
  clampRgba = (value, site) => {
    if (!value || value.length !== 4) {
      throw new TypeError(`${site} requires finite RGB >= 0 and a finite alpha`);
    }
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(value[i]) || value[i] < 0) {
        throw new TypeError(`${site} requires finite RGB >= 0 and a finite alpha`);
      }
    }
    const ALPHA = this.clampAlpha(value[3], site);
    return ALPHA === value[3] ? value : [value[0], value[1], value[2], ALPHA];
  };
  /**
   * Records that beginFrame recovered a frame left open by a drawing throw.
   * Throws the old error in strict mode instead of recovering.
   */
  noteFrameRecovery = (site) => {
    if (this.#strict) {
      throw new Error("endFrame is required before beginFrame (strict rendering contract)");
    }
    this.#counters.frameRecoveries++;
    this.warnOnce(
      `frame:${site}`,
      `${site} beginFrame recovered a frame left open by an earlier drawing error. The frame that threw was discarded; fix the drawing error. Enable strict mode with configureRenderingContract({ strict: true }) to throw instead.`
    );
  };
};
var CONTRACT = new AlphaContract();
var CONFIGURE_RENDERING_CONTRACT = CONTRACT.configureRenderingContract;
var RENDERING_CONTRACT_STATS = CONTRACT.renderingContractStats;
var CLAMP_ALPHA = CONTRACT.clampAlpha;
var CLAMP_RGBA = CONTRACT.clampRgba;
var NOTE_FRAME_RECOVERY = CONTRACT.noteFrameRecovery;

// modules/rendering/device.js
var Device = class _Device {
  static integer(n, name, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(n) || n < min || n > max) {
      throw new RangeError(`${name}: ${min}..${max}`);
    }
  }
  static finiteArray(value, count, name) {
    if (!value || value.length !== count || !Array.from(value).every(Number.isFinite)) {
      throw new TypeError(`${name} needs ${count} finite numbers`);
    }
  }
  static normalizeShader(source, fragment) {
    if (/^\s*#version\s+300\s+es\b/.test(source)) {
      return source.trimStart();
    }
    if (/^\s*#version\s+100\b/.test(source)) {
      source = source.replace(/^\s*#version\s+100[^\r\n]*(?:\r?\n|$)/, "");
    } else if (/^\s*#version\b/.test(source)) {
      throw new Error("Only GLSL ES 100 and 300 shaders are supported");
    }
    let converted = source.replace(/^\s*#extension\s+GL_OES_standard_derivatives\s*:\s*enable\s*$/gm, "").replace(/\battribute\b/g, "in").replace(/\bvarying\b/g, fragment ? "in" : "out").replace(/\btexture2D\b/g, "texture").replace(/\btextureCube\b/g, "texture");
    if (fragment) {
      converted = converted.replace(/\bgl_FragColor\b/g, "_deviceFragColor");
      return `#version 300 es
precision mediump float;
out vec4 _deviceFragColor;
${converted}`;
    }
    return `#version 300 es
${converted}`;
  }
  static compile(gl, type, source) {
    const SHADER = gl.createShader(type);
    if (!SHADER) {
      throw new Error("Shader allocation failed");
    }
    gl.shaderSource(SHADER, _Device.normalizeShader(source, type === gl.FRAGMENT_SHADER));
    gl.compileShader(SHADER);
    if (!gl.getShaderParameter(SHADER, gl.COMPILE_STATUS)) {
      const MESSAGE = gl.getShaderInfoLog(SHADER);
      gl.deleteShader(SHADER);
      throw new Error(`Shader compilation failed: ${MESSAGE}`);
    }
    return SHADER;
  }
  /**
   * Stable resource handles survive context restoration. Streaming buffers are reallocated
   * empty on restore: upload this frame's geometry again. No loop, sorting, art or game state.
   * Shader outputs select explicit premultiplied or straight-alpha blending per draw.
   */
  static overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }
};
var FUNCTIONS = Object.freeze({
  never: "NEVER",
  less: "LESS",
  equal: "EQUAL",
  lequal: "LEQUAL",
  greater: "GREATER",
  notequal: "NOTEQUAL",
  gequal: "GEQUAL",
  always: "ALWAYS"
});
var OPERATIONS = Object.freeze({
  keep: "KEEP",
  zero: "ZERO",
  replace: "REPLACE",
  increment: "INCR",
  decrement: "DECR",
  invert: "INVERT",
  "increment-wrap": "INCR_WRAP",
  "decrement-wrap": "DECR_WRAP"
});
var UNIFORMS = /* @__PURE__ */ new Set([
  "1f",
  "2f",
  "3f",
  "4f",
  "1i",
  "2i",
  "3i",
  "4i",
  "1iv",
  "1fv",
  "2fv",
  "3fv",
  "4fv",
  "matrix3fv",
  "matrix4fv"
]);
var BLENDS = /* @__PURE__ */ new Set(["source-over", "straight-alpha", "copy", "lighter", "source-in", "destination-in", "max"]);
var ALL_COLOR = Object.freeze([true, true, true, true]);
var UNIFORM_MATRIX = 0;
var UNIFORM_DIRECT = 1;
var UNIFORM_SPREAD = 2;
var NO_UNIFORMS = Object.freeze({});
var NO_TEXTURES = Object.freeze([]);
var STENCIL_OPERATION_KEYS = Object.freeze(["fail", "zfail", "pass"]);
var STENCIL_INTEGER_KEYS = Object.freeze(["ref", "mask", "writeMask"]);
var WebGLDevice = class {
  constructor(canvas, {
    alpha = false,
    antialias = true,
    depth = true,
    stencil = true,
    preserveDrawingBuffer = false,
    powerPreference = "default",
    failIfMajorPerformanceCaveat = false,
    checkGLErrors = false,
    retainImagePixels = false,
    maxTextures = 8,
    maxBufferBytes = 128 * 1024 * 1024,
    textureAtlas = {}
  } = {}) {
    if (!canvas?.getContext || !canvas?.addEventListener) {
      throw new TypeError("canvas required");
    }
    if (!["default", "low-power", "high-performance"].includes(powerPreference)) {
      throw new TypeError("Invalid WebGL powerPreference");
    }
    if (typeof failIfMajorPerformanceCaveat !== "boolean") {
      throw new TypeError("failIfMajorPerformanceCaveat must be boolean");
    }
    if (typeof checkGLErrors !== "boolean") {
      throw new TypeError("checkGLErrors must be boolean");
    }
    if (typeof retainImagePixels !== "boolean") {
      throw new TypeError("retainImagePixels must be boolean");
    }
    this.checkGLErrors = checkGLErrors;
    this.retainImagePixels = retainImagePixels;
    if (textureAtlas.contentKind !== void 0 && textureAtlas.contentKind !== "image") {
      throw new TypeError("The shared vector texture atlas requires image content");
    }
    this.textureAtlasOptions = { ...textureAtlas };
    this._textureAtlas = null;
    this.batchers = /* @__PURE__ */ new Set();
    Device.integer(maxTextures, "maxTextures", 1, 32);
    Device.integer(maxBufferBytes, "maxBufferBytes", 4);
    this.canvas = canvas;
    this.maxBufferBytes = maxBufferBytes;
    this.requestedMaxTextures = maxTextures;
    this.gl = canvas.getContext("webgl2", {
      alpha,
      antialias,
      depth,
      stencil,
      premultipliedAlpha: true,
      preserveDrawingBuffer,
      powerPreference,
      failIfMajorPerformanceCaveat
    });
    if (!this.gl) {
      throw new Error("WebGL 2 required");
    }
    this.instancingSupported = true;
    this.floatRenderTargetsSupported = !!this.gl.getExtension("EXT_color_buffer_float");
    this.halfFloatRenderTargetsSupported = this.floatRenderTargetsSupported || !!this.gl.getExtension("EXT_color_buffer_half_float");
    this.vertexArray = this.gl.createVertexArray();
    if (!this.vertexArray) {
      throw new Error("Vertex array allocation failed");
    }
    this.maxVertexAttributes = this.gl.getParameter(this.gl.MAX_VERTEX_ATTRIBS);
    this.vertexLayout = { valid: false, pipeline: null, buffer: null, instances: null, elements: null };
    this._resetVertexSlots();
    this.maxTextures = Math.min(maxTextures, this.gl.getParameter(this.gl.MAX_TEXTURE_IMAGE_UNITS));
    this.maxTextureSize = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
    this.maxArrayTextureLayers = this.gl.getParameter(this.gl.MAX_ARRAY_TEXTURE_LAYERS);
    this.depthAvailable = !!this.gl.getContextAttributes().depth;
    this.stencilAvailable = !!this.gl.getContextAttributes().stencil;
    this.state = "ready";
    this.failure = null;
    this.active = false;
    this.boundTextureCount = 0;
    this.arrayTextureUnits = /* @__PURE__ */ new Set();
    this.pipelines = /* @__PURE__ */ new Map();
    this.buffers = /* @__PURE__ */ new Map();
    this.textures = /* @__PURE__ */ new Map();
    this.renderTargets = /* @__PURE__ */ new Map();
    this.renderTargetStack = [];
    this.activeRenderTarget = null;
    this.stats = {
      frame: 0,
      vectorFlushCalls: 0,
      vectorSubmissions: 0,
      spriteRuns: 0,
      pathTessellations: 0,
      pathStrokeBuilds: 0,
      meshCreates: 0,
      drawCalls: 0,
      instancedDrawCalls: 0,
      vertexLayoutHits: 0,
      vertexLayoutUpdates: 0,
      vertexAttributeWrites: 0,
      vertices: 0,
      bufferUploads: 0,
      bufferBytes: 0,
      textureUploads: 0,
      textureBytes: 0,
      imageTexUploadCount: 0,
      regionClears: 0,
      imageTexUploadBytes: 0,
      frameCopies: 0,
      bufferAllocations: 0,
      gpuBufferBytes: 0,
      gpuRenderTargetBytes: 0,
      gpuTextureBytes: 0,
      pipelineCount: 0,
      bufferCount: 0,
      textureCount: 0,
      renderTargetCount: 0,
      losses: 0,
      restores: 0,
      restoreFailures: 0
    };
    this.onLost = (event) => {
      event.preventDefault();
      this.active = false;
      this.renderTargetStack.length = 0;
      this.activeRenderTarget = null;
      this.invalidateVertexLayout();
      this.state = "lost";
      this.stats.losses++;
    };
    this.onRestored = () => {
      if (this.state === "disposed") {
        return;
      }
      try {
        this.boundTextureCount = 0;
        this.arrayTextureUnits.clear();
        this.floatRenderTargetsSupported = !!this.gl.getExtension("EXT_color_buffer_float");
        this.halfFloatRenderTargetsSupported = this.floatRenderTargetsSupported || !!this.gl.getExtension("EXT_color_buffer_half_float");
        this.maxTextures = Math.min(
          this.requestedMaxTextures,
          this.gl.getParameter(this.gl.MAX_TEXTURE_IMAGE_UNITS)
        );
        this.maxTextureSize = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
        this.maxArrayTextureLayers = this.gl.getParameter(this.gl.MAX_ARRAY_TEXTURE_LAYERS);
        this.maxVertexAttributes = this.gl.getParameter(this.gl.MAX_VERTEX_ATTRIBS);
        this._resetVertexSlots();
        this.invalidateVertexLayout();
        this.depthAvailable = !!this.gl.getContextAttributes().depth;
        this.stencilAvailable = !!this.gl.getContextAttributes().stencil;
        this.vertexArray = this.gl.createVertexArray();
        if (!this.vertexArray) {
          throw new Error("Vertex array allocation failed");
        }
        for (const RECORD of this.pipelines.values()) {
          this._pipeline(RECORD);
        }
        for (const RECORD of this.buffers.values()) {
          RECORD.gpu = this.gl.createBuffer();
          if (!RECORD.gpu) {
            throw new Error("Buffer allocation failed");
          }
          this.gl.bindBuffer(RECORD.target, RECORD.gpu);
          this.gl.bufferData(RECORD.target, RECORD.capacity, this.gl.DYNAMIC_DRAW);
          RECORD.used = 0;
          this.stats.bufferAllocations++;
        }
        for (const RECORD of this.textures.values()) {
          RECORD.gpu = null;
          this._texture(RECORD);
        }
        for (const RECORD of this.renderTargets.values()) {
          RECORD.framebuffer = null;
          RECORD.stencilBuffer = null;
          RECORD.depthBuffer = null;
          if (RECORD.format === "rgba32f" && !this.floatRenderTargetsSupported || RECORD.format === "rgba16f" && !this.halfFloatRenderTargetsSupported) {
            RECORD.available = false;
            continue;
          }
          try {
            this._renderTarget(RECORD);
            RECORD.available = true;
          } catch (error) {
            if (RECORD.format !== "rgba32f" && RECORD.format !== "rgba16f") {
              throw error;
            }
            RECORD.available = false;
          }
        }
        this.state = "ready";
        this.failure = null;
        this.stats.restores++;
      } catch (error) {
        this.state = "failed";
        this.failure = error.message;
        this.stats.restoreFailures++;
        this._deleteGPU();
      }
    };
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
  }
  _resetVertexSlots() {
    this.vertexSlots = Array.from({ length: this.maxVertexAttributes }, () => ({
      enabled: false,
      used: false,
      buffer: null,
      size: 0,
      stride: 0,
      offset: 0,
      divisor: 0
    }));
  }
  /** Only the device-owned VAO is cached. Raw GL code should use its own VAO or invalidate this one. */
  invalidateVertexLayout() {
    const LAYOUT = this.vertexLayout;
    LAYOUT.valid = false;
    LAYOUT.pipeline = LAYOUT.buffer = LAYOUT.instances = LAYOUT.elements = null;
    for (const SLOT of this.vertexSlots) {
      SLOT.buffer = null;
    }
  }
  /**
   * PERF: a repeated (program, vertex, instance, index) layout needs no attribute pointer/divisor calls.
   * On layout switches only changed slots are written. First draw after invalidation re-establishes all slots.
   * No extra VAO/GPU allocation. Does not cache global blend/depth/stencil/texture/uniform state.
   */
  _bindVertexLayout(pipeline, buffer, instances, elements) {
    const LAYOUT = this.vertexLayout;
    if (LAYOUT.valid && LAYOUT.pipeline === pipeline && LAYOUT.buffer === buffer && LAYOUT.instances === instances && LAYOUT.elements === elements) {
      this.stats.vertexLayoutHits++;
      return;
    }
    const GL = this.gl, SLOTS = this.vertexSlots, WAS_VALID = LAYOUT.valid;
    LAYOUT.valid = false;
    let writes = 0;
    for (let i = 0; i < SLOTS.length; i++) {
      const SLOT = SLOTS[i];
      SLOT.used = false;
      if (!WAS_VALID) {
        GL.vertexAttribDivisor(i, 0);
        GL.disableVertexAttribArray(i);
        SLOT.enabled = false;
        SLOT.buffer = null;
        SLOT.divisor = 0;
        writes += 2;
      }
    }
    let boundBuffer = null;
    for (const ATTRIBUTE of pipeline.locations) {
      const LOCATION = ATTRIBUTE.location;
      if (LOCATION < 0) {
        continue;
      }
      const IS_INSTANCE = ATTRIBUTE.source === "instance", SOURCE = IS_INSTANCE ? instances : buffer, STRIDE2 = IS_INSTANCE ? pipeline.instanceStride : pipeline.stride, DIVISOR = IS_INSTANCE ? 1 : 0, SLOT = SLOTS[LOCATION];
      SLOT.used = true;
      if (!SLOT.enabled) {
        GL.enableVertexAttribArray(LOCATION);
        SLOT.enabled = true;
        writes++;
      }
      if (SLOT.buffer !== SOURCE.gpu || SLOT.size !== ATTRIBUTE.size || SLOT.stride !== STRIDE2 || SLOT.offset !== ATTRIBUTE.offset) {
        if (boundBuffer !== SOURCE.gpu) {
          GL.bindBuffer(GL.ARRAY_BUFFER, SOURCE.gpu);
          boundBuffer = SOURCE.gpu;
        }
        GL.vertexAttribPointer(LOCATION, ATTRIBUTE.size, GL.FLOAT, false, STRIDE2, ATTRIBUTE.offset);
        SLOT.buffer = SOURCE.gpu;
        SLOT.size = ATTRIBUTE.size;
        SLOT.stride = STRIDE2;
        SLOT.offset = ATTRIBUTE.offset;
        writes++;
      }
      if (SLOT.divisor !== DIVISOR) {
        GL.vertexAttribDivisor(LOCATION, DIVISOR);
        SLOT.divisor = DIVISOR;
        writes++;
      }
    }
    for (let i = 0; i < SLOTS.length; i++) {
      const SLOT = SLOTS[i];
      if (!SLOT.used && SLOT.enabled) {
        GL.disableVertexAttribArray(i);
        SLOT.enabled = false;
        writes++;
        if (SLOT.divisor !== 0) {
          GL.vertexAttribDivisor(i, 0);
          SLOT.divisor = 0;
          writes++;
        }
      }
    }
    if (!WAS_VALID || LAYOUT.elements !== elements) {
      GL.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, elements?.gpu ?? null);
    }
    LAYOUT.pipeline = pipeline;
    LAYOUT.buffer = buffer;
    LAYOUT.instances = instances;
    LAYOUT.elements = elements;
    LAYOUT.valid = true;
    this.stats.vertexLayoutUpdates++;
    this.stats.vertexAttributeWrites += writes;
  }
  _ready() {
    if (this.state !== "ready") {
      throw new Error(`WebGLDevice is ${this.state}${this.failure ? `: ${this.failure}` : ""}`);
    }
  }
  get activeDepthAvailable() {
    if (!this.activeRenderTarget) {
      return this.depthAvailable;
    }
    return this.renderTargets.get(this.activeRenderTarget)?.depth === true;
  }
  get activeStencilAvailable() {
    if (!this.stencilAvailable) {
      return false;
    }
    if (!this.activeRenderTarget) {
      return true;
    }
    return this.renderTargets.get(this.activeRenderTarget)?.stencil === true;
  }
  _handle(map, handle, name) {
    const RECORD = map.get(handle);
    if (!RECORD) {
      throw new Error(`Unknown/deleted ${name}`);
    }
    return RECORD;
  }
  _pipeline(record) {
    const GL = this.gl;
    let vertex;
    let fragment;
    let program;
    try {
      vertex = Device.compile(GL, GL.VERTEX_SHADER, record.vertex);
      fragment = Device.compile(GL, GL.FRAGMENT_SHADER, record.fragment);
      program = GL.createProgram();
      if (!program) {
        throw new Error("Program allocation failed");
      }
      GL.attachShader(program, vertex);
      GL.attachShader(program, fragment);
      GL.linkProgram(program);
      if (!GL.getProgramParameter(program, GL.LINK_STATUS)) {
        throw new Error(`Program link failed: ${GL.getProgramInfoLog(program)}`);
      }
      record.locations = record.attributes.map((attribute) => ({
        ...attribute,
        location: GL.getAttribLocation(program, attribute.name)
      }));
      record.uniformSetters = /* @__PURE__ */ new Map();
      for (const NAME of Object.keys(record.uniforms)) {
        const TYPE = record.uniforms[NAME], LOCATION = GL.getUniformLocation(program, NAME);
        record.uniformSetters.set(
          NAME,
          TYPE.startsWith("matrix") ? { location: LOCATION, shape: UNIFORM_MATRIX, method: `uniformMatrix${TYPE[6]}fv`, size: 0 } : TYPE.endsWith("v") || TYPE[0] === "1" ? { location: LOCATION, shape: UNIFORM_DIRECT, method: `uniform${TYPE}`, size: 0 } : { location: LOCATION, shape: UNIFORM_SPREAD, method: `uniform${TYPE}`, size: +TYPE[0] }
        );
      }
      record.gpu = program;
    } catch (error) {
      if (program) {
        GL.deleteProgram(program);
      }
      throw error;
    } finally {
      if (vertex) {
        GL.deleteShader(vertex);
      }
      if (fragment) {
        GL.deleteShader(fragment);
      }
    }
  }
  /** Attributes use interleaved FLOAT components and byte offsets in their vertex/instance source. */
  createPipeline({ vertex, fragment, stride, instanceStride = 0, attributes, uniforms = {} }) {
    this._ready();
    if (typeof vertex !== "string" || typeof fragment !== "string") {
      throw new TypeError("Shader sources required");
    }
    Device.integer(stride, "stride", 4, 255);
    if (stride % 4) {
      throw new RangeError("stride must align to FLOAT");
    }
    Device.integer(instanceStride, "instanceStride", 0, 255);
    if (instanceStride % 4) {
      throw new RangeError("instanceStride must align to FLOAT");
    }
    if (!Array.isArray(attributes) || !attributes.length) {
      throw new TypeError("attributes required");
    }
    const NAMES = /* @__PURE__ */ new Set();
    for (const A of attributes) {
      if (!A || typeof A.name !== "string" || !A.name || NAMES.has(A.name)) {
        throw new TypeError("Unique attribute names required");
      }
      NAMES.add(A.name);
      Device.integer(A.size, "attribute size", 1, 4);
      const SOURCE = A.source ?? "vertex";
      if (SOURCE !== "vertex" && SOURCE !== "instance") {
        throw new TypeError("attribute source must be vertex or instance");
      }
      const SOURCE_STRIDE = SOURCE === "instance" ? instanceStride : stride;
      if (!SOURCE_STRIDE) {
        throw new RangeError("instance attributes require instanceStride");
      }
      Device.integer(A.offset, "attribute offset", 0, SOURCE_STRIDE - 4);
      if (A.offset % 4 || A.offset + A.size * 4 > SOURCE_STRIDE) {
        throw new RangeError("attribute outside source stride");
      }
    }
    if (!uniforms || typeof uniforms !== "object") {
      throw new TypeError("uniform descriptors required");
    }
    for (const TYPE of Object.values(uniforms)) {
      if (!UNIFORMS.has(TYPE)) {
        throw new TypeError(`Unsupported uniform ${TYPE}`);
      }
    }
    const RECORD = {
      vertex,
      fragment,
      stride,
      instanceStride,
      instanced: attributes.some((a) => a.source === "instance"),
      attributes: attributes.map((a) => ({
        ...a,
        source: a.source ?? "vertex"
      })),
      uniforms: {
        ...uniforms
      },
      gpu: null
    };
    this._pipeline(RECORD);
    const HANDLE = Object.freeze({
      stride,
      instanceStride
    });
    this.pipelines.set(HANDLE, RECORD);
    this.stats.pipelineCount = this.pipelines.size;
    return HANDLE;
  }
  deletePipeline(handle) {
    const R = this.pipelines.get(handle);
    if (!R) {
      return false;
    }
    this.invalidateVertexLayout();
    this.gl.useProgram(null);
    this.gl.deleteProgram(R.gpu);
    this.pipelines.delete(handle);
    this.stats.pipelineCount = this.pipelines.size;
    return true;
  }
  createVertexBuffer({ capacityBytes = 0 } = {}) {
    this._ready();
    Device.integer(capacityBytes, "capacityBytes", 0, this.maxBufferBytes);
    if (capacityBytes % 4) {
      throw new RangeError("capacityBytes must align to FLOAT");
    }
    const GL = this.gl, GPU = GL.createBuffer();
    if (!GPU) {
      throw new Error("Buffer allocation failed");
    }
    GL.bindBuffer(GL.ARRAY_BUFFER, GPU);
    GL.bufferData(GL.ARRAY_BUFFER, capacityBytes, GL.DYNAMIC_DRAW);
    const HANDLE = Object.freeze({});
    this.buffers.set(HANDLE, {
      gpu: GPU,
      target: GL.ARRAY_BUFFER,
      capacity: capacityBytes,
      used: 0
    });
    this.stats.bufferAllocations++;
    this.stats.gpuBufferBytes += capacityBytes;
    this.stats.bufferCount = this.buffers.size;
    return HANDLE;
  }
  createIndexBuffer({ capacityBytes = 0 } = {}) {
    this._ready();
    Device.integer(capacityBytes, "capacityBytes", 0, this.maxBufferBytes);
    if (capacityBytes % 2) {
      throw new RangeError("Index buffer capacity must align to UNSIGNED_SHORT");
    }
    const GL = this.gl, GPU = GL.createBuffer();
    if (!GPU) {
      throw new Error("Index buffer allocation failed");
    }
    GL.bindVertexArray(null);
    GL.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, GPU);
    GL.bufferData(GL.ELEMENT_ARRAY_BUFFER, capacityBytes, GL.DYNAMIC_DRAW);
    const HANDLE = Object.freeze({});
    this.buffers.set(HANDLE, {
      gpu: GPU,
      target: GL.ELEMENT_ARRAY_BUFFER,
      capacity: capacityBytes,
      used: 0
    });
    this.stats.bufferAllocations++;
    this.stats.gpuBufferBytes += capacityBytes;
    this.stats.bufferCount = this.buffers.size;
    return HANDLE;
  }
  /** View is uploaded synchronously, never copied into another CPU arena or retained. */
  uploadVertices(handle, data) {
    this._ready();
    const R = this._handle(this.buffers, handle, "buffer");
    if (R.target !== this.gl.ARRAY_BUFFER || !(data instanceof Float32Array)) {
      throw new TypeError("An ARRAY_BUFFER and Float32Array are required");
    }
    if (data.byteLength > this.maxBufferBytes) {
      throw new RangeError("Stream exceeds maxBufferBytes");
    }
    const GL = this.gl;
    GL.bindBuffer(GL.ARRAY_BUFFER, R.gpu);
    if (data.byteLength > R.capacity) {
      let capacity = Math.max(4, R.capacity);
      while (capacity < data.byteLength) {
        capacity = Math.min(this.maxBufferBytes, capacity * 2);
      }
      GL.bufferData(GL.ARRAY_BUFFER, capacity, GL.DYNAMIC_DRAW);
      this.stats.gpuBufferBytes += capacity - R.capacity;
      R.capacity = capacity;
      this.stats.bufferAllocations++;
    }
    if (data.byteLength) {
      GL.bufferSubData(GL.ARRAY_BUFFER, 0, data);
      this.stats.bufferUploads++;
      this.stats.bufferBytes += data.byteLength;
    }
    R.used = data.byteLength;
  }
  uploadIndices(handle, data) {
    this._ready();
    const R = this._handle(this.buffers, handle, "index buffer");
    if (R.target !== this.gl.ELEMENT_ARRAY_BUFFER || !(data instanceof Uint16Array)) {
      throw new TypeError("An ELEMENT_ARRAY_BUFFER and Uint16Array are required");
    }
    if (data.byteLength > this.maxBufferBytes) {
      throw new RangeError("Index stream exceeds maxBufferBytes");
    }
    const GL = this.gl;
    GL.bindVertexArray(null);
    GL.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, R.gpu);
    if (data.byteLength > R.capacity) {
      let capacity = Math.max(2, R.capacity);
      while (capacity < data.byteLength) {
        capacity = Math.min(
          this.maxBufferBytes,
          this.maxBufferBytes % 2 ? this.maxBufferBytes - 1 : this.maxBufferBytes,
          capacity * 2
        );
      }
      GL.bufferData(GL.ELEMENT_ARRAY_BUFFER, capacity, GL.DYNAMIC_DRAW);
      this.stats.gpuBufferBytes += capacity - R.capacity;
      R.capacity = capacity;
      this.stats.bufferAllocations++;
    }
    if (data.byteLength) {
      GL.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 0, data);
      this.stats.bufferUploads++;
      this.stats.bufferBytes += data.byteLength;
    }
    R.used = data.byteLength;
  }
  deleteVertexBuffer(handle) {
    return this._deleteBuffer(handle, this.gl.ARRAY_BUFFER);
  }
  deleteIndexBuffer(handle) {
    return this._deleteBuffer(handle, this.gl.ELEMENT_ARRAY_BUFFER);
  }
  _deleteBuffer(handle, target) {
    const R = this.buffers.get(handle);
    if (!R) {
      return false;
    }
    if (R.target !== target) {
      throw new TypeError("Buffer target does not match delete operation");
    }
    const GL = this.gl;
    this.invalidateVertexLayout();
    if (this.state === "ready" && this.vertexArray && !GL.isContextLost()) {
      const PREVIOUS_VERTEX_ARRAY = GL.getParameter(GL.VERTEX_ARRAY_BINDING);
      try {
        GL.bindVertexArray(this.vertexArray);
        GL.deleteBuffer(R.gpu);
      } finally {
        GL.bindVertexArray(PREVIOUS_VERTEX_ARRAY);
      }
    } else {
      GL.deleteBuffer(R.gpu);
    }
    this.buffers.delete(handle);
    this.stats.gpuBufferBytes -= R.capacity;
    this.stats.bufferCount = this.buffers.size;
    return true;
  }
  _source(source, format, premultiplied, raw = false) {
    if (source === this.canvas) {
      throw new TypeError("Use copyFrameToTexture for GPU frame composition, not canvas upload");
    }
    if (typeof premultiplied !== "boolean") {
      throw new TypeError("premultiplied must be boolean");
    }
    if (Object.prototype.toString.call(source) === "[object ImageBitmap]") {
      throw new TypeError("ImageBitmap alpha mode is not inspectable");
    }
    const WIDTH = source?.naturalWidth ?? source?.width, HEIGHT = source?.naturalHeight ?? source?.height;
    Device.integer(WIDTH, "texture width", 1, this.maxTextureSize);
    Device.integer(HEIGHT, "texture height", 1, this.maxTextureSize);
    if (format !== "rgba" && format !== "luminance") {
      throw new TypeError("texture format must be rgba or luminance");
    }
    if (raw && (premultiplied || !(source.data instanceof Uint8Array || source.data instanceof Uint8ClampedArray))) {
      throw new TypeError("Data and sRGB arrays require raw RGBA byte planes without alpha premultiplication");
    }
    let retained = source;
    if (source.data !== void 0) {
      const DATA = source.data, COMPONENTS = format === "rgba" ? 4 : 1;
      if (DATA !== null && (!(DATA instanceof Uint8Array || DATA instanceof Uint8ClampedArray) || DATA.length !== WIDTH * HEIGHT * COMPONENTS)) {
        throw new TypeError("Texture byte count does not match dimensions/format");
      }
      retained = DATA === null ? null : new Uint8Array(DATA);
      if (retained && format === "rgba" && !premultiplied && !raw) {
        for (let i = 0; i < retained.length; i += 4) {
          const ALPHA = retained[i + 3] / 255;
          retained[i] = Math.round(retained[i] * ALPHA);
          retained[i + 1] = Math.round(retained[i + 1] * ALPHA);
          retained[i + 2] = Math.round(retained[i + 2] * ALPHA);
        }
      }
    } else if (format !== "rgba" || premultiplied) {
      throw new TypeError("DOM sources require rgba and premultiplied:false");
    } else if (this.retainImagePixels) {
      retained = this._snapshotImage(source, WIDTH, HEIGHT);
    }
    return {
      source: retained,
      width: WIDTH,
      height: HEIGHT,
      format,
      premultiplied
    };
  }
  /** Capture pixels on the asset upload path, never from the device's framebuffer. */
  _snapshotImage(source, width, height) {
    const DOC = this.canvas.ownerDocument;
    if (!DOC?.createElement) {
      throw new Error("Image snapshots require canvas.ownerDocument");
    }
    const COPY = DOC.createElement("canvas");
    COPY.width = width;
    COPY.height = height;
    try {
      const CONTEXT = COPY.getContext("2d", { willReadFrequently: true });
      if (!CONTEXT) {
        throw new Error("Image snapshot Canvas2D unavailable");
      }
      CONTEXT.drawImage(source, 0, 0, width, height);
      const PIXELS = CONTEXT.getImageData(0, 0, width, height).data;
      const BYTES = new Uint8Array(PIXELS.buffer, PIXELS.byteOffset, PIXELS.byteLength);
      for (let i = 0; i < BYTES.length; i += 4) {
        const ALPHA = BYTES[i + 3] / 255;
        BYTES[i] = Math.round(BYTES[i] * ALPHA);
        BYTES[i + 1] = Math.round(BYTES[i + 1] * ALPHA);
        BYTES[i + 2] = Math.round(BYTES[i + 2] * ALPHA);
      }
      return BYTES;
    } finally {
      COPY.width = COPY.height = 0;
    }
  }
  /** Keep only unaffected pixels of a superseded patch; retained regions never overlap. */
  _subtractRegion(previous, next) {
    if (!Device.overlaps(previous, next)) {
      return [previous];
    }
    const LEFT = Math.max(previous.x, next.x), TOP = Math.max(previous.y, next.y), RIGHT = Math.min(previous.x + previous.width, next.x + next.width), BOTTOM = Math.min(previous.y + previous.height, next.y + next.height), X_END = previous.x + previous.width, Y_END = previous.y + previous.height;
    const PIECES = [
      [previous.x, previous.y, previous.width, TOP - previous.y],
      [previous.x, BOTTOM, previous.width, Y_END - BOTTOM],
      [previous.x, TOP, LEFT - previous.x, BOTTOM - TOP],
      [RIGHT, TOP, X_END - RIGHT, BOTTOM - TOP]
    ].filter(([, , width, height]) => width > 0 && height > 0);
    if (!PIECES.length) {
      return [];
    }
    const PIXELS = previous.source instanceof Uint8Array ? previous.source : this._snapshotImage(previous.source, previous.width, previous.height);
    return PIECES.map(([x, y, width, height]) => {
      const SOURCE = new Uint8Array(width * height * 4);
      for (let row = 0; row < height; row++) {
        const START = ((y - previous.y + row) * previous.width + x - previous.x) * 4;
        SOURCE.set(PIXELS.subarray(START, START + width * 4), row * width * 4);
      }
      return { x, y, width, height, source: SOURCE };
    });
  }
  _texture(record) {
    const GL = this.gl;
    record.gpu = GL.createTexture();
    if (!record.gpu) {
      throw new Error("Texture allocation failed");
    }
    try {
      this._bindTexture(0, record);
      this.boundTextureCount = Math.max(1, this.boundTextureCount);
      this._resetUnpackState();
      if (record.target === "array") {
        const INTERNAL = record.contentKind === "srgb" ? GL.SRGB8_ALPHA8 : GL.RGBA8;
        GL.texStorage3D(GL.TEXTURE_2D_ARRAY, 1, INTERNAL, record.width, record.height, record.layers);
        for (let layer = 0; layer < record.layers; layer++) {
          this._uploadLayer(record, layer);
        }
      } else {
        const PIXELS = record.source === null || record.source instanceof Uint8Array || record.source instanceof Float32Array, FORMAT = record.copyFormat === "rgb" ? GL.RGB : record.format === "luminance" ? GL.LUMINANCE : GL.RGBA, INTERNAL = record.copyFormat === "rgb" ? GL.RGB8 : record.format === "rgba32f" ? GL.RGBA32F : record.format === "rgba16f" ? GL.RGBA16F : record.format === "rgba" ? GL.RGBA8 : GL.LUMINANCE, TYPE = record.format === "rgba32f" ? GL.FLOAT : record.format === "rgba16f" ? GL.HALF_FLOAT : GL.UNSIGNED_BYTE;
        GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !PIXELS);
        if (PIXELS) {
          GL.texImage2D(
            GL.TEXTURE_2D,
            0,
            INTERNAL,
            record.width,
            record.height,
            0,
            FORMAT,
            TYPE,
            record.source
          );
        } else {
          GL.texImage2D(GL.TEXTURE_2D, 0, INTERNAL, FORMAT, TYPE, record.source);
        }
      }
      this._filter(record.filter, record);
      GL.texParameteri(this._glTarget(record), GL.TEXTURE_WRAP_S, GL.CLAMP_TO_EDGE);
      GL.texParameteri(this._glTarget(record), GL.TEXTURE_WRAP_T, GL.CLAMP_TO_EDGE);
      const ERROR = GL.getError();
      if (ERROR !== GL.NO_ERROR) {
        throw new Error(`Texture upload error ${ERROR}`);
      }
      this.stats.textureUploads++;
      this.stats.textureBytes += this._textureBytes(record);
      if (record.kind === "image" && record.source !== null) {
        this.stats.imageTexUploadCount++;
        this.stats.imageTexUploadBytes += this._textureBytes(record);
      }
    } catch (error) {
      GL.deleteTexture(record.gpu);
      record.gpu = null;
      throw error;
    }
  }
  /** WebGL binding point of a texture record; the record's target is the only place that decides it. */
  _glTarget(record) {
    return record.target === "array" ? this.gl.TEXTURE_2D_ARRAY : this.gl.TEXTURE_2D;
  }
  /** Binds a record to a texture unit; leaves that unit active. */
  _bindTexture(unit, record) {
    const GL = this.gl;
    GL.activeTexture(GL.TEXTURE0 + unit);
    GL.bindTexture(this._glTarget(record), record.gpu);
    if (record.target === "array") {
      this.arrayTextureUnits.add(unit);
    }
  }
  /** Pixel-unpack state every CPU upload assumes; premultiply is set per upload. */
  _resetUnpackState() {
    const GL = this.gl;
    GL.bindBuffer(GL.PIXEL_UNPACK_BUFFER, null);
    GL.pixelStorei(GL.UNPACK_ALIGNMENT, 1);
    GL.pixelStorei(GL.UNPACK_ROW_LENGTH, 0);
    GL.pixelStorei(GL.UNPACK_SKIP_PIXELS, 0);
    GL.pixelStorei(GL.UNPACK_SKIP_ROWS, 0);
    GL.pixelStorei(GL.UNPACK_FLIP_Y_WEBGL, false);
    GL.pixelStorei(GL.UNPACK_COLORSPACE_CONVERSION_WEBGL, GL.NONE);
  }
  /** Clears the 2D binding point, and the array binding point only if this device bound an array to the unit. */
  _unbindTextureUnit(unit) {
    const GL = this.gl;
    GL.activeTexture(GL.TEXTURE0 + unit);
    GL.bindTexture(GL.TEXTURE_2D, null);
    if (this.arrayTextureUnits.delete(unit)) {
      GL.bindTexture(GL.TEXTURE_2D_ARRAY, null);
    }
  }
  /** Uploads one retained layer of the array bound to the active unit; empty layers stay transparent. */
  _uploadLayer(record, layer) {
    const GL = this.gl, LAYER = record.layerSources[layer];
    if (LAYER !== null) {
      GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !(LAYER.source instanceof Uint8Array));
      GL.texSubImage3D(
        GL.TEXTURE_2D_ARRAY,
        0,
        0,
        0,
        layer,
        record.width,
        record.height,
        1,
        GL.RGBA,
        GL.UNSIGNED_BYTE,
        LAYER.source
      );
      this.stats.textureUploads++;
      this.stats.textureBytes += record.width * record.height * 4;
      this.stats.imageTexUploadCount++;
      this.stats.imageTexUploadBytes += record.width * record.height * 4;
    }
    for (const REGION of record.layerRegions[layer]) {
      this._uploadRegion(layer, REGION);
    }
  }
  /** Uploads one retained rectangle of the array bound to the active unit. */
  _uploadRegion(layer, region) {
    const GL = this.gl;
    GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !(region.source instanceof Uint8Array));
    GL.texSubImage3D(
      GL.TEXTURE_2D_ARRAY,
      0,
      region.x,
      region.y,
      layer,
      region.width,
      region.height,
      1,
      GL.RGBA,
      GL.UNSIGNED_BYTE,
      region.source
    );
    this.stats.textureUploads++;
    this.stats.textureBytes += region.width * region.height * 4;
    this.stats.imageTexUploadCount++;
    this.stats.imageTexUploadBytes += region.width * region.height * 4;
  }
  _textureBytes(record) {
    return record.width * record.height * (record.layers ?? 1) * (record.copyFormat === "rgb" ? 3 : record.format === "rgba32f" ? 16 : record.format === "rgba16f" ? 8 : record.format === "rgba" ? 4 : 1);
  }
  _filter(filter, record) {
    if (filter !== "nearest" && filter !== "linear") {
      throw new TypeError("filter must be nearest or linear");
    }
    const GL = this.gl, TARGET = this._glTarget(record), VALUE = filter === "nearest" ? GL.NEAREST : GL.LINEAR;
    GL.texParameteri(TARGET, GL.TEXTURE_MIN_FILTER, VALUE);
    GL.texParameteri(TARGET, GL.TEXTURE_MAG_FILTER, VALUE);
  }
  _renderTarget(record) {
    const GL = this.gl, PREVIOUS = GL.getParameter(GL.FRAMEBUFFER_BINDING), PREVIOUS_RENDERBUFFER = GL.getParameter(GL.RENDERBUFFER_BINDING), FRAMEBUFFER_LOCAL = GL.createFramebuffer();
    let stencilBuffer = null;
    let depthBuffer = null;
    if (!FRAMEBUFFER_LOCAL) {
      throw new Error("Render target framebuffer allocation failed");
    }
    try {
      GL.bindFramebuffer(GL.FRAMEBUFFER, FRAMEBUFFER_LOCAL);
      if (record.arrayRecord) {
        GL.framebufferTextureLayer(
          GL.FRAMEBUFFER,
          GL.COLOR_ATTACHMENT0,
          record.arrayRecord.gpu,
          0,
          record.layer
        );
      } else {
        GL.framebufferTexture2D(GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, record.gpu, 0);
      }
      if (record.depth) {
        depthBuffer = GL.createRenderbuffer();
        if (!depthBuffer) {
          throw new Error("Render target depth allocation failed");
        }
        GL.bindRenderbuffer(GL.RENDERBUFFER, depthBuffer);
        GL.renderbufferStorage(
          GL.RENDERBUFFER,
          record.stencil ? GL.DEPTH24_STENCIL8 : GL.DEPTH_COMPONENT24,
          record.width,
          record.height
        );
        GL.framebufferRenderbuffer(
          GL.FRAMEBUFFER,
          record.stencil ? GL.DEPTH_STENCIL_ATTACHMENT : GL.DEPTH_ATTACHMENT,
          GL.RENDERBUFFER,
          depthBuffer
        );
      } else if (record.stencil) {
        stencilBuffer = GL.createRenderbuffer();
        if (!stencilBuffer) {
          throw new Error("Render target stencil allocation failed");
        }
        GL.bindRenderbuffer(GL.RENDERBUFFER, stencilBuffer);
        GL.renderbufferStorage(GL.RENDERBUFFER, GL.STENCIL_INDEX8, record.width, record.height);
        GL.framebufferRenderbuffer(GL.FRAMEBUFFER, GL.STENCIL_ATTACHMENT, GL.RENDERBUFFER, stencilBuffer);
      }
      const STATUS = GL.checkFramebufferStatus(GL.FRAMEBUFFER);
      if (STATUS !== GL.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Render target framebuffer incomplete: ${STATUS}`);
      }
      record.framebuffer = FRAMEBUFFER_LOCAL;
      record.stencilBuffer = stencilBuffer;
      record.depthBuffer = depthBuffer;
    } catch (error) {
      GL.deleteFramebuffer(FRAMEBUFFER_LOCAL);
      if (stencilBuffer) {
        GL.deleteRenderbuffer(stencilBuffer);
      }
      if (depthBuffer) {
        GL.deleteRenderbuffer(depthBuffer);
      }
      throw error;
    } finally {
      GL.bindFramebuffer(GL.FRAMEBUFFER, PREVIOUS);
      GL.bindRenderbuffer(GL.RENDERBUFFER, PREVIOUS_RENDERBUFFER);
    }
  }
  _renderTargetBytes(record) {
    return this._textureBytes(record) + record.width * record.height * (record.depth ? 4 : record.stencil ? 1 : 0);
  }
  /** Creates a reusable RGBA texture/FBO pair; the handle is also a draw texture. */
  createRenderTarget(width, height, { format = "rgba", filter, stencil = false, depth = false } = {}) {
    this._ready();
    Device.integer(width, "render target width", 1, this.maxTextureSize);
    Device.integer(height, "render target height", 1, this.maxTextureSize);
    filter = filter ?? (format === "rgba32f" ? "nearest" : "linear");
    if (filter !== "nearest" && filter !== "linear") {
      throw new TypeError("filter must be nearest or linear");
    }
    if (typeof stencil !== "boolean") {
      throw new TypeError("stencil must be boolean");
    }
    if (typeof depth !== "boolean") {
      throw new TypeError("depth must be boolean");
    }
    if (stencil && !this.stencilAvailable) {
      throw new Error("Context has no stencil buffer");
    }
    if (format !== "rgba" && format !== "rgba16f" && format !== "rgba32f") {
      throw new TypeError("render target format must be rgba, rgba16f or rgba32f");
    }
    if (format === "rgba16f" && !this.halfFloatRenderTargetsSupported) {
      throw new Error("RGBA16F render targets require a half-float color buffer extension");
    }
    if (format === "rgba32f" && !this.floatRenderTargetsSupported) {
      throw new Error("EXT_color_buffer_float required for RGBA32F render targets");
    }
    const RECORD = {
      kind: "renderTarget",
      width,
      height,
      format,
      premultiplied: true,
      source: null,
      filter,
      stencil,
      depth,
      gpu: null,
      framebuffer: null,
      stencilBuffer: null,
      depthBuffer: null,
      available: true
    };
    this._texture(RECORD);
    try {
      this._renderTarget(RECORD);
    } catch (error) {
      this.gl.deleteTexture(RECORD.gpu);
      RECORD.gpu = null;
      throw error;
    }
    const HANDLE = Object.freeze({
      width,
      height,
      stencil,
      ...depth ? { depth: true } : {}
    });
    this.textures.set(HANDLE, RECORD);
    this.renderTargets.set(HANDLE, RECORD);
    this.stats.textureCount = this.textures.size;
    this.stats.renderTargetCount = this.renderTargets.size;
    this.stats.gpuTextureBytes += this._textureBytes(RECORD);
    this.stats.gpuRenderTargetBytes += this._renderTargetBytes(RECORD);
    return HANDLE;
  }
  /**
   * Renders into one layer of a texture array. The handle works with bind/unbindRenderTarget but is not a draw
   * texture: draw the array and select the layer. Contents are empty after context restoration, so the producer
   * repaints them. The array stays owned by the caller and must outlive the target.
   */
  createTextureLayerTarget(array, layer) {
    this._ready();
    const ARRAY = this._handle(this.textures, array, "texture array");
    if (ARRAY.target !== "array") {
      throw new TypeError("A texture array is required");
    }
    if (ARRAY.contentKind !== "image") {
      throw new TypeError("Only image arrays support render target layers");
    }
    Device.integer(layer, "layer", 0, ARRAY.layers - 1);
    const RECORD = {
      kind: "renderTarget",
      arrayRecord: ARRAY,
      layer,
      width: ARRAY.width,
      height: ARRAY.height,
      format: "rgba",
      premultiplied: true,
      stencil: false,
      framebuffer: null,
      stencilBuffer: null,
      available: true
    };
    this._renderTarget(RECORD);
    const HANDLE = Object.freeze({ width: ARRAY.width, height: ARRAY.height, layer });
    this.renderTargets.set(HANDLE, RECORD);
    this.stats.renderTargetCount = this.renderTargets.size;
    return HANDLE;
  }
  /**
   * Copies `source` into the rectangle (x, y, width, height) of `target`, measured from the target's bottom-left,
   * with linear filtering when the sizes differ. A 2:1 copy averages exactly each 2x2 texel footprint.
   */
  blitRenderTarget(source, target, { x = 0, y = 0, width = target.width, height = target.height } = {}) {
    this._ready();
    if (!this.active) {
      throw new Error("beginFrame required");
    }
    const FROM = this._handle(this.renderTargets, source, "render target"), TO = this._handle(this.renderTargets, target, "render target");
    Device.integer(x, "blit x", 0, TO.width - 1);
    Device.integer(y, "blit y", 0, TO.height - 1);
    Device.integer(width, "blit width", 1, TO.width - x);
    Device.integer(height, "blit height", 1, TO.height - y);
    if (!FROM.available || !TO.available || FROM === TO) {
      throw new Error("Blit needs two distinct available render targets");
    }
    const GL = this.gl, PREVIOUS = GL.getParameter(GL.FRAMEBUFFER_BINDING);
    GL.bindFramebuffer(GL.READ_FRAMEBUFFER, FROM.framebuffer);
    GL.bindFramebuffer(GL.DRAW_FRAMEBUFFER, TO.framebuffer);
    GL.blitFramebuffer(
      0,
      0,
      FROM.width,
      FROM.height,
      x,
      y,
      x + width,
      y + height,
      GL.COLOR_BUFFER_BIT,
      width === FROM.width && height === FROM.height ? GL.NEAREST : GL.LINEAR
    );
    GL.bindFramebuffer(GL.FRAMEBUFFER, PREVIOUS);
  }
  /** Float targets can become unavailable after restore while ordinary rendering stays ready. */
  isRenderTargetAvailable(handle) {
    const R = this._handle(this.renderTargets, handle, "render target");
    return this.state === "ready" && R.available === true;
  }
  /** Binds a target inside an active frame. Bindings may nest and must unwind in LIFO order. */
  bindRenderTarget(handle) {
    this._ready();
    if (!this.active) {
      throw new Error("beginFrame required");
    }
    const RECORD = this._handle(this.renderTargets, handle, "render target");
    if (!RECORD.available) {
      throw new Error("Render target is unavailable after context restoration");
    }
    if (this.activeRenderTarget === handle || this.renderTargetStack.some((entry) => entry.handle === handle)) {
      throw new Error("Render target is already bound");
    }
    const GL = this.gl;
    this.renderTargetStack.push({
      handle: this.activeRenderTarget,
      framebuffer: GL.getParameter(GL.FRAMEBUFFER_BINDING),
      viewport: GL.getParameter(GL.VIEWPORT)
    });
    GL.bindFramebuffer(GL.FRAMEBUFFER, RECORD.framebuffer);
    GL.viewport(0, 0, RECORD.width, RECORD.height);
    this.activeRenderTarget = handle;
    return handle;
  }
  /** Completes the target pass and restores the previous framebuffer and viewport. */
  unbindRenderTarget(handle) {
    this._ready();
    if (!this.active) {
      throw new Error("beginFrame required");
    }
    if (!this.renderTargetStack.length) {
      throw new Error("No render target is bound");
    }
    if (handle !== void 0 && handle !== this.activeRenderTarget) {
      throw new Error("Render targets must be unbound in LIFO order");
    }
    const PREVIOUS = this.renderTargetStack.pop(), GL = this.gl;
    GL.bindFramebuffer(GL.FRAMEBUFFER, PREVIOUS.framebuffer);
    GL.viewport(...PREVIOUS.viewport);
    this.activeRenderTarget = PREVIOUS.handle;
    return this.activeRenderTarget;
  }
  deleteRenderTarget(handle) {
    const RECORD = this.renderTargets.get(handle);
    if (!RECORD) {
      return false;
    }
    if (this.renderTargetStack.some((entry) => entry.handle === handle) || this.activeRenderTarget === handle) {
      throw new Error("Cannot delete a bound render target");
    }
    this.gl.deleteFramebuffer(RECORD.framebuffer);
    if (RECORD.arrayRecord) {
      this.renderTargets.delete(handle);
      this.stats.renderTargetCount = this.renderTargets.size;
      return true;
    }
    if (RECORD.stencilBuffer) {
      this.gl.deleteRenderbuffer(RECORD.stencilBuffer);
    }
    if (RECORD.depthBuffer) {
      this.gl.deleteRenderbuffer(RECORD.depthBuffer);
    }
    this.gl.deleteTexture(RECORD.gpu);
    this.renderTargets.delete(handle);
    this.textures.delete(handle);
    this.stats.textureCount = this.textures.size;
    this.stats.renderTargetCount = this.renderTargets.size;
    this.stats.gpuTextureBytes -= this._textureBytes(RECORD);
    this.stats.gpuRenderTargetBytes -= this._renderTargetBytes(RECORD);
    return true;
  }
  createTexture(source, { format = "rgba", premultiplied = false, filter = "linear" } = {}) {
    this._ready();
    if (filter !== "nearest" && filter !== "linear") {
      throw new TypeError("Invalid filter");
    }
    const RECORD = {
      ...this._source(source, format, premultiplied),
      kind: "image",
      filter,
      gpu: null
    };
    this._texture(RECORD);
    const HANDLE = Object.freeze({
      width: RECORD.width,
      height: RECORD.height
    });
    this.textures.set(HANDLE, RECORD);
    this.stats.textureCount = this.textures.size;
    this.stats.gpuTextureBytes += this._textureBytes(RECORD);
    return HANDLE;
  }
  /**
   * One TEXTURE_2D_ARRAY of equally sized RGBA layers, bound as a single sampler2DArray. Every layer is allocated
   * up front, so memory is width * height * 4 * layers regardless of how much of each layer an atlas fills;
   * unused layers and unused layer area stay transparent.
   */
  createTextureArray(width, height, layers, { filter = "linear", contentKind = "image" } = {}) {
    this._ready();
    Device.integer(width, "texture array width", 1, this.maxTextureSize);
    Device.integer(height, "texture array height", 1, this.maxTextureSize);
    Device.integer(layers, "texture array layers", 1, this.maxArrayTextureLayers);
    if (contentKind !== "image" && contentKind !== "data" && contentKind !== "srgb") {
      throw new TypeError("Texture array contentKind must be image, data or srgb");
    }
    if (filter !== "nearest" && filter !== "linear") {
      throw new TypeError("Invalid filter");
    }
    const RECORD = {
      kind: "imageArray",
      contentKind,
      target: "array",
      width,
      height,
      layers,
      layerSources: new Array(layers).fill(null),
      layerRegions: Array.from({ length: layers }, () => []),
      format: "rgba",
      premultiplied: contentKind === "image",
      source: null,
      filter,
      gpu: null
    };
    this._texture(RECORD);
    const HANDLE = Object.freeze({ width, height, layers });
    this.textures.set(HANDLE, RECORD);
    this.stats.textureCount = this.textures.size;
    this.stats.gpuTextureBytes += this._textureBytes(RECORD);
    return HANDLE;
  }
  /** Replaces one whole layer; the source must have the array's width and height. */
  updateTextureLayer(handle, layer, source, { premultiplied = false } = {}) {
    this._ready();
    const R = this._handle(this.textures, handle, "texture array");
    if (R.target !== "array") {
      throw new TypeError("A texture array is required");
    }
    Device.integer(layer, "layer", 0, R.layers - 1);
    const NEXT = this._source(source, "rgba", premultiplied, R.contentKind !== "image");
    if (NEXT.width !== R.width || NEXT.height !== R.height || NEXT.source === null) {
      throw new RangeError("Layer source must supply every pixel at the array width and height");
    }
    const PREVIOUS = R.layerSources[layer], PREVIOUS_REGIONS = R.layerRegions[layer];
    R.layerSources[layer] = NEXT;
    R.layerRegions[layer] = [];
    try {
      this._bindTexture(0, R);
      this.boundTextureCount = Math.max(1, this.boundTextureCount);
      this._resetUnpackState();
      this._uploadLayer(R, layer);
      if (this.checkGLErrors) {
        const ERROR = this.gl.getError();
        if (ERROR !== this.gl.NO_ERROR) {
          throw new Error(`Texture layer upload error ${ERROR}`);
        }
      }
    } catch (error) {
      R.layerSources[layer] = PREVIOUS;
      R.layerRegions[layer] = PREVIOUS_REGIONS;
      throw error;
    }
  }
  /**
   * Writes a rectangle inside one layer without touching the rest, so many small images (glyph pages, gradient
   * ramps, a 1x1 white texel) share a layer. The source is retained and replayed after context restoration; a
   * rectangle replaces only the pixels it covers.
   */
  updateTextureRegion(handle, layer, x, y, source, { premultiplied = false } = {}) {
    this._ready();
    const R = this._handle(this.textures, handle, "texture array");
    if (R.target !== "array") {
      throw new TypeError("A texture array is required");
    }
    Device.integer(layer, "layer", 0, R.layers - 1);
    Device.integer(x, "region x", 0, R.width - 1);
    Device.integer(y, "region y", 0, R.height - 1);
    const NEXT = this._source(source, "rgba", premultiplied, R.contentKind !== "image");
    if (NEXT.source === null || x + NEXT.width > R.width || y + NEXT.height > R.height) {
      throw new RangeError("Region must be fully supplied and inside the layer");
    }
    const REGION = { x, y, width: NEXT.width, height: NEXT.height, source: NEXT.source }, PREVIOUS = R.layerRegions[layer];
    R.layerRegions[layer] = [...PREVIOUS.flatMap((r) => this._subtractRegion(r, REGION)), REGION];
    try {
      this._bindTexture(0, R);
      this.boundTextureCount = Math.max(1, this.boundTextureCount);
      this._resetUnpackState();
      this._uploadRegion(layer, REGION);
      if (this.checkGLErrors) {
        const ERROR = this.gl.getError();
        if (ERROR !== this.gl.NO_ERROR) {
          throw new Error(`Texture region upload error ${ERROR}`);
        }
      }
    } catch (error) {
      R.layerRegions[layer] = PREVIOUS;
      throw error;
    }
  }
  /** Forgets a retained rectangle and makes its pixels transparent so a later owner starts clean. */
  clearTextureRegion(handle, layer, x, y, width, height) {
    this._ready();
    const R = this._handle(this.textures, handle, "texture array");
    if (R.target !== "array") {
      throw new TypeError("A texture array is required");
    }
    Device.integer(layer, "layer", 0, R.layers - 1);
    Device.integer(width, "region width", 1, R.width);
    Device.integer(height, "region height", 1, R.height);
    const IMAGE_UPLOADS = this.stats.imageTexUploadCount, IMAGE_BYTES = this.stats.imageTexUploadBytes;
    this.updateTextureRegion(
      handle,
      layer,
      x,
      y,
      { width, height, data: new Uint8Array(width * height * 4) },
      { premultiplied: R.contentKind === "image" }
    );
    this.stats.imageTexUploadCount = IMAGE_UPLOADS;
    this.stats.imageTexUploadBytes = IMAGE_BYTES;
    this.stats.regionClears++;
    if (R.layerSources[layer] === null) {
      R.layerRegions[layer] = R.layerRegions[layer].filter(
        (r) => !(r.x === x && r.y === y && r.width === width && r.height === height)
      );
    }
  }
  /**
   * A renderer that queues draws registers its flush here, so a shared GPU resource that is about to change
   * (pose rows, data textures) first submits everything already queued against its old contents.
   * Returns the function that unregisters it.
   */
  registerBatcher(flush) {
    if (typeof flush !== "function") {
      throw new TypeError("A flush function is required");
    }
    this.batchers.add(flush);
    return () => this.batchers.delete(flush);
  }
  flushBatchers(reason) {
    for (const FLUSH of this.batchers) {
      FLUSH(reason);
    }
  }
  /**
   * The device's shared image atlas (SSOT): vector fills, gradients and glyphs allocate regions here, so every
   * vector draw samples one TEXTURE_2D_ARRAY. Created on first use from the `textureAtlas` device option.
   */
  get textureAtlas() {
    this._ready();
    this._textureAtlas ??= new TextureAtlasArray(this, this.textureAtlasOptions);
    return this._textureAtlas;
  }
  /** Called by the atlas when it is disposed: deletes its array and lets the next user create a fresh atlas. */
  textureAtlasDisposed(atlas) {
    if (this._textureAtlas === atlas) {
      this._textureAtlas = null;
    }
    if (this.state === "ready" && this.textures.has(atlas.texture)) {
      this.deleteTexture(atlas.texture);
    }
  }
  isTextureArray(handle, contentKind = null) {
    const RECORD = this._handle(this.textures, handle, "texture");
    return RECORD.target === "array" && (contentKind === null || RECORD.contentKind === contentKind);
  }
  /** Retained RGBA32F pixels; usable for sampling without float render-target support. */
  createDataTexture(width, height, { data = null } = {}) {
    this._ready();
    Device.integer(width, "data texture width", 1, this.maxTextureSize);
    Device.integer(height, "data texture height", 1, this.maxTextureSize);
    if (data !== null && (!(data instanceof Float32Array) || data.length !== width * height * 4)) {
      throw new TypeError("RGBA32F data must match the texture dimensions");
    }
    const RECORD = {
      kind: "numeric",
      width,
      height,
      format: "rgba32f",
      premultiplied: false,
      source: data === null ? new Float32Array(width * height * 4) : new Float32Array(data),
      filter: "nearest",
      gpu: null
    };
    this._texture(RECORD);
    const HANDLE = Object.freeze({ width, height });
    this.textures.set(HANDLE, RECORD);
    this.stats.textureCount = this.textures.size;
    this.stats.gpuTextureBytes += this._textureBytes(RECORD);
    return HANDLE;
  }
  /** Updates a packed subregion and retains the full pixel plane for context restoration. */
  updateDataTexture(handle, data, { x = 0, y = 0, width = handle.width, height = handle.height } = {}) {
    this._ready();
    const R = this._handle(this.textures, handle, "data texture");
    if (R.format !== "rgba32f" || this.renderTargets.has(handle)) {
      throw new TypeError("A CPU-owned RGBA32F data texture is required");
    }
    Device.integer(x, "x");
    Device.integer(y, "y");
    Device.integer(width, "width", 1);
    Device.integer(height, "height", 1);
    if (x + width > R.width || y + height > R.height) {
      throw new RangeError("Data texture region outside bounds");
    }
    if (!(data instanceof Float32Array) || data.length !== width * height * 4) {
      throw new TypeError("RGBA32F region data must match dimensions");
    }
    const GL = this.gl;
    this._bindTexture(0, R);
    this.boundTextureCount = Math.max(1, this.boundTextureCount);
    this._resetUnpackState();
    GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    GL.texSubImage2D(GL.TEXTURE_2D, 0, x, y, width, height, GL.RGBA, GL.FLOAT, data);
    if (this.checkGLErrors) {
      const ERROR = GL.getError();
      if (ERROR !== GL.NO_ERROR) {
        throw new Error(`Data texture update error ${ERROR}`);
      }
    }
    for (let row = 0; row < height; row++) {
      R.source.set(data.subarray(row * width * 4, (row + 1) * width * 4), ((y + row) * R.width + x) * 4);
    }
    this.stats.textureUploads++;
    this.stats.textureBytes += data.byteLength;
  }
  /** Full source remains restoration authority; region describes only bytes changed since prior upload. */
  updateTexture(handle, source, { x = 0, y = 0, width = handle.width, height = handle.height } = {}) {
    this._ready();
    const R = this._handle(this.textures, handle, "texture");
    if (this.renderTargets.has(handle)) {
      throw new Error("Render targets cannot be updated from CPU pixels");
    }
    if (R.format === "rgba32f") {
      throw new TypeError("Use updateDataTexture for RGBA32F pixels");
    }
    if (R.target === "array") {
      throw new TypeError("Use updateTextureLayer for texture arrays");
    }
    Device.integer(x, "x");
    Device.integer(y, "y");
    Device.integer(width, "width", 1);
    Device.integer(height, "height", 1);
    if (x + width > R.width || y + height > R.height) {
      throw new RangeError("Texture region outside bounds");
    }
    const NEXT = this._source(source, R.format, R.premultiplied);
    if (NEXT.width !== R.width || NEXT.height !== R.height || NEXT.source === null) {
      throw new RangeError("Update requires matching full source");
    }
    if (R.copyFormat) {
      const REPLACEMENT = { ...NEXT, kind: R.kind, filter: R.filter, gpu: null };
      this._texture(REPLACEMENT);
      this.gl.deleteTexture(R.gpu);
      this.stats.gpuTextureBytes += this._textureBytes(REPLACEMENT) - this._textureBytes(R);
      Object.assign(R, REPLACEMENT);
      delete R.copyFormat;
      return;
    }
    const GL = this.gl, FORMAT = R.format === "rgba" ? GL.RGBA : GL.LUMINANCE;
    let pixels = NEXT.source;
    if (pixels instanceof Uint8Array) {
      const COMPONENTS = R.format === "rgba" ? 4 : 1;
      if (x || y || width !== R.width || height !== R.height) {
        const NEEDED = width * height * COMPONENTS;
        if (!this.regionBytes || this.regionBytes.length !== NEEDED) {
          this.regionBytes = new Uint8Array(NEEDED);
        }
        for (let row = 0; row < height; row++) {
          const START = ((y + row) * R.width + x) * COMPONENTS;
          this.regionBytes.set(pixels.subarray(START, START + width * COMPONENTS), row * width * COMPONENTS);
        }
        pixels = this.regionBytes;
      }
      GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    } else {
      if (x || y || width !== R.width || height !== R.height) {
        if (!this.regionCanvas) {
          const DOC = this.canvas.ownerDocument;
          if (!DOC?.createElement) {
            throw new Error("DOM region uploads require canvas.ownerDocument");
          }
          this.regionCanvas = DOC.createElement("canvas");
          this.regionContext = this.regionCanvas.getContext("2d");
          if (!this.regionContext) {
            throw new Error("Asset-region Canvas2D unavailable");
          }
        }
        const C = this.regionCanvas, Q = this.regionContext;
        if (C.width !== width || C.height !== height) {
          C.width = width;
          C.height = height;
        } else {
          Q.clearRect(0, 0, width, height);
        }
        Q.drawImage(NEXT.source, x, y, width, height, 0, 0, width, height);
        pixels = C;
      }
      GL.pixelStorei(GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }
    this._bindTexture(0, R);
    GL.bindBuffer(GL.PIXEL_UNPACK_BUFFER, null);
    this.boundTextureCount = Math.max(1, this.boundTextureCount);
    GL.pixelStorei(GL.UNPACK_ALIGNMENT, 1);
    if (pixels instanceof Uint8Array) {
      GL.texSubImage2D(GL.TEXTURE_2D, 0, x, y, width, height, FORMAT, GL.UNSIGNED_BYTE, pixels);
    } else {
      GL.texSubImage2D(GL.TEXTURE_2D, 0, x, y, FORMAT, GL.UNSIGNED_BYTE, pixels);
    }
    if (this.checkGLErrors) {
      const ERROR = GL.getError();
      if (ERROR !== GL.NO_ERROR) {
        throw new Error(`Texture update error ${ERROR}`);
      }
    }
    R.source = NEXT.source;
    this.stats.textureUploads++;
    this.stats.textureBytes += width * height * (R.format === "rgba" ? 4 : 1);
    if (R.kind === "image") {
      this.stats.imageTexUploadCount++;
      this.stats.imageTexUploadBytes += width * height * (R.format === "rgba" ? 4 : 1);
    }
  }
  /** Copies the resolved framebuffer on-GPU. Recopy after restore; pixels are not CPU-retained. */
  copyFrameToTexture(handle, { x = 0, y = 0 } = {}) {
    this._ready();
    const R = this._handle(this.textures, handle, "texture");
    if (this.renderTargets.has(handle)) {
      throw new Error("Render targets cannot be copied from the default framebuffer");
    }
    if (R.target === "array") {
      throw new TypeError("Texture arrays cannot receive a framebuffer copy");
    }
    Device.integer(x, "x");
    Device.integer(y, "y");
    if (R.format !== "rgba" || x + R.width > this.canvas.width || y + R.height > this.canvas.height) {
      throw new RangeError("Framebuffer copy outside bounds");
    }
    const GL = this.gl;
    this._bindTexture(0, R);
    this.boundTextureCount = Math.max(1, this.boundTextureCount);
    let allocated = false;
    if (!GL.getContextAttributes().alpha && R.copyFormat !== "rgb") {
      GL.texImage2D(GL.TEXTURE_2D, 0, GL.RGB8, R.width, R.height, 0, GL.RGB, GL.UNSIGNED_BYTE, null);
      R.copyFormat = "rgb";
      allocated = true;
      this.stats.gpuTextureBytes -= R.width * R.height;
      this.stats.textureUploads++;
      this.stats.textureBytes += R.width * R.height * 3;
    }
    GL.copyTexSubImage2D(GL.TEXTURE_2D, 0, 0, 0, x, y, R.width, R.height);
    if (allocated || this.checkGLErrors) {
      const ERROR = GL.getError();
      if (ERROR !== GL.NO_ERROR) {
        throw new Error(`Framebuffer copy error ${ERROR}`);
      }
    }
    R.source = null;
    this.stats.frameCopies++;
  }
  deleteTexture(handle) {
    const R = this.textures.get(handle);
    if (!R) {
      return false;
    }
    if (this.renderTargets.has(handle)) {
      throw new Error("Use deleteRenderTarget for render targets");
    }
    if (R.target === "array" && [...this.renderTargets.values()].some((target) => target.arrayRecord === R)) {
      throw new Error("Delete the texture array layer targets first");
    }
    this.gl.deleteTexture(R.gpu);
    this.textures.delete(handle);
    this.stats.gpuTextureBytes -= this._textureBytes(R);
    this.stats.textureCount = this.textures.size;
    return true;
  }
  beginFrame({
    width = this.canvas.width,
    height = this.canvas.height,
    clearColor = [0, 0, 0, 0],
    clearDepth = 1,
    clearStencil = 0
  } = {}) {
    if (this.state === "lost" || this.state === "ready" && this.gl.isContextLost()) {
      return false;
    }
    this._ready();
    if (this.active) {
      NOTE_FRAME_RECOVERY("WebGLDevice");
      this.active = false;
      this.renderTargetStack.length = 0;
      this.activeRenderTarget = null;
    }
    Device.integer(width, "width", 1);
    Device.integer(height, "height", 1);
    const GL = this.gl, LIMIT = GL.getParameter(GL.MAX_VIEWPORT_DIMS);
    if (width > LIMIT[0] || height > LIMIT[1]) {
      throw new RangeError("Viewport exceeds WebGL limit");
    }
    if (this.canvas.width !== width) {
      this.canvas.width = width;
    }
    if (this.canvas.height !== height) {
      this.canvas.height = height;
    }
    GL.bindFramebuffer(GL.FRAMEBUFFER, null);
    GL.viewport(0, 0, width, height);
    this.renderTargetStack.length = 0;
    this.activeRenderTarget = null;
    this.invalidateVertexLayout();
    this.stats.frame++;
    for (const NAME of [
      "vectorFlushCalls",
      "vectorSubmissions",
      "spriteRuns",
      "pathTessellations",
      "pathStrokeBuilds",
      "meshCreates",
      "drawCalls",
      "instancedDrawCalls",
      "vertexLayoutHits",
      "vertexLayoutUpdates",
      "vertexAttributeWrites",
      "vertices",
      "bufferUploads",
      "bufferBytes",
      "textureUploads",
      "textureBytes",
      "frameCopies"
    ]) {
      this.stats[NAME] = 0;
    }
    this.active = true;
    this.clear({
      color: clearColor,
      depth: clearDepth,
      stencil: clearStencil
    });
    return true;
  }
  clear({ color, depth, stencil } = {}) {
    this._ready();
    const GL = this.gl;
    let flags = 0;
    if (color !== void 0) {
      Device.finiteArray(color, 4, "clear color");
      GL.colorMask(true, true, true, true);
      GL.clearColor(...color);
      flags |= GL.COLOR_BUFFER_BIT;
    }
    if (depth !== void 0) {
      if (!Number.isFinite(depth) || depth < 0 || depth > 1) {
        throw new RangeError("clear depth 0..1");
      }
      GL.depthMask(true);
      GL.clearDepth(depth);
      flags |= GL.DEPTH_BUFFER_BIT;
    }
    if (stencil !== void 0) {
      Device.integer(stencil, "clear stencil", 0, 255);
      GL.stencilMask(255);
      GL.clearStencil(stencil);
      flags |= GL.STENCIL_BUFFER_BIT;
    }
    GL.disable(GL.SCISSOR_TEST);
    GL.clear(flags);
  }
  /** Full pass state is explicit per draw; no state leakage between game materials. */
  draw({
    pipeline,
    buffer,
    indexBuffer,
    instanceBuffer,
    instances = 1,
    first = 0,
    count,
    uniforms = NO_UNIFORMS,
    textures = NO_TEXTURES,
    blend = "source-over",
    depth = false,
    stencil = false,
    colorMask = ALL_COLOR,
    filter
  } = {}) {
    this._ready();
    if (!this.active) {
      throw new Error("beginFrame required");
    }
    const P = this._handle(this.pipelines, pipeline, "pipeline"), B = this._handle(this.buffers, buffer, "buffer");
    if (B.target !== this.gl.ARRAY_BUFFER) {
      throw new TypeError("A vertex buffer is required");
    }
    Device.integer(first, "first");
    Device.integer(count, "count");
    const ELEMENTS = indexBuffer === void 0 || indexBuffer === null ? null : this._handle(this.buffers, indexBuffer, "index buffer");
    if (ELEMENTS) {
      if (ELEMENTS.target !== this.gl.ELEMENT_ARRAY_BUFFER || ELEMENTS.used % 2 || first + count > ELEMENTS.used / 2) {
        throw new RangeError("draw exceeds uploaded indices");
      }
    } else if (first + count > B.used / P.stride) {
      throw new RangeError("draw exceeds uploaded vertices");
    }
    Device.integer(instances, "instances", 1);
    let instanceRecord;
    if (P.instanced) {
      instanceRecord = this._handle(this.buffers, instanceBuffer, "instance buffer");
      if (instanceRecord.target !== this.gl.ARRAY_BUFFER) {
        throw new TypeError("An instance vertex buffer is required");
      }
      if (instances > instanceRecord.used / P.instanceStride) {
        throw new RangeError("draw exceeds uploaded instances");
      }
    } else if (instances !== 1) {
      throw new RangeError("Multiple instances require instance attributes");
    }
    if (!Number.isSafeInteger(count * instances)) {
      throw new RangeError("draw vertex count exceeds safe integer range");
    }
    const HAS_DEPTH = !(depth === false || depth == null);
    if (HAS_DEPTH && depth !== true && (typeof depth !== "object" || Array.isArray(depth))) {
      throw new TypeError("depth must be false or a depth policy object");
    }
    const DEPTH_TEST = HAS_DEPTH ? depth === true ? true : depth.test ?? true : false, DEPTH_WRITE = HAS_DEPTH ? depth === true ? true : depth.write ?? true : false, DEPTH_FUNC = HAS_DEPTH && depth !== true ? depth.func ?? "lequal" : "lequal";
    if (HAS_DEPTH && (typeof DEPTH_TEST !== "boolean" || typeof DEPTH_WRITE !== "boolean")) {
      throw new TypeError("depth.test and depth.write must be booleans");
    }
    if ((DEPTH_TEST || DEPTH_WRITE) && !this.activeDepthAvailable) {
      throw new Error("The active framebuffer has no depth attachment");
    }
    if (stencil && !this.activeStencilAvailable) {
      throw new Error("The active framebuffer has no stencil attachment");
    }
    if (blend !== false && !BLENDS.has(blend)) {
      throw new TypeError("Unsupported blend");
    }
    if (HAS_DEPTH && !Object.hasOwn(FUNCTIONS, DEPTH_FUNC)) {
      throw new TypeError("Unsupported depth function");
    }
    if (stencil) {
      if (!FUNCTIONS[stencil.func ?? "always"]) {
        throw new TypeError("Unsupported stencil function");
      }
      for (let i = 0; i < STENCIL_OPERATION_KEYS.length; i++) {
        if (!OPERATIONS[stencil[STENCIL_OPERATION_KEYS[i]] ?? "keep"]) {
          throw new TypeError("Unsupported stencil operation");
        }
      }
      for (let i = 0; i < STENCIL_INTEGER_KEYS.length; i++) {
        const KEY = STENCIL_INTEGER_KEYS[i];
        Device.integer(stencil[KEY] ?? (KEY === "ref" ? 0 : 255), KEY, 0, 255);
      }
    }
    if (!colorMask || colorMask.length !== 4 || typeof colorMask[0] !== "boolean" || typeof colorMask[1] !== "boolean" || typeof colorMask[2] !== "boolean" || typeof colorMask[3] !== "boolean") {
      throw new TypeError("colorMask must contain booleans");
    }
    if (!Array.isArray(textures) || textures.length > this.maxTextures) {
      throw new RangeError("Too many textures");
    }
    for (let i = 0; i < textures.length; i++) {
      const HANDLE = textures[i];
      this._handle(this.textures, HANDLE, "texture");
      if (HANDLE === this.activeRenderTarget) {
        throw new Error("Cannot sample the active render target");
      }
    }
    if (filter !== void 0 && filter !== "nearest" && filter !== "linear") {
      throw new TypeError("Unsupported filter");
    }
    const GL = this.gl;
    GL.useProgram(P.gpu);
    GL.bindVertexArray(this.vertexArray);
    try {
      this._bindVertexLayout(P, B, instanceRecord ?? null, ELEMENTS);
      const SETTERS = P.uniformSetters;
      for (const NAME in uniforms) {
        if (!Object.hasOwn(uniforms, NAME)) {
          continue;
        }
        const SETTER = SETTERS.get(NAME);
        if (!SETTER) {
          throw new TypeError(`Undeclared uniform ${NAME}`);
        }
        const LOCATION = SETTER.location;
        if (LOCATION === null) {
          continue;
        }
        const VALUE = uniforms[NAME];
        if (SETTER.shape === UNIFORM_MATRIX) {
          GL[SETTER.method](LOCATION, false, VALUE);
        } else if (SETTER.shape === UNIFORM_DIRECT) {
          GL[SETTER.method](LOCATION, VALUE);
        } else if (SETTER.size === 2) {
          GL[SETTER.method](LOCATION, VALUE[0], VALUE[1]);
        } else if (SETTER.size === 3) {
          GL[SETTER.method](LOCATION, VALUE[0], VALUE[1], VALUE[2]);
        } else {
          GL[SETTER.method](LOCATION, VALUE[0], VALUE[1], VALUE[2], VALUE[3]);
        }
      }
      const TEXTURE_UNITS = Math.max(this.boundTextureCount, textures.length);
      for (let i = 0; i < TEXTURE_UNITS; i++) {
        if (i < textures.length) {
          const R = this.textures.get(textures[i]);
          this._bindTexture(i, R);
          this._filter(filter ?? R.filter, R);
        } else {
          this._unbindTextureUnit(i);
        }
      }
      if (TEXTURE_UNITS) {
        GL.activeTexture(GL.TEXTURE0);
      }
      this.boundTextureCount = textures.length;
      if (blend === false) {
        GL.disable(GL.BLEND);
      } else {
        GL.enable(GL.BLEND);
        GL.blendEquation(blend === "max" ? GL.MAX : GL.FUNC_ADD);
        if (blend === "max") {
          GL.blendFunc(GL.ONE, GL.ONE);
        } else if (blend === "source-over") {
          GL.blendFunc(GL.ONE, GL.ONE_MINUS_SRC_ALPHA);
        } else if (blend === "straight-alpha") {
          GL.blendFunc(GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA);
        } else if (blend === "copy") {
          GL.blendFunc(GL.ONE, GL.ZERO);
        } else if (blend === "lighter") {
          GL.blendFunc(GL.ONE, GL.ONE);
        } else if (blend === "source-in") {
          GL.blendFunc(GL.DST_ALPHA, GL.ZERO);
        } else {
          GL.blendFunc(GL.ZERO, GL.SRC_ALPHA);
        }
      }
      if (DEPTH_TEST) {
        GL.enable(GL.DEPTH_TEST);
        GL.depthFunc(GL[FUNCTIONS[DEPTH_FUNC]]);
      } else {
        GL.disable(GL.DEPTH_TEST);
      }
      GL.depthMask(DEPTH_WRITE);
      if (stencil) {
        GL.enable(GL.STENCIL_TEST);
        GL.stencilFunc(GL[FUNCTIONS[stencil.func ?? "always"]], stencil.ref ?? 0, stencil.mask ?? 255);
        GL.stencilMask(stencil.writeMask ?? 255);
        GL.stencilOp(
          GL[OPERATIONS[stencil.fail ?? "keep"]],
          GL[OPERATIONS[stencil.zfail ?? "keep"]],
          GL[OPERATIONS[stencil.pass ?? "keep"]]
        );
      } else {
        GL.disable(GL.STENCIL_TEST);
      }
      GL.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
      GL.disable(GL.CULL_FACE);
      GL.disable(GL.DITHER);
      GL.disable(GL.SCISSOR_TEST);
      if (P.instanced) {
        if (ELEMENTS) {
          GL.drawElementsInstanced(GL.TRIANGLES, count, GL.UNSIGNED_SHORT, first * 2, instances);
        } else {
          GL.drawArraysInstanced(GL.TRIANGLES, first, count, instances);
        }
        this.stats.instancedDrawCalls++;
      } else if (ELEMENTS) {
        GL.drawElements(GL.TRIANGLES, count, GL.UNSIGNED_SHORT, first * 2);
      } else {
        GL.drawArrays(GL.TRIANGLES, first, count);
      }
    } finally {
      GL.bindVertexArray(null);
    }
    this.stats.drawCalls++;
    this.stats.vertices += count * instances;
  }
  endFrame() {
    this._ready();
    if (!this.active) {
      throw new Error("beginFrame required");
    }
    if (this.renderTargetStack.length) {
      throw new Error("Unbind render targets before endFrame");
    }
    this.active = false;
    return this.stats;
  }
  _deleteGPU() {
    const GL = this.gl;
    if (GL.isContextLost()) {
      return;
    }
    GL.useProgram(null);
    GL.bindVertexArray(null);
    GL.deleteVertexArray(this.vertexArray);
    this.vertexArray = null;
    GL.bindBuffer(GL.ARRAY_BUFFER, null);
    GL.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, null);
    GL.bindRenderbuffer(GL.RENDERBUFFER, null);
    for (let i = 0; i < this.maxTextures; i++) {
      this._unbindTextureUnit(i);
    }
    GL.activeTexture(GL.TEXTURE0);
    for (const R of this.pipelines.values()) {
      GL.deleteProgram(R.gpu);
    }
    for (const R of this.buffers.values()) {
      GL.deleteBuffer(R.gpu);
    }
    for (const R of this.renderTargets.values()) {
      GL.deleteFramebuffer(R.framebuffer);
      if (R.stencilBuffer) {
        GL.deleteRenderbuffer(R.stencilBuffer);
      }
      if (R.depthBuffer) {
        GL.deleteRenderbuffer(R.depthBuffer);
      }
    }
    for (const R of this.textures.values()) {
      GL.deleteTexture(R.gpu);
    }
  }
  dispose() {
    if (this.state === "disposed") {
      return;
    }
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this._deleteGPU();
    this.invalidateVertexLayout();
    this.vertexArray = null;
    this.pipelines.clear();
    this.buffers.clear();
    this.textures.clear();
    this.renderTargets.clear();
    this.renderTargetStack.length = 0;
    this.activeRenderTarget = null;
    this.regionCanvas = this.regionContext = this.regionBytes = null;
    if (this._textureAtlas) {
      this._textureAtlas.disposed = true;
      this._textureAtlas = null;
    }
    this.stats.pipelineCount = this.stats.bufferCount = this.stats.textureCount = this.stats.renderTargetCount = this.stats.gpuBufferBytes = this.stats.gpuRenderTargetBytes = this.stats.gpuTextureBytes = 0;
    this.active = false;
    this.state = "disposed";
  }
};

// modules/rendering/vector-shader.js
var VectorShader = class {
  // Posed sprites move on the GPU, so their clip is tested per fragment against the batch's edge planes; every
  // other vertex was clipped on the CPU and passes this test trivially.
  static vectorFragmentShader(planes, meshes = false) {
    const PLANES = planes ? `varying highp vec2 v_position; uniform vec3 u_planes[${planes}]; uniform int u_planeCount;` : "";
    const CLIP = planes ? `for(int i=0;i<${planes};i++){if(i>=u_planeCount)break;if(dot(u_planes[i],vec3(v_position,1.0))<0.0)discard;}` : "";
    const MESH = meshes ? "if(v_paint.z< -0.5){if(u_depthWrite>0.5&&v_color.a<=0.0)discard;gl_FragColor=v_color;return;}" : "";
    return `precision mediump float; precision mediump sampler2DArray; uniform sampler2DArray u_texture;uniform float u_depthWrite;
${VECTOR_FRAGMENT_VARYINGS}${PLANES}
float radialParameter(vec2 q){
  vec2 d=v_radial.xy;float r0=v_radial.z,dr=v_radial.w;
  float a=dot(d,d)-dr*dr,b=-2.0*(dot(q,d)+r0*dr),c=dot(q,q)-r0*r0;
  if(abs(a)<0.000001){if(abs(b)<0.000001)return -10000.0;float t=-c/b;return r0+dr*t>0.0?t:-10000.0;}
  float discriminant=b*b-4.0*a*c;if(discriminant<0.0)return -10000.0;
  float root=sqrt(max(discriminant,0.0)),t0=(-b-root)/(2.0*a),t1=(-b+root)/(2.0*a),chosen=-10000.0;
  if(r0+dr*t0>0.0)chosen=t0;if(r0+dr*t1>0.0)chosen=max(chosen,t1);return chosen;
}
${PRIMITIVE_OUTSIDE}
void main(){${CLIP}${MESH}if(v_paint.z>4.5){if(primitiveOutside(v_uv,v_radial,v_rect)||(u_depthWrite>0.5&&v_color.a<=0.0))discard;gl_FragColor=vec4(v_color.rgb*v_color.a,v_color.a);return;}
if(v_paint.z>1.5&&v_paint.z<2.5)discard;vec2 uv=v_uv;
if(v_paint.z>2.5){uv=v_rect.xy+vec2(clamp(v_uv.x,0.0,1.0),0.5)*v_rect.zw;}
else if(v_paint.z>0.5){float t=radialParameter(v_uv);if(t< -1000.0)discard;uv=v_rect.xy+vec2(clamp(t,0.0,1.0),0.5)*v_rect.zw;}
if(v_paint.w>0.5){vec2 size=vec2(textureSize(u_texture,0).xy);uv=(floor(uv*size)+0.5)/size;}
vec4 texel=texture2D(u_texture,vec3(uv,floor(v_paint.x+0.5)));${VECTOR_FRAGMENT_FINISH}}`;
  }
};
var VECTOR_FRAGMENT_SHADER = VectorShader.vectorFragmentShader;
var VECTOR_VERTEX_FLOATS = 21;
var VECTOR_FRAGMENT_VARYINGS = "varying highp vec2 v_uv; varying vec4 v_color; varying highp vec4 v_paint; varying highp vec4 v_radial; varying highp vec4 v_rect;";
var VECTOR_FRAGMENT_FINISH = "float a=texel.a*v_color.a;float cutoff=fract(v_paint.x)/0.49;if(u_depthWrite>0.5&&a<=cutoff)discard;vec3 rgb=v_paint.y>1.5?v_color.rgb*a:mix(texel.rgb*v_color.rgb*v_color.a,vec3(a),v_paint.y);gl_FragColor=vec4(rgb,a);";
var PRIMITIVE_OUTSIDE = `bool primitiveOutside(vec2 l,vec4 p,vec4 m){
  float kind=p.x,stroke=p.y,width=p.z,option=p.w;
  if(kind<0.5){
    if(stroke<0.5)return length(l)>1.0;
    float ql=length(l);vec2 n=ql>0.000001?l/ql:vec2(1.0,0.0);float det=m.x*m.w-m.y*m.z;
    vec2 g=vec2(m.w*n.x-m.z*n.y,-m.y*n.x+m.x*n.y)/max(abs(det),0.000001);
    return abs((ql-1.0)/max(length(g),0.000001))>width*0.5;
  }
  if(kind<1.5){
    if(stroke<0.5)return max(abs(l.x),abs(l.y))>1.0;
    float sx=length(vec2(m.x,m.z));float sy=length(vec2(m.y,m.w));
    if(option>0.5){
      float ox=1.0+width/(2.0*max(sx,0.000001));float oy=1.0+width/(2.0*max(sy,0.000001));
      float ix=max(0.0,1.0-width/(2.0*max(sx,0.000001)));float iy=max(0.0,1.0-width/(2.0*max(sy,0.000001)));
      return max(abs(l.x)/ox,abs(l.y)/oy)>1.0||max(abs(l.x)/max(ix,0.000001),abs(l.y)/max(iy,0.000001))<1.0;
    }
    vec2 q=(abs(l)-vec2(1.0))*vec2(sx,sy);float sd=length(max(q,vec2(0.0)))+min(max(q.x,q.y),0.0);
    return abs(sd)>width*0.5;
  }
  float halfLength=length(vec2(m.x,m.z));float halfWidth=length(vec2(m.y,m.w));
  float x=l.x*halfLength;float y=l.y*halfWidth;float center=halfLength-(option>0.5?halfWidth:0.0);float d;
  if(option<0.5)d=max(abs(x)-center,abs(y)-halfWidth);
  else if(option<1.5)d=max(abs(x)-center-halfWidth,abs(y)-halfWidth);
  else d=length(vec2(max(abs(x)-center,0.0),y))-halfWidth;
  return d>0.0;
}`;

// modules/rendering/quad-data.js
var QuadData = class _QuadData {
  /** Shared validation for the two native atlas-quad submission layouts. */
  static validateQuads({
    layer,
    uvRects,
    localRects,
    matrix = IDENTITY,
    color = WHITE,
    alpha = 1,
    filter = "linear",
    depthWriteAlphaThreshold = 0,
    parts = null,
    pose = null
  } = {}) {
    const COUNT = uvRects?.length / 4;
    if (!Number.isSafeInteger(layer) || layer < 0 || !Number.isInteger(COUNT) || COUNT < 1 || localRects?.length !== COUNT * 4 || matrix.length !== 6 || filter !== "linear" && filter !== "nearest") {
      throw new TypeError("drawQuads requires a layer and matching uvRects and localRects");
    }
    _QuadData.allFinite(uvRects);
    _QuadData.allFinite(localRects);
    _QuadData.allFinite(matrix);
    if (!Number.isFinite(depthWriteAlphaThreshold) || depthWriteAlphaThreshold < 0 || depthWriteAlphaThreshold > 1) {
      throw new RangeError("depthWriteAlphaThreshold must be in [0,1]");
    }
    if (parts !== null && pose === null) {
      throw new TypeError("parts require a pose");
    }
    return {
      alpha: CLAMP_ALPHA(alpha, "drawQuads alpha"),
      color: CLAMP_RGBA(color, "drawQuads color")
    };
  }
  static allFinite(list) {
    for (let i = 0; i < list.length; i++) {
      if (!Number.isFinite(list[i])) {
        throw new TypeError("drawQuads value must be finite");
      }
    }
  }
};
var VALIDATE_QUADS = QuadData.validateQuads;
var IDENTITY = Object.freeze([1, 0, 0, 1, 0, 0]);
var WHITE = Object.freeze([1, 1, 1, 1]);

// modules/rendering/draw-state.js
var DrawState = class _DrawState {
  /**
   * Depth state as one integer below 32: bit 0 depth test, bit 1 depth write, bits 2..4 the depth function code (0..7).
   * An unknown function name has no code; callers validate names before asking for a code.
   */
  static depthStateCode(test, write, func) {
    return (test ? 1 : 0) + (write ? 2 : 0) + DEPTH_FUNCTION_CODES.get(func) * 4;
  }
  /** Depth state code plus the blend code (0..5) times 32: below 192, so it fits in 8 bits. */
  static blendDepthStateCode(test, write, func, blend) {
    return _DrawState.depthStateCode(test, write, func) + BLEND_CODES.get(blend) * 32;
  }
  static stencilEqual(ref) {
    return STENCIL_EQUAL[ref] ??= Object.freeze({ func: "equal", ref, mask: 255, writeMask: 0, pass: "keep" });
  }
  /** Whether every value of `values` equals the same index of `other`. */
  static sameValues(values, other) {
    for (let i = 0; i < values.length; i++) {
      if (values[i] !== other[i]) {
        return false;
      }
    }
    return true;
  }
  /** Whether every value of `values` equals the stored Float32 copy after rounding to Float32. */
  static sameFloat32(values, stored) {
    for (let i = 0; i < values.length; i++) {
      if (Math.fround(values[i]) !== stored[i]) {
        return false;
      }
    }
    return true;
  }
};
var DEPTH_STATE_CODE = DrawState.depthStateCode;
var BLEND_DEPTH_STATE_CODE = DrawState.blendDepthStateCode;
var STENCIL_EQUAL_API = DrawState.stencilEqual;
var SAME_VALUES = DrawState.sameValues;
var SAME_FLOAT32 = DrawState.sameFloat32;
var DEPTH_FUNCTION_NAMES = Object.freeze([
  "never",
  "less",
  "equal",
  "lequal",
  "greater",
  "notequal",
  "gequal",
  "always"
]);
var DEPTH_FUNCTION_CODES = new Map(DEPTH_FUNCTION_NAMES.map((name, code) => [name, code]));
var BLEND_NAMES = Object.freeze(["source-over", "lighter", "straight-alpha", "copy", "source-in", "destination-in"]);
var BLEND_CODES = new Map(BLEND_NAMES.map((name, code) => [name, code]));
var DEPTH_POLICIES = Object.freeze(
  Array.from(
    { length: 32 },
    (_, code) => Object.freeze({ test: (code & 1) === 1, write: (code & 2) === 2, func: DEPTH_FUNCTION_NAMES[code >> 2] })
  )
);
var STENCIL_EQUAL = new Array(256).fill(null);

// modules/rendering/clip-planes.js
var ClipPlanes = class {
  #internedCount = 0;
  #nextKey = 2;
  #scratch = new Float64Array(96);
  #interned = /* @__PURE__ */ new Map();
  #hashView = new Float64Array(1);
  #hashWords = new Uint32Array(this.#hashView.buffer);
  hashValues = (values, length) => {
    let hash = 2166136261;
    for (let i = 0; i < length; i++) {
      this.#hashView[0] = values[i] + 0;
      hash = Math.imul(hash ^ this.#hashWords[0], 16777619);
      hash = Math.imul(hash ^ this.#hashWords[1], 16777619);
    }
    return hash >>> 0;
  };
  intern = (values, length) => {
    const HASH = this.hashValues(values, length);
    let bucket = this.#interned.get(HASH);
    if (bucket) {
      for (let b = 0; b < bucket.length; b++) {
        const ENTRY2 = bucket[b], SAVED = ENTRY2.values;
        if (SAVED.length !== length) {
          continue;
        }
        let same = true;
        for (let i = 0; same && i < length; i++) {
          same = SAVED[i] === values[i];
        }
        if (same) {
          return ENTRY2;
        }
      }
    } else {
      if (this.#internedCount >= MAX_INTERNED) {
        this.#interned.clear();
        this.#internedCount = 0;
      }
      bucket = [];
      this.#interned.set(HASH, bucket);
    }
    const ENTRY = Object.freeze({
      key: this.#nextKey++,
      values: Object.freeze(Array.from(values.subarray(0, length))),
      count: length / 3
    });
    bucket.push(ENTRY);
    this.#internedCount++;
    return ENTRY;
  };
  clipPlanes = (clips, maxPlanes) => {
    if (!clips?.length) {
      return EMPTY_CLIP;
    }
    let length = 0;
    for (let c = 0; c < clips.length; c++) {
      const POLYGON = clips[c];
      if (!Array.isArray(POLYGON) || POLYGON.length < 3) {
        throw new TypeError("Finite convex clip polygons required");
      }
      for (let i = 0; i < POLYGON.length; i++) {
        const P = POLYGON[i];
        if (!Number.isFinite(P?.x) || !Number.isFinite(P?.y)) {
          throw new TypeError("Finite convex clip polygons required");
        }
      }
      let area = 0;
      for (let i = 0; i < POLYGON.length; i++) {
        const P = POLYGON[i], Q = POLYGON[(i + 1) % POLYGON.length];
        area += P.x * Q.y - Q.x * P.y;
      }
      if (Math.abs(area) < 1e-12) {
        return ZERO_AREA_CLIP;
      }
      const SIGN = area >= 0 ? 1 : -1;
      if (this.#scratch.length < length + POLYGON.length * 3) {
        const NEXT = new Float64Array(Math.max(this.#scratch.length * 2, length + POLYGON.length * 3));
        NEXT.set(this.#scratch.subarray(0, length));
        this.#scratch = NEXT;
      }
      for (let i = 0; i < POLYGON.length; i++) {
        const P = POLYGON[i], Q = POLYGON[(i + 1) % POLYGON.length], DX = Q.x - P.x, DY = Q.y - P.y, LENGTH = Math.hypot(DX, DY);
        if (!LENGTH) {
          continue;
        }
        const A_LOCAL = -DY / LENGTH * SIGN, B_LOCAL = DX / LENGTH * SIGN, C_LOCAL = -(A_LOCAL * P.x + B_LOCAL * P.y);
        this.#scratch[length++] = A_LOCAL;
        this.#scratch[length++] = B_LOCAL;
        this.#scratch[length++] = C_LOCAL;
      }
    }
    if (length / 3 > maxPlanes) {
      throw new RangeError(`Clipping exceeds ${maxPlanes} edge planes`);
    }
    return this.intern(this.#scratch, length);
  };
};
var PLANE_CACHE = new ClipPlanes();
var CLIP_PLANES = PLANE_CACHE.clipPlanes;
var EMPTY_CLIP = Object.freeze({
  key: 0,
  values: null,
  count: 0
});
var ZERO_AREA_CLIP = Object.freeze({
  key: 1,
  values: Object.freeze([0, 0, -1]),
  count: 1
});
var MAX_INTERNED = 4096;

// modules/rendering/pose-shader.js
var POSE_PROGRAM_FUNCTIONS = `uniform sampler2D u_program;uniform sampler2D u_state;uniform sampler2D u_overrides;uniform int u_programWidth;
// GLSL ES permits low-accuracy native trigonometry. Large SVG pivots amplify that error.
// Reduce to [-pi/2,pi/2] and evaluate sine/cosine through degree 11/12 polynomials.
vec2 poseSinCos(float angle){
 float x=angle-floor(angle/6.283185307179586+0.5)*6.283185307179586;float signCos=1.0;
 if(x>1.5707963267948966){x=3.141592653589793-x;signCos=-1.0;}
 else if(x< -1.5707963267948966){x=-3.141592653589793-x;signCos=-1.0;}
 float z=x*x;
 float s=x+x*z*(-1.0/6.0+z*(1.0/120.0+z*(-1.0/5040.0+z*(1.0/362880.0-z/39916800.0))));
 float c=1.0+z*(-1.0/2.0+z*(1.0/24.0+z*(-1.0/720.0+z*(1.0/40320.0+z*(-1.0/3628800.0+z/479001600.0)))));
 return vec2(c*signCos,s);}
vec4 poseData(int base,int at){int i=at+base;return texelFetch(u_program,ivec2(i%u_programWidth,i/u_programWidth),0);}
float poseChannel(int base,int header,float time){vec4 h=poseData(base,header);float value=h.z;
 for(int i=0;i<64;i++){if(i>=int(h.y))break;vec4 s=poseData(base,int(h.x)+i*2);if(time<s.z)break;
 if(time>=s.w){value=s.y;continue;}float t=clamp((time-s.z)/(s.w-s.z),0.0,1.0);float ease=poseData(base,int(h.x)+i*2+1).x;
 if(ease>1.5)t=1.0-(1.0-t)*(1.0-t);else if(ease>0.5)t=0.5-0.5*poseSinCos(3.141592653589793*t).x;
 value=mix(s.x,s.y,t);break;}return value;}
mat3 poseLocal(int base,int part,int header,float time,int row,out float opacity){
 vec4 b0=texelFetch(u_overrides,ivec2(part*2,row),0);vec4 b1=texelFetch(u_overrides,ivec2(part*2+1,row),0);
 int at=header+part*6;vec2 translation=b0.xy+vec2(poseChannel(base,at,time),poseChannel(base,at+1,time));
 float rotation=b0.z+poseChannel(base,at+2,time);float sx=b0.w*poseChannel(base,at+3,time);float sy=b1.x*poseChannel(base,at+4,time);
 vec2 cs=poseSinCos(rotation);float c=cs.x;float s=cs.y;vec2 x=vec2(c,s)*sx;vec2 y=vec2(-s,c)*sy;vec2 pivot=poseData(base,part).xy;
 opacity=b1.y*b1.z*poseChannel(base,at+5,time);return mat3(vec3(x,0.0),vec3(y,0.0),vec3(pivot+translation-x*pivot.x-y*pivot.y,1.0));}
void poseEval(int part,int row,out vec4 row0,out vec4 row1,out vec4 pose){
 vec4 playback=texelFetch(u_state,ivec2(0,row),0);vec4 morph=texelFetch(u_state,ivec2(1,row),0);
 int base=int(morph.w);float time;
 if(playback.z<0.5)time=clamp(playback.y,0.0,playback.w);
 else if(playback.z<1.5)time=mod(playback.y,playback.w);
 else{float point=mod(playback.y,playback.w*2.0);time=point<=playback.w?point:playback.w*2.0-point;}
 mat3 matrix=mat3(1.0);float alpha=1.0;int current=part;
 for(int depth=0;depth<16;depth++){if(current<0)break;float opacity;mat3 m=poseLocal(base,current,int(playback.x),time,row,opacity);matrix=m*matrix;alpha*=opacity;current=int(poseData(base,current).z);}
 if((int(morph.z)&(1<<part))!=0)alpha=0.0;
 row0=vec4(matrix[0][0],matrix[1][0],matrix[2][0],0.0);row1=vec4(matrix[0][1],matrix[1][1],matrix[2][1],0.0);pose=vec4(morph.xy,alpha,0.0);}
`;

// modules/rendering/dirty-rows.js
var DirtyRows = class {
  constructor() {
    this.positions = new Int32Array(0);
    this.rows = new Int32Array(16);
    this.values = new Int32Array(16);
    this.size = 0;
  }
  _growPositions(row) {
    const NEXT = new Int32Array(Math.max(32, row + 1, this.positions.length * 2));
    NEXT.set(this.positions);
    this.positions = NEXT;
  }
  has(row) {
    return row < this.positions.length && this.positions[row] !== 0;
  }
  add(row, value = 0) {
    if (row >= this.positions.length) {
      this._growPositions(row);
    }
    const AT = this.positions[row];
    if (AT) {
      this.values[AT - 1] = value;
      return;
    }
    if (this.size === this.rows.length) {
      const ROWS = new Int32Array(this.size * 2), VALUES = new Int32Array(this.size * 2);
      ROWS.set(this.rows);
      VALUES.set(this.values);
      this.rows = ROWS;
      this.values = VALUES;
    }
    this.rows[this.size] = row;
    this.values[this.size] = value;
    this.positions[row] = ++this.size;
  }
  delete(row) {
    const AT = row < this.positions.length ? this.positions[row] : 0;
    if (!AT) {
      return false;
    }
    const LAST = --this.size;
    if (AT - 1 !== LAST) {
      const MOVED = this.rows[LAST];
      this.rows[AT - 1] = MOVED;
      this.values[AT - 1] = this.values[LAST];
      this.positions[MOVED] = AT;
    }
    this.positions[row] = 0;
    return true;
  }
  clear() {
    for (let i = 0; i < this.size; i++) {
      this.positions[this.rows[i]] = 0;
    }
    this.size = 0;
  }
};

// modules/rendering/pose-matrix-cache.js
var CORNERS = Float32Array.of(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
var VERTEX = `attribute vec2 a_corner;attribute vec2 i_row;uniform vec2 u_size;
void main(){vec2 pixel=vec2(a_corner.x*i_row.y*3.0,i_row.x+a_corner.y);
gl_Position=vec4(pixel/u_size*2.0-1.0,0.0,1.0);}`;
var FRAGMENT = `precision highp float;precision highp int;precision highp sampler2D;
${POSE_PROGRAM_FUNCTIONS}
void main(){int column=int(gl_FragCoord.x);int row=int(gl_FragCoord.y);
vec4 row0;vec4 row1;vec4 pose;poseEval(column/3,row,row0,row1,pose);
int channel=column%3;gl_FragColor=channel==0?row0:channel==1?row1:pose;}`;
var PoseMatrixCache = class {
  constructor(device, width) {
    this.device = device;
    this.width = width;
    this.target = null;
    this.pipeline = null;
    this.cornerBuffer = null;
    this.instanceBuffer = null;
    this.cornerGeneration = -1;
    this.instances = new Float32Array(0);
    this.dirty = new DirtyRows();
    this.disposed = false;
    this.onRestored = () => {
      this.cornerGeneration = -1;
      this.dirty.clear();
    };
    device.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.beginFrame();
  }
  get available() {
    return !this.disposed && this.device.state === "ready" && this.device.floatRenderTargetsSupported && (!this.target || this.device.isRenderTargetAvailable(this.target));
  }
  get pending() {
    return this.dirty.size > 0;
  }
  beginFrame() {
    this.metrics = { rows: 0, parts: 0, passes: 0 };
  }
  markDirty(row, partCount) {
    if (this.available) {
      this.dirty.add(row, partCount);
    }
  }
  forget(row) {
    this.dirty.delete(row);
  }
  _ensureResources() {
    let pipeline = this.pipeline;
    let corners = this.cornerBuffer;
    let instances = this.instanceBuffer;
    try {
      pipeline ??= this.device.createPipeline({
        vertex: VERTEX,
        fragment: FRAGMENT,
        stride: 8,
        instanceStride: 8,
        attributes: [
          { name: "a_corner", size: 2, offset: 0 },
          { name: "i_row", size: 2, offset: 0, source: "instance" }
        ],
        uniforms: {
          u_size: "2f",
          u_program: "1i",
          u_state: "1i",
          u_overrides: "1i",
          u_programWidth: "1i"
        }
      });
      corners ??= this.device.createVertexBuffer({ capacityBytes: CORNERS.byteLength });
      instances ??= this.device.createVertexBuffer({ capacityBytes: 0 });
      if (this.cornerGeneration !== (this.device.stats.restores ?? 0)) {
        this.device.uploadVertices(corners, CORNERS);
      }
    } catch (error) {
      if (pipeline && pipeline !== this.pipeline) {
        this.device.deletePipeline(pipeline);
      }
      if (corners && corners !== this.cornerBuffer) {
        this.device.deleteVertexBuffer(corners);
      }
      if (instances && instances !== this.instanceBuffer) {
        this.device.deleteVertexBuffer(instances);
      }
      throw error;
    }
    this.pipeline = pipeline;
    this.cornerBuffer = corners;
    this.instanceBuffer = instances;
    this.cornerGeneration = this.device.stats.restores ?? 0;
  }
  ensure(capacity) {
    if (!this.available || !capacity) {
      return null;
    }
    this._ensureResources();
    if (!this.target || this.target.height < capacity) {
      const TARGET = this.device.createRenderTarget(this.width, capacity, {
        format: "rgba32f",
        filter: "nearest"
      });
      const PREVIOUS = this.target;
      this.target = TARGET;
      if (PREVIOUS) {
        this.device.deleteRenderTarget(PREVIOUS);
      }
      const ROWS = Math.min(capacity, Math.floor(this.device.maxBufferBytes / 8));
      this.instances = new Float32Array(ROWS * 2);
    }
    return this.target;
  }
  flush(textures, programWidth, capacity) {
    if (!this.device.active || !this.pending) {
      return;
    }
    const TARGET = this.ensure(capacity);
    if (!TARGET) {
      return;
    }
    const DEVICE = this.device;
    let count = 0;
    let parts = 0;
    const UNIFORMS3 = this.uniforms ??= {
      u_size: new Float32Array(2),
      u_program: 0,
      u_state: 1,
      u_overrides: 2,
      u_programWidth: 0
    };
    UNIFORMS3.u_size[0] = TARGET.width;
    UNIFORMS3.u_size[1] = TARGET.height;
    UNIFORMS3.u_programWidth = programWidth;
    const SUBMIT = () => {
      DEVICE.uploadVertices(this.instanceBuffer, this.instances.subarray(0, count * 2));
      DEVICE.draw({
        pipeline: this.pipeline,
        buffer: this.cornerBuffer,
        instanceBuffer: this.instanceBuffer,
        count: 6,
        instances: count,
        uniforms: UNIFORMS3,
        textures,
        blend: false,
        depth: false
      });
      this.metrics.rows += count;
      this.metrics.parts += parts;
      this.metrics.passes++;
      count = 0;
      parts = 0;
    };
    DEVICE.bindRenderTarget(TARGET);
    try {
      const DIRTY = this.dirty;
      for (let i = 0; i < DIRTY.size; i++) {
        const PART_COUNT = DIRTY.values[i];
        this.instances[count * 2] = DIRTY.rows[i];
        this.instances[count * 2 + 1] = PART_COUNT;
        count++;
        parts += PART_COUNT;
        if (count * 2 === this.instances.length) {
          SUBMIT();
        }
      }
      if (count) {
        SUBMIT();
      }
      DIRTY.clear();
    } finally {
      DEVICE.unbindRenderTarget(TARGET);
    }
  }
  clear() {
    if (this.target) {
      this.device.deleteRenderTarget(this.target);
    }
    if (this.pipeline) {
      this.device.deletePipeline(this.pipeline);
    }
    if (this.cornerBuffer) {
      this.device.deleteVertexBuffer(this.cornerBuffer);
    }
    if (this.instanceBuffer) {
      this.device.deleteVertexBuffer(this.instanceBuffer);
    }
    this.target = this.pipeline = this.cornerBuffer = this.instanceBuffer = null;
    this.cornerGeneration = -1;
    this.instances = new Float32Array(0);
    this.dirty.clear();
  }
  stats() {
    return {
      ...this.metrics,
      targetBytes: this.target ? this.target.width * this.target.height * 16 : 0,
      dirtyRows: this.dirty.size,
      available: this.available
    };
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    this.clear();
    this.device.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.disposed = true;
  }
};

// modules/rendering/pose-renderer.js
var PoseRendererRules = class {
  /** The PoseRenderer that issued a pose handle, so any renderer can resolve and submit it. */
  static poseRendererOf(handle) {
    return OWNERS.get(handle) ?? null;
  }
};
var POSE_RENDERER_OF = PoseRendererRules.poseRendererOf;
var MAX_PARTS = 16;
var POSE_WIDTH = MAX_PARTS * 3;
var OVERRIDE_WIDTH = MAX_PARTS * 2;
var PROGRAM_WIDTH = 256;
var OWNERS = /* @__PURE__ */ new WeakMap();
var PoseRenderer = class {
  constructor(device, {
    backend = "auto",
    onBoundary = () => device.flushBatchers("poseResourceBoundary"),
    cacheMatrices = false
  } = {}) {
    if (!["auto", "cpu", "uniform"].includes(backend)) {
      throw new TypeError("poseBackend must be auto, cpu or uniform");
    }
    if (typeof cacheMatrices !== "boolean") {
      throw new TypeError("cacheMatrices must be a boolean");
    }
    this.device = device;
    this.backend = backend;
    this.matrixCache = cacheMatrices ? new PoseMatrixCache(device, POSE_WIDTH) : null;
    this.onBoundary = onBoundary;
    this.sources = /* @__PURE__ */ new Map();
    this.instances = /* @__PURE__ */ new Map();
    this.rows = [];
    this.freeRows = [];
    this.capacity = 0;
    this.programTexture = null;
    this.stateTexture = null;
    this.overrideTexture = null;
    this.cpuTexture = null;
    this.cpuData = null;
    this.dirty = { state: new DirtyRows(), override: new DirtyRows(), cpu: new DirtyRows() };
    this.frameMetrics = {};
    this.pendingUpdates = false;
    this.disposed = false;
    this.gpuUnavailableReason = backend !== "auto" ? "cpuRequested" : null;
    this.onRestored = () => {
      for (const RECORD of this.instances.values()) {
        this._markAll(RECORD);
        RECORD.usedFrame = -1;
      }
      this.pendingUpdates = true;
    };
    device.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.beginFrame();
  }
  _ready() {
    if (this.disposed) {
      throw new Error("Pose renderer is disposed");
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
      fallbackReasons: /* @__PURE__ */ Object.create(null),
      flushCalls: 0,
      flushRecordVisits: 0,
      cleanFlushSkips: 0
    };
  }
  _markAll(record) {
    this.dirty.state.add(record.row);
    this.dirty.override.add(record.row);
    if (record.mode === "cpu") {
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
    if (this.backend === "uniform") {
      return null;
    }
    if (!program || !(program.data instanceof Float32Array) || !Number.isSafeInteger(program.partCount) || program.partCount < 1 || program.partCount > MAX_PARTS || program.data.length % 4) {
      throw new TypeError("A compiled pose channel program with 1..16 parts is required");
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
    const OFFSETS = /* @__PURE__ */ new Map();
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
      throw new RangeError("Pose programs exceed data texture capacity");
    }
    const DATA = new Float32Array(WIDTH * HEIGHT * 4);
    for (const SOURCE of this.sources.values()) {
      DATA.set(SOURCE.program.data, OFFSETS.get(SOURCE) * 4);
    }
    const TEXTURE = this.device.createDataTexture(WIDTH, HEIGHT, { data: DATA });
    for (const [SOURCE, OFFSET] of OFFSETS) {
      SOURCE.offset = OFFSET;
    }
    if (this.programTexture) {
      this.device.deleteTexture(this.programTexture);
    }
    this.programTexture = TEXTURE;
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
      throw new Error("Dispose pose instances before their source");
    }
    this._boundary();
    this.sources.delete(handle);
    if (!this.sources.size && this.programTexture) {
      this.device.deleteTexture(this.programTexture);
      this.programTexture = null;
    }
    return true;
  }
  _releaseAtlas() {
    this.matrixCache?.clear();
    for (const KEY of ["stateTexture", "overrideTexture", "cpuTexture"]) {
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
      throw new RangeError("Pose instance rows exceed GPU texture capacity");
    }
    this._boundary();
    const CAPACITY = Math.min(this.device.maxTextureSize, Math.max(32, this.capacity * 2, required));
    const STATE = new Float32Array(CAPACITY * 8);
    const OVERRIDES = new Float32Array(CAPACITY * OVERRIDE_WIDTH * 4);
    const CPU = this.cpuData || this.backend === "cpu" ? new Float32Array(CAPACITY * POSE_WIDTH * 4) : null;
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
      overrideTexture = this.device.createDataTexture(OVERRIDE_WIDTH, CAPACITY, { data: OVERRIDES });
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
      throw new TypeError("A pose source owned by this renderer is required");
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
      resolved: null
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
      throw new TypeError("A live pose instance owned by this renderer is required");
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
    if (!Number.isFinite(elapsedMs) || basePoses.length !== SOURCE.program.partCount || visible.length !== basePoses.length || !morph || morph.length !== 2 || !Number.isFinite(morph[0]) || !Number.isFinite(morph[1]) || !Number.isSafeInteger(excludedMask) || excludedMask < 0 || excludedMask >= 1 << MAX_PARTS) {
      throw new TypeError(
        "Finite pose time, matching part overrides, a part bit mask and two morph values required"
      );
    }
    const CYCLE = CLIP.durationMs * (CLIP.loop === "alternate" ? 2 : 1);
    const LOCAL_TIME = CLIP.loop === "once" ? Math.min(CLIP.durationMs, Math.max(0, elapsedMs)) : (elapsedMs % CYCLE + CYCLE) % CYCLE;
    const STATE = RECORD.stateScratch;
    STATE[0] = CLIP.headerBase;
    STATE[1] = LOCAL_TIME;
    STATE[2] = CLIP.loop === "once" ? 0 : CLIP.loop === "repeat" ? 1 : 2;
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
    const STATE_DATA = this.stateData, OVERRIDE_DATA = this.overrideData;
    let stateChanged = false;
    for (let i = 0; !stateChanged && i < 8; i++) {
      stateChanged = STATE[i] !== STATE_DATA[OFFSET + i];
    }
    let baseChanged = false;
    for (let i = 0; !baseChanged && i < BASE.length; i++) {
      baseChanged = BASE[i] !== OVERRIDE_DATA[BASE_OFFSET + i];
    }
    const STATE_CHANGED = stateChanged, BASE_CHANGED = baseChanged;
    if ((STATE_CHANGED || BASE_CHANGED || RECORD.mode !== "gpu") && RECORD.usedFrame === this.device.stats.frame) {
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
    if (RECORD.mode !== "gpu") {
      this.matrixCache?.markDirty(RECORD.row, SOURCE.program.partCount);
    }
    RECORD.mode = "gpu";
    RECORD.reason = null;
    return handle;
  }
  prepareCpu(handle, parts, morph, reason) {
    const RECORD = this._instance(handle);
    const PART_COUNT = this.sources.get(RECORD.source).program.partCount;
    if (!Array.isArray(parts) || parts.length !== PART_COUNT || !morph || morph.length !== 2) {
      throw new TypeError("Matching CPU part poses and morph weights required");
    }
    if (RECORD.usedFrame === this.device.stats.frame) {
      this._boundary();
    }
    const DATA = this.cpuData ??= new Float32Array(this.capacity * POSE_WIDTH * 4);
    const OFFSET = RECORD.row * POSE_WIDTH * 4;
    for (let i = 0; i < PART_COUNT; i++) {
      const POSE = parts[i];
      const MATRIX = POSE.transform, AT = OFFSET + i * 12;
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
      DATA[AT + 10] = POSE.visible === false ? 0 : POSE.opacity ?? 1;
      DATA[AT + 11] = POSE.depth ?? 0;
    }
    this.matrixCache?.forget(RECORD.row);
    RECORD.mode = "cpu";
    RECORD.reason = reason;
    this.dirty.cpu.add(RECORD.row);
    this.pendingUpdates = true;
    return handle;
  }
  resolve(handle, { program = false } = {}) {
    if (typeof program !== "boolean") {
      throw new TypeError("program must be a boolean");
    }
    const RECORD = this._instance(handle);
    if (!RECORD.mode) {
      throw new Error("Prepare a player pose before drawing");
    }
    if (RECORD.mode === "cpu" && !this.cpuTexture) {
      this.cpuTexture = this.device.createDataTexture(POSE_WIDTH, this.capacity, { data: this.cpuData });
      this.dirty.cpu.clear();
    }
    const PART_COUNT = this.sources.get(RECORD.source).program.partCount;
    const OUT = RECORD.resolved ??= {
      row: 0,
      kind: "matrix",
      gpu: false,
      texture: null,
      textures: null,
      programWidth: 0,
      partCount: 0
    };
    OUT.row = RECORD.row;
    OUT.partCount = PART_COUNT;
    if (RECORD.mode === "gpu") {
      const CACHED = !program && this.matrixCache?.ensure(this.capacity);
      if (CACHED) {
        OUT.kind = "matrix";
        OUT.gpu = true;
        OUT.texture = CACHED;
        OUT.textures = this._textureList(CACHED, null, null);
        OUT.programWidth = 0;
        return OUT;
      }
      OUT.kind = "program";
      OUT.gpu = false;
      OUT.texture = this.programTexture;
      OUT.textures = this._textureList(this.programTexture, this.stateTexture, this.overrideTexture);
      OUT.programWidth = this.programTexture.width;
      return OUT;
    }
    OUT.kind = "matrix";
    OUT.gpu = false;
    OUT.texture = this.cpuTexture;
    OUT.textures = this._textureList(this.cpuTexture, null, null);
    OUT.programWidth = 0;
    return OUT;
  }
  /** A frozen texture list reused while its textures are unchanged, so draws compare lists without allocating. */
  _textureList(a, b, c) {
    const LISTS = this.textureLists ??= [];
    for (let i = 0; i < LISTS.length; i++) {
      const LIST2 = LISTS[i];
      if (LIST2[0] === a && LIST2.length === (b ? 3 : 1) && (!b || LIST2[1] === b && LIST2[2] === c)) {
        return LIST2;
      }
    }
    const LIST = Object.freeze(b ? [a, b, c] : [a]);
    if (LISTS.length === 8) {
      LISTS.shift();
    }
    LISTS.push(LIST);
    return LIST;
  }
  noteDraw(handle) {
    const RECORD = this._instance(handle);
    RECORD.usedFrame = this.device.stats.frame;
    if (RECORD.mode === "gpu") {
      this.frameMetrics.gpuDrawInstances++;
    } else {
      this.frameMetrics.cpuDrawInstances++;
      this._fallback(RECORD.reason ?? "cpuPose");
    }
  }
  _fallback(reason) {
    this.frameMetrics.fallbackReasons[reason] = (this.frameMetrics.fallbackReasons[reason] ?? 0) + 1;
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
      if (RECORD.mode === "gpu") {
        this.matrixCache.markDirty(RECORD.row, this.sources.get(RECORD.source).program.partCount);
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
      this._uploadRows("cpuData", this.dirty.cpu, this.cpuTexture, POSE_WIDTH, "cpuPoseUploadBytes");
    }
    this._uploadRows("stateData", this.dirty.state, this.stateTexture, 2, "stateUploadBytes");
    this._uploadRows(
      "overrideData",
      this.dirty.override,
      this.overrideTexture,
      OVERRIDE_WIDTH,
      "overrideUploadBytes"
    );
    this.pendingUpdates = false;
    this._flushMatrixCache();
  }
  _flushMatrixCache() {
    if (this.matrixCache && this.programTexture) {
      this.matrixCache.flush(
        this._textureList(this.programTexture, this.stateTexture, this.overrideTexture),
        this.programTexture.width,
        this.capacity
      );
    }
  }
  stats() {
    const TOTAL = this.frameMetrics.gpuDrawInstances + this.frameMetrics.cpuDrawInstances + this.frameMetrics.uniformDrawInstances;
    return {
      ...this.frameMetrics,
      fallbackReasons: { ...this.frameMetrics.fallbackReasons },
      totalDrawInstances: TOTAL,
      cpuFallbackRatio: TOTAL ? (this.frameMetrics.cpuDrawInstances + this.frameMetrics.uniformDrawInstances) / TOTAL : 0,
      liveInstances: this.instances.size,
      sources: this.sources.size,
      capacity: this.capacity,
      gpuUnavailableReason: this.gpuUnavailableReason,
      matrixCache: this.matrixCache?.stats() ?? null,
      stateBytes: this.capacity * (8 + OVERRIDE_WIDTH * 4) * 4,
      cpuPoseBytes: this.cpuTexture ? POSE_WIDTH * this.capacity * 16 : 0,
      cpuPoseStagingBytes: this.cpuData?.byteLength ?? 0,
      programBytes: this.programTexture ? this.programTexture.width * this.programTexture.height * 16 : 0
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
    this.device.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.disposed = true;
  }
};

// modules/rendering/vector-renderer.js
var VectorRendererRules = class _VectorRendererRules {
  static vertexShader(posed) {
    return `attribute vec2 a_position; attribute vec2 a_uv; attribute vec4 a_color; attribute vec4 a_paint; attribute vec4 a_radial; attribute vec4 a_rect; attribute float a_depth;
uniform mat3 u_projection; ${VECTOR_FRAGMENT_VARYINGS}${posed ? " varying highp vec2 v_position;" : ""}
${posed ? POSE_PROGRAM_FUNCTIONS : ""}
void main(){vec2 position=a_position;vec4 color=a_color;vec4 paint=a_paint;vec4 radial=a_radial;vec4 rect=a_rect;
${posed ? POSED_CORNER : ""}
vec3 p=u_projection*vec3(position,1.0);gl_Position=vec4(p.xy,a_depth,1.0);${posed ? "v_position=position;" : ""}v_uv=a_uv;v_color=color;v_paint=paint;v_radial=radial;v_rect=rect;}`;
  }
  static finite(n, label) {
    if (!Number.isFinite(n)) {
      throw new TypeError(`${label} must be finite`);
    }
  }
  static rgba(value) {
    return CLAMP_RGBA(value, "VectorRenderer paint");
  }
  static point(m, x, y) {
    return {
      x: m[0] * x + m[2] * y + m[4],
      y: m[1] * x + m[3] * y + m[5]
    };
  }
  /** compose() into `out` (six values, not aliasing `a` or `b`). */
  static composeInto(a, b, out) {
    const A0 = a[0], A1 = a[1], A2 = a[2], A3 = a[3], A4 = a[4], A5 = a[5];
    out[0] = A0 * b[0] + A2 * b[1];
    out[1] = A1 * b[0] + A3 * b[1];
    out[2] = A0 * b[2] + A2 * b[3];
    out[3] = A1 * b[2] + A3 * b[3];
    out[4] = A0 * b[4] + A2 * b[5] + A4;
    out[5] = A1 * b[4] + A3 * b[5] + A5;
    return out;
  }
  static compose(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5]
    ];
  }
  static growFloat64(array, required) {
    const NEXT = new Float64Array(Math.max(required, array.length * 2));
    NEXT.set(array);
    return NEXT;
  }
  /** x of edge `edge` (an edge row index) at height `y`; the same expression as the former object form. */
  static edgeXAt(edges, edge, y) {
    const AT = edge * EDGE_FLOATS, AX = edges[AT], AY = edges[AT + 1];
    return AX + (edges[AT + 2] - AX) * (y - AY) / (edges[AT + 3] - AY);
  }
  /**
   * Stable merge sort of `count` edge indices in `order` by their min y, using `scratch` of the same length. A stable sort
   * gives the same order as the former stable Array.prototype.sort with the comparator `a.minY - b.minY`.
   */
  static sortEdgesByMinY(order, scratch, count, edges) {
    let source = order, target = scratch;
    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += width * 2) {
        const MIDDLE = Math.min(start + width, count), END = Math.min(start + width * 2, count);
        let left = start, right = MIDDLE, at = start;
        while (left < MIDDLE && right < END) {
          if (edges[source[right] * EDGE_FLOATS + 5] < edges[source[left] * EDGE_FLOATS + 5]) {
            target[at++] = source[right++];
          } else {
            target[at++] = source[left++];
          }
        }
        while (left < MIDDLE) {
          target[at++] = source[left++];
        }
        while (right < END) {
          target[at++] = source[right++];
        }
      }
      const SWAP = source;
      source = target;
      target = SWAP;
    }
    if (source !== order) {
      for (let i = 0; i < count; i++) {
        order[i] = source[i];
      }
    }
  }
  /**
   * Stable ascending merge sort of the first `count` values of `values` using `scratch` of the same length. Being
   * stable it keeps +0 and -0 in their original order, exactly as the former Array.prototype.sort with `a - b`.
   */
  static sortValues(values, scratch, count) {
    let source = values, target = scratch;
    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += width * 2) {
        const MIDDLE = Math.min(start + width, count), END = Math.min(start + width * 2, count);
        let left = start, right = MIDDLE, at = start;
        while (left < MIDDLE && right < END) {
          target[at++] = source[right] < source[left] ? source[right++] : source[left++];
        }
        while (left < MIDDLE) {
          target[at++] = source[left++];
        }
        while (right < END) {
          target[at++] = source[right++];
        }
      }
      const SWAP = source;
      source = target;
      target = SWAP;
    }
    if (source !== values) {
      for (let i = 0; i < count; i++) {
        values[i] = source[i];
      }
    }
  }
  /**
   * Scanline tessellation of `contours` (arrays of {x, y}) into triangles written to `TESSELLATION.out` as x, y pairs;
   * returns the vertex count. The output buffer is reused by the next call, so callers consume it first.
   */
  static tessellate(contours, rule) {
    const T = TESSELLATION;
    let edges = T.edges, ys = T.ys, edgeCount = 0, yCount = 0;
    for (let c = 0; c < contours.length; c++) {
      const CONTOUR = contours[c];
      if (CONTOUR.length < 3) {
        continue;
      }
      for (let i = 0; i < CONTOUR.length; i++) {
        const A = CONTOUR[i], B = CONTOUR[(i + 1) % CONTOUR.length];
        if (Math.abs(A.y - B.y) < 1e-9) {
          continue;
        }
        if ((edgeCount + 1) * EDGE_FLOATS > edges.length) {
          edges = T.edges = _VectorRendererRules.growFloat64(edges, (edgeCount + 1) * EDGE_FLOATS);
        }
        if (yCount + 2 > ys.length) {
          ys = T.ys = _VectorRendererRules.growFloat64(ys, yCount + 2);
          T.ySortScratch = new Float64Array(ys.length);
        }
        const AT = edgeCount++ * EDGE_FLOATS;
        edges[AT] = A.x;
        edges[AT + 1] = A.y;
        edges[AT + 2] = B.x;
        edges[AT + 3] = B.y;
        edges[AT + 4] = B.y > A.y ? 1 : -1;
        edges[AT + 5] = Math.min(A.y, B.y);
        edges[AT + 6] = Math.max(A.y, B.y);
        ys[yCount++] = A.y;
        ys[yCount++] = B.y;
      }
    }
    _VectorRendererRules.sortValues(ys, T.ySortScratch, yCount);
    let levelCount = 0;
    for (let i = 0; i < yCount; i++) {
      const Y = ys[i];
      if (!levelCount || Y - ys[levelCount - 1] > 1e-8) {
        ys[levelCount++] = Y;
      }
    }
    if (edgeCount > T.starts.length) {
      T.starts = new Int32Array(Math.max(edgeCount, T.starts.length * 2));
      T.sortScratch = new Int32Array(T.starts.length);
      T.keys = new Float64Array(T.starts.length);
    }
    const STARTS = T.starts, ACTIVE = T.active, KEYS = T.keys;
    for (let i = 0; i < edgeCount; i++) {
      STARTS[i] = i;
    }
    _VectorRendererRules.sortEdgesByMinY(STARTS, T.sortScratch, edgeCount, edges);
    ACTIVE.length = 0;
    let out = T.out, outFloats = 0, nextStart = 0;
    const EVEN_ODD = rule === "evenodd";
    for (let band = 0; band + 1 < levelCount; band++) {
      const Y0 = ys[band], Y1 = ys[band + 1], YM = (Y0 + Y1) / 2;
      if (Y1 - Y0 < 1e-8) {
        continue;
      }
      while (nextStart < edgeCount && edges[STARTS[nextStart] * EDGE_FLOATS + 5] < YM) {
        ACTIVE.push(STARTS[nextStart++]);
      }
      for (let i = ACTIVE.length - 1; i >= 0; i--) {
        if (edges[ACTIVE[i] * EDGE_FLOATS + 6] <= YM) {
          ACTIVE[i] = ACTIVE[ACTIVE.length - 1];
          ACTIVE.pop();
        }
      }
      for (let i = 0; i < ACTIVE.length; i++) {
        KEYS[ACTIVE[i]] = _VectorRendererRules.edgeXAt(edges, ACTIVE[i], YM);
      }
      for (let i = 1; i < ACTIVE.length; i++) {
        const EDGE = ACTIVE[i], KEY = KEYS[EDGE];
        let j = i - 1;
        while (j >= 0 && KEYS[ACTIVE[j]] - KEY > 0) {
          ACTIVE[j + 1] = ACTIVE[j];
          j--;
        }
        ACTIVE[j + 1] = EDGE;
      }
      let winding = 0;
      let inside = false;
      let left = -1;
      for (let i = 0; i < ACTIVE.length; i++) {
        const EDGE = ACTIVE[i];
        const BEFORE = EVEN_ODD ? inside : winding !== 0;
        if (EVEN_ODD) {
          inside = !inside;
        } else {
          winding += edges[EDGE * EDGE_FLOATS + 4];
        }
        const AFTER = EVEN_ODD ? inside : winding !== 0;
        if (!BEFORE && AFTER) {
          left = EDGE;
        } else if (BEFORE && !AFTER && left >= 0) {
          if (outFloats + 12 > out.length) {
            out = T.out = _VectorRendererRules.growFloat64(out, outFloats + 12);
          }
          const AX = _VectorRendererRules.edgeXAt(edges, left, Y0), BX = _VectorRendererRules.edgeXAt(edges, EDGE, Y0), CX = _VectorRendererRules.edgeXAt(edges, EDGE, Y1), DX = _VectorRendererRules.edgeXAt(edges, left, Y1);
          out[outFloats] = AX;
          out[outFloats + 1] = Y0;
          out[outFloats + 2] = BX;
          out[outFloats + 3] = Y0;
          out[outFloats + 4] = CX;
          out[outFloats + 5] = Y1;
          out[outFloats + 6] = AX;
          out[outFloats + 7] = Y0;
          out[outFloats + 8] = CX;
          out[outFloats + 9] = Y1;
          out[outFloats + 10] = DX;
          out[outFloats + 11] = Y1;
          outFloats += 12;
          left = -1;
        }
      }
    }
    ACTIVE.length = 0;
    return outFloats / 2;
  }
  static clipContour(points, rule) {
    if (rule !== "nonzero" && rule !== "evenodd") {
      throw new TypeError("clip rule must be nonzero or evenodd");
    }
    if (!(points instanceof Float32Array) && !(points instanceof Float64Array) && !Array.isArray(points)) {
      throw new TypeError("Clip contour must be a flat numeric array of x/y pairs");
    }
    if (points.length % 2) {
      throw new RangeError("Clip contour needs x/y pairs");
    }
    const FLAT = Float32Array.from(points);
    if (FLAT.some((value) => !Number.isFinite(value))) {
      throw new TypeError("Clip contour coordinates must be finite");
    }
    const COUNT = FLAT.length / 2;
    if (COUNT > 256) {
      throw new RangeError("Retained clip contours support at most 256 authored points");
    }
    let end = COUNT;
    if (COUNT > 3 && FLAT[0] === FLAT[(COUNT - 1) * 2] && FLAT[1] === FLAT[(COUNT - 1) * 2 + 1]) {
      end--;
    }
    if (end < 3) {
      throw new RangeError("Clip contour requires at least three distinct points");
    }
    const CONTOUR = Array.from(
      {
        length: end
      },
      (_, i) => ({
        x: FLAT[i * 2],
        y: FLAT[i * 2 + 1]
      })
    );
    for (let i = 0; i < end; i++) {
      const A = CONTOUR[i], B = CONTOUR[(i + 1) % end];
      if (A.x === B.x && A.y === B.y) {
        throw new RangeError("Clip contour cannot contain consecutive duplicate points");
      }
    }
    const ORIENT = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x), ON = (a, b, p) => Math.abs(ORIENT(a, b, p)) < 1e-9 && p.x >= Math.min(a.x, b.x) - 1e-9 && p.x <= Math.max(a.x, b.x) + 1e-9 && p.y >= Math.min(a.y, b.y) - 1e-9 && p.y <= Math.max(a.y, b.y) + 1e-9;
    for (let i = 0; i < end; i++) {
      for (let j = i + 1; j < end; j++) {
        if (j === i + 1 || i === 0 && j === end - 1) {
          continue;
        }
        const A = CONTOUR[i], B = CONTOUR[(i + 1) % end], C = CONTOUR[j], D = CONTOUR[(j + 1) % end], O1 = ORIENT(A, B, C), O2 = ORIENT(A, B, D), O3 = ORIENT(C, D, A), O4 = ORIENT(C, D, B);
        if (O1 * O2 < 0 && O3 * O4 < 0 || ON(A, B, C) || ON(A, B, D) || ON(C, D, A) || ON(C, D, B)) {
          throw new RangeError("Retained clip contours must be simple and non-self-intersecting");
        }
      }
    }
    let area = 0;
    for (let i = 0; i < end; i++) {
      const A = CONTOUR[i], B = CONTOUR[(i + 1) % end];
      area += A.x * B.y - B.x * A.y;
    }
    if (Math.abs(area) < 1e-9) {
      throw new RangeError("Clip contour area must be nonzero");
    }
    const VERTEX_COUNT = _VectorRendererRules.tessellate([CONTOUR], rule);
    if (!VERTEX_COUNT) {
      throw new RangeError("Clip contour could not be tessellated");
    }
    if (VERTEX_COUNT / 3 > 16384) {
      throw new RangeError("Retained clip tessellation exceeds 16384 triangles");
    }
    return {
      flat: FLAT,
      triangles: new Float32Array(TESSELLATION.out.subarray(0, VERTEX_COUNT * 2))
    };
  }
  static convexContour(contour) {
    let sign = 0;
    for (let i = 0; i < contour.length; i++) {
      const A = contour[i], B = contour[(i + 1) % contour.length], C = contour[(i + 2) % contour.length], CROSS = (B.x - A.x) * (C.y - B.y) - (B.y - A.y) * (C.x - B.x);
      if (Math.abs(CROSS) < 1e-8) {
        continue;
      }
      const NEXT = Math.sign(CROSS);
      if (sign && NEXT !== sign) {
        return false;
      }
      sign = NEXT;
    }
    return sign !== 0;
  }
};
var VECTOR_RENDERER_ATLAS_REGIONS = Object.freeze([Object.freeze({ width: 1, height: 1 })]);
var IDENTITY2 = Object.freeze([1, 0, 0, 1, 0, 0]);
var EMPTY_OPTIONS = Object.freeze({});
var BLACK = Object.freeze([0, 0, 0, 1]);
var NO_RADIAL = Object.freeze([0, 0, 0, 0]);
var PRIMITIVE_CORNERS = Object.freeze([-1, -1, 1, -1, 1, 1, -1, 1]);
var DEPTH_FUNCTIONS = /* @__PURE__ */ new Set(["never", "less", "equal", "lequal", "greater", "notequal", "gequal", "always"]);
var VERTEX_BYTES = VECTOR_VERTEX_FLOATS * 4;
var MODE_POSED = 4;
var ARC_TOLERANCE = 0.125;
var MODE_PRIMITIVE = 5;
var POSED_CORNERS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 0],
  [1, 1],
  [0, 1]
];
var VERTEX_ATTRIBUTES = [
  { name: "a_position", size: 2, offset: 0 },
  { name: "a_uv", size: 2, offset: 8 },
  { name: "a_color", size: 4, offset: 16 },
  { name: "a_paint", size: 4, offset: 32 },
  { name: "a_radial", size: 4, offset: 48 },
  { name: "a_rect", size: 4, offset: 64 },
  { name: "a_depth", size: 1, offset: 80 }
];
var POSED_CORNER = `if(a_paint.z>3.5&&a_paint.z<4.5){vec4 row0;vec4 row1;vec4 pose;
poseEval(int(a_rect.w+0.5),int(a_rect.z+0.5),row0,row1,pose);
vec2 q=vec2(dot(row0.xy,a_position)+row0.z,dot(row1.xy,a_position)+row1.z);
position=vec2(a_radial.x*q.x+a_radial.z*q.y+a_rect.x,a_radial.y*q.x+a_radial.w*q.y+a_rect.y);
color.a*=pose.z;paint.z=0.0;radial=vec4(0.0);rect=vec4(0.0);}`;
var VERTEX2 = VectorRendererRules.vertexShader(false);
var CLIP_VERTEX = `attribute vec2 a_position;uniform mat3 u_projection;uniform mat3 u_transform;void main(){vec3 p=u_projection*u_transform*vec3(a_position,1.0);gl_Position=vec4(p.xy,0.0,1.0);}`;
var CLIP_FRAGMENT = "precision mediump float;void main(){gl_FragColor=vec4(1.0);}";
var FRAGMENT2 = VECTOR_FRAGMENT_SHADER(0);
var GROUP_FRAGMENT = `precision mediump float; uniform sampler2D u_texture;uniform float u_depthWrite;
${VECTOR_FRAGMENT_VARYINGS}
void main(){vec4 texel=texture2D(u_texture,v_uv);${VECTOR_FRAGMENT_FINISH}}`;
var PROGRAM_RESOLVE = Object.freeze({ program: true });
var EDGE_FLOATS = 7;
var TESSELLATION = {
  edges: new Float64Array(EDGE_FLOATS * 64),
  ys: new Float64Array(128),
  ySortScratch: new Float64Array(128),
  starts: new Int32Array(64),
  sortScratch: new Int32Array(64),
  active: [],
  keys: new Float64Array(64),
  out: new Float64Array(12 * 64)
};
var VectorRenderer = class {
  constructor(device, { initialVertices = 4096, maxVertices = 262144, glyphAtlas = null } = {}) {
    if (!device?.createPipeline || !device?.draw) {
      throw new TypeError("A WebGLDevice is required");
    }
    if (!Number.isSafeInteger(maxVertices) || maxVertices < 3 || !Number.isSafeInteger(initialVertices) || initialVertices < 3 || initialVertices > maxVertices) {
      throw new RangeError("3 <= initialVertices <= maxVertices is required");
    }
    if (initialVertices * VERTEX_BYTES > device.maxBufferBytes) {
      throw new RangeError("initial vector buffer exceeds the device byte limit");
    }
    this.device = device;
    this.gl = device.gl;
    this.canvas = device.canvas;
    this.glyphAtlas = glyphAtlas;
    this.maxVertices = Math.min(maxVertices, Math.floor(device.maxBufferBytes / VERTEX_BYTES));
    this.maxClipPlanes = Math.max(
      1,
      Math.min(32, device.gl.getParameter(device.gl.MAX_FRAGMENT_UNIFORM_VECTORS) - 2)
    );
    this.pipeline = device.createPipeline({
      vertex: VERTEX2,
      fragment: FRAGMENT2,
      stride: VERTEX_BYTES,
      attributes: VERTEX_ATTRIBUTES,
      uniforms: {
        u_projection: "matrix3fv",
        u_texture: "1i",
        u_depthWrite: "1f"
      }
    });
    this.posePipeline = null;
    this.poseBatch = null;
    this.clipSerial = 0;
    this.batchSerial = 0;
    this.planeScratch = new Float32Array(this.maxClipPlanes * 3);
    this.clipPipeline = device.createPipeline({
      vertex: CLIP_VERTEX,
      fragment: CLIP_FRAGMENT,
      stride: 8,
      attributes: [
        {
          name: "a_position",
          size: 2,
          offset: 0
        }
      ],
      uniforms: {
        u_projection: "matrix3fv",
        u_transform: "matrix3fv"
      }
    });
    this.buffer = device.createVertexBuffer({
      capacityBytes: initialVertices * VERTEX_BYTES
    });
    this.dynamicClipBuffer = device.createVertexBuffer({
      capacityBytes: 0
    });
    this.atlas = device.textureAtlas;
    this.whiteRegion = this.atlas.allocate(
      VECTOR_RENDERER_ATLAS_REGIONS[0].width,
      VECTOR_RENDERER_ATLAS_REGIONS[0].height
    );
    this.atlas.upload(
      this.whiteRegion,
      { ...VECTOR_RENDERER_ATLAS_REGIONS[0], data: new Uint8Array([255, 255, 255, 255]) },
      { premultiplied: true, extendEdges: true }
    );
    this.vertices = new Float32Array(initialVertices * VECTOR_VERTEX_FLOATS);
    this.count = 0;
    this.matrix = IDENTITY2.slice();
    this.stack = [];
    this.statePool = [];
    this.path = [];
    this.cursor = null;
    this.subpath = null;
    this.clips = [];
    this.groups = [];
    this.groupTargets = [];
    this.activeTarget = null;
    this.activePaint = null;
    this.activeRadial = false;
    this.activeWhiteFlash = false;
    this.activeGradient = null;
    this.paintTemplate = new Float32Array(12);
    this.flatUV = [0, 0];
    this.triangle = new Float64Array(6);
    this.quadCheck = {};
    this.poseBatchRecord = {
      owner: null,
      textures: null,
      programWidth: 1,
      planeKey: 0,
      planeCount: 0,
      planes: null,
      serial: 0
    };
    this.submitCall = {
      pipeline: null,
      buffer: null,
      count: 0,
      uniforms: null,
      textures: null,
      blend: "source-over",
      depth: null,
      stencil: false
    };
    this.submitTextures = [];
    this.posedUniforms = {
      u_projection: null,
      u_depthWrite: 0,
      u_program: 0,
      u_state: 1,
      u_overrides: 2,
      u_texture: 3,
      u_programWidth: 1,
      "u_planes[0]": null,
      u_planeCount: 0
    };
    this.flatUniforms = { u_projection: null, u_depthWrite: 0, u_texture: 0 };
    this.quadTint = [1, 1, 1, 1];
    this.quadMatrix = [1, 0, 0, 1, 0, 0];
    this.strokePoints = new Float64Array(64);
    this.strokeDirections = new Float64Array(64);
    this.strokeNormals = new Float64Array(64);
    this._setPaint(this.whiteRegion);
    this.blend = "source-over";
    this.depth = 0;
    this._depthPolicy = { test: false, write: false, func: "lequal" };
    this.stencilClips = [];
    this.clipPaths = /* @__PURE__ */ new Map();
    this.clipPathBytes = 0;
    this.stencilDepth = 0;
    this.stencilNeedsRebuild = false;
    this.state = "ready";
    this.unregisterBatcher = device.registerBatcher(() => {
      if (this.state === "ready" && this.device.active) {
        this._submit();
      }
    });
    this.onLost = () => {
      this.count = 0;
      this.poseBatch = null;
      this.stencilNeedsRebuild = this.stencilClips.length > 0;
    };
    this.onRestored = () => {
      if (this.state === "disposed") {
        return;
      }
      try {
        for (const RECORD of this.clipPaths.values()) {
          this.device.uploadVertices(RECORD.buffer, RECORD.triangles);
        }
      } catch {
        this.state = "failed";
      }
    };
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    this.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.projection = new Float32Array([2 / this.canvas.width, 0, 0, 0, -2 / this.canvas.height, 0, -1, 1, 1]);
    this.groupPipeline = null;
    try {
      this.groupPipeline = device.createPipeline({
        vertex: VERTEX2,
        fragment: GROUP_FRAGMENT,
        stride: VERTEX_BYTES,
        attributes: VERTEX_ATTRIBUTES,
        uniforms: {
          u_projection: "matrix3fv",
          u_texture: "1i",
          u_depthWrite: "1f"
        }
      });
    } catch (error) {
      try {
        this.dispose();
      } catch {
      }
      throw error;
    }
  }
  get clips() {
    return this._clips;
  }
  // Every change bumps the serial, so a batch can tell cheaply whether its clip may have changed.
  set clips(value) {
    this._clips = value;
    this.clipSerial++;
  }
  get depth() {
    return this._depth;
  }
  set depth(value) {
    if (!Number.isFinite(value) || value < -1 || value > 1) {
      throw new RangeError("depth must be in [-1,1]");
    }
    this._depth = value;
  }
  get depthTest() {
    return this._depthPolicy.test;
  }
  set depthTest(value) {
    if (typeof value !== "boolean") {
      throw new TypeError("depthTest must be a boolean");
    }
    this._setDepthPolicy({ ...this._depthPolicy, test: value });
  }
  get depthWrite() {
    return this._depthPolicy.write;
  }
  set depthWrite(value) {
    if (typeof value !== "boolean") {
      throw new TypeError("depthWrite must be a boolean");
    }
    this._setDepthPolicy({ ...this._depthPolicy, write: value });
  }
  get depthFunc() {
    return this._depthPolicy.func;
  }
  set depthFunc(value) {
    if (!DEPTH_FUNCTIONS.has(value)) {
      throw new TypeError("Unsupported depth function");
    }
    this._setDepthPolicy({ ...this._depthPolicy, func: value });
  }
  _setDepthPolicy(policy) {
    if (policy.test !== this._depthPolicy.test || policy.write !== this._depthPolicy.write || policy.func !== this._depthPolicy.func) {
      this._submit();
      this._depthPolicy = policy;
    }
  }
  _assertDepthTarget() {
    if ((this._depthPolicy.test || this._depthPolicy.write) && !this.device.activeDepthAvailable) {
      throw new Error("The active framebuffer has no depth attachment");
    }
  }
  _pushClip(contour) {
    this._clips.push(contour);
    this.clipSerial++;
  }
  _frame() {
    if (this.state !== "ready") {
      throw new Error(`VectorRenderer is ${this.state}`);
    }
    if (!this.device.active) {
      throw new Error("WebGLDevice.beginFrame is required");
    }
    this._assertDepthTarget();
    let group = null;
    for (let i = this.groups.length - 1; i >= 0; i--) {
      if (!this.groups[i].direct) {
        group = this.groups[i];
        break;
      }
    }
    if (group) {
      this._setProjection(group.bounds, group.target);
    } else {
      this._setProjection(null);
    }
    if (this.stencilNeedsRebuild) {
      this._rebuildStencil();
      this.stencilNeedsRebuild = false;
    }
  }
  _setProjection(bounds, target = null) {
    const W = target?.width ?? this.canvas.width, H = target?.height ?? this.canvas.height, X = bounds?.x ?? 0, Y = bounds?.y ?? 0;
    this.projection[0] = 2 / W;
    this.projection[1] = 0;
    this.projection[2] = 0;
    this.projection[3] = 0;
    this.projection[4] = -2 / H;
    this.projection[5] = 0;
    this.projection[6] = -1 - 2 * X / W;
    this.projection[7] = 1 + 2 * Y / H;
    this.projection[8] = 1;
  }
  beginPath() {
    this._frame();
    this.path = [];
    this.cursor = this.subpath = null;
  }
  moveTo(x, y) {
    this._frame();
    VectorRendererRules.finite(x, "x");
    VectorRendererRules.finite(y, "y");
    const P = VectorRendererRules.point(this.matrix, x, y);
    this.path.push([P]);
    this.cursor = this.subpath = P;
  }
  lineTo(x, y) {
    this._frame();
    VectorRendererRules.finite(x, "x");
    VectorRendererRules.finite(y, "y");
    if (!this.cursor) {
      return this.moveTo(x, y);
    }
    const P = VectorRendererRules.point(this.matrix, x, y);
    this.path[this.path.length - 1].push(P);
    this.cursor = P;
  }
  quadraticCurveTo(cx, cy, x, y, segments = 12) {
    this._curve(cx, cy, x, y, 0, 0, segments, false);
  }
  bezierCurveTo(a, b, c, d, x, y, segments = 16) {
    this._curve(a, b, c, d, x, y, segments, true);
  }
  /** Flattens a quadratic (control x1, y1; end x2, y2) or cubic (controls 1 and 2; end x3, y3) curve. */
  _curve(x1, y1, x2, y2, x3, y3, n, cubic) {
    this._frame();
    if (!Number.isSafeInteger(n) || n < 2 || n > 256) {
      throw new RangeError("curve segments must be 2..256");
    }
    if (!this.cursor) {
      return this.moveTo(x1, y1);
    }
    const M = this.matrix, START = this.cursor, P0X = M[0] * x1 + M[2] * y1 + M[4], P0Y = M[1] * x1 + M[3] * y1 + M[5], P1X = M[0] * x2 + M[2] * y2 + M[4], P1Y = M[1] * x2 + M[3] * y2 + M[5], P2X = cubic ? M[0] * x3 + M[2] * y3 + M[4] : 0, P2Y = cubic ? M[1] * x3 + M[3] * y3 + M[5] : 0, CONTOUR = this.path[this.path.length - 1];
    for (let i = 1; i <= n; i++) {
      const T = i / n, Q = 1 - T;
      let x;
      let y;
      if (cubic) {
        x = Q * Q * Q * START.x + 3 * Q * Q * T * P0X + 3 * Q * T * T * P1X + T * T * T * P2X;
        y = Q * Q * Q * START.y + 3 * Q * Q * T * P0Y + 3 * Q * T * T * P1Y + T * T * T * P2Y;
      } else {
        x = Q * Q * START.x + 2 * Q * T * P0X + T * T * P1X;
        y = Q * Q * START.y + 2 * Q * T * P0Y + T * T * P1Y;
      }
      CONTOUR.push({
        x,
        y
      });
    }
    this.cursor = CONTOUR[CONTOUR.length - 1];
  }
  closePath() {
    if (this.cursor && this.subpath) {
      const P = this.path.at(-1);
      if (P.at(-1) !== this.subpath) {
        P.push(this.subpath);
      }
      this.cursor = this.subpath;
    }
  }
  save() {
    this._frame();
    const STATE = this.statePool[this.stack.length] ??= {
      matrix: [1, 0, 0, 1, 0, 0],
      depth: 0,
      depthPolicy: null,
      clips: [],
      stencilClips: null
    };
    for (let i = 0; i < 6; i++) {
      STATE.matrix[i] = this.matrix[i];
    }
    STATE.depth = this.depth;
    STATE.depthPolicy = this._depthPolicy;
    STATE.clips.length = 0;
    for (let i = 0; i < this.clips.length; i++) {
      STATE.clips.push(this.clips[i]);
    }
    STATE.stencilClips = this.stencilClips;
    this.stack.push(STATE);
  }
  restore() {
    this._frame();
    const S = this.stack.pop();
    if (!S) {
      throw new Error("restore without save");
    }
    this.depth = S.depth;
    this._setDepthPolicy(S.depthPolicy);
    for (let i = 0; i < 6; i++) {
      this.matrix[i] = S.matrix[i];
    }
    const LIVE_CLIPS = this.clips;
    this.clips = S.clips;
    S.clips = LIVE_CLIPS;
    let sameStencil = S.stencilClips.length === this.stencilClips.length;
    for (let i = 0; sameStencil && i < S.stencilClips.length; i++) {
      sameStencil = S.stencilClips[i] === this.stencilClips[i];
    }
    if (!sameStencil) {
      this._submit();
      this.stencilClips = S.stencilClips;
      this._rebuildStencil();
    }
  }
  setTransform(a, b, c, d, e, f) {
    this._frame();
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || !Number.isFinite(d) || !Number.isFinite(e) || !Number.isFinite(f)) {
      const INDEX = [a, b, c, d, e, f].findIndex((n) => !Number.isFinite(n));
      throw new TypeError(`transform[${INDEX}] must be finite`);
    }
    const M = this.matrix;
    M[0] = a;
    M[1] = b;
    M[2] = c;
    M[3] = d;
    M[4] = e;
    M[5] = f;
  }
  transform(a, b, c, d, e, f) {
    const M = this.matrix;
    this.setTransform(
      M[0] * a + M[2] * b,
      M[1] * a + M[3] * b,
      M[0] * c + M[2] * d,
      M[1] * c + M[3] * d,
      M[0] * e + M[2] * f + M[4],
      M[1] * e + M[3] * f + M[5]
    );
  }
  translate(x, y) {
    this.transform(1, 0, 0, 1, x, y);
  }
  rotate(angle) {
    this.transform(Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0);
  }
  scale(x, y = x) {
    this.transform(x, 0, 0, y, 0, 0);
  }
  clipRect(x, y, width, height) {
    this._frame();
    if (width < 0 || height < 0) {
      throw new RangeError("clip size must be non-negative");
    }
    const CONTOUR = [
      VectorRendererRules.point(this.matrix, x, y),
      VectorRendererRules.point(this.matrix, x + width, y),
      VectorRendererRules.point(this.matrix, x + width, y + height),
      VectorRendererRules.point(this.matrix, x, y + height)
    ];
    if (width === 0 || height === 0) {
      this._pushClip(CONTOUR);
    } else {
      this._addConvexClip(CONTOUR);
    }
  }
  /** Add the current transformed path contours to the clip stack. */
  _addConvexClip(contour) {
    if (contour.length > 1024) {
      throw new RangeError("Dynamic convex clips support at most 1024 authored points");
    }
    if (!VectorRendererRules.convexContour(contour)) {
      throw new RangeError("clip() accepts convex contours; create a retained ClipPath for concave contours");
    }
    const AREA = contour.reduce(
      (sum, p, i) => sum + p.x * contour[(i + 1) % contour.length].y - contour[(i + 1) % contour.length].x * p.y,
      0
    );
    if (Math.abs(AREA) < 1e-9) {
      this._pushClip(contour);
      return;
    }
    const PLANE_COUNT = this.clips.reduce((sum, polygon) => sum + polygon.length, 0);
    if (PLANE_COUNT + contour.length > this.maxClipPlanes) {
      this._pushDynamicStencilClip(contour);
      return;
    }
    this._pushClip(contour);
  }
  _pushDynamicStencilClip(contour) {
    if (!this.device.activeStencilAvailable) {
      throw new Error(
        "Clip contours exceeding the mesh edge-plane limit require stencil; no fallback is available"
      );
    }
    if (this.stencilClips.length >= 255) {
      throw new RangeError("At most 255 nested stencil clips are supported");
    }
    const TRIANGLES = new Float32Array((contour.length - 2) * 6);
    let at = 0;
    for (let i = 1; i + 1 < contour.length; i++) {
      for (const P of [contour[0], contour[i], contour[i + 1]]) {
        TRIANGLES[at++] = P.x;
        TRIANGLES[at++] = P.y;
      }
    }
    this._submit();
    if (!this.stencilDepth) {
      this.device.clear({
        stencil: 0
      });
    }
    const ENTRY = {
      dynamic: true,
      triangles: TRIANGLES
    };
    this._drawStencilClip(ENTRY, this.stencilDepth);
    this.stencilClips = [...this.stencilClips, ENTRY];
    this.stencilDepth++;
  }
  clip(rule = "nonzero") {
    this._frame();
    if (rule !== "nonzero" && rule !== "evenodd") {
      throw new TypeError("rule must be nonzero or evenodd");
    }
    const CONTOURS = this.path.filter((path) => path.length >= 3).map(
      (path) => path.map((p) => ({
        ...p
      }))
    );
    if (!CONTOURS.length) {
      return;
    }
    if (CONTOURS.length !== 1) {
      throw new RangeError("clip() accepts one contour; use a retained ClipPath for multi-contour geometry");
    }
    const CONTOUR = CONTOURS[0];
    if (CONTOUR.length > 3 && CONTOUR[0].x === CONTOUR.at(-1).x && CONTOUR[0].y === CONTOUR.at(-1).y) {
      CONTOUR.pop();
    }
    this._addConvexClip(CONTOUR);
  }
  createClipPath(points, { rule = "nonzero" } = {}) {
    if (this.state !== "ready" || this.device.state !== "ready") {
      throw new Error("VectorRenderer is not ready");
    }
    if (this.device.active) {
      throw new Error("Create retained ClipPaths outside an active frame");
    }
    if (this.clipPaths.size >= 64) {
      throw new RangeError("At most 64 retained ClipPaths may be live");
    }
    const GEOMETRY = VectorRendererRules.clipContour(points, rule);
    if (this.clipPathBytes + GEOMETRY.triangles.byteLength > 16 * 1024 * 1024) {
      throw new RangeError("Retained ClipPaths exceed the 16 MiB budget");
    }
    const BUFFER = this.device.createVertexBuffer({
      capacityBytes: GEOMETRY.triangles.byteLength
    });
    try {
      this.device.uploadVertices(BUFFER, GEOMETRY.triangles);
    } catch (error) {
      this.device.deleteVertexBuffer(BUFFER);
      throw error;
    }
    const HANDLE = Object.freeze({
      renderer: this,
      buffer: BUFFER
    });
    this.clipPaths.set(HANDLE, {
      buffer: BUFFER,
      triangles: GEOMETRY.triangles,
      count: GEOMETRY.triangles.length / 2,
      byteLength: GEOMETRY.triangles.byteLength,
      contour: GEOMETRY.flat,
      rule
    });
    this.clipPathBytes += GEOMETRY.triangles.byteLength;
    return HANDLE;
  }
  deleteClipPath(handle) {
    const RECORD = this.clipPaths.get(handle);
    if (!RECORD) {
      return false;
    }
    const REFERENCED = this.stencilClips.some((entry) => entry.handle === handle) || this.stack.some((state) => state.stencilClips.some((entry) => entry.handle === handle)) || this.groups.some((group) => group.stencilClips?.some((entry) => entry.handle === handle));
    if (REFERENCED) {
      throw new Error("Remove a ClipPath from every saved clip stack before deleting it");
    }
    this.device.deleteVertexBuffer(RECORD.buffer);
    this.clipPaths.delete(handle);
    this.clipPathBytes -= RECORD.byteLength;
    return true;
  }
  clipPath(handle, { transform = null } = {}) {
    this._frame();
    const RECORD = this.clipPaths.get(handle);
    if (!RECORD) {
      throw new TypeError("ClipPath owned by this VectorRenderer is required");
    }
    if (!this.device.activeStencilAvailable) {
      throw new Error("Concave ClipPath requires an active stencil attachment; no fallback is available");
    }
    if (this.stencilClips.length >= 255) {
      throw new RangeError("At most 255 nested stencil ClipPaths are supported");
    }
    const LOCAL = transform ?? IDENTITY2;
    if (LOCAL.length !== 6 || Array.from(LOCAL).some((value) => !Number.isFinite(value))) {
      throw new TypeError("ClipPath transform needs six finite values");
    }
    const MATRIX = VectorRendererRules.compose(this.matrix, LOCAL);
    if (Math.abs(MATRIX[0] * MATRIX[3] - MATRIX[1] * MATRIX[2]) < 1e-12) {
      throw new RangeError("ClipPath transform must be invertible");
    }
    this._submit();
    if (!this.stencilDepth) {
      this.device.clear({
        stencil: 0
      });
    }
    const ENTRY = {
      handle,
      matrix: Float32Array.from(MATRIX)
    };
    this._drawStencilClip(ENTRY, this.stencilDepth);
    this.stencilClips = [...this.stencilClips, ENTRY];
    this.stencilDepth++;
  }
  _drawStencilClip(entry, ref) {
    let buffer;
    let count;
    let transform;
    if (entry.dynamic) {
      buffer = this.dynamicClipBuffer;
      this.device.uploadVertices(buffer, entry.triangles);
      count = entry.triangles.length / 2;
      transform = Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    } else {
      const RECORD = this.clipPaths.get(entry.handle);
      if (!RECORD) {
        throw new Error("A ClipPath in the active stack was deleted");
      }
      buffer = RECORD.buffer;
      count = RECORD.count;
      const M = entry.matrix;
      transform = Float32Array.from([M[0], M[1], 0, M[2], M[3], 0, M[4], M[5], 1]);
    }
    this.device.draw({
      pipeline: this.clipPipeline,
      buffer,
      count,
      uniforms: {
        u_projection: this.projection,
        u_transform: transform
      },
      blend: false,
      colorMask: [false, false, false, false],
      stencil: {
        func: "equal",
        ref,
        mask: 255,
        writeMask: 255,
        pass: "increment"
      }
    });
  }
  _rebuildStencil() {
    this.beforeStencilChange?.();
    if (!this.stencilClips.length) {
      this.stencilDepth = 0;
      this.stencilNeedsRebuild = false;
      return;
    }
    if (!this.device.activeStencilAvailable) {
      throw new Error("Saved concave ClipPath requires a stencil attachment");
    }
    this.device.clear({
      stencil: 0
    });
    this.stencilDepth = 0;
    for (const ENTRY of this.stencilClips) {
      this._drawStencilClip(ENTRY, this.stencilDepth);
      this.stencilDepth++;
    }
    this.stencilNeedsRebuild = false;
  }
  _clipTriangle(a, b, c, uv) {
    let poly = [a, b, c].map(
      (p, i) => uv ? {
        ...p,
        u: uv[i][0],
        v: uv[i][1]
      } : p
    );
    for (const CLIP of this.clips) {
      let orientation = 0;
      for (let i = 0; i < CLIP.length; i++) {
        orientation += CLIP[i].x * CLIP[(i + 1) % CLIP.length].y - CLIP[(i + 1) % CLIP.length].x * CLIP[i].y;
      }
      const DIRECTION = orientation >= 0 ? 1 : -1;
      for (let i = 0; i < CLIP.length; i++) {
        const P = CLIP[i], Q = CLIP[(i + 1) % CLIP.length], SIDE = (v) => DIRECTION * ((Q.x - P.x) * (v.y - P.y) - (Q.y - P.y) * (v.x - P.x)), OUT = [];
        let prev = poly.at(-1);
        let pv = SIDE(prev);
        for (const CUR of poly) {
          const CV = SIDE(CUR);
          if (pv < -1e-8 !== CV < -1e-8) {
            const T = pv / (pv - CV), VERTEX_LOCAL = {
              x: prev.x + (CUR.x - prev.x) * T,
              y: prev.y + (CUR.y - prev.y) * T
            };
            if (uv) {
              VERTEX_LOCAL.u = prev.u + (CUR.u - prev.u) * T;
              VERTEX_LOCAL.v = prev.v + (CUR.v - prev.v) * T;
            }
            OUT.push(VERTEX_LOCAL);
          }
          if (CV >= -1e-8) {
            OUT.push(CUR);
          }
          prev = CUR;
          pv = CV;
        }
        poly = OUT;
        if (!poly.length) {
          return poly;
        }
      }
    }
    return poly;
  }
  /** Makes room for `vertexCount` more vertices, submitting first when the buffer limit would be exceeded. */
  _reserve(vertexCount) {
    if (this.count + vertexCount > this.maxVertices) {
      this._submit();
    }
    if (!this.count) {
      this.batchSerial = this.clipSerial;
    }
    if ((this.count + vertexCount) * VECTOR_VERTEX_FLOATS > this.vertices.length) {
      const SIZE = Math.min(this.maxVertices, Math.max(this.count + vertexCount, this.count * 2));
      const NEXT = new Float32Array(SIZE * VECTOR_VERTEX_FLOATS);
      NEXT.set(this.vertices.subarray(0, this.count * VECTOR_VERTEX_FLOATS));
      this.vertices = NEXT;
    }
  }
  /** A batch holding posed sprites tests one plane set per fragment; CPU-clipped vertices must lie inside it. */
  _planesAllow() {
    const BATCH = this.poseBatch;
    if (!BATCH || BATCH.planeCount === 0 || BATCH.serial === this.clipSerial) {
      return true;
    }
    return CLIP_PLANES(this.clips, this.maxClipPlanes).key === BATCH.planeKey;
  }
  _emitTriangle(a, b, c, color, uv = null) {
    this._emit(a, b, c, VectorRendererRules.rgba(color), uv);
  }
  /**
   * Emits one triangle; the caller has validated `color`. Without a clip, uv or gradient (the common case of every
   * fill and stroke) the three vertices are written directly, without temporary arrays.
   */
  _emit(a, b, c, color, uv = null) {
    if (!this._planesAllow()) {
      this._submit();
    }
    if (!uv && !this.clips.length && !this.activeGradient) {
      this._reserve(3);
      const U = this.flatUV[0], V = this.flatUV[1];
      this._writeVertex(a.x, a.y, a.u ?? U, a.v ?? V, color);
      this._writeVertex(b.x, b.y, b.u ?? U, b.v ?? V, color);
      this._writeVertex(c.x, c.y, c.u ?? U, c.v ?? V, color);
      return;
    }
    if (this.activeGradient && !uv) {
      uv = [this._gradientUV(a), this._gradientUV(b), this._gradientUV(c)];
    }
    const POLY = this.clips.length ? this._clipTriangle(a, b, c, uv) : uv ? [a, b, c].map((point, i) => ({
      ...point,
      u: uv[i][0],
      v: uv[i][1]
    })) : [a, b, c];
    for (let i = 1; i + 1 < POLY.length; i++) {
      this._reserve(3);
      for (const POINT of [POLY[0], POLY[i], POLY[i + 1]]) {
        const K = this.count++ * VECTOR_VERTEX_FLOATS;
        this.vertices[K] = POINT.x;
        this.vertices[K + 1] = POINT.y;
        this.vertices[K + 2] = POINT.u ?? this.flatUV[0];
        this.vertices[K + 3] = POINT.v ?? this.flatUV[1];
        this.vertices.set(color, K + 4);
        this.vertices.set(this.paintTemplate, K + 8);
        this.vertices[K + 20] = this.depth;
      }
    }
  }
  /**
   * _emit for the triangle in `this.triangle` (ax, ay, bx, by, cx, cy; no uv): the common unclipped, ungradiented case
   * writes the vertices directly; otherwise three point objects go through _emit exactly as before.
   */
  _emitBufferedTriangle(color) {
    const T = this.triangle;
    if (!this.clips.length && !this.activeGradient) {
      if (!this._planesAllow()) {
        this._submit();
      }
      this._reserve(3);
      const U = this.flatUV[0], V = this.flatUV[1];
      this._writeVertex(T[0], T[1], U, V, color);
      this._writeVertex(T[2], T[3], U, V, color);
      this._writeVertex(T[4], T[5], U, V, color);
      return;
    }
    this._emit({ x: T[0], y: T[1] }, { x: T[2], y: T[3] }, { x: T[4], y: T[5] }, color);
  }
  _writeVertex(x, y, u, v, color) {
    const K = this.count++ * VECTOR_VERTEX_FLOATS, DATA = this.vertices;
    DATA[K] = x;
    DATA[K + 1] = y;
    DATA[K + 2] = u;
    DATA[K + 3] = v;
    DATA[K + 4] = color[0];
    DATA[K + 5] = color[1];
    DATA[K + 6] = color[2];
    DATA[K + 7] = color[3];
    DATA.set(this.paintTemplate, K + 8);
    DATA[K + 20] = this.depth;
  }
  _submit() {
    if (!this.count) {
      return;
    }
    this._assertDepthTarget();
    if (!this.poseBatch && !this.activeTarget && !this.device.activeRenderTarget && this.submitTriangles?.(this.vertices.subarray(0, this.count * VECTOR_VERTEX_FLOATS), this.count, {
      projection: this.projection,
      clips: [],
      stencilRef: this.stencilDepth || null,
      depthTest: this.depthTest,
      depthWrite: this.depthWrite,
      depthFunc: this.depthFunc,
      blend: this.blend
    })) {
      this.count = 0;
      return;
    }
    this.beforeSubmit?.();
    this.device.stats.vectorSubmissions++;
    const POSED = this.poseBatch;
    this.poseBatch = null;
    if (POSED) {
      POSED.owner.flushUpdates();
      this.posePipeline ??= this._createPosePipeline();
      this.planeScratch.fill(0);
      if (POSED.planes) {
        this.planeScratch.set(POSED.planes);
      }
    }
    this.device.uploadVertices(this.buffer, this.vertices.subarray(0, this.count * VECTOR_VERTEX_FLOATS));
    const CALL = this.submitCall, TEXTURES = this.submitTextures;
    TEXTURES.length = 0;
    if (POSED) {
      const UNIFORMS3 = this.posedUniforms;
      UNIFORMS3.u_projection = this.projection;
      UNIFORMS3.u_depthWrite = Number(this.depthWrite);
      UNIFORMS3.u_programWidth = POSED.programWidth;
      UNIFORMS3["u_planes[0]"] = this.planeScratch;
      UNIFORMS3.u_planeCount = POSED.planeCount;
      CALL.uniforms = UNIFORMS3;
      for (let i = 0; i < POSED.textures.length; i++) {
        TEXTURES.push(POSED.textures[i]);
      }
      TEXTURES.push(this.atlas.texture);
    } else {
      const UNIFORMS3 = this.flatUniforms;
      UNIFORMS3.u_projection = this.projection;
      UNIFORMS3.u_depthWrite = Number(this.depthWrite);
      CALL.uniforms = UNIFORMS3;
      TEXTURES.push(this.activeTarget ?? this.atlas.texture);
    }
    CALL.pipeline = POSED ? this.posePipeline : this.activeTarget ? this.groupPipeline : this.pipeline;
    CALL.buffer = this.buffer;
    CALL.count = this.count;
    CALL.textures = TEXTURES;
    CALL.blend = this.blend;
    CALL.depth = this._depthPolicy;
    CALL.stencil = this.stencilDepth ? STENCIL_EQUAL_API(this.stencilDepth) : false;
    try {
      this.device.draw(CALL);
    } finally {
      TEXTURES.length = 0;
      CALL.uniforms = CALL.textures = null;
      if (POSED) {
        POSED.owner = POSED.textures = POSED.planes = null;
      }
    }
    this.count = 0;
  }
  _createPosePipeline() {
    return this.device.createPipeline({
      vertex: VectorRendererRules.vertexShader(true),
      fragment: VECTOR_FRAGMENT_SHADER(this.maxClipPlanes),
      stride: VERTEX_BYTES,
      attributes: VERTEX_ATTRIBUTES,
      uniforms: {
        u_projection: "matrix3fv",
        u_program: "1i",
        u_state: "1i",
        u_overrides: "1i",
        u_texture: "1i",
        u_depthWrite: "1f",
        u_programWidth: "1i",
        "u_planes[0]": "3fv",
        u_planeCount: "1i"
      }
    });
  }
  // Only source-over and the additive 'lighter' are offered; a change submits what the other operation queued.
  setBlend(blend) {
    if (blend !== "source-over" && blend !== "lighter") {
      throw new RangeError("VectorRenderer supports only source-over and lighter blending");
    }
    if (blend !== this.blend) {
      this._submit();
      this.blend = blend;
    }
  }
  /**
   * Selects the atlas region later vertices sample. Paint is vertex data, so changing it never submits: only the
   * switch between the atlas and an offscreen group target (a different sampler) does.
   */
  _setPaint(region, { radial = false, whiteFlash = false, gradient = null } = EMPTY_OPTIONS) {
    if (this.activeTarget) {
      this._submit();
      this.activeTarget = null;
    }
    const RECT = region.uvRect, U = RECT[0], V = RECT[1], W = RECT[2], H = RECT[3], MODE = radial ? gradient?.radialEmpty ? 2 : 1 : gradient ? 3 : 0, PARAMS = radial ? gradient?.radialParams ?? NO_RADIAL : NO_RADIAL;
    this.activeRadial = radial;
    this.activeWhiteFlash = whiteFlash;
    this.activeGradient = gradient;
    this.activeRegion = region;
    this.flatUV[0] = U + W / 2;
    this.flatUV[1] = V + H / 2;
    const TEMPLATE = this.paintTemplate;
    TEMPLATE[0] = region.layer;
    TEMPLATE[1] = whiteFlash ? 1 : 0;
    TEMPLATE[2] = MODE;
    TEMPLATE[3] = region.filter === "nearest" ? 1 : 0;
    TEMPLATE[4] = PARAMS[0];
    TEMPLATE[5] = PARAMS[1];
    TEMPLATE[6] = PARAMS[2];
    TEMPLATE[7] = PARAMS[3];
    TEMPLATE[8] = U;
    TEMPLATE[9] = V;
    TEMPLATE[10] = W;
    TEMPLATE[11] = H;
  }
  /** Switches later vertices to plain per-vertex paint (no atlas region, gradient or group target). */
  _useVertexPaint(template, whiteFlash = false) {
    this._beginVertexPaint(whiteFlash);
    this.paintTemplate.set(template);
  }
  /** _useVertexPaint without the template copy: the caller writes `paintTemplate` itself. */
  _beginVertexPaint(whiteFlash) {
    if (this.activeTarget) {
      this._submit();
      this.activeTarget = null;
    }
    this.activeRegion = null;
    this.activeRadial = false;
    this.activeWhiteFlash = whiteFlash;
    this.activeGradient = null;
  }
  /**
   * Fills or strokes one analytic primitive: `matrix` maps the local square [-1,1]^2 to screen space (the caller
   * has applied the current transform) and `params` is [kind (0 ellipse, 1 rectangle, 2 line), stroke, width, option].
   */
  drawPrimitive({ matrix, color: colorValue, params }) {
    this._frame();
    const COLOR = VectorRendererRules.rgba(colorValue);
    if (matrix?.length !== 6 || params?.length !== 4) {
      throw new TypeError("drawPrimitive requires a 6-value matrix and 4 parameters");
    }
    for (let i = 0; i < 6; i++) {
      VectorRendererRules.finite(matrix[i], "drawPrimitive value");
    }
    for (let i = 0; i < 4; i++) {
      VectorRendererRules.finite(params[i], "drawPrimitive value");
    }
    const M = matrix, TEMPLATE = this.paintTemplate;
    this._beginVertexPaint(false);
    TEMPLATE[0] = 0;
    TEMPLATE[1] = 0;
    TEMPLATE[2] = MODE_PRIMITIVE;
    TEMPLATE[3] = 0;
    TEMPLATE[4] = params[0];
    TEMPLATE[5] = params[1];
    TEMPLATE[6] = params[2];
    TEMPLATE[7] = params[3];
    TEMPLATE[8] = M[0];
    TEMPLATE[9] = M[2];
    TEMPLATE[10] = M[1];
    TEMPLATE[11] = M[3];
    if (!this.clips.length) {
      for (let triangle = 0; triangle < 2; triangle++) {
        if (!this._planesAllow()) {
          this._submit();
        }
        this._reserve(3);
        for (let corner = 0; corner < 3; corner++) {
          const AT = (corner === 0 ? 0 : corner + triangle) * 2, X = PRIMITIVE_CORNERS[AT], Y = PRIMITIVE_CORNERS[AT + 1];
          this._writeVertex(M[0] * X + M[2] * Y + M[4], M[1] * X + M[3] * Y + M[5], X, Y, COLOR);
        }
      }
      return;
    }
    const CORNERS3 = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1]
    ];
    const WORLD = CORNERS3.map((corner) => VectorRendererRules.point(M, corner[0], corner[1]));
    this._emitTriangle(WORLD[0], WORLD[1], WORLD[2], COLOR, [CORNERS3[0], CORNERS3[1], CORNERS3[2]]);
    this._emitTriangle(WORLD[0], WORLD[2], WORLD[3], COLOR, [CORNERS3[0], CORNERS3[2], CORNERS3[3]]);
  }
  /**
   * Draws atlas rectangles in painter order. Run i places `localRects[i]` (x, y, width, height) on the current
   * transform composed with `matrix` and samples `uvRects[i]` of `layer`; uv and size may be negative for content that
   * was rendered rather than uploaded. With `pose` (a handle of a PoseRenderer, evaluated on the GPU from its
   * keyframe program) every run also follows the pose part `parts[i]`. All runs join the current batch, so one
   * blend/clip state is one draw whatever mix of sprites, shapes and glyphs it holds.
   */
  drawQuads({
    layer,
    uvRects,
    localRects,
    parts = null,
    pose = null,
    matrix = IDENTITY2,
    color = [1, 1, 1, 1],
    alpha = 1,
    whiteFlash = false,
    forceColor = false,
    filter = "linear",
    depthWriteAlphaThreshold = 0
  } = {}) {
    this._frame();
    const COUNT = uvRects?.length / 4;
    const CHECK = this.quadCheck;
    CHECK.layer = layer;
    CHECK.uvRects = uvRects;
    CHECK.localRects = localRects;
    CHECK.matrix = matrix;
    CHECK.color = color;
    CHECK.alpha = alpha;
    CHECK.filter = filter;
    CHECK.parts = parts;
    CHECK.pose = pose;
    CHECK.depthWriteAlphaThreshold = depthWriteAlphaThreshold;
    let normalized;
    try {
      normalized = VALIDATE_QUADS(CHECK);
    } finally {
      CHECK.uvRects = CHECK.localRects = CHECK.matrix = CHECK.color = CHECK.parts = CHECK.pose = null;
    }
    const TINT = this.quadTint, M = VectorRendererRules.composeInto(this.matrix, matrix, this.quadMatrix), TEMPLATE = this.paintTemplate;
    TINT[0] = normalized.color[0];
    TINT[1] = normalized.color[1];
    TINT[2] = normalized.color[2];
    TINT[3] = normalized.color[3] * normalized.alpha;
    this._beginVertexPaint(whiteFlash);
    TEMPLATE.fill(0);
    TEMPLATE[0] = layer + depthWriteAlphaThreshold * 0.49;
    TEMPLATE[1] = whiteFlash ? 1 : forceColor ? 2 : 0;
    TEMPLATE[3] = filter === "nearest" ? 1 : 0;
    TEMPLATE[10] = 1;
    TEMPLATE[11] = 1;
    if (pose === null) {
      if (parts !== null) {
        throw new TypeError("parts require a pose");
      }
      this.device.stats.spriteRuns += COUNT;
      for (let i = 0; i < COUNT; i++) {
        const AT = i * 4, LX = localRects[AT], LY = localRects[AT + 1], LW = localRects[AT + 2], LH = localRects[AT + 3], U = uvRects[AT], V = uvRects[AT + 1], UW = uvRects[AT + 2], VH = uvRects[AT + 3];
        if (!this.clips.length) {
          if (!this._planesAllow()) {
            this._submit();
          }
          const RX = LX + LW, BY = LY + LH, X0 = M[0] * LX + M[2] * LY + M[4], Y0 = M[1] * LX + M[3] * LY + M[5], X1 = M[0] * RX + M[2] * LY + M[4], Y1 = M[1] * RX + M[3] * LY + M[5], X2 = M[0] * RX + M[2] * BY + M[4], Y2 = M[1] * RX + M[3] * BY + M[5], X3 = M[0] * LX + M[2] * BY + M[4], Y3 = M[1] * LX + M[3] * BY + M[5];
          this._reserve(3);
          this._writeVertex(X0, Y0, U, V, TINT);
          this._writeVertex(X1, Y1, U + UW, V, TINT);
          this._writeVertex(X2, Y2, U + UW, V + VH, TINT);
          this._reserve(3);
          this._writeVertex(X0, Y0, U, V, TINT);
          this._writeVertex(X2, Y2, U + UW, V + VH, TINT);
          this._writeVertex(X3, Y3, U, V + VH, TINT);
          continue;
        }
        const CORNERS3 = [
          [VectorRendererRules.point(M, LX, LY), [U, V]],
          [VectorRendererRules.point(M, LX + LW, LY), [U + UW, V]],
          [VectorRendererRules.point(M, LX + LW, LY + LH), [U + UW, V + VH]],
          [VectorRendererRules.point(M, LX, LY + LH), [U, V + VH]]
        ];
        this._emitTriangle(CORNERS3[0][0], CORNERS3[1][0], CORNERS3[2][0], TINT, [
          CORNERS3[0][1],
          CORNERS3[1][1],
          CORNERS3[2][1]
        ]);
        this._emitTriangle(CORNERS3[0][0], CORNERS3[2][0], CORNERS3[3][0], TINT, [
          CORNERS3[0][1],
          CORNERS3[2][1],
          CORNERS3[3][1]
        ]);
      }
      return;
    }
    const OWNER = POSE_RENDERER_OF(pose);
    if (!OWNER || parts?.length !== COUNT) {
      throw new TypeError("A live pose handle and one part per run are required");
    }
    const DRAW = OWNER.resolve(pose, PROGRAM_RESOLVE);
    if (DRAW.kind !== "program") {
      throw new TypeError("Posed sprites require a keyframe program pose");
    }
    for (let i = 0; i < COUNT; i++) {
      if (!Number.isInteger(parts[i]) || parts[i] < 0 || parts[i] >= DRAW.partCount) {
        throw new RangeError("parts must be pose part indices");
      }
    }
    this._beginPosed(OWNER, DRAW);
    OWNER.noteDraw(pose);
    this.device.stats.spriteRuns += COUNT;
    for (let i = 0; i < COUNT; i++) {
      const AT = i * 4, LX = localRects[AT], LY = localRects[AT + 1], LW = localRects[AT + 2], LH = localRects[AT + 3], U = uvRects[AT], V = uvRects[AT + 1], UW = uvRects[AT + 2], VH = uvRects[AT + 3];
      this._reserve(6);
      const VERTICES = this.vertices;
      for (let corner = 0; corner < POSED_CORNERS.length; corner++) {
        const CX = POSED_CORNERS[corner][0], CY = POSED_CORNERS[corner][1];
        const K = this.count++ * VECTOR_VERTEX_FLOATS;
        VERTICES[K] = LX + CX * LW;
        VERTICES[K + 1] = LY + CY * LH;
        VERTICES[K + 2] = U + CX * UW;
        VERTICES[K + 3] = V + CY * VH;
        VERTICES[K + 4] = TINT[0];
        VERTICES[K + 5] = TINT[1];
        VERTICES[K + 6] = TINT[2];
        VERTICES[K + 7] = TINT[3];
        VERTICES[K + 8] = TEMPLATE[0];
        VERTICES[K + 9] = TEMPLATE[1];
        VERTICES[K + 10] = MODE_POSED;
        VERTICES[K + 11] = TEMPLATE[3];
        VERTICES[K + 12] = M[0];
        VERTICES[K + 13] = M[1];
        VERTICES[K + 14] = M[2];
        VERTICES[K + 15] = M[3];
        VERTICES[K + 16] = M[4];
        VERTICES[K + 17] = M[5];
        VERTICES[K + 18] = DRAW.row;
        VERTICES[K + 19] = parts[i];
        VERTICES[K + 20] = this.depth;
      }
    }
  }
  /** Joins or opens the batch's posed section: one pose texture set and one clip plane set per draw. */
  _beginPosed(owner, draw) {
    const PLANES = CLIP_PLANES(this.clips, this.maxClipPlanes), BATCH = this.poseBatch;
    let otherTextures = false;
    if (BATCH) {
      for (let i = 0; i < BATCH.textures.length; i++) {
        otherTextures ||= BATCH.textures[i] !== draw.textures[i];
      }
    }
    if (BATCH && (BATCH.owner !== owner || otherTextures || BATCH.planeKey !== PLANES.key && BATCH.planeCount + PLANES.count > 0)) {
      this._submit();
    } else if (!BATCH && this.count && PLANES.count > 0 && this.batchSerial !== this.clipSerial) {
      this._submit();
    }
    if (!this.poseBatch) {
      const NEXT = this.poseBatchRecord;
      NEXT.owner = owner;
      NEXT.textures = draw.textures;
      NEXT.programWidth = draw.programWidth;
      NEXT.planeKey = PLANES.key;
      NEXT.planeCount = PLANES.count;
      NEXT.planes = PLANES.values;
      NEXT.serial = this.clipSerial;
      this.poseBatch = NEXT;
    }
  }
  _useTarget(target) {
    if (this.activeTarget !== target) {
      this._submit();
    }
    this.activeTarget = target;
    this.activeRegion = null;
    this.activeRadial = false;
    this.activeWhiteFlash = false;
    this.activeGradient = null;
    this.flatUV[0] = 0;
    this.flatUV[1] = 0;
    this.paintTemplate.fill(0);
    this.paintTemplate[10] = 1;
    this.paintTemplate[11] = 1;
  }
  fill(colorValue = BLACK, rule = "nonzero") {
    this._frame();
    if (rule !== "nonzero" && rule !== "evenodd") {
      throw new TypeError("rule must be nonzero or evenodd");
    }
    this._setPaint(this.whiteRegion);
    this.device.stats.pathTessellations++;
    const COL = VectorRendererRules.rgba(colorValue);
    this._emitTessellation(VectorRendererRules.tessellate(this.path, rule), COL);
  }
  fillRadialGradient(gradient) {
    this._frame();
    if (!gradient?.region || !gradient.matrixInverse || !Number.isFinite(gradient.radialScale) || gradient.radialScale <= 0 || !Array.isArray(gradient.radialParams) || gradient.radialParams.length !== 4 || gradient.radialParams.some((value) => !Number.isFinite(value))) {
      throw new TypeError("valid two-circle radial gradient texture and transform are required");
    }
    this._setPaint(gradient.region, {
      radial: true,
      whiteFlash: gradient.whiteFlash,
      gradient
    });
    this.device.stats.pathTessellations++;
    const VERTEX_COUNT = VectorRendererRules.tessellate(this.path, gradient.rule ?? "nonzero");
    this._emitTessellation(VERTEX_COUNT, VERTEX_COUNT ? VectorRendererRules.rgba(gradient.color) : gradient.color);
  }
  fillLinearGradient(gradient) {
    this._frame();
    if (!gradient?.region || !gradient.matrixInverse || ![gradient.x0, gradient.y0, gradient.x1, gradient.y1].every(Number.isFinite)) {
      throw new TypeError("valid linear gradient texture and transform are required");
    }
    this._setPaint(gradient.region, {
      whiteFlash: gradient.whiteFlash,
      gradient
    });
    const VERTEX_COUNT = VectorRendererRules.tessellate(this.path, gradient.rule ?? "nonzero");
    this._emitTessellation(VERTEX_COUNT, VERTEX_COUNT ? VectorRendererRules.rgba(gradient.color) : gradient.color);
  }
  /** Emits the triangles the last tessellate() call left in its output buffer. */
  _emitTessellation(vertexCount, color) {
    const OUT = TESSELLATION.out;
    for (let i = 0; i + 2 < vertexCount; i += 3) {
      const AT = i * 2;
      const TRIANGLE = this.triangle;
      TRIANGLE[0] = OUT[AT];
      TRIANGLE[1] = OUT[AT + 1];
      TRIANGLE[2] = OUT[AT + 2];
      TRIANGLE[3] = OUT[AT + 3];
      TRIANGLE[4] = OUT[AT + 4];
      TRIANGLE[5] = OUT[AT + 5];
      this._emitBufferedTriangle(color);
    }
  }
  _gradientUV(p) {
    const G = this.activeGradient, M = G.matrixInverse, X = M[0] * p.x + M[2] * p.y + M[4], Y = M[1] * p.x + M[3] * p.y + M[5];
    if (this.activeRadial) {
      return [(X - G.x0) / G.radialScale, (Y - G.y0) / G.radialScale];
    }
    const DX = G.x1 - G.x0, DY = G.y1 - G.y0, DENOM = DX * DX + DY * DY;
    return [DENOM ? ((X - G.x0) * DX + (Y - G.y0) * DY) / DENOM : 1, 0.5];
  }
  stroke(colorValue = BLACK, width = 1, { lineCap = "butt", lineJoin = "miter", miterLimit = 10 } = EMPTY_OPTIONS, gradient = null) {
    this._frame();
    this._setPaint(gradient?.region ?? this.whiteRegion, {
      radial: gradient?.kind === "radial",
      whiteFlash: gradient?.whiteFlash ?? false,
      gradient
    });
    this.device.stats.pathStrokeBuilds++;
    const TRIANGLE = this.triangle;
    colorValue = VectorRendererRules.rgba(colorValue);
    if (!Number.isFinite(width) || width <= 0) {
      throw new RangeError("line width must be positive");
    }
    if (lineCap !== "butt" && lineCap !== "round" && lineCap !== "square" || lineJoin !== "miter" && lineJoin !== "round" && lineJoin !== "bevel" || !Number.isFinite(miterLimit) || miterLimit <= 0) {
      throw new TypeError("invalid stroke style");
    }
    const HALF = width / 2, ARC_STEP = HALF > ARC_TOLERANCE ? Math.min(Math.PI / 2, 2 * Math.acos(1 - ARC_TOLERANCE / HALF)) : Math.PI / 2;
    for (let s = 0; s < this.path.length; s++) {
      const SOURCE = this.path[s];
      if (SOURCE.length * 2 > this.strokePoints.length) {
        const SIZE = Math.max(SOURCE.length * 2, this.strokePoints.length * 2);
        this.strokePoints = new Float64Array(SIZE);
        this.strokeDirections = new Float64Array(SIZE);
        this.strokeNormals = new Float64Array(SIZE);
      }
      const POINTS = this.strokePoints, DIRS = this.strokeDirections, NORMALS = this.strokeNormals;
      let length = 0;
      for (let i = 0; i < SOURCE.length; i++) {
        const P = SOURCE[i];
        if (!i || P.x !== SOURCE[i - 1].x || P.y !== SOURCE[i - 1].y) {
          POINTS[length * 2] = P.x;
          POINTS[length * 2 + 1] = P.y;
          length++;
        }
      }
      if (length < 2) {
        continue;
      }
      const CLOSED = length > 2 && POINTS[0] === POINTS[(length - 1) * 2] && POINTS[1] === POINTS[(length - 1) * 2 + 1];
      if (CLOSED) {
        length--;
      }
      const COUNT = CLOSED ? length : length - 1;
      for (let i = 0; i < COUNT; i++) {
        const A = i * 2, B = (i + 1) % length * 2, DX = POINTS[B] - POINTS[A], DY = POINTS[B + 1] - POINTS[A + 1], L = Math.hypot(DX, DY);
        if (!L) {
          DIRS[i * 2] = DIRS[i * 2 + 1] = NORMALS[i * 2] = NORMALS[i * 2 + 1] = 0;
          continue;
        }
        DIRS[i * 2] = DX / L;
        DIRS[i * 2 + 1] = DY / L;
        NORMALS[i * 2] = -DY / L * HALF;
        NORMALS[i * 2 + 1] = DX / L * HALF;
      }
      for (let i = 0; i < COUNT; i++) {
        const A = i * 2, B = (i + 1) % length * 2, DIR_X = DIRS[i * 2], DIR_Y = DIRS[i * 2 + 1], NX = NORMALS[i * 2], NY = NORMALS[i * 2 + 1];
        if (!DIR_X && !DIR_Y) {
          continue;
        }
        const EXTEND = !CLOSED && lineCap === "square" && (i === 0 || i === COUNT - 1) ? HALF : 0, AX = POINTS[A] - DIR_X * EXTEND, AY = POINTS[A + 1] - DIR_Y * EXTEND, BX = POINTS[B] + DIR_X * EXTEND, BY = POINTS[B + 1] + DIR_Y * EXTEND;
        TRIANGLE[0] = AX + NX;
        TRIANGLE[1] = AY + NY;
        TRIANGLE[2] = BX + NX;
        TRIANGLE[3] = BY + NY;
        TRIANGLE[4] = BX - NX;
        TRIANGLE[5] = BY - NY;
        this._emitBufferedTriangle(colorValue);
        TRIANGLE[0] = AX + NX;
        TRIANGLE[1] = AY + NY;
        TRIANGLE[2] = BX - NX;
        TRIANGLE[3] = BY - NY;
        TRIANGLE[4] = AX - NX;
        TRIANGLE[5] = AY - NY;
        this._emitBufferedTriangle(colorValue);
      }
      const JOIN_START = CLOSED ? 0 : 1, JOIN_END = CLOSED ? length : length - 1;
      for (let i = JOIN_START; i < JOIN_END; i++) {
        const PREV = (i - 1 + COUNT) % COUNT * 2, NEXT = i % COUNT * 2, V = i % length * 2, VX = POINTS[V], VY = POINTS[V + 1], D0X = DIRS[PREV], D0Y = DIRS[PREV + 1], D1X = DIRS[NEXT], D1Y = DIRS[NEXT + 1], N0X = NORMALS[PREV], N0Y = NORMALS[PREV + 1], N1X = NORMALS[NEXT], N1Y = NORMALS[NEXT + 1], CROSS = D0X * D1Y - D0Y * D1X;
        if (Math.abs(CROSS) < 1e-8) {
          continue;
        }
        const SIGN = CROSS > 0 ? -1 : 1, AX = VX + N0X * SIGN, AY = VY + N0Y * SIGN, BX = VX + N1X * SIGN, BY = VY + N1Y * SIGN;
        if (lineJoin === "round") {
          const START = Math.atan2(AY - VY, AX - VX);
          let sweep = Math.atan2(BY - VY, BX - VX) - START;
          while (sweep > Math.PI) {
            sweep -= Math.PI * 2;
          }
          while (sweep < -Math.PI) {
            sweep += Math.PI * 2;
          }
          const STEPS = Math.max(1, Math.ceil(Math.abs(sweep) / ARC_STEP));
          let previousX = AX, previousY = AY;
          for (let j = 1; j <= STEPS; j++) {
            const T = START + sweep * j / STEPS, X = VX + Math.cos(T) * HALF, Y = VY + Math.sin(T) * HALF;
            TRIANGLE[0] = VX;
            TRIANGLE[1] = VY;
            TRIANGLE[2] = previousX;
            TRIANGLE[3] = previousY;
            TRIANGLE[4] = X;
            TRIANGLE[5] = Y;
            this._emitBufferedTriangle(colorValue);
            previousX = X;
            previousY = Y;
          }
        } else if (lineJoin === "miter") {
          const MX = N0X * SIGN + N1X * SIGN, MY = N0Y * SIGN + N1Y * SIGN, ML = Math.hypot(MX, MY), DENOM = ML ? MX / ML * (N1X * SIGN) + MY / ML * (N1Y * SIGN) : 0, MITER = DENOM ? HALF / DENOM : Infinity;
          if (Number.isFinite(MITER) && Math.abs(MITER) <= HALF * miterLimit) {
            TRIANGLE[0] = AX;
            TRIANGLE[1] = AY;
            TRIANGLE[2] = VX + MX / ML * MITER;
            TRIANGLE[3] = VY + MY / ML * MITER;
            TRIANGLE[4] = BX;
            TRIANGLE[5] = BY;
            this._emitBufferedTriangle(colorValue);
          } else {
            TRIANGLE[0] = VX;
            TRIANGLE[1] = VY;
            TRIANGLE[2] = AX;
            TRIANGLE[3] = AY;
            TRIANGLE[4] = BX;
            TRIANGLE[5] = BY;
            this._emitBufferedTriangle(colorValue);
          }
        } else {
          TRIANGLE[0] = VX;
          TRIANGLE[1] = VY;
          TRIANGLE[2] = AX;
          TRIANGLE[3] = AY;
          TRIANGLE[4] = BX;
          TRIANGLE[5] = BY;
          this._emitBufferedTriangle(colorValue);
        }
      }
      if (!CLOSED && lineCap === "round") {
        const CAP_STEPS = Math.max(2, Math.ceil(Math.PI / ARC_STEP));
        for (let cap = 0; cap < 2; cap++) {
          const SEGMENT = cap === 0 ? 0 : (COUNT - 1) * 2, ANGLE = Math.atan2(DIRS[SEGMENT + 1], DIRS[SEGMENT]) + (cap === 0 ? Math.PI : 0), V = SEGMENT === 0 ? 0 : (length - 1) * 2, VX = POINTS[V], VY = POINTS[V + 1], START = ANGLE - Math.PI / 2;
          let previousX = 0, previousY = 0;
          for (let j = 0; j <= CAP_STEPS; j++) {
            const T = START + Math.PI * j / CAP_STEPS, X = VX + Math.cos(T) * HALF, Y = VY + Math.sin(T) * HALF;
            if (j) {
              TRIANGLE[0] = VX;
              TRIANGLE[1] = VY;
              TRIANGLE[2] = previousX;
              TRIANGLE[3] = previousY;
              TRIANGLE[4] = X;
              TRIANGLE[5] = Y;
              this._emitBufferedTriangle(colorValue);
            }
            previousX = X;
            previousY = Y;
          }
        }
      }
    }
  }
  polygon(points, colorValue = [0, 0, 0, 1]) {
    this.beginPath();
    points.forEach((p, i) => i ? this.lineTo(p[0], p[1]) : this.moveTo(p[0], p[1]));
    this.closePath();
    this.fill(colorValue);
  }
  /** Submit the caller's authored fan topology directly, including clipping. */
  triangleFan(points, colorValue = [1, 1, 1, 1]) {
    this._frame();
    if (!points || points.length < 3) {
      return;
    }
    this._setPaint(this.whiteRegion);
    const M = this.matrix, ANCHOR = VectorRendererRules.point(M, points[0][0], points[0][1]);
    let previous = VectorRendererRules.point(M, points[1][0], points[1][1]);
    for (let i = 2; i < points.length; i++) {
      const CURRENT = VectorRendererRules.point(M, points[i][0], points[i][1]);
      this._emitTriangle(ANCHOR, previous, CURRENT, colorValue);
      previous = CURRENT;
    }
  }
  fillText(text, x, y, options = {}) {
    this._frame();
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorRenderer(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    return this.glyphAtlas.fillText(this, text, x, y, options);
  }
  strokeText(text, x, y, options = {}) {
    this._frame();
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorRenderer(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    return this.glyphAtlas.strokeText(this, text, x, y, options);
  }
  measureText(text, options = {}) {
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorRenderer(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    return this.glyphAtlas.measureText(text, options);
  }
  /** `region` is the glyph atlas region (its layer selects the page); `uv` is already in array coordinates. */
  drawGlyphQuad(region, x, y, width, height, uv, colorValue) {
    this._frame();
    this._setPaint(region);
    const A = {
      ...VectorRendererRules.point(this.matrix, x, y)
    }, B = {
      ...VectorRendererRules.point(this.matrix, x + width, y)
    }, C = {
      ...VectorRendererRules.point(this.matrix, x + width, y + height)
    }, D = {
      ...VectorRendererRules.point(this.matrix, x, y + height)
    };
    this._emitTriangle(A, B, C, colorValue, [
      [uv.u0, uv.v0],
      [uv.u1, uv.v0],
      [uv.u1, uv.v1]
    ]);
    this._emitTriangle(A, C, D, colorValue, [
      [uv.u0, uv.v0],
      [uv.u1, uv.v1],
      [uv.u0, uv.v1]
    ]);
  }
  flush() {
    this._frame();
    this.device.stats.vectorFlushCalls++;
    this._submit();
  }
  beginGroup(opacity = 1, bounds = null) {
    this._frame();
    opacity = CLAMP_ALPHA(opacity, "group opacity");
    this._submit();
    if (opacity === 1) {
      this.groups.push({
        direct: true
      });
      return;
    }
    if (this.depthTest || this.depthWrite) {
      throw new Error("Opacity groups require depth testing and writes to be disabled");
    }
    const REQUESTED = bounds ?? {
      x: 0,
      y: 0,
      width: this.canvas.width,
      height: this.canvas.height
    };
    for (const KEY of ["x", "y", "width", "height"]) {
      if (!Number.isFinite(REQUESTED[KEY])) {
        throw new TypeError(`group bounds.${KEY} must be finite`);
      }
    }
    if (REQUESTED.width <= 0 || REQUESTED.height <= 0) {
      throw new RangeError("group bounds must have positive size");
    }
    const X = Math.max(0, Math.floor(REQUESTED.x)), Y = Math.max(0, Math.floor(REQUESTED.y)), RIGHT = Math.min(this.canvas.width, Math.ceil(REQUESTED.x + REQUESTED.width)), BOTTOM = Math.min(this.canvas.height, Math.ceil(REQUESTED.y + REQUESTED.height)), WIDTH = RIGHT - X, HEIGHT = BOTTOM - Y;
    if (WIDTH <= 0 || HEIGHT <= 0) {
      this.groups.push({
        direct: true,
        empty: true
      });
      return;
    }
    const DEPTH = this.groups.filter((g) => !g.direct).length;
    let target = this.groupTargets[DEPTH];
    const ALLOCATION = (n) => Math.min(this.device.maxTextureSize, 2 ** Math.ceil(Math.log2(n))), NEED_W = ALLOCATION(WIDTH), NEED_H = ALLOCATION(HEIGHT), NEED_STENCIL = this.device.stencilAvailable;
    if (!target || target.width < WIDTH || target.height < HEIGHT || Boolean(this.device.renderTargets.get(target)?.stencil) !== NEED_STENCIL) {
      if (target) {
        this.device.deleteRenderTarget(target);
      }
      target = this.groupTargets[DEPTH] = this.device.createRenderTarget(NEED_W, NEED_H, {
        filter: "nearest",
        stencil: NEED_STENCIL
      });
    }
    const GROUP = {
      target,
      opacity,
      bounds: {
        x: X,
        y: Y,
        width: WIDTH,
        height: HEIGHT
      },
      matrix: this.matrix.slice(),
      clips: this.clips,
      stencilClips: this.stencilClips.slice(),
      projection: this.projection.slice()
    };
    this.device.bindRenderTarget(target);
    this.groups.push(GROUP);
    this._setProjection(GROUP.bounds, target);
    this.device.clear({
      color: [0, 0, 0, 0],
      ...this.device.activeStencilAvailable ? {
        stencil: 0
      } : {}
    });
    this.stencilDepth = 0;
    if (this.stencilClips.length) {
      this._rebuildStencil();
    }
    this.clips = [
      ...this.clips,
      [
        {
          x: X,
          y: Y
        },
        {
          x: RIGHT,
          y: Y
        },
        {
          x: RIGHT,
          y: BOTTOM
        },
        {
          x: X,
          y: BOTTOM
        }
      ]
    ];
  }
  endGroup() {
    this._frame();
    const GROUP = this.groups.pop();
    if (!GROUP) {
      throw new Error("endGroup without beginGroup");
    }
    this._submit();
    if (GROUP.direct) {
      return;
    }
    this.device.unbindRenderTarget(GROUP.target);
    this.matrix = GROUP.matrix;
    this.clips = GROUP.clips;
    this.stencilClips = GROUP.stencilClips;
    this.stencilDepth = this.stencilClips.length;
    this.projection.set(GROUP.projection);
    this._useTarget(GROUP.target);
    const { x: X, y: Y, width: WIDTH, height: HEIGHT } = GROUP.bounds, U = WIDTH / GROUP.target.width, V = HEIGHT / GROUP.target.height, A = {
      x: X,
      y: Y
    }, B = {
      x: X + WIDTH,
      y: Y
    }, C = {
      x: X + WIDTH,
      y: Y + HEIGHT
    }, D = {
      x: X,
      y: Y + HEIGHT
    }, ALPHA = [1, 1, 1, GROUP.opacity];
    this._emitTriangle(A, B, C, ALPHA, [
      [0, 1],
      [U, 1],
      [U, 1 - V]
    ]);
    this._emitTriangle(A, C, D, ALPHA, [
      [0, 1],
      [U, 1 - V],
      [0, 1 - V]
    ]);
    this._submit();
    this._setPaint(this.whiteRegion);
  }
  dispose() {
    if (this.state === "disposed") {
      return;
    }
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.count = 0;
    for (const TARGET of this.groupTargets) {
      this.device.deleteRenderTarget(TARGET);
    }
    for (const RECORD of this.clipPaths.values()) {
      this.device.deleteVertexBuffer(RECORD.buffer);
    }
    this.clipPaths.clear();
    this.clipPathBytes = 0;
    this.device.deleteVertexBuffer(this.dynamicClipBuffer);
    this.device.deleteVertexBuffer(this.buffer);
    this.device.deletePipeline(this.clipPipeline);
    this.device.deletePipeline(this.groupPipeline);
    this.device.deletePipeline(this.pipeline);
    if (this.posePipeline) {
      this.device.deletePipeline(this.posePipeline);
    }
    this.unregisterBatcher();
    if (this.whiteRegion && this.device.state === "ready") {
      this.atlas.release(this.whiteRegion);
    }
    this.buffer = this.dynamicClipBuffer = this.clipPipeline = this.groupPipeline = this.posePipeline = this.pipeline = this.whiteRegion = null;
    this.state = "disposed";
  }
};

// modules/rendering/mesh-detail.js
var MESH_DETAIL = `
uniform sampler2D u_detailTexture;
uniform vec4 u_detailRect;
uniform vec2 u_detailRepeat;
uniform float u_detailRowStep;
uniform vec3 u_detailSun;
varying vec3 v_detail;
vec4 shadeMeshDetail(vec4 color){
    if(v_detail.z>.5 || color.a<.02) return color;
    vec2 local=v_detail.xy/u_detailRepeat;
    vec2 uv=u_detailRect.xy+fract(local)*u_detailRect.zw;
    vec2 row=vec2(0.0,u_detailRowStep);
    vec3 detail=texture2D(u_detailTexture,uv).rgb;
    vec3 normal=normalize(texture2D(u_detailTexture,uv+row).rgb*2.0-1.0);
    vec3 orm=texture2D(u_detailTexture,uv+row*2.0).rgb;
    vec3 sun=normalize(u_detailSun);
    float footprint=max(length(dFdx(local)),length(dFdy(local)));
    float weight=1.0-smoothstep(.18,.8,footprint);
    float relief=(dot(normal,sun)-sun.z)*.42;
    vec3 halfVector=normalize(sun+vec3(0.0,0.0,1.0));
    float sheen=pow(max(0.0,dot(normal,halfVector)),mix(36.0,8.0,orm.g))*(1.0-orm.g)*(.031+orm.b*.11);
    vec3 result=clamp(color.rgb*(1.0+weight*((detail-.5)*.85+relief+(orm.r-.94)*.24))+
        vec3(sheen*color.a*weight),0.0,color.a);
    return vec4(result,color.a);
}`;

// modules/rendering/paint-regions.js
var PaintRegions = class _PaintRegions {
  static validatePaintRegionName(name) {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(name)) {
      throw new TypeError("A paint region requires a stable name");
    }
    return name;
  }
  static validatePaintRegionData(data, vertexCount, indices) {
    if (data === void 0) {
      return;
    }
    if (!data || Object.keys(data).length !== 2 || !Array.isArray(data.names) || !data.names.length || data.names.length > MAX_PAINT_REGIONS || new Set(data.names).size !== data.names.length || !(data.indices instanceof Uint16Array) || data.indices.length !== vertexCount) {
      throw new TypeError("Named paint regions require 1..8 unique names and one Uint16 index per vertex");
    }
    data.names.forEach(_PaintRegions.validatePaintRegionName);
    if (data.indices.some((index) => index > data.names.length)) {
      throw new RangeError("Vertex paint region index exceeds its names");
    }
    for (let offset = 0; offset < (indices?.length ?? vertexCount); offset += 3) {
      const A = data.indices[indices?.[offset] ?? offset], B = data.indices[indices?.[offset + 1] ?? offset + 1], C = data.indices[indices?.[offset + 2] ?? offset + 2];
      if (A !== B || A !== C) {
        throw new TypeError("A painted triangle must belong to one region");
      }
    }
  }
  // RGB replacement only: original vertex alpha and all later tint/opacity/flash stages survive.
  static packPaintRegions(names, overrides, output) {
    output.fill(0);
    if (overrides === null || overrides === void 0) {
      return output;
    }
    if (typeof overrides !== "object" || Array.isArray(overrides)) {
      throw new TypeError("paintRegions must be a name-to-RGB object or null");
    }
    for (const NAME in overrides) {
      if (!Object.hasOwn(overrides, NAME)) {
        continue;
      }
      const RGB = overrides[NAME];
      const INDEX = names.indexOf(NAME);
      if (INDEX < 0) {
        throw new TypeError("Unknown paint region: " + NAME);
      }
      if (!(Array.isArray(RGB) || RGB instanceof Float32Array) || RGB.length !== 3 || !Number.isFinite(RGB[0]) || RGB[0] < 0 || !Number.isFinite(RGB[1]) || RGB[1] < 0 || !Number.isFinite(RGB[2]) || RGB[2] < 0) {
        throw new RangeError("Paint region RGB must contain three finite channels >= 0");
      }
      const AT = (INDEX + 1) * 4;
      output.set(RGB, AT);
      output[AT + 3] = 1;
    }
    return output;
  }
};
var VALIDATE_PAINT_REGION_NAME = PaintRegions.validatePaintRegionName;
var VALIDATE_PAINT_REGION_DATA = PaintRegions.validatePaintRegionData;
var PACK_PAINT_REGIONS = PaintRegions.packPaintRegions;
var MAX_PAINT_REGIONS = 8;

// modules/rendering/ordered-triangles.js
var OrderedTriangles = class {
  /** Whether two pose texture lists hold the same textures in the same slots. */
  static sameTextures(textures, other) {
    if (textures === other) {
      return true;
    }
    if (!other) {
      return false;
    }
    for (let i = 0; i < textures.length; i++) {
      if (textures[i] !== other[i]) {
        return false;
      }
    }
    return true;
  }
};
var NO_MORPH = Object.freeze([0, 0]);
var NO_CLIPS = Object.freeze([]);
var IDENTITY_AFFINE = Object.freeze([1, 0, 0, 1, 0, 0]);
var COMMAND_WIDTH = 32;
var COMMAND_FLOATS = COMMAND_WIDTH * 4;
var GEOMETRY_WIDTH = 256;
var VERTEX3 = `attribute vec2 a_reference;
uniform sampler2D u_geometry;uniform sampler2D u_commands;uniform sampler2D u_vectors;uniform int u_geometryWidth;uniform int u_vectorWidth;
uniform mat3 u_projection;
${VECTOR_FRAGMENT_VARYINGS}varying highp vec2 v_position;
${POSE_PROGRAM_FUNCTIONS}
vec4 geometry(int at){return texelFetch(u_geometry,ivec2(at%u_geometryWidth,at/u_geometryWidth),0);}
vec4 vectorData(int at){return texelFetch(u_vectors,ivec2(at%u_vectorWidth,at/u_vectorWidth),0);}
vec4 command(int at){int i=int(a_reference.y)+at;return texelFetch(u_commands,ivec2(i%${COMMAND_WIDTH},i/${COMMAND_WIDTH}),0);}
void main(){vec4 m0=command(0);vec4 m1=command(1);vec4 tint=command(2);vec4 params=command(3);vec4 meta=command(4);
vec2 p;vec4 color;float partDepth=0.0;v_uv=vec2(0.0);v_paint=vec4(0.0,0.0,-1.0,0.0);v_radial=vec4(0.0);v_rect=vec4(0.0);
if(meta.x>1.5){int index=int(a_reference.x);vec4 g0=vectorData(index);
v_radial=command(6);v_rect=command(7);v_paint=command(5);v_color=tint;
v_uv=g0.zw;v_position=g0.xy;vec3 projected=u_projection*vec3(g0.xy,1.0);gl_Position=vec4(projected.xy,params.w,1.0);return;}
if(meta.x<0.5){
 int index=int(a_reference.x);
 vec4 g0=geometry(index);vec4 g1=geometry(index+1);vec4 g2=geometry(index+2);
 vec4 authored=vec4(g0.zw,g1.xy);vec4 paint=command(8+int(g2.w));authored.rgb=mix(authored.rgb,paint.rgb,paint.a);
 vec4 row0=vec4(1.0,0.0,0.0,0.0);vec4 row1=vec4(0.0,1.0,0.0,0.0);vec4 pose=vec4(0.0,0.0,1.0,0.0);
 if(meta.z>1.5){int part=int(g2.z)*3;int row=int(meta.y);
 row0=texelFetch(u_program,ivec2(part,row),0);row1=texelFetch(u_program,ivec2(part+1,row),0);pose=texelFetch(u_program,ivec2(part+2,row),0);}
 else if(meta.z>0.5)poseEval(int(g2.z),int(meta.y),row0,row1,pose);
 vec2 weights=meta.z>0.5?pose.xy:params.xy;
 vec2 local=g0.xy;if(meta.w>0.5)local+=g1.zw*weights.x;if(meta.w>1.5)local+=g2.xy*weights.y;
 p=vec2(dot(row0.xyz,vec3(local,1.0)),dot(row1.xyz,vec3(local,1.0)));partDepth=pose.w;
 color=mix(authored*tint,tint,m1.w);color.a*=m0.w*pose.z;color.rgb=mix(color.rgb,vec3(1.0),params.z);
 // Mesh colour is premultiplied at each vertex, before interpolation, exactly as MeshRenderer.
 color.rgb*=color.a;
}else{
 float corner=-a_reference.x-1.0;
 vec2 c=corner<0.5?vec2(0.0):corner<1.5?vec2(1.0,0.0):corner<2.5?vec2(1.0):vec2(0.0,1.0);
 vec4 rect=command(5);vec4 uv=command(6);vec4 paint=command(7);p=rect.xy+c*rect.zw;
 v_uv=uv.xy+c*uv.zw;v_paint=vec4(paint.x,params.z>0.5?1.0:m1.w>0.5?2.0:0.0,0.0,paint.y);
 color=tint;color.a*=m0.w;
}
vec2 world=vec2(dot(m0.xyz,vec3(p,1.0)),dot(m1.xyz,vec3(p,1.0)));vec3 projected=u_projection*vec3(world,1.0);
v_position=world;v_color=color;
// Ordinary atlas quads use the vector stream's affine projection contract; meshes retain homogeneous w.
float w=meta.x<0.5?projected.z:1.0;gl_Position=vec4(projected.xy,(params.w+partDepth)*w,w);
}`;
var OrderedTriangleBatch = class {
  constructor(device, { maxInstances, maxMeshBytes, maxPlanes }) {
    if (device.maxTextures < 6) {
      throw new Error("Ordered mesh/quads require six texture units");
    }
    this.device = device;
    this.maxPlanes = maxPlanes;
    this.commandCapacity = Math.min(device.maxTextureSize, maxInstances * 4);
    this.triangleCapacity = Math.min(maxInstances * 128, Math.floor(device.maxBufferBytes / 8));
    this.geometryWidth = Math.min(GEOMETRY_WIDTH, device.maxTextureSize, Math.floor(maxMeshBytes * 2 / 16));
    this.maxGeometryTexels = Math.min(maxMeshBytes * 2 / 16, this.geometryWidth * device.maxTextureSize, 2 ** 24);
    this.commands = new Float32Array(this.commandCapacity * COMMAND_FLOATS);
    this.vertexCapacity = Math.min(65535, Math.floor(device.maxBufferBytes / 8));
    if (this.vertexCapacity < 4 || this.triangleCapacity < 2) {
      throw new RangeError("Ordered mesh/quads require room for four references and two triangles");
    }
    this.vectorTexels = 1;
    this.vectorWidth = Math.min(GEOMETRY_WIDTH, device.maxTextureSize);
    this.vectorCapacity = Math.min(
      this.vertexCapacity,
      Math.floor(this.vectorWidth * device.maxTextureSize / this.vectorTexels)
    );
    this.vectorVertices = null;
    this.references = new Float32Array(this.vertexCapacity * 2);
    this.indices = new Uint16Array(this.triangleCapacity * 3);
    this.dummyTexture = device.createDataTexture(1, 1);
    this.slots = /* @__PURE__ */ new Map();
    this.slotBytes = 0;
    this.maxSlotBytes = maxMeshBytes * 2;
    this.pipeline = device.createPipeline({
      vertex: VERTEX3,
      fragment: VECTOR_FRAGMENT_SHADER(maxPlanes, true),
      stride: 8,
      attributes: [{ name: "a_reference", size: 2, offset: 0 }],
      uniforms: {
        u_projection: "matrix3fv",
        u_geometry: "1i",
        u_commands: "1i",
        u_vectors: "1i",
        u_vectorWidth: "1i",
        u_geometryWidth: "1i",
        u_program: "1i",
        u_state: "1i",
        u_overrides: "1i",
        u_programWidth: "1i",
        u_texture: "1i",
        u_depthWrite: "1f",
        "u_planes[0]": "3fv",
        u_planeCount: "1i"
      }
    });
    this.meshes = /* @__PURE__ */ new Map();
    this.freeGeometry = [];
    this.geometryEnd = 0;
    this.geometryData = new Float32Array(0);
    this.geometryTexture = null;
    this.planes = new Float32Array(maxPlanes * 3);
    this.pendingRecord = {
      clipKey: 0,
      stateCode: 0,
      projection3: new Float32Array(9),
      projection: null,
      clip: null,
      stencilRef: null,
      depth: null,
      blend: "source-over",
      owner: null,
      poseTextures: null,
      poseProgramWidth: 1
    };
    this.matrixScratch = new Float64Array(6);
    this.morphScratch = new Float64Array(2);
    this.drawTextures = [];
    this.drawUniforms = {
      u_projection: null,
      u_geometry: 0,
      u_commands: 1,
      u_vectors: 0,
      u_vectorWidth: 0,
      u_geometryWidth: 0,
      u_program: 2,
      u_state: 3,
      u_overrides: 4,
      u_programWidth: 1,
      u_texture: 5,
      u_depthWrite: 0,
      "u_planes[0]": this.planes,
      u_planeCount: 0
    };
    this.drawCall = {
      pipeline: this.pipeline,
      buffer: null,
      indexBuffer: null,
      count: 0,
      uniforms: this.drawUniforms,
      textures: this.drawTextures,
      depth: null,
      blend: "source-over",
      stencil: false
    };
    this.onRestored = () => {
      this.discard();
      for (const SLOT of this.slots.values()) {
        SLOT.valid = false;
      }
    };
    device.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.beginFrame();
  }
  beginFrame() {
    this.discard();
    this.slotIndex = 0;
    this.metrics = {
      draws: 0,
      commands: 0,
      triangles: 0,
      vectorBytes: 0,
      vectorTriangles: 0,
      referenceBytes: 0,
      indexBytes: 0,
      reusedTopologies: 0,
      commandBytes: 0,
      geometryUploadBytes: 0,
      flushReasons: /* @__PURE__ */ Object.create(null)
    };
  }
  retain(mesh) {
    const EXISTING = this.meshes.get(mesh);
    if (EXISTING) {
      return EXISTING;
    }
    this.flush("geometryAllocation");
    const VERTICES = mesh.vertices.length / 11;
    const SETS = new Map([
      [null, { indices: mesh.indices, count: mesh.count }],
      ...mesh.expressionIndices,
      ...mesh.indexVariants
    ]);
    const SIZE = VERTICES * 3;
    const BLOCK = this.freeGeometry.find((block) => block.size >= SIZE);
    const START = BLOCK?.start ?? this.geometryEnd;
    if (START + SIZE > this.maxGeometryTexels) {
      throw new RangeError("Ordered retained geometry exceeds its byte/texture budget");
    }
    const NEXT_END = Math.max(this.geometryEnd, START + SIZE);
    const REQUIRED_HEIGHT = Math.ceil(NEXT_END / this.geometryWidth);
    const HEIGHT = Math.min(
      Math.floor(this.maxGeometryTexels / this.geometryWidth),
      Math.max(1, 2 ** Math.ceil(Math.log2(REQUIRED_HEIGHT)))
    );
    if (HEIGHT < REQUIRED_HEIGHT) {
      throw new RangeError("Ordered geometry texture padding exceeds its byte budget");
    }
    const GROW = this.geometryData.length < HEIGHT * this.geometryWidth * 4;
    const DATA = GROW ? new Float32Array(HEIGHT * this.geometryWidth * 4) : this.geometryData;
    if (GROW) {
      DATA.set(this.geometryData);
    }
    for (let i = 0; i < VERTICES; i++) {
      const AT = (START + i * 3) * 4;
      DATA.set(mesh.vertices.subarray(i * 11, i * 11 + 11), AT);
      DATA[AT + 11] = mesh.paintRegionNames ? mesh.gpuVertices[i * mesh.bufferStrideFloats + 11] : 0;
    }
    const OFFSETS = /* @__PURE__ */ new Map();
    for (const [NAME, SET] of SETS) {
      const SEGMENTS = [];
      let mapping = /* @__PURE__ */ new Map(), indices = [], first = 0;
      const COMMIT = () => {
        if (!indices.length) {
          return;
        }
        SEGMENTS.push({
          first,
          count: indices.length,
          vertices: Float32Array.from(mapping.keys(), (index) => START + index * 3),
          indices: Uint16Array.from(indices)
        });
        first += indices.length;
        mapping = /* @__PURE__ */ new Map();
        indices = [];
      };
      for (let i = 0; i < SET.count; i += 3) {
        const TRIANGLE = [SET.indices?.[i] ?? i, SET.indices?.[i + 1] ?? i + 1, SET.indices?.[i + 2] ?? i + 2];
        const ADDED = new Set(TRIANGLE.filter((index) => !mapping.has(index))).size;
        if (mapping.size + ADDED > this.vertexCapacity || indices.length + 3 > this.indices.length) {
          COMMIT();
        }
        for (const INDEX of TRIANGLE) {
          if (!mapping.has(INDEX)) {
            mapping.set(INDEX, mapping.size);
          }
          indices.push(mapping.get(INDEX));
        }
      }
      COMMIT();
      OFFSETS.set(NAME, SEGMENTS);
    }
    if (GROW || !this.geometryTexture) {
      const PREVIOUS = this.geometryTexture;
      this.geometryTexture = this.device.createDataTexture(this.geometryWidth, HEIGHT, { data: DATA });
      if (PREVIOUS) {
        this.device.deleteTexture(PREVIOUS);
      }
      this.metrics.geometryUploadBytes += DATA.byteLength;
    } else {
      const Y = Math.floor(START / this.geometryWidth), END = Math.ceil((START + SIZE) / this.geometryWidth);
      const REGION = DATA.subarray(Y * this.geometryWidth * 4, END * this.geometryWidth * 4);
      this.device.updateDataTexture(this.geometryTexture, REGION, {
        y: Y,
        width: this.geometryWidth,
        height: END - Y
      });
      this.metrics.geometryUploadBytes += REGION.byteLength;
    }
    this.geometryData = DATA;
    if (BLOCK) {
      BLOCK.start += SIZE;
      BLOCK.size -= SIZE;
    }
    this.geometryEnd = NEXT_END;
    const RECORD = { start: START, size: SIZE, variants: OFFSETS };
    this.meshes.set(mesh, RECORD);
    return RECORD;
  }
  release(mesh) {
    const RECORD = this.meshes.get(mesh);
    if (!RECORD) {
      return;
    }
    this.flush("deleteGeometry");
    this.meshes.delete(mesh);
    this.freeGeometry.push({ start: RECORD.start, size: RECORD.size });
    this.freeGeometry.sort((a, b) => a.start - b.start);
    for (let i = this.freeGeometry.length - 1; i > 0; i--) {
      const A = this.freeGeometry[i - 1], B = this.freeGeometry[i];
      if (A.start + A.size === B.start) {
        A.size += B.size;
        this.freeGeometry.splice(i, 1);
      }
    }
    const TAIL = this.freeGeometry.at(-1);
    if (TAIL && TAIL.start + TAIL.size === this.geometryEnd) {
      this.geometryEnd = TAIL.start;
      this.freeGeometry.pop();
    }
  }
  _state(options, owner = null, pose = null) {
    const CLIP = options.clip ?? CLIP_PLANES(options.clips ?? NO_CLIPS, this.maxPlanes);
    const STENCIL_REF = options.stencilRef ?? null, DEPTH_TEST = options.depthTest ?? false, DEPTH_WRITE = options.depthWrite ?? false, DEPTH_FUNC = options.depthFunc ?? "lequal", BLEND = options.blend ?? "source-over";
    const CLIP_KEY = CLIP.key, STATE = BLEND_DEPTH_STATE_CODE(DEPTH_TEST, DEPTH_WRITE, DEPTH_FUNC, BLEND);
    const PENDING = this.pending;
    if (PENDING && (PENDING.clipKey !== CLIP_KEY || PENDING.stencilRef !== STENCIL_REF || PENDING.stateCode !== STATE || !SAME_FLOAT32(options.projection, PENDING.projection) || owner && PENDING.owner && (owner !== PENDING.owner || !OrderedTriangles.sameTextures(pose.textures, PENDING.poseTextures)))) {
      this.flush("state");
    }
    if (!this.pending) {
      const NEXT = this.pendingRecord;
      NEXT.clipKey = CLIP_KEY;
      NEXT.stateCode = STATE;
      NEXT.projection = options.projection.length === 9 ? NEXT.projection3 : new Float32Array(options.projection.length);
      NEXT.projection.set(options.projection);
      NEXT.clip = CLIP;
      NEXT.stencilRef = STENCIL_REF;
      NEXT.depth = DEPTH_POLICIES[STATE & 31];
      NEXT.blend = BLEND;
      NEXT.owner = owner;
      NEXT.poseTextures = pose?.textures ?? null;
      NEXT.poseProgramWidth = pose?.programWidth ?? 1;
      this.pending = NEXT;
    } else if (owner && !this.pending.owner) {
      this.pending.owner = owner;
      this.pending.poseTextures = pose.textures;
      this.pending.poseProgramWidth = pose.programWidth;
    }
  }
  _reserve(vertices, indices, commandFloats) {
    if (this.commandCount === this.commandCapacity || this.vertexCount + vertices > this.vertexCapacity || this.indexCount + indices > this.indices.length || this.commandFloats + commandFloats > this.commands.length) {
      this.flush("capacity");
    }
  }
  _command(matrix, at, color, morph, alpha, pose, forceColor, whiteFlash, depth, floats) {
    const AT = this.commandFloats, DATA = this.commands;
    this.commandCount++;
    this.commandFloats += floats;
    DATA.fill(0, AT, AT + floats);
    DATA[AT] = matrix[at];
    DATA[AT + 1] = matrix[at + 2];
    DATA[AT + 2] = matrix[at + 4];
    DATA[AT + 3] = alpha;
    DATA[AT + 4] = matrix[at + 1];
    DATA[AT + 5] = matrix[at + 3];
    DATA[AT + 6] = matrix[at + 5];
    DATA[AT + 7] = forceColor ? 1 : 0;
    DATA[AT + 8] = color[0];
    DATA[AT + 9] = color[1];
    DATA[AT + 10] = color[2];
    DATA[AT + 11] = color[3];
    DATA[AT + 12] = morph[0];
    DATA[AT + 13] = morph[1];
    DATA[AT + 14] = whiteFlash ? 1 : 0;
    DATA[AT + 15] = depth;
    DATA[AT + 17] = pose?.row ?? 0;
    DATA[AT + 18] = pose ? pose.kind === "matrix" ? 2 : 1 : 0;
    return AT;
  }
  drawMesh(mesh, options, owner, pose) {
    const RECORD = this.retain(mesh), SEGMENTS = RECORD.variants.get(options.indexVariant);
    const END = options.firstIndex + options.indexCount;
    for (let entity = 0; entity < options.count; entity++) {
      for (const SEGMENT of SEGMENTS) {
        const FIRST = Math.max(options.firstIndex, SEGMENT.first), LAST = Math.min(END, SEGMENT.first + SEGMENT.count);
        if (FIRST >= LAST) {
          continue;
        }
        this._reserve(SEGMENT.vertices.length, LAST - FIRST, 68);
        this._state(options, owner, pose);
        let matrix = options.matrices, matrixAt = entity * 6, morph = options.morph, alpha = options.alpha, depth = options.depth;
        if (!pose) {
          const P = options.part, M = options.matrices, I = matrixAt, COMPOSED = this.matrixScratch;
          COMPOSED[0] = M[I] * P[0] + M[I + 2] * P[4];
          COMPOSED[1] = M[I + 1] * P[0] + M[I + 3] * P[4];
          COMPOSED[2] = M[I] * P[1] + M[I + 2] * P[5];
          COMPOSED[3] = M[I + 1] * P[1] + M[I + 3] * P[5];
          COMPOSED[4] = M[I] * P[2] + M[I + 2] * P[6] + M[I + 4];
          COMPOSED[5] = M[I + 1] * P[2] + M[I + 3] * P[6] + M[I + 5];
          this.morphScratch[0] = morph[0] + P[8];
          this.morphScratch[1] = morph[1] + P[9];
          matrix = COMPOSED;
          matrixAt = 0;
          morph = this.morphScratch;
          alpha *= P[10];
          depth += P[11];
        }
        const AT = this._command(
          matrix,
          matrixAt,
          options.color,
          morph,
          alpha,
          pose,
          options.forceColor,
          options.whiteFlash,
          depth ?? 0,
          68
        );
        this.commands[AT + 19] = mesh.morphCount;
        if (mesh.paintRegionNames || options.paintRegions !== null) {
          PACK_PAINT_REGIONS(
            mesh.paintRegionNames ?? [],
            options.paintRegions,
            this.commands.subarray(AT + 32, AT + 68)
          );
        }
        if (pose) {
          owner.noteDraw(options.pose);
        }
        const BASE = this.vertexCount;
        for (let i = 0; i < SEGMENT.vertices.length; i++) {
          const OFFSET = this.vertexCount++ * 2;
          this.references[OFFSET] = SEGMENT.vertices[i];
          this.references[OFFSET + 1] = AT / 4;
        }
        for (let i = FIRST - SEGMENT.first; i < LAST - SEGMENT.first; i++) {
          this.indices[this.indexCount++] = BASE + SEGMENT.indices[i];
        }
      }
    }
  }
  drawQuads(options, state, matrix) {
    const NORMALIZED = VALIDATE_QUADS(options);
    const COUNT = options.uvRects.length / 4;
    for (let i = 0; i < COUNT; i++) {
      this._reserve(4, 6, 32);
      this._state(state);
      const AT = this._command(
        matrix,
        0,
        NORMALIZED.color,
        NO_MORPH,
        NORMALIZED.alpha,
        null,
        options.forceColor,
        options.whiteFlash,
        options.depth ?? 0,
        32
      );
      this.commands[AT + 16] = 1;
      for (let j = 0; j < 4; j++) {
        this.commands[AT + 20 + j] = options.localRects[i * 4 + j];
        this.commands[AT + 24 + j] = options.uvRects[i * 4 + j];
      }
      this.commands[AT + 28] = options.layer + (options.depthWriteAlphaThreshold ?? 0) * 0.49;
      this.commands[AT + 29] = Number(options.filter === "nearest");
      const BASE = this.vertexCount;
      for (let corner = 0; corner < 4; corner++) {
        const OFFSET = this.vertexCount++ * 2;
        this.references[OFFSET] = -1 - corner;
        this.references[OFFSET + 1] = AT / 4;
      }
      const INDICES = this.indices, AT_INDEX = this.indexCount;
      INDICES[AT_INDEX] = BASE;
      INDICES[AT_INDEX + 1] = BASE + 1;
      INDICES[AT_INDEX + 2] = BASE + 2;
      INDICES[AT_INDEX + 3] = BASE;
      INDICES[AT_INDEX + 4] = BASE + 2;
      INDICES[AT_INDEX + 5] = BASE + 3;
      this.indexCount += 6;
    }
    this.device.stats.spriteRuns += COUNT;
  }
  /** Flat per-triangle paint is captured once per run; vertices stream only position and UV. */
  drawVectorTriangles(vertices, count, state) {
    this.vectorVertices ??= new Float32Array(
      this.vectorWidth * Math.ceil(this.vectorCapacity / this.vectorWidth) * 4
    );
    let offset = 0;
    while (offset < count) {
      const SOURCE = offset * VECTOR_VERTEX_FLOATS;
      let end = offset + 3;
      while (end < count) {
        let same = true;
        for (let field = 4; same && field < VECTOR_VERTEX_FLOATS; field++) {
          same = vertices[SOURCE + field] === vertices[end * VECTOR_VERTEX_FLOATS + field];
        }
        if (!same) {
          break;
        }
        end += 3;
      }
      while (offset < end) {
        const TAKE = Math.floor(
          Math.min(
            end - offset,
            this.vertexCapacity - this.vertexCount,
            this.indices.length - this.indexCount,
            this.vectorCapacity - this.vectorCount
          ) / 3
        ) * 3;
        if (!TAKE) {
          this.flush("capacity");
          continue;
        }
        this._reserve(TAKE, TAKE, 32);
        this._state(state);
        const AT = this._command(
          IDENTITY_AFFINE,
          0,
          NO_MORPH,
          NO_MORPH,
          1,
          null,
          false,
          false,
          vertices[SOURCE + 20],
          32
        );
        for (let field = 0; field < 4; field++) {
          this.commands[AT + 8 + field] = vertices[SOURCE + 4 + field];
        }
        this.commands[AT + 16] = 2;
        for (let field = 0; field < 12; field++) {
          this.commands[AT + 20 + field] = vertices[SOURCE + 8 + field];
        }
        for (let i = 0; i < TAKE; i++) {
          const REF = this.vertexCount++;
          const TEXEL = this.vectorCount++;
          this.references[REF * 2] = TEXEL;
          this.references[REF * 2 + 1] = AT / 4;
          this.indices[this.indexCount++] = REF;
          const FROM = (offset + i) * VECTOR_VERTEX_FLOATS;
          this.vectorVertices[TEXEL * 4] = vertices[FROM];
          this.vectorVertices[TEXEL * 4 + 1] = vertices[FROM + 1];
          this.vectorVertices[TEXEL * 4 + 2] = vertices[FROM + 2];
          this.vectorVertices[TEXEL * 4 + 3] = vertices[FROM + 3];
        }
        offset += TAKE;
        this.metrics.vectorTriangles += TAKE / 3;
      }
    }
  }
  _deleteSlot(key) {
    const SLOT = this.slots.get(key);
    if (!SLOT) {
      return;
    }
    this.device.deleteVertexBuffer(SLOT.referenceBuffer);
    this.device.deleteIndexBuffer(SLOT.indexBuffer);
    this.device.deleteTexture(SLOT.commandTexture);
    if (SLOT.vectorTexture) {
      this.device.deleteTexture(SLOT.vectorTexture);
    }
    this.slotBytes -= SLOT.bytes;
    this.slots.delete(key);
  }
  _slot(references, indices, rows, vectorRows) {
    const KEY = this.slotIndex++, PREVIOUS = this.slots.get(KEY);
    if (PREVIOUS && (PREVIOUS.references.length < references.length || PREVIOUS.indices.length < indices.length || PREVIOUS.commandTexture.height < rows || vectorRows && (!PREVIOUS.vectorTexture || PREVIOUS.vectorTexture.height < vectorRows))) {
      this._deleteSlot(KEY);
    }
    let slot = this.slots.get(KEY);
    if (slot) {
      this.slots.delete(KEY);
      this.slots.set(KEY, slot);
      return slot;
    }
    const REFERENCE_BYTES = Math.min(
      this.device.maxBufferBytes - this.device.maxBufferBytes % 4,
      2 ** Math.ceil(Math.log2(references.byteLength))
    );
    const INDEX_BYTES = Math.min(
      this.device.maxBufferBytes - this.device.maxBufferBytes % 2,
      2 ** Math.ceil(Math.log2(indices.byteLength))
    );
    const COMMAND_ROWS = Math.min(this.device.maxTextureSize, 2 ** Math.ceil(Math.log2(rows)));
    const VECTOR_ROWS = vectorRows ? Math.min(this.device.maxTextureSize, 2 ** Math.ceil(Math.log2(vectorRows))) : 0;
    const BYTES = (REFERENCE_BYTES + INDEX_BYTES + COMMAND_WIDTH * COMMAND_ROWS * 16 + this.vectorWidth * VECTOR_ROWS * 16) * 2;
    if (BYTES > this.maxSlotBytes) {
      throw new RangeError("Ordered batch topology exceeds its retained byte budget");
    }
    while (this.slotBytes + BYTES > this.maxSlotBytes && this.slots.size) {
      this._deleteSlot(this.slots.keys().next().value);
    }
    const ALLOCATED = [];
    try {
      const REFERENCE_BUFFER = this.device.createVertexBuffer({ capacityBytes: REFERENCE_BYTES });
      ALLOCATED.push(() => this.device.deleteVertexBuffer(REFERENCE_BUFFER));
      const INDEX_BUFFER = this.device.createIndexBuffer({ capacityBytes: INDEX_BYTES });
      ALLOCATED.push(() => this.device.deleteIndexBuffer(INDEX_BUFFER));
      const COMMAND_TEXTURE = this.device.createDataTexture(COMMAND_WIDTH, COMMAND_ROWS);
      ALLOCATED.push(() => this.device.deleteTexture(COMMAND_TEXTURE));
      const VECTOR_TEXTURE = VECTOR_ROWS ? this.device.createDataTexture(this.vectorWidth, VECTOR_ROWS) : null;
      if (VECTOR_TEXTURE) {
        ALLOCATED.push(() => this.device.deleteTexture(VECTOR_TEXTURE));
      }
      slot = {
        vectorTexture: VECTOR_TEXTURE,
        referenceBuffer: REFERENCE_BUFFER,
        indexBuffer: INDEX_BUFFER,
        commandTexture: COMMAND_TEXTURE,
        references: new Float32Array(REFERENCE_BYTES / 4),
        referenceCount: 0,
        indices: new Uint16Array(INDEX_BYTES / 2),
        indexCount: 0,
        bytes: BYTES,
        valid: false
      };
      this.slots.set(KEY, slot);
      this.slotBytes += BYTES;
      return slot;
    } catch (error) {
      for (const CLEANUP of ALLOCATED.reverse()) {
        CLEANUP();
      }
      throw error;
    }
  }
  flush(reason = "explicit") {
    if (!this.indexCount) {
      return;
    }
    const PENDING = this.pending, DEVICE = this.device;
    PENDING.owner?.flushUpdates();
    this.planes.fill(0);
    if (PENDING.clip.values) {
      this.planes.set(PENDING.clip.values);
    }
    const ROWS = Math.ceil(this.commandFloats / COMMAND_FLOATS);
    const COMMANDS = this.commands.subarray(0, ROWS * COMMAND_FLOATS), REFERENCES = this.references.subarray(0, this.vertexCount * 2), INDICES = this.indices.subarray(0, this.indexCount);
    const VECTOR_ROWS = Math.ceil(this.vectorCount * this.vectorTexels / this.vectorWidth);
    const SLOT = this._slot(REFERENCES, INDICES, ROWS, VECTOR_ROWS);
    if (VECTOR_ROWS) {
      const DATA = this.vectorVertices.subarray(0, VECTOR_ROWS * this.vectorWidth * 4);
      DEVICE.updateDataTexture(SLOT.vectorTexture, DATA, { width: this.vectorWidth, height: VECTOR_ROWS });
      this.metrics.vectorBytes += DATA.byteLength;
    }
    DEVICE.updateDataTexture(SLOT.commandTexture, COMMANDS, { width: COMMAND_WIDTH, height: ROWS });
    let same = SLOT.valid && SLOT.referenceCount === REFERENCES.length && SLOT.indexCount === INDICES.length;
    for (let i = 0; same && i < REFERENCES.length; i++) {
      same = REFERENCES[i] === SLOT.references[i];
    }
    for (let i = 0; same && i < INDICES.length; i++) {
      same = INDICES[i] === SLOT.indices[i];
    }
    if (!same) {
      DEVICE.uploadVertices(SLOT.referenceBuffer, REFERENCES);
      DEVICE.uploadIndices(SLOT.indexBuffer, INDICES);
      SLOT.references.set(REFERENCES);
      SLOT.indices.set(INDICES);
      SLOT.valid = true;
      SLOT.referenceCount = REFERENCES.length;
      SLOT.indexCount = INDICES.length;
      this.metrics.referenceBytes += REFERENCES.byteLength;
      this.metrics.indexBytes += INDICES.byteLength;
    } else {
      this.metrics.reusedTopologies++;
    }
    const VECTOR_TEXTURE = VECTOR_ROWS ? SLOT.vectorTexture : null;
    const UNIFORMS3 = this.drawUniforms, TEXTURES = this.drawTextures, POSE_TEXTURES = PENDING.poseTextures, CALL = this.drawCall;
    UNIFORMS3.u_projection = PENDING.projection;
    UNIFORMS3.u_vectors = VECTOR_TEXTURE ? 6 : 0;
    UNIFORMS3.u_vectorWidth = this.vectorWidth;
    UNIFORMS3.u_geometryWidth = this.geometryWidth;
    UNIFORMS3.u_programWidth = PENDING.poseProgramWidth;
    UNIFORMS3.u_depthWrite = PENDING.depth.write ? 1 : 0;
    UNIFORMS3.u_planeCount = PENDING.clip.count;
    TEXTURES.length = 0;
    TEXTURES.push(
      this.geometryTexture ?? this.dummyTexture,
      SLOT.commandTexture,
      POSE_TEXTURES?.[0] ?? this.dummyTexture,
      POSE_TEXTURES?.[1] ?? this.dummyTexture,
      POSE_TEXTURES?.[2] ?? this.dummyTexture,
      DEVICE.textureAtlas.texture
    );
    if (VECTOR_TEXTURE) {
      TEXTURES.push(VECTOR_TEXTURE);
    }
    CALL.buffer = SLOT.referenceBuffer;
    CALL.indexBuffer = SLOT.indexBuffer;
    CALL.count = this.indexCount;
    CALL.depth = PENDING.depth;
    CALL.blend = PENDING.blend;
    CALL.stencil = PENDING.stencilRef === null ? false : STENCIL_EQUAL_API(PENDING.stencilRef);
    DEVICE.draw(CALL);
    this.metrics.draws++;
    this.metrics.commands += this.commandCount;
    this.metrics.triangles += this.indexCount / 3;
    this.metrics.commandBytes += COMMANDS.byteLength;
    this.metrics.flushReasons[reason] = (this.metrics.flushReasons[reason] ?? 0) + 1;
    this.discard();
  }
  discard() {
    this.commandCount = 0;
    this.commandFloats = 0;
    this.vertexCount = 0;
    this.indexCount = 0;
    this.vectorCount = 0;
    this.pending = null;
  }
  stats() {
    return {
      ...this.metrics,
      flushReasons: { ...this.metrics.flushReasons },
      geometryBytes: this.geometryData.byteLength,
      topologyBytes: this.slotBytes,
      maxTopologyBytes: this.maxSlotBytes,
      vertexCapacity: this.vertexCapacity,
      commandCapacity: this.commandCapacity,
      triangleCapacity: this.triangleCapacity
    };
  }
  dispose() {
    this.discard();
    this.device.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    for (const KEY of this.slots.keys()) {
      this._deleteSlot(KEY);
    }
    this.device.deletePipeline(this.pipeline);
    this.device.deleteTexture(this.dummyTexture);
    if (this.geometryTexture) {
      this.device.deleteTexture(this.geometryTexture);
    }
    this.meshes.clear();
    this.freeGeometry.length = 0;
  }
};

// modules/rendering/yarn-material-record.js
var YarnMaterialRecord = class {
  /** The five vec4 the fragment shader reads for one surface: bounds, effect0..effect3. */
  static materialRecord(style, bounds, contourLength) {
    const YARN = style.kind === "yarn";
    const STITCH_PATTERN = style.pattern !== false;
    const EFFECT0 = YARN ? [style.seed, style.stitchWidth, style.stitchHeight, (STITCH_PATTERN ? 1 : -1) * style.thickness] : [style.seed, style.periodMs, style.frequency, 0];
    const EFFECT1 = YARN ? [style.irregularity, style.contrast, style.edgeSpacing, style.edgeWidth] : [style.amplitude, 0, style.echoWidth, style.echoOpacity];
    const EFFECT2 = YARN ? [style.fiberSpacing ?? 4, style.fiberLength, style.fiberWidth, style.fiberOpacity] : [style.hatchWidth, style.hatchOpacity, style.hatchAngle, style.hatchSpacing];
    const EFFECT3 = YARN ? [
      style.fiber === false ? 0 : style.fiberMax,
      contourLength,
      style.curved === false ? 0 : 1,
      style.edgeRelief * (style.detail ? 0.3 : 1)
    ] : [0, 0, 0, 0];
    return Float32Array.from([...bounds, ...EFFECT0, ...EFFECT1, ...EFFECT2, ...EFFECT3]);
  }
};
var MATERIAL_RECORD = YarnMaterialRecord.materialRecord;
var MATERIAL_KIND = Object.freeze({ none: 0, yarnFill: 1, yarnEdge: 2, sketchFill: 3, sketchEdge: 4 });
var MATERIAL_RECORD_FLOATS = 20;
var MAX_MATERIAL_SURFACES = 16;

// modules/rendering/yarn-material.js
var YarnMaterial = class _YarnMaterial {
  #stitchFieldCache = null;
  static stitchSegmentDistance(px, py, a, b) {
    const DX = b[0] - a[0], DY = b[1] - a[1];
    const T = Math.max(0, Math.min(1, ((px - a[0]) * DX + (py - a[1]) * DY) / Math.max(DX * DX + DY * DY, 1e-6)));
    return Math.hypot(px - (a[0] + DX * T), py - (a[1] + DY * T));
  }
  // A cubic is measured as the five-segment polyline the shader used before the field.
  static stitchPolyline([a, b, c, d]) {
    const POINTS = [a];
    for (let i = 1; i <= 5; i++) {
      const T = i * 0.2, S = 1 - T;
      POINTS.push([
        S * S * S * a[0] + 3 * S * S * T * b[0] + 3 * S * T * T * c[0] + T * T * T * d[0],
        S * S * S * a[1] + 3 * S * S * T * b[1] + 3 * S * T * T * c[1] + T * T * T * d[1]
      ]);
    }
    return POINTS;
  }
  static stitchPolylineDistance(points, px, py) {
    let best = Infinity;
    for (let i = 1; i < points.length; i++) {
      best = Math.min(best, _YarnMaterial.stitchSegmentDistance(px, py, points[i - 1], points[i]));
    }
    return best;
  }
  stitchFieldPixels = () => {
    if (this.#stitchFieldCache) {
      return this.#stitchFieldCache;
    }
    const N = STITCH_FIELD_SIZE;
    const LEFT = _YarnMaterial.stitchPolyline(STITCH_STRANDS.left), RIGHT = _YarnMaterial.stitchPolyline(STITCH_STRANDS.right), UNDER = _YarnMaterial.stitchPolyline(STITCH_STRANDS.under);
    const PACK = (distance) => Math.round(Math.min(1, distance / STITCH_FIELD_MAX_DISTANCE) * 255);
    const DATA = new Uint8Array(N * N * 4);
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const QX = -STITCH_FIELD_EXTENT + (i + 0.5) / N * STITCH_FIELD_EXTENT * 2, QY = -STITCH_FIELD_EXTENT + (j + 0.5) / N * STITCH_FIELD_EXTENT * 2;
        const AT = (j * N + i) * 4;
        DATA[AT] = PACK(
          Math.min(
            _YarnMaterial.stitchPolylineDistance(LEFT, QX, QY),
            _YarnMaterial.stitchPolylineDistance(RIGHT, QX, QY)
          )
        );
        DATA[AT + 1] = PACK(_YarnMaterial.stitchPolylineDistance(UNDER, QX, QY));
        DATA[AT + 2] = PACK(
          Math.min(
            _YarnMaterial.stitchSegmentDistance(QX, QY, STITCH_TWISTS[0][0], STITCH_TWISTS[0][1]),
            _YarnMaterial.stitchSegmentDistance(QX, QY, STITCH_TWISTS[1][0], STITCH_TWISTS[1][1])
          )
        );
        DATA[AT + 3] = 255;
      }
    }
    this.#stitchFieldCache = DATA;
    return DATA;
  };
  /**
   * Fragment shader of a mesh whose vertices carry materials. v_color already holds the instance tint, alpha, flash and
   * part opacity, premultiplied, exactly as for ordinary meshes; a vertex of kind 0 outputs it unchanged.
   */
  static materialFragment(maxPlanes, clipped, surfaceCount) {
    const PLANES = clipped ? `varying vec2 v_position; uniform vec3 u_planes[${maxPlanes}]; uniform int u_planeCount;` : "";
    const CLIP = clipped ? `for(int i=0;i<${maxPlanes};i++){if(i>=u_planeCount)break;if(dot(u_planes[i],vec3(v_position,1.0))<0.0)discard;}` : "";
    return `precision mediump float;
varying vec4 v_color; varying vec2 v_local; varying vec4 v_material; varying highp float v_time;
uniform vec4 u_materials[${surfaceCount * 5}]; uniform sampler2D u_stitchField;
${PLANES}
vec4 surfaceBounds; vec4 surfaceEffect0; vec4 surfaceEffect1; vec4 surfaceEffect2; vec4 surfaceEffect3;
#define u_bounds surfaceBounds
#define u_effect0 surfaceEffect0
#define u_effect1 surfaceEffect1
#define u_effect2 surfaceEffect2
#define u_effect3 surfaceEffect3
${HELPERS}
${YARN_FRAGMENT_BODY}
${SKETCH_FRAGMENT_BODY}
void main() {
  ${CLIP}
  int kind = int(v_material.x + 0.5);
  if (kind == 0) {
    gl_FragColor = v_color;
    return;
  }
  float alpha = v_color.a;
  if (alpha <= 0.0001) discard;
  // The surface constants are read once; the shading code below uses them dozens of times.
  int base = int(v_material.y + 0.5) * 5;
  surfaceBounds = u_materials[base];
  surfaceEffect0 = u_materials[base + 1];
  surfaceEffect1 = u_materials[base + 2];
  surfaceEffect2 = u_materials[base + 3];
  surfaceEffect3 = u_materials[base + 4];
  vec3 rgb = v_color.rgb / alpha;
  if (kind == 1) {
    rgb = shadeYarnFill(rgb);
    gl_FragColor = vec4(rgb * alpha, alpha);
  } else if (kind == 2) {
    shadeYarnEdge(rgb, alpha);
  } else if (kind == 3) {
    rgb = shadeSketchFill(rgb);
    gl_FragColor = vec4(rgb * alpha, alpha);
  } else {
    shadeSketchEdge(rgb, alpha);
  }
}`;
  }
};
var STITCH_CACHE = new YarnMaterial();
var STITCH_FIELD_PIXELS = STITCH_CACHE.stitchFieldPixels;
var MATERIAL_FRAGMENT = YarnMaterial.materialFragment;
var STITCH_FIELD_SIZE = 256;
var STITCH_FIELD_EXTENT = 0.8;
var STITCH_FIELD_MAX_DISTANCE = 0.25;
var STITCH_STRANDS = {
  left: [
    [-0.34, -0.36],
    [-0.32, -0.06],
    [-0.18, 0.17],
    [-0.025, 0.34]
  ],
  right: [
    [0.34, -0.36],
    [0.32, -0.06],
    [0.18, 0.17],
    [0.025, 0.34]
  ],
  under: [
    [-0.48, -0.46],
    [-0.22, -0.57],
    [0.22, -0.57],
    [0.48, -0.46]
  ]
};
var STITCH_TWISTS = [
  [
    [-0.32, -0.12],
    [-0.16, -0.13]
  ],
  [
    [0.22, 0.18],
    [0.37, 0.08]
  ]
];
var HELPERS = `float hashCell(vec2 cell, float salt) {
  return fract(sin(dot(cell, vec2(127.1, 311.7)) + u_effect0.x * 74.7 + salt * 19.19) * 43758.5453);
}
float lineMask(float distanceToLine, float width) {
  float aa = max(width * 0.16, 0.025);
  return 1.0 - smoothstep(max(0.0, width * 0.5 - aa), width * 0.5 + aa, distanceToLine);
}
vec3 tintTo(vec3 base, float amount) {
  return amount < 0.0 ? mix(base, vec3(0.0), -amount) : mix(base, vec3(1.0), amount);
}`;
var YARN_FRAGMENT_BODY = `
vec3 shadeYarnFill(vec3 base) {
  float stitchWidth = abs(u_effect0.y), stitchHeight = u_effect0.z;
  if (u_effect0.w < 0.0 || stitchWidth <= 0.0 || stitchHeight <= 0.0) return base;
  float cols = max(2.0, ceil(u_bounds.z / stitchWidth));
  float rows = max(2.0, ceil(u_bounds.w / stitchHeight));
  float sx = u_bounds.z / cols, sy = u_bounds.w / rows;
  vec2 local = v_local;
  if (u_effect3.z > 0.5) {
    float rx = max(u_bounds.z * 0.5, 0.0001), ry = max(u_bounds.w * 0.5, 0.0001);
    float nx = clamp((local.x - (u_bounds.x + rx)) / rx, -1.35, 1.35);
    float ny = (local.y - (u_bounds.y + ry)) / ry;
    local.x += (sin(nx * 1.1) / 0.89120736 - nx) * rx;
    local.y += ry * 0.13 * nx * nx * (1.0 - ny * 0.24);
  }
  vec2 cell = (local - u_bounds.xy) / vec2(sx, sy);
  vec2 index = floor(cell);
  float jitterX = (hashCell(index, 71.0) - 0.5) * u_effect1.x;
  float jitterY = (hashCell(index, 39.0) - 0.5) * u_effect1.x;
  float scaleX = 1.0 + (hashCell(index, 57.0) - 0.5) * u_effect1.x;
  float scaleY = 1.0 + (hashCell(index, 91.0) - 0.5) * u_effect1.x;
  vec2 p = (fract(cell) - vec2(0.5 + jitterX, 0.5 + jitterY)) / vec2(scaleX, scaleY);
  p *= vec2(sx, sy);
  float stroke = min(sx, sy) * (abs(u_effect0.w) / stitchHeight);
  vec2 cellSize = vec2(sx, sy);
  float fieldScale = ${STITCH_FIELD_MAX_DISTANCE.toFixed(4)} * sqrt(sx * sy);
  vec2 qBase = p / cellSize;
  vec2 grooveShift = vec2(0.0, stroke * 0.06) / cellSize;
  vec2 lightShift = vec2(stroke * 0.14, stroke * 0.13) / cellSize;
  vec4 fieldMain = texture2D(u_stitchField, (qBase + ${STITCH_FIELD_EXTENT.toFixed(4)}) / ${(STITCH_FIELD_EXTENT * 2).toFixed(4)});
  vec4 fieldGroove = texture2D(u_stitchField, (qBase - grooveShift + ${STITCH_FIELD_EXTENT.toFixed(4)}) / ${(STITCH_FIELD_EXTENT * 2).toFixed(4)});
  vec4 fieldLight = texture2D(u_stitchField, (qBase + lightShift + ${STITCH_FIELD_EXTENT.toFixed(4)}) / ${(STITCH_FIELD_EXTENT * 2).toFixed(4)});
  float under = lineMask(fieldGroove.g * fieldScale, stroke*0.5) * 0.5;
  float groove = lineMask(fieldGroove.r * fieldScale, stroke*1.08) * 0.85;
  float yarn = lineMask(fieldMain.r * fieldScale, stroke*0.89);
  float light = lineMask(fieldLight.r * fieldScale, stroke*0.34) * 0.57;
  float twist = 0.0;
  if (mod(index.x + index.y, 2.0) < 1.0) {
    twist = lineMask(fieldMain.b * fieldScale, stroke*0.075) * 0.5;
  }
  vec3 dark = tintTo(base,-0.28), grooveColor = tintTo(base,-u_effect1.y);
  vec3 yarnColor = tintTo(base,0.10), highlight = tintTo(base,0.38);
  vec3 color = mix(base,dark,under);
  color = mix(color,grooveColor,groove);
  color = mix(color,yarnColor,yarn);
  color = mix(color,highlight,max(light*0.57,twist));
  return color;
}
void shadeYarnEdge(inout vec3 rgb, float alpha) {
  float radial = v_material.w;
  float along = v_material.z * u_effect3.y;
  float edgeWidth = u_effect1.w;
  float lobe = fract(along / max(u_effect1.z, 0.001));
  float relief = min(u_effect3.w, edgeWidth * 0.75);
  float wave = sin(lobe * 6.2831853) * relief * 0.35;
  float seam = lineMask(abs(radial - wave),edgeWidth*0.56);
  float seamDark = lineMask(abs(radial - wave - edgeWidth*0.06),edgeWidth*0.8)*0.7;
  float seamLight = lineMask(abs(radial - wave + edgeWidth*0.09),edgeWidth*0.17)*0.55;
  float spacing = max(u_effect2.x,0.001);
  float fiberIndex = floor(along / spacing);
  float jitter = hashCell(vec2(fiberIndex,0.0),22.0);
  float start = spacing * (fiberIndex + 0.22 + jitter * 0.48);
  float randomLength = 0.45 + hashCell(vec2(fiberIndex,0.0),5.0) * 0.95;
  float lengthLimit = min(u_effect2.y,max(u_bounds.z,u_bounds.w)*0.12)*randomLength;
  float lean = (hashCell(vec2(fiberIndex,0.0),14.0)-0.5)*lengthLimit*1.5;
  float alongDistance = abs(along - start - lean * clamp(radial/max(lengthLimit,0.001),0.0,1.0));
  float fiber = 0.0;
  if (u_effect3.x > 0.0 && fiberIndex < u_effect3.x && radial >= 0.0 && radial <= lengthLimit) {
    fiber = lineMask(alongDistance,u_effect2.z);
  }
  float coverage = max(max(seam,seamDark*0.6),max(seamLight,fiber*u_effect2.w));
  if (coverage < 0.012) discard;
  vec3 dark=tintTo(rgb,-0.28), yarn=tintTo(rgb,0.10), light=tintTo(rgb,0.38);
  rgb=mix(rgb,dark,seamDark*0.7);
  rgb=mix(rgb,yarn,seam);
  rgb=mix(rgb,light,max(seamLight,fiber*0.7));
  float outAlpha=alpha*coverage;
  gl_FragColor=vec4(rgb*outAlpha,outAlpha);
}`;
var SKETCH_FRAGMENT_BODY = `
vec3 shadeSketchFill(vec3 base) {
  float angle=u_effect2.z, spacing=max(u_effect2.w,0.001);
  vec2 direction=vec2(cos(angle),sin(angle));
  float phase=dot(v_local,direction)/spacing + hashCell(vec2(u_effect0.x,0.0),31.0);
  float distanceToHatch=abs(fract(phase)-0.5)*spacing;
  float hatch=lineMask(distanceToHatch,u_effect2.x)*u_effect2.y;
  return mix(base,tintTo(base,-0.48),hatch);
}
void shadeSketchEdge(inout vec3 rgb, float alpha) {
  float phase=mod(v_time,max(u_effect0.y,16.0))/max(u_effect0.y,16.0)*6.2831853;
  float wobble=sin(v_material.z*u_effect0.z*6.2831853+phase+u_effect0.x)*u_effect1.x;
  float echo=lineMask(abs(v_material.w-wobble),u_effect1.z)*u_effect1.w;
  if(echo<0.012)discard;
  rgb=mix(rgb,tintTo(rgb,-0.52),echo);
  float outAlpha=alpha*echo;
  gl_FragColor=vec4(rgb*outAlpha,outAlpha);
}`;

// modules/rendering/mesh-renderer.js
var MeshRendererRules = class _MeshRendererRules {
  static radianceChannels(rgba, site) {
    return CLAMP_RGBA(rgba, site);
  }
  static shader(instanced, partCount, morphCount, clipped, nonScalingStroke, worldMode = false, poseTexture = false, paintRegionCount = 0, materials = false, meshDetail = false) {
    const MATERIAL_INPUT = materials ? `attribute vec4 a_material; ${instanced ? "attribute" : "uniform"} vec4 i_extra;
varying vec2 v_local; varying vec4 v_material; varying highp float v_time;` : "", MATERIAL_OUTPUT = materials ? "v_local=local;v_material=a_material;v_time=i_extra.x;" : "";
    const PAINT_INPUT = paintRegionCount ? `attribute float a_paintRegion;uniform vec4 u_paintRegions[${paintRegionCount + 1}];` : "", PAINT_COLOR = paintRegionCount ? "vec4 authored=a_color;vec4 paint=u_paintRegions[int(a_paintRegion)];authored.rgb=mix(authored.rgb,paint.rgb,paint.a);" : "", BASE_COLOR = paintRegionCount ? "authored" : "a_color";
    const PART_POSE = partCount > 1 || poseTexture;
    const PART_INPUTS = PART_POSE ? `${partCount > 1 ? "attribute float a_part;" : ""}uniform vec4 u_parts[${partCount * 3}];` : "";
    const PART_SETUP = PART_POSE ? `int index=${partCount > 1 ? "int(a_part)*3" : "0"};vec4 row0=u_parts[index];vec4 row1=u_parts[index+1];vec4 pose=u_parts[index+2];` : "";
    const INPUTS = ["i_row0", "i_row1", "i_color", "i_params"].map((name) => `${instanced ? "attribute" : "uniform"} vec4 ${name};`).join("\n");
    const LOCAL = morphCount ? "a_position+a_morph.xy*(i_params.x" + (PART_POSE ? "+pose.x" : "") + ")" + (morphCount > 1 ? "+a_morph.zw*(i_params.y" + (PART_POSE ? "+pose.y" : "") + ")" : "") : "a_position";
    const STROKE_INPUTS = nonScalingStroke ? "attribute vec4 a_stroke;uniform vec2 u_strokeViewportSize;" : "";
    const STROKE_VARYING = clipped && nonScalingStroke ? "uniform mat3 u_inverseProjection;" : "";
    const STROKE_POSITION = nonScalingStroke ? `
vec2 tangentLocal=local+a_stroke.xy;
vec2 tangentPart=${PART_POSE ? "vec2(dot(row0.xyz,vec3(tangentLocal,1.0)),dot(row1.xyz,vec3(tangentLocal,1.0)))" : "tangentLocal"};
vec2 tangentWorld=vec2(dot(i_row0.xyz,vec3(tangentPart,1.0)),dot(i_row1.xyz,vec3(tangentPart,1.0)));
vec3 tangentProjected=u_projection*vec3(tangentWorld,1.0);
vec2 tangent=(tangentProjected.xy/tangentProjected.z-projected.xy/projected.z)*u_strokeViewportSize*0.5;float tangentLength=length(tangent);
if(dot(a_stroke.xy,a_stroke.xy)>0.5){
  if(tangentLength<0.000001){projected.z=0.0;}
  else{
    tangent/=tangentLength;vec2 normal=vec2(-tangent.y,tangent.x);
    vec2 pxOffset=tangent*a_stroke.z+normal*a_stroke.w;
    vec2 clipOffset=pxOffset*2.0/u_strokeViewportSize;
    projected.xy+=clipOffset*projected.z;
    ${clipped ? "vec3 clippedWorld=u_inverseProjection*vec3(projected.xy,projected.z);v_position=clippedWorld.xy/clippedWorld.z;" : ""}
  }
}` : "";
    if (worldMode) {
      const WORLD_INPUTS = ["i_row0", "i_row1", "i_row2", "i_params"].map((name) => `${instanced ? "attribute" : "uniform"} vec4 ${name};`).join("\n");
      const WORLD_STROKE_INPUTS = nonScalingStroke ? "attribute vec4 a_stroke;uniform vec2 u_strokeViewportSize;" + (clipped ? "uniform mat4 u_inverseViewProjection;" : "") : "";
      const WORLD_STROKE = nonScalingStroke ? `
vec2 tangentLocal=local+a_stroke.xy;
vec2 tangentPlane=${partCount > 1 ? "vec2(dot(row0.xyz,vec3(tangentLocal,1.0)),dot(row1.xyz,vec3(tangentLocal,1.0)))" : "tangentLocal"};
vec3 tangentWorld=vec3(dot(i_row0.xyz,vec3(tangentPlane,1.0)),dot(i_row1.xyz,vec3(tangentPlane,1.0)),dot(i_row2.xyz,vec3(tangentPlane,1.0)));
vec4 tangentProjected=u_viewProjection*vec4(tangentWorld,1.0);vec2 tangent=(tangentProjected.xy/tangentProjected.w-projected.xy/projected.w)*u_strokeViewportSize*0.5;float tangentLength=length(tangent);
if(dot(a_stroke.xy,a_stroke.xy)>0.5){
  if(tangentLength<0.000001){projected.w=0.0;}
  else{tangent/=tangentLength;vec2 normal=vec2(-tangent.y,tangent.x);vec2 pxOffset=tangent*a_stroke.z+normal*a_stroke.w;
    projected.xy+=pxOffset*2.0/u_strokeViewportSize*projected.w;${clipped ? "vec4 clippedWorld=u_inverseViewProjection*projected;v_position=clippedWorld.xy/clippedWorld.w;" : ""}}
}` : "";
      return `attribute vec2 a_position; attribute vec4 a_color; ${morphCount ? "attribute vec4 a_morph;" : ""} ${PART_INPUTS}
${WORLD_INPUTS}${WORLD_STROKE_INPUTS}${PAINT_INPUT}${MATERIAL_INPUT}
uniform mat4 u_viewProjection; uniform vec4 u_color; varying vec4 v_color; ${meshDetail ? "varying vec3 v_detail;" : ""} ${clipped ? "varying vec2 v_position;" : ""}
void main(){${PART_SETUP}
vec2 local=${LOCAL};${meshDetail ? "v_detail=vec3(local,max(i_row1.w,i_row2.w));" : ""}${MATERIAL_OUTPUT}vec2 plane=${PART_POSE ? "vec2(dot(row0.xyz,vec3(local,1.0)),dot(row1.xyz,vec3(local,1.0)))" : "local"};
vec3 world=vec3(dot(i_row0.xyz,vec3(plane,1.0)),dot(i_row1.xyz,vec3(plane,1.0)),dot(i_row2.xyz,vec3(plane,1.0)));
vec4 projected=u_viewProjection*vec4(world,1.0);${clipped ? "v_position=world.xy;" : ""}${WORLD_STROKE}
projected.z+=(i_params.w+${PART_POSE ? "pose.w" : "0.0"})*projected.w;gl_Position=projected;
${PAINT_COLOR}vec4 color=mix(${BASE_COLOR}*u_color,u_color,i_row1.w);color.a*=i_row0.w${PART_POSE ? "*pose.z" : ""};color.rgb=mix(color.rgb,vec3(1.0),i_row2.w);v_color=vec4(color.rgb*color.a,color.a);
}`;
    }
    return `attribute vec2 a_position; attribute vec4 a_color; ${morphCount ? "attribute vec4 a_morph;" : ""} ${PART_INPUTS}
${INPUTS}${STROKE_INPUTS}${PAINT_INPUT}${MATERIAL_INPUT}
uniform mat3 u_projection; varying vec4 v_color; ${meshDetail ? "varying vec3 v_detail;" : ""} ${clipped ? "varying vec2 v_position;" : ""}${STROKE_VARYING}
void main(){${PART_SETUP}
vec2 local=${LOCAL};${meshDetail ? "v_detail=vec3(local,max(i_row1.w,i_params.z));" : ""}${MATERIAL_OUTPUT}vec2 p=${PART_POSE ? "vec2(dot(row0.xyz,vec3(local,1.0)),dot(row1.xyz,vec3(local,1.0)))" : "local"};
vec2 world=vec2(dot(i_row0.xyz,vec3(p,1.0)),dot(i_row1.xyz,vec3(p,1.0)));
vec3 projected=u_projection*vec3(world,1.0);${clipped ? "v_position=world;" : ""}${STROKE_POSITION}
gl_Position=vec4(projected.xy,(i_params.w+${PART_POSE ? "pose.w" : "0.0"})*projected.z,projected.z);
${PAINT_COLOR}vec4 color=mix(${BASE_COLOR}*i_color,i_color,i_row1.w);color.a*=i_row0.w${PART_POSE ? "*pose.z" : ""};
color.rgb=mix(color.rgb,vec3(1.0),i_params.z);v_color=vec4(color.rgb*color.a,color.a);}`;
  }
  static fragment(maxPlanes, clipped, meshDetail = false) {
    const DETAIL = meshDetail ? MESH_DETAIL : "";
    const COLOR = meshDetail ? "shadeMeshDetail(v_color)" : "v_color";
    if (!clipped) {
      return `precision mediump float;varying vec4 v_color;${DETAIL}void main(){gl_FragColor=${COLOR};}`;
    }
    return `precision mediump float; varying vec4 v_color; varying vec2 v_position;
uniform vec3 u_planes[${maxPlanes}]; uniform int u_planeCount;${DETAIL}
void main(){for(int i=0;i<${maxPlanes};i++){if(i>=u_planeCount)break;if(dot(u_planes[i],vec3(v_position,1.0))<0.0)discard;}gl_FragColor=${COLOR};}`;
  }
  // Hidden pose parts and transparent material texels must not occlude other objects. Keep the ordinary colour
  // contract unchanged when depth writes are disabled, including copy/source-in blends and shader surfaces.
  static depthFragment(source) {
    return `uniform float u_depthWrite;
${source.replace(/void main\(\)\s*\{/, "void shade(){")}
void main(){shade();if(u_depthWrite>0.5&&gl_FragColor.a<=0.0)discard;}`;
  }
  static poseTextureShader(source) {
    return source.replace(/uniform vec4 u_parts\[\d+\];/, "uniform sampler2D u_poseTexture;").replace(
      /(int index=(?:int\(a_part\)\*3|0);)vec4 row0=u_parts\[index\];vec4 row1=u_parts\[index\+1\];vec4 pose=u_parts\[index\+2\];/,
      "$1int poseRow=int(-i_params.x-1.0);vec4 row0=texelFetch(u_poseTexture,ivec2(index,poseRow),0);vec4 row1=texelFetch(u_poseTexture,ivec2(index+1,poseRow),0);vec4 pose=texelFetch(u_poseTexture,ivec2(index+2,poseRow),0);"
    ).replaceAll("(i_params.x+pose.x)", "(pose.x)").replaceAll("(i_params.y+pose.y)", "(pose.y)");
  }
  static poseProgramShader(source) {
    return source.replace(/uniform vec4 u_parts\[\d+\];/, POSE_PROGRAM_FUNCTIONS).replace(
      /int index=(int\(a_part\)\*3|0);vec4 row0=u_parts\[index\];vec4 row1=u_parts\[index\+1\];vec4 pose=u_parts\[index\+2\];/,
      (_match, expression) => `int poseRow=int(-i_params.x-1.0);vec4 row0;vec4 row1;vec4 pose;poseEval(${expression === "0" ? "0" : expression.slice(0, -2)},poseRow,row0,row1,pose);`
    ).replaceAll("(i_params.x+pose.x)", "(pose.x)").replaceAll("(i_params.y+pose.y)", "(pose.y)");
  }
  // One startup/context-restore conversion, never a palette-specific geometry or per-frame upload. The optional
  // per-vertex streams follow the 11 authored floats: the paint region id, then the four material floats.
  static gpuVertexStream(vertices, regions, materials) {
    if (!regions && !materials) {
      return vertices;
    }
    const COUNT = vertices.length / 11, STRIDE2 = 11 + (regions ? 1 : 0) + (materials ? MATERIAL_VERTEX_FLOATS : 0);
    const PACKED = new Float32Array(COUNT * STRIDE2);
    for (let index = 0; index < COUNT; index++) {
      const AT = index * STRIDE2;
      PACKED.set(vertices.subarray(index * 11, index * 11 + 11), AT);
      let next = AT + 11;
      if (regions) {
        PACKED[next++] = regions[index];
      }
      if (materials) {
        PACKED.set(
          materials.subarray(index * MATERIAL_VERTEX_FLOATS, (index + 1) * MATERIAL_VERTEX_FLOATS),
          next
        );
      }
    }
    return PACKED;
  }
  static finiteArray(value, size, name) {
    if (!value || value.length !== size) {
      throw new TypeError(`${name}: ${size} finite numbers required`);
    }
    for (let i = 0; i < size; i++) {
      if (!Number.isFinite(value[i])) {
        throw new TypeError(`${name}: ${size} finite numbers required`);
      }
    }
  }
  static affineMatrix4(value, name) {
    _MeshRendererRules.finiteArray(value, 16, name);
    if (Math.abs(value[3]) > 1e-7 || Math.abs(value[7]) > 1e-7 || Math.abs(value[11]) > 1e-7 || Math.abs(value[15] - 1) > 1e-7) {
      throw new TypeError(`${name} must be an affine column-major 4x4 matrix`);
    }
  }
  static invertMatrix4(matrix) {
    const ROWS = Array.from(
      {
        length: 4
      },
      (_, row) => [
        matrix[row],
        matrix[4 + row],
        matrix[8 + row],
        matrix[12 + row],
        ...row === 0 ? [1, 0, 0, 0] : row === 1 ? [0, 1, 0, 0] : row === 2 ? [0, 0, 1, 0] : [0, 0, 0, 1]
      ]
    );
    for (let column = 0; column < 4; column++) {
      let pivot = column;
      for (let row = column + 1; row < 4; row++) {
        if (Math.abs(ROWS[row][column]) > Math.abs(ROWS[pivot][column])) {
          pivot = row;
        }
      }
      if (!Number.isFinite(ROWS[pivot][column]) || Math.abs(ROWS[pivot][column]) < 1e-12) {
        throw new RangeError("Clipped non-scaling strokes require an invertible viewProjection");
      }
      [ROWS[column], ROWS[pivot]] = [ROWS[pivot], ROWS[column]];
      const DIVISOR = ROWS[column][column];
      for (let j = 0; j < 8; j++) {
        ROWS[column][j] /= DIVISOR;
      }
      for (let row = 0; row < 4; row++) {
        if (row !== column) {
          const SCALE = ROWS[row][column];
          for (let j = 0; j < 8; j++) {
            ROWS[row][j] -= SCALE * ROWS[column][j];
          }
        }
      }
    }
    const INVERSE = new Float32Array(16);
    for (let row = 0; row < 4; row++) {
      for (let column = 0; column < 4; column++) {
        INVERSE[column * 4 + row] = ROWS[row][column + 4];
      }
    }
    return INVERSE;
  }
  static invertProjection(projection) {
    const [A_LOCAL, D_LOCAL, G_LOCAL, B_LOCAL, E_LOCAL, H_LOCAL, C_LOCAL, F_LOCAL, I_LOCAL] = projection;
    const A = E_LOCAL * I_LOCAL - F_LOCAL * H_LOCAL, B = F_LOCAL * G_LOCAL - D_LOCAL * I_LOCAL, C = D_LOCAL * H_LOCAL - E_LOCAL * G_LOCAL, D = C_LOCAL * H_LOCAL - B_LOCAL * I_LOCAL, E = A_LOCAL * I_LOCAL - C_LOCAL * G_LOCAL, F = B_LOCAL * G_LOCAL - A_LOCAL * H_LOCAL, G = B_LOCAL * F_LOCAL - C_LOCAL * E_LOCAL, H = C_LOCAL * D_LOCAL - A_LOCAL * F_LOCAL, I = A_LOCAL * E_LOCAL - B_LOCAL * D_LOCAL;
    const DETERMINANT = A_LOCAL * A + B_LOCAL * B + C_LOCAL * C;
    if (!Number.isFinite(DETERMINANT) || Math.abs(DETERMINANT) < 1e-12) {
      throw new RangeError("Non-scaling strokes require an invertible projection");
    }
    return Float32Array.from([A, B, C, D, E, F, G, H, I], (value) => value / DETERMINANT);
  }
  static packParts(parts, count, output) {
    if (parts !== null && (!Array.isArray(parts) || parts.length !== count)) {
      throw new TypeError("One pose per authored mesh part required");
    }
    for (let i = 0; i < count; i++) {
      const PART = parts?.[i], M = PART?.transform ?? IDENTITY3, MORPH = PART?.morph ?? ZERO_MORPH;
      _MeshRendererRules.finiteArray(M, 6, "part transform");
      _MeshRendererRules.finiteArray(MORPH, 2, "part morph");
      const OPACITY = CLAMP_ALPHA(PART?.opacity ?? 1, "mesh part opacity");
      const AT = i * 12;
      output[AT] = M[0];
      output[AT + 1] = M[2];
      output[AT + 2] = M[4];
      output[AT + 3] = 0;
      output[AT + 4] = M[1];
      output[AT + 5] = M[3];
      output[AT + 6] = M[5];
      output[AT + 7] = 0;
      const DEPTH = PART?.depth ?? 0;
      if (!Number.isFinite(DEPTH) || DEPTH < -1 || DEPTH > 1) {
        throw new RangeError("part depth must be in [-1,1]");
      }
      output[AT + 8] = MORPH[0];
      output[AT + 9] = MORPH[1];
      output[AT + 10] = PART?.visible === false ? 0 : OPACITY;
      output[AT + 11] = DEPTH;
    }
  }
  static meshPartBounds(vertices, partCount, morphCount) {
    const BOUNDS = Array.from(
      {
        length: partCount
      },
      () => ({
        minX: Infinity,
        minY: Infinity,
        maxX: -Infinity,
        maxY: -Infinity,
        minDx0: Infinity,
        minDy0: Infinity,
        maxDx0: -Infinity,
        maxDy0: -Infinity,
        minDx1: Infinity,
        minDy1: Infinity,
        maxDx1: -Infinity,
        maxDy1: -Infinity
      })
    );
    for (let at = 0; at < vertices.length; at += 11) {
      const BOUND = BOUNDS[vertices[at + 10]], X = vertices[at], Y = vertices[at + 1];
      BOUND.minX = Math.min(BOUND.minX, X);
      BOUND.maxX = Math.max(BOUND.maxX, X);
      BOUND.minY = Math.min(BOUND.minY, Y);
      BOUND.maxY = Math.max(BOUND.maxY, Y);
      const DX0 = morphCount > 0 ? vertices[at + 6] : 0, DY0 = morphCount > 0 ? vertices[at + 7] : 0;
      const DX1 = morphCount > 1 ? vertices[at + 8] : 0, DY1 = morphCount > 1 ? vertices[at + 9] : 0;
      BOUND.minDx0 = Math.min(BOUND.minDx0, DX0);
      BOUND.maxDx0 = Math.max(BOUND.maxDx0, DX0);
      BOUND.minDy0 = Math.min(BOUND.minDy0, DY0);
      BOUND.maxDy0 = Math.max(BOUND.maxDy0, DY0);
      BOUND.minDx1 = Math.min(BOUND.minDx1, DX1);
      BOUND.maxDx1 = Math.max(BOUND.maxDx1, DX1);
      BOUND.minDy1 = Math.min(BOUND.minDy1, DY1);
      BOUND.maxDy1 = Math.max(BOUND.maxDy1, DY1);
    }
    for (const BOUND of BOUNDS) {
      if (!Number.isFinite(BOUND.minX)) {
        BOUND.minX = BOUND.minY = BOUND.maxX = BOUND.maxY = 0;
      }
      for (const KEY of ["minDx0", "minDy0", "maxDx0", "maxDy0", "minDx1", "minDy1", "maxDx1", "maxDy1"]) {
        if (!Number.isFinite(BOUND[KEY])) {
          BOUND[KEY] = 0;
        }
      }
    }
    return BOUNDS;
  }
};
var IDENTITY3 = Object.freeze([1, 0, 0, 1, 0, 0]);
var ZERO_MORPH = Object.freeze([0, 0]);
var WHITE2 = Object.freeze([1, 1, 1, 1]);
var ATTRIBUTES = [
  {
    name: "a_position",
    size: 2,
    offset: 0
  },
  {
    name: "a_color",
    size: 4,
    offset: 8
  },
  {
    name: "a_morph",
    size: 4,
    offset: 24
  },
  {
    name: "a_part",
    size: 1,
    offset: 40
  }
];
var INSTANCE_ATTRIBUTES = ["i_row0", "i_row1", "i_color", "i_params"].map((name, i) => ({
  name,
  size: 4,
  offset: i * 16,
  source: "instance"
}));
var WORLD_INSTANCE_ATTRIBUTES = ["i_row0", "i_row1", "i_row2", "i_params"].map((name, i) => ({
  name,
  size: 4,
  offset: i * 16,
  source: "instance"
}));
var PLAIN_INSTANCE_FLOATS = 16;
var MATERIAL_INSTANCE_FLOATS = 20;
var MATERIAL_INSTANCE_ATTRIBUTE = { name: "i_extra", size: 4, offset: 64, source: "instance" };
var MATERIAL_VERTEX_FLOATS = 4;
var NO_TEXTURES2 = Object.freeze([]);
var NO_CLIPS2 = Object.freeze([]);
var EMPTY_OPTIONS2 = Object.freeze({});
var PLAIN_INSTANCE_UNIFORMS = Object.freeze(["i_row0", "i_row1", "i_color", "i_params"]);
var WORLD_INSTANCE_UNIFORMS = Object.freeze(["i_row0", "i_row1", "i_row2", "i_params"]);
var PLAIN_MATERIAL_INSTANCE_UNIFORMS = Object.freeze([...PLAIN_INSTANCE_UNIFORMS, "i_extra"]);
var WORLD_MATERIAL_INSTANCE_UNIFORMS = Object.freeze([...WORLD_INSTANCE_UNIFORMS, "i_extra"]);
var MeshRenderer = class {
  constructor(device, {
    maxMeshes = 512,
    maxMeshBytes = 32 * 1024 * 1024,
    maxInstances = 2048,
    safeAlphaRunBatching = true,
    poseBackend = "auto",
    orderedMeshQuads = false
  } = {}) {
    for (const [KEY, VALUE] of Object.entries({
      maxMeshes,
      maxMeshBytes,
      maxInstances
    })) {
      if (!Number.isSafeInteger(VALUE) || VALUE < 1) {
        throw new RangeError(`${KEY} must be positive`);
      }
    }
    if (typeof orderedMeshQuads !== "boolean") {
      throw new TypeError("orderedMeshQuads must be a boolean");
    }
    if (typeof safeAlphaRunBatching !== "boolean") {
      throw new TypeError("safeAlphaRunBatching must be a boolean");
    }
    this.device = device;
    if (!["auto", "cpu", "uniform"].includes(poseBackend)) {
      throw new TypeError("poseBackend must be auto, cpu or uniform");
    }
    this.poseBackend = poseBackend;
    this.poseRenderer = null;
    this.maxMeshes = maxMeshes;
    this.maxMeshBytes = maxMeshBytes;
    this.maxInstances = maxInstances;
    this.safeAlphaRunBatching = safeAlphaRunBatching;
    if (maxInstances * 64 > device.maxBufferBytes) {
      throw new RangeError("Mesh instance buffer exceeds device byte limit");
    }
    this.maxPlanes = Math.max(1, Math.min(32, device.gl.getParameter(device.gl.MAX_FRAGMENT_UNIFORM_VECTORS) - 2));
    this.instanced = device.instancingSupported === true;
    this.ordered = orderedMeshQuads ? new OrderedTriangleBatch(device, { maxInstances, maxMeshBytes, maxPlanes: this.maxPlanes }) : null;
    this.instances = new Float32Array(maxInstances * 16);
    this.instanceBuffer = this.instanced ? device.createVertexBuffer({
      capacityBytes: this.instances.byteLength
    }) : null;
    this.pipelines = /* @__PURE__ */ new Map();
    this.pipelineUniforms = /* @__PURE__ */ new Map();
    this.materialInstances = null;
    this.materialRunCache = /* @__PURE__ */ new WeakMap();
    this.stitchField = null;
    this.materialTextureSets = /* @__PURE__ */ new WeakMap();
    this.meshes = /* @__PURE__ */ new Set();
    this.bytes = 0;
    this.count = 0;
    this.pending = null;
    this.planes = new Float32Array(this.maxPlanes * 3);
    this.partScratch = new Float32Array(16 * 12);
    this.paintScratch = null;
    this.paintState = null;
    this.alphaRunScratch = [];
    this.alphaRunCache = /* @__PURE__ */ new WeakMap();
    this.alphaQueue = new Array(maxInstances);
    this.alphaQueueBounds = {
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0
    };
    this.alphaBoundsScratch = {
      minX: 0,
      minY: 0,
      maxX: 0,
      maxY: 0
    };
    this.alphaQueueParts = new Float32Array(16 * 12);
    this.alphaQueueCount = 0;
    this.alphaQueueState = null;
    this.metrics = {
      draws: 0,
      instances: 0,
      geometryUploads: 0,
      geometryBytesUploaded: 0,
      instanceBytesUploaded: 0,
      partUniformBytesSubmitted: 0,
      alphaRunCacheHits: 0,
      alphaRunCacheMisses: 0,
      alphaRunSafeBatches: 0,
      alphaRunBatchedInstances: 0,
      alphaRunDrawsSaved: 0,
      alphaRunSafeRunDraws: 0,
      alphaRunImmediateRunDraws: 0,
      alphaRunOverlapBoundaries: 0,
      alphaRunSignatureBoundaries: 0,
      alphaRunUnbatchableBounds: 0,
      alphaRunImmediateInstances: 0,
      flushReasons: /* @__PURE__ */ Object.create(null),
      drawDispatchReasons: /* @__PURE__ */ Object.create(null)
    };
    this.state = "ready";
    this.failure = null;
    this.onLost = () => {
      this.discard();
      this.state = "lost";
    };
    this.onRestored = () => {
      try {
        if (this.instanced && !device.instancingSupported) {
          throw new Error("Restored context no longer supports mesh instancing");
        }
        for (const MESH of this.meshes) {
          device.uploadVertices(MESH.buffer, MESH.gpuVertices);
          if (MESH.indices) {
            device.uploadIndices(MESH.indexBuffer, MESH.indices);
          }
          for (const VARIANT of MESH.expressionIndices.values()) {
            if (VARIANT.indices.length) {
              device.uploadIndices(VARIANT.indexBuffer, VARIANT.indices);
            }
          }
          for (const VARIANT of MESH.indexVariants.values()) {
            if (VARIANT.indices.length) {
              device.uploadIndices(VARIANT.indexBuffer, VARIANT.indices);
            }
          }
        }
        this.state = "ready";
        this.failure = null;
      } catch (error) {
        this.state = "failed";
        this.failure = error.message;
      }
    };
    device.canvas.addEventListener("webglcontextlost", this.onLost);
    device.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this.unregisterBatcher = device.registerBatcher((reason) => this.flush(reason));
    this.disposed = false;
  }
  _poses() {
    if (!this.poseRenderer) {
      this.poseRenderer = new PoseRenderer(this.device, {
        backend: this.poseBackend,
        cacheMatrices: this.ordered !== null,
        onBoundary: () => this.device.flushBatchers("poseResourceBoundary")
      });
    }
    return this.poseRenderer;
  }
  createPoseSource(program) {
    return this._poses().createSource(program);
  }
  deletePoseSource(source) {
    return this.poseRenderer?.deleteSource(source) ?? false;
  }
  createPoseInstance(source) {
    return this._poses().createInstance(source);
  }
  deletePoseInstance(instance) {
    return this.poseRenderer?.deleteInstance(instance) ?? false;
  }
  preparePose(instance, options) {
    return this._poses().prepare(instance, options);
  }
  prepareCpuPose(instance, parts, morph, reason) {
    return this._poses().prepareCpu(instance, parts, morph, reason);
  }
  recordPoseFallback(reason) {
    this._poses().recordFallback(reason);
  }
  /** Updates all prepared numeric poses without changing visible submission order. */
  preparePoses() {
    this.poseRenderer?.flushUpdates();
  }
  poseStats() {
    return this.poseRenderer?.stats() ?? null;
  }
  _detailTextures(mesh, uniforms, textures = NO_TEXTURES2) {
    const DETAIL = this.meshDetail;
    if (!DETAIL || mesh.materials) {
      return textures;
    }
    const OUTPUT = this.detailTextures ??= [];
    OUTPUT.length = 0;
    for (const TEXTURE of textures) {
      OUTPUT.push(TEXTURE);
    }
    uniforms.u_detailTexture = OUTPUT.length;
    uniforms.u_detailRect = DETAIL.rect;
    uniforms.u_detailRepeat = DETAIL.repeat;
    uniforms.u_detailRowStep = DETAIL.rowStep;
    uniforms.u_detailSun = DETAIL.sun;
    OUTPUT.push(DETAIL.texture);
    return OUTPUT;
  }
  _pipeline(mesh, clipped, worldMode = false, poseMode = 0) {
    const DETAIL = Boolean(this.meshDetail && !mesh.materials);
    const KEY = (((((mesh.partCount * 3 + mesh.morphCount) * 2 + (clipped ? 1 : 0)) * 2 + (mesh.hasNonScalingStroke ? 1 : 0)) * 2 + (worldMode ? 1 : 0)) * 3 + poseMode) * 9 + (mesh.paintRegionNames?.length ?? 0) + (mesh.materials?.count ?? 0) * 65536 + Number(DETAIL) * 2 ** 24;
    let pipeline = this.pipelines.get(KEY);
    if (pipeline) {
      return pipeline;
    }
    const UNIFORMS3 = worldMode ? {
      u_viewProjection: "matrix4fv",
      u_color: "4f"
    } : {
      u_projection: "matrix3fv"
    };
    UNIFORMS3.u_depthWrite = "1f";
    if (DETAIL) {
      Object.assign(UNIFORMS3, {
        u_detailTexture: "1i",
        u_detailRect: "4f",
        u_detailRepeat: "2f",
        u_detailRowStep: "1f",
        u_detailSun: "3f"
      });
    }
    if (clipped) {
      Object.assign(UNIFORMS3, {
        "u_planes[0]": "3fv",
        u_planeCount: "1i"
      });
    }
    if (clipped && worldMode && mesh.hasNonScalingStroke) {
      UNIFORMS3.u_inverseViewProjection = "matrix4fv";
    }
    if (mesh.hasNonScalingStroke) {
      UNIFORMS3.u_strokeViewportSize = "2f";
      if (clipped && !worldMode) {
        UNIFORMS3.u_inverseProjection = "matrix3fv";
      }
    }
    if (poseMode === 1) {
      UNIFORMS3.u_poseTexture = "1i";
    } else if (poseMode === 2) {
      Object.assign(UNIFORMS3, { u_program: "1i", u_state: "1i", u_overrides: "1i", u_programWidth: "1i" });
    } else if (mesh.partCount > 1) {
      UNIFORMS3["u_parts[0]"] = "4fv";
    }
    if (mesh.paintRegionNames) {
      UNIFORMS3["u_paintRegions[0]"] = "4fv";
    }
    if (mesh.materials) {
      UNIFORMS3["u_materials[0]"] = "4fv";
      UNIFORMS3.u_stitchField = "1i";
    }
    if (!this.instanced) {
      for (const NAME of worldMode ? ["i_row0", "i_row1", "i_row2", "i_params"] : ["i_row0", "i_row1", "i_color", "i_params"]) {
        UNIFORMS3[NAME] = "4f";
      }
      if (mesh.materials) {
        UNIFORMS3.i_extra = "4f";
      }
    }
    pipeline = this.device.createPipeline({
      vertex: [(source) => source, MeshRendererRules.poseTextureShader, MeshRendererRules.poseProgramShader][poseMode](
        MeshRendererRules.shader(
          this.instanced,
          poseMode ? Math.max(2, mesh.partCount) : mesh.partCount,
          mesh.morphCount,
          clipped,
          mesh.hasNonScalingStroke,
          worldMode,
          poseMode,
          mesh.paintRegionNames?.length ?? 0,
          Boolean(mesh.materials),
          DETAIL
        )
      ),
      fragment: MeshRendererRules.depthFragment(
        mesh.materials ? MATERIAL_FRAGMENT(this.maxPlanes, clipped, mesh.materials.count) : MeshRendererRules.fragment(this.maxPlanes, clipped, DETAIL)
      ),
      stride: mesh.bufferStrideFloats * 4,
      ...this.instanced ? { instanceStride: mesh.instanceFloats * 4 } : {},
      attributes: [
        ...mesh.paintRegionNames ? [{ name: "a_paintRegion", size: 1, offset: 44 }] : [],
        ...mesh.materials ? [{ name: "a_material", size: 4, offset: 44 + (mesh.paintRegionNames ? 4 : 0) }] : [],
        ...mesh.hasNonScalingStroke ? ATTRIBUTES.filter((attribute) => attribute.name !== "a_morph") : ATTRIBUTES,
        ...mesh.hasNonScalingStroke ? [
          {
            name: "a_stroke",
            size: 4,
            offset: 24
          }
        ] : [],
        ...this.instanced ? worldMode ? WORLD_INSTANCE_ATTRIBUTES : INSTANCE_ATTRIBUTES : [],
        ...this.instanced && mesh.materials ? [MATERIAL_INSTANCE_ATTRIBUTE] : []
      ],
      uniforms: UNIFORMS3
    });
    this.pipelines.set(KEY, pipeline);
    return pipeline;
  }
  createMesh(data) {
    this._ready();
    const INDICES = data?.indices;
    const EXPRESSION_INDICES = data?.expressionIndices === void 0 ? {} : data.expressionIndices;
    const INDEX_VARIANTS = data?.indexVariants === void 0 ? {} : data.indexVariants;
    const NON_SCALING_STROKE = data?.nonScalingStroke ?? false;
    if (!(data?.vertices instanceof Float32Array) || data.vertices.length < 33 || data.vertices.length % 11 || data.strideFloats !== 11 || typeof NON_SCALING_STROKE !== "boolean" || !Number.isSafeInteger(data.partCount) || data.partCount < 1 || data.partCount > 16 || !Number.isSafeInteger(data.morphCount) || data.morphCount < 0 || data.morphCount > 2 || INDICES !== void 0 && (!(INDICES instanceof Uint16Array) || INDICES.length < 3 || INDICES.length % 3 || data.vertices.length / 11 > 65536 || INDICES.some((index) => index >= data.vertices.length / 11)) || INDICES === void 0 && data.vertices.length % 33 || !EXPRESSION_INDICES || typeof EXPRESSION_INDICES !== "object" || Array.isArray(EXPRESSION_INDICES) || !INDEX_VARIANTS || typeof INDEX_VARIANTS !== "object" || Array.isArray(INDEX_VARIANTS)) {
      throw new TypeError("Mesh geometry with complete triangles and 1..16 parts required");
    }
    const EXPRESSION_ENTRIES = Object.entries(EXPRESSION_INDICES), INDEX_VARIANT_ENTRIES = Object.entries(INDEX_VARIANTS);
    const VARIANT_NAMES = new Set(EXPRESSION_ENTRIES.map(([name]) => name));
    if (EXPRESSION_ENTRIES.some(
      ([name, variant]) => !name || !(variant instanceof Uint16Array) || variant.length % 3 || variant.some((index) => index >= data.vertices.length / 11)
    ) || INDEX_VARIANT_ENTRIES.some(
      ([name, variant]) => !/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(name) || VARIANT_NAMES.has(name) || !(variant instanceof Uint16Array) || variant.length % 3 || variant.some((index) => index >= data.vertices.length / 11)
    )) {
      throw new TypeError("Invalid named mesh index variants or expression index variants");
    }
    if (data.vertices.some((n) => !Number.isFinite(n))) {
      throw new TypeError("Mesh values must be finite");
    }
    for (let i = 0; i < data.vertices.length; i++) {
      if (i % 11 >= 2 && i % 11 < 5 && data.vertices[i] < 0) {
        throw new RangeError("Mesh RGBA requires finite RGB >= 0 and a finite alpha");
      }
      if (i % 11 === 10 && (!Number.isSafeInteger(data.vertices[i]) || data.vertices[i] < 0 || data.vertices[i] >= data.partCount)) {
        throw new RangeError("Mesh part index outside partCount");
      }
      if (i % 11 >= 6 + data.morphCount * 2 && i % 11 < 10 && data.vertices[i] !== 0 && !NON_SCALING_STROKE) {
        throw new RangeError("Mesh deltas exceed declared morphCount");
      }
    }
    if (NON_SCALING_STROKE && data.morphCount) {
      throw new TypeError("Non-scaling stroke meshes cannot use vertex morph targets");
    }
    const VARIANT_BYTE_LENGTH = [...EXPRESSION_ENTRIES, ...INDEX_VARIANT_ENTRIES].reduce(
      (total, [, variant]) => total + variant.byteLength,
      0
    );
    VALIDATE_PAINT_REGION_DATA(data.paintRegions, data.vertices.length / 11, INDICES);
    if (data.paintRegions) {
      for (const [, VARIANT] of [...EXPRESSION_ENTRIES, ...INDEX_VARIANT_ENTRIES]) {
        VALIDATE_PAINT_REGION_DATA(data.paintRegions, data.vertices.length / 11, VARIANT);
      }
    }
    const MATERIALS = data.materials;
    let ownedMaterials = null;
    if (MATERIALS !== void 0) {
      const SURFACES = MATERIALS?.table?.length / MATERIAL_RECORD_FLOATS;
      if (!(MATERIALS?.vertices instanceof Float32Array) || !(MATERIALS.table instanceof Float32Array) || MATERIALS.vertices.length !== data.vertices.length / 11 * MATERIAL_VERTEX_FLOATS || !Number.isSafeInteger(SURFACES) || SURFACES < 1 || SURFACES > MAX_MATERIAL_SURFACES || MATERIALS.table.some((n) => !Number.isFinite(n))) {
        throw new TypeError("Mesh materials need a per-vertex stream and a table of 1..16 surfaces");
      }
      for (let at = 0; at < MATERIALS.vertices.length; at += MATERIAL_VERTEX_FLOATS) {
        const KIND = MATERIALS.vertices[at], SURFACE = MATERIALS.vertices[at + 1];
        if (!Number.isInteger(KIND) || KIND < MATERIAL_KIND.none || KIND > MATERIAL_KIND.sketchEdge || !Number.isInteger(SURFACE) || SURFACE < 0 || SURFACE >= SURFACES || !Number.isFinite(MATERIALS.vertices[at + 2]) || !Number.isFinite(MATERIALS.vertices[at + 3])) {
          throw new RangeError("Mesh material kind or surface index is invalid");
        }
      }
      ownedMaterials = Object.freeze({
        vertices: MATERIALS.vertices.slice(),
        table: MATERIALS.table.slice(),
        count: SURFACES
      });
    }
    const PAINT_INDICES = data.paintRegions?.indices, BUFFER_STRIDE = 11 + (PAINT_INDICES ? 1 : 0) + (ownedMaterials ? MATERIAL_VERTEX_FLOATS : 0);
    const GPU_VERTEX_BYTES = data.vertices.length / 11 * BUFFER_STRIDE * 4;
    const UPLOAD_BYTE_LENGTH = GPU_VERTEX_BYTES + (INDICES?.byteLength ?? 0) + VARIANT_BYTE_LENGTH;
    const BYTE_LENGTH = UPLOAD_BYTE_LENGTH + (PAINT_INDICES || ownedMaterials ? data.vertices.byteLength : 0) + (ownedMaterials ? ownedMaterials.vertices.byteLength + ownedMaterials.table.byteLength : 0);
    if (this.meshes.size >= this.maxMeshes || this.bytes + BYTE_LENGTH > this.maxMeshBytes) {
      throw new RangeError("Retained mesh budget exceeded");
    }
    const VERTICES = data.vertices.slice();
    for (let i = 5; i < VERTICES.length; i += 11) {
      VERTICES[i] = CLAMP_ALPHA(VERTICES[i], "mesh vertex alpha");
    }
    const GPU_VERTICES = MeshRendererRules.gpuVertexStream(VERTICES, PAINT_INDICES, ownedMaterials?.vertices), OWNED_INDICES = INDICES?.slice(), BUFFER = this.device.createVertexBuffer({
      capacityBytes: GPU_VERTICES.byteLength
    });
    let indexBuffer;
    const OWNED_EXPRESSIONS = /* @__PURE__ */ new Map(), OWNED_VARIANTS = /* @__PURE__ */ new Map();
    try {
      this.device.uploadVertices(BUFFER, GPU_VERTICES);
      if (OWNED_INDICES) {
        indexBuffer = this.device.createIndexBuffer({
          capacityBytes: OWNED_INDICES.byteLength
        });
        this.device.uploadIndices(indexBuffer, OWNED_INDICES);
      }
      for (const [NAME, SOURCE] of EXPRESSION_ENTRIES) {
        const VARIANT_INDICES = SOURCE.slice();
        const VARIANT_BUFFER = VARIANT_INDICES.length ? this.device.createIndexBuffer({
          capacityBytes: VARIANT_INDICES.byteLength
        }) : null;
        const VARIANT = {
          indices: VARIANT_INDICES,
          indexBuffer: VARIANT_BUFFER,
          count: VARIANT_INDICES.length
        };
        OWNED_EXPRESSIONS.set(NAME, VARIANT);
        if (VARIANT_BUFFER) {
          this.device.uploadIndices(VARIANT_BUFFER, VARIANT_INDICES);
        }
      }
      for (const [NAME, SOURCE] of INDEX_VARIANT_ENTRIES) {
        const VARIANT_INDICES = SOURCE.slice();
        const VARIANT_BUFFER = VARIANT_INDICES.length ? this.device.createIndexBuffer({
          capacityBytes: VARIANT_INDICES.byteLength
        }) : null;
        const VARIANT = {
          indices: VARIANT_INDICES,
          indexBuffer: VARIANT_BUFFER,
          count: VARIANT_INDICES.length
        };
        OWNED_VARIANTS.set(NAME, VARIANT);
        if (VARIANT_BUFFER) {
          this.device.uploadIndices(VARIANT_BUFFER, VARIANT_INDICES);
        }
      }
    } catch (error) {
      for (const VARIANT of OWNED_EXPRESSIONS.values()) {
        if (VARIANT.indexBuffer) {
          this.device.deleteIndexBuffer(VARIANT.indexBuffer);
        }
      }
      for (const VARIANT of OWNED_VARIANTS.values()) {
        if (VARIANT.indexBuffer) {
          this.device.deleteIndexBuffer(VARIANT.indexBuffer);
        }
      }
      if (indexBuffer) {
        this.device.deleteIndexBuffer(indexBuffer);
      }
      this.device.deleteVertexBuffer(BUFFER);
      throw error;
    }
    const MESH = Object.freeze({
      renderer: this,
      buffer: BUFFER,
      indexBuffer,
      vertices: VERTICES,
      gpuVertices: GPU_VERTICES,
      indices: OWNED_INDICES,
      expressionIndices: OWNED_EXPRESSIONS,
      indexVariants: OWNED_VARIANTS,
      count: OWNED_INDICES?.length ?? VERTICES.length / 11,
      byteLength: BYTE_LENGTH,
      partCount: data.partCount,
      morphCount: data.morphCount,
      strideFloats: 11,
      bufferStrideFloats: BUFFER_STRIDE,
      paintRegionNames: data.paintRegions ? Object.freeze(data.paintRegions.names.slice()) : null,
      materials: ownedMaterials,
      instanceFloats: ownedMaterials ? MATERIAL_INSTANCE_FLOATS : PLAIN_INSTANCE_FLOATS,
      hasNonScalingStroke: NON_SCALING_STROKE,
      partBounds: MeshRendererRules.meshPartBounds(VERTICES, data.partCount, data.morphCount)
    });
    this.meshes.add(MESH);
    this.bytes += BYTE_LENGTH;
    try {
      if (this.ordered && !MESH.hasNonScalingStroke && !MESH.materials) {
        this.ordered.retain(MESH);
      }
    } catch (error) {
      this.deleteMesh(MESH);
      throw error;
    }
    if (ownedMaterials) {
      this._materialTextures(null);
    }
    this.device.stats.meshCreates++;
    this.metrics.geometryUploads++;
    this.metrics.geometryBytesUploaded += UPLOAD_BYTE_LENGTH;
    return MESH;
  }
  deleteMesh(mesh) {
    if (!this.meshes.has(mesh)) {
      return false;
    }
    if (this.pending?.mesh === mesh || this.alphaQueueCount && this.alphaQueueState.mesh === mesh) {
      this.flush("deleteMesh");
    }
    this.ordered?.release(mesh);
    this.alphaRunCache.delete(mesh);
    this.device.deleteVertexBuffer(mesh.buffer);
    if (mesh.indexBuffer) {
      this.device.deleteIndexBuffer(mesh.indexBuffer);
    }
    for (const VARIANT of mesh.expressionIndices.values()) {
      if (VARIANT.indexBuffer) {
        this.device.deleteIndexBuffer(VARIANT.indexBuffer);
      }
    }
    for (const VARIANT of mesh.indexVariants.values()) {
      if (VARIANT.indexBuffer) {
        this.device.deleteIndexBuffer(VARIANT.indexBuffer);
      }
    }
    this.meshes.delete(mesh);
    this.bytes -= mesh.byteLength;
    return true;
  }
  /** Captures state by value; subsequent transform/paint changes do not alter queued instances. */
  drawMesh(mesh, options = EMPTY_OPTIONS2) {
    this._drawInstances(mesh, options, options.matrix ?? IDENTITY3, 1, false);
  }
  _setPaintRegions(mesh, overrides) {
    const NAMES = mesh.paintRegionNames ?? [], SIZE = NAMES.length ? (NAMES.length + 1) * 4 : 0;
    this.paintScratch ??= new Float32Array((MAX_PAINT_REGIONS + 1) * 4);
    PACK_PAINT_REGIONS(NAMES, overrides, this.paintScratch);
    let same = (this.paintState?.length ?? 0) === SIZE;
    for (let index = 0; same && index < SIZE; index++) {
      same = this.paintState[index] === this.paintScratch[index];
    }
    if (same) {
      return;
    }
    this.flush("paintRegions");
    this.paintState = SIZE ? this.paintScratch.slice(0, SIZE) : null;
  }
  _screenBounds(mesh, matrices, instanceIndex, projection, morph) {
    if (mesh.hasNonScalingStroke || projection[2] !== 0 || projection[5] !== 0 || Math.abs(projection[8]) < 1e-12) {
      return null;
    }
    const WIDTH = this.device.activeRenderTarget?.width ?? this.device.canvas.width;
    const HEIGHT = this.device.activeRenderTarget?.height ?? this.device.canvas.height;
    const MATRIX_AT = instanceIndex * 6, M0 = matrices[MATRIX_AT], M1 = matrices[MATRIX_AT + 1], M2 = matrices[MATRIX_AT + 2], M3 = matrices[MATRIX_AT + 3], M4 = matrices[MATRIX_AT + 4], M5 = matrices[MATRIX_AT + 5];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let partIndex = 0; partIndex < mesh.partCount; partIndex++) {
      const BOUND = mesh.partBounds[partIndex], AT = partIndex * 12, POSE_MORPH0 = morph[0] + this.partScratch[AT + 8], POSE_MORPH1 = morph[1] + this.partScratch[AT + 9];
      const X0 = BOUND.minX + (POSE_MORPH0 < 0 ? BOUND.maxDx0 : BOUND.minDx0) * POSE_MORPH0 + (POSE_MORPH1 < 0 ? BOUND.maxDx1 : BOUND.minDx1) * POSE_MORPH1;
      const X1 = BOUND.maxX + (POSE_MORPH0 < 0 ? BOUND.minDx0 : BOUND.maxDx0) * POSE_MORPH0 + (POSE_MORPH1 < 0 ? BOUND.minDx1 : BOUND.maxDx1) * POSE_MORPH1;
      const Y0 = BOUND.minY + (POSE_MORPH0 < 0 ? BOUND.maxDy0 : BOUND.minDy0) * POSE_MORPH0 + (POSE_MORPH1 < 0 ? BOUND.maxDy1 : BOUND.minDy1) * POSE_MORPH1;
      const Y1 = BOUND.maxY + (POSE_MORPH0 < 0 ? BOUND.minDy0 : BOUND.maxDy0) * POSE_MORPH0 + (POSE_MORPH1 < 0 ? BOUND.minDy1 : BOUND.maxDy1) * POSE_MORPH1;
      const PA = this.partScratch[AT], PC = this.partScratch[AT + 1], PE = this.partScratch[AT + 2];
      const PB = this.partScratch[AT + 4], PD = this.partScratch[AT + 5], PF = this.partScratch[AT + 6];
      for (let xi = 0; xi < 2; xi++) {
        for (let yi = 0; yi < 2; yi++) {
          const X = xi ? X1 : X0, Y = yi ? Y1 : Y0, PART_X = PA * X + PC * Y + PE, PART_Y = PB * X + PD * Y + PF;
          const WORLD_X = M0 * PART_X + M2 * PART_Y + M4, WORLD_Y = M1 * PART_X + M3 * PART_Y + M5;
          const CLIP_X = projection[0] * WORLD_X + projection[3] * WORLD_Y + projection[6], CLIP_Y = projection[1] * WORLD_X + projection[4] * WORLD_Y + projection[7];
          const PX = (CLIP_X / projection[8] + 1) * WIDTH / 2, PY = (1 - CLIP_Y / projection[8]) * HEIGHT / 2;
          if (!Number.isFinite(PX) || !Number.isFinite(PY)) {
            return null;
          }
          minX = Math.min(minX, PX);
          maxX = Math.max(maxX, PX);
          minY = Math.min(minY, PY);
          maxY = Math.max(maxY, PY);
        }
      }
    }
    if (!Number.isFinite(minX)) {
      return null;
    }
    const BOUNDS = this.alphaBoundsScratch;
    BOUNDS.minX = minX - 1.5;
    BOUNDS.minY = minY - 1.5;
    BOUNDS.maxX = maxX + 1.5;
    BOUNDS.maxY = maxY + 1.5;
    return BOUNDS;
  }
  _boundsOverlap(a, b) {
    return !(a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY);
  }
  _extendAlphaQueueBounds(bounds) {
    const GROUP = this.alphaQueueBounds;
    if (!this.alphaQueueCount) {
      Object.assign(GROUP, bounds);
    } else {
      GROUP.minX = Math.min(GROUP.minX, bounds.minX);
      GROUP.minY = Math.min(GROUP.minY, bounds.minY);
      GROUP.maxX = Math.max(GROUP.maxX, bounds.maxX);
      GROUP.maxY = Math.max(GROUP.maxY, bounds.maxY);
    }
  }
  _alphaQueueMatches(mesh, projection, clip, stencilRef, depthTest, depthFunc, indexVariant, runs) {
    const STATE = this.alphaQueueState;
    if (!STATE) {
      return true;
    }
    if (STATE.mesh !== mesh || STATE.indexVariant !== indexVariant || STATE.clip.key !== clip.key || STATE.stencilRef !== stencilRef || STATE.depthTest !== depthTest || STATE.depthFunc !== depthFunc || STATE.runs.length !== runs.length || !SAME_VALUES(runs, STATE.runs) || !SAME_FLOAT32(projection, STATE.projection)) {
      return false;
    }
    for (let i = 0; i < mesh.partCount * 12; i++) {
      if (this.partScratch[i] !== this.alphaQueueParts[i]) {
        return false;
      }
    }
    return true;
  }
  _startAlphaQueue(mesh, projection, clip, stencilRef, depthTest, depthFunc, indexVariant, runs) {
    this.alphaQueueParts.set(this.partScratch.subarray(0, mesh.partCount * 12));
    const STATE = this.alphaQueueRecord ??= { projection: new Float32Array(9), runs: [] };
    STATE.mesh = mesh;
    if (STATE.projection.length !== projection.length) {
      STATE.projection = new Float32Array(projection.length);
    }
    STATE.projection.set(projection);
    STATE.clip = clip;
    STATE.stencilRef = stencilRef;
    STATE.depthTest = depthTest;
    STATE.depthFunc = depthFunc;
    STATE.indexVariant = indexVariant;
    STATE.runs.length = 0;
    for (let i = 0; i < runs.length; i++) {
      STATE.runs.push(runs[i]);
    }
    this.alphaQueueState = STATE;
  }
  _flushAlphaQueue(reason) {
    if (!this.alphaQueueCount) {
      return;
    }
    const STATE = this.alphaQueueState, MESH = STATE.mesh, PARTS = this.alphaQueueParts.subarray(0, MESH.partCount * 12);
    const INDEX_BUFFER_VARIANT = STATE.indexVariant === null ? null : MESH.indexVariants.get(STATE.indexVariant) ?? MESH.expressionIndices.get(STATE.indexVariant);
    const PROJECTION = STATE.projection, CLIP = STATE.clip, PIPELINE = this._pipeline(MESH, CLIP.count > 0), UNIFORMS3 = {
      u_projection: PROJECTION
    };
    this.planes.fill(0);
    if (CLIP.values) {
      this.planes.set(CLIP.values);
    }
    if (CLIP.count) {
      Object.assign(UNIFORMS3, {
        "u_planes[0]": this.planes,
        u_planeCount: CLIP.count
      });
    }
    if (MESH.paintRegionNames) {
      UNIFORMS3["u_paintRegions[0]"] = this.paintState;
    }
    if (MESH.partCount > 1) {
      UNIFORMS3["u_parts[0]"] = PARTS;
    }
    const INSTANCES = this.alphaQueueCount;
    this.device.uploadVertices(this.instanceBuffer, this.instances.subarray(0, INSTANCES * 16));
    this.metrics.instanceBytesUploaded += INSTANCES * 64;
    const TEXTURES = this._detailTextures(MESH, UNIFORMS3);
    for (let run = 0; run < STATE.runs.length; run += 3) {
      UNIFORMS3.u_depthWrite = Number(STATE.runs[run + 2]);
      this.device.draw({
        pipeline: PIPELINE,
        buffer: MESH.buffer,
        indexBuffer: INDEX_BUFFER_VARIANT?.indexBuffer ?? MESH.indexBuffer,
        first: STATE.runs[run],
        count: STATE.runs[run + 1],
        instanceBuffer: this.instanceBuffer,
        instances: INSTANCES,
        uniforms: UNIFORMS3,
        textures: TEXTURES,
        depth: {
          test: STATE.depthTest,
          write: STATE.runs[run + 2],
          func: STATE.depthFunc
        },
        stencil: STATE.stencilRef === null ? false : STENCIL_EQUAL_API(STATE.stencilRef)
      });
      this.metrics.draws++;
      this.metrics.drawDispatchReasons[reason] = (this.metrics.drawDispatchReasons[reason] ?? 0) + 1;
      this.metrics.alphaRunSafeRunDraws++;
      if (MESH.partCount > 1) {
        this.metrics.partUniformBytesSubmitted += PARTS.byteLength;
      }
    }
    this.metrics.instances += INSTANCES;
    if (INSTANCES > 1) {
      this.metrics.alphaRunSafeBatches++;
      this.metrics.alphaRunBatchedInstances += INSTANCES;
      this.metrics.alphaRunDrawsSaved += (INSTANCES - 1) * (STATE.runs.length / 3);
    }
    this.metrics.flushReasons[reason] = (this.metrics.flushReasons[reason] ?? 0) + 1;
    this.alphaQueueCount = 0;
    this.alphaQueueState = null;
  }
  /**
   * Ordered instance append used when one retained pose has several transforms (silhouettes). `matrices` holds
   * six floats per instance and the first `prefixCount` instances use `prefixColor`. A mesh with materials that
   * writes depth is drawn in runs so a yarn or sketch edge, whose pixels are only partly covered, never writes depth;
   * the runs keep the triangle order, so painter order is unchanged.
   */
  drawMeshInstances(mesh, options = EMPTY_OPTIONS2) {
    this._drawInstances(mesh, options, options.matrices, options.count, true);
  }
  _drawInstances(mesh, options, matrices, count, prefixes) {
    if (mesh?.materials && options.depthWrite === true && (options.depthWriteAlphaThreshold ?? null) === null && (options.indexRange ?? null) === null && this.meshes.has(mesh)) {
      const RUNS = this._materialRuns(mesh, options.indexVariant ?? null);
      if (RUNS.length > 1) {
        for (const RUN of RUNS) {
          this._drawMeshRange(mesh, options, matrices, count, prefixes, RUN.first, RUN.count, !RUN.edge);
        }
        return;
      }
    }
    this._drawMeshRange(mesh, options, matrices, count, prefixes, -1, 0, null);
  }
  /**
   * Writes one alpha-depth instance into queue slot `slot`. A method rather than a closure inside _drawMeshRange: the
   * closure captured the draw's parameters, which gave every draw call (alpha-depth or not) a heap context.
   */
  _writeAlphaInstance(slot, matrices, i, morph, alpha, color, forceColor, whiteFlash, depth, singlePart) {
    const PART = this.partScratch;
    const OFFSET = i * 6;
    let m0 = matrices[OFFSET];
    let m1 = matrices[OFFSET + 1];
    let m2 = matrices[OFFSET + 2];
    let m3 = matrices[OFFSET + 3];
    let m4 = matrices[OFFSET + 4];
    let m5 = matrices[OFFSET + 5];
    let weight0 = morph[0];
    let weight1 = morph[1];
    let instanceAlpha = alpha;
    if (singlePart) {
      const A_LOCAL = m0, B_LOCAL = m1, C_LOCAL = m2, D_LOCAL = m3;
      m0 = A_LOCAL * PART[0] + C_LOCAL * PART[4];
      m1 = B_LOCAL * PART[0] + D_LOCAL * PART[4];
      m2 = A_LOCAL * PART[1] + C_LOCAL * PART[5];
      m3 = B_LOCAL * PART[1] + D_LOCAL * PART[5];
      m4 = A_LOCAL * PART[2] + C_LOCAL * PART[6] + m4;
      m5 = B_LOCAL * PART[2] + D_LOCAL * PART[6] + m5;
      instanceAlpha *= PART[10];
      weight0 += PART[8];
      weight1 += PART[9];
    }
    const AT = slot * 16, DATA = this.instances;
    DATA[AT] = m0;
    DATA[AT + 1] = m2;
    DATA[AT + 2] = m4;
    DATA[AT + 3] = instanceAlpha;
    DATA[AT + 4] = m1;
    DATA[AT + 5] = m3;
    DATA[AT + 6] = m5;
    DATA[AT + 7] = forceColor ? 1 : 0;
    DATA[AT + 8] = color[0];
    DATA[AT + 9] = color[1];
    DATA[AT + 10] = color[2];
    DATA[AT + 11] = color[3];
    DATA[AT + 12] = weight0;
    DATA[AT + 13] = weight1;
    DATA[AT + 14] = whiteFlash ? 1 : 0;
    DATA[AT + 15] = depth + (singlePart ? PART[11] : 0);
  }
  /** Contiguous runs of fill and edge triangles of one index list, cached per mesh. */
  _materialRuns(mesh, indexVariant) {
    let cache = this.materialRunCache.get(mesh);
    if (!cache) {
      cache = /* @__PURE__ */ new Map();
      this.materialRunCache.set(mesh, cache);
    }
    const KEY = indexVariant;
    let runs = cache.get(KEY);
    if (!runs) {
      const VARIANT = indexVariant === null ? null : mesh.indexVariants.get(indexVariant) ?? mesh.expressionIndices.get(indexVariant);
      const INDICES = VARIANT ? VARIANT.indices : mesh.indices, COUNT = VARIANT ? VARIANT.count : mesh.count;
      runs = [];
      for (let at = 0; at < COUNT; at += 3) {
        const VERTEX5 = INDICES ? INDICES[at] : at, KIND = mesh.materials.vertices[VERTEX5 * MATERIAL_VERTEX_FLOATS], EDGE = KIND === MATERIAL_KIND.yarnEdge || KIND === MATERIAL_KIND.sketchEdge, LAST = runs.at(-1);
        if (LAST && LAST.edge === EDGE) {
          LAST.count += 3;
        } else {
          runs.push({ first: at, count: 3, edge: EDGE });
        }
      }
      cache.set(KEY, runs);
    }
    return runs;
  }
  /**
   * The caller's draw options are destructured in place (no copy). `rangeFirst >= 0` replaces `indexRange` and a
   * boolean `depthWriteOverride` replaces `depthWrite` (material fill/edge runs); `prefixes` admits the instance
   * color prefix. The trailing parameters are the resolved values and are never passed by callers.
   */
  _drawMeshRange(mesh, {
    projection,
    viewProjection,
    worldMatrix,
    morph = ZERO_MORPH,
    parts = null,
    pose = null,
    color = WHITE2,
    paintRegions = null,
    forceColor = false,
    alpha = 1,
    whiteFlash = false,
    clips = NO_CLIPS2,
    prefixColor: requestedPrefixColor = null,
    prefixCount: requestedPrefixCount = 0,
    forceColorPrefixCount: requestedForceColorPrefixCount = 0,
    depth = 0,
    depthTest = false,
    depthWrite: requestedDepthWrite = false,
    depthWriteAlphaThreshold = null,
    depthFunc = "lequal",
    indexVariant = null,
    indexRange: requestedIndexRange = null,
    strokeViewport = null,
    stencilRef = null,
    timeMs = 0
  }, matrices, count, prefixes, rangeFirst, rangeCount, depthWriteOverride, prefixColor = prefixes ? requestedPrefixColor : null, prefixCount = prefixes ? requestedPrefixCount : 0, forceColorPrefixCount = prefixes ? requestedForceColorPrefixCount : 0, depthWrite = depthWriteOverride ?? requestedDepthWrite, indexRange = rangeFirst >= 0 ? null : requestedIndexRange) {
    this._ready();
    if (!this.meshes.has(mesh)) {
      throw new TypeError("Mesh owned by this renderer required");
    }
    if (!Number.isFinite(timeMs)) {
      throw new TypeError("timeMs must be finite");
    }
    if (indexVariant !== null && (typeof indexVariant !== "string" || !mesh.expressionIndices.has(indexVariant) && !mesh.indexVariants.has(indexVariant))) {
      throw new TypeError("Known mesh index variant required");
    }
    if (!this.device.active) {
      throw new Error("beginFrame required");
    }
    if (stencilRef !== null && (!Number.isSafeInteger(stencilRef) || stencilRef < 0 || stencilRef > 255)) {
      throw new RangeError("stencilRef must be null or in [0,255]");
    }
    if (stencilRef !== null && !this.device.activeStencilAvailable) {
      throw new Error("A stencil-tested mesh requires an active stencil attachment");
    }
    if (!Number.isSafeInteger(count) || count < 1 || !matrices || matrices.length !== count * 6) {
      throw new TypeError("Packed mesh instance matrices required");
    }
    for (let i = 0; i < matrices.length; i++) {
      if (!Number.isFinite(matrices[i])) {
        throw new TypeError("Mesh matrix values must be finite");
      }
    }
    const WORLD_MODE = viewProjection !== void 0 || worldMatrix !== void 0;
    if (WORLD_MODE) {
      if (projection !== void 0 || viewProjection === void 0 || worldMatrix === void 0) {
        throw new TypeError(
          "3D mesh draws require viewProjection and worldMatrix and cannot include projection"
        );
      }
      MeshRendererRules.finiteArray(viewProjection, 16, "viewProjection");
      MeshRendererRules.affineMatrix4(worldMatrix, "worldMatrix");
    } else {
      MeshRendererRules.finiteArray(projection, 9, "projection");
    }
    MeshRendererRules.finiteArray(morph, 2, "morph");
    MeshRendererRules.finiteArray(color, 4, "color");
    let strokeSize = null;
    let inverseStrokeProjection = null;
    let inverseViewProjection = null;
    if (mesh.hasNonScalingStroke) {
      if (strokeViewport === null) {
        if (this.device.activeRenderTarget) {
          throw new Error("A strokeViewport is required for non-scaling strokes rendered to a render target");
        }
        strokeSize = [this.device.canvas.clientWidth, this.device.canvas.clientHeight];
      } else {
        MeshRendererRules.finiteArray(strokeViewport, 2, "strokeViewport");
        strokeSize = [strokeViewport[0], strokeViewport[1]];
      }
      if (!(Number.isFinite(strokeSize[0]) && strokeSize[0] > 0 && Number.isFinite(strokeSize[1]) && strokeSize[1] > 0)) {
        throw new RangeError("Non-scaling strokes require a positive CSS-pixel viewport size");
      }
      if (!WORLD_MODE) {
        inverseStrokeProjection = MeshRendererRules.invertProjection(projection);
      } else if (CLIP_PLANES(clips, this.maxPlanes).count) {
        inverseViewProjection = MeshRendererRules.invertMatrix4(viewProjection);
      }
    }
    alpha = CLAMP_ALPHA(alpha, "mesh draw alpha");
    color = MeshRendererRules.radianceChannels(color, "mesh draw color");
    if (!Number.isFinite(depth) || depth < -1 || depth > 1) {
      throw new RangeError("depth must be in [-1,1]");
    }
    if (typeof depthTest !== "boolean" || typeof depthWrite !== "boolean") {
      throw new TypeError("depthTest and depthWrite must be booleans");
    }
    if (depthWriteAlphaThreshold !== null && (!Number.isFinite(depthWriteAlphaThreshold) || depthWriteAlphaThreshold < 0 || depthWriteAlphaThreshold > 1)) {
      throw new RangeError("depthWriteAlphaThreshold must be in [0,1]");
    }
    if (WORLD_MODE && depthWriteAlphaThreshold !== null) {
      throw new TypeError("depthWriteAlphaThreshold is currently supported only for 2D mesh draws");
    }
    if (mesh.materials && depthWriteAlphaThreshold !== null) {
      throw new TypeError("Meshes with materials do not support depthWriteAlphaThreshold");
    }
    if (!DEPTH_FUNCTION_CODES.has(depthFunc)) {
      throw new TypeError("Unsupported depthFunc");
    }
    if (!Number.isSafeInteger(prefixCount) || prefixCount < 0 || prefixCount > count || !Number.isSafeInteger(forceColorPrefixCount) || forceColorPrefixCount < 0 || forceColorPrefixCount > count) {
      throw new RangeError("Instance color prefix count is invalid");
    }
    if (prefixCount && !prefixColor) {
      throw new TypeError("A prefix color is required for colored mesh instances");
    }
    if (prefixColor !== null) {
      MeshRendererRules.finiteArray(prefixColor, 4, "prefix color");
      prefixColor = MeshRendererRules.radianceChannels(prefixColor, "mesh prefix color");
    }
    if (WORLD_MODE && (prefixCount || forceColorPrefixCount)) {
      throw new TypeError("Per-instance color prefixes are not supported for 3D mesh draws");
    }
    if (indexRange !== null && (!Array.isArray(indexRange) || indexRange.length !== 2 || !Number.isSafeInteger(indexRange[0]) || !Number.isSafeInteger(indexRange[1]) || indexRange[0] < 0 || indexRange[1] < 0 || indexRange[0] % 3 || indexRange[1] % 3)) {
      throw new TypeError("indexRange must be [firstIndex, triangleAlignedCount]");
    }
    if (indexRange !== null && depthWriteAlphaThreshold !== null) {
      throw new TypeError("indexRange is currently supported only for ordinary ordered mesh draws");
    }
    const CLIP = CLIP_PLANES(clips, this.maxPlanes);
    const VARIANT = indexVariant === null ? null : mesh.indexVariants.get(indexVariant) ?? mesh.expressionIndices.get(indexVariant);
    const FIRST_INDEX = rangeFirst >= 0 ? rangeFirst : indexRange?.[0] ?? 0, INDEX_COUNT = rangeFirst >= 0 ? rangeCount : indexRange?.[1] ?? VARIANT?.count ?? mesh.count;
    if (FIRST_INDEX + INDEX_COUNT > (VARIANT?.count ?? mesh.count)) {
      throw new RangeError("indexRange exceeds the selected mesh index data");
    }
    const POSE_DRAW = pose === null ? null : this._poses().resolve(pose);
    if (POSE_DRAW && POSE_DRAW.partCount !== mesh.partCount) {
      throw new TypeError("Pose and mesh part counts must match");
    }
    if (POSE_DRAW && depthWriteAlphaThreshold !== null) {
      throw new TypeError("Alpha depth classification requires ordinary CPU part poses");
    }
    MeshRendererRules.packParts(parts, mesh.partCount, this.partScratch);
    for (let i = 0; i < mesh.partCount; i++) {
      if (depth + this.partScratch[i * 12 + 11] < -1 || depth + this.partScratch[i * 12 + 11] > 1) {
        throw new RangeError("combined mesh and part depth must be in [-1,1]");
      }
    }
    if (this.ordered && !this.meshDetail && !WORLD_MODE && !mesh.hasNonScalingStroke && !mesh.materials && depthWriteAlphaThreshold === null && !depthWrite && !prefixCount && !forceColorPrefixCount && (POSE_DRAW?.kind === "program" || POSE_DRAW?.gpu === true || !POSE_DRAW && mesh.partCount === 1)) {
      this._flushNative("orderedBoundary");
      const ORDERED = this.orderedDraw ??= {};
      ORDERED.matrices = matrices;
      ORDERED.count = count;
      ORDERED.projection = projection;
      ORDERED.morph = morph;
      ORDERED.color = color;
      ORDERED.paintRegions = paintRegions;
      ORDERED.forceColor = forceColor;
      ORDERED.alpha = alpha;
      ORDERED.whiteFlash = whiteFlash;
      ORDERED.clip = CLIP;
      ORDERED.depth = depth;
      ORDERED.depthTest = depthTest;
      ORDERED.depthWrite = depthWrite;
      ORDERED.depthFunc = depthFunc;
      ORDERED.stencilRef = stencilRef;
      ORDERED.indexVariant = indexVariant;
      ORDERED.firstIndex = FIRST_INDEX;
      ORDERED.indexCount = INDEX_COUNT;
      ORDERED.pose = pose;
      ORDERED.part = this.partScratch;
      this.ordered.drawMesh(mesh, ORDERED, POSE_DRAW ? this.poseRenderer : null, POSE_DRAW);
      ORDERED.matrices = ORDERED.projection = ORDERED.morph = ORDERED.color = null;
      ORDERED.paintRegions = ORDERED.pose = ORDERED.clip = null;
      return;
    }
    this.ordered?.flush("nativeMeshBoundary");
    if (mesh.paintRegionNames || paintRegions !== null || this.paintState) {
      this._setPaintRegions(mesh, paintRegions);
    }
    const PENDING = this.pending;
    const DEPTH_STATE_KEY = DEPTH_STATE_CODE(depthTest, depthWrite, depthFunc);
    const ALPHA_DEPTH_WRITE = depthWrite && depthWriteAlphaThreshold !== null;
    if (!ALPHA_DEPTH_WRITE) {
      const INSTANCE_LIMIT = this.maxInstances;
      const INSTANCE_FLOATS2 = mesh.instanceFloats;
      const DATA = this._instanceData(mesh);
      if (this.alphaQueueCount) {
        this._flushAlphaQueue("alphaBoundary");
      }
      if (PENDING) {
        const MATRIX = WORLD_MODE ? viewProjection : projection;
        const PREVIOUS_COLOR = PENDING.color;
        const REASON = (PENDING.poseTexture ?? null) !== (POSE_DRAW?.texture ?? null) ? "poseBackend" : PENDING.mesh !== mesh ? "mesh" : PENDING.worldMode !== WORLD_MODE ? "transformMode" : PENDING.indexVariant !== indexVariant ? "indexVariant" : PENDING.firstIndex !== FIRST_INDEX || PENDING.indexCount !== INDEX_COUNT ? "indexRange" : PENDING.clip.key !== CLIP.key ? "clip" : PENDING.stencilRef !== stencilRef ? "stencil" : PENDING.depthStateKey !== DEPTH_STATE_KEY ? "depthState" : !SAME_FLOAT32(MATRIX, PENDING.projection) ? "projection" : strokeSize && (strokeSize[0] !== PENDING.strokeSize?.[0] || strokeSize[1] !== PENDING.strokeSize?.[1]) ? "strokeViewport" : WORLD_MODE && !SAME_VALUES(color, PREVIOUS_COLOR) ? "color" : !POSE_DRAW && mesh.partCount > 1 && !SAME_VALUES(PENDING.parts, this.partScratch) ? "parts" : this.count === INSTANCE_LIMIT ? "capacity" : null;
        if (REASON) {
          this.flush(REASON);
        }
      }
      if (VARIANT?.count === 0) {
        return;
      }
      const PART2 = this.partScratch, SINGLE_PART2 = mesh.partCount === 1 && !POSE_DRAW;
      for (let i = 0; i < count; i++) {
        if (this.count === INSTANCE_LIMIT) {
          this.flush("capacity");
        }
        if (!this.pending) {
          const NEXT = this._openPending(
            mesh,
            WORLD_MODE ? viewProjection : projection,
            WORLD_MODE,
            CLIP,
            stencilRef,
            DEPTH_STATE_KEY,
            indexVariant,
            FIRST_INDEX,
            INDEX_COUNT,
            strokeSize,
            inverseStrokeProjection,
            inverseViewProjection,
            mesh.partCount > 1 ? mesh.partCount * 12 : 0
          );
          NEXT.poseTexture = POSE_DRAW?.texture ?? null;
          NEXT.poseTextures = POSE_DRAW?.textures ?? null;
          NEXT.poseKind = POSE_DRAW?.kind ?? null;
          NEXT.poseProgramWidth = POSE_DRAW?.programWidth ?? 0;
          NEXT.color = NEXT.colorStorage;
          NEXT.color.set(color);
        }
        const OFFSET = i * 6;
        let m0 = matrices[OFFSET];
        let m1 = matrices[OFFSET + 1];
        let m2 = matrices[OFFSET + 2];
        let m3 = matrices[OFFSET + 3];
        let m4 = matrices[OFFSET + 4];
        let m5 = matrices[OFFSET + 5];
        let weight0 = POSE_DRAW ? -1 - POSE_DRAW.row : morph[0];
        let weight1 = morph[1];
        let instanceAlpha = alpha;
        if (SINGLE_PART2) {
          const A_LOCAL = m0, B_LOCAL = m1, C_LOCAL = m2, D_LOCAL = m3;
          m0 = A_LOCAL * PART2[0] + C_LOCAL * PART2[4];
          m1 = B_LOCAL * PART2[0] + D_LOCAL * PART2[4];
          m2 = A_LOCAL * PART2[1] + C_LOCAL * PART2[5];
          m3 = B_LOCAL * PART2[1] + D_LOCAL * PART2[5];
          m4 = A_LOCAL * PART2[2] + C_LOCAL * PART2[6] + m4;
          m5 = B_LOCAL * PART2[2] + D_LOCAL * PART2[6] + m5;
          instanceAlpha *= PART2[10];
          weight0 += PART2[8];
          weight1 += PART2[9];
        }
        const INSTANCE_COLOR = i < prefixCount ? prefixColor : color;
        const INSTANCE_FORCE_COLOR = i < forceColorPrefixCount ? true : forceColor, AT = this.count++ * INSTANCE_FLOATS2;
        const INSTANCE_DEPTH = depth + (SINGLE_PART2 ? PART2[11] : 0);
        if (POSE_DRAW) {
          this.poseRenderer.noteDraw(pose);
        }
        if (WORLD_MODE) {
          DATA[AT] = worldMatrix[0] * m0 + worldMatrix[4] * m1;
          DATA[AT + 1] = worldMatrix[0] * m2 + worldMatrix[4] * m3;
          DATA[AT + 2] = worldMatrix[0] * m4 + worldMatrix[4] * m5 + worldMatrix[12];
          DATA[AT + 3] = instanceAlpha;
          DATA[AT + 4] = worldMatrix[1] * m0 + worldMatrix[5] * m1;
          DATA[AT + 5] = worldMatrix[1] * m2 + worldMatrix[5] * m3;
          DATA[AT + 6] = worldMatrix[1] * m4 + worldMatrix[5] * m5 + worldMatrix[13];
          DATA[AT + 7] = INSTANCE_FORCE_COLOR ? 1 : 0;
          DATA[AT + 8] = worldMatrix[2] * m0 + worldMatrix[6] * m1;
          DATA[AT + 9] = worldMatrix[2] * m2 + worldMatrix[6] * m3;
          DATA[AT + 10] = worldMatrix[2] * m4 + worldMatrix[6] * m5 + worldMatrix[14];
          DATA[AT + 11] = whiteFlash ? 1 : 0;
          DATA[AT + 12] = weight0;
          DATA[AT + 13] = weight1;
          DATA[AT + 14] = 0;
          DATA[AT + 15] = INSTANCE_DEPTH;
        } else {
          DATA[AT] = m0;
          DATA[AT + 1] = m2;
          DATA[AT + 2] = m4;
          DATA[AT + 3] = instanceAlpha;
          DATA[AT + 4] = m1;
          DATA[AT + 5] = m3;
          DATA[AT + 6] = m5;
          DATA[AT + 7] = INSTANCE_FORCE_COLOR ? 1 : 0;
          DATA[AT + 8] = INSTANCE_COLOR[0];
          DATA[AT + 9] = INSTANCE_COLOR[1];
          DATA[AT + 10] = INSTANCE_COLOR[2];
          DATA[AT + 11] = INSTANCE_COLOR[3];
          DATA[AT + 12] = weight0;
          DATA[AT + 13] = weight1;
          DATA[AT + 14] = whiteFlash ? 1 : 0;
          DATA[AT + 15] = INSTANCE_DEPTH;
        }
        if (mesh.materials) {
          DATA[AT + 16] = timeMs;
          DATA[AT + 17] = 0;
          DATA[AT + 18] = 0;
          DATA[AT + 19] = 0;
        }
      }
      return;
    }
    if (VARIANT?.count === 0) {
      return;
    }
    const INDICES = VARIANT?.indices ?? mesh.indices;
    const TRIANGLE_COUNT = (VARIANT?.count ?? mesh.count) / 3;
    const PART = this.partScratch, SINGLE_PART = mesh.partCount === 1;
    for (let i = 0; i < count; i++) {
      const INSTANCE_COLOR = i < prefixCount ? prefixColor : color;
      const INSTANCE_FORCE_COLOR = i < forceColorPrefixCount ? true : forceColor;
      const RUNS = this._collectAlphaDepthRuns(
        mesh,
        INDICES,
        TRIANGLE_COUNT,
        depthWriteAlphaThreshold,
        alpha * INSTANCE_COLOR[3],
        INSTANCE_FORCE_COLOR,
        indexVariant
      );
      const TOTAL_VERTICES = TRIANGLE_COUNT * 3;
      const ONE_RUN = RUNS.length === 3 && RUNS[0] === 0 && RUNS[1] === TOTAL_VERTICES;
      if (!ONE_RUN) {
        const BOUNDS = this.safeAlphaRunBatching && this.instanced ? this._screenBounds(mesh, matrices, i, projection, morph) : null;
        if (BOUNDS) {
          if (this.count) {
            this.flush("alphaDepthBoundary");
          }
          if (this.alphaQueueCount && !this._alphaQueueMatches(
            mesh,
            projection,
            CLIP,
            stencilRef,
            depthTest,
            depthFunc,
            indexVariant,
            RUNS
          )) {
            this.metrics.alphaRunSignatureBoundaries++;
            this._flushAlphaQueue("alphaSignature");
          }
          if (this.alphaQueueCount && this._boundsOverlap(BOUNDS, this.alphaQueueBounds)) {
            this.metrics.alphaRunOverlapBoundaries++;
            this._flushAlphaQueue("alphaOverlap");
          }
          if (this.alphaQueueCount === this.maxInstances) {
            this._flushAlphaQueue("capacity");
          }
          if (!this.alphaQueueCount) {
            this._startAlphaQueue(
              mesh,
              projection,
              CLIP,
              stencilRef,
              depthTest,
              depthFunc,
              indexVariant,
              RUNS
            );
          }
          this._extendAlphaQueueBounds(BOUNDS);
          const SLOT = this.alphaQueueCount;
          this._writeAlphaInstance(
            SLOT,
            matrices,
            i,
            morph,
            alpha,
            INSTANCE_COLOR,
            INSTANCE_FORCE_COLOR,
            whiteFlash,
            depth,
            SINGLE_PART
          );
          this.alphaQueueCount++;
          continue;
        }
        if (this.safeAlphaRunBatching) {
          this.metrics.alphaRunUnbatchableBounds++;
        }
        if (this.alphaQueueCount) {
          this._flushAlphaQueue("alphaUnsupportedBoundary");
        }
        if (this.count) {
          this.flush("alphaImmediateBoundary");
        }
        this._writeAlphaInstance(
          0,
          matrices,
          i,
          morph,
          alpha,
          INSTANCE_COLOR,
          INSTANCE_FORCE_COLOR,
          whiteFlash,
          depth,
          SINGLE_PART
        );
        this._drawAlphaDepthRuns(
          mesh,
          VARIANT,
          projection,
          CLIP,
          PART.subarray(0, mesh.partCount * 12),
          RUNS,
          depthTest,
          depthFunc,
          strokeSize,
          inverseStrokeProjection,
          stencilRef
        );
        this.metrics.alphaRunImmediateInstances++;
        this.metrics.alphaRunImmediateRunDraws += RUNS.length / 3;
        continue;
      }
      if (this.alphaQueueCount) {
        this._flushAlphaQueue("singleRunBoundary");
      }
      const WRITE = RUNS[2], STATE_KEY = DEPTH_STATE_CODE(depthTest, WRITE, depthFunc);
      if (this.pending) {
        const CURRENT = this.pending, REASON = CURRENT.mesh !== mesh ? "mesh" : CURRENT.worldMode ? "transformMode" : CURRENT.indexVariant !== indexVariant ? "indexVariant" : CURRENT.firstIndex !== FIRST_INDEX || CURRENT.indexCount !== INDEX_COUNT ? "indexRange" : CURRENT.clip.key !== CLIP.key ? "clip" : CURRENT.stencilRef !== stencilRef ? "stencil" : CURRENT.depthStateKey !== STATE_KEY ? "depthState" : !SAME_FLOAT32(projection, CURRENT.projection) ? "projection" : strokeSize && (strokeSize[0] !== CURRENT.strokeSize?.[0] || strokeSize[1] !== CURRENT.strokeSize?.[1]) ? "strokeViewport" : mesh.partCount > 1 && !SAME_VALUES(CURRENT.parts, this.partScratch) ? "parts" : this.count === this.maxInstances ? "capacity" : null;
        if (REASON) {
          this.flush(REASON);
        }
      }
      if (!this.pending) {
        this._openPending(
          mesh,
          projection,
          false,
          CLIP,
          stencilRef,
          STATE_KEY,
          indexVariant,
          FIRST_INDEX,
          INDEX_COUNT,
          strokeSize,
          inverseStrokeProjection,
          inverseViewProjection,
          mesh.partCount > 1 ? mesh.partCount * 12 : 0
        );
      }
      const OFFSET = i * 6;
      let m0 = matrices[OFFSET];
      let m1 = matrices[OFFSET + 1];
      let m2 = matrices[OFFSET + 2];
      let m3 = matrices[OFFSET + 3];
      let m4 = matrices[OFFSET + 4];
      let m5 = matrices[OFFSET + 5];
      let weight0 = morph[0];
      let weight1 = morph[1];
      let instanceAlpha = alpha;
      if (SINGLE_PART) {
        const A_LOCAL = m0, B_LOCAL = m1, C_LOCAL = m2, D_LOCAL = m3;
        m0 = A_LOCAL * PART[0] + C_LOCAL * PART[4];
        m1 = B_LOCAL * PART[0] + D_LOCAL * PART[4];
        m2 = A_LOCAL * PART[1] + C_LOCAL * PART[5];
        m3 = B_LOCAL * PART[1] + D_LOCAL * PART[5];
        m4 = A_LOCAL * PART[2] + C_LOCAL * PART[6] + m4;
        m5 = B_LOCAL * PART[2] + D_LOCAL * PART[6] + m5;
        instanceAlpha *= PART[10];
        weight0 += PART[8];
        weight1 += PART[9];
      }
      const AT = this.count++ * 16, DATA = this.instances;
      DATA[AT] = m0;
      DATA[AT + 1] = m2;
      DATA[AT + 2] = m4;
      DATA[AT + 3] = instanceAlpha;
      DATA[AT + 4] = m1;
      DATA[AT + 5] = m3;
      DATA[AT + 6] = m5;
      DATA[AT + 7] = INSTANCE_FORCE_COLOR ? 1 : 0;
      DATA[AT + 8] = INSTANCE_COLOR[0];
      DATA[AT + 9] = INSTANCE_COLOR[1];
      DATA[AT + 10] = INSTANCE_COLOR[2];
      DATA[AT + 11] = INSTANCE_COLOR[3];
      DATA[AT + 12] = weight0;
      DATA[AT + 13] = weight1;
      DATA[AT + 14] = whiteFlash ? 1 : 0;
      DATA[AT + 15] = depth + (SINGLE_PART ? PART[11] : 0);
    }
  }
  _collectAlphaDepthRuns(mesh, indices, triangleCount, threshold, opacity, forceColor, indexVariant) {
    let cache = this.alphaRunCache.get(mesh);
    if (!cache) {
      cache = /* @__PURE__ */ new Map();
      this.alphaRunCache.set(mesh, cache);
    }
    const PART_OPACITIES = [];
    for (let i = 0; i < mesh.partCount; i++) {
      PART_OPACITIES.push(this.partScratch[i * 12 + 10]);
    }
    const KEY = JSON.stringify([indexVariant, threshold, opacity, forceColor, PART_OPACITIES]);
    const CACHED = cache.get(KEY);
    if (CACHED) {
      cache.delete(KEY);
      cache.set(KEY, CACHED);
      this.metrics.alphaRunCacheHits++;
      return CACHED;
    }
    this.metrics.alphaRunCacheMisses++;
    const RUNS = this.alphaRunScratch;
    RUNS.length = 0;
    if (opacity < threshold) {
      RUNS.push(0, triangleCount * 3, false);
    } else {
      let runStart = 0;
      let runWrite = null;
      for (let triangle = 0; triangle < triangleCount; triangle++) {
        let write = true;
        for (let corner = 0; corner < 3; corner++) {
          const INDEX_OFFSET = triangle * 3 + corner, VERTEX_OFFSET = (indices ? indices[INDEX_OFFSET] : INDEX_OFFSET) * mesh.strideFloats;
          const PART_INDEX = mesh.vertices[VERTEX_OFFSET + 10];
          const VERTEX_ALPHA = forceColor ? 1 : mesh.vertices[VERTEX_OFFSET + 5];
          const EFFECTIVE_ALPHA = opacity * VERTEX_ALPHA * this.partScratch[PART_INDEX * 12 + 10];
          if (EFFECTIVE_ALPHA <= 0 || EFFECTIVE_ALPHA < threshold) {
            write = false;
            break;
          }
        }
        if (runWrite === null) {
          runStart = triangle;
          runWrite = write;
        } else if (write !== runWrite) {
          RUNS.push(runStart * 3, (triangle - runStart) * 3, runWrite);
          runStart = triangle;
          runWrite = write;
        }
      }
      if (runWrite !== null) {
        RUNS.push(runStart * 3, (triangleCount - runStart) * 3, runWrite);
      }
    }
    if (RUNS.length <= 64) {
      const STABLE_RUNS = RUNS.slice();
      if (cache.size >= 16) {
        cache.delete(cache.keys().next().value);
      }
      cache.set(KEY, STABLE_RUNS);
      return STABLE_RUNS;
    }
    this.alphaRunScratch = [];
    return RUNS;
  }
  _drawAlphaDepthRuns(mesh, variant, projection, clip, parts, runs, depthTest, depthFunc, strokeSize, inverseStrokeProjection, stencilRef) {
    this.planes.fill(0);
    if (clip.values) {
      this.planes.set(clip.values);
    }
    const PIPELINE = this._pipeline(mesh, clip.count > 0), UNIFORMS3 = {
      u_projection: projection
    };
    if (clip.count) {
      Object.assign(UNIFORMS3, {
        "u_planes[0]": this.planes,
        u_planeCount: clip.count
      });
    }
    if (mesh.hasNonScalingStroke) {
      Object.assign(UNIFORMS3, {
        u_strokeViewportSize: strokeSize,
        ...clip.count ? {
          u_inverseProjection: inverseStrokeProjection
        } : {}
      });
    }
    if (mesh.partCount > 1) {
      UNIFORMS3["u_parts[0]"] = parts;
    }
    if (mesh.paintRegionNames) {
      UNIFORMS3["u_paintRegions[0]"] = this.paintState;
    }
    if (!this.instanced) {
      for (let j = 0; j < 4; j++) {
        UNIFORMS3[["i_row0", "i_row1", "i_color", "i_params"][j]] = this.instances.subarray(j * 4, j * 4 + 4);
      }
    } else {
      const INSTANCE = this.instances.subarray(0, 16);
      this.device.uploadVertices(this.instanceBuffer, INSTANCE);
      this.metrics.instanceBytesUploaded += INSTANCE.byteLength;
    }
    const INDEX_BUFFER = variant?.indexBuffer ?? mesh.indexBuffer;
    const TEXTURES = this._detailTextures(mesh, UNIFORMS3);
    for (let run = 0; run < runs.length; run += 3) {
      UNIFORMS3.u_depthWrite = Number(runs[run + 2]);
      this.device.draw({
        pipeline: PIPELINE,
        buffer: mesh.buffer,
        indexBuffer: INDEX_BUFFER,
        first: runs[run],
        count: runs[run + 1],
        instanceBuffer: this.instanceBuffer,
        instances: 1,
        uniforms: UNIFORMS3,
        textures: TEXTURES,
        depth: {
          test: depthTest,
          write: runs[run + 2],
          func: depthFunc
        },
        stencil: stencilRef === null ? false : STENCIL_EQUAL_API(stencilRef)
      });
      this.metrics.draws++;
      this.metrics.drawDispatchReasons.alphaImmediateRun = (this.metrics.drawDispatchReasons.alphaImmediateRun ?? 0) + 1;
      if (mesh.partCount > 1) {
        this.metrics.partUniformBytesSubmitted += parts.byteLength;
      }
    }
    this.metrics.instances++;
  }
  /** Paint state is stored by value; only the separate native mesh pipeline must submit before it. */
  paintBoundary(reason) {
    if (this.ordered) {
      this._flushNative(reason);
    } else {
      this.flush(reason);
    }
  }
  drawOrderedTriangles(vertices, count, state) {
    if (!this.ordered?.indexCount || this.device.maxTextures < 7) {
      return false;
    }
    for (let at = 0; at < count * VECTOR_VERTEX_FLOATS; at += VECTOR_VERTEX_FLOATS * 3) {
      for (let field = 4; field < VECTOR_VERTEX_FLOATS; field++) {
        if (vertices[at + field] !== vertices[at + VECTOR_VERTEX_FLOATS + field] || vertices[at + field] !== vertices[at + VECTOR_VERTEX_FLOATS * 2 + field]) {
          return false;
        }
      }
    }
    this._flushNative("vectorBoundary");
    this.ordered.drawVectorTriangles(vertices, count, state);
    return true;
  }
  /** Appends validated, unclipped ordinary atlas quads after earlier native meshes. */
  drawOrderedQuads(options, state, matrix) {
    this._flushNative("quadBoundary");
    this.ordered.drawQuads(options, state, matrix);
  }
  flush(reason = "explicit") {
    this.ordered?.flush(reason);
    this._flushNative(reason);
  }
  _flushNative(reason) {
    if (this.alphaQueueCount) {
      this._flushAlphaQueue(reason);
    }
    if (!this.count) {
      return;
    }
    this._ready();
    const {
      mesh: MESH,
      projection: PROJECTION,
      worldMode: WORLD_MODE,
      color: COLOR,
      clip: CLIP,
      parts: PARTS,
      depthState: DEPTH_STATE,
      indexVariant: INDEX_VARIANT,
      firstIndex: FIRST_INDEX,
      indexCount: INDEX_COUNT,
      strokeSize: STROKE_SIZE,
      inverseStrokeProjection: INVERSE_STROKE_PROJECTION,
      inverseViewProjection: INVERSE_VIEW_PROJECTION,
      stencilRef: STENCIL_REF,
      poseTexture: POSE_TEXTURE,
      poseTextures: POSE_TEXTURES,
      poseKind: POSE_KIND,
      poseProgramWidth: POSE_PROGRAM_WIDTH
    } = this.pending;
    const VARIANT = INDEX_VARIANT === null ? null : MESH.indexVariants.get(INDEX_VARIANT) ?? MESH.expressionIndices.get(INDEX_VARIANT);
    this.planes.fill(0);
    if (CLIP.values) {
      this.planes.set(CLIP.values);
    }
    if (POSE_TEXTURE) {
      this.poseRenderer.flushUpdates();
    }
    const PIPELINE = this._pipeline(
      MESH,
      CLIP.count > 0,
      WORLD_MODE,
      POSE_KIND === "program" ? 2 : POSE_KIND === "matrix" ? 1 : 0
    );
    let uniforms = this.pipelineUniforms.get(PIPELINE);
    if (!uniforms) {
      uniforms = {};
      this.pipelineUniforms.set(PIPELINE, uniforms);
    }
    const UNIFORMS3 = uniforms;
    if (WORLD_MODE) {
      UNIFORMS3.u_viewProjection = PROJECTION;
      UNIFORMS3.u_color = COLOR;
    } else {
      UNIFORMS3.u_projection = PROJECTION;
    }
    if (CLIP.count) {
      UNIFORMS3["u_planes[0]"] = this.planes;
      UNIFORMS3.u_planeCount = CLIP.count;
    }
    if (MESH.hasNonScalingStroke) {
      UNIFORMS3.u_strokeViewportSize = STROKE_SIZE;
      if (CLIP.count) {
        if (WORLD_MODE) {
          UNIFORMS3.u_inverseViewProjection = INVERSE_VIEW_PROJECTION;
        } else {
          UNIFORMS3.u_inverseProjection = INVERSE_STROKE_PROJECTION;
        }
      }
    }
    if (MESH.paintRegionNames) {
      UNIFORMS3["u_paintRegions[0]"] = this.paintState;
    }
    if (POSE_KIND === "program") {
      UNIFORMS3.u_program = 0;
      UNIFORMS3.u_state = 1;
      UNIFORMS3.u_overrides = 2;
      UNIFORMS3.u_programWidth = POSE_PROGRAM_WIDTH;
    } else if (POSE_KIND === "matrix") {
      UNIFORMS3.u_poseTexture = 0;
    } else if (MESH.partCount > 1) {
      UNIFORMS3["u_parts[0]"] = PARTS;
    }
    UNIFORMS3.u_depthWrite = Number(DEPTH_STATE.write);
    const TEXTURES = MESH.materials ? this._materialTextures(POSE_TEXTURES) : this._detailTextures(MESH, UNIFORMS3, POSE_TEXTURES ?? NO_TEXTURES2);
    if (MESH.materials) {
      UNIFORMS3["u_materials[0]"] = MESH.materials.table;
      UNIFORMS3.u_stitchField = TEXTURES.length - 1;
    }
    const INSTANCE_UNIFORMS = WORLD_MODE ? MESH.materials ? WORLD_MATERIAL_INSTANCE_UNIFORMS : WORLD_INSTANCE_UNIFORMS : MESH.materials ? PLAIN_MATERIAL_INSTANCE_UNIFORMS : PLAIN_INSTANCE_UNIFORMS;
    const INSTANCE_FLOATS2 = MESH.instanceFloats;
    const INSTANCE_DATA = this._instanceData(MESH);
    if (this.instanced) {
      this.device.uploadVertices(this.instanceBuffer, INSTANCE_DATA.subarray(0, this.count * INSTANCE_FLOATS2));
      this.device.draw({
        pipeline: PIPELINE,
        buffer: MESH.buffer,
        indexBuffer: VARIANT?.indexBuffer ?? MESH.indexBuffer,
        first: FIRST_INDEX,
        count: INDEX_COUNT,
        instanceBuffer: this.instanceBuffer,
        instances: this.count,
        uniforms: UNIFORMS3,
        textures: TEXTURES,
        depth: DEPTH_STATE,
        stencil: STENCIL_REF === null ? false : STENCIL_EQUAL_API(STENCIL_REF)
      });
      this.metrics.instanceBytesUploaded += this.count * INSTANCE_FLOATS2 * 4;
      this.metrics.draws++;
      this.metrics.drawDispatchReasons[reason] = (this.metrics.drawDispatchReasons[reason] ?? 0) + 1;
      if (MESH.partCount > 1 && !POSE_TEXTURE) {
        this.metrics.partUniformBytesSubmitted += PARTS.byteLength;
      }
    } else {
      for (let i = 0; i < this.count; i++) {
        for (let j = 0; j < INSTANCE_UNIFORMS.length; j++) {
          UNIFORMS3[INSTANCE_UNIFORMS[j]] = INSTANCE_DATA.subarray(
            i * INSTANCE_FLOATS2 + j * 4,
            i * INSTANCE_FLOATS2 + j * 4 + 4
          );
        }
        this.device.draw({
          pipeline: PIPELINE,
          buffer: MESH.buffer,
          indexBuffer: VARIANT?.indexBuffer ?? MESH.indexBuffer,
          first: FIRST_INDEX,
          count: INDEX_COUNT,
          uniforms: UNIFORMS3,
          textures: TEXTURES,
          depth: DEPTH_STATE,
          stencil: STENCIL_REF === null ? false : STENCIL_EQUAL_API(STENCIL_REF)
        });
        this.metrics.draws++;
        this.metrics.drawDispatchReasons[reason] = (this.metrics.drawDispatchReasons[reason] ?? 0) + 1;
        if (MESH.partCount > 1) {
          this.metrics.partUniformBytesSubmitted += PARTS.byteLength;
        }
      }
    }
    this.metrics.instances += this.count;
    this.metrics.flushReasons[reason] = (this.metrics.flushReasons[reason] ?? 0) + 1;
    this.discard();
  }
  /**
   * Starts the native batch in the one reusable pending record: its typed copies are overwritten, the part copy is a
   * cached view of the needed length, and the depth policy is the shared object of the depth state code.
   */
  _openPending(mesh, projection, worldMode, clip, stencilRef, depthStateKey, indexVariant, firstIndex, indexCount, strokeSize, inverseStrokeProjection, inverseViewProjection, partFloats) {
    const NEXT = this.pendingRecord ??= {
      mesh: null,
      poseTexture: null,
      poseTextures: null,
      poseKind: null,
      poseProgramWidth: 0,
      projection: null,
      projection3: new Float32Array(9),
      projection4: new Float32Array(16),
      worldMode: false,
      color: null,
      colorStorage: new Float32Array(4),
      clip: null,
      stencilRef: null,
      depthStateKey: 0,
      indexVariant: null,
      firstIndex: 0,
      indexCount: 0,
      strokeSize: null,
      inverseStrokeProjection: null,
      inverseViewProjection: null,
      depthState: null,
      parts: null,
      partStorage: new Float32Array(16 * 12),
      partViews: []
    };
    NEXT.mesh = mesh;
    NEXT.poseTexture = null;
    NEXT.poseTextures = null;
    NEXT.poseKind = null;
    NEXT.poseProgramWidth = 0;
    NEXT.projection = projection.length === 16 ? NEXT.projection4 : NEXT.projection3;
    NEXT.projection.set(projection);
    NEXT.worldMode = worldMode;
    NEXT.color = null;
    NEXT.clip = clip;
    NEXT.stencilRef = stencilRef;
    NEXT.depthStateKey = depthStateKey;
    NEXT.indexVariant = indexVariant;
    NEXT.firstIndex = firstIndex;
    NEXT.indexCount = indexCount;
    NEXT.strokeSize = strokeSize;
    NEXT.inverseStrokeProjection = inverseStrokeProjection;
    NEXT.inverseViewProjection = inverseViewProjection;
    NEXT.depthState = DEPTH_POLICIES[depthStateKey];
    NEXT.parts = NEXT.partViews[partFloats] ??= NEXT.partStorage.subarray(0, partFloats);
    for (let i = 0; i < partFloats; i++) {
      NEXT.parts[i] = this.partScratch[i];
    }
    this.pending = NEXT;
    return NEXT;
  }
  /** The staging array holding this mesh's instance records. */
  _instanceData(mesh) {
    if (mesh.instanceFloats === PLAIN_INSTANCE_FLOATS) {
      return this.instances;
    }
    this.materialInstances ??= new Float32Array(this.maxInstances * MATERIAL_INSTANCE_FLOATS);
    return this.materialInstances;
  }
  /** Pose textures followed by the shared stitch distance field; the field's unit is the last one. */
  _materialTextures(poseTextures) {
    this.stitchField ??= this.device.createTexture(
      { width: STITCH_FIELD_SIZE, height: STITCH_FIELD_SIZE, data: STITCH_FIELD_PIXELS() },
      { premultiplied: true, filter: "linear" }
    );
    const KEY = poseTextures ?? NO_TEXTURES2;
    let set = this.materialTextureSets.get(KEY);
    if (!set) {
      set = Object.freeze([...KEY, this.stitchField]);
      this.materialTextureSets.set(KEY, set);
    }
    return set;
  }
  discard() {
    this.ordered?.discard();
    this.count = 0;
    this.pending = null;
    this.alphaQueueCount = 0;
    this.alphaQueueState = null;
  }
  _ready() {
    if (this.state !== "ready" || this.disposed) {
      throw new Error(`MeshRenderer is ${this.state}${this.failure ? ": " + this.failure : ""}`);
    }
  }
  beginFrame() {
    this.discard();
    this.poseRenderer?.beginFrame();
    this.ordered?.beginFrame();
    for (const KEY of Object.keys(this.metrics)) {
      if (KEY !== "flushReasons" && KEY !== "drawDispatchReasons") {
        this.metrics[KEY] = 0;
      }
    }
    this.metrics.flushReasons = /* @__PURE__ */ Object.create(null);
    this.metrics.drawDispatchReasons = /* @__PURE__ */ Object.create(null);
  }
  stats() {
    return {
      ...this.metrics,
      flushReasons: {
        ...this.metrics.flushReasons
      },
      drawDispatchReasons: {
        ...this.metrics.drawDispatchReasons
      },
      pendingAlphaRunInstances: this.alphaQueueCount,
      safeAlphaRunBatching: this.safeAlphaRunBatching,
      state: this.state,
      failure: this.failure,
      pipelineCount: this.pipelines.size,
      meshCount: this.meshes.size,
      retainedBytes: this.bytes,
      stagingBytes: this.instances.byteLength + (this.materialInstances?.byteLength ?? 0) + this.planes.byteLength + this.partScratch.byteLength,
      instanced: this.instanced,
      maxClipPlanes: this.maxPlanes,
      poses: this.poseStats(),
      ordered: this.ordered?.stats() ?? null
    };
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    this.discard();
    this.ordered?.dispose();
    this.poseRenderer?.dispose();
    this.unregisterBatcher();
    this.device.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.device.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    for (const MESH of this.meshes) {
      this.device.deleteVertexBuffer(MESH.buffer);
      if (MESH.indexBuffer) {
        this.device.deleteIndexBuffer(MESH.indexBuffer);
      }
      for (const VARIANT of MESH.expressionIndices.values()) {
        if (VARIANT.indexBuffer) {
          this.device.deleteIndexBuffer(VARIANT.indexBuffer);
        }
      }
      for (const VARIANT of MESH.indexVariants.values()) {
        if (VARIANT.indexBuffer) {
          this.device.deleteIndexBuffer(VARIANT.indexBuffer);
        }
      }
    }
    this.meshes.clear();
    this.bytes = 0;
    this.alphaRunCache = /* @__PURE__ */ new WeakMap();
    this.alphaRunScratch.length = 0;
    if (this.instanceBuffer) {
      this.device.deleteVertexBuffer(this.instanceBuffer);
    }
    if (this.stitchField) {
      this.device.deleteTexture(this.stitchField);
      this.stitchField = null;
    }
    for (const PIPELINE of this.pipelines.values()) {
      this.device.deletePipeline(PIPELINE);
    }
    this.pipelines.clear();
    this.pipelineUniforms.clear();
    this.disposed = true;
    this.state = "disposed";
  }
};

// modules/rendering/vector-context.js
var VectorContextRules = class _VectorContextRules {
  static composeTransform(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5]
    ];
  }
  static transformedPoint(matrix, x, y) {
    return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
  }
  static isFullArc(start, end, ccw) {
    let sweep = end - start;
    if (!ccw) {
      if (sweep >= TAU) {
        return true;
      }
      while (sweep < 0) {
        sweep += TAU;
      }
    } else {
      if (sweep <= -TAU) {
        return true;
      }
      while (sweep > 0) {
        sweep -= TAU;
      }
    }
    return Math.abs(sweep) >= TAU;
  }
  static clamp(value, min = 0, max = 1) {
    return Math.max(min, Math.min(max, value));
  }
  static finite(value, name) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${name} must be finite`);
    }
  }
  static cacheColor(key, rgbaValue) {
    if (typeof key === "string") {
      if (COLOR_CACHE.size >= 512) {
        COLOR_CACHE.clear();
      }
      COLOR_CACHE.set(key, rgbaValue);
    }
    return rgbaValue.slice();
  }
  /** Throws as normalizeColor does for an invalid paint; a cached CSS colour string is accepted without a copy. */
  static validateColor(value) {
    if (typeof value !== "string" || !COLOR_CACHE.has(value)) {
      _VectorContextRules.normalizeColor(value);
    }
  }
  static normalizeColor(value) {
    if (typeof value === "string") {
      const HIT = COLOR_CACHE.get(value);
      if (HIT) {
        return HIT.slice();
      }
    }
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
      if (value.length !== 4) {
        throw new TypeError("RGBA paint must have four channels");
      }
      const OUT = Array.from(value);
      if (OUT.slice(0, 3).some((v) => !Number.isFinite(v) || v < 0)) {
        throw new RangeError(
          "RGBA paint requires finite RGB >= 0 (linear radiance, may exceed 1) and a finite alpha"
        );
      }
      OUT[3] = CLAMP_ALPHA(OUT[3], "normalizeColor");
      return OUT;
    }
    let text = String(value ?? "black").trim().toLowerCase();
    text = NAMED[text] ?? text;
    if (text === "currentcolor" && typeof getComputedStyle === "function") {
      text = getComputedStyle(document.documentElement).color;
    }
    if (text[0] === "#") {
      let hex = text.slice(1);
      if (!/^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(hex)) {
        throw new TypeError(`Invalid CSS color: ${value}`);
      }
      if (hex.length < 5) {
        hex = [...hex].map((c) => c + c).join("");
      }
      return _VectorContextRules.cacheColor(value, [
        parseInt(hex.slice(0, 2), 16) / 255,
        parseInt(hex.slice(2, 4), 16) / 255,
        parseInt(hex.slice(4, 6), 16) / 255,
        hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      ]);
    }
    const RGB = text.match(/^rgba?\((.*)\)$/);
    if (RGB) {
      const FIELDS2 = RGB[1].trim().replace(/\s*\/\s*/, " ").split(/[\s,]+/).filter(Boolean);
      if (FIELDS2.length < 3 || FIELDS2.length > 4) {
        throw new TypeError(`Invalid CSS color: ${value}`);
      }
      const CHANNEL = (s) => _VectorContextRules.clamp(s.endsWith("%") ? parseFloat(s) / 100 : parseFloat(s) / 255);
      const ALPHA = FIELDS2[3] === void 0 ? 1 : _VectorContextRules.clamp(
        FIELDS2[3].endsWith("%") ? parseFloat(FIELDS2[3]) / 100 : parseFloat(FIELDS2[3])
      );
      const OUT = [...FIELDS2.slice(0, 3).map(CHANNEL), ALPHA];
      if (OUT.some(Number.isNaN)) {
        throw new TypeError(`Invalid CSS color: ${value}`);
      }
      return _VectorContextRules.cacheColor(value, OUT);
    }
    const HSL = text.match(/^hsla?\((.*)\)$/);
    if (HSL) {
      const FIELDS2 = HSL[1].trim().replace(/\s*\/\s*/, " ").split(/[\s,]+/).filter(Boolean);
      if (FIELDS2.length < 3 || FIELDS2.length > 4) {
        throw new TypeError(`Invalid CSS color: ${value}`);
      }
      const H = (parseFloat(FIELDS2[0]) % 360 + 360) % 360 / 360, S = _VectorContextRules.clamp(parseFloat(FIELDS2[1]) / 100), L = _VectorContextRules.clamp(parseFloat(FIELDS2[2]) / 100), A = FIELDS2[3] === void 0 ? 1 : _VectorContextRules.clamp(
        FIELDS2[3].endsWith("%") ? parseFloat(FIELDS2[3]) / 100 : parseFloat(FIELDS2[3])
      );
      const F = (n) => {
        const K = (n + H * 12) % 12;
        return L - S * Math.min(L, 1 - L) * Math.max(-1, Math.min(K - 3, 9 - K, 1));
      };
      return _VectorContextRules.cacheColor(value, [F(0), F(8), F(4), A]);
    }
    if (typeof document !== "undefined" && document.createElement && document.body) {
      const PROBE = document.createElement("span");
      PROBE.style.color = "";
      PROBE.style.color = text;
      if (PROBE.style.color) {
        document.body.append(PROBE);
        const RESOLVED = getComputedStyle(PROBE).color;
        PROBE.remove();
        if (RESOLVED !== text) {
          return _VectorContextRules.normalizeColor(RESOLVED);
        }
      }
    }
    throw new TypeError(`Unsupported CSS color: ${value}`);
  }
  static transformed(matrix, x, y) {
    return {
      x: matrix[0] * x + matrix[2] * y + matrix[4],
      y: matrix[1] * x + matrix[3] * y + matrix[5]
    };
  }
  static invert(matrix) {
    const D = matrix[0] * matrix[3] - matrix[1] * matrix[2];
    if (Math.abs(D) < 1e-15) {
      return null;
    }
    return [
      matrix[3] / D,
      -matrix[1] / D,
      -matrix[2] / D,
      matrix[0] / D,
      (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / D,
      (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / D
    ];
  }
  // Two gradients with the same kind and stops share one ramp texture, so a gradient built again every frame is not
  // rasterized and uploaded again.
  static rampKey(gradient) {
    return (gradient instanceof LinearGradient ? "L" : "R") + gradient.stops.map((stop) => `${stop.offset}:${stop.color.join(",")}`).join(";");
  }
  /** Canvas-style product `outer · inner` of two six-value affine matrices. */
  static composeAffine(outer, inner) {
    return _VectorContextRules.composeAffineInto(outer, inner, new Array(6));
  }
  /** Writes `outer · inner` into `out` (six values) and returns it; `out` may not alias either input. */
  static composeAffineInto(outer, inner, out) {
    const A = inner[0], B = inner[1], C = inner[2], D = inner[3], E = inner[4], F = inner[5];
    out[0] = outer[0] * A + outer[2] * B;
    out[1] = outer[1] * A + outer[3] * B;
    out[2] = outer[0] * C + outer[2] * D;
    out[3] = outer[1] * C + outer[3] * D;
    out[4] = outer[0] * E + outer[2] * F + outer[4];
    out[5] = outer[1] * E + outer[3] * F + outer[5];
    return out;
  }
  /** Throws `message` unless `values` has `length` finite numbers. */
  static finiteValues(values, length, message) {
    if (values.length !== length) {
      throw new TypeError(message);
    }
    for (let i = 0; i < length; i++) {
      if (!Number.isFinite(values[i])) {
        throw new TypeError(message);
      }
    }
  }
  static unitDirections(sides, rotation) {
    const KEY = `${sides}|${rotation}`;
    let unit = PRIMITIVE_DIRECTIONS.get(KEY);
    if (!unit) {
      unit = Array.from(
        {
          length: sides
        },
        (_, i) => [Math.cos(rotation + i / sides * TAU), Math.sin(rotation + i / sides * TAU)]
      );
      PRIMITIVE_DIRECTIONS.set(KEY, unit);
    }
    return unit;
  }
};
var NORMALIZE_COLOR = VectorContextRules.normalizeColor;
var TAU = Math.PI * 2;
var MAX_LINEAR_GRADIENT_STOPS = 32;
var LINEAR_GRADIENT_SIZE = 1024;
var MAX_GRADIENT_TEXTURES = 64;
var SILHOUETTE_OFFSETS = Object.freeze(
  Array.from(
    {
      length: 8
    },
    (_, i) => Object.freeze([Math.cos(i * TAU / 8), Math.sin(i * TAU / 8)])
  )
);
var IDENTITY4 = Object.freeze([1, 0, 0, 1, 0, 0]);
var WHITE3 = Object.freeze([1, 1, 1, 1]);
var EMPTY_OPTIONS3 = Object.freeze({});
var EMPTY_PRIMITIVE = Object.freeze({ type: "empty" });
var NAMED = Object.freeze({
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  orange: "#ffa500",
  purple: "#800080",
  pink: "#ffc0cb",
  gray: "#808080",
  grey: "#808080",
  silver: "#c0c0c0",
  maroon: "#800000",
  olive: "#808000",
  lime: "#00ff00",
  aqua: "#00ffff",
  cyan: "#00ffff",
  teal: "#008080",
  navy: "#000080",
  fuchsia: "#ff00ff",
  magenta: "#ff00ff",
  rebeccapurple: "#663399",
  transparent: "#00000000"
});
var COLOR_CACHE = /* @__PURE__ */ new Map();
var RadialGradient = class {
  constructor(matrix, x0, y0, r0, x1, y1, r1) {
    for (const [N, V] of Object.entries({
      x0,
      y0,
      r0,
      x1,
      y1,
      r1
    })) {
      VectorContextRules.finite(V, N);
    }
    if (r0 < 0 || r1 < 0) {
      throw new RangeError("Gradient radii must be non-negative");
    }
    this.matrix = matrix.slice();
    this.x0 = x0;
    this.y0 = y0;
    this.r0 = r0;
    this.x1 = x1;
    this.y1 = y1;
    this.r1 = r1;
    this.stops = [];
    this.pixels = null;
    this.revision = 0;
  }
  addColorStop(offset, value) {
    if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
      throw new RangeError("Invalid gradient stop");
    }
    this.stops.push({
      offset,
      color: VectorContextRules.normalizeColor(value)
    });
    this.stops.sort((a, b) => a.offset - b.offset);
    this.pixels = null;
    this.revision++;
  }
  raster() {
    if (this.pixels) {
      return this.pixels;
    }
    const DATA = new Uint8Array(256 * 4), STOPS = this.stops.length ? this.stops : [
      {
        offset: 0,
        color: [0, 0, 0, 0]
      }
    ];
    for (let i = 0; i < 256; i++) {
      const T = i / 255;
      let lo = STOPS[0];
      let hi = STOPS.at(-1);
      for (let j = 1; j < STOPS.length; j++) {
        if (T < STOPS[j].offset) {
          lo = STOPS[j - 1];
          hi = STOPS[j];
          break;
        }
      }
      const Q = VectorContextRules.clamp((T - lo.offset) / (hi.offset - lo.offset || 1)), ALPHA = lo.color[3] + (hi.color[3] - lo.color[3]) * Q;
      for (let k = 0; k < 3; k++) {
        DATA[i * 4 + k] = Math.min(
          255,
          Math.round((lo.color[k] + (hi.color[k] - lo.color[k]) * Q) * ALPHA * 255)
        );
      }
      DATA[i * 4 + 3] = Math.round(ALPHA * 255);
    }
    this.pixels = DATA;
    return DATA;
  }
};
var LinearGradient = class {
  constructor(matrix, x0, y0, x1, y1) {
    for (const [NAME, VALUE] of Object.entries({
      x0,
      y0,
      x1,
      y1
    })) {
      VectorContextRules.finite(VALUE, NAME);
    }
    this.matrix = matrix.slice();
    this.x0 = x0;
    this.y0 = y0;
    this.x1 = x1;
    this.y1 = y1;
    this.stops = [];
    this.pixels = null;
    this.revision = 0;
  }
  addColorStop(offset, value) {
    if (!Number.isFinite(offset) || offset < 0 || offset > 1) {
      throw new RangeError("Invalid gradient stop");
    }
    if (this.stops.length >= MAX_LINEAR_GRADIENT_STOPS) {
      throw new RangeError(`Linear gradients support at most ${MAX_LINEAR_GRADIENT_STOPS} color stops`);
    }
    const STOP = {
      offset,
      color: VectorContextRules.normalizeColor(value),
      order: this.stops.length
    };
    this.stops.push(STOP);
    this.stops.sort((a, b) => a.offset - b.offset || a.order - b.order);
    this.pixels = null;
    this.revision++;
  }
  raster() {
    if (this.pixels) {
      return this.pixels;
    }
    const DATA = new Uint8Array(LINEAR_GRADIENT_SIZE * 4), STOPS = this.stops;
    for (let i = 0; i < LINEAR_GRADIENT_SIZE; i++) {
      const T = i / (LINEAR_GRADIENT_SIZE - 1);
      let lo;
      let hi;
      let q;
      if (!STOPS.length) {
        lo = hi = {
          color: [0, 0, 0, 0]
        };
        q = 0;
      } else if (STOPS.length === 1 || T < STOPS[0].offset) {
        lo = hi = STOPS[0];
        q = 0;
      } else {
        let next = 0;
        while (next < STOPS.length && T >= STOPS[next].offset) {
          next++;
        }
        if (next === STOPS.length) {
          lo = hi = STOPS.at(-1);
          q = 0;
        } else {
          lo = STOPS[next - 1];
          hi = STOPS[next];
          q = (T - lo.offset) / (hi.offset - lo.offset);
        }
      }
      const ALPHA = lo.color[3] + (hi.color[3] - lo.color[3]) * q, AT = i * 4;
      for (let k = 0; k < 3; k++) {
        DATA[AT + k] = Math.min(255, Math.round((lo.color[k] + (hi.color[k] - lo.color[k]) * q) * ALPHA * 255));
      }
      DATA[AT + 3] = Math.round(ALPHA * 255);
    }
    this.pixels = DATA;
    return DATA;
  }
};
var VectorContext = class {
  constructor(device, {
    glyphAtlas = null,
    initialVertices = 4096,
    maxVertices = 262144,
    onError = null,
    safeAlphaRunBatching = true,
    mesh = {}
  } = {}) {
    if (!device?.beginFrame || !device?.endFrame || !device?.createVertexBuffer) {
      throw new TypeError("WebGLDevice is required");
    }
    if (mesh === null || typeof mesh !== "object") {
      throw new TypeError("mesh must be an option object");
    }
    this.device = device;
    this.canvas = device.canvas;
    this.vector = new VectorRenderer(device, {
      initialVertices,
      maxVertices,
      glyphAtlas
    });
    this.glyphAtlas = glyphAtlas ?? this.vector.glyphAtlas;
    this.meshOptions = mesh;
    this.disposers = [];
    this.onError = typeof onError === "function" ? onError : null;
    if (typeof safeAlphaRunBatching !== "boolean") {
      throw new TypeError("safeAlphaRunBatching must be a boolean");
    }
    this.safeAlphaRunBatching = safeAlphaRunBatching;
    this.meshRenderer = null;
    this.primitivePath = EMPTY_PRIMITIVE;
    this.active = false;
    this.state = "ready";
    this.frame = 0;
    this.pathCount = 0;
    this.staticMeshes = /* @__PURE__ */ new Set();
    this.deferredMeshes = [];
    this.gradientTextures = /* @__PURE__ */ new Map();
    this.rampCache = /* @__PURE__ */ new Map();
    this.lostGradientRegions = [];
    this._silhouetteMatrices = new Float32Array(60);
    this._scaledSilhouetteMatrices = new Float32Array(12);
    this._silhouetteColorCache = /* @__PURE__ */ new Map();
    this.onLost = (event) => {
      event.preventDefault();
      this.active = false;
      this.state = "lost";
      this.meshRenderer?.discard();
      for (const RAMP of this.rampCache.values()) {
        this.lostGradientRegions.push(RAMP.region);
      }
      this.rampCache.clear();
      this.gradientTextures.clear();
    };
    this.onRestored = () => {
      if (this.state === "disposed") {
        return;
      }
      try {
        for (const MESH of this.staticMeshes) {
          this.device.uploadVertices(MESH.buffer, MESH.vertices);
        }
        for (const REGION of this.lostGradientRegions.splice(0)) {
          REGION.atlas.release(REGION);
        }
        this.state = "ready";
      } catch (error) {
        this.state = "failed";
        this.onError?.(error, {
          phase: "restore"
        });
      }
    };
    this.canvas.addEventListener("webglcontextlost", this.onLost);
    this.canvas.addEventListener("webglcontextrestored", this.onRestored);
    this._fillStyle = "#000";
    this._strokeStyle = "#000";
    this._globalAlpha = 1;
    this._lineWidth = 1;
    this._lineCap = "butt";
    this._lineJoin = "round";
    this._miterLimit = 10;
    this._lineDash = [];
    this._lineDashOffset = 0;
    this._font = "10px sans-serif";
    this._textAlign = "start";
    this._textBaseline = "alphabetic";
    this._direction = "inherit";
    this._filter = "none";
    this._composite = "source-over";
    this.forceColor = null;
    this.stack = [];
    this.statePool = [];
    this.frameStats = {};
    this.total = {
      frames: 0,
      drawCalls: 0,
      vertices: 0,
      uploadedBytes: 0
    };
  }
  /** Clip-space depth captured by each paint/image vertex; changing it does not split a batch. */
  get depth() {
    return this.vector.depth;
  }
  set depth(value) {
    this.vector.depth = value;
  }
  get depthTest() {
    return this.vector.depthTest;
  }
  set depthTest(value) {
    this.vector.depthTest = value;
  }
  get depthWrite() {
    return this.vector.depthWrite;
  }
  set depthWrite(value) {
    this.vector.depthWrite = value;
  }
  get depthFunc() {
    return this.vector.depthFunc;
  }
  set depthFunc(value) {
    this.vector.depthFunc = value;
  }
  get globalAlpha() {
    return this._globalAlpha;
  }
  set globalAlpha(v) {
    this._globalAlpha = CLAMP_ALPHA(v, "globalAlpha");
  }
  get fillStyle() {
    return this._fillStyle;
  }
  set fillStyle(v) {
    if (!(v instanceof RadialGradient) && !(v instanceof LinearGradient)) {
      VectorContextRules.validateColor(v);
    }
    this._fillStyle = v;
  }
  get strokeStyle() {
    return this._strokeStyle;
  }
  set strokeStyle(v) {
    if (!(v instanceof RadialGradient) && !(v instanceof LinearGradient)) {
      VectorContextRules.validateColor(v);
    }
    this._strokeStyle = v;
  }
  get lineWidth() {
    return this._lineWidth;
  }
  set lineWidth(v) {
    VectorContextRules.finite(v, "lineWidth");
    if (v >= 0) {
      this._lineWidth = v;
    }
  }
  get lineCap() {
    return this._lineCap;
  }
  set lineCap(v) {
    if (["butt", "round", "square"].includes(v)) {
      this._lineCap = v;
    }
  }
  get lineJoin() {
    return this._lineJoin;
  }
  set lineJoin(v) {
    if (["round", "bevel", "miter"].includes(v)) {
      this._lineJoin = v;
    }
  }
  get miterLimit() {
    return this._miterLimit;
  }
  set miterLimit(v) {
    VectorContextRules.finite(v, "miterLimit");
    if (v > 0) {
      this._miterLimit = v;
    }
  }
  get lineDashOffset() {
    return this._lineDashOffset;
  }
  set lineDashOffset(v) {
    VectorContextRules.finite(v, "lineDashOffset");
    this._lineDashOffset = v;
  }
  get font() {
    return this._font;
  }
  set font(v) {
    this._font = String(v);
  }
  get textAlign() {
    return this._textAlign;
  }
  set textAlign(v) {
    if (["start", "end", "left", "right", "center"].includes(v)) {
      this._textAlign = v;
    }
  }
  get textBaseline() {
    return this._textBaseline;
  }
  set textBaseline(v) {
    if (["top", "hanging", "middle", "alphabetic", "ideographic", "bottom"].includes(v)) {
      this._textBaseline = v;
    }
  }
  get direction() {
    return this._direction;
  }
  set direction(v) {
    if (["ltr", "rtl", "inherit"].includes(v)) {
      this._direction = v;
    }
  }
  get filter() {
    return this._filter;
  }
  set filter(v) {
    if (v !== "none" && v !== "brightness(0) invert(1)") {
      throw new RangeError("VectorContext supports only none and brightness(0) invert(1) filters");
    }
    this._filter = v;
  }
  // Hit flash의 명시 API. CSS filter 문자열을 직접 만지는 대신 이걸 쓴다.
  // 기존 filter 경로는 호환을 위해 그대로 둔다. save/restore에 포함된다.
  get whiteFlash() {
    return this._filter === "brightness(0) invert(1)";
  }
  set whiteFlash(v) {
    if (typeof v !== "boolean") {
      throw new TypeError("whiteFlash must be boolean");
    }
    this._filter = v ? "brightness(0) invert(1)" : "none";
  }
  get globalCompositeOperation() {
    return this._composite;
  }
  set globalCompositeOperation(v) {
    this._frame();
    if (v !== "source-over" && v !== "lighter") {
      throw new RangeError("VectorContext supports only source-over and lighter composite operations");
    }
    this.vector.setBlend(v);
    this._composite = v;
  }
  get stencilRef() {
    return this.vector.stencilDepth || null;
  }
  _frame() {
    if (!this.active || this.device.state !== "ready") {
      throw new Error("VectorContext frame is unavailable");
    }
  }
  _paint(style) {
    return this._applyPaintState(VectorContextRules.normalizeColor(this._solidPaint(style)));
  }
  /**
   * _paint into one reused array, for fills, strokes and primitives that copy the colour into vertex data before
   * returning. A cached CSS colour string is copied without the cache's defensive slice.
   */
  _paintScratch(style) {
    const SOURCE = this._solidPaint(style), OUT = this._paintScratchColor ??= [0, 0, 0, 1], HIT = typeof SOURCE === "string" ? COLOR_CACHE.get(SOURCE) : void 0, COLOR = HIT ?? VectorContextRules.normalizeColor(SOURCE);
    for (let i = 0; i < 4; i++) {
      OUT[i] = COLOR[i];
    }
    return this._applyPaintState(OUT);
  }
  _solidPaint(style) {
    if (style instanceof RadialGradient || style instanceof LinearGradient) {
      throw new TypeError("Gradient paint must be submitted through a vector fill or stroke");
    }
    return this.forceColor ?? style;
  }
  _applyPaintState(color) {
    color[3] *= this._globalAlpha;
    if (this._filter === "brightness(0) invert(1)") {
      color[0] = color[1] = color[2] = 1;
    }
    return color;
  }
  _gradientPaint(gradient) {
    let cached = this.gradientTextures.get(gradient);
    if (!cached || cached.revision !== gradient.revision) {
      cached = {
        ramp: this._ramp(gradient),
        revision: gradient.revision
      };
      this.gradientTextures.set(gradient, cached);
    }
    cached.ramp.lastFrame = this.frame;
    const MATRIX_INVERSE = VectorContextRules.invert(gradient.matrix);
    if (!MATRIX_INVERSE) {
      throw new RangeError("Gradient transform is singular");
    }
    const COLOR = VectorContextRules.normalizeColor(this.forceColor ?? [1, 1, 1, 1]);
    COLOR[3] *= this._globalAlpha;
    if (gradient instanceof LinearGradient) {
      return {
        region: cached.ramp.region,
        kind: "linear",
        gradient,
        x0: gradient.x0,
        y0: gradient.y0,
        x1: gradient.x1,
        y1: gradient.y1,
        matrixInverse: MATRIX_INVERSE,
        color: COLOR,
        whiteFlash: this._filter === "brightness(0) invert(1)"
      };
    }
    const DX = gradient.x1 - gradient.x0, DY = gradient.y1 - gradient.y0, DR = gradient.r1 - gradient.r0, SCALE = Math.max(1, Math.hypot(DX, DY), Math.abs(gradient.r0), Math.abs(gradient.r1));
    return {
      region: cached.ramp.region,
      kind: "radial",
      gradient,
      x0: gradient.x0,
      y0: gradient.y0,
      radialScale: SCALE,
      radialParams: [DX / SCALE, DY / SCALE, gradient.r0 / SCALE, DR / SCALE],
      radialEmpty: DX === 0 && DY === 0 && DR === 0,
      matrixInverse: MATRIX_INVERSE,
      color: COLOR,
      whiteFlash: this._filter === "brightness(0) invert(1)"
    };
  }
  /** Returns the retained ramp texture for the gradient's stops, rasterizing and uploading it on first use. */
  _ramp(gradient) {
    const KEY = VectorContextRules.rampKey(gradient);
    let ramp = this.rampCache.get(KEY);
    if (ramp) {
      return ramp;
    }
    if (this.rampCache.size >= MAX_GRADIENT_TEXTURES) {
      const EXPIRED = [...this.rampCache].find(([, entry]) => entry.lastFrame < this.frame);
      if (!EXPIRED) {
        throw new RangeError(
          `VectorContext supports at most ${MAX_GRADIENT_TEXTURES} distinct gradients in one frame`
        );
      }
      EXPIRED[1].region.atlas.release(EXPIRED[1].region);
      this.rampCache.delete(EXPIRED[0]);
    }
    const WIDTH = gradient instanceof LinearGradient ? LINEAR_GRADIENT_SIZE : 256, REGION = this.device.textureAtlas.allocate(WIDTH, 1);
    this.device.textureAtlas.upload(
      REGION,
      { width: WIDTH, height: 1, data: gradient.raster() },
      { premultiplied: true, extendEdges: true }
    );
    gradient.pixels = null;
    ramp = { region: REGION, lastFrame: this.frame };
    this.rampCache.set(KEY, ramp);
    return ramp;
  }
  _releaseGradientTextures() {
    for (const CACHED of this.rampCache.values()) {
      try {
        CACHED.region.atlas.release(CACHED.region);
      } catch (error) {
        try {
          this.onError?.(error, {
            phase: "gradient-release"
          });
        } catch {
        }
      }
    }
    this.rampCache.clear();
    this.gradientTextures.clear();
  }
  beginFrame({ width = this.canvas.width, height = this.canvas.height, clearColor = [0, 0, 0, 0] } = {}) {
    if (this.active) {
      NOTE_FRAME_RECOVERY("VectorContext");
      this.active = false;
      this.vector.count = 0;
      try {
        this.device.endFrame();
      } catch {
      }
    }
    if (this.state === "lost" || this.device.state === "lost") {
      return false;
    }
    if (this.state !== "ready") {
      throw new Error(`VectorContext is ${this.state}`);
    }
    try {
      const READY = this.device.beginFrame({
        width,
        height,
        clearColor
      });
      if (!READY) {
        return false;
      }
      this.active = true;
      this.depth = 0;
      this.depthTest = false;
      this.depthWrite = false;
      this.depthFunc = "lequal";
      this.meshRenderer?.beginFrame();
      this.frame++;
      this.pathCount = 0;
      this.vector.beginPath();
      this.primitivePath = EMPTY_PRIMITIVE;
      return true;
    } catch (error) {
      this.onError?.(error, {
        phase: "beginFrame"
      });
      throw error;
    }
  }
  endFrame() {
    this._frame();
    try {
      this.flush("frameEnd");
      const STATS = this.device.endFrame();
      this.active = false;
      this.gradientTextures.clear();
      for (const MESH of this.deferredMeshes.splice(0)) {
        this.deleteStaticMesh(MESH);
      }
      this.frameStats = {
        drawCalls: STATS.drawCalls,
        vertices: STATS.vertices,
        uploadedBytes: STATS.bufferBytes ?? STATS.uploadedBytes ?? 0,
        textureUploads: STATS.textureUploads ?? 0,
        textureBytes: STATS.textureBytes ?? 0,
        gpuRenderTargetBytes: STATS.gpuRenderTargetBytes ?? 0,
        paths: this.pathCount
      };
      this.total.frames++;
      this.total.drawCalls += this.frameStats.drawCalls;
      this.total.vertices += this.frameStats.vertices;
      this.total.uploadedBytes += this.frameStats.uploadedBytes;
      return this.stats();
    } catch (error) {
      this.active = false;
      this.vector.count = 0;
      this.onError?.(error, {
        phase: "endFrame"
      });
      throw error;
    }
  }
  save() {
    this._frame();
    const STATE = this.statePool[this.stack.length] ??= {};
    STATE.fillStyle = this._fillStyle;
    STATE.strokeStyle = this._strokeStyle;
    STATE.globalAlpha = this._globalAlpha;
    STATE.lineWidth = this._lineWidth;
    STATE.lineCap = this._lineCap;
    STATE.lineJoin = this._lineJoin;
    STATE.miterLimit = this._miterLimit;
    STATE.lineDash = this._lineDash;
    STATE.lineDashOffset = this._lineDashOffset;
    STATE.font = this._font;
    STATE.textAlign = this._textAlign;
    STATE.textBaseline = this._textBaseline;
    STATE.direction = this._direction;
    STATE.filter = this._filter;
    STATE.composite = this._composite;
    STATE.forceColor = this.forceColor;
    this.stack.push(STATE);
    this.vector.save();
  }
  restore() {
    this._frame();
    const S = this.stack.pop();
    if (!S) {
      return;
    }
    if (!this.meshRenderer?.ordered) {
      this.meshRenderer?.flush("stateRestore");
    }
    this.vector.restore();
    this._fillStyle = S.fillStyle;
    this._strokeStyle = S.strokeStyle;
    this._globalAlpha = S.globalAlpha;
    this._lineWidth = S.lineWidth;
    this._lineCap = S.lineCap;
    this._lineJoin = S.lineJoin;
    this._miterLimit = S.miterLimit;
    this._lineDash = S.lineDash;
    this._lineDashOffset = S.lineDashOffset;
    this._font = S.font;
    this._textAlign = S.textAlign;
    this._textBaseline = S.textBaseline;
    this._direction = S.direction;
    this._filter = S.filter;
    this._composite = S.composite;
    this.forceColor = S.forceColor;
    this.vector.setBlend(S.composite);
  }
  setTransform(a, b, c, d, e, f) {
    this.vector.setTransform(a, b, c, d, e, f);
  }
  resetTransform() {
    this.vector.setTransform(...IDENTITY4);
  }
  getTransform() {
    const M = this.vector.matrix;
    return {
      a: M[0],
      b: M[1],
      c: M[2],
      d: M[3],
      e: M[4],
      f: M[5]
    };
  }
  transform(a, b, c, d, e, f) {
    this.vector.transform(a, b, c, d, e, f);
  }
  translate(x, y) {
    this.vector.translate(x, y);
  }
  rotate(angle) {
    this.vector.rotate(angle);
  }
  scale(x, y) {
    this.vector.scale(x, y);
  }
  beginPath() {
    this._frame();
    this.pathCount++;
    this.vector.beginPath();
    this.primitivePath = EMPTY_PRIMITIVE;
  }
  _materializePrimitivePath() {
    const PATH = this.primitivePath;
    if (PATH?.type !== "ellipse") {
      return;
    }
    const MATRIX = this.vector.matrix;
    this.primitivePath = null;
    this.vector.matrix = PATH.matrix.slice();
    try {
      const POINTS = this._arcPoints(
        PATH.x,
        PATH.y,
        PATH.rx,
        PATH.ry,
        PATH.rotation,
        PATH.start,
        PATH.end,
        PATH.ccw
      );
      this.vector.moveTo(...POINTS[0]);
      for (let i = 1; i < POINTS.length; i++) {
        this.vector.lineTo(...POINTS[i]);
      }
    } finally {
      this.vector.matrix = MATRIX;
    }
  }
  moveTo(x, y) {
    this._materializePrimitivePath();
    const POINT = VectorContextRules.transformedPoint(this.vector.matrix, x, y);
    this.primitivePath = this.primitivePath?.type === "empty" ? {
      type: "line",
      start: POINT,
      end: null
    } : null;
    this.vector.moveTo(x, y);
  }
  lineTo(x, y) {
    this._materializePrimitivePath();
    if (!this.vector.cursor && this.primitivePath?.type === "empty") {
      this.primitivePath = {
        type: "line",
        start: VectorContextRules.transformedPoint(this.vector.matrix, x, y),
        end: null
      };
    } else if (this.primitivePath?.type === "line" && !this.primitivePath.end) {
      this.primitivePath.end = VectorContextRules.transformedPoint(this.vector.matrix, x, y);
    } else {
      this.primitivePath = null;
    }
    this.vector.lineTo(x, y);
  }
  closePath() {
    this._materializePrimitivePath();
    this.primitivePath = null;
    this.vector.closePath();
  }
  quadraticCurveTo(cx, cy, x, y) {
    this._materializePrimitivePath();
    this.primitivePath = null;
    this.vector.quadraticCurveTo(cx, cy, x, y);
  }
  bezierCurveTo(x1, y1, x2, y2, x, y) {
    this._materializePrimitivePath();
    this.primitivePath = null;
    this.vector.bezierCurveTo(x1, y1, x2, y2, x, y);
  }
  _arcPoints(x, y, rx, ry, rotation, start, end, ccw) {
    if (rx < 0 || ry < 0) {
      throw new RangeError("ellipse radii must be non-negative");
    }
    let sweep = end - start;
    if (!ccw) {
      if (sweep >= TAU) {
        sweep = TAU;
      } else {
        while (sweep < 0) {
          sweep += TAU;
        }
      }
    } else if (sweep <= -TAU) {
      sweep = -TAU;
    } else {
      while (sweep > 0) {
        sweep -= TAU;
      }
    }
    const M = this.vector.matrix, R = Math.max(rx, ry) * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3])), STEP = R > 0.2 ? 2 * Math.acos(VectorContextRules.clamp(1 - 0.2 / R, -1, 1)) : Math.PI / 2, N = Math.max(1, Math.min(256, Math.ceil(Math.abs(sweep) / Math.max(0.01, STEP)))), C = Math.cos(rotation), S = Math.sin(rotation), OUT = [];
    for (let i = 0; i <= N; i++) {
      const A = start + sweep * i / N;
      OUT.push([
        x + Math.cos(A) * rx * C - Math.sin(A) * ry * S,
        y + Math.cos(A) * rx * S + Math.sin(A) * ry * C
      ]);
    }
    return OUT;
  }
  arc(x, y, r, start, end, ccw = false) {
    this.ellipse(x, y, r, r, 0, start, end, ccw);
  }
  ellipse(x, y, rx, ry, rotation = 0, start = 0, end = TAU, ccw = false) {
    if (rx < 0 || ry < 0) {
      throw new RangeError("ellipse radii must be non-negative");
    }
    this._frame();
    this._materializePrimitivePath();
    const MATRIX = this.vector.matrix.slice();
    const FULL = VectorContextRules.isFullArc(start, end, ccw);
    const FAST = this.primitivePath?.type === "empty" && !this.vector.cursor && FULL && [x, y, rx, ry, rotation, start, end].every(Number.isFinite);
    this.primitivePath = FAST ? {
      type: "ellipse",
      x,
      y,
      rx,
      ry,
      rotation,
      start,
      end,
      ccw,
      matrix: MATRIX
    } : null;
    if (FAST) {
      return;
    }
    const POINTS = this._arcPoints(x, y, rx, ry, rotation, start, end, ccw);
    if (!this.vector.cursor) {
      this.vector.moveTo(...POINTS[0]);
    } else {
      this.vector.lineTo(...POINTS[0]);
    }
    for (let i = 1; i < POINTS.length; i++) {
      this.vector.lineTo(...POINTS[i]);
    }
  }
  rect(x, y, w, h) {
    this._materializePrimitivePath();
    const MATRIX = this.vector.matrix.slice();
    this.primitivePath = this.primitivePath?.type === "empty" && !this.vector.cursor ? {
      type: "rect",
      x,
      y,
      w,
      h,
      matrix: MATRIX
    } : null;
    this.vector.moveTo(x, y);
    this.vector.lineTo(x + w, y);
    this.vector.lineTo(x + w, y + h);
    this.vector.lineTo(x, y + h);
    this.vector.closePath();
  }
  roundRect(x, y, w, h, r = 0) {
    this._materializePrimitivePath();
    this.primitivePath = null;
    const RADII = Array.isArray(r) ? r : [r, r, r, r];
    const MAX = Math.min(Math.abs(w) / 2, Math.abs(h) / 2);
    const Q = RADII.map((v) => VectorContextRules.clamp(Number(v) || 0, 0, MAX));
    this.moveTo(x + Q[0], y);
    this.lineTo(x + w - Q[1], y);
    this.arc(x + w - Q[1], y + Q[1], Q[1], -Math.PI / 2, 0);
    this.lineTo(x + w, y + h - Q[2]);
    this.arc(x + w - Q[2], y + h - Q[2], Q[2], 0, Math.PI / 2);
    this.lineTo(x + Q[3], y + h);
    this.arc(x + Q[3], y + h - Q[3], Q[3], Math.PI / 2, Math.PI);
    this.lineTo(x, y + Q[0]);
    this.arc(x + Q[0], y + Q[0], Q[0], Math.PI, Math.PI * 1.5);
    this.closePath();
  }
  _temporaryPath(callback) {
    const V = this.vector, PATH = V.path, CURSOR = V.cursor, SUBPATH = V.subpath, PRIMITIVE_PATH = this.primitivePath;
    try {
      this.primitivePath = EMPTY_PRIMITIVE;
      callback();
    } finally {
      V.path = PATH;
      V.cursor = CURSOR;
      V.subpath = SUBPATH;
      this.primitivePath = PRIMITIVE_PATH;
    }
  }
  _primitiveTransform(path) {
    let local;
    if (path.type === "ellipse") {
      const COS = Math.cos(path.rotation);
      const SIN = Math.sin(path.rotation);
      local = [path.rx * COS, path.rx * SIN, -path.ry * SIN, path.ry * COS, path.x, path.y];
    } else {
      local = [path.w / 2, 0, 0, path.h / 2, path.x + path.w / 2, path.y + path.h / 2];
    }
    return VectorContextRules.composeTransform(path.matrix, local);
  }
  _submitPrimitive(matrix, color, params) {
    this.meshRenderer?.paintBoundary("primitiveBoundary");
    this.vector.drawPrimitive({ matrix, color, params });
    return true;
  }
  _tryPrimitiveFill() {
    const PATH = this.primitivePath;
    if (!PATH || PATH.type !== "ellipse" && PATH.type !== "rect") {
      return false;
    }
    if (this._fillStyle instanceof RadialGradient || this._fillStyle instanceof LinearGradient) {
      return false;
    }
    if (PATH.type === "ellipse" && (!PATH.rx || !PATH.ry)) {
      return true;
    }
    if (PATH.type === "rect" && (!PATH.w || !PATH.h)) {
      return true;
    }
    const TYPE = PATH.type === "ellipse" ? 0 : 1;
    return this._submitPrimitive(this._primitiveTransform(PATH), this._paintScratch(this._fillStyle), [
      TYPE,
      0,
      0,
      0
    ]);
  }
  _tryPrimitiveStroke(width) {
    const PATH = this.primitivePath;
    if (!PATH || this._strokeStyle instanceof RadialGradient || this._strokeStyle instanceof LinearGradient) {
      return false;
    }
    if (PATH.type === "ellipse") {
      if (!PATH.rx || !PATH.ry) {
        return false;
      }
      return this._submitPrimitive(this._primitiveTransform(PATH), this._paintScratch(this._strokeStyle), [
        0,
        1,
        width,
        0
      ]);
    }
    if (PATH.type === "rect") {
      if (!PATH.w || !PATH.h) {
        return false;
      }
      const MATRIX = this._primitiveTransform(PATH);
      const SCALE_X = Math.hypot(MATRIX[0], MATRIX[1]);
      const SCALE_Y = Math.hypot(MATRIX[2], MATRIX[3]);
      const DOT = MATRIX[0] * MATRIX[2] + MATRIX[1] * MATRIX[3];
      if (Math.abs(DOT) > 1e-6 * SCALE_X * SCALE_Y) {
        return false;
      }
      if (this._lineJoin === "miter") {
        if (this._miterLimit < Math.SQRT2) {
          return false;
        }
      } else if (this._lineJoin !== "round") {
        return false;
      }
      return this._submitPrimitive(MATRIX, this._paintScratch(this._strokeStyle), [
        1,
        1,
        width,
        this._lineJoin === "miter" ? 1 : 0
      ]);
    }
    if (PATH.type === "line" && PATH.end) {
      const DX = PATH.end[0] - PATH.start[0];
      const DY = PATH.end[1] - PATH.start[1];
      const LENGTH = Math.hypot(DX, DY);
      if (!LENGTH) {
        return false;
      }
      const CAP = this._lineCap === "butt" ? 0 : this._lineCap === "square" ? 1 : 2;
      const UNIT_X = DX / LENGTH;
      const UNIT_Y = DY / LENGTH;
      const PAD = CAP === 0 ? 0 : width / 2;
      const HALF_LENGTH = LENGTH / 2 + PAD;
      const MATRIX = [
        UNIT_X * HALF_LENGTH,
        UNIT_Y * HALF_LENGTH,
        -UNIT_Y * width / 2,
        UNIT_X * width / 2,
        (PATH.start[0] + PATH.end[0]) / 2,
        (PATH.start[1] + PATH.end[1]) / 2
      ];
      return this._submitPrimitive(MATRIX, this._paintScratch(this._strokeStyle), [2, 1, width, CAP]);
    }
    return false;
  }
  fill(rule = "nonzero") {
    this._frame();
    if ((rule === "nonzero" || rule === "evenodd") && this._tryPrimitiveFill()) {
      return;
    }
    this._materializePrimitivePath();
    this.meshRenderer?.paintBoundary("vectorBoundary");
    if (this._fillStyle instanceof RadialGradient) {
      this.vector.fillRadialGradient({
        ...this._gradientPaint(this._fillStyle),
        rule
      });
    } else if (this._fillStyle instanceof LinearGradient) {
      this.vector.fillLinearGradient({
        ...this._gradientPaint(this._fillStyle),
        rule
      });
    } else {
      this.vector.fill(this._paintScratch(this._fillStyle), rule);
    }
  }
  fillRect(x, y, w, h) {
    this._frame();
    this._temporaryPath(() => {
      this.vector.beginPath();
      this.rect(x, y, w, h);
      this.fill();
    });
  }
  stroke() {
    this._frame();
    if (!(this._lineWidth > 0)) {
      return;
    }
    const M = this.vector.matrix, WIDTH = this._lineWidth * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3])), GRADIENT = this._strokeStyle instanceof RadialGradient || this._strokeStyle instanceof LinearGradient ? this._gradientPaint(this._strokeStyle) : null, PAINT = GRADIENT ? GRADIENT.color : this._paintScratch(this._strokeStyle), STYLE = this._strokeStyleRecord ??= { lineCap: "butt", lineJoin: "miter", miterLimit: 10 }, DASH = this._lineDash;
    STYLE.lineCap = this._lineCap;
    STYLE.lineJoin = this._lineJoin;
    STYLE.miterLimit = this._miterLimit;
    let period = 0;
    for (let i = 0; i < DASH.length; i++) {
      period += DASH[i];
    }
    const PERIOD = period;
    if ((!DASH.length || !PERIOD) && !GRADIENT && this._tryPrimitiveStroke(WIDTH)) {
      return;
    }
    this._materializePrimitivePath();
    this.meshRenderer?.paintBoundary("vectorBoundary");
    if (!DASH.length || !PERIOD) {
      this.vector.stroke(PAINT, WIDTH, STYLE, GRADIENT);
      return;
    }
    const V = this.vector, ORIGINAL = V.path, MATRIX = V.matrix.slice();
    V.beginPath();
    V.setTransform(...IDENTITY4);
    let phase = (this._lineDashOffset % PERIOD + PERIOD) % PERIOD;
    let index = 0;
    while (phase >= DASH[index] && DASH[index] > 0) {
      phase -= DASH[index];
      index = (index + 1) % DASH.length;
    }
    let remaining = DASH[index] - phase;
    for (const PATH of ORIGINAL) {
      for (let i = 1; i < PATH.length; i++) {
        const A = PATH[i - 1], B = PATH[i], LENGTH = Math.hypot(B.x - A.x, B.y - A.y);
        let at = 0;
        while (at < LENGTH - 1e-7) {
          if (remaining <= 1e-7) {
            index = (index + 1) % DASH.length;
            remaining = DASH[index];
            continue;
          }
          const STOP = Math.min(LENGTH, at + remaining);
          if (index % 2 === 0) {
            V.moveTo(A.x + (B.x - A.x) * at / LENGTH, A.y + (B.y - A.y) * at / LENGTH);
            V.lineTo(A.x + (B.x - A.x) * STOP / LENGTH, A.y + (B.y - A.y) * STOP / LENGTH);
          }
          remaining -= STOP - at;
          at = STOP;
        }
      }
    }
    V.stroke(PAINT, WIDTH, STYLE, GRADIENT);
    V.matrix = MATRIX;
    V.path = ORIGINAL;
    V.cursor = ORIGINAL.at(-1)?.at(-1) ?? null;
    V.subpath = ORIGINAL[0]?.[0] ?? null;
  }
  strokeRect(x, y, w, h) {
    this._frame();
    this._temporaryPath(() => {
      this.vector.beginPath();
      this.rect(x, y, w, h);
      this.stroke();
    });
  }
  setLineDash(values) {
    if (!Array.isArray(values) || values.some((v) => !Number.isFinite(v) || v < 0)) {
      throw new TypeError("dash must contain non-negative finite values");
    }
    if (values.length % 2) {
      values = values.concat(values);
    }
    this._lineDash = values.slice();
  }
  getLineDash() {
    return this._lineDash.slice();
  }
  clip(rule = "nonzero") {
    this._frame();
    this._materializePrimitivePath();
    this.meshRenderer?.flush("clipBoundary");
    if (this.vector.path.filter((p) => p.length >= 3).length > 1) {
      throw new RangeError("clip supports one contour per clip call");
    }
    this.vector.clip(rule);
  }
  createClipPath(points, { rule = "nonzero" } = {}) {
    return this.vector.createClipPath(points, {
      rule
    });
  }
  clipPath(handle, { transform = null } = {}) {
    this._frame();
    this.meshRenderer?.flush("stencilChange");
    this.vector.flush();
    this.vector.clipPath(handle, {
      transform
    });
  }
  deleteClipPath(handle) {
    return this.vector.deleteClipPath(handle);
  }
  clipRect(x, y, w, h) {
    this._frame();
    this.meshRenderer?.flush("clipBoundary");
    this.vector.clipRect(x, y, w, h);
  }
  fillTriangleFan(points, paint = this._fillStyle) {
    this._frame();
    this.meshRenderer?.paintBoundary("vectorBoundary");
    if (points.length < 3) {
      return;
    }
    this.vector.triangleFan(points, this._paint(paint));
  }
  beginGroup(opacity = 1, bounds = null) {
    this._frame();
    if (opacity !== 1) {
      this.meshRenderer?.flush("groupBoundary");
    }
    this.vector.beginGroup(opacity, bounds);
  }
  endGroup() {
    if (!this.vector.groups.at(-1)?.direct) {
      this.meshRenderer?.flush("groupBoundary");
    }
    this.vector.endGroup();
  }
  withGroupOpacity(opacity, callback, bounds = null) {
    this._frame();
    const PREVIOUS = this._globalAlpha;
    this.beginGroup(opacity, bounds);
    this._globalAlpha = 1;
    try {
      return callback();
    } finally {
      try {
        this.endGroup();
      } finally {
        this._globalAlpha = PREVIOUS;
      }
    }
  }
  groupBounds(x, y, radius) {
    const M = this.vector.matrix, P = VectorContextRules.transformed(M, x, y), R = radius * Math.max(Math.hypot(M[0], M[1]), Math.hypot(M[2], M[3]));
    return {
      x: P.x - R,
      y: P.y - R,
      width: R * 2,
      height: R * 2
    };
  }
  withColor(color, callback) {
    const PREVIOUS = this.forceColor;
    this.forceColor = VectorContextRules.normalizeColor(color);
    try {
      return callback();
    } finally {
      this.forceColor = PREVIOUS;
    }
  }
  withSilhouette(color, width, paint, radius = 128) {
    const ALPHA = this._globalAlpha, BOUNDS = this.groupBounds(0, 0, radius + width);
    return this.withGroupOpacity(
      ALPHA,
      () => {
        this.withColor(color, () => {
          for (let i = 0; i < 8; i++) {
            this.save();
            const A = i * TAU / 8;
            this.translate(Math.cos(A) * width, Math.sin(A) * width);
            try {
              paint();
            } finally {
              this.restore();
            }
          }
          paint();
        });
        paint();
      },
      BOUNDS
    );
  }
  _fontSize() {
    const M = this._font.match(/(?:^|\s)(\d+(?:\.\d+)?)px(?:\s|\/|$)/);
    return M ? Number(M[1]) : 10;
  }
  _align() {
    if (this._textAlign === "center") {
      return "center";
    }
    if (this._textAlign === "right" || this._textAlign === "end" && this._direction !== "rtl" || this._textAlign === "start" && this._direction === "rtl") {
      return "right";
    }
    return "left";
  }
  measureText(text) {
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    return this.glyphAtlas.measureText(String(text), {
      fontSize: this._fontSize(),
      align: this._align()
    });
  }
  fillText(text, x, y, maxWidth) {
    this._frame();
    this.meshRenderer?.paintBoundary("vectorBoundary");
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    const COLOR = this._paint(this._fillStyle), FONT_SIZE = this._fontSize(), ALIGN = this._align(), BASELINE = this._textBaseline, MEASURED = this.glyphAtlas.measureText(String(text), {
      fontSize: FONT_SIZE
    }).width, SCALE = maxWidth && Number.isFinite(maxWidth) ? Math.min(1, maxWidth / (MEASURED || 1)) : 1;
    if (SCALE !== 1) {
      this.vector.save();
      this.vector.translate(x, y);
      this.vector.scale(SCALE, 1);
      this.vector.translate(-x, -y);
    }
    try {
      return this.vector.fillText(String(text), x, y, {
        fontSize: FONT_SIZE,
        align: ALIGN,
        baseline: BASELINE,
        color: COLOR
      });
    } finally {
      if (SCALE !== 1) {
        this.vector.restore();
      }
    }
  }
  strokeText(text, x, y, maxWidth) {
    this._frame();
    this.meshRenderer?.paintBoundary("vectorBoundary");
    if (!this.glyphAtlas) {
      throw new Error(
        "GlyphAtlas is not configured: pass glyphAtlas to new VectorContext(device, { glyphAtlas }) before using text APIs (see the rendering README GlyphAtlas section)"
      );
    }
    const SCALE = maxWidth && Number.isFinite(maxWidth) ? Math.min(
      1,
      maxWidth / (this.glyphAtlas.measureText(String(text), {
        fontSize: this._fontSize()
      }).width || 1)
    ) : 1;
    this.vector.save();
    try {
      if (SCALE !== 1) {
        this.vector.translate(x, y);
        this.vector.scale(SCALE, 1);
        this.vector.translate(-x, -y);
      }
      return this.vector.strokeText(String(text), x, y, {
        fontSize: this._fontSize(),
        align: this._align(),
        baseline: this._textBaseline,
        color: this._paint(this._strokeStyle),
        lineWidth: this._lineWidth
      });
    } finally {
      this.vector.restore();
    }
  }
  createLinearGradient(x0, y0, x1, y1) {
    return new LinearGradient(this.vector.matrix, x0, y0, x1, y1);
  }
  createRadialGradient(x0, y0, r0, x1, y1, r1) {
    return new RadialGradient(this.vector.matrix, x0, y0, r0, x1, y1, r1);
  }
  /** Retains caller-authored local-space triangles once; caller explicitly releases the handle. */
  createMesh(data) {
    return this.acquireMeshRenderer().createMesh(data);
  }
  /** The retained-mesh renderer this context shares with the vector assets and atlases built on it. */
  acquireMeshRenderer() {
    if (this.state !== "ready" || this.device.state !== "ready") {
      throw new Error("VectorContext is not ready");
    }
    this.meshRenderer ??= new MeshRenderer(this.device, {
      ...this.meshOptions,
      safeAlphaRunBatching: this.safeAlphaRunBatching
    });
    this.vector.beforeSubmit = () => this.meshRenderer.ordered?.flush("vectorBoundary");
    this.vector.submitTriangles = (vertices, count, state) => this.meshRenderer.drawOrderedTriangles(vertices, count, state);
    this.vector.beforeStencilChange = () => this.meshRenderer.flush("stencilChange");
    return this.meshRenderer;
  }
  /** Scope a caller-owned albedo/normal/ORM atlas to native colored meshes only. */
  withMeshDetail(detail, draw) {
    this._frame();
    const MESH = this.acquireMeshRenderer();
    if (!detail || detail === MESH.meshDetail) {
      return draw();
    }
    const PREVIOUS = MESH.meshDetail;
    MESH.flush("meshDetailBoundary");
    MESH.meshDetail = detail;
    try {
      return draw();
    } finally {
      MESH.flush("meshDetailBoundary");
      MESH.meshDetail = PREVIOUS;
    }
  }
  /** Registers cleanup that `dispose()` runs, newest first, before it disposes the renderers it owns. */
  onDispose(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("onDispose requires a function");
    }
    this.disposers.push(callback);
  }
  /**
   * Atlas rectangles (sprites, baked vector runs, posed parts) on the current transform and clip; they join the
   * vector stream, so they share a draw with the shapes and text around them. See VectorRenderer.drawQuads.
   */
  drawQuads(options) {
    this._frame();
    if (this.meshRenderer?.ordered?.indexCount > 0 && options?.pose == null && !this.vector.clips.length && !this.vector.activeTarget) {
      if (this.vector.count) {
        this.vector.flush();
      }
      const MATRIX = VectorContextRules.composeAffineInto(
        this.vector.matrix,
        options.matrix ?? IDENTITY4,
        this._quadMatrix ??= []
      ), QUADS = this._orderedQuads ??= {}, STATE = this._orderedQuadState ??= {};
      QUADS.layer = options.layer;
      QUADS.uvRects = options.uvRects;
      QUADS.localRects = options.localRects;
      QUADS.matrix = options.matrix;
      QUADS.color = options.color;
      QUADS.alpha = options.alpha;
      QUADS.filter = options.filter;
      QUADS.parts = options.parts;
      QUADS.pose = options.pose;
      QUADS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
      QUADS.forceColor = options.forceColor;
      QUADS.whiteFlash = options.whiteFlash;
      QUADS.depth = this.depth;
      STATE.projection = this.vector.projection;
      STATE.clips = this.vector.clips;
      STATE.stencilRef = this.vector.stencilDepth || null;
      STATE.depth = this.depth;
      STATE.depthTest = this.depthTest;
      STATE.depthWrite = this.depthWrite;
      STATE.depthFunc = this.depthFunc;
      STATE.blend = this.vector.blend;
      try {
        this.meshRenderer.drawOrderedQuads(QUADS, STATE, MATRIX);
      } finally {
        QUADS.uvRects = QUADS.localRects = QUADS.matrix = QUADS.color = QUADS.parts = QUADS.pose = null;
        STATE.clips = null;
      }
    } else {
      this.meshRenderer?.flush("quadBoundary");
      this.vector.drawQuads(options);
    }
  }
  /**
   * Draws a texture atlas region like Canvas `drawImage(image, x, y, width, height)`: top-left anchored on the
   * current transform, in the same stream draw as the surrounding paint. `source` (`[x, y, width, height]` region
   * pixels) selects part of the region. Uses `globalAlpha`, white flash and `forceColor` like other paint.
   */
  drawRegion(region, x, y, width = region?.width, height = region?.height, { source = null } = {}) {
    if (!region?.atlas?.regions?.has(region) || region.atlas !== this.device.textureAtlas) {
      throw new TypeError("A live region of the device texture atlas is required");
    }
    const SX = source ? source[0] : 0, SY = source ? source[1] : 0, SW = source ? source[2] : region.width, SH = source ? source[3] : region.height;
    VectorContextRules.finite(x, "drawRegion value");
    VectorContextRules.finite(y, "drawRegion value");
    VectorContextRules.finite(width, "drawRegion value");
    VectorContextRules.finite(height, "drawRegion value");
    VectorContextRules.finite(SX, "drawRegion value");
    VectorContextRules.finite(SY, "drawRegion value");
    VectorContextRules.finite(SW, "drawRegion value");
    VectorContextRules.finite(SH, "drawRegion value");
    if (SX < 0 || SY < 0 || SW <= 0 || SH <= 0 || SX + SW > region.width || SY + SH > region.height) {
      throw new RangeError("source must lie inside the region");
    }
    const ATLAS = region.atlas, UV = this._regionUv ??= new Float32Array(4), LOCAL = this._regionLocal ??= new Float32Array(4);
    UV[0] = (region.x + SX) / ATLAS.width;
    UV[1] = (region.y + SY) / ATLAS.height;
    UV[2] = SW / ATLAS.width;
    UV[3] = SH / ATLAS.height;
    LOCAL[0] = x;
    LOCAL[1] = y;
    LOCAL[2] = width;
    LOCAL[3] = height;
    this.drawQuads({
      layer: region.layer,
      filter: region.filter,
      uvRects: UV,
      localRects: LOCAL,
      color: this.forceColor === null ? WHITE3 : VectorContextRules.normalizeColor(this.forceColor),
      forceColor: this.forceColor !== null,
      alpha: this._globalAlpha,
      whiteFlash: this._filter === "brightness(0) invert(1)"
    });
  }
  deleteMesh(mesh) {
    return this.meshRenderer?.deleteMesh(mesh) ?? false;
  }
  /** Local transform composes with current Canvas-style transform; all paint state is captured by value. */
  drawMesh(mesh, { transform = null, morph = [0, 0], parts = null } = {}) {
    this._frame();
    if (!this.meshRenderer) {
      throw new TypeError("createMesh required");
    }
    this.vector.flush();
    let matrix = this.vector.matrix;
    if (transform) {
      if (transform.length !== 6 || Array.from(transform).some((n) => !Number.isFinite(n))) {
        throw new TypeError("Six finite transform values required");
      }
      matrix = VectorContextRules.composeAffine(matrix, transform);
    }
    this.meshRenderer.drawMesh(mesh, {
      matrix,
      projection: this.vector.projection,
      clips: this.vector.clips,
      morph,
      parts,
      color: this.forceColor ?? [1, 1, 1, 1],
      forceColor: this.forceColor !== null,
      alpha: this._globalAlpha,
      whiteFlash: this._filter === "brightness(0) invert(1)",
      stencilRef: this.vector.stencilDepth || null,
      depth: this.depth,
      depthTest: this.depthTest,
      depthWrite: this.depthWrite,
      depthFunc: this.depthFunc
    });
  }
  /** Draw a retained mesh silhouette and body in one ordered instance batch. */
  drawMeshSilhouette(mesh, {
    transform = null,
    morph = [0, 0],
    parts = null,
    color = "black",
    width,
    radius = 128,
    outlineScale = null
  } = {}) {
    this._frame();
    if (!this.meshRenderer) {
      throw new TypeError("createMesh required");
    }
    return this._silhouette(
      { transform, color, width, radius, outlineScale },
      (instances) => this.meshRenderer.drawMeshInstances(mesh, {
        ...instances,
        morph,
        parts,
        color: this.forceColor ?? WHITE3,
        forceColor: this.forceColor !== null,
        alpha: this._globalAlpha,
        whiteFlash: this._filter === "brightness(0) invert(1)",
        clips: this.vector.clips,
        stencilRef: this.vector.stencilDepth || null,
        depth: this.depth,
        depthTest: this.depthTest,
        depthWrite: this.depthWrite,
        depthFunc: this.depthFunc
      })
    );
  }
  /**
   * Draw a vector actor's silhouette and body in one ordered instance batch, like drawMeshSilhouette. `matrix` is
   * the actor's local matrix; the other options are drawVectorActor's (no world mode).
   */
  drawVectorActorSilhouette(actor, { matrix = null, color = "black", width, radius = 128, outlineScale = null, ...options } = {}) {
    this._frame();
    if (typeof actor?.draw !== "function") {
      throw new TypeError("A vector actor is required");
    }
    if (options.viewProjection !== void 0 || options.worldMatrix !== void 0) {
      throw new TypeError("Actor silhouettes are 2D only");
    }
    return this._silhouette({ transform: matrix, color, width, radius, outlineScale }, (instances) => {
      const PARAMS = this._actorParams(options);
      PARAMS.projection = instances.projection;
      PARAMS.instances = instances;
      try {
        actor.draw(PARAMS);
      } finally {
        this._releaseActorParams(PARAMS);
      }
    });
  }
  /** Silhouette instance transforms for the current context transform; `submit` appends them as one draw. */
  _silhouette({ transform, color, width, radius, outlineScale }, submit) {
    VectorContextRules.finite(width, "silhouette width");
    VectorContextRules.finite(radius, "silhouette radius");
    if (width < 0 || radius < 0) {
      throw new RangeError("silhouette dimensions must be non-negative");
    }
    if (outlineScale !== null) {
      VectorContextRules.finite(outlineScale, "silhouette outlineScale");
      if (outlineScale < 1) {
        throw new RangeError("silhouette outlineScale must be at least one");
      }
    }
    let outline;
    if (typeof color === "string" && color[0] === "#") {
      outline = this._silhouetteColorCache.get(color);
      if (!outline) {
        outline = VectorContextRules.normalizeColor(color);
        if (this._silhouetteColorCache.size === 16) {
          this._silhouetteColorCache.delete(this._silhouetteColorCache.keys().next().value);
        }
        this._silhouetteColorCache.set(color, outline);
      }
    } else {
      outline = VectorContextRules.normalizeColor(color);
    }
    const OUTLINE_INSTANCES = outlineScale === null ? 9 : 1, COUNT = OUTLINE_INSTANCES + 1, MATRICES = outlineScale === null ? this._silhouetteMatrices : this._scaledSilhouetteMatrices;
    const BOUNDS = this.groupBounds(0, 0, Math.max(radius + width, radius * (outlineScale ?? 1)));
    return this.withGroupOpacity(
      this._globalAlpha,
      () => {
        this.vector.flush();
        const SOURCE = this.vector.matrix, A = SOURCE[0], B = SOURCE[1], C = SOURCE[2], D = SOURCE[3], E = SOURCE[4], F = SOURCE[5];
        let ta = 1;
        let tb = 0;
        let tc = 0;
        let td = 1;
        let te = 0;
        let tf = 0;
        if (transform) {
          if (transform.length !== 6 || Array.from(transform).some((n) => !Number.isFinite(n))) {
            throw new TypeError("Six finite transform values required");
          }
          [ta, tb, tc, td, te, tf] = transform;
        }
        for (let i = 0; i < COUNT; i++) {
          const OUTLINE_PASS = i < OUTLINE_INSTANCES, OFFSET = outlineScale === null && OUTLINE_PASS && i < 8, DIRECTION = OFFSET ? SILHOUETTE_OFFSETS[i] : null, DX = DIRECTION ? DIRECTION[0] * width : 0, DY = DIRECTION ? DIRECTION[1] * width : 0, SCALE = outlineScale !== null && i === 0 ? outlineScale : 1, AT = i * 6;
          const E_OFFSET = E + A * DX + C * DY, F_OFFSET = F + B * DX + D * DY;
          MATRICES[AT] = (A * ta + C * tb) * SCALE;
          MATRICES[AT + 1] = (B * ta + D * tb) * SCALE;
          MATRICES[AT + 2] = (A * tc + C * td) * SCALE;
          MATRICES[AT + 3] = (B * tc + D * td) * SCALE;
          MATRICES[AT + 4] = A * te + C * tf + E_OFFSET;
          MATRICES[AT + 5] = B * te + D * tf + F_OFFSET;
        }
        submit({
          matrices: MATRICES,
          count: COUNT,
          projection: this.vector.projection,
          prefixColor: outline,
          prefixCount: OUTLINE_INSTANCES,
          forceColorPrefixCount: OUTLINE_INSTANCES
        });
      },
      BOUNDS
    );
  }
  /**
   * Actor draw parameters from the context state: paint state applies and the caller's alpha multiplies. Fills and
   * returns one reused record (the actor reads it before returning); `_releaseActorParams` drops its references.
   */
  _actorParams(options) {
    const FORCED = options.forceColor ?? this.forceColor !== null;
    const PARAMS = this._actorParamsRecord ??= {};
    PARAMS.clips = Object.hasOwn(options, "clips") ? options.clips : this.vector.clips;
    PARAMS.stencilRef = Object.hasOwn(options, "stencilRef") ? options.stencilRef : this.vector.stencilDepth || null;
    PARAMS.depth = Object.hasOwn(options, "depth") ? options.depth : this.depth;
    PARAMS.depthTest = Object.hasOwn(options, "depthTest") ? options.depthTest : this.depthTest;
    PARAMS.depthWrite = Object.hasOwn(options, "depthWrite") ? options.depthWrite : this.depthWrite;
    PARAMS.depthFunc = Object.hasOwn(options, "depthFunc") ? options.depthFunc : this.depthFunc;
    PARAMS.projection = options.projection;
    PARAMS.viewProjection = options.viewProjection;
    PARAMS.worldMatrix = options.worldMatrix;
    PARAMS.matrix = options.matrix;
    PARAMS.paintRegions = options.paintRegions;
    PARAMS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
    PARAMS.strokeViewport = options.strokeViewport;
    PARAMS.excludeParts = options.excludeParts;
    PARAMS.instances = options.instances;
    PARAMS.outlineExpression = options.outlineExpression;
    PARAMS.alpha = (options.alpha ?? 1) * this._globalAlpha;
    PARAMS.forceColor = FORCED;
    PARAMS.color = options.color ?? (this.forceColor && FORCED ? this.forceColor : WHITE3);
    PARAMS.whiteFlash = options.whiteFlash ?? this._filter === "brightness(0) invert(1)";
    return PARAMS;
  }
  _releaseActorParams(params) {
    params.clips = params.projection = params.viewProjection = params.worldMatrix = params.matrix = void 0;
    params.paintRegions = params.excludeParts = params.instances = params.color = params.strokeViewport = void 0;
  }
  /** Submit a vector actor after earlier paint, without flushing a compatible mesh run. */
  drawVectorActor(actor, options = EMPTY_OPTIONS3) {
    this._frame();
    if (typeof actor?.draw !== "function") {
      throw new TypeError("A vector actor is required");
    }
    this.vector.flush();
    const WORLD_MODE = options.viewProjection !== void 0 || options.worldMatrix !== void 0, PARAMS = this._actorParams(options);
    if (!WORLD_MODE) {
      const MATRIX = this._actorMatrix ??= [1, 0, 0, 1, 0, 0];
      PARAMS.projection = this.vector.projection;
      if (options.matrix) {
        VectorContextRules.finiteValues(options.matrix, 6, "Six finite matrix values required");
        VectorContextRules.composeAffineInto(this.vector.matrix, options.matrix, MATRIX);
      } else {
        for (let i = 0; i < 6; i++) {
          MATRIX[i] = this.vector.matrix[i];
        }
      }
      PARAMS.matrix = MATRIX;
    }
    try {
      actor.draw(PARAMS);
    } finally {
      this._releaseActorParams(PARAMS);
    }
  }
  /** Evaluates every prepared actor pose now, before the actors are submitted. */
  preparePoses() {
    this.meshRenderer?.preparePoses();
  }
  flush(reason = "explicit") {
    this._frame();
    if (this.meshRenderer?.ordered) {
      this.vector.flush();
      this.meshRenderer.flush(reason);
    } else {
      this.meshRenderer?.flush(reason);
      this.vector.flush();
    }
  }
  createStaticMesh(vertices, { strideFloats = 6 } = {}) {
    if (this.state !== "ready" || this.device.state !== "ready") {
      throw new Error("VectorContext is not ready");
    }
    if (!(vertices instanceof Float32Array) || !Number.isSafeInteger(strideFloats) || strideFloats < 2 || vertices.length % strideFloats) {
      throw new TypeError("mesh requires Float32Array and a matching strideFloats");
    }
    const BUFFER = this.device.createVertexBuffer({
      capacityBytes: vertices.byteLength
    });
    this.device.uploadVertices(BUFFER, vertices);
    const MESH = {
      context: this,
      buffer: BUFFER,
      vertices,
      count: vertices.length / strideFloats,
      strideFloats
    };
    this.staticMeshes.add(MESH);
    return MESH;
  }
  deleteStaticMesh(mesh) {
    if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh)) {
      return false;
    }
    this.device.deleteVertexBuffer(mesh.buffer);
    this.staticMeshes.delete(mesh);
    return true;
  }
  deferDeleteStaticMesh(mesh) {
    if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh) || this.deferredMeshes.includes(mesh)) {
      return false;
    }
    this.deferredMeshes.push(mesh);
    return true;
  }
  drawStaticMesh(mesh, { pipeline, projection, uniforms = {}, textures = [], blend = "source-over", depth = null } = {}) {
    this._frame();
    if (!mesh || mesh.context !== this || !this.staticMeshes.has(mesh) || !pipeline) {
      throw new TypeError("mesh owned by this context and caller pipeline are required");
    }
    this.flush("staticMeshBoundary");
    const VALUES = {
      ...uniforms
    };
    if (projection) {
      VALUES.u_projection = projection;
    }
    this.device.draw({
      pipeline,
      buffer: mesh.buffer,
      count: mesh.count,
      uniforms: VALUES,
      textures,
      blend,
      depth,
      stencil: this.vector.stencilDepth ? {
        func: "equal",
        ref: this.vector.stencilDepth,
        mask: 255,
        writeMask: 0,
        pass: "keep"
      } : false
    });
  }
  stats() {
    return {
      backend: "webgl2",
      available: this.device.state === "ready",
      contextLost: this.device.state === "lost",
      failure: this.device.failure ?? null,
      frame: this.frame,
      ...this.frameStats,
      mesh: this.meshRenderer?.stats() ?? null,
      stagingBytes: this.vector.vertices.byteLength,
      gpuBufferBytes: this.device.stats.gpuBufferBytes ?? 0,
      gpuRenderTargetBytes: this.device.stats.gpuRenderTargetBytes ?? 0,
      textureCount: this.device.stats.textureCount ?? 0,
      activeGradientTextureCount: this.gradientTextures.size,
      retainedGradientRampCount: this.rampCache.size,
      renderTargetCount: this.device.stats.renderTargetCount ?? 0,
      bufferAllocations: this.device.stats.bufferAllocations ?? 0,
      totals: {
        ...this.total
      }
    };
  }
  dispose() {
    if (this.state === "disposed") {
      return;
    }
    this.vector.count = 0;
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    for (const CALLBACK of this.disposers.splice(0).reverse()) {
      CALLBACK();
    }
    this.meshRenderer?.dispose();
    for (const MESH of this.staticMeshes) {
      this.device.deleteVertexBuffer(MESH.buffer);
    }
    this._releaseGradientTextures();
    this.staticMeshes.clear();
    this.deferredMeshes.length = 0;
    this.vector.dispose();
    this.active = false;
    this.state = "disposed";
  }
};
var PrimitivePainter = class {
  constructor(target, { point = null, alphaMultiplier = 1 } = {}) {
    if (!target?.fillTriangleFan && !(target?.beginPath && target?.fill)) {
      throw new TypeError("VectorContext or native Canvas2D context is required");
    }
    this.context = target;
    this.pointTransform = point;
    this.alphaMultiplier = alphaMultiplier;
  }
  point(x, y) {
    const RESULT = this.pointTransform ? this.pointTransform(x, y) : [x, y];
    return Array.isArray(RESULT) ? RESULT : [RESULT.x, RESULT.y];
  }
  _paint(points, paint) {
    if (points.length < 3) {
      return;
    }
    const CTX = this.context, OLD_ALPHA = CTX.globalAlpha ?? 1, MUL = typeof this.alphaMultiplier === "function" ? this.alphaMultiplier() : this.alphaMultiplier;
    CTX.globalAlpha = OLD_ALPHA * CLAMP_ALPHA(MUL, "PrimitivePainter alphaMultiplier");
    try {
      if (typeof CTX.fillTriangleFan === "function") {
        CTX.fillTriangleFan(
          points.map((p) => this.point(p[0], p[1])),
          paint
        );
        return;
      }
      const RGBA = VectorContextRules.normalizeColor(paint);
      CTX.fillStyle = `rgba(${Math.min(255, Math.round(RGBA[0] * 255))},${Math.min(255, Math.round(RGBA[1] * 255))},${Math.min(255, Math.round(RGBA[2] * 255))},${RGBA[3]})`;
      CTX.beginPath();
      const A = this.point(points[0][0], points[0][1]);
      for (let i = 1; i < points.length - 1; i++) {
        const B = this.point(points[i][0], points[i][1]), C = this.point(points[i + 1][0], points[i + 1][1]);
        CTX.moveTo(A[0], A[1]);
        CTX.lineTo(B[0], B[1]);
        CTX.lineTo(C[0], C[1]);
        CTX.closePath();
      }
      CTX.fill();
    } finally {
      CTX.globalAlpha = OLD_ALPHA;
    }
  }
  poly(points, paint) {
    this._paint(points, paint);
  }
  tri(x1, y1, x2, y2, x3, y3, paint) {
    this.poly(
      [
        [x1, y1],
        [x2, y2],
        [x3, y3]
      ],
      paint
    );
  }
  quad(x1, y1, x2, y2, x3, y3, x4, y4, paint) {
    this.poly(
      [
        [x1, y1],
        [x2, y2],
        [x3, y3],
        [x4, y4]
      ],
      paint
    );
  }
  regularPolygon(x, y, radius, paint, sides = 10, rotation = 0) {
    if (sides < 3 || radius <= 0) {
      return;
    }
    this.poly(
      VectorContextRules.unitDirections(sides, rotation).map((p) => [x + p[0] * radius, y + p[1] * radius]),
      paint
    );
  }
  ellipse(x, y, radiusX, radiusY, paint, segments = 24, rotation = 0) {
    if (segments < 3 || radiusX <= 0 || radiusY <= 0) {
      return;
    }
    const COS = Math.cos(rotation), SIN = Math.sin(rotation);
    this.poly(
      VectorContextRules.unitDirections(segments, 0).map((p) => {
        const PX = p[0] * radiusX, PY = p[1] * radiusY;
        return [x + PX * COS - PY * SIN, y + PX * SIN + PY * COS];
      }),
      paint
    );
  }
  box(centerX, centerY, width, height, paint, angle = 0) {
    const HALF_W = width / 2, HALF_H = height / 2, COS = Math.cos(angle), SIN = Math.sin(angle), CORNER = (dx, dy) => [centerX + dx * COS - dy * SIN, centerY + dx * SIN + dy * COS];
    this.poly(
      [CORNER(-HALF_W, -HALF_H), CORNER(HALF_W, -HALF_H), CORNER(HALF_W, HALF_H), CORNER(-HALF_W, HALF_H)],
      paint
    );
  }
  circle(x, y, radius, paint, segments = 10) {
    this.regularPolygon(x, y, radius, paint, segments, 0);
  }
  hex(x, y, radius, paint) {
    this.regularPolygon(x, y, radius, paint, 6, Math.PI / 6);
  }
  line(x0, y0, x1, y1, width, paint) {
    const DX = x1 - x0, DY = y1 - y0, LENGTH = Math.hypot(DX, DY) || 1, NX = -DY / LENGTH * width / 2, NY = DX / LENGTH * width / 2;
    this.quad(x0 + NX, y0 + NY, x1 + NX, y1 + NY, x1 - NX, y1 - NY, x0 - NX, y0 - NY, paint);
  }
  fan(points, paint) {
    this.poly(points, paint);
  }
};
var PRIMITIVE_DIRECTIONS = /* @__PURE__ */ new Map();

// modules/rendering/mesh-builder.js
var MeshBuilderRules = class {
  static isIndexMap(map, vertexCount) {
    return map !== null && typeof map === "object" && !Array.isArray(map) && Object.entries(map).every(
      ([name, indices]) => INDEX_NAME.test(name) && indices instanceof Uint16Array && indices.length % 3 === 0 && indices.every((index) => index < vertexCount)
    );
  }
  static baseIndices(geometry) {
    return geometry.indices ?? Uint16Array.from(
      {
        length: geometry.vertices.length / 11
      },
      (_, index) => index
    );
  }
};
var INDEX_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
var MeshBuilder = class _MeshBuilder {
  constructor({ maxVertices = 262144 } = {}) {
    if (!Number.isSafeInteger(maxVertices) || maxVertices < 3) {
      throw new RangeError("maxVertices must be >= 3");
    }
    this.maxVertices = maxVertices;
    this.globalAlpha = 1;
    this.vertices = [];
  }
  fillTriangleFan(points, paint) {
    if (!points || points.length < 3) {
      return;
    }
    const COLOR = NORMALIZE_COLOR(paint);
    COLOR[3] *= CLAMP_ALPHA(this.globalAlpha, "MeshBuilder globalAlpha");
    if (this.vertices.length / 6 + (points.length - 2) * 3 > this.maxVertices) {
      throw new RangeError("MeshBuilder vertex capacity exceeded");
    }
    for (const P of points) {
      if (!P || !Number.isFinite(P[0]) || !Number.isFinite(P[1])) {
        throw new TypeError("Finite mesh points required");
      }
    }
    for (let i = 2; i < points.length; i++) {
      for (const P of [points[0], points[i - 1], points[i]]) {
        this.vertices.push(P[0], P[1], ...COLOR);
      }
    }
  }
  /** Each target is the same authored triangle/color sequence with different positions, not a sampled time cache. */
  build({ morphs = [] } = {}) {
    if (!Array.isArray(morphs) || morphs.length > 2 || morphs.some((m) => !(m instanceof _MeshBuilder))) {
      throw new TypeError("At most two MeshBuilder morph targets required");
    }
    const BASE = this.vertices, COUNT = BASE.length / 6;
    for (const TARGET of morphs) {
      if (TARGET.vertices.length !== BASE.length) {
        throw new RangeError("Morph topology differs");
      }
      for (let i = 0; i < BASE.length; i++) {
        if (i % 6 >= 2 && TARGET.vertices[i] !== BASE[i]) {
          throw new RangeError("Morph colors differ");
        }
      }
    }
    const VERTICES = new Float32Array(COUNT * 11);
    for (let i = 0; i < COUNT; i++) {
      VERTICES.set(BASE.slice(i * 6, i * 6 + 6), i * 11);
      for (let j = 0; j < morphs.length; j++) {
        VERTICES[i * 11 + 6 + j * 2] = morphs[j].vertices[i * 6] - BASE[i * 6];
        VERTICES[i * 11 + 7 + j * 2] = morphs[j].vertices[i * 6 + 1] - BASE[i * 6 + 1];
      }
    }
    return Object.freeze({
      vertices: VERTICES,
      count: COUNT,
      strideFloats: 11,
      morphCount: morphs.length,
      partCount: 1
    });
  }
  /** Packs compatible authored geometries into one painter-ordered mesh without sorting. */
  static combine(geometries) {
    if (!Array.isArray(geometries) || !geometries.length || geometries.some(
      (geometry) => !Number.isSafeInteger(geometry?.partCount) || geometry.partCount < 1 || geometry.strideFloats !== 11 || !(geometry.vertices instanceof Float32Array) || geometry.vertices.length < 33 || geometry.vertices.length % 11 || geometry.nonScalingStroke !== void 0 && typeof geometry.nonScalingStroke !== "boolean" || geometry.nonScalingStroke && geometry.morphCount !== 0 || geometry.indices !== void 0 && (!(geometry.indices instanceof Uint16Array) || geometry.indices.length < 3 || geometry.indices.length % 3 || geometry.vertices.length / 11 > 65536 || geometry.indices.some((index) => index >= geometry.vertices.length / 11)) || geometry.indices === void 0 && geometry.vertices.length % 33 || !Number.isSafeInteger(geometry.morphCount) || geometry.morphCount < 0 || geometry.morphCount > 2 || geometry.expressionIndices !== void 0 && !MeshBuilderRules.isIndexMap(geometry.expressionIndices, geometry.vertices.length / 11) || geometry.indexVariants !== void 0 && (!MeshBuilderRules.isIndexMap(geometry.indexVariants, geometry.vertices.length / 11) || Object.keys(geometry.indexVariants).length > 0)
    ) || geometries.reduce((count, geometry) => count + geometry.partCount, 0) > 16) {
      throw new TypeError(
        "MeshBuilder geometries must fit within 16 parts, use the 11-float schema, and cannot flatten painter-order indexVariants"
      );
    }
    const VERTEX_COUNT = geometries.reduce((count, geometry) => count + geometry.vertices.length / 11, 0);
    const INDEX_COUNT = geometries.reduce(
      (count, geometry) => count + (geometry.indices?.length ?? geometry.vertices.length / 11),
      0
    );
    if (VERTEX_COUNT > 65536) {
      throw new RangeError("Combined geometry exceeds 65,536 distinct vertices");
    }
    for (const GEOMETRY of geometries) {
      for (let i = 10; i < GEOMETRY.vertices.length; i += 11) {
        const PART = GEOMETRY.vertices[i];
        if (!Number.isSafeInteger(PART) || PART < 0 || PART >= GEOMETRY.partCount) {
          throw new RangeError("Mesh part index outside partCount");
        }
      }
    }
    const VERTICES = new Float32Array(VERTEX_COUNT * 11), INDICES = new Uint16Array(INDEX_COUNT);
    const EXPRESSION_NAMES = new Set(
      geometries.flatMap((geometry) => Object.keys(geometry.expressionIndices ?? {}))
    );
    const EXPRESSION_INDICES = /* @__PURE__ */ Object.create(null);
    const PART_COUNT = geometries.reduce((count, geometry) => count + geometry.partCount, 0);
    const MORPH_COUNT = Math.max(...geometries.map((geometry) => geometry.morphCount));
    const NON_SCALING_STROKE = geometries.some((geometry) => geometry.nonScalingStroke === true);
    if (NON_SCALING_STROKE && MORPH_COUNT) {
      throw new TypeError("Non-scaling strokes cannot be combined with vertex morph targets");
    }
    let offset = 0;
    let partOffset = 0;
    let indexOffset = 0;
    for (const GEOMETRY of geometries) {
      VERTICES.set(GEOMETRY.vertices, offset);
      const VERTEX_LENGTH = GEOMETRY.vertices.length;
      for (let i = 10; i < VERTEX_LENGTH; i += 11) {
        VERTICES[offset + i] += partOffset;
      }
      if (GEOMETRY.indices) {
        for (let i = 0; i < GEOMETRY.indices.length; i++) {
          INDICES[indexOffset + i] = GEOMETRY.indices[i] + offset / 11;
        }
        indexOffset += GEOMETRY.indices.length;
      } else {
        for (let i = 0; i < VERTEX_LENGTH / 11; i++) {
          INDICES[indexOffset + i] = i + offset / 11;
        }
        indexOffset += VERTEX_LENGTH / 11;
      }
      offset += VERTEX_LENGTH;
      partOffset += GEOMETRY.partCount;
    }
    for (const NAME of EXPRESSION_NAMES) {
      const VARIANT_LENGTH = geometries.reduce(
        (count, geometry) => count + (geometry.expressionIndices?.[NAME]?.length ?? geometry.indices?.length ?? geometry.vertices.length / 11),
        0
      );
      const VARIANT = new Uint16Array(VARIANT_LENGTH);
      let target = 0;
      let vertexOffset = 0;
      for (const GEOMETRY of geometries) {
        const SOURCE = GEOMETRY.expressionIndices?.[NAME] ?? MeshBuilderRules.baseIndices(GEOMETRY);
        for (let i = 0; i < SOURCE.length; i++) {
          VARIANT[target + i] = SOURCE[i] + vertexOffset;
        }
        target += SOURCE.length;
        vertexOffset += GEOMETRY.vertices.length / 11;
      }
      EXPRESSION_INDICES[NAME] = VARIANT;
    }
    return Object.freeze({
      vertices: VERTICES,
      indices: INDICES,
      count: INDICES.length,
      strideFloats: 11,
      partCount: PART_COUNT,
      morphCount: MORPH_COUNT,
      ...EXPRESSION_NAMES.size ? {
        expressionIndices: EXPRESSION_INDICES
      } : {},
      ...NON_SCALING_STROKE ? {
        nonScalingStroke: true
      } : {}
    });
  }
};

// modules/rendering/mesh-coverage.js
var MeshCoverage = class _MeshCoverage {
  /**
   * Whether every visible triangle is covered by fully opaque triangles of its own part. Accepts the authored
   * 11-float mesh geometry, before GPU upload. Select the actual expression/index variant used for the draw.
   * This proves local-space coverage only; callers must also keep the draw and part opacity fully opaque.
   * Morphs, shader materials, non-scaling strokes and exhausted proof budgets conservatively return false.
   * Call outside a frame and cache the result for immutable geometry/variant pairs.
   */
  static hasOpaqueCoverage(geometry, { indexVariant = null } = {}) {
    if (!(geometry?.vertices instanceof Float32Array) || geometry.vertices.length % 11 || geometry.strideFloats !== 11) {
      throw new TypeError("Authored 11-float mesh geometry is required");
    }
    let indices = geometry.indices;
    if (indexVariant !== null) {
      indices = geometry.expressionIndices?.[indexVariant] ?? geometry.indexVariants?.[indexVariant];
      if (!(indices instanceof Uint16Array)) {
        throw new TypeError("A known mesh expression or index variant is required");
      }
    }
    if (geometry.morphCount || geometry.nonScalingStroke || geometry.materials) {
      return false;
    }
    const VERTICES = geometry.vertices, COUNT = indices?.length ?? VERTICES.length / 11, POINTS = _MeshCoverage.exactPoints(VERTICES), PARTS = /* @__PURE__ */ new Map();
    if (!POINTS) {
      return false;
    }
    let opaqueCount = 0;
    let edgeTests = 0;
    for (let offset = 0; offset < COUNT; offset += 3) {
      const TRIANGLE = [];
      let part = null;
      let opaque = true;
      let visible = false;
      for (let corner = 0; corner < 3; corner++) {
        const AT = (indices?.[offset + corner] ?? offset + corner) * 11, ALPHA = VERTICES[AT + 5], PART = VERTICES[AT + 10];
        if (part !== null && part !== PART) {
          return false;
        }
        part = PART;
        opaque &&= ALPHA === 1;
        visible ||= ALPHA > 0;
        TRIANGLE.push(POINTS[AT / 11]);
      }
      const AREA = _MeshCoverage.turn(...TRIANGLE);
      if (!visible || AREA === 0n) {
        continue;
      }
      if (AREA < 0n) {
        TRIANGLE.reverse();
      }
      let group = PARTS.get(part);
      if (!group) {
        group = { opaque: [], partial: [] };
        PARTS.set(part, group);
      }
      const ENTRY = { polygon: TRIANGLE, bounds: _MeshCoverage.bounds(TRIANGLE), area: Math.abs(Number(AREA)) };
      if (opaque) {
        group.opaque.push(ENTRY);
        opaqueCount++;
      } else {
        group.partial.push(ENTRY);
      }
    }
    if (!opaqueCount) {
      return false;
    }
    for (const GROUP of PARTS.values()) {
      GROUP.opaque.sort((a, b) => b.area - a.area);
      for (const PARTIAL of GROUP.partial) {
        let pieces = [PARTIAL];
        for (const OPAQUE of GROUP.opaque) {
          if (++edgeTests > MAX_EDGE_TESTS) {
            return false;
          }
          if (!_MeshCoverage.overlaps(PARTIAL.bounds, OPAQUE.bounds)) {
            continue;
          }
          const NEXT = [];
          for (const PIECE of pieces) {
            if (!_MeshCoverage.overlaps(PIECE.bounds, OPAQUE.bounds)) {
              NEXT.push(PIECE);
              continue;
            }
            let inside = PIECE.polygon;
            for (let edge = 0; edge < 3 && inside.length; edge++) {
              edgeTests += inside.length;
              if (edgeTests > MAX_EDGE_TESTS) {
                return false;
              }
              const [REMAINDER, OUTSIDE] = _MeshCoverage.split(
                inside,
                OPAQUE.polygon[edge],
                OPAQUE.polygon[(edge + 1) % 3]
              );
              if (_MeshCoverage.hasArea(OUTSIDE)) {
                NEXT.push({ polygon: OUTSIDE, bounds: _MeshCoverage.bounds(OUTSIDE) });
              }
              inside = REMAINDER;
            }
            if (NEXT.length > MAX_PIECES) {
              return false;
            }
          }
          pieces = NEXT;
          if (!pieces.length) {
            break;
          }
        }
        if (pieces.length) {
          return false;
        }
      }
    }
    return true;
  }
  static bounds(polygon) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [NX, NY, DENOMINATOR] of polygon) {
      const X = Number(NX) / Number(DENOMINATOR), Y = Number(NY) / Number(DENOMINATOR);
      minX = Math.min(minX, X);
      minY = Math.min(minY, Y);
      maxX = Math.max(maxX, X);
      maxY = Math.max(maxY, Y);
    }
    return [minX, minY, maxX, maxY];
  }
  static overlaps(a, b) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }
  // Float32 authored coordinates are dyadic rationals. A common power-of-two scale makes them integers, and
  // homogeneous rational points keep every later line intersection exact. No area epsilon can erase a real hole.
  static exactPoints(vertices) {
    const WORDS = new Uint32Array(vertices.buffer, vertices.byteOffset, vertices.length);
    let minExponent = Infinity;
    let maxExponent = -Infinity;
    for (let index = 0; index < WORDS.length; index += 11) {
      for (let axis = 0; axis < 2; axis++) {
        const WORD = WORDS[index + axis], BIASED = WORD >>> 23 & 255;
        if (BIASED === 255) {
          throw new TypeError("Mesh coordinates must be finite");
        }
        if (!(WORD & 2147483647)) {
          continue;
        }
        const EXPONENT = BIASED ? BIASED - 150 : -149;
        minExponent = Math.min(minExponent, EXPONENT);
        maxExponent = Math.max(maxExponent, EXPONENT);
      }
    }
    if (maxExponent - minExponent > 80) {
      return null;
    }
    const INTEGER = (word) => {
      if (!(word & 2147483647)) {
        return 0n;
      }
      const BIASED = word >>> 23 & 255, EXPONENT = BIASED ? BIASED - 150 : -149, MANTISSA = word & 8388607 | (BIASED ? 8388608 : 0), VALUE = BigInt(MANTISSA) << BigInt(EXPONENT - minExponent);
      return word >>> 31 ? -VALUE : VALUE;
    };
    const POINTS = [];
    for (let index = 0; index < WORDS.length; index += 11) {
      POINTS.push([INTEGER(WORDS[index]), INTEGER(WORDS[index + 1]), 1n]);
    }
    return POINTS;
  }
  static turn(a, b, c) {
    return (b[0] * a[2] - a[0] * b[2]) * (c[1] * a[2] - a[1] * c[2]) - (b[1] * a[2] - a[1] * b[2]) * (c[0] * a[2] - a[0] * c[2]);
  }
  static hasArea(polygon) {
    for (let index = 1; index + 1 < polygon.length; index++) {
      if (_MeshCoverage.turn(polygon[0], polygon[index], polygon[index + 1]) !== 0n) {
        return true;
      }
    }
    return false;
  }
  static gcd(a, b) {
    let x = a < 0n ? -a : a;
    let y = b < 0n ? -b : b;
    while (y) {
      const REMAINDER = x % y;
      x = y;
      y = REMAINDER;
    }
    return x;
  }
  static intersection(a, b, da, db) {
    const X = da * b[0] - db * a[0], Y = da * b[1] - db * a[1], W = da * b[2] - db * a[2], DIVISOR = _MeshCoverage.gcd(_MeshCoverage.gcd(X, Y), W) * (W < 0n ? -1n : 1n);
    return [X / DIVISOR, Y / DIVISOR, W / DIVISOR];
  }
  static split(polygon, a, b) {
    const INSIDE = [], OUTSIDE = [], DX = b[0] - a[0], DY = b[1] - a[1], DISTANCE = (point) => DX * (point[1] - a[1] * point[2]) - DY * (point[0] - a[0] * point[2]);
    let previous = polygon[polygon.length - 1];
    let previousDistance = DISTANCE(previous);
    for (const CURRENT of polygon) {
      const DISTANCE_NOW = DISTANCE(CURRENT);
      if (previousDistance < 0n && DISTANCE_NOW > 0n || previousDistance > 0n && DISTANCE_NOW < 0n) {
        const INTERSECTION = _MeshCoverage.intersection(previous, CURRENT, previousDistance, DISTANCE_NOW);
        INSIDE.push(INTERSECTION);
        OUTSIDE.push(INTERSECTION);
      }
      if (DISTANCE_NOW >= 0n) {
        INSIDE.push(CURRENT);
      }
      if (DISTANCE_NOW <= 0n) {
        OUTSIDE.push(CURRENT);
      }
      previous = CURRENT;
      previousDistance = DISTANCE_NOW;
    }
    return [INSIDE, OUTSIDE];
  }
};
var HAS_OPAQUE_COVERAGE = MeshCoverage.hasOpaqueCoverage;
var MAX_EDGE_TESTS = 2e6;
var MAX_PIECES = 8192;

// modules/rendering/sprite-animation.js
var EMPTY_OPTIONS4 = Object.freeze({});
function createSpriteAnimation(context, region, definition) {
  return new SpriteAnimation(context, region, definition);
}
var SpriteAnimation = class _SpriteAnimation {
  #context;
  #region;
  #frames;
  #frameRects;
  #clips;
  #actorCount = 0;
  #frameCount;
  #clipCount;
  #disposed = false;
  constructor(context, region, definition) {
    this.#context = context;
    this.#region = region;
    if (!this.#context?.drawQuads || !this.#context?.device?.textureAtlas) {
      throw new TypeError("A VectorContext is required");
    }
    if (!this.#region?.atlas?.regions?.has(this.#region) || this.#region.atlas !== this.#context.device.textureAtlas) {
      throw new TypeError("A live region of the device texture atlas is required");
    }
    const ATLAS_WIDTH = this.#region.atlas.width;
    const ATLAS_HEIGHT = this.#region.atlas.height;
    const REGION_WIDTH = this.#region.width;
    const REGION_HEIGHT = this.#region.height;
    const INPUT_FRAMES = definition?.frames;
    const INPUT_CLIPS = definition?.clips;
    const TEXTURE_ORIGIN = definition?.textureOrigin ?? "top-left";
    if (TEXTURE_ORIGIN !== "top-left" && TEXTURE_ORIGIN !== "bottom-left") {
      throw new TypeError("textureOrigin must be top-left or bottom-left");
    }
    if (!Array.isArray(INPUT_FRAMES) || INPUT_FRAMES.length < 1 || INPUT_FRAMES.length > 4096) {
      throw new RangeError("Sprite animation requires 1..4096 atlas frames");
    }
    if (!INPUT_CLIPS || typeof INPUT_CLIPS !== "object" || Array.isArray(INPUT_CLIPS)) {
      throw new TypeError("Named sprite clips are required");
    }
    this.#frames = [];
    this.#frameRects = [];
    for (let index = 0; index < INPUT_FRAMES.length; index++) {
      const FRAME = INPUT_FRAMES[index];
      const X = FRAME?.x;
      const Y = FRAME?.y;
      const WIDTH = FRAME?.width;
      const HEIGHT = FRAME?.height;
      const GUTTER = FRAME?.gutter ?? definition.gutter ?? 0;
      const SOURCE_WIDTH = FRAME?.sourceWidth ?? definition.sourceWidth ?? WIDTH;
      const SOURCE_HEIGHT = FRAME?.sourceHeight ?? definition.sourceHeight ?? HEIGHT;
      const SOURCE_X = FRAME?.sourceX ?? 0;
      const SOURCE_Y = FRAME?.sourceY ?? 0;
      const PIVOT_X = FRAME?.pivotX ?? definition.pivotX ?? 0;
      const PIVOT_Y = FRAME?.pivotY ?? definition.pivotY ?? 0;
      const DURATION_MS = FRAME?.durationMs;
      for (const [NAME, VALUE, MINIMUM] of [
        ["frame x", X, 0],
        ["frame y", Y, 0],
        ["frame width", WIDTH, 1],
        ["frame height", HEIGHT, 1],
        ["frame gutter", GUTTER, 0],
        ["source width", SOURCE_WIDTH, 1],
        ["source height", SOURCE_HEIGHT, 1],
        ["source x", SOURCE_X, 0],
        ["source y", SOURCE_Y, 0]
      ]) {
        _SpriteAnimation.#integer(VALUE, NAME, MINIMUM);
      }
      if (X - GUTTER < 0 || Y - GUTTER < 0 || X + WIDTH + GUTTER > REGION_WIDTH || Y + HEIGHT + GUTTER > REGION_HEIGHT || SOURCE_X + WIDTH > SOURCE_WIDTH || SOURCE_Y + HEIGHT > SOURCE_HEIGHT) {
        throw new RangeError("Sprite frame, its gutter, or its trim exceeds its region/source viewport");
      }
      if (!Number.isFinite(PIVOT_X) || !Number.isFinite(PIVOT_Y)) {
        throw new TypeError("Sprite pivot coordinates must be finite");
      }
      if (!Number.isFinite(DURATION_MS) || DURATION_MS <= 0 || DURATION_MS > 1e9) {
        throw new RangeError("Sprite frame durationMs must be positive and at most 1,000,000,000");
      }
      const LEFT = SOURCE_X - PIVOT_X;
      const TOP = SOURCE_Y - PIVOT_Y;
      const BOTTOM_UP = TEXTURE_ORIGIN === "bottom-left";
      const U0 = (this.#region.x + X) / ATLAS_WIDTH;
      const V0 = BOTTOM_UP ? (this.#region.y + REGION_HEIGHT - Y) / ATLAS_HEIGHT : (this.#region.y + Y) / ATLAS_HEIGHT;
      const V_HEIGHT = (BOTTOM_UP ? -HEIGHT : HEIGHT) / ATLAS_HEIGHT;
      this.#frameRects.push(
        Object.freeze({
          localRect: Float32Array.of(LEFT, TOP, WIDTH, HEIGHT),
          uvRect: Float32Array.of(U0, V0, WIDTH / ATLAS_WIDTH, V_HEIGHT)
        })
      );
      this.#frames.push(
        Object.freeze({
          index,
          x: X,
          y: Y,
          width: WIDTH,
          height: HEIGHT,
          sourceX: SOURCE_X,
          sourceY: SOURCE_Y,
          sourceWidth: SOURCE_WIDTH,
          sourceHeight: SOURCE_HEIGHT,
          pivotX: PIVOT_X,
          pivotY: PIVOT_Y,
          gutter: GUTTER,
          durationMs: DURATION_MS
        })
      );
    }
    this.#clips = /* @__PURE__ */ new Map();
    for (const [NAME, INPUT] of Object.entries(INPUT_CLIPS)) {
      if (!/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(NAME) || !INPUT || typeof INPUT !== "object") {
        throw new TypeError("Valid named sprite clips are required");
      }
      if (!Array.isArray(INPUT.frames) || !INPUT.frames.length || INPUT.frames.length > 4096) {
        throw new RangeError("A sprite clip must reference 1..4096 frames");
      }
      const LOOP = INPUT.loop ?? "loop";
      if (LOOP !== "loop" && LOOP !== "once") {
        throw new TypeError("Sprite clip loop must be loop or once");
      }
      let durationMs = 0;
      const INDICES = new Uint16Array(INPUT.frames.length);
      const ENDS = new Float64Array(INDICES.length);
      let uniform = true;
      for (let slot = 0; slot < INDICES.length; slot++) {
        const INDEX = INPUT.frames[slot];
        _SpriteAnimation.#integer(INDEX, "clip frame index");
        if (INDEX >= this.#frames.length) {
          throw new RangeError("Clip frame index exceeds atlas frame count");
        }
        INDICES[slot] = INDEX;
        const STEP = this.#frames[INDEX].durationMs;
        if (slot && STEP !== ENDS[0]) {
          uniform = false;
        }
        durationMs += STEP;
        if (!Number.isFinite(durationMs) || durationMs > Number.MAX_SAFE_INTEGER) {
          throw new RangeError("Sprite clip duration exceeds safe milliseconds");
        }
        ENDS[slot] = durationMs;
      }
      this.#clips.set(
        NAME,
        Object.freeze({
          name: NAME,
          frames: INDICES,
          ends: ENDS,
          step: uniform ? ENDS[0] : 0,
          loop: LOOP,
          durationMs
        })
      );
    }
    if (!this.#clips.size) {
      throw new TypeError("At least one sprite clip is required");
    }
    this.#frameCount = this.#frames.length;
    this.#clipCount = this.#clips.size;
    Object.freeze(this);
  }
  static #integer(value, name, minimum = 0) {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new TypeError(`${name} must be an integer >= ${minimum}`);
    }
  }
  #ready() {
    if (this.#disposed) {
      throw new Error("Sprite animation disposed");
    }
  }
  #getClip(name) {
    const CLIP = this.#clips.get(name);
    if (!CLIP) {
      throw new TypeError("Known sprite clip required");
    }
    return CLIP;
  }
  static #clock(value) {
    if (!Number.isFinite(value)) {
      throw new TypeError("Finite absolute timeMs required");
    }
  }
  createActor = ({ clip = this.#clips.keys().next().value, startedAtMs = 0, rate = 1 } = EMPTY_OPTIONS4) => {
    this.#ready();
    _SpriteAnimation.#clock(startedAtMs);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1e3) {
      throw new RangeError("Sprite playback rate must be in (0,1000]");
    }
    const ACTOR = new _SpriteAnimation.#Actor(this, this.#getClip(clip), startedAtMs, rate);
    this.#actorCount++;
    return ACTOR;
  };
  // This private class shares the atlas and clip tables without publishing mutable typed arrays.
  static #Actor = class SpriteActor {
    #animation;
    #selectedClip;
    #anchorMs;
    #offsetMs = 0;
    #playbackRate;
    #paused = false;
    #sample = { clip: "", frameIndex: 0, frame: null, elapsedMs: 0, finished: false };
    #quads;
    constructor(animation, clip, startedAtMs, rate) {
      this.#animation = animation;
      this.#selectedClip = clip;
      this.#anchorMs = startedAtMs;
      this.#playbackRate = rate;
      this.#quads = {
        uvRects: null,
        localRects: null,
        layer: animation.#region.layer,
        filter: animation.#region.filter,
        matrix: void 0,
        color: void 0,
        alpha: void 0,
        whiteFlash: void 0,
        forceColor: void 0,
        depthWriteAlphaThreshold: void 0,
        parts: void 0,
        pose: void 0
      };
      Object.freeze(this);
    }
    #actorReady() {
      if (!this.#animation) {
        throw new Error("Sprite actor disposed");
      }
      this.#animation.#ready();
    }
    #elapsed(timeMs) {
      this.#actorReady();
      _SpriteAnimation.#clock(timeMs);
      const VALUE = Math.max(
        0,
        this.#offsetMs + (this.#paused ? 0 : (timeMs - this.#anchorMs) * this.#playbackRate)
      );
      if (!Number.isFinite(VALUE)) {
        throw new RangeError("Sprite elapsed time exceeds finite milliseconds");
      }
      return VALUE;
    }
    static #slot(clip, time) {
      const ENDS = clip.ends;
      let last = ENDS.length - 1;
      if (clip.step) {
        const SLOT = Math.min(last, Math.floor(time / clip.step));
        if (SLOT && time < ENDS[SLOT - 1]) {
          return SLOT - 1;
        }
        return SLOT < last && time >= ENDS[SLOT] ? SLOT + 1 : SLOT;
      }
      let first = 0;
      while (first < last) {
        const MID = first + last >>> 1;
        if (time < ENDS[MID]) {
          last = MID;
        } else {
          first = MID + 1;
        }
      }
      return first;
    }
    /**
     * Writes the frame shown at absolute `timeMs` into `out` (clip, frameIndex, frame, elapsedMs,
     * finished) and returns `out`.
     */
    sampleInto(timeMs, out) {
      if (!out || typeof out !== "object") {
        throw new TypeError("A sample record to write is required");
      }
      const ELAPSED_MS = this.#elapsed(timeMs);
      const TIME = this.#selectedClip.loop === "loop" ? ELAPSED_MS % this.#selectedClip.durationMs : Math.min(ELAPSED_MS, this.#selectedClip.durationMs);
      const FRAME_INDEX = this.#selectedClip.frames[SpriteActor.#slot(this.#selectedClip, TIME)];
      out.clip = this.#selectedClip.name;
      out.frameIndex = FRAME_INDEX;
      out.frame = this.#animation.#frames[FRAME_INDEX];
      out.elapsedMs = ELAPSED_MS;
      out.finished = this.#selectedClip.loop === "once" && ELAPSED_MS >= this.#selectedClip.durationMs;
      return out;
    }
    /**
     * options: timeMs, matrix (composed with the context transform), color, alpha, whiteFlash, forceColor,
     * depthWriteAlphaThreshold, parts, pose. Returns this actor's draw sample record, rewritten by the next draw().
     */
    draw(options = EMPTY_OPTIONS4) {
      const SAMPLE = this.sampleInto(options.timeMs, this.#sample);
      this.#actorReady();
      const RECTS = this.#animation.#frameRects[SAMPLE.frameIndex];
      const QUADS = this.#quads;
      QUADS.uvRects = RECTS.uvRect;
      QUADS.localRects = RECTS.localRect;
      QUADS.matrix = options.matrix;
      QUADS.color = options.color;
      QUADS.alpha = options.alpha;
      QUADS.whiteFlash = options.whiteFlash;
      QUADS.forceColor = options.forceColor;
      QUADS.depthWriteAlphaThreshold = options.depthWriteAlphaThreshold;
      QUADS.parts = options.parts;
      QUADS.pose = options.pose;
      try {
        this.#animation.#context.drawQuads(QUADS);
      } finally {
        QUADS.matrix = QUADS.color = QUADS.parts = QUADS.pose = void 0;
      }
      return SAMPLE;
    }
    seek(elapsedMs, timeMs) {
      this.#actorReady();
      _SpriteAnimation.#clock(elapsedMs);
      _SpriteAnimation.#clock(timeMs);
      if (elapsedMs < 0) {
        throw new RangeError("Sprite seek elapsedMs must be nonnegative");
      }
      this.#offsetMs = elapsedMs;
      this.#anchorMs = timeMs;
      return this;
    }
    setPaused(value, timeMs) {
      this.#actorReady();
      if (typeof value !== "boolean") {
        throw new TypeError("Sprite paused state must be boolean");
      }
      const CURRENT = this.#elapsed(timeMs);
      this.#offsetMs = CURRENT;
      this.#anchorMs = timeMs;
      this.#paused = value;
      return this;
    }
    setRate(value, timeMs) {
      this.#actorReady();
      if (!Number.isFinite(value) || value <= 0 || value > 1e3) {
        throw new RangeError("Sprite playback rate must be in (0,1000]");
      }
      const CURRENT = this.#elapsed(timeMs);
      this.#offsetMs = CURRENT;
      this.#anchorMs = timeMs;
      this.#playbackRate = value;
      return this;
    }
    setClip(name, timeMs) {
      this.#actorReady();
      _SpriteAnimation.#clock(timeMs);
      this.#selectedClip = this.#animation.#getClip(name);
      this.#offsetMs = 0;
      this.#anchorMs = timeMs;
      return this;
    }
    dispose() {
      if (!this.#animation) {
        return false;
      }
      if (!this.#animation.#disposed) {
        this.#animation.#actorCount--;
      }
      this.#animation = this.#selectedClip = this.#sample = this.#quads = null;
      return true;
    }
  };
  stats = () => {
    return Object.freeze({
      frameCount: this.#frameCount,
      clipCount: this.#clipCount,
      actorCount: this.#actorCount,
      retainedBytes: 0,
      textureOwned: false
    });
  };
  dispose = () => {
    if (this.#disposed) {
      return false;
    }
    this.#disposed = true;
    this.#actorCount = 0;
    this.#context = this.#region = this.#frames = this.#frameRects = null;
    this.#clips.clear();
    return true;
  };
};

// modules/rendering/pose-channels.js
var PoseChannels = class _PoseChannels {
  static requireFinite(value, label) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${label} must be finite`);
    }
    return value;
  }
  static fitsFloat32(value) {
    return Number.isFinite(Math.fround(value));
  }
  static requirePartIndex(program, partIndex) {
    if (!Number.isInteger(partIndex) || partIndex < 0 || partIndex >= program.partCount) {
      throw new RangeError(`Invalid vector part index: ${partIndex}`);
    }
  }
  static requireClip(program, clipName) {
    const CLIP = program.clips[clipName];
    if (!CLIP) {
      throw new TypeError(`Unknown vector clip: ${clipName}`);
    }
    if (!CLIP.supported) {
      throw new Error(`Vector clip ${clipName} requires CPU timeline fallback: ${CLIP.reason}`);
    }
    return CLIP;
  }
  static localTime(clip, elapsedMs) {
    const ELAPSED = _PoseChannels.requireFinite(elapsedMs, "elapsedMs");
    if (clip.loop === "once") {
      return Math.min(clip.durationMs, Math.max(0, ELAPSED));
    }
    if (clip.loop === "repeat") {
      return (ELAPSED % clip.durationMs + clip.durationMs) % clip.durationMs;
    }
    const CYCLE = clip.durationMs * 2;
    const POINT = (ELAPSED % CYCLE + CYCLE) % CYCLE;
    return POINT <= clip.durationMs ? POINT : CYCLE - POINT;
  }
  static easedAmount(code, fraction) {
    if (code === 1) {
      return fraction < 0.5 ? (1 - Math.cos(fraction * 2 * (Math.PI / 2))) / 2 : 1 - (1 - Math.cos((fraction * -2 + 2) * (Math.PI / 2))) / 2;
    }
    if (code === 2) {
      return 1 - (1 - fraction) * (1 - fraction);
    }
    return fraction;
  }
  static channelValue(data, headerTexel, timeMs) {
    const HEADER = headerTexel * 4;
    const FIRST = data[HEADER];
    const COUNT = data[HEADER + 1];
    let value = data[HEADER + 2];
    for (let segment = 0; segment < COUNT; segment++) {
      const OFFSET = (FIRST + segment * 2) * 4;
      const START = data[OFFSET + 2];
      const END = data[OFFSET + 3];
      if (timeMs < START) {
        break;
      }
      if (timeMs < END) {
        const FRACTION = (timeMs - START) / (END - START);
        return data[OFFSET] + (data[OFFSET + 1] - data[OFFSET]) * _PoseChannels.easedAmount(data[OFFSET + 4], FRACTION);
      }
      value = data[OFFSET + 1];
    }
    return value;
  }
  /** Compile authored part and clip metadata into RGBA pose texels, independently of any artwork format. */
  static compilePoseChannels(metadata) {
    if (!metadata || !Array.isArray(metadata.parts) || !metadata.parts.length || metadata.parts.length > 16 || !metadata.clips || typeof metadata.clips !== "object" || Array.isArray(metadata.clips) || !Object.keys(metadata.clips).length) {
      throw new TypeError("Vector pose metadata requires parts and clips");
    }
    const PARTS = metadata.parts;
    const PART_COUNT = PARTS.length;
    const INDICES = /* @__PURE__ */ new Map();
    for (let index = 0; index < PART_COUNT; index++) {
      const PART = PARTS[index];
      if (typeof PART?.id !== "string" || INDICES.has(PART.id) || !Array.isArray(PART.pivot) || PART.pivot.length !== 2) {
        throw new TypeError(`Invalid vector part at index ${index}`);
      }
      _PoseChannels.requireFinite(PART.pivot[0], `part ${PART.id} pivot x`);
      _PoseChannels.requireFinite(PART.pivot[1], `part ${PART.id} pivot y`);
      if (!_PoseChannels.fitsFloat32(PART.pivot[0]) || !_PoseChannels.fitsFloat32(PART.pivot[1])) {
        throw new RangeError(`Part ${PART.id} pivot exceeds Float32 range`);
      }
      INDICES.set(PART.id, index);
    }
    const DATA = [];
    for (const PART of PARTS) {
      if (PART.parent !== null && !INDICES.has(PART.parent)) {
        throw new TypeError(`Unknown vector part parent: ${PART.parent}`);
      }
      DATA.push(PART.pivot[0], PART.pivot[1], PART.parent === null ? -1 : INDICES.get(PART.parent), 0);
    }
    for (let index = 0; index < PART_COUNT; index++) {
      const SEEN = /* @__PURE__ */ new Set([index]);
      let parent = DATA[index * 4 + 2];
      while (parent !== -1) {
        if (SEEN.has(parent)) {
          throw new TypeError(`Vector part hierarchy contains a cycle: ${PARTS[index].id}`);
        }
        SEEN.add(parent);
        parent = DATA[parent * 4 + 2];
      }
    }
    const CLIPS = /* @__PURE__ */ Object.create(null);
    let maxSegments = 0;
    for (const [NAME, CLIP] of Object.entries(metadata.clips)) {
      if (!CLIP || !Array.isArray(CLIP.keyframes) || CLIP.keyframes.length < 2) {
        throw new TypeError(`Clip ${NAME} requires at least two keyframes`);
      }
      const DURATION = _PoseChannels.requireFinite(CLIP.durationMs, `clip ${NAME} durationMs`);
      if (DURATION <= 0 || !["once", "repeat", "alternate"].includes(CLIP.loop)) {
        throw new TypeError(`Invalid clip duration or loop: ${NAME}`);
      }
      const FRAMES = CLIP.keyframes;
      let previousTime = -Infinity;
      for (const FRAME of FRAMES) {
        const TIME = _PoseChannels.requireFinite(FRAME?.timeMs, `clip ${NAME} keyframe timeMs`);
        if (TIME <= previousTime || !FRAME.parts || typeof FRAME.parts !== "object" || Array.isArray(FRAME.parts)) {
          throw new TypeError(`Invalid clip keyframe: ${NAME}`);
        }
        for (const [PART_ID, POSE] of Object.entries(FRAME.parts)) {
          if (!INDICES.has(PART_ID) || !POSE || typeof POSE !== "object" || Array.isArray(POSE)) {
            throw new TypeError(`Invalid clip part pose: ${NAME}/${PART_ID}`);
          }
          if (!Object.keys(POSE).length) {
            throw new TypeError(`Empty clip part pose: ${NAME}/${PART_ID}`);
          }
          for (const [FIELD, VALUE] of Object.entries(POSE)) {
            if (!FIELDS.includes(FIELD)) {
              throw new TypeError(`Unknown clip pose field: ${NAME}/${PART_ID}/${FIELD}`);
            }
            _PoseChannels.requireFinite(VALUE, `clip ${NAME}/${PART_ID}/${FIELD}`);
            if (FIELD === "opacity" && (VALUE < 0 || VALUE > 1)) {
              throw new RangeError(`Clip part opacity must be in [0,1]: ${NAME}/${PART_ID}`);
            }
          }
        }
        previousTime = TIME;
      }
      if (FRAMES[0].timeMs !== 0 || previousTime !== DURATION) {
        throw new RangeError(`Clip ${NAME} keyframes must span 0..durationMs`);
      }
      const CHANNELS = Array.from({ length: PART_COUNT * FIELDS.length }, (_, channelIndex) => ({
        initial: FRAMES[0].parts[PARTS[Math.floor(channelIndex / FIELDS.length)].id]?.[FIELDS[channelIndex % FIELDS.length]] ?? DEFAULTS[channelIndex % FIELDS.length],
        segments: []
      }));
      let reason = null;
      if (!_PoseChannels.fitsFloat32(DURATION)) {
        reason = "durationMs exceeds Float32 range";
      }
      for (let frameIndex = 1; frameIndex < FRAMES.length; frameIndex++) {
        const FRAME = FRAMES[frameIndex];
        const START = FRAMES[frameIndex - 1].timeMs;
        const CODE = EASE_CODES[FRAME.easing ?? CLIP.easing ?? "linear"];
        for (const [PART_ID, POSE] of Object.entries(FRAME.parts)) {
          const PART_INDEX = INDICES.get(PART_ID);
          for (const [FIELD, TARGET] of Object.entries(POSE)) {
            const CHANNEL = CHANNELS[PART_INDEX * FIELDS.length + FIELDS.indexOf(FIELD)];
            if (CODE === void 0 && reason === null) {
              reason = `unsupported easing ${String(FRAME.easing)} at keyframe ${frameIndex}`;
            }
            if (CHANNEL.segments.length >= MAX_SEGMENTS && reason === null) {
              reason = `channel ${PART_ID}.${FIELD} exceeds ${MAX_SEGMENTS} segments`;
            }
            const FROM = CHANNEL.segments.length ? CHANNEL.segments.at(-1)[1] : CHANNEL.initial;
            CHANNEL.segments.push([FROM, TARGET, START, FRAME.timeMs, CODE]);
          }
        }
      }
      if (reason === null) {
        for (const CHANNEL of CHANNELS) {
          if (!_PoseChannels.fitsFloat32(CHANNEL.initial)) {
            reason = "initial pose value exceeds Float32 range";
            break;
          }
          for (const [FROM, TARGET, START, END] of CHANNEL.segments) {
            if (![FROM, TARGET, START, END].every(_PoseChannels.fitsFloat32)) {
              reason = "pose value or keyframe time exceeds Float32 range";
              break;
            }
            if (Math.fround(END) <= Math.fround(START)) {
              reason = "keyframe interval collapses at Float32 precision";
              break;
            }
          }
          if (reason !== null) {
            break;
          }
        }
      }
      if (reason !== null) {
        CLIPS[NAME] = { supported: false, reason, durationMs: DURATION, loop: CLIP.loop, headerBase: -1 };
        continue;
      }
      const HEADER_BASE = DATA.length / 4;
      const SEGMENT_BASE = HEADER_BASE + PART_COUNT * FIELDS.length;
      let nextSegment = SEGMENT_BASE;
      for (const CHANNEL of CHANNELS) {
        DATA.push(nextSegment, CHANNEL.segments.length, CHANNEL.initial, 0);
        nextSegment += CHANNEL.segments.length * 2;
        maxSegments = Math.max(maxSegments, CHANNEL.segments.length);
      }
      for (const CHANNEL of CHANNELS) {
        for (const [FROM, TARGET, START, END, CODE] of CHANNEL.segments) {
          DATA.push(FROM, TARGET, START, END, CODE, 0, 0, 0);
        }
      }
      CLIPS[NAME] = {
        supported: true,
        reason: null,
        durationMs: DURATION,
        loop: CLIP.loop,
        headerBase: HEADER_BASE
      };
    }
    return {
      partCount: PART_COUNT,
      partIds: PARTS.map((part) => part.id),
      data: Float32Array.from(DATA),
      cpuData: Float64Array.from(DATA),
      clips: CLIPS,
      maxSegments
    };
  }
  /** Sample one part's authored local pose; elapsedMs is relative to the clip start. */
  static samplePoseChannels(program, clipName, elapsedMs, partIndex) {
    _PoseChannels.requirePartIndex(program, partIndex);
    const CLIP = _PoseChannels.requireClip(program, clipName);
    const TIME = _PoseChannels.localTime(CLIP, elapsedMs);
    const HEADER = CLIP.headerBase + partIndex * FIELDS.length;
    return Object.fromEntries(
      FIELDS.map((field, index) => [field, _PoseChannels.channelValue(program.cpuData, HEADER + index, TIME)])
    );
  }
  /** Resolve only the requested part and its ancestors, including caller-owned base pose values. */
  static samplePartTransform(program, clipName, elapsedMs, partIndex, basePoses) {
    _PoseChannels.requirePartIndex(program, partIndex);
    const DATA = program.cpuData;
    const CHAIN = [];
    let index = partIndex;
    while (index !== -1) {
      CHAIN.push(index);
      index = DATA[index * 4 + 2];
    }
    let matrix = [1, 0, 0, 1, 0, 0];
    let opacity = 1;
    for (let chainIndex = CHAIN.length - 1; chainIndex >= 0; chainIndex--) {
      const PART_INDEX = CHAIN[chainIndex];
      const AUTHORED = _PoseChannels.samplePoseChannels(program, clipName, elapsedMs, PART_INDEX);
      const BASE = basePoses?.[PART_INDEX];
      const X = (BASE?.x ?? 0) + AUTHORED.x;
      const Y = (BASE?.y ?? 0) + AUTHORED.y;
      const ROTATION = (BASE?.rotation ?? 0) + AUTHORED.rotation;
      const SCALE_X = (BASE?.scaleX ?? 1) * AUTHORED.scaleX;
      const SCALE_Y = (BASE?.scaleY ?? 1) * AUTHORED.scaleY;
      const PX = DATA[PART_INDEX * 4];
      const PY = DATA[PART_INDEX * 4 + 1];
      const COSINE = Math.cos(ROTATION);
      const SINE = Math.sin(ROTATION);
      const A = COSINE * SCALE_X;
      const B = SINE * SCALE_X;
      const C = -SINE * SCALE_Y;
      const D = COSINE * SCALE_Y;
      const E = PX + X - A * PX - C * PY;
      const F = PY + Y - B * PX - D * PY;
      matrix = [
        matrix[0] * A + matrix[2] * B,
        matrix[1] * A + matrix[3] * B,
        matrix[0] * C + matrix[2] * D,
        matrix[1] * C + matrix[3] * D,
        matrix[0] * E + matrix[2] * F + matrix[4],
        matrix[1] * E + matrix[3] * F + matrix[5]
      ];
      opacity *= (BASE?.opacity ?? 1) * AUTHORED.opacity;
    }
    return { transform: matrix, opacity };
  }
};
var COMPILE_POSE_CHANNELS = PoseChannels.compilePoseChannels;
var SAMPLE_POSE_CHANNELS = PoseChannels.samplePoseChannels;
var SAMPLE_PART_TRANSFORM = PoseChannels.samplePartTransform;
var FIELDS = Object.freeze(["x", "y", "rotation", "scaleX", "scaleY", "opacity"]);
var DEFAULTS = Object.freeze([0, 0, 0, 1, 1, 1]);
var EASE_CODES = Object.freeze({ linear: 0, inOutSine: 1, outQuad: 2 });
var MAX_SEGMENTS = 64;

// modules/rendering/yarn-geometry.js
var YarnGeometry = class _YarnGeometry {
  static validateStyle(style) {
    if (!style || typeof style !== "object" || Array.isArray(style)) {
      throw new TypeError("A complete SVG-authored yarn or sketch style is required");
    }
    const YARN_REQUIRED = [
      "seed",
      "stitchWidth",
      "stitchHeight",
      "thickness",
      "irregularity",
      "contrast",
      "edgeSpacing",
      "edgeRelief",
      "edgeWidth",
      "fiberLength",
      "fiberWidth",
      "fiberOpacity",
      "fiberMax"
    ];
    const SKETCH_REQUIRED = [
      "seed",
      "periodMs",
      "amplitude",
      "frequency",
      "echoX",
      "echoY",
      "echoWidth",
      "echoOpacity",
      "hatchAngle",
      "hatchSpacing",
      "hatchWidth",
      "hatchOpacity"
    ];
    const FIELDS2 = style.kind === "yarn" ? YARN_REQUIRED : style.kind === "sketch" ? SKETCH_REQUIRED : null;
    if (!FIELDS2 || FIELDS2.some((key) => !Number.isFinite(style[key]))) {
      throw new TypeError("Unsupported or incomplete SVG surface style");
    }
    if (style.seed < 0 || style.seed > 2147483647 || !Number.isSafeInteger(style.seed)) {
      throw new RangeError("Surface seed must be a nonnegative 31-bit integer");
    }
    if (style.kind === "yarn") {
      for (const KEY of [
        "stitchWidth",
        "stitchHeight",
        "thickness",
        "edgeSpacing",
        "edgeRelief",
        "edgeWidth",
        "fiberLength",
        "fiberWidth"
      ]) {
        if (style[KEY] <= 0) {
          throw new RangeError(`Yarn ${KEY} must be positive`);
        }
      }
      for (const KEY of ["irregularity", "contrast", "fiberOpacity"]) {
        if (style[KEY] < 0 || style[KEY] > 1) {
          throw new RangeError(`Yarn ${KEY} must be in [0,1]`);
        }
      }
      if (!Number.isSafeInteger(style.fiberMax) || style.fiberMax < 0 || style.fiberMax > 512) {
        throw new RangeError("Yarn fiberMax must be an integer from 0 to 512");
      }
      for (const KEY of ["fiberSpacing", "curved", "pattern", "detail", "fiber"]) {
        if (style[KEY] !== void 0 && (KEY === "fiberSpacing" ? !Number.isFinite(style[KEY]) || style[KEY] <= 0 : typeof style[KEY] !== "boolean")) {
          throw new TypeError(`Invalid Yarn ${KEY}`);
        }
      }
    } else {
      if (!Number.isSafeInteger(style.periodMs) || style.periodMs < 16 || style.periodMs > 1e4) {
        throw new RangeError("Sketch periodMs must be 16..10000");
      }
      for (const KEY of ["amplitude", "frequency", "echoWidth", "hatchSpacing", "hatchWidth"]) {
        if (style[KEY] <= 0) {
          throw new RangeError(`Sketch ${KEY} must be positive`);
        }
      }
      for (const KEY of ["echoOpacity", "hatchOpacity"]) {
        if (style[KEY] < 0 || style[KEY] > 1) {
          throw new RangeError(`Sketch ${KEY} must be in [0,1]`);
        }
      }
    }
  }
  static normalizeOutline(outline, sourceIndices) {
    if (!(outline instanceof Float32Array || Array.isArray(outline)) || outline.length < 8 || outline.length % 2) {
      throw new TypeError("Closed SVG contour must contain at least four x/y points");
    }
    const POINTS = [];
    for (let i = 0; i < outline.length; i += 2) {
      const X = outline[i], Y = outline[i + 1];
      if (!Number.isFinite(X) || !Number.isFinite(Y)) {
        throw new TypeError("SVG contour points must be finite");
      }
      if (!POINTS.length || Math.hypot(X - POINTS.at(-1)[0], Y - POINTS.at(-1)[1]) > 1e-6) {
        POINTS.push([X, Y]);
        sourceIndices?.push(i / 2);
      }
    }
    if (POINTS.length > 4 && Math.hypot(POINTS[0][0] - POINTS.at(-1)[0], POINTS[0][1] - POINTS.at(-1)[1]) < 1e-6) {
      POINTS.pop();
      sourceIndices?.pop();
    }
    if (POINTS.length < 3) {
      throw new TypeError("SVG contour requires at least three distinct points");
    }
    return POINTS;
  }
  static surfaceGeometry(fillVertices, outline, edgeColors, style) {
    if (!(fillVertices instanceof Float32Array) || fillVertices.length < 18 || fillVertices.length % 18) {
      throw new TypeError("Filled surface requires complete triangles in a six-float position/color layout");
    }
    const SOURCE_INDICES = [], POINTS = _YarnGeometry.normalizeOutline(outline, SOURCE_INDICES);
    if (edgeColors !== void 0 && (!(edgeColors instanceof Float32Array) || edgeColors.length !== POINTS.length * 4 && edgeColors.length !== outline.length * 2)) {
      throw new TypeError("edgeColors must contain one RGBA color per contour point");
    }
    if (edgeColors && edgeColors.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
      throw new RangeError("edgeColors must contain finite RGBA values in [0,1]");
    }
    if (edgeColors && edgeColors.length !== POINTS.length * 4) {
      const ORIGINAL_COLORS = edgeColors;
      edgeColors = Float32Array.from(
        SOURCE_INDICES.flatMap((index) => Array.from(ORIGINAL_COLORS.subarray(index * 4, index * 4 + 4)))
      );
    }
    for (let i = 0; i < fillVertices.length; i++) {
      if (!Number.isFinite(fillVertices[i])) {
        throw new TypeError("Filled surface vertices must be finite");
      }
      const FIELD = i % 6;
      if (FIELD >= 2 && (fillVertices[i] < 0 || fillVertices[i] > 1)) {
        throw new RangeError("Surface colors must be in [0,1]");
      }
    }
    const LENGTHS = [], NORMALS = [];
    let total = 0;
    let signedArea = 0;
    for (let i = 0; i < POINTS.length; i++) {
      const A = POINTS[i], B = POINTS[(i + 1) % POINTS.length], DX = B[0] - A[0], DY = B[1] - A[1], LENGTH = Math.hypot(DX, DY);
      if (!LENGTH) {
        throw new TypeError("SVG contour cannot contain zero-length edges");
      }
      LENGTHS.push(LENGTH);
      total += LENGTH;
      signedArea += A[0] * B[1] - B[0] * A[1];
      NORMALS.push([DY / LENGTH, -DX / LENGTH]);
    }
    if (Math.abs(signedArea) < 1e-6) {
      throw new TypeError("SVG contour cannot have zero area");
    }
    const WINDING = signedArea >= 0 ? 1 : -1;
    const BOUNDS = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < fillVertices.length; i += 6) {
      BOUNDS[0] = Math.min(BOUNDS[0], fillVertices[i]);
      BOUNDS[1] = Math.min(BOUNDS[1], fillVertices[i + 1]);
      BOUNDS[2] = Math.max(BOUNDS[2], fillVertices[i]);
      BOUNDS[3] = Math.max(BOUNDS[3], fillVertices[i + 1]);
    }
    if (!(BOUNDS[2] > BOUNDS[0] && BOUNDS[3] > BOUNDS[1])) {
      throw new TypeError("Filled surface bounds must have positive area");
    }
    const RGBA = edgeColors ? edgeColors : (() => {
      const COLOR = [0, 0, 0, 0];
      for (let i = 0; i < fillVertices.length; i += 6) {
        for (let c = 0; c < 4; c++) {
          COLOR[c] += fillVertices[i + 2 + c];
        }
      }
      for (let c = 0; c < 4; c++) {
        COLOR[c] /= fillVertices.length / 6;
      }
      return Float32Array.from(POINTS.flatMap(() => COLOR));
    })();
    const EDGE_WIDTH = style.kind === "yarn" ? style.edgeWidth : style.amplitude + style.echoWidth;
    const FIBER_LENGTH = style.kind === "yarn" && style.fiber !== false ? style.fiberLength : EDGE_WIDTH;
    const FILL_RECORDS = new Float32Array(fillVertices.length / 6 * STRIDE_FLOATS);
    let write = 0;
    for (let i = 0; i < fillVertices.length; i += 6) {
      FILL_RECORDS.set(fillVertices.subarray(i, i + 6), write);
      FILL_RECORDS[write + 6] = 0;
      write += STRIDE_FLOATS;
    }
    const CUMULATIVE = [0];
    for (const LENGTH of LENGTHS) {
      CUMULATIVE.push(CUMULATIVE.at(-1) + LENGTH);
    }
    const RING = [];
    for (let i = 0; i < POINTS.length; i++) {
      const PREVIOUS = NORMALS[(i + POINTS.length - 1) % POINTS.length], CURRENT = NORMALS[i];
      let mx = (PREVIOUS[0] + CURRENT[0]) * WINDING;
      let my = (PREVIOUS[1] + CURRENT[1]) * WINDING;
      const MITER_LENGTH = Math.hypot(mx, my);
      if (MITER_LENGTH < 1e-5) {
        mx = CURRENT[0] * WINDING;
        my = CURRENT[1] * WINDING;
      } else {
        mx /= MITER_LENGTH;
        my /= MITER_LENGTH;
      }
      const DENOMINATOR = Math.max(0.25, Math.abs(mx * CURRENT[0] * WINDING + my * CURRENT[1] * WINDING));
      const SCALE = Math.min(4, 1 / DENOMINATOR);
      RING.push([mx * SCALE, my * SCALE]);
    }
    const EDGE_RECORDS = [];
    const ECHO_X = style.kind === "sketch" ? style.echoX : 0, ECHO_Y = style.kind === "sketch" ? style.echoY : 0;
    const COLOR_AT = (index) => RGBA.subarray(index * 4, index * 4 + 4);
    for (let i = 0; i < POINTS.length; i++) {
      const J = (i + 1) % POINTS.length;
      const EMIT = (pointIndex, distance) => {
        const POINT = POINTS[pointIndex], NORMAL = RING[pointIndex], X = POINT[0] + ECHO_X + NORMAL[0] * distance, Y = POINT[1] + ECHO_Y + NORMAL[1] * distance;
        EDGE_RECORDS.push(X, Y, ...COLOR_AT(pointIndex), 1, CUMULATIVE[pointIndex] / total, distance);
      };
      EMIT(i, -EDGE_WIDTH);
      EMIT(i, FIBER_LENGTH);
      EMIT(J, FIBER_LENGTH);
      EMIT(i, -EDGE_WIDTH);
      EMIT(J, FIBER_LENGTH);
      EMIT(J, -EDGE_WIDTH);
    }
    const EDGE_RECORD_ARRAY = Float32Array.from(EDGE_RECORDS);
    const VERTICES = new Float32Array(FILL_RECORDS.length + EDGE_RECORD_ARRAY.length);
    VERTICES.set(FILL_RECORDS);
    VERTICES.set(EDGE_RECORD_ARRAY, FILL_RECORDS.length);
    return Object.freeze({
      vertices: VERTICES,
      fillFirst: 0,
      fillCount: fillVertices.length / 6,
      edgeFirst: fillVertices.length / 6,
      edgeCount: EDGE_RECORD_ARRAY.length / STRIDE_FLOATS,
      edgeByteOffset: FILL_RECORDS.length * 4,
      bounds: Float32Array.of(BOUNDS[0], BOUNDS[1], BOUNDS[2] - BOUNDS[0], BOUNDS[3] - BOUNDS[1]),
      contourLength: total
    });
  }
  /**
   * Appends one surface as ordinary mesh vertices (11 floats each) plus the matching material records (4 floats each):
   * the fill triangles first, then the contour strip.
   */
  static appendSurfaceVertices(vertices, materials, surface, surfaceIndex, style, partIndex) {
    const YARN = style.kind === "yarn";
    for (let record = 0; record < surface.fillCount + surface.edgeCount; record++) {
      const AT = record * STRIDE_FLOATS, EDGE = record >= surface.edgeFirst;
      vertices.push(
        surface.vertices[AT],
        surface.vertices[AT + 1],
        surface.vertices[AT + 2],
        surface.vertices[AT + 3],
        surface.vertices[AT + 4],
        surface.vertices[AT + 5],
        0,
        0,
        0,
        0,
        partIndex
      );
      materials.push(
        EDGE ? YARN ? MATERIAL_KIND.yarnEdge : MATERIAL_KIND.sketchEdge : YARN ? MATERIAL_KIND.yarnFill : MATERIAL_KIND.sketchFill,
        surfaceIndex,
        EDGE ? surface.vertices[AT + 7] : 0,
        EDGE ? surface.vertices[AT + 8] : 0
      );
    }
  }
  /**
   * A complete mesh for MeshRenderer.createMesh: the same triangles and material data the SVG compiler writes, for
   * callers that hold surfaces outside a compiled SVG. Pass one surface or a list; the surfaces share the mesh, in order.
   */
  static buildYarnSurfaceMesh(surfaces) {
    const LIST = Array.isArray(surfaces) ? surfaces : [surfaces];
    if (!LIST.length || LIST.length > MAX_MATERIAL_SURFACES) {
      throw new RangeError("A mesh holds 1.." + MAX_MATERIAL_SURFACES + " surfaces");
    }
    const VERTICES = [], MATERIALS = [], TABLE = [];
    let partCount = 1;
    LIST.forEach(({ fillVertices, outline, edgeColors, style, partIndex = 0 }, index) => {
      _YarnGeometry.validateStyle(style);
      const SURFACE = _YarnGeometry.surfaceGeometry(fillVertices, outline, edgeColors, style);
      TABLE.push(...MATERIAL_RECORD(style, SURFACE.bounds, SURFACE.contourLength));
      _YarnGeometry.appendSurfaceVertices(VERTICES, MATERIALS, SURFACE, index, style, partIndex);
      partCount = Math.max(partCount, partIndex + 1);
    });
    return {
      vertices: Float32Array.from(VERTICES),
      strideFloats: 11,
      partCount,
      morphCount: 0,
      materials: {
        vertices: Float32Array.from(MATERIALS),
        table: Float32Array.from(TABLE)
      }
    };
  }
  /** Exposed for exact bounded-geometry assertions; it never creates per-stitch or per-fiber vertices. */
  static buildYarnSurfaceGeometry(options) {
    _YarnGeometry.validateStyle(options?.style);
    return _YarnGeometry.surfaceGeometry(options.fillVertices, options.outline, options.edgeColors, options.style);
  }
};
var VALIDATE_STYLE = YarnGeometry.validateStyle;
var SURFACE_GEOMETRY = YarnGeometry.surfaceGeometry;
var APPEND_SURFACE_VERTICES = YarnGeometry.appendSurfaceVertices;
var BUILD_YARN_SURFACE_MESH = YarnGeometry.buildYarnSurfaceMesh;
var BUILD_YARN_SURFACE_GEOMETRY = YarnGeometry.buildYarnSurfaceGeometry;
var STRIDE_FLOATS = 9;

// modules/rendering/glyph-atlas.js
var GlyphAtlasRules = class _GlyphAtlasRules {
  static normalizeCodePoint(key) {
    if (/^U\+[0-9a-f]{1,6}$/i.test(key)) {
      return Number.parseInt(key.slice(2), 16);
    }
    const CHARS = [...key];
    if (CHARS.length === 1) {
      return CHARS[0].codePointAt(0);
    }
    if (/^0x[0-9a-f]+$/i.test(key)) {
      return Number.parseInt(key.slice(2), 16);
    }
    throw new TypeError(`invalid glyph key: ${key}`);
  }
  static normalizeDrawArguments(first, second, third, fourth, fifth) {
    if (first && typeof first.drawGlyphQuad === "function") {
      const RENDERER = first, TEXT2 = second, X2 = third, Y2 = fourth, OPTIONS2 = fifth ?? {};
      return {
        text: TEXT2,
        x: X2,
        y: Y2,
        options: OPTIONS2,
        drawGlyph: (glyph) => RENDERER.drawGlyphQuad(
          glyph.region,
          glyph.x,
          glyph.y,
          glyph.width,
          glyph.height,
          {
            u0: glyph.u0,
            v0: glyph.v0,
            u1: glyph.u1,
            v1: glyph.v1
          },
          glyph.color
        )
      };
    }
    const TEXT = first, X = second, Y = third, OPTIONS = fourth ?? {};
    return {
      text: TEXT,
      x: X,
      y: Y,
      options: OPTIONS,
      drawGlyph: fifth ?? OPTIONS.drawGlyph
    };
  }
  static validateGlyph(value, atlasWidth, atlasHeight, codePoint) {
    if (!value || typeof value !== "object") {
      throw new TypeError(`glyph U+${codePoint.toString(16)} must be a metric object`);
    }
    const {
      x: X,
      y: Y,
      width: WIDTH,
      height: HEIGHT,
      advance: ADVANCE,
      bearingX: BEARING_X = 0,
      bearingY: BEARING_Y = 0
    } = value;
    for (const [NAME, NUMBER] of Object.entries({
      x: X,
      y: Y,
      width: WIDTH,
      height: HEIGHT,
      advance: ADVANCE,
      bearingX: BEARING_X,
      bearingY: BEARING_Y
    })) {
      _GlyphAtlasRules.finite(NUMBER, `glyph.${NAME}`);
    }
    if (X < 0 || Y < 0 || WIDTH < 0 || HEIGHT < 0 || X + WIDTH > atlasWidth || Y + HEIGHT > atlasHeight || ADVANCE < 0) {
      throw new RangeError(`glyph U+${codePoint.toString(16)} has invalid atlas bounds or advance`);
    }
    return Object.freeze({
      codePoint,
      x: X,
      y: Y,
      width: WIDTH,
      height: HEIGHT,
      advance: ADVANCE,
      bearingX: BEARING_X,
      bearingY: BEARING_Y
    });
  }
  static baselineOffset(baseline, fontSize, units, ascent, descent, y) {
    const SCALE = fontSize / units;
    switch (baseline) {
      case "alphabetic":
        return y;
      case "top":
      case "hanging":
        return y + ascent * SCALE;
      case "middle":
        return y + (ascent - descent) * SCALE / 2;
      case "bottom":
      case "ideographic":
        return y - descent * SCALE;
      default:
        throw new RangeError("baseline must be top, hanging, middle, alphabetic, ideographic, or bottom");
    }
  }
  static validateAlign(value) {
    if (!["left", "center", "right"].includes(value)) {
      throw new RangeError("align must be left, center, or right");
    }
  }
  static validateColor(value, name) {
    if (!value || value.length !== 4) {
      throw new TypeError(`${name} must be [r,g,b,a]`);
    }
    return CLAMP_RGBA(value, name);
  }
  static validateText(text) {
    if (typeof text !== "string") {
      throw new TypeError("text must be a string");
    }
  }
  static finite(value, name) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${name} must be finite`);
    }
  }
  static positive(value, name) {
    _GlyphAtlasRules.finite(value, name);
    if (value <= 0) {
      throw new RangeError(`${name} must be positive`);
    }
  }
  static nonNegative(value, name) {
    _GlyphAtlasRules.finite(value, name);
    if (value < 0) {
      throw new RangeError(`${name} must be non-negative`);
    }
  }
  static positiveInteger(value, name) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive integer`);
    }
  }
};
var GlyphAtlas = class {
  constructor(device, {
    width,
    height,
    data,
    glyphs,
    unitsPerEm = 1,
    ascent = 0.8,
    descent = 0.2,
    filter = "linear",
    missingGlyph = "error",
    replacement = "�"
  } = {}) {
    if (!device?.textureAtlas) {
      throw new TypeError("device must provide a WebGLDevice texture atlas");
    }
    GlyphAtlasRules.positiveInteger(width, "width");
    GlyphAtlasRules.positiveInteger(height, "height");
    GlyphAtlasRules.positive(unitsPerEm, "unitsPerEm");
    GlyphAtlasRules.nonNegative(ascent, "ascent");
    GlyphAtlasRules.nonNegative(descent, "descent");
    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
      throw new TypeError("data must contain width*height*4 RGBA bytes");
    }
    if (!glyphs || typeof glyphs !== "object") {
      throw new TypeError("glyphs must be a code-point keyed metric object");
    }
    if (!["error", "skip", "replacement"].includes(missingGlyph)) {
      throw new RangeError("missingGlyph must be error, skip, or replacement");
    }
    if (typeof replacement !== "string" || [...replacement].length !== 1) {
      throw new TypeError("replacement must be one Unicode code point");
    }
    this.device = device;
    this.width = width;
    this.height = height;
    this.unitsPerEm = unitsPerEm;
    this.ascent = ascent;
    this.descent = descent;
    this.missingGlyph = missingGlyph;
    this.replacement = replacement;
    this.glyphs = /* @__PURE__ */ new Map();
    for (const [KEY, VALUE] of Object.entries(glyphs)) {
      const CODE_POINT = GlyphAtlasRules.normalizeCodePoint(KEY);
      this.glyphs.set(CODE_POINT, GlyphAtlasRules.validateGlyph(VALUE, width, height, CODE_POINT));
    }
    if (filter !== "nearest" && filter !== "linear") {
      throw new RangeError("filter must be nearest or linear");
    }
    this.region = device.textureAtlas.allocate(width, height, { filter });
    try {
      device.textureAtlas.upload(this.region, { width, height, data }, { extendEdges: true });
    } catch (error) {
      device.textureAtlas.release(this.region);
      throw error;
    }
    this.disposed = false;
  }
  /** Returns the metrics in the same units as the requested fontSize. */
  measureText(text, { fontSize = this.unitsPerEm, align = "left" } = {}) {
    this._live();
    GlyphAtlasRules.validateText(text);
    GlyphAtlasRules.positive(fontSize, "fontSize");
    GlyphAtlasRules.validateAlign(align);
    const GLYPHS = this._resolve(text);
    const WIDTH = GLYPHS.reduce((sum, glyph) => sum + glyph.advance, 0) * fontSize / this.unitsPerEm;
    return {
      width: WIDTH,
      ascent: this.ascent * fontSize / this.unitsPerEm,
      descent: this.descent * fontSize / this.unitsPerEm,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: WIDTH
    };
  }
  /**
   * Emits one callback per visible glyph. The callback receives region (atlas array layer), atlas
   * UVs, destination rectangle, RGBA color, and operation='fill'.
   * Also accepts `(renderer, text, x, y, options)` when renderer provides
   * `drawGlyphQuad(region, x, y, width, height, uv, color)`.
   */
  fillText(textOrRenderer, xOrText, yOrX, optionsOrY = {}, drawGlyphOrOptions = {}) {
    const ARGS = GlyphAtlasRules.normalizeDrawArguments(
      textOrRenderer,
      xOrText,
      yOrX,
      optionsOrY,
      drawGlyphOrOptions
    );
    return this._draw("fill", ARGS.text, ARGS.x, ARGS.y, ARGS.options, ARGS.drawGlyph);
  }
  /**
   * Emits an outline as eight offset glyph passes. This is a
   * geometric atlas outline; it does not modify or rasterize atlas pixels.
   * `lineWidth` is in destination units.
   */
  strokeText(textOrRenderer, xOrText, yOrX, optionsOrY = {}, drawGlyphOrOptions = {}) {
    const ARGS = GlyphAtlasRules.normalizeDrawArguments(
      textOrRenderer,
      xOrText,
      yOrX,
      optionsOrY,
      drawGlyphOrOptions
    );
    const { text: TEXT, x: X, y: Y, options: OPTIONS, drawGlyph: DRAW_GLYPH } = ARGS;
    const { lineWidth: LINE_WIDTH = 1, strokeColor: STROKE_COLOR = OPTIONS.color ?? [0, 0, 0, 1] } = OPTIONS;
    GlyphAtlasRules.positive(LINE_WIDTH, "lineWidth");
    const CLAMPED_STROKE = GlyphAtlasRules.validateColor(STROKE_COLOR, "strokeColor");
    return this._draw(
      "stroke",
      TEXT,
      X,
      Y,
      {
        ...OPTIONS,
        color: CLAMPED_STROKE
      },
      DRAW_GLYPH,
      LINE_WIDTH
    );
  }
  _draw(operation, text, x, y, options, drawGlyph, lineWidth = 0) {
    this._live();
    GlyphAtlasRules.validateText(text);
    GlyphAtlasRules.finite(x, "x");
    GlyphAtlasRules.finite(y, "y");
    if (typeof drawGlyph !== "function") {
      throw new TypeError("drawGlyph callback is required");
    }
    const {
      fontSize: FONT_SIZE = this.unitsPerEm,
      align: ALIGN = "left",
      baseline: BASELINE = "alphabetic",
      color: COLOR = [1, 1, 1, 1]
    } = options;
    GlyphAtlasRules.positive(FONT_SIZE, "fontSize");
    GlyphAtlasRules.validateAlign(ALIGN);
    const CLAMPED_COLOR = GlyphAtlasRules.validateColor(COLOR, "color");
    const [RU, RV, RW, RH] = this.region.uvRect;
    const RESOLVED = this._resolve(text);
    const SCALE = FONT_SIZE / this.unitsPerEm;
    const ADVANCE = RESOLVED.reduce((sum, glyph) => sum + glyph.advance, 0) * SCALE;
    let penX = x - (ALIGN === "center" ? ADVANCE / 2 : ALIGN === "right" ? ADVANCE : 0);
    const BASELINE_Y = GlyphAtlasRules.baselineOffset(
      BASELINE,
      FONT_SIZE,
      this.unitsPerEm,
      this.ascent,
      this.descent,
      y
    );
    const OFFSETS = lineWidth ? [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1]
    ] : [[0, 0]];
    for (const GLYPH of RESOLVED) {
      if (GLYPH.width > 0 && GLYPH.height > 0) {
        const LEFT = penX + GLYPH.bearingX * SCALE;
        const TOP = BASELINE_Y - GLYPH.bearingY * SCALE;
        for (const [OX, OY] of OFFSETS) {
          drawGlyph({
            region: this.region,
            glyph: GLYPH,
            codePoint: GLYPH.codePoint,
            x: LEFT + OX * lineWidth,
            y: TOP + OY * lineWidth,
            width: GLYPH.width * SCALE,
            height: GLYPH.height * SCALE,
            u0: RU + GLYPH.x / this.width * RW,
            v0: RV + GLYPH.y / this.height * RH,
            u1: RU + (GLYPH.x + GLYPH.width) / this.width * RW,
            v1: RV + (GLYPH.y + GLYPH.height) / this.height * RH,
            color: CLAMPED_COLOR,
            operation: lineWidth ? "stroke" : operation
          });
        }
      }
      penX += GLYPH.advance * SCALE;
    }
    return {
      x: x - (ALIGN === "center" ? ADVANCE / 2 : ALIGN === "right" ? ADVANCE : 0),
      y: BASELINE_Y,
      width: ADVANCE,
      glyphCount: RESOLVED.length
    };
  }
  _resolve(text) {
    const RESULT = [];
    for (const CHARACTER of text) {
      let glyph = this.glyphs.get(CHARACTER.codePointAt(0));
      if (!glyph) {
        if (this.missingGlyph === "skip") {
          continue;
        }
        if (this.missingGlyph === "replacement") {
          glyph = this.glyphs.get(this.replacement.codePointAt(0));
        }
        if (!glyph) {
          throw new RangeError(`missing glyph U+${CHARACTER.codePointAt(0).toString(16).toUpperCase()}`);
        }
      }
      RESULT.push(glyph);
    }
    return RESULT;
  }
  _live() {
    if (this.disposed) {
      throw new Error("GlyphAtlas is disposed");
    }
  }
  /** Idempotently releases the atlas texture through its owning device. */
  dispose() {
    if (this.disposed) {
      return false;
    }
    this.disposed = true;
    if (this.device.state === "ready") {
      this.region.atlas.release(this.region);
    }
    this.region = null;
    return true;
  }
};

// modules/rendering/font-assets.js
var FontAssets = class _FontAssets {
  static exactKeys(value, keys, name) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
      throw new TypeError(`${name} has an unsupported schema`);
    }
  }
  static safeSource(source) {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new TypeError("font source is required");
    }
    _FontAssets.exactKeys(source, ["url", "version", "sha256", "bytes"], "font source");
    const URL_LOCAL = new URL(source.url);
    if (!["https:", "http:"].includes(URL_LOCAL.protocol) || URL_LOCAL.username || URL_LOCAL.password || URL_LOCAL.hash) {
      throw new TypeError("font URL must be an absolute HTTP(S) URL without credentials or fragment");
    }
    if (typeof source.version !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(source.version)) {
      throw new TypeError("font version must be an explicit immutable identifier");
    }
    if (typeof source.sha256 !== "string" || !SHA256.test(source.sha256)) {
      throw new TypeError("font SHA-256 is invalid");
    }
    if (!Number.isSafeInteger(source.bytes) || source.bytes < 1 || source.bytes > 8 * 1024 * 1024) {
      throw new RangeError("font asset byte length must be 1..8388608");
    }
    return Object.freeze({
      url: URL_LOCAL.href,
      version: source.version,
      sha256: source.sha256,
      bytes: source.bytes
    });
  }
  static async digest(bytes) {
    if (!globalThis.crypto?.subtle) {
      throw new Error("Web Crypto SHA-256 is required to load font assets");
    }
    const HASH = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(HASH)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  static decodeBase64(value) {
    if (typeof value !== "string" || value.length > 8 * 1024 * 1024 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
      throw new TypeError("font packed mask is invalid base64");
    }
    const BINARY = atob(value);
    const BYTES = new Uint8Array(BINARY.length);
    for (let index = 0; index < BINARY.length; index++) {
      BYTES[index] = BINARY.charCodeAt(index);
    }
    return BYTES;
  }
  static unpackMask(packed, expectedBytes) {
    const MASK = new Uint8Array(expectedBytes);
    let input = 0;
    let output = 0;
    while (input < packed.length) {
      const TOKEN = packed[input++];
      if (TOKEN < 128) {
        const LENGTH = TOKEN + 1;
        if (input + LENGTH > packed.length || output + LENGTH > MASK.length) {
          throw new Error("font PackBits literal exceeds declared bounds");
        }
        MASK.set(packed.subarray(input, input + LENGTH), output);
        input += LENGTH;
        output += LENGTH;
      } else {
        const LENGTH = (TOKEN & 127) + 3;
        if (input >= packed.length || output + LENGTH > MASK.length) {
          throw new Error("font PackBits run exceeds declared bounds");
        }
        MASK.fill(packed[input++], output, output + LENGTH);
        output += LENGTH;
      }
    }
    if (output !== MASK.length) {
      throw new Error("font PackBits decoded length does not match its declaration");
    }
    return MASK;
  }
  static async decodeAsset(bytes) {
    let asset;
    try {
      asset = JSON.parse(
        new TextDecoder("utf-8", {
          fatal: true
        }).decode(bytes)
      );
    } catch {
      throw new Error("font asset is not valid UTF-8 JSON");
    }
    _FontAssets.exactKeys(
      asset,
      ["format", "generatedBy", "provenance", "atlas", "glyphs", "missingCodePoints", "packedMaskBase64"],
      "font asset"
    );
    if (asset.format !== ASSET_FORMAT || asset.generatedBy !== "modules/rendering/scripts/generate-font-atlas.mjs") {
      throw new Error("font asset format or generator version is unsupported");
    }
    _FontAssets.exactKeys(
      asset.atlas,
      [
        "width",
        "height",
        "packing",
        "unitsPerEm",
        "ascent",
        "descent",
        "colorFormat",
        "maskDecodedBytes",
        "maskSHA256",
        "codec",
        "packedMaskBytes",
        "packedMaskSHA256",
        "base64EncodedBytes",
        "base64Characters",
        "runtimeRgbaBytes",
        "encodedJsonBytes"
      ],
      "font atlas"
    );
    const {
      width: WIDTH,
      height: HEIGHT,
      maskDecodedBytes: MASK_DECODED_BYTES,
      packedMaskBytes: PACKED_MASK_BYTES,
      runtimeRgbaBytes: RUNTIME_RGBA_BYTES
    } = asset.atlas;
    if (!Number.isSafeInteger(WIDTH) || !Number.isSafeInteger(HEIGHT) || WIDTH < 1 || HEIGHT < 1 || WIDTH * HEIGHT > 16777216 || MASK_DECODED_BYTES !== WIDTH * HEIGHT || RUNTIME_RGBA_BYTES !== WIDTH * HEIGHT * 4 || !Number.isSafeInteger(PACKED_MASK_BYTES) || PACKED_MASK_BYTES < 1 || asset.atlas.colorFormat !== "R8 glyph coverage mask; renderer expands to white RGBA bytes at startup" || asset.atlas.codec !== "PackBits RLE: literal token 0..127 is token+1 bytes; run token 128..255 repeats next byte (token&127)+3 times" || !SHA256.test(asset.atlas.maskSHA256) || !SHA256.test(asset.atlas.packedMaskSHA256)) {
      throw new Error("font atlas dimensions or encoding are invalid");
    }
    if (!asset.provenance || asset.provenance.font?.licenseSource !== "https://github.com/notofonts/noto-cjk" || !asset.provenance.font.license.includes("SIL Open Font License 1.1")) {
      throw new Error("font provenance or license is missing");
    }
    if (!Array.isArray(asset.missingCodePoints) || asset.missingCodePoints.length !== 0) {
      throw new Error("font asset contains missing glyphs");
    }
    if (!asset.glyphs || typeof asset.glyphs !== "object" || Array.isArray(asset.glyphs)) {
      throw new Error("font glyph inventory is invalid");
    }
    const GLYPH_KEYS = Object.keys(asset.glyphs);
    if (GLYPH_KEYS.length !== asset.provenance.uniqueCodePointCount || GLYPH_KEYS.length !== 750) {
      throw new Error("font glyph inventory differs from the published 750-codepoint version");
    }
    const PACKED = _FontAssets.decodeBase64(asset.packedMaskBase64);
    if (PACKED.length !== PACKED_MASK_BYTES || await _FontAssets.digest(PACKED) !== asset.atlas.packedMaskSHA256) {
      throw new Error("font packed mask hash or length is invalid");
    }
    const MASK = _FontAssets.unpackMask(PACKED, MASK_DECODED_BYTES);
    if (await _FontAssets.digest(MASK) !== asset.atlas.maskSHA256) {
      throw new Error("font decoded mask hash is invalid");
    }
    const DATA = new Uint8Array(RUNTIME_RGBA_BYTES);
    for (let index = 0, pixel = 0; index < MASK.length; index++, pixel += 4) {
      DATA[pixel] = 255;
      DATA[pixel + 1] = 255;
      DATA[pixel + 2] = 255;
      DATA[pixel + 3] = MASK[index];
    }
    return {
      width: WIDTH,
      height: HEIGHT,
      data: DATA,
      glyphs: asset.glyphs,
      unitsPerEm: asset.atlas.unitsPerEm,
      ascent: asset.atlas.ascent,
      descent: asset.atlas.descent
    };
  }
};
var ASSET_FORMAT = "budmori-glyph-atlas-v2-r8-packbits";
var SHA256 = /^[a-f0-9]{64}$/;
var ASSET_LOADS = /* @__PURE__ */ new Map();
var DEVICE_ATLASES = /* @__PURE__ */ new WeakMap();
function loadDecoded(source, onProgress, ...args) {
  return new DecodedFont().open(source, onProgress, ...args);
}
var DecodedFont = class {
  #onProgress;
  #entry;
  open(source, onProgress) {
    this.#onProgress = onProgress;
    const KEY = `${source.version}:${source.sha256}`;
    this.#entry = ASSET_LOADS.get(KEY);
    if (!this.#entry) {
      this.#entry = {
        listeners: /* @__PURE__ */ new Set(),
        progress: null,
        promise: null
      };
      const EMIT = (progress) => {
        this.#entry.progress = progress;
        for (const LISTENER of this.#entry.listeners) {
          LISTENER(progress);
        }
      };
      this.#entry.promise = (async () => {
        const RESPONSE = await fetch(source.url, {
          mode: "cors",
          credentials: "omit",
          cache: "force-cache"
        });
        if (!RESPONSE.ok || RESPONSE.type === "opaque") {
          throw new Error(`font request failed (${RESPONSE.status || RESPONSE.type})`);
        }
        const DECLARED_LENGTH = Number(RESPONSE.headers.get("content-length"));
        const TOTAL = Number.isSafeInteger(DECLARED_LENGTH) && DECLARED_LENGTH > 0 ? DECLARED_LENGTH : source.bytes;
        const READER = RESPONSE.body?.getReader();
        let bytes;
        if (READER) {
          const CHUNKS = [];
          let received = 0;
          while (true) {
            const { done: DONE, value: VALUE } = await READER.read();
            if (DONE) {
              break;
            }
            received += VALUE.byteLength;
            if (received > source.bytes) {
              await READER.cancel();
              throw new Error("font response exceeds its pinned byte length");
            }
            CHUNKS.push(VALUE);
            EMIT({
              phase: "download",
              loaded: received,
              total: TOTAL
            });
          }
          bytes = new Uint8Array(received);
          let offset = 0;
          for (const CHUNK of CHUNKS) {
            bytes.set(CHUNK, offset);
            offset += CHUNK.byteLength;
          }
        } else {
          bytes = new Uint8Array(await RESPONSE.arrayBuffer());
          EMIT({
            phase: "download",
            loaded: bytes.byteLength,
            total: TOTAL
          });
        }
        if (bytes.byteLength !== source.bytes) {
          throw new Error(
            `font byte length mismatch: expected ${source.bytes}, received ${bytes.byteLength}`
          );
        }
        EMIT({
          phase: "verify",
          loaded: bytes.byteLength,
          total: source.bytes
        });
        if (await FontAssets.digest(bytes) !== source.sha256) {
          throw new Error("font asset SHA-256 mismatch");
        }
        EMIT({
          phase: "decode",
          loaded: 0,
          total: 1
        });
        const DECODED = await FontAssets.decodeAsset(bytes);
        EMIT({
          phase: "decode",
          loaded: 1,
          total: 1
        });
        return DECODED;
      })();
      ASSET_LOADS.set(KEY, this.#entry);
      this.#entry.promise.catch(() => {
        if (ASSET_LOADS.get(KEY) === this.#entry) {
          ASSET_LOADS.delete(KEY);
        }
      });
    }
    if (this.#onProgress) {
      this.#entry.listeners.add(this.#onProgress);
      if (this.#entry.progress) {
        (0, this.#onProgress)(this.#entry.progress);
      }
    }
    return {
      promise: this.#entry.promise,
      unsubscribe: this.#unsubscribe
    };
  }
  #unsubscribe = () => this.#entry.listeners.delete(this.#onProgress);
};
function acquireAtlas(device, source, decoded, ...args) {
  return new AtlasLease().open(device, source, decoded, ...args);
}
var AtlasLease = class {
  #entries;
  #key;
  #entry;
  #released;
  open(device, source, decoded) {
    this.#entries = DEVICE_ATLASES.get(device);
    if (!this.#entries) {
      this.#entries = /* @__PURE__ */ new Map();
      DEVICE_ATLASES.set(device, this.#entries);
    }
    this.#key = `${source.version}:${source.sha256}`;
    this.#entry = this.#entries.get(this.#key);
    if (!this.#entry) {
      this.#entry = {
        references: 0,
        atlas: null
      };
      this.#entry.atlas = new GlyphAtlas(device, {
        ...decoded,
        missingGlyph: "error"
      });
      this.#entries.set(this.#key, this.#entry);
    }
    this.#entry.references++;
    this.#released = false;
    return {
      atlas: this.#entry.atlas,
      release: this.#release
    };
  }
  #release = () => {
    if (this.#released) {
      return false;
    }
    this.#released = true;
    if (--this.#entry.references === 0 && this.#entries.get(this.#key) === this.#entry) {
      this.#entry.atlas.dispose();
      this.#entries.delete(this.#key);
    }
    return true;
  };
};
var FontAssetLoader = class {
  constructor(device, source, { signal, onProgress } = {}) {
    if (!device || typeof device.createTexture !== "function") {
      throw new TypeError("a live WebGLDevice is required");
    }
    if (onProgress !== void 0 && typeof onProgress !== "function") {
      throw new TypeError("onProgress must be a function");
    }
    this.device = device;
    this.source = FontAssets.safeSource(source);
    this.state = "loading";
    this.error = null;
    this.atlas = null;
    this.progress = {
      phase: "download",
      loaded: 0,
      total: this.source.bytes
    };
    this._onProgress = onProgress;
    this._signal = signal;
    this._cancelled = false;
    this._lease = null;
    this.ready = this._start();
  }
  _emit(progress) {
    this.progress = progress;
    try {
      this._onProgress?.(progress);
    } catch {
    }
  }
  async _start() {
    let unsubscribe = null;
    let abortListener = null;
    try {
      if (this._signal?.aborted) {
        throw new DOMException("Font loading aborted", "AbortError");
      }
      const LOADED = loadDecoded(this.source, (progress) => this._emit(progress));
      unsubscribe = LOADED.unsubscribe;
      const CANCELLATION = new Promise((_, reject) => {
        this._rejectCancel = reject;
        if (this._signal) {
          abortListener = () => reject(new DOMException("Font loading aborted", "AbortError"));
          this._signal.addEventListener("abort", abortListener, {
            once: true
          });
        }
      });
      const DECODED = await Promise.race([LOADED.promise, CANCELLATION]);
      if (this._cancelled || this.state === "disposed") {
        throw new DOMException("Font loading aborted", "AbortError");
      }
      this._lease = acquireAtlas(this.device, this.source, DECODED);
      this.atlas = this._lease.atlas;
      this.state = "ready";
      this._emit({
        phase: "ready",
        loaded: this.source.bytes,
        total: this.source.bytes
      });
      return this.atlas;
    } catch (error) {
      if (this._cancelled || error?.name === "AbortError") {
        this.state = this.state === "disposed" ? "disposed" : "cancelled";
      } else {
        this.state = "error";
        this.error = error instanceof Error ? error : new Error(String(error));
      }
      this._emit({
        phase: this.state,
        loaded: this.progress.loaded,
        total: this.progress.total,
        ...this.error ? {
          error: this.error.message
        } : {}
      });
      throw error;
    } finally {
      unsubscribe?.();
      if (abortListener) {
        this._signal.removeEventListener("abort", abortListener);
      }
      this._rejectCancel = null;
    }
  }
  cancel() {
    if (this.state !== "loading") {
      return false;
    }
    this._cancelled = true;
    this._rejectCancel?.(new DOMException("Font loading aborted", "AbortError"));
    return true;
  }
  dispose() {
    if (this.state === "disposed") {
      return false;
    }
    if (this.state === "loading") {
      this.cancel();
    }
    this._lease?.release();
    this._lease = null;
    this.atlas = null;
    this.state = "disposed";
    this._emit({
      phase: "disposed",
      loaded: this.progress.loaded,
      total: this.progress.total
    });
    return true;
  }
};

// modules/rendering/data-png.js
var DataPng = class _DataPng {
  static paeth(a, b, c) {
    const P = a + b - c;
    const A = Math.abs(P - a), B = Math.abs(P - b), C = Math.abs(P - c);
    return A <= B && A <= C ? a : B <= C ? b : c;
  }
  static async inflate(chunks, length) {
    const READER = new Blob(chunks).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
    const DATA = new Uint8Array(length);
    let offset = 0;
    try {
      while (true) {
        const { value: VALUE, done: DONE } = await READER.read();
        if (DONE) {
          break;
        }
        if (offset + VALUE.length > length) {
          await READER.cancel();
          throw new RangeError("PNG data exceeds its declared dimensions");
        }
        DATA.set(VALUE, offset);
        offset += VALUE.length;
      }
    } finally {
      READER.releaseLock();
    }
    if (offset !== length) {
      throw new RangeError("Incomplete PNG image data");
    }
    return DATA;
  }
  // A deliberately limited PNG data-map contract: 8-bit, non-interlaced grayscale/RGB/GA/RGBA.
  // Ancillary color metadata is ignored because the bytes already represent authored linear values.
  static async decodeDataPng(buffer) {
    const BYTES = new Uint8Array(buffer);
    const VIEW = new DataView(buffer);
    if (!SIGNATURE.every((value, i) => BYTES[i] === value)) {
      throw new TypeError("Expected PNG data map");
    }
    const CHUNKS = [];
    let width = 0, height = 0, channels = 0, ended = false;
    for (let offset = 8; offset + 12 <= BYTES.length; ) {
      const LENGTH = VIEW.getUint32(offset);
      const START = offset + 8;
      const END = START + LENGTH;
      if (END + 4 > BYTES.length) {
        throw new RangeError("Truncated PNG chunk");
      }
      const TYPE = String.fromCharCode(...BYTES.subarray(offset + 4, START));
      if (TYPE === "IHDR") {
        if (offset !== 8 || LENGTH !== 13) {
          throw new TypeError("Invalid PNG header");
        }
        width = VIEW.getUint32(START);
        height = VIEW.getUint32(START + 4);
        const COLOR = BYTES[START + 9];
        channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[COLOR];
        if (!width || !height || width * height > MAX_PIXELS || BYTES[START + 8] !== 8 || !channels || BYTES[START + 10] !== 0 || BYTES[START + 11] !== 0 || BYTES[START + 12] !== 0) {
          throw new TypeError("PNG data maps require non-interlaced 8-bit grayscale, RGB, GA or RGBA");
        }
      } else if (!channels) {
        throw new TypeError("Missing PNG header");
      } else if (TYPE === "IDAT") {
        CHUNKS.push(BYTES.subarray(START, END));
      } else if (TYPE === "IEND") {
        if (LENGTH !== 0 || END + 4 !== BYTES.length) {
          throw new TypeError("Invalid PNG end");
        }
        ended = true;
        break;
      } else if (TYPE === "tRNS" || TYPE !== "PLTE" && /^[A-Z]/.test(TYPE)) {
        throw new TypeError("Unsupported PNG data-map chunk: " + TYPE);
      }
      offset = END + 4;
    }
    if (!ended || !CHUNKS.length) {
      throw new TypeError("Incomplete PNG data map");
    }
    const STRIDE2 = width * channels;
    const FILTERED = await _DataPng.inflate(CHUNKS, height * (STRIDE2 + 1));
    const PIXELS = new Uint8Array(width * height * 4);
    const ROW = new Uint8Array(STRIDE2);
    const PREVIOUS = new Uint8Array(STRIDE2);
    for (let y = 0; y < height; y++) {
      const OFFSET = y * (STRIDE2 + 1);
      const FILTER = FILTERED[OFFSET];
      if (FILTER > 4) {
        throw new TypeError("Invalid PNG row filter");
      }
      for (let x = 0; x < STRIDE2; x++) {
        const A = x >= channels ? ROW[x - channels] : 0;
        const B = PREVIOUS[x];
        const C = x >= channels ? PREVIOUS[x - channels] : 0;
        let predictor = 0;
        if (FILTER === 1) {
          predictor = A;
        } else if (FILTER === 2) {
          predictor = B;
        } else if (FILTER === 3) {
          predictor = A + B >> 1;
        } else if (FILTER === 4) {
          predictor = _DataPng.paeth(A, B, C);
        }
        ROW[x] = FILTERED[OFFSET + 1 + x] + predictor;
      }
      for (let x = 0; x < width; x++) {
        const SRC = x * channels;
        const DST = (y * width + x) * 4;
        PIXELS[DST] = ROW[SRC];
        PIXELS[DST + 1] = channels < 3 ? ROW[SRC] : ROW[SRC + 1];
        PIXELS[DST + 2] = channels < 3 ? ROW[SRC] : ROW[SRC + 2];
        PIXELS[DST + 3] = channels === 2 || channels === 4 ? ROW[SRC + channels - 1] : 255;
      }
      PREVIOUS.set(ROW);
    }
    return { width, height, data: PIXELS };
  }
};
var DECODE_DATA_PNG = DataPng.decodeDataPng;
var SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
var MAX_PIXELS = 4096 * 4096;

// modules/rendering/pbr-atlas.js
var PbrAtlasRules = class _PbrAtlasRules {
  static async fetchAsset(url) {
    const RESPONSE = await fetch(url);
    if (!RESPONSE.ok) {
      throw new Error("PBR asset unavailable: " + url + " (" + RESPONSE.status + ")");
    }
    return RESPONSE;
  }
  static async loadColorImage(url) {
    const IMAGE = new Image();
    IMAGE.crossOrigin = "anonymous";
    IMAGE.src = url;
    await IMAGE.decode();
    const CANVAS = document.createElement("canvas");
    CANVAS.width = IMAGE.naturalWidth;
    CANVAS.height = IMAGE.naturalHeight;
    const CONTEXT = CANVAS.getContext("2d", { willReadFrequently: true });
    CONTEXT.drawImage(IMAGE, 0, 0);
    const DATA = CONTEXT.getImageData(0, 0, CANVAS.width, CANVAS.height).data;
    return {
      image: IMAGE,
      plane: { width: CANVAS.width, height: CANVAS.height, data: new Uint8Array(DATA.buffer) }
    };
  }
  static async loadDataMap(url) {
    const RESPONSE = await _PbrAtlasRules.fetchAsset(url);
    return DECODE_DATA_PNG(await RESPONSE.arrayBuffer());
  }
  static assertAligned(plane, width, height, name) {
    if (!plane || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || plane.width !== width || plane.height !== height || !(plane.data instanceof Uint8Array || plane.data instanceof Uint8ClampedArray) || plane.data.length !== width * height * 4) {
      throw new TypeError("PBR atlas map size or byte plane mismatch: " + name);
    }
  }
  /** Decode color art normally; preserve numeric data maps byte-for-byte, including RGB under zero alpha. */
  static async loadPbrMaps({ albedo, normal, ormh, orm, height, emissive, onLoad } = {}) {
    if (!albedo || ormh && (orm || height) || height && !orm) {
      throw new TypeError("Supply albedo and either packed ORMH or split ORM/Height");
    }
    const COLOR = _PbrAtlasRules.loadColorImage(albedo).then((result) => {
      onLoad?.("albedo");
      return result;
    });
    const DATA = Object.entries({ normal, ormh, orm, height, emissive }).filter(([, url]) => url != null);
    const [ALBEDO, LOADED] = await Promise.all([
      COLOR,
      Promise.all(
        DATA.map(async ([name, url]) => {
          const PLANE = await _PbrAtlasRules.loadDataMap(url);
          onLoad?.(name);
          return [name, PLANE];
        })
      )
    ]);
    const MAPS = Object.fromEntries(LOADED);
    const TEXTURES = { albedo: ALBEDO.plane };
    for (const [NAME, PLANE] of LOADED) {
      _PbrAtlasRules.assertAligned(PLANE, ALBEDO.plane.width, ALBEDO.plane.height, NAME);
    }
    for (const NAME of ["normal", "ormh", "emissive"]) {
      if (MAPS[NAME]) {
        TEXTURES[NAME] = MAPS[NAME];
      }
    }
    if (MAPS.orm) {
      const PLANE = MAPS.orm;
      for (let i = 0; i < PLANE.data.length; i += 4) {
        PLANE.data[i + 3] = MAPS.height?.data[i] ?? 0;
      }
      TEXTURES.ormh = PLANE;
    }
    return { image: ALBEDO.image, textures: TEXTURES };
  }
  static objectRecord(value) {
    return value && typeof value === "object" && !Array.isArray(value);
  }
  static async loadPbrAtlas(renderer, { mapping, factors, ...sources } = {}) {
    const HEADER = typeof mapping === "string" || mapping instanceof URL ? _PbrAtlasRules.fetchAsset(mapping).then((response) => response.json()).then((result) => {
      sources.onLoad?.("mapping");
      return result;
    }) : mapping;
    const [MAPPING, MAPS] = await Promise.all([HEADER, _PbrAtlasRules.loadPbrMaps(sources)]);
    return createPbrAtlas(renderer, { ...MAPS, mapping: MAPPING, factors });
  }
};
var LOAD_PBR_MAPS = PbrAtlasRules.loadPbrMaps;
var LOAD_PBR_ATLAS = PbrAtlasRules.loadPbrAtlas;
function createPbrAtlas(renderer, ...args) {
  return new PbrAtlas().open(renderer, ...args);
}
var PbrAtlas = class {
  #renderer;
  #image;
  #registry;
  #material;
  #disposed;
  open(renderer, { textures, mapping, factors, image } = {}) {
    this.#renderer = renderer;
    this.#image = image;
    if (!PbrAtlasRules.objectRecord(mapping) || !PbrAtlasRules.objectRecord(mapping.frames) || !textures?.albedo) {
      throw new TypeError("PBR atlas requires a mapping with named frames and albedo");
    }
    const { width: WIDTH, height: HEIGHT, frames: FRAMES, keys: KEYS = {} } = mapping;
    for (const [NAME, PLANE] of Object.entries(textures)) {
      PbrAtlasRules.assertAligned(PLANE, WIDTH, HEIGHT, NAME);
    }
    if (!PbrAtlasRules.objectRecord(KEYS) || !Object.keys(FRAMES).length) {
      throw new TypeError("PBR atlas requires nonempty frames and valid aliases");
    }
    this.#registry = /* @__PURE__ */ new Map();
    for (const [NAME, PART] of Object.entries(FRAMES)) {
      const FRAME = PART?.frame, PIVOT = PART?.pivot;
      if (!NAME || !Array.isArray(FRAME) || FRAME.length !== 4 || ![...FRAME].every(Number.isSafeInteger) || !Array.isArray(PIVOT) || PIVOT.length !== 2 || ![...PIVOT].every(Number.isFinite) || FRAME[0] < 0 || FRAME[1] < 0 || FRAME[2] < 1 || FRAME[3] < 1 || FRAME[0] + FRAME[2] > WIDTH || FRAME[1] + FRAME[3] > HEIGHT) {
        throw new RangeError("Invalid PBR atlas frame: " + NAME);
      }
      this.#registry.set(NAME, {
        frame: Object.freeze([...FRAME]),
        x: -PIVOT[0],
        y: -PIVOT[1],
        width: FRAME[2],
        height: FRAME[3]
      });
    }
    for (const [NAME, TARGET] of Object.entries(KEYS)) {
      const VALID_TARGET = typeof TARGET === "string" && Object.hasOwn(FRAMES, TARGET);
      if (!NAME || !VALID_TARGET || this.#registry.has(NAME) && NAME !== TARGET) {
        throw new TypeError("Invalid PBR atlas alias: " + NAME);
      }
      this.#registry.set(NAME, this.#registry.get(TARGET));
    }
    this.#material = this.#renderer.createMaterial({ textures, factors });
    for (const PART of new Set(this.#registry.values())) {
      PART.material = this.#material;
      Object.freeze(PART);
    }
    this.#disposed = false;
    return Object.freeze({
      image: this.#image,
      material: this.#material,
      names: Object.freeze([...this.#registry.keys()]),
      get: this.#get,
      dispose: this.#dispose
    });
  }
  #get = (name) => {
    if (this.#disposed || !this.#registry.has(name)) {
      throw new Error("Unprepared PBR atlas frame: " + name);
    }
    return this.#registry.get(name);
  };
  #dispose = () => {
    if (!this.#disposed) {
      this.#renderer.releaseMaterial(this.#material);
      this.#registry.clear();
      this.#disposed = true;
    }
  };
};

// modules/rendering/pbr2d-shader.js
var Pbr2dShader = class {
  static pbr2dVertex(posed = false, heightLighting = false, materialTable = false, canvasComposite = false) {
    return `#version 300 es
precision highp float;
${heightLighting ? "#define HEIGHT_LIGHTING 1" : ""}
${materialTable ? "#define MATERIAL_TABLE 1" : ""}
in vec2 a_corner;
in vec4 i_axes;
in vec4 i_origin;
#ifdef MATERIAL_TABLE
${TABLE_VERTEX_INPUTS}
#else
in vec4 i_albedo;
in vec4 i_normal;
in vec4 i_ormh;
in vec4 i_emissive;
in vec4 i_layers;
in vec4 i_color;
in vec4 i_pbr;
in vec4 i_emission;
#ifdef HEIGHT_LIGHTING
in vec2 i_relief;
#endif
#endif
#ifdef HEIGHT_LIGHTING
flat out vec3 v_relief;
#endif
${posed ? "in vec4 i_localRect; in vec2 i_poseRef;" : ""}
uniform mat3 u_projection;
out vec2 v_corner;
out vec3 v_world;
flat out vec4 v_normalBasis;
flat out vec4 v_albedo;
flat out vec4 v_normal;
flat out vec4 v_ormh;
flat out vec4 v_emissive;
flat out vec4 v_layers;
flat out vec4 v_color;
flat out vec4 v_pbr;
flat out vec4 v_emission;
${posed ? POSE_PROGRAM_FUNCTIONS : ""}
void main() {
    mat2 axes = mat2(i_axes.xy, i_axes.zw);
    vec2 origin = i_origin.xy;
    float opacity = i_origin.w;
    ${posed ? POSED_TRANSFORM : ""}
    vec2 world = axes * a_corner + origin;
    vec3 clip = u_projection * vec3(world, 1.0);
    gl_Position = vec4(clip.xy, ${canvasComposite ? "i_origin.z * clip.z" : "0.0"}, clip.z);
    v_world = vec3(world, ${canvasComposite ? "0.0" : "i_origin.z"});
    v_corner = a_corner;
    // Inverse transpose of the sprite's linear transform. Geometric-mean Z scale cancels uniform scale.
    float det = determinant(axes);
    v_normalBasis = abs(det) > 0.00000001
        ? vec4(axes[1].y, -axes[1].x, -axes[0].y, axes[0].x) * (sqrt(abs(det)) / det)
        : vec4(1.0, 0.0, 0.0, 1.0);
    #ifdef MATERIAL_TABLE
    // PERF: at most 6 texelFetch per vertex (+1 for relief). No material read in the fragment loop.
    // Map origins are exact pixel coordinates; all maps share the same crop and dimensions.
    vec4 colorOrigins = materialAt(0);
    vec4 dataOrigins = materialAt(1);
    vec4 i_albedo = mapRect(colorOrigins.xy, u_colorTexel);
    vec4 i_emissive = mapRect(colorOrigins.zw, u_colorTexel);
    vec4 i_normal = mapRect(dataOrigins.xy, u_dataTexel);
    vec4 i_ormh = mapRect(dataOrigins.zw, u_dataTexel);
    vec4 i_layers = materialAt(2);
    vec4 i_color = materialAt(3);
    vec4 i_pbr = materialAt(4);
    vec4 i_emission = materialAt(5);
    i_emission.a *= i_materialRef.y;
    #ifdef HEIGHT_LIGHTING
    vec2 i_relief = materialAt(6).xy;
    #endif
    #endif
    #ifdef HEIGHT_LIGHTING
    v_relief = vec3(sqrt(abs(det)), i_relief);
    #endif
    v_albedo = i_albedo;
    v_normal = i_normal;
    v_ormh = i_ormh;
    v_emissive = i_emissive;
    v_layers = i_layers;
    v_color = vec4(i_color.rgb, i_color.a * opacity);
    v_pbr = i_pbr;
    v_emission = i_emission;
}
`;
  }
  // Dedicated heightfield vertex: no normal basis, normal/emission rectangles or BRDF data.
  static pbr2dWorldVertex(posed = false, materialTable = false) {
    return `#version 300 es
precision highp float;
${materialTable ? "#define MATERIAL_TABLE 1" : ""}
in vec2 a_corner;
in vec4 i_axes;
in vec4 i_origin;
#ifdef MATERIAL_TABLE
${TABLE_VERTEX_INPUTS}
#else
in vec4 i_albedo;
in vec4 i_ormh;
in vec4 i_caster;
#endif
${posed ? "in vec4 i_localRect; in vec2 i_poseRef;" : ""}
uniform mat3 u_projection;
out vec2 v_corner;
out vec3 v_world;
flat out vec4 v_albedo;
flat out vec4 v_ormh;
flat out vec4 v_layers;
flat out vec4 v_color;
flat out vec3 v_relief;
${posed ? POSE_PROGRAM_FUNCTIONS : ""}
void main() {
    mat2 axes = mat2(i_axes.xy, i_axes.zw);
    vec2 origin = i_origin.xy;
    float opacity = i_origin.w;
    ${posed ? POSED_TRANSFORM : ""}
    vec2 world = axes * a_corner + origin;
    vec3 clip = u_projection * vec3(world, 1.0);
    gl_Position = vec4(clip.xy, 0.0, clip.z);
    v_world = vec3(world, i_origin.z);
    v_corner = a_corner;
    float size = sqrt(abs(determinant(axes)));
    #ifdef MATERIAL_TABLE
    // Five table texels: color origin, data origin, layers, alpha, height. Never read emission/BRDF.
    v_albedo = mapRect(materialAt(0).xy, u_colorTexel);
    v_ormh = mapRect(materialAt(1).zw, u_dataTexel);
    v_layers = materialAt(2);
    v_color = vec4(0.0, 0.0, 0.0, materialAt(3).a * opacity);
    v_relief = vec3(size, materialAt(6).x, 0.0);
    #else
    v_albedo = i_albedo;
    v_ormh = i_ormh;
    v_layers = vec4(i_caster.x, -1.0, i_caster.y, -1.0);
    v_color = vec4(0.0, 0.0, 0.0, i_caster.z * opacity);
    v_relief = vec3(size, i_caster.w, 0.0);
    #endif
}
`;
  }
  // #define is bounded at pipeline creation, never a new shader variant per material or per light count.
  static pbr2dFragment(maxLights, heightLighting = false, maxShadowSteps = 0, maxWorldSteps = 0, model = "pbr", tiled = false, spotLights = false, environment = false, canvasComposite = false) {
    if (model === "unlit") {
      return UNLIT_FRAGMENT;
    }
    return `#version 300 es
precision highp float;
precision highp sampler2DArray;
${model === "lit" ? "#define SIMPLE_LIT 1" : ""}
${model === "relief" ? "#define SPRITE_RELIEF 1" : ""}
${tiled ? "#define TILED_LIGHTS 1\nprecision highp int;" : ""}
${spotLights ? "#define SPOT_LIGHTS 1" : ""}
${environment ? "#define ENVIRONMENT_LIGHTING 1" : ""}
#define MAX_LIGHTS ${maxLights}
${heightLighting ? "#define HEIGHT_LIGHTING 1" : ""}
#define MAX_SHADOW_STEPS ${maxShadowSteps}
#define MAX_WORLD_STEPS ${maxWorldSteps}
const float PI = 3.141592653589793;
uniform sampler2DArray u_colors;
uniform sampler2DArray u_data;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
uniform vec3 u_ambient;
${canvasComposite ? "uniform float u_canvasAlphaCutoff;" : ""}
#ifdef ENVIRONMENT_LIGHTING
uniform vec4 u_envSharp;
uniform vec4 u_envBlur;
uniform vec3 u_envInfo; // intensity, sharp layer, blurred layer (-1 = diffuse fallback)
uniform vec3 u_envDiffuse;
#endif
uniform int u_lightCount;
uniform vec4 u_lightPositionRadius[MAX_LIGHTS];
uniform vec4 u_lightColorType[MAX_LIGHTS];
#ifdef SPOT_LIGHTS
uniform vec4 u_spotAxisOuter[MAX_LIGHTS];
uniform float u_spotInner[MAX_LIGHTS];
#endif
#ifdef TILED_LIGHTS
uniform highp sampler2D u_tileMasks;
uniform float u_tileSize;
uniform int u_useTiles;
// GLSL ES 300 bitwise ops only. Iterate set bits in source order without requiring findLSB extensions.
int firstTileLight(uint bits) {
    int index = 0;
    if ((bits & 65535u) == 0u) { bits >>= 16u; index += 16; }
    if ((bits & 255u) == 0u) { bits >>= 8u; index += 8; }
    if ((bits & 15u) == 0u) { bits >>= 4u; index += 4; }
    if ((bits & 3u) == 0u) { bits >>= 2u; index += 2; }
    if ((bits & 1u) == 0u) index += 1;
    return index;
}
#endif
in vec2 v_corner;
in vec3 v_world;
flat in vec4 v_normalBasis;
flat in vec4 v_albedo;
flat in vec4 v_normal;
flat in vec4 v_ormh;
flat in vec4 v_emissive;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec4 v_pbr;
flat in vec4 v_emission;
#ifdef HEIGHT_LIGHTING
flat in vec3 v_relief;
uniform float u_heightStrength;
#endif
#if MAX_SHADOW_STEPS > 0
uniform int u_shadowSteps;
uniform float u_shadowBias;
#endif
#if MAX_WORLD_STEPS > 0
uniform highp sampler2D u_worldMap;
uniform vec4 u_worldBounds;
uniform vec4 u_worldSettings; // maxHeight, bias (world units), shadow strength, unused
uniform int u_worldSteps;
#endif
out vec4 fragColor;

vec3 atlasUVAt(vec4 rect, float layer, vec2 texel, vec2 corner) {
    // Clamp within the selected sprite-sheet frame, including bilinear samples at its edges.
    vec2 margin = texel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
vec3 atlasUV(vec4 rect, float layer, vec2 texel) {
    return atlasUVAt(rect, layer, texel, v_corner);
}
#ifndef SIMPLE_LIT
float geometryTerm(float cosine, float k) {
    return cosine / max(cosine * (1.0 - k) + k, 0.0001);
}
vec3 fresnel(float cosine, vec3 f0) {
    return f0 + (1.0 - f0) * pow(1.0 - cosine, 5.0);
}
#endif
#if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
float edgeTravel(float p, float speed) {
    if (abs(speed) < 0.000001) return 1e9;
    return ((speed > 0.0 ? 1.0 : 0.0) - p) / speed;
}
#endif
#if MAX_SHADOW_STEPS > 0
float reliefVisibility(float surfaceHeight, float reliefRatio, vec3 l, float lightTravel) {
    if (u_shadowSteps == 0 || reliefRatio <= 0.0 || v_relief.z <= 0.0 || v_relief.x <= 0.000001) return 1.0;
    // v_normalBasis = sqrt(abs(det(A))) * inverseTranspose(A).
    // Its transpose maps travel in geometric-mean sprite units back to local UV, even when mirrored or posed.
    vec2 uvRate = transpose(mat2(v_normalBasis.xy, v_normalBasis.zw)) * l.xy;
    if (dot(uvRate, uvRate) < 0.0000000001) return 1.0;
    float rise = l.z / reliefRatio;
    float limit = min(lightTravel / v_relief.x,
        min(edgeTravel(v_corner.x, uvRate.x), edgeTravel(v_corner.y, uvRate.y)));
    if (rise > 0.000001) limit = min(limit, (1.0 - surfaceHeight) / rise);
    if (limit <= 0.0) return 1.0;
    // PERF: at most shadowSteps additional ORMH reads per selected light; no extra draw or texture.
    // End at the frame edge, height ceiling or point light, so we never sample a neighboring atlas frame.
    float stepSize = limit / float(u_shadowSteps);
    for (int i = 0; i < MAX_SHADOW_STEPS; ++i) {
        if (i >= u_shadowSteps) break;
        float t = (float(i) + 0.5) * stepSize;
        vec2 corner = v_corner + uvRate * t;
        float blocker = textureLod(u_data, atlasUVAt(v_ormh, v_layers.z, u_dataTexel, corner), 0.0).a;
        // Zero is the base plane, including transparent padding. Only raised relief occludes this local ray.
        if (blocker > max(0.0, surfaceHeight + rise * t) + u_shadowBias) return 1.0 - v_relief.z;
    }
    return 1.0;
}
#endif
#if MAX_WORLD_STEPS > 0
float worldVisibility(vec3 surface, vec3 l, float lightTravel) {
    vec2 uv = (surface.xy - u_worldBounds.xy) / u_worldBounds.zw;
    uv.y = 1.0 - uv.y;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 1.0;
    float maxHeight = u_worldSettings.x;
    float bias = max(u_worldSettings.y, maxHeight / 255.0);
    if (surface.z + bias >= maxHeight && l.z >= 0.0) return 1.0;
    vec2 rate = l.xy / u_worldBounds.zw;
    rate.y = -rate.y;
    float limit = min(lightTravel, min(edgeTravel(uv.x, rate.x), edgeTravel(uv.y, rate.y)));
    if (l.z > 0.000001) limit = min(limit, (maxHeight - surface.z) / l.z);
    if (limit <= 0.0) return 1.0;
    // PERF: fixed number of additional nearest reads, no per-light caster draw.
    // The map stores the highest surface at XY; it is not a multilayer/volume shadow map.
    float stepSize = limit / float(u_worldSteps);
    for (int i = 0; i < MAX_WORLD_STEPS; ++i) {
        if (i >= u_worldSteps) break;
        float t = (float(i) + 0.5) * stepSize;
        float blocker = textureLod(u_worldMap, clamp(uv + rate * t, 0.0, 1.0), 0.0).r;
        if (blocker > 0.0 && blocker * maxHeight > surface.z + l.z * t + bias) {
            return 1.0 - u_worldSettings.z;
        }
    }
    return 1.0;
}
#endif
void main() {
    // PERF: one mandatory texture read; reject transparent pixels before optional maps and the light loop.
    vec4 sampleColor = texture(u_colors, atlasUV(v_albedo, v_layers.x, u_colorTexel));
    float opacity = sampleColor.a * v_color.a;
    if (opacity <= 0.0${canvasComposite ? " || opacity < u_canvasAlphaCutoff" : ""}) discard;
    // Albedo is premultiplied in linear space BEFORE being encoded for the sRGB texture.
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.00001) * v_color.rgb;
    vec3 n = vec3(0.0, 0.0, 1.0);
    if (v_layers.y >= 0.0) {
        vec3 local = texture(u_data, atlasUV(v_normal, v_layers.y, u_dataTexel)).rgb * 2.0 - 1.0;
        // Normal maps use +Y up; the authored sprite and world coordinate axes use +Y down.
        vec2 xy = mat2(v_normalBasis.xy, v_normalBasis.zw) * vec2(local.x, -local.y);
        n = normalize(vec3(xy * v_pbr.x, max(local.z, 0.001)));
    }
    vec3 surfacePosition = v_world;
    #ifdef HEIGHT_LIGHTING
    vec4 orm = vec4(1.0, 1.0, 1.0, 0.0);
    if (v_layers.z >= 0.0) {
        orm = texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel));
    }
    // Reuse ORM's alpha: adjust only the lighting position, not geometry, silhouette or depth order.
    float reliefRatio = v_relief.y * u_heightStrength;
    surfacePosition.z += orm.a * reliefRatio * v_relief.x;
    #else
    vec3 orm = vec3(1.0);
    if (v_layers.z >= 0.0) {
        orm = texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel)).rgb;
    }
    #endif
    float ao = mix(1.0, orm.r, v_pbr.y);
    float roughness = clamp(orm.g * v_pbr.z, 0.045, 1.0);
    float metal = clamp(orm.b * v_pbr.w, 0.0, 1.0);
    vec3 f0 = mix(vec3(0.04), base, metal);
    #ifdef SPRITE_RELIEF
    // Albedo anchors the painted color. AO adds detail instead of re-lighting its baked shadows.
    vec3 radiance = u_ambient * base * mix(1.0, ao, 0.22);
    #else
    vec3 radiance = u_ambient * base * ao * (1.0 - metal);
    #endif
    const vec3 view = vec3(0.0, 0.0, 1.0);
    #ifdef ENVIRONMENT_LIGHTING
    // PERF: fixed-view approximate IBL, one or two atlas reads once per pixel, independent of light count.
    if (u_envInfo.x > 0.0) {
        vec3 reflectedEnv = reflect(-view, n);
        float longitude = abs(reflectedEnv.x) + abs(reflectedEnv.z) > 0.00001
            ? atan(reflectedEnv.x, reflectedEnv.z) / (2.0 * PI) + 0.5 : 0.5;
        vec2 envUv = vec2(longitude, acos(clamp(-reflectedEnv.y, -1.0, 1.0)) / PI);
        vec3 blurredEnv = u_envDiffuse;
        if (u_envInfo.z >= 0.0) {
            blurredEnv = texture(u_colors, atlasUVAt(u_envBlur, u_envInfo.z, u_colorTexel, envUv)).rgb;
        }
        vec3 envSpec = blurredEnv;
        if (roughness < 1.0) {
            vec3 sharpEnv = texture(u_colors, atlasUVAt(u_envSharp, u_envInfo.y, u_colorTexel, envUv)).rgb;
            envSpec = mix(sharpEnv, blurredEnv, roughness * roughness);
        }
        float edge = 1.0 - max(dot(n, view), 0.0);
        float edge2 = edge * edge;
        vec3 fEnv = f0 + (max(vec3(1.0 - roughness), f0) - f0) * edge2 * edge2 * edge;
        vec3 envDiffuse = u_envDiffuse * base * (1.0 - metal) * (1.0 - fEnv);
        radiance += (envDiffuse + envSpec * fEnv) * (ao * u_envInfo.x);
    }
    #endif
    #ifdef SIMPLE_LIT
    // PERF: once per fragment, not per light. Fixed-view Phong approximation; no GGX/Smith/Fresnel.
    vec3 reflected = reflect(-view, n);
    vec3 diffuse = (1.0 - f0) * (1.0 - metal) * base / PI;
    vec3 specColor = f0 * mix(2.0, 0.25, roughness);
    #else
    float nv = max(dot(n, view), 0.0001);
    float a = roughness * roughness;
    float a2 = a * a;
    float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
    #endif
    // PERF: at most L iterations per surviving fragment, no per-light draw. Out-of-radius point lights
    // skip BRDF but still incur the distance check. Directional lights cover all surviving fragments.
    // More overlapping sprites amplify fragment work even if draw count remains constant.
    #ifdef TILED_LIGHTS
    uint bits = 0u;
    if (u_useTiles != 0) {
        vec2 maskPair = texelFetch(u_tileMasks, ivec2(gl_FragCoord.xy / u_tileSize), 0).rg;
        bits = uint(maskPair.x) | (uint(maskPair.y) << 16u);
    }
    #endif
    for (int stepIndex = 0; stepIndex < MAX_LIGHTS; ++stepIndex) {
        int i = stepIndex;
        #ifdef TILED_LIGHTS
        if (u_useTiles != 0) {
            if (bits == 0u) break;
            i = firstTileLight(bits);
            bits &= bits - 1u;
        }
        #endif
        if (i >= u_lightCount) break;
        vec4 pr = u_lightPositionRadius[i];
        vec4 ct = u_lightColorType[i];
        vec3 direction = pr.xyz;
        float attenuation = 1.0;
        #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
        float lightTravel = 1e12;
        #endif
        #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0 || defined(SPOT_LIGHTS)
        if (mod(ct.w, 2.0) < 0.5) {
        #else
        if (ct.w < 0.5) {
        #endif
            direction -= surfacePosition;
            float distanceToLight = length(direction);
            #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
            lightTravel = distanceToLight;
            #endif
            if (distanceToLight >= pr.w) continue;
            attenuation = 1.0 - smoothstep(0.0, pr.w, distanceToLight);
        }
        float len2 = dot(direction, direction);
        if (len2 < 0.0000001) continue;
        vec3 l = direction * inversesqrt(len2);
        #ifdef SPOT_LIGHTS
        // PERF: cone test before BRDF/shadow; no additional samples or passes.
        if (ct.w >= 8.0) {
            vec4 cone = u_spotAxisOuter[i];
            attenuation *= smoothstep(cone.w, u_spotInner[i], dot(-l, cone.xyz));
            if (attenuation <= 0.0) continue;
        }
        #endif
        float nl = max(dot(n, l), 0.0);
        if (nl <= 0.0) continue;
        #if MAX_WORLD_STEPS > 0
        bool useWorld = u_worldSteps > 0 && mod(floor(ct.w / 4.0), 2.0) > 0.5;
        if (useWorld) {
            attenuation *= worldVisibility(surfacePosition, l, lightTravel);
            if (attenuation <= 0.0) continue;
        }
        #endif
        #if MAX_SHADOW_STEPS > 0
        // World heightfield already includes local relief; never double-march a light.
        if (mod(floor(ct.w / 2.0), 2.0) > 0.5 && v_layers.z >= 0.0
            #if MAX_WORLD_STEPS > 0
            && !useWorld
            #endif
        ) {
            attenuation *= reliefVisibility(orm.a, reliefRatio, l, lightTravel);
            if (attenuation <= 0.0) continue;
        }
        #endif
        #ifdef SIMPLE_LIT
        // One dot + fixed squaring chain. Roughness broadens the lobe without pow or half-vector normalization.
        float peak = max(dot(reflected, l), 0.0);
        float peak2 = peak * peak;
        float peak4 = peak2 * peak2;
        float peak8 = peak4 * peak4;
        float peak16 = peak8 * peak8;
        float peak32 = peak16 * peak16;
        vec3 specular = specColor * mix(peak32, peak4, roughness);
        #else
        vec3 hv = l + view;
        float h2 = dot(hv, hv);
        if (h2 < 0.0000001) continue;
        vec3 h = hv * inversesqrt(h2);
        float nh = max(dot(n, h), 0.0);
        float vh = clamp(dot(view, h), 0.0, 1.0);
        vec3 f = fresnel(vh, f0);
        float d = nh * nh * (a2 - 1.0) + 1.0;
        float distribution = a2 / max(PI * d * d, 0.00000001);
        float visibility = geometryTerm(nv, k) * geometryTerm(nl, k);
        vec3 specular = distribution * visibility * f / max(4.0 * nv * nl, 0.0001);
        vec3 diffuse = (1.0 - f) * (1.0 - metal) * base / PI;
        #endif
        #ifdef SPRITE_RELIEF
        // Quantize the directional response, never the albedo. The narrow top lobe
        // reveals small normal-map details without darkening the whole sprite.
        float midBand = smoothstep(0.25, 0.31, nl);
        float highBand = smoothstep(0.65, 0.73, nl);
        float detail = smoothstep(0.76, 0.98, nl);
        float relief = 0.13 * midBand + 0.23 * highBand + 0.08 * detail;
        float sheen = smoothstep(0.012, 0.055, specular.r) * 0.014;
        radiance += (base * relief * (1.0 - metal * 0.35) + sheen * sqrt(base)) * ct.rgb * attenuation;
        #else
        radiance += (diffuse + specular) * ct.rgb * (nl * attenuation);
        #endif
    }
    // PERF: independent emissive is at most one texture read; it never adds light iterations or a bloom pass.
    vec3 emission = v_emission.rgb;
    if (v_layers.w >= 0.0) {
        emission *= texture(u_colors, atlasUV(v_emissive, v_layers.w, u_colorTexel)).rgb;
    }
    // Keep HDR radiance representable in a half-float target before premultiplying.
    vec3 outputColor = min(radiance + emission * v_emission.a, vec3(65504.0));
    ${canvasComposite ? `outputColor = clamp(outputColor, 0.0, 1.0);
    outputColor = mix(outputColor * 12.92, 1.055 * pow(outputColor, vec3(1.0 / 2.4)) - 0.055,
                      step(vec3(0.0031308), outputColor));` : ""}
    fragColor = vec4(outputColor * opacity, opacity);
}
`;
  }
};
var PBR2D_VERTEX = Pbr2dShader.pbr2dVertex;
var PBR2D_WORLD_VERTEX = Pbr2dShader.pbr2dWorldVertex;
var PBR2D_FRAGMENT = Pbr2dShader.pbr2dFragment;
var TABLE_VERTEX_INPUTS = `
in vec4 i_crop;
in vec2 i_materialRef;
uniform highp sampler2D u_materialTable;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
vec4 mapRect(vec2 origin, vec2 texel) {
    return vec4((origin + i_crop.xy) * texel, i_crop.zw * texel);
}
vec4 materialAt(int column) {
    return texelFetch(u_materialTable, ivec2(column, int(i_materialRef.x)), 0);
}
`;
var POSED_TRANSFORM = `
// PERF: reuse the existing GPU keyframe evaluator, no CPU pose matrix upload per part.
// Static sprites in the same draw skip the evaluator. Animated singular/hidden parts are transparent.
if (i_poseRef.x >= 0.0) {
    vec4 row0;
    vec4 row1;
    vec4 pose;
    poseEval(int(i_poseRef.y), int(i_poseRef.x), row0, row1, pose);
    mat2 local = mat2(vec2(row0.x, row1.x), vec2(row0.y, row1.y));
    origin += axes * (local * i_localRect.xy + vec2(row0.z, row1.z));
    axes = axes * local * mat2(i_localRect.z, 0.0, 0.0, i_localRect.w);
    opacity *= pose.z;
    if (abs(determinant(axes)) <= 0.00000001) opacity = 0.0;
}
`;
var UNLIT_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_colors;
uniform vec2 u_colorTexel;
in vec2 v_corner;
flat in vec4 v_albedo;
flat in vec4 v_emissive;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec4 v_emission;
out vec4 fragColor;
vec3 atlasUV(vec4 rect, float layer) {
    vec2 margin = u_colorTexel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * v_corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
void main() {
    vec4 sampleColor = texture(u_colors, atlasUV(v_albedo, v_layers.x));
    float opacity = sampleColor.a * v_color.a;
    if (opacity <= 0.0) discard;
    vec3 color = sampleColor.rgb * v_color.rgb * v_color.a;
    if (v_emission.a > 0.0) {
        vec3 emission = v_emission.rgb;
        if (v_layers.w >= 0.0) emission *= texture(u_colors, atlasUV(v_emissive, v_layers.w)).rgb;
        color += emission * v_emission.a * opacity;
    }
    fragColor = vec4(min(color, vec3(65504.0)), opacity);
}
`;
var WORLD_HEIGHT_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_colors;
uniform sampler2DArray u_data;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
uniform float u_heightStrength;
uniform float u_worldHeightMax;
uniform float u_alphaCutoff;
in vec2 v_corner;
in vec3 v_world;
flat in vec4 v_albedo;
flat in vec4 v_ormh;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec3 v_relief;
out vec4 fragColor;
vec3 atlasUV(vec4 rect, float layer, vec2 texel) {
    vec2 margin = texel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * v_corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
void main() {
    float opacity = texture(u_colors, atlasUV(v_albedo, v_layers.x, u_colorTexel)).a * v_color.a;
    if (opacity <= 0.0 || opacity < u_alphaCutoff) discard;
    float z = v_world.z;
    if (v_layers.z >= 0.0 && v_relief.y > 0.0 && u_heightStrength > 0.0) {
        z += texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel)).a
            * v_relief.x * v_relief.y * u_heightStrength;
    }
    fragColor = vec4(clamp(z / u_worldHeightMax, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;

// modules/rendering/pbr2d-light-grid.js
var Pbr2dLightGrid = class {
  // All lighting is in world XY; gl_FragCoord uses bottom-left screen pixels.
  // Conservative sphere-to-clip rectangles deliberately ignore Z: a light touching the view is never culled by height.
  static prepareLightProjection(projection, out) {
    const W = Math.fround(projection[8]);
    if (Math.fround(projection[2]) !== 0 || Math.fround(projection[5]) !== 0 || W <= 0) {
      return false;
    }
    out[0] = Math.fround(projection[0]) / W;
    out[1] = Math.fround(projection[1]) / W;
    out[2] = Math.fround(projection[3]) / W;
    out[3] = Math.fround(projection[4]) / W;
    out[4] = Math.fround(projection[6]) / W;
    out[5] = Math.fround(projection[7]) / W;
    out[6] = Math.hypot(out[0], out[2]);
    out[7] = Math.hypot(out[1], out[3]);
    return true;
  }
  static projectedPointBounds(clip, position, radius, out, offset = 0) {
    const X = Math.fround(position[offset]), Y = Math.fround(position[offset + 1]), AX = clip[0] * X, BX = clip[2] * Y, AY = clip[1] * X, BY = clip[3] * Y, RX = Math.fround(radius) * clip[6], RY = Math.fround(radius) * clip[7], CX = AX + BX + clip[4], CY = AY + BY + clip[5];
    const PAD_X = 1e-5 * (Math.abs(AX) + Math.abs(BX) + Math.abs(clip[4]) + RX + 1), PAD_Y = 1e-5 * (Math.abs(AY) + Math.abs(BY) + Math.abs(clip[5]) + RY + 1);
    out[0] = CX - RX - PAD_X;
    out[1] = CY - RY - PAD_Y;
    out[2] = CX + RX + PAD_X;
    out[3] = CY + RY + PAD_Y;
  }
  static offscreenLight(bounds) {
    return bounds[2] < -1 || bounds[0] > 1 || bounds[3] < -1 || bounds[1] > 1;
  }
};
var PREPARE_LIGHT_PROJECTION = Pbr2dLightGrid.prepareLightProjection;
var PROJECTED_POINT_BOUNDS = Pbr2dLightGrid.projectedPointBounds;
var OFFSCREEN_LIGHT = Pbr2dLightGrid.offscreenLight;
var Pbr2DLightGrid = class {
  constructor(device, { width, height, tileSize = 32 } = {}) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || ![16, 32, 64, 128].includes(tileSize)) {
      throw new RangeError("Tiled lights require a valid target size and tileSize 16/32/64/128");
    }
    const COLUMNS = Math.ceil(width / tileSize), ROWS = Math.ceil(height / tileSize), TILES = COLUMNS * ROWS;
    if (COLUMNS > device.maxTextureSize || ROWS > device.maxTextureSize || TILES * 16 > device.maxBufferBytes) {
      throw new RangeError("Tiled light grid exceeds device capacity");
    }
    this.device = device;
    this.width = width;
    this.height = height;
    this.tileSize = tileSize;
    this.columns = COLUMNS;
    this.masks = new Uint32Array(TILES);
    this.data = new Float32Array(TILES * 4);
    this.bounds = new Float64Array(4);
    this.texture = device.createDataTexture(COLUMNS, ROWS);
    this.tileCount = 0;
    this.averageLights = 0;
    this.uploadBytes = 0;
    this.dirty = false;
  }
  /**
   * PERF: O(tiles + light/tile memberships), no allocation. A changed full grid costs 16B/tile.
   * 1920x1080 with 32px tiles: 60x34 = 2040 texels, 32640B GPU + retained CPU plane,
   * 40800B CPU staging (mask+float plane). Identical masks require no updateDataTexture.
   */
  prepare(clip, width, height, positions, colors, count) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > this.width || height > this.height) {
      throw new RangeError("Tiled lights target exceeds prepared dimensions");
    }
    const COLS = Math.ceil(width / this.tileSize), ROWS = Math.ceil(height / this.tileSize), MASKS = this.masks, DATA = this.data;
    MASKS.fill(0);
    let directional = 0, directionalCount = 0;
    for (let i = 0; i < count; i++) {
      if ((colors[i * 4 + 3] & 1) !== 0) {
        directional |= 1 << i;
        directionalCount++;
      }
    }
    if (directionalCount) {
      for (let y = 0; y < ROWS; y++) {
        const START = y * this.columns;
        MASKS.fill(directional, START, START + COLS);
      }
    }
    let memberships = directionalCount * COLS * ROWS;
    for (let i = 0; i < count; i++) {
      const OFFSET = i * 4;
      if ((colors[OFFSET + 3] & 1) !== 0) {
        continue;
      }
      Pbr2dLightGrid.projectedPointBounds(clip, positions, positions[OFFSET + 3], this.bounds, OFFSET);
      if (Pbr2dLightGrid.offscreenLight(this.bounds)) {
        continue;
      }
      const LEFT = Math.max(0, Math.floor((this.bounds[0] + 1) * 0.5 * width / this.tileSize)), RIGHT = Math.min(COLS - 1, Math.floor((this.bounds[2] + 1) * 0.5 * width / this.tileSize)), BOTTOM = Math.max(0, Math.floor((this.bounds[1] + 1) * 0.5 * height / this.tileSize)), TOP = Math.min(ROWS - 1, Math.floor((this.bounds[3] + 1) * 0.5 * height / this.tileSize)), BIT = 1 << i;
      if (LEFT > RIGHT || BOTTOM > TOP) {
        continue;
      }
      memberships += (RIGHT - LEFT + 1) * (TOP - BOTTOM + 1);
      for (let y = BOTTOM; y <= TOP; y++) {
        const START = y * this.columns;
        for (let x = LEFT; x <= RIGHT; x++) {
          MASKS[START + x] |= BIT;
        }
      }
    }
    let changed = false;
    for (let i = 0; i < MASKS.length; i++) {
      const LOW = MASKS[i] & 65535, HIGH = MASKS[i] >>> 16, OFFSET = i * 4;
      if (DATA[OFFSET] !== LOW || DATA[OFFSET + 1] !== HIGH) {
        DATA[OFFSET] = LOW;
        DATA[OFFSET + 1] = HIGH;
        changed = true;
      }
    }
    this.uploadBytes = 0;
    this.dirty ||= changed;
    if (this.dirty) {
      this.device.updateDataTexture(this.texture, DATA);
      this.dirty = false;
      this.uploadBytes = DATA.byteLength;
    }
    this.tileCount = COLS * ROWS;
    this.averageLights = memberships / this.tileCount;
  }
  dispose() {
    this.device.deleteTexture(this.texture);
  }
};

// modules/rendering/pbr2d-renderer.js
var Pbr2dRenderer = class _Pbr2dRenderer {
  static poseAttributes(attributes, offset) {
    return [
      ...attributes,
      { name: "i_localRect", size: 4, offset, source: "instance" },
      { name: "i_poseRef", size: 2, offset: offset + 16, source: "instance" }
    ];
  }
  static materialUniforms(uniforms, enabled) {
    return enabled ? { ...uniforms, u_materialTable: "1i" } : uniforms;
  }
  static reliefAttributes(attributes, offset, enabled) {
    return enabled ? [...attributes, { name: "i_relief", size: 2, offset, source: "instance" }] : attributes;
  }
  static lightUniforms(uniforms, tiled, spots, environment) {
    return {
      ...uniforms,
      ...tiled ? { u_tileMasks: "1i", u_tileSize: "1f", u_useTiles: "1i" } : {},
      ...spots ? { u_spotAxisOuter: "4fv", u_spotInner: "1fv" } : {},
      ...environment ? { u_envSharp: "4f", u_envBlur: "4f", u_envInfo: "3f", u_envDiffuse: "3f" } : {}
    };
  }
  static reliefUniforms(uniforms, enabled, maxShadowSteps, maxWorldSteps) {
    if (!enabled) {
      return uniforms;
    }
    return {
      ...uniforms,
      u_heightStrength: "1f",
      ...maxShadowSteps ? { u_shadowSteps: "1i", u_shadowBias: "1f" } : {},
      ...maxWorldSteps ? { u_worldMap: "1i", u_worldBounds: "4f", u_worldSettings: "4f", u_worldSteps: "1i" } : {}
    };
  }
  static range(value, min, max, name) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(name + " is out of range");
    }
    return value;
  }
  static vector(value, length, min, max, name) {
    if (value?.length !== length) {
      throw new TypeError(name + " must have " + length + " components");
    }
    for (let i = 0; i < length; i++) {
      _Pbr2dRenderer.range(value[i], min, max, name);
    }
    return value;
  }
  static writeUv(out, offset, region, x, y, width, height) {
    if (!region) {
      out.fill(0, offset, offset + 4);
      return;
    }
    out[offset] = (region.x + x) / region.atlas.width;
    out[offset + 1] = (region.y + y) / region.atlas.height;
    out[offset + 2] = width / region.atlas.width;
    out[offset + 3] = height / region.atlas.height;
  }
  static plane(source, width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || source?.width !== width || source?.height !== height || !(source.data instanceof Uint8Array || source.data instanceof Uint8ClampedArray) || source.data.length !== width * height * 4) {
      throw new TypeError("Material maps must be aligned RGBA byte planes");
    }
  }
  static srgbToLinear(value) {
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }
  static linearToSrgb(value) {
    return value <= 31308e-7 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  }
  // Only on asset creation. Premultiply in linear space, then encode into the sRGB atlas.
  // GPU filtering therefore interpolates premultiplied linear colors, not straight encoded colors.
  static prepareAlbedo(source) {
    const DATA = new Uint8Array(source.data);
    for (let i = 0; i < DATA.length; i += 4) {
      const A = DATA[i + 3] / 255;
      if (A === 1) {
        continue;
      }
      for (let channel = 0; channel < 3; channel++) {
        DATA[i + channel] = Math.round(
          255 * _Pbr2dRenderer.linearToSrgb(_Pbr2dRenderer.srgbToLinear(DATA[i + channel] / 255) * A)
        );
      }
    }
    return { width: source.width, height: source.height, data: DATA };
  }
};
var INSTANCE_FLOATS = 40;
var TABLE_INSTANCE_FLOATS = 14;
var WORLD_STREAM_FLOATS = 20;
var POSE_FLOATS = 6;
var TABLE_TEXELS = 6;
var RELIEF_BYTES = 8;
var SHADOW_STEPS = Object.freeze([0, 4, 8, 16]);
var WORLD_STEPS = Object.freeze([0, 8, 16, 32]);
var CLEAR_HEIGHT = Object.freeze([0, 0, 0, 0]);
var LIGHTING_MODELS = Object.freeze(["pbr", "lit", "relief", "unlit"]);
var DEFAULT_MODELS = Object.freeze(["pbr"]);
var SPRITE_MODELS = Object.freeze(["relief"]);
var NEUTRAL_FILL = Object.freeze([1, 1, 1]);
var SPRITE_FILL = Object.freeze([0.8, 0.8, 0.8]);
var PROGRAM_RESOLVE2 = Object.freeze({ program: true });
var CORNERS2 = Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1);
var QUAD_INDICES = Uint16Array.of(0, 1, 2, 2, 1, 3);
var ATTRIBUTES2 = [
  { name: "a_corner", size: 2, offset: 0 },
  ...["axes", "origin", "albedo", "normal", "ormh", "emissive", "layers", "color", "pbr", "emission"].map(
    (name, i) => ({ name: "i_" + name, size: 4, offset: i * 16, source: "instance" })
  )
];
var TABLE_ATTRIBUTES = [
  { name: "a_corner", size: 2, offset: 0 },
  { name: "i_axes", size: 4, offset: 0, source: "instance" },
  { name: "i_origin", size: 4, offset: 16, source: "instance" },
  { name: "i_crop", size: 4, offset: 32, source: "instance" },
  { name: "i_materialRef", size: 2, offset: 48, source: "instance" }
];
var WORLD_STREAM_ATTRIBUTES = [
  { name: "a_corner", size: 2, offset: 0 },
  { name: "i_axes", size: 4, offset: 0, source: "instance" },
  { name: "i_origin", size: 4, offset: 16, source: "instance" },
  { name: "i_albedo", size: 4, offset: 32, source: "instance" },
  { name: "i_ormh", size: 4, offset: 48, source: "instance" },
  { name: "i_caster", size: 4, offset: 64, source: "instance" }
];
var UNIFORMS2 = {
  u_projection: "matrix3fv",
  u_colors: "1i",
  u_data: "1i",
  u_colorTexel: "2f",
  u_dataTexel: "2f",
  u_ambient: "3f",
  u_lightCount: "1i",
  u_lightPositionRadius: "4fv",
  u_lightColorType: "4fv"
};
var UNLIT_UNIFORMS = {
  u_projection: "matrix3fv",
  u_colors: "1i",
  u_colorTexel: "2f"
};
var POSE_PROGRAM_UNIFORMS = {
  u_program: "1i",
  u_state: "1i",
  u_overrides: "1i",
  u_programWidth: "1i"
};
var POSED_UNIFORMS = { ...UNIFORMS2, ...POSE_PROGRAM_UNIFORMS };
var UNLIT_POSED_UNIFORMS = { ...UNLIT_UNIFORMS, ...POSE_PROGRAM_UNIFORMS };
var WHITE4 = Object.freeze([1, 1, 1, 1]);
var WHITE_RGB = Object.freeze([1, 1, 1]);
var BLACK2 = Object.freeze([0, 0, 0]);
var EMPTY_LIGHTS = Object.freeze([]);
var Pbr2DRenderer = class {
  #orderedInstances;
  /**
   * PERF: 아래 비용은 구조적 상한/계산값이며 장치별 GPU 시간(ms)은 실제 timer query로 측정한다.
   * @param {object} device 호출자 소유 WebGLDevice.
   * @param {object} [options]
   * @param {number} [options.maxInstances=2048] 연속 구간 N개의 draw = ceil(N / capacity).
   * CPU staging과 GPU instance buffer는 각각 capacity × 160B 선할당(기본 각각 320KiB).
   * 용량이 작으면 draw/업로드 호출이 늘고, 커지면 예약 메모리가 증가한다.
   * @param {'pbr'|'sprite'} [options.lightingProfile='pbr'] sprite는 원본 색 기반 스프라이트 입체 조명.
   * @param {string[]} [options.lightingModels] 직접 선택 시 프로필보다 우선. pbr/lit/relief/unlit 중 첫 모델이 draw 기본값.
   * PERF: lit은 정규화 half-vector/GGX/Smith/Fresnel 대신 fragment당 reflection 1회 및 광원당 dot/제곱 lobe.
   * unlit은 광원 루프/normal/ORMH reads와 data sampler를 컴파일 단계에서 제외한다.
   * 모델마다 static(선택 시 pose) 프로그램만 추가; atlas/instance buffer 공유. 모델 전환은 명시적 draw 경계.
   * @param {number} [options.materialCapacity=0] 0: 기존 stream, 양수: 고정 크기 GPU 재질 테이블.
   * PERF: table은 정적/pose 각각 56/80B(높이 포함), stream은 160/184B(+높이 8B).
   * RGBA32F 재질 행은 96B(높이 포함 112B), 256행이면 GPU 24/28KiB + 복구 CPU 원본.
   * 정점당 최대 6/7 texelFetch, sampler 1개 추가; indexed quad 캐시 효율에 따라 실제 비용이 다르다.
   * 동일 재질 ID를 공유하고 crop/opacity/emission scale은 인스턴스별 유지. 등록/해제만 frame 밖 업로드.
   * GPU 실측 전 기존 stream을 기본값으로 유지한다.
   * @param {number} [options.maxLights=8] 컴파일된 광원 상한 1..32. 광원별 draw는 없다.
   * 실제 가시 목록 L개 × 조명 fragment F개의 검사 상한. 1080p 1회 피복에서 8/20/32광원은
   * 약 16.59/41.47/66.36M 검사/frame; overlap이 늘면 F도 증가한다. GPU ms는 별도 실측.
   * 광원 uniform 배열 32B × capacity; 활성 광원이 적어도 컴파일 상한은 달라지지 않는다.
   * @param {object|null} [options.tiledLights=null] {width,height,tileSize:16/32/64/128}.
   * PERF: 고정 grid RGBA32F 16B/tile, CPU staging 20B/tile, 복구 원본 별도.
   * 1080p 32px tile=2,040개(32,640B/grid). 변경된 마스크만 grid 업로드, fragment당 1 read + 후보 순회.
   * 광원/타일 멤버십 CPU 비용과 shader mask 연산은 별도. 밀집/소수 광원에서는 일반 forward가 유리할 수 있다.
   * 미선택 시 관련 sampler/texture/shader는 없고, useTiles:false로 실행 중 비교 가능.
   * @param {boolean} [options.spotLights=false] 원뿔 조명, 선택 시 20B/light CPU uniform 배열.
   * @param {object|null} [options.environment=null] {reflection, blurred?, diffuse?} sRGB equirectangular byte planes.
   * PERF: 기존 색상 atlas 안에 로딩 시 등록. 최대 2 texture samples/covered fragment, 광원 수와 무관.
   * 추가 sampler/pass/instance bytes 없음. environmentIntensity:0은 샘플을 생략. 실제 GPU ms 별도 측정.
   * @param {object} [options.atlas] 색상/데이터 각각의 width × height × layers × 4B GPU 예약량.
   * 1024² × 1 layer 기준 배열당 4MiB, 모두 사용하면 8MiB. 미사용 데이터 배열은 생성하지 않는다.
   * 기존 image atlas 및 복구용 CPU 원본/패딩 bytes는 별도. 프레임 중 재할당하지 않는다.
   * @param {boolean} [options.gpuPoses=false] 기존 GPU pose program을 공유. 선택 시 184B/instance
   * (+24B, 2,048개 기준 CPU/GPU 각각 +48KiB), sampler 5개, vertex attribute 13개가 필요하다.
   * pose당 기존 state/override 텍스처 비용은 별도. indexed quad의 고유 정점은 4개(인덱스 6개)다.
   * 실제 정점 캐시 재사용/키프레임 실행 횟수 및 GPU ms는 기기에 따라 다르다.
   * 동일 pose owner 내 일반/포즈 quad는 한 배치에 남고 추가 pose pass는 만들지 않는다.
   * @param {boolean} [options.heightLighting=false] ORMH.A 높이만으로 조명 위치를 보정한다.
   * 기존 ORM 샘플을 재사용한다. true일 때 +8B/instance(+16KiB씩 기본 CPU/GPU staging).
   * @param {number} [options.maxShadowSteps=0] 0/4/8/16. heightLighting 필수, 생성 시 컴파일.
   * draw에서 shadowSteps와 light.selfShadow:true를 함께 지정해야 ray marching을 수행한다.
   * PERF: F(조명 fragment) × S(그림자 광원 수) × steps(최대 16) 추가 height reads 상한.
   * 1080p 1회 피복, 그림자 광원 1개 × 8 steps = 최대 16.59M reads/frame; 20개면 331.78M.
   * 추가 draw/texture/target은 없지만 모바일 fill-rate 비용이 크다. GPU ms 별도 실측.
   * @param {object|null} [options.worldShadows=null] { width, height, maxSteps: 8/16/32 }.
   * PERF: heightLighting 필수. RGBA8 높이 맵 width×height×4B(512²=1MiB), sampler +1.
   * 캐스터 C개마다 ceil(C/capacity) 추가 draw. 전용 stream 80/104B, table 56/80B(일반/pose).
   * 기존 scene staging/buffer를 공유하고 normal/emissive/BRDF 값을 제출하지 않는다. 광원 수와 무관.
   * 수광 fragment당 선택된 광원×steps 추가 nearest reads. 자체 그림자와 같은 광원에서 중복 실행하지 않는다.
   * 모든 프로그램/타깃/버퍼는 로딩 시 준비한다. 미선택 시 world map 자원을 생성하지 않는다.
   */
  constructor(device, {
    maxInstances = 2048,
    maxLights = 8,
    lightingProfile = "pbr",
    lightingModels = lightingProfile === "sprite" ? SPRITE_MODELS : DEFAULT_MODELS,
    materialCapacity = 0,
    atlas = {},
    gpuPoses = false,
    heightLighting = false,
    maxShadowSteps = 0,
    worldShadows = null,
    tiledLights = null,
    spotLights = false,
    environment = null,
    canvasComposite = false
  } = {}) {
    if (!device?.createPipeline || !device.draw || device.state !== "ready" || device.active) {
      throw new TypeError("A ready WebGLDevice outside a frame is required");
    }
    if (typeof gpuPoses !== "boolean") {
      throw new TypeError("gpuPoses must be a boolean");
    }
    if (typeof heightLighting !== "boolean" || !SHADOW_STEPS.includes(maxShadowSteps) || maxShadowSteps > 0 && !heightLighting) {
      throw new RangeError("Height lighting is required for maxShadowSteps 4, 8 or 16");
    }
    const MAX_WORLD_STEPS = worldShadows?.maxSteps ?? 0;
    if (worldShadows !== null && (!heightLighting || ![8, 16, 32].includes(MAX_WORLD_STEPS) || !Number.isSafeInteger(worldShadows.width) || !Number.isSafeInteger(worldShadows.height) || worldShadows.width < 1 || worldShadows.height < 1 || worldShadows.width > device.maxTextureSize || worldShadows.height > device.maxTextureSize)) {
      throw new RangeError("World shadows require heightLighting and a valid map size / maxSteps");
    }
    if (lightingProfile !== "pbr" && lightingProfile !== "sprite") {
      throw new TypeError("lightingProfile must be pbr or sprite");
    }
    if (!Array.isArray(lightingModels) || !lightingModels.length || lightingModels.some((model) => !LIGHTING_MODELS.includes(model)) || new Set(lightingModels).size !== lightingModels.length) {
      throw new TypeError("lightingModels must be a nonempty unique list of pbr, lit, relief or unlit");
    }
    const HAS_LIGHTING = lightingModels.some((model) => model !== "unlit");
    if (typeof spotLights !== "boolean" || spotLights && !HAS_LIGHTING) {
      throw new TypeError("Spot lights require a lighted model");
    }
    if (!HAS_LIGHTING && (heightLighting || tiledLights !== null)) {
      throw new TypeError("Height/tiled lighting requires a lighted model");
    }
    const ENVIRONMENT = environment !== null;
    if (ENVIRONMENT) {
      if (!HAS_LIGHTING) {
        throw new TypeError("Environment lighting requires a lighted model");
      }
      const MAP = environment?.reflection;
      Pbr2dRenderer.plane(MAP, MAP?.width, MAP?.height);
      if (environment.blurred != null) {
        const BLUR2 = environment.blurred;
        Pbr2dRenderer.plane(BLUR2, BLUR2.width, BLUR2.height);
      }
      Pbr2dRenderer.vector(environment.diffuse ?? BLACK2, 3, 0, 1, "environment diffuse");
    }
    const TILED = tiledLights !== null;
    if (TILED && (!tiledLights || typeof tiledLights !== "object")) {
      throw new TypeError("tiledLights requires a grid configuration");
    }
    if (!Number.isSafeInteger(materialCapacity) || materialCapacity < 0 || materialCapacity > device.maxTextureSize || materialCapacity > 0 && device.maxTextureSize < TABLE_TEXELS + (heightLighting ? 1 : 0)) {
      throw new RangeError("Invalid PBR material table capacity");
    }
    const TABLE = materialCapacity > 0, POSE_OFFSET = TABLE ? TABLE_INSTANCE_FLOATS : INSTANCE_FLOATS, BASE_STRIDE = (POSE_OFFSET + (gpuPoses ? POSE_FLOATS : 0)) * 4, STREAM_RELIEF = heightLighting && !TABLE, STRIDE2 = BASE_STRIDE + (STREAM_RELIEF ? RELIEF_BYTES : 0), BASE_ATTRIBUTES = TABLE ? TABLE_ATTRIBUTES : ATTRIBUTES2, STATIC_ATTRIBUTES = Pbr2dRenderer.reliefAttributes(BASE_ATTRIBUTES, BASE_STRIDE, STREAM_RELIEF), ANIMATED_ATTRIBUTES = gpuPoses ? Pbr2dRenderer.reliefAttributes(
      Pbr2dRenderer.poseAttributes(BASE_ATTRIBUTES, POSE_OFFSET * 4),
      BASE_STRIDE,
      STREAM_RELIEF
    ) : null;
    if (!Number.isSafeInteger(maxInstances) || maxInstances < 1 || maxInstances * STRIDE2 > device.maxBufferBytes) {
      throw new RangeError("Invalid PBR instance capacity");
    }
    if (!Number.isSafeInteger(maxLights) || maxLights < 1 || maxLights > 32) {
      throw new RangeError("PBR maxLights must be an integer from 1 to 32");
    }
    if (device.maxTextures < (HAS_LIGHTING ? 2 : 1) + (gpuPoses ? 3 : 0) + (MAX_WORLD_STEPS ? 1 : 0) + (TABLE ? 1 : 0) + (TILED ? 1 : 0) || device.maxVertexAttributes < (gpuPoses ? ANIMATED_ATTRIBUTES.length : STATIC_ATTRIBUTES.length)) {
      throw new Error("Insufficient GPU texture units or vertex attributes for PBR sprites");
    }
    if (typeof canvasComposite !== "boolean" || canvasComposite && (lightingModels.includes("unlit") || heightLighting || worldShadows || tiledLights || spotLights || environment)) {
      throw new RangeError("Canvas PBR does not support unlit, height, shadow, tile, spot or environment");
    }
    this.canvasComposite = canvasComposite;
    this.device = device;
    this.maxInstances = maxInstances;
    this.maxLights = maxLights;
    this.lightingModels = Object.freeze([...lightingModels]);
    this.hasLighting = HAS_LIGHTING;
    this.gpuPoses = gpuPoses;
    this.heightLighting = heightLighting;
    this.maxShadowSteps = maxShadowSteps;
    this.maxWorldSteps = MAX_WORLD_STEPS;
    this.poseOffset = POSE_OFFSET;
    this.worldPoseOffset = TABLE ? TABLE_INSTANCE_FLOATS : WORLD_STREAM_FLOATS;
    this.worldInstanceFloats = this.worldPoseOffset + (gpuPoses ? POSE_FLOATS : 0);
    this.reliefOffset = BASE_STRIDE / 4;
    this.instanceFloats = STRIDE2 / 4;
    const { colorLayers: COLOR_LAYERS, dataLayers: DATA_LAYERS, ...ATLAS_OPTIONS } = atlas;
    this.atlasOptions = { width: 1024, height: 1024, layers: 1, ...ATLAS_OPTIONS };
    this.colorAtlasLayers = COLOR_LAYERS ?? this.atlasOptions.layers;
    this.dataAtlasLayers = DATA_LAYERS ?? this.atlasOptions.layers;
    this.materials = /* @__PURE__ */ new Map();
    this.materialCapacity = materialCapacity;
    this.materialTable = null;
    this.materialRow = TABLE ? new Float32Array((TABLE_TEXELS + (heightLighting ? 1 : 0)) * 4) : null;
    this.freeMaterialRows = TABLE ? Array.from({ length: materialCapacity }, (_, i) => materialCapacity - 1 - i) : null;
    this.colorAtlas = null;
    this.environmentInfo = null;
    this.environmentSharp = null;
    this.environmentBlur = null;
    this.environmentDiffuse = null;
    this.dataAtlas = null;
    this.staging = new Float32Array(maxInstances * this.instanceFloats);
    this.lightPositions = HAS_LIGHTING ? new Float32Array(maxLights * 4) : null;
    this.lightColors = HAS_LIGHTING ? new Float32Array(maxLights * 4) : null;
    this.spotAxes = spotLights ? new Float32Array(maxLights * 4) : null;
    this.spotInner = spotLights ? new Float32Array(maxLights) : null;
    this.lightClip = HAS_LIGHTING ? new Float64Array(8) : null;
    this.lightBounds = HAS_LIGHTING ? new Float64Array(4) : null;
    this.lightGrid = null;
    this.lightStats = {
      candidates: 0,
      active: 0,
      culled: 0,
      tiled: false,
      tiles: 0,
      averageTileLights: 0,
      tileUploadBytes: 0
    };
    this.disposed = false;
    this.scenePipelines = /* @__PURE__ */ new Map();
    this.worldPipeline = null;
    this.worldPosePipeline = null;
    this.worldMap = null;
    this.worldFrame = -1;
    this.cornerBuffer = null;
    this.indexBuffer = null;
    this.instanceBuffer = null;
    try {
      if (ENVIRONMENT) {
        const ATLAS = this._atlas("srgb"), MAP = environment.reflection, SHARP = ATLAS.allocate(MAP.width, MAP.height);
        ATLAS.upload(SHARP, MAP, { extendEdges: true });
        let blurred = null;
        if (environment.blurred != null) {
          const BLUR2 = environment.blurred;
          blurred = ATLAS.allocate(BLUR2.width, BLUR2.height);
          ATLAS.upload(blurred, BLUR2, { extendEdges: true });
        }
        this.environmentSharp = SHARP.uvRect;
        this.environmentBlur = (blurred ?? SHARP).uvRect;
        this.environmentInfo = Float32Array.of(1, SHARP.layer, blurred?.layer ?? -1);
        this.environmentDiffuse = Float32Array.from(environment.diffuse ?? BLACK2);
      }
      if (TABLE) {
        this.materialTable = device.createDataTexture(this.materialRow.length / 4, materialCapacity);
      }
      if (TILED) {
        this.lightGrid = new Pbr2DLightGrid(device, tiledLights);
      }
      for (const MODEL of this.lightingModels) {
        const UNLIT = MODEL === "unlit";
        const FRAGMENT3 = PBR2D_FRAGMENT(
          maxLights,
          heightLighting,
          maxShadowSteps,
          MAX_WORLD_STEPS,
          MODEL,
          TILED,
          spotLights,
          ENVIRONMENT,
          canvasComposite
        );
        const PIPELINES = { static: null, posed: null };
        this.scenePipelines.set(MODEL, PIPELINES);
        PIPELINES.static = device.createPipeline({
          vertex: PBR2D_VERTEX(false, heightLighting && !UNLIT, TABLE, canvasComposite),
          fragment: FRAGMENT3,
          stride: 8,
          instanceStride: STRIDE2,
          attributes: STATIC_ATTRIBUTES,
          uniforms: Pbr2dRenderer.lightUniforms(
            Pbr2dRenderer.materialUniforms(
              UNLIT ? UNLIT_UNIFORMS : canvasComposite ? { ...UNIFORMS2, u_canvasAlphaCutoff: "1f" } : Pbr2dRenderer.reliefUniforms(
                UNIFORMS2,
                heightLighting,
                maxShadowSteps,
                MAX_WORLD_STEPS
              ),
              TABLE
            ),
            TILED && !UNLIT,
            spotLights && !UNLIT,
            ENVIRONMENT && !UNLIT
          )
        });
        if (gpuPoses) {
          PIPELINES.posed = device.createPipeline({
            vertex: PBR2D_VERTEX(true, heightLighting && !UNLIT, TABLE, canvasComposite),
            fragment: FRAGMENT3,
            stride: 8,
            instanceStride: STRIDE2,
            attributes: ANIMATED_ATTRIBUTES,
            uniforms: Pbr2dRenderer.lightUniforms(
              Pbr2dRenderer.materialUniforms(
                UNLIT ? UNLIT_POSED_UNIFORMS : canvasComposite ? { ...POSED_UNIFORMS, u_canvasAlphaCutoff: "1f" } : Pbr2dRenderer.reliefUniforms(
                  POSED_UNIFORMS,
                  heightLighting,
                  maxShadowSteps,
                  MAX_WORLD_STEPS
                ),
                TABLE
              ),
              TILED && !UNLIT,
              spotLights && !UNLIT,
              ENVIRONMENT && !UNLIT
            )
          });
        }
      }
      if (MAX_WORLD_STEPS) {
        const WORLD_UNIFORMS = {
          u_projection: "matrix3fv",
          u_colors: "1i",
          u_data: "1i",
          u_colorTexel: "2f",
          u_dataTexel: "2f",
          u_heightStrength: "1f",
          u_worldHeightMax: "1f",
          u_alphaCutoff: "1f"
        };
        this.worldMap = device.createRenderTarget(worldShadows.width, worldShadows.height, {
          filter: "nearest"
        });
        const WORLD_ATTRIBUTES = TABLE ? TABLE_ATTRIBUTES : WORLD_STREAM_ATTRIBUTES;
        this.worldPipeline = device.createPipeline({
          vertex: PBR2D_WORLD_VERTEX(false, TABLE),
          fragment: WORLD_HEIGHT_FRAGMENT,
          stride: 8,
          instanceStride: this.worldInstanceFloats * 4,
          attributes: WORLD_ATTRIBUTES,
          uniforms: Pbr2dRenderer.materialUniforms(WORLD_UNIFORMS, TABLE)
        });
        if (gpuPoses) {
          this.worldPosePipeline = device.createPipeline({
            vertex: PBR2D_WORLD_VERTEX(true, TABLE),
            fragment: WORLD_HEIGHT_FRAGMENT,
            stride: 8,
            instanceStride: this.worldInstanceFloats * 4,
            attributes: Pbr2dRenderer.poseAttributes(WORLD_ATTRIBUTES, this.worldPoseOffset * 4),
            uniforms: Pbr2dRenderer.materialUniforms(
              { ...WORLD_UNIFORMS, ...POSE_PROGRAM_UNIFORMS },
              TABLE
            )
          });
        }
      }
      this.cornerBuffer = device.createVertexBuffer({ capacityBytes: CORNERS2.byteLength });
      this.indexBuffer = device.createIndexBuffer({ capacityBytes: QUAD_INDICES.byteLength });
      this.instanceBuffer = device.createVertexBuffer({ capacityBytes: this.staging.byteLength });
      device.uploadVertices(this.cornerBuffer, CORNERS2);
      device.uploadIndices(this.indexBuffer, QUAD_INDICES);
    } catch (error) {
      this.dispose();
      throw error;
    }
    this.restoreCount = device.stats.restores;
    this.colorTexel = new Float32Array(2);
    this.dataTexel = new Float32Array(2);
    this.uniforms = {
      u_projection: null,
      u_colors: 0,
      u_data: 1,
      u_colorTexel: this.colorTexel,
      u_dataTexel: this.dataTexel,
      u_ambient: BLACK2,
      u_lightCount: 0,
      u_lightPositionRadius: this.lightPositions,
      u_lightColorType: this.lightColors
    };
    if (ENVIRONMENT) {
      this.uniforms.u_envSharp = this.environmentSharp;
      this.uniforms.u_envBlur = this.environmentBlur;
      this.uniforms.u_envInfo = this.environmentInfo;
      this.uniforms.u_envDiffuse = this.environmentDiffuse;
    }
    if (spotLights) {
      this.uniforms.u_spotAxisOuter = this.spotAxes;
      this.uniforms.u_spotInner = this.spotInner;
    }
    if (heightLighting) {
      this.uniforms.u_heightStrength = 1;
      if (maxShadowSteps) {
        this.uniforms.u_shadowSteps = 0;
        this.uniforms.u_shadowBias = 0.015;
      }
    }
    if (MAX_WORLD_STEPS) {
      this.worldBounds = new Float32Array(4);
      this.worldSettings = new Float32Array(4);
      this.worldProjection = new Float32Array(9);
      this.uniforms.u_worldMap = 2;
      this.uniforms.u_worldBounds = this.worldBounds;
      this.uniforms.u_worldSettings = this.worldSettings;
      this.uniforms.u_worldSteps = 0;
    }
    this.command = {
      pipeline: null,
      buffer: this.cornerBuffer,
      indexBuffer: this.indexBuffer,
      instanceBuffer: this.instanceBuffer,
      count: QUAD_INDICES.length,
      instances: 1,
      uniforms: this.uniforms,
      textures: MAX_WORLD_STEPS ? [null, null, this.worldMap] : [null, null],
      blend: "source-over"
    };
    if (gpuPoses) {
      this.poseUniforms = {
        ...this.uniforms,
        u_program: 2,
        u_state: 3,
        u_overrides: 4,
        u_programWidth: 0
      };
      if (MAX_WORLD_STEPS) {
        this.poseUniforms.u_worldMap = 5;
      }
      this.poseCommand = {
        ...this.command,
        pipeline: null,
        uniforms: this.poseUniforms,
        textures: MAX_WORLD_STEPS ? [null, null, null, null, null, this.worldMap] : [null, null, null, null, null]
      };
    }
    if (this.scenePipelines.has("unlit")) {
      this.unlitCommand = {
        ...this.command,
        uniforms: { u_projection: null, u_colors: 0, u_colorTexel: this.colorTexel },
        textures: [null]
      };
      if (gpuPoses) {
        this.unlitPoseCommand = {
          ...this.unlitCommand,
          uniforms: {
            ...this.unlitCommand.uniforms,
            u_program: 1,
            u_state: 2,
            u_overrides: 3,
            u_programWidth: 0
          },
          textures: [null, null, null, null]
        };
      }
    }
    if (MAX_WORLD_STEPS) {
      this.worldCommand = {
        ...this.command,
        pipeline: this.worldPipeline,
        uniforms: {
          u_projection: this.worldProjection,
          u_colors: 0,
          u_data: 1,
          u_colorTexel: this.colorTexel,
          u_dataTexel: this.dataTexel,
          u_heightStrength: 1,
          u_worldHeightMax: 1,
          u_alphaCutoff: 0.5
        },
        textures: [null, null],
        blend: "max"
      };
      if (gpuPoses) {
        this.worldPoseCommand = {
          ...this.worldCommand,
          pipeline: this.worldPosePipeline,
          uniforms: {
            ...this.worldCommand.uniforms,
            u_program: 2,
            u_state: 3,
            u_overrides: 4,
            u_programWidth: 0
          },
          textures: [null, null, null, null, null]
        };
      }
    }
    if (TABLE) {
      for (const COMMAND of [
        this.command,
        this.poseCommand,
        this.unlitCommand,
        this.unlitPoseCommand,
        this.worldCommand,
        this.worldPoseCommand
      ]) {
        if (COMMAND) {
          COMMAND.uniforms.u_materialTable = COMMAND.textures.length;
          COMMAND.textures.push(this.materialTable);
        }
      }
    }
    if (TILED) {
      for (const COMMAND of [this.command, this.poseCommand]) {
        if (COMMAND) {
          COMMAND.uniforms.u_tileMasks = COMMAND.textures.length;
          COMMAND.uniforms.u_tileSize = this.lightGrid.tileSize;
          COMMAND.uniforms.u_useTiles = 0;
          COMMAND.textures.push(this.lightGrid.texture);
        }
      }
    }
  }
  _ready() {
    if (this.disposed || this.device.state !== "ready") {
      throw new Error("PBR renderer is not ready");
    }
  }
  _assetsReady() {
    this._ready();
    if (this.device.active) {
      throw new Error("Create and release PBR materials outside a frame");
    }
  }
  _atlas(kind) {
    const KEY = kind === "srgb" ? "colorAtlas" : "dataAtlas";
    if (!this[KEY] || this[KEY].disposed) {
      this[KEY] = new TextureAtlasArray(this.device, {
        ...this.atlasOptions,
        layers: kind === "srgb" ? this.colorAtlasLayers : this.dataAtlasLayers,
        filter: "linear",
        contentKind: kind
      });
    }
    return this[KEY];
  }
  /** Prepare a named sprite atlas from already authored RGBA planes, outside a frame. */
  createAtlas(options) {
    this._assetsReady();
    return createPbrAtlas(this, options);
  }
  /** Fetch and decode the maps and JSON header before registering one shared material. */
  async loadAtlas(options) {
    this._assetsReady();
    return LOAD_PBR_ATLAS(this, options);
  }
  /**
   * Maps have the same untrimmed dimensions. All factors and light colors use linear values.
   * PERF: albedo 1 sample/covered fragment; optional normal, ormh, emissive add 1 sample each.
   * All maps use 4B/texel plus gutters and reserved atlas space, not 4 additional draw calls.
   * Omit unused maps to skip samples. Setting a factor to zero does not remove a present map's sample.
   * Asset registration performs pixel conversion, copies and upload outside the frame; reuse material handles.
   */
  createMaterial({ textures, factors = {} } = {}) {
    this._assetsReady();
    const ALBEDO = textures?.albedo, WIDTH = ALBEDO?.width, HEIGHT = ALBEDO?.height;
    Pbr2dRenderer.plane(ALBEDO, WIDTH, HEIGHT);
    const MAPS = [
      ALBEDO,
      this.hasLighting ? textures.normal : null,
      this.hasLighting ? textures.ormh : null,
      textures.emissive
    ];
    for (let i = 1; i < MAPS.length; i++) {
      if (MAPS[i] != null) {
        Pbr2dRenderer.plane(MAPS[i], WIDTH, HEIGHT);
      }
    }
    const COLOR = new Float32Array(Pbr2dRenderer.vector(factors.baseColor ?? WHITE4, 4, 0, 1, "baseColor"));
    const PBR = Float32Array.of(
      Pbr2dRenderer.range(factors.normalStrength ?? 1, 0, 16, "normalStrength"),
      Pbr2dRenderer.range(factors.occlusionStrength ?? 1, 0, 1, "occlusionStrength"),
      Pbr2dRenderer.range(factors.roughness ?? 1, 0, 1, "roughness"),
      Pbr2dRenderer.range(factors.metallic ?? (textures.ormh ? 1 : 0), 0, 1, "metallic")
    );
    const EMISSION_COLOR = Pbr2dRenderer.vector(
      factors.emissiveColor ?? (textures.emissive ? WHITE_RGB : BLACK2),
      3,
      0,
      1,
      "emissiveColor"
    );
    const EMISSION = Float32Array.of(
      EMISSION_COLOR[0],
      EMISSION_COLOR[1],
      EMISSION_COLOR[2],
      Pbr2dRenderer.range(factors.emissiveIntensity ?? 1, 0, 65504, "emissiveIntensity")
    );
    const HEIGHT_SCALE = Pbr2dRenderer.range(factors.heightScale ?? 0, 0, 1, "heightScale"), SHADOW_STRENGTH = Pbr2dRenderer.range(factors.selfShadowStrength ?? 1, 0, 1, "selfShadowStrength");
    if (HEIGHT_SCALE > 0 && (!this.heightLighting || !textures.ormh)) {
      throw new TypeError("A height-enabled renderer and ORMH map are required for heightScale");
    }
    const ROW = this.materialTable ? this.freeMaterialRows.at(-1) : -1;
    if (ROW === void 0) {
      throw new RangeError("PBR material table is full");
    }
    const REGIONS = [null, null, null, null];
    try {
      for (let i = 0; i < MAPS.length; i++) {
        if (MAPS[i] == null) {
          continue;
        }
        const ATLAS = this._atlas(i === 0 || i === 3 ? "srgb" : "data");
        const REGION = ATLAS.allocate(WIDTH, HEIGHT);
        REGIONS[i] = REGION;
        ATLAS.upload(REGION, i === 0 ? Pbr2dRenderer.prepareAlbedo(ALBEDO) : MAPS[i], { extendEdges: true });
      }
      if (this.materialTable) {
        const DATA = this.materialRow;
        DATA.fill(0);
        const ORIGINS = [0, 4, 6, 2];
        for (let i = 0; i < 4; i++) {
          const REGION = REGIONS[i];
          DATA[8 + i] = REGION ? REGION.layer : -1;
          if (REGION) {
            DATA[ORIGINS[i]] = REGION.x;
            DATA[ORIGINS[i] + 1] = REGION.y;
          }
        }
        DATA.set(COLOR, 12);
        DATA.set(PBR, 16);
        DATA.set(EMISSION, 20);
        if (this.heightLighting) {
          DATA[24] = HEIGHT_SCALE;
          DATA[25] = SHADOW_STRENGTH;
        }
        this.device.updateDataTexture(this.materialTable, DATA, { y: ROW, height: 1 });
      }
    } catch (error) {
      for (const REGION of REGIONS) {
        if (REGION) {
          REGION.atlas.release(REGION);
        }
      }
      for (const ATLAS of [this.colorAtlas, this.dataAtlas]) {
        if (ATLAS && !ATLAS.disposed && ATLAS.stats.liveRegions === 0) {
          ATLAS.dispose();
        }
      }
      throw error;
    }
    const HANDLE = Object.freeze({ width: WIDTH, height: HEIGHT });
    if (this.materialTable) {
      this.freeMaterialRows.pop();
    }
    this.materials.set(HANDLE, {
      row: ROW,
      regions: REGIONS,
      color: COLOR,
      pbr: PBR,
      emission: EMISSION,
      heightScale: HEIGHT_SCALE,
      selfShadowStrength: SHADOW_STRENGTH
    });
    return HANDLE;
  }
  releaseMaterial(handle) {
    this._assetsReady();
    const MATERIAL = this.materials.get(handle);
    if (!MATERIAL) {
      return false;
    }
    for (const REGION of MATERIAL.regions) {
      if (REGION) {
        REGION.atlas.release(REGION);
      }
    }
    this.materials.delete(handle);
    if (this.materialTable) {
      this.freeMaterialRows.push(MATERIAL.row);
    }
    return true;
  }
  _lights(lights, clip) {
    if (!Array.isArray(lights) || !clip && lights.length > this.maxLights) {
      throw new RangeError("Visible light list exceeds the configured PBR light capacity");
    }
    let count = 0;
    for (let i = 0; i < lights.length; i++) {
      const LIGHT = lights[i], DIRECTIONAL = LIGHT.type === "directional", SPOT = LIGHT.type === "spot";
      if (!DIRECTIONAL && !SPOT && LIGHT.type !== "point") {
        throw new TypeError("PBR light type must be point, directional or spot");
      }
      if (SPOT && !this.spotAxes) {
        throw new TypeError("Spot light requires spotLights: true");
      }
      const POSITION = Pbr2dRenderer.vector(
        DIRECTIONAL ? LIGHT.direction : LIGHT.position,
        3,
        -1e12,
        1e12,
        "light position/direction"
      );
      if (DIRECTIONAL && Math.hypot(POSITION[0], POSITION[1], POSITION[2]) < 1e-4) {
        throw new RangeError("Directional light must have a nonzero direction towards the light");
      }
      const COLOR = Pbr2dRenderer.vector(LIGHT.color ?? WHITE_RGB, 3, 0, 1, "light color");
      const INTENSITY = Pbr2dRenderer.range(LIGHT.intensity ?? 1, 0, 65504, "light intensity");
      const RADIUS = DIRECTIONAL ? 0 : Pbr2dRenderer.range(LIGHT.radius, 1e-4, 1e12, "light radius");
      let axis, norm, inner, outer;
      if (SPOT) {
        axis = Pbr2dRenderer.vector(LIGHT.direction, 3, -1e12, 1e12, "spot direction");
        norm = Math.hypot(axis[0], axis[1], axis[2]);
        if (norm < 1e-4) {
          throw new RangeError("Spot direction must be nonzero");
        }
        inner = Math.fround(
          Math.cos(Pbr2dRenderer.range(LIGHT.innerAngle ?? Math.PI / 9, 0, Math.PI / 2, "spot inner angle"))
        );
        outer = Math.fround(
          Math.cos(Pbr2dRenderer.range(LIGHT.outerAngle ?? Math.PI / 6, 0, Math.PI / 2, "spot outer angle"))
        );
        if (inner <= outer) {
          throw new RangeError("Spot inner angle must be smaller than outer angle at float precision");
        }
      }
      if (clip && !DIRECTIONAL) {
        PROJECTED_POINT_BOUNDS(clip, POSITION, RADIUS, this.lightBounds);
        if (OFFSCREEN_LIGHT(this.lightBounds)) {
          continue;
        }
      }
      if (count >= this.maxLights) {
        throw new RangeError("Visible light list exceeds the configured PBR light capacity");
      }
      const OFFSET = count * 4;
      this.lightPositions.set(POSITION, OFFSET);
      this.lightPositions[OFFSET + 3] = RADIUS;
      this.lightColors[OFFSET] = COLOR[0] * INTENSITY;
      this.lightColors[OFFSET + 1] = COLOR[1] * INTENSITY;
      this.lightColors[OFFSET + 2] = COLOR[2] * INTENSITY;
      this.lightColors[OFFSET + 3] = (DIRECTIONAL ? 1 : 0) + (this.maxShadowSteps && LIGHT.selfShadow === true ? 2 : 0) + (this.maxWorldSteps && LIGHT.castShadow === true ? 4 : 0) + (SPOT ? 8 : 0);
      if (SPOT) {
        this.spotAxes[OFFSET] = axis[0] / norm;
        this.spotAxes[OFFSET + 1] = axis[1] / norm;
        this.spotAxes[OFFSET + 2] = axis[2] / norm;
        this.spotAxes[OFFSET + 3] = outer;
        this.spotInner[count] = inner;
      }
      count++;
    }
    this.uniforms.u_lightCount = count;
    this.lightStats.candidates = lights.length;
    this.lightStats.active = count;
    this.lightStats.culled = lights.length - count;
  }
  _resetTileStats() {
    this.lightStats.tiled = false;
    this.lightStats.tiles = 0;
    this.lightStats.averageTileLights = this.lightStats.active;
    this.lightStats.tileUploadBytes = 0;
  }
  _write(instance, offset, owner, worldPass) {
    const HANDLE = instance.material, MATERIAL = this.materials.get(HANDLE);
    if (!MATERIAL) {
      throw new TypeError("PBR instance requires a live material from this renderer");
    }
    const MATRIX = Pbr2dRenderer.vector(instance.matrix, 6, -1e12, 1e12, "sprite matrix");
    const DET = MATRIX[0] * MATRIX[3] - MATRIX[1] * MATRIX[2];
    if (Math.abs(DET) < 1e-8) {
      throw new RangeError("Sprite matrix must be nonsingular");
    }
    const FRAME = instance.frame;
    let x = 0, y = 0, width = HANDLE.width, height = HANDLE.height;
    if (FRAME != null) {
      Pbr2dRenderer.vector(FRAME, 4, 0, Number.MAX_SAFE_INTEGER, "sprite frame");
      x = FRAME[0];
      y = FRAME[1];
      width = FRAME[2];
      height = FRAME[3];
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || x + width > HANDLE.width || y + height > HANDLE.height) {
        throw new RangeError("Sprite frame must lie inside every material map");
      }
    }
    const OUT = this.staging, POSE_OFFSET = worldPass ? this.worldPoseOffset : this.poseOffset;
    if (instance.pose != null) {
      if (!owner) {
        throw new TypeError("GPU posed PBR instances require gpuPoses:true and a prepared pose");
      }
      const DRAW = owner.resolve(instance.pose, PROGRAM_RESOLVE2), PART = instance.part, RECT = Pbr2dRenderer.vector(instance.localRect, 4, -1e12, 1e12, "pose localRect");
      if (DRAW.kind !== "program" || !Number.isInteger(PART) || PART < 0 || PART >= DRAW.partCount) {
        throw new TypeError("A prepared GPU keyframe pose and valid part index are required");
      }
      if (RECT[2] <= 0 || RECT[3] <= 0) {
        throw new RangeError("Pose localRect extents must be positive");
      }
      OUT.set(RECT, offset + POSE_OFFSET);
      OUT[offset + POSE_OFFSET + 4] = DRAW.row;
      OUT[offset + POSE_OFFSET + 5] = PART;
      owner.noteDraw(instance.pose);
    } else if (owner) {
      OUT[offset + POSE_OFFSET + 4] = -1;
      OUT[offset + POSE_OFFSET + 5] = 0;
    }
    OUT.set(MATRIX, offset);
    OUT[offset + 6] = Pbr2dRenderer.range(instance.z ?? 0, -1e12, 1e12, "sprite height");
    OUT[offset + 7] = Pbr2dRenderer.range(instance.opacity ?? 1, 0, 1, "sprite opacity");
    const EMISSION_SCALE = Pbr2dRenderer.range(
      instance.emissiveIntensity ?? 1,
      0,
      65504,
      "sprite emissive intensity"
    );
    if (this.materialTable) {
      OUT[offset + 8] = x;
      OUT[offset + 9] = y;
      OUT[offset + 10] = width;
      OUT[offset + 11] = height;
      OUT[offset + 12] = MATERIAL.row;
      OUT[offset + 13] = EMISSION_SCALE;
      return;
    }
    if (worldPass) {
      const ALBEDO = MATERIAL.regions[0], ORMH = MATERIAL.regions[2];
      Pbr2dRenderer.writeUv(OUT, offset + 8, ALBEDO, x, y, width, height);
      Pbr2dRenderer.writeUv(OUT, offset + 12, ORMH, x, y, width, height);
      OUT[offset + 16] = ALBEDO.layer;
      OUT[offset + 17] = ORMH ? ORMH.layer : -1;
      OUT[offset + 18] = MATERIAL.color[3];
      OUT[offset + 19] = MATERIAL.heightScale;
      return;
    }
    for (let i = 0; i < 4; i++) {
      const REGION = MATERIAL.regions[i];
      OUT[offset + 24 + i] = REGION ? REGION.layer : -1;
      Pbr2dRenderer.writeUv(OUT, offset + 8 + i * 4, REGION, x, y, width, height);
    }
    OUT.set(MATERIAL.color, offset + 28);
    OUT.set(MATERIAL.pbr, offset + 32);
    OUT.set(MATERIAL.emission, offset + 36);
    OUT[offset + 39] *= EMISSION_SCALE;
    if (this.heightLighting) {
      OUT[offset + this.reliefOffset] = MATERIAL.heightScale;
      OUT[offset + this.reliefOffset + 1] = MATERIAL.selfShadowStrength;
    }
  }
  /**
   * Draws consecutive instances in their supplied order; no material/light sort and no per-light draw.
   * lightingModel selects one precompiled model for this run. Unlit ignores ambient/lights and rejects shadow steps.
   * Relief defaults to 80% linear fill with direct lights, full albedo with no lights, and no environment fill.
   * cullLights removes only point spheres with no overlap of the affine view. Directional lights always stay.
   * useTiles selects the prepared grid. Non-affine projection falls back to ordinary forward; no light is dropped.
   * Visible lights exceeding maxLights remain an explicit error. No automatic brightness/quality reduction.
   * The caller has already bound a linear color target and flushed earlier target-specific work.
   * PERF: N × stride bytes, stream 160/184B (+height 8B), table 56/80B; ceil(N / maxInstances) draws per call.
   * Pose handles must belong to the same GPU program owner; the renderer never sorts or falls back to CPU.
   * The caller prepares all poses with the existing MeshRenderer before submission.
   * A separately enabled pose matrix-cache owner may have its own cache update pass.
   * Target reservation (one color attachment): 1080p RGBA8 7.91MiB; RGBA16F 15.82MiB; RGBA32F 31.64MiB.
   * RGBA8 clips radiance > 1. PostProcess2D owns HDR resolve and Bloom.
   * heightStrength (0..1) scales material relief. shadowSteps (0/4/8/16) must fit the prepared maximum.
   * shadowBias is in normalized height units. Only light.selfShadow === true performs the height ray march.
   * worldShadowSteps 0/8/16/32 requires a current-frame heightfield and light.castShadow:true.
   * World shadow bias is in world units; strength 0..1. World shadow replaces local march for that light.
   */
  draw(instances, {
    target,
    canvasDepth = null,
    projection,
    lightingModel = this.lightingModels[0],
    lights = EMPTY_LIGHTS,
    ambient = lightingModel === "relief" ? lights?.length ? SPRITE_FILL : NEUTRAL_FILL : BLACK2,
    environmentIntensity = this.environmentInfo && lightingModel !== "relief" ? 1 : 0,
    cullLights = this.lightGrid !== null,
    useTiles = this.lightGrid !== null,
    heightStrength = 1,
    shadowSteps = 0,
    shadowBias = 0.015,
    worldShadowSteps = 0,
    worldShadowBias = 1,
    worldShadowStrength = 1
  } = {}) {
    this._ready();
    if (this.canvasComposite) {
      if (!this.device.active || this.device.activeRenderTarget || target || !canvasDepth) {
        throw new Error("Canvas PBR requires an active default framebuffer and canvasDepth");
      }
      const {
        test: TEST = true,
        write: WRITE = false,
        func: FUNC = "lequal",
        alphaCutoff: CUTOFF = 0
      } = canvasDepth;
      this.command.depth = { test: TEST, write: WRITE, func: FUNC };
      this.uniforms.u_canvasAlphaCutoff = Pbr2dRenderer.range(CUTOFF, 0, 1, "Canvas PBR alpha cutoff");
      if (this.poseCommand) {
        this.poseCommand.depth = this.command.depth;
        this.poseUniforms.u_canvasAlphaCutoff = this.uniforms.u_canvasAlphaCutoff;
      }
    } else if (!this.device.active || !target || this.device.activeRenderTarget !== target) {
      throw new Error("PBR draw requires an explicitly bound linear render target");
    }
    if (!Array.isArray(instances)) {
      throw new TypeError("PBR instances must be an array");
    }
    if (!instances.length) {
      return 0;
    }
    const PIPELINES = this.scenePipelines.get(lightingModel);
    if (!PIPELINES) {
      throw new TypeError("Lighting model must be prepared at renderer construction");
    }
    const PROJECTION = Pbr2dRenderer.vector(projection, 9, -1e12, 1e12, "projection");
    if (lightingModel === "unlit") {
      if (shadowSteps !== 0 || worldShadowSteps !== 0) {
        throw new RangeError("Unlit draws cannot receive shadows");
      }
      this.lightStats.candidates = this.lightStats.active = this.lightStats.culled = 0;
      this._resetTileStats();
      this.unlitCommand.uniforms.u_projection = PROJECTION;
      this.unlitCommand.pipeline = PIPELINES.static;
      if (this.unlitPoseCommand) {
        this.unlitPoseCommand.pipeline = PIPELINES.posed;
      }
      this.device.flushBatchers("pbr2dDraw");
      return this._submit(instances, this.unlitCommand, this.unlitPoseCommand, false, true);
    }
    this.command.pipeline = PIPELINES.static;
    if (this.poseCommand) {
      this.poseCommand.pipeline = PIPELINES.posed;
    }
    this.uniforms.u_projection = PROJECTION;
    this.uniforms.u_ambient = Pbr2dRenderer.vector(ambient, 3, 0, 65504, "ambient");
    Pbr2dRenderer.range(environmentIntensity, 0, 65504, "environment intensity");
    if (this.environmentInfo) {
      this.environmentInfo[0] = environmentIntensity;
    } else if (environmentIntensity !== 0) {
      throw new TypeError("Environment lighting must be prepared at renderer construction");
    }
    if (typeof cullLights !== "boolean" || typeof useTiles !== "boolean" || useTiles && !this.lightGrid) {
      throw new TypeError("Invalid light culling / tiled grid selection");
    }
    const CLIP = (cullLights || useTiles) && PREPARE_LIGHT_PROJECTION(PROJECTION, this.lightClip) ? this.lightClip : null;
    this._lights(lights, cullLights ? CLIP : null);
    this._resetTileStats();
    if (!SHADOW_STEPS.includes(shadowSteps) || shadowSteps > this.maxShadowSteps) {
      throw new RangeError("shadowSteps must be 0, 4, 8 or 16 within the prepared capacity");
    }
    if (this.heightLighting) {
      this.uniforms.u_heightStrength = Pbr2dRenderer.range(heightStrength, 0, 1, "heightStrength");
      if (this.maxShadowSteps) {
        this.uniforms.u_shadowSteps = shadowSteps;
        this.uniforms.u_shadowBias = Pbr2dRenderer.range(shadowBias, 0, 0.1, "shadowBias");
      }
    }
    if (!WORLD_STEPS.includes(worldShadowSteps) || worldShadowSteps > this.maxWorldSteps) {
      throw new RangeError("worldShadowSteps must fit the prepared capacity");
    }
    if (this.maxWorldSteps) {
      if (worldShadowSteps && (this.worldFrame !== this.device.stats.frame || this.worldCommand.uniforms.u_heightStrength !== this.uniforms.u_heightStrength)) {
        throw new Error("Build the world height map in this frame with matching heightStrength");
      }
      this.uniforms.u_worldSteps = worldShadowSteps;
      this.worldSettings[1] = Pbr2dRenderer.range(worldShadowBias, 0, 1e6, "worldShadowBias");
      this.worldSettings[2] = Pbr2dRenderer.range(worldShadowStrength, 0, 1, "worldShadowStrength");
    }
    this.device.flushBatchers("pbr2dDraw");
    if (this.lightGrid) {
      this.uniforms.u_useTiles = useTiles && CLIP ? 1 : 0;
      if (this.uniforms.u_useTiles) {
        this.lightGrid.prepare(
          CLIP,
          target.width,
          target.height,
          this.lightPositions,
          this.lightColors,
          this.lightStats.active
        );
        this.lightStats.tiled = true;
        this.lightStats.tiles = this.lightGrid.tileCount;
        this.lightStats.averageTileLights = this.lightGrid.averageLights;
        this.lightStats.tileUploadBytes = this.lightGrid.uploadBytes;
      }
    }
    return this._submit(instances, this.command, this.poseCommand, false);
  }
  /**
   * Submits an existing painter-ordered list immediately, combining adjacent compatible commands.
   * Reuse the same options object for commands with the same render state in this submission.
   * Different options, different GPU pose owners or a full buffer start another run.
   * The caller still owns frame, render target and interleaving with other renderers.
   * @param {Array<{instance: object, options?: object}>} commands
   * @returns {{instances: number, runs: number, draws: number, splits: {options: number, poseOwner: number, capacity: number}}}
   */
  drawOrdered(commands) {
    this._ready();
    if (!Array.isArray(commands)) {
      throw new TypeError("Ordered PBR commands must be an array");
    }
    const RUN = this.#orderedInstances ??= [];
    if (RUN.length) {
      throw new Error("Ordered PBR submission is already active");
    }
    const REPORT = {
      instances: commands.length,
      runs: 0,
      draws: 0,
      splits: { options: 0, poseOwner: 0, capacity: 0 }
    };
    let options;
    let owner = null;
    const FLUSH = (reason) => {
      REPORT.draws += this.draw(RUN, options);
      REPORT.runs++;
      if (reason) {
        REPORT.splits[reason]++;
      }
      RUN.length = 0;
      owner = null;
    };
    try {
      for (const COMMAND of commands) {
        const INSTANCE = COMMAND?.instance;
        if (!INSTANCE || typeof INSTANCE !== "object") {
          throw new TypeError("Ordered PBR commands require an instance");
        }
        const NEXT_OPTIONS = COMMAND.options;
        const NEXT_OWNER = this.gpuPoses && INSTANCE.pose != null ? POSE_RENDERER_OF(INSTANCE.pose) : null;
        if (RUN.length) {
          if (options !== NEXT_OPTIONS) {
            FLUSH("options");
          } else if (owner && NEXT_OWNER && owner !== NEXT_OWNER) {
            FLUSH("poseOwner");
          } else if (RUN.length === this.maxInstances) {
            FLUSH("capacity");
          }
        }
        options = NEXT_OPTIONS;
        owner ??= NEXT_OWNER;
        RUN.push(INSTANCE);
      }
      if (RUN.length) {
        FLUSH();
      }
    } finally {
      RUN.length = 0;
    }
    return REPORT;
  }
  /**
   * Build one shared 2.5D heightfield before the scene target is bound. Caster list is caller-owned.
   * Bounds = [worldMinX, worldMinY, width, height]; z<=0 is empty, heights above maxHeight saturate.
   * Alpha cutoff is binary coverage, not translucent/volumetric shadows. Rebuild once per active frame.
   * PERF: one caster batch per capacity chunk, stream 80/104B or table 56/80B (static/pose).
   * No second instance buffer. One albedo read and optional ORMH read per covered pixel.
   * Receivers outside bounds and sub-texel/thin occluders can miss shadows. No per-light map allocation.
   */
  prepareWorldShadows(casters, { bounds, maxHeight, heightStrength = 1, alphaCutoff = 0.5 } = {}) {
    this._ready();
    if (!this.maxWorldSteps || !this.device.active || this.device.activeRenderTarget) {
      throw new Error("World shadow preparation requires an enabled active frame before the scene target");
    }
    if (!Array.isArray(casters)) {
      throw new TypeError("World shadow casters must be an array");
    }
    Pbr2dRenderer.vector(bounds, 4, -1e12, 1e12, "world bounds");
    Pbr2dRenderer.range(bounds[2], 1e-4, 1e12, "world bounds width");
    Pbr2dRenderer.range(bounds[3], 1e-4, 1e12, "world bounds height");
    Pbr2dRenderer.range(maxHeight, 1e-4, 1e12, "world maximum height");
    Pbr2dRenderer.range(heightStrength, 0, 1, "heightStrength");
    Pbr2dRenderer.range(alphaCutoff, 0, 1, "alphaCutoff");
    this.worldBounds.set(bounds);
    this.worldSettings[0] = maxHeight;
    const P = this.worldProjection;
    P.fill(0);
    P[0] = 2 / bounds[2];
    P[4] = -2 / bounds[3];
    P[6] = -1 - 2 * bounds[0] / bounds[2];
    P[7] = 1 + 2 * bounds[1] / bounds[3];
    P[8] = 1;
    const VALUES = this.worldCommand.uniforms;
    VALUES.u_worldHeightMax = maxHeight;
    VALUES.u_heightStrength = heightStrength;
    VALUES.u_alphaCutoff = alphaCutoff;
    this.worldFrame = -1;
    this.device.flushBatchers("worldShadowBoundary");
    this.device.bindRenderTarget(this.worldMap);
    let draws = 0;
    try {
      this.device.clear({ color: CLEAR_HEIGHT });
      if (casters.length) {
        draws = this._submit(casters, this.worldCommand, this.worldPoseCommand, true);
      }
    } finally {
      this.device.unbindRenderTarget(this.worldMap);
    }
    this.worldFrame = this.device.stats.frame;
    return draws;
  }
  _submit(instances, staticCommand, posedCommand, worldPass, unlit = false) {
    if (!this.colorAtlas || this.colorAtlas.disposed) {
      throw new Error("No live PBR material atlas");
    }
    let owner = null, poseDraw = null;
    if (this.gpuPoses) {
      for (const INSTANCE of instances) {
        if (INSTANCE.pose == null) {
          continue;
        }
        const OWNER = POSE_RENDERER_OF(INSTANCE.pose);
        if (!OWNER || OWNER.device !== this.device || owner && owner !== OWNER) {
          throw new TypeError("One live GPU pose owner from the same device is required per PBR draw");
        }
        if (!owner) {
          owner = OWNER;
          poseDraw = owner.resolve(INSTANCE.pose, PROGRAM_RESOLVE2);
          if (poseDraw.kind !== "program") {
            throw new TypeError("GPU keyframe poses are required");
          }
        }
      }
      owner?.flushUpdates();
    }
    if (this.restoreCount !== this.device.stats.restores) {
      this.device.uploadVertices(this.cornerBuffer, CORNERS2);
      this.device.uploadIndices(this.indexBuffer, QUAD_INDICES);
      this.restoreCount = this.device.stats.restores;
    }
    const COMMAND = owner ? posedCommand : staticCommand;
    COMMAND.textures[0] = this.colorAtlas.texture;
    if (!unlit) {
      const DATA = this.dataAtlas && !this.dataAtlas.disposed ? this.dataAtlas : this.colorAtlas;
      COMMAND.textures[1] = DATA.texture;
      this.dataTexel[0] = 1 / DATA.width;
      this.dataTexel[1] = 1 / DATA.height;
    }
    if (owner) {
      const UNIT = unlit ? 1 : 2;
      COMMAND.textures[UNIT] = poseDraw.textures[0];
      COMMAND.textures[UNIT + 1] = poseDraw.textures[1];
      COMMAND.textures[UNIT + 2] = poseDraw.textures[2];
      const UNIFORMS3 = COMMAND.uniforms, VALUES = staticCommand.uniforms;
      UNIFORMS3.u_projection = VALUES.u_projection;
      UNIFORMS3.u_programWidth = poseDraw.programWidth;
      if (!unlit && this.heightLighting) {
        UNIFORMS3.u_heightStrength = VALUES.u_heightStrength;
      }
      if (worldPass) {
        UNIFORMS3.u_worldHeightMax = VALUES.u_worldHeightMax;
        UNIFORMS3.u_alphaCutoff = VALUES.u_alphaCutoff;
      } else if (!unlit) {
        UNIFORMS3.u_ambient = VALUES.u_ambient;
        UNIFORMS3.u_lightCount = VALUES.u_lightCount;
        if (this.lightGrid) {
          UNIFORMS3.u_useTiles = VALUES.u_useTiles;
        }
        if (this.maxShadowSteps) {
          UNIFORMS3.u_shadowSteps = VALUES.u_shadowSteps;
          UNIFORMS3.u_shadowBias = VALUES.u_shadowBias;
        }
        if (this.maxWorldSteps) {
          UNIFORMS3.u_worldSteps = VALUES.u_worldSteps;
        }
      }
    }
    this.colorTexel[0] = 1 / this.colorAtlas.width;
    this.colorTexel[1] = 1 / this.colorAtlas.height;
    const SUBMIT_FLOATS = worldPass ? this.worldInstanceFloats : this.instanceFloats;
    let draws = 0;
    for (let start = 0; start < instances.length; start += this.maxInstances) {
      const COUNT = Math.min(this.maxInstances, instances.length - start);
      for (let i = 0; i < COUNT; i++) {
        this._write(instances[start + i], i * SUBMIT_FLOATS, owner, worldPass);
      }
      this.device.uploadVertices(this.instanceBuffer, this.staging.subarray(0, COUNT * SUBMIT_FLOATS));
      COMMAND.instances = COUNT;
      this.device.draw(COMMAND);
      draws++;
    }
    return draws;
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    if (this.device.active) {
      throw new Error("Dispose PBR renderer outside a frame");
    }
    this.disposed = true;
    this.materials.clear();
    for (const ATLAS of [this.colorAtlas, this.dataAtlas]) {
      if (ATLAS && !ATLAS.disposed) {
        ATLAS.dispose();
        if (this.device.state === "lost") {
          this.device.deleteTexture(ATLAS.texture);
        }
      }
    }
    this.lightGrid?.dispose();
    this.lightGrid = null;
    if (this.materialTable) {
      this.device.deleteTexture(this.materialTable);
      this.materialTable = null;
      this.materialRow = null;
      this.freeMaterialRows = null;
    }
    this.device.deletePipeline(this.worldPosePipeline);
    this.device.deletePipeline(this.worldPipeline);
    if (this.worldMap) {
      this.device.deleteRenderTarget(this.worldMap);
    }
    for (const PIPELINES of this.scenePipelines.values()) {
      this.device.deletePipeline(PIPELINES.posed);
      this.device.deletePipeline(PIPELINES.static);
    }
    this.scenePipelines.clear();
    this.device.deleteVertexBuffer(this.cornerBuffer);
    this.device.deleteIndexBuffer(this.indexBuffer);
    this.device.deleteVertexBuffer(this.instanceBuffer);
    this.staging = null;
  }
};

// modules/rendering/post-process-2d.js
var PostProcess2d = class {
  static resolveFragment(bloom) {
    return `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform float u_exposure;
uniform int u_tone;
uniform vec2 u_texel;
uniform vec4 u_grade;
uniform vec4 u_fx;
uniform float u_paperScale;
${bloom ? "uniform highp sampler2D u_bloom; uniform float u_bloomIntensity;" : ""}
in vec2 v_uv;
out vec4 fragColor;
vec3 scene(vec2 uv) {
    return clamp(texture(u_scene, uv).rgb, 0.0, 65504.0);
}
float paperHash(vec2 cell) {
    return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
}
float paperNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(paperHash(cell), paperHash(cell + vec2(1.0, 0.0)), u.x),
               mix(paperHash(cell + vec2(0.0, 1.0)), paperHash(cell + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
    vec3 c;
    if (u_fx.x > 0.0) {
        // Chromatic aberration: three scene samples, radial offset reaching u_fx.x pixels at the edge.
        // Only paid while the caller raises it (e.g. on hit); the neutral default keeps one sample.
        vec2 offset = (v_uv - 0.5) * (2.0 * u_fx.x) * u_texel;
        c = vec3(scene(v_uv + offset).r, scene(v_uv).g, scene(v_uv - offset).b);
    } else {
        c = scene(v_uv);
    }
    ${bloom ? "c += clamp(texture(u_bloom, v_uv).rgb, 0.0, 65504.0) * u_bloomIntensity;" : ""}
    c *= u_exposure;
    if (u_tone == 1) {
        c = c / (1.0 + c);
    } else if (u_tone == 2) {
        // ACES-style filmic fit (not the complete ACES color transform).
        c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
    }
    c = clamp(c, 0.0, 1.0);
    // Display-referred grading after tone mapping: contrast, saturation, split tone.
    c = clamp((c - 0.5) * u_grade.y + 0.5, 0.0, 1.0);
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = clamp(mix(vec3(luma), c, u_grade.x), 0.0, 1.0);
    vec3 split = mix(vec3(0.92, 0.97, 1.08), vec3(1.06, 1.0, 0.92), luma);
    c = clamp(c * mix(vec3(1.0), split, u_grade.z), 0.0, 1.0);
    if (u_grade.w > 0.0) {
        float aspect = u_texel.y / u_texel.x;
        vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0);
        float r = length(p) / (0.5 * length(vec2(aspect, 1.0)));
        c *= 1.0 - u_grade.w * smoothstep(0.65, 1.05, r);
    }
    if (u_fx.y > 0.0) {
        float hash = fract(sin(dot(gl_FragCoord.xy + u_fx.z, vec2(12.9898, 78.233))) * 43758.5453);
        c = clamp(c + (hash - 0.5) * u_fx.y, 0.0, 1.0);
    }
    if (u_fx.w > 0.0) {
        // Paper texture overlay (opt-in, default 0): static screen-space value noise,
        // two octaves plus stretched fiber streaks. It does not move with the world;
        // it is a surface finish over flat vector color, not a world texture.
        vec2 p = gl_FragCoord.xy * u_paperScale;
        float grain = paperNoise(p * 0.32) * 0.62 + paperNoise(p * 1.35) * 0.38;
        float fiber = paperNoise(vec2(p.x * 0.07, p.y * 1.9));
        float m = (grain - 0.5) * 0.17 + (fiber - 0.5) * 0.07;
        c = clamp(c * (1.0 + m * u_fx.w) + m * u_fx.w * 0.22, 0.0, 1.0);
    }
    vec3 encoded = mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
    fragColor = vec4(encoded, 1.0);
}
`;
  }
  static range(value, min, max, name) {
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(name + " is out of range");
    }
    return value;
  }
};
var QUAD = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1);
var VERTEX4 = `#version 300 es
precision highp float;
in vec2 a_corner;
out vec2 v_uv;
void main() {
    v_uv = a_corner;
    gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
var PREFILTER = `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform vec2 u_footprint;
uniform float u_threshold;
uniform float u_knee;
in vec2 v_uv;
out vec4 fragColor;
vec3 bright(vec2 uv) {
    vec3 c = clamp(texture(u_scene, uv).rgb, 0.0, 65504.0);
    float b = max(max(c.r, c.g), c.b);
    float soft = clamp(b - u_threshold + u_knee, 0.0, 2.0 * u_knee);
    soft = soft * soft / max(4.0 * u_knee, 0.00001);
    return c * clamp(max(b - u_threshold, soft) / max(b, 0.00001), 0.0, 1.0);
}
void main() {
    vec2 d = u_footprint * 0.25;
    vec3 c = bright(v_uv - d) + bright(v_uv + d);
    c += bright(v_uv + vec2(d.x, -d.y)) + bright(v_uv + vec2(-d.x, d.y));
    fragColor = vec4(c * 0.25, 1.0);
}
`;
var BLUR = `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform vec2 u_step;
in vec2 v_uv;
out vec4 fragColor;
// Nine-tap separable Gaussian approximated with five bilinear samples per pass.
void main() {
    vec3 c = texture(u_scene, v_uv).rgb * 0.227027027;
    c += (texture(u_scene, v_uv + u_step * 1.384615385).rgb
        + texture(u_scene, v_uv - u_step * 1.384615385).rgb) * 0.316216216;
    c += (texture(u_scene, v_uv + u_step * 3.230769231).rgb
        + texture(u_scene, v_uv - u_step * 3.230769231).rgb) * 0.070270270;
    fragColor = vec4(c, 1.0);
}
`;
var TONES = Object.freeze({ none: 0, reinhard: 1, filmic: 2 });
var PostProcess2D = class {
  /**
   * @param {object} device Caller-owned WebGLDevice.
   * @param {object} options
   * @param {number} options.width Scene target width in pixels.
   * @param {number} options.height Scene target height in pixels.
   * @param {boolean} [options.depth=false] Scene-only depth attachment; caller clears depth explicitly.
   * @param {boolean} [options.stencil=false] Scene-only stencil attachment.
   * @param {boolean} [options.hdr=false] RGBA16F, 8B/pixel vs RGBA8 4B/pixel. 1080p: 15.82 vs 7.91MiB.
   * @param {number} [options.bloomScale=0] 0, 0.25 or 0.5; HDR only. Allocates two scaled RGBA16F targets.
   * PERF: at 1080p quarter resolution costs 1.98MiB, half resolution 7.91MiB (both targets together).
   * All shaders, buffers and targets are created here, outside gameplay. Changing settings never recompiles.
   */
  constructor(device, { width, height, hdr = false, bloomScale = 0, depth = false, stencil = false } = {}) {
    if (!device?.createRenderTarget || device.state !== "ready" || device.active) {
      throw new TypeError("A ready WebGLDevice outside a frame is required");
    }
    if (typeof hdr !== "boolean" || ![0, 0.25, 0.5].includes(bloomScale) || bloomScale > 0 && !hdr) {
      throw new RangeError("Bloom requires HDR and scale 0.25 or 0.5; use 0 to disable");
    }
    if (typeof depth !== "boolean" || typeof stencil !== "boolean") {
      throw new TypeError("depth and stencil must be boolean");
    }
    if (hdr && !device.halfFloatRenderTargetsSupported) {
      throw new Error("HDR requires RGBA16F render target support");
    }
    if (bloomScale && device.maxTextures < 2) {
      throw new Error("Bloom resolve requires two texture units");
    }
    this.device = device;
    this.hdr = hdr;
    this.bloomScale = bloomScale;
    this.target = null;
    this.bloomA = null;
    this.bloomB = null;
    this.buffer = null;
    this.pipelines = [];
    this.disposed = false;
    try {
      this.target = device.createRenderTarget(width, height, {
        format: hdr ? "rgba16f" : "rgba",
        depth,
        stencil
      });
      this.buffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
      device.uploadVertices(this.buffer, QUAD);
      this.texel = [1 / width, 1 / height];
      this.grainSeed = 0;
      this.resolveCommand = this._command(
        PostProcess2d.resolveFragment(false),
        {
          u_scene: "1i",
          u_exposure: "1f",
          u_tone: "1i",
          u_texel: "2fv",
          u_grade: "4fv",
          u_fx: "4fv",
          u_paperScale: "1f"
        },
        [this.target],
        {
          u_scene: 0,
          u_exposure: 1,
          u_tone: 0,
          u_texel: this.texel,
          u_grade: [1, 1, 0, 0],
          u_fx: [0, 0, 0, 0],
          u_paperScale: 1
        }
      );
      if (bloomScale) {
        const W = Math.max(1, Math.ceil(width * bloomScale)), H = Math.max(1, Math.ceil(height * bloomScale));
        this.bloomA = device.createRenderTarget(W, H, { format: "rgba16f" });
        this.bloomB = device.createRenderTarget(W, H, { format: "rgba16f" });
        this.prefilter = this._command(
          PREFILTER,
          { u_scene: "1i", u_footprint: "2f", u_threshold: "1f", u_knee: "1f" },
          [this.target],
          { u_scene: 0, u_footprint: [1 / W, 1 / H], u_threshold: 1, u_knee: 0.5 }
        );
        this.blur = this._command(BLUR, { u_scene: "1i", u_step: "2f" }, [this.bloomA], {
          u_scene: 0,
          u_step: [1 / W, 0]
        });
        this.horizontal = [1 / W, 0];
        this.vertical = [0, 1 / H];
        this.bloomCommand = this._command(
          PostProcess2d.resolveFragment(true),
          {
            u_scene: "1i",
            u_exposure: "1f",
            u_tone: "1i",
            u_texel: "2fv",
            u_grade: "4fv",
            u_fx: "4fv",
            u_paperScale: "1f",
            u_bloom: "1i",
            u_bloomIntensity: "1f"
          },
          [this.target, this.bloomA],
          {
            u_scene: 0,
            u_exposure: 1,
            u_tone: 0,
            u_texel: this.texel,
            u_grade: [1, 1, 0, 0],
            u_fx: [0, 0, 0, 0],
            u_paperScale: 1,
            u_bloom: 1,
            u_bloomIntensity: 0
          }
        );
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
    this.restoreCount = device.stats.restores;
  }
  _command(fragment, uniforms, textures, values) {
    const PIPELINE = this.device.createPipeline({
      vertex: VERTEX4,
      fragment,
      stride: 8,
      attributes: [{ name: "a_corner", size: 2, offset: 0 }],
      uniforms
    });
    this.pipelines.push(PIPELINE);
    return { pipeline: PIPELINE, buffer: this.buffer, count: 6, uniforms: values, textures, blend: false };
  }
  _pass(target, command) {
    this.device.bindRenderTarget(target);
    try {
      this.device.draw(command);
    } finally {
      this.device.unbindRenderTarget(target);
    }
  }
  /**
   * Resolve the already-rendered opaque scene to the default framebuffer, then draw unlit UI.
   * Caller must unbind the scene and flush scene-specific work first. Exposure is a linear multiplier.
   * Bloom threshold/knee apply before exposure. Intensity=0 skips all three bloom passes and its sample.
   * Grading options are display-referred and default to neutral: vignette 0..1 darkens corners,
   * chromaticAberration is a radial pixel offset at the screen edge (raise briefly on hit, else 0),
   * saturation/contrast are multipliers around 1, splitTone 0..1 tints shadows cool and highlights
   * warm, grain 0..1 adds animated hash noise, paperTexture 0..1 adds a static
   * screen-space paper overlay (opt-in only; every preset keeps it 0, and 0 skips
   * the branch so it costs no pass and no sample). paperScale multiplies the
   * pattern frequency in backing pixels; pass 1/dpr to keep a constant CSS size.
   * A quality preset object from
   * resolveVisualFloorPreset can be passed directly; unknown keys are ignored.
   * PERF: always one full-resolution sRGB pass; optional bloom adds exactly 3 scaled draws
   * (4 + 5 + 5 samples per scaled pixel), plus one bloom sample per output pixel.
   * Grading adds no pass; chromaticAberration > 0 raises scene samples from 1 to 3 for that frame.
   * Cost is independent of sprite/light counts; actual GPU time depends on resolution/device.
   */
  resolve({
    exposure = 1,
    toneMapping = "none",
    bloomIntensity = 0,
    bloomThreshold = 1,
    bloomKnee = 0.5,
    vignette = 0,
    chromaticAberration = 0,
    saturation = 1,
    contrast = 1,
    splitTone = 0,
    grain = 0,
    paperTexture = 0,
    paperScale = 1
  } = {}) {
    const DEVICE = this.device;
    if (this.disposed || DEVICE.state !== "ready" || !DEVICE.active || DEVICE.activeRenderTarget) {
      throw new Error("Resolve requires a live active frame with the default framebuffer bound");
    }
    if (!DEVICE.isRenderTargetAvailable(this.target)) {
      throw new Error("Scene target is unavailable");
    }
    if (!Object.hasOwn(TONES, toneMapping)) {
      throw new TypeError("Unknown tone mapping mode");
    }
    PostProcess2d.range(exposure, 0, 16, "exposure");
    PostProcess2d.range(bloomIntensity, 0, 16, "bloomIntensity");
    PostProcess2d.range(bloomThreshold, 0, 65504, "bloomThreshold");
    PostProcess2d.range(bloomKnee, 0, 65504, "bloomKnee");
    PostProcess2d.range(vignette, 0, 1, "vignette");
    PostProcess2d.range(chromaticAberration, 0, 64, "chromaticAberration");
    PostProcess2d.range(saturation, 0, 4, "saturation");
    PostProcess2d.range(contrast, 0, 4, "contrast");
    PostProcess2d.range(splitTone, 0, 1, "splitTone");
    PostProcess2d.range(grain, 0, 1, "grain");
    PostProcess2d.range(paperTexture, 0, 1, "paperTexture");
    PostProcess2d.range(paperScale, 0.05, 8, "paperScale");
    if (bloomIntensity > 0 && (!this.bloomA || !this.bloomB || !DEVICE.isRenderTargetAvailable(this.bloomA) || !DEVICE.isRenderTargetAvailable(this.bloomB))) {
      throw new Error("Bloom targets must be available and prepared before the frame");
    }
    DEVICE.flushBatchers("postProcessResolve");
    if (this.restoreCount !== DEVICE.stats.restores) {
      DEVICE.uploadVertices(this.buffer, QUAD);
      this.restoreCount = DEVICE.stats.restores;
    }
    let command = this.resolveCommand;
    if (bloomIntensity > 0) {
      this.prefilter.uniforms.u_threshold = bloomThreshold;
      this.prefilter.uniforms.u_knee = bloomKnee;
      this._pass(this.bloomA, this.prefilter);
      this.blur.textures[0] = this.bloomA;
      this.blur.uniforms.u_step = this.horizontal;
      this._pass(this.bloomB, this.blur);
      this.blur.textures[0] = this.bloomB;
      this.blur.uniforms.u_step = this.vertical;
      this._pass(this.bloomA, this.blur);
      command = this.bloomCommand;
      command.uniforms.u_bloomIntensity = bloomIntensity;
    }
    command.uniforms.u_exposure = exposure;
    command.uniforms.u_tone = TONES[toneMapping];
    const GRADE = command.uniforms.u_grade, FX = command.uniforms.u_fx;
    GRADE[0] = saturation;
    GRADE[1] = contrast;
    GRADE[2] = splitTone;
    GRADE[3] = vignette;
    FX[0] = chromaticAberration;
    FX[1] = grain;
    FX[3] = paperTexture;
    command.uniforms.u_paperScale = paperScale;
    if (grain > 0) {
      this.grainSeed = (this.grainSeed + 1) % 1024;
      FX[2] = this.grainSeed;
    }
    DEVICE.draw(command);
    return bloomIntensity > 0 ? 4 : 1;
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    if (this.device.active) {
      throw new Error("Dispose post processing outside a frame");
    }
    this.disposed = true;
    for (const TARGET of [this.target, this.bloomA, this.bloomB]) {
      if (TARGET) {
        this.device.deleteRenderTarget(TARGET);
      }
    }
    for (const PIPELINE of this.pipelines) {
      this.device.deletePipeline(PIPELINE);
    }
    if (this.buffer) {
      this.device.deleteVertexBuffer(this.buffer);
    }
  }
};

// modules/rendering/visual-floor-presets.js
var VisualFloorPresets = class {
  /**
   * Pick the effective preset for a device, applying the visual-floor fallbacks.
   * @param {object} device WebGLDevice (or a capability bag with the same fields).
   * @param {boolean} [device.halfFloatRenderTargetsSupported] RGBA16F render-target support.
   * @param {number} [device.maxTextures] Texture units; bloom resolve needs two.
   * @param {object} [options]
   * @param {'low'|'med'|'high'} [options.tier='med'] Requested tier; mobile default is med.
   * @param {number} [options.width] CSS viewport width, for the backing-pixel cap.
   * @param {number} [options.height] CSS viewport height, for the backing-pixel cap.
   * @param {number} [options.devicePixelRatio=1] Native DPR before the tier cap.
   * @param {object} [options.overrides] Game-owned values merged over the preset.
   * @returns {object} A mutable copy: preset fields plus requestedTier and the capped dpr.
   *     HDR fallbacks win over overrides, so the result is always constructible on this device.
   */
  static resolveVisualFloorPreset(device, { tier = "med", width, height, devicePixelRatio = 1, overrides } = {}) {
    if (!Object.hasOwn(VISUAL_FLOOR_QUALITY_PRESETS, tier)) {
      throw new TypeError("Unknown visual floor quality tier: " + tier);
    }
    if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
      throw new RangeError("devicePixelRatio is out of range");
    }
    const HDR_SUPPORTED = Boolean(device?.halfFloatRenderTargetsSupported) && (device?.maxTextures ?? 0) >= 2;
    let effective = tier;
    if (effective !== "low" && !HDR_SUPPORTED) {
      effective = "low";
    }
    if (effective === "high" && Number.isFinite(width) && Number.isFinite(height)) {
      const DPR = Math.min(devicePixelRatio, VISUAL_FLOOR_QUALITY_PRESETS.high.maxDpr);
      if (width * height * DPR * DPR > MAX_HIGH_BACKING_PIXELS) {
        effective = "med";
      }
    }
    const PRESET = { ...VISUAL_FLOOR_QUALITY_PRESETS[effective], ...overrides ?? {} };
    PRESET.tier = effective;
    PRESET.requestedTier = tier;
    if (!HDR_SUPPORTED && PRESET.hdr) {
      PRESET.hdr = false;
      PRESET.bloomScale = 0;
      PRESET.bloomIntensity = 0;
    }
    if (!PRESET.hdr) {
      PRESET.bloomScale = 0;
      PRESET.bloomIntensity = 0;
    }
    PRESET.dpr = Math.min(devicePixelRatio, PRESET.maxDpr);
    return PRESET;
  }
};
var RESOLVE_VISUAL_FLOOR_PRESET = VisualFloorPresets.resolveVisualFloorPreset;
var VISUAL_FLOOR_QUALITY_PRESETS = Object.freeze({
  low: Object.freeze({
    tier: "low",
    hdr: false,
    bloomScale: 0,
    bloomIntensity: 0,
    bloomThreshold: 1,
    bloomKnee: 0.5,
    exposure: 1,
    toneMapping: "filmic",
    vignette: 0.18,
    chromaticAberration: 0,
    saturation: 1,
    contrast: 1,
    splitTone: 0,
    grain: 0,
    paperTexture: 0,
    maxDpr: 1.5,
    particleLimit: 500,
    trailLimit: 8,
    shadowLimit: 128
  }),
  med: Object.freeze({
    tier: "med",
    hdr: true,
    bloomScale: 0.25,
    bloomIntensity: 0.35,
    bloomThreshold: 1,
    bloomKnee: 0.5,
    exposure: 1,
    toneMapping: "filmic",
    vignette: 0.22,
    chromaticAberration: 0,
    saturation: 1,
    contrast: 1,
    splitTone: 0,
    grain: 0,
    paperTexture: 0,
    maxDpr: 2,
    particleLimit: 2e3,
    trailLimit: 24,
    shadowLimit: 256
  }),
  high: Object.freeze({
    tier: "high",
    hdr: true,
    bloomScale: 0.5,
    bloomIntensity: 0.35,
    bloomThreshold: 1,
    bloomKnee: 0.5,
    exposure: 1,
    toneMapping: "filmic",
    vignette: 0.22,
    chromaticAberration: 0,
    saturation: 1,
    contrast: 1,
    splitTone: 0,
    grain: 0.015,
    paperTexture: 0,
    maxDpr: 2,
    particleLimit: 6e3,
    trailLimit: 64,
    shadowLimit: 512
  })
});
var MAX_HIGH_BACKING_PIXELS = 25e5;

// modules/rendering/depth-code.js
var DEPTH_CODE_MAX = 16777215;
var DepthCode = class _DepthCode {
  static fromWindow(depth) {
    if (!Number.isFinite(depth) || depth < 0 || depth > 1) {
      throw new RangeError("Window depth must be in [0,1]");
    }
    return Math.round(depth * DEPTH_CODE_MAX);
  }
  static rawFromClip(depth) {
    if (!Number.isFinite(depth) || depth < -1 || depth > 1) {
      throw new RangeError("Clip depth must be in [-1,1]");
    }
    return (depth + 1) / 2 * DEPTH_CODE_MAX;
  }
  static fromClip(depth) {
    return Math.round(_DepthCode.rawFromClip(depth));
  }
};
var DEPTH_SAMPLE_GLSL = `float receiverDepth(highp sampler2DArray source, vec4 transform, vec4 bounds, float layer) {
    vec2 samplePoint = floor(gl_FragCoord.xy * transform.xy + transform.zw);
    if (!all(greaterThanEqual(samplePoint, bounds.xy)) || !all(lessThan(samplePoint, bounds.zw))) discard;
    ivec2 cell = ivec2(samplePoint);
    vec4 packedSample = texelFetch(source, ivec3(cell,int(layer)), 0);
    if (packedSample.a < 1.0) discard;
    return dot(floor(packedSample.rgb*255.0+0.5),vec3(65536.0,256.0,1.0)) / 16777215.0;
}`;
var DepthSample = class {
  static validate(sample, texture) {
    if (!sample || !texture || sample.transform?.length !== 4 || sample.bounds?.length !== 4 || Math.fround(sample.transform[0]) === 0 || Math.fround(sample.transform[1]) === 0 || sample.bounds[0] < 0 || sample.bounds[1] < 0 || sample.bounds[2] > texture.width || sample.bounds[3] > texture.height || sample.bounds[0] >= sample.bounds[2] || sample.bounds[1] >= sample.bounds[3] || !Number.isInteger(sample.layer) || sample.layer < 0 || sample.layer >= texture.layers) {
      throw new RangeError("Invalid framebuffer depth sample region");
    }
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(Math.fround(sample.transform[i])) || !Number.isSafeInteger(sample.bounds[i])) {
        throw new RangeError("Invalid framebuffer depth sample coordinate");
      }
    }
  }
};

// modules/rendering/surface-depth-renderer.js
var SURFACE_VERTEX = `#version 300 es
precision highp float;
in vec2 a_position;
in vec2 a_colorUV;
in vec2 a_depthUV;
in vec2 a_layers;
uniform mat3 u_projection;
out highp vec2 v_position;
out highp vec2 v_colorUV;
out highp vec2 v_depthUV;
flat out highp vec2 v_layers;
void main(){
    vec3 p=u_projection*vec3(a_position,1.0);
    gl_Position=vec4(p.xy,0.0,1.0);
    v_position=a_position;v_colorUV=a_colorUV;v_depthUV=a_depthUV;v_layers=a_layers;
}`;
var SURFACE_FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2DArray u_color;
uniform highp sampler2DArray u_depth;
uniform float u_opacity;
uniform int u_opaque;
uniform vec4 u_aperture;
uniform vec2 u_cut;
uniform vec4 u_sampleTransform;
uniform vec4 u_sampleBounds;
uniform int u_mapped;
in highp vec2 v_position;
in highp vec2 v_colorUV;
in highp vec2 v_depthUV;
flat in highp vec2 v_layers;
out vec4 fragColor;
${DEPTH_SAMPLE_GLSL}
void main(){
    ivec3 size=textureSize(u_depth,0);
    ivec2 cell=clamp(ivec2(floor(v_depthUV*vec2(size.xy))),ivec2(0),size.xy-1);
    float depth;
    if(u_mapped==1) depth=receiverDepth(u_depth,u_sampleTransform,u_sampleBounds,v_layers.y);
    else {
      vec4 packedDepth=texelFetch(u_depth,ivec3(cell,int(v_layers.y)),0);
      if(packedDepth.a<1.0)discard;
      vec3 bytes=floor(packedDepth.rgb*255.0+0.5);
      depth=dot(bytes,vec3(65536.0,256.0,1.0))/${DEPTH_CODE_MAX}.0;
    }
    float opacity=u_opacity;
    if(u_cut.y<1.0&&depth<u_cut.x){
        vec2 delta=(v_position-u_aperture.xy)/u_aperture.zw;
        if(dot(delta,delta)<1.0)opacity*=u_cut.y;
    }
    vec4 ink=texture(u_color,vec3(v_colorUV,v_layers.x))*opacity;
    if(ink.a<=0.0)discard;
    bool opaque=ink.a>=1.0;
    if(opaque!=(u_opaque==1))discard;
    gl_FragDepth=depth;
    fragColor=ink;
}`;
var MASK_FRAGMENT = SURFACE_FRAGMENT.replace(
  "uniform vec2 u_cut;",
  "uniform vec2 u_cut;\nuniform sampler2D u_mask;\nuniform vec4 u_maskRect;"
).replace(
  "vec2 delta=(v_position-u_aperture.xy)/u_aperture.zw;\n        if(dot(delta,delta)<1.0)opacity*=u_cut.y;",
  "vec2 local=floor(gl_FragCoord.xy-u_maskRect.xy);\n        if(all(greaterThanEqual(local,vec2(0.0)))&&all(lessThan(local,u_maskRect.zw))){\n            float coverage=clamp(texelFetch(u_mask,ivec2(local),0).a,0.0,1.0);\n            opacity*=mix(1.0,u_cut.y,coverage);\n        }"
);
var STRIDE = 8;
var OPAQUE_DEPTH = Object.freeze({ test: true, write: true, func: "lequal" });
var TRANSLUCENT_DEPTH = Object.freeze({ test: true, write: false, func: "lequal" });
var SurfaceDepthRenderer = class _SurfaceDepthRenderer {
  constructor(device, { capacityVertices, apertureMask = false } = {}) {
    if (!device || device.state !== "ready" || device.active || device.maxTextures < 2) {
      throw new TypeError("A ready device with two texture units outside a frame is required");
    }
    if (!Number.isSafeInteger(capacityVertices) || capacityVertices < 3 || capacityVertices % 3 !== 0) {
      throw new RangeError("capacityVertices must be a positive multiple of three");
    }
    if (typeof apertureMask !== "boolean" || apertureMask && device.maxTextures < 3) {
      throw new TypeError("Masked surface depth requires three texture units");
    }
    this.device = device;
    this.maskPipeline = null;
    this.capacityVertices = capacityVertices;
    this.pipeline = null;
    this.buffer = null;
    this.disposed = false;
    try {
      this.pipeline = device.createPipeline(_SurfaceDepthRenderer.pipelineOptions(SURFACE_FRAGMENT, false));
      if (apertureMask) {
        this.maskPipeline = device.createPipeline(_SurfaceDepthRenderer.pipelineOptions(MASK_FRAGMENT, true));
      }
      this.buffer = device.createVertexBuffer({ capacityBytes: capacityVertices * STRIDE * 4 });
    } catch (error) {
      this.dispose();
      throw error;
    }
    this.textures = [];
    this.uniforms = {
      u_projection: null,
      u_color: 0,
      u_depth: 1,
      u_opacity: 1,
      u_opaque: 1,
      u_aperture: new Float32Array([0, 0, 1, 1]),
      u_cut: new Float32Array([0, 1]),
      u_sampleTransform: new Float32Array(4),
      u_sampleBounds: new Float32Array(4),
      u_mapped: 0
    };
    this.maskUniforms = this.maskPipeline ? { ...this.uniforms, u_mask: 2, u_maskRect: new Float32Array(4) } : null;
    this.command = {
      pipeline: this.pipeline,
      buffer: this.buffer,
      count: 0,
      uniforms: this.uniforms,
      textures: this.textures,
      blend: "source-over",
      depth: OPAQUE_DEPTH,
      stencil: false
    };
  }
  static pipelineOptions(fragment, mask) {
    return {
      vertex: SURFACE_VERTEX,
      fragment,
      stride: STRIDE * 4,
      attributes: [
        { name: "a_position", size: 2, offset: 0 },
        { name: "a_colorUV", size: 2, offset: 8 },
        { name: "a_depthUV", size: 2, offset: 16 },
        { name: "a_layers", size: 2, offset: 24 }
      ],
      uniforms: {
        u_projection: "matrix3fv",
        u_color: "1i",
        u_depth: "1i",
        u_opacity: "1f",
        u_opaque: "1i",
        u_aperture: "4fv",
        u_cut: "2fv",
        u_sampleTransform: "4fv",
        u_sampleBounds: "4fv",
        u_mapped: "1i",
        ...mask ? { u_mask: "1i", u_maskRect: "4fv" } : {}
      }
    };
  }
  /** Encodes one valid normalized window depth [0,1] to four RGBA bytes. */
  static encodeDepth(depth, out, offset = 0) {
    if (!Number.isFinite(depth) || depth < 0 || depth > 1 || !(out instanceof Uint8Array) || !Number.isSafeInteger(offset) || offset < 0 || offset + 4 > out.length) {
      throw new RangeError("Depth encoding requires [0,1] and four available Uint8 bytes");
    }
    const N = DepthCode.fromWindow(depth);
    out[offset] = N >>> 16;
    out[offset + 1] = N >>> 8 & 255;
    out[offset + 2] = N & 255;
    out[offset + 3] = 255;
  }
  /** Draw one compatible triangle batch; flush other renderer owners first. */
  draw({
    vertices,
    projection,
    colorTexture,
    depthTexture,
    pass = "opaque",
    opacity = 1,
    aperture = null,
    stencil = false,
    sample = null,
    mask = null
  } = {}) {
    const DEVICE = this.device;
    if (this.disposed || DEVICE.state !== "ready" || !DEVICE.active || !DEVICE.activeDepthAvailable) {
      throw new Error("Surface depth requires a live active depth-capable framebuffer");
    }
    if (!(vertices instanceof Float32Array) || vertices.length % (STRIDE * 3) !== 0 || vertices.length / STRIDE > this.capacityVertices) {
      throw new RangeError("Surface triangles exceed the prepared Float32 vertex capacity");
    }
    if (!projection || projection.length !== 9 || !Array.from(projection).every(Number.isFinite)) {
      throw new TypeError("Surface projection must contain nine finite values");
    }
    if (colorTexture === depthTexture || !DEVICE.isTextureArray(colorTexture, "image") || !DEVICE.isTextureArray(depthTexture, "data")) {
      throw new TypeError("Separate image and raw data texture arrays are required");
    }
    if (pass !== "opaque" && pass !== "translucent" || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
      throw new RangeError("Invalid surface alpha pass");
    }
    if (mask !== null && aperture !== null) {
      throw new TypeError("Choose ellipse or framebuffer mask, not both");
    }
    const U = mask === null ? this.uniforms : this.maskUniforms;
    if (mask !== null) {
      this.validateMask(mask, U);
    }
    U.u_mapped = Number(sample !== null);
    if (sample !== null) {
      DepthSample.validate(sample, depthTexture);
      U.u_sampleTransform.set(sample.transform);
      U.u_sampleBounds.set(sample.bounds);
    }
    U.u_cut[0] = 0;
    U.u_cut[1] = 1;
    if (mask !== null) {
      U.u_cut[0] = mask.depth;
      U.u_cut[1] = mask.opacity;
    }
    if (aperture !== null) {
      const { x: X, y: Y, radiusX: RX, radiusY: RY, depth: DEPTH, opacity: OPACITY } = aperture;
      if (![X, Y, RX, RY, DEPTH, OPACITY].every(Number.isFinite) || RX <= 0 || RY <= 0 || DEPTH < 0 || DEPTH > 1 || OPACITY < 0 || OPACITY > 1) {
        throw new RangeError("Invalid surface aperture");
      }
      U.u_aperture[0] = X;
      U.u_aperture[1] = Y;
      U.u_aperture[2] = RX;
      U.u_aperture[3] = RY;
      U.u_cut[0] = DEPTH;
      U.u_cut[1] = OPACITY;
    }
    for (let at = 0; at < vertices.length; at += STRIDE) {
      for (let j = 0; j < STRIDE; j++) {
        if (!Number.isFinite(vertices[at + j])) {
          throw new TypeError("Surface vertices must be finite");
        }
        if (j >= 2 && j < 6 && (vertices[at + j] < 0 || vertices[at + j] > 1)) {
          throw new RangeError("Surface UV must be in [0,1]");
        }
      }
      const COLOR = vertices[at + 6], DEPTH = vertices[at + 7], START = at - at % (STRIDE * 3);
      if (!Number.isInteger(COLOR) || COLOR < 0 || COLOR >= colorTexture.layers || !Number.isInteger(DEPTH) || DEPTH < 0 || DEPTH >= depthTexture.layers || COLOR !== vertices[START + 6] || sample !== null && DEPTH !== sample.layer || DEPTH !== vertices[START + 7]) {
        throw new RangeError("Each triangle requires a single valid color and depth layer");
      }
    }
    if (!vertices.length) {
      return;
    }
    DEVICE.uploadVertices(this.buffer, vertices);
    U.u_projection = projection;
    U.u_opacity = opacity;
    U.u_opaque = Number(pass === "opaque");
    this.textures.push(colorTexture, depthTexture);
    if (mask !== null) {
      this.textures.push(mask.texture);
    }
    this.command.pipeline = mask === null ? this.pipeline : this.maskPipeline;
    this.command.uniforms = U;
    this.command.count = vertices.length / STRIDE;
    this.command.depth = pass === "opaque" ? OPAQUE_DEPTH : TRANSLUCENT_DEPTH;
    this.command.stencil = stencil;
    try {
      DEVICE.draw(this.command);
    } finally {
      this.textures.length = 0;
      U.u_projection = null;
      this.command.stencil = false;
    }
  }
  validateMask(mask, uniforms) {
    const DEVICE = this.device, TARGET = DEVICE.activeRenderTarget ?? DEVICE.canvas;
    if (!this.maskPipeline || !uniforms || !DEVICE.renderTargets.has(mask.texture) || mask.texture === DEVICE.activeRenderTarget) {
      throw new TypeError("Masked surface requires a separate live render target");
    }
    const { x: X, y: Y, width: WIDTH, height: HEIGHT, depth: DEPTH, opacity: OPACITY } = mask;
    if (!Number.isSafeInteger(X) || !Number.isSafeInteger(Y) || !Number.isSafeInteger(WIDTH) || !Number.isSafeInteger(HEIGHT) || X < 0 || Y < 0 || WIDTH < 1 || HEIGHT < 1 || WIDTH > mask.texture.width || HEIGHT > mask.texture.height || X + WIDTH > TARGET.width || Y + HEIGHT > TARGET.height || !Number.isFinite(DEPTH) || DEPTH < 0 || DEPTH > 1 || !Number.isFinite(OPACITY) || OPACITY < 0 || OPACITY > 1) {
      throw new RangeError("Invalid framebuffer aperture mask region");
    }
    uniforms.u_maskRect[0] = X;
    uniforms.u_maskRect[1] = Y;
    uniforms.u_maskRect[2] = WIDTH;
    uniforms.u_maskRect[3] = HEIGHT;
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    if (this.device.active) {
      throw new Error("Dispose surface renderer outside a frame");
    }
    if (this.maskPipeline) {
      this.device.deletePipeline(this.maskPipeline);
    }
    if (this.pipeline) {
      this.device.deletePipeline(this.pipeline);
    }
    if (this.buffer) {
      this.device.deleteVertexBuffer(this.buffer);
    }
    this.disposed = true;
  }
};
export {
  FontAssetLoader,
  GlyphAtlas,
  MeshBuilder,
  MeshRenderer,
  Pbr2DRenderer,
  PoseRenderer,
  PostProcess2D,
  PrimitivePainter,
  SurfaceDepthRenderer,
  TextureAtlasArray,
  VECTOR_RENDERER_ATLAS_REGIONS,
  VISUAL_FLOOR_QUALITY_PRESETS,
  VectorContext,
  VectorRenderer,
  WebGLDevice,
  BUILD_YARN_SURFACE_GEOMETRY as buildYarnSurfaceGeometry,
  BUILD_YARN_SURFACE_MESH as buildYarnSurfaceMesh,
  COMPILE_POSE_CHANNELS as compilePoseChannels,
  CONFIGURE_RENDERING_CONTRACT as configureRenderingContract,
  createSpriteAnimation,
  ESTIMATE_TEXTURE_ATLAS_LAYERS as estimateTextureAtlasLayers,
  HAS_OPAQUE_COVERAGE as hasOpaqueCoverage,
  LOAD_PBR_MAPS as loadPbrMaps,
  RENDERING_CONTRACT_STATS as renderingContractStats,
  RESOLVE_VISUAL_FLOOR_PRESET as resolveVisualFloorPreset
};
