import { RegionRtcWitnessWire } from './rtc-witness-wire.js';

function equal(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameRange(left, right) {
    return (
        left.roomId === right.roomId &&
        left.epoch === right.epoch &&
        left.fromTick === right.fromTick &&
        left.toTick === right.toTick &&
        equal(left.digest, right.digest)
    );
}

async function digest(bytes) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/** One range in flight. Peer ids and epoch are assigned by authenticated links, never by a frame. */
export class RegionRtcWitnessLink {
    #wire = new RegionRtcWitnessWire();
    #roomId;
    #epoch;
    #hostId;
    #localId;
    #members;
    #send;
    #retain;
    #nextTick;
    #required;
    #sealed;
    #frozen = false;
    #pending;

    constructor({ roomId, epoch, hostId, localId, members, nextTick, send, retain }) {
        this.#members = new Set(members);
        if (
            !Number.isSafeInteger(nextTick) ||
            nextTick < 0 ||
            this.#members.size > 5 ||
            this.#members.size !== members.length ||
            !this.#members.has(localId) ||
            !this.#members.has(hostId) ||
            typeof send !== 'function' ||
            typeof retain !== 'function'
        ) {
            throw new TypeError('RTC witness links require an admitted roster and transport');
        }
        this.#roomId = roomId;
        this.#epoch = epoch;
        this.#hostId = hostId;
        this.#localId = localId;
        this.#send = send;
        this.#retain = retain;
        this.#nextTick = nextTick;
        this.#required = Math.min(3, this.#members.size);
    }

    async prepare({ fromTick, toTick, bytes }) {
        if (this.#frozen || this.#hostId !== this.#localId || this.#pending || fromTick !== this.#nextTick) {
            return false;
        }
        const COPY = bytes.slice();
        const TOKEN = { holders: new Set([this.#localId]), record: null };
        this.#pending = TOKEN;
        try {
            const RECORD = {
                kind: 'hold',
                roomId: this.#roomId,
                epoch: this.#epoch,
                fromTick,
                toTick,
                bytes: COPY,
                digest: await digest(COPY),
            };
            if (this.#frozen) {
                return false;
            }
            TOKEN.frame = this.#wire.encode(RECORD);
            TOKEN.record = RECORD;
            this.resend();
            return true;
        } catch (error) {
            if (this.#pending === TOKEN) {
                this.#pending = undefined;
            }
            throw error;
        }
    }

    resend() {
        const TOKEN = this.#pending;
        if (this.#frozen || !TOKEN?.frame) {
            return false;
        }
        for (const ID of this.#members) {
            if (!TOKEN.holders.has(ID)) {
                this.#send(ID, TOKEN.frame);
            }
        }
        return true;
    }

    async receive(peerId, frame) {
        if (this.#frozen || peerId === this.#localId || !this.#members.has(peerId)) {
            return false;
        }
        const RECORD = this.#wire.decode(frame);
        if (!RECORD || RECORD.roomId !== this.#roomId || RECORD.epoch !== this.#epoch) {
            return false;
        }
        if (RECORD.kind === 'held') {
            const TOKEN = this.#pending;
            if (!TOKEN?.record || !sameRange(RECORD, TOKEN.record)) {
                return false;
            }
            TOKEN.holders.add(peerId);
            return true;
        }
        if (
            RECORD.kind !== 'hold' ||
            peerId !== this.#hostId ||
            !equal(await digest(RECORD.bytes), RECORD.digest) ||
            this.#frozen
        ) {
            return false;
        }
        // Synchronous, validated retention must complete before acknowledging.
        if (this.#retain(RECORD) !== true) {
            return false;
        }
        this.#send(peerId, this.#wire.encode({ ...RECORD, kind: 'held', bytes: undefined }));
        return true;
    }

    take() {
        const TOKEN = this.#pending;
        if (this.#frozen || !TOKEN?.record || TOKEN.holders.size < this.#required) {
            return null;
        }
        this.#pending = undefined;
        this.#nextTick = TOKEN.record.toTick;
        this.#sealed = TOKEN.record;
        return { record: TOKEN.record, holders: [...TOKEN.holders] };
    }

    sealedFrame(receiptRecord) {
        if (this.#frozen || !this.#sealed || !sameRange(this.#sealed, receiptRecord)) {
            return null;
        }
        return this.#wire.encode({ ...this.#sealed, kind: 'seal' });
    }

    freeze() {
        this.#frozen = true;
        this.#pending = undefined;
    }
}

/** Peer identity and group come from the verified transport and room assignment. */
export async function readRegionRtcSeal(wire, peerId, group, frame) {
    if (!group || peerId !== group.hostId) {
        return null;
    }
    const RECORD = wire.decode(frame);
    if (
        RECORD?.kind !== 'seal' ||
        RECORD.roomId !== group.id ||
        RECORD.epoch !== group.epoch ||
        !equal(await digest(RECORD.bytes), RECORD.digest)
    ) {
        return null;
    }
    return RECORD;
}
