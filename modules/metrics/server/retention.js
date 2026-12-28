import { STORAGE_POLICY as POLICY, storageDay, storageState } from './storage-policy.js';
import { PROJECTS_SQL } from './storage-reader.js';

class Retention {
    static replayCutoff(now = Date.now()) {
        if (!Number.isSafeInteger(now) || now <= 0) {
            throw new RangeError('invalid retention clock');
        }
        return now - REPLAY_DAYS * DAY;
    }

    static measured(meta) {
        return meta.size_after;
    }

    // The scheduled job is the only writer that may resume recordings.
    // An incoming replay can raise the alarm before the next scheduled run.
    static async admission(db, measure = Retention.measured) {
        const STATE = await db.prepare('SELECT cleaning,paused FROM storage_state WHERE singleton=1').all();
        const MODE = storageState(measure(STATE.meta), STATE.results[0]);
        if (MODE.cleaning && (!STATE.results[0].cleaning || (MODE.paused && !STATE.results[0].paused))) {
            await db
                .prepare(
                    'UPDATE storage_state SET cleaning=1,paused=max(paused,?),generation=generation+1 WHERE singleton=1',
                )
                .bind(Number(MODE.paused))
                .run();
        }
    }

    // Keep the lease predicate and both selections in the same D1 transaction.
    // If a job stops after the batch commits, the audit still counts the removed
    // bodies and leaves the unknown physical space saving explicitly unset.
    static async trim(db, run, reason, now, before, count, measure) {
        const PICK = `SELECT match_id,bytes FROM storage_replays
        WHERE recorded_at < ?1 AND EXISTS (SELECT 1 FROM storage_state WHERE singleton=1 AND lease=?2)
        ORDER BY recorded_at,match_id LIMIT ?3`;
        const LIMIT = reason === 'age' ? Retention.replayCutoff(now) : Number.MAX_SAFE_INTEGER;
        const LOG = db
            .prepare(
                `INSERT INTO storage_cleanups(run_id,reason,cleaned_at,before_bytes,removed_count,removed_bytes)
        SELECT ?2,?4,?5,?6,count(*),sum(bytes) FROM (${PICK}) HAVING count(*)>0
        ON CONFLICT(run_id,reason) DO UPDATE SET removed_count=removed_count+excluded.removed_count,
        removed_bytes=removed_bytes+excluded.removed_bytes,after_bytes=NULL`,
            )
            .bind(LIMIT, run, count, reason, now, before);
        const UPDATE = db
            .prepare(
                `UPDATE matches SET replay='null' WHERE match_id IN (SELECT match_id FROM (${PICK})) RETURNING 1 AS removed`,
            )
            .bind(LIMIT, run, count);
        const [, RESULT] = await db.batch([LOG, UPDATE]);
        const AFTER = measure(RESULT.meta);
        storageState(AFTER);
        if (RESULT.results.length) {
            await db
                .prepare('UPDATE storage_cleanups SET after_bytes=? WHERE run_id=? AND reason=?')
                .bind(AFTER, run, reason)
                .run();
        }
        return { bytes: AFTER, count: RESULT.results.length };
    }

    static async snapshot(db, now) {
        const TODAY = storageDay(now);
        const ROWS = await db.prepare(PROJECTS_SQL).all();
        const MAP = ROWS.results.map((row) => [
            row.id,
            row.archiveBytes + row.sessionBytes + row.eventBytes + row.matchBytes + row.replayBytes,
        ]);
        const TOTAL = (key) => ROWS.results.reduce((sum, row) => sum + row[key], 0);
        storageState(ROWS.meta.size_after);
        await db.batch([
            db
                .prepare(
                    `INSERT OR IGNORE INTO storage_samples(day,sampled_at,used_bytes,replay_bytes,replay_count,projects)
            VALUES(?,?,?,?,?,?)`,
                )
                .bind(
                    TODAY,
                    now,
                    ROWS.meta.size_after,
                    TOTAL('replayBytes'),
                    TOTAL('replayCount'),
                    JSON.stringify(MAP),
                ),
            db.prepare('DELETE FROM storage_samples WHERE day<?').bind(TODAY - POLICY.sampleDays + 1),
            db.prepare('DELETE FROM storage_cleanups WHERE cleaned_at<?').bind(now - POLICY.cleanupHistoryDays * DAY),
        ]);
    }

    static async maintainStorage(db, now = Date.now(), measure = Retention.measured) {
        const CUTOFF = Retention.replayCutoff(now);
        const RUN = crypto.randomUUID();
        const LOCK = await db
            .prepare(
                `UPDATE storage_state SET lease=?,lease_until=? WHERE singleton=1 AND lease_until<=?
        RETURNING cleaning,paused,stalled_bytes,generation`,
            )
            .bind(RUN, now + 600000, now)
            .all();
        const PREVIOUS = LOCK.results[0];
        if (!PREVIOUS) {
            return { busy: true, age: 0, capacity: 0 };
        }
        try {
            let bytes = measure(LOCK.meta);
            let mode = storageState(bytes, PREVIOUS);
            if (mode.cleaning) {
                await db
                    .prepare('UPDATE storage_state SET cleaning=1,paused=max(paused,?) WHERE lease=?')
                    .bind(Number(mode.paused), RUN)
                    .run();
            }
            let age = 0,
                capacity = 0,
                reason = null,
                stalled = null;
            for (let page = 0; page < MAX_PAGES; page++) {
                const ROWS = await db
                    .prepare('SELECT bytes,recorded_at FROM storage_replays ORDER BY recorded_at,match_id LIMIT ?')
                    .bind(PAGE)
                    .all();
                const OLD = ROWS.results.filter((row) => row.recorded_at < CUTOFF).length;
                if (!OLD && !mode.cleaning) {
                    break;
                }
                if (!ROWS.results.length) {
                    reason = 'no_replays';
                    break;
                }
                if (!OLD && PREVIOUS.stalled_bytes !== null && bytes >= PREVIOUS.stalled_bytes) {
                    reason = 'no_progress';
                    stalled = PREVIOUS.stalled_bytes;
                    break;
                }
                let count = OLD;
                if (!OLD) {
                    let need = bytes - POLICY.targetBytes;
                    for (const ROW of ROWS.results) {
                        count++;
                        need -= ROW.bytes;
                        if (need <= 0) {
                            break;
                        }
                    }
                }
                const RESULT = await Retention.trim(db, RUN, OLD ? 'age' : 'capacity', now, bytes, count, measure);
                if (!RESULT.count) {
                    throw Error('Storage lease lost');
                }
                if (OLD) {
                    age += RESULT.count;
                } else {
                    capacity += RESULT.count;
                }
                const BEFORE = bytes;
                bytes = RESULT.bytes;
                mode = storageState(bytes, mode);
                if (!OLD && bytes >= BEFORE) {
                    stalled = bytes;
                    reason = 'no_progress';
                    break;
                }
                if (page === MAX_PAGES - 1 && (mode.cleaning || OLD === PAGE)) {
                    reason = 'batch_limit';
                }
            }

            const SAMPLED = await db
                .prepare('SELECT day FROM storage_samples WHERE day=?')
                .bind(storageDay(now))
                .first();
            if (!SAMPLED) {
                await Retention.snapshot(db, now);
            }
            await db
                .prepare(
                    `UPDATE storage_state SET cleaning=CASE WHEN generation=?1 THEN ?2 ELSE max(cleaning,?2) END,
                paused=CASE WHEN generation=?1 THEN ?3 ELSE max(paused,?3) END,
                checked_at=?4,reason=?5,stalled_bytes=?6,lease=NULL,lease_until=0
            WHERE singleton=1 AND lease=?7`,
                )
                .bind(PREVIOUS.generation, Number(mode.cleaning), Number(mode.paused), now, reason, stalled, RUN)
                .run();
            return { age, capacity, reason, ...mode };
        } catch (error) {
            await db
                .prepare(
                    "UPDATE storage_state SET lease=NULL,lease_until=0,reason='failed' WHERE singleton=1 AND lease=?",
                )
                .bind(RUN)
                .run();
            throw error;
        }
    }
}
const REPLAY_CUTOFF = Retention.replayCutoff;
const ADMISSION = Retention.admission;
const MAINTAIN_STORAGE = Retention.maintainStorage;
export { REPLAY_CUTOFF as replayCutoff, ADMISSION as admission, MAINTAIN_STORAGE as maintainStorage };
export const REPLAY_DAYS = POLICY.retentionDays;
const DAY = 86400000;
const PAGE = 16;
const MAX_PAGES = 8;
