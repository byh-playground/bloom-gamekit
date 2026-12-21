import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const BROWSER = await chromium.launch({ executablePath: process.env.GAMEKIT_CHROME || undefined });
try {
    const PAGE = await BROWSER.newPage();
    PAGE.setDefaultTimeout(6000);
    const MODULE = await readFile('dist/community.js');
    const LOADER = await readFile('dist/browser-loader.js', 'utf8');
    await PAGE.route('https://show.test/**', (route) => {
        const PATH = new URL(route.request().url()).pathname;
        if (PATH === '/community.js') {
            return route.fulfill({ contentType: 'text/javascript', body: MODULE });
        }
        const SCRIPT =
            PATH === '/failure' ? "BloomGameLoader.reportFailure(new Error('module failed'))" : 'window.started=true';
        return route.fulfill({
            contentType: 'text/html',
            body: PATH === '/' ? '<body></body>' : `<script>${LOADER}</script><script>${SCRIPT}</script>`,
        });
    });
    await PAGE.goto('https://show.test/');
    for (const PATH of ['failure', 'success']) {
        const STATUS = await PAGE.evaluate(async (path) => {
            const { openCommunityShowcase: OPEN_SHOWCASE } = await import('/community.js');
            let dispose;
            const RESULT = await new Promise((done) => {
                OPEN_SHOWCASE(
                    {
                        surface: 'panel',
                        action: 'showcase',
                        signal: new AbortController().signal,
                        onClose() {},
                        onDeactivate(callback) {
                            dispose = callback;
                        },
                        ready() {
                            done('success');
                        },
                        fail() {
                            done('failure');
                        },
                    },
                    { src: '/' + path, title: 'Sample', tips: ['Move'], ready: (win) => win.started },
                );
            });
            await dispose();
            return RESULT;
        }, PATH);
        assert.equal(STATUS, PATH);
        assert.equal(await PAGE.locator('dialog').count(), 0);
    }
    console.log('Showcase reports demo resource failures and opens a fresh demo after close');
} finally {
    await BROWSER.close();
}
