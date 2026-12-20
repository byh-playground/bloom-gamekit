import { createOneToOneMatchmaker } from '../../matchmaker.js';

// Route one shared endpoint to an authoritative matchmaking pool. Origin is not identity.
export function createCloudflareMatchmakingAdapter({
    durableObjectBase,
    binding,
    origins,
    path = '/matchmaking',
    selectPool = () => 'matchmaking-v1',
    ...options
}) {
    if (
        typeof durableObjectBase !== 'function' ||
        !binding ||
        !Array.isArray(origins) ||
        !origins.length
    ) {
        throw new TypeError('Invalid matchmaking adapter options');
    }
    const ALLOWED = new Set(origins);
    const STATUS_PATH = `${path}/status`;
    function rejection(request, pathname) {
        if (pathname !== path && pathname !== STATUS_PATH) {
            return new Response('Not found', { status: 404 });
        }
        if (pathname === STATUS_PATH && request.method !== 'GET') {
            return new Response('GET required', { status: 405, headers: { Allow: 'GET' } });
        }
        if (
            pathname === path &&
            (request.method !== 'GET' ||
                request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
        ) {
            return new Response('WebSocket required', { status: 426 });
        }
        if (!ALLOWED.has(request.headers.get('origin'))) {
            return new Response('Origin not allowed', { status: 403 });
        }
        return null;
    }

    class MatchmakingPool extends durableObjectBase {
        constructor(ctx, env) {
            super(ctx, env);
            this.matchmaker = createOneToOneMatchmaker(options);
        }
        fetch(request) {
            const REQUEST_URL = new URL(request.url);
            const REJECTION = rejection(request, REQUEST_URL.pathname);
            if (REJECTION) {
                return REJECTION;
            }
            if (REQUEST_URL.pathname === STATUS_PATH) {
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
    const WORKER = {
        fetch(request, env) {
            const REJECTION = rejection(request, new URL(request.url).pathname);
            if (REJECTION) {
                return REJECTION;
            }
            const NAMESPACE = env[binding];
            return NAMESPACE.get(NAMESPACE.idFromName(selectPool(request, env))).fetch(request);
        },
    };
    return { worker: WORKER, MatchmakingPool };
}
