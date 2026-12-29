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

// modules/blob-shadow/index.js
var BlobShadow = class _BlobShadow {
  static finite(n, name) {
    if (!Number.isFinite(n)) {
      throw new TypeError(`${name} must be finite`);
    }
    return n;
  }
  static nonNegative(n, name) {
    _BlobShadow.finite(n, name);
    if (n < 0) {
      throw new RangeError(`${name} must be non-negative`);
    }
    return n;
  }
  static clamp(n, lo, hi) {
    return Math.min(hi, Math.max(lo, n));
  }
  static color(value, name) {
    if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
      throw new TypeError(`${name} must be [r, g, b] finite numbers`);
    }
    return value;
  }
  /**
   * 액터 표시 포즈를 접지 그림자 타원으로 바꾼다. 무상태·할당 없음(out 재사용 시).
   *
   * 높이 감쇠 규칙 (되돌리기 비싼 기본값이라 여기 고정한다):
   *   fade = 1 / (1 + height / heightScale)
   *   alpha = baseAlpha * fade            (height=heightScale에서 절반)
   *   반경 배율 = 1 + maxGrowth * (1-fade) (유계 성장, 무한히 퍼지지 않음)
   *   softness = baseSoftness + softnessGain * (1-fade) (높을수록 경계가 흐려짐)
   *   중심 오프셋 = 광원 반대 방향(lightX, lightY) * height * lightOffset
   * heightScale 기본값은 radius*2.2라 액터 크기에 비례한다. 단위는 전부 게임
   * 단위(예제는 px)이며 x·y는 지면 접지점(발밑)이다. height는 그 위로 뜬
   * 높이로, 점프·비행·낙하 표시 포즈에서 게임이 계산해 넘긴다.
   *
   * out: { x, y, radiusX, radiusY, alpha, softness, visible }
   * softness는 반경 중 알파가 떨어지는 비율(0=딱딱한 경계, 1=중심부터 페이드).
   */
  static blobShadowInto({
    x,
    y,
    height = 0,
    radius,
    radiusY = null,
    squash = 0.42,
    alpha = 0.44,
    softness = 0.55,
    heightScale = null,
    maxGrowth = 0.9,
    softnessGain = 0.35,
    lightX = 0,
    lightY = 0,
    lightOffset = 0.35
  } = {}, out = {}) {
    _BlobShadow.finite(x, "x");
    _BlobShadow.finite(y, "y");
    _BlobShadow.nonNegative(height, "height");
    if (!(radius > 0) || !Number.isFinite(radius)) {
      throw new RangeError("radius must be positive");
    }
    const BASE_RADIUS_Y = radiusY === null ? radius * _BlobShadow.nonNegative(squash, "squash") : _BlobShadow.nonNegative(radiusY, "radiusY");
    const SCALE = heightScale === null ? radius * 2.2 : heightScale;
    if (!(SCALE > 0) || !Number.isFinite(SCALE)) {
      throw new RangeError("heightScale must be positive");
    }
    _BlobShadow.nonNegative(maxGrowth, "maxGrowth");
    _BlobShadow.nonNegative(softnessGain, "softnessGain");
    _BlobShadow.finite(lightX, "lightX");
    _BlobShadow.finite(lightY, "lightY");
    _BlobShadow.nonNegative(lightOffset, "lightOffset");
    const FADE = 1 / (1 + height / SCALE);
    const GROWTH = 1 + maxGrowth * (1 - FADE);
    out.x = x + lightX * height * lightOffset;
    out.y = y + lightY * height * lightOffset;
    out.radiusX = radius * GROWTH;
    out.radiusY = BASE_RADIUS_Y * GROWTH;
    out.alpha = _BlobShadow.clamp(_BlobShadow.finite(alpha, "alpha"), 0, 1) * FADE;
    out.softness = _BlobShadow.clamp(
      _BlobShadow.clamp(_BlobShadow.finite(softness, "softness"), 0, 1) + softnessGain * (1 - FADE),
      0,
      1
    );
    out.visible = out.alpha >= MIN_VISIBLE_ALPHA && out.radiusX > 0 && out.radiusY > 0;
    return out;
  }
  /**
   * Canvas2D 페인터. shadow는 blobShadowInto 결과, rgb는 sRGB 0..255 삼중값이다.
   * 현재 변환(카메라)을 그대로 받으므로 게임이 쓰는 좌표계에서 호출한다.
   * 보이지 않는 그림자는 아무것도 그리지 않는다.
   */
  static drawBlobShadow2D(context, shadow, { rgb = [16, 18, 38] } = {}) {
    if (!context?.createRadialGradient || !context?.save) {
      throw new TypeError("A CanvasRenderingContext2D is required");
    }
    if (!shadow?.visible) {
      return false;
    }
    if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) {
      throw new TypeError("rgb must be [r, g, b] in 0..255");
    }
    const SOFT_KEY = Math.round(_BlobShadow.clamp(shadow.softness, 0, 1) * 32);
    const COLOR_KEY = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    let perContext = GRADIENT_CACHE.get(context);
    if (!perContext) {
      perContext = /* @__PURE__ */ new Map();
      GRADIENT_CACHE.set(context, perContext);
    }
    const KEY = `${COLOR_KEY}/${SOFT_KEY}`;
    let gradient = perContext.get(KEY);
    if (!gradient) {
      const SOFT = SOFT_KEY / 32;
      gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
      gradient.addColorStop(0, `rgba(${COLOR_KEY},1)`);
      gradient.addColorStop(Math.max(0, 1 - SOFT), `rgba(${COLOR_KEY},0.82)`);
      gradient.addColorStop(1, `rgba(${COLOR_KEY},0)`);
      perContext.set(KEY, gradient);
    }
    context.save();
    context.translate(shadow.x, shadow.y);
    context.scale(shadow.radiusX, shadow.radiusY);
    context.globalAlpha = _BlobShadow.clamp(shadow.alpha, 0, 1);
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(0, 0, 1, 0, Math.PI * 2);
    context.fill();
    context.restore();
    return true;
  }
};
var BLOB_SHADOW_INTO = BlobShadow.blobShadowInto;
var DRAW_BLOB_SHADOW2_D = BlobShadow.drawBlobShadow2D;
var MIN_VISIBLE_ALPHA = 4e-3;
var INSTANCE_FLOATS = 9;
var DEPTH_INSTANCE_FLOATS = 13;
var DEPTH_READ = Object.freeze({ test: true, write: false, func: "lequal" });
var RECEIVER_READ = Object.freeze({ test: true, write: false, func: "equal" });
var QUAD = Float32Array.of(-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1);
var VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec4 a_shadow;
in vec4 a_tint;
in float a_soft;
uniform mat3 u_view;
out vec2 v_local;
out vec4 v_tint;
out float v_soft;
void main() {
    v_local = a_corner;
    v_tint = a_tint;
    v_soft = a_soft;
    vec2 world = a_shadow.xy + a_corner * a_shadow.zw;
    gl_Position = vec4((u_view * vec3(world, 1.0)).xy, 0.0, 1.0);
}
`;
var FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_local;
in vec4 v_tint;
in float v_soft;
out vec4 fragColor;
void main() {
    float d = length(v_local);
    // 중심부는 평평하게 유지하고 바깥 softness 비율에서만 떨어뜨린다.
    // pow로 중심 밀도를 높여 접지점이 또렷하게 읽히게 한다.
    float falloff = pow(smoothstep(1.0, 1.0 - max(v_soft, 0.001), d), 1.2);
    float alpha = v_tint.a * falloff;
    if (alpha <= 0.001) {
        discard;
    }
    // 선형 premultiplied: 어두운 색이라 사실상 곱셈 어둡히기 + 약한 색조다.
    fragColor = vec4(v_tint.rgb * alpha, alpha);
}
`;
var BlobShadowBatch = class {
  constructor(device, {
    capacity,
    preset = null,
    color = [0.012, 0.014, 0.035],
    depthAware = false,
    receiverTexture = null,
    receiverOnly = false
  } = {}) {
    if (!device?.createPipeline || device.state !== "ready" || device.active) {
      throw new TypeError("A ready WebGLDevice outside a frame is required");
    }
    if (typeof depthAware !== "boolean") {
      throw new TypeError("depthAware must be boolean");
    }
    if (receiverTexture !== null && (!depthAware || !device.isTextureArray(receiverTexture, "data"))) {
      throw new TypeError("Mapped shadow requires a raw receiver depth array");
    }
    if (typeof receiverOnly !== "boolean" || receiverOnly && receiverTexture === null) {
      throw new TypeError("receiverOnly requires a mapped depth texture");
    }
    this.receiverTexture = receiverTexture;
    this.receiverOnly = receiverOnly;
    const LIMIT = capacity ?? preset?.shadowLimit ?? 256;
    if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.device = device;
    this.capacity = LIMIT;
    this.color = BlobShadow.color(color, "color").slice();
    this.depthAware = depthAware;
    this._stride = depthAware ? DEPTH_INSTANCE_FLOATS + (receiverTexture !== null ? 9 : 0) : INSTANCE_FLOATS;
    this._data = new Float32Array(LIMIT * this._stride);
    this._depthScratch = depthAware ? new Float64Array(3) : null;
    this._count = 0;
    this._dropped = 0;
    this._drawn = 0;
    this._scratch = {};
    this._disposed = false;
    this._restoreCount = device.stats?.restores ?? 0;
    try {
      this._quadBuffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
      device.uploadVertices(this._quadBuffer, QUAD);
      this._instanceBuffer = device.createVertexBuffer({ capacityBytes: this._data.byteLength });
      this._pipeline = device.createPipeline({
        vertex: depthAware ? (receiverTexture === null ? VERTEX : VERTEX.replace(
          "in float a_soft;",
          "in float a_soft;\nin vec4 a_receiverTransform;\nin vec4 a_receiverBounds;\nin float a_receiverLayer;\nflat out vec4 v_receiverTransform;\nflat out vec4 v_receiverBounds;\nflat out float v_receiverLayer;"
        ).replace(
          "v_local = a_corner;",
          "v_local = a_corner; v_receiverTransform=a_receiverTransform; v_receiverBounds=a_receiverBounds; v_receiverLayer=a_receiverLayer;"
        )).replace(
          "in float a_soft;",
          "in float a_soft;\nin vec4 a_depthPlane;\nflat out vec4 v_depthPlane;\nflat out vec2 v_radii;"
        ).replace(
          "v_local = a_corner;",
          "v_local = a_corner; v_depthPlane = a_depthPlane; v_radii = a_shadow.zw;"
        ) : VERTEX,
        fragment: depthAware ? (receiverTexture === null ? FRAGMENT : FRAGMENT.replace(
          "out vec4 fragColor;",
          "uniform highp sampler2DArray u_receiver;\nflat in vec4 v_receiverTransform;\nflat in vec4 v_receiverBounds;\nflat in float v_receiverLayer;\nout vec4 fragColor;\n" + DEPTH_SAMPLE_GLSL
        )).replace(
          "out vec4 fragColor;",
          "flat in vec4 v_depthPlane;\nflat in vec2 v_radii;\nout vec4 fragColor;"
        ).replace(
          "fragColor = vec4(v_tint.rgb * alpha, alpha);",
          `fragColor = vec4(v_tint.rgb * alpha, alpha);
    // Integer codes agree exactly with the RGB24 surface decode. Avoid
    // adding a half to a large Float32 integer (which can round to next code).
    float rawOffset = v_depthPlane.y + dot(v_depthPlane.zw, v_local * v_radii);
    float lo = floor(rawOffset);
    float code = clamp(v_depthPlane.x + lo + float(rawOffset - lo >= 0.5), 0.0, ${DEPTH_CODE_MAX}.0);
    gl_FragDepth = ${receiverTexture === null ? "" : "v_receiverLayer>=0.0?receiverDepth(u_receiver,v_receiverTransform,v_receiverBounds,v_receiverLayer):"}code / ${DEPTH_CODE_MAX}.0;`
        ) : FRAGMENT,
        stride: 8,
        instanceStride: this._stride * 4,
        attributes: [
          { name: "a_corner", size: 2, offset: 0 },
          { name: "a_shadow", size: 4, offset: 0, source: "instance" },
          { name: "a_tint", size: 4, offset: 16, source: "instance" },
          { name: "a_soft", size: 1, offset: 32, source: "instance" },
          ...depthAware ? [{ name: "a_depthPlane", size: 4, offset: 36, source: "instance" }] : [],
          ...receiverTexture !== null ? [
            { name: "a_receiverTransform", size: 4, offset: 52, source: "instance" },
            { name: "a_receiverBounds", size: 4, offset: 68, source: "instance" },
            { name: "a_receiverLayer", size: 1, offset: 84, source: "instance" }
          ] : []
        ],
        uniforms: { u_view: "matrix3fv", ...receiverTexture !== null ? { u_receiver: "1i" } : {} }
      });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** 예산 사용 현황. dropped가 늘면 티어·capacity를 올릴 신호다. */
  get stats() {
    return { count: this._count, capacity: this.capacity, dropped: this._dropped, drawn: this._drawn };
  }
  /** 새 프레임 수집 시작. 이전 프레임 그림자는 버린다. */
  begin() {
    this._assertUsable();
    this._count = 0;
    return this;
  }
  /**
   * blobShadowInto 결과 하나를 넣는다. 보이지 않는 그림자는 조용히 건너뛰고
   * (false), 예산 초과는 dropped를 세고 false를 돌려준다.
   * color를 넘기면 이 그림자만 선형 [r,g,b]로 바꾼다.
   */
  add(shadow, color = null, depthPlane = null, receiver = null) {
    this._assertUsable();
    if (!shadow?.visible) {
      return false;
    }
    if (this._count >= this.capacity) {
      this._dropped += 1;
      return false;
    }
    const TINT = color === null ? this.color : BlobShadow.color(color, "color");
    const AT = this._count * this._stride;
    this._data[AT] = BlobShadow.finite(shadow.x, "shadow.x");
    this._data[AT + 1] = BlobShadow.finite(shadow.y, "shadow.y");
    this._data[AT + 2] = BlobShadow.nonNegative(shadow.radiusX, "shadow.radiusX");
    this._data[AT + 3] = BlobShadow.nonNegative(shadow.radiusY, "shadow.radiusY");
    this._data[AT + 4] = TINT[0];
    this._data[AT + 5] = TINT[1];
    this._data[AT + 6] = TINT[2];
    this._data[AT + 7] = BlobShadow.clamp(BlobShadow.finite(shadow.alpha, "shadow.alpha"), 0, 1);
    this._data[AT + 8] = BlobShadow.clamp(BlobShadow.finite(shadow.softness, "shadow.softness"), 0, 1);
    if (this.receiverOnly && receiver === null) {
      throw new TypeError("Receiver-only shadow requires an actual mapped receiver");
    }
    if (receiver !== null) {
      DepthSample.validate(receiver, this.receiverTexture);
    }
    if (this.receiverTexture !== null) {
      this._data[AT + 21] = receiver?.layer ?? -1;
      if (receiver !== null) {
        this._data.set(receiver.transform, AT + 13);
        this._data.set(receiver.bounds, AT + 17);
      }
    }
    if (this.depthAware && receiver === null) {
      if (!depthPlane || depthPlane.length !== 3) {
        throw new TypeError("Depth-aware shadow requires [depth, slopeX, slopeY]");
      }
      const CENTER = BlobShadow.finite(depthPlane[0], "shadow depth"), SX = BlobShadow.finite(depthPlane[1], "shadow depth slopeX"), SY = BlobShadow.finite(depthPlane[2], "shadow depth slopeY"), SPAN = Math.abs(SX) * shadow.radiusX + Math.abs(SY) * shadow.radiusY;
      if (CENTER - SPAN < -1 || CENTER + SPAN > 1) {
        throw new RangeError("Shadow plane exceeds clip-space depth [-1,1]");
      }
      const RAW = DepthCode.rawFromClip(CENTER), BASE = Math.floor(RAW);
      this._data[AT + 9] = BASE;
      this._data[AT + 10] = RAW - BASE;
      this._data[AT + 11] = SX * DEPTH_CODE_MAX * 0.5;
      this._data[AT + 12] = SY * DEPTH_CODE_MAX * 0.5;
    } else if (!this.depthAware && depthPlane !== null) {
      throw new Error("Construct a depth-aware shadow batch to supply a plane");
    }
    this._count += 1;
    return true;
  }
  /** 액터 포즈를 바로 넣는 지름길. 옵션은 blobShadowInto와 같다. */
  addActor(pose, color = null, depthPlane = null, receiver = null) {
    const SHADOW = BlobShadow.blobShadowInto(pose, this._scratch);
    if (receiver !== null || !this.depthAware || depthPlane === null || !SHADOW.visible) {
      return this.add(SHADOW, color, depthPlane, receiver);
    }
    if (depthPlane.length !== 3) {
      throw new TypeError("Depth-aware shadow requires [depth, slopeX, slopeY]");
    }
    const PLANE = this._depthScratch;
    PLANE[1] = BlobShadow.finite(depthPlane[1], "shadow depth slopeX");
    PLANE[2] = BlobShadow.finite(depthPlane[2], "shadow depth slopeY");
    PLANE[0] = BlobShadow.finite(depthPlane[0], "shadow depth") + PLANE[1] * (SHADOW.x - pose.x) + PLANE[2] * (SHADOW.y - pose.y);
    return this.add(SHADOW, color, PLANE);
  }
  /**
   * 활성 프레임 안에서 바닥 패스로 그린다. view는 월드→클립 mat3(열 우선
   * 9개)이며 화면 픽셀 좌표면 particles의 screenViewInto와 같은 모양이다.
   * 그림자가 없으면 draw 없이 0을 돌려준다.
   */
  draw(view) {
    this._assertUsable();
    if (!this.device.active) {
      throw new Error("draw requires an active frame");
    }
    if (!view || view.length !== 9 || ![...view].every(Number.isFinite)) {
      throw new TypeError("view must be a mat3 of 9 finite numbers");
    }
    if (this._count === 0) {
      return 0;
    }
    const RESTORES = this.device.stats?.restores ?? 0;
    if (RESTORES !== this._restoreCount) {
      this.device.uploadVertices(this._quadBuffer, QUAD);
      this._restoreCount = RESTORES;
    }
    this.device.uploadVertices(this._instanceBuffer, this._data.subarray(0, this._count * this._stride));
    this.device.draw({
      pipeline: this._pipeline,
      buffer: this._quadBuffer,
      instanceBuffer: this._instanceBuffer,
      instances: this._count,
      count: 6,
      uniforms: { u_view: view, ...this.receiverTexture !== null ? { u_receiver: 0 } : {} },
      ...this.receiverTexture !== null ? { textures: [this.receiverTexture] } : {},
      blend: "source-over",
      depth: this.receiverOnly ? RECEIVER_READ : this.depthAware ? DEPTH_READ : false
    });
    this._drawn += this._count;
    return 1;
  }
  dispose() {
    if (this._disposed) {
      return;
    }
    if (this.device.active) {
      throw new Error("Dispose blob shadows outside a frame");
    }
    this._disposed = true;
    if (this._pipeline) {
      this.device.deletePipeline(this._pipeline);
    }
    if (this._quadBuffer) {
      this.device.deleteVertexBuffer(this._quadBuffer);
    }
    if (this._instanceBuffer) {
      this.device.deleteVertexBuffer(this._instanceBuffer);
    }
  }
  _assertUsable() {
    if (this._disposed) {
      throw new Error("BlobShadowBatch is disposed");
    }
  }
};
var GRADIENT_CACHE = /* @__PURE__ */ new WeakMap();
export {
  BlobShadowBatch,
  BLOB_SHADOW_INTO as blobShadowInto,
  DRAW_BLOB_SHADOW2_D as drawBlobShadow2D
};
