CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  manager_id TEXT NOT NULL UNIQUE,
  manager_name TEXT NOT NULL DEFAULT 'Office Manager',
  manager_instructions TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE departments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT REFERENCES departments(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK(role IN ('owner','admin','manager','lead','viewer','auditor')),
  password_hash TEXT,
  UNIQUE(company_id, email)
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);
CREATE TABLE agents (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  capabilities TEXT NOT NULL DEFAULT '[]',
  instructions TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT 'available',
  enabled INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT NOT NULL REFERENCES departments(id),
  agent_id TEXT REFERENCES agents(id),
  requester_id TEXT NOT NULL REFERENCES users(id),
  owner_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  inputs TEXT NOT NULL DEFAULT '{}',
  acceptance TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal',
  capability TEXT NOT NULL DEFAULT 'manual',
  budget_seconds INTEGER NOT NULL DEFAULT 60,
  due_at TEXT,
  assigned_at TEXT,
  state TEXT NOT NULL,
  approved_at TEXT,
  version INTEGER NOT NULL,
  dependencies TEXT NOT NULL DEFAULT '[]',
  output_requirements TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE task_versions (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  version INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id,version)
);
CREATE TABLE handovers (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  from_agent_id TEXT REFERENCES agents(id),
  to_agent_id TEXT NOT NULL REFERENCES agents(id),
  completed TEXT NOT NULL,
  remaining TEXT NOT NULL,
  blockers TEXT NOT NULL,
  original_prompt TEXT NOT NULL,
  evidence_ids TEXT NOT NULL,
  actor_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  run_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  checksum TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  department_id TEXT REFERENCES departments(id),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  at TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL
);
CREATE TABLE notification_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  events TEXT NOT NULL,
  recipient_ids TEXT NOT NULL
);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  recipient_id TEXT NOT NULL REFERENCES users(id),
  event TEXT NOT NULL,
  event_key TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT,
  UNIQUE(recipient_id,event_key)
);
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL UNIQUE REFERENCES notifications(id),
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TEXT NOT NULL,
  lease_token TEXT,
  lease_until TEXT,
  sent_at TEXT,
  error TEXT
);
CREATE INDEX department_scope ON departments(company_id,archived);
CREATE INDEX agents_scope ON agents(company_id,department_id,archived);
CREATE INDEX tasks_scope ON tasks(company_id,department_id);
CREATE INDEX audit_scope ON audit(company_id,department_id,at);
CREATE INDEX outbox_ready ON outbox(state,available_at);
