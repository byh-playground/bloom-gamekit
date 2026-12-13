# 독립 모듈 API로 이관

**HTML 실행 프리뷰:** [rollback-reference](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rollback-reference.html)

기존 SDK [보존 snapshot c3173914519a78834360430071e7a125736d86d5](./provenance/README.md)의 plain JavaScript 구현을 기능 소유자별로 옮겼습니다. SDK VERSION의 단일 원본은 [version.js](../../_rollback-shared/version.js)이며 wire PROTOCOL_VERSION은 3입니다. 새로운 게임 엔진이나 동기화 엔진을 만들지 않았습니다.

## 사용과 계약

0.3.0부터 호환 집계 진입점은 제거했습니다. 필요한 API를 아래 기능 소유 모듈에서 직접 import합니다. 별도 wrapper나 API를 다시 합치는 객체를 만들지 않습니다.

- `rollback.js`: createSession, RollbackSession, createRoomSession, RoomSession, createBootstrapReplay, profiles, VERSION, PROTOCOL_VERSION, CHUNK_SIZE, MAX_TICK
- `deterministic.js`: hashBytes, statelessRandom, SeededPRNG, fixedPoint, createValueCodec, binaryCodec, jsonCodec, createSyncTestSession, SyncTestSession, runSyncTest, runSyncTestAsync, DeterminismError
- `simloop.js`: createLoop, LocalInputPreview, createDeadlineScheduler, clockRates
- `transport.js`: WebRTCTransport, createWebRTCPeer, createNostrRoom, createLocalSignaler, createNostrGroupRoom, createNostrDynamicRoom, createNostrPublicRoom, createNostrSignaler, nostrCrypto
- `replay.js`: playReplay

같은 소유 모듈은 동일한 URL에서 한 번만 로드합니다. 분리 번들마다 필요한 순수 도우미가 포함되며 네트워크·세션을 자동 초기화하지 않습니다. 소비자는 npm·Node·bundler가 필요하지 않습니다.

[공개 타입](../index.d.ts), [개발 계약](../CONTRACT.md), [이전 검증](./history.md)을 참조하세요. 기존 옵션 설명과 사용 예제는 [보존 snapshot](./provenance/README.md)에 포함된 원본 README.md에 남아 있습니다. 현재 [한국어 실행 예제](../examples/reference/index.html)는 RoomSession·createLoop·LocalInputPreview·표시 frame·연출 journal을 연결한 작은 전투 예제입니다. [복사 순서와 필수 게임 데이터](../examples/reference/README.md)를 함께 읽으세요. 원본 README의 배포·빌드 명령은 원본 저장소 기준이며 이 저장소는 루트 README의 main→dist CI 정책을 따릅니다.

```js
import { createSession, profiles } from './rollback.js';
import { createLoop } from './simloop.js';
import { playReplay } from './replay.js';
const session = createSession({
    players: ['local'],
    localPlayerId: 'local',
    sessionId: 'demo',
    simulationVersion: 'your-game-v1',
    inputSize: 1,
    profile: profiles.action,
    adapter: gameAdapter, // saveInto/load/step/validateSnapshot를 모두 구현
});
const loop = createLoop({ session, getInput, render });
loop.start();
// 종료: loop.stop(); session.close(); 별도 room도 room.close();
```

## 모듈 구성과 실행

집계 진입점은 제거했습니다. 세션 API는 rollback/index.js에서 제공하며 실행·전송·결정론·replay는 각 소유 모듈을 사용합니다. rollback/tests는 세션·가용성, transport/tests는 RTC·discovery 브라우저 harness입니다. API 전체나 출처 파일의 자동 검증을 뜻하지 않습니다. 기능 단위 검사는 각 소유 모듈의 `tests/`에 둡니다. `docs/`는 이전 검증, `docs/provenance/`는 고정 원본 자료를 소유합니다.

프로젝트 루트에서 `npm run build` 후 `npm run serve:rollback-demo`로 예제를 엽니다. `npm run serve:rollback-group`은 고정 그룹 RTC harness를 엽니다. `npm run test:rollback-demo`는 한 화면의 두 독립 RoomSession과 실제 WebRTC를 사용해 10→30TPS 재시작까지 검사합니다. 기존 180초 suite 상한을 사용하며 `npm run test:scenarios`에도 포함됩니다. 공용 relay를 쓰는 `npm run test:rollback-live`는 `RUN_LIVE_ROOM_CHECK=1`을 명시한 경우에만 실행하고 기본 CI에는 포함하지 않습니다.

측정 도구는 `npm run benchmark:rollback`, `npm run benchmark:rollback-primitives`, `npm run benchmark:rally`입니다. Rally 측정은 외부 소비자 fixture를 명시적으로 지정해야 하며 원본 게임 상태를 이 모듈이 소유하지 않습니다. 각 도구의 과거 결과와 현재 실행 결과를 구분하세요.

## 보존한 동작

최초 책임별 이전 당시에는 프로토콜과 packet framing, save/load bytes, RV codec 형식, input/command sequence와 tick, snapshot 검증·복구 트랜잭션, replay schema를 바꾸지 않았습니다. 새 모드 HELLO 필드가 없는 이전 bundle과의 혼합 연결은 거절합니다. 배포 파일 SHA는 번들러·경로 변경 때문에 달라집니다. 이 이유만으로 게임 simulationVersion을 바꾸거나 저장 파일을 변환하지 않습니다.

P2P rollback은 [저장 간격](#v06775-p2p-롤백-방의-저장-간격)에 맞춰 체크포인트를 보관합니다. lockstep의 체크포인트·해시·복구 비용은 [실행 모드 계약](../README.md#실행-모드-rollback--lockstep)을 따릅니다. `_rollback-shared`는 프로토콜, 틱 실행과 이력 관리를 위한 내부 구현입니다.

onEvent의 `rollback`은 state load 후, 동기적 재실행 전에 전달됩니다. poll/advance가 반환되면 재실행이 끝납니다. `confirmedTick`은 마지막 확정 입력 tick이고 `tick`은 다음 실행 tick입니다. 표현은 `Math.min(session.confirmedTick, session.tick - 1)`까지 확정할 수 있습니다. 복구 후보의 `recovering:true` 실행은 거절될 수 있으므로 확정 전 외부 효과를 발생시키면 안 됩니다.

## 출처와 배포

[출처 source.json](./provenance/source.json)의 files에 원본 저장소·commit·파일 SHA-256을 보존합니다. 이전 후 core/loop 수정은 별도 modifiedFiles 해시와 사유로 기록하며 수정본과 원본의 byte-identical을 주장하지 않습니다. 원본 commit에는 LICENSE 파일이 없습니다. 기존 저작권/참고 문구를 보존하며 임의의 라이선스를 부여하지 않습니다. BIP-340 fixture는 기존 테스트의 원본과 참조를 보존합니다. 기존 저장소와 과거 배포는 수정하거나 삭제하지 않습니다.

소스만 main에 커밋하고 GitHub Actions가 `dist` 브랜치에 독립 JS와 manifest를 생성합니다. dist commit SHA로 고정하고 manifest의 SHA-256을 검증하세요. 별도 Pages·Release·npm·artifact 저장·유료 runner를 추가하지 않습니다.

## 진행 중 합류와 공개 Start

고정 매치 API는 그대로입니다. 새 게임이 같은 세계에서 1명부터 시작하고 실행 중 참가자 변경을 받아야 하면 [RoomSession 계약](../README.md#동적-방-세션-같은-세계-바뀌는-roster)과 [동적/공개 transport](../../transport/README.md)를 사용합니다. `createNostrPublicRoom`은 서버 없는 Nostr 디렉터리/자리 예약을 처리하고, `createRoomSession`은 선택한 lockstep/rollback Core를 membership epoch로 조합합니다. 실제 입장 commit과 세계 상태는 transport가 소유하지 않습니다.

기본 strict는 분할 네트워크에서 독립적으로 coordinator를 선출하지 않으며, graceful coordinator 퇴장은 합의된 경계에서 승계합니다. [선택형 가용성 정책](../README.md#비활성-참가자와-선택형-가용성)은 무응답 grace 뒤 활성 참가자의 임시 진행을 허용하고, 재결합 때 다른 분기의 진행을 버릴 수 있습니다. 렌더링과 deadline pump 분리·자동 coordinator 이관도 같은 예제로 제공합니다. 탭 새로고침은 opt-in room-scoped sessionStorage identity와 살아 있는 peer의 상태를 필요로 합니다. 공용 relay/NAT/모바일 성능은 fixture 통과만으로 검증되지 않습니다.

RoomSession의 생성 시 모드 선택과 확정 경계/명령 보존 계약은 [rollback 문서](../README.md#roomsession-생성-시-시뮬레이션-모드-선택)를 따릅니다. 기본값은 lockstep이며 실행 중 전환하지 않습니다.

불변 실행 T, 선택적 네트워크 예약 정책과 reconciled 이벤트는 [rollback API](../README.md)를 참고하세요. protocol 3은 이전 bundle과 혼용하지 않습니다. [원격 적용 검증](../../simloop/docs/remote-input-application.md).

## v0.67.75 P2P 롤백 방의 저장 간격

방에 참여하는 모든 클라이언트가 같은 SDK와 시뮬레이션 버전을 사용해야 합니다. `RoomSession`은 기본적으로 lockstep입니다. 예측을 쓰는 방에서만 `profile.mode`를 `'rollback'`으로 고릅니다. 이전 버전에서 매 틱의 스냅샷을 기대한 게임은 다음 순서로 점검하세요.

```js
const session = createRoomSession({
    mode: 'online', // 방의 연결 방식
    room,
    adapter: gameAdapter,
    inputSize: 1,
    simulationVersion: 'your-game-v2',
    profile: {
        ...profiles.action, // 시뮬레이션 방식은 rollback
        checksumInterval: 30,
        // 생략하면 이 예에서는 3틱. 명시하면 방 계약에 같은 유효 간격을 사용한다.
        confirmedSnapshotIntervalTicks: 3,
    },
});
```

1. **간격을 확인합니다.** 생략하면 `min(3, stateHistorySize)` 이하에서 `checksumInterval`을 나누는 가장 큰 약수를 선택합니다. 예를 들어 30이면 3, 20이면 2입니다. 실제 값은 `session.profile.confirmedSnapshotIntervalTicks`에서 읽습니다. lockstep에는 이 옵션을 넣지 않습니다.
2. **세대 경계와 저장 경계를 구분합니다.** 정상 진행에서 방의 전역 틱을 기준으로 임시 상태를 보관합니다. 예를 들어 간격이 3이고 7틱에서 참가자가 바뀌면 새 세대의 시작 상태는 7틱이고 다음 저장은 9틱입니다. 10틱까지 기다리지 않습니다. 예측 입력이 확정되면 같은 상태를 승격합니다. 입력이 바뀌면 잘못된 예측 상태를 버리고 재실행 중에는 복구 기준을 최대 한 번만 저장합니다.
3. **합류는 확정 상태에서 시작합니다.** 피어마다 남은 체크포인트가 다를 수 있습니다. 도너의 `checkpoint.tick`과 최종 `tick` 사이에 있는 `frames`를 순서대로 적용하고 최종 해시를 확인합니다. 폐기된 임시 상태가 있을 때 이 차이는 저장 간격보다 클 수 있습니다. 방은 롤백에서 `stateHistorySize`까지 허용하며 `membership.maxCatchupSteps`와 `membership.snapshotBudgetMs`로 따라잡기를 분할합니다.
4. **화면 효과를 분리합니다.** 어댑터는 재실행 때도 전투 결과를 동일하게 계산합니다. `restoredFrom`은 실제로 복원한 경계이고 `from`은 입력 차이가 생긴 첫 틱입니다. 표시 이벤트는 `from`부터 다시 맞추고 `maintenance: true`인 구간에는 이미 확정된 소리·보상 등을 반복하지 마세요. 전체 저장 횟수와 재실행 중 저장 횟수를 구분해 확인하세요.

## 독립 번들의 경계

rollback의 private boundary WeakMap은 core와 RoomSession이 같은 rollback 번들에서 공유합니다. transport는 send/subscribe capability, simloop는 session과 preview의 공개 메서드를 사용하므로 다른 번들의 클래스 identity를 요구하지 않습니다. deterministic의 codec·해시와 내부 protocol 상수는 각 번들에 포함되어도 다른 번들의 가변 singleton을 참조하지 않습니다. 같은 세션·전송을 중복 생성하거나 클래스 instanceof를 번들 사이에 요구하는 연결을 추가하지 않았습니다.

프로토콜 3과 게임 simulationVersion, 입력 tick/명령 sequence, lockstep/rollback 선택, 즉시 입력과 LocalInputPreview, PresentationRuntime.frame의 의미는 유지합니다. 기존 transport namespace 문자열은 방 발견 계약이며 호환 집계 파일명이 아니므로 변경하지 않습니다.
