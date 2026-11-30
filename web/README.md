# CodexBar web backend

This directory contains the Cloudflare Worker and D1 backend. The `app/` directory is reserved for the frontend; requests under `/api/` reach the Worker first.

Create a D1 database, replace the `database_id` placeholder in `wrangler.toml`, and apply the migration with `wrangler d1 migrations apply codexbar --remote`. Configure the GitHub OAuth app callback as `https://YOUR_HOST/api/auth/github/callback`. Set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `VAULT_MASTER_KEY` as Worker secrets. The master key must be a base64-encoded, random 32-byte key. Keep a secure backup: changing it makes existing vault entries unreadable. Set `ALLOWED_GITHUB_LOGIN` if the authorized account is not `derrick-ships`. Deploy with Wrangler after configuring the frontend assets.

Vault writes use `{ "provider_id", "label", "kind", "config" }`. For `api_key`, `config` contains `secret`. For `openai_budget`, it contains `monthlyBudgetUSD`, `resetDayOfMonth`, and `adminApiKey`. For `custom_endpoint`, it contains `url`, `authHeader`, `authPrefix`, `secret`, `remainingPath`, `limitPath`, and `resetAtPath`. Paths use dot-separated JSON keys. Custom endpoints must use HTTPS.

A device token is returned only when created. Mac sync accepts an array of snapshots with `provider_id`, `display_name`, `status`, and optional normalized fields from the snapshots schema. The server assigns the source and update time. Billing cycle boundaries are UTC and reset days beyond the end of a month are clamped to that month's final day.

Run `npm test` and `npx tsc --noEmit` from this directory. No live provider calls are needed for tests.
