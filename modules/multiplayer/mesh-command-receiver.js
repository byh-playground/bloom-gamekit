import { encodeRegionCommands, encodeRegionCommandSeal } from '../region-sync/index.js';
import { MAX_MANIFEST_BYTES, checkMeshPayloadBytes, reconstructMeshCommandManifest } from './mesh-command-wire.js';

const MAX_PENDING = 512;
const MAX_WAITING_SEALS = 24;
const MAX_LOOKAHEAD_TICKS = 36;

/** Input adapter for the existing GameKit command inbox. No alternate simulation authority.
 *
 * The selected live RTC connection supplies binding; direct command callers cannot assign a slot.
 * deliverCanonical receives the same ordinary GameKit frames a Star recipient already consumes.
 * requestExact must be scoped to the authenticated host/epoch and bounded by the injected carrier.
 */
export class MeshCommandReceiver {
    static #commandKey(tick, index, sequence) {
        return tick + ':' + index + ':' + sequence;
    }

    #epoch;
    #readBinding;
    #payloadBytes;
    #validCommand;
    #deliverProvisional;
    #deliverCanonical;
    #requestExact;
    #pending = new Map();
    #queue = Promise.resolve();
    #queued = 0;
    #cursor;
    #closed = false;

    constructor({
        epoch,
        startTick,
        readBinding,
        deliverProvisional,
        deliverCanonical,
        requestExact,
        payloadBytes,
        validCommand,
    }) {
        checkMeshPayloadBytes(payloadBytes);
        this.#payloadBytes = payloadBytes;
        this.#validCommand = validCommand;
        if (
            typeof validCommand !== 'function' ||
            !Number.isSafeInteger(epoch) ||
            epoch > 0xffffffff ||
            epoch < 0 ||
            !Number.isSafeInteger(startTick) ||
            startTick < 0 ||
            typeof readBinding !== 'function' ||
            typeof deliverProvisional !== 'function' ||
            typeof deliverCanonical !== 'function' ||
            typeof requestExact !== 'function'
        ) {
            throw new TypeError('Invalid mesh receiver adapter');
        }
        this.#epoch = epoch;
        this.#cursor = startTick;
        this.#readBinding = readBinding;
        this.#deliverProvisional = deliverProvisional;
        this.#deliverCanonical = deliverCanonical;
        this.#requestExact = requestExact;
    }

    direct(sender, { tick, sequence, payload } = {}) {
        if (
            this.#closed ||
            !Number.isSafeInteger(tick) ||
            tick < this.#cursor ||
            tick - this.#cursor >= MAX_LOOKAHEAD_TICKS ||
            !Number.isSafeInteger(sequence) ||
            sequence < 0 ||
            !(payload instanceof Uint8Array) ||
            payload.length !== this.#payloadBytes ||
            !this.#validCommand(payload)
        ) {
            return false;
        }
        const BINDING = this.#readBinding(sender);
        if (
            !BINDING ||
            BINDING.epoch !== this.#epoch ||
            !Number.isInteger(BINDING.playerIndex) ||
            BINDING.playerIndex < 0 ||
            BINDING.playerIndex > 255 ||
            !Number.isSafeInteger(BINDING.activeAt) ||
            tick < BINDING.activeAt
        ) {
            return false;
        }
        const { playerIndex: PLAYER_INDEX } = BINDING;
        const KEY = MeshCommandReceiver.#commandKey(tick, PLAYER_INDEX, sequence);
        if (this.#pending.has(KEY) || this.#pending.size >= MAX_PENDING) {
            return false;
        }
        const ROW = { tick, playerIndex: PLAYER_INDEX, sequence, payload: Uint8Array.from(payload) };
        this.#pending.set(KEY, ROW);
        this.#deliverProvisional({ ...ROW, payload: ROW.payload.slice() });
        return true;
    }

    seal(frame) {
        if (this.#closed) {
            return Promise.resolve(false);
        }
        if (!(frame instanceof Uint8Array) || frame.length > MAX_MANIFEST_BYTES || this.#queued >= MAX_WAITING_SEALS) {
            this.close();
            return Promise.reject(new Error('Mesh seal receiver capacity or frame error'));
        }
        const MESSAGE = Uint8Array.from(frame);
        this.#queued++;
        this.#queue = this.#queue
            .then(async () => {
                if (this.#closed) {
                    return false;
                }
                const { tick: TICK, commands: COMMANDS } = await reconstructMeshCommandManifest({
                    frame: MESSAGE,
                    payloadBytes: this.#payloadBytes,
                    epoch: this.#epoch,
                    getPayload: (at, playerIndex, sequence) =>
                        this.#pending.get(MeshCommandReceiver.#commandKey(at, playerIndex, sequence))?.payload,
                    getExactPayloads: (at) => {
                        if (at !== this.#cursor || this.#closed) {
                            throw new Error('Unexpected mesh seal boundary');
                        }
                        return this.#requestExact(at);
                    },
                });
                if (this.#closed) {
                    return false;
                }
                if (TICK !== this.#cursor) {
                    throw new Error('Noncontiguous mesh seal');
                }
                if (COMMANDS.length) {
                    this.#deliverCanonical(encodeRegionCommands(this.#epoch, COMMANDS));
                }
                this.#deliverCanonical(encodeRegionCommandSeal(this.#epoch, TICK, TICK + 1, COMMANDS.length));
                this.#cursor++;
                for (const [KEY, ROW] of this.#pending) {
                    if (ROW.tick <= TICK) {
                        this.#pending.delete(KEY);
                    }
                }
                return true;
            })
            .catch((error) => {
                this.close();
                throw error;
            })
            .finally(() => {
                this.#queued--;
            });
        return this.#queue;
    }

    close() {
        this.#closed = true;
        this.#pending.clear();
    }
}
