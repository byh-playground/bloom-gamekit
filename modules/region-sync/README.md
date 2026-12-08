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

## 일시 단절 복구

`RegionInputContinuityError`는 유실, 경계 또는 버퍼 제한으로 해당 입력 스트림을 이어갈 수 없음을 나타냅니다. 성공적으로 합류한 세션에서 소비자가 새 연결과 신뢰할 수 있는 체크포인트를 준비할 수 있을 때만 `createSingleRegionRecovery({ timeoutMs, onTimeout })`의 `begin()`을 호출합니다. 성공하거나 종료할 때 `finish()`를 호출해 타이머를 해제합니다. `finish()` 뒤에도 자동 복구 기회는 다시 생기지 않습니다. 정상적인 따라잡기는 기존 replica로 계속하며, 체크포인트·세션 유지와 전송 정책은 게임 서버가 소유합니다.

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
