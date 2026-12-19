# tech-tree

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-19 확인)

## 언제 쓰나

연구, 스탯, 장비 개량처럼 선행 조건이 있는 성장 지도를 만들 때 씁니다. **새 화면은 `explorer`로 시작하세요.** 현재 가능한 항목을 선택하면 같은 아이콘의 노드로 이동하고, 전체 지도 안에서 선행 조건과 구매 액션을 확인할 수 있습니다.

[연구 탐색기 실행 예제](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/tech-tree.html) · [예제 코드](./examples/index.html)

## 연구 탐색기

게임은 노드의 선행 조건(`requires`), 지도 좌표와 구역, 아이콘, 현재 비용을 제공합니다. GameKit은 목록과 노드 선택을 동기화하고, 배율에 맞춰 연결선과 상세 팝업을 표시합니다.

```js
const tree = createTechTree({
    ...researchOptions,
    initialView: 'fit',
    explorer: {
        layout: {
            width: 620,
            height: 664,
            nodeSize: 64,
            positions: researchPositions,
            regions: researchRegions,
            ports: preferredPorts, // 출입 방향을 고정해야 하는 연결만 지정
            minSpacing: 14,
        },
        renderIcon: (node) => makeResearchIcon(node),
    },
});

// 게임에서 구매 확정 상태를 반영한 뒤 호출합니다.
tree.refresh();
tree.notifyPurchase(confirmedNodeId, confirmedLevel);
```

- **가능한 목록.** `canBuy(node)`의 현재 판정을 사용합니다. `text.ready(count)`, `readyEmpty()`, `cost(node, check)`에 게임 문구를 넣습니다. `text.shortName(node)`으로 목록에서 사용할 짧은 이름을 지정할 수 있습니다.
- **이동과 확인.** 목록 또는 노드를 누르거나 `locate(id)`를 호출하면 노드와 선행·후속 연결을 강조합니다. 노드 옆의 팝업에 상세, 선행 조건, 구매 버튼을 표시합니다. `Escape` 또는 지도의 빈 곳을 누르면 팝업을 닫습니다. 확대 중에는 미니맵으로 전체 보기를 복원할 수 있습니다. 좁은 화면의 전체 맞춤 버튼은 기본으로 숨깁니다(`showFitOnMobile: false`).
- **연결선.** 노드별 출입점과 평행선 중심 간격을 확보합니다. 직각 교차에서는 한쪽 선에 짧은 틈을 두고, 끝의 화살표로 방향을 표시합니다. `minSpacing`은 지도 좌표 단위이며 화면 간격은 현재 배율에 따라 달라집니다. 정해진 간격으로 연결선을 그릴 공간을 지도 배치에 확보합니다.
- **확정 피드백.** `notifyPurchase(id, level)`는 같은 연구 단계의 완료 효과를 한 번 재생합니다. 온라인 롤백을 사용하는 게임은 확정된 결과를 전달합니다. `explorer.onCue(kind, node)`로 선택·완료 효과음을 연결할 수 있고, 동작 줄이기 설정에서는 시각 모션을 생략합니다.

## 공통 계약

- 노드 id, 1 이상의 정수 `max`, 분류 `branch`, 선행 조건 배열 `requires`가 필요합니다. 중복 id, 존재하지 않는 선행 id, 순환 연결, 필수 옵션 누락은 오류로 보고합니다.
- `owned`는 레벨이 최대인 상태, `locked`는 선행 중 레벨 0이 있는 상태, `available`은 모든 선행을 갖추고 `canBuy(node).ok`가 참인 상태입니다. 선행을 갖췄지만 살 수 없다면 `waiting`입니다. `canBuy`는 `owned`·`locked`에서 호출하지 않습니다.
- 구매·저장·비용 판정은 게임이 처리합니다. 기술 지도는 `onBuy(id)`로 요청을 전달합니다. 일반 화면 이동에는 [navigation](../navigation/README.md)을 사용합니다.
- 휠·핀치로 확대하고 마우스·터치로 끌어 이동합니다. 지도에서 키보드 방향키, `+`, `−`, `Home`을 사용할 수 있습니다. 새 연구 화면은 `initialView: 'fit'`으로 전체 지도를 먼저 보여주는 구성을 권장합니다.
- 선택한 노드의 주소는 `#/<screen>/<id>`입니다. 직접 진입과 뒤로/앞으로 이동에 따라 선택을 복원하고, UI의 선택은 `navigation.replace`로 반영합니다.
- 게임이 `text.*` 문구와 `renderNode`의 이름, `renderDetail`의 내용을 제공합니다. 탐색기 아이콘은 `explorer.renderIcon(node)`이 제공하는 새 요소를 목록, 노드, 팝업에 일관되게 사용합니다.
- 클래스는 `.bloom-tech`와 `.tt-*`이며, `--tt-fg`·`--tt-bg`·`--tt-node`·`--tt-line`·`--tt-accent`·`--tt-on-accent`로 테마를 조정할 수 있습니다. `dispose()`는 지도와 구독을 해제합니다. 바깥 패널과 패널을 열기 전 포커스 복원은 게임이 담당합니다.

## 기존 자동 배치 호환

`explorer`를 생략하는 모드는 기존 화면의 호환을 위해 제공합니다. 좌표 없이 분류별 선행 깊이로 노드를 자동 배치하고, 화면 비율에 맞춰 성장 방향을 정합니다. 분류가 둘 이상이면 탭과 분류 간 조건 칩을 표시합니다. 노드의 상세와 구매 영역은 지도 아래에 있습니다.

- `initialView: 'root'`는 `rootPosition`을 사용합니다. `auto`(기본), `center`, `top`, `bottom`, `left`, `right`와 네 모서리 조합을 지원합니다. `initialView: 'fit'`은 현재 분류를 화면에 맞춥니다.
- 기존 화면을 탐색기로 옮길 때는 지도 좌표와 구역, `explorer.renderIcon`, 목록과 팝업 문구를 추가합니다. 이전 예제의 분류 탭과 시작 위치 선택기는 탐색기의 전체 지도와 미니맵 동작으로 대체했습니다.

## 검증

[고정 Chromium 시나리오](./tests/tech-tree.e2e.mjs)는 공개 예제의 목록 선택, 아이콘 일치, 팝업, 비용 차감, 전체 보기, 초기화를 모바일 터치와 데스크톱 키보드로 확인합니다. 기존 자동 배치의 분류와 시작 위치도 같은 시나리오에서 확인합니다.
