import { PROTOCOL_VERSION } from '../_rollback-shared/protocol.js';
import { integer } from '../deterministic/utilities.js';
import { createNostrSignaler } from './nostr.js';
import { nostrBytesToNumber, nostrEncoder, nostrOrder, nostrPublicKey, nostrSign, nostrToHex } from './nostr-crypto.js';
import { createRoomChannels } from './room-channels.js';
import { DEFAULT_ICE } from './webrtc.js';
// 같은 방 코드를 쓰는 다른 프로토콜(고정·동적·공개 방)과 신호가 섞이지 않게 하는 신호 네임스페이스 접미사.

class Room {
    static randomHex(length) {
        return nostrToHex(globalThis.crypto.getRandomValues(new Uint8Array(length)));
    }

    static deferred() {
        const RESULT = {};
        RESULT.promise = new Promise((resolve, reject) => {
            RESULT.resolve = resolve;
            RESULT.reject = reject;
        });
        // 아무도 기다리지 않는 실패가 unhandled rejection이 되지 않게 합니다. await하는 쪽은 그대로 거절을 받습니다.
        RESULT.promise.catch(() => {});
        return RESULT;
    }

    static description(value, type) {
        return (
            value !== null &&
            typeof value === 'object' &&
            value.type === type &&
            typeof value.sdp === 'string' &&
            value.sdp.length <= SDP_LIMIT
        );
    }

    static isSerial(value) {
        return Number.isSafeInteger(value) && value >= 1;
    }
}

const WIRE_SUFFIX = ':room-v2';
const WATCH_MS = 1000;
const ICE_BATCH_MS = 100;
const ICE_BATCH_LIMIT = 64;
const ICE_BUFFER_LIMIT = 128;
const SDP_LIMIT = 100 * 1024;
const SESSION_ID = /^[0-9a-f]{32}$/;
const CHANNEL_LABELS = ['inputs', 'control', 'app'];

/** 방 하나의 수명 동안 같은 서명 키를 유지해, 신호 전달자를 다시 만들어도 상대가 기억하는 id가 바뀌지 않게 합니다. */
function createMemoryIdentity(...args) {
    return new MemoryIdentity().open(...args);
}
class MemoryIdentity {
    #secret;
    #id;
    #released;
    open() {
        this.#secret = new Uint8Array(32);
        let valid = false;
        for (let attempt = 0; attempt < 16 && !valid; attempt++) {
            globalThis.crypto.getRandomValues(this.#secret);
            const VALUE = nostrBytesToNumber(this.#secret);
            valid = VALUE > 0n && VALUE < nostrOrder;
        }
        if (!valid) {
            throw new Error('Secure random secret generation failed');
        }
        this.#id = nostrToHex(nostrPublicKey(this.#secret));
        this.#released = false;
        return {
            id: this.#id,
            // 전달자가 닫힐 때 부르는 close는 키를 지우지 않습니다. 키는 방이 닫힐 때만 지웁니다.
            capability: this.#capability,
            release: this.#release,
        };
    }
    #capability = () => {
        const OWNER = this;
        return {
            id: this.#id,
            sign(hash, auxiliary, cryptoImpl) {
                if (OWNER.#released) {
                    throw new Error('room identity released');
                }
                return nostrSign(hash, OWNER.#secret, auxiliary, cryptoImpl);
            },
            close() {},
        };
    };
    #release = () => {
        this.#released = true;
        this.#secret.fill(0);
    };
}

/**
 * 4자리 코드로 만나는 1:1 방 연결. Nostr로 서로를 찾고 WebRTC로 연결하며, 끊기면 같은 방에서 스스로 다시 잇습니다.
 * 반환은 신호 전달자가 준비된 뒤(host는 방 코드 충돌 확인까지)이고 상대와의 연결은 `opened`/`state`로 지켜봅니다.
 */
export async function createNostrRoom(...args) {
    return new NostrRoom().open(...args);
}
class NostrRoom {
    #role;
    #room;
    #version;
    #relays;
    #rtcConfig;
    #timeoutMs;
    #reconnectTimeoutMs;
    #peerTimeoutMs;
    #retryMs;
    #disconnectGraceMs;
    #onStatus;
    #signal;
    #signalerFactory;
    #namespace;
    #host;
    #identity;
    #self;
    #controller;
    #listeners;
    #inflight;
    #hello;
    #state;
    #closed;
    #failure;
    #everOpened;
    #generation;
    #signaler;
    #unsubscribeSignals;
    #signalingEnabled;
    #signalFailures;
    #rebuilding;
    #chain;
    #current;
    #remoteId;
    #sessionId;
    #serialCounter;
    #lastOffer;
    #mismatchKey;
    #openedWaiter;
    #pulseTimer;
    #watchTimer;
    #deadlineTimer;
    #claim;
    #collided;
    #earlyIce;
    #channels;
    async open({
        role,
        room,
        namespace = 'rollback-netcode',
        version,
        relays,
        rtcConfig = { iceServers: DEFAULT_ICE },
        timeoutMs = 60000,
        reconnectTimeoutMs = 60000,
        peerTimeoutMs = 8000,
        retryMs = 1000,
        disconnectGraceMs = 2500,
        collisionCheckMs = 1200,
        onStatus = () => {},
        signal,
        signalerFactory = createNostrSignaler,
    } = {}) {
        const OWNER = this;
        this.#role = role;
        this.#room = room;
        this.#version = version;
        this.#relays = relays;
        this.#rtcConfig = rtcConfig;
        this.#timeoutMs = timeoutMs;
        this.#reconnectTimeoutMs = reconnectTimeoutMs;
        this.#peerTimeoutMs = peerTimeoutMs;
        this.#retryMs = retryMs;
        this.#disconnectGraceMs = disconnectGraceMs;
        this.#onStatus = onStatus;
        this.#signal = signal;
        this.#signalerFactory = signalerFactory;

        if (!['host', 'join'].includes(this.#role)) {
            throw new TypeError('room role');
        }
        if (typeof this.#version !== 'string' || this.#version.length < 1 || this.#version.length > 64) {
            throw new TypeError('room version must be a string of 1 to 64 characters');
        }
        integer(this.#timeoutMs, 'timeoutMs', 1, 3600000);
        integer(this.#reconnectTimeoutMs, 'reconnectTimeoutMs', 1, 3600000);
        integer(this.#peerTimeoutMs, 'peerTimeoutMs', 100, 120000);
        integer(this.#retryMs, 'retryMs', 10, 10000);
        integer(this.#disconnectGraceMs, 'disconnectGraceMs', 0, 60000);
        integer(collisionCheckMs, 'collisionCheckMs', 0, 10000);
        if (
            typeof namespace !== 'string' ||
            !namespace.trim() ||
            nostrEncoder.encode(namespace + WIRE_SUFFIX).length > 128
        ) {
            throw new TypeError('room namespace');
        }
        if (typeof this.#onStatus !== 'function' || typeof this.#signalerFactory !== 'function') {
            throw new TypeError('room adapter factories');
        }
        if (
            typeof globalThis.RTCPeerConnection !== 'function' ||
            this.#rtcConfig === null ||
            typeof this.#rtcConfig !== 'object'
        ) {
            throw new TypeError('WebRTC capability and rtcConfig object required');
        }
        if (this.#signal?.aborted) {
            throw new Error('room aborted');
        }
        if (!this.#room && this.#role === 'host') {
            this.#room = String(globalThis.crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
        }
        if (!/^\d{4}$/.test(this.#room ?? '')) {
            throw new TypeError('four-digit room');
        }
        // 잘못된 설정은 첫 협상에서 조용히 멈추지 않고 만들 때 던집니다.
        new globalThis.RTCPeerConnection(this.#rtcConfig).close();

        this.#namespace = namespace + WIRE_SUFFIX;
        this.#host = this.#role === 'host';
        this.#identity = createMemoryIdentity();
        this.#self = this.#identity.id;
        this.#controller = new AbortController();
        this.#listeners = new Set();
        this.#inflight = new Map();
        this.#hello = { version: this.#version, protocol: PROTOCOL_VERSION };
        this.#state = 'connecting';
        this.#closed = false;
        this.#failure = null;
        this.#everOpened = false;
        this.#generation = 0;
        this.#signaler = null;
        this.#unsubscribeSignals = null;
        this.#signalingEnabled = true;
        this.#signalFailures = 0;
        this.#rebuilding = null;
        this.#chain = Promise.resolve();
        this.#current = null;
        this.#remoteId = null;
        this.#sessionId = this.#host ? Room.randomHex(16) : null;
        this.#serialCounter = 0;
        this.#lastOffer = { peer: null, serial: 0 };
        this.#mismatchKey = '';
        this.#openedWaiter = Room.deferred();
        this.#pulseTimer = 0;
        this.#watchTimer = 0;
        this.#deadlineTimer = 0;
        this.#claim = null;
        this.#collided = false;
        this.#earlyIce = new Map();

        this.#channels = createRoomChannels({
            onError: this.#reportError,
            onSendFailure: () => queueMicrotask(() => this.#reconnect({ reason: 'send-failed' })),
        });

        /* ---------- 신호 ---------- */

        /** 같은 서명 키로 전달자를 다시 만듭니다. 상대가 기억하는 id가 유지되므로 짝이 바뀌지 않습니다. */

        /* ---------- 수명주기 ---------- */

        /** 현재 협상을 버립니다. 열린 적이 있으면 interrupted로 알리고, 아니면 실패한 시도로만 기록합니다. */

        /* ---------- 협상 ---------- */

        /** 연결이 잠시 disconnected가 되면 interrupted로 알리고, 유예 안에 돌아오면 같은 연결을 그대로 씁니다. */

        /* ---------- 신호 처리 ---------- */

        /* ---------- 시작 ---------- */
        this.#signal?.addEventListener('abort', this.#onAbort, { once: true });
        try {
            await this.#openSignaling();
            this.#emit('room', { namespace });
            if (this.#host && collisionCheckMs > 0) {
                // 먼저 열린 같은 코드의 host가 있으면 그쪽 presence를 듣고 실패합니다. 0이면 확인 없이 바로 돌아옵니다.
                await new Promise((resolve) => {
                    this.#claim = { resolve };
                    this.#claim.timer = setTimeout(resolve, collisionCheckMs);
                });
                clearTimeout(this.#claim.timer);
                this.#claim = null;
                if (this.#closed) {
                    throw new Error('room aborted');
                }
                if (this.#collided) {
                    throw Object.assign(new Error('room code is already in use; choose another four-digit code'), {
                        code: 'room-in-use',
                    });
                }
            }
        } catch (error) {
            this.#close('creation-failed');
            throw error;
        }
        this.#armDeadline(this.#timeoutMs, true);
        this.#emit('signaling-ready');
        this.#startPairing();
        return Object.freeze({
            get room() {
                return OWNER.#room;
            },
            role: this.#role,
            get sessionId() {
                return OWNER.#sessionId;
            },
            localPlayerId: this.#host ? 'a' : 'b',
            remotePlayerId: this.#host ? 'b' : 'a',
            get peerId() {
                return OWNER.#remoteId;
            },
            get state() {
                return OWNER.#state;
            },
            get generation() {
                return OWNER.#generation;
            },
            get failure() {
                return OWNER.#failure;
            },
            get closed() {
                return OWNER.#closed;
            },
            get opened() {
                return OWNER.#openedWaiter.promise;
            },
            get peerConnection() {
                return OWNER.#current?.pc ?? null;
            },
            transport: this.#channels.transport,
            app: this.#channels.app,
            subscribe: this.#subscribe,
            subscribeStatus: this.#subscribeStatus,
            reconnect: this.#reconnect,
            close: this.#close,
        });
    }
    #dispatch = (event) => {
        try {
            (0, this.#onStatus)(event);
        } catch {
            /* 관찰자의 예외는 방 상태를 바꾸지 않습니다. */
        }
        for (const LISTENER of [...this.#listeners]) {
            try {
                LISTENER(event);
            } catch {
                /* 관찰자의 예외는 방 상태를 바꾸지 않습니다. */
            }
        }
    };
    #emit(type, detail = {}) {
        this.#dispatch({ type, room: this.#room, role: this.#role, ...detail });
    }
    #reportError = (code, error) => {
        if (!this.#closed) {
            this.#emit('error', { code, error, message: String(error?.message ?? error) });
        }
    };
    #setState(next, detail = {}) {
        if (this.#state === next) {
            return;
        }
        const PREVIOUS = this.#state;
        this.#state = next;
        this.#channels.setState(next);
        this.#emit('state', { state: next, previous: PREVIOUS, generation: this.#generation, ...detail });
    }
    async #openSignaling() {
        const SIGNALER = await (0, this.#signalerFactory)({
            room: this.#room,
            namespace: this.#namespace,
            relays: this.#relays,
            signal: this.#controller.signal,
            timeoutMs: Math.min(this.#timeoutMs, 10000),
            onStatus: this.#dispatch,
            identity: this.#identity.capability(),
        });
        const VALID =
            SIGNALER &&
            ['send', 'subscribe', 'close'].every((key) => typeof SIGNALER[key] === 'function') &&
            SIGNALER.id === this.#self;
        if (this.#closed || !this.#signalingEnabled || !VALID) {
            SIGNALER?.close?.();
            if (!this.#closed && this.#signalingEnabled) {
                throw new TypeError('room signaler capability: the signaler must use the identity it is given');
            }
            throw new Error('room aborted');
        }
        this.#signaler = SIGNALER;
        this.#signalFailures = 0;
        this.#unsubscribeSignals = SIGNALER.subscribe(this.#onSignal);
    }
    #closeSignaling() {
        this.#unsubscribeSignals?.();
        this.#unsubscribeSignals = null;
        this.#signaler?.close();
        this.#signaler = null;
    }
    #rebuildSignaling() {
        if (this.#rebuilding) {
            return this.#rebuilding;
        }
        this.#closeSignaling();
        this.#rebuilding = (async () => {
            while (this.#signalingEnabled && !this.#closed && !this.#signaler) {
                try {
                    await this.#openSignaling();
                } catch (error) {
                    if (this.#signalingEnabled && !this.#closed) {
                        this.#reportError('signaling-unavailable', error);
                        await new Promise((resolve) => setTimeout(resolve, this.#retryMs));
                    }
                }
            }
            if (this.#signaler && this.#signalingEnabled && !this.#closed) {
                this.#emit('signaling-ready', { rebuilt: true });
                this.#startPairing();
            }
        })().finally(() => {
            this.#rebuilding = null;
        });
        return this.#rebuilding;
    }
    #publish(to, payload, key = null) {
        const SIGNALER = this.#signaler;
        if (!SIGNALER) {
            return Promise.resolve(false);
        }
        if (key && this.#inflight.has(key)) {
            return this.#inflight.get(key);
        }
        const PROMISE = Promise.resolve()
            .then(() => SIGNALER.send(to, payload))
            .then(
                () => {
                    if (this.#signaler === SIGNALER) {
                        this.#signalFailures = 0;
                    }
                    return true;
                },
                (error) => {
                    if (!this.#closed && this.#signaler === SIGNALER) {
                        this.#reportError('signal-error', error);
                        if (++this.#signalFailures >= 3) {
                            this.#rebuildSignaling();
                        }
                    }
                    return false;
                },
            )
            .finally(() => {
                if (key && this.#inflight.get(key) === PROMISE) {
                    this.#inflight.delete(key);
                }
            });
        if (key) {
            this.#inflight.set(key, PROMISE);
        }
        return PROMISE;
    }
    #pulse = () => {
        if (this.#closed || this.#current || !this.#signaler || this.#rebuilding || this.#claim) {
            return;
        }
        if (this.#host) {
            this.#publish('*', { type: 'presence', ...this.#hello }, 'pulse');
        } else {
            this.#publish(
                this.#remoteId ?? '*',
                {
                    type: 'discover',
                    ...this.#hello,
                    accepted: this.#lastOffer.serial,
                    acceptedFrom: this.#lastOffer.peer,
                },
                'pulse',
            );
        }
    };
    #startPairing() {
        this.#stopPairing();
        if (this.#closed || !this.#signalingEnabled || this.#state === 'failed') {
            return;
        }
        this.#pulseTimer = setInterval(this.#pulse, this.#retryMs);
        this.#pulse();
    }
    #stopPairing() {
        clearInterval(this.#pulseTimer);
        this.#pulseTimer = 0;
    }
    #armDeadline(ms, fresh) {
        if (this.#deadlineTimer && !fresh) {
            return;
        }
        clearTimeout(this.#deadlineTimer);
        this.#deadlineTimer = setTimeout(() => this.#fail(this.#everOpened ? 'reconnect-timeout' : 'timeout'), ms);
    }
    #clearDeadline() {
        clearTimeout(this.#deadlineTimer);
        this.#deadlineTimer = 0;
    }
    #startWatch() {
        this.#stopWatch();
        // 이벤트를 놓친 채널·연결 종료를 늦게라도 잡는 보조 점검입니다. 열려 있는 동안에만 돕니다.
        this.#watchTimer = setInterval(() => {
            const NEG = this.#current;
            if (!NEG?.opened) {
                return;
            }
            if (CHANNEL_LABELS.some((label) => NEG.channels[label].readyState !== 'open')) {
                this.#lose(NEG, 'datachannel-close');
            } else if (['failed', 'closed'].includes(NEG.pc.connectionState)) {
                this.#lose(NEG, 'rtc-' + NEG.pc.connectionState);
            }
        }, WATCH_MS);
    }
    #stopWatch() {
        clearInterval(this.#watchTimer);
        this.#watchTimer = 0;
    }
    #dropNegotiation() {
        const NEG = this.#current;
        if (!NEG) {
            return;
        }
        this.#current = null;
        clearTimeout(NEG.timer);
        clearTimeout(NEG.graceTimer);
        clearTimeout(NEG.iceTimer);
        this.#stopWatch();
        if (NEG.opened) {
            this.#channels.detach();
        }
        for (const CHANNEL of Object.values(NEG.channels)) {
            CHANNEL.onopen = CHANNEL.onclose = CHANNEL.onerror = null;
        }
        NEG.pc.onicecandidate = NEG.pc.onconnectionstatechange = NEG.pc.oniceconnectionstatechange = null;
        NEG.pc.ondatachannel = null;
        try {
            NEG.pc.close();
        } catch {
            /* 이미 닫힌 연결입니다. */
        }
    }
    #lose(neg, reason, { resume = true } = {}) {
        if (this.#closed || neg !== this.#current) {
            return;
        }
        const WAS_OPEN = neg.opened;
        this.#dropNegotiation();
        if (WAS_OPEN) {
            this.#setState('interrupted', { reason });
            this.#armDeadline(this.#reconnectTimeoutMs, false);
        } else {
            this.#emit('attempt-failed', { reason });
        }
        if (resume) {
            this.#startPairing();
        }
    }
    #fail(reason) {
        if (this.#closed || this.#state === 'failed') {
            return;
        }
        this.#dropNegotiation();
        this.#stopPairing();
        this.#clearDeadline();
        this.#signalingEnabled = false;
        this.#closeSignaling();
        this.#failure = Object.freeze({ reason, message: 'room failed: ' + reason });
        this.#setState('failed', { reason });
        if (!this.#everOpened) {
            this.#openedWaiter.reject(Object.assign(new Error(this.#failure.message), { code: reason }));
        }
    }
    #reconnect = ({ reason = 'manual', newPeer = false } = {}) => {
        if (typeof reason !== 'string' || reason.length < 1 || reason.length > 64 || typeof newPeer !== 'boolean') {
            throw new TypeError('reconnect options');
        }
        if (this.#closed) {
            return false;
        }
        const REVIVE = this.#state === 'failed';
        this.#dropNegotiation();
        if (newPeer) {
            this.#remoteId = null;
        }
        if (REVIVE) {
            this.#failure = null;
            this.#signalingEnabled = true;
            if (!this.#everOpened) {
                this.#openedWaiter = Room.deferred();
            }
        }
        this.#setState(this.#everOpened ? 'interrupted' : 'connecting', { reason, forced: true });
        this.#armDeadline(this.#everOpened ? this.#reconnectTimeoutMs : this.#timeoutMs, true);
        if (this.#signaler) {
            this.#startPairing();
        } else {
            this.#rebuildSignaling();
        }
        return true;
    };
    #close = (reason = 'closed') => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        this.#signalingEnabled = false;
        this.#signal?.removeEventListener('abort', this.#onAbort);
        this.#clearDeadline();
        this.#stopPairing();
        this.#dropNegotiation();
        this.#closeSignaling();
        this.#controller.abort();
        this.#identity.release();
        this.#claim?.resolve();
        if (!this.#everOpened) {
            this.#openedWaiter.reject(Object.assign(new Error('room closed: ' + reason), { code: reason }));
        }
        this.#setState('closed', { reason });
        this.#channels.close();
        this.#listeners.clear();
    };
    #onAbort = () => {
        this.#close('aborted');
    };
    #createNegotiation(number, initiator) {
        const PC = new globalThis.RTCPeerConnection(this.#rtcConfig);
        const NEG = {
            serial: number,
            initiator,
            pc: PC,
            channels: {},
            pendingIce: [],
            outgoingIce: [],
            remoteSet: false,
            opened: false,
            timer: 0,
            graceTimer: 0,
            iceTimer: 0,
        };
        this.#current = NEG;
        PC.onicecandidate = (event) => this.#queueCandidate(NEG, event.candidate);
        PC.onconnectionstatechange = PC.oniceconnectionstatechange = () => this.#watchConnection(NEG);
        PC.ondatachannel = (event) => this.#bindChannel(NEG, event.channel);
        if (initiator) {
            this.#bindChannel(NEG, PC.createDataChannel('inputs', { ordered: false, maxRetransmits: 0 }));
            this.#bindChannel(NEG, PC.createDataChannel('control', { ordered: true }));
            this.#bindChannel(NEG, PC.createDataChannel('app', { ordered: true }));
        }
        NEG.timer = setTimeout(() => this.#lose(NEG, 'connect-timeout'), this.#peerTimeoutMs);
        return NEG;
    }
    #bindChannel(neg, channel) {
        if (neg !== this.#current || !CHANNEL_LABELS.includes(channel.label) || neg.channels[channel.label]) {
            channel.close();
            return;
        }
        neg.channels[channel.label] = channel;
        channel.onopen = () => this.#maybeOpen(neg);
        channel.onclose = () => this.#lose(neg, 'datachannel-close');
        // 연결을 잃으며 나오는 오류는 close 이벤트가 interrupted로 알립니다. 열린 채널의 오류만 따로 알립니다.
        channel.onerror = (event) => {
            if (channel.readyState === 'open') {
                this.#reportError('channel-error', event?.error ?? event);
            }
        };
        this.#maybeOpen(neg);
    }
    #maybeOpen(neg) {
        if (
            neg !== this.#current ||
            neg.opened ||
            CHANNEL_LABELS.some((label) => neg.channels[label]?.readyState !== 'open')
        ) {
            return;
        }
        neg.opened = true;
        clearTimeout(neg.timer);
        this.#channels.attach(neg.channels);
        this.#everOpened = true;
        this.#generation++;
        this.#mismatchKey = '';
        this.#clearDeadline();
        this.#stopPairing();
        this.#startWatch();
        this.#openedWaiter.resolve();
        this.#setState('open', { reconnect: this.#generation > 1 });
    }
    #watchConnection(neg) {
        if (this.#closed || neg !== this.#current) {
            return;
        }
        const CONNECTION = neg.pc.connectionState;
        const ICE = neg.pc.iceConnectionState;
        if (CONNECTION === 'failed' || CONNECTION === 'closed' || ICE === 'failed') {
            this.#lose(neg, 'rtc-' + (CONNECTION === 'closed' ? 'closed' : 'failed'));
        } else if (CONNECTION === 'disconnected' || ICE === 'disconnected') {
            if (neg.opened) {
                this.#setState('interrupted', { reason: 'rtc-disconnected' });
            }
            if (!neg.graceTimer) {
                neg.graceTimer = setTimeout(() => {
                    neg.graceTimer = 0;
                    if (
                        neg === this.#current &&
                        ['disconnected', 'failed', 'closed'].includes(neg.pc.connectionState)
                    ) {
                        this.#lose(neg, 'rtc-disconnected');
                    }
                }, this.#disconnectGraceMs);
            }
        } else {
            clearTimeout(neg.graceTimer);
            neg.graceTimer = 0;
            if (neg.opened && this.#state === 'interrupted') {
                this.#setState('open', { reconnect: true, healed: true });
            }
        }
    }
    #queueCandidate(neg, candidate) {
        if (neg !== this.#current) {
            return;
        }
        if (candidate) {
            if (neg.outgoingIce.length < ICE_BUFFER_LIMIT) {
                neg.outgoingIce.push(candidate.toJSON());
            }
            clearTimeout(neg.iceTimer);
            neg.iceTimer = setTimeout(() => this.#flushCandidates(neg), ICE_BATCH_MS);
        } else {
            this.#flushCandidates(neg);
        }
    }
    #flushCandidates(neg) {
        clearTimeout(neg.iceTimer);
        if (neg !== this.#current || !this.#remoteId) {
            return;
        }
        while (neg.outgoingIce.length) {
            this.#publish(this.#remoteId, {
                type: 'ice',
                serial: neg.serial,
                candidates: neg.outgoingIce.splice(0, ICE_BATCH_LIMIT),
            });
        }
    }
    async #addCandidates(neg, candidates) {
        for (const CANDIDATE of candidates) {
            if (neg !== this.#current) {
                return;
            }
            try {
                await neg.pc.addIceCandidate(CANDIDATE);
            } catch (error) {
                if (neg === this.#current) {
                    this.#reportError('ice-candidate', error);
                }
            }
        }
    }
    async #settleRemote(neg, remote) {
        await neg.pc.setRemoteDescription({ type: remote.type, sdp: remote.sdp });
        if (neg !== this.#current) {
            return false;
        }
        neg.remoteSet = true;
        await this.#addCandidates(neg, neg.pendingIce.splice(0));
        return neg === this.#current;
    }
    #failNegotiation(neg, error) {
        if (neg === this.#current) {
            this.#reportError('negotiation', error);
            this.#lose(neg, 'negotiation-error');
        }
    }
    #mismatchOf(message) {
        if (typeof message.version !== 'string' || !Number.isSafeInteger(message.protocol)) {
            return undefined;
        }
        if (message.protocol !== PROTOCOL_VERSION) {
            return { kind: 'protocol', local: PROTOCOL_VERSION, remote: message.protocol };
        }
        return message.version === this.#version
            ? null
            : { kind: 'version', local: this.#version, remote: message.version };
    }
    #reportMismatch(peerId, mismatch) {
        const KEY = `${peerId}:${mismatch.kind}:${mismatch.remote}`;
        if (this.#mismatchKey !== KEY) {
            this.#mismatchKey = KEY;
            this.#emit('version-mismatch', { peerId, ...mismatch });
        }
    }
    #onSignal = (envelope) => {
        const { from: FROM, to: TO, message: MESSAGE } = envelope ?? {};
        if (this.#closed || !this.#signalingEnabled || FROM === this.#self || (TO !== '*' && TO !== this.#self)) {
            return;
        }
        if (MESSAGE === null || typeof MESSAGE !== 'object' || typeof FROM !== 'string') {
            return;
        }
        this.#chain = this.#chain
            .then(() => this.#handleSignal(FROM, MESSAGE))
            .catch((error) => this.#reportError('signal', error));
    };
    #handleSignal(from, message) {
        if (this.#closed || !this.#signalingEnabled) {
            return undefined;
        }
        switch (message.type) {
            case 'presence':
                return this.#onPresence(from, message);
            case 'discover':
                return this.#onDiscover(from, message);
            case 'offer':
                return this.#onOffer(from, message);
            case 'answer':
                return this.#onAnswer(from, message);
            case 'ice':
                return this.#onIce(from, message);
            default:
                return undefined;
        }
    }
    #onPresence(from, message) {
        if (this.#host) {
            // 같은 방 코드로 먼저 열린 다른 host입니다.
            this.#collided = this.#collided || !!this.#claim;
            return;
        }
        if (this.#current || (this.#remoteId && from !== this.#remoteId)) {
            return;
        }
        const MISMATCH = this.#mismatchOf(message);
        if (MISMATCH) {
            this.#reportMismatch(from, MISMATCH);
            this.#fail('version-mismatch');
        }
    }
    async #onDiscover(from, message) {
        if (!this.#host || this.#claim) {
            return;
        }
        const MISMATCH = this.#mismatchOf(message);
        if (MISMATCH === undefined) {
            return;
        }
        if (MISMATCH) {
            // 연결을 시도하기 전에 양쪽에 알립니다. 게스트는 host의 presence로 불일치를 압니다.
            this.#reportMismatch(from, MISMATCH);
            this.#publish(from, { type: 'presence', ...this.#hello });
            return;
        }
        if (this.#remoteId && from !== this.#remoteId) {
            return;
        }
        if (this.#current) {
            // 게스트가 이 offer를 받은 뒤에도 다시 찾고 있으면, 그 협상은 게스트 쪽에서 끝난 것입니다.
            const DEAD = message.acceptedFrom === this.#self && message.accepted >= this.#current.serial;
            if (!DEAD) {
                return;
            }
            this.#lose(this.#current, 'peer-restarted', { resume: false });
        }
        this.#remoteId = from;
        const NEG = this.#createNegotiation(++this.#serialCounter, true);
        try {
            await NEG.pc.setLocalDescription(await NEG.pc.createOffer());
            if (NEG !== this.#current) {
                return;
            }
            const SENT = await this.#publish(from, {
                type: 'offer',
                ...this.#hello,
                serial: NEG.serial,
                sessionId: this.#sessionId,
                description: NEG.pc.localDescription.toJSON(),
            });
            if (!SENT && NEG === this.#current) {
                this.#lose(NEG, 'signal-error');
            }
        } catch (error) {
            this.#failNegotiation(NEG, error);
        }
    }
    async #onOffer(from, message) {
        if (this.#host || (this.#remoteId && from !== this.#remoteId)) {
            return;
        }
        const MISMATCH = this.#mismatchOf(message);
        if (MISMATCH === undefined || !Room.isSerial(message.serial) || !SESSION_ID.test(message.sessionId ?? '')) {
            return;
        }
        if (MISMATCH) {
            this.#reportMismatch(from, MISMATCH);
            this.#fail('version-mismatch');
            return;
        }
        if (!Room.description(message.description, 'offer')) {
            return;
        }
        // 이미 받은 협상이거나 더 오래된 협상의 늦은 offer입니다.
        if (this.#lastOffer.peer === from && message.serial <= this.#lastOffer.serial) {
            return;
        }
        if (this.#current) {
            this.#lose(this.#current, 'peer-restarted', { resume: false });
        }
        this.#remoteId = from;
        this.#lastOffer = { peer: from, serial: message.serial };
        this.#sessionId = message.sessionId;
        this.#stopPairing();
        const NEG = this.#createNegotiation(message.serial, false);
        NEG.pendingIce.push(...(this.#earlyIce.get(`${from}:${message.serial}`) ?? []));
        this.#earlyIce.clear();
        try {
            if (!(await this.#settleRemote(NEG, message.description))) {
                return;
            }
            await NEG.pc.setLocalDescription(await NEG.pc.createAnswer());
            if (NEG !== this.#current) {
                return;
            }
            const SENT = await this.#publish(from, {
                type: 'answer',
                serial: NEG.serial,
                description: NEG.pc.localDescription.toJSON(),
            });
            if (!SENT && NEG === this.#current) {
                this.#lose(NEG, 'signal-error');
            }
        } catch (error) {
            this.#failNegotiation(NEG, error);
        }
    }
    async #onAnswer(from, message) {
        const NEG = this.#current;
        if (
            !this.#host ||
            !NEG?.initiator ||
            from !== this.#remoteId ||
            message.serial !== NEG.serial ||
            NEG.remoteSet
        ) {
            return;
        }
        if (!Room.description(message.description, 'answer')) {
            return;
        }
        try {
            await this.#settleRemote(NEG, message.description);
        } catch (error) {
            this.#failNegotiation(NEG, error);
        }
    }
    async #onIce(from, message) {
        const CANDIDATES = message.candidates;
        if (!Room.isSerial(message.serial) || !Array.isArray(CANDIDATES) || CANDIDATES.length > ICE_BATCH_LIMIT) {
            return;
        }
        const NEG = this.#current;
        if (NEG && from === this.#remoteId && message.serial === NEG.serial) {
            if (NEG.remoteSet) {
                await this.#addCandidates(NEG, CANDIDATES);
            } else if (NEG.pendingIce.length + CANDIDATES.length <= ICE_BUFFER_LIMIT) {
                NEG.pendingIce.push(...CANDIDATES);
            }
            return;
        }
        // offer보다 먼저 도착한 후보는 그 협상이 시작될 때를 위해 잠시 보관합니다. 더 오래된 협상의 후보는 버립니다.
        const NEWER = this.#lastOffer.peer !== from || message.serial > this.#lastOffer.serial;
        const KEY = `${from}:${message.serial}`;
        if (
            !this.#host &&
            NEWER &&
            !(this.#remoteId && from !== this.#remoteId) &&
            (this.#earlyIce.has(KEY) || this.#earlyIce.size < 8)
        ) {
            const KEPT = this.#earlyIce.get(KEY) ?? [];
            if (KEPT.length + CANDIDATES.length <= ICE_BUFFER_LIMIT) {
                this.#earlyIce.set(KEY, [...KEPT, ...CANDIDATES]);
            }
        }
    }
    #subscribe = (listener) => {
        if (typeof listener !== 'function') {
            throw new TypeError('room subscriber');
        }
        if (this.#closed) {
            return () => {};
        }
        this.#listeners.add(listener);
        return () => this.#listeners.delete(listener);
    };
    #subscribeStatus = (listener) => this.#channels.transport.subscribeStatus(listener);
}
