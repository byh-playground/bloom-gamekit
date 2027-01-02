# BLOOM GameKit

동작·발차기·펀치 학습 요청은 [새 게임에서 바로 학습하기](./modules/motion-training/README.md#새-게임에서-바로-학습하기)에서 공통 Colab과 검증 절차를 확인합니다.

브라우저 게임을 위한 모듈형 JavaScript 게임 개발 키트입니다. 입력, 시뮬레이션, 렌더링, 온라인 대전, 저장, UI 등 필요한 기능만 골라 조합할 수 있습니다.

각 모듈은 독립적인 공개 API와 사용 예제를 제공합니다. 게임 전체를 관리하는 범용 엔진이 아니라 개별 기능을 재사용하는 라이브러리입니다.

**[공개 배포 파일](https://github.com/byh-playground/bloom-gamekit/tree/dist)** · [모듈 소스](./modules/) · [배포 버전 및 변경 이력](./project/docs/releases.md)

## 핵심 관점

공통 기능을 독립적인 모듈로 구성하고, 필요한 기능만 조합하여 게임을 개발합니다. 성능과 확장성을 고려하며 기능 추가에 따른 기존 코드의 변경을 최소화합니다.

| 핵심 관점               | 설명                                           |
| ----------------------- | ---------------------------------------------- |
| `#PerformanceFirst`     | 성능 최적화를 구조 설계 단계부터 고려          |
| `#Modularity`           | 필요한 기능만 독립적으로 선택하여 사용         |
| `#Composition`          | 공통 기능의 조합을 통한 다양한 시스템 구성     |
| `#SeparationOfConcerns` | 공통 기술과 게임 고유의 규칙 분리              |
| `#Reusability`          | 게임마다 동일한 기능을 반복 구현하지 않는 구조 |

## 제작 도구

- [컷노트 열기][p-storyboard] · [사용법과 AI 전달 형식](./modules/_storyboard/README.md): 모바일·PC에서 컷별 구도를 그리고 설명과 함께 HTML 한 파일로 내보냅니다. 게임 런타임에 포함하지 않는 제작 도구입니다.

[p-storyboard]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/storyboard.html

## 하려는 일 → 모듈

필요한 기능을 아래에서 선택하세요. 각 모듈 README에는 사용 방법, API, 적용 조건과 예제가 있습니다. 바로 보기 링크로 브라우저 데모를 실행할 수 있습니다.

사용 프로젝트는 저장소 이름으로 표시합니다. 쌀콩팡 = `rally-frontier`, 발배구 = `bloom-takraw`.

### 검증·재현·계측

| 하려는 일                                                                                    | 모듈                                                                                                                                                                                                     | 바로 보기                                                         | 쓰는 게임                                                |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------- |
| 같은 장면을 주소 한 줄(`?debug=1&scene=…&tick=N`)로 열어 확인·캡처하고, 작업 전후를 비교한다 | [debug-tools](./modules/debug-tools/README.md) `installDebugHost`(가상 시계 `freezeClock`) + 명령줄 실행기 `dist/debug-scene.mjs` `runDebugScene` + 장면 실행은 [scenario](./modules/scenario/README.md) | [접촉 탭][p-contacts]                                             | rally-frontier, bloom-takraw                             |
| 카드·타이틀·도움말 안에서 격리된 실제 게임 실행을 재생한다                                   | [scenario](./modules/scenario/README.md) `createScenario`·`createScenarioSurface`                                                                                                                        | [scenario][p-scenario]                                            | rally-frontier, budmori-io, bloom-bounko                 |
| 공개 게임 소개(전체 화면 iframe 시연)를 붙인다                                               | [scenario](./modules/scenario/README.md) `installShowcase`                                                                                                                                               | [scenario][p-scenario]                                            | meow-tumble, squish-born, yarn-mayhem, bloom-sketch-town |
| 기록한 경기의 최종 hash를 확인하고 전용 Worker에서 시간축과 화면을 전달한다                  | [replay](./modules/replay/README.md) `playReplay`, `replayTimeline`, `installReplayPlayer` (기록은 rollback `exportReplay`)                                                                              |                                                                   |                                                          |
| 저장→불러오기→재실행으로 결정론이 깨지는 틱을 찾는다(synctest)                               | [deterministic](./modules/deterministic/README.md) `runSyncTestAsync`                                                                                                                                    |                                                                   | rally-frontier                                           |
| 스냅샷 저장 후 변경되는 체력 등 숫자 블록만 복사한다                                         | [deterministic](./modules/deterministic/README.md#블록-cow) `createCowComponent`                                                                                                                         | [연결 예제](./modules/multiplayer/README.md#그래프-스냅샷-어댑터) |                                                          |
| 공유 참조·순환이 있는 월드 상태를 체크포인트로 저장·복원한다                                 | [deterministic](./modules/deterministic/README.md) `encodeStateGraph`                                                                                                                                    |                                                                   | 곡갱이.io                                                |
| 동적 멤버십 복제본의 동등성을 틱마다 비교한다                                                | [deterministic](./modules/deterministic/README.md) `runReplicaEquivalence`                                                                                                                               |                                                                   |                                                          |
| 두 상태에서 고른 필드만 비교한다                                                             | [debug-tools](./modules/debug-tools/README.md) `compareStateFields`                                                                                                                                      |                                                                   |                                                          |
| 프레임·단계별 CPU 시간과 카운터를 잰다                                                       | [debug-tools](./modules/debug-tools/README.md) `FrameMetrics`·`PerformanceProfiler`                                                                                                                      |                                                                   | budmori-io                                               |
| 오류를 모아 복사 가능한 진단 문서로 보여 준다                                                | [debug-tools](./modules/debug-tools/README.md) `DiagnosticRing`·`copyDiagnostic`                                                                                                                         |                                                                   | bloom-takraw                                             |
| 리플레이를 앞뒤로 탐색·재생하는 조작을 붙인다                                                | [debug-tools](./modules/debug-tools/README.md) `ReplayTimeline`                                                                                                                                          |                                                                   | rally-frontier                                           |

### 시뮬레이션

simloop는 틱 주기와 렌더 분리를 맡고, 권위 시뮬레이션의 실행 장소(Worker 기본, SAB → Transferable → inline)는 simulation-host와 [DEV-039](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#simulation-off-main-thread)가 정합니다.

| 하려는 일                                                           | 모듈                                                                                                           | 바로 보기                                                                                        | 쓰는 게임                                                        |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| 고정 틱으로 시뮬을 돌리고 렌더와 분리한다                           | [simloop](./modules/simloop/README.md) `createLoop`                                                            | [simloop-input-preview][p-simloop]                                                               | rally-frontier, bloom-takraw, budmori-io, yarn-mayhem 등 9개     |
| 시뮬레이션을 Worker에 두고 렌더만 메인에서 한다                     | [simulation-host](./modules/simulation-host/README.md) `createSimulationHost`                                  | SAB → Transferable → 인라인                                                                      | pinmori(원정), rally-frontier, bloom-community, bloom-janggimori |
| 화면 프레임을 제한한다(120·144 Hz 화면에서 60 fps 이상의 고른 간격) | [simloop](./modules/simloop/README.md#프레임-제한과-표시-시각) `createLoop({ frame: { minHz } })`·`FramePacer` | [프레임 제한 탭][p-frame]                                                                        |                                                                  |
| 전투 틱과 표시 준비를 나누고 게시 마감을 확인한다                   | [interpolation][i-time] `frame.captureDeadlineMs` · [simloop][s-frame] `PresentationStages`                    | [쌀콩팡 적용 사례][rally-stages]                                                                 | rally-frontier (단계 분리)                                       |
| 가까운 것만 찾는다(주변 유닛 후보, 겹치는 상자 쌍)                  | [spatial](./modules/spatial/README.md) `UniformGrid`·`BoundsGrid`                                              |                                                                                                  | rally-frontier                                                   |
| 관성·감쇠·스프링으로 속도를 바꾼다                                  | [motion](./modules/motion/README.md)                                                                           | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 줄을 감거나 여러 마디의 거리를 제한한다                             | [constraints](./modules/constraints/README.md)                                                                 | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 자기 대전에서 자리별 행동과 다음 틱의 보상을 연결한다               | [policy-training](./modules/policy-training/README.md)                                                         | —                                                                                                | —                                                                |
| 골격과 동작을 학습하고 물리 보상으로 구동값을 조정한다              | [motion-training](./modules/motion-training/README.md)                                                         | [동작 신경망 연구소][motion-lab]                                                                 | —                                                                |
| 영상 관측을 캐릭터 골격에 맞춰 학습 후보와 비교 영상을 만든다       | [motion-training](./modules/motion-training/README.md) 오프라인 도구                                           | —                                                                                                | bloom-taekwondo                                                  |
| 목표와 물리 상태로 동작을 고르고 레그돌을 구동한다                  | [motion-matching](./modules/motion-matching/README.md)                                                         | [동작 신경망 연구소][motion-lab] · [태권도 연습][taekwondo]                                      | —                                                                |
| 학습한 동작의 타이밍과 발 궤적을 조준에 맞춘다                      | [motion-matching](./modules/motion-matching/README.md) `MotionTrack`                                           | —                                                                                                | bloom-taekwondo                                                  |
| 두 관절과 굽힘 방향으로 무릎 위치를 푼다                            | [kinematics](./modules/kinematics/README.md)                                                                   | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 발을 고정하고 순서를 정해 옮긴다                                    | [procedural-motion](./modules/procedural-motion/README.md)                                                     | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 목표를 추적하고 주변 개체와 간격을 둔다                             | [steering](./modules/steering/README.md)                                                                       | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 벽에 닿거나 틈을 통과하는 연체를 변형한다                           | [soft-body](./modules/soft-body/README.md)                                                                     | [조작감 연구소](https://github.com/byh-playground/bloom-reference/blob/main/labs/game-feel.html) | —                                                                |
| 유닛끼리·벽과의 충돌을 푼다                                         | [contact-solver](./modules/contact-solver/README.md) `ContactSolver`                                           | [접촉 탭][p-contacts]                                                                            | rally-frontier                                                   |
| 원 하나를 벽에 미끄러지며 움직인다, 점·선분·다각형 거리를 잰다      | [geometry](./modules/geometry/README.md) `SurfaceMotion`·`ObstacleField`                                       | [기하 탭][p-geometry]                                                                            | rally-frontier                                                   |
| 여러 유닛이 같은 목표로 길을 찾는다(지형마다 느린 칸 포함)          | [pathfield](./modules/pathfield/README.md) `PortalGraph`·`FlowField`                                           | [포털 탭][p-portal]                                                                              | rally-frontier                                                   |
| 유닛 하나의 경로(웨이포인트)를 찾고 따라간다                        | [pathfield](./modules/pathfield/README.md) `RouteFinder`                                                       | [포털 탭][p-portal]                                                                              | rally-frontier                                                   |
| 시야·안개(이 자리의 대상이 보이는가)를 정한다                       | [vision](./modules/vision/README.md) `VisionMap`·`VisionField`                                                 | [시야 탭][p-vision]                                                                              | rally-frontier                                                   |
| AI가 지금 무엇을 할지 고르고, 시작한 동작의 단계를 진행한다         | [behavior](./modules/behavior/README.md) `BehaviorTree`·`StateMachine`                                         | [행동 탭][p-behavior]                                                                            | budmori-io                                                       |
| 연계 동작을 선택하고 자원 회복과 붕괴를 계산한다                    | [behavior](./modules/behavior/README.md) `ActionSequences`·`RechargingPool`·`BreakGauge`                       | —                                                                                                | bloom-taekwondo                                                  |
| 무거운 탐색을 틱마다 정해진 양씩 나눠 처리한다                      | [work-scheduler](./modules/work-scheduler/README.md) `createBudgetedScheduler`                                 | [작업 예산 탭][p-budget]                                                                         | budmori-io                                                       |
| 브라우저와 Worker가 같은 입력과 수치 연산을 재현한다                | [deterministic](./modules/deterministic/README.md) `deterministicMath` · `DETERMINISTIC_MATH_VERSION`          |                                                                                                  |                                                                  |
| 시드 난수·고정소수점·상태 직렬화를 결정론으로 한다                  | [deterministic](./modules/deterministic/README.md)                                                             |                                                                                                  | rally-frontier, bloom-takraw, budmori-io, meow-tumble            |
| ms로 적은 주기·지속·쿨다운을 틱에 반영한다(틱 수는 설정 한 곳)      | [deterministic](./modules/deterministic/README.md) `tickTime`                                                  |                                                                                                  |                                                                  |
| 모래·물 같은 픽셀 재료와 강체를 한 월드에서 돌린다                  | [pixel-physics](./modules/pixel-physics/README.md) `PixelWorld`                                                | [플랫포머][p-pp] · [오픈 월드][p-pp-open] · [옆 전투][p-pp-side]                                 |                                                                  |

### 온라인

| 하려는 일                                              | 모듈                                                                                                                                                                                                     | 바로 보기                                                             | 쓰는 게임                                                             |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 온라인 대전(입력 예측·롤백·복구)을 한다                | [rollback](./modules/rollback/README.md) `createSession`·`createRoomSession`                                                                                                                             | [rollback-reference][p-rb-ref] · [availability][p-rb-avail]           | rally-frontier, bloom-takraw, meow-tumble, bloom-digmori              |
| 방을 만들고 참가해 P2P로 연결한다                      | [transport](./modules/transport/README.md) `createNostrRoom`·`createNostrDynamicRoom`                                                                                                                    |                                                                       | rally-frontier, bloom-takraw, meow-tumble, yarn-mayhem, bloom-digmori |
| 친구 초대 대기 복귀와 공개 매칭을 기본으로 제공한다    | [transport](./modules/transport/README.md#기본-온라인-로비) `mountMultiplayerLobby` · `InviteSession`                                                                                                    |                                                                       |                                                                       |
| 1:1 대기열을 조회하고 상대의 게스트 이름을 표시한다    | [transport](./modules/transport/README.md#대기자-유무-확인) `findGroupRoom` · `checkOneToOneQueue` · `createGuestProfile` · `exchangeGuestProfiles`                                                      |                                                                       |                                                                       |
| 손잡기 파티와 인원별 준비 상태를 관리한다              | [game-server](./modules/game-server/README.md) `createPartyChains` · `selectRoomProfile` · `createReadyRoom`                                                                                             |                                                                       |                                                                       |
| 커뮤니티 일행끼리 1대1 또는 전용 채널에 입장한다       | [community](./modules/community/README.md) `createCommunityDuel` · `createDuelRelay` · `createPartyLobby` · `openParty`                                                                                  |                                                                       |                                                                       |
| 서버 채널과 게임별 1:1·다인 대기열을 관리한다          | [game-server](./modules/game-server/README.md) `createAuthoritativeSession`, `createStarRelayClock`, `createRelayRuntime`, `createChannelDirectory`, `createOneToOneMatchmaker`, `createGroupMatchmaker` |                                                                       | bloom-pickaxe                                                         |
| Cloudflare 릴레이 배포와 Pages 게시를 자동화한다       | [game-server CI/CD](./modules/game-server/ci/README.md)                                                                                                                                                  | [GitHub Actions 호출 예제](./modules/game-server/ci/worker-pages.yml) |                                                                       |
| 지역별 결정론적 입력 동기화·병합·분리                  | [region-sync](./modules/region-sync/README.md) `createRegionInputHost`                                                                                                                                   |                                                                       | 핀모리                                                                |
| 인풋 릴레이에서 디싱크를 해시 다수결로 감지한다        | [region-sync](./modules/region-sync/README.md) `createDesyncVote`                                                                                                                                        |                                                                       | 곡갱이.io                                                             |
| 늦은 입장·재접속 체크포인트 도너를 조율한다            | [region-sync](./modules/region-sync/README.md) `createCheckpointCatchUp`                                                                                                                                 |                                                                       | 소울모리, 핀모리, 곡갱이.io                                           |
| Mesh에서 직접 입력을 보내고 누락된 명령을 복원한다     | [transport](./modules/transport/README.md) `MeshPeerFleet` · [game-server](./modules/game-server/README.md) `createMeshIdentity` · [multiplayer](./modules/multiplayer/README.md) `MeshCommandReceiver`  |                                                                       |                                                                       |
| 온라인 게임의 네트워크·틱·표시 프로필을 한 번만 정한다 | [multiplayer](./modules/multiplayer/README.md) `MultiplayerController`                                                                                                                                   | —                                                                     | 핀모리                                                                |
| 온라인 입력을 로컬에서 먼저 보여 준다(예측 미리보기)   | [simloop](./modules/simloop/README.md) `LocalInputPreview`                                                                                                                                               | [simloop-input-preview][p-simloop]                                    |                                                                       |

### 입력·표현

| 하려는 일                                                                               | 모듈                                                                                                     | 바로 보기                                                  | 쓰는 게임                                                          |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| 가상 스틱으로 이동하면서 다른 손가락으로 탭과 길게 누르기를 구분한다                    | [input](./modules/input/README.md) `VirtualStick`·`createDOMInput`                                       | [interpolation][p-interp]                                  | bloom-taekwondo                                                    |
| 최근 입력 한 건을 유효 기한 안에서 예약하고 소비한다                                    | [input](./modules/input/README.md) `TimedEdgeBuffer`                                                     | —                                                          | bloom-taekwondo                                                    |
| 키보드·마우스·터치를 게임 액션으로 바꾼다                                               | [input](./modules/input/README.md) `ActionState`·`createDOMInput`                                        | [interpolation][p-interp]                                  | rally-frontier, bloom-takraw, yarn-mayhem, meow-tumble 등 8개      |
| 틱 사이를 부드럽게 그린다(보간)                                                         | [interpolation](./modules/interpolation/README.md) `PresentationSession`·`RenderObject`·`ActorRegistry`  | [interpolation][p-interp] · [frame][p-interp-frame]        | rally-frontier, bloom-takraw, budmori-io, yarn-mayhem 등 8개       |
| WebGL 2로 도형·스프라이트·벡터를 그린다                                                 | [rendering](./modules/rendering/README.md) `WebGLDevice`·`VectorContext`                                 | [rendering][p-rendering]                                   | rally-frontier, budmori-io, squish-born, yarn-mayhem, bloom-bounko |
| 2D 스프라이트 PBR 광원·재질·PNG 아틀라스를 준비한다                                     | [rendering](./modules/rendering/README.md) `Pbr2DRenderer`                                               | [PBR][p-pbr]                                               |                                                                    |
| SVG 원본을 그대로 캐릭터·애니메이션으로 그린다                                          | [vector-assets](./modules/vector-assets/README.md) `createVectorActor`                                   | [vector-assets][p-vector] · [래스터 비교][p-vector-raster] | rally-frontier, budmori-io, squish-born, yarn-mayhem, bloom-bounko |
| 게임 시작 때 SVG를 검증·컴파일해 불러온다                                               | [vector-assets-loader](./modules/vector-assets-loader/README.md) `createVectorAssetLoader`               |                                                            | rally-frontier, budmori-io, squish-born, yarn-mayhem, bloom-bounko |
| 캐릭터 얼굴에 표정을 얹는다                                                             | [face](./modules/face/README.md) `FaceOverlay`                                                           | [표정 탭][p-face]                                          | rally-frontier                                                     |
| three.js 3D: 드로우콜 읽기·미리 컴파일·인스턴스 투명도·모양이 다른 물체 여럿을 1 draw로 | [three-kit](./modules/three-kit/README.md) `RenderStats`·`warmUp`·`InstanceLayer`·`RigidBatch`           | [three.js 탭][p-three-kit]                                 |                                                                    |
| three.js에서 롤백 전후의 표시 자세를 부드럽게 잇는다                                    | [three-kit](./modules/three-kit/README.md) `createPoseCorrection`                                        |                                                            | 소울모리                                                           |
| 등록한 3D 메시를 호환 재질·그림자 설정으로 자동 배치한다                                | [three-kit](./modules/three-kit/README.md) `MeshBatch`                                                   |                                                            | 소울모리                                                           |
| 카메라 투영·추적·흔들림, 3D 카메라의 벽 충돌 거리                                       | [camera](./modules/camera/README.md) `CameraViewport`·`CollisionBoom`                                    |                                                            | rally-frontier, yarn-mayhem, bloom-bounko, meow-tumble             |
| 타격 이펙트·효과음을 롤백·재확정에도 한 번만 낸다                                       | [presentation-events](./modules/presentation-events/README.md) `PresentationEventQueue`                  |                                                            | rally-frontier, bloom-takraw, meow-tumble, bloom-digmori           |
| 타격 순간 객체만 멈추고 번쩍이며 찌그러지는 연출, 호흡·기울기                           | [juice](./modules/juice/README.md) `JuiceActor`                                                          |                                                            | —                                                                  |
| 먼지·스파크·폭발·잔상을 뿌리거나 파편을 바닥에 튕긴다                                   | [particles](./modules/particles/README.md) `ParticleSystem`·`ParticleFloor`                              |                                                            | —                                                                  |
| 타격 순간 화면 흔들림·줌 펀치, 룩어헤드/데드존 추적 목표                                | [camera-feel](./modules/camera-feel/README.md) `CameraFeel`                                              |                                                            | —                                                                  |
| 비PBR 캐릭터 발밑 접지 그림자(높이 감쇠 타원)                                           | [blob-shadow](./modules/blob-shadow/README.md) `BlobShadowBatch`·`blobShadowInto`                        |                                                            | —                                                                  |
| 대전 중 이모티콘을 주고받고 선수별 말풍선을 띄운다                                      | [emotes](./modules/emotes/README.md) `mountEmotes`·`createEmotes`                                        | [emotes][p-emotes]                                         | —                                                                  |
| 화면 경계와 다른 UI를 피해 안내 문구를 배치한다                                         | [hud](./modules/hud/README.md) `resolveLabelInto`                                                        | —                                                          | bloom-taekwondo                                                    |
| 현재 상태에 맞춰 다음 입력과 예약 여부를 안내한다                                       | [hud](./modules/hud/README.md) `ActionHints`                                                             | —                                                          | bloom-taekwondo                                                    |
| 월드 위치에 이름표·체력 같은 화면 요소를 붙인다                                         | [hud](./modules/hud/README.md) `resolveAnchorInto`·`DOMHud`                                              | [interpolation][p-interp]                                  | rally-frontier                                                     |
| 멀티플레이 틱 차이와 화면 지연을 플레이 중에 본다                                       | [hud](./modules/hud/README.md#멀티-상태-배지) `MultiplayerStatus`·`mountMultiplayerStatusBadge`          | —                                                          | pinmori                                                            |
| 프레임마다 임시 객체를 안 만들고 재사용한다                                             | [object-pool](./modules/object-pool/README.md) `ObjectPool`                                              |                                                            | rally-frontier, bloom-takraw, budmori-io                           |
| 효과음·환경음을 음량·재생 예산 안에서 낸다                                              | [audio](./modules/audio/README.md) `AudioPlayer` · [합성·출력 예제](./modules/audio/examples/index.html) | [audio][p-audio]                                           | bloom-takraw, yarn-mayhem, bloom-bounko                            |

### 화면·운영

| 하려는 일                                                      | 모듈                                                                                                                                                                                             | 바로 보기                  | 쓰는 게임                                                                     |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- | ----------------------------------------------------------------------------- |
| 화면 전환을 주소(`#/화면/항목`)와 뒤로 가기로 다룬다           | [navigation](./modules/navigation/README.md) `createNavigation`                                                                                                                                  | [navigation][p-navigation] | rally-frontier, meow-tumble, bloom-bounko                                     |
| 업그레이드·연구 트리 화면을 만든다                             | [tech-tree](./modules/tech-tree/README.md) `createTechTree`                                                                                                                                      | [tech-tree][p-tech-tree]   |                                                                               |
| 저장·불러오기(이관·검증·탭 간 충돌)                            | [save](./modules/save/README.md) `createSave`                                                                                                                                                    |                            | bloom-takraw, budmori-io, squish-born, yarn-mayhem, bloom-bounko, meow-tumble |
| 화면 문구를 여러 언어로 낸다                                   | [i18n](./modules/i18n/README.md) `createLocale`                                                                                                                                                  |                            | bloom-takraw, budmori-io                                                      |
| 브라우저 배포 번들 생성, 사전 로딩과 배포 파일 검사            | [boot](./modules/boot/README.md) `browser-build.mjs` · `browser-loader.js`                                                                                                                       |                            |                                                                               |
| 시작 로딩 진행률, 고정한 GameKit 파일을 SHA-256 확인 후 import | [boot](./modules/boot/README.md) `createBoot`·`importPinnedModules`                                                                                                                              |                            | rally-frontier, budmori-io                                                    |
| 설치 가능한 PWA·오프라인 시작                                  | [pwa](./modules/pwa/README.md) `registerPwa`·`buildPwa`                                                                                                                                          |                            | bloom-takraw, budmori-io, squish-born, yarn-mayhem, bloom-bounko              |
| 플레이 지표(세션·이벤트·경기 기록)를 모은다                    | [metrics](./modules/metrics/README.md) `createMetrics`                                                                                                                                           | [지표 탭][p-metrics]       | bloom-takraw                                                                  |
| 연속 동작 관측·봇 지표 밴드·캡처 정렬 (별도 명령 게이트)       | [quality](./modules/quality/README.md) `evaluateBands`·`scoreCaptureOrder`                                                                                                                       |                            | —                                                                             |
| 광고를 붙이고 빈도를 제한한다                                  | [bm](./modules/bm/README.md) `createBm` · 어댑터 [mock](./modules/bm/adapters/mock/README.md)·[Google H5](./modules/bm/adapters/google-ads/README.md)·[IMA](./modules/bm/adapters/ima/README.md) | [bm][p-bm]                 | bloom-bounko(`?ads=test`만)                                                   |
| 인앱 구매와 광고 제거 같은 보유 판정                           | [store](./modules/store/README.md) `createStore` · 어댑터 [mock](./modules/store/adapters/mock/README.md)                                                                                        | [상품 탭][p-store]         |                                                                               |

소비 게임의 프레젠테이션 경계는 [정적 아키텍처 검사](./modules/quality/presentation-architecture.md) `presentation-check.mjs`를 pin해 강화된 표시 계약을 적용한 소비 게임의 CI에서 검사한다. 위 quality 점수 판정과 별개다.

`_rollback-shared`는 rollback·deterministic·transport·replay의 내부 구현이라 소비자가 직접 쓰지 않으며 표에 없습니다.

[p-scenario]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/scenario.html
[i-time]: ./modules/interpolation/README.md#다음-표본의-게시-마감
[s-frame]: ./modules/simloop/README.md#표시-준비와-게시를-나누는-presentationstages
[rally-stages]: https://github.com/byh-playground/rally-frontier/pull/554
[p-simloop]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/simloop-input-preview.html
[p-frame]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=frame
[p-contacts]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=contacts
[p-geometry]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=geometry
[p-portal]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=portal
[p-vision]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=vision
[p-behavior]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=behavior
[p-budget]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/work-scheduler.html#tab=budget
[p-pp]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/pixel-physics.html
[p-pp-open]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/pixel-physics-open-world.html
[p-pp-side]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/pixel-physics-side-battle.html
[p-rb-ref]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rollback-reference.html
[p-rb-avail]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rollback-availability.html
[p-interp]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/interpolation.html
[p-interp-frame]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/interpolation-frame.html
[p-rendering]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rendering.html
[p-pbr]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rendering.html#pbr
[p-face]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rendering.html#face
[p-three-kit]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/rendering.html#three
[p-vector]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/vector-assets.html
[p-vector-raster]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/vector-raster-comparison.html
[p-audio]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/audio.html
[p-emotes]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/emotes.html
[p-navigation]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/navigation.html
[p-tech-tree]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/tech-tree.html
[p-metrics]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/bm.html#tab=metrics
[p-bm]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/bm.html
[p-store]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/bm.html#tab=store

## 사용 방법

공개 배포 모듈은 JavaScript ESM입니다. [배포 브랜치](https://github.com/byh-playground/bloom-gamekit/tree/dist)에서 필요한 모듈을 확인하고 **버전 태그로 고정합니다. 커밋 해시 고정은 금지**합니다. 해시로 고정하면 몇 버전인지 읽을 수 없습니다. Git 태그는 `v0.69.6`, URL과 lock 버전은 `0.69.6` 형식이며, 한 번 단 태그는 옮기지 않습니다.

```js
import { createLoop } from 'https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@0.69.6/simloop.js';
```

importmap이나 `gamekit.lock.json`을 손으로 적지 말고 생성 도구를 쓰세요. Git과 네트워크 연결이 필요합니다. 생성 도구는 지정한 Git 태그의 manifest.json과 모듈별 실제 파일의 SHA-256을 대조합니다. 태그·파일이 없거나 조회·검증에 실패하면 출력을 중단합니다. importmap 지정자의 표준 형태는 `@gamekit/<모듈>`이며, 모듈 README의 사용 예제도 이 형태를 씁니다.

```sh
node project/gamekit-pin.mjs 0.69.6 simloop audio        # importmap JSON
node project/gamekit-pin.mjs --lock 0.69.6 simloop audio # gamekit.lock.json 뼈대
```

vendor 방식으로 파일을 레포에 넣는 게임도 lock 파일의 `version` 필드를 Git 태그에서 `v`를 뺀 버전과 일치시키고, 커밋·파일 해시는 보조 정보로만 남깁니다. 모듈별 사용법과 옵션은 위 표의 README를 참고하세요. 배포 파일과 SHA-256은 [manifest.json](https://github.com/byh-playground/bloom-gamekit/blob/dist/manifest.json)에서 확인할 수 있습니다.

## 저장소 구조와 명령

- `modules/`: 기능별 런타임, API 문서, 예제, 테스트
- `project/`: 공통 개발 도구, 배포, 통합 검증

Node.js 22.13 이상 또는 24 이상이 필요합니다.

```sh
npm ci
npm run check
npm run build
```

브라우저 검증은 `npx playwright install chromium firefox` 후 `npm test` 또는 `npm run test:browser`를 실행합니다. 모듈별 명령은 각 README와 [검증 안내](./project/docs/verification.md)를 참고하세요.

## GitHub 파일 배포

소스는 `main`, 독립 모듈 배포 파일은 [dist](https://github.com/byh-playground/bloom-gamekit/tree/dist), 단일 HTML 예제는 [previews](https://github.com/byh-playground/bloom-gamekit/tree/previews) 브랜치에서 제공합니다. 게임은 불변 버전 태그를 고정하여 필요한 파일만 사용합니다. 커밋 해시 고정은 공통 린트(`bloom/no-hash-pin`)가 막습니다.

## 관련 문서

- [모듈 설계와 책임 경계](./project/docs/module-boundaries.md)
- [코드 규칙 및 검사](./project/docs/code-conventions.md)
- [배포 및 변경 이력](./project/docs/releases.md)
- [검증 안내](./project/docs/verification.md)
- [Rollback 계약](./modules/rollback/CONTRACT.md) · [SDK API 및 마이그레이션](./modules/rollback/docs/api-migration.md)
- [개발 지침](./AGENTS.md)
- [BLOOM Reference](https://github.com/byh-playground/bloom-reference)

[motion-lab]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/motion-lab.html
[taekwondo]: https://htmlpreview.github.io/?https://github.com/byh-playground/bloom-gamekit/blob/previews/taekwondo.html
