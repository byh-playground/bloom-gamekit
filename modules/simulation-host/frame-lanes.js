// Render samples may be dropped. Commands and one-shot events must use a separate lane.
const LATEST = 0;
const SLOT_OFFSET = 1;
const NO_FRAME = -1;
const FREE = 0;
const BUSY = 1;

export class FrameLane {
    static assertLayout(frameBytes, slots) {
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
    static createShared(frameBytes, slots = 3) {
        FrameLane.assertLayout(frameBytes, slots);
        const META = new Int32Array(new SharedArrayBuffer((slots + SLOT_OFFSET) * Int32Array.BYTES_PER_ELEMENT));
        Atomics.store(META, LATEST, NO_FRAME);
        return {
            metadata: META.buffer,
            storage: new SharedArrayBuffer(frameBytes * slots),
            barriers: new SharedArrayBuffer(slots * Float64Array.BYTES_PER_ELEMENT),
            frameBytes,
            slots,
        };
    }

    static sharedViews(lane) {
        const {
            metadata: METADATA,
            storage: STORAGE,
            barriers: BARRIERS,
            frameBytes: FRAME_BYTES,
            slots: SLOTS,
        } = lane;
        FrameLane.assertLayout(FRAME_BYTES, SLOTS);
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
            views: Array.from({ length: SLOTS }, (_, slot) => new Uint8Array(STORAGE, slot * FRAME_BYTES, FRAME_BYTES)),
        };
    }

    static assertFrame(buffer, frameBytes) {
        if (!(buffer instanceof ArrayBuffer) || buffer.byteLength !== frameBytes) {
            throw new TypeError('Invalid transferable frame buffer');
        }
    }
}
export class SharedFrameWriter {
    #slots;
    #cursor = 0;
    #writing = false;
    constructor(lane) {
        this.#slots = FrameLane.sharedViews(lane);
    }

    /** The view is exclusively writable only during this synchronous callback. */
    publish = (write, barrier = 0) => {
        if (this.#writing) {
            throw new Error('Cannot publish from a frame write callback');
        }
        for (let i = 0; i < this.#slots.views.length; i++) {
            const SLOT = (this.#cursor + i) % this.#slots.views.length;
            if (Atomics.compareExchange(this.#slots.meta, SLOT_OFFSET + SLOT, FREE, BUSY) !== FREE) {
                continue;
            }
            this.#cursor = (SLOT + 1) % this.#slots.views.length;
            this.#writing = true;
            try {
                write(this.#slots.views[SLOT]);
            } catch (error) {
                Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
                throw error;
            } finally {
                this.#writing = false;
            }
            // The exchange hands ownership to the mailbox and returns its previous
            // slot only if the reader did not already claim it via its own exchange.
            this.#slots.barriers[SLOT] = barrier;
            const DISPLACED = Atomics.exchange(this.#slots.meta, LATEST, SLOT);
            if (DISPLACED !== NO_FRAME) {
                Atomics.store(this.#slots.meta, SLOT_OFFSET + DISPLACED, FREE);
            }
            return true;
        }
        return false;
    };
}
export class SharedFrameReader {
    #slots;
    #reading = false;
    constructor(lane) {
        this.#slots = FrameLane.sharedViews(lane);
    }

    /** The view is read-only by contract; do not retain it after the callback. */
    read = (visit, handledBarrier = 0) => {
        if (this.#reading) {
            throw new Error('Cannot read from a frame visit callback');
        }
        const SLOT = Atomics.exchange(this.#slots.meta, LATEST, NO_FRAME);
        if (SLOT === NO_FRAME) {
            return false;
        }
        if (this.#slots.barriers[SLOT] > handledBarrier) {
            // Keep the held sample if the worker did not publish a newer one
            // while it was claimed. Otherwise return only this owned slot.
            if (Atomics.compareExchange(this.#slots.meta, LATEST, NO_FRAME, SLOT) !== NO_FRAME) {
                Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
            }
            return false;
        }
        if (this.#slots.barriers[SLOT] < handledBarrier) {
            Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
            return false;
        }
        this.#reading = true;
        try {
            visit(this.#slots.views[SLOT]);
            return true;
        } finally {
            this.#reading = false;
            Atomics.store(this.#slots.meta, SLOT_OFFSET + SLOT, FREE);
        }
    };
}
export class TransferFrameWriter {
    #available;
    #post;
    #frameBytes;
    #outstanding = 0;
    #writing = false;
    constructor(frameBytes, post, slots = 3) {
        FrameLane.assertLayout(frameBytes, slots);
        this.#frameBytes = frameBytes;
        this.#post = (buffer) => post(buffer);
        this.#available = Array.from({ length: slots }, () => new ArrayBuffer(frameBytes));
    }

    /** Write synchronously, then give ownership to post(buffer). */
    publish = (write) => {
        if (this.#writing) {
            throw new Error('Cannot publish from a frame write callback');
        }
        const BUFFER = this.#available.pop();
        if (!BUFFER) {
            return false;
        }
        this.#writing = true;
        try {
            write(new Uint8Array(BUFFER));
        } catch (error) {
            this.#available.push(BUFFER);
            throw error;
        } finally {
            this.#writing = false;
        }
        this.#outstanding++;
        try {
            // The adapter dispatches exactly once; if it throws, it must not
            // already have delivered or recycled the buffer.
            this.#post(BUFFER);
        } catch (error) {
            this.#outstanding--;
            this.#available.push(BUFFER.byteLength === this.#frameBytes ? BUFFER : new ArrayBuffer(this.#frameBytes));
            throw error;
        }
        return true;
    };
    /** Return a buffer once, after the reader has finished with it. */
    release = (buffer) => {
        FrameLane.assertFrame(buffer, this.#frameBytes);
        if (!this.#outstanding || this.#available.includes(buffer)) {
            throw new Error('Unexpected frame buffer return');
        }
        this.#outstanding--;
        this.#available.push(buffer);
    };
}
export class TransferFrameReader {
    #frameBytes;
    #recycle;
    #latest = null;
    #latestBoundary = 0;
    #reading = false;
    #closed = false;
    constructor(frameBytes, recycle) {
        FrameLane.assertLayout(frameBytes, 2);
        this.#frameBytes = frameBytes;
        this.#recycle = (buffer) => recycle(buffer);
    }

    receive = (buffer, boundary = 0) => {
        FrameLane.assertFrame(buffer, this.#frameBytes);
        if (this.#closed) {
            this.#recycle(buffer);
            return;
        }
        const DISPLACED = this.#latest;
        this.#latest = buffer;
        this.#latestBoundary = boundary;
        if (DISPLACED) {
            this.#recycle(DISPLACED);
        }
    };
    /** The view is read-only by contract; do not retain it after the callback. */
    read = (visit, handledBoundary = 0) => {
        if (this.#reading) {
            throw new Error('Cannot read from a frame visit callback');
        }
        const BUFFER = this.#latest;
        if (!BUFFER) {
            return false;
        }
        if (this.#latestBoundary > handledBoundary) {
            return false;
        }
        this.#latest = null;
        if (this.#latestBoundary < handledBoundary) {
            this.#recycle(BUFFER);
            return false;
        }
        this.#reading = true;
        try {
            visit(new Uint8Array(BUFFER));
            return true;
        } finally {
            this.#reading = false;
            this.#recycle(BUFFER);
        }
    };
    close = () => {
        this.#closed = true;
        const BUFFER = this.#latest;
        this.#latest = null;
        if (BUFFER) {
            this.#recycle(BUFFER);
        }
    };
}
