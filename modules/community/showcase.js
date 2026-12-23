function localized(value) {
    const TEXT = typeof value === 'string' ? value : value?.[navigator.language?.startsWith('ko') ? 'ko' : 'en'];
    if (typeof TEXT !== 'string' || !TEXT.trim()) {
        throw new TypeError('Expected a showcase caption');
    }
    return TEXT;
}

// The one title format: a Korean/English pair, each side the product name
// with an optional ' · description' suffix. A bare string hides which
// language it is, so it is rejected instead of guessed.
function showcaseTitle(value) {
    if (
        !value ||
        typeof value !== 'object' ||
        typeof value.ko !== 'string' ||
        !value.ko.trim() ||
        typeof value.en !== 'string' ||
        !value.en.trim()
    ) {
        throw new TypeError('Expected a showcase title as a { ko, en } pair');
    }
    return localized(value);
}

// The one ready convention: the demo document sets this lightweight flag on
// its root element once its first real frame is playing. Polling it never
// builds a diagnostics object, and every game signals readiness the same way.
export const SHOWCASE_READY_ATTRIBUTE = 'data-showcase-ready';
const DEFAULT_READY = (win) => win.document?.documentElement?.dataset.showcaseReady === '1';
export const SHOWCASE_DEFAULT_SRC = './?showcaseDemo=1';

// The one pause convention: a preloaded demo that nobody is watching must not
// keep simulating and rendering behind the room. The host sets this flag on
// the demo document root and dispatches the matching event whenever the
// panel opens or closes; the demo binds it once with bindShowcasePause and
// stops its loop while paused. Ready-then-paused keeps the first frame
// prepared, so opening still shows the demonstration immediately.
export const SHOWCASE_PAUSED_ATTRIBUTE = 'data-showcase-paused';
export const SHOWCASE_PAUSE_EVENT = 'bloom-showcase-pause';
export const SHOWCASE_RESUME_EVENT = 'bloom-showcase-resume';

// Demo-side receiver. Call once when the demo loop starts; pause/resume run
// on every host signal, and an already-paused document pauses immediately so
// a demo that boots behind a closed panel never runs unwatched. Returns an
// unbind function. Outside a showcase the flag is never set, so binding is
// harmless on a direct visit.
export function bindShowcasePause({ pause, resume } = {}) {
    if (typeof pause !== 'function' || typeof resume !== 'function') {
        throw new TypeError('Expected showcase pause and resume callbacks');
    }
    let paused = document.documentElement.dataset.showcasePaused === '1';
    const ON_PAUSE = () => {
        if (!paused) {
            paused = true;
            pause();
        }
    };
    const ON_RESUME = () => {
        if (paused) {
            paused = false;
            resume();
        }
    };
    window.addEventListener(SHOWCASE_PAUSE_EVENT, ON_PAUSE);
    window.addEventListener(SHOWCASE_RESUME_EVENT, ON_RESUME);
    if (paused) {
        pause();
    }
    return () => {
        window.removeEventListener(SHOWCASE_PAUSE_EVENT, ON_PAUSE);
        window.removeEventListener(SHOWCASE_RESUME_EVENT, ON_RESUME);
    };
}

// The showcase demo starts loading when the player enters the room, not when
// the showcase pad is stepped on. The frame lives in its final container from
// the start (moving an iframe reloads it), hidden until opened, so opening is
// a visibility flip and the demonstration is already playing. The caption and
// tips render immediately on open; a demo that is still loading fills in
// behind them. Closing stops the demonstration but keeps the document
// resident for an instant reopen; dispose releases it before the game starts.
export function createCommunityShowcase({
    src = SHOWCASE_DEFAULT_SRC,
    title,
    tips,
    ready = DEFAULT_READY,
    start,
    poster,
}) {
    if (!Array.isArray(tips) || tips.length === 0 || typeof ready !== 'function' || typeof src !== 'string' || !src) {
        throw new TypeError('Expected a live Community showcase');
    }
    const DEMO = new URL(src, location.href);
    const POSTER = poster === undefined ? null : new URL(poster, location.href);
    if (POSTER && POSTER.origin !== location.origin) {
        throw new Error('Expected a same-origin showcase poster');
    }
    if (DEMO.origin !== location.origin || DEMO.searchParams.has('bloomCommunity')) {
        throw new Error('Expected an isolated same-origin demo');
    }
    const CAPTION = showcaseTitle(title);
    const LINES = tips.map(localized);
    const ROOT = document.createElement('div');
    ROOT.dataset.communityShowcase = '';
    ROOT.setAttribute('role', 'dialog');
    ROOT.setAttribute('aria-modal', 'true');
    ROOT.setAttribute('aria-label', CAPTION);
    ROOT.inert = true;
    ROOT.style.cssText =
        'position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;background:#101c2f!important;color:#fff!important;overflow:hidden!important;display:block!important;box-sizing:border-box!important;visibility:hidden!important;z-index:2147483647!important';
    const SURFACE = document.createElement('div');
    ROOT.append(SURFACE);
    const SHADOW = SURFACE.attachShadow({ mode: 'open' });
    SHADOW.innerHTML = `<style>
        :host{display:grid;height:100%;grid-template-rows:minmax(0,1fr) auto;color:#f6f8ff;font:500 14px/1.45 system-ui,sans-serif;text-align:left;letter-spacing:normal}
        .stage{position:relative;min-height:0}
        iframe{width:100%;height:100%;border:none;pointer-events:none;display:block;background:#101c2f;visibility:hidden}
        iframe[data-live]{visibility:visible}
        .loading{position:absolute;inset:0;display:grid;place-items:center;color:#b9c8e8;background:#101c2f}
        .loading[hidden]{display:none}
        .poster{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
        .poster[hidden]{display:none}
        article{background:#162640;border-top:1px solid #ffffff30;padding:14px 18px;max-height:35vh;overflow:auto}
        h2{margin:0 0 8px;font-size:18px;color:#ffda88;line-height:1.3}
        ul{padding-left:18px;margin:0}li+li{margin-top:4px}li::marker{color:#80e2cb}
        @media(max-height:390px){article{padding:7px 13px;font-size:12px}h2{font-size:15px;margin-bottom:4px}}
    </style><div class="stage"><iframe tabindex="-1" inert></iframe><img class="poster" alt="" hidden><div class="loading" hidden></div></div><article><h2></h2><ul></ul></article>`;
    SHADOW.querySelector('h2').textContent = CAPTION;
    const LIST = SHADOW.querySelector('ul');
    for (const LINE of LINES) {
        const ITEM = document.createElement('li');
        ITEM.textContent = LINE;
        LIST.append(ITEM);
    }
    const FRAME = SHADOW.querySelector('iframe');
    const LOADING = SHADOW.querySelector('.loading');
    const POSTER_IMAGE = SHADOW.querySelector('.poster');
    if (POSTER) {
        POSTER_IMAGE.src = POSTER.href;
        POSTER_IMAGE.hidden = false;
    }
    LOADING.textContent = navigator.language?.startsWith('ko') ? '시연 준비 중…' : 'Preparing the demo…';
    FRAME.title = CAPTION;

    // idle -> loading -> ready | failed. A failed preload retries on open.
    // Booting the demo inside a zero-size host frame breaks games that size
    // their camera from the viewport (the village died with "zoom must be
    // positive"), so navigation waits until this document has a real layout
    // size. The panel, caption and tips still show instantly on open; only
    // the demonstration fills in once it can boot at a real size.
    let state = 'idle';
    // Settles the in-flight preload() callers: 'ready' once the demo is
    // ready, 'failed' on failure or dispose. Never rejects, so a caller
    // awaiting it on a loading screen always proceeds.
    let pending = null;
    let timer = 0;
    let cleanup = null;
    let opened = false;
    let navigated = false;
    let deadline = 0;
    let lastError = null;
    let lifecycle = Promise.resolve();

    function showLoading() {
        LOADING.hidden = state === 'ready';
        POSTER_IMAGE.hidden = !POSTER || state === 'ready';
        if (state === 'ready') {
            FRAME.dataset.live = '';
        } else {
            delete FRAME.dataset.live;
        }
    }
    function stopPolling() {
        clearInterval(timer);
        timer = 0;
    }
    // Pause convention (see bindShowcasePause): flag first so a demo that
    // binds late still sees the state, then the event for live listeners.
    function signalDemo(paused) {
        const DEMO_WINDOW = FRAME.contentWindow;
        const ROOT_ELEMENT = DEMO_WINDOW?.document?.documentElement;
        if (!DEMO_WINDOW || !ROOT_ELEMENT) {
            return;
        }
        if (paused) {
            ROOT_ELEMENT.dataset.showcasePaused = '1';
        } else {
            delete ROOT_ELEMENT.dataset.showcasePaused;
        }
        DEMO_WINDOW.dispatchEvent(new DEMO_WINDOW.CustomEvent(paused ? SHOWCASE_PAUSE_EVENT : SHOWCASE_RESUME_EVENT));
    }
    function sized() {
        const RECT = ROOT.getBoundingClientRect();
        return RECT.width > 0 && RECT.height > 0;
    }
    function begin() {
        lifecycle = lifecycle.then(async () => {
            if (cleanup || state !== 'ready') {
                return;
            }
            try {
                const DISPOSE = await start?.(FRAME.contentWindow);
                if (state === 'disposed' || !opened) {
                    await DISPOSE?.();
                    return;
                }
                cleanup = DISPOSE ?? null;
            } catch (error) {
                fail(error);
            }
        });
        return lifecycle;
    }
    function endDemo() {
        lifecycle = lifecycle.then(async () => {
            const DISPOSE = cleanup;
            cleanup = null;
            await DISPOSE?.();
        });
        return lifecycle;
    }
    function settlePending(result) {
        const WAITING = pending;
        pending = null;
        WAITING?.resolve(result);
    }
    function fail(error) {
        if (state === 'disposed' || state === 'failed') {
            return;
        }
        state = 'failed';
        settlePending('failed');
        stopPolling();
        // A failed demo never replaces the panel: the caption and tips stay,
        // the stage reports the failure, and reopening retries the demo.
        console.error(error);
        showLoading();
        LOADING.hidden = false;
        LOADING.textContent = navigator.language?.startsWith('ko')
            ? '시연을 불러오지 못했어요.'
            : 'The demo could not be loaded.';
    }
    function navigate() {
        navigated = false;
        lastError = null;
        deadline = Date.now() + 30000;
        FRAME.src = DEMO.href;
    }
    FRAME.addEventListener('load', () => {
        if (state !== 'loading' || !FRAME.src || FRAME.src === 'about:blank') {
            return;
        }
        // The load event also fires for HTTP error documents, which carry no
        // loader failure object. The navigation timing entry reports the
        // response status where the browser exposes it.
        const ENTRY = FRAME.contentWindow?.performance
            ?.getEntriesByType?.('navigation')
            ?.find((entry) => entry.name === DEMO.href);
        if (ENTRY && ENTRY.responseStatus >= 400) {
            fail(new Error(`Showcase demo responded ${ENTRY.responseStatus}`));
            return;
        }
        navigated = true;
        poll();
    });
    function poll() {
        if (state !== 'loading') {
            return;
        }
        if (!FRAME.src || FRAME.src === 'about:blank') {
            // Waiting for a real layout size before booting the demo. While
            // hidden this waits without error; once opened, a host that never
            // sizes the frame surfaces as a failure instead of a stuck stage.
            if (sized()) {
                navigate();
            } else if (opened && Date.now() > deadline) {
                fail(lastError ?? new Error('Showcase host frame has no size'));
            }
            return;
        }
        if (!navigated) {
            // The previous document is still resident during navigation; its
            // loader failure or ready state must not judge this attempt.
            if (Date.now() > deadline) {
                fail(lastError ?? new Error('Showcase demo did not load'));
            }
            return;
        }
        try {
            const DEMO_WINDOW = FRAME.contentWindow;
            const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
            if (FAILURE) {
                fail(FAILURE);
                return;
            }
            if (!DEMO_WINDOW || DEMO_WINDOW.location.href === 'about:blank' || !ready(DEMO_WINDOW)) {
                if (Date.now() > deadline) {
                    fail(lastError ?? new Error('Showcase demo did not become ready'));
                }
                return;
            }
        } catch (error) {
            // A ready check that throws means "not ready yet", not a terminal
            // failure. Only the loader failure and the deadline end loading.
            lastError = error;
            if (Date.now() > deadline) {
                fail(error);
            }
            return;
        }
        stopPolling();
        state = 'ready';
        settlePending('ready');
        showLoading();
        if (opened) {
            signalDemo(false);
            void begin();
        } else {
            // Prepared but unwatched: pause until the pad is stepped on.
            signalDemo(true);
        }
    }
    // Preparation starts immediately: callers preload behind a loading
    // screen (building entry), so the demo is fully ready before the room
    // runs and no boot peak lands on gameplay frames. The returned promise
    // resolves 'ready' when the demo is ready and 'failed' when it fails or
    // is disposed; it never rejects. An already-ready demo resolves at once.
    function preload() {
        if (state === 'ready') {
            return Promise.resolve('ready');
        }
        if (state === 'disposed') {
            return Promise.resolve('failed');
        }
        if (state !== 'loading') {
            state = 'loading';
            pending = {};
            pending.promise = new Promise((resolve) => {
                pending.resolve = resolve;
            });
            startLoading();
        }
        return pending.promise;
    }
    function startLoading() {
        LOADING.textContent = navigator.language?.startsWith('ko') ? '시연 준비 중…' : 'Preparing the demo…';
        showLoading();
        if (!ROOT.isConnected) {
            document.body.append(ROOT);
        }
        // Retry from a clean document so a failed demo restarts instead of
        // keeping its error screen resident.
        if (FRAME.src && FRAME.src !== 'about:blank') {
            navigated = false;
            FRAME.src = 'about:blank';
        }
        deadline = Date.now() + 30000;
        stopPolling();
        timer = setInterval(poll, 100);
        poll();
    }
    function hide() {
        ROOT.style.setProperty('visibility', 'hidden', 'important');
        ROOT.inert = true;
    }
    function open(connection) {
        if (connection.surface !== 'panel' || connection.action !== 'showcase') {
            throw new TypeError('Expected a live Community showcase');
        }
        connection.signal.throwIfAborted();
        connection.onClose(connection.requestReturn);
        connection.onDeactivate(async () => {
            opened = false;
            hide();
            if (state === 'ready') {
                signalDemo(true);
            }
            await endDemo();
        });
        const ON_KEY = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                void connection.requestReturn();
            }
        };
        document.addEventListener('keydown', ON_KEY, { signal: connection.signal });
        if (!ROOT.isConnected) {
            document.body.append(ROOT);
        }
        ROOT.style.setProperty('visibility', 'visible', 'important');
        ROOT.inert = false;
        opened = true;
        if (state === 'loading' && (!FRAME.src || FRAME.src === 'about:blank')) {
            deadline = Date.now() + 30000;
        }
        // The panel itself is ready the moment it is shown, like a game-owned
        // panel. A preloaded demo is already playing; one still loading fills
        // in behind the caption, and a failed preload retries now.
        connection.ready();
        if (state === 'ready') {
            signalDemo(false);
            void begin();
        } else {
            void preload();
        }
    }
    async function dispose() {
        if (state === 'disposed') {
            return;
        }
        state = 'disposed';
        opened = false;
        settlePending('failed');
        stopPolling();
        try {
            await endDemo();
        } finally {
            ROOT.remove();
        }
    }
    return Object.freeze({ preload, open, dispose });
}
