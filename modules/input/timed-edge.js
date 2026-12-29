/** 한 번만 소비하는 최신 입력. 게임이 주는 시계만 읽고 직접 명령을 실행하지 않는다. */
export class TimedEdgeBuffer {
    #pending = null;
    #window;
    #followUp;
    #copy;

    /**
     * 설정은 ms, 시뮬레이션 시계와 command.age는 초. 복사 함수는 유효하지 않은 명령에 null을 반환한다.
     * @param {{windowMs:number, followUpMs?:number, copy?:(command:object)=>object|null}} options
     */
    constructor({ windowMs, followUpMs = windowMs, copy = (command) => structuredClone(command) }) {
        if (!Number.isFinite(windowMs) || windowMs <= 0 || !Number.isFinite(followUpMs) || followUpMs < windowMs) {
            throw new RangeError('Expected 0 < windowMs <= followUpMs');
        }
        if (typeof copy !== 'function') {
            throw new TypeError('Expected a command copy function');
        }
        this.#window = windowMs / 1000;
        this.#followUp = followUpMs / 1000;
        this.#copy = copy;
    }

    /** 새 입력이 이미 만료됐다면 이전 입력도 지운다. 잘못된 입력은 무시한다. */
    put(command, nowSeconds) {
        if (!command || typeof command !== 'object') {
            return;
        }
        const AGE = command.age ?? 0;
        if (!Number.isFinite(AGE) || AGE < 0 || !Number.isFinite(nowSeconds)) {
            return;
        }
        const COPY = this.#copy(command);
        if (COPY) {
            this.#pending = AGE < this.#window ? { command: COPY, at: nowSeconds - AGE } : null;
        }
    }

    #isExpired(nowSeconds) {
        const EDGE = this.#pending;
        return EDGE !== null && nowSeconds - EDGE.at >= (EDGE.followUp ? this.#followUp : this.#window);
    }

    /** 연계 허용은 기한만 바꾼다. 이미 만료된 입력을 되살리거나 입력 시각을 갱신하지 않는다. */
    holdForChain(nowSeconds) {
        if (this.#pending && !this.#isExpired(nowSeconds)) {
            this.#pending.followUp = true;
        }
    }

    /** 연계가 끊겼으면 원래 기한을 즉시 다시 적용한다. */
    endChain(nowSeconds) {
        if (this.#pending) {
            this.#pending.followUp = false;
        }
        this.expire(nowSeconds);
    }

    /** 읽기 전용. 다음 단계로 보낼 때도 누적 경과 시간은 유지한다. */
    peek(nowSeconds) {
        const EDGE = this.#pending;
        if (!EDGE || this.#isExpired(nowSeconds)) {
            return null;
        }
        return { ...this.#copy(EDGE.command), age: Math.max(0, nowSeconds - EDGE.at) };
    }

    expire(nowSeconds) {
        if (this.#isExpired(nowSeconds)) {
            this.clear();
        }
    }

    take(nowSeconds) {
        const COMMAND = this.peek(nowSeconds);
        this.clear();
        return COMMAND;
    }

    clear() {
        this.#pending = null;
    }

    capture() {
        return structuredClone(this.#pending);
    }

    load(data) {
        this.#pending = structuredClone(data);
    }
}
