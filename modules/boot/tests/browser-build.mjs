import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { buildBrowserRelease, verifyBrowserRelease, buildClassic } from '../browser-build.js';
import { buildPwaRelease } from '../../pwa/build.js';

const BASE = await mkdtemp(join(tmpdir(), 'gamekit-web-'));
const LOADER = await readFile(new URL('../browser-loader.js', import.meta.url), 'utf8');
async function stage(html) {
    const ROOT = await mkdtemp(join(BASE, 'case-'));
    await mkdir(join(ROOT, 'src'));
    for (const [NAME, CONTENTS] of Object.entries({
        'index.html': '<!doctype html><html><head>' + html + '</head><body></body></html>',
        'src/a.js': "import {split} from './shared.js';globalThis.a=split;",
        'src/b.js': "import {split} from '@game/shared';globalThis.b=split;",
        'src/shared.js': "export const split=new URL('./worker.js',import.meta.url).href;",
        'src/worker.js': "postMessage('hello');",
        'one.js': 'globalThis.order=[1];',
        'two.js': 'globalThis.order.push(2);',
    })) {
        await writeFile(join(ROOT, NAME), CONTENTS);
    }
    return { outDir: ROOT, build, loader: LOADER };
}
const MAP = '<script type="importmap">{"imports":{"@game/shared":"./src/shared.js"}}</script>';
const GAME =
    '<link rel="modulepreload" data-community-entry href="./src/b.js?release=0123456789abcdef01234567" integrity="stale">';
const MAIN = '<script type="module" src="./src/a.js"></script>';
try {
    const HEAD = '<meta charset="utf-8"><script data-gamekit-source src="./src/community/browser-loader.js"></script>';
    await assert.rejects(buildBrowserRelease(await stage(HEAD + HEAD + MAIN)), /duplicate GameKit source loader/u);
    await assert.rejects(
        buildBrowserRelease(await stage(HEAD.replace('browser-loader.js', 'other.js') + MAIN)),
        /Invalid/u,
    );
    const ARGS = await stage(HEAD + MAP + GAME + MAIN + '<script type="module">await import("./src/a.js")</script>');
    const DATA = await buildBrowserRelease({ ...ARGS, community: true });
    assert.equal(DATA.preloads.length, 3);
    assert.deepEqual(DATA.boots, [DATA.entries['src/a.js']]);
    const INDEX = join(ARGS.outDir, 'index.html');
    const TEXT = await readFile(INDEX, 'utf8');
    assert.ok(TEXT.indexOf('charset') < TEXT.indexOf('data-gamekit-loader'));
    assert.ok(!TEXT.includes('data-gamekit-source'));
    assert.ok(TEXT.indexOf('data-gamekit-loader') < TEXT.indexOf('modulepreload'));
    assert.ok(!TEXT.includes('stale') && !TEXT.includes('import("./src/a.js")'));
    assert.ok(TEXT.includes('data-gamekit-preload'));
    const CHUNK = DATA.preloads.find((p) => p.includes('/shared-'));
    const FILE = join(ARGS.outDir, CHUNK);
    assert.match(await readFile(FILE, 'utf8'), /\.\.\/src\/shared\.js/u);
    await buildPwaRelease({ html: INDEX, out: ARGS.outDir, check: false });
    await verifyBrowserRelease({ ...ARGS, community: true });
    const RELEASE = await readFile(INDEX, 'utf8');
    assert.ok(RELEASE.includes(DATA.entries['src/b.js'] + '?release='));
    await writeFile(
        INDEX,
        RELEASE.replace(
            'href="./' + DATA.entries['src/b.js'] + '?release=',
            'href="./' + DATA.entries['src/b.js'] + '?invalid=',
        ),
    );
    await assert.rejects(verifyBrowserRelease(ARGS), /Release URL/u);
    for (const ATTR of ['data-gamekit-loader', 'data-community-entry', 'bloom-gamekit-release']) {
        await writeFile(INDEX, RELEASE.replace(ATTR, 'removed'));
        await assert.rejects(verifyBrowserRelease(ARGS));
    }
    await writeFile(INDEX, RELEASE);
    await writeFile(FILE, 'corrupt');
    await assert.rejects(verifyBrowserRelease(ARGS), /Invalid browser output/u);
    await assert.rejects(buildBrowserRelease({ ...(await stage(MAIN)), community: true }), /Community/u);
    await assert.rejects(buildBrowserRelease(await stage(GAME + GAME)), /Community/u);
    await assert.rejects(
        buildBrowserRelease({ ...(await stage(MAIN)), entries: ['../outside.js'] }),
        /Invalid staged path/u,
    );
    const DUPLICATE = await stage(
        '<link rel="modulepreload" href="./src/a.js"><script type="module" src="./src/a.js"></script>',
    );
    const SINGLE = await buildBrowserRelease(DUPLICATE);
    assert.deepEqual(SINGLE.boots, [SINGLE.entries['src/a.js']]);
    assert.ok(SINGLE.preloads.includes(SINGLE.boots[0]));
    const LAZY = await buildBrowserRelease({ ...(await stage(MAIN)), entries: ['src/worker.js'] });
    assert.ok(LAZY.entries['src/worker.js']);
    assert.ok(!LAZY.preloads.includes(LAZY.entries['src/worker.js']));
    const CLASSIC = await stage('<script defer src="./one.js"></script><script defer src="./two.js"></script>');
    const GROUP = await buildBrowserRelease({ ...CLASSIC, classic: true });
    assert.match(await readFile(join(CLASSIC.outDir, GROUP.classicFile), 'utf8'), /order=\[1\][\s\S]*order\.push/u);
    const ORDERED = await stage('');
    assert.equal(await buildClassic({ ...ORDERED, files: ['one.js', 'two.js'] }), GROUP.classicFile);
    console.log(
        'Browser delivery: split graph, import map, asset paths, staged PWA, classic order and failure checks passed.',
    );
} finally {
    await rm(BASE, { recursive: true, force: true });
}
