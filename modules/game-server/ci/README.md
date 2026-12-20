# Cloudflare Workers와 GitHub Pages를 한 번에 배포하기

GameKit 릴레이를 쓰는 게임의 GitHub Actions 설정입니다. [호출 파일](./worker-pages.yml)은 게임에 복사하고 [공통 배포 작업](https://github.com/byh-playground/bloom-reference/blob/212d73f6567e203e78a9d83fd6e366d74000365d/.github/workflows/game-worker.yml)은 고정한 커밋에서 불러옵니다. GameKit 패키지나 dist 버전을 바꿀 필요가 없습니다.

## 목차

- [조직에서 한 번만 설정할 인증](#조직에서-한-번만-설정할-인증)
- [게임에 배포 작업 연결하기](#게임에-배포-작업-연결하기)
- [기존 파이프라인에 연결하기](#기존-파이프라인에-연결하기)
- [UI만 바뀌었을 때 서버 재사용](#ui만-바뀌었을-때-서버-재사용)
- [운영 확인과 복구](#운영-확인과-복구)

## 조직에서 한 번만 설정할 인증

조직 소유자가 [byh-playground의 Actions Secrets](https://github.com/organizations/byh-playground/settings/secrets/actions)에 `CLOUDFLARE_ACCOUNT_ID`와 `CLOUDFLARE_API_TOKEN`을 한 번 등록합니다. [Cloudflare 인증 안내](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)에 따라 배포 대상 계정에 한정된 Workers 편집용 토큰을 사용합니다. 두 시크릿에 같은 저장소 접근 범위를 적용하고, 교체할 때도 조직에서만 갱신합니다.

| Repository access     | 새 게임 추가 시                        | 권한 범위                                                                          |
| --------------------- | -------------------------------------- | ---------------------------------------------------------------------------------- |
| All repositories      | 별도 등록 없이 사용                    | 기존·신규 게임 외에 **게임이 아닌 저장소의 워크플로도 토큰을 사용**할 수 있습니다. |
| Selected repositories | 두 시크릿의 접근 목록에 새 게임만 추가 | 선택한 저장소만 사용합니다. 토큰 값을 다시 입력할 필요가 없습니다.                 |

GitHub CLI로 조직 시크릿을 관리하려면 `admin:org` 권한이 필요합니다. GitHub Free 조직의 비공개 저장소는 조직 시크릿을 사용할 수 없습니다. [GitHub 조직 시크릿 설정과 제약](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets#creating-secrets-for-an-organization)

**게임 저장소마다 같은 키를 다시 등록하지 않습니다.** [GitHub 시크릿 우선순위](https://docs.github.com/en/actions/reference/security/secrets)에 따라 같은 이름의 저장소 시크릿이 조직 값을 가립니다. 해당 환경을 사용하는 작업에서는 환경 시크릿이 우선합니다. 기존 게임은 접근 범위를 확인한 뒤 중복 등록을 정리하세요. 예제는 호출 저장소에서 접근할 수 있는 두 값만 공통 작업에 명시적으로 전달합니다. PR에서는 빈 값을 보냅니다.

## 게임에 배포 작업 연결하기

조직 설정은 인증을 공유합니다. 기존 게임도 배포하려면 워크플로를 한 번 연결해야 합니다. 새 게임의 기본 템플릿에 호출 파일을 포함하면 이 과정도 줄일 수 있습니다.

1. 게임에 Worker 진입점과 Wrangler 설정을 둡니다. 새 프로젝트는 [wrangler.example.toml](./wrangler.example.toml)을 루트의 `wrangler.toml`로 복사하고 Worker 이름, 진입점, 방 클래스와 바인딩을 맞춥니다. 예제에서는 `binding: 'GAME_ROOM'`과 `export class GameRoom extends ADAPTER.Room {}`을 사용합니다. 운영 중인 Durable Object의 마이그레이션 이력은 보존합니다.
2. 게임별 공개 서버 주소와 프로토콜은 아래 소울모리 예제처럼 게임 빌드에서 직접 읽는 방법을 권장합니다. 기본 호출 파일을 그대로 쓰는 게임은 Actions Variables에 공개 HTTPS 주소 `RELAY_HEALTH_URL`과 프로토콜 문자열 `RELAY_PROTOCOL`을 지정합니다.
3. [worker-pages.yml](./worker-pages.yml)을 게임의 `.github/workflows/pages.yml`에 적용하고 Pages의 배포 소스를 GitHub Actions로 설정합니다. 기존 게시 작업이 있으면 중복 등록하지 말고 아래 통합 방법을 따릅니다. 기본 예제는 루트의 npm 잠금 파일, `npm run check`, `npm run build:pages`, 출력 폴더 `_site`를 사용합니다.
4. PR에서 빌드를 확인합니다. main에 머지하면 최초 운영 배포가 진행됩니다. 배포 없이 시험할 때는 호출 파일의 `publish`를 `false`로 고정합니다. 예제는 배포 또는 재사용에 성공한 경우에만 Pages를 게시합니다.

## 기존 파이프라인에 연결하기

기존 검증 작업 뒤에 예제의 **relay 작업만** 복사해도 됩니다. `needs: verify`와 `version`을 게임의 검증 작업 이름·출력에 맞춥니다. Pages 게시 작업에 `needs: [verify, relay]`를 추가하고 main 게시 조건을 유지합니다. 별도 서버만 배포하는 경우 Pages 관련 작업과 권한을 생략합니다. 기존 검증에서 이전 서버를 먼저 조회했다면 공개 서버 검사를 relay 이후로 옮깁니다.

기본 호출 파일은 `package.json`의 버전을 사용합니다. 프로토콜만 검사하는 게임은 `version` 입력과 버전 추출 단계를 함께 생략합니다.

소울모리는 `npm run build:pages`에서 클라이언트 HTML의 Worker 주소와 Wrangler 이름이 일치하는지 확인하고, 해당 주소와 `RAID_COMPATIBILITY`의 프로토콜·버전을 `GITHUB_OUTPUT`에 기록합니다. 이 방식은 별도 Actions Variables가 필요 없습니다. 아래는 호출 파일의 검증·배포 작업에서 바꾸는 부분입니다. 기존 설치·검사·아티팩트 업로드, `uses`, `publish`와 `secrets`는 유지합니다.

```yaml
jobs:
    verify:
        outputs:
            version: ${{ steps.game.outputs.version }}
            protocol: ${{ steps.game.outputs.protocol }}
            health_url: ${{ steps.game.outputs.health_url }}
        steps:
            # 기존 빌드와 별도 버전 추출 단계를 이 한 단계로 교체합니다.
            - id: game
              run: npm run build:pages

    relay:
        needs: verify
        with:
            health_url: ${{ needs.verify.outputs.health_url }}
            protocol: ${{ needs.verify.outputs.protocol }}
            version: ${{ needs.verify.outputs.version }}
            smoke_script: smoke:relay
```

| 공통 입력                           | 기본값과 사용법                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `publish`                           | 기본 `false`는 Wrangler dry-run입니다. `true`는 main의 push 또는 workflow_dispatch만 허용합니다.                                                                          |
| `health_url`, `protocol`, `version` | 앞의 두 값은 필수입니다. 버전을 지정하면 정확히 일치해야 합니다.                                                                                                          |
| `config`, `transport`               | 게임 루트 기준 `wrangler.toml`, `src/vendor/gamekit/transport.js`. 후자는 GameKit의 `createHttpMultiplayerProbe`와 `matchesMultiplayerVersion`을 내보내는 ESM 파일입니다. |
| `prepare_script`                    | 선택한 npm 스크립트를 공통 작업의 npm ci 이후, Wrangler 번들 검사 전에 실행합니다. Worker 배포 토큰은 전달하지 않습니다.                                                  |
| `server_paths`                      | 비우면 main 게시 때마다 배포합니다. 아래 커밋 추적을 적용하면 UI만 변경한 경우 재사용합니다.                                                                              |
| `smoke_script`                      | 선택한 npm 스크립트 이름입니다. 예를 들어 `smoke:relay`를 지정하면 공개 상태 확인 후 `npm run smoke:relay`가 실패할 때 Pages를 중단합니다.                                |

게임의 고정 SDK에 호환 검사 함수가 없거나 클라이언트가 CDN에서 모듈을 받는 경우 `transport: gamekit`을 지정합니다. 공통 작업이 SHA-256을 검증한 GameKit v0.67.57의 transport 모듈을 러너 임시 폴더에서만 불러옵니다. 게임에 배포되는 SDK 버전은 유지됩니다. 기본 경로를 지원하는 게임은 기존 설정을 유지합니다.

다른 작업에서 받은 파일은 공통 작업의 별도 체크아웃에 남지 않습니다. 빌드에 필요한 고정 SDK는 `prepare_script` 또는 Wrangler 설정의 build 명령으로 준비하세요. 매칭 서버도 /health는 프로토콜·가용성·커밋을 제공하고, 대기열 상태와 실제 매칭은 `smoke_script`에서 검증합니다. 검증용 참가자는 실제 이용자와 분리합니다.

## UI만 바뀌었을 때 서버 재사용

Wrangler가 `BLOOM_RELAY_COMMIT`에 배포 소스 SHA를 주입합니다. 게임의 기존 공개 상태 응답에 이 필드를 연결합니다. 실제 가용성 판정과 호환 기준을 그대로 사용하세요.

```js
// createCloudflareRelayAdapter의 readHealth 예시
function readHealth(core, env) {
    return {
        ...COMPATIBILITY,
        available: env.RELAY_ENABLED === '1',
        commit: env.BLOOM_RELAY_COMMIT,
    };
}
```

호출 파일에서 `server_paths`의 주석을 풀고 서버가 읽는 소스, 공유 설정과 GameKit 배포 파일을 빠짐없이 적습니다. 한 줄에 실제 경로 하나를 사용합니다. 글로브는 지원하지 않습니다. Wrangler 설정, package.json과 package-lock.json은 자동으로 비교합니다. 의존 범위가 불분명하면 기본 배포를 유지합니다.

직전 push가 아닌 **운영 서버가 보고한 커밋**부터 비교하므로 이전 배포가 실패한 경우에도 변경이 누락되지 않습니다. 호환되고 가용한 서버의 커밋이 현재 소스의 조상이며 대상 경로가 같을 때만 재사용합니다. SHA 누락·불일치·비가용이면 배포를 시도합니다. 경로 추적을 켠 경우 배포 후에도 기대한 SHA를 확인합니다. 호출 결과는 `needs.relay.outputs.result`로 읽습니다(`dry-run`, `deployed`, `reused`).

## 운영 확인과 복구

공개 상태는 HTTPS로 최대 6번 확인합니다. 리다이렉트, HTTP 오류, `available !== true`, 호환 기준 불일치가 계속되면 게시를 차단합니다. **상태 응답만으로 방 입장은 검증되지 않습니다.** 실제 검증 스크립트에는 `RELAY_HEALTH_URL`, `RELAY_PROTOCOL`, `RELAY_VERSION`이 전달됩니다. 게임의 정상 핸드셰이크·방 입장·퇴장과 호환되지 않는 버전 거부를 검사하고 실패 시 0 이외의 코드로 종료합니다. 게시 후 공개 페이지에서 실제 온라인 입장도 확인합니다.

호환성이 깨지면 새 Worker 이름과 전용 주소를 설정해 기존 방을 유지합니다. 같은 주소에 덮어쓴 Worker는 이후 검사가 실패해도 자동 복구되지 않습니다. 이 경우 Cloudflare에서 호환 가능한 이전 배포를 복원하거나 수정한 main으로 다시 배포합니다. [BLOOM 릴레이 전환 기준](https://github.com/byh-playground/bloom-reference/blob/main/rules/project-management.md#online-relay-pages) · [재사용 워크플로 호출과 SHA 고정](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows)
