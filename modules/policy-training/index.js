/**
 * 한 자리의 정책 입력과 다음 관측을 짝짓습니다. 틱마다 한 건만 보관하며
 * 정책의 구조, 보상의 기준, 학습 자료 저장 위치는 게임이 정합니다.
 */
export class PolicyEpisode {
    #seat;
    #tick;
    #gamma;
    #state = 'ready';
    #step;
    #count = 0;
    #potential = 0;
    #discount = 1;
    #sum = 0;

    /** startTick은 첫 행동을 고르는 관측 틱입니다. gamma는 한 틱의 할인율입니다. */
    constructor({ seat, startTick = 0, gamma }) {
        if (!Number.isSafeInteger(seat) || seat < 0 || !Number.isSafeInteger(startTick) || startTick < 0) {
            throw new RangeError('Expected a nonnegative seat and starting tick');
        }
        if (!Number.isFinite(gamma) || gamma < 0 || gamma > 1) {
            throw new RangeError('Expected a per-tick discount in [0, 1]');
        }
        this.#seat = seat;
        this.#tick = startTick;
        this.#gamma = gamma;
    }

    /** 현재 관측에서 고른 입력을 기록합니다. step의 하위 배열은 복사하지 않습니다. */
    record({ seat, tick, step }) {
        if (this.#state !== 'ready' || seat !== this.#seat || tick !== this.#tick || !Number.isSafeInteger(tick + 1)) {
            throw new Error('Expected the next decision for this seat and tick');
        }
        if (!step || typeof step !== 'object' || Array.isArray(step) || Object.hasOwn(step, 'reward')) {
            throw new TypeError('Expected a policy step without a reward');
        }
        this.#step = step;
        this.#state = 'pending';
    }

    /**
     * 다음 관측에서 받은 보상을 붙여 한 건을 반환합니다.
     * 게임이 끝난 순간만 terminal을 true로 전달합니다. 이때 다음 잠재값은 0입니다.
     */
    advance({ seat, tick, reward, terminal, potential = 0 }) {
        if (this.#state !== 'pending' || seat !== this.#seat || tick !== this.#tick + 1) {
            throw new Error('Expected a result for this seat at the next tick');
        }
        if (typeof terminal !== 'boolean' || !Number.isFinite(reward) || !Number.isFinite(potential)) {
            throw new TypeError('Expected an explicit terminal flag and finite reward and potential');
        }
        const NEXT = terminal ? 0 : potential;
        const SHAPED = reward + this.#gamma * NEXT - this.#potential;
        const SUM = this.#sum + this.#discount * SHAPED;
        if (!Number.isFinite(SHAPED) || !Number.isFinite(SUM)) {
            throw new RangeError('Episode return overflow');
        }
        const ROW = { ...this.#step, reward: SHAPED };
        this.#sum = SUM;
        this.#discount *= this.#gamma;
        this.#potential = NEXT;
        this.#step = undefined;
        this.#count++;
        this.#tick = tick;
        this.#state = terminal ? 'terminal' : 'ready';
        return ROW;
    }

    /**
     * 실제 종료에는 0, 수집 중단에는 마지막 관측에서 추정한 가치를 받습니다.
     * discountedReturn은 보정한 보상과 마지막 가치의 할인 합입니다.
     */
    finish({ tick, bootstrap }) {
        if (this.#count === 0 || tick !== this.#tick || !['ready', 'terminal'].includes(this.#state)) {
            throw new Error('Expected a completed transition at the final tick');
        }
        const TERMINAL = this.#state === 'terminal';
        if (!Number.isFinite(bootstrap) || (TERMINAL && bootstrap !== 0)) {
            throw new RangeError('Expected a finite bootstrap, zero at termination');
        }
        const TOTAL = this.#sum + this.#discount * bootstrap;
        if (!Number.isFinite(TOTAL)) {
            throw new RangeError('Episode return overflow');
        }
        this.#state = 'closed';
        return {
            seat: this.#seat,
            count: this.#count,
            gamma: this.#gamma,
            terminal: TERMINAL,
            bootstrap,
            discountedReturn: TOTAL,
        };
    }
}
