# State-Machine Audit

Six implicit state machines drive UsageBox (Swift app + Cloudflare Worker + PWA).
Each one was reverse-engineered from code, then rated for how much an explicit
FSM would buy. `SM-A` and `SM-B` are now explicit; the rest still carry implicit
state.

## SM-A: App Shell (PWA)

**Where**: `web/app/src/lib/state.ts` (pure), `web/app/src/main.ts` (effects).

**States**: `gate(error)`, `dashboard`, `templates`, `template-form(template,
form, editing)`, `connect-mac(template, connect)`, `settings`, `error(message)`.

**Key transitions**:
- `OPEN_TEMPLATES` (the `+` button) -> `templates`, from ANY signed-in screen.
- `PICK_TEMPLATE(plan)` -> `connect-mac`; `PICK_TEMPLATE(api)` -> `template-form`.
- `UNAUTH_401` / `SIGN_OUT` -> `gate`, atomically clearing `dashboard`,
  `settings`, `settingsLoaded`, `newSecret`, and the localStorage dashboard cache.
- `LOADED` -> `dashboard`; `LOAD_FAILED` -> `dashboard` if cached, else `error`.

**Invariants**: a form screen always owns its template (no nullable sibling);
the dashboard renders provider cards when `snapshots.length > 0` and the
thumb-zone grid when `0`.

**Bugs found**:
1. `+` mapped to `view = 'dashboard'`, so with providers present the tap did
   nothing visible and the grid was unreachable except through settings.
2. `template-form` / `connect-mac` were gated on nullable `template` / `connect`
   payloads; a null payload silently fell through to the dashboard.
3. Sign-out reset `phase` but left `view`, `template`, and `connect` stale, so
   the next session could boot into a dead sheet.

**Fixes**: `reduceState(state, event)` is the only transition function; the
`templates` state renders the full Plans + APIs grid with a Back control.
Highest TLA+ value in the pair: the auth reset is the one atomicity property
worth machine-checking.

## SM-B: Service Worker cache lifecycle

**Where**: `web/app/public/sw.js`.

**States**: `unregistered` -> `installing` -> `waiting` -> `activating` ->
`active`; per-cache: `empty`, `populated`, `pruned`.

**Invariants**: `/api/*` is never stored; only `SHELL_CACHE` and
`IMMUTABLE_CACHE` survive `activate`; a navigation response is always fresh or
explicitly offline.

**Bugs found**:
1. Navigation used stale-while-revalidate, so an iPhone reopening the PWA got
   the previous deploy on the first load and only the second reload served the
   new one.
2. Cache names were never versioned in a way that pruned old builds, so stale
   `v1` shells outlived the deploy that replaced them.
3. Immutable caching covered accidental same-origin paths via the fallback
   branch, letting stale non-asset responses accumulate.

**Fixes**: `usagebox-shell-v3` / `usagebox-assets-v3`, `skipWaiting` on install,
delete-everything-else on activate, network-first navigation with offline-only
cache fallback.

## SM-C: Worker OAuth / session

**Where**: `web/src/worker/auth.ts`, `session()` gate in `index.ts`.

**States**: `anonymous`, `oauth-pending(state cookie)`, `authenticated(session
cookie)`, `expired`, `forbidden`.

**Transitions**: `GET /auth/github` sets `oauth_state` (10 min) and redirects;
`callback` verifies `state === cookie`, exchanges the code, checks the GitHub
login allowlist, mints a 30-day session hash; every error exit clears
`oauth_state`; `logout` deletes the row and expires the cookie.

**Bugs found**:
1. A parallel callback with the same `state` could race the row insert; the
   `oauth_state` cookie is not single-use server-side (only client-side), so two
   tabs can both complete.
2. Expired sessions are only filtered at read time (`expires_at > now`); rows
   accumulate forever.

**Fixes (priority)**: consume `oauth_state` into a short-lived D1 row and delete
it on callback; a scheduled cleanup for expired sessions.

## SM-D: Cloud snapshot precedence

**Where**: `web/src/worker/types.ts` (`saveSnapshot`), `refresh.ts`,
`index.ts` `/api/sync`.

**States**: per `provider_id`, `empty` -> `mac` or `cloud`, with status
`ok | error | stale`.

**Invariants**: one row per provider; a write wins only when
`excluded.updated_at >= snapshots.updated_at`; a failed cloud refresh preserves
the last-good numbers but flips status to `error`.

**Bugs found**:
1. Mac and cloud share a row, so a Mac sync of an older figure can overwrite a
   newer cloud figure whenever the clock skews (the tie `>=` favors whichever
   writer arrives last).
2. `preserveLastGood` copies stale numbers onto an `error` snapshot, so the
   dashboard can show plausible-but-old values; the UI only distinguishes this
   by the status dot.

**Fixes (priority)**: key snapshots by `(provider_id, source)` with an explicit
precedence rule (newest `updated_at` wins, mac beats cloud on ties), and surface
`last_good_at` so the UI can mark stale data honestly. A TLA+ model of the
two-writer case is the second-best candidate after SM-A.

## SM-E: PWASyncBridge

**Where**: `Sources/CodexBar/CloudSync/PWASyncBridge.swift`.

**States**: `disabled`, `idle`, `debouncing`, `syncing`, `backoff(n)`,
`failed(terminal)`.

**Transitions**: snapshot change -> `debouncing` (2 s) -> `syncing`;
retryable error -> `backoff(n)` with `1 s * 2^(n-1)` for up to 3 retries;
`401/403`/`notConfigured`/`invalidResponse` -> terminal, no retry.

**Bugs found**:
1. The debounce task and the in-flight push share `pendingSnapshots`, so a
   change arriving mid-retry is only picked up by the next debounce, not the
   current send.
2. `isRetryable` treats every `5xx` as retryable, including a permanent
   misconfiguration surfaced as 500.

**Fixes (priority)**: snapshot `pendingSnapshots` into the push before awaiting,
and only retry on `>= 500` plus a bounded total deadline.

## SM-F: WebLogin credential tiers

**Where**: `Sources/CodexBar/WebLogin/WebLoginSessionStore.swift`,
`WebLoginProviderCatalog.swift`.

**States**: credential source `apiKeyOrOAuth` > `inAppSession` >
`browserCookies`, resolved per provider from live settings.

**Invariants**: `manual` cookie source is required for a saved header to count as
the in-app session; returning to `auto` makes browser cookies win again; cookie
headers filter to allowed domains, drop expired cookies, and dedupe by name
keeping the last value.

**Bugs found**:
1. Priority is recomputed ad hoc in several call sites rather than read from one
   resolved value, so a settings flip mid-session can present a stale tier.
2. Domain matching allows subdomains but not the reverse (a parent-domain cookie
   for a provider whose allowed list names the child host is dropped).

**Fixes (priority)**: resolve the tier once per sheet presentation and pass it
down; extend `matchesDomain` to an explicit allow rule per catalog entry.

## Where explicit FSM / TLA+ helps most

1. **SM-A**: atomic auth reset and the `+` reachability are exactly the class of
   bug a small TLA+ model catches for free; the reducer is now pure and testable.
2. **SM-D**: the two-writer precedence rule needs a model with a clock-skew
   adversary; this is the highest-value remaining formalization.
3. **SM-B**: an explicit state machine is enough; no TLA+ needed once the cache
   names are versioned and navigation is network-first.
4. **SM-C, SM-E, SM-F**: make the states explicit in code (typed enums and one
   transition function each) before reaching for formal methods.
