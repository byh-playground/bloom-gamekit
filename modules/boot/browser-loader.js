class BootBrowserLoaderSession {
    #lifetime;
    #preloads;
    #retries;
    #imports;
    #failure;
    start() {
        const OWNER = this;

        // This file is copied verbatim into games as a classic script. Loading starts
        // immediately when called: callers load during a loading screen, so there is
        // no background/idle scheduling to defer work onto gameplay frames.
        // Inject before the entry links. Native modulepreload keeps the exact release
        // URL, import map and SRI; no blob execution, cache busting or document reload.
        this.#lifetime = new AbortController();
        const OPTIONS = { capture: true, signal: this.#lifetime.signal };
        this.#preloads = new Map();
        this.#retries = new Map();
        this.#imports = new Map();
        this.#failure = null;

        // Preparation of an entry graph without evaluating it. Starts immediately;
        // a later importGame of the same entry reuses the fetched graph.

        document.addEventListener('load', this.#settle, OPTIONS);
        document.addEventListener('error', this.#settle, OPTIONS);
        window.addEventListener(
            'pagehide',
            (event) => {
                if (event.persisted) {
                    return;
                }
                this.#lifetime.abort();
                for (const READY of this.#preloads.values()) {
                    READY.resolve();
                }
            },
            OPTIONS,
        );
        window.BloomGameLoader = Object.freeze({
            importGame: this.#importGame,
            preload: this.#preload,
            reportFailure: this.#reportFailure,
            get failure() {
                return OWNER.#failure;
            },
        });

        return;
    }
    #reportFailure = (error) => {
        if (this.#failure || this.#lifetime.signal.aborted) {
            return;
        }
        this.#failure = error instanceof Error ? error : new Error(String(error));
        window.dispatchEvent(new CustomEvent('bloom-game-load-error', { detail: this.#failure }));
        if (window.top !== window) {
            return;
        }
        // A broken initial script may not have mounted the game's own error UI.
        const ALERT = document.createElement('div');
        ALERT.setAttribute('role', 'alert');
        ALERT.dataset.gamekitLoadError = '';
        ALERT.style.cssText =
            'position:fixed;inset:auto 8px 24px;z-index:2147483647;text-align:center;background:#201c28;color:white;padding:12px';
        const BUTTON = document.createElement('button');
        const KO = document.documentElement.lang.startsWith('ko');
        ALERT.append(KO ? '게임 파일을 불러오지 못했어요. ' : 'Game files could not be loaded. ');
        BUTTON.textContent = KO ? '다시 시도' : 'Retry';
        BUTTON.onclick = () => location.reload();
        ALERT.append(BUTTON);
        (document.body ?? document.documentElement).append(ALERT);
    };
    #transient(url) {
        // A successful transfer followed by an error (e.g. SRI or MIME) is fatal.
        const STATUS = performance.getEntriesByName(url, 'resource').at(-1)?.responseStatus;
        return STATUS === 0 || STATUS === 408 || STATUS === 429 || (STATUS >= 500 && STATUS < 600);
    }
    #watch(link) {
        if (!this.#preloads.has(link.href)) {
            let resolve;
            const PROMISE = new Promise((done) => {
                resolve = done;
            });
            const READY = { promise: PROMISE, resolve };
            this.#preloads.set(link.href, READY);
        }
        return this.#preloads.get(link.href);
    }
    #settle = (event) => {
        const NODE = event.target;
        const LINK = NODE instanceof HTMLLinkElement && NODE.rel === 'modulepreload';
        const BOOT = NODE instanceof HTMLScriptElement && NODE.hasAttribute('data-gamekit-boot') && NODE.src;
        if (!LINK && !BOOT) {
            return;
        }
        const URL = LINK ? NODE.href : NODE.src;
        if (event.type === 'load') {
            if (LINK) {
                this.#watch(NODE).resolve();
            }
            return;
        }
        const KEY = (LINK ? 'preload:' : 'boot:') + URL;
        const RETRY = this.#retries.get(KEY);
        if (RETRY && NODE !== RETRY) {
            return;
        }
        if (!RETRY && this.#transient(URL)) {
            const NEXT = document.createElement(LINK ? 'link' : 'script');
            for (const { name: NAME, value: VALUE } of NODE.attributes) {
                NEXT.setAttribute(NAME, VALUE);
            }
            if (NODE.nonce) {
                NEXT.nonce = NODE.nonce;
            }
            this.#retries.set(KEY, NEXT);
            NODE.replaceWith(NEXT);
            return;
        }
        this.#reportFailure(new Error('Game resource failed: ' + URL));
        if (LINK) {
            this.#watch(NODE).resolve();
        }
    };
    async #activate(url) {
        this.#lifetime.signal.throwIfAborted();
        // A split entry can import its shared chunks immediately. Resolve their
        // in-flight retries first, without evaluating any module before activation.
        const LINKS = Array.from(document.querySelectorAll('link[rel="modulepreload"]')).filter(
            (link) => link.href === url || link.hasAttribute('data-gamekit-preload'),
        );
        if (LINKS[0]?.relList.supports('modulepreload')) {
            await Promise.all(LINKS.map((link) => this.#watch(link).promise));
        }
        this.#lifetime.signal.throwIfAborted();
        if (this.#failure) {
            throw this.#failure;
        }
        try {
            return await import(url);
        } catch (error) {
            // A dependency or evaluation may already have changed game state. Never replay it.
            this.#reportFailure(error);
            throw error;
        }
    }
    #importGame = (url) => {
        const ENTRY = new URL(url, document.baseURI);
        if (ENTRY.origin !== location.origin || ENTRY.hash) {
            return Promise.reject(new Error('Invalid game entry'));
        }
        if (!this.#imports.has(ENTRY.href)) {
            this.#imports.set(ENTRY.href, this.#activate(ENTRY.href));
        }
        return this.#imports.get(ENTRY.href);
    };
    #preload = (url) => {
        const ENTRY = new URL(url, document.baseURI);
        if (ENTRY.origin !== location.origin || ENTRY.hash) {
            return Promise.reject(new Error('Invalid game entry'));
        }
        let link = document.querySelector(`link[rel="modulepreload"][href="${ENTRY.href}"]`);
        if (!link) {
            link = document.createElement('link');
            link.rel = 'modulepreload';
            link.href = ENTRY.href;
            link.dataset.gamekitPreload = '';
            document.head.append(link);
        }
        return this.#watch(link).promise;
    };
}

new BootBrowserLoaderSession().start();
