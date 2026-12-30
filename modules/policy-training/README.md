# 자기 대전과 정책 신경망 학습

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-30 확인)

**언제 쓰나**

여러 AI가 같은 경기를 할 때 각자 고른 행동을 다음 틱에 관측한 결과와 연결합니다. 승자가 정해진 경기와 수집 시간이 먼저 끝난 경기를 구분해 학습기로 보냅니다.

**쓰는 모양**

학습할 자리마다 `PolicyEpisode`를 하나 만듭니다. 저장한 경기에서 연습을 시작하면 첫 관측의 틱 번호를 그대로 전달합니다.

```js
import { PolicyEpisode } from './policy-training.js';

const EPISODE = new PolicyEpisode({ seat: 0, startTick: 80, gamma: 0.99 });
EPISODE.record({ seat: 0, tick: 80, step: { action: 'move' } });
const ROW = EPISODE.advance({ seat: 0, tick: 81, reward: 0, terminal: false });
const SUMMARY = EPISODE.finish({ tick: 81, bootstrap: 0.25 });
```

**쓰지 말아야 할 때**

행동을 고르거나 피해량, 점수, 승자를 결정할 때는 게임의 정책과 판정 코드를 사용합니다. 학습 기록은 게임 진행과 무관합니다.

## 한 틱을 기록하는 순서

1. `record`에 해당 자리의 관측과 행동을 담은 `step`을 넘깁니다. 행동을 유지한 틱도 기록합니다. 이 시점에는 보상을 넣지 않습니다.
2. 한 틱 진행한 뒤 같은 자리의 보상과 종료 여부를 `advance`에 넘깁니다. 반환된 행은 즉시 파일에 써도 됩니다. 원본의 하위 배열은 공유하므로 반환 전까지 바꾸지 않습니다. 자리나 틱이 어긋나면 예외가 발생합니다.
3. 마지막 관측까지 처리한 다음 `finish`를 한 번 호출합니다. 위 예제에서는 한 틱 동안 승자가 없었고 수집만 끝났습니다. 다음 상태의 가치가 0.25이므로 시작 시점의 할인 수익은 0.2475입니다.

| 수집을 마친 이유                     | 마지막 `terminal` | `bootstrap`에 전달할 값            |
| ------------------------------------ | ----------------- | ---------------------------------- |
| 규칙상 경기가 끝남                   | `true`            | 0                                  |
| 수집 한도에 도달했지만 경기는 계속됨 | `false`           | 마지막 관측에서 정책이 추정한 가치 |

[Gymnasium의 시간 제한 처리 기준](https://gymnasium.farama.org/tutorials/gymnasium_basics/handling_time_limits/)에 맞춰 경기가 계속되면 마지막 가치까지 반영합니다. `finish`는 자리, 기록 수, 할인율, 종료 여부, 마지막 가치와 할인 수익을 반환합니다.

게임은 각 틱에 선택적으로 진행 정도를 나타내는 `potential`을 줄 수 있습니다. 시작할 때와 경기가 끝났을 때는 0입니다. 한 틱의 보상은 `reward + gamma × 다음 potential − 직전 potential`입니다. 보정하지 않으면 게임이 보낸 보상이 그대로 쓰입니다.

## 다른 게임에서 학습하기

게임이 관찰과 합법 행동, 승패를 정의합니다. GameKit은 그 기록을 학습하고 같은 조건에서 새 정책과 기존 정책을 비교합니다. 골격을 움직이는 모델은 [동작 학습](../motion-training/README.md)을 사용합니다.

JavaScript는 배포 태그의 `policy-training.js`를 가져옵니다. Python은 그 태그의 배포 커밋 본문에 적힌 `Source-Commit`에서 [scripts](./scripts/policy_training/)를 가져와 `PYTHONPATH`에 추가합니다. Python 3.11 이상과 PyTorch 2.7 이상에서 사용합니다. 브라우저에 PyTorch를 넣을 필요는 없습니다.

```python
from policy_training.ppo import RecurrentPPO
from policy_training.checkpoint import GenerationStore
from policy_training.evaluation import EvaluationSchedule, PairedRotation, PromotionGate

trainer = RecurrentPPO(model, optimizer)
metrics = trainer.update(episodes, epochs=2, seed=41)
store = GenerationStore(run_directory)
```

[두 문 중 하나를 고르는 예제](./tests/ppo.e2e.py)는 처음 본 신호를 기억하고 몇 틱 뒤 문을 고릅니다. 실패와 성공을 함께 학습한 뒤 학습에 쓰지 않은 지연 시간에서도 평가합니다. 게임 코드 없이 실행할 수 있습니다.

1. 한 경기 동안 신경망을 고정합니다. 각 자리의 `finish` 결과에 `advance`가 반환한 행을 시간순으로 담은 `steps`를 추가합니다. 새로 선택한 틱만 `actor=True`로 표시합니다. 각 행에는 직전과 다음 기억 `hidden`, `nextHidden`, 선택 당시의 `logProb`, `entropy`, `value`, 사용한 관찰과 행동이 있어야 합니다.
2. 모델은 `model(steps, hidden, batch_sizes=...)`에서 같은 행동의 확률을 다시 계산합니다. 시간순으로 각 시점의 유효한 자리만 모읍니다. [학습기](./scripts/policy_training/ppo.py)는 기억과 확률, 가치 추정이 당시 기록과 맞는지 먼저 검사합니다. 에피소드의 `weight`는 각 행에 적용합니다. 할인율은 에피소드의 `gamma`이며 기본값은 1입니다.
3. [세대 저장소](./scripts/policy_training/checkpoint.py)의 `commit`에 실행 폴더 안의 임시 폴더, 모델, 옵티마이저, 추론용 JSON과 세대 기록을 넘깁니다. 0세대 이후에는 `parent`에 직전 모델의 SHA-256을 기록합니다. 저장이 끝난 세대만 공개됩니다. 실행 폴더 하나에는 한 프로세스만 씁니다. `restore`는 모델과 옵티마이저를 복원하고 추론용 JSON을 다시 대조합니다. 직접 만든 체크포인트만 사용합니다.
4. [평가](./scripts/policy_training/evaluation.py)에서 `EvaluationSchedule.seeds(검사차수, 시드수)`로 훈련에 쓰지 않은 난수를 예약합니다. 훈련은 32비트 범위의 아래 절반을 씁니다. `PairedRotation`이 정한 순서로 후보와 기준을 한 자리씩 바꿔 대결시킵니다. `PromotionGate.record`에 두 승리 지표의 차이를 넣습니다. 같은 난수에서 나온 결과를 묶어 단측 부호 검정을 하고, 검사가 끝나기 전에는 승격하지 않습니다. 시간 초과 등 게임별 결격 사유는 `verdict(vetoes=...)`로 넘깁니다.

## 검증

`npm run build` 후 `node modules/policy-training/tests/episode.e2e.mjs`를 실행합니다. 같은 두 자리가 저장 지점부터 경기를 치러 승패가 갈리거나 먼저 수집 한도에 도달하는 두 경우를 비교합니다.

`python -B modules/policy-training/tests/ppo.e2e.py`로 지연 보상 학습과 저장 후 복원을 확인합니다. 이 검사는 PyTorch가 설치된 환경에서 별도로 실행합니다.
