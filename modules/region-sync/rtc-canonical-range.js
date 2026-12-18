import { createValueCodec } from '../deterministic/value-codec.js';
import { sealRegionRtcControlWindow } from './rtc-control-window.js';

const CODEC = createValueCodec({ maxBytes: 15354, maxDepth: 12, maxEntries: 4096, omitUndefined: true });

function equal(left, right) {
    return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

// Encode proposal once. Store the exact controls and suppressed reservations that
// affect the applied range; the canonical input list can be reconstructed from them.
export function createRegionRtcRange(window, proposal) {
    const SEALED = sealRegionRtcControlWindow(window, proposal);
    if (!SEALED) {
        return null;
    }
    const ENVELOPE = { v: 1, proposal, controls: SEALED.controls, suppressed: SEALED.suppressed };
    return { bytes: CODEC.encode(ENVELOPE), record: buildRecord(window.group, ENVELOPE), window: SEALED.window };
}

function buildRecord(group, envelope) {
    const { proposal: PROPOSAL, controls: CONTROLS, suppressed: CUTS } = envelope;
    const SUPPRESSED = new Map();
    for (const INPUT of CUTS) {
        SUPPRESSED.set(INPUT.playerId, new Set([...(SUPPRESSED.get(INPUT.playerId) ?? []), INPUT.sequence]));
    }
    return {
        group,
        packet: {
            ...PROPOSAL,
            commands: PROPOSAL.commands.filter((command) => !SUPPRESSED.get(command.playerId)?.has(command.sequence)),
        },
        controls: CONTROLS,
        suppressed: CUTS,
    };
}

export function decodeRegionRtcRange(bytes) {
    const ENVELOPE = CODEC.decode(bytes);
    if (
        ENVELOPE?.v !== 1 ||
        !Array.isArray(ENVELOPE.proposal?.commands) ||
        !Array.isArray(ENVELOPE.controls) ||
        !Array.isArray(ENVELOPE.suppressed)
    ) {
        throw new TypeError('Invalid canonical RTC range');
    }
    return ENVELOPE;
}

/** Compare exact canonical bytes against the receiver's independent control window. */
export function readRegionRtcRange(window, bytes) {
    const ENVELOPE = decodeRegionRtcRange(bytes);
    const LOCAL = createRegionRtcRange(window, ENVELOPE.proposal);
    return LOCAL && equal(bytes, LOCAL.bytes) ? LOCAL : null;
}

export function matchesRegionRtcRange(envelope, record) {
    const LOCAL = buildRecord(record.group, envelope);
    return (
        equal(CODEC.encode(LOCAL.packet), CODEC.encode(record.packet)) &&
        equal(CODEC.encode(LOCAL.controls), CODEC.encode(record.controls ?? [])) &&
        equal(CODEC.encode(LOCAL.suppressed), CODEC.encode(record.suppressed ?? []))
    );
}
