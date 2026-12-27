-- Operational state is independent of match identity, outcomes and play statistics.
CREATE TABLE storage_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    cleaning INTEGER NOT NULL DEFAULT 0,
    paused INTEGER NOT NULL DEFAULT 0,
    generation INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    checked_at INTEGER,
    reason TEXT,
    stalled_bytes INTEGER,
    lease TEXT,
    lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO storage_state(singleton) VALUES(1);

CREATE TABLE storage_samples (
    day INTEGER PRIMARY KEY,
    sampled_at INTEGER NOT NULL,
    used_bytes INTEGER NOT NULL,
    replay_bytes INTEGER NOT NULL,
    replay_count INTEGER NOT NULL,
    projects TEXT NOT NULL
);

CREATE TABLE storage_cleanups (
    run_id TEXT NOT NULL,
    reason TEXT NOT NULL CHECK(reason IN ('age','capacity')),
    cleaned_at INTEGER NOT NULL,
    before_bytes INTEGER NOT NULL,
    after_bytes INTEGER,
    removed_count INTEGER NOT NULL,
    removed_bytes INTEGER NOT NULL,
    PRIMARY KEY(run_id,reason)
);
CREATE INDEX storage_cleanup_time ON storage_cleanups(cleaned_at);
