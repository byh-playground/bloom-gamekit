import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright';
const ROOT = process.cwd();
const SERVER = createServer(async (request, response) => {
    const PATH = new URL(request.url, 'http://localhost').pathname;
    const FILE = resolve(ROOT, '.' + PATH);
    if (PATH === '/') {
        return response.end('<!doctype html>');
    }
    if (!FILE.startsWith(ROOT + sep) || !FILE.endsWith('.js')) {
        return response.writeHead(404).end();
    }
    try {
        response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(await readFile(FILE));
    } catch {
        response.end();
    }
});
await new Promise((done) => SERVER.listen(0, '127.0.0.1', done));
let browser;
try {
    browser = await chromium.launch({
        args: ['--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    });
    const P = await browser.newPage();
    await P.goto('http://127.0.0.1:' + SERVER.address().port);
    const REPORT = await P.evaluate(async () => {
        const { RegionRtcWitnessLink: WITNESS_LINK } = await import('/modules/region-sync/rtc-witness-link.js');
        const { WebRTCTransport: RTC_TRANSPORT } = await import('/modules/transport/webrtc.js');
        function gathering(pc) {
            if (pc.iceGatheringState === 'complete') {
                return Promise.resolve();
            }
            return new Promise((done) =>
                pc.addEventListener('icegatheringstatechange', () => {
                    if (pc.iceGatheringState === 'complete') {
                        done();
                    }
                }),
            );
        }
        function opened(channel) {
            if (channel.readyState === 'open') {
                return Promise.resolve();
            }
            return new Promise((done) => channel.addEventListener('open', done, { once: true }));
        }
        async function connect(id) {
            const LEFT = new RTCPeerConnection({ iceServers: [] });
            const RIGHT = new RTCPeerConnection({ iceServers: [] });
            const MAIN = LEFT.createDataChannel('control', { ordered: true });
            const RECEIVED = new Promise((done) => (RIGHT.ondatachannel = (e) => done(e.channel)));
            await LEFT.setLocalDescription(await LEFT.createOffer());
            await gathering(LEFT);
            await RIGHT.setRemoteDescription(LEFT.localDescription);
            await RIGHT.setLocalDescription(await RIGHT.createAnswer());
            await gathering(RIGHT);
            await LEFT.setRemoteDescription(RIGHT.localDescription);
            const OTHER = await Promise.race([
                RECEIVED.then(async (other) => {
                    await Promise.all([opened(MAIN), opened(other)]);
                    return other;
                }),
                new Promise((done) => setTimeout(() => done(null), 4000)),
            ]);
            const CANDIDATES = [LEFT.localDescription, RIGHT.localDescription].map(
                ({ sdp }) => (sdp.match(/^a=candidate:/gm) ?? []).length,
            );
            if (!OTHER) {
                LEFT.close();
                RIGHT.close();
                return { id, candidates: CANDIDATES, connected: false };
            }
            return {
                id,
                candidates: CANDIDATES,
                connected: true,
                up: new RTC_TRANSPORT({ controlChannel: MAIN }),
                down: new RTC_TRANSPORT({ controlChannel: OTHER }),
                close() {
                    LEFT.close();
                    RIGHT.close();
                },
            };
        }
        const IDS = ['warm', 'guest', 'lagging', 'idle'];
        const LINKS = await Promise.all(IDS.map(connect));
        const REPORT = { peers: LINKS.map(({ id, candidates, connected }) => ({ id, candidates, connected })) };
        if (!LINKS.every(({ connected }) => connected)) {
            LINKS.forEach((link) => link.close?.());
            return REPORT;
        }
        const BASE = { roomId: 'room', epoch: 1, hostId: 'host', members: ['host', ...IDS], nextTick: 1 };
        const KEPT = new Map();
        const ERRORS = [];
        const HOST = new WITNESS_LINK({
            ...BASE,
            localId: 'host',
            send: (id, bytes) => LINKS.find((link) => link.id === id).up.send(bytes),
            retain: () => false,
        });
        const WITNESSES = LINKS.map(({ id, up, down }) => {
            const END = new WITNESS_LINK({
                ...BASE,
                localId: id,
                send: (_id, bytes) => down.send(bytes),
                retain(record) {
                    if (id !== 'warm' && id !== 'guest') {
                        return false;
                    }
                    KEPT.set(id, [...record.bytes]);
                    return true;
                },
            });
            up.subscribe((bytes) => HOST.receive(id, bytes).catch((error) => ERRORS.push(error.message)));
            down.subscribe((bytes) => END.receive('host', bytes).catch((error) => ERRORS.push(error.message)));
            return END;
        });
        const START = performance.now();
        await HOST.prepare({ fromTick: 1, toTick: 2, bytes: Uint8Array.of(7, 8, 9) });
        for (let i = 0; i < 60; i++) {
            const RECEIPT = HOST.take();
            if (RECEIPT) {
                REPORT.holders = RECEIPT.holders.toSorted();
                REPORT.rttBoundMs = Math.round(performance.now() - START);
                break;
            }
            await new Promise((done) => setTimeout(done, 5));
        }
        HOST.freeze();
        WITNESSES[0].freeze();
        LINKS.forEach((link) => link.close());
        KEPT.delete('warm');
        REPORT.preserved = KEPT.get('guest');
        REPORT.errors = ERRORS;
        return REPORT;
    });
    console.log(JSON.stringify(REPORT));
    assert.deepEqual(REPORT.holders, ['guest', 'host', 'warm']);
    assert.deepEqual(REPORT.errors, []);
    assert.deepEqual(REPORT.preserved, [7, 8, 9]);
} finally {
    await browser?.close();
    SERVER.close();
}
