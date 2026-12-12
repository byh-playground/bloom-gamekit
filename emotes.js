// modules/emotes/wheel.js
function arcAt(x, y, radius, width, height) {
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
var MIN_RADIUS = 64;
var SELECT_DISTANCE = 16;
function layout(x, y, buttons) {
  const WIDTH = window.innerWidth;
  const HEIGHT = window.innerHeight;
  let best;
  for (let radius = MIN_RADIUS; radius <= Math.max(MIN_RADIUS, WIDTH, HEIGHT); radius += 4) {
    const ARC = arcAt(x, y, radius, WIDTH, HEIGHT);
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
function installWheel(toggle, panel, buttons, choose) {
  const HUB = document.createElement("span");
  HUB.className = "gk-emote-hub";
  panel.append(HUB);
  panel.popover = "manual";
  const EVENTS = new AbortController();
  const OPTIONS = { signal: EVENTS.signal };
  let gesture = null;
  let selected = -1;
  function highlight(index) {
    if (selected !== -1) {
      delete buttons[selected].dataset.selected;
    }
    selected = index;
    if (index !== -1) {
      buttons[index].dataset.selected = "true";
    }
    HUB.textContent = index === -1 ? "취소" : buttons[index].title;
  }
  function close() {
    const ID = gesture?.id;
    gesture = null;
    if (ID != null && toggle.hasPointerCapture(ID)) {
      toggle.releasePointerCapture(ID);
    }
    if (!panel.hidden) {
      panel.hidePopover();
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      highlight(-1);
    }
  }
  function open(x, y) {
    const DIRECTIONS = layout(x, y, buttons);
    HUB.style.left = x + "px";
    HUB.style.top = y + "px";
    highlight(-1);
    panel.hidden = false;
    panel.showPopover();
    toggle.setAttribute("aria-expanded", "true");
    return DIRECTIONS;
  }
  function move(event) {
    if (gesture?.id !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    const X = event.clientX - gesture.x;
    const Y = event.clientY - gesture.y;
    const LENGTH = Math.hypot(X, Y);
    let next = -1;
    let best = 0;
    if (LENGTH >= SELECT_DISTANCE) {
      for (const [INDEX, DIR] of gesture.directions.entries()) {
        const DOT = (X * DIR.dx + Y * DIR.dy) / LENGTH;
        if (DOT >= DIR.minDot && DOT > best) {
          next = INDEX;
          best = DOT;
        }
      }
    }
    if (next !== selected) {
      highlight(next);
    }
  }
  panel.addEventListener(
    "click",
    (event) => {
      if (gesture) {
        event.stopPropagation();
      }
    },
    { ...OPTIONS, capture: true }
  );
  toggle.addEventListener(
    "pointerdown",
    (event) => {
      if (gesture || toggle.disabled || event.button !== 0) {
        return;
      }
      toggle.setPointerCapture(event.pointerId);
      gesture = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        directions: open(event.clientX, event.clientY)
      };
    },
    OPTIONS
  );
  toggle.addEventListener(
    "touchmove",
    (event) => {
      if (gesture && event.cancelable) {
        event.preventDefault();
      }
    },
    { ...OPTIONS, passive: false }
  );
  toggle.addEventListener("pointermove", move, OPTIONS);
  toggle.addEventListener(
    "pointerup",
    (event) => {
      if (gesture?.id !== event.pointerId) {
        return;
      }
      move(event);
      const INDEX = selected;
      close();
      if (INDEX !== -1) {
        choose(INDEX);
      }
    },
    OPTIONS
  );
  function cancel(event) {
    if (gesture?.id === event.pointerId) {
      close();
    }
  }
  toggle.addEventListener("pointercancel", cancel, OPTIONS);
  toggle.addEventListener("lostpointercapture", cancel, OPTIONS);
  toggle.addEventListener("contextmenu", (event) => event.preventDefault(), OPTIONS);
  toggle.addEventListener(
    "click",
    (event) => {
      if (event.detail !== 0 || gesture) {
        return;
      }
      if (!panel.hidden) {
        close();
        return;
      }
      const BOX = toggle.getBoundingClientRect();
      open(BOX.left + BOX.width / 2, BOX.top + BOX.height / 2);
      buttons[0].focus({ preventScroll: true });
    },
    OPTIONS
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && !panel.hidden) {
        event.stopPropagation();
        close();
        toggle.focus({ preventScroll: true });
      }
    },
    { ...OPTIONS, capture: true }
  );
  function outside(event) {
    if (!gesture && !panel.hidden && !panel.contains(event.target) && event.target !== toggle) {
      close();
    }
  }
  document.addEventListener("pointerdown", outside, { ...OPTIONS, capture: true });
  document.addEventListener("focusin", outside, OPTIONS);
  window.addEventListener("blur", close, OPTIONS);
  window.addEventListener("resize", close, OPTIONS);
  document.addEventListener("visibilitychange", close, OPTIONS);
  return {
    close,
    destroy() {
      close();
      EVENTS.abort();
    }
  };
}

// modules/emotes/core.js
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
function isEmotePacket(packet) {
  return packet instanceof Uint8Array && packet.length === PACKET_SIZE && HEADER.every((value, index) => packet[index] === value);
}
function createEmotes({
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
  if (!Number.isInteger(catalogId) || catalogId < 0 || catalogId > 4294967295) {
    throw new RangeError("Expected an unsigned 32-bit catalogId");
  }
  const MEMBERS = new Set(players);
  const CATALOG = /* @__PURE__ */ new Map();
  if (!MEMBERS.has(localId) || !Number.isFinite(cooldownMs) || cooldownMs < 0 || typeof send !== "function" || typeof onShow !== "function") {
    throw new TypeError("Invalid emote session");
  }
  for (const ITEM of items) {
    if (!Number.isInteger(ITEM.id) || ITEM.id < 1 || ITEM.id > 255 || CATALOG.has(ITEM.id)) {
      throw new RangeError("Expected unique emote ids from 1 to 255");
    }
    CATALOG.set(ITEM.id, ITEM);
  }
  if (!CATALOG.size) {
    throw new RangeError("Empty emote catalog");
  }
  const LAST = /* @__PURE__ */ new Map();
  let muted = false;
  let closed = false;
  function remainingMs(id = localId) {
    return Math.max(0, (LAST.get(id)?.until ?? -Infinity) - now());
  }
  function show(id, item, sequence) {
    LAST.set(id, { sequence, until: now() + cooldownMs });
    onShow(id, item);
    return true;
  }
  function play(itemId) {
    const ITEM = CATALOG.get(itemId);
    if (closed || !ITEM || remainingMs() > 0) {
      return false;
    }
    const SEQUENCE = (LAST.get(localId)?.sequence ?? 0) + 1;
    const PACKET = new Uint8Array(PACKET_SIZE);
    PACKET.set(HEADER);
    PACKET[3] = itemId;
    const VIEW = new DataView(PACKET.buffer);
    VIEW.setUint32(4, catalogId);
    VIEW.setUint32(8, SEQUENCE);
    if (send(PACKET) === false || closed) {
      return false;
    }
    return show(localId, ITEM, SEQUENCE);
  }
  function receive(id, packet) {
    if (closed || id === localId || !MEMBERS.has(id) || !isEmotePacket(packet)) {
      return false;
    }
    const VIEW = new DataView(packet.buffer, packet.byteOffset, PACKET_SIZE);
    if (VIEW.getUint32(4) !== catalogId) {
      return false;
    }
    const ITEM = CATALOG.get(packet[3]);
    const SEQUENCE = VIEW.getUint32(8);
    const PREVIOUS = LAST.get(id);
    if (!ITEM || SEQUENCE <= (PREVIOUS?.sequence ?? 0)) {
      return false;
    }
    if (muted || remainingMs(id) > 0) {
      LAST.set(id, { sequence: SEQUENCE, until: PREVIOUS?.until ?? -Infinity });
      return false;
    }
    return show(id, ITEM, SEQUENCE);
  }
  function setMuted(value) {
    if (closed) {
      return;
    }
    muted = Boolean(value);
    if (muted) {
      for (const ID of MEMBERS) {
        if (ID !== localId) {
          onHide(ID);
        }
      }
    }
  }
  function destroy() {
    if (closed) {
      return;
    }
    closed = true;
    for (const ID of LAST.keys()) {
      onHide(ID);
    }
    LAST.clear();
  }
  return {
    play,
    receive,
    remainingMs,
    setMuted,
    get muted() {
      return muted;
    },
    destroy
  };
}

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
function mountEmotes({
  controls,
  anchorFor,
  durationMs = 1500,
  items = DEFAULT_EMOTES,
  renderIcon = (item) => item.icon,
  ...options
}) {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError("Invalid durationMs");
  }
  const ACTIVE = /* @__PURE__ */ new Map();
  const ROOT = document.createElement("div");
  ROOT.className = "gk-emotes";
  const STYLE = document.createElement("style");
  STYLE.textContent = CSS;
  const PANEL = document.createElement("div");
  PANEL.setAttribute("role", "group");
  PANEL.setAttribute("aria-label", "반응 선택");
  const SESSION = createEmotes({ ...options, items, onShow: show, onHide: hide });
  let timer;
  function hide(id) {
    const ENTRY = ACTIVE.get(id);
    if (ENTRY) {
      clearTimeout(ENTRY.timer);
      ENTRY.bubble.remove();
      ACTIVE.delete(id);
    }
  }
  function show(id, item) {
    hide(id);
    const ANCHOR = anchorFor(id);
    if (!ANCHOR) {
      return;
    }
    const BUBBLE = document.createElement("span");
    BUBBLE.className = "gk-emote-bubble";
    BUBBLE.dataset.emote = item.id;
    BUBBLE.setAttribute("role", "img");
    BUBBLE.setAttribute("aria-label", item.label);
    BUBBLE.append(renderIcon(item, { target: "bubble", playerId: id }));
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
    ACTIVE.set(id, { bubble: BUBBLE, timer: setTimeout(() => hide(id), durationMs) });
  }
  function button(label, icon, action) {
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
  const TOGGLE = button("이모티콘", "💬");
  TOGGLE.dataset.emotes = "toggle";
  TOGGLE.setAttribute("aria-expanded", "false");
  PANEL.hidden = true;
  const MUTE = button("상대 반응 숨기기", "🔔", () => setMuted(!SESSION.muted));
  MUTE.dataset.emotes = "mute";
  function setMuted(value) {
    SESSION.setMuted(value);
    MUTE.setAttribute("aria-pressed", String(SESSION.muted));
    MUTE.textContent = SESSION.muted ? "🔕" : "🔔";
  }
  function updateCooldown() {
    clearTimeout(timer);
    const REMAINING = SESSION.remainingMs();
    TOGGLE.disabled = REMAINING > 0;
    if (REMAINING > 0) {
      timer = setTimeout(updateCooldown, Math.ceil(REMAINING));
    }
  }
  function play(id) {
    if (!SESSION.play(id)) {
      return false;
    }
    WHEEL.close();
    updateCooldown();
    return true;
  }
  for (const ITEM of items) {
    const CHOICE = button(
      ITEM.label,
      renderIcon(ITEM, { target: "wheel", playerId: options.localId }),
      () => play(ITEM.id)
    );
    CHOICE.dataset.emote = ITEM.id;
    PANEL.append(CHOICE);
  }
  ROOT.append(STYLE, TOGGLE, PANEL, MUTE);
  ROOT.addEventListener("pointerdown", (event) => event.stopPropagation());
  ROOT.addEventListener("click", (event) => event.stopPropagation());
  const WHEEL = installWheel(TOGGLE, PANEL, Array.from(PANEL.children), (index) => play(items[index].id));
  setMuted(false);
  controls.append(ROOT);
  function destroy() {
    WHEEL.destroy();
    clearTimeout(timer);
    SESSION.destroy();
    ROOT.remove();
  }
  return {
    play,
    receive: SESSION.receive,
    setMuted,
    get muted() {
      return SESSION.muted;
    },
    remainingMs: SESSION.remainingMs,
    destroy
  };
}
export {
  DEFAULT_EMOTES,
  createEmotes,
  isEmotePacket,
  mountEmotes
};
