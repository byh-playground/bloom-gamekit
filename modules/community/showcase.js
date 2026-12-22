function localized(value) {
    const TEXT = typeof value === 'string' ? value : value?.[navigator.language?.startsWith('ko') ? 'ko' : 'en'];
    if (typeof TEXT !== 'string' || !TEXT.trim()) {
        throw new TypeError('Expected a showcase caption');
    }
    return TEXT;
}

// The showcase demo starts loading when the player enters the room, not when
// the showcase pad is stepped on. The frame lives in its final container from
// the start (moving an iframe reloads it), hidden until opened, so opening is
// a visibility flip and the demonstration is already playing. The caption and
// tips render immediately on open; a demo that is still loading fills in
// behind them. Closing stops the demonstration but keeps the document
// resident for an instant reopen; dispose releases it before the game starts.
export function createCommunityShowcase({ src, title, tips, ready, start, poster }) {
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
    const CAPTION = localized(title);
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
        iframe{width:100%;height:100%;border:none;pointer-events:none;display:block;background:#101c2f}
        .loading{position:absolute;inset:0;display:grid;place-items:center;color:#b9c8e8}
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
    let state = 'idle';
    let timer = 0;
    let cleanup = null;
    let starting = false;

    function showLoading() {
        LOADING.hidden = state === 'ready';
        POSTER_IMAGE.hidden = !POSTER || state === 'ready';
    }
    function stopPolling() {
        clearInterval(timer);
        timer = 0;
    }
    async function begin() {
        if (starting || cleanup) {
            return;
        }
        starting = true;
        try {
            const DISPOSE = await start?.(FRAME.contentWindow);
            if (state === 'disposed') {
                await DISPOSE?.();
                return;
            }
            cleanup = DISPOSE ?? null;
        } catch (error) {
            fail(error);
        } finally {
            starting = false;
        }
    }
    function fail(error) {
        if (state === 'disposed') {
            return;
        }
        state = 'failed';
        stopPolling();
        showLoading();
        // A failed demo never replaces the panel: the caption and tips stay,
        // the stage reports the failure, and reopening retries the demo.
        console.error(error);
        LOADING.hidden = false;
        LOADING.textContent = navigator.language?.startsWith('ko')
            ? '시연을 불러오지 못했어요.'
            : 'The demo could not be loaded.';
    }
    function poll() {
        if (state !== 'loading') {
            return;
        }
        try {
            const DEMO_WINDOW = FRAME.contentWindow;
            const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
            if (FAILURE) {
                throw FAILURE;
            }
            if (!DEMO_WINDOW || DEMO_WINDOW.location.href === 'about:blank' || !ready(DEMO_WINDOW)) {
                return;
            }
            stopPolling();
            state = 'ready';
            showLoading();
            void begin();
        } catch (error) {
            fail(error);
        }
    }
    function preload() {
        if (state === 'loading' || state === 'ready' || state === 'disposed') {
            return;
        }
        state = 'loading';
        LOADING.textContent = navigator.language?.startsWith('ko') ? '시연 준비 중…' : 'Preparing the demo…';
        showLoading();
        if (!ROOT.isConnected) {
            document.body.append(ROOT);
        }
        FRAME.src = DEMO.href;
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
            hide();
            const DISPOSE = cleanup;
            cleanup = null;
            await DISPOSE?.();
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
        // The panel itself is ready the moment it is shown, like a game-owned
        // panel. A preloaded demo is already playing; one still loading fills
        // in behind the caption, and a failed preload retries now.
        connection.ready();
        if (state === 'ready') {
            void begin();
        } else {
            preload();
        }
    }
    async function dispose() {
        if (state === 'disposed') {
            return;
        }
        state = 'disposed';
        stopPolling();
        const DISPOSE = cleanup;
        cleanup = null;
        try {
            await DISPOSE?.();
        } finally {
            ROOT.remove();
        }
    }
    return Object.freeze({ preload, open, dispose });
}
