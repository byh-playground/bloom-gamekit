import assert from 'node:assert/strict';
import test from 'node:test';
import { ExactRoomCutover } from '../exact-room-cutover.js';

function fixture(carrier = JSON) {
    let time = 10;
    const OWNER = { roomId: 'live-room', identity: {}, epoch: 7 };
    const STATE = {
        current: OWNER,
        stopped: null,
        challenge: null,
        publications: 0,
        cancellations: 0,
        fences: 0,
    };
    const PORT = {
        readOwner: () => STATE.current,
        sendChallenge(_owner, challenge) {
            STATE.challenge = carrier.parse(carrier.stringify(challenge));
            return true;
        },
        proveTerminal(_owner, closure) {
            return STATE.stopped === closure.through && closure.tail === 'canonical-anchor'
                ? { proof: closure.tail }
                : null;
        },
        fenceOwner(owner) {
            if (STATE.current !== owner) {
                return false;
            }
            STATE.fences++;
            STATE.current = null;
            return true;
        },
        prepareSuccessor(boundary, nextEpoch, proof) {
            assert.equal(STATE.current, null);
            assert.deepEqual(boundary, { roomId: 'live-room', epoch: 7, through: 31 });
            assert.equal(nextEpoch, 8);
            assert.equal(proof.proof, 'canonical-anchor');
            return {
                publish() {
                    STATE.publications++;
                    return true;
                },
                abort() {
                    STATE.cancellations++;
                },
            };
        },
    };
    const POLICY = new ExactRoomCutover({
        port: PORT,
        now: () => time,
        nonce: () => 'challenge',
        timeoutMs: 20,
    });
    return {
        state: STATE,
        owner: OWNER,
        policy: POLICY,
        port: PORT,
        setTime: (value) => {
            time = value;
        },
    };
}

for (const [LABEL, CARRIER] of [
    ['JSON WSS control envelope', JSON],
    [
        'UTF-8 RTC control envelope',
        {
            stringify: (value) => new TextEncoder().encode(JSON.stringify(value)),
            parse: (bytes) => JSON.parse(new TextDecoder().decode(bytes)),
        },
    ],
]) {
    test(LABEL + ' proves a terminal boundary, fences first, and publishes once', async () => {
        const F = fixture(CARRIER);
        assert.ok(F.policy.request());
        const CLOSED = { ...F.state.challenge, through: 31, tail: 'canonical-anchor' };
        assert.equal(F.policy.accept(F.owner.identity, CLOSED), null);
        F.state.stopped = 31;
        assert.equal(F.policy.accept({}, CLOSED), null);
        assert.equal(F.policy.accept(F.owner.identity, { ...CLOSED, epoch: 8 }), null);
        assert.equal(F.policy.accept(F.owner.identity, { ...CLOSED, nonce: 'stale' }), null);
        assert.equal(F.policy.accept(F.owner.identity, { ...CLOSED, tail: 'missing' }), null);
        assert.deepEqual(F.policy.accept(F.owner.identity, CLOSED), {
            roomId: 'live-room',
            epoch: 7,
            through: 31,
        });
        assert.equal(F.policy.accept(F.owner.identity, CLOSED), null);
        assert.equal((await F.policy.resume(7)).status, 'unavailable');
        const [FIRST, SECOND] = await Promise.all([F.policy.resume(8), F.policy.resume(8)]);
        assert.equal(FIRST.status, 'resumed');
        assert.equal(SECOND.status, 'unavailable');
        assert.equal(F.state.fences, 1);
        assert.equal(F.state.publications, 1);
    });
}

test('absence of terminal proof expires the attempt without making a successor', async () => {
    const F = fixture();
    assert.ok(F.policy.request());
    F.setTime(30);
    assert.equal(F.policy.expire(), true);
    assert.equal(F.policy.phase, 'failed-closed');
    assert.equal((await F.policy.resume(8)).status, 'unavailable');
    assert.equal(F.state.fences, 1);
    assert.equal(F.state.publications, 0);
});

test('a late prepared successor cannot publish and is cleaned up', async () => {
    const F = fixture();
    let release;
    F.port.prepareSuccessor = () =>
        new Promise((resolve) => {
            release = resolve;
        });
    F.policy.request();
    F.state.stopped = 31;
    assert.ok(
        F.policy.accept(F.owner.identity, {
            ...F.state.challenge,
            through: 31,
            tail: 'canonical-anchor',
        }),
    );
    assert.equal((await F.policy.resume(8)).status, 'failed-closed');
    release({
        publish: () => {
            F.state.publications++;
            return true;
        },
        abort: () => {
            F.state.cancellations++;
        },
    });
    await Promise.resolve();
    assert.equal(F.state.publications, 0);
    assert.equal(F.state.cancellations, 1);
});
