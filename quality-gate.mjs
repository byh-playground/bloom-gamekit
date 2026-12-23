// modules/quality/cli.js
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process, { argv } from "node:process";
import { pathToFileURL } from "node:url";

// modules/quality/bands.js
var PHASES = ["early", "jam", "late"];
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function bandKind(band) {
  if (Array.isArray(band?.order)) {
    return "order";
  }
  if (PHASES.some((phase) => isFiniteNumber(band?.[`${phase}_max`]))) {
    return "phases";
  }
  if (isFiniteNumber(band?.ideal_max) && isFiniteNumber(band?.max)) {
    return "ideal";
  }
  if (isFiniteNumber(band?.min) || isFiniteNumber(band?.max)) {
    return "range";
  }
  return "unknown";
}
function evaluateOrder(band, value) {
  if (value === void 0 || value === null) {
    return { status: "unmeasured", detail: "측정값 없음" };
  }
  const MISSING = band.order.filter((tier) => !isFiniteNumber(value[tier]));
  if (MISSING.length > 0) {
    return { status: "unmeasured", detail: `단계 측정 없음: ${MISSING.join(", ")}` };
  }
  for (let i = 1; i < band.order.length; i++) {
    const PREV = band.order[i - 1];
    const CURR = band.order[i];
    if (!(value[CURR] > value[PREV])) {
      return {
        status: "fail",
        detail: `${CURR}(${value[CURR]})가 ${PREV}(${value[PREV]})보다 크지 않음 — 실력이 성과를 가르지 못함`
      };
    }
  }
  return { status: "pass", detail: band.order.map((tier) => `${tier}=${value[tier]}`).join(" < ") };
}
function evaluatePhases(band, value) {
  if (value === void 0 || value === null) {
    return { status: "unmeasured", detail: "측정값 없음" };
  }
  const PARTS = [];
  let failed = false;
  let missing = false;
  for (const PHASE of PHASES) {
    const MAX = band[`${PHASE}_max`];
    if (!isFiniteNumber(MAX)) {
      continue;
    }
    if (!isFiniteNumber(value[PHASE])) {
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
    return { status: "fail", detail: PARTS.join(", ") };
  }
  if (missing) {
    return { status: "unmeasured", detail: PARTS.join(", ") };
  }
  return { status: "pass", detail: PARTS.join(", ") };
}
function evaluateIdeal(band, value) {
  if (!isFiniteNumber(value)) {
    return { status: "unmeasured", detail: "측정값 없음" };
  }
  if (value <= band.ideal_max) {
    return { status: "pass", detail: `${value} ≤ 이상 상한 ${band.ideal_max}` };
  }
  if (value <= band.max) {
    return { status: "pass", detail: `${value} — 이상 상한 ${band.ideal_max} 초과, 허용 상한 ${band.max} 이내` };
  }
  return { status: "fail", detail: `${value} > 허용 상한 ${band.max}` };
}
function evaluateRange(band, value) {
  if (!isFiniteNumber(value)) {
    return { status: "unmeasured", detail: "측정값 없음" };
  }
  if (isFiniteNumber(band.min) && value < band.min) {
    return { status: "fail", detail: `${value} < 하한 ${band.min}` };
  }
  if (isFiniteNumber(band.max) && value > band.max) {
    return { status: "fail", detail: `${value} > 상한 ${band.max}` };
  }
  const BOUNDS = [
    isFiniteNumber(band.min) ? `하한 ${band.min}` : null,
    isFiniteNumber(band.max) ? `상한 ${band.max}` : null
  ].filter(Boolean).join(", ");
  return { status: "pass", detail: `${value} (${BOUNDS} 이내)` };
}
function evaluateBands(bands, measurements) {
  if (!bands || typeof bands !== "object" || !bands.metrics || typeof bands.metrics !== "object") {
    throw new TypeError("bands.metrics 객체가 필요합니다 (bloom-reference quality/bands.json 형태)");
  }
  const VALUES = measurements && typeof measurements === "object" && measurements.metrics && typeof measurements.metrics === "object" ? measurements.metrics : measurements ?? {};
  const RESULTS = [];
  for (const [METRIC, BAND] of Object.entries(bands.metrics)) {
    const KIND = bandKind(BAND);
    const VALUE = VALUES[METRIC];
    let verdict;
    if (KIND === "order") {
      verdict = evaluateOrder(BAND, VALUE);
    } else if (KIND === "phases") {
      verdict = evaluatePhases(BAND, VALUE);
    } else if (KIND === "ideal") {
      verdict = evaluateIdeal(BAND, VALUE);
    } else if (KIND === "range") {
      verdict = evaluateRange(BAND, VALUE);
    } else {
      verdict = { status: "error", detail: "알 수 없는 밴드 형태 — bands.json 스키마를 확인하세요" };
    }
    RESULTS.push({
      metric: METRIC,
      kind: KIND,
      status: verdict.status,
      value: VALUE ?? null,
      band: BAND,
      detail: verdict.detail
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
    unknown_measurements: UNKNOWN_MEASUREMENTS
  };
}
var STATUS_LABEL = { pass: "통과", fail: "실패", unmeasured: "미측정", error: "오류" };
function formatBandReport(report) {
  const LINES = [
    `봇 밴드 판정 (bands schema_version=${report.schema_version ?? "?"}, 머지 게이트 아님 — 별도 명령·마일스톤 게이트)`
  ];
  for (const RESULT of report.results) {
    LINES.push(`[${STATUS_LABEL[RESULT.status]}] ${RESULT.metric}: ${RESULT.detail}`);
  }
  if (report.unknown_measurements.length > 0) {
    LINES.push(`밴드에 없는 측정값(판정 제외): ${report.unknown_measurements.join(", ")}`);
  }
  const SUMMARY = report.summary;
  LINES.push(
    `합계 ${SUMMARY.total}개 — 통과 ${SUMMARY.pass}, 실패 ${SUMMARY.fail}, 미측정 ${SUMMARY.unmeasured}, 오류 ${SUMMARY.error}`
  );
  return LINES.join("\n");
}

// modules/quality/capture-sort.js
function seededRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = state + 1831565813 >>> 0;
    let t = state;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function validateCaptures(captures) {
  if (!Array.isArray(captures) || captures.length < 2) {
    throw new TypeError("captures는 진행도 캡처 2개 이상의 배열이어야 합니다");
  }
  const IDS = /* @__PURE__ */ new Set();
  for (const CAPTURE of captures) {
    if (!CAPTURE || typeof CAPTURE.id !== "string" || typeof CAPTURE.progress !== "number") {
      throw new TypeError("각 캡처는 { id: string, progress: number } 형태여야 합니다");
    }
    if (IDS.has(CAPTURE.id)) {
      throw new TypeError(`캡처 id 중복: ${CAPTURE.id}`);
    }
    IDS.add(CAPTURE.id);
  }
  return [...captures].sort((a, b) => a.progress - b.progress);
}
function shuffleCaptures(captures, seed) {
  const SORTED = validateCaptures(captures);
  const RANDOM = seededRandom(seed);
  const IDS = SORTED.map((capture) => capture.id);
  for (let attempt = 0; attempt < 16; attempt++) {
    const SHUFFLED = [...IDS];
    for (let i = SHUFFLED.length - 1; i > 0; i--) {
      const J = Math.floor(RANDOM() * (i + 1));
      [SHUFFLED[i], SHUFFLED[J]] = [SHUFFLED[J], SHUFFLED[i]];
    }
    if (SHUFFLED.some((id, index) => id !== IDS[index])) {
      return SHUFFLED;
    }
  }
  return [...IDS.slice(1), IDS[0]];
}
function scoreCaptureOrder(captures, judgedOrder) {
  const SORTED = validateCaptures(captures);
  const TRUTH = SORTED.map((capture) => capture.id);
  if (!Array.isArray(judgedOrder) || judgedOrder.length !== TRUTH.length || new Set(judgedOrder).size !== TRUTH.length || judgedOrder.some((id) => !TRUTH.includes(id))) {
    throw new TypeError("judgedOrder는 캡처 id 전체를 한 번씩 담은 배열이어야 합니다");
  }
  const JUDGED_POSITION = new Map(judgedOrder.map((id, index) => [id, index]));
  let correctPositions = 0;
  for (let i = 0; i < TRUTH.length; i++) {
    if (judgedOrder[i] === TRUTH[i]) {
      correctPositions += 1;
    }
  }
  let inversions = 0;
  let pairs = 0;
  for (let i = 0; i < TRUTH.length; i++) {
    for (let j = i + 1; j < TRUTH.length; j++) {
      pairs += 1;
      if (JUDGED_POSITION.get(TRUTH[i]) > JUDGED_POSITION.get(TRUTH[j])) {
        inversions += 1;
      }
    }
  }
  const CONFUSED = [];
  for (let i = 0; i + 1 < SORTED.length; i++) {
    const BEFORE = SORTED[i];
    const AFTER = SORTED[i + 1];
    if (JUDGED_POSITION.get(BEFORE.id) > JUDGED_POSITION.get(AFTER.id)) {
      CONFUSED.push({
        before: BEFORE.id,
        after: AFTER.id,
        progress: [BEFORE.progress, AFTER.progress]
      });
    }
  }
  return {
    exact: inversions === 0,
    correct_positions: correctPositions,
    total: TRUTH.length,
    pair_accuracy: pairs === 0 ? 1 : 1 - inversions / pairs,
    inversions,
    confused: CONFUSED
  };
}

// modules/quality/cli.js
var USAGE = `사용법:
  quality-gate bands --bands <bands.json> --measurements <measurements.json> [--json]
  quality-gate shuffle --captures <captures.json> --seed <정수>
  quality-gate score --captures <captures.json> --order <id,id,...>

종료 코드: 0 통과, 1 실패·미측정·오류 있음, 2 사용법·입출력 오류
봇 밴드와 캡처 정렬은 머지 게이트가 아니라 별도 명령·마일스톤 게이트다.`;
function parseArgs(args) {
  const PARSED = {};
  for (let i = 0; i < args.length; i++) {
    const TOKEN = args[i];
    if (TOKEN === "--json") {
      PARSED.json = true;
    } else if (TOKEN.startsWith("--")) {
      PARSED[TOKEN.slice(2)] = args[++i];
    } else {
      throw new Error(`알 수 없는 인자: ${TOKEN}`);
    }
  }
  return PARSED;
}
function readJson(path, label) {
  if (!path) {
    throw new Error(`${label} 파일 경로가 필요합니다`);
  }
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${label} 읽기 실패 (${path}): ${error.message}`, { cause: error });
  }
}
function runQualityGate(args) {
  const [COMMAND, ...REST] = args;
  const PARSED = parseArgs(REST);
  if (COMMAND === "bands") {
    const BANDS = readJson(PARSED.bands, "--bands");
    const MEASUREMENTS = readJson(PARSED.measurements, "--measurements");
    const REPORT = evaluateBands(BANDS, MEASUREMENTS);
    console.log(PARSED.json ? JSON.stringify(REPORT, null, 2) : formatBandReport(REPORT));
    const SUMMARY = REPORT.summary;
    return SUMMARY.fail + SUMMARY.unmeasured + SUMMARY.error === 0 ? 0 : 1;
  }
  if (COMMAND === "shuffle") {
    const CAPTURES = readJson(PARSED.captures, "--captures");
    const SEED = Number(PARSED.seed);
    if (!Number.isInteger(SEED)) {
      throw new Error("--seed는 정수여야 합니다");
    }
    console.log(JSON.stringify(shuffleCaptures(CAPTURES, SEED)));
    return 0;
  }
  if (COMMAND === "score") {
    const CAPTURES = readJson(PARSED.captures, "--captures");
    if (!PARSED.order) {
      throw new Error("--order가 필요합니다 (이른 진행도부터 id를 쉼표로)");
    }
    const ORDER = PARSED.order.split(",").map((id) => id.trim());
    const RESULT = scoreCaptureOrder(CAPTURES, ORDER);
    console.log(JSON.stringify(RESULT, null, 2));
    return RESULT.exact ? 0 : 1;
  }
  console.error(USAGE);
  return 2;
}
if (argv[1] && import.meta.url === pathToFileURL(resolve(argv[1])).href) {
  try {
    process.exitCode = runQualityGate(argv.slice(2));
  } catch (error) {
    console.error(`오류: ${error.message}`);
    console.error(USAGE);
    process.exitCode = 2;
  }
}
export {
  runQualityGate
};
