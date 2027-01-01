import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const FILES = new Map([
    ['/dist/simulation-host.js', new URL('../../../dist/simulation-host.js', import.meta.url)],
    ['/dist/simulation-host-worker.js', new URL('../../../dist/simulation-host-worker.js', import.meta.url)],
    ['/dist/deterministic.js', new URL('../../../dist/deterministic.js', import.meta.url)],
    ['/runtime.js', new URL('./packet-runtime-fixture.js', import.meta.url)],
]);
const ASSETS = new Map(await Promise.all([...FILES].map(async ([path, file]) => [path, await readFile(file)])));
const LOOPBACK = process.env.GAMEKIT_PACKET_CARRIER === 'loopback';
const SERVER = createServer((request, response) => {
    const PATH = request.url;
    if (PATH !== '/plain') {
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }
    if (ASSETS.has(PATH)) {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(ASSETS.get(PATH));
    } else {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><title>Simulation packet transport</title>');
    }
});
await new Promise((resolve, reject) => {
    SERVER.once('error', reject);
    SERVER.listen(0, '127.0.0.1', resolve);
});

let browser;
try {
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
        args: ['--no-sandbox', '--disable-gpu', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    });
    for (const [PATH, MODE] of [
        ['/isolated', 'shared'],
        ['/plain', 'transfer'],
        ['/plain', 'inline'],
    ]) {
        const PAGE = await browser.newPage();
        await PAGE.goto('http://127.0.0.1:' + SERVER.address().port + PATH);
        const RESULT = await PAGE.evaluate(
            async ({ mode, loopback }) => {
                const { bindSimulationPacketTransport: BIND_PACKET, createSimulationHost: CREATE_HOST } =
                    await import('/dist/simulation-host.js');
                const { createValueCodec: CREATE_CODEC } = await import('/dist/deterministic.js');
                const CODEC = CREATE_CODEC({ format: 'binary' });
                const WAIT = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
                async function until(test, describe = () => 'packet') {
                    const DEADLINE = performance.now() + 8000;
                    while (performance.now() < DEADLINE) {
                        if (test()) {
                            return;
                        }
                        await WAIT(5);
                    }
                    throw new Error('RTC test poll timeout: ' + describe());
                }
                async function openCarrier() {
                    if (loopback) {
                        const CHANNEL = new MessageChannel();
                        CHANNEL.port1.start();
                        CHANNEL.port2.start();
                        return {
                            local: CHANNEL.port1,
                            remote: CHANNEL.port2,
                            send(endpoint, bytes) {
                                endpoint.postMessage(bytes.slice().buffer);
                            },
                            dispose() {
                                CHANNEL.port1.close();
                                CHANNEL.port2.close();
                            },
                        };
                    }
                    const LEFT = new RTCPeerConnection({ iceServers: [] });
                    const RIGHT = new RTCPeerConnection({ iceServers: [] });
                    const LOCAL = LEFT.createDataChannel('reliable', { negotiated: true, id: 0 });
                    const REMOTE = RIGHT.createDataChannel('reliable', { negotiated: true, id: 0 });
                    try {
                        await LEFT.setLocalDescription(await LEFT.createOffer());
                        await until(
                            () => LEFT.iceGatheringState === 'complete',
                            () => 'left ICE ' + LEFT.iceGatheringState,
                        );
                        await RIGHT.setRemoteDescription(LEFT.localDescription);
                        await RIGHT.setLocalDescription(await RIGHT.createAnswer());
                        await until(
                            () => RIGHT.iceGatheringState === 'complete',
                            () => 'right ICE ' + RIGHT.iceGatheringState,
                        );
                        await LEFT.setRemoteDescription(RIGHT.localDescription);
                        await until(
                            () => LOCAL.readyState === 'open' && REMOTE.readyState === 'open',
                            () => 'data channel opening',
                        );
                        LOCAL.binaryType = REMOTE.binaryType = 'arraybuffer';
                        return {
                            local: LOCAL,
                            remote: REMOTE,
                            send(endpoint, bytes) {
                                endpoint.send(bytes);
                            },
                            dispose() {
                                LEFT.close();
                                RIGHT.close();
                            },
                        };
                    } catch (error) {
                        LEFT.close();
                        RIGHT.close();
                        throw error;
                    }
                }
                const CARRIER = await openCarrier();
                const { local: CHANNEL, remote: PEER } = CARRIER;
                let relay;
                let allowSend = false;
                const EVENTS = [];
                const REMOTE_PACKETS = [];
                const FAULTS = [];
                const RECEIPTS = [];
                let detached = false;
                PEER.onmessage = (event) => REMOTE_PACKETS.push([...new Uint8Array(event.data)]);
                const HOST = await CREATE_HOST({
                    runtimeModuleUrl: '/runtime.js',
                    mode: mode === 'inline' ? 'inline' : 'auto',
                    frameBytes: 128,
                    onEvent(event) {
                        if (event.kind === 'received') {
                            RECEIPTS.push(event.seq);
                        }
                        if (!relay?.receive(event)) {
                            EVENTS.push(event);
                        }
                    },
                });
                try {
                    let sample;
                    await until(() =>
                        HOST.readFrame((frame) => {
                            sample = CODEC.decode(frame.subarray(1, 1 + frame[0]));
                        }),
                    );
                    HOST.send({ type: 'attach', id: 'peer-a:1', credit: 4 });
                    relay = BIND_PACKET({
                        id: 'peer-a:1',
                        maxInFlightBytes: 4,
                        post: HOST.send,
                        onError: (err) => FAULTS.push(err.message),
                        transport: {
                            state: 'open',
                            send(bytes) {
                                if (!allowSend) {
                                    return false;
                                }
                                CARRIER.send(CHANNEL, bytes);
                                return true;
                            },
                            subscribe(listener) {
                                const HANDLE = (event) => listener(new Uint8Array(event.data));
                                CHANNEL.addEventListener('message', HANDLE);
                                return () => {
                                    detached = true;
                                    CHANNEL.removeEventListener('message', HANDLE);
                                };
                            },
                        },
                    });
                    await until(() => EVENTS.some((e) => e.type === 'status' && e.state === 'open'));
                    HOST.send({ type: 'send', id: 'peer-a:1', first: [1, 2, 3], second: [4, 5] });
                    await until(() => EVENTS.some((e) => e.type === 'credit'));
                    const BEFORE = REMOTE_PACKETS.length;
                    allowSend = true;
                    await until(() => REMOTE_PACKETS.length === 1);
                    HOST.send({ type: 'send', id: 'peer-a:1', first: [4, 5], second: [6, 7] });
                    await until(() => REMOTE_PACKETS.length === 3);
                    CARRIER.send(PEER, new Uint8Array([8, 9]));
                    await until(() => EVENTS.some((e) => e.type === 'received'));
                    const STALE = relay.receive({
                        type: 'gamekit-simulation-packet-v1',
                        id: 'peer-a:0',
                        kind: 'send',
                        seq: 0,
                        bytes: new Uint8Array([99]),
                    });
                    // Simulate a terminal Worker before a previously queued RTC packet arrives.
                    HOST.send({
                        type: 'gamekit-simulation-packet-v1',
                        id: 'peer-a:1',
                        kind: 'state',
                        state: 'closed',
                    });
                    await until(() => EVENTS.some((e) => e.type === 'status' && e.state === 'closed'));
                    CARRIER.send(PEER, new Uint8Array([100]));
                    await until(() => RECEIPTS.includes(2));
                    HOST.send({ type: 'close-link', id: 'peer-a:1' });
                    await until(() => detached);
                    CARRIER.send(PEER, new Uint8Array([101]));
                    return {
                        mode: HOST.mode,
                        sample,
                        before: BEFORE,
                        remote: REMOTE_PACKETS,
                        stale: STALE,
                        events: EVENTS,
                        faults: FAULTS,
                    };
                } finally {
                    relay?.close();
                    await HOST.close();
                    CARRIER.dispose();
                }
            },
            { mode: MODE, loopback: LOOPBACK },
        );
        assert.equal(RESULT.mode, MODE);
        assert.deepEqual(RESULT.sample, { tick: 1, label: '첫 조작' });
        assert.equal(RESULT.before, 0);
        assert.equal(RESULT.stale, false);
        assert.deepEqual(RESULT.remote, [
            [1, 2, 3],
            [4, 5],
            [6, 7],
        ]);
        assert.deepEqual(
            RESULT.events.filter((e) => e.type === 'credit'),
            [
                { type: 'credit', first: true, second: false, pending: 3 },
                { type: 'credit', first: true, second: true, pending: 4 },
            ],
        );
        assert.deepEqual(
            RESULT.events.filter((e) => e.type === 'received'),
            [{ type: 'received', bytes: [8, 9] }],
        );
        assert.deepEqual(RESULT.faults, []);
        console.log(
            (LOOPBACK ? 'MessageChannel loopback' : 'RTC') + ' packet path, credit/ordered drain and close: ' + MODE,
        );
        await PAGE.close();
    }
} finally {
    await browser?.close();
    SERVER.close();
}

const LOOP = await import('../../../dist/simloop.js');
const SAMPLES = new LOOP.ResponseSamples(100);
for (let n = 0; n <= 100; n++) {
    SAMPLES.record(n);
}
assert.deepEqual(SAMPLES.summary(), { count: 100, p50: 50, p95: 95, p99: 99 });
const CLOCK = new LOOP.ResponseClock(20, 20);
const TICKS = [];
for (let now = 0; now < 1000; now += 5) {
    CLOCK.advance(now, true, () => {
        TICKS.push(now);
        return { status: now === 30 ? 'stalled' : 'advanced' };
    });
}
assert.deepEqual(TICKS.slice(0, 4), [0, 30, 35, 80]);
assert.equal(TICKS.length, 22);
const AXIS = new LOOP.SampleAxis(0.01);
assert.equal(AXIS.sample(0.1), AXIS.sample(0.1001));
let busy = true;
const BUDGET = new LOOP.RenderBudget({
    fenceSync: () => 1,
    clientWaitSync: () => Number(busy),
    TIMEOUT_EXPIRED: 1,
    deleteSync() {},
});
BUDGET.submitted();
assert.equal(BUDGET.available(), false);
busy = false;
assert.equal(BUDGET.available(), true);

const HOST = await import('../../../dist/simulation-host.js');
const CHANNEL = {
    readyState: 'open',
    bufferedAmount: 0,
    send(data) {
        this.bufferedAmount += data.length;
    },
    close() {},
};
const MESSAGES = [];
const PORT = HOST.createSimulationPacketTransport({
    id: 'dual',
    post: (m) => MESSAGES.push(m),
    channel: CHANNEL,
    maxInFlightBytes: 12,
});
PORT.receive({ type: 'gamekit-simulation-packet-v1', id: 'dual', kind: 'state', state: 'open' });
assert.equal(PORT.send(new Uint8Array(6)), true);
assert.equal(CHANNEL.bufferedAmount, 0);
CHANNEL.onopen();
assert.equal(CHANNEL.bufferedAmount, 0);
PORT.receive({ type: 'gamekit-simulation-packet-v1', id: 'dual', kind: 'packet', seq: 1, bytes: new Uint8Array(2) });
CHANNEL.onmessage({ data: 'probe' });
assert.equal(PORT.bufferedAmount, 11);
CHANNEL.onmessage({ data: 'ack' });
assert.equal(PORT.direct, true);
assert.equal(PORT.send(new Uint8Array(2)), false);
assert.equal(MESSAGES.length, 2);
assert.equal(PORT.send(new Uint8Array(1)), true);
assert.equal(PORT.bufferedAmount, 12);
PORT.close();
