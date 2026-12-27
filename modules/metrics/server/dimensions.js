const BOT_UA_SQL = ['%bot/%', '%bot-%', '%bot)%', '%crawler%', '%spider%', '%facebookexternalhit%', '%HeadlessChrome%']
    .concat(['%Lighthouse%', '%PhantomJS%', '%curl/%', '%python%', '%Go-http-client%'])
    .map((pattern) => `s.user_agent LIKE '${pattern}'`)
    .join(' OR ');
// 집계 구분(위가 먼저): 소유자 목록(owners)에 있는 접속 키 → 'owner', 개발 빌드 출처 → 'dev', 로봇 → 'bot', 나머지 → 'users'.
// 로봇은 user_agent에 로봇 표시가 있거나 없음, 또는 한 번도 보인 적 없는 세션(playMs가 0보다 큰 배치가 없음: 미리 렌더링 등)입니다.
// playMs는 페이지가 보이는 동안만 늘어서(heartbeat도 보일 때만) 사람이 본 세션은 늦어도 숨김·닫힘 배치에서 0보다 큽니다.
// 최근 세션은 현재 소유자 목록을 적용하고 일별 확정 통계는 당시의 분류를 유지합니다.
export const BASE_AUDIENCE = `CASE
    WHEN s.origin IS NULL OR s.origin = 'null' OR s.origin LIKE 'http://localhost%' OR s.origin LIKE 'http://127.0.0.1%'
        OR s.origin LIKE 'http://[::1]%' THEN 'dev'
    WHEN s.user_agent IS NULL OR ${BOT_UA_SQL}
        OR NOT EXISTS (SELECT 1 FROM batches v WHERE v.session_id = s.session_id AND v.play_ms > 0) THEN 'bot'
    ELSE 'users' END`;
export const AUDIENCE_SQL = `CASE WHEN o.ip_key IS NOT NULL THEN 'owner' ELSE ${BASE_AUDIENCE} END`;
export const AUDIENCES = Object.freeze(['users', 'owner', 'dev', 'bot']);
// 날짜 경계는 한국 시간(KST, UTC+9)입니다. 세션의 날짜는 첫 배치를 받은 날입니다.
export const DAY_SQL = `date(s.started_at / 1000, 'unixepoch', '+9 hours')`;
export const KST_OFFSET_MS = 9 * 3600000;
export const DAY_MS = 86400000;
export const EVENT_NAME_SQL = `json_extract(e.value, '$.category') || ':' || json_extract(e.value, '$.target') || ':' ||
    json_extract(e.value, '$.action')`;

export const LINES_NOTE = 'lines are IP networks, not people';
