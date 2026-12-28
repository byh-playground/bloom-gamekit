class StoreRules {
    static withTimeout(promise, ms) {
        return new Promise((resolve, reject) => {
            const TIMER = setTimeout(() => reject(TIMED_OUT), ms);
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

    static isProduct(product) {
        return (
            product !== null &&
            typeof product === 'object' &&
            typeof product.id === 'string' &&
            product.id !== '' &&
            typeof product.title === 'string' &&
            product.type === 'non-consumable'
        );
    }
}

const PURCHASE_OUTCOMES = Object.freeze(['purchased', 'cancelled', 'pending', 'error']);
const TIMED_OUT = new Error('store adapter purchase timed out.');

/**
 * 결제 어댑터를 하나의 인터페이스로 감싸고, 구매 뒤 서버가 인정한 보유 상품만 소유로 취급합니다.
 * 소비성(consumable) 상품은 다루지 않습니다.
 * @param {object} options
 * @param {{ id: string, list: Function, purchase: Function, entitlements: Function, dispose?: Function }} options.adapter 결제사 어댑터
 * @param {number} [options.purchaseTimeoutMs=300000] 어댑터가 응답하지 않을 때 구매 잠금을 푸는 시간
 */
export function createStore(...args) {
    return new Store().open(...args);
}
class Store {
    #adapter;
    #purchaseTimeoutMs;
    #owned;
    #products;
    #listeners;
    #busy;
    #disposed;
    #refreshing;
    open({ adapter, purchaseTimeoutMs = 300000 } = {}) {
        const OWNER = this;
        this.#adapter = adapter;
        this.#purchaseTimeoutMs = purchaseTimeoutMs;

        if (
            !this.#adapter ||
            typeof this.#adapter.id !== 'string' ||
            typeof this.#adapter.list !== 'function' ||
            typeof this.#adapter.purchase !== 'function' ||
            typeof this.#adapter.entitlements !== 'function'
        ) {
            throw new TypeError('store adapter must provide id, list(), purchase() and entitlements().');
        }
        if (!Number.isFinite(this.#purchaseTimeoutMs) || this.#purchaseTimeoutMs <= 0) {
            throw new RangeError('store purchaseTimeoutMs must be a positive finite number.');
        }
        this.#owned = new Set();
        this.#products = new Map();
        this.#listeners = new Set();
        this.#busy = false;
        this.#disposed = false;
        this.#refreshing = null;

        /** 동시에 여러 번 불러도 서버 조회는 하나만 진행합니다. 던지지 않습니다. */

        /** 구매 직후에는 이미 진행 중이던 조회가 구매 전 상태일 수 있으므로 끝난 뒤 새로 읽습니다. */

        return {
            /** @returns {string} 연결된 어댑터 id */
            get adapterId() {
                return OWNER.#adapter.id;
            },
            /** @returns {string[]} 서버가 인정한 보유 상품 id의 복사본 */
            get owned() {
                return [...OWNER.#owned];
            },
            /** 서버 확인을 마친 보유 상품만 true입니다. refresh 전에는 false입니다. */
            owns: this.#owns,
            /**
             * 판매 상품 목록을 읽고 구매 검사에 씁니다. 실패는 던지지 않고 status로 알립니다.
             * @returns {Promise<{ status: 'ok' | 'error' | 'blocked', products?: object[], reason?: string, error?: unknown }>}
             */
            list: this.#list,
            /**
             * 서버 기준으로 보유 상품을 다시 읽습니다. 앱 시작, 재설치, 다른 기기에서의 복원, 구매 시간 초과 뒤에 부릅니다.
             * @returns {Promise<{ status: 'ok' | 'error' | 'blocked', reason?: string, error?: unknown }>}
             */
            refresh: this.#refresh,
            /**
             * 구매합니다. 어댑터가 purchased를 돌려줘도 서버가 보유로 인정해야 'purchased'입니다.
             * 인정되지 않으면 'pending'(reason 'not-confirmed')이며 나중에 refresh로 다시 확인하세요.
             * 시간 초과(reason 'timeout')도 결제가 실제로 끝났을 수 있으니 refresh로 확인하세요.
             * @param {string} productId
             * @returns {Promise<{ status: 'purchased' | 'cancelled' | 'pending' | 'error' | 'blocked', productId: string, reason?: string, error?: unknown }>}
             */
            purchase: this.#purchase,
            /**
             * 보유 상품이 바뀔 때마다 불립니다.
             * @param {'change'} event
             * @param {(payload: { owned: string[] }) => void} listener
             * @returns {() => void} 구독 해제
             */
            on: this.#on,
            /** 반복 호출할 수 있습니다. 이후 요청은 'disposed'로 막힙니다. */
            dispose: this.#dispose,
        };
    }
    #emitChange() {
        const PAYLOAD = { owned: [...this.#owned] };
        for (const LISTENER of [...this.#listeners]) {
            try {
                LISTENER(PAYLOAD);
            } catch (error) {
                // 한 구독자의 오류가 다른 구독자와 구매 흐름을 막지 않도록 격리하고, 오류 자체는 전역으로 올립니다.
                queueMicrotask(() => {
                    throw error;
                });
            }
        }
    }
    #applyEntitlements(ids) {
        const CHANGED = ids.length !== this.#owned.size || ids.some((id) => !this.#owned.has(id));
        this.#owned.clear();
        for (const ID of ids) {
            this.#owned.add(ID);
        }
        if (CHANGED) {
            this.#emitChange();
        }
    }
    async #readEntitlements() {
        let ids;
        try {
            ids = await this.#adapter.entitlements();
        } catch (error) {
            return { status: 'error', reason: 'adapter-failed', error };
        }
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) {
            return { status: 'error', reason: 'invalid-entitlements' };
        }
        if (this.#disposed) {
            return { status: 'blocked', reason: 'disposed' };
        }
        this.#applyEntitlements(ids);
        return { status: 'ok' };
    }
    #refresh = () => {
        if (this.#disposed) {
            return Promise.resolve({ status: 'blocked', reason: 'disposed' });
        }
        this.#refreshing ??= this.#readEntitlements().finally(() => {
            this.#refreshing = null;
        });
        return this.#refreshing;
    };
    async #refreshFresh() {
        if (this.#refreshing) {
            await this.#refreshing;
        }
        return this.#refresh();
    }
    #owns = (productId) => {
        return this.#owned.has(productId);
    };
    #list = async () => {
        if (this.#disposed) {
            return { status: 'blocked', reason: 'disposed' };
        }
        let products;
        try {
            products = await this.#adapter.list();
        } catch (error) {
            return { status: 'error', reason: 'adapter-failed', error };
        }
        if (!Array.isArray(products) || !products.every(StoreRules.isProduct)) {
            return { status: 'error', reason: 'invalid-products' };
        }
        this.#products.clear();
        for (const PRODUCT of products) {
            this.#products.set(PRODUCT.id, PRODUCT);
        }
        return { status: 'ok', products: products.map((product) => ({ ...product })) };
    };
    #purchase = async (productId) => {
        const RESULT = { status: 'error', productId };
        if (this.#disposed) {
            return { ...RESULT, status: 'blocked', reason: 'disposed' };
        }
        if (this.#busy) {
            return { ...RESULT, status: 'blocked', reason: 'busy' };
        }
        if (this.#products.size > 0 && !this.#products.has(productId)) {
            return { ...RESULT, status: 'blocked', reason: 'unknown-product' };
        }
        if (this.#owned.has(productId)) {
            return { ...RESULT, status: 'blocked', reason: 'already-owned' };
        }
        this.#busy = true;
        try {
            const OUTCOME = await StoreRules.withTimeout(
                Promise.resolve(this.#adapter.purchase(productId)),
                this.#purchaseTimeoutMs,
            );
            if (!PURCHASE_OUTCOMES.includes(OUTCOME)) {
                RESULT.reason = 'invalid-outcome';
            } else if (OUTCOME === 'purchased') {
                const REFRESHED = await this.#refreshFresh();
                if (this.#owned.has(productId)) {
                    RESULT.status = 'purchased';
                } else {
                    RESULT.status = 'pending';
                    RESULT.reason = REFRESHED.status === 'ok' ? 'not-confirmed' : 'refresh-failed';
                }
            } else {
                RESULT.status = OUTCOME;
                if (OUTCOME === 'pending') {
                    RESULT.reason = 'adapter-pending';
                }
            }
        } catch (error) {
            RESULT.reason = error === TIMED_OUT ? 'timeout' : 'adapter-failed';
            RESULT.error = error;
        } finally {
            this.#busy = false;
        }
        return RESULT;
    };
    #on = (event, listener) => {
        if (event !== 'change') {
            throw new TypeError(`store event must be 'change': ${event}`);
        }
        if (typeof listener !== 'function') {
            throw new TypeError('store listener must be a function.');
        }
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#listeners.clear();
        this.#adapter.dispose?.();
    };
}
