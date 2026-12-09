// modules/hud/multiplayer-status.js
var N = (value) => Number.isFinite(value) && value >= 0 ? value : null;
var TICK = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
var DIFFERENCE = (a, b) => a === null || b === null ? null : Math.max(0, a - b);
var ROUND = (value) => value === null ? "—" : String(Math.round(value));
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
    const DISPLAY = N(displayedTick);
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
    const RECEIVED = TICK(data.receivedTick);
    const APPLIED = TICK(data.appliedTick);
    const SAME_AUTHORITY = data.epoch != null && data.server?.epoch === data.epoch && Number.isFinite(data.server.at) && now >= data.server.at && now - data.server.at <= this.serverFreshMs;
    const CONFIRMED = SAME_AUTHORITY ? TICK(data.server.confirmedTick) : null;
    const SERVER = CONFIRMED === null ? null : Math.max(CONFIRMED, RECEIVED ?? 0);
    const BACKLOG = DIFFERENCE(RECEIVED, APPLIED);
    const BEHIND = DIFFERENCE(SERVER, APPLIED);
    const DISPLAY = data.interpolated === false ? APPLIED : this.lastFrame?.display ?? null;
    const BUFFER_MS = DIFFERENCE(APPLIED, DISPLAY) === null ? null : DIFFERENCE(APPLIED, DISPLAY) * this.tickMs;
    const ARRIVAL_AGE_MS = N(data.arrivalAgeMs);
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
    const GATE = SAME_AUTHORITY ? data.server.gate : null;
    const STALLED_FRAME = FRAME_P99_MS !== null && FRAME_P99_MS >= 50;
    const STALLED_ARRIVAL = ARRIVAL_AGE_MS !== null && ARRIVAL_AGE_MS >= this.tickMs * 2.5;
    let next = "healthy";
    if (STOPPED) {
      next = STOPPED;
    } else if (BACKLOG > 0 && PREV?.backlog > BACKLOG && APPLIED > PREV.applied) {
      next = "catchingUp";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2 && N(data.simulationP99Ms) !== null && data.simulationP99Ms >= this.tickMs) {
      next = "simulationSlow";
    } else if (BACKLOG >= 2 && PREV?.backlog >= 2) {
      next = "backlogged";
    } else if (GATE === "report") {
      next = "reportWait";
    } else if (GATE === "transition") {
      next = "syncing";
    } else if (STALLED_FRAME && STALLED_ARRIVAL) {
      next = "uncertain";
    } else if (SAME_AUTHORITY && N(data.server.clockTps) !== null && data.server.clockTps < 1e3 / this.tickMs * 0.8 && STALLED_ARRIVAL) {
      next = "serverSlow";
    } else if (BACKLOG === 0 && STALLED_ARRIVAL && (this.holding || data.interpolated === false)) {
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
      rttMs: N(data.rttMs),
      targetTps: 1e3 / this.tickMs,
      tps: TPS,
      fps: FPS,
      behind: BEHIND,
      serverTick: SERVER,
      serverClock: SAME_AUTHORITY ? TICK(data.server.clock) : null,
      serverAgeMs: SAME_AUTHORITY ? now - data.server.at : null,
      receivedTick: RECEIVED,
      appliedTick: APPLIED,
      displayedTick: DISPLAY,
      backlog: BACKLOG,
      bufferMs: BUFFER_MS,
      underruns: this.underruns,
      frameP99Ms: FRAME_P99_MS,
      arrivalAgeMs: ARRIVAL_AGE_MS,
      arrivalP99Ms: N(data.arrivalP99Ms),
      simulationP99Ms: N(data.simulationP99Ms),
      responseP99Ms: N(data.responseP99Ms),
      inputApplyP99Ms: N(data.inputApplyP99Ms),
      serverPublishP99Ms: SAME_AUTHORITY ? N(data.server.publishP99Ms) : null,
      serverTps: SAME_AUTHORITY ? N(data.server.tps) : null,
      clockTps: SAME_AUTHORITY ? N(data.server.clockTps) : null,
      queueMaxMs: SAME_AUTHORITY ? N(data.server.queueMaxMs) : null
    };
    return this.current;
  }
};
var KO = {
  label: "멀티플레이 상태",
  ping: "핑",
  same: "서버와 같은 시점",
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
    "서버 정보 나이"
  ]
};
var EN = {
  label: "Multiplayer status",
  ping: "Ping",
  same: "Caught up to server",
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
    "Server sample age"
  ]
};
var MS = (value) => value === null ? "—" : `${ROUND(value)} ms`;
var REPLACE = (node, text) => {
  if (node.textContent !== text) {
    node.textContent = text;
  }
};
function mountMultiplayerStatusBadge(root, { locale = "ko" } = {}) {
  const DOC = root.ownerDocument;
  const DETAILS = DOC.createElement("details");
  DETAILS.className = "gk-multiplayer-status";
  const SUMMARY = DOC.createElement("summary");
  const HEADING = DOC.createElement("strong");
  const LIST = DOC.createElement("dl");
  const PAIRS = Array.from(KO.rows, () => [DOC.createElement("dt"), DOC.createElement("dd")]);
  LIST.append(...PAIRS.flat());
  DETAILS.append(SUMMARY, HEADING, LIST);
  root.append(DETAILS);
  DETAILS.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && DETAILS.open) {
      DETAILS.open = false;
      SUMMARY.focus();
      event.stopPropagation();
    }
  });
  return {
    update(s, language = locale) {
      if (!s) {
        return;
      }
      const DICT = language === "ko" ? KO : EN;
      if (SUMMARY.title !== DICT.label) {
        SUMMARY.title = DICT.label;
      }
      const LATENCY = s.rttMs === null ? "—" : `${ROUND(s.rttMs)}ms`;
      const GAP = s.behind === null ? "—" : s.behind === 0 ? DICT.same : DICT.behind(s.behind);
      REPLACE(SUMMARY, `${DICT.ping} ${LATENCY} · ${ROUND(s.tps)} TPS / ${ROUND(s.fps)} FPS · ${GAP}`);
      REPLACE(HEADING, DICT[s.state] ?? DICT.uncertain);
      if (DETAILS.dataset.state !== s.state) {
        DETAILS.dataset.state = s.state;
      }
      const VALUES = [
        s.serverTick,
        s.receivedTick,
        s.appliedTick,
        s.displayedTick === null ? null : s.displayedTick.toFixed(1),
        s.backlog,
        s.serverClock,
        `${ROUND(s.serverTps)} / ${ROUND(s.clockTps)}`,
        MS(s.serverPublishP99Ms),
        `${MS(s.arrivalP99Ms)} / ${MS(s.arrivalAgeMs)}`,
        `${MS(s.simulationP99Ms)} / ${MS(s.frameP99Ms)}`,
        `${MS(s.bufferMs)} / ${s.underruns}`,
        `${MS(s.responseP99Ms)} / ${MS(s.inputApplyP99Ms)}`,
        MS(s.queueMaxMs),
        MS(s.serverAgeMs)
      ];
      PAIRS.forEach(([label, value], i) => {
        REPLACE(label, DICT.rows[i]);
        REPLACE(value, VALUES[i] === null ? "—" : String(VALUES[i]));
      });
    },
    close() {
      DETAILS.open = false;
    },
    dispose() {
      DETAILS.remove();
    }
  };
}

// modules/hud/index.js
var FINITE = (value, name) => {
  if (!Number.isFinite(value)) {
    throw new TypeError(`${name} must be finite`);
  }
  return value;
};
function resolveAnchorInto(camera, anchor, out) {
  const SPACE = anchor.space ?? "world";
  if (SPACE === "world") {
    camera.worldToScreenInto(anchor.x, anchor.y, anchor.z ?? 0, out);
  } else if (SPACE === "screen") {
    out.x = FINITE(anchor.x, "x");
    out.y = FINITE(anchor.y, "y");
  } else {
    throw new RangeError("anchor.space must be world or screen");
  }
  out.x += FINITE(anchor.offsetX ?? 0, "offsetX");
  out.y += FINITE(anchor.offsetY ?? 0, "offsetY");
  const MARGIN = FINITE(anchor.margin ?? 0, "margin");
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
    resolveAnchorInto(this.camera, anchor, POINT);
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
    resolveAnchorInto(this.camera, NEXT, ENTRY.point);
    ENTRY.anchor = NEXT;
    return this;
  }
  update() {
    this._ready();
    for (const ENTRY of this.entries.values()) {
      const POINT = resolveAnchorInto(this.camera, ENTRY.anchor, ENTRY.point);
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
function paintAnchored(camera, anchor, out, paint) {
  if (typeof paint !== "function") {
    throw new TypeError("paint required");
  }
  resolveAnchorInto(camera, anchor, out);
  if (out.visible) {
    paint(out);
  }
  return out.visible;
}
export {
  DOMHud,
  MultiplayerStatus,
  mountMultiplayerStatusBadge,
  paintAnchored,
  resolveAnchorInto
};
