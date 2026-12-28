// 캡처 정렬 테스트 도우미 (QLT-012). 진행도 캡처를 시드 고정으로 섞어 판정자에게 주고,
// 판정자가 매긴 순서를 채점한다. 정렬이 안 되는 구간이 세계가 넓어지지 않는 구간이다.
// 캡처 수집과 판정(VLM·사람)은 이 모듈 밖의 일이다.

// mulberry32. 같은 시드는 같은 섞임을 낸다.
class CaptureRandom {
    #state;
    constructor(seed) {
        this.#state = seed >>> 0 || 1;
    }
    next() {
        this.#state = (this.#state + 0x6d2b79f5) >>> 0;
        let t = this.#state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
}
class CaptureSort {
    static validateCaptures(captures) {
        if (!Array.isArray(captures) || captures.length < 2) {
            throw new TypeError('captures는 진행도 캡처 2개 이상의 배열이어야 합니다');
        }
        const IDS = new Set();
        for (const CAPTURE of captures) {
            if (!CAPTURE || typeof CAPTURE.id !== 'string' || typeof CAPTURE.progress !== 'number') {
                throw new TypeError('각 캡처는 { id: string, progress: number } 형태여야 합니다');
            }
            if (IDS.has(CAPTURE.id)) {
                throw new TypeError(`캡처 id 중복: ${CAPTURE.id}`);
            }
            IDS.add(CAPTURE.id);
        }
        return [...captures].sort((a, b) => a.progress - b.progress);
    }

    /** 진행도 순 캡처를 시드 고정으로 섞은 id 순서를 낸다. 원래 순서 그대로는 내지 않는다. */
    static shuffleCaptures(captures, seed) {
        const SORTED = CaptureSort.validateCaptures(captures);
        const RANDOM = new CaptureRandom(seed);
        const IDS = SORTED.map((capture) => capture.id);
        for (let attempt = 0; attempt < 16; attempt++) {
            const SHUFFLED = [...IDS];
            for (let i = SHUFFLED.length - 1; i > 0; i--) {
                const J = Math.floor(RANDOM.next() * (i + 1));
                [SHUFFLED[i], SHUFFLED[J]] = [SHUFFLED[J], SHUFFLED[i]];
            }
            if (SHUFFLED.some((id, index) => id !== IDS[index])) {
                return SHUFFLED;
            }
        }
        return [...IDS.slice(1), IDS[0]];
    }

    /**
     * 판정자가 매긴 순서(judgedOrder: 이른 진행도부터의 id 배열)를 채점한다.
     * confused는 인접 진행도 쌍 중 순서가 뒤집힌 구간으로, 세계 확장이 안 읽히는 지점이다.
     */
    static scoreCaptureOrder(captures, judgedOrder) {
        const SORTED = CaptureSort.validateCaptures(captures);
        const TRUTH = SORTED.map((capture) => capture.id);
        if (
            !Array.isArray(judgedOrder) ||
            judgedOrder.length !== TRUTH.length ||
            new Set(judgedOrder).size !== TRUTH.length ||
            judgedOrder.some((id) => !TRUTH.includes(id))
        ) {
            throw new TypeError('judgedOrder는 캡처 id 전체를 한 번씩 담은 배열이어야 합니다');
        }
        const JUDGED_POSITION = new Map(judgedOrder.map((id, index) => [id, index]));
        let correctPositions = 0;
        for (let i = 0; i < TRUTH.length; i++) {
            if (judgedOrder[i] === TRUTH[i]) {
                correctPositions += 1;
            }
        }
        let inversions = 0;
        let pairs = 0;
        for (let i = 0; i < TRUTH.length; i++) {
            for (let j = i + 1; j < TRUTH.length; j++) {
                pairs += 1;
                if (JUDGED_POSITION.get(TRUTH[i]) > JUDGED_POSITION.get(TRUTH[j])) {
                    inversions += 1;
                }
            }
        }
        const CONFUSED = [];
        for (let i = 0; i + 1 < SORTED.length; i++) {
            const BEFORE = SORTED[i];
            const AFTER = SORTED[i + 1];
            if (JUDGED_POSITION.get(BEFORE.id) > JUDGED_POSITION.get(AFTER.id)) {
                CONFUSED.push({
                    before: BEFORE.id,
                    after: AFTER.id,
                    progress: [BEFORE.progress, AFTER.progress],
                });
            }
        }
        return {
            exact: inversions === 0,
            correct_positions: correctPositions,
            total: TRUTH.length,
            pair_accuracy: pairs === 0 ? 1 : 1 - inversions / pairs,
            inversions,
            confused: CONFUSED,
        };
    }
}
const SHUFFLE_CAPTURES = CaptureSort.shuffleCaptures;
const SCORE_CAPTURE_ORDER = CaptureSort.scoreCaptureOrder;
export { SHUFFLE_CAPTURES as shuffleCaptures, SCORE_CAPTURE_ORDER as scoreCaptureOrder };
