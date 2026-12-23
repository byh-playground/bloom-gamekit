// modules/blob-shadow/index.js
var FINITE = (n, name) => {
  if (!Number.isFinite(n)) {
    throw new TypeError(`${name} must be finite`);
  }
  return n;
};
var NON_NEGATIVE = (n, name) => {
  FINITE(n, name);
  if (n < 0) {
    throw new RangeError(`${name} must be non-negative`);
  }
  return n;
};
var CLAMP = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
var COLOR = (value, name) => {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw new TypeError(`${name} must be [r, g, b] finite numbers`);
  }
  return value;
};
var MIN_VISIBLE_ALPHA = 4e-3;
function blobShadowInto({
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
  FINITE(x, "x");
  FINITE(y, "y");
  NON_NEGATIVE(height, "height");
  if (!(radius > 0) || !Number.isFinite(radius)) {
    throw new RangeError("radius must be positive");
  }
  const BASE_RADIUS_Y = radiusY === null ? radius * NON_NEGATIVE(squash, "squash") : NON_NEGATIVE(radiusY, "radiusY");
  const SCALE = heightScale === null ? radius * 2.2 : heightScale;
  if (!(SCALE > 0) || !Number.isFinite(SCALE)) {
    throw new RangeError("heightScale must be positive");
  }
  NON_NEGATIVE(maxGrowth, "maxGrowth");
  NON_NEGATIVE(softnessGain, "softnessGain");
  FINITE(lightX, "lightX");
  FINITE(lightY, "lightY");
  NON_NEGATIVE(lightOffset, "lightOffset");
  const FADE = 1 / (1 + height / SCALE);
  const GROWTH = 1 + maxGrowth * (1 - FADE);
  out.x = x + lightX * height * lightOffset;
  out.y = y + lightY * height * lightOffset;
  out.radiusX = radius * GROWTH;
  out.radiusY = BASE_RADIUS_Y * GROWTH;
  out.alpha = CLAMP(FINITE(alpha, "alpha"), 0, 1) * FADE;
  out.softness = CLAMP(CLAMP(FINITE(softness, "softness"), 0, 1) + softnessGain * (1 - FADE), 0, 1);
  out.visible = out.alpha >= MIN_VISIBLE_ALPHA && out.radiusX > 0 && out.radiusY > 0;
  return out;
}
var INSTANCE_FLOATS = 9;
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
  constructor(device, { capacity, preset = null, color = [0.012, 0.014, 0.035] } = {}) {
    if (!device?.createPipeline || device.state !== "ready" || device.active) {
      throw new TypeError("A ready WebGLDevice outside a frame is required");
    }
    const LIMIT = capacity ?? preset?.shadowLimit ?? 256;
    if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
      throw new RangeError("capacity must be a positive integer");
    }
    this.device = device;
    this.capacity = LIMIT;
    this.color = COLOR(color, "color").slice();
    this._data = new Float32Array(LIMIT * INSTANCE_FLOATS);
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
        vertex: VERTEX,
        fragment: FRAGMENT,
        stride: 8,
        instanceStride: INSTANCE_FLOATS * 4,
        attributes: [
          { name: "a_corner", size: 2, offset: 0 },
          { name: "a_shadow", size: 4, offset: 0, source: "instance" },
          { name: "a_tint", size: 4, offset: 16, source: "instance" },
          { name: "a_soft", size: 1, offset: 32, source: "instance" }
        ],
        uniforms: { u_view: "matrix3fv" }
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
  add(shadow, color = null) {
    this._assertUsable();
    if (!shadow?.visible) {
      return false;
    }
    if (this._count >= this.capacity) {
      this._dropped += 1;
      return false;
    }
    const TINT = color === null ? this.color : COLOR(color, "color");
    const AT = this._count * INSTANCE_FLOATS;
    this._data[AT] = FINITE(shadow.x, "shadow.x");
    this._data[AT + 1] = FINITE(shadow.y, "shadow.y");
    this._data[AT + 2] = NON_NEGATIVE(shadow.radiusX, "shadow.radiusX");
    this._data[AT + 3] = NON_NEGATIVE(shadow.radiusY, "shadow.radiusY");
    this._data[AT + 4] = TINT[0];
    this._data[AT + 5] = TINT[1];
    this._data[AT + 6] = TINT[2];
    this._data[AT + 7] = CLAMP(FINITE(shadow.alpha, "shadow.alpha"), 0, 1);
    this._data[AT + 8] = CLAMP(FINITE(shadow.softness, "shadow.softness"), 0, 1);
    this._count += 1;
    return true;
  }
  /** 액터 포즈를 바로 넣는 지름길. 옵션은 blobShadowInto와 같다. */
  addActor(pose, color = null) {
    return this.add(blobShadowInto(pose, this._scratch), color);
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
    this.device.uploadVertices(this._instanceBuffer, this._data.subarray(0, this._count * INSTANCE_FLOATS));
    this.device.draw({
      pipeline: this._pipeline,
      buffer: this._quadBuffer,
      instanceBuffer: this._instanceBuffer,
      instances: this._count,
      count: 6,
      uniforms: { u_view: view },
      blend: "source-over"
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
function drawBlobShadow2D(context, shadow, { rgb = [16, 18, 38] } = {}) {
  if (!context?.createRadialGradient || !context?.save) {
    throw new TypeError("A CanvasRenderingContext2D is required");
  }
  if (!shadow?.visible) {
    return false;
  }
  if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) {
    throw new TypeError("rgb must be [r, g, b] in 0..255");
  }
  const SOFT_KEY = Math.round(CLAMP(shadow.softness, 0, 1) * 32);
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
  context.globalAlpha = CLAMP(shadow.alpha, 0, 1);
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(0, 0, 1, 0, Math.PI * 2);
  context.fill();
  context.restore();
  return true;
}
export {
  BlobShadowBatch,
  blobShadowInto,
  drawBlobShadow2D
};
