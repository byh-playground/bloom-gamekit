// GameKit 고정 문자열 생성기.
//
// 게임이 GameKit을 가져다 쓸 때 커밋 해시로 고정하면 몇 버전인지 읽을 수 없다.
// 이 도구는 버전 태그(`0.69.2` 형식, v 없음) 형태의 URL만 내놓는다.
// 해시나 브랜치 이름을 넣으면 거부한다.
//
// 사용법:
//   node project/gamekit-pin.mjs 0.69.2 simloop audio        # importmap JSON
//   node project/gamekit-pin.mjs --lock 0.69.2 simloop audio # gamekit.lock.json 뼈대
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

class GamekitPin {
    static normalizeVersion(input) {
        const VERSION = String(input ?? '').replace(/^v/u, '');
        if (!VERSION_PATTERN.test(VERSION)) {
            throw new Error(
                `버전 태그 형식이 아닙니다: "${input}". 해시·브랜치가 아닌 0.69.2 같은 버전 태그를 넣으세요.`,
            );
        }
        return VERSION;
    }

    static verify(version, moduleNames) {
        const TAG = GamekitPin.normalizeVersion(version);
        for (const NAME of moduleNames) {
            if (typeof NAME !== 'string' || !MODULE_PATTERN.test(NAME)) {
                throw new Error(`모듈 이름 형식이 아닙니다: "${NAME}"`);
            }
        }
        const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
        // A caller running from a hook may point Git at the consumer's repository.
        for (const KEY of [
            'GIT_DIR',
            'GIT_COMMON_DIR',
            'GIT_WORK_TREE',
            'GIT_INDEX_FILE',
            'GIT_OBJECT_DIRECTORY',
            'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        ]) {
            delete ENV[KEY];
        }
        const DIR = mkdtempSync(join(tmpdir(), 'gamekit-pin-'));
        try {
            const GIT = (...args) =>
                execFileSync('git', args, {
                    cwd: DIR,
                    timeout: 60000,
                    maxBuffer: 64 * 1024 * 1024,
                    env: ENV,
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            GIT('init', '--bare', '--quiet');
            GIT(
                'fetch',
                '--quiet',
                '--no-tags',
                '--depth=1',
                'https://github.com/byh-playground/bloom-gamekit.git',
                `refs/tags/v${TAG}`,
            );
            const MANIFEST = JSON.parse(GIT('show', 'FETCH_HEAD:manifest.json').toString());
            for (const NAME of new Set(moduleNames)) {
                const FILE = NAME + '.js';
                const ENTRY = MANIFEST.modules.find((item) => item.file === FILE);
                if (!ENTRY) {
                    throw new Error(`배포 모듈 없음: ${FILE}`);
                }
                const BYTES = GIT('show', `FETCH_HEAD:${FILE}`);
                if (!BYTES.length || createHash('sha256').update(BYTES).digest('hex') !== ENTRY.sha256) {
                    throw new Error(`배포 파일 불일치: ${FILE}`);
                }
            }
            return TAG;
        } finally {
            rmSync(DIR, { recursive: true, force: true });
        }
    }

    static moduleUrl(version, moduleName) {
        return GamekitPin.url(GamekitPin.verify(version, [moduleName]), moduleName);
    }

    static url(version, moduleName) {
        return `${CDN_BASE}@${version}/${moduleName}.js`;
    }

    static importMap(version, moduleNames) {
        const TAG = GamekitPin.verify(version, moduleNames);
        const IMPORTS = {};
        for (const NAME of moduleNames) {
            IMPORTS[`@gamekit/${NAME}`] = GamekitPin.url(TAG, NAME);
        }
        return { imports: IMPORTS };
    }

    static lockFile(version, moduleNames) {
        const TAG = GamekitPin.verify(version, moduleNames);
        return {
            repository: 'byh-playground/bloom-gamekit',
            version: TAG,
            tag: TAG,
            modules: Object.fromEntries(moduleNames.map((name) => [name, GamekitPin.url(TAG, name)])),
        };
    }

    static main(argv) {
        const ARGS = [...argv];
        const LOCK = ARGS[0] === '--lock';
        if (LOCK) {
            ARGS.shift();
        }
        const [VERSION, ...MODULES] = ARGS;
        if (!VERSION || MODULES.length === 0) {
            console.error('사용법: node project/gamekit-pin.mjs [--lock] <버전 태그> <모듈...>');
            process.exitCode = 1;
            return;
        }
        const OUTPUT = LOCK ? GamekitPin.lockFile(VERSION, MODULES) : GamekitPin.importMap(VERSION, MODULES);
        console.log(JSON.stringify(OUTPUT, null, 4));
    }
}
const NORMALIZE_VERSION = GamekitPin.normalizeVersion;
const MODULE_URL = GamekitPin.moduleUrl;
const IMPORT_MAP = GamekitPin.importMap;
const LOCK_FILE = GamekitPin.lockFile;
export {
    NORMALIZE_VERSION as normalizeVersion,
    MODULE_URL as moduleUrl,
    IMPORT_MAP as importMap,
    LOCK_FILE as lockFile,
};
const VERSION_PATTERN = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const MODULE_PATTERN = /^[a-z][a-z0-9-]*$/u;
const CDN_BASE = 'https://cdn.jsdelivr.net/gh/byh-playground/bloom-gamekit';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        GamekitPin.main(process.argv.slice(2));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
