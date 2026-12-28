import assert from 'node:assert/strict';
import { ESLint } from 'eslint';
const LINT = new ESLint();
for (const [FILE, CODE, FAIL] of [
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
]) {
    const RESULTS = await LINT.lintText(CODE, { filePath: FILE });
    const FLAGGED = RESULTS.some((x) => x.messages.some((m) => m.ruleId === 'project/domain-ownership'));
    assert.equal(FLAGGED, FAIL, FILE + ' ' + CODE);
}
