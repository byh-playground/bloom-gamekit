# Kinematics · 두 뼈 역운동학

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-26 확인)

## 언제 쓰나

고관절과 발의 위치를 알고 무릎이 어디서 굽혀질지 구할 때 씁니다. 어깨와 손목을 잇는 팔도 같은 방식으로 계산합니다.

## 쓰는 모양

Spider Stomp 예제는 다리마다 몸의 회전을 반영한 굽힘 방향을 정합니다. 몸이 앞으로 향한 거미의 오른다리를 예로 들면 다음과 같습니다.

```js
import * as Kinematics from './index.js';

const HIP = { x: 0, y: 32, z: 12 };
const FOOT = { x: 0, y: 0, z: 61 };
const POLE = { x: 0, y: 1, z: 0.6 };
const LEG = Kinematics.solveTwoBone(HIP, FOOT, POLE, 53);
drawLine(HIP, LEG.joint);
drawLine(LEG.joint, LEG.end);
```

## 쓰지 말아야 할 때

발을 언제 떼고 어디에 놓을지는 [procedural-motion](../procedural-motion/README.md)에서 정합니다. 세 개 이상의 뼈, 관절별 회전 한계, 충돌 반응은 다루지 않습니다.

## 계산 계약

`solveTwoBone(root, target, pole, upper, lower = upper)`는 입력을 바꾸지 않고 `{ joint, end, reachable }`을 반환합니다.

- 같은 좌표계에서 유한한 `{ x, y, z }`를 사용합니다. `pole`은 굽히려는 방향 벡터입니다. 기준점이 있다면 그 점에서 `root`를 뺍니다.
- 위쪽과 아래쪽 길이는 양수이며 합이 유한해야 합니다. 잘못된 길이는 `RangeError`를 냅니다.
- 목표 거리가 두 길이의 차이의 절댓값부터 합까지라면 경계를 포함해 `reachable`이 참입니다. 범위를 벗어나면 두 길이를 유지하고 가장 가까운 도달점을 `end`로 돌려줍니다.
- 굽힘 방향이 목표 축과 평행하거나 영벡터이면 축에 수직인 방향을 자동으로 고릅니다. 시작점과 목표가 겹치면 긴 뼈를 굽힘 방향에 맞추고, 길이가 같으면 첫 뼈를 맞춥니다. 이때 방향도 없으면 양의 X축을 씁니다. 이전 프레임을 기억하지 않으므로 굽힘 방향이 급변하는 장면은 호출부에서 방향을 관리합니다.
