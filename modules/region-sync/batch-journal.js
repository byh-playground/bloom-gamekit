// A catch-up window retains only complete, authoritative wire batches in one epoch.
export function createRegionBatchJournal(...args) {
    return new RegionBatchJournal().open(...args);
}
class RegionBatchJournal {
    #maxTicks;
    #maxPackets;
    #maxBytes;
    #groupId;
    #epoch;
    #entries;
    #throughTick;
    #retainedBytes;
    open({ group, maxTicks = 120, maxPackets = 120, maxBytes = 2 * 1024 * 1024 } = {}) {
        const OWNER = this;
        this.#maxTicks = maxTicks;
        this.#maxPackets = maxPackets;
        this.#maxBytes = maxBytes;

        if (
            typeof group?.id !== 'string' ||
            !group.id.length ||
            !Number.isSafeInteger(group.epoch) ||
            group.epoch < 0 ||
            ![this.#maxTicks, this.#maxPackets, this.#maxBytes].every(
                (limit) => Number.isSafeInteger(limit) && limit > 0,
            )
        ) {
            throw new RangeError('Invalid region batch journal configuration');
        }
        const { id: GROUP_ID, epoch: EPOCH } = group;
        this.#groupId = GROUP_ID;
        this.#epoch = EPOCH;
        this.#entries = [];
        this.#throughTick = null;
        this.#retainedBytes = 0;

        return Object.freeze({
            get throughTick() {
                return OWNER.#throughTick;
            },
            get oldestTick() {
                return OWNER.#entries[0]?.fromTick ?? OWNER.#throughTick;
            },
            append: this.#append,
            readFrom: this.#readFrom,
        });
    }
    #append = (packet, bytes) => {
        if (
            packet?.groupId !== this.#groupId ||
            packet.epoch !== this.#epoch ||
            !Number.isSafeInteger(packet.fromTick) ||
            packet.fromTick < 0 ||
            !Number.isSafeInteger(packet.toTick) ||
            packet.toTick <= packet.fromTick ||
            (this.#throughTick !== null && packet.fromTick !== this.#throughTick)
        ) {
            throw new RangeError('Noncontiguous region batch journal append');
        }
        if (!(bytes instanceof Uint8Array) || !bytes.byteLength) {
            throw new TypeError('Invalid region batch journal bytes');
        }
        const { fromTick: FROM_TICK, toTick: TO_TICK } = packet;
        this.#throughTick = TO_TICK;
        if (bytes.byteLength > this.#maxBytes || TO_TICK - FROM_TICK > this.#maxTicks) {
            // The complete range cannot be replayed, including entries before this gap.
            this.#entries.length = 0;
            this.#retainedBytes = 0;
            return;
        }
        this.#entries.push({ fromTick: FROM_TICK, toTick: TO_TICK, bytes: Uint8Array.from(bytes) });
        this.#retainedBytes += bytes.byteLength;
        while (
            this.#entries.length > this.#maxPackets ||
            this.#retainedBytes > this.#maxBytes ||
            TO_TICK - this.#entries[0].fromTick > this.#maxTicks
        ) {
            this.#retainedBytes -= this.#entries.shift().bytes.byteLength;
        }
    };
    #readFrom = (tick) => {
        if (!Number.isSafeInteger(tick) || tick < 0) {
            throw new RangeError('Invalid region replay tick');
        }
        if (tick === this.#throughTick) {
            return [];
        }
        const FIRST = this.#entries.findIndex((entry) => entry.fromTick <= tick && tick < entry.toTick);
        // No states before the retained window, after the watermark or before the first append.
        return FIRST === -1 ? null : this.#entries.slice(FIRST).map((entry) => Uint8Array.from(entry.bytes));
    };
}
