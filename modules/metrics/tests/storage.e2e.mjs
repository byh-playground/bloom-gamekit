// 로컬 Wrangler의 실제 D1과 수집 서버를 사용합니다. 임계값 검사의 디스크 크기만 모의합니다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { unstable_dev as startWorker } from 'wrangler';

const DIR = await mkdtemp(join(tmpdir(), 'bs-'));
const CONFIG = join(DIR, 'wrangler.json');
const TOKEN = randomUUID();
const DAY = 86400000;
const NOW = Date.now();
const A = 'storage-a';
const B = 'storage-b';
let worker;
let database;

async function start() {
    worker = await startWorker(fileURLToPath(new URL('./storage.local.mjs', import.meta.url)), {
        config: CONFIG,
        persistTo: DIR,
        local: true,
        envFiles: [],
        logLevel: 'error',
        experimental: { disableExperimentalWarning: true, forceLocal: true, disableDevRegistry: true, watch: false },
    });
    assert.equal((await call('open')).ready, 1);
    const PATH = join(DIR, 'v3/d1/miniflare-D1DatabaseObject');
    const FILE = (await readdir(PATH)).find((name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite');
    database = new DatabaseSync(join(PATH, FILE));
}

async function stop() {
    database?.close();
    database = null;
    await worker?.stop();
    worker = null;
}

async function request(path, value) {
    const RESPONSE = await worker.fetch('http://127.0.0.1' + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN, Origin: 'http://127.0.0.1' },
        body: JSON.stringify(value),
    });
    if (!RESPONSE.ok) {
        throw Error((await RESPONSE.text()).slice(0, 400));
    }
    return RESPONSE.json();
}

function call(action, sizes = [], now = NOW) {
    return request('/check', { action, sizes, now });
}

function addHistoryFixture() {
    database.exec(`
        INSERT INTO sessions(session_id,game,build,schema_version,started_at,user_agent)
            VALUES ('s0','storage-a','v1',3,${NOW - 31 * DAY},'우리🌸');
        INSERT INTO batches(session_id,seq,received_at,events,play_ms)
            VALUES ('s0',0,${NOW},'["터치"]',123);
        INSERT INTO matches(match_id,session_id,mode,seed,players,summary,replay,recorded_at)
            VALUES ('old','s0','solo','7','[]','{"점수":3}','{"입력":1}',${NOW - 30 * DAY - 1}),
                   ('none','s0','solo','7','[]','{}','null',${NOW - 40 * DAY});
    `);
}

function facts() {
    return [
        database.prepare('SELECT * FROM sessions ORDER BY session_id').all(),
        database.prepare('SELECT * FROM batches ORDER BY session_id,seq').all(),
        database
            .prepare(
                'SELECT match_id,session_id,mode,seed,players,summary,recorded_at,client_ended_at FROM matches ORDER BY match_id',
            )
            .all(),
    ];
}

function state() {
    return database.prepare('SELECT * FROM storage_state').get();
}

function body(id) {
    return database.prepare('SELECT replay FROM matches WHERE match_id=?').get(id).replay;
}

async function send(game, seq, ...ids) {
    const RESULT = await request('/batch', {
        schemaVersion: 3,
        game,
        build: 'v1',
        sessionId: 'session-' + game,
        seq,
        playMs: 2000,
        events: [{ type: 'session_start', t: NOW }],
        matches: ids.map((id) => ({
            matchId: id,
            mode: 'solo',
            seed: 7,
            players: ['a'],
            summary: { score: 3 },
            replay: { input: '발차기', id },
        })),
    });
    assert.ok(RESULT.ok);
}

async function migrate() {
    const DIR_URL = new URL('../server/migrations/', import.meta.url);
    const FILES = (await readdir(DIR_URL)).filter((file) => file.endsWith('.sql')).sort();
    for (const FILE of FILES) {
        if (FILE.startsWith('0005_')) {
            addHistoryFixture();
        }
        const BEFORE = FILE.startsWith('0005_') ? facts() : null;
        database.exec(await readFile(new URL(FILE, DIR_URL), 'utf8'));
        if (BEFORE) {
            assert.deepEqual(facts(), BEFORE, 'backfill preserves historical results and events');
        }
    }
    const [ROW] = (await call('projects')).projects;
    assert.equal(ROW.id, A);
    assert.equal(ROW.sessionBytes, Buffer.byteLength('s0storage-av1우리🌸'));
    assert.equal(ROW.eventBytes, Buffer.byteLength('["터치"]'));
    assert.equal(ROW.matchBytes, Buffer.byteLength('oldsolo7[]{"점수":3}nonesolo7[]{}'));
    assert.equal(ROW.replayBytes, Buffer.byteLength('{"입력":1}'));
    assert.equal(ROW.replayCount, 1);
    assert.equal(ROW.oldestAt, NOW - 30 * DAY - 1);
}

async function verifyOrder() {
    await send(A, 0, 'tie-b');
    await send(B, 0, 'tie-a');
    database.prepare("UPDATE matches SET recorded_at=? WHERE match_id LIKE 'tie-%'").run(NOW);
    const INITIAL = await call('projects');
    await send(B, 0, 'tie-a');
    assert.deepEqual(await call('projects'), INITIAL, 'an identical batch is counted only once');
    const BEFORE = facts();
    const EARLIER = NOW - DAY;
    assert.equal((await call('run', [299999999], EARLIER)).status, 'normal');
    assert.equal((await call('run', [300000000], EARLIER)).status, 'warning');
    assert.equal((await call('run', [399999999], EARLIER)).cleaning, false);
    const RUN = await call('run', [400000000, 350000001, 350000000]);
    assert.deepEqual([RUN.age, RUN.capacity, RUN.cleaning], [1, 1, false]);
    assert.equal(body('old'), 'null');
    assert.equal(body('tie-a'), 'null', 'the other game wins a timestamp tie by match id');
    assert.notEqual(body('tie-b'), 'null');
    assert.deepEqual(facts(), BEFORE);
    const { cleanups: LOG } = await call('cleanups');
    assert.deepEqual(
        LOG.map((item) => [item.reason, item.removedCount, item.beforeBytes, item.afterBytes]),
        [
            ['age', 1, 400000000, 350000001],
            ['capacity', 1, 350000001, 350000000],
        ],
    );
    assert.equal(LOG[0].removedBytes, Buffer.byteLength('{"입력":1}'));
    assert.equal(LOG[1].removedBytes, Buffer.byteLength(JSON.stringify({ input: '발차기', id: 'tie-a' })));
    const PROJECTS = (await call('projects')).projects;
    assert.deepEqual(
        PROJECTS.map((row) => [row.id, row.replayCount, row.oldestAt]),
        [
            [A, 1, NOW],
            [B, 0, null],
        ],
    );
    assert.equal((await call('history')).history.length, 2, 'one sample per KST day');
}

async function verifyPause() {
    // 16개를 비우는 첫 묶음 이후에도 두 번째 묶음이 남는 상태를 만듭니다.
    for (let seq = 1; seq <= 4; seq++) {
        await send(A, seq, ...Array.from({ length: 4 }, (_, i) => 'extra-' + seq + '-' + i));
    }
    await call('admit', [449999999]);
    assert.deepEqual([state().cleaning, state().paused], [1, 0]);
    await call('admit', [450000000]);
    assert.equal(state().paused, 1);
    await stop();
    await start();
    assert.equal(state().paused, 1, 'recording is still paused after a Worker restart');
    assert.equal((await call('summary')).paused, true, 'a read cannot indicate resumption before the scheduled job');
    await send(B, 1, 'paused');
    await send(B, 1, 'paused');
    assert.equal(body('paused'), 'null');
    assert.equal(state().skipped, 1);
    const BEFORE = facts();
    const STALLED = await call('run', [390000000, 390000000]);
    assert.deepEqual([STALLED.capacity, STALLED.reason, STALLED.paused], [16, 'no_progress', true]);
    const WAIT = await call('run', [390000000]);
    assert.deepEqual([WAIT.capacity, WAIT.reason, WAIT.paused], [0, 'no_progress', true]);
    const RESUMED = await call('run', [389999999, 350000000]);
    assert.deepEqual([RESUMED.capacity, RESUMED.cleaning, RESUMED.paused], [1, false, false]);
    await send(B, 1, 'paused');
    assert.equal(body('paused'), 'null', 'a retry after resuming cannot revive a skipped replay');
    assert.deepEqual(facts(), BEFORE);
    assert.equal((await call('summary')).skipped, 1);
    assert.equal((await call('run', [400000000])).reason, 'no_replays');
    await call('run', [350000000]);
    await send(B, 2, 'resumed');
    assert.notEqual(body('resumed'), 'null');
    assert.equal((await call('summary')).replayCount, 1);
}

async function verifyGrowth() {
    const LATEST = await call('summary');
    assert.equal(LATEST.change7Bytes, null);
    assert.equal(LATEST.daysToLimit, null);
    const WRITE = database.prepare('INSERT INTO storage_samples VALUES(?,?,?,?,?,?)');
    const TODAY = Math.floor((NOW + 9 * 3600000) / DAY);
    const BYTES = LATEST.usedBytes;
    WRITE.run(TODAY - 7, NOW - 7 * DAY, BYTES - 7000, 0, 0, JSON.stringify([[A, 100]]));
    WRITE.run(TODAY - 30, NOW - 30 * DAY, BYTES + 10000, 0, 0, '[]');
    const INFO = await call('summary');
    const [ROW] = (await call('projects')).projects;
    assert.equal(INFO.change7Bytes, INFO.usedBytes - (BYTES - 7000));
    assert.equal(INFO.change30Bytes, INFO.usedBytes - (BYTES + 10000));
    assert.equal(INFO.daysToCleanup, Math.ceil(((400000000 - INFO.usedBytes) * 7) / INFO.change7Bytes));
    assert.equal(INFO.daysToLimit, Math.ceil(((500000000 - INFO.usedBytes) * 7) / INFO.change7Bytes));
    assert.equal(ROW.change7Bytes, ROW.logicalBytes - (ROW.id === A ? 100 : 0));
    assert.equal(ROW.change30Bytes, ROW.logicalBytes);
    assert.equal(
        INFO.usedBytes,
        INFO.sharedBytes + INFO.sessionBytes + INFO.matchBytes + INFO.replayBytes + INFO.eventBytes,
    );
    database.prepare('UPDATE storage_samples SET used_bytes=? WHERE day=?').run(BYTES + 1000000, TODAY - 7);
    assert.equal((await call('summary')).daysToLimit, null);
}

async function verifyInterruptedRun() {
    database.prepare("UPDATE storage_state SET lease='other',lease_until=? WHERE singleton=1").run(NOW + 1);
    const ORIGINAL = body('resumed');
    assert.equal((await call('run')).busy, true);
    assert.equal(body('resumed'), ORIGINAL);
    const FAILURE = await call('interrupt', [400000000, null], NOW + 2);
    assert.equal(FAILURE.error, 'D1 did not provide a usable database size');
    assert.equal(state().lease, null);
    assert.equal(state().reason, 'failed');
    assert.equal(body('resumed'), 'null');
    const [LOG] = (await call('cleanups')).cleanups;
    assert.deepEqual([LOG.removedCount, LOG.afterBytes, LOG.freedBytes], [1, null, null]);
    assert.equal((await call('run', [350000000], NOW + 3)).capacity, 0);
    const BEFORE = state();
    for (const NAME of ['summary', 'projects', 'history', 'cleanups', 'retention']) {
        await call(NAME);
    }
    assert.deepEqual(state(), BEFORE, 'the admin reads never start a cleanup');
    await call('run', [300000000], NOW + 92 * DAY);
    assert.equal((await call('history', [], NOW + 92 * DAY)).history.length, 1);
    assert.equal((await call('cleanups')).cleanups.length, 0);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM storage_samples').get().n, 1);
}

try {
    await writeFile(
        CONFIG,
        JSON.stringify({
            name: 'storage-e2e',
            compatibility_date: '2026-10-01',
            d1_databases: [{ binding: 'DB', database_name: 'test', database_id: randomUUID() }],
            ratelimits: [{ name: 'BATCH_LIMIT', namespace_id: '1001', simple: { limit: 60, period: 60 } }],
            vars: { LOCAL_TEST_TOKEN: TOKEN, IP_KEY_SECRET: 'local', ALLOWED_GAMES: [A, B].join(',') },
        }),
    );
    await start();
    await migrate();
    await verifyOrder();
    await verifyPause();
    await verifyGrowth();
    await verifyInterruptedRun();
    console.log('storage e2e: PASS (local Wrangler + D1; disk sizes simulated, two games, restart and recovery)');
} finally {
    await stop();
    await rm(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
