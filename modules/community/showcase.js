function localized(value) {
    const TEXT = typeof value === 'string' ? value : value?.[navigator.language?.startsWith('ko') ? 'ko' : 'en'];
    if (typeof TEXT !== 'string' || !TEXT.trim()) {
        throw new TypeError('Expected a showcase caption');
    }
    return TEXT;
}

// The nested, noninteractive game owns its real demonstration and releases all of
// its workers and GPU resources when the panel closes. The hall shell stays live.
export function openCommunityShowcase(connection, { src, title, tips, ready, start }) {
    if (
        connection.surface !== 'panel' ||
        connection.action !== 'showcase' ||
        !Array.isArray(tips) ||
        tips.length === 0 ||
        typeof ready !== 'function' ||
        typeof src !== 'string' ||
        !src
    ) {
        throw new TypeError('Expected a live Community showcase');
    }
    const DEMO = new URL(src, location.href);
    if (DEMO.origin !== location.origin || DEMO.searchParams.has('bloomCommunity')) {
        throw new Error('Expected an isolated same-origin demo');
    }
    const CAPTION = localized(title);
    const LINES = tips.map(localized);
    const ROOT = document.createElement('dialog');
    ROOT.dataset.communityShowcase = '';
    ROOT.setAttribute('aria-label', CAPTION);
    ROOT.style.cssText =
        'position:fixed!important;inset:0!important;margin:0!important;border:0!important;padding:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;background:#101c2f!important;color:#fff!important;overflow:hidden!important;display:block!important;box-sizing:border-box!important';
    const SURFACE = document.createElement('div');
    ROOT.append(SURFACE);
    const SHADOW = SURFACE.attachShadow({ mode: 'open' });
    SHADOW.innerHTML = `<style>
        :host{display:grid;height:100%;grid-template-rows:minmax(0,1fr) auto;color:#f6f8ff;font:500 14px/1.45 system-ui,sans-serif;text-align:left;letter-spacing:normal}
        iframe{width:100%;height:100%;border:none;pointer-events:none;display:block;background:#101c2f}
        article{background:#162640;border-top:1px solid #ffffff30;padding:14px 18px;max-height:35vh;overflow:auto}
        h2{margin:0 0 8px;font-size:18px;color:#ffda88;line-height:1.3}
        ul{padding-left:18px;margin:0}li+li{margin-top:4px}li::marker{color:#80e2cb}
        @media(max-height:390px){article{padding:7px 13px;font-size:12px}h2{font-size:15px;margin-bottom:4px}}
    </style><iframe tabindex="-1" inert></iframe><article><h2></h2><ul></ul></article>`;
    SHADOW.querySelector('h2').textContent = CAPTION;
    const LIST = SHADOW.querySelector('ul');
    for (const LINE of LINES) {
        const ITEM = document.createElement('li');
        ITEM.textContent = LINE;
        LIST.append(ITEM);
    }
    const FRAME = SHADOW.querySelector('iframe');
    FRAME.title = CAPTION;
    const SIGNAL = connection.signal;
    SIGNAL.throwIfAborted();
    let animation, cleanup;
    connection.onClose(connection.requestReturn);
    connection.onDeactivate(async () => {
        cancelAnimationFrame(animation);
        try {
            await cleanup?.();
        } finally {
            ROOT.close();
            ROOT.remove();
        }
    });
    ROOT.addEventListener(
        'cancel',
        (event) => {
            event.preventDefault();
            void connection.requestReturn();
        },
        { signal: SIGNAL },
    );
    async function poll() {
        if (SIGNAL.aborted) {
            return;
        }
        try {
            const DEMO_WINDOW = FRAME.contentWindow;
            const FAILURE = DEMO_WINDOW?.BloomGameLoader?.failure;
            if (FAILURE) {
                throw FAILURE;
            }
            if (!DEMO_WINDOW || DEMO_WINDOW.location.href === 'about:blank' || !ready(DEMO_WINDOW)) {
                animation = requestAnimationFrame(poll);
                return;
            }
            const DISPOSE = await start?.(FRAME.contentWindow);
            if (SIGNAL.aborted) {
                await DISPOSE?.();
                return;
            }
            cleanup = DISPOSE;
            connection.ready();
        } catch (error) {
            if (!SIGNAL.aborted) {
                console.error(error);
                connection.fail('쇼케이스를 시작하지 못했어요.');
            }
        }
    }
    FRAME.src = DEMO.href;
    document.body.append(ROOT);
    ROOT.showModal();
    animation = requestAnimationFrame(poll);
}
