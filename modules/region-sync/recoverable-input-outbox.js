/**
 * Keeps player input IDs stable across host promotions. Bind accepts assignments
 * only from an authenticated Worker control connection, never directly from a peer.
 * The session adapter owns prediction; it receives input before the transport sends it.
 */
export function createRecoverableRegionInputOutbox({ roomId, localPlayerId, predict, maxPending = 128 } = {}) {
    if (
        typeof roomId !== 'string' ||
        !roomId ||
        typeof localPlayerId !== 'string' ||
        !localPlayerId ||
        typeof predict !== 'function' ||
        !Number.isSafeInteger(maxPending) ||
        maxPending <= 0
    ) {
        throw new TypeError('Invalid recoverable input outbox configuration');
    }
    const PENDING = new Map();
    let epoch = -1;
    let hostId;
    let send;
    let nextSequence = 0;
    let acknowledged = -1;
    let sentThrough = -1;
    let closed = false;

    function confirm(sequence) {
        if (!Number.isSafeInteger(sequence) || sequence < -1) {
            throw new RangeError('Invalid confirmed input sequence');
        }
        if (sequence <= acknowledged) {
            return;
        }
        acknowledged = sequence;
        nextSequence = Math.max(nextSequence, sequence + 1);
        for (const ID of PENDING.keys()) {
            if (ID > sequence) {
                break;
            }
            PENDING.delete(ID);
        }
    }

    function flush() {
        if (!send) {
            return 0;
        }
        let sent = 0;
        for (const [SEQUENCE, PAYLOAD] of PENDING) {
            if (SEQUENCE <= sentThrough) {
                continue;
            }
            if (
                send({
                    groupId: roomId,
                    epoch,
                    playerId: localPlayerId,
                    sequence: SEQUENCE,
                    payload: Uint8Array.from(PAYLOAD),
                }) === false
            ) {
                break;
            }
            sentThrough = SEQUENCE;
            sent++;
        }
        return sent;
    }

    return Object.freeze({
        get pendingCount() {
            return PENDING.size;
        },
        bind(assignment, channelSend) {
            const { group: GROUP, sequences: SEQUENCES } = assignment ?? {};
            if (
                closed ||
                GROUP?.id !== roomId ||
                !Number.isSafeInteger(GROUP.epoch) ||
                GROUP.epoch < 0 ||
                typeof GROUP.hostId !== 'string' ||
                !GROUP.players?.includes(localPlayerId) ||
                !Array.isArray(SEQUENCES) ||
                typeof channelSend !== 'function'
            ) {
                return false;
            }
            if (GROUP.epoch < epoch || (GROUP.epoch === epoch && GROUP.hostId !== hostId)) {
                return false;
            }
            confirm(SEQUENCES.find(([playerId]) => playerId === localPlayerId)?.[1] ?? -1);
            ({ epoch, hostId } = GROUP);
            send = channelSend;
            sentThrough = acknowledged;
            flush();
            return true;
        },
        confirmThrough(confirmedEpoch, sequence) {
            if (!closed && confirmedEpoch === epoch) {
                confirm(sequence);
            }
        },
        pause() {
            send = undefined;
        },
        submit(payload) {
            if (closed || PENDING.size >= maxPending || nextSequence > Number.MAX_SAFE_INTEGER) {
                return null;
            }
            if (!(payload instanceof Uint8Array)) {
                throw new TypeError('Expected binary region input');
            }
            const SEQUENCE = nextSequence++;
            const INPUT = Uint8Array.from(payload);
            PENDING.set(SEQUENCE, INPUT);
            predict(SEQUENCE, Uint8Array.from(INPUT));
            flush();
            return SEQUENCE;
        },
        resend() {
            sentThrough = acknowledged;
            return flush();
        },
        dispose() {
            closed = true;
            send = undefined;
            PENDING.clear();
        },
    });
}
