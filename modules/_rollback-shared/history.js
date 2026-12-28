class History {
    static assertStateBudget(next, maxBytes, snapshotBytes) {
        if (next > maxBytes) {
            throw Object.assign(new RangeError('state history byte budget'), {
                code: 'history-capacity',
                requiredBytes: next,
                maxHistoryBytes: maxBytes,
                snapshotBytes,
            });
        }
    }
}
const ASSERT_STATE_BUDGET = History.assertStateBudget;
export { ASSERT_STATE_BUDGET as assertStateBudget };

export class StateHistory {
    constructor(size, maxBytes = 64 * 1024 * 1024) {
        this.slots = new Array(size);
        this.size = size;
        this.maxBytes = maxBytes;
        this.byteLength = 0;
    }
    get(tick) {
        const S = this.slots[tick % this.size];
        return S?.tick === tick ? S : undefined;
    }
    put(state) {
        const I = state.tick % this.size,
            NEXT = this.byteLength - (this.slots[I]?.bytes.length ?? 0) + state.bytes.length;
        History.assertStateBudget(NEXT, this.maxBytes, state.bytes.length);
        this.slots[I] = state;
        this.byteLength = NEXT;
    }
    putCopy(tick, bytes) {
        this.put({ tick, bytes: Uint8Array.from(bytes) });
    }
    discardBefore(tick) {
        for (let i = 0; i < this.size; i++) {
            if (this.slots[i]?.tick < tick) {
                this.byteLength -= this.slots[i].bytes.length;
                this.slots[i] = undefined;
            }
        }
    }
    invalidateAfter(tick) {
        for (let i = 0; i < this.size; i++) {
            if (this.slots[i]?.tick > tick) {
                this.byteLength -= this.slots[i].bytes.length;
                this.slots[i] = undefined;
            }
        }
    }
}

/** Owns one reusable copy buffer per physical slot. Callers must copy any bytes that escape this history. */
export class ReusableStateHistory {
    #history;
    #buffers;
    #reservedBytes = 0;

    constructor(size, maxBytes) {
        this.#history = new StateHistory(size, maxBytes);
        this.#buffers = new Array(size);
    }

    get(tick) {
        return this.#history.get(tick);
    }

    putCopy(tick, bytes) {
        const HISTORY = this.#history;
        if (!this.#buffers) {
            HISTORY.putCopy(tick, bytes);
            return;
        }
        const INDEX = tick % HISTORY.size,
            LENGTH = bytes.length,
            LIVE_BYTES = HISTORY.byteLength - (HISTORY.slots[INDEX]?.bytes.length ?? 0) + LENGTH;
        // Validate before touching a slot the caller may still need to restore.
        History.assertStateBudget(LIVE_BYTES, HISTORY.maxBytes, LENGTH);
        const BUFFER = this.#buffers[INDEX];
        if (BUFFER && BUFFER.length >= LENGTH) {
            const RECORD = { tick, bytes: BUFFER.subarray(0, LENGTH) };
            BUFFER.set(bytes);
            HISTORY.put(RECORD);
            return;
        }

        const COPY = Uint8Array.from(bytes),
            RESERVED = this.#reservedBytes - (BUFFER?.length ?? 0) + LENGTH;
        if (RESERVED <= HISTORY.maxBytes) {
            HISTORY.put({ tick, bytes: COPY });
            this.#buffers[INDEX] = COPY;
            this.#reservedBytes = RESERVED;
            return;
        }

        // Live bytes fit, so abandon pooling and stage an exact history before replacing the old one.
        const EXACT = new StateHistory(HISTORY.size, HISTORY.maxBytes);
        for (let i = 0; i < HISTORY.size; i++) {
            const RECORD = HISTORY.slots[i];
            if (i !== INDEX && RECORD) {
                if (RECORD.bytes.length === this.#buffers[i].length) {
                    EXACT.put(RECORD);
                } else {
                    EXACT.putCopy(RECORD.tick, RECORD.bytes);
                }
            }
        }
        EXACT.put({ tick, bytes: COPY });
        this.#history = EXACT;
        this.#buffers = null;
        this.#reservedBytes = 0;
    }

    discardBefore(tick) {
        this.#history.discardBefore(tick);
    }

    invalidateAfter(tick) {
        this.#history.invalidateAfter(tick);
    }
}

// Lockstep retains only confirmed checksum boundaries, independently of the input
// receipt/ACK window. Keep the checkpoint at/before the window's oldest input so
// every retained recovery base still has a complete replay suffix.
export class CheckpointHistory {
    constructor(size, maxBytes) {
        this.size = size;
        this.maxBytes = maxBytes;
        this.records = new Map();
        this.byteLength = 0;
    }
    get slots() {
        return this.records.values();
    }
    get(tick) {
        return this.records.get(tick);
    }
    atOrBefore(tick) {
        let result;
        for (const STATE of this.records.values()) {
            if (STATE.tick <= tick && (!result || STATE.tick > result.tick)) {
                result = STATE;
            }
        }
        return result;
    }
    /** 보관 중인 가장 이른 tick, 비었으면 Infinity(Math.min()과 같음). */
    get oldestTick() {
        let min = Infinity;
        for (const TICK of this.records.keys()) {
            if (TICK < min) {
                min = TICK;
            }
        }
        return min;
    }
    put(state) {
        const OLDEST = Math.max(0, state.tick - this.size + 1);
        const BASE = this.atOrBefore(OLDEST);
        let expiredBytes = 0;
        if (BASE) {
            for (const S of this.records.values()) {
                if (S.tick < BASE.tick) {
                    expiredBytes += S.bytes.length;
                }
            }
        }
        const NEXT =
            this.byteLength - expiredBytes - (this.records.get(state.tick)?.bytes.length ?? 0) + state.bytes.length;
        if (NEXT > this.maxBytes) {
            throw Object.assign(new RangeError('checkpoint history byte budget'), {
                code: 'history-capacity',
                requiredBytes: NEXT,
                maxHistoryBytes: this.maxBytes,
                snapshotBytes: state.bytes.length,
            });
        }
        if (BASE) {
            for (const TICK of this.records.keys()) {
                if (TICK < BASE.tick) {
                    this.records.delete(TICK);
                }
            }
        }
        this.records.set(state.tick, state);
        this.byteLength = NEXT;
    }
    invalidateAfter(tick) {
        for (const [T, STATE] of this.records) {
            if (T > tick) {
                this.records.delete(T);
                this.byteLength -= STATE.bytes.length;
            }
        }
    }
}
