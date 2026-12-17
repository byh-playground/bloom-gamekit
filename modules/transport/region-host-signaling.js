const RTC_TYPES = new Set(['offer', 'answer', 'ice', 'bye']);

function validPlayer(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function checkAssignment(assignment) {
    const GROUP = assignment?.group;
    return (
        validPlayer(GROUP?.id) &&
        Number.isSafeInteger(GROUP.epoch) &&
        GROUP.epoch >= 0 &&
        validPlayer(GROUP.hostId) &&
        (assignment.standbyId === null || validPlayer(assignment.standbyId))
    );
}

/** Only the admitted control socket may supply sender identity. */
export function createRegionHostSignalingRouter({
    readAssignment,
    isOnline,
    forward,
    maxSignalBytes = 128 * 1024,
} = {}) {
    if (
        ![readAssignment, isOnline, forward].every((fn) => typeof fn === 'function') ||
        !Number.isSafeInteger(maxSignalBytes) ||
        maxSignalBytes < 1024
    ) {
        throw new TypeError('Invalid region host signaling router');
    }
    const ENCODER = new TextEncoder();
    return Object.freeze({
        receive(senderId, data) {
            const CURRENT = readAssignment();
            if (!checkAssignment(CURRENT) || CURRENT.group.hostKind !== 'player') {
                return false;
            }
            const { id: ID, epoch: EPOCH, hostId: HOST } = CURRENT.group;
            const { to: TO, message: MESSAGE } = data ?? {};
            if (
                !validPlayer(senderId) ||
                !validPlayer(TO) ||
                TO === senderId ||
                !isOnline(senderId) ||
                !isOnline(TO) ||
                data.roomId !== ID ||
                data.epoch !== EPOCH ||
                !RTC_TYPES.has(MESSAGE?.type) ||
                !(senderId === HOST || TO === HOST || senderId === CURRENT.standbyId || TO === CURRENT.standbyId)
            ) {
                return false;
            }
            let clean;
            // Do not echo client-supplied sender ids or route arbitrary room messages.
            try {
                const WIRE = JSON.stringify(MESSAGE);
                if (ENCODER.encode(WIRE).byteLength > maxSignalBytes) {
                    return false;
                }
                clean = JSON.parse(WIRE);
            } catch {
                return false;
            }
            if (!RTC_TYPES.has(clean?.type)) {
                return false;
            }
            return forward(TO, { roomId: ID, epoch: EPOCH, from: senderId, to: TO, message: clean }) !== false;
        },
    });
}

/** Builds link-scoped Signaler objects over one already authenticated room socket. */
export function createRegionHostSignalScopes({
    localPlayerId,
    readAssignment,
    send,
    maxPendingPerPeer = 16,
    maxPendingBytes = 2 * 1024 * 1024,
} = {}) {
    if (
        !validPlayer(localPlayerId) ||
        ![readAssignment, send].every((fn) => typeof fn === 'function') ||
        !Number.isSafeInteger(maxPendingPerPeer) ||
        maxPendingPerPeer < 1 ||
        maxPendingPerPeer > 64 ||
        !Number.isSafeInteger(maxPendingBytes) ||
        maxPendingBytes <= 0
    ) {
        throw new TypeError('Invalid region host signaling scopes');
    }
    const LINKS = new Map();
    const EARLY = new Map();
    const MAX_PEERS = 256;
    const ENCODER = new TextEncoder();
    let pendingBytes = 0;
    let closed = false;

    function take(id) {
        const QUEUE = EARLY.get(id) ?? [];
        EARLY.delete(id);
        for (const ITEM of QUEUE) {
            pendingBytes -= ITEM.size;
        }
        return QUEUE;
    }

    function receive(envelope) {
        const CURRENT = readAssignment();
        if (
            closed ||
            !checkAssignment(CURRENT) ||
            envelope?.to !== localPlayerId ||
            !validPlayer(envelope.from) ||
            envelope.roomId !== CURRENT.group.id ||
            envelope.epoch !== CURRENT.group.epoch
        ) {
            return false;
        }
        const LINK = LINKS.get(envelope.from);
        if (LINK?.listeners.size) {
            for (const LISTENER of LINK.listeners) {
                LISTENER(envelope);
            }
            return true;
        }
        const QUEUE = EARLY.get(envelope.from) ?? [];
        const SIZE = ENCODER.encode(JSON.stringify(envelope)).byteLength;
        if (
            SIZE > maxPendingBytes - pendingBytes ||
            QUEUE.length >= maxPendingPerPeer ||
            (!EARLY.has(envelope.from) && EARLY.size >= MAX_PEERS)
        ) {
            return false;
        }
        QUEUE.push({ envelope, size: SIZE });
        pendingBytes += SIZE;
        EARLY.set(envelope.from, QUEUE);
        return true;
    }

    return Object.freeze({
        receive,
        signalerFor({ roomId, remoteId }) {
            if (closed || !validPlayer(remoteId) || remoteId === localPlayerId || LINKS.has(remoteId)) {
                throw new TypeError('Region host signaling link is unavailable');
            }
            const LINK = { listeners: new Set() };
            LINKS.set(remoteId, LINK);
            return {
                id: localPlayerId,
                async send(to, message) {
                    const CURRENT = readAssignment();
                    if (closed || LINKS.get(remoteId) !== LINK || to !== remoteId || CURRENT?.group?.id !== roomId) {
                        throw new Error('Region host signaling link detached');
                    }
                    if ((await send({ roomId, epoch: CURRENT.group.epoch, to, message })) === false) {
                        throw new Error('Region signaling control socket unavailable');
                    }
                },
                subscribe(fn) {
                    LINK.listeners.add(fn);
                    const QUEUE = take(remoteId);
                    for (const { envelope: ENVELOPE } of QUEUE) {
                        // Ignore an offer that arrived before the latest assignment.
                        if (ENVELOPE.roomId === roomId && ENVELOPE.epoch === readAssignment()?.group?.epoch) {
                            fn(ENVELOPE);
                        }
                    }
                    return () => LINK.listeners.delete(fn);
                },
                close() {
                    if (LINKS.get(remoteId) === LINK) {
                        LINKS.delete(remoteId);
                        take(remoteId);
                    }
                    LINK.listeners.clear();
                },
            };
        },
        close() {
            closed = true;
            for (const LINK of LINKS.values()) {
                LINK.listeners.clear();
            }
            LINKS.clear();
            EARLY.clear();
            pendingBytes = 0;
        },
    });
}
