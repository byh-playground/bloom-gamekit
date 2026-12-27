// 로컬 Wrangler의 실제 D1과 수집 서버를 사용합니다. 세션·배치의 수신 시각은 임시 DB에서만 고정합니다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { unstable_dev as startWorker } from 'wrangler';

const DIR = await mkdtemp(join(tmpdir(), 'bd-'));
const CONFIG = join(DIR, 'wrangler.json');
const TOKEN = randomUUID();
const DAY = 86400000;
const KST = 9 * 3600000;
const NOW = Math.floor((Date.now() + KST) / DAY) * DAY - KST;
const TARGET = NOW - 91 * DAY;
const DATE = new Date(TARGET + KST).toISOString().slice(0, 10);
const A = 'daily-a';
const B = 'daily-b';
const BUILDS = [null, 'v1', 'v2'];
let worker;
let database;

async function start() {
    worker = await startWorker(fileURLToPath(new URL('./daily.local.mjs', import.meta.url)), {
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

async function call(action, now = NOW, query) {
    const RESPONSE = await worker.fetch('http://127.0.0.1/__local/daily', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + TOKEN },
        body: JSON.stringify({ action, now, query }),
    });
    if (!RESPONSE.ok) {
        throw Error((await RESPONSE.text()).slice(0, 400));
    }
    return RESPONSE.json();
}

async function run(now = NOW) {
    const RESULT = await call('run', now);
    assert.equal(RESULT.ok, true, RESULT.error);
}

async function archive(game, build = null) {
    return call('archive', NOW, { game, day: DATE, build });
}

async function current(build) {
    const QUERY = new URLSearchParams({ game: A, days: '90' });
    if (build) {
        QUERY.set('build', build);
    }
    const READ = async (resource) => {
        const RESPONSE = await worker.fetch('http://127.0.0.1/' + resource + '?' + QUERY, {
            headers: { Authorization: 'Bearer ' + TOKEN },
        });
        assert.equal(RESPONSE.status, 200);
        return RESPONSE.json();
    };
    return { stats: await READ('stats'), daily: await READ('daily') };
}

function rows(sql, ...params) {
    return database.prepare(sql).all(...params);
}

function facts() {
    return [
        'sessions',
        'batches',
        'matches',
        'storage_projects',
        'daily_rollups',
        'daily_stats',
        'retired_sessions',
        'first_visits',
    ].map((name) => rows('SELECT * FROM ' + name));
}

function startEvent(props, mode = 'online') {
    return { type: 'event', category: 'match', target: mode, action: 'start', props, t: 2 };
}

// 세션마다 두 배치. 늦은 배치는 게임 날짜가 아니라 원본 정리 가능 시점에만 영향을 줍니다.
function session(id, build, line, ms, actions = [], options = {}) {
    const STAMP = options.time ?? TARGET;
    const START = {
        type: 'session_start',
        t: 0,
        props: { locale: build === 'v1' ? 'ko' : 'en', touch: build === 'v2', viewport: '640x480' },
    };
    database
        .prepare(
            `INSERT INTO sessions(session_id,game,build,schema_version,started_at,ip_key,country,user_agent,origin)
        VALUES(?,?,?,3,?,?,?,?,?)`,
        )
        .run(
            id,
            options.game ?? A,
            build,
            STAMP,
            line,
            options.country ?? 'KR',
            'Chrome/156',
            options.local ? 'http://localhost' : 'https://example.com',
        );
    const ADD = database.prepare('INSERT INTO batches(session_id,seq,received_at,events,play_ms) VALUES(?,?,?,?,?)');
    ADD.run(id, 0, STAMP, JSON.stringify([START, ...actions]), Math.floor(ms / 2));
    ADD.run(id, 1, options.received ?? STAMP + 1000, JSON.stringify([{ type: 'session_end', t: ms + 10 }]), ms);
}

function match(id, sessionId, mode, at, replay = null) {
    database
        .prepare(
            `INSERT INTO matches(match_id,session_id,mode,seed,players,summary,replay,recorded_at)
        VALUES(?,?,?,'7','[]','{"점수":3}',?,?)`,
        )
        .run(id, sessionId, mode, JSON.stringify(replay), at);
}

async function seed() {
    const URL_VALUE = new URL('../server/migrations/', import.meta.url);
    for (const FILE of (await readdir(URL_VALUE)).filter((name) => name.endsWith('.sql')).sort()) {
        database.exec(await readFile(new URL(FILE, URL_VALUE), 'utf8'));
    }
    database.exec("INSERT INTO owners(ip_key,label,added_at) VALUES('owner-key','test-owner',0)");
    // 먼저 공개 조회와 동일한 90일 계산을 기록해 두고, 그 세션만 정확히 KST 기준 91일 전으로 옮깁니다.
    const TIME = NOW - 7 * DAY;
    session('p1', 'v1', 'same', 100, [startEvent({ matchId: 'double' })], { time: TIME });
    session('p2', 'v1', 'same', 300, [startEvent({ matchId: 'double' })], { time: TIME + 60 });
    session('p3', 'v1', 'first', 900, [startEvent({}, 'solo')], { time: TIME + 1000 });
    session('p4', 'v2', 'same', 1000, [startEvent({ matchId: 'unfinished' })], {
        time: TIME + DAY - 3000,
        country: 'US',
    });
    session('p5', 'v2', 'second', 2000, [startEvent({ record: false }, 'training')], {
        time: TIME + DAY - 2000,
        country: 'US',
    });
    session('self', 'v1', 'owner-key', 80, [], { time: TIME });
    session('local', 'v2', 'dev-key', 500, [], { time: TIME, local: true });
    session('robot', 'v1', 'bot-key', 0, [], { time: TIME });
    match('double', 'p1', 'online', TIME + 500);
    match('practice', 'p3', 'solo', TIME + 1100);
    const EXPECTED = await Promise.all(BUILDS.map(current));
    const DELTA = TIME - TARGET;
    database.prepare('UPDATE sessions SET started_at=started_at-?').run(DELTA);
    database.prepare('UPDATE batches SET received_at=received_at-?').run(DELTA);
    database.prepare('UPDATE matches SET recorded_at=recorded_at-?').run(DELTA);
    session('again', 'v1', 'same', 100, [], { time: NOW - DAY });
    session('other-build', 'v2', 'first', 200, [], { time: NOW - DAY });
    session('fresh', 'v2', 'new', 300, [], { time: NOW - DAY });
    return EXPECTED;
}

async function verifyRollback() {
    const BEFORE = facts();
    await run(NOW - 1);
    assert.deepEqual(facts(), BEFORE, 'the KST day must end a full 90 days before rollup');
    assert.equal(await archive(A), null);
    // 검증 단계 직전 로컬 DB에만 잘못된 통계를 주입합니다. 정리와 집계 전체가 함께 롤백되어야 합니다.
    database.exec(`CREATE TRIGGER daily_test_fault AFTER INSERT ON daily_stats
        WHEN NEW.audience='users' AND NEW.build=''
        BEGIN UPDATE daily_stats SET events='{"bad":5}' WHERE game=NEW.game AND day=NEW.day AND build='' AND audience='users'; END;`);
    try {
        const REJECTED = await call('run');
        assert.equal(REJECTED.ok, false, 'event-name substitution with an unchanged count is rejected');
        assert.equal((await call('retention')).status, 'failed');
        assert.deepEqual(facts(), BEFORE, 'no archive or tombstone may survive a failed verification');
    } finally {
        database.exec('DROP TRIGGER daily_test_fault');
    }
    // 검증은 통과하고 원본 배치 삭제가 끝난 다음 세션 삭제에서 실패해도 모두 원복합니다.
    database.exec(`CREATE TRIGGER daily_test_abort BEFORE DELETE ON sessions
        WHEN OLD.session_id='p1' BEGIN SELECT RAISE(ABORT,'interrupted cleanup'); END;`);
    try {
        assert.equal((await call('run')).ok, false);
        assert.deepEqual(facts(), BEFORE, 'a cleanup failure rolls back both raw deletes and the verified archive');
    } finally {
        database.exec('DROP TRIGGER daily_test_abort');
    }
}

async function verifyArchive(expected) {
    const [TOTAL] = rows('SELECT * FROM daily_rollups');
    assert.deepEqual(
        [TOTAL.game, TOTAL.day, TOTAL.session_count, TOTAL.batch_count, TOTAL.event_count, TOTAL.match_count],
        [A, DATE, 8, 16, 5, 2],
    );
    assert.equal(rows('SELECT * FROM retired_sessions').length, 8);
    const [ALL] = rows("SELECT * FROM daily_stats WHERE audience='users' AND build=''");
    assert.deepEqual([ALL.play_ms, ALL.wall_ms, ALL.median_play_ms, ALL.lines, ALL.new_lines], [4300, 4350, 900, 3, 3]);
    assert.deepEqual(JSON.parse(ALL.completion), {
        online: { starts: 2, matches: 1, rate: 0.5 },
        solo: { starts: 1, matches: 1, rate: 1 },
    });
    for (const [INDEX, BUILD] of BUILDS.entries()) {
        const { stats: STATS, daily: DAILY } = expected[INDEX];
        const STORED = await archive(A, BUILD);
        assert.ok(STORED);
        assert.equal(STORED.stats.since, TARGET);
        assert.equal(STORED.daily.days, 1);
        assert.equal(STORED.daily.timeZone, 'Asia/Seoul');
        const DATA = rows('SELECT * FROM daily_stats WHERE game=? AND day=? AND build=?', A, DATE, BUILD ?? '');
        assert.equal(DATA.length, DAILY.daily.length, 'empty audiences are not stored');
        for (const ROW of DATA) {
            const KEY = ROW.audience;
            const SOURCE = DAILY.daily.find((row) => row.audience === KEY);
            assert.deepEqual(
                STORED.daily.daily.find((row) => row.audience === KEY),
                { ...SOURCE, day: DATE },
            );
            assert.deepEqual(
                [ROW.sessions, ROW.play_ms, ROW.wall_ms, ROW.median_play_ms, ROW.lines, ROW.new_lines, ROW.matches],
                [
                    SOURCE.sessions,
                    KEY === 'users' ? [4300, 1300, 3000][INDEX] : SOURCE.sessions * SOURCE.avgPlayMs,
                    KEY === 'users' ? [4350, 1330, 3020][INDEX] : SOURCE.sessions * SOURCE.avgWallMs,
                    SOURCE.medianPlayMs,
                    SOURCE.lines,
                    SOURCE.newLines,
                    SOURCE.matches,
                ],
            );
            for (const KIND of ['events', 'contexts', 'countries', 'completion']) {
                assert.deepEqual(JSON.parse(ROW[KIND]), DAILY[KIND][KEY]);
                assert.deepEqual(STORED.daily[KIND][KEY], DAILY[KIND][KEY]);
            }
            for (const FIELD of ['sessions', 'lines', 'avgPlayMs', 'avgWallMs', 'matches']) {
                assert.equal(STORED.stats[KEY][FIELD], STATS[KEY][FIELD]);
            }
        }
    }
    assert.equal(await archive(A, 'absent'), null);
    const STATUS = await call('retention');
    assert.equal(STATUS.rawDays, 90);
    assert.equal(STATUS.days, 1);
    assert.equal(STATUS.lastDay, DATE);
    assert.deepEqual([STATUS.sessionCount, STATUS.batchCount, STATUS.eventCount], [8, 16, 5]);
}

async function verifySizes() {
    const [PROJECT] = rows('SELECT * FROM storage_projects WHERE game=?', A);
    const [RAW] = rows(
        `SELECT
        (SELECT sum(bytes) FROM storage_session_sizes WHERE game=?) AS sessions,
        (SELECT sum(length(CAST(events AS BLOB))) FROM batches JOIN sessions USING(session_id) WHERE game=?) AS events,
        (SELECT sum(bytes) FROM storage_match_sizes) AS matches`,
        A,
        A,
    );
    assert.deepEqual(
        [PROJECT.session_bytes, PROJECT.event_bytes, PROJECT.match_bytes],
        [RAW.sessions, RAW.events, RAW.matches],
    );
    const ARCHIVED = rows('SELECT events,countries,contexts,completion FROM daily_stats WHERE game=?', A).reduce(
        (n, row) => n + Buffer.byteLength(Object.values(row).join('')),
        0,
    );
    assert.ok(ARCHIVED > 0);
    assert.equal(PROJECT.archive_bytes, ARCHIVED);
    const {
        projects: [INFO],
    } = await call('storage', NOW, 'projects');
    const SUMMARY = await call('storage', NOW, 'summary');
    assert.equal(INFO.logicalBytes, RAW.sessions + RAW.events + RAW.matches + PROJECT.archive_bytes);
    assert.equal(SUMMARY.archiveBytes, PROJECT.archive_bytes);
    assert.equal(SUMMARY.usedBytes, INFO.logicalBytes + SUMMARY.sharedBytes);
}

async function verifyLateBatch() {
    const SEND = (game) =>
        worker.fetch('http://127.0.0.1/batch', {
            method: 'POST',
            headers: { Origin: 'http://127.0.0.1' },
            body: JSON.stringify({
                schemaVersion: 3,
                game,
                build: 'v1',
                sessionId: 'p1',
                seq: 4,
                playMs: 10000,
                events: [{ type: 'session_end', t: 3 }],
                matches: [{ matchId: 'late', mode: 'solo', players: [], summary: {}, replay: { test: 1 } }],
            }),
        });
    const BEFORE = facts();
    const REPLY = await SEND(A);
    assert.equal(REPLY.status, 200);
    assert.deepEqual(await REPLY.json(), { ok: true, retired: true });
    assert.equal((await SEND(B)).status, 409);
    assert.deepEqual(facts(), BEFORE, 'retired sessions cannot be resurrected or reassigned');
}

async function verifyDeferred() {
    session('b1', 'v1', 'fresh-b', 200, [], { game: B });
    session('b2', 'v1', 'late-b', 350, [], { game: B, received: NOW - 90 * DAY + 1 });
    match('saved', 'b1', 'online', TARGET + 10000, { frames: [1, 2] });
    const BEFORE = facts();
    await run();
    assert.deepEqual(facts(), BEFORE);
    database.prepare("UPDATE batches SET received_at=? WHERE session_id='b2' AND seq=1").run(NOW - 90 * DAY - 1);
    const STILL_ACTIVE = facts();
    await run();
    assert.deepEqual(facts(), STILL_ACTIVE, 'one active replay postpones the whole game day');
    database.exec("UPDATE matches SET replay='null' WHERE match_id='saved'");
    database.prepare("UPDATE batches SET received_at=? WHERE session_id='b2' AND seq=1").run(NOW - 90 * DAY + 1);
    const STILL_LATE = facts();
    await run();
    assert.deepEqual(facts(), STILL_LATE, 'one recent batch postpones the whole game day');
    assert.equal((await call('retention')).status, 'deferred');
    await run(NOW + 1);
    assert.equal(rows('SELECT * FROM daily_rollups').length, 2);
    assert.equal(rows('SELECT * FROM retired_sessions WHERE game=?', B).length, 2);
    assert.equal(rows("SELECT * FROM matches WHERE match_id='saved'").length, 1);
}

try {
    await writeFile(
        CONFIG,
        JSON.stringify({
            name: 'daily-e2e',
            compatibility_date: '2026-10-01',
            d1_databases: [{ binding: 'DB', database_name: 'test', database_id: randomUUID() }],
            ratelimits: [{ name: 'BATCH_LIMIT', namespace_id: '1001', simple: { limit: 60, period: 60 } }],
            vars: {
                LOCAL_TEST_TOKEN: TOKEN,
                IP_KEY_SECRET: 'local',
                METRICS_READ_SECRET: TOKEN,
                ALLOWED_GAMES: [A, B].join(','),
            },
        }),
    );
    await start();
    const EXPECTED = await seed();
    const CURRENT = await Promise.all(BUILDS.map(current));
    assert.deepEqual(
        CURRENT.map((result) => result.daily.daily[0].newLines),
        [1, 0, 2],
    );
    const MATCHES = rows('SELECT * FROM matches ORDER BY match_id');
    await verifyRollback();
    const BOTH = await Promise.all([call('run'), call('run')]);
    assert.ok(
        BOTH.every((result) => result.ok),
        JSON.stringify(BOTH),
    );
    assert.equal(rows('SELECT * FROM daily_rollups').length, 1);
    assert.equal(rows('SELECT * FROM sessions').length, 3);
    assert.equal(rows('SELECT * FROM batches').length, 6);
    assert.deepEqual(rows('SELECT * FROM matches ORDER BY match_id'), MATCHES);
    await verifyArchive(EXPECTED);
    await verifySizes();
    const SAVED = facts();
    await run();
    assert.deepEqual(facts(), SAVED, 'a closed day is finalized only once');
    await verifyLateBatch();
    assert.deepEqual(await Promise.all(BUILDS.map(current)), CURRENT, '90-day stats and first visits are unchanged');
    const CLOSED = await archive(A);
    database.exec("INSERT INTO owners(ip_key,label,added_at) VALUES('same','later-owner',1)");
    const RECLASSIFIED = await current(null);
    assert.equal(RECLASSIFIED.daily.daily.find((row) => row.audience === 'owner').newLines, 0);
    assert.deepEqual(await archive(A), CLOSED, 'owner changes affect current classification only');
    await verifyDeferred();
    console.log(
        'daily e2e: PASS (Wrangler local D1, KST day, duplicate starts, late traffic, rollback and first visits)',
    );
} finally {
    await stop();
    await rm(DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
