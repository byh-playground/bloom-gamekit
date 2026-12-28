import { createScenario } from './scenario.js';
import { mountScenarioFrame } from './frame-lifecycle.js';

// Presentation host only. The consumer owns its real gameplay simulation, commands and scene data.
// An isolated same-origin frame prevents showcase commands from entering the playable session.

class ShowcaseHost {
    static element(name, className = '', label = '') {
        const NODE = document.createElement(name);
        if (className) {
            NODE.className = className;
        }
        if (label) {
            NODE.textContent = label;
        }
        return NODE;
    }

    static sendKey(win, code, down) {
        const KEY =
            code === 'Space'
                ? ' '
                : code.startsWith('Key')
                  ? code.slice(3).toLowerCase()
                  : code.startsWith('Digit')
                    ? code.slice(5)
                    : code;
        const EVENT = new win.KeyboardEvent(down ? 'keydown' : 'keyup', {
            bubbles: true,
            cancelable: true,
            code,
            key: KEY,
            repeat: false,
        });
        win.document.dispatchEvent(EVENT);
    }

    static point(win, selector, phase, u = 0.5, v = 0.5) {
        const TARGET = win.document.querySelector(selector);
        if (!TARGET) {
            return false;
        }
        const BOUNDS = TARGET.getBoundingClientRect();
        if (!BOUNDS.width || !BOUNDS.height) {
            return false;
        }
        const X = BOUNDS.left + BOUNDS.width * u;
        const Y = BOUNDS.top + BOUNDS.height * v;
        const EVENT = new win.PointerEvent(phase, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: 71,
            pointerType: 'mouse',
            isPrimary: true,
            button: 0,
            buttons: phase === 'pointerup' ? 0 : 1,
            clientX: X,
            clientY: Y,
        });
        TARGET.dispatchEvent(EVENT);
        return true;
    }

    static execute(win, event, custom) {
        if (event.action === 'chapter') {
            return true;
        }
        if (event.action === 'custom') {
            return custom ? custom(event.name, win) !== false : true;
        }
        if (event.action === 'click') {
            const TARGET = win.document.querySelector(event.selector);
            if (!TARGET || TARGET.disabled) {
                return false;
            }
            TARGET.click();
            return true;
        }
        if (event.action === 'select') {
            const TARGET = win.document.querySelector(event.selector);
            if (!TARGET) {
                return false;
            }
            TARGET.value = event.value;
            TARGET.dispatchEvent(new win.Event('input', { bubbles: true }));
            TARGET.dispatchEvent(new win.Event('change', { bubbles: true }));
            return true;
        }
        if (event.action === 'key') {
            ShowcaseHost.sendKey(win, event.code, event.down);
            return true;
        }
        if (event.action === 'pointer') {
            return ShowcaseHost.point(win, event.selector, event.phase, event.u, event.v);
        }
        if (event.action === 'draw') {
            const TARGET = win.document.querySelector(event.selector);
            if (!TARGET) {
                return false;
            }
            const SHAPE = event.shape || 'circle';
            const TOTAL = SHAPE === 'line' ? 18 : 48;
            for (let index = 0; index <= TOTAL; index++) {
                const T = index / TOTAL;
                const U = SHAPE === 'line' ? 0.24 + T * 0.5 : 0.51 + Math.cos(T * Math.PI * 2) * 0.1;
                const V = SHAPE === 'line' ? 0.6 - T * 0.26 : 0.47 + Math.sin(T * Math.PI * 2) * 0.14;
                const PHASE = index === 0 ? 'pointerdown' : index === TOTAL ? 'pointerup' : 'pointermove';
                if (!ShowcaseHost.point(win, event.selector, PHASE, U, V)) {
                    return false;
                }
            }
            return true;
        }
        return true;
    }

    static style() {
        const TAG = document.createElement('style');
        TAG.textContent = `
    /* Match the Bounko film-like introduction: gameplay is the entire scene, not a boxed preview. */
    .bloom-showcase-link{min-height:44px;min-width:44px;touch-action:manipulation;cursor:pointer;border:1px solid currentColor;border-radius:10px;background:transparent;color:inherit;padding:10px 18px;font:inherit;font-weight:700;opacity:.95}
    .bloom-showcase-link:hover{opacity:1;filter:brightness(1.15)}
    #bloom-showcase{position:fixed;z-index:2147483000;inset:0;display:block;overflow:hidden;background:#071920;color:#e9fff9;font-family:system-ui,-apple-system,"Malgun Gothic",sans-serif;isolation:isolate}
    #bloom-showcase[hidden]{display:none!important}
    #bloom-showcase *{box-sizing:border-box}
    .bloom-showcase-shell{position:absolute;inset:0;width:100%;height:100%;overflow:hidden}
    .bloom-showcase-stage{position:absolute;inset:0;overflow:hidden;background:#091b20}
    .bloom-showcase-stage iframe{display:block;width:100%;height:100%;border:0;pointer-events:none}
    .bloom-showcase-stage::after{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:linear-gradient(180deg,#071920d9 0%,#0719206c 13%,transparent 34%,transparent 53%,#07192070 78%,#071920dd 100%)}
    .bloom-showcase-head{position:absolute;z-index:2;top:0;left:0;right:0;display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:calc(16px + env(safe-area-inset-top,0px)) 20px 14px;pointer-events:none}
    .bloom-showcase-name{padding-top:8px;font-size:clamp(11px,1.4vw,14px);font-weight:800;letter-spacing:.12em;color:#a0e8db;text-shadow:0 2px 12px #061922}
    .bloom-showcase-controls{display:flex;gap:8px;align-items:center;pointer-events:auto}
    .bloom-showcase-controls button,.bloom-showcase-actions button{min-height:44px;min-width:44px;padding:9px 14px;border:1px solid #99ddd94d;border-radius:10px;background:#0d2834dc;color:#e2fff8;font:inherit;font-size:12px;font-weight:700;cursor:pointer;touch-action:manipulation;backdrop-filter:blur(8px)}
    .bloom-showcase-controls button:hover,.bloom-showcase-actions button:hover{filter:brightness(1.16)}
    .bloom-showcase-foot{position:absolute;z-index:2;right:0;bottom:0;left:0;display:grid;justify-items:center;gap:10px;padding:56px clamp(18px,4vw,56px) calc(15px + env(safe-area-inset-bottom,0px));background:linear-gradient(transparent,#071920d9 48%,#071920ec);text-align:center;pointer-events:none}
    .bloom-showcase-caption{max-width:min(980px,100%)}
    .bloom-showcase-caption h2{margin:0 0 8px;font-size:clamp(27px,4.7vw,52px);font-weight:900;letter-spacing:-.045em;line-height:1.13;text-shadow:0 2px 20px #061922}
    .bloom-showcase-caption p{margin:0;font-size:clamp(12px,1.5vw,15px);color:#b2ddd3;line-height:1.5;text-shadow:0 1px 12px #061922}
    .bloom-showcase-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;pointer-events:auto}
    .bloom-showcase-actions .bloom-showcase-play{min-width:160px;border-color:#a5f3bc;background:#a5f3bc;color:#102d30;font-size:15px;font-weight:850;backdrop-filter:none}
    .bloom-showcase-track{width:100%;height:3px;margin-top:7px;overflow:hidden;border-radius:3px;background:#244b53}
    .bloom-showcase-track span{display:block;width:0;height:100%;background:#99fbd6;transition:width .08s linear}
    .bloom-showcase-time{font-size:10px;font-weight:600;color:#a5c8be;font-variant-numeric:tabular-nums}
    #bloom-showcase[data-chapter=final] .bloom-showcase-caption h2{font-size:clamp(45px,10vw,86px);letter-spacing:-.065em}
    #bloom-showcase button:focus-visible{outline:3px solid #a5f3bc;outline-offset:3px}
    @media(max-width:450px){.bloom-showcase-head{padding-left:14px;padding-right:14px}.bloom-showcase-name{max-width:44%;font-size:10px;letter-spacing:.04em}.bloom-showcase-controls{gap:5px}.bloom-showcase-controls button{padding:8px 10px;font-size:11px}.bloom-showcase-foot{padding-left:17px;padding-right:17px}}
    @media(max-height:540px){.bloom-showcase-head{padding-top:calc(5px + env(safe-area-inset-top,0px));padding-bottom:4px}.bloom-showcase-foot{gap:4px;padding-top:18px;padding-bottom:calc(5px + env(safe-area-inset-bottom,0px))}.bloom-showcase-caption h2{margin-bottom:2px;font-size:clamp(20px,3.5vw,33px)}.bloom-showcase-caption p{font-size:11px}.bloom-showcase-actions button{min-height:40px;padding:7px 12px}.bloom-showcase-track{margin-top:2px}}
    @media(prefers-reduced-motion:reduce){.bloom-showcase-track span{transition:none}}
    `;
        document.head.append(TAG);
        return TAG;
    }
}

const DEMO_PARAMETER = 'showcaseDemo';
const ROUTE = '#/showcase';
// The host's own controls in each supported language. Chapter captions come from the consumer's timeline.
const TEXT = Object.freeze({
    ko: Object.freeze({
        dialog: (title) => title + ' 소개',
        name: (title) => title + ' · 플레이 소개',
        frame: (title) => title + ' 격리된 실제 플레이',
        launch: '▶ 소개 보기',
        launchLabel: (title) => title + ' 플레이 소개 보기',
        controls: '소개 재생 제어',
        pause: '일시정지',
        resume: '이어 보기',
        close: '닫기',
        play: '직접 플레이',
        replay: '다시 보기',
        heading: '실제 플레이 소개',
        preparing: '게임을 준비하는 중입니다.',
        time: (elapsed, total) => elapsed + ' / ' + total + '초',
        ended: '소개가 끝났습니다. 바로 플레이하거나 다시 볼 수 있습니다.',
        failed: '소개를 실행하지 못했습니다',
        loadFailed: '소개 게임을 불러오지 못했습니다',
        readyTimeout: '실제 게임 준비 시간이 초과되었습니다',
    }),
    en: Object.freeze({
        dialog: (title) => title + ' introduction',
        name: (title) => title + ' · Gameplay intro',
        frame: (title) => title + ' isolated live gameplay',
        launch: '▶ Watch intro',
        launchLabel: (title) => 'Watch the ' + title + ' gameplay intro',
        controls: 'Intro playback controls',
        pause: 'Pause',
        resume: 'Resume',
        close: 'Close',
        play: 'Play now',
        replay: 'Watch again',
        heading: 'Live gameplay intro',
        preparing: 'Getting the game ready.',
        time: (elapsed, total) => elapsed + ' / ' + total + 's',
        ended: 'The intro has ended. Play now or watch it again.',
        failed: 'The intro could not run',
        loadFailed: 'The intro game could not be loaded',
        readyTimeout: 'The live game took too long to get ready',
    }),
});

export function installShowcase(...args) {
    return new Showcase().open(...args);
}
class Showcase {
    #title;
    #locale;
    #launcher;
    #timeline;
    #durationMs;
    #readyTimeoutMs;
    #custom;
    #ready;
    #t;
    #css;
    #root;
    #viewport;
    #heading;
    #subtitle;
    #progress;
    #time;
    #pauseButton;
    #launchButton;
    #frame;
    #frameScope;
    #runner;
    #focus;
    #previousUrl;
    #held;
    #restored;
    #observer;
    open({
        title,
        locale,
        launcher,
        timeline,
        durationMs = 27000,
        readyTimeoutMs = 15000,
        playSelector,
        custom,
        ready = () => true,
    } = {}) {
        const OWNER = this;
        this.#title = title;
        this.#locale = locale;
        this.#launcher = launcher;
        this.#timeline = timeline;
        this.#durationMs = durationMs;
        this.#readyTimeoutMs = readyTimeoutMs;
        this.#custom = custom;
        this.#ready = ready;

        if (new URLSearchParams(location.search).get(DEMO_PARAMETER) === '1') {
            return null;
        }
        if (
            !this.#title ||
            !this.#launcher ||
            !Array.isArray(this.#timeline) ||
            this.#durationMs < 1000 ||
            !Object.hasOwn(TEXT, this.#locale)
        ) {
            throw new TypeError('showcase configuration');
        }
        this.#t = TEXT[this.#locale];
        this.#css = ShowcaseHost.style();
        this.#root = ShowcaseHost.element('section');
        this.#root.id = 'bloom-showcase';
        this.#root.hidden = true;
        this.#root.setAttribute('role', 'dialog');
        this.#root.setAttribute('aria-modal', 'true');
        this.#root.setAttribute('aria-label', this.#t.dialog(this.#title));
        this.#root.innerHTML = `
       <div class="bloom-showcase-shell">
         <div class="bloom-showcase-stage" data-viewport></div>
         <header class="bloom-showcase-head"><strong class="bloom-showcase-name"></strong>
           <nav class="bloom-showcase-controls" aria-label="${this.#t.controls}">
             <button type="button" data-action="pause">${this.#t.pause}</button>
             <button type="button" data-action="close">${this.#t.close}</button>
           </nav>
         </header>
         <footer class="bloom-showcase-foot">
           <div class="bloom-showcase-caption"><h2 data-copy>${this.#t.heading}</h2><p data-sub role="status" aria-live="polite">${this.#t.preparing}</p></div>
           <div class="bloom-showcase-actions">
             <button class="bloom-showcase-play" type="button" data-action="play">${this.#t.play}</button>
             <button type="button" data-action="replay">${this.#t.replay}</button>
           </div>
           <div class="bloom-showcase-track" aria-hidden="true"><span data-progress></span></div>
           <small class="bloom-showcase-time" data-time></small>
         </footer>
       </div>`;
        document.body.append(this.#root);

        this.#viewport = this.#pick('[data-viewport]');
        const NAME = this.#pick('.bloom-showcase-name');
        this.#heading = this.#pick('[data-copy]');
        this.#subtitle = this.#pick('[data-sub]');
        this.#progress = this.#pick('[data-progress]');
        this.#time = this.#pick('[data-time]');
        this.#pauseButton = this.#pick('[data-action=pause]');
        NAME.textContent = this.#t.name(this.#title);
        this.#launchButton = ShowcaseHost.element('button', 'bloom-showcase-link', this.#t.launch);
        this.#launchButton.type = 'button';
        this.#launchButton.setAttribute('aria-label', this.#t.launchLabel(this.#title));
        this.#frame = null;
        this.#frameScope = null;
        this.#runner = null;
        this.#focus = null;
        this.#previousUrl = null;
        this.#held = new Set();
        this.#restored = [];

        this.#launchButton.onclick = () => this.#open(true);
        this.#pick('[data-action=close]').onclick = () => this.#stop();
        this.#pick('[data-action=replay]').onclick = () => {
            if (this.#isOpen()) {
                void this.#mount().catch((error) => {
                    this.#subtitle.textContent = String(error.message || error);
                });
            }
        };
        this.#pauseButton.onclick = () => {
            if (!this.#runner) {
                return;
            }
            if (this.#runner.state === 'playing') {
                this.#runner.pause();
            } else if (this.#runner.state === 'paused') {
                this.#runner.play();
            }
            this.#pauseButton.textContent = this.#runner.state === 'playing' ? this.#t.pause : this.#t.resume;
        };
        this.#pick('[data-action=play]').onclick = () => {
            this.#stop();
            const TARGET = playSelector && document.querySelector(playSelector);
            if (TARGET && !TARGET.disabled) {
                TARGET.click();
            } else {
                this.#launchButton.focus({ preventScroll: true });
            }
        };

        document.addEventListener('keydown', this.#onKey, true);
        window.addEventListener('popstate', this.#syncRoute);
        window.addEventListener('hashchange', this.#syncRoute);
        this.#observer = new MutationObserver(() => this.#attach());

        this.#observer.observe(document.body, { subtree: true, childList: true });
        this.#attach();
        queueMicrotask(this.#syncRoute);
        return {
            open: this.#openAction,
            close: this.#stop,
            dispose: this.#dispose,
            get active() {
                return OWNER.#isOpen();
            },
        };
    }
    #pick(s) {
        return this.#root.querySelector(s);
    }
    #isOpen() {
        return !this.#root.hidden;
    }
    #contentWindow() {
        return this.#frame?.contentWindow || null;
    }
    #restoreBackground() {
        for (const [NODE, VALUE] of this.#restored) {
            NODE.inert = VALUE;
        }
        this.#restored = [];
    }
    #destroy() {
        this.#runner?.dispose();
        this.#runner = null;
        const WIN = this.#contentWindow();
        if (WIN && WIN.document) {
            for (const CODE of this.#held) {
                ShowcaseHost.sendKey(WIN, CODE, false);
            }
        }
        this.#held = new Set();
        this.#frameScope?.dispose();
        this.#frameScope = null;
        this.#frame = null;
        this.#viewport.replaceChildren();
    }
    #stop = (clearRoute = true) => {
        if (!this.#isOpen()) {
            return;
        }
        this.#destroy();
        this.#root.hidden = true;
        this.#restoreBackground();
        if (clearRoute && location.hash === ROUTE) {
            history.replaceState(null, '', this.#previousUrl || location.pathname + location.search);
        }
        this.#focus?.focus?.({ preventScroll: true });
        this.#focus = null;
        window.dispatchEvent(new Event('bloom-showcase-closed'));
    };
    #mount = async () => {
        const OWNER = this;
        this.#destroy();
        this.#root.dataset.chapter = 'opening';
        this.#heading.textContent = this.#t.heading;
        this.#subtitle.textContent = this.#t.preparing;
        this.#time.textContent = this.#t.time(0, Math.ceil(this.#durationMs / 1000));
        this.#progress.style.width = '0%';
        this.#pauseButton.textContent = this.#t.pause;
        const INTRO_URL = new URL(location.href);
        INTRO_URL.searchParams.set(DEMO_PARAMETER, '1');
        // The isolated demo never reads the page's saved language choice, so it is told the host's language
        // (the GameKit i18n request parameter).
        INTRO_URL.searchParams.set('lang', this.#locale);
        INTRO_URL.hash = '';
        const NEXT_SCOPE = mountScenarioFrame({
            container: this.#viewport,
            src: INTRO_URL.href,
            timeoutMs: this.#readyTimeoutMs,
            timeoutAfterLoad: true,
            loadMessage: this.#t.loadFailed,
            timeoutMessage: this.#t.readyTimeout,
            configure(next) {
                next.title = OWNER.#t.frame(OWNER.#title);
                next.tabIndex = -1;
                next.allow = 'autoplay';
            },
            async prepare({ frame: next, loaded, signal }) {
                await loaded;
                while (!signal.aborted) {
                    try {
                        if ((0, OWNER.#ready)(next.contentWindow)) {
                            return;
                        }
                    } catch {
                        /* Optional readiness probes may throw before the game loads. */
                    }
                    await new Promise((resolve) => {
                        const FINISH = () => {
                            cancelAnimationFrame(ID);
                            signal.removeEventListener('abort', FINISH);
                            resolve();
                        };
                        const ID = requestAnimationFrame(FINISH);
                        signal.addEventListener('abort', FINISH, { once: true });
                    });
                }
            },
        });
        this.#frameScope = NEXT_SCOPE;
        this.#frame = NEXT_SCOPE.frame;
        if (!(await NEXT_SCOPE.ready) || !this.#isOpen() || NEXT_SCOPE !== this.#frameScope) {
            return;
        }
        const WIN = this.#contentWindow();
        const QUEUE = [];
        this.#runner = createScenario({
            definition: {
                seed: 28101,
                tickRate: 30,
                endTick: Math.ceil((this.#durationMs * 30) / 1000),
                timeline: this.#timeline,
            },
            createRun() {
                return {
                    initialize({ events }) {
                        QUEUE.push(...events);
                    },
                    step({ events, timeMs }) {
                        QUEUE.push(...events);
                        for (let i = 0; i < QUEUE.length;) {
                            const EVENT = QUEUE[i];
                            if (EVENT.action === 'chapter') {
                                OWNER.#root.dataset.chapter = String(EVENT.index ?? 'scene');
                                OWNER.#heading.textContent = EVENT.title || OWNER.#title;
                                OWNER.#subtitle.textContent = EVENT.caption || '';
                                QUEUE.splice(i, 1);
                                continue;
                            }
                            if (ShowcaseHost.execute(WIN, EVENT, OWNER.#custom)) {
                                if (EVENT.action === 'key') {
                                    if (EVENT.down) {
                                        OWNER.#held.add(EVENT.code);
                                    } else {
                                        OWNER.#held.delete(EVENT.code);
                                    }
                                }
                                QUEUE.splice(i, 1);
                                continue;
                            }
                            if (timeMs - (EVENT.atMs || 0) > 6000) {
                                QUEUE.splice(i, 1);
                                continue;
                            }
                            break;
                        }
                    },
                    render({ timeMs }) {
                        const ELAPSED = Math.min(OWNER.#durationMs, timeMs);
                        OWNER.#time.textContent = OWNER.#t.time(
                            Math.floor(ELAPSED / 1000),
                            Math.ceil(OWNER.#durationMs / 1000),
                        );
                        OWNER.#progress.style.width = Math.min(100, (ELAPSED / OWNER.#durationMs) * 100) + '%';
                    },
                    pause() {
                        OWNER.#pauseButton.textContent = OWNER.#t.resume;
                    },
                    dispose() {
                        QUEUE.length = 0;
                    },
                };
            },
            onEnd() {
                if (!OWNER.#isOpen()) {
                    return;
                }
                OWNER.#root.dataset.chapter = 'final';
                OWNER.#heading.textContent = OWNER.#title;
                OWNER.#subtitle.textContent = OWNER.#t.ended;
                OWNER.#pauseButton.disabled = true;
            },
        });
        this.#pauseButton.disabled = false;
        this.#runner.play();
    };
    #open(viaButton) {
        if (this.#isOpen()) {
            return;
        }
        this.#previousUrl = viaButton ? location.href : location.pathname + location.search;
        this.#focus = viaButton ? this.#launchButton : document.activeElement;
        if (viaButton) {
            history.pushState(null, '', location.pathname + location.search + ROUTE);
        }
        this.#root.hidden = false;
        this.#restored = [...document.body.children]
            .filter((n) => n !== this.#root && n.tagName !== 'SCRIPT')
            .map((n) => [n, n.inert]);
        for (const [NODE] of this.#restored) {
            NODE.inert = true;
        }
        this.#pick('[data-action=close]').focus({ preventScroll: true });
        window.dispatchEvent(new Event('bloom-showcase-opened'));
        void this.#mount().catch((error) => {
            if (!this.#isOpen()) {
                return;
            }
            this.#root.dataset.chapter = 'error';
            this.#heading.textContent = this.#t.failed;
            this.#subtitle.textContent = String(error.message || error);
            console.warn('[BLOOM showcase]', error);
        });
    }
    #syncRoute = () => {
        if (location.hash === ROUTE) {
            if (!this.#isOpen()) {
                this.#open(false);
            }
        } else if (this.#isOpen()) {
            this.#stop(false);
        }
    };
    #onKey = (event) => {
        if (!this.#isOpen()) {
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopImmediatePropagation();
            this.#stop();
            return;
        }
        if (event.key !== 'Tab') {
            return;
        }
        const BUTTONS = [...this.#root.querySelectorAll('button:not(:disabled)')];
        const FIRST = BUTTONS[0],
            LAST = BUTTONS.at(-1);
        if (event.shiftKey && document.activeElement === FIRST) {
            event.preventDefault();
            LAST.focus();
        } else if (!event.shiftKey && document.activeElement === LAST) {
            event.preventDefault();
            FIRST.focus();
        }
    };
    #attach() {
        if (this.#launchButton.isConnected) {
            return;
        }
        const ANCHOR = document.querySelector(this.#launcher);
        if (ANCHOR && !ANCHOR.closest('#bloom-showcase')) {
            ANCHOR.insertAdjacentElement('afterend', this.#launchButton);
        }
    }
    #openAction = () => this.#open(true);
    #dispose = () => {
        this.#stop();
        this.#observer.disconnect();
        document.removeEventListener('keydown', this.#onKey, true);
        window.removeEventListener('popstate', this.#syncRoute);
        window.removeEventListener('hashchange', this.#syncRoute);
        this.#launchButton.remove();
        this.#root.remove();
        this.#css.remove();
    };
}
