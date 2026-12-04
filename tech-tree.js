// modules/tech-tree/explorer-ui.js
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
function element(doc, tag, className, parent) {
  const EL = doc.createElement(tag);
  EL.className = className;
  parent?.append(EL);
  return EL;
}
function explorerIcon(doc, explorer, node) {
  const ICON = element(doc, "span", "tt-icon");
  ICON.setAttribute("aria-hidden", "true");
  ICON.append(explorer.renderIcon(node));
  return ICON;
}
function createExplorerUI({ map, text, explorer, onLocate, onFit }) {
  const DOC = map.ownerDocument;
  const WIN = DOC.defaultView;
  const READY = element(DOC, "div", "tt-ready");
  map.before(READY);
  const TITLE = element(DOC, "span", "tt-ready-title", READY);
  const LIST = element(DOC, "div", "tt-ready-list", READY);
  const EMPTY = element(DOC, "span", "tt-ready-empty", LIST);
  EMPTY.textContent = text.readyEmpty?.() ?? "No research available";
  const FIT = element(DOC, "button", "tt-fit", map);
  FIT.type = "button";
  FIT.textContent = text.fit?.() ?? "Fit all";
  FIT.hidden = true;
  FIT.onclick = onFit;
  const MINI = element(DOC, "button", "tt-minimap", map);
  MINI.type = "button";
  MINI.setAttribute("aria-label", text.miniMap?.() ?? FIT.textContent);
  MINI.hidden = true;
  MINI.onclick = onFit;
  const SVG = DOC.createElementNS(SVG_NS, "svg");
  SVG.setAttribute("aria-hidden", "true");
  MINI.append(SVG);
  const CAMERA = DOC.createElementNS(SVG_NS, "rect");
  CAMERA.classList.add("tt-mini-camera");
  const BUTTONS = /* @__PURE__ */ new Map();
  const MINI_NODES = /* @__PURE__ */ new Map();
  function configure(layout, size) {
    SVG.setAttribute("viewBox", ["0", "0", layout.width, layout.height].join(" "));
    MINI_NODES.clear();
    SVG.replaceChildren();
    for (const [ID, POSITION] of layout.positions) {
      const MARK = DOC.createElementNS(SVG_NS, "rect");
      MARK.classList.add("tt-mini-node");
      MARK.setAttribute("x", POSITION.x);
      MARK.setAttribute("y", POSITION.y);
      MARK.setAttribute("width", size);
      MARK.setAttribute("height", size);
      MARK.setAttribute("rx", 5);
      SVG.append(MARK);
      MINI_NODES.set(ID, MARK);
    }
    SVG.append(CAMERA);
  }
  function applyView({ overview, scale, tx, ty, width, height }) {
    FIT.hidden = overview || !explorer.showFitOnMobile && (map.clientWidth <= 600 || WIN.matchMedia("(pointer: coarse)").matches);
    MINI.hidden = overview;
    if (!overview) {
      CAMERA.setAttribute("x", -tx / scale);
      CAMERA.setAttribute("y", -ty / scale);
      CAMERA.setAttribute("width", width / scale);
      CAMERA.setAttribute("height", height / scale);
    }
  }
  function refresh(states, selected) {
    let count = 0;
    let next = LIST.firstElementChild;
    for (const [NODE2, STATE, CHECK] of states) {
      const MARK = MINI_NODES.get(NODE2.id);
      if (MARK) {
        MARK.dataset.state = STATE;
        MARK.dataset.selected = String(NODE2.id === selected);
      }
      let button = BUTTONS.get(NODE2.id);
      if (STATE !== "available") {
        if (button) {
          if (button === next) {
            next = button.nextElementSibling;
          }
          button.remove();
          BUTTONS.delete(NODE2.id);
        }
        continue;
      }
      count += 1;
      if (!button) {
        button = element(DOC, "button", "tt-ready-item");
        button.type = "button";
        button.dataset.id = NODE2.id;
        button.append(explorerIcon(DOC, explorer, NODE2));
        const COPY = element(DOC, "span", "tt-ready-copy", button);
        element(DOC, "span", "tt-ready-name", COPY).textContent = text.shortName?.(NODE2) ?? text.name(NODE2);
        element(DOC, "span", "tt-ready-cost", COPY);
        button.onclick = (event) => onLocate(NODE2.id, button, event.detail === 0);
        BUTTONS.set(NODE2.id, button);
      }
      const COST = text.cost?.(NODE2, CHECK) ?? "";
      const COST_EL = button.querySelector(".tt-ready-cost");
      if (COST_EL.textContent !== COST) {
        COST_EL.textContent = COST;
      }
      COST_EL.hidden = !COST;
      button.setAttribute("aria-label", [text.name(NODE2), COST].filter(Boolean).join(" · "));
      button.setAttribute("aria-pressed", String(NODE2.id === selected));
      if (button !== next) {
        LIST.insertBefore(button, next);
      } else {
        next = button.nextElementSibling;
      }
    }
    EMPTY.hidden = count > 0;
    TITLE.textContent = text.ready?.(count) ?? "Available research " + count;
  }
  return {
    configure,
    applyView,
    refresh,
    obstacles: () => [FIT, MINI].filter((button) => !button.hidden)
  };
}
function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}
function positionExplorerDetail(detail, pointer, map, anchor, otherNodes, controls) {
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
    const HUD = CHROME.reduce((sum, obstacle) => sum + overlap(candidate, obstacle), 0);
    return HUD * 100 + otherNodes.reduce((sum, part) => sum + overlap(candidate, part) * part.weight, 0) + (H - candidate.h) * W * 1.2 - (candidate.side === detail.dataset.side ? 180 : 0);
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

// modules/tech-tree/spaced-edges.js
var SIDES = ["right", "bottom", "left", "top"];
var DIRECTIONS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1]
];
var MAX_GRID_CELLS = 15e5;
var RETRIES = 12;
function fail(message) {
  throw new Error("tech-tree spaced edges: " + message);
}
function magnitude(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
}
function outward(point, side, length) {
  const [DX, DY] = DIRECTIONS[side];
  return [point[0] + DX * length, point[1] + DY * length];
}
function automaticSides(start, end) {
  if (end.x > start.x) {
    return [0, 2];
  }
  if (end.y > start.y) {
    return [1, 3];
  }
  return end.x < start.x ? [2, 0] : [3, 1];
}
function endpoints(edges, positions, size, spacing, cornerMargin) {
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
          fail("too many " + SIDES[side] + " ports on node " + ID + " for the requested clearance");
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
function addOwner(values, index, owner) {
  const OLD = values[index];
  if (OLD !== owner) {
    values[index] = OLD === 0 ? owner : -1;
  }
}
function otherOwner(values, index, owner) {
  return values[index] !== 0 && values[index] !== owner;
}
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
function simplify(points) {
  return points.filter(
    (p, i) => i === 0 || i === points.length - 1 || !(points[i - 1][0] === p[0] && p[0] === points[i + 1][0] || points[i - 1][1] === p[1] && p[1] === points[i + 1][1])
  );
}
function segmentRecords(points) {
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
function cleanGeometry(routes, spacing, boxes, step) {
  const SEGMENTS = routes.map(({ points }) => segmentRecords(points));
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
function makeGrid(columns, rows, boxes, step) {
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
function attemptRoutes(edges, ends, order, grid) {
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
    addOwner(PHYSICAL, axisCell(x, y, axis), owner);
    for (let offset = -MIN_SPACE + 1; offset < MIN_SPACE; offset += 1) {
      for (let along = -ALONG_PAD; along <= ALONG_PAD; along += 1) {
        const XX = x + (axis === 0 ? along : offset);
        const YY = y + (axis === 0 ? offset : along);
        if (XX >= 0 && XX < COLUMNS && YY >= 0 && YY < ROWS) {
          addOwner(CLAIMED, axisCell(XX, YY, axis), owner);
        }
      }
    }
  }
  function corner(x, y, owner) {
    for (let xx = Math.max(0, x - CORNER_RADIUS); xx <= Math.min(COLUMNS - 1, x + CORNER_RADIUS); xx += 1) {
      for (let yy = Math.max(0, y - CORNER_RADIUS); yy <= Math.min(ROWS - 1, y + CORNER_RADIUS); yy += 1) {
        addOwner(CORNERS, xx * ROWS + yy, owner);
      }
    }
  }
  ends.forEach((pair, index) => {
    for (const { point: POINT, side: SIDE } of pair) {
      for (let n = 0; n <= LEAD; n += 1) {
        const [X, Y] = outward(POINT, SIDE, n);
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
    const START = outward(FROM.point, FROM.side, LEAD);
    const END = outward(TO.point, TO.side, LEAD);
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
    PENDING.push(HEAD, 0, magnitude(START, END) * STEP);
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
      if (X === END[0] && Y === END[1] && (AXIS === END_AXIS || !otherOwner(PHYSICAL, axisCell(X, Y, END_AXIS), OWNER))) {
        hit = STATE;
        break;
      }
      for (let side = 0; side < SIDES.length; side += 1) {
        const AX = side % 2;
        const [DX, DY] = DIRECTIONS[side];
        const XX = X + DX;
        const YY = Y + DY;
        const NEXT_CELL = XX * ROWS + YY;
        if (!OPEN[NEXT_CELL] || otherOwner(CORNERS, NEXT_CELL, OWNER)) {
          continue;
        }
        const NEXT = NEXT_CELL * 2 + AX;
        if (otherOwner(CLAIMED, CELL * 2 + AX, OWNER) || otherOwner(CLAIMED, NEXT, OWNER)) {
          continue;
        }
        const TURNS = AXIS !== AX;
        if (TURNS && otherOwner(PHYSICAL, CELL * 2 + AX, OWNER)) {
          continue;
        }
        const CROSSES = otherOwner(PHYSICAL, NEXT_CELL * 2 + 1 - AX, OWNER);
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
    const POINTS = simplify([FROM.point, ...PATH.reverse(), TO.point]);
    for (const SEGMENT of segmentRecords(POINTS)) {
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
function inputEdges(edges, ports, positions) {
  const CHOICES = /* @__PURE__ */ new Map();
  for (const { from: FROM, to: TO, fromSide: FROM_SIDE, toSide: TO_SIDE } of ports) {
    const SIDES_FOR_EDGE = [SIDES.indexOf(FROM_SIDE), SIDES.indexOf(TO_SIDE)];
    const KEY = JSON.stringify([FROM, TO]);
    if (SIDES_FOR_EDGE.includes(-1) || CHOICES.has(KEY)) {
      fail("invalid or repeated port override for " + FROM + " → " + TO);
    }
    CHOICES.set(KEY, SIDES_FOR_EDGE);
  }
  const USED = /* @__PURE__ */ new Set();
  const RESULT = edges.map(({ from, to }) => {
    const START = positions.get(from);
    const END = positions.get(to);
    const KEY = JSON.stringify([from, to]);
    if (!START || !END || from === to || USED.has(KEY)) {
      fail("invalid or repeated edge " + from + " → " + to);
    }
    USED.add(KEY);
    const CHOICE = CHOICES.get(KEY);
    CHOICES.delete(KEY);
    return { from, to, sides: CHOICE ?? automaticSides(START, END) };
  });
  if (CHOICES.size !== 0) {
    fail("port override names an edge not present in the layout");
  }
  return RESULT;
}
function planSpacedEdges({ width, height, nodeSize, positions, edges, ports = [], minSpacing = 14 }) {
  const ENTRIES = positions instanceof Map ? [...positions] : Object.entries(positions);
  const VALUES = [width, height, nodeSize, ...ENTRIES.flatMap(([, p]) => [p.x, p.y])];
  if (VALUES.some((value) => !Number.isSafeInteger(value) || value < 0) || nodeSize < 16 || width <= nodeSize || height <= nodeSize || !Number.isSafeInteger(minSpacing) || minSpacing <= 0) {
    fail("expected positive integer layout dimensions, node size ≥ 16, integer positions and clearance");
  }
  if (ENTRIES.some(([, point]) => point.x + nodeSize > width || point.y + nodeSize > height)) {
    fail("node outside the layout");
  }
  const STEP = VALUES.every((value) => value % 2 === 0) ? 2 : 1;
  const SIZE = nodeSize / STEP;
  const COLUMNS = width / STEP + 1;
  const ROWS = height / STEP + 1;
  if (ROWS * COLUMNS > MAX_GRID_CELLS) {
    fail("routing grid too large");
  }
  const PLACES = new Map(ENTRIES.map(([id, p]) => [id, { x: p.x / STEP, y: p.y / STEP }]));
  const INPUT = inputEdges(edges, ports, PLACES);
  const ENDS = endpoints(INPUT, PLACES, SIZE, Math.ceil(minSpacing / STEP), Math.ceil(8 / STEP));
  const ORDER = INPUT.map((_, index) => index);
  const DISTANCE = ORDER.map((i) => magnitude(ENDS[i][0].point, ENDS[i][1].point));
  const LOCAL_FIRST = [...ORDER].sort((a, b) => DISTANCE[a] - DISTANCE[b]);
  const LONG_FIRST = [...ORDER].sort((a, b) => DISTANCE[b] - DISTANCE[a]);
  const BOXES = [...PLACES].map(([id, p]) => ({ id, ...p, size: SIZE }));
  const OPEN = makeGrid(COLUMNS, ROWS, BOXES, STEP);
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
    const ROUTES_ON_GRID = attemptRoutes(INPUT, ENDS, NEXT_ORDER, GRID);
    if (!ROUTES_ON_GRID) {
      continue;
    }
    const CROSSES = cleanGeometry(ROUTES_ON_GRID, minSpacing, BOXES, STEP);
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
  fail("routes cannot maintain clearance; increase the space around nodes or change edge port sides");
}
function gapsFor(plan, scale, selected) {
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
function visibleSpans(points, gaps) {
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
function samePoint(a, b) {
  return a[0] === b[0] && a[1] === b[1];
}
function drawArrow(spans, destination, scale, active, selectedTarget) {
  const IDEAL_LENGTH = (active ? 5 : 4) / scale;
  const TIP_GAP = 0.6 / scale;
  const START_GAP = 0.35 / scale;
  const MIN_HEAD = 1.65 / scale;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const SPAN = spans[i];
    const AT_NODE = samePoint(SPAN.to, destination);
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
    if (!AFTER || !samePoint(SPAN.to, AFTER.from)) {
      const OVERLAP = 0.15 / scale;
      SPAN.to = [BASE_X + DX * OVERLAP, BASE_Y + DY * OVERLAP];
    }
    return "M" + X + " " + Y + "L" + (BASE_X - DY * HALF_WIDTH) + " " + (BASE_Y + DX * HALF_WIDTH) + "L" + (BASE_X + DY * HALF_WIDTH) + " " + (BASE_Y - DX * HALF_WIDTH) + "Z";
  }
  return "";
}
function drawShaft(spans) {
  let path = "";
  let previous = null;
  for (const { from: FROM, to: TO } of spans) {
    if (!previous || !samePoint(previous, FROM)) {
      path += "M" + FROM.join(" ");
    }
    path += "L" + TO.join(" ");
    previous = TO;
  }
  return path;
}
function edgeGraphics(plan, { scale = 1, selected } = {}) {
  if (!Number.isFinite(scale) || scale <= 0) {
    fail("expected positive edge display scale");
  }
  const GAPS = gapsFor(plan, scale, selected);
  return plan.routes.map(({ from, to, points }, index) => {
    const SPANS = visibleSpans(points, GAPS.get(index) ?? []);
    const ACTIVE = from === selected || to === selected;
    const ARROW = drawArrow(SPANS, points.at(-1), scale, ACTIVE, to === selected);
    return { path: drawShaft(SPANS), arrow: ARROW, active: ACTIVE };
  });
}

// modules/tech-tree/index.js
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
function fail2(message) {
  throw new Error(`tech-tree: ${message}`);
}
function readExplorerLayout(explorer, nodes) {
  const CONFIG = explorer?.layout;
  if (!CONFIG || typeof explorer.renderIcon !== "function") {
    fail2("explorer requires layout and renderIcon");
  }
  const { width: WIDTH, height: HEIGHT, nodeSize: SIZE } = CONFIG;
  if (![WIDTH, HEIGHT, SIZE].every((value) => Number.isFinite(value) && value > 0) || !CONFIG.positions) {
    fail2("explorer layout requires width, height, nodeSize and positions");
  }
  const POSITIONS = /* @__PURE__ */ new Map();
  for (const NODE_DEF of nodes) {
    const POSITION = CONFIG.positions[NODE_DEF.id];
    if (!POSITION || !Number.isFinite(POSITION.x) || !Number.isFinite(POSITION.y) || POSITION.x < 0 || POSITION.y < 0 || POSITION.x + SIZE > WIDTH || POSITION.y + SIZE > HEIGHT) {
      fail2("explorer layout has invalid position for " + NODE_DEF.id);
    }
    POSITIONS.set(NODE_DEF.id, { x: POSITION.x, y: POSITION.y });
  }
  const EDGES = nodes.flatMap((node) => node.requires.map((from) => ({ from, to: node.id })));
  const PLAN = planSpacedEdges({ ...CONFIG, positions: POSITIONS, edges: EDGES });
  return { ...CONFIG, positions: POSITIONS, plan: PLAN };
}
function readOptions(options) {
  if (options === null || typeof options !== "object") {
    fail2("options object is required");
  }
  if (!options.root || typeof options.root.appendChild !== "function") {
    fail2("root must be an element");
  }
  if (typeof options.screen !== "string" || options.screen === "") {
    fail2("screen must be a non-empty string");
  }
  if (options.initialView !== void 0 && options.initialView !== "root" && options.initialView !== "fit") {
    fail2("initialView must be root or fit");
  }
  if (options.rootPosition !== void 0 && options.rootPosition !== "auto" && !Object.hasOwn(ROOT_POSITIONS, options.rootPosition)) {
    fail2("rootPosition must be auto, center, top, bottom, left, right or a corner");
  }
  const NAV = options.navigation;
  if (!NAV || ["snapshot", "replace", "subscribe"].some((name) => typeof NAV[name] !== "function")) {
    fail2("navigation must provide snapshot, replace and subscribe");
  }
  for (const KEY of ["level", "canBuy", "onBuy", "renderNode", "renderDetail"]) {
    if (typeof options[KEY] !== "function") {
      fail2(`${KEY} must be a function`);
    }
  }
  for (const KEY of TEXT_KEYS) {
    if (typeof options.text?.[KEY] !== "function") {
      fail2(`text.${KEY} must be a function`);
    }
  }
  if (!Array.isArray(options.nodes) || options.nodes.length === 0) {
    fail2("nodes must be a non-empty array");
  }
  const BY_ID = /* @__PURE__ */ new Map();
  for (const NODE_DEF of options.nodes) {
    if (typeof NODE_DEF?.id !== "string" || NODE_DEF.id === "" || BY_ID.has(NODE_DEF.id)) {
      fail2(`node id must be a unique non-empty string: ${NODE_DEF?.id}`);
    }
    if (typeof NODE_DEF.branch !== "string" || NODE_DEF.branch === "") {
      fail2(`node ${NODE_DEF.id} needs a branch`);
    }
    if (!Number.isSafeInteger(NODE_DEF.max) || NODE_DEF.max < 1) {
      fail2(`node ${NODE_DEF.id} max must be a positive integer`);
    }
    if (!Array.isArray(NODE_DEF.requires)) {
      fail2(`node ${NODE_DEF.id} requires must be an array (empty for none)`);
    }
    BY_ID.set(NODE_DEF.id, NODE_DEF);
  }
  for (const NODE_DEF of options.nodes) {
    for (const ID of NODE_DEF.requires) {
      if (!BY_ID.has(ID) || ID === NODE_DEF.id) {
        fail2(`node ${NODE_DEF.id} requires unknown node ${ID}`);
      }
    }
  }
  const VISIT = /* @__PURE__ */ new Map();
  const WALK = (id, trail) => {
    if (VISIT.get(id) === "done") {
      return;
    }
    if (VISIT.get(id) === "open") {
      fail2(`requires form a cycle: ${[...trail, id].join(" -> ")}`);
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
function layoutBranch(nodes, orientation) {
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
      POSITIONS.set(node.id, orientation === "down" ? { x: CROSS_AT, y: MAIN_AT } : { x: MAIN_AT, y: CROSS_AT });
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
function createTechTree(options) {
  const BY_ID = readOptions(options);
  const { root: ROOT, screen: SCREEN, navigation: NAVIGATION, nodes: NODES, text: TEXT } = options;
  const EXPLORER = options.explorer;
  const FIXED_LAYOUT = EXPLORER === void 0 ? null : readExplorerLayout(EXPLORER, NODES);
  const NODE_SIZE = FIXED_LAYOUT?.nodeSize ?? NODE;
  const FIT_INITIAL = options.initialView === "fit" || !!EXPLORER;
  const DOC = ROOT.ownerDocument;
  const WIN = DOC.defaultView;
  if (!DOC.getElementById(STYLE_ID)) {
    const STYLE_EL = DOC.createElement("style");
    STYLE_EL.id = STYLE_ID;
    STYLE_EL.textContent = STYLE + EXPLORER_STYLE;
    DOC.head.append(STYLE_EL);
  }
  const BRANCHES = [...new Set(NODES.map((node) => node.branch))];
  const EL = (tag, className, parent) => {
    const ELEMENT = DOC.createElement(tag);
    ELEMENT.className = className;
    parent?.append(ELEMENT);
    return ELEMENT;
  };
  ROOT.replaceChildren();
  ROOT.classList.add("bloom-tech");
  if (EXPLORER) {
    ROOT.dataset.explorer = "";
    ROOT.style.setProperty("--tt-node-size", NODE_SIZE + "px");
  }
  const MAIN = EL("div", "tt-main", ROOT);
  const MAP = EXPLORER ? EL("div", "tt-explorer-map", MAIN) : MAIN;
  const VIEW = EL("div", "tt-view", MAP);
  VIEW.setAttribute("role", "group");
  VIEW.tabIndex = 0;
  VIEW.dataset.pan = "on";
  const WORLD = EL("div", "tt-world", VIEW);
  const SVG_NS2 = "http://www.w3.org/2000/svg";
  const EDGES = DOC.createElementNS(SVG_NS2, "svg");
  EDGES.setAttribute("class", "tt-edges");
  EDGES.setAttribute("aria-hidden", "true");
  WORLD.append(EDGES);
  const TABS = EL("div", "tt-tabs", MAIN);
  TABS.setAttribute("role", "tablist");
  const DETAIL = EL("section", "tt-detail", MAP);
  const DETAIL_POINTER = EXPLORER ? EL("span", "tt-detail-pointer", MAP) : null;
  const HEAD = EL("div", "tt-head", DETAIL);
  const DETAIL_ICON = EXPLORER ? EL("div", "tt-detail-icon", HEAD) : null;
  const HEADING = EXPLORER ? EL("div", "tt-detail-heading", HEAD) : HEAD;
  const TITLE = EL("span", "tt-title", HEADING);
  const LEVEL = EL("span", "tt-level", HEADING);
  const CLOSE = EXPLORER ? EL("button", "tt-close-detail", HEAD) : null;
  const BODY = EL("div", "tt-body", DETAIL);
  const REQS = EL("div", "tt-reqs", DETAIL);
  const REASON = EL("div", "tt-reason", DETAIL);
  const BUY = EL("button", "tt-buy", DETAIL);
  BUY.type = "button";
  const EXPLORER_UI = EXPLORER ? createExplorerUI({
    map: MAP,
    text: TEXT,
    explorer: EXPLORER,
    onLocate: (id, button, keyboard) => locate(id, { opener: button, keyboard }),
    onFit: fit
  }) : null;
  if (CLOSE) {
    CLOSE.type = "button";
    CLOSE.textContent = "×";
    CLOSE.setAttribute("aria-label", TEXT.closeDetail?.() ?? "Close details");
    CLOSE.onclick = () => closePopup(true);
    DETAIL.hidden = true;
    DETAIL_POINTER.hidden = true;
    DETAIL_POINTER.setAttribute("aria-hidden", "true");
  }
  TABS.hidden = !!EXPLORER || BRANCHES.length === 1;
  const TAB_BUTTONS = /* @__PURE__ */ new Map();
  for (const BRANCH of BRANCHES) {
    const BUTTON = EL("button", "tt-tab", TABS);
    BUTTON.type = "button";
    BUTTON.setAttribute("role", "tab");
    BUTTON.textContent = TEXT.branch(BRANCH);
    BUTTON.onclick = () => select(NODES.find((node) => node.branch === BRANCH).id);
    TAB_BUTTONS.set(BRANCH, BUTTON);
  }
  VIEW.setAttribute("aria-label", TEXT.map());
  const NODE_BUTTONS = /* @__PURE__ */ new Map();
  for (const NODE_DEF of NODES) {
    const BUTTON = EL("button", "tt-node");
    BUTTON.type = "button";
    BUTTON.dataset.id = NODE_DEF.id;
    options.renderNode(NODE_DEF, BUTTON);
    if (EXPLORER) {
      BUTTON.prepend(explorerIcon(DOC, EXPLORER, NODE_DEF));
    }
    EL("small", "tt-badge", BUTTON);
    BUTTON.onclick = (event) => {
      if (EXPLORER) {
        locate(NODE_DEF.id, { opener: BUTTON, keyboard: event.detail === 0 });
      } else {
        select(NODE_DEF.id, { reveal: true });
      }
    };
    NODE_BUTTONS.set(NODE_DEF.id, BUTTON);
  }
  let selected = null;
  let branch = BRANCHES[0];
  let layout = null;
  let orientation = "down";
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let minScale = 1;
  let movingTimer = 0;
  let suppressClick = false;
  let sizeKey = "";
  let viewMode = FIT_INITIAL ? "fit" : "root";
  let disposed = false;
  let builtDetail = null;
  let detailOpener = null;
  let detailFrame = 0;
  let focusDetail = false;
  let cueTimer = 0;
  let activeCue = [];
  let edgeDrawScale = NaN;
  let edgeDrawSelection = null;
  const EDGE_ELEMENTS = [];
  const CONFIRMED_LEVELS = /* @__PURE__ */ new Map();
  const MOTION = WIN.matchMedia("(prefers-reduced-motion: reduce)");
  const LEVEL_OF = (id) => options.level(id);
  const STATE_OF = (node) => {
    const LEVEL_NOW = LEVEL_OF(node.id);
    if (LEVEL_NOW >= node.max) {
      return { state: "owned", check: null };
    }
    if (!node.requires.every((id) => LEVEL_OF(id) > 0)) {
      return { state: "locked", check: null };
    }
    const CHECK = options.canBuy(node);
    return { state: CHECK?.ok === true ? "available" : "waiting", check: CHECK };
  };
  function updateExplorerEdges() {
    if (!FIXED_LAYOUT || edgeDrawScale === scale && edgeDrawSelection === selected) {
      return;
    }
    edgeDrawScale = scale;
    edgeDrawSelection = selected;
    const GRAPHICS = edgeGraphics(FIXED_LAYOUT.plan, { scale, selected });
    GRAPHICS.forEach(({ path, arrow, active }, index) => {
      const { path: PATH, arrow: ARROW, pulse: PULSE } = EDGE_ELEMENTS[index];
      PATH.dataset.active = String(active);
      PATH.setAttribute("d", path);
      PULSE.setAttribute("d", path);
      ARROW.dataset.active = String(active);
      ARROW.setAttribute("d", arrow);
    });
  }
  function placePopup() {
    if (!EXPLORER_UI || DETAIL.hidden || !VIEW.clientWidth || !VIEW.clientHeight) {
      return;
    }
    const SELECTED = NODE_BUTTONS.get(selected);
    const VIEW_BOX = VIEW.getBoundingClientRect();
    const RECT = SELECTED.getBoundingClientRect();
    const ANCHOR = { x: RECT.left - VIEW_BOX.left, y: RECT.top - VIEW_BOX.top, w: RECT.width, h: RECT.height };
    const POSITION = layout.positions.get(selected);
    const CURRENT_SCALE = RECT.width / NODE_SIZE;
    const OTHER_NODES = [...layout.positions].filter(([id]) => id !== selected).map(([id, node]) => ({
      x: ANCHOR.x + (node.x - POSITION.x) * CURRENT_SCALE,
      y: ANCHOR.y + (node.y - POSITION.y) * CURRENT_SCALE,
      w: ANCHOR.w,
      h: ANCHOR.h,
      weight: BY_ID.get(selected).requires.includes(id) || BY_ID.get(id).requires.includes(selected) ? 2 : 1
    }));
    positionExplorerDetail(DETAIL, DETAIL_POINTER, MAP, ANCHOR, OTHER_NODES, EXPLORER_UI.obstacles());
    if (focusDetail && DETAIL.style.visibility !== "hidden") {
      focusDetail = false;
      CLOSE.focus({ preventScroll: true });
    }
  }
  function trackPopup() {
    WIN.cancelAnimationFrame(detailFrame);
    placePopup();
    if (!DETAIL.hidden && Object.hasOwn(WORLD.dataset, "moving")) {
      detailFrame = WIN.requestAnimationFrame(trackPopup);
    }
  }
  function closePopup(restoreFocus = false) {
    if (!EXPLORER || DETAIL.hidden) {
      return;
    }
    const OUTSIDE_FOCUS = detailOpener?.isConnected ? detailOpener : NODE_BUTTONS.get(selected);
    detailOpener = null;
    focusDetail = false;
    WIN.cancelAnimationFrame(detailFrame);
    DETAIL.hidden = true;
    DETAIL_POINTER.hidden = true;
    delete DETAIL.dataset.side;
    if (restoreFocus) {
      OUTSIDE_FOCUS.focus({ preventScroll: true });
    }
  }
  function clearCue() {
    WIN.clearTimeout(cueTimer);
    for (const ELEMENT of activeCue) {
      delete ELEMENT.dataset.cue;
    }
    activeCue = [];
  }
  function playCue(kind, id) {
    clearCue();
    EXPLORER.onCue?.(kind, BY_ID.get(id));
    if (MOTION.matches) {
      return;
    }
    activeCue = [NODE_BUTTONS.get(id)];
    for (const { path: PATH, pulse: PULSE } of EDGE_ELEMENTS) {
      if (PATH.dataset.from === id || kind === "focus" && PATH.dataset.to === id) {
        activeCue.push(PULSE);
      }
    }
    WORLD.getBoundingClientRect();
    for (const ELEMENT of activeCue) {
      ELEMENT.dataset.cue = kind;
    }
    cueTimer = WIN.setTimeout(clearCue, kind === "purchase" ? 520 : 300);
  }
  function notifyPurchase(id, level = LEVEL_OF(id)) {
    if (!EXPLORER || disposed) {
      return;
    }
    if (!BY_ID.has(id)) {
      fail2("unknown node " + id);
    }
    if (!Number.isSafeInteger(level) || level <= (CONFIRMED_LEVELS.get(id) ?? 0)) {
      return;
    }
    CONFIRMED_LEVELS.set(id, level);
    refresh();
    playCue("purchase", id);
  }
  function clampView() {
    const VW = VIEW.clientWidth;
    const VH = VIEW.clientHeight;
    const FIT = (size, content, at) => {
      const SHOWN = content * scale;
      return Math.min(size - PAD - PAD * scale, Math.max(PAD - SHOWN + PAD * scale, at));
    };
    tx = FIT(VW, layout.width, tx);
    ty = FIT(VH, layout.height, ty);
  }
  function applyView(animate = false) {
    if (viewMode !== "fit") {
      clampView();
    }
    if (animate && !MOTION.matches) {
      WORLD.dataset.moving = "";
      WIN.clearTimeout(movingTimer);
      movingTimer = WIN.setTimeout(() => delete WORLD.dataset.moving, 260);
    } else {
      delete WORLD.dataset.moving;
    }
    WORLD.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
    if (EXPLORER_UI) {
      VIEW.dataset.view = viewMode;
      WORLD.style.setProperty("--tt-region-label", Math.max(14, 11 / scale) + "px");
      EXPLORER_UI.applyView({
        overview: viewMode === "fit",
        scale,
        tx,
        ty,
        width: VIEW.clientWidth,
        height: VIEW.clientHeight
      });
      updateExplorerEdges();
      trackPopup();
    }
  }
  function zoomAt(factor, cx, cy, animate = false) {
    viewMode = "manual";
    const NEXT = Math.min(MAX_SCALE, Math.max(minScale, scale * factor));
    tx = cx - (cx - tx) * NEXT / scale;
    ty = cy - (cy - ty) * NEXT / scale;
    scale = NEXT;
    applyView(animate);
  }
  function fitScale(width, height) {
    if (EXPLORER) {
      return Math.min(1, Math.max(1, width - 16) / layout.width, Math.max(1, height - 16) / layout.height);
    }
    return Math.min(1, width / layout.width, height / layout.height);
  }
  function fit() {
    if (disposed) {
      return;
    }
    const FOCUS_VIEW = EXPLORER_UI?.obstacles().includes(DOC.activeElement);
    closePopup(DETAIL.contains(DOC.activeElement));
    if (FOCUS_VIEW) {
      VIEW.focus({ preventScroll: true });
    }
    viewMode = "fit";
    const VW = VIEW.clientWidth;
    const VH = VIEW.clientHeight;
    if (VW === 0 || VH === 0) {
      sizeKey = "";
      return;
    }
    minScale = fitScale(VW, VH);
    scale = minScale;
    tx = (VW - layout.width * scale) / 2;
    ty = (VH - layout.height * scale) / 2;
    if (EXPLORER && VW <= 600) {
      ty = Math.min(ty, 32);
    }
    applyView();
  }
  function resetView(animate = false, revealSelection = false) {
    if (FIT_INITIAL) {
      fit();
      return;
    }
    viewMode = "root";
    const VW = VIEW.clientWidth;
    const VH = VIEW.clientHeight;
    scale = Math.min(1, Math.max(VW / layout.width, TOUCH_MIN / NODE));
    minScale = fitScale(VW, VH);
    const ROOTS = [...layout.positions].filter(([id]) => layout.depth.get(id) === 0).map(([, position]) => position);
    const MIN_X = Math.min(...ROOTS.map((position) => position.x));
    const MIN_Y = Math.min(...ROOTS.map((position) => position.y));
    const WIDTH = Math.max(...ROOTS.map((position) => position.x)) + NODE - MIN_X;
    const HEIGHT = Math.max(...ROOTS.map((position) => position.y)) + NODE - MIN_Y;
    const POSITION = options.rootPosition ?? "auto";
    const [AX, AY] = ROOT_POSITIONS[POSITION === "auto" ? orientation === "down" ? "top" : "left" : POSITION];
    tx = (VW - WIDTH * scale) * AX + PAD * (1 - 2 * AX) - MIN_X * scale;
    ty = (VH - HEIGHT * scale) * AY + PAD * (1 - 2 * AY) - MIN_Y * scale;
    applyView(animate);
    if (revealSelection && selected && BY_ID.get(selected).branch === branch) {
      reveal(selected, animate);
    }
  }
  function reveal(id, animate = true, force = false) {
    const POSITION = layout.positions.get(id);
    if (!POSITION) {
      return;
    }
    const VW = VIEW.clientWidth;
    const VH = VIEW.clientHeight;
    const KEEP_OVERVIEW = FIT_INITIAL || viewMode === "fit";
    if (KEEP_OVERVIEW && (VW === 0 || VH === 0)) {
      return;
    }
    const SMALL = scale * NODE_SIZE < TOUCH_MIN;
    const LEFT = tx + POSITION.x * scale;
    const TOP = ty + POSITION.y * scale;
    const SIZE = NODE_SIZE * scale;
    if (!force && (KEEP_OVERVIEW || !SMALL) && LEFT >= 0 && TOP >= 0 && LEFT + SIZE <= VW && TOP + SIZE <= VH) {
      return;
    }
    if (KEEP_OVERVIEW) {
      viewMode = "manual";
    }
    if (SMALL) {
      scale = Math.min(MAX_SCALE, TOUCH_MIN / NODE_SIZE);
    }
    const CENTER = (extent, world, offset) => {
      const ORIGIN = extent / 2 - (offset + NODE_SIZE / 2) * scale;
      if (!EXPLORER || !force) {
        return ORIGIN;
      }
      const SHOWN = world * scale;
      return extent >= SHOWN ? (extent - SHOWN) / 2 : Math.min(8, Math.max(extent - SHOWN - 8, ORIGIN));
    };
    tx = CENTER(VW, layout.width, POSITION.x);
    ty = CENTER(VH, layout.height, POSITION.y);
    if (EXPLORER_UI && force) {
      EXPLORER_UI.applyView({ overview: false, scale, tx, ty, width: VW, height: VH });
      const LEFT2 = tx + POSITION.x * scale;
      const TOP2 = ty + POSITION.y * scale;
      const EXTENT = NODE_SIZE * scale;
      for (const CONTROL of EXPLORER_UI.obstacles()) {
        const X = CONTROL.offsetLeft;
        const Y = CONTROL.offsetTop;
        if (LEFT2 < X + CONTROL.offsetWidth && LEFT2 + EXTENT > X && TOP2 < Y + CONTROL.offsetHeight && TOP2 + EXTENT > Y) {
          ty += Y + CONTROL.offsetHeight + 6 - TOP2;
          break;
        }
      }
    }
    applyView(animate);
  }
  function routeEdge(from, to) {
    const DOWN = orientation === "down";
    const AT = (cross, main) => DOWN ? `${cross} ${main}` : `${main} ${cross}`;
    const MAIN_START = (depth) => PAD + depth * (NODE + GAP_MAIN);
    const CROSS_OF = (id) => (DOWN ? layout.positions.get(id).x : layout.positions.get(id).y) + NODE / 2;
    const FROM_DEPTH = layout.depth.get(from);
    const TO_DEPTH = layout.depth.get(to);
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
      const LANE = layout.gaps[depth].reduce(
        (best, gap) => Math.abs(gap - WANT) < Math.abs(best - WANT) ? gap : best
      );
      CURVE(LANE, MAIN_START(depth));
      currentMain = MAIN_START(depth) + NODE;
      path += ` L${AT(LANE, currentMain)}`;
    }
    CURVE(TO_CROSS, MAIN_START(TO_DEPTH));
    return path;
  }
  function buildBranch(next, keepFit = false) {
    branch = next;
    const NODE_LIST = EXPLORER ? NODES : NODES.filter((node) => node.branch === branch);
    layout = FIXED_LAYOUT ?? layoutBranch(NODE_LIST, orientation);
    WORLD.style.width = `${layout.width}px`;
    WORLD.style.height = `${layout.height}px`;
    EDGES.setAttribute("width", layout.width);
    EDGES.setAttribute("height", layout.height);
    EDGES.replaceChildren();
    EDGE_ELEMENTS.length = 0;
    WORLD.querySelectorAll(".tt-node, .tt-region").forEach((element2) => element2.remove());
    if (EXPLORER_UI) {
      for (const REGION of layout.regions ?? []) {
        const AREA = EL("div", "tt-region");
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
          EL("span", "tt-region-label", AREA).textContent = REGION.label;
        }
        WORLD.insertBefore(AREA, EDGES);
      }
      const ARROWS = DOC.createElementNS(SVG_NS2, "g");
      const PULSES = DOC.createElementNS(SVG_NS2, "g");
      for (const ROUTE of layout.plan.routes) {
        const PATH = DOC.createElementNS(SVG_NS2, "path");
        const ARROW = DOC.createElementNS(SVG_NS2, "path");
        const PULSE = DOC.createElementNS(SVG_NS2, "path");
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
        EDGES.append(PATH);
        ARROWS.append(ARROW);
        PULSES.append(PULSE);
        EDGE_ELEMENTS.push({ path: PATH, arrow: ARROW, pulse: PULSE });
      }
      EDGES.append(PULSES, ARROWS);
      EXPLORER_UI.configure(layout, NODE_SIZE);
      edgeDrawScale = NaN;
    }
    for (const NODE_DEF of NODE_LIST) {
      const BUTTON = NODE_BUTTONS.get(NODE_DEF.id);
      const POSITION = layout.positions.get(NODE_DEF.id);
      BUTTON.style.left = `${POSITION.x}px`;
      BUTTON.style.top = `${POSITION.y}px`;
      WORLD.append(BUTTON);
      if (EXPLORER) {
        continue;
      }
      for (const PARENT of NODE_DEF.requires) {
        const FROM = layout.positions.get(PARENT);
        if (!FROM) {
          continue;
        }
        const PATH = DOC.createElementNS(SVG_NS2, "path");
        PATH.setAttribute("class", "tt-edge");
        PATH.dataset.from = PARENT;
        PATH.dataset.to = NODE_DEF.id;
        PATH.setAttribute("d", routeEdge(PARENT, NODE_DEF.id));
        EDGES.append(PATH);
      }
    }
    for (const [NAME, BUTTON] of TAB_BUTTONS) {
      BUTTON.setAttribute("aria-selected", String(NAME === branch));
    }
    refresh();
    if (keepFit) {
      fit();
    } else {
      resetView(false, true);
    }
  }
  function renderDetail() {
    const NODE_DEF = BY_ID.get(selected);
    const { state: STATE, check: CHECK } = STATE_OF(NODE_DEF);
    const LEVEL_NOW = LEVEL_OF(NODE_DEF.id);
    if (builtDetail !== NODE_DEF.id) {
      builtDetail = NODE_DEF.id;
      TITLE.textContent = TEXT.name(NODE_DEF);
      if (EXPLORER) {
        DETAIL.setAttribute("aria-label", TITLE.textContent);
        DETAIL_ICON.replaceChildren(explorerIcon(DOC, EXPLORER, NODE_DEF));
      }
      BODY.replaceChildren();
      options.renderDetail(NODE_DEF, BODY);
      REQS.replaceChildren();
      for (const ID of NODE_DEF.requires) {
        const CHIP = EL("button", "tt-req", REQS);
        CHIP.type = "button";
        CHIP.dataset.id = ID;
        CHIP.onclick = (event) => {
          if (EXPLORER) {
            locate(ID, { opener: NODE_BUTTONS.get(NODE_DEF.id), keyboard: event.detail === 0 });
          } else {
            select(ID, { reveal: true });
          }
        };
      }
    }
    for (const CHIP of REQS.children) {
      const REQUIRED = BY_ID.get(CHIP.dataset.id);
      const MET = LEVEL_OF(REQUIRED.id) > 0;
      CHIP.dataset.met = String(MET);
      CHIP.textContent = TEXT.prerequisite(REQUIRED, MET);
    }
    LEVEL.textContent = EXPLORER ? TEXT.state(STATE, NODE_DEF, LEVEL_NOW) : TEXT.level(NODE_DEF, LEVEL_NOW);
    REASON.textContent = TEXT.reason(STATE, NODE_DEF, CHECK);
    BUY.textContent = TEXT.buy(STATE, NODE_DEF, CHECK);
    if (EXPLORER) {
      DETAIL.dataset.state = STATE;
      const NOW_LOCKED = STATE !== "available";
      if (NOW_LOCKED && DOC.activeElement === BUY) {
        CLOSE.focus({ preventScroll: true });
      }
      BUY.hidden = NOW_LOCKED;
    }
    BUY.disabled = STATE !== "available";
  }
  function refresh() {
    if (disposed) {
      return;
    }
    const STATES_NOW = [];
    for (const NODE_DEF of NODES) {
      const BUTTON = NODE_BUTTONS.get(NODE_DEF.id);
      const { state: STATE, check: CHECK } = STATE_OF(NODE_DEF);
      if (EXPLORER) {
        STATES_NOW.push([NODE_DEF, STATE, CHECK]);
      }
      const LEVEL_NOW = LEVEL_OF(NODE_DEF.id);
      const LABEL = TEXT.state(STATE, NODE_DEF, LEVEL_NOW);
      BUTTON.dataset.state = STATE;
      BUTTON.setAttribute("aria-pressed", String(NODE_DEF.id === selected));
      BUTTON.setAttribute("aria-label", `${TEXT.name(NODE_DEF)}, ${LABEL}`);
      BUTTON.querySelector(".tt-badge").textContent = EXPLORER ? { owned: "✓", available: "•", locked: "–", waiting: "" }[STATE] : LABEL;
    }
    if (EXPLORER_UI) {
      EXPLORER_UI.refresh(STATES_NOW, selected);
      updateExplorerEdges();
    } else {
      for (const PATH of EDGES.children) {
        PATH.dataset.met = String(LEVEL_OF(PATH.dataset.from) > 0);
      }
    }
    renderDetail();
    trackPopup();
  }
  function writeSelection(id) {
    const ROUTE = NAVIGATION.snapshot();
    if (ROUTE.screen !== SCREEN || ROUTE.item !== id) {
      NAVIGATION.replace({ ...ROUTE, screen: SCREEN, item: id });
    }
  }
  function select(id, { write = true, reveal: shouldReveal = false } = {}) {
    const NODE_DEF = BY_ID.get(id);
    if (!NODE_DEF) {
      fail2(`unknown node ${id}`);
    }
    selected = id;
    if (!FIT_INITIAL && viewMode !== "fit") {
      viewMode = "manual";
    }
    if (!EXPLORER && NODE_DEF.branch !== branch) {
      buildBranch(NODE_DEF.branch);
    } else {
      refresh();
      if (!EXPLORER && viewMode === "fit") {
        fit();
      }
    }
    if (!EXPLORER && viewMode !== "fit" && (shouldReveal || NODE_DEF.branch === branch)) {
      reveal(id, true);
    }
    if (write) {
      writeSelection(id);
    }
  }
  function locate(id, { write = true, opener = null, keyboard = false, cue = true } = {}) {
    if (disposed) {
      return;
    }
    if (!EXPLORER) {
      select(id, { write, reveal: true });
      return;
    }
    select(id, { write: false });
    detailOpener = opener ?? NODE_BUTTONS.get(id);
    focusDetail = keyboard;
    DETAIL.style.visibility = "hidden";
    DETAIL.hidden = false;
    DETAIL_POINTER.hidden = true;
    VIEW.dataset.view = "manual";
    reveal(id, true, true);
    if (write) {
      writeSelection(id);
    }
    if (cue) {
      playCue("focus", id);
    }
  }
  const POINTERS = /* @__PURE__ */ new Map();
  let dragging = false;
  let origin = null;
  let pinch = null;
  const MID = () => {
    const [A, B] = [...POINTERS.values()];
    return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gap: Math.hypot(A.x - B.x, A.y - B.y) };
  };
  const LOCAL = (event) => {
    const BOX = VIEW.getBoundingClientRect();
    return { x: event.clientX - BOX.left, y: event.clientY - BOX.top };
  };
  VIEW.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    if (!FIT_INITIAL && viewMode !== "fit") {
      viewMode = "manual";
    }
    POINTERS.set(event.pointerId, LOCAL(event));
    origin = { ...LOCAL(event), tx, ty };
    if (POINTERS.size === 2) {
      const MIDDLE = MID();
      pinch = { gap: MIDDLE.gap, scale, x: MIDDLE.x, y: MIDDLE.y };
      dragging = true;
      closePopup();
    }
  });
  VIEW.addEventListener("pointermove", (event) => {
    if (!POINTERS.has(event.pointerId)) {
      return;
    }
    POINTERS.set(event.pointerId, LOCAL(event));
    if (POINTERS.size >= 2 && pinch) {
      viewMode = "manual";
      const MIDDLE = MID();
      const NEXT = Math.min(MAX_SCALE, Math.max(minScale, pinch.scale * MIDDLE.gap / pinch.gap));
      tx = MIDDLE.x - (pinch.x - tx) * NEXT / scale;
      ty = MIDDLE.y - (pinch.y - ty) * NEXT / scale;
      scale = NEXT;
      pinch.x = MIDDLE.x;
      pinch.y = MIDDLE.y;
      pinch.scale = NEXT;
      pinch.gap = MIDDLE.gap;
      applyView();
      return;
    }
    const NOW = POINTERS.get(event.pointerId);
    if (!dragging && Math.hypot(NOW.x - origin.x, NOW.y - origin.y) > DRAG_START) {
      dragging = true;
      closePopup();
      VIEW.setPointerCapture(event.pointerId);
    }
    if (dragging) {
      viewMode = "manual";
      tx = origin.tx + NOW.x - origin.x;
      ty = origin.ty + NOW.y - origin.y;
      applyView();
    }
  });
  const RELEASE = (event) => {
    if (!POINTERS.delete(event.pointerId)) {
      return;
    }
    if (POINTERS.size === 1) {
      const [REST] = POINTERS.values();
      origin = { ...REST, tx, ty };
      pinch = null;
    }
    if (POINTERS.size === 0) {
      if (dragging) {
        suppressClick = true;
        WIN.setTimeout(() => suppressClick = false, 50);
      }
      dragging = false;
      pinch = null;
    }
  };
  VIEW.addEventListener("pointerup", RELEASE);
  VIEW.addEventListener("pointercancel", RELEASE);
  VIEW.addEventListener(
    "click",
    (event) => {
      if (suppressClick && event.target.closest(".tt-world")) {
        event.stopPropagation();
        event.preventDefault();
        suppressClick = false;
      }
    },
    true
  );
  if (EXPLORER) {
    VIEW.addEventListener("click", (event) => {
      if (!event.target.closest(".tt-node")) {
        closePopup();
      }
    });
  }
  VIEW.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      closePopup();
      const POINT = LOCAL(event);
      zoomAt(Math.exp(-event.deltaY * 15e-4), POINT.x, POINT.y);
    },
    { passive: false }
  );
  VIEW.addEventListener("keydown", (event) => {
    if (event.target !== VIEW) {
      return;
    }
    if (event.key === "+" || event.key === "=") {
      zoomAt(1.3, VIEW.clientWidth / 2, VIEW.clientHeight / 2);
    } else if (event.key === "-") {
      zoomAt(1 / 1.3, VIEW.clientWidth / 2, VIEW.clientHeight / 2);
    } else if (event.key === "Home") {
      resetView();
    } else if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
      viewMode = "manual";
      tx += event.key === "ArrowLeft" ? NODE / 2 : event.key === "ArrowRight" ? -NODE / 2 : 0;
      ty += event.key === "ArrowUp" ? NODE / 2 : event.key === "ArrowDown" ? -NODE / 2 : 0;
      applyView();
    } else {
      return;
    }
    event.preventDefault();
  });
  VIEW.addEventListener("focusin", (event) => {
    const BUTTON = event.target.closest?.(".tt-node");
    if (BUTTON) {
      if ((FIT_INITIAL || viewMode === "fit") && POINTERS.size > 0) {
        return;
      }
      reveal(BUTTON.dataset.id, true);
    }
  });
  const CLOSE_ON_ESCAPE = (event) => {
    if (event.key === "Escape" && !DETAIL.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closePopup(true);
    }
  };
  if (EXPLORER) {
    ROOT.addEventListener("keydown", CLOSE_ON_ESCAPE);
  }
  function sizeLayout() {
    const WIDTH = ROOT.clientWidth;
    ROOT.dataset.layout = WIDTH >= 720 ? "wide" : "narrow";
    const VW = VIEW.clientWidth;
    const VH = VIEW.clientHeight;
    if ((FIT_INITIAL || viewMode === "fit") && (VW === 0 || VH === 0)) {
      return;
    }
    const KEY = `${WIDTH}x${VW}x${VH}`;
    if (KEY === sizeKey) {
      return;
    }
    sizeKey = KEY;
    const WANT = VW > VH * 1.2 ? "right" : "down";
    if (!FIXED_LAYOUT && WANT !== orientation) {
      orientation = WANT;
      buildBranch(branch, viewMode === "fit");
    } else if (viewMode === "fit") {
      if (FIXED_LAYOUT && !DETAIL.hidden) {
        minScale = fitScale(VW, VH);
        reveal(selected, false, true);
      } else {
        fit();
      }
    } else if (viewMode === "root") {
      resetView(false, true);
    } else {
      minScale = fitScale(VW, VH);
      scale = Math.min(MAX_SCALE, Math.max(minScale, scale));
      applyView();
    }
  }
  const OBSERVER = new WIN.ResizeObserver(() => !disposed && layout && sizeLayout());
  OBSERVER.observe(ROOT);
  OBSERVER.observe(VIEW);
  const UNSUBSCRIBE = NAVIGATION.subscribe((route) => {
    if (route.screen !== SCREEN) {
      return;
    }
    if (EXPLORER) {
      if (BY_ID.has(route.item)) {
        if (route.item !== selected || DETAIL.hidden) {
          locate(route.item, { write: false, cue: false });
        }
      } else {
        fit();
      }
    } else if (BY_ID.has(route.item) && route.item !== selected) {
      select(route.item, { write: false, reveal: true });
    }
  });
  BUY.onclick = () => {
    const { state: STATE } = STATE_OF(BY_ID.get(selected));
    if (STATE === "available") {
      options.onBuy(selected);
    }
  };
  const START = NAVIGATION.snapshot();
  const START_ID = START.screen === SCREEN && BY_ID.has(START.item) ? START.item : null;
  selected = START_ID ?? NODES[0].id;
  ROOT.dataset.layout = ROOT.clientWidth >= 720 ? "wide" : "narrow";
  orientation = VIEW.clientWidth > VIEW.clientHeight * 1.2 ? "right" : "down";
  buildBranch(BY_ID.get(selected).branch);
  sizeKey = `${ROOT.clientWidth}x${VIEW.clientWidth}x${VIEW.clientHeight}`;
  if (EXPLORER && START_ID !== null) {
    locate(START_ID, { write: false, cue: false });
  } else if (!EXPLORER && START_ID === null && START.screen === SCREEN) {
    NAVIGATION.replace({ ...START, item: selected });
  }
  return {
    /** 레벨·포인트가 바뀐 뒤 부릅니다. 상태·문구·조건 칩을 다시 계산합니다(배치는 그대로). */
    refresh,
    /** 선택한 노드 id. */
    get selected() {
      return selected;
    },
    /** 노드의 현재 상태: owned | locked | available | waiting. */
    stateOf(id) {
      if (!BY_ID.has(id)) {
        fail2(`unknown node ${id}`);
      }
      return STATE_OF(BY_ID.get(id)).state;
    },
    select: (id) => locate(id),
    locate,
    notifyPurchase,
    /** 현재 분류의 모든 노드가 화면에 들어오도록 맞춥니다. */
    fit,
    dispose() {
      disposed = true;
      UNSUBSCRIBE();
      OBSERVER.disconnect();
      WIN.clearTimeout(movingTimer);
      WIN.cancelAnimationFrame(detailFrame);
      clearCue();
      if (EXPLORER) {
        ROOT.removeEventListener("keydown", CLOSE_ON_ESCAPE);
        ROOT.style.removeProperty("--tt-node-size");
        delete ROOT.dataset.explorer;
      }
      ROOT.replaceChildren();
      ROOT.classList.remove("bloom-tech");
      delete ROOT.dataset.layout;
    }
  };
}
export {
  STATES as TECH_STATES,
  createTechTree
};
