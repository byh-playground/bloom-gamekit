import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createOneToOneMatchmaker } from '../index.js';

export function attachMatchmakingEndpoint(server, options1, ...args) {
    return new MatchmakingEndpoint().open(server, options1, ...args);
}
class MatchmakingEndpoint {
    #server;
    #origins;
    #matchmaker;
    #websockets;
    open(server, { origins, ...options }) {
        const OWNER = this;
        this.#server = server;
        this.#origins = origins;

        this.#matchmaker = createOneToOneMatchmaker(options);
        this.#websockets = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });

        this.#server.on('upgrade', this.#upgrade);
        return {
            get size() {
                return OWNER.#matchmaker.size;
            },
            close: this.#close,
        };
    }
    #upgrade = (request, socket, head) => {
        if (request.url !== '/matchmaking' || !this.#origins.includes(request.headers.origin)) {
            socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            return;
        }
        this.#websockets.handleUpgrade(request, socket, head, (peer) => this.#matchmaker.connect(peer));
    };
    #close = () => {
        this.#server.off('upgrade', this.#upgrade);
        this.#matchmaker.close();
        this.#websockets.close();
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
