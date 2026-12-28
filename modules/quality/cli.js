// quality-gate CLI. 별도 명령·마일스톤 게이트이며 PR 머지 게이트가 아니다 (QLT-002, PM-014).
// 밴드 수치 원본은 bloom-reference quality/bands.json이고 --bands로 입력받는다. 복사본을 두지 않는다.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process, { argv } from 'node:process';
import { pathToFileURL } from 'node:url';
import { evaluateBands, formatBandReport } from './bands.js';
import { shuffleCaptures, scoreCaptureOrder } from './capture-sort.js';

import { evaluateMotionTrace } from './motion.js';

class Cli {
    static parseArgs(args) {
        const PARSED = {};
        for (let i = 0; i < args.length; i++) {
            const TOKEN = args[i];
            if (TOKEN === '--json') {
                PARSED.json = true;
            } else if (TOKEN.startsWith('--')) {
                PARSED[TOKEN.slice(2)] = args[++i];
            } else {
                throw new Error(`알 수 없는 인자: ${TOKEN}`);
            }
        }
        return PARSED;
    }

    static readJson(path, label) {
        if (!path) {
            throw new Error(`${label} 파일 경로가 필요합니다`);
        }
        try {
            return JSON.parse(readFileSync(path, 'utf8'));
        } catch (error) {
            throw new Error(`${label} 읽기 실패 (${path}): ${error.message}`, { cause: error });
        }
    }

    static runQualityGate(args) {
        const [COMMAND, ...REST] = args;
        const PARSED = Cli.parseArgs(REST);
        if (COMMAND === 'motion') {
            const REPORT = evaluateMotionTrace(
                Cli.readJson(PARSED.contract, '--contract'),
                Cli.readJson(PARSED.trace, '--trace'),
            );
            console.log(JSON.stringify(REPORT, null, 2));
            return REPORT.status === 'pass' ? 0 : 1;
        }
        if (COMMAND === 'bands') {
            const BANDS = Cli.readJson(PARSED.bands, '--bands');
            const MEASUREMENTS = Cli.readJson(PARSED.measurements, '--measurements');
            const REPORT = evaluateBands(BANDS, MEASUREMENTS);
            console.log(PARSED.json ? JSON.stringify(REPORT, null, 2) : formatBandReport(REPORT));
            const SUMMARY = REPORT.summary;
            return SUMMARY.fail + SUMMARY.unmeasured + SUMMARY.error === 0 ? 0 : 1;
        }
        if (COMMAND === 'shuffle') {
            const CAPTURES = Cli.readJson(PARSED.captures, '--captures');
            const SEED = Number(PARSED.seed);
            if (!Number.isInteger(SEED)) {
                throw new Error('--seed는 정수여야 합니다');
            }
            console.log(JSON.stringify(shuffleCaptures(CAPTURES, SEED)));
            return 0;
        }
        if (COMMAND === 'score') {
            const CAPTURES = Cli.readJson(PARSED.captures, '--captures');
            if (!PARSED.order) {
                throw new Error('--order가 필요합니다 (이른 진행도부터 id를 쉼표로)');
            }
            const ORDER = PARSED.order.split(',').map((id) => id.trim());
            const RESULT = scoreCaptureOrder(CAPTURES, ORDER);
            console.log(JSON.stringify(RESULT, null, 2));
            return RESULT.exact ? 0 : 1;
        }
        console.error(USAGE);
        return 2;
    }
}
const RUN_QUALITY_GATE = Cli.runQualityGate;
export { RUN_QUALITY_GATE as runQualityGate };
const USAGE = `사용법:
  quality-gate motion --contract <contract.json> --trace <trace.json>
  quality-gate bands --bands <bands.json> --measurements <measurements.json> [--json]
  quality-gate shuffle --captures <captures.json> --seed <정수>
  quality-gate score --captures <captures.json> --order <id,id,...>

종료 코드: 0 통과, 1 실패·미측정·오류 있음, 2 사용법·입출력 오류
봇 밴드와 캡처 정렬은 머지 게이트가 아니라 별도 명령·마일스톤 게이트다.`;

if (argv[1] && import.meta.url === pathToFileURL(resolve(argv[1])).href) {
    try {
        process.exitCode = Cli.runQualityGate(argv.slice(2));
    } catch (error) {
        console.error(`오류: ${error.message}`);
        console.error(USAGE);
        process.exitCode = 2;
    }
}
