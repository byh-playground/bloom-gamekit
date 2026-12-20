# pathfield

**대표 사례:** [rally-frontier `src/sim/navigation-field.js`](https://github.com/byh-playground/rally-frontier/blob/main/src/sim/navigation-field.js) (2026-12-19 main 확인)

## 언제 쓰나

- **여러 유닛이 같은 목표로 길을 찾을 때**: `PortalGraph`의 목표 보관소(`goal`·`setGoal`)가 돌려주는 `FlowField` 하나를 나눠 쓰고, 유닛은 자기 칸에서 비용이 줄어드는 쪽으로 내려갑니다(`descend`).
- **유닛 하나의 경로**(영웅 복귀처럼 목표를 혼자 쓰는 이동): `RouteFinder`(A\*)로 웨이포인트를 한 번 찾고 `advance`로 따라갑니다.
- 장애물이 바뀌면 바뀐 칸만 다시 만들고 싶을 때(`invalidateRect`). 결정론이라 롤백 시뮬 안에서 씁니다.
- 지형마다 지나는 데 걸리는 시간이 다를 때(물·진흙): 칸 비용(`cellCost`)을 주면 유동장·A\*가 **더 빨리 도착하는 길**을 고릅니다. 가까운 다리는 쓰고, 멀리 돌아가는 쪽이 늦으면 물을 건넙니다.

## 쓰는 모양

```js
// rally-frontier/src/sim/navigation-field.js (줄임)
const { PathGrid, PortalGraph, RouteFinder, UNREACHED } = RallyGamekit;
this.grid = new PathGrid({
    width,
    height,
    cellSize: CELL,
    passable: (x, y, cell) =>
        nav.field.pointClearanceBand(x, y, radius, radius + GOAL_MARGIN) !== 0,
});
this.graph = new PortalGraph(this.grid);
this.routes = new RouteFinder(this.grid);

// 같은 목표의 여러 유닛
let field = graph.goal(keyA, keyB) || graph.setGoal(keyA, keyB, this.goalSources(goal));
const start = grid.nearestOpen(grid.cellAt(x, y));
if (start >= 0 && field.distance(start) !== UNREACHED)
    path = field.descend(start, LOOKAHEAD, DESCENT);

// 유닛 하나의 경로 (rally-frontier/src/sim/navigation-paths.js)
index = finder.advance(route.cells, route.index, u.x, u.y, RoutePath.REACH, clear);
```

## 쓰지 말아야 할 때

| 이런 일                                                       | 대신                                                                                             |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 언제 유동장 대신 직선으로 갈지, 목표를 얼마나 둘지(이동 정책) | 게임이 정합니다. 모듈에 넣지 않습니다                                                            |
| 방향마다 다른 비용(오르막만 느림 등)                          | 없습니다. 칸 비용은 두 방향이 같은 값입니다(아래 [칸 비용](#칸-비용))                            |
| 벽에 미끄러지는 실제 이동·유닛끼리 충돌                       | [geometry](../geometry/README.md) `SurfaceMotion`, [contact-solver](../contact-solver/README.md) |

## 상세

정수 비용 격자 위의 **청크 + 포털 계층 길찾기**입니다. `PortalGraph`가 격자를 청크로 나눠 청크 경계의 포털 노드와 연결 성분을 두고, 장애물이 바뀌면 바뀐 청크만 다시 만듭니다. 그 위의 목표 보관소(`goal`·`setGoal`)가 돌려주는 `FlowField`는 목표(여러 칸일 수 있음)까지의 걸음 비용을 유닛이 물은 청크만 계산해 주고, 유닛은 자기 칸에서 비용이 줄어드는 쪽으로 걸어 내려갑니다. 유닛마다 경로를 만들거나 들고 있지 않으므로 같은 목표로 가는 유닛이 많을수록 유동장 하나를 나눠 쓰는 쪽이 싸집니다. 시간·난수·DOM을 읽지 않고 같은 호출 순서는 같은 결과를 냅니다. 외부 import가 없는 단일 번들(`dist/pathfield.js`)입니다.

유닛 **하나가 한 번** 가는 길(영웅 복귀처럼 목표를 혼자 쓰는 이동)은 같은 격자 위의 A\* `RouteFinder`로 한 번 찾아 웨이포인트(칸 번호 배열)로 유닛 상태에 저장하고, 따라가기는 인덱스 하나로 합니다. 유동장과 비용·통과 규칙이 같습니다.

이 모듈은 **격자 위의 메커니즘만** 줍니다. 다음은 담지 않습니다.

- 어디로 갈지, 언제 유동장을 쓰고 언제 직선으로 갈지(가까우면 광선 등), 목표를 얼마나 오래 둘지(고정 목표는 오래, 추격 목표는 틱마다 등), 내려가는 칸 중 무엇을 목표점으로 고를지는 게임이 정합니다. [저장소 README](../../README.md)의 "게임별로 서로 다른 공간 탐색 정책을 하나로 강제하지 않는다"는 경계를 그대로 지킵니다.
- 칸이 지나갈 수 있는지(지형·건물·이동체 반지름)는 호출자가 준 `passable(x, y, cell)` 함수가 답합니다. 모듈은 장애물이 무엇인지 모릅니다. 번들이 독립이라 다른 모듈을 import하지 않으며, [geometry](../geometry/README.md)의 `ObstacleField`를 그 함수에 연결하는 방법은 아래에 있습니다.
- 필요한 경우 `passableEdge(x, y, nextX, nextY, cell, nextCell)`로 열린 두 칸 중심 사이의 실제 연결도 검사합니다. 양방향 결과가 같고 순수해야 하며 같은 엣지는 두 방향을 합쳐 한 번만 검사합니다. 장애물이 바뀌면 `invalidate`/`invalidateRect`가 칸과 엣지 캐시를 함께 비웁니다. 이 옵션을 생략하면 기존 격자 동작을 유지합니다.
- 칸이 얼마나 느린지(`cellCost`)는 호출자가 정합니다. 모듈은 그 값을 걸음 비용에 넣기만 합니다(아래 [칸 비용](#칸-비용)).

## 쓰는 모양

```js
import { PathGrid, PortalGraph, UNREACHED } from './pathfield.js';

const GRID = new PathGrid({
    width: 4200,
    height: 4800,
    cellSize: 24,
    passable: (x, y) => OBSTACLES.pointClear(x, y, UNIT_RADIUS), // 칸 중심에 반지름 원이 설 수 있는가
    passableEdge: (x, y, nextX, nextY) =>
        OBSTACLES.segmentClear(x, y, nextX, nextY, UNIT_RADIUS, null, true, 0),
});
const GRAPH = new PortalGraph(GRID);
GRAPH.prepare(); // 로딩 중에

// 장애물이 바뀌었을 때(건물이 생기고 사라질 때): 바뀐 곳의 사각형만 알립니다.
GRID.invalidateRect(minX - PAD, minY - PAD, maxX + PAD, maxY + PAD);

// 목표 해석(어느 칸이 목표인가)과 키는 게임의 것입니다.
const FIELD =
    GRAPH.goal(goal.keyA, goal.keyB) ??
    GRAPH.setGoal(goal.keyA, goal.keyB, GRID.openCellsWithin(goal.x, goal.y, goal.radius + MARGIN));

// 내 칸에서 비용이 줄어드는 쪽으로 최대 8칸. 유닛이 물은 청크만 계산합니다.
const START = GRID.nearestOpen(GRID.cellAt(unit.x, unit.y));
if (START < 0 || FIELD.distance(START) === UNREACHED) {
    return null; // 닿을 수 없는 목표
}
const PATH = FIELD.descend(START, 8, SCRATCH);
// PATH 중 눈에 보이는 가장 먼 칸으로 향합니다(어느 칸을 고를지는 게임의 정책).
```

## PathGrid

| 멤버                                                                                                              | 뜻                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new PathGrid({ width, height, cellSize, passable, passableEdge?, cellCost?, maxCellCost?, originX?, originY? })` | 칸 수는 `ceil(크기 / cellSize)`이고 총 칸 수는 2^22 이하여야 합니다(`RangeError`). 알 수 없는 옵션은 `TypeError`. 칸 번호는 행 우선 `row * cols + col`입니다.                                                                                                                                                                                                                             |
| `passable(x, y, cell)`                                                                                            | 칸 중심 좌표와 칸 번호로 "이동체가 설 수 있는가". 칸마다 **한 번만** 불리고 `invalidate()`까지 기억됩니다. 같은 입력에 같은 값을 돌려주는 순수 함수여야 합니다. 호출 순서에 기대지 마세요(길찾기가 필요한 칸만, 필요할 때 부릅니다).                                                                                                                                                      |
| `cellAt(x, y)`·`colOf`·`rowOf`·`centerX`·`centerY`                                                                | 좌표 ↔ 칸. `cellAt`은 격자 밖을 가장자리 칸으로 자릅니다(NaN 좌표는 안 됩니다).                                                                                                                                                                                                                                                                                                           |
| `cellCost(x, y, cell)`·`maxCellCost`                                                                              | 열린 칸의 비용(1 이상 `maxCellCost` 이하의 정수, 기본 1). 칸마다 **한 번만** 불리고 통과 판정과 함께 기억되며 `invalidate`·`invalidateRect`가 함께 비웁니다. `maxCellCost`(1..`MAX_CELL_COST` 254)는 값의 범위 확인에 쓰고, `cellCost`를 주면 함께 줘야 합니다(`TypeError`). 범위 밖 값은 그 칸을 처음 물을 때 `RangeError`.                                                              |
| `costOf(cell)`                                                                                                    | 칸의 비용. 막힌 칸·격자 밖 번호는 0.                                                                                                                                                                                                                                                                                                                                                      |
| `isOpen(cell)`                                                                                                    | 통과 가능한지. 격자 밖 번호는 false.                                                                                                                                                                                                                                                                                                                                                      |
| `stepCost(direction, fromCost, toCost)`(함수)                                                                     | 한 걸음의 비용 = 기본 비용(직선 10·대각 14) × 두 칸 비용의 평균. 아래 [칸 비용](#칸-비용).                                                                                                                                                                                                                                                                                                |
| `stepCell(col, row, direction)`                                                                                   | 방향 0..7(동·남·서·북·남동·남서·북서·북동)으로 한 걸음 갈 수 있으면 이웃 칸 번호, 아니면 -1. **모서리 가로지르기 금지**: 대각 걸음은 두 직교 이웃이 모두 열려 있어야 합니다.                                                                                                                                                                                                              |
| `invalidate()`                                                                                                    | 통과 판정의 기억을 비우고 `revision`을 올립니다. 장애물이 바뀐 뒤에 부릅니다.                                                                                                                                                                                                                                                                                                             |
| `invalidateRect(minX, minY, maxX, maxY)`                                                                          | 월드 좌표 사각형에 걸친 칸의 통과 판정 기억(과 맞닿은 한 겹의 `passableEdge` 기억)만 비우고 `revision`을 올립니다. 격자 밖은 자르고 전혀 안 겹치면 아무것도 안 합니다. 유한하지 않거나 min > max면 `RangeError`. 비운 칸 범위를 기록합니다.                                                                                                                                               |
| `takeChangedRects(out)`·`changedRectCount`                                                                        | 마지막으로 가져간 뒤 바뀐 칸 사각형을 `out`(`Int32Array`, 길이 `4 * MAX_CHANGED_RECTS`(16) 이상)에 `[minCol, minRow, maxCol, maxRow]`(양끝 포함) 네 정수씩 기록 순서대로 쓰고 개수를 돌려준 뒤 비웁니다. 이미 기록된 사각형에 완전히 들어가는 것은 버리고, 17개째가 되면 전체를 바운딩 사각형 하나로 합칩니다. `invalidate()`는 격자 전체 한 개로 기록합니다. 소비자는 하나로 가정합니다. |
| `nearestOpen(cell, maxRing = 12)`                                                                                 | 자기 칸이 열려 있으면 그 칸, 아니면 정사각 고리를 넓혀 가며 가장 가까운(칸 거리 제곱) 열린 칸. 같은 고리의 동률은 훑는 순서(행 오름차순, 행 안에서 열 오름차순)가 먼저인 칸입니다. 없으면 -1.                                                                                                                                                                                             |
| `openCellsWithin(x, y, outer, inner = 0, accept = null, out = [])`                                                | 중심까지의 거리가 `inner` 이상 `outer` 이하인 열린 칸을 행 우선으로 `out`에 채웁니다. `accept(centerX, centerY, cell)`을 주면 그것도 통과한 칸만. 목표 영역의 여유(칸 대각선의 절반 등)를 더하는 것은 호출자의 몫이고 모듈은 반지름을 그대로 씁니다.                                                                                                                                      |

## 유동장과 A\* 중 무엇을 쓰나

| 경우                                                            | 쓰는 것                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| 같은 목표(기지·깃발·추격 대상)로 여러 유닛이 가거나 자주 묻는다 | `PortalGraph` 목표 보관소의 `FlowField`: 모두가 나눠 읽음          |
| 유닛 하나가 자기만의 목표로 한 번 간다(영웅 복귀 등)            | `RouteFinder`: 한 번 찾아 저장하고, 목표가 바뀌거나 막힐 때만 다시 |
| 목표가 직선으로 보인다                                          | 둘 다 쓰지 않음(직선 판정은 게임의 정책)                           |

어느 쪽으로 갈지 고르는 기준(마릿수·거리·직선 판정)은 게임이 정합니다.

## RouteFinder (A\*)

`new RouteFinder(grid)`: 격자 하나에 묶인 탐색기입니다. 칸 수만큼의 타입드 배열(비용·부모·힙·세대 표식)을 한 번 만들고, 탐색마다 세대 번호를 올려 재사용하므로 탐색 중 할당이 없습니다. 격자마다 하나 만들어 두세요.

| 멤버                                                           | 뜻                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find(start, goals, { maxExpanded } = {}, out = [])`           | `start` 칸에서 `goals` 칸들(고리 같은 목표 영역을 그대로) 중 가장 싼 칸까지의 최단 경로를 칸 번호(시작·목표 포함)로 `out`(먼저 비움)에 채웁니다. 닿을 수 없으면 null(`status` `'unreachable'`), 확장한 칸이 `maxExpanded`(기본 격자 칸 수)를 넘으면 null(`status` `'limit'`). `start`가 막혔으면 null, 목표 칸이면 `[start]`. 막힌 목표 칸에는 닿지 않습니다. |
| `cost`·`expanded`·`status`                                     | 마지막 `find`의 걸음 비용(못 찾으면 -1)·확장한 칸 수·결과(`'found'`·`'unreachable'`·`'limit'`).                                                                                                                                                                                                                                                               |
| `waypoints(cells, lineClear = null, out = [])`                 | 칸 경로에서 걸음 방향이 바뀌는 칸만 남깁니다(첫·마지막 칸은 항상). `lineClear(x0, y0, x1, y1)`(두 칸 중심 사이를 막힘 없이 갈 수 있는가)를 주면 앞에서부터 한 번 훑으며 보이는 웨이포인트로 건너뛰어 더 줄입니다. 이웃한 두 웨이포인트는 격자 직선이거나 콜백이 통과시킨 구간입니다.                                                                          |
| `advance(waypoints, index, x, y, reach = 0, lineClear = null)` | 지금 향할 웨이포인트의 인덱스. `index`(지난번 값)에서 시작해 웨이포인트에 `reach` 이내로 다가왔거나 `lineClear`가 (x, y)에서 다음 웨이포인트를 보면 넘어갑니다. 줄지 않고 마지막에서 멈춥니다. 도착 판정은 호출자의 몫입니다.                                                                                                                                 |
| `remainingClear(waypoints, index, x, y, segmentClear)`         | (x, y) → `waypoints[index]` → … → 마지막 웨이포인트의 남은 구간이 모두 `segmentClear`를 통과하는지. 건물 배치가 바뀐 뒤 "남은 길이 막혔을 때만 다시 찾기"에 씁니다. 지나간 구간은 보지 않고, 빈 경로는 false.                                                                                                                                                 |

- **비용·통과 규칙은 유동장과 같습니다**: 8방향 `stepCell`(칸 통과 `passable`, 변 통과 `passableEdge`, 모서리 가로지르기 금지)과 걸음 비용 `stepCost`를 그대로 씁니다. 휴리스틱은 목표 칸들을 감싸는 사각형까지의 옥타일 거리(`10·큰 차 + 4·작은 차`, 칸 비용 1 기준)라 칸 비용이 1 이상인 한 어느 목표까지의 실제 비용보다 크지 않고 일관되므로, 찾은 경로의 비용은 목표 칸들까지의 실제 최단 비용입니다. 경로 자체는 동률 처리 때문에 `FlowField#descend`와 다를 수 있습니다.
- **결정론**: 정수 비용만 쓰고, 힙의 순서는 f(= g + h)가 작은 칸 → h가 작은 칸 → 칸 번호가 작은 칸입니다. 이웃은 방향 순서로 보고 비용이 더 작을 때만 바꿉니다. 시간·난수·`Map` 순회가 없어 같은 격자·통과 판정·입력이면 탐색기를 새로 만들든 재사용하든 같은 경로입니다.
- 경로를 들고 있는 것은 호출자입니다. 칸 번호 배열과 인덱스 하나라 스냅샷에 그대로 넣을 수 있습니다. 칸 번호는 그 격자(칸 크기·원점)에서만 뜻이 있습니다.

```js
const FINDER = new RouteFinder(GRID);
const LINE_CLEAR = (x0, y0, x1, y1) =>
    OBSTACLES.segmentClear(x0, y0, x1, y1, UNIT_RADIUS, null, true, 0);

// 목표가 바뀌었을 때만 찾아 저장합니다.
const START = GRID.nearestOpen(GRID.cellAt(unit.x, unit.y));
const CELLS =
    START < 0
        ? null
        : FINDER.find(START, GRID.openCellsWithin(goal.x, goal.y, goal.radius), {}, SCRATCH);
unit.route = CELLS && {
    goal: goal.key,
    revision: GRID.revision,
    waypoints: FINDER.waypoints(CELLS, LINE_CLEAR),
    index: 0,
};

// 건물 배치가 바뀌었으면 남은 길이 막혔을 때만 버립니다.
if (unit.route && unit.route.revision !== GRID.revision) {
    const R = unit.route;
    unit.route = FINDER.remainingClear(R.waypoints, R.index, unit.x, unit.y, LINE_CLEAR)
        ? { ...R, revision: GRID.revision }
        : null;
}

// 매 틱: 지난 웨이포인트는 건너뛰고 지금 향할 칸 중심으로 걷습니다.
unit.route.index = FINDER.advance(
    unit.route.waypoints,
    unit.route.index,
    unit.x,
    unit.y,
    STEP,
    LINE_CLEAR,
);
const CELL = unit.route.waypoints[unit.route.index];
moveToward(unit, GRID.centerX(CELL), GRID.centerY(CELL));
```

## PortalGraph (청크 + 포털 계층 구조)

`new PortalGraph(grid, { chunkSize = 16, portalSpan = 4, goalCapacity = 64 })`: 격자를 `chunkSize`칸 정사각 청크로 나누고(가장자리 청크는 잘림), 청크 경계에서 걸어 건널 수 있는 곳을 포털 노드로 묶은 계층 구조입니다. **연결 성분**(걸어서 닿는가를 O(1)로)과, 목표 보관소(`goal`·`setGoal`)가 돌려주는 [`FlowField`](#flowfield-계층-유동장)(목표까지 내려가는 비용)를 줍니다. 생성자는 정수 거리가 Int32·2^53 안에 들어가는지 확인하고 아니면 `RangeError`입니다(청크 16칸이면 칸 약 160만 개까지).

```js
import { PathGrid, PortalGraph } from './pathfield.js';

const GRID = new PathGrid({ width, height, cellSize: 24, passable, passableEdge });
const GRAPH = new PortalGraph(GRID); // 청크 16칸, 포털 조각 4칸
GRAPH.prepare(); // 로딩 중에: 모든 청크를 만듭니다(통과 판정을 모든 칸에 부름).

// 건물이 생기거나 사라지면 바뀐 곳의 사각형만 격자에 알립니다. 부풀림(이동체 반지름 + 여유 + 한 칸)은 게임의 몫입니다.
GRID.invalidateRect(minX - PAD, minY - PAD, maxX + PAD, maxY + PAD);

// 질의는 필요하면 스스로 prepare()를 불러 바뀐 사각형과 겹치는 청크만 다시 만듭니다.
const FROM = GRID.nearestOpen(GRID.cellAt(unit.x, unit.y));
const TO = GRID.nearestOpen(GRID.cellAt(goal.x, goal.y));
if (FROM < 0 || TO < 0 || GRAPH.component(FROM) !== GRAPH.component(TO)) {
    return null; // 걸어서 닿지 않음: A*·유동장을 돌리지 않습니다.
}
```

| 멤버                                                                      | 뜻                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prepare()`                                                               | 처음이면 모든 청크를 만들고, 아니면 격자의 `takeChangedRects`를 소비해 바뀐 칸 사각형을 **한 칸 넓힌** 범위(격자가 변 기억을 비운 바깥 한 겹)와 겹치는 청크만 다시 만듭니다. 무언가 다시 만들었으면 true이고 **목표 보관소를 모두 비웁니다**. 아래 질의는 모두 필요하면 이것을 먼저 부릅니다. 바뀐 사각형 기록을 가져가는 소비자는 이 그래프 하나여야 합니다. |
| `goal(keyA, keyB)`·`setGoal(keyA, keyB, cells)`·`goalCount`               | 목표 보관소. 키는 안전 정수 두 개(아니면 `RangeError`). `goal`은 보관한 유동장이나 null, `setGoal`은 목표 칸(겹쳐도 됨, 막힌 칸은 빠짐, 격자 밖이면 `RangeError`)을 보관하고 유동장을 돌려줍니다. 둘 다 "최근에 씀"으로 표시하고, 가득 차면 가장 오래 안 쓴 목표를 버립니다. 아래 [FlowField](#flowfield-계층-유동장).                                        |
| `component(cell)`·`componentCount`                                        | 전역 연결 성분 번호. 막힌 칸·격자 밖은 -1. 두 칸의 번호가 같으면 걸어서 닿고, 다르면 닿지 않습니다.                                                                                                                                                                                                                                                           |
| `chunkOf(cell)`·`chunkCols`·`chunkRows`·`chunkCount`                      | 칸이 든 청크(행 우선 `chunkRow * chunkCols + chunkCol`)와 청크 수.                                                                                                                                                                                                                                                                                            |
| `chunkNodeCount(chunk)`·`chunkNode(chunk, i)`                             | 청크의 노드 목록. 순서는 동·남·서·북 변, 남동·남서·북서·북동 모서리, 경계 안에서는 놓인 순서입니다.                                                                                                                                                                                                                                                           |
| `nodeCell(node)`·`nodeChunk(node)`·`nodePeer(node)`·`nodeCrossCost(node)` | 노드의 칸·청크(비어 있는 자리는 -1), 경계 건너편 짝 노드(`node ^ 1`), 짝으로 건너는 비용(두 노드 칸 사이 한 걸음의 `stepCost`, 칸 비용 1이면 10·14). 노드 번호는 0 이상 `nodeCapacity` 미만입니다.                                                                                                                                                            |
| `edgeCost(chunk, i, j)`                                                   | 청크 안에서만 걸어 `i`번째 노드 칸에서 `j`번째 노드 칸까지의 최단 비용. 청크 안에서 이어지지 않으면 -1. 그 청크의 비용 행렬을 처음 물을 때 만듭니다.                                                                                                                                                                                                          |
| `chunkChange(chunk)`·`revision`·`stats`                                   | 구조를 마지막으로 바꾼 동기화에서 청크를 어떻게 했는지(0 그대로, 1 노드만 다시 모음, 2 성분·포털을 다시 만듦), 구조를 다시 만든 횟수, 누적 횟수(`chunksRebuilt`·`nodeChunksRebuilt`·`matricesBuilt`·`goalsBuilt`·`fieldsBuilt`·`nodesSettled`).                                                                                                               |

만드는 규칙(모두 `grid.stepCell` 하나로 판정하므로 칸·변 통과와 모서리 가로지르기 금지가 A\*와 같습니다):

- **청크 안 성분**: 청크 칸을 행 우선으로 훑어 처음 만난 열린 칸부터 청크 안으로만 퍼뜨리며 0, 1, 2…를 붙입니다.
- **변 포털**: 청크가 동쪽·남쪽 변을 소유합니다. 변을 따라 직선 걸음이 통과되고 양쪽 칸의 성분이 같은 연속 구간을 `portalSpan`칸씩 쪼개, 조각마다 중앙 칸(짝수 길이는 앞쪽)과 그 건너편 칸을 짝 노드로 둡니다(비용은 두 칸 사이 직선 걸음의 `stepCost`). 그다음 변 안의 대각 걸음을 변 순서(남동 → 북동·남서)로 보며, 직선 포털로 아직 이어지지 않은 (성분, 성분) 쌍만 첫 대각 걸음 하나를 단칸 포털(대각 걸음의 `stepCost`)로 둡니다. `passableEdge`가 없으면 대각만 열린 쌍은 생기지 않습니다.
- **모서리 포털**: 청크가 남동·남서 모서리를 소유합니다. 모서리 칸에서 대각 이웃 청크로의 걸음이 통과되면 포털 하나(비용 14).
- **전역 성분**: 포털로 이어진 (청크, 청크 안 성분)을 합치고, 열쇠(`청크 · chunkSize² + 청크 안 성분`) 오름차순으로 처음 만난 묶음부터 0, 1, 2…입니다.
- **청크 안 비용**: 노드 칸에서 청크 안으로만 도는 Dijkstra(지역 힙 키 `비용 · 2^12 + 청크 안 칸`)의 정수 비용입니다. 이웃 청크를 거쳐 가는 길은 넣지 않으므로 실제 최단보다 클 수 있습니다(상한).
- **다시 만들기**: 바뀐 청크는 성분·포털을 다시 만들고, 그 청크에 닿는 경계(변은 두 청크, 모서리는 2×2 네 청크)의 포털을 다시 놓으며, 그 경계에 노드가 있는 청크는 노드 목록만 다시 모읍니다. 성분을 다시 만들지 않았고 노드 칸 목록이 같은 청크는 비용 행렬을 그대로 둡니다. 전역 성분은 매번 다시 묶습니다(성분·포털 수에 비례).

자료 배치(칸 수 C, 청크 수 K, S = `chunkSize`, 변당 포털 상한 B = 3S − 2):

| 배열                                      | 크기               | 뜻                                                                                                                            |
| ----------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `cellComp: Uint16Array`                   | C                  | 청크 안 성분(0xFFFF = 막힘). S ≤ 64라 성분은 4096개 이하                                                                      |
| `stepMask: Uint16Array`                   | C                  | 청크 안으로 갈 수 있는 방향 비트(8비트) + 열린 칸 비트. 성분 채우기와 청크 안 Dijkstra가 `stepCell` 대신 읽음                 |
| `compParent`·`compLabel: Int32Array`      | K · S²             | 성분 합치기와 전역 번호. 열쇠 < (cols + S − 1)(rows + S − 1) < 2^31                                                           |
| `borderPortals: Uint16Array`              | K · 4              | 청크가 소유한 경계(동·남·남동·남서)마다 포털 수                                                                               |
| `nodeCell`·`nodeChunk: Int32Array`        | `nodeCapacity`     | 노드 n = 포털 · 2 + 쪽(0은 경계를 소유한 청크). 포털 = 청크 · (2B + 2) + 경계 시작 + 순번. `nodeCapacity` = K · (2B + 2) · 2  |
| `portalCost: Uint16Array`                 | `nodeCapacity` / 2 | 건너는 비용(두 칸 사이 한 걸음의 `stepCost`)                                                                                  |
| `chunkCost: Uint8Array`                   | K · S²             | 청크 안 칸 번호 순의 칸 비용(막힌 칸 0). 성분을 만들 때 격자에서 옮겨 적고 청크 안 Dijkstra·비용 행렬이 읽음                  |
| `chunkNodes: Int32Array`·`chunkNodeCount` | K · (4B + 4)       | 청크 노드 목록                                                                                                                |
| 청크 비용 행렬 `Uint16Array`              | 노드 수²           | 청크마다 하나, 크기가 모자랄 때만 새로 만들고 아니면 재사용. 0xFFFF = 다른 성분. 생성자가 S² · (가장 비싼 걸음) < 2^16을 확인 |

노드 번호가 경계 자리로 정해지므로 바뀌지 않은 경계의 노드 번호는 다른 곳이 바뀌어도 그대로입니다.

### FlowField (계층 유동장)

```js
const GRAPH = new PortalGraph(GRID); // 로딩 중에 GRAPH.prepare()
// 목표의 정의(어느 칸이 목표인가)와 키는 게임의 것입니다. 예: 추격은 (대상이 선 칸, 반지름·종류), 고정 목표는 양자화한 좌표·반지름.
const FIELD =
    GRAPH.goal(goal.keyA, goal.keyB) ?? GRAPH.setGoal(goal.keyA, goal.keyB, goalCells(goal));
const START = GRID.nearestOpen(GRID.cellAt(unit.x, unit.y));
if (START < 0 || FIELD.distance(START) === UNREACHED) {
    return null; // 닿지 않음(성분 비교라 O(1), 아무것도 계산하지 않음)
}
const PATH = FIELD.descend(START, 8, SCRATCH);
```

| 멤버                                                 | 뜻                                                                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `distance(cell)`                                     | 칸에서 목표까지 비용(목표 칸 0). 닿지 않는 칸·막힌 칸·격자 밖은 `UNREACHED`. 칸이 든 청크의 F1을 처음 물을 때 만들고(필요한 추상 거리·이웃 F0 포함), 다시 물으면 읽기만 합니다.                               |
| `lowestNeighbor(cell)`                               | `cell`보다 싼 이웃 중 가장 싼 칸, 없으면 -1. 동률은 방향 순서(동·남·서·북·남동·남서·북서·북동). 닿는 칸이고 목표 칸이 아니면 **반드시 더 싼 이웃이 있습니다**.                                                |
| `descend(start, maxSteps, out = [])`                 | `lowestNeighbor`를 최대 `maxSteps`번 따라간 칸을 `out`(먼저 비움)에. `start`는 넣지 않고 목표 칸에서 멈춥니다. 값이 엄격히 줄어드므로 끝까지 따라가면 목표 칸에 닿습니다.                                     |
| `keyA`·`keyB`                                        | 보관 키.                                                                                                                                                                                                      |
| `chunkStage(chunk)`·`nodeState(node)`·`nodeDistance` | 관찰용: 청크 장을 만든 단계(비트 1 F0, 비트 2 F1), 포털 노드의 추상 탐색 상태(0 안 닿음, 1 임시 값, 2 확정)와 확정한 추상 거리. 예제가 "실제로 계산한 범위"를 그리는 데 씁니다(값을 묻지 않아 계산하지 않음). |

- **핸들의 수명**: `FlowField`는 보관소 슬롯마다 하나라, 그 목표가 밀려나면 같은 객체가 다른 목표에 다시 쓰입니다. 틱마다(질의 묶음마다) `goal()`로 다시 꺼내고 들고 다니지 마세요. 구조가 바뀌어(`prepare()`가 다시 만듦) 버려진 유동장에 물으면 `Error`입니다.
- **값의 뜻**: 실제로 걸을 수 있는 길의 정수 비용이라 실제 최단 비용(`RouteFinder`) **이상**입니다. 최단이 아니므로 A\* 휴리스틱으로 쓰지 않습니다. 쌀콩팡 규모 측정(무작위 4,792쌍)에서 값 ÷ 최단은 중앙값 1.004·95% 1.026·최대 1.106이고, 실제로 `lowestNeighbor`를 따라 걷는 길의 비용 ÷ 최단은 중앙값 1.000·95% 1.010·최대 1.043(83%는 같음)입니다.

계산(목표마다, 모두 질의 안에서 동기):

1. **씨앗**: 목표 칸이 든 청크마다 목표 칸에서 청크 안으로만 퍼뜨려 그 청크 노드에 처음 값을 줍니다(첫 질의 때 한 번).
2. **추상 거리 D(노드)**: 같은 청크 노드끼리 청크 안 비용 행렬, 짝 노드로 건너는 비용(`portalCost`)을 간선으로 하는 그래프 위의 A\*입니다. 질의한 청크의 노드(목표와 같은 성분인 것)가 모두 확정되면 멈추고, 다음 질의는 **멈춘 자리에서 이어서** 그 청크 쪽으로 뻗습니다. 휴리스틱은 노드 칸에서 그 청크 사각형까지의 옥타일 거리(일관적)라 확정한 값은 휴리스틱·질의 순서와 무관한 정확한 최단 추상 거리이고, 목표가 바뀌면 힙의 키만 다시 계산합니다.
3. **F0(청크)**: 씨앗 = 청크 안 목표 칸 0과 청크 노드 칸의 D. 청크 안으로만 퍼뜨립니다.
4. **F1(청크)**: F0에 더해, 청크 밖으로 나가는 합법 걸음마다 건너편 청크의 F0 값 + 걸음 비용을 씨앗으로 다시 퍼뜨립니다(값이 줄어든 가장자리 칸에서만). 유닛이 읽는 값은 F1입니다. 이웃 F0의 경계 값을 이어받으므로 포털 노드 한 점으로 몰리지 않고 경계 어디로든 건넙니다.

- **게으름**: 유닛이 묻지 않은 청크의 F1은 만들지 않고, F0은 질의한 청크와 그 이웃만, 추상 A\*는 질의한 청크까지만 뻗습니다. 닿지 않는 칸은 성분 비교로 끝납니다.
- **엄격한 내려가기의 근거**: 칸 값이 청크 안 이웃에서 왔으면 그 이웃이 더 싸고, 경계 씨앗(이웃 F0 + 걸음)에서 왔으면 그 이웃 칸의 F1 ≤ F0이 더 싸며, 노드 씨앗 D에서 왔으면 D를 만든 간선(청크 안 경로 또는 짝 노드 건너기)의 앞 칸이 더 쌉니다. 비용이 양의 정수라 유한 번에 0(목표 칸)에 닿습니다.
- **건물 변경**: `prepare()`가 구조를 다시 만들면 목표를 모두 버립니다(목표 칸 집합이 통과 판정에 의존하므로 남기면 답이 이력에 의존). 게임은 `goal()`이 null이면 지금 배치로 목표 칸을 다시 정해 `setGoal`합니다.

자료 배치(목표마다, N = 살아 있는 노드 수, 구조가 바뀔 때마다 노드 번호 순으로 0..N−1을 다시 매김):

| 배열                                    | 크기             | 뜻                                                                                                                           |
| --------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `cells: Int32Array`·`chunkStart`        | 목표 칸 수·K + 1 | 목표 칸(청크 번호 순 계수 정렬)과 청크마다 시작 위치                                                                         |
| `comps: Uint8Array`                     | 전역 성분 수     | 목표 칸이 있는 성분(닿는가 판정)                                                                                             |
| `dist`·`heap`·`pos: Int32Array`·`state` | N · 1.25         | 추상 거리(임시·확정), 위치 색인 힙, 상태(0 안 닿음, 1 힙, 2 확정)                                                            |
| `key: Float64Array`                     | N · 1.25         | 추상 힙 키 `(D + h) · nodeScale + 조밀 번호`                                                                                 |
| `blocks: Int32Array`                    | K · 2            | 청크 장 블록 번호(`청크 · 2 + 단계`, 없으면 -1). 블록은 그래프의 풀(청크 칸 수 `Int32Array`)에서 빌리고 목표를 버리면 돌려줌 |

키와 범위(모두 숫자 조합 정수, 문자열·`Map` 없음): 추상 최단 경로는 노드를 한 번씩만 지나고 청크 안 구간의 앞뒤 노드가 서로 달라 청크를 지나는 횟수가 노드 수의 절반(≤ K · (2B + 2)) 이하이므로 M을 가장 비싼 걸음(`stepCost(대각, maxCellCost, maxCellCost)`, 칸 비용이 모두 1이면 14)이라 할 때 D ≤ M · (S² + 1) · (K · (2B + 2) + 1)입니다. 청크 장 값은 D + M · (2S² + 1) 이하, 휴리스틱은 14 · (cols + rows) 이하이고, 생성자가 이 합 < 2^31과 `(합 + 1) · nodeScale` ≤ 2^53 − 1(`nodeScale`은 `nodeCapacity` 이상의 2의 거듭제곱)을 확인합니다. 쌀콩팡 규모(K 143, S 16)는 칸 비용 1이면 합 약 4.9 · 10^7, 최대 칸 비용 2면 약 9.8 · 10^7이고 키 < 2^42입니다. 청크 안 비용 행렬(Uint16)에 들어가도록 S² · M < 2^16도 확인하므로 S 16에서 `maxCellCost`는 18 이하입니다. 보관소 해시는 `(keyA, keyB)`의 하위·상위 32비트를 섞은 선형 탐사(뒤로 당기기 삭제)입니다. 청크 장 힙은 청크 안 칸의 위치 색인 힙이고 (값, 청크 안 칸) 순으로 꺼냅니다.

할당: 질의 중에는 객체·배열·문자열·클로저를 만들지 않습니다. 목표 슬롯 배열과 청크 장 블록은 처음 쓰거나 모자랄 때만 만들고 이후 재사용합니다(`descend`의 `out`을 생략하면 새 배열).

## 칸 비용

칸 비용은 **그 칸을 지나는 데 걸리는 시간의 배수**입니다. 이동 배율이 0.5인 물이면 2(= 1 / 0.5)를 줍니다. 한 걸음의 앞 절반은 출발 칸, 뒤 절반은 도착 칸 위를 지나므로 걸음 비용은 기본 비용(직선 10·대각 14) × 두 칸 비용의 평균입니다. 기본 비용이 짝수라 항상 정수이고, 두 방향이 같은 값이라 청크 안 비용 행렬·추상 그래프가 그대로 대칭입니다.

```js
// 물 칸은 이동 배율의 역수(2). 벌점 숫자를 따로 만들지 않고 이동 배율 원본에서 파생합니다.
const GRID = new PathGrid({
    width,
    height,
    cellSize: 24,
    passable: (x, y) => OBSTACLES.pointClear(x, y, RADIUS),
    cellCost: (x, y) => (inWater(x, y) ? 1 / WATER_SPEED : 1),
    maxCellCost: 1 / WATER_SPEED,
});
// 물이 마르거나 차오르면 바뀐 사각형만 알립니다(통과 판정과 같은 방법).
GRID.invalidateRect(ford.minX, ford.minY, ford.maxX, ford.maxY);
```

- 값은 걸리는 시간이므로 유동장·A\*는 "가장 빨리 도착하는 길"을 고릅니다. 다리가 가까우면 다리로, 돌아가는 쪽이 더 오래 걸리면 물을 건넙니다(고정 시나리오 1b). 피해·위험처럼 시간이 아닌 것을 비용에 섞으면 유닛이 그만큼 억지로 돌아갑니다. 그런 판단은 게임의 몫입니다.
- 비용은 칸 중심에서 한 번 정합니다. 칸 경계에 걸친 물은 칸 중심이 어디 있느냐로 갈립니다.
- 직선 판정(`waypoints`·`advance`의 `lineClear`, 게임의 직선 광선)은 비용을 모릅니다. 보이는 웨이포인트로 건너뛰는 선이 비싼 칸을 가로지를 수 있으므로, 그런 건너뛰기를 막으려면 `lineClear`가 비싼 칸을 지나는 선을 거절하게 합니다(게임의 정책).
- 방향마다 다른 비용(오르막만 느림)은 없습니다.

## geometry의 ObstacleField와 연결

```js
import { ObstacleField } from './geometry.js';
const OBSTACLES = new ObstacleField({ width, height, fixedPoint: 100, polygons, circles });
const GRID = new PathGrid({
    width,
    height,
    cellSize: 16,
    passable: (x, y) => OBSTACLES.pointClear(x, y, RADIUS),
});
// 장애물이 바뀌면: OBSTACLES.setCircles(...) 뒤 GRID.invalidate()
```

반지름이 다른 이동체는 격자를 따로 둡니다(통과 판정이 반지름마다 다릅니다). 보이는가(직선이 막히는가)는 `OBSTACLES.segmentClear`가 답하고, 어느 칸을 목표점으로 고를지는 호출자가 `descend` 결과에서 정합니다.

## 비용과 제한

- 통과 판정은 구조를 만들거나 `RouteFinder`가 닿는 칸에서, 칸마다 한 번 불립니다. 장애물이 바뀌면 `invalidate()`·`invalidateRect()`가 판정을 다시 부르게 하므로, 바뀐 틱에만 부르고 가능하면 바뀐 곳만 `invalidateRect()`로 알립니다.
- `descend`·`openCellsWithin`은 호출자의 `out`을 채우므로 틱마다 쓰는 경로에서 배열을 새로 만들지 않습니다(`descend`의 `out`을 생략하면 새 배열).
- 칸 수 상한은 2^22(A\*의 힙 키가 정확히 표현되는 범위)입니다. 목표가 하나이고 지도가 크면 `cellSize`를 키우세요.
- 걸음 비용은 `stepCost`(직선 10·대각 14 × 두 칸 비용의 평균), 모서리 가로지르기 금지입니다. 칸 비용이 모두 1이면 직선 10·대각 14 그대로이고 결과도 칸 비용이 없던 때와 같습니다. 식·방향 순서·동률 규칙은 계약이라 바꾸면 이를 읽는 게임의 결과가 달라집니다(비호환 변경).
- 칸 비용이 모두 1(`maxCellCost` 1)인 격자는 청크 안 Dijkstra·A\*가 칸 비용을 읽지 않습니다(`stepCost(d, 1, 1)` = 방향의 기본 비용이라 값이 같음). 칸 비용을 주면 걸음마다 두 칸 비용을 읽습니다.

## 결정론

`RouteFinder`의 동률 규칙은 위 [RouteFinder](#routefinder-a) 절에 있습니다. `PortalGraph`의 성분 번호·노드 번호·노드 순서·비용은 격자 상태(칸·변 통과 판정, 칸 비용)만의 함수입니다. 장애물이 어떤 순서로 바뀌어 왔든 국소 무효화로 따라간 구조는 같은 배치에서 처음부터 만든 구조와 같습니다(고정 시나리오가 확인). 단 `invalidateRect`의 사각형이 통과 판정이나 칸 비용이 실제로 바뀐 곳을 모두 덮어야 합니다. 모자라면 낡은 판정이 남아 피어마다 달라질 수 있습니다. `FlowField`의 값(추상 거리 D·F0·F1)은 (목표 칸 집합, 격자 상태)만의 함수입니다. 어느 칸을 먼저 물었는지, 추상 A\*가 어디서 멈췄다 이어졌는지, 보관소가 무엇을 버렸는지, 새 그래프인지와 무관하게 같은 값이고(고정 시나리오가 확인), 걸음 비용은 `stepCost`, 모서리 가로지르기 금지, 내려가기의 동률은 방향 순서입니다. 같은 키에 다른 목표 칸 집합을 넣으면 답이 이력에 의존하므로 키가 목표 칸 집합을 정해야 합니다(게임의 몫). 시간·난수·DOM·`Map` 순회가 없습니다. 비용은 정수이고, 힙은 `(비용, 칸 번호)`를 한 수로 묶어 비용이 같으면 칸 번호가 작은 쪽을 먼저 꺼냅니다. 내려가기의 동률은 방향 순서, `nearestOpen`의 동률은 훑는 순서가 정합니다.

## 라이브러리 대신 쓰는 이유

[PathFinding.js](https://github.com/qiao/PathFinding.js)·[EasyStar.js](https://github.com/prettymuchbryce/easystarjs)는 시작점 하나에서 끝점 하나까지의 경로를 유닛마다 요청하는 모양이고, 동점·순서의 계약이 README에 없으며 경로 배열을 새로 만듭니다. 이 모듈은 다음이 달라 직접 둡니다.

- 목표(여러 칸 가능)마다 유동장 하나를 만들어 같은 목표로 가는 수백 마리가 나눠 읽습니다. 유닛마다 탐색도 경로 보관도 없습니다.
- 장애물이 바뀌면 바뀐 청크만 다시 만들고, 결과는 처음부터 만든 구조와 같습니다.
- 방향 순서·칸 번호 순서가 계약이고 비용이 정수라 시뮬레이션 체크섬에 넣을 수 있습니다. 모서리 가로지르기는 항상 금지입니다.
- 질의는 호출자의 `out` 배열을 채우고 질의 중 할당이 없습니다.
- 라이브러리 격자에는 `passableEdge` 같은 변 통과 판정이 없습니다. `RouteFinder`도 `PathGrid`와 통과 규칙·비용·동률을 공유해야 유동장과 같은 비용이 나오므로 모듈 안에 둡니다.

한 쌍의 경로만 필요한 게임은 이 라이브러리들이 맞습니다.

## 실행 예제

work-scheduler 예제의 "포털" 탭([바로 보기](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=portal))에서 유닛 24기가 `lowestNeighbor`로 목표까지 내려갑니다. F1을 만든 청크(목표까지 비용 밝기)와 F0만 만든 청크(빗금), 추상 거리를 확정한 포털(노란 점)·후보로만 닿은 포털(흰 테두리)이 그려져 실제로 계산한 범위가 보입니다. 캔버스를 눌러 원 건물을 놓거나 지우면 다시 만든 청크(주황)와 노드만 다시 모은 청크(노란 점선)가 표시되고 유닛이 새 길로 다시 내려갑니다. "목표 정하기"를 켜면 누른 곳이 목표가 되고, "정확한 길"은 A\* 최단 경로(보라)와 유동장 내려가기(주황)를 겹쳐 그리며 값 ÷ 최단 비용의 최댓값을 출력합니다. "틈 막기"는 가운데 벽의 틈을 막아 성분이 둘로 갈라지는 것을 보여 줍니다. "강"은 오른쪽에 칸 비용 2인 물을 흘려, 유닛이 다리로 돌아가는 쪽이 더 빠를 때만 다리를 쓰는 것을 보여 줍니다.

고정 시나리오: `node modules/pathfield/tests/pathfield.e2e.mjs`(core 목록. 포털 구조는 국소 무효화로 따라간 구조 = 처음부터 만든 구조, 성분 = 시험 안 flood fill. 유동장은 유한 ⇔ 같은 성분, 엄격한 내려가기, 값 ≥ A\* 최단·비율 ≤ 1.15, 질의 순서·밀어내기·새 그래프와 무관, 국소 무효화 = 처음부터. 칸 비용은 손계산 걸음 비용, 가까운 다리는 쓰고 먼 다리로는 돌아가지 않음, 칸 비용이 있는 유동장의 같은 성질과 비용 변경의 국소 무효화 = 처음부터), `project/tests/previews.mjs`의 포털 탭(마우스·화살표 키·걸음·목표 정하기·터치 에뮬레이션).
