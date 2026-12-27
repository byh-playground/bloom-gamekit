import { replayChanges } from '../_rollback-shared/replay-changes.js';

function bytes(value) {
    if (value instanceof Uint8Array) {
        return value;
    }
    if (typeof value?.$bytes !== 'string') {
        throw new TypeError('replay bytes');
    }
    return Uint8Array.from(atob(value.$bytes), (c) => c.charCodeAt(0));
}

function check(ok) {
    if (!ok) {
        throw new RangeError('replay timeline');
    }
}

export function checkDuration(seconds, count) {
    check(Number.isFinite(seconds) && seconds > 0 && seconds <= 86400 && count > 0 && count <= 150000);
}

/** 세션의 확정 입력과 명령을 바뀐 시각에만 펼칩니다. 구간 전역 tick과 경기 시작 기준 초를 함께 반환합니다. */
export function replayTimeline(replay) {
    const EVENTS = [];
    let seconds = 0;
    const PARTS = replay.segments ?? [replay];
    check(Array.isArray(PARTS) && PARTS.length > 0 && PARTS.length <= 512);
    let cost = 0;
    for (const PART of PARTS) {
        const { tick: TICK, tickRate: RATE, players: PLAYERS, commands: COMMANDS, inputSize: SIZE } = PART;
        check(Number.isSafeInteger(TICK) && TICK >= 0 && Number.isFinite(RATE) && RATE > 0 && RATE <= 1000);
        check(Array.isArray(PLAYERS) && PLAYERS.length > 0 && PLAYERS.length <= 64 && Array.isArray(COMMANDS));
        cost += TICK * PLAYERS.length;
        check(cost <= 1000000 && SIZE <= 4096 && SIZE >= 0);
        const START = seconds;
        const BASE = PART.baseTick ?? 0;
        check(Number.isSafeInteger(BASE) && BASE >= 0 && Number.isSafeInteger(BASE + TICK));
        const INITIAL = new Set();
        function add(t, player, data, action) {
            check(EVENTS.length < 150000 && Number.isSafeInteger(t) && t >= 0 && t < TICK && player >= 0);
            EVENTS.push({ time: START + t / RATE, tick: BASE + t, player: player + 1, data, action });
        }
        for (const CHANGE of replayChanges({ ...PART, inputChanges: bytes(PART.inputChanges) })) {
            if (CHANGE.tick === 0) {
                INITIAL.add(CHANGE.player);
            }
            add(CHANGE.tick, CHANGE.player, CHANGE.input, false);
        }
        check(!TICK || INITIAL.size === PLAYERS.length);
        for (const COMMAND of COMMANDS) {
            add(COMMAND.tick, PLAYERS.indexOf(COMMAND.playerId), bytes(COMMAND.payload), true);
        }
        seconds += TICK / RATE;
    }
    checkDuration(seconds, EVENTS.length);
    const TRUNCATED = replay.truncated === true || PARTS.some((part) => part.truncated === true);
    return { events: EVENTS.sort((a, b) => a.time - b.time), seconds, truncated: TRUNCATED };
}
