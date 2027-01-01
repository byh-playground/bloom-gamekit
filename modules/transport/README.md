# transport

**대표 사례:** [rally-frontier `src/net/rtc-transport.js`](https://github.com/byh-playground/rally-frontier/blob/main/src/net/rtc-transport.js) (2026-12-19 main 확인)

## 언제 쓰나

- 온라인 대전의 **방을 만들고 참가해 P2P(WebRTC)로 연결**하고 싶을 때. 시그널링은 Nostr 릴레이를 씁니다.
- 새 멀티플레이 게임은 [기본 온라인 로비](#기본-온라인-로비)로 친구 초대와 공개 매칭을 함께 제공합니다.
- 1:1 방과 재연결(`createNostrRoom`), 참가자가 드나드는 방(`createNostrDynamicRoom`), 공개 입장(`createNostrPublicRoom`).
- 일반 WebSocket 메시지 순서를 유지하며 Worker에서 선택한 바이너리 패킷을 받아 주 스레드의 재실행 구간에서 미리 읽을 때(`createWorkerWebSocket`).

## 쓰는 모양

```js
// rally-frontier/src/net/rtc-transport.js (줄임)
room = await netcode.createNostrRoom({
    signal: controller.signal,
    role: this.role === 'guest' ? 'join' : 'host',
    room: String(this.roomCode),
    namespace: RALLY_NOSTR_NAMESPACE,
    version: PRODUCT_VERSION,
    relays: RALLY_NOSTR_RELAYS,
    rtcConfig: { iceServers: RALLY_ICE_SERVERS },
    signalerFactory: local ? netcode.createLocalSignaler : undefined, // 로컬 시험은 릴레이 없이
});
room.subscribe((event) => this.handleRoomEvent(event));
room.transport.subscribe((packet) => {
    /* 게임 패킷 처리 */
});
```

`createNostrDynamicRoom` 예: `bloom-takraw`, `meow-tumble`, `yarn-mayhem`, `bloom-digmori`.

## 쓰지 말아야 할 때

| 이런 일                          | 대신                                                  |
| -------------------------------- | ----------------------------------------------------- |
| 입력 확정·예측·롤백              | [rollback](../rollback/README.md) (`attachTransport`) |
| 시그널링에 민감한 게임 상태 싣기 | 하지 않습니다. Nostr 메시지는 공개 서명 메시지입니다  |

## 상세

WebRTC 바이너리 전송과 Nostr 방·시그널링을 제공합니다. 게임 상태와 세션을 만들지 않습니다.

공개 API: `mountMultiplayerLobby, createInviteLink, readInviteLink, connectInvite, shareInvite, WebRTCTransport, createWebRTCPeer, createNostrRoom, createLocalSignaler, createNostrGroupRoom, groupInvite, findGroupRoom, createNostrDynamicRoom, createNostrPublicRoom, createNostrSignaler, nostrCrypto, createStarTransports, createWebSocketTransport, createWorkerWebSocket`. 외부 import가 없는 `dist/transport.js` 하나로 사용할 수 있습니다. 도구 설치나 다른 모듈 초기화는 필요하지 않습니다.

기존 rollback-netcode의 동일 함수를 책임별로 이동했습니다. [공개 타입](./index.d.ts), [개발 계약](../rollback/CONTRACT.md), [상세 사용법과 이전](../rollback/docs/api-migration.md)을 따릅니다. 이 모듈은 게임 규칙·권위 상태를 정의하지 않습니다.

## 소유권과 비용

방 close와 session close는 각 소유자의 자원을 정리합니다. Nostr 시그널링은 공개 서명 메시지이며 민감한 게임 상태를 넣지 않습니다. 실제 통신은 명시적으로 생성할 때만 시작합니다. 단순 import에는 접속 부수 효과가 없습니다.

## 기본 온라인 로비

새 멀티플레이 게임은 온라인 메뉴를 만들 때 한 번 설치합니다. **친구 초대**와 **공개 매칭** 버튼이 같이 생깁니다. 초대를 켜는 별도 옵션은 없습니다. 일반 주소로 들어오면 버튼을 누르기 전까지 방이나 매칭 서버에 연결하지 않습니다.

```js
import { mountMultiplayerLobby } from '@gamekit/transport';

const LAUNCH_URL = location.href; // 부팅 과정에서 주소를 정리한다면 그 전에 저장합니다.
const LOBBY = mountMultiplayerLobby({
    element: document.querySelector('#online'),
    gameCode: 'arena',
    version: '1.0.0',
    url: LAUNCH_URL,
    onMatch({ room, matchId, playerCount, mode, map }) {
        startGame({ room, matchId, playerCount, mode, map });
    },
});
```

- `element` 안에 온라인 영역을 추가합니다. `playerCount`는 기본 2명이고 3~8명을 지정하면 고정 인원 방을 엽니다. `mode` 기본값은 `default`이며 `map`은 선택 사항입니다. 버튼은 `[data-lobby-action="invite"]`, `[data-lobby-action="public"]`로 찾을 수 있습니다. 배경과 강조색은 `--lobby-surface`, `--lobby-ink`, `--lobby-accent`, `--lobby-accent-ink`로 정합니다.
- 친구 초대를 누르면 방을 열고 시스템 공유 또는 복사를 시도합니다. 상대가 같은 모드·맵·인원의 초대 주소로 들어오면 별도로 누를 필요 없이 바로 접속합니다. 처음 받은 `url`과 같은 탭에서 바뀐 주소를 모두 처리하고 현재 초대 프래그먼트는 기록에서 지웁니다. 대기 중인 방이나 진행 중인 경기는 새 링크로 바꾸지 않습니다. 유효하지 않은 초대는 오류를 표시하고 선택 화면으로 돌아갑니다.
- 공개 매칭은 기본적으로 BLOOM 매칭 서버의 `/matchmaking`(2인) 또는 `/matchmaking/group`(3~8인)을 사용합니다. 서버가 게임과 출처를 허용해야 하며 [그룹 설정](../game-server/README.md#다인-초대-코드-배정)은 게임·모드별 정원이 일치해야 합니다. 별도 서버를 쓰면 `matchmakingUrl`에 경로까지 포함한 WebSocket 주소를 지정합니다. 맵이 있으면 공개 대기열의 버전 키를 `version~map`으로 구분하므로 합쳐서 64자 이하여야 합니다. 로비의 게임 코드와 모드는 영문 또는 숫자로 시작합니다.
- `onMatch`는 실제 연결이 열린 뒤 한 번 호출됩니다. 2인은 `room.app`과 `room.transport`, 3~8인은 `room.transports`를 사용합니다. 게임이 끝나면 게임에서 `room.close()`를 호출하세요. `LOBBY.cancel()`은 현재 대기를 취소하거나 메뉴를 다시 표시합니다. `LOBBY.dispose()`는 대기와 주소 구독을 끝내고 로비만 제거합니다. 이미 게임에 넘긴 방은 두 메서드 모두 닫지 않습니다. 필요하면 `roomOptions`에 릴레이나 ICE 설정을 넣고 `onError`로 연결 실패를 관찰합니다.
- 로컬에서 `npm run build` 후 `node modules/transport/tests/lobby.browser.mjs`를 실행하면 모바일 터치, 링크 복사·취소, 같은 탭 참가, 2인·3인 초대와 공개 매칭을 확인합니다. 로컬 신호 전달자와 WebSocket 서버를 쓰므로 외부 릴레이나 모바일 운영체제의 공유 창은 별도로 확인해야 합니다.

기본 로비의 친구 초대는 공유창이 닫히고 게임이 보일 때만 접속합니다. 대기 중 화면을 떠나거나 오프라인이 되면 그 연결 시도를 닫고, 돌아오면 같은 링크로 다시 접속합니다. 링크와 역할은 탭의 sessionStorage에 저장합니다. 저장을 차단한 브라우저에서는 현재 문서 안의 복귀만 가능합니다. 새로고침해도 자동으로 공유하거나 복사하지 않습니다. 취소·만료·방 인계 시 대기 정보를 삭제합니다. 이 동작은 공개 매칭이나 시작된 경기의 재접속에는 적용하지 않습니다.

## 친구 초대 링크

이미 전용 로비가 있는 게임은 아래 API로 초대만 연결할 수 있습니다. 링크를 만든 사람이 방장이고 링크를 연 사람이 참가자입니다. 공개 대기열을 거치지 않습니다.

- `createInviteLink({ url, gameCode, version, mode, map, playerCount })`는 HTTP(S) 주소에서 쿼리와 기존 프래그먼트를 지우고 `#invite=` 뒤에 초대 정보를 넣습니다. `gameCode`, `mode`(기본 `default`)는 영문·숫자·밑줄·마침표·하이픈으로 1~48자이고 선택 항목 `map`은 같은 문자로 1~24자입니다. `version`은 더하기 기호를 포함해 1~64자입니다. 인원은 2~8명이며 기본 2명입니다.
- `readInviteLink`는 일반 주소에는 `null`을 반환합니다. 다른 게임이나 잘못된 형식은 `invalid`, 버전 불일치는 `version`, 만료는 `expired` 오류 코드로 구분합니다. 접속 전 게임이 지원하는 모드와 맵인지 확인하세요. `expiresAt`은 밀리초 단위의 만료 시각입니다.
- `shareInvite`는 공유가 끝나면 `shared`, 사용자가 닫으면 `cancelled`를 반환합니다. 시스템 공유를 사용할 수 없거나 `clipboardOnly: true`이면 복사를 시도합니다. 성공하면 `copied`, 권한이 없으면 `manual`입니다. 공유를 취소해도 방은 유지됩니다. 다시 공유할 때는 같은 초대 객체를 사용하세요.
- `connectInvite`는 초대마다 새로 생성한 128비트 난수로 방의 이름 공간과 공통 `matchId`를 정합니다. 2인 방의 양쪽 모두 링크 생성부터 5분 중 남은 시간을 초기 연결에 사용합니다. 2인은 반환된 방의 `room.opened`를 기다립니다. 3~8인은 모두 링크 생성 후 2분 안에 접속해야 하고 `connectInvite`가 연결된 그룹 방을 반환합니다. `roomOptions`에 릴레이나 ICE 설정을 넣을 수 있습니다. 연결하면 링크 만료 후에도 경기는 이어집니다. 새 초대를 만들기 전 기존 방을 닫고 새 AbortController를 준비하세요.
- 링크는 먼저 접속할 상대에게만 보내세요. 링크 자체는 사용자 신원을 증명하지 않으며 Nostr의 방 신호는 공개됩니다. 비밀 정보는 담지 마세요. 링크 대신 네 자리 코드로 인원을 정할 때는 `groupInvite`와 `createNostrGroupRoom`을 사용합니다.

### 자체 로비에서 초대 대기 복구

기본 로비는 아래 절차를 자동으로 수행합니다. 자체 대기 화면에서는 한 번의 연결을 여는 `connectInvite` 대신 `InviteSession`이 연결 시도와 취소, 페이지 수명주기를 소유하도록 합니다.

```js
import { InviteSession, createInviteLink, readInviteLink } from '@gamekit/transport';

const game = { gameCode: 'arena', version: '1.0.0' };
const wait = new InviteSession({
    ...game,
    onReady(match, signal) {
        // 자체 준비 단계가 있으면 signal이 중단될 때 해당 작업도 정리한다.
        wait.complete();
        enterMatch(match);
    },
    onStatus: showWaitState,
    onError: showInviteError,
});
const invite = readInviteLink({ ...game, url: location.href }) ?? wait.restore(location.href);
if (invite && invite.playerCount === 2 && invite.mode === 'default' && !invite.map) {
    wait.begin(invite);
}
inviteButton.onclick = () => {
    wait.begin(createInviteLink({ ...game, url: location.href }));
    void wait.share();
};
cancelButton.onclick = () => wait.cancel();
```

- 최초 진입 때 주소를 정리하기 전에 명시된 링크를 먼저 확인하고, 없을 때만 `restore(url)`로 복원합니다. 잘못된 링크와 만료·버전 오류는 호출자가 처리합니다. 저장 범위는 탭·경로·게임·scope로 구분합니다. 여러 로비를 동시에 유지한다면 서로 다른 scope를 지정하세요.
- `begin(invite)`은 원래 만료 시각까지 기다립니다. `share()`는 사용자 조작 안에서 호출하며 title, text, clipboardOnly와 반환값은 shareInvite와 같습니다. 상태 알림은 waiting, offline, retrying입니다. roomOptions로 신호 전달자와 ICE 설정을 지정할 수 있습니다.
- 연결이 열리면 `onReady({ room, matchId }, signal)`을 호출합니다. 게임에 인계할 때 `complete()`를 호출하면 방을 유지하면서 복구 대기를 끝냅니다. 게임 자체의 시작 협상이 끊기면 인계 전에 `retry()`를 호출합니다. 방을 포기하거나 UI를 해제할 때는 `cancel()`을 호출합니다. 만료 시점은 재시도로 늘어나지 않습니다.

## 1:1 방 연결과 재연결 (`createNostrRoom`)

4자리 코드로 만나는 **정확히 두 참가자**의 연결입니다. 신호(찾기·SDP·ICE)는 Nostr로, 게임 데이터는 WebRTC로 보내며, 연결을 잃으면 같은 방에서 스스로 다시 잇습니다. 연결 수명주기만 소유합니다. 게임 메시지의 내용·권위 상태·snapshot 동기화는 정의하지 않고, 앱이 앱 채널 위에 자기 프로토콜을 얹습니다. 참가자가 셋 이상이거나 입퇴장이 있으면 아래 동적 방을 씁니다.

```js
import { createNostrRoom } from './transport.js';
import { createSession } from './rollback.js';

const room = await createNostrRoom({ role: 'host', namespace: 'my-game', version: String(SIM_VERSION) });
showCode(room.room); // host가 코드를 생략하면 무작위로 정해 줍니다. join은 room: '1234'를 넘깁니다.
await room.opened; // 처음 열릴 때까지. 실패하면 `code`가 이유인 오류(timeout·version-mismatch …)로 거절합니다.

room.app.subscribe((bytes) => handleLobbyMessage(decode(bytes))); // 앱 채널: 직렬화는 게임이 정합니다.
room.app.send(encode({ type: 'GAME_START', seed }));
const core = createSession({
    players: ['a', 'b'],
    localPlayerId: room.localPlayerId,
    sessionId: room.sessionId /* … */,
});
core.attachTransport(room.remotePlayerId, room.transport); // netcode 채널: 재연결해도 같은 객체, 구독 유지.
room.subscribe((event) => event.type === 'state' && showConnection(event.state, event.reason));
// 끝낼 때: core.close()는 방을 닫지 않습니다. 방 소유자가 room.close()를 부릅니다.
```

`createNostrRoom`은 신호 전달자가 준비되면(host는 방 코드 충돌 확인 `collisionCheckMs`까지) 돌아옵니다. 상대와의 연결은 `opened`·`state`로 지켜봅니다. 방 코드는 비밀이나 인증이 아닙니다. 신호 네임스페이스는 `namespace + ':room-v2'`로 다른 방 종류와 격리합니다.

### 채널

| 채널      | 방식                           | 노출                                                                                                   |
| --------- | ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `inputs`  | unordered, `maxRetransmits: 0` | `room.transport`(rollback `Transport`)가 패킷 종류에 따라 나눠 씁니다                                  |
| `control` | ordered                        | `room.transport`                                                                                       |
| `app`     | ordered                        | `room.app`: `send(bytes)`·`subscribe`·`bufferedAmount`. 한 프레임 약 255 KiB 이하(넘기면 `RangeError`) |

host가 세 채널을 만들고 guest가 받습니다. `room.transport`와 `room.app`은 재연결해도 **같은 객체**이고 구독이 유지됩니다. 닫는 일은 방이 하므로 `room.transport`에는 `close`가 없습니다(코어를 닫아도 방은 남습니다). 연결이 열려 있지 않을 때의 `send`는 큐에 쌓지 않고 `false`를 돌려줍니다. 재연결 뒤 필요한 상태 재동기화는 앱이 합니다.

앱 채널은 채널 버퍼가 512 KiB 이상이면 송신 큐에 쌓고 128 KiB 아래로 내려오면 이어 보냅니다(`bufferedamountlow`). 큐는 최대 8 MiB이고 넘기면 그 프레임을 버리며 `false`와 `error`(`send-queue-overflow`)로 알립니다. 연결이 바뀌면 큐는 버립니다. 보내다 던진 오류는 `send-failed`로 알리고 그 연결을 새로 맺습니다.

### 상태

`room.state`·`room.subscribeStatus`·`room.transport.state`는 같은 값입니다. rollback 코어는 `interrupted`를 `peer-interrupted`로, `failed`·`closed`를 `peer-disconnected`로 받습니다.

| 상태          | 뜻                                                                                                       | 들어가는 때                                                                      | 나가는 때                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `connecting`  | 한 번도 열리지 않음. 상대를 찾거나 협상 중                                                               | 생성, 열린 적 없는 방의 `reconnect()`                                            | 세 채널이 열림 → `open`, 시간 초과·버전 불일치 → `failed`        |
| `open`        | 세 채널이 열려 있음                                                                                      | 처음 열림, 재연결 성공, `disconnected`에서 저절로 돌아옴                         | 연결 손실 → `interrupted`                                        |
| `interrupted` | 열린 적 있는데 지금은 아님. 스스로 다시 잇는 중                                                          | 채널 닫힘, 연결 `failed`, `disconnected` 유예 시작, 상대의 재시작, `reconnect()` | 다시 열림 → `open`, `reconnectTimeoutMs` 초과 → `failed`         |
| `failed`      | 포기함(`failure.reason`: `timeout`·`reconnect-timeout`·`version-mismatch`). 연결과 신호 전달자를 풀어 둠 | 위 이유                                                                          | `reconnect()`로 다시 시작(`connecting`/`interrupted`), `close()` |
| `closed`      | `close()`·`signal` abort. 되돌릴 수 없음                                                                 | 소유자의 종료                                                                    | 없음                                                             |

`subscribe(listener)`·`onStatus`는 같은 이벤트를 받습니다(`onStatus`는 만드는 중의 신호 전달자 상태 `{ type: 'signaler' }`까지). 이전 이벤트는 재생하지 않으며 관찰자의 예외는 연결을 바꾸지 않습니다.

| 이벤트 `type`      | 내용                                                                                                                                                                                                                                                                             |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `room`             | 신호 전달자가 열림. `room`·`role`                                                                                                                                                                                                                                                |
| `signaling-ready`  | 상대를 찾거나 기다리기 시작함(전달자를 다시 만든 뒤에는 `rebuilt: true`)                                                                                                                                                                                                         |
| `state`            | 상태 전이. `state`·`previous`·`generation`, `interrupted`로 갈 때 `reason`(`datachannel-close`·`rtc-failed`·`rtc-disconnected`·`peer-restarted`·`send-failed`·`reconnect()`에 준 이유 …)·`forced`, `open`일 때 `reconnect`(처음이 아님)·`healed`(연결을 새로 만들지 않고 돌아옴) |
| `attempt-failed`   | 협상 한 번이 실패해 버림(`connect-timeout`·`negotiation-error`·`signal-error` …). 방은 계속 시도                                                                                                                                                                                 |
| `version-mismatch` | 상대와 `version`(또는 rollback 프로토콜)이 다름. `peerId`·`kind`·`local`·`remote`                                                                                                                                                                                                |
| `error`            | 치명적이지 않은 오류. `code`: `signal-error`·`signaling-unavailable`·`signal`·`negotiation`·`ice-candidate`·`channel-error`·`send-failed`·`send-queue-overflow`·`app-frame`·`listener`                                                                                           |

치명적인 결말은 `error`가 아니라 `failed` 상태와 `room.failure`로 알립니다. `room.generation`은 지금까지 열린 횟수입니다(0이면 한 번도 열리지 않음).

### 재연결 정책

- **감지**: 채널 `close`, 연결 `failed`/`closed`, 시도 시간 초과(`peerTimeoutMs`), 송신 오류, 상대의 재시작. 열려 있는 동안 1초마다 채널·연결 상태를 점검해 놓친 이벤트를 보충합니다. 연결이 `disconnected`가 되면 `interrupted`로 알리고 `disconnectGraceMs` 동안 저절로 돌아오기를 기다립니다(돌아오면 `healed`). 조용히 사라진 상대는 브라우저가 연결 실패로 판정하기 전에는 알 수 없습니다(수 초~수십 초). 더 빠른 판단이 필요하면 앱이 앱 채널로 핑을 보내고 `reconnect()`를 부릅니다.
- **시도**: 재연결은 항상 새 `RTCPeerConnection`과 새 채널입니다. guest가 `discover`를 `retryMs`마다 보내고 host가 응답으로 offer를 보냅니다. host는 대기 중에 `presence`를 보냅니다. offer는 항상 host가 만들어 서로 offer를 보내는 충돌이 없습니다.
- **신호 번호(serial)**: host가 협상마다 올리는 번호를 offer·answer·ICE가 모두 가집니다. 현재 협상과 다른 번호의 answer·ICE, 이미 받은 번호 이하의 offer, 이미 소비한 offer를 가리키는 오래된 `discover`는 조용히 버립니다. offer보다 먼저 온 ICE 후보는 그 협상이 시작될 때까지 보관합니다(최대 8협상, 협상당 128개). 후보는 100ms씩 묶어 보냅니다. guest의 `discover`는 마지막으로 받은 offer 번호(`accepted`)를 싣습니다. host는 현재 협상 번호 이상이 오면 그 협상이 guest 쪽에서 끝났다고 보고 새 offer를 만듭니다(host만 연결이 열린 채로 남은 경우).
- **시간 예산**: 처음 열리기까지 `timeoutMs`, 잃은 뒤 다시 열리기까지 `reconnectTimeoutMs`. 시도 실패는 예산을 늘리지 않습니다. 다 쓰면 `failed`가 되어 타이머와 Nostr 접속을 풀고, `reconnect()`가 새 예산으로 다시 시작합니다.
- **짝 고정**: 처음 맺은 상대의 신호 id를 기억해 같은 상대만 다시 받습니다(같은 방 코드의 다른 사람이 끼어들 수 없음). 상대가 페이지를 새로고침하면 id가 바뀌므로 `reconnect({ reason, newPeer: true })`로 고정을 풀고 새 상대를 받습니다(Rally의 `prepareRecoveryHost`/`rebuildRecoveryGuest`). 이 호출은 열린 연결도 닫으므로 상대에게는 연결 손실로 보입니다.
- **신호 복구**: 신호 보내기가 연달아 3번 실패하면 같은 서명 키(방 수명 동안 메모리에만 있음)로 신호 전달자를 다시 만듭니다. id가 같으므로 짝이 유지됩니다. 모든 릴레이가 끊긴 뒤(네트워크 전환 등)에도 돌아올 수 있습니다.
- **종료**: `close()`(와 `signal` abort)는 의도적 종료입니다. 재연결을 시도하지 않고 신호도 보내지 않으며, 상대는 연결 손실로 알아채고 `reconnectTimeoutMs` 동안 기다립니다. 나갔다는 사실은 앱 채널 메시지로 전하세요.

### 버전 불일치

`version`(필수 문자열)과 rollback 프로토콜 번호를 `discover`·`presence`·`offer`에 싣고 비교합니다. 다르면 **연결을 만들지 않고** 알립니다. host는 `version-mismatch` 이벤트를 내고 맞는 상대를 계속 기다리며(같은 방 코드의 낯선 상대가 방을 막지 못하게), 불일치한 guest에는 host의 `presence`로 알려 `failed`('version-mismatch')가 됩니다. 값의 의미(SIM 버전·빌드)는 게임이 정하며 모듈은 문자열이 같은지만 봅니다.

### 크기와 한도

| 항목                                      | 값                                                                                                                                                                                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeoutMs` / `reconnectTimeoutMs`        | 기본 60000 / 60000, 1..3600000                                                                                                                                                                                                            |
| `peerTimeoutMs`                           | 기본 8000, 100..120000                                                                                                                                                                                                                    |
| `retryMs`                                 | 기본 1000, 10..10000                                                                                                                                                                                                                      |
| `disconnectGraceMs`                       | 기본 2500, 0..60000                                                                                                                                                                                                                       |
| host 방 코드 충돌 확인 `collisionCheckMs` | 기본 1200, 0..10000(join은 무시). 먼저 열린 같은 코드의 host가 보내는 `presence`를 들으면 `room-in-use`로 실패합니다. 동시에 시작한 두 host는 서로 보지 못합니다. **0이면 확인 없이 바로 돌아오며 같은 코드의 두 host를 거르지 못합니다** |
| 앱 채널                                   | 프레임 255 KiB, 송신 큐 8 MiB                                                                                                                                                                                                             |
| 신호                                      | SDP 100 KiB, ICE 한 번에 64개                                                                                                                                                                                                             |

기본 ICE는 `createWebRTCPeer`와 같은 STUN이며 TURN을 자동으로 추가하지 않습니다. 공개 relay는 서명을 검증하지만 속도를 제한합니다(`relay.damus.io`가 `banned: too many rate-limit violations`로 거절하는 것을 확인했습니다). 한 relay가 막혀도 나머지로 연결됩니다.

### 같은 페이지의 시험·개발용 신호 (`createLocalSignaler`)

`createLocalSignaler(options)`는 `signalerFactory`에 그대로 넣는 Signaler입니다. 같은 `namespace`·`room`의 같은 페이지 안 다른 전달자에게만 마이크로태스크로 배달하고 메시지는 JSON으로 복사합니다. 릴레이·서명·네트워크가 없습니다. 같은 기기의 host 후보만 쓰도록 `iceServers: []`와 함께 씁니다. 한 페이지에서 코드를 직접 정한 쌍은 같은 코드의 다른 host가 있을 수 없으므로 `collisionCheckMs: 0`으로 host의 대기 1.2초를 없앨 수 있습니다(대신 코드 충돌 감지가 꺼집니다). 싱글 플레이 AI 상대를 실제 WebRTC로 이어 보는 경우처럼 한 페이지에 두 방을 둘 때도 같은 구성입니다.

```js
const make = (role) =>
    createNostrRoom({
        role,
        room: '1234',
        namespace: 'my-game',
        version: 'v1',
        signalerFactory: createLocalSignaler,
        rtcConfig: { iceServers: [] },
        collisionCheckMs: 0,
    });
const [host, guest] = await Promise.all([make('host'), make('join')]);
```

### 이전 `createNostrRoom`과 Rally `NostrRtcTransport`

이전의 `createNostrRoom`은 한 번 이어지면 끝나는 `{ transport, peerConnection, close, … }`를 돌려주던 단발 연결이었고 이 저장소 안팎에 소비자가 없었습니다(게임은 고정된 dist를 씁니다). 같은 책임을 두 API로 나누지 않고 재연결하는 연결로 **교체**했습니다. 호환 래퍼는 없습니다. 바뀐 계약: 반환 시점(연결 완료 → 신호 준비), `version` 필수, `peerFactory` 제거(협상은 방 안에서 하며 `signalerFactory`로 주입), `transport`가 재연결 간 유지되는 닫을 수 없는 객체, 신호 네임스페이스가 `:room-v2`로 변경.

Rally `NostrRtcTransport`(`src/net/rtc-transport.js`)와의 대응:

| Rally                                                                                            | 새 API                                                                                                                                        |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `new NostrRtcTransport(role, code)` + `open()`                                                   | `await createNostrRoom({ role: role === 'guest' ? 'join' : 'host', room: code, namespace, version: String(SIM_VERSION), relays })`            |
| `signalMode: 'local'`, `LocalRtcSignalBus`                                                       | `signalerFactory: createLocalSignaler` + `rtcConfig: { iceServers: [] }`                                                                      |
| `MinimalNostrSignalBus`, 신호 봉투(`signalType`·`protocol`·`roomCode`), 신호 종류 목록           | 모듈 내부(네임스페이스 `:room-v2`, 메시지 종류 검증)                                                                                          |
| `onPeerReady()`                                                                                  | `signaling-ready` 이벤트(`createNostrRoom`이 돌아온 시점이 곧 준비 완료)                                                                      |
| `onOpen({ reconnect })`                                                                          | `state` 이벤트 `state: 'open'`의 `reconnect`                                                                                                  |
| `onClose({ recovering, reason })`                                                                | `state` 이벤트 `state: 'interrupted'`의 `reason`                                                                                              |
| `onError(e)`(`nonFatal`)                                                                         | `error` 이벤트(`code`), `version-mismatch` 이벤트, 치명적이면 `failed`와 `room.failure`                                                       |
| `send(m)`·`onMessage`·`LobbyControlCodec`                                                        | `room.app.send(bytes)`·`room.app.subscribe`. 프레임 인코딩(`LobbyControlCodec`)은 게임에 남깁니다                                             |
| `sendNetcode`·`subscribeNetcode`·`subscribeNetcodeStatus`·`netcodeState`·`netcodeBufferedAmount` | `room.transport`의 `send`·`subscribe`·`subscribeStatus`·`state`·`bufferedAmount`. `attachTransport(remote, room.transport)`에 그대로 넘깁니다 |
| `isOpen()` / `isNetcodeOpen()`                                                                   | `room.state === 'open'` / `room.transport.state === 'open'`                                                                                   |
| `forceReconnect(reason)`                                                                         | `room.reconnect({ reason })`                                                                                                                  |
| `prepareRecoveryHost(reason)` / `rebuildRecoveryGuest(reason)`                                   | `room.reconnect({ reason, newPeer: true })`                                                                                                   |
| `everOpened`                                                                                     | `room.generation > 0`                                                                                                                         |
| `close()`                                                                                        | `room.close()`                                                                                                                                |
| 4.5초 시도 제한·2.5초 `disconnected` 유예·800ms hello                                            | `peerTimeoutMs`·`disconnectGraceMs`·`retryMs`. Rally 값을 그대로 쓰려면 이 옵션으로 넘깁니다                                                  |

게임에 남기는 것: 로비 메시지(`HELLO`·`GAME_START`·`DRAFT_SYNC` …)와 `LobbyControlCodec`, 앱 계층의 `LOBBY_PING` RTT·하트비트, 60초 접속 유예(`DISCONNECT_GRACE_MS`)와 snapshot 복구(`startSimpleRecovery`), `RecoveryTelemetry`(`onStatus`·`subscribe` 이벤트로 대체), `WorkerRelayTransport`/`WorkerSessionProxy`의 중계. Rally는 신호 네임스페이스에 `sim-${SIM_VERSION}`을 넣어 버전이 다르면 방을 아예 못 찾았지만, 새 API는 `version`을 비교해 불일치를 알립니다.

고정 인원 메시 방(3~8명)은 출발 전에 연결이 끊기면 입장을 중단합니다. 출발 후 한 명이 떠나면 나머지 연결은 유지하며 계속 진행할지는 세션에서 결정합니다.

## 동적 방 연결 capability

`createNostrDynamicRoom({ role: 'host' | 'join', room, namespace, ... })`은 같은 방에서 참가·이탈·재연결을 계속 처리하는 1..5인 mesh 연결입니다. 고정 2..8인 `createNostrGroupRoom`의 시작 barrier나 roster 계약은 바꾸지 않습니다. Nostr에는 discovery와 SDP/ICE만 보내며 게임 제어·snapshot·입력은 RTC를 사용합니다. 기본 ICE는 기존 `createWebRTCPeer`와 같은 STUN이며 서버나 자동 TURN fallback은 추가하지 않습니다.

- host는 Nostr 초기화 직후 혼자 반환됩니다. join은 발견한 coordinator와 RTC가 연결되면 반환됩니다. **연결 완료는 게임 참가 승인이나 snapshot 동기화 완료가 아닙니다.** join의 초기 `players`에는 자신이 없을 수 있습니다.
- `localPlayerId`, `sessionId`, `coordinatorId`, `epoch`, `players`, `role`, `joining`, `closed`를 제공합니다. `role`은 최초 생성 역할이며 현재 coordinator는 `coordinatorId === localPlayerId`로 판단합니다. `players`는 정렬·동결된 승인 roster입니다.
- `transports: Map<playerId, Transport>`와 `peerConnections`는 현재 열린 물리 연결입니다. 소비자는 Map을 직접 수정하지 않습니다. 게임 바이너리 채널은 상위 RoomSession이 소유하며 제어 패킷과 시뮬레이션 패킷을 한 곳에서 분류해야 합니다. transport는 `BMDYNPR1`로 시작하는 정확히 25-byte 생존 확인 프레임만 내부에서 분류·제거합니다. 게임 패킷에 추가 헤더를 붙이지 않습니다.
- `subscribe(fn)`은 `{ type: 'peer-connected', peerId, transport, generation }`, `{ type: 'peer-disconnected', peerId, reason }`, `peer-failed`, `signal-error`, `room-closed` 등의 이벤트를 전달하고 해제 함수를 반환합니다. 이전 이벤트를 재생하지 않으므로 구독한 뒤 현재 `transports`도 확인합니다. `onStatus`는 같은 생명주기 및 하위 peer 진단 이벤트를 받습니다. 관찰자의 예외는 연결을 중단하지 않습니다.
- `setRoster({ epoch, players, coordinatorId })`는 상위 세션이 확정한 roster를 반영합니다. epoch은 0..65534 정수이며 이전 epoch와 같은 epoch의 다른 내용은 거절합니다. 같은 내용의 중복 호출은 허용합니다. 첫 host roster는 epoch 0 / `[localPlayerId]`입니다. 정상 이탈 또는 대기 중인 참가자의 최신 welcome 반영을 위해 자신이 빠진 roster도 허용합니다. 대기 후보가 새 epoch를 반영하면 해당 epoch의 재전송 mesh 초대를 처리하며, 아직 승인된 적 없는 후보의 resume record를 이탈로 오인해 삭제하지 않습니다.
- `connectMesh(players): Promise<void>`는 제안된 참가자 사이의 로컬 연결이 모두 열릴 때 완료됩니다. coordinator는 Nostr로 제한된 임시 연결 초대를 전달하므로 새 참가자와 기존 참가자 사이에서도 mesh를 구성할 수 있습니다. 이 호출도 승인 roster를 변경하지 않습니다. 모든 참가자의 준비 여부는 상위 RoomSession이 확인합니다.
- `reconnect(peerId): Promise<Transport>`는 **현재 capability의 같은 Nostr identity**로 RTC 연결을 교체합니다. peer별 증가 generation과 무작위 connection ID로 이전 SDP/ICE를 격리합니다. 동시 재연결 요청은 결정론적 initiator가 합칩니다. 기본값에서는 새 capability가 새 identity입니다. 명시적인 `resume` 설정을 사용하면 아래의 탭 저장소 복원을 선택할 수 있습니다.
- `setRoster`는 빠진 참가자의 연결을 즉시 닫지 않습니다. RoomSession이 commit 전달·확인을 마친 뒤 `disconnect(peerId)`로 해당 물리 연결·대기·임시 초대·신호 backlog를 정리합니다. 이 메서드는 roster를 변경하지 않습니다. `close()`는 모든 자원과 타이머를 정리합니다.
- 새 coordinator가 확정된 뒤 각 세션이 `setRoster`를 호출하면 그 참가자가 동일한 sessionId/방 코드를 다시 광고합니다. coordinator의 갑작스러운 손실을 투표·자동 선출·새 게임 시작으로 바꾸지 않습니다. 이 동작의 결정과 복구 UI는 RoomSession/게임 책임입니다.

```js
import { createNostrDynamicRoom } from './transport.js';

const room = await createNostrDynamicRoom({ role: 'host', namespace: 'my-game' });
// RoomSession에 capability를 전달합니다. 여기서는 게임 admission을 직접 만들지 않습니다.
console.log(room.room, room.localPlayerId, room.players);
// 종료 시 RoomSession을 먼저 닫고 방 소유자가 room.close()를 호출합니다.
```

### 시간·크기·실패 한도

설정 시간의 단위는 모두 ms입니다. 기본값은 초기 `timeoutMs: 60000`, 연결·미승인 참가자 유효시간 `peerTimeoutMs: 20000`, 신호 재시도 `retryMs: 1500`, coordinator 광고 `advertiseIntervalMs: 5000`입니다. `maxPlayers`는 1..5(기본 5), 동시 미완료 연결 `maxPendingPeers`는 1..5(기본 5)입니다. `signal`은 생성 전후 abort를 지원하며 초기 signaler 생성 자체도 timeout으로 제한됩니다. transport 단독으로 연결된 뒤 `peerTimeoutMs` 안에 승인되지 않은 coordinator의 후보 연결은 정리됩니다.

신호 publication은 최대 32개, RTC 대기 연결은 최대 5개이며 이전 연결의 commit 정리를 고려한 총 물리 연결도 제한됩니다. RTC 신호는 128 KiB 이하, 사전 수신 backlog는 최대 5 scope / scope당 32개 / 총 2 MiB이며 연결 시간 뒤 만료됩니다. 완료된 연결의 offer/answer 재전송은 멈추며 연결 실패는 그 peer만 보고합니다. peer별 지난 generation은 제한된 64개 tombstone으로 관리합니다. 재시도는 타이머와 deadline을 사용하며 busy loop나 무기한 초기 접속 대기는 없습니다.

`expectedSessionId`로 join 대상 session을 고정할 수 있습니다. 다른 session의 광고는 선택하지 않으며 저장된 resume session이 기대값과 다르면 명시적으로 실패합니다. `authorizeJoin(peerId, { sessionId, room })`는 coordinator가 새 후보를 받기 전에 실행하는 동기 reservation gate입니다. 정확히 `true`를 반환해야 승인하며 기존 확정 참가자 복구는 새로운 admission으로 계산하지 않습니다.

기본 public Nostr relay가 서명을 검증하지만 방 코드는 비밀·인증 수단이 아닙니다. 동적 방은 `namespace + ':dynamic-v1'`으로 고정 방과 격리하며, 네 자리 코드의 전 세계 유일성이나 공개 방 목록을 보장하지 않습니다. roster 승인·게임 버전 확인·snapshot 검증·epoch 전환은 반드시 상위 세션이 수행해야 합니다.

현재 장기 검증은 `npm test`의 실제 브라우저 시나리오와 `npm run test:network`의 RTC·방 수명주기 시나리오로 수행합니다. 이 절의 과거 단위 검증 코드는 개발 완료 시 제거했으며 결과·소스 해시는 Git 이력과 provenance 기록으로 확인합니다. 로컬 RTC 시나리오를 공용 relay/NAT·모바일 기기 검증으로 확대 해석하지 않습니다.

### save 레코드로 두는 명시적 resume

`resume: { adapter, key?, lifetimeMs?, reset? }`를 전달하면 같은 페이지를 새로고침한 뒤 살아 있는 같은 방에 복귀할 수 있습니다. 기본 저장은 없으며 cookie·서버·지갑·사용자 계정은 만들지 않습니다. record는 [save 모듈](../save/README.md)의 레코드 하나(key 하나)이고, 게임은 저장소 **어댑터**만 고릅니다. 탭 한정 복구는 `localStorageAdapter({ storage: sessionStorage, prefix: 'my-game:' })`, 디버그·리플레이·소개 같은 격리 장면은 `memoryAdapter()`를 넘겨 실제 저장을 덮어쓰지 않습니다. 기본 key는 `bloom-gamekit:dynamic-v2:<namespace>:<room>`이며(v0.38 이하의 `dynamic-v1` record는 읽지 않습니다) 저장 내용에는 동일 sessionId, 확정 roster/epoch, coordinator와 임시 Nostr 개인 서명 키가 포함됩니다. 기본 수명은 8시간, 범위는 1000ms..24시간이고 갱신 때 수명을 무한 연장하지 않습니다.

- 새로고침에는 **같은 room 코드·namespace·storage key**를 다시 전달해야 합니다. host에서 방 코드를 생략해 새 코드를 생성하면 이전 방을 찾아내지 않습니다. 저장된 참가자 identity가 기존 승인 roster에 있으면 `resumed: true`이며, RTC 연결만 복원한 상태이므로 RoomSession의 새 snapshot/suffix 검증을 기다려야 합니다.
- `resumePeerId`는 처음 복구한 상대입니다. coordinator 자신이 새로고침했을 때도 다른 살아 있는 승인 참가자가 동일 sessionId에 한정된 resume discovery를 답하고 그 참가자와 먼저 연결합니다. `coordinatorId`를 바꾸거나 새 세계를 만들지 않습니다. 혼자 남았거나 모든 참가자가 사라졌으면 초기 timeout으로 명시적으로 실패합니다.
- 기존 동일 identity 연결이 있으면 암호학적으로 무작위 nonce를 넣은 신뢰 채널 probe로 생존을 확인합니다. 기존 탭이 응답하면 중복 탭을 거절하며 기존 연결을 퇴출하지 않습니다. 기본 `resumeProbeMs: 1500` 후 응답이 없으면 새로운 incarnation/generation을 승인합니다. 각 RTC 신호는 상대 incarnation까지 범위를 제한하므로 복제 탭의 오래된 신호가 새 연결로 들어오지 않습니다. 네트워크 partition의 절대적인 단일 실행 증명은 아니며 게임 세션은 여전히 unanimous epoch barrier와 fail-closed 정책을 사용합니다.
- `close()`는 RTC/메모리 키를 정리하되 아직 유효한 저장 record를 남깁니다. `forgetResume()`는 미래 복구를 위한 저장 record를 삭제합니다. 확정 roster에서 자신이 빠지면 자동 삭제합니다. `resume.reset: true`는 이전 record를 버리고 명시적으로 새 identity를 시작합니다.
- 만료(`resume record expired; …`)·손상·잘못된 키·다른 namespace/room record(`invalid resume record; explicitly reset for a fresh room`, 읽지 못한 save의 `SaveError('unreadable')`은 `cause`)는 초기화 오류로 반환하며 원본을 덮어쓰지 않습니다. 실패 후 재시도해도 자동으로 새 identity로 조용히 바뀌지 않습니다. 사용자가 새 방/초기화를 선택한 뒤 `reset: true`를 전달하면 save의 `reset()`으로 record를 버리고 새로 시작합니다. 첫 identity 쓰기가 실패하면 `resume storage unavailable`(`cause`에 save 오류)로 초기화가 실패하며 무저장 resume로 가장하지 않습니다.
- 방이 열린 뒤의 쓰기(roster 갱신·`forgetResume()`·자동 삭제)는 동기 handler에서 호출 순서대로 대기열에 넣습니다. 실패는 버리지 않고 `onStatus`/`subscribe`에 `{ type: 'resume-save-failed', record: 'identity' | 'pointer', reason, error }`로 알립니다. `error.kind`는 save 오류 종류(`storage`·`conflict` 등)입니다. identity 쓰기가 실패하면 이전처럼 그 identity를 닫으므로 이후 서명은 `resume identity closed`로 실패합니다. transport 번들은 save를 포함하므로 `dist/save.js`의 `SaveError`와 `instanceof`가 맞지 않습니다. 종류는 `kind`로 판단합니다.

이 저장 키는 짧게 쓰는 게임 세션 키이지만 **개인 서명 키**입니다. 앱은 record를 로그·URL·공유 payload에 넣지 않아야 합니다. sessionStorage·localStorage는 같은 origin의 JavaScript에서 읽을 수 있으므로 XSS 방어가 필요하며 보안 vault나 HttpOnly cookie와 같지 않습니다. Room capability는 비밀 키를 반환하지 않습니다. 기본 Nostr signaler의 선택적 `identity: { id, sign(hash, auxiliary, cryptoImpl), close() }`는 내부 저장 helper가 쓰는 서명 capability이고 원시 키 인자가 아닙니다. 개인 wallet 키를 이 기능에 재사용하지 않습니다.

## 공개 방 자동 선택

`createNostrPublicRoom({ namespace, simulationVersion, ... })`은 Start 한 번에 살아 있는 호환 공개 방을 찾고, 자리를 예약한 뒤 그 방의 `DynamicRoom` capability를 반환합니다. 건강한 relay에서 관찰한 결과에 참가 가능한 방이 없으면 무작위 네 자리 코드와 별도의 무작위 sessionId를 가진 새 host를 만듭니다. 이후에는 같은 `createRoomSession({ mode: 'online', room, ... })`을 사용합니다. **예약과 RTC 연결은 게임 참가 승인·snapshot 복구 완료가 아닙니다.** 최종 roster와 admission은 계속 RoomSession/Core가 확정합니다.

```js
const room = await createNostrPublicRoom({
    namespace: 'my-game',
    simulationVersion: 'my-simulation-v1',
    maxPlayers: 5,
    resume: { adapter: localStorageAdapter({ storage: sessionStorage, prefix: 'my-game:' }) }, // 선택 사항; 기본 저장 없음
});
const session = createRoomSession({
    mode: 'online',
    room,
    simulationVersion: 'my-simulation-v1',
    inputSize,
    adapter,
    membership: { maxPlayers: 5 },
});
```

- 목록은 같은 public Nostr relay의 `namespace + ':public-v1'` / `0000` 채널에만 있습니다. 실제 게임 방 신호는 기존 `:dynamic-v1`과 선택된 방 코드로 분리합니다. 별도 서버·DB·계정·지갑·고정 공개 shard·자동 TURN fallback을 추가하지 않습니다. `relays`, `rtcConfig`는 기존 capability로 전달합니다.
- 광고에는 simulationVersion, 최대 인원, 방 코드, sessionId, coordinator의 서명 identity, 확정 roster/epoch, 증가 sequence, 발행·만료 시각, 확정 인원과 미완료 예약 인원만 넣습니다. 게임 snapshot·입력·저장 키는 목록에 넣지 않습니다. Nostr signaler가 서명/namespace를 검증하고, directory가 짧은 lease와 epoch/sequence를 검사합니다. 방 코드가 우연히 같아도 join의 `expectedSessionId`로 다른 세계의 광고를 채택하지 않습니다.
- coordinator가 예약을 단독 관리하며 `확정 인원 + 미완료 예약 <= maxPlayers`를 유지합니다. 하나의 서명 identity에는 한 자리만 있고 중복 요청으로 수명을 연장하지 않습니다. 예약은 **directory 요청자와 실제 RTC의 동일한 서명 identity**에 귀속되며 공개 payload의 requestId를 복사해서 사용할 수 없습니다. `authorizeJoin`은 이 identity의 유효한 예약을 확인한 뒤에만 미승인 연결 후보를 만듭니다. 예약 release·실패/이탈·만료는 자리를 반환하며 확정된 참가자는 pending에서 빠집니다.
- `setRoster`로 확정 인원이 바뀌면 광고를 갱신합니다. 같은 coordinator의 순차 admission 동안 다른 참가자의 예약은 유지합니다. 정상 승계로 coordinator가 바뀌면 새 coordinator가 동일 방/sessionId와 새 epoch를 광고하며 이전 coordinator의 미승인 예약은 폐기합니다. 갑작스러운 coordinator 손실을 자동 선거·새 게임 시작으로 대체하지 않습니다.
- 연결된 relay subscription과 관찰 구간 전후의 positive publication OK를 확인합니다. `PUBLIC_RELAY_UNAVAILABLE`은 relay 접속/발행 실패이며, 이 경우 목록이 비었다고 해석해 새 세계를 만들지 않습니다. 선택한 방이 실패하면 제한된 다른 후보를 확인하고, 현재 목록에 실패한 후보만 남으면 명시적으로 실패합니다. 호환 방이 모두 가득 찬 경우는 참가 가능한 방이 없는 경우입니다.
- 공개 relay는 전역 유일한 목록이나 가용성 합의를 제공하지 않습니다. 동시에 빈 목록에서 시작한 두 사용자는 각각 방을 만들 수 있고, relay 분할·검열·NAT·시계 차이로 발견/연결이 실패할 수 있습니다. 광고는 서명된 발견 힌트이며 처음 보는 coordinator의 멤버십을 외부에서 증명하지 않습니다. 알려진 session의 coordinator 교체는 이전 광고의 roster와 증가 epoch를 검사합니다. 악성 identity/Sybil에 대한 신뢰·치트 방지는 이 목록 기능의 계약이 아닙니다.

시간은 모두 ms이며 기본값은 `discoveryMs: 1500`, 전체 초기화 `totalTimeoutMs: 60000`, 광고 `leaseMs: 15000`, 예약 `reservationMs: 30000`, 최대 후보 시도 `maxAttempts: 3`입니다. 범위는 각각 10..30000, 10..120000, 100..60000, 100..120000, 1..8입니다. 광고는 lease의 약 1/3마다 갱신됩니다. directory는 최대 64개 lease, 동시 publication은 최대 16개, 예약은 최대 4개입니다. RTC 시도는 전체 deadline과 `peerTimeoutMs`로 제한하며 무기한 초기 접속이나 busy loop는 없습니다. `peerFactory`, `signalerFactory`, `dynamicRoomFactory` 주입은 로컬 검증용 capability이며 실제 기본 경로도 동일한 한도를 적용합니다.

반환 capability는 기존 DynamicRoom API와 `publicMetrics: { directoryEntries, pendingReservations, pendingPublications }`를 제공합니다. `onStatus`/`subscribe`에는 기존 동적 방 이벤트와 `public-discovering`, `public-hosting`, `public-joining`, `public-resuming`, `public-attempt-failed`, `public-directory-error`, `public-room-ready`, `public-room-closed`와 pointer 쓰기 실패의 `resume-save-failed`(`record: 'pointer'`)가 추가됩니다. `close()`는 directory subscription/타이머, 방 연결, 메모리 키를 함께 닫습니다. shutdown 중 전달되지 않은 예약 release는 연결 종료나 짧은 예약 만료로 회수됩니다. 소유자는 graceful leave가 필요하면 session의 leave를 먼저 완료한 뒤 닫습니다.

### 공개 방의 명시적 resume

같은 `resume: { adapter, key?, lifetimeMs?, reset? }`를 매번 전달하면 방 코드를 앱이 따로 기억하지 않아도 확정된 방으로 복귀할 수 있습니다. 저장소에는 namespace·simulationVersion에 한정된 작은 공개 방 pointer와 **방 코드에 한정된** 기존 identity record만 둡니다. 사용자 공통 credential은 만들지 않습니다. pointer도 save 레코드 하나이며 없는 상태는 `{ pointer: null }`입니다. 기본 pointer key는 `bloom-gamekit:public-v2:<namespace>:<simulationVersion>:pointer`입니다(`public-v1` pointer는 읽지 않습니다). `key`를 지정하면 방 identity key에 `:<room>`을 붙이고 pointer key에는 `:pointer`를 붙입니다. pointer는 admission이 확정된 뒤에만 보존합니다. 방 선택 중 쓰는 내부 임시 identity는 `memoryAdapter()`에만 둡니다.

복원 시 저장된 정확한 room/sessionId와 기존 live-peer challenge를 사용합니다. 살아 있는 방을 찾지 못하거나 저장 record가 손상·만료되면 새 세계나 identity로 자동 대체하지 않습니다. `forgetResume()`는 pointer와 해당 방 record를 지우고, 명시적인 `reset: true`는 새 선택을 시작합니다. `close()`만으로는 유효한 resume record를 지우지 않습니다. 개인 서명 키와 sessionStorage의 보안 한계는 위의 동적 방 resume 계약과 같습니다.

현재 장기 검증은 `npm test`의 실제 브라우저 시나리오와 `npm run test:network`의 RTC·방 수명주기 시나리오로 수행합니다. 이 절의 과거 단위 검증 코드는 개발 완료 시 제거했으며 결과·소스 해시는 Git 이력과 provenance 기록으로 확인합니다. 로컬 RTC 시나리오를 공용 relay/NAT·모바일 기기 검증으로 확대 해석하지 않습니다.

중간 roster 광고를 놓친 승계는 이전 lease를 후보에서 제외하고 원래 만료 뒤 새로 발행된 승계 광고를 기다리며, 그동안 `PUBLIC_HANDOVER_PENDING`으로 명시적으로 실패할 수 있습니다. 이를 빈 목록으로 보고 새 세계를 만들지 않습니다.

## 연결 토폴로지와 전용 중계 서버

고정 인원 방의 `createNostrGroupRoom({ topology: 'mesh' | 'star' })`는 기존부터 두 방식을 지원합니다(기본 mesh). star에서는 논리 peer API가 같고 실제 RTC만 호스트를 경유합니다. 1대1에서는 두 연결 모양이 같습니다. 동적 `createNostrDynamicRoom` / public room은 기존 mesh 계약을 유지합니다.

외부 서버를 연결 중심으로 사용할 때는 같은 router를 직접 구성합니다.

```js
import { createStarTransports, createWebSocketTransport } from './transport.js';

// A game server supplies one accepted socket per real player.
const ROUTER = createStarTransports({
    players: ['a', 'b', 'c'],
    localPlayerId: 'relay',
    hostPlayerId: 'relay',
    externalHost: true,
    sessionId: 'unique-fixed-session',
    physicalTransports: new Map([
        ['a', createWebSocketTransport({ socket: socketA })],
        ['b', createWebSocketTransport({ socket: socketB })],
        ['c', createWebSocketTransport({ socket: socketC })],
    ]),
});
// ROUTER.transports is empty on the server. No rollback session or game engine.

// On a client (same roster and sessionId):
const CLIENT = createStarTransports({
    players: ['a', 'b', 'c'],
    localPlayerId: 'a',
    hostPlayerId: 'relay',
    externalHost: true,
    sessionId: 'unique-fixed-session',
    physicalTransports: new Map([['relay', createWebSocketTransport({ socket })]]),
});
for (const [id, link] of CLIENT.transports) {
    session.attachTransport(id, link);
}
```

- `externalHost: true`는 중계 호스트가 실제 roster 밖의 ID일 때만 허용합니다. 서버 자신을 rollback 플레이어·authorityPlayerId에 추가하지 않습니다. 실제 참가자 중 하나를 기존 게임의 snapshot authority로 지정합니다.
- 모든 endpoint에 **같은 순서**의 고정 roster(2~8인), sessionId와 topology를 사용합니다. 세션·roster가 바뀌면 새 router를 구성합니다. 외부 relay는 모든 플레이어의 물리 연결을 갖고, 각 클라이언트는 relay 연결 하나만 갖습니다. router는 기존 rollback 패킷을 그대로 전달하며 틱이나 입력을 확정하지 않습니다. 복구 시 snapshot·제어 패킷도 중계합니다.
- 이진 `createWebSocketTransport`는 이미 생성된 WebSocket의 reliable ordered 메시지와 기존 Transport의 send/subscribe/state를 연결합니다. 기본 메시지 상한 1 MiB, 송신 buffer 상한 2 MiB. 초과 메시지는 거절하고 송신 backpressure는 false입니다. 자체 무한 큐·재연결·타이머가 없습니다. close는 구독과 실제 socket을 닫습니다. router.close는 자신의 구독과 forwarding 큐를 정리하고 물리 carrier는 소유자가 닫습니다.
- 기존 고정 star의 전달 실패/queue 상한 정책을 그대로 사용합니다. 목적지가 끊기면 router가 실패할 수 있습니다. 동적 지역·느린 참가자 격리 및 **서버 입력 틱 확정**에는 [region-sync](../region-sync/README.md)의 input relay를 사용합니다. 서버 endpoint, 방 배정, 실제 배포와 재연결은 앱 소유입니다.
- 고정 시나리오: `node modules/transport/tests/relay.e2e.mjs` (빌드 후). 메모리 WebSocket-shaped carrier로 route 및 조각 패킷, 서버 입력 확정과 지연 피어 분리를 검증합니다. 실제 브라우저/NAT/서비스 운영 검증은 아닙니다.

## Worker WebSocket과 조기 수신 미러

```js
const socket = createWorkerWebSocket(url, { mirrorKinds: [252, 253] }) ?? new WebSocket(url);
socket.binaryType = 'arraybuffer';
socket.addEventListener('message', (event) => handleCanonicalFrame(event.data));

// 게임이 이미 실행 중인 예측 스텝 안에서만 호출합니다.
socket.pollEarlyFrames?.((bytes) => stageDecodedCommands(new Uint8Array(bytes)));
```

- `createWorkerWebSocket(url, options)`은 Blob Worker 하나가 소유하는 WebSocket 하나를 만듭니다. `addEventListener`로 `open`·`message`·`error`·`close`를 관찰합니다. `send`는 Worker에 즉시 순서대로 전달하고 `bufferedAmount`에는 Worker로 전달 중인 바이트와 마지막 소켓 송신 버퍼 크기를 반영합니다. `close`는 소켓을 닫으며 종료된 Worker를 정리합니다.
- `mirrorKinds`는 조기 수신할 바이너리 프레임의 첫 바이트입니다. 설정하면 교차 출처 격리와 `SharedArrayBuffer`가 필요합니다. Worker나 필요한 격리가 없거나 동기 설정이 차단되면 `null`을 반환하므로 일반 WebSocket으로 연결할 수 있습니다. 생성 뒤 비동기 오류·종료는 해당 소켓의 이벤트로 전달됩니다.
- 기본 미러는 32슬롯이며 슬롯 하나에 최대 4,096바이트를 담습니다. `slots`·`slotBytes`로 조절할 수 있고 총 페이로드 용량은 최대 8MiB입니다. `pollEarlyFrames`는 호출을 시작할 때 공개된 범위에서 순서가 이어지는 프레임만 복사해서 건넵니다. 아직 전달되지 않은 다른 유형의 프레임이나 슬롯을 초과한 프레임에서 멈춥니다. 콜백이 `false`를 반환해도 그 자리에서 멈춥니다.
- 원본 `message`는 미리 읽은 프레임까지 포함해 항상 같은 순서로 전달됩니다. 게임은 미러를 예측용 사전 해석에 사용하고 원본 이벤트를 정규 수신기로 처리합니다. 이 모듈은 명령을 확정하거나 정규 수신기의 중복 반영을 막지 않습니다. `message.workerArrivalEpochMs`는 Worker의 `performance.timeOrigin + performance.now()`이고 `workerSequence`는 미러되지 않은 프레임까지 포함하는 연결 내 메시지 순서입니다.

## 서버 채널 입장과 재연결

중앙 릴레이가 좌석을 관리하는 채널에서는 서버가 `CHANNEL_JOIN_CLOSE_CODES`로 종료 원인을 전달하고 브라우저는 `classifyChannelClose(event.code)`로 읽습니다. WebSocket이 열리기 전 HTTP 거절이나 네트워크가 끊어진 경우에는 브라우저가 상세 응답을 전달하지 않을 수 있습니다.

| 종료 코드 | 분류               | 적용                                                                                     |
| --------- | ------------------ | ---------------------------------------------------------------------------------------- |
| `4409`    | `version-mismatch` | 호환되지 않는 입장을 차단합니다.                                                         |
| `4410`    | `invalid-session`  | 서버가 좌석이나 전장이 무효 또는 만료되었음을 확인했습니다.                              |
| `1013`    | `retry-later`      | 이전 소켓 정리 대기 같은 일시적인 장애입니다. 유효한 좌석을 보존합니다.                  |
| 그 외     | `connection-lost`  | 단절이나 상세 원인을 모르는 실패입니다. 이 상태만으로 저장된 좌석을 만료시키지 않습니다. |

좌석 복구는 [game-server의 `tryResume(ticket)`](../game-server/README.md#채널-배정과-서버-인스턴스-분리)로 요청합니다. WebSocket 연결이나 좌석 재확보 뒤에 게임의 체크포인트 동기화가 완료되면 입력을 재개합니다.

## 멀티 서버 가용성

`createMultiplayerAvailability({ protocol, version, probe, timeoutMs })`는 서버 공급자, 실제 소켓, DOM을 모르는 참가 게이트입니다. 주입하는 `probe({ signal })`는 `{ protocol: string, version?: string, available: boolean }`을 반환합니다. 기본 Fetch 어댑터를 쓰려면 `createHttpMultiplayerProbe({ url: healthUrl })`를 주입합니다. 다른 API·프록시·서버는 같은 포트만 구현하면 됩니다.

```js
const AVAILABILITY = createMultiplayerAvailability({
    protocol: 'my-game-1',
    version: GAME_VERSION,
    probe: createHttpMultiplayerProbe({ url: healthUrl }),
});
AVAILABILITY.subscribe(({ canJoin, status }) => lobby.showAvailability({ canJoin, status }));
AVAILABILITY.start(5000); // 화면에서 나가면 stop(), 인스턴스를 폐기할 때 close()
```

- `state.canJoin`은 `ready`일 때만 true입니다. 미설정·확인 중·시간 초과·서버 오류·버전 불일치 시 새 참가를 차단합니다. `check()`의 중복 호출은 진행 중인 요청을 공유하며, `close()`로 중단하고 늦은 결과를 버립니다.
- `version`을 지정하면 응답의 동일한 프로토콜과 게임 버전이 모두 필요합니다. 유효한 상태 응답의 프로토콜이 다르거나, 필요한 게임 버전이 없거나 다르면 `available: false`여도 `incompatible`입니다. `version`을 생략한 게임은 프로토콜만 비교합니다.
- WebSocket `hello`·`welcome`에서도 `matchesMultiplayerVersion(local, remote)`에 `{ protocol, version }` 레코드를 전달해 같은 조건으로 확인할 수 있습니다. 게임은 두 방향에서 상대 레코드를 확인한 뒤 세션을 시작합니다.
- 서버마다 상태 조회 방식이 달라도 참가 화면을 바꿀 필요가 없습니다. 이미 플레이 중인 소켓의 복구는 해당 세션이 처리합니다. 헬스 체크 성공은 그 이후 입장 성공을 보장하지 않습니다.
- HTTP 엔드포인트는 인증 정보 없이 GET으로 읽고 리다이렉트를 따르지 않습니다. 배포 출처가 다르면 해당 공개 상태 응답에 CORS를 설정합니다. 접속 키·저장·스냅샷을 건강 상태에 넣지 않습니다.

## 다인 초대 코드로 연결하기

정원만 같으면 참가자는 사람 수를 따로 입력할 필요가 없습니다. 호스트는 `groupInvite({ capacity: 4, playerCount: 3 })`을 호출해 나온 `room`을 공유하고, 참가자는 `groupInvite({ capacity: 4, room })`을 호출합니다. 반환된 역할과 코드, 인원을 아래 방 설정으로 사용합니다. 정원은 2~8명이며 숫자 0000~9999를 인원별로 나누어 사용합니다. 공개 코드가 겹칠 수 있으므로 인증에 사용하지 마세요.

**직접 초대**할 때는 매칭 서버 없이 호스트와 참가자가 같은 네 자리 코드, 사람 수, 게임·버전별 네임스페이스로 `createNostrGroupRoom`을 호출합니다. **자동 매칭**을 선택하면 `findGroupRoom`이 [공용 매칭 서버](../game-server/README.md)에서 같은 일행의 초대 정보를 받아 소켓을 닫습니다. 두 경로 모두 이후 연결에 Nostr 릴레이와 WebRTC를 사용합니다. 자동 매칭은 일행마다 고유한 네임스페이스를 쓰므로 다른 일행이나 직접 초대와 코드가 겹쳐도 섞이지 않습니다.

```js
import { createNostrGroupRoom, findGroupRoom } from './transport.js';

const invitation = await findGroupRoom({
    url: 'wss://match.example.com/matchmaking/group',
    gameCode: 'example',
    version: 'sim-v1',
    signal: controller.signal,
    onWaiting(party) {
        // 명단이 바뀌면 이전 버튼 동작도 새로 연결합니다.
        showWaiting(party?.count, party?.capacity);
        fillButton.hidden = !party?.canFill;
        fillButton.onclick = party?.canFill ? party.fill : null;
    },
});
if (invitation === null) {
    startSolo();
} else {
    const room = await createNostrGroupRoom({ ...invitation, signal: controller.signal });
    startAfterReady(room, invitation);
}
```

- `mode` 기본값은 `default`입니다. `onWaiting`은 대기 중인 사람 수(`count`), 전체 자리 수(`capacity`), 방장 여부(`leader`)와 봇 충원 가능 여부(`canFill`)를 알립니다. 초대 정보를 받으면 `null`을 알리고, 모두 수락하기 전에 누군가 나가면 새 대기 정보나 초대를 다시 받을 수 있습니다.
- `fill()`은 요청을 보냈을 때만 `true`를 반환합니다. 이미 보냈거나 명단이 바뀌었거나 권한이 없으면 `false`입니다. 혼자서 봇을 채우겠다는 요청이 승인되면 `findGroupRoom`은 `null`로 완료됩니다. 첫 화면의 혼자 시작과 같은 함수를 호출하세요.
- 두 명 이상이면 초대의 `role`, `room`, `namespace`, `playerCount`로 사람이 사용할 연결을 만듭니다. 게임은 `matchId`로 경기를 구분하고 빈자리(`capacity - playerCount`)의 입력과 연결 후 출발 대기 시간(`countdownMs`)을 관리합니다.
- `signal`이 취소되거나 전체 대기 제한(`waitTimeoutMs`, 기본 100초)을 넘으면 각각 `cancelled`, `client-timeout`으로 거절됩니다. 서버가 요청을 종료한 이유도 오류의 `code`로 확인할 수 있습니다.

## 공용 1:1 매칭 연결

같은 서버에 여러 게임을 연결할 때는 사용자가 방 코드를 입력하는 대신, 앱이 매칭 서버에 고정 `gameCode`를 보냅니다. 공개 [game-server 매칭](../game-server/README.md#여러-게임의-공용-11-매칭-서버)가 발급한 초대방 설정으로 기존 `createNostrRoom`을 시작합니다. 기존 초대 코드나 P2P 사용법을 바꾸지 않습니다.

```js
import { connectOneToOneMatch } from './transport.js';

const controller = new AbortController();
const match = await connectOneToOneMatch({
    url: 'wss://match.example.com/matchmaking',
    gameCode: 'numori',
    version: 'sim-v1',
    mode: 'quick',
    signal: controller.signal,
    onQueued: () => showSearching(),
});
// 수동 초대방과 같은 Room 객체입니다. 기존 앱/롤백 진입 코드를 그대로 재사용합니다.
await match.room.opened;
startGame(match.room);
controller.abort(); // 취소 또는 열린 방 종료.
// 또는 방 소유자가 match.room.close()를 부릅니다.
```

기존 방을 자체 함수로 열고 싶으면 `findOneToOneRoom`으로 설정만 받은 뒤 기존 방 생성 함수에 `role, room, namespace, version`을 넘깁니다. 수동 초대와 자동 매칭은 서로 다른 네임스페이스에 있습니다. `roomOptions`에는 기존 릴레이, ICE/TURN 설정, 방 상태 콜백을 그대로 넣습니다. 매칭 서버는 SDP/ICE·게임 데이터·재접속을 중계하지 않습니다.

### 대기자 유무 확인

`checkOneToOneQueue({ url, gameCode, version, mode, signal })`에는 `findOneToOneRoom`과 같은 웹소켓 주소 및 대기열 키를 넘깁니다. SDK가 해당 HTTP 상태 주소를 조회하며 결과는 `waiting`(대기자 있음), `empty`(없음), `unknown`(조회 불가)로 구분합니다. 이 호출은 대기열에 참가하지 않으며, 요청 취소는 신호의 사유로 거절됩니다. 메뉴가 보일 때만 조회하고 빈 대기열이라도 매칭을 막지 않는 정책은 게임에서 정합니다.

### 게스트 표시 ID와 닉네임

가입 없이 상대를 알아보게 할 때 사용합니다. 게임에서 1대1 메뉴를 열 때 아래 객체를 한 번 만들고, 닉네임 저장 시 같은 객체를 사용합니다. 자동 매칭과 수동 초대 모두 **기존 P2P 앱 채널이 열린 뒤** 같은 API로 서로의 표시 정보를 받습니다.

```js
import { createGuestProfile, exchangeGuestProfiles, formatGuestDisplayTag } from './vendor/transport.js';

const profile = createGuestProfile({ gameCode: 'numori', locale: 'ko' });
const mine = profile.get(); // 예: { displayId: 'K2M9', nickname: '말랑한 수달' }
const myLabel = mine.nickname + (formatGuestDisplayTag(mine.displayId) ?? ''); // 말랑한 수달#K2M9
// 새 이름을 저장할 때만 호출합니다 (빈 문자열로 최초 랜덤 닉네임 복원).
profile.setNickname('용호');

const peer = await exchangeGuestProfiles({
    profile: profile.get(),
    send: (packet) => link.send(packet),
    subscribe: (handler) => link.subscribe(handler),
    signal: attempt.signal,
});
```

- **0.67.24 이관:** 기존 6자리 로컬 값은 처음 읽을 때 같은 저장 키에 뒤 4자리로 덮어씁니다(`A7K2M9` → `K2M9`). 이미 보이던 태그와 기존 닉네임은 유지합니다. P2P 프로필 봉투는 `bloom-guest-profile/2`이며, 구버전과는 프로필 교환만 생략됩니다. 게임 연결·초대 코드·매칭 규격은 바뀌지 않습니다. 새 저장값은 이전 SDK가 읽지 못하므로 같은 게임의 활성 탭은 함께 업데이트합니다.
- 표시는 게임이 맡습니다. 예: `말랑한 수달#K2M9` → `용호#K2M9`. `displayId`는 생성·저장·P2P 교환 모두 4자리입니다. 화면에서는 `formatGuestDisplayTag`가 앞에 `#`를 붙입니다. 잘못된 값은 표시하지 않습니다(`null`). 같은 이름·태그는 나/상대 역할로 구분합니다. 한글을 포함한 글자·숫자·공백·하이픈·밑줄을 최대 16자까지 받습니다. HTML이 아닌 텍스트로 그립니다. 대기실에서 자기 이름을 확인하고, 양쪽 프로필 교환 후 상대 이름을 먼저 보여준 뒤 카운트다운을 시작합니다. 경기 전 취소·재검색과 시작 조건은 기존 게임의 상태 흐름을 사용합니다.
- 기본 목록은 한국어·영어 각각 꾸밈말 12개와 명사 16개입니다. `locale` 생략 시 브라우저 언어를 사용하고, 한국어가 아닌 언어는 영어로 생성합니다. 게임이 직접 준비한 목록은 `wordList: { adjectives, nouns }` 하나로 교체할 수 있습니다. 공백을 포함한 모든 조합이 16자 이하여야 하며, 새 저장 없이 한 번만 뽑을 때는 `generateGuestNickname`을 사용합니다. 저장된 첫 이름은 언어 변경이나 닉네임 변경으로 바뀌지 않습니다. 기존 두 필드 저장값의 ID와 사용자가 고른 이름도 유지합니다.
- 저장 범위는 같은 브라우저의 동일 출처와 게임 코드입니다. 닉네임 변경은 ID를 바꾸지 않습니다. 다른 브라우저·기기 또는 사이트 데이터 삭제 시에는 새 ID이며, 저장 차단 환경에서는 프로필 객체가 살아 있는 동안만 유지됩니다.
- 프로필은 P2P 연결된 상대에게만 전달합니다. 매처는 기존처럼 게임 코드·호환 버전·모드만 받습니다. 짧은 ID는 겹칠 수 있고 상대가 자가 선언한 표시 정보이므로 로그인·전적·신고·제재·매칭 중복 방지·룸 재접속 키로 사용하지 않습니다.
- 교환은 JSON 객체를 주고받는 열린 앱 채널 위에서 한 번 실행합니다. SDK의 바이너리 채널을 그대로 쓰면 게임의 JSON 인코딩/디코딩 어댑터를 넘깁니다. 상대 미지원·잘못된 프로필·전송 실패로 받지 못하면 `null`이며, 기본 상한은 5초입니다. 명시 취소는 신호의 사유로 거절되고 구독은 해제됩니다. 같은 상대와 재대전할 때는 그 연결에서 이미 받은 프로필을 재사용합니다.

## 브라우저 호스트와 게스트 간 직접 입력 전송

이미 승인된 채널에서 호스트 연결은 유지하고 게스트끼리만 추가 연결을 만듭니다. 채널의 인증된 시그널링 경로가 보낸 사람과 좌석 세대를 확인해야 합니다. 입력의 최종 수락과 순서, 누락 복구는 상위 세션이 맡습니다.

- `openMeshRtcPeer({ id, remoteId, epoch, initiator, send, subscribe, signal, rtcConfig, signalType, snapshotBytes })`는 신호 종류와 세대, 발신자, 수신자를 대조하고 `{ socket, channel, close, readPayloadBytes }`를 반환합니다. `send`는 전달에 성공하면 true를 반환하고 `subscribe`는 구독 해제 함수를 반환합니다.
- `new RtcRelaySocket(channel, snapshotBytes)`은 신뢰성 있는 순서 보장 채널에서 문자열과 바이너리를 12 KiB 단위로 분할·재조립합니다. 수신 메시지 크기와 송신 대기량(헤더 포함)의 상한은 각각 `snapshotBytes * 2`바이트입니다.
- `new MeshPeerFleet({ send, hostSend, receiveDirect, rtcConfig, signalType, snapshotBytes, payloadBytes, validPayload })`의 `roster({ roomId, epoch, seats, you, host })`에 승인된 좌석 목록을 넘깁니다. 각 좌석에 `controlSeat, connection, index, playerId, activeAt`을 둡니다. `you`와 `host`는 제어 좌석 ID입니다. `signal(packet)`에 인증된 신호를 전달합니다. 방·세대·호스트 변경이나 좌석 연결 교체 시 이전 연결을 닫습니다. 종료할 때 `close()`를 호출합니다.
- `publish({ tick, sequence, payload })`는 자신을 포함한 직접 입력을 `receiveDirect(binding, input)`으로 전달하고 게스트는 열린 다른 게스트 연결, 호스트는 `hostSend(frame)`으로 전파합니다. 반환값 true는 로컬 입력 처리 성공만 의미합니다. 게스트의 호스트 대상 입력 전송은 별도로 유지합니다.
- `encodeMeshDirect(input, contract)`와 `readMeshDirect(frame, contract)`는 `{ payloadBytes, validPayload }`로 고정 길이와 내용을 검사합니다. 형식은 태그 250, uint32 틱, float64 안전 정수 순번(빅엔디언), 입력 바이트 순입니다. 잘못된 프레임은 null을 반환합니다.

## 고정 그룹 재접속 (fixedGroup)

경기 시작부터 끝까지 2~5명의 인간 자리가 고정되고 중간에 새로운 참가자를 받지 않는 메시 방식에서 사용합니다. 일반 `createNostrGroupRoom`의 일회성 group-v1 및 기존 동적 방은 변경하지 않습니다.

```js
const room = await createNostrDynamicRoom({
    role,
    room: roomCode,
    namespace: gameVersion,
    fixedGroup: true,
    maxPlayers: humanCount,
    resume: { adapter, key, reset: false },
    // 재접속할 때 반드시 이전 SDK 세션을 검증
    ...(savedSessionId ? { expectedSessionId: savedSessionId } : {}),
});
```

- 최초 시작: 기존 고정 방과 같은 code 점유 검사(1,200ms)는 새 host만 실행하고 재접속자는 우회합니다. 원 host가 모든 링크를 모아 정렬된 명부를 제안하고 전체 RTC 메시 준비, 각 참가자의 명부 저장 및 시작 준비 레코드 저장 확인을 전원에게 받은 host가 최종 시작 신호를 보내고 반환합니다. 시작 경계는 epoch 1이며 참가자 전원이 동일한 `players`, `sessionId`, `initialHostId`를 받습니다. 이 상태에서만 시뮬레이션을 시작합니다. 최종 시작 신호 전 host 단절/저장 실패는 방 열기 실패입니다. 게임 자체의 복구 포인터가 필요하면 async 옵션 `prepareFixedStart({sessionId, initialHostId, localPlayerId, players, epoch, room})`에서 저장합니다. 최초 시작 준비에서 한 번 호출하며 실패하면 준비 ACK를 보내지 않아 전원 시작이 차단됩니다. 준비 레코드만 가진 새 페이지는 실제 시작 신호를 받은 원래 참가자와의 인증된 링크를 재구축해야 열리며 저장 레코드 자체로 경기를 시작하지 않습니다. 최종 신호 전달 후 회선 단절까지 분산 원자성을 보장하지는 않으며 RoomSession 체크포인트/정족수가 게임 상태를 보호합니다.
- 재접속: 동일 저장 서명 identity와 명시한 원 SDK sessionId('expectedSessionId')를 사용해야 합니다. 기존 서명이 없거나 저장된 세션 없이 재접속하지 않습니다. 재접속은 원 명부의 현재 연결 가능한 실제 참가자 링크로 돌아오며 전원 연결을 기다리지는 않습니다. `resumed`와 `resumePeerId`를 이용해 RoomSession의 기존 체크포인트/availability 경로를 사용합니다. 원 host (`initialHostId`)와 현재 coordinator는 별개입니다. 하나의 peer가 광고한 새 epoch나 coordinator를 저장하지 않고 RoomSession 확정 결과만 `setRoster`로 반영합니다.
- `players`는 원래 명부로 고정되며 다른 signer를 새로 추가하거나 기존 signer를 제거해서 정원을 바꿀 수 없습니다. `activePlayers`, 체크포인트 선정, 분할 안전성, 투표 기준 및 게임 결과는 소비 게임과 RoomSession의 책임입니다. 봇은 전송 명부에 포함시키지 않습니다.
- `close()`는 일반 페이지 종료이며 서명 저장소를 유지합니다. 명시적인 경기 종료/포기에는 `forgetResume()` 및 `await room.flushResume()`로 마지막 저장 작업의 성공 여부를 확인합니다. 열지 않은 이전 방을 포기할 때 `await resetRoomResume(resume,{namespace,room: roomCode,fixedGroup:true})`를 사용합니다. 다른 게임의 저장 키를 재사용하지 않습니다.
- 이 모드는 별도 fixed-v1 signaling namespace를 사용하므로 구 클라이언트와 혼용할 수 없습니다. 실제 기기의 NAT·relay 가용성이나 경기 재접속 유예시간은 보장하지 않습니다. SDK의 서명 identity 저장 만료와 게임 내 유예시간은 다릅니다.
- 검수: `node modules/transport/scripts/dynamic-room-browser.mjs`. 서명된 로컬 Nostr relay fixture와 Chromium의 실제 RTC 연결로 최초 전원/메시, 외부 signer, 중복 live identity, 잘못된 session, 원 host 및 epoch 핸드오프, 초기 host 중단과 저장 실패를 확인합니다. 실기기 2~5대 WAN 검증과 소비 게임의 원 인간 정족수 정책 검증은 별도입니다.
