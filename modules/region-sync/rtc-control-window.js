import { REGION_SYNC_VERSION } from './core.js';
import { sealRoomControls } from './host-room-controls.js';

/**
 * Deterministic local seal for an authenticated control window. The authority must
 * not schedule a new room-control tick before the end of an outstanding window.
 * The window is immutable while local rounds are sealed from it.
 */
export function sealRegionRtcControlWindow(window, proposal) {
    if (
        !window ||
        !proposal ||
        typeof window.group?.id !== 'string' ||
        !Number.isSafeInteger(window.throughTick) ||
        !Number.isSafeInteger(window.nextTick) ||
        !Array.isArray(window.members) ||
        !Array.isArray(window.pendingControls) ||
        !Array.isArray(proposal.commands) ||
        proposal.version !== REGION_SYNC_VERSION ||
        proposal.groupId !== window.group.id ||
        proposal.epoch !== window.group.epoch ||
        proposal.fromTick !== window.nextTick ||
        !Number.isSafeInteger(proposal.toTick) ||
        proposal.toTick <= proposal.fromTick ||
        proposal.toTick > window.throughTick
    ) {
        return null;
    }
    const SEALED = sealRoomControls({ members: window.members, pending: window.pendingControls }, proposal);
    if (!SEALED) {
        return null;
    }
    return {
        packet: { ...proposal, commands: SEALED.commands },
        controls: SEALED.controls,
        suppressed: SEALED.suppressed,
        window: {
            ...window,
            nextTick: proposal.toTick,
            members: SEALED.next.members,
            pendingControls: SEALED.next.pending,
        },
    };
}
