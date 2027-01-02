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

### 연속 동작 검증 (G1/G3 근거, 합격 대리 아님)

게임은 규칙 선언과 **관측값**만 제공한다. 품질 함수나 점수는 전달하지 않는다. 진단 세션에서만 수집기를 열고 정상 코드의 입력 수신, 고정 틱 완료, 실제 화면의 보간 시각/변환, 접촉 매니폴드와 효과 발동 지점에 연결한다. 시뮬 스냅샷을 프레임이라고 다시 보내면 안 된다. 공개 CLI:

```sh
node quality-gate.mjs motion --contract contract.json --trace play.json
```

```js
const rec = createMotionTraceRecorder({ build, run, scenario, input: 'pointer + keys', source: 'browser-play', scene });
rec.input({ t, type: 'move' }); // 실제 입력 시각, ms
rec.sim({ t, tick, entities }); // id → {p:[x,y,z],yaw,…}, 바닥 z, 각도 rad
rec.frame({ t: presentTime, sourceT, entities: presentedWorldPoses }); // 카메라 변환 전, 실제 그려낸 위치
rec.event({ t: actionStartTime, type: 'action-start', action, actor });
rec.contact({ t, action, actor, target }); // 동일 시계 TOI의 실제 충돌체
rec.event({ t, type: 'damage', action, actor, target });
const result = evaluateMotionTrace(contract, rec.snapshot());
```

단위는 게임 좌표, 속도는 초당, 시각/입력/영상은 하나의 원점(ms)을 사용한다. 녹화와 연결하려면 같은 run/build 및 시각을 명시한다. 영상만으로 충돌·물리 정확도를 판정하지 않는다. `scope`에서 motion/contact/transfer/dynamics 적용 여부를 전부 선언하고, 적용되는 항목은 검사할 객체·시작/끝 시간을 claim으로 고정한다. 자세한 실행 가능한 예는 tests/motion.mjs. render time은 실제 프레임마다 달라져야 하며 멈춤/장면 전환은 연속 동작 시나리오의 밖에서 별도로 선언한다. 고의 순간이동은 미리 허용한 reason과 실제 warp 이벤트가 동시에 있어야 한다. 턴제·즉발 판정에 연속 비행을 강제하지 않는다. 센서/매니폴드를 빠짐없이 계측했을 때만 contactCoverage=complete로 둔다. 누락·초과·미관측은 통과가 아니다. 범용 표시 보간 판정은 선형 위치/최단각, 접촉은 수직 원기둥 근사로 한정한다. 다른 표현에 억지로 맞추지 않는다.

`dynamics`는 외력이 알려진 자유비행/등속 구간에서 관측한 위치와 속도에 가속도를 대조한다. 마찰·정지거리, 자발적 게임필·착시, 실제 모바일 GPU 프레임률은 이 판정으로 입증하지 못한다. 게임별 점수·허용치로 숨기지 말고 미측정으로 남긴다.

계약은 expectedBuild·expectedScenario·specRef·specRevision(40/64자리 리비전), 최소 구별 크기 featureSize, 비적용 사유 exclusions로 고정한다. unitPrecision은 최소 구별 크기의 1%보다 클 수 없다. motion은 실제 렌더 cadence(frameMs) 및 maximum source age(maxAgeMs)를, transfer는 tickMs를 제공한다. 접촉 상의 actor/target 공간은 동일 시각 sim 엔티티에서만 읽는다. 비정렬 TOI를 직접 기록할 경우 한 틱의 다른 샘플과 분리한 접촉 전용 관측 구간으로 검증한다. damage는 고유 action과 action-start 이벤트로 연계한다.

전체 게임 판정과 시나리오 판정을 구분한다. scope=false는 **이 시나리오의 검수 범위 밖**일 뿐 게임에 비해당이라는 뜻이 아니다. G1/G3 집계 시 플레이어에게 물리로 표현한 이동/입력→회복, 접지/낙하, 같은 힘·다른 질량, 마찰/정지거리, 타격/회수가 빠졌으면 unmeasuredRequirements에 명시한다. 하나라도 남으면 집계는 통과할 수 없다. 적합하지 않은 장르의 물리 요소는 원본 기획과 제외 사유를 남긴다. 진단 파일은 서명이 아니며 계약·센서 출처를 사람이 검토해야 한다.

dynamics의 impulse-pair 모드는 외력이 하나뿐인 통제된 한 틱에서 동일한 J에 서로 다른 질량 m을 적용했을 때 관측 Δv가 J/m인지 검사한다. 마찰에 따른 정지거리, 전체 반응→회복 구간, 지지면 착지의 전용 자동판정 및 주관적 게임필 평가는 아직 지원하지 않는다. 스냅샷이 쌓였다는 이유로 통과시키지 않는다.

## 소비 게임의 프레젠테이션 경계 정적 검사

게임성 점수와 별개로 [presentation-check.mjs](./presentation-architecture.md)는 선언한 single/online presentation 경계의 AST/import graph 및 raw pose 우회 위험을 검사한다. pin한 dist를 소비 프로젝트 CI에서 직접 실행할 수 있다.
