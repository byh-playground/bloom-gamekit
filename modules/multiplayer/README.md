# multiplayer

## 목차

- [언제 쓰나](#언제-쓰나)
- [세 가지 권장 진입점](#세-가지-권장-진입점)
- [게임이 넘기는 것](#게임이-넘기는-것)
- [공통 기본값과 변경 경계](#공통-기본값과-변경-경계)
- [쓰지 말아야 할 때](#쓰지-말아야-할-때)
- [틱 독립 입력 제출](#틱-독립-입력-제출)
- [중앙 확정형 롤백](#중앙-확정형-롤백)

## 언제 쓰나

게임에서 멀티 설정을 여러 모듈에 중복 등록하지 않으려면 `MultiplayerController`를 런타임마다 한 번 생성합니다. 모드 설정은 불변이고 방·지역이 바뀔 때는 새 복제본을 생성합니다. 중앙 확정형(확정만 또는 선택적 롤백)과 2인 입력 락스텝을 분리합니다. 독립 ESM인 `dist/multiplayer.js` 하나에서 사용합니다.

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

## 중앙 확정형 롤백

[알고리즘 A042: Rollback Netcode](https://byh-playground.github.io/bloom-reference/algorithms/?q=Rollback) 기준의 전체 월드 예측·복원입니다. 단순 화면 미리보기가 아닙니다. `star-command` 서버와 소켓은 기존 `createHost` / `createRegionInputRelay`를 그대로 사용합니다. 서버는 시뮬레이션 없이 틱·입력 순서를 확정합니다. 클라이언트만 예측을 켜며, `createReplica`는 기존처럼 확정된 틱만 적용합니다.

```js
const online = new MultiplayerController({
    protocol: 'raid-1',
    topology: 'star-command',
    tickRate: 20,
    rollback: { windowTicks: 3, maxHistoryBytes: 8 * 1024 * 1024 },
});
const world = online.createRollbackReplica({
    group,
    tick: bootstrapTick,
    localPlayerId,
    adapter: {
        save: () => game.saveBytes(),
        load: (bytes) => game.loadBytes(bytes),
        step({ tick, commands, predicted, resimulating }) {
            game.step(tick, commands, { predicted, resimulating });
        },
    },
    onEvent(event) {
        game.presentation.onTimelineChange(event);
    },
    onConfirmed({ tick }) {
        game.effects.confirm(tick);
    },
});
const input = createRegionInputClient({
    replica: world.replica,
    localPlayerId,
    transport,
});
// 기기 입력 이벤트. 기존 단조 sequence를 그대로 유지한다.
function submit(sequence, bytes) {
    return world.submitLocal(sequence, bytes, (seq, payload) => input.submit(seq, payload));
}
// 기존 rAF에 연결한다. 별도 시뮬레이션 타이머를 만들지 않는다.
function frame(now) {
    online.advanceFrame({ now, replica: world, onApplied: () => game.captureLatestPose(now) });
    game.draw(now);
}
```

- 입력 이벤트에서 전송하고, 다음 예정된 예측 스텝에서 실전과 같은 게임 규칙을 실행합니다. 서버 seal이나 다른 플레이어의 입력은 기다리지 않습니다. 다음 새 로컬 명령이 보이지 않는 다른 플레이어는 게임이 이미 보관한 held 상태대로 계속 실행합니다. 틱당 가변 dt를 만들지 않습니다.
- `world.tick`은 예측을 포함한 **다음 실행 틱**, `world.confirmedBoundary`는 실행된 확정 세계의 **exclusive** 경계입니다. 서버의 `world.replica.sealedThrough`와는 적용 대기량 때문에 다를 수 있습니다. `world.replica`는 서버 수신·명단 관리용이고, 직접 advance하면 안 됩니다.
- 기본 모드에서는 예측 배치가 같으면 그 틱은 다시 실행하지 않습니다. 다른 경우 가장 이른 불일치 직전 상태를 복원하고, 같은 범위의 서버 명령 순서·payload를 사용한 뒤 남은 예측 꼬리를 재실행합니다. `rollback`과 `reconciled` 이벤트의 `{from, target}`은 각각 복원할 시작 틱과 재실행이 끝난 exclusive 경계입니다.
- 전송 실패는 예측하지 않습니다. 전송 성공은 서버 반영 확인이 아닙니다. 추정 틱이 확정됐는데 해당 입력이 없으면 그 추정은 만료되며, 미래로 자동 이동하거나 one-shot을 재전송하지 않습니다. 같은 명령이 실제 서버 확정에서 더 늦게 적용되면 해당 틱에서 한 번만 실행합니다. 건너뛴 speculative slot 때문에 정식 전송을 누락시키지 않습니다.
- 예측 경계는 기본 3틱(20 TPS에서 최대 150ms), 설정 범위 1~32틱 및 region buffer 이내입니다. 경계까지 가면 해당 클라이언트의 월드 틱만 추가 확정을 기다리고 네트워크 수신·화면 그리기는 계속합니다. 정상 적용은 프레임당 스텝과 CPU 예산으로 제한합니다. 이미 시작한 보정의 재실행은 중간 세계를 노출하지 않고 완료하며 예산을 초과할 수 있습니다. 히스토리 예산 초과나 adapter 실패는 명시적 오류이며 조용히 상태를 잃지 않습니다. 전체 전투의 저장·재실행 비용은 소비 게임에서 실제로 측정해야 합니다.
- `adapter.save`는 규칙에 영향을 주는 상태를 모두 담은 `Uint8Array`를, `load`와 `step`은 DOM·오디오·저장소를 갱신하지 않는 결정론적 동작을 제공합니다. 예측과 재실행에서도 필요한 전투 이벤트는 틱/안정된 이벤트 ID로 journal에 계산하되, 재실행 전 `rollback` 이벤트에서 그 구간의 이전 journal을 무효화합니다. `onConfirmed`는 일치로 스텝을 생략한 경우에도 틱당 한 번 호출됩니다. 소리·보상 같은 되돌릴 수 없는 효과는 그때 확정 journal만 읽어 실행합니다. 확정 콜백에서 다시 시뮬레이션하지 않습니다.
- `adapter.reuseHistoryBuffers: true`로 예측 이력의 자리마다 SDK 소유 복사 버퍼를 재사용할 수 있습니다. 저장된 길이와 복원·확정 내보내기의 독립 복사 계약은 같습니다. 만료된 데이터의 여유 버퍼도 `maxHistoryBytes`에 포함하며, 여유 공간 때문에 예산 안의 새 상태를 보관할 수 없으면 해당 이력은 정확한 길이만 보관하는 방식으로 전환합니다.
- `onApplied`는 프레임에서 월드가 바뀐 후 한 번, 최종 상태만 읽게 합니다. `reconciled` / `prediction-reset`에서는 이전 표시 스냅샷을 재사용하지 말고, 다음 캡처에서 revision을 갱신하여 `mode: 'rollback'`/ `'reset'`으로 GameKit 표시를 다시 맞춥니다. 빠른 자기 입력 표시가 목적이면 화면에서는 예측된 로컬 월드를 사용해야 하며, 다시 확정 스냅샷만 그리도록 연결하면 지연 은폐가 사라집니다.
- `world.saveConfirmed()`는 예측이 아닌 확정 세계의 `{tick,bytes}`를 복사합니다. 새로운 합류·재접속/epoch는 이를 로드한 뒤 새 복제본을 만듭니다. 이전 전송 구독은 `input.close()`로 해제합니다. `advanceFrame({ hidden: true })` 또는 전환 전 `world.resetPrediction()`으로 남은 추정을 지웁니다. `recovering: true`로 확정 틱만 따라잡고 활성 시점부터 예측을 시작합니다. 별도 채널에서 입장/퇴장처럼 게임 상태를 바꾸는 틱 이벤트가 오면, 그 이벤트를 게임의 재생 가능한 이력에 등록하고 `world.invalidateFrom(tick)`을 호출합니다. 이미 적용된 확정 틱은 무효화할 수 없으므로 기존 복구 경로가 필요합니다.

### 그래프 스냅샷 어댑터

스냅샷을 매 예측 틱 바이트로 인코딩하는 비용이 큰 월드(큰 객체 그래프 등)는 바이트 어댑터 대신 그래프 어댑터를 선택할 수 있습니다. `save`/`load`와 `saveGraph`/`loadGraph`를 함께 주면 검증 오류이며, `reuseHistoryBuffers`는 바이트 전용, `estimateGraphBytes`/`exportConfirmed`는 그래프 전용입니다.

```js
adapter: {
    saveGraph: () => game.serializeGraph(),
    loadGraph: (graph) => game.restoreGraph(graph),
    estimateGraphBytes: (graph) => game.estimateGraphBytes(graph), // 선택, 권장
    exportConfirmed: (graph) => game.encodeCheckpoint(graph), // saveConfirmed를 쓸 때 필수
    step({ tick, commands, predicted, resimulating }) {
        game.step(tick, commands, { predicted, resimulating });
    },
}
```

- SDK가 틱 키 링(`windowTicks + 1`개)을 소유하므로 게임이 자체 링이나 토큰 바이트를 유지할 필요가 없습니다.
- `saveGraph()`는 이후 시뮬레이션이 변형하지 않는 신선한/불변 그래프를 반환해야 합니다. 살아 있는 월드 객체를 그대로 반환하면 저장된 과거가 함께 바뀝니다. `loadGraph(graph)`와 `exportConfirmed(graph)`는 받은 그래프를 변형하면 안 됩니다. 같은 그래프를 다시 복원할 수 있기 때문입니다.
- `estimateGraphBytes(graph)`를 주면 링 전체의 추정 합산이 그래프 예산을 넘을 때 바이트 이력과 같은 `history-capacity` 명시적 예외(`requiredBytes`·`maxHistoryBytes`·`maxGraphHistoryBytes`·`snapshotBytes` 포함)가 발생합니다. 회계는 추정치일 뿐 실제 힙 사용량을 보장하지 않으므로 과소추정하면 그만큼 메모리가 더 들 수 있습니다. 보수적으로 잡으세요. **제공하지 않으면 개수 상한(`windowTicks + 1`개)만 적용되어 큰 그래프의 메모리 사용량은 사실상 무제한입니다.** 그래프가 크면 반드시 제공하세요.
- 그래프 예산은 바이트 예산과 분리된 `rollback.maxGraphHistoryBytes`입니다. 바이트 스냅샷은 SDK가 실제 바이트를 보관하므로 `maxHistoryBytes`의 기본값·상한 64MiB를 그대로 유지하지만, 그래프는 SDK가 할당하지 않고 추정치만 회계하므로 그래프 전용 상한은 512MiB입니다. `maxGraphHistoryBytes`를 지정하지 않으면 `maxHistoryBytes`를 따라갑니다(기존 그래프 소비자 동작 동일). 바이트 어댑터에 `maxGraphHistoryBytes`를 설정하면 오설정으로 보고 `createRollbackReplica`에서 명시적 오류를 던집니다. 예산은 실측한 그래프당 힙 × (`windowTicks + 1`)에 여유를 더해 잡으세요. 예산을 키우는 것은 SDK가 그만큼 메모리를 잡는다는 뜻이 아니라, 게임이 이미 쓰는 힙을 정직하게 회계하겠다는 선언입니다.
- 그래프 모드의 `world.saveConfirmed()`는 보관 중인 확정 그래프를 `exportConfirmed(graph)`에 넘겨 그 바이트의 복사본을 반환합니다. 예측 헤드의 그래프는 넘기지 않습니다. `exportConfirmed`가 없으면 명시적 예외를 던집니다. 불투명한 그래프나 토큰을 도너 바이트인 것처럼 내보내지 않기 위해서입니다. 확정 경계까지 따라잡지 못해 확정 그래프가 링에 없으면 역시 예외입니다.

#### 확정 상태만 저장하는 그래프 롤백

기본 모드는 예측 틱마다 게임 상태를 기록합니다. 그래프 어댑터에서 `rollback.confirmedSnapshotIntervalTicks`를 지정하면 **N틱이 확정될 때마다** 최신 확정 그래프 하나를 갱신합니다. 중간 합류와 로컬 보정은 이 그래프를 함께 사용합니다. 저장 간격은 1부터 `inputLimits.maxBufferedTicks`까지 선택할 수 있습니다.

```js
const online = new MultiplayerController({
    protocol: 'raid-v1',
    topology: 'star-command',
    tickRate: 30,
    rollback: {
        windowTicks: 12, // 앞서 실행할 수 있는 예측 거리
        confirmedSnapshotIntervalTicks: 3, // 30 TPS라면 확정 100ms마다 저장. 1이면 매 확정 틱.
    },
});
const events = new Map();
const world = online.createRollbackReplica({
    group,
    localPlayerId,
    adapter, // step은 재실행 때도 events.get(tick)을 적용해야 합니다.
    onConfirmed() {
        // 저장 경계 이후의 합류와 퇴장은 확정됐어도 재실행에 필요합니다.
        for (const tick of events.keys()) {
            if (tick < world.rollbackBaseTick) events.delete(tick);
        }
    },
    onEvent(event) {
        if (event.type === 'reconciled' && !event.maintenance) refreshAfterCorrection();
    },
});
function sendCheckpoint() {
    // 같은 경계의 반복 요청에는 저장이나 재실행이 없습니다. 인코딩은 요청마다 하므로
    // 필요하면 복제본별로 rollbackBaseTick을 키로 전송 바이트를 재사용합니다.
    const { tick, bytes } = world.saveConfirmed();
    sendToJoiner(tick, bytes);
}
```

- 7틱부터 시작하고 간격이 3이면 7·10·13 경계에 저장합니다. 시작 상태는 생성 시점에 아직 준비되지 않을 수 있어 최초 사용 때 한 번 확보합니다. 간격 1에서 확정 입력부터 따라잡는 합류자는 바로 다음 확정 틱을 저장합니다.
- 9틱과 10틱을 한 번에 확정하면 9틱을 적용한 직후 경계 10을 저장합니다. 10틱 입력은 별도로 남깁니다. `world.confirmedBoundary`는 11이지만 `world.rollbackBaseTick`과 `saveConfirmed().tick`은 10입니다. 합류자에게 **반환된 tick부터**의 입력과 멤버십을 서버 저널에서 보내세요. 저장 간격과 전송 지연을 모두 감당할 만큼 저널을 확보하세요.
- `resetPrediction()`은 저장된 상태에 이후의 확정 입력을 최대 N−1틱 재적용해 최신 확정 상태로 돌아갑니다. 다시 저장하지 않습니다. 예측과 재예측에서도 저장하지 않습니다.
- 예측이 앞서고 저장 경계를 지나면 이전 확정 상태에서 새 확정 입력을 적용하고 남은 예측을 다시 수행합니다. 저장 경계 사이에서 입력이 기존 예측과 같으면 이 과정을 생략합니다. `resimulating: true`일 때 효과음과 시각 효과를 중복 재생하지 마세요.
- `rollback.maintenance`는 입력이 같을 때의 저장 경계 갱신 표시입니다. 도중에 변경된 명령이 수신되면 `reconciled.maintenance`가 생략됩니다. 실제 보정 횟수와 표시 초기화 여부는 완료 이벤트로 판단합니다. 간격이 짧으면 상태를 자주 저장하고 길면 한 번에 재실행하는 입력이 늘어납니다. 지연이 적은 구간과 잦은 보정 구간을 모두 측정하세요.
- v0.67.70의 `confirmedReplayTicks`와 `joinSnapshotTicks`는 위의 설정 하나로 교체합니다. `saveJoinSnapshot()`과 `joinSnapshotTick`은 `saveConfirmed()`와 `rollbackBaseTick`으로 전환합니다. 항상 최신 확정 경계를 내보내려면 간격 1을 사용하세요.

#### 예제 — 회복 입력이 취소됐을 때 체력과 물약을 함께 되돌리기

네 명의 체력을 두 명씩 묶습니다. 0번이 회복하면 0·1번 블록만 복사하고 2·3번 블록은 과거와 공유합니다. 매 틱 동시에 움직이는 좌표를 체력과 분리하면 이동 때문에 체력 블록까지 복사하는 일을 피할 수 있습니다. 블록 크기는 [deterministic 모듈](../deterministic/README.md)의 `createCowComponent`에서 정합니다.

아래 `adapter`를 위의 `online.createRollbackReplica({ group, localPlayerId, adapter })`에 넘깁니다. 예제의 전투 상태는 0~100의 체력 네 개와 공용 물약 한 개입니다.

```js
import { createCowComponent } from './deterministic.js';

const hp = createCowComponent({ capacity: 4, blockSize: 2, ArrayType: Uint8Array });
for (let id = 0; id < 4; id++) {
    hp.set(id, 0, 60); // 두 번째 인자는 필드 번호. 체력 한 칸만 쓰므로 0이다.
}
let potions = 1;
const adapter = {
    // 예측 직전에 SDK가 호출한다. 다른 게임에서는 난수 상태, 활성 슬롯 등도 함께 저장한다.
    saveGraph: () => ({ hp: hp.snapshot(), potions }),
    loadGraph(graph) {
        hp.restore(graph.hp);
        potions = graph.potions; // 이 값을 빼면 취소된 회복에도 물약이 사라진다.
    },
    estimateGraphBytes: () => hp.byteLength + 128, // 전체 데이터 + 예시 여유분. 실제 힙을 측정해 조정한다.
    step({ commands }) {
        if (potions > 0 && commands.some((cmd) => cmd.payload[0] === 1)) {
            hp.set(0, 0, Math.min(100, hp.get(0) + 30));
            potions--;
        }
        hp.set(0, 0, Math.max(0, hp.get(0) - 5)); // 같은 블록에 독 피해를 적용해도 추가 복사가 없다.
    },
    exportConfirmed(graph) {
        // 중간 합류 요청에서만 확정본을 펼친다. hp.get(0)은 아직 미확정인 현재 값을 읽는다.
        const bytes = new Uint8Array(5);
        bytes.set(hp.copyValues(graph.hp)); // 0~3번 바이트에 좌석 순서대로 체력 저장
        bytes[4] = graph.potions;
        return bytes;
    },
};
```

첫 틱에 회복을 예측하면 체력은 85, 물약은 0입니다. 서버가 회복 없이 틱을 확정하면 SDK가 이전 상태를 복원하고 독 피해만 다시 적용합니다. 합류자는 체력 55와 물약 1을 받습니다. 스냅샷 핸들은 생성한 컴포넌트에서만 쓰고, 합류자 쪽에서는 받은 바이트를 검증한 뒤 각 좌석의 `hp.set`과 물약 값을 초기화합니다. [실행 시나리오](./tests/star-rollback.e2e.mjs)에서 다음 예측 틱까지 진행한 경우를 확인할 수 있습니다.

### 클라이언트 실행 틱을 보존하는 모드

클라이언트와 서버 모두 같은 게임 프로토콜 버전과 `inputLimits: { reservationWindowTicks: 4 }`를 사용하면, 클라이언트가 요청한 실행 틱을 서버가 그대로 수락하거나 사유와 함께 거절합니다. 지정하지 않으면 기존 도착 기준 배정입니다. 예약 모드에서는 서버가 플레이어를 기다리거나 seal을 되돌리지 않습니다.

```js
import { MultiplayerController, createRegionInputRelay, createRegionInputClient } from './multiplayer.js';

const settings = {
    protocol: 'raid-2',
    topology: 'star-command',
    tickRate: 20,
    inputLimits: { reservationWindowTicks: 4 },
    rollback: { windowTicks: 3, reservationLeadTicks: 1 },
};
// 서버는 이 설정의 createHost + createRegionInputRelay를 그대로 사용한다.
// world는 같은 설정으로 생성한 클라이언트 롤백 복제본이다.
const input = createRegionInputClient({
    replica: world.replica,
    localPlayerId,
    transport,
    onReservation(receipt) {
        world.rejectReservation(receipt); // 수락은 no-op. 거절은 해당 로컬 예측만 취소.
    },
});
const submit = (seq, bytes) =>
    world.submitLocal(seq, bytes, (sequence, payload, tick) => input.submit(sequence, payload, tick));
```

- `rollback.primeHeadroomTicks`는 즉시 실행이 중요한 서버 예약 게임의 선택 설정입니다(기본 0). 새 연결·복구가 확정 경계까지 따라온 뒤, 표시하는 예측 월드를 열린 틱보다 먼저 준비합니다. 호스트 예약 리드 이상으로 설정하고 예약 창 및 롤백 창의 경계보다 작게 유지합니다. `world.primed` 전에는 입력을 받지 않습니다. 준비된 예측 헤드에 입력이 제출되면 다음 update에서 그 틱을 계산합니다. 요청 틱·로컬 예측 틱은 같으며, 서버/와이어 계약은 바꾸지 않습니다. 프레임 예산 또는 예측 창의 한도에 닿으면 즉시 반영은 보장하지 않습니다.
- 예약 영수증이 `submitLocal`의 `send` 안에서 동기적으로 도착해도(인프로세스 전송 등) `world.rejectReservation(receipt)`는 예외를 던지지 않습니다. 복제본이 busy인 동안 도착한 영수증은 도착 순서대로 내부 큐에 쌓였다가, 제출이 끝나 명령이 pending으로 등록된 뒤(또는 `advanceFrame`/`resetPrediction`이 끝난 뒤)에 적용됩니다. 큐잉된 경우 `true`를 반환하며, 적용 시점에 이미 확정됐거나 예측되지 않은 명령이면 no-op일 수 있습니다. 실패(`failed`) 상태에서는 기존대로 예외를 던집니다. 게임 쪽에서 영수증을 따로 큐잉할 필요가 없습니다.

#### `primeHeadroomTicks` 산정

prime은 깊을수록 입력이 빨리 반영되지만, 준비와 유지에 틱당 `save + step` 비용을 그대로 지불합니다. 롤백 재실행도 같은 틱당 비용으로 발생합니다. 다음 순서로 정하세요.

1. 대표적이거나 최대에 가까운 월드에서 틱당 비용(`save`의 바이트 인코딩 또는 `saveGraph` 포함 + `step`)의 p95를 측정합니다. 새 월드·빈 월드의 수치는 쓰지 말고, 월드가 성장하면 다시 측정합니다.
2. prime은 `reservationLeadTicks + 1`에서 시작합니다. 입력 틱이 예측 헤드에 닿아 다음 프레임에 실행되는 최소 깊이입니다. 제약은 `lead ≤ prime`이고 prime은 예약 창과 롤백 창보다 작아야 합니다.
3. `prime × 틱당 비용`이 `budgetMs × 허용 준비 프레임 수` 안에 드는지 확인합니다. prime 스텝도 `maxSteps`와 `budgetMs`를 소비하므로, `maxSteps`가 확정 따라잡기와 prime을 함께 수용하는지도 확인합니다. 프레임당 첫 스텝은 예산을 넘어도 실행되지만, 그만큼 ready까지 프레임이 늘어납니다.
4. `world.primed`가 켜지지 않거나 따라잡기가 seal 속도를 못 따라가면 prime부터 축소합니다. prime이 lead 아래로 내려가야 하면 lead도 함께 축소합니다. 그래도 안 되면 prime을 더 키우는 대신 `save` 비용 자체를 줄이거나(패킹 코덱, 그래프 어댑터) `budgetMs`/`maxSteps` 상향을 검토합니다. 예산 상향은 렌더 여유를 침식합니다.

사례 대조: 소울모리는 lead 8 / prime 9입니다. 패킹 코덱이라 `save`가 저렴해 깊은 prime을 유지할 수 있습니다(창 12틱, `maxSteps` 8, `budgetMs` 10). 곡갱이.io는 lead 4 / prime 5입니다. 그래프 인코딩이 틱당 약 4ms라 prime 9면 준비에만 약 36ms에 `step` 비용이 더해져 `budgetMs` 16 안에서 seal을 따라잡을 수 없습니다. 5/4로도 다음 프레임 입력 반영은 같습니다(창 12틱, `maxSteps` 12). 둘 다 prime = lead + 1이며, 차이는 틱당 `save` 비용이 정했습니다.

- 예측 헤드가 창의 끝에 도달했을 때 바로 그 틱에 접수한 입력을 보관합니다. 새 확정이 그 틱을 열면 첫 실행에서 반영합니다. 확정 전 시뮬레이션에는 기존 예측 틱 한도가 적용됩니다.
- 예약 리드 1틱은 **최근 받은 확정 경계**에 대한 여유이며, 서버 도착 시간이나 실제 입력 지연을 보장하지 않습니다. 선택된 틱은 로컬 전투 예측과 전송에 같이 사용합니다. 호스트는 자기의 현재 열린 틱부터 예약 창 안에 있는 요청만 받습니다. 예: 열린 틱 100, 창 4라면 100~103만 유효합니다.
- 틱은 낮은 순서대로 seal하며, 같은 틱은 서버 수락 순서입니다. 다른 플레이어가 더 먼 미래 틱부터 예약했더라도 더 가까운 열린 틱의 요청을 밀지 않습니다. 한 발신자의 sequence와 예약 틱은 역행할 수 없습니다. 호스트는 자기 시계와 epoch, 명단을 검사하며 클라이언트 벽시계는 받지 않습니다.
- 늦은 요청은 `late`로 거절하고 다른 틱으로 자동 이동하지 않습니다. 수락 영수증은 서버 예약이며 최종 확정은 seal뿐입니다. 대시 같은 one-shot은 자동 재전송하지 않습니다. 이동 해제처럼 계속 유효한 입력은 게임이 최신 held 상태에 새 sequence와 새 틱을 부여해 다시 제출할 수 있습니다. 세 클라이언트 중 실제 입력을 다르게 예측한 클라이언트만 해당 틱부터 재실행합니다.
- `createRegionCommandInbox`의 `onCommand`에서 `world.receiveAcceptedCommand(command)`를 호출하면 마감 전 명령을 이후 예측 스텝과 이미 예정된 되감기의 미확정 구간에 쓸 수 있습니다. 서버가 수락한 순서대로 적용한 뒤 스트림에서 아직 받지 못한 로컬 입력을 덧붙입니다. 수신은 예측 스텝의 실행 시각에 영향을 주지 않으며, 확정과 보상은 마감 배치를 기준으로 처리합니다.
- `createRollbackReplica({ pollAcceptedCommands })`는 동기 재실행에서 아직 마감되지 않은 틱의 명령을 고르기 직전에 선택적으로 `pollAcceptedCommands(accept)`를 호출합니다. 별도 스레드가 준비한 명령 프레임을 동기적으로 읽어 `inbox.receiveCommands(bytes, accept)`로 전달할 수 있습니다. `accept`는 이 호출이 진행되는 동안에만 유효하며, 틱 안의 수락 순서가 이어지는 명령을 보관합니다. 명령은 예정된 미확정 스텝에서 사용하며 앞선 틱의 보정 시점은 기존 롤백 조건이 결정합니다. 원본 연결의 `inbox.receive(bytes)`가 마감과 확정 상태를 처리합니다.
