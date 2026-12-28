import { seedScout } from '../seed-scout.compiled.js';
import { createVectorActor } from '../index.js';

class SeedScout {
    static createSeedScout(context, options) {
        return createVectorActor(context, seedScout, options);
    }
}
const CREATE_SEED_SCOUT = SeedScout.createSeedScout;
export { CREATE_SEED_SCOUT as createSeedScout };
const SEED_SCOUT_METADATA = seedScout.metadata;

/** Example-only helper for the bundled Seed Scout SVG. */
export { SEED_SCOUT_METADATA as seedScoutMetadata };
