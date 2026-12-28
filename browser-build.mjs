// modules/boot/browser-release.js
import { argv } from "node:process";
import { createRequire } from "node:module";
import { readFile as readFile2 } from "node:fs/promises";
import { resolve as resolve2 } from "node:path";
import { pathToFileURL } from "node:url";

// modules/boot/browser-build.js
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

// modules/boot/browser-html.js
var BrowserHtml = class _BrowserHtml {
  static relativeCode(url) {
    if (!url || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) {
      return null;
    }
    const PATH = url.split(/[?#]/, 1)[0].replace(/^\.\//, "");
    if (!PATH || /[\\%<>:"'&]|(?:^|\/)\.\.?(?:\/|$)|^\//.test(PATH)) {
      throw Error("Invalid staged path: " + url);
    }
    return PATH;
  }
  static resources(html, visitor) {
    return html.replace(TAGS, (whole, start, content) => {
      if (whole.startsWith("<!--")) {
        return whole;
      }
      const TAG = start ?? whole;
      const KIND = /^<(\w+)/.exec(TAG)[1].toLowerCase();
      const ATTRS = /* @__PURE__ */ new Map();
      for (const MATCH of TAG.matchAll(ATTRIBUTE)) {
        ATTRS.set(MATCH[1].toLowerCase(), MATCH[2] ?? MATCH[3] ?? MATCH[4] ?? "");
      }
      const TYPE = ATTRS.get("type")?.toLowerCase();
      const LINK = KIND === "link" && ATTRS.get("rel")?.toLowerCase() === "modulepreload";
      const SRC = KIND === "script" ? ATTRS.get("src") : LINK ? ATTRS.get("href") : null;
      const PATH = _BrowserHtml.relativeCode(SRC);
      const MODULE = TYPE === "module" || LINK;
      const CLASSIC = KIND === "script" && (!TYPE || /^(?:text|application)\/javascript$/i.test(TYPE)) && PATH;
      const INLINE = KIND === "script" && !SRC && MODULE;
      return visitor({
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
        link: LINK
      }) ?? whole;
    });
  }
  static matchInline(content, visit) {
    return content.replace(IMPORTS, (text, prefix, quote, specifier) => {
      const NEXT = visit(_BrowserHtml.relativeCode(specifier));
      return NEXT ? prefix + quote + "./" + NEXT + quote : text;
    });
  }
  static stripSourceLoader(html) {
    let seen = false;
    return _BrowserHtml.resources(html, ({ kind, path, attrs, content }) => {
      if (!attrs.has("data-gamekit-source")) {
        return;
      }
      if (seen || kind !== "script" || !path || !/(?:^|\/)browser-loader\.js$/.test(path) || content.trim()) {
        throw Error("Invalid or duplicate GameKit source loader");
      }
      seen = true;
      return "";
    });
  }
  static readRoots(html, entries, classic, community) {
    const ROOTS = new Set(entries.map(_BrowserHtml.relativeCode));
    const DOCUMENT_ROOTS = /* @__PURE__ */ new Set();
    const SCRIPTS = [];
    const MAP = /* @__PURE__ */ Object.create(null);
    let count = 0;
    let heads = 0;
    _BrowserHtml.resources(
      html,
      ({ kind, attrs, content, type, path, module, classic: isClassic, inline, link }) => {
        if (kind === "head") {
          heads++;
        }
        if (attrs.has("data-gamekit-loader") || attrs.get("name") === "bloom-gamekit-release") {
          throw Error("Use a fresh browser staging directory");
        }
        if (type === "importmap") {
          const IMPORTS_MAP = JSON.parse(content);
          Object.assign(MAP, IMPORTS_MAP.imports);
        }
        if (attrs.has("data-community-entry")) {
          if (!link || !path || attrs.has("media")) {
            throw Error("Invalid Community modulepreload");
          }
          count++;
        }
        if (module && path) {
          ROOTS.add(path);
          DOCUMENT_ROOTS.add(path);
        }
        if (inline) {
          _BrowserHtml.matchInline(content, (p) => {
            ROOTS.add(p);
            DOCUMENT_ROOTS.add(p);
          });
        }
        if (isClassic && (classic === true || classic.includes(path))) {
          if (attrs.has("async")) {
            throw Error("Cannot group asynchronous scripts");
          }
          SCRIPTS.push(path);
        }
      }
    );
    if (heads !== 1 || count > 1 || community && !count) {
      throw Error("Expected one head and a unique Community entry when required");
    }
    if (classic !== true && SCRIPTS.join("\n") !== classic.join("\n")) {
      throw Error("Classic script order differs from HTML");
    }
    if (!SCRIPTS.length && !ROOTS.size || ROOTS.has(null)) {
      throw Error("Missing local browser entries");
    }
    return {
      roots: [...ROOTS],
      documentRoots: [...DOCUMENT_ROOTS],
      classic: SCRIPTS,
      map: MAP,
      community: count === 1
    };
  }
  static stamped(tag, name, path, integrity) {
    const CLEAN = tag.replace(ATTRIBUTE, (text, key) => {
      if (key.toLowerCase() === name) {
        return " " + name + '="./' + path + '" integrity="' + integrity + '"';
      }
      if (key.toLowerCase() === "integrity") {
        return "";
      }
      return text;
    });
    return name === "src" ? CLEAN.replace(/^<script/i, "<script data-gamekit-boot") : CLEAN.replace(/^<link/i, "<link data-gamekit-preload");
  }
  static renderHtml(html, loader, manifest) {
    const BOOTS = /* @__PURE__ */ new Set();
    _BrowserHtml.resources(html, ({ module, link, path }) => {
      if (module && !link && path) {
        BOOTS.add(manifest.entries[path]);
      }
    });
    manifest.boots = [...BOOTS];
    const LINKS = new Set(manifest.preloads);
    let grouped = 0;
    let deferred;
    const NEW_HTML = _BrowserHtml.resources(
      html,
      ({ tag, kind, content, path, module, classic, attrs, inline, link }) => {
        if (inline) {
          return tag + _BrowserHtml.matchInline(content, (p) => manifest.entries[p]) + "</script>";
        }
        let output = module && path && manifest.entries[path];
        if (classic && manifest.classic.includes(path)) {
          if (!grouped) {
            deferred = attrs.has("defer");
          }
          if (deferred !== attrs.has("defer")) {
            throw Error("Mixed script scheduling in classic group");
          }
          grouped++;
          if (grouped > 1) {
            return "";
          }
          output = manifest.classicFile;
        } else if (grouped && grouped < manifest.classic.length && kind === "script") {
          throw Error("Classic scripts must be adjacent");
        }
        if (!output) {
          return;
        }
        if (link && BOOTS.has(output) && attrs.has("data-community-entry")) {
          throw Error("Community activation cannot also run at document boot");
        }
        if (link) {
          LINKS.delete(output);
        }
        const NEXT = _BrowserHtml.stamped(tag, link ? "href" : "src", output, manifest.files[output]);
        return link ? NEXT : NEXT + "</script>";
      }
    );
    const PRELOADS = [...LINKS].map(
      (p) => '<link data-gamekit-preload rel="modulepreload" href="./' + p + '" integrity="' + manifest.files[p] + '">'
    ).join("\n");
    return NEW_HTML.replace(
      /<head\b[^>]*>(?:\s*(?:<!--[\s\S]*?-->\s*)*<meta\b[^>]*\bcharset\s*=[^>]*>)?/i,
      (tag) => tag + "\n" + MARKER + "\n<script data-gamekit-loader>" + loader + "</script>\n"
    ).replace(/<\/head\s*>/i, () => PRELOADS + "\n</head>");
  }
};
var RELATIVE_CODE = BrowserHtml.relativeCode;
var RESOURCES = BrowserHtml.resources;
var STRIP_SOURCE_LOADER = BrowserHtml.stripSourceLoader;
var READ_ROOTS = BrowserHtml.readRoots;
var RENDER_HTML = BrowserHtml.renderHtml;
var TAGS = /<!--[\s\S]*?-->|(<script\b(?:[^>"']|"[^"]*"|'[^']*')*>)([\s\S]*?)<\/script\s*>|<(?:link|head|meta)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
var IMPORTS = /(\b(?:import\s*(?:\(\s*|)|from\s*))(["'])(\.\.?\/[^"']+)\2/g;
var ATTRIBUTE = /\s+([^\s="'<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
var MARKER = '<meta name="bloom-gamekit-release" content="1">';

// modules/boot/browser-build.js
var BrowserBuild = class _BrowserBuild {
  static integrity(bytes) {
    return "sha256-" + createHash("sha256").update(bytes).digest("base64");
  }
  static local(root, file) {
    const PATH = relative(root, file).split(sep).join("/");
    if (!PATH || PATH.startsWith("../") || PATH === ".." || isAbsolute(PATH)) {
      throw Error("Outside staged game: " + file);
    }
    return PATH;
  }
  static async checked(root, path) {
    if (!path || RELATIVE_CODE(path) !== path) {
      throw Error("Invalid staged file: " + path);
    }
    const FILE = resolve(root, path);
    if (_BrowserBuild.local(root, await realpath(FILE)) !== path) {
      throw Error("Staged file alias: " + path);
    }
    return FILE;
  }
  static pattern(value) {
    if (value instanceof RegExp) {
      return value;
    }
    return new RegExp(
      "^" + value.split("*").map((v) => v.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join(".*") + "$"
    );
  }
  // Keep asset, worker and runtime references relative to their original module.
  // esbuild's parser substitutes only real import.meta.url expressions, not comments or strings.
  static async preserveUrls(build, source, path) {
    if (!source.includes("import.meta.url")) {
      return source;
    }
    const RESULT = await build({
      stdin: { contents: source, sourcefile: path },
      define: { "import.meta.url": "__gamekitOriginalModuleUrl" },
      banner: {
        js: "const __gamekitOriginalModuleUrl = new URL(" + JSON.stringify("../" + path) + ",import.meta.url).href;"
      },
      format: "esm",
      target: "es2022",
      write: false,
      charset: "utf8",
      logLevel: "silent"
    });
    return RESULT.outputFiles[0].text;
  }
  static async bundle(root, build, plan, external) {
    const PATTERNS = external.map(_BrowserBuild.pattern);
    const ALIASES = Object.entries(plan.map).filter(([key]) => key.endsWith("/")).sort(([a], [b]) => b.length - a.length);
    const PLUGIN = {
      name: "gamekit-browser",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, async (args) => {
          if (args.kind === "entry-point") {
            return;
          }
          const RAW = args.path;
          const PREFIX = ALIASES.find(([key]) => RAW.startsWith(key));
          const ALIAS = Object.hasOwn(plan.map, RAW) ? plan.map[RAW] : PREFIX ? PREFIX[1] + RAW.slice(PREFIX[0].length) : null;
          if (/^(?:https?:|data:|\/\/)/.test(ALIAS ?? RAW)) {
            return { path: RAW, external: true };
          }
          if (!ALIAS && !RAW.startsWith(".")) {
            throw Error("Unmapped browser dependency: " + RAW);
          }
          const PATH = ALIAS ? RELATIVE_CODE(ALIAS) : _BrowserBuild.local(root, resolve(args.resolveDir, RAW.split(/[?#]/, 1)[0]));
          if (PATTERNS.some((p) => p.test(RAW) || p.test(PATH)) || /(?:^|\/)simulation-assets\.js$/.test(PATH)) {
            await _BrowserBuild.checked(root, PATH);
            return { path: "../" + PATH, external: true };
          }
          return { path: resolve(root, PATH) };
        });
        builder.onLoad({ filter: /.*/ }, async (args) => {
          const PATH = _BrowserBuild.local(root, args.path);
          const FILE = await _BrowserBuild.checked(root, PATH);
          if (!/\.m?js$/i.test(PATH)) {
            return;
          }
          return {
            contents: await _BrowserBuild.preserveUrls(build, await readFile(FILE, "utf8"), PATH),
            loader: "js"
          };
        });
      }
    };
    return build({
      absWorkingDir: root,
      entryPoints: plan.roots.map((p) => resolve(root, p)),
      bundle: true,
      format: "esm",
      splitting: true,
      target: "es2022",
      charset: "utf8",
      entryNames: "[name]-[hash]",
      chunkNames: "shared-[hash]",
      outdir: DIR,
      write: false,
      metafile: true,
      plugins: [PLUGIN],
      logLevel: "silent"
    });
  }
  static async classicBundle(root, build, files) {
    if (!files.length) {
      throw Error("Expected ordered classic scripts");
    }
    const SOURCES = await Promise.all(
      files.map(async (path) => readFile(await _BrowserBuild.checked(root, path), "utf8"))
    );
    const CODE = SOURCES.join("\n;\n");
    await build({ stdin: { contents: CODE }, write: false, logLevel: "silent" });
    return {
      path: "gamekit-classic-" + createHash("sha256").update(CODE).digest("hex").slice(0, 24) + ".js",
      code: CODE
    };
  }
  static async buildClassic({ outDir, build, files }) {
    const ROOT = await realpath(outDir);
    const GROUP = await _BrowserBuild.classicBundle(ROOT, build, files);
    await writeFile(resolve(ROOT, GROUP.path), GROUP.code, { flag: "wx" });
    return GROUP.path;
  }
  static outputPath(path) {
    return path.startsWith(DIR + "/") || /^gamekit-classic-[0-9a-f]{24}\.js$/.test(path);
  }
  static async buildBrowserRelease({
    outDir,
    build,
    entries = [],
    loader,
    external = [],
    classic = [],
    community = false
  }) {
    if (typeof build !== "function" || typeof loader !== "string" || !loader.trim()) {
      throw Error("Supply esbuild.build and GameKit loader source");
    }
    const ROOT = await realpath(outDir);
    const INDEX = await _BrowserBuild.checked(ROOT, "index.html");
    const HTML = STRIP_SOURCE_LOADER(await readFile(INDEX, "utf8"));
    const PLAN = READ_ROOTS(HTML, entries, classic, community);
    const LOADER = loader.replaceAll(/<\/script/gi, "<\\/script");
    const DATA = {
      version: 1,
      community: PLAN.community,
      loader: _BrowserBuild.integrity(LOADER),
      entries: {},
      classic: PLAN.classic,
      preloads: [],
      files: {}
    };
    const OUTPUTS = /* @__PURE__ */ new Map();
    if (PLAN.roots.length) {
      let preload = function(path) {
        if (PRELOADS.has(path)) {
          return;
        }
        PRELOADS.add(path);
        for (const EDGE of RECORDS[path].imports) {
          if (EDGE.kind === "import-statement" && !EDGE.external) {
            preload(EDGE.path);
          }
        }
      };
      const RESULT = await _BrowserBuild.bundle(ROOT, build, PLAN, external);
      for (const FILE of RESULT.outputFiles) {
        OUTPUTS.set(_BrowserBuild.local(ROOT, FILE.path), FILE.contents);
      }
      const RECORDS = RESULT.metafile.outputs;
      const PRELOADS = /* @__PURE__ */ new Set();
      for (const [FILE, INFO] of Object.entries(RECORDS)) {
        if (PLAN.roots.includes(INFO.entryPoint)) {
          DATA.entries[INFO.entryPoint] = FILE;
          if (PLAN.documentRoots.includes(INFO.entryPoint)) {
            preload(FILE);
          }
        }
      }
      if (Object.keys(DATA.entries).length !== PLAN.roots.length) {
        throw Error("Incomplete browser bundle");
      }
      DATA.preloads = [...PRELOADS];
    }
    if (PLAN.classic.length) {
      const GROUP = await _BrowserBuild.classicBundle(ROOT, build, PLAN.classic);
      DATA.classicFile = GROUP.path;
      OUTPUTS.set(GROUP.path, GROUP.code);
    }
    for (const [PATH, BYTES] of OUTPUTS) {
      DATA.files[PATH] = _BrowserBuild.integrity(BYTES);
    }
    const STAGED = RENDER_HTML(HTML, LOADER, DATA);
    await mkdir(resolve(ROOT, DIR));
    for (const [PATH, BYTES] of OUTPUTS) {
      if (!_BrowserBuild.outputPath(PATH) || RELATIVE_CODE(PATH) !== PATH) {
        throw Error("Invalid bundle path");
      }
      await writeFile(resolve(ROOT, PATH), BYTES, { flag: "wx" });
    }
    await writeFile(resolve(ROOT, MANIFEST), JSON.stringify(DATA, null, 2) + "\n", { flag: "wx" });
    await writeFile(INDEX, STAGED);
    return _BrowserBuild.verifyBrowserRelease({ outDir, community });
  }
  static async verifyBrowserRelease({ outDir, community = false }) {
    const ROOT = await realpath(outDir);
    const HTML = await readFile(await _BrowserBuild.checked(ROOT, "index.html"), "utf8");
    const DATA = JSON.parse(await readFile(await _BrowserBuild.checked(ROOT, MANIFEST), "utf8"));
    if (DATA.version !== 1 || !Object.keys(DATA.entries).length && !DATA.classicFile) {
      throw Error("Invalid GameKit release manifest");
    }
    const LINKS = /* @__PURE__ */ new Set();
    const SCRIPTS = /* @__PURE__ */ new Set();
    let loaders = 0;
    let marker = 0;
    let games = 0;
    let imports = {};
    const URLS = /* @__PURE__ */ new Map();
    RESOURCES(HTML, ({ attrs, content, kind, module, link, path, inline, src, type }) => {
      if (type === "importmap") {
        imports = JSON.parse(content).imports ?? {};
      }
      if (attrs.has("data-gamekit-source")) {
        throw Error("Unexpected source loader");
      }
      if (kind === "meta" && attrs.get("name") === "bloom-gamekit-release" && attrs.get("content") === "1") {
        marker++;
      }
      if (attrs.has("data-gamekit-loader")) {
        if (_BrowserBuild.integrity(content) !== DATA.loader || LINKS.size || SCRIPTS.size) {
          throw Error("Invalid GameKit loader");
        }
        loaders++;
      }
      if (attrs.has("data-community-entry")) {
        if (!link || !Object.values(DATA.entries).includes(path) || attrs.has("media")) {
          throw Error("Invalid Community entry");
        }
        games++;
      }
      if (inline) {
        return;
      }
      if (module && path || attrs.has("data-gamekit-boot")) {
        if (!attrs.has(link ? "data-gamekit-preload" : "data-gamekit-boot")) {
          throw Error("Missing GameKit boot marker");
        }
        if (URLS.has(path) && URLS.get(path) !== src) {
          throw Error("Script and preload URLs differ");
        }
        URLS.set(path, src);
        if (!DATA.files[path] || attrs.get("integrity") !== DATA.files[path]) {
          throw Error("Unverified browser entry: " + path);
        }
        (link ? LINKS : SCRIPTS).add(path);
      }
    });
    for (const [PATH, SRC] of URLS) {
      const MAPPED = imports["./" + PATH];
      if (MAPPED && MAPPED !== SRC) {
        throw Error("Release URL differs from import map: " + SRC);
      }
    }
    if (loaders !== 1 || marker !== 1 || games !== Number(community || DATA.community)) {
      throw Error("Missing or duplicate loader, release marker or Community entry");
    }
    if (DATA.boots.some((p) => !SCRIPTS.has(p)) || DATA.preloads.some((p) => !LINKS.has(p)) || DATA.classicFile && !SCRIPTS.has(DATA.classicFile)) {
      throw Error("Missing browser preload or classic script");
    }
    for (const [PATH, HASH] of Object.entries(DATA.files)) {
      if (!_BrowserBuild.outputPath(PATH) || _BrowserBuild.integrity(await readFile(await _BrowserBuild.checked(ROOT, PATH))) !== HASH) {
        throw Error("Invalid browser output: " + PATH);
      }
    }
    return DATA;
  }
};
var BUILD_CLASSIC = BrowserBuild.buildClassic;
var BUILD_BROWSER_RELEASE = BrowserBuild.buildBrowserRelease;
var VERIFY_BROWSER_RELEASE = BrowserBuild.verifyBrowserRelease;
var DIR = "gamekit-app";
var MANIFEST = "gamekit-release.json";

// modules/boot/browser-release.js
var BrowserRelease = class {
  static async stageBrowserRelease(options) {
    const REQUIRE = createRequire(import.meta.url);
    const ESBUILD = REQUIRE("esbuild");
    if (ESBUILD.version !== "0.28.2") {
      throw Error("Install esbuild@0.28.2 next to browser-build.mjs");
    }
    const LOADER = await readFile2(new URL("./browser-loader.js", import.meta.url), "utf8");
    return BUILD_BROWSER_RELEASE({ ...options, build: ESBUILD.build, loader: LOADER });
  }
};
var STAGE_BROWSER_RELEASE = BrowserRelease.stageBrowserRelease;
if (argv[1] && import.meta.url === pathToFileURL(resolve2(argv[1])).href) {
  const [COMMAND, OUT_DIR, CONFIG, ...REST] = argv.slice(2);
  if (!["stage", "verify"].includes(COMMAND) || !OUT_DIR || REST.length) {
    throw Error("Usage: node browser-build.mjs stage|verify <staged-root> [config.json]");
  }
  const OPTIONS = CONFIG ? JSON.parse(await readFile2(CONFIG, "utf8")) : {};
  if (Object.keys(OPTIONS).some((key) => !["entries", "external", "classic", "community"].includes(key))) {
    throw Error("Unexpected browser release option");
  }
  const RUN = COMMAND === "stage" ? BrowserRelease.stageBrowserRelease : VERIFY_BROWSER_RELEASE;
  await RUN({ ...OPTIONS, outDir: resolve2(OUT_DIR) });
  console.log("GameKit browser release", COMMAND, OUT_DIR);
}
export {
  BUILD_BROWSER_RELEASE as buildBrowserRelease,
  BUILD_CLASSIC as buildClassic,
  STAGE_BROWSER_RELEASE as stageBrowserRelease,
  VERIFY_BROWSER_RELEASE as verifyBrowserRelease
};
