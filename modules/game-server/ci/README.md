# Cloudflare Workers와 GitHub Pages를 한 번에 배포하기

GameKit 릴레이를 쓰는 게임의 GitHub Actions 설정입니다. [호출 파일](./worker-pages.yml)은 게임에 복사하고 [공통 배포 작업](https://github.com/byh-playground/bloom-reference/blob/a3095ef6b265d3e825125fcafaf1c4f374682f68/.github/workflows/game-worker.yml)은 고정한 커밋에서 불러옵니다. GameKit 패키지나 dist 버전을 바꿀 필요가 없습니다.

## 목차

- [한 번만 준비할 것](#한-번만-준비할-것)
- [기존 파이프라인에 연결하기](#기존-파이프라인에-연결하기)
- [UI만 바뀌었을 때 서버 재사용](#ui만-바뀌었을-때-서버-재사용)
- [운영 확인과 복구](#운영-확인과-복구)

## 한 번만 준비할 것

1. 게임에 Worker 진입점과 Wrangler 설정을 둡니다. 새 프로젝트는 [wrangler.example.toml](./wrangler.example.toml)을 루트의 `wrangler.toml`로 복사하고 Worker 이름, 진입점, 방 클래스와 바인딩을 맞춥니다. 예제에서는 `binding: 'GAME_ROOM'`과 `export class GameRoom extends ADAPTER.Room {}`을 사용합니다. 운영 중인 Durable Object의 마이그레이션 이력은 보존합니다.
2. 게임 저장소의 **Settings → Secrets and variables → Actions**에서 아래 값을 등록합니다. [Cloudflare 인증 안내](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)에 따라 대상 계정에 한정된 Workers 편집용 토큰을 사용합니다. 코드와 로그에는 토큰을 넣지 않습니다.
3. [worker-pages.yml](./worker-pages.yml)을 게임의 `.github/workflows/pages.yml`에 적용하고 Pages의 배포 소스를 GitHub Actions로 설정합니다. 기존 게시 작업이 있으면 중복 등록하지 말고 아래 통합 방법을 따릅니다. 기본 예제는 루트의 npm 잠금 파일, `npm run check`, `npm run build:pages`, 출력 폴더 `_site`를 사용합니다.
4. PR에서 빌드를 확인합니다. main에 머지하면 최초 운영 배포가 진행됩니다. 배포 없이 시험할 때는 호출 파일의 `publish`를 `false`로 고정합니다. 예제는 배포 또는 재사용에 성공한 경우에만 Pages를 게시합니다.

| 종류     | 이름                    | 값                                                                                              |
| -------- | ----------------------- | ----------------------------------------------------------------------------------------------- |
| Secret   | `CLOUDFLARE_ACCOUNT_ID` | 대상 계정 ID                                                                                    |
| Secret   | `CLOUDFLARE_API_TOKEN`  | Worker 배포용 API 토큰                                                                          |
| Variable | `RELAY_HEALTH_URL`      | 게임 클라이언트와 같은 공개 HTTPS 주소. 예시 `https://my-game-relay.example.workers.dev/health` |
| Variable | `RELAY_PROTOCOL`        | 게임의 실제 프로토콜 문자열                                                                     |

## 기존 파이프라인에 연결하기

기존 검증 작업 뒤에 예제의 **relay 작업만** 복사해도 됩니다. `needs: verify`와 `version`을 게임의 검증 작업 이름·출력에 맞춥니다. Pages 게시 작업에 `needs: [verify, relay]`를 추가하고 main 게시 조건을 유지합니다. 별도 서버만 배포하는 경우 Pages 관련 작업과 권한을 생략합니다. 기존 검증에서 이전 서버를 먼저 조회했다면 공개 서버 검사를 relay 이후로 옮깁니다.

예제는 `package.json`의 버전을 사용합니다. 소울모리처럼 코드에 호환 기준이 있으면 검증 작업에서 `RAID_COMPATIBILITY`의 protocol·version과 HTML의 서버 주소를 출력하고 relay에 그 값을 넘기면 됩니다. 프로토콜만 검사하는 게임은 `version` 입력과 예제의 버전 추출 단계를 함께 생략합니다.

| 공통 입력                           | 기본값과 사용법                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publish`                           | 기본 `false`는 Wrangler dry-run입니다. `true`는 main의 push 또는 workflow_dispatch만 허용합니다.                                                                          |
| `health_url`, `protocol`, `version` | 앞의 두 값은 필수입니다. 버전을 지정하면 정확히 일치해야 합니다.                                                                                                          |
| `config`, `transport`               | 게임 루트 기준 `wrangler.toml`, `src/vendor/gamekit/transport.js`. 후자는 GameKit의 `createHttpMultiplayerProbe`와 `matchesMultiplayerVersion`을 내보내는 ESM 파일입니다. |
| `server_paths`                      | 비우면 main 게시 때마다 배포합니다. 아래 커밋 추적을 적용하면 UI만 변경한 경우 재사용합니다.                                                                              |
| `smoke_script`                      | 선택한 npm 스크립트 이름입니다. 예를 들어 `smoke:relay`를 지정하면 공개 상태 확인 후 `npm run smoke:relay`가 실패할 때 Pages를 중단합니다.                                |

## UI만 바뀌었을 때 서버 재사용

Wrangler가 `BLOOM_RELAY_COMMIT`에 배포 소스 SHA를 주입합니다. 게임의 기존 공개 상태 응답에 이 필드를 연결합니다. 실제 가용성 판정과 호환 기준을 그대로 사용하세요.

```js
// createCloudflareRelayAdapter의 readHealth 예시
function readHealth(core, env) {
    return { ...COMPATIBILITY, available: env.RELAY_ENABLED === '1', commit: env.BLOOM_RELAY_COMMIT };
}
```

호출 파일에서 `server_paths`의 주석을 풀고 서버가 읽는 소스, 공유 설정과 GameKit 배포 파일을 빠짐없이 적습니다. 한 줄에 실제 경로 하나를 사용합니다. 글로브는 지원하지 않습니다. Wrangler 설정, package.json과 package-lock.json은 자동으로 비교합니다. 의존 범위가 불분명하면 기본 배포를 유지합니다.

직전 push가 아닌 **운영 서버가 보고한 커밋**부터 비교하므로 이전 배포가 실패한 경우에도 변경이 누락되지 않습니다. 호환되고 가용한 서버의 커밋이 현재 소스의 조상이며 대상 경로가 같을 때만 재사용합니다. SHA 누락·불일치·비가용이면 배포를 시도합니다. 경로 추적을 켠 경우 배포 후에도 기대한 SHA를 확인합니다. 호출 결과는 `needs.relay.outputs.result`로 읽습니다(`dry-run`, `deployed`, `reused`).

## 운영 확인과 복구

공개 상태는 HTTPS로 최대 6번 확인합니다. 리다이렉트, HTTP 오류, `available !== true`, 호환 기준 불일치가 계속되면 게시를 차단합니다. **상태 응답만으로 방 입장은 검증되지 않습니다.** 실제 검증 스크립트에는 `RELAY_HEALTH_URL`, `RELAY_PROTOCOL`, `RELAY_VERSION`이 전달됩니다. 게임의 정상 핸드셰이크·방 입장·퇴장과 호환되지 않는 버전 거부를 검사하고 실패 시 0 이외의 코드로 종료합니다. 게시 후 공개 페이지에서 실제 온라인 입장도 확인합니다.

호환성이 깨지면 새 Worker 이름과 전용 주소를 설정해 기존 방을 유지합니다. 같은 주소에 덮어쓴 Worker는 이후 검사가 실패해도 자동 복구되지 않습니다. 이 경우 Cloudflare에서 호환 가능한 이전 배포를 복원하거나 수정한 main으로 다시 배포합니다. [BLOOM 릴레이 전환 기준](https://github.com/byh-playground/bloom-reference/blob/main/rules/project-management.md#online-relay-pages) · [재사용 워크플로 호출과 SHA 고정](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows)
