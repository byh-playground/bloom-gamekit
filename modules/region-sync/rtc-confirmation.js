import { createRegionRtcRange, readRegionRtcRange } from './rtc-canonical-range.js';
import { RegionRtcWitnessLink, readRegionRtcSeal } from './rtc-witness-link.js';
import { RegionRtcWitnessWire } from './rtc-witness-wire.js';

const MAX_REPORT_BYTES = 48 * 1024;

/** Confirm locally from immutable server-issued membership windows; do not wait for a server mirror. */
export class RegionRtcConfirmation {
    #playerId;
    #send;
    #publish;
    #wire = new RegionRtcWitnessWire();
    #witness;
    #voters;
    #retained = new Map();
    #verifiedWindows = new Map();
    #observedRanges = new Map();
    #group;
    #throughTick = 0;
    #controlRevision;
    #anchorTick = 0;
    #observedTick = 0;
    #retainedBytes = 0;
    #frozen = false;
    #pending;

    constructor({ playerId, send, publish }) {
        this.#playerId = playerId;
        this.#send = send;
        this.#publish = publish;
    }

    adopt(window) {
        const { group: GROUP, rtcVoters: VOTERS, nextTick: TICK, rtcGrantedThrough: THROUGH } = window;
        if (
            this.#frozen ||
            !Array.isArray(VOTERS) ||
            !Number.isSafeInteger(TICK) ||
            !Number.isSafeInteger(THROUGH) ||
            TICK < this.#anchorTick ||
            THROUGH < this.#throughTick ||
            TICK > THROUGH ||
            (this.#group && (this.#group.id !== GROUP.id || this.#group.epoch !== GROUP.epoch))
        ) {
            return false;
        }
        this.#anchorTick = TICK;
        this.#throughTick = THROUGH;
        this.#controlRevision = window.controlRevision;
        this.#group = GROUP;
        this.#pruneMirrored(TICK);
        let cursor = TICK;
        this.#verifiedWindows.set(TICK, { ...window, throughTick: THROUGH });
        while (cursor < THROUGH) {
            const RANGE = this.#retained.get(cursor) ?? this.#observedRanges.get(cursor);
            const REPLAYED = RANGE && this.#validate(RANGE);
            if (!REPLAYED) {
                break;
            }
            cursor = RANGE.toTick;
            this.#verifiedWindows.set(cursor, REPLAYED.window);
        }
        if (
            this.#voters &&
            (this.#voters.length !== VOTERS.length || this.#voters.some((id, index) => id !== VOTERS[index]))
        ) {
            this.#witness?.freeze();
            this.#witness = undefined;
        }
        this.#voters = [...VOTERS];
        if (!this.#witness && VOTERS.includes(this.#playerId)) {
            this.#witness = new RegionRtcWitnessLink({
                roomId: GROUP.id,
                epoch: GROUP.epoch,
                hostId: GROUP.hostId,
                localId: this.#playerId,
                members: VOTERS,
                nextTick: TICK,
                send: this.#send,
                retain: (range) => this.#retain(range),
            });
        }
        return true;
    }

    #pruneMirrored(tick) {
        for (const [KEY, RANGE] of this.#retained) {
            if (RANGE.toTick <= tick) {
                this.#retained.delete(KEY);
                this.#retainedBytes -= RANGE.bytes.length;
            }
        }
        for (const KEY of this.#verifiedWindows.keys()) {
            if (KEY < tick) {
                this.#verifiedWindows.delete(KEY);
            }
        }
        for (const KEY of this.#observedRanges.keys()) {
            if (KEY < tick) {
                this.#observedRanges.delete(KEY);
            }
        }
    }

    extend({ roomId, epoch, nextTick, throughTick, controlRevision }) {
        if (
            this.#frozen ||
            roomId !== this.#group?.id ||
            epoch !== this.#group.epoch ||
            !Number.isSafeInteger(controlRevision) ||
            controlRevision !== this.#controlRevision ||
            !Number.isSafeInteger(throughTick) ||
            throughTick <= this.#throughTick ||
            !Number.isSafeInteger(nextTick) ||
            nextTick < this.#anchorTick ||
            nextTick > throughTick
        ) {
            return false;
        }
        this.#throughTick = throughTick;
        if (this.#verifiedWindows.has(nextTick)) {
            this.#anchorTick = nextTick;
            this.#pruneMirrored(nextTick);
        }
        for (const WINDOW of this.#verifiedWindows.values()) {
            if (!WINDOW.pendingControls.length && WINDOW.controlRevision === controlRevision) {
                WINDOW.throughTick = throughTick;
            }
        }
        return true;
    }

    #window(tick) {
        const WINDOW = this.#verifiedWindows.get(tick);
        if (!WINDOW || tick < this.#anchorTick) {
            return null;
        }
        // Extending the high-water mark may reveal new controls; a derived window
        // must not be extended without a newer authenticated base and replay.
        return WINDOW;
    }

    #validate(range) {
        const WINDOW = this.#window(range.fromTick);
        const CHECKED = WINDOW && readRegionRtcRange(WINDOW, range.bytes);
        if (CHECKED?.record.packet.toTick !== range.toTick) {
            return null;
        }
        return CHECKED;
    }

    #retain(range) {
        const EXISTING = this.#retained.get(range.fromTick);
        if (EXISTING) {
            return (
                EXISTING.toTick === range.toTick &&
                EXISTING.bytes.length === range.bytes.length &&
                EXISTING.bytes.every((byte, index) => byte === range.bytes[index])
            );
        }
        const CHECKED = this.#validate(range);
        if (!CHECKED || this.#retainedBytes + range.bytes.length > MAX_REPORT_BYTES) {
            return false;
        }
        this.#retained.set(range.fromTick, range);
        this.#retainedBytes += range.bytes.length;
        this.#verifiedWindows.set(range.toTick, CHECKED.window);
        return true;
    }

    async propose(proposal) {
        if (!this.#witness || this.#frozen || this.#pending || this.#group.hostId !== this.#playerId) {
            return false;
        }
        const WINDOW = this.#window(proposal.fromTick);
        const PREPARED = WINDOW && createRegionRtcRange(WINDOW, proposal);
        if (!PREPARED || PREPARED.bytes.length + this.#retainedBytes > MAX_REPORT_BYTES) {
            return false;
        }
        const { fromTick: FROM, toTick: TO } = proposal;
        this.#pending = PREPARED;
        let prepared = false;
        try {
            prepared =
                (await this.#witness.prepare({ fromTick: FROM, toTick: TO, bytes: PREPARED.bytes })) && !this.#frozen;
            return prepared;
        } finally {
            if (!prepared) {
                this.#pending = undefined;
            }
        }
    }

    retry() {
        return this.#witness?.resend() ?? false;
    }

    take() {
        const PROOF = this.#witness?.take();
        if (!PROOF) {
            return null;
        }
        const { record: RECORD } = this.#pending;
        this.#pending = undefined;
        this.#retain(PROOF.record);
        this.#observedTick = RECORD.packet.toTick;
        return { record: RECORD, bytes: PROOF.record.bytes, frame: this.#witness.sealedFrame(PROOF.record) };
    }

    async receive(peerId, frame) {
        if (this.#frozen || !this.#group) {
            return false;
        }
        const HEADER = this.#wire.decode(frame);
        if (!HEADER) {
            return false;
        }
        if (HEADER.kind !== 'seal') {
            return (await this.#witness?.receive(peerId, frame)) === true;
        }
        const VERIFIED = await readRegionRtcSeal(this.#wire, peerId, this.#group, frame);
        if (!VERIFIED || this.#frozen || VERIFIED.toTick <= Math.max(this.#anchorTick, this.#observedTick)) {
            return false;
        }
        const CHECKED = this.#validate(VERIFIED);
        if (!CHECKED) {
            return false;
        }
        this.#verifiedWindows.set(VERIFIED.toTick, CHECKED.window);
        if (!this.#retained.has(VERIFIED.fromTick)) {
            this.#observedRanges.set(VERIFIED.fromTick, VERIFIED);
        }
        this.#publish(CHECKED.record);
        this.#observedTick = VERIFIED.toTick;
        return true;
    }

    freeze({ roomId, epoch, nonce, anchorTick, throughTick, voters }) {
        if (roomId !== this.#group?.id || epoch !== this.#group.epoch || !voters.includes(this.#playerId)) {
            return null;
        }
        this.#frozen = true;
        this.#witness?.freeze();
        this.#pending = undefined;
        return {
            roomId,
            epoch,
            nonce,
            observedNextTick: Math.max(anchorTick, this.#observedTick),
            ranges: [...this.#retained.values()]
                .filter((range) => range.fromTick >= anchorTick && range.toTick <= throughTick)
                .sort((a, b) => a.fromTick - b.fromTick)
                .map(({ fromTick, toTick, bytes }) => ({ fromTick, toTick, bytes })),
        };
    }
}
