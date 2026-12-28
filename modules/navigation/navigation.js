/** Hash screens only. The host owns validation, UI and game commands. */
export function createNavigation(...args) {
    return new Navigation().open(...args);
}
class Navigation {
    #host;
    #normalize;
    #subscribers;
    #disposed;
    #revision;
    #current;
    open({ window: host = globalThis.window, normalize = (route) => route } = {}) {
        this.#host = host;
        this.#normalize = normalize;

        if (!this.#host?.history || typeof this.#normalize !== 'function') {
            throw new TypeError('navigation host/normalize');
        }
        this.#subscribers = new Set();
        this.#disposed = false;
        this.#revision = 0;

        // The address always shows the canonical form of the current route. Only the hash is
        // rewritten, so search options such as `?preview=` and `?debug=1&scene=` survive.

        this.#current = this.#read();
        this.#write(this.#current, true);

        // A traversal can emit both events. Canonical equality delivers it exactly once.
        // A non-canonical address is replaced (never pushed) before subscribers run, so a
        // subscriber that navigates again still owns the final address. Restoration never
        // executes game commands.

        this.#host.addEventListener('popstate', this.#restore);
        this.#host.addEventListener('hashchange', this.#restore);
        return {
            navigate: this.#navigate,
            replace: this.#replace,
            back: this.#back,
            snapshot: this.#snapshot,
            subscribe: this.#subscribe,
            dispose: this.#dispose,
        };
    }
    #copy(route) {
        return {
            screen: route.screen,
            item: route.item,
            query: new URLSearchParams(route.query),
        };
    }
    #canonical(route) {
        const VALUE = (0, this.#normalize)(
            this.#copy({
                screen: route.screen || 'main',
                item: route.item ?? null,
                query: route.query,
            }),
        );
        return {
            screen: String(VALUE.screen || 'main'),
            item: VALUE.item == null ? null : String(VALUE.item),
            query: new URLSearchParams(VALUE.screen === 'main' ? '' : VALUE.query),
        };
    }
    #hash(route) {
        return route.screen === 'main'
            ? ''
            : '#/' +
                  encodeURIComponent(route.screen) +
                  (route.item ? '/' + encodeURIComponent(route.item) : '') +
                  (route.query.size ? '?' + route.query : '');
    }
    #read() {
        const RAW = this.#host.location.hash.replace(/^#\/?/, ''),
            SEPARATOR = RAW.indexOf('?');
        const PATH = SEPARATOR < 0 ? RAW : RAW.slice(0, SEPARATOR);
        const PARTS = PATH.split('/').map((part) => {
            try {
                return decodeURIComponent(part);
            } catch {
                return '';
            }
        });
        return this.#canonical({
            screen: PARTS[0],
            item: PARTS[1],
            query: SEPARATOR < 0 ? '' : RAW.slice(SEPARATOR + 1),
        });
    }
    #write(route, replace) {
        const URL_LOCAL = new URL(this.#host.location.href);
        URL_LOCAL.hash = this.#hash(route);
        if (URL_LOCAL.href !== this.#host.location.href) {
            this.#host.history[replace ? 'replaceState' : 'pushState'](this.#host.history.state, '', URL_LOCAL);
        }
    }
    #publish(next, source, force = false) {
        if (this.#disposed || (!force && this.#hash(next) === this.#hash(this.#current))) {
            return;
        }
        const PREVIOUS = this.#current,
            TOKEN = ++this.#revision;
        this.#current = next;
        for (const LISTENER of [...this.#subscribers]) {
            if (this.#disposed || TOKEN !== this.#revision) {
                break;
            }
            if (this.#subscribers.has(LISTENER)) {
                LISTENER(this.#copy(next), {
                    previous: this.#copy(PREVIOUS),
                    source,
                });
            }
        }
    }
    #move(route, replace, { force = false } = {}) {
        if (this.#disposed) {
            return;
        }
        const NEXT = this.#canonical(route);
        this.#write(NEXT, replace);
        this.#publish(NEXT, replace ? 'replace' : 'navigate', force);
    }
    #restore = () => {
        if (this.#disposed) {
            return;
        }
        const NEXT = this.#read();
        this.#write(NEXT, true);
        this.#publish(NEXT, 'history');
    };
    #navigate = (route, options) => this.#move(route, false, options);
    #replace = (route, options) => this.#move(route, true, options);
    #back = () => {
        if (!this.#disposed) {
            this.#host.history.back();
        }
    };
    #snapshot = () => this.#copy(this.#current);
    #subscribe = (listener, { immediate = false } = {}) => {
        if (typeof listener !== 'function') {
            throw new TypeError('navigation listener');
        }
        if (this.#disposed) {
            return () => {};
        }
        this.#subscribers.add(listener);
        if (immediate) {
            listener(this.#copy(this.#current), {
                previous: null,
                source: 'initial',
            });
        }
        return () => this.#subscribers.delete(listener);
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#host.removeEventListener('popstate', this.#restore);
        this.#host.removeEventListener('hashchange', this.#restore);
        this.#subscribers.clear();
    };
}
