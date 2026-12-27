// 테스트 전용 진입점입니다. 운영 경로나 정책을 바꾸지 않고 배치 전후 D1 용량값만 제어합니다.
import collector from '../server/worker.js';
import { admission, maintainStorage } from '../server/retention.js';
import { readStorage } from '../server/storage-reader.js';

export default {
    async fetch(request, env, ctx) {
        const URL_VALUE = new URL(request.url);
        if (URL_VALUE.pathname === '/batch') {
            return collector.fetch(request, env, ctx);
        }
        if (
            URL_VALUE.hostname !== '127.0.0.1' ||
            request.method !== 'POST' ||
            !env.LOCAL_TEST_TOKEN ||
            request.headers.get('Authorization') !== 'Bearer ' + env.LOCAL_TEST_TOKEN
        ) {
            return new Response(null, { status: 404 });
        }
        const { action: ACTION, now: NOW, sizes: SIZES } = await request.json();
        if (ACTION === 'open') {
            return Response.json(await env.DB.prepare('SELECT 1 AS ready').first());
        }
        if (ACTION === 'admit') {
            await admission(env.DB, () => SIZES[0]);
            return Response.json(true);
        }
        if (ACTION === 'interrupt') {
            try {
                await maintainStorage(env.DB, NOW, () => SIZES.shift());
            } catch (error) {
                return Response.json({ error: error.message });
            }
            throw Error('Expected a failed disk measurement');
        }
        if (ACTION === 'run') {
            const RESULT = await maintainStorage(env.DB, NOW, () => SIZES.shift());
            if (SIZES.length) {
                throw Error('Missing D1 size check');
            }
            return Response.json(RESULT);
        }
        return Response.json(await readStorage(env.DB, ACTION, NOW));
    },
};
