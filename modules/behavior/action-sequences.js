/** 키 한 글자가 행동 하나인 연계 표. 행위자의 적중 기록은 호출자가 보관한다. */
export class ActionSequences {
    #entries;
    #length;

    constructor(table) {
        this.#entries = new Map(Object.entries(table));
        this.#length = 0;
        for (const KEY of this.#entries.keys()) {
            if (!KEY.length) {
                throw new TypeError('Expected a nonempty action sequence');
            }
            this.#length = Math.max(this.#length, KEY.length);
        }
        if (!this.#length) {
            throw new RangeError('Expected at least one sequence');
        }
    }

    /** 가장 긴 일치부터 확인한다. 일치하지 않으면 앞쪽 기록을 한 글자씩 버린다. */
    resolve(history, next) {
        const KEY = (history + next).slice(-this.#length);
        for (let start = 0; start < KEY.length; start++) {
            const MATCH = this.#entries.get(KEY.slice(start));
            if (MATCH !== undefined) {
                return MATCH;
            }
        }
    }

    /** 확정된 행동만 기록한다. 다음 판정에 필요한 직전 기호까지만 남긴다. */
    advance(history, confirmed) {
        return this.#length === 1 ? '' : (history + confirmed).slice(1 - this.#length);
    }
}
