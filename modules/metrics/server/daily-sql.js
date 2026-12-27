import { AUDIENCE_SQL, BASE_AUDIENCE, EVENT_NAME_SQL } from './dimensions.js';

// Bindings 1..6: game, day start, day end, KST date, check time, minimum age cutoff.
// Scope is selected again inside the D1 transaction. Concurrent ingestion cannot
// slip between the source checks, verified insert and final raw deletes.
export const SOURCE = `params AS (SELECT ?1,?2,?3,?4,?5,?6),
source AS MATERIALIZED (
    SELECT s.session_id, s.ip_key, s.build, coalesce(s.country,'unknown') country,
           ${AUDIENCE_SQL} audience, ${BASE_AUDIENCE} base_audience
    FROM sessions s LEFT JOIN owners o ON o.ip_key=s.ip_key
    WHERE s.game=?1 AND s.started_at>=?2 AND s.started_at<?3
)`;

export const RAW_EVENTS = `SELECT p.session_id,${EVENT_NAME_SQL} name,
    CASE WHEN json_extract(e.value,'$.category')='match' AND json_extract(e.value,'$.action')='start'
        AND json_extract(e.value,'$.props.record') IS NOT 0 THEN json_extract(e.value,'$.target') END mode,
    json_extract(e.value,'$.props.matchId') mid
    FROM source p JOIN batches b USING(session_id), json_each(b.events) e
    WHERE json_extract(e.value,'$.type')='event'`;

// Group each session exactly twice, once per actual build and once for the game.
// A median, a distinct connection and a deduplicated match start are not additive.
export const EXPECTED = `${SOURCE},
times AS (
    SELECT p.session_id,max(b.play_ms) play_ms,
           max(json_extract(b.events,'$[#-1].t'))-min(json_extract(b.events,'$[0].t')) wall_ms
    FROM source p JOIN batches b USING(session_id) GROUP BY p.session_id
), observations AS (
    SELECT p.*,t.play_ms,t.wall_ms,
        coalesce(json_extract(b.events,'$[0].props.locale'),'unknown') locale,
        coalesce(json_extract(b.events,'$[0].props.viewport'),'unknown') viewport,
        coalesce(CASE json_type(b.events,'$[0].props.touch') WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' END,'unknown') touch
    FROM source p JOIN times t USING(session_id)
    LEFT JOIN batches b ON b.session_id=p.session_id AND b.seq=0 AND json_extract(b.events,'$[0].type')='session_start'
), scoped AS MATERIALIZED (
    SELECT o.*, CASE WHEN a.all_builds THEN '' ELSE o.build END scope
    FROM observations o CROSS JOIN (SELECT 1 all_builds UNION ALL SELECT 0) a
), ranked AS (
    SELECT *,row_number() OVER (PARTITION BY scope,audience ORDER BY play_ms) r,
             count(*) OVER (PARTITION BY scope,audience) n FROM scoped
), prior AS (
    SELECT s.build,s.ip_key,${AUDIENCE_SQL} audience FROM sessions s LEFT JOIN owners o ON s.ip_key=o.ip_key
    WHERE s.game=?1 AND s.started_at<?2 AND s.ip_key IS NOT NULL
    UNION ALL
    SELECT f.build,f.ip_key,CASE WHEN o.ip_key IS NOT NULL THEN 'owner' ELSE f.base_audience END
    FROM first_visits f LEFT JOIN owners o ON o.ip_key=f.ip_key WHERE f.game=?1 AND f.first_day<?4
), prior_keys AS MATERIALIZED (
    SELECT * FROM prior UNION SELECT '',ip_key,audience FROM prior
), totals AS (
    SELECT r.scope,r.audience,count(*) sessions,sum(play_ms) play_ms,coalesce(sum(wall_ms),0) wall_ms,count(wall_ms) wall_samples,
        round(avg(CASE WHEN r.r IN ((r.n+1)/2,(r.n+2)/2) THEN r.play_ms END)) median_play_ms,
        count(DISTINCT r.ip_key) lines,count(DISTINCT CASE WHEN p.ip_key IS NULL THEN r.ip_key END) new_lines
    FROM ranked r LEFT JOIN prior_keys p ON p.ip_key=r.ip_key AND p.audience=r.audience AND p.build=r.scope
    GROUP BY r.scope,r.audience
), raw AS MATERIALIZED (${RAW_EVENTS}),
events AS (
    SELECT p.scope,p.audience,e.name,count(*) n FROM scoped p JOIN raw e USING(session_id)
    GROUP BY p.scope,p.audience,e.name
), starts AS (
    SELECT p.scope,p.audience,e.mode,count(DISTINCT e.mid)+sum(e.mid IS NULL) n
    FROM scoped p JOIN raw e USING(session_id) WHERE e.mode IS NOT NULL
    GROUP BY p.scope,p.audience,e.mode
), ends AS (
    SELECT p.scope,p.audience,m.mode,count(*) n FROM scoped p JOIN matches m USING(session_id)
    GROUP BY p.scope,p.audience,m.mode
), modes AS (
    SELECT scope,audience,mode FROM starts UNION SELECT scope,audience,mode FROM ends
), completion AS (
    SELECT k.scope,k.audience,k.mode,coalesce(s.n,0) starts,coalesce(e.n,0) matches
    FROM modes k LEFT JOIN starts s USING(scope,audience,mode) LEFT JOIN ends e USING(scope,audience,mode)

), profile AS (
    SELECT scope,audience,'country' dim,country value,count(*) n FROM scoped GROUP BY scope,audience,country
    UNION ALL SELECT scope,audience,'locale',locale,count(*) FROM scoped GROUP BY scope,audience,locale
    UNION ALL SELECT scope,audience,'viewport',viewport,count(*) FROM scoped GROUP BY scope,audience,viewport
    UNION ALL SELECT scope,audience,'touch',touch,count(*) FROM scoped GROUP BY scope,audience,touch
), distributions AS (
    SELECT scope,audience,dim,json_group_object(value,n ORDER BY value) vals FROM profile GROUP BY scope,audience,dim
), expected AS (
    SELECT ?1 game,?4 day,t.scope build,t.audience,t.sessions,t.play_ms,t.wall_ms,t.wall_samples,
        t.median_play_ms,t.lines,t.new_lines,
        coalesce((SELECT sum(n) FROM ends e WHERE e.scope=t.scope AND e.audience=t.audience),0) matches,
        (SELECT json_group_object(name,n ORDER BY name) FROM events e WHERE e.scope=t.scope AND e.audience=t.audience) events,
        (SELECT vals FROM distributions d WHERE d.scope=t.scope AND d.audience=t.audience AND dim='country') countries,
        (SELECT json_group_object(dim,json(vals) ORDER BY dim) FROM distributions d
            WHERE d.scope=t.scope AND d.audience=t.audience AND dim<>'country') contexts,
        (SELECT json_group_object(mode,json_object('starts',starts,'matches',matches,
            'rate', CASE WHEN starts>0 THEN 1.0*matches/starts END) ORDER BY mode)
            FROM completion c WHERE c.scope=t.scope AND c.audience=t.audience) completion
    FROM totals t
)`;

export const COUNTS = `counters AS (
    SELECT count(*) session_count,
        (SELECT count(*) FROM source JOIN batches USING(session_id)) batch_count,
        (SELECT count(*) FROM source JOIN batches b USING(session_id), json_each(b.events) e
           WHERE json_extract(e.value,'$.type')='event') event_count,
        (SELECT count(*) FROM source JOIN matches USING(session_id)) match_count,
        (SELECT sum(bytes) FROM source JOIN storage_session_sizes USING(session_id)) session_bytes,
        (SELECT sum(length(CAST(events AS BLOB))) FROM source JOIN batches USING(session_id)) event_bytes
    FROM source
)`;

// Independent source counts catch incomplete joins. Compare the stored payload in
// both directions before the transaction is allowed to delete even a single batch.
export const VERIFIED = `${EXPECTED},${COUNTS},
stored AS (SELECT * FROM daily_stats WHERE game=?1 AND day=?4),
checks AS (
    SELECT session_count>0 AND batch_count>=session_count
    AND NOT EXISTS (SELECT * FROM expected EXCEPT SELECT * FROM stored)
    AND NOT EXISTS (SELECT * FROM stored EXCEPT SELECT * FROM expected)
    AND EXISTS (SELECT 1 FROM daily_rollups d WHERE d.game=?1 AND d.day=?4
        AND d.session_count=counters.session_count AND d.batch_count=counters.batch_count
        AND d.event_count=counters.event_count AND d.match_count=counters.match_count
        AND d.session_bytes=counters.session_bytes AND d.event_bytes=counters.event_bytes)
    AND NOT EXISTS (SELECT 1 FROM source p WHERE NOT EXISTS
        (SELECT 1 FROM batches b WHERE b.session_id=p.session_id))
    AND (SELECT sum(play_ms) FROM stored WHERE build='')=(SELECT sum(play_ms) FROM stored WHERE build<>'')
    AND (SELECT sum(wall_ms) FROM stored WHERE build='')=(SELECT sum(wall_ms) FROM stored WHERE build<>'')
    AND NOT EXISTS (SELECT 1 FROM stored st WHERE
        (SELECT sum(value) FROM json_each(st.countries))<>st.sessions OR
        (SELECT sum(value) FROM json_each(st.contexts,'$.locale'))<>st.sessions OR
        (SELECT sum(value) FROM json_each(st.contexts,'$.viewport'))<>st.sessions OR
        (SELECT sum(value) FROM json_each(st.contexts,'$.touch'))<>st.sessions)
    AND session_count=(SELECT sum(sessions) FROM stored WHERE build='')
    AND session_count=(SELECT sum(sessions) FROM stored WHERE build<>'')
    AND match_count=(SELECT sum(matches) FROM stored WHERE build='')
    AND match_count=(SELECT sum(matches) FROM stored WHERE build<>'')
    AND event_count=(SELECT coalesce(sum(j.value),0) FROM stored a,json_each(a.events) j WHERE a.build='')
    AND event_count=(SELECT coalesce(sum(j.value),0) FROM stored a,json_each(a.events) j WHERE a.build<>'')
    AND NOT EXISTS (SELECT 1 FROM source JOIN batches USING(session_id) WHERE received_at>?6)
    AND NOT EXISTS (SELECT 1 FROM source JOIN matches USING(session_id) WHERE recorded_at>?6 OR replay<>'null')
    AND NOT EXISTS (SELECT 1 FROM source WHERE ip_key IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM first_visits f WHERE f.game=?1 AND f.build=source.build AND f.ip_key=source.ip_key
        AND f.base_audience=source.base_audience AND f.first_day<=?4))
    AND NOT EXISTS (SELECT 1 FROM source WHERE NOT EXISTS (
        SELECT 1 FROM retired_sessions r WHERE r.game=?1 AND r.day=?4 AND r.build=source.build AND r.session_id=source.session_id))
    AND ?3<=?6 AS ok FROM counters
)`;
