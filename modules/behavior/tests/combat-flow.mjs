import assert from 'node:assert/strict';
import { TimedEdgeBuffer } from '../../../dist/input.js';
import { ActionSequences, BreakGauge, RechargingPool } from '../../../dist/behavior.js';

// 앞선 두 발이 적중한 순간 마지막 발의 예약을 보존하고, 같은 틱으로 되돌려 다시 소비한다.
const INPUT = new TimedEdgeBuffer({ windowMs: 150, followUpMs: 650 });
const KICKS = new ActionSequences({ 평강: '돌려차기', 평평강: '연속 돌려차기' });
const ENERGY = new RechargingPool({ max: 100, rate: 20, delayMs: 500, boostAfterMs: 1000, boostMultiplier: 4 });
const STANCE = new BreakGauge({ max: 50, decayDelayMs: 2000, decayRate: 10, resetAfterMs: 1200 });
let chain = '';
for (const TIME of [0, 0.25]) {
    INPUT.put({ key: '평' }, TIME);
    assert.ok(ENERGY.spend(10));
    chain = KICKS.advance(chain, INPUT.take(TIME).key);
    assert.equal(STANCE.hit(15), false);
}
const AIM = { x: 2, y: 1 };
INPUT.put({ key: '평' }, 0.31);
INPUT.put({ key: '강', target: AIM, age: 0.05 }, 0.4);
AIM.y = 7;
INPUT.holdForChain(0.45);
const CHECKPOINT = {
    edge: INPUT.capture(),
    chain,
    stamina: ENERGY.value,
    rest: ENERGY.elapsedSeconds,
    poise: STANCE.capture(),
};
for (const REPLAY of [false, true]) {
    if (REPLAY) {
        INPUT.load(CHECKPOINT.edge);
        chain = CHECKPOINT.chain;
        ENERGY.load(CHECKPOINT.stamina, CHECKPOINT.rest);
        STANCE.load(CHECKPOINT.poise);
    }
    const VIEW = INPUT.peek(0.8);
    VIEW.target.x = 9;
    const ATTACK = INPUT.take(0.8);
    assert.deepEqual(ATTACK.target, { x: 2, y: 1 });
    assert.equal(ATTACK.age, 0.8 - (0.4 - 0.05));
    assert.equal(INPUT.take(0.8), null);
    assert.equal(KICKS.resolve(chain, ATTACK.key), '연속 돌려차기');
    assert.ok(ENERGY.spend(30));
    assert.ok(STANCE.hit(20));
    assert.equal(STANCE.hit(1), false);
    STANCE.tick(1.25, true);
    assert.equal(STANCE.snapshot().broken, true);
    STANCE.restored();
    assert.equal(STANCE.snapshot().value, 0);
    ENERGY.tick(0.75);
    assert.equal(ENERGY.spend(60), false);
    ENERGY.tick(0.5);
    assert.equal(ENERGY.value, 80);
    chain = KICKS.advance(chain, ATTACK.key);
    assert.equal(KICKS.resolve(KICKS.advance(chain, '평'), '강'), '돌려차기');
}
// 빗나간 뒤 기한을 줄여도 이미 늦은 입력이 다음 동작으로 넘어가지 않는다.
INPUT.load(CHECKPOINT.edge);
INPUT.endChain(0.8);
assert.equal(INPUT.peek(0.8), null);
INPUT.put({ key: '평' }, 0);
INPUT.holdForChain(0.15);
assert.equal(INPUT.take(0.16), null);
console.log('Confirmed follow-up, exact aim, resource spend, stagger and rollback passed.');
