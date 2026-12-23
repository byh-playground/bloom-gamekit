import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const BROWSER = await chromium.launch({ executablePath: process.env.GAMEKIT_CHROME || undefined });
try {
    const PAGE = await BROWSER.newPage();
    PAGE.setDefaultTimeout(6000);
    const MODULE = await readFile('dist/community.js');
    const LOADER = await readFile('dist/browser-loader.js', 'utf8');
    let recoveringHits = 0;
    await PAGE.route('https://show.test/**', (route) => {
        const DEMO_URL = new URL(route.request().url());
        const PATH = DEMO_URL.pathname;
        if (PATH === '/community.js') {
            return route.fulfill({ contentType: 'text/javascript', body: MODULE });
        }
        if (PATH === '/unavailable' || (PATH === '/recovering' && (recoveringHits += 1) === 1)) {
            return route.fulfill({ status: 503, contentType: 'text/html', body: '<body>down</body>' });
        }
        const SCRIPT =
            PATH === '/failure'
                ? "BloomGameLoader.reportFailure(new Error('module failed'))"
                : "window.started=true;document.documentElement.dataset.showcaseReady='1'";
        return route.fulfill({
            contentType: 'text/html',
            body:
                PATH === '/' && !DEMO_URL.searchParams.has('showcaseDemo')
                    ? '<body></body>'
                    : `<script>${LOADER}</script><script>${SCRIPT}</script>`,
        });
    });
    await PAGE.goto('https://show.test/');
    for (const PATH of ['failure', 'success']) {
        const STATUS = await PAGE.evaluate(async (path) => {
            const { createCommunityShowcase: CREATE_SHOWCASE } = await import('/community.js');
            const SHOWCASE = CREATE_SHOWCASE({
                src: '/' + path,
                title: { ko: '샘플', en: 'Sample' },
                tips: ['Move'],
                ready: (win) => win.started,
            });
            // Room entry preloads the demo before the pad is stepped on. The
            // promise resolves (never rejects) with the preparation outcome.
            const PRELOAD_OUTCOME = await SHOWCASE.preload();
            const REPEAT_OUTCOME = await SHOWCASE.preload();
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
                        // caption and reports in the STAGE instead of failing.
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
            return { RESULT, RESIDENT, VISIBLE, PRELOAD_OUTCOME, REPEAT_OUTCOME };
        }, PATH);
        assert.equal(STATUS.RESULT, PATH === 'success' ? 'success' : 'The demo could not be loaded.');
        assert.equal(STATUS.PRELOAD_OUTCOME, PATH === 'success' ? 'ready' : 'failed');
        // Already ready resolves 'ready' at once; a failed demo retries on
        // the next preload, which here fails the same way.
        assert.equal(STATUS.REPEAT_OUTCOME, PATH === 'success' ? 'ready' : 'failed');
        assert.equal(STATUS.RESIDENT, 1);
        assert.equal(STATUS.VISIBLE, true);
        assert.equal(await PAGE.locator('[data-community-showcase]').count(), 0);
    }
    // A ready check that throws is "not ready yet"; an HTTP error document
    // reports failure instead of staying on the preparing message; reopening
    // after a failure retries from a clean document.
    const EXTRA = await PAGE.evaluate(async () => {
        const { createCommunityShowcase: CREATE_SHOWCASE } = await import('/community.js');
        const OPEN = (showcase) =>
            new Promise((done) => {
                let deactivate;
                showcase.open({
                    surface: 'panel',
                    action: 'showcase',
                    signal: new AbortController().signal,
                    onClose() {},
                    onDeactivate(callback) {
                        deactivate = callback;
                    },
                    ready: () => done(deactivate),
                    fail: () => done(null),
                });
            });
        const STAGE = () =>
            document.querySelector('[data-community-showcase]').firstElementChild.shadowRoot.querySelector('.loading');
        const WAIT = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        let throws = 0;
        const FLAKY = CREATE_SHOWCASE({
            src: '/success',
            title: { ko: '샘플', en: 'Sample' },
            tips: ['Move'],
            ready: (win) => {
                throws += 1;
                if (throws < 4) {
                    throw new Error('not yet');
                }
                return win.started;
            },
        });
        const FLAKY_OUTCOME = await FLAKY.preload();
        const FLAKY_LIVE = Boolean(
            document
                .querySelector('[data-community-showcase]')
                .firstElementChild.shadowRoot.querySelector('iframe[data-live]'),
        );
        await FLAKY.dispose();

        const DOWN = CREATE_SHOWCASE({
            src: '/unavailable',
            title: { ko: '샘플', en: 'Sample' },
            tips: ['Move'],
            ready: () => false,
        });
        const DOWN_OUTCOME = await DOWN.preload();
        const DOWN_STAGE = STAGE().textContent;
        await DOWN.dispose();

        // Disposing while preparation is still pending resolves the waiting
        // preload as 'failed' instead of leaving it hanging.
        const ABANDONED = CREATE_SHOWCASE({
            src: '/success',
            title: { ko: '샘플', en: 'Sample' },
            tips: ['Move'],
            ready: () => false,
        });
        const ABANDONED_OUTCOME = ABANDONED.preload();
        await WAIT(300);
        await ABANDONED.dispose();
        const DISPOSED_OUTCOME = await ABANDONED_OUTCOME;
        const AFTER_DISPOSE_OUTCOME = await ABANDONED.preload();

        const RETRY = CREATE_SHOWCASE({
            src: '/recovering',
            title: { ko: '샘플', en: 'Sample' },
            tips: ['Move'],
            ready: (win) => win.started,
        });
        const RETRY_OUTCOME = await RETRY.preload();
        const FAILED_STAGE = STAGE().textContent;
        const FIRST_CLOSE = await OPEN(RETRY);
        await FIRST_CLOSE();
        const SECOND_CLOSE = await OPEN(RETRY);
        await WAIT(2000);
        const RETRIED_STAGE = STAGE().hidden ? 'live' : STAGE().textContent;
        await SECOND_CLOSE();
        await RETRY.dispose();
        return {
            flakyLive: FLAKY_LIVE,
            flakyOutcome: FLAKY_OUTCOME,
            downStage: DOWN_STAGE,
            downOutcome: DOWN_OUTCOME,
            disposedOutcome: DISPOSED_OUTCOME,
            afterDisposeOutcome: AFTER_DISPOSE_OUTCOME,
            failedStage: FAILED_STAGE,
            retryOutcome: RETRY_OUTCOME,
            retriedStage: RETRIED_STAGE,
        };
    });
    assert.equal(EXTRA.flakyLive, true);
    assert.equal(EXTRA.flakyOutcome, 'ready');
    assert.equal(EXTRA.downOutcome, 'failed');
    assert.equal(EXTRA.disposedOutcome, 'failed');
    assert.equal(EXTRA.afterDisposeOutcome, 'failed');
    assert.equal(EXTRA.retryOutcome, 'failed');
    assert.equal(EXTRA.downStage, 'The demo could not be loaded.');
    assert.equal(EXTRA.failedStage, 'The demo could not be loaded.');
    assert.equal(EXTRA.retriedStage, 'live');
    // Defaults: no src and no ready callback. The demo loads from
    // ./?showcaseDemo=1 and readiness is the dataset flag alone. A bare
    // string title is rejected; the { ko, en } pair is the one format.
    const DEFAULTS = await PAGE.evaluate(async () => {
        const { createCommunityShowcase: CREATE_SHOWCASE } = await import('/community.js');
        let stringTitleRejected = false;
        try {
            CREATE_SHOWCASE({ title: 'Sample', tips: ['Move'] });
        } catch {
            stringTitleRejected = true;
        }
        const SHOWCASE = CREATE_SHOWCASE({ title: { ko: '샘플', en: 'Sample' }, tips: ['Move'] });
        const OUTCOME = await SHOWCASE.preload();
        const FRAME = document
            .querySelector('[data-community-showcase]')
            .firstElementChild.shadowRoot.querySelector('iframe');
        const RESULT = {
            outcome: OUTCOME,
            stringTitleRejected,
            src: FRAME.src,
            live: FRAME.hasAttribute('data-live'),
        };
        await SHOWCASE.dispose();
        return RESULT;
    });
    assert.equal(DEFAULTS.stringTitleRejected, true);
    assert.equal(DEFAULTS.src, 'https://show.test/?showcaseDemo=1');
    assert.equal(DEFAULTS.live, true);
    assert.equal(DEFAULTS.outcome, 'ready');
    // Pause convention: a ready demo behind a closed panel is paused, opening
    // resumes it, closing pauses it again. The flag and the event both fire.
    const PAUSE = await PAGE.evaluate(async () => {
        const { createCommunityShowcase: CREATE_SHOWCASE } = await import('/community.js');
        const SHOWCASE = CREATE_SHOWCASE({ title: { ko: '샘플', en: 'Sample' }, tips: ['Move'] });
        await SHOWCASE.preload();
        const FRAME = document
            .querySelector('[data-community-showcase]')
            .firstElementChild.shadowRoot.querySelector('iframe');
        const DEMO = FRAME.contentWindow;
        const EVENTS = [];
        DEMO.addEventListener('bloom-showcase-pause', () => EVENTS.push('pause'));
        DEMO.addEventListener('bloom-showcase-resume', () => EVENTS.push('resume'));
        const PAUSED_WHILE_CLOSED = DEMO.document.documentElement.dataset.showcasePaused === '1';
        let deactivate;
        await new Promise((done) => {
            SHOWCASE.open({
                surface: 'panel',
                action: 'showcase',
                signal: new AbortController().signal,
                onClose() {},
                onDeactivate(callback) {
                    deactivate = callback;
                },
                ready: done,
                fail: done,
            });
        });
        const PAUSED_WHILE_OPEN = DEMO.document.documentElement.dataset.showcasePaused === '1';
        await deactivate();
        const PAUSED_AFTER_CLOSE = DEMO.document.documentElement.dataset.showcasePaused === '1';
        await SHOWCASE.dispose();
        return { PAUSED_WHILE_CLOSED, PAUSED_WHILE_OPEN, PAUSED_AFTER_CLOSE, EVENTS };
    });
    assert.equal(PAUSE.PAUSED_WHILE_CLOSED, true);
    assert.equal(PAUSE.PAUSED_WHILE_OPEN, false);
    assert.equal(PAUSE.PAUSED_AFTER_CLOSE, true);
    assert.deepEqual(PAUSE.EVENTS, ['resume', 'pause']);
    console.log('Showcase preloads at room entry, opens instantly, stays resident, and reports demo failures');
} finally {
    await BROWSER.close();
}
