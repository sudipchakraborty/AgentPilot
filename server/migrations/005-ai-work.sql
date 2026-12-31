CREATE TABLE work_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  task_version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('continue','done','blocked')),
  output TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX work_steps_by_task ON work_steps(task_id);
