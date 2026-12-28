class Showcase {
    static localized(value) {
        const TEXT = typeof value === 'string' ? value : value?.[navigator.language?.startsWith('ko') ? 'ko' : 'en'];
        if (typeof TEXT !== 'string' || !TEXT.trim()) {
            throw new TypeError('Expected a showcase caption');
        }
        return TEXT;
    }

    // The one title format: a Korean/English pair, each side the product name
    // with an optional ' · description' suffix. A bare string hides which
    // language it is, so it is rejected instead of guessed.
    static showcaseTitle(value) {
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
        return Showcase.localized(value);
    }

    static defaultReady(win) {
        return win.document?.documentElement?.dataset.showcaseReady === '1';
    }
}

// The one ready convention: the demo document sets this lightweight flag on
// its root element once its first real frame is playing. Polling it never
// builds a diagnostics object, and every game signals readiness the same way.
export const SHOWCASE_READY_ATTRIBUTE = 'data-showcase-ready';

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
export function bindShowcasePause(...args) {
    return new BindShowcasePause().open(...args);
}
class BindShowcasePause {
    #pause;
    #resume;
    #paused;
    open({ pause, resume } = {}) {
        this.#pause = pause;
        this.#resume = resume;

        if (typeof this.#pause !== 'function' || typeof this.#resume !== 'function') {
            throw new TypeError('Expected showcase pause and resume callbacks');
        }
        this.#paused = document.documentElement.dataset.showcasePaused === '1';

        window.addEventListener(SHOWCASE_PAUSE_EVENT, this.#onPause);
        window.addEventListener(SHOWCASE_RESUME_EVENT, this.#onResume);
        if (this.#paused) {
            (0, this.#pause)();
        }
        return () => {
            window.removeEventListener(SHOWCASE_PAUSE_EVENT, this.#onPause);
            window.removeEventListener(SHOWCASE_RESUME_EVENT, this.#onResume);
        };
    }
    #onPause = () => {
        if (!this.#paused) {
            this.#paused = true;
            (0, this.#pause)();
        }
    };
    #onResume = () => {
        if (this.#paused) {
            this.#paused = false;
            (0, this.#resume)();
        }
    };
}

// The showcase demo starts loading when the player enters the room, not when
// the showcase pad is stepped on. The frame lives in its final container from
// the start (moving an iframe reloads it), hidden until opened, so opening is
// a visibility flip and the demonstration is already playing. The caption and
// tips render immediately on open; a demo that is still loading fills in
// behind them. Closing stops the demonstration but keeps the document
// resident for an instant reopen; dispose releases it before the game starts.
export function createCommunityShowcase(options, ...args) {
    return new CommunityShowcase().open(options, ...args);
}
class CommunityShowcase {
    #ready;
    #start;
    #demo;
    #poster;
    #root;
    #frame;
    #loading;
    #posterImage;
    #state;
    #pending;
    #timer;
    #cleanup;
    #opened;
    #navigated;
    #deadline;
    #lastError;
    #lifecycle;
    open({ src = SHOWCASE_DEFAULT_SRC, title, tips, ready = Showcase.defaultReady, start, poster }) {
        this.#ready = ready;
        this.#start = start;

        if (
            !Array.isArray(tips) ||
            tips.length === 0 ||
            typeof this.#ready !== 'function' ||
            typeof src !== 'string' ||
            !src
        ) {
            throw new TypeError('Expected a live Community showcase');
        }
        this.#demo = new URL(src, location.href);
        this.#poster = poster === undefined ? null : new URL(poster, location.href);
        if (this.#poster && this.#poster.origin !== location.origin) {
            throw new Error('Expected a same-origin showcase poster');
        }
        if (this.#demo.origin !== location.origin || this.#demo.searchParams.has('bloomCommunity')) {
            throw new Error('Expected an isolated same-origin demo');
        }
        const CAPTION = Showcase.showcaseTitle(title);
        const LINES = tips.map(Showcase.localized);
        this.#root = document.createElement('div');
        this.#root.dataset.communityShowcase = '';
        this.#root.setAttribute('role', 'dialog');
        this.#root.setAttribute('aria-modal', 'true');
        this.#root.setAttribute('aria-label', CAPTION);
        this.#root.inert = true;
        this.#root.style.cssText =
            'position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;background:#101c2f!important;color:#fff!important;overflow:hidden!important;display:block!important;box-sizing:border-box!important;visibility:hidden!important;z-index:2147483647!important';
        const SURFACE = document.createElement('div');
        this.#root.append(SURFACE);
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
        this.#frame = SHADOW.querySelector('iframe');
        this.#loading = SHADOW.querySelector('.loading');
        this.#posterImage = SHADOW.querySelector('.poster');
        if (this.#poster) {
            this.#posterImage.src = this.#poster.href;
            this.#posterImage.hidden = false;
        }
        this.#loading.textContent = navigator.language?.startsWith('ko') ? '시연 준비 중…' : 'Preparing the demo…';
        this.#frame.title = CAPTION;

        // idle -> loading -> ready | failed. A failed preload retries on open.
        // Booting the demo inside a zero-size host frame breaks games that size
        // their camera from the viewport (the village died with "zoom must be
        // positive"), so navigation waits until this document has a real layout
        // size. The panel, caption and tips still show instantly on open; only
        // the demonstration fills in once it can boot at a real size.
        this.#state = 'idle';
        // Settles the in-flight preload() callers: 'ready' once the demo is
        // ready, 'failed' on failure or dispose. Never rejects, so a caller
        // awaiting it on a loading screen always proceeds.
        this.#pending = null;
        this.#timer = 0;
        this.#cleanup = null;
        this.#opened = false;
        this.#navigated = false;
        this.#deadline = 0;
        this.#lastError = null;
        this.#lifecycle = Promise.resolve();

        // Pause convention (see bindShowcasePause): flag first so a demo that
        // binds late still sees the state, then the event for live listeners.

        this.#frame.addEventListener('load', () => {
            if (this.#state !== 'loading' || !this.#frame.src || this.#frame.src === 'about:blank') {
                return;
            }
            // The load event also fires for HTTP error documents, which carry no
            // loader failure object. The navigation timing entry reports the
            // response status where the browser exposes it.
            const ENTRY = this.#frame.contentWindow?.performance
                ?.getEntriesByType?.('navigation')
                ?.find((entry) => entry.name === this.#demo.href);
            if (ENTRY && ENTRY.responseStatus >= 400) {
                this.#fail(new Error(`Showcase demo responded ${ENTRY.responseStatus}`));
                return;
            }
            this.#navigated = true;
            this.#poll();
        });

        // Preparation starts immediately: callers preload behind a loading
        // screen (building entry), so the demo is fully ready before the room
        // runs and no boot peak lands on gameplay frames. The returned promise
        // resolves 'ready' when the demo is ready and 'failed' when it fails or
        // is disposed; it never rejects. An already-ready demo resolves at once.

        return Object.freeze({ preload: this.#preload, open: this.#open, dispose: this.#dispose });
    }
    #showLoading() {
        this.#loading.hidden = this.#state === 'ready';
        this.#posterImage.hidden = !this.#poster || this.#state === 'ready';
        if (this.#state === 'ready') {
            this.#frame.dataset.live = '';
        } else {
            delete this.#frame.dataset.live;
        }
    }
    #stopPolling() {
        clearInterval(this.#timer);
        this.#timer = 0;
    }
    #signalDemo(paused) {
        const DEMO_WINDOW = this.#frame.contentWindow;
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
    #sized() {
        const RECT = this.#root.getBoundingClientRect();
        return RECT.width > 0 && RECT.height > 0;
    }
    #begin() {
        this.#lifecycle = this.#lifecycle.then(async () => {
            if (this.#cleanup || this.#state !== 'ready') {
                return;
            }
            try {
                const DISPOSE = await (0, this.#start)?.(this.#frame.contentWindow);
                if (this.#state === 'disposed' || !this.#opened) {
                    await DISPOSE?.();
                    return;
                }
                this.#cleanup = DISPOSE ?? null;
            } catch (error) {
                this.#fail(error);
            }
        });
        return this.#lifecycle;
    }
    #endDemo() {
        this.#lifecycle = this.#lifecycle.then(async () => {
            const DISPOSE = this.#cleanup;
            this.#cleanup = null;
            await DISPOSE?.();
        });
        return this.#lifecycle;
    }
    #settlePending(result) {
        const WAITING = this.#pending;
        this.#pending = null;
        WAITING?.resolve(result);
    }
    #fail(error) {
        if (this.#state === 'disposed' || this.#state === 'failed') {
            return;
        }
        this.#state = 'failed';
        this.#settlePending('failed');
        this.#stopPolling();
        // A failed demo never replaces the panel: the caption and tips stay,
        // the stage reports the failure, and reopening retries the demo.
        console.error(error);
        this.#showLoading();
        this.#loading.hidden = false;
        this.#loading.textContent = navigator.language?.startsWith('ko')
            ? '시연을 불러오지 못했어요.'
            : 'The demo could not be loaded.';
    }
    #navigate() {
        this.#navigated = false;
        this.#lastError = null;
        this.#deadline = Date.now() + 30000;
        this.#frame.src = this.#demo.href;
    }
    #poll = () => {
        if (this.#state !== 'loading') {
            return;
        }
        if (!this.#frame.src || this.#frame.src === 'about:blank') {
            // Waiting for a real layout size before booting the demo. While
            // hidden this waits without error; once opened, a host that never
            // sizes the frame surfaces as a failure instead of a stuck stage.
            if (this.#sized()) {
                this.#navigate();
            } else if (this.#opened && Date.now() > this.#deadline) {
                this.#fail(this.#lastError ?? new Error('Showcase host frame has no size'));
            }
            return;
        }
        if (!this.#navigated) {
            // The previous document is still resident during navigation; its
            // loader failure or ready state must not judge this attempt.
            if (Date.now() > this.#deadline) {
                this.#fail(this.#lastError ?? new Error('Showcase demo did not load'));
            }
            return;
        }
        try {
            const DEMO_WINDOW = this.#frame.contentWindow;
            const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
            if (FAILURE) {
                this.#fail(FAILURE);
                return;
            }
            if (!DEMO_WINDOW || DEMO_WINDOW.location.href === 'about:blank' || !(0, this.#ready)(DEMO_WINDOW)) {
                if (Date.now() > this.#deadline) {
                    this.#fail(this.#lastError ?? new Error('Showcase demo did not become ready'));
                }
                return;
            }
        } catch (error) {
            // A ready check that throws means "not ready yet", not a terminal
            // failure. Only the loader failure and the deadline end loading.
            this.#lastError = error;
            if (Date.now() > this.#deadline) {
                this.#fail(error);
            }
            return;
        }
        this.#stopPolling();
        this.#state = 'ready';
        this.#settlePending('ready');
        this.#showLoading();
        if (this.#opened) {
            this.#signalDemo(false);
            void this.#begin();
        } else {
            // Prepared but unwatched: pause until the pad is stepped on.
            this.#signalDemo(true);
        }
    };
    #preload = () => {
        if (this.#state === 'ready') {
            return Promise.resolve('ready');
        }
        if (this.#state === 'disposed') {
            return Promise.resolve('failed');
        }
        if (this.#state !== 'loading') {
            this.#state = 'loading';
            this.#pending = {};
            this.#pending.promise = new Promise((resolve) => {
                this.#pending.resolve = resolve;
            });
            this.#startLoading();
        }
        return this.#pending.promise;
    };
    #startLoading() {
        this.#loading.textContent = navigator.language?.startsWith('ko') ? '시연 준비 중…' : 'Preparing the demo…';
        this.#showLoading();
        if (!this.#root.isConnected) {
            document.body.append(this.#root);
        }
        // Retry from a clean document so a failed demo restarts instead of
        // keeping its error screen resident.
        if (this.#frame.src && this.#frame.src !== 'about:blank') {
            this.#navigated = false;
            this.#frame.src = 'about:blank';
        }
        this.#deadline = Date.now() + 30000;
        this.#stopPolling();
        this.#timer = setInterval(this.#poll, 100);
        this.#poll();
    }
    #hide() {
        this.#root.style.setProperty('visibility', 'hidden', 'important');
        this.#root.inert = true;
    }
    #open = (connection) => {
        if (connection.surface !== 'panel' || connection.action !== 'showcase') {
            throw new TypeError('Expected a live Community showcase');
        }
        connection.signal.throwIfAborted();
        connection.onClose(connection.requestReturn);
        connection.onDeactivate(async () => {
            this.#opened = false;
            this.#hide();
            if (this.#state === 'ready') {
                this.#signalDemo(true);
            }
            await this.#endDemo();
        });
        const ON_KEY = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                void connection.requestReturn();
            }
        };
        document.addEventListener('keydown', ON_KEY, { signal: connection.signal });
        if (!this.#root.isConnected) {
            document.body.append(this.#root);
        }
        this.#root.style.setProperty('visibility', 'visible', 'important');
        this.#root.inert = false;
        this.#opened = true;
        if (this.#state === 'loading' && (!this.#frame.src || this.#frame.src === 'about:blank')) {
            this.#deadline = Date.now() + 30000;
        }
        // The panel itself is ready the moment it is shown, like a game-owned
        // panel. A preloaded demo is already playing; one still loading fills
        // in behind the caption, and a failed preload retries now.
        connection.ready();
        if (this.#state === 'ready') {
            this.#signalDemo(false);
            void this.#begin();
        } else {
            void this.#preload();
        }
    };
    #dispose = async () => {
        if (this.#state === 'disposed') {
            return;
        }
        this.#state = 'disposed';
        this.#opened = false;
        this.#settlePending('failed');
        this.#stopPolling();
        try {
            await this.#endDemo();
        } finally {
            this.#root.remove();
        }
    };
}
