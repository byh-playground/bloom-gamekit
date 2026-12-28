// 선행 조건이 있는 성장 트리 화면(스탯·업그레이드·연구). 노드는 `requires`만 적고, 배치·연결선·상태 계산·상세·조건 칩·
// 주소 동기화·줌/팬은 이 모듈이 맡습니다. 규칙·비용·구매·그림·문구는 게임이 소유하며 모듈은 구매를 실행하지 않습니다.
// 분류(branch)마다 선행 깊이로 층을 나누고, 루트의 시작 위치를 맞춥니다. 크기와 무관하게 제스처로 줌/팬하며,
// 분류·상세·구매 영역은 지도 아래에 분리합니다(브라우저 스크롤이 생기지 않습니다).

import { createExplorerUI, explorerIcon, EXPLORER_STYLE, positionExplorerDetail } from './explorer-ui.js';
import { edgeGraphics, planSpacedEdges } from './spaced-edges.js';

class TechTreeRules {
    static fail(message) {
        throw new Error(`tech-tree: ${message}`);
    }

    static readExplorerLayout(explorer, nodes) {
        const CONFIG = explorer?.layout;
        if (!CONFIG || typeof explorer.renderIcon !== 'function') {
            TechTreeRules.fail('explorer requires layout and renderIcon');
        }
        const { width: WIDTH, height: HEIGHT, nodeSize: SIZE } = CONFIG;
        if (![WIDTH, HEIGHT, SIZE].every((value) => Number.isFinite(value) && value > 0) || !CONFIG.positions) {
            TechTreeRules.fail('explorer layout requires width, height, nodeSize and positions');
        }
        const POSITIONS = new Map();
        for (const NODE_DEF of nodes) {
            const POSITION = CONFIG.positions[NODE_DEF.id];
            if (
                !POSITION ||
                !Number.isFinite(POSITION.x) ||
                !Number.isFinite(POSITION.y) ||
                POSITION.x < 0 ||
                POSITION.y < 0 ||
                POSITION.x + SIZE > WIDTH ||
                POSITION.y + SIZE > HEIGHT
            ) {
                TechTreeRules.fail('explorer layout has invalid position for ' + NODE_DEF.id);
            }
            POSITIONS.set(NODE_DEF.id, { x: POSITION.x, y: POSITION.y });
        }
        const EDGES = nodes.flatMap((node) => node.requires.map((from) => ({ from, to: node.id })));
        const PLAN = planSpacedEdges({ ...CONFIG, positions: POSITIONS, edges: EDGES });
        return { ...CONFIG, positions: POSITIONS, plan: PLAN };
    }

    static readOptions(options) {
        if (options === null || typeof options !== 'object') {
            TechTreeRules.fail('options object is required');
        }
        if (!options.root || typeof options.root.appendChild !== 'function') {
            TechTreeRules.fail('root must be an element');
        }
        if (typeof options.screen !== 'string' || options.screen === '') {
            TechTreeRules.fail('screen must be a non-empty string');
        }
        if (options.initialView !== undefined && options.initialView !== 'root' && options.initialView !== 'fit') {
            TechTreeRules.fail('initialView must be root or fit');
        }
        if (
            options.rootPosition !== undefined &&
            options.rootPosition !== 'auto' &&
            !Object.hasOwn(ROOT_POSITIONS, options.rootPosition)
        ) {
            TechTreeRules.fail('rootPosition must be auto, center, top, bottom, left, right or a corner');
        }
        const NAV = options.navigation;
        if (!NAV || ['snapshot', 'replace', 'subscribe'].some((name) => typeof NAV[name] !== 'function')) {
            TechTreeRules.fail('navigation must provide snapshot, replace and subscribe');
        }
        for (const KEY of ['level', 'canBuy', 'onBuy', 'renderNode', 'renderDetail']) {
            if (typeof options[KEY] !== 'function') {
                TechTreeRules.fail(`${KEY} must be a function`);
            }
        }
        for (const KEY of TEXT_KEYS) {
            if (typeof options.text?.[KEY] !== 'function') {
                TechTreeRules.fail(`text.${KEY} must be a function`);
            }
        }
        if (!Array.isArray(options.nodes) || options.nodes.length === 0) {
            TechTreeRules.fail('nodes must be a non-empty array');
        }
        const BY_ID = new Map();
        for (const NODE_DEF of options.nodes) {
            if (typeof NODE_DEF?.id !== 'string' || NODE_DEF.id === '' || BY_ID.has(NODE_DEF.id)) {
                TechTreeRules.fail(`node id must be a unique non-empty string: ${NODE_DEF?.id}`);
            }
            if (typeof NODE_DEF.branch !== 'string' || NODE_DEF.branch === '') {
                TechTreeRules.fail(`node ${NODE_DEF.id} needs a branch`);
            }
            if (!Number.isSafeInteger(NODE_DEF.max) || NODE_DEF.max < 1) {
                TechTreeRules.fail(`node ${NODE_DEF.id} max must be a positive integer`);
            }
            if (!Array.isArray(NODE_DEF.requires)) {
                TechTreeRules.fail(`node ${NODE_DEF.id} requires must be an array (empty for none)`);
            }
            BY_ID.set(NODE_DEF.id, NODE_DEF);
        }
        for (const NODE_DEF of options.nodes) {
            for (const ID of NODE_DEF.requires) {
                if (!BY_ID.has(ID) || ID === NODE_DEF.id) {
                    TechTreeRules.fail(`node ${NODE_DEF.id} requires unknown node ${ID}`);
                }
            }
        }
        const VISIT = new Map();
        const WALK = (id, trail) => {
            if (VISIT.get(id) === 'done') {
                return;
            }
            if (VISIT.get(id) === 'open') {
                TechTreeRules.fail(`requires form a cycle: ${[...trail, id].join(' -> ')}`);
            }
            VISIT.set(id, 'open');
            for (const PARENT of BY_ID.get(id).requires) {
                WALK(PARENT, [...trail, id]);
            }
            VISIT.set(id, 'done');
        };
        for (const ID of BY_ID.keys()) {
            WALK(ID, []);
        }
        return BY_ID;
    }

    // 분류 하나의 층 나누기. 깊이 = 같은 분류 안 선행 조건의 최대 깊이 + 1. 같은 층은 부모 평균 위치로 한 번 정렬해 교차를 줄입니다.
    static layoutBranch(nodes, orientation) {
        const IDS = new Set(nodes.map((node) => node.id));
        const DEPTH = new Map();
        const DEPTH_OF = (node) => {
            if (!DEPTH.has(node.id)) {
                const PARENTS = node.requires.filter((id) => IDS.has(id));
                DEPTH.set(
                    node.id,
                    PARENTS.length === 0
                        ? 0
                        : 1 + Math.max(...PARENTS.map((id) => DEPTH_OF(nodes.find((n) => n.id === id)))),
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
                return PARENTS.length === 0
                    ? Infinity
                    : PARENTS.reduce((sum, id) => sum + INDEX.get(id), 0) / PARENTS.length;
            };
            LAYERS[depth] = LAYERS[depth]
                .map((node, order) => ({ node, order, score: SCORE(node) }))
                .sort((a, b) => (a.score === b.score ? a.order - b.order : a.score - b.score))
                .map(({ node }) => node);
            LAYERS[depth].forEach((node, index) => INDEX.set(node.id, index));
        }
        const EXTENT = (count) => count * NODE + (count - 1) * GAP_CROSS;
        const CROSS = Math.max(...LAYERS.map((layer) => EXTENT(layer.length)));
        const MAIN = LAYERS.length * NODE + (LAYERS.length - 1) * GAP_MAIN;
        const POSITIONS = new Map();
        LAYERS.forEach((layer, depth) => {
            const START = (CROSS - EXTENT(layer.length)) / 2;
            layer.forEach((node, index) => {
                const MAIN_AT = PAD + depth * (NODE + GAP_MAIN);
                const CROSS_AT = PAD + START + index * (NODE + GAP_CROSS);
                POSITIONS.set(
                    node.id,
                    orientation === 'down' ? { x: CROSS_AT, y: MAIN_AT } : { x: MAIN_AT, y: CROSS_AT },
                );
            });
        });
        const SIZE =
            orientation === 'down'
                ? { width: CROSS + PAD * 2, height: MAIN + PAD * 2 }
                : { width: MAIN + PAD * 2, height: CROSS + PAD * 2 };
        // 건너뛰는 선이 지나갈 빈 길: 층마다 노드 사이(양 끝 바깥 포함)의 가운데 좌표입니다.
        const GAPS = LAYERS.map((layer) => {
            const START = PAD + (CROSS - EXTENT(layer.length)) / 2;
            return [
                START - GAP_CROSS / 2,
                ...layer.map((_node, index) => START + index * (NODE + GAP_CROSS) + NODE + GAP_CROSS / 2),
            ];
        });
        return { positions: POSITIONS, depth: DEPTH, gaps: GAPS, ...SIZE };
    }
}

const NODE = 72;
const GAP_MAIN = 44;
const GAP_CROSS = 20;
const PAD = 16;
const TOUCH_MIN = 56;
const MAX_SCALE = 1.6;
const DRAG_START = 6;
const STATES = Object.freeze(['owned', 'locked', 'available', 'waiting']);
const TEXT_KEYS = Object.freeze(['branch', 'name', 'state', 'buy', 'reason', 'prerequisite', 'level', 'map']);
const ROOT_POSITIONS = Object.freeze({
    center: [0.5, 0.5],
    top: [0.5, 0],
    bottom: [0.5, 1],
    left: [0, 0.5],
    right: [1, 0.5],
    'top-left': [0, 0],
    'top-right': [1, 0],
    'bottom-left': [0, 1],
    'bottom-right': [1, 1],
});
const STYLE_ID = 'bloom-tech-tree-style';
const STYLE = `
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

/**
 * @param {object} options 모양은 index.d.ts와 README를 봅니다. 필수 옵션이 빠지면 기본값 없이 던집니다.
 */
export function createTechTree(options, ...args) {
    return new TechTree().open(options, ...args);
}
class TechTree {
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
        this.#fixedLayout =
            this.#explorer === undefined ? null : TechTreeRules.readExplorerLayout(this.#explorer, this.#nodes);
        this.#nodeSize = this.#fixedLayout?.nodeSize ?? NODE;
        this.#fitInitial = this.#options.initialView === 'fit' || !!this.#explorer;
        this.#doc = this.#root.ownerDocument;
        this.#win = this.#doc.defaultView;
        if (!this.#doc.getElementById(STYLE_ID)) {
            const STYLE_EL = this.#doc.createElement('style');
            STYLE_EL.id = STYLE_ID;
            STYLE_EL.textContent = STYLE + EXPLORER_STYLE;
            this.#doc.head.append(STYLE_EL);
        }
        const BRANCHES = [...new Set(this.#nodes.map((node) => node.branch))];

        this.#root.replaceChildren();
        this.#root.classList.add('bloom-tech');
        if (this.#explorer) {
            this.#root.dataset.explorer = '';
            this.#root.style.setProperty('--tt-node-size', this.#nodeSize + 'px');
        }
        const MAIN = this.#el('div', 'tt-main', this.#root);
        this.#map = this.#explorer ? this.#el('div', 'tt-explorer-map', MAIN) : MAIN;
        this.#view = this.#el('div', 'tt-view', this.#map);
        this.#view.setAttribute('role', 'group');
        this.#view.tabIndex = 0;
        this.#view.dataset.pan = 'on';
        this.#world = this.#el('div', 'tt-world', this.#view);
        this.#svgNs = 'http://www.w3.org/2000/svg';
        this.#edges = this.#doc.createElementNS(this.#svgNs, 'svg');
        this.#edges.setAttribute('class', 'tt-edges');
        this.#edges.setAttribute('aria-hidden', 'true');
        this.#world.append(this.#edges);
        const TABS = this.#el('div', 'tt-tabs', MAIN);
        TABS.setAttribute('role', 'tablist');
        this.#detail = this.#el('section', 'tt-detail', this.#map);
        this.#detailPointer = this.#explorer ? this.#el('span', 'tt-detail-pointer', this.#map) : null;
        const HEAD = this.#el('div', 'tt-head', this.#detail);
        this.#detailIcon = this.#explorer ? this.#el('div', 'tt-detail-icon', HEAD) : null;
        const HEADING = this.#explorer ? this.#el('div', 'tt-detail-heading', HEAD) : HEAD;
        this.#title = this.#el('span', 'tt-title', HEADING);
        this.#level = this.#el('span', 'tt-level', HEADING);
        this.#close = this.#explorer ? this.#el('button', 'tt-close-detail', HEAD) : null;
        this.#body = this.#el('div', 'tt-body', this.#detail);
        this.#reqs = this.#el('div', 'tt-reqs', this.#detail);
        this.#reason = this.#el('div', 'tt-reason', this.#detail);
        this.#buy = this.#el('button', 'tt-buy', this.#detail);
        this.#buy.type = 'button';
        this.#explorerUi = this.#explorer
            ? createExplorerUI({
                  map: this.#map,
                  text: this.#text,
                  explorer: this.#explorer,
                  onLocate: (id, button, keyboard) => this.#locate(id, { opener: button, keyboard }),
                  onFit: this.#fit,
              })
            : null;
        if (this.#close) {
            this.#close.type = 'button';
            this.#close.textContent = '×';
            this.#close.setAttribute('aria-label', this.#text.closeDetail?.() ?? 'Close details');
            this.#close.onclick = () => this.#closePopup(true);
            this.#detail.hidden = true;
            this.#detailPointer.hidden = true;
            this.#detailPointer.setAttribute('aria-hidden', 'true');
        }

        TABS.hidden = !!this.#explorer || BRANCHES.length === 1; // 전체 탐색 화면은 분류를 한 지도로 보여 줍니다.
        this.#tabButtons = new Map();
        for (const BRANCH of BRANCHES) {
            const BUTTON = this.#el('button', 'tt-tab', TABS);
            BUTTON.type = 'button';
            BUTTON.setAttribute('role', 'tab');
            BUTTON.textContent = this.#text.branch(BRANCH);
            BUTTON.onclick = () => this.#select(this.#nodes.find((node) => node.branch === BRANCH).id);
            this.#tabButtons.set(BRANCH, BUTTON);
        }
        this.#view.setAttribute('aria-label', this.#text.map());

        // 노드 버튼은 한 번만 만듭니다(문구는 페이지 로드 때 정해진 언어). 분류가 바뀌면 보이는 것만 놓습니다.
        this.#nodeButtons = new Map();
        for (const NODE_DEF of this.#nodes) {
            const BUTTON = this.#el('button', 'tt-node');
            BUTTON.type = 'button';
            BUTTON.dataset.id = NODE_DEF.id;
            this.#options.renderNode(NODE_DEF, BUTTON);
            if (this.#explorer) {
                BUTTON.prepend(explorerIcon(this.#doc, this.#explorer, NODE_DEF));
            }
            this.#el('small', 'tt-badge', BUTTON);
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
        this.#orientation = 'down';
        this.#scale = 1;
        this.#tx = 0;
        this.#ty = 0;
        this.#minScale = 1;
        this.#movingTimer = 0;
        this.#suppressClick = false;
        this.#sizeKey = '';
        this.#viewMode = this.#fitInitial ? 'fit' : 'root';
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
        this.#confirmedLevels = new Map();
        this.#motion = this.#win.matchMedia('(prefers-reduced-motion: reduce)');

        // 선택한 노드가 보이게 합니다. 손가락 영역보다 작게 줄어 있으면 눌러 볼 만한 크기까지 키워 가운데에 놓습니다.

        // 연결선: 바로 아래 층이면 S자 곡선 하나, 층을 건너뛰면 중간 층마다 노드 사이의 빈 길로 곧게 지나갑니다(노드를 관통하지 않음).

        // 포인터: 한 손가락/마우스 끌기 = 이동, 두 손가락 = 확대·축소. 눌렀다 떼기는 노드 클릭으로 남깁니다.
        this.#pointers = new Map();
        this.#dragging = false;
        this.#origin = null;
        this.#pinch = null;

        this.#view.addEventListener('pointerdown', (event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) {
                return;
            }
            if (!this.#fitInitial && this.#viewMode !== 'fit') {
                this.#viewMode = 'manual';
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
        this.#view.addEventListener('pointermove', (event) => {
            if (!this.#pointers.has(event.pointerId)) {
                return;
            }
            this.#pointers.set(event.pointerId, this.#local(event));
            if (this.#pointers.size >= 2 && this.#pinch) {
                this.#viewMode = 'manual';
                const MIDDLE = this.#mid();
                const NEXT = Math.min(
                    MAX_SCALE,
                    Math.max(this.#minScale, (this.#pinch.scale * MIDDLE.gap) / this.#pinch.gap),
                );
                this.#tx = MIDDLE.x - ((this.#pinch.x - this.#tx) * NEXT) / this.#scale;
                this.#ty = MIDDLE.y - ((this.#pinch.y - this.#ty) * NEXT) / this.#scale;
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
                this.#viewMode = 'manual';
                this.#tx = this.#origin.tx + NOW.x - this.#origin.x;
                this.#ty = this.#origin.ty + NOW.y - this.#origin.y;
                this.#applyView();
            }
        });

        this.#view.addEventListener('pointerup', this.#release);
        this.#view.addEventListener('pointercancel', this.#release);
        this.#view.addEventListener(
            'click',
            (event) => {
                if (this.#suppressClick && event.target.closest('.tt-world')) {
                    event.stopPropagation();
                    event.preventDefault();
                    this.#suppressClick = false;
                }
            },
            true,
        );
        if (this.#explorer) {
            this.#view.addEventListener('click', (event) => {
                if (!event.target.closest('.tt-node')) {
                    this.#closePopup();
                }
            });
        }
        this.#view.addEventListener(
            'wheel',
            (event) => {
                event.preventDefault();
                this.#closePopup();
                const POINT = this.#local(event);
                this.#zoomAt(Math.exp(-event.deltaY * 0.0015), POINT.x, POINT.y);
            },
            { passive: false },
        );
        this.#view.addEventListener('keydown', (event) => {
            if (event.target !== this.#view) {
                return;
            }
            if (event.key === '+' || event.key === '=') {
                this.#zoomAt(1.3, this.#view.clientWidth / 2, this.#view.clientHeight / 2);
            } else if (event.key === '-') {
                this.#zoomAt(1 / 1.3, this.#view.clientWidth / 2, this.#view.clientHeight / 2);
            } else if (event.key === 'Home') {
                this.#resetView();
            } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                this.#viewMode = 'manual';
                this.#tx += event.key === 'ArrowLeft' ? NODE / 2 : event.key === 'ArrowRight' ? -NODE / 2 : 0;
                this.#ty += event.key === 'ArrowUp' ? NODE / 2 : event.key === 'ArrowDown' ? -NODE / 2 : 0;
                this.#applyView();
            } else {
                return;
            }
            event.preventDefault();
        });
        // 키보드: 노드 버튼에 포커스가 가면 보이는 곳으로 옮깁니다.
        this.#view.addEventListener('focusin', (event) => {
            const BUTTON = event.target.closest?.('.tt-node');
            if (BUTTON) {
                // 전체 보기에서는 포인터가 노드를 놓기 전에 시점을 움직이지 않습니다.
                if ((this.#fitInitial || this.#viewMode === 'fit') && this.#pointers.size > 0) {
                    return;
                }
                this.#reveal(BUTTON.dataset.id, true);
            }
        });

        if (this.#explorer) {
            this.#root.addEventListener('keydown', this.#closeOnEscape);
        }

        // 크기가 실제로 바뀔 때만 다시 맞춥니다(ResizeObserver의 첫 알림이 끌어 둔 보기를 되돌리지 않게).
        // 방향이 같고 계속 넘치는 크기 변화(모바일 주소창 등)는 이동·배율을 지키고 범위만 다시 잡습니다.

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
            if (STATE === 'available') {
                this.#options.onBuy(this.#selected);
            }
        };

        // 시작: 주소의 선택을 읽습니다(이력은 쓰지 않음). 모르는 선택이면 첫 노드로 바로잡습니다.
        const START = this.#navigation.snapshot();
        const START_ID = START.screen === this.#screen && this.#byId.has(START.item) ? START.item : null;
        this.#selected = START_ID ?? this.#nodes[0].id;
        this.#root.dataset.layout = this.#root.clientWidth >= 720 ? 'wide' : 'narrow';
        this.#orientation = this.#view.clientWidth > this.#view.clientHeight * 1.2 ? 'right' : 'down';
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
            dispose: this.#dispose,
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
            return { state: 'owned', check: null };
        }
        if (!node.requires.every((id) => this.#levelOf(id) > 0)) {
            return { state: 'locked', check: null };
        }
        const CHECK = this.#options.canBuy(node);
        return { state: CHECK?.ok === true ? 'available' : 'waiting', check: CHECK };
    }
    #updateExplorerEdges() {
        if (!this.#fixedLayout || (this.#edgeDrawScale === this.#scale && this.#edgeDrawSelection === this.#selected)) {
            return;
        }
        this.#edgeDrawScale = this.#scale;
        this.#edgeDrawSelection = this.#selected;
        const GRAPHICS = edgeGraphics(this.#fixedLayout.plan, { scale: this.#scale, selected: this.#selected });
        GRAPHICS.forEach(({ path, arrow, active }, index) => {
            const { path: PATH, arrow: ARROW, pulse: PULSE } = this.#edgeElements[index];
            PATH.dataset.active = String(active);
            PATH.setAttribute('d', path);
            PULSE.setAttribute('d', path);
            ARROW.dataset.active = String(active);
            ARROW.setAttribute('d', arrow);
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
        const OTHER_NODES = [...this.#layout.positions]
            .filter(([id]) => id !== this.#selected)
            .map(([id, node]) => ({
                x: ANCHOR.x + (node.x - POSITION.x) * CURRENT_SCALE,
                y: ANCHOR.y + (node.y - POSITION.y) * CURRENT_SCALE,
                w: ANCHOR.w,
                h: ANCHOR.h,
                weight:
                    this.#byId.get(this.#selected).requires.includes(id) ||
                    this.#byId.get(id).requires.includes(this.#selected)
                        ? 2
                        : 1,
            }));
        positionExplorerDetail(
            this.#detail,
            this.#detailPointer,
            this.#map,
            ANCHOR,
            OTHER_NODES,
            this.#explorerUi.obstacles(),
        );
        if (this.#focusDetail && this.#detail.style.visibility !== 'hidden') {
            this.#focusDetail = false;
            this.#close.focus({ preventScroll: true });
        }
    }
    #trackPopup = () => {
        this.#win.cancelAnimationFrame(this.#detailFrame);
        this.#placePopup();
        if (!this.#detail.hidden && Object.hasOwn(this.#world.dataset, 'moving')) {
            this.#detailFrame = this.#win.requestAnimationFrame(this.#trackPopup);
        }
    };
    #closePopup(restoreFocus = false) {
        if (!this.#explorer || this.#detail.hidden) {
            return;
        }
        const OUTSIDE_FOCUS = this.#detailOpener?.isConnected
            ? this.#detailOpener
            : this.#nodeButtons.get(this.#selected);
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
            if (PATH.dataset.from === id || (kind === 'focus' && PATH.dataset.to === id)) {
                this.#activeCue.push(PULSE);
            }
        }
        // Restart an effect even when the same node is pressed twice in quick succession.
        this.#world.getBoundingClientRect();
        for (const ELEMENT of this.#activeCue) {
            ELEMENT.dataset.cue = kind;
        }
        this.#cueTimer = this.#win.setTimeout(this.#clearCue, kind === 'purchase' ? 520 : 300);
    }
    #notifyPurchase = (id, level = this.#levelOf(id)) => {
        if (!this.#explorer || this.#disposed) {
            return;
        }
        if (!this.#byId.has(id)) {
            TechTreeRules.fail('unknown node ' + id);
        }
        if (!Number.isSafeInteger(level) || level <= (this.#confirmedLevels.get(id) ?? 0)) {
            return;
        }
        this.#confirmedLevels.set(id, level);
        this.#refresh();
        this.#playCue('purchase', id);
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
        if (this.#viewMode !== 'fit') {
            this.#clampView();
        }
        if (animate && !this.#motion.matches) {
            this.#world.dataset.moving = '';
            this.#win.clearTimeout(this.#movingTimer);
            this.#movingTimer = this.#win.setTimeout(() => delete this.#world.dataset.moving, 260);
        } else {
            delete this.#world.dataset.moving;
        }
        this.#world.style.transform = `translate(${this.#tx}px, ${this.#ty}px) scale(${this.#scale})`;
        if (this.#explorerUi) {
            this.#view.dataset.view = this.#viewMode;
            this.#world.style.setProperty('--tt-region-label', Math.max(14, 11 / this.#scale) + 'px');
            this.#explorerUi.applyView({
                overview: this.#viewMode === 'fit',
                scale: this.#scale,
                tx: this.#tx,
                ty: this.#ty,
                width: this.#view.clientWidth,
                height: this.#view.clientHeight,
            });
            this.#updateExplorerEdges();
            this.#trackPopup();
        }
    }
    #zoomAt(factor, cx, cy, animate = false) {
        this.#viewMode = 'manual';
        const NEXT = Math.min(MAX_SCALE, Math.max(this.#minScale, this.#scale * factor));
        this.#tx = cx - ((cx - this.#tx) * NEXT) / this.#scale;
        this.#ty = cy - ((cy - this.#ty) * NEXT) / this.#scale;
        this.#scale = NEXT;
        this.#applyView(animate);
    }
    #fitScale(width, height) {
        if (this.#explorer) {
            return Math.min(
                1,
                Math.max(1, width - 16) / this.#layout.width,
                Math.max(1, height - 16) / this.#layout.height,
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
        this.#viewMode = 'fit';
        const VW = this.#view.clientWidth;
        const VH = this.#view.clientHeight;
        if (VW === 0 || VH === 0) {
            this.#sizeKey = '';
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
        this.#viewMode = 'root';
        const VW = this.#view.clientWidth;
        const VH = this.#view.clientHeight;
        this.#scale = Math.min(1, Math.max(VW / this.#layout.width, TOUCH_MIN / NODE));
        this.#minScale = this.#fitScale(VW, VH);
        const ROOTS = [...this.#layout.positions]
            .filter(([id]) => this.#layout.depth.get(id) === 0)
            .map(([, position]) => position);
        const MIN_X = Math.min(...ROOTS.map((position) => position.x));
        const MIN_Y = Math.min(...ROOTS.map((position) => position.y));
        const WIDTH = Math.max(...ROOTS.map((position) => position.x)) + NODE - MIN_X;
        const HEIGHT = Math.max(...ROOTS.map((position) => position.y)) + NODE - MIN_Y;
        const POSITION = this.#options.rootPosition ?? 'auto';
        const [AX, AY] =
            ROOT_POSITIONS[POSITION === 'auto' ? (this.#orientation === 'down' ? 'top' : 'left') : POSITION];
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
        const KEEP_OVERVIEW = this.#fitInitial || this.#viewMode === 'fit';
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
            this.#viewMode = 'manual';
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
                height: VH,
            });
            const LEFT = this.#tx + POSITION.x * this.#scale;
            const TOP = this.#ty + POSITION.y * this.#scale;
            const EXTENT = this.#nodeSize * this.#scale;
            for (const CONTROL of this.#explorerUi.obstacles()) {
                const X = CONTROL.offsetLeft;
                const Y = CONTROL.offsetTop;
                if (
                    LEFT < X + CONTROL.offsetWidth &&
                    LEFT + EXTENT > X &&
                    TOP < Y + CONTROL.offsetHeight &&
                    TOP + EXTENT > Y
                ) {
                    this.#ty += Y + CONTROL.offsetHeight + 6 - TOP;
                    break;
                }
            }
        }
        this.#applyView(animate);
    }
    #routeEdge(from, to) {
        const DOWN = this.#orientation === 'down';
        const AT = (cross, main) => (DOWN ? `${cross} ${main}` : `${main} ${cross}`);
        const MAIN_START = (depth) => PAD + depth * (NODE + GAP_MAIN);
        const CROSS_OF = (id) =>
            (DOWN ? this.#layout.positions.get(id).x : this.#layout.positions.get(id).y) + NODE / 2;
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
            const WANT = FROM_CROSS + ((TO_CROSS - FROM_CROSS) * (depth - FROM_DEPTH)) / (TO_DEPTH - FROM_DEPTH);
            const LANE = this.#layout.gaps[depth].reduce((best, gap) =>
                Math.abs(gap - WANT) < Math.abs(best - WANT) ? gap : best,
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
        this.#edges.setAttribute('width', this.#layout.width);
        this.#edges.setAttribute('height', this.#layout.height);
        this.#edges.replaceChildren();
        this.#edgeElements.length = 0;
        this.#world.querySelectorAll('.tt-node, .tt-region').forEach((element) => element.remove());
        if (this.#explorerUi) {
            for (const REGION of this.#layout.regions ?? []) {
                const AREA = this.#el('div', 'tt-region');
                AREA.dataset.tone = REGION.tone ?? '';
                for (const [KEY, VALUE] of Object.entries({
                    left: REGION.x,
                    top: REGION.y,
                    width: REGION.width,
                    height: REGION.height,
                })) {
                    AREA.style[KEY] = VALUE + 'px';
                }
                if (REGION.label) {
                    this.#el('span', 'tt-region-label', AREA).textContent = REGION.label;
                }
                this.#world.insertBefore(AREA, this.#edges);
            }
            const ARROWS = this.#doc.createElementNS(this.#svgNs, 'g');
            const PULSES = this.#doc.createElementNS(this.#svgNs, 'g');
            for (const ROUTE of this.#layout.plan.routes) {
                const PATH = this.#doc.createElementNS(this.#svgNs, 'path');
                const ARROW = this.#doc.createElementNS(this.#svgNs, 'path');
                const PULSE = this.#doc.createElementNS(this.#svgNs, 'path');
                PATH.classList.add('tt-edge');
                PATH.dataset.from = ROUTE.from;
                PATH.dataset.to = ROUTE.to;
                ARROW.classList.add('tt-edge-arrow');
                ARROW.dataset.from = ROUTE.from;
                ARROW.dataset.to = ROUTE.to;
                PULSE.classList.add('tt-edge-pulse');
                PULSE.dataset.from = ROUTE.from;
                PULSE.dataset.to = ROUTE.to;
                PULSE.setAttribute('pathLength', '100');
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
                    continue; // 다른 분류의 선행 조건은 선 없이 상세의 조건 칩으로 읽습니다.
                }
                const PATH = this.#doc.createElementNS(this.#svgNs, 'path');
                PATH.setAttribute('class', 'tt-edge');
                PATH.dataset.from = PARENT;
                PATH.dataset.to = NODE_DEF.id;
                PATH.setAttribute('d', this.#routeEdge(PARENT, NODE_DEF.id));
                this.#edges.append(PATH);
            }
        }
        for (const [NAME, BUTTON] of this.#tabButtons) {
            BUTTON.setAttribute('aria-selected', String(NAME === this.#branch));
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
                this.#detail.setAttribute('aria-label', this.#title.textContent);
                this.#detailIcon.replaceChildren(explorerIcon(this.#doc, this.#explorer, NODE_DEF));
            }
            this.#body.replaceChildren();
            this.#options.renderDetail(NODE_DEF, this.#body);
            // 조건 칩은 선택이 바뀔 때만 다시 만들어, 자주 갱신해도 눌리는 중인 칩이 바뀌지 않게 합니다.
            this.#reqs.replaceChildren();
            for (const ID of NODE_DEF.requires) {
                const CHIP = this.#el('button', 'tt-req', this.#reqs);
                CHIP.type = 'button';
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
        this.#level.textContent = this.#explorer
            ? this.#text.state(STATE, NODE_DEF, LEVEL_NOW)
            : this.#text.level(NODE_DEF, LEVEL_NOW);
        this.#reason.textContent = this.#text.reason(STATE, NODE_DEF, CHECK);
        this.#buy.textContent = this.#text.buy(STATE, NODE_DEF, CHECK);
        if (this.#explorer) {
            this.#detail.dataset.state = STATE;
            const NOW_LOCKED = STATE !== 'available';
            if (NOW_LOCKED && this.#doc.activeElement === this.#buy) {
                this.#close.focus({ preventScroll: true });
            }
            this.#buy.hidden = NOW_LOCKED;
        }
        this.#buy.disabled = STATE !== 'available';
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
            BUTTON.setAttribute('aria-pressed', String(NODE_DEF.id === this.#selected));
            BUTTON.setAttribute('aria-label', `${this.#text.name(NODE_DEF)}, ${LABEL}`);
            BUTTON.querySelector('.tt-badge').textContent = this.#explorer
                ? { owned: '✓', available: '•', locked: '–', waiting: '' }[STATE]
                : LABEL;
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
        if (!this.#fitInitial && this.#viewMode !== 'fit') {
            this.#viewMode = 'manual';
        }
        if (!this.#explorer && NODE_DEF.branch !== this.#branch) {
            this.#buildBranch(NODE_DEF.branch);
        } else {
            this.#refresh();
            if (!this.#explorer && this.#viewMode === 'fit') {
                this.#fit();
            }
        }
        if (!this.#explorer && this.#viewMode !== 'fit' && (shouldReveal || NODE_DEF.branch === this.#branch)) {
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
        this.#detail.style.visibility = 'hidden';
        this.#detail.hidden = false;
        this.#detailPointer.hidden = true;
        this.#view.dataset.view = 'manual';
        this.#reveal(id, true, true);
        if (write) {
            this.#writeSelection(id);
        }
        if (cue) {
            this.#playCue('focus', id);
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
                this.#win.setTimeout(() => (this.#suppressClick = false), 50);
            }
            this.#dragging = false;
            this.#pinch = null;
        }
    };
    #closeOnEscape = (event) => {
        if (event.key === 'Escape' && !this.#detail.hidden) {
            event.preventDefault();
            event.stopPropagation();
            this.#closePopup(true);
        }
    };
    #sizeLayout() {
        const WIDTH = this.#root.clientWidth;
        this.#root.dataset.layout = WIDTH >= 720 ? 'wide' : 'narrow';
        const VW = this.#view.clientWidth;
        const VH = this.#view.clientHeight;
        if ((this.#fitInitial || this.#viewMode === 'fit') && (VW === 0 || VH === 0)) {
            return;
        }
        const KEY = `${WIDTH}x${VW}x${VH}`;
        if (KEY === this.#sizeKey) {
            return;
        }
        this.#sizeKey = KEY;
        const WANT = VW > VH * 1.2 ? 'right' : 'down';
        if (!this.#fixedLayout && WANT !== this.#orientation) {
            this.#orientation = WANT;
            this.#buildBranch(this.#branch, this.#viewMode === 'fit');
        } else if (this.#viewMode === 'fit') {
            if (this.#fixedLayout && !this.#detail.hidden) {
                this.#minScale = this.#fitScale(VW, VH);
                this.#reveal(this.#selected, false, true);
            } else {
                this.#fit();
            }
        } else if (this.#viewMode === 'root') {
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
            this.#root.removeEventListener('keydown', this.#closeOnEscape);
            this.#root.style.removeProperty('--tt-node-size');
            delete this.#root.dataset.explorer;
        }
        this.#root.replaceChildren();
        this.#root.classList.remove('bloom-tech');
        delete this.#root.dataset.layout;
    };
}

export { STATES as TECH_STATES };
