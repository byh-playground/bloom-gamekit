import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

class Train {
    static execute(file, args = [], input) {
        const PATH = fileURLToPath(new URL(file, import.meta.url));
        const PY = process.env.PYTHON || 'python3';
        return execFileSync(
            file.endsWith('.py') ? PY : process.execPath,
            [...(file.endsWith('.py') ? ['-B'] : []), PATH, ...args],
            { input, maxBuffer: 64000000 },
        );
    }
}

const [DEST = 'strike.json', WIDTH = '80', STEPS = '12000'] = process.argv.slice(2);
if (!['48', '80'].includes(WIDTH) || !['3000', '12000'].includes(STEPS)) {
    throw new Error('폭 48/80, 학습 3000/12000');
}
const TMP = await mkdtemp(join(tmpdir(), 'bloom-motion-'));
const RAW = join(TMP, 'latent.json'),
    TUNED = join(TMP, 'policy.json');

try {
    const SAMPLES = Train.execute('samples.mjs');
    await writeFile(RAW, Train.execute('../../motion-training/scripts/latent.py', [WIDTH, STEPS], SAMPLES));
    console.log(Train.execute('policy.mjs', [RAW, TUNED]).toString());
    const ROWS = Train.execute('impact.mjs', [TUNED]);
    const MODEL = Train.execute('../../motion-training/scripts/impact.py', [TUNED], ROWS);
    await writeFile(DEST, MODEL, { flag: 'wx' });
    console.log(DEST, (await readFile(DEST)).length);
} finally {
    await rm(TMP, { recursive: true, force: true });
}
