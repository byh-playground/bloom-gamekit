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

워커에서 Rapier 3D 강체 15개와 구면 관절 14개를 120 Hz로 구동합니다. 기준 동작의 실제 궤적과 미트 센서 중첩으로 교사 점수를 만들고 골반·지지발·무릎·팔을 포함한 10채널 자세를 복원합니다. 접촉은 공격 발 캡슐과 미트 센서의 교차, 거리 오차는 발 중심과 미트 중심의 최소 거리입니다. 80개 표적은 자동 선택을 평가하며 교사 일치는 좌우와 동작을 함께 비교합니다.

같은 미트를 두고 앞차기·옆차기·돌려차기를 눌러 사선과 위 시점에서 비교하세요. 드래그로 회전하고 휠 또는 ±로 확대합니다. 탭은 깊이를 고정한 평면에서, 정면에서는 전후 거리를 고정한 평면에서 미트를 옮깁니다. 노란 선은 목표 발목, 남색은 실제 발 중심입니다.

하중은 좌우 선택에 쓰는 사용자 입력입니다. 월드 좌표의 목표 자세를 따라가는 보조 제어가 있어 독립 보행·균형 정책은 평가하지 않습니다. 기존 2D 파일은 채널과 기준 동작이 달라 재학습해야 합니다.
