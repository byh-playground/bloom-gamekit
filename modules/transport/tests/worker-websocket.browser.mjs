import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { WebSocketServer } from 'ws';

const SOURCE = await readFile(new URL('../worker-websocket.js', import.meta.url), 'utf8');
const ADMISSION_SOURCE = await readFile(
    new URL('../multiplayer-availability.js', import.meta.url),
    'utf8',
);
const SOCKETS = new WebSocketServer({ noServer: true });
const SERVER = createServer((request, response) => {
    if (request.url !== '/plain') {
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }
    if (request.url === '/worker-websocket.js') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(SOURCE);
    } else if (request.url === '/multiplayer-availability.js') {
        response.setHeader('Content-Type', 'text/javascript');
        response.end(ADMISSION_SOURCE);
    } else {
        response.setHeader('Content-Type', 'text/html');
        response.end('<!doctype html><title>Worker WebSocket scenario</title>');
    }
});
SERVER.on('upgrade', (request, socket, head) => {
    if (request.url === '/denied') {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
    }
    SOCKETS.handleUpgrade(request, socket, head, (peer) => {
        const CLOSE = request.url.match(/^\/close\/(4409|4410|1013)$/);
        if (CLOSE) {
            peer.close(Number(CLOSE[1]));
            return;
        }
        peer.on('message', (data, binary) => {
            if (!binary && data.toString() === 'barrier') {
                setTimeout(() => {
                    peer.send(Uint8Array.of(252, 11));
                    peer.send('control');
                    peer.send(Uint8Array.of(253, 33));
                }, 20);
            } else if (!binary && data.toString() === 'overflow') {
                setTimeout(() => {
                    for (let value = 1; value <= 6; value++) {
                        peer.send(Uint8Array.of(252, value));
                    }
                }, 20);
            } else {
                peer.send(data, { binary });
            }
        });
    });
});
await new Promise((resolve) => SERVER.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({
        headless: true,
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
        args: ['--disable-gpu'],
    });
    const PAGE = await browser.newPage();
    const URL = `http://127.0.0.1:${SERVER.address().port}`;
    await PAGE.goto(URL);
    const REPORT = await PAGE.evaluate(async () => {
        const { createWorkerWebSocket: CREATE_WORKER_WEBSOCKET } =
            await import('/worker-websocket.js');
        const { classifyChannelClose: CLASSIFY_CHANNEL_CLOSE } =
            await import('/multiplayer-availability.js');
        function execute(command, size) {
            const SOCKET = CREATE_WORKER_WEBSOCKET('/ws', {
                mirrorKinds: [252, 253],
                slots: 3,
                slotBytes: 8,
            });
            SOCKET.binaryType = 'arraybuffer';
            const NORMAL = [];
            const POLLED = [];
            const NESTED = [];
            const START_STATE = SOCKET.readyState;
            function stamp() {
                return performance.timeOrigin + performance.now();
            }
            function accept(bytes, arrival, sequence) {
                const COPY = new Uint8Array(bytes);
                POLLED.push([sequence, COPY[1], arrival]);
                COPY[1] = 255;
                NESTED.push(SOCKET.pollEarlyFrames(accept));
            }
            let first;
            let blocked;
            let afterControl;
            let started;
            let ended;
            let openState;
            let closingState;
            return new Promise((resolve, reject) => {
                const TIMER = setTimeout(
                    () => reject(new Error('Worker WebSocket scenario timeout')),
                    7000,
                );
                SOCKET.addEventListener('open', () => {
                    openState = SOCKET.readyState;
                    if (command === 'echo') {
                        const SHARED = new Uint8Array(new SharedArrayBuffer(5));
                        SHARED.set([99, 5, 8, 13, 99]);
                        SOCKET.send('text');
                        SOCKET.send(SHARED.subarray(1, 4));
                        SHARED.fill(255);
                    } else {
                        started = stamp();
                        SOCKET.send(command);
                        while (stamp() < started + 160) {
                            // Exercise Worker receipt while canonical dispatch on this thread is unavailable.
                        }
                        ended = stamp();
                        first = SOCKET.pollEarlyFrames(accept);
                        blocked = SOCKET.pollEarlyFrames(accept);
                    }
                });
                SOCKET.addEventListener('error', () => reject(new Error('Worker socket failed')));
                SOCKET.addEventListener('message', (event) => {
                    const VALUE =
                        typeof event.data === 'string'
                            ? event.data
                            : [...new Uint8Array(event.data)];
                    NORMAL.push([event.workerSequence, VALUE, event.workerArrivalEpochMs]);
                    if (event.data === 'control') {
                        queueMicrotask(() => {
                            afterControl = SOCKET.pollEarlyFrames(accept);
                        });
                    }
                    if (NORMAL.length === size) {
                        SOCKET.close(1000, 'done');
                        closingState = SOCKET.readyState;
                    }
                });
                SOCKET.addEventListener('close', ({ code, reason }) => {
                    clearTimeout(TIMER);
                    resolve({
                        normal: NORMAL,
                        polled: POLLED,
                        nested: NESTED,
                        first,
                        blocked,
                        afterControl,
                        started,
                        ended,
                        states: [START_STATE, openState, closingState, SOCKET.readyState],
                        closeInfo: [code, reason],
                    });
                });
            });
        }

        const ECHO = await execute('echo', 2);
        const BARRIER = await execute('barrier', 3);
        const OVERFLOW = await execute('overflow', 6);
        const DENIED = await new Promise((resolve, reject) => {
            const SOCKET = CREATE_WORKER_WEBSOCKET('/denied');
            const EVENTS = [];
            const TIMER = setTimeout(
                () => reject(new Error('Worker error scenario timeout')),
                7000,
            );
            SOCKET.addEventListener('error', () => EVENTS.push('error'));
            SOCKET.addEventListener('close', ({ code }) => {
                clearTimeout(TIMER);
                EVENTS.push('close');
                resolve({
                    events: EVENTS,
                    code,
                    state: SOCKET.readyState,
                    outcome: CLASSIFY_CHANNEL_CLOSE(code),
                });
            });
        });
        const ADMISSION = await Promise.all(
            [4409, 4410, 1013].map(
                (status) =>
                    new Promise((resolve, reject) => {
                        const SOCKET = CREATE_WORKER_WEBSOCKET('/close/' + status);
                        const TIMER = setTimeout(
                            () => reject(new Error('Channel close scenario timeout')),
                            7000,
                        );
                        SOCKET.addEventListener('close', ({ code }) => {
                            clearTimeout(TIMER);
                            resolve([code, CLASSIFY_CHANNEL_CLOSE(code)]);
                        });
                    }),
            ),
        );
        const NATIVE_WORKER = globalThis.Worker;
        let blocked;
        try {
            globalThis.Worker = class PolicyDenied {
                constructor() {
                    throw new DOMException('Policy denied Worker construction', 'SecurityError');
                }
            };
            blocked = CREATE_WORKER_WEBSOCKET('/ws', { mirrorKinds: [252] }) === null;
        } finally {
            globalThis.Worker = NATIVE_WORKER;
        }
        return {
            echo: ECHO,
            barrier: BARRIER,
            overflow: OVERFLOW,
            denied: DENIED,
            admission: ADMISSION,
            isolated: crossOriginIsolated,
            blocked,
        };
    });
    const {
        echo: ECHO,
        barrier: BARRIER,
        overflow: OVERFLOW,
        denied: DENIED,
        admission: ADMISSION,
        isolated: ISOLATED,
        blocked: BLOCKED,
    } = REPORT;
    const DROP_TIMES = (messages) => messages.map(([sequence, value]) => [sequence, value]);
    assert(ISOLATED && BLOCKED);
    assert.deepEqual(ECHO.states, [0, 1, 2, 3]);
    assert.deepEqual(ECHO.closeInfo, [1000, 'done']);
    assert.deepEqual(DROP_TIMES(ECHO.normal), [
        [1, 'text'],
        [2, [5, 8, 13]],
    ]);
    assert.deepEqual(DROP_TIMES(BARRIER.normal), [
        [1, [252, 11]],
        [2, 'control'],
        [3, [253, 33]],
    ]);
    assert.deepEqual([BARRIER.first, BARRIER.blocked, BARRIER.afterControl], [1, 0, 1]);
    assert.deepEqual(
        BARRIER.polled,
        [BARRIER.normal[0], BARRIER.normal[2]].map(([seq, data, at]) => [seq, data[1], at]),
    );
    assert.deepEqual(BARRIER.nested, [0, 0]);
    assert(BARRIER.started < BARRIER.polled[0][2] && BARRIER.polled[0][2] < BARRIER.ended);
    assert.deepEqual(
        DROP_TIMES(OVERFLOW.normal),
        Array.from({ length: 6 }, (_, index) => [index + 1, [252, index + 1]]),
    );
    assert.deepEqual([OVERFLOW.first, OVERFLOW.blocked], [3, 0]);
    assert.deepEqual(DROP_TIMES(OVERFLOW.polled), [
        [1, 1],
        [2, 2],
        [3, 3],
    ]);
    assert.deepEqual(DENIED, {
        events: ['error', 'close'],
        code: 1006,
        state: 3,
        outcome: 'connection-lost',
    });
    assert.deepEqual(ADMISSION, [
        [4409, 'version-mismatch'],
        [4410, 'invalid-session'],
        [1013, 'retry-later'],
    ]);

    await PAGE.goto(`${URL}/plain`);
    assert(
        await PAGE.evaluate(async () => {
            const { createWorkerWebSocket: CREATE_WORKER_WEBSOCKET } =
                await import('/worker-websocket.js');
            return (
                !crossOriginIsolated &&
                CREATE_WORKER_WEBSOCKET('/ws', { mirrorKinds: [252] }) === null
            );
        }),
    );
    console.log(
        'Worker WebSocket: independent receipt during main stall; ordered mirroring, overflow, echo, native fallback, channel closes PASS',
    );
} finally {
    await browser?.close();
    for (const PEER of SOCKETS.clients) {
        PEER.terminate();
    }
    SOCKETS.close();
    await new Promise((resolve) => SERVER.close(resolve));
}
