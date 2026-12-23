// modules/community/party.js
var FRAME_LIMIT = 4096;
var HELLO_TIMEOUT_MS = 5e3;
var TRIP_TIMEOUT_MS = 4e4;
var MAX_MEMBERS = 20;
var PARTY_KEY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
function validParty(value, limit) {
  return typeof value?.key === "string" && PARTY_KEY.test(value.key) && Number.isInteger(value.size) && value.size >= 2 && value.size <= limit && Number.isInteger(value.slot) && value.slot >= 0 && value.slot < value.size;
}
function identifier(value) {
  return typeof value === "string" && value.length <= 512 && !!value.trim();
}
function read(data) {
  if (typeof data !== "string" || data.length > FRAME_LIMIT) {
    throw new Error("Invalid party frame");
  }
  return JSON.parse(data);
}
function checkOptions(protocol, version, timeoutMs) {
  if (!identifier(protocol) || version !== void 0 && !identifier(version) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("Invalid party protocol or timeout");
  }
}
function failure() {
  return new Error("Party admission cancelled");
}
async function openParty({
  healthUrl,
  party,
  protocol,
  version,
  meta = null,
  signal,
  onAbort = () => {
  },
  timeoutMs = TRIP_TIMEOUT_MS + 2e3,
  WebSocketClass: socketClass = globalThis.WebSocket
}) {
  checkOptions(protocol, version, timeoutMs);
  if (!validParty(party, MAX_MEMBERS) || typeof onAbort !== "function") {
    throw new TypeError("Invalid party client");
  }
  signal.throwIfAborted();
  const URL2 = new globalThis.URL("/party", healthUrl);
  if (!["http:", "https:", "ws:", "wss:"].includes(URL2.protocol)) {
    throw new TypeError("Invalid party endpoint");
  }
  URL2.protocol = URL2.protocol === "https:" || URL2.protocol === "wss:" ? "wss:" : "ws:";
  const HELLO = JSON.stringify({
    type: "join",
    protocol,
    version,
    key: party.key,
    slot: party.slot,
    size: party.size,
    meta
  });
  if (HELLO.length > FRAME_LIMIT) {
    throw new RangeError("Party metadata too large");
  }
  const SOCKET = new socketClass(URL2.href);
  let pending, phase = "joining";
  const TIMER = setTimeout(() => stop(failure()), timeoutMs);
  function abort() {
    stop(signal.reason);
  }
  function stop(error) {
    if (phase === "closed") {
      return;
    }
    phase = "closed";
    clearTimeout(TIMER);
    signal.removeEventListener("abort", abort);
    SOCKET.onopen = SOCKET.onmessage = SOCKET.onerror = SOCKET.onclose = null;
    SOCKET.close();
    pending?.reject(error ?? failure());
    pending = null;
    if (error && !signal.aborted) {
      onAbort(error);
    }
  }
  function request(body, expected, next) {
    const REPLY = Promise.withResolvers();
    pending = { ...REPLY, expected, next };
    function send() {
      if (phase === "closed") {
        return;
      }
      try {
        SOCKET.send(body);
      } catch (error) {
        stop(error);
      }
    }
    if (SOCKET.readyState === 0) {
      SOCKET.onopen = send;
    } else if (SOCKET.readyState === 1) {
      send();
    } else {
      stop(failure());
    }
    return REPLY.promise;
  }
  signal.addEventListener("abort", abort, { once: true });
  SOCKET.onerror = SOCKET.onclose = () => stop(failure());
  SOCKET.onmessage = ({ data }) => {
    let packet;
    try {
      packet = read(data);
    } catch (error) {
      stop(error);
      return;
    }
    if (!pending || packet?.type !== pending.expected) {
      stop(failure());
      return;
    }
    const REPLY = pending;
    pending = null;
    phase = REPLY.next;
    if (phase === "committed") {
      stop();
    }
    REPLY.resolve(packet);
  };
  const RESULT = await request(HELLO, "negotiated", "warming");
  return {
    negotiated: RESULT.value,
    async reserve() {
      if (phase !== "warming") {
        throw failure();
      }
      phase = "reserving";
      const SEAT = await request('{"type":"ready"}', "reserved", "admitting");
      if (!identifier(SEAT.channel) || !identifier(SEAT.ticket)) {
        stop(failure());
        throw failure();
      }
      return { channel: SEAT.channel, ticket: SEAT.ticket };
    },
    async admitted() {
      if (phase !== "admitting") {
        throw failure();
      }
      phase = "committing";
      await request('{"type":"admitted"}', "committed", "committed");
    },
    close: () => stop()
  };
}
function createPartyLobby({
  protocol,
  version,
  maxPartySize,
  validateMeta = (meta) => meta === null,
  negotiate = () => null,
  assign,
  cancel,
  onError = (error) => console.error(error),
  timeoutMs = TRIP_TIMEOUT_MS
}) {
  checkOptions(protocol, version, timeoutMs);
  if (!Number.isInteger(maxPartySize) || maxPartySize < 2 || maxPartySize > MAX_MEMBERS || ![validateMeta, negotiate, assign, cancel, onError].every((fn) => typeof fn === "function")) {
    throw new TypeError("Invalid party lobby");
  }
  const TRIPS = /* @__PURE__ */ new Map();
  return (socket) => {
    let participant, closed = false;
    const TIMER = setTimeout(() => reject("Missing party hello"), HELLO_TIMEOUT_MS);
    function drop() {
      if (closed) {
        return;
      }
      closed = true;
      clearTimeout(TIMER);
      participant?.close();
    }
    function reject(reason) {
      drop();
      if (socket.readyState === 1) {
        socket.close(1008, reason);
      }
    }
    socket.addEventListener("close", drop);
    socket.addEventListener("error", drop);
    socket.addEventListener("message", ({ data }) => {
      if (closed) {
        return;
      }
      let packet;
      try {
        packet = read(data);
      } catch {
        reject("Invalid party frame");
        return;
      }
      if (participant) {
        participant.receive(packet);
        return;
      }
      if (packet?.type !== "join" || packet.protocol !== protocol || packet.version !== version || !validParty(packet, maxPartySize)) {
        reject("Invalid party hello");
        return;
      }
      try {
        if (validateMeta(packet.meta, packet.slot) !== true) {
          reject("Invalid party metadata");
          return;
        }
        if (!TRIPS.has(packet.key)) {
          TRIPS.set(
            packet.key,
            createTrip(packet.size, {
              negotiate,
              assign,
              cancel,
              onError,
              timeoutMs,
              release: () => TRIPS.delete(packet.key)
            })
          );
        }
        clearTimeout(TIMER);
        participant = TRIPS.get(packet.key).add(socket, packet);
        if (!participant) {
          reject("Party slot unavailable");
        }
      } catch (error) {
        reject("Invalid party operation");
        onError(error);
      }
    });
  };
}
function createTrip(size, { negotiate, assign, cancel, onError, timeoutMs, release }) {
  const PLAYERS = /* @__PURE__ */ new Map();
  let phase = "joining", value, lease;
  const TIMER = setTimeout(() => finish(false), timeoutMs);
  function every(check) {
    return PLAYERS.size === size && [...PLAYERS.values()].every(check);
  }
  function finish(success) {
    if (phase === "closed") {
      return;
    }
    phase = "closed";
    clearTimeout(TIMER);
    release();
    if (!success && lease) {
      void Promise.resolve().then(() => cancel(value, lease)).catch(onError);
    }
    for (const { socket: SOCKET } of PLAYERS.values()) {
      if (SOCKET.readyState !== 1) {
        continue;
      }
      try {
        SOCKET.send(JSON.stringify({ type: success ? "committed" : "cancelled" }));
      } catch (error) {
        onError(error);
      }
      SOCKET.close(1e3, "Party rendezvous finished");
    }
  }
  async function reserve() {
    phase = "reserving";
    const RESULT = await assign(value, size);
    if (RESULT?.status !== "assigned") {
      finish(false);
      return;
    }
    if (phase === "closed") {
      await cancel(value, RESULT);
      return;
    }
    lease = RESULT;
    const { channel: CHANNEL, tickets: TICKETS } = RESULT;
    if (!identifier(CHANNEL) || !Array.isArray(TICKETS) || TICKETS.length !== size || new Set(TICKETS).size !== size || !Array.from(TICKETS).every(identifier) || !every((p) => p.socket.readyState === 1)) {
      finish(false);
      return;
    }
    phase = "admitting";
    for (const [SLOT, P] of PLAYERS) {
      P.socket.send(JSON.stringify({ type: "reserved", channel: CHANNEL, ticket: TICKETS[SLOT] }));
    }
  }
  return {
    add(socket, { slot, meta, size: expected }) {
      if (phase !== "joining" || expected !== size || PLAYERS.has(slot)) {
        return null;
      }
      const MEMBER = { socket, meta };
      PLAYERS.set(slot, MEMBER);
      if (PLAYERS.size === size) {
        try {
          value = negotiate(Array.from({ length: size }, (_, i) => PLAYERS.get(i).meta));
          if (value === void 0 || value?.then) {
            throw new TypeError("Expected synchronous party negotiation");
          }
          const FRAME = JSON.stringify({ type: "negotiated", value });
          if (FRAME.length > FRAME_LIMIT) {
            throw new RangeError("Party result too large");
          }
          phase = "warming";
          for (const P of PLAYERS.values()) {
            P.socket.send(FRAME);
          }
        } catch (error) {
          finish(false);
          onError(error);
          return null;
        }
      }
      return {
        close: () => finish(false),
        receive(packet) {
          if (phase === "closed") {
            return;
          }
          if (phase === "warming" && packet?.type === "ready" && !MEMBER.ready) {
            MEMBER.ready = true;
            if (every((p) => p.ready)) {
              void reserve().catch((error) => {
                finish(false);
                onError(error);
              });
            }
          } else if (phase === "admitting" && packet?.type === "admitted" && !MEMBER.admitted) {
            MEMBER.admitted = true;
            if (every((p) => p.admitted && p.socket.readyState === 1)) {
              finish(true);
            }
          } else {
            finish(false);
          }
        }
      };
    }
  };
}

// modules/boot/load-mode.js
var LOAD_MODES = Object.freeze(["full", "idle"]);
function normalizeLoadMode(mode, fallback = "full") {
  const RESOLVED = mode ?? fallback;
  if (!LOAD_MODES.includes(RESOLVED)) {
    throw new TypeError(`Expected a load mode of ${LOAD_MODES.join(" or ")}`);
  }
  return RESOLVED;
}
function scheduleLoad(mode, start) {
  const RESOLVED = normalizeLoadMode(mode);
  if (typeof start !== "function") {
    throw new TypeError("Expected a load start function");
  }
  let started = false;
  let cancelled = false;
  let idleId = null;
  let timer = null;
  let resolvePromise;
  let rejectPromise;
  const PROMISE = new Promise((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  function clearWait() {
    if (idleId !== null && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(idleId);
    }
    idleId = null;
    clearTimeout(timer);
    timer = null;
  }
  function begin() {
    if (started || cancelled) {
      return;
    }
    started = true;
    clearWait();
    Promise.resolve().then(start).then(resolvePromise, rejectPromise);
  }
  if (RESOLVED === "full") {
    begin();
  } else if (typeof requestIdleCallback === "function") {
    idleId = requestIdleCallback(begin, { timeout: 1500 });
  } else {
    timer = setTimeout(begin, 100);
  }
  return Object.freeze({
    promise: PROMISE,
    get started() {
      return started;
    },
    promote() {
      begin();
    },
    cancel() {
      if (started || cancelled) {
        return false;
      }
      cancelled = true;
      clearWait();
      rejectPromise(new DOMException("Idle load cancelled", "AbortError"));
      return true;
    }
  });
}

// modules/community/showcase.js
function localized(value) {
  const TEXT = typeof value === "string" ? value : value?.[navigator.language?.startsWith("ko") ? "ko" : "en"];
  if (typeof TEXT !== "string" || !TEXT.trim()) {
    throw new TypeError("Expected a showcase caption");
  }
  return TEXT;
}
function showcaseTitle(value) {
  if (!value || typeof value !== "object" || typeof value.ko !== "string" || !value.ko.trim() || typeof value.en !== "string" || !value.en.trim()) {
    throw new TypeError("Expected a showcase title as a { ko, en } pair");
  }
  return localized(value);
}
var SHOWCASE_READY_ATTRIBUTE = "data-showcase-ready";
var DEFAULT_READY = (win) => win.document?.documentElement?.dataset.showcaseReady === "1";
var SHOWCASE_DEFAULT_SRC = "./?showcaseDemo=1";
var SHOWCASE_PAUSED_ATTRIBUTE = "data-showcase-paused";
var SHOWCASE_PAUSE_EVENT = "bloom-showcase-pause";
var SHOWCASE_RESUME_EVENT = "bloom-showcase-resume";
function bindShowcasePause({ pause, resume } = {}) {
  if (typeof pause !== "function" || typeof resume !== "function") {
    throw new TypeError("Expected showcase pause and resume callbacks");
  }
  let paused = document.documentElement.dataset.showcasePaused === "1";
  const ON_PAUSE = () => {
    if (!paused) {
      paused = true;
      pause();
    }
  };
  const ON_RESUME = () => {
    if (paused) {
      paused = false;
      resume();
    }
  };
  window.addEventListener(SHOWCASE_PAUSE_EVENT, ON_PAUSE);
  window.addEventListener(SHOWCASE_RESUME_EVENT, ON_RESUME);
  if (paused) {
    pause();
  }
  return () => {
    window.removeEventListener(SHOWCASE_PAUSE_EVENT, ON_PAUSE);
    window.removeEventListener(SHOWCASE_RESUME_EVENT, ON_RESUME);
  };
}
function createCommunityShowcase({
  src = SHOWCASE_DEFAULT_SRC,
  title,
  tips,
  ready = DEFAULT_READY,
  start,
  poster
}) {
  if (!Array.isArray(tips) || tips.length === 0 || typeof ready !== "function" || typeof src !== "string" || !src) {
    throw new TypeError("Expected a live Community showcase");
  }
  const DEMO = new URL(src, location.href);
  const POSTER = poster === void 0 ? null : new URL(poster, location.href);
  if (POSTER && POSTER.origin !== location.origin) {
    throw new Error("Expected a same-origin showcase poster");
  }
  if (DEMO.origin !== location.origin || DEMO.searchParams.has("bloomCommunity")) {
    throw new Error("Expected an isolated same-origin demo");
  }
  const CAPTION = showcaseTitle(title);
  const LINES = tips.map(localized);
  const ROOT = document.createElement("div");
  ROOT.dataset.communityShowcase = "";
  ROOT.setAttribute("role", "dialog");
  ROOT.setAttribute("aria-modal", "true");
  ROOT.setAttribute("aria-label", CAPTION);
  ROOT.inert = true;
  ROOT.style.cssText = "position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;background:#101c2f!important;color:#fff!important;overflow:hidden!important;display:block!important;box-sizing:border-box!important;visibility:hidden!important;z-index:2147483647!important";
  const SURFACE = document.createElement("div");
  ROOT.append(SURFACE);
  const SHADOW = SURFACE.attachShadow({ mode: "open" });
  SHADOW.innerHTML = `<style>
        :host{display:grid;height:100%;grid-template-rows:minmax(0,1fr) auto;color:#f6f8ff;font:500 14px/1.45 system-ui,sans-serif;text-align:left;letter-spacing:normal}
        .stage{position:relative;min-height:0}
        iframe{width:100%;height:100%;border:none;pointer-events:none;display:block;background:#101c2f;visibility:hidden}
        iframe[data-live]{visibility:visible}
        .loading{position:absolute;inset:0;display:grid;place-items:center;color:#b9c8e8;background:#101c2f}
        .loading[hidden]{display:none}
        .poster{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
        .poster[hidden]{display:none}
        article{background:#162640;border-top:1px solid #ffffff30;padding:14px 18px;max-height:35vh;overflow:auto}
        h2{margin:0 0 8px;font-size:18px;color:#ffda88;line-height:1.3}
        ul{padding-left:18px;margin:0}li+li{margin-top:4px}li::marker{color:#80e2cb}
        @media(max-height:390px){article{padding:7px 13px;font-size:12px}h2{font-size:15px;margin-bottom:4px}}
    </style><div class="stage"><iframe tabindex="-1" inert></iframe><img class="poster" alt="" hidden><div class="loading" hidden></div></div><article><h2></h2><ul></ul></article>`;
  SHADOW.querySelector("h2").textContent = CAPTION;
  const LIST = SHADOW.querySelector("ul");
  for (const LINE of LINES) {
    const ITEM = document.createElement("li");
    ITEM.textContent = LINE;
    LIST.append(ITEM);
  }
  const FRAME = SHADOW.querySelector("iframe");
  const LOADING = SHADOW.querySelector(".loading");
  const POSTER_IMAGE = SHADOW.querySelector(".poster");
  if (POSTER) {
    POSTER_IMAGE.src = POSTER.href;
    POSTER_IMAGE.hidden = false;
  }
  LOADING.textContent = navigator.language?.startsWith("ko") ? "시연 준비 중…" : "Preparing the demo…";
  FRAME.title = CAPTION;
  let state = "idle";
  let scheduled = null;
  let timer = 0;
  let cleanup = null;
  let opened = false;
  let navigated = false;
  let deadline = 0;
  let lastError = null;
  let lifecycle = Promise.resolve();
  function showLoading() {
    LOADING.hidden = state === "ready";
    POSTER_IMAGE.hidden = !POSTER || state === "ready";
    if (state === "ready") {
      FRAME.dataset.live = "";
    } else {
      delete FRAME.dataset.live;
    }
  }
  function stopPolling() {
    clearInterval(timer);
    timer = 0;
  }
  function signalDemo(paused) {
    const DEMO_WINDOW = FRAME.contentWindow;
    const ROOT_ELEMENT = DEMO_WINDOW?.document?.documentElement;
    if (!DEMO_WINDOW || !ROOT_ELEMENT) {
      return;
    }
    if (paused) {
      ROOT_ELEMENT.dataset.showcasePaused = "1";
    } else {
      delete ROOT_ELEMENT.dataset.showcasePaused;
    }
    DEMO_WINDOW.dispatchEvent(new DEMO_WINDOW.CustomEvent(paused ? SHOWCASE_PAUSE_EVENT : SHOWCASE_RESUME_EVENT));
  }
  function sized() {
    const RECT = ROOT.getBoundingClientRect();
    return RECT.width > 0 && RECT.height > 0;
  }
  function begin() {
    lifecycle = lifecycle.then(async () => {
      if (cleanup || state !== "ready") {
        return;
      }
      try {
        const DISPOSE = await start?.(FRAME.contentWindow);
        if (state === "disposed" || !opened) {
          await DISPOSE?.();
          return;
        }
        cleanup = DISPOSE ?? null;
      } catch (error) {
        fail(error);
      }
    });
    return lifecycle;
  }
  function endDemo() {
    lifecycle = lifecycle.then(async () => {
      const DISPOSE = cleanup;
      cleanup = null;
      await DISPOSE?.();
    });
    return lifecycle;
  }
  function fail(error) {
    if (state === "disposed" || state === "failed") {
      return;
    }
    state = "failed";
    stopPolling();
    console.error(error);
    showLoading();
    LOADING.hidden = false;
    LOADING.textContent = navigator.language?.startsWith("ko") ? "시연을 불러오지 못했어요." : "The demo could not be loaded.";
  }
  function navigate() {
    navigated = false;
    lastError = null;
    deadline = Date.now() + 3e4;
    FRAME.src = DEMO.href;
  }
  FRAME.addEventListener("load", () => {
    if (state !== "loading" || !FRAME.src || FRAME.src === "about:blank") {
      return;
    }
    const ENTRY = FRAME.contentWindow?.performance?.getEntriesByType?.("navigation")?.find((entry) => entry.name === DEMO.href);
    if (ENTRY && ENTRY.responseStatus >= 400) {
      fail(new Error(`Showcase demo responded ${ENTRY.responseStatus}`));
      return;
    }
    navigated = true;
    poll();
  });
  function poll() {
    if (state !== "loading") {
      return;
    }
    if (!FRAME.src || FRAME.src === "about:blank") {
      if (sized()) {
        navigate();
      } else if (opened && Date.now() > deadline) {
        fail(lastError ?? new Error("Showcase host frame has no size"));
      }
      return;
    }
    if (!navigated) {
      if (Date.now() > deadline) {
        fail(lastError ?? new Error("Showcase demo did not load"));
      }
      return;
    }
    try {
      const DEMO_WINDOW = FRAME.contentWindow;
      const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
      if (FAILURE) {
        fail(FAILURE);
        return;
      }
      if (!DEMO_WINDOW || DEMO_WINDOW.location.href === "about:blank" || !ready(DEMO_WINDOW)) {
        if (Date.now() > deadline) {
          fail(lastError ?? new Error("Showcase demo did not become ready"));
        }
        return;
      }
    } catch (error) {
      lastError = error;
      if (Date.now() > deadline) {
        fail(error);
      }
      return;
    }
    stopPolling();
    state = "ready";
    showLoading();
    if (opened) {
      signalDemo(false);
      void begin();
    } else {
      signalDemo(true);
    }
  }
  function preload({ mode } = {}) {
    const MODE = normalizeLoadMode(mode, "idle");
    if (state === "loading") {
      if (MODE === "full") {
        scheduled?.promote();
      }
      return;
    }
    if (state === "ready" || state === "disposed") {
      return;
    }
    state = "loading";
    scheduled = scheduleLoad(MODE, () => {
      scheduled = null;
      if (state === "loading") {
        startLoading();
      }
    });
    scheduled.promise.catch(() => {
    });
  }
  function startLoading() {
    LOADING.textContent = navigator.language?.startsWith("ko") ? "시연 준비 중…" : "Preparing the demo…";
    showLoading();
    if (!ROOT.isConnected) {
      document.body.append(ROOT);
    }
    if (FRAME.src && FRAME.src !== "about:blank") {
      navigated = false;
      FRAME.src = "about:blank";
    }
    deadline = Date.now() + 3e4;
    stopPolling();
    timer = setInterval(poll, 100);
    poll();
  }
  function hide() {
    ROOT.style.setProperty("visibility", "hidden", "important");
    ROOT.inert = true;
  }
  function open(connection) {
    if (connection.surface !== "panel" || connection.action !== "showcase") {
      throw new TypeError("Expected a live Community showcase");
    }
    connection.signal.throwIfAborted();
    connection.onClose(connection.requestReturn);
    connection.onDeactivate(async () => {
      opened = false;
      hide();
      if (state === "ready") {
        signalDemo(true);
      }
      await endDemo();
    });
    const ON_KEY = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void connection.requestReturn();
      }
    };
    document.addEventListener("keydown", ON_KEY, { signal: connection.signal });
    if (!ROOT.isConnected) {
      document.body.append(ROOT);
    }
    ROOT.style.setProperty("visibility", "visible", "important");
    ROOT.inert = false;
    opened = true;
    if (state === "loading" && (!FRAME.src || FRAME.src === "about:blank")) {
      deadline = Date.now() + 3e4;
    }
    connection.ready();
    if (state === "ready") {
      signalDemo(false);
      void begin();
    } else {
      preload({ mode: "full" });
    }
  }
  async function dispose() {
    if (state === "disposed") {
      return;
    }
    state = "disposed";
    opened = false;
    scheduled?.cancel();
    scheduled = null;
    stopPolling();
    try {
      await endDemo();
    } finally {
      ROOT.remove();
    }
  }
  return Object.freeze({ preload, open, dispose });
}

// modules/community/index.js
function randomPeerId() {
  const BYTES = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return Array.from(BYTES, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function hallSignaler(connection, { identity, signal }) {
  signal.throwIfAborted();
  connection.signal.throwIfAborted();
  const ID = identity?.id ?? randomPeerId();
  const LISTENERS = /* @__PURE__ */ new Set();
  let closed = false;
  const UNSUBSCRIBE = connection.onSignal((packet) => {
    if (closed || packet.from === ID || packet.to !== "*" && packet.to !== ID) {
      return;
    }
    for (const LISTENER of LISTENERS) {
      LISTENER(packet);
    }
  });
  function close() {
    if (closed) {
      return;
    }
    closed = true;
    UNSUBSCRIBE();
    LISTENERS.clear();
    signal.removeEventListener("abort", close);
    connection.signal.removeEventListener("abort", close);
    identity?.close();
  }
  signal.addEventListener("abort", close, { once: true });
  connection.signal.addEventListener("abort", close, { once: true });
  return {
    id: ID,
    close,
    subscribe(listener) {
      if (closed) {
        throw Error("Community signaling has ended");
      }
      LISTENERS.add(listener);
      return () => LISTENERS.delete(listener);
    },
    async send(to, message) {
      if (closed || await connection.sendSignal({ from: ID, to, message }) === false) {
        throw Error("Community signal unavailable");
      }
    }
  };
}
function createCommunityDuel(connection) {
  const PARTY = connection?.party;
  if (PARTY?.size !== 2 || ![0, 1].includes(PARTY.slot) || typeof PARTY.key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(PARTY.key) || typeof connection.sendSignal !== "function" || typeof connection.onSignal !== "function") {
    throw new TypeError("Expected a two-seat Community activation");
  }
  connection.signal.throwIfAborted();
  const ROOM = String(parseInt(PARTY.key.slice(0, 8), 16) % 1e4).padStart(4, "0");
  return Object.freeze({
    role: PARTY.slot === 0 ? "host" : "join",
    room: ROOM,
    namespace: "bloom-community",
    collisionCheckMs: 0,
    signalerFactory: (options) => hallSignaler(connection, options)
  });
}
var PEER_ID = /^[0-9a-f]{64}$/u;
var SIGNAL_TYPES = /* @__PURE__ */ new Set(["presence", "discover", "offer", "answer", "ice", "bye"]);
function createDuelRelay(roomId, key, participants, send) {
  if (participants.length !== 2 || participants[0] === participants[1]) {
    throw new TypeError("Expected two distinct seats");
  }
  const SEATS = [...participants];
  const IDS = /* @__PURE__ */ new Map();
  return (member, frame) => {
    if (frame.roomId !== roomId || frame.key !== key || !frame.packet) {
      return;
    }
    const OTHER = SEATS.find((seat) => seat !== member);
    if (!SEATS.includes(member) || OTHER.socket?.readyState !== 1) {
      return;
    }
    const { from: FROM, to: TO, message: MESSAGE } = frame.packet;
    if (typeof FROM !== "string" || !PEER_ID.test(FROM) || typeof TO !== "string" || TO !== "*" && !PEER_ID.test(TO) || !SIGNAL_TYPES.has(MESSAGE?.type) && !(MESSAGE?.type === "group" && MESSAGE.mode === "dynamic" && MESSAGE.version === 1 && typeof MESSAGE.op === "string") || FROM === TO || IDS.has(member) && IDS.get(member) !== FROM || IDS.get(OTHER) === FROM || TO !== "*" && IDS.get(OTHER) !== TO) {
      return;
    }
    IDS.set(member, FROM);
    send(OTHER.socket, { type: "game-signal", roomId, key, packet: { from: FROM, to: TO, message: MESSAGE } });
  };
}
export {
  SHOWCASE_DEFAULT_SRC,
  SHOWCASE_PAUSED_ATTRIBUTE,
  SHOWCASE_PAUSE_EVENT,
  SHOWCASE_READY_ATTRIBUTE,
  SHOWCASE_RESUME_EVENT,
  bindShowcasePause,
  createCommunityDuel,
  createCommunityShowcase,
  createDuelRelay,
  createPartyLobby,
  openParty
};
