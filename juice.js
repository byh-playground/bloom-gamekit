// modules/juice/index.js
var Juice = class _Juice {
  static finite(n, name) {
    if (!Number.isFinite(n)) {
      throw new TypeError(`${name} must be finite`);
    }
    return n;
  }
  static nonNegative(n, name) {
    _Juice.finite(n, name);
    if (n < 0) {
      throw new RangeError(`${name} must be non-negative`);
    }
    return n;
  }
  static clamp01(n) {
    return Math.min(1, Math.max(0, n));
  }
  static readPose(pose, out) {
    for (const FIELD of POSE_FIELDS) {
      const VALUE = pose?.[FIELD];
      out[FIELD] = VALUE === void 0 ? POSE_DEFAULTS[FIELD] : _Juice.finite(VALUE, `pose.${FIELD}`);
    }
    return out;
  }
  /** 이름으로 커브를 평가한다. 모르는 이름은 오류다(오타를 조용히 linear로 바꾸지 않는다). */
  static ease(name, t) {
    const CURVE = EASINGS[name];
    if (!CURVE) {
      throw new RangeError(`unknown easing: ${name}`);
    }
    return CURVE(_Juice.finite(t, "t"));
  }
  /**
   * 스쿼시&스트레치 배율. amount>0이면 납작하게(넓고 짧게), amount<0이면 길게 늘어난다.
   * 넓이(scaleX*scaleY)를 보존해 부피감이 유지된다.
   */
  static squashScaleInto(amount, out = {}) {
    _Juice.finite(amount, "amount");
    const CLAMPED = Math.min(0.9, Math.max(-0.9, amount));
    out.scaleX = 1 + CLAMPED;
    out.scaleY = 1 / (1 + CLAMPED);
    return out;
  }
  /** 대기 호흡 배율. timeMs는 호출자가 누적한 표현 시간이며 전역 시계가 아니다. */
  static breathingScaleInto(timeMs, { rateHz = 0.25, amount = 0.02 } = {}, out = {}) {
    _Juice.finite(timeMs, "timeMs");
    _Juice.nonNegative(rateHz, "rateHz");
    _Juice.finite(amount, "amount");
    const WAVE = Math.sin(timeMs / 1e3 * rateHz * 2 * Math.PI) * amount;
    out.scaleX = 1 - WAVE;
    out.scaleY = 1 + WAVE;
    return out;
  }
  /** 이동 속도 vx를 진행 방향 기울기(라디안)로 바꾼다. speedForMax에서 maxTilt에 닿고 그 이상은 잘린다. */
  static tiltForVelocity(vx, { maxTilt = 0.18, speedForMax = 300 } = {}) {
    _Juice.finite(vx, "vx");
    _Juice.nonNegative(maxTilt, "maxTilt");
    if (!(speedForMax > 0)) {
      throw new RangeError("speedForMax must be positive");
    }
    return Math.max(-maxTilt, Math.min(maxTilt, vx / speedForMax * maxTilt));
  }
};
var EASE = Juice.ease;
var SQUASH_SCALE_INTO = Juice.squashScaleInto;
var BREATHING_SCALE_INTO = Juice.breathingScaleInto;
var TILT_FOR_VELOCITY = Juice.tiltForVelocity;
var POSE_FIELDS = Object.freeze(["x", "y", "z", "rotation", "scaleX", "scaleY", "phase"]);
var POSE_DEFAULTS = Object.freeze({ x: 0, y: 0, z: 0, rotation: 0, scaleX: 1, scaleY: 1, phase: 0 });
var EASINGS = Object.freeze({
  linear: (t) => Juice.clamp01(t),
  easeInCubic: (t) => {
    const U = Juice.clamp01(t);
    return U * U * U;
  },
  easeOutCubic: (t) => {
    const U = 1 - Juice.clamp01(t);
    return 1 - U * U * U;
  },
  easeInOutCubic: (t) => {
    const U = Juice.clamp01(t);
    return U < 0.5 ? 4 * U * U * U : 1 - Math.pow(-2 * U + 2, 3) / 2;
  },
  easeOutBack: (t) => {
    const U = Juice.clamp01(t) - 1;
    return 1 + 2.70158 * U * U * U + 1.70158 * U * U;
  },
  easeOutElastic: (t) => {
    const U = Juice.clamp01(t);
    if (U === 0 || U === 1) {
      return U;
    }
    return Math.pow(2, -10 * U) * Math.sin((U * 10 - 0.75) * (2 * Math.PI) / 3) + 1;
  }
});
var Spring = class {
  constructor({ value = 0, target = value, stiffness = 170, damping = 14 } = {}) {
    this.value = Juice.finite(value, "value");
    this.target = Juice.finite(target, "target");
    this.stiffness = Juice.nonNegative(stiffness, "stiffness");
    this.damping = Juice.nonNegative(damping, "damping");
    this.velocity = 0;
  }
  setTarget(target) {
    this.target = Juice.finite(target, "target");
    return this;
  }
  /** 속도를 직접 준다(타격 임펄스 등). */
  impulse(velocity) {
    this.velocity += Juice.finite(velocity, "velocity");
    return this;
  }
  snap(value = this.target) {
    this.value = Juice.finite(value, "value");
    this.velocity = 0;
    return this;
  }
  /** dtMs만큼 전진하고 현재 값을 돌려준다. 큰 dt는 잘게 쪼개 안정성을 지킨다. */
  update(dtMs) {
    let remaining = Juice.nonNegative(dtMs, "dtMs") / 1e3;
    while (remaining > 0) {
      const STEP = Math.min(remaining, 1 / 240);
      const ACCEL = this.stiffness * (this.target - this.value) - this.damping * this.velocity;
      this.velocity += ACCEL * STEP;
      this.value += this.velocity * STEP;
      remaining -= STEP;
    }
    return this.value;
  }
  /** 목표 근처에서 사실상 멈췄는지. */
  get settled() {
    return Math.abs(this.target - this.value) < 1e-4 && Math.abs(this.velocity) < 1e-3;
  }
};
var JuiceActor = class {
  constructor({
    flashMs = 90,
    hitstopMs = 60,
    blendMs = 50,
    squash = 0.28,
    breathing = 0,
    breathingRateHz = 0.25,
    tilt = 0,
    tiltSpeedForMax = 300
  } = {}) {
    this.flashMs = Juice.nonNegative(flashMs, "flashMs");
    this.hitstopMs = Juice.nonNegative(hitstopMs, "hitstopMs");
    this.blendMs = Juice.nonNegative(blendMs, "blendMs");
    this.squashAmount = Juice.finite(squash, "squash");
    this.breathing = Juice.finite(breathing, "breathing");
    this.breathingRateHz = Juice.nonNegative(breathingRateHz, "breathingRateHz");
    this.tiltAmount = Juice.nonNegative(tilt, "tilt");
    this.tiltSpeedForMax = tiltSpeedForMax;
    this.flash = 0;
    this._flashLeftMs = 0;
    this._flashTotalMs = 0;
    this._holdLeftMs = 0;
    this._capturePending = false;
    this._held = { ...POSE_DEFAULTS };
    this._blendLeftMs = 0;
    this._blendFrom = { ...POSE_DEFAULTS };
    this._squashSpring = new Spring({ stiffness: 320, damping: 13 });
    this._tiltSpring = new Spring({ stiffness: 120, damping: 16 });
    this._timeMs = 0;
    this._pose = { ...POSE_DEFAULTS };
    this._scale = { scaleX: 1, scaleY: 1 };
  }
  /** 히트스톱으로 표시 포즈가 붙잡혀 있는지. */
  get holding() {
    return this._capturePending || this._holdLeftMs > 0;
  }
  /** 불리언 플래시만 받는 렌더러용. */
  get whiteFlash() {
    return this.flash > 0;
  }
  /**
   * 타격 연출을 시작한다. 이미 붙잡혀 있으면 남은 시간을 늘리기만 하고
   * 붙잡힌 포즈는 바꾸지 않는다(움직이는 포즈로 갈아타면 튄다).
   * 옵션으로 이번 타격만 지속시간·세기를 덮을 수 있다.
   */
  triggerHit({ flashMs = this.flashMs, hitstopMs = this.hitstopMs, squash = this.squashAmount } = {}) {
    Juice.nonNegative(flashMs, "flashMs");
    Juice.nonNegative(hitstopMs, "hitstopMs");
    Juice.finite(squash, "squash");
    if (flashMs > 0) {
      this._flashTotalMs = flashMs;
      this._flashLeftMs = flashMs;
      this.flash = 1;
    }
    if (hitstopMs > 0) {
      if (!this.holding) {
        this._capturePending = true;
      }
      this._holdLeftMs = Math.max(this._holdLeftMs, hitstopMs);
      this._blendLeftMs = 0;
    }
    if (squash !== 0) {
      this.triggerSquash(squash);
    }
    return this;
  }
  /**
   * 스쿼시만 준다(착지·점프·반동). 타격이 아닌 충격에 triggerHit을
   * flashMs·hitstopMs 0으로 우회 호출하지 않게 분리한 진입점이다.
   * amount>0이면 납작하게 눌리고 스프링이 되돌리며 출렁인다.
   * 히트스톱 중에는 update가 스프링을 멈추므로 풀린 뒤에야 보인다.
   */
  triggerSquash(amount = this.squashAmount) {
    Juice.finite(amount, "amount");
    this._squashSpring.impulse(amount * 14);
    return this;
  }
  /** 예측 타격이 롤백으로 취소될 때. 붙잡힘·플래시·스쿼시를 즉시 걷는다. */
  cancelHit() {
    this._capturePending = false;
    this._holdLeftMs = 0;
    this._blendLeftMs = 0;
    this._flashLeftMs = 0;
    this.flash = 0;
    this._squashSpring.snap(0);
    return this;
  }
  /** 이동 속도(게임 단위/s)를 기울기 목표로 준다. tilt 옵션이 0이면 무시된다. */
  setVelocity(vx) {
    if (this.tiltAmount > 0) {
      this._tiltSpring.setTarget(
        Juice.tiltForVelocity(vx, { maxTilt: this.tiltAmount, speedForMax: this.tiltSpeedForMax })
      );
    }
    return this;
  }
  /**
   * dtMs만큼 연출을 전진시키고 표시 포즈를 out에 쓴다.
   * pose는 게임이 보간한 현재 포즈이며 바꾸지 않는다.
   */
  update(dtMs, pose, out = {}) {
    Juice.nonNegative(dtMs, "dtMs");
    const CURRENT = Juice.readPose(pose, this._pose);
    if (this._capturePending) {
      Object.assign(this._held, CURRENT);
      this._capturePending = false;
    }
    if (this._flashLeftMs > 0) {
      this._flashLeftMs = Math.max(0, this._flashLeftMs - dtMs);
      this.flash = this._flashTotalMs > 0 ? this._flashLeftMs / this._flashTotalMs : 0;
    }
    let base = CURRENT;
    if (this._holdLeftMs > 0) {
      this._holdLeftMs -= dtMs;
      base = this._held;
      if (this._holdLeftMs <= 0) {
        this._holdLeftMs = 0;
        Object.assign(this._blendFrom, this._held);
        this._blendLeftMs = this.blendMs;
      }
    } else if (this._blendLeftMs > 0) {
      this._blendLeftMs = Math.max(0, this._blendLeftMs - dtMs);
      const T = this.blendMs > 0 ? 1 - this._blendLeftMs / this.blendMs : 1;
      const K = EASINGS.easeInOutCubic(T);
      for (const FIELD of POSE_FIELDS) {
        out[FIELD] = this._blendFrom[FIELD] + (CURRENT[FIELD] - this._blendFrom[FIELD]) * K;
      }
      base = null;
    }
    if (base) {
      for (const FIELD of POSE_FIELDS) {
        out[FIELD] = base[FIELD];
      }
    }
    if (!this.holding) {
      this._timeMs += dtMs;
      this._squashSpring.update(dtMs);
      this._tiltSpring.update(dtMs);
    }
    const SQUASH = Juice.squashScaleInto(this._squashSpring.value, this._scale);
    out.scaleX *= SQUASH.scaleX;
    out.scaleY *= SQUASH.scaleY;
    if (this.breathing !== 0 && !this.holding) {
      const BREATH = Juice.breathingScaleInto(
        this._timeMs,
        { rateHz: this.breathingRateHz, amount: this.breathing },
        this._scale
      );
      out.scaleX *= BREATH.scaleX;
      out.scaleY *= BREATH.scaleY;
    }
    out.rotation += this._tiltSpring.value;
    out.flash = this.flash;
    return out;
  }
};
function createJuiceHitAdapter(...args) {
  return new JuiceHitAdapter().open(...args);
}
var JuiceHitAdapter = class {
  #actorFor;
  #onHit;
  open({ actorFor, onHit = null } = {}) {
    this.#actorFor = actorFor;
    this.#onHit = onHit;
    if (typeof this.#actorFor !== "function") {
      throw new TypeError("actorFor must be a function");
    }
    return {
      reversible: true,
      start: this.#start,
      stop: this.#stop
    };
  }
  #start = (event) => {
    const ACTOR = (0, this.#actorFor)(event.entityId, event);
    if (!ACTOR) {
      return null;
    }
    const PAYLOAD = event.payload ?? {};
    ACTOR.triggerHit({
      flashMs: PAYLOAD.flashMs,
      hitstopMs: PAYLOAD.hitstopMs,
      squash: PAYLOAD.squash
    });
    (0, this.#onHit)?.(event, ACTOR);
    return ACTOR;
  };
  #stop = (actor) => {
    actor?.cancelHit();
  };
};
export {
  EASINGS,
  JuiceActor,
  Spring,
  BREATHING_SCALE_INTO as breathingScaleInto,
  createJuiceHitAdapter,
  EASE as ease,
  SQUASH_SCALE_INTO as squashScaleInto,
  TILT_FOR_VELOCITY as tiltForVelocity
};
