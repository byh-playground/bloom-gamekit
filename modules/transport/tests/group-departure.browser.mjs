import assert from 'node:assert/strict';
import { launchBrowser, serveRepository } from '../../rollback/scripts/browser-helpers.mjs';

const SERVER = await serveRepository({ indexPath: '/modules/transport/tests/group-browser.html' });
let browser;
try {
    browser = await launchBrowser();
    const PAGE = await browser.newPage();
    await PAGE.goto('http://127.0.0.1:' + SERVER.address().port);
    for (const DEPARTING of ['host', 'join']) {
        const RECEIVED = await PAGE.evaluate(async (role) => {
            const {
                createLocalSignaler: LOCAL,
                createNostrGroupRoom: OPEN,
                groupInvite: INVITE,
            } = await import('/dist/transport.js');
            const NAMESPACE = crypto.randomUUID();
            const OPTIONS = {
                namespace: NAMESPACE,
                topology: 'mesh',

                rtcConfig: { iceServers: [] },
                signalerFactory: LOCAL,
                timeoutMs: 15000,
            };
            const HOST = INVITE({ capacity: 4, playerCount: 3 });
            const GUEST = INVITE({ capacity: 4, room: HOST.room });
            const ROOMS = await Promise.all([HOST, GUEST, GUEST].map((member) => OPEN({ ...OPTIONS, ...member })));
            const REMOVE = [];
            try {
                const OUT = ROOMS[role === 'host' ? 0 : 1];
                const [A, B] = ROOMS.filter((room) => room !== OUT);
                const AB = A.transports.get(B.localPlayerId);
                const BA = B.transports.get(A.localPlayerId);
                const DEADLINE = new Promise((_, reject) => {
                    const TIMER = setTimeout(() => reject(Error('Mesh departure or delivery timed out')), 6000);
                    REMOVE.push(() => clearTimeout(TIMER));
                });
                // Wait for both data channels to the departing seat to fail before
                // sending. In-flight messages from before departure do not count.
                const LOST = [A, B].map(
                    (room) =>
                        new Promise((resolve) => {
                            const LINK = room.transports.get(OUT.localPlayerId);
                            REMOVE.push(
                                LINK.subscribeStatus((state) => {
                                    if (state === 'closed' || state === 'failed') {
                                        resolve();
                                    }
                                }),
                            );
                        }),
                );
                OUT.close();
                await Promise.race([Promise.all(LOST), DEADLINE]);
                if (A.closed || B.closed || AB.state !== 'open' || BA.state !== 'open') {
                    throw Error('Departing ' + role + ' closed a surviving mesh link');
                }
                const INBOX = [AB, BA].map(
                    (link) =>
                        new Promise((resolve) => {
                            REMOVE.push(link.subscribe((bytes) => resolve([...bytes])));
                        }),
                );
                if (!AB.send(Uint8Array.of(1, 2)) || !BA.send(Uint8Array.of(3, 4))) {
                    throw Error('Surviving mesh refused a packet');
                }
                return await Promise.race([Promise.all(INBOX), DEADLINE]);
            } finally {
                REMOVE.forEach((unsubscribe) => unsubscribe());
                ROOMS.forEach((room) => room.close());
            }
        }, DEPARTING);
        assert.deepEqual(RECEIVED, [
            [3, 4],
            [1, 2],
        ]);
        console.log('Three-player WebRTC mesh: both survivors exchanged packets after ' + DEPARTING + ' left.');
    }
} finally {
    await browser?.close();
    SERVER.close();
}
