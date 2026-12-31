import { nostrOrder, nostrBytesToNumber, nostrToHex, nostrFromHex, nostrPublicKey, nostrSign } from './nostr-crypto.js';
import { integer } from '../deterministic/utilities.js';
import { createSave as CREATE_SAVE, SaveError as SAVE_ERROR } from '../save/index.js';

class RoomResumeIdentityRules {
    static scopeNamespace(namespace, fixedGroup = false) {
        if (typeof namespace !== 'string' || !namespace.trim() || typeof fixedGroup !== 'boolean') {
            throw new TypeError('resume namespace');
        }
        return fixedGroup ? namespace + ':fixed-v1' : namespace;
    }
    static unreadable(error) {
        return error instanceof SAVE_ERROR && error.kind === 'unreadable';
    }

    static identitySave({ adapter, key }, { namespace, room }) {
        return {
            adapter,
            key: key ?? `bloom-gamekit:dynamic-v2:${namespace}:${room}`,
            version: 1,
            create: () => ({ identity: null }),
            validate(data) {
                const VALUE = data?.identity;
                if (VALUE === null) {
                    return;
                }
                if (
                    !VALUE ||
                    typeof VALUE !== 'object' ||
                    VALUE.namespace !== namespace ||
                    VALUE.room !== room ||
                    !HEX32.test(VALUE.id) ||
                    !HEX32.test(VALUE.secret) ||
                    !Number.isSafeInteger(VALUE.createdAt) ||
                    !Number.isSafeInteger(VALUE.expiresAt) ||
                    VALUE.expiresAt - VALUE.createdAt > DAY_MS ||
                    (VALUE.sessionId !== null &&
                        (typeof VALUE.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(VALUE.sessionId))) ||
                    !Array.isArray(VALUE.players) ||
                    VALUE.players.length > 5 ||
                    VALUE.players.some((id) => !HEX32.test(id)) ||
                    new Set(VALUE.players).size !== VALUE.players.length ||
                    (VALUE.fixedHostId !== undefined &&
                        (!VALUE.players.includes(VALUE.fixedHostId) || typeof VALUE.fixedArmed !== 'boolean')) ||
                    !Number.isSafeInteger(VALUE.epoch) ||
                    VALUE.epoch < 0 ||
                    VALUE.epoch > 65534 ||
                    (VALUE.coordinatorId !== null && !VALUE.players.includes(VALUE.coordinatorId))
                ) {
                    throw new TypeError('resume identity record');
                }
            },
        };
    }

    static resumeOptions({ key, lifetimeMs = 8 * 60 * 60 * 1000, reset = false } = {}) {
        integer(lifetimeMs, 'resume lifetimeMs', 1000, DAY_MS);
        if (key !== undefined && (typeof key !== 'string' || !key.length || key.length > 512)) {
            throw new TypeError('resume storage key');
        }
        if (typeof reset !== 'boolean') {
            throw new TypeError('resume reset');
        }
        return { lifetimeMs, reset };
    }

    /** Discards the stored room identity, readable or not. */
    static async resetRoomResume(resume, { namespace, room, fixedGroup = false }) {
        RoomResumeIdentityRules.resumeOptions(resume);
        const RECORD = createResumeRecord(
            RoomResumeIdentityRules.identitySave(resume, {
                namespace: RoomResumeIdentityRules.scopeNamespace(namespace, fixedGroup),
                room,
            }),
        );
        try {
            await RECORD.open(true);
        } finally {
            RECORD.release();
        }
    }
}
const RESET_ROOM_RESUME = RoomResumeIdentityRules.resetRoomResume,
    ROOM_RESUME_NAMESPACE = RoomResumeIdentityRules.scopeNamespace;
export { RESET_ROOM_RESUME as resetRoomResume, ROOM_RESUME_NAMESPACE as roomResumeNamespace };
const HEX32 = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const INVALID = 'invalid resume record; explicitly reset for a fresh room',
    EXPIRED = 'resume record expired; explicitly reset for a fresh room',
    UNAVAILABLE = 'resume storage unavailable';

/**
 * One save record written from synchronous room handlers. Writes run in call order. After `release()`
 * the save closes once queued writes finish; a later write reopens it with a fresh load.
 */
export function createResumeRecord(options, ...args) {
    return new ResumeRecord().open(options, ...args);
}
class ResumeRecord {
    #options;
    #save;
    #pending;
    #released;
    open(options) {
        this.#options = options;

        this.#save = null;
        this.#pending = Promise.resolve();
        this.#released = false;

        return {
            /** Reads the record, or discards whatever is stored (readable or not) when `reset` is true. */
            open: this.#open,
            /** Applies a synchronous `mutate` after every earlier write. */
            write: this.#write,
            release: this.#release,
        };
    }
    #settle() {
        if (!this.#released) {
            return;
        }
        const LAST = this.#pending;
        LAST.then(() => {
            if (this.#pending === LAST && this.#save) {
                this.#save.dispose();
                this.#save = null;
            }
        });
    }
    #run(operation) {
        const RESULT = this.#pending.then(operation);
        this.#pending = RESULT.then(
            () => {},
            () => {},
        );
        this.#settle();
        return RESULT;
    }
    #open = (reset) =>
        this.#run(() => {
            this.#save ??= CREATE_SAVE(this.#options);
            return reset ? this.#save.reset() : this.#save.load();
        });
    #write = (mutate) =>
        this.#run(async () => {
            if (!this.#save) {
                this.#save = CREATE_SAVE(this.#options);
                await this.#save.load();
            }
            return this.#save.update(mutate);
        });
    #release = () => {
        this.#released = true;
        this.#settle();
    };
}

/**
 * Internal opt-in resume identity kept in one save record. No plaintext credential is returned by the room.
 * Writes during play are queued; a failed one closes the identity and reaches `onWriteFailure`.
 */
export async function createRoomResumeIdentity(resume, options1, ...args) {
    return new RoomResumeIdentity().open(resume, options1, ...args);
}
class RoomResumeIdentity {
    #onWriteFailure;
    #record;
    #secret;
    #forgotten;
    #closed;
    #id;
    #recordValue;
    #metadata;
    async open(resume, { namespace, room, onWriteFailure }) {
        const OWNER = this;
        this.#onWriteFailure = onWriteFailure;

        const { lifetimeMs: LIFETIME_MS, reset: RESET } = RoomResumeIdentityRules.resumeOptions(resume);
        if (typeof this.#onWriteFailure !== 'function') {
            throw new TypeError('resume onWriteFailure');
        }
        this.#record = createResumeRecord(RoomResumeIdentityRules.identitySave(resume, { namespace, room }));
        let saved;

        this.#forgotten = false;
        this.#closed = false;
        try {
            try {
                ({ identity: saved } = await this.#record.open(RESET));
            } catch (error) {
                throw RoomResumeIdentityRules.unreadable(error) ? new Error(INVALID, { cause: error }) : error;
            }
            const NOW = Date.now();
            if (saved) {
                if (saved.expiresAt <= NOW) {
                    throw new Error(EXPIRED);
                }
                this.#secret = nostrFromHex(saved.secret);
                const SCALAR = nostrBytesToNumber(this.#secret);
                if (
                    saved.createdAt > NOW ||
                    SCALAR <= 0n ||
                    SCALAR >= nostrOrder ||
                    nostrToHex(nostrPublicKey(this.#secret)) !== saved.id
                ) {
                    throw new Error(INVALID);
                }
            } else {
                this.#secret = new Uint8Array(32);
                let valid = false;
                for (let attempt = 0; attempt < 16; attempt++) {
                    globalThis.crypto.getRandomValues(this.#secret);
                    const VALUE = nostrBytesToNumber(this.#secret);
                    if (VALUE > 0n && VALUE < nostrOrder) {
                        valid = true;
                        break;
                    }
                }
                if (!valid) {
                    throw new Error('resume identity generation failed');
                }
                const FRESH = {
                    namespace,
                    room,
                    id: nostrToHex(nostrPublicKey(this.#secret)),
                    secret: nostrToHex(this.#secret),
                    createdAt: NOW,
                    expiresAt: NOW + LIFETIME_MS,
                    sessionId: null,
                    coordinatorId: null,
                    epoch: 0,
                    players: [],
                };
                try {
                    await this.#record.write((draft) => {
                        draft.identity = FRESH;
                    });
                } catch (error) {
                    throw new Error(UNAVAILABLE, { cause: error });
                }
                saved = FRESH;
            }
        } catch (error) {
            this.#secret?.fill(0);
            this.#record.release();
            throw error;
        }
        this.#id = saved.id;
        this.#recordValue = saved;
        this.#metadata =
            saved.sessionId === null
                ? null
                : {
                      sessionId: saved.sessionId,
                      coordinatorId: saved.coordinatorId,
                      epoch: saved.epoch,
                      players: [...saved.players],
                      fixedHostId: saved.fixedHostId,
                      fixedArmed: saved.fixedArmed,
                  };

        return {
            metadata: this.#metadata,
            identity: {
                id: this.#id,
                sign(hash, auxiliary, cryptoImpl) {
                    if (OWNER.#closed) {
                        throw new Error('resume identity closed');
                    }
                    return nostrSign(hash, OWNER.#secret, auxiliary, cryptoImpl);
                },
                close: this.#close,
            },
            update: this.#update,
            forget: this.#forget,
        };
    }
    #close = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#secret.fill(0);
        this.#recordValue = null;
        this.#record.release();
    };
    #persist(value) {
        return this.#record
            .write((draft) => {
                draft.identity = value;
            })
            .then(() => true)
            .catch((error) => {
                this.#close();
                (0, this.#onWriteFailure)(error);
                return false;
            });
    }
    #update = (value) => {
        if (!this.#forgotten && !this.#closed) {
            this.#recordValue = {
                ...this.#recordValue,
                ...value,
                players: [...value.players],
            };
            return this.#persist(this.#recordValue);
        }
        return Promise.resolve(false);
    };
    #forget = () => {
        this.#forgotten = true;
        return this.#persist(null);
    };
}
