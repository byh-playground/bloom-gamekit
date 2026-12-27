import { isName, jsonBytes, MAX_REPLAY_BYTES } from '../protocol.js';

export const PREFIX = 'replays/v1/';
const UTF8 = new TextEncoder();
async function digest(text) {
    const BUFFER = await crypto.subtle.digest('SHA-256', UTF8.encode(text));
    return Array.from(new Uint8Array(BUFFER), (n) => n.toString(16).padStart(2, '0')).join('');
}
export async function replayKey(game, id) {
    return PREFIX + (await digest(JSON.stringify([game, id]))) + '.json';
}
function validate(doc) {
    if (
        doc?.schema !== 1 ||
        ![doc.game, doc.id, doc.sessionId, doc.build, doc.mode].every(isName) ||
        !Number.isSafeInteger(doc.recordedAt) ||
        doc.recordedAt < 0 ||
        doc.replay == null ||
        jsonBytes(doc.replay) > MAX_REPLAY_BYTES ||
        !Array.isArray(doc.players) ||
        !doc.summary
    ) {
        throw Error('Invalid replay object');
    }
}
export async function loadArchive(env, key, expected) {
    const OBJECT = await env.REPLAYS.get(key);
    if (!OBJECT) {
        return null;
    }
    const BODY = await OBJECT.text();
    const SHA = await digest(BODY);
    const DOC = JSON.parse(BODY);
    validate(DOC);
    if (
        SHA !== OBJECT.customMetadata?.sha256 ||
        (expected && SHA !== expected) ||
        key !== (await replayKey(DOC.game, DOC.id))
    ) {
        throw Error('Replay archive verification failed');
    }
    return { doc: DOC, key, sha: SHA };
}

// 여러 참가자가 같은 경기를 전송해도 최초 원본을 보존한다.
export async function storeArchive(env, doc) {
    validate(doc);
    const KEY = await replayKey(doc.game, doc.id);
    const BODY = JSON.stringify(doc);
    const SHA = await digest(BODY);
    const OBJECT = await env.REPLAYS.put(KEY, BODY, {
        onlyIf: new Headers({ 'If-None-Match': '*' }),
        httpMetadata: { contentType: 'application/json' },
        customMetadata: { sha256: SHA },
    });
    if (OBJECT) {
        return { doc, key: KEY, sha: SHA };
    }
    const PRIOR = await loadArchive(env, KEY);
    if (!PRIOR) {
        throw Error('Replay changed during upload');
    }
    return PRIOR;
}

// D1에는 세션과 일반 경기 통계가 남는다. 색인만 잃어버려도 R2에서 다시 구성할 수 있다.
export function matchStatement(db, doc) {
    return db
        .prepare(
            `INSERT OR IGNORE INTO matches
        (match_id,session_id,mode,seed,players,summary,replay,recorded_at,client_ended_at)
        SELECT ?1,?2,?3,?4,?5,?6,'null',?7,?8 WHERE EXISTS
        (SELECT 1 FROM sessions WHERE session_id=?2 AND game=?9 AND build=?10)`,
        )
        .bind(
            doc.id,
            doc.sessionId,
            doc.mode,
            JSON.stringify(doc.seed),
            JSON.stringify(doc.players),
            JSON.stringify(doc.summary),
            doc.recordedAt,
            doc.clientEndedAt,
            doc.game,
            doc.build,
        );
}
export async function indexArchive(env, { doc, key, sha }) {
    const INDEX = env.DB.prepare(
        `INSERT INTO replay_index
        (match_id, session_id, game, build, mode, recorded_at, object_key, bytes, sha256)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE EXISTS
        (SELECT 1 FROM matches m JOIN sessions s USING(session_id) WHERE
        m.match_id=?1 AND m.session_id=?2 AND s.game=?3 AND s.build=?4 AND m.mode=?5 AND m.recorded_at=?6)
        ON CONFLICT(match_id) DO UPDATE SET session_id=excluded.session_id,game=excluded.game,build=excluded.build,
        mode=excluded.mode,recorded_at=excluded.recorded_at,object_key=excluded.object_key,
        bytes=excluded.bytes,sha256=excluded.sha256`,
    ).bind(doc.id, doc.sessionId, doc.game, doc.build, doc.mode, doc.recordedAt, key, jsonBytes(doc.replay), sha);
    const [, RESULT] = await env.DB.batch([matchStatement(env.DB, doc), INDEX]);
    if (!RESULT.meta.changes) {
        throw Error('Replay identity conflict');
    }
}

// 정기 검사에서는 원본과 색인을 독립적으로 순회한다. 끝까지 가야 처음으로 되돌아간다.
export async function repairPage(env) {
    const STATE = await env.DB.prepare('SELECT job,cursor FROM replay_repair').all();
    const POSITIONS = Object.fromEntries(STATE.results.map((entry) => [entry.job, entry.cursor]));
    const PAGE = await env.REPLAYS.list({
        prefix: PREFIX,
        limit: 8,
        cursor: POSITIONS.archive || undefined,
        include: ['customMetadata'],
    });
    for (const OBJECT of PAGE.objects) {
        const ROW = await env.DB.prepare('SELECT sha256 FROM replay_index WHERE object_key=?').bind(OBJECT.key).first();
        if (!ROW || ROW.sha256 !== OBJECT.customMetadata?.sha256) {
            const FOUND = await loadArchive(env, OBJECT.key);
            if (FOUND) {
                await indexArchive(env, FOUND);
            }
        }
    }
    const ROWS = await env.DB.prepare(
        'SELECT object_key,sha256 FROM replay_index WHERE object_key>? ORDER BY object_key LIMIT 8',
    )
        .bind(POSITIONS.orphans || '')
        .all();
    for (const ROW of ROWS.results) {
        const INFO = await env.REPLAYS.head(ROW.object_key);
        if (!INFO) {
            await env.DB.prepare('DELETE FROM replay_index WHERE object_key=? AND sha256=?')
                .bind(ROW.object_key, ROW.sha256)
                .run();
        }
    }
    const SAVE = env.DB.prepare('INSERT OR REPLACE INTO replay_repair(job,cursor) VALUES (?,?)');
    await env.DB.batch([
        SAVE.bind('archive', PAGE.truncated ? PAGE.cursor : null),
        SAVE.bind('orphans', ROWS.results.at(-1)?.object_key ?? null),
    ]);
}
