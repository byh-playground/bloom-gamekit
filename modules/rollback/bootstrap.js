import { CHUNK_SIZE, MAX_TICK, defaults, runSimulationFrame } from '../_rollback-shared/protocol.js';
import {
    bytes,
    compareIds,
    equalBytes,
    hashBytes,
    integer,
    nowMs,
    ByteBuffer,
    saveSnapshot,
} from '../deterministic/utilities.js';

class Bootstrap {
    static roster(value, name) {
        if (
            !Array.isArray(value) ||
            value.length < 1 ||
            value.length > 8 ||
            Array.from(value).some((id) => typeof id !== 'string' || !id.length || id.length > 128) ||
            new Set(value).size !== value.length
        ) {
            throw new TypeError(name);
        }
        return value.slice();
    }

    static validateBootstrap(bootstrap, limits, expected, deferCheckpointHash = false) {
        if (!bootstrap || bootstrap.version !== 1) {
            throw new Error('bootstrap version');
        }
        const TICK = integer(bootstrap.tick, 'bootstrap tick', 0, MAX_TICK + 1);
        const INPUT_SIZE = integer(bootstrap.inputSize, 'bootstrap inputSize', 1, 1024);
        const TICK_RATE = integer(bootstrap.tickRate, 'bootstrap tickRate', 1, 240);
        const SEED = integer(bootstrap.seed, 'bootstrap seed');
        const SIMULATION_VERSION = bootstrap.simulationVersion;
        if (typeof SIMULATION_VERSION !== 'string' || !SIMULATION_VERSION.length || SIMULATION_VERSION.length > 128) {
            throw new TypeError('bootstrap simulationVersion');
        }
        const PLAYERS = Bootstrap.roster(bootstrap.players, 'bootstrap players');
        if (PLAYERS.some((id, index) => index > 0 && compareIds(PLAYERS[index - 1], id) >= 0)) {
            throw new Error('bootstrap player order');
        }
        const PROVIDED_SEQUENCES = bootstrap.commandSequences;
        if (
            !PROVIDED_SEQUENCES ||
            typeof PROVIDED_SEQUENCES !== 'object' ||
            Array.isArray(PROVIDED_SEQUENCES) ||
            Object.keys(PROVIDED_SEQUENCES).length !== PLAYERS.length ||
            PLAYERS.some((id) => !Object.hasOwn(PROVIDED_SEQUENCES, id))
        ) {
            throw new TypeError('bootstrap command sequences roster');
        }
        const COMMAND_SEQUENCES = Object.fromEntries(
            PLAYERS.map((id) => [id, integer(PROVIDED_SEQUENCES[id], 'bootstrap command sequence boundary')]),
        );
        for (const FIELD of ['simulationVersion', 'inputSize', 'tickRate', 'seed']) {
            if (expected[FIELD] !== undefined && expected[FIELD] !== bootstrap[FIELD]) {
                throw new Error(`bootstrap ${FIELD} mismatch`);
            }
        }
        if (expected.players !== undefined) {
            const WANTED = Bootstrap.roster(expected.players, 'expected players').sort(compareIds);
            if (WANTED.length !== PLAYERS.length || WANTED.some((id, index) => id !== PLAYERS[index])) {
                throw new Error('bootstrap players mismatch');
            }
        }
        const CHECKPOINT = bootstrap.checkpoint;
        const START = integer(CHECKPOINT?.tick, 'bootstrap checkpoint tick', 0, TICK);
        const DATA = bytes(CHECKPOINT?.bytes, 'bootstrap checkpoint');
        if (!DATA.length || DATA.length > limits.maxSnapshotBytes) {
            throw new RangeError('bootstrap snapshot size');
        }
        const CHECKPOINT_BYTES = DATA.slice();
        const CHECKPOINT_HASH = integer(CHECKPOINT.hash, 'bootstrap checkpoint hash');
        if (!deferCheckpointHash && hashBytes(CHECKPOINT_BYTES) !== CHECKPOINT_HASH) {
            throw new Error('bootstrap checkpoint hash mismatch');
        }
        const HASH = integer(bootstrap.hash, 'bootstrap final hash');
        if (
            !Array.isArray(bootstrap.frames) ||
            bootstrap.frames.length !== TICK - START ||
            TICK - START > limits.maxSuffixTicks
        ) {
            throw new RangeError('bootstrap suffix length');
        }
        if (START === TICK && CHECKPOINT_HASH !== HASH) {
            throw new Error('bootstrap final hash mismatch');
        }
        let totalBytes = DATA.length;
        if (totalBytes > limits.maxReplayBytes) {
            throw new RangeError('bootstrap replay byte budget');
        }
        const SEQUENCES = new Map(PLAYERS.map((id) => [id, 0]));
        const FRAMES = Array.from(bootstrap.frames, (frame, index) => {
            const FRAME_TICK = START + index;
            if (frame?.tick !== FRAME_TICK) {
                throw new Error('non-contiguous bootstrap suffix');
            }
            if (!Array.isArray(frame.inputs) || frame.inputs.length !== PLAYERS.length) {
                throw new Error('bootstrap input roster');
            }
            totalBytes += 16;
            const INPUTS = Array.from(frame.inputs, (inputFrame, player) => {
                if (inputFrame?.playerId !== PLAYERS[player] || inputFrame.predicted !== false) {
                    throw new Error('bootstrap confirmed input order');
                }
                const INPUT = bytes(inputFrame.input, 'bootstrap input');
                if (INPUT.length !== INPUT_SIZE) {
                    throw new RangeError('bootstrap inputSize');
                }
                if (!Array.isArray(inputFrame.commands) || inputFrame.commands.length > limits.maxPendingCommands) {
                    throw new RangeError('bootstrap command count');
                }
                let commandBytes = 0;
                totalBytes += INPUT_SIZE;
                const COMMANDS = Array.from(inputFrame.commands, (command) => {
                    const SEQUENCE = integer(command?.sequence, 'bootstrap command sequence', 1);
                    if (SEQUENCE <= SEQUENCES.get(PLAYERS[player]) || command.executeTick !== FRAME_TICK) {
                        throw new Error('bootstrap command order/tick');
                    }
                    SEQUENCES.set(PLAYERS[player], SEQUENCE);
                    const PAYLOAD = bytes(command.payload, 'bootstrap command payload');
                    commandBytes += PAYLOAD.length + 6;
                    totalBytes += PAYLOAD.length + 12;
                    if (
                        !PAYLOAD.length ||
                        PAYLOAD.length > limits.maxCommandBytes ||
                        commandBytes > CHUNK_SIZE - 1024 - INPUT_SIZE
                    ) {
                        throw new RangeError('bootstrap command size');
                    }
                    if (totalBytes > limits.maxReplayBytes) {
                        throw new RangeError('bootstrap replay byte budget');
                    }
                    return {
                        sequence: SEQUENCE,
                        executeTick: FRAME_TICK,
                        payload: PAYLOAD.slice(),
                    };
                });
                if (totalBytes > limits.maxReplayBytes) {
                    throw new RangeError('bootstrap replay byte budget');
                }
                return {
                    playerId: PLAYERS[player],
                    input: INPUT.slice(),
                    commands: COMMANDS,
                    predicted: false,
                };
            });
            return {
                tick: FRAME_TICK,
                inputs: INPUTS,
            };
        });
        for (const [ID, SEQUENCE] of SEQUENCES) {
            if (SEQUENCE && SEQUENCE !== COMMAND_SEQUENCES[ID]) {
                throw new Error('bootstrap command sequence boundary mismatch');
            }
        }
        return {
            version: 1,
            tick: TICK,
            checkpoint: {
                tick: START,
                bytes: CHECKPOINT_BYTES,
                hash: CHECKPOINT_HASH,
            },
            players: PLAYERS,
            frames: FRAMES,
            hash: HASH,
            inputSize: INPUT_SIZE,
            tickRate: TICK_RATE,
            simulationVersion: SIMULATION_VERSION,
            seed: SEED,
            commandSequences: COMMAND_SEQUENCES,
        };
    }
}

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAX_SUFFIX_TICKS = 8192;

/**
 * Replay a confirmed sparse checkpoint and suffix in bounded pulses. The caller
 * owns scheduling and must not step the same adapter while this job is active.
 * Adapter context uses bootstrap-local ticks; wrap the adapter for epoch offsets.
 * Candidate data is copied before loading. Any load, replay, or final validation
 * failure restores the original snapshot and throws; cancel() also restores it.
 */
export function createBootstrapReplay(...args) {
    return new BootstrapReplay().open(...args);
}
class BootstrapReplay {
    #adapter;
    #maxCatchupSteps;
    #maxCatchupMs;
    #clock;
    #maxSnapshotBytes;
    #candidate;
    #snapshotBuffer;
    #original;
    #tick;
    #status;
    #result;
    #failure;
    #preparedPath;
    open({
        adapter,
        bootstrap,
        maxCatchupSteps = 8,
        maxCatchupMs = 8,
        clock = nowMs,
        maxSnapshotBytes = defaults.maxSnapshotBytes,
        maxSuffixTicks = MAX_SUFFIX_TICKS,
        maxCommandBytes = defaults.maxCommandBytes,
        maxPendingCommands = defaults.maxPendingCommands,
        maxReplayBytes = defaults.maxReplayBytes,
        simulationVersion,
        inputSize,
        tickRate,
        players,
        seed,
    } = {}) {
        const OWNER = this;
        this.#adapter = adapter;
        this.#maxCatchupSteps = maxCatchupSteps;
        this.#maxCatchupMs = maxCatchupMs;
        this.#clock = clock;
        this.#maxSnapshotBytes = maxSnapshotBytes;

        if (
            !this.#adapter ||
            ['saveInto', 'load', 'step', 'validateSnapshot'].some((name) => typeof this.#adapter[name] !== 'function')
        ) {
            throw new TypeError('Simulation Adapter must saveInto, load, step, validateSnapshot');
        }
        integer(this.#maxCatchupSteps, 'maxCatchupSteps', 1, MAX_SUFFIX_TICKS);
        if (!Number.isFinite(this.#maxCatchupMs) || this.#maxCatchupMs <= 0 || typeof this.#clock !== 'function') {
            throw new TypeError('bootstrap time budget');
        }
        integer(this.#maxSnapshotBytes, 'maxSnapshotBytes', 1, MAX_SNAPSHOT_BYTES);
        integer(maxSuffixTicks, 'maxSuffixTicks', 0, MAX_SUFFIX_TICKS);
        integer(maxCommandBytes, 'maxCommandBytes', 1, CHUNK_SIZE - 1024);
        integer(maxPendingCommands, 'maxPendingCommands', 1, 0x7fffffff);
        integer(maxReplayBytes, 'maxReplayBytes', 1, 0x7fffffff);
        const COOPERATIVE =
            typeof this.#adapter.saveJob === 'function' &&
            typeof this.#adapter.prepareSnapshotJob === 'function' &&
            typeof this.#adapter.loadPreparedSnapshot === 'function';
        this.#candidate = Bootstrap.validateBootstrap(
            bootstrap,
            {
                maxSnapshotBytes: this.#maxSnapshotBytes,
                maxSuffixTicks,
                maxCommandBytes,
                maxPendingCommands,
                maxReplayBytes,
            },
            {
                simulationVersion,
                inputSize,
                tickRate,
                players,
                seed,
            },
            COOPERATIVE,
        );
        this.#snapshotBuffer = new ByteBuffer();

        if (COOPERATIVE) {
            return createCooperativeReplay({
                adapter: this.#adapter,
                candidate: this.#candidate,
                context: this.#context,
                maxSnapshotBytes: this.#maxSnapshotBytes,
                maxCatchupSteps: this.#maxCatchupSteps,
                maxCatchupMs: this.#maxCatchupMs,
                clock: this.#clock,
            });
        }
        this.#original = this.#save();
        this.#tick = this.#candidate.checkpoint.tick;
        this.#status = 'catching-up';
        this.#result = null;
        this.#failure = null;

        // Shape, ordering, capacity and checkpoint hash checks above cannot load a
        // malformed candidate into the game. Validation also precedes the first load.
        this.#preparedPath =
            typeof this.#adapter.prepareSnapshot === 'function' &&
            typeof this.#adapter.loadPreparedSnapshot === 'function';
        // prepareSnapshot must perform all existing validation, including canonical
        // byte round-trip equivalence, and bind its owned state to this exact context.
        const PREPARED = this.#preparedPath
            ? this.#adapter.prepareSnapshot(this.#candidate.checkpoint.bytes.slice(), this.#context(this.#tick))
            : null;
        if (
            this.#preparedPath
                ? !PREPARED
                : this.#adapter.validateSnapshot(
                      this.#candidate.checkpoint.bytes.slice(),
                      this.#context(this.#tick),
                  ) !== true
        ) {
            throw new Error('adapter rejected bootstrap checkpoint');
        }
        try {
            if (this.#preparedPath) {
                this.#adapter.loadPreparedSnapshot(PREPARED, this.#context(this.#tick));
            } else {
                this.#adapter.load(this.#candidate.checkpoint.bytes.slice());
                if (!equalBytes(this.#save(), this.#candidate.checkpoint.bytes)) {
                    throw new Error('bootstrap checkpoint round-trip mismatch');
                }
            }
        } catch (error) {
            this.#restore(error);
        }
        return Object.freeze({
            get tick() {
                return OWNER.#tick;
            },
            get targetTick() {
                return OWNER.#candidate.tick;
            },
            get status() {
                return OWNER.#status;
            },
            get done() {
                return OWNER.#status === 'done';
            },
            get result() {
                return OWNER.#result;
            },
            get failure() {
                return OWNER.#failure;
            },
            pulse: this.#pulse,
            cancel: this.#cancel,
        });
    }
    #save() {
        const DATA = saveSnapshot(this.#adapter, this.#snapshotBuffer);
        if (!DATA.length || DATA.length > this.#maxSnapshotBytes) {
            throw new RangeError('bootstrap adapter snapshot size');
        }
        return DATA.slice();
    }
    #context = (tick) => ({
        tick,
        tickRate: this.#candidate.tickRate,
        players: this.#candidate.players.slice(),
        simulationVersion: this.#candidate.simulationVersion,
        seed: this.#candidate.seed,
    });
    #restore(error) {
        this.#failure = error instanceof Error ? error : new Error(String(error));
        this.#status = 'failed';
        try {
            this.#adapter.load(this.#original.slice());
        } catch (restoreError) {
            this.#failure = new AggregateError(
                [this.#failure, restoreError],
                'bootstrap replay failed and original snapshot restoration failed',
            );
        }
        throw this.#failure;
    }
    #pulse = () => {
        if (this.#failure) {
            throw this.#failure;
        }
        if (this.#status !== 'catching-up') {
            return Object.freeze({
                status: this.#status,
                tick: this.#tick,
                targetTick: this.#candidate.tick,
                steps: 0,
                ...(this.#result ?? {}),
            });
        }
        let steps = 0;
        const STARTED = (0, this.#clock)();
        try {
            while (
                this.#tick < this.#candidate.tick &&
                steps < this.#maxCatchupSteps &&
                (steps === 0 || (0, this.#clock)() - STARTED < this.#maxCatchupMs)
            ) {
                const FRAME = this.#candidate.frames[this.#tick - this.#candidate.checkpoint.tick];
                runSimulationFrame(this.#adapter, {
                    tick: this.#tick,
                    tickRate: this.#candidate.tickRate,
                    inputs: FRAME.inputs,
                    resimulating: true,
                    recovering: true,
                    replaying: true,
                });
                this.#tick++;
                steps++;
            }
            if (this.#tick === this.#candidate.tick) {
                const UNCHANGED = this.#preparedPath && this.#candidate.tick === this.#candidate.checkpoint.tick;
                const FINAL = UNCHANGED ? this.#candidate.checkpoint.bytes : this.#save();
                if (!UNCHANGED && hashBytes(FINAL) !== this.#candidate.hash) {
                    throw new Error('bootstrap final hash mismatch');
                }
                if (!UNCHANGED && this.#adapter.validateSnapshot(FINAL.slice(), this.#context(this.#tick)) !== true) {
                    throw new Error('adapter rejected bootstrap final state');
                }
                this.#status = 'done';
                this.#result = Object.freeze({
                    tick: this.#tick,
                    hash: this.#candidate.hash,
                });
            }
            return Object.freeze({
                status: this.#status,
                tick: this.#tick,
                targetTick: this.#candidate.tick,
                steps,
                ...(this.#result ?? {}),
            });
        } catch (error) {
            return this.#restore(error);
        }
    };
    #cancel = () => {
        if (this.#failure) {
            throw this.#failure;
        }
        if (this.#status === 'catching-up') {
            try {
                this.#adapter.load(this.#original.slice());
                this.#status = 'cancelled';
            } catch (error) {
                return this.#restore(error);
            }
        }
        return Object.freeze({
            status: this.#status,
            tick: this.#tick,
            targetTick: this.#candidate.tick,
            steps: 0,
            ...(this.#result ?? {}),
        });
    };
}

// Cooperative path is opt-in: factories and every pulse must do bounded work.
// The caller owns a paused adapter for the entire job, including original save.
function createCooperativeReplay(options, ...args) {
    return new CooperativeReplay().open(options, ...args);
}
class CooperativeReplay {
    #adapter;
    #candidate;
    #context;
    #maxSnapshotBytes;
    #maxCatchupSteps;
    #maxCatchupMs;
    #clock;
    #tick;
    #status;
    #phase;
    #result;
    #failure;
    #original;
    #final;
    #loaded;
    #job;
    #hash;
    #hashOffset;
    open({ adapter, candidate, context, maxSnapshotBytes, maxCatchupSteps, maxCatchupMs, clock }) {
        const OWNER = this;
        this.#adapter = adapter;
        this.#candidate = candidate;
        this.#context = context;
        this.#maxSnapshotBytes = maxSnapshotBytes;
        this.#maxCatchupSteps = maxCatchupSteps;
        this.#maxCatchupMs = maxCatchupMs;
        this.#clock = clock;

        this.#tick = this.#candidate.checkpoint.tick;
        this.#status = 'catching-up';
        this.#phase = 'checkpoint-hash';
        this.#result = null;
        this.#failure = null;

        this.#loaded = false;

        this.#hash = 2166136261;
        this.#hashOffset = 0;

        return Object.freeze({
            get tick() {
                return OWNER.#tick;
            },
            get targetTick() {
                return OWNER.#candidate.tick;
            },
            get status() {
                return OWNER.#status;
            },
            get done() {
                return OWNER.#status === 'done';
            },
            get result() {
                return OWNER.#result;
            },
            get failure() {
                return OWNER.#failure;
            },
            pulse: this.#pulse,
            cancel: this.#cancel,
        });
    }
    #own(value) {
        const DATA = bytes(value, 'bootstrap job snapshot');
        if (!DATA.length || DATA.length > this.#maxSnapshotBytes) {
            throw new RangeError('bootstrap adapter snapshot size');
        }
        return DATA.slice();
    }
    #checkJob(value) {
        if (!value || typeof value.pulse !== 'function' || typeof value.cancel !== 'function') {
            throw new TypeError('snapshot preparation job');
        }
        return value;
    }
    #fail(error) {
        this.#failure = error instanceof Error ? error : new Error(String(error));
        this.#status = 'failed';
        try {
            this.#job?.cancel();
        } catch {
            // Cancellation is best-effort; continue restoring the original state after failure.
        }
        this.#job = null;
        if (this.#loaded && this.#original) {
            try {
                this.#adapter.load(this.#original.slice());
            } catch (restoreError) {
                this.#failure = new AggregateError(
                    [this.#failure, restoreError],
                    'bootstrap replay failed and original snapshot restoration failed',
                );
            }
        }
        this.#original = this.#final = null;
        throw this.#failure;
    }
    #finish() {
        this.#status = 'done';
        this.#phase = 'done';
        this.#result = Object.freeze({
            tick: this.#tick,
            hash: this.#candidate.hash,
        });
        this.#original = this.#final = null;
    }
    #response(steps) {
        return Object.freeze({
            status: this.#status,
            tick: this.#tick,
            targetTick: this.#candidate.tick,
            steps,
            ...(this.#result ?? {}),
        });
    }
    #pulse = () => {
        if (this.#failure) {
            throw this.#failure;
        }
        if (this.#status !== 'catching-up') {
            return this.#response(0);
        }
        let steps = 0;
        const STARTED = (0, this.#clock)();
        try {
            if (this.#phase === 'checkpoint-hash') {
                do {
                    const END = Math.min(this.#candidate.checkpoint.bytes.length, this.#hashOffset + 65536);
                    this.#hash = hashBytes(
                        this.#candidate.checkpoint.bytes.subarray(this.#hashOffset, END),
                        this.#hash,
                    );
                    this.#hashOffset = END;
                } while (
                    this.#hashOffset < this.#candidate.checkpoint.bytes.length &&
                    (0, this.#clock)() - STARTED < this.#maxCatchupMs
                );
                if (this.#hashOffset === this.#candidate.checkpoint.bytes.length) {
                    if (this.#hash !== this.#candidate.checkpoint.hash) {
                        throw new Error('bootstrap checkpoint hash mismatch');
                    }
                    this.#hash = 2166136261;
                    this.#hashOffset = 0;
                    this.#phase = 'original';
                }
            } else if (this.#phase === 'original' || this.#phase === 'final') {
                this.#job ??= this.#checkJob(this.#adapter.saveJob());
                this.#job.pulse({
                    budgetMs: this.#maxCatchupMs,
                });
                if (this.#job.done) {
                    const DATA = this.#own(this.#job.result);
                    this.#job = null;
                    if (this.#phase === 'original') {
                        this.#original = DATA;
                        this.#phase = 'prepare';
                    } else {
                        this.#final = DATA;
                        this.#phase = 'hash';
                    }
                }
            } else if (this.#phase === 'prepare' || this.#phase === 'validate') {
                this.#job ??= this.#checkJob(
                    this.#adapter.prepareSnapshotJob(
                        (this.#phase === 'prepare' ? this.#candidate.checkpoint.bytes : this.#final).slice(),
                        (0, this.#context)(this.#tick),
                    ),
                );
                this.#job.pulse({
                    budgetMs: this.#maxCatchupMs,
                });
                if (this.#job.done) {
                    const TOKEN = this.#job.result;
                    this.#job = null;
                    if (!TOKEN) {
                        throw new Error('adapter rejected bootstrap snapshot');
                    }
                    if (this.#phase === 'validate') {
                        this.#finish();
                    } else {
                        this.#final = TOKEN;
                        this.#phase = 'install';
                    }
                }
            } else if (this.#phase === 'install') {
                const TOKEN = this.#final;
                this.#final = null;
                this.#loaded = true;
                this.#adapter.loadPreparedSnapshot(TOKEN, (0, this.#context)(this.#tick));
                if (this.#tick === this.#candidate.tick) {
                    this.#finish();
                } else {
                    this.#phase = 'replay';
                }
            } else if (this.#phase === 'replay') {
                while (
                    this.#tick < this.#candidate.tick &&
                    steps < this.#maxCatchupSteps &&
                    (steps === 0 || (0, this.#clock)() - STARTED < this.#maxCatchupMs)
                ) {
                    runSimulationFrame(this.#adapter, {
                        tick: this.#tick,
                        tickRate: this.#candidate.tickRate,
                        inputs: this.#candidate.frames[this.#tick - this.#candidate.checkpoint.tick].inputs,
                        resimulating: true,
                        recovering: true,
                        replaying: true,
                    });
                    this.#tick++;
                    steps++;
                }
                if (this.#tick === this.#candidate.tick) {
                    this.#phase = 'final';
                }
            } else if (this.#phase === 'hash') {
                do {
                    const END = Math.min(this.#final.length, this.#hashOffset + 65536);
                    this.#hash = hashBytes(this.#final.subarray(this.#hashOffset, END), this.#hash);
                    this.#hashOffset = END;
                } while (this.#hashOffset < this.#final.length && (0, this.#clock)() - STARTED < this.#maxCatchupMs);
                if (this.#hashOffset === this.#final.length) {
                    if (this.#hash !== this.#candidate.hash) {
                        throw new Error('bootstrap final hash mismatch');
                    }
                    this.#phase = 'validate';
                }
            }
            return this.#response(steps);
        } catch (error) {
            return this.#fail(error);
        }
    };
    #cancel = () => {
        if (this.#failure) {
            throw this.#failure;
        }
        if (this.#status === 'catching-up') {
            try {
                this.#job?.cancel();
                this.#job = null;
                if (this.#loaded) {
                    this.#adapter.load(this.#original.slice());
                }
            } catch (error) {
                return this.#fail(error);
            }
            this.#status = 'cancelled';
            this.#original = this.#final = null;
        }
        return this.#response(0);
    };
}
