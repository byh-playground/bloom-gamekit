// The same object returned to gameplay supplies its warm-up work. Sample scopes
// keep transient scene objects alive through the caller's real render passes.
export class PreloadRegistry {
    #entries = new Map();
    #phase = 'collecting';

    register(id, resource, { sample, prepare } = {}) {
        if (this.#phase !== 'collecting') {
            throw new Error(`Preload registration closed: ${id}`);
        }
        if (this.#entries.has(id)) {
            throw new Error(`Duplicate preload resource: ${id}`);
        }
        if (!sample && !prepare) {
            throw new Error(`Missing preload work: ${id}`);
        }
        this.#entries.set(id, { resource, sample, prepare });
        return resource;
    }

    async prepare(draw) {
        if (this.#phase !== 'collecting') {
            throw new Error('Preload already started');
        }
        this.#phase = 'preparing';
        const ENTRIES = [...this.#entries.values()];
        const SAMPLED_DRAW = ENTRIES.reduceRight(
            (next, { resource, sample }) => (sample ? () => sample(resource, next) : next),
            draw,
        );
        try {
            await SAMPLED_DRAW();
            for (const ENTRY of ENTRIES) {
                await ENTRY.prepare?.(ENTRY.resource);
            }
            this.#phase = 'ready';
        } catch (error) {
            this.#phase = 'failed';
            throw error;
        } finally {
            this.#entries.clear();
        }
    }
}
