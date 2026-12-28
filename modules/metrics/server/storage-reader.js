import { STORAGE_POLICY, storageDay, storageState, storageTrend } from './storage-policy.js';

class StorageReader {
    static historyRow(row) {
        return { ...row, freedBytes: row.afterBytes === null ? null : Math.max(0, row.beforeBytes - row.afterBytes) };
    }

    static projectRow(row) {
        return {
            ...row,
            logicalBytes: row.archiveBytes + row.sessionBytes + row.eventBytes + row.matchBytes + row.replayBytes,
        };
    }

    static date(day) {
        return new Date(day * 86400000).toISOString().slice(0, 10);
    }

    static async readStorage(db, resource = 'summary', now = Date.now()) {
        const POLICY = STORAGE_POLICY;
        const DAY = storageDay(now);
        if (resource === 'retention') {
            return { ...POLICY };
        }
        if (resource === 'history') {
            const ROWS = await db
                .prepare(SAMPLE_SQL)
                .bind(DAY - POLICY.sampleDays + 1)
                .all();
            return { history: ROWS.results.map((row) => ({ ...row, day: StorageReader.date(row.day) })) };
        }
        if (resource === 'cleanups') {
            const ROWS = await db.prepare(HISTORY_SQL).bind(50).all();
            return { cleanups: ROWS.results.map(StorageReader.historyRow) };
        }
        if (resource === 'projects') {
            const [CURRENT, PRIOR] = await db.batch([
                db.prepare(PROJECTS_SQL),
                db.prepare('SELECT day,projects FROM storage_samples WHERE day IN (?,?)').bind(DAY - 7, DAY - 30),
            ]);
            const OLD = new Map(PRIOR.results.map((row) => [row.day, new Map(JSON.parse(row.projects))]));
            return {
                projects: CURRENT.results.map((row) => {
                    const INFO = StorageReader.projectRow(row);
                    const CHANGE = (days) =>
                        OLD.has(DAY - days) ? INFO.logicalBytes - (OLD.get(DAY - days).get(row.id) ?? 0) : null;
                    return { ...INFO, change7Bytes: CHANGE(7), change30Bytes: CHANGE(30) };
                }),
            };
        }

        if (resource !== 'summary') {
            throw new TypeError('Unknown storage resource');
        }
        const [CURRENT, STATE, SAMPLES, LAST] = await db.batch([
            db.prepare(PROJECTS_SQL),
            db.prepare('SELECT * FROM storage_state WHERE singleton=1'),
            db.prepare(SAMPLE_SQL).bind(DAY - 30),
            db.prepare(HISTORY_SQL).bind(1),
        ]);
        const INFO = STATE.results[0];
        const BYTES = STATE.meta.size_after;
        const MODE = storageState(BYTES, INFO);
        // Only maintenance clears persisted latches, never a read.
        if (INFO.paused || INFO.cleaning) {
            MODE.cleaning = true;
            MODE.paused = Boolean(INFO.paused || MODE.paused);
            MODE.status = MODE.paused ? 'emergency' : 'cleanup';
        }
        const SUM = (key) => CURRENT.results.reduce((sum, row) => sum + row[key], 0);
        return {
            database: 'bloom-metrics',
            usedBytes: BYTES,
            limitBytes: POLICY.limitBytes,
            remainingBytes: Math.max(0, POLICY.limitBytes - BYTES),
            replayBytes: SUM('replayBytes'),
            replayCount: SUM('replayCount'),
            archiveBytes: SUM('archiveBytes'),
            sessionBytes: SUM('sessionBytes'),
            eventBytes: SUM('eventBytes'),
            matchBytes: SUM('matchBytes'),
            sharedBytes: Math.max(
                0,
                BYTES - CURRENT.results.reduce((sum, row) => sum + StorageReader.projectRow(row).logicalBytes, 0),
            ),
            measuredAt: now,
            checkedAt: INFO.checked_at,
            ...MODE,
            reason: INFO.reason,
            skipped: INFO.skipped,
            ...storageTrend(SAMPLES.results, now, BYTES),
            lastCleanup: LAST.results.length ? StorageReader.historyRow(LAST.results[0]) : null,
        };
    }
}
const READ_STORAGE = StorageReader.readStorage;
export { READ_STORAGE as readStorage };
export const PROJECTS_SQL =
    'SELECT game AS id, archive_bytes AS archiveBytes, session_bytes AS sessionBytes, event_bytes AS eventBytes, match_bytes AS matchBytes, replay_bytes AS replayBytes, replay_count AS replayCount, oldest_at AS oldestAt FROM storage_projects ORDER BY replay_bytes DESC,game';
const SAMPLE_SQL =
    'SELECT day,sampled_at AS sampledAt,used_bytes AS usedBytes,replay_bytes AS replayBytes,replay_count AS replayCount FROM storage_samples WHERE day>=? ORDER BY day';
const HISTORY_SQL =
    'SELECT cleaned_at AS cleanedAt,reason,removed_count AS removedCount,removed_bytes AS removedBytes,before_bytes AS beforeBytes,after_bytes AS afterBytes FROM storage_cleanups ORDER BY cleaned_at DESC,reason LIMIT ?';
