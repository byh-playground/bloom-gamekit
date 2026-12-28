import { bytes } from '../deterministic/utilities.js';
import { WebRTCTransport } from './webrtc.js';
// 앱 채널 한 프레임의 최대 크기. 브라우저 SCTP 메시지 한도(기본 256 KiB)보다 작게 둡니다.
export const APP_MESSAGE_LIMIT = 256 * 1024 - 1024;
// 채널 버퍼가 이 크기 이상이면 송신 큐에 쌓고, 낮은 수위 아래로 내려오면 이어서 보냅니다.
const APP_HIGH_WATER = 512 * 1024;
const APP_LOW_WATER = 128 * 1024;
// 큐에 쌓을 수 있는 총량. 넘기면 그 프레임은 버리고 오류로 알립니다.
const APP_QUEUE_LIMIT = 8 * 1024 * 1024;

/**
 * 재연결을 거쳐도 같은 객체로 남는 두 송수신 창구를 만듭니다.
 * `transport`는 netcode 입력·제어 채널(rollback `Transport`), `app`은 앱 채널입니다.
 * 방은 연결이 열릴 때마다 `attach`, 잃을 때마다 `detach`하고, 구독자는 그동안 그대로 유지됩니다.
 * 두 창구는 방이 소유하므로 `close()`를 노출하지 않습니다. rollback 코어가 닫아도 방은 남습니다.
 */
export function createRoomChannels(options, ...args) {
    return new RoomChannels().open(options, ...args);
}
class RoomChannels {
    #onError;
    #onSendFailure;
    #netcodeListeners;
    #appListeners;
    #statusListeners;
    #state;
    #netcode;
    #unsubscribeNetcode;
    #appChannel;
    #queue;
    #queuedBytes;
    #closed;
    #transport;
    #app;
    open({ onError, onSendFailure }) {
        const OWNER = this;
        this.#onError = onError;
        this.#onSendFailure = onSendFailure;

        this.#netcodeListeners = new Set();
        this.#appListeners = new Set();
        this.#statusListeners = new Set();
        this.#state = 'connecting';
        this.#netcode = null;
        this.#unsubscribeNetcode = null;
        this.#appChannel = null;
        this.#queue = [];
        this.#queuedBytes = 0;
        this.#closed = false;

        this.#transport = {
            get state() {
                return OWNER.#state;
            },
            get bufferedAmount() {
                return OWNER.#netcode?.bufferedAmount ?? 0;
            },
            send(data) {
                // 연결이 붙어 있는 동안은 `disconnected` 유예 중에도 보냅니다. 채널이 닫히면 detach되어 false가 됩니다.
                return OWNER.#netcode ? OWNER.#netcode.send(data) : false;
            },
            subscribe: (listener) => this.#listen(this.#netcodeListeners, listener, 'transport subscriber'),
            subscribeStatus: (listener) => this.#listen(this.#statusListeners, listener, 'status subscriber'),
        };
        this.#app = {
            get bufferedAmount() {
                return (OWNER.#appChannel?.bufferedAmount ?? 0) + OWNER.#queuedBytes;
            },
            send(data) {
                const FRAME = bytes(data, 'app message');
                if (FRAME.length > APP_MESSAGE_LIMIT) {
                    throw new RangeError('app message size');
                }
                const CHANNEL = OWNER.#appChannel;
                if (!CHANNEL || CHANNEL.readyState !== 'open') {
                    return false;
                }
                if (OWNER.#queue.length || CHANNEL.bufferedAmount >= APP_HIGH_WATER) {
                    if (OWNER.#queuedBytes + FRAME.length > APP_QUEUE_LIMIT) {
                        (0, OWNER.#onError)('send-queue-overflow', new RangeError('app send queue overflow'));
                        return false;
                    }
                    OWNER.#queue.push(FRAME.slice());
                    OWNER.#queuedBytes += FRAME.length;
                    return true;
                }
                try {
                    CHANNEL.send(FRAME);
                    return true;
                } catch (error) {
                    (0, OWNER.#onError)('send-failed', error);
                    (0, OWNER.#onSendFailure)();
                    return false;
                }
            },
            subscribe: (listener) => this.#listen(this.#appListeners, listener, 'app subscriber'),
        };

        return {
            transport: this.#transport,
            app: this.#app,
            /** 열린 연결의 세 채널을 창구에 연결합니다. 이전 연결은 먼저 `detach`되어 있어야 합니다. */
            attach: this.#attach,
            /** 세 채널을 닫고 송신 큐를 버립니다. 구독자는 남깁니다. */
            detach: this.#detach,
            setState: this.#setState,
            close: this.#close,
        };
    }
    #listen(set, listener, name) {
        if (typeof listener !== 'function') {
            throw new TypeError(name);
        }
        if (this.#closed) {
            return () => {};
        }
        set.add(listener);
        return () => set.delete(listener);
    }
    #deliver(set, data, code) {
        let first = true;
        for (const LISTENER of [...set]) {
            try {
                LISTENER(first ? data : data.slice());
            } catch (error) {
                (0, this.#onError)(code, error);
            }
            first = false;
        }
    }
    #flush = () => {
        const CHANNEL = this.#appChannel;
        while (
            CHANNEL &&
            this.#queue.length &&
            CHANNEL.readyState === 'open' &&
            CHANNEL.bufferedAmount < APP_HIGH_WATER
        ) {
            const FRAME = this.#queue.shift();
            this.#queuedBytes -= FRAME.length;
            try {
                CHANNEL.send(FRAME);
            } catch (error) {
                (0, this.#onError)('send-failed', error);
                (0, this.#onSendFailure)();
                return;
            }
        }
    };
    #dropQueue() {
        this.#queue = [];
        this.#queuedBytes = 0;
    }
    #attach = ({ inputs, control, app }) => {
        const CARRIER = new WebRTCTransport({ inputChannel: inputs, controlChannel: control });
        this.#netcode = CARRIER;
        this.#unsubscribeNetcode = CARRIER.subscribe((packet) =>
            this.#deliver(this.#netcodeListeners, packet, 'listener'),
        );
        app.binaryType = 'arraybuffer';
        app.bufferedAmountLowThreshold = APP_LOW_WATER;
        app.onbufferedamountlow = this.#flush;
        app.onmessage = (event) => {
            if (!(event.data instanceof ArrayBuffer) || event.data.byteLength > APP_MESSAGE_LIMIT) {
                (0, this.#onError)(
                    'app-frame',
                    new TypeError('app frames must be binary and at most ' + APP_MESSAGE_LIMIT),
                );
                return;
            }
            this.#deliver(this.#appListeners, new Uint8Array(event.data), 'listener');
        };
        this.#appChannel = app;
    };
    #detach = () => {
        this.#unsubscribeNetcode?.();
        this.#unsubscribeNetcode = null;
        this.#netcode?.close();
        this.#netcode = null;
        if (this.#appChannel) {
            this.#appChannel.onbufferedamountlow = this.#appChannel.onmessage = null;
            this.#appChannel.close();
            this.#appChannel = null;
        }
        this.#dropQueue();
    };
    #setState = (next) => {
        if (next === this.#state) {
            return;
        }
        this.#state = next;
        for (const LISTENER of [...this.#statusListeners]) {
            try {
                LISTENER(next);
            } catch (error) {
                (0, this.#onError)('listener', error);
            }
        }
    };
    #close = () => {
        this.#closed = true;
        this.#netcodeListeners.clear();
        this.#appListeners.clear();
        this.#statusListeners.clear();
    };
}
