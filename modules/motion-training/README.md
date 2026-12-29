# Motion Training · 동작 신경망 학습

**대표 사례:** [bloom-taekwondo `training/train.mjs`](https://github.com/byh-playground/bloom-taekwondo/blob/main/training/train.mjs) (2026-12-27 main 확인)

## 언제 쓰나

게임별 골격과 동작을 JSON으로 주면 Node에서 자세 압축, 동작 선택, 진행, 복원과 물리 구동값 평가를 실행합니다. [두 골격을 학습하고 검증하는 소비 코드](../motion-matching/tests/controller.e2e.mjs)는 배포 파일만 가져옵니다.

## 쓰는 모양

```js
import { trainMotionController, tuneMotionDrive } from './motion-training.js';
import { createMotionActor } from './motion-matching.js';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync, writeFileSync } from 'node:fs';

await RAPIER.init();
const DATA = JSON.parse(readFileSync('motion.json', 'utf8'));
const MODEL = trainMotionController(DATA);
const RESULT = tuneMotionDrive(MODEL, {
    clips: DATA.clips,
    three: THREE,
    rapier: RAPIER,
    createActor: createMotionActor,
});
writeFileSync('controller.json', JSON.stringify(RESULT.model));
```

### 입력 규격

- 매 프레임은 캐릭터 기준 좌표로 나타낸 골격 순서의 평탄한 숫자 배열입니다. 몸체 하나마다 중심 x, y, z(m), 단위 쿼터니언 x, y, z, w를 넣습니다. 부모 상대 회전은 먼저 순기구학으로 변환합니다.
- `rig`는 1~72개 캡슐입니다. 각 항목에는 고유 name, 먼저 나온 부모의 인덱스 parent(루트는 -1), 관절 위치 anchor[3], 초기 자세 rest[7], 길이 length, 반지름 radius, 질량 mass(kg)를 지정합니다. 로컬 길이 방향은 +Y입니다. 선택 항목은 Rapier 충돌 groups와 friction입니다.
- `goals`는 목표 축 이름 배열입니다. `clips`의 각 항목은 기술 이름 id, goals 순서의 숫자 배열 goal, durationMs, 등간격 frames(3개 이상)입니다. 동일 기술에 여러 목표를 제공하면 연속 목표를 학습할 수 있습니다. 다른 골격은 다시 학습합니다.
- 기본 선택 점수는 목표 간 음의 제곱 거리입니다. `trainMotionController(DATA, { reward({goal,example,pose,state,rig}) { return ... } })`로 바꿉니다. pose는 현재 자세, state는 그 잠재 벡터입니다. 보상은 클수록 좋습니다. seed, width, lambda, latentSize, feedback을 설정할 수 있습니다.
- `tuneMotionDrive`는 구동 후보마다 Rapier 월드를 새로 만들어 재생합니다. 기본 점수는 강체 중심 오차의 음의 평균 제곱입니다. `setup({world,actor,example})`에서 지형을 설치하고 선택적으로 매 틱 물리 실행 전 콜백을 반환합니다. `reward({actual,expected,frame,example,choice,tick,world,actor})`로 접촉이나 비용을 채점합니다. 튜닝용 clips와 최종 검증 데이터는 분리하세요.

PCA와 고정 tanh 특징, 동작별 시간 특징, 릿지 회귀를 씁니다. 투영망은 기술별 점수·진입 상태·길이, 진행망은 이전 상태와 목표에서 다음 잠재 상태, 복원망은 강체 자세를 학습합니다. 모델 파일에는 골격과 가중치가 남습니다. 물리 보상은 후보별 구동값을 고르는 데 사용합니다.

### 기존 클립 API

```js
import { sampleClips, trainMotion } from '@gamekit/motion-training';
const MODEL = trainMotion(
    { clips, features, channels, projector, ...sampleClips(clips, reference) },
    { seed: 42, width: 48, lambda: 0.001 },
);
```

## 쓰지 말아야 할 때

경기 중에는 [추론 모듈](../motion-matching/README.md)과 저장한 JSON만 사용합니다.

## 새 게임에서 바로 학습하기

[Colab에서 열기](https://colab.research.google.com/github/byh-playground/bloom-gamekit/blob/main/modules/motion-training/colab.ipynb) · [입력 예시](./example.json) · [영상 선정부터 게임 검증까지](https://github.com/byh-playground/bloom-reference/blob/main/knowledge/motion-training.md)

노트북의 기본값 `demo`는 합성 관절로 잽·훅·어퍼컷을 학습합니다. 촬영본이 있으면 `upload`에서 예시를 수정한 JSON 한 개와 영상들을 함께 올립니다. Colab에서는 파일명만 씁니다. 재현하려면 첫 셀의 REF에 이전 실행에서 출력한 GameKit 커밋을 지정합니다.

로컬에서는 GameKit **소스 저장소** 루트와 독립된 Python 3.12 환경, Node 24 이상을 사용합니다. 다른 게임을 받거나 게임의 SDK 버전을 바꿀 필요가 없습니다.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node project/build.mjs
python -m pip install -r modules/motion-training/requirements.txt
python -B modules/motion-training/scripts/study.py --demo --out ../boxing-demo
```

촬영본은 마지막 명령을 `python -B modules/motion-training/scripts/study.py --config ../takes/input.json --out ../trial-01`로 바꿉니다. 영상은 JSON 폴더 아래에 둡니다. 영상 모드에서는 Google의 MediaPipe Heavy 모델을 받아 SHA-256을 확인합니다. 로컬 모델은 `--task 경로`로 지정합니다. 출력 경로는 매번 새로 정합니다.

- `actions`의 동작마다 영문 소문자로 시작하는 고유한 `id`와 훈련 시범 하나를 둡니다. `video`에서 `start`초부터 `duration`초를 `fps`로 읽습니다. `person`은 single, center, left, right 중 선택합니다.
- `side`는 연기자 기준 left 또는 right입니다. `effector`는 hand 또는 foot입니다. `impact_s`는 잘라낸 구간 시작부터 센 접촉 시각입니다. 생략하면 손이 가장 앞으로 나간 때나 발이 가장 높은 때를 사용하므로 훅처럼 옆으로 치는 기술은 직접 지정하세요.
- 선택한 쪽을 +Z로 맞춘 뒤 목표는 [전방, 기준 골반 높이 대비 상하, 측면] 미터로 계산합니다. 게임 입력에 맞춘 `goal` 세 값을 직접 지정할 수도 있습니다. 다른 기술의 목표가 같으면 입력으로 구별할 수 없어 중단합니다. `rig`에는 [CapsuleRig](./scripts/motion_retarget.py)의 치수를 미터로 지정합니다. 첫 훈련 시범의 첫 자세가 15개 강체의 기준 자세입니다.
- 검증 시범은 같은 id로 별도 촬영한 구간을 한 개 더 넣고 `split`을 `heldOut`으로 지정합니다. 학습은 train만 쓰며 heldOut은 후보 선택에 쓰입니다. 독립 평가에는 추가 촬영이 필요합니다.

`report.json`에서 source와 evaluation을 먼저 확인합니다. training 수치는 훈련 동작 재현 오차입니다. 동작별 NPZ는 관측과 IK 결과, dataset.json은 학습 입력, model.json은 후보 모델입니다. MP4와 HTML에서 같은 시각의 입력·신경망·물리를 확인합니다. 영상 모드의 오차 기준은 촬영본에서 복원한 강체 중심입니다. 원본이 담긴 파일은 비공개로 관리하세요. 실제 게임에서는 좌우·거리·높이별로 의도한 동작이 선택되는지, 접촉 시점과 기존 판정이 맞는지 따로 확인합니다.

## 데이터와 재현

- clips는 고유 id, durationMs, 접촉 진행률 contact(0 초과 1 미만)를 가진 배열입니다. features와 channels는 입력과 자세의 고유 채널명 배열입니다.
- 표본은 유한한 수 배열 x, y 쌍입니다. projector는 입력 특성에서 클립별 점수 N개와 진입 진행률 N개를 이 순서로 학습합니다.
- sampleClips는 reference(clip, phase)가 반환하는 채널 배열을 표본화합니다. decompressor 입력은 원핫 N개와 진행률, stepper는 여기에 남은 시간/동작 길이를 추가합니다. stepper는 기준 시간 오차를 보정하는 속도 배율을 학습합니다.
- 표준화 후 고정 난수 tanh 은닉층과 릿지 회귀로 구한 선형 출력층을 씁니다. 경기 외부에서 실행하세요. 입력 표본과 채널 순서, 레시피와 런타임 버전을 함께 보관하세요.

## 연구소 외부 학습

Node 24, Python 3와 NumPy 2.3.5에서 검증합니다. 루트에서 `npm run motion:train -- strike.json 80 12000`을 실행합니다. Python 경로는 PYTHON으로 지정하고 결과는 새 파일에만 씁니다. 빠른 비교 설정은 폭 48과 3000 스텝입니다. 브라우저에서는 연구소의 모델 열기를 사용합니다. 추론용 모델은 버전 1 클립 모델과 다릅니다.

1. [표본 생성](../motion-matching/scripts/samples.mjs)에서 4개 기준 궤적을 연속 목표로 변형합니다. Rapier 기준 접촉점과 합성한 횡방향 변위·속도로 점수를 계산합니다.
2. [외부 학습](./scripts/latent.py)에서 10채널 기준 자세를 PCA 8차원으로 압축합니다. Adam으로 후보별 점수와 진입 상태, 이전 상태와 조건에서 다음 상태, 상태에서 자세를 학습합니다. 이 예제는 기법과 진행률을 조건으로 주는 변형입니다.
3. [잔차 제어](../motion-matching/scripts/policy.mjs)는 몸통 횡방향 오차와 속도에 대한 tanh 제어기 출력 가중치를 Rapier에서 직접 탐색합니다. 목표는 몸통 추종 오차와 제어 비용입니다. 실제 전신 관절 정책은 아닙니다.
4. [방향 평가](../motion-matching/scripts/impact.mjs)는 정지 센서 280곳에 네 기술을 실행합니다. 첫 접촉에서 접근 속도와 법선 방향, 접촉 시점으로 점수를 학습합니다. 공 과제에서는 이 점수를 두 배로 더하고 재학습하지 않습니다. 전방 방향의 선호도는 이미 학습됩니다.

학습 코드와 원본 자세는 워커의 의존성에 포함하지 않습니다. 다른 골격에는 재학습을 전제로 합니다.

### 연속 제어와 보조 정책을 함께 학습하기

[오프라인 학습 모듈](scripts/motion_trainer.py)은 게임별 관측과 목표를 받아 JS의 createLatentMatcher, createMotionNetwork가 읽는 가중치를 반환합니다. Python 3과 NumPy 2.3.5를 사용합니다.

- train_latent(rows, width, steps, query_size=q, condition_size=c, pose_size=p, latent_size=z)는 행마다 질의(q), 점수(1), 진입 자세(p), 조건(c), 직전 자세(p), 다음 자세(p)를 받습니다. seed와 jitter로 초기화와 직전 자세의 잡음을 조절합니다.
- fit(x, y, width, steps, rng)는 같은 수의 행을 가진 2차원 NumPy 입력과 목표, numpy.random.default_rng로 보조 정책 하나를 학습합니다. 게임은 표본과 정책의 연결을 정의합니다.
- python -B modules/motion-training/scripts/test_trainer.py로 서로 다른 차원, 재현성, 잘못된 표본 거부를 검사합니다. 기존 연구소의 latent.py는 같은 함수를 호출합니다.

## 영상에서 구분한 동작을 한 모델에 학습하기

한 동작에 한 목표 벡터가 대응하는 경우 `trainMotionController(data, {phaseLocked:true,width:50*data.clips.length,latentSize:32})`를 사용합니다. 폭은 동작 수의 배수이며 전체 512 이하, 동작당 4 이상입니다. 동작 ID와 목표가 각각 고유해야 합니다. 중복 위치를 구별하려면 학습과 호출 양쪽에 방향 등 실제 입력으로 얻을 수 있는 축을 추가합니다.

- 시작 시 같은 척도의 목표 공간에서 가장 가까운 표본을 고릅니다. 동률은 입력 순서로 결정합니다. 정답 ID나 원본 프레임을 재생기에 넘기지 않습니다.
- 진행률과 동작별 tanh 기저로 잠재 자세를 학습하고 공통 신경망으로 복원합니다. 동작 중 재선택이나 자세 피드백은 없고 물리 구동은 강체 위치와 속도를 계속 읽습니다. 연속 조준과 자세 피드백은 기존 기본 모델을 사용합니다.
- 오프라인 [몸체 피팅](scripts/body_motion.py)은 NumPy, SciPy, PyTorch를 사용합니다. MediaPipe 33점과 초 단위 시간에 `BodyMotion.clean(world,pixels,scores,times,required)`를 적용합니다. 어깨와 골반은 필수이며 용도별 관절을 추가합니다. 선택 관절 누락은 관측 가중치 0입니다.
- `BodyMotion.fit`에 자체 22관절 기준 자세(m)를 주거나, 별도로 확보한 [Google GNM v4.0](https://huggingface.co/google/gnm-v4)의 gnm_body.npz를 pickle 없이 열어 `PoseBridge(z,rest).fit_gnm(z,world,pixels,scores,times,device)`를 호출합니다. 결과와 GNM 원본 배열을 반환합니다. 가중치와 인체 모델은 배포하지 않습니다.
- `PoseBridge(z,rest,native['identity'])`의 to_smpl 및 to_gnm은 몸통 22관절 로컬 회전벡터(rad), 골반 이동과 시간을 교환합니다. +Y 위, +Z 전방입니다. 63/69개 body_pose 외의 회전과 끝 손 슬롯은 보조 배열로 보관합니다. 체형, 메시를 변환하지 않습니다. retarget은 두 다리 IK로 발목을 가동 거리 안에 맞춘 별도 재생용 관절 좌표를 반환합니다. 관절 제한과 접촉 안정성은 소비자가 검증합니다.

## 영상에서 관측한 동작을 학습용 클립으로 만들기

고정 카메라로 촬영한 한 구간을 분석할 때 사용합니다. 다음 예시는 배포된 Python 파일을 같은 폴더에서 불러옵니다. NumPy, SciPy, OpenCV와 H.264 인코더가 있는 FFmpeg가 필요합니다. 실행 파일이 PATH에 없으면 `FFMPEG_BINARY`에 경로를 지정합니다. 영상에서 관절을 찾을 때만 MediaPipe와 [Pose Landmarker 모델](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker/python)이 필요합니다. 신체 피팅은 PyTorch를 사용하고 직접 IK 경로에는 PyTorch가 필요 없습니다.

```python
from body_motion import BodyMotion
from motion_video import MotionVideo
from motion_retarget import CapsuleRig
from motion_compare import MotionComparison

frames, t = MotionVideo.decode(video, start=0, duration=3, fps=30)
world, uv, score = MotionVideo.detect(frames, t, task, person="single")
BodyMotion.clean(world, uv, score, t)
fit = BodyMotion.fit(rest, world, uv, score, t, device="cpu")
clip = CapsuleRig().make_clip(fit["joints"], t, "left", clip_id="leap")
MotionComparison.render(frames, t, fit["joints"], fit["pixels"], out, "left", model="BODY")
```

- `decode`는 원본을 등간격으로 디코딩해 BGR 프레임과 0초에서 시작하는 시간 배열을 돌려줍니다. 비교를 끝낼 때까지 이 배열을 유지하세요. 모든 비교 파일에 소리를 넣지 않습니다.
- `detect`는 33개 관절의 카메라 기준 위치(m), 영상 위치(px), 신뢰도를 반환합니다. `single`은 사람이 여러 명이면 중단합니다. `left`, `right`, `center`는 매 프레임 화면에서 골반 위치로 대상을 고릅니다. 위치가 바뀌거나 서로 교차하면 다른 사람을 고를 수 있습니다.
- 직접 IK에는 원본 관측값으로 `target = MotionVideo.estimate(world, uv, score, t)`를 호출합니다. `target["joints"]`가 외부 IK에 줄 22관절 목표입니다. 신뢰도 0.4 이상인 비율이 65% 미만이면 해당 관절에 0.12 기준을 적용합니다. 어깨와 골반은 35% 이상, 필수 관절은 각각 두 점 이상이 필요합니다. 보간한 프레임의 관절 가중치는 `target["confidence"]`에 0으로 남습니다. 앞뒤 착지 구간으로 추정한 발바닥 높이는 `make_clip`의 `lift`에 선택적으로 전달합니다.
- `CapsuleRig`는 팔다리 길이와 어깨 폭 등을 m로 받습니다. `make_clip`은 시작 골반 방향을 기준으로 정렬하고 지정한 발을 +Z 쪽에 놓습니다. 101개 표본마다 15개 강체의 중심과 xyzw 쿼터니언을 기록합니다. `impact_s`가 없을 때는 해당 발이 가장 높을 때를 목표로 잡습니다. 실제 접촉으로 단정하지 마세요.
- `render`는 원본과 재투영한 발 위치, 22관절 추정 결과를 `comparison.mp4`와 `comparison.html`로 저장합니다. `MotionComparison.trial(source, network, physics, t, out, frames=frames, strike_side="left")`는 같은 시각으로 표본화한 세 N×105 배열을 비교합니다. `trial.mp4`와 `trial.html`에 영상·학습·물리를 나란히 표시합니다. 영상이 없으면 첫 칸에 원본 클립을 그립니다. 두 결과의 강체 중심 평균 거리(cm)는 `network_cm`과 `physics_cm`입니다. HTML에도 영상이 포함되므로 공유 범위를 확인하세요.

`python -B modules/motion-training/scripts/test_motion_video.py`로 합성 동작의 대상 선택, 결측 처리, 체공, 클립 형식, 프레임 시계와 출력 파일을 확인합니다.

### 두 학습 방식과 물리 재생 비교

루트에서 `npm ci`와 `node project/build.mjs`를 실행합니다. [study.mjs](./scripts/study.mjs)는 표준 입력에서 JSON 하나를 읽고 결과 JSON 하나를 표준 출력으로 보냅니다. 오류는 표준 오류와 종료 코드 1로 알립니다. 로컬에서는 `node modules/motion-training/tests/study.e2e.mjs`로 합성 관절과 강체 한 개짜리 골격을 빠르게 확인할 수 있습니다.

- `solve`에 `MotionVideo.estimate`의 N×22×3 관절을 보냅니다. [solveTwoBone](../kinematics/README.md)에 각 팔다리의 구간별 길이 중앙값과 관측한 굽힘 방향을 전달합니다. 발끝은 발목과 함께 이동합니다. 반환한 N×22×3 배열을 `CapsuleRig.make_clip`에 넘깁니다.
- `train`은 위 입력 규격대로 만든 임의 골격에 쓸 수 있습니다. 비교용으로 기술 id마다 대표 클립 하나, 클립마다 101개 등간격 자세와 오차를 추적할 강체 인덱스 `effector`(0부터)를 지정합니다. 서로 다른 기술에 같은 목표를 주면 중단합니다. 실제 게임 입력으로 구분되는 축을 고르세요. 선택 설정 `options`에는 seed, latentSize, hz(기본 120), width(기술 수의 4배 이상인 배수, 최대 512)를 넣습니다.

```python
import json
import subprocess
import numpy as np


def study(**request):
    result = subprocess.run(
        ["node", "modules/motion-training/scripts/study.mjs"],
        input=json.dumps(request, allow_nan=False), text=True, stdout=subprocess.PIPE, check=True,
    )
    return json.loads(result.stdout)


joints = np.asarray(study(operation="solve", joints=target["joints"].tolist()))
clip = CapsuleRig().make_clip(joints, t, "left", clip_id="leap")
clip["effector"] = effector_index  # rig에서 추적할 강체 번호
result = study(operation="train", rig=rig, goals=["x", "y", "z"], clips=[clip])
```

같은 입력으로 진행률 고정(`phase`)과 연속 목표(`continuous`)를 학습하고 각각 SDK 기본 후보로 구동값을 조정합니다. 두 모델을 JSON으로 저장·복원하고, 매번 새 Rapier 월드에서 원본 길이만큼 고정 간격으로 재생합니다. `clips`의 `frames`에는 원본 골격(`source`), 물리 피드백 없이 추론한 자세(`network`), 실제 강체 자세(`physics`)가 같은 101개 시점에 담깁니다. 첫 시점은 초기 자세이고 이후에는 가장 가까운 틱을 사용합니다. `metrics.done`은 원본 종료 시점까지 동작을 마쳤는지 나타냅니다.

별도 촬영분은 학습한 기술 id로 `heldOut` 배열에 넣으세요. 이 배열은 학습과 구동값 조정에서 제외하고 모델 선택에 씁니다. 동일 자세 배열을 두 쪽에 넣으면 중단합니다. `runs`에는 `evaluation`이 가리키는 검증 자료(`heldOut`) 또는 학습 자료 재생(`training`)의 지표가 담깁니다. 기술 선택 정답 수가 높은 쪽을 우선하고, 동률이면 정답 중 제시간에 끝난 수(`completedCorrect`)가 많은 쪽을 택합니다. 이 수도 같으면 물리 재생의 전체 강체 평균 위치 오차(`body_cm`), 지정 강체 평균 오차(`effector_cm`)가 작은 순서로 `selected`와 `model`을 정합니다. `peak_cm`은 지정 강체의 최대 오차입니다. 일반화 성능을 보고할 때는 후보 선택에도 쓰지 않은 촬영분을 따로 평가하세요.
