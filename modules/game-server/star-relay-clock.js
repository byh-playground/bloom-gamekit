import { createDeadlineScheduler } from '../simloop/deadline.js';

/** One final seal per simulation tick; accepted inputs are forwarded on a faster clock. */
export function createStarRelayClock(...args) {
    return new StarRelayClock(...args);
}
class StarRelayClock {
    #tickRate;
    #inputRelayHz;
    #pulsesPerTick;
    #intervalMs;
    constructor({ tickRate, inputRelayHz = tickRate * 2 } = {}) {
        this.#tickRate = tickRate;
        this.#inputRelayHz = inputRelayHz;

        if (
            !Number.isSafeInteger(this.#tickRate) ||
            this.#tickRate < 1 ||
            this.#tickRate > 240 ||
            !Number.isSafeInteger(this.#inputRelayHz) ||
            this.#inputRelayHz > 1000 ||
            this.#inputRelayHz < this.#tickRate ||
            this.#inputRelayHz % this.#tickRate !== 0
        ) {
            throw new RangeError('The input relay rate must be a positive integer multiple of tickRate');
        }

        this.#pulsesPerTick = this.#inputRelayHz / this.#tickRate;
        this.#intervalMs = 1000 / this.#inputRelayHz;

        this.sealHz = this.#tickRate;
        this.inputRelayHz = this.#inputRelayHz;
        this.tickMs = this.#intervalMs;
        this.schedule = this.#schedule;
        this.cancel = this.#cancel;
        this.createPulse = this.#createPulse;
        Object.freeze(this);
    }
    #schedule = (pulse) => {
        const DEADLINE = createDeadlineScheduler({
            getIntervalMs: () => this.#intervalMs,
            pulse: (_now, { due }) => pulse(due),
        });
        DEADLINE.start();
        return DEADLINE;
    };
    #cancel = (deadline) => {
        deadline.stop();
    };
    #createPulse = ({ forwardInputs, sealTick } = {}) => {
        if (typeof forwardInputs !== 'function' || typeof sealTick !== 'function') {
            throw new TypeError('Star relay pulse needs forwardInputs and sealTick callbacks');
        }
        return new RelayPulse(this.#pulsesPerTick, forwardInputs, sealTick).pulse;
    };
}

class RelayPulse {
    #phase = 0;
    #pulsesPerTick;
    #forwardInputs;
    #sealTick;
    constructor(pulsesPerTick, forwardInputs, sealTick) {
        this.#pulsesPerTick = pulsesPerTick;
        this.#forwardInputs = forwardInputs;
        this.#sealTick = sealTick;
    }
    pulse = (due = 1) => {
        if (!Number.isSafeInteger(due) || due < 1) {
            throw new RangeError('Relay pulse due must be a positive safe integer');
        }
        // The reliable link must see the queued commands before the first due seal.
        (0, this.#forwardInputs)();
        const PULSES = this.#phase + (due % this.#pulsesPerTick);
        const SEALS = Math.floor(due / this.#pulsesPerTick) + Math.floor(PULSES / this.#pulsesPerTick);
        this.#phase = PULSES % this.#pulsesPerTick;
        for (let i = 0; i < SEALS; i++) {
            (0, this.#sealTick)();
        }
    };
}
