class ExplorerUi {
    static element(doc, tag, className, parent) {
        const EL = doc.createElement(tag);
        EL.className = className;
        parent?.append(EL);
        return EL;
    }

    static explorerIcon(doc, explorer, node) {
        const ICON = ExplorerUi.element(doc, 'span', 'tt-icon');
        ICON.setAttribute('aria-hidden', 'true');
        ICON.append(explorer.renderIcon(node));
        return ICON;
    }

    static overlap(a, b) {
        return (
            Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
            Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
        );
    }

    static positionExplorerDetail(detail, pointer, map, anchor, otherNodes, controls) {
        const BOX = map.getBoundingClientRect();
        if (anchor.x + anchor.w <= 0 || anchor.x >= BOX.width || anchor.y + anchor.h <= 0 || anchor.y >= BOX.height) {
            detail.style.visibility = 'hidden';
            pointer.hidden = true;
            return;
        }
        const CHROME = controls.map((control) => {
            const RECT = control.getBoundingClientRect();
            return { x: RECT.left - BOX.left - 5, y: RECT.top - BOX.top - 5, w: RECT.width + 10, h: RECT.height + 10 };
        });
        detail.style.maxHeight = '';
        const W = detail.offsetWidth;
        const H = detail.offsetHeight;
        const CX = anchor.x + anchor.w / 2;
        const CY = anchor.y + anchor.h / 2;
        const CENTERED = (target, size, extent) =>
            Math.min(extent - size - GUTTER, Math.max(GUTTER, target - size / 2));
        const PLACEMENT = (side, h) => {
            const X =
                side === 'right'
                    ? anchor.x + anchor.w + ANCHOR_GAP
                    : side === 'left'
                      ? anchor.x - ANCHOR_GAP - W
                      : CENTERED(CX, W, BOX.width);
            const Y =
                side === 'bottom'
                    ? anchor.y + anchor.h + ANCHOR_GAP
                    : side === 'top'
                      ? anchor.y - ANCHOR_GAP - h
                      : CENTERED(CY, h, BOX.height);
            return { side, x: X, y: Y, w: W, h };
        };
        const SCORE_OF = (candidate) => {
            if (
                candidate.x < GUTTER ||
                candidate.y < GUTTER ||
                candidate.x + candidate.w > BOX.width - GUTTER ||
                candidate.y + candidate.h > BOX.height - GUTTER
            ) {
                return Infinity;
            }
            const HUD = CHROME.reduce((sum, obstacle) => sum + ExplorerUi.overlap(candidate, obstacle), 0);
            return (
                HUD * 100 +
                otherNodes.reduce((sum, part) => sum + ExplorerUi.overlap(candidate, part) * part.weight, 0) +
                (H - candidate.h) * W * 1.2 -
                (candidate.side === detail.dataset.side ? 180 : 0)
            );
        };
        let best = null;
        let minScore = Infinity;
        for (const SIDE of ['right', 'left', 'bottom', 'top']) {
            const SPACE =
                SIDE === 'bottom'
                    ? BOX.height - GUTTER - anchor.y - anchor.h - ANCHOR_GAP
                    : SIDE === 'top'
                      ? anchor.y - ANCHOR_GAP - GUTTER
                      : BOX.height - GUTTER * 2;
            const HEIGHT = Math.min(H, Math.floor(SPACE));
            if (HEIGHT < Math.min(H, 44)) {
                continue;
            }
            const CANDIDATE = PLACEMENT(SIDE, HEIGHT);
            const SCORE = SCORE_OF(CANDIDATE);
            if (SCORE < minScore) {
                best = CANDIDATE;
                minScore = SCORE;
            }
        }
        detail.style.visibility = best ? '' : 'hidden';
        pointer.hidden = !best;
        if (best) {
            if (best.h < H) {
                detail.style.maxHeight = best.h + 'px';
            }
            detail.style.left = best.x + 'px';
            detail.style.top = best.y + 'px';
            detail.dataset.side = best.side;
            const HORIZONTAL = best.side === 'right' || best.side === 'left';
            const POINTER_X = HORIZONTAL
                ? best.x + (best.side === 'left' ? best.w : 0)
                : Math.min(best.x + best.w - 10, Math.max(best.x + 10, CX));
            const POINTER_Y = HORIZONTAL
                ? Math.min(best.y + best.h - 10, Math.max(best.y + 10, CY))
                : best.y + (best.side === 'top' ? best.h : 0);
            pointer.style.left = POINTER_X + 'px';
            pointer.style.top = POINTER_Y + 'px';
            pointer.dataset.side = best.side;
        }
    }
}
const EXPLORER_ICON = ExplorerUi.explorerIcon;
const POSITION_EXPLORER_DETAIL = ExplorerUi.positionExplorerDetail;
export { EXPLORER_ICON as explorerIcon, POSITION_EXPLORER_DETAIL as positionExplorerDetail };
const SVG_NS = 'http://www.w3.org/2000/svg';
const GUTTER = 8;
const ANCHOR_GAP = 10;

export const EXPLORER_STYLE = `
.bloom-tech[data-explorer]{--tt-pick:var(--tt-focus,#56a9ff);--tt-gain:var(--tt-complete,#57d99c)}
.bloom-tech[data-explorer] [hidden]{display:none}
.tt-explorer-map{position:relative;display:flex;flex-direction:column;flex:1;min-width:0;min-height:0}
.bloom-tech[data-explorer] .tt-view{background-color:var(--tt-bg,rgba(255,255,255,.04));background-image:radial-gradient(color-mix(in srgb,var(--tt-line,#4a5a86) 32%,transparent) .9px,transparent .9px);background-size:18px 18px}
.tt-ready{display:flex;align-items:center;gap:8px;min-width:0;min-height:51px;flex:none}
.bloom-tech[data-layout=narrow] .tt-ready{display:grid;grid-template-columns:minmax(0,1fr);gap:0}
.tt-ready-title{white-space:nowrap;font-size:12px;font-weight:700}
.tt-ready-list{display:flex;align-items:center;gap:6px;flex:1;min-width:0;min-height:51px;overflow-x:auto;overscroll-behavior-x:contain;padding:3px 1px 4px;scrollbar-width:thin}
.tt-ready-item{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;column-gap:6px;flex:none;max-width:174px;min-height:44px;padding:4px 6px;border:1px solid var(--tt-line,#4a5a86);border-radius:8px;background:var(--tt-node,#222b46);box-shadow:0 2px var(--tt-line,#4a5a86);color:inherit;text-align:left;font:inherit;cursor:pointer;transition:transform .11s,box-shadow .11s}
.tt-ready-item[aria-pressed=true]{border-color:var(--tt-pick);box-shadow:0 2px var(--tt-pick);background:color-mix(in srgb,var(--tt-pick) 15%,var(--tt-node,#222b46))}
.tt-ready-item:active,.bloom-tech[data-explorer] .tt-buy:active{transform:translateY(2px);box-shadow:none}
.tt-ready-copy{display:grid;gap:1px;min-width:0}
.tt-ready-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:700}
.tt-ready-cost{color:var(--tt-ready-price,var(--tt-fg,#e8eefc));font-size:11px;font-variant-numeric:tabular-nums;white-space:nowrap}
.tt-ready-empty{font-size:12px;opacity:.82}
.tt-icon{display:grid;place-items:center;flex:none;width:30px;height:30px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:6px;color:var(--tt-icon-ink,currentColor);background:var(--tt-icon-bg,color-mix(in srgb,var(--tt-line,#4a5a86) 22%,var(--tt-node,#222b46)));box-shadow:inset 0 -2px color-mix(in srgb,var(--tt-line,#4a5a86) 25%,transparent)}
.tt-icon>*{width:72%;height:72%;max-width:100%;max-height:100%}
.bloom-tech[data-explorer] .tt-node{width:var(--tt-node-size);height:var(--tt-node-size);gap:3px;padding:4px;border-width:1.25px;border-radius:8px;font-weight:700;font-size:12px;overflow:visible}
.bloom-tech[data-explorer] .tt-node[data-state=available]{border-color:var(--tt-accent,#ffd166);background:var(--tt-node-ready,var(--tt-node,#222b46));box-shadow:none}
.bloom-tech[data-explorer] .tt-node[data-state=owned]{border-width:1.25px;border-style:solid;border-color:var(--tt-gain);background:var(--tt-node-owned,var(--tt-node,#222b46))}
.bloom-tech[data-explorer] .tt-node[data-state=locked]{border-style:solid;opacity:.72}
.bloom-tech[data-explorer] .tt-node[aria-pressed=true]{outline:2px solid var(--tt-pick);outline-offset:1px}
.bloom-tech[data-explorer] .tt-node .tt-icon{width:35px;height:35px}
.bloom-tech[data-explorer] .tt-node .tt-badge{position:absolute;right:-2px;top:-2px;width:13px;height:13px;border:1px solid var(--tt-node,#222b46);border-radius:50%;display:grid;place-items:center;line-height:1;font-size:9px;color:var(--tt-on-accent,#1b2238);background:var(--tt-accent,#ffd166)}
.bloom-tech[data-explorer] .tt-node[data-state=owned] .tt-badge{background:var(--tt-gain)}
.bloom-tech[data-explorer] .tt-node[data-state=locked] .tt-badge{background:var(--tt-line,#4a5a86);color:var(--tt-fg,#e8eefc)}
.bloom-tech[data-explorer] .tt-node[data-state=waiting] .tt-badge{display:none}
.bloom-tech[data-explorer] .tt-edge{stroke:var(--tt-edge,var(--tt-line,#4a5a86));stroke-width:1.2;stroke-dasharray:none;stroke-linecap:butt;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.bloom-tech[data-explorer] .tt-edge[data-active=true]{stroke:var(--tt-pick);stroke-width:2.1}
.tt-edge-arrow{fill:var(--tt-edge,var(--tt-line,#4a5a86))}
.tt-edge-arrow[data-active=true]{fill:var(--tt-pick)}
.tt-edge-pulse{vector-effect:non-scaling-stroke;fill:none;stroke:var(--tt-pick);stroke-width:2.8;visibility:hidden}
.tt-edge-pulse[data-cue]{visibility:visible;stroke-dasharray:14 86;animation:tt-flow .27s both}
.tt-edge-pulse[data-cue=purchase]{stroke:var(--tt-gain);animation-duration:.48s}
.bloom-tech[data-explorer] .tt-node[data-cue=focus]{animation:tt-focus .23s ease-out}
.bloom-tech[data-explorer] .tt-node[data-cue=purchase]{animation:tt-complete .46s ease-out}
.tt-region{position:absolute;pointer-events:none;padding:7px 10px;border:1px solid color-mix(in srgb,var(--tt-line,#4a5a86) 45%,transparent);border-radius:12px;background:color-mix(in srgb,var(--tt-line,#4a5a86) 10%,transparent)}
.tt-region[data-tone=unit]{background:color-mix(in srgb,var(--tt-region-unit,#9390d4) 15%,transparent)}
.tt-region[data-tone=pair]{background:color-mix(in srgb,var(--tt-region-unit,#9390d4) 13%,transparent)}
.tt-region-label{font-size:var(--tt-region-label,14px);font-weight:750;line-height:1;pointer-events:none}
.tt-fit,.tt-minimap,.tt-close-detail{border:1px solid var(--tt-line,#4a5a86);border-radius:8px;background:var(--tt-node,#222b46);color:inherit;font:inherit;cursor:pointer}
.tt-fit,.tt-minimap{position:absolute;top:8px;min-height:44px}
.tt-fit{left:8px;padding:0 8px;font-size:12px;font-weight:700}
.tt-minimap{right:8px;width:100px;padding:3px}
.tt-minimap svg{display:block;width:100%;height:46px}
.tt-mini-node{fill:var(--tt-line,#4a5a86);opacity:.52}
.tt-mini-node[data-state=owned]{fill:var(--tt-gain)}
.tt-mini-node[data-state=available]{fill:var(--tt-accent,#ffd166)}
.tt-mini-node[data-selected=true]{stroke:var(--tt-pick);stroke-width:2;vector-effect:non-scaling-stroke;opacity:1}
.tt-mini-camera{fill:none;stroke:var(--tt-pick);stroke-width:1.4;vector-effect:non-scaling-stroke}
.bloom-tech[data-explorer] .tt-detail{position:absolute;z-index:1;width:min(242px,calc(100% - 16px));max-height:calc(100% - 16px);padding:9px;gap:6px;border:1px solid var(--tt-pick);border-radius:9px;background:var(--tt-popup,var(--tt-node,#222b46));box-shadow:0 8px 22px #1324383c;color:inherit;overflow:auto;overscroll-behavior:contain}
.tt-detail-pointer{position:absolute;z-index:2;width:8px;height:8px;pointer-events:none;background:var(--tt-popup,var(--tt-node,#222b46));transform:translate(-50%,-50%) rotate(45deg);border:solid var(--tt-pick);border-width:0}
.tt-detail-pointer[data-side=right]{border-left-width:1px;border-bottom-width:1px}
.tt-detail-pointer[data-side=left]{border-right-width:1px;border-top-width:1px}
.tt-detail-pointer[data-side=bottom]{border-left-width:1px;border-top-width:1px}
.tt-detail-pointer[data-side=top]{border-right-width:1px;border-bottom-width:1px}
.bloom-tech[data-explorer] .tt-detail .tt-head{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:6px;line-height:1.16}
.tt-detail-heading{display:grid;gap:3px;min-width:0}
.bloom-tech[data-explorer] .tt-title{font-size:14px;overflow-wrap:anywhere}
.bloom-tech[data-explorer] .tt-level{font-size:12px;color:var(--tt-pick)}
.bloom-tech[data-explorer] .tt-detail[data-state=owned] .tt-level{color:var(--tt-gain)}
.bloom-tech[data-explorer] .tt-body{font-size:13px;line-height:1.3}
.bloom-tech[data-explorer] .tt-body p{margin:0}
.bloom-tech[data-explorer] .tt-reqs:empty,.bloom-tech[data-explorer] .tt-reason:empty{display:none}
.bloom-tech[data-explorer] .tt-req{font-size:11px;padding:0 6px}
.bloom-tech[data-explorer] .tt-buy{min-height:44px;border-radius:7px;box-shadow:0 2px color-mix(in srgb,var(--tt-accent,#ffd166) 55%,#263246);font:inherit;font-weight:750}
.tt-close-detail{width:30px;min-height:32px;padding:0;border:0;font-size:20px;line-height:1}
.tt-ready-item:focus-visible,.tt-fit:focus-visible,.tt-minimap:focus-visible,.tt-close-detail:focus-visible{outline:2px solid var(--tt-pick);outline-offset:2px}
@media(pointer:coarse){.tt-close-detail{width:44px;min-height:44px}}
@media(prefers-reduced-motion:reduce){.tt-ready-item,.tt-ready-item:active,.bloom-tech[data-explorer] .tt-buy:active{transform:none;transition:none}.tt-edge-pulse[data-cue],.bloom-tech[data-explorer] .tt-node[data-cue]{animation:none}.tt-edge-pulse[data-cue]{visibility:hidden}}
@keyframes tt-flow{from{stroke-dashoffset:14;opacity:1}to{stroke-dashoffset:-100;opacity:0}}
@keyframes tt-focus{from{box-shadow:0 0 0 0 var(--tt-pick)}to{box-shadow:0 0 0 7px transparent}}
@keyframes tt-complete{from{box-shadow:0 0 0 0 var(--tt-gain)}to{box-shadow:0 0 0 15px transparent}}
`;

export function createExplorerUI(options, ...args) {
    return new ExplorerUI().open(options, ...args);
}
class ExplorerUI {
    #map;
    #text;
    #explorer;
    #onLocate;
    #doc;
    #win;
    #title;
    #list;
    #empty;
    #fit;
    #mini;
    #svg;
    #camera;
    #buttons;
    #miniNodes;
    open({ map, text, explorer, onLocate, onFit }) {
        this.#map = map;
        this.#text = text;
        this.#explorer = explorer;
        this.#onLocate = onLocate;

        this.#doc = this.#map.ownerDocument;
        this.#win = this.#doc.defaultView;
        const READY = ExplorerUi.element(this.#doc, 'div', 'tt-ready');
        this.#map.before(READY);
        this.#title = ExplorerUi.element(this.#doc, 'span', 'tt-ready-title', READY);
        this.#list = ExplorerUi.element(this.#doc, 'div', 'tt-ready-list', READY);
        this.#empty = ExplorerUi.element(this.#doc, 'span', 'tt-ready-empty', this.#list);
        this.#empty.textContent = this.#text.readyEmpty?.() ?? 'No research available';
        this.#fit = ExplorerUi.element(this.#doc, 'button', 'tt-fit', this.#map);
        this.#fit.type = 'button';
        this.#fit.textContent = this.#text.fit?.() ?? 'Fit all';
        this.#fit.hidden = true;
        this.#fit.onclick = onFit;
        this.#mini = ExplorerUi.element(this.#doc, 'button', 'tt-minimap', this.#map);
        this.#mini.type = 'button';
        this.#mini.setAttribute('aria-label', this.#text.miniMap?.() ?? this.#fit.textContent);
        this.#mini.hidden = true;
        this.#mini.onclick = onFit;
        this.#svg = this.#doc.createElementNS(SVG_NS, 'svg');
        this.#svg.setAttribute('aria-hidden', 'true');
        this.#mini.append(this.#svg);
        this.#camera = this.#doc.createElementNS(SVG_NS, 'rect');
        this.#camera.classList.add('tt-mini-camera');
        this.#buttons = new Map();
        this.#miniNodes = new Map();

        return {
            configure: this.#configure,
            applyView: this.#applyView,
            refresh: this.#refresh,
            obstacles: this.#obstacles,
        };
    }
    #configure = (layout, size) => {
        this.#svg.setAttribute('viewBox', ['0', '0', layout.width, layout.height].join(' '));
        this.#miniNodes.clear();
        this.#svg.replaceChildren();
        for (const [ID, POSITION] of layout.positions) {
            const MARK = this.#doc.createElementNS(SVG_NS, 'rect');
            MARK.classList.add('tt-mini-node');
            MARK.setAttribute('x', POSITION.x);
            MARK.setAttribute('y', POSITION.y);
            MARK.setAttribute('width', size);
            MARK.setAttribute('height', size);
            MARK.setAttribute('rx', 5);
            this.#svg.append(MARK);
            this.#miniNodes.set(ID, MARK);
        }
        this.#svg.append(this.#camera);
    };
    #applyView = ({ overview, scale, tx, ty, width, height }) => {
        this.#fit.hidden =
            overview ||
            (!this.#explorer.showFitOnMobile &&
                (this.#map.clientWidth <= 600 || this.#win.matchMedia('(pointer: coarse)').matches));
        this.#mini.hidden = overview;
        if (!overview) {
            this.#camera.setAttribute('x', -tx / scale);
            this.#camera.setAttribute('y', -ty / scale);
            this.#camera.setAttribute('width', width / scale);
            this.#camera.setAttribute('height', height / scale);
        }
    };
    #refresh = (states, selected) => {
        let count = 0;
        let next = this.#list.firstElementChild;
        for (const [NODE, STATE, CHECK] of states) {
            const MARK = this.#miniNodes.get(NODE.id);
            if (MARK) {
                MARK.dataset.state = STATE;
                MARK.dataset.selected = String(NODE.id === selected);
            }
            let button = this.#buttons.get(NODE.id);
            if (STATE !== 'available') {
                if (button) {
                    if (button === next) {
                        next = button.nextElementSibling;
                    }
                    button.remove();
                    this.#buttons.delete(NODE.id);
                }
                continue;
            }
            count += 1;
            if (!button) {
                button = ExplorerUi.element(this.#doc, 'button', 'tt-ready-item');
                button.type = 'button';
                button.dataset.id = NODE.id;
                button.append(ExplorerUi.explorerIcon(this.#doc, this.#explorer, NODE));
                const COPY = ExplorerUi.element(this.#doc, 'span', 'tt-ready-copy', button);
                ExplorerUi.element(this.#doc, 'span', 'tt-ready-name', COPY).textContent =
                    this.#text.shortName?.(NODE) ?? this.#text.name(NODE);
                ExplorerUi.element(this.#doc, 'span', 'tt-ready-cost', COPY);
                button.onclick = (event) => (0, this.#onLocate)(NODE.id, button, event.detail === 0);
                this.#buttons.set(NODE.id, button);
            }
            const COST = this.#text.cost?.(NODE, CHECK) ?? '';
            const COST_EL = button.querySelector('.tt-ready-cost');
            if (COST_EL.textContent !== COST) {
                COST_EL.textContent = COST;
            }
            COST_EL.hidden = !COST;
            button.setAttribute('aria-label', [this.#text.name(NODE), COST].filter(Boolean).join(' · '));
            button.setAttribute('aria-pressed', String(NODE.id === selected));
            if (button !== next) {
                this.#list.insertBefore(button, next);
            } else {
                next = button.nextElementSibling;
            }
        }
        this.#empty.hidden = count > 0;
        this.#title.textContent = this.#text.ready?.(count) ?? 'Available research ' + count;
    };
    #obstacles = () => [this.#fit, this.#mini].filter((button) => !button.hidden);
}
