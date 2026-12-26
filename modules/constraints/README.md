# Constraints

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-26 확인)

## 언제 쓰나

XZ 평면에서 쇠사슬 마디가 늘어나는 것을 막거나, 줄을 감아 회전하는 물체의 위치와 접선 속도를 함께 보정할 때 씁니다.

## 쓰는 모양

Game Feel Lab의 Grapple Swing처럼 자유 이동 뒤 줄을 감고, 팽팽해진 틱에만 구동력을 더합니다.

```js
import * as Constraints from './constraints.js';

function swing(p, hook, reelRate, maxSpeed, dtMs) {
    const WOUND = Constraints.reel(hook, Math.max(8, hook.minRadius), reelRate, dtMs);
    const TANGENT = Constraints.projectCable(p, hook.target, hook.radius, maxSpeed, (speed) => {
        const SPIN = Math.sign(speed) || 1;
        return speed + SPIN * WOUND * 5.2 * Math.max(0, 1 - Math.abs(speed) / 241);
    });
    hook.taut = TANGENT !== null;
}
```

## 쓰지 말아야 할 때

추진·마찰·일반 이동은 [motion](../motion/README.md)을 사용하세요. 발사와 해제 시점, 구동 정책, 경계와 타격 판정은 게임이 결정합니다.

## 줄 감기와 이탈

위치는 `x, z`, 속도는 `vx, vz`이며 속도 단위는 거리/초, 시간 간격은 ms입니다. 전달한 상태를 직접 변경합니다.

- `reel(cable, minRadius, rate, dtMs)`는 초당 감는 길이와 최소 길이를 기준으로 `cable.radius`를 줄이고 실제 감소량을 반환합니다. 이미 최소 길이 이하면 그대로 둡니다.
- `projectCable(body, anchor, radius, maxSpeed = Infinity, drive)`는 중심까지 거리가 양수인 줄 길이 이하일 때 상태를 유지하고 `null`을 반환합니다. 초과하면 위치를 원 위로 옮기고 각운동량을 새 반지름으로 나눠 접선 속도를 구합니다. 선택한 보정 함수와 속력 제한을 차례로 적용한 뒤 최종 부호 있는 접선 속도를 반환합니다. 0도 투영한 상태입니다. 줄을 놓은 틱부터 호출을 생략하면 직전 속도가 유지됩니다. 반지름이 0 이하이면 예외가 발생합니다.

## 여러 점 연결하기

1. 각 점의 이전 위치를 따로 보관하고 자유 이동을 먼저 계산합니다.
2. `projectChain(anchor, links, maxLength, iterations, constrainPoint)`로 고정점부터 끝까지 순회합니다. 첫 마디는 혼자, 나머지는 이웃과 반씩 초과 거리를 줄입니다. 점마다 경계 함수가 있으면 바로 호출합니다. 짧은 마디는 늘리지 않습니다. 여러 번 반복해도 유한한 오차가 남을 수 있습니다.
3. 각 점에 `recoverVelocity(body, previous, dtMs, maxComponent = Infinity, retention = 1)`를 호출합니다. 변위에서 구한 축별 속도를 제한한 뒤 유지율을 곱합니다. 유지율은 한 번의 적용 기준이므로 틱 간격에 맞춰 정합니다. 시간이 0 이하면 속도를 변경하지 않습니다.

양방향으로 거리를 맞추는 연체에는 `solveDistanceXZ(link, dtMs, stretch = 1)`를 사용합니다. 같은 질량의 두 점 `a, b`, 기준 길이 `rest`, 유연도 `compliance`, 누적 보정량 `lambda`를 링크에 둡니다. 각 서브스텝 시작에 누적값을 0으로 만들고 양수인 서브스텝 간격을 전달합니다. 호출마다 목표 길이 `rest * stretch`를 향해 두 점과 누적값을 한 번 갱신합니다.
