# pwa

**대표 사례:** [bloom-takraw `src/runtime.js`](https://github.com/byh-playground/bloom-takraw/blob/main/src/runtime.js) (2026-12-19 main 확인)

## 언제 쓰나

- 게임을 **설치 가능한 PWA**로 만들고, 새로고침마다 최신 버전·오프라인이면 마지막 버전이 열리게 하고 싶을 때.
- SVG 하나에서 manifest·아이콘·공유 이미지·`sw.js`·`<head>` 태그를 만들고 싶을 때(`buildPwa`, Node).

## 쓰는 모양

```js
// bloom-takraw/src/runtime.js (줄임): 브라우저
pwa = registerPwa({
    serviceWorker: './sw.js',
    onError: (error) => pwaFailed(error),
    onInstallable: () => ui.setInstallable(true),
});
await pwa.install(); // 설치 버튼에서
```

생성기 예: 아래 "게임 코드"의 `scripts/pwa.mjs`(`buildPwa({ chromium, name, icon, share, … })`).

## 쓰지 말아야 할 때

| 이런 일                           | 대신                                                               |
| --------------------------------- | ------------------------------------------------------------------ |
| 백그라운드 다운로드·업데이트 알림 | 없습니다. 새로고침마다 최신입니다                                  |
| 시연 iframe·디버그 주소에서 등록  | 게임이 막습니다(예: `bloom-takraw`의 `window.self !== window.top`) |
| `sw.js`를 CDN에서 가져오기        | 안 됩니다. 게임 origin에 생성한 파일을 둡니다                      |

## 상세

게임을 설치 가능한 PWA로 만듭니다. **페이지를 읽을 때(새로고침 포함)마다 항상 최신 버전이 열리고**, 오프라인이면 마지막으로 읽은 버전이 열립니다. 백그라운드 다운로드·대기 worker·업데이트 알림은 없습니다. 두 부분입니다.

- `dist/pwa-build.mjs` (Node ESM): 게임 저장소에서 로컬로 실행하는 생성기입니다. SVG 원본과 설정 하나에서 `manifest.webmanifest`, 아이콘(192·512·maskable·apple-touch-icon), 공유 이미지(1200×630), `sw.js`, `<head>` 태그를 만듭니다. 대부분의 게임은 빌드 단계 없이 GitHub Pages로 저장소를 그대로 서비스하므로 **생성 결과를 게임 저장소에 커밋합니다.**
- `dist/pwa.js` (브라우저): `registerPwa`가 sw.js를 등록하고 설치 창을 게임에 넘깁니다.

sw.js와 manifest는 게임 origin에서 서비스되어야 하므로 CDN에서 가져올 수 없습니다. 생성기가 게임 폴더에 씁니다.

## 게임 코드

```js
// scripts/pwa.mjs — `node scripts/pwa.mjs`로 생성, `node scripts/pwa.mjs --check`로 커밋된 결과 확인
import { chromium } from 'playwright';
import { buildPwa } from './vendor/gamekit/pwa-build.mjs'; // dist commit에 고정해 내려받은 파일

await buildPwa({
    chromium,
    name: 'Yarn Mayhem',
    shortName: '털실',
    description: '털실 뭉치를 굴려 길을 여는 퍼즐',
    lang: 'ko',
    icon: 'assets/icon.svg',
    maskableIcon: 'assets/icon-maskable.svg', // 생략하면 icon을 안전 영역(80%)에 넣고 backgroundColor로 채웁니다
    share: 'assets/share.svg',
    themeColor: '#16303a',
    backgroundColor: '#16303a',
    startUrl: './',
    scope: './',
    siteUrl: 'https://byh-playground.github.io/yarn-mayhem/',
    html: 'index.html',
    out: '.',
    check: process.argv.includes('--check'),
});
```

```html
<head>
    <meta charset="utf-8" />
    <!-- bloom-pwa:start -->
    <!-- bloom-pwa:end -->
</head>
```

```js
// 게임 runtime
import { registerPwa } from 'https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@0.69.6/pwa.js';

const PWA = registerPwa({
    serviceWorker: './sw.js',
    onError: (error) => showNotice(error.message),
    onInstallable: () => showInstallButton(() => PWA.install()), // 선택
});

// "업데이트 확인" 버튼 = 저장한 뒤 다시 읽기. 다시 읽은 페이지가 최신 배포본입니다.
async function checkForUpdate() {
    await saveGame(); // 실패하면 다시 읽지 않습니다
    location.reload();
}
```

생성기는 `npx playwright`가 이미 있는 게임의 `chromium`을 받아 SVG를 그립니다. 이 모듈은 게임의 node_modules를 스스로 찾지 않고, sharp·resvg 같은 새 의존성도 없습니다. `pwa-build.mjs`는 브라우저 번들과 같은 버전 태그에 고정해 `https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@0.69.6/pwa-build.mjs`에서 내려받습니다(manifest.json에 SHA-256이 있습니다). 버전은 쓰는 게임이 고정한 GameKit 태그와 맞춥니다.

## 생성기 계약

- **실패를 숨기지 않습니다.** 모르는 옵션(예전 `precache` 포함), 빠진 필수값, `#rrggbb`가 아닌 색, viewBox가 없거나 비율이 틀린 SVG(icon·maskableIcon은 정사각형, share는 1200:630), 외부 파일을 참조하는 SVG, out 밖의 html, 마커가 없거나 둘 이상인 html은 모두 던집니다. 기본값으로 바꿔 진행하지 않습니다.
- 경로는 모두 현재 작업 폴더(게임 루트) 기준입니다. `out`은 서비스되는 루트이며 sw.js·manifest·`pwa/*.png`가 여기에 생깁니다. html은 out 안에 있어야 합니다.
- `<head>` 태그는 `<!-- bloom-pwa:start -->`와 `<!-- bloom-pwa:end -->` 사이에만 씁니다. 마커 줄의 들여쓰기와 파일의 줄바꿈을 따릅니다. 마커 밖에 manifest·icon·apple-touch-icon 링크나 theme-color·description·og:\*·twitter:\* 메타가 있으면 어느 쪽이 쓰일지 모르므로 지우라고 던집니다(기존 `theme-color`는 옮겨야 합니다).
- 태그는 Prettier(html) 출력과 같은 모양으로 씁니다: void 태그는 ` />`, 값에 `"`가 더 많으면 작은따옴표. 게임이 `index.html`을 format 대상에서 뺄 필요가 없습니다. Prettier가 printWidth에 맞춰 속성을 줄바꿈해도 생성기는 마커 사이를 따옴표 밖 공백과 `/>` 차이 없이 비교하므로 `check`가 통과하고 다시 쓰지 않습니다. 태그·값이 실제로 다르면 바뀐 것으로 봅니다.
- 쓰는 태그: manifest, theme-color, description, 192 PNG 아이콘, apple-touch-icon, apple-mobile-web-app-title, og:type·url·title·description·image(+크기), twitter:card. og:image·og:url은 공유 서비스가 상대 주소를 읽지 않으므로 `siteUrl` 기준 절대 주소입니다.
- manifest의 `display`는 `standalone`, `id`는 `startUrl`입니다.
- **결정론:** 같은 입력과 같은 Playwright Chromium(게임의 `playwright` 1.63.0)이면 같은 bytes를 씁니다. 바뀐 파일만 쓰므로 다시 실행해도 diff가 없습니다. 텍스트 파일은 줄바꿈(CRLF/LF) 차이를 같은 내용으로 봅니다. PNG는 Chromium 빌드·OS의 그리기 차이에 따라 다를 수 있습니다.
- `check: true`는 아무것도 쓰지 않고, 바뀔 파일이 있으면 그 목록과 함께 던집니다. 반환값은 `{ files, changed }`(out 기준 경로)입니다.
- sw.js는 게임 파일의 목록·내용과 무관한 고정 코드입니다. 게임 파일을 바꾼 배포에서는 릴리스 URL 갱신만 실행합니다. 생성기 버전이나 서비스 워커 옵션을 변경할 때 다시 생성합니다.

## service worker 계약

```
install:  아무것도 받지 않음 → skipWaiting()
activate: clients.claim(); 같은 scope의 이전 캐시 삭제(이전 precache 캐시 포함)
fetch(같은 origin GET):
  온라인 → fetch(request, { cache: 'no-cache' })   // 매번 서버에 재확인(GitHub Pages max-age=600 동안 이전 파일이 섞이지 않게)
           → 200이면 runtime 캐시 하나에 저장(오프라인 전용 사본)
  네트워크 오류 → 캐시 사본. 페이지 이동은 query를 무시하고, `/`로 끝나면 그 폴더의 index.html 사본
fetch(커밋 고정 gamekit 주소) → cache-first(…:gamekit 캐시)
그 밖의 cross-origin → 손대지 않음
```

- 캐시 이름은 `bloom-pwa:<scope 경로>:runtime`과 `…:gamekit` 두 개입니다. 같은 origin의 다른 게임(GitHub Pages의 다른 경로) 캐시는 건드리지 않습니다.
- 서버 응답이 오류(404·5xx)여도 그대로 돌려주며 캐시로 바꾸지 않습니다. 캐시는 네트워크 오류일 때만 씁니다. 206(Range)·redirect 응답은 저장하지 않습니다.
- 오프라인에 열리는 것은 worker가 페이지를 제어한 상태에서 한 번 읽은 파일뿐입니다. 첫 방문의 파일은 worker가 제어하기 전에 받으므로 사본이 없을 수 있어, **오프라인 시작은 두 번째 방문부터**입니다. 아직 읽지 않은 지연 자산은 오프라인에 없습니다.
- 커밋 고정 gamekit 주소 외의 cross-origin(relay·광고·`pixel-physics`의 Matter 주소 등)은 캐시하지 않으므로, 그런 주소가 시작에 필요한 게임은 오프라인으로 시작하지 못합니다.
- localStorage·IndexedDB는 다루지 않습니다. 저장은 게임과 [save](../save/README.md)의 일입니다.

## runtime 계약

```js
const PWA = registerPwa({ serviceWorker, onError, onInstallable? }); // 그 밖의 옵션은 TypeError
PWA.installable; // beforeinstallprompt를 받은 뒤에만 true
await PWA.install(); // 'accepted' | 'dismissed', 설치 창은 한 번만. 설치 불가·dispose 후에는 던짐
PWA.dispose(); // 구독 해제. 등록된 worker는 그대로
```

- 등록 실패와 service worker를 쓸 수 없는 페이지(http 주소, 일부 사생활 보호 모드, service worker를 막은 자동화 브라우저)는 `onError`로 알립니다. 게임이 알릴지 정합니다.
- 등록은 `updateViaCache: 'none'`으로 sw.js의 새 bytes를 HTTP 캐시 없이 확인합니다. 새 sw.js는 기다리지 않고 바로 이어받습니다.
- 업데이트 확인·알림·활성화 API는 없습니다. **"업데이트 확인"은 게임이 저장한 뒤 `location.reload()`하는 것**입니다. 저장 성공을 확인하는 책임은 게임에 있습니다.

## 시뮬레이션 Worker의 배포 파일 잠금

게임 런타임은 게임 빌드에서 외부 모듈 import가 없는 한 개의 ESM으로 묶습니다. 배포 도구는 공식 GameKit 매니페스트의 해시로 호스트·부트스트랩 워커를 확인하고, 완성된 런타임까지 내용 해시가 포함된 이름으로 발행합니다.

```js
await buildPwaSimulationAssets({
    out: '_site',
    assetDirectory: 'pwa/simulation',
    entry: 'src/simulation-entry.js',
    runtime: runtimeBundleBytes,
    host: { bytes: hostBytes, sha256: hostManifestHash },
    worker: { bytes: workerBytes, sha256: workerManifestHash },
});
await buildPwaRelease({ html: '_site/index.html', out: '_site', check: false });
```

게임은 생성된 진입 파일의 `createSimulationHost`, `workerUrl`, `runtimeModuleUrl`을 그대로 사용합니다. 진입 파일을 불러오는 페이지의 PWA 릴리스는 별도 디렉터리 옵션 없이 세 파일을 검증합니다. Worker 실행은 HTML import map에 기대지 않습니다. Worker 코드만 바뀌어도 파일 이름과 페이지 릴리스 키가 함께 바뀌며, 해시가 어긋나면 배포가 실패합니다. 저장·권위 시뮬레이션·네트워크 규칙은 이 빌드 도구가 다루지 않습니다.

## 교차 출처 격리

`buildPwa({ ..., crossOriginIsolation: true })`에서 격리를 선택할 수 있습니다. 발행할 `siteUrl`과 `scope`의 경로를 서비스 워커에 고정합니다. 그 scope의 `/`와 `/index.html`로 들어오는 최상위 문서 응답에 `Cross-Origin-Opener-Policy: same-origin`과 `Cross-Origin-Embedder-Policy: require-corp`를 붙입니다. 게임이 같은 주소를 iframe 미리보기로 열면 해당 응답에는 COEP만 붙입니다. 같은 최상위 진입 문서에서 띄운 scope 내부의 전용 Worker 진입 응답에도 COEP를 붙입니다. 다른 경로와 하위 버전에는 각자의 응답 정책이 적용됩니다.

서비스 워커는 네트워크 응답이나 오프라인 사본을 선택한 뒤 탐색 응답에 헤더를 붙입니다. 원본 응답을 캐시에 저장합니다. `SharedArrayBuffer`를 쓰려면 제어된 탐색을 한 번 마치고 브라우저의 `crossOriginIsolated` 값을 확인합니다. 교차 출처 자산은 해당 서버의 CORS 또는 CORP 응답 정책에 맞춰야 합니다.

```js
import { preparePwaIsolationReload, registerPwa } from './pwa.js';

registerPwa({ serviceWorker: './sw.js', onError: showNotice });
const reloadForIsolation = await preparePwaIsolationReload();
if (atSafeMenu()) {
    reloadForIsolation?.();
}
```

`preparePwaIsolationReload`는 현재 제어기가 지원하는지 확인하고, 교체되는 경우 `controllerchange`를 최대 `timeoutMs` 동안 기다립니다. 기본값은 3000ms입니다. 반환된 함수는 게임이 안전한 시점에 호출하며 세션 저장소에 scope별 시도를 기록합니다. 이미 격리된 페이지, iframe, 격리를 지원하는 제어기가 확인되지 않은 경우에는 `null`을 반환합니다.

## 격리 장면

`?debug` 디버그 장면이나 소개 데모처럼 격리된 장면에서 `registerPwa`를 부를지는 게임이 정합니다. 모듈은 주소를 보고 예외를 두지 않습니다. 이미 등록된 worker는 같은 scope의 모든 요청을 위 규칙으로 처리합니다.

## 범위

예제 탭은 두지 않았습니다. service worker는 페이지와 같은 origin의 파일이어야 해서 htmlpreview 프리뷰에서 실행할 수 없습니다. 실제 동작은 [고정 브라우저 시나리오](./tests/pwa.e2e.mjs)가 확인합니다: 샘플 SVG로 임시 폴더에 생성 → manifest 필드·PNG 크기 → 두 번째 실행 무변경·check 통과 → 원본 변경 시 check 실패 → 실제 Chromium 첫 방문에 worker 제어·설치 때 받은 파일 없음·이전 precache 캐시 삭제 → `max-age=600` 서버에서 파일 배포 후 새로고침 한 번에 새 버전 → 오프라인 새로고침에 마지막 버전과 고정 gamekit 주소. 실기기·iOS Safari·실제 설치 창은 확인하지 못했습니다.

### 배포 간 브라우저 코드 캐시 분리

같은 JS URL로 이전 코드를 캐시한 앱이 새 HTML을 받고 바로 오프라인이 되면, 이전 코드가 새 DOM에서 실행될 수 있습니다. 이전 코드를 새 화면에 섞지 않도록 생성기가 항상 배포 URL을 분리합니다. 서비스 워커 저장·제거 정책은 그대로입니다.

```js
import { buildPwaRelease } from './vendor/gamekit/pwa-build.mjs';

await buildPwaRelease({
    html: 'index.html',
    out: '.',
    check: process.argv.includes('--check'),
});
```

- 게임 루트에서 실행합니다. HTML의 로컬 모듈·스크립트·stylesheet·modulepreload와 정적/리터럴 import를 따라 실제 파일만 해시합니다. 선택 `assetDirectories`는 숨은 코드나 동적 구성을 위한 추가 디렉터리 힌트일 뿐 생성 여부를 제어하지 않습니다. 파일이 바뀌면 전체 브라우저 코드 그래프의 `?release=` 값이 함께 바뀝니다. 파일 내용의 SHA-256과 이름의 해시 prefix가 실제로 일치하는 번들은 URL을 유지합니다. 확인할 수 없는 이름이나 다른 해시 알고리즘을 사용한 번들은 원본 경로는 그대로 두고 버전 query를 추가합니다.
- 코드 참조는 서비스 주소 밑의 상대 URL을 사용합니다. 인라인 import map이 없으면 처음 모듈 앞에 생성합니다. 해석할 수 없는 로컬 실행 파일과 로컬 경로 prefix import map은 오류로 중단합니다. 일반 상대 import와 지연 import가 같은 릴리스 URL로 연결되며, 지원 브라우저는 import map 및 진입 파일의 SHA-256 무결성을 확인합니다. 배포하는 코드의 실제 줄바꿈과 생성할 때의 줄바꿈은 같아야 합니다. `<base>`는 지원하지 않습니다.
- `buildPwaRelease`는 Chromium 없이 HTML만 갱신·확인합니다. 평소 코드 변경 후 실행하고 HTML을 소스와 함께 커밋합니다. 아이콘/메타 변경에는 기존 `buildPwa({ ..., assetDirectories: ['src'] })`가 같은 URL 갱신을 함께 수행합니다. 생성하는 SW, 저장소나 캐시 삭제 정책은 바꾸지 않습니다.
- import map의 로컬 생성 integrity 항목(`?release=` URL과 내용 해시 파일명)은 실행할 때마다 현재 자산 집합으로 다시 만들므로, 이름이 바뀐 해시 자산의 옛 항목은 다음 실행에서 함께 지워집니다. 이미 쌓인 항목도 별도 정리 없이 쓰기 모드 한 번으로 제거됩니다. 원격·루트 절대 URL과 관리 대상이 아닌 일반 로컬 경로의 integrity는 게임이 쓴 값으로 보고 보존합니다.
- 현재 릴리스 코드가 캐시에 없는 상태에서 연결이 끊기면 이전 릴리스 대신 로드가 실패합니다. 게임은 진입 모듈의 로드 오류에서 재시도 UI를 표시해야 합니다. 같은 릴리스가 이미 캐시됐다면 기존 오프라인 경로를 유지합니다. HTML·워커 자체 그래프·SW·커스텀 `fetch`·정적 이미지 전체를 하나로 커밋하는 원자적 배포기나, 별도 워커용 import map이 아닙니다. CSS `@import`, 사용자 query/fragment가 붙은 로컬 URL, 루트 절대 경로 참조는 입력 오류입니다. CSS 의존성은 HTML stylesheet 링크로 선언하세요. 로컬 코드를 동적으로 import하는 classic script는 import map 적용 순서를 보장할 수 없으므로 모듈 진입점으로 옮기세요. 계산된 import 경로는 자동 탐색할 수 없으므로 명시 import map이나 추가 디렉터리로 보호할 코드 목록을 제공하세요.
