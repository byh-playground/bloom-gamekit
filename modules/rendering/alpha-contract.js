// Alpha and frame contract shared by every rendering entrance.
//
// Animation math routinely overshoots alpha slightly (a fade computed as
// 0.85 * (1 - k * 0.45) with a negative progress k yields 1.01). CSS clamps
// alpha instead of rejecting it, so a finite alpha outside [0,1] is clamped
// here too; only NaN/Infinity still throw, because those mean the caller's
// math is broken in a way clamping cannot repair. RGB stays linear radiance
// and may exceed 1 for HDR bloom; negative RGB still throws.
//
// Clamping must not hide the bug from the game, so every clamp is counted
// and, in dev mode, warned about once per entrance with a stack trace that
// points at the caller. Production stays silent but keeps counting, so a
// game can surface renderingContractStats() in its own diagnostics. Strict
// mode restores the old throw for development and contract tests.
//
// A frame left open by a drawing throw is recovered the same way: the next
// beginFrame closes it, counts the recovery, and warns once in dev mode,
// instead of every later beginFrame throwing and the screen staying black.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '']);
let strict = false;
let dev =
    typeof location === 'object' &&
    location !== null &&
    (location.protocol === 'file:' || LOCAL_HOSTS.has(location.hostname));
const COUNTERS = {
    alphaClamps: 0,
    frameRecoveries: 0,
};
const WARNED = new Set();

/**
 * Configures the rendering contract. `strict: true` makes alpha overshoot
 * and an unclosed frame throw again (development and contract tests).
 * `dev: true` warns once per entrance when a clamp or recovery happens;
 * it defaults on for file:// and localhost pages and off elsewhere.
 */
export function configureRenderingContract({ strict: nextStrict, dev: nextDev } = {}) {
    if (nextStrict !== undefined) {
        strict = Boolean(nextStrict);
    }
    if (nextDev !== undefined) {
        dev = Boolean(nextDev);
    }
    return renderingContractStats();
}

/** Counts of absorbed contract violations, plus the current mode. */
export function renderingContractStats() {
    return {
        alphaClamps: COUNTERS.alphaClamps,
        frameRecoveries: COUNTERS.frameRecoveries,
        strict,
        dev,
    };
}

function warnOnce(key, message) {
    if (!dev || WARNED.has(key)) {
        return;
    }
    WARNED.add(key);
    console.warn(`[GameKit rendering] ${message}`, new Error().stack);
}

/**
 * Clamps a finite alpha to [0,1], counting and (in dev) warning once per
 * entrance. Throws for NaN/Infinity, and for any overshoot in strict mode.
 */
export function clampAlpha(value, site) {
    if (!Number.isFinite(value)) {
        throw new TypeError(`${site} alpha must be finite`);
    }
    if (value >= 0 && value <= 1) {
        return value;
    }
    if (strict) {
        throw new RangeError(`${site} alpha must be in [0,1] (strict rendering contract)`);
    }
    COUNTERS.alphaClamps++;
    const CLAMPED = value < 0 ? 0 : 1;
    warnOnce(
        `alpha:${site}`,
        `${site} alpha ${value} is outside [0,1] and was clamped to ${CLAMPED}. ` +
            'Fix the caller math; enable strict mode with configureRenderingContract({ strict: true }) to throw instead.',
    );
    return CLAMPED;
}

/**
 * Validates an RGBA paint value: finite RGB >= 0 (linear radiance, may
 * exceed 1) and a finite alpha, clamped to [0,1]. Returns the input
 * unchanged when already valid, otherwise a clamped copy; the caller's
 * array is never mutated.
 */
export function clampRgba(value, site) {
    if (!value || value.length !== 4) {
        throw new TypeError(`${site} requires finite RGB >= 0 and a finite alpha`);
    }
    for (let i = 0; i < 3; i++) {
        if (!Number.isFinite(value[i]) || value[i] < 0) {
            throw new TypeError(`${site} requires finite RGB >= 0 and a finite alpha`);
        }
    }
    const ALPHA = clampAlpha(value[3], site);
    return ALPHA === value[3] ? value : [value[0], value[1], value[2], ALPHA];
}

/**
 * Records that beginFrame recovered a frame left open by a drawing throw.
 * Throws the old error in strict mode instead of recovering.
 */
export function noteFrameRecovery(site) {
    if (strict) {
        throw new Error('endFrame is required before beginFrame (strict rendering contract)');
    }
    COUNTERS.frameRecoveries++;
    warnOnce(
        `frame:${site}`,
        `${site} beginFrame recovered a frame left open by an earlier drawing error. ` +
            'The frame that threw was discarded; fix the drawing error. ' +
            'Enable strict mode with configureRenderingContract({ strict: true }) to throw instead.',
    );
}
