import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chromium } from 'playwright';
import { attachMatchmakingEndpoint } from '../scripts/matchmaking-serve.mjs';

const BUNDLE = await readFile(new URL('../../../dist/transport.js', import.meta.url));
const SERVER = createServer((request, response) => {
    if (request.url === '/transport.js') {
        response.writeHead(200, { 'content-type': 'application/javascript' }).end(BUNDLE);
    } else {
        response
            .writeHead(200, { 'content-type': 'text/html' })
            .end('<title>Matchmaking scenario</title>');
    }
});
SERVER.listen(0, '127.0.0.1');
await once(SERVER, 'listening');
const ORIGIN = `http://127.0.0.1:${SERVER.address().port}`;
const ENDPOINT = attachMatchmakingEndpoint(SERVER, {
    games: ['numori', 'volley'],
    origins: [ORIGIN],
});
const BROWSER = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
    const PAGE = await BROWSER.newPage();
    await PAGE.goto(ORIGIN);
    const RESULT = await PAGE.evaluate(async (fullRtc) => {
        const {
            connectOneToOneMatch: CONNECT,
            createLocalSignaler: LOCAL_SIGNALER,
            createNostrRoom: INVITE_ROOM,
            findOneToOneRoom: FIND,
        } = await import('/transport.js');
        const URL = `ws://${location.host}/matchmaking`;
        const OPTIONS = { url: URL, gameCode: 'numori', version: 'v1' };
        const ROOM_OPTIONS = {
            signalerFactory: LOCAL_SIGNALER,
            rtcConfig: { iceServers: [] },
            collisionCheckMs: 0,
        };
        const LEGACY = await INVITE_ROOM({
            ...ROOM_OPTIONS,
            room: '1234',
            role: 'host',
            namespace: 'numori',
            version: 'v1',
        });
        const ABORT = new AbortController();
        const CANCELLED = FIND({
            ...OPTIONS,
            signal: ABORT.signal,
            onQueued() {
                ABORT.abort();
            },
        }).catch((error) => error.code);
        const CANCEL_RESULT = await CANCELLED;
        const [A, B] = await Promise.all([
            CONNECT({ ...OPTIONS, roomOptions: ROOM_OPTIONS }),
            CONNECT({ ...OPTIONS, roomOptions: ROOM_OPTIONS }),
        ]);
        try {
            const DEADLINE = performance.now() + 5000;
            while ((!A.room.peerId || !B.room.peerId) && performance.now() < DEADLINE) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
            let appDelivered = false;
            if (fullRtc) {
                await Promise.all([A.room.opened, B.room.opened]);
                const PACKET = new Promise((resolve) =>
                    B.room.app.subscribe((bytes) => resolve(bytes[0] === 42)),
                );
                A.room.app.send(Uint8Array.of(42));
                appDelivered = await PACKET;
            }
            return {
                cancelled: CANCEL_RESULT,
                sameMatch: A.matchId === B.matchId,
                sameRoom: A.room.room === B.room.room,
                actualRoles: [A.room.role, B.room.role].sort(),
                stableApi:
                    typeof A.room.reconnect === 'function' && typeof B.room.app.send === 'function',
                pairedSignaling: Boolean(A.room.peerId && B.room.peerId),
                manualInviteIsolated: LEGACY.peerId === null && !LEGACY.closed,
                appDelivered,
            };
        } finally {
            A.room.close();
            B.room.close();
            LEGACY.close();
        }
    }, process.env.GAMEKIT_MATCHMAKING_RTC === '1');
    assert.deepEqual(RESULT, {
        cancelled: 'cancelled',
        sameMatch: true,
        sameRoom: true,
        actualRoles: ['host', 'join'],
        stableApi: true,
        pairedSignaling: true,
        manualInviteIsolated: true,
        appDelivered: process.env.GAMEKIT_MATCHMAKING_RTC === '1',
    });
    assert.equal(ENDPOINT.size, 0);
    console.log(
        'Browser: automatic invite handoff to existing Room, peer discovery, manual room isolated PASS',
    );
} finally {
    await BROWSER.close();
    ENDPOINT.close();
    SERVER.close();
}
