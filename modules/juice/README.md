# juice

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-23 확인)

## 언제 쓰나

- 타격 순간 맞은 객체만 잠깐 멈추고(히트스톱) 하얗게 번쩍이며 찌그러졌다 출렁이게 하고 싶을 때.
- 별도 애니메이션 없이 대기 호흡·이동 기울기 같은 프로시저럴 모션으로 화면 생동감의 저점을 올리고 싶을 때.
- easing 커브와 스프링이 필요할 때(연출 수치 전용).

## 쓰는 모양

```js
import { JuiceActor } from '@gamekit/juice';

// 객체 수명과 함께 하나씩 소유한다
const juice = new JuiceActor({ breathing: 0.025, tilt: 0.16 });

// 타격 이벤트가 오면
juice.triggerHit({ hitstopMs: 90, flashMs: 110, squash: 0.3 });

// 매 프레임: 보간된 포즈를 넣고 표시 포즈를 받아 그린다
juice.setVelocity(unit.vx);
const out = juice.update(dtMs, { x, y, rotation, scaleX: 1, scaleY: 1, phase }, scratch);
draw(out, { whiteFlash: juice.whiteFlash });
```

롤백 게임은 [presentation-events](../presentation-events/README.md) adapter로 연결한다.
예측 타격이 취소되면 연출도 함께 걷힌다.

```js
import { createJuiceHitAdapter } from '@gamekit/juice';

const queue = new PresentationEventQueue({
    adapters: {
        hit: createJuiceHitAdapter({ actorFor: (entityId) => actors.get(entityId)?.juice ?? null }),
    },
});
```

예제: [examples/index.html](./examples/index.html) — 오른쪽 객체를 때리면 그 객체만 멈추고 왼쪽은 계속 움직인다.
표준 연동 형태는 신규 게임 템플릿의 [visual-floor.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/visual-floor.js)와 [main.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/main.js)가 원본입니다.

## 쓰지 말아야 할 때

| 이런 일                   | 대신                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------- |
| 시뮬레이션 시간·판정 정지 | 아닙니다. juice는 표시 포즈만 붙잡고 판정은 그대로 진행합니다                          |
| 화면 전체 흔들림·줌       | [camera-feel](../camera-feel/README.md). `createJuiceHitAdapter`의 `onHit` 훅으로 연결 |
| 틱 사이 위치 보간         | [interpolation](../interpolation/README.md)                                            |
| 파티클·트레일             | [particles](../particles/README.md)                                                    |

## 상세

### 경계 (재사용 전제)

- **렌더러를 모른다.** 출력은 숫자(표시 포즈·플래시 강도 0..1·스케일 배율)뿐이라
  VectorContext·PBR·three-kit·DOM 어디에도 같은 방식으로 붙는다.
- **시계를 소유하지 않는다.** 호출자가 프레임 경과 시간 `dtMs`를 넘긴다.
  히트스톱은 시간·표현 시계(bounded/fixed 등)와 무관하게 **객체 단위**로만 동작한다.
  맞은 객체의 표시 포즈(위치·스케일·애니메이션 위상)만 붙잡고, 다른 객체와
  시뮬레이션은 그대로 진행한다. 해제 시 현재 보간 포즈로 짧게 블렌딩해 튐을 막는다.
- **중앙 레지스트리가 없다.** `JuiceActor`는 게임이 객체 수명과 함께 소유한다.
  엔티티 id·정리·GC 계약을 모듈이 강제하지 않기 위해서다.
- 입력 포즈는 읽기만 하고 결과는 `out`에 쓴다. 프레임당 할당은 없다(out 재사용 시).

### API

- `EASINGS`, `ease(name, t)`: linear·easeInCubic·easeOutCubic·easeInOutCubic·easeOutBack·easeOutElastic.
  모르는 이름은 오류다.
- `new Spring({value, target, stiffness=170, damping=14})`: 감쇠 스프링.
  `setTarget`·`impulse(속도)`·`snap`·`update(dtMs)`·`settled`.
  damping이 `2*sqrt(stiffness)`보다 작으면 출렁인다.
- `squashScaleInto(amount, out)`: 넓이를 보존하는 스쿼시&스트레치 배율.
  amount>0이면 넓고 짧게, amount<0이면 길게.
- `breathingScaleInto(timeMs, {rateHz, amount}, out)`: 대기 호흡 배율.
- `tiltForVelocity(vx, {maxTilt, speedForMax})`: 이동 속도를 기울기(라디안)로.
- `new JuiceActor({flashMs=90, hitstopMs=60, blendMs=50, squash=0.28, breathing=0, breathingRateHz=0.25, tilt=0, tiltSpeedForMax=300})`
    - `triggerHit({flashMs, hitstopMs, squash})`: 타격 시작. 이미 붙잡혀 있으면 남은 시간을
      늘리기만 하고 붙잡힌 포즈는 바꾸지 않는다. 스쿼시는 히트스톱이 풀린 뒤 보인다.
    - `triggerSquash(amount)`: 스쿼시만 준다(착지·점프·반동). 타격이 아닌 충격에
      `triggerHit`을 flashMs·hitstopMs 0으로 우회 호출하지 않는다.
    - `cancelHit()`: 예측 타격 롤백 취소용. 붙잡힘·플래시·스쿼시를 즉시 걷는다.
    - `setVelocity(vx)`: 기울기 목표 설정(tilt 옵션이 0이면 무시).
    - `update(dtMs, pose, out)`: 표시 포즈를 out에 쓴다. pose 채널은
      `x·y·z·rotation·scaleX·scaleY·phase`(생략 시 기본값), out에는 같은 채널과 `flash`(0..1)가 들어간다.
    - `holding`: 히트스톱으로 붙잡혀 있는지. `whiteFlash`: 불리언 플래시용. `flash`: 강도.
- `createJuiceHitAdapter({actorFor, onHit})`: PresentationEventQueue adapter.
  `event.payload`의 `flashMs·hitstopMs·squash`를 이번 타격 값으로 쓴다.
  reversible이라 speculative 이벤트에도 쓸 수 있고, 취소(stop) 시 `cancelHit`한다.

### hit flash 표준화

플래시 강도는 `flash`(0..1)로 나온다. 불리언만 받는 렌더러는 `whiteFlash`를 넘긴다.
VectorContext에서는 CSS filter 문자열(`brightness(0) invert(1)`)을 직접 만지는 대신
명시 API `context.whiteFlash = true/false`를 쓴다. 기존 filter 경로는 호환을 위해 유지한다.
강도를 알파로 쓰는 렌더러(DOM·three 등)는 `flash`를 그대로 쓰면 된다.
렌더러 셰이더에 분수 강도 플래시를 넣는 것은 별도 판단이다.

### 비용

객체당 프레임 연산은 상수 시간이다(스프링 부분스텝 포함 수십 회 곱셈).
패스·드로우·할당을 추가하지 않는다. 호흡·기울기는 옵션을 켠 객체만 계산한다.
