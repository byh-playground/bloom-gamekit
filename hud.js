// modules/hud/status-style.js
var MULTIPLAYER_STATUS_CSS = `
:where(.gk-multiplayer-status) {
    position: relative; color: var(--gk-status-text, #f4f5f7);
    font: 500 11px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
}
:where(.gk-multiplayer-status) > :where(summary) {
    display: flex; align-items: center; width: fit-content; max-width: 100%;
    min-height: 30px; padding: 0; cursor: pointer; list-style: none; pointer-events: auto;
}
:where(.gk-multiplayer-status) > :where(summary)::-webkit-details-marker { display: none; }
:where(.gk-status-line) {
    display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px;
    border-radius: 4px; background: var(--gk-status-bg, #181a20dc);
    font-size: var(--gk-status-font-size, 10px); line-height: 1.4;
    overflow-wrap: anywhere;
}
:where(.gk-status-line)::after { content: '▾'; opacity: .85; }
:where(.gk-multiplayer-status[open]) :where(.gk-status-line)::after { content: '▴'; }
:where(.gk-multiplayer-status[data-waiting]) :where(.gk-status-line) { color: var(--gk-status-wait, #ffda9e); }
:where(.gk-multiplayer-status) > :where(summary:focus-visible) { outline: 2px solid currentColor; outline-offset: 1px; }
:where(.gk-multiplayer-status) > :where(strong, dl) {
    display: block; margin: 0; background: var(--gk-status-panel, #181a20f5);
}
:where(.gk-multiplayer-status) > :where(strong) {
    border-radius: 6px 6px 0 0; padding: 7px 9px 2px;
}
:where(.gk-multiplayer-status) > :where(dl) {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 7px;
    padding: 5px 9px 8px; max-height: min(52vh, 345px);
    overflow: auto; border-radius: 0 0 6px 6px; pointer-events: auto;
}
:where(.gk-multiplayer-status) :where(dd) { margin: 0; text-align: right; }
`;

// modules/hud/multiplayer-status.js
var MultiplayerStatusRules = class _MultiplayerStatusRules {
  /** For a discrete game: first due tick plus the complete contiguous queue, without inventing an extra tick. */
  static fixedTickNeedAt(nextTickAtMs, readyTicks, tickMs) {
    if (!Number.isFinite(nextTickAtMs) || !Number.isSafeInteger(readyTicks) || readyTicks < 0 || !Number.isFinite(tickMs) || tickMs <= 0) {
      return null;
    }
    return nextTickAtMs + readyTicks * tickMs;
  }
  /** A negative value is data starvation rather than already received work that has not run. */
  static measureTickHeadroom(nowMs, needsTickAtMs, pendingTicks = 0) {
    if (!Number.isFinite(nowMs) || !Number.isFinite(needsTickAtMs) || !Number.isSafeInteger(pendingTicks) || pendingTicks < 0) {
      return null;
    }
    const REMAINING = needsTickAtMs - nowMs;
    return pendingTicks > 0 ? Math.max(0, REMAINING) : REMAINING;
  }
  static n(value) {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  static tick(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  static difference(a, b) {
    return a === null || b === null ? null : Math.max(0, a - b);
  }
  static round(value) {
    return value === null ? "—" : String(Math.round(value));
  }
  static ms(value) {
    return value === null ? "—" : `${_MultiplayerStatusRules.round(value)} ms`;
  }
  static replace(node, text) {
    if (node.textContent !== text) {
      node.textContent = text;
    }
  }
};
var FIXED_TICK_NEED_AT = MultiplayerStatusRules.fixedTickNeedAt;
var MEASURE_TICK_HEADROOM = MultiplayerStatusRules.measureTickHeadroom;
var MultiplayerStatus = class {
  constructor({ tickMs, sampleMs = 1e3, serverFreshMs = 6500 } = {}) {
    if (!Number.isFinite(tickMs) || tickMs <= 0 || !Number.isFinite(sampleMs) || sampleMs < 250 || !Number.isFinite(serverFreshMs) || serverFreshMs < sampleMs) {
      throw new RangeError("invalid status timing");
    }
    Object.assign(this, { tickMs, sampleMs, serverFreshMs });
    this.frames = new Float64Array(256);
    this.reset();
  }
  reset() {
    this.previous = null;
    this.current = null;
    this.lastFrame = null;
    this.frameCount = 0;
    this.frameIndex = 0;
    this.viewHoldMs = 0;
    this.underruns = 0;
    this.holding = false;
    this.candidate = null;
    this.votes = 0;
  }
  /** Call only after a successful draw submission; displayedTick may be fractional. */
  frame(now, displayedTick, appliedTick, interpolated = true) {
    const BEFORE = this.lastFrame;
    if (!Number.isFinite(now) || BEFORE && now <= BEFORE.now) {
      return;
    }
    const DISPLAY = MultiplayerStatusRules.n(displayedTick);
    if (BEFORE) {
      const DT = now - BEFORE.now;
      this.frames[this.frameIndex++ % this.frames.length] = DT;
      this.frameCount++;
      const HELD = interpolated && DISPLAY !== null && Number.isFinite(appliedTick) && BEFORE.display === DISPLAY && appliedTick - DISPLAY <= 0.01;
      if (HELD && !this.holding) {
        this.underruns++;
      }
      this.viewHoldMs = HELD ? this.viewHoldMs + DT : 0;
      this.holding = HELD;
    }
    this.lastFrame = { now, display: DISPLAY };
  }
  /** now and server.at use the same client monotonic clock. */
  sample(now, data = {}) {
    const PHASE = data.phase ?? "playing";
    const OLD = this.previous;
    const CHANGED = OLD && (OLD.epoch !== data.epoch || OLD.phase !== PHASE);
    if (CHANGED) {
      this.reset();
    }
    if (this.previous && now - this.previous.now < this.sampleMs) {
      return this.current;
    }
    const PREV = this.previous;
    const RECEIVED = MultiplayerStatusRules.tick(data.receivedTick);
    const APPLIED = MultiplayerStatusRules.tick(data.appliedTick);
    const SAME_AUTHORITY = data.epoch != null && data.server?.epoch === data.epoch && Number.isFinite(data.server.at) && now >= data.server.at && now - data.server.at <= this.serverFreshMs;
    const CONFIRMED = SAME_AUTHORITY ? MultiplayerStatusRules.tick(data.server.confirmedTick) : null;
    const SERVER = CONFIRMED === null ? null : Math.max(CONFIRMED, RECEIVED ?? 0);
    const BACKLOG = MultiplayerStatusRules.difference(RECEIVED, APPLIED);
    const BEHIND = MultiplayerStatusRules.difference(SERVER, APPLIED);
    const DISPLAY = data.interpolated === false ? APPLIED : this.lastFrame?.display ?? null;
    const BUFFER_MS = MultiplayerStatusRules.difference(APPLIED, DISPLAY) === null ? null : MultiplayerStatusRules.difference(APPLIED, DISPLAY) * this.tickMs;
    const ARRIVAL_AGE_MS = MultiplayerStatusRules.n(data.arrivalAgeMs);
    const FRAME_WINDOW = Math.min(this.frames.length, this.frameCount - (PREV?.frameCount ?? this.frameCount));
    const FRAME_GAPS = [];
    for (let i = 0; i < FRAME_WINDOW; i++) {
      FRAME_GAPS.push(this.frames[(this.frameIndex - 1 - i) % this.frames.length]);
    }
    FRAME_GAPS.sort((a, b) => a - b);
    const FRAME_P99_MS = FRAME_GAPS[Math.ceil(FRAME_GAPS.length * 0.99) - 1] ?? null;
    const SECONDS = PREV ? (now - PREV.now) / 1e3 : null;
    const TPS = SECONDS && APPLIED !== null && PREV.applied !== null && APPLIED >= PREV.applied ? (APPLIED - PREV.applied) / SECONDS : null;
    const FPS = SECONDS ? (this.frameCount - PREV.frameCount) / SECONDS : null;
    const STOPPED = PHASE !== "playing" ? PHASE : null;
    const HEADROOM = STOPPED ? null : MultiplayerStatusRules.measureTickHeadroom(now, data.needsTickAtMs, BACKLOG ?? 0);
    const GATE = SAME_AUTHORITY ? data.server.gate : null;
    const STALLED_FRAME = FRAME_P99_MS !== null && FRAME_P99_MS >= 50;
    const STALLED_ARRIVAL = ARRIVAL_AGE_MS !== null && ARRIVAL_AGE_MS >= this.tickMs * 2.5;
    let next = "healthy";
    if (STOPPED) {
      next = STOPPED;
    } else if (BACKLOG > 0 && PREV?.backlog > BACKLOG && APPLIED > PREV.applied) {
      next = "catchingUp";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2 && MultiplayerStatusRules.n(data.simulationP99Ms) !== null && data.simulationP99Ms >= this.tickMs) {
      next = "simulationSlow";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2) {
      next = "backlogged";
    } else if (GATE === "report") {
      next = "reportWait";
    } else if (GATE === "transition") {
      next = "syncing";
    } else if (STALLED_FRAME && STALLED_ARRIVAL) {
      next = "uncertain";
    } else if (SAME_AUTHORITY && MultiplayerStatusRules.n(data.server.clockTps) !== null && data.server.clockTps < 1e3 / this.tickMs * 0.8 && STALLED_ARRIVAL) {
      next = "serverSlow";
    } else if (BACKLOG === 0 && (HEADROOM !== null ? HEADROOM < 0 : STALLED_ARRIVAL && (this.holding || data.interpolated === false))) {
      next = "tickWait";
    } else if (STALLED_ARRIVAL) {
      next = "arrivalSlow";
    } else if (STALLED_FRAME) {
      next = "frameSlow";
    }
    if (next !== this.candidate) {
      this.candidate = next;
      this.votes = 0;
    }
    this.votes++;
    const IMMEDIATE = STOPPED || CHANGED || ["catchingUp", "tickWait", "reportWait", "syncing"].includes(next);
    const STATE = IMMEDIATE || this.votes >= 2 ? next : this.current?.state ?? "healthy";
    this.previous = {
      now,
      epoch: data.epoch,
      phase: PHASE,
      applied: APPLIED,
      backlog: BACKLOG,
      frameCount: this.frameCount
    };
    this.current = {
      state: STATE,
      rttMs: MultiplayerStatusRules.n(data.rttMs),
      targetTps: 1e3 / this.tickMs,
      tps: TPS,
      fps: FPS,
      behind: BEHIND,
      tickHeadroomMs: HEADROOM,
      serverTick: SERVER,
      serverClock: SAME_AUTHORITY ? MultiplayerStatusRules.tick(data.server.clock) : null,
      serverAgeMs: SAME_AUTHORITY ? now - data.server.at : null,
      receivedTick: RECEIVED,
      appliedTick: APPLIED,
      displayedTick: DISPLAY,
      backlog: BACKLOG,
      bufferMs: BUFFER_MS,
      underruns: this.underruns,
      frameP99Ms: FRAME_P99_MS,
      arrivalAgeMs: ARRIVAL_AGE_MS,
      arrivalP99Ms: MultiplayerStatusRules.n(data.arrivalP99Ms),
      simulationP99Ms: MultiplayerStatusRules.n(data.simulationP99Ms),
      responseP99Ms: MultiplayerStatusRules.n(data.responseP99Ms),
      inputApplyP99Ms: MultiplayerStatusRules.n(data.inputApplyP99Ms),
      serverPublishP99Ms: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.publishP99Ms) : null,
      serverTps: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.tps) : null,
      clockTps: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.clockTps) : null,
      queueMaxMs: SAME_AUTHORITY ? MultiplayerStatusRules.n(data.server.queueMaxMs) : null
    };
    return this.current;
  }
};
var KO = {
  label: "멀티플레이 상태",
  ping: "핑",
  headroom: "틱 여유",
  behind: (n) => `서버보다 ${n}틱 뒤`,
  healthy: "연결 상태",
  connecting: "연결 중",
  syncing: "동기화 중",
  catchingUp: "따라잡는 중",
  tickWait: "다음 틱 대기",
  arrivalSlow: "틱 수신 지연",
  uncertain: "원인 확인 중",
  frameSlow: "기기 프레임 저하",
  simulationSlow: "기기 시뮬 지연",
  backlogged: "받은 틱 처리 대기",
  reportWait: "진행 보고 대기",
  serverSlow: "서버 틱 지연",
  rows: [
    "내 영역 서버 확정 틱",
    "클라 수신 틱",
    "시뮬 적용 틱",
    "화면 표시 틱",
    "시뮬 대기 틱",
    "서버 전체 시계",
    "내 영역 확정 TPS / 서버 시계 TPS",
    "서버 발행 간격 p99",
    "수신 간격 p99 / 마지막 수신 경과",
    "시뮬 처리 p99 / 프레임 간격 p99",
    "보간 여유 / 소진 횟수",
    "입력→확정 응답 / 적용 p99",
    "서버 입력 배치 대기 최대",
    "서버 정보 나이",
    "서버 확정과 적용 차이",
    "핑 / 적용 TPS / 그리기 FPS",
    "틱 여유"
  ]
};
var EN = {
  label: "Multiplayer status",
  ping: "Ping",
  headroom: "Tick headroom",
  behind: (n) => `${n} ticks behind server`,
  healthy: "Connection status",
  connecting: "Connecting",
  syncing: "Synchronizing",
  catchingUp: "Catching up",
  tickWait: "Waiting for next tick",
  arrivalSlow: "Delayed tick arrivals",
  uncertain: "Checking cause",
  frameSlow: "Low frame rate",
  simulationSlow: "Slow local simulation",
  backlogged: "Received ticks queued",
  reportWait: "Waiting for progress report",
  serverSlow: "Slow server clock",
  rows: [
    "Region sealed tick",
    "Received tick",
    "Applied tick",
    "Displayed tick",
    "Queued ticks",
    "Server clock",
    "Region sealed TPS / server clock TPS",
    "Server publish gap p99",
    "Receive gap p99 / time since last receive",
    "Simulation p99 / frame interval p99",
    "Presentation headroom / underruns",
    "Input→response / application p99",
    "Server input batch max wait",
    "Server sample age",
    "Server confirmed vs applied",
    "Ping / applied TPS / submitted FPS",
    "Tick headroom"
  ]
};
function mountMultiplayerStatusBadge(root, ...args) {
  return new MultiplayerStatusBadge(root, ...args);
}
var MultiplayerStatusBadge = class {
  #locale;
  #details;
  #summary;
  #mainText;
  #headroomText;
  #style;
  #headroomTextValue;
  #dict;
  #heading;
  #pairs;
  constructor(root, { locale = "ko", styles = true } = {}) {
    this.#locale = locale;
    const DOC = root.ownerDocument;
    this.#details = DOC.createElement("details");
    this.#details.className = "gk-multiplayer-status";
    this.#summary = DOC.createElement("summary");
    const LINE = DOC.createElement("span");
    LINE.className = "gk-status-line";
    this.#summary.append(LINE);
    this.#mainText = DOC.createTextNode("");
    this.#headroomText = DOC.createElement("span");
    LINE.append(this.#mainText, this.#headroomText);
    this.#style = styles ? DOC.createElement("style") : null;
    if (this.#style) {
      this.#style.textContent = MULTIPLAYER_STATUS_CSS;
      root.append(this.#style);
    }
    this.#headroomTextValue = "—";
    this.#dict = this.#locale === "ko" ? KO : EN;
    this.#heading = DOC.createElement("strong");
    const LIST = DOC.createElement("dl");
    this.#pairs = Array.from(KO.rows, () => [DOC.createElement("dt"), DOC.createElement("dd")]);
    LIST.append(...this.#pairs.flat());
    this.#details.append(this.#summary, this.#heading, LIST);
    root.append(this.#details);
    this.#details.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && this.#details.open) {
        this.#details.open = false;
        this.#summary.focus();
        event.stopPropagation();
      }
    });
    this.updateHeadroom = this.#updateHeadroom;
    this.update = this.#update;
    this.close = this.#close;
    this.dispose = this.#dispose;
  }
  #updateHeadroom = (value) => {
    const AMOUNT = Number.isFinite(value) ? Math.round(value) : null;
    const LABEL = AMOUNT === null ? "—" : `${AMOUNT > 0 ? "+" : AMOUNT < 0 ? "−" : ""}${Math.abs(AMOUNT)}ms`;
    this.#headroomTextValue = LABEL;
    MultiplayerStatusRules.replace(this.#headroomText, `TH ${LABEL}`);
    MultiplayerStatusRules.replace(this.#pairs.at(-1)[1], LABEL);
    const WAITING = AMOUNT !== null && AMOUNT < 0;
    if (this.#details.hasAttribute("data-waiting") !== WAITING) {
      this.#details.toggleAttribute("data-waiting", WAITING);
    }
  };
  #update = (s, language = this.#locale) => {
    if (!s) {
      return;
    }
    this.#dict = language === "ko" ? KO : EN;
    const TITLE = `${this.#dict.label} · ${this.#dict.ping} / TPS / FPS / ${this.#dict.headroom}`;
    if (this.#summary.title !== TITLE) {
      this.#summary.title = TITLE;
      this.#summary.setAttribute("aria-description", TITLE);
    }
    const LATENCY = s.rttMs === null ? "—" : `${MultiplayerStatusRules.round(s.rttMs)}ms`;
    const GAP = s.behind === null ? "—" : s.behind === 0 ? "0" : this.#dict.behind(s.behind);
    const LABEL = `${LATENCY} · ${MultiplayerStatusRules.round(s.tps)}T/${MultiplayerStatusRules.round(s.fps)}F · `;
    if (this.#mainText.data !== LABEL) {
      this.#mainText.data = LABEL;
    }
    this.#updateHeadroom(s.tickHeadroomMs);
    MultiplayerStatusRules.replace(this.#heading, this.#dict[s.state] ?? this.#dict.uncertain);
    if (this.#details.dataset.state !== s.state) {
      this.#details.dataset.state = s.state;
    }
    const VALUES = [
      s.serverTick,
      s.receivedTick,
      s.appliedTick,
      s.displayedTick === null ? null : s.displayedTick.toFixed(1),
      s.backlog,
      s.serverClock,
      `${MultiplayerStatusRules.round(s.serverTps)} / ${MultiplayerStatusRules.round(s.clockTps)}`,
      MultiplayerStatusRules.ms(s.serverPublishP99Ms),
      `${MultiplayerStatusRules.ms(s.arrivalP99Ms)} / ${MultiplayerStatusRules.ms(s.arrivalAgeMs)}`,
      `${MultiplayerStatusRules.ms(s.simulationP99Ms)} / ${MultiplayerStatusRules.ms(s.frameP99Ms)}`,
      `${MultiplayerStatusRules.ms(s.bufferMs)} / ${s.underruns}`,
      `${MultiplayerStatusRules.ms(s.responseP99Ms)} / ${MultiplayerStatusRules.ms(s.inputApplyP99Ms)}`,
      MultiplayerStatusRules.ms(s.queueMaxMs),
      MultiplayerStatusRules.ms(s.serverAgeMs),
      GAP,
      `${MultiplayerStatusRules.ms(s.rttMs)} / ${MultiplayerStatusRules.round(s.tps)} / ${MultiplayerStatusRules.round(s.fps)}`,
      this.#headroomTextValue
    ];
    this.#pairs.forEach(([label, value], i) => {
      MultiplayerStatusRules.replace(label, this.#dict.rows[i]);
      MultiplayerStatusRules.replace(value, VALUES[i] === null ? "—" : String(VALUES[i]));
    });
  };
  #close = () => {
    this.#details.open = false;
  };
  #dispose = () => {
    this.#details.remove();
    this.#style?.remove();
  };
};

// modules/hud/action-hints.js
var ActionHints = class _ActionHints {
  #root;
  #caption;
  #describe;
  #describeContext;
  #rows;
  #emptyText;
  #pendingText;
  #previous;
  #context;
  #pending;
  constructor({ root, caption, actions, describe, describeContext, emptyText = "", pendingText } = {}) {
    if (!root?.ownerDocument || typeof root.replaceChildren !== "function") {
      throw new TypeError("ActionHints requires a DOM root");
    }
    if (caption != null && (!caption.replaceChildren || root.contains(caption) || caption.contains(root))) {
      throw new TypeError("caption must be a separate DOM element");
    }
    if (typeof describe !== "function" || caption != null && typeof describeContext !== "function") {
      throw new TypeError("provide a label function for each hint surface");
    }
    if (!Array.isArray(actions) || !actions.length) {
      throw new TypeError("actions must be a nonempty array");
    }
    const IDS = /* @__PURE__ */ new Set();
    const DOC = root.ownerDocument;
    this.#rows = actions.map(({ id, key }) => {
      if (typeof id !== "string" || !id || IDS.has(id) || typeof key !== "string" || !key) {
        throw new TypeError("action id and key must be nonempty strings with unique ids");
      }
      IDS.add(id);
      const ROW = DOC.createElement("span");
      const KEY = DOC.createElement("b");
      KEY.textContent = key;
      const LABEL = DOC.createTextNode("");
      ROW.append(KEY, LABEL);
      return { id, key, row: ROW, label: LABEL };
    });
    this.#root = root;
    this.#caption = caption;
    this.#describe = describe;
    this.#describeContext = describeContext;
    this.#emptyText = _ActionHints.#text(emptyText);
    this.#pendingText = _ActionHints.#text(pendingText);
    this.#previous = { root: [...root.childNodes], caption: caption && [...caption.childNodes] };
    this.update(null);
  }
  static #text(value) {
    if (typeof value !== "string") {
      throw new TypeError("hint text must be a string");
    }
    return value;
  }
  /** Equal context and pending keys skip both formatting and DOM writes. */
  update(context = null, pendingId = null) {
    if (!this.#root) {
      throw new Error("ActionHints disposed");
    }
    if (context === null) {
      pendingId = null;
    }
    if (this.#context === context && this.#pending === pendingId) {
      return;
    }
    if (pendingId !== null && !this.#rows.some(({ id }) => id === pendingId)) {
      throw new RangeError("unknown pending action");
    }
    const CAPTION = this.#caption && _ActionHints.#text(this.#describeContext(context));
    const LABELS = context === null ? null : this.#rows.map(
      ({ id, key }) => pendingId === id ? this.#pendingText : _ActionHints.#text(this.#describe(context, id, key))
    );
    if (this.#caption && this.#caption.textContent !== CAPTION) {
      this.#caption.textContent = CAPTION;
    }
    if (LABELS === null) {
      this.#root.textContent = this.#emptyText;
    } else {
      this.#rows.forEach(({ id, row, label }, i) => {
        if (label.data !== LABELS[i]) {
          label.data = LABELS[i];
        }
        row.classList.toggle("pending", id === pendingId);
      });
      if (this.#context === null) {
        this.#root.replaceChildren(...this.#rows.map(({ row }) => row));
      }
    }
    this.#context = context;
    this.#pending = pendingId;
  }
  /** Restore the original child nodes (including listeners) exactly once. */
  dispose() {
    if (!this.#root) {
      return;
    }
    this.#root.replaceChildren(...this.#previous.root);
    if (this.#caption) {
      this.#caption.replaceChildren(...this.#previous.caption);
    }
    this.#root = this.#caption = this.#rows = this.#previous = null;
    this.#describe = this.#describeContext = this.#context = null;
  }
};

// modules/hud/index.js
var Hud = class _Hud {
  static finite(value, name) {
    if (!Number.isFinite(value)) {
      throw new TypeError(`${name} must be finite`);
    }
    return value;
  }
  /** Shared sampled-pose anchor. Offsets are CSS pixels, independent of world zoom. */
  static resolveAnchorInto(camera, anchor, out) {
    const SPACE = anchor.space ?? "world";
    if (SPACE === "world") {
      camera.worldToScreenInto(anchor.x, anchor.y, anchor.z ?? 0, out);
    } else if (SPACE === "screen") {
      out.x = _Hud.finite(anchor.x, "x");
      out.y = _Hud.finite(anchor.y, "y");
    } else {
      throw new RangeError("anchor.space must be world or screen");
    }
    out.x += _Hud.finite(anchor.offsetX ?? 0, "offsetX");
    out.y += _Hud.finite(anchor.offsetY ?? 0, "offsetY");
    const MARGIN = _Hud.finite(anchor.margin ?? 0, "margin");
    if (MARGIN < 0 || MARGIN * 2 > Math.min(camera.width, camera.height)) {
      throw new RangeError("margin outside viewport");
    }
    out.onScreen = out.x >= MARGIN && out.x <= camera.width - MARGIN && out.y >= MARGIN && out.y <= camera.height - MARGIN;
    out.visible = anchor.visible !== false && (anchor.clamp === true || out.onScreen);
    if (anchor.clamp === true) {
      out.x = Math.max(MARGIN, Math.min(camera.width - MARGIN, out.x));
      out.y = Math.max(MARGIN, Math.min(camera.height - MARGIN, out.y));
    }
    return out;
  }
  /** Choose the first fully visible, unoccupied label center in CSS pixels. */
  static resolveLabelInto(camera, { width, height, placements, obstacles = [], margin = 0 }, out) {
    if (_Hud.finite(width, "width") <= 0 || _Hud.finite(height, "height") <= 0 || _Hud.finite(margin, "margin") < 0) {
      throw new RangeError("label dimensions must be positive and margin nonnegative");
    }
    if (!Array.isArray(placements) || !Array.isArray(obstacles)) {
      throw new TypeError("placements and obstacles must be arrays");
    }
    for (const RECT of obstacles) {
      _Hud.finite(RECT.x, "obstacle.x");
      _Hud.finite(RECT.y, "obstacle.y");
      if (_Hud.finite(RECT.width, "obstacle.width") < 0 || _Hud.finite(RECT.height, "obstacle.height") < 0) {
        throw new RangeError("obstacle dimensions must be nonnegative");
      }
    }
    for (const { id: ID, anchor: ANCHOR } of placements) {
      if (typeof ID !== "string" || !ID.length) {
        throw new TypeError("placement id must be a nonempty string");
      }
      _Hud.resolveAnchorInto(camera, ANCHOR, out);
      if (!out.visible) {
        continue;
      }
      const LEFT = out.x - width / 2;
      const TOP = out.y - height / 2;
      if (LEFT < margin || TOP < margin || LEFT + width > camera.width - margin || TOP + height > camera.height - margin) {
        continue;
      }
      if (!_Hud.obstructed(LEFT, TOP, LEFT + width, TOP + height, obstacles)) {
        out.placement = ID;
        return out;
      }
    }
    out.placement = null;
    out.visible = false;
    out.onScreen = false;
    out.x = 0;
    out.y = 0;
    return out;
  }
  static obstructed(left, top, right, bottom, obstacles) {
    for (const RECT of obstacles) {
      if (RECT.width && RECT.height && left < RECT.x + RECT.width && right > RECT.x && top < RECT.y + RECT.height && bottom > RECT.y) {
        return true;
      }
    }
    return false;
  }
  /** Canvas/WebGL callers reuse anchor output and choose their own text/shape adapter. */
  static paintAnchored(camera, anchor, out, paint) {
    if (typeof paint !== "function") {
      throw new TypeError("paint required");
    }
    _Hud.resolveAnchorInto(camera, anchor, out);
    if (out.visible) {
      paint(out);
    }
    return out.visible;
  }
};
var RESOLVE_ANCHOR_INTO = Hud.resolveAnchorInto;
var RESOLVE_LABEL_INTO = Hud.resolveLabelInto;
var PAINT_ANCHORED = Hud.paintAnchored;
var DOMHud = class {
  constructor({ camera, root } = {}) {
    if (typeof camera?.worldToScreenInto !== "function" || !root?.appendChild) {
      throw new TypeError("camera and DOM root required");
    }
    this.camera = camera;
    this.root = root;
    this.entries = /* @__PURE__ */ new Map();
    this.disposed = false;
    this.stats = {
      writes: 0,
      nodes: 0
    };
  }
  _ready() {
    if (this.disposed) {
      throw new Error("HUD disposed");
    }
  }
  add(id, { element, anchor, text } = {}) {
    this._ready();
    if (this.entries.has(id)) {
      throw new Error("duplicate HUD id");
    }
    if (!anchor || typeof anchor !== "object") {
      throw new TypeError("anchor required");
    }
    if (text !== void 0 && typeof text !== "string" && typeof text !== "number") {
      throw new TypeError("HUD text must be string or number");
    }
    const OWNED = !element;
    element ??= this.root.ownerDocument.createElement("span");
    if (!element.style || !element.setAttribute) {
      throw new TypeError("DOM element required");
    }
    const POINT = {};
    Hud.resolveAnchorInto(this.camera, anchor, POINT);
    const PREVIOUS = {
      css: element.getAttribute("style"),
      hidden: element.hidden,
      children: [...element.childNodes],
      parent: element.parentNode,
      next: element.nextSibling
    };
    if (!OWNED && PREVIOUS.parent) {
      PREVIOUS.marker = element.ownerDocument.createComment("hud position");
      PREVIOUS.parent.insertBefore(PREVIOUS.marker, element);
    }
    element.style.position = "absolute";
    element.style.left = "0";
    element.style.top = "0";
    element.style.pointerEvents = "none";
    this.root.appendChild(element);
    this.entries.set(id, {
      element,
      anchor: {
        ...anchor
      },
      point: POINT,
      owned: OWNED,
      previous: PREVIOUS,
      x: NaN,
      y: NaN,
      visible: null,
      text: void 0
    });
    this.stats.nodes++;
    if (text !== void 0) {
      this.setText(id, text);
    }
    return element;
  }
  setText(id, text) {
    this._ready();
    const ENTRY = this.entries.get(id);
    if (!ENTRY) {
      throw new RangeError("unknown HUD id");
    }
    if (typeof text !== "string" && typeof text !== "number") {
      throw new TypeError("HUD text must be string or number");
    }
    text = String(text);
    if (ENTRY.text !== text) {
      ENTRY.element.textContent = text;
      ENTRY.text = text;
      this.stats.writes++;
    }
    return this;
  }
  setAnchor(id, anchor) {
    this._ready();
    const ENTRY = this.entries.get(id);
    if (!ENTRY) {
      throw new RangeError("unknown HUD id");
    }
    const NEXT = {
      ...ENTRY.anchor,
      ...anchor
    };
    Hud.resolveAnchorInto(this.camera, NEXT, ENTRY.point);
    ENTRY.anchor = NEXT;
    return this;
  }
  update() {
    this._ready();
    for (const ENTRY of this.entries.values()) {
      const POINT = Hud.resolveAnchorInto(this.camera, ENTRY.anchor, ENTRY.point);
      if (POINT.visible !== ENTRY.visible) {
        ENTRY.element.hidden = !POINT.visible;
        ENTRY.visible = POINT.visible;
        this.stats.writes++;
      }
      if (POINT.visible && (POINT.x !== ENTRY.x || POINT.y !== ENTRY.y)) {
        ENTRY.element.style.transform = `translate(${POINT.x}px,${POINT.y}px) translate(-50%,-100%)`;
        ENTRY.x = POINT.x;
        ENTRY.y = POINT.y;
        this.stats.writes++;
      }
    }
    return this.stats;
  }
  remove(id) {
    const ENTRY = this.entries.get(id);
    if (!ENTRY) {
      return false;
    }
    const { element: ELEMENT, previous: PREVIOUS } = ENTRY;
    if (ENTRY.owned) {
      ELEMENT.remove();
    } else {
      if (PREVIOUS.css === null) {
        ELEMENT.removeAttribute("style");
      } else {
        ELEMENT.setAttribute("style", PREVIOUS.css);
      }
      ELEMENT.hidden = PREVIOUS.hidden;
      ELEMENT.replaceChildren(...PREVIOUS.children);
      if (PREVIOUS.parent) {
        PREVIOUS.parent.insertBefore(
          ELEMENT,
          PREVIOUS.marker?.parentNode === PREVIOUS.parent ? PREVIOUS.marker : PREVIOUS.next?.parentNode === PREVIOUS.parent ? PREVIOUS.next : null
        );
      } else {
        ELEMENT.remove();
      }
      PREVIOUS.marker?.remove();
    }
    this.entries.delete(id);
    this.stats.nodes--;
    return true;
  }
  dispose() {
    if (this.disposed) {
      return;
    }
    for (const ID of this.entries.keys()) {
      this.remove(ID);
    }
    this.disposed = true;
  }
};
export {
  ActionHints,
  DOMHud,
  MultiplayerStatus,
  FIXED_TICK_NEED_AT as fixedTickNeedAt,
  MEASURE_TICK_HEADROOM as measureTickHeadroom,
  mountMultiplayerStatusBadge,
  PAINT_ANCHORED as paintAnchored,
  RESOLVE_ANCHOR_INTO as resolveAnchorInto,
  RESOLVE_LABEL_INTO as resolveLabelInto
};
