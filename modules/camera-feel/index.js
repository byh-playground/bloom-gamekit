// CameraFeel: 표현 전용 카메라 연출 수치 모듈 (trauma 쉐이크·줌 펀치·룩어헤드/데드존).
//
// 경계 (재사용 전제, Phase 4 구조 결정):
// - CameraViewport의 상태(중심·zoom·rotation·bounds)를 소유하지 않는다.
//   이 모듈은 숫자 입력만 만들어 넘긴다: 표시 오프셋(shakeX·shakeY·rotation·
//   zoomScale)과 follow 목표점. 실제 추적·줌 제한·bounds는 게임과
//   CameraViewport 몫이다.
// - 쉐이크 파형은 시드 + 누적 표현 시간만으로 만드는 결정론 value-noise다.
//   Math.random도, 시뮬레이션 RNG도 건드리지 않는다. 같은 시드·같은 시간
//   입력이면 같은 파형이 나와 테스트와 리플레이 검수가 가능하다.
// - 기본 합성은 표시 전용(최종 합성행)이다. CameraViewport.setShake에 넣으면
//   입력 역변환(screenToPlaneInto)까지 흔들려 탭 판정이 움직인다. 기본값은
//   흔들림을 화면에만 얹고 탭 판정은 흔들리지 않은 좌표로 유지한다.
//   보이는 위치 그대로 탭이 맞아야 하는 게임만 applyShakeToViewport로
//   setShake행(x·y만)을 명시적으로 고른다.
// - 시계를 소유하지 않는다. 호출자가 프레임 경과 시간(dtMs)을 넘긴다.

class CameraFeelRules {
    static finite(n, name) {
        if (!Number.isFinite(n)) {
            throw new TypeError(`${name} must be finite`);
        }
        return n;
    }

    static nonNegative(n, name) {
        CameraFeelRules.finite(n, name);
        if (n < 0) {
            throw new RangeError(`${name} must be non-negative`);
        }
        return n;
    }

    static clamp(n, lo, hi) {
        return Math.min(hi, Math.max(lo, n));
    }

    // 결정론 해시: (seed, channel, lattice) -> [-1, 1). 정수 연산만 써서
    // 플랫폼·프레임 분할과 무관하게 같은 값을 낸다.
    static hashNoise(seed, channel, lattice) {
        let h = (seed | 0) ^ Math.imul(channel + 1, 0x9e3779b1) ^ Math.imul(lattice | 0, 0x85ebca6b);
        h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
        h ^= h >>> 16;
        return (h >>> 0) / 2147483648 - 1;
    }

    // 1D value-noise: 격자 값을 smoothstep으로 잇는다. 두 옥타브를 섞어
    // 한 주파수의 규칙적인 진동으로 보이지 않게 한다. 출력은 [-1, 1] 근처다.
    static noise1d(seed, channel, t) {
        const SAMPLE = (x) => {
            const LATTICE = Math.floor(x);
            const FRAC = x - LATTICE;
            const SMOOTH = FRAC * FRAC * (3 - 2 * FRAC);
            const A = CameraFeelRules.hashNoise(seed, channel, LATTICE);
            const B = CameraFeelRules.hashNoise(seed, channel, LATTICE + 1);
            return A + (B - A) * SMOOTH;
        };
        return (SAMPLE(t) + 0.5 * SAMPLE(t * 2.13 + 17.31)) / 1.5;
    }

    /**
     * 대안 경로(setShake행): 흔들림 x·y만 CameraViewport.setShake에 넣는다.
     * 보이는 위치와 탭 판정이 함께 움직이는 WYSIWYG가 필요한 게임용이다.
     * rotation·zoomScale은 setShake로 표현할 수 없어 게임이 자기 rotation·zoom에
     * 더해야 하며, 그 경우 입력 역변환에도 함께 들어간다.
     */
    static applyShakeToViewport(viewport, feelOut) {
        if (typeof viewport?.setShake !== 'function') {
            throw new TypeError('viewport.setShake required');
        }
        viewport.setShake(
            CameraFeelRules.finite(feelOut?.shakeX, 'feelOut.shakeX'),
            CameraFeelRules.finite(feelOut?.shakeY, 'feelOut.shakeY'),
        );
        return viewport;
    }
}
const APPLY_SHAKE_TO_VIEWPORT = CameraFeelRules.applyShakeToViewport;
export { APPLY_SHAKE_TO_VIEWPORT as applyShakeToViewport };

const IDENTITY_TRANSFORM = Object.freeze([1, 0, 0, 1, 0, 0]);

/**
 * 카메라 연출 상태 하나. 게임이 카메라와 함께 소유한다(중앙 레지스트리 없음).
 *
 * 매 프레임:
 *   const feel = cameraFeel.update(dtMs, scratch);
 *   // 기본(표시 전용): viewport 변환 뒤에 오프셋을 합성한다. 탭 판정 불변.
 *   const m = cameraFeel.displayTransformInto(viewport.transformInto(base), out, {
 *       centerX: viewport.width / 2, centerY: viewport.height / 2,
 *       pixelRatio: viewport.backingWidth / viewport.width,
 *   });
 *   context.setTransform(...m);
 *   // 추적: 목표점만 만들어 CameraViewport.follow에 넘긴다.
 *   const target = cameraFeel.followTargetInto({ cameraX, cameraY, targetX, targetY, velocityX, velocityY }, t);
 *   viewport.follow(target.x, target.y, dtMs, 120);
 */
export class CameraFeel {
    constructor({
        seed = 1,
        maxOffsetX = 18,
        maxOffsetY = 14,
        maxRotation = 0.035,
        frequencyHz = 24,
        decayPerSecond = 1.4,
        traumaExponent = 2,
        enabled = true,
        motionScale = 1,
        lookaheadMs = 220,
        maxLookahead = 120,
        deadzoneX = 48,
        deadzoneY = 32,
        punchStiffness = 260,
        punchDamping = 16,
    } = {}) {
        this.seed = CameraFeelRules.finite(seed, 'seed') | 0;
        this.maxOffsetX = CameraFeelRules.nonNegative(maxOffsetX, 'maxOffsetX');
        this.maxOffsetY = CameraFeelRules.nonNegative(maxOffsetY, 'maxOffsetY');
        this.maxRotation = CameraFeelRules.nonNegative(maxRotation, 'maxRotation');
        this.frequencyHz = CameraFeelRules.nonNegative(frequencyHz, 'frequencyHz');
        this.decayPerSecond = CameraFeelRules.nonNegative(decayPerSecond, 'decayPerSecond');
        if (!(traumaExponent > 0)) {
            throw new RangeError('traumaExponent must be positive');
        }
        this.traumaExponent = traumaExponent;
        this.lookaheadMs = CameraFeelRules.nonNegative(lookaheadMs, 'lookaheadMs');
        this.maxLookahead = CameraFeelRules.nonNegative(maxLookahead, 'maxLookahead');
        this.deadzoneX = CameraFeelRules.nonNegative(deadzoneX, 'deadzoneX');
        this.deadzoneY = CameraFeelRules.nonNegative(deadzoneY, 'deadzoneY');
        this.punchStiffness = CameraFeelRules.nonNegative(punchStiffness, 'punchStiffness');
        this.punchDamping = CameraFeelRules.nonNegative(punchDamping, 'punchDamping');
        this.enabled = enabled !== false;
        this.motionScale = CameraFeelRules.clamp(CameraFeelRules.finite(motionScale, 'motionScale'), 0, 1);
        this.trauma = 0;
        this._timeMs = 0;
        this._punchValue = 0;
        this._punchVelocity = 0;
        this._out = { shakeX: 0, shakeY: 0, rotation: 0, zoomScale: 1, trauma: 0 };
    }
    /** 흔들림이 실제로 화면에 나가는지 (꺼짐·모션 0이면 항등 출력). */
    get active() {
        return this.enabled && this.motionScale > 0;
    }
    /**
     * trauma를 더한다(0..1로 캡). 진폭은 trauma^traumaExponent라 작은 타격은
     * 약하게, 큰 타격만 강하게 흔들린다. 꺼진 상태에서는 쌓지 않는다
     * (다시 켤 때 갑자기 흔들리지 않게).
     */
    addTrauma(amount) {
        CameraFeelRules.finite(amount, 'amount');
        if (this.active) {
            this.trauma = CameraFeelRules.clamp(this.trauma + amount, 0, 1);
        }
        return this.trauma;
    }
    /**
     * 줌 펀치: 표시 배율만 잠깐 키웠다 스프링으로 되돌린다.
     * 실제 zoom 상태와 bounds/줌 제한은 게임 소유이며 건드리지 않는다.
     * amount>0이면 확대 펀치, amount<0이면 축소 펀치(bounds 밖이 보일 수 있어
     * zoomScale은 0.85 아래로 내려가지 않는다).
     */
    punch(amount = 0.06) {
        CameraFeelRules.finite(amount, 'amount');
        if (this.active) {
            // 임펄스 속도로 줘서 목표(0)로 돌아오며 살짝 출렁인다.
            this._punchVelocity += amount * Math.sqrt(Math.max(1, this.punchStiffness));
        }
        return this;
    }
    /**
     * 흔들림 끄기 스위치. 모션 민감 사용자·쇼케이스 시연용이다.
     * 끄면 trauma·펀치를 즉시 걷어 항등 출력으로 만든다.
     * prefers-reduced-motion 같은 플랫폼 신호는 게임이 읽어 넘긴다
     * (이 모듈은 DOM을 모른다).
     */
    setEnabled(enabled) {
        this.enabled = enabled !== false;
        if (!this.enabled) {
            this.reset();
        }
        return this;
    }
    /** 사용자 설정용 흔들림 세기 0..1. 0이면 끈 것과 같은 항등 출력이다. */
    setMotionScale(scale) {
        this.motionScale = CameraFeelRules.clamp(CameraFeelRules.finite(scale, 'motionScale'), 0, 1);
        if (this.motionScale === 0) {
            this.reset();
        }
        return this;
    }
    /** trauma·펀치·표현 시간을 초기화한다(장면 전환·텔레포트용). */
    reset() {
        this.trauma = 0;
        this._punchValue = 0;
        this._punchVelocity = 0;
        this._out.shakeX = 0;
        this._out.shakeY = 0;
        this._out.rotation = 0;
        this._out.zoomScale = 1;
        this._out.trauma = 0;
        return this;
    }
    /**
     * dtMs만큼 연출을 전진시키고 표시 오프셋을 out에 쓴다.
     * out: { shakeX, shakeY }(CSS px), rotation(rad), zoomScale(배율), trauma(0..1).
     * 꺼졌거나 motionScale이 0이면 항등값(0, 0, 0, 1)을 쓴다.
     */
    update(dtMs, out = {}) {
        CameraFeelRules.nonNegative(dtMs, 'dtMs');
        if (!this.active) {
            out.shakeX = 0;
            out.shakeY = 0;
            out.rotation = 0;
            out.zoomScale = 1;
            out.trauma = 0;
            this._out = out === this._out ? out : Object.assign(this._out, out);
            return out;
        }
        this._timeMs += dtMs;
        // trauma는 선형 감쇠한다. 프레임 분할과 무관하게 같은 시간에 같은 값이다.
        this.trauma = Math.max(0, this.trauma - (this.decayPerSecond * dtMs) / 1000);
        // 줌 펀치 스프링: 큰 dt는 잘게 쪼개 안정성을 지킨다.
        let remaining = dtMs / 1000;
        while (remaining > 0) {
            const STEP = Math.min(remaining, 1 / 240);
            const ACCEL = -this.punchStiffness * this._punchValue - this.punchDamping * this._punchVelocity;
            this._punchVelocity += ACCEL * STEP;
            this._punchValue += this._punchVelocity * STEP;
            remaining -= STEP;
        }
        if (Math.abs(this._punchValue) < 1e-5 && Math.abs(this._punchVelocity) < 1e-4) {
            this._punchValue = 0;
            this._punchVelocity = 0;
        }
        const AMPLITUDE = Math.pow(this.trauma, this.traumaExponent) * this.motionScale;
        const T = (this._timeMs / 1000) * this.frequencyHz;
        out.shakeX = CameraFeelRules.noise1d(this.seed, 0, T) * this.maxOffsetX * AMPLITUDE;
        out.shakeY = CameraFeelRules.noise1d(this.seed, 1, T) * this.maxOffsetY * AMPLITUDE;
        out.rotation = CameraFeelRules.noise1d(this.seed, 2, T) * this.maxRotation * AMPLITUDE;
        out.zoomScale = CameraFeelRules.clamp(1 + this._punchValue * this.motionScale, 0.85, 1.3);
        out.trauma = this.trauma;
        if (out !== this._out) {
            Object.assign(this._out, out);
        }
        return out;
    }
    /**
     * 추적 목표점을 out에 쓴다. 추적 자체(반감기 보간)는 CameraViewport.follow
     * 몫이라 여기서 다시 구현하지 않는다. 무상태 계산이라 호출 순서와 무관하다.
     *
     * - 룩어헤드: 목표를 속도 방향으로 lookaheadMs만큼 앞당기되 maxLookahead로 캡.
     *   속도는 평면 단위/초다. lookahead·deadzone 단위도 평면 단위라
     *   미터 단위 게임은 작은 값으로 조정한다.
     * - 데드존: 앞당긴 목표가 카메라 중심 기준 데드존 안이면 중심을 그대로
     *   돌려줘 카메라가 움직이지 않는다. 밖이면 데드존 경계까지만 당긴 점을
     *   돌려줘 최소한만 움직인다.
     */
    followTargetInto({ cameraX, cameraY, targetX, targetY, velocityX = 0, velocityY = 0 } = {}, out = {}) {
        CameraFeelRules.finite(cameraX, 'cameraX');
        CameraFeelRules.finite(cameraY, 'cameraY');
        CameraFeelRules.finite(targetX, 'targetX');
        CameraFeelRules.finite(targetY, 'targetY');
        CameraFeelRules.finite(velocityX, 'velocityX');
        CameraFeelRules.finite(velocityY, 'velocityY');
        let aimX = targetX + (velocityX * this.lookaheadMs) / 1000;
        let aimY = targetY + (velocityY * this.lookaheadMs) / 1000;
        const LEAD_X = aimX - targetX;
        const LEAD_Y = aimY - targetY;
        const LEAD_LENGTH = Math.hypot(LEAD_X, LEAD_Y);
        if (LEAD_LENGTH > this.maxLookahead && LEAD_LENGTH > 0) {
            const SCALE = this.maxLookahead / LEAD_LENGTH;
            aimX = targetX + LEAD_X * SCALE;
            aimY = targetY + LEAD_Y * SCALE;
        }
        const DX = aimX - cameraX;
        const DY = aimY - cameraY;
        out.x = cameraX + (Math.abs(DX) <= this.deadzoneX ? 0 : DX - Math.sign(DX) * this.deadzoneX);
        out.y = cameraY + (Math.abs(DY) <= this.deadzoneY ? 0 : DY - Math.sign(DY) * this.deadzoneY);
        return out;
    }
    /**
     * 표시 전용 합성(기본 경로): CameraViewport.transformInto가 만든 기본
     * 변환(base, Canvas setTransform 순서 6개) 뒤에 화면 중심 기준
     * 흔들림·회전·줌 배율을 얹은 변환을 out에 쓴다.
     * viewport의 shake는 0으로 두므로 입력 역변환은 흔들리지 않는다.
     * centerX·centerY는 CSS px, pixelRatio는 backing/CSS 비율
     * (viewport.backingWidth / viewport.width)이다.
     * 마지막 update 출력을 쓰며, feelOut을 넘기면 그 값을 쓴다.
     */
    displayTransformInto(base, out = new Array(6), { centerX = 0, centerY = 0, pixelRatio = 1, feelOut = null } = {}) {
        if (!base || base.length < 6) {
            throw new TypeError('base transform must have 6 numbers');
        }
        CameraFeelRules.finite(centerX, 'centerX');
        CameraFeelRules.finite(centerY, 'centerY');
        if (!(pixelRatio > 0) || !Number.isFinite(pixelRatio)) {
            throw new RangeError('pixelRatio must be positive');
        }
        const FEEL = feelOut ?? this._out;
        const COS = Math.cos(FEEL.rotation) * FEEL.zoomScale;
        const SIN = Math.sin(FEEL.rotation) * FEEL.zoomScale;
        // 화면 공간 변환 S = T(center+shake) · R(rotation)·zoomScale · T(-center)
        // (CSS px 기준, backing으로 pixelRatio만큼 확대). 최종 = S · base.
        const CX = (centerX + FEEL.shakeX) * pixelRatio;
        const CY = (centerY + FEEL.shakeY) * pixelRatio;
        const OX = centerX * pixelRatio;
        const OY = centerY * pixelRatio;
        const SA = COS;
        const SB = SIN;
        const SC = -SIN;
        const SD = COS;
        const SE = CX - (SA * OX + SC * OY);
        const SF = CY - (SB * OX + SD * OY);
        out[0] = SA * base[0] + SC * base[1];
        out[1] = SB * base[0] + SD * base[1];
        out[2] = SA * base[2] + SC * base[3];
        out[3] = SB * base[2] + SD * base[3];
        out[4] = SA * base[4] + SC * base[5] + SE;
        out[5] = SB * base[4] + SD * base[5] + SF;
        return out;
    }
    /**
     * 화면 픽셀 공간 장면용 표시 전용 합성: particles·blob-shadow가 받는
     * mat3 뷰(화면 px → 클립)에 흔들림·회전·줌 배율을 얹어 out에 쓴다.
     * 장면 본체에 displayTransformInto를 적용했다면 파티클·그림자도 같은
     * 오프셋을 받아야 화면이 한 몸으로 움직인다. 이 합성을 게임마다
     * 손으로 풀면 회전이 빠지거나 부호가 갈라지므로 표준 형태를 여기 둔다.
     * width·height는 backing px, pixelRatio는 backing/CSS 비율이다.
     * 월드 좌표 장면은 게임이 자기 뷰 행렬에 같은 순서(표시 오프셋을
     * 화면 공간에서 마지막에)로 합성한다.
     */
    displayScreenViewInto(width, height, out = new Float32Array(9), { pixelRatio = 1, feelOut = null } = {}) {
        if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
            throw new RangeError('width and height must be positive');
        }
        if (!out || out.length < 9) {
            throw new TypeError('out must hold 9 numbers');
        }
        // S: backing px 공간의 표시 오프셋(affine 6개). 최종 뷰 = C · S,
        // C는 px → 클립 변환 [2/w, 0, -1; 0, -2/h, 1]이다.
        const S = this.displayTransformInto(IDENTITY_TRANSFORM, (this._screenScratch ??= new Array(6)), {
            centerX: width / pixelRatio / 2,
            centerY: height / pixelRatio / 2,
            pixelRatio,
            feelOut,
        });
        out[0] = (2 / width) * S[0];
        out[1] = (-2 / height) * S[1];
        out[2] = 0;
        out[3] = (2 / width) * S[2];
        out[4] = (-2 / height) * S[3];
        out[5] = 0;
        out[6] = (2 / width) * S[4] - 1;
        out[7] = (-2 / height) * S[5] + 1;
        out[8] = 1;
        return out;
    }
}
