import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import path from 'node:path';

describe('run event sequence data migration', () => {
  it('repairs only invalid runs in deterministic time/id order and is idempotent', () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE run_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        type TEXT NOT NULL,
        sequence INTEGER NOT NULL DEFAULT 0,
        data TEXT DEFAULT '{}',
        trace_id TEXT,
        occurred_at TEXT DEFAULT (datetime('now'))
      );
      INSERT INTO run_events (id, run_id, type, sequence, data, occurred_at) VALUES
        (1, 'duplicate', 'first', 0, '{"keep":1}', '2026-11-28T10:00:00.000Z'),
        (2, 'duplicate', 'third', 0, '{"keep":3}', '2026-11-28T10:02:00.000Z'),
        (3, 'duplicate', 'second', 1, '{"keep":2}', '2026-11-28T10:01:00.000Z'),
        (4, 'gap', 'first', 0, '{"keep":4}', '2026-11-28T10:00:00.000Z'),
        (5, 'gap', 'second', 2, '{"keep":5}', '2026-11-28T10:01:00.000Z'),
        (6, 'valid', 'first', 0, '{"keep":6}', '2026-11-28T10:02:00.000Z'),
        (7, 'valid', 'second', 1, '{"keep":7}', '2026-11-28T10:01:00.000Z');
    `);

    const migrationPath = path.join(process.cwd(), 'drizzle', '0014_repair_run_event_sequences.sql');
    const migration = readFileSync(migrationPath, 'utf8');
    sqlite.exec(migration);

    const rows = sqlite.prepare(
      'SELECT id, run_id, sequence, data FROM run_events ORDER BY id',
    ).all() as Array<{ id: number; run_id: string; sequence: number; data: string }>;

    expect(rows.map(({ id, sequence }) => [id, sequence])).toEqual([
      [1, 0], [2, 2], [3, 1],
      [4, 0], [5, 1],
      // A contiguous run is left unchanged, even when its timestamps differ.
      [6, 0], [7, 1],
    ]);
    expect(rows.map(({ data }) => data)).toEqual([
      '{"keep":1}', '{"keep":3}', '{"keep":2}', '{"keep":4}', '{"keep":5}', '{"keep":6}', '{"keep":7}',
    ]);

    sqlite.exec(migration);
    const sequencesAfterSecondRun = sqlite.prepare(
      'SELECT id, sequence FROM run_events ORDER BY id',
    ).all();
    expect(sequencesAfterSecondRun).toEqual(rows.map(({ id, sequence }) => ({ id, sequence })));
    sqlite.close();
  });
});
