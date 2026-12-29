# hud

**대표 사례:** [rally-frontier `src/main.js`](https://github.com/byh-playground/rally-frontier/blob/main/src/main.js) (2026-12-19 main 확인)

## 목차

- [언제 쓰나](#언제-쓰나)
- [쓰는 모양](#쓰는-모양)
- [쓰지 말아야 할 때](#쓰지-말아야-할-때)
- [상세](#상세)
- [상황별 행동 안내](#상황별-행동-안내)
- [멀티 상태 배지](#멀티-상태-배지)
- [틱 여유: 보간·무보간 공통](#틱-여유-보간무보간-공통)

## 언제 쓰나

- 월드 위치(XYZ)에 있는 대상 위에 이름표·체력 막대 같은 화면 요소를 붙이려고 **화면 좌표를 한 번 투영**하고 싶을 때(`resolveAnchorInto`).
- 안내 문구를 놓을 후보가 여럿이고 문구가 화면 밖으로 잘리거나 조작 버튼을 가리면 안 될 때(`resolveLabelInto`).
- 현재 상황에서 누를 수 있는 키와 입력 대기 상태를 기존 레이아웃 안에 표시할 때(`ActionHints`).
- 그 요소를 DOM으로 두되 움직이는 것만 transform으로 갱신하고 싶을 때(`DOMHud`).

## 쓰는 모양

```js
// rally-frontier/src/main.js (줄임): 건물 체력 막대 위치
const anchor = RallyGamekit.resolveAnchorInto(
    this.stableCamera(),
    { space: 'world', x: this.viewX(b.x), y: this.viewY(b.y), z: terrainHeight },
    {},
);
const { x, y } = anchor; // 화면 CSS 픽셀. 그리기는 게임이 함
```

`DOMHud` 예: [interpolation 예제](../interpolation/examples/demo.js)의 `new DOMHud({ camera, root })`, `add(id, { anchor, text })`, `setAnchor`, `remove`.

## 쓰지 말아야 할 때

| 이런 일                       | 대신                                                   |
| ----------------------------- | ------------------------------------------------------ |
| 입력을 받는 메뉴              | 별도 게임 UI. 이 overlay는 `pointer-events:none`입니다 |
| 체력 감소 연출·배치 후보 순서 | 게임이 갖습니다                                        |
| 투영 수식 자체                | [camera](../camera/README.md)                          |

## 상세

게임의 health·cards·damage 규칙을 모르는 screen/world anchor와 작은 DOM adapter입니다.

`resolveAnchorInto(camera,{space='world',x,y,z=0,offsetX=0,offsetY=0,visible=true,clamp=false,margin=0},out)`는 camera의 같은 absolute XYZ pose를 한 번 투영합니다. out은 `{x,y,onScreen,visible}`이며 offsets/margin은 CSS 픽셀입니다. screen anchor는 투영하지 않습니다. 문구 크기나 다른 요소와의 겹침은 검사하지 않습니다.

`resolveLabelInto(camera, { width, height, margin = 0, placements, obstacles = [] }, out)`은 각 후보의 중심을 `resolveAnchorInto`로 투영하고 문구 전체가 화면 안에 들어오면서 다른 요소를 가리지 않는 첫 후보를 선택합니다.

```js
// 화면 중앙의 버튼이 첫 후보를 가리면 오른쪽 후보를 선택합니다.
const label = resolveLabelInto(
    { width: 360, height: 640 },
    {
        width: 96,
        height: 28,
        margin: 6,
        placements: [
            { id: 'above', anchor: { space: 'screen', x: 180, y: 300 } },
            { id: 'right', anchor: { space: 'screen', x: 260, y: 360 } },
        ],
        obstacles: [{ x: 140, y: 280, width: 80, height: 40 }],
    },
    {},
);
```

- `width`와 `height`는 문구의 양수 크기이고 `margin`은 화면 가장자리에서 띄울 0 이상의 거리입니다. 모두 CSS 픽셀입니다. `placements`에 빈 문자열이 아닌 `id`와 중심 `anchor`를 원하는 순서로 넣습니다. 월드 좌표와 화면 좌표를 함께 쓸 수 있습니다.
- `obstacles`는 뷰포트 기준 좌상단과 크기를 담은 `{x, y, width, height}` 배열입니다. DOMRect도 사용할 수 있습니다. 음수 크기는 허용하지 않습니다. 면적이 0인 영역과 경계만 맞닿은 경우는 겹침에서 제외합니다.
- 반환한 `out`의 `placement`는 선택한 후보의 ID이고 `x, y`는 문구 중심입니다. 후보가 없거나 모두 가려지면 `placement: null`, `visible: false`, `onScreen: false`, `x: 0`, `y: 0`을 기록합니다. 표시 여부와 방향, 배치할 요소의 우선순위는 게임이 정합니다. DOM 측정값은 레이아웃이 바뀔 때 갱신하고 후보와 출력 객체를 재사용할 수 있습니다.

`new DOMHud({camera,root})`는 상대 위치를 가진 canvas 크기의 overlay root를 받습니다. `add(id,{element?,anchor,text?})`, `setAnchor(id,patch)`, `setText(id,text)`, `update()`, `remove(id)`, `dispose()`를 제공합니다. anchor 설정 시 객체를 복사하며 매 frame의 계산 출력은 재사용합니다. 움직이는 항목은 transform만 바꾸고 정지 항목/동일 text는 DOM에 다시 쓰지 않습니다. DOM 전체를 재구축하지 않습니다. stats.writes/nodes가 실제 쓰기/등록 수를 셉니다.

외부 element를 넘기면 제거 시 이전 style/hidden/실제 child node/부모 위치를 복구합니다. HUD가 만든 element는 제거합니다. adapter 수명 중 같은 element/style/children을 별도로 수정하지 마세요. 입력을 받는 메뉴는 별도 게임 UI로 유지하세요. 이 overlay는 pointer-events:none입니다.

Canvas 또는 WebGL 텍스트/geometry adapter는 `paintAnchored(camera,anchor,out,paint)`나 resolveAnchorInto만 사용할 수 있습니다. 게임이 viewport CSS 좌표를 renderer 평면으로 되돌릴 필요가 있으면 camera.screenToPlaneInto를 사용합니다. 별도 projection 수식을 복제하지 않습니다.

Budmori WorldUI의 동일 pose/head/ground 문제와 Rally screen HUD를 기준으로 새로 작성했습니다. 게임의 표현 정책·아트·license는 포함하지 않습니다.

## 상황별 행동 안내

`ActionHints`는 게임이 정한 순서대로 키와 행동을 표시합니다. 블룸 태권도는 연습과 겨루기에서 직전 적중 조합을 넘깁니다. 같은 조합에서 강타 입력이 대기 중이면 강타 행만 바뀌고, 예약이 풀리면 다시 기술명이 보입니다.

```js
const hints = new ActionHints({
    root: document.querySelector('#choices'),
    caption: document.querySelector('#sequence'),
    actions: [
        { id: 'light', key: '평' },
        { id: 'heavy', key: '강' },
    ],
    describe: (chain, id, key) => rules.finisher(chain, key)?.label ?? '연계 준비',
    describeContext: (chain) => chain ?? '첫 발을 맞혀 보세요',
    pendingText: '입력 대기',
});
hints.update('평강'); // 두 선택지 표시
hints.update('평강', 'heavy'); // 강타 행에 pending 클래스와 대기 문구 표시
hints.update(); // 연계가 끊기면 안내를 비웁니다.
hints.dispose();
```

- `root`에는 각 행동의 `<span><b>키</b>행동</span>`이 들어갑니다. 키와 문구는 모두 텍스트로만 씁니다. 행동 목록은 비어 있을 수 없고 각 `id`와 `key`는 비어 있지 않은 문자열이어야 합니다. ID는 중복할 수 없습니다.
- 게임은 `update(context, pendingId)`에 표시할 상태를 식별하는 값과 대기 중인 행동 ID 하나를 넘깁니다. 같은 상태와 대기 ID를 다시 넘기면 문구 계산과 DOM 갱신을 생략합니다. 표시 내용이 바뀌면 다른 상태 값을 전달하세요. 활성 상태에서 목록에 없는 대기 ID를 전달하면 오류가 납니다.
- 처음과 `context`가 `null` 또는 `undefined`일 때는 대기 ID를 무시하고 `root`에 `emptyText`(기본 빈 문자열)만 남깁니다. 행은 다음 표시 때 재사용합니다. 별도 요소 `caption`을 지정하면 `describeContext(context)`가 필요하며, 빈 상태에서는 `null`이 들어갑니다. `describe(context, id, key)`와 `describeContext`는 문자열을 반환해야 합니다.
- 배치, 입력 처리, 조합 판정, 번역, 스타일은 게임이 맡습니다. 어댑터가 사용하는 동안 두 요소의 자식은 외부에서 바꾸지 마세요. `dispose()`는 기존 자식 노드를 복원합니다. 카메라를 따라 움직이는 문구에는 `DOMHud`를 씁니다.

## 멀티 상태 배지

핀모리처럼 서버가 틱을 확정하고 클라이언트에서 실행하는 게임은 같은 영역·epoch 안의 **서버 확정 → 수신 → 적용 → 표시** 번호를 전달합니다. 동기화 시 다른 epoch의 번호를 빼지 않으며, 서버 샘플이 없거나 만료되면 서버 진행 차이는 `—`입니다. RTT는 앱 수준 왕복 시간으로 브라우저 콜백 대기를 포함할 수 있습니다.

```js
const status = new MultiplayerStatus({ tickMs: 100 });
const badge = mountMultiplayerStatusBadge(document.querySelector('#status'));
// 성공적으로 그린 프레임마다 (보간 미사용 시 마지막 인자를 false로 지정):
status.frame(now, displayedTick, appliedTick);
// 1초 단위 원천 계측값으로 연결 상태를 표시:
badge.update(status.sample(now, { epoch, receivedTick, appliedTick, server, rttMs }), 'ko');
```

`server`는 선택값이며 `{epoch, at, confirmedTick, clock, tps, clockTps, publishP99Ms, queueMaxMs, gate}`를 받습니다. `at`은 서버 벽시계가 아니라 샘플을 수신한 **로컬 단조 시각**입니다. `gate`의 `report`와 `transition`은 서버가 직접 관찰한 상태만 전달합니다. `phase`는 평소 `playing`, 입장 `connecting`, 전환·복귀 `syncing`을 사용합니다. 플레이 중 관찰 시점이 바뀌면 `reset()`을 호출합니다. `dispose()`는 DOM만 제거합니다.

배지는 데이터를 보내거나 시뮬레이션을 제어하지 않으며, 프레임 샘플 용량은 256입니다. 게임은 배치·스타일과 계산 원천을 소유합니다. 서버 시계 TPS와 영역 확정 TPS는 다르며, 다중 틱 패킷은 패킷 수 대신 틱 수를 기준으로 합니다. 표시 FPS는 성공적인 그리기 제출 빈도로 GPU 완료 수치가 아닙니다.

### 틱 여유: 보간·무보간 공통

`measureTickHeadroom(nowMs, needsTickAtMs, pendingTicks)`는 **새 확정 틱이 없으면 더 진행할 수 없는 로컬 시각 − 지금**을 반환합니다. 양수는 여유, 0은 경계, 음수의 크기는 데이터 대기 시간입니다. 이미 받은 틱이 밀려 있다면 음수로 표시하지 않습니다.

- 보간: `PresentationRuntime.frame(rafMs).nextTickNeededAtMs`를 그대로 사용합니다. 화면이 최신 확정 상태에 닿을 실제 시각이며 적응형 표시 속도를 반영합니다. 같은 적용 틱 번호여도 남은 표시 구간이 있으면 양수입니다.
- 무보간: 실제 다음 시뮬레이션 실행 예정 시각과 연속해 이미 받은 틱 수를 `fixedTickNeedAt(nextTickAtMs, readyTicks, tickMs)`에 넣습니다. 설정된 주기나 서버 번호만으로 마감을 추정하지 않습니다.
- 동일 epoch의 값만 비교합니다. 일시정지나 동기화 동안은 `null`을 전달합니다. `sample(now, { needsTickAtMs, ... })`와 별개로 `badge.updateHeadroom(value)`를 사용하면 TPS/FPS 재집계 없이 더 자주 숫자만 갱신할 수 있습니다.
- 배지의 기본 스타일은 작고 중립적입니다. 접힌 줄은 `19ms · 10T/56F · TH +80ms`처럼 짧게 표시하며 T/F는 적용 TPS/그리기 FPS이며 TH는 틱 여유(Tick Headroom)입니다. 자세한 이름과 값은 펼침 패널에서 표시합니다. 호스트의 위치는 게임이 정합니다. CSS 변수 `--gk-status-font-size`, `--gk-status-bg`, `--gk-status-panel`, `--gk-status-text`, `--gk-status-wait`로 맞추거나 `styles: false`로 기본 스타일을 끌 수 있습니다.
