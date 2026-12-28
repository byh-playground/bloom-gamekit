// GameKit 고정 문자열 생성기.
//
// 게임이 GameKit을 가져다 쓸 때 커밋 해시로 고정하면 몇 버전인지 읽을 수 없다.
// 이 도구는 버전 태그(`0.69.2` 형식, v 없음) 형태의 URL만 내놓는다.
// 해시나 브랜치 이름을 넣으면 거부한다.
//
// 사용법:
//   node project/gamekit-pin.mjs 0.69.2 simloop audio        # importmap JSON
//   node project/gamekit-pin.mjs --lock 0.69.2 simloop audio # gamekit.lock.json 뼈대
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

    static moduleUrl(version, moduleName) {
        if (!MODULE_PATTERN.test(moduleName)) {
            throw new Error(`모듈 이름 형식이 아닙니다: "${moduleName}"`);
        }
        return `${CDN_BASE}@${GamekitPin.normalizeVersion(version)}/${moduleName}.js`;
    }

    static importMap(version, moduleNames) {
        const IMPORTS = {};
        for (const NAME of moduleNames) {
            IMPORTS[`@gamekit/${NAME}`] = GamekitPin.moduleUrl(version, NAME);
        }
        return { imports: IMPORTS };
    }

    static lockFile(version, moduleNames) {
        const TAG = GamekitPin.normalizeVersion(version);
        return {
            repository: 'byh-playground/bloom-gamekit',
            version: TAG,
            tag: TAG,
            modules: Object.fromEntries(moduleNames.map((name) => [name, GamekitPin.moduleUrl(TAG, name)])),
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
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/u;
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
