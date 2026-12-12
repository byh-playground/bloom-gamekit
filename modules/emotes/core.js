export const DEFAULT_EMOTES = Object.freeze(
    [
        { id: 1, label: '안녕', icon: '👋' },
        { id: 2, label: '잘했어', icon: '👏' },
        { id: 3, label: '최고야', icon: '👍' },
        { id: 4, label: '하하', icon: '😆' },
        { id: 5, label: '깜짝이야', icon: '😮' },
        { id: 6, label: '아쉬워', icon: '🥲' },
    ].map(Object.freeze),
);

// EM, 버전, 이모티콘 번호, 송신 순번(빅 엔디언). 발신자는 채널에서만 얻습니다.
const HEADER = [69, 77, 1];
export function isEmotePacket(packet) {
    return (
        packet instanceof Uint8Array && packet.length === 8 && HEADER.every((value, index) => packet[index] === value)
    );
}

/** 한 경기의 고정 참가자와 순서 보장 앱 채널을 사용합니다. send가 false를 반환하면 표시하지 않습니다. */
export function createEmotes({
    localId,
    players,
    send,
    onShow,
    onHide = () => {},
    items = DEFAULT_EMOTES,
    cooldownMs = 1500,
    now = () => performance.now(),
}) {
    const MEMBERS = new Set(players);
    const CATALOG = new Map();
    if (
        !MEMBERS.has(localId) ||
        !Number.isFinite(cooldownMs) ||
        cooldownMs < 0 ||
        typeof send !== 'function' ||
        typeof onShow !== 'function'
    ) {
        throw new TypeError('Invalid emote session');
    }
    for (const ITEM of items) {
        if (!Number.isInteger(ITEM.id) || ITEM.id < 1 || ITEM.id > 255 || CATALOG.has(ITEM.id)) {
            throw new RangeError('Expected unique emote ids from 1 to 255');
        }
        CATALOG.set(ITEM.id, ITEM);
    }
    if (!CATALOG.size) {
        throw new RangeError('Empty emote catalog');
    }
    const LAST = new Map();
    let muted = false;
    let closed = false;
    function remainingMs(id = localId) {
        return Math.max(0, (LAST.get(id)?.until ?? -Infinity) - now());
    }
    function show(id, item, sequence) {
        LAST.set(id, { sequence, until: now() + cooldownMs });
        onShow(id, item);
        return true;
    }
    function play(itemId) {
        const ITEM = CATALOG.get(itemId);
        if (closed || !ITEM || remainingMs() > 0) {
            return false;
        }
        const SEQUENCE = (LAST.get(localId)?.sequence ?? 0) + 1;
        const PACKET = new Uint8Array(8);
        PACKET.set(HEADER);
        PACKET[3] = itemId;
        new DataView(PACKET.buffer).setUint32(4, SEQUENCE);
        if (send(PACKET) === false || closed) {
            return false;
        }
        return show(localId, ITEM, SEQUENCE);
    }
    function receive(id, packet) {
        if (closed || id === localId || !MEMBERS.has(id) || !isEmotePacket(packet)) {
            return false;
        }
        const ITEM = CATALOG.get(packet[3]);
        const SEQUENCE = new DataView(packet.buffer, packet.byteOffset, 8).getUint32(4);
        const PREVIOUS = LAST.get(id);
        if (!ITEM || SEQUENCE <= (PREVIOUS?.sequence ?? 0)) {
            return false;
        }
        // 차단 중 받은 패킷도 다시 재생하지 않습니다.
        if (muted || remainingMs(id) > 0) {
            LAST.set(id, { sequence: SEQUENCE, until: PREVIOUS?.until ?? -Infinity });
            return false;
        }
        return show(id, ITEM, SEQUENCE);
    }
    function setMuted(value) {
        if (closed) {
            return;
        }
        muted = Boolean(value);
        if (muted) {
            for (const ID of MEMBERS) {
                if (ID !== localId) {
                    onHide(ID);
                }
            }
        }
    }
    function destroy() {
        if (closed) {
            return;
        }
        closed = true;
        for (const ID of LAST.keys()) {
            onHide(ID);
        }
        LAST.clear();
    }
    return {
        play,
        receive,
        remainingMs,
        setMuted,
        get muted() {
            return muted;
        },
        destroy,
    };
}
