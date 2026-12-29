# Motion Matching · 동작 선택과 자세 복원

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-27 확인)

## 언제 쓰나

[오프라인 학습](../motion-training/README.md)으로 생성한 controller.json을 고정 틱에서 실행합니다. [외부 소비 시나리오](./tests/controller.e2e.mjs)와 [태권도 관절 구동](./examples/rig.js)을 참고하세요.

## 쓰는 모양

```js
import { createMotionActor } from './motion-matching.js';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

await RAPIER.init();
const MODEL = await (await fetch('./controller.json')).json();
const WORLD = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
WORLD.timestep = 1 / MODEL.driveHz;
const ACTOR = createMotionActor({ model: MODEL, world: WORLD, three: THREE, rapier: RAPIER });
ACTOR.start([0.8]); // 목표가 하나인 경우
function tick() {
    const FRAME = ACTOR.step();
    WORLD.step();
    return { done: FRAME.done, pose: ACTOR.read() };
}
```

게임 시뮬레이션 워커가 모든 캐릭터의 step을 호출하고 월드는 한 번만 전진합니다. 기본 모델은 step에 같은 규격의 목표 배열을 넣으면 진행 중 목표가 갱신됩니다. 다른 기술을 다시 고르려면 start를 호출합니다. 튜닝 생략 시 월드 주기를 직접 지정합니다(예시 120Hz). setRoot(위치, 회전)는 목표 좌표계만 갱신합니다. read는 그 좌표계의 실제 자세를 반환합니다. 제거할 때 actor.dispose(), 월드 종료 시 world.free()를 호출하세요.

다른 엔진은 `createMotionController(model)`의 start(goal, pose)와 step(dtMs, pose, goal)을 사용합니다. 기본 모델에 실제 자세를 주면 압축한 상태를 feedback 비율만큼 다음 추론에 반영합니다. 커스텀 제어기는 createMotionRig와 driveMotionRig만 사용할 수 있습니다. Rapier·Three는 소비자가 주입합니다. 자동 충돌층 설정, 점프·득점·넘어짐 등은 게임 규칙에 맞춰 설정하세요.

선택형 `phaseLocked` 모델은 start에서 가장 가까운 목표를 고정합니다. 진행 중에는 목표와 자세 피드백을 신경망에 반영하지 않습니다. 물리 구동은 계속 실제 강체를 추적합니다. [학습 조건](../motion-training/README.md)을 확인하세요.

### 접촉 시점에 맞춰 원본 궤적을 따라가기

목표가 움직이는 동안 손이나 발이 원본 궤적만 따라가면 표적을 놓칠 수 있습니다. `MotionTrack`은 원본에서 선택한 프레임을 게임의 접촉 시점에 맞춥니다. 손이 닿는 순간에는 원래 IK 목표를 쓰고, 그 앞뒤 구간에서만 원본의 모양을 섞을 수 있습니다. [외부 소비 시나리오](./tests/controller.e2e.mjs)는 팔을 뻗으며 한 바퀴 도는 동작을 두 가지 접촉 시점으로 재생하고 이전 시점으로 되돌립니다.

```js
import { MotionTrack } from './motion-matching.js';
import * as THREE from 'three';

// 오프라인에서 7개 수치(x, y, z, qx, qy, qz, qw)씩 나열한 전신 자세를 변환합니다.
const rows = MotionTrack.bake({
    frames,
    three: THREE,
    root: 0,
    torso: 1,
    effector: 2,
    support: 3,
    halfSteps: 12,
    filterRadius: 2,
});

// 게임에는 rows만 저장합니다. 재생기는 시간이나 이전 표본을 저장하지 않습니다.
const track = new MotionTrack(rows);
const sample = track.sample(phase, contact);
const aim = MotionTrack.weight(sample.progress, 0.6, 0.9, 1.05, 1.3);
const blend = MotionTrack.weight(phase, 0, 0.15, 0.8, 1);
const yaw = track.blendYaw(phase, baseYaw, sample.yaw, blend, 0.75);
MotionTrack.warpReach(target, sample, blend * (1 - aim), 1, rootHeight + sample.y, side);
```

- 입력은 Y축이 위, +X가 정면인 미터 단위의 전신 자세 3개 이상입니다. 네 인덱스는 기준 몸체, 몸통, 움직일 끝점, 지지 부위를 가리킵니다. 기준 프레임은 기본적으로 끝점의 월드 높이가 가장 큰 첫 프레임입니다. 실제 접촉이 최고점과 다르면 `anchorFrame`에 원본 프레임 번호(0부터 시작하는 정수)를 지정하세요. 기준 몸체에서 그때의 끝점으로 향하는 수평선을 +X에 맞춥니다.
- `halfSteps`는 기준 프레임 전후 각각의 구간 수입니다. 예시에서는 25행을 만들며, 각 행은 원본의 가장 가까운 프레임에서 앞뒤 `filterRadius`개까지 평균해서 반올림합니다. 양끝에서는 존재하는 프레임만 사용합니다.
- 행 순서는 회전이 이어지는 기준 몸체의 yaw, 몸통 기울기(밀리라디안), 기준 몸체에 대한 끝점과 지지 부위의 상대 위치 XYZ, 지지 부위 월드 높이, 최초 자세 대비 기준 몸체 상승량(밀리미터)입니다. 생성자가 행을 복사합니다.
- `sample(phase, contact)`는 진행률 0~1에서 양 끝을 제외한 `contact`를 가운데 행에 맞추고 선형 보간합니다. `progress`는 `phase / contact`이므로 접촉 후에는 1을 넘습니다. `yaw`, `lean`은 라디안, `x/y/z`, `supportX/Y/Z`, `supportHeight`, `rise`는 미터입니다.
- `weight(t, enter, full, release, exit)`는 진입부터 최대까지 부드럽게 증가하고 해제부터 종료까지 감소합니다. `blendYaw`의 마지막 인수는 완전한 한 바퀴를 보존할 때만 지정합니다. 그 시점이 지나면 최종 yaw의 부호를 따라 기준 각도에 한 바퀴를 더합니다.
- `warpReach`는 전달한 `target`의 XYZ를 직접 갱신합니다. 목표는 순서대로 끝점 X × 거리 배율, 호출자가 정한 높이, 끝점 Z × 방향 부호(±1)입니다. 혼합량 0은 기존 목표, 1은 원본을 변형한 목표입니다. 표적 탐색과 접촉 판정은 게임에 남습니다.

### 기존 클립 API

```js
import { createMatcher } from '@gamekit/motion-matching';
const MATCH = createMatcher(model);
const CANDIDATES = MATCH.rank(query);
const NEXT = MATCH.advance(CANDIDATES[0], remainingMs, dtMs);
const POSE = MATCH.sample(NEXT);
```

모델은 한 번 로드하고 변경하지 않습니다. 입력은 model.features 순서, 자세는 model.channels 순서입니다. rank는 점수 내림차순이며 동점이면 클립 순서입니다. score는 확률이 아닙니다. 매 틱 advance가 반환한 id와 phase를 저장합니다. 진행률 1이 끝입니다. 목표, 좌우 선택, 물리 상태까지 게임에서 저장하세요.

## 쓰지 말아야 할 때

월드 전진과 충돌 규칙, 득점, 입력 변환은 게임이 소유합니다. 발배구의 기존 2개 은닉층 모델은 이 형식과 다릅니다.

## 동작 신경망 연구소

[실행](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/motion-lab.html) · [외부 학습](../motion-training/README.md) · [추론 예제](./examples/taekwondo.js)

미트를 클릭하면 양발과 네 기술의 점수를 비교해 한 발을 선택합니다. 위에서 보면 궤적 차이가 보입니다. 충격을 주고 잔차 제어와 재검색을 전환하세요. 재검색은 준비 구간에 한 번만, 같은 발에서 수행합니다. 재검색은 항상 유리하지 않습니다. 연구소는 매번 기본 자세에서 시작하며 입력 후 한 동작을 워커에서 120 Hz로 계산합니다. 연속 겨루기나 자립 균형은 평가하지 않습니다.

`createLatentMatcher(model)`의 project(query)는 score와 state, advance(state, condition)는 새 state, sample(state)는 자세 배열을 반환합니다. 조건 배열과 재검색 시점은 게임이 정의합니다. `createMotionNetwork(net, inputs, outputs)`는 표준화와 단일 tanh 은닉층, 선형 출력으로 구성된 모델의 추론 함수를 만듭니다. 연구소 strike.json에는 신경망 파라미터와 규격만 들어갑니다. 별도 기술 목록에 이름과 시간 정보가 남습니다.

### 독립 벤치

루트 `npm run benchmark:motion` 또는 `npm run benchmark:motion -- strike.json 95481`. 같은 시드의 100가지 목표와 좌우 하중에 동일한 가중치를 사용합니다.

- pad와 move는 고정·이동 센서입니다. 중심의 최소 거리와 접촉을 구분하고 기준 진행률 ±0.07 이내 접촉을 valid로 기록합니다. actions는 실제 선택된 기술·발 조합 수입니다.
- ball과 aim은 중력 없이 횡이동하는 0.32 kg 공입니다. 방향 점수를 끈 경우와 켠 경우를 비교합니다. forward는 종료 시 전방 속도 1 m/s 초과입니다. 강체 간 중심 거리는 미트 오차와 직접 비교하지 않습니다.
- open, control, loop는 각각 기본 자세 보조, 잔차 추가, 재검색 추가입니다. 충격 후 24스텝 동안 가슴의 좌우 목표 추종 RMS를 측정합니다. 모든 조건에 위치·각속도 보조가 남습니다.
- p95Ms는 전체 시도에 대한 CPU 경과 시간입니다. 순수 상태 전진과 디코딩은 별도로 20회 평균의 P95를 출력합니다. 실기기 프레임 시간은 별도입니다.

### 실험 결과와 한계

연구소 하단에서 7개 조건을 같은 모델로 다시 실행할 수 있습니다. Node 벤치는 추가로 다리 총길이를 유지한 44:56, 56:44 비율을 확인합니다.

시드 918627, Node 24.24.0 기준 100회씩 실행했습니다. 고정 미트 100회와 이동 미트 99회에 접촉했습니다. 공은 전방 속도 기준 통과가 77회에서 99회로 늘었으나 기술·발 조합은 8개에서 4개로 줄었습니다. 잔차 제어가 몸통 RMS를 1.48 cm에서 1.00 cm로 줄였습니다. 재검색은 26회 기술을 바꾸면서 발 평균 오차를 1.33 cm에서 1.40 cm로 늘려 실험 옵션으로 남겼습니다. 두 다리 비율 모두 고정 미트에 100회 접촉했으나 각각 한 번 지지발이 떨어졌습니다. 다른 종목이나 상체 동작의 전이는 검증하지 않았습니다.

## [태권도 자유 연습](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/taekwondo.html)

WASD로 이동하고 Space로 점프합니다. 샌드백에서 원하는 높이를 클릭하세요. 모바일에서는 왼쪽 스틱과 점프 버튼을 쓰고 목표를 탭합니다. R은 초기화, P는 일시 정지입니다.

[연습장](./examples/dojang/simulation.js)은 연구소의 strike.json을 그대로 사용합니다. 좌우 발과 네 기술의 점수를 비교하고, 매 틱 목표와 예상 높이를 반영해 잠재 상태를 갱신합니다. 신체는 Rapier 관절과 힘으로 구동하고 몸통의 측면 오차와 변화율을 보정망에 입력합니다. 적중 수는 공격하는 발이 접근하면서 샌드백에 닿은 횟수입니다. 조준한 점과의 오차는 점수에 반영하지 않습니다.

### 이동과 착지 학습 재현

저장소 루트에서 Python과 NumPy로 실행합니다. 학습기와 교사 데이터는 브라우저에 포함되지 않습니다.

```sh
python modules/motion-training/scripts/footwork.py > modules/motion-matching/examples/dojang/footwork.json
npx prettier --write modules/motion-matching/examples/dojang/footwork.json
node modules/motion-matching/tests/footwork.bench.mjs
node modules/motion-matching/tests/dojang.mjs
```

세 신경망은 수식으로 생성한 교사 표본을 각각 48,000개 사용합니다. 기본 학습은 망마다 Adam 6,500회입니다. 첫 번째 인수로 반복 횟수를 바꿀 수 있습니다.

- 이동망은 축별 속도 오차, 체공 여부, 점프 입력, 속력, 몸통 쏠림으로 속도 변화와 이륙 속도를 추정합니다.
- 보행망은 발별 위상과 속도, 높이로 발의 위치와 접지 가중치, 몸통의 회전을 냅니다. 접지 가중치에 따라 디딘 발의 월드 좌표를 유지합니다.
- 균형망은 착지 후 160ms 동안 골반과 이동 기준점의 3축 위치·속도 차이, 몸통의 앞뒤 쏠림과 남은 회복 시간을 받아 3축 위치 보정량과 몸통 기울기를 냅니다. 발차기 준비부터 회수까지 진행률로 두 자세를 섞습니다.

중력, 지면 판정, 관절 제어, 발 고정과 전환 가중치는 시뮬레이션이 담당합니다. 독립적인 이족 보행을 강화학습한 모델은 아닙니다.

벤치는 120Hz에서 8방향 이동 중 연속 두 틱 모두 발 중심 높이가 8.3cm 미만인 표본의 수평 속도를 측정합니다. 실제 접촉 여부와 다를 수 있습니다. 점프 시 횡이동 입력 3가지와 공중 공격 시점 4가지를 조합합니다. 착지부터 104틱째 재공격 직전까지 골반과 이동 기준점 사이의 수평 거리, 골반 수직 속도의 실효값을 측정합니다. 재공격 직전 수평 4cm, 높이 2.5cm 오차 이내로 연속 유지한 시간을 함께 기록합니다.

### 발 고정과 외부 충격

연습장에서 Q 또는 충격 버튼을 누르면 상체에 총 440 N·s 충격량을 8틱에 나누어 줍니다. 누를 때마다 방향이 90도씩 바뀝니다. 충격 중 클릭하면 가장 최근 목표 하나를 기억하고 다시 찰 수 있을 때 실행합니다.

- 발 고정망은 발마다 직전 월드 좌표와 새 발목 목표의 차이, 접지 추정치, 이동 속력, 높이, 공격 가중치를 받아 유지할 변위를 예측합니다. 양방향 예측의 차를 사용해 정지 상태의 누적 편향을 줄입니다.
- 전환망은 공격 진행률, 속력, 체공 여부, 불안정도에서 공격 자세 비중과 다음 동작으로 넘어갈 준비도를 추정합니다.
- 충격 대응망은 골반과 몸통의 목표 대비 오차, 몸통 상대 속도 및 체공 여부로 자세 보정량과 불안정도를 추정합니다. 전체 수평 운동량의 변화가 13 N·s를 넘으면 24틱 동안 추론합니다. 충격 버튼을 누른 방향은 신경망에 제공하지 않습니다.

고정 틱, 충격 감지, 공격 대기 조건, 관절 구동은 시뮬레이션 규칙입니다. 강한 충격을 받으면 아래 회복 제어기가 기준점을 옮깁니다. 신경망은 [오프라인 교사](../motion-training/scripts/reaction.py)가 생성한 60,000개 표본을 각각 7,000회 미니배치로 학습합니다.

```sh
python modules/motion-training/scripts/reaction.py > modules/motion-matching/examples/dojang/reaction.json
npx prettier --write modules/motion-matching/examples/dojang/reaction.json
node modules/motion-matching/tests/reaction.bench.mjs
```

8방향 × 3세기 충격을 준 뒤 300ms 동안 상체의 최대 수평 변위를 측정합니다. 회복 시간은 충격 시작부터 몸통과 골반이 모두 기준 위치 수평 2.5cm 안에 들어와 다음 입력까지 유지한 첫 시점입니다. 별도로 준비·타격·착지 중 충격 후 50ms에 다시 클릭해 24회 재공격을 확인합니다.

### 회복 스텝과 기상

Q는 440 N·s, E는 780 N·s를 상체에 전달합니다. 충격 중 샌드백을 클릭하면 마지막 목표를 기억합니다. 회복 후 사거리 밖에 있으면 샌드백 쪽으로 걸어가서 찹니다. WASD를 누르면 자동 접근을 멈춥니다. 공격 입력이 없으면 회복한 자리에 남습니다.

1. [회복 제어기](./examples/dojang/recovery.js)는 7~8틱간 측정한 수평 운동량 변화와 이동 속도, 높이로 스텝 여부, 지지 상실 여부와 이동 거리를 예측합니다. 딛는 순서는 두 발의 실제 위치로 정합니다.
2. 지지를 잃으면 자세 구동을 풀고 관절과 중력으로 넘어집니다. 이때 골반이 이동 기준점이 됩니다. 골반·상체·머리 중 하나가 바닥에 닿고 골반이 충분히 낮아져야 기상할 수 있습니다.
3. 기상망은 무릎을 접고 상체를 기울이는 목표를 만듭니다. 진행 속도와 기상 시작 여부는 골반 높이와 속도, 몸통 기울기와 회전 속도, 발 높이로 학습했습니다. 기상 중에는 기존 관절 구동기가 자세를 보조합니다. 자유 보행 전체를 강화학습한 모델은 아닙니다.

재현할 때는 다음 순서대로 실행합니다. 첫 단계는 망마다 합성 교사 표본 64,000개, 7,000회 미니배치를 사용합니다. 둘째 단계는 48개 시뮬레이션에서 고정 속도로 수집한 자세에 교사 점수를 붙여 4,400회 학습합니다.

```sh
python modules/motion-training/scripts/recover.py > modules/motion-matching/examples/dojang/recover.json
node modules/motion-matching/tests/collect-pace.mjs | python modules/motion-training/scripts/pace.py > pace.tmp.json
mv pace.tmp.json modules/motion-matching/examples/dojang/pace.json
npx prettier --write modules/motion-matching/examples/dojang/{recover,pace}.json
node modules/motion-matching/tests/recovery.bench.mjs
```

벤치는 8방향 스텝에서 한쪽 발이 뜨고 반대쪽 발이 지면 가까이에 남는지 확인합니다. 정지·횡이동·점프·발차기 중 8방향 강타에서는 바닥 접촉, 다시 선 자세, 예약한 공격의 실제 적중까지 검증합니다. 기상 시간은 충격 시작부터 골반 높이 85cm와 상체 높이 105cm를 넘겨 자세 안정 단계에 들어갈 때까지입니다. 사거리 복귀와 타격 시간은 제외합니다.
