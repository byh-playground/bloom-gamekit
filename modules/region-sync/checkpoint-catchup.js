// 늦은 입장·재접속의 체크포인트 도너 조율 상태기계입니다.
//
// 소울모리·핀모리·곡갱이.io가 각자 재구현한 패턴의 공통분모입니다:
// 기존 스트리밍 피어 중 도너를 골라 확정 경계 체크포인트를 요청하고,
// 저널 테일(createRegionBatchJournal)이 닿는 틱인지 검증한 뒤,
// 활성화 틱(head + leadTicks)을 정해 합류자에게 넘깁니다.
// 채널 정책(좌석 홀드, 종료 판정, 보상)은 게임이 소유하고, 이 조율기는
// 도너 선정·검증·활성화 시점만 맡습니다. 전송은 콜백으로 위임합니다.

export function createCheckpointCatchUp(...args) {
    return new CheckpointCatchUp().open(...args);
}
class CheckpointCatchUp {
    #leadTicks;
    #requestTimeoutMs;
    #schedule;
    #cancel;
    #onRequestSnapshot;
    #onReady;
    #onFailed;
    #pending;
    #tried;
    open({
        leadTicks = 3,
        requestTimeoutMs = 5000,
        schedule = setTimeout,
        cancel = clearTimeout,
        onRequestSnapshot,
        onReady,
        onFailed,
    } = {}) {
        this.#leadTicks = leadTicks;
        this.#requestTimeoutMs = requestTimeoutMs;
        this.#schedule = schedule;
        this.#cancel = cancel;
        this.#onRequestSnapshot = onRequestSnapshot;
        this.#onReady = onReady;
        this.#onFailed = onFailed;

        if (!Number.isSafeInteger(this.#leadTicks) || this.#leadTicks < 0) {
            throw new RangeError('leadTicks must be a non-negative integer');
        }
        if (typeof this.#onRequestSnapshot !== 'function' || typeof this.#onReady !== 'function') {
            throw new TypeError('onRequestSnapshot and onReady callbacks are required');
        }
        this.#pending = new Map(); // joinerId -> { donorId, timer }
        this.#tried = new Map(); // joinerId -> Set(donorId)

        return {
            // 합류자마다 한 번 호출합니다. donors는 스트리밍 중인 피어 id를
            // 선호 순서대로 넘깁니다(예: 해시 다수결 보유자 우선).
            request: this.#request,
            // 도너 체크포인트 도착. journalOldestTick보다 오래된 체크포인트는
            // 테일이 닿지 않으므로 버리고 다음 도너를 시도합니다.
            acceptSnapshot: this.#acceptSnapshot,
            // 도너 거절·이탈 시 다음 도너로 넘어갑니다.
            donorUnavailable: this.#donorUnavailable,
            cancel: this.#cancelAction,
            pending: this.#pendingAction,
        };
    }
    #fail(joinerId, reason) {
        const ENTRY = this.#pending.get(joinerId);
        if (ENTRY?.timer !== undefined) {
            (0, this.#cancel)(ENTRY.timer);
        }
        this.#pending.delete(joinerId);
        this.#tried.delete(joinerId);
        (0, this.#onFailed)?.(joinerId, reason);
    }
    #askNext(joinerId, donors) {
        const TRIED_SET = this.#tried.get(joinerId) ?? new Set();
        this.#tried.set(joinerId, TRIED_SET);
        const DONOR_ID = donors.find((id) => id !== joinerId && !TRIED_SET.has(id));
        if (DONOR_ID === undefined) {
            this.#fail(joinerId, 'no-donor');
            return false;
        }
        TRIED_SET.add(DONOR_ID);
        const TIMER = (0, this.#schedule)(() => {
            // 도너가 응답하지 않으면 다음 도너로 넘어갑니다.
            if (this.#pending.get(joinerId)?.donorId === DONOR_ID) {
                this.#askNext(joinerId, donors);
            }
        }, this.#requestTimeoutMs);
        this.#pending.set(joinerId, { donorId: DONOR_ID, donors, timer: TIMER });
        (0, this.#onRequestSnapshot)(DONOR_ID, joinerId);
        return true;
    }
    #request = (joinerId, donors) => {
        if (this.#pending.has(joinerId)) {
            return false;
        }
        return this.#askNext(joinerId, [...donors]);
    };
    #acceptSnapshot = (joinerId, donorId, { tick, headTick, journalOldestTick, snapshot }) => {
        const ENTRY = this.#pending.get(joinerId);
        if (!ENTRY || ENTRY.donorId !== donorId) {
            return false;
        }
        if (tick < journalOldestTick || tick > headTick) {
            (0, this.#cancel)(ENTRY.timer);
            return this.#askNext(joinerId, ENTRY.donors);
        }
        (0, this.#cancel)(ENTRY.timer);
        this.#pending.delete(joinerId);
        this.#tried.delete(joinerId);
        (0, this.#onReady)(joinerId, {
            donorId,
            snapshot,
            tick,
            activateAtTick: headTick + this.#leadTicks,
        });
        return true;
    };
    #donorUnavailable = (joinerId, donorId) => {
        const ENTRY = this.#pending.get(joinerId);
        if (!ENTRY || ENTRY.donorId !== donorId) {
            return false;
        }
        (0, this.#cancel)(ENTRY.timer);
        return this.#askNext(joinerId, ENTRY.donors);
    };
    #cancelAction = (joinerId) => {
        const ENTRY = this.#pending.get(joinerId);
        if (!ENTRY) {
            return false;
        }
        (0, this.#cancel)(ENTRY.timer);
        this.#pending.delete(joinerId);
        this.#tried.delete(joinerId);
        return true;
    };
    #pendingAction = (joinerId) => {
        return this.#pending.get(joinerId)?.donorId ?? null;
    };
}
