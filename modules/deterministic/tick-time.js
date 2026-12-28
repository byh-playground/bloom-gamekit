class TickTimeRules {
    static positiveMs(ms, name) {
        if (!Number.isSafeInteger(ms) || ms <= 0) {
            throw new RangeError(`${name} must be a positive integer ms`);
        }
        return ms;
    }

    static nonNegativeMs(ms, name) {
        if (!Number.isSafeInteger(ms) || ms < 0) {
            throw new RangeError(`${name} must be a non-negative integer ms`);
        }
        return ms;
    }

    static counter(value, name) {
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new RangeError(`${name} must be a non-negative safe integer`);
        }
        return value;
    }
}

/**
 * ms로 적은 시간 값을 고정 틱에 반영하는 공통 도우미(DEV-035).
 *
 * 틱 수는 `tickTime({ tickRate })` 한 곳에서만 받습니다. 누적값은 게임 상태에 넣는 평범한 정수이며
 * 단위는 "ms × tickRate"입니다. 한 틱은 이 단위로 늘 1000이라 1000/tickRate가 정수가 아니어도 정수로만 셉니다.
 * 모든 메서드는 순수 함수이고 할당하지 않습니다. 누적값은 스냅샷·롤백·상태 해시에 그대로 포함하세요.
 */
const STEP = 1000;

/**
 * @param {{ tickRate: number }} options 시뮬레이션 초당 틱 수. simloop `clockRates()` 결과를 그대로 넘겨도 됩니다.
 */
export function tickTime(...args) {
    return new TickTime().open(...args);
}
class TickTime {
    #tickRate;
    open({ tickRate } = {}) {
        this.#tickRate = tickRate;

        if (!Number.isSafeInteger(this.#tickRate) || this.#tickRate <= 0) {
            throw new RangeError('tickRate must be a positive integer');
        }

        return Object.freeze({
            tickRate: this.#tickRate,
            /** 한 틱의 ms(1000 / tickRate, 소수 가능). 표시·보간 전용이며 시뮬레이션 판정에 쓰지 않습니다. */
            stepMs: STEP / this.#tickRate,
            /**
             * 주기 누적값을 한 틱 진행하고 새 누적값을 돌려줍니다. 이번 틱에 주기가 n번 들어가면 `fn(arg)`를 n번 부릅니다.
             * 처음 누적값은 0이고, 0에서 시작하면 첫 실행은 periodMs가 지난 첫 틱입니다.
             */
            every: this.#everyAction,
            /** `every`와 같은 누적값을 돌려주되 이번 틱에 여러 번 들어가도 `fn(arg)`는 한 번만 부릅니다(최신 상태만 필요한 갱신). */
            everyOnce: this.#everyOnce,
            /** 이번 틱에 주기가 몇 번 들어가는지. 같은 틱의 `every(acc, periodMs)`보다 먼저 부릅니다. */
            fires: this.#fires,
            /**
             * 조건이 맞을 때만 쓰는 쿨다운(게이지)을 한 틱 채웁니다. `charged`면 쓸 수 있고, 쓰면 `spend`가 주기만큼 빼며
             * **넘친 시간은 다음 쿨다운으로 이월**합니다. 틱 경계 때문에 쿨다운이 늘 올림되는 것(650ms가 700ms가 되는 것)을 막아
             * 평균 주기가 periodMs로 유지됩니다. 오래 기다려도 쌓이는 이월은 한 틱 미만으로 제한됩니다(몰아서 쓰는 일이 없음).
             * 처음 값은 0이고, 0에서 시작하면 periodMs가 지난 첫 틱에 `charged`가 됩니다.
             */
            charge: this.#charge,
            /** `charge`한 값이 한 주기 이상인지(쓸 수 있는지). */
            charged: this.#charged,
            /** 한 주기를 쓰고 남은 값(이월)을 돌려줍니다. 아직 `charged`가 아니면 RangeError입니다. */
            spend: this.#spend,
            /** 지속·지연·쿨다운을 시작한 "남은 시간" 값. 0ms는 이미 끝난 값(0)입니다. */
            start: this.#start,
            /**
             * 남은 시간을 한 틱 줄입니다(0에서 멈춤). 이번 틱에 0이 되면 `fn(arg)`를 한 번 부릅니다.
             * 끝난 값(0)은 그대로 0이라 매 틱 불러도 됩니다. 넘친 부분은 버립니다(반복 주기는 `every`).
             */
            advance: this.#advance,
            /** 끝났거나 시작하지 않은 값인지(쿨다운이면 "다시 쓸 수 있음"). */
            done: this.#done,
            /** 남은 ms(소수 가능). 표시 전용. */
            remainingMs: this.#remainingMs,
            /** 시작한 길이 `totalMs` 중 지난 ms(소수 가능, 0~totalMs). 표시 전용. */
            elapsedMs: this.#elapsedMs,
            /**
             * ms를 덮는 최소 틱 개수(올림). 틱 개수를 요구하는 외부 API·프로토콜 경계에서 한 번만 씁니다.
             * 0번 틱(시각 0)부터 세면 ms 시각을 지난 첫 틱 번호와 같습니다.
             */
            ceilTicks: this.#ceilTicks,
            /** 틱 번호의 경과 ms(소수 가능). 표시 전용. */
            tickToMs: this.#tickToMs,
        });
    }
    #units(ms, name) {
        const VALUE = ms * this.#tickRate;
        if (!Number.isSafeInteger(VALUE)) {
            throw new RangeError(`${name} × tickRate exceeds the safe integer range`);
        }
        return VALUE;
    }
    #period(ms) {
        return this.#units(TickTimeRules.positiveMs(ms, 'periodMs'), 'periodMs');
    }
    #every(acc, periodMs, fn, arg, once) {
        const LIMIT = this.#period(periodMs);
        const SUM = TickTimeRules.counter(acc, 'accumulator') + STEP;
        if (SUM < LIMIT) {
            return SUM;
        }
        const COUNT = Math.floor(SUM / LIMIT);
        const CALLS = fn ? (once ? 1 : COUNT) : 0;
        for (let i = 0; i < CALLS; i++) {
            fn(arg);
        }
        // 0으로 지우지 않고 나머지를 남깁니다. 결과는 늘 [0, periodMs × tickRate)라 커지지 않습니다.
        return SUM - COUNT * LIMIT;
    }
    #everyAction = (acc, periodMs, fn, arg) => this.#every(acc, periodMs, fn, arg, false);
    #everyOnce = (acc, periodMs, fn, arg) => this.#every(acc, periodMs, fn, arg, true);
    #fires = (acc, periodMs) => Math.floor((TickTimeRules.counter(acc, 'accumulator') + STEP) / this.#period(periodMs));
    #charge = (acc, periodMs) =>
        Math.min(TickTimeRules.counter(acc, 'accumulator') + STEP, this.#period(periodMs) + STEP - 1);
    #charged = (acc, periodMs) => TickTimeRules.counter(acc, 'accumulator') >= this.#period(periodMs);
    #spend = (acc, periodMs) => {
        const LIMIT = this.#period(periodMs);
        if (TickTimeRules.counter(acc, 'accumulator') < LIMIT) {
            throw new RangeError('accumulator is not charged');
        }
        return acc - LIMIT;
    };
    #start = (ms) => this.#units(TickTimeRules.nonNegativeMs(ms, 'ms'), 'ms');
    #advance = (remaining, fn, arg) => {
        if (TickTimeRules.counter(remaining, 'remaining') === 0) {
            return 0;
        }
        if (remaining > STEP) {
            return remaining - STEP;
        }
        if (fn) {
            fn(arg);
        }
        return 0;
    };
    #done = (remaining) => TickTimeRules.counter(remaining, 'remaining') === 0;
    #remainingMs = (remaining) => TickTimeRules.counter(remaining, 'remaining') / this.#tickRate;
    #elapsedMs = (remaining, totalMs) =>
        Math.max(
            0,
            TickTimeRules.nonNegativeMs(totalMs, 'totalMs') -
                TickTimeRules.counter(remaining, 'remaining') / this.#tickRate,
        );
    #ceilTicks = (ms) => {
        const VALUE = this.#units(TickTimeRules.nonNegativeMs(ms, 'ms'), 'ms');
        // 나머지(%)는 정수에서 정확하므로 큰 값에서도 부동소수 나눗셈 반올림을 타지 않습니다.
        const REST = VALUE % STEP;
        return (VALUE - REST) / STEP + (REST === 0 ? 0 : 1);
    };
    #tickToMs = (tick) => (TickTimeRules.counter(tick, 'tick') * STEP) / this.#tickRate;
}
