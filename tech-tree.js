// modules/tech-tree/explorer-ui.js
var ExplorerUi = class _ExplorerUi {
  static element(doc, tag, className, parent) {
    const EL = doc.createElement(tag);
    EL.className = className;
    parent?.append(EL);
    return EL;
  }
  static explorerIcon(doc, explorer, node) {
    const ICON = _ExplorerUi.element(doc, "span", "tt-icon");
    ICON.setAttribute("aria-hidden", "true");
    ICON.append(explorer.renderIcon(node));
    return ICON;
  }
  static overlap(a, b) {
    return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  }
  static positionExplorerDetail(detail, pointer, map, anchor, otherNodes, controls) {
    const BOX = map.getBoundingClientRect();
    if (anchor.x + anchor.w <= 0 || anchor.x >= BOX.width || anchor.y + anchor.h <= 0 || anchor.y >= BOX.height) {
      detail.style.visibility = "hidden";
      pointer.hidden = true;
      return;
    }
    const CHROME = controls.map((control) => {
      const RECT = control.getBoundingClientRect();
      return { x: RECT.left - BOX.left - 5, y: RECT.top - BOX.top - 5, w: RECT.width + 10, h: RECT.height + 10 };
    });
    detail.style.maxHeight = "";
    const W = detail.offsetWidth;
    const H = detail.offsetHeight;
    const CX = anchor.x + anchor.w / 2;
    const CY = anchor.y + anchor.h / 2;
    const CENTERED = (target, size, extent) => Math.min(extent - size - GUTTER, Math.max(GUTTER, target - size / 2));
    const PLACEMENT = (side, h) => {
      const X = side === "right" ? anchor.x + anchor.w + ANCHOR_GAP : side === "left" ? anchor.x - ANCHOR_GAP - W : CENTERED(CX, W, BOX.width);
      const Y = side === "bottom" ? anchor.y + anchor.h + ANCHOR_GAP : side === "top" ? anchor.y - ANCHOR_GAP - h : CENTERED(CY, h, BOX.height);
      return { side, x: X, y: Y, w: W, h };
    };
    const SCORE_OF = (candidate) => {
      if (candidate.x < GUTTER || candidate.y < GUTTER || candidate.x + candidate.w > BOX.width - GUTTER || candidate.y + candidate.h > BOX.height - GUTTER) {
        return Infinity;
      }
      const HUD = CHROME.reduce((sum, obstacle) => sum + _ExplorerUi.overlap(candidate, obstacle), 0);
      return HUD * 100 + otherNodes.reduce((sum, part) => sum + _ExplorerUi.overlap(candidate, part) * part.weight, 0) + (H - candidate.h) * W * 1.2 - (candidate.side === detail.dataset.side ? 180 : 0);
    };
    let best = null;
    let minScore = Infinity;
    for (const SIDE of ["right", "left", "bottom", "top"]) {
      const SPACE = SIDE === "bottom" ? BOX.height - GUTTER - anchor.y - anchor.h - ANCHOR_GAP : SIDE === "top" ? anchor.y - ANCHOR_GAP - GUTTER : BOX.height - GUTTER * 2;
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
    detail.style.visibility = best ? "" : "hidden";
    pointer.hidden = !best;
    if (best) {
      if (best.h < H) {
        detail.style.maxHeight = best.h + "px";
      }
      detail.style.left = best.x + "px";
      detail.style.top = best.y + "px";
      detail.dataset.side = best.side;
      const HORIZONTAL = best.side === "right" || best.side === "left";
      const POINTER_X = HORIZONTAL ? best.x + (best.side === "left" ? best.w : 0) : Math.min(best.x + best.w - 10, Math.max(best.x + 10, CX));
      const POINTER_Y = HORIZONTAL ? Math.min(best.y + best.h - 10, Math.max(best.y + 10, CY)) : best.y + (best.side === "top" ? best.h : 0);
      pointer.style.left = POINTER_X + "px";
      pointer.style.top = POINTER_Y + "px";
      pointer.dataset.side = best.side;
    }
  }
};
var EXPLORER_ICON = ExplorerUi.explorerIcon;
var POSITION_EXPLORER_DETAIL = ExplorerUi.positionExplorerDetail;
var SVG_NS = "http://www.w3.org/2000/svg";
var GUTTER = 8;
var ANCHOR_GAP = 10;
var EXPLORER_STYLE = `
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
function createExplorerUI(options, ...args) {
  return new ExplorerUI().open(options, ...args);
}
var ExplorerUI = class {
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
    const READY = ExplorerUi.element(this.#doc, "div", "tt-ready");
    this.#map.before(READY);
    this.#title = ExplorerUi.element(this.#doc, "span", "tt-ready-title", READY);
    this.#list = ExplorerUi.element(this.#doc, "div", "tt-ready-list", READY);
    this.#empty = ExplorerUi.element(this.#doc, "span", "tt-ready-empty", this.#list);
    this.#empty.textContent = this.#text.readyEmpty?.() ?? "No research available";
    this.#fit = ExplorerUi.element(this.#doc, "button", "tt-fit", this.#map);
    this.#fit.type = "button";
    this.#fit.textContent = this.#text.fit?.() ?? "Fit all";
    this.#fit.hidden = true;
    this.#fit.onclick = onFit;
    this.#mini = ExplorerUi.element(this.#doc, "button", "tt-minimap", this.#map);
    this.#mini.type = "button";
    this.#mini.setAttribute("aria-label", this.#text.miniMap?.() ?? this.#fit.textContent);
    this.#mini.hidden = true;
    this.#mini.onclick = onFit;
    this.#svg = this.#doc.createElementNS(SVG_NS, "svg");
    this.#svg.setAttribute("aria-hidden", "true");
    this.#mini.append(this.#svg);
    this.#camera = this.#doc.createElementNS(SVG_NS, "rect");
    this.#camera.classList.add("tt-mini-camera");
    this.#buttons = /* @__PURE__ */ new Map();
    this.#miniNodes = /* @__PURE__ */ new Map();
    return {
      configure: this.#configure,
      applyView: this.#applyView,
      refresh: this.#refresh,
      obstacles: this.#obstacles
    };
  }
  #configure = (layout, size) => {
    this.#svg.setAttribute("viewBox", ["0", "0", layout.width, layout.height].join(" "));
    this.#miniNodes.clear();
    this.#svg.replaceChildren();
    for (const [ID, POSITION] of layout.positions) {
      const MARK = this.#doc.createElementNS(SVG_NS, "rect");
      MARK.classList.add("tt-mini-node");
      MARK.setAttribute("x", POSITION.x);
      MARK.setAttribute("y", POSITION.y);
      MARK.setAttribute("width", size);
      MARK.setAttribute("height", size);
      MARK.setAttribute("rx", 5);
      this.#svg.append(MARK);
      this.#miniNodes.set(ID, MARK);
    }
    this.#svg.append(this.#camera);
  };
  #applyView = ({ overview, scale, tx, ty, width, height }) => {
    this.#fit.hidden = overview || !this.#explorer.showFitOnMobile && (this.#map.clientWidth <= 600 || this.#win.matchMedia("(pointer: coarse)").matches);
    this.#mini.hidden = overview;
    if (!overview) {
      this.#camera.setAttribute("x", -tx / scale);
      this.#camera.setAttribute("y", -ty / scale);
      this.#camera.setAttribute("width", width / scale);
      this.#camera.setAttribute("height", height / scale);
    }
  };
  #refresh = (states, selected) => {
    let count = 0;
    let next = this.#list.firstElementChild;
    for (const [NODE2, STATE, CHECK] of states) {
      const MARK = this.#miniNodes.get(NODE2.id);
      if (MARK) {
        MARK.dataset.state = STATE;
        MARK.dataset.selected = String(NODE2.id === selected);
      }
      let button = this.#buttons.get(NODE2.id);
      if (STATE !== "available") {
        if (button) {
          if (button === next) {
            next = button.nextElementSibling;
          }
          button.remove();
          this.#buttons.delete(NODE2.id);
        }
        continue;
      }
      count += 1;
      if (!button) {
        button = ExplorerUi.element(this.#doc, "button", "tt-ready-item");
        button.type = "button";
        button.dataset.id = NODE2.id;
        button.append(ExplorerUi.explorerIcon(this.#doc, this.#explorer, NODE2));
        const COPY = ExplorerUi.element(this.#doc, "span", "tt-ready-copy", button);
        ExplorerUi.element(this.#doc, "span", "tt-ready-name", COPY).textContent = this.#text.shortName?.(NODE2) ?? this.#text.name(NODE2);
        ExplorerUi.element(this.#doc, "span", "tt-ready-cost", COPY);
        button.onclick = (event) => (0, this.#onLocate)(NODE2.id, button, event.detail === 0);
        this.#buttons.set(NODE2.id, button);
      }
      const COST = this.#text.cost?.(NODE2, CHECK) ?? "";
      const COST_EL = button.querySelector(".tt-ready-cost");
      if (COST_EL.textContent !== COST) {
        COST_EL.textContent = COST;
      }
      COST_EL.hidden = !COST;
      button.setAttribute("aria-label", [this.#text.name(NODE2), COST].filter(Boolean).join(" · "));
      button.setAttribute("aria-pressed", String(NODE2.id === selected));
      if (button !== next) {
        this.#list.insertBefore(button, next);
      } else {
        next = button.nextElementSibling;
      }
    }
    this.#empty.hidden = count > 0;
    this.#title.textContent = this.#text.ready?.(count) ?? "Available research " + count;
  };
  #obstacles = () => [this.#fit, this.#mini].filter((button) => !button.hidden);
};

// modules/tech-tree/spaced-edges.js
var SpacedEdges = class _SpacedEdges {
  static fail(message) {
    throw new Error("tech-tree spaced edges: " + message);
  }
  static magnitude(a, b) {
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  }
  static outward(point, side, length) {
    const [DX, DY] = DIRECTIONS[side];
    return [point[0] + DX * length, point[1] + DY * length];
  }
  static automaticSides(start, end) {
    if (end.x > start.x) {
      return [0, 2];
    }
    if (end.y > start.y) {
      return [1, 3];
    }
    return end.x < start.x ? [2, 0] : [3, 1];
  }
  static endpoints(edges, positions, size, spacing, cornerMargin) {
    const GROUPS = /* @__PURE__ */ new Map();
    const ENDS = edges.map(() => []);
    function add(node, side, other, edge, which) {
      if (!GROUPS.has(node)) {
        GROUPS.set(
          node,
          SIDES.map(() => [])
        );
      }
      GROUPS.get(node)[side].push({ other: positions.get(other), edge, which });
    }
    edges.forEach(({ from, to, sides: [fromSide, toSide] }, index) => {
      add(from, fromSide, to, index, 0);
      add(to, toSide, from, index, 1);
    });
    for (const [ID, SIDES_OF_NODE] of GROUPS) {
      const { x: X, y: Y } = positions.get(ID);
      SIDES_OF_NODE.forEach((group, side) => {
        const ALONG = side % 2 === 0 ? "y" : "x";
        const ACROSS = ALONG === "x" ? "y" : "x";
        group.sort(
          (a, b) => a.other[ALONG] - b.other[ALONG] || a.other[ACROSS] - b.other[ACROSS] || a.edge - b.edge
        );
        group.forEach(({ edge, which }, index) => {
          const OFFSET = Math.ceil(size / 2 + (index - (group.length - 1) / 2) * spacing);
          if (OFFSET < cornerMargin || OFFSET > size - cornerMargin) {
            _SpacedEdges.fail(
              "too many " + SIDES[side] + " ports on node " + ID + " for the requested clearance"
            );
          }
          const PORTS = [
            [X + size, Y + OFFSET],
            [X + OFFSET, Y + size],
            [X, Y + OFFSET],
            [X + OFFSET, Y]
          ];
          ENDS[edge][which] = { point: PORTS[side], side };
        });
      });
    }
    return ENDS;
  }
  static addOwner(values, index, owner) {
    const OLD = values[index];
    if (OLD !== owner) {
      values[index] = OLD === 0 ? owner : -1;
    }
  }
  static otherOwner(values, index, owner) {
    return values[index] !== 0 && values[index] !== owner;
  }
  static simplify(points) {
    return points.filter(
      (p, i) => i === 0 || i === points.length - 1 || !(points[i - 1][0] === p[0] && p[0] === points[i + 1][0] || points[i - 1][1] === p[1] && p[1] === points[i + 1][1])
    );
  }
  static segmentRecords(points) {
    return points.slice(1).map((end, index) => {
      const START = points[index];
      const AXIS = START[0] === end[0] ? 1 : 0;
      return {
        axis: AXIS,
        fixed: START[1 - AXIS],
        lo: Math.min(START[AXIS], end[AXIS]),
        hi: Math.max(START[AXIS], end[AXIS])
      };
    });
  }
  static cleanGeometry(routes, spacing, boxes, step) {
    const SEGMENTS = routes.map(({ points }) => _SpacedEdges.segmentRecords(points));
    const CROSSES = [];
    const MIN_CLEARANCE = spacing / step;
    for (let i = 0; i < routes.length; i += 1) {
      const ROUTE = routes[i];
      const RESERVED = boxes.filter(({ id }) => id !== ROUTE.from && id !== ROUTE.to);
      for (const SEGMENT of SEGMENTS[i]) {
        for (const BOX of RESERVED) {
          const MAIN = SEGMENT.axis === 0 ? BOX.x : BOX.y;
          const CROSS = SEGMENT.axis === 0 ? BOX.y : BOX.x;
          if (SEGMENT.lo <= MAIN + BOX.size && SEGMENT.hi >= MAIN && SEGMENT.fixed >= CROSS && SEGMENT.fixed <= CROSS + BOX.size) {
            return null;
          }
        }
      }
      for (let j = i + 1; j < routes.length; j += 1) {
        for (const A of SEGMENTS[i]) {
          for (const B of SEGMENTS[j]) {
            if (A.axis === B.axis) {
              if (Math.min(A.hi, B.hi) >= Math.max(A.lo, B.lo) && Math.abs(A.fixed - B.fixed) < MIN_CLEARANCE) {
                return null;
              }
              continue;
            }
            if (B.fixed < A.lo || B.fixed > A.hi || A.fixed < B.lo || A.fixed > B.hi) {
              continue;
            }
            const FIRST_ROOM = Math.min(B.fixed - A.lo, A.hi - B.fixed);
            const SECOND_ROOM = Math.min(A.fixed - B.lo, B.hi - A.fixed);
            if (FIRST_ROOM <= 0 || SECOND_ROOM <= 0) {
              return null;
            }
            const POINT = A.axis === 0 ? [B.fixed, A.fixed] : [A.fixed, B.fixed];
            CROSSES.push({
              first: i,
              second: j,
              point: [POINT[0] * step, POINT[1] * step],
              firstRoom: FIRST_ROOM * step,
              secondRoom: SECOND_ROOM * step
            });
          }
        }
      }
    }
    return CROSSES;
  }
  static makeGrid(columns, rows, boxes, step) {
    const COUNT = columns * rows;
    const BORDER = Math.ceil(6 / step);
    const NODE_MARGIN = Math.ceil(4 / step);
    const OPEN = new Uint8Array(COUNT);
    for (let x = BORDER; x < columns - BORDER; x += 1) {
      OPEN.fill(1, x * rows + BORDER, (x + 1) * rows - BORDER);
    }
    for (const { x: X, y: Y, size: SIZE } of boxes) {
      for (let x = Math.max(0, X - NODE_MARGIN + 1); x < Math.min(columns, X + SIZE + NODE_MARGIN); x += 1) {
        OPEN.fill(
          0,
          x * rows + Math.max(0, Y - NODE_MARGIN + 1),
          x * rows + Math.min(rows, Y + SIZE + NODE_MARGIN)
        );
      }
    }
    return OPEN;
  }
  static attemptRoutes(edges, ends, order, grid) {
    const { open: OPEN, rows: ROWS, columns: COLUMNS, step: STEP, spacing: SPACING } = grid;
    const COUNT = ROWS * COLUMNS;
    const CORNERS = new Int32Array(COUNT);
    const PHYSICAL = new Int32Array(COUNT * 2);
    const CLAIMED = new Int32Array(COUNT * 2);
    const BACK = new Int32Array(COUNT * 2);
    const COST = new Float64Array(COUNT * 2);
    const MIN_SPACE = Math.ceil(SPACING / STEP);
    const CORNER_RADIUS = Math.ceil(4 / STEP);
    const ALONG_PAD = 1;
    const LEAD = Math.ceil(6 / STEP);
    const ROUTES = [];
    function axisCell(x, y, axis) {
      return (x * ROWS + y) * 2 + axis;
    }
    function register(x, y, axis, owner) {
      _SpacedEdges.addOwner(PHYSICAL, axisCell(x, y, axis), owner);
      for (let offset = -MIN_SPACE + 1; offset < MIN_SPACE; offset += 1) {
        for (let along = -ALONG_PAD; along <= ALONG_PAD; along += 1) {
          const XX = x + (axis === 0 ? along : offset);
          const YY = y + (axis === 0 ? offset : along);
          if (XX >= 0 && XX < COLUMNS && YY >= 0 && YY < ROWS) {
            _SpacedEdges.addOwner(CLAIMED, axisCell(XX, YY, axis), owner);
          }
        }
      }
    }
    function corner(x, y, owner) {
      for (let xx = Math.max(0, x - CORNER_RADIUS); xx <= Math.min(COLUMNS - 1, x + CORNER_RADIUS); xx += 1) {
        for (let yy = Math.max(0, y - CORNER_RADIUS); yy <= Math.min(ROWS - 1, y + CORNER_RADIUS); yy += 1) {
          _SpacedEdges.addOwner(CORNERS, xx * ROWS + yy, owner);
        }
      }
    }
    ends.forEach((pair, index) => {
      for (const { point: POINT, side: SIDE } of pair) {
        for (let n = 0; n <= LEAD; n += 1) {
          const [X, Y] = _SpacedEdges.outward(POINT, SIDE, n);
          if (X >= 0 && X < COLUMNS && Y >= 0 && Y < ROWS) {
            register(X, Y, SIDE % 2, index + 1);
          }
        }
        corner(POINT[0], POINT[1], index + 1);
      }
    });
    for (const INDEX of order) {
      const OWNER = INDEX + 1;
      const [FROM, TO] = ends[INDEX];
      const START = _SpacedEdges.outward(FROM.point, FROM.side, LEAD);
      const END = _SpacedEdges.outward(TO.point, TO.side, LEAD);
      const START_AXIS = FROM.side % 2;
      const END_AXIS = TO.side % 2;
      if (![START, END].every(([x, y]) => x >= 0 && x < COLUMNS && y >= 0 && y < ROWS && OPEN[x * ROWS + y] === 1)) {
        return null;
      }
      const HEAD = axisCell(START[0], START[1], START_AXIS);
      const PENDING = new Frontier();
      COST.fill(Infinity);
      COST[HEAD] = 0;
      BACK[HEAD] = -1;
      PENDING.push(HEAD, 0, _SpacedEdges.magnitude(START, END) * STEP);
      let hit = -1;
      while (PENDING.states.length > 0) {
        const STATE = PENDING.pop();
        const CURRENT = PENDING.cost;
        if (CURRENT !== COST[STATE]) {
          continue;
        }
        const CELL = STATE >> 1;
        const AXIS = STATE % 2;
        const X = Math.floor(CELL / ROWS);
        const Y = CELL % ROWS;
        if (X === END[0] && Y === END[1] && (AXIS === END_AXIS || !_SpacedEdges.otherOwner(PHYSICAL, axisCell(X, Y, END_AXIS), OWNER))) {
          hit = STATE;
          break;
        }
        for (let side = 0; side < SIDES.length; side += 1) {
          const AX = side % 2;
          const [DX, DY] = DIRECTIONS[side];
          const XX = X + DX;
          const YY = Y + DY;
          const NEXT_CELL = XX * ROWS + YY;
          if (!OPEN[NEXT_CELL] || _SpacedEdges.otherOwner(CORNERS, NEXT_CELL, OWNER)) {
            continue;
          }
          const NEXT = NEXT_CELL * 2 + AX;
          if (_SpacedEdges.otherOwner(CLAIMED, CELL * 2 + AX, OWNER) || _SpacedEdges.otherOwner(CLAIMED, NEXT, OWNER)) {
            continue;
          }
          const TURNS = AXIS !== AX;
          if (TURNS && _SpacedEdges.otherOwner(PHYSICAL, CELL * 2 + AX, OWNER)) {
            continue;
          }
          const CROSSES = _SpacedEdges.otherOwner(PHYSICAL, NEXT_CELL * 2 + 1 - AX, OWNER);
          const NEXT_COST = CURRENT + STEP + (TURNS ? 18 : 0) + (CROSSES ? 68 : 0);
          if (NEXT_COST >= COST[NEXT]) {
            continue;
          }
          COST[NEXT] = NEXT_COST;
          BACK[NEXT] = STATE;
          const REMAINING = (Math.abs(XX - END[0]) + Math.abs(YY - END[1])) * STEP;
          PENDING.push(NEXT, NEXT_COST, NEXT_COST + REMAINING);
        }
      }
      if (hit < 0) {
        return null;
      }
      const PATH = [];
      for (let state = hit; state >= 0; state = BACK[state]) {
        const CELL = state >> 1;
        PATH.push([Math.floor(CELL / ROWS), CELL % ROWS]);
      }
      const POINTS = _SpacedEdges.simplify([FROM.point, ...PATH.reverse(), TO.point]);
      for (const SEGMENT of _SpacedEdges.segmentRecords(POINTS)) {
        for (let along = SEGMENT.lo; along <= SEGMENT.hi; along += 1) {
          const X = SEGMENT.axis === 0 ? along : SEGMENT.fixed;
          const Y = SEGMENT.axis === 0 ? SEGMENT.fixed : along;
          register(X, Y, SEGMENT.axis, OWNER);
        }
      }
      for (const [X, Y] of POINTS.slice(1, -1)) {
        corner(X, Y, OWNER);
      }
      const { from: FROM_ID, to: TO_ID } = edges[INDEX];
      ROUTES.push({ from: FROM_ID, to: TO_ID, points: POINTS });
    }
    return ROUTES;
  }
  static inputEdges(edges, ports, positions) {
    const CHOICES = /* @__PURE__ */ new Map();
    for (const { from: FROM, to: TO, fromSide: FROM_SIDE, toSide: TO_SIDE } of ports) {
      const SIDES_FOR_EDGE = [SIDES.indexOf(FROM_SIDE), SIDES.indexOf(TO_SIDE)];
      const KEY = JSON.stringify([FROM, TO]);
      if (SIDES_FOR_EDGE.includes(-1) || CHOICES.has(KEY)) {
        _SpacedEdges.fail("invalid or repeated port override for " + FROM + " → " + TO);
      }
      CHOICES.set(KEY, SIDES_FOR_EDGE);
    }
    const USED = /* @__PURE__ */ new Set();
    const RESULT = edges.map(({ from, to }) => {
      const START = positions.get(from);
      const END = positions.get(to);
      const KEY = JSON.stringify([from, to]);
      if (!START || !END || from === to || USED.has(KEY)) {
        _SpacedEdges.fail("invalid or repeated edge " + from + " → " + to);
      }
      USED.add(KEY);
      const CHOICE = CHOICES.get(KEY);
      CHOICES.delete(KEY);
      return { from, to, sides: CHOICE ?? _SpacedEdges.automaticSides(START, END) };
    });
    if (CHOICES.size !== 0) {
      _SpacedEdges.fail("port override names an edge not present in the layout");
    }
    return RESULT;
  }
  /**
   * 노드와 간선의 원본은 소비자 게임이 줍니다. 탐색은 배치가 바뀔 때만 실행되고,
   * 간격이 안 나오는 배치에는 경로를 포개는 대신 명시적으로 여유 공간을 요청합니다.
   */
  static planSpacedEdges({ width, height, nodeSize, positions, edges, ports = [], minSpacing = 14 }) {
    const ENTRIES = positions instanceof Map ? [...positions] : Object.entries(positions);
    const VALUES = [width, height, nodeSize, ...ENTRIES.flatMap(([, p]) => [p.x, p.y])];
    if (VALUES.some((value) => !Number.isSafeInteger(value) || value < 0) || nodeSize < 16 || width <= nodeSize || height <= nodeSize || !Number.isSafeInteger(minSpacing) || minSpacing <= 0) {
      _SpacedEdges.fail(
        "expected positive integer layout dimensions, node size ≥ 16, integer positions and clearance"
      );
    }
    if (ENTRIES.some(([, point]) => point.x + nodeSize > width || point.y + nodeSize > height)) {
      _SpacedEdges.fail("node outside the layout");
    }
    const STEP = VALUES.every((value) => value % 2 === 0) ? 2 : 1;
    const SIZE = nodeSize / STEP;
    const COLUMNS = width / STEP + 1;
    const ROWS = height / STEP + 1;
    if (ROWS * COLUMNS > MAX_GRID_CELLS) {
      _SpacedEdges.fail("routing grid too large");
    }
    const PLACES = new Map(ENTRIES.map(([id, p]) => [id, { x: p.x / STEP, y: p.y / STEP }]));
    const INPUT = _SpacedEdges.inputEdges(edges, ports, PLACES);
    const ENDS = _SpacedEdges.endpoints(INPUT, PLACES, SIZE, Math.ceil(minSpacing / STEP), Math.ceil(8 / STEP));
    const ORDER = INPUT.map((_, index) => index);
    const DISTANCE = ORDER.map((i) => _SpacedEdges.magnitude(ENDS[i][0].point, ENDS[i][1].point));
    const LOCAL_FIRST = [...ORDER].sort((a, b) => DISTANCE[a] - DISTANCE[b]);
    const LONG_FIRST = [...ORDER].sort((a, b) => DISTANCE[b] - DISTANCE[a]);
    const BOXES = [...PLACES].map(([id, p]) => ({ id, ...p, size: SIZE }));
    const OPEN = _SpacedEdges.makeGrid(COLUMNS, ROWS, BOXES, STEP);
    const GRID = { open: OPEN, rows: ROWS, columns: COLUMNS, step: STEP, spacing: minSpacing };
    let seed = 2026;
    for (let attempt = 0; attempt < RETRIES; attempt += 1) {
      const LONG_OR_LOCAL = [LOCAL_FIRST, LONG_FIRST, ORDER][attempt];
      const NEXT_ORDER = LONG_OR_LOCAL ?? [...ORDER];
      if (!LONG_OR_LOCAL) {
        for (let i = NEXT_ORDER.length - 1; i > 0; i -= 1) {
          seed = Math.imul(seed, 1664525) + 1013904223 >>> 0;
          const J = seed % (i + 1);
          [NEXT_ORDER[i], NEXT_ORDER[J]] = [NEXT_ORDER[J], NEXT_ORDER[i]];
        }
      }
      const ROUTES_ON_GRID = _SpacedEdges.attemptRoutes(INPUT, ENDS, NEXT_ORDER, GRID);
      if (!ROUTES_ON_GRID) {
        continue;
      }
      const CROSSES = _SpacedEdges.cleanGeometry(ROUTES_ON_GRID, minSpacing, BOXES, STEP);
      if (!CROSSES) {
        continue;
      }
      const ROUTES = ROUTES_ON_GRID.map(({ from, to, points }) => ({
        from,
        to,
        points: points.map(([x, y]) => [x * STEP, y * STEP])
      }));
      return { routes: ROUTES, crossings: CROSSES, minSpacing };
    }
    _SpacedEdges.fail("routes cannot maintain clearance; increase the space around nodes or change edge port sides");
  }
  static gapsFor(plan, scale, selected) {
    const GAPS = /* @__PURE__ */ new Map();
    const HALF_GAP = Math.max(0, Math.min(2.7, (plan.minSpacing * scale - 1.5) / 2)) / scale;
    const RELATED = plan.routes.map(({ from, to }) => from === selected || to === selected);
    for (const {
      first: FIRST,
      second: SECOND,
      point: POINT,
      firstRoom: FIRST_ROOM,
      secondRoom: SECOND_ROOM
    } of plan.crossings) {
      let under = RELATED[SECOND] && !RELATED[FIRST] ? FIRST : SECOND;
      const FIRST_FITS = FIRST_ROOM >= HALF_GAP;
      const SECOND_FITS = SECOND_ROOM >= HALF_GAP;
      if (FIRST_FITS !== SECOND_FITS) {
        under = FIRST_FITS ? FIRST : SECOND;
      }
      const ROOM = under === FIRST ? FIRST_ROOM : SECOND_ROOM;
      const RADIUS = Math.min(ROOM, HALF_GAP);
      if (RADIUS === 0) {
        continue;
      }
      if (!GAPS.has(under)) {
        GAPS.set(under, []);
      }
      GAPS.get(under).push({ x: POINT[0], y: POINT[1], radius: RADIUS });
    }
    return GAPS;
  }
  static visibleSpans(points, gaps) {
    const SPANS = [];
    for (let i = 1; i < points.length; i += 1) {
      const [X, Y] = points[i];
      const [PX, PY] = points[i - 1];
      const DX = Math.sign(X - PX);
      const DY = Math.sign(Y - PY);
      const LENGTH = Math.abs(X - PX) + Math.abs(Y - PY);
      const ADD = (from, to) => {
        if (to > from) {
          SPANS.push({
            from: [PX + DX * from, PY + DY * from],
            to: [PX + DX * to, PY + DY * to],
            dx: DX,
            dy: DY,
            length: to - from
          });
        }
      };
      const CUTS = gaps.filter(
        (gap) => DX ? gap.y === Y && gap.x >= Math.min(PX, X) && gap.x <= Math.max(PX, X) : gap.x === X && gap.y >= Math.min(PY, Y) && gap.y <= Math.max(PY, Y)
      ).map((gap) => ({
        distance: Math.abs(gap.x - PX) + Math.abs(gap.y - PY),
        radius: gap.radius
      })).sort((a, b) => a.distance - b.distance);
      let covered = 0;
      for (const { distance: DISTANCE, radius: RADIUS } of CUTS) {
        ADD(covered, Math.max(0, DISTANCE - RADIUS));
        covered = Math.max(covered, Math.min(LENGTH, DISTANCE + RADIUS));
      }
      ADD(covered, LENGTH);
    }
    return SPANS;
  }
  static samePoint(a, b) {
    return a[0] === b[0] && a[1] === b[1];
  }
  static drawArrow(spans, destination, scale, active, selectedTarget) {
    const IDEAL_LENGTH = (active ? 5 : 4) / scale;
    const TIP_GAP = 0.6 / scale;
    const START_GAP = 0.35 / scale;
    const MIN_HEAD = 1.65 / scale;
    for (let i = spans.length - 1; i >= 0; i -= 1) {
      const SPAN = spans[i];
      const AT_NODE = _SpacedEdges.samePoint(SPAN.to, destination);
      const INSET = TIP_GAP + (AT_NODE && selectedTarget ? 3 : 0);
      const LENGTH = Math.min(IDEAL_LENGTH, SPAN.length - INSET - START_GAP);
      if (LENGTH < MIN_HEAD) {
        continue;
      }
      const {
        dx: DX,
        dy: DY,
        to: [END_X, END_Y]
      } = SPAN;
      const X = END_X - DX * INSET;
      const Y = END_Y - DY * INSET;
      const BASE_X = X - DX * LENGTH;
      const BASE_Y = Y - DY * LENGTH;
      const HALF_WIDTH = Math.min((active ? 2.5 : 2.1) / scale, Math.max(1.15 / scale, LENGTH * 0.5));
      const AFTER = spans[i + 1];
      if (!AFTER || !_SpacedEdges.samePoint(SPAN.to, AFTER.from)) {
        const OVERLAP = 0.15 / scale;
        SPAN.to = [BASE_X + DX * OVERLAP, BASE_Y + DY * OVERLAP];
      }
      return "M" + X + " " + Y + "L" + (BASE_X - DY * HALF_WIDTH) + " " + (BASE_Y + DX * HALF_WIDTH) + "L" + (BASE_X + DY * HALF_WIDTH) + " " + (BASE_Y - DX * HALF_WIDTH) + "Z";
    }
    return "";
  }
  static drawShaft(spans) {
    let path = "";
    let previous = null;
    for (const { from: FROM, to: TO } of spans) {
      if (!previous || !_SpacedEdges.samePoint(previous, FROM)) {
        path += "M" + FROM.join(" ");
      }
      path += "L" + TO.join(" ");
      previous = TO;
    }
    return path;
  }
  /** Draw the crossing gaps and fit each directional head inside one visible straight run. */
  static edgeGraphics(plan, { scale = 1, selected } = {}) {
    if (!Number.isFinite(scale) || scale <= 0) {
      _SpacedEdges.fail("expected positive edge display scale");
    }
    const GAPS = _SpacedEdges.gapsFor(plan, scale, selected);
    return plan.routes.map(({ from, to, points }, index) => {
      const SPANS = _SpacedEdges.visibleSpans(points, GAPS.get(index) ?? []);
      const ACTIVE = from === selected || to === selected;
      const ARROW = _SpacedEdges.drawArrow(SPANS, points.at(-1), scale, ACTIVE, to === selected);
      return { path: _SpacedEdges.drawShaft(SPANS), arrow: ARROW, active: ACTIVE };
    });
  }
};
var PLAN_SPACED_EDGES = SpacedEdges.planSpacedEdges;
var EDGE_GRAPHICS = SpacedEdges.edgeGraphics;
var SIDES = ["right", "bottom", "left", "top"];
var DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1]
];
var MAX_GRID_CELLS = 15e5;
var RETRIES = 12;
var Frontier = class {
  states = [];
  costs = [];
  priorities = [];
  cost = 0;
  earlier(a, b, c, index) {
    const PRIORITY = this.priorities[index];
    const COST = this.costs[index];
    return a < PRIORITY || a === PRIORITY && (b < COST || b === COST && c < this.states[index]);
  }
  move(from, to) {
    this.priorities[to] = this.priorities[from];
    this.costs[to] = this.costs[from];
    this.states[to] = this.states[from];
  }
  push(state, cost, priority) {
    let index = this.states.length;
    while (index > 0) {
      const PARENT = index - 1 >> 1;
      if (!this.earlier(priority, cost, state, PARENT)) {
        break;
      }
      this.move(PARENT, index);
      index = PARENT;
    }
    this.priorities[index] = priority;
    this.costs[index] = cost;
    this.states[index] = state;
  }
  pop() {
    const FIRST = this.states[0];
    this.cost = this.costs[0];
    const PRIORITY = this.priorities.pop();
    const COST = this.costs.pop();
    const LAST = this.states.pop();
    if (this.states.length === 0) {
      return FIRST;
    }
    let index = 0;
    while (index * 2 + 1 < this.states.length) {
      let child = index * 2 + 1;
      const RIGHT = child + 1;
      if (RIGHT < this.states.length && this.earlier(this.priorities[RIGHT], this.costs[RIGHT], this.states[RIGHT], child)) {
        child = RIGHT;
      }
      if (this.earlier(PRIORITY, COST, LAST, child)) {
        break;
      }
      this.move(child, index);
      index = child;
    }
    this.priorities[index] = PRIORITY;
    this.costs[index] = COST;
    this.states[index] = LAST;
    return FIRST;
  }
};

// modules/tech-tree/index.js
var TechTreeRules = class _TechTreeRules {
  static fail(message) {
    throw new Error(`tech-tree: ${message}`);
  }
  static readExplorerLayout(explorer, nodes) {
    const CONFIG = explorer?.layout;
    if (!CONFIG || typeof explorer.renderIcon !== "function") {
      _TechTreeRules.fail("explorer requires layout and renderIcon");
    }
    const { width: WIDTH, height: HEIGHT, nodeSize: SIZE } = CONFIG;
    if (![WIDTH, HEIGHT, SIZE].every((value) => Number.isFinite(value) && value > 0) || !CONFIG.positions) {
      _TechTreeRules.fail("explorer layout requires width, height, nodeSize and positions");
    }
    const POSITIONS = /* @__PURE__ */ new Map();
    for (const NODE_DEF of nodes) {
      const POSITION = CONFIG.positions[NODE_DEF.id];
      if (!POSITION || !Number.isFinite(POSITION.x) || !Number.isFinite(POSITION.y) || POSITION.x < 0 || POSITION.y < 0 || POSITION.x + SIZE > WIDTH || POSITION.y + SIZE > HEIGHT) {
        _TechTreeRules.fail("explorer layout has invalid position for " + NODE_DEF.id);
      }
      POSITIONS.set(NODE_DEF.id, { x: POSITION.x, y: POSITION.y });
    }
    const EDGES = nodes.flatMap((node) => node.requires.map((from) => ({ from, to: node.id })));
    const PLAN = PLAN_SPACED_EDGES({ ...CONFIG, positions: POSITIONS, edges: EDGES });
    return { ...CONFIG, positions: POSITIONS, plan: PLAN };
  }
  static readOptions(options) {
    if (options === null || typeof options !== "object") {
      _TechTreeRules.fail("options object is required");
    }
    if (!options.root || typeof options.root.appendChild !== "function") {
      _TechTreeRules.fail("root must be an element");
    }
    if (typeof options.screen !== "string" || options.screen === "") {
      _TechTreeRules.fail("screen must be a non-empty string");
    }
    if (options.initialView !== void 0 && options.initialView !== "root" && options.initialView !== "fit") {
      _TechTreeRules.fail("initialView must be root or fit");
    }
    if (options.rootPosition !== void 0 && options.rootPosition !== "auto" && !Object.hasOwn(ROOT_POSITIONS, options.rootPosition)) {
      _TechTreeRules.fail("rootPosition must be auto, center, top, bottom, left, right or a corner");
    }
    const NAV = options.navigation;
    if (!NAV || ["snapshot", "replace", "subscribe"].some((name) => typeof NAV[name] !== "function")) {
      _TechTreeRules.fail("navigation must provide snapshot, replace and subscribe");
    }
    for (const KEY of ["level", "canBuy", "onBuy", "renderNode", "renderDetail"]) {
      if (typeof options[KEY] !== "function") {
        _TechTreeRules.fail(`${KEY} must be a function`);
      }
    }
    for (const KEY of TEXT_KEYS) {
      if (typeof options.text?.[KEY] !== "function") {
        _TechTreeRules.fail(`text.${KEY} must be a function`);
      }
    }
    if (!Array.isArray(options.nodes) || options.nodes.length === 0) {
      _TechTreeRules.fail("nodes must be a non-empty array");
    }
    const BY_ID = /* @__PURE__ */ new Map();
    for (const NODE_DEF of options.nodes) {
      if (typeof NODE_DEF?.id !== "string" || NODE_DEF.id === "" || BY_ID.has(NODE_DEF.id)) {
        _TechTreeRules.fail(`node id must be a unique non-empty string: ${NODE_DEF?.id}`);
      }
      if (typeof NODE_DEF.branch !== "string" || NODE_DEF.branch === "") {
        _TechTreeRules.fail(`node ${NODE_DEF.id} needs a branch`);
      }
      if (!Number.isSafeInteger(NODE_DEF.max) || NODE_DEF.max < 1) {
        _TechTreeRules.fail(`node ${NODE_DEF.id} max must be a positive integer`);
      }
      if (!Array.isArray(NODE_DEF.requires)) {
        _TechTreeRules.fail(`node ${NODE_DEF.id} requires must be an array (empty for none)`);
      }
      BY_ID.set(NODE_DEF.id, NODE_DEF);
    }
    for (const NODE_DEF of options.nodes) {
      for (const ID of NODE_DEF.requires) {
        if (!BY_ID.has(ID) || ID === NODE_DEF.id) {
          _TechTreeRules.fail(`node ${NODE_DEF.id} requires unknown node ${ID}`);
        }
      }
    }
    const VISIT = /* @__PURE__ */ new Map();
    const WALK = (id, trail) => {
      if (VISIT.get(id) === "done") {
        return;
      }
      if (VISIT.get(id) === "open") {
        _TechTreeRules.fail(`requires form a cycle: ${[...trail, id].join(" -> ")}`);
      }
      VISIT.set(id, "open");
      for (const PARENT of BY_ID.get(id).requires) {
        WALK(PARENT, [...trail, id]);
      }
      VISIT.set(id, "done");
    };
    for (const ID of BY_ID.keys()) {
      WALK(ID, []);
    }
    return BY_ID;
  }
  // 분류 하나의 층 나누기. 깊이 = 같은 분류 안 선행 조건의 최대 깊이 + 1. 같은 층은 부모 평균 위치로 한 번 정렬해 교차를 줄입니다.
  static layoutBranch(nodes, orientation) {
    const IDS = new Set(nodes.map((node) => node.id));
    const DEPTH = /* @__PURE__ */ new Map();
    const DEPTH_OF = (node) => {
      if (!DEPTH.has(node.id)) {
        const PARENTS = node.requires.filter((id) => IDS.has(id));
        DEPTH.set(
          node.id,
          PARENTS.length === 0 ? 0 : 1 + Math.max(...PARENTS.map((id) => DEPTH_OF(nodes.find((n) => n.id === id))))
        );
      }
      return DEPTH.get(node.id);
    };
    const LAYERS = [];
    for (const NODE_DEF of nodes) {
      (LAYERS[DEPTH_OF(NODE_DEF)] ??= []).push(NODE_DEF);
    }
    const INDEX = new Map(LAYERS[0].map((node, index) => [node.id, index]));
    for (let depth = 1; depth < LAYERS.length; depth++) {
      const SCORE = (node) => {
        const PARENTS = node.requires.filter((id) => INDEX.has(id));
        return PARENTS.length === 0 ? Infinity : PARENTS.reduce((sum, id) => sum + INDEX.get(id), 0) / PARENTS.length;
      };
      LAYERS[depth] = LAYERS[depth].map((node, order) => ({ node, order, score: SCORE(node) })).sort((a, b) => a.score === b.score ? a.order - b.order : a.score - b.score).map(({ node }) => node);
      LAYERS[depth].forEach((node, index) => INDEX.set(node.id, index));
    }
    const EXTENT = (count) => count * NODE + (count - 1) * GAP_CROSS;
    const CROSS = Math.max(...LAYERS.map((layer) => EXTENT(layer.length)));
    const MAIN = LAYERS.length * NODE + (LAYERS.length - 1) * GAP_MAIN;
    const POSITIONS = /* @__PURE__ */ new Map();
    LAYERS.forEach((layer, depth) => {
      const START = (CROSS - EXTENT(layer.length)) / 2;
      layer.forEach((node, index) => {
        const MAIN_AT = PAD + depth * (NODE + GAP_MAIN);
        const CROSS_AT = PAD + START + index * (NODE + GAP_CROSS);
        POSITIONS.set(
          node.id,
          orientation === "down" ? { x: CROSS_AT, y: MAIN_AT } : { x: MAIN_AT, y: CROSS_AT }
        );
      });
    });
    const SIZE = orientation === "down" ? { width: CROSS + PAD * 2, height: MAIN + PAD * 2 } : { width: MAIN + PAD * 2, height: CROSS + PAD * 2 };
    const GAPS = LAYERS.map((layer) => {
      const START = PAD + (CROSS - EXTENT(layer.length)) / 2;
      return [
        START - GAP_CROSS / 2,
        ...layer.map((_node, index) => START + index * (NODE + GAP_CROSS) + NODE + GAP_CROSS / 2)
      ];
    });
    return { positions: POSITIONS, depth: DEPTH, gaps: GAPS, ...SIZE };
  }
};
var NODE = 72;
var GAP_MAIN = 44;
var GAP_CROSS = 20;
var PAD = 16;
var TOUCH_MIN = 56;
var MAX_SCALE = 1.6;
var DRAG_START = 6;
var STATES = Object.freeze(["owned", "locked", "available", "waiting"]);
var TEXT_KEYS = Object.freeze(["branch", "name", "state", "buy", "reason", "prerequisite", "level", "map"]);
var ROOT_POSITIONS = Object.freeze({
  center: [0.5, 0.5],
  top: [0.5, 0],
  bottom: [0.5, 1],
  left: [0, 0.5],
  right: [1, 0.5],
  "top-left": [0, 0],
  "top-right": [1, 0],
  "bottom-left": [0, 1],
  "bottom-right": [1, 1]
});
var STYLE_ID = "bloom-tech-tree-style";
var STYLE = `
.bloom-tech{display:flex;flex-direction:column;gap:8px;width:100%;height:100%;min-height:0;box-sizing:border-box;color:var(--tt-fg,#e8eefc)}
.bloom-tech *{box-sizing:border-box}
.tt-tabs{display:flex;gap:6px;flex:none}
.tt-tabs[hidden]{display:none}
.tt-tab{flex:1;min-height:56px;border:2px solid var(--tt-line,#4a5a86);border-radius:12px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.tt-tab[aria-selected=true]{background:var(--tt-accent,#ffd166);color:var(--tt-on-accent,#1b2238);border-color:var(--tt-accent,#ffd166)}
.tt-main{display:flex;flex-direction:column;flex:1;gap:8px;min-height:0}
.tt-view{position:relative;flex:1;min-height:0;min-width:0;overflow:clip;touch-action:none;border-radius:12px;background:var(--tt-bg,rgba(255,255,255,.04));user-select:none;-webkit-user-select:none}
.tt-view[data-pan=on]{cursor:grab}
.tt-world{position:absolute;left:0;top:0;transform-origin:0 0}
.tt-world[data-moving]{transition:transform .22s ease}
.tt-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
.tt-edge{fill:none;stroke:var(--tt-line,#4a5a86);stroke-width:3;stroke-dasharray:6 6}
.tt-edge[data-met=true]{stroke:var(--tt-accent,#ffd166);stroke-dasharray:none;stroke-width:4}
.tt-node{position:absolute;width:${NODE}px;height:${NODE}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:4px;overflow:hidden;border:3px solid var(--tt-line,#4a5a86);border-radius:16px;background:var(--tt-node,#222b46);color:inherit;font:inherit;line-height:1.15;text-align:center;overflow-wrap:anywhere;cursor:pointer}
.tt-node[data-state=locked]{border-style:dashed;opacity:.62}
.tt-node[data-state=waiting]{border-style:solid}
.tt-node[data-state=available]{border-color:var(--tt-accent,#ffd166);box-shadow:0 0 0 3px color-mix(in srgb,var(--tt-accent,#ffd166) 35%,transparent)}
.tt-node[data-state=owned]{border-style:double;border-width:6px;border-color:var(--tt-accent,#ffd166)}
.tt-node[aria-pressed=true]{outline:3px solid var(--tt-fg,#e8eefc);outline-offset:3px}
.tt-view:focus-visible,.tt-node:focus-visible,.tt-tab:focus-visible,.tt-buy:focus-visible,.tt-req:focus-visible{outline:3px solid var(--tt-fg,#e8eefc);outline-offset:2px}
.tt-badge{font-size:11px;white-space:nowrap}
.tt-detail{flex:none;display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:12px;background:var(--tt-bg,rgba(255,255,255,.04));max-height:45%;overflow:auto}
.tt-head{display:flex;justify-content:space-between;gap:8px;font-weight:700}
.tt-reqs{display:flex;flex-wrap:wrap;gap:6px}
.tt-req{min-height:44px;padding:0 12px;border:2px solid var(--tt-line,#4a5a86);border-radius:999px;background:transparent;color:inherit;font:inherit;cursor:pointer}
.tt-req[data-met=true]{border-color:var(--tt-accent,#ffd166)}
.tt-reason{font-size:13px;opacity:.85}
.tt-buy{min-height:56px;border:0;border-radius:14px;background:var(--tt-accent,#ffd166);color:var(--tt-on-accent,#1b2238);font:700 16px/1 inherit;cursor:pointer}
.tt-buy:disabled{opacity:.45;cursor:default}
@media (prefers-reduced-motion:reduce){.tt-world[data-moving]{transition:none}}
`;
function createTechTree(options, ...args) {
  return new TechTree().open(options, ...args);
}
var TechTree = class {
  #options;
  #byId;
  #root;
  #screen;
  #navigation;
  #nodes;
  #text;
  #explorer;
  #fixedLayout;
  #nodeSize;
  #fitInitial;
  #doc;
  #win;
  #map;
  #view;
  #world;
  #svgNs;
  #edges;
  #detail;
  #detailPointer;
  #detailIcon;
  #title;
  #level;
  #close;
  #body;
  #reqs;
  #reason;
  #buy;
  #explorerUi;
  #tabButtons;
  #nodeButtons;
  #selected;
  #branch;
  #layout;
  #orientation;
  #scale;
  #tx;
  #ty;
  #minScale;
  #movingTimer;
  #suppressClick;
  #sizeKey;
  #viewMode;
  #disposed;
  #builtDetail;
  #detailOpener;
  #detailFrame;
  #focusDetail;
  #cueTimer;
  #activeCue;
  #edgeDrawScale;
  #edgeDrawSelection;
  #edgeElements;
  #confirmedLevels;
  #motion;
  #pointers;
  #dragging;
  #origin;
  #pinch;
  #observer;
  #unsubscribe;
  open(options) {
    const OWNER = this;
    this.#options = options;
    this.#byId = TechTreeRules.readOptions(this.#options);
    const { root: ROOT, screen: SCREEN, navigation: NAVIGATION, nodes: NODES, text: TEXT } = this.#options;
    this.#root = ROOT;
    this.#screen = SCREEN;
    this.#navigation = NAVIGATION;
    this.#nodes = NODES;
    this.#text = TEXT;
    this.#explorer = this.#options.explorer;
    this.#fixedLayout = this.#explorer === void 0 ? null : TechTreeRules.readExplorerLayout(this.#explorer, this.#nodes);
    this.#nodeSize = this.#fixedLayout?.nodeSize ?? NODE;
    this.#fitInitial = this.#options.initialView === "fit" || !!this.#explorer;
    this.#doc = this.#root.ownerDocument;
    this.#win = this.#doc.defaultView;
    if (!this.#doc.getElementById(STYLE_ID)) {
      const STYLE_EL = this.#doc.createElement("style");
      STYLE_EL.id = STYLE_ID;
      STYLE_EL.textContent = STYLE + EXPLORER_STYLE;
      this.#doc.head.append(STYLE_EL);
    }
    const BRANCHES = [...new Set(this.#nodes.map((node) => node.branch))];
    this.#root.replaceChildren();
    this.#root.classList.add("bloom-tech");
    if (this.#explorer) {
      this.#root.dataset.explorer = "";
      this.#root.style.setProperty("--tt-node-size", this.#nodeSize + "px");
    }
    const MAIN = this.#el("div", "tt-main", this.#root);
    this.#map = this.#explorer ? this.#el("div", "tt-explorer-map", MAIN) : MAIN;
    this.#view = this.#el("div", "tt-view", this.#map);
    this.#view.setAttribute("role", "group");
    this.#view.tabIndex = 0;
    this.#view.dataset.pan = "on";
    this.#world = this.#el("div", "tt-world", this.#view);
    this.#svgNs = "http://www.w3.org/2000/svg";
    this.#edges = this.#doc.createElementNS(this.#svgNs, "svg");
    this.#edges.setAttribute("class", "tt-edges");
    this.#edges.setAttribute("aria-hidden", "true");
    this.#world.append(this.#edges);
    const TABS = this.#el("div", "tt-tabs", MAIN);
    TABS.setAttribute("role", "tablist");
    this.#detail = this.#el("section", "tt-detail", this.#map);
    this.#detailPointer = this.#explorer ? this.#el("span", "tt-detail-pointer", this.#map) : null;
    const HEAD = this.#el("div", "tt-head", this.#detail);
    this.#detailIcon = this.#explorer ? this.#el("div", "tt-detail-icon", HEAD) : null;
    const HEADING = this.#explorer ? this.#el("div", "tt-detail-heading", HEAD) : HEAD;
    this.#title = this.#el("span", "tt-title", HEADING);
    this.#level = this.#el("span", "tt-level", HEADING);
    this.#close = this.#explorer ? this.#el("button", "tt-close-detail", HEAD) : null;
    this.#body = this.#el("div", "tt-body", this.#detail);
    this.#reqs = this.#el("div", "tt-reqs", this.#detail);
    this.#reason = this.#el("div", "tt-reason", this.#detail);
    this.#buy = this.#el("button", "tt-buy", this.#detail);
    this.#buy.type = "button";
    this.#explorerUi = this.#explorer ? createExplorerUI({
      map: this.#map,
      text: this.#text,
      explorer: this.#explorer,
      onLocate: (id, button, keyboard) => this.#locate(id, { opener: button, keyboard }),
      onFit: this.#fit
    }) : null;
    if (this.#close) {
      this.#close.type = "button";
      this.#close.textContent = "×";
      this.#close.setAttribute("aria-label", this.#text.closeDetail?.() ?? "Close details");
      this.#close.onclick = () => this.#closePopup(true);
      this.#detail.hidden = true;
      this.#detailPointer.hidden = true;
      this.#detailPointer.setAttribute("aria-hidden", "true");
    }
    TABS.hidden = !!this.#explorer || BRANCHES.length === 1;
    this.#tabButtons = /* @__PURE__ */ new Map();
    for (const BRANCH of BRANCHES) {
      const BUTTON = this.#el("button", "tt-tab", TABS);
      BUTTON.type = "button";
      BUTTON.setAttribute("role", "tab");
      BUTTON.textContent = this.#text.branch(BRANCH);
      BUTTON.onclick = () => this.#select(this.#nodes.find((node) => node.branch === BRANCH).id);
      this.#tabButtons.set(BRANCH, BUTTON);
    }
    this.#view.setAttribute("aria-label", this.#text.map());
    this.#nodeButtons = /* @__PURE__ */ new Map();
    for (const NODE_DEF of this.#nodes) {
      const BUTTON = this.#el("button", "tt-node");
      BUTTON.type = "button";
      BUTTON.dataset.id = NODE_DEF.id;
      this.#options.renderNode(NODE_DEF, BUTTON);
      if (this.#explorer) {
        BUTTON.prepend(EXPLORER_ICON(this.#doc, this.#explorer, NODE_DEF));
      }
      this.#el("small", "tt-badge", BUTTON);
      BUTTON.onclick = (event) => {
        if (this.#explorer) {
          this.#locate(NODE_DEF.id, { opener: BUTTON, keyboard: event.detail === 0 });
        } else {
          this.#select(NODE_DEF.id, { reveal: true });
        }
      };
      this.#nodeButtons.set(NODE_DEF.id, BUTTON);
    }
    this.#selected = null;
    this.#branch = BRANCHES[0];
    this.#layout = null;
    this.#orientation = "down";
    this.#scale = 1;
    this.#tx = 0;
    this.#ty = 0;
    this.#minScale = 1;
    this.#movingTimer = 0;
    this.#suppressClick = false;
    this.#sizeKey = "";
    this.#viewMode = this.#fitInitial ? "fit" : "root";
    this.#disposed = false;
    this.#builtDetail = null;
    this.#detailOpener = null;
    this.#detailFrame = 0;
    this.#focusDetail = false;
    this.#cueTimer = 0;
    this.#activeCue = [];
    this.#edgeDrawScale = NaN;
    this.#edgeDrawSelection = null;
    this.#edgeElements = [];
    this.#confirmedLevels = /* @__PURE__ */ new Map();
    this.#motion = this.#win.matchMedia("(prefers-reduced-motion: reduce)");
    this.#pointers = /* @__PURE__ */ new Map();
    this.#dragging = false;
    this.#origin = null;
    this.#pinch = null;
    this.#view.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }
      if (!this.#fitInitial && this.#viewMode !== "fit") {
        this.#viewMode = "manual";
      }
      this.#pointers.set(event.pointerId, this.#local(event));
      this.#origin = { ...this.#local(event), tx: this.#tx, ty: this.#ty };
      if (this.#pointers.size === 2) {
        const MIDDLE = this.#mid();
        this.#pinch = { gap: MIDDLE.gap, scale: this.#scale, x: MIDDLE.x, y: MIDDLE.y };
        this.#dragging = true;
        this.#closePopup();
      }
    });
    this.#view.addEventListener("pointermove", (event) => {
      if (!this.#pointers.has(event.pointerId)) {
        return;
      }
      this.#pointers.set(event.pointerId, this.#local(event));
      if (this.#pointers.size >= 2 && this.#pinch) {
        this.#viewMode = "manual";
        const MIDDLE = this.#mid();
        const NEXT = Math.min(
          MAX_SCALE,
          Math.max(this.#minScale, this.#pinch.scale * MIDDLE.gap / this.#pinch.gap)
        );
        this.#tx = MIDDLE.x - (this.#pinch.x - this.#tx) * NEXT / this.#scale;
        this.#ty = MIDDLE.y - (this.#pinch.y - this.#ty) * NEXT / this.#scale;
        this.#scale = NEXT;
        this.#pinch.x = MIDDLE.x;
        this.#pinch.y = MIDDLE.y;
        this.#pinch.scale = NEXT;
        this.#pinch.gap = MIDDLE.gap;
        this.#applyView();
        return;
      }
      const NOW = this.#pointers.get(event.pointerId);
      if (!this.#dragging && Math.hypot(NOW.x - this.#origin.x, NOW.y - this.#origin.y) > DRAG_START) {
        this.#dragging = true;
        this.#closePopup();
        this.#view.setPointerCapture(event.pointerId);
      }
      if (this.#dragging) {
        this.#viewMode = "manual";
        this.#tx = this.#origin.tx + NOW.x - this.#origin.x;
        this.#ty = this.#origin.ty + NOW.y - this.#origin.y;
        this.#applyView();
      }
    });
    this.#view.addEventListener("pointerup", this.#release);
    this.#view.addEventListener("pointercancel", this.#release);
    this.#view.addEventListener(
      "click",
      (event) => {
        if (this.#suppressClick && event.target.closest(".tt-world")) {
          event.stopPropagation();
          event.preventDefault();
          this.#suppressClick = false;
        }
      },
      true
    );
    if (this.#explorer) {
      this.#view.addEventListener("click", (event) => {
        if (!event.target.closest(".tt-node")) {
          this.#closePopup();
        }
      });
    }
    this.#view.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        this.#closePopup();
        const POINT = this.#local(event);
        this.#zoomAt(Math.exp(-event.deltaY * 15e-4), POINT.x, POINT.y);
      },
      { passive: false }
    );
    this.#view.addEventListener("keydown", (event) => {
      if (event.target !== this.#view) {
        return;
      }
      if (event.key === "+" || event.key === "=") {
        this.#zoomAt(1.3, this.#view.clientWidth / 2, this.#view.clientHeight / 2);
      } else if (event.key === "-") {
        this.#zoomAt(1 / 1.3, this.#view.clientWidth / 2, this.#view.clientHeight / 2);
      } else if (event.key === "Home") {
        this.#resetView();
      } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
        this.#viewMode = "manual";
        this.#tx += event.key === "ArrowLeft" ? NODE / 2 : event.key === "ArrowRight" ? -NODE / 2 : 0;
        this.#ty += event.key === "ArrowUp" ? NODE / 2 : event.key === "ArrowDown" ? -NODE / 2 : 0;
        this.#applyView();
      } else {
        return;
      }
      event.preventDefault();
    });
    this.#view.addEventListener("focusin", (event) => {
      const BUTTON = event.target.closest?.(".tt-node");
      if (BUTTON) {
        if ((this.#fitInitial || this.#viewMode === "fit") && this.#pointers.size > 0) {
          return;
        }
        this.#reveal(BUTTON.dataset.id, true);
      }
    });
    if (this.#explorer) {
      this.#root.addEventListener("keydown", this.#closeOnEscape);
    }
    this.#observer = new this.#win.ResizeObserver(() => !this.#disposed && this.#layout && this.#sizeLayout());
    this.#observer.observe(this.#root);
    this.#observer.observe(this.#view);
    this.#unsubscribe = this.#navigation.subscribe((route) => {
      if (route.screen !== this.#screen) {
        return;
      }
      if (this.#explorer) {
        if (this.#byId.has(route.item)) {
          if (route.item !== this.#selected || this.#detail.hidden) {
            this.#locate(route.item, { write: false, cue: false });
          }
        } else {
          this.#fit();
        }
      } else if (this.#byId.has(route.item) && route.item !== this.#selected) {
        this.#select(route.item, { write: false, reveal: true });
      }
    });
    this.#buy.onclick = () => {
      const { state: STATE } = this.#stateOf(this.#byId.get(this.#selected));
      if (STATE === "available") {
        this.#options.onBuy(this.#selected);
      }
    };
    const START = this.#navigation.snapshot();
    const START_ID = START.screen === this.#screen && this.#byId.has(START.item) ? START.item : null;
    this.#selected = START_ID ?? this.#nodes[0].id;
    this.#root.dataset.layout = this.#root.clientWidth >= 720 ? "wide" : "narrow";
    this.#orientation = this.#view.clientWidth > this.#view.clientHeight * 1.2 ? "right" : "down";
    this.#buildBranch(this.#byId.get(this.#selected).branch);
    this.#sizeKey = `${this.#root.clientWidth}x${this.#view.clientWidth}x${this.#view.clientHeight}`;
    if (this.#explorer && START_ID !== null) {
      this.#locate(START_ID, { write: false, cue: false });
    } else if (!this.#explorer && START_ID === null && START.screen === this.#screen) {
      this.#navigation.replace({ ...START, item: this.#selected });
    }
    return {
      /** 레벨·포인트가 바뀐 뒤 부릅니다. 상태·문구·조건 칩을 다시 계산합니다(배치는 그대로). */
      refresh: this.#refresh,
      /** 선택한 노드 id. */
      get selected() {
        return OWNER.#selected;
      },
      /** 노드의 현재 상태: owned | locked | available | waiting. */
      stateOf: this.#stateOfAction,
      select: this.#selectAction,
      locate: this.#locate,
      notifyPurchase: this.#notifyPurchase,
      /** 현재 분류의 모든 노드가 화면에 들어오도록 맞춥니다. */
      fit: this.#fit,
      dispose: this.#dispose
    };
  }
  #el(tag, className, parent) {
    const ELEMENT = this.#doc.createElement(tag);
    ELEMENT.className = className;
    parent?.append(ELEMENT);
    return ELEMENT;
  }
  #levelOf(id) {
    return this.#options.level(id);
  }
  #stateOf(node) {
    const LEVEL_NOW = this.#levelOf(node.id);
    if (LEVEL_NOW >= node.max) {
      return { state: "owned", check: null };
    }
    if (!node.requires.every((id) => this.#levelOf(id) > 0)) {
      return { state: "locked", check: null };
    }
    const CHECK = this.#options.canBuy(node);
    return { state: CHECK?.ok === true ? "available" : "waiting", check: CHECK };
  }
  #updateExplorerEdges() {
    if (!this.#fixedLayout || this.#edgeDrawScale === this.#scale && this.#edgeDrawSelection === this.#selected) {
      return;
    }
    this.#edgeDrawScale = this.#scale;
    this.#edgeDrawSelection = this.#selected;
    const GRAPHICS = EDGE_GRAPHICS(this.#fixedLayout.plan, { scale: this.#scale, selected: this.#selected });
    GRAPHICS.forEach(({ path, arrow, active }, index) => {
      const { path: PATH, arrow: ARROW, pulse: PULSE } = this.#edgeElements[index];
      PATH.dataset.active = String(active);
      PATH.setAttribute("d", path);
      PULSE.setAttribute("d", path);
      ARROW.dataset.active = String(active);
      ARROW.setAttribute("d", arrow);
    });
  }
  #placePopup() {
    if (!this.#explorerUi || this.#detail.hidden || !this.#view.clientWidth || !this.#view.clientHeight) {
      return;
    }
    const SELECTED = this.#nodeButtons.get(this.#selected);
    const VIEW_BOX = this.#view.getBoundingClientRect();
    const RECT = SELECTED.getBoundingClientRect();
    const ANCHOR = { x: RECT.left - VIEW_BOX.left, y: RECT.top - VIEW_BOX.top, w: RECT.width, h: RECT.height };
    const POSITION = this.#layout.positions.get(this.#selected);
    const CURRENT_SCALE = RECT.width / this.#nodeSize;
    const OTHER_NODES = [...this.#layout.positions].filter(([id]) => id !== this.#selected).map(([id, node]) => ({
      x: ANCHOR.x + (node.x - POSITION.x) * CURRENT_SCALE,
      y: ANCHOR.y + (node.y - POSITION.y) * CURRENT_SCALE,
      w: ANCHOR.w,
      h: ANCHOR.h,
      weight: this.#byId.get(this.#selected).requires.includes(id) || this.#byId.get(id).requires.includes(this.#selected) ? 2 : 1
    }));
    POSITION_EXPLORER_DETAIL(
      this.#detail,
      this.#detailPointer,
      this.#map,
      ANCHOR,
      OTHER_NODES,
      this.#explorerUi.obstacles()
    );
    if (this.#focusDetail && this.#detail.style.visibility !== "hidden") {
      this.#focusDetail = false;
      this.#close.focus({ preventScroll: true });
    }
  }
  #trackPopup = () => {
    this.#win.cancelAnimationFrame(this.#detailFrame);
    this.#placePopup();
    if (!this.#detail.hidden && Object.hasOwn(this.#world.dataset, "moving")) {
      this.#detailFrame = this.#win.requestAnimationFrame(this.#trackPopup);
    }
  };
  #closePopup(restoreFocus = false) {
    if (!this.#explorer || this.#detail.hidden) {
      return;
    }
    const OUTSIDE_FOCUS = this.#detailOpener?.isConnected ? this.#detailOpener : this.#nodeButtons.get(this.#selected);
    this.#detailOpener = null;
    this.#focusDetail = false;
    this.#win.cancelAnimationFrame(this.#detailFrame);
    this.#detail.hidden = true;
    this.#detailPointer.hidden = true;
    delete this.#detail.dataset.side;
    if (restoreFocus) {
      OUTSIDE_FOCUS.focus({ preventScroll: true });
    }
  }
  #clearCue = () => {
    this.#win.clearTimeout(this.#cueTimer);
    for (const ELEMENT of this.#activeCue) {
      delete ELEMENT.dataset.cue;
    }
    this.#activeCue = [];
  };
  #playCue(kind, id) {
    this.#clearCue();
    this.#explorer.onCue?.(kind, this.#byId.get(id));
    if (this.#motion.matches) {
      return;
    }
    this.#activeCue = [this.#nodeButtons.get(id)];
    for (const { path: PATH, pulse: PULSE } of this.#edgeElements) {
      if (PATH.dataset.from === id || kind === "focus" && PATH.dataset.to === id) {
        this.#activeCue.push(PULSE);
      }
    }
    this.#world.getBoundingClientRect();
    for (const ELEMENT of this.#activeCue) {
      ELEMENT.dataset.cue = kind;
    }
    this.#cueTimer = this.#win.setTimeout(this.#clearCue, kind === "purchase" ? 520 : 300);
  }
  #notifyPurchase = (id, level = this.#levelOf(id)) => {
    if (!this.#explorer || this.#disposed) {
      return;
    }
    if (!this.#byId.has(id)) {
      TechTreeRules.fail("unknown node " + id);
    }
    if (!Number.isSafeInteger(level) || level <= (this.#confirmedLevels.get(id) ?? 0)) {
      return;
    }
    this.#confirmedLevels.set(id, level);
    this.#refresh();
    this.#playCue("purchase", id);
  };
  #clampView() {
    const VW = this.#view.clientWidth;
    const VH = this.#view.clientHeight;
    const FIT = (size, content, at) => {
      const SHOWN = content * this.#scale;
      return Math.min(size - PAD - PAD * this.#scale, Math.max(PAD - SHOWN + PAD * this.#scale, at));
    };
    this.#tx = FIT(VW, this.#layout.width, this.#tx);
    this.#ty = FIT(VH, this.#layout.height, this.#ty);
  }
  #applyView(animate = false) {
    if (this.#viewMode !== "fit") {
      this.#clampView();
    }
    if (animate && !this.#motion.matches) {
      this.#world.dataset.moving = "";
      this.#win.clearTimeout(this.#movingTimer);
      this.#movingTimer = this.#win.setTimeout(() => delete this.#world.dataset.moving, 260);
    } else {
      delete this.#world.dataset.moving;
    }
    this.#world.style.transform = `translate(${this.#tx}px, ${this.#ty}px) scale(${this.#scale})`;
    if (this.#explorerUi) {
      this.#view.dataset.view = this.#viewMode;
      this.#world.style.setProperty("--tt-region-label", Math.max(14, 11 / this.#scale) + "px");
      this.#explorerUi.applyView({
        overview: this.#viewMode === "fit",
        scale: this.#scale,
        tx: this.#tx,
        ty: this.#ty,
        width: this.#view.clientWidth,
        height: this.#view.clientHeight
      });
      this.#updateExplorerEdges();
      this.#trackPopup();
    }
  }
  #zoomAt(factor, cx, cy, animate = false) {
    this.#viewMode = "manual";
    const NEXT = Math.min(MAX_SCALE, Math.max(this.#minScale, this.#scale * factor));
    this.#tx = cx - (cx - this.#tx) * NEXT / this.#scale;
    this.#ty = cy - (cy - this.#ty) * NEXT / this.#scale;
    this.#scale = NEXT;
    this.#applyView(animate);
  }
  #fitScale(width, height) {
    if (this.#explorer) {
      return Math.min(
        1,
        Math.max(1, width - 16) / this.#layout.width,
        Math.max(1, height - 16) / this.#layout.height
      );
    }
    return Math.min(1, width / this.#layout.width, height / this.#layout.height);
  }
  #fit = () => {
    if (this.#disposed) {
      return;
    }
    const FOCUS_VIEW = this.#explorerUi?.obstacles().includes(this.#doc.activeElement);
    this.#closePopup(this.#detail.contains(this.#doc.activeElement));
    if (FOCUS_VIEW) {
      this.#view.focus({ preventScroll: true });
    }
    this.#viewMode = "fit";
    const VW = this.#view.clientWidth;
    const VH = this.#view.clientHeight;
    if (VW === 0 || VH === 0) {
      this.#sizeKey = "";
      return;
    }
    this.#minScale = this.#fitScale(VW, VH);
    this.#scale = this.#minScale;
    this.#tx = (VW - this.#layout.width * this.#scale) / 2;
    this.#ty = (VH - this.#layout.height * this.#scale) / 2;
    if (this.#explorer && VW <= 600) {
      this.#ty = Math.min(this.#ty, 32);
    }
    this.#applyView();
  };
  #resetView(animate = false, revealSelection = false) {
    if (this.#fitInitial) {
      this.#fit();
      return;
    }
    this.#viewMode = "root";
    const VW = this.#view.clientWidth;
    const VH = this.#view.clientHeight;
    this.#scale = Math.min(1, Math.max(VW / this.#layout.width, TOUCH_MIN / NODE));
    this.#minScale = this.#fitScale(VW, VH);
    const ROOTS = [...this.#layout.positions].filter(([id]) => this.#layout.depth.get(id) === 0).map(([, position]) => position);
    const MIN_X = Math.min(...ROOTS.map((position) => position.x));
    const MIN_Y = Math.min(...ROOTS.map((position) => position.y));
    const WIDTH = Math.max(...ROOTS.map((position) => position.x)) + NODE - MIN_X;
    const HEIGHT = Math.max(...ROOTS.map((position) => position.y)) + NODE - MIN_Y;
    const POSITION = this.#options.rootPosition ?? "auto";
    const [AX, AY] = ROOT_POSITIONS[POSITION === "auto" ? this.#orientation === "down" ? "top" : "left" : POSITION];
    this.#tx = (VW - WIDTH * this.#scale) * AX + PAD * (1 - 2 * AX) - MIN_X * this.#scale;
    this.#ty = (VH - HEIGHT * this.#scale) * AY + PAD * (1 - 2 * AY) - MIN_Y * this.#scale;
    this.#applyView(animate);
    if (revealSelection && this.#selected && this.#byId.get(this.#selected).branch === this.#branch) {
      this.#reveal(this.#selected, animate);
    }
  }
  #reveal(id, animate = true, force = false) {
    const POSITION = this.#layout.positions.get(id);
    if (!POSITION) {
      return;
    }
    const VW = this.#view.clientWidth;
    const VH = this.#view.clientHeight;
    const KEEP_OVERVIEW = this.#fitInitial || this.#viewMode === "fit";
    if (KEEP_OVERVIEW && (VW === 0 || VH === 0)) {
      return;
    }
    const SMALL = this.#scale * this.#nodeSize < TOUCH_MIN;
    const LEFT = this.#tx + POSITION.x * this.#scale;
    const TOP = this.#ty + POSITION.y * this.#scale;
    const SIZE = this.#nodeSize * this.#scale;
    if (!force && (KEEP_OVERVIEW || !SMALL) && LEFT >= 0 && TOP >= 0 && LEFT + SIZE <= VW && TOP + SIZE <= VH) {
      return;
    }
    if (KEEP_OVERVIEW) {
      this.#viewMode = "manual";
    }
    if (SMALL) {
      this.#scale = Math.min(MAX_SCALE, TOUCH_MIN / this.#nodeSize);
    }
    const CENTER = (extent, world, offset) => {
      const ORIGIN = extent / 2 - (offset + this.#nodeSize / 2) * this.#scale;
      if (!this.#explorer || !force) {
        return ORIGIN;
      }
      const SHOWN = world * this.#scale;
      return extent >= SHOWN ? (extent - SHOWN) / 2 : Math.min(8, Math.max(extent - SHOWN - 8, ORIGIN));
    };
    this.#tx = CENTER(VW, this.#layout.width, POSITION.x);
    this.#ty = CENTER(VH, this.#layout.height, POSITION.y);
    if (this.#explorerUi && force) {
      this.#explorerUi.applyView({
        overview: false,
        scale: this.#scale,
        tx: this.#tx,
        ty: this.#ty,
        width: VW,
        height: VH
      });
      const LEFT2 = this.#tx + POSITION.x * this.#scale;
      const TOP2 = this.#ty + POSITION.y * this.#scale;
      const EXTENT = this.#nodeSize * this.#scale;
      for (const CONTROL of this.#explorerUi.obstacles()) {
        const X = CONTROL.offsetLeft;
        const Y = CONTROL.offsetTop;
        if (LEFT2 < X + CONTROL.offsetWidth && LEFT2 + EXTENT > X && TOP2 < Y + CONTROL.offsetHeight && TOP2 + EXTENT > Y) {
          this.#ty += Y + CONTROL.offsetHeight + 6 - TOP2;
          break;
        }
      }
    }
    this.#applyView(animate);
  }
  #routeEdge(from, to) {
    const DOWN = this.#orientation === "down";
    const AT = (cross, main) => DOWN ? `${cross} ${main}` : `${main} ${cross}`;
    const MAIN_START = (depth) => PAD + depth * (NODE + GAP_MAIN);
    const CROSS_OF = (id) => (DOWN ? this.#layout.positions.get(id).x : this.#layout.positions.get(id).y) + NODE / 2;
    const FROM_DEPTH = this.#layout.depth.get(from);
    const TO_DEPTH = this.#layout.depth.get(to);
    const FROM_CROSS = CROSS_OF(from);
    const TO_CROSS = CROSS_OF(to);
    let currentCross = FROM_CROSS;
    let currentMain = MAIN_START(FROM_DEPTH) + NODE;
    let path = `M${AT(currentCross, currentMain)}`;
    const CURVE = (cross, main) => {
      const HALF = (main - currentMain) / 2;
      path += ` C${AT(currentCross, currentMain + HALF)} ${AT(cross, main - HALF)} ${AT(cross, main)}`;
      currentCross = cross;
      currentMain = main;
    };
    for (let depth = FROM_DEPTH + 1; depth < TO_DEPTH; depth++) {
      const WANT = FROM_CROSS + (TO_CROSS - FROM_CROSS) * (depth - FROM_DEPTH) / (TO_DEPTH - FROM_DEPTH);
      const LANE = this.#layout.gaps[depth].reduce(
        (best, gap) => Math.abs(gap - WANT) < Math.abs(best - WANT) ? gap : best
      );
      CURVE(LANE, MAIN_START(depth));
      currentMain = MAIN_START(depth) + NODE;
      path += ` L${AT(LANE, currentMain)}`;
    }
    CURVE(TO_CROSS, MAIN_START(TO_DEPTH));
    return path;
  }
  #buildBranch(next, keepFit = false) {
    this.#branch = next;
    const NODE_LIST = this.#explorer ? this.#nodes : this.#nodes.filter((node) => node.branch === this.#branch);
    this.#layout = this.#fixedLayout ?? TechTreeRules.layoutBranch(NODE_LIST, this.#orientation);
    this.#world.style.width = `${this.#layout.width}px`;
    this.#world.style.height = `${this.#layout.height}px`;
    this.#edges.setAttribute("width", this.#layout.width);
    this.#edges.setAttribute("height", this.#layout.height);
    this.#edges.replaceChildren();
    this.#edgeElements.length = 0;
    this.#world.querySelectorAll(".tt-node, .tt-region").forEach((element) => element.remove());
    if (this.#explorerUi) {
      for (const REGION of this.#layout.regions ?? []) {
        const AREA = this.#el("div", "tt-region");
        AREA.dataset.tone = REGION.tone ?? "";
        for (const [KEY, VALUE] of Object.entries({
          left: REGION.x,
          top: REGION.y,
          width: REGION.width,
          height: REGION.height
        })) {
          AREA.style[KEY] = VALUE + "px";
        }
        if (REGION.label) {
          this.#el("span", "tt-region-label", AREA).textContent = REGION.label;
        }
        this.#world.insertBefore(AREA, this.#edges);
      }
      const ARROWS = this.#doc.createElementNS(this.#svgNs, "g");
      const PULSES = this.#doc.createElementNS(this.#svgNs, "g");
      for (const ROUTE of this.#layout.plan.routes) {
        const PATH = this.#doc.createElementNS(this.#svgNs, "path");
        const ARROW = this.#doc.createElementNS(this.#svgNs, "path");
        const PULSE = this.#doc.createElementNS(this.#svgNs, "path");
        PATH.classList.add("tt-edge");
        PATH.dataset.from = ROUTE.from;
        PATH.dataset.to = ROUTE.to;
        ARROW.classList.add("tt-edge-arrow");
        ARROW.dataset.from = ROUTE.from;
        ARROW.dataset.to = ROUTE.to;
        PULSE.classList.add("tt-edge-pulse");
        PULSE.dataset.from = ROUTE.from;
        PULSE.dataset.to = ROUTE.to;
        PULSE.setAttribute("pathLength", "100");
        this.#edges.append(PATH);
        ARROWS.append(ARROW);
        PULSES.append(PULSE);
        this.#edgeElements.push({ path: PATH, arrow: ARROW, pulse: PULSE });
      }
      this.#edges.append(PULSES, ARROWS);
      this.#explorerUi.configure(this.#layout, this.#nodeSize);
      this.#edgeDrawScale = NaN;
    }
    for (const NODE_DEF of NODE_LIST) {
      const BUTTON = this.#nodeButtons.get(NODE_DEF.id);
      const POSITION = this.#layout.positions.get(NODE_DEF.id);
      BUTTON.style.left = `${POSITION.x}px`;
      BUTTON.style.top = `${POSITION.y}px`;
      this.#world.append(BUTTON);
      if (this.#explorer) {
        continue;
      }
      for (const PARENT of NODE_DEF.requires) {
        const FROM = this.#layout.positions.get(PARENT);
        if (!FROM) {
          continue;
        }
        const PATH = this.#doc.createElementNS(this.#svgNs, "path");
        PATH.setAttribute("class", "tt-edge");
        PATH.dataset.from = PARENT;
        PATH.dataset.to = NODE_DEF.id;
        PATH.setAttribute("d", this.#routeEdge(PARENT, NODE_DEF.id));
        this.#edges.append(PATH);
      }
    }
    for (const [NAME, BUTTON] of this.#tabButtons) {
      BUTTON.setAttribute("aria-selected", String(NAME === this.#branch));
    }
    this.#refresh();
    if (keepFit) {
      this.#fit();
    } else {
      this.#resetView(false, true);
    }
  }
  #renderDetail() {
    const NODE_DEF = this.#byId.get(this.#selected);
    const { state: STATE, check: CHECK } = this.#stateOf(NODE_DEF);
    const LEVEL_NOW = this.#levelOf(NODE_DEF.id);
    if (this.#builtDetail !== NODE_DEF.id) {
      this.#builtDetail = NODE_DEF.id;
      this.#title.textContent = this.#text.name(NODE_DEF);
      if (this.#explorer) {
        this.#detail.setAttribute("aria-label", this.#title.textContent);
        this.#detailIcon.replaceChildren(EXPLORER_ICON(this.#doc, this.#explorer, NODE_DEF));
      }
      this.#body.replaceChildren();
      this.#options.renderDetail(NODE_DEF, this.#body);
      this.#reqs.replaceChildren();
      for (const ID of NODE_DEF.requires) {
        const CHIP = this.#el("button", "tt-req", this.#reqs);
        CHIP.type = "button";
        CHIP.dataset.id = ID;
        CHIP.onclick = (event) => {
          if (this.#explorer) {
            this.#locate(ID, { opener: this.#nodeButtons.get(NODE_DEF.id), keyboard: event.detail === 0 });
          } else {
            this.#select(ID, { reveal: true });
          }
        };
      }
    }
    for (const CHIP of this.#reqs.children) {
      const REQUIRED = this.#byId.get(CHIP.dataset.id);
      const MET = this.#levelOf(REQUIRED.id) > 0;
      CHIP.dataset.met = String(MET);
      CHIP.textContent = this.#text.prerequisite(REQUIRED, MET);
    }
    this.#level.textContent = this.#explorer ? this.#text.state(STATE, NODE_DEF, LEVEL_NOW) : this.#text.level(NODE_DEF, LEVEL_NOW);
    this.#reason.textContent = this.#text.reason(STATE, NODE_DEF, CHECK);
    this.#buy.textContent = this.#text.buy(STATE, NODE_DEF, CHECK);
    if (this.#explorer) {
      this.#detail.dataset.state = STATE;
      const NOW_LOCKED = STATE !== "available";
      if (NOW_LOCKED && this.#doc.activeElement === this.#buy) {
        this.#close.focus({ preventScroll: true });
      }
      this.#buy.hidden = NOW_LOCKED;
    }
    this.#buy.disabled = STATE !== "available";
  }
  #refresh = () => {
    if (this.#disposed) {
      return;
    }
    const STATES_NOW = [];
    for (const NODE_DEF of this.#nodes) {
      const BUTTON = this.#nodeButtons.get(NODE_DEF.id);
      const { state: STATE, check: CHECK } = this.#stateOf(NODE_DEF);
      if (this.#explorer) {
        STATES_NOW.push([NODE_DEF, STATE, CHECK]);
      }
      const LEVEL_NOW = this.#levelOf(NODE_DEF.id);
      const LABEL = this.#text.state(STATE, NODE_DEF, LEVEL_NOW);
      BUTTON.dataset.state = STATE;
      BUTTON.setAttribute("aria-pressed", String(NODE_DEF.id === this.#selected));
      BUTTON.setAttribute("aria-label", `${this.#text.name(NODE_DEF)}, ${LABEL}`);
      BUTTON.querySelector(".tt-badge").textContent = this.#explorer ? { owned: "✓", available: "•", locked: "–", waiting: "" }[STATE] : LABEL;
    }
    if (this.#explorerUi) {
      this.#explorerUi.refresh(STATES_NOW, this.#selected);
      this.#updateExplorerEdges();
    } else {
      for (const PATH of this.#edges.children) {
        PATH.dataset.met = String(this.#levelOf(PATH.dataset.from) > 0);
      }
    }
    this.#renderDetail();
    this.#trackPopup();
  };
  #writeSelection(id) {
    const ROUTE = this.#navigation.snapshot();
    if (ROUTE.screen !== this.#screen || ROUTE.item !== id) {
      this.#navigation.replace({ ...ROUTE, screen: this.#screen, item: id });
    }
  }
  #select(id, { write = true, reveal: shouldReveal = false } = {}) {
    const NODE_DEF = this.#byId.get(id);
    if (!NODE_DEF) {
      TechTreeRules.fail(`unknown node ${id}`);
    }
    this.#selected = id;
    if (!this.#fitInitial && this.#viewMode !== "fit") {
      this.#viewMode = "manual";
    }
    if (!this.#explorer && NODE_DEF.branch !== this.#branch) {
      this.#buildBranch(NODE_DEF.branch);
    } else {
      this.#refresh();
      if (!this.#explorer && this.#viewMode === "fit") {
        this.#fit();
      }
    }
    if (!this.#explorer && this.#viewMode !== "fit" && (shouldReveal || NODE_DEF.branch === this.#branch)) {
      this.#reveal(id, true);
    }
    if (write) {
      this.#writeSelection(id);
    }
  }
  #locate = (id, { write = true, opener = null, keyboard = false, cue = true } = {}) => {
    if (this.#disposed) {
      return;
    }
    if (!this.#explorer) {
      this.#select(id, { write, reveal: true });
      return;
    }
    this.#select(id, { write: false });
    this.#detailOpener = opener ?? this.#nodeButtons.get(id);
    this.#focusDetail = keyboard;
    this.#detail.style.visibility = "hidden";
    this.#detail.hidden = false;
    this.#detailPointer.hidden = true;
    this.#view.dataset.view = "manual";
    this.#reveal(id, true, true);
    if (write) {
      this.#writeSelection(id);
    }
    if (cue) {
      this.#playCue("focus", id);
    }
  };
  #mid() {
    const [A, B] = [...this.#pointers.values()];
    return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gap: Math.hypot(A.x - B.x, A.y - B.y) };
  }
  #local(event) {
    const BOX = this.#view.getBoundingClientRect();
    return { x: event.clientX - BOX.left, y: event.clientY - BOX.top };
  }
  #release = (event) => {
    if (!this.#pointers.delete(event.pointerId)) {
      return;
    }
    if (this.#pointers.size === 1) {
      const [REST] = this.#pointers.values();
      this.#origin = { ...REST, tx: this.#tx, ty: this.#ty };
      this.#pinch = null;
    }
    if (this.#pointers.size === 0) {
      if (this.#dragging) {
        this.#suppressClick = true;
        this.#win.setTimeout(() => this.#suppressClick = false, 50);
      }
      this.#dragging = false;
      this.#pinch = null;
    }
  };
  #closeOnEscape = (event) => {
    if (event.key === "Escape" && !this.#detail.hidden) {
      event.preventDefault();
      event.stopPropagation();
      this.#closePopup(true);
    }
  };
  #sizeLayout() {
    const WIDTH = this.#root.clientWidth;
    this.#root.dataset.layout = WIDTH >= 720 ? "wide" : "narrow";
    const VW = this.#view.clientWidth;
    const VH = this.#view.clientHeight;
    if ((this.#fitInitial || this.#viewMode === "fit") && (VW === 0 || VH === 0)) {
      return;
    }
    const KEY = `${WIDTH}x${VW}x${VH}`;
    if (KEY === this.#sizeKey) {
      return;
    }
    this.#sizeKey = KEY;
    const WANT = VW > VH * 1.2 ? "right" : "down";
    if (!this.#fixedLayout && WANT !== this.#orientation) {
      this.#orientation = WANT;
      this.#buildBranch(this.#branch, this.#viewMode === "fit");
    } else if (this.#viewMode === "fit") {
      if (this.#fixedLayout && !this.#detail.hidden) {
        this.#minScale = this.#fitScale(VW, VH);
        this.#reveal(this.#selected, false, true);
      } else {
        this.#fit();
      }
    } else if (this.#viewMode === "root") {
      this.#resetView(false, true);
    } else {
      this.#minScale = this.#fitScale(VW, VH);
      this.#scale = Math.min(MAX_SCALE, Math.max(this.#minScale, this.#scale));
      this.#applyView();
    }
  }
  #stateOfAction = (id) => {
    if (!this.#byId.has(id)) {
      TechTreeRules.fail(`unknown node ${id}`);
    }
    return this.#stateOf(this.#byId.get(id)).state;
  };
  #selectAction = (id) => this.#locate(id);
  #dispose = () => {
    this.#disposed = true;
    this.#unsubscribe();
    this.#observer.disconnect();
    this.#win.clearTimeout(this.#movingTimer);
    this.#win.cancelAnimationFrame(this.#detailFrame);
    this.#clearCue();
    if (this.#explorer) {
      this.#root.removeEventListener("keydown", this.#closeOnEscape);
      this.#root.style.removeProperty("--tt-node-size");
      delete this.#root.dataset.explorer;
    }
    this.#root.replaceChildren();
    this.#root.classList.remove("bloom-tech");
    delete this.#root.dataset.layout;
  };
};
export {
  STATES as TECH_STATES,
  createTechTree
};
