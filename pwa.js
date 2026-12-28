// modules/pwa/isolation.js
var Isolation = class {
  /** Wait for a capable controller and return an optional, one-use reload action. */
  static async preparePwaIsolationReload({ timeoutMs = 3e3 } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new RangeError("A positive finite PWA isolation timeout is required");
    }
    if (typeof window === "undefined" || window.self !== window.top || globalThis.crossOriginIsolated || typeof MessageChannel !== "function") {
      return null;
    }
    let container;
    try {
      container = navigator.serviceWorker;
    } catch {
      return null;
    }
    if (!container) {
      return null;
    }
    return new Promise((resolve) => {
      let controller = null;
      let channel = null;
      const TIMER = setTimeout(() => finish(null), timeoutMs);
      function finish(action) {
        clearTimeout(TIMER);
        container.removeEventListener("controllerchange", query);
        channel?.port1.close();
        resolve(action);
      }
      function query() {
        const CURRENT = container.controller;
        if (CURRENT === controller) {
          return;
        }
        controller = CURRENT;
        channel?.port1.close();
        channel = null;
        if (!CURRENT) {
          return;
        }
        const CHANNEL = new MessageChannel();
        channel = CHANNEL;
        CHANNEL.port1.onmessage = ({ data }) => {
          if (CHANNEL !== channel || CURRENT !== container.controller || data?.capability !== ISOLATION_CAPABILITY) {
            return;
          }
          let scope;
          try {
            scope = new URL(data.scope);
          } catch {
            return;
          }
          const KEY = `${ISOLATION_CAPABILITY}:${scope.pathname}`;
          if (scope.origin !== location.origin || location.pathname !== scope.pathname && location.pathname !== new URL("index.html", scope).pathname) {
            return;
          }
          try {
            if (sessionStorage.getItem(KEY) !== null) {
              finish(null);
              return;
            }
          } catch {
            finish(null);
            return;
          }
          finish(() => {
            if (CURRENT !== container.controller || globalThis.crossOriginIsolated) {
              return false;
            }
            try {
              if (sessionStorage.getItem(KEY) !== null) {
                return false;
              }
              sessionStorage.setItem(KEY, "1");
              location.reload();
              return true;
            } catch {
              return false;
            }
          });
        };
        try {
          CURRENT.postMessage(ISOLATION_CAPABILITY, [CHANNEL.port2]);
        } catch {
          CHANNEL.port1.close();
          CHANNEL.port2.close();
          channel = null;
        }
      }
      container.addEventListener("controllerchange", query);
      query();
    });
  }
};
var PREPARE_PWA_ISOLATION_RELOAD = Isolation.preparePwaIsolationReload;
var ISOLATION_CAPABILITY = "bloom-pwa:isolation-capability:1";

// modules/pwa/index.js
var OPTION_KEYS = /* @__PURE__ */ new Set(["serviceWorker", "onError", "onInstallable"]);
function registerPwa(...args) {
  return new RegisterPwa().open(...args);
}
var RegisterPwa = class {
  #onInstallable;
  #installPrompt;
  #disposed;
  open(options = {}) {
    const OWNER = this;
    for (const KEY of Object.keys(options)) {
      if (!OPTION_KEYS.has(KEY)) {
        throw new TypeError(`registerPwa unknown option "${KEY}"`);
      }
    }
    const { serviceWorker: SERVICE_WORKER, onError: ON_ERROR, onInstallable: ON_INSTALLABLE } = options;
    this.#onInstallable = ON_INSTALLABLE;
    if (typeof SERVICE_WORKER !== "string" || SERVICE_WORKER === "") {
      throw new TypeError("registerPwa serviceWorker must be the sw.js URL");
    }
    if (typeof ON_ERROR !== "function") {
      throw new TypeError("registerPwa onError must be a function");
    }
    if (this.#onInstallable !== void 0 && typeof this.#onInstallable !== "function") {
      throw new TypeError("registerPwa onInstallable must be a function");
    }
    this.#installPrompt = null;
    this.#disposed = false;
    const CONTAINER = navigator.serviceWorker;
    const PWA = {
      /** `beforeinstallprompt`를 받은 뒤에만 true입니다. */
      get installable() {
        return OWNER.#installPrompt !== null;
      },
      /** 설치 창을 띄우고 'accepted' 또는 'dismissed'를 돌려줍니다. 설치 창은 한 번만 쓸 수 있습니다. */
      install: this.#install,
      /** 이벤트 구독을 끊습니다. 등록된 service worker는 그대로 둡니다. */
      dispose: this.#dispose
    };
    window.addEventListener("beforeinstallprompt", this.#onBeforeInstall);
    window.addEventListener("appinstalled", this.#onInstalled);
    (CONTAINER ? CONTAINER.register(SERVICE_WORKER, { updateViaCache: "none" }) : Promise.reject(new Error("service workers are not available on this page"))).then((registration) => {
      if (!registration) {
        throw new Error("service worker registration was blocked by the browser");
      }
    }).catch((error) => {
      if (!this.#disposed) {
        ON_ERROR(error);
      }
    });
    return PWA;
  }
  #onBeforeInstall = (event) => {
    event.preventDefault();
    this.#installPrompt = event;
    this.#onInstallable?.();
  };
  #onInstalled = () => {
    this.#installPrompt = null;
  };
  #install = async () => {
    if (this.#disposed) {
      throw new Error("PWA is disposed");
    }
    if (this.#installPrompt === null) {
      throw new Error("PWA is not installable yet (no beforeinstallprompt)");
    }
    const PROMPT = this.#installPrompt;
    this.#installPrompt = null;
    await PROMPT.prompt();
    return (await PROMPT.userChoice).outcome;
  };
  #dispose = () => {
    this.#disposed = true;
    this.#installPrompt = null;
    window.removeEventListener("beforeinstallprompt", this.#onBeforeInstall);
    window.removeEventListener("appinstalled", this.#onInstalled);
  };
};
export {
  PREPARE_PWA_ISOLATION_RELOAD as preparePwaIsolationReload,
  registerPwa
};
