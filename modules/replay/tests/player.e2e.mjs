// 경기 선택 → 시간축 → 시점 이동 → 검증된 화면 또는 불일치 알림을 배포본과 실제 Worker로 검사합니다.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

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
