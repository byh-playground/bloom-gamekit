import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ROOM = 'star-links-fixture';
const PLAYER_COUNT = Number(process.argv[2] ?? 5);
assert([5, 30].includes(PLAYER_COUNT), 'Use 5 or 30 clients');
const PLAYERS = ['primary', 'standby', ...Array.from({ length: PLAYER_COUNT - 2 }, (_, i) => 'client-' + i)];
const SURVIVORS = PLAYERS.slice(1);
const ROOTS = PLAYERS.slice(0, 2);
const PAGES = new Map();
const PAIRS = new Set();
const SERVER = createServer(async (request, response) => {
    try {
        const PATH = new URL(request.url, 'http://localhost').pathname;
        if (PATH === '/') {
            return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>');
        }
        const FILE = resolve(ROOT, '.' + PATH);
        if (FILE.startsWith(resolve(ROOT) + sep) && FILE.endsWith('.js')) {
            const CODE = await readFile(FILE);
            return response.writeHead(200, { 'content-type': 'text/javascript' }).end(CODE);
        }
    } catch {
        // A missing fixture module fails the page's import.
    }
    response.writeHead(404).end();
});
await new Promise((done) => SERVER.listen(0, '127.0.0.1', done));

function expected(id, players, roots) {
    return (roots.includes(id) ? players : roots).filter((peer) => peer !== id).sort();
}

async function verifyTopology(players, roots) {
    await Promise.all(
        players.map(async (id) => {
            const PAGE = PAGES.get(id);
            const PEERS = expected(id, players, roots);
            try {
                await PAGE.waitForFunction(
                    (peers) => peers.every((peer) => globalThis.starFixture.links.peer(peer)),
                    PEERS,
                    { timeout: 18000, polling: 40 },
                );
            } catch (error) {
                const ERRORS = await PAGE.evaluate(() => globalThis.starFixture.errors);
                throw new Error('Native WebRTC link not ready for ' + id + ': ' + JSON.stringify(ERRORS), {
                    cause: error,
                });
            }
            assert.deepEqual(await PAGE.evaluate(() => globalThis.starFixture.links.readyIds().sort()), PEERS);
        }),
    );
}

let browser;
try {
    browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
        args: [
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--allow-loopback-in-peer-connection',
        ],
    });
    const CONTEXT = await browser.newContext();
    const URL = `http://127.0.0.1:${SERVER.address().port}/`;
    for (const ID of PLAYERS) {
        PAGES.set(ID, await CONTEXT.newPage());
    }
    await Promise.all(
        PLAYERS.map(async (id) => {
            const PAGE = PAGES.get(id);
            await PAGE.exposeBinding('starSend', async (source, { to, message }) => {
                // The fixture binds identity to the admitted tab, not a caller-supplied `from`.
                assert.equal(source.page, PAGE);
                assert(PLAYERS.includes(to) && to !== id);
                assert(ROOTS.includes(id) || ROOTS.includes(to), 'Signaling on any mesh edge is forbidden');
                PAIRS.add([id, to].sort().join('/'));
                const TARGET = PAGES.get(to);
                if (TARGET && !TARGET.isClosed()) {
                    await TARGET.evaluate((event) => globalThis.starFixture.deliver(event), {
                        from: id,
                        to,
                        message,
                    });
                }
            });
            await PAGE.goto(URL);
            await PAGE.evaluate(
                async ({ id, roomId }) => {
                    const { createRegionHostLinks: CREATE_LINKS } =
                        await import('/modules/transport/region-host-links.js');
                    const RECEIVERS = new Map();
                    const QUEUES = new Map();
                    const ERRORS = [];
                    const MESSAGES = [];
                    const LINKS = CREATE_LINKS({
                        roomId,
                        localPlayerId: id,
                        rtcConfig: { iceServers: [] },
                        onError: (remoteId, error) => ERRORS.push([remoteId, error.message]),
                        signalerFor({ remoteId }) {
                            return {
                                id,
                                send: (to, message) => globalThis.starSend({ to, message }),
                                subscribe(callback) {
                                    RECEIVERS.set(remoteId, callback);
                                    for (const EVENT of QUEUES.get(remoteId) ?? []) {
                                        callback(EVENT);
                                    }
                                    QUEUES.delete(remoteId);
                                    return () => RECEIVERS.delete(remoteId);
                                },
                                close() {
                                    RECEIVERS.delete(remoteId);
                                    QUEUES.delete(remoteId);
                                },
                            };
                        },
                    });
                    let remembered;
                    globalThis.starFixture = {
                        links: LINKS,
                        errors: ERRORS,
                        messages: MESSAGES,
                        deliver(event) {
                            const RECEIVE = RECEIVERS.get(event.from);
                            if (RECEIVE) {
                                RECEIVE(event);
                            } else {
                                const QUEUE = QUEUES.get(event.from) ?? [];
                                QUEUE.push(event);
                                QUEUES.set(event.from, QUEUE);
                            }
                        },
                        remember(peerId, receive = false) {
                            remembered = LINKS.peer(peerId);
                            if (receive) {
                                remembered.transport.subscribe((bytes) => MESSAGES.push([...bytes]));
                            }
                        },
                        samePeer(peerId) {
                            return remembered === LINKS.peer(peerId) && remembered?.transport?.state === 'open';
                        },
                    };
                },
                { id, roomId: ROOM },
            );
        }),
    );

    const INITIAL = {
        group: { id: ROOM, players: PLAYERS, hostId: ROOTS[0], hostKind: 'player', epoch: 0 },
        standbyId: ROOTS[1],
    };
    assert(
        (
            await Promise.all(
                PLAYERS.map((id) =>
                    PAGES.get(id).evaluate((value) => globalThis.starFixture.links.reconcile(value), INITIAL),
                ),
            )
        ).every(Boolean),
    );
    await verifyTopology(PLAYERS, ROOTS);
    assert.equal(PAIRS.size, 2 * PLAYER_COUNT - 3);
    const [PRIMARY, STANDBY, CLIENT] = PLAYERS.map((id) => PAGES.get(id));
    await CLIENT.evaluate(() => globalThis.starFixture.remember('standby', true));
    await STANDBY.evaluate(() => globalThis.starFixture.remember('client-0'));
    await PRIMARY.close();
    const PROMOTED = { group: { ...INITIAL.group, hostId: 'standby', epoch: 1 }, standbyId: null };
    assert(
        (
            await Promise.all(
                SURVIVORS.map((id) =>
                    PAGES.get(id).evaluate(
                        ({ assignment, online }) => globalThis.starFixture.links.reconcile(assignment, online),
                        { assignment: PROMOTED, online: SURVIVORS },
                    ),
                ),
            )
        ).every(Boolean),
    );
    await verifyTopology(SURVIVORS, ['standby']);
    assert.equal(await CLIENT.evaluate(() => globalThis.starFixture.samePeer('standby')), true);
    assert.equal(await STANDBY.evaluate(() => globalThis.starFixture.samePeer('client-0')), true);
    assert.equal(
        await STANDBY.evaluate(() =>
            globalThis.starFixture.links.peer('client-0').transport.send(Uint8Array.of(19, 31)),
        ),
        true,
    );
    await CLIENT.waitForFunction(() => globalThis.starFixture.messages.length === 1, null, { timeout: 5000 });
    assert.deepEqual(await CLIENT.evaluate(() => globalThis.starFixture.messages), [[19, 31]]);
    console.log(
        `${PLAYER_COUNT} Chromium tabs: ${PAIRS.size} expected WebRTC edges only; standby reused its exact peer on both ends and delivered a binary control payload. Local scripted identity-bound signaling, no Cloudflare or external devices.`,
    );
} finally {
    await browser?.close();
    await new Promise((done) => SERVER.close(done));
}
