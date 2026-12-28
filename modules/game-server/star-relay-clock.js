import { createDeadlineScheduler } from '../simloop/deadline.js';

/** One final seal per simulation tick; accepted inputs are forwarded on a faster clock. */
export function createStarRelayClock(...args) {
    return new StarRelayClock().open(...args);
}
class StarRelayClock {
    #tickRate;
    #inputRelayHz;
    #pulsesPerTick;
    #intervalMs;
    open({ tickRate, inputRelayHz = tickRate * 2 } = {}) {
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

        return Object.freeze({
            sealHz: this.#tickRate,
            inputRelayHz: this.#inputRelayHz,
            tickMs: this.#intervalMs,
            schedule: this.#schedule,
            cancel: this.#cancel,
            createPulse: this.#createPulse,
        });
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
        const OWNER = this;
        if (typeof forwardInputs !== 'function' || typeof sealTick !== 'function') {
            throw new TypeError('Star relay pulse needs forwardInputs and sealTick callbacks');
        }
        let phase = 0;
        return function pulse(due = 1) {
            if (!Number.isSafeInteger(due) || due < 1) {
                throw new RangeError('Relay pulse due must be a positive safe integer');
            }
            // The reliable link must see the queued commands before the first due seal.
            forwardInputs();
            const PULSES = phase + (due % OWNER.#pulsesPerTick);
            const SEALS = Math.floor(due / OWNER.#pulsesPerTick) + Math.floor(PULSES / OWNER.#pulsesPerTick);
            phase = PULSES % OWNER.#pulsesPerTick;
            for (let i = 0; i < SEALS; i++) {
                sealTick();
            }
        };
    };
}
