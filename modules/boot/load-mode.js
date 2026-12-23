// Load modes: who waits for whom.
//
// 'full' is the path the player is waiting on (starting a game, opening the
// showcase): it starts immediately. 'idle' is background preparation
// (approach preload, showcase demo preparation): it starts only when the
// frame has spare capacity, so its load peak does not stack onto walking or
// rendering. The loading module owns the timing; callers only declare a mode.
//
// Promotion: a full request for work that is still waiting idle starts it
// now. Work that already started is never interrupted or replayed. An idle
// wait can be cancelled before it starts; a started load cannot.
export const LOAD_MODES = Object.freeze(['full', 'idle']);

export function normalizeLoadMode(mode, fallback = 'full') {
    const RESOLVED = mode ?? fallback;
    if (!LOAD_MODES.includes(RESOLVED)) {
        throw new TypeError(`Expected a load mode of ${LOAD_MODES.join(' or ')}`);
    }
    return RESOLVED;
}

// Schedule `start` under `mode`. Returns the load promise plus promote()
// (idle wait -> start now) and cancel() (drop an idle wait that has not
// started; returns whether it cancelled).
export function scheduleLoad(mode, start) {
    const RESOLVED = normalizeLoadMode(mode);
    if (typeof start !== 'function') {
        throw new TypeError('Expected a load start function');
    }
    let started = false;
    let cancelled = false;
    let idleId = null;
    let timer = null;
    let resolvePromise;
    let rejectPromise;
    const PROMISE = new Promise((resolve, reject) => {
        resolvePromise = resolve;
        rejectPromise = reject;
    });
    function clearWait() {
        if (idleId !== null && typeof cancelIdleCallback === 'function') {
            cancelIdleCallback(idleId);
        }
        idleId = null;
        clearTimeout(timer);
        timer = null;
    }
    function begin() {
        if (started || cancelled) {
            return;
        }
        started = true;
        clearWait();
        Promise.resolve().then(start).then(resolvePromise, rejectPromise);
    }
    if (RESOLVED === 'full') {
        begin();
    } else if (typeof requestIdleCallback === 'function') {
        // The timeout caps the wait so preparation still finishes while the
        // player walks, even on a busy frame budget.
        idleId = requestIdleCallback(begin, { timeout: 1500 });
    } else {
        timer = setTimeout(begin, 100);
    }
    return Object.freeze({
        promise: PROMISE,
        get started() {
            return started;
        },
        promote() {
            begin();
        },
        cancel() {
            if (started || cancelled) {
                return false;
            }
            cancelled = true;
            clearWait();
            rejectPromise(new DOMException('Idle load cancelled', 'AbortError'));
            return true;
        },
    });
}
