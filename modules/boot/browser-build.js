import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { stripSourceLoader, readRoots, relativeCode, renderHtml, resources } from './browser-html.js';

class BrowserBuild {
    static integrity(bytes) {
        return 'sha256-' + createHash('sha256').update(bytes).digest('base64');
    }

    static local(root, file) {
        const PATH = relative(root, file).split(sep).join('/');
        if (!PATH || PATH.startsWith('../') || PATH === '..' || isAbsolute(PATH)) {
            throw Error('Outside staged game: ' + file);
        }
        return PATH;
    }

    static async checked(root, path) {
        if (!path || relativeCode(path) !== path) {
            throw Error('Invalid staged file: ' + path);
        }
        const FILE = resolve(root, path);
        if (BrowserBuild.local(root, await realpath(FILE)) !== path) {
            throw Error('Staged file alias: ' + path);
        }
        return FILE;
    }

    static pattern(value) {
        if (value instanceof RegExp) {
            return value;
        }
        return new RegExp(
            '^' +
                value
                    .split('*')
                    .map((v) => v.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
                    .join('.*') +
                '$',
        );
    }

    // Keep asset, worker and runtime references relative to their original module.
    // esbuild's parser substitutes only real import.meta.url expressions, not comments or strings.
    static async preserveUrls(build, source, path) {
        if (!source.includes('import.meta.url')) {
            return source;
        }
        const RESULT = await build({
            stdin: { contents: source, sourcefile: path },
            define: { 'import.meta.url': '__gamekitOriginalModuleUrl' },
            banner: {
                js:
                    'const __gamekitOriginalModuleUrl = new URL(' +
                    JSON.stringify('../' + path) +
                    ',import.meta.url).href;',
            },
            format: 'esm',
            target: 'es2022',
            write: false,
            charset: 'utf8',
            logLevel: 'silent',
        });
        return RESULT.outputFiles[0].text;
    }

    static async bundle(root, build, plan, external) {
        const PATTERNS = external.map(BrowserBuild.pattern);
        const ALIASES = Object.entries(plan.map)
            .filter(([key]) => key.endsWith('/'))
            .sort(([a], [b]) => b.length - a.length);
        const PLUGIN = {
            name: 'gamekit-browser',
            setup(builder) {
                builder.onResolve({ filter: /.*/ }, async (args) => {
                    if (args.kind === 'entry-point') {
                        return;
                    }
                    const RAW = args.path;
                    const PREFIX = ALIASES.find(([key]) => RAW.startsWith(key));
                    const ALIAS = Object.hasOwn(plan.map, RAW)
                        ? plan.map[RAW]
                        : PREFIX
                          ? PREFIX[1] + RAW.slice(PREFIX[0].length)
                          : null;
                    if (/^(?:https?:|data:|\/\/)/.test(ALIAS ?? RAW)) {
                        return { path: RAW, external: true };
                    }
                    if (!ALIAS && !RAW.startsWith('.')) {
                        throw Error('Unmapped browser dependency: ' + RAW);
                    }
                    const PATH = ALIAS
                        ? relativeCode(ALIAS)
                        : BrowserBuild.local(root, resolve(args.resolveDir, RAW.split(/[?#]/, 1)[0]));
                    if (
                        PATTERNS.some((p) => p.test(RAW) || p.test(PATH)) ||
                        /(?:^|\/)simulation-assets\.js$/.test(PATH)
                    ) {
                        await BrowserBuild.checked(root, PATH);
                        return { path: '../' + PATH, external: true };
                    }
                    return { path: resolve(root, PATH) };
                });
                builder.onLoad({ filter: /.*/ }, async (args) => {
                    const PATH = BrowserBuild.local(root, args.path);
                    const FILE = await BrowserBuild.checked(root, PATH);
                    if (!/\.m?js$/i.test(PATH)) {
                        return;
                    }
                    return {
                        contents: await BrowserBuild.preserveUrls(build, await readFile(FILE, 'utf8'), PATH),
                        loader: 'js',
                    };
                });
            },
        };
        return build({
            absWorkingDir: root,
            entryPoints: plan.roots.map((p) => resolve(root, p)),
            bundle: true,
            format: 'esm',
            splitting: true,
            target: 'es2022',
            charset: 'utf8',
            entryNames: '[name]-[hash]',
            chunkNames: 'shared-[hash]',
            outdir: DIR,
            write: false,
            metafile: true,
            plugins: [PLUGIN],
            logLevel: 'silent',
        });
    }

    static async classicBundle(root, build, files) {
        if (!files.length) {
            throw Error('Expected ordered classic scripts');
        }
        const SOURCES = await Promise.all(
            files.map(async (path) => readFile(await BrowserBuild.checked(root, path), 'utf8')),
        );
        const CODE = SOURCES.join('\n;\n');
        await build({ stdin: { contents: CODE }, write: false, logLevel: 'silent' });
        return {
            path: 'gamekit-classic-' + createHash('sha256').update(CODE).digest('hex').slice(0, 24) + '.js',
            code: CODE,
        };
    }

    static async buildClassic({ outDir, build, files }) {
        const ROOT = await realpath(outDir);
        const GROUP = await BrowserBuild.classicBundle(ROOT, build, files);
        await writeFile(resolve(ROOT, GROUP.path), GROUP.code, { flag: 'wx' });
        return GROUP.path;
    }

    static outputPath(path) {
        return path.startsWith(DIR + '/') || /^gamekit-classic-[0-9a-f]{24}\.js$/.test(path);
    }

    static async buildBrowserRelease({
        outDir,
        build,
        entries = [],
        loader,
        external = [],
        classic = [],
        community = false,
    }) {
        if (typeof build !== 'function' || typeof loader !== 'string' || !loader.trim()) {
            throw Error('Supply esbuild.build and GameKit loader source');
        }
        const ROOT = await realpath(outDir);
        const INDEX = await BrowserBuild.checked(ROOT, 'index.html');
        const HTML = stripSourceLoader(await readFile(INDEX, 'utf8'));
        const PLAN = readRoots(HTML, entries, classic, community);
        const LOADER = loader.replaceAll(/<\/script/gi, '<\\/script');
        const DATA = {
            version: 1,
            community: PLAN.community,
            loader: BrowserBuild.integrity(LOADER),
            entries: {},
            classic: PLAN.classic,
            preloads: [],
            files: {},
        };
        const OUTPUTS = new Map();
        if (PLAN.roots.length) {
            const RESULT = await BrowserBuild.bundle(ROOT, build, PLAN, external);
            for (const FILE of RESULT.outputFiles) {
                OUTPUTS.set(BrowserBuild.local(ROOT, FILE.path), FILE.contents);
            }
            const RECORDS = RESULT.metafile.outputs;
            const PRELOADS = new Set();
            function preload(path) {
                if (PRELOADS.has(path)) {
                    return;
                }
                PRELOADS.add(path);
                for (const EDGE of RECORDS[path].imports) {
                    if (EDGE.kind === 'import-statement' && !EDGE.external) {
                        preload(EDGE.path);
                    }
                }
            }
            for (const [FILE, INFO] of Object.entries(RECORDS)) {
                if (PLAN.roots.includes(INFO.entryPoint)) {
                    DATA.entries[INFO.entryPoint] = FILE;
                    if (PLAN.documentRoots.includes(INFO.entryPoint)) {
                        preload(FILE);
                    }
                }
            }
            if (Object.keys(DATA.entries).length !== PLAN.roots.length) {
                throw Error('Incomplete browser bundle');
            }
            DATA.preloads = [...PRELOADS];
        }
        if (PLAN.classic.length) {
            const GROUP = await BrowserBuild.classicBundle(ROOT, build, PLAN.classic);
            DATA.classicFile = GROUP.path;
            OUTPUTS.set(GROUP.path, GROUP.code);
        }
        for (const [PATH, BYTES] of OUTPUTS) {
            DATA.files[PATH] = BrowserBuild.integrity(BYTES);
        }
        const STAGED = renderHtml(HTML, LOADER, DATA);
        await mkdir(resolve(ROOT, DIR));
        for (const [PATH, BYTES] of OUTPUTS) {
            if (!BrowserBuild.outputPath(PATH) || relativeCode(PATH) !== PATH) {
                throw Error('Invalid bundle path');
            }
            await writeFile(resolve(ROOT, PATH), BYTES, { flag: 'wx' });
        }
        await writeFile(resolve(ROOT, MANIFEST), JSON.stringify(DATA, null, 2) + '\n', { flag: 'wx' });
        await writeFile(INDEX, STAGED);
        return BrowserBuild.verifyBrowserRelease({ outDir, community });
    }

    static async verifyBrowserRelease({ outDir, community = false }) {
        const ROOT = await realpath(outDir);
        const HTML = await readFile(await BrowserBuild.checked(ROOT, 'index.html'), 'utf8');
        const DATA = JSON.parse(await readFile(await BrowserBuild.checked(ROOT, MANIFEST), 'utf8'));
        if (DATA.version !== 1 || (!Object.keys(DATA.entries).length && !DATA.classicFile)) {
            throw Error('Invalid GameKit release manifest');
        }
        const LINKS = new Set();
        const SCRIPTS = new Set();
        let loaders = 0;
        let marker = 0;
        let games = 0;
        let imports = {};
        const URLS = new Map();
        resources(HTML, ({ attrs, content, kind, module, link, path, inline, src, type }) => {
            if (type === 'importmap') {
                imports = JSON.parse(content).imports ?? {};
            }
            if (attrs.has('data-gamekit-source')) {
                throw Error('Unexpected source loader');
            }
            if (kind === 'meta' && attrs.get('name') === 'bloom-gamekit-release' && attrs.get('content') === '1') {
                marker++;
            }
            if (attrs.has('data-gamekit-loader')) {
                if (BrowserBuild.integrity(content) !== DATA.loader || LINKS.size || SCRIPTS.size) {
                    throw Error('Invalid GameKit loader');
                }
                loaders++;
            }
            if (attrs.has('data-community-entry')) {
                if (!link || !Object.values(DATA.entries).includes(path) || attrs.has('media')) {
                    throw Error('Invalid Community entry');
                }
                games++;
            }
            if (inline) {
                return;
            }
            if ((module && path) || attrs.has('data-gamekit-boot')) {
                if (!attrs.has(link ? 'data-gamekit-preload' : 'data-gamekit-boot')) {
                    throw Error('Missing GameKit boot marker');
                }
                if (URLS.has(path) && URLS.get(path) !== src) {
                    throw Error('Script and preload URLs differ');
                }
                URLS.set(path, src);
                if (!DATA.files[path] || attrs.get('integrity') !== DATA.files[path]) {
                    throw Error('Unverified browser entry: ' + path);
                }
                (link ? LINKS : SCRIPTS).add(path);
            }
        });
        for (const [PATH, SRC] of URLS) {
            const MAPPED = imports['./' + PATH];
            if (MAPPED && MAPPED !== SRC) {
                throw Error('Release URL differs from import map: ' + SRC);
            }
        }
        if (loaders !== 1 || marker !== 1 || games !== Number(community || DATA.community)) {
            throw Error('Missing or duplicate loader, release marker or Community entry');
        }
        if (
            DATA.boots.some((p) => !SCRIPTS.has(p)) ||
            DATA.preloads.some((p) => !LINKS.has(p)) ||
            (DATA.classicFile && !SCRIPTS.has(DATA.classicFile))
        ) {
            throw Error('Missing browser preload or classic script');
        }
        for (const [PATH, HASH] of Object.entries(DATA.files)) {
            if (
                !BrowserBuild.outputPath(PATH) ||
                BrowserBuild.integrity(await readFile(await BrowserBuild.checked(ROOT, PATH))) !== HASH
            ) {
                throw Error('Invalid browser output: ' + PATH);
            }
        }
        return DATA;
    }
}
const BUILD_CLASSIC = BrowserBuild.buildClassic;
const BUILD_BROWSER_RELEASE = BrowserBuild.buildBrowserRelease;
const VERIFY_BROWSER_RELEASE = BrowserBuild.verifyBrowserRelease;
export {
    BUILD_CLASSIC as buildClassic,
    BUILD_BROWSER_RELEASE as buildBrowserRelease,
    VERIFY_BROWSER_RELEASE as verifyBrowserRelease,
};
const DIR = 'gamekit-app';
const MANIFEST = 'gamekit-release.json';
