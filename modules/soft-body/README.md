# SoftBody

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-26 확인)

## 언제 쓰나

젤리처럼 눌리면 옆으로 퍼지고 좁은 틈에서 변형되는 물체를 XZ 평면의 닫힌 윤곽으로 표현할 때 씁니다. 단면적이 줄면 높이가 늘어납니다.

## 쓰는 모양

Jelly Rush에서 게임은 누른 정도에 따라 늘어나는 비율과 저항을 정하고, 각 점을 당기는 힘과 장애물 접촉 처리를 넘깁니다.

```js
const BODY = SoftBody.createRingXZ(32, 56, [
    [1, 0.0011],
    [3, 0.004],
    [8, 0.023],
    [16, 0.023],
]);

function step(dtMs, stretch, compression, accelerate, contact) {
    SoftBody.stepXZ(BODY, dtMs, {
        iterations: 6,
        areaCompliance: 0.14,
        stretch,
        damping: 11 + 25 * compression,
        maxSpeed: 820,
        accelerate,
        contact,
    });
    return SoftBody.volumeHeight(BODY, 59, 0.5 * BODY.restArea);
}
```

## 쓰지 말아야 할 때

입체 메시의 비틀림이나 자체 충돌을 풀지 않습니다. 두 점의 거리만 제한하려면 [Constraints](../constraints/README.md)의 `solveDistanceXZ`를 씁니다.

## 계산 계약

- `createRingXZ(count, radius, bands)`는 원점 둘레에 질량이 같은 점을 만듭니다. 각 쌍은 꼭짓점 간격(1부터 점 개수의 절반까지의 정수)과 유연도입니다. 지름은 한 번만 연결합니다. `rim`과 `links`의 순서를 유지하세요.
- `stepXZ`는 양수 밀리초를 초로 바꿔 한 번 전진합니다. `accelerate(p)`는 초기값이 0인 `p.ax, p.az`에 초당 속도 변화를 씁니다. 점별로 속도에 지수 감쇠를 적용하고 위치를 예측합니다.
- 매 스텝 승수를 초기화한 뒤 각 반복에서 거리, 부호 있는 면적, 점별 `contact(p)` 순으로 보정합니다. 접촉 함수는 `p.x, p.z`를 수정합니다. 유연도는 0이면 강체 제약이고 값이 클수록 부드럽습니다. `stretch`는 기준 거리에, 그 제곱은 기준 면적에 곱합니다.
- `center.x, center.z`는 꼭짓점 좌표의 평균이고 `center.area`는 최종 면적입니다. 위치 변화에서 구한 초당 속도는 축별로 `maxSpeed`까지 허용합니다. `volumeHeight(body, restHeight, minArea)`에 양수인 면적 하한을 넘기면 그 아래에서는 높이가 더 커지지 않습니다.
- 되감기에는 링크와 꼭짓점의 참조 관계가 필요합니다. `structuredClone(body)`로 함께 복사하거나 초기 구성으로 다시 만든 뒤 각 꼭짓점의 위치·속도와 중심 상태를 복원합니다. JSON으로 객체 전체를 왕복하면 링크의 양 끝과 꼭짓점이 별개 객체가 됩니다.
