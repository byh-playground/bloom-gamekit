import { createWebRTCPeer } from './webrtc.js';

function validId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

/**
 * One active star and one pre-negotiated standby star, not a mesh.
 * Assignments and link-scoped signaling must come from the existing admitted
 * room control connection. An open standby connection survives promotion.
 */
export function createRegionHostLinks({
    roomId,
    localPlayerId,
    signalerFor,
    peerFactory = createWebRTCPeer,
    rtcConfig,
    maxPlayers = 32,
    onError = () => {},
} = {}) {
    if (
        !validId(roomId) ||
        !validId(localPlayerId) ||
        ![signalerFor, peerFactory, onError].every((fn) => typeof fn === 'function') ||
        !Number.isSafeInteger(maxPlayers) ||
        maxPlayers < 2 ||
        maxPlayers > 256
    ) {
        throw new TypeError('Invalid region host link pool');
    }
    const LINKS = new Map();
    let assignment;
    let disposed = false;

    function retire(id) {
        const LINK = LINKS.get(id);
        if (LINK) {
            LINKS.delete(id);
            LINK.abort.abort();
            LINK.peer?.close();
            LINK.signaler?.close?.();
        }
    }

    function connect(id) {
        const LINK = { abort: new AbortController(), peer: null, signaler: null, opened: null };
        LINKS.set(id, LINK);
        LINK.opened = Promise.resolve()
            .then(async () => {
                const SIGNALER = await signalerFor({ roomId, localPlayerId, remoteId: id, signal: LINK.abort.signal });
                if (LINK.abort.signal.aborted) {
                    SIGNALER?.close?.();
                    return null;
                }
                LINK.signaler = SIGNALER;
                const PEER = await peerFactory({
                    initiator: localPlayerId < id,
                    remoteId: id,
                    signaler: SIGNALER,
                    rtcConfig,
                    signal: LINK.abort.signal,
                });
                if (LINK.abort.signal.aborted) {
                    PEER.close();
                    return null;
                }
                LINK.peer = PEER;
                return PEER;
            })
            .catch((error) => {
                if (LINKS.get(id) === LINK) {
                    retire(id);
                    onError(id, error);
                }
                return null;
            });
    }

    function ready(id) {
        const PEER = LINKS.get(id)?.peer;
        return PEER?.transport.state === 'open' ? PEER : null;
    }

    return Object.freeze({
        reconcile(next, onlinePlayers = next?.group?.players) {
            const { group: GROUP, standbyId: STANDBY } = next ?? {};
            if (
                disposed ||
                GROUP?.id !== roomId ||
                !Number.isSafeInteger(GROUP.epoch) ||
                GROUP.epoch < 0 ||
                GROUP.epoch < (assignment?.group.epoch ?? 0) ||
                (GROUP.epoch === assignment?.group.epoch && GROUP.hostId !== assignment.group.hostId) ||
                !['player', 'server'].includes(GROUP.hostKind) ||
                !validId(GROUP.hostId) ||
                !Array.isArray(GROUP.players) ||
                GROUP.players.length > maxPlayers ||
                !GROUP.players.includes(localPlayerId) ||
                !Array.isArray(onlinePlayers)
            ) {
                return false;
            }
            const ALIVE = new Set(onlinePlayers.filter((id) => GROUP.players.includes(id)));
            const WANTED = new Set();
            // Pending roster indices are known before their control becomes effective.
            // The relay rejects SDP from a seat until it is actually online.
            if (GROUP.hostKind === 'player' && ALIVE.has(localPlayerId)) {
                for (const ROOT of new Set([GROUP.hostId, STANDBY])) {
                    if (!ALIVE.has(ROOT)) {
                        continue;
                    }
                    if (ROOT === localPlayerId) {
                        for (const PLAYER of ALIVE) {
                            if (PLAYER !== localPlayerId) {
                                WANTED.add(PLAYER);
                            }
                        }
                    } else {
                        WANTED.add(ROOT);
                    }
                }
            }
            assignment = {
                group: { epoch: GROUP.epoch, hostId: GROUP.hostId, hostKind: GROUP.hostKind },
                standby: STANDBY,
            };
            for (const [ID, LINK] of LINKS) {
                if (!WANTED.has(ID) || ['closed', 'failed'].includes(LINK.peer?.transport.state)) {
                    retire(ID);
                }
            }
            for (const ID of WANTED) {
                if (!LINKS.has(ID)) {
                    connect(ID);
                }
            }
            return true;
        },
        active() {
            return assignment?.group.hostKind === 'player' ? ready(assignment.group.hostId) : null;
        },
        standby() {
            return ready(assignment?.standby);
        },
        peer(id) {
            return ready(id);
        },
        readyIds() {
            return [...LINKS.keys()].filter((id) => ready(id));
        },
        readyPromise(id) {
            return LINKS.get(id)?.opened ?? Promise.resolve(null);
        },
        dispose() {
            disposed = true;
            for (const ID of LINKS.keys()) {
                retire(ID);
            }
        },
    });
}
