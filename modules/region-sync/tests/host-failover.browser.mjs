import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { startWorkerdRegionAuthority } from './fixtures/workerd-region-authority.mjs';
import { createCloudflareRegionHostAuthority } from '../../game-server/adapters/cloudflare/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SCENARIOS = [
    { key: 'standby', bothHostsClose: false },
    { key: 'simultaneous-loss', bothHostsClose: true },
];
const PROFILES = [
    { key: 'clean', rttMs: 0, perLegJitterMs: [0] },
    { key: 'worker-200ms-jitter', rttMs: 200, perLegJitterMs: [0, 0, 20, -20, 50, -30, -20, 0] },
];
const DEFAULT_PLAYERS = 5;
const BASE_LEASE_MS = 900;
const DEFAULT_SAMPLES = 50;
const { values: CLI } = parseArgs({
    options: {
        benchmark: { type: 'boolean' },
        players: { type: 'string' },
        samples: { type: 'string' },
        profile: { type: 'string' },
        scenario: { type: 'string' },
        'sample-offset': { type: 'string' },
        'lease-ms': { type: 'string' },
        'verify-healthy': { type: 'boolean' },
        workerd: { type: 'boolean' },
    },
});
const PLAYER_COUNT = Number(CLI.players ?? DEFAULT_PLAYERS);
const SAMPLE_COUNT = Number(CLI.samples ?? DEFAULT_SAMPLES);
const SAMPLE_OFFSET = Number(CLI['sample-offset'] ?? 0);
const LEASE_MS = Number(CLI['lease-ms'] ?? BASE_LEASE_MS);
const MATCHED_SCENARIOS = SCENARIOS.filter(({ key }) => !CLI.scenario || CLI.scenario === key);
const MATCHED_PROFILES = PROFILES.filter(({ key }) => !CLI.profile || CLI.profile === key);
if (
    ![5, 30].includes(PLAYER_COUNT) ||
    !Number.isSafeInteger(SAMPLE_COUNT) ||
    SAMPLE_COUNT < 1 ||
    !Number.isSafeInteger(SAMPLE_OFFSET) ||
    SAMPLE_OFFSET < 0 ||
    !Number.isSafeInteger(LEASE_MS) ||
    LEASE_MS < 200 ||
    !MATCHED_SCENARIOS.length ||
    !MATCHED_PROFILES.length ||
    (!CLI.benchmark && Object.keys(CLI).some((key) => key !== 'workerd'))
) {
    throw new RangeError(
        'Benchmark expects --benchmark [--players 5|30] [--samples N] [--profile KEY] [--scenario KEY] [--sample-offset N] [--lease-ms N] [--verify-healthy] [--workerd]',
    );
}
const ROOM_ID = 'rtc-failover-test';
const RESERVE_GRACE_MS = 200;

function createFixtureStore() {
    let data = new Map();
    let pending = Promise.resolve();
    return {
        transaction(operation) {
            const RESULT = pending.then(async () => {
                const STAGED = new Map(data);
                const VALUE = await operation({
                    get: async (key) => structuredClone(STAGED.get(key)),
                    put: async (key, entry) => STAGED.set(key, structuredClone(entry)),
                });
                data = STAGED;
                return structuredClone(VALUE);
            });
            pending = RESULT.catch(() => {});
            return RESULT;
        },
    };
}

function mapPayloads(packet, convert) {
    return {
        ...packet,
        commands: packet.commands.map((command) => ({ ...command, payload: convert(command.payload) })),
    };
}

async function waitForRecovery(recover, until = performance.now() + 4000) {
    while (performance.now() < until) {
        const RESULT = await recover();
        if (RESULT.group) {
            return RESULT;
        }
        await new Promise((wait) => setTimeout(wait, 20));
    }
    throw new Error('Recovery did not grant an authority');
}

async function establishLink(host, guest, guestId, hostId) {
    const OFFER = await host.evaluate((peerId) => globalThis.rtcFixture.offer(peerId), guestId);
    const ANSWER = await guest.evaluate(
        ([peerId, description]) => globalThis.rtcFixture.answer(peerId, description),
        [hostId, OFFER],
    );
    await host.evaluate(
        ([peerId, description]) => globalThis.rtcFixture.finish(peerId, description),
        [guestId, ANSWER],
    );
    await Promise.all([
        host.waitForFunction((peerId) => globalThis.rtcFixture.isOpen(peerId), guestId, { timeout: 5000 }),
        guest.waitForFunction((peerId) => globalThis.rtcFixture.isOpen(peerId), hostId, { timeout: 5000 }),
    ]);
}

function createWorkerProfile(profile, sample) {
    const { rttMs: RTT, perLegJitterMs: JITTER } = profile;
    const CURSORS = new Map();
    async function delay(path) {
        if (!RTT) {
            return;
        }
        const CURSOR = CURSORS.get(path) ?? sample;
        CURSORS.set(path, CURSOR + 1);
        const MS = RTT / 2 + JITTER[CURSOR % JITTER.length];
        await new Promise((done) => setTimeout(done, MS));
    }
    return async (path, operation) => {
        await delay(path);
        const RESULT = await operation();
        await delay(path);
        return RESULT;
    };
}

async function verifyHealthyLease(profile) {
    const THROUGH_WORKER = createWorkerProfile(profile, 0);
    const AUTHORITY = createCloudflareRegionHostAuthority(createFixtureStore(), {
        clock: () => Math.floor(performance.now()),
        leaseMs: LEASE_MS,
        reserveGraceMs: RESERVE_GRACE_MS,
        fallbackHostId: 'worker',
    });
    await AUTHORITY.open({ id: ROOM_ID, hostId: 'primary', players: ['primary', 'standby', 'alice'] });
    await AUTHORITY.setStandby(0, 'standby');
    let checking = true;
    let probes = 0;
    const PROBES = (async () => {
        while (checking) {
            const OBSERVED = await THROUGH_WORKER('recover', () => AUTHORITY.recover(0, { standbyReadyId: 'standby' }));
            assert.equal(OBSERVED.status, 'active', 'healthy primary must not be demoted by Worker jitter');
            probes++;
            await new Promise((done) => setTimeout(done, 20));
        }
    })();
    const GAPS = [];
    let at = performance.now();
    try {
        for (let tick = 0; tick < 40; tick++) {
            const RESULT = await THROUGH_WORKER('commit', async () => {
                const NOW = performance.now();
                GAPS.push(Math.round(NOW - at));
                at = NOW;
                return AUTHORITY.commit('primary', {
                    version: 1,
                    groupId: ROOM_ID,
                    epoch: 0,
                    fromTick: tick,
                    toTick: tick + 1,
                    commands: [],
                });
            });
            assert.equal(RESULT.status, 'committed');
            await new Promise((done) => setTimeout(done, 50));
        }
    } finally {
        checking = false;
        await PROBES;
    }
    console.log(
        JSON.stringify({
            kind: 'healthy-lease',
            profile: profile.key,
            leaseMs: LEASE_MS,
            probes,
            maxWorkerCommitGapMs: Math.max(...GAPS),
            unexpectedPromotions: 0,
        }),
    );
}

function summarize(samplesMs) {
    const ORDERED = [...samplesMs].sort((left, right) => left - right);
    function percentile(p) {
        return ORDERED[Math.ceil(p * ORDERED.length) - 1];
    }
    return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: ORDERED.at(-1) };
}

async function withBrowserRoom(browser, url, bothHostsClose, { playerCount, profile, sample }) {
    const PLAYERS = [
        'primary',
        'standby',
        'alice',
        ...Array.from({ length: playerCount - 3 }, (_, i) => 'player-' + i),
    ];
    const THROUGH_WORKER = createWorkerProfile(profile, sample);
    const AUTHORITY = CLI.workerd
        ? await startWorkerdRegionAuthority({
              root: ROOT,
              leaseMs: LEASE_MS,
              reserveGraceMs: RESERVE_GRACE_MS,
              players: PLAYERS,
              roomId: ROOM_ID,
          })
        : createCloudflareRegionHostAuthority(createFixtureStore(), {
              clock: () => Math.floor(performance.now()),
              leaseMs: LEASE_MS,
              reserveGraceMs: RESERVE_GRACE_MS,
              fallbackHostId: 'worker',
          });
    const PAGES = new Map();
    const CONTEXT = await browser.newContext();
    try {
        for (const ID of PLAYERS) {
            PAGES.set(ID, await CONTEXT.newPage());
        }
        await Promise.all(
            PLAYERS.map(async (id) => {
                const PAGE = PAGES.get(id);
                await PAGE.exposeFunction('fixtureCommit', (packet) =>
                    THROUGH_WORKER('commit:' + id, () =>
                        AUTHORITY.commit(
                            id,
                            mapPayloads(packet, (payload) => Uint8Array.from(payload)),
                        ),
                    ),
                );
                await PAGE.exposeFunction('fixtureRead', async (tick) => {
                    const RECORD = await THROUGH_WORKER('read:' + id, () => AUTHORITY.readBatch(tick, id));
                    return (
                        RECORD && { group: RECORD.group, packet: mapPayloads(RECORD.packet, (payload) => [...payload]) }
                    );
                });
                PAGE.setDefaultTimeout(5000);
                await PAGE.goto(url);
                await PAGE.evaluate(async (roomId) => {
                    const {
                        createRecoverableRegionInputHost: CREATE_RECOVERABLE_REGION_INPUT_HOST,
                        createRecoverableRegionInputReplica: CREATE_RECOVERABLE_REGION_INPUT_REPLICA,
                    } = await import('/modules/region-sync/index.js');
                    const LINKS = new Map();
                    const RECEIVED = [];
                    const WORLD = [];
                    const REPLICA = CREATE_RECOVERABLE_REGION_INPUT_REPLICA({
                        roomId,
                        tick: 0,
                        readBatch: async (tick) => {
                            const RECORD = await globalThis.fixtureRead(tick);
                            for (const COMMAND of RECORD?.packet.commands ?? []) {
                                COMMAND.payload = Uint8Array.from(COMMAND.payload);
                            }
                            return RECORD;
                        },
                        step: ({ tick, commands }) => {
                            if (WORLD.length !== tick) {
                                throw new Error('Duplicate or missing tick');
                            }
                            WORLD.push(
                                commands.map(({ playerId, sequence, payload }) => [playerId, sequence, [...payload]]),
                            );
                        },
                    });
                    let host;
                    function bind(peer, channel) {
                        peer.channel = channel;
                        channel.addEventListener('message', ({ data }) => {
                            const PACKET = JSON.parse(data);
                            if (!host) {
                                throw new Error('Input arrived without active host role');
                            }
                            const TICK = host.submit(peer.id, PACKET.sequence, Uint8Array.from(PACKET.payload));
                            RECEIVED.push([peer.id, PACKET.sequence, TICK]);
                        });
                    }
                    function createPeer(id) {
                        const CONNECTION = new RTCPeerConnection({ iceServers: [] });
                        const PEER = { id, connection: CONNECTION };
                        LINKS.set(id, PEER);
                        CONNECTION.ondatachannel = ({ channel }) => bind(PEER, channel);
                        return PEER;
                    }
                    async function localDescription(connection, description) {
                        await connection.setLocalDescription(description);
                        if (connection.iceGatheringState !== 'complete') {
                            await new Promise((done, reject) => {
                                const TIMEOUT = setTimeout(() => {
                                    connection.removeEventListener('icegatheringstatechange', check);
                                    reject(new Error('No local ICE gathering completion for real Chromium RTC'));
                                }, 5000);
                                function check() {
                                    if (connection.iceGatheringState !== 'complete') {
                                        return;
                                    }
                                    connection.removeEventListener('icegatheringstatechange', check);
                                    clearTimeout(TIMEOUT);
                                    done();
                                }
                                connection.addEventListener('icegatheringstatechange', check);
                                check();
                            });
                        }
                        const DESCRIPTION = connection.localDescription.toJSON();
                        if (!DESCRIPTION.sdp.includes('a=candidate:')) {
                            throw new Error('Chromium completed ICE gathering without a local candidate');
                        }
                        return DESCRIPTION;
                    }
                    globalThis.rtcFixture = {
                        offer(id) {
                            const PEER = createPeer(id);
                            bind(PEER, PEER.connection.createDataChannel('input', { ordered: true }));
                            return PEER.connection
                                .createOffer()
                                .then((description) => localDescription(PEER.connection, description));
                        },
                        async answer(id, description) {
                            const { connection: CONNECTION } = createPeer(id);
                            await CONNECTION.setRemoteDescription(description);
                            return localDescription(CONNECTION, await CONNECTION.createAnswer());
                        },
                        finish(id, description) {
                            return LINKS.get(id).connection.setRemoteDescription(description);
                        },
                        isOpen(id) {
                            return LINKS.get(id).channel?.readyState === 'open';
                        },
                        promote(assignment) {
                            host = CREATE_RECOVERABLE_REGION_INPUT_HOST({
                                authority: assignment,
                                options: { inputDelayTicks: 0 },
                                commit: (_sender, packet) =>
                                    globalThis.fixtureCommit({
                                        ...packet,
                                        commands: packet.commands.map((command) => ({
                                            ...command,
                                            payload: [...command.payload],
                                        })),
                                    }),
                            });
                        },
                        send(id, sequence, payload) {
                            LINKS.get(id).channel.send(JSON.stringify({ sequence, payload }));
                        },
                        hasReceived(player, sequence) {
                            return RECEIVED.some(([id, seq]) => player === id && seq === sequence);
                        },
                        getReceived: () => RECEIVED,
                        async flush(tick) {
                            return (await host.flush(tick))?.toTick;
                        },
                        async read() {
                            const COUNT = await REPLICA.readNext();
                            return {
                                count: COUNT,
                                world: WORLD,
                                nextTick: REPLICA.tick,
                                epoch: REPLICA.epoch,
                                appliedAtMs: performance.now(),
                            };
                        },
                    };
                }, ROOM_ID);
            }),
        );

        const [PRIMARY, STANDBY, ALICE] = PLAYERS.map((id) => PAGES.get(id));
        // Scripted SDP/ICE avoids external signaling. The channel itself is native.
        for (const PEER_ID of PLAYERS.slice(1)) {
            await establishLink(PRIMARY, PAGES.get(PEER_ID), PEER_ID, 'primary');
        }
        for (const PEER_ID of PLAYERS.slice(2)) {
            await establishLink(STANDBY, PAGES.get(PEER_ID), PEER_ID, 'standby');
        }

        const INITIAL = await AUTHORITY.open({ id: ROOM_ID, hostId: 'primary', players: PLAYERS });
        assert(await AUTHORITY.setStandby(0, 'standby'));
        await PRIMARY.evaluate((assignment) => globalThis.rtcFixture.promote(assignment), INITIAL);
        await ALICE.evaluate(() => globalThis.rtcFixture.send('primary', 7, [41]));
        await PRIMARY.waitForFunction(() => globalThis.rtcFixture.hasReceived('alice', 7));
        const SURVIVORS = PLAYERS.slice(bothHostsClose ? 2 : 1).map((id) => PAGES.get(id));
        assert.equal(await PRIMARY.evaluate(() => globalThis.rtcFixture.flush(1)), 1);
        const LAST_READ = await Promise.all(SURVIVORS.map((page) => page.evaluate(() => globalThis.rtcFixture.read())));
        assert(LAST_READ.every(({ world }) => world[0][0][2][0] === 41));
        if (bothHostsClose) {
            await Promise.all([PRIMARY.close(), STANDBY.close()]);
        } else {
            await PRIMARY.close();
        }

        const NEXT = await waitForRecovery(async () => {
            const READY =
                !bothHostsClose &&
                (await STANDBY.evaluate(
                    (players) => players.every((player) => globalThis.rtcFixture.isOpen(player)),
                    PLAYERS.slice(2),
                ));
            return THROUGH_WORKER('recover', () => AUTHORITY.recover(0, { standbyReadyId: READY ? 'standby' : null }));
        });
        assert.equal(NEXT.group.id, ROOM_ID);
        assert.equal(NEXT.group.epoch, 1);
        assert.equal(NEXT.nextTick, 1);
        if (bothHostsClose) {
            assert.equal(NEXT.group.hostId, 'worker');
            const { createRecoverableRegionInputHost: CREATE_RECOVERABLE_REGION_INPUT_HOST } =
                await import('../index.js');
            const RELAY = CREATE_RECOVERABLE_REGION_INPUT_HOST({
                authority: NEXT,
                options: { inputDelayTicks: 0 },
                commit: (id, packet) => AUTHORITY.commit(id, packet),
            });
            RELAY.submit('alice', 8, Uint8Array.of(42));
            assert.equal((await RELAY.flush(2)).toTick, 2);
        } else {
            assert.equal(NEXT.group.hostId, 'standby');
            await STANDBY.evaluate((assignment) => globalThis.rtcFixture.promote(assignment), NEXT);
            await ALICE.evaluate(() => {
                globalThis.rtcFixture.send('standby', 7, [99]);
                globalThis.rtcFixture.send('standby', 8, [42]);
            });
            await STANDBY.waitForFunction(() => globalThis.rtcFixture.hasReceived('alice', 8));
            assert.deepEqual(await STANDBY.evaluate(() => globalThis.rtcFixture.getReceived()), [
                ['alice', 7, false],
                ['alice', 8, 1],
            ]);
            assert.equal(await STANDBY.evaluate(() => globalThis.rtcFixture.flush(2)), 2);
        }
        const FIRST_RECOVERY = await Promise.all(
            SURVIVORS.map(async (page, index) => {
                const APPLIED = await page.evaluate(() => globalThis.rtcFixture.read());
                return { ...APPLIED, elapsedMs: Math.round(APPLIED.appliedAtMs - LAST_READ[index].appliedAtMs) };
            }),
        );
        for (const { world: WORLD, count: COUNT, nextTick: NEXT_TICK, epoch: EPOCH } of FIRST_RECOVERY) {
            assert.equal(COUNT, 1);
            assert.equal(NEXT_TICK, 2);
            assert.equal(EPOCH, 1);
            assert.deepEqual(WORLD, [[['alice', 7, [41]]], [['alice', 8, [42]]]]);
        }
        return Math.max(...FIRST_RECOVERY.map(({ elapsedMs }) => elapsedMs));
    } finally {
        await CONTEXT.close();
        await AUTHORITY.close?.();
    }
}

const SERVER = createServer(async (request, response) => {
    try {
        const PATHNAME = new URL(request.url, 'http://localhost').pathname;
        if (PATHNAME === '/') {
            return response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>');
        }
        const TARGET = resolve(ROOT, '.' + PATHNAME);
        if (!TARGET.startsWith(resolve(ROOT) + sep) || !TARGET.endsWith('.js')) {
            return response.writeHead(404).end();
        }
        const CODE = await readFile(TARGET);
        response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(CODE);
    } catch {
        if (!response.headersSent) {
            response.writeHead(404);
        }
        response.end();
    }
});
await new Promise((done) => SERVER.listen(0, '127.0.0.1', done));
const BROWSER = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
    args: [
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--allow-loopback-in-peer-connection',
    ],
});
try {
    const URL = `http://127.0.0.1:${SERVER.address().port}/`;
    console.log(
        CLI.workerd
            ? 'Local Chromium RTC tabs plus actual Workerd SQLite/RPC on one machine; not public Cloudflare, public internet, or independent physical clients.'
            : 'Local Chromium RTC tabs in one browser/process suite on one machine; scripted signaling/coordination, injected store and Node relay; not Cloudflare, public internet, or independent physical clients.',
    );
    if (!CLI.benchmark) {
        for (const { key: SCENARIO, bothHostsClose: BOTH_HOSTS_CLOSE } of SCENARIOS) {
            const MS = await withBrowserRoom(BROWSER, URL, BOTH_HOSTS_CLOSE, {
                playerCount: DEFAULT_PLAYERS,
                profile: PROFILES[0],
                sample: 0,
            });
            console.log(
                `5 Chromium pages: ${SCENARIO}; preserved ticks, matching state; worst survivor last-confirmed → first recovered ${MS} ms`,
            );
        }
    } else {
        for (const PROFILE of MATCHED_PROFILES) {
            if (CLI['verify-healthy']) {
                await verifyHealthyLease(PROFILE);
            }
            for (const { key: SCENARIO, bothHostsClose: BOTH_HOSTS_CLOSE } of MATCHED_SCENARIOS) {
                const SAMPLES_MS = [];
                for (let offset = 0; offset < SAMPLE_COUNT; offset++) {
                    const SAMPLE = SAMPLE_OFFSET + offset;
                    try {
                        const MS = await withBrowserRoom(BROWSER, URL, BOTH_HOSTS_CLOSE, {
                            playerCount: PLAYER_COUNT,
                            profile: PROFILE,
                            sample: SAMPLE,
                        });
                        SAMPLES_MS.push(MS);
                        console.log(
                            JSON.stringify({
                                kind: 'sample',
                                playerCount: PLAYER_COUNT,
                                profile: PROFILE.key,
                                scenario: SCENARIO,
                                sample: SAMPLE,
                                ms: MS,
                            }),
                        );
                    } catch (error) {
                        throw new Error(`Benchmark aborted at ${PROFILE.key} / ${SCENARIO} / sample ${SAMPLE}`, {
                            cause: error,
                        });
                    }
                }
                console.log(
                    JSON.stringify({
                        kind: 'summary',
                        playerCount: PLAYER_COUNT,
                        profile: PROFILE.key,
                        workerRttMs: PROFILE.rttMs,
                        leaseMs: LEASE_MS,
                        authorityBackend: CLI.workerd ? 'local-workerd-sqlite' : 'local-virtual-storage',
                        workerPerLegJitterMs: PROFILE.perLegJitterMs,
                        workerDelayScope:
                            'browser commit and journal reads, plus authority recovery RPC; not RTC or server-local relay commit',
                        scenario: SCENARIO,
                        sampleOffset: SAMPLE_OFFSET,
                        trials: SAMPLES_MS.length,
                        sampleMetric:
                            'max across surviving tabs of first recovered apply minus last confirmed apply, same tab clock',
                        estimator: 'nearest rank',
                        ms: summarize(SAMPLES_MS),
                    }),
                );
            }
        }
    }
} finally {
    await BROWSER.close();
    await new Promise((done) => SERVER.close(done));
}
