# Simulation Host

권위 시뮬레이션을 한 실행 장소에 두고, 메인 스레드의 입력·렌더·UI와 분리할 때 씁니다. 핀모리 멀티처럼 소켓·틱 적용·체크포인트는 게임의 실행 팩토리가 소유하고, 메인은 화면에 필요한 바이트만 읽습니다. 이미 단순한 로컬 루프를 쓰는 게임에 강제로 끼우지 않습니다. inline은 같은 엔진의 실행 환경 폴백이지 별도 게임 규칙이 아닙니다.

## 호출

핀모리 공유 원정 이관의 호출 형태입니다. 아래 팩토리와 포즈 코덱은 소비 게임이 만드는 계약 예시이며, GameKit이 월드를 복제하거나 포맷을 강제하지 않습니다.

```js
// 공유 원정 화면. 워커를 못 쓰는 경우에만 메인에 시뮬레이션 코드를 로드한다.
const host = await createSimulationHost({
    workerUrl: new URL('./expedition-worker.js', import.meta.url),
    loadInlineRuntime: async () => (await import('./expedition-runtime.js')).createExpeditionRuntime,
    frameBytes: EXPEDITION_FRAME_BYTES,
    init: { endpoint, profile },
    onEvent: handleExpeditionEvent,
    onError: showMultiplayerDisconnected,
});
host.send({ type: 'input', command });
host.readFrame(readAndCopyPose);
await host.close();
```

```js
// expedition-worker.js: 메인과 동일한 게임 팩토리를 불러와서 연결한다.
import { installSimulationWorker } from './pinned-simulation-host.js';
import { createExpeditionRuntime } from './expedition-runtime.js';
installSimulationWorker(createExpeditionRuntime);
```

팩토리 `createRuntime(io, init)`는 동기적으로 `{ command(value), close() }`를 반환합니다. 비동기 소켓 합류는 팩토리가 시작한 뒤 게임 이벤트로 알립니다. 게임의 tick·입력 순서·확정 규칙·롤백·가시성 처리·스냅샷은 이 런타임 하나에 둡니다. 워커는 페이지 import map을 공유하지 않으므로 게임의 배포 방식으로 해당 엔트리의 ESM 경로를 해석해야 합니다.

## 실행 모드

| 실행 모드  | 선택 조건                                                            | 실제 경로                                                       |
| ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| `shared`   | 모듈 Worker 시작 가능, 교차 출처 격리, `SharedArrayBuffer` 사용 가능 | 워커와 메인이 공유하는 고정 슬롯에서 완료 표본만 읽음           |
| `transfer` | 모듈 Worker 시작 가능, 공유 메모리 불가                              | 고정 개수 `ArrayBuffer`를 transfer list로 인계하고 소비 후 반환 |
| `inline`   | 워커 준비 불가, 메인 팩토리 제공                                     | DOM과 같은 스레드에서 동일 런타임을 실행하며 메시지 순서를 유지 |

기본값 `auto`는 이 순서로 고릅니다. 항상 로드된 코어를 쓰는 게임은 `createRuntime`을, 워커 사용 시 메인에 시뮬레이션 코드를 로드하지 않을 게임은 `loadInlineRuntime`을 전달합니다. 둘 중 하나만 사용합니다. 모드를 명시하면 폴백하지 않습니다. 인라인에는 `MessageChannel` 및 GameKit의 기본 브라우저 기능이 필요합니다. GameKit은 배포 서버의 격리 헤더를 변경하지 않습니다. Transferable을 쓰기 전에 소유권 인계가 양방향에서 실제로 일어나는지 확인합니다. 인라인은 인계도 안 되는 환경에선 고정 크기 표시 바이트만 복제합니다.

준비 단계에서 팩토리를 실행하지 않습니다. 시작 메시지를 보낸 뒤에는 실패해도 다른 런타임을 자동으로 만들지 않습니다. 먼저 실행한 팩토리가 소켓을 열었거나 틱을 전진시켰을 수 있기 때문입니다. 게임이 오류를 표시하고 재접속 정책을 결정합니다. `close()`는 멱등이며 런타임 정리를 요청한 뒤 상대가 응답하지 않으면 워커를 종료합니다.

## 레인과 프레임 수명

- `send(value)`와 `io.emit(event)`는 각각 구조화 복제되는 순서 있는 메시지입니다. 표시 슬롯이 모자라도 여기로 들어온 명령과 이벤트는 버리지 않습니다. 확정된 이벤트를 내보낼 시점, 중복 키, 탭 복귀 시 오래된 연출을 생략하는 판단은 게임이 맡습니다. `send`는 호스트가 종료 중이면 `false`고 그 외에는 전송을 요청했다는 `true`이지 서버 승인 증거는 아닙니다.
- `io.publish(write)`는 고정된 `Uint8Array`에 동기적으로 씁니다. 게시할 슬롯이 없으면 콜백을 호출하지 않고 `false`입니다. 서로 다른 실행 모드에서 일부 표시 표본이 건너뛰어도 게임 결과와 일회성 이벤트는 같아야 합니다.
- `host.readFrame(visit)`는 그 순간 받은 최신 미소비 표본을 읽고 슬롯을 돌려줍니다. 방문 중에는 워커가 해당 슬롯을 덮지 않습니다. 읽기·쓰기 뷰를 비동기 작업에 넘기거나 콜백 밖에 보관하지 않습니다. 필요한 포즈 값만 메인의 재사용 버퍼에 복사합니다. 슬롯이 없으면 기다리지 않고 직전 화면을 유지합니다.
- 프레임은 게임이 정의한 epoch/tick/pose 바이트입니다. 워커와 창 양쪽 시간을 대조할 때는 각 컨텍스트의 상대 `performance.now()`만 비교하지 않습니다. 전체 스냅샷·JSON 체크포인트는 렌더 레인에 넣지 않습니다. 지속 UI 상태 같은 메시지 역시 월드 복제 경로로 쓰지 않습니다.

메인에 남는 일은 입력 수집·카메라·보간·GPU 제출·HUD와 사운드 재생입니다. 예측·복구 중간 상태가 아니라 소비자가 보여 주기로 결정한 일관된 틱만 게시합니다. `simulation-host`는 틱 루프나 렌더러를 만들지 않습니다.
