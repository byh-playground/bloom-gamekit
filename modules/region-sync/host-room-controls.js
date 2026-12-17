/** Server-scheduled room controls share the same transaction as the sealed tick journal. */
const TRANSITIONS = {
    join: { from: [undefined], to: 'online' },
    online: { from: ['offline'], to: 'online' },
    offline: { from: ['online'], to: 'offline' },
    leave: { from: ['online', 'offline'], to: 'left' },
};

export function isRoomControlType(type) {
    return typeof type === 'string' && Object.hasOwn(TRANSITIONS, type);
}

function publicControl({ payloadSignature: _signature, ...control }) {
    return control;
}

export function createRoomControls(players, tick) {
    return {
        members: players.map((playerId) => ({ playerId, status: 'online', activationTick: tick, sequenceFloor: 0 })),
        admissions: [],
        pending: [],
        issuedThrough: 0,
    };
}

function sameControl(a, b) {
    return (
        a?.type === b.type &&
        a.playerId === b.playerId &&
        a.tick === b.tick &&
        a.sequenceFloor === b.sequenceFloor &&
        a.payloadSignature === b.payloadSignature
    );
}

function memberAfter(member, control) {
    const LAST = {
        type: control.type,
        playerId: control.playerId,
        tick: control.tick,
        sequence: control.sequence,
        payloadSignature: control.payloadSignature,
        sequenceFloor: control.sequenceFloor,
    };
    return {
        playerId: control.playerId,
        status: TRANSITIONS[control.type].to,
        activationTick: member?.activationTick ?? control.tick,
        sequenceFloor: control.sequenceFloor ?? member?.sequenceFloor ?? 0,
        lastControl: LAST,
    };
}

export function planRoomControl(state, control, { nextTick, maxPlayers, maxPendingControls, confirmedSequence }) {
    const COMMITTED = state.members.find((entry) => entry.playerId === control.playerId);
    const PLANNED = state.pending.findLast((entry) => entry.playerId === control.playerId);
    const LAST = PLANNED ?? COMMITTED?.lastControl;
    if (sameControl(LAST, control)) {
        return { status: 'scheduled', control: publicControl({ ...control, sequence: LAST.sequence }) };
    }
    if (
        control.tick < nextTick ||
        (LAST && control.tick < LAST.tick) ||
        (control.type === 'join' && control.tick < (state.admissions.at(-1)?.tick ?? 0))
    ) {
        return { status: 'late' };
    }
    const BEFORE = PLANNED ? TRANSITIONS[PLANNED.type].to : COMMITTED?.status;
    if (!TRANSITIONS[control.type].from.includes(BEFORE)) {
        return { status: 'invalid-transition' };
    }
    if (control.sequenceFloor !== undefined) {
        const PRIOR = state.pending.findLast(
            (entry) => entry.playerId === control.playerId && entry.sequenceFloor !== undefined,
        );
        if (
            control.sequenceFloor <= confirmedSequence ||
            control.sequenceFloor < (PRIOR?.sequenceFloor ?? COMMITTED?.sequenceFloor ?? 0)
        ) {
            return { status: 'invalid-sequence' };
        }
    }
    if (
        state.pending.length === maxPendingControls ||
        (control.type === 'join' &&
            state.members.length + state.pending.filter((entry) => entry.type === 'join').length >= maxPlayers)
    ) {
        return { status: 'capacity' };
    }
    if (state.issuedThrough === Number.MAX_SAFE_INTEGER) {
        throw new RangeError('Region room control sequence exhausted');
    }
    const ISSUED = { ...control, sequence: state.issuedThrough + 1 };
    const PENDING = [...state.pending, ISSUED].sort((a, b) => a.tick - b.tick || a.sequence - b.sequence);
    return {
        status: 'scheduled',
        control: publicControl(ISSUED),
        next: {
            ...state,
            pending: PENDING,
            issuedThrough: ISSUED.sequence,
            admissions:
                control.type === 'join'
                    ? [...state.admissions, { playerId: ISSUED.playerId, tick: ISSUED.tick }]
                    : state.admissions,
        },
    };
}

export function sealRoomControls(state, packet) {
    const MEMBERS = new Map(state.members.map((entry) => [entry.playerId, entry]));
    const SPLIT = state.pending.findIndex((control) => control.tick >= packet.toTick);
    const CONTROLS = SPLIT < 0 ? state.pending : state.pending.slice(0, SPLIT);
    const CUTOFFS = new Set();
    const COMMANDS = [];
    const SUPPRESSED = [];
    let index = 0;
    function applyThrough(tick) {
        while (index < CONTROLS.length && CONTROLS[index].tick <= tick) {
            const CONTROL = CONTROLS[index++];
            const BEFORE = MEMBERS.get(CONTROL.playerId);
            const AFTER = memberAfter(BEFORE, CONTROL);
            if (AFTER.status !== 'online' || (BEFORE && AFTER.sequenceFloor > BEFORE.sequenceFloor)) {
                CUTOFFS.add(CONTROL.playerId);
            }
            MEMBERS.set(CONTROL.playerId, AFTER);
        }
    }
    for (const COMMAND of packet.commands) {
        applyThrough(COMMAND.tick);
        const MEMBER = MEMBERS.get(COMMAND.playerId);
        if (!MEMBER) {
            return null;
        }
        if (MEMBER.status === 'online' && COMMAND.sequence >= MEMBER.sequenceFloor) {
            COMMANDS.push(COMMAND);
        } else if (CUTOFFS.has(COMMAND.playerId)) {
            // A reservation accepted before a newly sealed cutoff is consumed,
            // but never applied to the old or newly resumed seat.
            SUPPRESSED.push({ playerId: COMMAND.playerId, sequence: COMMAND.sequence, tick: COMMAND.tick });
        } else {
            return null;
        }
    }
    applyThrough(packet.toTick - 1);
    return {
        controls: CONTROLS.map(publicControl),
        commands: COMMANDS,
        suppressed: SUPPRESSED,
        next: CONTROLS.length
            ? { ...state, members: [...MEMBERS.values()], pending: SPLIT < 0 ? [] : state.pending.slice(SPLIT) }
            : state,
    };
}

export function isConfirmedRoomMember(state, playerId) {
    return state.members.some((member) => member.playerId === playerId && member.status === 'online');
}

export function inspectRoomControls(state, group) {
    const BASE = new Set(group.players);
    return {
        // Original issue order is the stable admission index order within each epoch.
        admissions: state.admissions.filter((entry) => !BASE.has(entry.playerId)),
        pendingControls: state.pending.map(publicControl),
        members: state.members.map(({ playerId, status, activationTick, sequenceFloor }) => ({
            playerId,
            status,
            activationTick,
            sequenceFloor,
        })),
    };
}
