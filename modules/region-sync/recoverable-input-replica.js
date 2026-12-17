import { createRegionInputReplica } from './core.js';

/**
 * Advances one world over the immutable Worker journal. The read capability must be
 * authenticated as the room authority; speculative peer traffic must not call this API.
 * An epoch change never resets the game world or jumps a missing input range.
 */
export function createRecoverableRegionInputReplica({ roomId, tick, readBatch, step, options } = {}) {
    if (typeof roomId !== 'string' || !roomId || !Number.isSafeInteger(tick) || tick < 0) {
        throw new TypeError('A region and verified checkpoint cursor are required');
    }
    if (typeof readBatch !== 'function' || typeof step !== 'function') {
        throw new TypeError('An authority journal reader and a world step are required');
    }

    let replica;
    let reading;
    let failed = false;
    let next = tick;
    let closed = false;

    return Object.freeze({
        get tick() {
            return next;
        },
        get epoch() {
            return replica?.group.epoch ?? null;
        },
        get failed() {
            return failed;
        },
        readNext() {
            if (closed || failed) {
                return Promise.resolve(0);
            }
            if (reading) {
                return reading;
            }
            reading = Promise.resolve()
                .then(() => readBatch(next))
                .then((record) => {
                    if (closed || !record) {
                        return 0;
                    }
                    const { group: GROUP, packet: PACKET } = record;
                    if (
                        GROUP?.id !== roomId ||
                        PACKET?.groupId !== roomId ||
                        GROUP.epoch !== PACKET.epoch ||
                        PACKET.fromTick !== next ||
                        GROUP.epoch < (replica?.group.epoch ?? 0)
                    ) {
                        failed = true;
                        throw new RangeError('Region authority returned a discontinuous range');
                    }
                    try {
                        if (replica?.group.epoch !== GROUP.epoch) {
                            replica = createRegionInputReplica({ group: GROUP, tick: next, step, options });
                        }
                        if (!replica.receive(GROUP.hostId, PACKET)) {
                            throw new Error('Region authority range rejected');
                        }
                        const COUNT = replica.advance(PACKET.toTick, PACKET.toTick - PACKET.fromTick);
                        next = replica.tick;
                        return COUNT;
                    } catch (error) {
                        failed = true;
                        throw error;
                    }
                })
                .finally(() => {
                    reading = undefined;
                });
            return reading;
        },
        dispose() {
            closed = true;
        },
    });
}
