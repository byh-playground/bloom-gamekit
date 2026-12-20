import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createOneToOneMatchmaker } from '../index.js';

export function attachMatchmakingEndpoint(server, { origins, ...options }) {
    const MATCHMAKER = createOneToOneMatchmaker(options);
    const WEBSOCKETS = new WebSocketServer({
        noServer: true,
        maxPayload: 2048,
        perMessageDeflate: false,
    });
    function upgrade(request, socket, head) {
        if (request.url !== '/matchmaking' || !origins.includes(request.headers.origin)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        WEBSOCKETS.handleUpgrade(request, socket, head, (peer) => MATCHMAKER.connect(peer));
    }
    server.on('upgrade', upgrade);
    return {
        get size() {
            return MATCHMAKER.size;
        },
        close() {
            server.off('upgrade', upgrade);
            MATCHMAKER.close();
            WEBSOCKETS.close();
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const SERVER = createServer((_request, response) => response.writeHead(404).end());
    const PORT = Number(process.env.PORT ?? 8788);
    const GAMES = (process.env.MATCHMAKING_GAMES ?? 'numori,foot-volleyball').split(',');
    const ORIGINS = (process.env.MATCHMAKING_ORIGINS ?? 'http://localhost:8080').split(',');
    const ENDPOINT = attachMatchmakingEndpoint(SERVER, { games: GAMES, origins: ORIGINS });
    SERVER.listen(PORT, '127.0.0.1', () => {
        console.log(`Matchmaking: ws://127.0.0.1:${PORT}/matchmaking (${GAMES.join(', ')})`);
    });
    for (const SIGNAL of ['SIGINT', 'SIGTERM']) {
        process.once(SIGNAL, () => {
            ENDPOINT.close();
            SERVER.close();
        });
    }
}
