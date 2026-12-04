CREATE TABLE schedules (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  mode TEXT NOT NULL CHECK (mode IN ('manual','once','daily','weekdays','continuous')),
  timezone TEXT NOT NULL,
  run_at TEXT,
  end_at TEXT,
  start_time TEXT,
  end_time TEXT,
  weekdays TEXT NOT NULL DEFAULT '[]',
  interval_seconds INTEGER,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0,1)),
  next_run_at TEXT,
  last_checked_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX schedules_due ON schedules(next_run_at) WHERE paused=0 AND next_run_at IS NOT NULL;

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  occurrence_key TEXT NOT NULL UNIQUE,
  task_version INTEGER NOT NULL DEFAULT 1,
  previous_task_state TEXT,
  assignee_id TEXT REFERENCES agents(id),
  executor_id TEXT,
  executor_kind TEXT CHECK (executor_kind IN ('agent','human')),
  capability TEXT,
  input_snapshot TEXT,
  scheduled_at TEXT NOT NULL,
  window_end_at TEXT,
  available_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued','running','retrying','blocked','awaiting_review',
    'verified_complete','failed','cancelled','missed','skipped','no_work')),
  attempts INTEGER NOT NULL DEFAULT 0,
  worker_id TEXT,
  lease_until TEXT,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  next_action TEXT,
  reviewer_id TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX runs_task_history ON runs(task_id, scheduled_at DESC);
CREATE INDEX runs_ready ON runs(available_at) WHERE state IN ('queued','retrying');
CREATE INDEX runs_expired ON runs(lease_until) WHERE state='running';
CREATE UNIQUE INDEX runs_one_active_per_task ON runs(task_id) WHERE state IN ('queued','running','retrying');

CREATE TABLE run_attempts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  attempt INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running','succeeded','blocked','failed','timed_out','cancelled','no_work')),
  worker_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error TEXT,
  UNIQUE(run_id,attempt)
);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  data TEXT NOT NULL,
  checksum TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX evidence_by_run ON evidence(run_id);
CREATE INDEX evidence_by_task ON evidence(task_id);

CREATE TABLE worker_heartbeats (
  worker_id TEXT PRIMARY KEY,
  observed_at TEXT NOT NULL
);

CREATE TABLE ledger_entries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  occurrence_key TEXT NOT NULL UNIQUE,
  action_key TEXT NOT NULL UNIQUE,
  book TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL CHECK (currency='INR'),
  occurred_at TEXT NOT NULL,
  local_timestamp TEXT NOT NULL,
  time_zone TEXT NOT NULL CHECK (time_zone='Asia/Kolkata'),
  month TEXT NOT NULL
);
CREATE INDEX ledger_entries_by_month ON ledger_entries(company_id,department_id,book,month);

CREATE TABLE ledger_monthly_totals (
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  book TEXT NOT NULL,
  month TEXT NOT NULL,
  total_paise INTEGER NOT NULL,
  entries INTEGER NOT NULL,
  PRIMARY KEY (company_id,department_id,book,month)
);

CREATE TABLE simulated_emails (
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  source_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (company_id,department_id,source_id)
);
CREATE INDEX simulated_emails_by_received ON simulated_emails(company_id,department_id,received_at,source_id);

CREATE TABLE reply_drafts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  run_id TEXT NOT NULL REFERENCES runs(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  source_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending_review' CHECK (state IN ('pending_review','approved','rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (company_id,department_id,source_id) REFERENCES simulated_emails(company_id,department_id,source_id),
  UNIQUE(company_id,department_id,source_id)
);
CREATE INDEX reply_drafts_by_task ON reply_drafts(task_id);
