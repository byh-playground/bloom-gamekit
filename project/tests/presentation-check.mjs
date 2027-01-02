import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PresentationArchitecture } from '../../modules/quality/presentation-check.mjs';

const ROOT = mkdtempSync(resolve(tmpdir(), 'bloom-presentation-test-'));
const SCRIPT = fileURLToPath(new URL('../../modules/quality/presentation-check.mjs', import.meta.url));
const DIST = fileURLToPath(new URL('../../dist/presentation-check.mjs', import.meta.url));
class Fixture {
    static write(file, source) {
        const PATH = resolve(ROOT, file);
        mkdirSync(dirname(PATH), { recursive: true });
        writeFileSync(PATH, source);
    }
    static contract() {
        return {
            schemaVersion: 1,
            pipelines: [
                {
                    id: 'example',
                    viewPaths: ['src/view/'],
                    authorityPaths: ['src/simulation/'],
                    boundary: {
                        file: 'src/view/pose.ts',
                        class: 'PoseView',
                        session: 'this.#session',
                        ingest: 'accept',
                        sample: 'sample',
                    },
                    ingress: [
                        { file: 'src/main.ts', symbol: 'receiveLocal', receiver: 'localView', modes: ['local'] },
                        { file: 'src/main.ts', symbol: 'receiveOnline', receiver: 'onlineView', modes: ['online'] },
                    ],
                    render: [
                        {
                            file: 'src/main.ts',
                            symbol: 'drawLocal',
                            receiver: 'localView',
                            sinks: [{ target: 'paint', argument: 0 }],
                        },
                        {
                            file: 'src/main.ts',
                            symbol: 'drawOnline',
                            receiver: 'onlineView',
                            sinks: [{ target: 'paint', argument: 0 }],
                        },
                    ],
                },
            ],
        };
    }
    static main = `
import { PoseView as View } from './view/pose.js';
import { paint } from './view/paint.js';
const localView = new View();
const onlineView = new View();
function receiveLocal(frame: unknown) { localView.accept(frame); }
const receiveOnline = (frame: unknown) => onlineView.accept(frame);
function drawLocal(now: number) { const { pose } = localView.sample(now); paint(pose); }
function drawOnline(now: number) { const pose = onlineView.sample(now); paint(pose); }
`;
    static reset(main = Fixture.main) {
        Fixture.write('sdk/interpolation.js', 'export class PresentationSession {}');
        Fixture.write('sdk/transport.js', 'export class Network {}');
        Fixture.write('src/simulation/state.js', 'export const state = 1;');
        Fixture.write(
            'src/view/pose.ts',
            `
            import { PresentationSession } from '../../sdk/interpolation.js';
            export class PoseView {
                #session = new PresentationSession();
                accept(frame: unknown) { this.#session.capture(frame); }
                sample(now: number) { return this.#session.frame(now); }
            }
        `,
        );
        Fixture.write('src/view/paint.js', 'export function paint(pose) { return pose; }');
        Fixture.write('src/view/helper.js', 'export const number = 1;');
        Fixture.write('src/main.ts', main);
        return Fixture.contract();
    }
    static passes(contract) {
        const REPORT = PresentationArchitecture.run(ROOT, contract);
        assert.equal(REPORT.status, 'pass', JSON.stringify(REPORT));
    }
    static fails(contract, rule) {
        const REPORT = PresentationArchitecture.run(ROOT, contract);
        assert.equal(REPORT.status, 'fail');
        assert.ok(
            REPORT.diagnostics.some((entry) => entry.rule === rule),
            JSON.stringify(REPORT),
        );
    }
}

try {
    Fixture.passes(Fixture.reset());
    // A dummy sample call must not bless a raw frame or a conditional raw fallback.
    for (const REPLACEMENT of ['paint(raw)', 'paint(pose ?? raw)', 'paint(raw.pose)']) {
        Fixture.fails(Fixture.reset(Fixture.main.replace('paint(pose); }', REPLACEMENT + '; }')), 'raw-render');
    }
    Fixture.fails(Fixture.reset(Fixture.main.replace('paint(pose); }', 'pose.x = raw; paint(pose); }')), 'raw-render');
    Fixture.fails(Fixture.reset(Fixture.main + '\nfunction bypass(raw) { paint(raw); }'), 'unlisted-render');
    Fixture.fails(Fixture.reset(Fixture.main.replace('onlineView.accept(frame)', 'raw = frame')), 'contract');
    Fixture.fails(Fixture.reset(Fixture.main.replace('localView.sample(now)', 'raw')), 'contract');
    const MISSING = Fixture.reset();
    MISSING.pipelines[0].ingress.pop();
    assert.throws(() => PresentationArchitecture.run(ROOT, MISSING), /both local and online/);
    const WRONG = Fixture.reset(Fixture.main.replace('new View();', 'new Other();'));
    Fixture.fails(WRONG, 'contract');
    const DIRECT = Fixture.reset();
    Fixture.write(
        'src/view/paint.js',
        "import {state} from '../simulation/state.js'; export function paint(p){ return state+p; }",
    );
    Fixture.fails(DIRECT, 'authority-import');
    const INDIRECT = Fixture.reset();
    Fixture.write(
        'src/view/paint.js',
        "import {number} from './helper.js'; export function paint(p){ return number+p; }",
    );
    Fixture.write('src/view/helper.js', "export {state as number} from '../simulation/state.js';");
    Fixture.fails(INDIRECT, 'authority-import');
    const TRANSPORT = Fixture.reset();
    Fixture.write('src/view/helper.js', "import {Network} from '../../sdk/transport.js';");
    Fixture.fails(TRANSPORT, 'authority-import');
    const HOST_AUTHORITY = Fixture.reset(
        "import {state} from './simulation/state.js';\n" +
            Fixture.main.replace('paint(pose); }', 'state.read(); paint(pose); }'),
    );
    Fixture.fails(HOST_AUTHORITY, 'authority-render');
    const HOST_WORKER = Fixture.reset(Fixture.main.replace('paint(pose); }', 'new Worker("x"); paint(pose); }'));
    Fixture.fails(HOST_WORKER, 'worker-access');
    const WORKER = Fixture.reset();
    Fixture.write('src/view/helper.js', 'const worker = new Worker("worker.js"); worker.onmessage = () => {};');
    Fixture.fails(WORKER, 'worker-access');
    Fixture.fails(WORKER, 'raw-message');
    const DYNAMIC = Fixture.reset();
    Fixture.write('src/view/helper.js', 'export const load = path => import(path);');
    Fixture.fails(DYNAMIC, 'dynamic-import');
    const REPLAY = Fixture.reset(Fixture.main.replace('paint(pose); }', 'paint(playback ? immediate : pose); }'));
    REPLAY.pipelines[0].exceptions = [
        {
            file: 'src/main.ts',
            symbol: 'drawLocal',
            rule: 'raw-render',
            target: 'paint:0',
            source: 'immediate',
            reason: 'Immutable replay pose on a separate playback clock.',
        },
    ];
    Fixture.passes(REPLAY);
    Fixture.write('src/main.ts', Fixture.main);
    Fixture.fails(REPLAY, 'invalid-exception');
    const NARROW = Fixture.reset(Fixture.main.replace('paint(pose); }', 'paint(playback ? raw : pose); }'));
    NARROW.pipelines[0].exceptions = REPLAY.pipelines[0].exceptions;
    Fixture.fails(NARROW, 'raw-render');
    // Same contract through the consumer command, source and pinned dist when built.
    Fixture.write('presentation-contract.json', JSON.stringify(Fixture.reset()));
    for (const ENTRY of [SCRIPT, ...(existsSync(DIST) ? [DIST] : [])]) {
        const GOOD = spawnSync(process.execPath, [ENTRY, '--contract', 'presentation-contract.json'], {
            cwd: ROOT,
            encoding: 'utf8',
        });
        assert.equal(GOOD.status, 0, GOOD.stderr + GOOD.stdout);
        Fixture.write('src/main.ts', Fixture.main + '\nfunction bypass(raw) { paint(raw); }');
        const BAD = spawnSync(process.execPath, [ENTRY, '--contract', 'presentation-contract.json'], {
            cwd: ROOT,
            encoding: 'utf8',
        });
        assert.equal(BAD.status, 1, BAD.stderr + BAD.stdout);
        Fixture.write('src/main.ts', Fixture.main);
    }
    console.log(
        'Presentation architecture: JS/TS source and CLI, direct/transitive authority, Worker, raw/conditional draw, missing route and narrow exception mutations passed',
    );
} finally {
    assert.equal(dirname(realpathSync(ROOT)), realpathSync(tmpdir()));
    rmSync(ROOT, { recursive: true, force: true });
}
