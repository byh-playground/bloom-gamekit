# replay

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-19 확인)

## 언제 쓰나

- rollback 세션이 기록한 경기(`session.exportReplay()`)를 같은 게임 adapter로 **처음부터 다시 실행해 최종 tick·hash를 확인**하고 싶을 때.

- 같은 게임의 여러 버전을 지원하는 관리 도구에서 입력을 탐색하고 검증된 경기를 다시 볼 때.

## 쓰는 모양

쓰는 게임이 아직 없습니다. [rollback 브라우저 시험](../rollback/tests/browser.html)에서 줄였습니다.

```js
import { playReplay } from '../../../dist/replay.js';
const REPLAY = session.exportReplay();
const RESULT = playReplay({ adapter: adapterFor(new Int32Array(8)), replay: REPLAY });
if (RESULT.hash !== REPLAY.hash) throw new Error('replay mismatch');
```

## 쓰지 말아야 할 때

| 이런 일                               | 대신                                                           |
| ------------------------------------- | -------------------------------------------------------------- |
| 저장→불러오기 반복으로 깨지는 틱 찾기 | [deterministic](../deterministic/README.md) `runSyncTestAsync` |
| 리플레이 탐색 UI                      | [debug-tools](../debug-tools/README.md) `ReplayTimeline`       |
| 게임 안 시연 재생                     | [scenario](../scenario/README.md)                              |

## 상세

기존 replay를 같은 게임 adapter로 재생하고 최종 tick/hash를 반환합니다. 기록은 rollback session의 exportReplay()가 소유합니다.

브라우저 API는 `playReplay`, `replayChanges`, `replayTimeline`, `installReplayPlayer`, `decodeGameReplay`입니다. 외부 import가 없는 `dist/replay.js` 하나로 사용할 수 있습니다. 도구 설치나 다른 모듈 초기화는 필요하지 않습니다. 게시 파일을 만드는 Node.js 전용 도구는 `dist/replay-build.mjs`입니다.

기존 rollback-netcode의 동일 함수를 책임별로 이동했습니다. [공개 타입](./index.d.ts), [개발 계약](../rollback/CONTRACT.md), [상세 사용법과 이전](../rollback/docs/api-migration.md)을 따릅니다. 이 모듈은 게임 규칙·권위 상태를 정의하지 않습니다.

## 소유권과 비용

replay는 연속 확정 입력의 기록입니다. 입력은 바뀐 tick만 `inputChanges` 바이트에, 실행된 명령은 `commands`에 담고 `tick`이 기록된 tick 수입니다. RoomSession 구간은 `baseTick`·`membershipEpoch`를 더 갖고, playReplay는 adapter에 그 전역 tick·세대를 그대로 넘깁니다. truncated:true는 기록 예산의 한도로 뒤쪽이 빠졌음을 뜻합니다. replay.hash와 반환 hash를 비교하세요. playReplay는 주어진 adapter를 초기 snapshot으로 load한 뒤 실행하므로 별도 진단 adapter를 쓰거나 호출자가 기존 상태를 보존해야 합니다.

## SDK 버전과 기록 형식

SDK 제품 버전은 내부 공유 version.js 한 곳에서 관리합니다. replay.version은 기존 기록을 그대로 읽기 위한 REPLAY_FORMAT_VERSION 식별자이며 SDK 표시 버전과 분리합니다. simulationVersion은 게임 규칙·snapshot 호환성을 게임이 정의합니다. SDK 버전이 같다는 이유만으로 멀티플레이나 게임 리플레이 호환성을 보장하지 않습니다.

## 입력 탐색

`replayChanges(segment)`는 전체 프레임을 만들지 않고 변경된 입력의 tick, 참가자 순번(player), 입력 바이트(input)를 순서대로 반환합니다. 월드 시간축과 `playReplay`가 같은 형식 판독기를 사용합니다. 직렬화된 바이트는 지표 모듈의 reviveBytes로 복원한 뒤 전달합니다. 입력이 잘리거나 종료 tick 범위를 벗어나면 중단합니다.

## 게임이 제공하는 재생 Worker

버전 선택과 입력 해석은 게임이 맡습니다. 호스트가 선택한 기록 한 건만 전용 Worker에 넘깁니다. 게임은 고정된 시뮬레이터로 최종 상태를 확인한 뒤 렌더러가 사용할 데이터를 반환합니다. 아래는 해당 게임에 맞는 함수를 연결하는 예입니다.

```js
import { installReplayPlayer } from './replay.js';
installReplayPlayer({
    width: 1280,
    height: 720,
    legend: '선수 위치와 점수',
    describe: (event, record) => describeInput(event, record.build),
    async simulate(record) {
        const result = await runMatch(record);
        if (!result.verified) throw Error('hash');
        return result;
    },
    draw: (canvas, result, seconds) => drawCourt(canvas, result, seconds),
});
```

`replayTimeline`은 세션 하나 또는 `segments`를 포함하는 경기의 입력 변화와 명령을 읽습니다. 바이트는 Uint8Array와 지표 모듈의 `$bytes` 형식을 지원합니다. `events`의 각 원소는 경기 시작부터 흐른 초(time), 전역 tick, 구간 안 참가자 순번(player, 1부터), 입력 또는 명령 바이트(data), 명령 여부(action)를 담습니다. `truncated`가 참이면 저장 예산 한도에 의해 끝이 잘린 기록입니다. 시간축은 24시간, 512개 구간, 구간별 64명, 참가자별 틱의 합 100만, 입력과 명령 15만 건까지 읽습니다.

게임이 `timeline(record)`을 직접 제공하면 `describe`와 기본 판독기를 대체합니다. `{ seconds, events, truncated }`를 반환하며 이벤트는 시각순으로 `{ time, tick, action, label }`을 채웁니다. 레이블은 최대 256자입니다. 이 방식으로 자체 기록 형식도 같은 화면에서 탐색합니다.

모든 메시지는 `protocol: 1`과 `type`을 갖습니다. 한 Worker에서 한 경기만 열고 선택을 바꿀 때는 호스트가 Worker를 종료합니다.

| 방향          | type     | 데이터와 시점                                                                                                                                  |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 호스트 → 게임 | open     | record 한 건(id, mode, build, recordedAt, replay). 두 번째 open은 무시합니다.                                                                  |
| 호스트 → 게임 | seek     | seconds. 재현 준비 중에는 마지막 요청을 보관하고 저장된 구간에 맞춥니다.                                                                       |
| 게임 → 호스트 | timeline | seconds, events, truncated. 입력 바이트를 제외하고 표시용 레이블만 전달합니다.                                                                 |
| 게임 → 호스트 | ready    | 재현 성공 후 legend를 전달합니다.                                                                                                              |
| 게임 → 호스트 | frame    | 첫 화면 또는 탐색 결과인 ImageBitmap을 전달합니다. 호스트는 사용한 비트맵을 해제합니다.                                                        |
| 게임 → 호스트 | error    | 시간축 오류는 format, 최종 상태 불일치는 hash, 나머지 재현 오류는 simulation입니다. 상태가 맞지 않으면 시간축은 남고 프레임은 보내지 않습니다. |

메시지 규격 1, 기록의 version, 게임의 simulationVersion, SDK 배포 버전은 각각 독립적으로 관리합니다.

## 게임 고유 기록의 압축

세션이 직접 내보내는 기록에는 기존 `SessionReplayRecorder`를 사용합니다. 게임 고유 형식에는 [metrics](../metrics/README.md)의 `GameReplayRecorder`를 선택합니다.

```js
import { GameReplayRecorder } from './metrics.js';

const recorder = metrics.beginMatch({ mode, matchId, seed, players }, GameReplayRecorder);
// 경기 종료 시 게임이 확정한 초기 상태, 입력과 검증값을 한 번 압축한다.
await recorder.prepare({ initialState, inputs, commands, tick, hash, simulationVersion });
await metrics.recordMatch(recorder, { winner });
```

`prepare`는 일반 JSON과 내부의 `Uint8Array`를 지원합니다. 바이트 배열은 전송 규격의 `{ $bytes: base64 }`로 변환하므로 이 형태를 게임 필드로 쓰지 않습니다. 압축 전 JSON의 UTF-8 크기는 최대 8 MiB, gzip과 base64를 거친 `{ format: 'gamekit-replay-gzip-v1', bytes, data }` 전체는 최대 900,000바이트입니다. 준비 중이거나 이미 성공한 기록은 다시 준비할 수 없습니다. 준비가 완료되기 전에 전송하면 오류가 발생합니다.

`installReplayPlayer`는 이 형식만 시간축 생성 전에 풀어 `timeline`과 `simulate`에 같은 기록을 전달합니다. 개별 진단 도구에서는 `await decodeGameReplay(record.replay)`로 같은 결과를 얻습니다. 길이, gzip, JSON 또는 바이트 인코딩이 손상되면 Worker가 `format` 오류를 보고하고 재생을 중단합니다. 게임은 별도로 시뮬레이션의 호환성, 입력 범위와 최종 검증값을 확인합니다.

## 빌드별 Worker 게시

게임 CI에서 [월드 리플레이 규격 1](https://github.com/byh-playground/bloom-world/blob/main/management/replay.md)에 맞춰 배포 폴더를 갱신합니다. `entry`에는 게임이 번들한 독립 실행 Worker의 코드 문자열 또는 UTF-8 바이트를 넣습니다. 게임과 검증 함수가 사용하는 물리 엔진, 수치 구현과 규칙을 같은 빌드로 고정합니다.

```js
import { publishReplay } from './replay-build.mjs';
import { readFile } from 'node:fs/promises';

await publishReplay({
    directory: new URL('./site/replay/', import.meta.url),
    gameId,
    version,
    firstVersion, // 이 게임이 처음 재생 패키지를 게시한 버전. 이후 릴리스에서도 같은 값이다.
    simulationVersion,
    sdk,
    revision,
    entry: await readFile(workerBundlePath),
});
```

`version`은 수집 세션의 `build`와 같은 제품 버전입니다. `sdk`와 `revision`은 각각 GameKit 배포본과 게임 소스의 40자리 소문자 Git 커밋입니다. 경기 데이터나 관리자 인증 정보는 공개 폴더에 넣지 않습니다.

- **Pages 배포**에서는 `publishReplay`로 준비합니다. 이 함수는 조직의 게임 Pages 주소에서 `replay/manifest.json`과 같은 폴더의 JS 파일을 읽어 경로와 SHA-256을 확인하고, 이전 빌드까지 포함하는 폴더를 만듭니다. 게임의 CI가 이 폴더를 포함해 Pages를 게시합니다. 같은 게임의 게시는 직렬로 실행하세요.
- **최초 도입**에서만 `version === firstVersion`일 때 목록의 404를 허용합니다. 이후에는 목록이 없거나, 다른 게임의 목록이거나, 리디렉션·요청 오류·내용 불일치가 발생하면 게시를 중단합니다.
- **같은 버전 재배포**는 기존 번들 바이트와 `sdk`, `simulationVersion`이 모두 일치할 때만 허용합니다. 기존 `revision`을 유지합니다. 같은 버전의 게임 규칙을 바꾸지 마세요.
- **오프라인 조립과 테스트**는 `firstVersion` 없이 `buildReplay`를 사용합니다. 네트워크 요청 없이 로컬 폴더의 목록과 파일을 검증하며 모든 중복 버전을 거부합니다.

두 함수 모두 파일당 최대 8 MiB의 독립 실행 번들과 최대 1 MiB의 `manifest.json`을 사용합니다. 새 파일을 준비한 뒤 목록을 교체하고 전체 목록을 반환합니다.
