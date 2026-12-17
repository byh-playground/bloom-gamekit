/**
 * Recommends a primary and warm standby; this never changes the room's authority.
 * Sample times must use the same clock as nowMs. Only live candidate-to-peer paths count.
 */
export function selectRegionHostCandidates({
    players,
    reports,
    nowMs,
    incumbentId,
    standbyId,
    excludedCandidates = [],
    sampleMaxAgeMs = 5000,
    improvementMs = 20,
    jitterWeight = 3,
} = {}) {
    if (
        !Array.isArray(players) ||
        ![...players].every((id) => typeof id === 'string' && id.length > 0) ||
        new Set(players).size !== players.length ||
        !Array.isArray(reports) ||
        !Array.isArray(excludedCandidates) ||
        ![nowMs, sampleMaxAgeMs, improvementMs, jitterWeight].every((value) => Number.isFinite(value) && value >= 0)
    ) {
        throw new TypeError('Invalid region host candidate selection');
    }

    const PATHS = new Map(players.map((id) => [id, new Map()]));
    for (const REPORT of reports) {
        const { from: FROM, to: TO, sampledAtMs: SAMPLE_MS } = REPORT ?? {};
        if (
            FROM === TO ||
            !PATHS.has(FROM) ||
            !PATHS.has(TO) ||
            !Number.isFinite(SAMPLE_MS) ||
            SAMPLE_MS < 0 ||
            SAMPLE_MS > nowMs ||
            nowMs - SAMPLE_MS > sampleMaxAgeMs
        ) {
            continue;
        }
        const PEER_PATHS = PATHS.get(FROM);
        const LAST = PEER_PATHS.get(TO);
        if (LAST && LAST.sampledAtMs > SAMPLE_MS) {
            continue;
        }
        const SCORE = pathScore(REPORT, jitterWeight);
        // Equal-time conflicts are order-independent and never hide a failed connection.
        PEER_PATHS.set(TO, {
            sampledAtMs: SAMPLE_MS,
            score: LAST?.sampledAtMs === SAMPLE_MS ? Math.max(LAST.score, SCORE) : SCORE,
        });
    }

    const RANKED = [];
    const EXCLUDED = new Set(excludedCandidates);
    for (const [ID, PEER_PATHS] of PATHS) {
        if (EXCLUDED.has(ID) || PEER_PATHS.size !== PATHS.size - 1) {
            continue;
        }
        let score = 0;
        for (const PATH of PEER_PATHS.values()) {
            score = Math.max(score, PATH.score);
        }
        if (Number.isFinite(score)) {
            RANKED.push({ id: ID, score });
        }
    }
    RANKED.sort((a, b) => a.score - b.score || (a.id < b.id ? -1 : 1));
    const HOST_ID = pickCandidate(RANKED, incumbentId, improvementMs);
    const STANDBY = RANKED.filter((entry) => entry.id !== HOST_ID);
    return { hostId: HOST_ID, standbyId: pickCandidate(STANDBY, standbyId, improvementMs) };
}

function pathScore({ ready, rttMs, jitterMs }, jitterWeight) {
    if (ready !== true || !Number.isFinite(rttMs) || rttMs < 0 || !Number.isFinite(jitterMs) || jitterMs < 0) {
        return Infinity;
    }
    return rttMs + jitterWeight * jitterMs;
}

function pickCandidate(ranked, incumbentId, improvementMs) {
    const BEST = ranked[0];
    if (!BEST) {
        return null;
    }
    const INCUMBENT = ranked.find((entry) => entry.id === incumbentId);
    if (INCUMBENT && INCUMBENT.score - BEST.score <= improvementMs) {
        return INCUMBENT.id;
    }
    return BEST.id;
}
