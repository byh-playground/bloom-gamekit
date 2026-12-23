# blob-shadow

**대표 사례:** 쓰는 게임이 아직 없습니다. (2026-12-23 확인)

## 언제 쓰나

- 스프라이트·벡터·Canvas2D 게임에서 캐릭터 발밑 접지감을 만들고 싶을 때.
- 점프·비행·낙하에서 착지 지점을 그림자로 읽히게 하고 싶을 때. 높을수록
  그림자가 옅어지고 퍼지며 경계가 흐려집니다.
- PBR 광원이 없는 장면에 광원 계산 없이 그림자 저점을 깔 때.

## 쓰는 모양

```js
import { BlobShadowBatch } from '@gamekit/blob-shadow';

// 품질 티어 프리셋의 shadowLimit이 그대로 예산이 된다
const shadows = new BlobShadowBatch(device, { preset: resolvedPreset });

// 매 프레임 바닥 패스: 배경 뒤, 액터 앞에서 한 번에 그린다
device.bindRenderTarget(post.target);
// ... 배경·바닥 그리기 ...
shadows.begin();
for (const unit of units) {
    // x·y는 발밑 접지점, height는 지면 위로 뜬 높이(표시 포즈 기준)
    shadows.addActor({ x: unit.x, y: unit.groundY, height: unit.height, radius: unit.radius });
}
shadows.draw(view); // 인스턴싱 쿼드 1 draw
// ... 액터 그리기 ...
device.unbindRenderTarget(post.target);
post.resolve({ ...preset });
```

Canvas2D 게임은 수치 코어와 페인터만 씁니다.

```js
import { blobShadowInto, drawBlobShadow2D } from '@gamekit/blob-shadow';

const shadow = blobShadowInto({ x, y: groundY, height, radius }, scratch);
drawBlobShadow2D(context, shadow); // 카메라 변환을 그대로 받는다
```

예제: [examples/index.html](./examples/index.html) — 통통 튀는 친구들, 점프,
그림자/종이 질감 토글, 무리 300으로 예산 초과 표시까지 본다.
표준 연동 형태는 신규 게임 템플릿의 [visual-floor.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/visual-floor.js)와 [main.js](https://github.com/byh-playground/bloom-reference/blob/main/examples/game-template/src/main.js)가 원본입니다.

## 쓰지 말아야 할 때

| 이런 일                    | 대신                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 광원·높이맵 기반 실제 차폐 | [rendering](../rendering/README.md) `Pbr2DRenderer` heightfield 그림자. 겹치면 이중 그림자다                |
| 판정에 쓰는 착지·충돌      | 시뮬레이션입니다. 그림자는 표현 전용이라 위치를 되읽을 수 없습니다                                          |
| 화면 질감·그레인           | [rendering](../rendering/README.md) `PostProcess2D.resolve`의 `paperTexture`·`grain` 선택 옵션              |
| 타격 연출·파티클·카메라    | [juice](../juice/README.md) · [particles](../particles/README.md) · [camera-feel](../camera-feel/README.md) |

## 상세

### 경계 (재사용 전제)

- **rendering 확장이 아니라 독립 모듈이다.** rendering은 렌더러 코어이고
  blob shadow는 높이 감쇠·정렬 계약 같은 표현 정책이라
  juice·particles·camera-feel과 같은 층이다. 번들이 분리돼 안 쓰는 게임은
  비용이 0이다.
- **렌더러 결합은 세 층이다.** 수치 코어 `blobShadowInto`는 렌더러를 모르고,
  `BlobShadowBatch`는 `WebGLDevice`를 주입받아(rendering을 import하지 않음)
  인스턴싱 쿼드 1 draw로 그리며, `drawBlobShadow2D`는 Canvas2D 페인터다.
  three-kit 등 다른 렌더러는 수치 코어만 가져간다.
- **PBR heightfield 그림자와 역할이 다르다.** 그쪽은 광원과 높이맵으로 실제
  차폐를 계산하고, 이쪽은 광원 없이 접지감만 만든다. PBR 장면에 둘을 겹치면
  이중 그림자가 되므로 PBR 게임은 heightfield만 쓴다.
- **정렬 계약: 바닥 패스에서 한 번에 그린다.** 모듈은 정렬하지 않는다.
  그림자는 지면 평면에 누워 있어 y-sort 대상이 아니고, 겹친 그림자가 알파
  누적으로 더 어두워지는 것이 의도다. 액터와 번갈아 그리면 앞 액터의
  그림자가 뒤 액터의 발을 덮으므로 금지다.
- **시뮬레이션·결정론에 닿지 않는다.** 높이는 게임이 표시 포즈에서 넘기고,
  모듈은 시계도 액터 상태도 소유하지 않는다.

### 높이 감쇠 규칙

```text
fade = 1 / (1 + height / heightScale)        // heightScale 기본 radius*2.2
alpha = baseAlpha * fade                     // height=heightScale에서 절반
반경 배율 = 1 + maxGrowth * (1 - fade)       // 기본 maxGrowth 0.9, 유계 성장
softness = baseSoftness + softnessGain * (1 - fade)
중심 오프셋 = (lightX, lightY) * height * lightOffset
```

`alpha`가 0.004 아래로 떨어지면 `visible=false`라 그리지 않는다. 광원
방향 오프셋은 기본 0(머리 위 광원)이며, 비스듬한 광원을 흉내 낼 때만
`lightX`·`lightY`를 준다.

### API

- `blobShadowInto({x, y, height=0, radius, radiusY, squash=0.42, alpha=0.44,
softness=0.55, heightScale, maxGrowth=0.9, softnessGain=0.35, lightX=0,
lightY=0, lightOffset=0.35}, out)` → `{x, y, radiusX, radiusY, alpha,
softness, visible}`. 무상태·할당 없음(out 재사용 시). `softness`는 반경 중
  알파가 떨어지는 비율이다.
- `new BlobShadowBatch(device, {capacity, preset, color=[0.012, 0.014, 0.035]})`:
  capacity 기본은 프리셋 `shadowLimit`(low 128·med 256·high 512), 없으면 256.
  색은 선형 값이다.
    - `begin()`: 프레임 수집 시작.
    - `add(shadow, color?)` / `addActor(pose, color?)`: 넣으면 true, 보이지
      않거나 예산 초과면 false. 초과는 `stats.dropped`에 누적된다.
    - `draw(view)`: 월드→클립 mat3로 1 draw. 비어 있으면 0을 돌려준다.
    - `stats`: `{count, capacity, dropped, drawn}`. dropped가 늘면 티어를
      올릴 신호다.
    - `dispose()`: 프레임 밖에서 호출한다.
- `drawBlobShadow2D(context, shadow, {rgb=[16, 18, 38]})`: Canvas2D 페인터.
  단위 그라데이션을 softness 양자화 키로 캐시해 재사용한다.

### 비용

그림자 수와 무관하게 draw 1회, 인스턴스 업로드는 쓴 만큼(개당 36바이트)만
한다. 채움 비용은 타원 면적에 비례하므로 큰 반경·많은 수가 겹치면 모바일
GPU에서 먼저 드러난다. 예산 상한이 그 상한선이다.
