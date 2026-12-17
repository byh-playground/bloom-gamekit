import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ROOM = 'star-links-fixture';
const ARGS = process.argv.slice(2);
const METRICS = ARGS.includes('--metrics');
const SIZE_ARGS = ARGS.filter((arg) => arg !== '--metrics');
const PLAYER_COUNT = Number(SIZE_ARGS[0] ?? (METRICS ? 30 : 5));
assert(SIZE_ARGS.length <= 1, 'Usage: region-host-links.browser.mjs [5|30] [--metrics]');
const METRICS_TPS = 20;
const METRICS_DURATION_MS = 4000;
const METRICS_DRAIN_MS = 250;
const METRICS_HEADER_BYTES = 16;
const METRICS_BYTES_PER_PLAYER = 8;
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

async function measureSteadyStar(context, pages) {
    const PRIMARY = pages.get('primary');
    const PEERS = PLAYERS.slice(1);
    const OPTIONS = {
        peerIds: PEERS,
        tps: METRICS_TPS,
        durationMs: METRICS_DURATION_MS,
        payloadBytes: METRICS_HEADER_BYTES + METRICS_BYTES_PER_PLAYER * PLAYER_COUNT,
    };
    const EXPECTED = (OPTIONS.tps * OPTIONS.durationMs) / 1000;
    await Promise.all(
        PEERS.map((id) => pages.get(id).evaluate((settings) => globalThis.starFixture.startCounter(settings), OPTIONS)),
    );

    const CDP = await context.newCDPSession(PRIMARY);
    async function taskDurationMs() {
        const { metrics: METRICS } = await CDP.send('Performance.getMetrics');
        const SECONDS = METRICS.find(({ name }) => name === 'TaskDuration')?.value;
        assert(Number.isFinite(SECONDS), 'DevTools TaskDuration is required');
        return SECONDS * 1000;
    }
    try {
        await CDP.send('Performance.enable');
        const SENT_BEFORE = await PRIMARY.evaluate((ids) => globalThis.starFixture.outbound(ids), PEERS);
        const TASK_BEFORE = await taskDurationMs();
        const WALL_START = performance.now();
        const SOURCE = await PRIMARY.evaluate((options) => globalThis.starFixture.broadcast(options), OPTIONS);
        const WALL_MS = performance.now() - WALL_START;
        const MAIN_MS = (await taskDurationMs()) - TASK_BEFORE;
        await new Promise((done) => setTimeout(done, METRICS_DRAIN_MS));
        const SENT_AFTER = await PRIMARY.evaluate((ids) => globalThis.starFixture.outbound(ids), PEERS);

        const RESULTS = await Promise.all(
            PEERS.map(async (id, index) => {
                const COUNTER = await pages.get(id).evaluate(() => globalThis.starFixture.counter());
                const BYTES = SENT_AFTER[index] - SENT_BEFORE[index];
                return {
                    id,
                    ...COUNTER,
                    backlogAfterDrain: Math.max(0, EXPECTED - COUNTER.applied),
                    outboundBytes: BYTES,
                };
            }),
        );
        const WORST = RESULTS.reduce(
            (worst, result) => ({
                backlogAtArrival: Math.max(worst.backlogAtArrival, result.worstBacklogAtArrival),
                backlogAfterDrain: Math.max(worst.backlogAfterDrain, result.backlogAfterDrain),
            }),
            { backlogAtArrival: 0, backlogAfterDrain: 0 },
        );
        const OUTBOUND = RESULTS.reduce((total, result) => total + result.outboundBytes, 0);
        console.log(
            JSON.stringify({
                kind: 'steady-native-star-metrics',
                environment:
                    'one Chromium instance/machine; actual RTC channels, no consumer simulation, Cloudflare, or remote clients',
                rate: {
                    targetTicksPerSecond: OPTIONS.tps,
                    windowMs: OPTIONS.durationMs,
                    additionalDrainMs: METRICS_DRAIN_MS,
                },
                workload: {
                    tabs: PLAYER_COUNT,
                    peers: PEERS.length,
                    payloadBytes: OPTIONS.payloadBytes,
                    controlChannel: 'ordered/reliable',
                },
                mainThread: {
                    metric: 'Chrome DevTools TaskDuration',
                    activeMs: MAIN_MS,
                    wallMs: WALL_MS,
                    activeFraction: MAIN_MS / WALL_MS,
                },
                countdown: {
                    expectedPerPeer: EXPECTED,
                    hostTicksSent: SOURCE.ticks,
                    hostRejectedSends: SOURCE.rejected,
                    worst: WORST,
                },
                outbound: {
                    metric: 'RTCDataChannelStats.bytesSent control data only',
                    applicationBytes: OUTBOUND,
                    wallKbitPerSec: (OUTBOUND * 8) / WALL_MS,
                },
                perPeer: RESULTS,
            }),
        );
        assert.equal(SOURCE.ticks, EXPECTED);
        assert.equal(SOURCE.rejected, 0);
        assert.equal(WORST.backlogAfterDrain, 0);
        assert(
            RESULTS.every(
                ({ applied, duplicates, outboundBytes }) =>
                    applied === EXPECTED && duplicates === 0 && outboundBytes === EXPECTED * OPTIONS.payloadBytes,
            ),
        );
    } finally {
        await CDP.detach();
    }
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
                    let counter;
                    function absoluteNow() {
                        return performance.timeOrigin + performance.now();
                    }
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
                        startCounter({ tps, durationMs, payloadBytes }) {
                            const STATE = { applied: 0, duplicates: 0, worstBacklogAtArrival: 0 };
                            const SEEN = new Set();
                            const DROP = LINKS.peer('primary').transport.subscribe((bytes) => {
                                if (bytes.length !== payloadBytes || bytes[4] !== 83) {
                                    return;
                                }
                                const VIEW = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
                                const SEQUENCE = VIEW.getUint32(0);
                                if (SEEN.has(SEQUENCE)) {
                                    STATE.duplicates++;
                                    return;
                                }
                                SEEN.add(SEQUENCE);
                                STATE.applied++;
                                const ELAPSED = absoluteNow() - VIEW.getFloat64(8);
                                const DUE = Math.min((durationMs * tps) / 1000, Math.floor((ELAPSED * tps) / 1000) + 1);
                                STATE.worstBacklogAtArrival = Math.max(
                                    STATE.worstBacklogAtArrival,
                                    DUE - STATE.applied,
                                );
                            });
                            counter = { state: STATE, drop: DROP };
                        },
                        counter() {
                            counter.drop();
                            return counter.state;
                        },
                        async outbound(peerIds) {
                            return Promise.all(
                                peerIds.map(async (peerId) => {
                                    const STATS = await LINKS.peer(peerId).peerConnection.getStats();
                                    const CHANNEL = [...STATS.values()].find(
                                        ({ type, label }) => type === 'data-channel' && label === 'control',
                                    );
                                    if (!Number.isFinite(CHANNEL?.bytesSent)) {
                                        throw new Error('RTC outbound application counter unavailable for ' + peerId);
                                    }
                                    return CHANNEL.bytesSent;
                                }),
                            );
                        },
                        async broadcast({ peerIds, tps, durationMs, payloadBytes }) {
                            const OUTPUTS = peerIds.map((id) => LINKS.peer(id).transport);
                            const BYTES = new Uint8Array(payloadBytes);
                            const VIEW = new DataView(BYTES.buffer);
                            const TOTAL = (durationMs * tps) / 1000;
                            const START = performance.now();
                            const ABSOLUTE_START = performance.timeOrigin + START;
                            BYTES[4] = 83;
                            // Byte 5 remains zero; production transport uses the ordered control channel.
                            let rejected = 0;
                            let ticks = 0;
                            while (ticks < TOTAL) {
                                const ELAPSED = performance.now() - START;
                                const DUE = Math.min(TOTAL, Math.floor((ELAPSED * tps) / 1000) + 1);
                                while (ticks < DUE) {
                                    VIEW.setUint32(0, ++ticks);
                                    VIEW.setFloat64(8, ABSOLUTE_START);
                                    for (const OUTPUT of OUTPUTS) {
                                        if (!OUTPUT.send(BYTES)) {
                                            rejected++;
                                        }
                                    }
                                }
                                const NEXT = ticks < TOTAL ? (ticks * 1000) / tps : durationMs;
                                await new Promise((done) =>
                                    setTimeout(done, Math.max(0, NEXT - (performance.now() - START))),
                                );
                            }
                            return { ticks, rejected };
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
    if (METRICS) {
        await measureSteadyStar(CONTEXT, PAGES);
    }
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
