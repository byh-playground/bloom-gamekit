import { READY } from '../examples/rig.js';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { train, evaluate, validateModel } from '../examples/taekwondo.js';
const [DEST = 'taekwondo.json', WIDTH = '48'] = process.argv.slice(2);
if (!['12', '48', '96'].includes(WIDTH)) {
    throw new RangeError('12, 48, 96 중 선택하세요');
}
await READY;
const MODEL = train(Number(WIDTH));
validateModel(MODEL);
MODEL.training.recipeSha256 = createHash('sha256')
    .update(await readFile(new URL('../examples/taekwondo.js', import.meta.url)))
    .update(await readFile(new URL('../examples/rig.js', import.meta.url)))
    .update(await readFile(new URL('../examples/clips.js', import.meta.url)))
    .digest('hex');
MODEL.training.metrics = evaluate(MODEL);
await writeFile(DEST, JSON.stringify(MODEL) + '\n', { flag: 'wx' });
console.log(DEST, MODEL.training);
