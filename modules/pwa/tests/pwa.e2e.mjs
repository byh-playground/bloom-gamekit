import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { format as PRETTIER } from 'prettier';

// 샘플 게임 폴더를 만들어 배포물(dist/pwa-build.mjs·dist/pwa.js)로 PWA를 생성하고, 실제 Chromium에서
// 첫 방문(설치 때 받는 파일 없음) → 파일 배포 후 새로고침 한 번에 새 버전 → 오프라인 새로고침에 마지막 버전을 확인한다.
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const {
    buildPwa: BUILD_PWA,
    buildPwaRelease: BUILD_RELEASE,
    buildPwaSimulationAssets: BUILD_SIMULATION,
} = await import(new URL('dist/pwa-build.mjs', `file:///${ROOT.replace(/\\/g, '/')}`));
const SITE = await mkdtemp(resolve(tmpdir(), 'bloom-pwa-'));
const GAMEKIT = `https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit@${'a'.repeat(40)}/probe.js`;
const ICON = (color) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="6" y="6" width="88" height="88" rx="22" fill="${color}"/><circle cx="50" cy="50" r="26" fill="#ffd166"/></svg>\n`;
const SHARE =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#16303a"/><circle cx="300" cy="315" r="180" fill="#ffd166"/><rect x="560" y="220" width="520" height="190" rx="40" fill="#ef476f"/></svg>\n';
const HTML = [
    '<!doctype html>',
    '<html lang="ko">',
    '    <head>',
    '        <meta charset="utf-8">',
    '        <meta name="viewport" content="width=device-width, initial-scale=1">',
    '        <title>PWA sample</title>',
    '        <!-- bloom-pwa:start -->',
    '        <!-- bloom-pwa:end -->',
    '    </head>',
    '    <body>',
    '        <p id="version">loading</p>',
    '        <script type="module" src="src/main.js"></script>',
    '    </body>',
    '</html>',
    '',
].join('\n');
const MAIN = `import { preparePwaIsolationReload, registerPwa } from './pwa.js';
import { VERSION } from './version.js';
window.__probe = () => import(${JSON.stringify(GAMEKIT)}).then((module) => module.PROBE);
window.__events = [];
window.__pwa = registerPwa({
    serviceWorker: './sw.js',
    onError: (error) => window.__events.push('error:' + error.message),
});
window.__prepareIsolation = async (timeoutMs) => {
    window.__reloadForIsolation = await preparePwaIsolationReload({ timeoutMs });
    return typeof window.__reloadForIsolation === 'function';
};
document.querySelector('#version').textContent = VERSION;
`;
const OPTIONS = (check) => ({
    chromium: process.env.PWA_CHROMIUM_PATH
        ? { launch: () => chromium.launch({ executablePath: process.env.PWA_CHROMIUM_PATH }) }
        : chromium,
    name: 'PWA Sample',
    shortName: '샘플',
    description: '오프라인으로 시작하는 샘플 게임 & "따옴표"',
    lang: 'ko',
    icon: 'assets/icon.svg',
    share: 'assets/share.svg',
    themeColor: '#16303a',
    backgroundColor: '#16303a',
    startUrl: './',
    scope: './',
    siteUrl: 'https://example.test/sample/',
    html: 'index.html',
    out: '.',
    check,
});
const REJECTS = async (promise, pattern) => {
    let error = null;
    try {
        await promise;
    } catch (caught) {
        error = caught;
    }
    assert.ok(error, `expected rejection matching ${pattern}`);
    assert.match(error.message, pattern);
    return error.message;
};
const PNG_SIZE = (bytes) => {
    assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG');
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
};
// GitHub Pages처럼 max-age=600과 ETag를 보낸다. worker가 HTTP cache의 이전 파일을 쓰면 새 버전이 늦게 보인다.
const SERVED = [];
let cutReleaseModules = false;
const SERVER = createServer(async (request, response) => {
    const PATH = decodeURIComponent(new URL(request.url, 'http://local').pathname);
    SERVED.push(PATH);
    if (cutReleaseModules && PATH.startsWith('/release/src/')) {
        request.socket.destroy();
        return;
    }
    try {
        const BYTES = await readFile(
            resolve(SITE, '.' + (PATH.endsWith('/') ? PATH + 'index.html' : PATH)),
        );
        const ETAG = `"${createHash('sha256').update(BYTES).digest('hex').slice(0, 16)}"`;
        const HEADERS = { 'cache-control': 'max-age=600', etag: ETAG };
        if (request.headers['if-none-match'] === ETAG) {
            response.writeHead(304, HEADERS).end();
            return;
        }
        response.writeHead(200, {
            ...HEADERS,
            'content-type': TYPES[extname(PATH)] ?? 'text/html',
        });
        response.end(BYTES);
    } catch {
        response.writeHead(404).end();
    }
});
const REPORT = {};

// Playwright's page.waitForFunction treats the Promise of an async predicate as
// truthy before it resolves. Await the observed CacheStorage result in Node.
async function waitForCache(page, readCache, label) {
    const DEADLINE = Date.now() + 10000;
    while (Date.now() < DEADLINE) {
        if (await page.evaluate(readCache)) {
            return;
        }
        await delay(50);
    }
    assert.fail('CacheStorage was not populated: ' + label);
}

async function verifyIsolation(browser, origin) {
    const PATH = resolve(SITE, 'sample');
    const ENTRY = origin + '/sample/';
    await mkdir(resolve(PATH, 'stable/v1'), { recursive: true });
    await cp(resolve(SITE, 'src'), resolve(PATH, 'src'), { recursive: true });
    await writeFile(resolve(PATH, 'index.html'), HTML);
    await writeFile(
        resolve(PATH, 'stable/v1/index.html'),
        '<!doctype html><title>Stable fixture</title>',
    );
    await writeFile(
        resolve(PATH, 'src/isolation-worker.js'),
        'postMessage({ isolated: crossOriginIsolated, shared: typeof SharedArrayBuffer });',
    );
    const READ_WORKER = (page) =>
        page.evaluate(
            () =>
                new Promise((resolve, reject) => {
                    const WORKER = new Worker('/sample/src/isolation-worker.js', {
                        type: 'module',
                    });
                    WORKER.onmessage = ({ data }) => {
                        WORKER.terminate();
                        resolve(data);
                    };
                    WORKER.onerror = () =>
                        reject(new Error('Dedicated worker was blocked by embedder policy'));
                }),
        );

    const BASE = { ...OPTIONS(false), html: 'sample/index.html', out: 'sample' };
    await BUILD_PWA(BASE);

    const UPGRADE_CONTEXT = await browser.newContext({ serviceWorkers: 'allow' });
    const UPGRADE_PAGE = await UPGRADE_CONTEXT.newPage();
    await UPGRADE_PAGE.goto(ENTRY);
    await UPGRADE_PAGE.waitForFunction(
        () => navigator.serviceWorker.controller && window.__prepareIsolation,
    );
    assert.equal(await UPGRADE_PAGE.evaluate(() => crossOriginIsolated), false);
    // Start the handshake before the running controller has the opted-in script.
    await UPGRADE_PAGE.evaluate(() => {
        window.__isolationPending = window.__prepareIsolation(12_000);
    });
    const ISOLATION_OPTIONS = { ...BASE, crossOriginIsolation: true };
    assert.deepEqual((await BUILD_PWA(ISOLATION_OPTIONS)).changed, ['sw.js']);
    assert.deepEqual((await BUILD_PWA({ ...ISOLATION_OPTIONS, check: true })).changed, []);
    await UPGRADE_PAGE.evaluate(async () =>
        (await navigator.serviceWorker.getRegistration()).update(),
    );
    assert.equal(await UPGRADE_PAGE.evaluate(() => window.__isolationPending), true);
    const [UPGRADED, RELOAD_RESULTS] = await Promise.all([
        UPGRADE_PAGE.waitForNavigation(),
        UPGRADE_PAGE.evaluate(() => [window.__reloadForIsolation(), window.__reloadForIsolation()]),
    ]);
    assert.deepEqual(RELOAD_RESULTS, [true, false]);
    assert.equal(UPGRADED.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(UPGRADED.headers()['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(await UPGRADE_PAGE.evaluate(() => crossOriginIsolated), true);
    assert.deepEqual(await READ_WORKER(UPGRADE_PAGE), { isolated: true, shared: 'function' });

    const PREVIEW_RESPONSE = UPGRADE_PAGE.waitForResponse(
        (response) => response.url() === `${ENTRY}?preview=1`,
    );
    await UPGRADE_PAGE.evaluate(() => {
        const IFRAME = document.createElement('iframe');
        IFRAME.id = 'title-preview';
        IFRAME.src = '?preview=1';
        document.body.append(IFRAME);
    });
    const PREVIEW = await PREVIEW_RESPONSE;
    assert.equal(PREVIEW.headers()['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(PREVIEW.headers()['cross-origin-opener-policy'], undefined);
    await UPGRADE_PAGE.frameLocator('#title-preview')
        .locator('#version')
        .filter({ hasText: 'two' })
        .waitFor();
    const FRAME = UPGRADE_PAGE.frame({ url: `${ENTRY}?preview=1` });
    assert.equal(await FRAME.evaluate(() => window.__prepareIsolation(100)), false);

    const STABLE = await UPGRADE_PAGE.goto(`${ENTRY}stable/v1/`);
    assert.equal(STABLE.headers()['cross-origin-opener-policy'], undefined);
    assert.equal(STABLE.headers()['cross-origin-embedder-policy'], undefined);
    assert.equal(await UPGRADE_PAGE.evaluate(() => crossOriginIsolated), false);
    const STABLE_WORKER_RESPONSE = UPGRADE_PAGE.waitForResponse(
        (response) => response.url() === ENTRY + 'src/isolation-worker.js',
    );
    assert.deepEqual(await READ_WORKER(UPGRADE_PAGE), { isolated: false, shared: 'undefined' });
    assert.equal(
        (await STABLE_WORKER_RESPONSE).headers()['cross-origin-embedder-policy'],
        undefined,
    );
    await UPGRADE_CONTEXT.close();

    const COLD_CONTEXT = await browser.newContext({ serviceWorkers: 'allow' });
    const COLD_PAGE = await COLD_CONTEXT.newPage();
    const COLD_FIRST = await COLD_PAGE.goto(`${ENTRY}index.html`);
    assert.equal(COLD_FIRST.headers()['cross-origin-opener-policy'], undefined);
    assert.equal(await COLD_PAGE.evaluate(() => crossOriginIsolated), false);
    assert.equal(await COLD_PAGE.evaluate(() => window.__prepareIsolation()), true);
    await Promise.all([
        COLD_PAGE.waitForNavigation(),
        COLD_PAGE.evaluate(() => window.__reloadForIsolation()),
    ]);
    assert.equal(await COLD_PAGE.evaluate(() => crossOriginIsolated), true);
    assert.equal(await COLD_PAGE.evaluate(() => window.__prepareIsolation()), false);
    await waitForCache(
        COLD_PAGE,
        async () => (await caches.match(location.href)) != null,
        'isolated entry document',
    );
    assert.equal(
        await COLD_PAGE.evaluate(async () =>
            (await caches.match(location.href)).headers.get('Cross-Origin-Embedder-Policy'),
        ),
        null,
    );
    assert.deepEqual(await READ_WORKER(COLD_PAGE), { isolated: true, shared: 'function' });
    await waitForCache(
        COLD_PAGE,
        async () => (await caches.match('/sample/src/isolation-worker.js')) != null,
        'isolated dedicated worker',
    );
    await COLD_CONTEXT.setOffline(true);
    const OFFLINE = await COLD_PAGE.reload();
    assert.equal(OFFLINE.headers()['cross-origin-embedder-policy'], 'require-corp');
    assert.equal(await COLD_PAGE.evaluate(() => crossOriginIsolated), true);
    await COLD_PAGE.waitForFunction(
        () => document.querySelector('#version')?.textContent === 'two',
    );
    assert.deepEqual(await READ_WORKER(COLD_PAGE), { isolated: true, shared: 'function' });
    await COLD_CONTEXT.close();
    return {
        isolatedDedicatedWorker: true,
        staleController: true,
        oneReload: true,
        sameEntryIframe: true,
        stable: true,
        offline: true,
    };
}

async function verifySimulationRelease(browser, origin) {
    const PATH = resolve(SITE, 'simulation');
    const HTML_PATH = resolve(PATH, 'index.html');
    const ENTRY = resolve(PATH, 'src/worker-entry.js');
    await mkdir(resolve(PATH, 'src'), { recursive: true });
    await writeFile(HTML_PATH, HTML);
    await writeFile(
        resolve(PATH, 'src/main.js'),
        `import { createSimulationHost, workerUrl, runtimeModuleUrl } from './worker-entry.js';
        const host = await createSimulationHost({ workerUrl, runtimeModuleUrl, frameBytes: 1 });
        host.send({ type: 'sample' });
        function draw() { host.readFrame((bytes) => {
            document.getElementById('version').textContent = host.mode + ':' + bytes[0];
            host.close();
        }); if (document.getElementById('version').textContent === 'loading') requestAnimationFrame(draw); }
        requestAnimationFrame(draw);`,
    );
    const READ_BUNDLE = async (file) => {
        const BYTES = await readFile(resolve(ROOT, 'dist', file));
        return { bytes: BYTES, sha256: createHash('sha256').update(BYTES).digest('hex') };
    };
    const SDK = {
        out: PATH,
        assetDirectory: 'assets/worker',
        entry: 'src/worker-entry.js',
        host: await READ_BUNDLE('simulation-host.js'),
        worker: await READ_BUNDLE('simulation-host-worker.js'),
    };
    const RUNTIME = (value) =>
        Buffer.from(
            `export function createSimulationRuntime(io) {
            return { command() { io.publish((bytes) => { bytes[0] = ${value}; }); }, close() {} };
        }`,
        );
    const RELEASE = { html: HTML_PATH, out: PATH, check: false };
    await REJECTS(
        BUILD_SIMULATION({
            ...SDK,
            host: { ...SDK.host, sha256: '0'.repeat(64) },
            runtime: RUNTIME(4),
        }),
        /hash mismatch/,
    );
    await REJECTS(
        BUILD_SIMULATION({
            ...SDK,
            runtime: Buffer.from("export { fn } from './unversioned.js';"),
        }),
        /simulation runtime must be bundled/,
    );
    const ONE = await BUILD_SIMULATION({ ...SDK, runtime: RUNTIME(4) });
    assert.equal(ONE.changed.length, 4);
    assert.deepEqual(
        (await BUILD_SIMULATION({ ...SDK, runtime: RUNTIME(4), check: true })).changed,
        [],
    );
    await BUILD_RELEASE(RELEASE);
    const BEFORE = await readFile(HTML_PATH, 'utf8');
    const FIRST_RUNTIME = (await readFile(ENTRY, 'utf8')).match(
        /simulation-runtime-[a-f0-9]{64}[.]js/,
    )[0];
    const CONTEXT = await browser.newContext();
    const PAGE = await CONTEXT.newPage();
    await PAGE.goto(origin + '/simulation/');
    await PAGE.locator('#version').filter({ hasText: 'transfer:4' }).waitFor();
    await BUILD_SIMULATION({ ...SDK, runtime: RUNTIME(8) });
    await BUILD_RELEASE(RELEASE);
    const AFTER = await readFile(HTML_PATH, 'utf8');
    assert.notEqual(
        BEFORE.match(/release=[a-f0-9]{24}/)[0],
        AFTER.match(/release=[a-f0-9]{24}/)[0],
    );
    await REJECTS(readFile(resolve(PATH, 'assets/worker', FIRST_RUNTIME)), /ENOENT/);
    await PAGE.reload();
    await PAGE.locator('#version').filter({ hasText: 'transfer:8' }).waitFor();
    await CONTEXT.close();
    const SECOND_RUNTIME = (await readFile(ENTRY, 'utf8')).match(
        /simulation-runtime-[a-f0-9]{64}[.]js/,
    )[0];
    await writeFile(resolve(PATH, 'assets/worker', SECOND_RUNTIME), RUNTIME(4));
    await REJECTS(BUILD_RELEASE(RELEASE), /simulation bundle does not match its content-hash URL/);
    return { workerOnlyChange: true, actualWorkerLoad: true, tamperRejected: true };
}

async function verifyReleaseUpdate(browser, origin) {
    const PREFIX = 'release/';
    const DIRECTORY = resolve(SITE, PREFIX, 'src');
    const ENTRY = origin + '/' + PREFIX;
    const HTML_PATH = PREFIX + 'index.html';
    const LEGACY_HTML = HTML.replace(
        '<p id="version">loading</p>',
        '<p id="version">loading</p><p id="old-only"></p>',
    );
    const CURRENT_HTML = HTML.replace(
        '<title>PWA sample</title>',
        '<title>PWA sample</title><link rel="stylesheet" href="./src/app.css">',
    ).replace(
        '<script type="module" src="src/main.js"></script>',
        '<script type="importmap">{"imports":{"version":"./src/version.js"},"scopes":{"./src/main.js":{"version":"./src/scoped.js"}}}</script>' +
            '<script type="module" src="./src/main.js"></script>',
    );
    await mkdir(resolve(DIRECTORY, 'nested'), { recursive: true });
    await cp(resolve(SITE, 'src/pwa.js'), resolve(DIRECTORY, 'pwa.js'));
    await writeFile(resolve(SITE, HTML_PATH), LEGACY_HTML);
    await writeFile(
        resolve(DIRECTORY, 'main.js'),
        MAIN + "document.querySelector('#old-only').textContent = 'legacy';",
    );
    await writeFile(resolve(DIRECTORY, 'version.js'), "export const VERSION = 'one';");
    const BASE = { ...OPTIONS(false), html: HTML_PATH, out: PREFIX };
    await BUILD_PWA(BASE);
    // Mimic a worker already controlling an installation from before URL generation.
    const GENERATED = await readFile(resolve(SITE, HTML_PATH), 'utf8');
    const META = GENERATED.slice(
        GENERATED.indexOf('<!-- bloom-pwa:start -->'),
        GENERATED.indexOf('<!-- bloom-pwa:end -->'),
    );
    const LEGACY_WITH_META = LEGACY_HTML.replace('<!-- bloom-pwa:start -->\n        ', () => META);
    await writeFile(resolve(SITE, HTML_PATH), LEGACY_WITH_META);
    const CONTEXT = await browser.newContext({ serviceWorkers: 'allow' });
    try {
        const PAGE = await CONTEXT.newPage();
        await PAGE.goto(ENTRY);
        await PAGE.waitForFunction(() => navigator.serviceWorker.controller && window.__pwa);
        await PAGE.reload();
        await waitForCache(
            PAGE,
            async () => !!(await caches.match(location.href + 'src/main.js')),
            'legacy script before release',
        );
        await writeFile(resolve(SITE, HTML_PATH), CURRENT_HTML);
        await writeFile(
            resolve(DIRECTORY, 'main.js'),
            "import { VERSION } from 'version';\n" +
                "import { TAIL } from './nested/tail.js';\n" +
                "document.querySelector('#version').textContent = VERSION + TAIL;",
        );
        await writeFile(resolve(DIRECTORY, 'version.js'), "export const VERSION = 'wrong';");
        await writeFile(resolve(DIRECTORY, 'scoped.js'), "export const VERSION = 'two';");
        await writeFile(resolve(DIRECTORY, 'nested/tail.js'), "export const TAIL = '!';");
        await writeFile(resolve(DIRECTORY, 'app.css'), '#version { color: rgb(1, 2, 3); }');
        const RELEASE = { html: HTML_PATH, out: PREFIX, check: false };
        assert.deepEqual((await BUILD_PWA(BASE)).changed, ['index.html']);
        assert.deepEqual((await BUILD_RELEASE({ ...RELEASE, check: true })).changed, []);
        assert.deepEqual(
            await readFile(resolve(SITE, PREFIX, 'sw.js'), 'utf8'),
            await readFile(resolve(SITE, 'sw.js'), 'utf8'),
            'versioned assets use the already active worker unchanged',
        );
        const CACHE_COLD = PAGE.waitForEvent('requestfailed', {
            predicate: (request) => /\/src\/main\.js\?release=/.test(request.url()),
        });
        cutReleaseModules = true;
        await PAGE.reload();
        await CACHE_COLD;
        assert.equal(
            await PAGE.textContent('#version'),
            'loading',
            'old full-URL cache is not substituted',
        );
        cutReleaseModules = false;
        await PAGE.reload();
        await PAGE.waitForFunction(() => document.querySelector('#version').textContent === 'two!');
        assert.equal(
            await PAGE.locator('#version').evaluate((element) => getComputedStyle(element).color),
            'rgb(1, 2, 3)',
        );
        await waitForCache(
            PAGE,
            async () => {
                const ENTRY = document.querySelector('script[type=module]');
                return ENTRY.src && Boolean(await caches.match(ENTRY.src));
            },
            'new release script before going offline',
        );
        await CONTEXT.setOffline(true);
        await PAGE.reload();
        await PAGE.waitForFunction(() => document.querySelector('#version').textContent === 'two!');
        return { coldUpdate: true, retry: true, warmOffline: true };
    } finally {
        cutReleaseModules = false;
        await CONTEXT.close();
    }
}

async function verifyStaticEntries(browser, origin) {
    const PREFIX = 'static/';
    const DIRECTORY = resolve(SITE, PREFIX);
    const HTML_PATH = PREFIX + 'index.html';
    const CONFIG = { html: HTML_PATH, out: PREFIX, check: false };
    const ENTRY = '<script type="module">import "./leaf.js";</script>';
    await mkdir(DIRECTORY, { recursive: true });
    await writeFile(resolve(SITE, HTML_PATH), '<!doctype html>' + ENTRY);
    const MISSING = await REJECTS(BUILD_RELEASE(CONFIG), /cannot load .*leaf\.js/);
    assert.match(MISSING, /leaf\.js/);
    assert.equal(await readFile(resolve(SITE, HTML_PATH), 'utf8'), '<!doctype html>' + ENTRY);
    await writeFile(resolve(DIRECTORY, 'leaf.js'), "window.stage = 'inline';");
    await BUILD_RELEASE(CONFIG);
    const INLINE_HTML = await readFile(resolve(SITE, HTML_PATH), 'utf8');
    assert.ok(INLINE_HTML.indexOf('type="importmap"') < INLINE_HTML.indexOf('type="module"'));
    const PAGE = await browser.newPage();
    await PAGE.goto(origin + '/' + PREFIX);
    assert.equal(await PAGE.evaluate(() => window.stage), 'inline');

    const CONTENT = "window.stage = 'bundle';";
    const HASH = createHash('sha256').update(CONTENT).digest('hex').slice(0, 12);
    await writeFile(resolve(DIRECTORY, 'app-' + HASH + '.js'), CONTENT);
    await writeFile(
        resolve(SITE, HTML_PATH),
        '<!doctype html><script type="module" src="./app-' + HASH + '.js"></script>',
    );
    await BUILD_RELEASE(CONFIG);
    const BUNDLE = await readFile(resolve(SITE, HTML_PATH), 'utf8');
    assert.ok(BUNDLE.includes('src="./app-' + HASH + '.js" integrity='));
    assert.ok(!BUNDLE.includes('?release='));
    await PAGE.reload();
    assert.equal(await PAGE.evaluate(() => window.stage), 'bundle');
    await writeFile(
        resolve(SITE, HTML_PATH),
        '<!doctype html><link rel="stylesheet" href="./nested.css">',
    );
    await writeFile(resolve(DIRECTORY, 'nested.css'), '@import "./other.css";');
    await REJECTS(BUILD_RELEASE(CONFIG), /CSS @import is unsupported/);
    await writeFile(
        resolve(SITE, HTML_PATH),
        '<!doctype html><script type="importmap">{"imports":{"pkg/":"./"}}</script>' +
            '<script type="module">import "pkg/leaf.js";</script>',
    );
    await REJECTS(BUILD_RELEASE(CONFIG), /mutable local import-map prefix/);
    await writeFile(
        resolve(SITE, HTML_PATH),
        '<!doctype html><script>import("./leaf.js");</script>',
    );
    await REJECTS(
        BUILD_RELEASE(CONFIG),
        /local dynamic imports in classic scripts require a module entry/,
    );
    await writeFile(
        resolve(SITE, HTML_PATH),
        '<!doctype html><script src="./classic.js"></script>',
    );
    await writeFile(resolve(DIRECTORY, 'classic.js'), 'import("./leaf.js");');
    await REJECTS(
        BUILD_RELEASE(CONFIG),
        /local dynamic imports in classic scripts require a module entry/,
    );
    await PAGE.close();
    return { inlineWithoutMap: true, verifiedBundle: true, missingDependencyRejected: true };
}

let browser;
try {
    await mkdir(resolve(SITE, 'assets'), { recursive: true });
    await mkdir(resolve(SITE, 'src'), { recursive: true });
    await writeFile(resolve(SITE, 'index.html'), HTML);
    await writeFile(resolve(SITE, 'assets/icon.svg'), ICON('#118ab2'));
    await writeFile(resolve(SITE, 'assets/share.svg'), SHARE);
    await writeFile(resolve(SITE, 'src/main.js'), MAIN);
    await writeFile(resolve(SITE, 'src/version.js'), "export const VERSION = 'one';\n");
    await cp(resolve(ROOT, 'dist/pwa.js'), resolve(SITE, 'src/pwa.js'));
    process.chdir(SITE);

    // 1. 생성: manifest·아이콘·공유 이미지·sw.js·<head> 태그.
    const FIRST = await BUILD_PWA(OPTIONS(false));
    assert.deepEqual(FIRST.changed, FIRST.files);
    assert.deepEqual(FIRST.files, [
        'index.html',
        'manifest.webmanifest',
        'pwa/apple-touch-icon.png',
        'pwa/icon-192.png',
        'pwa/icon-512.png',
        'pwa/maskable-512.png',
        'pwa/share.png',
        'sw.js',
    ]);
    const MANIFEST = JSON.parse(await readFile(resolve(SITE, 'manifest.webmanifest'), 'utf8'));
    assert.equal(MANIFEST.name, 'PWA Sample');
    assert.equal(MANIFEST.short_name, '샘플');
    assert.equal(MANIFEST.start_url, './');
    assert.equal(MANIFEST.scope, './');
    assert.equal(MANIFEST.display, 'standalone');
    assert.equal(MANIFEST.theme_color, '#16303a');
    assert.deepEqual(
        MANIFEST.icons.map(({ sizes, purpose }) => `${sizes}:${purpose}`),
        ['192x192:any', '512x512:any', '512x512:maskable'],
    );
    REPORT.png = {};
    for (const [FILE, SIZE] of [
        ['pwa/icon-192.png', [192, 192]],
        ['pwa/icon-512.png', [512, 512]],
        ['pwa/maskable-512.png', [512, 512]],
        ['pwa/apple-touch-icon.png', [180, 180]],
        ['pwa/share.png', [1200, 630]],
    ]) {
        const BYTES = await readFile(resolve(SITE, FILE));
        assert.deepEqual(PNG_SIZE(BYTES), SIZE, FILE);
        REPORT.png[FILE] = BYTES.length;
        if (process.env.PWA_CAPTURE_DIR) {
            await mkdir(process.env.PWA_CAPTURE_DIR, { recursive: true });
            await writeFile(resolve(process.env.PWA_CAPTURE_DIR, FILE.split('/').at(-1)), BYTES);
        }
    }
    const PAGE_HTML = await readFile(resolve(SITE, 'index.html'), 'utf8');
    for (const TAG of [
        '        <link rel="manifest" href="manifest.webmanifest" />',
        '        <link rel="apple-touch-icon" href="pwa/apple-touch-icon.png" />',
        '        <meta property="og:image" content="https://example.test/sample/pwa/share.png" />',
        '        <meta property="og:url" content="https://example.test/sample/" />',
        `        <meta name="description" content='오프라인으로 시작하는 샘플 게임 &amp; "따옴표"' />`,
    ]) {
        assert.ok(PAGE_HTML.includes(TAG + '\n'), TAG);
    }
    const WORKER = await readFile(resolve(SITE, 'sw.js'), 'utf8');
    assert.ok(!WORKER.includes('localStorage') && !WORKER.includes('indexedDB'));

    // 2. 같은 입력은 같은 bytes: 다시 실행해도 바뀌는 파일이 없고 check가 통과한다.
    const SNAPSHOT = new Map();
    for (const FILE of FIRST.files) {
        SNAPSHOT.set(FILE, await readFile(resolve(SITE, FILE)));
    }
    assert.deepEqual((await BUILD_PWA(OPTIONS(false))).changed, []);
    for (const FILE of FIRST.files) {
        assert.ok(SNAPSHOT.get(FILE).equals(await readFile(resolve(SITE, FILE))), FILE);
    }
    assert.deepEqual((await BUILD_PWA(OPTIONS(true))).changed, []);

    // 2-1. 게임의 Prettier가 head를 다시 써도(`/>`·printWidth 줄바꿈) check가 통과하고 생성기가 덮어쓰지 않는다.
    const BLOCK = (html) =>
        html.slice(
            html.indexOf('<!-- bloom-pwa:start -->'),
            html.indexOf('<!-- bloom-pwa:end -->'),
        );
    assert.equal(
        BLOCK(await PRETTIER(PAGE_HTML, { parser: 'html', printWidth: 200, tabWidth: 4 })),
        BLOCK(PAGE_HTML),
        'prettier leaves short generated tags unchanged',
    );
    const FORMATTED = await PRETTIER(PAGE_HTML, { parser: 'html', printWidth: 60, tabWidth: 4 });
    assert.ok(FORMATTED.includes('\n            content="'), 'prettier wraps long tags');
    await writeFile(resolve(SITE, 'index.html'), FORMATTED);
    assert.deepEqual((await BUILD_PWA(OPTIONS(true))).changed, []);
    assert.deepEqual((await BUILD_PWA(OPTIONS(false))).changed, []);
    assert.equal(await readFile(resolve(SITE, 'index.html'), 'utf8'), FORMATTED);
    await writeFile(resolve(SITE, 'index.html'), FORMATTED.replace('og:title', 'og:titl'));
    await REJECTS(BUILD_PWA(OPTIONS(true)), /out of date.*index\.html/);
    await writeFile(resolve(SITE, 'index.html'), PAGE_HTML);

    // 3. 원본이 바뀌면 check는 쓰지 않고 던진다. 잘못된 설정도 기본값 없이 던진다.
    await writeFile(resolve(SITE, 'assets/icon.svg'), ICON('#ef476f'));
    REPORT.staleCheck = await REJECTS(BUILD_PWA(OPTIONS(true)), /out of date.*pwa\/icon-192\.png/);
    assert.ok(
        SNAPSHOT.get('pwa/icon-192.png').equals(await readFile(resolve(SITE, 'pwa/icon-192.png'))),
    );
    await writeFile(resolve(SITE, 'assets/icon.svg'), ICON('#118ab2'));
    assert.deepEqual((await BUILD_PWA(OPTIONS(true))).changed, []);
    const MISSING = { ...OPTIONS(true), themeColor: undefined };
    await REJECTS(BUILD_PWA(MISSING), /themeColor must be a #rrggbb color/);
    await REJECTS(
        BUILD_PWA({ ...OPTIONS(true), precache: ['index.html'] }),
        /unknown option "precache"/,
    );
    await REJECTS(
        BUILD_PWA({ ...OPTIONS(true), share: 'assets/icon.svg' }),
        /share SVG viewBox must have aspect/,
    );

    // 4. 실제 Chromium 첫 방문: worker가 페이지를 제어하고, 설치 때 받는 파일(precache)이 없다.
    await new Promise((done) => SERVER.listen(0, '127.0.0.1', done));
    const ORIGIN = `http://127.0.0.1:${SERVER.address().port}`;
    browser = await chromium.launch({ executablePath: process.env.PWA_CHROMIUM_PATH });
    // Playwright는 route가 있는 동안 HTTP cache를 끈다. 배포·새로고침 단계는 route 없이 실제 HTTP cache로 확인한다.
    const CONTEXT = await browser.newContext({ serviceWorkers: 'allow' });
    const PAGE = await CONTEXT.newPage();
    // 이전 precache 캐시(이 scope)와 다른 게임(다른 scope)의 캐시를 미리 만든다.
    await PAGE.goto(ORIGIN + '/assets/share.svg');
    await PAGE.evaluate(() =>
        Promise.all(
            ['bloom-pwa:/:0123456789abcdef', 'bloom-pwa:/other/:runtime'].map((name) =>
                caches.open(name),
            ),
        ),
    );
    SERVED.length = 0;
    await PAGE.goto(ORIGIN + '/');
    await PAGE.waitForFunction(() => document.querySelector('#version').textContent === 'one');
    await PAGE.evaluate(
        () =>
            new Promise((done) => {
                if (navigator.serviceWorker.controller) {
                    done();
                } else {
                    navigator.serviceWorker.addEventListener('controllerchange', done, {
                        once: true,
                    });
                }
            }),
    );
    REPORT.firstVisit = await PAGE.evaluate(async () => ({
        controlled: !!navigator.serviceWorker.controller,
        caches: (await caches.keys()).sort(),
        events: [...window.__events],
    }));
    REPORT.firstVisit.served = SERVED.filter((path) => path.startsWith('/src/') || path === '/');
    assert.equal(REPORT.firstVisit.controlled, true);
    assert.deepEqual(REPORT.firstVisit.events, []);
    // 설치가 파일을 받았다면 같은 파일을 두 번 요청한다. 첫 방문의 게임 파일은 각각 한 번만 요청된다.
    assert.deepEqual(
        [...REPORT.firstVisit.served].sort(),
        ['/', '/src/main.js', '/src/pwa.js', '/src/version.js'],
        'install downloads nothing',
    );
    assert.ok(
        !REPORT.firstVisit.caches.includes('bloom-pwa:/:0123456789abcdef'),
        'old precache cache is deleted',
    );
    assert.ok(
        REPORT.firstVisit.caches.includes('bloom-pwa:/other/:runtime'),
        'other scope cache is kept',
    );
    assert.ok(
        !REPORT.firstVisit.caches.some((name) => /^bloom-pwa:\/:[0-9a-f]{16}$/.test(name)),
        'no precache',
    );
    assert.equal(
        await PAGE.evaluate(
            async () => (await navigator.serviceWorker.getRegistration()).updateViaCache,
        ),
        'none',
    );

    // 5. 배포가 파일을 바꾸면 새로고침 한 번에 새 버전이 열린다. sw.js는 다시 생성할 필요가 없다.
    await writeFile(resolve(SITE, 'src/version.js'), "export const VERSION = 'two';\n");
    await REJECTS(BUILD_PWA(OPTIONS(true)), /out of date.*index\.html/);
    assert.deepEqual(
        (await BUILD_PWA(OPTIONS(false))).changed,
        ['index.html'],
        'only HTML version URLs change',
    );
    await PAGE.reload();
    await PAGE.waitForFunction(() => document.querySelector('#version').textContent !== 'loading');
    REPORT.afterDeploy = await PAGE.textContent('#version');
    assert.equal(
        REPORT.afterDeploy,
        'two',
        'one reload serves the deployed file despite max-age=600',
    );
    REPORT.waiting = await PAGE.evaluate(
        async () => !!(await navigator.serviceWorker.getRegistration()).waiting,
    );
    assert.equal(REPORT.waiting, false);

    // 6. 오프라인 새로고침은 마지막으로 읽은 버전을 캐시에서 연다. 고정 gamekit 주소는 cache-first다.
    // 고정된 gamekit 주소는 네트워크 대신 이 시험이 응답한다(서비스 워커의 요청도 포함).
    await CONTEXT.route(GAMEKIT, (route) =>
        route.fulfill({
            status: 200,
            headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' },
            body: "export const PROBE = 'gamekit';\n",
        }),
    );
    assert.equal(await PAGE.evaluate(() => window.__probe()), 'gamekit');
    await CONTEXT.unrouteAll();
    await CONTEXT.setOffline(true);
    await PAGE.reload();
    await PAGE.waitForFunction(() => document.querySelector('#version').textContent !== 'loading');
    REPORT.offline = [
        await PAGE.textContent('#version'),
        await PAGE.evaluate(() => window.__probe()),
    ];
    assert.deepEqual(REPORT.offline, ['two', 'gamekit']);
    await CONTEXT.close();

    // 7. 자동화 브라우저가 service worker를 막으면 register는 빈 값으로 끝난다. 던지지 않고 onError로 알린다.
    const BLOCKED = await browser.newContext({ serviceWorkers: 'block' });
    const BLOCKED_PAGE = await BLOCKED.newPage(),
        PAGE_ERRORS = [];
    BLOCKED_PAGE.on('pageerror', (error) => PAGE_ERRORS.push(error.message));
    await BLOCKED_PAGE.goto(ORIGIN + '/');
    await BLOCKED_PAGE.waitForFunction(() => window.__events?.length > 0);
    REPORT.blocked = await BLOCKED_PAGE.evaluate(() => [...window.__events]);
    assert.deepEqual(REPORT.blocked, [
        'error:service worker registration was blocked by the browser',
    ]);
    assert.deepEqual(PAGE_ERRORS, []);
    assert.equal(await BLOCKED_PAGE.evaluate(() => window.__prepareIsolation(50)), false);
    await BLOCKED.close();
    REPORT.isolation = await verifyIsolation(browser, ORIGIN);
    REPORT.simulationRelease = await verifySimulationRelease(browser, ORIGIN);
    REPORT.releaseAssets = await verifyReleaseUpdate(browser, ORIGIN);
    REPORT.staticEntries = await verifyStaticEntries(browser, ORIGIN);
    console.log(JSON.stringify({ status: 'PASS', scenario: 'pwa', ...REPORT }));
} finally {
    await browser?.close();
    SERVER.close();
    process.chdir(ROOT);
    await rm(SITE, { recursive: true, force: true });
}
