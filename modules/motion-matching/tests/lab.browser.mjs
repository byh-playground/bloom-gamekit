import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../examples/', import.meta.url));
const BUNDLE = async (file) =>
    (await build({ entryPoints: [ROOT + file], bundle: true, write: false, format: 'iife' })).outputFiles[0].text;
const BROWSER = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
});
try {
    for (const MOBILE of [false, true]) {
        const PAGE = await BROWSER.newPage({
            viewport: MOBILE ? { width: 390, height: 844 } : { width: 1280, height: 800 },
            hasTouch: MOBILE,
        });
        const ERRORS = [];
        PAGE.on('pageerror', (e) => ERRORS.push(e.message));
        const PREVIEW = process.argv.includes('--preview');
        const HTML = PREVIEW
            ? await readFile('dist/previews/motion-lab.html', 'utf8')
            : (await readFile(ROOT + 'index.html', 'utf8')).replace(/<script[^>]+><\/script>/, '');
        await PAGE.route('http://localhost/lab', (route) =>
            route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML }),
        );
        PAGE.on('console', (msg) => {
            if (msg.type() === 'error') {
                console.error(msg.text());
            }
        });
        await PAGE.goto('http://localhost/lab');
        if (!PREVIEW) {
            await PAGE.addScriptTag({
                content:
                    'globalThis.__motionLabSource=' +
                    JSON.stringify(await BUNDLE('worker.js')) +
                    ';' +
                    (await BUNDLE('lab.js')),
            });
        }
        try {
            await PAGE.waitForSelector('#stats:not(:empty)', { timeout: 20000 });
        } catch (error) {
            console.error(ERRORS, await PAGE.textContent('#status'));
            throw error;
        }
        assert.ok(await PAGE.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const BOX = await PAGE.locator('canvas').boundingBox();
        const TAP = async (x, y) => (MOBILE ? PAGE.touchscreen.tap(x, y) : PAGE.mouse.click(x, y));
        await TAP(BOX.x + BOX.width * 0.95, BOX.y + BOX.height * 0.2);
        await PAGE.getByText(/^빗나감/).waitFor({ timeout: 5000 });
        await TAP(BOX.x + BOX.width * 0.6, BOX.y + BOX.height * 0.37);
        await PAGE.getByText(/^접촉/).waitFor({ timeout: 5000 });

        await PAGE.click('#top');
        const POSES = new Set();
        for (const [ID, LABEL] of [
            ['front', '앞차기'],
            ['side', '옆차기'],
            ['round', '돌려차기'],
        ]) {
            await PAGE.click('[data-kick="' + ID + '"]');
            await PAGE.locator('#frame').filter({ hasText: LABEL }).waitFor({ timeout: 5000 });
            await PAGE.locator('#time').evaluate((el) => {
                el.value = String(Math.round(Number(el.max) * 0.36));
                el.dispatchEvent(new Event('input'));
            });
            const IMAGE = await PAGE.locator('canvas').screenshot({ type: 'jpeg', quality: 45 });
            POSES.add(IMAGE.toString('base64'));
            if (!MOBILE) {
                const THUMB = await PAGE.evaluate(() => {
                    const C = document.createElement('canvas');
                    C.width = 320;
                    C.height = 240;
                    C.getContext('2d').drawImage(document.querySelector('canvas'), 0, 0, 320, 240);
                    return C.toDataURL('image/jpeg', 0.72).split(',')[1];
                });
                console.log('pose-' + ID, THUMB);
            }
        }
        assert.equal(POSES.size, 3);
        await PAGE.click('#angle');
        await PAGE.click('#reset');
        await PAGE.locator('#force').evaluate((el) => {
            el.value = '-48';
            el.dispatchEvent(new Event('change'));
        });
        await PAGE.getByText(/재검색 .*→/).waitFor({ timeout: 5000 });
        await PAGE.selectOption('#task', 'ball');
        await PAGE.getByText(/공 전방 속도/).waitFor({ timeout: 5000 });
        const DOWNLOAD = PAGE.waitForEvent('download');
        await PAGE.click('#save');
        const PATH = await (await DOWNLOAD).path();
        assert.ok((await readFile(PATH, 'utf8')).includes('projector'));
        await PAGE.setInputFiles('#file', {
            name: 'model.json',
            mimeType: 'application/json',
            buffer: await readFile(PATH),
        });
        await PAGE.getByText(/불러옴/).waitFor({ timeout: 12000 });
        console.log(MOBILE ? 'touch' : 'desktop', await PAGE.textContent('#stats'));
        assert.deepEqual(ERRORS, []);
        await PAGE.close();
    }
} finally {
    await BROWSER.close();
}
