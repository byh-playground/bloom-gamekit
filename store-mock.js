// modules/store/adapters/mock/index.js
function createMockStoreAdapter(...args) {
  return new MockStoreAdapter().open(...args);
}
var MockStoreAdapter = class {
  #products;
  #outcomes;
  #serverConfirms;
  #latencyMs;
  #server;
  #calls;
  #next;
  open({
    products = [
      { id: "no_ads", title: "광고 제거", type: "non-consumable", price: { amount: 3900, currency: "KRW" } }
    ],
    initialEntitlements = [],
    outcomes = [],
    serverConfirms = true,
    latencyMs = 0
  } = {}) {
    this.#products = products;
    this.#outcomes = outcomes;
    this.#serverConfirms = serverConfirms;
    this.#latencyMs = latencyMs;
    this.#server = new Set(initialEntitlements);
    this.#calls = [];
    this.#next = 0;
    return {
      id: "mock",
      /** 호출 기록입니다. 검증용으로 읽기만 하세요. */
      calls: this.#calls,
      /** 서버가 인정하는 보유 상품입니다. 다른 기기에서 구매한 상황을 만들 때 직접 더합니다. */
      serverEntitlements: this.#server,
      list: this.#list,
      purchase: this.#purchase,
      entitlements: this.#entitlements
    };
  }
  #later(value) {
    return new Promise((resolve) => setTimeout(() => resolve(value), this.#latencyMs));
  }
  #list = () => {
    this.#calls.push({ op: "list" });
    return this.#later(this.#products.map((product) => ({ ...product })));
  };
  #purchase = (productId) => {
    this.#calls.push({ op: "purchase", productId });
    const OUTCOME = this.#outcomes[this.#next++] ?? "purchased";
    if (OUTCOME === "purchased" && this.#serverConfirms) {
      this.#server.add(productId);
    }
    return this.#later(OUTCOME);
  };
  #entitlements = () => {
    this.#calls.push({ op: "entitlements" });
    return this.#later([...this.#server]);
  };
};
export {
  createMockStoreAdapter
};
