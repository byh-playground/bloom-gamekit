class EmotesCore {
    static isEmotePacket(packet) {
        return (
            packet instanceof Uint8Array &&
            packet.length === PACKET_SIZE &&
            HEADER.every((value, index) => packet[index] === value)
        );
    }
}
const IS_EMOTE_PACKET = EmotesCore.isEmotePacket;
export { IS_EMOTE_PACKET as isEmotePacket };
export const DEFAULT_EMOTES = Object.freeze(
    [
        { id: 1, label: '안녕', icon: '👋' },
        { id: 2, label: '메롱', icon: '😜' },
        { id: 3, label: '최고야', icon: '👍' },
        { id: 4, label: '하하', icon: '😆' },
        { id: 5, label: '아쉬워', icon: '🥲' },
    ].map(Object.freeze),
);

// EM, 버전, 반응 번호, 목록 번호와 송신 순번(각 32비트 빅 엔디언).
const HEADER = [69, 77, 2];
const PACKET_SIZE = 12;

/** 한 경기의 고정 참가자와 순서 보장 앱 채널을 사용합니다. send가 false를 반환하면 표시하지 않습니다. */
export function createEmotes(options, ...args) {
    return new Emotes().open(options, ...args);
}
class Emotes {
    #localId;
    #send;
    #onShow;
    #onHide;
    #catalogId;
    #cooldownMs;
    #now;
    #members;
    #catalog;
    #last;
    #muted;
    #closed;
    open({
        localId,
        players,
        send,
        onShow,
        onHide = () => {},
        items = DEFAULT_EMOTES,
        catalogId = 0,
        cooldownMs = 500,
        now = () => performance.now(),
    }) {
        const OWNER = this;
        this.#localId = localId;
        this.#send = send;
        this.#onShow = onShow;
        this.#onHide = onHide;
        this.#catalogId = catalogId;
        this.#cooldownMs = cooldownMs;
        this.#now = now;

        if (!Number.isInteger(this.#catalogId) || this.#catalogId < 0 || this.#catalogId > 0xffffffff) {
            throw new RangeError('Expected an unsigned 32-bit catalogId');
        }
        this.#members = new Set(players);
        this.#catalog = new Map();
        if (
            !this.#members.has(this.#localId) ||
            !Number.isFinite(this.#cooldownMs) ||
            this.#cooldownMs < 0 ||
            typeof this.#send !== 'function' ||
            typeof this.#onShow !== 'function'
        ) {
            throw new TypeError('Invalid emote session');
        }
        for (const ITEM of items) {
            if (!Number.isInteger(ITEM.id) || ITEM.id < 1 || ITEM.id > 255 || this.#catalog.has(ITEM.id)) {
                throw new RangeError('Expected unique emote ids from 1 to 255');
            }
            this.#catalog.set(ITEM.id, ITEM);
        }
        if (!this.#catalog.size) {
            throw new RangeError('Empty emote catalog');
        }
        this.#last = new Map();
        this.#muted = false;
        this.#closed = false;

        return {
            play: this.#play,
            receive: this.#receive,
            remainingMs: this.#remainingMs,
            setMuted: this.#setMuted,
            get muted() {
                return OWNER.#muted;
            },
            destroy: this.#destroy,
        };
    }
    #remainingMs = (id = this.#localId) => {
        return Math.max(0, (this.#last.get(id)?.until ?? -Infinity) - (0, this.#now)());
    };
    #show(id, item, sequence) {
        this.#last.set(id, { sequence, until: (0, this.#now)() + this.#cooldownMs });
        (0, this.#onShow)(id, item);
        return true;
    }
    #play = (itemId) => {
        const ITEM = this.#catalog.get(itemId);
        if (this.#closed || !ITEM || this.#remainingMs() > 0) {
            return false;
        }
        const SEQUENCE = (this.#last.get(this.#localId)?.sequence ?? 0) + 1;
        const PACKET = new Uint8Array(PACKET_SIZE);
        PACKET.set(HEADER);
        PACKET[3] = itemId;
        const VIEW = new DataView(PACKET.buffer);
        VIEW.setUint32(4, this.#catalogId);
        VIEW.setUint32(8, SEQUENCE);
        if ((0, this.#send)(PACKET) === false || this.#closed) {
            return false;
        }
        return this.#show(this.#localId, ITEM, SEQUENCE);
    };
    #receive = (id, packet) => {
        if (this.#closed || id === this.#localId || !this.#members.has(id) || !EmotesCore.isEmotePacket(packet)) {
            return false;
        }
        const VIEW = new DataView(packet.buffer, packet.byteOffset, PACKET_SIZE);
        if (VIEW.getUint32(4) !== this.#catalogId) {
            return false;
        }
        const ITEM = this.#catalog.get(packet[3]);
        const SEQUENCE = VIEW.getUint32(8);
        const PREVIOUS = this.#last.get(id);
        if (!ITEM || SEQUENCE <= (PREVIOUS?.sequence ?? 0)) {
            return false;
        }
        // 차단 중 받은 패킷도 다시 재생하지 않습니다.
        if (this.#muted || this.#remainingMs(id) > 0) {
            this.#last.set(id, { sequence: SEQUENCE, until: PREVIOUS?.until ?? -Infinity });
            return false;
        }
        return this.#show(id, ITEM, SEQUENCE);
    };
    #setMuted = (value) => {
        if (this.#closed) {
            return;
        }
        this.#muted = Boolean(value);
        if (this.#muted) {
            for (const ID of this.#members) {
                if (ID !== this.#localId) {
                    (0, this.#onHide)(ID);
                }
            }
        }
    };
    #destroy = () => {
        if (this.#closed) {
            return;
        }
        this.#closed = true;
        for (const ID of this.#last.keys()) {
            (0, this.#onHide)(ID);
        }
        this.#last.clear();
    };
}
