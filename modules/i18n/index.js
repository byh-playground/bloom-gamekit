// 페이지 언어와 화면 문구. 언어는 페이지를 읽을 때 한 번 정하고, 바꾸면 저장한 뒤 새로고침합니다(실행 중 재번역 없음).
// 문구 원본은 TextPair: 모든 언어를 한 객체에 나란히 둡니다. 값이 들어가는 문구는 언어마다 함수로 어순·조사를 직접 소유합니다.
//   { ko: '서브', en: 'Serve' }
//   { ko: ({ name }) => `${name} 선수가 팀에 합류했어요.`, en: ({ name }) => `${name} joined the team.` }

class I18n {
    static fail(message) {
        throw new Error(`i18n: ${message}`);
    }

    /**
     * 요청(?lang=) → 저장한 선택 → 브라우저 언어(주 언어 부분, ko-KR → ko) → fallback 순으로 지원 언어 하나를 고릅니다.
     * @param {{ locales: string[], fallback: string, requested?: string | null, saved?: string | null, languages?: string[] }} options
     */
    static resolveLocale({ locales, fallback, requested = null, saved = null, languages = [] }) {
        for (const CANDIDATE of [requested, saved]) {
            if (locales.includes(CANDIDATE)) {
                return CANDIDATE;
            }
        }
        for (const LANGUAGE of languages) {
            const PRIMARY = String(LANGUAGE).toLowerCase().split('-')[0];
            if (locales.includes(PRIMARY)) {
                return PRIMARY;
            }
        }
        return fallback;
    }

    static readStorage(storage, key) {
        try {
            return storage?.getItem(key) ?? null;
        } catch {
            // 저장소를 쓸 수 없는 환경(차단된 사이트 데이터 등)은 저장한 선택이 없는 것과 같습니다.
            return null;
        }
    }
}
const RESOLVE_LOCALE = I18n.resolveLocale;
export { RESOLVE_LOCALE as resolveLocale };

/**
 * @param {{ locales: string[], fallback: string, storageKey: string, param?: string, isolated?: boolean,
 *   location?: Location, navigator?: Navigator, storage?: Storage | null, document?: Document }} options
 */
export function createLocale(options, ...args) {
    return new Locale(options, ...args);
}
class Locale {
    #storageKey;
    #param;
    #isolated;
    #location;
    #storage;
    #document;
    #locales;
    #locale;
    #numberFormat;
    #pluralRules;
    constructor({
        locales,
        fallback,
        storageKey,
        param = 'lang',
        isolated = false,
        location = globalThis.location,
        navigator = globalThis.navigator,
        storage = globalThis.localStorage ?? null,
        document = globalThis.document,
        ...rest
    }) {
        this.#storageKey = storageKey;
        this.#param = param;
        this.#isolated = isolated;
        this.#location = location;
        this.#storage = storage;
        this.#document = document;

        if (Object.keys(rest).length > 0) {
            I18n.fail(`unknown option ${Object.keys(rest)[0]}`);
        }
        if (!Array.isArray(locales) || locales.length === 0 || new Set(locales).size !== locales.length) {
            I18n.fail('locales must be a non-empty array of unique codes');
        }
        if (!locales.includes(fallback)) {
            I18n.fail(`fallback ${fallback} is not one of locales`);
        }
        if (typeof this.#storageKey !== 'string' || !this.#storageKey) {
            I18n.fail('storageKey must be a non-empty string');
        }
        this.#locales = Object.freeze([...locales]);
        this.#locale = I18n.resolveLocale({
            locales: this.#locales,
            fallback,
            requested: new URLSearchParams(this.#location.search).get(this.#param),
            // 격리 장면(디버그 주소·소개영상 iframe·시험)은 저장한 선택을 읽지도 쓰지도 않습니다.
            saved: this.#isolated ? null : I18n.readStorage(this.#storage, this.#storageKey),
            languages: navigator?.languages?.length ? navigator.languages : [navigator?.language],
        });
        this.#numberFormat = new Intl.NumberFormat(this.#locale);
        this.#pluralRules = new Intl.PluralRules(this.#locale);

        this.locale = this.#locale;
        this.locales = this.#locales;
        this.text = this.#text;
        this.messages = this.#messages;
        this.applyPage = this.#applyPage;
        this.choose = this.#choose;
        this.number = this.#number;
        this.plural = this.#plural;
        Object.freeze(this);
    }
    #isTextPair(value) {
        return (
            !!value &&
            typeof value === 'object' &&
            Object.keys(value).length === this.#locales.length &&
            this.#locales.every((code) => ['string', 'function'].includes(typeof value[code]))
        );
    }
    #text = (pair, values) => {
        if (!this.#isTextPair(pair)) {
            I18n.fail(`not a text pair of ${this.#locales.join(', ')}: ${JSON.stringify(pair)}`);
        }
        const TEXT = pair[this.#locale];
        return typeof TEXT === 'function' ? TEXT(values ?? {}) : TEXT;
    };
    #messages = (table) => {
        const ENTRIES = Object.entries(table ?? {});
        for (const [KEY, PAIR] of ENTRIES) {
            if (!this.#isTextPair(PAIR)) {
                I18n.fail(`message ${KEY} must define exactly ${this.#locales.join(', ')}`);
            }
        }
        const RESOLVED = Object.freeze(
            Object.fromEntries(ENTRIES.map(([key, pair]) => [key, (values) => this.#text(pair, values)])),
        );
        // 없는 키는 undefined가 아니라 바로 오류입니다. 오타가 화면에 키 이름이나 빈칸으로 새지 않습니다.
        return new Proxy(RESOLVED, {
            get(target, key) {
                if (typeof key === 'string' && !Object.hasOwn(target, key)) {
                    I18n.fail(`unknown message ${key}`);
                }
                return target[key];
            },
        });
    };
    #applyPage = (root, table) => {
        if (this.#document?.documentElement) {
            this.#document.documentElement.lang = this.#locale;
        }
        for (const ELEMENT of root.querySelectorAll('*')) {
            for (const NAME of ELEMENT.getAttributeNames()) {
                if (!NAME.startsWith('data-i18n')) {
                    continue;
                }
                const VALUE = table[ELEMENT.getAttribute(NAME)]();
                if (NAME === 'data-i18n') {
                    ELEMENT.textContent = VALUE;
                } else {
                    ELEMENT.setAttribute(NAME.slice('data-i18n-'.length), VALUE);
                }
            }
        }
    };
    #choose = (code) => {
        if (!this.#locales.includes(code)) {
            I18n.fail(`unsupported locale ${code}`);
        }
        if (!this.#isolated) {
            try {
                this.#storage?.setItem(this.#storageKey, code);
            } catch {
                // 저장이 거부되어도 아래 ?lang= 주소로 이번 방문은 바뀝니다.
            }
        }
        // 이전 ?lang=이 새 선택을 덮지 않도록 주소에도 같은 값을 둡니다.
        const URL_NOW = new URL(this.#location.href);
        URL_NOW.searchParams.set(this.#param, code);
        this.#location.replace(URL_NOW.href);
    };
    #number = (value) => this.#numberFormat.format(value);
    #plural = (count, forms) => forms[this.#pluralRules.select(count)] ?? forms.other;
}
