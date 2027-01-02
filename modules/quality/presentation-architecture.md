# 프레젠테이션 경계 정적 검사

`presentation-check.mjs`는 소비 게임에서 권위 시뮬레이션의 원본 프레임이 보간 경계를 건너뛰는 결함을 찾아내는 **아키텍처 검사**다. 강화된 표시 계약을 적용한 소비 게임에서는 CI의 필수 검사로 실행한다. 기존 소비 게임은 대표 적용 이후 순차 이관한다. 게임성·미감 점수의 통과 여부를 판정하는 quality-gate와 별개다. 실제 화면 품질과 런타임 동작은 여전히 별도 검수해야 한다.

GameKit 배포에서 `presentation-check.mjs`를 다른 SDK 파일과 같은 버전으로 pin한다. npm 의존성 없이 소비 게임 저장소 루트에서 실행한다.

```sh
node sdk/presentation-check.mjs --contract presentation-contract.json
```

결과는 JSON이다. 종료 코드 0은 선언된 경계 검사 통과, 1은 경계 위반 또는 소스/계약 불일치, 2는 잘못된 명령 사용이다. 게임별 CI에서 위 명령을 실행하면 동일 계약을 반복 검증할 수 있다. 정적 장식이나 UI 전체를 게임플레이 포즈와 함께 검사할 필요는 없다.

## 계약 v1

실제 소스 경로와 식별자를 선언한다. 아래는 구조 예시이며 게임의 경로를 임의로 이 예시와 동일하게 만들라는 뜻은 아니다.

```json
{
    "schemaVersion": 1,
    "pipelines": [
        {
            "id": "duel",
            "viewPaths": ["src/view/"],
            "authorityPaths": ["src/simulation/", "src/session/"],
            "boundary": {
                "file": "src/view/pose.js",
                "class": "PoseView",
                "session": "this.#session",
                "ingest": "accept",
                "sample": "sample"
            },
            "ingress": [
                { "file": "src/main.js", "symbol": "receive", "receiver": "poseView", "modes": ["local", "online"] }
            ],
            "render": [
                {
                    "file": "src/main.js",
                    "symbol": "frame",
                    "receiver": "poseView",
                    "sinks": [{ "target": "draw", "argument": 0 }]
                }
            ]
        }
    ]
}
```

- `viewPaths`: 순수 presentation 파일 또는 좁은 소스 디렉터리. 상대 import/export/dynamic literal import의 그래프를 따라 검사한다. `authorityPaths`와 겹치거나 저장소 루트를 가리킬 수 없다. 디렉터리 경로는 `/`로 끝난다.
- `authorityPaths`: 원본 상태/시뮬레이션·세션/전송을 소유한 실제 코드 경로. GameKit의 simulation-host, rollback, transport 등 권위 SDK import는 별도로 식별한다. 기본 SDK 경로가 `sdk/`가 아니라면 계약 최상위의 `sdkPath`로 명시한다.
- `boundary`: GameKit `PresentationSession`을 import하고 실제 생성하는 도메인 presentation 어댑터 클래스를 지정한다. 선언된 ingress 메서드는 이 session의 `capture`를, sample 메서드는 `frame` 또는 `present`를 호출해야 한다. 게임별 모델 변환은 도메인 어댑터 책임이다.
- `ingress`: raw snapshot을 presentation 어댑터에 전달하는 명명된 입구를 선언한다. local/online 둘 모두 같은 boundary 클래스를 사용해야 하나 서로 다른 인스턴스도 가능하다. 같은 입구가 두 모드를 수신하면 한 항목에 두 모드를 선언한다.
- `render`: 실제 dynamic render 진입점. 해당 receiver의 sample 결과로부터 유도한 포즈를 지정된 sink의 0부터 시작하는 인자 번호에 전달해야 한다. 같은 파일에서 동일 sink를 다른 함수가 직접 호출하는 우회도 검사한다. 포즈를 받아 가공된 표시 포즈를 반환하는 sink는 `returnsPose: true`로 표시하면 다음 spatial HUD sink까지 그 출처를 검증한다. 실제 코드가 객체 메서드이면 `this.#scene.render`, `hall.render`처럼 AST에 나타나는 정적 member path를 사용한다.
- `symbol`: 일반 함수명, `App.#receiveLocal` 같은 클래스 메서드명 또는 `worker.onmessage`처럼 명시적 콜백 할당명. 현재 익명 함수 전체의 범위 분석이 필요한 경우 이름을 붙인 작은 어댑터 진입점을 권장한다.

## 좁은 예외

확정 점수/타이머처럼 authoritative UI 값이 즉시 동기화되는 DOM 업데이트는 physical pose sink에 넣지 않는다. 정적 배경도 렌더 프레임과 분리한다. 실제로 pose sink에서 replay/confirmed impact freeze를 쓰는 계약에는 해당 정확한 호출과 raw source만 예외로 선언할 수 있다.

```json
{
    "file": "src/main.js",
    "symbol": "frame",
    "rule": "raw-render",
    "target": "draw:0",
    "source": "confirmedImpact",
    "reason": "확정된 임팩트 포즈를 짧게 표시하는 연출. 일반 프레임은 sample에서만 가져온다."
}
```

이 항목은 pipeline의 `exceptions` 배열에 추가한다. raw-render 예외는 구체적인 source 식별자/호출 경로를 요구하며, 일반 sample 출처 자체를 생략할 수 없다. 독립 replay 메서드의 알려진 sink 호출은 `unlisted-render` 예외로 정확한 파일/함수/대상과 이유를 기록한다. import/Worker/message 예외도 동일한 형식이다. 정적 authority import 예외의 `source`는 정렬된 정확한 import 바인딩 이름이다(예: `profiles`만 허용하며 session 함수 추가를 허용하지 않는다). 와일드카드, 한 예외로 여러 위반을 숨기기, 미사용 예외는 실패 처리한다.

## 검사 한계와 검수

- Acorn AST와 로컬 import graph 기반이다. erasable TypeScript는 Node `stripTypeScriptTypes`로 검사하며 JSX/TSX, enum 등 변환이 필요한 TS는 지원하지 않는다. 타입 전용 import는 런타임 의존이 아니다. 지원하지 않는 문법/해결 불가능한 상대 import는 조용히 통과시키지 않는다.
- 이름이 붙은 진입점, 실제 receiver의 import/new, 직접 sample 호출, 국소 변수의 대입/멤버/구조 분해/조건식에서 draw까지의 출처를 확인한다. 선언된 sink 인자의 샘플 provenance를 검사하며 임의의 원본 상태 별칭, 조건부 원본 fallback, dummy sample 호출 뒤 raw draw를 실패시킨다.
- 일반 JavaScript의 reflection, 동적 alias/closure, 임의 mutable object 내부, 외부 package 및 실행 중 callback 라우팅 전체를 정적으로 증명할 수 없다. 계약 자체가 실제 모든 게임 경로를 포함하는지는 설계 검토가 필요하다. 보수적인 alias 검사로 복잡한 정상 코드도 실패할 수 있으므로 동작을 우회하거나 전체 경로를 면제하는 대신 좁은 실제 boundary를 드러낸다.
- 브라우저 런타임의 PresentationFrame 계약 검사, 실제 worker/멀티플레이·리플레이 조건에서 동일한 presentation 경로, 프레임 시간·실제 화면 이동·입력 지연 검수와 함께 사용한다. 정적 검사 통과는 smoothness나 보간 정확도 자체를 보장하지 않는다.

GameKit 소스에서 `node project/tests/presentation-check.mjs`는 정상 JS/TS 계약과 직접/간접 권위 의존, raw draw/누락 모드/예외 변이 실패를 실제 CLI로 검사한다. dist가 생성된 경우 동일한 pin 가능한 실행 파일도 검증한다.
