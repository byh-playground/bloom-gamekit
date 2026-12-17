/**
 * Measures the active ICE path of an existing GameKit WebRTC peer. The caller
 * supplies a time source in the same domain as the coordinator's freshness policy.
 * No network messages, candidate addresses, or ICE credentials leave this probe.
 */
export function createRegionHostProbe({
    from,
    to,
    peerConnection,
    transport,
    now,
    timeoutMs = 250,
    jitterAlpha = 0.25,
    schedule = setTimeout,
    cancel = clearTimeout,
} = {}) {
    if (
        typeof from !== 'string' ||
        !from.length ||
        typeof to !== 'string' ||
        !to.length ||
        from === to ||
        typeof peerConnection?.getStats !== 'function' ||
        typeof transport?.state !== 'string' ||
        typeof now !== 'function' ||
        !Number.isSafeInteger(timeoutMs) ||
        timeoutMs <= 0 ||
        timeoutMs > 2 ** 31 - 1 ||
        !Number.isFinite(jitterAlpha) ||
        jitterAlpha <= 0 ||
        jitterAlpha > 1 ||
        typeof schedule !== 'function' ||
        typeof cancel !== 'function'
    ) {
        throw new TypeError('Invalid region host path probe options');
    }

    let current;
    let reading = false;
    let last;

    function readTime() {
        const TIME = now();
        if (!Number.isFinite(TIME) || TIME < 0) {
            throw new RangeError('Invalid region host path sample time');
        }
        return TIME;
    }

    function unavailable(path = 'unknown') {
        return { from, to, ready: false, rttMs: null, jitterMs: null, sampledAtMs: readTime(), path };
    }

    function isOpen() {
        return (
            transport.state === 'open' &&
            (peerConnection.connectionState === undefined || peerConnection.connectionState === 'connected')
        );
    }

    function measure(stats) {
        const PAIR = stats && activePair(stats);
        const SECONDS = PAIR?.currentRoundTripTime;
        const RTT = Number.isFinite(SECONDS) ? SECONDS * 1000 : NaN;
        const PATH = PAIR ? pairPath(stats, PAIR) : 'unknown';
        if (!PAIR || typeof PAIR.id !== 'string' || !Number.isFinite(RTT) || RTT < 0) {
            return unavailable(PATH);
        }
        const RESPONSES =
            Number.isSafeInteger(PAIR.responsesReceived) && PAIR.responsesReceived >= 0 ? PAIR.responsesReceived : null;
        if (RESPONSES === 0) {
            return unavailable(PATH);
        }
        const SAME_PATH =
            last?.id === PAIR.id && (RESPONSES === null || last.responses === null || RESPONSES >= last.responses);

        // Re-reading the same ICE measurement does not make its path fresher.
        if (SAME_PATH && RESPONSES !== null && RESPONSES === last.responses) {
            return { ...last.report };
        }
        const JITTER = SAME_PATH
            ? last.report.jitterMs + jitterAlpha * (Math.abs(RTT - last.report.rttMs) - last.report.jitterMs)
            : 0;
        const REPORT = { from, to, ready: true, rttMs: RTT, jitterMs: JITTER, sampledAtMs: readTime(), path: PATH };
        last = { id: PAIR.id, responses: RESPONSES, report: REPORT };
        return { ...REPORT };
    }

    function sample() {
        if (!isOpen()) {
            last = undefined;
            return Promise.resolve(unavailable());
        }
        if (current) {
            return current;
        }
        // getStats cannot be aborted. Bound the wait and never accumulate pending calls.
        if (reading) {
            return Promise.resolve(unavailable());
        }
        reading = true;
        let timer;
        const STATS = Promise.resolve()
            .then(() => peerConnection.getStats())
            .catch(() => null)
            .finally(() => {
                reading = false;
            });
        const TIMEOUT = new Promise((resolve) => {
            timer = schedule(() => resolve(null), timeoutMs);
        });
        current = Promise.race([STATS, TIMEOUT])
            .then((stats) => {
                if (!isOpen()) {
                    last = undefined;
                    return unavailable();
                }
                return measure(stats);
            })
            .finally(() => {
                cancel(timer);
                current = undefined;
            });
        return current;
    }

    return Object.freeze({ sample });
}

function activePair(stats) {
    const SELECTED_IDS = new Set();
    const NOMINATED = [];
    for (const STAT of stats.values()) {
        if (STAT.type === 'transport' && typeof STAT.selectedCandidatePairId === 'string') {
            SELECTED_IDS.add(STAT.selectedCandidatePairId);
        }
        if (STAT.type === 'candidate-pair' && STAT.state === 'succeeded' && STAT.nominated === true) {
            NOMINATED.push(STAT);
        }
    }
    if (SELECTED_IDS.size > 0) {
        if (SELECTED_IDS.size !== 1) {
            return null;
        }
        const PAIR = stats.get(SELECTED_IDS.values().next().value);
        return PAIR?.type === 'candidate-pair' && PAIR.state === 'succeeded' ? PAIR : null;
    }
    return NOMINATED.length === 1 ? NOMINATED[0] : null;
}

const DIRECT_CANDIDATES = new Set(['host', 'srflx', 'prflx']);
function pairPath(stats, pair) {
    const LOCAL = stats.get(pair.localCandidateId)?.candidateType;
    const REMOTE = stats.get(pair.remoteCandidateId)?.candidateType;
    if (LOCAL === 'relay' || REMOTE === 'relay') {
        return 'relay';
    }
    return DIRECT_CANDIDATES.has(LOCAL) && DIRECT_CANDIDATES.has(REMOTE) ? 'direct' : 'unknown';
}
