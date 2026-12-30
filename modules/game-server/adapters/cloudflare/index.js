import { createRelayRuntime } from '../../relay-runtime.js';

// This is the only bundle that knows Cloudflare routing and WebSocketPair.
// The DurableObject base and game-specific room policy are supplied by the entrypoint.
export function createCloudflareRelayAdapter(...args) {
    return new CloudflareRelayAdapter().open(...args);
}
class CloudflareRelayAdapter {
    #healthPath;
    #socketPath;
    #worker;
    open({
        durableObjectBase,
        binding,
        selectRoom,
        createCore,
        readHealth,
        tickMs,
        healthPath = '/health',
        socketPath = '/multiplayer',
        onError = () => {},
        schedule,
        cancel,
    } = {}) {
        const OWNER = this;
        this.#healthPath = healthPath;
        this.#socketPath = socketPath;

        if (
            typeof durableObjectBase !== 'function' ||
            !binding ||
            typeof selectRoom !== 'function' ||
            typeof createCore !== 'function' ||
            typeof readHealth !== 'function'
        ) {
            throw new TypeError('Invalid Cloudflare relay adapter options');
        }

        class Room extends durableObjectBase {
            constructor(ctx, env) {
                super(ctx, env);
                this.runtime = createRelayRuntime({
                    createCore: () => createCore(env),
                    tickMs,
                    onError,
                    schedule,
                    cancel,
                });
            }

            fetch(request) {
                const PATH = new URL(request.url).pathname;
                if (!OWNER.#isRoute(PATH)) {
                    return new Response('Not found', { status: 404 });
                }
                if (request.method !== 'GET') {
                    return new Response('GET required', { status: 405 });
                }
                if (PATH === OWNER.#healthPath) {
                    try {
                        const HEALTH = readHealth(this.runtime.inspect(), this.env);
                        return OWNER.#healthResponse(HEALTH, HEALTH.available ? 200 : 503);
                    } catch {
                        return OWNER.#healthResponse({ available: false }, 503);
                    }
                }
                if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
                    return new Response('WebSocket required', { status: 426 });
                }
                let server;
                try {
                    if (!readHealth(this.runtime.inspect(), this.env).available) {
                        return new Response('Relay unavailable', { status: 503 });
                    }
                    const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
                    server = SERVER;
                    server.accept();
                    this.runtime.connect(server);
                    return new Response(null, { status: 101, webSocket: CLIENT });
                } catch {
                    try {
                        server?.close(1011, 'Relay unavailable');
                    } catch {
                        // The core may already have closed the peer.
                    }
                    return new Response('Relay unavailable', { status: 503 });
                }
            }
        }

        this.#worker = {
            fetch(request, env) {
                if (!OWNER.#isRoute(new URL(request.url).pathname)) {
                    return new Response('Not found', { status: 404 });
                }
                const NAMESPACE = env[binding];
                const LOCATION = selectRoom(request, env);
                const ID = NAMESPACE.idFromName(LOCATION.name);
                const STUB = LOCATION.locationHint
                    ? NAMESPACE.get(ID, { locationHint: LOCATION.locationHint })
                    : NAMESPACE.get(ID);
                return STUB.fetch(request);
            },
        };
        return { Room, worker: this.#worker };
    }
    #isRoute(path) {
        return path === this.#healthPath || path === this.#socketPath;
    }
    #healthResponse(body, status) {
        return Response.json(body, {
            status,
            headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
        });
    }
}

export { createCloudflareGroupMatchmakingAdapter, createCloudflareMatchmakingAdapter } from './matchmaking.js';
