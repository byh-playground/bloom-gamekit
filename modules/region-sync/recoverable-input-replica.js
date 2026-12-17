import { createRegionInputReplica } from './core.js';

/**
 * Advances one world over the immutable Worker journal. The read capability must be
 * authenticated as the room authority; speculative peer traffic must not call this API.
 * An epoch change never resets the game world or jumps a missing input range.
 */
export function createRecoverableRegionInputReplica({ roomId, tick, readBatch, step, options } = {}) {
    if (typeof roomId !== 'string' || !roomId || !Number.isSafeInteger(tick) || tick < 0) {
        throw new TypeError('A region and verified checkpoint cursor are required');
    }
    if (typeof readBatch !== 'function' || typeof step !== 'function') {
        throw new TypeError('An authority journal reader and a world step are required');
    }

    const ADMISSIONS = new Map();
    let controlsByTick = new Map();
    let replica;
    let reading;
    let failed = false;
    let next = tick;
    let closed = false;

    function applyCommitted(record) {
        if (closed || failed || !record) {
            return { status: 'unavailable', applied: 0, nextTick: next };
        }
        const { group: GROUP, packet: PACKET, admissions: HEADER_ADMISSIONS = [], controls: CONTROLS = [] } = record;
        if (
            GROUP?.id !== roomId ||
            PACKET?.groupId !== roomId ||
            GROUP.epoch !== PACKET.epoch ||
            !Number.isSafeInteger(PACKET.fromTick) ||
            !Number.isSafeInteger(PACKET.toTick) ||
            PACKET.fromTick < 0 ||
            PACKET.toTick <= PACKET.fromTick
        ) {
            failed = true;
            throw new RangeError('Invalid region authority range');
        }
        // A Worker push can arrive while a pull for that same immutable range is
        // in flight. Already executed ticks must never be replayed.
        if (PACKET.toTick <= next) {
            return { status: 'duplicate', applied: 0, nextTick: next };
        }
        if (PACKET.fromTick > next) {
            return { status: 'gap', applied: 0, nextTick: next };
        }
        if (PACKET.fromTick !== next || GROUP.epoch < (replica?.group.epoch ?? 0)) {
            failed = true;
            throw new RangeError('Region authority returned a discontinuous range');
        }
        try {
            if (!Array.isArray(HEADER_ADMISSIONS) || !Array.isArray(CONTROLS)) {
                throw new TypeError('Invalid region authority membership');
            }
            const DECLARATIONS = [...HEADER_ADMISSIONS];
            const KNOWN = new Set([...GROUP.players, ...DECLARATIONS.map(({ playerId }) => playerId)]);
            for (const CONTROL of CONTROLS) {
                if (CONTROL?.type === 'join' && !KNOWN.has(CONTROL.playerId)) {
                    DECLARATIONS.push({ playerId: CONTROL.playerId, tick: CONTROL.tick });
                    KNOWN.add(CONTROL.playerId);
                }
            }
            if (replica?.group.epoch !== GROUP.epoch) {
                ADMISSIONS.clear();
                replica = createRegionInputReplica({
                    group: GROUP,
                    tick: next,
                    options,
                    admissions: DECLARATIONS,
                    step(event) {
                        const MEMBERSHIP = controlsByTick.get(event.tick);
                        step(MEMBERSHIP ? { ...event, controls: MEMBERSHIP } : event);
                    },
                });
                for (const { playerId: PLAYER_ID, tick: TICK } of DECLARATIONS) {
                    ADMISSIONS.set(PLAYER_ID, TICK);
                }
            } else {
                for (const { playerId: PLAYER_ID, tick: TICK } of DECLARATIONS) {
                    if (ADMISSIONS.get(PLAYER_ID) !== TICK) {
                        replica.authorizePlayerAt(PLAYER_ID, TICK);
                        ADMISSIONS.set(PLAYER_ID, TICK);
                    }
                }
            }
            controlsByTick = new Map();
            for (const CONTROL of CONTROLS) {
                if (
                    !Number.isSafeInteger(CONTROL?.tick) ||
                    CONTROL.tick < PACKET.fromTick ||
                    CONTROL.tick >= PACKET.toTick
                ) {
                    throw new RangeError('Region membership outside its confirmed range');
                }
                const MEMBERSHIP = controlsByTick.get(CONTROL.tick) ?? [];
                MEMBERSHIP.push(CONTROL);
                controlsByTick.set(CONTROL.tick, MEMBERSHIP);
            }
            if (!replica.receive(GROUP.hostId, PACKET)) {
                throw new Error('Region authority range rejected');
            }
            const APPLIED = replica.advance(PACKET.toTick, PACKET.toTick - PACKET.fromTick);
            next = replica.tick;
            return { status: 'applied', applied: APPLIED, nextTick: next };
        } catch (error) {
            failed = true;
            throw error;
        }
    }

    return Object.freeze({
        get tick() {
            return next;
        },
        get epoch() {
            return replica?.group.epoch ?? null;
        },
        get failed() {
            return failed;
        },
        // Call only on the authenticated Worker stream, never on a WebRTC peer's hint.
        receiveCommitted: applyCommitted,
        readNext() {
            if (closed || failed) {
                return Promise.resolve(0);
            }
            if (reading) {
                return reading;
            }
            reading = Promise.resolve()
                .then(() => readBatch(next))
                .then((record) => {
                    const RESULT = applyCommitted(record);
                    if (RESULT.status === 'gap') {
                        failed = true;
                        throw new RangeError('The region journal read skipped a confirmed range');
                    }
                    return RESULT.applied;
                })
                .finally(() => {
                    reading = undefined;
                });
            return reading;
        },
        dispose() {
            closed = true;
        },
    });
}
