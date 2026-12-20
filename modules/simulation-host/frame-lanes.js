// Render samples may be dropped. Commands and one-shot events must use a separate lane.
const LATEST = 0;
const SLOT_OFFSET = 1;
const NO_FRAME = -1;
const FREE = 0;
const BUSY = 1;

function assertLayout(frameBytes, slots) {
    if (!Number.isSafeInteger(frameBytes) || frameBytes < 1) {
        throw new RangeError('frameBytes must be a positive safe integer');
    }
    if (!Number.isSafeInteger(slots) || slots < 2 || slots > 64) {
        throw new RangeError('slots must be an integer between 2 and 64');
    }
    if (!Number.isSafeInteger(frameBytes * slots)) {
        throw new RangeError('frame storage exceeds safe integer range');
    }
}

/** Allocate a structured-cloneable lane for exactly one writer and one reader. */
export function createSharedFrameLane(frameBytes, slots = 3) {
    assertLayout(frameBytes, slots);
    const META = new Int32Array(
        new SharedArrayBuffer((slots + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT),
    );
    Atomics.store(META, LATEST, NO_FRAME);
    return {
        metadata: META.buffer,
        storage: new SharedArrayBuffer(frameBytes * slots),
        barriers: new SharedArrayBuffer(slots * Float64Array.BYTES_PER_ELEMENT),
        frameBytes,
        slots,
    };
}

function sharedViews(lane) {
    const {
        metadata: METADATA,
        storage: STORAGE,
        barriers: BARRIERS,
        frameBytes: FRAME_BYTES,
        slots: SLOTS,
    } = lane;
    assertLayout(FRAME_BYTES, SLOTS);
    if (
        typeof SharedArrayBuffer !== 'function' ||
        !(METADATA instanceof SharedArrayBuffer) ||
        !(STORAGE instanceof SharedArrayBuffer) ||
        !(BARRIERS instanceof SharedArrayBuffer) ||
        BARRIERS.byteLength !== SLOTS * Float64Array.BYTES_PER_ELEMENT ||
        METADATA.byteLength !== (SLOTS + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT ||
        STORAGE.byteLength !== FRAME_BYTES * SLOTS
    ) {
        throw new TypeError('Invalid shared frame lane storage');
    }
    return {
        meta: new Int32Array(METADATA),
        barriers: new Float64Array(BARRIERS),
        views: Array.from(
            { length: SLOTS },
            (_, slot) => new Uint8Array(STORAGE, slot * FRAME_BYTES, FRAME_BYTES),
        ),
    };
}

export function createSharedFrameWriter(lane) {
    const { meta: META, barriers: BARRIERS, views: VIEWS } = sharedViews(lane);
    let cursor = 0;
    let writing = false;
    return {
        /** The view is exclusively writable only during this synchronous callback. */
        publish(write, barrier = 0) {
            if (writing) {
                throw new Error('Cannot publish from a frame write callback');
            }
            for (let i = 0; i < VIEWS.length; i++) {
                const SLOT = (cursor + i) % VIEWS.length;
                if (Atomics.compareExchange(META, SLOT_OFFSET + SLOT, FREE, BUSY) !== FREE) {
                    continue;
                }
                cursor = (SLOT + 1) % VIEWS.length;
                writing = true;
                try {
                    write(VIEWS[SLOT]);
                } catch (error) {
                    Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
                    throw error;
                } finally {
                    writing = false;
                }
                // The exchange hands ownership to the mailbox and returns its previous
                // slot only if the reader did not already claim it via its own exchange.
                BARRIERS[SLOT] = barrier;
                const DISPLACED = Atomics.exchange(META, LATEST, SLOT);
                if (DISPLACED !== NO_FRAME) {
                    Atomics.store(META, SLOT_OFFSET + DISPLACED, FREE);
                }
                return true;
            }
            return false;
        },
    };
}

export function createSharedFrameReader(lane) {
    const { meta: META, barriers: BARRIERS, views: VIEWS } = sharedViews(lane);
    let reading = false;
    return {
        /** The view is read-only by contract; do not retain it after the callback. */
        read(visit, handledBarrier = 0) {
            if (reading) {
                throw new Error('Cannot read from a frame visit callback');
            }
            const SLOT = Atomics.exchange(META, LATEST, NO_FRAME);
            if (SLOT === NO_FRAME) {
                return false;
            }
            if (BARRIERS[SLOT] > handledBarrier) {
                // Keep the held sample if the worker did not publish a newer one
                // while it was claimed. Otherwise return only this owned slot.
                if (Atomics.compareExchange(META, LATEST, NO_FRAME, SLOT) !== NO_FRAME) {
                    Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
                }
                return false;
            }
            if (BARRIERS[SLOT] < handledBarrier) {
                Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
                return false;
            }
            reading = true;
            try {
                visit(VIEWS[SLOT]);
                return true;
            } finally {
                reading = false;
                Atomics.store(META, SLOT_OFFSET + SLOT, FREE);
            }
        },
    };
}

function assertFrame(buffer, frameBytes) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== frameBytes) {
        throw new TypeError('Invalid transferable frame buffer');
    }
}

export function createTransferFrameWriter(frameBytes, post, slots = 3) {
    assertLayout(frameBytes, slots);
    const AVAILABLE = Array.from({ length: slots }, () => new ArrayBuffer(frameBytes));
    let outstanding = 0;
    let writing = false;
    return {
        /** Write synchronously, then give ownership to post(buffer). */
        publish(write) {
            if (writing) {
                throw new Error('Cannot publish from a frame write callback');
            }
            const BUFFER = AVAILABLE.pop();
            if (!BUFFER) {
                return false;
            }
            writing = true;
            try {
                write(new Uint8Array(BUFFER));
            } catch (error) {
                AVAILABLE.push(BUFFER);
                throw error;
            } finally {
                writing = false;
            }
            outstanding++;
            try {
                // The adapter dispatches exactly once; if it throws, it must not
                // already have delivered or recycled the buffer.
                post(BUFFER);
            } catch (error) {
                outstanding--;
                AVAILABLE.push(
                    BUFFER.byteLength === frameBytes ? BUFFER : new ArrayBuffer(frameBytes),
                );
                throw error;
            }
            return true;
        },
        /** Return a buffer once, after the reader has finished with it. */
        release(buffer) {
            assertFrame(buffer, frameBytes);
            if (!outstanding || AVAILABLE.includes(buffer)) {
                throw new Error('Unexpected frame buffer return');
            }
            outstanding--;
            AVAILABLE.push(buffer);
        },
    };
}

export function createTransferFrameReader(frameBytes, recycle) {
    assertLayout(frameBytes, 2);
    let latest = null;
    let latestBoundary = 0;
    let reading = false;
    let closed = false;
    return {
        receive(buffer, boundary = 0) {
            assertFrame(buffer, frameBytes);
            if (closed) {
                recycle(buffer);
                return;
            }
            const DISPLACED = latest;
            latest = buffer;
            latestBoundary = boundary;
            if (DISPLACED) {
                recycle(DISPLACED);
            }
        },
        /** The view is read-only by contract; do not retain it after the callback. */
        read(visit, handledBoundary = 0) {
            if (reading) {
                throw new Error('Cannot read from a frame visit callback');
            }
            const BUFFER = latest;
            if (!BUFFER) {
                return false;
            }
            if (latestBoundary > handledBoundary) {
                return false;
            }
            latest = null;
            if (latestBoundary < handledBoundary) {
                recycle(BUFFER);
                return false;
            }
            reading = true;
            try {
                visit(new Uint8Array(BUFFER));
                return true;
            } finally {
                reading = false;
                recycle(BUFFER);
            }
        },
        close() {
            closed = true;
            const BUFFER = latest;
            latest = null;
            if (BUFFER) {
                recycle(BUFFER);
            }
        },
    };
}
