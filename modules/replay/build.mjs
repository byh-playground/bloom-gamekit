// 월드 리플레이 규격 1. 게임이 빌드한 독립 실행 Worker만 파일로 게시한다.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { TextDecoder, isDeepStrictEqual } from 'node:util';
import { Script } from 'node:vm';

class ReplayBuild {
    static digest(bytes) {
        return createHash('sha256').update(bytes).digest('hex');
    }

    static async read(path, limit) {
        const STAT = await lstat(path);
        if (!STAT.isFile() || STAT.size > limit || !STAT.size) {
            throw new Error('invalid replay file: ' + path);
        }
        return readFile(path);
    }

    static async readManifest(path, game) {
        let bytes;
        try {
            bytes = await ReplayBuild.read(path, MAX_MANIFEST);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
            return { manifest: { protocol: 1, game, builds: {} }, sources: new Map() };
        }
        return ReplayBuild.parseManifest(bytes, game);
    }

    static parseManifest(bytes, game) {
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
        for (const [BUILD, ITEM] of Object.entries(DATA.builds)) {
            if (
                !BUILD.trim() ||
                BUILD.length > 64 ||
                typeof ITEM?.revision !== 'string' ||
                typeof ITEM?.sdk !== 'string' ||
                !COMMIT.test(ITEM?.revision) ||
                !COMMIT.test(ITEM.sdk) ||
                !Array.isArray(ITEM.sources) ||
                ITEM.sources.length < 1 ||
                ITEM.sources.length > 6
            ) {
                throw new Error('invalid replay build');
            }
            for (const { file: NAME, sha256: SHA256 } of ITEM.sources) {
                if (typeof NAME !== 'string' || !FILE.test(NAME) || typeof SHA256 !== 'string' || !HASH.test(SHA256)) {
                    throw new Error('invalid replay source');
                }
                if (SOURCES.has(NAME) && SOURCES.get(NAME) !== SHA256) {
                    throw new Error('replay source hash: ' + NAME);
                }
                SOURCES.set(NAME, SHA256);
            }
        }
        return { manifest: DATA, sources: SOURCES };
    }

    static async receive(url, limit, initial = false) {
        const RESPONSE = await globalThis.fetch(url, {
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
            referrerPolicy: 'no-referrer',
            signal: globalThis.AbortSignal.timeout(30000),
        });
        if (RESPONSE.redirected || (RESPONSE.url && RESPONSE.url !== url)) {
            throw new Error('unexpected replay URL');
        }
        if (RESPONSE.status === 404 && initial) {
            await RESPONSE.body?.cancel();
            return null;
        }
        const TYPE = RESPONSE.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const VALID =
            limit === MAX_MANIFEST
                ? TYPE === 'application/json'
                : ['text/javascript', 'application/javascript'].includes(TYPE);
        if (
            RESPONSE.status !== 200 ||
            !RESPONSE.body ||
            !VALID ||
            Number(RESPONSE.headers.get('content-length')) > limit
        ) {
            await RESPONSE.body?.cancel();
            throw new Error('unexpected replay response: ' + RESPONSE.status + ' ' + url);
        }
        const CHUNKS = [];
        let total = 0;
        for await (const CHUNK of RESPONSE.body) {
            total += CHUNK.byteLength;
            if (total > limit) {
                throw new RangeError('replay response size: ' + url);
            }
            CHUNKS.push(CHUNK);
        }
        if (!total) {
            throw new Error('empty replay response: ' + url);
        }
        return Buffer.concat(CHUNKS, total);
    }

    static async store(root, file, content, sha) {
        const PATH = join(root, file);
        try {
            await writeFile(PATH, content, { flag: 'wx' });
        } catch (error) {
            if (error.code !== 'EEXIST' || ReplayBuild.digest(await ReplayBuild.read(PATH, MAX_SOURCE)) !== sha) {
                throw error;
            }
        }
    }

    static sameBuild(info, sha, sdk, simulationVersion) {
        return (
            info.sdk === sdk &&
            info.simulationVersion === simulationVersion &&
            info.sources.length === 1 &&
            info.sources[0].sha256 === sha
        );
    }

    static async restore(root, local, game, version, firstVersion) {
        const URL_ROOT = 'https://byh-playground.github.io/' + game + '/replay/';
        const BYTES = await ReplayBuild.receive(URL_ROOT + 'manifest.json', MAX_MANIFEST, version === firstVersion);
        if (!BYTES) {
            return;
        }
        const { manifest: REMOTE, sources: SOURCES } = ReplayBuild.parseManifest(BYTES, game);
        if (!SOURCES.size) {
            throw new Error('empty published replay manifest');
        }
        for (const [KEY, INFO] of Object.entries(REMOTE.builds)) {
            if (Object.hasOwn(local.builds, KEY) && KEY !== version && !isDeepStrictEqual(INFO, local.builds[KEY])) {
                throw new Error('conflicting replay build: ' + KEY);
            }
        }
        for (const [NAME, SHA] of SOURCES) {
            const CONTENT = await ReplayBuild.receive(URL_ROOT + NAME + '?sha256=' + SHA, MAX_SOURCE);
            if (ReplayBuild.digest(CONTENT) !== SHA) {
                throw new Error('replay source hash: ' + NAME);
            }
            await ReplayBuild.store(root, NAME, CONTENT, SHA);
        }
        local.builds = { ...local.builds, ...REMOTE.builds };
    }

    /**
     * @param {{ directory: string|URL, gameId: string, version: string, simulationVersion: string, sdk: string,
     *           revision: string, entry: string|Uint8Array }} options
     * directory는 과거 빌드가 보존된 replay/ 폴더다. entry는 번들 경로가 아니라 실행 코드 자체다.
     */
    static async buildReplay(options) {
        return ReplayBuild.assemble(options);
    }

    /** 게임별 Pages 배포 폴더를 조립한다. firstVersion은 이 게임이 최초로 지원한 제품 버전이다. */
    static async publishReplay(options) {
        const FIRST = options.firstVersion;
        if (typeof FIRST !== 'string' || !FIRST.trim() || FIRST.length > 64) {
            throw new TypeError('replay firstVersion');
        }
        return ReplayBuild.assemble(options, FIRST);
    }

    static async assemble({ directory, gameId, version, simulationVersion, sdk, revision, entry }, firstVersion) {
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
        const SHA = ReplayBuild.digest(CONTENT);
        const FILE_NAME = 'player-' + SHA + '.js';
        const PATH = join(ROOT, 'manifest.json');
        const TEMP = PATH + '.tmp';
        await mkdir(ROOT, { recursive: true });
        // Exclusive creation serializes writers. Publish the manifest last, by atomic rename.
        await writeFile(TEMP, '', { flag: 'wx' });
        try {
            const { manifest: MANIFEST, sources: SOURCES } = await ReplayBuild.readManifest(PATH, gameId);
            for (const [NAME, HASH_VALUE] of SOURCES) {
                if (ReplayBuild.digest(await ReplayBuild.read(join(ROOT, NAME), MAX_SOURCE)) !== HASH_VALUE) {
                    throw new Error('replay source hash: ' + NAME);
                }
            }
            if (
                Object.hasOwn(MANIFEST.builds, version) &&
                (!firstVersion || !ReplayBuild.sameBuild(MANIFEST.builds[version], SHA, sdk, simulationVersion))
            ) {
                throw new Error('duplicate replay build: ' + version);
            }
            if (firstVersion) {
                await ReplayBuild.restore(ROOT, MANIFEST, gameId, version, firstVersion);
            }
            if (Object.hasOwn(MANIFEST.builds, version)) {
                if (!ReplayBuild.sameBuild(MANIFEST.builds[version], SHA, sdk, simulationVersion)) {
                    throw new Error('different replay build: ' + version);
                }
            } else {
                await ReplayBuild.store(ROOT, FILE_NAME, CONTENT, SHA);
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
            }
            const JSON_TEXT = JSON.stringify(MANIFEST, null, 2) + '\n';
            if (Buffer.byteLength(JSON_TEXT) > MAX_MANIFEST) {
                throw new RangeError('replay manifest size');
            }
            await writeFile(TEMP, JSON_TEXT);
            await rename(TEMP, PATH);
            return MANIFEST;
        } catch (error) {
            await unlink(TEMP);
            throw error;
        }
    }
}
const BUILD_REPLAY = ReplayBuild.buildReplay;
const PUBLISH_REPLAY = ReplayBuild.publishReplay;
export { BUILD_REPLAY as buildReplay, PUBLISH_REPLAY as publishReplay };
const MAX_MANIFEST = 1024 * 1024;
const MAX_SOURCE = 8 * 1024 * 1024;
const COMMIT = /^[a-f0-9]{40}$/;
const FILE = /^[a-zA-Z0-9_-][\w.-]{0,119}\.js$/;
const HASH = /^[a-f0-9]{64}$/;
