# camera-feel

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-23 확인)

## 언제 쓰나

- 타격·폭발 순간 화면이 흔들리고 살짝 줌인되는(trauma 쉐이크 + 줌 펀치) 연출을 넣고 싶을 때.
- 카메라가 이동 방향 앞을 보고(룩어헤드), 작은 움직임에는 따라가지 않는(데드존) 추적 목표가 필요할 때.
- 흔들림 때문에 탭 판정이 움직이면 안 되는 게임에서, 흔들림을 화면에만 얹고 싶을 때.

## 쓰는 모양

```js
import { CameraFeel } from '@gamekit/camera-feel';
import { CameraViewport } from '@gamekit/camera';

const feel = new CameraFeel({ seed: 7 });
const viewport = new CameraViewport({ width, height, dpr });

// 타격 이벤트에서 (작은 타격 0.25 · 큰 타격 0.6 · 폭발 1.0)
feel.addTrauma(0.6);
feel.punch(0.06);

// 매 프레임: 추적 목표점만 만들어 follow에 넘긴다 (추적 자체는 viewport 몫)
const target = feel.followTargetInto(
    {
        cameraX: viewport.camera.x,
        cameraY: viewport.camera.y,
        targetX: unit.x,
        targetY: unit.y,
        velocityX: unit.vx,
        velocityY: unit.vy,
    },
    targetScratch,
);
viewport.follow(target.x, target.y, dtMs, 120);

// 표시 전용 합성(기본): viewport shake는 0으로 두고 오프셋을 화면에만 얹는다.
// 입력 역변환(screenToPlaneInto)이 흔들리지 않아 탭 판정이 고정된다.
feel.update(dtMs, feelScratch);
const matrix = feel.displayTransformInto(viewport.transformInto(baseScratch), matrixScratch, {
    centerX: viewport.width / 2,
    centerY: viewport.height / 2,
    pixelRatio: viewport.backingWidth / viewport.width,
});
context.setTransform(...matrix);
```

[juice](../juice/README.md) 타격 adapter의 `onHit` 훅에 연결하면 히트스톱+플래시+스파크+쉐이크가
한 이벤트에서 난다.

```js
import { createJuiceHitAdapter } from '@gamekit/juice';

const hitAdapter = createJuiceHitAdapter({
    actorFor: (entityId) => actors.get(entityId)?.juice ?? null,
    onHit: (event, actor) => {
        const payload = event.payload ?? {};
        feel.addTrauma(payload.trauma ?? 0.45);
        feel.punch(payload.punch ?? 0.05);
        particles.spawn('hitSpark', payload.x, payload.y);
    },
});
```

예제: [examples/index.html](./examples/index.html) — 달리는 친구를 룩어헤드/데드존으로 따라가고,
때리면 히트스톱+플래시+스파크+쉐이크+줌 펀치가 한 번에 난다. 흔들림 끄기 토글 포함.
표준 연동 형태는 신규 게임 템플릿의 [visual-floor.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/visual-floor.js)와 [main.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/main.js)가 원본입니다.

## 쓰지 말아야 할 때

| 이런 일                         | 대신                                                                             |
| ------------------------------- | -------------------------------------------------------------------------------- |
| 카메라 중심·줌·bounds 자체 관리 | [camera](../camera/README.md) `CameraViewport`와 게임. 여기는 입력 숫자만 만든다 |
| 객체 단위 히트스톱·플래시       | [juice](../juice/README.md)                                                      |
| 파티클·트레일                   | [particles](../particles/README.md)                                              |
| 시뮬레이션 판정·이동            | 아닙니다. camera-feel은 표시 오프셋만 만들며 판정 좌표를 바꾸지 않습니다         |

## 상세

### 경계 (재사용 전제)

- **`CameraViewport` 상태를 소유하지 않는다.** 중심·zoom·rotation·bounds·줌 제한은 게임과
  viewport 몫이다. 이 모듈은 표시 오프셋(`shakeX·shakeY·rotation·zoomScale`)과 follow
  목표점이라는 숫자 입력만 만들어 넘긴다.
- **쉐이크 난수는 표현 전용이다.** 파형은 시드 + 누적 표현 시간만으로 만드는 결정론
  value-noise라 `Math.random`도 시뮬레이션 RNG도 건드리지 않는다. 같은 시드·같은 시간
  입력이면 같은 파형이 나와 테스트·리플레이 검수가 가능하다. 시드는 생성 옵션, 시간은
  `update(dtMs)`로 호출자가 넘긴다.
- **기본 합성은 표시 전용(최종 합성행)이다.** `displayTransformInto`로 viewport 변환 뒤에
  오프셋을 얹고 viewport shake는 0으로 둔다. 입력 역변환이 흔들리지 않아 흔들림 중에도
  탭 판정이 고정된다. 보이는 위치 그대로 탭이 맞아야 하는 게임만 `applyShakeToViewport`로
  x·y를 `setShake`에 넣는 대안(WYSIWYG)을 명시적으로 고른다. 그 경우 rotation·zoomScale은
  게임이 자기 rotation·zoom에 더해야 하고 역변환에도 함께 들어간다.
- **룩어헤드는 추적을 다시 구현하지 않는다.** `followTargetInto`는 속도 방향으로 앞당기고
  데드존을 적용한 목표점만 계산하는 무상태 함수다. 반감기 보간은 `CameraViewport.follow` 몫이다.
- **줌 펀치는 표시 배율 오프셋만이다.** 실제 zoom 상태와 bounds를 건드리지 않는다.
  축소 펀치(`punch(음수)`)는 bounds 밖이 보일 수 있어 `zoomScale` 하한은 0.85다.
- **시계를 소유하지 않는다.** 호출자가 `dtMs`를 넘긴다. 프레임당 할당은 없다(out 재사용 시).

### API

- `new CameraFeel({seed=1, maxOffsetX=18, maxOffsetY=14, maxRotation=0.035, frequencyHz=24, decayPerSecond=1.4, traumaExponent=2, enabled=true, motionScale=1, lookaheadMs=220, maxLookahead=120, deadzoneX=48, deadzoneY=32, punchStiffness=260, punchDamping=16})`
    - `maxOffsetX·Y`는 CSS px, `maxRotation`은 rad다. `lookahead·deadzone`은 평면 단위라
      미터 단위 게임은 작은 값으로 조정한다.
    - `addTrauma(amount)`: trauma를 0..1로 캡해 더한다. 진폭은 `trauma^traumaExponent`라
      작은 타격은 약하게, 큰 타격만 강하게 흔들린다. 선형 감쇠(`decayPerSecond`)로 사라진다.
    - `punch(amount=0.06)`: 표시 배율 스프링 임펄스. 목표 배율 1로 돌아오며 살짝 출렁인다.
    - `update(dtMs, out)`: `out`에 `{shakeX, shakeY, rotation, zoomScale, trauma}`를 쓴다.
    - `followTargetInto({cameraX, cameraY, targetX, targetY, velocityX, velocityY}, out)`:
      룩어헤드(속도×lookaheadMs, maxLookahead 캡) + 데드존 적용 목표점.
      데드존 안이면 카메라 중심을 그대로 돌려준다.
    - `displayTransformInto(base, out, {centerX, centerY, pixelRatio, feelOut})`:
      `viewport.transformInto` 결과 뒤에 화면 중심 기준 오프셋을 합성한 6개 변환.
    - `displayScreenViewInto(width, height, out, {pixelRatio, feelOut})`: 화면 픽셀 공간
      장면에서 [particles](../particles/README.md)·[blob-shadow](../blob-shadow/README.md)가
      받는 mat3 뷰에 같은 표시 오프셋을 합성한다. 장면 본체와 파티클·그림자가 한 몸으로
      움직이는 표준 형태이며, 합성을 게임마다 손으로 풀지 않는다.
    - `setEnabled(bool)` / `setMotionScale(0..1)` / `reset()`: 아래 접근성 참조.
    - `trauma`: 현재 trauma(0..1). `active`: 흔들림이 실제로 나가는지.
- `applyShakeToViewport(viewport, feelOut)`: 대안 경로. x·y만 `setShake`에 넣는다.

### 접근성·쇼케이스

흔들림 끄기는 기본 계약이다. `setEnabled(false)`나 `setMotionScale(0)`이면 출력이 항등값
(0, 0, 0, 1)이 되고 trauma·펀치가 즉시 걷힌다. 꺼진 동안 `addTrauma`·`punch`는 쌓이지 않아
다시 켤 때 갑자기 흔들리지 않는다. `prefers-reduced-motion` 같은 플랫폼 신호는 DOM을 모르는
이 모듈 대신 게임이 읽어 `enabled`로 넘긴다. 쇼케이스 시연처럼 화면이 작게 보이는 곳에서도
같은 스위치를 쓴다.

### 비용

프레임당 상수 연산이다(value-noise 3채널 × 2옥타브, 스프링 부분스텝, 행렬 합성).
패스·드로우·할당을 추가하지 않으며 해상도와 무관하다.
