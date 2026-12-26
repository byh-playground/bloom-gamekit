# Procedural Motion · 발 고정과 교대 보행

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-26 확인)

## 언제 쓰나

몸이 움직이는 동안 디딘 발은 그 자리에 두고, 기본 자세에서 멀어진 발을 같은 조끼리 옮길 때 씁니다. Spider Stomp 예제는 다리 배치와 조 편성을 바꿔 거미, 삼각 보행, 네발 트로트, 게걸음, 이족 보행을 만듭니다.

## 쓰는 모양

`local`은 몸 기준의 앞뒤·좌우·높이를 월드 좌표로 바꾸는 게임 함수입니다. 거미 한 마리마다 한 번 보행 상태를 만들고, 고정 틱마다 먼저 몸의 이동 가능 여부를 확인합니다.

```js
import * as ProceduralMotion from './index.js';

const GAIT = ProceduralMotion.createGait(feet, {
    periodMs: 150,
    lift: 13,
    threshold: 12,
    maxReach: 105,
    stepReach: 104,
    root: hip,
    home: (f) => local(f.reach, f.spread, 0),
});

function walk(dtMs, finish) {
    if (GAIT.canMove((f) => local(f.forward, f.lateral, height, na, nx, nz))) {
        x = nx;
        z = nz;
        a = na;
    }
    GAIT.step(dtMs, finish ? null : (f) => local(f.reach, f.spread, 0, a + omega * lead, x + vx * lead, z + vz * lead));
}
```

`nx, nz, na`는 이동 후보 위치와 각도입니다. 게임이 선행 시간과 속도를 정해 착지 후보를 예측합니다. 내리찍기 전에는 `GAIT.swinging()`이 참인 동안 `step(dtMs, null)`로 진행 중인 걸음만 마칩니다.

## 쓰지 말아야 할 때

지면이 기울거나 높이가 달라지는 보행, 물리 기반 균형 제어는 다루지 않습니다. 무릎 위치는 [kinematics](../kinematics/README.md)로 계산합니다.

## 상태와 순서

- `feet`는 비어 있지 않은 배열입니다. 각 발에는 조 번호 `team`, 월드 좌표 `p: { x, y: 0, z }`, 초기값 `swing: null`을 둡니다. 배열과 조 편성은 유지하고 보행 중에는 모듈이 갱신하는 `p`와 `swing`을 읽기만 합니다.
- `root(f)`와 `home(f)`는 현재 고관절과 기본 접지점을 반환합니다. Y축이 위이고 지면은 Y=0입니다. 좌표와 길이는 같은 단위를 사용합니다.
- `canMove(proposedRoot)`는 각 발의 현재 위치와 예약한 착지점을 지면에 투영해 후보 고관절에서 모두 `maxReach` 미만인지 검사합니다. 몸의 실제 이동은 호출부가 적용합니다.
- `step(dtMs, target = home)`은 진행 중인 발을 `periodMs` 동안 최고 높이 `lift`의 곡선으로 옮깁니다. 모든 발이 착지하면 배열에 조가 처음 나타난 순서로 순환하며 기본 접지점과의 수평 거리가 `threshold`를 초과한 발이 있는 첫 조를 선택합니다. 같은 조 전체가 함께 움직입니다.
- 걸음을 시작할 때만 `target(f)`를 호출합니다. 후보를 고관절 중심의 반경 `stepReach` 안으로 제한하고 착지할 때까지 고정합니다. 고관절 높이는 `stepReach` 이내로 설정합니다. 한 호출에서 최대 한 조가 출발하며 남은 시간을 다음 조에 넘기지 않습니다.
- 시간은 밀리초이며 `periodMs`는 양수입니다. `dtMs`, `lift`, `threshold`는 0 이상입니다. `0 < stepReach <= maxReach`이고 생략한 `stepReach`는 `maxReach`입니다. 모든 수치는 유한해야 합니다.
- 되감기가 필요하면 설정에 `state: { next: 0 }`을 전달하고 다음 조의 인덱스와 각 발의 `p, swing`을 함께 저장합니다. 복원 시 같은 조 편성으로 다시 생성하거나 기존 객체에 값을 복사합니다.
