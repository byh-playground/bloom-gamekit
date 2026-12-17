import { createRecoverableRegionInputHost } from '../region-sync/recoverable-input-host.js';
import { selectRegionHostCandidates } from '../region-sync/host-candidates.js';

/**
 * The trusted room control plane calls reconcile using its own time and current
 * admitted peers. The previously active browser keeps authority until its lease
 * actually expires; better probe scores alone never revoke that authority.
 */
export function createRegionFailoverRoom({
    authority,
    readRoutes,
    isWarm,
    onStandby = () => {},
    onAuthority = () => {},
    onCommitted = () => {},
    clock,
    candidatePolicy = {},
    inputOptions,
} = {}) {
    if (
        typeof authority?.state !== 'function' ||
        typeof authority?.setStandby !== 'function' ||
        typeof authority?.recover !== 'function' ||
        ![readRoutes, isWarm, onStandby, onAuthority, onCommitted, clock].every((value) => typeof value === 'function')
    ) {
        throw new TypeError('Invalid region failover room control plane');
    }
    const BATCH_LIMIT = inputOptions?.maxBatchTicks ?? 64;
    let current;
    let fallback;
    let reconcilePending;
    let sealPending;
    let sealThrough;
    let closed = false;

    function choose(state) {
        const { group: GROUP, standbyId: STANDBY } = state;
        // The incumbent was selected on room open. Only the runner-up can
        // change in place, so protect its score rather than re-electing the authority.
        const { hostId: BEST } = selectRegionHostCandidates({
            ...candidatePolicy,
            players: GROUP.players,
            reports: readRoutes(),
            nowMs: clock(),
            incumbentId: STANDBY,
            excludedCandidates: [GROUP.hostId],
        });
        return BEST;
    }

    async function reconcileOnce() {
        const STATE = await authority.state();
        if (!STATE || closed) {
            return null;
        }
        const OLD_EPOCH = current?.group.epoch;
        current = STATE;
        if (STATE.group.hostKind === 'player' && clock() < STATE.leaseUntilMs) {
            const STANDBY = choose(STATE);
            if (STANDBY !== STATE.standbyId && (await authority.setStandby(STATE.group.epoch, STANDBY))) {
                current = { ...STATE, standbyId: STANDBY };
                onStandby(current);
            }
        } else if (STATE.group.hostKind === 'player') {
            const WARM = STATE.standbyId !== null && isWarm(STATE.standbyId, STATE.group);
            const RESULT = await authority.recover(STATE.group.epoch, {
                standbyReadyId: WARM ? STATE.standbyId : null,
            });
            if (RESULT.status === 'promoted' || RESULT.status === 'current') {
                current = RESULT;
            }
        }
        if (closed) {
            return null;
        }
        if (current.group.hostKind === 'server' && (!fallback || fallback.group.epoch !== current.group.epoch)) {
            fallback?.dispose();
            fallback = createRecoverableRegionInputHost({
                authority: current,
                commit: (senderId, packet) => authority.commit(senderId, packet),
                options: inputOptions,
            });
            sealThrough = fallback.nextTick;
        }
        if (OLD_EPOCH !== current.group.epoch) {
            onAuthority(current);
        }
        return current;
    }

    function reconcile() {
        if (closed) {
            return Promise.resolve(null);
        }
        reconcilePending ??= reconcileOnce().finally(() => {
            reconcilePending = undefined;
        });
        return reconcilePending;
    }

    function sealDue(due) {
        if (closed || !fallback) {
            return Promise.resolve(null);
        }
        if (!Number.isSafeInteger(due) || due <= 0) {
            throw new RangeError('Invalid number of due region ticks');
        }
        sealThrough += due;
        sealPending ??= fallback
            .flush(Math.min(fallback.nextTick + BATCH_LIMIT, sealThrough))
            .then((packet) => {
                if (packet && !closed) {
                    onCommitted(packet);
                }
                return packet;
            })
            .finally(() => {
                sealPending = undefined;
            });
        return sealPending;
    }

    return Object.freeze({
        reconcile,
        // Called by the existing authoritative tick clock, not by a browser RAF.
        sealDue,
        receiveFallbackInput(senderId, packet, onAccepted) {
            if (closed || !fallback || !packet) {
                return false;
            }
            return Object.hasOwn(packet, 'executeTick')
                ? fallback.receiveReservation(senderId, packet, onAccepted)
                : fallback.receiveInput(senderId, packet);
        },
        dispose() {
            closed = true;
            fallback?.dispose();
        },
    });
}
