import { AUDIENCES, DAY_MS, KST_OFFSET_MS, LINES_NOTE } from './dimensions.js';
import { SOURCE, COUNTS, EXPECTED, VERIFIED } from './daily-sql.js';

class Daily {
    static bounds(day) {
        const START = Date.parse(day + 'T00:00:00+09:00');
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
            !Number.isFinite(START) ||
            new Date(START + KST_OFFSET_MS).toISOString().slice(0, 10) !== day
        ) {
            throw new TypeError('Invalid KST date');
        }
        return [START, START + DAY_MS];
    }

    static async commit(db, game, day, now, cutoff) {
        const [START, END] = Daily.bounds(day);
        if (END > cutoff) {
            throw Error('Raw data window has not closed');
        }
        const SQL = (query) => db.prepare('WITH ' + SOURCE + ' ' + query).bind(game, START, END, day, now, cutoff);
        const SCOPE = (query) => db.prepare(query).bind(game, START, END, day, now, cutoff);
        // D1 batch is a single transaction. CHECK(verified=1) forces rollback
        // on missing or inconsistent rows, including a NULL verification result.
        await db.batch([
            SQL(`,${COUNTS} INSERT INTO daily_rollups
           SELECT ?1,?4,?5,session_count,batch_count,event_count,match_count,session_bytes,event_bytes FROM counters`),
            SCOPE(`WITH ${EXPECTED} INSERT INTO daily_stats SELECT * FROM expected`),
            SQL(`INSERT INTO first_visits
            SELECT DISTINCT ?1,build,base_audience,ip_key,?4 FROM source WHERE ip_key IS NOT NULL
            ON CONFLICT(game,build,base_audience,ip_key) DO UPDATE SET first_day=min(first_day,excluded.first_day)
            WHERE excluded.first_day<first_day`),
            SQL('INSERT INTO retired_sessions SELECT session_id,?1,?4,build FROM source'),
            SCOPE(`WITH ${VERIFIED} INSERT INTO rollup_state(singleton,verified) VALUES(1,coalesce((SELECT ok FROM checks),0))
              ON CONFLICT(singleton) DO UPDATE SET verified=excluded.verified`),
            SQL(`UPDATE storage_projects SET
            session_bytes=session_bytes-(SELECT session_bytes FROM daily_rollups WHERE game=?1 AND day=?4),
            event_bytes=event_bytes-(SELECT event_bytes FROM daily_rollups WHERE game=?1 AND day=?4),
            archive_bytes=archive_bytes+(SELECT sum(length(CAST(events||countries||contexts||completion AS BLOB)))
                FROM daily_stats WHERE game=?1 AND day=?4)
            WHERE game=?1`),
            SQL('DELETE FROM batches WHERE session_id IN (SELECT session_id FROM source)'),
            SQL('DELETE FROM sessions WHERE session_id IN (SELECT session_id FROM source)'),

            SQL(`UPDATE rollup_state SET status='verified', checked_at=?5,
            verified=NOT EXISTS(SELECT 1 FROM source)
            AND NOT EXISTS(SELECT 1 FROM retired_sessions r JOIN batches b USING(session_id) WHERE r.game=?1 AND r.day=?4)
            AND EXISTS(SELECT 1 FROM storage_projects WHERE game=?1 AND session_bytes>=0 AND event_bytes>=0)
            WHERE singleton=1`),
        ]);
    }

    static async rollupDay(env, now = Date.now()) {
        if (!Number.isSafeInteger(now) || now <= 0) {
            throw Error('Invalid rollup clock');
        }
        const DB = env.DB;
        const CUTOFF = now - RAW_DAYS * DAY_MS;
        const BEFORE = Math.floor((CUTOFF + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
        let candidate;
        try {
            candidate = await DB.prepare(CANDIDATE).bind(BEFORE, CUTOFF).first();
            if (!candidate || candidate.blocked) {
                const STATUS = candidate ? 'deferred' : 'idle';
                await DB.prepare('UPDATE rollup_state SET status=?,checked_at=? WHERE singleton=1')
                    .bind(STATUS, now)
                    .run();
                return { status: STATUS };
            }
            await Daily.commit(DB, candidate.game, candidate.day, now, CUTOFF);
            return { status: 'verified', game: candidate.game, day: candidate.day };
        } catch (error) {
            if (
                candidate &&
                (await DB.prepare('SELECT 1 FROM daily_rollups WHERE game=? AND day=?')
                    .bind(candidate.game, candidate.day)
                    .first())
            ) {
                return { status: 'already-verified' };
            }
            await DB.prepare("UPDATE rollup_state SET status='failed',checked_at=? WHERE singleton=1").bind(now).run();
            throw error;
        }
    }

    static async retentionReport(db) {
        const [STATE, TOTAL, LAST, GAMES] = await db.batch([
            db.prepare('SELECT status, checked_at AS lastCheckedAt FROM rollup_state WHERE singleton=1'),
            db.prepare(`SELECT count(*) days, coalesce(sum(session_count),0) sessionCount,
            coalesce(sum(batch_count),0) batchCount,coalesce(sum(event_count),0) eventCount FROM daily_rollups`),
            db.prepare(
                'SELECT verified_at AS lastVerifiedAt,day AS lastDay FROM daily_rollups ORDER BY verified_at DESC LIMIT 1',
            ),
            db.prepare('SELECT game,min(day) firstDay,max(day) lastDay FROM daily_rollups GROUP BY game'),
        ]);
        return {
            rawDays: RAW_DAYS,
            ...STATE.results[0],
            ...TOTAL.results[0],
            lastVerifiedAt: null,
            lastDay: null,
            ...LAST.results[0],
            games: GAMES.results,
        };
    }

    // Serve one closed KST day in the existing report shape. No summing of unique
    // lines or medians over different builds or dates.
    static async archiveReport(db, { game, build }, day) {
        const [SINCE] = Daily.bounds(day);
        const { results: ROWS } = await db
            .prepare(
                `SELECT d.* FROM daily_stats d JOIN daily_rollups r USING(game,day)
        WHERE d.game=? AND d.day=? AND d.build=?`,
            )
            .bind(game, day, build ?? '')
            .all();
        if (!ROWS.length) {
            return null;
        }
        const INFO = { game, build, days: 1, since: SINCE, note: LINES_NOTE };
        const STATS = { ...INFO };
        const DAILY = {
            ...INFO,
            timeZone: 'Asia/Seoul',
            daily: [],
            countries: {},
            contexts: {},
            events: {},
            completion: {},
        };
        for (const AUDIENCE of AUDIENCES) {
            const ROW = ROWS.find((r) => r.audience === AUDIENCE);
            const MEAN = (key) => (ROW ? Math.round(ROW[key] / ROW.sessions) : 0);
            const S = {
                sessions: ROW?.sessions ?? 0,
                lines: ROW?.lines ?? 0,
                returningLines: 0,
                avgPlayMs: MEAN('play_ms'),
                avgWallMs: ROW?.wall_samples ? Math.round(ROW.wall_ms / ROW.wall_samples) : 0,
                matches: ROW?.matches ?? 0,
            };
            STATS[AUDIENCE] = S;
            if (ROW) {
                DAILY.daily.push({
                    day,
                    audience: AUDIENCE,
                    sessions: S.sessions,
                    lines: S.lines,
                    newLines: ROW.new_lines,
                    avgPlayMs: S.avgPlayMs,
                    medianPlayMs: ROW.median_play_ms,
                    avgWallMs: S.avgWallMs,
                    matches: S.matches,
                });
            }
            DAILY.countries[AUDIENCE] = ROW ? JSON.parse(ROW.countries) : {};
            DAILY.contexts[AUDIENCE] = ROW ? JSON.parse(ROW.contexts) : { locale: {}, viewport: {}, touch: {} };
            DAILY.events[AUDIENCE] = ROW ? JSON.parse(ROW.events) : {};
            DAILY.completion[AUDIENCE] = ROW ? JSON.parse(ROW.completion) : {};
        }
        return { stats: STATS, daily: DAILY };
    }
}
const ROLLUP_DAY = Daily.rollupDay;
const RETENTION_REPORT = Daily.retentionReport;
const ARCHIVE_REPORT = Daily.archiveReport;
export { ROLLUP_DAY as rollupDay, RETENTION_REPORT as retentionReport, ARCHIVE_REPORT as archiveReport };
export const RAW_DAYS = 90;
export const ROLLUP_CRON = '7,22,37,52 * * * *';

// Work on the earliest eligible game-day, not a rolling subset of its sessions.
// An active session delays only its game-day. Read all clocks from the server.
const CANDIDATE = `SELECT s.game, date(s.started_at/1000,'unixepoch','+9 hours') day,
    max(EXISTS(SELECT 1 FROM batches b WHERE b.session_id=s.session_id AND b.received_at>?2)
        OR EXISTS(SELECT 1 FROM matches m WHERE m.session_id=s.session_id
            AND (m.recorded_at>?2 OR m.replay<>'null'))) AS blocked
    FROM sessions s WHERE started_at<?1 GROUP BY s.game,day
    ORDER BY blocked,day,s.game LIMIT 1`;
