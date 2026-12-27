// 이 진입점은 metrics.e2e.mjs가 띄우는 로컬 Wrangler 전용입니다. 배포는 server/worker.js만 사용합니다.
import collector from '../server/worker.js';
export { MetricsReader } from '../server/worker.js';

export default {
    async fetch(request, env, ctx) {
        const URL_VALUE = new URL(request.url);
        if (URL_VALUE.pathname !== '/__local/replay') {
            return collector.fetch(request, env, ctx);
        }
        if (
            URL_VALUE.hostname !== '127.0.0.1' ||
            request.method !== 'POST' ||
            !env.LOCAL_REPLAY_TOKEN ||
            request.headers.get('Authorization') !== 'Bearer ' + env.LOCAL_REPLAY_TOKEN
        ) {
            return new Response(null, { status: 404 });
        }
        const { game: GAME, id: ID, key: KEY, repair: REPAIR } = await request.json();
        if (REPAIR) {
            await collector.scheduled({}, env, ctx);
        }
        const READER = ctx.exports.MetricsReader;
        const [DETAIL, PAGE, OBJECT, LIST] = await Promise.all([
            READER.replay({ game: GAME, id: ID }),
            READER.listReplays({ game: GAME, audience: 'dev' }),
            env.REPLAYS.get(KEY),
            env.REPLAYS.list({ limit: 10 }),
        ]);
        return Response.json({
            detail: DETAIL,
            page: PAGE,
            object: OBJECT ? await OBJECT.text() : null,
            keys: LIST.objects.map((entry) => entry.key),
        });
    },
};
