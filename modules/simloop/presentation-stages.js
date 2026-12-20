/**
 * 표시용 상태 하나를 준비와 게시로 나눈다. 호출자가 그리기 기회마다 frame()을 한 번 호출한다.
 * 입력과 전투 틱은 여기서 실행하지 않는다. source를 다시 변경하기 전에는 flush()가 필요하다.
 * prepare는 표시 중인 상태를 건드리지 않고 publish만 완성된 결과를 넘긴다. 두 콜백은 동기식이다.
 * @template Source, Prepared
 */
export class PresentationStages {
    #prepare;
    #publish;
    #pending = null;
    #busy = false;

    /** @param {{prepare:(source:Source)=>Prepared, publish:(prepared:Prepared)=>void}} options */
    constructor({ prepare, publish } = {}) {
        if (typeof prepare !== 'function' || typeof publish !== 'function') {
            throw new TypeError('presentation callbacks');
        }
        this.#prepare = prepare;
        this.#publish = publish;
    }

    get pending() {
        return this.#pending !== null;
    }

    /** @param {Source} source 복사하지 않는다. 처리 중인 표본은 덮어쓰지 않는다. */
    enqueue(source) {
        if (this.#busy || this.pending) {
            throw new Error('unfinished presentation');
        }
        this.#pending = { value: source, prepared: false };
    }

    /**
     * 그리기 직전에 한 번 부른다. 이전 표본이 이번 표시 시각까지 버티지 못하면 바로 게시한다.
     * @param {number} frameTimeMs 이번에 그릴 표시 시계의 입력 시각
     * @param {number|null} nextTickNeededAtMs 직전 보간 프레임에서 읽은 같은 시계의 마감. null이면 즉시 게시
     * @param {{advanced?:boolean}} [options] 이번 프레임에서 틱을 처리했다면 여유가 있을 때만 준비를 미룬다.
     * @returns {boolean} 이번 호출에서 게시했는지
     */
    frame(frameTimeMs, nextTickNeededAtMs, { advanced = false } = {}) {
        if (this.#busy) {
            throw new Error('recursive presentation');
        }
        if (
            !Number.isFinite(frameTimeMs) ||
            (nextTickNeededAtMs !== null && !Number.isFinite(nextTickNeededAtMs))
        ) {
            throw new TypeError('presentation timestamp');
        }
        if (nextTickNeededAtMs === null || frameTimeMs >= nextTickNeededAtMs) {
            return this.flush();
        }
        return !advanced && this.#step();
    }

    #step() {
        if (this.#busy) {
            throw new Error('recursive presentation');
        }
        const JOB = this.#pending;
        if (!JOB) {
            return false;
        }
        this.#busy = true;
        try {
            if (JOB.prepared) {
                this.#pending = null;
                const RESULT = this.#publish(JOB.value);
                if (typeof RESULT?.then === 'function') {
                    throw new TypeError('presentation publication must be synchronous');
                }
                return true;
            }
            JOB.value = this.#prepare(JOB.value);
            if (typeof JOB.value?.then === 'function') {
                throw new TypeError('presentation preparation must be synchronous');
            }
            JOB.prepared = true;
            return false;
        } catch (error) {
            this.cancel();
            throw error;
        } finally {
            this.#busy = false;
        }
    }

    /** 다음 틱이 먼저 왔을 때 현재 표본의 남은 단계를 동기로 마친다. */
    flush() {
        if (this.#pending && !this.#pending.prepared) {
            this.#step();
        }
        return this.#step();
    }

    /** 경기 종료·시점 이동 시 아직 게시하지 않은 표본을 버린다. */
    cancel() {
        this.#pending = null;
    }
}
