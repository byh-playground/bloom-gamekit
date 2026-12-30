import assert from 'node:assert/strict';
import { PolicyEpisode } from '../../../dist/policy-training.js';

// 같은 두 자리가 저장 지점에서 재개합니다. 한 번은 수집 한도에 도달하고,
// 다시 재개한 판에서는 같은 구간 끝에 승자가 나옵니다.
for (const TERMINAL of [false, true]) {
    const ACTORS = [0, 1].map((seat) => new PolicyEpisode({ seat, startTick: 90, gamma: 0.5 }));
    for (const [SEAT, EPISODE] of ACTORS.entries()) {
        EPISODE.record({ seat: SEAT, tick: 90, step: { action: 'advance' } });
        assert.throws(() => EPISODE.advance({ seat: 1 - SEAT, tick: 91, terminal: false, reward: 0 }));
        const MOVE = EPISODE.advance({ seat: SEAT, tick: 91, terminal: false, reward: 0, potential: 0.5 });
        assert.deepEqual(MOVE, { action: 'advance', reward: 0.25 });
        assert.throws(() => EPISODE.record({ seat: SEAT, tick: 90, step: {} }));
        EPISODE.record({ seat: SEAT, tick: 91, step: { action: 'contest' } });
        assert.throws(() => EPISODE.finish({ tick: 91, bootstrap: 0 }));
        const PAYOFF = SEAT === 0 ? 1 : -1;
        const LAST = EPISODE.advance({
            seat: SEAT,
            tick: 92,
            terminal: TERMINAL,
            reward: TERMINAL ? PAYOFF : 0,
            potential: 0.75,
        });
        assert.equal(LAST.reward, TERMINAL ? PAYOFF - 0.5 : -0.125);
        if (TERMINAL) {
            assert.throws(() => EPISODE.finish({ tick: 92, bootstrap: 1 }));
        } else {
            assert.throws(() => EPISODE.finish({ tick: 92 }));
        }
        const SUMMARY = EPISODE.finish({ tick: 92, bootstrap: TERMINAL ? 0 : PAYOFF });
        assert.equal(SUMMARY.count, 2);
        assert.equal(SUMMARY.gamma, 0.5);
        assert.equal(SUMMARY.terminal, TERMINAL);
        assert.equal(SUMMARY.discountedReturn, TERMINAL ? 0.5 * PAYOFF : 0.1875 + 0.25 * PAYOFF);
        assert.throws(() => EPISODE.record({ seat: SEAT, tick: 92, step: {} }));
    }
}
console.log('Policy training: resumed seats, settlement and truncation passed');
