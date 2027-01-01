// modules/object-pool/index.js
var ObjectPool = class {
  #create;
  #reset;
  #max;
  #free = [];
  /**
   * 설정은 생성할 때만 검사합니다. 객체의 소유권/타입은 호출자가 보장합니다.
   * @param {() => T} create 새 객체를 반환하는 factory
   * @param {((item: T) => void) | null} [reset=null] 반납 시 상태/외부 참조 정리
   * @param {number} [max=256] 보관할 유휴 객체 수의 상한 (활성 개수 제한 아님)
   */
  constructor(create, reset = null, max = 256) {
    if (typeof create !== "function") {
      throw new TypeError("ObjectPool create must be a function.");
    }
    if (reset !== null && typeof reset !== "function") {
      throw new TypeError("ObjectPool reset must be a function or null.");
    }
    if (!Number.isSafeInteger(max) || max < 0) {
      throw new RangeError("ObjectPool max must be a non-negative safe integer.");
    }
    this.#create = create;
    this.#reset = reset;
    this.#max = max;
  }
  /** @returns {T} 유휴 객체 또는 새 객체. 대여 뒤 필요한 초기화는 호출자가 수행합니다. */
  acquire() {
    return this.#free.length ? this.#free.pop() : this.#create();
  }
  /**
   * 이 풀에서 대여한 객체를 정확히 한 번 반납합니다. 이후 참조 사용은 금지합니다.
   * null/undefined는 무시합니다. reset은 상한 초과로 버리는 객체에도 실행합니다.
   * @param {T | null | undefined} item
   */
  release(item) {
    if (item == null) {
      return;
    }
    if (this.#reset) {
      this.#reset(item);
    }
    if (this.#free.length < this.#max) {
      this.#free.push(item);
    }
  }
  /** 유휴 참조만 비웁니다. 대여 중인 객체를 reset/회수하거나 풀을 폐기하지 않습니다. */
  clear() {
    this.#free.length = 0;
  }
};

// modules/particles/index.js
var Particles = class _Particles {
  static finite(n, name) {
    if (!Number.isFinite(n)) {
      throw new TypeError(`${name} must be finite`);
    }
    return n;
  }
  static nonNegative(n, name) {
    _Particles.finite(n, name);
    if (n < 0) {
      throw new RangeError(`${name} must be non-negative`);
    }
    return n;
  }
  static positiveInt(n, name) {
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new RangeError(`${name} must be a positive integer`);
    }
    return n;
  }
  // 숫자 하나 또는 [min, max] 구간을 스폰 시점에 무작위 값으로 푼다.
  static range(value, random, name) {
    if (Array.isArray(value)) {
      const [MIN, MAX] = value;
      _Particles.finite(MIN, name);
      _Particles.finite(MAX, name);
      return MIN + (MAX - MIN) * random();
    }
    return _Particles.finite(value, name);
  }
  static color(value, name) {
    if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
      throw new TypeError(`${name} must be [r, g, b] finite numbers`);
    }
    return value;
  }
  /** 화면 픽셀 좌표(y 아래 방향)를 클립 공간으로 바꾸는 mat3를 out에 쓴다. */
  static screenViewInto(width, height, out = new Float32Array(9)) {
    if (!(width > 0) || !(height > 0)) {
      throw new RangeError("width and height must be positive");
    }
    out.set([2 / width, 0, 0, 0, -2 / height, 0, -1, 1, 1]);
    return out;
  }
};
var SCREEN_VIEW_INTO = Particles.screenViewInto;
var ParticleFloor = class _ParticleFloor {
  #height;
  #contains;
  #friction;
  #restitution;
  constructor({ height = 0, contains, friction = 0.3, restitution = 0.4 } = {}) {
    this.#height = Particles.finite(height, "height");
    if (contains !== void 0 && typeof contains !== "function") {
      throw new TypeError("contains must be a function");
    }
    this.#contains = contains;
    this.#friction = _ParticleFloor.#ratio(friction, "friction");
    this.#restitution = _ParticleFloor.#ratio(restitution, "restitution");
  }
  static #ratio(value, name) {
    if (Particles.nonNegative(value, name) > 1) {
      throw new RangeError(name + " must be at most one");
    }
    return value;
  }
  // v' = -drag * v - gravity. 구간을 나누어도 접촉 전후의 비행 시간이 보존된다.
  static #travel(time, drag) {
    return drag === 0 ? time : -Math.expm1(-drag * time) / drag;
  }
  static #drop(time, drag, travel) {
    return drag * time < 1e-6 ? time * time * (0.5 - drag * time / 6) : (time - travel) / drag;
  }
  static #fly(p, time, gravity, drag) {
    const D = _ParticleFloor.#travel(time, drag);
    const DECAY = Math.exp(-drag * time);
    p.x += p.vx * D;
    p.y += p.vy * D - gravity * _ParticleFloor.#drop(time, drag, D);
    p.z += p.vz * D;
    p.vx *= DECAY;
    p.vy = p.vy * DECAY - gravity * D;
    p.vz *= DECAY;
  }
  // 하강 중 높이가 처음 0이 되는 시각을 찾는다. 바닥 자체에서 위로 출발한 경우도 포함한다.
  static #landing(distance, vy, gravity, drag, time) {
    if (distance === 0 && vy <= 0) {
      return 0;
    }
    let lo = 0;
    let hi = time;
    for (let i = 0; i < 24; i++) {
      const MID = (lo + hi) / 2;
      const D = _ParticleFloor.#travel(MID, drag);
      if (distance + vy * D > gravity * _ParticleFloor.#drop(MID, drag, D)) {
        lo = MID;
      } else {
        hi = MID;
      }
    }
    return hi;
  }
  /**
   * p의 x/y/z, vx/vy/vz를 제자리에서 갱신한다. gravity는 아래 방향 크기, drag는 초당 항력.
   * dtMs 구간에서 바닥에 부딪히면 true, 이미 멈췄거나 발판 밖으로 떨어지면 false.
   */
  step(p, dtMs) {
    let remaining = Particles.nonNegative(dtMs, "dtMs") / 1e3;
    const GRAVITY = Particles.nonNegative(p.gravity ?? 9.81, "gravity");
    const DRAG = Particles.nonNegative(p.drag ?? 0, "drag");
    const FRICTION = _ParticleFloor.#ratio(p.friction ?? this.#friction, "friction");
    const BOUNCE = _ParticleFloor.#ratio(p.restitution ?? this.#restitution, "restitution");
    Particles.finite(p.x, "x");
    Particles.finite(p.y, "y");
    Particles.finite(p.z, "z");
    Particles.finite(p.vx, "vx");
    Particles.finite(p.vy, "vy");
    Particles.finite(p.vz, "vz");
    let impacts = 0;
    while (remaining > 0) {
      const HEIGHT = p.y - this.#height;
      if (HEIGHT === 0 && p.vy === 0 && (!this.#contains || this.#contains(p.x, p.z))) {
        this.#slide(p, remaining, GRAVITY, DRAG, FRICTION);
        break;
      }
      const D = _ParticleFloor.#travel(remaining, DRAG);
      if (HEIGHT < 0 || HEIGHT + p.vy * D > GRAVITY * _ParticleFloor.#drop(remaining, DRAG, D)) {
        _ParticleFloor.#fly(p, remaining, GRAVITY, DRAG);
        break;
      }
      const TIME = _ParticleFloor.#landing(HEIGHT, p.vy, GRAVITY, DRAG, remaining);
      _ParticleFloor.#fly(p, TIME, GRAVITY, DRAG);
      remaining -= TIME;
      if (this.#contains && !this.#contains(p.x, p.z)) {
        _ParticleFloor.#fly(p, remaining, GRAVITY, DRAG);
        break;
      }
      p.y = this.#height;
      p.vy *= -BOUNCE;
      p.vx *= 1 - FRICTION;
      p.vz *= 1 - FRICTION;
      impacts++;
      if (p.vy <= GRAVITY / 240 || impacts >= 64) {
        p.vy = 0;
      }
    }
    return impacts > 0;
  }
  #slide(p, time, gravity, drag, friction) {
    const SPEED = Math.hypot(p.vx, p.vz);
    if (SPEED === 0) {
      return;
    }
    const DECEL = friction * gravity;
    const STOP = DECEL === 0 ? Infinity : drag === 0 ? SPEED / DECEL : Math.log1p(drag * SPEED / DECEL) / drag;
    let duration = Math.min(time, STOP);
    let d = _ParticleFloor.#travel(duration, drag);
    let travel = d - DECEL * _ParticleFloor.#drop(duration, drag, d) / SPEED;
    const EXIT = this.#contains && !this.#contains(p.x + p.vx * travel, p.z + p.vz * travel);
    if (EXIT) {
      let lo = 0;
      for (let i = 0; i < 24; i++) {
        const MID = (lo + duration) / 2;
        const FACTOR = _ParticleFloor.#travel(MID, drag);
        const STEP = FACTOR - DECEL * _ParticleFloor.#drop(MID, drag, FACTOR) / SPEED;
        if (this.#contains(p.x + p.vx * STEP, p.z + p.vz * STEP)) {
          lo = MID;
        } else {
          duration = MID;
          travel = STEP;
          d = FACTOR;
        }
      }
    }
    p.x += p.vx * travel;
    p.z += p.vz * travel;
    const SCALE = duration >= STOP ? 0 : Math.max(0, Math.exp(-drag * duration) - DECEL * d / SPEED);
    p.vx *= SCALE;
    p.vz *= SCALE;
    if (EXIT) {
      _ParticleFloor.#fly(p, time - duration, gravity, drag);
    }
  }
};
var SHAPES = Object.freeze({ circle: 0, spark: 1, square: 2, ring: 3 });
var BLENDS = Object.freeze({ alpha: 0, additive: 1 });
var TEXELS_PER_PARTICLE = 6;
var REBASE_MS = 36e5;
var PARTICLE_PRESETS = Object.freeze({
  landingDust: Object.freeze({
    count: 14,
    lifeMs: [350, 700],
    speed: [30, 110],
    angle: -Math.PI / 2,
    spread: Math.PI * 0.9,
    gravity: [0, -60],
    drag: 2.2,
    size: [7, 14],
    sizeEnd: [16, 26],
    color: [0.55, 0.48, 0.38],
    colorEnd: [0.45, 0.4, 0.33],
    alpha: 0.4,
    alphaEnd: 0,
    shape: "circle",
    blend: "alpha",
    originJitter: 10
  }),
  hitSpark: Object.freeze({
    count: 16,
    lifeMs: [140, 320],
    speed: [160, 460],
    spread: Math.PI * 2,
    gravity: [0, 500],
    drag: 1.2,
    size: [2.5, 4],
    sizeEnd: [0.5, 1],
    color: [2.6, 1.7, 0.55],
    colorEnd: [1.8, 0.5, 0.12],
    alpha: 1,
    alphaEnd: 0,
    shape: "spark",
    blend: "additive",
    stretch: 3.2,
    priority: 1
  }),
  explosion: Object.freeze({
    count: 90,
    lifeMs: [400, 1100],
    speed: [40, 380],
    spread: Math.PI * 2,
    gravity: [0, 160],
    drag: 1.6,
    size: [5, 13],
    sizeEnd: [1, 3],
    color: [2.8, 1.35, 0.4],
    colorEnd: [0.9, 0.18, 0.05],
    alpha: 1,
    alphaEnd: 0,
    shape: "circle",
    blend: "additive",
    wobble: 26,
    priority: 2,
    originJitter: 8
  })
});
var TRAIL_PRESETS = Object.freeze({
  dash: Object.freeze({
    width: 16,
    lifeMs: 260,
    color: [0.55, 0.85, 1.6],
    alpha: 0.55,
    blend: "additive",
    minDistance: 6
  }),
  projectile: Object.freeze({
    width: 7,
    lifeMs: 420,
    color: [1.9, 1.15, 0.4],
    alpha: 0.8,
    blend: "additive",
    minDistance: 4
  })
});
var PARTICLE_VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
in float a_instance;
uniform highp sampler2D u_params;
uniform float u_time;
uniform float u_blend;
uniform int u_perRow;
uniform mat3 u_view;
out vec2 v_uv;
out vec4 v_color;
out float v_shape;
vec4 param(int slot, int index) {
    int col = (slot % u_perRow) * ${TEXELS_PER_PARTICLE} + index;
    return texelFetch(u_params, ivec2(col, slot / u_perRow), 0);
}
void main() {
    int slot = gl_InstanceID;
    vec4 p0 = param(slot, 0);
    vec4 p1 = param(slot, 1);
    vec4 p2 = param(slot, 2);
    vec4 p3 = param(slot, 3);
    vec4 p4 = param(slot, 4);
    vec4 p5 = param(slot, 5);
    float age = u_time - p1.x;
    float life = p1.y;
    if (life <= 0.0 || age < 0.0 || age > life || p5.y != u_blend) {
        gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
        v_uv = vec2(0.0);
        v_color = vec4(0.0);
        v_shape = 0.0;
        return;
    }
    float t = age / life;
    vec2 origin = p0.xy;
    vec2 velocity0 = p0.zw;
    vec2 gravity = p4.xy;
    float drag = p4.z;
    vec2 pos;
    vec2 velocity;
    if (drag < 0.0001) {
        pos = origin + velocity0 * age + 0.5 * gravity * age * age;
        velocity = velocity0 + gravity * age;
    } else {
        float decay = exp(-drag * age);
        float travelled = (1.0 - decay) / drag;
        pos = origin + velocity0 * travelled + gravity * (age / drag - travelled / drag);
        velocity = velocity0 * decay + gravity * travelled;
    }
    // 씨앗 흔들림: 슬롯과 탄생 시각 해시로 파티클마다 다른 위상을 만든다.
    float seed = fract(sin(float(slot) * 12.9898 + p1.x * 78.233) * 43758.5453);
    float wobble = p4.w;
    if (wobble > 0.0) {
        float phase = seed * 6.2831853 + age * (5.0 + seed * 5.0);
        pos += vec2(sin(phase), cos(phase * 0.9)) * wobble * t;
    }
    float size = mix(p1.z, p1.w, t);
    float rotation = seed * 6.2831853 + p5.z * age;
    vec2 scale = vec2(size);
    if (p5.w > 0.0 && dot(velocity, velocity) > 1.0) {
        // 늘어남: 속도 방향으로 길게. 스파크가 선처럼 보인다.
        rotation = atan(velocity.y, velocity.x);
        scale = vec2(size * p5.w, size);
    }
    float c = cos(rotation);
    float s = sin(rotation);
    vec2 local = a_corner * scale;
    vec2 world = pos + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
    vec3 clip = u_view * vec3(world, 1.0);
    gl_Position = vec4(clip.xy, 0.0, 1.0);
    v_uv = a_corner;
    v_color = vec4(mix(p2.rgb, p3.rgb, t), mix(p2.a, p3.a, t));
    v_shape = p5.x;
}
`;
var PARTICLE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_color;
in float v_shape;
out vec4 fragColor;
void main() {
    float d = length(v_uv);
    float a;
    if (v_shape < 0.5) {
        // circle: 부드러운 원형 그라데이션
        a = smoothstep(1.0, 0.15, d);
    } else if (v_shape < 1.5) {
        // spark: 가로로 긴 다이아몬드
        a = smoothstep(1.0, 0.0, abs(v_uv.x)) * smoothstep(1.0, 0.0, abs(v_uv.y) * 2.2);
    } else if (v_shape < 2.5) {
        // square: 모서리가 부드러운 사각형
        vec2 q = abs(v_uv);
        a = smoothstep(1.0, 0.75, max(q.x, q.y));
    } else {
        // ring: 퍼지는 고리
        a = smoothstep(0.32, 0.0, abs(d - 0.68));
    }
    a *= v_color.a;
    if (a <= 0.001) {
        discard;
    }
    fragColor = vec4(v_color.rgb * a, a);
}
`;
var TRAIL_VERTEX = `#version 300 es
precision highp float;
in vec2 a_pos;
in vec4 a_color;
in float a_edge;
uniform mat3 u_view;
out vec4 v_color;
out float v_edge;
void main() {
    vec3 clip = u_view * vec3(a_pos, 1.0);
    gl_Position = vec4(clip.xy, 0.0, 1.0);
    v_color = a_color;
    v_edge = a_edge;
}
`;
var TRAIL_FRAGMENT = `#version 300 es
precision highp float;
in vec4 v_color;
in float v_edge;
out vec4 fragColor;
void main() {
    float a = v_color.a * (1.0 - abs(v_edge));
    if (a <= 0.001) {
        discard;
    }
    fragColor = vec4(v_color.rgb * a, a);
}
`;
var QUAD = Float32Array.of(-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1);
var TRAIL_MAX_POINTS = 64;
var ParticleTrail = class {
  constructor(system) {
    this._system = system;
    this._points = new Float32Array(TRAIL_MAX_POINTS * 2);
    this._birthMs = new Float64Array(TRAIL_MAX_POINTS);
    this._head = 0;
    this._count = 0;
    this._released = false;
    this.width = 8;
    this.lifeMs = 300;
    this.color = [1, 1, 1];
    this.alpha = 0.6;
    this.blend = 1;
    this.minDistance = 4;
  }
  /** 아직 그릴 잔상이 남아 있는지. */
  get alive() {
    return this._count > 0;
  }
  push(x, y) {
    Particles.finite(x, "x");
    Particles.finite(y, "y");
    if (this._released) {
      return this;
    }
    if (this._count > 0) {
      const LAST = (this._head + this._count - 1) % TRAIL_MAX_POINTS;
      const DX = x - this._points[LAST * 2];
      const DY = y - this._points[LAST * 2 + 1];
      if (DX * DX + DY * DY < this.minDistance * this.minDistance) {
        return this;
      }
    }
    const AT = (this._head + this._count) % TRAIL_MAX_POINTS;
    this._points[AT * 2] = x;
    this._points[AT * 2 + 1] = y;
    this._birthMs[AT] = this._system._nowMs;
    if (this._count < TRAIL_MAX_POINTS) {
      this._count += 1;
    } else {
      this._head = (this._head + 1) % TRAIL_MAX_POINTS;
    }
    return this;
  }
  /** 새 점을 받지 않고 남은 잔상만 수명대로 사라지게 한다. */
  release() {
    this._released = true;
    return this;
  }
  /** 잔상까지 즉시 지우고 슬롯을 반납한다. */
  cancel() {
    this._count = 0;
    this._released = true;
    this._system._recycleTrail(this);
    return this;
  }
  _expire(nowMs) {
    while (this._count > 0 && nowMs - this._birthMs[this._head] > this.lifeMs) {
      this._head = (this._head + 1) % TRAIL_MAX_POINTS;
      this._count -= 1;
    }
  }
  _reset() {
    this._head = 0;
    this._count = 0;
    this._released = false;
  }
};
var ParticleSystem = class {
  constructor(device, { capacity, trailCapacity, preset = null, random = Math.random } = {}) {
    if (!device?.createPipeline || !device?.createDataTexture || device.state !== "ready" || device.active) {
      throw new TypeError("A ready WebGLDevice outside a frame is required");
    }
    if (typeof random !== "function") {
      throw new TypeError("random must be a function");
    }
    this.device = device;
    this.capacity = Particles.positiveInt(capacity ?? preset?.particleLimit ?? 2e3, "capacity");
    this.trailCapacity = Particles.positiveInt(trailCapacity ?? preset?.trailLimit ?? 24, "trailCapacity");
    this._random = random;
    this._nowMs = 0;
    this._cursor = 0;
    this._highWater = 0;
    this._nextGroup = 1;
    this._spawned = 0;
    this._evicted = 0;
    this._rejected = 0;
    this._trailRejected = 0;
    this._disposed = false;
    this._deathMs = new Float64Array(this.capacity);
    this._birthMs = new Float64Array(this.capacity);
    this._priority = new Uint8Array(this.capacity);
    this._group = new Int32Array(this.capacity);
    const MAX_TEXTURE = device.maxTextureSize ?? 2048;
    this._perRow = Math.max(1, Math.min(128, Math.floor(MAX_TEXTURE / TEXELS_PER_PARTICLE)));
    this._rows = Math.ceil(this.capacity / this._perRow);
    this._texWidth = this._perRow * TEXELS_PER_PARTICLE;
    this._shadow = new Float32Array(this._texWidth * this._rows * 4);
    this._trails = [];
    this._trailPool = new ObjectPool(
      () => new ParticleTrail(this),
      (trail) => trail._reset(),
      this.trailCapacity
    );
    this._trailVertices = new Float32Array(this.trailCapacity * (TRAIL_MAX_POINTS - 1) * 6 * 7);
    this._restoreCount = device.stats?.restores ?? 0;
    try {
      this._params = device.createDataTexture(this._texWidth, this._rows, { data: this._shadow });
      this._quadBuffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
      device.uploadVertices(this._quadBuffer, QUAD);
      this._instanceBuffer = device.createVertexBuffer({ capacityBytes: this.capacity * 4 });
      device.uploadVertices(this._instanceBuffer, new Float32Array(this.capacity));
      this._trailBuffer = device.createVertexBuffer({ capacityBytes: this._trailVertices.byteLength });
      this._particlePipeline = device.createPipeline({
        vertex: PARTICLE_VERTEX,
        fragment: PARTICLE_FRAGMENT,
        stride: 8,
        instanceStride: 4,
        attributes: [
          { name: "a_corner", size: 2, offset: 0 },
          { name: "a_instance", size: 1, offset: 0, source: "instance" }
        ],
        uniforms: { u_params: "1i", u_time: "1f", u_blend: "1f", u_perRow: "1i", u_view: "matrix3fv" }
      });
      this._trailPipeline = device.createPipeline({
        vertex: TRAIL_VERTEX,
        fragment: TRAIL_FRAGMENT,
        stride: 28,
        attributes: [
          { name: "a_pos", size: 2, offset: 0 },
          { name: "a_color", size: 4, offset: 8 },
          { name: "a_edge", size: 1, offset: 24 }
        ],
        uniforms: { u_view: "matrix3fv" }
      });
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  /** 예산 사용 현황. evicted·rejected가 늘면 프리셋 개수나 티어를 조정할 신호다. */
  get stats() {
    let alive = 0;
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this._deathMs[slot] > this._nowMs && this._birthMs[slot] <= this._nowMs) {
        alive += 1;
      }
    }
    return {
      alive,
      capacity: this.capacity,
      spawned: this._spawned,
      evicted: this._evicted,
      rejected: this._rejected,
      trails: this._trails.length,
      trailCapacity: this.trailCapacity,
      trailRejected: this._trailRejected
    };
  }
  /**
   * 버스트 하나를 뿌리고 그룹 id를 돌려준다(취소용). spec은 프리셋 이름
   * 또는 스펙 객체이며 overrides가 그 위에 덮인다.
   * count·lifeMs·speed·size·sizeEnd·spin은 숫자 또는 [min, max] 구간이다.
   * angle·spread는 라디안, gravity는 [x, y] 또는 y 스칼라, drag는 1/s,
   * color·colorEnd는 선형 [r, g, b](1 초과 시 블룸), shape는
   * circle|spark|square|ring, blend는 alpha|additive다.
   */
  spawn(spec, x, y, overrides = {}) {
    this._assertUsable();
    Particles.finite(x, "x");
    Particles.finite(y, "y");
    const BASE = typeof spec === "string" ? PARTICLE_PRESETS[spec] : spec;
    if (!BASE || typeof BASE !== "object") {
      throw new RangeError(`unknown particle preset: ${spec}`);
    }
    const S = { ...BASE, ...overrides };
    const COUNT = Particles.positiveInt(Math.round(Particles.range(S.count ?? 12, this._random, "count")), "count");
    const SHAPE = SHAPES[S.shape ?? "circle"];
    if (SHAPE === void 0) {
      throw new RangeError(`unknown particle shape: ${S.shape}`);
    }
    const BLEND = BLENDS[S.blend ?? "alpha"];
    if (BLEND === void 0) {
      throw new RangeError(`unknown particle blend: ${S.blend}`);
    }
    const COLOR0 = Particles.color(S.color ?? [1, 1, 1], "color");
    const COLOR1 = Particles.color(S.colorEnd ?? COLOR0, "colorEnd");
    const GRAVITY = Array.isArray(S.gravity) ? S.gravity : [0, S.gravity ?? 0];
    Particles.finite(GRAVITY[0], "gravity[0]");
    Particles.finite(GRAVITY[1], "gravity[1]");
    const ANGLE = Particles.finite(S.angle ?? -Math.PI / 2, "angle");
    const SPREAD = Particles.nonNegative(S.spread ?? Math.PI * 2, "spread");
    const DRAG = Particles.nonNegative(S.drag ?? 0, "drag");
    const ALPHA0 = Particles.finite(S.alpha ?? 1, "alpha");
    const ALPHA1 = Particles.finite(S.alphaEnd ?? 0, "alphaEnd");
    const STRETCH = Particles.nonNegative(S.stretch ?? 0, "stretch");
    const WOBBLE = Particles.nonNegative(S.wobble ?? 0, "wobble");
    const JITTER = Particles.nonNegative(S.originJitter ?? 0, "originJitter");
    const PRIORITY = Math.min(255, Math.max(0, Math.round(S.priority ?? 0)));
    const GROUP = this._nextGroup;
    this._nextGroup += 1;
    const WRITTEN = [];
    for (let i = 0; i < COUNT; i++) {
      const SLOT = this._takeSlot(PRIORITY, GROUP);
      if (SLOT < 0) {
        this._rejected += COUNT - i;
        break;
      }
      const LIFE_MS = Math.max(1, Particles.range(S.lifeMs ?? 500, this._random, "lifeMs"));
      const SPEED = Particles.range(S.speed ?? 120, this._random, "speed");
      const DIRECTION = ANGLE + (this._random() - 0.5) * SPREAD;
      const SIZE0 = Math.max(0, Particles.range(S.size ?? 6, this._random, "size"));
      const SIZE1 = Math.max(0, Particles.range(S.sizeEnd ?? SIZE0, this._random, "sizeEnd"));
      const SPIN = Particles.range(S.spin ?? 0, this._random, "spin");
      const OX = x + (this._random() - 0.5) * 2 * JITTER;
      const OY = y + (this._random() - 0.5) * 2 * JITTER;
      this._writeSlot(SLOT, [
        OX,
        OY,
        Math.cos(DIRECTION) * SPEED,
        Math.sin(DIRECTION) * SPEED,
        this._nowMs / 1e3,
        LIFE_MS / 1e3,
        SIZE0,
        SIZE1,
        COLOR0[0],
        COLOR0[1],
        COLOR0[2],
        ALPHA0,
        COLOR1[0],
        COLOR1[1],
        COLOR1[2],
        ALPHA1,
        GRAVITY[0],
        GRAVITY[1],
        DRAG,
        WOBBLE,
        SHAPE,
        BLEND,
        SPIN,
        STRETCH
      ]);
      this._birthMs[SLOT] = this._nowMs;
      this._deathMs[SLOT] = this._nowMs + LIFE_MS;
      this._priority[SLOT] = PRIORITY;
      this._group[SLOT] = GROUP;
      this._spawned += 1;
      WRITTEN.push(SLOT);
    }
    this._uploadSlots(WRITTEN);
    return GROUP;
  }
  /**
   * 그룹 파티클을 거칠게 취소한다(롤백 예측 취소용). 이미 밀려나
   * 재사용된 슬롯은 건드리지 않는다. 정밀한 되돌림이 아니라
   * "그 버스트를 지금 지운다" 수준이며 그걸로 충분하다는 전제다.
   */
  cancelGroup(group) {
    this._assertUsable();
    const WRITTEN = [];
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this._group[slot] === group && this._deathMs[slot] > this._nowMs) {
        this._deathMs[slot] = this._nowMs;
        const AT = this._slotOffset(slot) + 4;
        this._shadow[AT + 1] = 0;
        WRITTEN.push(slot);
      }
    }
    this._uploadSlots(WRITTEN);
    return WRITTEN.length;
  }
  /** 트레일 슬롯을 빌린다. 예산이 차면 null을 돌려주고 stats에 남긴다. */
  createTrail(spec = "dash", overrides = {}) {
    this._assertUsable();
    const BASE = typeof spec === "string" ? TRAIL_PRESETS[spec] : spec;
    if (!BASE || typeof BASE !== "object") {
      throw new RangeError(`unknown trail preset: ${spec}`);
    }
    if (this._trails.length >= this.trailCapacity) {
      this._trailRejected += 1;
      return null;
    }
    const S = { ...BASE, ...overrides };
    const BLEND = BLENDS[S.blend ?? "additive"];
    if (BLEND === void 0) {
      throw new RangeError(`unknown trail blend: ${S.blend}`);
    }
    const TRAIL = this._trailPool.acquire();
    TRAIL.width = Particles.nonNegative(S.width ?? 8, "width");
    TRAIL.lifeMs = Math.max(1, Particles.nonNegative(S.lifeMs ?? 300, "lifeMs"));
    TRAIL.color = [...Particles.color(S.color ?? [1, 1, 1], "color")];
    TRAIL.alpha = Particles.finite(S.alpha ?? 0.6, "alpha");
    TRAIL.blend = BLEND;
    TRAIL.minDistance = Particles.nonNegative(S.minDistance ?? 4, "minDistance");
    this._trails.push(TRAIL);
    return TRAIL;
  }
  /** 표현 시간을 전진시킨다. 멈추면 파티클도 멈춘다. */
  update(dtMs) {
    this._assertUsable();
    this._nowMs += Particles.nonNegative(dtMs, "dtMs");
    if (this._nowMs > REBASE_MS) {
      this._rebase();
    }
    for (let i = this._trails.length - 1; i >= 0; i--) {
      const TRAIL = this._trails[i];
      TRAIL._expire(this._nowMs);
      if (TRAIL._released && TRAIL._count === 0) {
        this._trails.splice(i, 1);
        this._trailPool.release(TRAIL);
      }
    }
    return this;
  }
  /**
   * 활성 프레임 안에서 그린다. view는 월드→클립 mat3(열 우선 9개)이며
   * 화면 픽셀 좌표면 screenViewInto를 쓴다. 트레일 → 알파 파티클 →
   * 가산 파티클 순서로 최대 4 draw다.
   */
  draw(view) {
    this._assertUsable();
    if (!this.device.active) {
      throw new Error("draw requires an active frame");
    }
    if (!view || view.length !== 9 || ![...view].every(Number.isFinite)) {
      throw new TypeError("view must be a mat3 of 9 finite numbers");
    }
    const RESTORES = this.device.stats?.restores ?? 0;
    if (RESTORES !== this._restoreCount) {
      this.device.uploadVertices(this._quadBuffer, QUAD);
      this.device.uploadVertices(this._instanceBuffer, new Float32Array(this.capacity));
      this._restoreCount = RESTORES;
    }
    let draws = 0;
    draws += this._drawTrails(view);
    if (this._highWater > 0) {
      for (const BLEND of [0, 1]) {
        this.device.draw({
          pipeline: this._particlePipeline,
          buffer: this._quadBuffer,
          instanceBuffer: this._instanceBuffer,
          instances: this._highWater,
          count: 6,
          uniforms: {
            u_params: 0,
            u_time: this._nowMs / 1e3,
            u_blend: BLEND,
            u_perRow: this._perRow,
            u_view: view
          },
          textures: [this._params],
          blend: BLEND === 1 ? "lighter" : "source-over"
        });
        draws += 1;
      }
    }
    return draws;
  }
  /** 모든 파티클과 트레일을 지운다(장면 전환용). 누적 통계는 유지한다. */
  clear() {
    this._assertUsable();
    this._deathMs.fill(0);
    this._group.fill(0);
    for (let slot = 0; slot < this.capacity; slot++) {
      this._shadow[this._slotOffset(slot) + 5] = 0;
    }
    this.device.updateDataTexture(this._params, this._shadow);
    for (const TRAIL of this._trails) {
      this._trailPool.release(TRAIL);
    }
    this._trails.length = 0;
    this._cursor = 0;
    this._highWater = 0;
    return this;
  }
  dispose() {
    if (this._disposed) {
      return;
    }
    if (this.device.active) {
      throw new Error("Dispose particles outside a frame");
    }
    this._disposed = true;
    if (this._particlePipeline) {
      this.device.deletePipeline(this._particlePipeline);
    }
    if (this._trailPipeline) {
      this.device.deletePipeline(this._trailPipeline);
    }
    if (this._quadBuffer) {
      this.device.deleteVertexBuffer(this._quadBuffer);
    }
    if (this._instanceBuffer) {
      this.device.deleteVertexBuffer(this._instanceBuffer);
    }
    if (this._trailBuffer) {
      this.device.deleteVertexBuffer(this._trailBuffer);
    }
    if (this._params) {
      this.device.deleteTexture(this._params);
    }
  }
  _assertUsable() {
    if (this._disposed) {
      throw new Error("ParticleSystem is disposed");
    }
  }
  _slotOffset(slot) {
    const ROW = Math.floor(slot / this._perRow);
    const COL = slot % this._perRow * TEXELS_PER_PARTICLE;
    return (ROW * this._texWidth + COL) * 4;
  }
  _writeSlot(slot, values) {
    this._shadow.set(values, this._slotOffset(slot));
  }
  // 쓴 슬롯들을 행 구간으로 묶어 부분 업로드한다.
  _uploadSlots(slots) {
    if (!slots.length) {
      return;
    }
    const SORTED = [...slots].sort((a, b) => a - b);
    let start = SORTED[0];
    let previous = SORTED[0];
    const FLUSH = (from, to) => {
      const ROW = Math.floor(from / this._perRow);
      const COL = from % this._perRow * TEXELS_PER_PARTICLE;
      const WIDTH = (to - from + 1) * TEXELS_PER_PARTICLE;
      const AT = (ROW * this._texWidth + COL) * 4;
      this.device.updateDataTexture(this._params, this._shadow.subarray(AT, AT + WIDTH * 4), {
        x: COL,
        y: ROW,
        width: WIDTH,
        height: 1
      });
    };
    for (let i = 1; i < SORTED.length; i++) {
      const SLOT = SORTED[i];
      const SAME_ROW = Math.floor(SLOT / this._perRow) === Math.floor(previous / this._perRow);
      if (SLOT !== previous + 1 || !SAME_ROW) {
        FLUSH(start, previous);
        start = SLOT;
      }
      previous = SLOT;
    }
    FLUSH(start, previous);
  }
  // 링 커서에서 출발해 죽은 슬롯이나 우선순위가 같거나 낮은 슬롯을 찾는다.
  // 같은 버스트가 방금 쓴 슬롯은 밀어내지 않는다(버스트가 자기 자신을 먹는 것 방지).
  _takeSlot(priority, group) {
    for (let step = 0; step < this.capacity; step++) {
      const SLOT = (this._cursor + step) % this.capacity;
      const ALIVE = this._deathMs[SLOT] > this._nowMs;
      if (ALIVE && this._group[SLOT] === group) {
        continue;
      }
      if (!ALIVE || this._priority[SLOT] <= priority) {
        if (ALIVE) {
          this._evicted += 1;
        }
        this._cursor = (SLOT + 1) % this.capacity;
        this._highWater = Math.max(this._highWater, SLOT + 1);
        return SLOT;
      }
    }
    return -1;
  }
  _recycleTrail(trail) {
    const AT = this._trails.indexOf(trail);
    if (AT >= 0) {
      this._trails.splice(AT, 1);
      this._trailPool.release(trail);
    }
  }
  _rebase() {
    const OFFSET_MS = this._nowMs;
    this._nowMs = 0;
    for (let slot = 0; slot < this.capacity; slot++) {
      this._birthMs[slot] -= OFFSET_MS;
      this._deathMs[slot] -= OFFSET_MS;
      this._shadow[this._slotOffset(slot) + 4] -= OFFSET_MS / 1e3;
    }
    for (const TRAIL of this._trails) {
      for (let i = 0; i < TRAIL._count; i++) {
        TRAIL._birthMs[(TRAIL._head + i) % TRAIL_MAX_POINTS] -= OFFSET_MS;
      }
    }
    this.device.updateDataTexture(this._params, this._shadow);
  }
  _drawTrails(view) {
    let vertexCount = 0;
    const RANGES = [];
    for (const BLEND of [0, 1]) {
      const START = vertexCount;
      for (const TRAIL of this._trails) {
        if (TRAIL.blend !== BLEND || TRAIL._count < 2) {
          continue;
        }
        vertexCount = this._buildRibbon(TRAIL, vertexCount);
      }
      if (vertexCount > START) {
        RANGES.push({ blend: BLEND, first: START, count: vertexCount - START });
      }
    }
    if (!vertexCount) {
      return 0;
    }
    this.device.uploadVertices(this._trailBuffer, this._trailVertices.subarray(0, vertexCount * 7));
    for (const RANGE of RANGES) {
      this.device.draw({
        pipeline: this._trailPipeline,
        buffer: this._trailBuffer,
        first: RANGE.first,
        count: RANGE.count,
        uniforms: { u_view: view },
        blend: RANGE.blend === 1 ? "lighter" : "source-over"
      });
    }
    return RANGES.length;
  }
  _buildRibbon(trail, vertexCount) {
    const COUNT = trail._count;
    const POINT = (i) => {
      const AT = (trail._head + i) % TRAIL_MAX_POINTS;
      return { x: trail._points[AT * 2], y: trail._points[AT * 2 + 1], birth: trail._birthMs[AT] };
    };
    const EDGES = [];
    for (let i = 0; i < COUNT; i++) {
      const P = POINT(i);
      const PREV = POINT(Math.max(0, i - 1));
      const NEXT = POINT(Math.min(COUNT - 1, i + 1));
      let dx = NEXT.x - PREV.x;
      let dy = NEXT.y - PREV.y;
      const LENGTH = Math.hypot(dx, dy) || 1;
      dx /= LENGTH;
      dy /= LENGTH;
      const AGE_FRACTION = Math.min(1, Math.max(0, (this._nowMs - P.birth) / trail.lifeMs));
      const HALF_WIDTH = trail.width / 2 * (1 - AGE_FRACTION * 0.75);
      EDGES.push({
        lx: P.x - dy * HALF_WIDTH,
        ly: P.y + dx * HALF_WIDTH,
        rx: P.x + dy * HALF_WIDTH,
        ry: P.y - dx * HALF_WIDTH,
        alpha: trail.alpha * (1 - AGE_FRACTION)
      });
    }
    const WRITE = (x, y, alpha, edge) => {
      const AT = vertexCount * 7;
      this._trailVertices[AT] = x;
      this._trailVertices[AT + 1] = y;
      this._trailVertices[AT + 2] = trail.color[0];
      this._trailVertices[AT + 3] = trail.color[1];
      this._trailVertices[AT + 4] = trail.color[2];
      this._trailVertices[AT + 5] = alpha;
      this._trailVertices[AT + 6] = edge;
      vertexCount += 1;
    };
    for (let i = 0; i + 1 < COUNT; i++) {
      const A = EDGES[i];
      const B = EDGES[i + 1];
      WRITE(A.lx, A.ly, A.alpha, -1);
      WRITE(A.rx, A.ry, A.alpha, 1);
      WRITE(B.lx, B.ly, B.alpha, -1);
      WRITE(B.lx, B.ly, B.alpha, -1);
      WRITE(A.rx, A.ry, A.alpha, 1);
      WRITE(B.rx, B.ry, B.alpha, 1);
    }
    return vertexCount;
  }
};
function createParticleHitAdapter(...args) {
  return new ParticleHitAdapter().open(...args);
}
var ParticleHitAdapter = class {
  #system;
  #preset;
  #positionFor;
  #onSpawn;
  open({ system, preset = "hitSpark", positionFor = null, onSpawn = null } = {}) {
    this.#system = system;
    this.#preset = preset;
    this.#positionFor = positionFor;
    this.#onSpawn = onSpawn;
    if (!this.#system || typeof this.#system.spawn !== "function") {
      throw new TypeError("system must be a ParticleSystem");
    }
    return {
      reversible: true,
      start: this.#start,
      stop: this.#stop
    };
  }
  #start = (event) => {
    const PAYLOAD = event.payload ?? {};
    const POSITION = PAYLOAD.x !== void 0 && PAYLOAD.y !== void 0 ? { x: PAYLOAD.x, y: PAYLOAD.y } : (0, this.#positionFor)?.(event.entityId, event);
    if (!POSITION) {
      return null;
    }
    const GROUP = this.#system.spawn(
      PAYLOAD.preset ?? this.#preset,
      POSITION.x,
      POSITION.y,
      PAYLOAD.overrides ?? {}
    );
    (0, this.#onSpawn)?.(event, GROUP);
    return GROUP;
  };
  #stop = (group) => {
    if (group !== null && group !== void 0) {
      this.#system.cancelGroup(group);
    }
  };
};
export {
  PARTICLE_PRESETS,
  ParticleFloor,
  ParticleSystem,
  TRAIL_PRESETS,
  createParticleHitAdapter,
  SCREEN_VIEW_INTO as screenViewInto
};
