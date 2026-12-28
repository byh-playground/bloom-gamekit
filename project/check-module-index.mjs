// 루트 README의 "하려는 일 → 모듈" 표가 modules/ 아래 모든 공개 모듈을 가리키는지, 상대 링크가 실제 파일인지,
// 모듈 README 첫머리에 대표 사례 출처(소비 게임 main 링크와 확인일, 또는 쓰는 게임 없음 명시)가 있는지 확인합니다.
// 대표 사례 라벨(게임·경로)과 링크 URL이 서로 같은 곳을 가리키는지, 확인일이 실제 달력 날짜인지,
// 본문의 근거 링크가 단축 해시가 아닌 40자 permalink인지도 확인합니다.
// `_`로 시작하는 폴더는 소비자가 직접 쓰지 않는 내부 구현이라 제외합니다.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

class CheckModuleIndex {
    static isCalendarDate(text) {
        const [YEAR, MONTH, DAY] = text.split('-').map(Number);
        const DATE = new Date(Date.UTC(YEAR, MONTH - 1, DAY));
        return DATE.getUTCFullYear() === YEAR && DATE.getUTCMonth() === MONTH - 1 && DATE.getUTCDate() === DAY;
    }

    static checkShortHashLinks(name, text) {
        for (const [, HASH] of text.matchAll(SHORT_HASH_LINK)) {
            FAILURES.push(`${name} README 본문에 단축 해시 링크가 있습니다: ${HASH} (40자 permalink로 바꾸세요)`);
        }
    }
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(resolve(ROOT, 'README.md'), 'utf8');
const MODULES = readdirSync(resolve(ROOT, 'modules'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_'))
    .map((entry) => entry.name);
const FAILURES = [];
for (const NAME of MODULES) {
    if (!README.includes(`](./modules/${NAME}/README.md)`)) {
        FAILURES.push(`루트 README 표에 ${NAME} 링크가 없습니다: [${NAME}](./modules/${NAME}/README.md)`);
    }
}
// 대표 사례는 소비 게임 main 링크가 표준입니다. 커밋 해시 고정은 과거 요구 근거 같은 역사 기록에만 쓰고
// 그 사실을 문장에 표시합니다. 대표 사례 줄 자체는 해시 링크를 허용하지 않습니다.
const CASE_LINK =
    /^\*\*대표 사례:\*\* \[([\w-]+) `([^`]+)`\]\(https:\/\/github\.com\/byh-playground\/([\w-]+)\/blob\/main\/([^)\s]+)\) \((\d{4}-\d{2}-\d{2}) main 확인\)$/m;
const CASE_NONE = /^\*\*대표 사례:\*\* 쓰는 게임이 아직 없습니다\. \((\d{4}-\d{2}-\d{2}) 확인\)$/m;
// 본문 근거 링크의 커밋 참조는 40자 전체 해시 permalink만 허용합니다. 7~39자 단축 해시는
// 어느 커밋인지 나중에 특정하기 어려워 금지합니다. main·dist·previews 같은 브랜치 이름은 대상이 아닙니다.
const SHORT_HASH_LINK =
    /https:\/\/github\.com\/byh-playground\/[\w-]+\/(?:tree|blob|commit)\/([0-9a-f]{7,39})(?=[/)\s#]|$)/g;

CheckModuleIndex.checkShortHashLinks('루트', README);
for (const NAME of MODULES) {
    const MODULE_README = readFileSync(resolve(ROOT, 'modules', NAME, 'README.md'), 'utf8');
    const HEAD = MODULE_README.split('\n').slice(0, 15).join('\n');
    const LINK = HEAD.match(CASE_LINK);
    const NONE = HEAD.match(CASE_NONE);
    if (!LINK && !NONE) {
        FAILURES.push(
            `${NAME} README 첫머리에 대표 사례 출처가 없습니다: ` +
                '**대표 사례:** [게임 `경로`](https://github.com/byh-playground/게임/blob/main/경로) (YYYY-MM-DD main 확인) ' +
                '또는 **대표 사례:** 쓰는 게임이 아직 없습니다. (YYYY-MM-DD 확인)',
        );
    } else if (LINK) {
        const [, LABEL_GAME, LABEL_PATH, URL_GAME, URL_PATH, DATE] = LINK;
        if (LABEL_GAME !== URL_GAME || LABEL_PATH !== URL_PATH) {
            FAILURES.push(
                `${NAME} README 대표 사례 라벨과 링크가 어긋납니다: 라벨 ${LABEL_GAME} \`${LABEL_PATH}\`, ` +
                    `링크 ${URL_GAME}/blob/main/${URL_PATH}`,
            );
        }
        if (!CheckModuleIndex.isCalendarDate(DATE)) {
            FAILURES.push(`${NAME} README 대표 사례 확인일이 실제 날짜가 아닙니다: ${DATE}`);
        }
    } else if (!CheckModuleIndex.isCalendarDate(NONE[1])) {
        FAILURES.push(`${NAME} README 대표 사례 확인일이 실제 날짜가 아닙니다: ${NONE[1]}`);
    }
    CheckModuleIndex.checkShortHashLinks(NAME, MODULE_README);
}
for (const [, TARGET] of README.matchAll(/\]\((\.\/[^)\s#]+)(?:#[^)\s]*)?\)/g)) {
    if (!existsSync(resolve(ROOT, decodeURI(TARGET)))) {
        FAILURES.push(`루트 README의 링크 대상이 없습니다: ${TARGET}`);
    }
}
if (FAILURES.length) {
    console.error(FAILURES.join('\n'));
    process.exit(1);
}
