CREATE TABLE sessions (id TEXT PRIMARY KEY, github_login TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE vault_entries (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, label TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('api_key','openai_budget','custom_endpoint')), encrypted_payload TEXT NOT NULL, iv TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE device_tokens (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, last_seen_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE snapshots (provider_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('mac','cloud')), status TEXT NOT NULL CHECK(status IN ('ok','error','stale')), primary_label TEXT, remaining_usd REAL, limit_usd REAL, remaining_percent REAL, reset_at TEXT, details_json TEXT, updated_at TEXT NOT NULL);
CREATE TABLE sync_metadata (source TEXT PRIMARY KEY, updated_at TEXT NOT NULL);
