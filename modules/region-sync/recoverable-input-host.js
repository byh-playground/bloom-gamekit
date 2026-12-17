import { createRegionInputHost } from './core.js';

/**
 * Reuses the existing sequencer at a Worker-issued exclusive cursor. A sealed range
 * can be predicted immediately, but is not a final range until persistence acknowledges it.
 * Transport authenticates the Worker commit link. Retries reuse identical sealed data.
 */
export function createRecoverableRegionInputHost({ authority, commit, options } = {}) {
    if (typeof commit !== 'function' || !authority?.group || !Array.isArray(authority.sequences)) {
        throw new TypeError('A region authority assignment and commit link are required');
    }
    const HOST = createRegionInputHost({
        group: authority.group,
        tick: authority.nextTick,
        options,
        confirmedSequences: authority.sequences,
        admissions: authority.admissions ?? [],
    });
    let packet;
    let submitted;
    let fenced = false;
    let closed = false;
    let confirmedNextTick = authority.nextTick;

    return Object.freeze({
        get group() {
            return HOST.group;
        },
        get limits() {
            return HOST.limits;
        },
        get nextTick() {
            return HOST.nextTick;
        },
        authorizePlayerAt(playerId, tick) {
            return !closed && !fenced && HOST.authorizePlayerAt(playerId, tick);
        },
        importAdmissions(admissions = []) {
            if (closed || fenced) {
                return false;
            }
            for (const { playerId: PLAYER_ID, tick: TICK } of admissions) {
                if (HOST.playerIndex(PLAYER_ID) !== undefined) {
                    continue;
                }
                // Only the trusted journal defines the participant's activation.
                // A sealed range built before discovering this id contains no input
                // for it. Never reopen that range just to accept roster metadata.
                HOST.authorizePlayerAt(PLAYER_ID, Math.max(TICK, HOST.nextTick));
            }
            return true;
        },
        playerIndex(playerId) {
            return HOST.playerIndex(playerId);
        },
        playerIdAt(index) {
            return HOST.playerIdAt(index);
        },
        isPlayerActive(playerId, tick) {
            return HOST.isPlayerActive(playerId, tick);
        },
        submit(playerId, sequence, payload, earliestTick) {
            return !closed && !fenced && HOST.submit(playerId, sequence, payload, earliestTick);
        },
        receiveInput(playerId, packet, earliestTick) {
            return !closed && !fenced && HOST.receiveInput(playerId, packet, earliestTick);
        },
        receiveReservation(playerId, packet, onAccepted) {
            return !closed && !fenced && HOST.receiveReservation(playerId, packet, onAccepted);
        },
        get confirmedNextTick() {
            return confirmedNextTick;
        },
        get fenced() {
            return fenced;
        },
        get hasPendingSeal() {
            return packet !== undefined;
        },
        // Concurrent callers join the same write. Later seals wait for the current
        // durable ACK; an ACK lost in transit can be retried without sealing again.
        flush(toTick) {
            if (fenced || closed) {
                return Promise.resolve(null);
            }
            if (submitted) {
                return submitted;
            }
            packet ??= HOST.seal(toTick);
            const SENDING = packet;
            submitted = Promise.resolve()
                .then(() => commit(HOST.group.hostId, structuredClone(SENDING)))
                .then(({ status, receipt, record, canonicalPacket }) => {
                    if (closed) {
                        return null;
                    }
                    if (status === 'fenced') {
                        fenced = true;
                        return null;
                    }
                    if (
                        status !== 'committed' ||
                        receipt?.groupId !== SENDING.groupId ||
                        receipt.epoch !== SENDING.epoch ||
                        receipt.fromTick !== SENDING.fromTick ||
                        receipt.toTick !== SENDING.toTick
                    ) {
                        fenced = true;
                        throw new Error('Region authority rejected a sealed range: ' + status);
                    }
                    const CANONICAL = canonicalPacket ?? record?.packet ?? SENDING;
                    if (
                        CANONICAL.groupId !== SENDING.groupId ||
                        CANONICAL.epoch !== SENDING.epoch ||
                        CANONICAL.fromTick !== SENDING.fromTick ||
                        CANONICAL.toTick !== SENDING.toTick
                    ) {
                        fenced = true;
                        throw new Error('Region authority returned a different confirmed range');
                    }
                    packet = undefined;
                    confirmedNextTick = CANONICAL.toTick;
                    return CANONICAL;
                })
                .finally(() => {
                    submitted = undefined;
                });
            return submitted;
        },
        dispose() {
            packet = undefined;
            closed = true;
        },
    });
}
