# 개발 계약 — SSOT

이 CONTRACT.md가 개발 계약의 유일한 기준 원본(SSOT)입니다. 구현, 테스트, 예제, API 변경을 이 계약과 일치시키고, 별도 계획 문서에 같은 계약을 복제하지 않습니다.

**기본 언어는 한국어입니다.** 문서, 예제 UI, 사용 안내는 한국어로 작성합니다. JavaScript 식별자, 공개 API 이름, 프로토콜 필드·열거값, 널리 쓰이는 기술 용어는 원래 이름을 유지합니다.

| 책임 주체               | 담당하는 일                                                                                 | 맡지 않는 일                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 결정론적 게임 어댑터    | 게임의 권위 있는 상태, 규칙, 안정적인 직렬화, 완전한 스냅샷, 결정론적 `step`                | 실제 시간에 따른 스케줄링, 원격 패킷 처리, 렌더링 부수 효과  |
| 넷코드 런타임           | 입력·상태 이력, 예측, 확정, 롤백, 명령 스케줄링, 지연 정책, 불일치 감지, 검증된 스냅샷 복구 | 게임 AI, 물리, 충돌, 길 찾기, 엔티티 설계, 전투 규칙, 렌더러 |
| 전송과 시그널링         | 바이너리 게임 데이터 전달, SDP/ICE 탐색과 협상                                              | 게임의 권위 있는 상태, 시뮬레이션 판단                       |
| 표현 계층(Presentation) | 렌더링, 보간, 카메라, 사운드, UI, 확정된 이벤트에 맞춘 효과 조정                            | 권위 있는 상태 변경, 논리적 틱 간격 변경                     |

추상화의 의미를 구체적으로 유지합니다. **Is-a(무엇인가)**: `Session`은 결정론적 입력 동기화 세션입니다. **Has-a(무엇을 갖는가)**: 어댑터, 크기가 제한된 이력, 상대와 연결된 전송 객체, 설정 가능한 정책을 갖습니다. **Can-be(설정에 따라 어떻게 동작하는가)**: 같은 세션이 설정에 따라 롤백 또는 락스텝으로 동작할 수 있습니다. 모든 프로필은 하나의 코어를 사용합니다. 장르별 하위 클래스, 별도 동기화 엔진, 특정 게임의 런타임 메커니즘은 범위 밖입니다. 게임 엔티티의 구조를 가정하기보다 `saveInto`, `load`, `step`, 전송 구독처럼 동작을 제공하는 capability 인터페이스를 사용합니다.

### 결정성(Determinism)

각 단계의 논리적 시간은 `1 / tickRate`로 고정합니다. 스케줄러가 대기하거나 실제 시간의 실행 속도를 조정해도 이 간격은 바꾸지 않습니다. 권위 있는 연산에는 정수 또는 고정소수점(fixed-point), 상태를 저장하는 시드 기반 PRNG, 안정적인 플레이어·엔티티·명령 순서, 바이트 순서를 명시한 정규 바이너리 직렬화를 사용합니다. 이후 단계에 영향을 줄 수 있는 값을 모두 스냅샷에 저장합니다. 시뮬레이션에 `Math.random()`, 날짜, 프레임 시간, 렌더러 상태, 플랫폼에 따라 달라지는 순회를 사용하지 않습니다.

`tick`은 다음에 실행할 단계입니다. 저장된 상태 `S[t]`는 입력 프레임 `t`를 실행하기 직전 상태를 뜻합니다. 롤백은 보관 중인 과거 `S[t]`를 복원한 뒤, 영향을 받은 프레임을 이전의 현재 시점까지 같은 호출에서 모두 다시 실행합니다. 어댑터는 부수 효과 없이 스냅샷을 불러와야 하며, 초기 상태·시드·순서가 정해진 입력이 같으면 같은 상태 바이트를 만들어야 합니다. `resimulating` 중에는 `step`에서 되돌릴 수 없는 효과를 실행하지 않습니다. 표현 계층에서 효과를 별도로 맞출 수 있습니다. 시뮬레이션과 재실행은 렌더링·DOM 작업을 수행하지 않습니다. 재계산 중 소리·알림 등 외부 효과를 중복 실행하지 않습니다. 원격 입력 없이 진행할 수 있는 예측 범위는 제한하며, 한계에서는 추가 미래 틱을 대기합니다. 이는 이미 필요한 과거 재계산을 분할하거나 중단하는 제한이 아닙니다.

어댑터는 `saveInto`, `load`, `step`, `validateSnapshot`의 네 가지 동작을 모두 구현해야 합니다. 함수가 하나라도 없으면 세션 생성을 거부합니다. `validateSnapshot(bytes, { tick })`은 예상 틱의 완전하고 유효한 스냅샷에만 `true`를 반환하고, 게임을 변경하지 않아야 합니다. 정규 형태에서 `load(bytes)` 뒤 `saveInto`가 쓴 바이트는 해당 바이트를 정확히 재현해야 합니다.

공개 헬퍼 `fixedPoint`, `SeededPRNG`, `statelessRandom`, `hashBytes`는 결정론적 어댑터 구현을 돕습니다. `fixedPoint`는 배율 1,024를 사용하고 결과가 부호 있는 32비트 범위인지 검사합니다. `SeededPRNG`는 `nextUint32()`, `nextInt(bound)`, `state`를 제공하므로 그 상태를 게임 스냅샷에 직렬화해야 합니다. `statelessRandom(seed, eventId)`은 변경 가능한 PRNG 상태 없이 안정적인 이벤트 ID에서 난수를 계산합니다. 이 헬퍼만으로 임의의 부동소수점 물리나 게임 코드가 결정론적으로 바뀌지는 않습니다.

### 입력, 명령, 시간

세션이 유지되는 동안 입력 프레임의 `inputSize`와 참가자 목록을 고정합니다. 원격 입력이 없으면 `hold` 정책은 마지막 입력을 유지하고, `neutral` 정책은 0 입력으로 예측합니다. 예측은 설정한 롤백 윈도우 안에서만 허용합니다. 입력 링은 확정·예측 입력을 저장하고, 상태 링은 완전한 바이너리 스냅샷을 저장합니다. 안전한 예측·이력 경계에 도달하면 필요한 이력을 버리지 않고 실행을 대기시킵니다.

입력 지연은 새로 확정할 프레임에 적용합니다. 적응형 지연은 측정한 RTT와 지터에 반응할 수 있지만, 이미 확정된 입력이나 명령을 다른 틱으로 옮겨서는 안 됩니다. `queueCommand(payload)`는 단조 증가하는 sequence를 할당합니다. 다음 새 로컬 입력 프레임을 확정할 때 명령의 변경 불가능한 `executeTick`을 지정합니다. 시뮬레이션에는 플레이어와 sequence 순서로 정렬된 명령을 전달합니다. `releaseInput()`은 포커스나 포인터 캡처를 잃었을 때도 명시적인 0 입력을 예약합니다.

느린 상대는 단계 대기와 제한된 스케줄러 작업량으로 처리합니다. 렌더링은 독립적으로 진행합니다. 따라잡기 단계도 항상 같은 논리적 간격인 `1 / tickRate`를 사용합니다. 적응형 페이싱이나 재시뮬레이션에서 가변 `dt`를 만들지 않습니다. 원격 틱 보고는 측정 시점의 표본입니다. 실제 시간의 진행을 추정할 때 표본의 경과 시간은 최대 한 논리 틱까지만 외삽하고, 네트워크 여유로 측정 RTT의 절반을 더합니다. 이 추정은 페이싱을 조정하며 권위 있는 시뮬레이션의 시간 간격을 바꾸지 않습니다.

`session.tick`과 `session.inputDelay`는 읽기 전용입니다. `advance`로 진행하고 `setInputDelay`로 목표 지연을 지정합니다. 감소의 실제 적용은 입력 보존 규칙을 따릅니다. 해당 속성에 직접 값을 대입하는 방식으로 시계나 정책을 변경하지 않습니다. 부호 있는 확인 응답 필드가 아직 확정된 입력이 없음을 나타내는 `-1`을 예약하므로, 입력 틱은 `MAX_TICK = 0x7ffffffe`로 제한합니다. 이 범위를 넘어가는 확정이나 진행은 카운터가 순환하기 전에 `RangeError`를 발생시킵니다. 60 TPS로 계속 실행하면 약 414일에 해당하며, 한도 전에 새 세션을 시작해야 합니다.

### P2P 롤백의 확정 저장 간격

- 롤백은 시작 상태와 절대 틱 N의 배수에서 정상 진행 상태를 저장한다. N은 `profile.confirmedSnapshotIntervalTicks`이며 생략 시 3과 이력 크기 이하인 체크섬 간격의 최대 약수다. 피어 간 주기와 세대의 전역 시작 틱이 같아야 한다. lockstep은 이 옵션을 사용하지 않는다.
- 입력이 일치하면 저장본을 그대로 승격한다. 실제 불일치만 되감는다. 수정되는 입력 이후의 임시본은 무효화하고, 재실행 중에는 새 확정 저장 경계를 최대 한 번만 저장한다. 체크섬 비교 시점 이하의 최신 격자 경계를 우선하고, 대상이 없으면 최신 확정 격자를 쓴다. 기존 확정본 또는 재예측 구간은 다시 캡처하지 않는다.
- 자동 해시 교환과 네트워크 복구에는 공통으로 보유한 확정 경계만 사용한다. 해시·복구 요청에는 보관 여부를 최근 최대 8,192틱 범위의 비트맵으로 전달한다. 새 공통 경계가 없으면 `checkpoint-deferred`를 알린다. 명시적인 과거 조회, 복구 검증과 실패 시 원상복구, 리플레이 종단 처리는 별도로 직렬화할 수 있다.
- 표시 정정 시작점 `from`과 실제 복원점 `restoredFrom`을 구분한다. `maintenance`가 참인 단계는 게임 상태만 재구성한다. 이미 소비한 효과·통계·보상을 초기화하거나 중복 발생시키지 않는다. 복구 후보의 이력 교체는 전체 검증 성공 때만 일괄 적용한다.

### 불일치 감지, 복구, 리플레이

해시는 확정된 입력을 바탕으로 만든 상태끼리 비교합니다. 예측이 달라지면 롤백을 수행하지만, 그것만으로 결정성 실패로 판단하지 않습니다. 확정된 입력의 상태 해시가 다르면 동기화 불일치(desync)로 판단해 복구합니다. 참가자 ID를 사전순으로 정렬했을 때 첫 플레이어가 기본 스냅샷 권위 참가자입니다. `authorityPlayerId`로 참가자 중 한 명을 명시적으로 지정할 수도 있습니다. 이 권위는 복구를 위한 약속이며 부정행위 방지를 보장하지 않습니다.

복구 스냅샷은 보관 중인 과거 틱에 속해야 합니다. 세션·시뮬레이션 식별 정보, 틱, 크기, 청크 범위, 필수 어댑터 검증을 확인한 뒤 받아들입니다. 조립, 정규 형태의 왕복 검증, 후보 재실행은 트랜잭션으로 처리합니다. 형식이 잘못됐거나 오래됐거나 일부가 잘렸거나 유효하지 않은 데이터는 현재 상태를 바꾸면 안 됩니다. 유효한 과거 스냅샷을 복원한 뒤 이전 현재 틱까지 같은 호출에서 재실행합니다. 실패하면 원래 게임 상태를 복원합니다. 완성된 대체 게임 상태와 런타임 이력을 함께 확정합니다. 보관된 스냅샷과 후보 재실행의 임시 저장 공간은 각각 기본 64 MiB인 `maxHistoryBytes`를 따릅니다. 검증하지 않았거나 일부만 재실행한 원격 스냅샷으로 현재를 덮어쓰지 않습니다.

복구 요청은 기본적으로 연속 세 번까지 시도합니다. 실패하거나 시간 초과한 시도는 한도에 포함하고, 복구에 성공하면 카운터를 초기화합니다. 세션 전체에서 복구를 세 번만 허용한다는 뜻은 아닙니다.

게임 데이터 패킷은 바이너리입니다. 스냅샷 전송은 청크당 최대 16,384바이트를 사용하고 DataChannel의 backpressure를 따릅니다. 제어 채널이 혼잡하면 주기적인 해시를 가장 최근에 보관된 확정 체크섬 경계로 합칩니다. 이 때문에 예외를 던지거나 큐를 무제한으로 늘리지 않습니다. 이력, 대기 패킷, 청크 조립, sequence 윈도우에는 명시적인 한도가 있어야 합니다. 입력 손실·중복·순서 변경, 패킷 파싱 실패, 제어 채널 혼잡을 실패 경로로 검증합니다.

`exportReplay()`는 초기 상태, 참가자 목록, 시드, 틱 속도, 시뮬레이션 식별 정보와 함께 확정 입력을 저장합니다. 입력은 바뀐 tick만 담는 `inputChanges` 바이트, 명령은 `commands` 목록입니다(형식 `0.3.0-dev`). `playReplay()`는 같은 어댑터를 사용해 `{ tick, hash }`를 반환합니다. 예제처럼 그 해시를 `replay.hash`와 비교해야 합니다. 기록 용량은 기본 64 MiB인 `maxReplayBytes`로 제한합니다. 한도에 도달해 기록이 멈추면 내보낸 데이터에 `truncated: true`를 표시합니다. 연속된 확정 입력의 앞부분과 그 부분의 최종 해시를 보존하며, 해당 상태가 실제 스냅샷 링에서 사라진 뒤에도 해시를 유지합니다. 잘린 리플레이에는 이후 세션 내용이 포함되지 않습니다. 리플레이는 결정론적 디버깅 자료이며, 게임 콘텐츠의 버전 관리를 대신하지 않습니다.

## 소스와 배포

구현은 bloom-gamekit의 modules/{rollback,deterministic,simloop,transport,replay} 및 modules/_rollback-shared에 단일 소스로 관리한다. modules/rollback-netcode/index.js가 호환 공개 API를 조합한다. 루트 project/build.mjs가 각 독립 번들과 외부 import 없는 rollback-netcode.js를 생성한다. 생성 파일을 직접 수정하지 않고 main→dist CI 배포 계약을 따른다. 소비자에게 npm/Node/번들러를 요구하지 않는다.

Core는 게임 Adapter·History·Transport·Policy를 Has-a로 소유한다. 방 연결 조정자가 Signaler와 RTC 연결을 소유하며 Core는 Nostr·DOM·암호 구현에 의존하지 않는다. Nostr/Crypto는 discovery와 SDP/ICE 이벤트 서명·검증만 담당한다. Nostr 내용은 서명된 공개 JSON이다. 게임 패킷에 별도 애플리케이션 암호화 계층을 추가하지 않으며 WebRTC의 기본 보안 전송은 브라우저가 처리한다.

## 결정론 진단

Synctest는 실제 Adapter, 공통 frame 실행 경계와 StateHistory를 재사용한다. 모든 플레이어의 실제 입력을 받아 정상 실행과 지정한 checkDistance만큼의 load/resimulation을 바이트 단위로 비교한다. 첫 불일치에서 입력·checkpoint tick·최초 byte offset·양쪽 hash/state를 제공하고 실패 상태로 멈춘다. 이는 개발용 검증이며 다른 엔진·기기의 결정론을 단독 증명하지 않는다.

## Runtime 상태와 실패

상대의 마지막 검증된 새 패킷과 Transport 상태를 근거로 interruption/timeout/disconnection을 알린다. 잘못된 패킷과 이미 받은 sequence는 liveness를 연장하지 않는다. 아직 유효한 패킷을 한 번도 받지 않은 상대(`connecting`)의 침묵은 interruption이 아니며 `peerTimeoutMs`가 지나면 timeout으로만 알린다. send(false)는 이번 송신의 backpressure이며 연결 종료의 증거로 취급하지 않는다. 연결 문제 동안 새 simulation tick은 진행하지 않고 poll/렌더를 지속할 수 있다. 같은 이력을 보존한 연결에서 유효한 traffic이 돌아오면 재개할 수 있다.

복구 시도를 소진하면 desync-unrecoverable을 한 번 알리고 failed 상태에 들어간다. 재시작·퇴장·승패는 애플리케이션 책임이며 wall-clock timeout이 게임 승자를 만들지 않는다. HELLO의 library/protocol/simulationVersion 차이는 version-mismatch로, 다른 초기 계약 차이는 handshake-mismatch로 구분한다.

## 입력 보존과 성능

입력 지연 증가는 EMA 기반 측정 목표까지 빠르게 적용하고 범위를 제한한다. 감소는 현재 sample이 마지막 commit과 같고 대기 command가 없을 때 한 번에 한 틱만 적용한다. requestedInputDelay는 목표, inputDelay는 실제 적용값이다. 이미 commit한 frame/command는 이동하지 않는다.

saveInto는 Core가 재사용하는 ByteBuffer에 쓴다. Core는 보관할 때만 정확한 크기의 독립 복사본을 만들고, hash·비교에는 버퍼 보기를 그대로 쓴다. 상태 hash는 필요한 경계/요청에서 계산하고 그 snapshot에 캐시한다. 매 틱 누적 입력 hash는 peer 비교를 위해 별도 계약이며 일반 lockstep/rollback에서 유지한다. hash 전용 Writer는 재사용하되 전송/보관 payload에는 가변 scratch view를 노출하지 않는다.

`createRoomSession({ mode: 'local', localFastPath: true, profile: { mode: 'lockstep', ... } })`는 단일 플레이 싱글 세션을 위한 opt-in 경로다. `mode`가 local이고 lockstep이어야 하며, 한 플레이어만 실행할 때만 허용한다. 가용성 모드는 `strict`여야 한다. 일반 Core와 온라인 RoomSession의 동작은 바꾸지 않는다. 이 경로는 내부 초기 snapshot/byte copy, checkpoint/history 보관, 상태 hash와 매틱 입력 hash, replay/bootstrap/resync 생성을 생략한다. SDK는 `adapter.save()`/`load()`를 자동 호출하지 않지만 앱은 자신의 adapter를 통해 수동 저장/복원을 계속 수행한다. 동일 `runSimulationFrame`·입력/명령 예약 경로를 유지한다. `getStateHash()`는 `undefined`이며 bootstrap, resync 기능은 지원하지 않는다. replay는 `recordReplay: true`일 때만 초기 save 한 번과 실행한 입력을 남긴다. step 실패를 복구할 내부 checkpoint도 없으므로 fatal로 중단한다. 입력 버퍼는 명령 예약·실행과 제한 용량을 위해 계속 유지된다.

초기 snapshot 크기로 전체 ring 예산을 검사하고 실제 state 성장도 매번 검사한다. 예산 초과는 조용한 history 삭제가 아니라 명확한 오류다. sparse checkpoint 간격은 이력·복구 설계와 실측 근거 없이 도입하지 않는다. 최적화는 정확한 결과·hash 동일성과 측정 이득을 함께 요구한다. fixedPoint.mul의 안전한 정수 곱 범위만 빠른 경로를 사용하고 범위 밖과 div는 BigInt 기준을 유지한다.

Nostr 수신 서명 검증은 저렴한 형식·room·recipient·중복 검사를 먼저 수행하고, relay와 sender 키에 관계없이 공유되는 token bucket으로 검증 작업량을 제한한다. 네 자리 room은 발견용 UX이며 비밀번호나 참가 권한 검증이 아니다.

## 검증 기준

위험도에 맞춰 static → unit → determinism → integration → actual browser/RTC/UI 검사를 수행한다. 후보 결과와 최종 검증 범위를 구분하며 runtime fatal이 생기면 해당 후보의 이전 PASS를 무효화한다. 검증 근거는 docs/rollback-migration.md에 기록하고 규칙은 이 문서에만 둔다.

### 설계 참고 자료

용어와 롤백 모델은 공식 [GGPO 소개](https://www.ggpo.net/), [GGRS 0.13 문서](https://docs.rs/ggrs/0.13.0/ggrs/), [세션 설정 문서](https://docs.rs/ggrs/0.13.0/ggrs/struct.SessionBuilder.html)를 참고합니다. 이 라이브러리는 독립적인 브라우저 구현이며, 해당 프로젝트와의 호환성이나 같은 수준의 완성도를 주장하지 않습니다.

Nostr 시그널링은 [NIP-01](https://github.com/nostr-protocol/nips/blob/master/01.md)을 따릅니다. 이벤트 서명은 [BIP-340 Schnorr 서명](https://github.com/bitcoin/bips/blob/master/bip-0340.mediawiki)을 사용하며, 공식 [BIP-340 테스트 벡터](https://github.com/bitcoin/bips/blob/master/bip-0340/test-vectors.csv)를 검증 참고 자료로 사용합니다. 시그널링 키는 짧은 수명으로 사용하고 게임 플레이어 ID와 분리합니다.

## 값 직렬화 capability

Core는 상태·명령을 게임 구조를 모르는 opaque bytes로 취급한다. Adapter는 `createValueCodec`의 `encode/decode` capability를 Has-a로 합성할 수 있으며 기본 binary와 명시적으로 선택하는 JSON이 같은 계약을 제공한다. 값 코덱은 게임 필드/Entity/명령 schema를 정의하지 않는다. 권위 필드의 선택·검증은 Adapter 책임이다. 이후 simulation에 영향을 주는 Cache를 포함해 모든 권위 값을 보존하고 렌더링 전용 값을 제외한다.

binary는 RV version 1 헤더, 타입 태그, little-endian 길이/유한 float64 및 int32 최소 zigzag varint, 유효 UTF-8과 UTF-16 사전순 record key를 사용한다. -0은 0으로 정규화하며 지원하지 않는 값과 비정규 bytes는 거부한다. decode는 크기·깊이·값 개수 한도와 완전한 소비를 검사한다. 형식 변경의 byte hash 차이는 게임 결과 차이의 근거가 아니므로 복원 권위 상태·입력별 최종 결과 동등성과 실제 게임 총 CPU를 함께 검증한다.

바이너리 문자열은 payload별 최초 등록 순서 dictionary를 사용하고 반복 key/value를 최소 varuint 참조로 기록한다. 이전 payload나 cache 상태는 직렬화 결과에 영향을 주지 않으며 중복 literal/미등록 참조를 거부한다. dictionary에도 기존 값 개수·byte 예산을 적용한다.

## N인 방과 전송 토폴로지

`createNostrGroupRoom`은 Core의 현재 참가자 상한 안에서 2~8명의 고정 명단을 구성한다. `playerCount`와 `topology`는 모든 참가자가 일치시켜야 한다. 명단 수집·명단 확인·물리 연결·연결 준비·시작 확인을 구분하고, 누락된 단계 메시지는 정해진 방 수명 안에서 재전송한다. 명단을 확정한 뒤 참가자를 바꾸지 않는다. 참가자 ID는 시그널러의 공개 키이며 명단은 정렬한다. 복구 권위는 명단의 정렬 순서에 의존하지 않고 반환된 `authorityPlayerId`를 명시한다.

`mesh`는 각 참가자가 나머지 모두와 직접 연결한다. `star`는 방장과 각 참가자를 연결하고 방장이 게스트 사이의 바이너리 패킷을 전달한다. 두 방식 모두 게임에는 다른 참가자별 Transport를 제공하며, 입력 예측·확정·롤백·해시·복구를 같은 Core가 수행한다. 스타 방장이 게임의 유일한 시뮬레이션 서버가 되는 것은 아니다. 방장은 중계 패킷을 관찰·변경할 수 있으므로 부정행위 방지 계층을 보장하지 않는다.

스타 전송은 원래 Core 패킷의 최대 16,384바이트를 보존한다. 라우팅 헤더 때문에 커진 물리 프레임은 16,384바이트 이하로 분할한다. 원격 패킷의 세션·발신자·목적지·범위·중복 조각을 검사하고, 호스트는 물리 채널의 상대가 다른 참가자를 사칭하지 못하게 한다. 전달 큐는 기본 5 MiB/4,096프레임, 조립은 32건/512 KiB로 제한한다. 불완전한 조립은 2초 후 버리고 Core의 재전송을 사용한다. 받아들인 중계 패킷은 backpressure 동안 보관하되 큐 한도 또는 10초 전달 대기를 넘기면 명시적으로 방을 실패시킨다. 전송 혼잡을 숨겨 성공으로 보고하지 않는다.

이 고정 `createNostrGroupRoom` API는 진행 중 합류와 방장 승계를 지원하지 않는다. 형성 중 실패 또는 확정 명단의 물리 연결 종료는 부분 명단의 게임을 계속하지 않고 자원을 정리한다. 연결의 일시적인 interruption은 시작 후 기존 Transport/Core 상태를 통해 처리한다. `close()`는 멱등이며 RTC·큐·구독을 정리한다. 종료 통지는 최대 1.5초의 시그널링 정리 유예 안에서 시도하며 전달을 보장하지 않는다.

N인 방은 2인 `createNostrRoom`(`:room-v2`)과 별도 `:group-v1` 시그널링 네임스페이스를 사용해 서로의 방 흐름이 섞이지 않게 한다. N인 연결의 초기 서명 메시지에 맞춰 검증 예산은 초당 `max(16, playerCount*4)`, burst는 `playerCount*4`로 한정한다. 참가자 수가 늘면 연결·서명·입력 복사·스타 중계 비용도 증가하므로 같은 어댑터와 조건에서 토폴로지별로 측정한다.

## 실행과 진단 capability의 소비

createLoop의 자동 frame과 수동 pulse는 같은 시간 누적·pacing·작업량 경계를 사용한다. 소비자는 beforeFrame으로 외부 clock을 연결하고 canAdvance로 경기 시작/종료 같은 애플리케이션 수명주기를 조정하며 onAdvance/render로 확정된 결과를 표현한다. 게임에 별도 accumulator나 따라잡기 알고리즘을 만들지 않는다. 실행이 보류돼도 poll과 render는 계속한다. Core는 롤백과 복구 재실행을 이전 현재 틱까지 동기적으로 완료한다. 시간 예산에 따라 정상 틱을 생략하거나 재실행을 여러 호출로 나누지 않는다.

Synctest.metrics는 라이브러리가 소유하는 검사 틱·재실행 틱·거리·보관 bytes·상태 hash·실패 요약 및 검사 시간을 제공한다. runSyncTest 성공 결과와 실패 error.syncTestMetrics에도 같은 snapshot을 제공한다. 소비자가 자체 검사 엔진이나 카운터를 만들지 않는다. 이 메트릭은 실제 load/resimulation 검사한 입력 구간을 설명하며 온라인 peer 일치·서로 다른 엔진/기기 결정론을 대신 증명하지 않는다. 검사는 추가 저장/재실행 CPU를 사용하므로 소비자는 실행 범위와 발동을 명시해야 한다.

## 동적 room composition

`createRoomSession`은 생성 시 선택한 lockstep(기본)/rollback Core의 fixed roster를 epoch 동안 고정한다. 모드 변경은 새 세션을 생성해야 한다. membership은 실행된 확정 경계에서만 적용하고 rollback의 예측 snapshot을 확정 상태로 배포하지 않는다. 기본 `availability.mode: 'strict'`에서는 epoch가 바뀌어도 canonical 세계, global tick, 미실행 명령 sequence를 유지한다. 기존 참가자 전원이 준비한 tick/hash와 신규 참가자의 checkpoint+확정 suffix 검증이 일치하기 전에는 새 roster의 입력을 실행하지 않는다. membership callback은 rollback 가능한 canonical state만 바꾸며, commit 전 준비 snapshot을 외부 effect로 사용하지 않는다.

`createNostrDynamicRoom`은 ongoing mesh 연결과 room-scoped refresh identity를 소유한다. `createNostrPublicRoom`은 별도 Nostr namespace의 bounded discovery/lease/identity-bound 자리 예약을 조합한다. directory advertisement는 입장 허가나 세계 권위가 아니다. 실제 roster는 RoomSession의 확정 epoch만 따른다. 기존 고정 room과 wire namespace를 섞지 않는다.

정상 coordinator 퇴장은 합의 후 남은 roster로 넘긴다. strict의 partition은 유예 동안 대기하고 복구하지 못하면 명시적으로 실패하며, 독립 선출/무응답 참가자의 임의 no-op 대체를 하지 않는다. 새로고침은 살아 있는 peer의 같은 session에서만 actor를 복구한다. strict의 재접속 donor는 보관 중인 공유 checkpoint와 알려진 입력/command sequence로 검증하고, 전원이 bounded replay/hash를 확인한 뒤 commit한다. 마지막 peer까지 종료된 방은 복구할 수 없다.

### 선택형 가용성 정책

`availability.mode: 'available'`은 **가용성을 우선하며 재결합 때 진행을 버릴 수 있는 정책**이다. 모든 참가자는 같은 config/SDK를 사용한다. strict와 계약 hash가 다르며 혼합 입장은 거절한다. `players`는 마지막 확정 방 명단으로 유지하고 `activePlayers`만 Core 입력 합의 명단으로 사용한다. 무응답은 상태 불일치의 증거가 아니다. visibility 자체도 disconnect로 해석하지 않는다. 새 유효 heartbeat의 도착과 최근 `advance()` 시도 여부를 각각 `silenceMs`, `inputGraceMs`로 관측한다. deadline 뒤 응답하는 부분집합이 freeze된 확정 checkpoint에서 새 Core를 만든다. 빠진 참가자의 입력을 위조하거나 기존 입력을 소급 변경하지 않는다. adapter의 `applyMembership`에는 같은 `players`, 빈 joined/left, 새 `activePlayers`, epoch/coordinator/reason/branch가 들어간다. 게임은 suspended actor의 게임 규칙을 이 경계에서 정의한다.

응답자들은 경계를 동결하고 각자의 **같은 tick/hash** 확인을 직접 교환한다. 마지막 확정 `players.length`의 절반을 넘는 일치가 확인되면 그 snapshot을 선택한다. 응답자끼리의 과반은 전체 명단의 과반으로 부르지 않으며, 다른 tick의 hash와 branch 인원수도 snapshot 과반으로 세지 않는다. 전체 과반이 없으면 마지막 공동 coordinator가 현재 응답·진행 중일 때 그 참가자를 따른다. 그 coordinator가 무응답이거나 pump gap 뒤 복구를 기다리면 활성 donor의 가장 앞선 경계, ID 사전순으로 결정한다. 자동 이관 또는 전원 재결합 경계를 확정하면 공동 coordinator 기준을 갱신한다. 2인에서 coordinator 자체가 멈추면 활성 guest가 단독 진행하고, 멈췄던 coordinator는 복귀 checkpoint를 따라간다.

모든 pump가 clock gap으로 동시에 복귀하면 계속 실행 중이던 donor가 없을 수 있다. 이때는 마지막 확정 방 명단 **전원**이 새 heartbeat로 응답하고 각자 확정 boundary를 보관하며, 적어도 한 복귀 참가자가 `advance()`를 시도할 때만 `all-resume` 경계를 시작한다. 느린 참가자도 보관 상태를 확인하는 투표에 참여할 수 있지만 입력 시도가 없으면 새 active 명단에는 들어가지 않는다. 직접 받은 같은 tick/hash의 전체 명단 과반을 먼저 선택하며, 없으면 가장 앞선 보관 tick을 선택하고 같은 tick의 동률만 공동 coordinator로 푼다. 계속 실행하던 eligible donor가 하나라도 있으면 이 복귀 후보보다 우선한다. 옛 coordinator 한 명의 복귀나 메모리 없는 새 세션을 근거로 독립 복구하지 않는다. 전원 상태 선택 뒤에도 기존 checkpoint 검증·동일 staged hash·commit 절차를 통과해야 한다. 전원 응답이나 보관 상태가 없으면 이 복구 경계의 진행을 보장하지 않는다.

완전한 통신 분할에서는 양쪽 부분집합이 각각 **임시 분기**를 진행할 수 있다. 전역 단일 세계·상호 배제·양쪽 진행 보존을 보장하지 않는다. 재연결하면 응답 경계와 위 기준으로 한 분기를 선택하고 다른 쪽의 실행 결과와 미확정 intent를 버릴 수 있다. 가용성 경계의 global tick은 선택한 donor를 따르므로 패배한 분기의 tick보다 작아질 수 있다. epoch는 관측한 후보 중 최대값 뒤로 증가하지만 고립된 옛 coordinator의 실행을 차단하는 lease가 아니다. Core 데이터마다 session과 별개인 128-bit branch 식별자를 붙여 **재결합 후** 옛 입력을 거른다. 지연된 control sequence도 새 liveness를 만들지 않는다. snapshot hash는 비악의적 peer의 불일치 진단이며 Byzantine 합의나 치트 방지 증명이 아니다.

선택된 donor의 기존 sparse checkpoint+확정 suffix를 동일 bounded bootstrap으로 검증한다. `all-resume`에서는 동결한 현재 확정 상태를 한 번 checkpoint로 저장하고 hash를 확인해 전달하므로, 느린 투표자가 상태를 설치하려고 simulation 속도로 suffix를 재실행할 필요가 없다. 전송 용량·snapshot 검증·정규 왕복·최종 hash를 지키며, 새 membership snapshot을 모든 round 응답자가 준비하고 같은 hash를 확인한 뒤 commit한다. 타임아웃은 후보를 취소·복원하고 관측을 다시 수집하며 무제한 대기 큐를 만들지 않는다. 하나의 동기 step/codec을 선점하지 않는다. active roster 일부가 suspended 상태이면 신규 입장을 `suspended-members`로 거절하며 suspended 자리도 방 용량에 포함한다. 정상 퇴장은 모든 참가자가 응답하는 기존 membership 경계로 처리한다.

`roomOwnerId`는 게임의 방 소유자 식별 정보다. 시뮬레이션 `coordinatorId`의 변경은 그 소유권·관리 권한을 이전하지 않는다. transport의 coordinator는 시뮬레이션 discovery/연결 조정용이며 게임 소유권 권한 모델을 제공하지 않는다. 가용성 commit 뒤 transport는 이미 확정 명단에 속한 같은 session의 서명 identity가 다른 coordinator를 보고하더라도 연결 복구 request/link/resume challenge를 허용할 수 있다. roster 입장·세계 선택은 여전히 RoomSession 경계의 책임이다.

자동 이관은 opt-in `autoTransfer.enabled`로 선택한다. 실제 Core peer RTT·jitter와 비재실행 adapter step CPU의 EMA, 측정 sample 수를 사용한다. 최소 sample·평가 간격·최소 tenure·충분한 score 개선을 만족해야 이관 round를 시작한다. score는 `rtt*rttWeight + jitter*jitterWeight + stepMs*stepWeight`이고 낮을수록 좋다. `stepMs`는 simulation quantum 대비 처리 여유를 판단하는 관측이며 CPU·배터리·FPS·NAT 품질 전체를 추측하지 않는다. 새 coordinator는 같은 검증 checkpoint의 membership commit에서만 확정되며 최소 유지 시간을 다시 시작한다. 모든 수치와 가중치는 config이다.

`createLoop.pulse(timestamp, {render:false})`는 timer의 poll/advance를 수행하고 `loop.render()`는 rAF 표현만 수행한다. `createDeadlineScheduler`는 단일 timer/deadline을 소유한다. 기본 `drop`은 큰 clock gap을 폐기한다. 선택 `defer`는 `maxBacklogTicks`로 wall-clock debt를 제한하고 pulse당 `maxCatchupSteps`를 유지하면서 허용·회복되는 만큼 실제 고정 tick을 순서대로 실행한다. 제한 초과 wall-clock debt는 `onBacklogDrop`에 진단하며 tick ID를 건너뛰지 않는다. 한 pulse가 전체 backlog 한도보다 큰 gap이면 stale debt를 폐기하고 현재 시각에서 다시 시작한다. 숨김은 held input을 해제하고 timing을 reset하며, pause/resume도 게임이 명시적으로 `resetTiming()`을 호출해 그 구간을 따라잡지 않게 한다. 가용성 RoomSession은 `resumeGapMs`를 넘은 pump 복귀 또는 첫 수신부터 낡은 Core 실행을 동결하고 새 checkpoint를 요청한다. 브라우저 throttling·freeze·OS suspend 중 실행을 보장하지 않는다. 장기 CPU 정지/완전 분할에서 전역 진행을 보장하지 않으며 단조 clock, 신뢰할 수 있는 adapter와 결국 전달되는 제어 메시지를 전제로 재결합한다.

상세 API·용량·재시도·검증 범위는 [rollback](./README.md), [transport](../transport/README.md), [비용 측정](./docs/room-session-benchmarks.md)을 따른다. `recordReplay: true`인 RoomSession의 `exportReplay()`는 roster 세대마다 Core replay 구간 하나(`baseTick`·`membershipEpoch` 포함)를 돌려준다. 다음 구간은 roster 변경을 적용한 경계 상태에서 시작하므로 구간 사이 tick이 빌 수 있다. available 가용성과는 함께 쓰지 않는다.

## 즉시 예약과 protocol 3

submitInput은 이벤트에서 명령별 불변 실행 T를 정하고 INPUT_RESERVATION revision을 전송합니다. 열린 held 입력의 수정은 허용하지만 명령의 T/payload는 바꾸지 않습니다. 예약은 rollback 예측에 사용하며 확정 경계는 canonical INPUT만 전진시킵니다. 미래 T는 기다리고 지난 T는 수신 시 기존 rollback 엔진으로 재실행합니다. 완료는 reconciled 이벤트로 알립니다. ACK는 실행 확인이 아닙니다. protocol 1/2와 혼용하지 않으며 소비자는 같은 dist SHA를 고정합니다. [API·네트워크 예약식](./README.md), [실행 주기](../simloop/README.md)를 참고하세요.
