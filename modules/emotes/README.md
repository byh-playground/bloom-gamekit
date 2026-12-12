# Emotes · 대전 이모티콘

**언제 쓰나**  
경기 도중 버튼을 누른 채 인사나 메롱 방향으로 밀어 보내고, 보낸 플레이어 자리에 잠깐 표시할 때 씁니다. [두 화면 데모](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/emotes.html)는 한 페이지에서 패킷을 복사해 전달합니다.

**쓰는 모양**  
[transport](../transport/README.md)의 2인 방이 열린 뒤 아래처럼 연결합니다. 게임은 조작 버튼을 둘 요소와 각 플레이어의 말풍선 자리를 배치합니다. [실제 WebRTC 연결 예](./tests/emotes.e2e.mjs)와 [데모 소스](./examples/index.html)를 참고하세요.

```js
import { mountEmotes, isEmotePacket } from './emotes.js';

function attachReactions(room, controls, playerHud) {
    const HUD = mountEmotes({
        controls,
        anchorFor: (id) => playerHud.get(id).bubble,
        localId: room.localPlayerId,
        players: [room.localPlayerId, room.remotePlayerId],
        send: (bytes) => room.app.send(bytes),
    });
    const OFF = room.app.subscribe((bytes) => {
        if (isEmotePacket(bytes)) {
            HUD.receive(room.remotePlayerId, bytes);
        }
    });
    return () => {
        OFF();
        HUD.destroy();
    };
}
```

**쓰지 말아야 할 때**  
자유 채팅, 경기 판정, 영구 기록에는 쓰지 않습니다. 시뮬레이션 재실행 경로에서 호출하지 마세요. 방 연결·발신자 확인·서버 전송량 제한은 게임이 담당합니다.

## 게임에 맞추기

기본 반응은 👋 안녕(1), 😜 메롱(2), 👍 최고야(3), 😆 하하(4), 🥲 아쉬워(5)입니다. 게임 전용 목록은 아래처럼 `mountEmotes` 또는 `createEmotes` 옵션에 펼쳐 넣습니다.

```js
const TEAM = {
    catalogId: 101,
    items: [
        { id: 1, label: '공 줘', icon: '🏐' },
        { id: 2, label: '수비', icon: '🛡️' },
        { id: 3, label: '공격', icon: '⚡' },
        { id: 4, label: '고마워', icon: '💚' },
    ],
};
```

- `items` 배열의 순서가 메뉴 순서입니다. 각 `id`는 중복 없는 1~255 정수입니다. 같은 의미에는 양쪽에서 같은 번호를 쓰고, 순서와 번역, 그림은 기기마다 다르게 지정할 수 있습니다.
- `catalogId`는 기본값 0인 32비트 부호 없는 정수입니다. 번호의 의미가 다른 게임이나 모드에는 별도 번호를 배정하세요. 양쪽 목록 번호가 다르면 반응을 표시하지 않습니다. 데모의 ‘기본’과 ‘팀 경기’ 전환처럼 양쪽 HUD를 종료한 뒤 새 설정으로 연결합니다.
- 캐릭터 전용 그림은 `mountEmotes`의 `renderIcon(item, { target, playerId })`에서 문자열이나 매번 새로 만든 이미지 노드를 반환하세요. 메뉴(`wheel`)에서는 내 ID, 말풍선(`bubble`)에서는 보낸 사람의 ID가 전달됩니다. 이미지와 문구는 네트워크로 보내지 않습니다.

## 기본값과 고정값

기본 메뉴와 팀 경기 예제 모두 아래 시간 설정을 그대로 사용합니다.

| 게임에서 지정하는 옵션 | 기본값 | 적용 범위                                                     |
| ---------------------- | ------ | ------------------------------------------------------------- |
| `cooldownMs`           | 500ms  | 발신자별 송신·수신 간격. 0 이상이며 0이면 시간 제한을 끕니다. |
| `durationMs`           | 2400ms | 기본 HUD의 말풍선 표시 시간. 0보다 커야 합니다.               |
| `items`                | 5개    | 1~5번 반응. 사용자 지정 번호는 1~255입니다.                   |
| `catalogId`            | 0      | 목록 번호. 팀 경기 예제는 101입니다.                          |

| 기본 HUD의 고정 동작 | 수치                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 메뉴 열기와 선택     | 누르면 즉시 열림. 시작점에서 24px 이상 움직이면 방향 선택                                                           |
| 원형 메뉴            | 반지름 82px부터 10px씩 늘려 버튼 중심 간격 64px 이상을 목표로 배치. 화면 끝에서 버튼 중심까지 최소 34px 확보를 시도 |
| 버튼과 아이콘        | 버튼 56×56px, 조작 버튼 사이 8px, 선택 시 1.1배, 이미지 44×44px                                                     |
| 말풍선               | 선수당 1개, 본체 64×58px, 꼬리 포함 배치 공간 72×72px 권장                                                          |
| 등장 애니메이션      | 표시 시간에 포함된 260ms. 동작 줄이기 설정 시 생략                                                                  |

## 조작과 표시

- 💬를 누르는 순간 그 지점에 원형 메뉴가 열립니다. 가장자리에서는 화면 안쪽으로 펼칩니다. 손가락이나 마우스를 밀면 선택한 반응이 강조되고, 아이콘에 닿지 않아도 그 방향에서 놓으면 한 번 전송합니다.
- 시작점에서 24px 안으로 돌아와 놓거나 짧게 탭하면 취소합니다. Esc, 터치 중단, 포커스가 창 밖으로 나가는 경우에도 취소합니다. 키보드로는 버튼에서 Enter로 열고 Tab으로 이동해 Enter로 보냅니다.
- 기본 메뉴는 Pointer Events와 Popover API를 사용합니다. 한 번에 구분하기 쉬운 4~6개 반응을 권장합니다. 조작 영역에는 56px 버튼 두 개가 놓입니다. 말풍선은 72px 정사각형 자리를 권장합니다. `anchorFor(id)`가 빈 값을 반환하면 해당 반응의 표시를 건너뜁니다.
- `play(id)`는 한 번 전송하고 자신에게도 즉시 표시합니다. 동기식 `send(bytes)`가 false를 반환하면 표시와 대기 시간을 건너뜁니다. 같은 선수의 새 반응은 이전 것을 교체하고 표시 시간을 다시 시작합니다. `remainingMs()`로 재사용까지 남은 시간을 읽습니다.
- `setMuted(true)`는 상대 말풍선을 즉시 지우고 이후 수신 표시를 막습니다. 내 전송은 가능합니다. `muted`로 현재 설정을 읽습니다. 경기 종료 시 구독을 해제하고 `destroy()`를 부릅니다.
- Canvas나 자체 메뉴는 `createEmotes({ localId, players, send, onShow, onHide })`로 연결합니다. `onShow(playerId, item)`에서 표시 시간과 교체를 관리하고 `onHide(playerId)`에서 숨김·종료를 처리합니다. DOM이 필요 없습니다.

## 메시지 계약

한 경기 동안 같은 참가자 목록과 순서가 보장되는 채널을 사용합니다. 12바이트 Uint8Array에 EM(0x45, 0x4d), 버전 2, 반응 번호 1바이트, 32비트 목록 번호와 1부터 증가하는 32비트 순번(빅 엔디언)을 담습니다. 기본 번호가 변경되어 버전 1 패킷은 받지 않습니다. 양쪽 SDK를 함께 갱신하세요. 앱 채널을 공유하면 다른 메시지 디코더에 넘기기 전에 `isEmotePacket`으로 분기합니다.

`receive(senderId, bytes)`에는 연결에서 확인한 발신자 ID를 전달합니다. 자기 자신, 미등록 참가자·반응, 중복·역순, 숨김·대기 중인 반응은 false를 반환합니다. 순번은 경기 단위입니다. 재연결할 때 기존 인스턴스를 유지하고 새 경기에서는 이전 패킷이 섞이지 않도록 양쪽을 함께 교체합니다.
