// A new explicit session is required to replenish a spent recovery attempt.
export function createSingleRegionRecovery({
    timeoutMs,
    onTimeout,
    schedule = setTimeout,
    cancel = clearTimeout,
}) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || typeof onTimeout !== 'function') {
        throw new TypeError('Invalid region recovery policy');
    }
    let used = false;
    let pending = false;
    let timer;
    function finish() {
        if (!pending) {
            return;
        }
        pending = false;
        cancel(timer);
        timer = undefined;
    }
    return Object.freeze({
        get pending() {
            return pending;
        },
        begin() {
            if (used) {
                return false;
            }
            used = true;
            pending = true;
            timer = schedule(() => {
                if (!pending) {
                    return;
                }
                pending = false;
                timer = undefined;
                onTimeout();
            }, timeoutMs);
            return true;
        },
        finish,
    });
}
