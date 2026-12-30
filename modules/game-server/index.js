/**
 * Owns the inputs and applied acknowledgments for one authoritative world.
 * The adapter supplies a single clock in milliseconds and calls step once per tick.
 *
 * @template Id, Input, Packet, Snapshot
 * @param {import('./index.d.ts').AuthoritativeSessionOptions<Id, Input, Packet, Snapshot>} options
 * @returns {import('./index.d.ts').AuthoritativeSession<Id, Packet, Snapshot>}
 */
export function createAuthoritativeSession(options, ...args) {
    return new AuthoritativeSession().open(options, ...args);
}
class AuthoritativeSession {
    #world;
    #createInput;
    #mergeInput;
    #resetInput;
    #consumeInput;
    #inputTimeoutMs;
    #participants;
    #inputs;
    #disposed;
    open({ world, createInput, mergeInput, resetInput, consumeInput, inputTimeoutMs = 500 }) {
        const OWNER = this;
        this.#world = world;
        this.#createInput = createInput;
        this.#mergeInput = mergeInput;
        this.#resetInput = resetInput;
        this.#consumeInput = consumeInput;
        this.#inputTimeoutMs = inputTimeoutMs;

        if (!Number.isFinite(this.#inputTimeoutMs) || this.#inputTimeoutMs < 0) {
            throw new RangeError('inputTimeoutMs must be a non-negative finite number');
        }
        this.#participants = new Map();
        this.#inputs = new Map();
        this.#disposed = false;

        return {
            get size() {
                return OWNER.#participants.size;
            },
            join: this.#join,
            leave: this.#leave,
            receive: this.#receive,
            lastReceivedAt: this.#lastReceivedAt,
            step: this.#step,
            snapshot: this.#snapshot,
            dispose: this.#dispose,
        };
    }
    #join = (id, nowMs) => {
        if (this.#disposed || this.#participants.has(id)) {
            return false;
        }
        const INPUT = (0, this.#createInput)();
        this.#world.join(id);
        this.#participants.set(id, { receivedSeq: -1, ackSeq: -1, receivedAt: nowMs });
        this.#inputs.set(id, INPUT);
        return true;
    };
    #leave = (id) => {
        if (!this.#participants.has(id)) {
            return false;
        }
        this.#world.leave(id);
        this.#participants.delete(id);
        this.#inputs.delete(id);
        return true;
    };
    #receive = (id, seq, packet, nowMs) => {
        const PARTICIPANT = this.#participants.get(id);
        if (!PARTICIPANT || !Number.isSafeInteger(seq) || seq <= PARTICIPANT.receivedSeq) {
            return false;
        }
        (0, this.#mergeInput)(this.#inputs.get(id), packet);
        PARTICIPANT.receivedSeq = seq;
        PARTICIPANT.receivedAt = nowMs;
        return true;
    };
    #lastReceivedAt = (id) => {
        return this.#participants.get(id)?.receivedAt;
    };
    #step = (nowMs) => {
        if (this.#participants.size === 0) {
            return;
        }
        for (const [ID, PARTICIPANT] of this.#participants) {
            if (nowMs - PARTICIPANT.receivedAt > this.#inputTimeoutMs) {
                (0, this.#resetInput)(this.#inputs.get(ID));
            }
        }
        this.#world.tick(this.#inputs);
        for (const [ID, PARTICIPANT] of this.#participants) {
            PARTICIPANT.ackSeq = PARTICIPANT.receivedSeq;
            (0, this.#consumeInput)(this.#inputs.get(ID));
        }
    };
    #snapshot = (id) => {
        const PARTICIPANT = this.#participants.get(id);
        if (!PARTICIPANT) {
            return null;
        }
        const SNAPSHOT = this.#world.snapshot(id);
        return SNAPSHOT == null ? null : { snapshot: SNAPSHOT, ackSeq: PARTICIPANT.ackSeq };
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        this.#participants.clear();
        this.#inputs.clear();
        this.#world.dispose();
    };
}

export { createStarRelayClock } from './star-relay-clock.js';
export { createRelayRuntime } from './relay-runtime.js';

export {
    createChannelDirectory,
    createChannelSeats,
    createMemoryChannelInstance,
    restoreChannelSeats,
} from './channel-pool.js';

export { createGroupMatchmaker } from './group-matchmaker.js';
export { createOneToOneMatchmaker } from './matchmaker.js';

export { ExactRoomCutover } from './exact-room-cutover.js';

export { createMeshIdentity } from './mesh-identity.js';

export { createPartyChains } from './party-chain.js';
export { createReadyRoom } from './ready-room.js';
export { selectRoomProfile } from './room-profile.js';
