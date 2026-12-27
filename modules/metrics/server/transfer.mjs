import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import console from 'node:console';
// Run from an authenticated operator machine only. No HTTP migration endpoint.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { getPlatformProxy } from 'wrangler';
import { indexArchive, loadArchive, PREFIX, replayKey, storeArchive } from './archive.js';
const { values: FLAGS, positionals: COMMANDS } = parseArgs({
    options: { remote: { type: 'boolean' }, 'persist-to': { type: 'string' } },
    allowPositionals: true,
});
const [OP] = COMMANDS;
if (
    COMMANDS.length !== 1 ||
    !['copy', 'verify', 'rebuild', 'prune'].includes(OP) ||
    Boolean(FLAGS.remote) === Boolean(FLAGS['persist-to'])
) {
    throw Error('transfer.mjs copy|verify|rebuild|prune (--persist-to PATH | --remote)');
}

async function* legacy(db) {
    let cursor = '';
    while (true) {
        const ROW = await db
            .prepare(
                `SELECT m.*,s.game,s.build FROM matches m JOIN sessions s USING(session_id)
            WHERE m.match_id>? AND m.replay<>'null' ORDER BY m.match_id LIMIT 1`,
            )
            .bind(cursor)
            .first();
        if (!ROW) {
            return;
        }
        cursor = ROW.match_id;
        yield {
            schema: 1,
            game: ROW.game,
            build: ROW.build,
            sessionId: ROW.session_id,
            id: ROW.match_id,
            mode: ROW.mode,
            recordedAt: ROW.recorded_at,
            clientEndedAt: ROW.client_ended_at,
            seed: JSON.parse(ROW.seed),
            players: JSON.parse(ROW.players),
            summary: JSON.parse(ROW.summary),
            replay: JSON.parse(ROW.replay),
        };
    }
}
async function verifyOne(env, doc) {
    const KEY = await replayKey(doc.game, doc.id);
    const ARCHIVE = await loadArchive(env, KEY);
    if (!ARCHIVE || JSON.stringify(ARCHIVE.doc) !== JSON.stringify(doc)) {
        throw Error('Original mismatch; D1 body preserved');
    }
    return ARCHIVE;
}
async function checkIndex(env, { doc, key, sha }) {
    const ROW = await env.DB.prepare(
        `SELECT 1 AS ok FROM replay_index
        WHERE match_id=? AND session_id=? AND game=? AND build=? AND mode=? AND recorded_at=? AND object_key=? AND sha256=? AND bytes=?`,
    )
        .bind(
            doc.id,
            doc.sessionId,
            doc.game,
            doc.build,
            doc.mode,
            doc.recordedAt,
            key,
            sha,
            Buffer.byteLength(JSON.stringify(doc.replay)),
        )
        .first();
    if (!ROW) {
        throw Error('Replay index mismatch');
    }
}
async function run(env) {
    let count = 0;
    for await (const DOC of legacy(env.DB)) {
        if (OP === 'rebuild') {
            break;
        }
        if (OP === 'copy') {
            await storeArchive(env, DOC);
        }
        const ORIGINAL = await verifyOne(env, DOC);
        if (OP === 'copy') {
            await indexArchive(env, ORIGINAL);
        }
        await checkIndex(env, ORIGINAL);
        count++;
    }
    if (OP === 'copy') {
        console.log({ copiedAndVerified: count });
        return;
    }
    let cursor,
        objects = 0;
    do {
        const PAGE = await env.REPLAYS.list({ prefix: PREFIX, cursor, limit: 100 });
        for (const ITEM of PAGE.objects) {
            const ORIGINAL = await loadArchive(env, ITEM.key);
            if (!ORIGINAL) {
                throw Error('Object disappeared');
            }
            if (OP === 'rebuild') {
                await indexArchive(env, ORIGINAL);
            }
            await checkIndex(env, ORIGINAL);
            objects++;
        }
        cursor = PAGE.truncated ? PAGE.cursor : undefined;
    } while (cursor);
    const SIZE = await env.DB.prepare(
        "SELECT (SELECT COUNT(*) FROM replay_index) AS entries, (SELECT COUNT(*) FROM matches WHERE replay<>'null') AS legacy",
    ).first();
    if (objects !== SIZE.entries || (OP !== 'rebuild' && count !== SIZE.legacy)) {
        throw Error('Counts changed or orphaned entry. Repair or repeat verification.');
    }
    console.log({ verified: objects, legacy: SIZE.legacy });
    if (OP !== 'prune') {
        return;
    }
    // Never bulk-clear unchecked rows. A concurrent writer cannot change the row between comparison and update.
    let pruned = 0;
    for await (const DOC of legacy(env.DB)) {
        const ITEM = await verifyOne(env, DOC);
        await checkIndex(env, ITEM);
        const RESULT = await env.DB.prepare(
            `UPDATE matches SET replay='null' WHERE match_id=? AND session_id=? AND recorded_at=?
            AND replay=? AND EXISTS (SELECT 1 FROM replay_index WHERE match_id=matches.match_id AND sha256=?)`,
        )
            .bind(DOC.id, DOC.sessionId, DOC.recordedAt, JSON.stringify(DOC.replay), ITEM.sha)
            .run();
        if (RESULT.meta.changes !== 1) {
            throw Error('Source changed');
        }
        pruned++;
    }
    console.log({ pruned });
}

const HERE = new URL('./wrangler.toml', import.meta.url);
const TEMP = await mkdtemp(join(tmpdir(), 'bloom-transfer-'));
try {
    const CONFIG = join(TEMP, 'wrangler.toml');
    const RAW = await readFile(HERE, 'utf8');
    const BINDINGS = RAW.slice(RAW.indexOf('[[r2_buckets]]'), RAW.indexOf('[vars]')).replace(
        /\[triggers\][\s\S]*?(?=\[\[d1_databases\]\])/,
        '',
    );
    if (!BINDINGS.includes('binding = "DB"') || !BINDINGS.includes('binding = "REPLAYS"')) {
        throw Error('Missing D1/R2 bindings');
    }
    const TEXT = FLAGS.remote ? BINDINGS.replaceAll('binding = ', 'remote = true\nbinding = ') : BINDINGS;
    await writeFile(CONFIG, 'name = "bloom-transfer"\ncompatibility_date = "2026-10-01"\n' + TEXT);
    const PROXY = await getPlatformProxy({
        configPath: CONFIG,
        remoteBindings: Boolean(FLAGS.remote),
        persist: FLAGS.remote ? false : { path: join(FLAGS['persist-to'], 'v3') },
        envFiles: [],
    });
    try {
        await run(PROXY.env);
    } finally {
        await PROXY.dispose();
    }
} finally {
    await rm(TEMP, { recursive: true, force: true });
}
