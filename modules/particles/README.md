# particles

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-23 확인)

## 언제 쓰나

- 착지 먼지·피격 스파크·폭발처럼 리소스 없이 코드만으로 화면 생동감을 채우고 싶을 때.
- 대시·투사체 뒤에 리본 트레일(잔상)을 붙이고 싶을 때.
- 밝은 파티클이 후처리 블룸으로 번지게 하고 싶을 때(선형 HDR 장면 안에서 그린다).

- 직접 그리는 월드 좌표 파편이 바닥에서 튀거나, 미끄러지거나, 발판 밖으로 떨어져야 할 때.

## 쓰는 모양

```js
import { ParticleSystem, screenViewInto } from '@gamekit/particles';

// 품질 티어 프리셋의 particleLimit·trailLimit이 그대로 예산이 된다
const particles = new ParticleSystem(device, { preset: resolvedPreset });

// 타격·착지·폭발 이벤트에서 버스트를 뿌린다
particles.spawn('hitSpark', x, y);
particles.spawn('explosion', x, y, { count: 140 });

// 객체와 함께 소유하는 트레일
const trail = particles.createTrail('dash');
trail.push(unit.x, unit.y); // 매 프레임
trail.release(); // 객체가 사라지면 잔상만 페이드아웃

// 매 프레임: 표현 시간을 전진시키고, 장면 타깃 안에서 그린다
particles.update(dtMs);
device.bindRenderTarget(post.target);
// ... 장면 그리기 ...
particles.draw(screenViewInto(width, height, viewScratch));
device.unbindRenderTarget(post.target);
post.resolve({ ...preset });
```

롤백 게임은 [presentation-events](../presentation-events/README.md) adapter로 연결한다.
예측 버스트가 취소되면 그 그룹을 거칠게 지운다. [juice](../juice/README.md) 타격
adapter와 같은 이벤트에 걸면 플래시+히트스톱+스파크가 한 번에 난다.

```js
import { createParticleHitAdapter } from '@gamekit/particles';

const queue = new PresentationEventQueue({
    adapters: {
        hit: createParticleHitAdapter({ system: particles, positionFor: (id) => units.get(id) }),
    },
});
```

예제: [examples/index.html](./examples/index.html) — 때리기(히트스톱+플래시+스파크),
폭발, 먼지, 대시 트레일을 후처리 블룸과 함께 본다.
표준 연동 형태는 신규 게임 템플릿의 [visual-floor.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/visual-floor.js)와 [main.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/main.js)가 원본입니다.

### 직접 그리는 타격 파편과 바닥

```js
import { ParticleFloor } from '@gamekit/particles';

const radius = 2.55;
const floor = new ParticleFloor({
    height: 0,
    restitution: 0.4,
    friction: 0.3,
    contains: (x, z) => x * x + z * z <= radius * radius,
});
const chip = { x: 0, y: 1.2, z: 0, vx: 2, vy: 1, vz: -1, gravity: 9.81, drag: 0.8 };
// 표시 스텝마다 호출한다. 갱신된 좌표를 현재 카메라에 투영해 그린다.
floor.step(chip, 1000 / 120);
```

`ParticleFloor`는 Canvas와 WebGL 등에서 게임이 직접 그리는 점 입자용이다. +Y가 위인 월드에서 바닥은 `height`(기본 0)이며 `contains(x, z)`를 생략하면 수평으로 무한하다. 영역은 한 스텝에 한 번만 벗어나는 원이나 사각형 같은 발판을 사용한다. 얇은 틈이 있다면 표시 스텝을 더 작게 나눈다.

`step(p, dtMs)`는 위치와 초당 속도를 제자리에서 갱신한다. 중력은 아래 방향 가속도의 크기(기본 9.81), 항력은 초당 감쇠 계수(기본 0)다. 충돌한 스텝에서만 true를 반환한다. 반발 계수는 충돌 뒤 남는 수직 속력 비율이고, 마찰 계수는 충돌할 때 잃는 수평 속력의 비율 및 미끄러지는 동안 중력에 곱할 감속 계수다. 두 값은 0~1이며 기본값은 각각 0.4와 0.3이다. 입자별로 같은 이름의 속성을 지정할 수 있다.

통과한 지점에 바닥이 있으면 남은 시간만큼 반사 궤적을 진행한다. 짧은 재도약은 미끄러짐으로 바꾸고 한 호출에 충돌이 64번 생겨도 같은 처리를 한다. 바닥 아래에서 출발한 입자를 위로 끌어올리지 않는다. 입자의 생성·수명·그리기는 게임이 맡는다.

## 쓰지 말아야 할 때

| 이런 일                  | 대신                                                                       |
| ------------------------ | -------------------------------------------------------------------------- |
| 판정에 쓰는 투사체·충돌  | 게임 시뮬레이션이 판정을 소유한다. GPU 파티클과 바닥 파편은 표현 전용이다. |
| 객체 동결·플래시·스쿼시  | [juice](../juice/README.md)                                                |
| 스프라이트 텍스처 파티클 | 아직 없습니다. 도형+그라데이션 셰이더만으로 그립니다                       |
| 화면 전체 흔들림         | [camera-feel](../camera-feel/README.md)                                    |

## 상세

### 경계 (재사용 전제)

- **ParticleSystem 계산은 GPU다.** 파티클은 롤백 정밀도가 중요하지 않은 항목이라 성능을 우선한다
  (2026-12-23 사용자 확정). 스폰 파라미터를 데이터 텍스처에 한 번 쓰고 정점
  셰이더가 시간 기반 해석식으로 위치를 계산한다. 프레임마다 CPU 시뮬레이션과
  인스턴스 업로드가 없고, 스폰할 때만 텍셀 영역을 부분 업로드한다.
- **GPU 운동은 닫힌 형태만 된다.** 등가속(중력) + 지수 항력 + 씨앗 흔들림까지다.
  바닥 충돌이 필요한 입자만 별도 `ParticleFloor`로 갱신한다. 기존 GPU 입자를 CPU로 읽지 않는다.
- **프레임버퍼를 소유하지 않는다.** 선형 HDR 장면 타깃 안에서 그리면 색값
  1 초과가 블룸 임계를 넘고, 후처리 resolve 뒤에 그리면 화면 공간 효과가
  된다. 색은 선형 premultiplied 값으로 해석한다.
- **시간은 표현 시간 누적이다.** `update(dtMs)`를 멈추면 파티클도 멈춘다.
  객체 단위 히트스톱(juice)과는 무관하다. 누적 1시간마다 기준점을 당겨
  float32 정밀도를 지킨다.
- **예산은 생성 시 고정이다.** 상한은 품질 티어 표(low 500 / med 2,000 /
  high 6,000, 트레일 8 / 24 / 64)를 따른다. 초과 스폰은 우선순위가 같거나
  낮은 오래된 파티클부터 밀어내고, 밀어낼 수 없으면 거부한다. 어느 쪽이든
  `stats.evicted`·`stats.rejected`로 드러나므로 조용히 사라지지 않는다.
- **트레일은 게임이 객체와 함께 소유한다.** 점 이력은 입력 데이터라 CPU에
  두고 리본 정점만 프레임마다 만든다(트레일 수십 개 규모). 객체가 사라지면
  `release()`로 잔상만 페이드아웃시키고, `cancel()`은 즉시 지운다.
- **롤백 취소는 그룹 단위 거친 취소다.** `spawn`이 돌려준 그룹 id로
  `cancelGroup`하면 그 버스트를 지금 지운다. 이미 밀려나 재사용된 슬롯은
  건드리지 않는다. 확정된 버스트는 수명대로 사라진다.

### API

- `new ParticleSystem(device, {capacity, trailCapacity, preset, random})`:
  device는 프레임 밖의 준비된 WebGLDevice. `preset`에 후처리 프리셋 객체를
  넘기면 `particleLimit`·`trailLimit`을 예산으로 쓴다. `random`은 스폰
  무작위 함수 주입(테스트용).
- `spawn(spec, x, y, overrides)` → 그룹 id. spec은 프리셋 이름
  (`landingDust`·`hitSpark`·`explosion`) 또는 스펙 객체.
  `count·lifeMs·speed·size·sizeEnd·spin`은 숫자 또는 `[min, max]` 구간,
  `angle·spread`는 라디안, `gravity`는 `[x, y]` 또는 y 스칼라,
  `drag`는 1/s, `color·colorEnd`는 선형 `[r, g, b]`,
  `alpha·alphaEnd`, `shape`는 `circle|spark|square|ring`,
  `blend`는 `alpha|additive`, `stretch`는 속도 방향 늘어남,
  `wobble`은 흔들림 폭, `originJitter`는 원점 흩뿌림 반경,
  `priority`는 예산 초과 시 보호 순위(높을수록 보호).
- `cancelGroup(group)` → 지운 개수. `clear()`는 전부 지운다(통계 유지).
- `createTrail(spec, overrides)` → 트레일 또는 예산 초과 시 `null`.
  프리셋 `dash`·`projectile`, 옵션 `width·lifeMs·color·alpha·blend·minDistance`.
  트레일은 `push(x, y)`·`release()`·`cancel()`·`alive`.
- `update(dtMs)`: 표현 시간 전진과 트레일 만료.
- `draw(view)` → draw 수. view는 월드→클립 mat3(열 우선 9개).
  화면 픽셀 좌표면 `screenViewInto(width, height, out)`.
  트레일 → 알파 파티클 → 가산 파티클 순서로 최대 4 draw.
- `stats`: `{alive, capacity, spawned, evicted, rejected, trails, trailCapacity, trailRejected}`.
- `PARTICLE_PRESETS`, `TRAIL_PRESETS`: 프리셋 원본(동결 객체).
- `createParticleHitAdapter({system, preset, positionFor, onSpawn})`:
  PresentationEventQueue adapter. `event.payload`의 `preset·x·y·overrides`를
  쓰고, 취소(stop) 시 그룹을 지운다. reversible이라 speculative에도 쓴다.
- `dispose()`: 프레임 밖에서 GPU 자원을 해제한다.

### 비용

- 프레임당 CPU: 시간 누적과 트레일 리본 생성뿐이다. 파티클 수와 무관하다.
- GPU: 알파/가산 각 1 draw, 인스턴스는 예산 상한만큼 정점 셰이더가 돌고
  죽은 파티클은 접혀서 fragment 비용이 없다. 스폰 시 업로드는 파티클당
  96바이트(텍셀 6개) 부분 업로드다.
- 메모리: 데이터 텍스처가 상한 × 96바이트(med 192KiB, high 576KiB).
