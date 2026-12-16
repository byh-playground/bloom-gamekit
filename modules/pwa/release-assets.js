import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const APP_CODE = /\.(?:m?js|css)$/;
const RELEASE_URL = /\?release=[a-f0-9]{24}$/;
const IMPORT_MAP = /(<script\s+type=["']importmap["']\s*>)([\s\S]*?)(<\/script>)/g;
const RESOURCE_TAG = /<(?:script|link)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const BASE = 'https://pwa-release.invalid/subpath/entry.html';

function within(root, path) {
    const RELATIVE = relative(root, path);
    return RELATIVE !== '..' && !RELATIVE.startsWith('..' + sep) && !isAbsolute(RELATIVE);
}

function href(path) {
    const URL_PATH = path.split(sep).map(encodeURIComponent).join('/');
    return URL_PATH.startsWith('../') ? URL_PATH : './' + URL_PATH;
}

function localKey(url, base) {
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

async function enumerate(directory, files) {
    for (const ITEM of await readdir(directory, { withFileTypes: true })) {
        const PATH = resolve(directory, ITEM.name);
        if (ITEM.isDirectory()) {
            await enumerate(PATH, files);
        } else if (ITEM.isFile() && APP_CODE.test(ITEM.name)) {
            files.add(PATH);
        }
    }
}

function attribute(tag, name) {
    const MATCH = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
    return MATCH && { source: MATCH[0], value: MATCH[1] ?? MATCH[2], quote: MATCH[1] === undefined ? "'" : '"' };
}

function replaceAttribute(tag, attribute, value) {
    const { source: SOURCE, value: BEFORE, quote: QUOTE } = attribute;
    return tag.replace(SOURCE, () => SOURCE.replace(QUOTE + BEFORE + QUOTE, () => QUOTE + value + QUOTE));
}

function resourceTag(tag, lookup) {
    const SCRIPT = /^<script\b/i.test(tag);
    const KIND = attribute(tag, SCRIPT ? 'type' : 'rel')?.value.toLowerCase();
    if ((SCRIPT && KIND !== 'module') || (!SCRIPT && !['stylesheet', 'modulepreload'].includes(KIND))) {
        return tag;
    }
    const NAME = SCRIPT ? 'src' : 'href';
    const URL = attribute(tag, NAME);
    const RESOURCE = URL && lookup(URL.value);
    if (!RESOURCE) {
        return tag;
    }
    const INTEGRITY = attribute(tag, 'integrity');
    const AMENDED = replaceAttribute(tag, URL, RESOURCE.url);
    if (INTEGRITY) {
        return replaceAttribute(AMENDED, INTEGRITY, RESOURCE.integrity);
    }
    return AMENDED.replace(/(\s*\/?>)$/, ` integrity="${RESOURCE.integrity}"$1`);
}

function remapEntries(entries, lookup) {
    const REMAPPED = {};
    for (const [NAME, TARGET] of Object.entries(entries ?? {})) {
        const RESOURCE = lookup(TARGET);
        REMAPPED[NAME] = RESOURCE?.url ?? TARGET;
    }
    return REMAPPED;
}

function renderHtml(html, assets, base) {
    if (/<base\b/i.test(html)) {
        throw new Error('buildPwaRelease: <base> is not supported for release-scoped URLs');
    }
    const MAPS = [...html.matchAll(IMPORT_MAP)];
    if (MAPS.length !== 1) {
        throw new Error('buildPwaRelease: exactly one inline <script type="importmap"> is required');
    }
    const [MATCHED, OPENING, DATA, CLOSING] = MAPS[0];
    const MAP = JSON.parse(DATA);
    const LOOKUP = (url) => assets.get(localKey(url, base));
    // Old derived aliases are recognizable by their self-path; authored bare
    // aliases and deliberately remapped paths remain owned by the game.
    const IMPORTS = remapEntries(
        Object.fromEntries(
            Object.entries(MAP.imports ?? {}).filter(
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
    const INTEGRITY = Object.fromEntries(
        Object.entries(MAP.integrity ?? {}).filter(([url]) => !RELEASE_URL.test(url) || !url.startsWith('.')),
    );
    for (const RESOURCE of assets.values()) {
        if (/\.m?js$/.test(RESOURCE.path)) {
            IMPORTS[RESOURCE.path] ??= RESOURCE.url;
            INTEGRITY[RESOURCE.url] = RESOURCE.integrity;
        }
    }
    const SCOPES = Object.fromEntries(
        Object.entries(MAP.scopes ?? {}).map(([scope, entries]) => [
            LOOKUP(scope)?.url ?? scope,
            remapEntries(entries, LOOKUP),
        ]),
    );
    const EOL = html.includes('\r\n') ? '\r\n' : '\n';
    const INDENT = html.slice(html.lastIndexOf('\n', MAPS[0].index) + 1, MAPS[0].index);
    const NEXT_MAP = { ...MAP, imports: IMPORTS, ...(MAP.scopes ? { scopes: SCOPES } : {}), integrity: INTEGRITY };
    const JSON_TEXT = JSON.stringify(NEXT_MAP, null, 4)
        .replaceAll('<', '\\u003c')
        .split('\n')
        .map((line) => INDENT + '    ' + line)
        .join(EOL);
    return html
        .replace(MATCHED, () =>
            JSON.stringify(MAP) === JSON.stringify(NEXT_MAP)
                ? MATCHED
                : OPENING + EOL + JSON_TEXT + EOL + INDENT + CLOSING,
        )
        .replace(RESOURCE_TAG, (tag) => resourceTag(tag, LOOKUP));
}

export async function releaseHtml(html, { htmlPath, outDir, assetDirectories }) {
    if (
        !Array.isArray(assetDirectories) ||
        !assetDirectories.length ||
        assetDirectories.some((path) => typeof path !== 'string' || !path.trim())
    ) {
        throw new Error('buildPwaRelease: assetDirectories must list local served JS/CSS directories');
    }
    if (!within(outDir, htmlPath)) {
        throw new Error('buildPwaRelease: html must be inside out');
    }
    const FILES = new Set();
    const DIRECTORIES = [...new Set(assetDirectories.map((path) => resolve(path)))];
    for (const DIRECTORY of DIRECTORIES) {
        if (!within(outDir, DIRECTORY)) {
            throw new Error('buildPwaRelease: asset directories must be inside out');
        }
        await enumerate(DIRECTORY, FILES);
    }
    if (!FILES.size) {
        throw new Error('buildPwaRelease: no local JS or CSS to version');
    }
    const HASH = createHash('sha256');
    const ASSETS = new Map();
    const PAGE = new URL(href(relative(outDir, htmlPath)), BASE);
    const DIGEST_ROOT = DIRECTORIES.length === 1 ? DIRECTORIES[0] : outDir;
    for (const FILE of [...FILES].sort()) {
        const PATH = href(relative(dirname(htmlPath), FILE));
        const KEY = relative(DIGEST_ROOT, FILE).split(sep).join('/');
        const INTEGRITY =
            'sha256-' +
            createHash('sha256')
                .update(await readFile(FILE))
                .digest('base64');
        HASH.update(KEY + '\0').update(INTEGRITY + '\0');
        ASSETS.set(localKey(PATH, PAGE), { path: PATH, integrity: INTEGRITY });
    }
    const RELEASE = HASH.digest('hex').slice(0, 24);
    for (const ASSET of ASSETS.values()) {
        ASSET.url = ASSET.path + '?release=' + RELEASE;
    }
    return renderHtml(html, ASSETS, PAGE);
}

/** Write/check release URLs without launching Chromium or changing other PWA files. */
export async function buildPwaRelease({ html, out, assetDirectories, check }) {
    if (typeof html !== 'string' || !html || typeof out !== 'string' || !out || typeof check !== 'boolean') {
        throw new Error('buildPwaRelease: html, out and check are required');
    }
    const HTML_PATH = resolve(html);
    const BEFORE = await readFile(HTML_PATH, 'utf8');
    const AFTER = await releaseHtml(BEFORE, { htmlPath: HTML_PATH, outDir: resolve(out), assetDirectories });
    if (BEFORE === AFTER) {
        return { changed: [] };
    }
    if (check) {
        throw new Error('buildPwaRelease: generated release URLs are out of date; run in write mode');
    }
    await writeFile(HTML_PATH, AFTER);
    return { changed: [html] };
}
