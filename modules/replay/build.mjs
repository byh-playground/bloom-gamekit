// 월드 리플레이 규격 1. 게임이 빌드한 독립 실행 Worker만 파일로 게시한다.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { Script } from 'node:vm';

const MAX_MANIFEST = 1024 * 1024;
const MAX_SOURCE = 8 * 1024 * 1024;
const COMMIT = /^[a-f0-9]{40}$/;
const FILE = /^[a-zA-Z0-9_-][\w.-]{0,119}\.js$/;
const HASH = /^[a-f0-9]{64}$/;

function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

async function read(path, limit) {
    const STAT = await lstat(path);
    if (!STAT.isFile() || STAT.size > limit || !STAT.size) {
        throw new Error('invalid replay file: ' + path);
    }
    return readFile(path);
}

async function readManifest(root, path, game) {
    let bytes;
    try {
        bytes = await read(path, MAX_MANIFEST);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            throw error;
        }
        return { protocol: 1, game, builds: {} };
    }
    const DATA = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (
        DATA?.protocol !== 1 ||
        DATA.game !== game ||
        !DATA.builds ||
        typeof DATA.builds !== 'object' ||
        Array.isArray(DATA.builds)
    ) {
        throw new Error('invalid replay manifest');
    }
    const SOURCES = new Map();
    for (const ITEM of Object.values(DATA.builds)) {
        if (
            !COMMIT.test(ITEM?.revision) ||
            !COMMIT.test(ITEM.sdk) ||
            !Array.isArray(ITEM.sources) ||
            ITEM.sources.length < 1 ||
            ITEM.sources.length > 6
        ) {
            throw new Error('invalid replay build');
        }
        for (const { file: NAME, sha256: SHA256 } of ITEM.sources) {
            if (typeof NAME !== 'string' || !FILE.test(NAME) || !HASH.test(SHA256)) {
                throw new Error('invalid replay source');
            }
            if (!SOURCES.has(NAME)) {
                SOURCES.set(NAME, digest(await read(join(root, NAME), MAX_SOURCE)));
            }
            if (SOURCES.get(NAME) !== SHA256) {
                throw new Error('replay source hash: ' + NAME);
            }
        }
    }
    return DATA;
}

/**
 * @param {{ directory: string|URL, gameId: string, version: string, simulationVersion: string, sdk: string,
 *           revision: string, entry: string|Uint8Array }} options
 * directory는 과거 빌드가 보존된 replay/ 폴더다. entry는 번들 경로가 아니라 실행 코드 자체다.
 */
export async function buildReplay({ directory, gameId, version, simulationVersion, sdk, revision, entry }) {
    const ROOT = directory instanceof URL ? fileURLToPath(directory) : directory;
    if (
        typeof ROOT !== 'string' ||
        !ROOT ||
        typeof gameId !== 'string' ||
        !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(gameId) ||
        typeof version !== 'string' ||
        !version.trim() ||
        version.length > 64 ||
        typeof simulationVersion !== 'string' ||
        !simulationVersion.trim() ||
        typeof sdk !== 'string' ||
        !COMMIT.test(sdk) ||
        typeof revision !== 'string' ||
        !COMMIT.test(revision) ||
        (typeof entry !== 'string' && !(entry instanceof Uint8Array))
    ) {
        throw new TypeError('replay build options');
    }
    const CONTENT = Buffer.from(entry);
    if (!CONTENT.length || CONTENT.length > MAX_SOURCE) {
        throw new RangeError('replay bundle size');
    }
    const CODE = new TextDecoder('utf-8', { fatal: true }).decode(CONTENT);
    if (!CODE.trim()) {
        throw new Error('empty replay bundle');
    }
    // Parse as a classic Worker script. Never evaluate the game's code in the build process.
    new Script(CODE);
    const SHA = digest(CONTENT);
    const FILE_NAME = 'player-' + SHA + '.js';
    const PATH = join(ROOT, 'manifest.json');
    const TEMP = PATH + '.tmp';
    await mkdir(ROOT, { recursive: true });
    // Exclusive creation serializes writers. Publish the manifest last, by atomic rename.
    await writeFile(TEMP, '', { flag: 'wx' });
    try {
        const MANIFEST = await readManifest(ROOT, PATH, gameId);
        if (Object.hasOwn(MANIFEST.builds, version)) {
            throw new Error('duplicate replay build: ' + version);
        }
        MANIFEST.builds = {
            ...MANIFEST.builds,
            [version]: {
                productVersion: version,
                simulationVersion,
                revision,
                sdk,
                sources: [{ file: FILE_NAME, sha256: SHA }],
            },
        };
        const JSON_TEXT = JSON.stringify(MANIFEST, null, 2) + '\n';
        if (Buffer.byteLength(JSON_TEXT) > MAX_MANIFEST) {
            throw new RangeError('replay manifest size');
        }
        const BUNDLE = join(ROOT, FILE_NAME);
        try {
            await writeFile(BUNDLE, CONTENT, { flag: 'wx' });
        } catch (error) {
            if (error.code !== 'EEXIST' || digest(await read(BUNDLE, MAX_SOURCE)) !== SHA) {
                throw error;
            }
        }
        await writeFile(TEMP, JSON_TEXT);
        await rename(TEMP, PATH);
        return MANIFEST;
    } catch (error) {
        await unlink(TEMP);
        throw error;
    }
}
