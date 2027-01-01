# simloop

**대표 사례:** [pinmori `src/main.js`](https://github.com/byh-playground/pinmori/blob/main/src/main.js) (2026-12-19 main 확인)

**HTML 실행 프리뷰:** [simloop-input-preview](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/simloop-input-preview.html)

## 언제 쓰나

- **고정 논리 tick**과 실제 시간 누적을 분리해 시뮬을 돌리고, 렌더는 rAF에서 따로 하고 싶을 때(`createLoop`). 숨김·긴 지연 뒤 backlog 정책도 맡습니다.
- 표시용 복사와 게시가 전투 틱과 겹치면 보간 시계의 마감까지 두 작업을 나누고 싶을 때(`PresentationStages`).
- 온라인 입력을 서버 확정 전에 로컬에서 먼저 보여 주고 싶을 때(`LocalInputPreview`).

## 쓰는 모양

```js
// pinmori/src/main.js (줄임)
loop = createLoop({
    session,
    rates: { baseHz, inputHz },
    frame: { minHz: 60 }, // 프레임 제한: 60 fps 이상을 지키는 화면 주사의 정수 배로 그립니다
    getInput,
    canAdvance: () => Boolean(session?.ready && !session.failure && !paused),
    onAdvance(result, submission, tickTimeMs) {
        presentation.capture(packet(), tickTimeMs); // 게시: 그 틱의 예정 시각
        confirmEvents();
    },
    onInputRelease: clearDeviceState,
    onError: (error) => simulationFailed(error),
    render: ({ frameTimeMs }) => renderScene(presentation.frame(frameTimeMs)), // 표시: 화면 프레임 시각
});
loop.start();
```

게시 시각과 표시 시각은 루프가 넘겨 주는 값을 그대로 씁니다. `performance.now()`를 직접 읽어 넘기지 않습니다([프레임 제한과 표시 시각](#프레임-제한과-표시-시각)).

## 쓰지 말아야 할 때

| 이런 일                            | 대신                                                      |
| ---------------------------------- | --------------------------------------------------------- |
| 카드·타이틀의 격리된 재생·반복     | [scenario](../scenario/README.md) (내부에서 이 모듈을 씀) |
| 비긴급 작업을 tick 예산으로 나누기 | [work-scheduler](../work-scheduler/README.md)             |
| 브라우저 freeze·OS suspend 중 실행 | 보장하지 않습니다                                         |

## 상세

고정 논리 tick과 실제 시간 누적을 분리합니다. session capability를 받아 poll/advance/render를 조합합니다.

공개 API: `createLoop`, 선택 기능 `LocalInputPreview`·`PresentationStages`. 외부 import가 없는 `dist/simloop.js` 하나로 사용할 수 있습니다. 도구 설치나 다른 모듈 초기화는 필요하지 않습니다.

`loop.start()`는 자동 rAF로 `observeInput → 틱 진행 → 그리기`를 합니다. rAF를 게임이 소유해야 하면(세션이 없을 때도 그리는 화면 등) 같은 본문인 `loop.frame(timestamp)`를 rAF 콜백에서 부릅니다. timestamp는 rAF가 준 값을 그대로 넘깁니다. 한 호출이 프레임 제한 판정, 입력 관찰, 밀린 틱 진행, 그리기를 순서대로 하고, 그렸으면 `true`를 돌려줍니다(프레임 제한이 건너뛰었거나 진행이 실패하면 `false`). 표시 상한 때문에 rAF를 소유할 필요는 없습니다(`frame: { minHz }`).

```js
function onFrame(timestamp) {
    loop.frame(timestamp); // rAF timestamp 그대로. observeInput → pulse(render:false, input:false) → render를 직접 조합하지 않습니다
    requestAnimationFrame(onFrame);
}
requestAnimationFrame(onFrame);
// 선택: 탭이 숨겨지거나 rAF가 멈춘 동안의 진행·연결 정비용 보조 타이머. 같은 accumulator를 쓰므로 틱이 겹치지 않습니다.
const pump = createDeadlineScheduler({
    getIntervalMs: () => 1000 / session.profile.tickRate,
    pulse: (now) => loop.pulse(now, { render: false, input: false }),
    onGap: () => loop.resetTiming(),
});
pump.start();
```

타이머만으로 틱을 돌리고 rAF는 `loop.render()`만 호출하는 배선은 권하지 않습니다. 발배구 Android Chrome에서 화면을 터치한 직후 타이머 태스크가 50~150ms 실행되지 않았고(rAF는 계속 호출됨) 그동안 경기가 멈춘 채 같은 자세가 반복해 그려졌으며, 따라잡기 상한을 넘은 시간은 버려졌습니다. 내부 원인은 확인하지 않은 관찰된 현상이며, 다른 상황에서 브라우저가 타이머를 늦출 때도 같은 모양일 수 있습니다. rAF가 도는 동안 rAF에서도 밀린 틱을 진행하면 이 구간이 사라집니다.

`loop.pulse(timestamp, {render:false})`와 `loop.render()`로 timer pump와 rAF 표현을 분리할 수도 있습니다(보조 타이머와 그리기만 하는 rAF가 필요할 때). 기존 `pulse(timestamp)`는 계속 render를 호출합니다. `loop.render()`는 poll/advance/input 제출을 실행하지 않습니다. [RoomSession 예제](../rollback/examples/availability/index.html)는 rAF에서 `loop.frame`을 부르고 단일 deadline scheduler를 보조로 둡니다. 숨김은 입력 해제이며, 큰 gap 뒤 timing을 초기화하고 RoomSession이 복귀 checkpoint를 처리합니다. 브라우저 freeze·OS suspend 중 실행을 보장하지 않습니다.

기존 rollback-netcode의 동일 함수를 책임별로 이동했습니다. [공개 타입](./index.d.ts), [개발 계약](../rollback/CONTRACT.md), [상세 사용법과 이전](../rollback/docs/api-migration.md)을 따릅니다. 이 모듈은 게임 규칙·권위 상태를 정의하지 않습니다.

### 표시 준비와 게시를 나누는 PresentationStages

같은 스레드에서 전투 계산과 그리기가 겹친다면, 그 틱을 마친 뒤에도 이전 표본으로 계속 그릴 수 있는지 확인합니다. `PresentationStages`는 표시용 상태 한 개의 준비와 게시를 나눕니다. 기존 루프는 직접 연결했을 때만 달라집니다.

[쌀콩팡 0.201.0의 적용 사례](https://github.com/byh-playground/rally-frontier/pull/554)에서는 HUD를 포함한 전체 화면 갱신을 미뤘을 때 HUD가 최대 두 틱 뒤처졌습니다. 최종 구현은 식량·탄약·카드와 조작은 현재 상태에서 처리하고, 투사체는 즉시 게시하고, **같은 틱에 복사해 둔 병력의 표시 표본만** 분산합니다. 해당 버전은 SDK 0.67.64로 이력 범위를 직접 검사합니다. 0.67.68부터는 [보간 프레임의 게시 마감](../interpolation/README.md#다음-표본의-게시-마감)으로 같은 판단을 할 수 있습니다.

아래는 일반 속도에서 병력을 표시하는 경로입니다. `units`는 이미 초기 표본을 받은 bounded 보간기입니다. `takeView`는 현재 틱에만 사용하는 화면용 사본을 반환하며 `buildUnitPacket`은 그 사본으로 연속 표본을 만듭니다. 표본의 시뮬레이션 시각과 로컬 시계의 틱 예정 시각을 구분합니다.

```js
import { PresentationStages, createLoop } from './simloop.js';

let lastFrame = null;
let deadlineMs = null;
let advanced = false;
const STAGES = new PresentationStages({
    prepare: ({ view, tickTimeMs }) => ({ packet: buildUnitPacket(view), tickTimeMs }),
    publish: ({ packet, tickTimeMs }) => {
        lastFrame = null; // capture 후에는 직전 프레임의 메서드를 호출할 수 없습니다.
        units.capture(packet, tickTimeMs);
    },
});
const LOOP = createLoop({
    session,
    getInput,
    canAdvance() {
        STAGES.flush(); // 따라잡기와 보조 타이머도 다음 원본 변경 전에 완료
        return true;
    },
    onAdvance(result, _submission, tickTimeMs) {
        if (result.status !== 'advanced') {
            return;
        }
        const VIEW = takeView();
        updateHud(VIEW);
        publishProjectiles(VIEW, tickTimeMs);
        deadlineMs = lastFrame?.captureDeadlineMs(VIEW.timeMs) ?? null;
        STAGES.enqueue({ view: VIEW, tickTimeMs });
        advanced = true;
    },
    render({ frameTimeMs }) {
        if (frameTimeMs === null) {
            return;
        }
        STAGES.frame(frameTimeMs, deadlineMs, { advanced });
        advanced = false;
        lastFrame = units.frame(frameTimeMs);
        draw(lastFrame);
    },
});
LOOP.start();
```

`VIEW.timeMs`는 다음 병력 표본의 `packet.timeMs`와 같아야 합니다. 마감을 구할 때는 현재 유효한 **병력** 프레임을 사용합니다. HUD 조회처럼 실제로 그리지 않는 호출이 준비 작업을 실행하면 한 틱에 비용이 다시 몰립니다. 이런 조회는 마감에 도달한 경우에만 대기 작업을 완료하고, 그려야 할 프레임의 마지막 읽기 결과를 보관합니다.

| 상황                                                       | 실행                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| 틱을 처리한 화면이며 이전 표본으로 계속 표시할 수 있음     | 이번 그리기에는 기존 표본을 사용합니다.                                 |
| 다음 화면에서도 보간 여유가 있음                           | 먼저 준비하고 다음 호출에서 게시합니다.                                 |
| 직전 보간 프레임의 마감이 null이거나 이번 표시 시각에 도달 | 즉시 남은 단계를 끝냅니다.                                              |
| 한 프레임에서 여러 틱을 진행하거나 보조 타이머가 먼저 진행 | 다음 원본 변경 전 flush()로 남은 단계를 끝냅니다.                       |
| 롤백·재동기화·시점 이동·종료                               | cancel() 후 이전 프레임 참조와 마감을 버리고 새 표본을 즉시 게시합니다. |

- `enqueue`는 한 표본의 참조를 보관합니다. 준비 결과는 기존 화면과 독립적이어야 합니다. 대기 중 중복 등록과 재진입은 오류이며, 콜백 오류는 해당 작업을 폐기하고 호출자에게 전파합니다. 두 콜백은 동기 함수입니다.
- `frame`은 그리기 직전에 한 번만 호출합니다. `frame`과 `flush`는 해당 호출에서 게시했을 때만 true를 반환합니다. 마감은 표시 시계와 같은 시간축의 값입니다. 별도 마감이 있으면 두 마감 중 이른 값을 사용하고, 어느 쪽이든 즉시 게시가 필요하면 미루지 않습니다. 보간 버퍼의 설정 길이를 실제 여유로 간주하지 않습니다.
- 이 도구는 타이머를 만들지 않습니다. 보조 경로에서도 원본을 수정하기 전에 반드시 작업을 끝내야 합니다. poll 중 복구가 일어날 수 있다면 복구 경로에서 대기를 취소하고 새 표본을 즉시 반영합니다.
- 입력·명령 확정·충돌·승패·네트워크 처리는 미루지 않습니다. 조작부가 즉시 읽어야 하는 상태도 분리 대상에서 제외합니다. 표본을 늦게 게시하면 UI가 늦어질 수 있으므로 화면 간격과 표시 지연을 함께 재고, 표본에 여유가 없으면 동기 경로를 유지합니다.

## 프레임 제한과 표시 시각

### 프레임 제한 (`frame: { minHz }` · `FramePacer`)

`createLoop({ frame: { minHz: 60 } })`를 주면 자동 rAF(`loop.start()`)와 `loop.frame(timestamp)`가 같은 판정으로 프레임을 건너뜁니다. 옵션이 없으면 rAF마다 그립니다.

- 그리는 빈도는 화면 주사 k번마다 한 번이고, k는 빈도가 `minHz` 이상으로 남는 가장 큰 정수입니다. 주사율 표기 오차(59.94 Hz 등)를 받아들이려고 비율에 5% 여유를 두므로 빈도는 `minHz`의 약 95%까지 내려갈 수 있습니다(`minHz: 60`일 때 114 Hz 이상 화면부터 k = 2, 예: 117 Hz → 58.5 fps). `minHz: 60`이면 60 Hz 화면 60, 90 → 90, 120 → 60, 144 → 72, 165 → 82.5 fps입니다. 주사 간격의 정수 배로만 그려야 프레임 간격이 고릅니다. 목표 간격에 맞춰 남는 시간을 쌓으면 간격이 번갈아 달라지고, 매번 간격을 다시 재면 90·144 Hz에서 45·48 fps로 떨어집니다.
- 판정 규칙은 하나입니다: 직전에 그린 프레임에서 `min((k − 0.5) × 주사 간격, 0.95 × 1000/minHz)`만큼 지났으면 그립니다. 주사 간격은 최근 rAF 간격 15개의 중앙값입니다(탭 복귀·한두 프레임 지연은 추정을 움직이지 않습니다). 표본이 차기 전에는 프레임마다 그립니다. 뒤쪽 항은 추정이 길어진 뒤(느린 프레임이 이어진 뒤)에도 목표 간격이 지난 프레임을 버리지 않게 합니다. k는 비율이 경계를 0.05 넘을 때만 바뀌어 약 117 Hz처럼 경계에 걸린 화면에서 오가지 않습니다.
- 판정에는 rAF timestamp를 씁니다. 콜백이 실제로 도는 시각(`performance.now()`)은 앞선 주 스레드 작업만큼 늦어져, 그 시각으로 판정하면 늦게 돈 프레임의 다음 프레임이 간격 미달로 버려집니다(발배구에서 rAF 600번 중 430번만 그렸습니다).
- 건너뛴 프레임은 입력 관찰·틱 진행·그리기를 모두 하지 않습니다. 밀린 틱은 다음에 그리는 프레임(또는 보조 타이머)이 진행합니다.
- 세션이 없을 때도 그리는 화면(메뉴 등)은 같은 판정기 `FramePacer`를 직접 씁니다. rAF를 소유하지 않는 판정기이고 프레임 경로에서 할당하지 않습니다. 이때 루프에는 `frame` 옵션을 주지 않습니다(판정은 한 곳에서만).

```js
const pacer = new FramePacer({ minHz: 60 });
function onFrame(timestamp) {
    handle = requestAnimationFrame(onFrame);
    if (!pacer.accept(timestamp)) return; // true면 이 프레임을 그립니다
    if (loop) loop.frame(timestamp);
    else drawMenu(timestamp);
}
// rAF를 멈췄다 다시 시작할 때는 pacer.rebase()로 멈춘 동안의 간격을 표본에서 뺍니다.
```

### 게시 시각과 표시 시각

루프는 두 시각을 넘겨 줍니다. 게임은 어느 시계를 쓸지 고르지 않고 그대로 넘깁니다.

| 받는 곳                                     | 값                                                              | 넘길 곳                                   |
| ------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------- |
| `onAdvance(result, submission, tickTimeMs)` | 방금 끝난 틱의 예정 시각(`loop.simulationTimeMs`와 같은 값)     | 보간 `capture(packet, tickTimeMs)`        |
| `render({ frameTimeMs })`                   | 이 그리기의 화면 프레임 시각(`loop.frame`이 받은 rAF timestamp) | 보간 `frame(frameTimeMs)`, 카메라·연출 dt |

- 틱이 실제로 끝난 시각이나 콜백이 도는 시각을 표시에 쓰면 표시 시각 증가가 프레임마다 흔들립니다. 예정 시각과 프레임 시각은 고르게 늘어납니다.
- 프레임 시각은 직전 틱 예정 시각이나 보조 타이머가 `performance.now()`로 진행한 시각보다 과거일 수 있습니다. [interpolation](../interpolation/README.md#표시-시계)이 표시 시계를 소유하므로 게임이 보정하지 않습니다(프레임 읽기가 표시 시계를 흘리고 capture는 표본만 넣습니다). `loop.frame`도 틱 진행에는 루프가 본 마지막 시각보다 뒤로 가지 않는 값을 써서 같은 시간을 두 번 세지 않습니다.
- `loop.pulse(timestamp)`가 그릴 때의 `frameTimeMs`는 그 timestamp입니다. `loop.render(timestamp)`는 받은 시각을, 시각 없이 부르면 직전 프레임 시각을 넘깁니다(한 번도 없었으면 `null`).

## 소유권과 비용

pulse(timestampMs)는 자동 rAF와 같은 누적·pacing·maxCatchupSteps 경계를 사용합니다. getInput/onAdvance/beforeFrame/canAdvance/render를 사용하고 게임에 또 다른 accumulator를 만들지 않습니다. start만 전역 blur/visibility listener를 설치하며 stop이 해제합니다.

## 실행 취소·pacing·backlog

- `stop()`은 현재 pulse의 남은 callback/추가 tick/render를 취소합니다. callback 안에서 stop/start해도 이전 세대가 새 rAF 체인을 만들지 않습니다. 나중에 직접 부른 `pulse()`는 stopped 상태에서도 실행됩니다.
- session의 공개 scalar `pace`를 우선 읽어 진단용 전체 `metrics` snapshot 할당을 피합니다. 기존 capability는 `metrics.pace` fallback을 유지하며 step 결정당 한 번 읽습니다. `RollbackSession.metrics`는 여전히 독립 snapshot입니다.
- `backlogPolicy: 'drop'`이 기본값입니다. `maxBacklogTicks`(기본 8틱)를 넘는 한 번의 clock gap은 backlog를 폐기하고 현재 시각을 새 기준으로 삼습니다. 작은 지연만 기존 250ms elapsed clamp와 maxCatchupSteps 경계 안에서 처리합니다.
- 명시적 `backlogPolicy: 'retain'`은 elapsed와 미처리 debt를 제한 없이 보존하지만 pulse당 maxCatchupSteps만 실행합니다. held/stalled/canAdvance=false에서도 debt를 유지합니다. `maxBacklogTicks`는 retain의 누적 한도가 아니며, 이 정책은 backlog overflow callback을 호출하지 않습니다. retain timestamp는 단조 증가해야 하며 safe millisecond 범위를 넘는 debt는 오류로 중단합니다. 새로운 실시간 게임에서 backlog를 보존하면서 상한도 원하면 `defer`를 사용하세요.
- 명시적 `backlogPolicy: 'defer'`는 pulse의 elapsed를 누적하고, held/stalled/resimulating/canAdvance=false에서도 debt를 유지합니다. 각 pulse의 실제 `session.advance()` 횟수는 동일한 `maxCatchupSteps`로 제한됩니다. 따라서 대기한 시뮬레이션 tick을 건너뛰지 않고 순서대로 실행하되, due wall-clock debt는 `maxBacklogTicks` 범위로 제한합니다. 누적 부채가 이 한도를 넘으면 가장 오래된 초과 시간만 버리고 최신 `maxBacklogTicks` 구간을 유지하며 `onBacklogDrop(..., reason:'backlog-overflow')`을 호출합니다. 한 pulse의 elapsed 자체가 한도를 넘으면 기존 suspension 처리처럼 누적 부채를 비우고 현재 시각에서 다시 시작하며 `reason:'clock-gap'`을 보고합니다. defer timestamp는 단조 증가해야 합니다.
- `onBacklogDrop({elapsedMs,droppedMs,droppedTicks,timestamp,reason})`는 외부 driver의 시각 기준과 표시·진단 timeline을 재설정할 수 있는 경계입니다. `droppedTicks`는 버린 **wall-clock debt의 quantum 개수**이며 simulation tick ID나 실행 결과를 뜻하지 않습니다. `defer`에서 `droppedMs`는 실제 버린 누적 시간을, `elapsedMs`는 현재 pulse의 경과 시간을 나타냅니다. 기존 기본 `drop` callback은 `elapsedMs`, `droppedTicks`, `timestamp`를 계속 제공합니다. 게임 상태를 stale 클라이언트가 덮어쓰지 않도록 canonical snapshot 설치는 소비자 책임입니다.
- pause는 게임이 소유합니다. pause 전환과 resume에서 `resetTiming()`을 호출해 debt와 elapsed 기준을 지우면 pause 시간은 따라잡지 않습니다. `start()`도 timing을 초기화합니다. retain은 pause를 자동 추측하지 않습니다.
- `defer`도 pause를 자동 추측하지 않습니다. 명시적 pause/resume에서 `resetTiming()`을 호출하고, 자동 loop는 document hidden에서 held input을 해제한 뒤 timing/debt를 reset합니다. 숨김·pause 이전의 debt는 새 시뮬레이션 tick으로 replay되지 않습니다.

## 선택적 로컬 입력 미리보기

`loop.observeInput(timestamp)`가 권위 틱 전에 같은 `getInput()`을 관찰합니다. 자동 RAF loop는 프레임마다 이 경로를 사용하고, 외부 RAF와 deadline timer를 조합할 때는 RAF에서 `loop.frame`(observeInput 포함), timer에서 pulse를 호출합니다. pulse는 관찰된 held bytes를 사용하며 명령을 canonical queue에 한 번만 제출합니다. 틱 사이의 held 변경은 하나의 미래 표본을 교체하고 edge 명령은 순서대로 축적합니다. `observationId`는 preview 관측 식별자입니다. submitInput 지원 session은 관측 즉시 SDK command sequence를 할당하고 매 틱 `session.localCaptureSequence`(정수)로 새 capture가 있는지 보고, 있을 때만 `session.readLocalCaptures(afterSequence, out)`로 받은 capture의 정확한 executeTick에서 확인합니다. `localInputState`는 매번 전체를 복사하는 진단용 값이라 loop는 읽지 않습니다. RoomSession의 metadata tick은 baseTick을 포함한 global tick입니다.

rAF가 deadline보다 느리거나 정지해도 pulse는 관찰 cache의 나이가 한 simulation quantum(`1000/tickRate` ms) 이상이면 canonical advance 전에 같은 observeInput/getInput 경로로 갱신합니다. quantum 안의 최근 관찰과 동일 timestamp는 재사용합니다. device edge의 수집·소비도 getInput 안의 이 단일 경로에서 수행해야 하며 별도 RAF collector를 중복 호출하지 않습니다. deadline fallback은 관찰만 추가하고 authority/command를 두 번 실행하지 않습니다.

`LocalInputPreview.observe()`는 별도 scope에서 같은 update로 미래 표본을 계산하고 `PresentationRuntime`는 그 표본을 schema/time으로 매 RAF 평가합니다. 동일 입력/명령 관찰은 캐시되어 fork를 실행하지 않습니다. 변경된 held 관찰은 기존 미래 한 틱을 다시 계산하며 RAF 수만큼 세계 시간을 증가시키지 않습니다. `fork.restore(snapshot)`를 제공하면 명시적 detached scope를 재사용합니다. 실제 authority에 snapshot을 설치하지 않습니다.

scope가 authority tick마다 전체 checkpoint를 다시 설치하지 않도록 선택적 `continueFromCheckpoint()`을 제공합니다. 게임은 `continuationKey`를 이전 snapshot 이후의 원격 입력·명령이 동일할 때만 재사용되는 정확한 stable key로 만들어야 합니다. API는 바로 전 authority tick에 예측 fork가 실행한 local input과 confirmed command sequence도 일치할 때만 snapshot 없이 경계를 확정하고, 하나라도 다르면 `false`를 반환해 일반 `reconcile(snapshot, ...)` fallback을 사용합니다. 이때 예측 branch가 예상한 다음 tick과 정확히 일치해야 하며 추정이나 hash 유사성만으로 이어가지 않습니다. confirm 이후 실제 입력 관찰은 현재 fork에서 이어서 한 번 실행합니다. 입력 변경으로 이전 미래 표본을 되감아야 하고 저장 snapshot이 오래됐다면 생성자에 전달한 선택적 `captureSnapshot()`을 불러 현재 권위 상태에서 rebase합니다. 변경된 remote key, 명령 미확정, revision/epoch/tick gap, rollback, pause 또는 lifecycle 전환은 fast continuation을 거부합니다.

새 입력 관찰 없이 deadline이 진행된 경우에는 선택적 `advanceConfirmedCheckpoint()`으로 detached local fork를 한 번만 따라잡을 수 있습니다. 직전 checkpoint와 연속된 tick·revision·epoch·remote key, 같은 confirmed command maximum, 현재 fork 위치, 정확한 immutable input을 요구하며, 미확인 명령이나 pending/observed forecast가 있으면 거부합니다. 연속해서 여러 tick을 추측하지 않도록 full snapshot rebase 전에 최대 한 confirmed-only step만 허용합니다. 이 경로도 authority 상태를 수정하지 않습니다. 조건이 맞지 않으면 `false`를 처리하고 기존 `reconcile(snapshot, ...)`로 복구하세요.

`metrics.confirmedAdvances`, `confirmedAdvanceMs`, aggregate reject 및 `confirmedAdvanceRejected*` reason counters로 실제 사용 여부·CPU 비용·fallback 조건을 분리해 확인할 수 있습니다.

`createDeadlineScheduler({getIntervalMs,pulse,maxBacklogTicks,onGap})`가 단일 timeout과 deadline cadence를 소유합니다. start/stop, wake(즉시 전달하되 deadline 유지), rebase(pause/resume/TPS 이후), running/deadlineMs를 제공합니다. 게임은 UI·persist·session gating만 결정합니다. 큰 gap은 미처리 deadline을 버리고 다시 기준을 잡으며 timer 지연과 게임 step을 선점할 수는 없습니다.

수동 deadline owner가 loop.start를 사용하지 않으면 자동 blur/visibility listener도 설치되지 않습니다. 그 owner의 기존 device/UI 해제 listener 다음에 window blur 및 document.hidden 경계에서 `loop.releaseInput()`을 호출하세요. 이 공개 API는 cached held 관찰·SDK held input·preview를 함께 지우며 다음 pulse는 같은 getInput 경로에서 neutral을 다시 관찰합니다. 이미 관찰한 edge 명령은 tick 소비 전까지 유지합니다. `releaseInput()`, `resetTiming()`, `stop()`은 장치 held/표현/스케줄 경계이지 명령 취소가 아니며, 재개 뒤 같은 SDK command sequence로 한 번만 제출·capture됩니다. 게임 세계를 교체해 미소비 intent도 폐기해야 한다면 기존 loop/session을 재사용하지 말고 새 수명주기를 만드세요. UI command를 중복 제출하지 않고 별도 RAF loop를 시작하지 않습니다.

입력 지연·room baseTick으로 capture 사이의 실행 tick이 떨어져 있으면 그 간격도 실제 fork step으로 재생합니다. `reconcile({input,...})`에 게임이 확인한 baseline held bytes를 명시합니다(`localInputState.replayInput`이 현재 immutable frame을 알고 있으면 사용 가능). 없으면 gap prediction은 오류로 중단하며 입력이나 게임 규칙을 추측하지 않습니다. `executedInput`은 실제 step이 없었던 새 core에서는 null입니다. canonical command의 executeTick은 그대로 유지하고 provisional observation만 그 뒤의 제한된 미래 slot에서 평가합니다. gap tick도 maxFutureTicks와 비용 계측에 포함합니다.

게임이 `{input,commands,predict:false}`를 관찰하면 미확정 canonical command를 보존하면서 coalesced prediction slot을 해제합니다. idle/자동 실행 등 새 로컬 intent가 없을 때 매 authority tick마다 세계를 복제할 필요가 없으며, 다음 실제 intent에서 현재 완료 snapshot으로 rebase할 수 있습니다. `submit` 별칭은 제공하지 않습니다.

`LocalInputPreview`는 권위 simulation이 아니라, 앱이 준 확정 snapshot에서 만든 **명시적 detached fork**에만 `step(input, context)`를 호출합니다. 어댑터의 fork step은 기존 게임 update 함수를 재사용하고 모든 외부 효과를 억제해야 합니다. 라이브 session의 save/load 왕복, live closure, 행동 이름별 분기, DOM callback의 게임 로직 실행은 지원하지 않습니다. snapshot cloning/forking은 어댑터 경계에 있으며 실패해도 `createLoop`는 이미 수행한 단일 `session.advance(input)`을 취소하거나 두 번 제출하지 않습니다.

```js
const preview = new LocalInputPreview({
    createFork: (detachedSnapshot) => game.createDetachedSimulation(detachedSnapshot),
    readEntities: (fork) => fork.localRenderEntities(),
    presentation, // PresentationRuntime의 selectPreview/capturePreview capability
    maxPendingInputs: 8,
    maxFutureTicks: 8,
    maxAgeMs: 250,
});
preview.reconcile({ snapshot: confirmedSnapshot, revision, tick, epoch, confirmedSequence, timeMs, mode: 'reset' });
const loop = createLoop({ session, inputPreview: preview, getInput, render });
// 실제 확정 표본이 도착할 때 해당 detached checkpoint를 다시 제공
preview.reconcile({ snapshot, revision, tick, epoch, confirmedSequence, timeMs, mode: 'continuous' });
```

`createLoop`은 일반 입력 bytes 또는 `{input, commands:[{payload}]}` sample을 받습니다. 둘 다 **같은 getInput/sample 경로**에서 왔으며, packet의 각 command는 `session.queueCommand(payload)`로 한 번 제출하고 SDK가 반환한 원래 command sequence와 detached payload를 그 tick의 fork step context에 함께 전달합니다. input submission sequence와 SDK command sequence는 별도 namespace로 확인·보관합니다. commands가 있는 packet은 해당 session이 `queueCommand`를 제공해야 합니다. 기존 raw-bytes `getInput`은 그대로 동작합니다. pending 이력은 기본 최대 8개이며 tick horizon도 기본 8, 확인 snapshot의 유효 기간은 기본 250ms입니다. epoch/lifecycle reset·blur·visibility 숨김·stop은 prediction을 지웁니다. 큰 clock gap에서는 선택 capability의 `clockGap()`이 표시 preview만 해제하고, 다음 정확한 tick·input·remote continuation key 확인을 통과한 경우에만 기존 fork를 이어갑니다. 불일치하면 새 authority snapshot으로 rebase하고 `clockGap()`이 없는 capability는 기존처럼 clear합니다. load/reset/teleport/join/resync는 pending 입력을 버리고 새 checkpoint를 요구하며 rollback은 확인된 input/command sequence까지 제거한 뒤 나머지를 checkpoint부터 재생합니다. 재활성화와 lifecycle 이후에는 새로운 확인 checkpoint를 reconcile하세요.

`onAdvance(result, submission)`의 두 번째 값은 새로운 immutable capture에서 `{sequence,captureTick,executeTick,epoch,timeMs,commands}`를 제공합니다. held/stalled에서도 로컬 입력이 이미 capture될 수 있으므로 advanced 결과로 확인하지 않습니다. `reconcile`의 tick은 실제 snapshot boundary이며 그보다 앞에서 실행된 capture만 제거합니다. `confirmedCommandSequence`는 실행한 SDK command maxima입니다. `flushInput(timestamp)`는 같은 관찰·제출 경로를 실행하며 권위 tick을 강제로 진행하지 않습니다.

`PresentationRuntime`는 선택된 local identity의 현재 표시에서 실제 fork 미래 표본까지 schema 곡선을 매 RAF 평가합니다. 입력이 바뀌거나 canonical 경계가 바뀔 때만 bounded restore/replay를 하고, 동일 held 관찰에는 저장한 미래 표본을 재사용합니다. remote ID는 선택하지 않으면 authoritative track만 표시합니다. timer/step callback은 협력형이며 거대한 게임 update를 하드 실시간으로 선점하지 않습니다.

`metrics`는 추정 snapshot clone/correction bytes, replay 입력 bytes, clone/fork/replay/correction 시간을 구분합니다. `PresentationRuntime.previewMetrics`는 schema capture 시간과 선언-field/shape 기준 추정 capture bytes를 계측합니다. 이는 정밀 heap allocation/전송 bytes나 FPS 개선 증명이 아닙니다. preview OFF는 기존 input/session 경로를 그대로 쓰며, 선택 기능은 [실제 입력/WebGL 예제](./examples/input-preview/index.html)와 browser E2E에서 별도로 확인합니다.

## 입력 수집·제출 주기 분리

장치 이벤트에서 상태와 edge queue를 갱신한 뒤 `loop.observeInput(performance.now())`을 호출합니다. `submitInput` capability가 있는 session은 held input과 미제출 명령을 즉시 전송합니다. 기존 LocalInputPreview도 같은 호출에서 관측하며 ACK나 다음 tick을 기다리지 않습니다. 명시적인 observeInput은 같은 timestamp에도 새 이벤트를 읽습니다.

주기적인 장치 수집·네트워크 정비는 `loop.pollInput(timestamp)`, 보조 simulation pump는 `loop.pulse(timestamp,{render:false,input:false})`, RAF는 `loop.frame(timestamp)`로 분리합니다. input:false는 pulse의 장치 재수집을 막으며 session.poll/advance의 기존 정비는 유지합니다. 처음에는 observeInput으로 샘플을 준비하세요. 명령은 getInput packet에서 한 번만 반환합니다.

flushInput은 관측·제출만 실행하며 accumulator나 simulation tick을 강제로 진행하지 않습니다. 저장 완료가 권위 실행을 요구하면 명령의 확정 경계를 기다려야 합니다. 일반 simulation capability에는 submitInput이 필요 없습니다.

[실행 예제](../rollback/examples/availability/index.html)는 이벤트 즉시 제출, 60Hz 장치 정비, profile의 고정 simulation TPS, 독립 RAF를 사용합니다. 60Hz는 예제의 장치 주기이며 SDK 기본 TPS가 아닙니다. [측정과 한계](./docs/input-latency.md)를 참고하세요.

protocol 3은 이벤트에서 명령별 불변 T를 예약합니다. 한 pump가 여러 프레임을 봉인하면 localInputState.captures를 sequence별로 한 번씩 기존 LocalInputPreview에 전달합니다. 게임은 reconciled 이벤트에서 원격 보정을 PresentationRuntime에 publish합니다. [원격 적용 검사](./docs/remote-input-application.md).

### 진행 중 액션의 예측 수명

`LocalInputPreview({isActive: fork => fork.hasActiveAction})`는 새 장치 입력과 별개인 detached 액션의 수명을 선언합니다. 옵션이 없으면 기존 동작을 유지합니다. `createLoop`는 `predict:false`인 neutral sample에서도 `preview.active`가 참이면 같은 입력 바이트로 예측을 이어갑니다. 이미 제출된 one-shot Command는 다시 제출하지 않습니다. pending 명령과 활성 액션이 끝나면 기존 release/reconcile 경로로 권위 표시에 복귀합니다. callback은 fork만 읽으며 게임 TPS나 액션 종류는 모듈이 알지 않습니다. lifecycle clear/reset과 rollback 규칙은 그대로 적용됩니다.

### 공통 기준 주파수와 루프 소유 마감

`createLoop({rates:{baseHz:60,inputHz:60},session,...})`는 session의 tickRate까지 기준 주파수의 정수 분주인지 검사합니다. 양의 정수 주파수만 허용하며 baseHz/tickRate/inputHz가 60/30/60은 가능하고 60/45/60은 RangeError입니다. `clockRates`를 별도로 호출할 수도 있습니다. 물리 디스플레이 주파수나 타이머 정확도를 요구하지 않습니다. 표시 빈도는 화면 주사율로 정해지므로 rates에 두지 않고 `frame.minHz`로 정합니다. `renderHz` 같은 모르는 키는 TypeError입니다.

보조 시뮬레이션 timer는 `createDeadlineScheduler({getDeadlineMs:()=>loop.nextDeadlineMs,pulse:now=>loop.pulse(now,{render:false,input:false})})`로 연결합니다. 루프만 실제 경과시간과 다음 tick을 계산하며 timer는 별도 주기를 누적하거나 backlog를 버리지 않습니다. 초기/타이밍 reset의 null deadline은 즉시 초기화 pulse로 처리합니다. 입력 이벤트는 계속 observeInput을 즉시 호출하고, RAF는 `loop.frame`으로 밀린 틱을 함께 진행합니다(타이머만 믿으면 터치 직후처럼 타이머가 늦어지는 때 멈춥니다).

`backlogPolicy:'retain'`은 긴 지연에도 누적 시간을 보존하며 maxCatchupSteps씩 나누어 실제 catch-up합니다. 명시적인 pause/reset은 별도 lifecycle입니다. preview의 표시 구간은 fork가 전진한 전체 미래 tick 길이를 사용하여 held 입력의 한 틱/두 틱 예측이 같은 1틱 길이로 압축되지 않게 합니다.

`loop.simulationTimeMs`는 현재 완료된 경계의 로컬 단조 시각입니다(null은 초기화 전). preview reconcile에 `phaseStartMs:loop.simulationTimeMs`를 전달하면 snapshot을 실제 게시한 `timeMs`와 tick의 표시 시작 시각을 분리할 수 있습니다. `phaseStartMs`는 유한하고 timeMs보다 미래가 아니어야 합니다. `nextDeadlineMs`는 초기화 전 null이며, 지연된 backlog가 있으면 즉시 다시 깨울 시각을 반환합니다. deadline scheduler의 getDeadlineMs 모드는 getIntervalMs와 함께 사용할 수 없습니다.

일반 `reconcile`에서 pending 입력이 끝나면 표시 계층의 `releasePreview(timeMs)`로 넘깁니다.
지연 authority를 사용하는 경우 현재 로컬 pose를 과거 표시 이력으로 즉시 되돌리지 않습니다.
reset/rollback 같은 불연속 경계의 강제 clear는 유지합니다.

## backlog telemetry

`onBacklogDrop`은 모든 누락 시간을 `droppedMs`로 보고합니다. `droppedTicks`는
`floor(droppedMs / quantum)`이므로 양수인 sub-tick 손실은 0일 수 있습니다. `reason`은
`clock-gap`, `input-dt-clamp`, `backlog-overflow`, `drop-policy`로 누락 원인을 구분합니다.

### 입력 응답 시간

- `ResponseClock(rate, earlyMs)`의 advance(now, edge, step)는 버튼 입력에 한해 다음 경계를 최대 earlyMs만큼 앞당기고 절대 주기를 유지합니다. stalled 또는 resimulating이면 다음 폴에서 재시도합니다. 입장 전 reset(now)을 호출합니다.
- `SampleAxis(unit)`는 연속 좌표의 마지막 표본에서 한 단위 미만 변화는 유지합니다. 게임의 영역 경계와 클릭 순간의 원본은 호출자가 처리합니다.
- `RenderBudget(gl)`은 available()이 참일 때만 GPU 제출을 허용하고 제출 직후 submitted(), 종료 시 reset()을 호출합니다. 시뮬레이션이나 입력은 생략하지 않습니다.
- `ResponseSamples(capacity)`는 최근 밀리초 표본에 대해 summary()로 count, p50, p95, p99를 반환합니다. 빈 구간의 백분위는 null입니다.
