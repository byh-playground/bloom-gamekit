# Motion

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-26 확인)

## 언제 쓰나

단위 질량의 물체에 복원력이나 추력을 가하고, 관성으로 이동하거나 충돌할 때 씁니다.

## 쓰는 모양

Game Feel Lab의 Skater Carve처럼 회전과 입력 세기는 게임에서 정하고, 옆으로 미끄러지는 속도를 먼저 줄인 뒤 활주합니다.

```js
import * as Motion from './motion.js';

const P = { x: 0, z: 0, vx: 0, vz: 0 };
function step(yaw, thrust, braking, dtMs) {
    Motion.steer(P, yaw, thrust, 1040, 9, dtMs);
    Motion.drift(P, dtMs, braking ? 13 : 1.95, 640, 0.1);
}
```

## 쓰지 말아야 할 때

빠른 물체가 한 틱에 장애물을 통과할 수 있거나 접촉 순서를 보장해야 한다면 [contact-solver](../contact-solver/README.md)를 검토하세요. 줄 길이 제한은 [constraints](../constraints/README.md)가 담당합니다.

## 적분 순서와 단위

게임이 고정 틱마다 호출합니다. 시간 간격은 ms, 속도는 거리/초, 가속도는 거리/초², 각도는 라디안입니다. 평면 함수는 전달한 객체의 `x, z, vx, vz` 중 필요한 필드만 변경합니다. 마찰·감쇠 계수와 속력 제한은 음수가 아닌 값으로 지정합니다.

- `springVelocity(error, velocity, stiffness, damping, dtMs)`는 목표와 현재의 차에 비례하는 가속도와 감쇠를 합산한 새 속도를 반환합니다. Twist처럼 각도에도 적용할 수 있습니다. 새 속도로 위치나 각도를 한 번 적분하세요.
- `attract(body, target, stiffness, damping, dtMs)`는 같은 식으로 두 축 속도만 바꿉니다. 강성이 크면 더 짧은 고정 간격으로 나눠 호출하세요.
- `steer(body, yaw, throttle, acceleration, lateralDrag, dtMs)`는 +X에서 +Z 방향으로 잰 각도를 기준으로 전방 추진과 측방 지수 감쇠를 적용합니다.
- `impulse(body, dvx, dvz)`는 속도 변화량을 즉시 더합니다. 파동이 지나가는 동안 같은 대상을 한 번만 밀도록 하는 기록은 게임이 관리합니다.
- `drift(body, dtMs, drag = 0, maxSpeed = Infinity, stopSpeed = 0)`는 감쇠 전 속력이 정지 문턱 미만이면 멈춥니다. 이외에는 감쇠 후 속력을 제한하고 새 속도로 이동합니다.
- `gravity(body, acceleration, dtMs)`는 부호 있는 가속도로 `vy`와 `y`를 순서대로 바꿉니다. 바닥·천장의 경계와 착지 처리는 게임에서 결정합니다.

## 순간 접촉

`collideDiscs(a, b, radius, restitution)`는 겹친 같은 크기의 두 원을 반씩 분리하고 두 속도를 갱신합니다. 중심이 같으면 +X를 법선으로 씁니다. 반발계수 1은 탄성 충돌입니다. 반환값은 한쪽이 받은 충격량의 크기이며 접근하지 않을 때는 0입니다.

`reflect(body, dx, dz, normalGain, minDistance = 0)`는 고정 장애물 중심에서 물체로 향한 변위로 접근 속도를 반사합니다. `normalGain`은 1에 반발계수를 더한 값입니다. 거리 0에서는 방향이 없어 건너뛰며, 최소 거리 안에서는 반응이 약해집니다. 충돌 여부와 재접촉 시점은 호출자가 판단합니다.
