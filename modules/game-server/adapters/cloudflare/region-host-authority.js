import { createRegionHostAuthority } from '../../../region-sync/host-authority.js';

/**
 * Instantiate inside the Durable Object that exclusively owns this match. The
 * existing room admission layer must authenticate peers before calling the core.
 * No public unauthenticated control endpoint is registered by this adapter.
 */
export function createCloudflareRegionHostAuthority(storage, { storageNamespace, ...options } = {}) {
    if (typeof storage?.transaction !== 'function') {
        throw new TypeError('Durable Object transactional storage is required');
    }
    if (
        storageNamespace !== undefined &&
        (typeof storageNamespace !== 'string' || !/^[\w-]{1,128}$/.test(storageNamespace))
    ) {
        throw new TypeError('Invalid region authority storage namespace');
    }
    return createRegionHostAuthority({
        ...options,
        transaction: (operation) =>
            storage.transaction((txn) => {
                if (storageNamespace === undefined) {
                    return operation(txn);
                }
                // Existing Durable Object rooms can host successive raids. A new
                // immutable raid id must never continue another raid’s journal.
                const PREFIX = 'raid:' + storageNamespace + ':';
                return operation({
                    get: (key) => txn.get(PREFIX + key),
                    put: (key, value) => txn.put(PREFIX + key, value),
                    delete: (key) => txn.delete(PREFIX + key),
                });
            }),
    });
}
