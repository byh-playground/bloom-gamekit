import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const LOADER = (
    await build({
        entryPoints: ['modules/boot/browser-loader.js'],
        bundle: true,
        format: 'iife',
        write: false,
        target: 'es2022',
    })
).outputFiles[0].text;
const ORIGIN = 'https://loader.test';
const PATH = '/entry.js?release=abcd';
const BODY = 'globalThis.executions = (globalThis.executions ?? 0) + 1; export const release = import.meta.url;';

const BROWSER = await chromium.launch({ executablePath: process.env.GAMEKIT_CHROME || undefined });
async function scenario(
    { status = 200, persistent = false, script = false, throws = false, abort = false, tamper = false },
    expected,
) {
    const PAGE = await BROWSER.newPage();
    PAGE.setDefaultTimeout(5000);
    const SCRIPT = throws ? BODY + 'throw Error("once")' : BODY;
    const HASH = 'sha256-' + createHash('sha256').update(SCRIPT).digest('base64');
    let requests = 0;
    const TAG = script
        ? '<script type="module" data-gamekit-boot src="' + PATH + '"></script>'
        : '<link rel="modulepreload" data-community-entry href="' + PATH + '" integrity="' + HASH + '">';
    await PAGE.route(ORIGIN + '/**', async (route) => {
        const URL = route.request().url();
        if (URL === ORIGIN + '/') {
            await route.fulfill({
                contentType: 'text/html',
                body: '<html><head><script>' + LOADER + '</script>' + TAG + '</head><body></body></html>',
            });
            return;
        }
        assert.equal(URL, ORIGIN + PATH);
        requests++;
        const CODE = requests === 1 || persistent ? status : 200;
        const TEXT = tamper ? SCRIPT + ' /* wrong */' : SCRIPT;
        await route.fulfill({ status: CODE, contentType: 'text/javascript', body: TEXT });
    });
    try {
        await PAGE.goto(ORIGIN);
        if (!script) {
            assert.equal(await PAGE.evaluate(() => window.executions), undefined);
            const OUTCOME = await PAGE.evaluate(
                async ({ path, abort }) => {
                    if (abort) {
                        window.dispatchEvent(new PageTransitionEvent('pagehide'));
                    }
                    const LOADER = window.BloomGameLoader;
                    const RUN = LOADER.importGame(path);
                    if (RUN !== LOADER.importGame(path)) {
                        throw new Error('Expected shared import');
                    }
                    try {
                        return (await RUN).release;
                    } catch (error) {
                        return error.name;
                    }
                },
                { path: PATH, abort },
            );
            assert.equal(OUTCOME, abort ? 'AbortError' : expected.failure ? 'Error' : ORIGIN + PATH);
        } else {
            await PAGE.waitForFunction(() => window.executions || window.BloomGameLoader.failure);
        }
        const RESULT = await PAGE.evaluate(() => ({
            executions: window.executions ?? 0,
            failure: Boolean(window.BloomGameLoader.failure),
        }));
        assert.deepEqual({ ...RESULT, requests }, expected);
        console.log('PASS', { status, script, throws, abort, tamper, ...RESULT, requests });
    } finally {
        await PAGE.close();
    }
}
async function sharedChunk() {
    const PAGE = await BROWSER.newPage();
    PAGE.setDefaultTimeout(5000);
    let requests = 0;
    await PAGE.route(ORIGIN + '/**', async (route) => {
        const URL = route.request().url();
        if (URL === ORIGIN + '/') {
            await route.fulfill({
                contentType: 'text/html',
                body:
                    '<head><script>' +
                    LOADER +
                    '</script><link rel="modulepreload" data-gamekit-preload href="./shared.js">' +
                    '<link rel="modulepreload" data-community-entry href="./entry.js">' +
                    '<script>window.BloomGameLoader.importGame("./entry.js").then(m=>window.result=m.id)</script></head>',
            });
            return;
        }
        if (URL === ORIGIN + '/entry.js') {
            await route.fulfill({ contentType: 'text/javascript', body: 'export { id } from "./shared.js";' });
            return;
        }
        assert.equal(URL, ORIGIN + '/shared.js');
        requests++;
        await route.fulfill({
            status: requests === 1 ? 503 : 200,
            contentType: 'text/javascript',
            body: 'export const id = 42;',
        });
    });
    try {
        await PAGE.goto(ORIGIN);
        await PAGE.waitForFunction(() => window.result === 42);
        assert.equal(requests, 2);
        console.log('PASS shared chunk first transfer failed, activation waited for retry');
    } finally {
        await PAGE.close();
    }
}
async function loadModes() {
    const PAGE = await BROWSER.newPage();
    await PAGE.route(ORIGIN + '/**', async (route) => {
        const URL = route.request().url();
        if (URL === ORIGIN + '/') {
            await route.fulfill({
                contentType: 'text/html',
                body: '<html><head><script>' + LOADER + '</script></head><body></body></html>',
            });
            return;
        }
        await route.fulfill({ contentType: 'text/javascript', body: BODY });
    });
    try {
        await PAGE.goto(ORIGIN);
        const OUTCOME = await PAGE.evaluate(async (path) => {
            const LOADER = window.BloomGameLoader;
            const IDLE = LOADER.importGame(path, { mode: 'idle' });
            const FULL = LOADER.importGame(path);
            if (IDLE !== FULL) {
                throw new Error('Expected promotion to share the import');
            }
            const MODULE = await FULL;
            return { release: MODULE.release, executions: window.executions };
        }, PATH);
        assert.deepEqual(OUTCOME, { release: ORIGIN + PATH, executions: 1 });
        console.log('PASS idle import promoted by full request');
    } finally {
        await PAGE.close();
    }
}
try {
    await loadModes();
    await sharedChunk();
    await scenario({}, { executions: 1, failure: false, requests: 1 });
    await scenario({ status: 503 }, { executions: 1, failure: false, requests: 2 });
    await scenario({ status: 503, script: true }, { executions: 1, failure: false, requests: 2 });
    await scenario({ status: 503, persistent: true }, { executions: 0, failure: true, requests: 2 });
    await scenario({ status: 404 }, { executions: 0, failure: true, requests: 1 });
    await scenario({ tamper: true }, { executions: 0, failure: true, requests: 1 });
    await scenario({ throws: true }, { executions: 1, failure: true, requests: 1 });
    await scenario({ abort: true }, { executions: 0, failure: false, requests: 1 });
} finally {
    await BROWSER.close();
}
