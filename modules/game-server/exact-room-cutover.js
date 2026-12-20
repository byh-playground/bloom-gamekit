// Common exact cutover policy. Authority, authenticated proofs, and carriers are adapter capabilities.
export class ExactRoomCutover {
    #port;
    #now;
    #nonce;
    #timeout;
    #state = { phase: 'open' };

    constructor({ port, now, nonce, timeoutMs = 1000 }) {
        if (
            !Number.isFinite(timeoutMs) ||
            timeoutMs <= 0 ||
            typeof now !== 'function' ||
            typeof nonce !== 'function' ||
            ['readOwner', 'sendChallenge', 'proveTerminal', 'fenceOwner', 'prepareSuccessor'].some(
                (key) => typeof port?.[key] !== 'function',
            )
        ) {
            throw new TypeError('Invalid exact room cutover capabilities');
        }
        this.#port = port;
        this.#now = now;
        this.#nonce = nonce;
        this.#timeout = timeoutMs;
    }

    get phase() {
        return this.#state.phase;
    }

    request() {
        if (this.#state.phase !== 'open') {
            return false;
        }
        const OWNER = this.#port.readOwner();
        if (
            !OWNER ||
            OWNER.identity == null ||
            !OWNER.roomId ||
            typeof OWNER.roomId !== 'string' ||
            !Number.isSafeInteger(OWNER.epoch) ||
            OWNER.epoch < 0
        ) {
            return false;
        }
        const NONCE = this.#nonce();
        if (typeof NONCE !== 'string' || !NONCE) {
            return false;
        }
        const CHALLENGE = Object.freeze({ roomId: OWNER.roomId, epoch: OWNER.epoch, nonce: NONCE });
        this.#state = {
            phase: 'requested',
            owner: OWNER,
            challenge: CHALLENGE,
            until: this.#now() + this.#timeout,
        };
        if (!this.#port.sendChallenge(OWNER, CHALLENGE)) {
            this.#state = { phase: 'open' };
            return false;
        }
        return CHALLENGE;
    }

    expire() {
        const STATE = this.#state;
        if (STATE.phase !== 'requested' || this.#now() < STATE.until) {
            return false;
        }
        this.#state = { phase: 'failed-closed' };
        this.#port.fenceOwner(STATE.owner);
        return true;
    }

    accept(sender, closure) {
        if (this.expire()) {
            return null;
        }
        const STATE = this.#state;
        if (STATE.phase !== 'requested') {
            return null;
        }
        const { owner: OWNER, challenge: CHALLENGE } = STATE;
        const CURRENT = this.#port.readOwner();
        if (
            sender !== OWNER.identity ||
            CURRENT?.identity !== OWNER.identity ||
            CURRENT.epoch !== OWNER.epoch ||
            CURRENT.roomId !== OWNER.roomId ||
            closure?.roomId !== CHALLENGE.roomId ||
            closure.epoch !== CHALLENGE.epoch ||
            closure.nonce !== CHALLENGE.nonce ||
            !Number.isSafeInteger(closure.through) ||
            closure.through < 0
        ) {
            return null;
        }
        // The adapter must verify that the current owner stopped and supply exact,
        // authenticated evidence. This call must not wait for peers or reinterpret a seal.
        const PROOF = this.#port.proveTerminal(OWNER, closure);
        if (!PROOF || !this.#port.fenceOwner(OWNER)) {
            return null;
        }
        const BOUNDARY = Object.freeze({
            roomId: OWNER.roomId,
            epoch: OWNER.epoch,
            through: closure.through,
        });
        this.#state = {
            phase: 'frozen',
            boundary: BOUNDARY,
            proof: PROOF,
            until: this.#now() + this.#timeout,
        };
        return BOUNDARY;
    }

    async resume(nextEpoch) {
        const STATE = this.#state;
        if (
            STATE.phase !== 'frozen' ||
            !Number.isSafeInteger(nextEpoch) ||
            nextEpoch <= STATE.boundary.epoch
        ) {
            return Object.freeze({ status: 'unavailable' });
        }
        this.#state = { phase: 'restoring' };
        const CONTROLLER = new AbortController();
        const REMAINING = STATE.until - this.#now();
        let timer;
        let prepared;
        try {
            if (REMAINING <= 0) {
                throw new Error('Room cutover deadline elapsed');
            }
            const CANDIDATE = Promise.resolve(
                this.#port.prepareSuccessor(
                    STATE.boundary,
                    nextEpoch,
                    STATE.proof,
                    CONTROLLER.signal,
                ),
            ).then((candidate) => {
                if (CONTROLLER.signal.aborted) {
                    candidate?.abort?.();
                    return null;
                }
                prepared = candidate;
                return candidate;
            });
            const DEADLINE = new Promise((resolve) => {
                timer = setTimeout(() => resolve(null), REMAINING);
            });
            const READY = await Promise.race([CANDIDATE, DEADLINE]);
            if (!READY || this.#now() >= STATE.until || READY.publish() !== true) {
                throw new Error('Room cutover could not publish an exact successor');
            }
            this.#state = { phase: 'resumed' };
            return Object.freeze({ status: 'resumed', epoch: nextEpoch, boundary: STATE.boundary });
        } catch {
            CONTROLLER.abort();
            try {
                prepared?.abort?.();
            } catch {
                // Cleanup cannot reopen a retired owner or publish a second successor.
            }
            this.#state = { phase: 'failed-closed' };
            return Object.freeze({ status: 'failed-closed' });
        } finally {
            clearTimeout(timer);
        }
    }
}
