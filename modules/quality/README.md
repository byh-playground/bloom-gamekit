# quality

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-23 확인)

## 언제 쓰나

- 봇 시뮬레이션 측정값을 공통 밴드와 비교해 재미·밸런스 저점을 판정할 때 (G2).
- 진행도 캡처를 섞어 판정자에게 주고, 세계가 넓어지는 느낌이 정렬로 읽히는지 채점할 때 (캡처 정렬 테스트).

규칙과 수치의 원본은 bloom-reference다. 적용 등급과 게이트 구조는 `rules/quality.md`(QLT-001~012), 밴드 수치는 `quality/bands.json`에 있고, 이 모듈은 입력으로 받아 판정과 리포트만 맡는다. **봇 밴드와 캡처 정렬은 PR 머지 게이트가 아니라 별도 명령·마일스톤 게이트다** (QLT-002, PM-014). 측정 자체(봇 실행, 캡처 수집, 판정)는 게임 쪽 책임이다.

## 쓰는 모양

```js
import { evaluateBands, formatBandReport, shuffleCaptures, scoreCaptureOrder } from '@gamekit/quality';

// bands는 bloom-reference quality/bands.json을 읽어 넘긴다. 복사본을 게임에 두지 않는다.
const report = evaluateBands(bands, {
    metrics: {
        time_to_first_reward_sec: 24,
        meaningful_decision_interval_sec: 5,
        novelty_interval_sec: { early: 180, jam: 60, late: 420 },
        skill_gap: { random: 0.31, reasonable: 0.52, lookahead: 0.68 },
    },
});
console.log(formatBandReport(report)); // 지표별 통과/실패/미측정과 합계

const shuffled = shuffleCaptures(captures, 42); // 시드 고정으로 섞은 id 순서
const score = scoreCaptureOrder(captures, judgedOrder); // confused 구간이 확장 안 읽히는 지점
```

명령줄 도구 `quality-gate`는 dist의 Node 도구로 배포된다.

```sh
node quality-gate.mjs bands --bands bands.json --measurements measurements.json [--json]
node quality-gate.mjs shuffle --captures captures.json --seed 42
node quality-gate.mjs score --captures captures.json --order id1,id2,id3
```

종료 코드는 0 통과, 1 실패·미측정·오류 있음, 2 사용법·입출력 오류다.

## 판정 형태

밴드 형태 네 가지를 모두 다룬다.

- 범위: `{min, max}` 또는 상한만 `{max}`. 경계값은 통과다.
- 2단 상한: `{ideal_max, max}`. 이상 상한을 넘으면 통과하되 리포트에 표시한다.
- 구간별 상한: `{early_max, jam_max, late_max}`. 측정값도 구간별 객체로 준다. 빠진 구간은 미측정이다.
- 순서형: `{order: ['random', 'reasonable', 'lookahead']}`. 단계마다 성과가 strictly 커야 한다.

측정값이 없는 지표는 실패가 아니라 미측정으로 구분한다. 밴드에 없는 측정값은 판정에서 빼고 리포트에 적는다.

## 쓰지 말아야 할 때

- PR 머지 게이트로 걸 때. 별도 명령으로 돌리고 결과를 마일스톤 판단에 쓴다.
- 밴드 수치를 게임이나 이 모듈에 복사해 둘 때. 원본은 bloom-reference `quality/bands.json` 하나다. 게임별 오버라이드는 게임 레포 spec에 기록한다.
- 봇 통과를 재미 보장으로 읽을 때. 봇은 수치로 깨지지 않았음을 볼 뿐이다.
