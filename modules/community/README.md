# Community

**대표 사례:** [bloom-community `src/integration/bridge.js`](https://github.com/byh-playground/bloom-community/blob/main/src/integration/bridge.js) (2026-12-21 main 확인)

마을 SDK의 실행 컨텍스트와 게임의 연결 계층 사이에서 사용합니다. 이 모듈은 게임을 실행하거나 공개 방을 검색하지 않습니다.

## 1대1 대전

- `createCommunityDuel(connection)`은 두 명의 실행 컨텍스트를 검사하고 `role`, `room`, `namespace`, `collisionCheckMs`, `signalerFactory`를 반환합니다. 표시용 네 자리 숫자로 권한을 판정하지 않습니다. 게임의 기존 `createNostrRoom` 또는 `createNostrDynamicRoom`에 이 옵션을 전달하세요. 동적 방은 `maxPlayers: 2`와 해당 실행 안에서만 유지할 신원을 사용합니다.
- 호스트는 시작 시 `createDuelRelay(roomId,key,participants,send)`를 한 번 생성합니다. 전달 함수에 인증한 참가자와 `{roomId,key,packet}`을 넘깁니다. 상대의 소켓으로만 표준 신호와 동적 방 제어 메시지를 보냅니다. 실행 종료·이탈·취소 시 전달 함수를 폐기합니다. 게임 입력은 WebRTC에서만 교환합니다.

## 다인 전용 채널

- 게임 서버는 `createPartyLobby({protocol,version,maxPartySize,validateMeta,negotiate,assign,cancel,onError})`로 대기실을 만들고 승인한 WebSocket을 넘깁니다. 참여 키는 임시 권한이므로 저장하거나 로그로 남기지 않습니다. 참가 순번은 중복되지 않아야 하며 정원은 2~20명입니다.
- 모든 사람이 접속하면 순번별 메타데이터를 `negotiate`로 전달합니다. 전원 준비 시 `assign(value,size)`는 한 번에 `{status:'assigned',channel,tickets}`를 반환합니다. 채널을 공개 배정 목록에서 분리하고 각자에게만 일회용 좌석을 제공합니다. 입장 전 취소되면 `cancel(value,lease)`로 미사용 좌석을 정리합니다. 게임이 예약 만료를 보장해야 합니다.
- 클라이언트는 `await openParty({healthUrl,party,protocol,version,meta,signal,onAbort})`로 같은 호스트의 `/party`에 연결하고 `negotiated`를 읽습니다. 로딩을 끝낸 뒤 `await reserve()`의 채널·개인 티켓으로 입장하며 실제 참가가 확인되면 `await admitted()` 후 플레이를 시작합니다. 실패 시 `close()`하고 대기방으로 복귀합니다. 기본 제한은 서버 40초, 클라이언트 42초입니다.

## 쇼케이스

`createCommunityShowcase({title,tips,start})`는 SDK의 `showcase` 패널에서 사용합니다. 건물 입장 로딩 화면에서 `preload()`를 기다려 시연 iframe을 풀로드해 두고, 장판을 밟으면 `open(connection)`이 준비된 시연을 즉시 표시합니다. `preload()`는 즉시 부팅을 시작하고, 시연이 준비되면 `'ready'`, 실패하거나 폐기되면 `'failed'`로 resolve하는 promise를 돌려줍니다(reject하지 않으며, 이미 준비됐으면 즉시 `'ready'`입니다). 준비 전에 열면 그 자리에서 부팅을 시작합니다. 아직 로딩 중이면 캡션·팁을 먼저 보여주고 시연이 뒤에서 채워집니다. `src` 기본값은 `./?showcaseDemo=1`이며, 다른 격리 시연 주소가 필요한 게임만 같은 출처의 주소를 지정합니다. 플레이나 공개 매칭, 일반 저장 기록을 시작하지 않는 주소여야 합니다. `title`은 `{ko,en}` 쌍 하나로 통일합니다(각 언어의 제품명, 필요하면 ` · 설명`을 붙입니다). `tips` 배열은 문자열 또는 한국어·영어 쌍입니다. 준비 판정도 하나로 통일합니다: 시연 문서가 첫 실제 화면을 재생하기 시작하면 루트 요소에 `data-showcase-ready="1"`(`document.documentElement.dataset.showcaseReady = '1'`)을 세우고, 기본 `ready`가 이 경량 플래그만 폴링합니다. 게임별 `ready` 콜백은 선언하지 않습니다. 준비가 되면 선택 사항인 `start(window)`를 실행합니다. 시작 함수는 필요하면 정리 함수를 반환합니다. 일시정지도 하나로 통일합니다: 준비된 시연이 닫힌 패널 뒤에 있으면 호스트가 시연 문서 루트에 `data-showcase-paused="1"`을 세우고 `bloom-showcase-pause` 이벤트를 보내며, 열면 플래그를 지우고 `bloom-showcase-resume`을 보냅니다. 시연 문서는 루프 시작 시점에 `bindShowcasePause({pause,resume})`를 한 번 연결해 일시정지 중 시뮬·렌더 루프를 멈춥니다. 이미 일시정지 상태로 부팅한 시연은 연결 즉시 멈추므로, 방에 머무는 동안 보이지 않는 시연이 커뮤니티 프레임을 먹지 않습니다. 패널을 닫으면 시연을 멈추되 문서는 상주해 다시 열 때 즉시 표시되고, 게임 시작 전 `dispose()`로 해제합니다. 게임 전용 패널을 직접 구현하는 경우에도 방 입장 시 준비와 해제는 동일한 수명 주기를 따릅니다.
