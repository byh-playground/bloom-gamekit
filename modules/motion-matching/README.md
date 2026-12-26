# Motion Matching · 동작 선택과 자세 복원

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-27 확인)

## 언제 쓰나

[학습 모듈](../motion-training/README.md)이 만든 버전 1 JSON을 로드해 고정 틱에서 목표 자세를 계산합니다.

## 쓰는 모양

```js
import { createMatcher } from '@gamekit/motion-matching';
const MATCH = createMatcher(model);
const CANDIDATES = MATCH.rank(query);
const NEXT = MATCH.advance(CANDIDATES[0], remainingMs, dtMs);
const POSE = MATCH.sample(NEXT);
```

모델은 한 번 로드하고 변경하지 않습니다. 입력은 model.features 순서, 자세는 model.channels 순서입니다. rank는 점수 내림차순이며 동점이면 클립 순서입니다. score는 확률이 아닙니다. 매 틱 advance가 반환한 id와 phase를 저장합니다. 진행률 1이 끝입니다. 목표, 좌우 선택, 물리 상태까지 게임에서 저장하세요.

## 쓰지 말아야 할 때

관절 구동, 충돌, 득점, 입력 변환은 게임이 소유합니다. 발배구의 기존 2개 은닉층 모델은 이 형식과 다릅니다.

## 동작 신경망 연구소

[실행](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/motion-lab.html) · [예제](./examples/index.html)

미트를 누르면 좌우 대칭 쿼리를 각각 평가해 발과 동작을 선택합니다. 네 기준 궤적의 접촉 시점에 두 관절 모터가 도달한 위치와 하중으로 교사 점수를 만듭니다.

워커가 120 Hz에서 목표 보정, 두 뼈 IK와 감쇠 모터를 계산합니다. 노란 점선은 목표, 녹색 선은 모터 결과입니다. 화면에서 겹쳐도 깊이가 다르면 빗나갑니다. 지표는 80개 고정 표적에서 자동 선택한 결과입니다. 최소 3차원 거리가 12 cm 이하인 시도를 세며, 교사 일치는 좌우와 동작이 모두 맞아야 합니다.

골반 고정 실험으로 하중은 직접 지정하며 전신 균형과 Rapier 충돌, 상대 추적은 포함하지 않습니다.
