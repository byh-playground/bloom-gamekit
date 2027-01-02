import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// 빌드·검증·배포가 공유하는 고정 목록입니다. manifest의 경로를 실행 경로로 신뢰하지 않습니다.

class Distribution {
    static sha256Local(bytes) {
        return createHash('sha256').update(bytes).digest('hex');
    }

    static createManifest(bundles, assets) {
        return {
            schemaVersion: 2,
            modules: BUNDLE_FILES.map((file) => ({
                file,
                sha256: Distribution.sha256Local(bundles.get(file)),
            })),
            assets: FONT_ASSETS.map(({ file, version }) => {
                const BYTES = assets.get(file);
                if (!BYTES) {
                    throw new Error(`Required font asset is missing: ${file}`);
                }
                return {
                    file,
                    version,
                    bytes: BYTES.byteLength,
                    sha256: Distribution.sha256Local(BYTES),
                };
            }),
        };
    }

    static serializeManifest(manifest) {
        return `${JSON.stringify(manifest, null, 2)}\n`;
    }

    static exactKeys(value, keys) {
        return (
            value !== null &&
            typeof value === 'object' &&
            !Array.isArray(value) &&
            Object.keys(value).length === keys.length &&
            keys.every((key) => Object.hasOwn(value, key))
        );
    }

    static parseManifest(bytes) {
        let manifest;
        try {
            manifest = JSON.parse(bytes.toString('utf8'));
        } catch {
            throw new Error('유효한 배포 manifest JSON이 필요합니다.');
        }
        if (
            !Distribution.exactKeys(manifest, ['schemaVersion', 'modules', 'assets']) ||
            manifest.schemaVersion !== 2 ||
            !Array.isArray(manifest.modules) ||
            manifest.modules.length !== BUNDLE_FILES.length ||
            manifest.modules.some(
                (entry, index) =>
                    !Distribution.exactKeys(entry, ['file', 'sha256']) ||
                    entry.file !== BUNDLE_FILES[index] ||
                    typeof entry.sha256 !== 'string' ||
                    !SHA256.test(entry.sha256),
            ) ||
            !Array.isArray(manifest.assets) ||
            manifest.assets.length !== FONT_ASSETS.length ||
            manifest.assets.some(
                (entry, index) =>
                    !Distribution.exactKeys(entry, ['file', 'version', 'bytes', 'sha256']) ||
                    entry.file !== FONT_ASSETS[index].file ||
                    entry.version !== FONT_ASSETS[index].version ||
                    !Number.isSafeInteger(entry.bytes) ||
                    entry.bytes < 1 ||
                    typeof entry.sha256 !== 'string' ||
                    !SHA256.test(entry.sha256),
            )
        ) {
            throw new Error('manifest는 고정된 모듈·font asset 목록과 크기·SHA-256을 정확한 순서로 포함해야 합니다.');
        }
        // 중복 JSON key·비표준 인코딩·불필요한 메타데이터도 canonical bytes 비교로 거부합니다.
        if (!Buffer.from(Distribution.serializeManifest(manifest)).equals(Buffer.from(bytes))) {
            throw new Error('manifest는 결정론적인 canonical JSON이어야 합니다.');
        }
        return manifest;
    }

    static async readRegularFile(path) {
        if (!(await lstat(path)).isFile()) {
            throw new Error(`배포물은 일반 파일이어야 합니다: ${path}`);
        }
        return readFile(path);
    }

    // 검증한 bytes를 반환하여 publisher가 검증 후 파일을 다시 읽지 않게 합니다.
    static async readVerifiedDistribution(root, expectedManifestHash) {
        if (
            expectedManifestHash !== undefined &&
            (typeof expectedManifestHash !== 'string' || !SHA256.test(expectedManifestHash))
        ) {
            throw new Error('유효한 manifest SHA-256이 필요합니다.');
        }
        const MANIFEST_BYTES = await Distribution.readRegularFile(resolve(root, 'dist', MANIFEST_FILE));
        const MANIFEST_HASH = Distribution.sha256Local(MANIFEST_BYTES);
        if (expectedManifestHash !== undefined && MANIFEST_HASH !== expectedManifestHash) {
            throw new Error('검사를 통과한 manifest의 SHA-256과 재빌드 결과가 다릅니다.');
        }
        const MANIFEST = Distribution.parseManifest(MANIFEST_BYTES);
        const BUNDLES = new Map(),
            ASSETS = new Map();
        for (const { file: FILE, sha256: EXPECTED_HASH } of MANIFEST.modules) {
            const BYTES = await Distribution.readRegularFile(resolve(root, 'dist', FILE));
            if (Distribution.sha256Local(BYTES) !== EXPECTED_HASH) {
                throw new Error(`${FILE}의 SHA-256이 manifest와 다릅니다.`);
            }
            BUNDLES.set(FILE, BYTES);
        }
        for (const ENTRY of MANIFEST.assets) {
            const SPEC = FONT_ASSETS.find((asset) => asset.file === ENTRY.file);
            if (!SPEC || ENTRY.version !== SPEC.version) {
                throw new Error(`지원하지 않는 font asset 경로/버전입니다: ${ENTRY.file}`);
            }
            const BYTES = await Distribution.readRegularFile(resolve(root, 'dist', ...ENTRY.file.split('/')));
            if (BYTES.byteLength !== ENTRY.bytes || Distribution.sha256Local(BYTES) !== ENTRY.sha256) {
                throw new Error(`${ENTRY.file}의 길이 또는 SHA-256이 manifest와 다릅니다.`);
            }
            ASSETS.set(ENTRY.file, BYTES);
        }
        return {
            manifest: MANIFEST,
            manifestBytes: MANIFEST_BYTES,
            manifestHash: MANIFEST_HASH,
            bundles: BUNDLES,
            assets: ASSETS,
        };
    }
}
const SHA256_LOCAL = Distribution.sha256Local;
const CREATE_MANIFEST = Distribution.createManifest;
const SERIALIZE_MANIFEST = Distribution.serializeManifest;
const PARSE_MANIFEST = Distribution.parseManifest;
const READ_VERIFIED_DISTRIBUTION = Distribution.readVerifiedDistribution;
export {
    CREATE_MANIFEST as createManifest,
    PARSE_MANIFEST as parseManifest,
    READ_VERIFIED_DISTRIBUTION as readVerifiedDistribution,
};
export const MODULES = Object.freeze([
    'interpolation',
    'rendering',
    'vector-assets',
    'vector-assets-loader',
    'input',
    'deterministic',
    'simloop',
    'simulation-host',
    'simulation-host-worker',
    'work-scheduler',
    'behavior',
    'spatial',
    'pathfield',
    'vision',
    'transport',
    'community',
    'game-server',
    'game-server-cloudflare',
    'region-sync',
    'multiplayer',
    'replay',
    'rollback',
    'camera',
    'presentation-events',
    'juice',
    'particles',
    'camera-feel',
    'blob-shadow',
    'hud',
    'emotes',
    'debug-tools',
    'audio',
    'navigation',
    'scenario',
    'object-pool',
    'geometry',
    'contact-solver',
    'motion',
    'constraints',
    'kinematics',
    'policy-training',
    'motion-training',
    'motion-matching',
    'procedural-motion',
    'steering',
    'soft-body',
    'pixel-physics',
    'bm',
    'bm-mock',
    'bm-google-ads',
    'bm-ima',
    'store',
    'store-mock',
    'save',
    'metrics',
    'pwa',
    'boot',
    'browser-loader',
    'i18n',
    'face',
    'tech-tree',
    'three-kit',
    'quality',
]);
// 게임이 로컬에서 실행하는 Node ESM 도구입니다. 브라우저 번들과 같은 manifest·dist commit으로 고정해 내려받습니다.
export const NODE_TOOLS = Object.freeze([
    Object.freeze({ name: 'replay-build', source: 'modules/replay/build.mjs' }),
    Object.freeze({ name: 'pwa-build', source: 'modules/pwa/build.js' }),
    Object.freeze({ name: 'browser-build', source: 'modules/boot/browser-release.js' }),
    Object.freeze({ name: 'boot-build', source: 'modules/boot/build.js' }),
    Object.freeze({ name: 'debug-scene', source: 'modules/debug-tools/scene-runner.js' }),
    Object.freeze({ name: 'quality-gate', source: 'modules/quality/cli.js' }),
    Object.freeze({ name: 'presentation-check', source: 'modules/quality/presentation-check.mjs' }),
]);
export const BUNDLE_FILES = Object.freeze([
    ...MODULES.map((name) => `${name}.js`),
    ...NODE_TOOLS.map(({ name }) => `${name}.mjs`),
]);
// build·publish가 dist에서 지울 수 있는 생성 파일 이름입니다.
export const BUNDLE_FILE_NAME = /^[a-z][a-z0-9-]*\.m?js$/;
export const FONT_ASSETS = Object.freeze([
    Object.freeze({
        source: 'modules/rendering/assets/fonts/noto-sans-kr-700-v1.json',
        file: 'assets/fonts/noto-sans-kr-700-v1.json',
        version: 'noto-sans-kr-700-v1',
    }),
]);
export const MANIFEST_FILE = 'manifest.json';
export const SHA256 = /^[a-f0-9]{64}$/;

export { SHA256_LOCAL as sha256 };

export { SERIALIZE_MANIFEST as serializeManifest };
