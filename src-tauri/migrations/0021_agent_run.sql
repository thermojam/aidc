BEGIN;
ALTER TABLE attempts ADD COLUMN agent_key TEXT;
CREATE UNIQUE INDEX attempts_agent_key ON attempts(agent_key) WHERE agent_key IS NOT NULL;
ALTER TABLE attempts ADD COLUMN agent_contract TEXT;
ALTER TABLE attempts ADD COLUMN post_count INTEGER NOT NULL DEFAULT 0 CHECK(post_count BETWEEN 0 AND 3);
CREATE TABLE agent_run_steps (
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','completed','failed','interrupted')),
  result TEXT CHECK(result IS NULL OR json_valid(result)),
  PRIMARY KEY (attempt_id, step_id)
);
PRAGMA user_version = 20;
COMMIT;
