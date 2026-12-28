/** 채널에 속한 사용자 ID만 전달합니다. 독립된 한 명은 별도 기록을 남기지 않습니다. */
export function createPartyChains(options, ...args) {
    return new PartyChains().open(options, ...args);
}
class PartyChains {
    #capacity;
    #chains;
    open({ capacity }) {
        this.#capacity = capacity;

        if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 2) {
            throw new RangeError('Party capacity must be at least two');
        }
        this.#chains = new Map();

        return {
            members: this.#members,
            canConnect: this.#canConnect,
            connect: this.#connect,
            leave: this.#leave,
            dissolve: this.#dissolve,
        };
    }
    #valid(id) {
        return typeof id === 'string' && id.length > 0;
    }
    #members = (id) => {
        if (!this.#valid(id)) {
            throw new TypeError('Expected a nonempty player ID');
        }
        return this.#chains.get(id) ?? Object.freeze([id]);
    };
    #bind(ids) {
        Object.freeze(ids);
        for (const ID of ids) {
            this.#chains.set(ID, ids);
        }
    }
    #endpoint(ids, id) {
        return ids[0] === id || ids.at(-1) === id;
    }
    #canConnect = (a, b) => {
        if (!this.#valid(a) || !this.#valid(b) || a === b) {
            return false;
        }
        const LEFT = this.#members(a);
        const RIGHT = this.#members(b);
        return (
            LEFT !== RIGHT &&
            LEFT.length + RIGHT.length <= this.#capacity &&
            this.#endpoint(LEFT, a) &&
            this.#endpoint(RIGHT, b)
        );
    };
    #dissolve = (id) => {
        const PARTY = this.#chains.get(id);
        if (!PARTY) {
            return false;
        }
        for (const MEMBER of PARTY) {
            this.#chains.delete(MEMBER);
        }
        return true;
    };
    #connect = (a, b) => {
        if (!this.#canConnect(a, b)) {
            return false;
        }
        // 양쪽의 기존 인접 관계를 유지하면서 a 바로 다음에 b가 오도록 정렬합니다.
        const LEFT = this.#members(a);
        const RIGHT = this.#members(b);
        this.#bind([
            ...(LEFT.at(-1) === a ? LEFT : LEFT.toReversed()),
            ...(RIGHT[0] === b ? RIGHT : RIGHT.toReversed()),
        ]);
        return true;
    };
    #leave = (id) => {
        const PARTY = this.#chains.get(id);
        if (!PARTY) {
            return false;
        }
        if (PARTY.length === 2) {
            return this.#dissolve(id);
        }
        this.#chains.delete(id);
        this.#bind(PARTY.filter((member) => member !== id));
        return true;
    };
}
