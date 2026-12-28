import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';

import {
    BASE,
    CODE,
    IMPORT_MAP,
    RELEASE_URL,
    RESOURCE_TAG,
    attribute,
    cleanHtml,
    discoverReleaseGraph,
    resource,
    within,
} from './release-graph.js';

class ReleaseAssets {
    static href(path) {
        const URL_PATH = path.split(sep).map(encodeURIComponent).join('/');
        return URL_PATH.startsWith('../') ? URL_PATH : './' + URL_PATH;
    }

    static localKey(url, base) {
        if (typeof url !== 'string' || /^(?:[a-z][\w+.-]*:|\/)/i.test(url)) {
            return null;
        }
        try {
            const ABSOLUTE = new URL(url.replace(RELEASE_URL, ''), base);
            return ABSOLUTE.origin === new URL(BASE).origin && !ABSOLUTE.search && !ABSOLUTE.hash
                ? ABSOLUTE.pathname
                : null;
        } catch {
            return null;
        }
    }

    static async enumerate(directory, files) {
        for (const ITEM of await readdir(directory, { withFileTypes: true })) {
            const PATH = resolve(directory, ITEM.name);
            if (ITEM.isDirectory()) {
                await ReleaseAssets.enumerate(PATH, files);
            } else if (ITEM.isFile() && CODE.test(ITEM.name)) {
                files.add(PATH);
            }
        }
    }

    static replaceAttribute(tag, attribute, value) {
        const { source: SOURCE, value: BEFORE, quote: QUOTE } = attribute;
        return tag.replace(SOURCE, () => {
            if (!QUOTE) {
                return SOURCE.slice(0, SOURCE.length - BEFORE.length) + '"' + value + '"';
            }
            return SOURCE.replace(QUOTE + BEFORE + QUOTE, () => QUOTE + value + QUOTE);
        });
    }

    static resourceTag(tag, lookup) {
        const URL = resource(tag)?.reference;
        const RESOURCE = URL && lookup(URL.value);
        if (!RESOURCE) {
            return tag;
        }
        const INTEGRITY = attribute(tag, 'integrity');
        const AMENDED = ReleaseAssets.replaceAttribute(tag, URL, RESOURCE.url);
        if (INTEGRITY) {
            return ReleaseAssets.replaceAttribute(AMENDED, INTEGRITY, RESOURCE.integrity);
        }
        return AMENDED.replace(/(\s*\/?>)$/, ` integrity="${RESOURCE.integrity}"$1`);
    }

    static remapEntries(entries, lookup) {
        const REMAPPED = {};
        for (const [NAME, TARGET] of Object.entries(entries ?? {})) {
            const RESOURCE = lookup(TARGET);
            REMAPPED[NAME] = RESOURCE?.url ?? TARGET;
        }
        return REMAPPED;
    }

    static renderHtml(html, assets, base, mapTag, map) {
        const [MATCHED, OPENING, , CLOSING] = mapTag ?? ['', '<script type="importmap">', '', '</script>'];
        const LOOKUP = (url) => assets.get(ReleaseAssets.localKey(url, base));
        // Old derived aliases are recognizable by their self-path; authored bare
        // aliases and deliberately remapped paths remain owned by the game.
        const IMPORTS = ReleaseAssets.remapEntries(
            Object.fromEntries(
                Object.entries(map.imports ?? {}).filter(
                    ([name, target]) =>
                        !(
                            name.startsWith('.') &&
                            typeof target === 'string' &&
                            RELEASE_URL.test(target) &&
                            name === target.replace(RELEASE_URL, '')
                        ),
                ),
            ),
            LOOKUP,
        );
        // Generated local entries (?release= URLs and content-hash filenames) are
        // rebuilt from the current asset set below, so drop the previous copies:
        // a renamed hash asset would otherwise leave its old integrity entry
        // behind on every regeneration. Authored entries survive: remote and
        // root-absolute URLs, plus plain local paths this run does not manage.
        const MANAGED_PATHS = new Set(
            [...assets.values()].filter((resource) => /\.m?js$/.test(resource.path)).map((resource) => resource.path),
        );
        const INTEGRITY = Object.fromEntries(
            Object.entries(map.integrity ?? {}).filter(([url]) => {
                if (!url.startsWith('.')) {
                    return true;
                }
                const PATH = url.replace(RELEASE_URL, '');
                return !MANAGED_PATHS.has(PATH) && !(/\.m?js$/.test(PATH) && DIGEST_FILENAME.test(PATH));
            }),
        );
        for (const RESOURCE of assets.values()) {
            if (/\.m?js$/.test(RESOURCE.path)) {
                if (!RESOURCE.immutable) {
                    IMPORTS[RESOURCE.path] ??= RESOURCE.url;
                }
                INTEGRITY[RESOURCE.url] = RESOURCE.integrity;
            }
        }
        const SCOPES = Object.fromEntries(
            Object.entries(map.scopes ?? {}).map(([scope, entries]) => [
                LOOKUP(scope)?.url ?? scope,
                ReleaseAssets.remapEntries(entries, LOOKUP),
            ]),
        );
        const EOL = html.includes('\r\n') ? '\r\n' : '\n';
        const INDEX =
            mapTag?.index ??
            [...cleanHtml(html).matchAll(RESOURCE_TAG)].find(([tag]) => resource(tag)?.kind === 'module')?.index;
        const INDENT = INDEX === undefined ? '' : html.slice(html.lastIndexOf('\n', INDEX) + 1, INDEX).match(/^\s*/)[0];
        const NEXT_MAP = {
            ...map,
            imports: IMPORTS,
            ...(map.scopes ? { scopes: SCOPES } : {}),
            integrity: INTEGRITY,
        };
        const JSON_TEXT = JSON.stringify(NEXT_MAP, null, 4)
            .replaceAll('<', '\\u003c')
            .split('\n')
            .map((line) => INDENT + '    ' + line)
            .join(EOL);
        const BODY = OPENING + EOL + JSON_TEXT + EOL + INDENT + CLOSING;
        let amended = html;
        if (mapTag && JSON.stringify(map) !== JSON.stringify(NEXT_MAP)) {
            amended = html.replace(MATCHED, () => BODY);
        } else if (!mapTag && INDEX !== undefined && (Object.keys(IMPORTS).length || Object.keys(INTEGRITY).length)) {
            amended = html.slice(0, INDEX) + BODY + EOL + INDENT + html.slice(INDEX);
        }
        return amended.replace(RESOURCE_TAG, (tag) => ReleaseAssets.resourceTag(tag, LOOKUP));
    }

    static immutableFilename(file, hash) {
        const TOKEN = DIGEST_FILENAME.exec(file)?.[0]?.slice(1);
        return Boolean(TOKEN && hash.startsWith(TOKEN.toLowerCase()));
    }

    static async releaseHtml(html, { htmlPath, outDir, assetDirectories = [] }) {
        if (
            !Array.isArray(assetDirectories) ||
            assetDirectories.some((path) => typeof path !== 'string' || !path.trim())
        ) {
            throw new Error('buildPwaRelease: assetDirectories must list local served JS/CSS directories');
        }
        if (!within(outDir, htmlPath)) {
            throw new Error('buildPwaRelease: html must be inside out');
        }
        if (/<base\b/i.test(cleanHtml(html))) {
            throw new Error('buildPwaRelease: <base> is unsupported');
        }
        const MAPS = [...cleanHtml(html).matchAll(IMPORT_MAP)];
        if (MAPS.length > 1) {
            throw new Error('buildPwaRelease: at most one inline import map is supported');
        }
        const MAP_TAG = MAPS[0];
        if (MAP_TAG) {
            MAP_TAG[0] = html.slice(MAP_TAG.index, MAP_TAG.index + MAP_TAG[0].length);
        }
        const MAP = MAP_TAG ? JSON.parse(MAP_TAG[2]) : {};
        const PAGE = new URL('published/' + ReleaseAssets.href(relative(outDir, htmlPath)).slice(2), BASE);
        const GRAPH = await discoverReleaseGraph(html, PAGE, outDir, MAP);
        const FILES = new Set(GRAPH.keys());
        const DIRECTORIES = [...new Set(assetDirectories.map((path) => resolve(path)))];
        for (const DIRECTORY of DIRECTORIES) {
            if (!within(outDir, DIRECTORY)) {
                throw new Error('buildPwaRelease: asset directories must be inside out');
            }
            await ReleaseAssets.enumerate(DIRECTORY, FILES);
        }
        if (!FILES.size) {
            return html;
        }
        const HASH = createHash('sha256');
        const ASSETS = new Map();
        const DIGEST_ROOT =
            DIRECTORIES.length === 1 && [...FILES].every((file) => within(DIRECTORIES[0], file))
                ? DIRECTORIES[0]
                : outDir;
        for (const FILE of [...FILES].sort()) {
            const PATH = ReleaseAssets.href(relative(dirname(htmlPath), FILE));
            const KEY = relative(DIGEST_ROOT, FILE).split(sep).join('/');
            const BYTES = await readFile(FILE);
            const DIGEST = createHash('sha256').update(BYTES);
            const HEX = DIGEST.copy().digest('hex');
            const INTEGRITY = 'sha256-' + DIGEST.digest('base64');
            const IMMUTABLE = ReleaseAssets.immutableFilename(PATH, HEX);
            HASH.update(KEY + '\0').update(INTEGRITY + '\0');
            ASSETS.set(ReleaseAssets.localKey(PATH, PAGE), { path: PATH, integrity: INTEGRITY, immutable: IMMUTABLE });
        }
        const RELEASE = HASH.digest('hex').slice(0, 24);
        for (const ASSET of ASSETS.values()) {
            ASSET.url = ASSET.immutable ? ASSET.path : ASSET.path + '?release=' + RELEASE;
        }
        return ReleaseAssets.renderHtml(html, ASSETS, PAGE, MAP_TAG, MAP);
    }

    /** Write/check release URLs without launching Chromium or changing other PWA files. */
    static async buildPwaRelease({ html, out, assetDirectories, check }) {
        if (typeof html !== 'string' || !html || typeof out !== 'string' || !out || typeof check !== 'boolean') {
            throw new Error('buildPwaRelease: html, out and check are required');
        }
        const HTML_PATH = resolve(html);
        const BEFORE = await readFile(HTML_PATH, 'utf8');
        const AFTER = await ReleaseAssets.releaseHtml(BEFORE, {
            htmlPath: HTML_PATH,
            outDir: resolve(out),
            assetDirectories,
        });
        if (BEFORE === AFTER) {
            return { changed: [] };
        }
        if (check) {
            throw new Error('buildPwaRelease: generated release URLs are out of date; run in write mode');
        }
        await writeFile(HTML_PATH, AFTER);
        return { changed: [html] };
    }
}
const RELEASE_HTML = ReleaseAssets.releaseHtml;
const BUILD_PWA_RELEASE = ReleaseAssets.buildPwaRelease;
export { RELEASE_HTML as releaseHtml, BUILD_PWA_RELEASE as buildPwaRelease };
const DIGEST_FILENAME = /(?:^|[-.])[a-fA-F0-9]{8,64}(?=\.m?js$|\.css$)/;
