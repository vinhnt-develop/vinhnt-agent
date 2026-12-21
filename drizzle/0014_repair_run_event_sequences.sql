-- Repair only aggregates whose event sequences are duplicated, negative,
-- non-zero-based, or contain gaps. Preserve every row and its payload.
-- Timestamp plus SQLite row id provides a deterministic historical ordering.
WITH affected_runs AS (
  SELECT run_id
  FROM run_events
  GROUP BY run_id
  HAVING COUNT(DISTINCT sequence) <> COUNT(*)
    OR MIN(sequence) <> 0
    OR MAX(sequence) <> COUNT(*) - 1
), ranked_events AS (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY occurred_at ASC, id ASC) - 1 AS new_sequence
  FROM run_events
  WHERE run_id IN (SELECT run_id FROM affected_runs)
)
UPDATE run_events
SET sequence = (
  SELECT new_sequence
  FROM ranked_events
  WHERE ranked_events.id = run_events.id
)
WHERE id IN (SELECT id FROM ranked_events);
