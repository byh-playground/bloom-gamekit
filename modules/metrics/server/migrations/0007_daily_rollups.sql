-- DEV-044: 한 경기의 재생 본문이나 결과는 이 이관에서 수정하지 않는다.
CREATE INDEX sessions_by_time ON sessions(started_at,game);
CREATE INDEX sessions_by_visit ON sessions(game,ip_key,started_at);

-- 날짜는 첫 수신일(KST). build가 빈 문자열이면 빌드 간 중복을 제거한 전체 범위다.
CREATE TABLE daily_stats (
    game TEXT NOT NULL, day TEXT NOT NULL, build TEXT NOT NULL, audience TEXT NOT NULL,
    sessions INTEGER NOT NULL CHECK(sessions > 0),
    play_ms INTEGER NOT NULL, wall_ms INTEGER NOT NULL, wall_samples INTEGER NOT NULL, median_play_ms INTEGER NOT NULL,
    lines INTEGER NOT NULL, new_lines INTEGER NOT NULL, matches INTEGER NOT NULL,
    events TEXT NOT NULL, countries TEXT NOT NULL, contexts TEXT NOT NULL, completion TEXT NOT NULL,
    PRIMARY KEY(game,day,build,audience)
) WITHOUT ROWID;

CREATE TABLE daily_rollups (
    game TEXT NOT NULL, day TEXT NOT NULL, verified_at INTEGER NOT NULL,
    session_count INTEGER NOT NULL, batch_count INTEGER NOT NULL, event_count INTEGER NOT NULL,
    match_count INTEGER NOT NULL, session_bytes INTEGER NOT NULL, event_bytes INTEGER NOT NULL,
    PRIMARY KEY (game,day)
) WITHOUT ROWID;

-- Preserve only the existing opaque deduplication key and match reference.
CREATE TABLE retired_sessions (
    session_id TEXT PRIMARY KEY, game TEXT NOT NULL, day TEXT NOT NULL, build TEXT NOT NULL
) WITHOUT ROWID;

CREATE INDEX retired_by_day ON retired_sessions(game,day);

-- Base audience excludes the owner override. Apply the current owner list to
-- first visits when computing the active window, never rewrite a closed day.
CREATE TABLE first_visits (
    game TEXT NOT NULL, build TEXT NOT NULL, base_audience TEXT NOT NULL,
    ip_key TEXT NOT NULL, first_day TEXT NOT NULL,
    PRIMARY KEY(game,build,base_audience,ip_key)
) WITHOUT ROWID;

CREATE INDEX last_rollup ON daily_rollups(verified_at);

CREATE TABLE rollup_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    status TEXT NOT NULL DEFAULT 'idle',
    checked_at INTEGER,
    verified INTEGER NOT NULL DEFAULT 1 CHECK(verified=1)
);
INSERT INTO rollup_state(singleton) VALUES(1);
ALTER TABLE storage_projects ADD COLUMN archive_bytes INTEGER NOT NULL DEFAULT 0;
