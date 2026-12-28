import { argv } from 'node:process';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildBrowserRelease, verifyBrowserRelease } from './browser-build.js';

class BrowserRelease {
    static async stageBrowserRelease(options) {
        const REQUIRE = createRequire(import.meta.url);
        const ESBUILD = REQUIRE('esbuild');
        if (ESBUILD.version !== '0.28.2') {
            throw Error('Install esbuild@0.28.2 next to browser-build.mjs');
        }
        const LOADER = await readFile(new URL('./browser-loader.js', import.meta.url), 'utf8');
        return buildBrowserRelease({ ...options, build: ESBUILD.build, loader: LOADER });
    }
}
const STAGE_BROWSER_RELEASE = BrowserRelease.stageBrowserRelease;
export { STAGE_BROWSER_RELEASE as stageBrowserRelease };
export * from './browser-build.js';

if (argv[1] && import.meta.url === pathToFileURL(resolve(argv[1])).href) {
    const [COMMAND, OUT_DIR, CONFIG, ...REST] = argv.slice(2);
    if (!['stage', 'verify'].includes(COMMAND) || !OUT_DIR || REST.length) {
        throw Error('Usage: node browser-build.mjs stage|verify <staged-root> [config.json]');
    }
    const OPTIONS = CONFIG ? JSON.parse(await readFile(CONFIG, 'utf8')) : {};
    if (Object.keys(OPTIONS).some((key) => !['entries', 'external', 'classic', 'community'].includes(key))) {
        throw Error('Unexpected browser release option');
    }
    const RUN = COMMAND === 'stage' ? BrowserRelease.stageBrowserRelease : verifyBrowserRelease;
    await RUN({ ...OPTIONS, outDir: resolve(OUT_DIR) });
    console.log('GameKit browser release', COMMAND, OUT_DIR);
}
