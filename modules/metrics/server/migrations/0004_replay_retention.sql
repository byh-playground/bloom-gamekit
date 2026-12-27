-- Only active replay bodies are indexed. Match summaries remain queryable after expiry.
CREATE INDEX matches_replay_expiry ON matches(recorded_at) WHERE replay <> 'null';
