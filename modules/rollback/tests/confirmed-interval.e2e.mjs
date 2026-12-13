import assert from 'node:assert/strict';
import { playReplay } from '../../../dist/replay.js';
import { createBootstrapReplay, createSession, profiles } from '../../../dist/rollback.js';

// 저장 경계 3과 체크섬 경계 8은 24틱마다 겹친다. 95틱은 둘 다 아니며
// 기본 64틱 이력을 한 번 넘겨서 만료, 이전 체크포인트 조회, 꼬리 재생까지 거친다.
const END = 95;
const INTERVAL = 3;
const CHECKSUM = 8;
const BOUNDARIES = Array.from({ length: END + 1 }, (_, i) => i).filter(
    (tick) => tick % INTERVAL === 0 || tick % CHECKSUM === 0,
);

function createMatch(desync = false) {
    const SAVES = [];
    let tick = 0;
    let score = 0;
    let interrupt = false;
    return {
        saves: SAVES,
        read: () => ({ tick, score }),
        interruptRecovery() {
            interrupt = true;
        },
        saveInto(out) {
            SAVES.push({ tick, score });
            out.write(Uint8Array.of(tick, score & 255, score >>> 8));
        },
        maintenanceLoads: 0,
        load(bytes, context) {
            if (context?.maintenance) {
                this.maintenanceLoads++;
            }
            tick = bytes[0];
            score = bytes[1] | (bytes[2] << 8);
        },
        validateSnapshot(bytes, context) {
            return bytes.length === 3 && bytes[0] === context.tick;
        },
        step(frame) {
            assert.equal(frame.tick, tick);
            if (interrupt && frame.recovering && tick === 60) {
                interrupt = false;
                throw new Error('interrupted after staging a partial recovery');
            }
            // 연속 이동과 단발 명령을 모두 반영한다. 중복 적용이나 순서 변경 시 결과가 달라진다.
            for (const INPUT of frame.inputs) {
                score = (score * 17 + INPUT.input[0]) & 65535;
                for (const COMMAND of INPUT.commands) {
                    score = (score + COMMAND.payload[0]) & 65535;
                }
            }
            tick++;
            // 두 입력이 확정된 첫 체크섬 경계에서 한쪽만 잘못 계산한 상황을 재현한다.
            if (desync && tick === CHECKSUM && !frame.inputs.some((input) => input.predicted)) {
                desync = false;
                score ^= 1;
            }
        },
    };
}

function duel(burst, { idle = false, desync = false } = {}) {
    const PLAYERS = ['a', 'b'];
    const QUEUE = [];
    const LISTENERS = [];
    const MATCHES = [createMatch(), createMatch(desync)];
    const TARGET = desync ? 11 : END;
    const EVENTS = [];
    let frame = -10;
    const SESSIONS = PLAYERS.map((id, index) => {
        const SESSION = createSession({
            players: PLAYERS,
            localPlayerId: id,
            authorityPlayerId: 'a',
            sessionId: 'confirmed-duel',
            simulationVersion: 'confirmed-v1',
            inputSize: 1,
            recordReplay: false,
            clock: () => (frame + 10) * (1000 / 60),
            profile: {
                ...profiles.action,
                baseInputDelayTicks: 0,
                adaptiveInputDelay: false,
                pacingPolicy: 'none',
                confirmedSnapshotIntervalTicks: INTERVAL,
                checksumInterval: CHECKSUM,
            },
            adapter: MATCHES[index],
            onEvent: (event) => EVENTS.push(event),
        });
        SESSION.attachTransport(PLAYERS[1 - index], {
            send(bytes) {
                // 실제 패킷을 4틱 늦게 보내거나 여러 틱분을 한꺼번에 도착시킨다.
                const DUE = frame < 0 ? frame : Math.ceil((frame + 4) / burst) * burst;
                QUEUE.push({ due: DUE, target: 1 - index, bytes: bytes.slice() });
                return true;
            },
            subscribe(listener) {
                LISTENERS[index] = listener;
                return () => {
                    LISTENERS[index] = null;
                };
            },
        });
        return SESSION;
    });
    function poll() {
        while (QUEUE.length && QUEUE[0].due <= frame) {
            const PACKET = QUEUE.shift();
            LISTENERS[PACKET.target](PACKET.bytes);
        }
        for (const SESSION of SESSIONS) {
            SESSION.poll();
            assert.equal(SESSION.failure, null);
        }
    }

    try {
        for (; frame < TARGET + 40; frame++) {
            poll();
            if (frame >= 0 && frame < TARGET) {
                if (frame === 46 || frame === 94) {
                    SESSIONS[1].queueCommand(Uint8Array.of(37));
                }
                for (const [INDEX, SESSION] of SESSIONS.entries()) {
                    const INPUT = Uint8Array.of(idle ? 0 : ((frame * (INDEX + 1)) % 7) + 1);
                    assert.equal(SESSION.advance(INPUT).status, 'advanced');
                }
            }
        }
        const [HOST, GUEST] = SESSIONS;
        const EXPECTED = MATCHES[0].read();
        assert.deepEqual(MATCHES[1].read(), EXPECTED);
        if (desync) {
            // 8틱은 3의 배수가 아니다. 불일치를 무시하거나 11틱의 상태를 덮어쓰면 실패한다.
            assert.ok(EVENTS.some((event) => event.type === 'desync' && event.at === CHECKSUM));
            const RECOVERY = EVENTS.find((event) => event.type === 'recovered');
            assert.equal(RECOVERY?.from, CHECKSUM);
            assert.equal(RECOVERY?.target, TARGET);
            assert.equal(GUEST.metrics.recoveries, 1);
            assert.deepEqual(EXPECTED, { tick: TARGET, score: 6002 });
            assert.equal(GUEST.getStateHash(), HOST.getStateHash());
            return EXPECTED;
        }
        if (!idle) {
            // 기존 매 틱 저장 구현에서도 같은 명령 이력으로 도달하는 상태다.
            assert.deepEqual(EXPECTED, { tick: END, score: 4188 });
        } else {
            // 대기 중 원격 단발 입력 두 개는 호스트에서만 실제 보정으로 집계한다.
            assert.equal(HOST.metrics.rollbacks, 2);
            assert.equal(GUEST.metrics.rollbacks, 0);
            assert.ok(MATCHES[1].maintenanceLoads > 0);
            assert.ok(EVENTS.some((event) => event.type === 'reconciled' && event.maintenance));
        }
        const CORRECTIONS = EVENTS.filter((event) => event.type === 'reconciled' && !event.maintenance);
        assert.ok(CORRECTIONS.some((event) => event.restoredFrom < event.from));
        assert.equal(CORRECTIONS.length, HOST.metrics.rollbacks + GUEST.metrics.rollbacks);
        for (const [INDEX, SESSION] of SESSIONS.entries()) {
            assert.equal(SESSION.confirmedBoundary, END);
            if (!idle) {
                assert.ok(SESSION.metrics.rollbacks > 0);
            }
            assert.ok(SESSION.metrics.resimulatedTicks > END);
            assert.equal(SESSION.metrics.hashMismatches, 0);
            assert.equal(SESSION.metrics.recoveries, 0);
            const SAVES = MATCHES[INDEX].saves.map((sample) => sample.tick);
            assert.deepEqual(SAVES, BOUNDARIES, '확정 저장·체크섬 경계 이외의 캡처 또는 중복 캡처');
            assert.equal(SESSION.metrics.snapshotSaves, BOUNDARIES.length);
            assert.ok(SESSION.metrics.retainedSnapshotBytes < SESSION.profile.stateHistorySize * 3);
        }
        assert.deepEqual(MATCHES[0].saves, MATCHES[1].saves);
        assert.equal(
            EVENTS.some((event) => event.type === 'history-exhausted'),
            false,
        );

        const BOOT = HOST.exportConfirmedBootstrap();
        assert.deepEqual(MATCHES[0].read(), EXPECTED, '합류용 과거 조회가 현재 상태를 바꾸면 안 된다');
        assert.equal(BOOT.tick, END);
        assert.equal(BOOT.checkpoint.tick, 93);
        assert.deepEqual(
            BOOT.frames.map((entry) => entry.tick),
            [93, 94],
        );
        assert.equal(BOOT.frames[1].inputs[1].commands[0].payload[0], 37);
        assert.equal(GUEST.verifyConfirmedBootstrap(BOOT), true);
        const NEWCOMER = createMatch();
        const JOIN = createBootstrapReplay({ adapter: NEWCOMER, bootstrap: BOOT, maxCatchupSteps: 1 });
        assert.equal(JOIN.pulse().tick, 94);
        assert.equal(JOIN.pulse().status, 'done');
        assert.deepEqual(NEWCOMER.read(), EXPECTED);

        // 저장 경계가 아닌 47틱을 요청한다. 복구 도중에 실패해도 화면의 상태와
        // 기존 합류 데이터가 모두 남아야 한다. 같은 체크포인트에서 다시 시도한다.
        MATCHES[1].interruptRecovery();
        assert.equal(GUEST.requestResync(47), true);
        for (let i = 0; i < 40; i++, frame++) {
            poll();
        }
        assert.equal(GUEST.metrics.rejectedSnapshots, 1);
        assert.equal(GUEST.metrics.recoveries, 0);
        assert.deepEqual(MATCHES[1].read(), EXPECTED);
        assert.equal(GUEST.verifyConfirmedBootstrap(BOOT), true);

        const BEFORE_RETRY = MATCHES[1].saves.length;
        assert.equal(GUEST.requestResync(47), true);
        for (let i = 0; i < 40; i++, frame++) {
            poll();
        }
        const RECOVERED = EVENTS.filter((event) => event.type === 'recovered');
        assert.deepEqual(
            RECOVERED.map(({ from, target }) => [from, target]),
            [[45, END]],
        );
        assert.equal(GUEST.metrics.recoveries, 1);
        // 기존 상태 백업 1회와 45틱 후보의 왕복 검증 후에는 저장 경계만 재구축한다.
        assert.deepEqual(
            MATCHES[1].saves.slice(BEFORE_RETRY).map((sample) => sample.tick),
            [END, ...BOUNDARIES.filter((tick) => tick >= 45)],
        );
        assert.deepEqual(MATCHES[1].read(), EXPECTED);
        assert.equal(GUEST.getStateHash(), BOOT.hash);
        assert.deepEqual(GUEST.exportConfirmedBootstrap(), BOOT);
        return EXPECTED;
    } finally {
        for (const SESSION of SESSIONS) {
            SESSION.close();
        }
    }
}

assert.deepEqual(duel(1), duel(4));
// 대부분의 입력이 예측과 일치하는 대기 중에도 확정 저장 수는 같다.
assert.deepEqual(duel(1, { idle: true }), duel(4, { idle: true }));
duel(4, { desync: true });
console.log('P2P confirmed checkpoints: delayed inputs, burst replay, hash, late join and recovery PASS');

// 1인 연습 경기를 이전 체크포인트보다 길게 진행한다. 녹화는 5틱에서 잘리고,
// 마지막까지 진행한 뒤에도 그 5틱의 해시로 재생을 검증할 수 있어야 한다.
{
    const PROFILE = {
        ...profiles.action,
        baseInputDelayTicks: 0,
        confirmedSnapshotIntervalTicks: INTERVAL,
        checksumInterval: CHECKSUM,
        stateHistorySize: 14,
        maxHistoryBytes: 24,
        maxReplayBytes: 85,
    };
    const OPTIONS = {
        players: ['a'],
        localPlayerId: 'a',
        simulationVersion: 'confirmed-v1',
        sessionId: 'practice',
        inputSize: 1,
        recordReplay: true,
    };
    function start(settings) {
        return createSession({ ...OPTIONS, profile: { ...PROFILE, ...settings }, adapter: createMatch() });
    }
    for (const INVALID of [0, -1, 1.5, 15]) {
        assert.throws(() => start({ confirmedSnapshotIntervalTicks: INVALID }), RangeError);
    }
    assert.throws(() => start({ mode: 'lockstep' }), TypeError);
    assert.throws(() => start({ checksumInterval: 15 }), RangeError);
    assert.throws(() => start({ maxHistoryBytes: 2 }), { code: 'history-capacity' });

    const SESSION = start({});
    try {
        for (let i = 0; i < END; i++) {
            assert.equal(SESSION.advance(Uint8Array.of(i + 1)).status, 'advanced');
            assert.ok(SESSION.metrics.retainedSnapshotBytes <= PROFILE.maxHistoryBytes);
        }
        const REPLAY = SESSION.exportReplay();
        assert.equal(REPLAY.truncated, true);
        assert.equal(REPLAY.tick, 5);
        assert.deepEqual(playReplay({ adapter: createMatch(), replay: REPLAY }), { tick: 5, hash: REPLAY.hash });
    } finally {
        SESSION.close();
    }
    console.log('P2P confirmed checkpoints: bounded history, invalid profiles and truncated replay PASS');
}
