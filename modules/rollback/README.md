# rollback

**대표 사례:** [rally-frontier `src/session/game-session.js`](https://github.com/byh-playground/rally-frontier/blob/main/src/session/game-session.js) (2026-12-19 main 확인)

**HTML 실행 프리뷰:** [rollback-reference](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rollback-reference.html) · [rollback-availability](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rollback-availability.html)

## 언제 쓰나

- **온라인 대전**에서 입력 확정·예측·동기 롤백·snapshot 복구를 맡기고 싶을 때. 2인 고정 방은 `createSession`, 참가자가 드나드는 방은 `createRoomSession`.
- 비활성 참가자·가용성 정책·coordinator 이관이 필요할 때(`RoomSession`).

## 쓰는 모양

```js
// rally-frontier/src/session/game-session.js (줄임)
this.netcodeSession = RallyNetcode.createSession({
    players: ['host', 'guest'],
    localPlayerId: this.role,
    authorityPlayerId: 'host',
    sessionId: String(this.roomCode),
    simulationVersion: PRODUCT_VERSION,
    seed: seed >>> 0,
    inputSize: 1,
    profile: {
        ...RallyNetcode.profiles.rts,
        mode: 'rollback',
        // 5틱마다 정상 진행 상태를 저장한다. 예측과 일치하면 그대로 확정한다.
        confirmedSnapshotIntervalTicks: 5,
        checksumInterval: 20,
    },
    adapter: this.simulationAdapter,
    clock: () => this.netcodeNow,
});
this.netcodeSession.attachTransport(peerId, { send: (bytes) => this.transport.sendNetcode(bytes) /* … */ });
this.netcodeLoop = RallyNetcode.createLoop({ session: this.netcodeSession, getInput: () => this.neutralInput });
```

`createRoomSession` 예: [meow-tumble `src/main.js`](https://github.com/byh-playground/meow-tumble/blob/main/src/main.js), [bloom-digmori `src/runtime/app.js`](https://github.com/byh-playground/bloom-digmori/blob/main/src/runtime/app.js) (2026-12-19 main 확인).

## 쓰지 말아야 할 때

| 이런 일                           | 대신                                         |
| --------------------------------- | -------------------------------------------- |
| 방 찾기·P2P 연결                  | [transport](../transport/README.md)          |
| 고정 tick 실행 스케줄             | [simloop](../simloop/README.md) `createLoop` |
| 게임 규칙·권위 상태·snapshot 형식 | 게임 adapter가 갖습니다                      |

## 상세

입력 확정·예측·동기적 롤백·검증된 snapshot 복구를 소유합니다.

공개 API: `createSession, RollbackSession, createRoomSession, RoomSession, createBootstrapReplay, VERSION, PROTOCOL_VERSION, CHUNK_SIZE, MAX_TICK, profiles`. 외부 import가 없는 `dist/rollback.js` 하나로 사용할 수 있습니다. 도구 설치나 다른 모듈 초기화는 필요하지 않습니다.

기존 rollback-netcode의 동일 함수를 책임별로 이동했습니다. [공개 타입](./index.d.ts), [개발 계약](./CONTRACT.md), [상세 사용법과 이전](./docs/api-migration.md)을 따릅니다. 이 모듈은 게임 규칙·권위 상태를 정의하지 않습니다.

## 비활성 참가자와 선택형 가용성

기본 RoomSession은 strict입니다. 활성 참가자의 진행을 우선하려면 같은 방의 모든 참가자가 아래 config를 선택합니다. [정책 계약](./CONTRACT.md#선택형-가용성-정책)과 [실행 예제](./examples/availability/index.html)를 함께 확인하세요.

```js
const session = createRoomSession({
    mode: 'online',
    room,
    adapter: gameAdapter,
    inputSize: 1,
    simulationVersion: 'game-v1',
    profile: profiles.lockstep,
    roomOwnerId: gameRoomOwnerId,
    availability: {
        mode: 'available',
        heartbeatMs: 250,
        silenceMs: 3000,
        inputGraceMs: 3000,
        resumeGapMs: 3000,
        roundTimeoutMs: 5000,
        retryMs: 500,
        autoTransfer: {
            enabled: true,
            intervalMs: 10000,
            minTenureMs: 30000,
            minImprovementMs: 10,
            minSamples: 10,
            rttWeight: 1,
            jitterWeight: 2,
            stepWeight: 4,
            stepEmaAlpha: 0.1,
        },
    },
    onEvent: (event) => updateRoomUI(event),
});
```

위 수치는 기본값이며 자동 이관의 기본 `enabled`만 false입니다. heartbeat 간격보다 충분히 큰 silence/input grace를 선택하세요(최소 두 heartbeat). RTT/jitter/step 가중치는 공통 score의 ms 비용에 사용하고 `stepEmaAlpha`(0 초과, 1 이하)는 step EMA의 최신 sample 비중입니다. API는 `roomOwnerId`를 소유권 식별로 유지하며 `coordinatorId`만 시뮬레이션 이관에 따라 변경합니다.

`players`는 방 명단, `activePlayers`는 이번 epoch의 입력 합의 명단입니다. suspended 참가자의 자리는 계속 방 용량을 사용합니다. `adapter.applyMembership({players, activePlayers, joined:[], left:[], ...})`에서 inactive actor 처리를 정의하고 `step.inputs`가 active 명단에 대해서만 오는 것을 지원하세요. 참가자를 삭제할지, 위치를 유지할지, 보호 상태로 바꿀지는 게임 규칙입니다. SDK는 입력을 위조하지 않습니다. 전원 복귀 전 새 입장은 `suspended-members`로 거절합니다.

UI는 `participant-state`(active/suspended/unresponsive/resynchronizing), `availability-preparing`, `branch-selected`, `availability-retry`, `membership-committed`, `coordinator-changed` 이벤트와 `metrics.activePlayers`, `suspendedPlayers`, `availabilityDeadlineMs`, `recoveryRequired`, `branch`, `simulationStepMs`, `simulationSamples`, `availabilityPeers`를 사용합니다. step/sample은 로컬 simulation 관측이고 availabilityPeers는 peer별 RTT·jitter·step 관측입니다. 이벤트의 tick/epoch는 RoomSession 전역 경계입니다. 무응답 deadline은 관측 지표이며 승패·강퇴 판정이 아닙니다. `branch-selected.basis`는 전체 명단의 `roster-majority`, `responsive-coordinator`, `active-branch`를 구별합니다.

복구 donor의 기준은 동일한 투표 증명서입니다. 다수결이 없으면 유효 후보의 anchor 합의와 실제 응답 여부를 확인하고, 합의하지 못하면 최신 후보의 tick과 player ID 순으로 결정합니다. 재접속자의 로컬 anchor는 투표 증명서 검증 기준이 아닙니다. 모든 펌프가 중단된 복구는 가장 앞선 보존 체크포인트를 우선합니다.

같은 틱의 전체 명단 과반 snapshot이 있으면 그 상태를 선택합니다. 기준이 모호하면 응답하며 진행 중인 공동 coordinator를 따르고, coordinator도 멈췄으면 활성 guest가 진행합니다. 분할 중에는 임시 분기 둘 이상이 생길 수 있으며 재결합 때 한쪽 진행과 intent를 버립니다. 패배한 branch의 tick은 감소할 수 있으므로 표현 이력·미리보기·외부 저장 시계를 `membership-committed`에서 reset하세요. 이 정책은 전역 합의나 OS suspend 중 실행을 보장하지 않습니다.

방 전체가 clock gap으로 복귀해 active donor가 없으면 확정 명단 전원의 새 heartbeat와 보관 boundary, 최소 한 복귀 참가자의 입력 시도를 확인할 때만 `reason:'all-resume'`으로 복구합니다. 느린 참가자는 보관 상태를 투표해도 입력 시도가 없으면 active 명단에서 제외됩니다. 같은 tick/hash의 전체 과반을 먼저 선택하고, 없으면 가장 앞선 보관 tick과 같은 tick의 coordinator 동률 기준을 사용합니다. 이 복귀 경계는 현재 확정 상태를 한 번 checkpoint로 저장해 기존 검증·staged hash·commit을 거칩니다. 아직 실행 중인 donor가 있으면 그 참가자가 복귀 후보보다 우선하므로 멈췄던 coordinator가 활성 guest의 진행을 덮어쓰지 않습니다. 전원 응답·보관 상태가 없는 방 전체 복귀는 대기하며, 브라우저가 정지한 동안의 실행을 보장하는 기능이 아닙니다.

```js
const loop = createLoop({ session, getInput, render });
const pump = createDeadlineScheduler({
    getIntervalMs: () => 1000 / session.profile.tickRate,
    pulse: (now) => loop.pulse(now, { render: false }),
    onGap: () => loop.resetTiming(),
});
function frame(now) {
    loop.frame(now); // rAF에서도 밀린 틱을 진행합니다. 타이머는 보조입니다.
    requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
pump.start();
window.addEventListener('blur', () => loop.releaseInput());
document.addEventListener('visibilitychange', () => {
    if (document.hidden) loop.releaseInput();
    else {
        loop.resetTiming();
        pump.rebase();
        pump.wake();
    }
});
// 종료 시 pump.stop(), loop.stop(), session.close()와 앱의 listener/RAF를 정리합니다.
```

렌더링이 멈춰도 timer가 전달되는 동안 poll/advance는 별도로 진행합니다. 타이머가 정지했던 복귀는 debt 폐기와 canonical checkpoint 설치를 거칩니다. `npm run test:availability`는 180초 상한 안에서 실제 Chromium RTC DataChannel 사용자 흐름을 실행합니다. public relay/NAT 검증과, fixture 전송 경계에 주입한 partition 및 CDP script 중단은 보고서에서 구분합니다.

## Core 소유권과 비용

P2P 롤백은 정상 진행 중 저장한 상태와 입력을 함께 보관합니다. `rollback` 이벤트는 상태를 불러온 뒤 재실행하기 전에 발생합니다. `confirmedTick`은 확정된 마지막 입력 틱이고 `tick`은 다음에 실행할 틱입니다.

`session.pace`는 할당 없는 공개 scheduling multiplier입니다. 기존 `session.metrics.pace` 및 전체 snapshot API는 유지합니다. `attachTransport`가 돌려주는 detach는 반복 호출해도 같은 subscription만 한 번 해제하고 재연결된 peer를 지우지 않습니다. session.close도 같은 해제 경계를 사용하며 지연된 이전 transport callback은 무시합니다.

## 실행 모드: rollback / lockstep

같은 `createSession({ profile, adapter, ... })`에서 `profile.mode`를 선택합니다. 생략한 기존 profile과 `profiles.action`, `profiles.rts`의 기본값은 `rollback`입니다. `profiles.lockstep`은 이제 `mode: 'lockstep'`을 명시하며 매 tick snapshot 복사를 생략합니다. 실행 중 모드 변경은 지원하지 않습니다. 새 세션을 만들 때 선택하세요.

```js
const session = createSession({
    ...gameOptions,
    profile: { ...profiles.rts, mode: 'lockstep', checksumInterval: 20 },
    adapter: gameAdapter,
});
```

- `rollback`: 예측 거리(`rollbackWindowTicks`)와 저장 간격(`confirmedSnapshotIntervalTicks`)을 따로 설정합니다. 저장 간격을 생략한 세션도 아래 정책을 사용합니다.
- `lockstep`: `rollbackWindowTicks`를 0으로 정규화합니다. 고정 roster 전원의 해당 tick 실제 입력(no-op 포함)이 오기 전에는 `stalled`이며 시뮬레이션을 실행하지 않습니다. 기다리기 전에 로컬 입력을 capture/send하고 초기 지연 구간을 neutral 입력으로 채우므로 delay 0과 양수 모두 부트스트랩할 수 있습니다. 예측 입력·평상시 rollback·used-frame history 복사가 없습니다. 손실 입력은 기존 ACK·재전송 경로로 회복하며 timeout/leave가 임의 진행을 허용하지 않습니다.
- 입력·명령은 기존 immutable sequence/tick 계약을 유지합니다. 이미 실행된 보관 중 확정 입력에 상충하는 새 값이 오면 `desync-unrecoverable`로 정지합니다. 만료된 패킷은 기존 bounded-window 정책대로 무시합니다.

### P2P 확정 체크포인트

v0.67.75부터 **정상 진행 중에만 절대 N틱마다 임시 저장하고 입력이 맞으면 복사나 재실행 없이 승격**합니다. `profile.confirmedSnapshotIntervalTicks`는 1부터 `stateHistorySize`까지 지정합니다. 생략하면 `min(3, stateHistorySize)` 이하인 `checksumInterval`의 가장 큰 약수를 씁니다. 기본 action은 3틱, rts는 2틱입니다. lockstep은 기존 체크섬 경계를 유지하므로 이 옵션을 넣지 않습니다.

시작 경계는 한 번 저장합니다. 이후 전역 틱이 N의 배수이면 한 번씩 저장합니다. 명단이 바뀌어도 격자는 유지합니다. 예를 들어 7에서 시작하고 N이 5라면 7, 10, 15에 저장합니다. 입력이 확정되기 전의 저장본은 로컬 예측 복원에만 사용할 수 있습니다. 매 틱 직접 `saveInto`를 호출하지 마세요.

예를 들어 저장 간격이 5이고 체크섬 주기가 20인 경우입니다.

- 47번 입력이 틀렸으면 47 이후 저장본을 폐기하고 직전 유효 저장본부터 재실행합니다. 복원 경계가 45라면 45·46번의 표시 효과는 유지하고 47번부터 정정합니다.
- 115에서 128까지 다시 실행하면 새 확정 저장 후보 120과 125 중 체크섬 비교에 쓰는 120에서만 저장합니다. 120이 이미 유효하면 그 뒤의 최신 확정 경계 125에서만 저장합니다. 대상이 없으면 저장하지 않습니다. 예측 구간을 다시 계산할 때는 임시본을 채우지 않습니다.
- 체크섬 주기는 비교 시도 간격입니다. 주기가 N의 배수가 아니면 해당 시점 이하의 가장 최근 N틱 경계를 우선합니다. 두 피어가 다른 저장본을 보유하면 확정 틱 비트맵으로 공통 시점을 찾고 같은 시점의 입력·상태 해시만 비교합니다. 새 공통 시점이 없으면 `checkpoint-deferred`를 알리고 다음 비교 기회를 기다립니다.
- `requestResync(47)`은 47 이하의 가장 최근 공통 확정본을 요청합니다. 45가 한쪽에서 없어졌다면 더 이전의 공통 경계를 선택할 수 있습니다. 공통 이력이 없으면 복구 요청의 기존 시간·시도 한도를 따릅니다. 단순히 체크섬 시점을 채우려고 시뮬레이션을 다시 실행하지 않습니다.

`step`은 입력이 일치하던 복원 구간에서도 게임 규칙을 실행합니다. 이미 소비한 표시·명령 통계는 아래처럼 구분합니다.

```js
const adapter = {
    saveInto(out) {
        game.writeState(out);
    },
    validateSnapshot(bytes, context) {
        return game.checkState(bytes, context);
    },
    load(bytes, { maintenance = false } = {}) {
        game.restoreState(bytes);
        if (!maintenance) game.resetLocalDiagnostics();
    },
    step(frame) {
        game.simulate(frame.tick, frame.inputs); // maintenance여도 반드시 실행
        if (frame.maintenance) return; // 이미 처리한 구간의 통계·연출은 보존
        if (frame.recovering) game.stageRecoveryEvents(frame);
        else game.recordEvents(frame); // 소리와 보상은 확정 후 한 번만 소비
    },
};
function onEvent(event) {
    // restoredFrom은 물리적으로 불러온 경계, from은 실제로 결과가 바뀔 수 있는 첫 틱
    if (event.type === 'rollback') game.discardPredictedEventsFrom(event.from);
    if (event.type === 'reconciled') game.refreshPresentation();
}
```

`metrics.rollbacks`는 실제 보정을 셉니다. `resimulatedTicks`에는 복원점부터 재실행한 틱과 복구 후보 실행이 포함됩니다. `snapshotSaves`에는 명시적 과거 해시 조회, 내보내기, 복구 전 백업과 후보 검증 등 직렬화도 포함됩니다. 저장하지 않은 과거 틱의 명시적 해시 조회는 현재 상태를 임시 복원할 수 있으므로 매 프레임 호출하지 마세요. [지연 입력·승격·공통 복구·실패 후 재시도 시나리오](./tests/confirmed-interval.e2e.mjs)

### checkpoint, hash, replay와 비용

`checksumInterval`은 lockstep에서 **확정 checkpoint 직렬화와 checksum 교환 간격(tick)**입니다. 1 이상, `stateHistorySize` 이하이어야 합니다. 20 TPS에서 20은 최대 약 1초 후 상태 불일치를 발견하는 비용/검출 지연 선택입니다. 1이면 매 tick 검사 비용을 다시 지불합니다. 검증을 조용히 비활성화하지 않습니다.

`stateHistorySize`는 입력/ACK window로 유지합니다. lockstep은 초기 상태와 주기적인 확정 checkpoint만 저장합니다. window 이전/동일의 마지막 checkpoint 하나와 그 뒤 실제 입력도 보관하므로 복구 시 시작 상태 없이 입력만 남는 구멍이 없습니다. 상태 바이트 예산은 sparse checkpoint 수에 맞게 검사하며, `maxHistoryBytes`, `maxSnapshotBytes`, command/replay/송신 큐 예산은 계속 적용합니다. 단위는 snapshot 크기에 따라 달라지며 입력·replay 메모리가 없어지는 것은 아닙니다.

`adapter.saveInto(out)`은 호출 순간의 완전한 canonical 상태를 비워진 `ByteBuffer`(`deterministic`) `out`에 써야 합니다. value codec 상태는 `codec.encodeInto(state, out)`, 이미 bytes로 가진 상태는 `out.write(bytes)`로 씁니다. SDK가 버퍼를 재사용하며 보관할 때만 정확한 크기로 한 번 복사하고, hash·비교만 할 때는 복사하지 않습니다. 매 tick 미리 만든 cache가 호출 전제여서는 안 됩니다. 생성, checkpoint, 명시적 `getStateHash()`/`exportReplay()`, 복구/예외 경로에서 호출될 수 있습니다. 게임의 수동 저장도 자신의 canonical 상태를 완료된 tick 경계에서 저장하며, 미확정 pending command를 임의로 실행한 뒤 저장하면 안 됩니다.

- `getStateHash()`는 현재 완료된 경계를 필요할 때 직렬화합니다. 같은 tick의 반복 호출은 cache를 쓰지만, 매 tick 호출하면 다시 매 tick 비용이 생깁니다. 과거 `getStateHash(t)`는 보관 checkpoint에만 값이 있고 나머지는 `undefined`입니다. 과거 상태를 현재 save로 대체하지 않습니다.
- `requestResync(t)`는 t 이하의 가장 가까운 보관 checkpoint로 요청을 내립니다. 없으면 false입니다. 기존 authority 검증·chunk 전송·원자적 candidate commit을 유지하고 그 뒤 실제 입력을 현재 tick까지 재실행합니다. 이 **복구 재실행**은 정상 플레이 rollback과 별개이며 `resimulating/recovering` 표시를 지킵니다.
- 실패한 step은 직전 checkpoint부터 확정 입력을 재실행해 원래 경계를 복원하고 fatal로 정지합니다. adapter가 복원 자체에도 실패하면 fatal에 restoreError를 포함합니다. 평상시 실패 대비 snapshot을 매번 만들지는 않습니다.
- replay는 입력이 바뀐 tick만 `inputChanges` 바이트로 내보냅니다. 최종 hash는 export 때 현재 경계에서 계산하고 replay 용량에 도달할 때는 마지막 기록 경계를 미리 hash하여 보존합니다. 완료된 입력만 기록하며 초기 상태 이후 replay로 재현합니다.
- `metrics.snapshotSaves`, `serializedSnapshotBytes`는 SDK 직렬화 횟수/바이트를 제공합니다. 기존 `retainedSnapshotBytes`, `stateHashComputations`, `hashedStateBytes`도 유지합니다. 이는 adapter 내부 할당/게임의 별도 저장 비용까지 측정하지 않습니다.

단일 플레이 로컬 RoomSession은 필요하면 `localFastPath: true`를 명시할 수 있습니다. 이 옵션은 `mode: 'local'`, `profile.mode: 'lockstep'`, strict availability 조합에서만 허용하며, 세션 생성·매틱 입력 해시·주기 checkpoint·상태 해시·리플레이 보관을 생략합니다. 입력/명령 예약과 같은 `runSimulationFrame` 경로, 논리 틱, `applyMembership`, 렌더 보간, 그리고 앱 소유의 수동 저장·복원은 유지됩니다. SDK의 `adapter.saveInto()`는 이 모드에서 자동 호출되지 않으므로 `metrics.snapshotSaves`, `serializedSnapshotBytes`, `retainedSnapshotBytes`, `stateHashComputations`, `hashedStateBytes`는 0이고 `getStateHash()`는 `undefined`를 반환합니다. 리플레이·bootstrap/resync 기능은 제공하지 않습니다. step이 예외를 던지면 복원할 내부 checkpoint가 없으므로 `failure.restoreUnavailable`로 알려주고 세션은 fatal로 멈춥니다. 온라인 세션 또는 rollback 모드에서는 이 옵션을 거부합니다. 기본값은 `false`라 기존 동작은 바뀌지 않습니다.

```js
const session = createRoomSession({
    mode: 'local',
    localFastPath: true,
    simulationVersion: 'game-v1',
    inputSize: 1,
    profile: { ...profiles.lockstep, baseInputDelayTicks: 0 },
    adapter: gameAdapter,
});
// 게임 소유의 명시 저장은 계속 가능하다(보관용 새 bytes).
const save = codec.encode(gameState);
```

HELLO는 양쪽 mode를 명시하며 lockstep에서는 초기 `baseInputDelayTicks`, `checksumInterval`도 일치해야 합니다. rollback의 peer별 delay 설정 및 런타임 delay 적응은 유지합니다. replay version은 유지하며 protocol 3을 사용합니다. 이 handshake 필드가 없는 이전 bundle과 새 bundle을 섞으면 시작을 거절합니다. 함께 플레이할 소비자는 같은 검증된 dist pin으로 업데이트하세요.

## 확정 bootstrap과 bounded catch-up

`session.exportConfirmedBootstrap({tick, checkpointAtOrBefore})`은 두 모드의 **실행된 확정 경계**를 내보냅니다. 기본 tick은 `confirmedBoundary`이며 복구/재실행 중, 실패/종료된 세션과 history 밖의 경계는 거절합니다. 반환값의 `version`은 1이며 `tick`, `checkpoint: { tick, bytes, hash }`, `players`, `frames`, 최종 `hash`, `inputSize`, `tickRate`, `simulationVersion`, `seed`를 포함합니다. checkpoint는 현재 tick 이하의 가장 가까운 보관 경계이고 suffix는 그 뒤 실행한 실제 입력만 포함합니다. 예측 입력과 아직 실행하지 않은 미래 명령은 넣지 않습니다.

- `frames`는 checkpoint tick부터 현재 tick 직전까지 연속하며 길이는 `checksumInterval` 이내입니다. checkpoint 경계에서는 빈 배열입니다.
- snapshot과 입력/명령 바이트는 복사하므로 호출자가 반환값을 바꾸어도 기존 Core는 바뀌지 않습니다.
- 평상시 tick의 직렬화 횟수는 늘어나지 않습니다. export할 때 checkpoint hash와 현재 완료 경계의 snapshot/hash가 필요하며, 같은 경계의 반복 요청은 Core cache를 사용합니다. 매 tick export하면 그만큼 저장/해시 비용을 다시 지불합니다.
- `createBootstrapReplay({ adapter, bootstrap, maxCatchupSteps: 8 })`는 후보를 검증하고 checkpoint를 load한 뒤 job을 반환합니다. `pulse()`마다 최대 지정한 tick 수를 동일 `runSimulationFrame` 경로로 실행합니다. 스케줄·렌더·전송은 호출자의 책임입니다.

```js
import { createBootstrapReplay } from './rollback.js';

const job = createBootstrapReplay({
    adapter: joiningGameAdapter,
    bootstrap,
    maxCatchupSteps: 4,
    maxSnapshotBytes: 4 * 1024 * 1024,
    maxSuffixTicks: 20,
    simulationVersion: 'game-v1',
});

// 렌더 루프가 pulse를 한 번씩 호출한다. while로 끝까지 밀어 실행하지 않는다.
function catchupPulse() {
    const result = job.pulse();
    if (result.status === 'done') console.log(job.result.tick, job.result.hash);
}
```

job은 `tick`, `targetTick`, `status`, `done`, `result`, `failure`를 공개합니다. `pulse()` 결과의 `steps`는 이번 호출의 실제 재실행 수이고 완료하면 `hash`도 있습니다. frame에는 `resimulating`, `recovering`, `replaying`이 true로 전달되므로 게임은 표현 이펙트를 중복 발생시키지 않아야 합니다. bootstrap tick은 Core의 로컬 tick입니다. epoch 기준 tick을 쓰는 게임은 adapter 경계에서 변환하며 RoomSession은 이를 제공합니다.

후보의 version·roster/순서·연속 tick·확정 입력·command sequence/executeTick·크기와 checkpoint hash를 load 전에 검사합니다. `simulationVersion`, `inputSize`, `tickRate`, `players`, `seed` 옵션은 기대값 대조에 사용합니다. `maxSnapshotBytes`, `maxSuffixTicks`, `maxCommandBytes`, `maxPendingCommands`, `maxReplayBytes`는 후보 보관 한도이고, maxReplayBytes는 checkpoint와 suffix의 추정 바이트 합을 제한합니다. suffix는 최대 8,192 tick, snapshot은 최대 64 MiB입니다. 수신측에는 송신측 profile과 맞는 한도를 넘겨야 합니다.

load 후 checkpoint의 canonical round-trip과 최종 snapshot의 hash/`validateSnapshot`을 검사합니다. load/step/final 검증 실패는 job 생성 전 snapshot으로 복원하고 throw합니다. 진행 중 `cancel()`도 원래 snapshot으로 복원합니다. 완료된 job의 cancel은 완료 상태를 유지합니다. adapter 자체가 복원에도 실패하면 원래 실패와 복원 실패를 함께 보고합니다. job이 진행 중인 동안 같은 adapter를 다른 시뮬레이션에서 step하지 마세요. 이 rollback 보장은 성공적으로 완료한 뒤 별도 게임 동작까지 되돌리는 기능은 아닙니다.

## epoch 사이 로컬 명령 보존

`session.exportLocalCommandState()`는 `{ sequence, lastInput, commands }`를 복사합니다. `fromTick`(기본 `confirmedBoundary = Math.min(tick, confirmedTick + 1)`) 이후 로컬 frame과 아직 대기 중인 queue에서 **해당 확정 경계 뒤의 명령만** 모아 sequence 순으로 중복을 제거합니다. 이전 epoch의 executeTick은 버리고 payload와 stable sequence를 보존합니다.

새 `createSession({ ..., localCommandState })`에 이 값을 전달하면 다음 명령의 sequence가 이어지며, 미실행 명령은 새 epoch의 입력 delay에 맞춰 다시 capture됩니다. 초기 delay 구간은 그대로 neutral이고 `advance()`의 기본 입력은 넘겨받은 lastInput입니다. 세계 snapshot을 load하거나 membership을 적용하는 것은 이 옵션의 역할이 아니며 게임/RoomSession이 먼저 그 경계를 준비해야 합니다.

명령 전체가 한 tick에 실행된다고 가정하면 안 됩니다. 기존 frame 바이트 한도와 `maxPendingCommands` 개수 한도 안에서 차례로 나누어 capture합니다. handoff는 예측 구간, 미래 delay frame, 대기 queue의 유한 용량만 허용하고, 보존된 대기 명령 수가 일반 queue 한도 이상이면 새 `queueCommand()`는 이전 명령이 빠질 때까지 capacity 오류를 반환합니다. 확정 경계 이전에 실행한 명령은 다시 넘기지 않으며, 새 epoch에서도 명령을 실행할 때의 tick은 해당 adapter context와 같습니다.

`getCommandSequences(tick = confirmedBoundary)`와 bootstrap의 `commandSequences`는 해당 확정 경계의 roster 전체 **이미 실행한** sequence 최대값을 `{ [playerId]: sequence }`로 복사합니다. 아직 capture된 미래 명령이나 대기 명령은 포함하지 않으며 값이 없으면 0입니다. checkpoint 이후 suffix에 명령이 하나도 없어도 마지막 실행 sequence를 유지하므로 reload한 플레이어가 이전 이벤트 ID를 재사용하지 않습니다. 새 Core의 `initialCommandSequences`에는 새 roster의 모든 ID와 baseline을 넘깁니다. 로컬 다음 sequence는 이 baseline부터 이어지며, 함께 넘긴 localCommandState의 sequence는 baseline 이상, 미실행 명령은 baseline보다 커야 합니다. live 세션의 아직 실행하지 않은 명령 보존과, reload 클라이언트의 이미 실행한 sequence 복원은 서로 다른 입력이며 RoomSession이 epoch 경계에서 조합합니다.

## 동적 방 세션: 같은 세계, 바뀌는 roster

`createRoomSession`/`RoomSession`은 생성 시 선택한 `profile.mode`의 Core를 epoch마다 조합합니다. 생략하면 기존처럼 `lockstep`이며 `rollback`은 명시적으로 선택합니다. 실행 중 모드 전환은 지원하지 않습니다. 게임 세계를 새로 시작하거나 서로 다른 싱글/온라인 시뮬레이터를 만들지 않습니다. `mode: 'local'`은 전송 없이 1명, `mode: 'online'`은 transport의 `createNostrDynamicRoom` capability를 받습니다. 정원은 `membership.maxPlayers`(기본 5, 범위 1–8)입니다. 기존 `createSession`, 고정 `createNostrGroupRoom`, rollback 모드의 API는 유지합니다.

```js
const session = createRoomSession({
    mode: room ? 'online' : 'local',
    room,
    simulationVersion: 'my-game-rules-v1',
    seed: 1,
    inputSize: 8,
    profile: { ...profiles.lockstep, baseInputDelayTicks: room ? 2 : 0 },
    membership: { maxPlayers: 5, transitionTimeoutMs: 15000, reconnectGraceMs: 10000, maxCatchupSteps: 4 },
    adapter: {
        saveInto,
        load,
        validateSnapshot,
        step,
        applyMembership({ epoch, tick, players, joined, left, coordinatorId, reason }) {
            // canonical state만 변경합니다. spawn/despawn/재화/정책은 게임 소유입니다.
            // appliedMembershipEpoch와 playerId→entity 매핑도 save/load에 포함합니다.
        },
    },
});
```

`advance`, `poll`, `queueCommand`, `releaseInput`, `getStateHash`, `getPeerState`, `tick`, `confirmedTick`, `profile`, `pace`, `resimulating`, `failure`, `metrics`는 기존 loop capability와 연결됩니다. `tick`과 `adapter.step().tick`, command executeTick은 epoch를 넘어 방 전체 좌표를 사용합니다. rollback 예측 취소와 available 분기 교체에서는 tick이 되돌아갈 수 있습니다. `membershipEpoch`는 step에 추가됩니다. Core 내부 tick 0 재생성은 게임 tick/세계 초기화가 아닙니다. 캡처했지만 아직 실행하지 않은 명령은 payload와 sequence를 보존해 새 epoch로 넘깁니다. held input도 이어집니다. 표현 이벤트는 `(playerId, command sequence)` 또는 `(global tick, game event sequence)`처럼 안정적인 키를 사용하세요.

### 합의된 경계와 정확한 callback 계약

1. coordinator가 한 번에 한 roster 변경만 제안합니다. 기존 참가자가 즉시 멈추고 모든 연결이 준비되면 그중 가장 앞선 **실행된 확정 경계**를 공통 barrier로 선택합니다. rollback 예측 현재 tick을 합의 경계로 사용하지 않습니다.
2. 기존 roster 전원이 그 tick까지 기존 실제 입력으로 실행하고 동일한 상태 hash를 확인합니다. 새 참가자는 아직 입력을 제출하거나 게임 actor를 소유하지 않습니다.
3. 새 참가자에게만 lockstep의 최근 sparse checkpoint/확정 입력 suffix 또는 rollback의 확정 snapshot을 RTC reliable channel로 전송합니다. `poll` 한 번의 catch-up은 `membership.maxCatchupSteps` 이하입니다. 전체 세계를 매 tick 직렬화/방송하지 않습니다.
4. 모든 참가자가 같은 `applyMembership`을 canonical boundary에서 실행해 다음 snapshot을 준비하고 hash를 비교합니다. 준비 중에는 기존 snapshot으로 복원하며, commit 때 준비된 완전한 snapshot을 원자적으로 load합니다. 따라서 callback은 외부 effect/UI/음향/네트워크를 실행하면 안 됩니다. commit 알림은 `membership-committed` observer로 받습니다.
5. 전원 hash 일치와 commit 전달 확인 뒤 새 epoch 입력을 받습니다. 새 참가자의 callback은 가져온 기존 플레이어를 다시 spawn하지 않습니다. `joined`만 새 actor를 만들고 `left`에 대한 게임 정책을 적용하세요. initial callback은 host/local에만 있고, 새 참가자는 snapshot에 포함된 이전 membership을 반복 호출하지 않습니다.

서로 다른 gameplay 설정은 `simulationVersion`에 포함하거나 그 digest를 version에 넣어야 합니다. SDK는 version/seed/inputSize/TPS/input delay/checkpoint interval/정원도 검증합니다. duration 설정 단위는 ms, checkpoint/입력 이력은 tick입니다. 공개 방 선택/지역/자리 UX와 전투·랜덤 지역 spawn은 이 세션의 책임이 아닙니다.

### 퇴장, 복구, 분할 정책

`await session.leave()`는 합의된 퇴장입니다. 기존 coordinator가 나가면 같은 commit에서 남은 정렬 roster의 첫 ID로 coordinator를 넘깁니다. 살아 있는 세계와 tick은 유지됩니다. `close()`는 즉시 자원 정리이며 합의된 퇴장의 대체가 아닙니다. 평상시 Exit는 leave를 사용하세요.

끊긴 RTC는 같은 identity의 새 transport로 교체할 수 있습니다. 기본 strict는 연결이 돌아올 때까지 누락 입력을 임의 no-op로 만들지 않고 유예를 넘긴 partition을 `partition-failed`로 정지합니다. strict에서는 정족수 없는 독립 선출·개별 timeout 강퇴를 하지 않습니다. 선택형 available의 임시 분기와 재결합 계약은 위 가용성 절을 따릅니다. 합의/전송/접속은 명시적인 deadline과 capacity를 넘기면 실패합니다. 정상 퇴장 중 누군가 응답하지 않는 경우도 무조건 성공했다고 보고하지 않습니다.

진행 중인 transition에서는 명령을 정상 queue할 수 있지만 새 참가자는 admission 완료 전 queue할 수 없습니다. 동시에 도착한 admission은 정원 이내의 bounded FIFO에서 순서대로 처리하며, 기다리는 참가자는 새 proposal 전 현재 확정 roster/epoch를 전달받습니다. 정원 초과와 deadline 만료는 명시적으로 거절하며, 초기 RTC join 요청만 `membership.joinRetryMs`(기본 500ms) 간격으로 입장 deadline까지 멱등 재전송합니다. 외부 매칭 정책은 제한된 재시도나 다른 방 선택을 결정합니다. epoch는 0–65534이고 소진되면 명시적으로 실패합니다.

### 비용과 검증 범위

정상 실행에서는 원래 sparse checkpoint 빈도를 유지합니다. membership마다 pre/post snapshot, 신규 참가자 catch-up, 새 Core의 초기 snapshot이 추가됩니다. `metrics.snapshotSaves` 등은 epoch별 Core 합계이고, membership staging/codec 전송 비용을 전부 포함하는 CPU 수치가 아닙니다. `bootstrapBytes`, `bootstrapTicks`, control 송수신/보관 바이트는 별도입니다. 외부 `getStateHash()`를 매 tick 부르면 그 직렬화 비용은 다시 발생합니다.

현재 장기 검증은 `npm test`의 실제 브라우저 시나리오와 `npm run test:network`의 RTC·방 수명주기 시나리오로 수행합니다. 이 절의 과거 단위 검증 코드는 개발 완료 시 제거했으며 결과·소스 해시는 Git 이력과 provenance 기록으로 확인합니다. 로컬 RTC 시나리오를 공용 relay/NAT·모바일 기기 검증으로 확대 해석하지 않습니다.

`createRoomSession({ recordReplay: true })`은 epoch마다 Core replay를 기록하고 `exportReplay()`가 `{ seed, players, segments }`로 돌려줍니다. 구간마다 `playReplay`로 따로 재생하며, 다음 구간은 membership 경계 상태에서 시작합니다. 혼자 하기 `localFastPath`에서도 같은 옵션으로 기록합니다(초기 save 한 번 추가). 동적 입장/복구에는 계속 명시적인 checkpoint+suffix만 사용합니다.

### 새로고침 재접속

아래 shared-checkpoint·global tick 유지·coordinator 유지 설명은 기본 strict 재접속 계약입니다. available은 위 가용성 정책의 분기 선택·복귀 checkpoint·coordinator 변경 계약을 따릅니다.

transport에 opt-in `resume: { adapter: localStorageAdapter({ storage: sessionStorage }), key, lifetimeMs }`를 주면 같은 탭의 room-scoped 서명 identity를 save 레코드에서 복원할 수 있습니다. 격리 장면은 `adapter: memoryAdapter()`를 줍니다. 저장 수명/증명/중복 탭 충돌·쓰기 실패 이벤트 계약은 transport 문서를 따릅니다. RoomSession은 `room.resumed`를 보고 초기 actor 생성 대신 같은 roster의 `reason: 'reconnect'`, `joined: []`, `left: []` epoch를 준비합니다. coordinator 새로고침도 살아 있는 member가 discovery/상태 donor를 제공하며 coordinator를 임의로 바꾸지 않습니다.

이미 멈춘 peer들의 실행 경계가 다를 수 있으므로 가장 앞선 확정 tick의 살아 있는 peer를 donor로 선택하고, 전원에게 그 checkpoint+확정 입력 suffix를 검증·bounded replay합니다. 새 epoch의 global tick은 모두의 이전 경계 이상입니다. donor가 이미 실행한 local command는 다시 queue하지 않고, player별 실행 command sequence baseline도 복원합니다. 임시 로컬 UI 입력·아직 어디에도 확정되지 않은 브라우저 내 queue는 새로고침으로 복원되지 않습니다.

게임은 기존 canonical actor/진행 상태를 유지합니다. 새 방에 개인 save를 넣거나 종료된 방의 세계를 되살리는 기능은 아닙니다. 살아 있는 donor 없음, identity 만료, 정상 연결이 살아 있는 중복 탭, 복구 timeout은 명시적으로 실패합니다. partition 유예가 끝나 세션이 이미 실패한 뒤 복구한다고 약속하지 않습니다.

## 준비된 snapshot 경계와 비용

기존 `save/load/validateSnapshot/applyMembership` 어댑터는 그대로 동작합니다. 큰 게임은 다음 선택적 capability를 쌍으로 제공할 수 있습니다.

- `prepareSnapshot(bytes, context)`는 비신뢰 bytes의 크기·형식·정규성·게임 schema·tick·epoch·roster를 모두 확인하고, 외부에서 수정할 수 없는 owned decoded state의 일회용 token을 반환합니다. 실패하면 throw하며 live simulation은 변경하지 않습니다. token은 정확한 canonical bytes, schema와 context에 귀속합니다.
- `loadPreparedSnapshot(token, context)`는 같은 어댑터가 만든 token과 정확히 일치하는 context만 허용합니다. 성공 시 token을 소비하여 이미 준비한 객체·Map·공간 참조를 원자적으로 설치합니다. 재사용·다른 epoch·다른 schema의 token은 거부해야 합니다. 설치된 상태의 `saveInto()` 결과가 준비한 bytes와 같아야 합니다.
- `prepareMembership(change, context)`는 합의된 tick에서 detached owned state에만 roster 변경을 적용합니다. 완전한 게임 검증 후 `{ bytes, prepared }`를 반환합니다. 완료·실패 모두 기존 live state와 참조를 유지해야 합니다. 게임은 공유 mutable 객체를 숨겨서 재사용하지 않습니다. `context`에는 전역 tick, `membershipEpoch`, `simulationVersion`, tickRate, seed, 새 players가 들어갑니다.

SDK는 준비 bytes를 자체 소유하고 hash를 계산합니다. 모든 참가자의 installed/hash가 일치하기 전에는 token을 설치하지 않습니다. commit에서 token을 한 번 소비한 뒤 같은 bytes/hash를 새 Core의 초기 sparse checkpoint에 내부 전달하므로 경계 직후 다시 전체 save/hash하지 않습니다. 이 내부 경로는 공개 SessionOptions에 검증 우회 옵션을 추가하지 않습니다. prepared token은 wire·replay·공개 bootstrap 결과에 포함하지 않습니다.

prepared bootstrap은 이미 검증한 token의 정확한 설치 계약을 사용하여 decode→validate→load→save 정규성 검사의 반복을 없앱니다. suffix가 비어 있으면 동일 canonical checkpoint를 최종 상태로 재사용합니다. suffix가 있으면 기존 최종 hash/게임 검증을 수행합니다. legacy 어댑터의 load/round-trip 검사는 유지합니다. 원래 상태의 취소/실패 복원도 유지합니다.

`createBootstrapReplay`의 `maxCatchupMs` 기본값은 8ms이며 `maxCatchupSteps`와 함께 **완료된 tick 사이**에서 확인합니다. 개별 동기 step/save/load/codec을 선점하지 않으며, 이를 8ms 이하 전체 작업 보장으로 해석하지 않습니다. RoomSession metrics의 `membershipPrepareMs`, `membershipCommitMs`, `maxBoundaryTaskMs`, `boundaryLongTasks`는 실제 동기 경계 CPU 시간과 50ms 초과 관찰 횟수입니다. 게임의 매 tick deepcopy나 Worker는 추가하지 않습니다.

### 실제 cooperative job

`saveJob()`, `prepareSnapshotJob(bytes, context)`, `prepareMembershipJob(change, context)`를 제공하면 SDK가 각 단계의 job을 pulse로 진행합니다. job은 `pulse({budgetMs})`, `done`, `result`, `cancel()`을 제공하며, 결과는 각각 bytes, 준비 token, `{bytes, prepared}`입니다. factory 자체도 긴 동기 작업을 하지 않아야 합니다. SDK가 함수 호출 중간을 선점할 수 없으므로 게임은 clone·대형 문자열·typed array·검증 순회를 실제로 나누어 구현해야 합니다.

bootstrap은 checkpoint hash → 이전 상태 save job → 후보 prepare job → 원자적 install → replay → 최종 save job → hash → 최종 prepare 검증 순서로 진행합니다. checkpoint/hash 검사는 64KiB 조각으로 나눕니다. 빈 suffix는 재검증 없이 검증된 checkpoint를 그대로 사용합니다. strict/available membership은 같은 준비 job·hash pulse 경로를 사용합니다. 준비 job이 끝나면 같은 pulse의 남은 예산으로 64KiB 조각 hash를 진행하고, 예산을 소진하면 다음 pulse에 이어갑니다. hash가 끝나야 installed를 전송하며 합의 후에만 설치합니다. available 경로도 job/final hash 시간을 `membershipPrepareMs`·`maxBoundaryTaskMs`·`boundaryLongTasks`에 기록합니다. SDK owned bytes 복사는 동기 작업이며 budget으로 선점하지 않습니다. RoomSession의 `membership.snapshotBudgetMs` 기본값은 8ms입니다.

job이 활성화된 동안 SDK는 합의 경계의 live tick뿐 아니라 이전 Core의 수신/복구/poll도 중지합니다. 다음 epoch 패킷의 기존 제한된 버퍼는 유지합니다. 그러므로 살아 있는 가변 상태를 여러 tick에 걸쳐 혼합 직렬화하지 않습니다. 취소/실패는 job을 취소하고, bootstrap이 이미 설치된 경우 원래 snapshot으로 복원합니다. 오류 경로 복원의 legacy `load`, wire envelope encode/decode, Core의 최초/주기 checkpoint save, 단일 replay tick은 여전히 동기입니다. 이 구간과 copy/GC 때문에 8ms 목표나 50ms 미초과를 보장하지 않습니다. `bootstrapPrepareMs`/`bootstrapPulseMs`도 경계 long-task metrics에 포함합니다.

검증은 동일 1→5 합류·pending commands·재연결·guest/coordinator refresh·정상 coordinator 퇴장 흐름에 legacy/prepared/job 경로를 연결합니다. Chromium RTC fixture도 같은 시나리오를 legacy와 cooperative adapter로 실행합니다. 작은 fixture의 deferred job은 프로토콜 검증용이며 대형 게임 codec 성능 증거는 소비 게임의 별도 실제 측정입니다.

## RoomSession 생성 시 시뮬레이션 모드 선택

`mode: 'local' | 'online'`(전송), `profile.mode: 'lockstep' | 'rollback'`(입력 실행), `availability.mode: 'strict' | 'available'`(중단/분기 정책)은 서로 독립입니다. rollback을 쓰려면 `profile: { ...profiles.action, mode: 'rollback' }`을 전달합니다. 방 참가자는 같은 mode/tick rate/seed/버전/history 계약을 사용해야 합니다. 서로 다른 모드의 join은 거부합니다. Room 계약은 rollback 버전 3, lockstep 버전 2입니다. 기존 번들과 혼합 참가하지 않습니다. 기존 게임의 고정 번들을 자동 교체하지 않습니다.

lockstep은 기존 sparse checkpoint와 고정 입력 delay를 유지합니다. rollback은 선택한 저장 방식에 따라 보관한 상태에서 늦은 입력을 다시 실행합니다. 명령 sequence map은 명령이 실행될 때만 복사하고 snapshot에 연결하여 예측 취소 시 함께 복원합니다. `exportConfirmedBootstrap({tick, checkpointAtOrBefore})`는 두 모드의 보관된 확정 경계를 내보냅니다. lockstep의 과거 tick은 보관 checkpoint여야 하며, rollback은 history 범위 안이어야 합니다.

멤버십 변경은 확정 snapshot에서 준비합니다. 그 뒤 예측 실행된 로컬 명령과 아직 capture 대기 중인 명령은 stable sequence를 유지해 새 epoch로 넘기고, donor가 이미 실행한 sequence는 제외합니다. 비활성 roster의 sequence baseline도 선택된 분기와 함께 전달합니다. available의 패배 분기 명령은 기존 정책대로 버리며, 이 정책을 strict의 무손실 보장으로 해석하면 안 됩니다.

표현은 게임 소유입니다. `rollback`/`recovered` 이벤트의 `from`/`target`은 RoomSession 전체 tick입니다. 보통 rollback은 기존 presentation-events의 beginRollback/endRollback과 연결하고 확인된 tick만 confirm합니다. 멤버십 경계에서 예측 꼬리를 버릴 때도 rollback 알림을 보냅니다. `membership-committed`/available 분기 교체에서는 이전 표현 journal을 dispose/reset하고 canonical state에서 화면을 복원합니다. bootstrap의 recovering/replaying step에서는 소리·DOM·외부 효과를 발생시키지 않습니다.

[실행 예제](./examples/availability/index.html)는 입장 전에 모드와 가용성을 고르며 입장 후 선택을 잠급니다. `npm run test:room`은 실제 Chromium/Edge RTC에서 rollback 참가·재연결·refresh 및 두 페이지 지연/중단/복귀를 180초 상한으로 검사합니다. lockstep 회귀는 `test:network`, `test:availability`로 분리합니다.

실제 시나리오 결과, 발견 후 수정한 경계 오류, 전후 CPU/초기화/snapshot 비용과 미검증 범위는 [모드 확장 검증 기록](./docs/room-modes-verification.md)에 정리했습니다.

## 이벤트 즉시 실행 예약 (protocol 3)

`submitInput(input, {commands: [payload, ...]})`는 입력 이벤트에서 bytes를 복사하고 명령 sequence와 실행 tick T를 즉시 예약합니다. 반환값은 `{status,tick,executeTick,commandSequences,commands:[{sequence,executeTick}]}`입니다. status는 submitted/unchanged이며 RoomSession 입장 전 명령 없는 입력은 waiting입니다. frame 용량을 넘는 명령은 다음 tick에 예약하며 각 명령의 T를 반환합니다. 이후 capture, 지연 설정 변경, 패킷 도착 시각, 재연결이 T를 다시 정하지 않습니다. 이 API 자체는 시뮬레이션을 진행하거나 snapshot을 저장하지 않습니다. queueCommand도 같은 예약 경로를 사용합니다.

INPUT_RESERVATION/ACK는 tick별 revision을 사용합니다. 열린 slot의 held bytes는 갱신할 수 있지만 예약 명령의 T·payload·순서는 바꿀 수 없습니다. rollback에서는 정확한 T의 예약을 사용하고 lockstep은 확정 INPUT을 기다립니다. 예약은 confirmation의 근거가 아니며 canonical INPUT이 우선합니다. T가 미래이면 기다리고, 이미 지나갔으면 수신 처리에서 기존 rollback 엔진으로 T 직전 상태를 복원하여 이전 현재 tick까지 재실행합니다. 동일 예약/이미 사용한 입력/중복 canonical 패킷은 추가 replay를 만들지 않습니다. 한 canonical 패킷의 여러 변경은 가장 이른 T부터 한 번 재실행합니다.

`rollback({from,target})`는 재실행 직전, `reconciled({from,target})`는 동기 재실행 완료 후 발생합니다. 수신 callback에서도 발생하므로 poll 반환을 기다려 표현을 갱신하지 마세요. 게임은 완료 이벤트에서 기존 PresentationRuntime의 rollback publish와 PresentationEventQueue.endRollback을 연결합니다. 렌더링과 GPU 작업은 게임 소유입니다. 재실행은 동기 작업이므로 큰 게임 상태의 CPU 비용을 숨기지 않습니다.

ACK가 없는 예약은 기존 heartbeat로 재전송합니다. unchanged 입력은 새 패킷을 만들지 않습니다. `metrics.inputReservations/inputReservationSentBytes/inputReservationReceivedBytes`가 예약 트래픽을 표시합니다. close는 예약을 비웁니다. `localInputState.captures`는 한 capture 구간에서 봉인된 모든 프레임을 전달합니다. 매 틱 경로는 `localCaptureSequence`(정수)와 `readLocalCaptures(afterSequence, out)`(그 sequence 뒤 capture만 복사)를 쓰며 simloop는 각 sequence를 한 번 소비합니다. `capture`는 그중 최신 프레임입니다.

재연결 handoff는 미래 held 입력·봉인 경계·명령의 원래 T를 보존합니다. RoomSession은 epoch의 baseTick만 변환합니다. 승인된 새 경계보다 앞선 미실행 명령은 다른 T로 옮기지 않고 실패 처리하여 재동기화를 요구합니다. bootstrap의 recovering/replaying step에서는 외부 효과를 실행하지 않습니다.

### 지연 정책

기본 `inputScheduling:'configured'`는 기존 baseInputDelayTicks/adaptiveInputDelay 설정을 그대로 사용합니다. 고정 지연은 adaptiveInputDelay:false로 지정합니다. 네트워크 기반 예약은 명시적으로 다음처럼 선택합니다.

`{inputScheduling:'network', inputSafetyMarginMs:8, inputJitterMultiplier:2}`

편도 추정 = RTT/2, 편도 지터 여유 = RTT 지터/2 × multiplier입니다. 여기에 safetyMarginMs를 더해 전송 여유를 계산합니다. 상대의 마지막 tick은 보고서 수신 후 경과 시간과 보고서의 편도 전송 시간으로 현재 시점까지 추정합니다. 상대 정수 tick + 전송 여유, 로컬 tick + 전송 여유 중 늦은 것을 min/maxInputDelayTicks 범위에서 사용합니다. 이미 봉인된 slot과 먼저 예약한 명령보다 앞설 수 없습니다. 보고서의 전송 시간 보정과 앞으로 보낼 입력의 전송 시간은 서로 다른 구간입니다. `input-submitted.schedule`은 이 항목과 최종 T를 노출합니다. RoomSession schedule의 수식 항은 Core 상대 tick이며 baseTick을 더하면 전역 tick입니다.

RTT의 비대칭 경로와 급격한 지터를 완벽히 예측할 수는 없습니다. 미래 T 대기는 의도한 안전 여유이고, 늦은 수신의 rollback 비용 및 적용 후 렌더 대기와 별도로 측정합니다. [실측과 한계](../simloop/docs/remote-input-application.md)를 참고하세요.

protocol 1/2와 3의 혼용은 거절합니다. 함께 플레이할 클라이언트는 같은 검증된 dist SHA를 고정하세요. 기본 TPS·지연·prediction window, snapshot codec과 저장/replay 포맷은 유지합니다.

### Availability 복구 라운드와 부분 메시 연결

`RoomTransport.transports`에는 실제 현재 연결의 capability를 넣습니다. 연결이 끊긴 경우 기존 capability를 제거한 뒤 `peer-disconnected`, 재접속은 새 capability와 `peer-connected`를 전달합니다. 연결 상태를 제공하는 전송은 `state === 'open'`일 때, 상태를 제공하지 않는 기존 전송은 현재 capability가 연결 표에 일치할 때만 준비 상태로 간주합니다.

복구 라운드의 참가자 전체에 대한 로컬 메시 연결이 준비되지 않으면 제안·투표를 보류합니다. 진행 중인 라운드에 속한 연결이 끊어지거나 교체되면 아직 확정되지 않은 설치 작업과 이전 연결의 활성 관측을 폐기하고 기존 재시도 간격을 적용합니다. 확정된 epoch, 참가자 명부·정족수와 체크포인트 검증 규칙은 바뀌지 않습니다. 늦게 온 이전 세대 패킷은 새 연결의 활동으로 취급하지 않습니다.

검증: `node modules/rollback/tests/availability-mesh.e2e.mjs`와 `node modules/rollback/scripts/availability-browser.mjs --partial-mesh-only`. 후자는 실제 Chromium RTC 3개 페이지 중 하나를 종료·새로 열어 첫 연결에만 probe가 도착한 경우를 재현하고 나머지 연결이 연결된 뒤 공통 확정 스냅샷을 검사합니다. 실제 기기 WAN/NAT 조건은 별도 검수 대상입니다.

### 게임 진행을 멈춘 채 제어 평면 유지하기

게임 정책으로 일시 정지하는 동안 `roomSession.pumpControl()`을 호출하면 참여자의 Availability pump 상태, 네트워크·확정 경계 복구를 정상적으로 처리합니다. 새로운 게임 입력 capture, command 등록, `core.advance`를 호출하지 않습니다. 이미 확정한 체크포인트 설치 및 기존 입력의 복구/재생은 `poll` 계약에 따라 진행될 수 있습니다. 기존 `resumeGapMs`를 초과해 실제 펌프 공백이 발생하면 `poll`이 오래된 held input을 제거하기 위해 기존 중립 입력 release를 처리할 수 있습니다. 이것은 이전 입력을 지우는 복구 경계 처리이며 새 시뮬레이션 진행이 아닙니다. 반면 일반 `poll()`은 입력 참가자를 계속 pump하는 것으로 간주하지 않습니다. 기존 `inputIdleMs`/input grace는 `advance` 또는 `pumpControl`로 기록한 참가 pump의 경과 시간이며 실제 사용자의 입력 이벤트 간격이 아닙니다.

게임이 자체 활성 참가자 하한을 쓰는 경우(예: 원래 인간 명부 기준 과반) `roomSession.advance(input, { minimumActivePlayers })`를 사용할 수 있습니다. 기준 값은 1~membership.maxPlayers의 정수이며 기본 1은 기존 동작 그대로입니다. 내부 `poll`이 같은 호출에서 명부를 바꿔도 활성 인원 확인 후에만 새 입력을 보관하고 시뮬레이션을 진행합니다. 기준 미만인 경우 `{ status: 'held', tick }`을 반환하고 새 입력을 캡처하지 않습니다. 이미 확정된 상대 경계 복구를 취소하거나 SDK의 donor/정족수 결과를 바꾸지 않습니다. 기준의 선택과 승패/일시정지 정책은 게임 소유입니다. 기준 미달 중에는 게임이 `pumpControl`을 지속하고 UI를 별도로 제어해야 합니다. 같은 입력의 one-shot 명령은 `advance(input, { minimumActivePlayers, commands })`로 함께 전달합니다. 실제 준비된 현재 Core에 명령 묶음을 예약한 경우에만 반환하는 `commandSubmission`에는 기존 InputSubmission의 예약 sequence와 전역 executeTick이 있습니다. 영수증이 없으면 명령이 수락되지 않은 것이고 소비 게임은 새 입력 또는 기존 유효시간 정책으로 처리합니다. 명령을 먼저 별도 queueCommand로 넣으면 이후 advance의 인원 게이트가 그 이전 예약을 취소하지 않습니다.

검증: `node modules/rollback/tests/availability-control-pump.e2e.mjs`: 네 실제 RoomSession을 결정적 메시에서 실행하여 2+2 정지 후 3인 재가입, control-only 펌프의 입력/진행 부재, poll 내부 membership 확정으로 인원이 줄어드는 실제 경합, 재가입 후 정상 입력 실행을 검증합니다. 같은 경합에서 미수락 명령의 복구 후 실행 부재와 정상 예약 명령의 영수증 tick/sequence에서 정확히 한 번 실행도 검사합니다.
