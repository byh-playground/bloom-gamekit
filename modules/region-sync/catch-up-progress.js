class CatchUpProgress {
    /**
     * Measure replay of a fixed, already sealed tick range. All three values are
     * next-to-execute tick boundaries, not estimates of network or decode time.
     * Keep the original range while new live batches arrive.
     * @returns {{completedTicks: number, totalTicks: number, fraction: number} | null}
     */
    static getRegionCatchUpProgress({ startTick, appliedTick, targetTick }) {
        if (
            ![startTick, appliedTick, targetTick].every((tick) => Number.isSafeInteger(tick) && tick >= 0) ||
            targetTick <= startTick
        ) {
            return null;
        }
        const TOTAL_TICKS = targetTick - startTick;
        const COMPLETED_TICKS = Math.max(0, Math.min(TOTAL_TICKS, appliedTick - startTick));
        return { completedTicks: COMPLETED_TICKS, totalTicks: TOTAL_TICKS, fraction: COMPLETED_TICKS / TOTAL_TICKS };
    }
}
const GET_REGION_CATCH_UP_PROGRESS = CatchUpProgress.getRegionCatchUpProgress;
export { GET_REGION_CATCH_UP_PROGRESS as getRegionCatchUpProgress };
