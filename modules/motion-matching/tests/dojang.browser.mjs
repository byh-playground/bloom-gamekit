import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const BROWSER = await chromium.launch({
    args: ['--enable-unsafe-swiftshader'],
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
});
try {
    for (const MOBILE of [false, true]) {
        const PAGE = await BROWSER.newPage({
            viewport: MOBILE ? { width: 390, height: 844 } : { width: 960, height: 600 },
            hasTouch: MOBILE,
        });
        const ERRORS = [];
        PAGE.on('pageerror', (e) => ERRORS.push(e.message));
        await PAGE.goto(pathToFileURL('dist/previews/taekwondo.html').href);
        await PAGE.waitForSelector('canvas[data-x]');
        assert.equal(await PAGE.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (MOBILE) {
            await PAGE.locator('#push').tap();
        } else {
            await PAGE.keyboard.press('q');
        }
        await PAGE.waitForSelector('canvas[data-push="true"]');
        if (MOBILE) {
            await PAGE.touchscreen.tap(252, 416);
        } else {
            await PAGE.mouse.click(561, 291);
        }
        await PAGE.waitForFunction(() => document.querySelector('#hits').textContent === '01');
        if (!MOBILE) {
            await PAGE.keyboard.down('w');
            await PAGE.keyboard.down('a');
            await PAGE.waitForFunction(() => {
                const D = document.querySelector('canvas').dataset;
                return +D.x < -0.7 && +D.z < -0.15;
            });
            await PAGE.keyboard.up('a');
            await PAGE.keyboard.up('w');
            await PAGE.keyboard.down('s');
            await PAGE.keyboard.down('d');
            await PAGE.waitForFunction(() => +document.querySelector('canvas').dataset.z > 0.05);
            await PAGE.keyboard.up('s');
            await PAGE.keyboard.up('d');
            await PAGE.keyboard.press('r');
            await PAGE.waitForFunction(() => document.querySelector('#hits').textContent === '00');
            await PAGE.keyboard.press('Space');
            await PAGE.mouse.click(561, 232);
            await PAGE.waitForFunction(
                () =>
                    document.querySelector('#hits').textContent === '01' &&
                    document.querySelector('#result').textContent.includes('공중'),
            );
        } else {
            await PAGE.locator('#jump').tap();
        }
        await PAGE.waitForSelector('canvas[data-jumps="1"][data-height="0.000"]');
        if (!MOBILE) {
            await PAGE.keyboard.press('r');
            await PAGE.waitForSelector('canvas[data-jumps="0"]');
            await PAGE.keyboard.press('e');
            await PAGE.waitForSelector('canvas[data-down="true"]');
            await PAGE.waitForSelector('canvas[data-recovery=""]');
            const X = await PAGE.locator('canvas').evaluate((el) => Number(el.dataset.x));
            await PAGE.mouse.click(480 + ((0.58 - (X + 0.55) * 0.66) * 600) / 4.28, 291);
            await PAGE.waitForFunction(() => document.querySelector('#hits').textContent === '01');
        }
        assert.deepEqual(ERRORS, []);
        console.log(MOBILE ? 'touch passed' : 'keyboard and mouse passed');
        await PAGE.close();
    }
} finally {
    await BROWSER.close();
}
