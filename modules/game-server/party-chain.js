/** 채널에 속한 사용자 ID만 전달합니다. 독립된 한 명은 별도 기록을 남기지 않습니다. */
export function createPartyChains({ capacity }) {
    if (!Number.isSafeInteger(capacity) || capacity < 2) {
        throw new RangeError('Party capacity must be at least two');
    }
    const CHAINS = new Map();
    function valid(id) {
        return typeof id === 'string' && id.length > 0;
    }
    function members(id) {
        if (!valid(id)) {
            throw new TypeError('Expected a nonempty player ID');
        }
        return CHAINS.get(id) ?? Object.freeze([id]);
    }
    function bind(ids) {
        Object.freeze(ids);
        for (const ID of ids) {
            CHAINS.set(ID, ids);
        }
    }
    function endpoint(ids, id) {
        return ids[0] === id || ids.at(-1) === id;
    }
    function canConnect(a, b) {
        if (!valid(a) || !valid(b) || a === b) {
            return false;
        }
        const LEFT = members(a);
        const RIGHT = members(b);
        return LEFT !== RIGHT && LEFT.length + RIGHT.length <= capacity && endpoint(LEFT, a) && endpoint(RIGHT, b);
    }
    function dissolve(id) {
        const PARTY = CHAINS.get(id);
        if (!PARTY) {
            return false;
        }
        for (const MEMBER of PARTY) {
            CHAINS.delete(MEMBER);
        }
        return true;
    }
    return {
        members,
        canConnect,
        connect(a, b) {
            if (!canConnect(a, b)) {
                return false;
            }
            // 양쪽의 기존 인접 관계를 유지하면서 a 바로 다음에 b가 오도록 정렬합니다.
            const LEFT = members(a);
            const RIGHT = members(b);
            bind([...(LEFT.at(-1) === a ? LEFT : LEFT.toReversed()), ...(RIGHT[0] === b ? RIGHT : RIGHT.toReversed())]);
            return true;
        },
        leave(id) {
            const PARTY = CHAINS.get(id);
            if (!PARTY) {
                return false;
            }
            if (PARTY.length === 2) {
                return dissolve(id);
            }
            CHAINS.delete(id);
            bind(PARTY.filter((member) => member !== id));
            return true;
        },
        dissolve,
    };
}
