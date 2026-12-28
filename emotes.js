// modules/emotes/wheel.js
var WheelRules = class _WheelRules {
  // 화면 안에서 쓸 수 있는 가장 긴 원호를 찾습니다. 시작 방향은 위쪽입니다.
  static arcAt(x, y, radius, width, height) {
    const STEPS = 120;
    const STEP = 2 * Math.PI / STEPS;
    let start = 0;
    let length = 0;
    let run = 0;
    for (let i = 0; i < STEPS * 2; i++) {
      const ANGLE = i * STEP;
      const LEFT = x + Math.sin(ANGLE) * radius;
      const TOP = y - Math.cos(ANGLE) * radius;
      if (LEFT < 34 || LEFT > width - 34 || TOP < 34 || TOP > height - 34) {
        run = 0;
        continue;
      }
      run++;
      if (run > length) {
        length = run;
        start = i - run + 1;
        if (length === STEPS) {
          break;
        }
      }
    }
    return { start: start * STEP, span: Math.max(0, length - 1) * STEP, full: length === STEPS };
  }
  static layout(x, y, buttons) {
    const WIDTH = window.innerWidth;
    const HEIGHT = window.innerHeight;
    let best;
    for (let radius = MIN_RADIUS; radius <= Math.max(MIN_RADIUS, WIDTH, HEIGHT); radius += 4) {
      const ARC = _WheelRules.arcAt(x, y, radius, WIDTH, HEIGHT);
      const STEP2 = ARC.full ? 2 * Math.PI / buttons.length : ARC.span / Math.max(1, buttons.length - 1);
      const SPACE = 2 * radius * Math.sin(Math.min(Math.PI, STEP2) / 2);
      if (!best || SPACE > best.space) {
        best = { radius, space: SPACE, step: STEP2, start: ARC.start };
      }
      if (SPACE >= 64 || buttons.length === 1) {
        break;
      }
    }
    const { radius: RADIUS, step: STEP, start: START } = best;
    return buttons.map((button, index) => {
      const ANGLE = START + STEP * index;
      const DX = Math.sin(ANGLE);
      const DY = -Math.cos(ANGLE);
      button.style.left = x + DX * RADIUS + "px";
      button.style.top = y + DY * RADIUS + "px";
      button.style.setProperty("--gk-ray-angle", ANGLE + Math.PI / 2 + "rad");
      button.style.setProperty("--gk-ray-length", RADIUS + "px");
      return { dx: DX, dy: DY, minDot: Math.cos(Math.min(Math.PI / 2, Math.max(STEP / 2, 0.25))) - 1e-9 };
    });
  }
};
var MIN_RADIUS = 64;
var SELECT_DISTANCE = 16;
function installWheel(toggle, panel, buttons, choose, ...args) {
  return new Wheel().open(toggle, panel, buttons, choose, ...args);
}
var Wheel = class {
  #toggle;
  #panel;
  #buttons;
  #hub;
  #events;
  #gesture;
  #selected;
  open(toggle, panel, buttons, choose) {
    this.#toggle = toggle;
    this.#panel = panel;
    this.#buttons = buttons;
    this.#hub = document.createElement("span");
    this.#hub.className = "gk-emote-hub";
    this.#panel.append(this.#hub);
    this.#panel.popover = "manual";
    this.#events = new AbortController();
    const OPTIONS = { signal: this.#events.signal };
    this.#gesture = null;
    this.#selected = -1;
    this.#panel.addEventListener(
      "click",
      (event) => {
        if (this.#gesture) {
          event.stopPropagation();
        }
      },
      { ...OPTIONS, capture: true }
    );
    this.#toggle.addEventListener(
      "pointerdown",
      (event) => {
        if (this.#gesture || this.#toggle.disabled || event.button !== 0) {
          return;
        }
        this.#toggle.setPointerCapture(event.pointerId);
        this.#gesture = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          directions: this.#open(event.clientX, event.clientY)
        };
      },
      OPTIONS
    );
    this.#toggle.addEventListener(
      "touchmove",
      (event) => {
        if (this.#gesture && event.cancelable) {
          event.preventDefault();
        }
      },
      { ...OPTIONS, passive: false }
    );
    this.#toggle.addEventListener("pointermove", this.#move, OPTIONS);
    this.#toggle.addEventListener(
      "pointerup",
      (event) => {
        if (this.#gesture?.id !== event.pointerId) {
          return;
        }
        this.#move(event);
        const INDEX = this.#selected;
        this.#close();
        if (INDEX !== -1) {
          choose(INDEX);
        }
      },
      OPTIONS
    );
    this.#toggle.addEventListener("pointercancel", this.#cancel, OPTIONS);
    this.#toggle.addEventListener("lostpointercapture", this.#cancel, OPTIONS);
    this.#toggle.addEventListener("contextmenu", (event) => event.preventDefault(), OPTIONS);
    this.#toggle.addEventListener(
      "click",
      (event) => {
        if (event.detail !== 0 || this.#gesture) {
          return;
        }
        if (!this.#panel.hidden) {
          this.#close();
          return;
        }
        const BOX = this.#toggle.getBoundingClientRect();
        this.#open(BOX.left + BOX.width / 2, BOX.top + BOX.height / 2);
        this.#buttons[0].focus({ preventScroll: true });
      },
      OPTIONS
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && !this.#panel.hidden) {
          event.stopPropagation();
          this.#close();
          this.#toggle.focus({ preventScroll: true });
        }
      },
      { ...OPTIONS, capture: true }
    );
    document.addEventListener("pointerdown", this.#outside, { ...OPTIONS, capture: true });
    document.addEventListener("focusin", this.#outside, OPTIONS);
    window.addEventListener("blur", this.#close, OPTIONS);
    window.addEventListener("resize", this.#close, OPTIONS);
    document.addEventListener("visibilitychange", this.#close, OPTIONS);
    return {
      close: this.#close,
      destroy: this.#destroy
    };
  }
  #highlight(index) {
    if (this.#selected !== -1) {
      delete this.#buttons[this.#selected].dataset.selected;
    }
    this.#selected = index;
    if (index !== -1) {
      this.#buttons[index].dataset.selected = "true";
    }
    this.#hub.textContent = index === -1 ? "취소" : this.#buttons[index].title;
  }
  #close = () => {
    const ID = this.#gesture?.id;
    this.#gesture = null;
    if (ID != null && this.#toggle.hasPointerCapture(ID)) {
      this.#toggle.releasePointerCapture(ID);
    }
    if (!this.#panel.hidden) {
      this.#panel.hidePopover();
      this.#panel.hidden = true;
      this.#toggle.setAttribute("aria-expanded", "false");
      this.#highlight(-1);
    }
  };
  #open(x, y) {
    const DIRECTIONS = WheelRules.layout(x, y, this.#buttons);
    this.#hub.style.left = x + "px";
    this.#hub.style.top = y + "px";
    this.#highlight(-1);
    this.#panel.hidden = false;
    this.#panel.showPopover();
    this.#toggle.setAttribute("aria-expanded", "true");
    return DIRECTIONS;
  }
  #move = (event) => {
    if (this.#gesture?.id !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    const X = event.clientX - this.#gesture.x;
    const Y = event.clientY - this.#gesture.y;
    const LENGTH = Math.hypot(X, Y);
    let next = -1;
    let best = 0;
    if (LENGTH >= SELECT_DISTANCE) {
      for (const [INDEX, DIR] of this.#gesture.directions.entries()) {
        const DOT = (X * DIR.dx + Y * DIR.dy) / LENGTH;
        if (DOT >= DIR.minDot && DOT > best) {
          next = INDEX;
          best = DOT;
        }
      }
    }
    if (next !== this.#selected) {
      this.#highlight(next);
    }
  };
  #cancel = (event) => {
    if (this.#gesture?.id === event.pointerId) {
      this.#close();
    }
  };
  #outside = (event) => {
    if (!this.#gesture && !this.#panel.hidden && !this.#panel.contains(event.target) && event.target !== this.#toggle) {
      this.#close();
    }
  };
  #destroy = () => {
    this.#close();
    this.#events.abort();
  };
};

// modules/emotes/core.js
var EmotesCore = class {
  static isEmotePacket(packet) {
    return packet instanceof Uint8Array && packet.length === PACKET_SIZE && HEADER.every((value, index) => packet[index] === value);
  }
};
var IS_EMOTE_PACKET = EmotesCore.isEmotePacket;
var DEFAULT_EMOTES = Object.freeze(
  [
    { id: 1, label: "안녕", icon: "👋" },
    { id: 2, label: "메롱", icon: "😜" },
    { id: 3, label: "최고야", icon: "👍" },
    { id: 4, label: "하하", icon: "😆" },
    { id: 5, label: "아쉬워", icon: "🥲" }
  ].map(Object.freeze)
);
var HEADER = [69, 77, 2];
var PACKET_SIZE = 12;
function createEmotes(options, ...args) {
  return new Emotes().open(options, ...args);
}
var Emotes = class {
  #localId;
  #send;
  #onShow;
  #onHide;
  #catalogId;
  #cooldownMs;
  #now;
  #members;
  #catalog;
  #last;
  #muted;
  #closed;
  open({
    localId,
    players,
    send,
    onShow,
    onHide = () => {
    },
    items = DEFAULT_EMOTES,
    catalogId = 0,
    cooldownMs = 500,
    now = () => performance.now()
  }) {
    const OWNER = this;
    this.#localId = localId;
    this.#send = send;
    this.#onShow = onShow;
    this.#onHide = onHide;
    this.#catalogId = catalogId;
    this.#cooldownMs = cooldownMs;
    this.#now = now;
    if (!Number.isInteger(this.#catalogId) || this.#catalogId < 0 || this.#catalogId > 4294967295) {
      throw new RangeError("Expected an unsigned 32-bit catalogId");
    }
    this.#members = new Set(players);
    this.#catalog = /* @__PURE__ */ new Map();
    if (!this.#members.has(this.#localId) || !Number.isFinite(this.#cooldownMs) || this.#cooldownMs < 0 || typeof this.#send !== "function" || typeof this.#onShow !== "function") {
      throw new TypeError("Invalid emote session");
    }
    for (const ITEM of items) {
      if (!Number.isInteger(ITEM.id) || ITEM.id < 1 || ITEM.id > 255 || this.#catalog.has(ITEM.id)) {
        throw new RangeError("Expected unique emote ids from 1 to 255");
      }
      this.#catalog.set(ITEM.id, ITEM);
    }
    if (!this.#catalog.size) {
      throw new RangeError("Empty emote catalog");
    }
    this.#last = /* @__PURE__ */ new Map();
    this.#muted = false;
    this.#closed = false;
    return {
      play: this.#play,
      receive: this.#receive,
      remainingMs: this.#remainingMs,
      setMuted: this.#setMuted,
      get muted() {
        return OWNER.#muted;
      },
      destroy: this.#destroy
    };
  }
  #remainingMs = (id = this.#localId) => {
    return Math.max(0, (this.#last.get(id)?.until ?? -Infinity) - (0, this.#now)());
  };
  #show(id, item, sequence) {
    this.#last.set(id, { sequence, until: (0, this.#now)() + this.#cooldownMs });
    (0, this.#onShow)(id, item);
    return true;
  }
  #play = (itemId) => {
    const ITEM = this.#catalog.get(itemId);
    if (this.#closed || !ITEM || this.#remainingMs() > 0) {
      return false;
    }
    const SEQUENCE = (this.#last.get(this.#localId)?.sequence ?? 0) + 1;
    const PACKET = new Uint8Array(PACKET_SIZE);
    PACKET.set(HEADER);
    PACKET[3] = itemId;
    const VIEW = new DataView(PACKET.buffer);
    VIEW.setUint32(4, this.#catalogId);
    VIEW.setUint32(8, SEQUENCE);
    if ((0, this.#send)(PACKET) === false || this.#closed) {
      return false;
    }
    return this.#show(this.#localId, ITEM, SEQUENCE);
  };
  #receive = (id, packet) => {
    if (this.#closed || id === this.#localId || !this.#members.has(id) || !EmotesCore.isEmotePacket(packet)) {
      return false;
    }
    const VIEW = new DataView(packet.buffer, packet.byteOffset, PACKET_SIZE);
    if (VIEW.getUint32(4) !== this.#catalogId) {
      return false;
    }
    const ITEM = this.#catalog.get(packet[3]);
    const SEQUENCE = VIEW.getUint32(8);
    const PREVIOUS = this.#last.get(id);
    if (!ITEM || SEQUENCE <= (PREVIOUS?.sequence ?? 0)) {
      return false;
    }
    if (this.#muted || this.#remainingMs(id) > 0) {
      this.#last.set(id, { sequence: SEQUENCE, until: PREVIOUS?.until ?? -Infinity });
      return false;
    }
    return this.#show(id, ITEM, SEQUENCE);
  };
  #setMuted = (value) => {
    if (this.#closed) {
      return;
    }
    this.#muted = Boolean(value);
    if (this.#muted) {
      for (const ID of this.#members) {
        if (ID !== this.#localId) {
          (0, this.#onHide)(ID);
        }
      }
    }
  };
  #destroy = () => {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const ID of this.#last.keys()) {
      (0, this.#onHide)(ID);
    }
    this.#last.clear();
  };
};

// modules/emotes/index.js
var CSS = `
.gk-emotes{position:relative;display:inline-flex;gap:8px;z-index:1}
.gk-emotes button{box-sizing:border-box;display:grid;place-items:center;background:#26334a;color:white;border:1px solid #ffffff40;border-radius:16px;width:56px;height:56px;font:26px/1 sans-serif;cursor:pointer;padding:0;touch-action:manipulation}
.gk-emotes button:hover,.gk-emotes button:focus-visible,.gk-emotes button[aria-expanded=true]{background:#425579;outline:2px solid #8beed2}
.gk-emotes button:disabled{opacity:.5;cursor:wait}
.gk-emotes button[aria-pressed=true]{background:#92433f}
.gk-emotes [data-emotes=toggle]{touch-action:none;user-select:none;-webkit-touch-callout:none;cursor:grab}
.gk-emotes [role=group]{position:fixed;inset:0;margin:0;padding:0;border:none;width:100%;height:100%;background:#08132866;overflow:hidden;pointer-events:none;user-select:none}
.gk-emotes [role=group] button,.gk-emote-hub{position:absolute;transform:translate(-50%,-50%);border-radius:50%;box-shadow:0 3px 12px #07112666}
.gk-emotes [role=group] button{pointer-events:auto;background:#182640;border:2px solid #a1bdd9}
.gk-emotes [role=group] button[data-selected=true],.gk-emotes [role=group] button:focus-visible{background:#c0ffed;border-color:#fff;outline:3px solid #28dcb6;transform:translate(-50%,-50%) scale(1.1)}
.gk-emotes [role=group] button[data-selected=true]::before{content:'';position:absolute;left:100%;top:calc(50% - 3px);height:6px;width:calc(var(--gk-ray-length) / 1.1 - 54px);border-radius:4px;background:#62f2cd;transform-origin:-26px 50%;transform:rotate(var(--gk-ray-angle))}
.gk-emote-hub{display:grid;place-items:center;width:56px;height:56px;background:#10192e;color:white;border:2px solid #93f6dc;font:bold 13px/1.15 system-ui;text-align:center;overflow:hidden}
.gk-emote-bubble{position:relative;display:grid;place-items:center;background:white;border-radius:24px;width:64px;height:58px;box-shadow:0 3px 12px #0003;font:36px/1 sans-serif;pointer-events:none;transform-origin:50% 100%}
.gk-emote-bubble:after{content:'';position:absolute;bottom:-8px;border-top:10px solid white;border-inline:9px solid transparent}
.gk-emotes img,.gk-emote-bubble img{width:44px;height:44px;object-fit:contain}
`;
function mountEmotes(options, ...args) {
  return new Emotes2().open(options, ...args);
}
var Emotes2 = class {
  #anchorFor;
  #durationMs;
  #renderIcon;
  #active;
  #root;
  #session;
  #timer;
  #toggle;
  #mute;
  #wheel;
  open({
    controls,
    anchorFor,
    durationMs = 1500,
    items = DEFAULT_EMOTES,
    renderIcon = (item) => item.icon,
    ...options
  }) {
    const OWNER = this;
    this.#anchorFor = anchorFor;
    this.#durationMs = durationMs;
    this.#renderIcon = renderIcon;
    if (!Number.isFinite(this.#durationMs) || this.#durationMs <= 0) {
      throw new RangeError("Invalid durationMs");
    }
    this.#active = /* @__PURE__ */ new Map();
    this.#root = document.createElement("div");
    this.#root.className = "gk-emotes";
    const STYLE = document.createElement("style");
    STYLE.textContent = CSS;
    const PANEL = document.createElement("div");
    PANEL.setAttribute("role", "group");
    PANEL.setAttribute("aria-label", "반응 선택");
    this.#session = createEmotes({ ...options, items, onShow: this.#show, onHide: this.#hide });
    this.#toggle = this.#button("이모티콘", "💬");
    this.#toggle.dataset.emotes = "toggle";
    this.#toggle.setAttribute("aria-expanded", "false");
    PANEL.hidden = true;
    this.#mute = this.#button("상대 반응 숨기기", "🔔", () => this.#setMuted(!this.#session.muted));
    this.#mute.dataset.emotes = "mute";
    for (const ITEM of items) {
      const CHOICE = this.#button(
        ITEM.label,
        (0, this.#renderIcon)(ITEM, { target: "wheel", playerId: options.localId }),
        () => this.#play(ITEM.id)
      );
      CHOICE.dataset.emote = ITEM.id;
      PANEL.append(CHOICE);
    }
    this.#root.append(STYLE, this.#toggle, PANEL, this.#mute);
    this.#root.addEventListener("pointerdown", (event) => event.stopPropagation());
    this.#root.addEventListener("click", (event) => event.stopPropagation());
    this.#wheel = installWheel(
      this.#toggle,
      PANEL,
      Array.from(PANEL.children),
      (index) => this.#play(items[index].id)
    );
    this.#setMuted(false);
    controls.append(this.#root);
    return {
      play: this.#play,
      receive: this.#session.receive,
      setMuted: this.#setMuted,
      get muted() {
        return OWNER.#session.muted;
      },
      remainingMs: this.#session.remainingMs,
      destroy: this.#destroy
    };
  }
  #hide = (id) => {
    const ENTRY = this.#active.get(id);
    if (ENTRY) {
      clearTimeout(ENTRY.timer);
      ENTRY.bubble.remove();
      this.#active.delete(id);
    }
  };
  #show = (id, item) => {
    this.#hide(id);
    const ANCHOR = (0, this.#anchorFor)(id);
    if (!ANCHOR) {
      return;
    }
    const BUBBLE = document.createElement("span");
    BUBBLE.className = "gk-emote-bubble";
    BUBBLE.dataset.emote = item.id;
    BUBBLE.setAttribute("role", "img");
    BUBBLE.setAttribute("aria-label", item.label);
    BUBBLE.append((0, this.#renderIcon)(item, { target: "bubble", playerId: id }));
    ANCHOR.append(BUBBLE);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      BUBBLE.animate(
        [
          { transform: "scale(.45) rotate(-12deg)" },
          { transform: "scale(1.12) rotate(5deg)" },
          { transform: "scale(1)" }
        ],
        { duration: 260, easing: "ease-out" }
      );
    }
    this.#active.set(id, { bubble: BUBBLE, timer: setTimeout(() => this.#hide(id), this.#durationMs) });
  };
  #button(label, icon, action) {
    const NODE = document.createElement("button");
    NODE.type = "button";
    NODE.title = label;
    NODE.setAttribute("aria-label", label);
    NODE.append(icon);
    if (action) {
      NODE.addEventListener("click", action);
    }
    return NODE;
  }
  #setMuted = (value) => {
    this.#session.setMuted(value);
    this.#mute.setAttribute("aria-pressed", String(this.#session.muted));
    this.#mute.textContent = this.#session.muted ? "🔕" : "🔔";
  };
  #updateCooldown = () => {
    clearTimeout(this.#timer);
    const REMAINING = this.#session.remainingMs();
    this.#toggle.disabled = REMAINING > 0;
    if (REMAINING > 0) {
      this.#timer = setTimeout(this.#updateCooldown, Math.ceil(REMAINING));
    }
  };
  #play = (id) => {
    if (!this.#session.play(id)) {
      return false;
    }
    this.#wheel.close();
    this.#updateCooldown();
    return true;
  };
  #destroy = () => {
    this.#wheel.destroy();
    clearTimeout(this.#timer);
    this.#session.destroy();
    this.#root.remove();
  };
};
export {
  DEFAULT_EMOTES,
  createEmotes,
  IS_EMOTE_PACKET as isEmotePacket,
  mountEmotes
};
