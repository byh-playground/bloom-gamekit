# Motion Training · 동작 신경망 학습

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-27 확인)

## 언제 쓰나

기준 동작과 교사 점수에서 동작 선택·진행 속도·자세를 학습합니다.

## 쓰는 모양

[태권도 실험의 데이터 생성과 평가](../motion-matching/examples/taekwondo.js)를 참고하세요.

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

루트에서 `npm run motion:train -- taekwondo.json 48` 실행. 새 파일에만 쓰며 폭은 12, 48, 96입니다. CLI는 예제 레시피 SHA-256과 평가값을 기록합니다. 연구소는 모델과 설정만 내보냅니다.

- clips는 고유 id, durationMs, 접촉 진행률 contact(0 초과 1 미만)를 가진 배열입니다. features와 channels는 입력과 자세의 고유 채널명 배열입니다.
- 표본은 유한한 수 배열 x, y 쌍입니다. projector는 입력 특성에서 클립별 점수 N개와 진입 진행률 N개를 이 순서로 학습합니다.
- sampleClips는 reference(clip, phase)가 반환하는 채널 배열을 표본화합니다. decompressor 입력은 원핫 N개와 진행률, stepper는 여기에 남은 시간/동작 길이를 추가합니다. stepper는 기준 시간 오차를 보정하는 속도 배율을 학습합니다.
- 표준화 후 고정 난수 tanh 은닉층과 릿지 회귀로 구한 선형 출력층을 씁니다. 오프라인 또는 워커에서 실행하세요. 입력 표본과 채널 순서, 레시피와 런타임 버전을 함께 보관하세요.
