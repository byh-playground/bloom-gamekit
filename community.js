// modules/community/party.js
var Party = class _Party {
  static validParty(value, limit) {
    return typeof value?.key === "string" && PARTY_KEY.test(value.key) && Number.isInteger(value.size) && value.size >= 2 && value.size <= limit && Number.isInteger(value.slot) && value.slot >= 0 && value.slot < value.size;
  }
  static identifier(value) {
    return typeof value === "string" && value.length <= 512 && !!value.trim();
  }
  static read(data) {
    if (typeof data !== "string" || data.length > FRAME_LIMIT) {
      throw new Error("Invalid party frame");
    }
    return JSON.parse(data);
  }
  static checkOptions(protocol, version, timeoutMs) {
    if (!_Party.identifier(protocol) || version !== void 0 && !_Party.identifier(version) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TypeError("Invalid party protocol or timeout");
    }
  }
  static failure() {
    return new Error("Party admission cancelled");
  }
};
var FRAME_LIMIT = 4096;
var HELLO_TIMEOUT_MS = 5e3;
var TRIP_TIMEOUT_MS = 4e4;
var MAX_MEMBERS = 20;
var PARTY_KEY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
async function openParty(options, ...args) {
  return new CommunityParty().open(options, ...args);
}
var CommunityParty = class {
  #signal;
  #onAbort;
  #socket;
  #pending;
  #phase;
  #timer;
  #result;
  async open({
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
    this.#signal = signal;
    this.#onAbort = onAbort;
    Party.checkOptions(protocol, version, timeoutMs);
    if (!Party.validParty(party, MAX_MEMBERS) || typeof this.#onAbort !== "function") {
      throw new TypeError("Invalid party client");
    }
    this.#signal.throwIfAborted();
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
    this.#socket = new socketClass(URL2.href);
    this.#phase = "joining";
    this.#timer = setTimeout(() => this.#stop(Party.failure()), timeoutMs);
    this.#signal.addEventListener("abort", this.#abort, { once: true });
    this.#socket.onerror = this.#socket.onclose = () => this.#stop(Party.failure());
    this.#socket.onmessage = ({ data }) => {
      let packet;
      try {
        packet = Party.read(data);
      } catch (error) {
        this.#stop(error);
        return;
      }
      if (!this.#pending || packet?.type !== this.#pending.expected) {
        this.#stop(Party.failure());
        return;
      }
      const REPLY = this.#pending;
      this.#pending = null;
      this.#phase = REPLY.next;
      if (this.#phase === "committed") {
        this.#stop();
      }
      REPLY.resolve(packet);
    };
    this.#result = await this.#request(HELLO, "negotiated", "warming");
    return {
      negotiated: this.#result.value,
      reserve: this.#reserve,
      admitted: this.#admitted,
      close: this.#close
    };
  }
  #abort = () => {
    this.#stop(this.#signal.reason);
  };
  #stop(error) {
    if (this.#phase === "closed") {
      return;
    }
    this.#phase = "closed";
    clearTimeout(this.#timer);
    this.#signal.removeEventListener("abort", this.#abort);
    this.#socket.onopen = this.#socket.onmessage = this.#socket.onerror = this.#socket.onclose = null;
    this.#socket.close();
    this.#pending?.reject(error ?? Party.failure());
    this.#pending = null;
    if (error && !this.#signal.aborted) {
      (0, this.#onAbort)(error);
    }
  }
  #request = (body, expected, next) => {
    const OWNER = this;
    const REPLY = Promise.withResolvers();
    this.#pending = { ...REPLY, expected, next };
    function send() {
      if (OWNER.#phase === "closed") {
        return;
      }
      try {
        OWNER.#socket.send(body);
      } catch (error) {
        OWNER.#stop(error);
      }
    }
    if (this.#socket.readyState === 0) {
      this.#socket.onopen = send;
    } else if (this.#socket.readyState === 1) {
      send();
    } else {
      this.#stop(Party.failure());
    }
    return REPLY.promise;
  };
  #reserve = async () => {
    if (this.#phase !== "warming") {
      throw Party.failure();
    }
    this.#phase = "reserving";
    const SEAT = await this.#request('{"type":"ready"}', "reserved", "admitting");
    if (!Party.identifier(SEAT.channel) || !Party.identifier(SEAT.ticket)) {
      this.#stop(Party.failure());
      throw Party.failure();
    }
    return { channel: SEAT.channel, ticket: SEAT.ticket };
  };
  #admitted = async () => {
    if (this.#phase !== "admitting") {
      throw Party.failure();
    }
    this.#phase = "committing";
    await this.#request('{"type":"admitted"}', "committed", "committed");
  };
  #close = () => this.#stop();
};
function createPartyLobby(options, ...args) {
  return new PartyLobby().open(options, ...args);
}
var PartyLobby = class {
  #protocol;
  #version;
  #maxPartySize;
  #validateMeta;
  #negotiate;
  #assign;
  #cancel;
  #onError;
  #timeoutMs;
  #trips;
  open({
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
    this.#protocol = protocol;
    this.#version = version;
    this.#maxPartySize = maxPartySize;
    this.#validateMeta = validateMeta;
    this.#negotiate = negotiate;
    this.#assign = assign;
    this.#cancel = cancel;
    this.#onError = onError;
    this.#timeoutMs = timeoutMs;
    Party.checkOptions(this.#protocol, this.#version, this.#timeoutMs);
    if (!Number.isInteger(this.#maxPartySize) || this.#maxPartySize < 2 || this.#maxPartySize > MAX_MEMBERS || ![this.#validateMeta, this.#negotiate, this.#assign, this.#cancel, this.#onError].every(
      (fn) => typeof fn === "function"
    )) {
      throw new TypeError("Invalid party lobby");
    }
    this.#trips = /* @__PURE__ */ new Map();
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
          packet = Party.read(data);
        } catch {
          reject("Invalid party frame");
          return;
        }
        if (participant) {
          participant.receive(packet);
          return;
        }
        if (packet?.type !== "join" || packet.protocol !== this.#protocol || packet.version !== this.#version || !Party.validParty(packet, this.#maxPartySize)) {
          reject("Invalid party hello");
          return;
        }
        try {
          if ((0, this.#validateMeta)(packet.meta, packet.slot) !== true) {
            reject("Invalid party metadata");
            return;
          }
          if (!this.#trips.has(packet.key)) {
            this.#trips.set(
              packet.key,
              createTrip(packet.size, {
                negotiate: this.#negotiate,
                assign: this.#assign,
                cancel: this.#cancel,
                onError: this.#onError,
                timeoutMs: this.#timeoutMs,
                release: () => this.#trips.delete(packet.key)
              })
            );
          }
          clearTimeout(TIMER);
          participant = this.#trips.get(packet.key).add(socket, packet);
          if (!participant) {
            reject("Party slot unavailable");
          }
        } catch (error) {
          reject("Invalid party operation");
          (0, this.#onError)(error);
        }
      });
    };
  }
};
function createTrip(size, options1, ...args) {
  return new PartyTrip().open(size, options1, ...args);
}
var PartyTrip = class {
  #size;
  #negotiate;
  #assign;
  #cancel;
  #onError;
  #release;
  #players;
  #phase;
  #value;
  #lease;
  #timer;
  open(size, { negotiate, assign, cancel, onError, timeoutMs, release }) {
    this.#size = size;
    this.#negotiate = negotiate;
    this.#assign = assign;
    this.#cancel = cancel;
    this.#onError = onError;
    this.#release = release;
    this.#players = /* @__PURE__ */ new Map();
    this.#phase = "joining";
    this.#timer = setTimeout(() => this.#finish(false), timeoutMs);
    return {
      add: this.#add
    };
  }
  #every(check) {
    return this.#players.size === this.#size && [...this.#players.values()].every(check);
  }
  #finish(success) {
    if (this.#phase === "closed") {
      return;
    }
    this.#phase = "closed";
    clearTimeout(this.#timer);
    (0, this.#release)();
    if (!success && this.#lease) {
      void Promise.resolve().then(() => (0, this.#cancel)(this.#value, this.#lease)).catch(this.#onError);
    }
    for (const { socket: SOCKET } of this.#players.values()) {
      if (SOCKET.readyState !== 1) {
        continue;
      }
      try {
        SOCKET.send(JSON.stringify({ type: success ? "committed" : "cancelled" }));
      } catch (error) {
        (0, this.#onError)(error);
      }
      SOCKET.close(1e3, "Party rendezvous finished");
    }
  }
  async #reserve() {
    this.#phase = "reserving";
    const RESULT = await (0, this.#assign)(this.#value, this.#size);
    if (RESULT?.status !== "assigned") {
      this.#finish(false);
      return;
    }
    if (this.#phase === "closed") {
      await (0, this.#cancel)(this.#value, RESULT);
      return;
    }
    this.#lease = RESULT;
    const { channel: CHANNEL, tickets: TICKETS } = RESULT;
    if (!Party.identifier(CHANNEL) || !Array.isArray(TICKETS) || TICKETS.length !== this.#size || new Set(TICKETS).size !== this.#size || !Array.from(TICKETS).every(Party.identifier) || !this.#every((p) => p.socket.readyState === 1)) {
      this.#finish(false);
      return;
    }
    this.#phase = "admitting";
    for (const [SLOT, P] of this.#players) {
      P.socket.send(JSON.stringify({ type: "reserved", channel: CHANNEL, ticket: TICKETS[SLOT] }));
    }
  }
  #add = (socket, { slot, meta, size: expected }) => {
    const OWNER = this;
    if (this.#phase !== "joining" || expected !== this.#size || this.#players.has(slot)) {
      return null;
    }
    const MEMBER = { socket, meta };
    this.#players.set(slot, MEMBER);
    if (this.#players.size === this.#size) {
      try {
        this.#value = (0, this.#negotiate)(
          Array.from({ length: this.#size }, (_, i) => this.#players.get(i).meta)
        );
        if (this.#value === void 0 || this.#value?.then) {
          throw new TypeError("Expected synchronous party negotiation");
        }
        const FRAME = JSON.stringify({ type: "negotiated", value: this.#value });
        if (FRAME.length > FRAME_LIMIT) {
          throw new RangeError("Party result too large");
        }
        this.#phase = "warming";
        for (const P of this.#players.values()) {
          P.socket.send(FRAME);
        }
      } catch (error) {
        this.#finish(false);
        (0, this.#onError)(error);
        return null;
      }
    }
    return {
      close: () => this.#finish(false),
      receive(packet) {
        if (OWNER.#phase === "closed") {
          return;
        }
        if (OWNER.#phase === "warming" && packet?.type === "ready" && !MEMBER.ready) {
          MEMBER.ready = true;
          if (OWNER.#every((p) => p.ready)) {
            void OWNER.#reserve().catch((error) => {
              OWNER.#finish(false);
              (0, OWNER.#onError)(error);
            });
          }
        } else if (OWNER.#phase === "admitting" && packet?.type === "admitted" && !MEMBER.admitted) {
          MEMBER.admitted = true;
          if (OWNER.#every((p) => p.admitted && p.socket.readyState === 1)) {
            OWNER.#finish(true);
          }
        } else {
          OWNER.#finish(false);
        }
      }
    };
  };
};

// modules/community/showcase.js
var Showcase = class _Showcase {
  static localized(value) {
    const TEXT = typeof value === "string" ? value : value?.[navigator.language?.startsWith("ko") ? "ko" : "en"];
    if (typeof TEXT !== "string" || !TEXT.trim()) {
      throw new TypeError("Expected a showcase caption");
    }
    return TEXT;
  }
  // The one title format: a Korean/English pair, each side the product name
  // with an optional ' · description' suffix. A bare string hides which
  // language it is, so it is rejected instead of guessed.
  static showcaseTitle(value) {
    if (!value || typeof value !== "object" || typeof value.ko !== "string" || !value.ko.trim() || typeof value.en !== "string" || !value.en.trim()) {
      throw new TypeError("Expected a showcase title as a { ko, en } pair");
    }
    return _Showcase.localized(value);
  }
  static defaultReady(win) {
    return win.document?.documentElement?.dataset.showcaseReady === "1";
  }
};
var SHOWCASE_READY_ATTRIBUTE = "data-showcase-ready";
var SHOWCASE_DEFAULT_SRC = "./?showcaseDemo=1";
var SHOWCASE_PAUSED_ATTRIBUTE = "data-showcase-paused";
var SHOWCASE_PAUSE_EVENT = "bloom-showcase-pause";
var SHOWCASE_RESUME_EVENT = "bloom-showcase-resume";
function bindShowcasePause(...args) {
  return new BindShowcasePause().open(...args);
}
var BindShowcasePause = class {
  #pause;
  #resume;
  #paused;
  open({ pause, resume } = {}) {
    this.#pause = pause;
    this.#resume = resume;
    if (typeof this.#pause !== "function" || typeof this.#resume !== "function") {
      throw new TypeError("Expected showcase pause and resume callbacks");
    }
    this.#paused = document.documentElement.dataset.showcasePaused === "1";
    window.addEventListener(SHOWCASE_PAUSE_EVENT, this.#onPause);
    window.addEventListener(SHOWCASE_RESUME_EVENT, this.#onResume);
    if (this.#paused) {
      (0, this.#pause)();
    }
    return () => {
      window.removeEventListener(SHOWCASE_PAUSE_EVENT, this.#onPause);
      window.removeEventListener(SHOWCASE_RESUME_EVENT, this.#onResume);
    };
  }
  #onPause = () => {
    if (!this.#paused) {
      this.#paused = true;
      (0, this.#pause)();
    }
  };
  #onResume = () => {
    if (this.#paused) {
      this.#paused = false;
      (0, this.#resume)();
    }
  };
};
function createCommunityShowcase(options, ...args) {
  return new CommunityShowcase().open(options, ...args);
}
var CommunityShowcase = class {
  #ready;
  #start;
  #demo;
  #poster;
  #root;
  #frame;
  #loading;
  #posterImage;
  #state;
  #pending;
  #timer;
  #cleanup;
  #opened;
  #navigated;
  #deadline;
  #lastError;
  #lifecycle;
  open({ src = SHOWCASE_DEFAULT_SRC, title, tips, ready = Showcase.defaultReady, start, poster }) {
    this.#ready = ready;
    this.#start = start;
    if (!Array.isArray(tips) || tips.length === 0 || typeof this.#ready !== "function" || typeof src !== "string" || !src) {
      throw new TypeError("Expected a live Community showcase");
    }
    this.#demo = new URL(src, location.href);
    this.#poster = poster === void 0 ? null : new URL(poster, location.href);
    if (this.#poster && this.#poster.origin !== location.origin) {
      throw new Error("Expected a same-origin showcase poster");
    }
    if (this.#demo.origin !== location.origin || this.#demo.searchParams.has("bloomCommunity")) {
      throw new Error("Expected an isolated same-origin demo");
    }
    const CAPTION = Showcase.showcaseTitle(title);
    const LINES = tips.map(Showcase.localized);
    this.#root = document.createElement("div");
    this.#root.dataset.communityShowcase = "";
    this.#root.setAttribute("role", "dialog");
    this.#root.setAttribute("aria-modal", "true");
    this.#root.setAttribute("aria-label", CAPTION);
    this.#root.inert = true;
    this.#root.style.cssText = "position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;background:#101c2f!important;color:#fff!important;overflow:hidden!important;display:block!important;box-sizing:border-box!important;visibility:hidden!important;z-index:2147483647!important";
    const SURFACE = document.createElement("div");
    this.#root.append(SURFACE);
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
    this.#frame = SHADOW.querySelector("iframe");
    this.#loading = SHADOW.querySelector(".loading");
    this.#posterImage = SHADOW.querySelector(".poster");
    if (this.#poster) {
      this.#posterImage.src = this.#poster.href;
      this.#posterImage.hidden = false;
    }
    this.#loading.textContent = navigator.language?.startsWith("ko") ? "시연 준비 중…" : "Preparing the demo…";
    this.#frame.title = CAPTION;
    this.#state = "idle";
    this.#pending = null;
    this.#timer = 0;
    this.#cleanup = null;
    this.#opened = false;
    this.#navigated = false;
    this.#deadline = 0;
    this.#lastError = null;
    this.#lifecycle = Promise.resolve();
    this.#frame.addEventListener("load", () => {
      if (this.#state !== "loading" || !this.#frame.src || this.#frame.src === "about:blank") {
        return;
      }
      const ENTRY = this.#frame.contentWindow?.performance?.getEntriesByType?.("navigation")?.find((entry) => entry.name === this.#demo.href);
      if (ENTRY && ENTRY.responseStatus >= 400) {
        this.#fail(new Error(`Showcase demo responded ${ENTRY.responseStatus}`));
        return;
      }
      this.#navigated = true;
      this.#poll();
    });
    return Object.freeze({ preload: this.#preload, open: this.#open, dispose: this.#dispose });
  }
  #showLoading() {
    this.#loading.hidden = this.#state === "ready";
    this.#posterImage.hidden = !this.#poster || this.#state === "ready";
    if (this.#state === "ready") {
      this.#frame.dataset.live = "";
    } else {
      delete this.#frame.dataset.live;
    }
  }
  #stopPolling() {
    clearInterval(this.#timer);
    this.#timer = 0;
  }
  #signalDemo(paused) {
    const DEMO_WINDOW = this.#frame.contentWindow;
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
  #sized() {
    const RECT = this.#root.getBoundingClientRect();
    return RECT.width > 0 && RECT.height > 0;
  }
  #begin() {
    this.#lifecycle = this.#lifecycle.then(async () => {
      if (this.#cleanup || this.#state !== "ready") {
        return;
      }
      try {
        const DISPOSE = await (0, this.#start)?.(this.#frame.contentWindow);
        if (this.#state === "disposed" || !this.#opened) {
          await DISPOSE?.();
          return;
        }
        this.#cleanup = DISPOSE ?? null;
      } catch (error) {
        this.#fail(error);
      }
    });
    return this.#lifecycle;
  }
  #endDemo() {
    this.#lifecycle = this.#lifecycle.then(async () => {
      const DISPOSE = this.#cleanup;
      this.#cleanup = null;
      await DISPOSE?.();
    });
    return this.#lifecycle;
  }
  #settlePending(result) {
    const WAITING = this.#pending;
    this.#pending = null;
    WAITING?.resolve(result);
  }
  #fail(error) {
    if (this.#state === "disposed" || this.#state === "failed") {
      return;
    }
    this.#state = "failed";
    this.#settlePending("failed");
    this.#stopPolling();
    console.error(error);
    this.#showLoading();
    this.#loading.hidden = false;
    this.#loading.textContent = navigator.language?.startsWith("ko") ? "시연을 불러오지 못했어요." : "The demo could not be loaded.";
  }
  #navigate() {
    this.#navigated = false;
    this.#lastError = null;
    this.#deadline = Date.now() + 3e4;
    this.#frame.src = this.#demo.href;
  }
  #poll = () => {
    if (this.#state !== "loading") {
      return;
    }
    if (!this.#frame.src || this.#frame.src === "about:blank") {
      if (this.#sized()) {
        this.#navigate();
      } else if (this.#opened && Date.now() > this.#deadline) {
        this.#fail(this.#lastError ?? new Error("Showcase host frame has no size"));
      }
      return;
    }
    if (!this.#navigated) {
      if (Date.now() > this.#deadline) {
        this.#fail(this.#lastError ?? new Error("Showcase demo did not load"));
      }
      return;
    }
    try {
      const DEMO_WINDOW = this.#frame.contentWindow;
      const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
      if (FAILURE) {
        this.#fail(FAILURE);
        return;
      }
      if (!DEMO_WINDOW || DEMO_WINDOW.location.href === "about:blank" || !(0, this.#ready)(DEMO_WINDOW)) {
        if (Date.now() > this.#deadline) {
          this.#fail(this.#lastError ?? new Error("Showcase demo did not become ready"));
        }
        return;
      }
    } catch (error) {
      this.#lastError = error;
      if (Date.now() > this.#deadline) {
        this.#fail(error);
      }
      return;
    }
    this.#stopPolling();
    this.#state = "ready";
    this.#settlePending("ready");
    this.#showLoading();
    if (this.#opened) {
      this.#signalDemo(false);
      void this.#begin();
    } else {
      this.#signalDemo(true);
    }
  };
  #preload = () => {
    if (this.#state === "ready") {
      return Promise.resolve("ready");
    }
    if (this.#state === "disposed") {
      return Promise.resolve("failed");
    }
    if (this.#state !== "loading") {
      this.#state = "loading";
      this.#pending = {};
      this.#pending.promise = new Promise((resolve) => {
        this.#pending.resolve = resolve;
      });
      this.#startLoading();
    }
    return this.#pending.promise;
  };
  #startLoading() {
    this.#loading.textContent = navigator.language?.startsWith("ko") ? "시연 준비 중…" : "Preparing the demo…";
    this.#showLoading();
    if (!this.#root.isConnected) {
      document.body.append(this.#root);
    }
    if (this.#frame.src && this.#frame.src !== "about:blank") {
      this.#navigated = false;
      this.#frame.src = "about:blank";
    }
    this.#deadline = Date.now() + 3e4;
    this.#stopPolling();
    this.#timer = setInterval(this.#poll, 100);
    this.#poll();
  }
  #hide() {
    this.#root.style.setProperty("visibility", "hidden", "important");
    this.#root.inert = true;
  }
  #open = (connection) => {
    if (connection.surface !== "panel" || connection.action !== "showcase") {
      throw new TypeError("Expected a live Community showcase");
    }
    connection.signal.throwIfAborted();
    connection.onClose(connection.requestReturn);
    connection.onDeactivate(async () => {
      this.#opened = false;
      this.#hide();
      if (this.#state === "ready") {
        this.#signalDemo(true);
      }
      await this.#endDemo();
    });
    const ON_KEY = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void connection.requestReturn();
      }
    };
    document.addEventListener("keydown", ON_KEY, { signal: connection.signal });
    if (!this.#root.isConnected) {
      document.body.append(this.#root);
    }
    this.#root.style.setProperty("visibility", "visible", "important");
    this.#root.inert = false;
    this.#opened = true;
    if (this.#state === "loading" && (!this.#frame.src || this.#frame.src === "about:blank")) {
      this.#deadline = Date.now() + 3e4;
    }
    connection.ready();
    if (this.#state === "ready") {
      this.#signalDemo(false);
      void this.#begin();
    } else {
      void this.#preload();
    }
  };
  #dispose = async () => {
    if (this.#state === "disposed") {
      return;
    }
    this.#state = "disposed";
    this.#opened = false;
    this.#settlePending("failed");
    this.#stopPolling();
    try {
      await this.#endDemo();
    } finally {
      this.#root.remove();
    }
  };
};

// modules/community/index.js
var Community = class {
  static randomPeerId() {
    const BYTES = globalThis.crypto.getRandomValues(new Uint8Array(32));
    return Array.from(BYTES, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
};
function hallSignaler(connection, options1, ...args) {
  return new HallSignaler().open(connection, options1, ...args);
}
var HallSignaler = class {
  #connection;
  #identity;
  #signal;
  #id;
  #listeners;
  #closed;
  #unsubscribe;
  open(connection, { identity, signal }) {
    this.#connection = connection;
    this.#identity = identity;
    this.#signal = signal;
    this.#signal.throwIfAborted();
    this.#connection.signal.throwIfAborted();
    this.#id = this.#identity?.id ?? Community.randomPeerId();
    this.#listeners = /* @__PURE__ */ new Set();
    this.#closed = false;
    this.#unsubscribe = this.#connection.onSignal((packet) => {
      if (this.#closed || packet.from === this.#id || packet.to !== "*" && packet.to !== this.#id) {
        return;
      }
      for (const LISTENER of this.#listeners) {
        LISTENER(packet);
      }
    });
    this.#signal.addEventListener("abort", this.#close, { once: true });
    this.#connection.signal.addEventListener("abort", this.#close, { once: true });
    return {
      id: this.#id,
      close: this.#close,
      subscribe: this.#subscribe,
      send: this.#send
    };
  }
  #close = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#unsubscribe();
    this.#listeners.clear();
    this.#signal.removeEventListener("abort", this.#close);
    this.#connection.signal.removeEventListener("abort", this.#close);
    this.#identity?.close();
  };
  #subscribe = (listener) => {
    if (this.#closed) {
      throw Error("Community signaling has ended");
    }
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #send = async (to, message) => {
    if (this.#closed || await this.#connection.sendSignal({ from: this.#id, to, message }) === false) {
      throw Error("Community signal unavailable");
    }
  };
};
function createCommunityDuel(connection, ...args) {
  return new CommunityDuel().open(connection, ...args);
}
var CommunityDuel = class {
  #connection;
  #party;
  #room;
  open(connection) {
    this.#connection = connection;
    this.#party = this.#connection?.party;
    if (this.#party?.size !== 2 || ![0, 1].includes(this.#party.slot) || typeof this.#party.key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(this.#party.key) || typeof this.#connection.sendSignal !== "function" || typeof this.#connection.onSignal !== "function") {
      throw new TypeError("Expected a two-seat Community activation");
    }
    this.#connection.signal.throwIfAborted();
    this.#room = String(parseInt(this.#party.key.slice(0, 8), 16) % 1e4).padStart(4, "0");
    return Object.freeze({
      role: this.#party.slot === 0 ? "host" : "join",
      room: this.#room,
      namespace: "bloom-community",
      collisionCheckMs: 0,
      signalerFactory: this.#signalerFactory
    });
  }
  #signalerFactory = (options) => hallSignaler(this.#connection, options);
};
var PEER_ID = /^[0-9a-f]{64}$/u;
var SIGNAL_TYPES = /* @__PURE__ */ new Set(["presence", "discover", "offer", "answer", "ice", "bye"]);
function createDuelRelay(roomId, key, participants, send, ...args) {
  return new DuelRelay().open(roomId, key, participants, send, ...args);
}
var DuelRelay = class {
  #roomId;
  #key;
  #send;
  #seats;
  #ids;
  open(roomId, key, participants, send) {
    this.#roomId = roomId;
    this.#key = key;
    this.#send = send;
    if (participants.length !== 2 || participants[0] === participants[1]) {
      throw new TypeError("Expected two distinct seats");
    }
    this.#seats = [...participants];
    this.#ids = /* @__PURE__ */ new Map();
    return (member, frame) => {
      if (frame.roomId !== this.#roomId || frame.key !== this.#key || !frame.packet) {
        return;
      }
      const OTHER = this.#seats.find((seat) => seat !== member);
      if (!this.#seats.includes(member) || OTHER.socket?.readyState !== 1) {
        return;
      }
      const { from: FROM, to: TO, message: MESSAGE } = frame.packet;
      if (typeof FROM !== "string" || !PEER_ID.test(FROM) || typeof TO !== "string" || TO !== "*" && !PEER_ID.test(TO) || !SIGNAL_TYPES.has(MESSAGE?.type) && !(MESSAGE?.type === "group" && MESSAGE.mode === "dynamic" && MESSAGE.version === 1 && typeof MESSAGE.op === "string") || FROM === TO || this.#ids.has(member) && this.#ids.get(member) !== FROM || this.#ids.get(OTHER) === FROM || TO !== "*" && this.#ids.get(OTHER) !== TO) {
        return;
      }
      this.#ids.set(member, FROM);
      (0, this.#send)(OTHER.socket, {
        type: "game-signal",
        roomId: this.#roomId,
        key: this.#key,
        packet: { from: FROM, to: TO, message: MESSAGE }
      });
    };
  }
};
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
