// modules/deterministic/cow-component.js
var NUMERIC_ARRAYS = /* @__PURE__ */ new Set([
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array
]);
function createCowComponent({ capacity, width = 1, blockSize = 32, ArrayType: arrayType = Float64Array }) {
  if (!NUMERIC_ARRAYS.has(arrayType)) {
    throw new TypeError("ArrayType must be a numeric TypedArray constructor");
  }
  const BYTE_LENGTH = capacity * width * arrayType.BYTES_PER_ELEMENT;
  for (const SIZE of [capacity, width, blockSize, BYTE_LENGTH]) {
    if (!Number.isSafeInteger(SIZE) || SIZE < 1) {
      throw new RangeError("Component dimensions and byte length must be positive safe integers");
    }
  }
  let owner = {};
  let blocks = Array.from({ length: Math.ceil(capacity / blockSize) }, (_unused, index) => ({
    owner,
    values: new arrayType(Math.min(blockSize, capacity - index * blockSize) * width)
  }));
  const TABLES = /* @__PURE__ */ new WeakMap();
  let copiedBlocks = 0;
  let copiedBytes = 0;
  function saved(handle) {
    const TABLE = TABLES.get(handle);
    if (!TABLE) {
      throw new TypeError("Expected a snapshot from this component");
    }
    return TABLE;
  }
  function offset(id, field) {
    if (!Number.isInteger(id) || id < 0 || id >= capacity || !Number.isInteger(field) || field < 0 || field >= width) {
      throw new RangeError("Component slot or field out of range");
    }
    return id % blockSize * width + field;
  }
  return {
    byteLength: BYTE_LENGTH,
    /** 현재 슬롯의 숫자 하나를 읽습니다. */
    get(id, field = 0) {
      const OFFSET = offset(id, field);
      return blocks[Math.floor(id / blockSize)].values[OFFSET];
    },
    /** 최초 쓰기에만 복사합니다. 값의 반올림과 범위 변환은 지정한 TypedArray 규칙을 따릅니다. */
    set(id, field, value) {
      const OFFSET = offset(id, field);
      if (typeof value !== "number") {
        throw new TypeError("Component value must be a number");
      }
      const INDEX = Math.floor(id / blockSize);
      if (!owner) {
        blocks = blocks.slice();
        owner = {};
      }
      let block = blocks[INDEX];
      if (block.owner !== owner) {
        block = { owner, values: block.values.slice() };
        blocks[INDEX] = block;
        copiedBlocks++;
        copiedBytes += block.values.byteLength;
      }
      block.values[OFFSET] = value;
    },
    /** 이 인스턴스에서만 유효한 불변 핸들입니다. 전송에는 copyValues를 사용하세요. */
    snapshot() {
      const HANDLE = Object.freeze({});
      TABLES.set(HANDLE, blocks);
      owner = null;
      return HANDLE;
    },
    /** 복원 직후의 첫 쓰기도 새 분기입니다. 같은 핸들로 여러 번 재실행할 수 있습니다. */
    restore(handle) {
      blocks = saved(handle);
      owner = null;
    },
    /** 합류 요청 등에서 보관 중인 시점의 전체 값을 슬롯 순으로 독립 복사합니다. */
    copyValues(handle) {
      const RESULT = new arrayType(capacity * width);
      let start = 0;
      for (const BLOCK of saved(handle)) {
        RESULT.set(BLOCK.values, start);
        start += BLOCK.values.length;
      }
      return RESULT;
    },
    /** 누적 COW 복사량입니다. 참조 표와 전송용 복사는 제외하며 롤백해도 감소하지 않습니다. */
    get copiedBlocks() {
      return copiedBlocks;
    },
    get copiedBytes() {
      return copiedBytes;
    }
  };
}

// modules/deterministic/utilities.js
var COMPARE_IDS = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function integer(value, name, min = 0, max = 4294967295) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name);
  }
  return value;
}
function bytes(value, name = "bytes") {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  throw new TypeError(`${name} must be Uint8Array or ArrayBuffer`);
}
function equalBytes(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
var ByteBuffer = class {
  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(integer(capacity, "capacity", 1, 2147483647));
    this.length = 0;
  }
  reset() {
    this.length = 0;
    return this;
  }
  /** 뒤에 `size` bytes를 쓸 자리를 확보하고 쓰기 시작 위치를 돌려줍니다. 길이는 쓰는 쪽이 늘립니다. */
  reserve(size) {
    const END = this.length + size;
    if (END > this.bytes.length) {
      const NEXT = new Uint8Array(Math.max(END, this.bytes.length * 2));
      NEXT.set(this.bytes.subarray(0, this.length));
      this.bytes = NEXT;
    }
    return this.length;
  }
  write(data) {
    const DATA = bytes(data);
    const AT = this.reserve(DATA.length);
    this.bytes.set(DATA, AT);
    this.length += DATA.length;
    return this;
  }
  /** 쓴 범위의 보기. 다음 reset·write 전까지만 유효합니다. */
  view() {
    return this.bytes.subarray(0, this.length);
  }
  /** 쓴 범위의 독립 복사본. */
  copy() {
    return this.bytes.slice(0, this.length);
  }
  /**
   * 쓴 범위를 소유권째 넘기고 버퍼는 같은 크기의 새 공간으로 바꿉니다(복사 없음).
   * 남는 공간이 쓴 길이의 1/8보다 크면 보관 메모리를 아끼려고 copy()와 같이 복사합니다.
   */
  take() {
    const LENGTH = this.length;
    this.length = 0;
    if (this.bytes.length - LENGTH > LENGTH >> 3) {
      return this.bytes.slice(0, LENGTH);
    }
    const TAKEN = this.bytes.subarray(0, LENGTH);
    this.bytes = new Uint8Array(this.bytes.length);
    return TAKEN;
  }
};
function saveSnapshot(adapter, buffer) {
  adapter.saveInto(buffer.reset());
  return buffer.view();
}
function hashBytes(value, seed = 2166136261) {
  let h = seed >>> 0;
  const DATA = bytes(value);
  for (let i = 0; i < DATA.length; i++) {
    h = Math.imul(h ^ DATA[i], 16777619) >>> 0;
  }
  return h;
}
function statelessRandom(seed, eventId) {
  let x = (seed ^ Math.imul(integer(eventId, "eventId"), 2654435769)) >>> 0;
  x = Math.imul(x ^ x >>> 16, 2246822507);
  x = Math.imul(x ^ x >>> 13, 3266489909);
  return (x ^ x >>> 16) >>> 0;
}
var SeededPRNG = class {
  constructor(seed = 1) {
    this.state = integer(seed, "seed") >>> 0;
  }
  nextUint32() {
    this.state = this.state + 1831565813 >>> 0;
    let t = this.state;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return (t ^ t >>> 14) >>> 0;
  }
  nextInt(bound) {
    integer(bound, "bound", 1, 4294967296);
    const LIMIT = Math.floor(4294967296 / bound) * bound;
    let x;
    do {
      x = this.nextUint32();
    } while (x >= LIMIT);
    return x % bound;
  }
};
var SIGNED = (x) => integer(x, "fixed-point result", -2147483648, 2147483647);
var FIXED_POINT = Object.freeze({
  scale: 1024,
  fromNumber: (x) => SIGNED(Math.round(x * 1024)),
  toNumber: (x) => SIGNED(x) / 1024,
  add: (a, b) => SIGNED(SIGNED(a) + SIGNED(b)),
  sub: (a, b) => SIGNED(SIGNED(a) - SIGNED(b)),
  mul: (a, b) => {
    SIGNED(a);
    SIGNED(b);
    const PRODUCT = a * b;
    if (Number.isSafeInteger(PRODUCT)) {
      return SIGNED(Math.trunc(PRODUCT / 1024) || 0);
    }
    return SIGNED(Number(BigInt(a) * BigInt(b) / 1024n));
  },
  div: (a, b) => {
    if (SIGNED(b) === 0) {
      throw new RangeError("fixed-point division by zero");
    }
    return SIGNED(Math.trunc(SIGNED(a) * 1024 / b) || 0);
  }
});

// modules/deterministic/pseudo-random-distribution.js
var UINT32_RANGE = 4294967296;
var MIN_POSITIVE_PROBABILITY = 1e-4;
var TAIL_CUTOFF = 1e-16;
var MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
var COEFFICIENT_CACHE = /* @__PURE__ */ new Map([
  [0, 0],
  [1, 1]
]);
function validateProbability(probability) {
  if (typeof probability !== "number" || !Number.isFinite(probability) || probability < 0 || probability > 1 || probability > 0 && probability < MIN_POSITIVE_PROBABILITY) {
    throw new RangeError("probability must be 0 or between 0.0001 and 1");
  }
  return probability;
}
function meanWait(coefficient) {
  let survival = 1;
  let mean = 1;
  for (let failures = 1; survival > TAIL_CUTOFF; failures++) {
    const HAZARD = Math.min(1, failures * coefficient);
    if (HAZARD === 1) {
      break;
    }
    survival *= 1 - HAZARD;
    mean += survival;
  }
  return mean;
}
function coefficientFor(probability) {
  if (COEFFICIENT_CACHE.has(probability)) {
    return COEFFICIENT_CACHE.get(probability);
  }
  const TARGET_MEAN = 1 / probability;
  let low = 0;
  let high = 1;
  for (let iteration = 0; iteration < 64; iteration++) {
    const MID = (low + high) / 2;
    if (meanWait(MID) > TARGET_MEAN) {
      low = MID;
    } else {
      high = MID;
    }
  }
  const COEFFICIENT = (low + high) / 2;
  COEFFICIENT_CACHE.set(probability, COEFFICIENT);
  return COEFFICIENT;
}
function createWaitDistribution(coefficient, failures) {
  const MAX_WAIT = Math.max(1, Math.ceil(1 / coefficient) - failures);
  const THRESHOLDS = [];
  const WAITS = [];
  let survival = 1;
  let cumulative = 0;
  let previousThreshold = 0;
  let terminalWait = 0;
  for (let wait = 1; wait <= MAX_WAIT; wait++) {
    const HAZARD = Math.min(1, (failures + wait) * coefficient);
    cumulative += survival * HAZARD;
    survival *= 1 - HAZARD;
    const THRESHOLD = Math.ceil(cumulative * UINT32_RANGE);
    if (THRESHOLD > previousThreshold && THRESHOLD < UINT32_RANGE) {
      THRESHOLDS.push(THRESHOLD);
      WAITS.push(wait);
    }
    if (THRESHOLD >= UINT32_RANGE || HAZARD === 1) {
      terminalWait = wait;
      break;
    }
    previousThreshold = THRESHOLD;
  }
  if (terminalWait === 0) {
    throw new RangeError("probability distribution exceeds the supported counter range");
  }
  return {
    thresholds: new Uint32Array(THRESHOLDS),
    waits: new Uint32Array(WAITS),
    terminalWait
  };
}
function sampleWait(distribution, rng) {
  const RANDOM = integer(rng.nextUint32(), "rng.nextUint32", 0, 4294967295);
  let low = 0;
  let high = distribution.thresholds.length;
  while (low < high) {
    const MID = Math.floor((low + high) / 2);
    if (RANDOM < distribution.thresholds[MID]) {
      high = MID;
    } else {
      low = MID + 1;
    }
  }
  return low < distribution.waits.length ? distribution.waits[low] : distribution.terminalWait;
}
function captureRandomState(rng) {
  const STATE_DESCRIPTOR = Object.getOwnPropertyDescriptor(rng, "state");
  if (!STATE_DESCRIPTOR || !Object.hasOwn(STATE_DESCRIPTOR, "value") || !STATE_DESCRIPTOR.writable) {
    throw new TypeError("resumable jobs require rng.state to be a writable own property");
  }
  return integer(STATE_DESCRIPTOR.value, "rng.state", 0, 4294967295);
}
function parseDistributionState(state) {
  const STATE_KEYS = ["version", "probability", "consecutiveFailures", "pendingTrials"];
  if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).length !== STATE_KEYS.length || !STATE_KEYS.every((key) => Object.hasOwn(state, key))) {
    throw new TypeError("state must be a captured pseudo-random distribution state");
  }
  if (state.version !== 1) {
    throw new RangeError("unsupported pseudo-random distribution state version");
  }
  const PROBABILITY = validateProbability(state.probability);
  const FAILURES = integer(state.consecutiveFailures, "consecutiveFailures", 0, MAX_SAFE_INTEGER);
  const PENDING_TRIALS = integer(state.pendingTrials, "pendingTrials", 0, MAX_SAFE_INTEGER);
  const COEFFICIENT = coefficientFor(PROBABILITY);
  if ((PROBABILITY === 0 || PROBABILITY === 1) && PENDING_TRIALS !== 0 || PENDING_TRIALS > 0 && FAILURES === 0 || PROBABILITY > 0 && PROBABILITY < 1 && PENDING_TRIALS > Math.max(1, Math.ceil(1 / COEFFICIENT) - FAILURES)) {
    throw new RangeError("state contains an invalid pending wait");
  }
  const DISTRIBUTION = PROBABILITY > 0 && PROBABILITY < 1 ? createWaitDistribution(COEFFICIENT, 0) : null;
  const CONDITIONED_DISTRIBUTION = PROBABILITY > 0 && PROBABILITY < 1 && FAILURES > 0 && PENDING_TRIALS === 0 ? createWaitDistribution(COEFFICIENT, FAILURES) : null;
  return {
    probability: PROBABILITY,
    coefficient: COEFFICIENT,
    distribution: DISTRIBUTION,
    conditionedDistribution: CONDITIONED_DISTRIBUTION,
    failures: FAILURES,
    pendingTrials: PENDING_TRIALS
  };
}
var PseudoRandomDistribution = class {
  #coefficient = 0;
  #distribution = null;
  #conditionedDistribution = null;
  #failures = 0;
  #pendingTrials = 0;
  #probability = 0;
  #rng;
  #closed = false;
  #activeJob = null;
  /**
   * @param {{ probability: number; rng: { nextUint32(): number } }} options 확률은 0 또는 0.0001~1이어야 합니다.
   */
  constructor(options) {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("options must be an object");
    }
    const RNG = options.rng;
    if (!RNG || typeof RNG.nextUint32 !== "function") {
      throw new TypeError("rng.nextUint32 must be a function");
    }
    this.#rng = RNG;
    this.#configureProbability(options.probability);
  }
  get probability() {
    this.#assertOpen();
    return this.#probability;
  }
  get consecutiveFailures() {
    this.#assertOpen();
    return this.#failures;
  }
  /** 성공하면 true를 반환합니다. */
  roll() {
    return this.rollMany(1) === 1;
  }
  /**
   * 성공 사이의 실패 간격을 건너뛰며 배치의 성공 횟수를 계산합니다.
   * 처리량은 실제 표본 성공 횟수와 누적분포 조회 비용에 비례합니다.
   */
  rollMany(draws) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    integer(draws, "draws", 0, MAX_SAFE_INTEGER);
    return this.#consumeTrials(draws, MAX_SAFE_INTEGER);
  }
  /** 성공 건수만 집계하고 고정 작업 단위로 진행할 수 있는 batch job을 만듭니다. */
  createRollJob(draws) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    integer(draws, "draws", 0, MAX_SAFE_INTEGER);
    captureRandomState(this.#rng);
    return this.#createRollJobCursor({
      totalTrials: draws,
      processedTrials: 0,
      remainingTrials: draws,
      successes: 0
    });
  }
  /** snapshot의 PRD 상태, 난수 진행, 추첨 cursor와 성공 누계를 함께 복원합니다. */
  restoreRollJob(state) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    const STATE_KEYS = [
      "version",
      "totalTrials",
      "processedTrials",
      "remainingTrials",
      "successes",
      "distributionState",
      "rngState"
    ];
    if (!state || typeof state !== "object" || Array.isArray(state) || Object.keys(state).length !== STATE_KEYS.length || !STATE_KEYS.every((key) => Object.hasOwn(state, key))) {
      throw new TypeError("state must be a captured pseudo-random distribution job state");
    }
    if (state.version !== 1) {
      throw new RangeError("unsupported pseudo-random distribution job state version");
    }
    const TOTAL_TRIALS = integer(state.totalTrials, "totalTrials", 0, MAX_SAFE_INTEGER);
    const PROCESSED_TRIALS = integer(state.processedTrials, "processedTrials", 0, TOTAL_TRIALS);
    const REMAINING_TRIALS = integer(state.remainingTrials, "remainingTrials", 0, TOTAL_TRIALS);
    const SUCCESSES = integer(state.successes, "successes", 0, PROCESSED_TRIALS);
    if (REMAINING_TRIALS !== TOTAL_TRIALS - PROCESSED_TRIALS) {
      throw new RangeError("job state has inconsistent trial counters");
    }
    const DISTRIBUTION_STATE = parseDistributionState(state.distributionState);
    const RNG_STATE = integer(state.rngState, "rngState", 0, 4294967295);
    captureRandomState(this.#rng);
    this.#rng.state = RNG_STATE;
    this.#applyDistributionState(DISTRIBUTION_STATE);
    return this.#createRollJobCursor({
      totalTrials: TOTAL_TRIALS,
      processedTrials: PROCESSED_TRIALS,
      remainingTrials: REMAINING_TRIALS,
      successes: SUCCESSES
    });
  }
  /**
   * 실패 이력을 지우지 않고 장기 평균 확률을 변경합니다.
   * 이전 확률에서 뽑아 둔 대기는 버리고 다음 추첨 때 보존된 실패 횟수에
   * 조건부인 새 대기를 표본화합니다.
   */
  setProbability(probability) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    const NEXT_PROBABILITY = validateProbability(probability);
    if (NEXT_PROBABILITY === this.#probability) {
      return;
    }
    this.#configureProbability(NEXT_PROBABILITY);
    this.#pendingTrials = 0;
  }
  /** PRD 상태를 저장합니다. 호출자가 소유한 RNG 상태는 별도로 저장해야 합니다. */
  capture() {
    this.#assertOpen();
    this.#assertNoActiveJob();
    return this.#captureState();
  }
  /** 저장한 PRD 상태를 복원합니다. RNG 스트림은 호출자가 별도로 복원해야 합니다. */
  restore(state) {
    this.#assertOpen();
    this.#assertNoActiveJob();
    this.#applyDistributionState(parseDistributionState(state));
  }
  /** 난수 스트림을 되감지 않고 실패 이력과 표본 대기를 지웁니다. */
  reset() {
    this.#assertOpen();
    this.#assertNoActiveJob();
    this.#failures = 0;
    this.#pendingTrials = 0;
    this.#conditionedDistribution = null;
  }
  /** 인스턴스가 보유한 참조를 해제합니다. 여러 번 호출해도 안전합니다. */
  dispose() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#activeJob = null;
    this.#rng = null;
    this.#distribution = null;
    this.#conditionedDistribution = null;
    this.#pendingTrials = 0;
    this.#failures = 0;
  }
  #configureProbability(probability) {
    const NEXT_PROBABILITY = validateProbability(probability);
    const COEFFICIENT = coefficientFor(NEXT_PROBABILITY);
    const DISTRIBUTION = NEXT_PROBABILITY > 0 && NEXT_PROBABILITY < 1 ? createWaitDistribution(COEFFICIENT, 0) : null;
    const CONDITIONED_DISTRIBUTION = NEXT_PROBABILITY > 0 && NEXT_PROBABILITY < 1 && this.#failures > 0 ? createWaitDistribution(COEFFICIENT, this.#failures) : null;
    this.#probability = NEXT_PROBABILITY;
    this.#coefficient = COEFFICIENT;
    this.#distribution = DISTRIBUTION;
    this.#conditionedDistribution = CONDITIONED_DISTRIBUTION;
  }
  #sampleNextSuccessWait() {
    if (this.#failures * this.#coefficient >= 1) {
      return 1;
    }
    const DISTRIBUTION = this.#failures === 0 ? this.#distribution : this.#conditionedDistribution;
    if (!DISTRIBUTION) {
      throw new Error("conditioned wait distribution is unavailable");
    }
    const WAIT = sampleWait(DISTRIBUTION, this.#rng);
    if (this.#failures > 0) {
      this.#conditionedDistribution = null;
    }
    return WAIT;
  }
  #consumeTrials(draws, maxIntervals, includeProgress = false) {
    if (draws === 0) {
      return includeProgress ? { trialsConsumed: 0, successes: 0, unitsUsed: 0 } : 0;
    }
    if (this.#probability === 0) {
      this.#addFailures(draws);
      return includeProgress ? { trialsConsumed: draws, successes: 0, unitsUsed: 1 } : 0;
    }
    if (this.#probability === 1) {
      this.#failures = 0;
      this.#pendingTrials = 0;
      this.#conditionedDistribution = null;
      return includeProgress ? { trialsConsumed: draws, successes: draws, unitsUsed: 1 } : draws;
    }
    let remaining = draws;
    let successes = 0;
    let unitsUsed = 0;
    while (remaining > 0 && unitsUsed < maxIntervals) {
      unitsUsed++;
      if (this.#pendingTrials === 0) {
        this.#pendingTrials = this.#sampleNextSuccessWait();
      }
      if (this.#pendingTrials > remaining) {
        this.#pendingTrials -= remaining;
        this.#addFailures(remaining);
        remaining = 0;
        break;
      }
      remaining -= this.#pendingTrials;
      this.#pendingTrials = 0;
      this.#failures = 0;
      this.#conditionedDistribution = null;
      successes++;
    }
    return includeProgress ? { trialsConsumed: draws - remaining, successes, unitsUsed } : successes;
  }
  #createRollJobCursor(progress) {
    const TOKEN = {};
    this.#activeJob = TOKEN;
    const TOTAL_TRIALS = progress.totalTrials;
    let processedTrials = progress.processedTrials;
    let remainingTrials = progress.remainingTrials;
    let successes = progress.successes;
    let closed = false;
    let terminalStepPending = remainingTrials === 0;
    let finalState = null;
    const MAKE_STATE = () => Object.freeze({
      version: 1,
      totalTrials: TOTAL_TRIALS,
      processedTrials,
      remainingTrials,
      successes,
      distributionState: this.#captureState(),
      rngState: captureRandomState(this.#rng)
    });
    const ASSERT_ACTIVE = () => {
      this.#assertOpen();
      if (closed || this.#activeJob !== TOKEN) {
        throw new Error("PseudoRandomDistribution job is no longer active");
      }
    };
    const RELEASE = () => {
      if (this.#activeJob === TOKEN) {
        this.#activeJob = null;
      }
    };
    const FINISH = () => {
      RELEASE();
      finalState = MAKE_STATE();
    };
    if (remainingTrials === 0) {
      FINISH();
    }
    return Object.freeze({
      step: (maxUnits) => {
        if (closed) {
          throw new Error("PseudoRandomDistribution job is disposed");
        }
        integer(maxUnits, "maxUnits", 1, MAX_SAFE_INTEGER);
        if (remainingTrials === 0) {
          const UNITS_USED = terminalStepPending ? 1 : 0;
          terminalStepPending = false;
          return Object.freeze({
            done: true,
            unitsUsed: UNITS_USED,
            processedTrials,
            remainingTrials,
            successes
          });
        }
        ASSERT_ACTIVE();
        const RESULT = this.#consumeTrials(remainingTrials, maxUnits, true);
        if (RESULT.trialsConsumed < 1 || RESULT.unitsUsed < 1) {
          throw new Error("PseudoRandomDistribution job step made no progress");
        }
        processedTrials += RESULT.trialsConsumed;
        remainingTrials -= RESULT.trialsConsumed;
        successes += RESULT.successes;
        const DONE = remainingTrials === 0;
        if (DONE) {
          terminalStepPending = false;
          FINISH();
        }
        return Object.freeze({
          done: DONE,
          unitsUsed: RESULT.unitsUsed,
          processedTrials,
          remainingTrials,
          successes
        });
      },
      capture: () => {
        if (closed) {
          throw new Error("PseudoRandomDistribution job is disposed");
        }
        if (finalState) {
          return finalState;
        }
        ASSERT_ACTIVE();
        return MAKE_STATE();
      },
      dispose: () => {
        if (closed) {
          return;
        }
        RELEASE();
        closed = true;
        finalState = null;
      },
      get done() {
        return remainingTrials === 0;
      },
      get processedTrials() {
        return processedTrials;
      },
      get remainingTrials() {
        return remainingTrials;
      },
      get successes() {
        return successes;
      }
    });
  }
  #captureState() {
    return Object.freeze({
      version: 1,
      probability: this.#probability,
      consecutiveFailures: this.#failures,
      pendingTrials: this.#pendingTrials
    });
  }
  #applyDistributionState(state) {
    this.#probability = state.probability;
    this.#coefficient = state.coefficient;
    this.#distribution = state.distribution;
    this.#conditionedDistribution = state.conditionedDistribution;
    this.#failures = state.failures;
    this.#pendingTrials = state.pendingTrials;
  }
  #addFailures(count) {
    if (count > MAX_SAFE_INTEGER - this.#failures) {
      throw new RangeError("consecutiveFailures exceeds the safe integer range");
    }
    this.#failures += count;
  }
  #assertOpen() {
    if (this.#closed) {
      throw new Error("PseudoRandomDistribution is disposed");
    }
  }
  #assertNoActiveJob() {
    if (this.#activeJob !== null) {
      throw new Error("dispose or finish the resumable job before using the PRD directly");
    }
  }
};

// modules/deterministic/value-codec.js
var TYPED_KINDS = [
  [Int8Array, "getInt8", "setInt8", 1],
  [Int16Array, "getInt16", "setInt16", 2],
  [Uint16Array, "getUint16", "setUint16", 2],
  [Int32Array, "getInt32", "setInt32", 4],
  [Uint32Array, "getUint32", "setUint32", 4],
  [Float32Array, "getFloat32", "setFloat32", 4],
  [Float64Array, "getFloat64", "setFloat64", 8]
];
var FLOAT_KIND_START = 5;
var SCRATCH_LIMIT = 8 * 1024 * 1024;
var LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
function typedKindOf(value) {
  if (!ArrayBuffer.isView(value)) {
    return -1;
  }
  for (let i = 0; i < TYPED_KINDS.length; i++) {
    if (value instanceof TYPED_KINDS[i][0]) {
      return i;
    }
  }
  return -1;
}
function bulkTyped(value, kind) {
  if (kind < FLOAT_KIND_START) {
    return true;
  }
  for (let i = 0; i < value.length; i++) {
    const ELEMENT = value[i];
    if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
      return false;
    }
  }
  return true;
}
function createValueCodec({
  format = "binary",
  maxBytes = 16 * 1024 * 1024,
  maxDepth = 128,
  maxEntries = 1e6,
  omitUndefined = false
} = {}) {
  if (!["binary", "json"].includes(format)) {
    throw new TypeError("Unknown codec format");
  }
  if (typeof omitUndefined !== "boolean") {
    throw new TypeError("omitUndefined must be boolean");
  }
  function keysOf(value) {
    const KEYS = Object.keys(value);
    if (omitUndefined) {
      let kept = 0;
      for (let i = 0; i < KEYS.length; i++) {
        if (value[KEYS[i]] !== void 0) {
          KEYS[kept++] = KEYS[i];
        }
      }
      KEYS.length = kept;
    }
    for (let i = 1; i < KEYS.length; i++) {
      if (!(KEYS[i - 1] < KEYS[i])) {
        return KEYS.sort();
      }
    }
    return KEYS;
  }
  for (const LIMIT of [maxBytes, maxDepth, maxEntries]) {
    if (!Number.isSafeInteger(LIMIT) || LIMIT < 1) {
      throw new RangeError("Invalid codec limit");
    }
  }
  const ENCODER2 = new TextEncoder(), DECODER2 = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true
  });
  let textScratch = new Uint8Array(0);
  function decodeText(bytes2) {
    if (typeof SharedArrayBuffer !== "function" || !(bytes2.buffer instanceof SharedArrayBuffer)) {
      return DECODER2.decode(bytes2);
    }
    if (bytes2.byteLength > SCRATCH_LIMIT) {
      return DECODER2.decode(bytes2.slice());
    }
    if (textScratch.length < bytes2.byteLength) {
      textScratch = new Uint8Array(Math.min(SCRATCH_LIMIT, Math.max(bytes2.byteLength, textScratch.length * 2)));
    }
    textScratch.set(bytes2);
    return DECODER2.decode(textScratch.subarray(0, bytes2.byteLength));
  }
  function normalize(value, depth = 0, seen = /* @__PURE__ */ new Set(), budget = {
    count: 0
  }) {
    if (depth > maxDepth || ++budget.count > maxEntries) {
      throw new RangeError("Value codec budget exceeded");
    }
    if (value === null || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new TypeError("Finite numbers required");
      }
      return Object.is(value, -0) ? 0 : value;
    }
    if (typeof value === "string") {
      if (DECODER2.decode(ENCODER2.encode(value)) !== value) {
        throw new TypeError("Invalid Unicode string");
      }
      return value;
    }
    if (!value || typeof value !== "object" || seen.has(value)) {
      throw new TypeError("Unsupported or cyclic value");
    }
    seen.add(value);
    let result;
    if (value instanceof Uint8Array || typedKindOf(value) >= 0) {
      if (format === "json") {
        throw new TypeError("JSON codec does not support byte values");
      }
      result = value;
    } else if (Array.isArray(value)) {
      result = Array.from(value, (item) => normalize(item, depth + 1, seen, budget));
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
        throw new TypeError("Plain records required");
      }
      result = {};
      for (const KEY of keysOf(value)) {
        normalize(KEY, depth + 1, seen, budget);
        Object.defineProperty(result, KEY, {
          value: normalize(value[KEY], depth + 1, seen, budget),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
    }
    seen.delete(value);
    return result;
  }
  let scratch = null, encoding = false;
  const STRING_CACHE = /* @__PURE__ */ new Map();
  let cachedStringBytes = 0;
  function stringBytes(value) {
    let data = STRING_CACHE.get(value);
    if (data) {
      return data;
    }
    for (let i = 0; i < value.length; i++) {
      const C = value.charCodeAt(i);
      if (C >= 55296 && C <= 56319) {
        const NEXT = value.charCodeAt(++i);
        if (!(NEXT >= 56320 && NEXT <= 57343)) {
          throw new TypeError("Invalid Unicode string");
        }
      } else if (C >= 56320 && C <= 57343) {
        throw new TypeError("Invalid Unicode string");
      }
    }
    data = ENCODER2.encode(value);
    if (data.length <= 256 && STRING_CACHE.size < 1024 && cachedStringBytes + data.length <= 131072) {
      STRING_CACHE.set(value, data);
      cachedStringBytes += data.length;
    }
    return data;
  }
  function encode(value) {
    return encodeTo(value, null);
  }
  function encodeInto(value, out) {
    if (!out || typeof out.reserve !== "function") {
      throw new TypeError("encodeInto requires a ByteBuffer");
    }
    if (format === "json") {
      return out.write(encodeTo(value, null));
    }
    return encodeTo(value, out);
  }
  function encodeTo(value, out) {
    const OUT = out;
    if (format === "json") {
      const BYTES = ENCODER2.encode(JSON.stringify(normalize(value)));
      if (BYTES.length > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      return BYTES;
    }
    const NESTED = OUT ? true : encoding;
    if (!OUT) {
      encoding = true;
    }
    let bytes2 = OUT ? OUT.bytes : !NESTED && scratch ? scratch : new Uint8Array(Math.min(1024, maxBytes));
    const START = OUT ? OUT.length : 0;
    let offset = START;
    let view = new DataView(bytes2.buffer);
    let entries = 0;
    const SEEN = /* @__PURE__ */ new Set(), STRINGS = /* @__PURE__ */ new Map();
    function reserve(size) {
      if (offset - START + size > maxBytes) {
        throw new RangeError("Codec byte budget exceeded");
      }
      if (offset + size > bytes2.length) {
        const GROWN = Math.max(offset + size, bytes2.length * 2);
        const NEXT = new Uint8Array(OUT ? GROWN : Math.min(maxBytes, GROWN));
        NEXT.set(bytes2);
        bytes2 = NEXT;
        view = new DataView(bytes2.buffer);
      }
    }
    function byte(n) {
      reserve(1);
      bytes2[offset++] = n;
    }
    function length(n) {
      reserve(4);
      view.setUint32(offset, n, true);
      offset += 4;
    }
    function raw(data) {
      length(data.length);
      reserve(data.length);
      bytes2.set(data, offset);
      offset += data.length;
    }
    function variable(n) {
      while (n >= 128) {
        byte(n % 128 + 128);
        n = Math.floor(n / 128);
      }
      byte(n);
    }
    function write(v, depth = 0) {
      if (depth > maxDepth || ++entries > maxEntries) {
        throw new RangeError("Value codec budget exceeded");
      }
      if (v === null) {
        byte(0);
      } else if (v === false) {
        byte(1);
      } else if (v === true) {
        byte(2);
      } else if (typeof v === "number") {
        if (!Number.isFinite(v)) {
          throw new TypeError("Finite numbers required");
        }
        if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) {
          byte(8);
          variable(v < 0 ? -v * 2 - 1 : v * 2);
        } else {
          byte(3);
          reserve(8);
          view.setFloat64(offset, v, true);
          offset += 8;
        }
      } else if (typeof v === "string") {
        const REF = STRINGS.get(v);
        if (REF !== void 0) {
          byte(9);
          variable(REF);
        } else {
          STRINGS.set(v, STRINGS.size);
          byte(4);
          raw(stringBytes(v));
        }
      } else {
        if (!v || typeof v !== "object" || SEEN.has(v)) {
          throw new TypeError("Unsupported or cyclic value");
        }
        if (v instanceof Uint8Array) {
          byte(7);
          raw(v);
          return;
        }
        const KIND = typedKindOf(v);
        if (KIND >= 0) {
          const [, , SET, SIZE] = TYPED_KINDS[KIND];
          byte(10);
          byte(KIND);
          length(v.length);
          reserve(v.length * SIZE);
          if (LITTLE_ENDIAN && bulkTyped(v, KIND)) {
            bytes2.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), offset);
            offset += v.byteLength;
            return;
          }
          for (let i = 0; i < v.length; i++) {
            let element = v[i];
            if (KIND >= FLOAT_KIND_START) {
              if (!Number.isFinite(element)) {
                throw new TypeError("Finite numbers required");
              }
              if (element === 0) {
                element = 0;
              }
            }
            view[SET](offset, element, true);
            offset += SIZE;
          }
          return;
        }
        SEEN.add(v);
        if (Array.isArray(v)) {
          byte(5);
          length(v.length);
          for (const ITEM of v) {
            write(ITEM, depth + 1);
          }
        } else {
          const PROTOTYPE = Object.getPrototypeOf(v);
          if (PROTOTYPE !== Object.prototype && PROTOTYPE !== null) {
            throw new TypeError("Plain records required");
          }
          byte(6);
          const KEYS = keysOf(v);
          length(KEYS.length);
          for (const KEY of KEYS) {
            write(KEY, depth + 1);
            write(v[KEY], depth + 1);
          }
        }
        SEEN.delete(v);
      }
    }
    try {
      byte(82);
      byte(86);
      byte(1);
      write(value);
      if (OUT) {
        OUT.bytes = bytes2;
        OUT.length = offset;
        return OUT;
      }
      return bytes2.slice(0, offset);
    } finally {
      if (!OUT && !NESTED) {
        scratch = bytes2.length <= SCRATCH_LIMIT ? bytes2 : null;
        encoding = false;
      }
    }
  }
  function decode(input) {
    const BYTES = input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;
    if (!BYTES || BYTES.length > maxBytes) {
      throw new RangeError("Invalid codec bytes");
    }
    let result;
    if (format === "json") {
      result = normalize(JSON.parse(decodeText(BYTES)));
    } else {
      let need = function(n) {
        if (n > BYTES.length - offset) {
          throw new RangeError("Truncated codec bytes");
        }
      }, byte = function() {
        need(1);
        return BYTES[offset++];
      }, length = function() {
        need(4);
        const N = VIEW.getUint32(offset, true);
        offset += 4;
        return N;
      }, raw = function() {
        const N = length();
        need(N);
        const DATA = BYTES.subarray(offset, offset + N);
        offset += N;
        return DATA;
      }, read = function(depth = 0) {
        if (depth > maxDepth || ++entries > maxEntries) {
          throw new RangeError("Value codec budget exceeded");
        }
        const TAG2 = byte();
        if (TAG2 === 0) {
          return null;
        }
        if (TAG2 === 1) {
          return false;
        }
        if (TAG2 === 2) {
          return true;
        }
        if (TAG2 === 3) {
          need(8);
          const N2 = VIEW.getFloat64(offset, true);
          offset += 8;
          if (!Number.isFinite(N2) || Object.is(N2, -0) || Number.isInteger(N2) && N2 >= -2147483648 && N2 <= 2147483647) {
            throw new TypeError("Noncanonical number");
          }
          return N2;
        }
        if (TAG2 === 8 || TAG2 === 9) {
          let n = 0;
          let scale = 1;
          let part;
          for (let i = 0; i < 5; i++) {
            part = byte();
            n += (part & 127) * scale;
            if (n > 4294967295) {
              throw new TypeError("Integer overflow");
            }
            if (part < 128) {
              if (i && part === 0) {
                throw new TypeError("Noncanonical integer");
              }
              if (TAG2 === 9) {
                if (n >= STRINGS.length) {
                  throw new TypeError("Invalid string reference");
                }
                return STRINGS[n];
              }
              return n % 2 ? -(n + 1) / 2 : n / 2;
            }
            scale *= 128;
          }
          throw new TypeError("Invalid integer");
        }
        if (TAG2 === 4) {
          const VALUE = decodeText(raw());
          if (STRING_SET.has(VALUE)) {
            throw new TypeError("Noncanonical repeated string");
          }
          STRING_SET.add(VALUE);
          STRINGS.push(VALUE);
          return VALUE;
        }
        if (TAG2 === 7) {
          return raw().slice();
        }
        if (TAG2 === 10) {
          const KIND = byte();
          if (KIND >= TYPED_KINDS.length) {
            throw new TypeError("Invalid typed array kind");
          }
          const [TYPE2, GET, , SIZE] = TYPED_KINDS[KIND];
          const COUNT = length();
          need(COUNT * SIZE);
          if (LITTLE_ENDIAN) {
            const START = BYTES.byteOffset + offset;
            const ARRAY2 = new TYPE2(BYTES.buffer.slice(START, START + COUNT * SIZE));
            if (KIND >= FLOAT_KIND_START) {
              for (let i = 0; i < COUNT; i++) {
                const ELEMENT = ARRAY2[i];
                if (!Number.isFinite(ELEMENT) || ELEMENT === 0 && 1 / ELEMENT < 0) {
                  throw new TypeError("Noncanonical typed array number");
                }
              }
            }
            offset += COUNT * SIZE;
            return ARRAY2;
          }
          const ARRAY = new TYPE2(COUNT);
          for (let i = 0; i < COUNT; i++) {
            const ELEMENT = VIEW[GET](offset, true);
            if (KIND >= FLOAT_KIND_START && (!Number.isFinite(ELEMENT) || Object.is(ELEMENT, -0))) {
              throw new TypeError("Noncanonical typed array number");
            }
            ARRAY[i] = ELEMENT;
            offset += SIZE;
          }
          return ARRAY;
        }
        if (TAG2 !== 5 && TAG2 !== 6) {
          throw new TypeError("Invalid codec tag");
        }
        const N = length();
        if (N > maxEntries - entries) {
          throw new RangeError("Value codec budget exceeded");
        }
        if (TAG2 === 5) {
          const ARR = [];
          for (let i = 0; i < N; i++) {
            ARR.push(read(depth + 1));
          }
          return ARR;
        }
        const OBJ = {};
        let previous;
        for (let i = 0; i < N; i++) {
          const KEY = read(depth + 1);
          if (typeof KEY !== "string" || i && KEY <= previous) {
            throw new TypeError("Noncanonical record key");
          }
          if (KEY === "__proto__") {
            Object.defineProperty(OBJ, KEY, {
              value: read(depth + 1),
              enumerable: true,
              writable: true,
              configurable: true
            });
          } else {
            OBJ[KEY] = read(depth + 1);
          }
          previous = KEY;
        }
        return OBJ;
      };
      let offset = 0;
      let entries = 0;
      const STRINGS = [], STRING_SET = /* @__PURE__ */ new Set();
      const VIEW = new DataView(BYTES.buffer, BYTES.byteOffset, BYTES.byteLength);
      if (byte() !== 82 || byte() !== 86 || byte() !== 1) {
        throw new TypeError("Invalid codec header");
      }
      result = read();
      if (offset !== BYTES.length) {
        throw new TypeError("Trailing codec bytes");
      }
    }
    if (format === "json") {
      const CANONICAL = encode(result);
      if (CANONICAL.length !== BYTES.length || CANONICAL.some((v, i) => v !== BYTES[i])) {
        throw new TypeError("Noncanonical codec bytes");
      }
    }
    return result;
  }
  return Object.freeze({
    format,
    encode,
    encodeInto,
    decode
  });
}
var BINARY_CODEC = createValueCodec();
var JSON_CODEC = createValueCodec({
  format: "json"
});

// modules/_rollback-shared/protocol.js
var CHUNK_SIZE = 16384;
var MAX_TICK = 2147483646;
var DEFAULTS = {
  mode: "rollback",
  inputScheduling: "configured",
  inputSafetyMarginMs: 8,
  inputJitterMultiplier: 2,
  tickRate: 60,
  baseInputDelayTicks: 2,
  minInputDelayTicks: 0,
  maxInputDelayTicks: 8,
  rollbackWindowTicks: 12,
  stateHistorySize: 64,
  predictionPolicy: "hold",
  stallPolicy: "wait",
  tickDriftThreshold: 2,
  pacingPolicy: "hold",
  checksumInterval: 30,
  maxCatchupSteps: 4,
  adaptiveInputDelay: true,
  heartbeatMs: 100,
  adaptationIntervalMs: 1e3,
  maxSnapshotBytes: 4 * 1024 * 1024,
  maxHistoryBytes: 64 * 1024 * 1024,
  maxReplayBytes: 64 * 1024 * 1024,
  maxCommandBytes: 2048,
  maxPendingCommands: 256,
  maxQueuedBytes: 5 * 1024 * 1024,
  recoveryTimeoutMs: 1e4,
  maxRecoveryAttempts: 3,
  peerInterruptMs: 1e3,
  peerTimeoutMs: 1e4
};
var PROFILES = Object.freeze({
  action: Object.freeze({
    ...DEFAULTS
  }),
  rts: Object.freeze({
    ...DEFAULTS,
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 12,
    rollbackWindowTicks: 6,
    stateHistorySize: 32,
    predictionPolicy: "neutral",
    checksumInterval: 20
  }),
  lockstep: Object.freeze({
    ...DEFAULTS,
    mode: "lockstep",
    tickRate: 20,
    baseInputDelayTicks: 4,
    maxInputDelayTicks: 20,
    rollbackWindowTicks: 0,
    checksumInterval: 20,
    stateHistorySize: 32,
    predictionPolicy: "neutral"
  })
});
var ENCODER = new TextEncoder();
var DECODER = new TextDecoder("utf-8", {
  fatal: true
});
var TYPE = Object.freeze({
  HELLO: 1,
  INPUT: 2,
  CLOCK: 3,
  HASH: 4,
  REQUEST: 5,
  BEGIN: 6,
  CHUNK: 7,
  INPUT_RESERVATION: 8,
  INPUT_RESERVATION_ACK: 9
});
var HEADER = 12;
var SNAP_CHUNK_BYTES = CHUNK_SIZE - HEADER - 8;
var Writer = class {
  constructor(size = CHUNK_SIZE) {
    this.data = new Uint8Array(size);
    this.view = new DataView(this.data.buffer);
    this.offset = 0;
  }
  room(n) {
    if (this.offset + n > this.data.length) {
      throw new RangeError("packet capacity");
    }
  }
  u8(n) {
    this.room(1);
    this.view.setUint8(this.offset++, n);
  }
  u16(n) {
    this.room(2);
    this.view.setUint16(this.offset, n, true);
    this.offset += 2;
  }
  u32(n) {
    this.room(4);
    this.view.setUint32(this.offset, n, true);
    this.offset += 4;
  }
  i32(n) {
    this.room(4);
    this.view.setInt32(this.offset, n, true);
    this.offset += 4;
  }
  raw(b) {
    this.room(b.length);
    this.data.set(b, this.offset);
    this.offset += b.length;
  }
  finish() {
    return this.data.slice(0, this.offset);
  }
  reset() {
    this.offset = 0;
    return this;
  }
  usedBytes() {
    return this.data.subarray(0, this.offset);
  }
};
var PACKET_WRITER = new Writer();
function copyFrame(frame) {
  return {
    input: frame.input.slice(),
    commands: frame.commands.map((c) => ({
      ...c,
      payload: c.payload.slice()
    }))
  };
}
function runSimulationFrame(adapter, context) {
  const SOURCE = context.inputs, INPUTS = new Array(SOURCE.length);
  for (let i = 0; i < SOURCE.length; i++) {
    const FRAME = SOURCE[i];
    INPUTS[i] = {
      input: FRAME.input.slice(),
      commands: copyCommands(FRAME.commands),
      playerId: FRAME.playerId,
      predicted: !!FRAME.predicted
    };
  }
  context.inputs = INPUTS;
  return adapter.step(context);
}
function copyCommands(commands) {
  const OUT = new Array(commands.length);
  for (let i = 0; i < commands.length; i++) {
    OUT[i] = {
      ...commands[i],
      payload: commands[i].payload.slice()
    };
  }
  return OUT;
}

// modules/_rollback-shared/history.js
function assertStateBudget(next, maxBytes, snapshotBytes) {
  if (next > maxBytes) {
    throw Object.assign(new RangeError("state history byte budget"), {
      code: "history-capacity",
      requiredBytes: next,
      maxHistoryBytes: maxBytes,
      snapshotBytes
    });
  }
}
var StateHistory = class {
  constructor(size, maxBytes = 64 * 1024 * 1024) {
    this.slots = new Array(size);
    this.size = size;
    this.maxBytes = maxBytes;
    this.byteLength = 0;
  }
  get(tick) {
    const S = this.slots[tick % this.size];
    return S?.tick === tick ? S : void 0;
  }
  put(state) {
    const I = state.tick % this.size, NEXT = this.byteLength - (this.slots[I]?.bytes.length ?? 0) + state.bytes.length;
    assertStateBudget(NEXT, this.maxBytes, state.bytes.length);
    this.slots[I] = state;
    this.byteLength = NEXT;
  }
  putCopy(tick, bytes2) {
    this.put({ tick, bytes: Uint8Array.from(bytes2) });
  }
  discardBefore(tick) {
    for (let i = 0; i < this.size; i++) {
      if (this.slots[i]?.tick < tick) {
        this.byteLength -= this.slots[i].bytes.length;
        this.slots[i] = void 0;
      }
    }
  }
  invalidateAfter(tick) {
    for (let i = 0; i < this.size; i++) {
      if (this.slots[i]?.tick > tick) {
        this.byteLength -= this.slots[i].bytes.length;
        this.slots[i] = void 0;
      }
    }
  }
};

// modules/deterministic/synctest.js
var DeterminismError = class extends Error {
  constructor({ tick, checkpointTick, expected, actual, inputs }) {
    let offset = 0;
    while (offset < Math.min(expected.length, actual.length) && expected[offset] === actual[offset]) {
      offset++;
    }
    super(`Determinism mismatch at state S[${tick}], first byte ${offset}, checkpoint S[${checkpointTick}]`);
    this.name = "DeterminismError";
    this.code = "determinism-mismatch";
    this.tick = tick;
    this.checkpointTick = checkpointTick;
    this.firstDifference = offset;
    this.expectedHash = hashBytes(expected);
    this.actualHash = hashBytes(actual);
    this.expectedState = expected.slice();
    this.actualState = actual.slice();
    this.inputs = inputs.map((frame) => ({
      ...copyFrame(frame),
      playerId: frame.playerId,
      predicted: false
    }));
  }
};
function createSyncTestSession(options) {
  return new SyncTestSession(options);
}
var SyncTestSession = class {
  constructor({
    adapter,
    players,
    inputSize,
    tickRate = 60,
    initialTick = 0,
    checkDistance = 1,
    maxSnapshotBytes = 4 * 1024 * 1024,
    maxHistoryBytes = 64 * 1024 * 1024,
    now = () => globalThis.performance?.now() ?? Date.now()
  } = {}) {
    if (!adapter || ["saveInto", "load", "step", "validateSnapshot"].some((key) => typeof adapter[key] !== "function")) {
      throw new TypeError("Simulation Adapter capabilities");
    }
    if (!Array.isArray(players) || !players.length || players.length > 8 || players.some((id) => typeof id !== "string" || !id.length) || new Set(players).size !== players.length) {
      throw new TypeError("fixed player roster");
    }
    if (typeof now !== "function") {
      throw new TypeError("diagnostic clock");
    }
    this._now = now;
    this._cost = {
      forwardCostMs: 0,
      resimulationCostMs: 0,
      totalCostMs: 0
    };
    this.adapter = adapter;
    this.players = Object.freeze([...players].sort(COMPARE_IDS));
    this.inputSize = integer(inputSize, "inputSize", 1, 1024);
    this.tickRate = integer(tickRate, "tickRate", 1, 240);
    this.checkDistance = integer(checkDistance, "checkDistance", 1, 256);
    this._tick = integer(initialTick, "initialTick", 0, MAX_TICK);
    this.initialTick = this.tick;
    this.maxSnapshotBytes = integer(maxSnapshotBytes, "maxSnapshotBytes", 1, 64 * 1024 * 1024);
    integer(maxHistoryBytes, "maxHistoryBytes", 1, 2147483647);
    this._history = new StateHistory(checkDistance + 1, maxHistoryBytes);
    this._frames = /* @__PURE__ */ new Map();
    this.failure = null;
    this.closed = false;
    this.resimulatedTicks = 0;
    this.checkedTicks = 0;
    const INITIAL = this._save();
    if (INITIAL.length * (checkDistance + 1) > maxHistoryBytes) {
      throw new RangeError("synctest history byte budget");
    }
    if (adapter.validateSnapshot(INITIAL.slice(), {
      tick: this.tick
    }) !== true) {
      throw new TypeError("initial snapshot validation");
    }
    this._history.put({
      tick: this.tick,
      bytes: INITIAL
    });
  }
  get tick() {
    return this._tick;
  }
  get status() {
    return this.closed ? "closed" : this.failure ? "failed" : "running";
  }
  get metrics() {
    const ERROR = this.failure;
    const FAILURE = ERROR ? Object.freeze({
      name: ERROR.name ?? "Error",
      message: String(ERROR.message ?? ERROR),
      code: ERROR.code ?? null,
      tick: ERROR.tick ?? null,
      checkpointTick: ERROR.checkpointTick ?? null,
      firstDifference: ERROR.firstDifference ?? null,
      expectedHash: ERROR.expectedHash ?? null,
      actualHash: ERROR.actualHash ?? null
    }) : null;
    return Object.freeze({
      status: this.status,
      tick: this.tick,
      checkDistance: this.checkDistance,
      checkedTicks: this.checkedTicks,
      resimulatedTicks: this.resimulatedTicks,
      stateHash: this.closed ? null : this.getStateHash() ?? null,
      historyBytes: this._history.byteLength,
      failure: FAILURE,
      ...this._cost
    });
  }
  _save() {
    this._snapshotBuffer ??= new ByteBuffer();
    const VALUE = saveSnapshot(this.adapter, this._snapshotBuffer).slice();
    if (!VALUE.length || VALUE.length > this.maxSnapshotBytes) {
      throw new RangeError("snapshot size");
    }
    return VALUE;
  }
  _inputs(inputs) {
    if (!Array.isArray(inputs) || inputs.length !== this.players.length) {
      throw new TypeError("all local player inputs required");
    }
    const ORDERED = [...inputs].sort((a, b) => COMPARE_IDS(a.playerId, b.playerId));
    return ORDERED.map((frame, index) => {
      if (frame.playerId !== this.players[index] || bytes(frame.input).length !== this.inputSize) {
        throw new TypeError("player/inputSize");
      }
      const COMMANDS = frame.commands ?? [];
      if (!Array.isArray(COMMANDS) || COMMANDS.length > 256) {
        throw new TypeError("commands");
      }
      const SORTED = [...COMMANDS].sort((a, b) => a.sequence - b.sequence);
      let previous = 0;
      for (const COMMAND of SORTED) {
        integer(COMMAND.sequence, "command sequence", 1);
        if (COMMAND.sequence <= previous || COMMAND.executeTick !== this.tick) {
          throw new TypeError("command ordering/executeTick");
        }
        const PAYLOAD = bytes(COMMAND.payload);
        if (!PAYLOAD.length || PAYLOAD.length > 15360) {
          throw new RangeError("command payload");
        }
        previous = COMMAND.sequence;
      }
      return {
        ...copyFrame({
          input: bytes(frame.input),
          commands: SORTED
        }),
        playerId: frame.playerId,
        predicted: false
      };
    });
  }
  advance(inputs) {
    if (this.closed) {
      throw new Error("sync test closed");
    }
    if (this.failure) {
      throw this.failure;
    }
    integer(this.tick + 1, "tick limit", 0, MAX_TICK);
    const FRAMES = this._inputs(inputs), BEFORE = this._history.get(this.tick), FRAME_TICK = this.tick;
    let forward = BEFORE.bytes;
    const STARTED = this._now();
    let replayStarted;
    try {
      runSimulationFrame(this.adapter, {
        tick: FRAME_TICK,
        tickRate: this.tickRate,
        inputs: FRAMES,
        resimulating: false,
        synctesting: true
      });
      const NEXT = this._save();
      this._history.put({
        tick: FRAME_TICK + 1,
        bytes: NEXT
      });
      forward = NEXT;
      this._frames.set(FRAME_TICK, FRAMES);
      this._tick++;
      replayStarted = this._now();
      this._cost.forwardCostMs += Math.max(0, replayStarted - STARTED);
      const FROM = Math.max(this.initialTick, this.tick - this.checkDistance);
      this.adapter.load(this._history.get(FROM).bytes.slice());
      for (let tick = FROM; tick < this.tick; tick++) {
        const INPUT = this._frames.get(tick);
        runSimulationFrame(this.adapter, {
          tick,
          tickRate: this.tickRate,
          inputs: INPUT,
          resimulating: true,
          synctesting: true
        });
        const ACTUAL = this._save(), EXPECTED = this._history.get(tick + 1).bytes;
        this.resimulatedTicks++;
        if (!equalBytes(ACTUAL, EXPECTED)) {
          throw new DeterminismError({
            tick: tick + 1,
            checkpointTick: FROM,
            expected: EXPECTED,
            actual: ACTUAL,
            inputs: INPUT
          });
        }
      }
      this.checkedTicks++;
      for (const TICK of this._frames.keys()) {
        if (TICK < FROM) {
          this._frames.delete(TICK);
        }
      }
    } catch (error) {
      this.failure = error;
      throw error;
    } finally {
      try {
        this.adapter.load(forward.slice());
      } catch (error) {
        if (this.failure) {
          this.failure.restoreError = error;
        } else {
          this.failure = error;
          throw error;
        }
      } finally {
        const FINISHED = this._now();
        if (replayStarted !== void 0) {
          this._cost.resimulationCostMs += Math.max(0, FINISHED - replayStarted);
        } else {
          this._cost.forwardCostMs += Math.max(0, FINISHED - STARTED);
        }
        this._cost.totalCostMs += Math.max(0, FINISHED - STARTED);
      }
    }
    return {
      tick: this.tick,
      checkedTicks: this.checkedTicks,
      resimulatedTicks: this.resimulatedTicks
    };
  }
  getStateHash() {
    const STATE = this._history.get(this.tick);
    if (!STATE) {
      return void 0;
    }
    if (STATE.hash === void 0) {
      STATE.hash = hashBytes(STATE.bytes);
    }
    return STATE.hash;
  }
  close() {
    this.closed = true;
    this._frames.clear();
    this._history.slots.fill(void 0);
    this._history.byteLength = 0;
  }
};
function beginSyncTestBatch(frames, options) {
  if (!Array.isArray(frames)) {
    throw new TypeError("frames");
  }
  return {
    initial: saveSnapshot(options.adapter, new ByteBuffer()).slice(),
    session: createSyncTestSession(options)
  };
}
function advanceSyncTestBatch(session, frame) {
  if (frame.tick !== session.tick) {
    throw new TypeError("non-contiguous test frames");
  }
  session.advance(frame.inputs);
}
function syncTestBatchResult(session) {
  return {
    tick: session.tick,
    checkedTicks: session.checkedTicks,
    resimulatedTicks: session.resimulatedTicks,
    hash: session.getStateHash(),
    metrics: session.metrics
  };
}
function syncTestBatchFailure(session, error) {
  const FAILURE = error instanceof Error ? error : new Error(String(error));
  session.failure ??= FAILURE;
  FAILURE.syncTestMetrics = session.metrics;
  return FAILURE;
}
function checkSyncTestAbort(signal) {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) {
      throw signal.reason;
    }
    const ERROR = new Error(signal.reason === void 0 ? "Synctest aborted" : String(signal.reason));
    ERROR.name = "AbortError";
    throw ERROR;
  }
}
function runSyncTest({ frames, ...options } = {}) {
  const { initial: INITIAL, session: SESSION } = beginSyncTestBatch(frames, options);
  try {
    for (const FRAME of frames) {
      advanceSyncTestBatch(SESSION, FRAME);
    }
    return syncTestBatchResult(SESSION);
  } catch (error) {
    throw syncTestBatchFailure(SESSION, error);
  } finally {
    SESSION.close();
    options.adapter.load(INITIAL);
  }
}
async function runSyncTestAsync({
  frames,
  yieldControl = () => new Promise((resolve) => setTimeout(resolve, 0)),
  signal,
  ...options
} = {}) {
  if (typeof yieldControl !== "function") {
    throw new TypeError("yieldControl");
  }
  const { initial: INITIAL, session: SESSION } = beginSyncTestBatch(frames, options);
  try {
    checkSyncTestAbort(signal);
    for (const FRAME of frames) {
      await yieldControl();
      checkSyncTestAbort(signal);
      advanceSyncTestBatch(SESSION, FRAME);
      await yieldControl();
      checkSyncTestAbort(signal);
    }
    return syncTestBatchResult(SESSION);
  } catch (error) {
    throw syncTestBatchFailure(SESSION, error);
  } finally {
    SESSION.close();
    options.adapter.load(INITIAL);
  }
}

// modules/deterministic/tick-time.js
var STEP = 1e3;
function positiveMs(ms, name) {
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new RangeError(`${name} must be a positive integer ms`);
  }
  return ms;
}
function nonNegativeMs(ms, name) {
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new RangeError(`${name} must be a non-negative integer ms`);
  }
  return ms;
}
function counter(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return value;
}
function tickTime({ tickRate } = {}) {
  if (!Number.isSafeInteger(tickRate) || tickRate <= 0) {
    throw new RangeError("tickRate must be a positive integer");
  }
  const UNITS = (ms, name) => {
    const VALUE = ms * tickRate;
    if (!Number.isSafeInteger(VALUE)) {
      throw new RangeError(`${name} × tickRate exceeds the safe integer range`);
    }
    return VALUE;
  };
  const PERIOD = (ms) => UNITS(positiveMs(ms, "periodMs"), "periodMs");
  const EVERY = (acc, periodMs, fn, arg, once) => {
    const LIMIT = PERIOD(periodMs);
    const SUM = counter(acc, "accumulator") + STEP;
    if (SUM < LIMIT) {
      return SUM;
    }
    const COUNT = Math.floor(SUM / LIMIT);
    const CALLS = fn ? once ? 1 : COUNT : 0;
    for (let i = 0; i < CALLS; i++) {
      fn(arg);
    }
    return SUM - COUNT * LIMIT;
  };
  return Object.freeze({
    tickRate,
    /** 한 틱의 ms(1000 / tickRate, 소수 가능). 표시·보간 전용이며 시뮬레이션 판정에 쓰지 않습니다. */
    stepMs: STEP / tickRate,
    /**
     * 주기 누적값을 한 틱 진행하고 새 누적값을 돌려줍니다. 이번 틱에 주기가 n번 들어가면 `fn(arg)`를 n번 부릅니다.
     * 처음 누적값은 0이고, 0에서 시작하면 첫 실행은 periodMs가 지난 첫 틱입니다.
     */
    every: (acc, periodMs, fn, arg) => EVERY(acc, periodMs, fn, arg, false),
    /** `every`와 같은 누적값을 돌려주되 이번 틱에 여러 번 들어가도 `fn(arg)`는 한 번만 부릅니다(최신 상태만 필요한 갱신). */
    everyOnce: (acc, periodMs, fn, arg) => EVERY(acc, periodMs, fn, arg, true),
    /** 이번 틱에 주기가 몇 번 들어가는지. 같은 틱의 `every(acc, periodMs)`보다 먼저 부릅니다. */
    fires: (acc, periodMs) => Math.floor((counter(acc, "accumulator") + STEP) / PERIOD(periodMs)),
    /**
     * 조건이 맞을 때만 쓰는 쿨다운(게이지)을 한 틱 채웁니다. `charged`면 쓸 수 있고, 쓰면 `spend`가 주기만큼 빼며
     * **넘친 시간은 다음 쿨다운으로 이월**합니다. 틱 경계 때문에 쿨다운이 늘 올림되는 것(650ms가 700ms가 되는 것)을 막아
     * 평균 주기가 periodMs로 유지됩니다. 오래 기다려도 쌓이는 이월은 한 틱 미만으로 제한됩니다(몰아서 쓰는 일이 없음).
     * 처음 값은 0이고, 0에서 시작하면 periodMs가 지난 첫 틱에 `charged`가 됩니다.
     */
    charge: (acc, periodMs) => Math.min(counter(acc, "accumulator") + STEP, PERIOD(periodMs) + STEP - 1),
    /** `charge`한 값이 한 주기 이상인지(쓸 수 있는지). */
    charged: (acc, periodMs) => counter(acc, "accumulator") >= PERIOD(periodMs),
    /** 한 주기를 쓰고 남은 값(이월)을 돌려줍니다. 아직 `charged`가 아니면 RangeError입니다. */
    spend: (acc, periodMs) => {
      const LIMIT = PERIOD(periodMs);
      if (counter(acc, "accumulator") < LIMIT) {
        throw new RangeError("accumulator is not charged");
      }
      return acc - LIMIT;
    },
    /** 지속·지연·쿨다운을 시작한 "남은 시간" 값. 0ms는 이미 끝난 값(0)입니다. */
    start: (ms) => UNITS(nonNegativeMs(ms, "ms"), "ms"),
    /**
     * 남은 시간을 한 틱 줄입니다(0에서 멈춤). 이번 틱에 0이 되면 `fn(arg)`를 한 번 부릅니다.
     * 끝난 값(0)은 그대로 0이라 매 틱 불러도 됩니다. 넘친 부분은 버립니다(반복 주기는 `every`).
     */
    advance: (remaining, fn, arg) => {
      if (counter(remaining, "remaining") === 0) {
        return 0;
      }
      if (remaining > STEP) {
        return remaining - STEP;
      }
      if (fn) {
        fn(arg);
      }
      return 0;
    },
    /** 끝났거나 시작하지 않은 값인지(쿨다운이면 "다시 쓸 수 있음"). */
    done: (remaining) => counter(remaining, "remaining") === 0,
    /** 남은 ms(소수 가능). 표시 전용. */
    remainingMs: (remaining) => counter(remaining, "remaining") / tickRate,
    /** 시작한 길이 `totalMs` 중 지난 ms(소수 가능, 0~totalMs). 표시 전용. */
    elapsedMs: (remaining, totalMs) => Math.max(0, nonNegativeMs(totalMs, "totalMs") - counter(remaining, "remaining") / tickRate),
    /**
     * ms를 덮는 최소 틱 개수(올림). 틱 개수를 요구하는 외부 API·프로토콜 경계에서 한 번만 씁니다.
     * 0번 틱(시각 0)부터 세면 ms 시각을 지난 첫 틱 번호와 같습니다.
     */
    ceilTicks: (ms) => {
      const VALUE = UNITS(nonNegativeMs(ms, "ms"), "ms");
      const REST = VALUE % STEP;
      return (VALUE - REST) / STEP + (REST === 0 ? 0 : 1);
    },
    /** 틱 번호의 경과 ms(소수 가능). 표시 전용. */
    tickToMs: (tick) => counter(tick, "tick") * STEP / tickRate
  });
}

// modules/deterministic/graph-codec.js
var TAG = "$";
function isPlainObject(value) {
  if (!value || typeof value !== "object") {
    return false;
  }
  const PROTO = Object.getPrototypeOf(value);
  return PROTO === Object.prototype || PROTO === null;
}
function encodeStateGraph(root, { transform } = {}) {
  const IDS = /* @__PURE__ */ new Map();
  let nextId = 0;
  function encode(value) {
    if (value === void 0) {
      return { [TAG]: "u" };
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) {
        return value;
      }
      return { [TAG]: "n", v: Number.isNaN(value) ? "NaN" : value > 0 ? "Inf" : "-Inf" };
    }
    if (typeof value !== "object") {
      throw new TypeError("State graph cannot encode " + typeof value);
    }
    const KNOWN = IDS.get(value);
    if (KNOWN !== void 0) {
      return { [TAG]: "r", id: KNOWN };
    }
    const ID = nextId++;
    IDS.set(value, ID);
    if (Array.isArray(value)) {
      return { [TAG]: "a", id: ID, items: value.map(encode) };
    }
    if (value instanceof Map) {
      return {
        [TAG]: "m",
        id: ID,
        entries: Array.from(value, ([key, entry]) => [encode(key), encode(entry)])
      };
    }
    if (value instanceof Set) {
      return { [TAG]: "s", id: ID, items: Array.from(value, encode) };
    }
    if (!isPlainObject(value)) {
      throw new TypeError("State graph only encodes plain objects, arrays, Maps, Sets");
    }
    const SOURCE = transform ? transform(value) : value;
    const FIELDS = {};
    for (const KEY of Object.keys(SOURCE).sort()) {
      if (KEY === TAG) {
        throw new TypeError('State graph field name "$" is reserved');
      }
      FIELDS[KEY] = encode(SOURCE[KEY]);
    }
    return { [TAG]: "o", id: ID, fields: FIELDS };
  }
  return encode(root);
}
function decodeStateGraph(encoded) {
  const NODES = /* @__PURE__ */ new Map();
  function decode(value) {
    if (value === null || typeof value !== "object") {
      return value;
    }
    if (Array.isArray(value)) {
      throw new TypeError("State graph arrays must be tagged");
    }
    const VALUE_TAG = value[TAG];
    if (VALUE_TAG === void 0) {
      const OUT = {};
      for (const KEY of Object.keys(value)) {
        OUT[KEY] = decode(value[KEY]);
      }
      return OUT;
    }
    switch (VALUE_TAG) {
      case "u":
        return void 0;
      case "n":
        return value.v === "NaN" ? NaN : value.v === "Inf" ? Infinity : -Infinity;
      case "r": {
        if (!NODES.has(value.id)) {
          throw new TypeError("State graph dangling reference");
        }
        return NODES.get(value.id);
      }
      case "a": {
        const OUT = [];
        NODES.set(value.id, OUT);
        for (const ITEM of value.items) {
          OUT.push(decode(ITEM));
        }
        return OUT;
      }
      case "m": {
        const OUT = /* @__PURE__ */ new Map();
        NODES.set(value.id, OUT);
        for (const [KEY, ENTRY] of value.entries) {
          OUT.set(decode(KEY), decode(ENTRY));
        }
        return OUT;
      }
      case "s": {
        const OUT = /* @__PURE__ */ new Set();
        NODES.set(value.id, OUT);
        for (const ITEM of value.items) {
          OUT.add(decode(ITEM));
        }
        return OUT;
      }
      case "o": {
        const OUT = {};
        NODES.set(value.id, OUT);
        for (const KEY of Object.keys(value.fields)) {
          OUT[KEY] = decode(value.fields[KEY]);
        }
        return OUT;
      }
      default:
        throw new TypeError("State graph unknown tag " + VALUE_TAG);
    }
  }
  return decode(encoded);
}
function stringifyStateGraph(root, options) {
  return JSON.stringify(encodeStateGraph(root, options));
}
function parseStateGraph(text) {
  return decodeStateGraph(JSON.parse(text));
}

// modules/deterministic/replica-harness.js
function firstDiff(a, b, path) {
  if (Object.is(a, b)) {
    return null;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return { path, a, b };
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return { path, a, b };
  }
  const KEYS = /* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const KEY of [...KEYS].sort()) {
    const DIFF = firstDiff(a[KEY], b[KEY], path ? path + "." + KEY : KEY);
    if (DIFF) {
      return DIFF;
    }
  }
  return null;
}
function runReplicaEquivalence({ create, step, snapshot, events, compareEvery = 1 }) {
  if (typeof create !== "function" || typeof step !== "function" || typeof snapshot !== "function") {
    throw new TypeError("create, step, and snapshot callbacks are required");
  }
  if (!Array.isArray(events)) {
    throw new TypeError("events must be an array of per-tick event lists");
  }
  const A = create();
  const B = create();
  for (let tick = 0; tick < events.length; tick++) {
    step(A, tick, events[tick]);
    step(B, tick, events[tick]);
    if (tick % compareEvery !== 0 && tick !== events.length - 1) {
      continue;
    }
    const DIFF = firstDiff(snapshot(A), snapshot(B), "");
    if (DIFF) {
      return { ok: false, tick, diff: DIFF };
    }
  }
  return { ok: true, ticks: events.length };
}
function runRestoreEquivalence({ create, step, snapshot, restore, warmup, events }) {
  const ORIGINAL = create();
  for (let tick = 0; tick < warmup.length; tick++) {
    step(ORIGINAL, tick, warmup[tick]);
  }
  const RESTORED = restore(snapshot(ORIGINAL));
  for (let i = 0; i < events.length; i++) {
    const TICK = warmup.length + i;
    step(ORIGINAL, TICK, events[i]);
    step(RESTORED, TICK, events[i]);
    const DIFF = firstDiff(snapshot(ORIGINAL), snapshot(RESTORED), "");
    if (DIFF) {
      return { ok: false, tick: TICK, diff: DIFF };
    }
  }
  return { ok: true, ticks: warmup.length + events.length };
}
export {
  ByteBuffer,
  DeterminismError,
  PseudoRandomDistribution,
  SeededPRNG,
  SyncTestSession,
  BINARY_CODEC as binaryCodec,
  createCowComponent,
  createSyncTestSession,
  createValueCodec,
  decodeStateGraph,
  encodeStateGraph,
  FIXED_POINT as fixedPoint,
  hashBytes,
  JSON_CODEC as jsonCodec,
  parseStateGraph,
  runReplicaEquivalence,
  runRestoreEquivalence,
  runSyncTest,
  runSyncTestAsync,
  statelessRandom,
  stringifyStateGraph,
  tickTime
};
