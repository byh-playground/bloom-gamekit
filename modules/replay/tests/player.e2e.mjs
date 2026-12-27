// 경기 선택 → 시간축 → 시점 이동 → 검증된 화면 또는 불일치 알림을 배포본과 실제 Worker로 검사합니다.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildReplay, publishReplay } from '../../../dist/replay-build.mjs';
import { chromium } from 'playwright';

// 같은 게임을 두 번 게시하고 첫 빌드를 다시 배포한다. 운영 Pages에는 요청하지 않는다.
async function checkPublication() {
    const ROOT = await mkdtemp(join(tmpdir(), 'gamekit-publish-'));
    const FETCH = globalThis.fetch;
    const FIRST = {
        directory: join(ROOT, 'first'),
        gameId: 'fixture',
        version: '1.0.0',
        firstVersion: '1.0.0',
        simulationVersion: 'physics-1',
        revision: '1'.repeat(40),
        sdk: '2'.repeat(40),
        entry: 'self.onmessage = () => self.postMessage(1);',
    };
    const NEXT = {
        ...FIRST,
        directory: join(ROOT, 'next'),
        version: '1.0.1',
        entry: 'self.onmessage = () => self.postMessage(2);',
    };
    const BASE = 'https://byh-playground.github.io/fixture/replay/';
    let manifest;
    let broken = '';
    let calls = 0;
    try {
        globalThis.fetch = async (url, opts) => {
            calls++;
            assert.equal(opts.redirect, 'error');
            assert.equal(opts.credentials, 'omit');
            if (url === BASE + 'manifest.json') {
                if (broken === 'redirect') {
                    return globalThis.Response.redirect('https://example.invalid/');
                }
                if (broken === 'html') {
                    return new globalThis.Response('not a manifest', { headers: { 'content-type': 'text/html' } });
                }
                if (!manifest) {
                    return new globalThis.Response('', { status: 404 });
                }
                return globalThis.Response.json(manifest);
            }
            const SOURCE = manifest.builds[FIRST.version].sources[0];
            assert.equal(url, BASE + SOURCE.file + '?sha256=' + SOURCE.sha256);
            return new globalThis.Response(broken === 'hash' ? 'bad' : FIRST.entry, {
                headers: { 'content-type': 'text/javascript; charset=utf-8' },
            });
        };
        const OFFLINE = { ...FIRST, directory: join(ROOT, 'offline') };
        await buildReplay(OFFLINE);
        await assert.rejects(buildReplay(OFFLINE), /duplicate/);
        assert.equal(calls, 0);
        await assert.rejects(publishReplay(NEXT), /404/);
        manifest = await publishReplay(FIRST);
        const FILE = manifest.builds[FIRST.version].sources[0].file;
        const ALL = await publishReplay(NEXT);
        assert.deepEqual(Object.keys(ALL.builds), [FIRST.version, NEXT.version]);
        assert.equal(await readFile(join(NEXT.directory, FILE), 'utf8'), FIRST.entry);
        const REPEAT = { ...FIRST, directory: join(ROOT, 'repeat'), revision: '3'.repeat(40) };
        assert.deepEqual(await publishReplay(REPEAT), manifest);
        for (const CHANGE of [{ entry: NEXT.entry }, { sdk: '4'.repeat(40) }, { simulationVersion: 'another' }]) {
            await assert.rejects(
                publishReplay({ ...REPEAT, ...CHANGE, directory: join(ROOT, 'conflict') }),
                /different replay build/,
            );
        }
        for (const TYPE of ['redirect', 'html', 'hash']) {
            broken = TYPE;
            await assert.rejects(publishReplay(NEXT), /unexpected replay response|unexpected replay URL|source hash/);
        }
        broken = '';
        manifest.game = 'other';
        await assert.rejects(publishReplay(NEXT), /invalid replay manifest/);
        manifest.game = FIRST.gameId;
        manifest.builds[FIRST.version].sources[0].file = '../escape.js';
        await assert.rejects(publishReplay(NEXT), /invalid replay source/);
        assert.deepEqual(JSON.parse(await readFile(join(NEXT.directory, 'manifest.json'), 'utf8')), ALL);
        console.log('Replay publication: offline, first release, preserved player, immutable retry and rejection PASS');
    } finally {
        globalThis.fetch = FETCH;
        await rm(ROOT, { force: true, recursive: true });
    }
}
await checkPublication();

const SDK = await readFile(new URL('../../../dist/replay.js', import.meta.url), 'utf8');
const BROWSER = await chromium.launch({ executablePath: process.env.GAMEKIT_CHROME || undefined });
try {
    const PAGE = await BROWSER.newPage();
    await PAGE.route('https://replay.test/', (route) =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }),
    );
    await PAGE.goto('https://replay.test/');
    for (const MODE of ['gamekit', 'hash', 'format', 'custom']) {
        const OBSERVED = await PAGE.evaluate(
            async ({ sdk, mode }) => {
                const URL_OF = (code) => URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
                const LIBRARY = URL_OF(sdk);
                const PLAYER = URL_OF(`
                import {installReplayPlayer} from '${LIBRARY}';
                installReplayPlayer({
                    width: 2, height: 2, legend: 'court',
                    describe: (event) => event.player + '/' + event.data[0],
                    timeline: '${mode}' === 'custom' ? () => ({ seconds: 2, events: [{time:0,tick:0,action:true,label:'start'}], truncated:false }) : undefined,
                    async simulate(record) {
                        if (record.mode === 'hash') throw Error('hash');
                        return record.build;
                    },
                    draw(canvas,build,seconds) {
                        const ctx=canvas.getContext('2d');
                        ctx.fillStyle = build==='v1' && seconds===1 ? '#ff0000' : '#000000';
                        ctx.fillRect(0,0,2,2);
                    }
                });
            `);
                const WORKER = new Worker(PLAYER, { type: 'module' });
                const SEGMENT = {
                    tick: 10,
                    tickRate: 10,
                    players: ['p'],
                    inputSize: 1,
                    inputChanges: { $bytes: mode === 'format' ? 'gA==' : 'AAAD' },
                    commands: [{ tick: 5, playerId: 'p', payload: new Uint8Array([8]) }],
                };
                const RECORD = {
                    id: 'one',
                    build: 'v1',
                    mode,
                    recordedAt: 1,
                    replay: { segments: [SEGMENT, { ...SEGMENT, baseTick: 10 }] },
                };
                const LOG = [];
                try {
                    return await new Promise((resolve, reject) => {
                        const TIMER = setTimeout(() => reject(Error('player timeout')), 5000);
                        WORKER.onerror = (event) => reject(Error(event.message));
                        WORKER.onmessage = ({ data }) => {
                            if (data.protocol !== 1) {
                                reject(Error('protocol'));
                            }
                            if (data.type === 'frame') {
                                const CTX = new OffscreenCanvas(2, 2).getContext('2d');
                                CTX.drawImage(data.bitmap, 0, 0);
                                data.bitmap.close();
                                if (CTX.getImageData(0, 0, 1, 1).data[0] === 255) {
                                    clearTimeout(TIMER);
                                    resolve(LOG);
                                }
                                return;
                            }
                            LOG.push(data);
                            if (data.type === 'error') {
                                clearTimeout(TIMER);
                                resolve(LOG);
                            }
                            if (data.type === 'timeline') {
                                WORKER.postMessage({ type: 'seek', protocol: 1, seconds: 1 });
                            }
                        };
                        WORKER.postMessage({ type: 'open', protocol: 1, record: RECORD });
                    });
                } finally {
                    WORKER.terminate();
                    URL.revokeObjectURL(PLAYER);
                    URL.revokeObjectURL(LIBRARY);
                }
            },
            { sdk: SDK, mode: MODE },
        );
        if (MODE === 'format') {
            assert.deepEqual(OBSERVED, [{ type: 'error', protocol: 1, code: 'format' }]);
            continue;
        }
        const [TRACK, RESULT] = OBSERVED;
        assert.equal(TRACK.type, 'timeline');
        assert.equal(TRACK.seconds, 2);
        if (MODE === 'custom') {
            assert.equal(TRACK.events[0].label, 'start');
        } else {
            assert.deepEqual(TRACK.events.at(-1), { time: 1.5, tick: 15, action: true, label: '1/8' });
        }
        assert.deepEqual(
            RESULT,
            MODE === 'hash'
                ? { type: 'error', protocol: 1, code: 'hash' }
                : { type: 'ready', protocol: 1, legend: 'court' },
        );
    }
    console.log('Replay worker: segmented timeline, seek, bitmap, mismatch, invalid input and custom timeline PASS');
} finally {
    await BROWSER.close();
}
