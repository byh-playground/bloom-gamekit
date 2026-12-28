// Respect comments, inline scripts and quoted attributes. Only real HTML
// resources are candidates: an HTML example inside a script is not a root.

class BrowserHtml {
    static relativeCode(url) {
        if (!url || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
            return null;
        }
        const PATH = url.split(/[?#]/, 1)[0].replace(/^\.\//, '');
        if (!PATH || /[\\%<>:"'&]|(?:^|\/)\.\.?(?:\/|$)|^\//.test(PATH)) {
            throw Error('Invalid staged path: ' + url);
        }
        return PATH;
    }

    static resources(html, visitor) {
        return html.replace(TAGS, (whole, start, content) => {
            if (whole.startsWith('<!--')) {
                return whole;
            }
            const TAG = start ?? whole;
            const KIND = /^<(\w+)/.exec(TAG)[1].toLowerCase();
            const ATTRS = new Map();
            for (const MATCH of TAG.matchAll(ATTRIBUTE)) {
                ATTRS.set(MATCH[1].toLowerCase(), MATCH[2] ?? MATCH[3] ?? MATCH[4] ?? '');
            }
            const TYPE = ATTRS.get('type')?.toLowerCase();
            const LINK = KIND === 'link' && ATTRS.get('rel')?.toLowerCase() === 'modulepreload';
            const SRC = KIND === 'script' ? ATTRS.get('src') : LINK ? ATTRS.get('href') : null;
            const PATH = BrowserHtml.relativeCode(SRC);
            const MODULE = TYPE === 'module' || LINK;
            const CLASSIC = KIND === 'script' && (!TYPE || /^(?:text|application)\/javascript$/i.test(TYPE)) && PATH;
            const INLINE = KIND === 'script' && !SRC && MODULE;
            return (
                visitor({
                    whole,
                    tag: TAG,
                    kind: KIND,
                    attrs: ATTRS,
                    content,
                    type: TYPE,
                    path: PATH,
                    src: SRC,
                    module: MODULE,
                    classic: CLASSIC,
                    inline: INLINE,
                    link: LINK,
                }) ?? whole
            );
        });
    }

    static matchInline(content, visit) {
        return content.replace(IMPORTS, (text, prefix, quote, specifier) => {
            const NEXT = visit(BrowserHtml.relativeCode(specifier));
            return NEXT ? prefix + quote + './' + NEXT + quote : text;
        });
    }

    static stripSourceLoader(html) {
        let seen = false;
        return BrowserHtml.resources(html, ({ kind, path, attrs, content }) => {
            if (!attrs.has('data-gamekit-source')) {
                return;
            }
            if (seen || kind !== 'script' || !path || !/(?:^|\/)browser-loader\.js$/.test(path) || content.trim()) {
                throw Error('Invalid or duplicate GameKit source loader');
            }
            seen = true;
            return '';
        });
    }

    static readRoots(html, entries, classic, community) {
        // Config entries are lazy roots (e.g. a session Worker runtime): they
        // are bundled and recorded in the manifest, but only roots the document
        // itself references join the preload graph.
        const ROOTS = new Set(entries.map(BrowserHtml.relativeCode));
        const DOCUMENT_ROOTS = new Set();
        const SCRIPTS = [];
        const MAP = Object.create(null);
        let count = 0;
        let heads = 0;
        BrowserHtml.resources(
            html,
            ({ kind, attrs, content, type, path, module, classic: isClassic, inline, link }) => {
                if (kind === 'head') {
                    heads++;
                }
                if (attrs.has('data-gamekit-loader') || attrs.get('name') === 'bloom-gamekit-release') {
                    throw Error('Use a fresh browser staging directory');
                }
                if (type === 'importmap') {
                    const IMPORTS_MAP = JSON.parse(content);
                    Object.assign(MAP, IMPORTS_MAP.imports);
                }
                if (attrs.has('data-community-entry')) {
                    if (!link || !path || attrs.has('media')) {
                        throw Error('Invalid Community modulepreload');
                    }
                    count++;
                }
                if (module && path) {
                    ROOTS.add(path);
                    DOCUMENT_ROOTS.add(path);
                }
                if (inline) {
                    BrowserHtml.matchInline(content, (p) => {
                        ROOTS.add(p);
                        DOCUMENT_ROOTS.add(p);
                    });
                }
                if (isClassic && (classic === true || classic.includes(path))) {
                    if (attrs.has('async')) {
                        throw Error('Cannot group asynchronous scripts');
                    }
                    SCRIPTS.push(path);
                }
            },
        );
        if (heads !== 1 || count > 1 || (community && !count)) {
            throw Error('Expected one head and a unique Community entry when required');
        }
        if (classic !== true && SCRIPTS.join('\n') !== classic.join('\n')) {
            throw Error('Classic script order differs from HTML');
        }
        if ((!SCRIPTS.length && !ROOTS.size) || ROOTS.has(null)) {
            throw Error('Missing local browser entries');
        }
        return {
            roots: [...ROOTS],
            documentRoots: [...DOCUMENT_ROOTS],
            classic: SCRIPTS,
            map: MAP,
            community: count === 1,
        };
    }

    static stamped(tag, name, path, integrity) {
        const CLEAN = tag.replace(ATTRIBUTE, (text, key) => {
            if (key.toLowerCase() === name) {
                return ' ' + name + '="./' + path + '" integrity="' + integrity + '"';
            }
            if (key.toLowerCase() === 'integrity') {
                return '';
            }
            return text;
        });
        return name === 'src'
            ? CLEAN.replace(/^<script/i, '<script data-gamekit-boot')
            : CLEAN.replace(/^<link/i, '<link data-gamekit-preload');
    }

    static renderHtml(html, loader, manifest) {
        // The boot chunk is preloaded with the rest of the document graph: its
        // script tag may sit at the end of a large body, and the preload is
        // what starts its fetch with the head. The browser dedupes the two.
        const BOOTS = new Set();
        BrowserHtml.resources(html, ({ module, link, path }) => {
            if (module && !link && path) {
                BOOTS.add(manifest.entries[path]);
            }
        });
        manifest.boots = [...BOOTS];
        const LINKS = new Set(manifest.preloads);
        let grouped = 0;
        let deferred;
        const NEW_HTML = BrowserHtml.resources(
            html,
            ({ tag, kind, content, path, module, classic, attrs, inline, link }) => {
                if (inline) {
                    return tag + BrowserHtml.matchInline(content, (p) => manifest.entries[p]) + '</script>';
                }
                let output = module && path && manifest.entries[path];
                if (classic && manifest.classic.includes(path)) {
                    if (!grouped) {
                        deferred = attrs.has('defer');
                    }
                    if (deferred !== attrs.has('defer')) {
                        throw Error('Mixed script scheduling in classic group');
                    }
                    grouped++;
                    if (grouped > 1) {
                        return '';
                    }
                    output = manifest.classicFile;
                } else if (grouped && grouped < manifest.classic.length && kind === 'script') {
                    throw Error('Classic scripts must be adjacent');
                }
                if (!output) {
                    return;
                }
                if (link && BOOTS.has(output) && attrs.has('data-community-entry')) {
                    throw Error('Community activation cannot also run at document boot');
                }
                if (link) {
                    LINKS.delete(output);
                }
                const NEXT = BrowserHtml.stamped(tag, link ? 'href' : 'src', output, manifest.files[output]);
                return link ? NEXT : NEXT + '</script>';
            },
        );
        const PRELOADS = [...LINKS]
            .map(
                (p) =>
                    '<link data-gamekit-preload rel="modulepreload" href="./' +
                    p +
                    '" integrity="' +
                    manifest.files[p] +
                    '">',
            )
            .join('\n');
        // Import maps must run before new preloads. Original preloads retain their position.
        return NEW_HTML.replace(
            /<head\b[^>]*>(?:\s*(?:<!--[\s\S]*?-->\s*)*<meta\b[^>]*\bcharset\s*=[^>]*>)?/i,
            (tag) => tag + '\n' + MARKER + '\n<script data-gamekit-loader>' + loader + '</script>\n',
        ).replace(/<\/head\s*>/i, () => PRELOADS + '\n</head>');
    }
}
const RELATIVE_CODE = BrowserHtml.relativeCode;
const RESOURCES = BrowserHtml.resources;
const STRIP_SOURCE_LOADER = BrowserHtml.stripSourceLoader;
const READ_ROOTS = BrowserHtml.readRoots;
const RENDER_HTML = BrowserHtml.renderHtml;
export {
    RELATIVE_CODE as relativeCode,
    RESOURCES as resources,
    STRIP_SOURCE_LOADER as stripSourceLoader,
    READ_ROOTS as readRoots,
    RENDER_HTML as renderHtml,
};
const TAGS =
    /<!--[\s\S]*?-->|(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/script\s*>|<(?:link|head|meta)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const IMPORTS = /(\b(?:import\s*(?:\(\s*|)|from\s*))(["'])(\.\.?\/[^"']+)\2/g;
const ATTRIBUTE = /\s+([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
export const MARKER = '<meta name="bloom-gamekit-release" content="1">';
