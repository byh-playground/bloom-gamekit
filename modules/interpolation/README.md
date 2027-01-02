# interpolation

**대표 사례:** [bloom-taekwondo `src/dojang/online-pose.js`](https://github.com/byh-playground/bloom-taekwondo/blob/main/src/dojang/online-pose.js) (2027-01-03 main 확인)

**엄격한 표시 경계 적용 사례 (BLOOM 무술 3종):** 태권도 `PeerPoseView`, [유도 `PoseBuffer`](https://github.com/byh-playground/bloom-taekwondo/blob/main/src/judo/view/pose.js), [검술 `SwordPoseView`](https://github.com/byh-playground/bloom-taekwondo/blob/main/src/sword/view/pose.js)는 싱글·온라인의 권위 주기만 달리하고 같은 `PresentationSession` 경계를 사용한다. 태권도의 관절·샌드백·격파판, 유도의 관절·잡기 연결·힘/방향, 검술의 몸·검·절단 조각·과일은 타입·세대를 선언한 같은 표시 프레임에서 읽는다. 피격·승패·입력 승인 같은 권위 판정은 별도로 유지한다.

**소비 게임 검증:** [presentation-contract.json](https://github.com/byh-playground/bloom-taekwondo/blob/main/presentation-contract.json)은 3종의 로컬/온라인 입력 표본 진입점과 실제 렌더 경계를 선언한다. [physical-pose-timeline.mjs](https://github.com/byh-playground/bloom-taekwondo/blob/main/tests/physical-pose-timeline.mjs)는 연속 포즈·부속·생명주기·지터를, [presentation-contract.mjs](https://github.com/byh-playground/bloom-taekwondo/blob/main/tests/presentation-contract.mjs)는 누락 및 원본 우회 결함 주입이 실패하는지를 검증한다.

**기존 저수준 사례:** [pinmori `src/renderer.js`](https://github.com/byh-playground/pinmori/blob/main/src/renderer.js) (2026-12-19 main 확인). 기존 소비 게임은 rally-frontier, bloom-takraw, budmori-io, yarn-mayhem 등이다.

**HTML 실행 프리뷰:** [interpolation](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/interpolation.html) · [interpolation-frame](https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/interpolation-frame.html)

## 언제 쓰나

- 고정 tick 시뮬레이션의 결과를 **렌더 프레임 사이에서 부드럽게** 그리고 싶을 때. 새 snapshot이 와도 지금 그리던 곡선에서 이어 갑니다(continuous retarget).
- 그려지는 객체의 필드별 보간 방식(위치·선형·각도 등)을 스키마 하나로 정하고 싶을 때(`RenderObject.renderSchema`).

## 소비 게임의 기본 진입점: PresentationSession

싱글과 온라인에서 동일한 표시 경로를 사용한다. 두 권위의 실행/수신 주기만 설정에서 바꾼다. 생존 유닛·부속품의 전체 목록을 틱마다 전달하면 등록과 제거를 런타임이 관리한다. 실제 그리기에서는 같은 `PresentationFrame`의 선언된 값만 읽는다. 원본을 복사한 뒤 보간할 수 있는 필드만 덮어쓰는 fallback은 허용하지 않는다.

```js
import { PresentationSession, RenderObject } from '@gamekit/interpolation';

class WorldDisplayState extends RenderObject {
    static renderSchema = { phase: this.STEP, actors: this.STEP };
}

// stepMs는 게임의 권위 틱 계약에서 가져온다. 표시는 한 틱 지연이 기본,
// 온라인 수신 지터에는 최대 2.5틱 목표로 적응한다.
const presentation = new PresentationSession({
    stepMs: authorityStepMs,
    networked: online,
    metadataType: WorldDisplayState,
});

// Worker에서 수신한 전체 snapshot의 표현 필드만 즉시 추출한다.
// 이동 좌표를 metadata로 넣거나 원본을 렌더러에 넘기지 않는다.
presentation.capture(
    {
        timeMs: snapshot.timeMs,
        revision: snapshot.revision,
        sequence: snapshot.sequence,
        mode: snapshot.mode,
        metadata: {
            phase: snapshot.phase,
            actors: snapshot.actors.map((a) => ({ id: a.id, generation: a.generation })),
        },
    },
    receivedAtMs,
    (roster) => {
        for (const actor of snapshot.actors) {
            roster.point(actor.id + ':root', actor.position, actor.generation);
            roster.pose(actor.id + ':hand', actor.hand, actor.handRotation, actor.generation);
            roster.scalar(actor.id + ':aim', actor.aim, actor.generation);
        }
    },
);

// 초기 표시 프레임이 준비되기 전에는 draw 콜백이 실행되지 않는다.
presentation.present(frameNowMs, (frame) => {
    for (const actor of frame.metadata.actors) {
        const root = frame.require(actor.id + ':root', actor.generation);
        const hand = frame.require(actor.id + ':hand', actor.generation);
        // 몸체, 부속품, 카메라, 공간 HUD는 이 frame의 값으로 함께 그린다.
        drawActor(actor.id, root, hand, frame.scalar(actor.id + ':aim', actor.generation));
    }
});
```

- `PresentationRoster.register(id, type, source, generation, options)`는 기존 `RenderObject.renderSchema`를 그대로 사용한다. `point`, `pose`, `scalar`는 각각 위치·정규화 quaternion 자세·연속 scalar의 공통 스키마다. quaternion은 같은 세대에서 부호를 맞추어 보간하고 `frame.pose(id, point, quaternion, generation)`로 단위 길이의 회전을 얻는다. `frame.point`, `frame.scalar`, `frame.require`, `frame.forEach`는 미등록 또는 없는 필드를 원본으로 대체하지 않는다.
- 지정된 스키마의 모든 필드는 필수이며 미정의 필드·중복 ID·누락 필드·불연속으로 명시하지 않은 세대 재사용은 실패한다. 구조 자체가 바뀌는 값은 별도로 선언한 `STEP`/ `STATE_KEY` metadata(분리·동결된 값) 또는 명시된 새 identity로 다룬다. 표시 metadata의 스키마는 연속값을 허용하지 않는다. 불연속 객체/mesh의 무거운 고정 자료는 안정적인 ID만 metadata에 두고 게임의 asset registry에서 찾는다. 게임 판정, 확정 점수, 명령 유효성은 권위 데이터에서 읽는다.
- 같은 revision의 오래된 표본은 거부한다. 같은 표시 시각의 새 sequence는 허용한다. 방 전환·재시작·롤백 snapshot을 새 revision과 `mode: 'reset' | 'load' | 'rollback'`으로 전달한다. 모드 변경 시 기존 session을 버리고 같은 생성 경로를 사용한다. 초기 session은 한 틱 준비 시간을 기다리며, 명시한 reset에서만 초기 표본을 즉시 맞춘다. 소유자가 교체되면 generation을 올린다. 보관 이력 안에서 재등장한 같은 ID의 세대 역행은 실패한다. 이력보다 오래 전에 사라진 ID의 세대는 권위 소유자가 유지한다. Session roster는 권위 snapshot 경계의 topology를 소유한다. 기존 런타임의 sub-tick `initialSource/initialTimeMs/endTimeMs` 이벤트는 여기에 조용히 섞지 않고 명시적인 presentation event 또는 저수준 timeline 계약으로 분리한다.
- `present(now, draw)`는 동기 호출 한 번으로 frame을 열고 닫는다. `frame(now)`를 직접 쓰는 어댑터도 다음 capture/frame 전까지만 유효한 표시 모델을 읽는다. `require`가 반환하는 모델은 그 프레임의 분리·동결된 DTO다. 나중 표본을 그려도 기존 DTO 값이 바뀌지 않는다. 대규모 숫자 표시에는 `forEachIdentity`와 `scalarsInto(id, floatArray, offset, generation)`를 써서 선언한 순서대로 Float32Array/Float64Array에 직접 써 넣는다. `point/pose/scalar`도 선언된 숫자만 읽어 호출자 저장소에 복사한다. 표시 모델은 영구 상태나 리플레이 원본으로 보관하지 않는다. 이력은 최대 지연+정해진 작은 여유분으로 제한하고 안정적인 roster/패킷 배열을 재사용한다.
- 렌더 노드가 시뮬레이션 노드와 동일한 기존 방식은 `ActorRegistry.create/add` 등록을 유지한다. `presentation.captureActors(actors, header, now)` 후 `presentation.present(now, frame => actors.presentRequired(frame, (visibleRoots, visibleParts) => draw(visibleRoots, visibleParts)))`로 자동 등록된 노드의 표시 시각을 공유한다. 선택된 시각에 존재하는 actor의 root·part 목록만 draw 콜백에 제공한다. 새 노드가 아직 표시 시각에 없으면 목록에 들어가지 않고, 삭제된 노드는 이전 구간이 살아 있는 동안 목록에 남는다. 게임은 공급된 목록만 그리고 GPU 자원도 해당 표시 수명이 끝난 뒤 해제한다. 손으로 필터링한 원본 capture나 현재 scene 전체를 무조건 그리는 경로는 쓰지 않는다. 분리된 Worker snapshot 방식은 위 roster adapter가 표시 topology를 직접 소유한다.
- 기존 `PresentationRuntime`/ `ActorRegistry.present`는 이미 배포된 게임의 저수준 계약을 유지한다. 새 연속 이동 게임과 이번 대표 소비 게임에는 위 strict session 경계와 [아키텍처 검사](../quality/presentation-architecture.md)를 기본으로 사용한다. 기존 제품에 일괄 강제하지 않는다. `MultiplayerController.createPresentationSession({metadataType})`도 같은 시간 설정을 사용한다.
- 실제 렌더에서 10/20/60TPS와 60/120fps의 움직이는 actor를 비교하고, 지터·reset·롤백·동적 spawn/부속품 누락을 재현한다. 예상 채널을 고의로 제거하거나 raw 좌표로 바꿔 테스트가 실패하는지 확인한다. `node modules/interpolation/tests/presentation-session.mjs`는 strict schema, roster, 붙은 quaternion 포즈, topology와 시간 경계 및 mutation 실패의 공통 회귀다.

## 액터 생성과 함께 보간 등록

소울모리처럼 시뮬레이션과 화면이 노드를 공유하면 생성 함수에서 한 번 등록합니다. 같은 번들(interpolation 또는 multiplayer)에서 런타임과 어댑터를 함께 가져오세요.

```js
const actors = new ActorRegistry({ adapter: TransformPose });
const mob = actors.create(root);
mob.add(rig);
actors.create(player, { mode: 'predicted' });
actors.create(sprite, { adapter: SpritePose });

// 전투 틱마다 전체 목록을 즉시 전달합니다.
runtime.capture({ revision, sequence, timeMs, entities: actors.capture() }, now);

// 화면 프레임마다 동기 호출합니다.
actors.present(runtime.frame(now), () => {
    SpritePose.writeMatrix(instance.matrix, sprite, width, height);
    instance.z = sprite.z;
    draw();
});
```

- TransformPose는 position과 rotation에 set(x, y, z)가 있는 노드를 받습니다. SpritePose는 x, y, z, rotation(라디안)을 읽고 Pbr2DRenderer에 제출할 단위 사각형의 행렬을 만들 수 있습니다. 정렬과 그리기는 게임이 담당합니다.
- 새 렌더러는 RenderObject를 상속해 정적 renderSchema, capture(out, node, phase), apply(node, pose)를 구현합니다. snapshot 단계는 보간 목표를, restore 단계는 그리기 직전의 실제 값을 저장합니다. apply는 둘 다 받아야 합니다. 부품은 add(node, adapter)로 등록하며 기본값은 레지스트리의 어댑터입니다.
- 순간이동 직후 mob.reset()을 호출하고 다음 틱을 캡처합니다. 방 전환 시 actors.reset()과 기존 시계의 revision 및 reset 패킷을 함께 사용합니다. mob.destroy()는 부품까지 해제합니다. 장면과 GPU 자원 해제는 게임에서 처리합니다.

### 같은 방의 롤백 보정

소울모리처럼 같은 방에서 입력을 재실행한 뒤에는 생존 액터의 등록을 유지합니다. 새 revision으로 보간 이력을 끊을 수 있습니다. 매번 `actors.reset()`을 부르면 루트와 관절의 세대가 모두 바뀌어 캡처 객체를 다시 만듭니다.

```js
// 재실행이 끝난 뒤 한 번 캡처한다. 다음 일반 틱은 같은 revision에서 sequence를 증가시킨다.
runtime.capture({ revision: ++revision, sequence: 0, mode: 'reset', timeMs, entities: actors.capture() }, now);
```

ID·세대·스키마가 같은 평면 숫자 포즈는 새 revision에서도 내부 표본 배열을 재사용합니다. 이전 프레임과 공개 모델은 무효화됩니다. 사라진 액터는 해제하고, 교체·부활·순간이동으로 자세가 단절되는 개체는 개별 초기화합니다. 방 교체나 새 세션에서 기존 레지스트리를 재사용할 때는 전체 초기화와 새 revision을 함께 적용합니다.

`TransformPose`는 세 회전 성분이 모두 같으면 Euler 설정을 생략합니다. 그리는 동안 바꾼 회전은 복귀 시 다시 적용합니다. 어댑터가 회전값 외의 부수 효과를 필요로 한다면 자체 `apply`에서 처리합니다.

## 쓰는 모양

```js
// pinmori/src/renderer.js에서 발췌 (멀티플레이 분기 줄임)
import { PresentationRuntime } from '@gamekit/multiplayer';

function createWorldPresentation(multiplayer = false) {
    if (multiplayer) return pinmoriMultiplayer.createPresentation();
    const stepMs = CONFIG.timing.simulationStepMs;
    return new PresentationRuntime({ stepMs, delayMs: stepMs, clock: 'bounded' });
}

// 틱마다 전체 표시 목록을 packet으로 캡처합니다.
const packet = {
    revision: this.presentationEpoch,
    sequence: state.tick,
    timeMs: state.elapsedMs || 0,
    mode: discontinuity ? 'reset' : 'continuous',
    entities,
};
this.presentation.capture(packet, tickTimeMs);

// 렌더 프레임마다 화면 프레임 시각으로 표시 프레임을 엽니다.
const frame = this.presentation.frame(frameNowMs);
```

어느 시계를 넘길지 고르지 않습니다. `capture`에는 표본이 나온 시각(틱 예정 시각), `frame`에는 화면 프레임 시각을 넘기면 표시 시계는 이 모듈이 맞춥니다([표시 시계](#표시-시계)).

### 움직이는 표시값의 롤백 보정

`CorrectionOffset`은 같은 개체에서 롤백 보정 전의 마지막 표시값을 이어서 그릴 때 쓰는 선택형 스칼라입니다. `interpolation.js`와 `multiplayer.js`에서 가져옵니다. 위치 축과 체력처럼 시간이 지나며 바뀌는 수치마다 별도 인스턴스를 사용합니다.

```js
import { CorrectionOffset } from './multiplayer.js';

const xOffset = new CorrectionOffset({ durationMs: 120 });
// 롤백 직후. 보정 전 실제로 그렸던 x에서 이어갑니다.
xOffset.correct(previousDisplayedX, correctedPose.x, frameTimeMs);
// 표시할 때마다 현재 표본에 남은 보정량만 더합니다.
const displayedX = xOffset.sample(currentPose.x, frameTimeMs);
```

- 보정량은 `이전 표시값 − 보정 직후 목표값`에서 시작해 `durationMs` 안에 선형으로 0에 도달합니다. 다음 보정은 가장 최근의 실제 표시값을 시작점으로 사용합니다. 목표값은 매 프레임 갱신할 수 있고 표시 시각은 뒤로 가지 않습니다.
- 새 개체·부활·순간이동 등 표시를 바로 바꿀 때 `reset()`을 호출합니다. 수치는 호출자가 표시 모델에만 씁니다. 타임라인의 revision 변경과 기존 불연속 처리는 원래 규칙을 따릅니다.

## 쓰지 말아야 할 때

| 이런 일                                 | 대신                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------ |
| 프레임 지연을 보정하려고 시뮬 dt 바꾸기 | 하지 않습니다. 고정 tick은 [simloop](../simloop/README.md)               |
| 보간 결과로 권위 상태 덮어쓰기          | 하지 않습니다. 표현 전용입니다                                           |
| 효과·소리를 같은 표시 시각에 맞추기     | [presentation-events](../presentation-events/README.md) `present(frame)` |

## RenderObject와 점 경로 표시 모델

`RenderObject`는 그려지는 객체의 좁은 슈퍼클래스입니다. 타이머·입력·게임 규칙을 소유하지 않습니다. 하위 타입은 `static renderSchema`와 `render(context, model)`만 작성합니다. 스키마는 중첩 트리가 아니라 **필드 경로 → 상속된 보간 상수**의 1:1 맵입니다.

```js
import { RenderObject, PresentationRuntime } from './interpolation.js';
class Unit extends RenderObject {
    x = 0;
    y = 0;
    angle = 0;
    hp = 100;
    roll = { progress: 0 };
    kind = 'unit';
    static renderSchema = {
        x: this.LINEAR,
        y: this.LINEAR,
        angle: this.ANGLE,
        hp: this.LINEAR,
        'roll.progress': this.LINEAR,
        kind: this.STEP,
    };
    render(renderer, model) {
        renderer.rect(model.x, model.y, 20, 20, [0, 1, 0, 1], model.angle);
    }
}
const unit = new Unit();
const presentation = new PresentationRuntime({ stepMs: 100 });
// 기존 시뮬 틱 이후 한 번. 전체 생존 목록입니다.
presentation.capture(
    { revision: 0, sequence: 0, timeMs: 0, entities: [{ id: 'u', generation: 0, source: unit }] },
    performance.now(),
);
// 프레임 시각을 한 번 읽고 몸체/그림자/HUD에 같은 모델을 공유합니다.
presentation.render(unit, renderer, performance.now());
```

- `LINEAR=0`, `ANGLE=1`, `STEP=2`, `DECAY=3`, `CYCLE=4`는 코드 상수입니다. DECAY는 값 상승을 새 flash/반동의 시작으로 간주해 해당 필드만 즉시 맞춥니다. CYCLE은 0..1 정규화 진행률이 감소하면 1을 지나 앞으로 순환합니다(0.75→0의 중간은 0.875). 일반 LINEAR 감소를 초기화로 추측하지 않습니다. 타이머와 상태 전환도 아래 스키마 정책으로 선언하며, 소비자가 동작별 조건과 reset 필드 목록을 따로 관리하지 않습니다.
- 경로는 타입당 한 번 컴파일하며 부모 스키마와 같은 경로는 하위 타입이 우선합니다. 부모 전체 경로와 자식 경로를 동시에 선언하는 충돌(`roll`과 `roll.progress`), 빈 구간, prototype 관련 키, getter는 거부합니다. 첫 사용 후 스키마 변경은 지원하지 않습니다. 새 스키마는 새 타입으로 명시적으로 전환합니다.
- `roll.progress`는 원본과 모델에서 동일한 중첩 위치를 뜻합니다. null 부모는 null, 없는 필드는 부재로 유지하며 0으로 대체하지 않습니다. 생성된 모델은 일반 객체이고 원본 prototype·메서드·미등록 필드는 없습니다. Proxy와 this 교체는 사용하지 않습니다.
- `STEP` scalar 외에 명시적으로 선언한 plain-data 배열/객체도 지원하지만 표본을 복사하며 렌더 모델과도 참조를 공유하지 않습니다. 순환/네이티브 객체/함수/accessor는 거부합니다. 객체 참조는 별도 렌더 identity의 ID로 전달하세요. 배열 전체 STEP은 불연속 교체이며 수치 보간이 아닙니다. `points.0.x`는 고정 슬롯입니다. 재정렬 가능한 배열을 인덱스 기반으로 보간하지 말고 항목별 안정적인 entity ID로 등록합니다. 동적 키 wildcard는 없습니다.
- `capture`의 revision/sequence/timeMs/mode, generation, teleport, resetFields는 아래 timeline과 같은 계약입니다. `initialSource`는 새 identity의 명시적 전체 시작 source이며 불연속 reset/teleport가 우선합니다. 입력 검증은 전체 packet을 준비한 뒤 원자적으로 반영합니다.
- `sample(id, generation, nowMs)`는 재사용하는 중첩 모델 또는 null을 반환합니다. null이면 그리지 않습니다. `modelFor(source, nowMs)`는 등록한 객체/현재 유효 모델만 받으며 복사한 원본이나 삭제된 모델을 원본 fallback으로 그리지 않습니다. 명시적인 `entity.type`으로 기존 plain-data 시뮬을 RenderObject 하위 타입의 스키마에 연결할 수도 있습니다. 모델 쓰기는 권위 상태를 바꾸지 않지만 호출자는 표시 모델을 영구 상태로 저장하지 않습니다.
- `snapshotRenderModel(type, source)`는 죽은 객체의 고정 이펙트 anchor처럼 명시적으로 순간 표본이 필요한 곳에만 사용합니다. 선언된 필드만 분리하고 보간 이력이나 source 참조를 보관하지 않습니다. 생존 객체의 누락 track을 원본 값으로 대신 그리는 fallback이 아닙니다.
- `render(source, context, nowMs)`는 **정상적인 source.render(context, model) 호출**입니다. private 필드와 arrow 메서드의 this를 바꾸지 않습니다. 임의의 JS 렌더 함수가 외부 원본을 직접 읽는 것까지 모듈이 차단하지는 못합니다. 소비자 렌더 함수는 모델만 읽도록 코드 검증해야 합니다.

### 필드 정책으로 전환과 시작 표본 선언

```js
static renderSchema = {
  x: this.POSITION_X, y: this.POSITION_Y,
  'clip.key': this.STATE_KEY,
  'clip.leftMs': this.COUNTDOWN_MS,
  'clip.progress': this.CYCLE,
};
```

`COUNTDOWN_MS=5`와 `COUNTDOWN_SECONDS=6`은 비음수 countdown을 표현합니다. 연속 표본에서 `max(0, 이전 값 − 시뮬 timeMs 차이 × 단위 비율)`과 일치하면 기존 곡선을 연결합니다. 예상 감소와 다른 값이면 새 timer 구간으로 간주해 **해당 필드 부모 경로 범위**의 표본을 새 값으로 맞춥니다. 고정 세계 시각에 대해 1ms/ms 또는 .001seconds/ms로 감소하는 필드만 선택하세요. 가변 로컬 시간 배율의 임의 수치를 countdown으로 추측하지 않습니다. float roundoff에는 단위별 1μs와 표현 정밀도 허용 오차를 사용합니다.

`STATE_KEY=7`은 STEP과 같은 scalar 출력이지만 변경되면 같은 부모 범위의 표시 구간을 새로 시작합니다. `clip.key`는 `clip.*`만 새로 연결하고 root x/y는 계속 보간합니다. `clip.timer.leftMs`의 countdown은 `clip.timer.*`만 구분합니다. 상위 구간을 구분하려면 그 구간에 실제로 있는 키 필드를 STATE_KEY로 선언합니다. 경로 prefix는 문자열 부분 일치가 아니라 segment 경계로 컴파일합니다. 키는 finite number/string/boolean/null/undefined만 허용하며 순환 객체나 사용자 함수를 실행하지 않습니다. 모듈은 키 값의 이름이나 게임 동작을 해석하지 않습니다.

`POSITION_X/Y/Z=8/9/10`, `ORIGIN_X/Y/Z=11/12/13`은 LINEAR과 같은 수치 보간에 축 역할을 부여합니다. 타입당 각 역할 축은 한 필드만 선언하며 duplicate는 거부합니다. 필드 경로 자체는 어떤 이름도 가능합니다. 새 continuous identity에서 대응 origin 값이 있으면 해당 position을 origin부터 이어 그립니다. `SPAWN_LINEAR=14`는 새 continuous identity의 해당 수치를 0부터 연결합니다. 기존 identity에는 다시 적용하지 않으며 명시 `initialSource`가 자동 seed보다 우선합니다. 초기 reset/load/rollback 또는 teleport는 모든 seed보다 우선하여 실제 표본으로 맞춥니다.

`new PresentationRuntime({stepMs: 100, snapDistance: 160})`은 선언된 position 축의 이전/현재 차이가 임계치를 넘으면 그 identity를 snap합니다. position 역할이 없으면 적용하지 않고 미등록 x/y 속성을 읽지 않습니다. 이 옵션은 위치 불연속을 표현하는 정책이며 실제 이동/충돌을 판정하지 않습니다. 게임 어댑터는 source/type/identity와 세계 생명주기만 전달하고 timer/phase/발사 이름을 검사하거나 필드별 reset 목록을 만들 필요가 없습니다.

로컬 `capturePreview`에도 같은 `STATE_KEY` 부모 범위 경계를 적용합니다. 첫 fork 표본은
명시 `initialSource` 또는 authority target과, 이어지는 표본은 이전 preview target과 비교합니다.
따라서 root에 둔 teleport/respawn serial은 전체 preview pose를 즉시 맞추고,
중첩 action key는 위치 보간을 유지하면서 해당 action 범위만 맞춥니다.
지연 authority의 과거 구간까지 즉시 버릴 때는 capture의 `teleport: true`를 함께 사용합니다.

### 선택적 제한적 외삽

입력 preview의 `snapshotPreview(entities)`는 선언 필드의 detached 시작 model을 만듭니다. `capturePreview({revision,sequence,timeMs,phaseStartMs,stepMs,entities},nowMs)`는 실제 fork의 다음 표본을 저장하며 `sample/modelFor/render`가 같은 시간 곡선을 읽습니다. 고정 미래 pose를 RAF마다 그대로 반환하지 않습니다. 방향/상태 교체도 Unit 조건문 없이 같은 schema 정책을 따르고 authority capture에서 그 시각 preview pose로 correction을 연결합니다.

`new PresentationRuntime({ stepMs: 100, extrapolation: { fields: ['x', 'y'], maxMs: 100 } })`는 지정한 LINEAR 계열 필드(LINEAR/POSITION/ORIGIN/SPAWN_LINEAR)만 최근 두 시뮬 표본의 속도로 예측합니다. 기본값은 꺼짐입니다. 수신 순간의 기존 표시와 새 예측의 차이는 stepMs 동안 줄이며, maxMs를 넘으면 마지막 예측 위치를 유지합니다. 보정이 한도 뒤에도 진행하지 않도록 `maxMs >= stepMs`를 요구합니다. HP·경험치를 자동 외삽하지 않고 ANGLE/STEP/DECAY/CYCLE/countdown/key 외삽은 거부합니다. 필드 구간·teleport·세계 reset은 해당 속도와 보정 이력을 초기화합니다.

이 기능은 충돌/급정지/최신 사용자 입력을 예측하지 않습니다. fresh local input response는 [simloop LocalInputPreview](../simloop/README.md#선택적-로컬-입력-미리보기)의 별도 opt-in capability입니다. 이 PresentationRuntime는 그 capability가 전달한 선택 local schema model을 즉시 읽고, confirmed capture에서 이전 preview pose를 reconciliation 시작점으로 사용합니다. remote tracks는 덮어쓰지 않습니다.

### 비용

양의 `delayMs`를 사용하는 `PresentationRuntime`은 현재 표본 외에 identity당 최대 `ceil(delayMs / stepMs) + 2`개의 이전 보간 구간을 보관합니다. 생존 identity 수 N, 선언 필드 수 F, 이 상한 H에 대해 보간 이력의 보관 비용은 O(NFH)이며 누적 실행 틱 수에 비례하지 않습니다. 삭제·세대 교체·reset은 기존 수명 계약을 따릅니다. 경로 점의 `durationMs`·`maxPoints` 한도는 별도입니다.

지연 구간이 한도를 벗어나면 같은 id·generation·schema에서만 쓸 예비 구간을 identity당 최대 하나 보관합니다. 다음 capture는 이 구간의 필드·구조 배열과 reset Set을 재사용합니다. 예비 구간은 현재 읽을 수 있는 이력에 속하지 않으며 source·model·path 참조를 비웁니다. 이전 구조 벡터도 각 구간이 직접 소유하므로 예비 배열을 덮어써도 이웃 구간의 null·누락·배열 구조가 바뀌지 않습니다. 객체/배열 STEP 잎은 여전히 원본과 분리해 복사하고 과거 STEP 객체 자체를 수정하지 않습니다. packet 전체의 필드·경로 검증이 끝난 뒤에만 이력을 교체하며, 실패하면 표시 시계·프레임·기존 이력을 유지하고 임시 참조를 정리합니다. 지연 없는 표시·외삽·로컬 preview의 정책은 바뀌지 않습니다.

같은 살아 있는 identity의 새 revision도 이 예비 저장 공간을 활용합니다. reset/load/rollback packet이 모두 검증되면 이전 활성 구간의 저장 공간을 다음 예비 구간으로 돌려 씁니다. 새 revision의 모델과 표시 시계는 새 표본에서 시작하고, 이전 경로와 모델은 유효 기간을 마칩니다.

표본 수집과 새로운 시각의 sample은 선언 필드 수와 경로 구조에 비례합니다. authority와 preview 모두 같은 identity·nowMs의 반복 sample/modelFor는 이미 계산한 모델을 재사용합니다. 몸체·그림자·HUD는 한 프레임 시각을 공유하며 모델을 수정하지 마세요. 같은 시각의 새 capture/capturePreview나 preview 해제는 해당 캐시를 무효화합니다. 모델과 중첩 객체·STEP 출력은 재사용하지만 capture에는 identity 등록·구조가 있는 STEP 표본·경로 등의 할당이 남습니다. 스칼라 STEP 표본은 순환 그래프 검사용 Set을 만들지 않고, 배열/객체 STEP을 처음 만날 때만 검사 Set을 만듭니다. 중첩 값은 같은 검사 그래프를 공유하며 원본과 분리하고 순환·accessor 거부를 유지합니다. 원본 객체의 선언 필드가 accessor인지는 그 객체에서 필드가 처음 생길 때 한 번 검사하고, 이후 capture는 own 속성 확인과 일반 읽기만 합니다. 같은 객체의 필드를 나중에 getter로 다시 정의하는 것은 지원 계약 밖입니다. 같은 구간·보류 상태 안의 다음 sample은 움직이는 수치 필드와 경로 머리만 다시 씁니다. 전체 원본 세계를 복사하지 않으나 큰 subtree를 STEP으로 선언하면 그 비용은 발생합니다. 함수/상수 선언 방식 자체의 속도 우위나 zero-allocation을 주장하지 않습니다. 개발 중 임시 단위 검증 후 코드는 제거하고, 실제 Chromium 입력→중첩 모델→WebGL 픽셀의 고정 시나리오를 로컬에서 실행합니다.

렌더러·DOM·Worker·넷코드와 독립적인 presentation timeline입니다. 시뮬레이션이나 자체 타이머를 실행하지 않습니다.

## 최소 사용

```js
import { InterpolationTimeline } from './interpolation.js'; // dist 브랜치에서 받은 단일 파일
const view = new InterpolationTimeline({
    stepMs: 100,
    schema: { x: 'number', y: 'number', z: 'number', health: 'number', angle: 'angle', state: 'discrete' },
});
const pose = {};
view.accept(
    {
        revision: 0,
        sequence: 0,
        timeMs: 0,
        entities: [
            { id: 'player', generation: 0, values: { x: 10, y: 20, z: 0, health: 100, angle: 0, state: 'idle' } },
        ],
    },
    performance.now(),
);
// 기존 게임 rAF 안에서 호출. 반환 false이면 해당 identity를 그리지 않습니다.
const now = performance.now();
if (view.sampleInto('player', 0, now, pose)) {
    // camera, body root, shadow는 같은 pose를 사용합니다.
}
```

실제 번들을 읽는 [실행 예제](./examples/index.html)와 [고정 브라우저 E2E](../../project/tests/browser.e2e.mjs)를 사용합니다. 프로젝트 루트에서 `npm ci`, `npm test` 후 정적 서버를 열어 예제를 확인하세요. 별도 CPU·할당 측정은 `npm run benchmark:interpolation`입니다.

## 공개 계약

- `new InterpolationTimeline({schema, stepMs})`: stepMs는 양의 유한 ms이며 생성 후 고정됩니다. TPS 변경은 새 timeline과 초기 snapshot으로 명시적으로 전환합니다. schema는 평평한 필드 선언입니다. `number`는 선형 보간, `angle`은 radians 최단 회전(반 바퀴의 부동소수점 동률은 음의 방향, 허용 오차 `Number.EPSILON * 2π`), `discrete`는 수신 즉시 전환입니다. 각도 출력은 `[0, 2π)` 범위이므로 경계의 숫자 표기는 감깁니다.
- `accept(packet, nowMs) → boolean`: packet은 `{revision, sequence, timeMs, entities, mode?}`입니다. revision·sequence·generation은 음이 아닌 safe integer, id는 비어 있지 않은 문자열입니다. timeMs는 유한 시뮬레이션 시각이며 음수도 허용됩니다. 서로 다른 revision 사이에서는 되감을 수 있습니다.
- `entities`는 **전체 현재 생존 목록**입니다. 누락한 id는 즉시 despawn됩니다. 모든 선언 필드는 각 `values`에 반드시 있어야 합니다. sparse patch·deep path·object-valued discrete는 지원하지 않습니다. 게임의 기존 mirror에 delta를 반영한 후 이 계약으로 어댑트하세요. 추가 게임 필드는 무시하며 전체 엔티티를 clone하지 않습니다. discrete는 string/boolean/null/유한 number만 허용합니다.
- `sampleInto(id, generation, nowMs, out) → boolean`: caller가 소유한 쓰기 가능한 일반 객체에 선언 필드만 기록합니다. 유효 identity가 없으면 false이며 out은 그대로입니다. 이전 out을 그리지 않도록 반드시 반환값을 확인하세요. frozen 객체·setter·Proxy·packet accessor 등의 사용자 코드 부작용은 지원 계약 밖입니다.
- `size`는 현재 생존 track 수입니다. 원본 packet·schema·게임 객체를 수정하지 않습니다. 선언 필드의 scalar만 복사합니다.

### 시간과 순서

수신과 sample에는 **같은 main-realm 시계**(performance.now()·rAF timestamp)의 ms를 넘깁니다. 표시 시계는 이 모듈이 소유하고 되돌아가지 않습니다([표시 시계](#표시-시계)). 같은 시각에 여러 entity를 평가하거나 여러 packet을 받아도 됩니다. Worker performance.now()처럼 기준이 다른 시계는 섞지 않습니다. timeMs는 순서 검증에만 쓰며 receipt와 차감하지 않습니다.

### 표시 시계

계약은 한 줄입니다: **프레임 읽기가 표시 시계를 흘리고, capture는 표본만 넣습니다.** 어떤 프레임 시각에서 읽든 표시 시각·자세·개체의 존재는 같은 한 시점의 것이고, 표시 시각은 뒤로 가지 않습니다.

`PresentationRuntime`과 `InterpolationTimeline`에 넘기는 시각은 두 가지이고, 게임은 받은 값을 그대로 넘깁니다.

| 호출                                                             | 넘기는 시각                                                                       | simloop에서 받는 값        |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| `frame(nowMs)` · `sample` · `sampleInto` · `displayTime` 등 읽기 | 화면 프레임 시각(rAF timestamp). 콜백이 도는 시각(`performance.now()`)이 아닙니다 | `render`의 `frameTimeMs`   |
| `capture(packet, nowMs)` · `accept`                              | 표본이 나온 시각: 그 틱의 예정 시각(온라인 표본은 받은 시각)                      | `onAdvance`의 `tickTimeMs` |

`clock: 'bounded'`(지연 표시의 권장 설정):

- 표시 시계는 읽기(`frame` 등)와 시각을 받는 명령(`setRate`·`finish`)으로만 앞으로 갑니다. 표시 시각은 프레임 시각이 늘어난 만큼만 흐릅니다. 콜백이 도는 시각으로 읽으면 앞선 주 스레드 작업(틱 등)만큼 늦어져 표시 시각 증가가 프레임마다 흔들립니다(발배구에서 8~28 ms).
- `capture`는 표시 시계를 밀지 않고, 표본을 **지금 표시 시계**(마지막으로 읽은 프레임 시각)에 넣습니다. 표본이 나온 시각이 다음 프레임 시각보다 뒤여도 표시가 튀지 않습니다.
- 예외는 하나입니다. 표시가 최신 표본에 닿아 멈춰 있을 때(또는 첫 표본) 온 표본은 그 표본이 나온 시각(`nowMs`)에 넣고 표시 시계도 그 시각으로 갑니다. 이전 프레임 시각에 넣으면 표시가 표본 예정보다 최대 한 프레임 앞서 나중에 한 번 더 멈춥니다. reset·rollback 직후는 표시가 그 표본에 닿아 있으므로 다음 표본이 이 경우입니다.
- 따라서 **프레임을 읽지 않고 capture만 이어지면 표시 시계는 흐르지 않습니다**(숨은 탭, 프레임 없는 시험 코드). 그동안 쌓인 표본은 표시 부채 하한(`delayMs + stepMs`)만 남기고 생략되고, 다음 프레임은 그 하한에서 이어집니다. 실제 시간이 흐른 만큼 표시도 흐르게 하려면 그 시각의 프레임을 읽습니다.
- 표본이 예정보다 늦게 나와도, 그때 표시가 아직 이전 표본에 닿지 않았으면 흐르던 그대로 이어집니다(늦은 만큼 멈추지 않습니다).

`clock: 'fixed'`(기본):

- capture 시각이 표시 시계를 밉니다(`origin`·즉시 retarget이 수신 시각 기준이기 때문에 이전 뜻 그대로입니다). capture 뒤에 그보다 오래된 프레임 시각을 읽으면 capture 시각으로 읽으므로, 그 프레임의 표시가 그 차이만큼 앞섭니다. 프레임 시각만으로 흐르는 표시가 필요하면 bounded를 씁니다.

두 시계 공통:

- 과거 시각은 크기와 상관없이 예외 대신 지금 표시 시계로 읽습니다(이전에는 `RangeError`). rAF timestamp가 직전 호출보다 과거인 것도, 밀린 틱의 예정 시각이 표시 시계보다 한참 과거인 것도 정상입니다. 시계 오용(단위 착오, `Date.now()` 등)은 이 모듈이 검출하지 않습니다. 유한한 수인지만 검사하므로, 같은 main-realm 시계의 ms를 넘기는 것은 호출자 책임입니다.
- 선택된 로컬 입력 preview(`capturePreview`·`releasePreview`)의 시각은 표시 시계를 밉니다. preview는 입력 즉시 반응이 목적이라 콜백 시각을 쓰고, preview를 쓰는 화면은 그 프레임의 표시가 그만큼 앞설 수 있습니다.
- 지금 표시 시뮬레이션 시각은 `frame(nowMs).timeMs`(`InterpolationTimeline.displayTime(nowMs)`)입니다. 게임이 "표시가 최신 틱에 닿았는지"를 직접 판단할 일은 없습니다.
- `PresentationRuntime.frame(nowMs).nextTickNeededAtMs`는 최신 확정 표본에 도달하는 로컬 프레임 시계의 시각입니다. 적응 배속을 포함하고, 최초 두 개의 연속 표시 시각이 생기기 전, 고정 시계, 일시정지 또는 종료 꼬리에서는 `null`입니다. 진단용 읽기이며 실제 보간은 변경하지 않습니다.

낮은 revision, 같은 revision의 중복/낮은 sequence, 뒤로 간 timeMs는 false로 거부합니다. sequence가 커도 timeMs가 같으면 허용합니다. 거부된 packet은 clock도 진행시키지 않습니다. malformed 신규 packet은 throw하며 전체 snapshot과 clock을 원자적으로 유지합니다. 정상 입력은 plain-data 객체여야 합니다.

첫 표본은 기본적으로 snap합니다. 새 identity의 명시적 `initialValues`가 있으면 아래 생명주기 계약대로 시작 pose를 연결합니다. 이후 수신 순간 기존 곡선을 평가한 위치부터 최신 목표까지 stepMs 동안 연결합니다. 마지막 rAF pose를 시작점으로 재사용하지 않습니다. 같은 시각의 coalesced packet들은 같은 출발점에서 최신 목표로 향합니다. 완료 후에는 대기하며 외삽하지 않습니다.

이는 buffer 없는 chase 정책입니다. 130/70ms 지터나 누락 틱은 속도 변화·대기·빠른 따라잡기를 만들 수 있습니다. 목표가 멀리 도약해도 자동 teleport threshold는 없습니다. 숨은 500ms 지연, 등속 보장, 네트워크 지터 해결을 주장하지 않습니다.

### 다음 표본의 게시 마감

같은 전투에서 두 표시 경로의 갱신을 서로 다른 화면에 나눌 때, 직전 표시 프레임의 `captureDeadlineMs(packet.timeMs)`로 다음 **연속 표본**의 마감을 확인합니다. 인수는 새 표본의 **시뮬레이션 시각**이고, 반환값은 `frameTimeMs`와 비교할 **로컬 프레임 시각**(둘 다 ms)입니다. 조회만으로는 시계나 표본이 바뀌지 않습니다. [simloop의 PresentationStages](../simloop/README.md#표시-준비와-게시를-나누는-presentationstages)에 이 값을 넘기면 마감에 도달한 화면을 그리기 전에 게시를 끝냅니다.

- `nextTickNeededAtMs`가 미래여도 새 표본을 넣는 순간 표시 부채의 하한이 현재 표시 시각을 넘어설 수 있습니다. 이때는 두 경로가 서로 다른 시각을 그리지 않도록 `null`을 반환합니다. 게임에서 이력 길이를 다시 계산할 필요가 없습니다.
- 일반 속도의 `bounded` 시계에서만 이월합니다. 최초 구간, 최신 표본 도달, 고정 시계, 적응 배속 설정, 일시정지·배속 변경 중, 종료 꼬리, 같거나 이전 시각의 표본이면 `null`입니다. 이 경우 이월하지 않고 기존 `capture`의 검증과 처리 순서를 따릅니다.
- 원본을 바꾸기 전 대기 작업을 완료합니다. 순간 이동이나 시점 재설정처럼 즉시 반영할 상태는 직접 게시합니다. 새 revision으로 넘어갈 때 이전 작업과 마감을 버립니다. 새 프레임이나 캡처 후 오래된 프레임의 메서드를 호출하면 오류가 납니다.

### 생명주기와 게임 표현

- 기존 id의 generation이 바뀌면 기본적으로 snap합니다. 생성 세대는 게임이 관리합니다. 삭제된 identity를 요청하면 false이고, 재등장에는 새 generation을 쓰세요.
- `entity.resetFields: ['fieldA', 'fieldB']`는 그 필드만 수신 즉시 목표값으로 맞춥니다. 나머지 필드는 수신 시각의 기존 곡선에서 계속 연결합니다. 예를 들어 게임이 판단한 타이머 재시작·표현 세기 상승을 resetFields로 전달하면 위치 필드를 함께 순간이동시킬 필요가 없습니다. 알려진 schema key만 허용하며 중복·잘못된 형식·unknown key는 전체 packet을 원자적으로 거부합니다. 빈 배열은 아무 필드도 reset하지 않습니다.
- `entity.initialValues`는 schema 전체 scalar 필드를 갖는 선택적 시작 pose입니다. track이 없거나 generation이 달라진 **새 identity**에만 적용하며, continuous packet 수신 시각부터 stepMs 동안 initialValues→values를 연결합니다. 게임이 정한 발사 시작점 등에서 첫 공개 표본까지 연결할 때 사용할 수 있습니다. 같은 generation의 기존 track에 전달하면 검증만 하고 무시하므로 진행 중 곡선을 되돌리지 않습니다. 삭제 후 재등장에도 사용할 수 있지만 새 generation 관리는 게임 책임입니다. sparse initialValues는 지원하지 않으며 값을 복사하므로 caller 변경이 진행 중 곡선을 바꾸지 않습니다.
- 특정 entity의 `teleport: true`는 그 수신 순간 snap합니다. teleport와 전체 reset/load/rollback은 initialValues보다 우선해 목표 pose로 snap합니다. 이 경우에도 제공된 initialValues/resetFields는 검증합니다. initialValues와 resetFields를 함께 쓰면 선택된 필드는 처음부터 목표값이며 나머지는 seed에서 연결합니다. discrete 필드는 언제나 수신 시점의 목표값입니다.
- 전체 load/reset/rollback은 **더 큰 revision**과 `mode: 'load' | 'reset' | 'rollback'`을 함께 전달합니다. 모든 track을 새 snapshot으로 교체하고 snap합니다. 이전 revision의 늦은 packet은 거부합니다. 초기 packet은 어느 mode든 가능합니다. 이후 revision 변경을 continuous로 처리하지 않습니다.
- hitstop·공격 애니메이션·사망 표현은 게임 소유입니다. 몸체 애니메이션만 정지한다면 root pose는 계속 공유하고 애니메이션 phase만 멈추세요. 전체 presentation 시간을 멈출 때는 receipt와 sample 둘 모두에 동일하게 변환한 논리 presentation clock을 적용해야 합니다. raw authority XYZ로 바꿨다가 이전 보간으로 되돌리는 방식은 사용하지 않습니다.

## 비용과 확인 범위

생존 entity 수 N, 선언 필드 수 F일 때 accept는 O(NF)이며 Map과 entity별 track·두 field 배열을 새로 만듭니다. 생성자에서 필드 인덱스 Map을 한 번 만들며, resetFields를 제공한 accept는 O(R) 검증/적용과 작은 Set을 추가합니다(R은 reset 필드 수). initialValues는 O(F) 검증과 복사 비용이 있고, 새 identity에서 그 배열을 시작 pose로 재사용합니다. 기존 identity나 강제 snap에서 제공한 불필요한 initialValues도 계약 검증을 위해 복사하므로 필요할 때만 전달하세요. 원자적 갱신을 위해 accept 중 이전/새 track이 잠시 함께 존재합니다. sample은 O(F)이고 caller out을 재사용하며 snapshot/pose 객체를 새로 만들지 않습니다. 성능이 필요한 게임은 전체 snapshot 어댑터 비용도 따로 측정해야 합니다. 이 첫 구현에 delta cache·history buffer·pool을 숨기지 않습니다.

E2E는 실제 Worker 이동에서 추출한 표본, 10/20/30 TPS·60Hz 위상, 지터·coalescing·순서 거부·rollback·load·teleport·identity 재사용·원본 불변·유한 값·각도·discrete를 검사합니다. fixture의 출처와 범위는 JSON에 있습니다. 20/30 TPS는 표본의 시각을 재구성한 보간 검증이며 해당 게임을 그 TPS로 실행했다는 의미가 아닙니다.

`npm run benchmark:interpolation`의 별도 Node benchmark는 256 entity의 sample/accept batch CPU p50/p95와 heap 변화, 재사용 output 수를 로그로 출력합니다. heap 변화는 GC가 포함된 관찰값이지 총 할당량이나 0-allocation 증명이 아닙니다. 별도 V8 통계 프로파일은 accept/sampleInto 호출 스택의 추정 할당 바이트를 기록하며 수집된 객체도 포함합니다. 샘플 간격은 1024 bytes이고 0 추정도 실제 0 할당을 증명하지 않습니다. Chromium 통합 검사는 실제 독립 ESM 3개와 DOM 입력·고정 틱·rAF·WebGL 픽셀·texture/alpha/order·생명주기를 확인합니다. 모바일·기기 FPS·GPU 성능·전체 게임 통합은 별도 검증 대상입니다.

### 일정한 시뮬레이션 시각의 snapshot 표시

`InterpolationTimeline({schema,stepMs,delayMs:stepMs*2})`는 revision 시작에서 로컬 표시 clock과 simulation time을 대응시키고, 고정 지연을 둔 시뮬레이션 시각의 두 snapshot 사이를 표시합니다. 수신 때마다 1틱 보간을 재시작하지 않으며 같은 callback에 여러 tick이 도착해도 중간 구간을 보존합니다. 지연은 0~16틱이며 0은 기존 즉시 retarget 방식입니다. 순간이동·revision reset은 이전 history를 끊습니다. 없는 미래는 추정하지 않고 마지막 snapshot에서 멈춥니다. 입력 송신이나 권위 시뮬레이션에는 지연을 추가하지 않습니다.

### 선택적 최신 기준 표시 시계

`PresentationRuntime`과 `InterpolationTimeline`은 `clock: 'bounded'`와 양의 `delayMs`를 선택할 수 있습니다. 기본값은 `clock: 'fixed'`입니다. 두 시계의 시각 계약은 [표시 시계](#표시-시계)에 있습니다. 이 모드는 수신·sample에 같은 wall clock을 전달하면서, 시뮬레이션 `timeMs`는 언제나 원래 틱 단위(`tick * stepMs`)로 유지합니다. replay 배속은 `setRate(rate, nowMs)`로만 바꾸고 packet의 틱 시각에 배속을 다시 곱하거나 나누지 않습니다.

- 명시적인 reset/load/rollback은 목표를 snap하며 그 순간 `frame.timeMs`도 해당 목표의 시뮬레이션 시각에 맞춥니다. 이후 새 표본은 이전에 표시하던 위치에서 다음 목표로 부드럽게 따르므로 정상적으로 표본이 도착할 때 약 한 표본 구간 뒤에서 움직일 수 있습니다. 이는 reset 직후 이미 본 화면을 다시 되감아 `delayMs`를 채우지 않는 최신 기준 정책입니다. 최초 packet이 continuous라면 기존 생성·seed·지연 수명 규칙을 따릅니다. 표본이 늦어지면 마지막 표본에서 화면과 표시 시계가 함께 멈추고 다음 표본이 오면 그 위치에서 목표까지 이어집니다.
- 일괄 catch-up으로 최신 표본이 표시 시각보다 `delayMs + stepMs`보다 더 앞서면 오래된 **표시** 구간만 생략하고 그 하한으로 한 번 이동합니다. 권위 시뮬레이션 틱·입력·상태는 변경하지 않습니다. 따라서 긴 중단의 과거 경로를 모두 재생하는 정책이 필요한 곳은 기본 fixed clock을 쓰세요.
- `setRate(rate, nowMs)`는 이전 rate로 `nowMs`까지 진행한 뒤 새 rate를 적용합니다. rate는 유한한 0 이상의 값이며 0은 표시 일시정지입니다. 일시정지 중에도 capture를 받을 수 있지만 표시 모델·경로는 정지 시점에 고정합니다. 이력은 최신 제한 구간으로 정리하고, 재개 시 오래된 표시 부채는 위의 하한에 맞춥니다. 명시적 새 revision은 일시정지 중에도 새 장면을 표시합니다.
- `PresentationRuntime.frame(nowMs)`의 `revision`과 `timeMs`는 이 표시 epoch와 실제 표시 시뮬레이션 시각입니다. 첫 표본 전의 bounded `timeMs`는 `null`이므로 아직 효과를 진행하지 마세요. 몸체·발사체·경로·효과가 같은 프레임과 이 시각을 사용해야 합니다. `InterpolationTimeline.displayTime(nowMs)`도 같은 시각을 제공합니다. 틱 이벤트의 시각은 `eventTick * stepMs`이며 replay 배속으로 별도 변환하지 않습니다.
- 선택된 로컬 입력 preview는 원래의 즉시 입력 wall clock을 유지합니다. preview 해제는 bounded 표시 시계가 해당 권위 표본에 도달할 때까지 이어집니다. 표시 pause 중에는 선택된 preview도 현재 표시 모습으로 고정합니다.

#### 멀티플레이용 적응형 표시 여유

`new PresentationRuntime({ stepMs: 100, delayMs: 100, clock: 'bounded', adaptiveMaxDelayMs: 250 })`는 실제 권위 표본을 받은 로컬 시각과 틱 간격의 차이로 흔들림을 추정합니다. 입력·권위 상태·RTT는 읽지 않습니다. 표본 적용 시각과 도착 시각이 다르면 `capture(packet, frameTimeMs, receivedAtMs)`를 사용합니다(같은 로컬 단조 시계). 묶인 패킷은 마지막 틱에만 실제 도착 시각을 넘기고, 나머지 또는 재생·복원된 틱에는 `null`을 넘겨 수신 관측에서 제외합니다.

표시 위치를 과거로 돌리지 않으며, 정상 1배 재생에서 최대 ±5%로 보정합니다. 안정된 뒤에만 여유를 줄이고, 상한을 넘는 큰 공백은 여전히 마지막 확정 자세에서 멈출 수 있습니다. `adaptiveMaxDelayMs`는 목표 여유 상한이며, 표시 이력은 그 값에 한 틱의 표시 부채 여유를 더해 제한합니다. reset·load·rollback 및 명시적 재생 속도 변경은 이전 수신 관측을 이어 쓰지 않습니다. `view.pacing`은 현재 목표(ms)와 적용된 표시 배속을 반환합니다. 미사용이면 `null`입니다.

`frame(nowMs, { waitingForTick })`에 확정 데이터를 기다릴 수 있는 플레이 프레임만 표시하면 위 도착 간격 외에 실제 재생 고갈도 관찰합니다. 클라는 확정 큐가 비었을 때 `true`, 실행 대기 중인 확정 틱이 있으면 `false`를 넘깁니다. 동기화·전환 중에는 생략합니다. 단발 고갈은 목표 여유를 올리지 않고, 확인된 재생 여유가 과하게 차면 짧은 안정 구간 뒤 최대 1.10배로 부드럽게 줄입니다. 버퍼 상한으로 흡수할 수 있는 반복 고갈은 최소 여유를 늘리며, 상한을 넘기는 긴 공백은 무리하게 쫓지 않습니다. 안정되면 단계적으로 원래 수준으로 돌아갑니다. 속도 조정·대기 상태는 시뮬레이션 틱과 입력 확정에 영향을 주지 않습니다. `view.headroomFeedback`에서 실제 고갈 횟수와 여유 하한을 조회할 수 있습니다.

#### 마지막 틱 이후의 유한한 효과 재생

경기·리플레이가 끝나 더 이상 권위 표본이 오지 않더라도 마지막 틱에서 시작한 효과가 끝날 시간이 필요할 수 있습니다. 마지막 표본을 캡처한 뒤 `view.finish({ tailMs }, nowMs)`를 한 번 호출하면, bounded 표시 시계는 마지막 시뮬레이션 시각부터 유한한 `tailMs`까지 같은 속도로 진행한 다음 멈춥니다. `frame.timeMs`와 그 프레임을 소비하는 이벤트 큐는 함께 진행하며, 유닛·경로는 마지막 권위 표본을 넘어 외삽하지 않습니다. 새로운 시뮬레이션 틱이나 게임 상태는 생성하지 않습니다. `tailMs`는 효과 소유자가 결정한 유한한 0 이상의 시간이며, 무한 재생은 허용하지 않습니다.

이미 표시가 마지막 틱에 도달하기 전이라면 그 구간을 먼저 정상 진행합니다. `setRate(0, nowMs)`는 tail도 멈추고 재개·배속은 같은 시계에 반영됩니다. 중복 `finish`는 기한을 늘리지 않고 `false`를 반환합니다. 완료 후 같은 revision의 새 표본은 거절하며, 명시적 새 revision의 reset/load/rollback이 terminal 상태를 해제합니다. 실제 입력 예측은 경기가 끝날 때 정리해야 하므로 `finish`는 로컬 preview를 제거하고, terminal 중에는 새 preview를 선택하거나 캡처하지 않습니다. 기존 fixed 시계에는 이 기능을 적용하지 않습니다. `InterpolationTimeline`에도 같은 `finish({ tailMs }, nowMs)` 계약이 있습니다.

`frame.terminalComplete`가 참이면 표시 효과 소유자는 그 프레임의 이벤트를 전달하기 전에 기존 `queue.setPresentationActive(false)`를 호출해 활성 및 대기 중인 일시 효과를 정리할 수 있습니다. 확정 즉시 전달되는 제어·HUD 이벤트와 권위 기록은 유지됩니다. 새 재생에는 기존 계약대로 새 큐를 사용합니다. 스칼라 `InterpolationTimeline`에서는 `isTerminalComplete(nowMs)`로 같은 완료 여부를 확인합니다. 일시정지 중 `finish`는 그 시각의 권위 화면을 보존하며 preview만 제거합니다.

일시정지 순간에는 표시 중인 모델·경로를 한 번 분리하므로 그때 표시 객체와 선언 필드 수에 비례하는 일시 비용과 메모리가 듭니다. 이후 캡처 횟수에 따라 고정 화면 이력을 무한히 쌓지는 않습니다. `modelFor`는 최신 등록 source의 같은 id/generation만 고정 모델로 연결하고, 삭제되거나 세대가 바뀐 source는 연결하지 않습니다. 모델과 프레임은 기존대로 외부에서 수정하거나 영구 보관하지 마세요.

## 권장 진입점: 한 표시 프레임

[실행 예제](./examples/frame.html) · [예제 코드](./examples/frame-demo.js)

생성·이동·경로·제거는 게임에서 다시 보간하지 않습니다. `PresentationRuntime`의
`capture`로 전체 표시 스냅샷을 주고, RAF마다 `frame(nowMs)`를 한 번 열어 그 프레임만 읽습니다.
기존 `InterpolationTimeline`은 작은 scalar 전용 API이며 동일한 내부 지연 구간 처리를 사용합니다.
Runtime에 `delayMs`가 없으면 기존 수신 시각 기반 동작을 유지합니다. TPS와 표시 지연은 게임 설정입니다.

```js
class ShotView extends RenderObject {
    static renderSchema = { x: this.POSITION_X, y: this.POSITION_Y, color: this.STEP };
    static renderPath = { x: 'x', y: 'y', durationMs: 400, maxPoints: 64 };
}
const view = new PresentationRuntime({ stepMs: 1000 / 30, delayMs: 2000 / 30 });
// 먼저 빈 전체 스냅샷으로 시계 기준을 정한 뒤, 매 완료 tick마다 capture합니다.
view.capture({ revision: 0, sequence: 0, timeMs: 0, entities: [] }, receiptNow);
view.capture(
    {
        revision: 0,
        sequence: 1,
        timeMs: stepMs,
        entities: [
            {
                id: 'shot-1',
                generation: 0,
                type: ShotView,
                source: shot,
                initialSource: launchPose,
                initialTimeMs: 0,
                // 한 tick 내부 반사/굴절이 있을 때만 게임이 실제 경유점을 제공합니다.
                pathPoints: [{ timeMs: stepMs / 2, x: collisionX, y: collisionY }],
            },
        ],
    },
    nextReceiptNow,
);
const frame = view.frame(performance.now());
frame.forEach((model, id, generation) => {
    frame.pathInto(id, generation, reusablePoints);
    drawTrail(reusablePoints);
    drawBody(model);
    drawShadow(model);
});
```

- `frame.nowMs`는 표시 시계(받은 시각을 되돌아가지 않게 보정한 값), `frame.timeMs`는 권위 상태의 표시 시뮬레이션 시각입니다.
- `frame.sample(id,generation)`, `modelFor(source)`, `forEach(visit)`, `pathInto(id,generation,out)`는 추가 시각 인자를 받지 않습니다.
- 생성: `initialSource`와 `initialTimeMs`로 첫 구간을 선언합니다. 기본 시작은 `timeMs-stepMs`입니다. 선언한 생성 시각 전에는 표시하지 않습니다. seed가 없으면 처음 포착된 시각부터 표시합니다.
- 이동: 같은 ID/generation의 완료 tick 사이를 보간합니다. 위치·각도·타이머의 기존 schema 정책을 그대로 사용합니다.
- 경로: `renderPath`를 선언하면 tick 끝점을 자동 수집합니다. `pathPoints`는 해당 구간 안의 시뮬레이션 ms 순서이며, 본체도 이 경로를 따라 보간합니다. 미래 표본은 표시하지 않고 끝점을 본체와 일치시킵니다. 과거 꺾인 점을 현재 좌표로 덮어쓰지 않습니다.
- 보관 상한은 `durationMs`와 `maxPoints`입니다. maxPoints가 먼저 차면 가장 오래된 점을 버리므로 아주 조밀한 경로는 더 짧게 보일 수 있습니다. 두 끝점 사이 곡선이나 충돌 지점은 추측하지 않습니다.
- 제거: 종료 표본의 `endTimeMs`와 `source`를 주면 해당 시각의 마지막 자세까지 이어 그린 뒤 그 시각부터 숨깁니다. 마지막 자세를 모르고 전체 표본에서 제외하면 기존 자세를 제거 경계까지 유지합니다. **현재 시뮬레이션 배열이 아니라 `frame.forEach`를 순회**해야 이 수명을 지킬 수 있습니다.
- generation 교체·teleport·reset/load/rollback은 기존 경로를 이어 붙이지 않습니다. reset/load/rollback은 새 revision, 낮아진 sequence로 명시합니다. 전환 시 스냅 정책이며 과거 효과를 보존하는 임의 추정은 하지 않습니다.
- 한 프레임에서 모듈 모델은 빌려 읽는 데이터입니다. 다음 프레임/캡처 이후 보관하거나 수정하지 마세요. 게임이 추가 외형 필드를 합치려면 게임 소유의 재사용 표시 객체에 복사합니다.

### 로컬 preview·부착물·카메라

`selectPreview` + 기존 `LocalInputPreview`의 `presentation` 연결을 사용합니다.
`frame.sample/modelFor/forEach`는 선택된 로컬 ID에서 preview를 먼저 반환하고,
나머지 ID는 지연된 권위 상태를 반환합니다. 따라서 같은 RAF라고 모든 객체의
시뮬레이션 시간을 같게 만들거나 로컬 입력에 `delayMs`를 강제하지 않습니다.

```js
presentation.selectPreview([{ id: 'local-actor', generation: 0 }]);
// LocalInputPreview({presentation, ...})가 capturePreview를 게시합니다.
const frame = presentation.frame(now);
const actor = frame.sample('local-actor', 0);
if (actor) {
    drawActor(actor);
    drawAttachedLight(actor.x, actor.y);
    camera.follow(actor);
}
```

부착 관계와 상대 위치, 색·굵기·모양은 게임 소유입니다. 예측 분기와 권위 상태의
schema/ID/generation이 일치해야 합니다. preview 경로의 예측 생성·제거는 현재 지원하지 않습니다.
선택된 preview에 `pathInto`를 요청하면 오류입니다. 즉시 preview는 캐릭터와 그 부착 외형에
사용하고, 확정 투사체는 권위 표시 경로에 둡니다. 별도 preview Runtime이 필요한 게임도
같은 RAF `now`로 프레임을 열고 선택된 모델 하나를 본체·부착물·카메라에 함께 전달합니다.

### 누락 방지의 범위

모듈은 선언된 필드만 분리하며 raw source prototype/미선언 필드로 fallback하지 않습니다.
등록되지 않은 객체는 null, 경로 미선언은 오류, 다른 프레임/캡처 이후 사용한 프레임은 오류입니다.
이 검사는 프레임 경계의 작은 검사이며 매 프레임 전체 상태 복사나 필드 Proxy를 사용하지 않습니다.
렌더 함수가 전역/클로저/`this`로 시뮬레이션을 직접 읽는 것까지 JavaScript API가 차단하지는 않습니다.
소비 코드 검토·기존 검사에서 동적 렌더 배열의 raw 참조와 `Object.create(simObject)` fallback을 금지하세요.
정적 배경 데이터와 HUD의 현재 gameplay 값은 게임이 별도로 소유할 수 있습니다.

검증은 기존 `npm test`의 실제 브라우저 시나리오에 통합되어 있습니다. 생성 첫 구간,
굴절점/미래 경로, 지연 제거, rollback/generation/teleport, preview 선택과 프레임 만료를 확인합니다.

### 명시적 마지막 표본과 단일 tick 수명

`delayMs > 0`인 continuous capture에서 기존 identity의 `source`를 마지막 자세로,
`endTimeMs`를 해당 자세의 시뮬레이션 시각으로 전달합니다. 이전 완료 tick부터 그 시각까지
동일한 schema·경로로 보간하고, `endTimeMs`부터 frame에서 제외합니다.
종료 시각은 이전 capture와 현재 packet의 `timeMs` 사이여야 합니다.
명시적 종료 경로는 이동 거리 기반 snap 임계값으로 잘라내지 않습니다.

한 tick 안에서 태어나고 사라진 identity는 다음처럼 생성 표본과 마지막 표본을 함께 전달합니다.

```js
view.capture(
    {
        revision: 0,
        sequence: 1,
        timeMs: 100,
        entities: [
            {
                id: 'short-shot',
                generation: 0,
                type: ShotView,
                initialSource: launchPose,
                initialTimeMs: 10,
                source: impactPose,
                endTimeMs: 80,
            },
        ],
    },
    receiptNow,
);
```

새 종료 identity는 명시적 `initialSource`와 `initialTimeMs`가 필요하며 시작은 종료보다 앞서야
합니다. 둘 다 현재 capture 구간 안에 있어야 합니다. 종료 객체는 다음 packet의 생존 목록에
다시 넣지 않습니다. 유효한 이전 history는 표시 수명이 끝날 때까지 보관하고, 기존 세대 교체·
rollback·reset에서 폐기합니다. 즉시 표시(지연 0), reset/load/rollback packet, teleport에 종료
표본을 넣는 것은 오류입니다. pause와 배속은 같은 표시 시계를 따릅니다.

게임이 실제 생성·충돌·종료 시각과 자세를 기록해야 합니다. 모듈은 누락된 탄환이나 충돌을
추측하지 않습니다. 피해 숫자·효과음 같은 이벤트는 기존 `PresentationEventQueue`에서 같은
표시 시각에 전달합니다. 이동 경로와 이벤트 자원 수명을 별도 보간기로 중복 구현하지 않습니다.

지연 표시에서 선택적 상태 전환은 원자적입니다. `STATE_KEY`/countdown reset은 목표
시뮬레이션 시각까지 이전 부모 범위의 키·중첩 필드·object/null/누락 구조를 함께 유지하고,
경계에서 목표 상태로 함께 바뀝니다. object/array 구조 변경도 자식 필드를 함께 유지하며
관계없는 위치 필드는 계속 보간합니다. 명시적 `initialSource`는 필드값과 초기 구조를
함께 제공합니다. 이 정책은 지연 authority에 적용되며 즉시 preview와 기본 수신 시각
모드의 기존 타이밍은 유지합니다.
지연 모드의 continuous capture는 유효한 로컬 preview 연결을 유지합니다. `releasePreview(nowMs)`는
현재 로컬 pose에서 해당 authority checkpoint까지 별도 표시 연결을 만들고, 지연 시계가
checkpoint에 도달하면 기존 authority 구간으로 넘깁니다. 과거 위치·action을 즉시 재노출하거나
preview의 수신 시각/필드를 authority의 시뮬레이션 이력에 덮어쓰지 않습니다.
새 preview는 이 연결에서 이어집니다. teleport/reset/rollback·generation 변경·삭제는
이 연결도 폐기합니다. 강제 `clearPreview()`는 즉시 제거이며 정상 입력 해제에 쓰지 않습니다.
지연 없는 모드의 preview→authority 보정은 유지합니다.

동결된 plain 부모의 직계 schema 필드가 모두 scalar이면 검증된 표본을 객체·schema별 약한 캐시로 재사용합니다. 변경 가능한 부모, 배열, 객체/배열 STEP 잎은 캐시하지 않습니다. 얕게 동결된 부모 아래의 가변 값은 매 capture에서 다시 복사하며, accessor·finite·필드별 검증은 최초 표본에도 그대로 적용합니다. 캐시는 원본 객체 수명을 늘리지 않습니다.
