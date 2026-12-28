import { nostrToHex } from './nostr-crypto.js';
// 같은 페이지 안의 방 연결끼리만 신호를 주고받는 전달자. 방마다 하나의 버스를 공유한다.
const LOCAL_BUSES = new Map();
const HEX32 = /^[0-9a-f]{64}$/;
/**
 * `createNostrSignaler`와 같은 Signaler 계약을 만족하는 페이지 안 신호 전달자입니다.
 * 릴레이·서명·네트워크 없이 같은 `namespace`·`room`의 다른 전달자에게만 배달합니다.
 * 배달은 마이크로태스크에서 하며 메시지는 JSON으로 복사합니다. 구독하기 전에 온 메시지는 보관하지 않습니다.
 */
export async function createLocalSignaler(...args) {
    return new LocalSignaler().open(...args);
}
class LocalSignaler {
    #room;
    #signal;
    #identity;
    #key;
    #id;
    #listeners;
    #closed;
    async open({ room, namespace = 'rollback-netcode', onStatus = () => {}, signal, identity } = {}) {
        this.#room = room;
        this.#signal = signal;
        this.#identity = identity;

        if (this.#signal?.aborted) {
            throw new Error('Local signaler aborted');
        }
        if (typeof this.#room !== 'string' || !/^\d{4}$/.test(this.#room)) {
            throw new TypeError('room must contain exactly four ASCII digits');
        }
        if (typeof namespace !== 'string' || namespace.trim().length === 0) {
            throw new TypeError('namespace must be a nonempty string');
        }
        if (this.#identity && (!HEX32.test(this.#identity.id) || typeof this.#identity.close !== 'function')) {
            throw new TypeError('Local signaler identity capability');
        }
        this.#key = `${namespace}\u0000${this.#room}`;
        this.#id = this.#identity?.id ?? nostrToHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
        this.#listeners = new Set();
        this.#closed = false;
        const MEMBER = { id: this.#id, deliver: null };
        let members = LOCAL_BUSES.get(this.#key);
        if (!members) {
            members = new Map();
            LOCAL_BUSES.set(this.#key, members);
        }
        if (members.has(this.#id)) {
            throw new Error('Local signaler identity is already connected to this room');
        }
        members.set(this.#id, MEMBER);
        MEMBER.deliver = (envelope) => {
            if (this.#closed) {
                return;
            }
            for (const LISTENER of [...this.#listeners]) {
                try {
                    LISTENER(envelope);
                } catch (error) {
                    onStatus({
                        type: 'signaler',
                        transport: 'local',
                        status: 'error',
                        message: String(error?.message ?? error),
                    });
                }
            }
        };

        this.#signal?.addEventListener('abort', this.#close, { once: true });
        onStatus({ type: 'signaler', transport: 'local', status: 'connected' });
        return {
            id: this.#id,
            room: this.#room,
            send: this.#send,
            subscribe: this.#subscribe,
            close: this.#close,
        };
    }
    #close = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#signal?.removeEventListener('abort', this.#close);
        const CURRENT = LOCAL_BUSES.get(this.#key);
        CURRENT?.delete(this.#id);
        if (CURRENT?.size === 0) {
            LOCAL_BUSES.delete(this.#key);
        }
        this.#listeners.clear();
        this.#identity?.close();
    };
    #send = async (to, message) => {
        if (this.#closed) {
            throw new Error('Local signaler closed');
        }
        if (to !== '*' && !HEX32.test(to)) {
            throw new TypeError('Local recipient must be a lowercase public key or *');
        }
        const COPY = JSON.parse(JSON.stringify(message));
        for (const [PEER_ID, PEER] of LOCAL_BUSES.get(this.#key) ?? []) {
            if (PEER_ID !== this.#id && (to === '*' || to === PEER_ID)) {
                queueMicrotask(() => PEER.deliver({ from: this.#id, to, message: JSON.parse(JSON.stringify(COPY)) }));
            }
        }
    };
    #subscribe = (listener) => {
        if (this.#closed) {
            throw new Error('Local signaler closed');
        }
        if (typeof listener !== 'function') {
            throw new TypeError('Signaling subscriber must be a function');
        }
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
}
