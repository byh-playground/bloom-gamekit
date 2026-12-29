import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
const LINT = new ESLint();
for (const [FILE, CODE, FAIL] of [
    ['modules/input/check.js', 'class Attack { static hit(target){target.hp -= 1;} }', true],
    ['modules/input/check.js', "class Attack { hit(target){target['health']--;} }", true],
    ['modules/input/check.js', 'class Attack { hit(target){delete target.poise;} }', true],
    ['modules/input/check.js', 'class Attack { hit(target){target.takeDamage(1);} }', false],
    ['modules/input/check.js', 'class Unit { hit(){this.hp--;} }', false],
    [
        'modules/input/check.js',
        'class View { draw(data, out){out[0]=data.hp;const dto={};dto.hp=data.hp;return dto;} }',
        false,
    ],
    ['modules/input/check.js', 'class View { draw(target){ { const target = {}; target.hp = 1; } } }', false],
    ['modules/input/check.js', 'export function damage(hp){return hp-1;}', true],
    ['modules/input/check.js', 'export const HIT = (hp)=>hp-1;', true],
    ['modules/input/check.js', 'function make(){let n=0;return {hit(){n++;}};}', true],
    ['modules/input/check.js', 'export default (hp)=>hp-1;', true],
    [
        'modules/input/check.js',
        'class Owner{#n=0;hit(){this.#n++;}} export function create(){return new Owner();}',
        false,
    ],
    ['modules/input/check.js', 'export class Hit{static damage(hp){return hp-1;}}', false],
    ['modules/input/check.js', 'export const STATE={hp:1};', false],
    ['modules/input/check.html', '<script type="module">function damage(hp){return hp-1;}</script>', true],
    ['modules/input/tests/check.mjs', 'export function example(){}', false],
    ['modules/input/check.js', 'export const UNIT = {hp:1,hit(d){this.hp -= d;}};', true],
    ['modules/input/check.js', 'export function damage(hp){return new Number(hp-1);}', true],
    ['modules/input/check.js', 'export const HIT = (()=>{let hp=10;return ()=>--hp;})();', true],
    ['modules/input/check.js', 'class Pool { create(){let x=0; return Object.freeze({step(){x++;}});} }', true],
    ['modules/input/check.js', 'class Pool { create(){const DATA={x:0}; return {step(){DATA.x++;}};} }', true],
    ['modules/input/check.js', 'class Pool { create(){return {x:0};} }', false],
    ['modules/input/check.js', 'class Pool { run(){return [1,2].map(x=>x*2);} }', false],
    ['modules/input/check.js', 'export const HIT = (()=>{let hp=10;return ()=>{let hp=2;return --hp;};})();', false],
    ['modules/input/check.js', 'class Pool{create(hp=0){return {hit(){return ++hp;}};}}', true],
    ['modules/input/check.js', 'class Pool{create(){let hp=0; const API={hit(){return ++hp;}}; return API;}}', true],
    ['modules/input/check.js', 'class Pool{create(){const DATA=[];return {hit(){DATA.push(1);}};}}', true],
]) {
    const RESULTS = await LINT.lintText(CODE, { filePath: FILE });
    const FLAGGED = RESULTS.some((x) => x.messages.some((m) => m.ruleId === 'project/domain-ownership'));
    assert.equal(FLAGGED, FAIL, FILE + ' ' + CODE);
}
