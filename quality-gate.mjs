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

// modules/quality/motion.js
var FAMILIES = ["motion", "contact", "transfer", "dynamics"];
var MAX_REASON = 16;
var FINITE = Number.isFinite;
var VEC = (v) => Array.isArray(v) && v.length === 3 && v.every(FINITE);
var DISTANCE = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
var ANGLE = (v) => Math.atan2(Math.sin(v), Math.cos(v));
var LERP = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
var POSE = (s, id) => s?.entities?.[id];
var VALID_POSE = (p) => p && VEC(p.p) && FINITE(p.yaw);
var BODY = (p) => VALID_POSE(p) && FINITE(p.r) && p.r >= 0 && FINITE(p.h) && p.h >= 0;
var OVERLAPS = (a, b, eps) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) <= a.r + b.r + eps && a.p[2] <= b.p[2] + b.h + eps && b.p[2] <= a.p[2] + a.h + eps;
var IN_WINDOW = (t, c) => t >= c.from && t <= c.to;
var ID = (s) => typeof s === "string" && s.length > 0;
function finding(name) {
  const ROW = { name, status: "unmeasured", samples: 0, issues: [] };
  let fail = false, missing = false;
  return {
    row: ROW,
    observe() {
      ROW.samples++;
    },
    issue(kind, evidence, absent = false) {
      if (absent) {
        missing = true;
      } else {
        fail = true;
      }
      if (ROW.issues.length < MAX_REASON) {
        ROW.issues.push({ kind, ...evidence });
      }
    },
    finish() {
      ROW.status = fail ? "fail" : missing || !ROW.samples ? "unmeasured" : "pass";
      return ROW;
    }
  };
}
function streamOK(arr, name, f) {
  if (!Array.isArray(arr) || !arr.length) {
    f.issue("missing-stream", { stream: name }, true);
    return false;
  }
  let prev = -Infinity;
  for (const S of arr) {
    if (!S || !FINITE(S.t) || S.t <= prev || !S.entities || typeof S.entities !== "object" || Array.isArray(S.entities)) {
      f.issue("invalid-or-duplicate-sample", { stream: name, t: S?.t });
      return false;
    }
    prev = S.t;
  }
  return true;
}
function checkMotion(c, t, f, e) {
  if (!streamOK(t.sim, "sim", f) || !streamOK(t.frames, "frames", f)) {
    return;
  }
  if (!FINITE(c.frameMs) || c.frameMs <= 0 || !FINITE(c.maxAgeMs) || c.maxAgeMs < 0 || !FINITE(c.maxSpeed) || c.maxSpeed <= 0 || !FINITE(c.maxTurn) || c.maxTurn <= 0 || !FINITE(c.angleUnit) || c.angleUnit <= 0 || c.angleUnit > Math.PI / 180 || !FINITE(c.tickMs) || c.tickMs <= 0) {
    f.issue("missing-motion-spec", {}, true);
    return;
  }
  let moving = 0, between = 0, span = 0;
  const SS = t.sim.filter((s) => IN_WINDOW(s.t, c));
  if (SS.length < 2 || SS[0].t > c.from || SS.at(-1).t < c.to) {
    f.issue("uncovered-sim-window", {}, true);
    return;
  }
  for (let i = 1; i < SS.length; i++) {
    const A = SS[i - 1], B = SS[i], DT = B.t - A.t, AP = POSE(A, c.actor), BP = POSE(B, c.actor);
    if (!Number.isInteger(A.tick) || !Number.isInteger(B.tick) || B.tick !== A.tick + 1 || Math.abs(DT - c.tickMs) > Math.max(0.01, c.tickMs * 0.01)) {
      f.issue("missing-or-invalid-tick", { t: B.t }, true);
      continue;
    }
    if (!VALID_POSE(AP) || !VALID_POSE(BP)) {
      f.issue("missing-sim-pose", { actor: c.actor, t: B.t }, true);
      continue;
    }
    const JUMP = (Array.isArray(t.events) ? t.events : []).some(
      (v) => v.type === "warp" && v.actor === c.actor && v.t === B.t && ID(v.reason) && Array.isArray(c.allowedWarps) && c.allowedWarps.includes(v.reason)
    );
    if (JUMP) {
      continue;
    }
    const D = DISTANCE(AP.p, BP.p), ROT = ANGLE(BP.yaw - AP.yaw);
    const IS_MOVING = D > e || Math.abs(ROT) > c.angleUnit;
    if (IS_MOVING) {
      moving++;
    }
    if (D > c.maxSpeed * DT / 1e3 + e || Math.abs(ROT) > c.maxTurn * DT / 1e3 + c.angleUnit) {
      f.issue("unapproved-sim-snap", { t: B.t, d: D, turn: ROT });
    }
    const FRAMES = t.frames.filter((s) => s.sourceT > A.t && s.sourceT < B.t);
    if (IS_MOVING && !FRAMES.length && c.frameMs < DT) {
      f.issue("unobserved-moving-interval", { t: B.t }, true);
    }
    for (const R of FRAMES) {
      const RP = POSE(R, c.actor);
      if (!VALID_POSE(RP)) {
        f.issue("missing-render-pose", { t: R.t }, true);
        continue;
      }
      const U = (R.sourceT - A.t) / DT;
      const DX = DISTANCE(RP.p, LERP(AP.p, BP.p, U)), DR = Math.abs(ANGLE(RP.yaw - AP.yaw - ROT * U));
      f.observe();
      if (IS_MOVING) {
        between++;
      }
      if (DX > e || DR > c.angleUnit) {
        f.issue("presented-pose-discontinuity", { t: R.t, sourceT: R.sourceT, actor: c.actor, dx: DX, dr: DR });
      }
    }
  }
  let last = -Infinity, present = -Infinity;
  for (const R of t.frames) {
    if (!FINITE(R.sourceT)) {
      f.issue("missing-interpolation-time", { t: R.t }, true);
      continue;
    }
    if (!IN_WINDOW(R.sourceT, c)) {
      continue;
    }
    span++;
    if (R.sourceT <= last) {
      f.issue("duplicate-or-backward-present-time", { t: R.t, sourceT: R.sourceT });
    }
    if (last !== -Infinity && (R.sourceT - last > c.frameMs * 2 + 0.01 || R.t - present > c.frameMs * 2 + 0.01)) {
      f.issue("frame-coverage-gap", { t: R.t }, true);
    }
    if (R.t < R.sourceT || R.t - R.sourceT > c.maxAgeMs) {
      f.issue("stale-present-time", { t: R.t, sourceT: R.sourceT });
    }
    const EXACT = SS.find((s) => s.t === R.sourceT);
    if (EXACT) {
      const RP = POSE(R, c.actor), SP = POSE(EXACT, c.actor);
      if (!VALID_POSE(RP) || !VALID_POSE(SP)) {
        f.issue("missing-render-pose", { t: R.t }, true);
      } else if (DISTANCE(RP.p, SP.p) > e || Math.abs(ANGLE(RP.yaw - SP.yaw)) > c.angleUnit) {
        f.issue("presented-pose-discontinuity", { t: R.t, sourceT: R.sourceT });
      }
    }
    last = R.sourceT;
    present = R.t;
  }
  if (!moving || !between || span < 3 || t.frames[0].sourceT > c.from || t.frames.at(-1).sourceT < c.to) {
    f.issue("unobserved-moving-interval", {}, true);
  }
}
function checkContact(c, t, f, e) {
  if (!streamOK(t.sim, "sim", f) || !Array.isArray(t.contacts) || !Array.isArray(t.events)) {
    f.issue("missing-contacts-or-events", {}, true);
    return;
  }
  const EFFECTS = t.events.filter(
    (v) => v.type === c.effect && v.actor === c.actor && v.target === c.target && IN_WINDOW(v.t, c)
  );
  for (const V of EFFECTS) {
    if (!ID(V.action)) {
      f.issue("missing-action-id", { t: V.t }, true);
      continue;
    }
    const STARTS = t.events.filter(
      (v) => v.type === "action-start" && v.actor === c.actor && v.action === V.action
    );
    if (STARTS.length > 1) {
      f.issue("ambiguous-reused-action-id", { t: V.t, action: V.action });
      continue;
    }
    const HITS = t.contacts.filter(
      (h) => h.action === V.action && h.actor === c.actor && h.target === c.target && IN_WINDOW(h.t, c)
    );
    if (!HITS.length) {
      const SAMPLE = t.sim.find((s) => s.t === V.t), SOURCE = POSE(SAMPLE, c.actor), DEST = POSE(SAMPLE, c.target);
      const PLANAR = (b) => b && Array.isArray(b.p) && FINITE(b.p[0]) && FINITE(b.p[1]) && FINITE(b.r) && b.r >= 0;
      if (c.effectDelayMs === 0 && PLANAR(SOURCE) && PLANAR(DEST)) {
        const GAP = Math.hypot(SOURCE.p[0] - DEST.p[0], SOURCE.p[1] - DEST.p[1]) - SOURCE.r - DEST.r;
        if (GAP > e) {
          f.issue("immediate-effect-across-gap", { t: V.t, actor: c.actor, target: c.target, gap: GAP });
          continue;
        }
      }
      f.issue(
        t.contactCoverage === "complete" ? "effect-without-contact" : "unobserved-contact",
        { t: V.t, action: V.action },
        t.contactCoverage !== "complete"
      );
      continue;
    }
    let good = false, invalid = false, missing = false;
    for (const H of HITS) {
      if (H.t > V.t || V.t - H.t > (c.effectDelayMs ?? 0)) {
        invalid = true;
        continue;
      }
      const S = t.sim.find((s) => s.t === H.t), A_VALUE = POSE(S, c.actor), B_VALUE = POSE(S, c.target);
      const A = A_VALUE, B = B_VALUE;
      if (!t.events.some(
        (v) => v.type === "action-start" && v.actor === c.actor && v.action === V.action && v.t <= H.t && IN_WINDOW(v.t, c)
      )) {
        missing = true;
        continue;
      }
      if (!BODY(A) || !BODY(B)) {
        missing = true;
        continue;
      }
      if (!OVERLAPS(A, B, e)) {
        invalid = true;
        continue;
      }
      good = true;
    }
    if (good) {
      f.observe();
    } else if (invalid) {
      f.issue("early-effect-or-separated-colliders", { t: V.t, action: V.action });
    } else if (missing) {
      f.issue("missing-contact-geometry", { t: V.t, action: V.action }, true);
    }
  }
  if (!EFFECTS.length) {
    f.issue("no-observed-effect", { effect: c.effect }, true);
  }
}
function checkTransfer(c, t, f, e) {
  if (!streamOK(t.sim, "sim", f) || !Array.isArray(t.events)) {
    f.issue("missing-lifecycle", {}, true);
    return;
  }
  const SS = t.sim.filter((s) => IN_WINDOW(s.t, c));
  let transfers = 0;
  if (SS.length < 2 || SS[0].t > c.from || SS.at(-1).t < c.to) {
    f.issue("uncovered-lifecycle-window", {}, true);
    return;
  }
  for (let i = 1; i < SS.length; i++) {
    const A = SS[i - 1], B = SS[i], P = POSE(A, c.actor), Q = POSE(B, c.actor);
    if (!Number.isInteger(A.tick) || B.tick !== A.tick + 1 || !FINITE(c.tickMs) || Math.abs(B.t - A.t - c.tickMs) > Math.max(0.01, c.tickMs * 0.01)) {
      f.issue("missing-or-invalid-tick", { t: B.t }, true);
      continue;
    }
    if (!P || !Q || !ID(P.owner) || !ID(Q.owner)) {
      f.issue("lost-object-or-ownership-evidence", { t: B.t, actor: c.actor }, true);
      continue;
    }
    if (P.owner === Q.owner || Q.owner !== c.target) {
      continue;
    }
    transfers++;
    const OWNER = POSE(B, c.target);
    const EVENT = (Array.isArray(t.events) ? t.events : []).find(
      (v) => v.type === "attach" && v.actor === c.actor && v.target === c.target && v.t > A.t && v.t <= B.t
    );
    if (!EVENT) {
      f.issue("unexplained-ownership-change", { t: B.t });
    }
    if (!FINITE(c.maxSpeed) || c.maxSpeed <= 0) {
      f.issue("missing-travel-spec", {}, true);
      continue;
    }
    if (!BODY(OWNER) || !BODY(P) || !BODY(Q)) {
      f.issue("missing-transfer-geometry", { t: B.t }, true);
      continue;
    }
    const D = DISTANCE(P.p, Q.p);
    if (D > c.maxSpeed * (B.t - A.t) / 1e3 + e || !OVERLAPS(Q, OWNER, e)) {
      f.issue("transfer-without-arrival", { t: B.t, d: D, actor: c.actor });
    }
    f.observe();
  }
  if (!transfers) {
    f.issue("no-observed-ownership-transition", { actor: c.actor }, true);
  }
}
function checkImpulsePair(c, t, f) {
  if (!Array.isArray(t.events) || !streamOK(t.sim, "sim", f) || !ID(c.peer) || c.peer === c.actor || !FINITE(c.velocityPrecision) || c.velocityPrecision <= 0) {
    f.issue("missing-impulse-pair-spec", {}, true);
    return;
  }
  const SS = t.sim.filter((s) => IN_WINDOW(s.t, c));
  if (SS.length !== 2 || SS[0].t !== c.from || SS[1].t !== c.to || SS[1].tick !== SS[0].tick + 1) {
    f.issue("missing-impulse-bracket", {}, true);
    return;
  }
  const MASS = [], JS = [];
  for (const ACTOR of [c.actor, c.peer]) {
    const A = POSE(SS[0], ACTOR), B = POSE(SS[1], ACTOR), EV = t.events.filter((v) => v.type === "impulse" && v.actor === ACTOR && v.t > c.from && v.t <= c.to);
    if (!VEC(A?.v) || !VEC(B?.v) || !(FINITE(A.mass) && A.mass > 0 && A.mass === B.mass) || EV.length !== 1 || !VEC(EV[0].j)) {
      f.issue("missing-isolated-impulse", { actor: ACTOR }, true);
      return;
    }
    const J = EV[0].j;
    MASS.push(A.mass);
    JS.push(J);
    if (DISTANCE(
      B.v,
      A.v.map((v, i) => v + J[i] / A.mass)
    ) > c.velocityPrecision) {
      f.issue("impulse-over-mass-mismatch", { t: c.to, actor: ACTOR, mass: A.mass });
    }
    f.observe();
  }
  if (MASS[0] === MASS[1] || !Math.hypot(...JS[0]) || DISTANCE(JS[0], JS[1]) > Number.EPSILON) {
    f.issue("not-a-like-impulse-with-different-masses", {}, true);
  }
}
function checkDynamics(c, t, f, eps) {
  if (!streamOK(t.sim, "sim", f)) {
    return;
  }
  if (!VEC(c.acceleration) || !FINITE(c.velocityPrecision) || c.velocityPrecision <= 0) {
    f.issue("missing-physics-spec", {}, true);
    return;
  }
  const SS = t.sim.filter((s) => IN_WINDOW(s.t, c));
  if (SS.length < 3 || SS[0].t > c.from || SS.at(-1).t < c.to) {
    f.issue("missing-free-motion-window", {}, true);
    return;
  }
  for (let i = 1; i < SS.length; i++) {
    const A = SS[i - 1], B = SS[i], P = POSE(A, c.actor), Q = POSE(B, c.actor), DT = (B.t - A.t) / 1e3;
    if (!VALID_POSE(P) || !VALID_POSE(Q) || !VEC(P.v) || !VEC(Q.v) || !Number.isInteger(A.tick) || B.tick !== A.tick + 1) {
      f.issue("missing-dynamic-pose", { t: B.t }, true);
      continue;
    }
    const VEL = P.v.map((v, j) => v + c.acceleration[j] * DT);
    const POS = P.p.map((v, j) => v + (P.v[j] + Q.v[j]) * DT * 0.5);
    if (DISTANCE(Q.v, VEL) > c.velocityPrecision || DISTANCE(Q.p, POS) > eps + Math.hypot(...c.acceleration) * DT * DT * 0.5) {
      f.issue("violated-free-motion", { actor: c.actor, t: B.t });
    }
    f.observe();
  }
}
function evaluateMotionTrace(contract, trace) {
  const RESULTS = [];
  const C = contract || {}, T = trace || {}, META = finding("evidence");
  const PROVENANCE = ["build", "run", "scenario", "input", "source"];
  if (C.version !== 1 || T.version !== 1 || !Array.isArray(T.events) || !PROVENANCE.every((k) => ID(T.provenance?.[k])) || T.provenance?.scene !== C.scene || !ID(C.scene) || !FINITE(C.unitPrecision) || C.unitPrecision <= 0) {
    META.issue("missing-contract-or-provenance", {}, true);
  } else {
    META.observe();
  }
  if (!Array.isArray(C.claims) || !C.claims.length || !C.scope || !FAMILIES.every((k) => typeof C.scope[k] === "boolean")) {
    META.issue("missing-explicit-scope", {}, true);
  }
  if (!ID(C.specRef) || !ID(C.expectedBuild) || !ID(C.expectedScenario) || C.expectedBuild !== T.provenance?.build || C.expectedScenario !== T.provenance?.scenario) {
    META.issue("unbound-scenario-or-build", {}, true);
  }
  if (Array.isArray(T.events) && T.events.some((v) => !v || !FINITE(v.t) || !ID(v.type))) {
    return {
      version: 1,
      status: "fail",
      results: [{ name: "evidence", status: "fail", samples: 0, issues: [{ kind: "malformed-event" }] }]
    };
  }
  if (Array.isArray(T.contacts) && T.contacts.some((h) => !h || !FINITE(h.t) || !ID(h.actor) || !ID(h.target) || !ID(h.action))) {
    return {
      version: 1,
      status: "fail",
      results: [{ name: "evidence", status: "fail", samples: 0, issues: [{ kind: "malformed-contact" }] }]
    };
  }
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(C.specRevision || "") || !FINITE(C.featureSize) || C.featureSize <= 0 || C.unitPrecision > C.featureSize * 0.01) {
    META.issue("unresolved-spec-or-coarse-precision", {}, true);
  }
  for (const FAMILY of FAMILIES) {
    if (C.scope?.[FAMILY] === false && !ID(C.exclusions?.[FAMILY])) {
      META.issue("unjustified-exclusion", { family: FAMILY }, true);
    }
  }
  if (T.overflow) {
    META.issue("capture-truncated", {}, true);
  }
  if (!Array.isArray(T.inputs) || !T.inputs.length || T.inputs.some((i) => !i || !FINITE(i.t) || !ID(i.type))) {
    META.issue("missing-input-trace", {}, true);
  }
  for (const V of Array.isArray(T.events) ? T.events : []) {
    if (!V || !FINITE(V.t) || !ID(V.type)) {
      META.issue("malformed-event", {});
    }
  }
  const IDS = /* @__PURE__ */ new Set();
  for (const CLAIM of Array.isArray(C.claims) ? C.claims : []) {
    const H = finding(CLAIM?.id || "unknown");
    if (!CLAIM || !ID(CLAIM.id) || IDS.has(CLAIM.id) || !FAMILIES.includes(CLAIM.family) || !C.scope?.[CLAIM.family] || !ID(CLAIM.actor) || !FINITE(CLAIM.from) || !FINITE(CLAIM.to) || CLAIM.from >= CLAIM.to) {
      H.issue("invalid-claim", {});
      RESULTS.push(H.finish());
      continue;
    }
    IDS.add(CLAIM.id);
    if (["contact", "transfer"].includes(CLAIM.family) && !ID(CLAIM.target)) {
      H.issue("missing-target", {}, true);
    } else if (CLAIM.family === "contact" && !ID(CLAIM.effect)) {
      H.issue("missing-effect", {}, true);
    } else if (CLAIM.family === "motion") {
      checkMotion(CLAIM, T, H, C.unitPrecision);
    } else if (CLAIM.family === "contact") {
      checkContact(CLAIM, T, H, C.unitPrecision);
    } else if (CLAIM.family === "transfer") {
      checkTransfer(CLAIM, T, H, C.unitPrecision);
    } else {
      if (CLAIM.mode === "impulse-pair") {
        checkImpulsePair(CLAIM, T, H);
      } else if (!CLAIM.mode || CLAIM.mode === "free") {
        checkDynamics(CLAIM, T, H, C.unitPrecision);
      } else {
        H.issue("unimplemented-physics-mode", { mode: CLAIM.mode }, true);
      }
    }
    RESULTS.push(H.finish());
  }
  for (const K of FAMILIES) {
    if (C.scope?.[K] && (!Array.isArray(C.claims) || !C.claims.some((x) => x?.family === K))) {
      META.issue("declared-capability-without-claim", { family: K }, true);
    }
  }
  if (!Array.isArray(C.unmeasuredRequirements)) {
    META.issue("missing-unmeasured-requirements-declaration", {}, true);
  } else {
    for (const REQ of C.unmeasuredRequirements) {
      const H = finding(String(REQ));
      H.issue("declared-requirement-not-measured", { requirement: REQ }, true);
      RESULTS.push(H.finish());
    }
  }
  RESULTS.unshift(META.finish());
  return {
    version: 1,
    scope: C.scope || null,
    exclusions: C.exclusions || {},
    provenance: T.provenance || null,
    coverage: "scenario-only",
    results: RESULTS,
    status: RESULTS.some((a) => a.status === "fail") ? "fail" : RESULTS.some((a) => a.status !== "pass") ? "unmeasured" : "pass"
  };
}

// modules/quality/cli.js
var USAGE = `사용법:
  quality-gate motion --contract <contract.json> --trace <trace.json>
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
  if (COMMAND === "motion") {
    const REPORT = evaluateMotionTrace(readJson(PARSED.contract, "--contract"), readJson(PARSED.trace, "--trace"));
    console.log(JSON.stringify(REPORT, null, 2));
    return REPORT.status === "pass" ? 0 : 1;
  }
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
