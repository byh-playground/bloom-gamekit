(() => {
  // modules/boot/browser-loader.js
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
  var LIFETIME = new AbortController();
  var OPTIONS = { capture: true, signal: LIFETIME.signal };
  var PRELOADS = /* @__PURE__ */ new Map();
  var RETRIES = /* @__PURE__ */ new Map();
  var IMPORTS = /* @__PURE__ */ new Map();
  var failure = null;
  function reportFailure(error) {
    if (failure || LIFETIME.signal.aborted) {
      return;
    }
    failure = error instanceof Error ? error : new Error(String(error));
    window.dispatchEvent(new CustomEvent("bloom-game-load-error", { detail: failure }));
    if (window.top !== window) {
      return;
    }
    const ALERT = document.createElement("div");
    ALERT.setAttribute("role", "alert");
    ALERT.dataset.gamekitLoadError = "";
    ALERT.style.cssText = "position:fixed;inset:auto 8px 24px;z-index:2147483647;text-align:center;background:#201c28;color:white;padding:12px";
    const BUTTON = document.createElement("button");
    const KO = document.documentElement.lang.startsWith("ko");
    ALERT.append(KO ? "게임 파일을 불러오지 못했어요. " : "Game files could not be loaded. ");
    BUTTON.textContent = KO ? "다시 시도" : "Retry";
    BUTTON.onclick = () => location.reload();
    ALERT.append(BUTTON);
    (document.body ?? document.documentElement).append(ALERT);
  }
  function transient(url) {
    const STATUS = performance.getEntriesByName(url, "resource").at(-1)?.responseStatus;
    return STATUS === 0 || STATUS === 408 || STATUS === 429 || STATUS >= 500 && STATUS < 600;
  }
  function watch(link) {
    if (!PRELOADS.has(link.href)) {
      let resolve;
      const PROMISE = new Promise((done) => {
        resolve = done;
      });
      const READY = { promise: PROMISE, resolve };
      PRELOADS.set(link.href, READY);
    }
    return PRELOADS.get(link.href);
  }
  function settle(event) {
    const NODE = event.target;
    const LINK = NODE instanceof HTMLLinkElement && NODE.rel === "modulepreload";
    const BOOT = NODE instanceof HTMLScriptElement && NODE.hasAttribute("data-gamekit-boot") && NODE.src;
    if (!LINK && !BOOT) {
      return;
    }
    const URL2 = LINK ? NODE.href : NODE.src;
    if (event.type === "load") {
      if (LINK) {
        watch(NODE).resolve();
      }
      return;
    }
    const KEY = (LINK ? "preload:" : "boot:") + URL2;
    const RETRY = RETRIES.get(KEY);
    if (RETRY && NODE !== RETRY) {
      return;
    }
    if (!RETRY && transient(URL2)) {
      const NEXT = document.createElement(LINK ? "link" : "script");
      for (const { name: NAME, value: VALUE } of NODE.attributes) {
        NEXT.setAttribute(NAME, VALUE);
      }
      if (NODE.nonce) {
        NEXT.nonce = NODE.nonce;
      }
      RETRIES.set(KEY, NEXT);
      NODE.replaceWith(NEXT);
      return;
    }
    reportFailure(new Error("Game resource failed: " + URL2));
    if (LINK) {
      watch(NODE).resolve();
    }
  }
  async function activate(url) {
    LIFETIME.signal.throwIfAborted();
    const LINKS = Array.from(document.querySelectorAll('link[rel="modulepreload"]')).filter(
      (link) => link.href === url || link.hasAttribute("data-gamekit-preload")
    );
    if (LINKS[0]?.relList.supports("modulepreload")) {
      await Promise.all(LINKS.map((link) => watch(link).promise));
    }
    LIFETIME.signal.throwIfAborted();
    if (failure) {
      throw failure;
    }
    try {
      return await import(url);
    } catch (error) {
      reportFailure(error);
      throw error;
    }
  }
  function importGame(url, { mode } = {}) {
    const ENTRY = new URL(url, document.baseURI);
    if (ENTRY.origin !== location.origin || ENTRY.hash) {
      return Promise.reject(new Error("Invalid game entry"));
    }
    const MODE = normalizeLoadMode(mode, "full");
    if (!IMPORTS.has(ENTRY.href)) {
      IMPORTS.set(
        ENTRY.href,
        scheduleLoad(MODE, () => activate(ENTRY.href))
      );
    } else if (MODE === "full") {
      IMPORTS.get(ENTRY.href).promote();
    }
    return IMPORTS.get(ENTRY.href).promise;
  }
  function preload(url, { mode } = {}) {
    const ENTRY = new URL(url, document.baseURI);
    if (ENTRY.origin !== location.origin || ENTRY.hash) {
      return Promise.reject(new Error("Invalid game entry"));
    }
    const MODE = normalizeLoadMode(mode, "idle");
    return scheduleLoad(MODE, () => {
      let link = document.querySelector(`link[rel="modulepreload"][href="${ENTRY.href}"]`);
      if (!link) {
        link = document.createElement("link");
        link.rel = "modulepreload";
        link.href = ENTRY.href;
        link.dataset.gamekitPreload = "";
        document.head.append(link);
      }
      return watch(link).promise;
    }).promise;
  }
  document.addEventListener("load", settle, OPTIONS);
  document.addEventListener("error", settle, OPTIONS);
  window.addEventListener(
    "pagehide",
    (event) => {
      if (event.persisted) {
        return;
      }
      LIFETIME.abort();
      for (const READY of PRELOADS.values()) {
        READY.resolve();
      }
    },
    OPTIONS
  );
  window.BloomGameLoader = Object.freeze({
    importGame,
    preload,
    reportFailure,
    get failure() {
      return failure;
    }
  });
})();
