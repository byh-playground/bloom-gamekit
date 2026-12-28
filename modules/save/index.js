// 게임 저장 레코드 하나(키 하나)의 읽기·이관·검증·충돌 감지. 레코드의 의미와 규칙은 게임이 소유합니다.
// 저장되는 모양은 게임 데이터에 `schema`(버전)와 `revision`(쓰기 횟수)을 더한 평평한 객체입니다.

class SaveRules {
    static record(data, schema, revision) {
        return { ...data, schema, revision };
    }

    static data(record) {
        const COPY = { ...record };
        delete COPY.schema;
        delete COPY.revision;
        return COPY;
    }

    static integer(value) {
        return Number.isSafeInteger(value) && value >= 0;
    }
}

/** `kind`: 'conflict'(다른 탭이 먼저 저장), 'unreadable'(읽지 못한 저장, 원본 보존·쓰기 잠금), 'storage'(저장소 실패), 'closed'. */
export class SaveError extends Error {
    constructor(kind, message, cause) {
        super(message, cause === undefined ? undefined : { cause });
        this.name = 'SaveError';
        this.kind = kind;
    }
}

/**
 * @param {object} options
 * @param {{ transact: Function, channelName: string|null, close?: Function }} options.adapter 저장소 어댑터
 * @param {string} options.key 레코드 키
 * @param {number} options.version 현재 schema. 저장된 schema가 더 크면 읽지 못한 것으로 봅니다.
 * @param {() => object} options.create 레코드가 없을 때 만들 데이터
 * @param {(data: object) => void} options.validate 형식이 틀리면 던집니다
 * @param {Record<number, (data: object) => object>} [options.migrate] `migrate[n]`은 schema n 데이터를 n+1로 바꿉니다
 */
export function createSave(...args) {
    return new Save().open(...args);
}
class Save {
    #adapter;
    #key;
    #version;
    #create;
    #validate;
    #migrate;
    #listeners;
    #channel;
    #pending;
    #closed;
    #save;
    open({ adapter, key, version, create, validate, migrate = {} } = {}) {
        this.#adapter = adapter;
        this.#key = key;
        this.#version = version;
        this.#create = create;
        this.#validate = validate;
        this.#migrate = migrate;

        if (!this.#adapter || typeof this.#adapter.transact !== 'function') {
            throw new TypeError('save adapter must provide transact');
        }
        if (typeof this.#key !== 'string' || this.#key === '') {
            throw new TypeError('save key must be a non-empty string');
        }
        if (!Number.isSafeInteger(this.#version) || this.#version < 1) {
            throw new RangeError('save version must be a positive integer');
        }
        if (typeof this.#create !== 'function' || typeof this.#validate !== 'function') {
            throw new TypeError('save create and validate must be functions');
        }
        this.#listeners = new Set();
        this.#channel = null;
        this.#pending = Promise.resolve();
        this.#closed = false;
        if (this.#adapter.channelName && typeof BroadcastChannel !== 'undefined') {
            this.#channel = new BroadcastChannel(`${this.#adapter.channelName}:${this.#key}`);
            this.#channel.onmessage = (event) => {
                const REVISION = event.data?.revision;
                if (SaveRules.integer(REVISION) && this.#save.revision !== null && REVISION > this.#save.revision) {
                    for (const LISTENER of this.#listeners) {
                        LISTENER({ revision: REVISION });
                    }
                }
            };
        }

        this.#save = {
            /** 마지막으로 읽거나 저장한 데이터. 직접 고치지 말고 update로 바꿉니다. */
            data: null,
            revision: null,
            /** 읽지 못한 저장을 만나면 true. 원본을 덮어쓰지 않도록 update를 거부합니다. */
            locked: false,
            /** 저장소에서 다시 읽습니다. 없으면 create로 만들고, 낮은 schema는 이관해 저장합니다. */
            load: this.#load,
            /**
             * 현재 데이터의 복사본을 고쳐 저장합니다. mutate가 false를 반환하면 저장하지 않습니다.
             * 저장소의 revision이 마지막으로 읽은 것과 다르면 아무것도 쓰지 않고 conflict를 던집니다.
             */
            update: this.#update,
            /**
             * 저장된 레코드를 버리고 `create()`로 새로 만들어 저장합니다. 읽지 못한 저장도 덮어쓰고 잠금을 풉니다.
             * 되돌릴 수 없으므로 게임이 사용자 확인을 받은 뒤에만 부릅니다. 다른 탭이 알도록 revision은 이어서 올립니다.
             */
            reset: this.#reset,
            /** 다른 탭이 이 레코드를 저장하면 `{revision}`으로 부릅니다. 해제 함수를 반환합니다. */
            onExternalChange: this.#onExternalChange,
            dispose: this.#dispose,
        };
        return this.#save;
    }
    #read(stored) {
        if (stored instanceof SaveError) {
            throw stored;
        }
        if (stored === undefined) {
            const CREATED = (0, this.#create)();
            (0, this.#validate)(CREATED);
            return { record: SaveRules.record(CREATED, this.#version, 0), write: true };
        }
        if (
            !stored ||
            typeof stored !== 'object' ||
            !SaveRules.integer(stored.schema) ||
            !SaveRules.integer(stored.revision)
        ) {
            throw new SaveError('unreadable', 'saved record has no schema or revision');
        }
        if (stored.schema > this.#version) {
            throw new SaveError('unreadable', `saved schema ${stored.schema} is newer than ${this.#version}`);
        }
        let data = SaveRules.data(stored);
        for (let schema = stored.schema; schema < this.#version; schema++) {
            if (typeof this.#migrate[schema] !== 'function') {
                throw new SaveError('unreadable', `no migration from schema ${schema}`);
            }
            try {
                data = this.#migrate[schema](data);
            } catch (error) {
                throw new SaveError('unreadable', `saved record failed migration from schema ${schema}`, error);
            }
        }
        try {
            (0, this.#validate)(data);
        } catch (error) {
            throw new SaveError('unreadable', 'saved record failed validation', error);
        }
        const MIGRATED = stored.schema !== this.#version;
        return { record: SaveRules.record(data, this.#version, stored.revision + (MIGRATED ? 1 : 0)), write: MIGRATED };
    }
    #queue(operation) {
        const RUN = this.#pending.then(() => {
            if (this.#closed) {
                throw new SaveError('closed', 'save is closed');
            }
            return operation();
        });
        this.#pending = RUN.catch(() => {});
        return RUN;
    }
    #commit(record, written) {
        this.#save.data = SaveRules.data(record);
        this.#save.revision = record.revision;
        if (written) {
            this.#channel?.postMessage({ revision: record.revision });
        }
        return this.#save.data;
    }
    #load = () => {
        return this.#queue(async () => {
            let written = false,
                record;
            try {
                record = await this.#adapter.transact(this.#key, (stored) => {
                    const RESULT = this.#read(stored);
                    written = RESULT.write;
                    return { value: RESULT.record, write: RESULT.write };
                });
            } catch (error) {
                if (error instanceof SaveError && error.kind === 'unreadable') {
                    this.#save.locked = true;
                }
                throw error;
            }
            this.#save.locked = false;
            return this.#commit(record, written);
        });
    };
    #update = (mutate) => {
        return this.#queue(async () => {
            if (this.#save.locked) {
                throw new SaveError('unreadable', 'saved record is unreadable and preserved');
            }
            if (this.#save.revision === null) {
                throw new Error('load before update');
            }
            let written = false;
            const UPDATED = await this.#adapter.transact(this.#key, (stored) => {
                if (stored instanceof SaveError) {
                    throw stored;
                }
                if (!stored || stored.revision !== this.#save.revision || stored.schema !== this.#version) {
                    throw new SaveError('conflict', 'saved record changed elsewhere');
                }
                const NEXT = structuredClone(SaveRules.data(stored));
                if (mutate(NEXT) === false) {
                    return { value: stored, write: false };
                }
                (0, this.#validate)(NEXT);
                written = true;
                return { value: SaveRules.record(NEXT, this.#version, stored.revision + 1), write: true };
            });
            return this.#commit(UPDATED, written);
        });
    };
    #reset = () => {
        return this.#queue(async () => {
            const CREATED = (0, this.#create)();
            (0, this.#validate)(CREATED);
            const RECORD_RESET = await this.#adapter.transact(this.#key, (stored) => ({
                value: SaveRules.record(
                    CREATED,
                    this.#version,
                    SaveRules.integer(stored?.revision) ? stored.revision + 1 : 0,
                ),
                write: true,
            }));
            this.#save.locked = false;
            return this.#commit(RECORD_RESET, true);
        });
    };
    #onExternalChange = (listener) => {
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
    #dispose = () => {
        this.#closed = true;
        this.#listeners.clear();
        this.#channel?.close();
        this.#channel = null;
        this.#adapter.close?.();
    };
}

/** 브라우저 IndexedDB의 `store` 객체 저장소에 키별 레코드를 둡니다. 읽기·쓰기는 한 트랜잭션입니다. */
export function indexedDbAdapter(...args) {
    return new IndexedDbAdapter().open(...args);
}
class IndexedDbAdapter {
    #database;
    #store;
    #indexedDB;
    #opening;
    open({ database, store = 'records', indexedDB = globalThis.indexedDB } = {}) {
        this.#database = database;
        this.#store = store;
        this.#indexedDB = indexedDB;

        if (!this.#indexedDB) {
            throw new SaveError('storage', 'IndexedDB is not available');
        }
        this.#opening = null;

        return {
            channelName: `idb:${this.#database}:${this.#store}`,
            transact: this.#transact,
            close: this.#close,
        };
    }
    #open() {
        return (this.#opening ??= new Promise((resolve, reject) => {
            const REQUEST = this.#indexedDB.open(this.#database, 1);
            REQUEST.onupgradeneeded = () => {
                if (!REQUEST.result.objectStoreNames.contains(this.#store)) {
                    REQUEST.result.createObjectStore(this.#store);
                }
            };
            REQUEST.onblocked = () => reject(new SaveError('storage', 'IndexedDB open is blocked by another tab'));
            REQUEST.onerror = () => reject(new SaveError('storage', 'IndexedDB open failed', REQUEST.error));
            REQUEST.onsuccess = () => {
                const DB = REQUEST.result;
                DB.onversionchange = () => {
                    DB.close();
                    this.#opening = null;
                };
                resolve(DB);
            };
        }));
    }
    #transact = async (key, body) => {
        const DB = await this.#open();
        return new Promise((resolve, reject) => {
            let tx;
            try {
                tx = DB.transaction(this.#store, 'readwrite');
            } catch (error) {
                reject(new SaveError('storage', 'IndexedDB transaction failed', error));
                return;
            }
            const TX = tx,
                OBJECTS = TX.objectStore(this.#store);
            let failure = null,
                result;
            TX.oncomplete = () => resolve(result);
            TX.onabort = () =>
                reject(
                    failure ??
                        new SaveError(
                            'storage',
                            TX.error?.name === 'QuotaExceededError'
                                ? 'storage quota exceeded'
                                : 'IndexedDB write failed',
                            TX.error,
                        ),
                );
            const REQUEST = OBJECTS.get(key);
            REQUEST.onsuccess = () => {
                try {
                    const { value: VALUE, write: WRITE } = body(REQUEST.result);
                    if (WRITE) {
                        OBJECTS.put(VALUE, key);
                    }
                    result = VALUE;
                } catch (error) {
                    failure = error;
                    TX.abort();
                }
            };
        });
    };
    #close = () => {
        this.#opening?.then((db) => db.close());
        this.#opening = null;
    };
}

/** localStorage(또는 같은 getItem/setItem 계약)에 JSON으로 둡니다. 한 탭 안에서는 읽기·쓰기가 끊기지 않습니다. */
export function localStorageAdapter(...args) {
    return new LocalStorageAdapter().open(...args);
}
class LocalStorageAdapter {
    #prefix;
    #storage;
    open({ prefix = '', storage = globalThis.localStorage } = {}) {
        this.#prefix = prefix;
        this.#storage = storage;

        if (!this.#storage) {
            throw new SaveError('storage', 'localStorage is not available');
        }
        return {
            channelName: `local:${this.#prefix}`,
            transact: this.#transact,
        };
    }
    #transact = async (key, body) => {
        let text, stored;
        try {
            text = this.#storage.getItem(this.#prefix + key);
        } catch (error) {
            throw new SaveError('storage', 'localStorage read failed', error);
        }
        try {
            stored = text === null ? undefined : JSON.parse(text);
        } catch (error) {
            // 읽기는 이 오류를 던지고, reset은 무시하고 덮어씁니다.
            stored = new SaveError('unreadable', 'saved text is not JSON', error);
        }
        const { value: VALUE, write: WRITE } = body(stored);
        if (WRITE) {
            try {
                this.#storage.setItem(this.#prefix + key, JSON.stringify(VALUE));
            } catch (error) {
                throw new SaveError(
                    'storage',
                    error?.name === 'QuotaExceededError' ? 'storage quota exceeded' : 'localStorage write failed',
                    error,
                );
            }
        }
        return VALUE;
    };
}

/** 메모리에만 둡니다. 디버그 장면·시험의 픽스처용이며 다른 탭에 알리지 않습니다. */
export function memoryAdapter(...args) {
    return new MemoryAdapter().open(...args);
}
class MemoryAdapter {
    #records;
    open(records = {}) {
        this.#records = new Map(Object.entries(structuredClone(records)));
        return {
            channelName: null,
            transact: this.#transact,
        };
    }
    #transact = async (key, body) => {
        const { value: VALUE, write: WRITE } = body(structuredClone(this.#records.get(key)));
        if (WRITE) {
            this.#records.set(key, structuredClone(VALUE));
        }
        return structuredClone(VALUE);
    };
}
