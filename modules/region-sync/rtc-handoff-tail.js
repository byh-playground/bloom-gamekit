const MAX_RANGES = 128;
const MAX_BYTES = 16 * 1024;

function isTick(value) {
    return Number.isSafeInteger(value) && value >= 0;
}

function equalBytes(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Resolves one immutable old-epoch witness roster. Reporters must be authenticated to the
 * room and stop ACKing the old host before reporting. It treats ambiguous prepared bytes
 * as a candidate for the new authority, never as evidence of an already applied payout.
 */
export class RegionRtcHandoffTail {
    #group;
    #peers;
    #anchor;
    #through;
    #nonce;
    #reports = new Map();
    #readThreshold;
    #resolved;

    constructor({ group, voters, anchorTick, throughTick, nonce }) {
        const PEERS = new Set(voters);
        if (
            !group?.id ||
            !isTick(group.epoch) ||
            !PEERS.has(group.hostId) ||
            PEERS.size !== voters.length ||
            PEERS.size > 5 ||
            !isTick(anchorTick) ||
            !isTick(throughTick) ||
            throughTick < anchorTick ||
            throughTick - anchorTick > MAX_RANGES ||
            typeof nonce !== 'string' ||
            !nonce
        ) {
            throw new TypeError('Invalid RTC handoff barrier');
        }
        this.#group = { id: group.id, epoch: group.epoch };
        this.#peers = PEERS;
        this.#anchor = anchorTick;
        this.#through = throughTick;
        this.#nonce = nonce;
        this.#readThreshold = PEERS.size - Math.min(3, PEERS.size) + 1;
    }

    get request() {
        return {
            roomId: this.#group.id,
            epoch: this.#group.epoch,
            nonce: this.#nonce,
            anchorTick: this.#anchor,
            throughTick: this.#through,
            voters: [...this.#peers],
        };
    }

    report(senderId, message) {
        if (
            this.#resolved ||
            !this.#peers.has(senderId) ||
            this.#reports.has(senderId) ||
            message?.roomId !== this.#group.id ||
            message.epoch !== this.#group.epoch ||
            message.nonce !== this.#nonce ||
            !Array.isArray(message.ranges) ||
            message.ranges.length > MAX_RANGES ||
            !isTick(message.observedNextTick) ||
            message.observedNextTick > this.#through
        ) {
            return false;
        }
        const RANGES = [];
        let next = this.#anchor;
        for (const RANGE of message.ranges) {
            if (
                !RANGE ||
                !isTick(RANGE.fromTick) ||
                !isTick(RANGE.toTick) ||
                RANGE.fromTick < next ||
                RANGE.toTick <= RANGE.fromTick ||
                RANGE.toTick > this.#through ||
                !(RANGE.bytes instanceof Uint8Array) ||
                !RANGE.bytes.length ||
                RANGE.bytes.length > MAX_BYTES
            ) {
                return false;
            }
            RANGES.push({ fromTick: RANGE.fromTick, toTick: RANGE.toTick, bytes: RANGE.bytes.slice() });
            next = RANGE.toTick;
        }
        this.#reports.set(senderId, { observedNextTick: message.observedNextTick, ranges: RANGES });
        return true;
    }

    resolve() {
        if (this.#resolved) {
            return structuredClone(this.#resolved);
        }
        if (this.#reports.size < this.#readThreshold) {
            return { status: 'waiting' };
        }
        const RANGES = new Map();
        let observed = this.#anchor;
        for (const REPORT of this.#reports.values()) {
            observed = Math.max(observed, REPORT.observedNextTick);
            for (const RANGE of REPORT.ranges) {
                const PRIOR = RANGES.get(RANGE.fromTick);
                if (PRIOR && (PRIOR.toTick !== RANGE.toTick || !equalBytes(PRIOR.bytes, RANGE.bytes))) {
                    return { status: 'conflict' };
                }
                RANGES.set(RANGE.fromTick, RANGE);
            }
        }
        const SORTED = [...RANGES.values()].sort((a, b) => a.fromTick - b.fromTick);
        let next = this.#anchor;
        for (const RANGE of SORTED) {
            if (RANGE.fromTick !== next) {
                return { status: 'gap', nextTick: next, observedNextTick: observed };
            }
            next = RANGE.toTick;
        }
        if (next < observed) {
            return { status: 'gap', nextTick: next, observedNextTick: observed };
        }
        this.#resolved = { status: 'ready', nextTick: next, observedNextTick: observed, ranges: SORTED };
        return structuredClone(this.#resolved);
    }
}
