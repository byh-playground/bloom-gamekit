// 선행 조건이 있는 성장 트리 화면(스탯·업그레이드·연구). 노드는 `requires`만 적고, 배치·연결선·상태 계산·상세·조건 칩·
// 주소 동기화·줌/팬은 이 모듈이 맡습니다. 규칙·비용·구매·그림·문구는 게임이 소유하며 모듈은 구매를 실행하지 않습니다.
// 분류(branch)마다 선행 깊이로 층을 나누고, 루트의 시작 위치를 맞춥니다. 크기와 무관하게 제스처로 줌/팬하며,
// 분류·상세·구매 영역은 지도 아래에 분리합니다(브라우저 스크롤이 생기지 않습니다).

import {
    createExplorerUI,
    explorerIcon,
    EXPLORER_STYLE,
    positionExplorerDetail,
} from './explorer-ui.js';
import { edgeGraphics, planSpacedEdges } from './spaced-edges.js';

const NODE = 72;
const GAP_MAIN = 44;
const GAP_CROSS = 20;
const PAD = 16;
const TOUCH_MIN = 56;
const MAX_SCALE = 1.6;
const DRAG_START = 6;
const STATES = Object.freeze(['owned', 'locked', 'available', 'waiting']);
const TEXT_KEYS = Object.freeze([
    'branch',
    'name',
    'state',
    'buy',
    'reason',
    'prerequisite',
    'level',
    'map',
]);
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

function fail(message) {
    throw new Error(`tech-tree: ${message}`);
}

function readExplorerLayout(explorer, nodes) {
    const CONFIG = explorer?.layout;
    if (!CONFIG || typeof explorer.renderIcon !== 'function') {
        fail('explorer requires layout and renderIcon');
    }
    const { width: WIDTH, height: HEIGHT, nodeSize: SIZE } = CONFIG;
    if (
        ![WIDTH, HEIGHT, SIZE].every((value) => Number.isFinite(value) && value > 0) ||
        !CONFIG.positions
    ) {
        fail('explorer layout requires width, height, nodeSize and positions');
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
            fail('explorer layout has invalid position for ' + NODE_DEF.id);
        }
        POSITIONS.set(NODE_DEF.id, { x: POSITION.x, y: POSITION.y });
    }
    const EDGES = nodes.flatMap((node) => node.requires.map((from) => ({ from, to: node.id })));
    const PLAN = planSpacedEdges({ ...CONFIG, positions: POSITIONS, edges: EDGES });
    return { ...CONFIG, positions: POSITIONS, plan: PLAN };
}

function readOptions(options) {
    if (options === null || typeof options !== 'object') {
        fail('options object is required');
    }
    if (!options.root || typeof options.root.appendChild !== 'function') {
        fail('root must be an element');
    }
    if (typeof options.screen !== 'string' || options.screen === '') {
        fail('screen must be a non-empty string');
    }
    if (
        options.initialView !== undefined &&
        options.initialView !== 'root' &&
        options.initialView !== 'fit'
    ) {
        fail('initialView must be root or fit');
    }
    if (
        options.rootPosition !== undefined &&
        options.rootPosition !== 'auto' &&
        !Object.hasOwn(ROOT_POSITIONS, options.rootPosition)
    ) {
        fail('rootPosition must be auto, center, top, bottom, left, right or a corner');
    }
    const NAV = options.navigation;
    if (
        !NAV ||
        ['snapshot', 'replace', 'subscribe'].some((name) => typeof NAV[name] !== 'function')
    ) {
        fail('navigation must provide snapshot, replace and subscribe');
    }
    for (const KEY of ['level', 'canBuy', 'onBuy', 'renderNode', 'renderDetail']) {
        if (typeof options[KEY] !== 'function') {
            fail(`${KEY} must be a function`);
        }
    }
    for (const KEY of TEXT_KEYS) {
        if (typeof options.text?.[KEY] !== 'function') {
            fail(`text.${KEY} must be a function`);
        }
    }
    if (!Array.isArray(options.nodes) || options.nodes.length === 0) {
        fail('nodes must be a non-empty array');
    }
    const BY_ID = new Map();
    for (const NODE_DEF of options.nodes) {
        if (typeof NODE_DEF?.id !== 'string' || NODE_DEF.id === '' || BY_ID.has(NODE_DEF.id)) {
            fail(`node id must be a unique non-empty string: ${NODE_DEF?.id}`);
        }
        if (typeof NODE_DEF.branch !== 'string' || NODE_DEF.branch === '') {
            fail(`node ${NODE_DEF.id} needs a branch`);
        }
        if (!Number.isSafeInteger(NODE_DEF.max) || NODE_DEF.max < 1) {
            fail(`node ${NODE_DEF.id} max must be a positive integer`);
        }
        if (!Array.isArray(NODE_DEF.requires)) {
            fail(`node ${NODE_DEF.id} requires must be an array (empty for none)`);
        }
        BY_ID.set(NODE_DEF.id, NODE_DEF);
    }
    for (const NODE_DEF of options.nodes) {
        for (const ID of NODE_DEF.requires) {
            if (!BY_ID.has(ID) || ID === NODE_DEF.id) {
                fail(`node ${NODE_DEF.id} requires unknown node ${ID}`);
            }
        }
    }
    const VISIT = new Map();
    const WALK = (id, trail) => {
        if (VISIT.get(id) === 'done') {
            return;
        }
        if (VISIT.get(id) === 'open') {
            fail(`requires form a cycle: ${[...trail, id].join(' -> ')}`);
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
function layoutBranch(nodes, orientation) {
    const IDS = new Set(nodes.map((node) => node.id));
    const DEPTH = new Map();
    const DEPTH_OF = (node) => {
        if (!DEPTH.has(node.id)) {
            const PARENTS = node.requires.filter((id) => IDS.has(id));
            DEPTH.set(
                node.id,
                PARENTS.length === 0
                    ? 0
                    : 1 +
                          Math.max(
                              ...PARENTS.map((id) => DEPTH_OF(nodes.find((n) => n.id === id))),
                          ),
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
            ...layer.map(
                (_node, index) => START + index * (NODE + GAP_CROSS) + NODE + GAP_CROSS / 2,
            ),
        ];
    });
    return { positions: POSITIONS, depth: DEPTH, gaps: GAPS, ...SIZE };
}

/**
 * @param {object} options 모양은 index.d.ts와 README를 봅니다. 필수 옵션이 빠지면 기본값 없이 던집니다.
 */
export function createTechTree(options) {
    const BY_ID = readOptions(options);
    const {
        root: ROOT,
        screen: SCREEN,
        navigation: NAVIGATION,
        nodes: NODES,
        text: TEXT,
    } = options;
    const EXPLORER = options.explorer;
    const FIXED_LAYOUT = EXPLORER === undefined ? null : readExplorerLayout(EXPLORER, NODES);
    const NODE_SIZE = FIXED_LAYOUT?.nodeSize ?? NODE;
    const FIT_INITIAL = options.initialView === 'fit' || !!EXPLORER;
    const DOC = ROOT.ownerDocument;
    const WIN = DOC.defaultView;
    if (!DOC.getElementById(STYLE_ID)) {
        const STYLE_EL = DOC.createElement('style');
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
    ROOT.classList.add('bloom-tech');
    if (EXPLORER) {
        ROOT.dataset.explorer = '';
        ROOT.style.setProperty('--tt-node-size', NODE_SIZE + 'px');
    }
    const MAIN = EL('div', 'tt-main', ROOT);
    const MAP = EXPLORER ? EL('div', 'tt-explorer-map', MAIN) : MAIN;
    const VIEW = EL('div', 'tt-view', MAP);
    VIEW.setAttribute('role', 'group');
    VIEW.tabIndex = 0;
    VIEW.dataset.pan = 'on';
    const WORLD = EL('div', 'tt-world', VIEW);
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const EDGES = DOC.createElementNS(SVG_NS, 'svg');
    EDGES.setAttribute('class', 'tt-edges');
    EDGES.setAttribute('aria-hidden', 'true');
    WORLD.append(EDGES);
    const TABS = EL('div', 'tt-tabs', MAIN);
    TABS.setAttribute('role', 'tablist');
    const DETAIL = EL('section', 'tt-detail', MAP);
    const DETAIL_POINTER = EXPLORER ? EL('span', 'tt-detail-pointer', MAP) : null;
    const HEAD = EL('div', 'tt-head', DETAIL);
    const DETAIL_ICON = EXPLORER ? EL('div', 'tt-detail-icon', HEAD) : null;
    const HEADING = EXPLORER ? EL('div', 'tt-detail-heading', HEAD) : HEAD;
    const TITLE = EL('span', 'tt-title', HEADING);
    const LEVEL = EL('span', 'tt-level', HEADING);
    const CLOSE = EXPLORER ? EL('button', 'tt-close-detail', HEAD) : null;
    const BODY = EL('div', 'tt-body', DETAIL);
    const REQS = EL('div', 'tt-reqs', DETAIL);
    const REASON = EL('div', 'tt-reason', DETAIL);
    const BUY = EL('button', 'tt-buy', DETAIL);
    BUY.type = 'button';
    const EXPLORER_UI = EXPLORER
        ? createExplorerUI({
              map: MAP,
              text: TEXT,
              explorer: EXPLORER,
              onLocate: (id, button, keyboard) => locate(id, { opener: button, keyboard }),
              onFit: fit,
          })
        : null;
    if (CLOSE) {
        CLOSE.type = 'button';
        CLOSE.textContent = '×';
        CLOSE.setAttribute('aria-label', TEXT.closeDetail?.() ?? 'Close details');
        CLOSE.onclick = () => closePopup(true);
        DETAIL.hidden = true;
        DETAIL_POINTER.hidden = true;
        DETAIL_POINTER.setAttribute('aria-hidden', 'true');
    }

    TABS.hidden = !!EXPLORER || BRANCHES.length === 1; // 전체 탐색 화면은 분류를 한 지도로 보여 줍니다.
    const TAB_BUTTONS = new Map();
    for (const BRANCH of BRANCHES) {
        const BUTTON = EL('button', 'tt-tab', TABS);
        BUTTON.type = 'button';
        BUTTON.setAttribute('role', 'tab');
        BUTTON.textContent = TEXT.branch(BRANCH);
        BUTTON.onclick = () => select(NODES.find((node) => node.branch === BRANCH).id);
        TAB_BUTTONS.set(BRANCH, BUTTON);
    }
    VIEW.setAttribute('aria-label', TEXT.map());

    // 노드 버튼은 한 번만 만듭니다(문구는 페이지 로드 때 정해진 언어). 분류가 바뀌면 보이는 것만 놓습니다.
    const NODE_BUTTONS = new Map();
    for (const NODE_DEF of NODES) {
        const BUTTON = EL('button', 'tt-node');
        BUTTON.type = 'button';
        BUTTON.dataset.id = NODE_DEF.id;
        options.renderNode(NODE_DEF, BUTTON);
        if (EXPLORER) {
            BUTTON.prepend(explorerIcon(DOC, EXPLORER, NODE_DEF));
        }
        EL('small', 'tt-badge', BUTTON);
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
    let orientation = 'down';
    let scale = 1;
    let tx = 0;
    let ty = 0;
    let minScale = 1;
    let movingTimer = 0;
    let suppressClick = false;
    let sizeKey = '';
    let viewMode = FIT_INITIAL ? 'fit' : 'root';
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
    const CONFIRMED_LEVELS = new Map();
    const MOTION = WIN.matchMedia('(prefers-reduced-motion: reduce)');

    const LEVEL_OF = (id) => options.level(id);
    const STATE_OF = (node) => {
        const LEVEL_NOW = LEVEL_OF(node.id);
        if (LEVEL_NOW >= node.max) {
            return { state: 'owned', check: null };
        }
        if (!node.requires.every((id) => LEVEL_OF(id) > 0)) {
            return { state: 'locked', check: null };
        }
        const CHECK = options.canBuy(node);
        return { state: CHECK?.ok === true ? 'available' : 'waiting', check: CHECK };
    };

    function updateExplorerEdges() {
        if (!FIXED_LAYOUT || (edgeDrawScale === scale && edgeDrawSelection === selected)) {
            return;
        }
        edgeDrawScale = scale;
        edgeDrawSelection = selected;
        const GRAPHICS = edgeGraphics(FIXED_LAYOUT.plan, { scale, selected });
        GRAPHICS.forEach(({ path, arrow, active }, index) => {
            const { path: PATH, arrow: ARROW, pulse: PULSE } = EDGE_ELEMENTS[index];
            PATH.dataset.active = String(active);
            PATH.setAttribute('d', path);
            PULSE.setAttribute('d', path);
            ARROW.dataset.active = String(active);
            ARROW.setAttribute('d', arrow);
        });
    }

    function placePopup() {
        if (!EXPLORER_UI || DETAIL.hidden || !VIEW.clientWidth || !VIEW.clientHeight) {
            return;
        }
        const SELECTED = NODE_BUTTONS.get(selected);
        const VIEW_BOX = VIEW.getBoundingClientRect();
        const RECT = SELECTED.getBoundingClientRect();
        const ANCHOR = {
            x: RECT.left - VIEW_BOX.left,
            y: RECT.top - VIEW_BOX.top,
            w: RECT.width,
            h: RECT.height,
        };
        const POSITION = layout.positions.get(selected);
        const CURRENT_SCALE = RECT.width / NODE_SIZE;
        const OTHER_NODES = [...layout.positions]
            .filter(([id]) => id !== selected)
            .map(([id, node]) => ({
                x: ANCHOR.x + (node.x - POSITION.x) * CURRENT_SCALE,
                y: ANCHOR.y + (node.y - POSITION.y) * CURRENT_SCALE,
                w: ANCHOR.w,
                h: ANCHOR.h,
                weight:
                    BY_ID.get(selected).requires.includes(id) ||
                    BY_ID.get(id).requires.includes(selected)
                        ? 2
                        : 1,
            }));
        positionExplorerDetail(
            DETAIL,
            DETAIL_POINTER,
            MAP,
            ANCHOR,
            OTHER_NODES,
            EXPLORER_UI.obstacles(),
        );
        if (focusDetail && DETAIL.style.visibility !== 'hidden') {
            focusDetail = false;
            CLOSE.focus({ preventScroll: true });
        }
    }

    function trackPopup() {
        WIN.cancelAnimationFrame(detailFrame);
        placePopup();
        if (!DETAIL.hidden && Object.hasOwn(WORLD.dataset, 'moving')) {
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
            if (PATH.dataset.from === id || (kind === 'focus' && PATH.dataset.to === id)) {
                activeCue.push(PULSE);
            }
        }
        // Restart an effect even when the same node is pressed twice in quick succession.
        WORLD.getBoundingClientRect();
        for (const ELEMENT of activeCue) {
            ELEMENT.dataset.cue = kind;
        }
        cueTimer = WIN.setTimeout(clearCue, kind === 'purchase' ? 520 : 300);
    }

    function notifyPurchase(id, level = LEVEL_OF(id)) {
        if (!EXPLORER || disposed) {
            return;
        }
        if (!BY_ID.has(id)) {
            fail('unknown node ' + id);
        }
        if (!Number.isSafeInteger(level) || level <= (CONFIRMED_LEVELS.get(id) ?? 0)) {
            return;
        }
        CONFIRMED_LEVELS.set(id, level);
        refresh();
        playCue('purchase', id);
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
        if (viewMode !== 'fit') {
            clampView();
        }
        if (animate && !MOTION.matches) {
            WORLD.dataset.moving = '';
            WIN.clearTimeout(movingTimer);
            movingTimer = WIN.setTimeout(() => delete WORLD.dataset.moving, 260);
        } else {
            delete WORLD.dataset.moving;
        }
        WORLD.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        if (EXPLORER_UI) {
            VIEW.dataset.view = viewMode;
            WORLD.style.setProperty('--tt-region-label', Math.max(14, 11 / scale) + 'px');
            EXPLORER_UI.applyView({
                overview: viewMode === 'fit',
                scale,
                tx,
                ty,
                width: VIEW.clientWidth,
                height: VIEW.clientHeight,
            });
            updateExplorerEdges();
            trackPopup();
        }
    }
    function zoomAt(factor, cx, cy, animate = false) {
        viewMode = 'manual';
        const NEXT = Math.min(MAX_SCALE, Math.max(minScale, scale * factor));
        tx = cx - ((cx - tx) * NEXT) / scale;
        ty = cy - ((cy - ty) * NEXT) / scale;
        scale = NEXT;
        applyView(animate);
    }
    function fitScale(width, height) {
        if (EXPLORER) {
            return Math.min(
                1,
                Math.max(1, width - 16) / layout.width,
                Math.max(1, height - 16) / layout.height,
            );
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
        viewMode = 'fit';
        const VW = VIEW.clientWidth;
        const VH = VIEW.clientHeight;
        if (VW === 0 || VH === 0) {
            sizeKey = '';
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
        viewMode = 'root';
        const VW = VIEW.clientWidth;
        const VH = VIEW.clientHeight;
        scale = Math.min(1, Math.max(VW / layout.width, TOUCH_MIN / NODE));
        minScale = fitScale(VW, VH);
        const ROOTS = [...layout.positions]
            .filter(([id]) => layout.depth.get(id) === 0)
            .map(([, position]) => position);
        const MIN_X = Math.min(...ROOTS.map((position) => position.x));
        const MIN_Y = Math.min(...ROOTS.map((position) => position.y));
        const WIDTH = Math.max(...ROOTS.map((position) => position.x)) + NODE - MIN_X;
        const HEIGHT = Math.max(...ROOTS.map((position) => position.y)) + NODE - MIN_Y;
        const POSITION = options.rootPosition ?? 'auto';
        const [AX, AY] =
            ROOT_POSITIONS[
                POSITION === 'auto' ? (orientation === 'down' ? 'top' : 'left') : POSITION
            ];
        tx = (VW - WIDTH * scale) * AX + PAD * (1 - 2 * AX) - MIN_X * scale;
        ty = (VH - HEIGHT * scale) * AY + PAD * (1 - 2 * AY) - MIN_Y * scale;
        applyView(animate);
        if (revealSelection && selected && BY_ID.get(selected).branch === branch) {
            reveal(selected, animate);
        }
    }
    // 선택한 노드가 보이게 합니다. 손가락 영역보다 작게 줄어 있으면 눌러 볼 만한 크기까지 키워 가운데에 놓습니다.
    function reveal(id, animate = true, force = false) {
        const POSITION = layout.positions.get(id);
        if (!POSITION) {
            return;
        }
        const VW = VIEW.clientWidth;
        const VH = VIEW.clientHeight;
        const KEEP_OVERVIEW = FIT_INITIAL || viewMode === 'fit';
        if (KEEP_OVERVIEW && (VW === 0 || VH === 0)) {
            return;
        }
        const SMALL = scale * NODE_SIZE < TOUCH_MIN;
        const LEFT = tx + POSITION.x * scale;
        const TOP = ty + POSITION.y * scale;
        const SIZE = NODE_SIZE * scale;
        if (
            !force &&
            (KEEP_OVERVIEW || !SMALL) &&
            LEFT >= 0 &&
            TOP >= 0 &&
            LEFT + SIZE <= VW &&
            TOP + SIZE <= VH
        ) {
            return;
        }
        if (KEEP_OVERVIEW) {
            viewMode = 'manual';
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
            return extent >= SHOWN
                ? (extent - SHOWN) / 2
                : Math.min(8, Math.max(extent - SHOWN - 8, ORIGIN));
        };
        tx = CENTER(VW, layout.width, POSITION.x);
        ty = CENTER(VH, layout.height, POSITION.y);
        if (EXPLORER_UI && force) {
            EXPLORER_UI.applyView({ overview: false, scale, tx, ty, width: VW, height: VH });
            const LEFT = tx + POSITION.x * scale;
            const TOP = ty + POSITION.y * scale;
            const EXTENT = NODE_SIZE * scale;
            for (const CONTROL of EXPLORER_UI.obstacles()) {
                const X = CONTROL.offsetLeft;
                const Y = CONTROL.offsetTop;
                if (
                    LEFT < X + CONTROL.offsetWidth &&
                    LEFT + EXTENT > X &&
                    TOP < Y + CONTROL.offsetHeight &&
                    TOP + EXTENT > Y
                ) {
                    ty += Y + CONTROL.offsetHeight + 6 - TOP;
                    break;
                }
            }
        }
        applyView(animate);
    }

    // 연결선: 바로 아래 층이면 S자 곡선 하나, 층을 건너뛰면 중간 층마다 노드 사이의 빈 길로 곧게 지나갑니다(노드를 관통하지 않음).
    function routeEdge(from, to) {
        const DOWN = orientation === 'down';
        const AT = (cross, main) => (DOWN ? `${cross} ${main}` : `${main} ${cross}`);
        const MAIN_START = (depth) => PAD + depth * (NODE + GAP_MAIN);
        const CROSS_OF = (id) =>
            (DOWN ? layout.positions.get(id).x : layout.positions.get(id).y) + NODE / 2;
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
            const WANT =
                FROM_CROSS +
                ((TO_CROSS - FROM_CROSS) * (depth - FROM_DEPTH)) / (TO_DEPTH - FROM_DEPTH);
            const LANE = layout.gaps[depth].reduce((best, gap) =>
                Math.abs(gap - WANT) < Math.abs(best - WANT) ? gap : best,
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
        EDGES.setAttribute('width', layout.width);
        EDGES.setAttribute('height', layout.height);
        EDGES.replaceChildren();
        EDGE_ELEMENTS.length = 0;
        WORLD.querySelectorAll('.tt-node, .tt-region').forEach((element) => element.remove());
        if (EXPLORER_UI) {
            for (const REGION of layout.regions ?? []) {
                const AREA = EL('div', 'tt-region');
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
                    EL('span', 'tt-region-label', AREA).textContent = REGION.label;
                }
                WORLD.insertBefore(AREA, EDGES);
            }
            const ARROWS = DOC.createElementNS(SVG_NS, 'g');
            const PULSES = DOC.createElementNS(SVG_NS, 'g');
            for (const ROUTE of layout.plan.routes) {
                const PATH = DOC.createElementNS(SVG_NS, 'path');
                const ARROW = DOC.createElementNS(SVG_NS, 'path');
                const PULSE = DOC.createElementNS(SVG_NS, 'path');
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
                    continue; // 다른 분류의 선행 조건은 선 없이 상세의 조건 칩으로 읽습니다.
                }
                const PATH = DOC.createElementNS(SVG_NS, 'path');
                PATH.setAttribute('class', 'tt-edge');
                PATH.dataset.from = PARENT;
                PATH.dataset.to = NODE_DEF.id;
                PATH.setAttribute('d', routeEdge(PARENT, NODE_DEF.id));
                EDGES.append(PATH);
            }
        }
        for (const [NAME, BUTTON] of TAB_BUTTONS) {
            BUTTON.setAttribute('aria-selected', String(NAME === branch));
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
                DETAIL.setAttribute('aria-label', TITLE.textContent);
                DETAIL_ICON.replaceChildren(explorerIcon(DOC, EXPLORER, NODE_DEF));
            }
            BODY.replaceChildren();
            options.renderDetail(NODE_DEF, BODY);
            // 조건 칩은 선택이 바뀔 때만 다시 만들어, 자주 갱신해도 눌리는 중인 칩이 바뀌지 않게 합니다.
            REQS.replaceChildren();
            for (const ID of NODE_DEF.requires) {
                const CHIP = EL('button', 'tt-req', REQS);
                CHIP.type = 'button';
                CHIP.dataset.id = ID;
                CHIP.onclick = (event) => {
                    if (EXPLORER) {
                        locate(ID, {
                            opener: NODE_BUTTONS.get(NODE_DEF.id),
                            keyboard: event.detail === 0,
                        });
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
        LEVEL.textContent = EXPLORER
            ? TEXT.state(STATE, NODE_DEF, LEVEL_NOW)
            : TEXT.level(NODE_DEF, LEVEL_NOW);
        REASON.textContent = TEXT.reason(STATE, NODE_DEF, CHECK);
        BUY.textContent = TEXT.buy(STATE, NODE_DEF, CHECK);
        if (EXPLORER) {
            DETAIL.dataset.state = STATE;
            const NOW_LOCKED = STATE !== 'available';
            if (NOW_LOCKED && DOC.activeElement === BUY) {
                CLOSE.focus({ preventScroll: true });
            }
            BUY.hidden = NOW_LOCKED;
        }
        BUY.disabled = STATE !== 'available';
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
            BUTTON.setAttribute('aria-pressed', String(NODE_DEF.id === selected));
            BUTTON.setAttribute('aria-label', `${TEXT.name(NODE_DEF)}, ${LABEL}`);
            BUTTON.querySelector('.tt-badge').textContent = EXPLORER
                ? { owned: '✓', available: '•', locked: '–', waiting: '' }[STATE]
                : LABEL;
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
            fail(`unknown node ${id}`);
        }
        selected = id;
        if (!FIT_INITIAL && viewMode !== 'fit') {
            viewMode = 'manual';
        }
        if (!EXPLORER && NODE_DEF.branch !== branch) {
            buildBranch(NODE_DEF.branch);
        } else {
            refresh();
            if (!EXPLORER && viewMode === 'fit') {
                fit();
            }
        }
        if (!EXPLORER && viewMode !== 'fit' && (shouldReveal || NODE_DEF.branch === branch)) {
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
        DETAIL.style.visibility = 'hidden';
        DETAIL.hidden = false;
        DETAIL_POINTER.hidden = true;
        VIEW.dataset.view = 'manual';
        reveal(id, true, true);
        if (write) {
            writeSelection(id);
        }
        if (cue) {
            playCue('focus', id);
        }
    }

    // 포인터: 한 손가락/마우스 끌기 = 이동, 두 손가락 = 확대·축소. 눌렀다 떼기는 노드 클릭으로 남깁니다.
    const POINTERS = new Map();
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
    VIEW.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'mouse' && event.button !== 0) {
            return;
        }
        if (!FIT_INITIAL && viewMode !== 'fit') {
            viewMode = 'manual';
        }
        POINTERS.set(event.pointerId, LOCAL(event));
        origin = { ...LOCAL(event), tx: tx, ty: ty };
        if (POINTERS.size === 2) {
            const MIDDLE = MID();
            pinch = { gap: MIDDLE.gap, scale, x: MIDDLE.x, y: MIDDLE.y };
            dragging = true;
            closePopup();
        }
    });
    VIEW.addEventListener('pointermove', (event) => {
        if (!POINTERS.has(event.pointerId)) {
            return;
        }
        POINTERS.set(event.pointerId, LOCAL(event));
        if (POINTERS.size >= 2 && pinch) {
            viewMode = 'manual';
            const MIDDLE = MID();
            const NEXT = Math.min(
                MAX_SCALE,
                Math.max(minScale, (pinch.scale * MIDDLE.gap) / pinch.gap),
            );
            tx = MIDDLE.x - ((pinch.x - tx) * NEXT) / scale;
            ty = MIDDLE.y - ((pinch.y - ty) * NEXT) / scale;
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
            viewMode = 'manual';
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
            origin = { ...REST, tx: tx, ty: ty };
            pinch = null;
        }
        if (POINTERS.size === 0) {
            if (dragging) {
                suppressClick = true;
                WIN.setTimeout(() => (suppressClick = false), 50);
            }
            dragging = false;
            pinch = null;
        }
    };
    VIEW.addEventListener('pointerup', RELEASE);
    VIEW.addEventListener('pointercancel', RELEASE);
    VIEW.addEventListener(
        'click',
        (event) => {
            if (suppressClick && event.target.closest('.tt-world')) {
                event.stopPropagation();
                event.preventDefault();
                suppressClick = false;
            }
        },
        true,
    );
    if (EXPLORER) {
        VIEW.addEventListener('click', (event) => {
            if (!event.target.closest('.tt-node')) {
                closePopup();
            }
        });
    }
    VIEW.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            closePopup();
            const POINT = LOCAL(event);
            zoomAt(Math.exp(-event.deltaY * 0.0015), POINT.x, POINT.y);
        },
        { passive: false },
    );
    VIEW.addEventListener('keydown', (event) => {
        if (event.target !== VIEW) {
            return;
        }
        if (event.key === '+' || event.key === '=') {
            zoomAt(1.3, VIEW.clientWidth / 2, VIEW.clientHeight / 2);
        } else if (event.key === '-') {
            zoomAt(1 / 1.3, VIEW.clientWidth / 2, VIEW.clientHeight / 2);
        } else if (event.key === 'Home') {
            resetView();
        } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
            viewMode = 'manual';
            tx += event.key === 'ArrowLeft' ? NODE / 2 : event.key === 'ArrowRight' ? -NODE / 2 : 0;
            ty += event.key === 'ArrowUp' ? NODE / 2 : event.key === 'ArrowDown' ? -NODE / 2 : 0;
            applyView();
        } else {
            return;
        }
        event.preventDefault();
    });
    // 키보드: 노드 버튼에 포커스가 가면 보이는 곳으로 옮깁니다.
    VIEW.addEventListener('focusin', (event) => {
        const BUTTON = event.target.closest?.('.tt-node');
        if (BUTTON) {
            // 전체 보기에서는 포인터가 노드를 놓기 전에 시점을 움직이지 않습니다.
            if ((FIT_INITIAL || viewMode === 'fit') && POINTERS.size > 0) {
                return;
            }
            reveal(BUTTON.dataset.id, true);
        }
    });
    const CLOSE_ON_ESCAPE = (event) => {
        if (event.key === 'Escape' && !DETAIL.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closePopup(true);
        }
    };
    if (EXPLORER) {
        ROOT.addEventListener('keydown', CLOSE_ON_ESCAPE);
    }

    // 크기가 실제로 바뀔 때만 다시 맞춥니다(ResizeObserver의 첫 알림이 끌어 둔 보기를 되돌리지 않게).
    // 방향이 같고 계속 넘치는 크기 변화(모바일 주소창 등)는 이동·배율을 지키고 범위만 다시 잡습니다.
    function sizeLayout() {
        const WIDTH = ROOT.clientWidth;
        ROOT.dataset.layout = WIDTH >= 720 ? 'wide' : 'narrow';
        const VW = VIEW.clientWidth;
        const VH = VIEW.clientHeight;
        if ((FIT_INITIAL || viewMode === 'fit') && (VW === 0 || VH === 0)) {
            return;
        }
        const KEY = `${WIDTH}x${VW}x${VH}`;
        if (KEY === sizeKey) {
            return;
        }
        sizeKey = KEY;
        const WANT = VW > VH * 1.2 ? 'right' : 'down';
        if (!FIXED_LAYOUT && WANT !== orientation) {
            orientation = WANT;
            buildBranch(branch, viewMode === 'fit');
        } else if (viewMode === 'fit') {
            if (FIXED_LAYOUT && !DETAIL.hidden) {
                minScale = fitScale(VW, VH);
                reveal(selected, false, true);
            } else {
                fit();
            }
        } else if (viewMode === 'root') {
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
        if (STATE === 'available') {
            options.onBuy(selected);
        }
    };

    // 시작: 주소의 선택을 읽습니다(이력은 쓰지 않음). 모르는 선택이면 첫 노드로 바로잡습니다.
    const START = NAVIGATION.snapshot();
    const START_ID = START.screen === SCREEN && BY_ID.has(START.item) ? START.item : null;
    selected = START_ID ?? NODES[0].id;
    ROOT.dataset.layout = ROOT.clientWidth >= 720 ? 'wide' : 'narrow';
    orientation = VIEW.clientWidth > VIEW.clientHeight * 1.2 ? 'right' : 'down';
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
                fail(`unknown node ${id}`);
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
                ROOT.removeEventListener('keydown', CLOSE_ON_ESCAPE);
                ROOT.style.removeProperty('--tt-node-size');
                delete ROOT.dataset.explorer;
            }
            ROOT.replaceChildren();
            ROOT.classList.remove('bloom-tech');
            delete ROOT.dataset.layout;
        },
    };
}

export { STATES as TECH_STATES };
