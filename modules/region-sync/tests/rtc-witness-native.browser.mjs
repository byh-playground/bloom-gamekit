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
        const LEFT = new RTCPeerConnection({ iceServers: [] });
        const RIGHT = new RTCPeerConnection({ iceServers: [] });
        const MAIN = LEFT.createDataChannel('control', { ordered: true });
        const RECEIVED = new Promise((done) => (RIGHT.ondatachannel = (e) => done(e.channel)));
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
        await LEFT.setLocalDescription(await LEFT.createOffer());
        await gathering(LEFT);
        await RIGHT.setRemoteDescription(LEFT.localDescription);
        await RIGHT.setLocalDescription(await RIGHT.createAnswer());
        await gathering(RIGHT);
        await LEFT.setRemoteDescription(RIGHT.localDescription);
        function opened(channel) {
            if (channel.readyState === 'open') {
                return Promise.resolve();
            }
            return new Promise((done) => channel.addEventListener('open', done, { once: true }));
        }
        const MAYBE_OTHER = await Promise.race([
            RECEIVED.then(async (other) => {
                await Promise.all([opened(MAIN), opened(other)]);
                return other;
            }),
            new Promise((done) => setTimeout(() => done(null), 4000)),
        ]);
        const REPORT = {
            left: LEFT.connectionState,
            right: RIGHT.connectionState,
            candidates: [LEFT.localDescription.sdp, RIGHT.localDescription.sdp].map(
                (s) => (s.match(/^a=candidate:/gm) ?? []).length,
            ),
        };
        if (!MAYBE_OTHER) {
            LEFT.close();
            RIGHT.close();
            return REPORT;
        }
        let preserved;
        const H = new RTC_TRANSPORT({ controlChannel: MAIN });
        const W = new RTC_TRANSPORT({ controlChannel: MAYBE_OTHER });
        const BASE = { roomId: 'room', epoch: 1, hostId: 'host', members: ['host', 'watch'], nextTick: 1 };
        const HOST = new WITNESS_LINK({
            ...BASE,
            localId: 'host',
            send: (_, b) => H.send(b),
            retain: () => false,
        });
        const WITNESS = new WITNESS_LINK({
            ...BASE,
            localId: 'watch',
            send: (_, b) => W.send(b),
            retain: (r) => {
                preserved = [...r.bytes];
                return true;
            },
        });
        H.subscribe((data) => void HOST.receive('watch', data));
        W.subscribe((data) => void WITNESS.receive('host', data));
        await HOST.prepare({ fromTick: 1, toTick: 2, bytes: Uint8Array.of(7, 8, 9) });
        for (let i = 0; i < 25; i++) {
            const V = HOST.take();
            if (V) {
                REPORT.holders = V.holders;
                break;
            }
            await new Promise((done) => setTimeout(done, 20));
        }
        REPORT.preserved = preserved;
        LEFT.close();
        RIGHT.close();
        return REPORT;
    });
    console.log(JSON.stringify(REPORT));
    assert.deepEqual(REPORT.holders, ['host', 'watch']);
    assert.deepEqual(REPORT.preserved, [7, 8, 9]);
} finally {
    await browser?.close();
    SERVER.close();
}
