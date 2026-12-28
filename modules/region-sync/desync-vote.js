// 확정 틱 상태 해시의 다수결 판정입니다.
//
// 서버가 시뮬레이션하지 않는 인풋 릴레이(소울모리·핀모리 원정·곡갱이.io)는
// 상태가 갈라져도 감지할 방법이 없습니다. 각 복제본이 주기적으로 확정 틱의
// 상태 해시를 보고하면, 이 판정기가 다수 해시를 정하고 소수 쪽 목록을
// 돌려줍니다. 소수 쪽 재동기화(체크포인트 복구)는 게임이 수행합니다.
// 2인 게임은 다수결이 성립하지 않으므로 rollback의 권위자 방식을 씁니다.
//
// 판정 규칙(곡갱이.io에서 검증된 형태):
// - 보고자 수가 스트리밍 인원의 과반을 넘고 선두 해시가 단독 선두면 확정
// - 전원이 보고했으면 선두 해시가 단독 선두일 때 확정
// - 1:1 동률처럼 선두가 갈리면 늦게 보고한 쪽이 소수가 됩니다
//   (먼저 도착한 보고를 기준으로 삼아 채널이 멈추지 않게 합니다)

export function createDesyncVote(...args) {
    return new DesyncVote().open(...args);
}
class DesyncVote {
    #retainTicks;
    #byTick;
    #decided;
    open({ retainTicks = 4 } = {}) {
        this.#retainTicks = retainTicks;

        if (!Number.isSafeInteger(this.#retainTicks) || this.#retainTicks < 1) {
            throw new RangeError('retainTicks must be a positive integer');
        }
        this.#byTick = new Map(); // tick -> Map(peerId -> hash)
        this.#decided = new Map(); // tick -> verdict

        return {
            // 해시 보고를 기록합니다. 판정이 확정되는 보고에서만 verdict를
            // 돌려주고, 그 외에는 null입니다. 같은 틱의 재판정은 없습니다.
            report: this.#report,
            verdict: this.#verdict,
            forget: this.#forget,
            clear: this.#clear,
        };
    }
    #prune(latestTick) {
        for (const TICK of this.#byTick.keys()) {
            if (TICK < latestTick - this.#retainTicks) {
                this.#byTick.delete(TICK);
                this.#decided.delete(TICK);
            }
        }
    }
    #decide(tick, reports, streamingCount) {
        const GROUPS = new Map(); // hash -> peerId[]
        for (const [PEER_ID, HASH] of reports) {
            const GROUP = GROUPS.get(HASH) ?? [];
            GROUP.push(PEER_ID);
            GROUPS.set(HASH, GROUP);
        }
        const RANKED = [...GROUPS.entries()].sort((a, b) => b[1].length - a[1].length);
        const REPORTED = reports.size;
        const CLEAR_LEAD = RANKED.length === 1 || RANKED[1][1].length < RANKED[0][1].length;
        if (REPORTED < streamingCount && !(CLEAR_LEAD && RANKED[0][1].length > streamingCount / 2)) {
            return null;
        }
        // 동률이면 가장 먼저 보고한 해시가 기준이 되고 나머지가 소수입니다.
        let majorityHash = RANKED[0][0];
        let majority = RANKED[0][1];
        if (!CLEAR_LEAD) {
            const FIRST_HASH = reports.values().next().value;
            majorityHash = FIRST_HASH;
            majority = GROUPS.get(FIRST_HASH);
        }
        const MAJORITY_HASH = majorityHash;
        const MAJORITY = majority;
        const MINORITY = [...reports.entries()].filter(([, hash]) => hash !== MAJORITY_HASH).map(([peerId]) => peerId);
        return { tick, hash: MAJORITY_HASH, majority: MAJORITY, minority: MINORITY };
    }
    #report = (peerId, tick, hash, streamingCount) => {
        if (typeof peerId !== 'string' || !peerId) {
            throw new TypeError('peerId must be a non-empty string');
        }
        if (!Number.isSafeInteger(tick) || tick < 0) {
            throw new RangeError('tick must be a non-negative integer');
        }
        if (!Number.isSafeInteger(streamingCount) || streamingCount < 1) {
            throw new RangeError('streamingCount must be a positive integer');
        }
        this.#prune(tick);
        if (this.#decided.has(tick)) {
            return null;
        }
        let reports = this.#byTick.get(tick);
        if (!reports) {
            reports = new Map();
            this.#byTick.set(tick, reports);
        }
        // 동률이면 늦게 보고한 쪽이 소수: 삽입 순서를 보고 순서로 유지합니다.
        if (!reports.has(peerId)) {
            reports.set(peerId, hash);
        }
        const VERDICT = this.#decide(tick, reports, streamingCount);
        if (VERDICT) {
            this.#decided.set(tick, VERDICT);
        }
        return VERDICT;
    };
    #verdict = (tick) => {
        return this.#decided.get(tick) ?? null;
    };
    #forget = (peerId) => {
        for (const REPORTS of this.#byTick.values()) {
            REPORTS.delete(peerId);
        }
    };
    #clear = () => {
        this.#byTick.clear();
        this.#decided.clear();
    };
}
