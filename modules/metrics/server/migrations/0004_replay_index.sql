-- Rebuildable projection. The existing matches table continues to own match statistics.
CREATE TABLE replay_index (
    match_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    game TEXT NOT NULL,
    build TEXT NOT NULL,
    mode TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    object_key TEXT NOT NULL UNIQUE,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL
);
CREATE INDEX replay_session ON replay_index(session_id);
CREATE INDEX replay_order ON replay_index(game, recorded_at DESC, match_id DESC);
CREATE TABLE replay_repair (
    job TEXT PRIMARY KEY,
    cursor TEXT
);
