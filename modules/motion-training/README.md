# Motion Training · 동작 신경망 학습

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-27 확인)

## 언제 쓰나

기준 동작과 교사 점수에서 동작 선택·진행 속도·자세를 학습합니다.

## 쓰는 모양

아래는 버전 1 단일 은닉층 API입니다. 새 연구소의 학습 절차는 아래 외부 학습 절을 따릅니다.

```js
import { sampleClips, trainMotion } from '@gamekit/motion-training';
const MODEL = trainMotion(
    { clips, features, channels, projector, ...sampleClips(clips, reference) },
    { seed: 42, width: 48, lambda: 0.001 },
);
```

## 쓰지 말아야 할 때

경기 중에는 [추론 모듈](../motion-matching/README.md)과 저장한 JSON만 사용합니다.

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
