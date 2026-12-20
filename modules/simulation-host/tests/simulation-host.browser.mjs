import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

const FILES = new Map([
    ['/dist/simulation-host.js', new URL('../../../dist/simulation-host.js', import.meta.url)],
    [
        '/dist/simulation-host-worker.js',
        new URL('../../../dist/simulation-host-worker.js', import.meta.url),
    ],
    ['/fixtures/runtime-fixture.js', new URL('./runtime-fixture.js', import.meta.url)],
    ['/fixtures/worker-fixture.js', new URL('./worker-fixture.js', import.meta.url)],
]);
const ASSETS = new Map(
    await Promise.all([...FILES].map(async ([path, file]) => [path, await readFile(file)])),
);
const SERVER = createServer((request, response) => {
    const { pathname: PATHNAME } = new URL(request.url, 'http://127.0.0.1');
    response.setHeader('Cache-Control', 'no-store');
    if (PATHNAME !== '/plain') {
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }
    if (ASSETS.has(PATHNAME)) {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(ASSETS.get(PATHNAME));
        return;
    }
    if (PATHNAME === '/plain' || PATHNAME === '/isolated') {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><title>Simulation host scenario</title>');
        return;
    }
    response.writeHead(404).end();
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
        args: ['--disable-gpu'],
    });
    const BASE = 'http://127.0.0.1:' + SERVER.address().port;
    const PAGE = await browser.newPage();

    async function play(path, setup = 'normal') {
        await PAGE.goto(BASE + path);
        return PAGE.evaluate(async (kind) => {
            const { createSimulationHost: CREATE_HOST } = await import('/dist/simulation-host.js');
            const SLEEP = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
            async function until(test) {
                const DEADLINE = performance.now() + 5500;
                do {
                    const RESULT = test();
                    if (RESULT) {
                        return RESULT;
                    }
                    await SLEEP(5);
                } while (performance.now() < DEADLINE);
                throw new Error('Simulation host fixture timed out');
            }
            function bytes(value) {
                return value instanceof Uint8Array ? value : new Uint8Array(value);
            }

            const STARTUP_FAILURE = kind === 'startup-timeout' || kind === 'version-mismatch';
            let workerStarts = 0;
            let workerPrepares = 0;
            if (kind === 'no-transfer') {
                const NATIVE_POST = MessagePort.prototype.postMessage;
                MessagePort.prototype.postMessage = function (message) {
                    return NATIVE_POST.call(this, message);
                };
            }
            if (kind === 'no-worker') {
                Object.defineProperty(globalThis, 'Worker', {
                    value: undefined,
                    configurable: true,
                });
            } else if (STARTUP_FAILURE || kind === 'no-transfer') {
                const NATIVE_WORKER = globalThis.Worker;
                Object.defineProperty(globalThis, 'Worker', {
                    configurable: true,
                    value: class extends NATIVE_WORKER {
                        postMessage(message, ...rest) {
                            if (message.kind === 'start') {
                                workerStarts++;
                            } else if (message.kind === 'prepare') {
                                workerPrepares++;
                            }
                            return kind === 'no-transfer'
                                ? super.postMessage(message)
                                : super.postMessage(message, ...rest);
                        }
                    },
                });
            }
            const EVENTS = [];
            const ERRORS = [];
            const HOST = await CREATE_HOST({
                ...(STARTUP_FAILURE || kind === 'delayed-worker'
                    ? {
                          workerUrl:
                              '/fixtures/worker-fixture.js?' +
                              (kind === 'version-mismatch' ? 'legacy=1' : 'delayed=1'),
                      }
                    : {}),
                runtimeModuleUrl: '/fixtures/runtime-fixture.js',
                frameBytes: 16,
                onEvent: (event) => EVENTS.push(event),
                onError: (error) => ERRORS.push(String(error)),
                init: { seed: 42 },
                ...(kind === 'startup-timeout' && { startupTimeoutMs: 100 }),
            });
            let frame;
            const BUFFER_KINDS = new Set();
            const READ = () =>
                HOST.readFrame((storage) => {
                    const VIEW = bytes(storage);
                    BUFFER_KINDS.add(
                        typeof SharedArrayBuffer === 'function' &&
                            VIEW.buffer instanceof SharedArrayBuffer
                            ? 'shared'
                            : 'transfer',
                    );
                    const DATA = new DataView(VIEW.buffer, VIEW.byteOffset, VIEW.byteLength);
                    frame = [
                        DATA.getUint32(0),
                        DATA.getUint32(4),
                        DATA.getUint32(8),
                        DATA.getUint32(12),
                    ];
                    if (
                        VIEW.byteLength !== 16 ||
                        (frame[0] ^ frame[1]) >>> 0 !== frame[2] ||
                        frame[3] !== 0xabcdefff
                    ) {
                        throw new Error('Frame torn or wrong capacity');
                    }
                });
            try {
                await until(() => EVENTS.find((event) => event.type === 'started'));
                if (STARTUP_FAILURE) {
                    return {
                        mode: HOST.mode,
                        events: EVENTS,
                        workerStarts,
                        workerPrepares,
                        inlineLoads: globalThis.inlineFixtureImports ?? 0,
                    };
                }
                for (let sequence = 0; sequence < 5; sequence += 1) {
                    HOST.send({ type: 'step', sequence, input: [3, 1, 4, 1, 5][sequence] });
                    await until(() =>
                        EVENTS.some(
                            (event) => event.type === 'applied' && event.sequence === sequence,
                        ),
                    );
                    await until(() => {
                        READ();
                        return frame?.[0] === sequence + 1;
                    });
                }
                const FIRST_FRAME = frame;
                // No reads while the publisher advances rapidly: reliable events still
                // drain; the bounded render mailbox may discard intermediate poses.
                HOST.send({ type: 'burst', count: 160 });
                await until(() => EVENTS.some((event) => event.type === 'drained'));
                READ();
                HOST.send({ type: 'step', sequence: 5, input: 19 });
                await until(() =>
                    EVENTS.some((event) => event.type === 'applied' && event.sequence === 5),
                );
                const LAST_FRAME = await until(() => {
                    READ();
                    return frame?.[0] === 166 ? frame : null;
                });
                return {
                    mode: HOST.mode,
                    isolated: crossOriginIsolated,
                    events: EVENTS,
                    errors: ERRORS,
                    first: FIRST_FRAME,
                    last: LAST_FRAME,
                    bufferKinds: [...BUFFER_KINDS],
                    workerStarts,
                    inlineLoads: globalThis.inlineFixtureImports ?? 0,
                };
            } finally {
                await HOST.close();
            }
        }, setup);
    }

    const SHARED = await play('/isolated');
    const TRANSFER = await play('/plain');
    const DELAYED = await play('/isolated', 'delayed-worker');
    assert.equal(DELAYED.mode, 'shared');
    const INLINE = await play('/plain', 'no-worker');
    const TIMEOUT = await play('/isolated', 'startup-timeout');
    const OLD_WORKER = await play('/isolated', 'version-mismatch');
    const NO_TRANSFER = await play('/plain', 'no-transfer');
    assert.equal(NO_TRANSFER.mode, 'inline');
    assert.equal(NO_TRANSFER.workerStarts, 0);
    assert.equal(SHARED.isolated, true);
    assert.equal(TRANSFER.isolated, false);
    assert.deepEqual([SHARED.mode, TRANSFER.mode, INLINE.mode], ['shared', 'transfer', 'inline']);
    for (const FALLBACK of [TIMEOUT, OLD_WORKER]) {
        assert.deepEqual(FALLBACK, {
            mode: 'inline',
            events: [{ type: 'started', threaded: false, seed: 42 }],
            workerStarts: 0,
            workerPrepares: 0,
            inlineLoads: 1,
        });
    }
    let expected = 42;
    const DIGEST = (input) => {
        expected = (Math.imul(expected ^ input, 1664525) + 1013904223) >>> 0;
        return expected;
    };
    const FIRST = [3, 1, 4, 1, 5].map(DIGEST).at(-1);
    for (let i = 0; i < 160; i += 1) {
        DIGEST(i);
    }
    const LAST = DIGEST(19);
    const ORDER = [
        ...Array.from({ length: 5 }, (_, sequence) => ['applied', sequence, sequence + 1]),
        ...Array.from({ length: 160 }, (_, sequence) => ['burst', sequence, sequence + 6]),
        ['drained', undefined, 165],
        ['applied', 5, 166],
    ];
    for (const RESULT of [SHARED, TRANSFER, INLINE, NO_TRANSFER, DELAYED]) {
        const {
            mode: MODE,
            events: EVENTS,
            errors: ERRORS,
            first: FIRST_FRAME,
            last: LAST_FRAME,
            bufferKinds: BUFFER_KINDS,
        } = RESULT;
        assert.equal(RESULT.inlineLoads, MODE === 'inline' ? 1 : 0);
        assert.deepEqual(BUFFER_KINDS, [MODE === 'shared' ? 'shared' : 'transfer']);
        // Within one burst the writer cannot process a recycle message, so a finite transfer pool must exhaust.
        const PUBLISHED = EVENTS.find(({ type }) => type === 'drained').published;
        if (MODE !== 'shared') {
            assert.ok(PUBLISHED > 0 && PUBLISHED < 160);
        } else {
            assert.equal(PUBLISHED, 160);
        }
        assert.deepEqual(ERRORS, []);
        assert.deepEqual(EVENTS[0], { type: 'started', threaded: MODE !== 'inline', seed: 42 });
        assert.deepEqual(
            EVENTS.slice(1).map(({ type, sequence, tick }) => [type, sequence, tick]),
            ORDER,
        );
        assert.deepEqual(FIRST_FRAME, [5, FIRST, (5 ^ FIRST) >>> 0, 0xabcdefff]);
        assert.deepEqual(LAST_FRAME, [166, LAST, (166 ^ LAST) >>> 0, 0xabcdefff]);
    }

    await PAGE.goto(BASE + '/isolated');
    const FAILURE = await PAGE.evaluate(async () => {
        const { createSimulationHost: CREATE_HOST } = await import('/dist/simulation-host.js');
        const EVENTS = [];
        const ERRORS = [];
        let host;
        try {
            host = await CREATE_HOST({
                workerUrl: '/fixtures/worker-fixture.js',
                frameBytes: 16,
                runtimeModuleUrl: '/fixtures/runtime-fixture.js',
                onEvent: (event) => EVENTS.push(event),
                onError: (error) => ERRORS.push(String(error)),
                init: { seed: 42, failOnStart: true },
            });
        } catch (error) {
            ERRORS.push({ name: error.name, stack: error.stack });
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        await host?.close();
        return {
            inlineStarts: globalThis.inlineFixtureStarts ?? 0,
            errors: ERRORS,
            events: EVENTS,
        };
    });
    assert.equal(FAILURE.inlineStarts, 0);
    assert.deepEqual(FAILURE.events, [{ type: 'started', threaded: true, seed: 42 }]);
    assert.equal(FAILURE.errors[0].name, 'RangeError');
    assert.match(FAILURE.errors[0].stack, /runtime-fixture\.js/);

    await PAGE.goto(BASE + '/plain');
    const CRASH = await PAGE.evaluate(async () => {
        const { createSimulationHost: CREATE_HOST } = await import('/dist/simulation-host.js');
        const ERRORS = [];
        const HOST = await CREATE_HOST({
            workerUrl: '/fixtures/worker-fixture.js',
            frameBytes: 16,
            runtimeModuleUrl: '/fixtures/runtime-fixture.js',
            onError: (error) => ERRORS.push(String(error)),
            init: { seed: 42 },
        });
        try {
            HOST.send({ type: 'crash' });
            const DEADLINE = performance.now() + 5000;
            while (!ERRORS.length && performance.now() < DEADLINE) {
                await new Promise((resolve) => setTimeout(resolve, 10));
            }
            return {
                mode: HOST.mode,
                inlineStarts: globalThis.inlineFixtureStarts ?? 0,
                errors: ERRORS,
            };
        } finally {
            await HOST.close();
        }
    });
    assert.equal(CRASH.mode, 'transfer');
    assert.equal(CRASH.inlineStarts, 0);
    assert.ok(CRASH.errors.length > 0, 'Worker failure after activation must be observable');

    const INLINE_EDGE = await PAGE.evaluate(async () => {
        const { createSimulationHost: CREATE_HOST } = await import('/dist/simulation-host.js');
        const ERRORS = [];
        try {
            await CREATE_HOST({
                mode: 'inline',
                frameBytes: 16,
                startupTimeoutMs: 20,
                runtimeModuleUrl: '/fixtures/runtime-fixture.js?slow',
            });
        } catch (error) {
            ERRORS.push(error.message);
        }
        const HOST = await CREATE_HOST({
            mode: 'inline',
            frameBytes: 16,
            runtimeModuleUrl: '/fixtures/runtime-fixture.js',
            init: { seed: 42, failOnClose: true },
            onError: (error) => ERRORS.push(error.message),
        });
        await HOST.close();
        await new Promise((resolve) => setTimeout(resolve, 220));
        return {
            started: globalThis.inlineFixtureStarts,
            errors: ERRORS,
            acceptsAfterClose: HOST.send({ type: 'input' }),
        };
    });
    assert.deepEqual(INLINE_EDGE, {
        started: 1,
        errors: ['Simulation startup timed out', 'fixture cleanup error'],
        acceptsAfterClose: false,
    });
    for (const MODE of ['shared', 'transfer', 'inline']) {
        await PAGE.goto(BASE + (MODE === 'shared' ? '/isolated' : '/plain'));
        const RESULT = await PAGE.evaluate(async (mode) => {
            const { createSimulationHost: CREATE_HOST } = await import('/dist/simulation-host.js');
            const SIGNAL = mode === 'shared' ? new Int32Array(new SharedArrayBuffer(4)) : null;
            const TRACE = [];
            let scene = 'old';
            let host;
            let duringNotice = false;
            function read() {
                return host.readFrame((view) => {
                    const TICK = new DataView(
                        view.buffer,
                        view.byteOffset,
                        view.byteLength,
                    ).getUint32(0);
                    TRACE.push(['frame', TICK, scene]);
                });
            }
            function waitOnWorker(value) {
                const DEADLINE = performance.now() + 900;
                while (Atomics.load(SIGNAL, 0) !== value && performance.now() < DEADLINE) {
                    // Deliberately hold window event delivery while the real Worker publishes into SAB.
                }
                if (Atomics.load(SIGNAL, 0) !== value) {
                    throw new Error('Expected a worker publication');
                }
            }
            async function waitFor(test) {
                const DEADLINE = performance.now() + 5000;
                while (!test() && performance.now() < DEADLINE) {
                    await new Promise((resolve) => setTimeout(resolve, 5));
                }
                if (!test()) {
                    throw new Error('Expected the control event and frame');
                }
            }
            host = await CREATE_HOST({
                mode,
                frameBytes: 16,
                runtimeModuleUrl: '/fixtures/runtime-fixture.js',
                init: { seed: 42, signal: SIGNAL?.buffer },
                onEvent(event) {
                    if (event.type === 'ordinary') {
                        TRACE.push(['ordinary']);
                    } else if (event.type === 'boundary') {
                        TRACE.push(['event', event.scene]);
                        scene = event.scene;
                        duringNotice = read() || duringNotice;
                    }
                },
            });
            try {
                let ordinaryWasReadable = null;
                let aheadWasReadable = null;
                if (SIGNAL) {
                    host.send({ type: 'ordinary-frame' });
                    waitOnWorker(1);
                    ordinaryWasReadable = read();
                    await waitFor(() => TRACE.some(([type]) => type === 'ordinary'));
                }
                host.send({ type: 'boundary-batch', count: SIGNAL ? 20 : 1 });
                if (SIGNAL) {
                    waitOnWorker(2);
                    aheadWasReadable = read();
                }
                const FINAL_TICK = SIGNAL ? 22 : 2;
                await waitFor(() => {
                    read();
                    return TRACE.some(([type, tick]) => type === 'frame' && tick === FINAL_TICK);
                });
                return { ordinaryWasReadable, aheadWasReadable, duringNotice, trace: TRACE };
            } finally {
                await host.close();
            }
        }, MODE);
        assert.equal(RESULT.duringNotice, false);
        if (MODE === 'shared') {
            assert.equal(RESULT.ordinaryWasReadable, true);
            assert.equal(RESULT.aheadWasReadable, false);
            assert.deepEqual(RESULT.trace, [
                ['frame', 1, 'old'],
                ['ordinary'],
                ['event', 'middle'],
                ['event', 'new'],
                ['frame', 22, 'new'],
            ]);
        } else {
            assert.deepEqual(
                RESULT.trace.filter(([type]) => type === 'event'),
                [
                    ['event', 'middle'],
                    ['event', 'new'],
                ],
            );
            assert.deepEqual(RESULT.trace.at(-1), ['frame', 2, 'new']);
            assert.ok(
                RESULT.trace.every(
                    ([type, tick, scene]) => type !== 'frame' || tick !== 1 || scene === 'middle',
                ),
            );
        }
    }
    console.log(
        'Simulation host browser: SAB / transfer / inline parity, bounded burst, cold fallback and live authority isolation PASS',
    );
} finally {
    await browser?.close();
    await new Promise((resolve) => SERVER.close(resolve));
}
