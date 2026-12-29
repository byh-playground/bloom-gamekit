class MeterRules {
    static nonNegative(value) {
        if (!Number.isFinite(value) || value < 0) {
            throw new RangeError('Expected a non-negative finite number');
        }
    }

    static capacity(max) {
        if (!Number.isFinite(max) || max <= 0) {
            throw new RangeError('Expected a positive finite capacity');
        }
    }

    // 호출자가 넘긴 초 단위 시계에서 한 스텝이 경계를 걸치면 그 이후 부분만 계산한다.
    static activeTime(elapsed, dt, delayMs) {
        return Math.min(dt, Math.max(0, elapsed + dt - delayMs / 1000));
    }
}

/** 행동 시작 때 지불하는 자원. 소모 실패는 회복 시계를 다시 시작하지 않는다. */
export class RechargingPool {
    #rules;
    #value;
    #elapsed = 0;

    constructor({ max, rate, delayMs, boostAfterMs = delayMs, boostMultiplier = 1, tolerance = 0 }) {
        MeterRules.capacity(max);
        for (const VALUE of [rate, delayMs, boostAfterMs, boostMultiplier, tolerance]) {
            MeterRules.nonNegative(VALUE);
        }
        if (boostAfterMs < delayMs || boostMultiplier < 1 || tolerance >= max) {
            throw new RangeError('Invalid recovery stages or spending tolerance');
        }
        this.#rules = { max, rate, delayMs, boostAfterMs, boostMultiplier, tolerance };
        this.#value = max;
    }

    /** 표시와 예측에서도 같은 단계별 회복량을 사용한다. rate는 초당 회복량이다. */
    static gain({ rate, delayMs, boostAfterMs = delayMs, boostMultiplier = 1 }, elapsed, dt) {
        const BASE = MeterRules.activeTime(elapsed, dt, delayMs);
        const BOOST = MeterRules.activeTime(elapsed, dt, boostAfterMs);
        return rate * (BASE + (boostMultiplier - 1) * BOOST);
    }

    get value() {
        return this.#value;
    }

    get elapsedSeconds() {
        return this.#elapsed;
    }

    tick(dt) {
        MeterRules.nonNegative(dt);
        if (this.#value < this.#rules.max) {
            this.#value = Math.min(this.#rules.max, this.#value + RechargingPool.gain(this.#rules, this.#elapsed, dt));
            this.#elapsed += dt;
        }
    }

    spend(cost) {
        MeterRules.nonNegative(cost);
        if (this.#value + this.#rules.tolerance < cost) {
            return false;
        }
        this.#value = Math.max(0, this.#value - cost);
        this.#elapsed = 0;
        return true;
    }

    /** value와 elapsedSeconds를 함께 복원한다. */
    load(value, elapsedSeconds) {
        MeterRules.nonNegative(value);
        MeterRules.nonNegative(elapsedSeconds);
        if (value > this.#rules.max) {
            throw new RangeError('Resource exceeds capacity');
        }
        this.#value = value;
        this.#elapsed = elapsedSeconds;
    }
}

/** 피격 등으로 쌓이는 수치. 한계 도달과 물리 충격·동작 취소는 각각 별도 판정이다. */
export class BreakGauge {
    #max;
    #delay;
    #decay;
    #reset;
    #value = 0;
    #quiet = 0;
    #broken = false;

    constructor({ max, decayDelayMs, decayRate, resetAfterMs }) {
        MeterRules.capacity(max);
        MeterRules.nonNegative(decayDelayMs);
        MeterRules.nonNegative(decayRate);
        MeterRules.nonNegative(resetAfterMs);
        this.#max = max;
        this.#delay = decayDelayMs / 1000;
        this.#decay = decayRate;
        this.#reset = resetAfterMs / 1000;
    }

    hit(amount, force = false) {
        MeterRules.nonNegative(amount);
        if (this.#broken && !force) {
            return false;
        }
        this.#quiet = 0;
        this.#value += amount;
        this.#broken = force || this.#value >= this.#max;
        if (this.#broken) {
            this.#value = this.#max;
        }
        return this.#broken;
    }

    /** 외부 회복 동작이 진행 중이면 시간만 누적하고 자동 초기화와 감소를 보류한다. */
    tick(dt, recovering = false) {
        MeterRules.nonNegative(dt);
        this.#quiet += dt;
        if (recovering) {
            return;
        }
        if (this.#broken && this.#quiet >= this.#reset) {
            this.#value = 0;
            this.#broken = false;
        } else if (!this.#broken && this.#quiet > this.#delay) {
            this.#value = Math.max(0, this.#value - Math.min(dt, this.#quiet - this.#delay) * this.#decay);
        }
    }

    restored() {
        this.#value = 0;
        this.#broken = false;
        this.#quiet = 0;
    }

    capture() {
        return [this.#value, this.#quiet, this.#broken];
    }

    load(data) {
        const [VALUE, QUIET, BROKEN] = data;
        MeterRules.nonNegative(VALUE);
        MeterRules.nonNegative(QUIET);
        if (VALUE > this.#max || BROKEN !== (VALUE === this.#max)) {
            throw new RangeError('Invalid break state');
        }
        this.#value = VALUE;
        this.#quiet = QUIET;
        this.#broken = BROKEN;
    }

    snapshot() {
        return { value: this.#value, max: this.#max, broken: this.#broken };
    }
}
