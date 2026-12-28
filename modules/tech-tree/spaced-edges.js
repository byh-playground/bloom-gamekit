class SpacedEdges {
    static fail(message) {
        throw new Error('tech-tree spaced edges: ' + message);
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
        const GROUPS = new Map();
        const ENDS = edges.map(() => []);

        function add(node, side, other, edge, which) {
            if (!GROUPS.has(node)) {
                GROUPS.set(
                    node,
                    SIDES.map(() => []),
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
                const ALONG = side % 2 === 0 ? 'y' : 'x';
                const ACROSS = ALONG === 'x' ? 'y' : 'x';
                group.sort(
                    (a, b) => a.other[ALONG] - b.other[ALONG] || a.other[ACROSS] - b.other[ACROSS] || a.edge - b.edge,
                );
                group.forEach(({ edge, which }, index) => {
                    const OFFSET = Math.ceil(size / 2 + (index - (group.length - 1) / 2) * spacing);
                    if (OFFSET < cornerMargin || OFFSET > size - cornerMargin) {
                        SpacedEdges.fail(
                            'too many ' + SIDES[side] + ' ports on node ' + ID + ' for the requested clearance',
                        );
                    }
                    const PORTS = [
                        [X + size, Y + OFFSET],
                        [X + OFFSET, Y + size],
                        [X, Y + OFFSET],
                        [X + OFFSET, Y],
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
            (p, i) =>
                i === 0 ||
                i === points.length - 1 ||
                !(
                    (points[i - 1][0] === p[0] && p[0] === points[i + 1][0]) ||
                    (points[i - 1][1] === p[1] && p[1] === points[i + 1][1])
                ),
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
                hi: Math.max(START[AXIS], end[AXIS]),
            };
        });
    }

    static cleanGeometry(routes, spacing, boxes, step) {
        const SEGMENTS = routes.map(({ points }) => SpacedEdges.segmentRecords(points));
        const CROSSES = [];
        const MIN_CLEARANCE = spacing / step;
        for (let i = 0; i < routes.length; i += 1) {
            const ROUTE = routes[i];
            const RESERVED = boxes.filter(({ id }) => id !== ROUTE.from && id !== ROUTE.to);
            for (const SEGMENT of SEGMENTS[i]) {
                for (const BOX of RESERVED) {
                    const MAIN = SEGMENT.axis === 0 ? BOX.x : BOX.y;
                    const CROSS = SEGMENT.axis === 0 ? BOX.y : BOX.x;
                    if (
                        SEGMENT.lo <= MAIN + BOX.size &&
                        SEGMENT.hi >= MAIN &&
                        SEGMENT.fixed >= CROSS &&
                        SEGMENT.fixed <= CROSS + BOX.size
                    ) {
                        return null;
                    }
                }
            }
            for (let j = i + 1; j < routes.length; j += 1) {
                for (const A of SEGMENTS[i]) {
                    for (const B of SEGMENTS[j]) {
                        if (A.axis === B.axis) {
                            if (
                                Math.min(A.hi, B.hi) >= Math.max(A.lo, B.lo) &&
                                Math.abs(A.fixed - B.fixed) < MIN_CLEARANCE
                            ) {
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
                            return null; // 접점·모서리는 교차가 아니라 거짓 갈림길로 보입니다.
                        }
                        const POINT = A.axis === 0 ? [B.fixed, A.fixed] : [A.fixed, B.fixed];
                        CROSSES.push({
                            first: i,
                            second: j,
                            point: [POINT[0] * step, POINT[1] * step],
                            firstRoom: FIRST_ROOM * step,
                            secondRoom: SECOND_ROOM * step,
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
                    x * rows + Math.min(rows, Y + SIZE + NODE_MARGIN),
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
            SpacedEdges.addOwner(PHYSICAL, axisCell(x, y, axis), owner);
            for (let offset = -MIN_SPACE + 1; offset < MIN_SPACE; offset += 1) {
                for (let along = -ALONG_PAD; along <= ALONG_PAD; along += 1) {
                    const XX = x + (axis === 0 ? along : offset);
                    const YY = y + (axis === 0 ? offset : along);
                    if (XX >= 0 && XX < COLUMNS && YY >= 0 && YY < ROWS) {
                        SpacedEdges.addOwner(CLAIMED, axisCell(XX, YY, axis), owner);
                    }
                }
            }
        }

        function corner(x, y, owner) {
            for (let xx = Math.max(0, x - CORNER_RADIUS); xx <= Math.min(COLUMNS - 1, x + CORNER_RADIUS); xx += 1) {
                for (let yy = Math.max(0, y - CORNER_RADIUS); yy <= Math.min(ROWS - 1, y + CORNER_RADIUS); yy += 1) {
                    SpacedEdges.addOwner(CORNERS, xx * ROWS + yy, owner);
                }
            }
        }

        // 포트의 짧은 직선도 미리 확보해 나중에 그리는 선이 앞선 연결과 합쳐지지 않게 합니다.
        ends.forEach((pair, index) => {
            for (const { point: POINT, side: SIDE } of pair) {
                for (let n = 0; n <= LEAD; n += 1) {
                    const [X, Y] = SpacedEdges.outward(POINT, SIDE, n);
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
            const START = SpacedEdges.outward(FROM.point, FROM.side, LEAD);
            const END = SpacedEdges.outward(TO.point, TO.side, LEAD);
            const START_AXIS = FROM.side % 2;
            const END_AXIS = TO.side % 2;
            if (
                ![START, END].every(([x, y]) => x >= 0 && x < COLUMNS && y >= 0 && y < ROWS && OPEN[x * ROWS + y] === 1)
            ) {
                return null;
            }
            const HEAD = axisCell(START[0], START[1], START_AXIS);
            const PENDING = new Frontier();
            COST.fill(Infinity);
            COST[HEAD] = 0;
            BACK[HEAD] = -1;
            PENDING.push(HEAD, 0, SpacedEdges.magnitude(START, END) * STEP);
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
                if (
                    X === END[0] &&
                    Y === END[1] &&
                    (AXIS === END_AXIS || !SpacedEdges.otherOwner(PHYSICAL, axisCell(X, Y, END_AXIS), OWNER))
                ) {
                    hit = STATE;
                    break;
                }
                for (let side = 0; side < SIDES.length; side += 1) {
                    const AX = side % 2;
                    const [DX, DY] = DIRECTIONS[side];
                    const XX = X + DX;
                    const YY = Y + DY;
                    const NEXT_CELL = XX * ROWS + YY;
                    if (!OPEN[NEXT_CELL] || SpacedEdges.otherOwner(CORNERS, NEXT_CELL, OWNER)) {
                        continue;
                    }
                    const NEXT = NEXT_CELL * 2 + AX;
                    if (
                        SpacedEdges.otherOwner(CLAIMED, CELL * 2 + AX, OWNER) ||
                        SpacedEdges.otherOwner(CLAIMED, NEXT, OWNER)
                    ) {
                        continue;
                    }
                    const TURNS = AXIS !== AX;
                    if (TURNS && SpacedEdges.otherOwner(PHYSICAL, CELL * 2 + AX, OWNER)) {
                        continue;
                    }
                    const CROSSES = SpacedEdges.otherOwner(PHYSICAL, NEXT_CELL * 2 + 1 - AX, OWNER);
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
            const POINTS = SpacedEdges.simplify([FROM.point, ...PATH.reverse(), TO.point]);
            for (const SEGMENT of SpacedEdges.segmentRecords(POINTS)) {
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
        const CHOICES = new Map();
        for (const { from: FROM, to: TO, fromSide: FROM_SIDE, toSide: TO_SIDE } of ports) {
            const SIDES_FOR_EDGE = [SIDES.indexOf(FROM_SIDE), SIDES.indexOf(TO_SIDE)];
            const KEY = JSON.stringify([FROM, TO]);
            if (SIDES_FOR_EDGE.includes(-1) || CHOICES.has(KEY)) {
                SpacedEdges.fail('invalid or repeated port override for ' + FROM + ' → ' + TO);
            }
            CHOICES.set(KEY, SIDES_FOR_EDGE);
        }

        const USED = new Set();
        const RESULT = edges.map(({ from, to }) => {
            const START = positions.get(from);
            const END = positions.get(to);
            const KEY = JSON.stringify([from, to]);
            if (!START || !END || from === to || USED.has(KEY)) {
                SpacedEdges.fail('invalid or repeated edge ' + from + ' → ' + to);
            }
            USED.add(KEY);
            const CHOICE = CHOICES.get(KEY);
            CHOICES.delete(KEY);
            return { from, to, sides: CHOICE ?? SpacedEdges.automaticSides(START, END) };
        });
        if (CHOICES.size !== 0) {
            SpacedEdges.fail('port override names an edge not present in the layout');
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
        if (
            VALUES.some((value) => !Number.isSafeInteger(value) || value < 0) ||
            nodeSize < 16 ||
            width <= nodeSize ||
            height <= nodeSize ||
            !Number.isSafeInteger(minSpacing) ||
            minSpacing <= 0
        ) {
            SpacedEdges.fail(
                'expected positive integer layout dimensions, node size ≥ 16, integer positions and clearance',
            );
        }
        if (ENTRIES.some(([, point]) => point.x + nodeSize > width || point.y + nodeSize > height)) {
            SpacedEdges.fail('node outside the layout');
        }
        const STEP = VALUES.every((value) => value % 2 === 0) ? 2 : 1;
        const SIZE = nodeSize / STEP;
        const COLUMNS = width / STEP + 1;
        const ROWS = height / STEP + 1;
        if (ROWS * COLUMNS > MAX_GRID_CELLS) {
            SpacedEdges.fail('routing grid too large');
        }
        const PLACES = new Map(ENTRIES.map(([id, p]) => [id, { x: p.x / STEP, y: p.y / STEP }]));
        const INPUT = SpacedEdges.inputEdges(edges, ports, PLACES);
        const ENDS = SpacedEdges.endpoints(INPUT, PLACES, SIZE, Math.ceil(minSpacing / STEP), Math.ceil(8 / STEP));
        const ORDER = INPUT.map((_, index) => index);
        const DISTANCE = ORDER.map((i) => SpacedEdges.magnitude(ENDS[i][0].point, ENDS[i][1].point));
        const LOCAL_FIRST = [...ORDER].sort((a, b) => DISTANCE[a] - DISTANCE[b]);
        const LONG_FIRST = [...ORDER].sort((a, b) => DISTANCE[b] - DISTANCE[a]);
        const BOXES = [...PLACES].map(([id, p]) => ({ id, ...p, size: SIZE }));
        const OPEN = SpacedEdges.makeGrid(COLUMNS, ROWS, BOXES, STEP);
        const GRID = { open: OPEN, rows: ROWS, columns: COLUMNS, step: STEP, spacing: minSpacing };
        let seed = 2026;
        for (let attempt = 0; attempt < RETRIES; attempt += 1) {
            const LONG_OR_LOCAL = [LOCAL_FIRST, LONG_FIRST, ORDER][attempt];
            const NEXT_ORDER = LONG_OR_LOCAL ?? [...ORDER];
            if (!LONG_OR_LOCAL) {
                for (let i = NEXT_ORDER.length - 1; i > 0; i -= 1) {
                    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                    const J = seed % (i + 1);
                    [NEXT_ORDER[i], NEXT_ORDER[J]] = [NEXT_ORDER[J], NEXT_ORDER[i]];
                }
            }
            const ROUTES_ON_GRID = SpacedEdges.attemptRoutes(INPUT, ENDS, NEXT_ORDER, GRID);
            if (!ROUTES_ON_GRID) {
                continue;
            }
            const CROSSES = SpacedEdges.cleanGeometry(ROUTES_ON_GRID, minSpacing, BOXES, STEP);
            if (!CROSSES) {
                continue;
            }
            const ROUTES = ROUTES_ON_GRID.map(({ from, to, points }) => ({
                from,
                to,
                points: points.map(([x, y]) => [x * STEP, y * STEP]),
            }));
            return { routes: ROUTES, crossings: CROSSES, minSpacing };
        }
        SpacedEdges.fail('routes cannot maintain clearance; increase the space around nodes or change edge port sides');
    }

    static gapsFor(plan, scale, selected) {
        const GAPS = new Map();
        const HALF_GAP = Math.max(0, Math.min(2.7, (plan.minSpacing * scale - 1.5) / 2)) / scale;
        const RELATED = plan.routes.map(({ from, to }) => from === selected || to === selected);
        for (const {
            first: FIRST,
            second: SECOND,
            point: POINT,
            firstRoom: FIRST_ROOM,
            secondRoom: SECOND_ROOM,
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
                        length: to - from,
                    });
                }
            };
            const CUTS = gaps
                .filter((gap) =>
                    DX
                        ? gap.y === Y && gap.x >= Math.min(PX, X) && gap.x <= Math.max(PX, X)
                        : gap.x === X && gap.y >= Math.min(PY, Y) && gap.y <= Math.max(PY, Y),
                )
                .map((gap) => ({
                    distance: Math.abs(gap.x - PX) + Math.abs(gap.y - PY),
                    radius: gap.radius,
                }))
                .sort((a, b) => a.distance - b.distance);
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
            const AT_NODE = SpacedEdges.samePoint(SPAN.to, destination);
            // The selected node's 2px outline and 1px offset scale with the world.
            const INSET = TIP_GAP + (AT_NODE && selectedTarget ? 3 : 0);
            const LENGTH = Math.min(IDEAL_LENGTH, SPAN.length - INSET - START_GAP);
            if (LENGTH < MIN_HEAD) {
                continue;
            }
            const {
                dx: DX,
                dy: DY,
                to: [END_X, END_Y],
            } = SPAN;
            const X = END_X - DX * INSET;
            const Y = END_Y - DY * INSET;
            const BASE_X = X - DX * LENGTH;
            const BASE_Y = Y - DY * LENGTH;
            const HALF_WIDTH = Math.min((active ? 2.5 : 2.1) / scale, Math.max(1.15 / scale, LENGTH * 0.5));
            const AFTER = spans[i + 1];
            // Keep an inline direction cue connected through the next turn. At a node or
            // a crossing gap, end the shaft at the base so it cannot project past the tip.
            if (!AFTER || !SpacedEdges.samePoint(SPAN.to, AFTER.from)) {
                const OVERLAP = 0.15 / scale;
                SPAN.to = [BASE_X + DX * OVERLAP, BASE_Y + DY * OVERLAP];
            }
            return (
                'M' +
                X +
                ' ' +
                Y +
                'L' +
                (BASE_X - DY * HALF_WIDTH) +
                ' ' +
                (BASE_Y + DX * HALF_WIDTH) +
                'L' +
                (BASE_X + DY * HALF_WIDTH) +
                ' ' +
                (BASE_Y - DX * HALF_WIDTH) +
                'Z'
            );
        }
        return '';
    }

    static drawShaft(spans) {
        let path = '';
        let previous = null;
        for (const { from: FROM, to: TO } of spans) {
            if (!previous || !SpacedEdges.samePoint(previous, FROM)) {
                path += 'M' + FROM.join(' ');
            }
            path += 'L' + TO.join(' ');
            previous = TO;
        }
        return path;
    }

    /** Draw the crossing gaps and fit each directional head inside one visible straight run. */
    static edgeGraphics(plan, { scale = 1, selected } = {}) {
        if (!Number.isFinite(scale) || scale <= 0) {
            SpacedEdges.fail('expected positive edge display scale');
        }
        const GAPS = SpacedEdges.gapsFor(plan, scale, selected);
        return plan.routes.map(({ from, to, points }, index) => {
            const SPANS = SpacedEdges.visibleSpans(points, GAPS.get(index) ?? []);
            const ACTIVE = from === selected || to === selected;
            const ARROW = SpacedEdges.drawArrow(SPANS, points.at(-1), scale, ACTIVE, to === selected);
            return { path: SpacedEdges.drawShaft(SPANS), arrow: ARROW, active: ACTIVE };
        });
    }
}
const PLAN_SPACED_EDGES = SpacedEdges.planSpacedEdges;
const EDGE_GRAPHICS = SpacedEdges.edgeGraphics;
export { PLAN_SPACED_EDGES as planSpacedEdges, EDGE_GRAPHICS as edgeGraphics };
const SIDES = ['right', 'bottom', 'left', 'top'];
const DIRECTIONS = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
];
const MAX_GRID_CELLS = 1_500_000;
const RETRIES = 12;

// Lexicographic order keeps equal-cost routes stable across browsers and refreshes.
class Frontier {
    states = [];
    costs = [];
    priorities = [];
    cost = 0;

    earlier(a, b, c, index) {
        const PRIORITY = this.priorities[index];
        const COST = this.costs[index];
        return a < PRIORITY || (a === PRIORITY && (b < COST || (b === COST && c < this.states[index])));
    }

    move(from, to) {
        this.priorities[to] = this.priorities[from];
        this.costs[to] = this.costs[from];
        this.states[to] = this.states[from];
    }

    push(state, cost, priority) {
        let index = this.states.length;
        while (index > 0) {
            const PARENT = (index - 1) >> 1;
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
            if (
                RIGHT < this.states.length &&
                this.earlier(this.priorities[RIGHT], this.costs[RIGHT], this.states[RIGHT], child)
            ) {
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
}
