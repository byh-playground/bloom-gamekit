// Restore is caller owned; both authority protocols replay the same fixed tick boundaries.
export function replayTicks(from, target, step) {
    for (let tick = from; tick < target; tick++) {
        step(tick);
    }
}
