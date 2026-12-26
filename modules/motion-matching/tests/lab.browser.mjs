import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../examples/', import.meta.url));
const BUNDLE = async (file) =>
    (await build({ entryPoints: [ROOT + file], bundle: true, write: false, format: 'iife' })).outputFiles[0].text;
const BROWSER = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
try {
    for (const MOBILE of [false, true]) {
        const PAGE = await BROWSER.newPage({
            viewport: MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 800 },
            hasTouch: MOBILE,
        });
        const ERRORS = [];
        PAGE.on('pageerror', (e) => ERRORS.push(e.message));
        if (process.argv.includes('--preview')) {
            await PAGE.setContent(await readFile('dist/previews/motion-lab.html', 'utf8'));
        } else {
            await PAGE.setContent((await readFile(ROOT + 'index.html', 'utf8')).replace(/<script[^>]+><\/script>/, ''));
            await PAGE.addScriptTag({
                content:
                    'globalThis.__motionLabSource=' +
                    JSON.stringify(await BUNDLE('worker.js')) +
                    ';' +
                    (await BUNDLE('lab.js')),
            });
        }
        await PAGE.waitForSelector('#stats:not(:empty)', { timeout: 8000 });
        assert.ok(await PAGE.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const BOX = await PAGE.locator('canvas').boundingBox();
        const TAP = async (x, y) => (MOBILE ? PAGE.touchscreen.tap(x, y) : PAGE.mouse.click(x, y));
        await TAP(BOX.x + BOX.width * 0.95, BOX.y + BOX.height * 0.2);
        await PAGE.getByText(/^빗나감/).waitFor({ timeout: 2500 });
        await TAP(BOX.x + BOX.width * 0.6, BOX.y + BOX.height * 0.37);
        await PAGE.getByText(/^접촉/).waitFor({ timeout: 2500 });
        await PAGE.selectOption('#width', '96');
        await PAGE.click('#train');
        await PAGE.getByText(/현재 96노드/).waitFor({ timeout: 5000 });
        const DOWNLOAD = PAGE.waitForEvent('download');
        await PAGE.click('#save');
        const PATH = await (await DOWNLOAD).path();
        assert.ok((await readFile(PATH, 'utf8')).includes('projector'));
        await PAGE.selectOption('#width', '12');
        await PAGE.click('#train');
        await PAGE.getByText(/현재 12노드/).waitFor({ timeout: 5000 });
        await PAGE.setInputFiles('#file', {
            name: 'model.json',
            mimeType: 'application/json',
            buffer: await readFile(PATH),
        });
        await PAGE.getByText(/현재 96노드/).waitFor({ timeout: 5000 });
        console.log(MOBILE ? 'touch' : 'desktop', await PAGE.textContent('#stats'));
        assert.deepEqual(ERRORS, []);
        await PAGE.close();
    }
} finally {
    await BROWSER.close();
}
