# multiplayer

## 목차

- [언제 쓰나](#언제-쓰나)
- [세 가지 권장 진입점](#세-가지-권장-진입점)
- [게임이 넘기는 것](#게임이-넘기는-것)
- [공통 기본값과 변경 경계](#공통-기본값과-변경-경계)
- [쓰지 말아야 할 때](#쓰지-말아야-할-때)
- [틱 독립 입력 제출](#틱-독립-입력-제출)

## 언제 쓰나

게임에서 멀티 설정을 여러 모듈에 중복 등록하지 않으려면 `MultiplayerController`를 런타임마다 한 번 생성합니다. 모드 설정은 불변이고 방·지역이 바뀔 때는 새 복제본을 생성합니다. 중앙 확정형과 2인 입력 락스텝을 분리합니다. 독립 ESM인 `dist/multiplayer.js` 하나에서 사용합니다.

## 세 가지 권장 진입점

클래스의 JSDoc `@example`에도 같은 세 가지 호출 순서가 있습니다. 빌드 뒤 `node modules/multiplayer/examples/three-profiles.mjs`로 세 구성을 [실행](./examples/three-profiles.mjs)할 수 있습니다.

```js
// 1. 핀모리: 스타형 중앙 명령 확정, 10 TPS, 보간 사용.
const pinmori = new MultiplayerController({
    protocol: 'pinmori-expedition-7',
    tickRate: 10,
    topology: 'star-command',
    profile: 'interpolated',
});
const world = pinmori.createReplica({ group, step: simulateConfirmedTick });
const view = pinmori.createPresentation();
// 호스트 쪽은 같은 초기 설정으로 controller.createHost({ group, tick }) 사용.
// 매 RAF마다 pinmori.advanceFrame({ now, replica: world, onApplied }) 사용.
// onApplied에서는 pinmori.capturePresentation(view, gamePose(), now, connection).
// 그릴 때는 pinmori.readPresentation(view, now, connection).

// 2. 30 TPS, 보간 없이 확정 틱을 순서대로 표시.
const arcade = new MultiplayerController({
    protocol: 'arcade-v1',
    tickRate: 30,
    topology: 'star-command',
    profile: 'discrete',
});
const arcadeWorld = arcade.createReplica({ group, step: simulateConfirmedTick });
// RAF: arcade.advanceFrame({ now, replica: arcadeWorld }); draw(arcadeGame);
// HUD의 noteRendered에는 replica: arcadeWorld를 넘기면 같은 확정 틱 마감을 사용.

// 3. 쌀콩팡형 1대1 P2P 엄격 락스텝, 기본 20 TPS.
const rally = new MultiplayerController({
    protocol: 'rally-pvp-v1',
    tickRate: 20,
    topology: 'peer-lockstep',
    lockstep: { maxCommandBytes: 12 * 1024, maxSnapshotBytes: gameCodec.maxBytes },
});
const peer = rally.createPeerSession({ localPlayerId: role, sessionId: roomCode, seed, inputSize: 1, adapter, link });
const loop = rally.createPeerLoop({ session: peer, getInput: readInput, render: draw });
loop.start();
```

쌀콩팡 예시의 `link`는 기존 P2P 방이 만든 순서 보장 통로입니다. 호스트 역할은 세션 조율에 쓰이지만 중앙 릴레이가 양쪽 입력을 대신 확정하지는 않습니다. 이 프로필은 양쪽 입력이 준비될 때까지 기다리고, 예측·롤백 창을 쓰지 않습니다. 쌀콩팡의 기존 방·매칭 흐름은 이 API가 바꾸지 않습니다.

## 게임이 넘기는 것

- 월드 틱 실행, 표시 대상 생성, 입력 코덱, 상태 저장·복구와 방 입장 정책은 게임 어댑터 책임입니다.
- 중앙 확정형 `connection`: `connected`, `transitioning`, `returning`, `recovering`, `confirmedBacklog`, `lastTickReceivedAt`, `epoch`. 틱 수신 시각에는 프레임과 같은 로컬 단조 시계를 씁니다. 기존 금지·전환 훅이 있으면 `advance`에 확정 틱 **하나**를 실행하는 콜백을 줄 수 있습니다.
- `mountBadge(root)`는 선택입니다. `updateBadge({now, connection, visible, metrics, locale})`는 세션·전환·시각을 정리하며, `noteRendered`는 실제 그린 프레임만 받습니다. 무보간은 `replica`, 보간은 `frame`과 그 틱의 `elapsedMs`를 줍니다. 숨김·복귀에서 `resetDiagnostics()`를 호출해 이전 프레임 표본을 버립니다. 1대1의 서버가 없는 상태 지표는 어댑터가 정의하고, 서버 틱이 없다면 해당 값을 생략합니다.
- `createPeerSession`의 어댑터는 기존 [rollback 게임 계약](../rollback/README.md)을 따릅니다. `link`는 `send(bytes)`와 `subscribe(listener)`를 구현합니다. 세션의 종료와 방의 생명주기는 게임이 소유합니다.

## 공통 기본값과 변경 경계

| 범위               | 기본값                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| 중앙 명령 + 보간   | 프레임당 최대 4틱 / 8ms 작업 예산, 기본 표시 여유 1틱 / 적응 목표 상한 2.5틱                   |
| 중앙 명령 + 무보간 | 1~3틱 적응형 예약, 고정 틱 시계에서 1회당 최대 1틱 실행                                        |
| 1대1 P2P 락스텝    | 100~300ms 명령 예약(20TPS에서 2~6틱), 예측 없음, 최대 3틱 / 12ms 작업 예산, 최대 3초 시계 부채 |
| HUD                | 수치 갱신 1초 / TH 125ms / RTT 샘플 5초 기준                                                   |

`protocol`, `tickRate`, 입력 범위는 같은 게임의 양쪽이 맞춰야 합니다. 보간과 HUD는 권위 틱을 바꾸지 않습니다. `controller.settings`는 결정된 불변 설정이며 같은 값을 다른 모듈에 다시 정의하지 않습니다.

## 쓰지 말아야 할 때

Cloudflare나 Node 실행 환경, WebSocket·WebRTC·Nostr 연결, 채널 디렉터리를 이 클래스에 하드코딩하지 않습니다. 기존 [game-server](../game-server/README.md) 및 [transport](../transport/README.md) 어댑터가 담당합니다. 직접 낮은 수준의 정책을 조합하는 게임에는 기존 개별 모듈도 그대로 유지됩니다. 인터폴레이션 클래스 식별이 중요하므로, 컨트롤러로 만든 뷰의 `RenderObject`는 같은 `multiplayer.js`에서 가져옵니다.

## 틱 독립 입력 제출

`createMultiplayerInputBridge`는 장치의 유효한 변경을 감지해 기존 명령 제출 경로로 즉시 전달합니다. 시뮬레이션 틱이나 FPS를 기다리지 않으며, 기존 서버 예약·확정 틱·렌더 보간을 변경하지 않습니다.

```js
const bridge = createMultiplayerInputBridge({
    actions, // input 모듈의 ActionState
    readHeld: () => encodeMovement(), // 결정론적으로 양자화된 Uint8Array
    encodeEdge: (event) => encodeOneShot(event), // Uint8Array 또는 null
    submit: (payload) => commandLink.submit(payload), // 기존 sequence 소유자; true는 로컬 전송 수락
    onRejected: (event) => reportRejectedInput(event),
});
bridge.flush(); // 입장 직후 최초 held 상태, 아날로그 변화 및 입력 해제 시 호출
// 별도 one-shot은 bridge.command(bytes), 종료 시 bridge.dispose()
```

`readHeld()`는 변경 여부를 비교하는 완전한 held 명령을 반환합니다. 동일 bytes는 중복 전송하지 않으며, 성공한 마지막 제출 이후 변경된 값만 전송합니다. 디지털 hold 변화는 자동 수집하고 가상 조이스틱·게임패드의 샘플링·양자화는 게임 어댑터가 결정합니다. `encodeEdge()`는 실제 사건을 사용해 개별 명령을 만들며 누적 pressed/released bool을 다시 제출하지 않습니다. one-shot 앞에는 최신 held를 제출하고 명령마다 기존 sequence 소유자를 거칩니다.

전송 거절은 `onRejected({kind,payload})`로 보고합니다. 거절된 held는 다음 flush에서 다시 제출할 수 있지만 one-shot은 자동 재전송하지 않습니다. 입장·재접속마다 새 브리지를 생성해 최초 상태를 동기화하고, 연결 가능한 종료·입력 해제 시 중립 held를 제출한 뒤 dispose합니다. 서버가 실제로 연결이 끊긴 플레이어의 held를 해제하는 것은 게임 세션 계약입니다. 틱 내부 실행 순서와 실제 예약·확정은 region-sync가 소유합니다.
