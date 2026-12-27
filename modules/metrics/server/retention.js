// Only the server receipt timestamp sets the retention window. Never use a device clock.
export const REPLAY_DAYS = 30;
export function replayCutoff(now = Date.now()) {
    if (!Number.isSafeInteger(now) || now <= 0) {
        throw new RangeError('invalid retention clock');
    }
    return now - REPLAY_DAYS * 86400000;
}

// Keep match_id as the idempotency key. INSERT OR IGNORE cannot revive an expired replay.
// Bound each D1 statement to limit lock time. A failed or delayed job can run again safely.
export async function expireReplays(db, now = Date.now()) {
    const CUTOFF = replayCutoff(now);
    const UPDATE = db
        .prepare(
            `UPDATE matches SET replay = 'null'
        WHERE rowid IN (SELECT rowid FROM matches
             WHERE recorded_at < ?1 AND replay <> 'null'
             ORDER BY recorded_at LIMIT 16)`,
        )
        .bind(CUTOFF);
    let total = 0;
    for (let page = 0; page < 8; page++) {
        const { meta: META } = await UPDATE.run();
        total += META.changes;
        if (META.changes < 16) {
            break;
        }
    }
    return total;
}
