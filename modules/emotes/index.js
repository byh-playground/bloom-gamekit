import { installWheel } from './wheel.js';
import { createEmotes, DEFAULT_EMOTES } from './core.js';
export { createEmotes, DEFAULT_EMOTES, isEmotePacket } from './core.js';

const CSS = `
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
/** controls와 anchorFor가 가리키는 자리는 게임이 배치합니다. renderIcon(item, {target, playerId})은 매번 새 노드 또는 문자열을 반환합니다. */
export function mountEmotes({
    controls,
    anchorFor,
    durationMs = 1500,
    items = DEFAULT_EMOTES,
    renderIcon = (item) => item.icon,
    ...options
}) {
    if (!Number.isFinite(durationMs) || durationMs <= 0) {
        throw new RangeError('Invalid durationMs');
    }
    const ACTIVE = new Map();
    const ROOT = document.createElement('div');
    ROOT.className = 'gk-emotes';
    const STYLE = document.createElement('style');
    STYLE.textContent = CSS;
    const PANEL = document.createElement('div');
    PANEL.setAttribute('role', 'group');
    PANEL.setAttribute('aria-label', '반응 선택');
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
        const BUBBLE = document.createElement('span');
        BUBBLE.className = 'gk-emote-bubble';
        BUBBLE.dataset.emote = item.id;
        BUBBLE.setAttribute('role', 'img');
        BUBBLE.setAttribute('aria-label', item.label);
        BUBBLE.append(renderIcon(item, { target: 'bubble', playerId: id }));
        ANCHOR.append(BUBBLE);
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            BUBBLE.animate(
                [
                    { transform: 'scale(.45) rotate(-12deg)' },
                    { transform: 'scale(1.12) rotate(5deg)' },
                    { transform: 'scale(1)' },
                ],
                { duration: 260, easing: 'ease-out' },
            );
        }
        ACTIVE.set(id, { bubble: BUBBLE, timer: setTimeout(() => hide(id), durationMs) });
    }
    function button(label, icon, action) {
        const NODE = document.createElement('button');
        NODE.type = 'button';
        NODE.title = label;
        NODE.setAttribute('aria-label', label);
        NODE.append(icon);
        if (action) {
            NODE.addEventListener('click', action);
        }
        return NODE;
    }
    const TOGGLE = button('이모티콘', '💬');
    TOGGLE.dataset.emotes = 'toggle';
    TOGGLE.setAttribute('aria-expanded', 'false');
    PANEL.hidden = true;
    const MUTE = button('상대 반응 숨기기', '🔔', () => setMuted(!SESSION.muted));
    MUTE.dataset.emotes = 'mute';
    function setMuted(value) {
        SESSION.setMuted(value);
        MUTE.setAttribute('aria-pressed', String(SESSION.muted));
        MUTE.textContent = SESSION.muted ? '🔕' : '🔔';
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
            renderIcon(ITEM, { target: 'wheel', playerId: options.localId }),
            () => play(ITEM.id),
        );
        CHOICE.dataset.emote = ITEM.id;
        PANEL.append(CHOICE);
    }
    ROOT.append(STYLE, TOGGLE, PANEL, MUTE);
    ROOT.addEventListener('pointerdown', (event) => event.stopPropagation());
    ROOT.addEventListener('click', (event) => event.stopPropagation());
    const WHEEL = installWheel(TOGGLE, PANEL, Array.from(PANEL.children), (index) =>
        play(items[index].id),
    );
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
        destroy,
    };
}
