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
                <style>section { padding-top: 170px } aside { display: inline-block; width:72px; height:72px }</style>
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
        window.views = ROOMS.map((room) => {
            const ROOT = document.getElementById(room.localPlayerId);
            const HUD = EMOTES.mountEmotes({
                controls: ROOT.querySelector('footer'),
                anchorFor: (id) => ROOT.querySelectorAll('aside')[id === 'a' ? 0 : 1],
                localId: room.localPlayerId,
                players: ['a', 'b'],
                send: (packet) => room.app.send(packet),
                cooldownMs: 300,
                durationMs: 1000,
            });
            const INBOX = [];
            const OFF = room.app.subscribe((bytes) => {
                INBOX.push(bytes);
                HUD.receive(room.remotePlayerId, bytes);
            });
            return { room, hud: HUD, inbox: INBOX, off: OFF };
        });
    });
    async function react(player, id) {
        await PAGE.tap(`#${player} [data-emotes="toggle"]`);
        await PAGE.tap(`#${player} footer [data-emote="${id}"]`);
    }
    await react('a', 1);
    await PAGE.waitForSelector('#b aside:first-child [data-emote="1"]');
    assert.equal(await PAGE.locator('#a aside:first-child [data-emote="1"]').count(), 1);
    assert.equal(await PAGE.evaluate(() => window.views[0].hud.play(2)), false);
    await PAGE.locator('aside [data-emote]').first().waitFor({ state: 'detached' });

    // 표시가 끝난 뒤 같은 패킷을 다시 받아도 떠오르지 않는다.
    await PAGE.evaluate(() => window.views[0].room.app.send(window.views[1].inbox[0]));
    await PAGE.waitForFunction(() => window.views[1].inbox.length === 2);
    assert.equal(await PAGE.locator('aside [data-emote]').count(), 0);

    await PAGE.tap('#b [data-emotes="mute"]');
    await react('a', 2);
    await PAGE.waitForFunction(() => window.views[1].inbox.length === 3);
    assert.equal(await PAGE.locator('#b aside [data-emote]').count(), 0);
    await PAGE.tap('#b [data-emotes="mute"]');
    await react('b', 3);
    await PAGE.waitForSelector('#a aside:nth-child(2) [data-emote="3"]');
    await PAGE.evaluate(() => {
        for (const VIEW of window.views) {
            VIEW.off();
            VIEW.hud.destroy();
            VIEW.room.close();
        }
    });
    assert.equal(await PAGE.locator('aside [data-emote], footer button').count(), 0);
    assert.deepEqual(ERRORS, []);
    console.log('Emotes: WebRTC touch exchange, expiry, duplicate, mute and cleanup passed.');
} finally {
    await browser?.close();
    await new Promise((done) => SERVER.close(done));
}
