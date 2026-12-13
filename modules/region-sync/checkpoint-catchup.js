// 늦은 입장·재접속의 체크포인트 도너 조율 상태기계입니다.
//
// 소울모리·핀모리·곡갱이.io가 각자 재구현한 패턴의 공통분모입니다:
// 기존 스트리밍 피어 중 도너를 골라 확정 경계 체크포인트를 요청하고,
// 저널 테일(createRegionBatchJournal)이 닿는 틱인지 검증한 뒤,
// 활성화 틱(head + leadTicks)을 정해 합류자에게 넘깁니다.
// 채널 정책(좌석 홀드, 종료 판정, 보상)은 게임이 소유하고, 이 조율기는
// 도너 선정·검증·활성화 시점만 맡습니다. 전송은 콜백으로 위임합니다.

export function createCheckpointCatchUp({
    leadTicks = 3,
    requestTimeoutMs = 5000,
    schedule = setTimeout,
    cancel = clearTimeout,
    onRequestSnapshot,
    onReady,
    onFailed,
} = {}) {
    if (!Number.isSafeInteger(leadTicks) || leadTicks < 0) {
        throw new RangeError('leadTicks must be a non-negative integer');
    }
    if (typeof onRequestSnapshot !== 'function' || typeof onReady !== 'function') {
        throw new TypeError('onRequestSnapshot and onReady callbacks are required');
    }
    const PENDING = new Map(); // joinerId -> { donorId, timer }
    const TRIED = new Map(); // joinerId -> Set(donorId)

    function fail(joinerId, reason) {
        const ENTRY = PENDING.get(joinerId);
        if (ENTRY?.timer !== undefined) {
            cancel(ENTRY.timer);
        }
        PENDING.delete(joinerId);
        TRIED.delete(joinerId);
        onFailed?.(joinerId, reason);
    }

    function askNext(joinerId, donors) {
        const TRIED_SET = TRIED.get(joinerId) ?? new Set();
        TRIED.set(joinerId, TRIED_SET);
        const DONOR_ID = donors.find((id) => id !== joinerId && !TRIED_SET.has(id));
        if (DONOR_ID === undefined) {
            fail(joinerId, 'no-donor');
            return false;
        }
        TRIED_SET.add(DONOR_ID);
        const TIMER = schedule(() => {
            // 도너가 응답하지 않으면 다음 도너로 넘어갑니다.
            if (PENDING.get(joinerId)?.donorId === DONOR_ID) {
                askNext(joinerId, donors);
            }
        }, requestTimeoutMs);
        PENDING.set(joinerId, { donorId: DONOR_ID, donors, timer: TIMER });
        onRequestSnapshot(DONOR_ID, joinerId);
        return true;
    }

    return {
        // 합류자마다 한 번 호출합니다. donors는 스트리밍 중인 피어 id를
        // 선호 순서대로 넘깁니다(예: 해시 다수결 보유자 우선).
        request(joinerId, donors) {
            if (PENDING.has(joinerId)) {
                return false;
            }
            return askNext(joinerId, [...donors]);
        },
        // 도너 체크포인트 도착. journalOldestTick보다 오래된 체크포인트는
        // 테일이 닿지 않으므로 버리고 다음 도너를 시도합니다.
        acceptSnapshot(joinerId, donorId, { tick, headTick, journalOldestTick, snapshot }) {
            const ENTRY = PENDING.get(joinerId);
            if (!ENTRY || ENTRY.donorId !== donorId) {
                return false;
            }
            if (tick < journalOldestTick || tick > headTick) {
                cancel(ENTRY.timer);
                return askNext(joinerId, ENTRY.donors);
            }
            cancel(ENTRY.timer);
            PENDING.delete(joinerId);
            TRIED.delete(joinerId);
            onReady(joinerId, {
                donorId,
                snapshot,
                tick,
                activateAtTick: headTick + leadTicks,
            });
            return true;
        },
        // 도너 거절·이탈 시 다음 도너로 넘어갑니다.
        donorUnavailable(joinerId, donorId) {
            const ENTRY = PENDING.get(joinerId);
            if (!ENTRY || ENTRY.donorId !== donorId) {
                return false;
            }
            cancel(ENTRY.timer);
            return askNext(joinerId, ENTRY.donors);
        },
        cancel(joinerId) {
            const ENTRY = PENDING.get(joinerId);
            if (!ENTRY) {
                return false;
            }
            cancel(ENTRY.timer);
            PENDING.delete(joinerId);
            TRIED.delete(joinerId);
            return true;
        },
        pending(joinerId) {
            return PENDING.get(joinerId)?.donorId ?? null;
        },
    };
}
