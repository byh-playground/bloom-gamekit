// Particles: 표현 전용 GPU 파티클·트레일과 직접 그리는 입자의 바닥 충돌.
//
// 경계 (재사용 전제, 2026-12-23 사용자 확정 포함):
// - ParticleSystem의 계산은 GPU다. 파티클은 롤백 정밀도가 중요하지 않은 항목이라 성능을 우선한다.
//   스폰 파라미터(원점·속도·수명·색 등)를 데이터 텍스처에 한 번 쓰고,
//   정점 셰이더가 시간 기반 해석식으로 위치를 계산한다. 프레임마다 CPU
//   시뮬레이션·인스턴스 업로드가 없고, 스폰할 때만 텍셀 영역을 부분 업로드한다.
// - 그래서 운동은 닫힌 형태만 된다: 등가속(중력) + 지수 항력 + 씨앗 흔들림.
//   바닥과 충돌해야 하는 입자는 별도 ParticleFloor로 호출자가 소유한 좌표를 갱신한다.
// - 시뮬레이션·결정론에 닿지 않는다. 시간은 호출자가 update(dtMs)로 넘기는
//   표현 시간 누적이며, 멈추고 싶으면 update를 멈추면 된다(객체 단위
//   히트스톱은 juice 몫이고 이 모듈의 시간과 무관하다).
// - 그리는 프레임버퍼를 소유하지 않는다. 선형 HDR 장면 타깃 안에서 그리면
//   색값 1 초과가 블룸으로 번지고, 후처리 resolve 뒤에 그리면 화면 공간
//   효과가 된다. 색은 선형 premultiplied 값으로 해석한다.
// - 예산은 생성 시 고정이다(품질 티어 상한). 초과 스폰은 우선순위가 같거나
//   낮은 오래된 파티클부터 밀어내고, 밀어낸 수·거부된 수는 stats로 드러난다.

import { ObjectPool } from '../object-pool/index.js';

class Particles {
    static finite(n, name) {
        if (!Number.isFinite(n)) {
            throw new TypeError(`${name} must be finite`);
        }
        return n;
    }

    static nonNegative(n, name) {
        Particles.finite(n, name);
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
            Particles.finite(MIN, name);
            Particles.finite(MAX, name);
            return MIN + (MAX - MIN) * random();
        }
        return Particles.finite(value, name);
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
            throw new RangeError('width and height must be positive');
        }
        out.set([2 / width, 0, 0, 0, -2 / height, 0, -1, 1, 1]);
        return out;
    }
}
const SCREEN_VIEW_INTO = Particles.screenViewInto;
export { SCREEN_VIEW_INTO as screenViewInto };

/**
 * 표현용 월드 좌표의 수평 바닥. +Y가 위, 위치 단위와 초 기준 속도·중력을 사용한다.
 * GPU ParticleSystem의 슬롯을 읽거나 변경하지 않는다.
 */
export class ParticleFloor {
    #height;
    #contains;
    #friction;
    #restitution;

    constructor({ height = 0, contains, friction = 0.3, restitution = 0.4 } = {}) {
        this.#height = Particles.finite(height, 'height');
        if (contains !== undefined && typeof contains !== 'function') {
            throw new TypeError('contains must be a function');
        }
        this.#contains = contains;
        this.#friction = ParticleFloor.#ratio(friction, 'friction');
        this.#restitution = ParticleFloor.#ratio(restitution, 'restitution');
    }

    static #ratio(value, name) {
        if (Particles.nonNegative(value, name) > 1) {
            throw new RangeError(name + ' must be at most one');
        }
        return value;
    }

    // v' = -drag * v - gravity. 구간을 나누어도 접촉 전후의 비행 시간이 보존된다.
    static #travel(time, drag) {
        return drag === 0 ? time : -Math.expm1(-drag * time) / drag;
    }

    static #drop(time, drag, travel) {
        return drag * time < 1e-6 ? time * time * (0.5 - (drag * time) / 6) : (time - travel) / drag;
    }

    static #fly(p, time, gravity, drag) {
        const D = ParticleFloor.#travel(time, drag);
        const DECAY = Math.exp(-drag * time);
        p.x += p.vx * D;
        p.y += p.vy * D - gravity * ParticleFloor.#drop(time, drag, D);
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
            const D = ParticleFloor.#travel(MID, drag);
            if (distance + vy * D > gravity * ParticleFloor.#drop(MID, drag, D)) {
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
        let remaining = Particles.nonNegative(dtMs, 'dtMs') / 1000;
        const GRAVITY = Particles.nonNegative(p.gravity ?? 9.81, 'gravity');
        const DRAG = Particles.nonNegative(p.drag ?? 0, 'drag');
        const FRICTION = ParticleFloor.#ratio(p.friction ?? this.#friction, 'friction');
        const BOUNCE = ParticleFloor.#ratio(p.restitution ?? this.#restitution, 'restitution');
        Particles.finite(p.x, 'x');
        Particles.finite(p.y, 'y');
        Particles.finite(p.z, 'z');
        Particles.finite(p.vx, 'vx');
        Particles.finite(p.vy, 'vy');
        Particles.finite(p.vz, 'vz');

        let impacts = 0;
        while (remaining > 0) {
            const HEIGHT = p.y - this.#height;
            if (HEIGHT === 0 && p.vy === 0 && (!this.#contains || this.#contains(p.x, p.z))) {
                this.#slide(p, remaining, GRAVITY, DRAG, FRICTION);
                break;
            }
            const D = ParticleFloor.#travel(remaining, DRAG);
            if (HEIGHT < 0 || HEIGHT + p.vy * D > GRAVITY * ParticleFloor.#drop(remaining, DRAG, D)) {
                ParticleFloor.#fly(p, remaining, GRAVITY, DRAG);
                break;
            }
            const TIME = ParticleFloor.#landing(HEIGHT, p.vy, GRAVITY, DRAG, remaining);
            ParticleFloor.#fly(p, TIME, GRAVITY, DRAG);
            remaining -= TIME;
            if (this.#contains && !this.#contains(p.x, p.z)) {
                ParticleFloor.#fly(p, remaining, GRAVITY, DRAG);
                break;
            }
            p.y = this.#height;
            p.vy *= -BOUNCE;
            p.vx *= 1 - FRICTION;
            p.vz *= 1 - FRICTION;
            impacts++;
            // 1/120초보다 짧은 재도약은 미끄러짐으로 전환한다. 큰 시간 점프에서도 유한 비용을 지킨다.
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
        const STOP = DECEL === 0 ? Infinity : drag === 0 ? SPEED / DECEL : Math.log1p((drag * SPEED) / DECEL) / drag;
        let duration = Math.min(time, STOP);
        let d = ParticleFloor.#travel(duration, drag);
        let travel = d - (DECEL * ParticleFloor.#drop(duration, drag, d)) / SPEED;
        const EXIT = this.#contains && !this.#contains(p.x + p.vx * travel, p.z + p.vz * travel);
        if (EXIT) {
            let lo = 0;
            for (let i = 0; i < 24; i++) {
                const MID = (lo + duration) / 2;
                const FACTOR = ParticleFloor.#travel(MID, drag);
                const STEP = FACTOR - (DECEL * ParticleFloor.#drop(MID, drag, FACTOR)) / SPEED;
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
        const SCALE = duration >= STOP ? 0 : Math.max(0, Math.exp(-drag * duration) - (DECEL * d) / SPEED);
        p.vx *= SCALE;
        p.vz *= SCALE;
        if (EXIT) {
            ParticleFloor.#fly(p, time - duration, gravity, drag);
        }
    }
}

const SHAPES = Object.freeze({ circle: 0, spark: 1, square: 2, ring: 3 });
const BLENDS = Object.freeze({ alpha: 0, additive: 1 });
// 파티클 하나가 데이터 텍스처에서 차지하는 텍셀 수.
// 0: 원점.xy 속도.xy / 1: 탄생(초) 수명(초) 크기0 크기1
// 2: 색0.rgb 알파0 / 3: 색1.rgb 알파1
// 4: 중력.xy 항력 흔들림 / 5: 모양 블렌드 회전속도 늘어남
const TEXELS_PER_PARTICLE = 6;
// 표현 시간이 이만큼 쌓이면 기준점을 당겨 float32 정밀도를 지킨다.
const REBASE_MS = 3_600_000;

/**
 * 리소스 없이 바로 쓰는 버스트 프리셋. 값은 월드 단위(예제는 px) 기준 출발점이며
 * spawn의 overrides로 게임 단위에 맞게 덮는다. 색은 선형 값이라 1을 넘기면
 * HDR 장면에서 블룸 임계를 넘는다.
 */
export const PARTICLE_PRESETS = Object.freeze({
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
        shape: 'circle',
        blend: 'alpha',
        originJitter: 10,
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
        shape: 'spark',
        blend: 'additive',
        stretch: 3.2,
        priority: 1,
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
        shape: 'circle',
        blend: 'additive',
        wobble: 26,
        priority: 2,
        originJitter: 8,
    }),
});

/** 트레일 프리셋. dash는 짧고 굵게, projectile은 길고 가늘게 남는다. */
export const TRAIL_PRESETS = Object.freeze({
    dash: Object.freeze({
        width: 16,
        lifeMs: 260,
        color: [0.55, 0.85, 1.6],
        alpha: 0.55,
        blend: 'additive',
        minDistance: 6,
    }),
    projectile: Object.freeze({
        width: 7,
        lifeMs: 420,
        color: [1.9, 1.15, 0.4],
        alpha: 0.8,
        blend: 'additive',
        minDistance: 4,
    }),
});

const PARTICLE_VERTEX = `#version 300 es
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
const PARTICLE_FRAGMENT = `#version 300 es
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
const TRAIL_VERTEX = `#version 300 es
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
const TRAIL_FRAGMENT = `#version 300 es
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
const QUAD = Float32Array.of(-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1);
const TRAIL_MAX_POINTS = 64;

/**
 * 객체 하나가 소유하는 리본 트레일. 게임이 객체 수명과 함께 들고
 * 매 프레임 push(x, y)한다. 객체가 사라지면 release()로 잔상만
 * 페이드아웃시키고, 즉시 지우려면 cancel()한다.
 */
class ParticleTrail {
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
        Particles.finite(x, 'x');
        Particles.finite(y, 'y');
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
}

/**
 * GPU 파티클 시스템. device는 WebGLDevice(같은 표면을 가진 객체)이며
 * 소유권은 호출자에게 있다. capacity·trailCapacity는 품질 티어 상한을
 * 그대로 넘기거나, 후처리 프리셋 객체를 preset으로 넘기면 그 안의
 * particleLimit·trailLimit을 예산으로 쓴다.
 */
export class ParticleSystem {
    constructor(device, { capacity, trailCapacity, preset = null, random = Math.random } = {}) {
        if (!device?.createPipeline || !device?.createDataTexture || device.state !== 'ready' || device.active) {
            throw new TypeError('A ready WebGLDevice outside a frame is required');
        }
        if (typeof random !== 'function') {
            throw new TypeError('random must be a function');
        }
        this.device = device;
        this.capacity = Particles.positiveInt(capacity ?? preset?.particleLimit ?? 2000, 'capacity');
        this.trailCapacity = Particles.positiveInt(trailCapacity ?? preset?.trailLimit ?? 24, 'trailCapacity');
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
        // 슬롯 그림자 상태: 생존 판정·예산 정책·그룹 취소는 CPU가 안다.
        this._deathMs = new Float64Array(this.capacity);
        this._birthMs = new Float64Array(this.capacity);
        this._priority = new Uint8Array(this.capacity);
        this._group = new Int32Array(this.capacity);
        // 데이터 텍스처 배치: 행마다 여러 파티클을 넣어 텍스처 높이 제한을 피한다.
        const MAX_TEXTURE = device.maxTextureSize ?? 2048;
        this._perRow = Math.max(1, Math.min(128, Math.floor(MAX_TEXTURE / TEXELS_PER_PARTICLE)));
        this._rows = Math.ceil(this.capacity / this._perRow);
        this._texWidth = this._perRow * TEXELS_PER_PARTICLE;
        this._shadow = new Float32Array(this._texWidth * this._rows * 4);
        this._trails = [];
        this._trailPool = new ObjectPool(
            () => new ParticleTrail(this),
            (trail) => trail._reset(),
            this.trailCapacity,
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
                    { name: 'a_corner', size: 2, offset: 0 },
                    { name: 'a_instance', size: 1, offset: 0, source: 'instance' },
                ],
                uniforms: { u_params: '1i', u_time: '1f', u_blend: '1f', u_perRow: '1i', u_view: 'matrix3fv' },
            });
            this._trailPipeline = device.createPipeline({
                vertex: TRAIL_VERTEX,
                fragment: TRAIL_FRAGMENT,
                stride: 28,
                attributes: [
                    { name: 'a_pos', size: 2, offset: 0 },
                    { name: 'a_color', size: 4, offset: 8 },
                    { name: 'a_edge', size: 1, offset: 24 },
                ],
                uniforms: { u_view: 'matrix3fv' },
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
            trailRejected: this._trailRejected,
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
        Particles.finite(x, 'x');
        Particles.finite(y, 'y');
        const BASE = typeof spec === 'string' ? PARTICLE_PRESETS[spec] : spec;
        if (!BASE || typeof BASE !== 'object') {
            throw new RangeError(`unknown particle preset: ${spec}`);
        }
        const S = { ...BASE, ...overrides };
        const COUNT = Particles.positiveInt(Math.round(Particles.range(S.count ?? 12, this._random, 'count')), 'count');
        const SHAPE = SHAPES[S.shape ?? 'circle'];
        if (SHAPE === undefined) {
            throw new RangeError(`unknown particle shape: ${S.shape}`);
        }
        const BLEND = BLENDS[S.blend ?? 'alpha'];
        if (BLEND === undefined) {
            throw new RangeError(`unknown particle blend: ${S.blend}`);
        }
        const COLOR0 = Particles.color(S.color ?? [1, 1, 1], 'color');
        const COLOR1 = Particles.color(S.colorEnd ?? COLOR0, 'colorEnd');
        const GRAVITY = Array.isArray(S.gravity) ? S.gravity : [0, S.gravity ?? 0];
        Particles.finite(GRAVITY[0], 'gravity[0]');
        Particles.finite(GRAVITY[1], 'gravity[1]');
        const ANGLE = Particles.finite(S.angle ?? -Math.PI / 2, 'angle');
        const SPREAD = Particles.nonNegative(S.spread ?? Math.PI * 2, 'spread');
        const DRAG = Particles.nonNegative(S.drag ?? 0, 'drag');
        const ALPHA0 = Particles.finite(S.alpha ?? 1, 'alpha');
        const ALPHA1 = Particles.finite(S.alphaEnd ?? 0, 'alphaEnd');
        const STRETCH = Particles.nonNegative(S.stretch ?? 0, 'stretch');
        const WOBBLE = Particles.nonNegative(S.wobble ?? 0, 'wobble');
        const JITTER = Particles.nonNegative(S.originJitter ?? 0, 'originJitter');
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
            const LIFE_MS = Math.max(1, Particles.range(S.lifeMs ?? 500, this._random, 'lifeMs'));
            const SPEED = Particles.range(S.speed ?? 120, this._random, 'speed');
            const DIRECTION = ANGLE + (this._random() - 0.5) * SPREAD;
            const SIZE0 = Math.max(0, Particles.range(S.size ?? 6, this._random, 'size'));
            const SIZE1 = Math.max(0, Particles.range(S.sizeEnd ?? SIZE0, this._random, 'sizeEnd'));
            const SPIN = Particles.range(S.spin ?? 0, this._random, 'spin');
            const OX = x + (this._random() - 0.5) * 2 * JITTER;
            const OY = y + (this._random() - 0.5) * 2 * JITTER;
            this._writeSlot(SLOT, [
                OX,
                OY,
                Math.cos(DIRECTION) * SPEED,
                Math.sin(DIRECTION) * SPEED,
                this._nowMs / 1000,
                LIFE_MS / 1000,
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
                STRETCH,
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
                // 수명 텍셀을 0으로 만들어 셰이더가 접게 한다.
                const AT = this._slotOffset(slot) + 4;
                this._shadow[AT + 1] = 0;
                WRITTEN.push(slot);
            }
        }
        this._uploadSlots(WRITTEN);
        return WRITTEN.length;
    }

    /** 트레일 슬롯을 빌린다. 예산이 차면 null을 돌려주고 stats에 남긴다. */
    createTrail(spec = 'dash', overrides = {}) {
        this._assertUsable();
        const BASE = typeof spec === 'string' ? TRAIL_PRESETS[spec] : spec;
        if (!BASE || typeof BASE !== 'object') {
            throw new RangeError(`unknown trail preset: ${spec}`);
        }
        if (this._trails.length >= this.trailCapacity) {
            this._trailRejected += 1;
            return null;
        }
        const S = { ...BASE, ...overrides };
        const BLEND = BLENDS[S.blend ?? 'additive'];
        if (BLEND === undefined) {
            throw new RangeError(`unknown trail blend: ${S.blend}`);
        }
        const TRAIL = this._trailPool.acquire();
        TRAIL.width = Particles.nonNegative(S.width ?? 8, 'width');
        TRAIL.lifeMs = Math.max(1, Particles.nonNegative(S.lifeMs ?? 300, 'lifeMs'));
        TRAIL.color = [...Particles.color(S.color ?? [1, 1, 1], 'color')];
        TRAIL.alpha = Particles.finite(S.alpha ?? 0.6, 'alpha');
        TRAIL.blend = BLEND;
        TRAIL.minDistance = Particles.nonNegative(S.minDistance ?? 4, 'minDistance');
        this._trails.push(TRAIL);
        return TRAIL;
    }

    /** 표현 시간을 전진시킨다. 멈추면 파티클도 멈춘다. */
    update(dtMs) {
        this._assertUsable();
        this._nowMs += Particles.nonNegative(dtMs, 'dtMs');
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
            throw new Error('draw requires an active frame');
        }
        if (!view || view.length !== 9 || ![...view].every(Number.isFinite)) {
            throw new TypeError('view must be a mat3 of 9 finite numbers');
        }
        const RESTORES = this.device.stats?.restores ?? 0;
        if (RESTORES !== this._restoreCount) {
            // 컨텍스트 복원 후 스트리밍 버퍼는 비어 있다. 정적 쿼드만 다시 올린다.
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
                        u_time: this._nowMs / 1000,
                        u_blend: BLEND,
                        u_perRow: this._perRow,
                        u_view: view,
                    },
                    textures: [this._params],
                    blend: BLEND === 1 ? 'lighter' : 'source-over',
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
            throw new Error('Dispose particles outside a frame');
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
            throw new Error('ParticleSystem is disposed');
        }
    }

    _slotOffset(slot) {
        const ROW = Math.floor(slot / this._perRow);
        const COL = (slot % this._perRow) * TEXELS_PER_PARTICLE;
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
            const COL = (from % this._perRow) * TEXELS_PER_PARTICLE;
            const WIDTH = (to - from + 1) * TEXELS_PER_PARTICLE;
            const AT = (ROW * this._texWidth + COL) * 4;
            this.device.updateDataTexture(this._params, this._shadow.subarray(AT, AT + WIDTH * 4), {
                x: COL,
                y: ROW,
                width: WIDTH,
                height: 1,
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
            this._shadow[this._slotOffset(slot) + 4] -= OFFSET_MS / 1000;
        }
        for (const TRAIL of this._trails) {
            for (let i = 0; i < TRAIL._count; i++) {
                TRAIL._birthMs[(TRAIL._head + i) % TRAIL_MAX_POINTS] -= OFFSET_MS;
            }
        }
        this.device.updateDataTexture(this._params, this._shadow);
    }

    _drawTrails(view) {
        // 알파 트레일을 먼저, 가산 트레일을 뒤에 한 버퍼에 이어 쓴다.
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
                blend: RANGE.blend === 1 ? 'lighter' : 'source-over',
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
        // 점마다 수직 방향·폭·알파를 먼저 구하고 구간을 삼각형으로 편다.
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
            const HALF_WIDTH = (trail.width / 2) * (1 - AGE_FRACTION * 0.75);
            EDGES.push({
                lx: P.x - dy * HALF_WIDTH,
                ly: P.y + dx * HALF_WIDTH,
                rx: P.x + dy * HALF_WIDTH,
                ry: P.y - dx * HALF_WIDTH,
                alpha: trail.alpha * (1 - AGE_FRACTION),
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
}

/**
 * PresentationEventQueue용 버스트 adapter. positionFor(entityId, event)가
 * 월드 위치를 돌려주면 프리셋 버스트를 뿌리고, 롤백으로 예측 이벤트가
 * 취소되면(stop) 그 그룹을 거칠게 지운다. event.payload의 preset·x·y·
 * overrides가 있으면 그 값을 쓴다. juice 타격 adapter와 같은 이벤트에
 * 함께 걸면 플래시+히트스톱+스파크가 한 번에 난다(예제 참조).
 */
export function createParticleHitAdapter(...args) {
    return new ParticleHitAdapter().open(...args);
}
class ParticleHitAdapter {
    #system;
    #preset;
    #positionFor;
    #onSpawn;
    open({ system, preset = 'hitSpark', positionFor = null, onSpawn = null } = {}) {
        this.#system = system;
        this.#preset = preset;
        this.#positionFor = positionFor;
        this.#onSpawn = onSpawn;

        if (!this.#system || typeof this.#system.spawn !== 'function') {
            throw new TypeError('system must be a ParticleSystem');
        }
        return {
            reversible: true,
            start: this.#start,
            stop: this.#stop,
        };
    }
    #start = (event) => {
        const PAYLOAD = event.payload ?? {};
        const POSITION =
            PAYLOAD.x !== undefined && PAYLOAD.y !== undefined
                ? { x: PAYLOAD.x, y: PAYLOAD.y }
                : (0, this.#positionFor)?.(event.entityId, event);
        if (!POSITION) {
            return null;
        }
        const GROUP = this.#system.spawn(
            PAYLOAD.preset ?? this.#preset,
            POSITION.x,
            POSITION.y,
            PAYLOAD.overrides ?? {},
        );
        (0, this.#onSpawn)?.(event, GROUP);
        return GROUP;
    };
    #stop = (group) => {
        if (group !== null && group !== undefined) {
            this.#system.cancelGroup(group);
        }
    };
}
