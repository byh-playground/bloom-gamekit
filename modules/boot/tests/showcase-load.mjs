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
            const { createCommunityShowcase: CREATE_SHOWCASE } = await import('/community.js');
            const SHOWCASE = CREATE_SHOWCASE({
                src: '/' + path,
                title: 'Sample',
                tips: ['Move'],
                ready: (win) => win.started,
            });
            // Room entry preloads the demo before the pad is stepped on.
            SHOWCASE.preload();
            await new Promise((resolve) => setTimeout(resolve, 500));
            const PRELOADED = document
                .querySelector('[data-community-showcase]')
                .firstElementChild.shadowRoot.querySelector('iframe')?.contentWindow?.started;
            let dispose;
            const RESULT = await new Promise((done) => {
                SHOWCASE.open({
                    surface: 'panel',
                    action: 'showcase',
                    signal: new AbortController().signal,
                    onClose() {},
                    onDeactivate(callback) {
                        dispose = callback;
                    },
                    ready() {
                        // The panel shows immediately; a failed demo keeps the
                        // caption and reports in the stage instead of failing.
                        const STAGE = document
                            .querySelector('[data-community-showcase]')
                            .firstElementChild.shadowRoot.querySelector('.loading').textContent;
                        done(path === 'success' ? (PRELOADED ? 'success' : 'not-preloaded') : STAGE);
                    },
                    fail() {
                        done('panel-failed');
                    },
                });
            });
            const VISIBLE =
                getComputedStyle(document.querySelector('[data-community-showcase]')).visibility === 'visible';
            await dispose();
            const RESIDENT = document.querySelectorAll('[data-community-showcase]').length;
            await SHOWCASE.dispose();
            return { RESULT, RESIDENT, VISIBLE };
        }, PATH);
        assert.equal(STATUS.RESULT, PATH === 'success' ? 'success' : 'The demo could not be loaded.');
        assert.equal(STATUS.RESIDENT, 1);
        assert.equal(STATUS.VISIBLE, true);
        assert.equal(await PAGE.locator('[data-community-showcase]').count(), 0);
    }
    console.log('Showcase preloads at room entry, opens instantly, stays resident, and reports demo failures');
} finally {
    await BROWSER.close();
}
