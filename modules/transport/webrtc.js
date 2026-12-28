import { CHUNK_SIZE, TYPE, HEADER } from '../_rollback-shared/protocol.js';
import { integer, bytes } from '../deterministic/utilities.js';
/** Transport capability adapter. Channel reliability is independent of ordering. */
export class WebRTCTransport {
    constructor({ inputChannel, controlChannel, highWaterMark = 262144, lowWaterMark = 65536 } = {}) {
        if (!controlChannel || typeof controlChannel.send !== 'function') {
            throw new TypeError('controlChannel');
        }
        integer(highWaterMark, 'highWaterMark', CHUNK_SIZE, 16 * 1024 * 1024);
        integer(lowWaterMark, 'lowWaterMark', 0, highWaterMark);
        this.inputChannel = inputChannel ?? controlChannel;
        this.controlChannel = controlChannel;
        this.highWaterMark = highWaterMark;
        this.listeners = new Set();
        this.statusListeners = new Set();
        this.closed = false;
        this.connectionState = 'connected';
        this._lastStatus = null;
        this.channels = [...new Set([this.inputChannel, this.controlChannel])];
        this._onMessage = async (event) => {
            if (this.closed) {
                return;
            }
            let data = event.data;
            if (typeof Blob !== 'undefined' && data instanceof Blob) {
                if (data.size > CHUNK_SIZE) {
                    return;
                }
                data = await data.arrayBuffer();
            }
            if (this.closed) {
                return;
            }
            try {
                const B = bytes(data);
                if (B.length > CHUNK_SIZE) {
                    return;
                }
                for (const LISTENER of this.listeners) {
                    LISTENER(B.slice());
                }
            } catch {
                /* Malformed external messages are not JS evaluation. */
            }
        };
        for (const CHANNEL of this.channels) {
            CHANNEL.binaryType = 'arraybuffer';
            CHANNEL.bufferedAmountLowThreshold = lowWaterMark;
            CHANNEL.addEventListener('message', this._onMessage);
            CHANNEL.addEventListener('open', (this._onStatus = this._onStatus ?? (() => this._notifyStatus())));
            CHANNEL.addEventListener('close', this._onStatus);
            CHANNEL.addEventListener(
                'error',
                (this._onChannelError =
                    this._onChannelError ??
                    (() => {
                        this.connectionState = 'failed';
                        this._notifyStatus();
                    })),
            );
        }
    }
    get state() {
        if (
            this.closed ||
            this.connectionState === 'closed' ||
            this.channels.some((c) => c.readyState === 'closed' || c.readyState === 'closing')
        ) {
            return 'closed';
        }
        if (this.connectionState === 'failed') {
            return 'failed';
        }
        if (this.connectionState === 'disconnected') {
            return 'interrupted';
        }
        return this.channels.every((c) => c.readyState === 'open') ? 'open' : 'connecting';
    }
    _notifyStatus() {
        const STATE = this.state;
        if (STATE === this._lastStatus) {
            return;
        }
        this._lastStatus = STATE;
        for (const LISTENER of this.statusListeners) {
            try {
                LISTENER(STATE);
            } catch {
                // One status listener must not block the remaining listeners.
            }
        }
    }
    setConnectionState(state) {
        this.connectionState = state;
        this._notifyStatus();
    }
    subscribeStatus(listener) {
        if (typeof listener !== 'function') {
            throw new TypeError('status subscriber');
        }
        this.statusListeners.add(listener);
        return () => this.statusListeners.delete(listener);
    }
    get bufferedAmount() {
        return this.channels.reduce((n, c) => n + c.bufferedAmount, 0);
    }
    send(data) {
        const B = bytes(data);
        if (B.length > CHUNK_SIZE) {
            throw new RangeError('DataChannel chunk size');
        }
        const TYPE_LOCAL = B.length >= HEADER ? B[5] : 0;
        const CHANNEL =
            TYPE_LOCAL === TYPE.INPUT || TYPE_LOCAL === TYPE.CLOCK ? this.inputChannel : this.controlChannel;
        if (this.closed || CHANNEL.readyState !== 'open' || this.bufferedAmount + B.length > this.highWaterMark) {
            return false;
        }
        try {
            CHANNEL.send(B);
            return true;
        } catch (error) {
            if (error.name === 'OperationError' || error.name === 'InvalidStateError') {
                return false;
            }
            throw error;
        }
    }
    subscribe(handler) {
        if (this.closed || typeof handler !== 'function') {
            throw new TypeError('transport subscriber');
        }
        this.listeners.add(handler);
        return () => this.listeners.delete(handler);
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this._notifyStatus();
        for (const CHANNEL of this.channels) {
            CHANNEL.removeEventListener('message', this._onMessage);
            CHANNEL.removeEventListener('open', this._onStatus);
            CHANNEL.removeEventListener('close', this._onStatus);
            CHANNEL.removeEventListener('error', this._onChannelError);
            CHANNEL.close();
        }
        this.listeners.clear();
        this.statusListeners.clear();
    }
}
export const DEFAULT_ICE = Object.freeze([
    {
        urls: 'stun:stun.l.google.com:19302',
    },
]);
/** Signaler is-a routing adapter: send(to,message), subscribe(handler), id. */
export function createWebRTCPeer(...args) {
    return new WebRTCPeer().open(...args);
}
class WebRTCPeer {
    #signaler;
    #remoteId;
    #onStatus;
    #signal;
    #pc;
    #inputChannel;
    #controlChannel;
    #transport;
    #unsubscribe;
    #timer;
    #disposed;
    #settled;
    #earlyIce;
    #iceBatch;
    #iceTimer;
    #resolve;
    #reject;
    #result;
    open({
        initiator = false,
        signaler,
        remoteId,
        rtcConfig = {
            iceServers: DEFAULT_ICE,
        },
        timeoutMs = 20000,
        RTCPeerConnectionImpl: rTCPeerConnectionImpl = globalThis.RTCPeerConnection,
        onStatus = () => {},
        signal,
    } = {}) {
        this.#signaler = signaler;
        this.#remoteId = remoteId;
        this.#onStatus = onStatus;
        this.#signal = signal;

        if (this.#signal?.aborted) {
            return Promise.reject(new Error('connection aborted'));
        }
        if (
            typeof rTCPeerConnectionImpl !== 'function' ||
            typeof this.#signaler?.send !== 'function' ||
            typeof this.#signaler.subscribe !== 'function' ||
            !this.#remoteId
        ) {
            return Promise.reject(new TypeError('WebRTC and Signaler capabilities required'));
        }
        // Explicit opt-in is required for caller supplied TURN; defaults contain STUN only.

        try {
            integer(timeoutMs, 'timeoutMs', 1, 120000);
            this.#pc = new rTCPeerConnectionImpl(rtcConfig);
        } catch (error) {
            return Promise.reject(error);
        }

        this.#disposed = false;
        this.#settled = false;
        let chain = Promise.resolve();
        this.#earlyIce = [];
        this.#iceBatch = [];

        this.#result = new Promise((yes, no) => {
            this.#resolve = yes;
            this.#reject = no;
        });

        this.#signal?.addEventListener('abort', this.#close, {
            once: true,
        });

        this.#pc.addEventListener('datachannel', (event) => this.#channel(event.channel));

        this.#pc.addEventListener('icecandidate', (event) => {
            if (this.#disposed) {
                return;
            }
            if (event.candidate) {
                if (this.#iceBatch.length >= 128) {
                    this.#fail(new RangeError('ICE candidate batch capacity'));
                    return;
                }
                this.#iceBatch.push(event.candidate.toJSON());
                clearTimeout(this.#iceTimer);
                this.#iceTimer = setTimeout(this.#flushCandidates, 100);
            } else {
                this.#flushCandidates();
            }
        });
        this.#pc.addEventListener('connectionstatechange', () => {
            this.#transport?.setConnectionState(this.#pc.connectionState);
            this.#status({
                type: 'connection-state',
                state: this.#pc.connectionState,
            });
            if (this.#pc.connectionState === 'failed') {
                this.#fail(new Error('P2P connection failed; no automatic TURN fallback'));
            }
        });

        this.#unsubscribe = this.#signaler.subscribe((event) => {
            if (
                this.#disposed ||
                event.from !== this.#remoteId ||
                (event.to !== this.#signaler.id && event.to !== '*')
            ) {
                return;
            }
            const MESSAGE = event.message;
            chain = chain
                .then(async () => {
                    if (this.#disposed) {
                        return;
                    }
                    if (MESSAGE?.type === 'offer' && !initiator && !this.#pc.remoteDescription) {
                        await this.#pc.setRemoteDescription(MESSAGE.description);
                        await this.#flushIce();
                        await this.#pc.setLocalDescription(await this.#pc.createAnswer());
                        await this.#send({
                            type: 'answer',
                            description: this.#pc.localDescription.toJSON(),
                        });
                    } else if (MESSAGE?.type === 'answer' && initiator && !this.#pc.remoteDescription) {
                        await this.#pc.setRemoteDescription(MESSAGE.description);
                        await this.#flushIce();
                    } else if (MESSAGE?.type === 'ice') {
                        const CANDIDATES = MESSAGE.candidates ?? (MESSAGE.candidate ? [MESSAGE.candidate] : []);
                        if (!Array.isArray(CANDIDATES) || CANDIDATES.length > 128) {
                            throw new RangeError('ICE candidate batch');
                        }
                        for (const CANDIDATE of CANDIDATES) {
                            if (this.#pc.remoteDescription) {
                                await this.#pc.addIceCandidate(CANDIDATE);
                            } else if (this.#earlyIce.length < 128) {
                                this.#earlyIce.push(CANDIDATE);
                            } else {
                                throw new RangeError('ICE queue capacity');
                            }
                        }
                    } else if (MESSAGE?.type === 'bye') {
                        this.#close();
                    }
                })
                .catch(this.#fail);
        });
        this.#timer = setTimeout(
            () => this.#fail(new Error('P2P connection timeout')),
            integer(timeoutMs, 'timeoutMs', 1, 120000),
        );
        if (initiator) {
            this.#channel(
                this.#pc.createDataChannel('inputs', {
                    ordered: false,
                    maxRetransmits: 0,
                }),
            );
            this.#channel(
                this.#pc.createDataChannel('control', {
                    ordered: true,
                }),
            );
            chain = chain
                .then(async () => {
                    await this.#pc.setLocalDescription(await this.#pc.createOffer());
                    await this.#send({
                        type: 'offer',
                        description: this.#pc.localDescription.toJSON(),
                    });
                })
                .catch(this.#fail);
        }
        return this.#result;
    }
    #status(value) {
        try {
            (0, this.#onStatus)(value);
        } catch {
            /* Observer only. */
        }
    }
    #close = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        clearTimeout(this.#timer);
        clearTimeout(this.#iceTimer);
        this.#unsubscribe?.();
        this.#signal?.removeEventListener('abort', this.#close);
        this.#transport?.close();
        this.#pc.close();
        if (!this.#settled) {
            this.#settled = true;
            this.#reject(new Error('WebRTC connection closed'));
        }
    };
    #fail = (error) => {
        this.#status({
            type: 'connection-error',
            error,
        });
        if (!this.#settled) {
            this.#settled = true;
            this.#reject(error);
        }
        this.#close();
    };
    #send(message) {
        return Promise.resolve(this.#signaler.send(this.#remoteId, message));
    }
    #maybeReady = () => {
        if (
            this.#disposed ||
            this.#settled ||
            this.#inputChannel?.readyState !== 'open' ||
            this.#controlChannel?.readyState !== 'open'
        ) {
            return;
        }
        clearTimeout(this.#timer);
        this.#settled = true;
        this.#transport = new WebRTCTransport({
            inputChannel: this.#inputChannel,
            controlChannel: this.#controlChannel,
        });
        this.#status({
            type: 'connected',
        });
        this.#resolve({
            transport: this.#transport,
            peerConnection: this.#pc,
            close: this.#close,
        });
    };
    #channel(value) {
        if (value.label === 'inputs' && !this.#inputChannel) {
            this.#inputChannel = value;
        } else if (value.label === 'control' && !this.#controlChannel) {
            this.#controlChannel = value;
        } else {
            value.close();
            return;
        }
        value.addEventListener('open', this.#maybeReady);
        this.#maybeReady();
    }
    #flushCandidates = () => {
        clearTimeout(this.#iceTimer);
        if (this.#disposed || !this.#iceBatch.length) {
            return;
        }
        this.#send({
            type: 'ice',
            candidates: this.#iceBatch.splice(0),
        }).catch(this.#fail);
    };
    async #flushIce() {
        while (this.#earlyIce.length) {
            await this.#pc.addIceCandidate(this.#earlyIce.shift());
        }
    }
}
