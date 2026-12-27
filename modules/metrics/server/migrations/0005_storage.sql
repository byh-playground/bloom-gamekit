-- 0005 · 프로젝트별 논리 크기. 원본은 그대로 두고 조회에 필요한 합계만 별도로 유지한다.
-- UTF-8 원문 기준으로 세션의 문자열, 배치의 events JSON, 경기 ID·모드·시드·참가자·결과,
-- 리플레이 JSON을 구분한다. 참조용 세션 ID와 숫자 열, 인덱스 등은 이 합계에 더하지 않는다.
-- INSERT OR IGNORE가 무시한 중복에는 AFTER INSERT가 실행되지 않는다.
CREATE TABLE storage_projects (
    game TEXT PRIMARY KEY,
    session_bytes INTEGER NOT NULL DEFAULT 0,
    event_bytes INTEGER NOT NULL DEFAULT 0,
    match_bytes INTEGER NOT NULL DEFAULT 0,
    replay_bytes INTEGER NOT NULL DEFAULT 0,
    replay_count INTEGER NOT NULL DEFAULT 0,
    oldest_at INTEGER
) WITHOUT ROWID;

-- 기존 0004의 만료 인덱스는 유지한다. 정리 순서와 바이트 수는 본문을 펼치지 않고
-- 이 부분 인덱스에서만 읽는다. session_id는 게임별 최저 시각을 갱신할 때 사용한다.
CREATE INDEX storage_active ON matches (
    recorded_at, match_id, length(CAST(replay AS BLOB)), session_id
) WHERE replay <> 'null';

CREATE VIEW storage_replays AS
SELECT match_id, recorded_at, length(CAST(replay AS BLOB)) AS bytes
FROM matches INDEXED BY storage_active WHERE replay <> 'null';

-- 초기 이관과 이후 단건 집계가 같은 산식을 사용한다.
CREATE VIEW storage_session_sizes AS
SELECT session_id, game, length(CAST(
    session_id || game || build || coalesce(ip_key, '') || coalesce(country, '') ||
    coalesce(city, '') || coalesce(as_org, '') || coalesce(user_agent, '') || coalesce(origin, '')
    AS BLOB)) AS bytes
FROM sessions;

CREATE VIEW storage_match_sizes AS
SELECT match_id, session_id, recorded_at,
       length(CAST(match_id || mode || seed || players || summary AS BLOB)) AS bytes,
       CASE WHEN replay <> 'null' THEN length(CAST(replay AS BLOB)) ELSE 0 END AS body_bytes
FROM matches;

-- 세션에 배치와 경기를 동시에 붙이면 건수가 곱해지므로 종류별로 합산 후 결합한다.
WITH session_totals AS (
    SELECT game, sum(bytes) AS bytes FROM storage_session_sizes GROUP BY game
), event_totals AS (
    SELECT s.game, sum(length(CAST(b.events AS BLOB))) AS bytes
    FROM batches b JOIN sessions s USING (session_id) GROUP BY s.game
), match_totals AS (
    SELECT s.game, sum(m.bytes) AS bytes, sum(m.body_bytes) AS bodies,
           sum(m.body_bytes > 0) AS replays, min(CASE WHEN m.body_bytes > 0 THEN m.recorded_at END) AS oldest
    FROM storage_match_sizes m JOIN sessions s USING (session_id) GROUP BY s.game
)
INSERT INTO storage_projects (game, session_bytes, event_bytes, match_bytes, replay_bytes, replay_count, oldest_at)
SELECT s.game, s.bytes, coalesce(e.bytes, 0), coalesce(m.bytes, 0),
       coalesce(m.bodies, 0), coalesce(m.replays, 0), m.oldest
FROM session_totals s LEFT JOIN event_totals e USING (game) LEFT JOIN match_totals m USING (game);

CREATE TRIGGER storage_session_insert AFTER INSERT ON sessions
BEGIN
    INSERT INTO storage_projects (game, session_bytes)
    SELECT game, bytes FROM storage_session_sizes WHERE session_id = NEW.session_id
    ON CONFLICT(game) DO UPDATE SET session_bytes = session_bytes + excluded.session_bytes;
END;

CREATE TRIGGER storage_batch_insert AFTER INSERT ON batches
BEGIN
    UPDATE storage_projects
    SET event_bytes = event_bytes + length(CAST(NEW.events AS BLOB))
    WHERE game = (SELECT game FROM sessions WHERE session_id = NEW.session_id);
END;

CREATE TRIGGER storage_match_insert AFTER INSERT ON matches
BEGIN
    UPDATE storage_projects SET
        match_bytes = match_bytes + (SELECT bytes FROM storage_match_sizes WHERE match_id = NEW.match_id),
        replay_bytes = replay_bytes + CASE WHEN NEW.replay <> 'null' THEN length(CAST(NEW.replay AS BLOB)) ELSE 0 END,
        replay_count = replay_count + (NEW.replay <> 'null'),
        oldest_at = CASE
            WHEN NEW.replay <> 'null' AND (oldest_at IS NULL OR NEW.recorded_at < oldest_at) THEN NEW.recorded_at
            ELSE oldest_at END
    WHERE game = (SELECT game FROM sessions WHERE session_id = NEW.session_id);
END;

-- 최초 수신 시각이 바뀌거나 가장 오래된 본문이 사라진 경우만 다음 후보를 찾는다.
-- OLD.recorded_at 이전의 다른 게임 경기는 건너뛰고, 마지막 본문이면 탐색도 생략한다.
CREATE TRIGGER storage_body_update AFTER UPDATE OF replay, recorded_at ON matches
WHEN OLD.replay <> 'null' OR NEW.replay <> 'null'
BEGIN
    UPDATE storage_projects SET
        replay_bytes = replay_bytes
            - CASE WHEN OLD.replay <> 'null' THEN length(CAST(OLD.replay AS BLOB)) ELSE 0 END
            + CASE WHEN NEW.replay <> 'null' THEN length(CAST(NEW.replay AS BLOB)) ELSE 0 END,
        replay_count = replay_count - (OLD.replay <> 'null') + (NEW.replay <> 'null'),
        oldest_at = CASE
            WHEN NEW.replay <> 'null' AND (oldest_at IS NULL OR NEW.recorded_at <= oldest_at) THEN NEW.recorded_at
            WHEN OLD.replay = 'null' OR OLD.recorded_at <> oldest_at THEN oldest_at
            WHEN NEW.replay = 'null' AND replay_count = 1 THEN NULL
            ELSE (
                SELECT m.recorded_at FROM matches m INDEXED BY storage_active
                CROSS JOIN sessions s ON s.session_id = m.session_id
                WHERE m.replay <> 'null' AND m.recorded_at >= OLD.recorded_at AND s.game = storage_projects.game
                ORDER BY m.recorded_at, m.match_id LIMIT 1
            ) END
    WHERE game = (SELECT game FROM sessions WHERE session_id = NEW.session_id);
END;
