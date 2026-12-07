# UsageBox

UsageBox serves the dashboard PWA and its API from one Cloudflare Worker. The Worker reads encrypted account credentials and usage snapshots from D1. A paired Mac can upload local readings with a device token.

## Run locally

From this directory, run `npm ci`, `npm run typecheck`, `npm test` and `npm run build`. The build generates the service worker's versioned offline document and asset checksums. Wrangler serves the production bundle and API together. For frontend development the Vite server proxies API traffic to a local Worker on port 8787.

## Database and deployment

Apply the numbered migrations in order. For a local rehearsal use `npx wrangler d1 migrations apply codexbar --local` and start `npx wrangler dev --local`. Use a separate persistent data directory for disposable fixtures. Set the GitHub OAuth callback to `https://YOUR_HOST/api/auth/github/callback`.

Before upgrading an existing remote deployment, export its D1 database to private storage and confirm the backup can be restored in isolation. It contains encrypted credentials, session and device metadata. Migration 0002 gives each credential an independent account ID. A collision keeps both credentials. Shared cloud readings with ambiguous ownership are discarded and rebuilt on refresh. Deploy the matching Worker, web assets and database schema together. Reverting this migration requires restoring the pre-upgrade database with the prior Worker version.

The Worker uses `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and a base64-encoded random 32-byte `VAULT_MASTER_KEY`. Keep the vault master key in private backup. Configure `ALLOWED_GITHUB_LOGIN` for the intended owner. After explicitly selecting the remote database and Worker, use `npx wrangler d1 migrations apply codexbar --remote` followed by `npm run deploy`.

## Account and sync contracts

Vault entries accept `provider_id`, `label`, `kind` and `config`. Use the same stable account ID in the vault URL and `provider_id`, encode the path component once, and send `If-None-Match: *` to create or `If-Match: *` to edit. Authentication secrets are write-only.

Mac sync accepts an array of up to 500 snapshots under a device bearer token. An optional `observed_at` records the original reading time. Typed readings distinguish measured cash balances, budget headroom, configured values, credits and quotas. Only fresh, successful, measured USD balances contribute to the verified total. Device contact and successful measurement are tracked separately. The local collector's fixture tests run with `node --test ../Scripts/test_usagebox_mac_sync.mjs`.

## OpenAI API rate limits

Cron, `POST /api/refresh` and `PUT /api/vault/:id?refresh=1` share one durable cooldown per OpenAI account (10 minutes after a success) and one in-flight request per organization, persisted in D1 (`openai_api_state`, `openai_api_leases`, `openai_api_scopes`, migration 0003). An OpenAI entry's `config.organizationId` (`org-...`) is the trusted org; accounts without one share a single conservative slot rather than guessing. A 429 is classified from its body: quota/billing codes are never re-sent and surface an actionable message, throttles are deferred to a persisted next attempt (never a Worker sleep), and a positive `Retry-After` seconds or HTTP-date is honoured in full as a minimum (a hint over 24h is not shortened). A server hint for a known org also gates the org's other accounts at lease acquisition; an unknown org keeps only its own account hint. The cooldown/hint check is atomic with the lease claim, and every state/snapshot write is conditioned on the attempt still owning an unexpired lease with an unchanged credential, so a response that arrives after a key rotation, delete or takeover writes nothing. See `src/worker/openai-limits.ts` and OpenAI's [rate-limit](https://developers.openai.com/api/docs/guides/rate-limits) and [error-code](https://developers.openai.com/api/docs/error-codes) guides.
