# region-sync

## 언제 쓰나

핀모리 IO처럼 떨어진 군단은 독립 시뮬레이션을 하고 상호작용할 때만 공통 결정론적 월드로 전환하려는 경우에 씁니다.

## 쓰는 모양

```js
import { createRegionInputHost, createRegionInputReplica, createRegionTransition } from './vendor/region-sync.js';

const GROUP = { id: 'region-1', epoch: 0, hostId: 'a', players: ['a', 'b'] };
const HOST = createRegionInputHost({ group: GROUP, tick: 100 });
const REPLICA = createRegionInputReplica({
    group: GROUP,
    tick: 100,
    step({ tick, commands }) {
        // Pinmori: decode inputs and call the same deterministic stepGame.
        game.step(tick, commands);
    },
});
HOST.submit('a', 0, Uint8Array.of(1));
const PACKET = HOST.seal(101);
REPLICA.receive('a', PACKET);
REPLICA.advance(101);

const NEXT = { id: 'region-1', epoch: 1, hostId: 'b', players: ['a', 'b'] };
const CHANGE = createRegionTransition({
    id: 'handoff-1',
    tick: 104,
    sources: [{ group: GROUP }],
    targets: [{ group: NEXT, sourceIds: ['region-1'] }],
});
// Stop, seal and drain at 104; confirmSource, stage, ready, commit.
```

## 쓰지 말아야 할 때

고정 참가자의 입력 예측·롤백에는 [rollback](../rollback/README.md), 피어 연결에는 [transport](../transport/README.md), 서버 권위형 월드에는 [game-server](../game-server/README.md)를 사용합니다. 이 모듈은 게임 엔진이나 공간 검색·P2P 방 구현이 아닙니다.

## 계약

- 독립 ESM `region-sync.js`입니다. 월드 ID별 라우팅, 공통 시계, 연결, 바이너리 인코딩, 신뢰 가능한 순서 보장 전송, 재전송과 타이머는 소비자가 맡습니다. tick은 **다음 실행할 틱**입니다. 경계 tick의 상태는 그 직전 틱까지 실행한 상태입니다.
- 그룹은 문자열 `id`, 안전 정수 `epoch`, 문자열 `hostId`, 중복 없는 문자열 `players`입니다. 기본 player host도 replica를 실행합니다. `hostKind: 'server'`는 roster에 포함되지 않는 호스트이며 replica를 실행하지 않습니다. 그룹/epoch마다 입력 sequence는 0부터 시작할 수 있습니다.
- `submit(senderId, sequence, payload)`는 연결의 참가자 ID와 증가하는 sequence, Uint8Array를 받습니다. 수락 시 예약 tick, 중복·비회원·용량·경계 거절 시 false를 반환합니다. 예약 tick 0도 성공입니다. payload는 복사합니다. 틱 내부 순서는 호스트 수락 순서입니다.
- 원격 입력은 `receiveInput(senderId, { version, groupId, epoch, sequence, payload })`로 받습니다. 현재 그룹과 epoch만 수락하고 transport의 발신자 ID를 사용합니다. 로컬 호스트 입력은 `submit`으로 제출할 수 있습니다.
- `seal(toTick)`은 `[fromTick, toTick)`의 모든 명령을 확정합니다. 빈 범위도 watermark로 알려야 합니다. 호스트는 느린 참가자의 제출이나 ACK를 기다리지 않습니다. 미수신 범위는 빈 입력으로 간주하지 않습니다.
- `receive(senderId, packet)`은 동일 호스트·그룹·epoch·프로토콜의 연속 범위만 받습니다. 이전 epoch·잘못된 호스트·완전히 중복된 범위는 false, 틈·부분 겹침·용량 위반은 예외입니다. 수신 실패는 기존 확정 범위를 변경하지 않습니다. 어댑터는 누락 범위를 재전송하거나 명시적 재입장/복구를 해야 합니다.
- `advance(targetTick, maxSteps = 8)` (버퍼 한도가 8 미만이면 그 한도)는 확정 범위 안에서만 게임의 동기 step을 호출합니다. step은 명령을 읽고 게임 상태를 갱신하며 모듈에 재진입하지 않습니다. step 예외 뒤 replica는 실패 상태가 되고 다시 진행하지 않습니다.
- 매 틱 세계 복제, 주기 snapshot, 자동 rollback, 유닛 상태 전송은 없습니다. 실행된 입력은 제거합니다. 기본 제한: delay 2 ticks, batch 64 ticks, replica buffer 128 ticks, host pending 256 commands, replica buffer 4096 commands, payload 1024 bytes, roster 256명. 같은 그룹은 같은 설정을 사용합니다. 시간 정책을 ms로 구성하는 게임은 deterministic의 tickTime으로 변환합니다.

## 선택형 실행 틱 예약

`reservationWindowTicks`를 서버와 복제본 모두에 지정하면 클라이언트의 `submit(sequence, payload, executeTick)`은 실행 틱을 함께 보냅니다. 서버의 `reserve(senderId, sequence, payload, executeTick)`은 지정한 틱을 그대로 수락하거나 상태 문자열로 거절합니다. 기본값 0은 기존 도착 기준 동작입니다. 새 예약 모드는 게임 프로토콜 버전을 구분해 양쪽에서 함께 켭니다.

유효 범위는 서버의 `[nextTick, nextTick + reservationWindowTicks)`이며, 전환 경계·참가 권한·입력 sequence·큐 한도도 그대로 검사합니다. 같은 틱은 수락 순서, 다른 틱은 틱 순서입니다. `late`는 폐기하며, 확정 틱 변경·자동 재예약·서버 대기는 없습니다. `onReservation({ sequence, tick, status })`는 해당 참가자에게만 오는 예약 결과이고, 재생·스냅샷 저널은 기존의 확정 배치만 담습니다.

## 일시 단절 복구

`RegionInputContinuityError`는 유실, 경계 또는 버퍼 제한으로 해당 입력 스트림을 이어갈 수 없음을 나타냅니다. 성공적으로 합류한 세션에서 소비자가 새 연결과 신뢰할 수 있는 체크포인트를 준비할 수 있을 때만 `createSingleRegionRecovery({ timeoutMs, onTimeout })`의 `begin()`을 호출합니다. 성공하거나 종료할 때 `finish()`를 호출해 타이머를 해제합니다. `finish()` 뒤에도 자동 복구 기회는 다시 생기지 않습니다. 정상적인 따라잡기는 기존 replica로 계속하며, 체크포인트·세션 유지와 전송 정책은 게임 서버가 소유합니다.

## 진행 중인 지역에 늦게 합류하기

기존 세션을 세운 채 참가자를 기다릴 필요가 없다면 같은 그룹/epoch의 확정 입력을 이어받습니다. 스냅샷 생성·전달, 관전/플레이 UI, 상태 검증, 합류 시점 결정은 게임이 맡습니다.

1. 호스트는 `relay.publish(toTick)`의 `packet`과 `bytes`를 `createRegionBatchJournal({ group, maxTicks, maxPackets, maxBytes })`의 `append(packet, bytes)`에 기록합니다. 기본 제한은 120틱, 120패킷, 2 MiB입니다. `readFrom(snapshotTick)`은 그 틱을 포함하는 패킷부터 `throughTick`까지 순서대로 복사된 바이트를 반환합니다. `throughTick`에서 읽으면 빈 배열, 범위를 이탈했으면 null입니다. 범위를 단독으로 보관할 수 없으면 이전 기록도 버리므로 틈을 건너뛰지 않습니다. epoch 변경 시 새 저널을 사용합니다.
2. 관전자는 스냅샷의 **다음 실행 틱**에서 `createRegionInputReplica({ group, tick, step, admissions, allowPartialFirstBatch: true })`를 시작합니다. 이 옵션은 최초 패킷의 스냅샷 이전 명령만 건너뜁니다. 이후 틈/부분 겹침은 평소처럼 거절됩니다. 오래된 스냅샷·epoch이거나 버퍼 한도를 넘으면 게임은 관전자만 새 스냅샷으로 재시작합니다.
3. `createRegionInputClient({ replica, localPlayerId, transport, observer: true })`는 아직 명단에 없는 관전자도 확정 입력을 받을 수 있게 합니다. 실제 권한 틱 전에는 `submit()`이 false이고, 호스트도 그 발신자의 명령을 수락하지 않습니다. 호스트 relay의 `attach()`는 정식 권한을 얻은 뒤에만 사용합니다. 게임의 관전 연결은 별도 읽기 전용 송신 경로를 사용합니다.
4. 게임이 준비된 관전자의 활성화 틱을 예약한 뒤 같은 순서로 호스트와 해당 복제본에 `authorizePlayerAt(playerId, tick)`를 적용합니다. 순서가 보장되는 제어 통지로 관련 확정 배치 앞에 도착해야 합니다. `group.players`는 epoch 개시 명단이므로 바뀌지 않습니다. 이후 참가자는 **권한 부여 순서로** 뒤에 붙여 입력의 짧은 번호를 할당합니다. 중간 스냅샷에는 이렇게 부여한 모든 `{ playerId, tick }`를 같은 순서의 `admissions` 배열로 전달합니다. 동일 예약을 반복 적용하는 것은 안전하고 기존 예약의 변경이나 과거 틱에 대한 새 권한은 거절됩니다.
5. 게임은 예약된 틱의 step에서 플레이어 엔티티를 생성하고 조작 화면을 엽니다. 활성화 틱이 이미 확정되기 전에는 그 활성화를 버리는 영역 전환을 시작하지 않습니다. 늦은 관전자 때문에 기존 호스트 seal, 기존 입력, 기존 시뮬레이션을 정지하거나 전체 준비 신호를 기다리지 않습니다.

## 병합·분리·호스트 이전

대상 그룹에 일시 단절된 참가자의 엔티티를 유지할 때 선택적으로 `targets[].readyPlayers`를 지정합니다. 지정하지 않으면 기존처럼 전체 그룹이 준비되어야 합니다. 지정하면 실제 접속 중인 참가자만 준비를 확인하고, 전체 그룹 명단과 월드 소유권은 그대로 유지됩니다. 클라이언트 호스트는 준비 명단에서 뺄 수 없습니다.

하나의 외부 coordinator가 겹치지 않는 전환을 순서대로 관리합니다. 여러 source와 target group을 하나의 경계 tick에서 전환할 수 있습니다. target epoch는 모든 source보다 커야 하며 target마다 필요한 source ID를 명시합니다. NPC·자원·투사체·청크 의존성은 게임이 판단합니다.

1. 상호작용 전 source host와 replica에 `stopAt(tick)`을 적용하고 경계까지 seal/drain합니다. 이미 수락한 미래 명령을 버리는 경계는 거절됩니다. 아직 수락되지 않은 입력은 게임이 새 epoch에서 다시 제출합니다.
2. coordinator는 경계에 도달한 source reporter의 `confirmSource(sourceId, reporterId, tick)`을 수집합니다. 호스트 변경 시 생존 replica를 reporter로 지정할 수 있지만 같은 경계에 도달했다는 보장은 호출자가 확인합니다.
3. 각 target은 `stage(targetId, playerId, sourceStates, compose)`를 호출합니다. source record는 `{ groupId, epoch, tick, state }`입니다. source ID 순으로 compose에 전달합니다. compose는 소스 상태를 수정하지 않고 새 상태를 동기적으로 반환합니다. 지역 추출·ID·청크 소유권·난수·게임 규칙은 게임이 구현합니다. 같은 source의 replica에서 분리하거나 호스트만 바뀌면 로컬 상태를 사용합니다. `requiresSnapshot(targetId)`는 여러 source 또는 새 참가자 여부에 대한 힌트이며 상태 유실 등은 호출자가 판단합니다.
4. 모든 target의 상태와 연결을 준비한 뒤 `ready(targetId, playerId, tick)`을 coordinator에 보냅니다. `commit()`은 모든 source와 target이 준비되었을 때만 성공합니다. 새 host·replica를 동일 tick에서 시작하고 이전 epoch를 폐기합니다.
5. 실패하면 `abort()` 후 유효한 source의 stop 경계를 `resume()`으로 해제합니다. coordinator가 확정한 commit과 abort는 단일 결론이어야 합니다. 지연/이탈자를 포함한 전환은 외부 정책이 새 roster로 다시 계획합니다.

이 코어는 합의 알고리즘, 자동 호스트 선출, 갑작스러운 호스트 유실 복구, 영구 월드 저장, 상태 해시, 지역 탐색, 자동 병합 trigger를 제공하지 않습니다. 모든 유저가 한 지역에 모이면 모든 replica가 그 지역을 시뮬레이션합니다.

## 검증

`npm run build` 후 `node modules/region-sync/tests/region-sync.e2e.mjs`로 독립 이동 → 병합 → 지연된 참가자 → 호스트 변경 → 분리의 고정 시나리오를 실행합니다. 실제 브라우저 P2P, TURN, 모바일, 핀모리 부하는 별도 검증이 필요합니다.

## Player host / Server host 입력 연결

입력 확정 코어는 동일하고 실제 host가 플레이어인지 외부 경량 서버인지만 선택합니다. 외부 서버는 world·step·snapshot을 만들지 않습니다.

```js
import { createRegionInputHost, createRegionInputRelay } from './region-sync.js';
import { createWebSocketTransport } from './transport.js';

const GROUP = { id: 'region', epoch: 0, hostId: 'relay', hostKind: 'server', players: ['a', 'b'] };
const HOST = createRegionInputHost({ group: GROUP, tick: 100, options: { inputDelayTicks: 1 } });
const RELAY = createRegionInputRelay({ host: HOST });

// On the server: each socket already belongs to the given player and region.
RELAY.attach('a', createWebSocketTransport({ socket: socketA }));
RELAY.attach('b', createWebSocketTransport({ socket: socketB }));
// Call from the existing fixed-tick clock. No wait for input or peer ACK.
RELAY.publish(101);
```

```js
import { createRegionInputReplica, createRegionInputClient } from './region-sync.js';

const REPLICA = createRegionInputReplica({
    group: GROUP,
    tick: 100,
    step: ({ tick, commands }) => game.step(tick, commands),
});
const CLIENT = createRegionInputClient({
    replica: REPLICA,
    localPlayerId: 'a',
    transport: createWebSocketTransport({ socket }),
});
CLIENT.submit(0, Uint8Array.of(1));
REPLICA.advance(101);
```

- `hostKind: 'server'`이면 hostId는 실제 players에 들어가지 않습니다. 생략하면 기존 player host입니다. 서버 source의 기본 경계 보고자는 정렬 roster의 첫 플레이어이며 게임이 다른 실제 복제본을 지정할 수 있습니다.
- Player host도 동일한 relay를 사용하고 로컬 입력은 host.submit, publish 반환의 packet은 로컬 replica.receive로 실행합니다. reliable ordered WebRTC app/control carrier 또는 WebSocket을 연결합니다. 기존 rollback의 unordered input channel을 그대로 넘기지 않습니다.
- Relay는 확정 범위를 기존 binary value codec으로 한 번 인코딩하고 각 연결에 전송합니다. 플레이어는 정렬 roster의 index로 인코딩합니다. epoch가 바뀌면 새 링크를 구성합니다. host의 attach는 송신자 ID를 연결에 고정합니다. client.submit의 true는 로컬 송신 수락이지 호스트 실행 ACK가 아닙니다.
- 기본 wire 상한 1 MiB, 구성할 때 전체 batch가 들어갈 용량(1024 + maxPendingCommands × (maxPayloadBytes + 64))을 요구합니다. 작은 RTC app carrier에서는 명령 수/크기와 maxPacketBytes를 함께 줄입니다. 링크가 끊기거나 backpressure로 send가 false면 해당 참가자만 제거하고 failedPlayers와 onPeerError로 알립니다. 다른 참가자와 host는 계속 진행합니다. 링크는 재전송/자동 재입장을 하지 않으며 상태/입력 경계를 복구한 뒤 새 링크를 연결해야 합니다.
- 이 코드는 WebSocket 서버의 listen/upgrade, 그룹 발견, 논리 시계, 병합 스냅샷 경로를 구현하지 않습니다. 실제 입력 중계 endpoint는 앱에서 한 번 연결합니다. 기존 rollback 패킷을 그대로 중계하는 외부 relay는 transport 문서의 star router를 사용합니다.

## 명령 스트림과 적응형 전송

`createRegionCommandDispatcher`는 도착 순으로 **미확정** 요청을 보관합니다. 낮은 부하에서는 즉시, 높은 부하에서는 소비자가 정한 한도(기본 8ms)와 다음 안전 마감 중 먼저 오는 시각에 비웁니다. 연속 부하 창을 보고 모드를 바꾸므로 단일 소켓의 RTT는 입력값이 아닙니다. 이벤트 루프가 지연되면 실제 대기는 설정값보다 길 수 있습니다. `snapshot()`으로 모드·최대 대기·묶인 입력 수를 확인할 수 있습니다.

`dispatch(entries, at)`에서는 소비자가 현재 마감에 따라 가장 이른 실행 틱을 고릅니다. `host.receiveInput(id, packet, earliestTick)`은 지연 정책과 기존 확정 순서를 지키면서 그 틱 이후로 배정합니다. `earliestTick`을 생략하면 기존 경로를 사용합니다. `host.lastPendingTick`은 퇴장 등에서 이미 확정된 마지막 틱을 지나도록 경계를 잡는 데 사용합니다. 큐에 넣는 시점에 이 API를 부르면 안 됩니다.

전송에 참여한 실시간 클라는 `encodeRegionCommands`의 명령과 `encodeRegionCommandSeal`의 마감 프레임을 같은 신뢰·순서 보장 연결에서 받습니다. `createRegionCommandInbox`는 마감 범위와 명령 수를 검증하여 기존 복제본 배치를 만들지만, 마감 전에는 시뮬레이션을 진행하지 않습니다. 초기 진입·복구 저널은 기존 완전 배치를 계속 쓰며, 호환 연결 협상과 전환 기준은 소비자가 결정합니다.

클라이언트 예약 틱을 사용하는 게임은 `createRegionInputRelay({ host, onReservedCommand })`에서 수락한 명령의 `{ tick, order, playerIndex, sequence, payload }`를 받습니다. `order`는 실행 틱 안의 서버 수락 순서이며 콜백이 받는 `payload`는 호스트의 복사본입니다. 기존 예약 영수증은 즉시 보냅니다. 게임은 마감과 별개로 열린 틱의 새 명령만 묶어 전송할 수 있습니다.

`encodeRegionCommands`는 32비트 범위를 넘는 안전 정수 `sequence`가 있는 묶음에도 실행 순서를 보존합니다. `createRegionCommandInbox`가 두 명령 형식을 읽습니다. `relay.publish(toTick, { broadcast: false })`는 확정 배치와 저널용 바이트를 만들고 전송은 게임에 맡깁니다. 명령 스트림을 충분히 받은 참가자에게는 같은 확정 배치의 `fromTick`, `toTick`, `commands.length`로 만든 마감 프레임을, 아직 스트림을 받지 않은 참가자에게는 완전 배치를 보낼 수 있습니다.

별도 스레드가 복사한 프레임은 `inbox.receiveCommands(bytes, accept)`로 읽을 수 있습니다. 현재 epoch의 명령 프레임에서 아직 마감되지 않은 행과 각 행의 `order`를 동기 콜백에 전달합니다. 복사본은 예측에 사용합니다. 원본 메시지와 마감 프레임은 같은 신뢰·순서 보장 연결의 `inbox.receive(bytes)`로 전달해 확정 수신 버퍼와 틱 경계를 관리합니다.

## 보간 유무에 따른 멀티 틱 설정

호스트가 명령을 확정하는 시계, 클라가 확정 틱을 실행하는 시계, 화면이 자세를 그리는 시계는 독립적입니다. 같은 `replica.advanceFrame(frameTimeMs)` 호출을 사용하고 복제본의 `playout` 설정만 바꿉니다.

| 게임의 표시 방식                 | `createRegionInputReplica({ playout })`                                                      | 화면                                                                                                                        |
| -------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 핀모리처럼 보간 사용             | `{ mode: 'immediate', maxSteps: 4 }` 예시. 확정 범위를 프레임당 최대 4틱 실행                | `PresentationRuntime({ stepMs, delayMs: stepMs, clock: 'bounded' })`. 적응형 표시 여유가 필요하면 `adaptiveMaxDelayMs` 선택 |
| 보간 없이 상태를 단계적으로 표시 | `{ mode: 'buffered', tickMs: 100, reserveTicks: 1 }`. 10 TPS에서 확정 틱 한 개를 여유로 남김 | 마지막으로 실행한 상태를 그대로 그림                                                                                        |

```js
const REPLICA = createRegionInputReplica({
    group,
    tick: startTick,
    step: ({ tick, commands }) => game.step(tick, commands),
    playout: { mode: 'buffered', tickMs: 100, reserveTicks: 1 },
});

// 수신 콜백에서는 기존 transport/client가 확정본을 보관합니다.
// 게임의 기존 프레임 루프에서 양쪽 모드 모두 같은 메서드를 호출합니다.
function frame(frameTimeMs) {
    REPLICA.advanceFrame(frameTimeMs);
    game.draw();
}
```

- `immediate`는 기본값입니다. `maxSteps`는 프레임당 실행 상한이며, 기본은 8과 복제본의 최대 보관 틱 중 작은 값입니다. 기존 `advance(targetTick, maxSteps)` 호출에는 이 설정이 적용되지 않습니다.
- `buffered`는 이번에 실행할 한 틱과 `reserveTicks`만큼의 여유 틱을 확보한 뒤 시작합니다. 이후 `tickMs`마다 최대 한 틱을 실행하고, 실행 시점에 확정본이 없으면 재충전합니다. 긴 프레임 중단 뒤에도 오래된 실행 시각을 한꺼번에 따라잡지 않습니다. 확정된 전환 경계에 도달할 때는 여유 틱이 부족해도 끝까지 진행합니다.
- 무보간에서 반복적인 확정 틱 고갈에 대응하려면 `playout: { mode: 'buffered', tickMs: 1000 / 30, reserveTicks: 1, maxReserveTicks: 3 }`처럼 상한을 추가합니다. 한 번의 공백은 예약량을 바꾸지 않으며, 반복 고갈 때 재충전 예약량을 한 틱씩 늘리고 안정되면 낮춥니다. 정상 실행 주기와 호스트 TPS는 바뀌지 않습니다. `replica.playoutStatus`의 `needsTickAtMs`는 같은 로컬 시계라 표시 HUD와 연결할 수 있고, 아직 실행하지 않았거나 재충전용 데이터는 있지만 재개 준비가 안 되면 `null`입니다.
- 프레임 시각은 rAF나 게임 루프의 단조 시간(ms)을 넘깁니다. 외부 스케줄러를 새로 둘 필요는 없습니다. 탭 복귀 같은 명시적 일시정지 뒤부터 새로 충전하고 싶다면 `replica.resetPlayout()`을 한 번 호출합니다. 이미 확정·실행한 틱은 변경하지 않습니다. 스냅샷으로 복제본을 교체하면 새 재생 시계가 시작됩니다.
- `options.inputDelayTicks`는 호스트의 **명령 예약**만 미룹니다(기본 2). 가장 이른 열린 틱을 쓰려면 0으로 설정합니다. 두 `playout` 모드에 공통이며 호스트의 발행 시각을 미리 당기지 않습니다.
- `delayMs`와 `adaptiveMaxDelayMs`는 **화면** 전용입니다. `delayMs: 0`도 보간 끄기가 아니라 지연 버퍼 없는 retarget입니다. 보간이 필요 없으면 [이 모듈](../interpolation/README.md)을 사용하지 않습니다.

10 TPS에서는 `reserveTicks: 1`부터 시작해 실제 **확정본 도착 간격**으로 조절합니다. 여유를 한 틱 늘리면 안정 구간의 입력 표시는 약 100ms 늦어질 수 있습니다. 여유보다 큰 수신 공백은 가릴 수 없고, 보간 없이 위치가 바뀌는 횟수는 60 FPS로 그려도 초당 최대 10회입니다.

## 재접속·관전의 적용 진행률

스냅샷을 복원하고 다시 실행할 확정 범위를 얻은 뒤 시작 틱과 최초 확정 목표 틱을 고정합니다. 적용할 때마다 다음 실행 틱만 바꿉니다.

```js
import { getRegionCatchUpProgress } from './region-sync.js';

const progress = getRegionCatchUpProgress({
    startTick: checkpointTick,
    appliedTick: replica.tick,
    targetTick: firstSealedTarget,
});
```

결과는 `{ completedTicks, totalTicks, fraction }`입니다. 아직 목표를 모르거나 적용할 범위가 없으면 `null`입니다. 새 배치가 와도 목표를 옮겨 이미 보여 준 진행을 되돌리지 않습니다. 스냅샷 수신·복호화 시간이나 전체 복귀 시간을 추정하지 않으며, 100%는 이 확정 범위를 적용했다는 뜻일 뿐 플레이 재개 판단은 게임이 합니다.

## 디싱크 감지와 체크포인트 조율

서버가 시뮬레이션하지 않으므로 상태가 갈라져도 스스로 드러나지 않습니다. 복제본이 확정 틱 상태 해시를 주기 보고하면 `createDesyncVote`가 다수 해시를 확정하고 소수 목록을 돌려줍니다. 동률이면 늦게 보고한 쪽이 소수입니다. 소수 재동기화는 게임이 체크포인트 복구로 수행합니다.

늦은 입장·재접속은 `createCheckpointCatchUp`이 도너 선정, 저널 테일이 닿는 틱인지 검증, 활성화 틱(head + leadTicks) 결정을 맡고 전송은 콜백으로 위임합니다. 좌석·종료 같은 채널 정책은 게임이 소유합니다.

## 스타형 호스트 강제 종료 복구 검증 후보

- 일반 스타형 코드의 틱 마감, 입력 예약, 월드 시뮬레이션을 바꾸지 않습니다. 참가자는 로컬 입력을 즉시 예측하고, 호스트는 기존 `RegionInputHost`를 사용합니다. 화면·보상에서 되돌릴 수 없는 확정 결과는 권위 저널이 저장한 연속 범위에서만 반영합니다.
- `selectRegionHostCandidates`는 유효한 실제 피어 경로의 RTT·지터와 전체 참가자 도달 여부로 호스트/예비를 추천합니다. 선택 함수는 현재 권위나 소켓을 바꾸지 않습니다. Worker까지의 RTT만으로 순위를 매기지 않습니다.
- `createCloudflareRegionHostAuthority(storage, options)`를 경기 한 방을 소유하는 Durable Object 안에서 구성합니다. 저장 트랜잭션이 권위 epoch·만료 시간·다음 실행 틱과 입력 저널을 함께 갱신합니다. 호출할 때 사용하는 발신자는 검증된 방 입장 세션에서 가져와야 하며, 브라우저 메시지의 ID·epoch·준비 플래그로 권위를 부여하면 안 됩니다. 예비는 방 제어부에서 정확한 참가자 ID와 실제 경로 준비를 확인한 경우에만 승격합니다.
- 승계는 권위가 만료됐거나 방 소유 서버가 인증된 호스트 소켓 종료를 확인했을 때 진행합니다. 피어의 보고나 응답 지연은 소켓 종료 증거가 아닙니다. 예비 연결이 준비되지 않으면 정해진 대기 이후 같은 Worker가 인풋 확정을 이어받습니다. `createRecoverableRegionInputHost`가 새 권위의 다음 틱과 확정 입력 번호를 이어받습니다. 직전 epoch가 나중에 보낸 틱과 이미 확정한 입력의 재전송을 거절합니다. Worker는 게임 상태를 실행하지 않습니다.
- 커밋 ACK 지연을 호스트 중단으로 오인하지 않도록 방 제어부는 인증된 현재 호스트 시뮬레이션의 독립 신호를 `renewLiveness`에 전달할 수 있습니다. 신호는 확정 틱을 움직이지 않으며, 일반 커밋으로 임대가 충분한 때에는 저장하지 않습니다. `progressTimeoutMs`로 마지막 실제 커밋 이후 연장을 제한해야 합니다(기본은 비활성). 연결 종료를 확인한 승계 경로와 신호가 끊긴 경우의 만료는 그대로입니다.
- `createRecoverableRegionInputReplica`는 인증된 Worker 경로의 저널만 읽습니다. 틱이 빠지면 더 나아가지 않으며 이미 애니메이션 중이던 월드를 새로 만들지 않습니다. Worker 연결이 끊기면 기존 확정 상태를 보존하고 복구를 기다립니다. 확정 ACK는 별도의 네트워크 비용이므로, 사용자 입력 반응과 확정 노출 지연을 따로 측정합니다.
- 진행 경계: 현 후보는 고정 참가자 경로의 권위·이어 실행 코어입니다. 제품 방 입장/탈퇴 권한 부여, 예비 채널 연결·유지, Worker 연결 복구 화면, 검증된 체크포인트의 생산·배포, 실제 Cloudflare 연결은 별도 연결 후 검수해야 합니다. 일부 유저만 Worker 경유 및 Worker에서 P2P 자동 복귀는 이번 범위가 아닙니다.

검수 기준은 기존 정상 플레이와 구분합니다. 5인 정상망 / Worker RTT 200ms+지터에서 사례별 50회, 예비 승계 p95 ≤ 1초, Worker 폴백 p95 ≤ 2초를 목표로 합니다. 측정 범위는 마지막 정상 확정 틱 적용부터 새 권위의 첫 확정 틱 적용까지입니다. 방 ID 불변, 틱 누락·중복 0건, 확정 보상·입퇴장 유실 0건, 동일 틱 상태 해시가 필수입니다. 30명은 같은 정합성 조건과 호스트 CPU·업로드·밀린 틱을 분리 기록합니다. 시뮬레이션 시계와 실제 브라우저/공개 인터넷은 서로 다른 근거입니다.

`node modules/region-sync/tests/host-failover.e2e.mjs`는 가상 시계와 주입한 트랜잭션 저장소로 5인 예비 승계, 5인 동시 종료, 승격 직후 예비의 재종료, 30인 저널 연속성을 검증합니다. 실제 WebRTC 시간이나 Cloudflare 성능 측정이 아닙니다.

확정 체크포인트는 게임 쪽 도너 및 상태 해시 검증을 통과한 경우에만 Worker 제어부에서 `installCheckpoint(epoch, tick, bytes)`로 등록합니다. 수락한 틱은 이미 확정한 배치 경계여야 합니다. `pruneBatches(epoch, writerConfirmedTick, limit)`는 그 체크포인트와 현 권위가 ACK 받은 경계 중 작은 값까지만 제한된 수의 완전한 배치를 지웁니다. 뒤처진 클라이언트는 `readCatchUp(tick)`로 `checkpoint-required`를 확인해 게임 상태를 로드한 뒤 정확한 경계부터 다시 읽습니다. 삭제된 구간을 빈 틱처럼 건너뛰지 않습니다.

별도 복구 벤치마크는 `node modules/region-sync/tests/host-failover.browser.mjs --benchmark`입니다. 검증 과정에서 두 조건·두 장애 유형을 각각 50회 실행하고, 통상 CI에는 성능 반복을 추가하지 않습니다. 같은 머신의 여러 Chromium 탭과 지연을 주입한 Worker RPC 시험이며, 공개 Worker 및 여러 실제 회선 검수와 구분합니다.

서버 쪽 `createRegionFailoverRoom`은 기존 1× 틱 마감 시계에서 `sealDue(due)`로 서버 릴레이를 진행합니다. 제어부의 `reconcile()`는 아직 유효한 호스트를 추천 점수로 끊지 않고 예비 연결 대상만 업데이트하며, 권위 만료 또는 신뢰 가능한 `isDisconnected`의 소켓 종료 확인 뒤 실제 준비를 확인해 승격합니다. `createCloudflareRegionAuthorityRpc`에는 기존 방 입장의 검증된 사용자·방 ID 확인 함수(`admit`)를 주입합니다. 요청 본문의 발신자 ID를 사용하지 않으며, 브라우저 RPC에는 권위 변경 또는 체크포인트 쓰기 명령이 없습니다. 서버 폴백일 때만 이 RPC에서 인증된 참가자 입력을 방 런타임으로 넘길 수 있습니다.

확정 적용에 Worker 왕복 조회를 강제하지 않습니다. Durable Object가 배치를 커밋하면 인증된 방 스트림으로 `publishCommitted(record)`를 보낼 수 있습니다. 브라우저는 인증된 스트림의 레코드만 `receiveCommitted(record)`로 넣습니다. 먼저 도착한 뒤쪽 배치는 적용하지 않고 `gap`을 돌려주며, 잘못된 범위는 실패로 표시합니다. 같은 범위를 푸시와 조회가 동시에 전달하더라도 한 번만 실행합니다. 피어 채널의 선행 입력에는 이 API를 쓰지 않습니다.

`node modules/region-sync/tests/host-failover.browser.mjs --workerd`는 고정 Chromium 5탭 검증에 로컬 Workerd SQLite와 실제 권위 RPC를 사용합니다. 공개 Cloudflare의 실제 연결·자원이나 여러 회선 시험은 아닙니다.
