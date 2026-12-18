import { createRegionHostAuthority } from '../region-sync/host-authority.js';

const DELETED = Symbol('deleted');

/** Each instance belongs to one live room. Losing the room process loses its journal. */
export function createMemoryRegionHostAuthority(options) {
    const JOURNAL = new Map();
    let pending = Promise.resolve();
    return createRegionHostAuthority({
        ...options,
        transaction(operation) {
            const RESULT = pending.then(async () => {
                const WRITES = new Map();
                const VALUE = await operation({
                    get(key) {
                        const ENTRY = WRITES.has(key) ? WRITES.get(key) : JOURNAL.get(key);
                        return ENTRY === DELETED ? undefined : structuredClone(ENTRY);
                    },
                    put(key, entry) {
                        WRITES.set(key, structuredClone(entry));
                    },
                    delete(key) {
                        WRITES.set(key, DELETED);
                    },
                });
                for (const [KEY, ENTRY] of WRITES) {
                    if (ENTRY === DELETED) {
                        JOURNAL.delete(KEY);
                    } else {
                        JOURNAL.set(KEY, ENTRY);
                    }
                }
                return VALUE;
            });
            pending = RESULT.catch(() => {});
            return RESULT;
        },
    });
}
