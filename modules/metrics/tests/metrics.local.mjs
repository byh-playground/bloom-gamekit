// 이 파일은 로컬 Wrangler E2E 진입점입니다. 운영 수집 서버에는 테스트 경로를 추가하지 않습니다.
import collector from '../server/worker.js';
import { maintainStorage } from '../server/retention.js';
export { MetricsReader } from '../server/worker.js';

export default {
    async fetch(request, env, ctx) {
        const URL_VALUE = new URL(request.url);
        if (URL_VALUE.pathname !== '/__local/retention') {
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
        const { action: ACTION, now: NOW, game: GAME, build: BUILD } = await request.json();
        if (ACTION === 'expire') {
            return Response.json((await maintainStorage(env.DB, NOW)).age);
        }
        if (ACTION === 'schedule') {
            await collector.scheduled({ scheduledTime: Date.now() }, env, ctx);
            return Response.json(true);
        }
        const READER = ctx.exports.MetricsReader;
        const QUERY = { game: GAME, days: 90, build: BUILD };
        const [PAGE, EXPIRED, RECENT, REPORT] = await Promise.all([
            READER.listReplays({ ...QUERY, audience: 'users' }),
            READER.replay({ game: GAME, id: 'expired' }),
            READER.replay({ game: GAME, id: 'recent' }),
            READER.report(QUERY),
        ]);
        return Response.json({ page: PAGE, expired: EXPIRED, recent: RECENT, report: REPORT });
    },
};
