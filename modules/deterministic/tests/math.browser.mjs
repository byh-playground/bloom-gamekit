import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, firefox } from 'playwright';
import * as sdk from '../../../dist/deterministic.js';
import * as motion from '../../../dist/motion.js';
import * as input from '../../../dist/input.js';

// Replay the same recorded stick and acceleration inputs. Compare every intermediate tick.
function replay(kit, controls, physics) {
    const M = kit.deterministicMath;
    const B = { x: 0, z: 1, vx: 0.25, vz: -0.75 };
    const STATE = new DataView(new ArrayBuffer(40));
    const HASHES = [];
    const INPUTS = [
        [1, 2],
        [2, -2],
        [-7, 1],
        [-1, -3],
        [0, 0],
        [3, 5],
    ];
    let yaw = 0;
    for (let i = 0; i < 720; i++) {
        const [X, Z] = INPUTS[Math.floor(i / 30) % INPUTS.length];
        const STICK = controls.dragInto(0, 0, X, Z, 4, {});
        yaw += controls.angleDelta(M.atan2(STICK.dy, STICK.dx), yaw) * 0.25;
        const THROTTLE = M.tanh(STICK.distance * STICK.scale - B.vx / 8 + B.vz / 5);
        physics.steer(B, yaw, THROTTLE, 12, 3, 1000 / 60);
        B.x += B.vx / 60;
        B.z += B.vz / 60;
        [B.x, B.z, B.vx, B.vz, yaw].forEach((value, j) => STATE.setFloat64(j * 8, value, true));
        HASHES.push(kit.hashBytes(new Uint8Array(STATE.buffer)));
    }
    const BITS = new DataView(new ArrayBuffer(8));
    const VALUES = [
        -Infinity,
        -1e300,
        -20,
        -1,
        -0.25,
        -Number.MIN_VALUE,
        -0,
        0,
        Number.MIN_VALUE,
        1e-12,
        0.5,
        1,
        2,
        20,
        710,
        1e300,
        Infinity,
        NaN,
    ];
    const BOUNDARY = [];
    for (const NAME of [
        'acos',
        'acosh',
        'asin',
        'asinh',
        'atan',
        'atanh',
        'atan2',
        'cbrt',
        'cos',
        'cosh',
        'exp',
        'expm1',
        'hypot',
        'log',
        'log10',
        'log1p',
        'log2',
        'pow',
        'sin',
        'sinh',
        'tan',
        'tanh',
    ]) {
        for (const X of VALUES) {
            const Y = M[NAME](X, -0.5, 3);
            BITS.setFloat64(0, Y);
            BOUNDARY.push(Number.isNaN(Y) ? 'NaN' : BITS.getBigUint64(0).toString(16));
        }
    }
    return { hashes: HASHES, boundary: BOUNDARY, version: kit.DETERMINISTIC_MATH_VERSION };
}
const M = sdk.deterministicMath;
assert.equal(sdk.DETERMINISTIC_MATH_VERSION, '1');
assert.equal(Object.isFrozen(M), true);
assert.ok(!('random' in M));
assert.equal(M.atan2(-0, -0), -M.PI);
assert.equal(M.tanh(-0), -0);
assert.equal(M.hypot(3, 4, 12), 13);
assert.equal(M.hypot(Infinity, NaN), Infinity);
assert.equal(M.hypot(Number.MIN_VALUE, 0), Number.MIN_VALUE);
assert.ok(Number.isFinite(M.hypot(1e308, 1e308)));
assert.equal(M.pow(-2, 3), -8);
assert.equal(M.exp(-Infinity), 0);
const EXPECTED = replay(sdk, input, motion);
assert.deepEqual(
    [1, 51, 360, 720].map((tick) => EXPECTED.hashes[tick - 1]),
    [1788726901, 1231779995, 1021889069, 4105548619],
);
const SCENARIO = `import * as kit from '/deterministic.js';import * as controls from '/input.js';import * as physics from '/motion.js';self.postMessage((${replay.toString()})(kit,controls,physics));`;
const RUNS = [
    [chromium, undefined],
    [firefox, undefined],
];
if (process.env.GAMEKIT_CHROME) {
    RUNS.push([chromium, process.env.GAMEKIT_CHROME]);
}
for (const [ENGINE, EXECUTABLE] of RUNS) {
    const BROWSER = await ENGINE.launch({ executablePath: EXECUTABLE });
    try {
        const PAGE = await BROWSER.newPage();
        await PAGE.route('https://simulation.test/**', async (route) => {
            const FILE = new URL(route.request().url()).pathname;
            if (FILE === '/') {
                await route.fulfill({ body: '<!DOCTYPE html>', contentType: 'text/html' });
                return;
            }
            if (!['/input.js', '/motion.js', '/deterministic.js', '/worker.js'].includes(FILE)) {
                await route.abort();
                return;
            }
            const BODY =
                FILE === '/worker.js' ? SCENARIO : await readFile(new URL('../../../dist' + FILE, import.meta.url));
            await route.fulfill({ body: BODY, contentType: 'text/javascript' });
        });
        await PAGE.goto('https://simulation.test/');
        const ACTUAL = await PAGE.evaluate(
            () =>
                new Promise((resolve, reject) => {
                    const WORKER = new Worker('/worker.js', { type: 'module' });
                    WORKER.onmessage = ({ data }) => resolve(data);
                    WORKER.onerror = (event) => reject(Error(event.message));
                    setTimeout(() => reject(Error('math worker timeout')), 10000);
                }),
        );
        const FIRST = EXPECTED.hashes.findIndex((hash, i) => hash !== ACTUAL.hashes[i]);
        console.log(
            ENGINE.name(),
            BROWSER.version(),
            'first mismatch',
            FIRST < 0 ? 'none' : FIRST + 1,
            'ticks',
            ACTUAL.hashes.length,
            'checkpoints',
            [1, 51, 360, 720].map((i) => ACTUAL.hashes[i - 1]),
        );
        assert.equal(FIRST, -1);
        assert.deepEqual(ACTUAL, EXPECTED);
    } finally {
        await BROWSER.close();
    }
}
