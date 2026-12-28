class Bm {
    /** 브라우저가 알려 주는 transient user activation. API가 없는 환경은 막지 않습니다. */
    static defaultIsUserActive() {
        const ACTIVATION = globalThis.navigator?.userActivation;
        return ACTIVATION ? ACTIVATION.isActive : true;
    }

    static checkCount(value, name) {
        if (value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) {
            throw new RangeError(`bm policy.${name} must be a non-negative safe integer or Infinity.`);
        }
    }

    static withTimeout(promise, ms) {
        return new Promise((resolve, reject) => {
            const TIMER = setTimeout(() => reject(new Error('bm adapter show timed out.')), ms);
            promise.then(
                (value) => {
                    clearTimeout(TIMER);
                    resolve(value);
                },
                (error) => {
                    clearTimeout(TIMER);
                    reject(error);
                },
            );
        });
    }
}

const EVENTS = Object.freeze(['adstart', 'adend']);
const OUTCOMES = Object.freeze({
    rewarded: Object.freeze(['rewarded', 'dismissed', 'unavailable', 'error']),
    interstitial: Object.freeze(['viewed', 'dismissed', 'unavailable', 'error']),
});
// 광고가 실제로 화면에 나온 결과만 세션 상한과 쿨다운에 반영합니다.
const SHOWN = Object.freeze(['rewarded', 'viewed', 'dismissed']);

/**
 * 광고 어댑터를 하나의 인터페이스로 감싸고 빈도 정책을 적용합니다.
 * 소리·시뮬레이션 정지는 소유하지 않으며 `adstart`/`adend` 이벤트로 게임이 처리합니다.
 * @param {object} options
 * @param {{ id: string, load: Function, show: Function, dispose?: Function }} options.adapter 광고사 어댑터
 * @param {object} [options.policy]
 * @param {number} [options.policy.interstitialCooldownMs=60000] 마지막 광고 종료 뒤 전면 광고를 막는 시간
 * @param {number} [options.policy.interstitialPerSession=Infinity] 세션당 전면 광고 상한
 * @param {number} [options.policy.rewardedPerSession=Infinity] 세션당 보상형 광고 상한
 * @param {((type: 'rewarded' | 'interstitial') => boolean) | null} [options.suppress=null] true를 돌려주면 그 종류를 'suppressed'로 막습니다 (예: 광고 제거 구매자의 전면 광고)
 * @param {number} [options.showTimeoutMs=120000] 어댑터가 응답하지 않을 때 광고 잠금을 푸는 시간
 * @param {boolean} [options.requireUserActivation=true] 사용자 입력 직후가 아닌 호출을 막을지 여부
 * @param {() => boolean} [options.isUserActive] 테스트·특수 환경용 입력 직후 판정
 * @param {() => number} [options.now] 쿨다운 시계
 */
export function createBm(...args) {
    return new BusinessModel().open(...args);
}
class BusinessModel {
    #adapter;
    #suppress;
    #showTimeoutMs;
    #requireUserActivation;
    #isUserActive;
    #now;
    #cooldownMs;
    #limits;
    #listeners;
    #shownCount;
    #loaded;
    #busy;
    #disposed;
    #lastAdEndedAt;
    open({
        adapter,
        policy = {},
        suppress = null,
        showTimeoutMs = 120000,
        requireUserActivation = true,
        isUserActive = Bm.defaultIsUserActive,
        now = () => Date.now(),
    } = {}) {
        const OWNER = this;
        this.#adapter = adapter;
        this.#suppress = suppress;
        this.#showTimeoutMs = showTimeoutMs;
        this.#requireUserActivation = requireUserActivation;
        this.#isUserActive = isUserActive;
        this.#now = now;

        if (
            !this.#adapter ||
            typeof this.#adapter.id !== 'string' ||
            typeof this.#adapter.load !== 'function' ||
            typeof this.#adapter.show !== 'function'
        ) {
            throw new TypeError('bm adapter must provide id, load() and show().');
        }
        const {
            interstitialCooldownMs: COOLDOWN_MS = 60000,
            interstitialPerSession: INTERSTITIAL_CAP = Infinity,
            rewardedPerSession: REWARDED_CAP = Infinity,
        } = policy;
        this.#cooldownMs = COOLDOWN_MS;
        if (!Number.isFinite(this.#cooldownMs) || this.#cooldownMs < 0) {
            throw new RangeError('bm policy.interstitialCooldownMs must be a non-negative finite number.');
        }
        Bm.checkCount(INTERSTITIAL_CAP, 'interstitialPerSession');
        Bm.checkCount(REWARDED_CAP, 'rewardedPerSession');
        if (this.#suppress !== null && typeof this.#suppress !== 'function') {
            throw new TypeError('bm suppress must be a function or null.');
        }
        if (!Number.isFinite(this.#showTimeoutMs) || this.#showTimeoutMs <= 0) {
            throw new RangeError('bm showTimeoutMs must be a positive finite number.');
        }
        this.#limits = { rewarded: REWARDED_CAP, interstitial: INTERSTITIAL_CAP };
        this.#listeners = { adstart: new Set(), adend: new Set() };
        this.#shownCount = { rewarded: 0, interstitial: 0 };
        // 마지막 preload 결과입니다. null은 아직 준비를 시도하지 않은 상태입니다.
        this.#loaded = { rewarded: null, interstitial: null };
        this.#busy = false;
        this.#disposed = false;
        this.#lastAdEndedAt = -Infinity;

        return {
            /** @returns {string} 연결된 어댑터 id */
            get adapterId() {
                return OWNER.#adapter.id;
            },
            /** 세션 동안 실제로 나온 광고 수와 마지막 광고 종료 시각입니다. 읽을 때만 새 객체를 만듭니다. */
            get stats() {
                return { shown: { ...OWNER.#shownCount }, lastAdEndedAt: OWNER.#lastAdEndedAt };
            },
            /**
             * 어댑터가 광고를 미리 준비합니다. 실패는 false로 돌려주며 던지지 않습니다.
             * @param {string} placement
             * @param {'rewarded' | 'interstitial'} [type='rewarded']
             * @returns {Promise<boolean>}
             */
            preload: this.#preload,
            /**
             * 정책과 마지막 preload 결과를 검사합니다. 사용자 입력 직후 여부는 show 시점에 판정합니다.
             * preload가 false였던 종류는 `not-ready`입니다. 아직 preload하지 않았으면 준비 여부를 모르므로 막지 않으며,
             * show는 준비 결과와 상관없이 시도해 `unavailable`로 끝납니다.
             */
            canShow: this.#canShow,
            /** 사용자가 직접 누른 입력 처리 안에서 호출합니다. 보상은 status가 'rewarded'일 때만 지급하세요. */
            showRewarded: this.#showRewarded,
            showInterstitial: this.#showInterstitial,
            /**
             * @param {'adstart' | 'adend'} event
             * @param {(payload: object) => void} listener
             * @returns {() => void} 구독 해제
             */
            on: this.#on,
            /** 반복 호출할 수 있습니다. 이후 광고 요청은 'disposed'로 막힙니다. */
            dispose: this.#dispose,
        };
    }
    #emit(event, payload) {
        for (const LISTENER of [...this.#listeners[event]]) {
            try {
                LISTENER(payload);
            } catch (error) {
                // 한 구독자의 오류가 광고 잠금 해제를 막지 않도록 격리하고, 오류 자체는 전역으로 올립니다.
                queueMicrotask(() => {
                    throw error;
                });
            }
        }
    }
    #isSuppressed(type) {
        if (!this.#suppress) {
            return false;
        }
        try {
            return (0, this.#suppress)(type) === true;
        } catch (error) {
            // 판정 오류가 광고 요청을 던지게 만들지 않도록 막지 않는 쪽으로 처리하고, 오류 자체는 전역으로 올립니다.
            queueMicrotask(() => {
                throw error;
            });
            return false;
        }
    }
    #check(type) {
        if (!(type in this.#limits)) {
            throw new TypeError(`bm ad type must be 'rewarded' or 'interstitial': ${type}`);
        }
        if (this.#disposed) {
            return { ok: false, reason: 'disposed' };
        }
        if (this.#isSuppressed(type)) {
            return { ok: false, reason: 'suppressed' };
        }
        if (this.#busy) {
            return { ok: false, reason: 'busy' };
        }
        if (this.#shownCount[type] >= this.#limits[type]) {
            return { ok: false, reason: 'session-cap' };
        }
        if (type === 'interstitial') {
            const WAIT = this.#lastAdEndedAt + this.#cooldownMs - (0, this.#now)();
            if (WAIT > 0) {
                return { ok: false, reason: 'cooldown', retryAfterMs: WAIT };
            }
        }
        return { ok: true };
    }
    async #show(type, placement) {
        const GATE = this.#check(type);
        if (!GATE.ok) {
            return { status: 'blocked', type, placement, reason: GATE.reason };
        }
        // 첫 await 전에 판정해야 클릭과 같은 task의 activation을 읽습니다.
        if (this.#requireUserActivation && !(0, this.#isUserActive)()) {
            return { status: 'blocked', type, placement, reason: 'no-user-activation' };
        }
        this.#busy = true;
        this.#emit('adstart', { type, placement });
        const RESULT = { status: 'error', type, placement };
        try {
            const OUTCOME = await Bm.withTimeout(
                Promise.resolve(this.#adapter.show(placement, type)),
                this.#showTimeoutMs,
            );
            if (OUTCOMES[type].includes(OUTCOME)) {
                RESULT.status = OUTCOME;
            } else {
                RESULT.reason = 'invalid-outcome';
            }
        } catch (error) {
            RESULT.reason = 'adapter-failed';
            RESULT.error = error;
        }
        this.#busy = false;
        if (SHOWN.includes(RESULT.status)) {
            this.#shownCount[type]++;
            this.#lastAdEndedAt = (0, this.#now)();
        }
        this.#emit('adend', RESULT);
        return RESULT;
    }
    #preload = async (placement, type = 'rewarded') => {
        this.#check(type);
        let ready = false;
        try {
            ready = (await this.#adapter.load(placement, type)) === true;
        } catch {
            // 준비 실패는 광고를 못 보여 주는 것과 같으므로 호출자에게 false로만 알립니다.
        }
        this.#loaded[type] = ready;
        return ready;
    };
    #canShow = (type) => {
        const GATE = this.#check(type);
        return GATE.ok && this.#loaded[type] === false ? { ok: false, reason: 'not-ready' } : GATE;
    };
    #showRewarded = (placement) => {
        return this.#show('rewarded', placement);
    };
    #showInterstitial = (placement) => {
        return this.#show('interstitial', placement);
    };
    #on = (event, listener) => {
        if (!EVENTS.includes(event)) {
            throw new TypeError(`bm event must be one of ${EVENTS.join(', ')}: ${event}`);
        }
        if (typeof listener !== 'function') {
            throw new TypeError('bm listener must be a function.');
        }
        this.#listeners[event].add(listener);
        return () => this.#listeners[event].delete(listener);
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#listeners.adstart.clear();
        this.#listeners.adend.clear();
        this.#adapter.dispose?.();
    };
}
