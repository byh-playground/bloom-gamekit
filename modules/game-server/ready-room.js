/**
 * Server-owned readiness for a group that entered together. The caller schedules
 * start() using remainingMs. A stale timer cannot start a cancelled countdown.
 */
export function createReadyRoom({ members, countdownMs = 3000, now = Date.now }) {
    if (!Array.isArray(members) || !members.length || members.some((id) => typeof id !== 'string' || !id.trim())) {
        throw new TypeError('Expected non-empty member IDs');
    }
    const MEMBERS = new Set(members);
    if (MEMBERS.size !== members.length || MEMBERS.has(undefined)) {
        throw new TypeError('Expected unique member IDs');
    }
    if (!Number.isFinite(countdownMs) || countdownMs < 0 || typeof now !== 'function') {
        throw new TypeError('Invalid readiness clock');
    }

    const READY = new Set();
    let deadlineMs = null;
    let started = false;

    function refresh() {
        deadlineMs = !started && MEMBERS.size >= 2 && READY.size === MEMBERS.size ? now() + countdownMs : null;
    }

    function unready(id) {
        if (started || !READY.delete(id)) {
            return false;
        }
        deadlineMs = null;
        return true;
    }

    return {
        toggle(id) {
            if (started || !MEMBERS.has(id)) {
                return false;
            }
            if (READY.has(id)) {
                return unready(id);
            }
            READY.add(id);
            refresh();
            return true;
        },
        unready,
        leave(id) {
            if (!MEMBERS.delete(id)) {
                return false;
            }
            READY.delete(id);
            refresh();
            return true;
        },
        reset() {
            READY.clear();
            started = false;
            deadlineMs = null;
        },
        snapshot() {
            return {
                members: [...MEMBERS],
                ready: [...READY],
                remainingMs: deadlineMs === null ? null : Math.max(0, deadlineMs - now()),
            };
        },
        start() {
            if (deadlineMs === null || !(now() >= deadlineMs)) {
                return false;
            }
            started = true;
            deadlineMs = null;
            return true;
        },
    };
}
