class PwaBuild {
    static posix(path) {
        return path.split(sep).join('/');
    }

    static isText(path) {
        return TEXT_FILE.test(path);
    }

    // 마커 사이 태그는 따옴표 밖 공백과 void 태그의 `/>`를 무시하고 비교합니다.
    // 게임의 Prettier가 `/>`를 붙이거나 printWidth에 맞춰 속성을 줄바꿈해도 바뀐 것으로 보지 않습니다.
    static headLayout(text) {
        const START = text.indexOf(MARKER_START);
        const END = text.indexOf(MARKER_END, START);
        if (START < 0 || END < 0) {
            return text;
        }
        const BLOCK = text
            .slice(START, END)
            .replace(/"[^"]*"|'[^']*'|\s+/g, (token) => (/^\s/.test(token) ? ' ' : token))
            .replace(/ ?\/>/g, '>');
        return text.slice(0, START) + BLOCK + text.slice(END);
    }

    // 저장소의 줄바꿈 설정(autocrlf)과 무관하게 같은 내용을 같은 것으로 봅니다.
    static canonical(path, bytes) {
        if (!PwaBuild.isText(path)) {
            return bytes;
        }
        const TEXT = bytes.toString('utf8').replace(/\r\n/g, '\n');
        return Buffer.from(/\.html?$/i.test(path) ? PwaBuild.headLayout(TEXT) : TEXT, 'utf8');
    }

    // 따옴표가 덜 필요한 쪽으로 감쌉니다. Prettier(html)와 같은 규칙이라 게임의 format이 따옴표를 바꾸지 않습니다.
    static attribute(value) {
        const TEXT = String(value).replace(/[&<>]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);
        const DOUBLE = (TEXT.match(/"/g) ?? []).length;
        const SINGLE = (TEXT.match(/'/g) ?? []).length;
        return DOUBLE > SINGLE ? `'${TEXT.replace(/'/g, '&apos;')}'` : `"${TEXT.replace(/"/g, '&quot;')}"`;
    }

    static fail(message) {
        throw new Error(`buildPwa: ${message}`);
    }

    static readOptions(options) {
        if (options === null || typeof options !== 'object') {
            PwaBuild.fail('options object is required');
        }
        for (const KEY of Object.keys(options)) {
            if (!OPTION_KEYS.has(KEY)) {
                PwaBuild.fail(`unknown option "${KEY}"`);
            }
        }
        if (typeof options.chromium?.launch !== 'function') {
            PwaBuild.fail('chromium must be Playwright chromium (import { chromium } from "playwright")');
        }
        for (const KEY of [
            'name',
            'shortName',
            'description',
            'lang',
            'icon',
            'share',
            'startUrl',
            'scope',
            'siteUrl',
            'html',
            'out',
        ]) {
            if (typeof options[KEY] !== 'string' || options[KEY].trim() === '') {
                PwaBuild.fail(`${KEY} must be a non-empty string`);
            }
        }
        if (options.maskableIcon !== undefined && (typeof options.maskableIcon !== 'string' || !options.maskableIcon)) {
            PwaBuild.fail('maskableIcon must be a non-empty string when given');
        }
        for (const KEY of ['themeColor', 'backgroundColor']) {
            if (typeof options[KEY] !== 'string' || !COLOR.test(options[KEY])) {
                PwaBuild.fail(`${KEY} must be a #rrggbb color`);
            }
        }
        if (typeof options.check !== 'boolean') {
            PwaBuild.fail('check must be true or false');
        }
        if (options.crossOriginIsolation !== undefined && typeof options.crossOriginIsolation !== 'boolean') {
            PwaBuild.fail('crossOriginIsolation must be true or false when given');
        }
        let site;
        try {
            site = new URL(options.siteUrl);
        } catch {
            PwaBuild.fail(`siteUrl must be an absolute URL: ${options.siteUrl}`);
        }
        if (site.protocol !== 'https:' || !site.pathname.endsWith('/') || site.search || site.hash) {
            PwaBuild.fail('siteUrl must be the https URL of the published out folder, ending with "/"');
        }
        return options;
    }

    // 모든 경로는 현재 작업 폴더(게임 루트) 기준입니다. out 밖의 파일은 게임 origin에서 서비스되지 않습니다.
    static inside(root, path, label) {
        const RELATIVE = relative(root, path);
        if (RELATIVE === '' || RELATIVE.startsWith('..') || isAbsolute(RELATIVE)) {
            PwaBuild.fail(`${label} must be inside out: ${path}`);
        }
        return PwaBuild.posix(RELATIVE);
    }

    static async readSource(cwd, path, label) {
        try {
            return await readFile(resolve(cwd, path), 'utf8');
        } catch (error) {
            PwaBuild.fail(`cannot read ${label} ${path}: ${error.message}`);
        }
    }

    // Playwright Chromium으로 SVG를 PNG로 그립니다. 게임이 chromium을 넘기므로 이 모듈은 의존성을 찾지 않습니다.
    static async rasterize(chromium, sources, jobs) {
        const BROWSER = await chromium.launch();
        try {
            const PAGE = await BROWSER.newPage({ viewport: { width: 64, height: 64 }, deviceScaleFactor: 1 });
            for (const [LABEL, { svg: SVG, aspect: ASPECT }] of Object.entries(sources)) {
                const PROBLEM = await PAGE.evaluate(
                    ({ svg, aspect }) => {
                        const DOCUMENT = new DOMParser().parseFromString(svg, 'image/svg+xml');
                        const ROOT = DOCUMENT.documentElement;
                        if (DOCUMENT.querySelector('parsererror') || ROOT.localName !== 'svg') {
                            return 'is not a valid SVG document';
                        }
                        const BOX = ROOT.viewBox.baseVal;
                        if (!ROOT.hasAttribute('viewBox') || !(BOX.width > 0) || !(BOX.height > 0)) {
                            return 'needs a viewBox with positive width and height';
                        }
                        if (Math.abs(BOX.width / BOX.height - aspect) > 1e-3) {
                            return `viewBox must have aspect ${aspect.toFixed(4)} (got ${BOX.width}x${BOX.height})`;
                        }
                        for (const ELEMENT of DOCUMENT.querySelectorAll('*')) {
                            for (const ATTRIBUTE of ELEMENT.attributes) {
                                if (
                                    ATTRIBUTE.localName === 'href' &&
                                    !ATTRIBUTE.value.startsWith('#') &&
                                    !ATTRIBUTE.value.startsWith('data:')
                                ) {
                                    return `must not reference external files (${ATTRIBUTE.value})`;
                                }
                            }
                        }
                        return null;
                    },
                    { svg: SVG, aspect: ASPECT },
                );
                if (PROBLEM) {
                    PwaBuild.fail(`${LABEL} SVG ${PROBLEM}`);
                }
            }
            const IMAGES_OUT = new Map();
            for (const {
                file: FILE,
                svg: SVG,
                width: WIDTH,
                height: HEIGHT,
                background: BACKGROUND,
                inset: INSET,
            } of jobs) {
                await PAGE.setViewportSize({ width: WIDTH, height: HEIGHT });
                const BOX = { width: WIDTH * INSET, height: HEIGHT * INSET };
                await PAGE.setContent(
                    `<!doctype html><style>html,body{margin:0;width:${WIDTH}px;height:${HEIGHT}px;overflow:hidden;` +
                        `background:${BACKGROUND ?? 'transparent'}}img{position:absolute;display:block;` +
                        `left:${(WIDTH - BOX.width) / 2}px;top:${(HEIGHT - BOX.height) / 2}px;` +
                        `width:${BOX.width}px;height:${BOX.height}px}</style>` +
                        `<img alt="" src="data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}">`,
                );
                const DECODED = await PAGE.evaluate(() =>
                    document.images[0].decode().then(
                        () => null,
                        (error) => String(error),
                    ),
                );
                if (DECODED !== null) {
                    PwaBuild.fail(`cannot draw SVG for ${FILE}: ${DECODED}`);
                }
                IMAGES_OUT.set(
                    FILE,
                    await PAGE.screenshot({
                        type: 'png',
                        omitBackground: BACKGROUND === null,
                        clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
                    }),
                );
            }
            return IMAGES_OUT;
        } finally {
            await BROWSER.close();
        }
    }

    static headBlock(html, tags) {
        const START = html.indexOf(MARKER_START);
        const END = html.indexOf(MARKER_END);
        if (
            START < 0 ||
            END < START ||
            html.indexOf(MARKER_START, START + 1) >= 0 ||
            html.indexOf(MARKER_END, END + 1) >= 0
        ) {
            PwaBuild.fail(`html needs exactly one "${MARKER_START}" followed by one "${MARKER_END}" inside <head>`);
        }
        const HEAD_END = html.search(/<\/head\s*>/i);
        if (HEAD_END < 0 || END > HEAD_END) {
            PwaBuild.fail('the bloom-pwa markers must be inside <head>');
        }
        const BEFORE = html.slice(0, START);
        const AFTER = html.slice(END + MARKER_END.length);
        // 마커 밖에 같은 역할의 태그가 있으면 어느 쪽이 쓰일지 모르므로 지우라고 알립니다.
        const CONFLICTS = (BEFORE + AFTER).match(
            /<link\b[^>]*\brel\s*=\s*["']?(?:manifest|icon|apple-touch-icon)\b[^>]*>|<meta\b[^>]*\b(?:name\s*=\s*["']?(?:theme-color|description|apple-mobile-web-app-title|twitter:[\w:-]+)|property\s*=\s*["']?og:[\w:-]+)\b[^>]*>/gi,
        );
        if (CONFLICTS) {
            PwaBuild.fail(
                `remove these tags outside the bloom-pwa markers (they are generated): ${CONFLICTS.join(' ')}`,
            );
        }
        const EOL = html.includes('\r\n') ? '\r\n' : '\n';
        const INDENT = BEFORE.slice(BEFORE.lastIndexOf('\n') + 1);
        if (INDENT.trim() !== '') {
            PwaBuild.fail(`"${MARKER_START}" must be on its own line`);
        }
        return [BEFORE + MARKER_START, ...tags.map((tag) => INDENT + tag), INDENT + MARKER_END + AFTER].join(EOL);
    }

    /**
     * SVG 원본과 설정에서 PWA 파일을 만듭니다. 경로는 현재 작업 폴더(게임 루트) 기준입니다.
     * @returns {Promise<{ files: string[], changed: string[] }>} out 기준 생성 파일과 바뀐(check면 바뀔) 파일
     */
    static async buildPwa(options) {
        const {
            chromium: CHROMIUM,
            name: NAME,
            shortName: SHORT_NAME,
            description: DESCRIPTION,
            lang: LANG,
            icon: ICON,
            maskableIcon: MASKABLE_ICON,
            share: SHARE,
            themeColor: THEME_COLOR,
            backgroundColor: BACKGROUND_COLOR,
            startUrl: START_URL,
            scope: SCOPE,
            siteUrl: SITE_URL,
            crossOriginIsolation: CROSS_ORIGIN_ISOLATION,
            assetDirectories: ASSET_DIRECTORIES,
            html: HTML,
            out: OUT,
            check: CHECK,
        } = PwaBuild.readOptions(options);
        const CWD = process.cwd();
        const OUT_DIR = resolve(CWD, OUT);
        const HTML_PATH = resolve(CWD, HTML);
        const HTML_FILE = PwaBuild.inside(OUT_DIR, HTML_PATH, 'html');

        // start_url과 scope는 manifest(out 루트) 기준 상대 주소입니다.
        const BASE = new URL('https://pwa.invalid/');
        const START = new URL(START_URL, BASE);
        const SCOPE_URL = new URL(SCOPE, BASE);
        if (START.origin !== BASE.origin || SCOPE_URL.origin !== BASE.origin) {
            PwaBuild.fail('startUrl and scope must be relative to the out folder');
        }
        if (!SCOPE_URL.pathname.endsWith('/') || !START.pathname.startsWith(SCOPE_URL.pathname)) {
            PwaBuild.fail('scope must be a folder ("./") that contains startUrl');
        }

        const SOURCES = {
            icon: { svg: await PwaBuild.readSource(CWD, ICON, 'icon'), aspect: 1 },
            share: {
                svg: await PwaBuild.readSource(CWD, SHARE, 'share'),
                aspect: SHARE_SIZE.width / SHARE_SIZE.height,
            },
        };
        if (MASKABLE_ICON !== undefined) {
            SOURCES.maskableIcon = { svg: await PwaBuild.readSource(CWD, MASKABLE_ICON, 'maskableIcon'), aspect: 1 };
        }
        // maskable과 apple-touch-icon은 불투명한 같은 구성입니다(iOS는 투명 영역을 검게 칠합니다).
        const OPAQUE = SOURCES.maskableIcon
            ? { svg: SOURCES.maskableIcon.svg, inset: 1 }
            : { svg: SOURCES.icon.svg, inset: MASKABLE_SAFE_ZONE };
        const PNG = await PwaBuild.rasterize(CHROMIUM, SOURCES, [
            { file: IMAGES.icon192, svg: SOURCES.icon.svg, width: 192, height: 192, background: null, inset: 1 },
            { file: IMAGES.icon512, svg: SOURCES.icon.svg, width: 512, height: 512, background: null, inset: 1 },
            { file: IMAGES.maskable, ...OPAQUE, width: 512, height: 512, background: BACKGROUND_COLOR },
            { file: IMAGES.apple, ...OPAQUE, width: 180, height: 180, background: BACKGROUND_COLOR },
            { file: IMAGES.share, svg: SOURCES.share.svg, ...SHARE_SIZE, background: null, inset: 1 },
        ]);

        const OUTPUTS = new Map(PNG);
        OUTPUTS.set(
            MANIFEST_FILE,
            Buffer.from(
                JSON.stringify(
                    {
                        id: START_URL,
                        name: NAME,
                        short_name: SHORT_NAME,
                        description: DESCRIPTION,
                        lang: LANG,
                        start_url: START_URL,
                        scope: SCOPE,
                        display: 'standalone',
                        background_color: BACKGROUND_COLOR,
                        theme_color: THEME_COLOR,
                        icons: [
                            { src: IMAGES.icon192, sizes: '192x192', type: 'image/png', purpose: 'any' },
                            { src: IMAGES.icon512, sizes: '512x512', type: 'image/png', purpose: 'any' },
                            { src: IMAGES.maskable, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
                        ],
                    },
                    null,
                    2,
                ) + '\n',
            ),
        );

        const HREF = (file) => PwaBuild.posix(relative(dirname(HTML_PATH), resolve(OUT_DIR, file)));
        const PAGE_URL = new URL(HTML_FILE.replace(/(^|\/)index\.html$/, '$1'), SITE_URL).href;
        const TAGS = [
            `<link rel="manifest" href=${PwaBuild.attribute(HREF(MANIFEST_FILE))} />`,
            `<meta name="theme-color" content=${PwaBuild.attribute(THEME_COLOR)} />`,
            `<meta name="description" content=${PwaBuild.attribute(DESCRIPTION)} />`,
            `<link rel="icon" type="image/png" sizes="192x192" href=${PwaBuild.attribute(HREF(IMAGES.icon192))} />`,
            `<link rel="apple-touch-icon" href=${PwaBuild.attribute(HREF(IMAGES.apple))} />`,
            `<meta name="apple-mobile-web-app-title" content=${PwaBuild.attribute(SHORT_NAME)} />`,
            '<meta property="og:type" content="website" />',
            `<meta property="og:url" content=${PwaBuild.attribute(PAGE_URL)} />`,
            `<meta property="og:title" content=${PwaBuild.attribute(NAME)} />`,
            `<meta property="og:description" content=${PwaBuild.attribute(DESCRIPTION)} />`,
            `<meta property="og:image" content=${PwaBuild.attribute(new URL(IMAGES.share, SITE_URL).href)} />`,
            `<meta property="og:image:width" content="${SHARE_SIZE.width}" />`,
            `<meta property="og:image:height" content="${SHARE_SIZE.height}" />`,
            '<meta name="twitter:card" content="summary_large_image" />',
        ];
        const WITH_METADATA = PwaBuild.headBlock(await PwaBuild.readSource(CWD, HTML, 'html'), TAGS);
        const WITH_RELEASE = await releaseHtml(WITH_METADATA, {
            htmlPath: HTML_PATH,
            outDir: OUT_DIR,
            assetDirectories: ASSET_DIRECTORIES,
        });
        OUTPUTS.set(HTML_FILE, Buffer.from(WITH_RELEASE, 'utf8'));

        const CONFIG = {
            gamekit: `^${GAMEKIT_URL.source}$`,
            ...(CROSS_ORIGIN_ISOLATION
                ? { isolation: { pathname: new URL(SCOPE, SITE_URL).pathname, capability: ISOLATION_CAPABILITY } }
                : {}),
        };
        OUTPUTS.set(
            WORKER_FILE,
            Buffer.from(
                '// bloom-gamekit pwa가 생성한 파일입니다. 직접 고치지 말고 생성 스크립트를 다시 실행하세요.\n' +
                    `(${serviceWorker.toString()})(${JSON.stringify(CONFIG, null, 4)});\n`,
            ),
        );

        const CHANGED = [];
        for (const [FILE, BYTES] of OUTPUTS) {
            let current = null;
            try {
                current = await readFile(resolve(OUT_DIR, FILE));
            } catch (error) {
                if (error.code !== 'ENOENT') {
                    throw error;
                }
            }
            if (current === null || !PwaBuild.canonical(FILE, current).equals(PwaBuild.canonical(FILE, BYTES))) {
                CHANGED.push(FILE);
            }
        }
        CHANGED.sort();
        if (CHECK) {
            if (CHANGED.length > 0) {
                PwaBuild.fail(
                    `generated PWA files are out of date; run the generator without check: ${CHANGED.join(', ')}`,
                );
            }
        } else {
            for (const FILE of CHANGED) {
                const TARGET = resolve(OUT_DIR, FILE);
                await mkdir(dirname(TARGET), { recursive: true });
                await writeFile(TARGET, OUTPUTS.get(FILE));
            }
        }
        return { files: [...OUTPUTS.keys()].sort(), changed: CHANGED };
    }
}
const BUILD_PWA = PwaBuild.buildPwa;
export { BUILD_PWA as buildPwa };
export { buildPwaSimulationAssets } from './simulation-assets.js';
// 게임 저장소에서 로컬로 실행하는 PWA 생성기입니다(Node ESM, `dist/pwa-build.mjs`).
// SVG 원본과 설정 하나에서 manifest·아이콘·공유 이미지·sw.js·<head> 태그를 만들고, 게임은 결과를 커밋합니다.
// sw.js는 게임 파일 목록·내용과 무관한 고정 코드이므로 배포마다 다시 생성할 필요가 없습니다.
// 같은 입력·같은 Playwright Chromium이면 같은 bytes를 씁니다. check 모드는 아무것도 쓰지 않고 차이가 있으면 던집니다.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { ISOLATION_CAPABILITY } from './isolation.js';
import { releaseHtml } from './release-assets.js';

export { buildPwaRelease } from './release-assets.js';

const MARKER_START = '<!-- bloom-pwa:start -->';
const MARKER_END = '<!-- bloom-pwa:end -->';
const COLOR = /^#[0-9a-f]{6}$/i;
const SHARE_SIZE = Object.freeze({ width: 1200, height: 630 });
// 원본 아이콘을 maskable 안전 영역(지름 80%) 안에 넣습니다. maskableIcon을 주면 그 SVG를 꽉 채워 씁니다.
const MASKABLE_SAFE_ZONE = 0.8;
const MANIFEST_FILE = 'manifest.webmanifest';
const WORKER_FILE = 'sw.js';
// 생성 이미지 경로(out 기준).
const IMAGES = Object.freeze({
    icon192: 'pwa/icon-192.png',
    icon512: 'pwa/icon-512.png',
    maskable: 'pwa/maskable-512.png',
    apple: 'pwa/apple-touch-icon.png',
    share: 'pwa/share.png',
});
// 버전 태그(또는 과거 커밋 해시)에 고정된 gamekit 배포물은 바뀌지 않으므로 cache-first가 안전합니다.
const GAMEKIT_URL =
    /https:\/\/cdn\.jsdelivr\.net\/gh\/byh-playground\/bloom-gamekit@(?:\d+\.\d+\.\d+|[0-9a-f]{40})\/[A-Za-z0-9._/-]+/;
const TEXT_FILE = /\.(?:html?|m?js|css|json|webmanifest|svg|txt)$/i;
const OPTION_KEYS = new Set([
    'chromium',
    'name',
    'shortName',
    'description',
    'lang',
    'icon',
    'maskableIcon',
    'share',
    'themeColor',
    'backgroundColor',
    'startUrl',
    'scope',
    'siteUrl',
    'crossOriginIsolation',
    'assetDirectories',
    'html',
    'out',
    'check',
]);

// sw.js 본문입니다. 함수 소스를 그대로 sw.js에 써서 설정(config)과 함께 실행합니다.
// 페이지를 읽을 때마다 서버에 다시 확인하고, 캐시는 오프라인일 때만 씁니다. 설치 때 아무것도 받지 않습니다.
// localStorage·IndexedDB는 다루지 않습니다. 저장은 게임과 save 모듈이 소유합니다.
function serviceWorker(config) {
    const SCOPE = new URL(self.registration.scope);
    const INDEX = new URL('index.html', SCOPE).pathname;
    const ISOLATION = config.isolation?.pathname === SCOPE.pathname ? config.isolation : null;
    const PREFIX = `bloom-pwa:${SCOPE.pathname}:`;
    const RUNTIME = PREFIX + 'runtime';
    const GAMEKIT_CACHE = PREFIX + 'gamekit';
    const GAMEKIT = new RegExp(config.gamekit);
    self.addEventListener('install', () => {
        // 새 sw.js는 기다리지 않고 바로 이어받습니다. 받을 파일 목록(precache)은 없습니다.
        self.skipWaiting();
    });
    self.addEventListener('activate', (event) => {
        event.waitUntil(
            Promise.all([
                self.clients.claim(),
                caches
                    .keys()
                    .then((keys) =>
                        Promise.all(
                            keys
                                .filter((key) => key.startsWith(PREFIX) && key !== RUNTIME && key !== GAMEKIT_CACHE)
                                .map((key) => caches.delete(key)),
                        ),
                    ),
            ]),
        );
    });
    function isolationEntry(address) {
        return (
            ISOLATION &&
            address.origin === SCOPE.origin &&
            (address.pathname === SCOPE.pathname || address.pathname === INDEX)
        );
    }
    if (ISOLATION) {
        self.addEventListener('message', (event) => {
            const PORT = event.ports[0];
            const SOURCE = event.source;
            if (
                event.data === ISOLATION.capability &&
                PORT &&
                SOURCE?.type === 'window' &&
                SOURCE.frameType !== 'nested' &&
                isolationEntry(new URL(SOURCE.url))
            ) {
                PORT.postMessage({ capability: ISOLATION.capability, scope: SCOPE.href });
            }
        });
    }
    async function offline(request, error) {
        const STORE = await caches.open(RUNTIME);
        const NAVIGATE = request.mode === 'navigate';
        let response = await STORE.match(request, { ignoreSearch: NAVIGATE });
        const ADDRESS = new URL(request.url);
        if (!response && NAVIGATE && ADDRESS.pathname.endsWith('/')) {
            response = await STORE.match(new URL('index.html', ADDRESS).href);
        }
        if (!response) {
            throw error;
        }
        return response;
    }
    async function sameOrigin(event) {
        const REQUEST = event.request;
        let response;
        try {
            // GitHub Pages의 max-age=600 동안 HTTP cache의 이전 파일이 섞이지 않도록 매번 서버에 확인합니다.
            response = await fetch(REQUEST, { cache: 'no-cache' });
        } catch (error) {
            return offline(REQUEST, error);
        }
        // 206(Range)·redirect·오류 응답은 오프라인 사본으로 두지 않습니다.
        if (response.status === 200) {
            const COPY = response.clone();
            event.waitUntil(caches.open(RUNTIME).then((store) => store.put(REQUEST, COPY)));
        }
        return response;
    }
    async function gamekit(request) {
        const STORE = await caches.open(GAMEKIT_CACHE);
        const CACHED = await STORE.match(request);
        if (CACHED) {
            return CACHED;
        }
        const RESPONSE = await fetch(request);
        if (RESPONSE.ok) {
            await STORE.put(request, RESPONSE.clone());
        }
        return RESPONSE;
    }
    function isolateResponse(response, topLevel) {
        if (response.status !== 200 || response.redirected) {
            return response;
        }
        const HEADERS = new Headers(response.headers);
        HEADERS.set('Cross-Origin-Embedder-Policy', 'require-corp');
        if (topLevel) {
            HEADERS.set('Cross-Origin-Opener-Policy', 'same-origin');
        }
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: HEADERS,
        });
    }
    async function isolateEntryWorker(event, response) {
        // A worker entry needs its own COEP on headerless hosts. Only decorate
        // dedicated workers created by this game's top-level entry, not other
        // controlled paths (e.g. an archived release) or cross-origin assets.
        const CLIENT = event.clientId && (await self.clients.get(event.clientId));
        if (CLIENT?.type !== 'window' || CLIENT.frameType === 'nested' || !isolationEntry(new URL(CLIENT.url))) {
            return response;
        }
        return isolateResponse(response, false);
    }
    self.addEventListener('fetch', (event) => {
        const REQUEST = event.request;
        if (REQUEST.method !== 'GET') {
            return;
        }
        const ADDRESS = new URL(REQUEST.url);
        if (ADDRESS.origin === SCOPE.origin) {
            const RESULT = sameOrigin(event);
            const TOP_LEVEL = REQUEST.destination === 'document';
            const ISOLATED_NAVIGATION =
                REQUEST.mode === 'navigate' &&
                (TOP_LEVEL || REQUEST.destination === 'iframe') &&
                isolationEntry(ADDRESS);
            if (ISOLATED_NAVIGATION) {
                event.respondWith(RESULT.then((response) => isolateResponse(response, TOP_LEVEL)));
            } else if (ISOLATION && REQUEST.destination === 'worker' && ADDRESS.pathname.startsWith(SCOPE.pathname)) {
                event.respondWith(RESULT.then((response) => isolateEntryWorker(event, response)));
            } else {
                event.respondWith(RESULT);
            }
        } else if (GAMEKIT.test(REQUEST.url)) {
            event.respondWith(gamekit(REQUEST));
        }
        // 그 밖의 cross-origin 요청(relay·광고 등)은 손대지 않고 네트워크로 보냅니다.
    });
}
