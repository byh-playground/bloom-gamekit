// modules/bm/adapters/google-ads/index.js
var GoogleAds = class {
  /** adBreak가 보상·종료 콜백 없이 끝났을 때 breakStatus로 결과를 정합니다. */
  static outcomeFromStatus(type, status) {
    if (status === "viewed") {
      return type === "rewarded" ? "rewarded" : "viewed";
    }
    if (status === "dismissed") {
      return "dismissed";
    }
    return status === "error" ? "error" : "unavailable";
  }
};
var SCRIPT_URL = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";
var INTERSTITIAL_TYPES = Object.freeze(["next", "start", "pause", "browse"]);
function createGoogleAdsAdapter(...args) {
  return new GoogleAdsAdapter().open(...args);
}
var GoogleAdsAdapter = class {
  #clientId;
  #testMode;
  #sound;
  #interstitialType;
  #loadScript;
  #readyTimeoutMs;
  #onRewardReady;
  #ready;
  #readyPromise;
  open({
    clientId,
    testMode = false,
    sound = "on",
    interstitialType = "next",
    loadScript = true,
    readyTimeoutMs = 5e3,
    onRewardReady = null
  } = {}) {
    this.#clientId = clientId;
    this.#testMode = testMode;
    this.#sound = sound;
    this.#interstitialType = interstitialType;
    this.#loadScript = loadScript;
    this.#readyTimeoutMs = readyTimeoutMs;
    this.#onRewardReady = onRewardReady;
    if (typeof this.#clientId !== "string" || !/^ca-pub-\d+$/.test(this.#clientId)) {
      throw new TypeError("google-ads clientId must look like 'ca-pub-123456789'.");
    }
    if (!INTERSTITIAL_TYPES.includes(this.#interstitialType)) {
      throw new TypeError(`google-ads interstitialType must be one of ${INTERSTITIAL_TYPES.join(", ")}.`);
    }
    this.#ready = false;
    this.#readyPromise = null;
    return {
      id: "google-ads",
      /** SDK 준비 여부를 돌려줍니다. 광고 한 편이 준비됐는지는 Google이 알려 주지 않습니다. */
      load: this.#load,
      show: this.#show
    };
  }
  #ensureReady = () => {
    const OWNER = this;
    this.#readyPromise ??= new Promise((resolve) => {
      globalThis.adsbygoogle = globalThis.adsbygoogle || [];
      if (typeof globalThis.adBreak !== "function") {
        const PUSH = (options) => globalThis.adsbygoogle.push(options);
        globalThis.adBreak = PUSH;
        globalThis.adConfig = PUSH;
      }
      if (this.#loadScript && !document.querySelector(`script[src^="${SCRIPT_URL}"]`)) {
        const SCRIPT = document.createElement("script");
        SCRIPT.async = true;
        SCRIPT.crossOrigin = "anonymous";
        SCRIPT.src = `${SCRIPT_URL}?client=${encodeURIComponent(this.#clientId)}`;
        if (this.#testMode) {
          SCRIPT.setAttribute("data-adbreak-test", "on");
        }
        SCRIPT.onerror = () => resolve(false);
        document.head.append(SCRIPT);
      }
      const TIMER = setTimeout(() => resolve(false), this.#readyTimeoutMs);
      globalThis.adConfig({
        sound: this.#sound,
        preloadAdBreaks: "on",
        onReady() {
          OWNER.#ready = true;
          clearTimeout(TIMER);
          resolve(true);
        }
      });
    });
    return this.#readyPromise;
  };
  #load = async () => {
    await this.#ensureReady();
    return this.#ready;
  };
  #show = (placement, type) => {
    this.#ensureReady();
    return new Promise((resolve) => {
      let outcome = null;
      const OPTIONS = {
        type: type === "rewarded" ? "reward" : this.#interstitialType,
        name: placement,
        beforeAd() {
          outcome = type === "rewarded" ? outcome : "viewed";
        },
        adBreakDone(info) {
          resolve(outcome ?? GoogleAds.outcomeFromStatus(type, info?.breakStatus));
        }
      };
      if (type === "rewarded") {
        OPTIONS.beforeReward = (showAdFn) => {
          if (this.#onRewardReady) {
            (0, this.#onRewardReady)(showAdFn);
          } else {
            showAdFn();
          }
        };
        OPTIONS.adViewed = () => {
          outcome = "rewarded";
        };
        OPTIONS.adDismissed = () => {
          outcome = "dismissed";
        };
      }
      globalThis.adBreak(OPTIONS);
    });
  };
};
export {
  createGoogleAdsAdapter
};
