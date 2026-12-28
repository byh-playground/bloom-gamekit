import { createOneToOneMatchmaker } from '../../matchmaker.js';

// Route one shared endpoint to an authoritative matchmaking pool. Origin is not identity.
export function createCloudflareMatchmakingAdapter(options, ...args) {
    return new CloudflareMatchmakingAdapter().open(options, ...args);
}
class CloudflareMatchmakingAdapter {
    #path;
    #allowed;
    #statusPath;
    #worker;
    open({
        durableObjectBase,
        binding,
        origins,
        path = '/matchmaking',
        selectPool = () => 'matchmaking-v1',
        ...options
    }) {
        const OWNER = this;
        this.#path = path;

        if (typeof durableObjectBase !== 'function' || !binding || !Array.isArray(origins) || !origins.length) {
            throw new TypeError('Invalid matchmaking adapter options');
        }
        this.#allowed = new Set(origins);
        this.#statusPath = `${this.#path}/status`;

        class MatchmakingPool extends durableObjectBase {
            constructor(ctx, env) {
                super(ctx, env);
                this.matchmaker = createOneToOneMatchmaker(options);
            }
            fetch(request) {
                const REQUEST_URL = new URL(request.url);
                const REJECTION = OWNER.#rejection(request, REQUEST_URL.pathname);
                if (REJECTION) {
                    return REJECTION;
                }
                if (REQUEST_URL.pathname === OWNER.#statusPath) {
                    const WAITING = this.matchmaker.hasWaiting({
                        gameCode: REQUEST_URL.searchParams.get('gameCode'),
                        version: REQUEST_URL.searchParams.get('version'),
                        mode: REQUEST_URL.searchParams.get('mode') ?? undefined,
                    });
                    const HEADERS = {
                        'Access-Control-Allow-Origin': request.headers.get('origin'),
                        'Cache-Control': 'no-store',
                        Vary: 'Origin',
                    };
                    return WAITING === null
                        ? new Response('Invalid queue', { status: 400, headers: HEADERS })
                        : Response.json({ waiting: WAITING }, { headers: HEADERS });
                }
                const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
                SERVER.accept();
                this.matchmaker.connect(SERVER);
                return new Response(null, { status: 101, webSocket: CLIENT });
            }
        }
        this.#worker = {
            fetch(request, env) {
                const REJECTION = OWNER.#rejection(request, new URL(request.url).pathname);
                if (REJECTION) {
                    return REJECTION;
                }
                const NAMESPACE = env[binding];
                return NAMESPACE.get(NAMESPACE.idFromName(selectPool(request, env))).fetch(request);
            },
        };
        return { worker: this.#worker, MatchmakingPool };
    }
    #rejection(request, pathname) {
        if (pathname !== this.#path && pathname !== this.#statusPath) {
            return new Response('Not found', { status: 404 });
        }
        if (pathname === this.#statusPath && request.method !== 'GET') {
            return new Response('GET required', { status: 405, headers: { Allow: 'GET' } });
        }
        if (
            pathname === this.#path &&
            (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
        ) {
            return new Response('WebSocket required', { status: 426 });
        }
        if (!this.#allowed.has(request.headers.get('origin'))) {
            return new Response('Origin not allowed', { status: 403 });
        }
        return null;
    }
}
