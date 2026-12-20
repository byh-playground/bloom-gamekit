import { createDeadlineScheduler } from '../simloop/deadline.js';

/** One final seal per simulation tick; accepted inputs are forwarded on a faster clock. */
export function createStarRelayClock({ tickRate, inputRelayHz = tickRate * 2 } = {}) {
    if (
        !Number.isSafeInteger(tickRate) ||
        tickRate < 1 ||
        tickRate > 240 ||
        !Number.isSafeInteger(inputRelayHz) ||
        inputRelayHz > 1000 ||
        inputRelayHz < tickRate ||
        inputRelayHz % tickRate !== 0
    ) {
        throw new RangeError(
            'The input relay rate must be a positive integer multiple of tickRate',
        );
    }

    const PULSES_PER_TICK = inputRelayHz / tickRate;
    const INTERVAL_MS = 1000 / inputRelayHz;

    return Object.freeze({
        sealHz: tickRate,
        inputRelayHz,
        tickMs: INTERVAL_MS,
        schedule(pulse) {
            const DEADLINE = createDeadlineScheduler({
                getIntervalMs: () => INTERVAL_MS,
                pulse: (_now, { due }) => pulse(due),
            });
            DEADLINE.start();
            return DEADLINE;
        },
        cancel(deadline) {
            deadline.stop();
        },
        createPulse({ forwardInputs, sealTick } = {}) {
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
                const PULSES = phase + (due % PULSES_PER_TICK);
                const SEALS =
                    Math.floor(due / PULSES_PER_TICK) + Math.floor(PULSES / PULSES_PER_TICK);
                phase = PULSES % PULSES_PER_TICK;
                for (let i = 0; i < SEALS; i++) {
                    sealTick();
                }
            };
        },
    });
}
