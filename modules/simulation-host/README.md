# Simulation Host

**대표 사례:** [pinmori `src/expedition-client.js`](https://github.com/byh-playground/pinmori/blob/main/src/expedition-client.js) (2026-12-19 main 확인)

권위 시뮬레이션을 한 실행 장소에 두고, 메인 스레드의 입력·렌더·UI와 분리할 때 씁니다. 핀모리 멀티처럼 소켓·틱 적용·체크포인트는 게임의 실행 팩토리가 소유하고, 메인은 화면에 필요한 바이트만 읽습니다. GameKit으로 개발하는 게임에서는 [DEV-039](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#simulation-off-main-thread)에 따라 이 분리가 필수 조건이며, 싱글/멀티와 무관하게 Worker가 기본입니다. GameKit을 쓰지 않는 목업·장난감 단계에서는 요구하지 않습니다. 예외로 Main에서 실행하려면 왜 Worker가 불가하거나 과한지·측정된 시뮬레이션 부하·규칙 SSOT와 Worker 전환 가능 경계 유지 여부·전환 조건과 시점을 선제 보고해 사용자 허용을 받아야 하며, 측정 기록만으로 자동 허용되지 않습니다. inline은 같은 엔진의 실행 환경 폴백이지 동등한 선택지나 별도 게임 규칙이 아니며, 진단 기록이 있는 환경 폴백은 예외 절차 대상이 아닙니다.

## 호출

핀모리 공유 원정 이관의 호출 형태입니다. 아래 팩토리와 포즈 코덱은 소비 게임이 만드는 계약 예시이며, GameKit이 월드를 복제하거나 포맷을 강제하지 않습니다.

```js
// 공유 원정 화면: 실행 모드와 무관하게 이 런타임 URL 한 곳만 사용한다.
const host = await createSimulationHost({
    runtimeModuleUrl: new URL('./expedition-runtime.js', import.meta.url),
    workerUrl: new URL('./vendor/gamekit/simulation-host-worker.js', import.meta.url),
    frameBytes: EXPEDITION_FRAME_BYTES,
    init: { endpoint, profile },
    onEvent: handleExpeditionEvent,
    onError: showMultiplayerDisconnected,
});
host.send({ type: 'input', command });
host.readFrame(readAndCopyPose);
await host.close();
```

`expedition-runtime.js`는 `export function createSimulationRuntime(io, init)` 하나를 제공하고 동기적으로 `{ command(value), close() }`를 반환합니다. 비동기 소켓 합류는 팩토리가 시작된 뒤 게임 이벤트로 알립니다. 게임의 tick·입력 순서·확정 규칙·롤백·가시성 처리·스냅샷은 이 런타임 한 곳에 둡니다. 모듈 최상위에서 소켓이나 세계를 시작하면 안 됩니다.

Worker와 인라인은 **같은 런타임 URL과 같은 export**를 로드합니다. Worker가 정상이라면 메인은 게임 시뮬레이션 모듈을 로드하지 않습니다. `simulation-host.js`를 같은 출처에서 서비스할 때는 기본으로 옆의 `simulation-host-worker.js`를 사용합니다. SDK를 CDN에서 읽는 게임은 같은 고정 릴리스의 워커 번들을 게임과 같은 출처에서 서비스하고 `workerUrl`을 넘깁니다. 게임에서 Worker를 직접 생성하거나 자체 핸드셰이크·버퍼 폴백을 구현하지 않습니다. 전용 엔트리 URL이 필요하면 SDK 모듈을 가져와 `installSimulationWorker()`만 호출합니다. 워커는 페이지 import map을 공유하지 않으므로 런타임 그래프는 두 환경에서 해석되는 ESM URL 또는 동일하게 빌드된 단일 엔트리여야 합니다.

## 실행 모드

| 실행 모드  | 선택 조건                                                            | 실제 경로                                                       |
| ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------- |
| `shared`   | 모듈 Worker 시작 가능, 교차 출처 격리, `SharedArrayBuffer` 사용 가능 | 워커와 메인이 공유하는 고정 슬롯에서 완료 표본만 읽음           |
| `transfer` | 모듈 Worker 시작 가능, 공유 메모리 불가                              | 고정 개수 `ArrayBuffer`를 transfer list로 인계하고 소비 후 반환 |
| `inline`   | 워커 준비 불가                                                       | DOM과 같은 스레드에서 동일 런타임을 실행하며 메시지 순서를 유지 |

기본값 `auto`는 이 순서로 고릅니다. 실제로 선택된 모드는 `host.mode`로 읽을 수 있으며, 게임은 강등(inline) 사실을 진단 화면·로그에 기록해야 합니다. 모드를 명시하면 폴백하지 않습니다. 명시한 모드를 준비할 수 없으면(예: 격리되지 않은 환경에서 `shared`) `createSimulationHost`는 `No supported simulation adapter` 오류로 reject되고, 준비 중 실패하면 원래 오류를 그대로 던집니다. 인라인에는 `MessageChannel` 및 GameKit의 기본 브라우저 기능이 필요합니다. GameKit은 배포 서버의 격리 헤더를 변경하지 않습니다. Transferable을 쓰기 전에 소유권 인계가 양방향에서 실제로 일어나는지 확인합니다. 인라인은 인계도 안 되는 환경에선 고정 크기 표시 바이트만 복제합니다.

워커가 ESM 로딩을 마치고 수신기를 등록한 뒤 보내는 신호로 준비를 시작합니다. `startupTimeoutMs`(기본 4초)는 각 실행의 초기 모듈 로딩과 준비에 적용합니다. 준비 단계에서 팩토리를 실행하지 않습니다. 시작 메시지를 보낸 뒤에는 실패해도 다른 런타임을 자동으로 만들지 않습니다. 먼저 실행한 팩토리가 소켓을 열었거나 틱을 전진시켰을 수 있기 때문입니다. 게임이 오류를 표시하고 재접속 정책을 결정합니다. 경계를 건너는 오류도 원래 이름·메시지·스택을 보존합니다. `close()`는 멱등이며 런타임 정리를 요청한 뒤 상대가 응답하지 않으면 워커를 종료합니다.

호스트는 시작 메시지를 보내기 전까지만 재시도에 필요한 `init`을 보관합니다. 전송에 성공하면 호스트가 가진 원본 참조를 해제합니다. 호출자가 넘긴 객체나 버퍼는 변경하거나 분리하지 않습니다. `close()` 완료 후 핸들을 보관해도 호스트는 이벤트 콜백과 표시 버퍼를 붙잡지 않습니다.

## 레인과 프레임 수명

- `send(value)`와 `io.emit(event)`는 각각 구조화 복제되는 순서 있는 메시지입니다. 표시 슬롯이 모자라도 여기로 들어온 명령과 이벤트는 버리지 않습니다. 확정된 이벤트를 내보낼 시점, 중복 키, 탭 복귀 시 오래된 연출을 생략하는 판단은 게임이 맡습니다. `send`는 호스트가 종료 중이면 `false`고 그 외에는 전송을 요청했다는 `true`이지 서버 승인 증거는 아닙니다.
- `io.publish(write)`는 고정된 `Uint8Array`에 동기적으로 씁니다. 게시할 슬롯이 없으면 콜백을 호출하지 않고 `false`입니다. 서로 다른 실행 모드에서 일부 표시 표본이 건너뛰어도 게임 결과와 일회성 이벤트는 같아야 합니다.
- `host.readFrame(visit)`는 그 순간 받은 최신 미소비 표본을 읽고 슬롯을 돌려줍니다. 방문 중에는 워커가 해당 슬롯을 덮지 않습니다. 읽기·쓰기 뷰를 비동기 작업에 넘기거나 콜백 밖에 보관하지 않습니다. 필요한 포즈 값만 메인의 재사용 버퍼에 복사합니다. 슬롯이 없으면 기다리지 않고 직전 화면을 유지합니다.
- 씬·지역·표시 세대가 바뀌는 경우, 권위 워커는 새 데이터를 게시하기 전에 `io.emitFrameBoundary(event)`를 호출합니다. 메인이 이 이벤트를 동기 처리해야만 그 이후의 SAB 프레임을 소비할 수 있습니다. 이전에 읽은 화면은 그대로 표시하고, 기다리는 동안 입력·UI는 계속 동작합니다. 일반 `io.emit`은 프레임 게시를 막지 않습니다. 씬 상태를 바꾸는 이벤트는 필요한 값(예: 보드 ID·카메라 포커스)을 직접 담고, 특정 유실 가능 프레임이 반드시 도착한다고 가정하지 않습니다.
- 프레임은 게임이 정의한 epoch/tick/pose 바이트입니다. 워커와 창 양쪽 시간을 대조할 때는 각 컨텍스트의 상대 `performance.now()`만 비교하지 않습니다. 전체 스냅샷·JSON 체크포인트는 렌더 레인에 넣지 않습니다. 지속 UI 상태 같은 메시지 역시 월드 복제 경로로 쓰지 않습니다.

메인에 남는 일은 입력 수집·카메라·보간·GPU 제출·HUD와 사운드 재생입니다. 예측·복구 중간 상태가 아니라 소비자가 보여 주기로 결정한 일관된 틱만 게시합니다. `simulation-host`는 틱 루프나 렌더러를 만들지 않습니다.

## Window 전용 WebRTC 연결

브라우저의 `RTCPeerConnection`과 데이터 채널은 Window에 둡니다. 방 찾기와 재접속은
기존 전송 모듈이 맡으며, 실제 게임 명령의 적용·틱·스냅샷은 같은 권위 런타임에 남습니다.
창의 실제 바이트 전송과 워커의 Rollback `Transport` 사이에 공통 패킷 통로를 둡니다.

```js
// Worker: 온라인 참가 지시를 받았을 때. Message handler에서 peer.receive(message)로 전달.
const peer = createSimulationPacketTransport({ id: connectionId, post: io.emit });
const rollback = createRollbackSession({ /* existing options */ transport: peer });

// Window: 해당 Worker endpoint 생성 지시를 먼저 보낸 후, 열린 실제 브라우저 전송을 연결.
const link = bindSimulationPacketTransport({
    id: connectionId,
    transport: room.transport,
    post: host.send,
    onError: handleLinkFailure,
});
// onEvent에서는 link.receive(event)가 true이면 패킷 통지로 소비한다.
```

- 하나의 링크 ID는 연결 한 세대에만 사용합니다. 새 peer/같은 peer의 새 연결은 새 ID로
  양 끝을 열고 기존 양 끝을 닫습니다. 게임 상태와 peer roster는 이 바이트 레인의 소유가 아닙니다.
- 처음 상태와 패킷 순서는 기존 host의 신뢰 메시지 레인을 따릅니다. `send()`의 true는
  워커→창 전송 큐가 받았다는 뜻이며 상대의 수신 확인이 아닙니다. 큐가 가득 차면 false입니다.
  각 방향은 최대 256개와 설정한 바이트 한도(기본 1 MiB) 모두를 지킵니다.
- 창의 전송 계층이 false를 반환하면 처음 거절된 패킷부터 순서를 보존해 재시도합니다.
  앞선 패킷이 2초간 받아들여지지 않거나 수신 버퍼 한도를 넘기면 조용히 버리지 않고 연결 실패를
  알립니다. `bufferedAmount`는 이 프로세스 간 레인의 미수락 바이트입니다. 네트워크 ACK나 SCTP
  대기량을 의미하지 않습니다. 종료된 워커는 뒤늦게 도착한 패킷의 크레딧을 돌려주고, 명시적 종료는 창 쪽 구독·큐도 정리합니다. 실제 RTC 연결은 방 소유자가 닫습니다.
- 네트워크 패킷은 작고 손실되어서는 안 되는 데이터입니다. SAB 포즈 레인에 섞거나, 매 틱 전체
  월드·스냅샷을 실어 보내기 위한 API가 아닙니다. App 채널은 시뮬레이션과 무관하면 창에 둡니다.

### 전용 워커 채널

양쪽이 같은 회차에 예약한 미사용 SCTP ID로 `WorkerPacketRoute.offer(pc, id, (channel, transfer) => host.send({ type: 'start', channel }, transfer))`를 호출합니다. 런타임은 받은 channel을 `createSimulationPacketTransport({ id, post, channel })`에 전달합니다. 전송을 지원하지 않으면 offer가 false를 반환하며 호출자가 channel 없이 시작합니다. 상대가 보낸 첫 브리지 패킷 또는 전용 채널 탐색 신호를 받은 뒤 탐색을 시작합니다. 전용 채널이 양방향 응답을 확인하기 전과 닫힌 뒤에는 기존 브리지가 동작합니다. 경로가 바뀌면 패킷이 앞뒤로 바뀔 수 있어 순번을 검증하는 롤백 세션에서만 사용합니다. 새 회차는 새 ID로 열고 종료 시 transport.close()를 호출합니다.
