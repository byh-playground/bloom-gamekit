// A catch-up window retains only complete, authoritative wire batches in one epoch.
export function createRegionBatchJournal({
    group,
    maxTicks = 120,
    maxPackets = 120,
    maxBytes = 2 * 1024 * 1024,
} = {}) {
    if (
        typeof group?.id !== 'string' ||
        !group.id.length ||
        !Number.isSafeInteger(group.epoch) ||
        group.epoch < 0 ||
        ![maxTicks, maxPackets, maxBytes].every((limit) => Number.isSafeInteger(limit) && limit > 0)
    ) {
        throw new RangeError('Invalid region batch journal configuration');
    }
    const { id: GROUP_ID, epoch: EPOCH } = group;
    const ENTRIES = [];
    let throughTick = null;
    let retainedBytes = 0;

    return Object.freeze({
        get throughTick() {
            return throughTick;
        },
        get oldestTick() {
            return ENTRIES[0]?.fromTick ?? throughTick;
        },
        append(packet, bytes) {
            if (
                packet?.groupId !== GROUP_ID ||
                packet.epoch !== EPOCH ||
                !Number.isSafeInteger(packet.fromTick) ||
                packet.fromTick < 0 ||
                !Number.isSafeInteger(packet.toTick) ||
                packet.toTick <= packet.fromTick ||
                (throughTick !== null && packet.fromTick !== throughTick)
            ) {
                throw new RangeError('Noncontiguous region batch journal append');
            }
            if (!(bytes instanceof Uint8Array) || !bytes.byteLength) {
                throw new TypeError('Invalid region batch journal bytes');
            }
            const { fromTick: FROM_TICK, toTick: TO_TICK } = packet;
            throughTick = TO_TICK;
            if (bytes.byteLength > maxBytes || TO_TICK - FROM_TICK > maxTicks) {
                // The complete range cannot be replayed, including entries before this gap.
                ENTRIES.length = 0;
                retainedBytes = 0;
                return;
            }
            ENTRIES.push({ fromTick: FROM_TICK, toTick: TO_TICK, bytes: Uint8Array.from(bytes) });
            retainedBytes += bytes.byteLength;
            while (
                ENTRIES.length > maxPackets ||
                retainedBytes > maxBytes ||
                TO_TICK - ENTRIES[0].fromTick > maxTicks
            ) {
                retainedBytes -= ENTRIES.shift().bytes.byteLength;
            }
        },
        readFrom(tick) {
            if (!Number.isSafeInteger(tick) || tick < 0) {
                throw new RangeError('Invalid region replay tick');
            }
            if (tick === throughTick) {
                return [];
            }
            const FIRST = ENTRIES.findIndex(
                (entry) => entry.fromTick <= tick && tick < entry.toTick,
            );
            // No states before the retained window, after the watermark or before the first append.
            return FIRST === -1
                ? null
                : ENTRIES.slice(FIRST).map((entry) => Uint8Array.from(entry.bytes));
        },
    });
}
