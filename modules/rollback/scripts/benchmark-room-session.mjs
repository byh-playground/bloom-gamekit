import { performance } from 'node:perf_hooks';
import { createRoomSession, createSession, profiles } from '../index.js';

class BenchmarkRoomSession {
    static run(dynamic) {
        const OPTIONS = {
                adapter: adapter(),
                simulationVersion: 'bench',
                seed: 1,
                inputSize: 1,
                profile: PROFILE,
                recordReplay: false,
            },
            S = dynamic
                ? createRoomSession(OPTIONS)
                : createSession({
                      ...OPTIONS,
                      players: ['local'],
                      localPlayerId: 'local',
                      sessionId: 'local',
                  });
        const START = performance.now();
        for (let n = 0; n < TICKS; n++) {
            S.advance(INPUT);
        }
        const MS = performance.now() - START,
            M = S.metrics;
        S.close();
        return {
            mode: dynamic ? 'RoomSession/local' : 'fixed Core',
            ticks: TICKS,
            ms: MS,
            usPerTick: (MS / TICKS) * 1000,
            snapshotSaves: M.snapshotSaves,
            serializedSnapshotBytes: M.serializedSnapshotBytes,
            retainedSnapshotBytes: M.retainedSnapshotBytes,
        };
    }
}

const TICKS = 20000,
    BYTES = 128 * 1024,
    INPUT = new Uint8Array([1]);
const PROFILE = {
    ...profiles.lockstep,
    baseInputDelayTicks: 0,
    checksumInterval: 20,
    stateHistorySize: 64,
    pacingPolicy: 'none',
};
function adapter(...args) {
    return new RoomBenchmarkAdapter().open(...args);
}
class RoomBenchmarkAdapter {
    #state;
    #view;
    open() {
        this.#state = new Uint8Array(BYTES);
        this.#view = new DataView(this.#state.buffer);
        return {
            saveInto: this.#saveInto,
            load: this.#load,
            validateSnapshot: this.#validateSnapshot,
            applyMembership: this.#applyMembership,
            step: this.#step,
        };
    }
    #saveInto = (out) => out.write(this.#state);
    #load = (b) => {
        this.#state = b.slice();
        this.#view = new DataView(this.#state.buffer);
    };
    #validateSnapshot = (b) => b.length === BYTES;
    #applyMembership = () => {};
    #step = ({ tick, inputs }) => {
        this.#view.setUint32(0, tick + 1, true);
        this.#view.setUint32(4, this.#view.getUint32(4, true) + inputs[0].input[0], true);
    };
}

BenchmarkRoomSession.run(false);
BenchmarkRoomSession.run(true);
const RESULTS = [];
for (let n = 0; n < 5; n++) {
    RESULTS.push(BenchmarkRoomSession.run(false), BenchmarkRoomSession.run(true));
}
console.log(
    JSON.stringify(
        {
            environment: process.version,
            scope: 'Node CPU only; 128 KiB canonical snapshot, no rendering/network; includes hash checkpoint work',
            results: RESULTS,
        },
        null,
        2,
    ),
);
