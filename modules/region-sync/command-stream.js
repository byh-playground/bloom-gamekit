import { REGION_SYNC_VERSION } from './core.js';

// These kinds are opt-in. The ordinary authoritative batch is still the
// snapshot/replay format. A reliable ordered link carries live commands.
export const REGION_WIDE_COMMAND_FRAME = 252;
export const REGION_COMMAND_FRAME = 253;
export const REGION_SEAL_FRAME = 254;
const HEADER_BYTES = 7;
const ROW_BYTES = 14;
const WIDE_ROW_BYTES = 18;
const SEAL_BYTES = 15;

function unsigned(value, max) {
    if (!Number.isInteger(value) || value < 0 || value > max) {
        throw new RangeError('Stream field out of range');
    }
    return value;
}

export function encodeRegionCommands(epoch, commands) {
    unsigned(epoch, 0xffffffff);
    unsigned(commands.length, 0xffff);
    if (!commands.length) {
        throw new RangeError('Empty command frame');
    }
    let payloadBytes = 0;
    let wide = false;
    for (const COMMAND of commands) {
        if (!(COMMAND.payload instanceof Uint8Array) || !COMMAND.payload.length) {
            throw new TypeError('Missing command payload');
        }
        payloadBytes += unsigned(COMMAND.payload.length, 0xffff);
        wide = unsigned(COMMAND.sequence, Number.MAX_SAFE_INTEGER) > 0xffffffff || wide;
    }
    const ROW_SIZE = wide ? WIDE_ROW_BYTES : ROW_BYTES;
    const DATA = new Uint8Array(HEADER_BYTES + commands.length * ROW_SIZE + payloadBytes);
    const VIEW = new DataView(DATA.buffer);
    VIEW.setUint8(0, wide ? REGION_WIDE_COMMAND_FRAME : REGION_COMMAND_FRAME);
    VIEW.setUint32(1, epoch);
    VIEW.setUint16(5, commands.length);
    let at = HEADER_BYTES;
    for (const C of commands) {
        VIEW.setUint32(at, unsigned(C.tick, 0xffffffff));
        VIEW.setUint16(at + 4, unsigned(C.order, 0xffff));
        VIEW.setUint16(at + 6, unsigned(C.playerIndex, 0xffff));
        if (wide) {
            VIEW.setFloat64(at + 8, C.sequence);
        } else {
            VIEW.setUint32(at + 8, C.sequence);
        }
        VIEW.setUint16(at + ROW_SIZE - 2, C.payload.length);
        DATA.set(C.payload, at + ROW_SIZE);
        at += ROW_SIZE + C.payload.length;
    }
    return DATA;
}

export function encodeRegionCommandSeal(epoch, from, to, count) {
    const DATA = new Uint8Array(SEAL_BYTES);
    const VIEW = new DataView(DATA.buffer);
    VIEW.setUint8(0, REGION_SEAL_FRAME);
    VIEW.setUint32(1, unsigned(epoch, 0xffffffff));
    VIEW.setUint32(5, unsigned(from, 0xffffffff));
    VIEW.setUint32(9, unsigned(to, 0xffffffff));
    VIEW.setUint16(13, unsigned(count, 0xffff));
    return DATA;
}

export function createRegionCommandInbox({ replica, onCommand = () => {} }) {
    const BUFFERED = new Map();
    let total = 0;
    const LIMITS = replica.limits;
    function discardThrough(to) {
        for (const [TICK, COMMANDS] of BUFFERED) {
            if (TICK >= to) {
                continue;
            }
            total -= COMMANDS.length;
            BUFFERED.delete(TICK);
        }
    }
    return Object.freeze({
        discardThrough,
        receive(data) {
            const WIDE = data[0] === REGION_WIDE_COMMAND_FRAME;
            const COMMAND_FRAME = WIDE || data[0] === REGION_COMMAND_FRAME;
            if (!COMMAND_FRAME && data[0] !== REGION_SEAL_FRAME) {
                return false;
            }
            const SIZE = COMMAND_FRAME ? HEADER_BYTES : SEAL_BYTES;
            if (data.length < SIZE) {
                throw new Error('Truncated stream frame');
            }
            const VIEW = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const EPOCH = VIEW.getUint32(1);
            if (EPOCH !== replica.group.epoch) {
                throw new Error('Region command epoch mismatch');
            }
            if (COMMAND_FRAME) {
                const ROW_SIZE = WIDE ? WIDE_ROW_BYTES : ROW_BYTES;
                const COUNT = VIEW.getUint16(5);
                if (!COUNT || total + COUNT > LIMITS.maxBufferedCommands) {
                    throw new Error('Region command inbox capacity');
                }
                let at = HEADER_BYTES;
                for (let index = 0; index < COUNT; index++) {
                    if (at + ROW_SIZE > data.length) {
                        throw new Error('Truncated stream command');
                    }
                    const TICK = VIEW.getUint32(at);
                    const ORDER = VIEW.getUint16(at + 4);
                    const PLAYER_ID = replica.playerIdAt(VIEW.getUint16(at + 6));
                    const SEQUENCE = WIDE ? VIEW.getFloat64(at + 8) : VIEW.getUint32(at + 8);
                    const LENGTH = VIEW.getUint16(at + ROW_SIZE - 2);
                    at += ROW_SIZE;
                    if (
                        !LENGTH ||
                        LENGTH > LIMITS.maxPayloadBytes ||
                        at + LENGTH > data.length ||
                        !PLAYER_ID ||
                        !Number.isSafeInteger(SEQUENCE) ||
                        SEQUENCE < 0 ||
                        TICK < replica.sealedThrough ||
                        TICK - replica.tick >= LIMITS.maxBufferedTicks
                    ) {
                        throw new Error('Invalid stream command');
                    }
                    const ROW = BUFFERED.get(TICK) ?? [];
                    if (ORDER !== ROW.length || ORDER >= LIMITS.maxPendingCommands) {
                        throw new Error('Stream command gap');
                    }
                    const COMMAND = {
                        tick: TICK,
                        playerId: PLAYER_ID,
                        sequence: SEQUENCE,
                        payload: data.slice(at, at + LENGTH),
                    };
                    ROW.push(COMMAND);
                    BUFFERED.set(TICK, ROW);
                    total++;
                    onCommand(COMMAND);
                    at += LENGTH;
                }
                if (at !== data.length) {
                    throw new Error('Unexpected stream bytes');
                }
                return true;
            }
            if (data.length !== SEAL_BYTES) {
                throw new Error('Invalid stream seal length');
            }
            const FROM_TICK = VIEW.getUint32(5);
            const TO_TICK = VIEW.getUint32(9);
            const COUNT = VIEW.getUint16(13);
            if (
                FROM_TICK !== replica.sealedThrough ||
                TO_TICK <= FROM_TICK ||
                TO_TICK - FROM_TICK > LIMITS.maxBatchTicks
            ) {
                throw new Error('Invalid stream seal');
            }
            const COMMANDS = [];
            for (let tick = FROM_TICK; tick < TO_TICK; tick++) {
                COMMANDS.push(...(BUFFERED.get(tick) ?? []));
            }
            if (COMMANDS.length !== COUNT) {
                throw new Error('Missing command at stream seal');
            }
            replica.receive(replica.group.hostId, {
                version: REGION_SYNC_VERSION,
                groupId: replica.group.id,
                epoch: EPOCH,
                fromTick: FROM_TICK,
                toTick: TO_TICK,
                commands: COMMANDS,
            });
            discardThrough(TO_TICK);
            return true;
        },
    });
}
