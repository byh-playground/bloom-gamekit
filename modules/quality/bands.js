// 봇 지표 밴드 판정. 밴드 수치의 원본은 bloom-reference quality/bands.json이며
// 이 모듈은 입력으로 받아 판정과 리포트만 맡는다. 측정(게임 실행)은 게임 쪽 책임이다.
// G2 봇 지표는 PR 머지 게이트가 아니라 별도 명령·마일스톤 게이트다 (QLT-002, PM-014).

class Bands {
    static isFiniteNumber(value) {
        return typeof value === 'number' && Number.isFinite(value);
    }

    static bandKind(band) {
        if (Array.isArray(band?.order)) {
            return 'order';
        }
        if (PHASES.some((phase) => Bands.isFiniteNumber(band?.[`${phase}_max`]))) {
            return 'phases';
        }
        if (Bands.isFiniteNumber(band?.ideal_max) && Bands.isFiniteNumber(band?.max)) {
            return 'ideal';
        }
        if (Bands.isFiniteNumber(band?.min) || Bands.isFiniteNumber(band?.max)) {
            return 'range';
        }
        return 'unknown';
    }

    static evaluateOrder(band, value) {
        if (value === undefined || value === null) {
            return { status: 'unmeasured', detail: '측정값 없음' };
        }
        const MISSING = band.order.filter((tier) => !Bands.isFiniteNumber(value[tier]));
        if (MISSING.length > 0) {
            return { status: 'unmeasured', detail: `단계 측정 없음: ${MISSING.join(', ')}` };
        }
        for (let i = 1; i < band.order.length; i++) {
            const PREV = band.order[i - 1];
            const CURR = band.order[i];
            if (!(value[CURR] > value[PREV])) {
                return {
                    status: 'fail',
                    detail: `${CURR}(${value[CURR]})가 ${PREV}(${value[PREV]})보다 크지 않음 — 실력이 성과를 가르지 못함`,
                };
            }
        }
        return { status: 'pass', detail: band.order.map((tier) => `${tier}=${value[tier]}`).join(' < ') };
    }

    static evaluatePhases(band, value) {
        if (value === undefined || value === null) {
            return { status: 'unmeasured', detail: '측정값 없음' };
        }
        const PARTS = [];
        let failed = false;
        let missing = false;
        for (const PHASE of PHASES) {
            const MAX = band[`${PHASE}_max`];
            if (!Bands.isFiniteNumber(MAX)) {
                continue;
            }
            if (!Bands.isFiniteNumber(value[PHASE])) {
                missing = true;
                PARTS.push(`${PHASE}=미측정(상한 ${MAX})`);
            } else if (value[PHASE] > MAX) {
                failed = true;
                PARTS.push(`${PHASE}=${value[PHASE]} > 상한 ${MAX}`);
            } else {
                PARTS.push(`${PHASE}=${value[PHASE]} ≤ ${MAX}`);
            }
        }
        if (failed) {
            return { status: 'fail', detail: PARTS.join(', ') };
        }
        if (missing) {
            return { status: 'unmeasured', detail: PARTS.join(', ') };
        }
        return { status: 'pass', detail: PARTS.join(', ') };
    }

    static evaluateIdeal(band, value) {
        if (!Bands.isFiniteNumber(value)) {
            return { status: 'unmeasured', detail: '측정값 없음' };
        }
        if (value <= band.ideal_max) {
            return { status: 'pass', detail: `${value} ≤ 이상 상한 ${band.ideal_max}` };
        }
        if (value <= band.max) {
            return {
                status: 'pass',
                detail: `${value} — 이상 상한 ${band.ideal_max} 초과, 허용 상한 ${band.max} 이내`,
            };
        }
        return { status: 'fail', detail: `${value} > 허용 상한 ${band.max}` };
    }

    static evaluateRange(band, value) {
        if (!Bands.isFiniteNumber(value)) {
            return { status: 'unmeasured', detail: '측정값 없음' };
        }
        if (Bands.isFiniteNumber(band.min) && value < band.min) {
            return { status: 'fail', detail: `${value} < 하한 ${band.min}` };
        }
        if (Bands.isFiniteNumber(band.max) && value > band.max) {
            return { status: 'fail', detail: `${value} > 상한 ${band.max}` };
        }
        const BOUNDS = [
            Bands.isFiniteNumber(band.min) ? `하한 ${band.min}` : null,
            Bands.isFiniteNumber(band.max) ? `상한 ${band.max}` : null,
        ]
            .filter(Boolean)
            .join(', ');
        return { status: 'pass', detail: `${value} (${BOUNDS} 이내)` };
    }

    /**
     * 밴드 정의와 측정값을 받아 지표별 판정을 낸다.
     * bands: bloom-reference quality/bands.json 형태 ({ metrics: { 이름: 밴드 } })
     * measurements: { metrics: { 이름: 값 } } 또는 지표 이름이 곧 키인 평평한 객체.
     * 값 형태는 밴드를 따른다: 숫자, 구간별 {early, jam, late}, 단계별 {random, reasonable, lookahead}.
     */
    static evaluateBands(bands, measurements) {
        if (!bands || typeof bands !== 'object' || !bands.metrics || typeof bands.metrics !== 'object') {
            throw new TypeError('bands.metrics 객체가 필요합니다 (bloom-reference quality/bands.json 형태)');
        }
        const VALUES =
            measurements &&
            typeof measurements === 'object' &&
            measurements.metrics &&
            typeof measurements.metrics === 'object'
                ? measurements.metrics
                : (measurements ?? {});
        const RESULTS = [];
        for (const [METRIC, BAND] of Object.entries(bands.metrics)) {
            const KIND = Bands.bandKind(BAND);
            const VALUE = VALUES[METRIC];
            let verdict;
            if (KIND === 'order') {
                verdict = Bands.evaluateOrder(BAND, VALUE);
            } else if (KIND === 'phases') {
                verdict = Bands.evaluatePhases(BAND, VALUE);
            } else if (KIND === 'ideal') {
                verdict = Bands.evaluateIdeal(BAND, VALUE);
            } else if (KIND === 'range') {
                verdict = Bands.evaluateRange(BAND, VALUE);
            } else {
                verdict = { status: 'error', detail: '알 수 없는 밴드 형태 — bands.json 스키마를 확인하세요' };
            }
            RESULTS.push({
                metric: METRIC,
                kind: KIND,
                status: verdict.status,
                value: VALUE ?? null,
                band: BAND,
                detail: verdict.detail,
            });
        }
        const UNKNOWN_MEASUREMENTS = Object.keys(VALUES).filter((name) => !(name in bands.metrics));
        const SUMMARY = { total: RESULTS.length, pass: 0, fail: 0, unmeasured: 0, error: 0 };
        for (const RESULT of RESULTS) {
            SUMMARY[RESULT.status] += 1;
        }
        return {
            schema_version: bands.schema_version ?? null,
            merge_gate: false,
            summary: SUMMARY,
            results: RESULTS,
            unknown_measurements: UNKNOWN_MEASUREMENTS,
        };
    }

    static formatBandReport(report) {
        const LINES = [
            `봇 밴드 판정 (bands schema_version=${report.schema_version ?? '?'}, 머지 게이트 아님 — 별도 명령·마일스톤 게이트)`,
        ];
        for (const RESULT of report.results) {
            LINES.push(`[${STATUS_LABEL[RESULT.status]}] ${RESULT.metric}: ${RESULT.detail}`);
        }
        if (report.unknown_measurements.length > 0) {
            LINES.push(`밴드에 없는 측정값(판정 제외): ${report.unknown_measurements.join(', ')}`);
        }
        const SUMMARY = report.summary;
        LINES.push(
            `합계 ${SUMMARY.total}개 — 통과 ${SUMMARY.pass}, 실패 ${SUMMARY.fail}, 미측정 ${SUMMARY.unmeasured}, 오류 ${SUMMARY.error}`,
        );
        return LINES.join('\n');
    }
}
const EVALUATE_BANDS = Bands.evaluateBands;
const FORMAT_BAND_REPORT = Bands.formatBandReport;
export { EVALUATE_BANDS as evaluateBands, FORMAT_BAND_REPORT as formatBandReport };
const PHASES = ['early', 'jam', 'late'];

const STATUS_LABEL = { pass: '통과', fail: '실패', unmeasured: '미측정', error: '오류' };
