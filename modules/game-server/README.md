# game-server

**대표 사례:** [bloom-pickaxe `server/room-core.js`](https://github.com/byh-playground/bloom-pickaxe/blob/main/server/room-core.js) (2026-12-19 main 확인)

## 언제 쓰나

- 서버가 채널 안의 월드 하나를 확정하고 여러 참가자의 입력을 고정 틱에 적용할 때 씁니다. 곡갱이.io의 Node 서버와 Cloudflare Durable Object가 채널마다 같은 세션을 사용합니다.

## 쓰는 모양

```js
// bloom-pickaxe/server/room-core.js 서버 어댑터의 입력과 스냅샷 흐름 (줄임)
import { createAuthoritativeSession } from './vendor/game-server.js';

const SESSION = createAuthoritativeSession({
    world,
    createInput: () => ({ x: 0, y: 0, attack: false }),
    mergeInput(current, packet) {
        current.x = packet.x;
        current.y = packet.y;
        current.attack ||= packet.attack;
    },
    resetInput(current) {
        Object.assign(current, { x: 0, y: 0, attack: false });
    },
    consumeInput(current) {
        current.attack = false;
    },
});

SESSION.join(playerId, nowMs);
// receive 전에 게임의 패킷 형식과 이동축을 검증합니다.
SESSION.receive(playerId, packet.seq, packet, nowMs);
SESSION.step(nowMs);
const FRAME = SESSION.snapshot(playerId);
// FRAME.snapshot과 FRAME.ackSeq로 게임이 기존 송신 패킷을 작성합니다.
```

## 쓰지 말아야 할 때

- WebRTC 연결과 피어 방 배정에는 [transport](../transport/README.md)를, 입력 예측·롤백에는 [rollback](../rollback/README.md)을 사용합니다.
- WebSocket의 메시지 해석과 송신, 스냅샷 델타 및 게임별 참가 판정은 어댑터나 게임이 맡습니다. 채널 배정과 자리 예약이 필요할 때는 아래 공통 API를 씁니다.

## 계약

- 공개 모듈은 외부 런타임 import가 없는 `dist/game-server.js`입니다. ID 생성과 용량 제한은 어댑터가 소유합니다. `size`는 현재 참가자 수입니다.
- `join(id, nowMs)`은 월드에 참가자를 등록하고 독립 입력을 생성합니다. 중복 참가나 종료 후 참가는 `false`입니다. `leave(id)`는 월드와 입력을 정리하며, 등록되지 않은 ID면 `false`입니다. 재입장은 새 입력 스트림을 시작합니다.
- `receive(id, seq, packet, nowMs)`는 등록된 참가자의 이전 순번보다 큰 안전 정수만 적용하고 성공 여부를 돌려줍니다. `lastReceivedAt(id)`는 참가 또는 마지막 수락 시각입니다. 알 수 없는 ID는 `undefined`입니다.
- `step(nowMs)` 한 번이 월드 틱 한 번입니다. 참가자가 없으면 틱을 실행하지 않습니다. 마지막 수락 후 `inputTimeoutMs`(기본 500 ms)를 **초과**한 입력을 틱 전에 초기화합니다. 월드 틱이 돌아온 뒤 ACK를 갱신하고 입력 에지를 소비합니다. 입력 정책이 정의하는 초기화·소비는 게임마다 다를 수 있습니다.
- `snapshot(id)`은 `{ snapshot, ackSeq }`를 반환합니다. 최초 ACK는 `-1`입니다. 참가자가 없거나 월드가 스냅샷을 만들지 못한 경우 `null`입니다. 발송 성공 여부는 세션의 ACK를 변경하지 않습니다.
- `dispose()`는 전체 세션과 월드를 한 번만 정리합니다. 참가자별 연결 객체는 어댑터가 정리합니다.
- 어댑터는 같은 시계의 밀리초 값을 넘깁니다. 월드와 입력 콜백은 동기적으로 실행합니다. `createInput`은 참가자별 새 상태를 만들고, 나머지 입력 콜백은 받은 입력을 제자리에서 수정합니다. 월드는 틱 중 입력 맵을 읽기만 합니다. 콜백에서 세션을 재진입하거나 입력 맵과 입력 객체를 틱 밖에 저장하지 않습니다. 예외는 호출자에 전달됩니다.

배포본의 고정 시나리오는 `npm run build` 후 `node modules/game-server/tests/session.e2e.mjs`로 재현합니다.

## 교체 가능한 입력 릴레이 런타임

`createRelayRuntime({ createCore, tickMs, onError })`는 상태·소켓 형식을 소유하지 않습니다. 주입하는 core는 `connect(socket)`, `pulse(due?)`, `close()`, `size`를 구현합니다. 런타임은 참가가 있을 때만 틱 타이머를 유지하고, 실패한 core를 정리한 뒤 다음 요청에서 생성합니다. 게임 초기화·입장·규칙과 저장은 core에 남깁니다.

- 기본 타이머는 `pulse()`를 호출합니다. `schedule(callback, tickMs)`와 `cancel(timer)`를 주입하면 타이머가 한 콜백에 전달한 양의 안전 정수 `due`를 `pulse(due)` 한 번으로 전달합니다. [simloop의 deadline scheduler](../simloop/README.md)와 연결할 때는 정규 마감으로 전달된 `due`만 넘깁니다. 타이머의 마감 처리나 게임의 배치 규칙은 각각 스케줄러와 core가 결정합니다.

- Node의 HTTP/WebSocket 서버, 자체 서버, 다른 런타임은 같은 core와 런타임을 사용할 수 있습니다. 플랫폼을 추가할 때 이 모듈에 분기나 의존성을 넣지 않습니다.
- Cloudflare 배포에서만 별도 번들 `game-server-cloudflare.js`의 `createCloudflareRelayAdapter`를 가져옵니다. DurableObject 기본 클래스, 스토리지 바인딩 이름, 방 선택 함수, core 팩터리, 공개 상태 `readHealth(core, env)`를 주입합니다. `schedule`과 `cancel`도 방의 런타임에 전달할 수 있습니다. 반환된 `worker`와 `Room`을 앱 엔트리포인트에서 내보냅니다.
- Wrangler의 Worker 이름·export 클래스·바인딩·마이그레이션은 앱이 유지합니다. 예: `export class MyRoom extends ADAPTER.Room {}`, `export default ADAPTER.worker`와 `class_name = "MyRoom"`. 배치 힌트는 `selectRoom`의 선택값이며 기존 인스턴스를 옮기지 않습니다.
- Cloudflare 어댑터는 기본 `GET /health`(공개 CORS, 캐시 금지)와 `GET /multiplayer`(WebSocket 업그레이드)를 연결합니다. 상태가 준비되지 않았으면 신규 업그레이드도 거절합니다. 상태 규격은 [transport의 멀티 서버 가용성](../transport/README.md#멀티-서버-가용성)을 따릅니다. Cloudflare SDK/브라우저에 대한 의존성은 공통 번들에 들어가지 않습니다.

### 스타형 롤백 기본 시계

스타형 입력 중계 서버는 게임의 시뮬레이션 속도만 `createStarRelayClock({ tickRate })`에 넘깁니다. 기본 마감은 전투 틱당 한 번(1×), 수락한 입력의 선행 중계는 두 번(2×)입니다. 30 TPS에서는 마감 30Hz·중계 60Hz, 20 TPS에서는 마감 20Hz·중계 40Hz입니다. 입력 예약 응답, 렌더, 게임 시뮬레이션 속도는 이 시계가 결정하지 않습니다. 예외로 `inputRelayHz`를 지정할 때는 `tickRate`의 정수 배수만 허용합니다.

```js
import { createRelayRuntime, createStarRelayClock } from './vendor/game-server.js';

const CLOCK = createStarRelayClock({ tickRate: gameSettings.tickRate });
const RUNTIME = createRelayRuntime({ ...CLOCK, createCore: createRoom });
function createRoom() {
    const room = openGameRoom();
    room.pulse = CLOCK.createPulse({
        forwardInputs: () => room.flushAcceptedCommands(),
        sealTick: () => room.publishSeal(room.nextTick + 1),
    });
    return room;
}
```

`createPulse`는 방마다 만들고 새 라운드를 열 때 다시 생성합니다. 입력이 없으면 선행 전송은 생략해도 되지만 빈 틱의 마감은 발행합니다. 타이머가 늦으면 큐를 먼저 한 번 비우고, 처리 범위 안의 마감을 한 틱씩 순서대로 실행합니다. 큰 타이머 공백의 백로그 처리는 기존 deadline scheduler 제한을 따릅니다. Node와 Cloudflare 어댑터 모두 시계의 `tickMs`, `schedule`, `cancel`을 그대로 받습니다. 일반 `createRelayRuntime({ tickMs })`의 동작은 바뀌지 않습니다.

## Cloudflare Workers CI/CD

[적용 순서와 설정](./ci/README.md) · [게임에 복사할 GitHub Actions 파일](./ci/worker-pages.yml) · [신규 방 서버용 Wrangler 예제](./ci/wrangler.example.toml)

Cloudflare 계정 ID와 API 토큰은 [조직 Actions Secrets](./ci/README.md#조직에서-한-번만-설정할-인증)에 한 번 등록합니다. 각 게임은 공통 워크플로를 연결하고 게임의 공개 서버 주소와 호환 기준을 전달합니다.

PR에서는 자격증명 없이 Worker 번들을 검사합니다. main에서는 Worker를 배포하거나 재사용하고 공개 가용성, 프로토콜, 게임 버전을 확인한 뒤 Pages를 게시합니다. 게임별 WebSocket 입장 검사는 `smoke_script`로 연결합니다. 서버 전용 게임과 기존 Pages 파이프라인은 예제에서 `relay` 작업만 가져올 수 있습니다.

## 채널 배정과 서버 인스턴스 분리

채널마다 독립된 서버 런타임을 만들되, 실행 인스턴스 하나가 여러 채널을 호스팅할 수 있습니다. 한 채널의 공간 영역 분리/병합에는 쓰지 않습니다. 핀모리에서 채널당 정원 8명은 게임 설정이며 인스턴스당 채널 수·전체 채널 상한과 별개입니다.

```js
import { createChannelDirectory, createMemoryChannelInstance, createRelayRuntime } from './vendor/game-server.js';

const node = createMemoryChannelInstance({
    id: 'node-a',
    maxChannels: 2,
    seatOptions: { capacity: 8, reservationMs: 12_000, reconnectMs: 30_000 },
    createChannel: (id) => createRelayRuntime({ tickMs: 100, createCore: () => createPinmoriRelay({ channelId: id }) }),
});
const directory = createChannelDirectory({
    instances: [node],
    maxChannels: 2,
    mode: 'auto',
});
await directory.ready;
const entry = await directory.assign(); // assigned, full, unavailable
// 서버에서 entry.route와 ticket을 연결 요청에 전달. 클라이언트가 주소를 고르지 않습니다.
```

- 기존 채널을 먼저 채웁니다. 새 채널 배치에만 `selectInstance(candidates)`가 사용됩니다. 기본은 등록 순서의 첫 여유 인스턴스입니다. `registerInstance(port)`로 서비스 중 서버를 추가하고, `setAccepting(id, false)`로 해당 서버의 신규 입장과 배치를 막을 수 있습니다. 기존 연결·재접속과 채널 위치는 유지합니다. 고정 운영 채널은 `placements`로 지정합니다. `mode: 'single'`은 전체 생성 상한을 1로 제한합니다. 기존 릴레이 API는 변경하지 않습니다.
- 좌석이 만료되어 새로 참가할 때 `directory.assign({ previousChannelId })`를 쓰면 다른 채널부터 시도합니다. 이전 채널은 호스트가 초기화된 전장을 확인한 뒤 `reserveIfReset(channelId)`으로 좌석을 예약할 수 있을 때 재사용합니다. 이 포트가 없거나 호스트가 신규 입장을 멈춘 경우 이전 채널을 건너뜁니다. 기존 열린 채널을 재사용할 수 없고 배치 한도에 여유가 있으면 새 채널을 엽니다.
- `reserveIfReset(channelId)`은 이전 전장이 초기화됐는지 확인하고 좌석을 잡는 일을 한 작업으로 처리합니다. 원격 인스턴스도 같은 호스트 RPC에서 이 조건과 좌석 예약에 성공한 경우에만 예약을 반환합니다. 좌석 수나 연결 수만으로 전장의 초기화를 판단하지 않습니다.
- 채널의 `createChannelSeats`가 자리의 유일한 권위입니다. 예약, 연결됨, 복구 유예를 같은 정원에 셉니다. 연결 시 `claim(ticket)`을 한 번만 성공시킨 뒤 소켓을 엽니다. 업그레이드 실패/거절 시 예약은 `cancel`, 연결 세대가 생긴 뒤 실패했으면 `disconnect(..., { hold: false })`로 반납합니다. 만료된 예약은 다음 자리 조회에서 제거됩니다.
- 연결이 끊기면 현재 연결 세대로 `disconnect`를 호출합니다. 재접속은 신규 배정을 거치지 않고 기존 `directory.route(channelId)`의 채널에서 `tryResume(ticket)`으로 복구합니다. `resumed`는 좌석과 새 연결 세대를 획득한 결과이며 게임의 동기화 완료는 이후에 판단합니다. `already-connected`는 이전 연결이 자리를 쓰고 있음을 뜻하므로 자리를 건드리지 않고 재시도를 안내합니다. `invalid-session`은 무효·만료된 티켓 또는 복구 유예 상태가 아닌 예약을 뜻합니다. 기존 `resume(ticket)`은 성공한 연결 세대나 `null`을 그대로 반환합니다. 릴레이 응답은 [transport의 채널 종료 코드](../transport/README.md#서버-채널-입장과-재연결)를 사용합니다. 이전 소켓의 늦은 종료는 새 연결을 해제하지 못합니다. 고의 퇴장에는 `hold: false`를 사용합니다. 티켓은 소유자가 자리를 사용할 수 있는 비밀값이며 로그나 공개 상태에 넣지 않습니다.
- 분산 배포는 `ChannelInstancePort`의 `open/reserve/retire`를 내부 RPC로 연결합니다. 한 풀에는 **배정을 직렬화하는 작성자 하나**를 둡니다(예: 리전·모드별 Cloudflare 배정 DO). 인스턴스 포트에는 응답 시간 제한을 둡니다. 응답이 모호한 생성은 idempotent하게 복구 가능한 포트로 구현하고, 프로세스 재시작 후 매핑을 유지해야 한다면 어댑터가 배치 정보를 저장·복원합니다. 공개 HTTP 인증, 티켓 전달, Cloudflare 바인딩은 이 모듈이 열지 않습니다. 진행 중인 채널을 이동시키지 않습니다.
- 호스트는 빈 채널의 게임 틱을 기존 `createRelayRuntime`으로 멈추고, 인스턴스 슬롯까지 반납하려면 `directory.retire(channelId)`를 호출합니다. 예약이나 복구 유예가 남은 채널은 삭제하지 않습니다.

고정 입장 시나리오: `npm run build && node modules/game-server/tests/channels.e2e.mjs`. 상시 CI 워크플로에는 추가하지 않습니다.

### 같은 채널에 파티 좌석 예약

- 서버가 확인한 파티 인원으로 `await directory.assign({ partySize: 2 })`를 호출합니다. 크기는 2 이상의 안전한 정수입니다. 성공은 `{ status: 'assigned', route, tickets, expiresAt }`, 실패는 `full` 또는 `unavailable`입니다. 이전 채널을 지정했다면 해당 채널을 건너뜁니다. 파티 요청은 개인 예약 API를 호출하지 않습니다.
- 인스턴스의 `reserveParty(channelId, size)`는 해당 채널에서 게임별 입장 조건을 확인하고 `seats.reserveParty(size)`를 한 번 호출합니다. 정원이 부족하면 자리 변경 없이 `null`을 반환합니다. 성공하면 티켓마다 좌석 하나를 예약하며 전부 같은 만료 시각을 가집니다. `createMemoryChannelInstance`는 이 포트를 기본 제공합니다.
- 서버는 각 참가자에게 본인 티켓만 전달합니다. `claim(ticket)`은 개인별로 한 번만 성공합니다. 일괄 예약과 실제 연결은 별개입니다. 취소 시 채널 소유자가 `seats.cancelParty(tickets)`로 아직 예약 중인 자리만 반환합니다. 반환값은 해제한 자리 수입니다. 이미 연결한 참가자의 퇴장과 파티 준비 완료 시점은 게임이 처리합니다. RPC 응답 손실로 회수하지 못한 예약은 `reservationMs`에 따라 만료됩니다.

## Mesh 좌석 확인과 WebRTC 신호 전달

방마다 `createMeshIdentity({ roomId, authority, authSeat, socketForSeat, send, signalType })`를 하나 만듭니다. 서버가 인증한 제어 소켓을 기준으로 신호의 발신자를 결정합니다. `authority()`는 현재 확정 권한을 가진 `{ roomId, epoch, socket }` 또는 권한이 없으면 `null`을 반환합니다. `authSeat(socket)`과 `socketForSeat(controlSeat)`는 현재 연결을 양방향으로 조회하며 미등록 값은 `undefined`를 반환합니다.

- `bind(ownerSocket, { roomId, epoch, binding })`은 현재 호스트가 보낸 `{ controlSeat, playerId, index, connection, activeAt }`을 등록합니다. 같은 방 세대에서는 좌석별 플레이어와 인덱스(0~255)가 고정되며 재접속 시 연결 번호를 올립니다. 방 세대는 1부터 증가하고 세대 변경 시 기존 등록을 비웁니다.
- `signal(socket, { roomId, epoch, to, fromConnection, toConnection, message })`은 양쪽의 활성 좌석과 연결 번호를 확인한 뒤 `send(targetSocket, packet)`의 결과를 반환합니다. 거절하면 `false`입니다. 발신 좌석은 `packet.from`에, `signalType`(기본 `mesh-signal`)은 `packet.type`에 넣습니다. 낮은 인덱스가 offer를 보내며 높은 쪽은 answer로 응답합니다. ice와 bye는 양방향입니다.
- `unbind(socket, connection)`은 소켓 등록을 제거하기 전에 호출합니다. 같은 세대에서 인덱스와 연결 번호는 보존하고 `snapshot()`은 활성 좌석만 인덱스순으로 반환합니다.

## 다인 초대 코드 배정

사람을 모아 한 번에 시작하고 싶을 때 사용합니다. 이미 진행 중인 전장에 참가하려면 채널 배정을 사용하세요. 서버는 같은 게임 코드·모드·버전을 요청한 사람에게 같은 네 자리 초대 코드와 고유한 네임스페이스만 전달합니다. WebRTC 연결 신호와 게임 입력은 매칭 소켓에 보내지 않습니다.

```js
import { createGroupMatchmaker } from './game-server.js';

const pool = createGroupMatchmaker({
    profiles: [
        { gameCode: 'example', mode: 'default', capacity: 4, minHumans: 1, allowBotFill: true, countdownMs: 5000 },
    ],
});
pool.connect(socket); // 인증된 사용자가 있으면 두 번째 인자로 { playerId }를 전달합니다.
```

- 정원(`capacity`)은 2~8명입니다. 정원이 차면 자동 배정합니다. 빈자리 충원은 기본으로 꺼져 있고 최소 인원(`minHumans`)의 기본값은 정원입니다. 허용하면 최소 인원 이상일 때 가장 먼저 기다린 사람만 충원을 요청할 수 있습니다. 명단이 바뀌면 이전 대기표로 충원할 수 없습니다. 혼자 충원하면 클라이언트는 초대 없이 로컬로 시작합니다.
- [클라이언트](../transport/README.md)의 `findGroupRoom`은 먼저 들어온 사람에게 host, 나머지에게 join 역할을 전달합니다. 전원이 초대를 확인하면 매칭 소켓을 닫습니다. 그 전에 누가 떠나면 남은 사람은 원래 대기 순서로 돌아갑니다. `countdownMs`는 연결 후 참가 기기에서 사용할 안내 시간입니다. 봇 수는 정원에서 사람 수를 뺀 값입니다. 봇의 행동과 게임 규칙은 게임이 정합니다.
- 기본 한도는 동시 연결 256개, 접속 후 요청 5초, 대기 90초, 초대 수락 5초입니다. `maxConnections`, `joinMs`, `waitMs`, `acceptMs`로 조절합니다. `status({gameCode, mode, version})`는 대기 중인 사람만 세어 `{waiting, count, capacity}`를 반환합니다. 등록하지 않은 조합은 null입니다.
- Cloudflare에서는 `createCloudflareGroupMatchmakingAdapter({durableObjectBase, binding, origins, profiles})`의 `GroupMatchmakingPool`을 별도 Durable Object에 바인딩합니다. 기본 웹소켓은 `/matchmaking/group`, 상태 조회는 `/matchmaking/group/status`입니다. 같은 대기열을 항상 같은 객체로 보냅니다. 기존 1:1 바인딩과 경로는 유지합니다.

## 여러 게임의 공용 1:1 매칭 서버

`createOneToOneMatchmaker({ games: ['numori', 'foot-volleyball'] })`가 웹소켓 대기열과 기존 초대방 배정만 맡습니다. **게임 코드 + 호환 버전 + 모드**가 완전히 같은 대기열에서 먼저 들어온 두 명을 짝짓습니다. 클라이언트는 [transport의 `connectOneToOneMatch`](../transport/README.md#공용-11-매칭-연결)를 사용합니다.

- 게임 코드는 서버에서 허용한 공개 식별자입니다. 인증 수단이나 초대 코드는 아닙니다. 같은 게임의 서로 호환되지 않는 빌드에는 다른 `version`을 넣습니다. 기본은 선착순이며, 등급·지역·점수·전적은 저장하지 않습니다.
- 대기 취소·소켓 종료·대기 시간 만료 시 대기표를 제거합니다. 매칭되면 두 명에게 같은 4자리 초대 코드와 경기 전용 네임스페이스, 서로 반대인 host/join 역할을 줍니다. 둘 다 인계를 확인하면 매칭 소켓을 닫습니다. 그 뒤 기존 초대방이 SDP/ICE·WebRTC·재접속을 담당하며, 매칭 서버에는 이 데이터가 오지 않습니다.
- 기본 한도: 동시 소켓 256, 연결 후 참가 요청 5초, 대기 90초, 양쪽 인계 확인 5초. 서버 옵션으로 조정합니다. 입장 프로토콜에는 프레임·소켓당 메시지 수 제한이 있습니다. 공개 운영에서는 호스트에서 TLS·정확한 Origin 허용 목록·접속률 제한을 설정하고, 계정이 있는 게임은 신뢰할 수 있는 인증 결과를 `connect(socket, { playerId })`에 넘길 수 있습니다. 브라우저가 제출한 이름은 인증으로 사용하지 않습니다.
- 대기열 하나는 반드시 한 작성자가 관리합니다. 여러 Node 인스턴스나 Durable Object로 나눌 때 같은 대기열 요청은 항상 동일 인스턴스로 보내야 합니다. 별도 실시간 게임 서버나 DB는 필요하지 않습니다. 대기 또는 방 인계 중 서버가 재시작되면 새로 매칭합니다. 인계 후 열린 게임은 매칭 서버 재시작과 무관합니다.

대전 메뉴에서 `matchmaker.hasWaiting({ gameCode, version, mode })`로 현재 대기자가 있는지만 읽을 수 있습니다. 잘못된 대기열은 `null`이며, 이미 짝지은 사람·끊어진 소켓은 대기자로 세지 않습니다. 조회가 대기열에 등록하거나 방을 만들지는 않습니다.

Cloudflare 어댑터는 동일한 풀에 `GET /matchmaking/status?gameCode=…&version=…&mode=…`를 전달합니다. 허용 출처에서만 조회할 수 있으며 응답은 캐시하지 않습니다. 정상은 `{ "waiting": true | false }`, 잘못된 대기열은 400입니다. 이 값은 조회 시점의 상태이지 슬롯 예약이나 접속 보장이 아닙니다. 커스텀 `selectPool`을 쓸 때는 상태 조회와 웹소켓 요청이 같은 풀을 선택해야 합니다.

로컬 Node: `MATCHMAKING_GAMES=numori,foot-volleyball MATCHMAKING_ORIGINS=http://localhost:8080 node modules/game-server/scripts/matchmaking-serve.mjs`. 이 예시는 루프백에만 바인딩합니다. Cloudflare는 별도 번들의 `createCloudflareMatchmakingAdapter`를 사용합니다.

```js
import { DurableObject } from 'cloudflare:workers';
import { createCloudflareMatchmakingAdapter } from './game-server-cloudflare.js';

const { worker, MatchmakingPool } = createCloudflareMatchmakingAdapter({
    durableObjectBase: DurableObject,
    binding: 'MATCHMAKING',
    games: ['numori', 'foot-volleyball'],
    origins: ['https://byh-playground.github.io'],
});
export { MatchmakingPool };
export default worker;
```

Wrangler에서 `MATCHMAKING`을 `MatchmakingPool` 클래스에 바인딩하고 신규 클래스라면 `new_sqlite_classes` 마이그레이션을 선언합니다. 기본 라우트는 `/matchmaking`, 기본 풀은 한 개입니다. 기존 멀티 월드 릴레이는 별개입니다.

수동 시나리오: `npm run build` 후 `node modules/game-server/tests/matchmaking-signal.e2e.mjs`(실제 웹소켓) 및 `node modules/game-server/tests/matchmaking.e2e.mjs`(브라우저의 기존 방 인계). ICE 후보를 수집할 수 있는 환경에서는 `GAMEKIT_MATCHMAKING_RTC=1`로 같은 브라우저 시나리오에서 데이터 채널까지 검증합니다. 상시 CI에 새 검수를 추가하지 않습니다.

## 파티와 인원별 대기방

- `createPartyChains({capacity})`는 양 끝끼리만 연결하는 순서를 관리합니다. 인증된 ID를 사용해 `canConnect(a,b)`로 검사하고 수락 시 `connect(a,b)`로 다시 검증합니다. `members(id)`는 혼자일 때도 본인을 포함합니다. `leave(id)`는 본인만 빼고 나머지 순서를 유지합니다. 공동 입장 성공 시 `dissolve(id)`로 해제합니다.
- `selectRoomProfile(rooms,count)`는 게임의 `{minPlayers,maxPlayers,actions,startAction?}` 중 일치하는 항목을 고릅니다. 범위가 겹치거나 인원에 맞는 항목이 없으면 null입니다. `ready`를 노출하는 방은 시작할 게임 동작을 `startAction`으로 지정하며 같은 동작을 장판에 중복 노출하지 않습니다. 게임에 실제로 등록된 동작과 권한은 소비자가 검사합니다.
- `createReadyRoom({members,countdownMs:3000,now:Date.now})`는 처음에 전원 준비 해제 상태입니다. `toggle(id)`는 장판에 새로 들어설 때만 호출합니다. 장비 화면은 `unready(id)`, 퇴장은 `leave(id)`를 사용합니다. 서버가 `snapshot()`의 members, ready, remainingMs를 전송하고 남은 시간이 끝나면 `start()`가 true일 때 한 번만 실행합니다. 입장 실패 및 게임 복귀 시 `reset()`으로 재사용합니다. 타이머·연결·방 식별자와 자리 예약은 호스트가 소유합니다.
