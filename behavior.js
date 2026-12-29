// modules/behavior/action-sequences.js
var ActionSequences = class {
  #entries;
  #length;
  constructor(table) {
    this.#entries = new Map(Object.entries(table));
    this.#length = 0;
    for (const KEY of this.#entries.keys()) {
      if (!KEY.length) {
        throw new TypeError("Expected a nonempty action sequence");
      }
      this.#length = Math.max(this.#length, KEY.length);
    }
    if (!this.#length) {
      throw new RangeError("Expected at least one sequence");
    }
  }
  /** 가장 긴 일치부터 확인한다. 일치하지 않으면 앞쪽 기록을 한 글자씩 버린다. */
  resolve(history, next) {
    const KEY = (history + next).slice(-this.#length);
    for (let start = 0; start < KEY.length; start++) {
      const MATCH = this.#entries.get(KEY.slice(start));
      if (MATCH !== void 0) {
        return MATCH;
      }
    }
  }
  /** 확정된 행동만 기록한다. 다음 판정에 필요한 직전 기호까지만 남긴다. */
  advance(history, confirmed) {
    return this.#length === 1 ? "" : (history + confirmed).slice(1 - this.#length);
  }
};

// modules/behavior/meters.js
var MeterRules = class {
  static nonNegative(value) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError("Expected a non-negative finite number");
    }
  }
  static capacity(max) {
    if (!Number.isFinite(max) || max <= 0) {
      throw new RangeError("Expected a positive finite capacity");
    }
  }
  // 호출자가 넘긴 초 단위 시계에서 한 스텝이 경계를 걸치면 그 이후 부분만 계산한다.
  static activeTime(elapsed, dt, delayMs) {
    return Math.min(dt, Math.max(0, elapsed + dt - delayMs / 1e3));
  }
};
var RechargingPool = class _RechargingPool {
  #rules;
  #value;
  #elapsed = 0;
  constructor({ max, rate, delayMs, boostAfterMs = delayMs, boostMultiplier = 1, tolerance = 0 }) {
    MeterRules.capacity(max);
    for (const VALUE of [rate, delayMs, boostAfterMs, boostMultiplier, tolerance]) {
      MeterRules.nonNegative(VALUE);
    }
    if (boostAfterMs < delayMs || boostMultiplier < 1 || tolerance >= max) {
      throw new RangeError("Invalid recovery stages or spending tolerance");
    }
    this.#rules = { max, rate, delayMs, boostAfterMs, boostMultiplier, tolerance };
    this.#value = max;
  }
  /** 표시와 예측에서도 같은 단계별 회복량을 사용한다. rate는 초당 회복량이다. */
  static gain({ rate, delayMs, boostAfterMs = delayMs, boostMultiplier = 1 }, elapsed, dt) {
    const BASE = MeterRules.activeTime(elapsed, dt, delayMs);
    const BOOST = MeterRules.activeTime(elapsed, dt, boostAfterMs);
    return rate * (BASE + (boostMultiplier - 1) * BOOST);
  }
  get value() {
    return this.#value;
  }
  get elapsedSeconds() {
    return this.#elapsed;
  }
  tick(dt) {
    MeterRules.nonNegative(dt);
    if (this.#value < this.#rules.max) {
      this.#value = Math.min(this.#rules.max, this.#value + _RechargingPool.gain(this.#rules, this.#elapsed, dt));
      this.#elapsed += dt;
    }
  }
  spend(cost) {
    MeterRules.nonNegative(cost);
    if (this.#value + this.#rules.tolerance < cost) {
      return false;
    }
    this.#value = Math.max(0, this.#value - cost);
    this.#elapsed = 0;
    return true;
  }
  /** value와 elapsedSeconds를 함께 복원한다. */
  load(value, elapsedSeconds) {
    MeterRules.nonNegative(value);
    MeterRules.nonNegative(elapsedSeconds);
    if (value > this.#rules.max) {
      throw new RangeError("Resource exceeds capacity");
    }
    this.#value = value;
    this.#elapsed = elapsedSeconds;
  }
};
var BreakGauge = class {
  #max;
  #delay;
  #decay;
  #reset;
  #value = 0;
  #quiet = 0;
  #broken = false;
  constructor({ max, decayDelayMs, decayRate, resetAfterMs }) {
    MeterRules.capacity(max);
    MeterRules.nonNegative(decayDelayMs);
    MeterRules.nonNegative(decayRate);
    MeterRules.nonNegative(resetAfterMs);
    this.#max = max;
    this.#delay = decayDelayMs / 1e3;
    this.#decay = decayRate;
    this.#reset = resetAfterMs / 1e3;
  }
  hit(amount, force = false) {
    MeterRules.nonNegative(amount);
    if (this.#broken && !force) {
      return false;
    }
    this.#quiet = 0;
    this.#value += amount;
    this.#broken = force || this.#value >= this.#max;
    if (this.#broken) {
      this.#value = this.#max;
    }
    return this.#broken;
  }
  /** 외부 회복 동작이 진행 중이면 시간만 누적하고 자동 초기화와 감소를 보류한다. */
  tick(dt, recovering = false) {
    MeterRules.nonNegative(dt);
    this.#quiet += dt;
    if (recovering) {
      return;
    }
    if (this.#broken && this.#quiet >= this.#reset) {
      this.#value = 0;
      this.#broken = false;
    } else if (!this.#broken && this.#quiet > this.#delay) {
      this.#value = Math.max(0, this.#value - Math.min(dt, this.#quiet - this.#delay) * this.#decay);
    }
  }
  restored() {
    this.#value = 0;
    this.#broken = false;
    this.#quiet = 0;
  }
  capture() {
    return [this.#value, this.#quiet, this.#broken];
  }
  load(data) {
    const [VALUE, QUIET, BROKEN] = data;
    MeterRules.nonNegative(VALUE);
    MeterRules.nonNegative(QUIET);
    if (VALUE > this.#max || BROKEN !== (VALUE === this.#max)) {
      throw new RangeError("Invalid break state");
    }
    this.#value = VALUE;
    this.#quiet = QUIET;
    this.#broken = BROKEN;
  }
  snapshot() {
    return { value: this.#value, max: this.#max, broken: this.#broken };
  }
};

// modules/behavior/index.js
var Behavior = class _Behavior {
  static assertNode(node, where) {
    if (!(node instanceof BehaviorNode)) {
      throw new TypeError(`${where} must be a behavior node.`);
    }
  }
  /**
   * 잎 노드입니다. run(context)가 true를 돌려주면 이 행동이 이번 차례를 가져간 것이고, false면 다음 형제로 넘어갑니다.
   * @param {string} name
   * @param {(context: any) => boolean} run
   */
  static action(name, run) {
    if (typeof run !== "function") {
      throw new TypeError("Behavior action run must be a function.");
    }
    return new BehaviorNode(ACTION, name, null, run, null);
  }
  /**
   * 조건이 참일 때만 child를 평가합니다. 조건은 값을 읽기만 하고 상태를 바꾸지 않습니다.
   * @param {string} name
   * @param {(context: any) => boolean} test
   * @param {BehaviorNode} child
   */
  static guard(name, test, child) {
    if (typeof test !== "function") {
      throw new TypeError("Behavior guard test must be a function.");
    }
    _Behavior.assertNode(child, "Behavior guard child");
    return new BehaviorNode(GUARD, name, test, null, child);
  }
  /**
   * 자식을 순서대로 평가해 처음으로 차례를 가져간 자식에서 멈춥니다(우선순위 선택).
   * @param {string} name
   * @param {BehaviorNode[]} children
   */
  static selector(name, children) {
    if (!Array.isArray(children) || !children.length) {
      throw new TypeError("Behavior selector needs at least one child.");
    }
    children.forEach((child, index) => _Behavior.assertNode(child, `Behavior selector child ${index}`));
    return new BehaviorNode(SELECTOR, name, null, null, Object.freeze([...children]));
  }
  // 차례를 가져간 잎 노드, 없으면 null.
  static evaluate(node, context) {
    switch (node.kind) {
      case ACTION:
        return node.run(context) ? node : null;
      case GUARD:
        return node.test(context) ? _Behavior.evaluate(node.children, context) : null;
      default:
        for (const CHILD of node.children) {
          const TAKEN = _Behavior.evaluate(CHILD, context);
          if (TAKEN) {
            return TAKEN;
          }
        }
        return null;
    }
  }
  static describe(node) {
    switch (node.kind) {
      case ACTION:
        return node.name;
      case GUARD:
        return { [node.name]: _Behavior.describe(node.children) };
      default:
        return { [node.name]: node.children.map(_Behavior.describe) };
    }
  }
};
var ACTION_API = Behavior.action;
var GUARD_API = Behavior.guard;
var SELECTOR_API = Behavior.selector;
var ACTION = 0;
var GUARD = 1;
var SELECTOR = 2;
var BehaviorNode = class {
  constructor(kind, name, test, run, children) {
    if (typeof name !== "string" || !name) {
      throw new TypeError("Behavior node name must be a non-empty string.");
    }
    this.kind = kind;
    this.name = name;
    this.test = test;
    this.run = run;
    this.children = children;
    Object.freeze(this);
  }
};
var BehaviorTree = class {
  #root;
  /** @param {BehaviorNode} root */
  constructor(root) {
    Behavior.assertNode(root, "BehaviorTree root");
    this.#root = root;
    Object.freeze(this);
  }
  /**
   * 트리를 한 번 평가합니다. 차례를 가져간 행동의 이름, 아무 행동도 가져가지 않았으면 null입니다.
   * @param {any} context 호출자가 소유·재사용하는 행위자 문맥
   * @returns {string | null}
   */
  decide(context) {
    return Behavior.evaluate(this.#root, context)?.name ?? null;
  }
  /** 디버그·문서용 트리 모양(이름만). 읽을 때만 새 객체를 만듭니다. */
  describe() {
    return Behavior.describe(this.#root);
  }
};
var StateMachine = class {
  #states;
  /**
   * @param {{
   *   field?: string,
   *   initial: string,
   *   states: Record<string, {
   *     to?: string[],
   *     enter?: (host: any, context: any) => void,
   *     exit?: (host: any, context: any) => void,
   *     update?: (host: any, context: any) => string | null | void,
   *   }>,
   * }} definition
   */
  constructor({ field = "state", initial, states } = {}) {
    if (typeof field !== "string" || !field) {
      throw new TypeError("StateMachine field must be a non-empty string.");
    }
    if (!states || typeof states !== "object") {
      throw new TypeError("StateMachine states must be an object.");
    }
    const COMPILED = /* @__PURE__ */ new Map();
    for (const [NAME, STATE] of Object.entries(states)) {
      for (const HOOK of ["enter", "exit", "update"]) {
        if (STATE[HOOK] !== void 0 && typeof STATE[HOOK] !== "function") {
          throw new TypeError(`StateMachine ${NAME}.${HOOK} must be a function.`);
        }
      }
      COMPILED.set(
        NAME,
        Object.freeze({
          to: new Set(STATE.to ?? []),
          enter: STATE.enter ?? null,
          exit: STATE.exit ?? null,
          update: STATE.update ?? null
        })
      );
    }
    if (!COMPILED.has(initial)) {
      throw new RangeError(`StateMachine initial state ${initial} is not defined.`);
    }
    for (const [NAME, STATE] of COMPILED) {
      for (const TARGET of STATE.to) {
        if (!COMPILED.has(TARGET)) {
          throw new RangeError(`StateMachine ${NAME} leads to undefined state ${TARGET}.`);
        }
      }
    }
    this.field = field;
    this.initial = initial;
    this.#states = COMPILED;
    Object.freeze(this);
  }
  /** host의 현재 상태 이름. */
  state(host) {
    return host[this.field];
  }
  /** host를 initial 상태로 두고 그 enter를 실행합니다. */
  start(host, context) {
    host[this.field] = this.initial;
    this.#states.get(this.initial).enter?.(host, context);
  }
  /**
   * 현재 상태의 to에 있는 상태로만 옮깁니다: exit → 필드 변경 → enter. enter 안에서 다시 전이할 수 있습니다.
   * @returns {string} 옮긴 뒤 상태
   */
  transition(host, to, context) {
    const FROM = host[this.field], CURRENT = this.#states.get(FROM);
    if (!CURRENT) {
      throw new RangeError(`StateMachine host is in undefined state ${FROM}.`);
    }
    if (!CURRENT.to.has(to)) {
      throw new RangeError(`StateMachine cannot go from ${FROM} to ${to}.`);
    }
    CURRENT.exit?.(host, context);
    host[this.field] = to;
    this.#states.get(to).enter?.(host, context);
    return host[this.field];
  }
  /**
   * 현재 상태의 update를 한 번 실행합니다. update가 상태 이름을 돌려주면 그 상태로 전이합니다.
   * 같은 tick에 새 상태의 update는 실행하지 않습니다.
   * @returns {string} 실행 뒤 상태
   */
  update(host, context) {
    const STATE = this.#states.get(host[this.field]);
    if (!STATE) {
      throw new RangeError(`StateMachine host is in undefined state ${host[this.field]}.`);
    }
    const NEXT = STATE.update?.(host, context);
    if (typeof NEXT === "string") {
      this.transition(host, NEXT, context);
    }
    return host[this.field];
  }
};
export {
  ActionSequences,
  BehaviorTree,
  BreakGauge,
  RechargingPool,
  StateMachine,
  ACTION_API as action,
  GUARD_API as guard,
  SELECTOR_API as selector
};
