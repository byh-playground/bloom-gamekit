// modules/metrics/protocol.js
var MetricsProtocol = class _MetricsProtocol {
  /** game·build·sessionId·matchId·category·target·action·mode에 쓰는 이름: 1~MAX_NAME_LENGTH자 문자열 */
  static isName(value) {
    return typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_LENGTH;
  }
  /** props·summary: 배열이 아닌 JSON 객체 */
  static isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }
  static toBase64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) {
      text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(text);
  }
  /** JSON.stringify replacer: Uint8Array를 `{ $bytes: base64 }`로 바꿉니다. rollback replay의 입력·초기 상태가 바이트입니다. */
  static encodeBytes(_key, value) {
    return value instanceof Uint8Array ? { [BYTES_KEY]: _MetricsProtocol.toBase64(value) } : value;
  }
  /** JSON.parse reviver: 저장된 경기 기록을 다시 계산할 때 `{ $bytes }`를 Uint8Array로 되돌립니다. */
  static reviveBytes(_key, value) {
    if (value && typeof value === "object" && typeof value[BYTES_KEY] === "string" && Object.keys(value).length === 1) {
      return Uint8Array.from(atob(value[BYTES_KEY]), (char) => char.charCodeAt(0));
    }
    return value;
  }
  /** 값 하나를 배치에 넣었을 때의 JSON 크기(UTF-8 바이트). 클라이언트·서버가 같은 식으로 상한을 잽니다. undefined는 null로 셉니다. */
  static jsonBytes(value) {
    return SIZE_ENCODER.encode(JSON.stringify(value ?? null, _MetricsProtocol.encodeBytes)).byteLength;
  }
};
var IS_NAME = MetricsProtocol.isName;
var IS_RECORD = MetricsProtocol.isRecord;
var ENCODE_BYTES = MetricsProtocol.encodeBytes;
var REVIVE_BYTES = MetricsProtocol.reviveBytes;
var JSON_BYTES = MetricsProtocol.jsonBytes;
var SCHEMA_VERSION = 3;
var EVENT_TYPES = Object.freeze(["session_start", "heartbeat", "event", "session_end"]);
var MAX_BATCH_BYTES = 1e6;
var MAX_NAME_LENGTH = 64;
var MAX_PROPS_BYTES = 2e3;
var MAX_SUMMARY_BYTES = 8e3;
var MAX_PLAYERS_BYTES = 4e3;
var MAX_REPLAY_BYTES = 9e5;
var VIEWPORT_STEPS = Object.freeze([0, 360, 480, 600, 768, 1024, 1280, 1600, 1920]);
var MAX_UNLOAD_BYTES = 6e4;
var BYTES_KEY = "$bytes";
var SIZE_ENCODER = new TextEncoder();

// modules/metrics/game-replay.js
var GameReplay = class _GameReplay {
  // The compressed input is not trusted. Stop reading as soon as output exceeds
  // the envelope's declared size, even when a large expansion would fit in memory.
  static async transform(bytes, stream, limit) {
    const READER = new Blob([bytes]).stream().pipeThrough(stream).getReader();
    const BUFFER = new Uint8Array(limit);
    let offset = 0;
    try {
      while (true) {
        const { value: VALUE, done: DONE } = await READER.read();
        if (DONE) {
          return BUFFER.subarray(0, offset);
        }
        if (VALUE.length > limit - offset) {
          await READER.cancel();
          throw new RangeError("game replay size");
        }
        BUFFER.set(VALUE, offset);
        offset += VALUE.length;
      }
    } finally {
      READER.releaseLock();
    }
  }
  static encodeValue(key, value) {
    if (value instanceof Uint8Array) {
      if (value.byteLength > MAX_RAW_BYTES) {
        throw new RangeError("game replay bytes");
      }
      return ENCODE_BYTES(key, value);
    }
    if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) {
      return value;
    }
    if (Array.isArray(value)) {
      return value;
    }
    if (typeof value !== "object" || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || typeof value.$bytes === "string" && Object.keys(value).length === 1) {
      throw new TypeError("game replay JSON");
    }
    return value;
  }
  static async encodeGameReplay(payload) {
    const RAW = new TextEncoder().encode(JSON.stringify(payload, _GameReplay.encodeValue));
    if (RAW.length > MAX_RAW_BYTES) {
      throw new RangeError("game replay size");
    }
    const GZIP = await _GameReplay.transform(RAW, new CompressionStream("gzip"), MAX_REPLAY_BYTES);
    const RECORD = { format: FORMAT, bytes: RAW.length, data: ENCODE_BYTES("", GZIP).$bytes };
    if (JSON_BYTES(RECORD) > MAX_REPLAY_BYTES) {
      throw new RangeError("game replay encoded size");
    }
    return Object.freeze(RECORD);
  }
  static decodeBytes(key, value) {
    const RESULT = REVIVE_BYTES(key, value);
    if (RESULT !== value && ENCODE_BYTES(key, RESULT).$bytes !== value.$bytes) {
      throw new TypeError("game replay base64");
    }
    return RESULT;
  }
  /** 기존 세션 기록은 원형을 유지한다. 압축 기록은 시간축을 생성하기 전에 한 번만 해제한다. */
  static async decodeGameReplay(record) {
    if (record?.format !== FORMAT) {
      return record;
    }
    const { bytes: BYTES, data: DATA } = record;
    if (!Number.isSafeInteger(BYTES) || BYTES < 1 || BYTES > MAX_RAW_BYTES || typeof DATA !== "string" || !DATA.length || DATA.length > MAX_REPLAY_BYTES || Object.keys(record).length !== 3 || JSON_BYTES(record) > MAX_REPLAY_BYTES) {
      throw new RangeError("game replay envelope");
    }
    const RAW = await _GameReplay.transform(
      _GameReplay.decodeBytes("", { $bytes: DATA }),
      new DecompressionStream("gzip"),
      BYTES
    );
    if (RAW.length !== BYTES) {
      throw new RangeError("game replay length");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(RAW), _GameReplay.decodeBytes);
  }
};
var ENCODE_GAME_REPLAY = GameReplay.encodeGameReplay;
var DECODE_GAME_REPLAY = GameReplay.decodeGameReplay;
var FORMAT = "gamekit-replay-gzip-v1";
var MAX_RAW_BYTES = 8 * 1024 * 1024;

// modules/metrics/index.js
var MetricsPolicy = class {
  static checkName(value, name) {
    if (!IS_NAME(value)) {
      throw new TypeError(`metrics ${name} must be a non-empty string of at most 64 characters.`);
    }
  }
  static checkBytes(value, limit, name) {
    const BYTES = JSON_BYTES(value);
    if (BYTES > limit) {
      throw new RangeError(`metrics ${name} is ${BYTES} bytes as JSON; the server accepts at most ${limit}.`);
    }
  }
  static checkInterval(value, name) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`metrics ${name} must be a positive integer (ms).`);
    }
  }
  /**
   * BLOOM 게임의 공통 수집 연결. 운영 빌드에서만 live를 명시합니다.
   * 로컬 미리보기와 자동화에서는 게임이 live를 켜도 외부 전송이 없습니다.
   * @param {object} options
   * @param {string} options.game 월드 저장소 ID
   * @param {string} options.version 제품 버전
   * @param {string} [options.locale] 화면 언어
   * @param {boolean} [options.live=false] 실제 사용자 세션에서만 true
   */
  static createGameMetrics({ game, version, locale, live = false }) {
    const ONLINE = live === true && !navigator.webdriver && location.protocol === "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const ADAPTER = ONLINE ? new HttpAdapter("https://bloom-metrics.byh-playground.workers.dev") : new MemoryAdapter();
    return createMetrics({ game, version, locale, adapter: ADAPTER });
  }
};
var CREATE_GAME_METRICS = MetricsPolicy.createGameMetrics;
var ENCODER = new TextEncoder();
var BODY_TYPE = "text/plain;charset=UTF-8";
var MAX_QUEUED_BATCHES = 20;
var MetricsAdapter = class {
  /**
   * 페이지가 보이는 동안의 전송. 실패하면 던지고, createMetrics가 같은 배치를 다음 플러시에 다시 보냅니다.
   * @param {string} _body
   * @returns {Promise<void>}
   */
  async send(_body) {
    throw new Error("MetricsAdapter.send must be overridden.");
  }
  /**
   * 페이지가 숨거나 닫힐 때의 전송. 응답을 기다릴 수 없으므로 "보낼 차례에 올렸는지"만 돌려줍니다.
   * false면 createMetrics가 배치를 버리지 않고 다음 플러시에 다시 보냅니다. 기본은 send를 기다리지 않고 부릅니다.
   * @param {string} body
   * @returns {boolean}
   */
  sendOnHide(body) {
    this.send(body).catch(() => {
    });
    return true;
  }
};
var HttpAdapter = class extends MetricsAdapter {
  /** @param {string} url 서버 주소. 예: `https://bloom-metrics.<계정>.workers.dev` */
  constructor(url) {
    super();
    this.url = new URL("batch", String(url).endsWith("/") ? url : url + "/").href;
  }
  async send(body) {
    const RESPONSE = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": BODY_TYPE },
      body,
      keepalive: ENCODER.encode(body).byteLength <= MAX_UNLOAD_BYTES
    });
    if (!RESPONSE.ok) {
      throw new Error(`metrics server answered ${RESPONSE.status}.`);
    }
  }
  sendOnHide(body) {
    return navigator.sendBeacon(this.url, new Blob([body], { type: BODY_TYPE }));
  }
};
var MemoryAdapter = class extends MetricsAdapter {
  constructor() {
    super();
    this.batches = [];
  }
  async send(body) {
    this.batches.push(JSON.parse(body, REVIVE_BYTES));
  }
  sendOnHide(body) {
    this.batches.push(JSON.parse(body, REVIVE_BYTES));
    return true;
  }
};
var MatchRecorder = class {
  /**
   * @param {object} [options]
   * @param {string} [options.matchId] 멀티플레이는 모든 참가자가 같은 값을 넘깁니다. 서버는 경기당 한 행만 남기고 시작도 하나로 셉니다.
   * @param {string} [options.mode='solo'] 예: 'solo' | 'local' | 'online'
   * @param {unknown} [options.seed=null]
   * @param {unknown[]} [options.players=[]]
   */
  constructor({ matchId = crypto.randomUUID(), mode = "solo", seed = null, players = [] } = {}) {
    MetricsPolicy.checkName(matchId, "matchId");
    MetricsPolicy.checkName(mode, "mode");
    if (!Array.isArray(players)) {
      throw new TypeError("metrics players must be an array.");
    }
    this.matchId = matchId;
    this.mode = mode;
    this.seed = seed;
    this.players = players;
  }
  /**
   * 경기가 끝난 순간의 기록. 오버라이드 지점입니다.
   * @returns {{ seed: unknown, players: unknown[], replay: unknown }}
   */
  capture() {
    return { seed: this.seed, players: this.players, replay: null };
  }
};
var InputLogRecorder = class extends MatchRecorder {
  constructor(options) {
    super(options);
    this.frames = [];
  }
  /**
   * 확정 입력 하나. 예측·재시뮬레이션 입력은 넣지 않습니다. Uint8Array는 복사하고, 그 밖의 JSON 값은 넘긴 뒤 고치지 않습니다.
   * @param {number} tick
   * @param {unknown} input
   */
  input(tick, input) {
    this.frames.push({ tick, input: input instanceof Uint8Array ? input.slice() : input });
  }
  capture() {
    return { seed: this.seed, players: this.players, replay: { seed: this.seed, frames: this.frames } };
  }
};
var GameReplayRecorder = class extends MatchRecorder {
  #replay;
  #preparing = false;
  async prepare(payload) {
    if (this.#preparing || this.#replay) {
      throw new Error("game replay already prepared");
    }
    this.#preparing = true;
    try {
      this.#replay = await ENCODE_GAME_REPLAY(payload);
    } finally {
      this.#preparing = false;
    }
  }
  capture() {
    if (!this.#replay) {
      throw new Error("await recorder.prepare(payload) before recordMatch");
    }
    return { ...super.capture(), replay: this.#replay };
  }
};
var SessionReplayRecorder = class extends MatchRecorder {
  /** @param {{ session: { exportReplay(): { seed: unknown, players: unknown[] } } } & object} options */
  constructor({ session, ...options }) {
    super(options);
    this.session = session;
  }
  capture() {
    const REPLAY = this.session.exportReplay();
    return { seed: REPLAY.seed, players: REPLAY.players, replay: REPLAY };
  }
};
function createMetrics(...args) {
  return new GameMetricsSession().open(...args);
}
var GameMetricsSession = class {
  #game;
  #version;
  #adapter;
  #locale;
  #maxBatchEvents;
  #now;
  #sessionId;
  #events;
  #begun;
  #outbox;
  #seq;
  #playedMs;
  #visibleSince;
  #sending;
  #droppedBatches;
  #disposed;
  #heartbeat;
  #flushValue;
  open({
    game,
    version,
    adapter,
    locale,
    heartbeatMs = 3e4,
    flushMs = 1e4,
    maxBatchEvents = 50,
    now = () => Date.now()
  } = {}) {
    const OWNER = this;
    this.#game = game;
    this.#version = version;
    this.#adapter = adapter;
    this.#locale = locale;
    this.#maxBatchEvents = maxBatchEvents;
    this.#now = now;
    MetricsPolicy.checkName(this.#game, "game");
    MetricsPolicy.checkName(this.#version, "version");
    if (!(this.#adapter instanceof MetricsAdapter)) {
      throw new TypeError("metrics adapter must extend MetricsAdapter.");
    }
    if (this.#locale !== void 0) {
      MetricsPolicy.checkName(this.#locale, "locale");
    }
    MetricsPolicy.checkInterval(heartbeatMs, "heartbeatMs");
    MetricsPolicy.checkInterval(flushMs, "flushMs");
    if (!Number.isSafeInteger(this.#maxBatchEvents) || this.#maxBatchEvents < 1 || this.#maxBatchEvents > 100) {
      throw new RangeError("metrics maxBatchEvents must be an integer from 1 to 100.");
    }
    this.#sessionId = crypto.randomUUID();
    this.#events = [];
    this.#begun = /* @__PURE__ */ new WeakMap();
    this.#outbox = [];
    this.#seq = 0;
    this.#playedMs = 0;
    this.#visibleSince = document.visibilityState === "visible" ? (0, this.#now)() : null;
    this.#sending = null;
    this.#droppedBatches = 0;
    this.#disposed = false;
    this.#heartbeat = setInterval(() => {
      if (this.#visibleSince != null) {
        this.#push("heartbeat", {});
      }
    }, heartbeatMs);
    this.#flushValue = setInterval(() => {
      if (document.visibilityState === "visible" && (this.#events.length || this.#outbox.length)) {
        this.#flush();
      }
    }, flushMs);
    document.addEventListener("visibilitychange", this.#onVisibilityChange);
    window.addEventListener("pagehide", this.#onPageHide);
    window.addEventListener("pageshow", this.#onPageShow);
    this.#startSession();
    this.#flush();
    return {
      sessionId: this.#sessionId,
      /** 지금까지 페이지가 보였던 시간(ms) */
      get playMs() {
        return OWNER.#playMs();
      },
      /** 보내지 못하고 버린 배치 수: 서버가 계속 실패해 보관 상한을 넘긴 것과 배치 상한을 넘긴 것 */
      get droppedBatches() {
        return OWNER.#droppedBatches;
      },
      /**
       * 게임 이벤트 하나. category → target → action 세 단계로 묶습니다. 예: track('match', 'rally', 'end', { score: 15 })
       * 고빈도 값(매 tick 위치 등)은 보내지 말고 경기 끝 summary나 recordMatch의 결정론 기록에 담습니다.
       */
      track: this.#track,
      /**
       * 경기 하나를 시작합니다. 시작 이벤트 `match:<mode>:start`(props `{ matchId }`)를 남기고, 같은 matchId로 끝을 남길
       * recorder를 돌려줍니다. 서버 완주율은 시작을 서로 다른 matchId로 세므로 온라인 참가자 모두 같은 matchId로 부르면
       * 시작 하나이고, 재경기는 다시 불러 새 matchId입니다.
       * @param {object} [options] Recorder 생성 옵션(matchId·mode·seed·players, SessionReplayRecorder는 session)
       * @param {boolean} [options.record=true] false: 끝을 기록하지 않는 모드(관전·연습). 시작은 events에 남지만 완주율에서 빠지고 recordMatch할 수 없습니다.
       * @param {typeof MatchRecorder} [recorderClass=MatchRecorder] 경기 기록 방식(InputLogRecorder·SessionReplayRecorder 등)
       * @returns {MatchRecorder}
       */
      beginMatch: this.#beginMatch,
      /**
       * `beginMatch`로 시작한 경기의 끝을 바로 보냅니다. `recorder.capture()`의 결정론 기록과 게임이 요약한 summary가
       * 시작과 같은 matchId로 한 행이 됩니다. 경기 하나에 한 번만 부릅니다. 상한을 넘으면 아무것도 보내지 않고 던집니다.
       * @param {MatchRecorder} recorder `beginMatch`가 돌려준 것
       * @param {object} [summary]
       */
      recordMatch: this.#recordMatch,
      flush: this.#flush,
      /** 세션을 끝냅니다(게임 종료 화면 등). 남은 배치를 보내고 타이머·리스너를 해제합니다. */
      dispose: this.#dispose
    };
  }
  #startSession() {
    const BUCKET = (size) => VIEWPORT_STEPS.findLast((step) => step <= size);
    this.#push("session_start", {
      props: {
        ...this.#locale === void 0 ? {} : { locale: this.#locale },
        viewport: `${BUCKET(innerWidth)}x${BUCKET(innerHeight)}`,
        touch: matchMedia("(pointer: coarse)").matches
      }
    });
  }
  #playMs() {
    return this.#playedMs + (this.#visibleSince == null ? 0 : (0, this.#now)() - this.#visibleSince);
  }
  #serialize(events, matches) {
    const BODY = JSON.stringify(
      {
        schemaVersion: SCHEMA_VERSION,
        game: this.#game,
        build: this.#version,
        sessionId: this.#sessionId,
        seq: this.#seq,
        playMs: this.#playMs(),
        events,
        matches
      },
      ENCODE_BYTES
    );
    return { body: BODY, bytes: ENCODER.encode(BODY).byteLength };
  }
  #enqueue(batch) {
    this.#seq++;
    this.#outbox.push(batch);
    if (this.#outbox.length > MAX_QUEUED_BATCHES) {
      this.#outbox.shift();
      this.#droppedBatches++;
    }
  }
  #packEvents() {
    if (!this.#events.length) {
      return;
    }
    const BATCH = this.#serialize(this.#events.splice(0), []);
    if (BATCH.bytes > MAX_BATCH_BYTES) {
      this.#droppedBatches++;
      return;
    }
    this.#enqueue(BATCH);
  }
  #push(type, fields) {
    if (this.#disposed) {
      throw new Error("metrics is disposed.");
    }
    this.#events.push({ type, t: (0, this.#now)(), ...fields });
    if (this.#events.length >= this.#maxBatchEvents) {
      this.#flush();
    }
  }
  async #drain() {
    while (this.#outbox.length) {
      const BATCH = this.#outbox[0];
      try {
        await this.#adapter.send(BATCH.body);
      } catch {
        return;
      }
      if (this.#outbox[0] === BATCH) {
        this.#outbox.shift();
      }
    }
  }
  #flush = () => {
    this.#packEvents();
    if (!this.#sending) {
      this.#sending = this.#drain().finally(() => {
        this.#sending = null;
      });
      return this.#sending;
    }
    return this.#sending.then(() => this.#flush());
  };
  #flushOnHide() {
    this.#packEvents();
    let unsent = false;
    for (const BATCH of this.#outbox) {
      unsent ||= !(BATCH.bytes <= MAX_UNLOAD_BYTES && this.#adapter.sendOnHide(BATCH.body));
    }
    if (unsent) {
      this.#flush();
    }
  }
  #onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      if (this.#visibleSince != null) {
        this.#playedMs += (0, this.#now)() - this.#visibleSince;
        this.#visibleSince = null;
      }
      this.#push("heartbeat", {});
      this.#flushOnHide();
    } else if (this.#visibleSince == null) {
      this.#visibleSince = (0, this.#now)();
      this.#flush();
    }
  };
  #onPageHide = () => {
    this.#push("session_end", {});
    this.#flushOnHide();
  };
  #onPageShow = (event) => {
    if (event.persisted) {
      this.#startSession();
      this.#flush();
    }
  };
  #track = (category, target, action, props = {}) => {
    MetricsPolicy.checkName(category, "category");
    MetricsPolicy.checkName(target, "target");
    MetricsPolicy.checkName(action, "action");
    if (!IS_RECORD(props)) {
      throw new TypeError("metrics props must be a JSON object.");
    }
    MetricsPolicy.checkBytes(props, MAX_PROPS_BYTES, "props");
    this.#push("event", { category, target, action, props });
  };
  #beginMatch = (options = {}, recorderClass = MatchRecorder) => {
    if (this.#disposed) {
      throw new Error("metrics is disposed.");
    }
    if (recorderClass !== MatchRecorder && !(recorderClass?.prototype instanceof MatchRecorder)) {
      throw new TypeError("metrics beginMatch needs a MatchRecorder class.");
    }
    const { record: RECORD = true, ...RECORDER_OPTIONS } = options;
    if (typeof RECORD !== "boolean") {
      throw new TypeError("metrics record must be a boolean.");
    }
    const RECORDER = new recorderClass(RECORDER_OPTIONS);
    this.#begun.set(RECORDER, RECORD);
    this.#push("event", {
      category: "match",
      target: RECORDER.mode,
      action: "start",
      props: RECORD ? { matchId: RECORDER.matchId } : { matchId: RECORDER.matchId, record: false }
    });
    return RECORDER;
  };
  #recordMatch = (recorder, summary = {}) => {
    if (this.#disposed) {
      throw new Error("metrics is disposed.");
    }
    const RECORD = this.#begun.get(recorder);
    if (RECORD === void 0) {
      throw new TypeError("metrics recordMatch needs a recorder from beginMatch, once per match.");
    }
    if (!RECORD) {
      throw new TypeError("metrics recordMatch: this match began with record: false.");
    }
    if (!IS_RECORD(summary)) {
      throw new TypeError("metrics summary must be a JSON object.");
    }
    const { seed: SEED, players: PLAYERS, replay: REPLAY } = recorder.capture();
    MetricsPolicy.checkBytes(summary, MAX_SUMMARY_BYTES, "summary");
    MetricsPolicy.checkBytes(PLAYERS, MAX_PLAYERS_BYTES, "players");
    MetricsPolicy.checkBytes(REPLAY, MAX_REPLAY_BYTES, "replay");
    this.#packEvents();
    const BATCH = this.#serialize(
      [],
      [
        {
          matchId: recorder.matchId,
          mode: recorder.mode,
          t: (0, this.#now)(),
          seed: SEED,
          players: PLAYERS,
          summary,
          replay: REPLAY
        }
      ]
    );
    if (BATCH.bytes > MAX_BATCH_BYTES) {
      throw new RangeError(
        `metrics match batch is ${BATCH.bytes} bytes; the server accepts at most ${MAX_BATCH_BYTES}.`
      );
    }
    this.#begun.delete(recorder);
    this.#enqueue(BATCH);
    return this.#flush();
  };
  #dispose = () => {
    if (this.#disposed) {
      return Promise.resolve();
    }
    this.#push("session_end", {});
    this.#disposed = true;
    clearInterval(this.#heartbeat);
    clearInterval(this.#flushValue);
    document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    window.removeEventListener("pagehide", this.#onPageHide);
    window.removeEventListener("pageshow", this.#onPageShow);
    return this.#flush();
  };
};
export {
  GameReplayRecorder,
  HttpAdapter,
  InputLogRecorder,
  MAX_PLAYERS_BYTES,
  MAX_PROPS_BYTES,
  MAX_REPLAY_BYTES,
  MAX_SUMMARY_BYTES,
  MatchRecorder,
  MemoryAdapter,
  MetricsAdapter,
  SCHEMA_VERSION,
  SessionReplayRecorder,
  CREATE_GAME_METRICS as createGameMetrics,
  createMetrics,
  REVIVE_BYTES as reviveBytes
};
