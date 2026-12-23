import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateBands, formatBandReport, scoreCaptureOrder, shuffleCaptures } from '../index.js';

// bloom-reference quality/bands.json과 같은 형태의 고정 시나리오. 수치 자체는 입력이다.
const BANDS = {
    schema_version: 1,
    merge_gate: false,
    metrics: {
        time_to_first_reward_sec: { ideal_max: 30, max: 60 },
        meaningful_decision_interval_sec: { min: 3, max: 7 },
        degenerate_strategy_win_rate_ratio: { max: 0.8 },
        novelty_interval_sec: { early_max: 300, jam_max: 90, late_max: 600 },
        skill_gap: { order: ['random', 'reasonable', 'lookahead'] },
    },
};

function statusOf(report, metric) {
    return report.results.find((result) => result.metric === metric).status;
}

// 전부 통과 (경계값 포함)
{
    const REPORT = evaluateBands(BANDS, {
        metrics: {
            time_to_first_reward_sec: 30,
            meaningful_decision_interval_sec: 7,
            degenerate_strategy_win_rate_ratio: 0.8,
            novelty_interval_sec: { early: 300, jam: 90, late: 600 },
            skill_gap: { random: 0.3, reasonable: 0.5, lookahead: 0.7 },
        },
    });
    assert.equal(REPORT.summary.pass, 5);
    assert.equal(REPORT.merge_gate, false);
}

// 2단 상한: 이상 초과·허용 이내면 통과하되 표시, 허용 초과면 실패
{
    const REPORT = evaluateBands(BANDS, { time_to_first_reward_sec: 45 });
    assert.equal(statusOf(REPORT, 'time_to_first_reward_sec'), 'pass');
    assert.match(REPORT.results[0].detail, /이상 상한 30 초과/);
    assert.equal(statusOf(evaluateBands(BANDS, { time_to_first_reward_sec: 61 }), 'time_to_first_reward_sec'), 'fail');
}

// 범위 하한·상한, 상한만
{
    assert.equal(
        statusOf(evaluateBands(BANDS, { meaningful_decision_interval_sec: 2 }), 'meaningful_decision_interval_sec'),
        'fail',
    );
    assert.equal(
        statusOf(evaluateBands(BANDS, { meaningful_decision_interval_sec: 8 }), 'meaningful_decision_interval_sec'),
        'fail',
    );
    assert.equal(
        statusOf(
            evaluateBands(BANDS, { degenerate_strategy_win_rate_ratio: 0.81 }),
            'degenerate_strategy_win_rate_ratio',
        ),
        'fail',
    );
}

// 구간별: 한 구간 초과면 실패, 빠진 구간은 미측정
{
    const OVER = evaluateBands(BANDS, { novelty_interval_sec: { early: 100, jam: 120, late: 100 } });
    assert.equal(statusOf(OVER, 'novelty_interval_sec'), 'fail');
    const PARTIAL = evaluateBands(BANDS, { novelty_interval_sec: { early: 100, late: 100 } });
    assert.equal(statusOf(PARTIAL, 'novelty_interval_sec'), 'unmeasured');
}

// 순서형: 동률·역전이면 실패, 단계 누락이면 미측정
{
    const TIE = evaluateBands(BANDS, { skill_gap: { random: 0.5, reasonable: 0.5, lookahead: 0.7 } });
    assert.equal(statusOf(TIE, 'skill_gap'), 'fail');
    const MISSING = evaluateBands(BANDS, { skill_gap: { random: 0.3, lookahead: 0.7 } });
    assert.equal(statusOf(MISSING, 'skill_gap'), 'unmeasured');
}

// 미측정 구분과 밴드 밖 측정값
{
    const REPORT = evaluateBands(BANDS, { metrics: { unknown_metric: 1 } });
    assert.equal(REPORT.summary.unmeasured, 5);
    assert.deepEqual(REPORT.unknown_measurements, ['unknown_metric']);
    assert.match(formatBandReport(REPORT), /미측정 5/);
}

// 캡처 정렬: 시드 고정 재현, 원래 순서 아님, 채점과 혼동 구간
{
    const CAPTURES = [0, 25, 50, 75, 100].map((progress) => ({ id: `p${progress}`, progress }));
    const FIRST = shuffleCaptures(CAPTURES, 42);
    assert.deepEqual(FIRST, shuffleCaptures(CAPTURES, 42));
    assert.notDeepEqual(
        FIRST,
        CAPTURES.map((capture) => capture.id),
    );
    assert.deepEqual([...FIRST].sort(), CAPTURES.map((capture) => capture.id).sort());

    const EXACT = scoreCaptureOrder(CAPTURES, ['p0', 'p25', 'p50', 'p75', 'p100']);
    assert.equal(EXACT.exact, true);
    assert.equal(EXACT.pair_accuracy, 1);
    assert.deepEqual(EXACT.confused, []);

    const SWAPPED = scoreCaptureOrder(CAPTURES, ['p0', 'p50', 'p25', 'p75', 'p100']);
    assert.equal(SWAPPED.exact, false);
    assert.equal(SWAPPED.inversions, 1);
    assert.deepEqual(SWAPPED.confused, [{ before: 'p25', after: 'p50', progress: [25, 50] }]);
    assert.throws(() => scoreCaptureOrder(CAPTURES, ['p0', 'p25']), TypeError);
}

// CLI 종료 코드: 통과 0, 실패 1, 사용법 오류 2
{
    const DIR = mkdtempSync(join(tmpdir(), 'quality-gate-'));
    const BANDS_PATH = join(DIR, 'bands.json');
    const OK_PATH = join(DIR, 'ok.json');
    const BAD_PATH = join(DIR, 'BAD.json');
    writeFileSync(BANDS_PATH, JSON.stringify(BANDS));
    writeFileSync(
        OK_PATH,
        JSON.stringify({
            metrics: {
                time_to_first_reward_sec: 20,
                meaningful_decision_interval_sec: 5,
                degenerate_strategy_win_rate_ratio: 0.5,
                novelty_interval_sec: { early: 100, jam: 60, late: 300 },
                skill_gap: { random: 0.3, reasonable: 0.5, lookahead: 0.7 },
            },
        }),
    );
    writeFileSync(BAD_PATH, JSON.stringify({ metrics: { time_to_first_reward_sec: 90 } }));
    const CLI = fileURLToPath(new URL('../cli.js', import.meta.url));
    const RUN = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
    assert.equal(RUN(['bands', '--bands', BANDS_PATH, '--measurements', OK_PATH]).status, 0);
    const BAD = RUN(['bands', '--bands', BANDS_PATH, '--measurements', BAD_PATH]);
    assert.equal(BAD.status, 1);
    assert.match(BAD.stdout, /\[실패\] time_to_first_reward_sec/);
    assert.equal(RUN(['bands', '--bands', BANDS_PATH]).status, 2);
    assert.equal(RUN([]).status, 2);
}

console.log('quality harness scenario ok');
