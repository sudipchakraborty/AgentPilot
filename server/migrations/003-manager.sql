CREATE TABLE manager_proposals (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  CHECK (payload IS NOT NULL OR consumed_at IS NOT NULL)
);

CREATE INDEX manager_proposals_expiry ON manager_proposals(expires_at);
