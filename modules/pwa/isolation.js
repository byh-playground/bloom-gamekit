class Isolation {
    /** Wait for a capable controller and return an optional, one-use reload action. */
    static async preparePwaIsolationReload({ timeoutMs = 3000 } = {}) {
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
            throw new RangeError('A positive finite PWA isolation timeout is required');
        }
        if (
            typeof window === 'undefined' ||
            window.self !== window.top ||
            globalThis.crossOriginIsolated ||
            typeof MessageChannel !== 'function'
        ) {
            return null;
        }
        let container;
        try {
            container = navigator.serviceWorker;
        } catch {
            // A restricted browsing context can deny access to the container.
            return null;
        }
        if (!container) {
            return null;
        }
        return new Promise((resolve) => {
            let controller = null;
            let channel = null;
            const TIMER = setTimeout(() => finish(null), timeoutMs);

            function finish(action) {
                clearTimeout(TIMER);
                container.removeEventListener('controllerchange', query);
                channel?.port1.close();
                resolve(action);
            }

            function query() {
                const CURRENT = container.controller;
                if (CURRENT === controller) {
                    return;
                }
                controller = CURRENT;
                channel?.port1.close();
                channel = null;
                if (!CURRENT) {
                    return;
                }
                const CHANNEL = new MessageChannel();
                channel = CHANNEL;
                CHANNEL.port1.onmessage = ({ data }) => {
                    if (
                        CHANNEL !== channel ||
                        CURRENT !== container.controller ||
                        data?.capability !== ISOLATION_CAPABILITY
                    ) {
                        return;
                    }
                    let scope;
                    try {
                        scope = new URL(data.scope);
                    } catch {
                        // An invalid reply is not a capability acknowledgement.
                        return;
                    }
                    const KEY = `${ISOLATION_CAPABILITY}:${scope.pathname}`;
                    if (
                        scope.origin !== location.origin ||
                        (location.pathname !== scope.pathname &&
                            location.pathname !== new URL('index.html', scope).pathname)
                    ) {
                        return;
                    }
                    try {
                        if (sessionStorage.getItem(KEY) !== null) {
                            finish(null);
                            return;
                        }
                    } catch {
                        // Without the tab guard an automatic reload cannot be bounded.
                        finish(null);
                        return;
                    }
                    finish(() => {
                        if (CURRENT !== container.controller || globalThis.crossOriginIsolated) {
                            return false;
                        }
                        try {
                            if (sessionStorage.getItem(KEY) !== null) {
                                return false;
                            }
                            sessionStorage.setItem(KEY, '1');
                            location.reload();
                            return true;
                        } catch {
                            return false;
                        }
                    });
                };
                try {
                    CURRENT.postMessage(ISOLATION_CAPABILITY, [CHANNEL.port2]);
                } catch {
                    // A controller being replaced may no longer accept messages.
                    CHANNEL.port1.close();
                    CHANNEL.port2.close();
                    channel = null;
                }
            }

            container.addEventListener('controllerchange', query);
            query();
        });
    }
}
const PREPARE_PWA_ISOLATION_RELOAD = Isolation.preparePwaIsolationReload;
export { PREPARE_PWA_ISOLATION_RELOAD as preparePwaIsolationReload };
export const ISOLATION_CAPABILITY = 'bloom-pwa:isolation-capability:1';
