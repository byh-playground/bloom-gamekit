// 정수 비용 격자 위의 길찾기(포털 그래프·유동장·A*)가 걷는 격자입니다. 호출자가 준 통과 판정·칸 비용을 칸마다 한 번만 부르고
// 기억하며, 8방향 이동 규칙(걸음 비용 `stepCost`, 모서리 가로지르기 없음)과 칸 번호 계산의 단일 원본입니다.
// 시간·난수·DOM을 읽지 않고 Map·문자열 키가 없습니다. 통과 판정이 순수하면 같은 호출 순서는 같은 결과를 냅니다.

/** 닿지 못한 칸의 비용 값. */
export const UNREACHED = 0x7fffffff;
/** 칸 비용 1인 두 칸 사이 직선 한 걸음의 비용. */
export const STRAIGHT_COST = 10;
/** 칸 비용 1인 두 칸 사이 대각 한 걸음의 비용. */
export const DIAGONAL_COST = 14;
/** `maxCellCost`의 상한. 칸 비용은 Uint8 기억에 들어갑니다(0은 막힘, 255는 아직 모름). */
export const MAX_CELL_COST = 254;
// 칸 하나에서 이웃으로 가는 8방향입니다. 순서가 곧 동률 규칙이므로 바꾸면 결과가 달라집니다.
export const DIRECTION_COUNT = 8;
export const DIRECTION_DX = Int8Array.of(1, 0, -1, 0, 1, -1, -1, 1);
export const DIRECTION_DY = Int8Array.of(0, 1, 0, -1, 1, 1, -1, -1);
export const DIRECTION_COST = Uint8Array.of(
    STRAIGHT_COST,
    STRAIGHT_COST,
    STRAIGHT_COST,
    STRAIGHT_COST,
    DIAGONAL_COST,
    DIAGONAL_COST,
    DIAGONAL_COST,
    DIAGONAL_COST,
);

// A*의 힙 키가 cost * 2^k + 칸 번호로 정확히 표현되도록 칸 수를 제한합니다(키는 2^53 아래, 비용은 Int32 안).
const MAX_CELLS = 1 << 22;
// 칸 기억: 0 막힘, 1..MAX_CELL_COST 열린 칸의 비용, UNKNOWN 아직 안 물음.
const UNKNOWN = 0xff;
const BLOCKED = 0;
const OPTIONS = [
    'width',
    'height',
    'cellSize',
    'passable',
    'passableEdge',
    'cellCost',
    'maxCellCost',
    'originX',
    'originY',
];
const REVERSE_DIRECTION = Uint8Array.of(2, 3, 0, 1, 6, 7, 4, 5);

/** 격자가 기록해 두는 바뀐 사각형의 최대 개수. 넘치면 기록 전체를 겹치는 하나의 바운딩 사각형으로 합칩니다. */
export const MAX_CHANGED_RECTS = 16;

/**
 * 방향 `direction`으로 비용 `fromCost` 칸에서 `toCost` 칸으로 가는 한 걸음의 비용입니다. 걸음의 앞 절반은 출발 칸, 뒤 절반은
 * 도착 칸 위를 지나므로 기본 비용(직선 10·대각 14)에 두 칸 비용의 평균을 곱합니다. 기본 비용이 짝수라 항상 정수이고, 두 방향이
 * 같은 값이며, 두 칸 비용이 1이면 기본 비용 그대로입니다. 포털 그래프·유동장·A*가 모두 이 식 하나를 씁니다.
 */
export function stepCost(direction, fromCost, toCost) {
    return (DIRECTION_COST[direction] >> 1) * (fromCost + toCost);
}

function positiveNumber(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new RangeError(`PathGrid ${name} must be a positive finite number.`);
    }
    return value;
}

function finiteNumber(value, name) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new RangeError(`PathGrid ${name} must be a finite number.`);
    }
    return value;
}

/**
 * 길찾기가 걷는 격자입니다. 칸 번호는 행 우선(`row * cols + col`)이고, 칸의 통과 여부는 칸 중심 좌표로 호출자의
 * `passable`을 한 번 불러 기억합니다. 장애물이 바뀌면 `invalidate()`로 기억을 비우거나, 바뀐 곳만 `invalidateRect()`로 비웁니다.
 */
export class PathGrid {
    /** 칸 한 변의 크기(좌표와 같은 단위). */
    cellSize;
    /** 칸 (0, 0)의 좌표 원점. */
    originX;
    originY;
    /** 열·행·총 칸 수. 칸 수는 `ceil(크기 / cellSize)`입니다. */
    cols;
    rows;
    size;
    /** 칸 비용의 상한(기본 1). 포털 그래프·A*가 값의 범위를 이것으로 확인합니다. */
    maxCellCost;
    /** 통과 판정을 비운 횟수. 이 격자 위에 만든 길찾기 결과가 낡았는지 알아보는 표식입니다. */
    revision = 0;

    #passable;
    #cellCost;
    #open;
    #passableEdge;
    #edgeKnown;
    #edgeOpen;
    // 마지막 takeChangedRects 이후 바뀐 사각형: 칸 좌표 [minCol, minRow, maxCol, maxRow] 네 정수씩, 기록 순서대로.
    #changed = new Int32Array(MAX_CHANGED_RECTS * 4);
    #changedCount = 0;

    constructor(options) {
        if (options === null || typeof options !== 'object') {
            throw new TypeError('PathGrid options must be an object.');
        }
        for (const KEY of Object.keys(options)) {
            if (!OPTIONS.includes(KEY)) {
                throw new TypeError(`PathGrid has an unknown option: ${KEY}`);
            }
        }
        if (typeof options.passable !== 'function') {
            throw new TypeError('PathGrid passable must be a function.');
        }
        if (options.passableEdge != null && typeof options.passableEdge !== 'function') {
            throw new TypeError('PathGrid passableEdge must be a function.');
        }
        this.cellSize = positiveNumber(options.cellSize, 'cellSize');
        this.originX = finiteNumber(options.originX ?? 0, 'originX');
        this.originY = finiteNumber(options.originY ?? 0, 'originY');
        this.cols = Math.ceil(positiveNumber(options.width, 'width') / this.cellSize);
        this.rows = Math.ceil(positiveNumber(options.height, 'height') / this.cellSize);
        this.size = this.cols * this.rows;
        if (this.size > MAX_CELLS) {
            throw new RangeError(
                `PathGrid would need more than ${MAX_CELLS} cells; use a larger cellSize.`,
            );
        }
        if (options.cellCost != null && typeof options.cellCost !== 'function') {
            throw new TypeError('PathGrid cellCost must be a function.');
        }
        this.maxCellCost = options.maxCellCost ?? 1;
        if (
            !Number.isInteger(this.maxCellCost) ||
            this.maxCellCost < 1 ||
            this.maxCellCost > MAX_CELL_COST
        ) {
            throw new RangeError(
                `PathGrid maxCellCost must be an integer in [1, ${MAX_CELL_COST}].`,
            );
        }
        if (options.cellCost != null && options.maxCellCost == null) {
            throw new TypeError('PathGrid cellCost needs maxCellCost.');
        }
        this.#passable = options.passable;
        this.#cellCost = options.cellCost ?? null;
        this.#open = new Uint8Array(this.size).fill(UNKNOWN);
        this.#passableEdge = options.passableEdge ?? null;
        this.#edgeKnown = this.#passableEdge ? new Uint8Array(this.size) : null;
        this.#edgeOpen = this.#passableEdge ? new Uint8Array(this.size) : null;
    }

    /** 좌표가 든 칸의 번호. 격자 밖은 가장자리 칸으로 자릅니다. 좌표는 NaN이 아니어야 합니다. */
    cellAt(x, y) {
        const COL = Math.min(
                this.cols - 1,
                Math.max(0, Math.floor((x - this.originX) / this.cellSize)),
            ),
            ROW = Math.min(
                this.rows - 1,
                Math.max(0, Math.floor((y - this.originY) / this.cellSize)),
            );
        return ROW * this.cols + COL;
    }

    colOf(cell) {
        return cell % this.cols;
    }

    rowOf(cell) {
        return Math.floor(cell / this.cols);
    }

    /** 칸 중심의 좌표. */
    centerX(cell) {
        return this.originX + ((cell % this.cols) + 0.5) * this.cellSize;
    }

    centerY(cell) {
        return this.originY + (Math.floor(cell / this.cols) + 0.5) * this.cellSize;
    }

    /** 칸이 통과 가능한지. 처음 물으면 `passable(centerX, centerY, cell)`을 한 번 부르고 기억합니다. 격자 밖 번호는 false. */
    isOpen(cell) {
        let cost = this.#open[cell];
        if (cost === UNKNOWN) {
            cost = this.#remember(cell);
        }
        // 격자 밖 번호는 undefined라 false입니다.
        return cost > BLOCKED;
    }

    /**
     * 칸의 비용: 막힌 칸·격자 밖 번호는 0, 열린 칸은 1 이상 `maxCellCost` 이하의 정수. 처음 물으면 `passable`을, 열렸으면
     * `cellCost(centerX, centerY, cell)`(없으면 1)를 한 번 부르고 기억합니다. `cellCost`가 범위 밖 값을 주면 `RangeError`.
     */
    costOf(cell) {
        let cost = this.#open[cell];
        if (cost === UNKNOWN) {
            cost = this.#remember(cell);
        }
        return cost > BLOCKED ? cost : BLOCKED;
    }

    #remember(cell) {
        const X = this.centerX(cell),
            Y = this.centerY(cell);
        let cost = BLOCKED;
        if (this.#passable(X, Y, cell)) {
            cost = this.#cellCost === null ? 1 : this.#cellCost(X, Y, cell);
            if (!(Number.isInteger(cost) && cost >= 1 && cost <= this.maxCellCost)) {
                throw new RangeError(
                    `PathGrid cellCost must return an integer in [1, ${this.maxCellCost}]; got ${cost}.`,
                );
            }
        }
        this.#open[cell] = cost;
        return cost;
    }

    /**
     * (col, row)에서 방향 `direction`(0..7)으로 한 걸음 갈 수 있으면 이웃 칸 번호, 아니면 -1. 이웃이 격자 밖이거나
     * 막혔거나, 대각이면서 두 직교 이웃 중 하나가 막힌 경우(모서리 가로지르기 금지)입니다.
     */
    stepCell(col, row, direction) {
        const DX = DIRECTION_DX[direction],
            DY = DIRECTION_DY[direction],
            NX = col + DX,
            NY = row + DY;
        if (NX < 0 || NY < 0 || NX >= this.cols || NY >= this.rows) {
            return -1;
        }
        const NEXT = NY * this.cols + NX;
        if (!this.isOpen(NEXT)) {
            return -1;
        }
        if (
            DX !== 0 &&
            DY !== 0 &&
            (!this.isOpen(row * this.cols + NX) || !this.isOpen(NY * this.cols + col))
        ) {
            return -1;
        }
        if (this.#passableEdge) {
            const CURRENT = row * this.cols + col,
                BIT = 1 << direction;
            if (!(this.#edgeKnown[CURRENT] & BIT)) {
                const REVERSE = 1 << REVERSE_DIRECTION[direction];
                const OPEN = this.#passableEdge(
                    this.centerX(CURRENT),
                    this.centerY(CURRENT),
                    this.centerX(NEXT),
                    this.centerY(NEXT),
                    CURRENT,
                    NEXT,
                );
                this.#edgeKnown[CURRENT] |= BIT;
                this.#edgeKnown[NEXT] |= REVERSE;
                if (OPEN) {
                    this.#edgeOpen[CURRENT] |= BIT;
                    this.#edgeOpen[NEXT] |= REVERSE;
                }
            }
            if (!(this.#edgeOpen[CURRENT] & BIT)) {
                return -1;
            }
        }
        return NEXT;
    }

    /** 통과 판정의 기억을 비우고 `revision`을 올립니다. 장애물이 바뀐 뒤에 부릅니다. */
    invalidate() {
        this.#open.fill(UNKNOWN);
        this.#edgeKnown?.fill(0);
        this.#edgeOpen?.fill(0);
        this.revision++;
        // 전체가 바뀐 것으로 기록합니다: 앞선 기록은 이 사각형에 포함되므로 하나로 대체합니다.
        this.#changedCount = 0;
        this.#recordChange(0, 0, this.cols - 1, this.rows - 1);
    }

    /**
     * 월드 좌표 사각형 [minX, maxX] × [minY, maxY]에 걸친 칸(경계가 칸 경계에 정확히 닿으면 그 너머 칸도 포함)의 통과 판정
     * 기억만 비우고 `revision`을 올립니다. 이 칸들과 맞닿은 한 겹 칸의 변 판정(`passableEdge`)도 함께 비웁니다. 격자 밖으로
     * 나간 부분은 자르고, 격자와 전혀 겹치지 않으면 아무것도 하지 않습니다(`revision`도 그대로). 비운 칸 범위는
     * `takeChangedRects`로 가져갈 수 있게 기록합니다. 좌표가 유한한 수가 아니거나 min이 max보다 크면 `RangeError`.
     */
    invalidateRect(minX, minY, maxX, maxY) {
        for (const VALUE of [minX, minY, maxX, maxY]) {
            if (typeof VALUE !== 'number' || !Number.isFinite(VALUE)) {
                throw new RangeError('PathGrid.invalidateRect needs finite numbers.');
            }
        }
        if (minX > maxX || minY > maxY) {
            throw new RangeError('PathGrid.invalidateRect needs min <= max.');
        }
        const COL0 = Math.max(0, Math.floor((minX - this.originX) / this.cellSize)),
            COL1 = Math.min(this.cols - 1, Math.floor((maxX - this.originX) / this.cellSize)),
            ROW0 = Math.max(0, Math.floor((minY - this.originY) / this.cellSize)),
            ROW1 = Math.min(this.rows - 1, Math.floor((maxY - this.originY) / this.cellSize));
        if (COL0 > COL1 || ROW0 > ROW1) {
            return;
        }
        for (let row = ROW0; row <= ROW1; row++) {
            this.#open.fill(UNKNOWN, row * this.cols + COL0, row * this.cols + COL1 + 1);
        }
        if (this.#passableEdge) {
            // 변은 두 칸이 나눠 기억하므로 바깥 한 겹의 칸에 남은 변 기억도 비웁니다.
            const EDGE_COL0 = Math.max(0, COL0 - 1),
                EDGE_COL1 = Math.min(this.cols - 1, COL1 + 1);
            for (let row = Math.max(0, ROW0 - 1); row <= Math.min(this.rows - 1, ROW1 + 1); row++) {
                this.#edgeKnown.fill(
                    0,
                    row * this.cols + EDGE_COL0,
                    row * this.cols + EDGE_COL1 + 1,
                );
                this.#edgeOpen.fill(
                    0,
                    row * this.cols + EDGE_COL0,
                    row * this.cols + EDGE_COL1 + 1,
                );
            }
        }
        this.revision++;
        this.#recordChange(COL0, ROW0, COL1, ROW1);
    }

    /** 마지막으로 가져간 뒤 기록된 바뀐 사각형의 개수(0..`MAX_CHANGED_RECTS`). */
    get changedRectCount() {
        return this.#changedCount;
    }

    /**
     * 마지막으로 가져간 뒤 바뀐 칸 사각형을 `out`(길이 `4 * MAX_CHANGED_RECTS` 이상의 Int32Array)에
     * `[minCol, minRow, maxCol, maxRow]`(양끝 포함) 네 정수씩 기록 순서대로 쓰고 개수를 돌려준 뒤 기록을 비웁니다.
     * 소비자는 하나라고 가정합니다(두 곳이 가져가면 나중 쪽은 놓칩니다). `invalidate()`가 비운 경우는 격자 전체 한 개입니다.
     * @param {Int32Array} out
     */
    takeChangedRects(out) {
        if (!(out instanceof Int32Array) || out.length < MAX_CHANGED_RECTS * 4) {
            throw new TypeError(
                `PathGrid.takeChangedRects needs an Int32Array of at least ${MAX_CHANGED_RECTS * 4}.`,
            );
        }
        const COUNT = this.#changedCount;
        out.set(this.#changed.subarray(0, COUNT * 4));
        this.#changedCount = 0;
        return COUNT;
    }

    // 기록 규칙(호출 순서에만 의존): 이미 기록된 사각형에 완전히 들어가면 버리고, 아니면 뒤에 붙입니다.
    // 가득 차면 기록 전체와 새 사각형을 하나의 바운딩 사각형으로 합칩니다.
    #recordChange(minCol, minRow, maxCol, maxRow) {
        const LIST = this.#changed;
        for (let i = 0; i < this.#changedCount * 4; i += 4) {
            if (
                LIST[i] <= minCol &&
                LIST[i + 1] <= minRow &&
                LIST[i + 2] >= maxCol &&
                LIST[i + 3] >= maxRow
            ) {
                return;
            }
        }
        if (this.#changedCount < MAX_CHANGED_RECTS) {
            const AT = this.#changedCount++ * 4;
            LIST[AT] = minCol;
            LIST[AT + 1] = minRow;
            LIST[AT + 2] = maxCol;
            LIST[AT + 3] = maxRow;
            return;
        }
        let x0 = minCol,
            y0 = minRow,
            x1 = maxCol,
            y1 = maxRow;
        for (let i = 0; i < LIST.length; i += 4) {
            x0 = Math.min(x0, LIST[i]);
            y0 = Math.min(y0, LIST[i + 1]);
            x1 = Math.max(x1, LIST[i + 2]);
            y1 = Math.max(y1, LIST[i + 3]);
        }
        LIST[0] = x0;
        LIST[1] = y0;
        LIST[2] = x1;
        LIST[3] = y1;
        this.#changedCount = 1;
    }

    /**
     * 가장 가까운 통과 가능한 칸. `cell` 자신이 열려 있으면 그 칸이고, 아니면 정사각 고리를 `maxRing`까지 넓히며 찾습니다.
     * 같은 고리 안의 동률은 훑는 순서(행 오름차순, 행 안에서 열 오름차순)에서 먼저인 칸입니다. 없으면 -1.
     */
    nearestOpen(cell, maxRing = 12) {
        if (!(cell >= 0 && cell < this.size)) {
            return -1;
        }
        if (this.isOpen(cell)) {
            return cell;
        }
        const COL = cell % this.cols,
            ROW = (cell - COL) / this.cols;
        for (let ring = 1; ring <= maxRing; ring++) {
            let best = -1,
                bestD = Infinity;
            for (let dy = -ring; dy <= ring; dy++) {
                const NY = ROW + dy;
                if (NY < 0 || NY >= this.rows) {
                    continue;
                }
                // 고리의 첫·마지막 행은 모든 칸, 그 사이 행은 양 끝 칸만 봅니다.
                const STRIDE = dy === -ring || dy === ring ? 1 : 2 * ring;
                for (let dx = -ring; dx <= ring; dx += STRIDE) {
                    const NX = COL + dx;
                    if (NX < 0 || NX >= this.cols) {
                        continue;
                    }
                    const NEXT = NY * this.cols + NX,
                        D = dx * dx + dy * dy;
                    if (D < bestD && this.isOpen(NEXT)) {
                        best = NEXT;
                        bestD = D;
                    }
                }
            }
            if (best >= 0) {
                return best;
            }
        }
        return -1;
    }

    /**
     * (x, y)에서 중심까지의 거리가 `innerRadius` 이상 `outerRadius` 이하이고 통과 가능한 칸을 `out`(먼저 비움)에 행 우선으로
     * 채웁니다. `accept(centerX, centerY, cell)`을 주면 그것도 통과한 칸만 남깁니다(예: 목표가 보이는 칸). 목표 영역의
     * 여유(칸 대각선의 절반 등)를 더하는 것은 호출자의 몫입니다.
     */
    openCellsWithin(x, y, outerRadius, innerRadius = 0, accept = null, out = []) {
        out.length = 0;
        const COL0 = Math.max(0, Math.floor((x - outerRadius - this.originX) / this.cellSize)),
            COL1 = Math.min(
                this.cols - 1,
                Math.floor((x + outerRadius - this.originX) / this.cellSize),
            ),
            ROW0 = Math.max(0, Math.floor((y - outerRadius - this.originY) / this.cellSize)),
            ROW1 = Math.min(
                this.rows - 1,
                Math.floor((y + outerRadius - this.originY) / this.cellSize),
            );
        for (let row = ROW0; row <= ROW1; row++) {
            for (let col = COL0; col <= COL1; col++) {
                const CELL = row * this.cols + col,
                    CX = this.centerX(CELL),
                    CY = this.centerY(CELL),
                    D = Math.hypot(CX - x, CY - y);
                if (D > outerRadius || D < innerRadius || !this.isOpen(CELL)) {
                    continue;
                }
                if (accept !== null && !accept(CX, CY, CELL)) {
                    continue;
                }
                out.push(CELL);
            }
        }
        return out;
    }
}
