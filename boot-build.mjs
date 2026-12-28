// modules/boot/build.js
import { readFileSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
var BootBuild = class _BootBuild {
  static fail(message) {
    throw new Error(`listModuleGraph: ${message}`);
  }
  // 주석·문자열·template·정규식을 건너뛰는 최소 토큰화입니다. 식별자(w), 문자열(s), 구두점(p), 그 밖의 값(x)만 냅니다.
  static tokenize(source, file) {
    const TOKENS = [];
    const BRACES = [];
    let i = source.startsWith("#!") ? source.indexOf("\n") + 1 || source.length : 0;
    const PREVIOUS = () => TOKENS.at(-1);
    const REGEX_ALLOWED = () => {
      const TOKEN = PREVIOUS();
      if (!TOKEN) {
        return true;
      }
      if (TOKEN.t === "w") {
        return REGEX_AFTER_WORD.has(TOKEN.v);
      }
      return TOKEN.t === "p" && TOKEN.v !== ")" && TOKEN.v !== "]";
    };
    const TEMPLATE = () => {
      while (i < source.length) {
        const CHAR = source[i];
        if (CHAR === "\\") {
          i += 2;
        } else if (CHAR === "`") {
          i++;
          TOKENS.push({ t: "x" });
          return;
        } else if (CHAR === "$" && source[i + 1] === "{") {
          i += 2;
          BRACES.push("template");
          TOKENS.push({ t: "p", v: "${" });
          return;
        } else {
          i++;
        }
      }
      _BootBuild.fail(`unterminated template literal in ${file}`);
    };
    while (i < source.length) {
      const CHAR = source[i];
      if (SPACE.test(CHAR)) {
        i++;
      } else if (CHAR === "/" && source[i + 1] === "/") {
        const END = source.indexOf("\n", i);
        i = END < 0 ? source.length : END;
      } else if (CHAR === "/" && source[i + 1] === "*") {
        const END = source.indexOf("*/", i + 2);
        if (END < 0) {
          _BootBuild.fail(`unterminated comment in ${file}`);
        }
        i = END + 2;
      } else if (CHAR === '"' || CHAR === "'") {
        let value = "";
        i++;
        while (source[i] !== CHAR) {
          if (i >= source.length || source[i] === "\n") {
            _BootBuild.fail(`unterminated string in ${file}`);
          }
          if (source[i] === "\\") {
            i++;
          }
          value += source[i++];
        }
        i++;
        TOKENS.push({ t: "s", v: value });
      } else if (CHAR === "`") {
        i++;
        TEMPLATE();
      } else if (CHAR === "/" && REGEX_ALLOWED()) {
        let inClass = false;
        i++;
        while (source[i] !== "/" || inClass) {
          if (i >= source.length || source[i] === "\n") {
            _BootBuild.fail(`unterminated regular expression in ${file}`);
          }
          if (source[i] === "\\") {
            i++;
          } else if (source[i] === "[") {
            inClass = true;
          } else if (source[i] === "]") {
            inClass = false;
          }
          i++;
        }
        i++;
        while (i < source.length && WORD_PART.test(source[i])) {
          i++;
        }
        TOKENS.push({ t: "x" });
      } else if (WORD_START.test(CHAR)) {
        const START = i++;
        while (i < source.length && WORD_PART.test(source[i])) {
          i++;
        }
        TOKENS.push({ t: "w", v: source.slice(START, i) });
      } else if (/\d/.test(CHAR) || CHAR === "." && /\d/.test(source[i + 1])) {
        while (i < source.length && /[\w.]/.test(source[i])) {
          i++;
        }
        TOKENS.push({ t: "x" });
      } else if (CHAR === "{") {
        i++;
        BRACES.push("brace");
        TOKENS.push({ t: "p", v: "{" });
      } else if (CHAR === "}") {
        i++;
        if (BRACES.pop() === "template") {
          TEMPLATE();
        } else {
          TOKENS.push({ t: "p", v: "}" });
        }
      } else {
        i++;
        TOKENS.push({ t: "p", v: CHAR });
      }
    }
    return TOKENS;
  }
  static is(token, type, value) {
    return token?.t === type && (value === void 0 || token.v === value);
  }
  // 정적 import·export-from과 문자열 리터럴 dynamic import()의 지정자를 소스 순서대로 반환합니다.
  static moduleSpecifiers(source, file) {
    const TOKENS = _BootBuild.tokenize(source, file);
    const FOUND = [];
    const FROM = (start) => {
      for (let j = start; j < TOKENS.length - 1; j++) {
        if (_BootBuild.is(TOKENS[j], "p", ";")) {
          return;
        }
        if (_BootBuild.is(TOKENS[j], "w", "from") && _BootBuild.is(TOKENS[j + 1], "s")) {
          FOUND.push(TOKENS[j + 1].v);
          return;
        }
      }
    };
    for (let i = 0; i < TOKENS.length; i++) {
      const TOKEN = TOKENS[i], NEXT = TOKENS[i + 1];
      if (_BootBuild.is(TOKENS[i - 1], "p", ".") || _BootBuild.is(NEXT, "p", ":")) {
        continue;
      }
      if (_BootBuild.is(TOKEN, "w", "import")) {
        if (_BootBuild.is(NEXT, "p", "(")) {
          if (_BootBuild.is(TOKENS[i + 2], "s") && (_BootBuild.is(TOKENS[i + 3], "p", ")") || _BootBuild.is(TOKENS[i + 3], "p", ","))) {
            FOUND.push(TOKENS[i + 2].v);
          }
        } else if (_BootBuild.is(NEXT, "s")) {
          FOUND.push(NEXT.v);
        } else if (!_BootBuild.is(NEXT, "p", ".")) {
          FROM(i + 1);
        }
      } else if (_BootBuild.is(TOKEN, "w", "export") && _BootBuild.is(NEXT, "p", "*")) {
        FROM(i + 1);
      } else if (_BootBuild.is(TOKEN, "w", "export") && _BootBuild.is(NEXT, "p", "{")) {
        let j = i + 2;
        while (j < TOKENS.length && !_BootBuild.is(TOKENS[j], "p", "}")) {
          j++;
        }
        if (_BootBuild.is(TOKENS[j + 1], "w", "from") && _BootBuild.is(TOKENS[j + 2], "s")) {
          FOUND.push(TOKENS[j + 2].v);
        }
      }
    }
    return FOUND;
  }
  /**
   * 진입 모듈이 불러오는 로컬 모듈 전체를 root 기준 POSIX 경로로 반환합니다. 진입 모듈이 첫 항목이고, 이후는 진입점에서
   * 가까운 순서(너비 우선)와 각 파일의 import 순서를 따릅니다. 지정자의 query는 브라우저 URL과 같도록 유지합니다.
   * `./`·`../` 지정자만 따라가며, `https:` 같은 절대 URL은 목록에서 뺍니다. 그 밖의 지정자(bare·`/` 시작)와
   * 파일이 없거나 root 밖인 지정자는 던집니다.
   */
  static listModuleGraph({ root, entry, ...rest }) {
    if (Object.keys(rest).length > 0) {
      _BootBuild.fail(`unknown option ${Object.keys(rest)[0]}`);
    }
    if (typeof root !== "string" || typeof entry !== "string" || !root || !entry) {
      _BootBuild.fail("root and entry must be non-empty strings");
    }
    const ROOT = resolve(root);
    const ROOT_URL = pathToFileURL(ROOT + sep);
    const LOCAL = (url, from) => {
      const PATH = fileURLToPath(url);
      const RELATIVE = relative(ROOT, PATH);
      if (!RELATIVE || RELATIVE.startsWith("..") || resolve(ROOT, RELATIVE) !== PATH) {
        _BootBuild.fail(`${from} imports a module outside root: ${url.pathname}`);
      }
      let file;
      try {
        file = statSync(PATH).isFile();
      } catch {
        file = false;
      }
      if (!file) {
        _BootBuild.fail(`unresolved import in ${from}: ${RELATIVE.split(sep).join("/")}`);
      }
      return RELATIVE.split(sep).join("/") + url.search;
    };
    const FIRST = LOCAL(new URL(entry, ROOT_URL), "entry");
    const SEEN = /* @__PURE__ */ new Set([FIRST]);
    const ORDER = [FIRST];
    for (let index = 0; index < ORDER.length; index++) {
      const FILE = ORDER[index];
      const FILE_URL = new URL(FILE, ROOT_URL);
      for (const SPECIFIER of _BootBuild.moduleSpecifiers(readFileSync(fileURLToPath(FILE_URL), "utf8"), FILE)) {
        if (EXTERNAL.test(SPECIFIER)) {
          continue;
        }
        if (!SPECIFIER.startsWith("./") && !SPECIFIER.startsWith("../")) {
          _BootBuild.fail(`unsupported specifier in ${FILE}: ${SPECIFIER} (use ./ or ../)`);
        }
        const NEXT = LOCAL(new URL(SPECIFIER, FILE_URL), FILE);
        if (!SEEN.has(NEXT)) {
          SEEN.add(NEXT);
          ORDER.push(NEXT);
        }
      }
    }
    return ORDER;
  }
};
var LIST_MODULE_GRAPH = BootBuild.listModuleGraph;
var REGEX_AFTER_WORD = /* @__PURE__ */ new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await"
]);
var WORD_START = /[A-Za-z_$#\u0080-￿]/;
var WORD_PART = /[\w$\u0080-￿]/;
var SPACE = /\s/;
var EXTERNAL = /^[a-z][a-z\d+.-]*:/i;
export {
  LIST_MODULE_GRAPH as listModuleGraph
};
