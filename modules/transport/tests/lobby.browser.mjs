import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { launchBrowser, serveRepository } from '../../rollback/scripts/browser-helpers.mjs';
import { createOneToOneMatchmaker, createGroupMatchmaker } from '../../../dist/game-server.js';

const GAME = 'sample-multiplayer-game-with-long-name';
const DUELS = createOneToOneMatchmaker({ games: [GAME] });
const GROUPS = createGroupMatchmaker({ profiles: [{ gameCode: GAME, capacity: 3, countdownMs: 0 }] });
const QUEUE = new WebSocketServer({ port: 0, host: '127.0.0.1' });
await once(QUEUE, 'listening');
let admissions = 0;
QUEUE.on('connection', (socket, request) => {
    admissions++;
    (request.url === '/group' ? GROUPS : DUELS).connect(socket, { playerId: 'p' + admissions });
});
const SERVER = await serveRepository({ indexPath: '/modules/transport/tests/room-browser.html' });
const BROWSER = await launchBrowser();
try {
    const PAGE = await BROWSER.newPage({
        viewport: { width: 360, height: 780 },
        isMobile: true,
        hasTouch: true,
        permissions: ['clipboard-read', 'clipboard-write'],
    });
    const ERRORS = [];
    PAGE.on('pageerror', (error) => ERRORS.push(error.message));
    await PAGE.goto('http://127.0.0.1:' + SERVER.address().port + '/modules/transport/tests/room-browser.html');
    await PAGE.evaluate(
        async ({ gameCode, endpoint }) => {
            document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1">';
            document.body.replaceChildren();
            const { mountMultiplayerLobby: MOUNT, createLocalSignaler: LOCAL } = await import('/dist/transport.js');
            window.rooms = [];
            window.lobbies = [];
            window.errors = [];
            window.connections = 0;
            window.mount = (playerCount, url = location.href) => {
                const ELEMENT = document.body.appendChild(document.createElement('div'));
                const LOBBY = MOUNT({
                    element: ELEMENT,
                    url,
                    gameCode,
                    version: '1.0.1',
                    playerCount,
                    matchmakingUrl: endpoint + (playerCount > 2 ? '/group' : ''),
                    roomOptions: {
                        rtcConfig: { iceServers: [] },
                        signalerFactory: (options) => {
                            window.connections++;
                            return LOCAL(options);
                        },
                    },
                    onMatch: (value) => window.rooms.push(value),
                    onError: (error) => window.errors.push(error.code),
                });
                window.lobbies.push(LOBBY);
            };
            window.resetLobby = () => {
                for (const LOBBY of window.lobbies.splice(0)) {
                    LOBBY.dispose();
                }
                for (const MATCH of window.rooms.splice(0)) {
                    MATCH.room.close();
                }
                document.body.replaceChildren();
            };
            window.mount(2);
        },
        { gameCode: GAME, endpoint: 'ws://127.0.0.1:' + QUEUE.address().port },
    );
    const CLICK = async (action, index = 0) =>
        PAGE.locator('[data-lobby-action="' + action + '"]')
            .nth(index)
            .tap({ timeout: 5000 });
    const VERIFY = async (count) => {
        await PAGE.waitForFunction((n) => window.rooms.length === n, count, { timeout: 18000 });
        assert.ok(
            await PAGE.evaluate((n) => {
                for (const LOBBY of window.lobbies) {
                    LOBBY.dispose();
                }
                return window.rooms.every(
                    ({ matchId, room, playerCount }) =>
                        matchId === window.rooms[0].matchId &&
                        playerCount === n &&
                        !room.closed &&
                        (n === 2 ? room.state === 'open' : room.transports.size === n - 1),
                );
            }, count),
            'room ownership transferred only after all peers connected',
        );
    };
    assert.equal(await PAGE.evaluate(() => window.connections), 0);
    assert.equal(admissions, 0);
    assert.equal(await PAGE.locator('button:visible').count(), 2);
    assert.ok(await PAGE.evaluate(() => document.body.scrollWidth <= innerWidth));
    await CLICK('invite');
    await CLICK('copy');
    const LINK = await PAGE.locator('[data-lobby-link]').inputValue();
    assert.ok(LINK.includes('#invite='));
    await PAGE.waitForFunction((link) => navigator.clipboard.readText().then((text) => text === link), LINK);
    await CLICK('cancel');
    assert.ok(await PAGE.locator('[data-lobby-state="idle"]').isVisible());
    await PAGE.evaluate((link) => {
        location.hash = new URL(link).hash;
    }, LINK);
    await PAGE.waitForFunction(() => !location.hash && document.querySelector('[data-lobby-state="joining"]'));
    const OPEN_COUNT = await PAGE.evaluate(() => window.connections);
    await PAGE.evaluate((link) => {
        location.hash = new URL(link).hash;
    }, LINK);
    await PAGE.waitForFunction(() => !location.hash);
    assert.equal(
        await PAGE.evaluate(() => window.connections),
        OPEN_COUNT,
        'a repeated link cannot replace a pending join',
    );
    await CLICK('cancel');
    await PAGE.evaluate((link) => {
        window.resetLobby();
        window.mount(2, link.replace('~default~', '~other~'));
        window.mount(2, link.replace(/~\d{13}~/, '~1000000000000~'));
        window.mount(2, link.replace('1.0.1', '1.0.0'));
        window.mount(3, link);
    }, LINK);
    assert.deepEqual(await PAGE.evaluate(() => window.errors.splice(0)), [
        'incompatible',
        'expired',
        'version',
        'incompatible',
    ]);
    assert.equal(await PAGE.locator('[data-lobby-state="error"]').count(), 4);
    for (const COUNT of [2, 3]) {
        await PAGE.evaluate((n) => {
            window.resetLobby();
            window.mount(n);
        }, COUNT);
        await CLICK('invite');
        await PAGE.evaluate((n) => {
            const URL_TEXT = document.querySelector('[data-lobby-link]').value;
            for (let i = 1; i < n; i++) {
                window.mount(n, URL_TEXT);
            }
        }, COUNT);
        await VERIFY(COUNT);
    }
    assert.equal(admissions, 0, 'neither links nor idle visits may touch the public matcher');
    for (const COUNT of [2, 3]) {
        await PAGE.evaluate((n) => {
            window.resetLobby();
            for (let i = 0; i < n; i++) {
                window.mount(n);
            }
        }, COUNT);
        for (let i = 0; i < COUNT; i++) {
            await CLICK('public', i);
        }
        await VERIFY(COUNT);
    }
    assert.equal(admissions, 5);
    assert.deepEqual(
        await PAGE.evaluate(() => {
            window.resetLobby();
            return window.errors;
        }),
        [],
    );
    assert.deepEqual(ERRORS, []);
    console.log(
        'Mobile lobby: idle, copy, cancellation, invalid links, private and public WebRTC duels and groups passed.',
    );
} finally {
    await BROWSER.close();
    DUELS.close();
    GROUPS.close();
    QUEUE.close();
    SERVER.close();
}
