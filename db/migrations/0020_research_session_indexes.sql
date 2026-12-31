CREATE INDEX IF NOT EXISTS research_sessions_study_started_id_idx ON analytics.research_sessions (study_id, started_at, id);
CREATE INDEX IF NOT EXISTS research_sessions_study_test_idx ON analytics.research_sessions (study_id, is_test);
