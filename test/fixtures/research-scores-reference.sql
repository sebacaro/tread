-- An independent SQL statement of the SCUS, MIUS and MAUS formulas in lib/research/scores.ts,
-- over a minimal schema made only for this check. test/research-analysis.test.mjs fills it from
-- the same attempts it scores in JavaScript and compares both results.

CREATE TABLE reference.attempts (
  id uuid PRIMARY KEY,
  block_id uuid NOT NULL,
  study_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('direct', 'indirect', 'abandoned')),
  duration_ms int NOT NULL,
  is_test boolean NOT NULL DEFAULT false
);

-- One row per screen visit in an attempt; is_exit marks the screen an abandoned attempt ended on.
CREATE TABLE reference.visits (
  attempt_id uuid NOT NULL REFERENCES reference.attempts(id),
  screen_id uuid NOT NULL,
  duration_ms int NOT NULL,
  misclicks int NOT NULL,
  is_exit boolean NOT NULL
);

-- The screens on the mission's expected paths; only these get a SCUS.
CREATE TABLE reference.expected_screens (
  block_id uuid NOT NULL,
  screen_id uuid NOT NULL
);

CREATE VIEW reference.screen_scores AS
  WITH base AS (
    SELECT a.block_id, v.screen_id,
           COUNT(*)                                                    AS visits,
           100.0 * COUNT(*) FILTER (WHERE v.is_exit)        / COUNT(*) AS dor,
           100.0 * COUNT(*) FILTER (WHERE v.misclicks > 0)  / COUNT(*) AS mcr,
           AVG(v.duration_ms) / 1000.0                                 AS seconds
    FROM reference.visits v
    JOIN reference.attempts a ON a.id = v.attempt_id AND NOT a.is_test
    WHERE EXISTS (SELECT 1 FROM reference.expected_screens e WHERE e.block_id = a.block_id AND e.screen_id = v.screen_id)
    GROUP BY a.block_id, v.screen_id
  )
  SELECT block_id, screen_id, visits, dor, mcr, seconds,
         mcr * 0.5                                    AS misclick_penalty,
         LEAST(10, GREATEST(0, (seconds - 5) / 2))    AS duration_penalty,
         GREATEST(0, 100 - dor - mcr * 0.5 - LEAST(10, GREATEST(0, (seconds - 5) / 2))) AS scus
  FROM base;

CREATE VIEW reference.mission_scores AS
  WITH outcomes AS (
    SELECT block_id, COUNT(*) AS attempts,
           100.0 * COUNT(*) FILTER (WHERE outcome = 'direct')    / COUNT(*) AS dsr,
           100.0 * COUNT(*) FILTER (WHERE outcome = 'indirect')  / COUNT(*) AS idsr,
           100.0 * COUNT(*) FILTER (WHERE outcome = 'abandoned') / COUNT(*) AS drop_off
    FROM reference.attempts WHERE NOT is_test
    GROUP BY block_id
  ), penalties AS (
    SELECT block_id, AVG(misclick_penalty) AS misclick_penalty, AVG(duration_penalty) AS duration_penalty
    FROM reference.screen_scores GROUP BY block_id
  )
  SELECT o.*,
         GREATEST(0, o.dsr + o.idsr / 2 - COALESCE(p.misclick_penalty, 0) - COALESCE(p.duration_penalty, 0)) AS mius
  FROM outcomes o LEFT JOIN penalties p USING (block_id);

CREATE VIEW reference.study_scores AS
  SELECT a.study_id, AVG(m.mius) AS maus, COUNT(*) AS missions
  FROM reference.mission_scores m
  JOIN (SELECT DISTINCT block_id, study_id FROM reference.attempts) a USING (block_id)
  GROUP BY a.study_id;
