import { createRegionHostAuthority } from '../../../region-sync/host-authority.js';

/**
 * Instantiate inside the Durable Object that exclusively owns this match. The
 * existing room admission layer must authenticate peers before calling the core.
 * No public unauthenticated control endpoint is registered by this adapter.
 */
export function createCloudflareRegionHostAuthority(storage, options) {
    if (typeof storage?.transaction !== 'function') {
        throw new TypeError('Durable Object transactional storage is required');
    }
    return createRegionHostAuthority({ ...options, transaction: (operation) => storage.transaction(operation) });
}
