# 코드 규칙

[공통 개발 규칙](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.html)과 이 저장소의 모듈 경계·공개 계약을 함께 적용합니다. Prettier는 표현 형식, ESLint는 바인딩 이름과 오류·의존성 경계를 검사합니다.

## 명령

- `npm run format`: 작성한 소스·문서의 형식을 수정합니다.
- `npm run format:check`: 형식 차이를 검사하고 파일을 수정하지 않습니다.
- `npm run lint`: JavaScript와 HTML의 inline script를 검사하고 파일을 수정하지 않습니다.
- `npm run check`: 형식과 lint를 함께 검사하고, `project/check-module-index.mjs`로 루트 README의 "하려는 일 → 모듈" 표가 `modules/` 아래 모든 공개 모듈(`_` 내부 폴더 제외)을 링크하는지와 상대 링크 대상이 있는지 확인합니다.
- `npm run build`: `prebuild`에서 같은 검사를 통과한 뒤 독립 모듈을 빌드합니다. 기존 CI의 검사·재빌드 모두 이 경로를 사용합니다.

검사 실패를 CI에서 자동 수정하거나 규칙 전체를 끄지 않습니다. Node 22.13 이상 또는 24 이상을 사용합니다. 도구 버전은 lockfile로 고정합니다. `dist`, 의존 패키지, 생성 코드, 검사 결과, 폰트 산출물과 보존 provenance 자료는 작성 코드 검사의 대상이 아닙니다.

## 형식과 이름

- 공백 4칸, 세미콜론, 작은따옴표, 가능한 trailing comma, 폭 120, LF를 기본으로 합니다. 공통 Prettier 설정(DEV-028)과 같은 값이며 `.prettierrc.json`이 원본입니다.
- 조건·반복문은 항상 중괄호를 사용하고 한 줄에 실행문 하나만 둡니다.
- 재할당하지 않는 바인딩은 `const`, 재할당하는 바인딩은 `let`을 사용하며 `var`는 사용하지 않습니다.
- 모든 `const` 바인딩은 지역 참조·함수 값·구조 분해 alias를 포함해 UPPER_SNAKE_CASE로 씁니다.
- `let`, 매개변수와 함수 선언은 camelCase, 클래스 선언은 PascalCase로 씁니다. 사용하지 않는 callback 매개변수는 `_name`으로 표시합니다.
- 소유한 속성·메서드는 camelCase를 기본으로 합니다. 외부 API·프로토콜 키·기존 공개 이름을 스타일 변경으로 바꾸지 않습니다.
- import 이름은 원래 API를 유지합니다. const 바인딩 변경 시 공개 export 이름을 alias로 보존하고 객체 shorthand와 구조 분해는 원래 속성 키를 유지합니다.
- DEV-003이 함수로 허용하는 언어·플랫폼 계약상의 진입점, callback 등은 이름 있는 선언과 화살표 함수 중 계약에 맞는 형태를 사용합니다. 함수 선언 스타일은 독립 도메인 함수를 허용하는 예외가 아닙니다. `this`, `arguments`, 생성자·호이스팅 의미를 바꾸는 일괄 변환은 하지 않습니다.
- 조건을 단순하게 만들 수 있으면 조기 반환을 사용합니다. 단순한 형식 정리에서 흐름을 다시 작성하지 않습니다.

초기화·정리 callback이 최초 할당 전의 `undefined` 상태를 읽을 수 있도록 의도적으로 선언을 분리한 바인딩은 `let`을 유지합니다. `prefer-const`의 `ignoreReadBeforeAssign`은 이 경우의 TDZ 의미 변경을 방지합니다. 객체 rest에서 특정 키를 제외하기 위한 구조 분해 바인딩은 `ignoreRestSiblings`로 허용합니다. 그 외 사용하지 않는 변수·import·함수는 오류입니다.

## 구조 검수

구조 규칙의 원본은 [DEV-003](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#composition)과 [Mixin 구현 규약 DEV-023~026](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.md#js-mixin)입니다. GameKit의 모듈·예제·내부 도메인 코드에도 동일하게 적용합니다.

- 변경한 책임과 소유자를 먼저 확인합니다. 입력 상태·구독·권위 추정처럼 호출 사이에 상태가 유지되는 책임은 instance method, 응집된 무상태 도메인 계산은 static method로 구현합니다. 기존 권위 class가 있으면 확장하며 함수마다 class를 추가하지 않습니다.
- IS-A/HAS-A/CAN-BE를 실제 의미로 분류합니다. 단순 capability에 registry나 component wrapper를 추가하거나 상태형 closure를 class 안에 감추는 방식은 정합으로 보지 않습니다.
- 기존 `create*` 공개 API, 호출부, deterministic 연산 순서, wire·snapshot 형식, callback과 dispose 계약을 조사한 뒤 마이그레이션합니다. 기존 함수 형태 자체는 예외 근거가 아닙니다. 외부 계약 때문에 전환 경계를 보존해야 한다면 [PM-004](https://github.com/byh-playground/bloom-reference/blob/main/rules/project-management.md#migration)에 따른 좁은 명시적 예외와 제거 조건을 PR에 기록하고 구 구현을 중복 유지하지 않습니다.
- DTO·스냅샷, 플랫폼 콜백 및 데이터 지향/hot path 예외는 DEV-003의 허용 범위를 그대로 적용합니다. 데이터 지향/hot path 예외는 실제 성능·플랫폼 근거, 적용 범위, 관리 책임을 PR에 기록합니다. 단순히 순수한 함수라는 이유로 독립 도메인 로직을 허용하지 않습니다.
- ESLint는 이름·구문·의존성처럼 기계적으로 판별 가능한 범위를 검사합니다. `project/domain-ownership`은 모듈·예제(인라인 포함)·도구에서 최상위 함수 선언과 함수 값 선언을 오류로 처리합니다. 직접 인스턴스를 생성하는 진입점, 정해진 Worker·직렬화·SDK 어댑터는 허용하며 tests와 fixtures는 이 검사의 대상에서 뺍니다. 객체 리터럴 메서드의 자기 필드 쓰기와 즉시 실행 함수·클래스 메서드가 반환하는 함수의 지역 상태 변경도 검사합니다. 클래스 메서드의 매개변수에 직접 쓰는 전투 필드(`hp`, `health`, `mana`, `stamina`, `poise`)도 차단합니다. 출력 DTO는 로컬에서 만들어 반환하고 수치 버퍼의 인덱스 쓰기는 허용합니다. 간접 별칭·임의 호출을 통한 변경이나 의미적 관계는 자동 판정할 수 없으므로 변경 diff에서 instance/static, 상태 소유권, 관계, 예외 근거를 직접 대조하고 위반 시 반려합니다.

밀집 수치 버퍼는 [DEV-037](https://github.com/byh-playground/bloom-reference/blob/main/rules/development.html#DEV-037)에 따라 TypedArray 재사용을 우선합니다. 범위와 정밀도, 스냅샷 순서, 종료 후 보유량을 함께 확인합니다. 빌드는 multiplayer에 별도 방 세션과 가용성 코드가 다시 포함되면 실패합니다.

기존 SDK의 함수형 호출부는 외부 계약입니다. 예를 들어 `createDOMInput(options)`은 매 호출마다 독립적인 `DOMInput`을 생성하고 구독과 해제는 해당 인스턴스가 담당합니다. `angleDelta`는 `PointerGestures.angleDelta`를 그대로 내보냅니다. 새 동작은 소유자의 메서드에 구현하고 기존 호출 형식에 맞추려고 별도 로직이나 폴백을 두지 않습니다.

## 오류와 경계

- `eqeqeq`를 적용하되 `value == null` / `value != null`의 nullish 검사만 허용합니다.
- 도달 불가 코드, 중복 클래스 멤버, 잘못된 `super`, 설명 없는 빈 catch를 오류로 처리합니다.
- 의도적으로 실패를 격리하는 catch는 이유를 적습니다. 기존의 실패 전달·자원 정리 계약을 스타일 작업에서 바꾸지 않습니다.
- 불가피한 개별 규칙 예외는 해당 줄과 이유에 한정하며 사용하지 않는 disable 지시도 오류입니다.
- `eslint.config.js`의 `CORE_FILES`는 순수 runtime 소유자만 명시합니다. 이 파일에서 DOM·localStorage와 rendering/HUD/navigation/DOM/storage adapter import를 금지합니다. 동적 import와 require도 같은 경계를 검사합니다.
- rendering, input DOM, audio, navigation, transport/session의 persistence, 브라우저 예제는 실제 adapter이므로 순수 core 규칙을 무차별 적용하지 않습니다. simloop의 loop는 visibility/rAF adapter이며 deadline·rate·input-preview는 순수 core 검사 대상입니다.
- 빌드의 모듈별 소스·dependency 허용 목록을 유지합니다. PixelPhysics는 소유 모듈에 선언한 Matter 웹 URL import만 허용하며, 나머지는 외부 import 없는 단일 bundle을 검사합니다.

## 생성 코드와 검증

원본 SVG와 의미 있는 공유 컴파일러를 유지하며 생성 geometry를 작성 소스 규칙의 예외를 피하는 우회 수단으로 사용하지 않습니다. GameKit의 vector compiler와 정식 dist 생성은 유효한 배포 경로이므로 소비자 게임의 SVG 포장 금지 규칙을 그대로 복사하지 않습니다.

스타일 변경은 공개 export·객체 키·클래스 이름·함수 의미를 보존하고 기존 시나리오로 검증합니다. 개발 중 AST 비교나 규칙 집중 검사는 임시로 실행하며 영구 단위 테스트 모음을 추가하지 않습니다. 기존 `npm test`, `npm run test:browser`와 변경에 해당하는 고정 브라우저 시나리오를 사용합니다. 실제 브라우저 미실행을 정적 검사 통과로 대신하지 않습니다.

생성 bytes가 바뀌는 경우 [불변 배포 규칙](./releases.md)에 따라 새 PATCH가 필요합니다. 이전 태그를 이동하거나 다른 게임의 고정 SDK 버전을 자동 갱신하지 않습니다.
