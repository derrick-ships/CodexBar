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
