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
    if (typeof durableObjectBase !== 'function' || !binding || !Array.isArray(origins) || !origins.length) {
        throw new TypeError('Invalid matchmaking adapter options');
    }
    const ALLOWED = new Set(origins);
    function rejection(request) {
        if (new URL(request.url).pathname !== path) {
            return new Response('Not found', { status: 404 });
        }
        if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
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
            const REJECTION = rejection(request);
            if (REJECTION) {
                return REJECTION;
            }
            const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
            SERVER.accept();
            this.matchmaker.connect(SERVER);
            return new Response(null, { status: 101, webSocket: CLIENT });
        }
    }
    const WORKER = {
        fetch(request, env) {
            const REJECTION = rejection(request);
            if (REJECTION) {
                return REJECTION;
            }
            const NAMESPACE = env[binding];
            return NAMESPACE.get(NAMESPACE.idFromName(selectPool(request, env))).fetch(request);
        },
    };
    return { worker: WORKER, MatchmakingPool };
}
