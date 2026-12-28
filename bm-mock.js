// modules/bm/adapters/mock/index.js
function createMockAdapter(...args) {
  return new MockAdAdapter().open(...args);
}
var MockAdAdapter = class {
  #outcomes;
  #loadable;
  #latencyMs;
  #calls;
  #next;
  open({ outcomes = [], loadable = true, latencyMs = 0 } = {}) {
    this.#outcomes = outcomes;
    this.#loadable = loadable;
    this.#latencyMs = latencyMs;
    this.#calls = [];
    this.#next = 0;
    return {
      id: "mock",
      /** 호출 기록입니다. 검증용으로 읽기만 하세요. */
      calls: this.#calls,
      load: this.#load,
      show: this.#show
    };
  }
  #load = (placement, type) => {
    this.#calls.push({ op: "load", placement, type });
    return Promise.resolve(this.#loadable);
  };
  #show = (placement, type) => {
    this.#calls.push({ op: "show", placement, type });
    const OUTCOME = this.#outcomes[this.#next++] ?? (type === "rewarded" ? "rewarded" : "viewed");
    return new Promise((resolve) => setTimeout(() => resolve(OUTCOME), this.#latencyMs));
  };
};
export {
  createMockAdapter
};
