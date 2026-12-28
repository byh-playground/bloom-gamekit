import { integer, nowMs } from '../deterministic/utilities.js';
import {
    nostrOrder,
    nostrEncoder,
    nostrRequireCrypto,
    nostrHash,
    nostrVerify,
    nostrSign,
    nostrBytesToNumber,
    nostrToHex,
    nostrFromHex,
    nostrPublicKey,
} from './nostr-crypto.js';

class Nostr {
    static nostrIsSignalMessage(nostrMessage) {
        return (
            nostrMessage !== null &&
            typeof nostrMessage === 'object' &&
            !Array.isArray(nostrMessage) &&
            Object.prototype.hasOwnProperty.call(nostrMessage, 'type') &&
            NOSTR_SIGNAL_TYPES.has(nostrMessage.type)
        );
    }

    static nostrListen(nostrSocket, nostrType, nostrHandler) {
        if (typeof nostrSocket.addEventListener === 'function') {
            nostrSocket.addEventListener(nostrType, nostrHandler);
            return () => nostrSocket.removeEventListener(nostrType, nostrHandler);
        }
        const NOSTR_PROPERTY = `on${nostrType}`;
        nostrSocket[NOSTR_PROPERTY] = nostrHandler;
        return () => {
            if (nostrSocket[NOSTR_PROPERTY] === nostrHandler) {
                nostrSocket[NOSTR_PROPERTY] = null;
            }
        };
    }
}

const NOSTR_HEX32 = /^[0-9a-f]{64}$/;
const NOSTR_HEX64 = /^[0-9a-f]{128}$/;
const NOSTR_SIGNAL_TYPES = new Set(['discover', 'presence', 'offer', 'answer', 'ice', 'bye', 'group']);
const NOSTR_CONTENT_LIMIT = 128 * 1024;
const NOSTR_FRESH_SECONDS = 120;
const NOSTR_FUTURE_SECONDS = 30;

/** Public-relay discovery/SDP/ICE only. Game input and state belong on WebRTC. */
export async function createNostrSignaler(...args) {
    return new NostrSignaler().open(...args);
}
class NostrSignaler {
    #room;
    #namespace;
    #timeoutMs;
    #onStatus;
    #cryptoImpl;
    #signal;
    #publishIntervalMs;
    #maxVerificationsPerSecond;
    #verificationBurst;
    #identity;
    #nostrUrls;
    #nostrSecret;
    #nostrId;
    #nostrRoomTag;
    #nostrSubscription;
    #nostrListeners;
    #nostrBacklog;
    #nostrSeen;
    #nostrVerifying;
    #nostrPending;
    #nostrStates;
    #verificationTokens;
    #verificationAt;
    #verificationMetrics;
    #nostrClosed;
    #nostrSending;
    #nostrSendTail;
    #nostrLastPublication;
    #nostrWaiters;
    #nostrHasSubscriber;
    #nostrReadyResolve;
    #nostrReadyReject;
    #nostrInitializationSettled;
    async open({
        room,
        namespace = 'rollback-netcode',
        relays = ['wss://relay.primal.net', 'wss://relay.damus.io'],
        timeoutMs = 10000,
        onStatus = () => {},
        WebSocketImpl: webSocketImpl = globalThis.WebSocket,
        cryptoImpl = globalThis.crypto,
        signal,
        publishIntervalMs = 500,
        maxVerificationsPerSecond = 16,
        verificationBurst = 8,
        identity,
    } = {}) {
        const OWNER = this;
        this.#room = room;
        this.#namespace = namespace;
        this.#timeoutMs = timeoutMs;
        this.#onStatus = onStatus;
        this.#cryptoImpl = cryptoImpl;
        this.#signal = signal;
        this.#publishIntervalMs = publishIntervalMs;
        this.#maxVerificationsPerSecond = maxVerificationsPerSecond;
        this.#verificationBurst = verificationBurst;
        this.#identity = identity;

        if (this.#signal?.aborted) {
            throw new Error('Nostr signaler aborted');
        }
        if (typeof this.#room !== 'string' || !/^\d{4}$/.test(this.#room)) {
            throw new TypeError('room must contain exactly four ASCII digits');
        }
        if (
            typeof this.#namespace !== 'string' ||
            this.#namespace.trim().length === 0 ||
            nostrEncoder.encode(this.#namespace).length > 128
        ) {
            throw new TypeError('namespace must be a nonempty string of at most 128 UTF-8 bytes');
        }
        if (!Number.isFinite(this.#timeoutMs) || this.#timeoutMs <= 0 || this.#timeoutMs > 120000) {
            throw new RangeError('timeoutMs must be greater than zero and at most 120000');
        }
        integer(this.#publishIntervalMs, 'publishIntervalMs', 0, 10000);
        integer(this.#maxVerificationsPerSecond, 'maxVerificationsPerSecond', 1, 1024);
        integer(this.#verificationBurst, 'verificationBurst', 1, 32);
        if (typeof webSocketImpl !== 'function') {
            throw new Error('Nostr signaling requires WebSocket support');
        }
        if (typeof this.#onStatus !== 'function') {
            throw new TypeError('onStatus must be a function');
        }
        nostrRequireCrypto(this.#cryptoImpl, true);
        if (!Array.isArray(relays) || relays.length === 0 || relays.length > 16) {
            throw new TypeError('relays must contain between 1 and 16 WebSocket URLs');
        }
        this.#nostrUrls = [
            ...new Set(
                relays.map((nostrRelay) => {
                    if (typeof nostrRelay !== 'string') {
                        throw new TypeError('Relay URLs must be strings');
                    }
                    const NOSTR_URL = new URL(nostrRelay);
                    if (
                        !['ws:', 'wss:'].includes(NOSTR_URL.protocol) ||
                        NOSTR_URL.username ||
                        NOSTR_URL.password ||
                        NOSTR_URL.hash
                    ) {
                        throw new TypeError('Relays must be ws:// or wss:// URLs without credentials or fragments');
                    }
                    return NOSTR_URL.href;
                }),
            ),
        ];

        if (
            this.#identity &&
            (!NOSTR_HEX32.test(this.#identity.id) ||
                typeof this.#identity.sign !== 'function' ||
                typeof this.#identity.close !== 'function')
        ) {
            throw new TypeError('Nostr identity capability');
        }
        this.#nostrSecret = new Uint8Array(32);
        let nostrSecretReady = !!this.#identity;
        for (let nostrAttempt = 0; !nostrSecretReady && nostrAttempt < 16; nostrAttempt++) {
            this.#nostrSecret.set(this.#nostrRandom(32));
            const NOSTR_VALUE = nostrBytesToNumber(this.#nostrSecret);
            if (NOSTR_VALUE > 0n && NOSTR_VALUE < nostrOrder) {
                nostrSecretReady = true;
                break;
            }
        }
        if (!nostrSecretReady) {
            this.#nostrSecret.fill(0);
            throw new Error('Secure random secret generation failed');
        }
        this.#nostrId = this.#identity?.id ?? nostrToHex(nostrPublicKey(this.#nostrSecret));
        this.#nostrRoomTag = `${this.#namespace}:${this.#room}`;
        this.#nostrSubscription = `rn-${nostrToHex(this.#nostrRandom(16))}`;
        this.#nostrListeners = new Set();
        this.#nostrBacklog = [];
        this.#nostrSeen = new Map();
        this.#nostrVerifying = new Set();
        this.#nostrPending = new Map();
        this.#nostrStates = [];
        this.#verificationTokens = this.#verificationBurst;
        this.#verificationAt = nowMs();
        this.#verificationMetrics = {
            attempted: 0,
            verified: 0,
            throttled: 0,
            totalVerificationMs: 0,
            maxVerificationMs: 0,
        };
        this.#nostrClosed = false;
        this.#nostrSending = 0;
        this.#nostrSendTail = Promise.resolve();
        this.#nostrLastPublication = -Infinity;
        this.#nostrWaiters = new Map();
        this.#nostrHasSubscriber = false;

        this.#nostrInitializationSettled = false;
        const NOSTR_READY = new Promise((nostrResolve, nostrReject) => {
            this.#nostrReadyResolve = nostrResolve;
            this.#nostrReadyReject = nostrReject;
        });

        this.#signal?.addEventListener('abort', this.#nostrClose, {
            once: true,
        });
        for (const NOSTR_URL of this.#nostrUrls) {
            if (this.#nostrClosed) {
                break;
            }
            const NOSTR_STATE = {
                url: NOSTR_URL,
                socket: null,
                ready: false,
                requested: false,
                failed: false,
                remove: [],
                timer: null,
            };
            this.#nostrStates.push(NOSTR_STATE);
            this.#nostrStatus('connecting', NOSTR_URL);
            if (this.#nostrClosed) {
                break;
            }
            try {
                const NOSTR_SOCKET = (NOSTR_STATE.socket = new webSocketImpl(NOSTR_URL));
                if (this.#nostrClosed) {
                    try {
                        NOSTR_SOCKET.close();
                    } catch {
                        /* Already closed. */
                    }
                    break;
                }
                NOSTR_STATE.timer = setTimeout(
                    () => this.#nostrFailRelay(NOSTR_STATE, 'Nostr connection/subscription timed out'),
                    this.#timeoutMs,
                );
                const NOSTR_OPEN = () => {
                    if (this.#nostrClosed || NOSTR_STATE.failed || NOSTR_STATE.requested) {
                        return;
                    }
                    NOSTR_STATE.requested = true;
                    try {
                        NOSTR_SOCKET.send(
                            JSON.stringify([
                                'REQ',
                                this.#nostrSubscription,
                                {
                                    kinds: [20078],
                                    '#d': [this.#nostrRoomTag],
                                    since: Math.floor(Date.now() / 1000) - NOSTR_FRESH_SECONDS,
                                    limit: 0,
                                },
                            ]),
                        );
                    } catch (nostrError) {
                        this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || 'Nostr subscription failed');
                    }
                };
                NOSTR_STATE.remove.push(
                    Nostr.nostrListen(NOSTR_SOCKET, 'open', NOSTR_OPEN),
                    Nostr.nostrListen(NOSTR_SOCKET, 'message', (nostrEvent) =>
                        this.#nostrHandleMessage(NOSTR_STATE, nostrEvent.data),
                    ),
                    Nostr.nostrListen(NOSTR_SOCKET, 'error', () =>
                        this.#nostrFailRelay(NOSTR_STATE, 'Nostr WebSocket error'),
                    ),
                    Nostr.nostrListen(NOSTR_SOCKET, 'close', () =>
                        this.#nostrFailRelay(NOSTR_STATE, 'Nostr relay disconnected'),
                    ),
                );
                if (NOSTR_SOCKET.readyState === 1) {
                    NOSTR_OPEN();
                }
            } catch (nostrError) {
                this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || 'Nostr connection failed');
            }
        }
        try {
            await NOSTR_READY;
        } catch (nostrError) {
            this.#nostrClose();
            throw nostrError;
        }
        return {
            id: this.#nostrId,
            room: this.#room,
            get metrics() {
                return {
                    ...OWNER.#verificationMetrics,
                };
            },
            send: this.#send,
            subscribe: this.#subscribe,
            close: this.#nostrClose,
        };
    }
    #nostrRandom(nostrLength) {
        return this.#cryptoImpl.getRandomValues(new Uint8Array(nostrLength));
    }
    #nostrStatus(nostrStatusName, nostrRelay, nostrMessage) {
        if (this.#nostrClosed && nostrStatusName !== 'closed') {
            return;
        }
        try {
            (0, this.#onStatus)({
                type: 'signaler',
                transport: 'nostr',
                status: nostrStatusName,
                ...(nostrRelay
                    ? {
                          relay: nostrRelay,
                      }
                    : {}),
                ...(nostrMessage
                    ? {
                          message: String(nostrMessage),
                      }
                    : {}),
            });
        } catch {
            /* An observer cannot break signaling. */
        }
    }
    #nostrFinishPublication(nostrEventId, nostrError) {
        const NOSTR_PUBLICATION = this.#nostrPending.get(nostrEventId);
        if (!NOSTR_PUBLICATION) {
            return;
        }
        clearTimeout(NOSTR_PUBLICATION.timer);
        this.#nostrPending.delete(nostrEventId);
        if (nostrError) {
            NOSTR_PUBLICATION.reject(nostrError);
        } else {
            NOSTR_PUBLICATION.resolve();
        }
    }
    #nostrPublicationFailure(nostrState, nostrEventId, nostrReason) {
        const NOSTR_PUBLICATION = this.#nostrPending.get(nostrEventId);
        if (!NOSTR_PUBLICATION || !NOSTR_PUBLICATION.remaining.delete(nostrState)) {
            return;
        }
        NOSTR_PUBLICATION.failures.push(`${nostrState.url}: ${nostrReason}`);
        if (
            NOSTR_PUBLICATION.remaining.size === 0 &&
            !this.#nostrStates.some((nostrRelay) => !nostrRelay.failed && !nostrRelay.ready)
        ) {
            this.#nostrFinishPublication(
                nostrEventId,
                new Error(`No Nostr relay accepted the event: ${NOSTR_PUBLICATION.failures.join('; ')}`),
            );
        }
    }
    #nostrFailRelay(nostrState, nostrReason) {
        if (nostrState.failed || this.#nostrClosed) {
            return;
        }
        nostrState.failed = true;
        nostrState.ready = false;
        clearTimeout(nostrState.timer);
        for (const NOSTR_REMOVE of nostrState.remove) {
            NOSTR_REMOVE();
        }
        try {
            nostrState.socket?.close();
        } catch {
            /* Already closed. */
        }
        for (const NOSTR_EVENT_ID of this.#nostrPending.keys()) {
            this.#nostrPublicationFailure(nostrState, NOSTR_EVENT_ID, nostrReason);
        }
        this.#nostrStatus('error', nostrState.url, nostrReason);
        if (
            !this.#nostrInitializationSettled &&
            this.#nostrStates.length === this.#nostrUrls.length &&
            this.#nostrStates.every((nostrRelay) => nostrRelay.failed)
        ) {
            this.#nostrInitializationSettled = true;
            this.#nostrReadyReject(new Error(`No Nostr relay became ready: ${nostrReason}`));
        }
    }
    #nostrDeliver(nostrEnvelope) {
        if (this.#nostrClosed) {
            return;
        }
        if (!this.#nostrHasSubscriber) {
            if (this.#nostrBacklog.length === 32) {
                this.#nostrBacklog.shift();
            }
            this.#nostrBacklog.push(nostrEnvelope);
            return;
        }
        for (const NOSTR_HANDLER of [...this.#nostrListeners]) {
            if (this.#nostrClosed) {
                break;
            }
            try {
                const NOSTR_RESULT = NOSTR_HANDLER(nostrEnvelope);
                if (NOSTR_RESULT && typeof NOSTR_RESULT.then === 'function') {
                    Promise.resolve(NOSTR_RESULT).catch((nostrError) =>
                        this.#nostrStatus('error', null, nostrError?.message || 'Signaling subscriber failed'),
                    );
                }
            } catch (nostrError) {
                this.#nostrStatus('error', null, nostrError?.message || 'Signaling subscriber failed');
            }
        }
    }
    async #nostrReceive(nostrEvent) {
        if (
            this.#nostrClosed ||
            !nostrEvent ||
            typeof nostrEvent !== 'object' ||
            Array.isArray(nostrEvent) ||
            typeof nostrEvent.id !== 'string' ||
            typeof nostrEvent.pubkey !== 'string' ||
            typeof nostrEvent.sig !== 'string' ||
            !NOSTR_HEX32.test(nostrEvent.id) ||
            !NOSTR_HEX32.test(nostrEvent.pubkey) ||
            !NOSTR_HEX64.test(nostrEvent.sig) ||
            nostrEvent.pubkey === this.#nostrId ||
            nostrEvent.kind !== 20078 ||
            !Number.isSafeInteger(nostrEvent.created_at) ||
            typeof nostrEvent.content !== 'string' ||
            nostrEvent.content.length > NOSTR_CONTENT_LIMIT ||
            !Array.isArray(nostrEvent.tags) ||
            nostrEvent.tags.length > 16 ||
            this.#nostrVerifying.size >= 32
        ) {
            return;
        }
        const NOSTR_NOW = Date.now();
        const NOSTR_NOW_SECONDS = Math.floor(NOSTR_NOW / 1000);
        if (
            nostrEvent.created_at < NOSTR_NOW_SECONDS - NOSTR_FRESH_SECONDS ||
            nostrEvent.created_at > NOSTR_NOW_SECONDS + NOSTR_FUTURE_SECONDS ||
            nostrEncoder.encode(nostrEvent.content).length > NOSTR_CONTENT_LIMIT
        ) {
            return;
        }
        for (const [NOSTR_SEEN_ID, NOSTR_EXPIRY] of this.#nostrSeen) {
            if (NOSTR_EXPIRY > NOSTR_NOW) {
                break;
            }
            this.#nostrSeen.delete(NOSTR_SEEN_ID);
        }
        if (this.#nostrSeen.has(nostrEvent.id) || this.#nostrVerifying.has(nostrEvent.id)) {
            return;
        }
        if (
            !nostrEvent.tags.every(
                (nostrTag) =>
                    Array.isArray(nostrTag) &&
                    nostrTag.length > 0 &&
                    nostrTag.length <= 4 &&
                    nostrTag.every(
                        (nostrValue) => typeof nostrValue === 'string' && nostrEncoder.encode(nostrValue).length <= 256,
                    ),
            )
        ) {
            return;
        }
        const NOSTR_ROOM_TAGS = nostrEvent.tags.filter((nostrTag) => nostrTag[0] === 'd');
        const NOSTR_RECIPIENT_TAGS = nostrEvent.tags.filter((nostrTag) => nostrTag[0] === 'p');
        if (NOSTR_ROOM_TAGS.length !== 1 || NOSTR_ROOM_TAGS[0][1] !== this.#nostrRoomTag) {
            return;
        }
        let nostrContent;
        try {
            nostrContent = JSON.parse(nostrEvent.content);
        } catch {
            return;
        }
        if (
            !nostrContent ||
            nostrContent.v !== 1 ||
            nostrContent.namespace !== this.#namespace ||
            nostrContent.room !== this.#room ||
            nostrContent.from !== nostrEvent.pubkey ||
            typeof nostrContent.nonce !== 'string' ||
            !/^[0-9a-f]{32}$/.test(nostrContent.nonce) ||
            (nostrContent.to !== '*' && nostrContent.to !== this.#nostrId) ||
            !Nostr.nostrIsSignalMessage(nostrContent.message)
        ) {
            return;
        }
        if (
            nostrContent.to === '*'
                ? NOSTR_RECIPIENT_TAGS.length !== 0
                : NOSTR_RECIPIENT_TAGS.length !== 1 || NOSTR_RECIPIENT_TAGS[0][1] !== nostrContent.to
        ) {
            return;
        }
        const MEASURED_NOW = nowMs();
        this.#verificationTokens = Math.min(
            this.#verificationBurst,
            this.#verificationTokens +
                (Math.max(0, MEASURED_NOW - this.#verificationAt) * this.#maxVerificationsPerSecond) / 1000,
        );
        this.#verificationAt = MEASURED_NOW;
        if (this.#verificationTokens < 1) {
            this.#verificationMetrics.throttled++;
            return;
        }
        this.#verificationTokens--;
        this.#verificationMetrics.attempted++;
        this.#nostrVerifying.add(nostrEvent.id);
        try {
            const NOSTR_HASH_BYTES = await nostrHash(
                nostrEncoder.encode(
                    JSON.stringify([
                        0,
                        nostrEvent.pubkey,
                        nostrEvent.created_at,
                        nostrEvent.kind,
                        nostrEvent.tags,
                        nostrEvent.content,
                    ]),
                ),
                this.#cryptoImpl,
            );
            if (
                nostrToHex(NOSTR_HASH_BYTES) !== nostrEvent.id ||
                !(await nostrVerify(
                    nostrFromHex(nostrEvent.sig),
                    NOSTR_HASH_BYTES,
                    nostrFromHex(nostrEvent.pubkey),
                    this.#cryptoImpl,
                )) ||
                this.#nostrClosed
            ) {
                return;
            }
            if (this.#nostrSeen.size >= 2048) {
                this.#nostrSeen.delete(this.#nostrSeen.keys().next().value);
            }
            this.#nostrSeen.set(nostrEvent.id, NOSTR_NOW + 300000);
            this.#verificationMetrics.verified++;
            this.#nostrDeliver({
                from: nostrContent.from,
                to: nostrContent.to,
                message: nostrContent.message,
            });
        } catch (nostrError) {
            this.#nostrStatus('error', null, nostrError?.message || 'Nostr verification failed');
        } finally {
            this.#nostrVerifying.delete(nostrEvent.id);
            const ELAPSED = nowMs() - MEASURED_NOW;
            this.#verificationMetrics.totalVerificationMs += ELAPSED;
            this.#verificationMetrics.maxVerificationMs = Math.max(
                this.#verificationMetrics.maxVerificationMs,
                ELAPSED,
            );
        }
    }
    #nostrHandleMessage(nostrState, nostrData) {
        if (this.#nostrClosed || nostrState.failed || typeof nostrData !== 'string' || nostrData.length > 1024 * 1024) {
            return;
        }
        let nostrFrame;
        try {
            nostrFrame = JSON.parse(nostrData);
        } catch {
            return;
        }
        if (!Array.isArray(nostrFrame)) {
            return;
        }
        if (
            nostrFrame[0] === 'EOSE' &&
            nostrFrame.length === 2 &&
            nostrFrame[1] === this.#nostrSubscription &&
            nostrState.requested
        ) {
            if (nostrState.ready) {
                return;
            }
            nostrState.ready = true;
            clearTimeout(nostrState.timer);
            this.#nostrStatus('connected', nostrState.url);
            if (!this.#nostrInitializationSettled) {
                this.#nostrInitializationSettled = true;
                this.#nostrReadyResolve();
            }
            // A fast relay can reject a publication while a fallback is still opening.
            // Forward the same signed event when that fallback becomes ready.
            for (const NOSTR_PUBLICATION of this.#nostrPending.values()) {
                if (!NOSTR_PUBLICATION.attempted.has(nostrState)) {
                    NOSTR_PUBLICATION.attempted.add(nostrState);
                    NOSTR_PUBLICATION.remaining.add(nostrState);
                    try {
                        nostrState.socket.send(NOSTR_PUBLICATION.frame);
                    } catch (nostrError) {
                        this.#nostrFailRelay(nostrState, nostrError?.message || 'Fallback publication failed');
                    }
                }
            }
        } else if (
            nostrFrame[0] === 'EVENT' &&
            nostrFrame.length === 3 &&
            nostrFrame[1] === this.#nostrSubscription &&
            nostrState.requested
        ) {
            void this.#nostrReceive(nostrFrame[2]);
        } else if (
            nostrFrame[0] === 'OK' &&
            nostrFrame.length === 4 &&
            typeof nostrFrame[1] === 'string' &&
            typeof nostrFrame[2] === 'boolean' &&
            typeof nostrFrame[3] === 'string'
        ) {
            const NOSTR_PUBLICATION = this.#nostrPending.get(nostrFrame[1]);
            if (!NOSTR_PUBLICATION?.remaining.has(nostrState)) {
                return;
            }
            if (nostrFrame[2]) {
                this.#nostrFinishPublication(nostrFrame[1]);
                this.#nostrStatus('published', nostrState.url);
            } else {
                this.#nostrFailRelay(nostrState, nostrFrame[3].slice(0, 256) || 'Relay rejected the event');
            }
        } else if (
            nostrFrame[0] === 'CLOSED' &&
            nostrFrame.length === 3 &&
            nostrFrame[1] === this.#nostrSubscription &&
            typeof nostrFrame[2] === 'string'
        ) {
            this.#nostrFailRelay(nostrState, `Relay ended the signaling subscription: ${nostrFrame[2].slice(0, 256)}`);
        } else if (nostrFrame[0] === 'NOTICE' && typeof nostrFrame[1] === 'string') {
            this.#nostrStatus('notice', nostrState.url, nostrFrame[1].slice(0, 256));
        }
    }
    #nostrClose = () => {
        if (this.#nostrClosed) {
            return;
        }
        this.#nostrClosed = true;
        this.#signal?.removeEventListener('abort', this.#nostrClose);
        for (const [NOSTR_TIMER, NOSTR_REJECT] of this.#nostrWaiters) {
            clearTimeout(NOSTR_TIMER);
            NOSTR_REJECT(new Error('Nostr signaler closed'));
        }
        this.#nostrWaiters.clear();
        for (const NOSTR_STATE of this.#nostrStates) {
            clearTimeout(NOSTR_STATE.timer);
            if (NOSTR_STATE.socket?.readyState === 1 && NOSTR_STATE.requested) {
                try {
                    NOSTR_STATE.socket.send(JSON.stringify(['CLOSE', this.#nostrSubscription]));
                } catch {
                    /* Best-effort unsubscribe. */
                }
            }
            for (const NOSTR_REMOVE of NOSTR_STATE.remove) {
                NOSTR_REMOVE();
            }
            try {
                NOSTR_STATE.socket?.close();
            } catch {
                /* Already closed. */
            }
            NOSTR_STATE.ready = false;
        }
        for (const NOSTR_EVENT_ID of this.#nostrPending.keys()) {
            this.#nostrFinishPublication(NOSTR_EVENT_ID, new Error('Nostr signaler closed'));
        }
        if (!this.#nostrInitializationSettled) {
            this.#nostrInitializationSettled = true;
            this.#nostrReadyReject(new Error('Nostr signaler closed'));
        }
        this.#nostrSecret.fill(0);
        this.#identity?.close();
        this.#nostrListeners.clear();
        this.#nostrBacklog.length = 0;
        this.#nostrSeen.clear();
        this.#nostrVerifying.clear();
        this.#nostrStatus('closed');
    };
    #send = async (nostrTo, nostrMessage) => {
        if (this.#nostrClosed) {
            throw new Error('Nostr signaler closed');
        }
        if (nostrTo !== '*' && (typeof nostrTo !== 'string' || !NOSTR_HEX32.test(nostrTo))) {
            throw new TypeError('Nostr recipient must be a lowercase public key or *');
        }
        if (!Nostr.nostrIsSignalMessage(nostrMessage)) {
            throw new TypeError('Nostr carries discovery, presence, offer, answer, ice, bye and group signaling only');
        }
        if (this.#nostrSending >= 64) {
            throw new Error('Too many pending Nostr publications');
        }
        if (
            !this.#nostrStates.some(
                (nostrState) => nostrState.ready && !nostrState.failed && nostrState.socket.readyState === 1,
            )
        ) {
            throw new Error('No live Nostr relays');
        }
        this.#nostrSending++;
        const NOSTR_PREVIOUS = this.#nostrSendTail;
        let nostrUnlock;
        this.#nostrSendTail = new Promise((nostrResolve) => {
            nostrUnlock = nostrResolve;
        });
        try {
            let nostrContent;
            try {
                nostrContent = JSON.stringify({
                    v: 1,
                    namespace: this.#namespace,
                    room: this.#room,
                    from: this.#nostrId,
                    to: nostrTo,
                    nonce: nostrToHex(this.#nostrRandom(16)),
                    message: nostrMessage,
                });
            } catch {
                throw new TypeError('Nostr signaling message must be JSON serializable');
            }
            if (nostrEncoder.encode(nostrContent).length > NOSTR_CONTENT_LIMIT) {
                throw new RangeError('Nostr signaling content exceeds 128 KiB');
            }
            if (!Nostr.nostrIsSignalMessage(JSON.parse(nostrContent).message)) {
                throw new TypeError('Nostr signaling message serialization changed its type');
            }
            await NOSTR_PREVIOUS;
            if (this.#nostrClosed) {
                throw new Error('Nostr signaler closed');
            }
            const NOSTR_WAIT = this.#publishIntervalMs - (Date.now() - this.#nostrLastPublication);
            if (NOSTR_WAIT > 0) {
                await new Promise((nostrResolve, nostrReject) => {
                    const NOSTR_TIMER = setTimeout(() => {
                        this.#nostrWaiters.delete(NOSTR_TIMER);
                        nostrResolve();
                    }, NOSTR_WAIT);
                    this.#nostrWaiters.set(NOSTR_TIMER, nostrReject);
                });
            }
            if (this.#nostrClosed) {
                throw new Error('Nostr signaler closed');
            }
            const NOSTR_EVENT = {
                pubkey: this.#nostrId,
                created_at: Math.floor(Date.now() / 1000),
                kind: 20078,
                tags: [['d', this.#nostrRoomTag], ...(nostrTo === '*' ? [] : [['p', nostrTo]])],
                content: nostrContent,
            };
            const NOSTR_HASH_BYTES = await nostrHash(
                nostrEncoder.encode(
                    JSON.stringify([
                        0,
                        this.#nostrId,
                        NOSTR_EVENT.created_at,
                        NOSTR_EVENT.kind,
                        NOSTR_EVENT.tags,
                        nostrContent,
                    ]),
                ),
                this.#cryptoImpl,
            );
            if (this.#nostrClosed) {
                throw new Error('Nostr signaler closed');
            }
            const NOSTR_AUXILIARY = this.#nostrRandom(32);
            try {
                NOSTR_EVENT.sig = nostrToHex(
                    await (this.#identity
                        ? this.#identity.sign(NOSTR_HASH_BYTES, NOSTR_AUXILIARY, this.#cryptoImpl)
                        : nostrSign(NOSTR_HASH_BYTES, this.#nostrSecret, NOSTR_AUXILIARY, this.#cryptoImpl)),
                );
            } finally {
                NOSTR_AUXILIARY.fill(0);
            }
            NOSTR_EVENT.id = nostrToHex(NOSTR_HASH_BYTES);
            if (this.#nostrClosed) {
                throw new Error('Nostr signaler closed');
            }
            const NOSTR_AVAILABLE = this.#nostrStates.filter(
                (nostrState) => nostrState.ready && !nostrState.failed && nostrState.socket.readyState === 1,
            );
            if (NOSTR_AVAILABLE.length === 0) {
                throw new Error('No live Nostr relays');
            }
            const NOSTR_FRAME = JSON.stringify(['EVENT', NOSTR_EVENT]);
            this.#nostrLastPublication = Date.now();
            await new Promise((nostrResolve, nostrReject) => {
                const NOSTR_PUBLICATION = {
                    resolve: nostrResolve,
                    reject: nostrReject,
                    remaining: new Set(NOSTR_AVAILABLE),
                    attempted: new Set(NOSTR_AVAILABLE),
                    frame: NOSTR_FRAME,
                    failures: [],
                    timer: null,
                };
                this.#nostrPending.set(NOSTR_EVENT.id, NOSTR_PUBLICATION);
                NOSTR_PUBLICATION.timer = setTimeout(
                    () =>
                        this.#nostrFinishPublication(
                            NOSTR_EVENT.id,
                            new Error('Nostr publication timed out without a positive relay OK'),
                        ),
                    this.#timeoutMs,
                );
                for (const NOSTR_STATE of NOSTR_AVAILABLE) {
                    if (this.#nostrClosed) {
                        break;
                    }
                    try {
                        NOSTR_STATE.socket.send(NOSTR_FRAME);
                    } catch (nostrError) {
                        this.#nostrFailRelay(NOSTR_STATE, nostrError?.message || 'Nostr publication failed');
                    }
                }
            });
        } finally {
            await NOSTR_PREVIOUS;
            this.#nostrSending--;
            nostrUnlock();
        }
    };
    #subscribe = (nostrHandler) => {
        if (this.#nostrClosed) {
            throw new Error('Nostr signaler closed');
        }
        if (typeof nostrHandler !== 'function') {
            throw new TypeError('Signaling subscriber must be a function');
        }
        this.#nostrListeners.add(nostrHandler);
        if (!this.#nostrHasSubscriber) {
            this.#nostrHasSubscriber = true;
            const NOSTR_QUEUED = this.#nostrBacklog.splice(0);
            for (const NOSTR_ENVELOPE of NOSTR_QUEUED) {
                this.#nostrDeliver(NOSTR_ENVELOPE);
            }
        }
        return () => this.#nostrListeners.delete(nostrHandler);
    };
}
