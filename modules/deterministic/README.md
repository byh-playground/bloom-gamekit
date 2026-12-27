# deterministic

**대표 사례:** [bloom-takraw `src/presentation/impact.js`](https://github.com/byh-playground/bloom-takraw/blob/main/src/presentation/impact.js) (2026-12-19 main 확인)

## 언제 쓰나

- 사용자 브라우저의 종류와 버전이 달라도 같은 입력, 회전, 힘과 신경망 활성화 값을 사용하려면 [고정 수학](#고정-수학)을 씁니다.

- 저장 시점 사이에 일부 슬롯만 바뀌는 체력·재고를 보관하고 롤백할 때 [블록 COW](#블록-cow)를 씁니다.

- 시드 난수(`SeededPRNG`·`statelessRandom`)·고정소수점·바이트 hash(`hashBytes`)를 결정론으로 쓰고 싶을 때.
- 게임 상태를 정규 바이트로 저장·비교하고 싶을 때(`createValueCodec`).
- **저장→불러오기→재실행**으로 결정론이 깨지는 틱을 찾고 싶을 때(`runSyncTestAsync`·`createSyncTestSession`).
- ms로 적은 주기·지속·쿨다운을 틱에 반영하고 싶을 때(`tickTime`). 틱 수를 바꿔도 실제 시간이 그대로입니다. [아래](#ms-시간-값을-틱에-반영-ticktime)

## 쓰는 모양

```js
// bloom-takraw/src/presentation/impact.js (줄임): 틱·sequence로 시드를 만들어 양쪽이 같은 효과 난수
import { SeededPRNG, statelessRandom } from '@gamekit/deterministic';
const rng = new SeededPRNG(statelessRandom(this.seed, (payload.tick * 16 + payload.sequence) >>> 0));
const unit = () => rng.nextUint32() / 4294967296;

// rally-frontier/src/session/game-session.js (줄임): 기록한 입력으로 synctest
const result = await RallyNetcode.runSyncTestAsync({
    adapter,
    players: replay.players,
    inputSize: replay.inputSize,
    tickRate: replay.tickRate,
    initialTick: 0,
    checkDistance: Math.max(1, Math.min(6, core.profile.rollbackWindowTicks)),
    frames,
});
```

## 쓰지 말아야 할 때

| 이런 일                                  | 대신                                                         |
| ---------------------------------------- | ------------------------------------------------------------ |
| 기록한 경기를 처음부터 다시 재생         | [replay](../replay/README.md) `playReplay`                   |
| 온라인 입력 확정·예측·롤백               | [rollback](../rollback/README.md)                            |
| 두 상태에서 고른 필드만 사람이 읽게 비교 | [debug-tools](../debug-tools/README.md) `compareStateFields` |

## 블록 COW

예를 들어 다섯 명의 현재 체력과 보호막은 피격 때 함께 바뀝니다. 두 값을 한 행에 두고, 매 틱 움직이는 위치는 따로 관리합니다. `blockSize: 2`면 슬롯 **[0, 1] [2, 3] [4]** 세 블록입니다. 2번이 피격되면 3번의 값까지 함께 복사합니다. 같은 틱에 3번도 맞으면 이미 복사한 블록을 그대로 씁니다.

```js
import { createCowComponent } from './deterministic.js';

// width는 한 슬롯의 숫자 개수, blockSize는 한 블록의 슬롯 개수입니다.
const vitals = createCowComponent({ capacity: 5, width: 2, blockSize: 2, ArrayType: Uint16Array });
const HP = 0;
const SHIELD = 1;
for (let id = 0; id < 5; id++) {
    vitals.set(id, HP, 100);
    vitals.set(id, SHIELD, 10);
}

// 온라인에서는 SDK의 saveGraph에서 호출합니다. 임시본도 이후 쓰기에서 보호합니다.
const before = vitals.snapshot();
vitals.set(2, SHIELD, 0); // 첫 쓰기에서 2명 × 2필드 × 2바이트 = 8바이트 복사
vitals.set(2, HP, 95);
vitals.set(3, HP, 90); // 같은 블록이므로 추가 복사 없음
console.log(vitals.copiedBlocks, vitals.copiedBytes); // 1, 8

// 서버가 피격을 취소하면 과거 표를 선택하고 올바른 입력으로 다시 진행합니다.
vitals.restore(before);
console.log(vitals.get(2, HP), vitals.get(2, SHIELD)); // 100, 10
vitals.set(4, HP, 80); // 마지막 블록에는 한 명만 있어 4바이트 추가
console.log(vitals.copiedBytes); // 12 (재실행까지 포함한 누적 비용)
```

### 게임에 연결할 때

- `capacity`는 고정 슬롯 수입니다. 슬롯과 필드 번호는 0부터 시작합니다. `get(id)`는 첫 필드를 읽습니다. 기본값은 폭 1, 블록당 32슬롯, `Float64Array`입니다. 정수 배열은 소수점과 범위 밖 값이 변환되므로 게임의 수치 범위에 맞춰 고르세요.
- `snapshot()`과 `restore(handle)`은 상수 시간입니다. 저장·복원 뒤 첫 쓰기에서 블록 참조 목록을 얕게 복사하고, 이후 처음 쓰는 블록마다 숫자를 복사합니다. 같은 값을 써도 복사가 일어납니다. 만료된 핸들을 놓으면 다른 틱과 공유하지 않는 블록을 GC가 회수할 수 있습니다.
- 핸들은 **생성한 컴포넌트에서만** 사용합니다. JSON이나 구조화 복제로 옮기면 복원할 수 없습니다. 전송할 때만 `copyValues(handle)`로 해당 시점의 독립 배열을 얻습니다. 순서는 슬롯 0의 모든 필드, 슬롯 1의 모든 필드 순입니다. 수신 측은 형식과 길이를 검증한 후 같은 배치에 `set`으로 채웁니다.
- 슬롯 재사용 시 생존 여부·세대, 난수와 타이머 등도 같은 시점에 저장하세요. [회복 취소와 중간 합류 예제](../multiplayer/README.md#그래프-스냅샷-어댑터)는 GameKit이 핸들 수명과 확정본 선택을 관리합니다.
- `copiedBytes`와 `copiedBlocks`는 누적값입니다. 한 틱 전후의 차이로 재세요. `byteLength`는 전체 숫자 데이터 크기입니다. 참조 표와 객체, 전송용 복사는 이 수치에 포함되지 않습니다. 매 틱 거의 모든 블록에 쓰면 연속 배열 전체 복사도 비교하세요.

## 상세

순수 난수·고정소수점·값 codec 및 실제 save/load 재실행 진단을 제공합니다. 네트워크나 렌더러를 초기화하지 않습니다.

공개 API: `hashBytes, statelessRandom, SeededPRNG, PseudoRandomDistribution, fixedPoint, ByteBuffer, createValueCodec, binaryCodec, jsonCodec, createSyncTestSession, SyncTestSession, runSyncTest, runSyncTestAsync, DeterminismError, tickTime`. 외부 import가 없는 `dist/deterministic.js` 하나로 사용할 수 있습니다. 도구 설치나 다른 모듈 초기화는 필요하지 않습니다.

기존 rollback-netcode의 동일 함수를 책임별로 이동했습니다. [공개 타입](./index.d.ts), [개발 계약](../rollback/CONTRACT.md), [상세 사용법과 이전](../rollback/docs/api-migration.md)을 따릅니다. 이 모듈은 게임 규칙·권위 상태를 정의하지 않습니다.

## ms 시간 값을 틱에 반영 (tickTime)

시간의 뜻을 가진 값(주기·지속·지연·쿨다운·창)은 ms로 적고 틱 수는 한 곳에서만 정합니다([DEV-035](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#time-in-ms)). **계산 자리마다 누적 코드를 직접 쓰지 말고 이 도우미를 부릅니다.** 같은 누적·이월 규칙을 자리마다 다시 짜면 반올림·0 초기화·부동소수 누적 같은 실수가 자리마다 따로 생깁니다.

```js
import { tickTime } from '@gamekit/deterministic';

const time = tickTime({ tickRate: config.tickRate }); // 틱 수는 여기 한 곳(clockRates() 결과도 그대로 받음)

// 시뮬레이션 틱 본문. 누적값은 모두 state 안의 정수라 스냅샷·롤백·상태 해시에 그대로 들어갑니다.
state.thinkAcc = time.every(state.thinkAcc, ai.intervalMs, think, bot); // AI 판단 66ms마다, 나머지 이월
state.fireAcc = time.everyOnce(state.fireAcc, aimRefreshMs, refreshAim, bot); // 여러 번 들어가도 한 번만

state.dashCooldown = time.advance(state.dashCooldown); // 쿨다운 진행(0에서 멈춤)
if (input.dash && time.done(state.dashCooldown)) {
    dash();
    state.dashCooldown = time.start(dashCooldownMs);
}
state.fuse = time.advance(state.fuse, explode, bomb); // 지연: 끝나는 틱에 한 번 explode(bomb)

// 외부 API가 틱 개수를 요구하는 경계에서만 올림
createSession({ rollbackWindowTicks: time.ceilTicks(profile.rollbackWindowMs) });

// 표시용(소수 가능, 판정에 쓰지 않음)
cooldownLabel.textContent = Math.ceil(time.remainingMs(state.dashCooldown) / 100) / 10 + 's';
```

| 쓰임              | 호출                                                                                                                             | 상태 값                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 반복 주기         | `acc = time.every(acc, periodMs, fn?, arg?)`                                                                                     | 누적값. 처음 0, 늘 `[0, periodMs × tickRate)` |
| 한 번만 도는 주기 | `acc = time.everyOnce(acc, periodMs, fn?, arg?)`                                                                                 | `every`와 같은 값                             |
| 발동 횟수만       | `n = time.fires(acc, periodMs)` 뒤 `acc = time.every(acc, periodMs)`                                                             | 같은 값                                       |
| 지속·지연·쿨다운  | `r = time.start(ms)` → 매 틱 `r = time.advance(r, fn?, arg?)` → `time.done(r)`                                                   | 남은 시간. 0이 끝남·대기                      |
| 조건부 쿨다운     | 매 틱 `acc = time.charge(acc, periodMs)` → 조건이 맞고 `time.charged(acc, periodMs)`면 발동 후 `acc = time.spend(acc, periodMs)` | 누적값. 처음 0, 넘친 시간 이월(한 틱 미만)    |
| 외부 API 경계     | `time.ceilTicks(ms)`                                                                                                             | 틱 개수(올림)                                 |
| 표시·보간         | `time.stepMs`, `time.remainingMs(r)`, `time.elapsedMs(r, totalMs)`, `time.tickToMs(tick)`                                        | 소수 가능                                     |

- **단위**: 누적값의 단위는 ms × tickRate입니다. 한 틱은 이 단위로 늘 1000이라 1000/tickRate가 정수가 아니어도(30Hz면 33.3ms) 정수로만 셉니다. 저장한 누적값은 같은 tickRate에서만 뜻이 같습니다.
- **주기 `every`**: 이번 틱에 주기가 n번 들어가면 `fn(arg)`를 n번 부르고, 0으로 지우지 않고 나머지를 남깁니다. 20Hz에서 66ms는 실행 틱이 2, 3, 4, 6…으로 흩어지고 평균은 66ms입니다. 기본이 "들어간 만큼"인 이유는 이름(66ms마다)이 약속하는 평균 횟수를 지키는 쪽이 이것뿐이라서입니다. 최신 상태만 필요한 갱신은 `everyOnce`로 명시합니다(누적값은 같고 콜백 횟수만 다름). 콜백 없이 횟수만 필요하면(발사 n발) `fires`를 같은 틱의 `every`보다 먼저 부릅니다.
- **지속 `start`·`advance`·`done`**: "남은 시간"으로 셉니다. 0이 "끝남·시작 안 함·다시 쓸 수 있음"을 한 값으로 나타내 활성 플래그가 따로 필요 없고, 길이는 시작하는 자리에만 적습니다. 값이 틱 간격으로 나누어떨어지지 않아도 그 시간을 지난 첫 틱에 끝납니다. 넘친 부분은 버리므로 끝나자마자 다시 시작하는 반복에는 `every`를 씁니다.
- **조건부 쿨다운 `charge`·`charged`·`spend`**: 사거리 안일 때만 공격하는 것처럼 "주기가 됐어도 조건이 맞아야 발동"하는 쿨다운에 씁니다. `advance`는 넘친 시간을 버려서 틱 경계마다 쿨다운이 올림됩니다(10Hz에서 650ms가 늘 700ms, 약 7% 적은 발동). `every`는 조건 없이 매번 발동해서 쓸 수 없습니다. `charge`는 매 틱 한 틱을 채우고(처음 0), `charged`이고 조건이 맞으면 발동한 뒤 `spend`가 주기만큼 빼며 넘친 시간을 다음 쿨다운으로 이월합니다. 650ms는 10Hz에서 7틱, 6틱, 7틱…으로 흩어지고 평균이 650ms입니다. 조건이 안 맞아 오래 기다려도 이월은 한 틱 미만(`periodMs × tickRate + 999`까지)에서 멈춰서 몰아서 쓰는 일이 없습니다. 누적값은 정수이므로 상태 해시에 넣습니다. `spend`는 `charged`가 아니면 `RangeError`입니다.
- **콜백**: `fn(arg)` 형태라 매 틱 클로저를 만들지 않고 모듈 수준 함수와 대상 객체를 넘깁니다. 콜백은 인자를 빼면 진행만 합니다.
- **오류**: tickRate·ms는 정수여야 합니다(주기는 양수, `start`·`ceilTicks`는 0 이상). ms × tickRate가 안전 정수를 넘거나 누적값이 음수·소수면 `RangeError`입니다.
- **경계 올림 `ceilTicks`**: 롤백 창·입력 지연처럼 틱 개수를 요구하는 외부 API에 넘기는 곳에서 한 번만 씁니다. 창이 의도보다 짧아지면 안 되므로 반올림이 아니라 올림입니다. 0번 틱(시각 0)부터 세면 ms 시각을 지난 첫 틱 번호와 같습니다.
- `stepMs`·`remainingMs`·`elapsedMs`·`tickToMs`는 소수를 돌려주므로 화면 표시·보간에만 씁니다.

## 값 codec 형식

`createValueCodec({format, maxBytes, maxDepth, maxEntries, omitUndefined=false})`은 `null`·불리언·유한 숫자·문자열·`Uint8Array`·배열·일반 레코드를 정규(canonical) 바이트로 만듭니다. 바이너리 형식은 여기에 `Int8Array`·`Int16Array`·`Uint16Array`·`Int32Array`·`Uint32Array`·`Float32Array`·`Float64Array`를 받으며 요소는 항상 little-endian으로 씁니다. 격자·수치 배열을 요소별 값으로 풀지 않아 `maxEntries`를 쓰지 않고 `Uint8Array`처럼 한 번의 복사에 가깝게 처리합니다. 실수 요소는 유한해야 하며 `-0`은 `0`으로 정규화됩니다. 디코더는 `-0`·`NaN`·`Infinity` 비트 패턴을 비정규로 거부합니다. `Uint8ClampedArray`와 BigInt 배열은 지원하지 않고, JSON 형식은 어떤 typed array도 받지 않습니다. `omitUndefined:true`이면 값이 `undefined`인 레코드 키를 건너뜁니다(기본은 거부, 배열 항목의 `undefined`는 항상 거부). typed array 태그는 추가 형식이라 이전 SDK의 디코더는 이 태그가 든 payload를 읽지 못합니다. 같은 방에서 SDK 버전이 섞이면 해당 payload를 쓰지 마세요. 기존 payload는 그대로 읽힙니다.

`codec.encode(value)`는 보관할 새 bytes를 돌려주고, `codec.encodeInto(value, out)`는 같은 bytes를 재사용 `ByteBuffer` `out` 끝에 이어 써서 새 배열을 만들지 않습니다(`maxBytes`는 이번 값의 길이에 적용). rollback 어댑터의 `saveInto: (out) => codec.encodeInto(state, out)`에 씁니다. `ByteBuffer`는 `reset()`·`write(bytes)`·`reserve(n)`·`view()`(복사 없는 보기, 다음 쓰기 전까지 유효)·`copy()`(보관용 복사)·`take()`(쓴 범위를 넘기고 새 공간으로 교체, 남는 공간이 1/8보다 크면 복사)를 제공합니다. `bytes` 배열은 자랄 때 바뀌므로 보관하지 않습니다.

## 소유권과 비용

codec은 권위 값을 선택하지 않습니다. 어댑터가 이후 결과에 영향을 주는 모든 값을 선택·검증해야 합니다. Synctest는 실제 공통 frame/StateHistory를 재사용하며 추가 저장·load·재실행 CPU를 사용합니다. 단일 브라우저 검사는 교차 엔진 결정성 증명이 아닙니다.

## Pseudo-random distribution

`PseudoRandomDistribution`은 PRD 성공 확률을 연속 실패 횟수에 따라 `q(n) = min(1, n * C)`로 올립니다. 성공하면 실패 횟수를 0으로 되돌립니다. 각 인스턴스는 초기 실패 횟수를 0으로 시작하므로 첫 시도의 실제 확률은 `C`입니다. `C`는 생존확률 합 `E[T] = Σ P(T > k)`가 `1 / probability`가 되도록 설정 시 수치 계산하고 캐시합니다. `probability`는 장기 평균 성공률이며, 첫 시도나 짧은 구간의 비율이 입력 확률과 같다는 뜻은 아닙니다.

양의 입력 확률은 `0.0001`부터 `1`까지이며, `0`은 항상 실패하는 경계값입니다. `0.0001` 미만은 계수 계산과 대기 분포 준비가 설정 시 오래 걸릴 수 있어 지원하지 않습니다. `0`에서는 난수 스트림을 소비하지 않고 각 요청을 실패 횟수에 더합니다. `1`은 항상 성공하고 실패 횟수를 초기화합니다. 보통 확률은 32-bit 난수 스트림을 입력으로 사용하며, `rollMany(draws)`는 성공 간 실패 구간을 누적분포에서 건너뜁니다. 결과는 추첨 수나 당첨 수를 임의로 자르지 않으며 비용은 성공 횟수와 비례합니다. 따라서 낮은 확률에서 큰 배치의 빈 실패 시도를 건너뛰지만, 성공 수 자체가 많은 배치는 그 횟수만큼 처리합니다. 중앙 확률의 수십억 건을 상수 시간으로 축약하지는 않습니다.

확률 `.02`의 계수는 `0.0006200876164356005`, `.04`의 계수는 `0.002448555471647705`입니다. 이 값은 해당 입력을 각각 평균 대기 시간 50회와 25회로 맞춥니다. 32-bit RNG에서 누적분포를 선택하므로 확률 경계에는 1/2³² 단위의 작은 양자화가 있습니다.

```js
import { PseudoRandomDistribution, SeededPRNG } from './deterministic.js';

const RNG = new SeededPRNG(1234);
const CRITICAL_HITS = new PseudoRandomDistribution({ probability: 0.02, rng: RNG });
const HIT = CRITICAL_HITS.roll();
const HIT_COUNT = CRITICAL_HITS.rollMany(1000000);
const SAVE = {
    prngState: RNG.state,
    criticalHits: CRITICAL_HITS.capture(),
};
```

`capture()`에는 입력 확률, 연속 실패 횟수, 다음 성공까지의 대기 시도가 들어갑니다. 이 상태와 함께 호출자가 소유한 `SeededPRNG.state`도 저장해야 재현 가능합니다. `restore()`는 난수 스트림을 변경하지 않습니다. `setProbability()`는 실패 횟수를 보존하고 아직 진행 중인 대기만 폐기해 새 확률에서 현재 실패 횟수 조건으로 다시 추출합니다. 실패 이력을 지우려면 `reset()`을 명시적으로 호출합니다. 일반/이벤트처럼 서로 다른 확률 흐름은 별도의 PRNG와 PRD 인스턴스로 나눌 수 있습니다.

### 예산형 재개 job

`rollMany(draws)`는 기존과 같이 한 번의 동기 호출에서 전체 배치를 끝냅니다. 큰 배치를 여러 게임 tick으로 나누려면 `createRollJob(draws)`를 사용합니다. `step(maxUnits)`는 성공 간격 평가를 최대 `maxUnits`회 수행하고 현재까지의 성공 누계와 남은 추첨 수를 반환합니다. job은 당첨 개별 기록을 만들지 않습니다.

```js
const RNG = new SeededPRNG(0x51f15e);
const CRITICAL_HITS = new PseudoRandomDistribution({ probability: 0.02, rng: RNG });
const JOB = CRITICAL_HITS.createRollJob(36_768_468_716);

SCHEDULER.enqueue({
    key: 'farm:stage-61-drops',
    step({ maxUnits }) {
        const PROGRESS = JOB.step(maxUnits);
        return {
            done: PROGRESS.done,
            unitsUsed: PROGRESS.unitsUsed,
            result: PROGRESS.done ? PROGRESS.successes : undefined,
        };
    },
    onComplete({ result }) {
        applyAggregateRewards(result);
    },
});
```

각 작업 단위는 성공까지의 wait 분포를 한 번 평가합니다. 확률이 0 또는 1이면 전체 구간을 O(1)로 처리하고, 그 외에는 uint32 난수를 최대 하나 소비해 사전 계산된 누적분포에서 이진 탐색합니다. 누적분포 임계값은 서로 다른 uint32 정수이므로 이진 탐색 비교는 작업 단위당 최대 32회입니다. 마지막의 미완성 성공 간격도 작업 단위 하나를 사용합니다. 따라서 `unitsUsed`는 호출 예산을 넘지 않고 성공 건수만 반환합니다.

job을 중단하기 전에 `JOB.capture()` 결과를 게임 저장 상태에 원자적으로 기록합니다. snapshot은 버전, 전체·처리·잔여 trial, 누적 성공 수, PRD state, `rngState`만 포함합니다. 재개 시 새 `SeededPRNG`와 PRD를 만든 뒤 `restoreRollJob(snapshot)`을 호출하면 RNG 진행과 PRD 상태를 함께 복원합니다. snapshot은 일반 JSON 직렬화가 가능하며 범위와 trial 카운터를 복원 시 검증합니다. 재개 API는 RNG에 쓰기 가능한 own `state` 속성을 요구하므로 `SeededPRNG`를 사용해야 합니다. 일반 `roll()`/`rollMany()`는 기존처럼 `nextUint32()`만 구현한 RNG도 계속 받을 수 있습니다.

job이 살아 있는 동안 해당 PRD의 직접 `roll()`, `rollMany()`, `reset()`, `setProbability()`와 별도 `capture()`/`restore()`는 거부됩니다. caller-owned RNG도 job 전용으로 두고 다른 코드에서 소비하지 마세요. snapshot을 저장한 뒤 `dispose()`하면 현재 PRD/RNG 위치를 보존하면서 job 점유만 해제합니다. chunk 크기는 같은 RNG 순서를 이어가므로 총 성공 수와 최종 PRD/RNG state를 바꾸지 않습니다.

bounded step은 한 호출의 동기 점유 시간을 제한하지만 총 계산량을 줄이지는 않습니다. stage 61의 `36,768,468,716`회 추첨은 입력 평균 2%에서 약 `735,369,374`개 성공 간격 평가를 요구합니다. 보수적 상한으로 이진 탐색 비교만 약 `23,531,819,978`회(약 235억 회)까지 발생할 수 있어, 여러 tick에 나눠도 완료 시간은 매우 깁니다. Farm은 필요한 총 시도를 줄이거나 취소·진행 저장을 게임 정책으로 다뤄야 합니다. 추첨 수나 성공 수 cap, 근사 분포는 적용하지 않습니다.

## 상태 그래프 코덱과 복제본 하네스

공유 참조·순환·Map·Set이 있는 월드 상태는 `encodeStateGraph`/`decodeStateGraph`(문자열 형태 `stringifyStateGraph`/`parseStateGraph`)로 체크포인트를 만듭니다. 참조 동일성이 복원되고, 키 정렬 정규 인코딩이라 같은 상태는 같은 문자열이 되어 디싱크 해시 입력으로 쓸 수 있습니다. 참조를 ID로 끊는 게임은 `createValueCodec`로 충분합니다.

동적 멤버십 복제본 동등성은 `runReplicaEquivalence`(두 복제본에 같은 명령·멤버십 이벤트 적용, 첫 차이 틱·경로 보고)와 `runRestoreEquivalence`(체크포인트 복원 후 궤적 연속성)로 검사합니다. 결정론 규칙 전체는 [결정론 시뮬레이션 규칙](../../project/docs/determinism-rules.md)을 봅니다.

## 고정 수학

발배구 0.31.23의 한 경기에서 Chromium 156과 Chrome 159의 `Math.tanh` 반환값 차이가 최종 상태를 바꿨습니다. 별도 합성 경기에서는 51틱에 발차기 동작의 오차가 물리에 전달됐습니다. 사용자의 브라우저 종류와 자동 업데이트 시점을 통제할 수 없어 입력 방향의 `atan2`, 신경망 활성화, 힘과 회전에 쓰는 함수도 함께 고정합니다(DEV-041). 과거 경기의 수치 표를 새 구현에 사용하지 않습니다.

```js
import { deterministicMath as M, DETERMINISTIC_MATH_VERSION } from './deterministic.js';
const YAW = M.atan2(dy, dx);
const THROTTLE = M.tanh(strength);
const SPEED = M.pow(distance, 1.5);
```

연산 버전은 문자열 `'1'`입니다. 게임의 시뮬레이션 버전과 함께 저장하고 대전·재생 때 대조합니다. 서로 다른 버전끼리는 대전하지 않습니다. 이전 경기는 당시 빌드로만 재현합니다. Number를 입력하고, 거듭제곱 연산자 대신 `M.pow` 또는 제곱의 경우 곱셈을 씁니다. 전역 Math는 바꾸지 않으며 난수는 `SeededPRNG`로 생성합니다. 표시 전용 효과와 카메라에는 적용하지 않습니다. 물리 엔진 자체는 고정 배포본과 옵션을 사용하고 엔진 내부의 결정론 보장 조건은 따로 검증합니다.

삼각·역삼각·쌍곡·지수·로그·거듭제곱·세제곱근·길이 함수 22개는 [@hopple/deterministic 0.1.0](https://www.npmjs.com/package/@hopple/deterministic/v/0.1.0)의 msun 계열 순수 JavaScript 구현을 사용합니다. 기본 산술과 sqrt, 반올림, 정수 함수는 브라우저 기본 연산을 유지합니다. 패키지의 전역 설치와 난수 코드 없이 필요한 함수와 MIT·Sun 고지만 포함합니다. `npm run math:generate`로 생성하고 `npm run check`로 원본 잠금과 생성물 일치를 확인합니다.

`npm run build` 후 `node modules/deterministic/tests/math.browser.mjs`로 Node와 Chromium·Firefox의 전용 Worker에서 같은 조향 입력 720틱을 매 틱 비교합니다. `GAMEKIT_CHROME`에 별도 실행 파일을 지정하면 해당 버전도 검사합니다. 연산 버전 1의 1·51·360·720틱 해시는 1788726901, 1231779995, 1021889069, 4105548619입니다. 이 시나리오는 입력과 운동 모듈을 검증합니다. 소비 게임의 실제 리플레이는 각 게임에서 검사하세요.
