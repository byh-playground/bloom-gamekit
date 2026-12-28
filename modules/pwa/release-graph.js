import { parse } from 'acorn';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

class ReleaseGraph {
    static within(root, path) {
        const RELATIVE_PATH = relative(root, path);
        return RELATIVE_PATH !== '..' && !RELATIVE_PATH.startsWith('..' + sep) && !isAbsolute(RELATIVE_PATH);
    }

    static attribute(tag, name) {
        const MATCH = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'` + '`' + `=<>]+))`, 'i').exec(tag);
        return (
            MATCH && {
                source: MATCH[0],
                value: MATCH[1] ?? MATCH[2] ?? MATCH[3],
                quote: MATCH[1] !== undefined ? '"' : MATCH[2] !== undefined ? "'" : '',
            }
        );
    }

    static resource(tag) {
        const SCRIPT = /^<script\b/i.test(tag);
        const TYPE = (ReleaseGraph.attribute(tag, SCRIPT ? 'type' : 'rel')?.value ?? '').trim().toLowerCase();
        const MODULE = TYPE === 'module' || TYPE === 'modulepreload';
        const CSS = !SCRIPT && TYPE.split(/\s+/).includes('stylesheet');
        const CLASSIC = SCRIPT && (!TYPE || /^(?:application|text)\/(?:x-)?(?:java|ecma)script(?:;.*)?$/.test(TYPE));
        if (!(MODULE || CSS || CLASSIC)) {
            return null;
        }
        const REFERENCE = ReleaseGraph.attribute(tag, SCRIPT ? 'src' : 'href');
        return { reference: REFERENCE, kind: CSS ? 'css' : MODULE ? 'module' : 'script' };
    }

    static cleanHtml(html) {
        return html.replace(LEGACY_SECTIONS, (comment) => ' '.repeat(comment.length));
    }

    static graphError(message, importer) {
        return new Error(`buildPwaRelease: ${message} (from ${importer})`);
    }

    static validateStyle(source, importer) {
        if ([...source.matchAll(CSS_TOKENS)].some(([token]) => token.toLowerCase() === '@import')) {
            throw ReleaseGraph.graphError('CSS @import is unsupported; use HTML stylesheet links', importer);
        }
    }

    static astImports(source, importer, kind, standalone = false) {
        let tree;
        try {
            tree = parse(source, { ecmaVersion: 'latest', sourceType: kind === 'script' ? 'script' : 'module' });
        } catch (error) {
            throw ReleaseGraph.graphError(`cannot parse JavaScript: ${error.message}`, importer);
        }
        const REFERENCES = [];
        const GENERATED = source.startsWith(SIMULATION_ASSET_MARKER + '\n');
        const PENDING = [tree];
        while (PENDING.length) {
            const NODE = PENDING.pop();
            if (
                NODE.source &&
                (NODE.type === 'ImportDeclaration' ||
                    NODE.type === 'ExportAllDeclaration' ||
                    NODE.type === 'ExportNamedDeclaration' ||
                    NODE.type === 'ImportExpression')
            ) {
                if (standalone) {
                    throw ReleaseGraph.graphError(
                        'simulation runtime must be bundled without external module imports',
                        importer,
                    );
                }
                if (typeof NODE.source.value === 'string') {
                    REFERENCES.push({ value: NODE.source.value, workerAsset: GENERATED });
                } else if (NODE.source.type === 'TemplateLiteral' && !NODE.source.expressions.length) {
                    REFERENCES.push({ value: NODE.source.quasis[0].value.cooked, workerAsset: GENERATED });
                }
            }
            if (GENERATED && NODE.type === 'NewExpression' && NODE.callee.name === 'URL') {
                const [PATH, BASE] = NODE.arguments;
                if (
                    typeof PATH?.value !== 'string' ||
                    BASE?.type !== 'MemberExpression' ||
                    BASE.object.type !== 'MetaProperty' ||
                    BASE.object.meta.name !== 'import' ||
                    BASE.object.property.name !== 'meta' ||
                    BASE.property.name !== 'url'
                ) {
                    throw ReleaseGraph.graphError('invalid generated simulation asset reference', importer);
                }
                REFERENCES.push({ value: PATH.value, workerAsset: true });
            }
            for (const VALUE of Object.values(NODE)) {
                if (Array.isArray(VALUE)) {
                    PENDING.push(...VALUE.filter((item) => item?.type));
                } else if (VALUE?.type) {
                    PENDING.push(VALUE);
                }
            }
        }
        return REFERENCES;
    }

    static assertStandaloneSimulationRuntime(source) {
        ReleaseGraph.astImports(source, 'simulation-runtime', 'module', true);
    }

    static resolveMapped(entries, normalized, page) {
        const PAIRS = Object.entries(entries ?? {})
            .map(([key, target]) => [RELATIVE.test(key) ? new URL(key, page).href : key, target])
            .sort(([a], [b]) => b.length - a.length);
        for (const [KEY, TARGET] of PAIRS) {
            if (normalized === KEY || (KEY.endsWith('/') && normalized.startsWith(KEY))) {
                if (typeof TARGET !== 'string') {
                    return null;
                }
                const RESULT = new URL(TARGET + normalized.slice(KEY.length), page);
                if (KEY.endsWith('/') && RESULT.origin === BASE.origin) {
                    throw ReleaseGraph.graphError(
                        `mutable local import-map prefix ${KEY} requires exact aliases`,
                        page.pathname,
                    );
                }
                return RESULT.href;
            }
        }
        return undefined;
    }

    static moduleUrl(reference, importer, page, map) {
        const NORMALIZED =
            RELATIVE.test(reference) || EXTERNAL.test(reference) ? new URL(reference, importer).href : reference;
        const CLEAN = importer.href.replace(RELEASE_URL, '');
        const SCOPES = Object.entries(map.scopes ?? {})
            .map(([scope, entries]) => [new URL(scope, page).href.replace(RELEASE_URL, ''), entries])
            .filter(([scope]) => CLEAN === scope || (scope.endsWith('/') && CLEAN.startsWith(scope)))
            .sort(([a], [b]) => b.length - a.length);
        for (const [, ENTRIES] of SCOPES) {
            const MAPPED = ReleaseGraph.resolveMapped(ENTRIES, NORMALIZED, page);
            if (MAPPED !== undefined) {
                return MAPPED;
            }
        }
        const MAPPED = ReleaseGraph.resolveMapped(map.imports, NORMALIZED, page);
        if (MAPPED !== undefined) {
            return MAPPED;
        }
        return RELATIVE.test(reference) || EXTERNAL.test(reference) ? NORMALIZED : null;
    }

    // Walk only entry references and their local imports. Never scan the whole project
    // unless a caller explicitly names additional served directories.
    static async discoverReleaseGraph(html, page, outDir, map) {
        const SOURCES = ReleaseGraph.cleanHtml(html);
        const FILES = new Set();
        const VISITED = new Set();
        const PENDING = [];
        const REAL_OUT = await realpath(outDir);
        function queue(url, kind, importer) {
            if (url.origin !== BASE.origin) {
                return;
            }
            if ((url.search && !RELEASE_URL.test(url.search)) || url.hash || !CODE.test(url.pathname)) {
                throw ReleaseGraph.graphError(
                    `unsupported local code URL ${url.pathname}${url.search}${url.hash}`,
                    importer,
                );
            }
            if (!url.pathname.startsWith('/published/')) {
                throw ReleaseGraph.graphError(`local code URL must be served inside out: ${url.pathname}`, importer);
            }
            const PATH = resolve(outDir, decodeURIComponent(url.pathname.slice('/published/'.length)));
            if (!ReleaseGraph.within(outDir, PATH)) {
                throw ReleaseGraph.graphError(`local code path crosses out: ${url.pathname}`, importer);
            }
            FILES.add(PATH);
            const KEY = PATH + ':' + kind;
            if (!VISITED.has(KEY)) {
                VISITED.add(KEY);
                PENDING.push({ file: PATH, url: new URL(url.href.replace(RELEASE_URL, '')), kind, importer });
            }
        }
        function imports(source, importer, kind) {
            for (const { value: REFERENCE, workerAsset: WORKER_ASSET } of ReleaseGraph.astImports(
                source,
                importer.pathname,
                kind,
            )) {
                if (WORKER_ASSET) {
                    if (!REFERENCE.startsWith('./') && !REFERENCE.startsWith('../')) {
                        throw ReleaseGraph.graphError(
                            'simulation bundles must be local relative URLs',
                            importer.pathname,
                        );
                    }
                    queue(new URL(REFERENCE, importer), 'simulation-bundle', importer.pathname);
                    continue;
                }
                const MAPPED = ReleaseGraph.moduleUrl(REFERENCE, importer, page, map);
                if (MAPPED === null) {
                    throw ReleaseGraph.graphError(
                        `unable to resolve import ${JSON.stringify(REFERENCE)}`,
                        importer.pathname,
                    );
                }
                const TARGET = new URL(MAPPED);
                if (kind === 'script' && TARGET.origin === BASE.origin) {
                    throw ReleaseGraph.graphError(
                        'local dynamic imports in classic scripts require a module entry',
                        importer.pathname,
                    );
                }
                queue(TARGET, 'module', importer.pathname);
            }
        }
        const MAP_ENTRIES = [map.imports, ...Object.values(map.scopes ?? {})];
        for (const ENTRIES of MAP_ENTRIES) {
            for (const [NAME, TARGET] of Object.entries(ENTRIES ?? {})) {
                if (typeof TARGET !== 'string' || NAME.endsWith('/')) {
                    continue;
                }
                // Own generated relative aliases are discoverable again through the
                // graph, not roots. Authored aliases cover computed bare imports.
                if (NAME.startsWith('.') && RELEASE_URL.test(TARGET) && NAME === TARGET.replace(RELEASE_URL, '')) {
                    continue;
                }
                queue(new URL(TARGET, page), 'module', page.pathname);
            }
        }
        for (const [TAG] of SOURCES.matchAll(RESOURCE_TAG)) {
            const INFO = ReleaseGraph.resource(TAG);
            if (INFO?.reference) {
                queue(new URL(INFO.reference.value, page), INFO.kind, page.pathname);
            }
        }
        for (const [, TAG, SOURCE] of SOURCES.matchAll(INLINE)) {
            const INFO = ReleaseGraph.resource(TAG);
            if (
                INFO &&
                !INFO.reference &&
                (INFO.kind === 'module' || (INFO.kind === 'script' && /\bimport\b/.test(SOURCE)))
            ) {
                imports(SOURCE, page, INFO.kind);
            }
        }
        for (const [, SOURCE] of SOURCES.matchAll(INLINE_STYLE)) {
            ReleaseGraph.validateStyle(SOURCE, page.pathname);
        }
        while (PENDING.length) {
            const { file: FILE, url: URL, kind: KIND, importer: IMPORTER } = PENDING.pop();
            let source;
            try {
                if (!ReleaseGraph.within(REAL_OUT, await realpath(FILE))) {
                    throw new Error('resolved path is outside out');
                }
                const BYTES = await readFile(FILE);
                if (KIND === 'simulation-bundle') {
                    const PIN = SIMULATION_DIGEST.exec(URL.pathname)?.[1];
                    if (!PIN || createHash('sha256').update(BYTES).digest('hex') !== PIN) {
                        throw new Error('simulation bundle does not match its content-hash URL');
                    }
                    continue;
                }
                source = BYTES.toString('utf8');
            } catch (error) {
                throw ReleaseGraph.graphError(`cannot load ${URL.pathname}: ${error.message}`, IMPORTER);
            }
            if (KIND === 'css') {
                ReleaseGraph.validateStyle(source, URL.pathname);
            } else {
                imports(source, URL, KIND);
            }
        }
        return FILES;
    }
}
const WITHIN = ReleaseGraph.within;
const ATTRIBUTE = ReleaseGraph.attribute;
const RESOURCE = ReleaseGraph.resource;
const CLEAN_HTML = ReleaseGraph.cleanHtml;
const ASSERT_STANDALONE_SIMULATION_RUNTIME = ReleaseGraph.assertStandaloneSimulationRuntime;
const DISCOVER_RELEASE_GRAPH = ReleaseGraph.discoverReleaseGraph;
export {
    WITHIN as within,
    ATTRIBUTE as attribute,
    RESOURCE as resource,
    CLEAN_HTML as cleanHtml,
    ASSERT_STANDALONE_SIMULATION_RUNTIME as assertStandaloneSimulationRuntime,
    DISCOVER_RELEASE_GRAPH as discoverReleaseGraph,
};
export const SIMULATION_ASSET_MARKER = '// bloom-pwa:simulation-assets';
const SIMULATION_DIGEST = /-([a-f0-9]{64})[.]js$/;
export const RELEASE_URL = /\?release=[a-f0-9]{24}$/;
export const CODE = /\.(?:m?js|css)$/;
export const IMPORT_MAP = /(<script\s+type=["']importmap["']\s*>)([\s\S]*?)(<\/script>)/gi;
export const RESOURCE_TAG = /<(?:script|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
export const BASE = new URL('https://pwa-release.invalid/');

const INLINE = /(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/script>/gi;
const EXTERNAL = /^(?:[a-z][\w+.-]*:|\/\/)/i;
const RELATIVE = /^(?:\.\.?\/|\/)/;
const INLINE_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const CSS_TOKENS = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@import\b/gi;
const LEGACY_SECTIONS = /<!--[\s\S]*?-->/g;
