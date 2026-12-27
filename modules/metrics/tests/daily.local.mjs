// 로컬에만 띄우는 테스트 진입점. 공개 요청은 수집 서버에 그대로 전달합니다.
import collector, { rollupDay } from '../server/worker.js';
export { MetricsReader } from '../server/worker.js';

export default {
    async fetch(request, env, ctx) {
        const URL_VALUE = new URL(request.url);
        if (URL_VALUE.pathname !== '/__local/daily') {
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
        const { action: ACTION, now: NOW, query: QUERY } = await request.json();
        if (ACTION === 'open') {
            return Response.json(await env.DB.prepare('SELECT 1 AS ready').first());
        }
        if (ACTION === 'run') {
            try {
                await rollupDay(env, NOW);
                return Response.json({ ok: true });
            } catch (error) {
                return Response.json({ ok: false, error: error.message });
            }
        }
        const READER = ctx.exports.MetricsReader;
        if (ACTION === 'storage') {
            return Response.json(await READER.storage(QUERY));
        }
        if (ACTION === 'archive') {
            return Response.json(await READER.archive(QUERY));
        }
        if (ACTION === 'retention') {
            return Response.json(await READER.retention());
        }
        return new Response(null, { status: 404 });
    },
};
