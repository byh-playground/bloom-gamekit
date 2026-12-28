# 모듈 설계와 책임 경계

GameKit의 공통 설계 원칙과 모듈·게임 사이의 책임 경계를 설명합니다. 구체 API 및 동작 계약은 각 모듈 문서에서 확인합니다. [BLOOM 공통 개발 규칙](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.html)과 [코드 규칙](./code-conventions.md)을 함께 적용합니다.

## 공통 설계 원칙

- **최적화가 먼저, 재미가 그다음입니다.** 계산량·호출 빈도·할당·메모리·초기 로딩·틱·렌더 비용을 함께 판단합니다. 비용을 다른 구간으로 옮긴 것을 제거했다고 계산하지 않습니다. 예상과 실측을 구분하고 성능 회귀를 숨기지 않습니다.
- 객체 관계와 구현 형식의 원본은 [DEV-003](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#composition)입니다. GameKit도 IS-A는 본질적 타입의 상속, HAS-A는 독립 객체의 composition, CAN-BE는 선택 capability의 class mixin으로 구분합니다. 실행·대기·예측·복구는 CAN-BE의 새로운 정의가 아니라 [DEV-002](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#state-machine)에 따른 상태와 전이입니다. 같은 엔진을 상황별로 복제하지 않습니다.
- 밸런스·지속시간·표현 한도·동작 정책은 Definition 또는 명시적 설정을 기준으로 삼습니다. 같은 규칙을 여러 함수의 조건문과 상수로 복제하지 않습니다.
- 지속시간과 시각의 공통 단위는 **밀리초(ms)**입니다. 시뮬레이션 tick과 입력 sequence는 시간과 별개입니다. 외부 API의 단위가 다르면 경계에서 명시적으로 변환하며, TPS를 바꿔도 게임 지속시간이 달라지지 않아야 합니다.
- 입력 → 결정론적 시뮬레이션 → 표현의 소유권을 분리합니다. 렌더 pose·보간 캐시·카메라·이펙트로 권위 상태를 재구성하거나 덮어쓰지 않습니다.
- 패키지는 다른 패키지의 내부 상태를 읽지 않습니다. 필요한 데이터와 동작을 공개 계약으로 전달하며, 기능 하나를 사용하려고 나머지 패키지를 초기화하게 만들지 않습니다.

## rollback SDK 이전과 게임 경계

기존 [rollback-netcode 보존 snapshot](../../modules/rollback/docs/provenance/README.md)의 검증된 소스를 이 저장소로 책임별 이전했습니다. [독립 API·출처·이전 방법](../../modules/rollback/docs/api-migration.md)을 참조하세요. 기존 저장소는 보존하며 입력 순서·명령 sequence·tick·예측·롤백·복구는 새로 구현하지 않습니다. `deterministic.js`, `simloop.js`, `transport.js`, `replay.js`, `rollback.js`를 필요한 기능별로 직접 가져옵니다. 분리 모듈도 외부 runtime import가 없으며 dist commit SHA와 manifest hash로 고정합니다.

게임은 자신의 Definition·규칙·권위 상태·완전한 snapshot과 결정론적 어댑터를 소유합니다. UI와 AI가 제출한 행동은 같은 명령 경로를 거쳐 SDK가 정한 tick에서 실행됩니다. input 패키지는 기기 이벤트를 정리할 뿐, 자체 타이머로 명령을 실행하거나 권위 상태를 직접 수정하지 않습니다. 포커스 상실과 입력 해제도 같은 입력 계약에 연결합니다.

보간·렌더링은 완료된 시뮬레이션 결과를 표현합니다. 표현의 실제 시간과 SDK의 고정 논리 시간을 혼동하지 않으며, 프레임 지연을 보정하려고 시뮬레이션 dt를 바꾸지 않습니다. 재실행 중 소리·알림·이펙트를 중복 발생시키지 않도록 게임의 표현 이벤트 경계에 맞춥니다.

## 워커 시뮬레이션 경계

GameKit으로 개발하는 게임의 권위 시뮬레이션 실행 장소는 [DEV-039](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#simulation-off-main-thread)를 따릅니다. 싱글/멀티와 무관하게 Worker가 기본이고, Main은 입력·렌더·UI·오디오·보간만 맡아 시뮬레이션 부하가 렌더링과 입력 반응성에 전파되지 않게 합니다. 게임 규칙은 싱글과 멀티에서 동일한 원본을 씁니다. 전송 어댑터는 SAB → Transferable → inline 순서이며, inline은 실행 환경 폴백이지 동등한 선택지가 아니고 강등 사실은 진단에 기록하며, 진단 기록이 있는 환경 폴백은 예외 절차 대상이 아닙니다. 예외는 기본 허용하지 않으며, 의도적으로 Main 실행을 선택하려면 왜 Worker가 불가하거나 과한지·측정된 시뮬레이션 부하·규칙 SSOT와 Worker 전환 가능 경계 유지 여부·전환 조건과 시점을 선제 보고해 사용자 허용을 받습니다. GameKit을 쓰지 않는 목업·장난감 단계에서는 요구하지 않고, GameKit 기반 개발로 넘어가는 시점부터 적용합니다.

[simulation-host](../../modules/simulation-host/README.md)는 게임이 만든 권위 실행 인스턴스를 위 우선순위로 고른 한 장소에 한 번 시작합니다. 세계 복제, 보간, 입력 예약, 복구를 구현하거나 기존 모듈 정책을 덮어쓰지 않습니다. 표시 샘플은 유실 가능한 고정 크기 레인, 명령과 일회성 이벤트는 순서 있는 메시지 레인으로 보냅니다. 보간과 렌더 소비자는 표시 표본에서 월드를 복구하지 않습니다.

## 모듈을 조합하는 범위

예제의 게임이 100ms 시뮬레이션 규칙·명령 소비·y-sort·UI 내용을 소유합니다. simloop의 createLoop가 누적/프레임 실행을 맡고 camera·presentation-events·hud·debug-tools를 조합합니다. input의 sample은 edge를 지우지 않으며 게임/SDK가 명령을 수집한 뒤 consume합니다. rendering에는 interpolation import가 없고, 완성된 pose를 받은 게임이 body/shadow/health를 제출합니다. context 복구 시 texture handle은 유지되며 현재 프레임은 버립니다.

지형 의미·게임 아트·전투 규칙·scenegraph·게임별 투영은 공통 모듈로 만들지 않습니다. 지형 의미가 없는 순수 2D 기하 수학과 원형 이동체의 접촉 해소는 [geometry](../../modules/geometry/README.md)·[contact-solver](../../modules/contact-solver/README.md), 시야 판정은 [vision](../../modules/vision/README.md), 스프라이트 애니메이션은 [rendering](../../modules/rendering/README.md), SVG 자산 불러오기는 [vector-assets-loader](../../modules/vector-assets-loader/README.md)가 맡습니다. WebGLDevice는 기존 게임이 제공하는 shader·geometry를 받아 자원·buffer·draw 호출을 관리합니다. 스프라이트 중심 2.5D는 indexed quad·재질 맵·독립 PoseRenderer·Pbr2DRenderer를 사용하고, 메시가 필요한 소비자만 MeshRenderer를 생성합니다. 실제 3D scene/geometry/lighting은 three.js와 three-kit에 맡기며 2.5D 렌더러에 범용 3D scenegraph를 추가하지 않습니다. 각 모듈을 실제로 쓰는 게임은 [루트 README의 모듈 색인](../../README.md#하려는-일--모듈)의 "쓰는 게임" 열에 있습니다. 로컬 브라우저 E2E는 실제 WebGL 2 shader와 픽셀을 SwiftShader로 검사하므로 Canvas2D 모의 검증이 아니지만, 모바일·기기 GPU FPS 검증도 아닙니다. 화면 metrics는 실제 draw/vertex/upload count와 관찰 interval/CPU 제출 시간이며 GPU 완료 시간으로 해석하지 않습니다.

## 관련 문서

- [보간 모듈의 시간·보간 계약](../../modules/interpolation/README.md)
- [배포와 변경 이력](./releases.md)
- [검증 안내](./verification.md)
- [이전 README 원문](https://github.com/byh-playground/bloom-gamekit/blob/258eb70c0ef881a54bf003da4d4ef91919aaa207/README.md) (초기 보간 사례와 과거 개발 설명)
