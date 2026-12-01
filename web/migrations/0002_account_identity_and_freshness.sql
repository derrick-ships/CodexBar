-- Each account owns a single credential and a single snapshot. Legacy clients
-- sometimes stored URL-encoded ids while storing the base provider on every row.
CREATE TABLE migration_account_ids (
  old_id TEXT PRIMARY KEY,
  old_provider TEXT NOT NULL,
  new_id TEXT NOT NULL UNIQUE
);
WITH decoded AS (
  SELECT id, provider_id,
         replace(replace(id,'%3A',':'),'%3a',':') AS uri_id,
         substr(provider_id,1,instr(provider_id || ':',':')-1) AS base
  FROM vault_entries
), candidates AS (
  SELECT *, CASE WHEN uri_id = base OR substr(uri_id,1,length(base)+1) = base || ':'
                 THEN uri_id ELSE provider_id END AS candidate FROM decoded
), ranked AS (
  SELECT *, row_number() OVER (
    PARTITION BY candidate ORDER BY (id = candidate) DESC, (id = uri_id) DESC, id
  ) AS position FROM candidates
)
INSERT INTO migration_account_ids
SELECT id, provider_id, CASE WHEN position=1 THEN candidate ELSE base || ':legacy-' || lower(hex(randomblob(8))) END
FROM ranked;

-- A shared reading cannot be attributed to one of several credentials. Keep every
-- credential and let the next refresh reconstruct those cloud readings.
DELETE FROM snapshots WHERE source='cloud' AND provider_id IN (
  SELECT old_provider FROM migration_account_ids GROUP BY old_provider
  HAVING count(*)>1 OR min(new_id)<>old_provider
);
CREATE TABLE migration_vault AS SELECT * FROM vault_entries;
DELETE FROM vault_entries;
INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at)
SELECT m.new_id,m.new_id,v.label,v.kind,v.encrypted_payload,v.iv,v.updated_at
FROM migration_vault v JOIN migration_account_ids m ON m.old_id=v.id;
DROP TABLE migration_vault;
DROP TABLE migration_account_ids;
CREATE UNIQUE INDEX vault_provider_account ON vault_entries(provider_id);

ALTER TABLE snapshots ADD COLUMN last_success_at TEXT;
ALTER TABLE snapshots ADD COLUMN last_attempt_at TEXT;
ALTER TABLE snapshots ADD COLUMN measurement_kind TEXT;
ALTER TABLE snapshots ADD COLUMN currency TEXT;
UPDATE snapshots SET last_attempt_at=updated_at, last_success_at=CASE WHEN status='ok' THEN updated_at END;
-- Only legacy cloud balances with known USD semantics are eligible for aggregation.
UPDATE snapshots SET measurement_kind='balance', currency='USD'
WHERE source='cloud' AND remaining_usd IS NOT NULL AND (
 substr(provider_id,1,instr(provider_id || ':',':')-1) IN ('refuseless','openrouter','brightdata','typesafe')
 OR (substr(provider_id,1,instr(provider_id || ':',':')-1)='deepseek'
     AND upper(json_extract(CASE WHEN json_valid(details_json) THEN details_json END,'$.currency'))='USD')
);
CREATE TABLE oauth_renewal_leases (entry_id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires_at INTEGER NOT NULL);

-- Old provider readers put non-USD credits and display-only budgets in the USD
-- field. Keep the original provider detail visible while new readings arrive.
UPDATE snapshots SET remaining_usd=NULL,limit_usd=NULL,remaining_percent=NULL,
 measurement_kind='balance',currency=upper(json_extract(CASE WHEN json_valid(details_json) THEN details_json END,'$.currency'))
WHERE source='cloud' AND substr(provider_id,1,instr(provider_id || ':',':')-1)='deepseek'
 AND upper(coalesce(json_extract(CASE WHEN json_valid(details_json) THEN details_json END,'$.currency'),''))<>'USD';
UPDATE snapshots SET remaining_usd=NULL,remaining_percent=NULL,measurement_kind='configured',currency='USD'
WHERE source='cloud' AND (substr(provider_id,1,instr(provider_id || ':',':')-1)='gemini'
 OR (substr(provider_id,1,instr(provider_id || ':',':')-1)='higgsfield'
 AND json_extract(CASE WHEN json_valid(details_json) THEN details_json END,'$.source')='configured'));
