-- OpenAI API rate-limit coordination (see src/worker/openai-limits.ts).
--
-- `openai_api_state` persists one account's next-attempt time and its backoff
-- streak, so a 429 or a successful poll is a durable cross-request cooldown
-- rather than a module-local lock. Times are epoch milliseconds.
-- `server_retry_at` keeps a server-directed Retry-After that a credential change
-- is not allowed to erase; `next_attempt_at` is whatever currently gates a call.
CREATE TABLE openai_api_state (
  account_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  server_retry_at INTEGER,
  failure_streak INTEGER NOT NULL DEFAULT 0,
  last_outcome TEXT NOT NULL,
  last_note TEXT,
  updated_at TEXT NOT NULL
);

-- `openai_api_scopes` holds the server-directed Retry-After for a *known*
-- organization, so a 429 issued to one account of that organization gates the
-- rest of it too. Unknown organizations never write here and stay independent.
CREATE TABLE openai_api_scopes (
  scope TEXT PRIMARY KEY,
  retry_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

-- `openai_api_leases` is the one-in-flight slot per organization scope. A
-- Worker that terminates mid-fetch leaves an expired row that another isolate
-- may replace; a stale writer only ever releases its own owner. The expiry is
-- checked in every state/snapshot write so a superseded attempt persists nothing.
CREATE TABLE openai_api_leases (
  scope TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
