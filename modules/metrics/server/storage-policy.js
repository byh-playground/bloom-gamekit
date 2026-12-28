// DEV-043. All thresholds are decimal bytes. Never take the policy from a game request.

class StoragePolicy {
    static storageState(bytes, previous = {}, policy = STORAGE_POLICY) {
        if (!Number.isSafeInteger(bytes) || bytes < 0) {
            throw new RangeError('D1 did not provide a usable database size');
        }
        const ACTIVE = bytes > policy.targetBytes;
        const CLEANING = ACTIVE && (bytes >= policy.cleanupBytes || Boolean(previous.cleaning || previous.paused));
        const PAUSED = ACTIVE && (bytes >= policy.emergencyBytes || Boolean(previous.paused));
        const STATUS = PAUSED
            ? 'emergency'
            : CLEANING
              ? 'cleanup'
              : bytes >= policy.warningBytes
                ? 'warning'
                : 'normal';
        return { cleaning: CLEANING, paused: PAUSED, status: STATUS };
    }

    static storageDay(now) {
        return Math.floor((now + 9 * 3600000) / DAY_MS);
    }

    static storageTrend(samples, now, bytes, policy = STORAGE_POLICY) {
        const TODAY = StoragePolicy.storageDay(now);
        const CHANGE = (days) => {
            const BASE = samples.find((item) => item.day === TODAY - days);
            return BASE ? bytes - BASE.usedBytes : null;
        };
        const CHANGE7 = CHANGE(7);
        const CHANGE30 = CHANGE(30);
        const DAYS = (limit) => (bytes >= limit ? 0 : CHANGE7 > 0 ? Math.ceil(((limit - bytes) * 7) / CHANGE7) : null);
        return {
            change7Bytes: CHANGE7,
            change30Bytes: CHANGE30,
            daysToCleanup: DAYS(policy.cleanupBytes),
            daysToLimit: DAYS(policy.limitBytes),
        };
    }
}
const STORAGE_STATE = StoragePolicy.storageState;
const STORAGE_DAY = StoragePolicy.storageDay;
const STORAGE_TREND = StoragePolicy.storageTrend;
export { STORAGE_STATE as storageState, STORAGE_DAY as storageDay, STORAGE_TREND as storageTrend };
export const STORAGE_POLICY = Object.freeze({
    limitBytes: 500000000,
    warningBytes: 300000000,
    cleanupBytes: 400000000,
    targetBytes: 350000000,
    emergencyBytes: 450000000,
    retentionDays: 30,
    sampleDays: 91,
    cleanupHistoryDays: 90,
    intervalMinutes: 15,
});

const DAY_MS = 86400000;
