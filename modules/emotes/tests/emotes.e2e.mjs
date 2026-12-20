import assert from 'node:assert/strict';
import { launchBrowser, serveRepository } from '../../rollback/scripts/browser-helpers.mjs';

// 두 시점의 HUD를 한 화면에 두고, 신호만 로컬로 교환한 실제 WebRTC 앱 채널로 주고받는다.
const SERVER = await serveRepository();
let browser;
try {
    browser = await launchBrowser();
    const PAGE = await browser.newPage({ hasTouch: true, viewport: { width: 360, height: 740 } });
    const ERRORS = [];
    PAGE.on('pageerror', (error) => ERRORS.push(error.message));
    PAGE.setDefaultTimeout(5000);
    await PAGE.route('**/match.html', (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
                <style>#a footer { padding-left: 144px } section { padding-top: 170px } aside { display: inline-block; width:72px; height:72px }</style>
                <section id="a"><aside></aside><aside></aside><footer></footer></section>
                <section id="b"><aside></aside><aside></aside><footer></footer></section>`,
        }),
    );
    await PAGE.goto(`http://127.0.0.1:${SERVER.address().port}/match.html`);
    await PAGE.evaluate(async () => {
        const TRANSPORT = await import('/dist/transport.js');
        const EMOTES = await import('/dist/emotes.js');
        const ROOMS = await Promise.all(
            ['host', 'join'].map((role) =>
                TRANSPORT.createNostrRoom({
                    role,
                    room: '4821',
                    namespace: 'emotes',
                    version: 'demo',
                    rtcConfig: { iceServers: [] },
                    signalerFactory: TRANSPORT.createLocalSignaler,
                    collisionCheckMs: 0,
                    timeoutMs: 12000,
                }),
            ),
        );
        await Promise.all(ROOMS.map((room) => room.opened));
        window.mountMatch = (config) =>
            ROOMS.map((room) => {
                const ROOT = document.getElementById(room.localPlayerId);
                const HUD = EMOTES.mountEmotes({
                    ...config,
                    controls: ROOT.querySelector('footer'),
                    anchorFor: (id) => ROOT.querySelectorAll('aside')[id === 'a' ? 0 : 1],
                    localId: room.localPlayerId,
                    players: ['a', 'b'],
                    send: (packet) => room.app.send(packet),
                });
                const INBOX = [];
                const OFF = room.app.subscribe((bytes) => {
                    INBOX.push(bytes);
                    HUD.receive(room.remotePlayerId, bytes);
                });
                return { room, hud: HUD, inbox: INBOX, off: OFF };
            });
        window.views = window.mountMatch();
    });
    const CDP = await PAGE.context().newCDPSession(PAGE);
    async function center(selector) {
        const TARGET = PAGE.locator(selector);
        await TARGET.waitFor({ state: 'visible' });
        const BOX = await TARGET.boundingBox();
        const X = BOX.x + BOX.width / 2;
        const Y = BOX.y + BOX.height / 2;
        assert.ok(X > 0 && X < 360 && Y > 0 && Y < 740, selector);
        return { x: X, y: Y };
    }
    function touch(type, point) {
        return CDP.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
    }
    const TOGGLE = '#a [data-emotes="toggle"]';
    const START = await center(TOGGLE);
    async function drag(id) {
        await touch('touchStart', START);
        const ITEM = `#a footer [data-emote="${id}"]`;
        await touch('touchMove', await center(ITEM));
        await PAGE.waitForSelector(ITEM + '[data-selected="true"]');
        assert.equal(await PAGE.locator('#a aside [data-emote]').count(), 0);
    }
    async function assertCanceled() {
        assert.equal(await PAGE.getAttribute(TOGGLE, 'aria-expanded'), 'false');
        assert.equal(await PAGE.locator('aside [data-emote]').count(), 0);
        assert.equal(await PAGE.evaluate(() => window.views[1].inbox.length), 0);
    }
    await PAGE.tap(TOGGLE);
    await assertCanceled();
    // 중앙에서 위로 짧게 밀면 선택되고, 한 픽셀 안쪽으로 돌아오면 취소됩니다.
    await touch('touchStart', START);
    const TOP = await center('#a footer [data-emote="1"]');
    assert.equal(START.y - TOP.y, 64);
    await touch('touchMove', { x: START.x, y: START.y - 16 });
    await PAGE.waitForSelector('#a footer [data-emote="1"][data-selected="true"]');
    await touch('touchMove', { x: START.x, y: START.y - 15 });
    await PAGE.locator('#a footer [data-selected="true"]').waitFor({ state: 'hidden' });
    await touch('touchEnd');
    await assertCanceled();
    await drag(4);
    await touch('touchMove', START);
    await PAGE.locator('#a footer [data-selected="true"]').waitFor({ state: 'hidden' });
    await touch('touchEnd');
    await assertCanceled();
    await drag(3);
    await touch('touchCancel');
    await assertCanceled();

    await touch('touchStart', START);
    const TEASE = await center('#a footer [data-emote="2"]');
    await touch('touchMove', {
        x: START.x + (TEASE.x - START.x) * 0.3,
        y: START.y + (TEASE.y - START.y) * 0.3,
    });
    await PAGE.waitForSelector('#a footer [data-emote="2"][data-selected="true"]');
    assert.deepEqual(await PAGE.locator('#a footer [data-emote]').allTextContents(), [
        '👋',
        '😜',
        '👍',
        '😆',
        '🥲',
    ]);
    await touch('touchEnd');
    await PAGE.waitForSelector('#b aside:first-child [data-emote="2"][aria-label="메롱"]');
    assert.equal(await PAGE.locator('#a aside:first-child [data-emote="2"]').count(), 1);
    assert.equal(await PAGE.evaluate(() => window.views[0].hud.play(1)), false);
    await PAGE.locator('aside [data-emote]').first().waitFor({ state: 'detached' });

    // 표시가 끝난 뒤 같은 패킷을 다시 받아도 떠오르지 않는다.
    await PAGE.evaluate(() => window.views[0].room.app.send(window.views[1].inbox[0]));
    await PAGE.waitForFunction(() => window.views[1].inbox.length === 2);
    assert.equal(await PAGE.locator('aside [data-emote]').count(), 0);

    await PAGE.tap('#b [data-emotes="mute"]');
    await drag(5);
    await touch('touchEnd');
    await PAGE.waitForFunction(() => window.views[1].inbox.length === 3);
    assert.equal(await PAGE.locator('#b aside [data-emote]').count(), 0);
    await PAGE.tap('#b [data-emotes="mute"]');
    const ORIGIN = await center('#b [data-emotes="toggle"]');
    await PAGE.mouse.move(ORIGIN.x, ORIGIN.y);
    await PAGE.mouse.down();
    const TARGET = await center('#b footer [data-emote="3"]');
    await PAGE.mouse.move(TARGET.x, TARGET.y, { steps: 5 });
    await PAGE.waitForSelector('#b footer [data-emote="3"][data-selected="true"]');
    await PAGE.mouse.up();
    await PAGE.waitForSelector('#a aside:nth-child(2) [data-emote="3"]');
    await PAGE.evaluate(() => {
        for (const VIEW of window.views) {
            VIEW.off();
            VIEW.hud.destroy();
        }
        // 같은 번호를 다른 의미로 쓰는 경기로 바뀌면 이전 목록의 지연 패킷은 무시합니다.
        const OLD = window.views[1].inbox[0];
        window.matchMs = 0;
        window.views = window.mountMatch({
            now: () => window.matchMs,
            catalogId: 101,
            items: [
                { id: 2, label: '수비', icon: '🛡️' },
                { id: 1, label: '공 줘', icon: '🏐' },
            ],
            renderIcon(item, { target, playerId }) {
                const ICON = document.createElement('span');
                ICON.textContent = item.icon;
                ICON.dataset.skin = playerId + '-' + target;
                return ICON;
            },
        });
        window.views[0].room.app.send(OLD);
    });
    await PAGE.waitForFunction(() => window.views[1].inbox.length === 1);
    assert.equal(await PAGE.locator('aside [data-emote]').count(), 0);
    await drag(2);
    await PAGE.waitForSelector('#a footer [data-skin="a-wheel"]');
    await touch('touchEnd');
    await PAGE.waitForSelector('#b aside [aria-label="수비"] [data-skin="a-bubble"]');
    // 게임이 간격을 지정하지 않으면 499ms에는 막고 500ms에 양쪽 말풍선을 교체합니다.
    assert.equal(
        await PAGE.evaluate(() => {
            window.matchMs = 499;
            return window.views[0].hud.play(1);
        }),
        false,
    );
    assert.equal(
        await PAGE.evaluate(() => {
            window.matchMs = 500;
            return window.views[0].hud.play(1);
        }),
        true,
    );
    await PAGE.waitForSelector('#b aside [aria-label="공 줘"]');
    assert.equal(await PAGE.locator('aside [aria-label="수비"]').count(), 0);
    assert.equal(await PAGE.locator('aside [aria-label="공 줘"]').count(), 2);
    await PAGE.evaluate(() => {
        for (const VIEW of window.views) {
            VIEW.off();
            VIEW.hud.destroy();
            VIEW.room.close();
        }
    });
    assert.equal(await PAGE.locator('aside [data-emote], footer button').count(), 0);
    assert.deepEqual(ERRORS, []);
    console.log(
        'Emotes: WebRTC touch and mouse drag, cancellation, expiry, duplicate, mute and cleanup passed.',
    );
} finally {
    await browser?.close();
    await new Promise((done) => SERVER.close(done));
}
