-- Additive. Temporary hours never change saved specials, delivery, or regular hours.
CREATE TABLE temporary_hours (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('source','image','notice','alert')),
  state TEXT NOT NULL,
  post_id TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  mutation_token TEXT,
  observed_ms INTEGER,
  evidence_ms INTEGER,
  image_hash TEXT,
  image_hint TEXT,
  caption TEXT,
  reading_json TEXT,
  reread_json TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  held_evidence INTEGER NOT NULL DEFAULT 0 CHECK(held_evidence IN (0,1)),
  next_check_ms INTEGER,
  recovery_started_ms INTEGER,
  service_date TEXT,
  scope TEXT CHECK(scope IN ('kitchen','bar','business')),
  action TEXT CHECK(action IN ('closed','early-close','late-open','schedule','cancel')),
  opens_ms INTEGER,
  closes_ms INTEGER,
  expires_ms INTEGER,
  evidence TEXT,
  updated_ms INTEGER NOT NULL
);

CREATE INDEX temporary_hours_due ON temporary_hours(next_check_ms, id)
  WHERE kind='source' AND next_check_ms IS NOT NULL;
CREATE INDEX temporary_hours_public ON temporary_hours(expires_ms, service_date, scope)
  WHERE kind='notice' AND state IN ('active','cancelled');
CREATE INDEX temporary_hours_notice_date ON temporary_hours(service_date, scope, evidence_ms)
  WHERE kind='notice';
CREATE INDEX temporary_hours_notice_source ON temporary_hours(post_id, expires_ms)
  WHERE kind='notice';
CREATE INDEX temporary_hours_retention ON temporary_hours(updated_ms, id);
