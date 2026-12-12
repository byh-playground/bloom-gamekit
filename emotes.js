// modules/emotes/core.js
var DEFAULT_EMOTES = Object.freeze(
  [
    { id: 1, label: "안녕", icon: "👋" },
    { id: 2, label: "잘했어", icon: "👏" },
    { id: 3, label: "최고야", icon: "👍" },
    { id: 4, label: "하하", icon: "😆" },
    { id: 5, label: "깜짝이야", icon: "😮" },
    { id: 6, label: "아쉬워", icon: "🥲" }
  ].map(Object.freeze)
);
var HEADER = [69, 77, 1];
function isEmotePacket(packet) {
  return packet instanceof Uint8Array && packet.length === 8 && HEADER.every((value, index) => packet[index] === value);
}
function createEmotes({
  localId,
  players,
  send,
  onShow,
  onHide = () => {
  },
  items = DEFAULT_EMOTES,
  cooldownMs = 1500,
  now = () => performance.now()
}) {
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
    const PACKET = new Uint8Array(8);
    PACKET.set(HEADER);
    PACKET[3] = itemId;
    new DataView(PACKET.buffer).setUint32(4, SEQUENCE);
    if (send(PACKET) === false || closed) {
      return false;
    }
    return show(localId, ITEM, SEQUENCE);
  }
  function receive(id, packet) {
    if (closed || id === localId || !MEMBERS.has(id) || !isEmotePacket(packet)) {
      return false;
    }
    const ITEM = CATALOG.get(packet[3]);
    const SEQUENCE = new DataView(packet.buffer, packet.byteOffset, 8).getUint32(4);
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
.gk-emotes [role=group]:not([hidden]){display:grid;grid-template-columns:repeat(3,56px);gap:6px;position:absolute;bottom:calc(100% + 8px);left:0;padding:8px;background:#10192e;border-radius:20px;box-shadow:0 6px 24px #0005;max-height:min(180px,45vh);overflow:auto}
.gk-emote-bubble{position:relative;display:grid;place-items:center;background:white;border-radius:24px;width:64px;height:58px;box-shadow:0 3px 12px #0003;font:36px/1 sans-serif;pointer-events:none;transform-origin:50% 100%}
.gk-emote-bubble:after{content:'';position:absolute;bottom:-8px;border-top:10px solid white;border-inline:9px solid transparent}
.gk-emotes img,.gk-emote-bubble img{width:44px;height:44px;object-fit:contain}
`;
function mountEmotes({
  controls,
  anchorFor,
  durationMs = 2400,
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
    BUBBLE.append(renderIcon(item));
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
    NODE.addEventListener("click", action);
    return NODE;
  }
  const TOGGLE = button("이모티콘", "💬", () => expand(PANEL.hidden));
  TOGGLE.dataset.emotes = "toggle";
  const MUTE = button("상대 반응 숨기기", "🔔", () => setMuted(!SESSION.muted));
  MUTE.dataset.emotes = "mute";
  function setMuted(value) {
    SESSION.setMuted(value);
    MUTE.setAttribute("aria-pressed", String(SESSION.muted));
    MUTE.textContent = SESSION.muted ? "🔕" : "🔔";
  }
  function expand(open) {
    PANEL.hidden = !open;
    TOGGLE.setAttribute("aria-expanded", String(open));
    if (open) {
      PANEL.firstElementChild.focus({ preventScroll: true });
    }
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
    expand(false);
    updateCooldown();
    return true;
  }
  for (const ITEM of items) {
    const CHOICE = button(ITEM.label, renderIcon(ITEM), () => play(ITEM.id));
    CHOICE.dataset.emote = ITEM.id;
    PANEL.append(CHOICE);
  }
  ROOT.append(STYLE, TOGGLE, PANEL, MUTE);
  ROOT.addEventListener("pointerdown", (event) => event.stopPropagation());
  ROOT.addEventListener("click", (event) => event.stopPropagation());
  ROOT.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !PANEL.hidden) {
      event.stopPropagation();
      expand(false);
      TOGGLE.focus({ preventScroll: true });
    }
  });
  function outside(event) {
    if (!PANEL.hidden && !ROOT.contains(event.target)) {
      expand(false);
    }
  }
  document.addEventListener("pointerdown", outside, true);
  ROOT.addEventListener("focusout", (event) => {
    if (event.relatedTarget) {
      outside({ target: event.relatedTarget });
    }
  });
  expand(false);
  setMuted(false);
  controls.append(ROOT);
  function destroy() {
    document.removeEventListener("pointerdown", outside, true);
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
