class ReplayTicks {
    // Restore is caller owned; both authority protocols replay the same fixed tick boundaries.
    static replayTicks(from, target, step) {
        for (let tick = from; tick < target; tick++) {
            step(tick);
        }
    }
}
const REPLAY_TICKS = ReplayTicks.replayTicks;
export { REPLAY_TICKS as replayTicks };
