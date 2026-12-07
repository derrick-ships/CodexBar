#!/usr/bin/env node
// UsageBox Mac sync — collects live Plan usage from this Mac's residential IP and
// pushes it to the UsageBox Worker (`POST /api/sync`). Node 24, ZERO dependencies.
//
// Config: env or ~/.config/usagebox/sync.json
//   { "workerUrl": "https://codexbar-web.derrickserna-ca.workers.dev",
//     "tokenFile": "~/.config/usagebox/sync-token" }
// Optional accountIds in sync.json associate a local CLI profile with an exact dashboard
// account, e.g. {"accountIds":{"codex":"codex:work"}}. Bind only a CLI profile dedicated
// to that account and change this setting when switching profiles. Omitted entries use
// the existing bare provider ID. No heuristic links accounts by their display names.
// Env overrides: USAGEBOX_WORKER_URL, USAGEBOX_SYNC_TOKEN_FILE, USAGEBOX_SYNC_TOKEN.
//
// Optional API-key providers: ~/.config/usagebox/provider-keys.json (env override
// USAGEBOX_PROVIDER_KEYS_FILE) is a JSON array of
//   { "id": "apify:prim_citizen", "provider": "apify", "display_name": "Apify · prim_citizen",
//     "secret": "...", "extras": {} }
// Each entry syncs straight to the dashboard as its own provider. Secrets are only ever
// sent as request headers; they are never logged, echoed, or placed in an error message.
//
// This script never prints a token, cookie, key, or header. The only stdout line names
// each provider and whether it synced.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
const runFile = promisify(execFile);
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter as pathDelimiter, dirname, join } from "node:path";

const DEFAULT_WORKER_URL = "https://codexbar-web.derrickserna-ca.workers.dev";
const DEFAULT_TOKEN_FILE = "~/.config/usagebox/sync-token";
const DEFAULT_CONFIG_FILE = "~/.config/usagebox/sync.json";
const DEFAULT_PROVIDER_KEYS_FILE = "~/.config/usagebox/provider-keys.json";
const TIMEOUT_MS = 15_000;

// Claude Plan OAuth — refresh when the access token is expired/expiring, or when the
// usage endpoint answers 401. Refreshed tokens live in our own 0600 cache file so a
// 24/7 launchd sync never has to modify Claude Code's Keychain entry.
const CLAUDE_KEYCHAIN_SERVICE = "Claude Code-credentials";
const CLAUDE_OAUTH_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
const CLAUDE_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_CACHE_FILE = "~/.config/usagebox/claude-oauth.json";
const CLAUDE_PLATFORM_BASE = "https://platform.claude.com";
const CLAUDE_PLATFORM_SESSION_FILE = "~/.config/usagebox/claude-platform-session";
const CLAUDE_EXPIRY_SKEW_MS = 5 * 60 * 1000;
const MAX_RETRIES = 2;

const expandHome = (value) => (value.startsWith("~/") ? join(homedir(), value.slice(2)) : value);
const readJson = (file) => JSON.parse(readFileSync(expandHome(file), "utf8"));
const numeric = (value) =>
  typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
const percentLeft = (used) => {
  const n = numeric(used);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, 100 - n)) : null;
};
const leftLabel = (percent) => (percent === null ? null : `${Math.round(percent)}% left`);
const parseTimestampMs = (value) => {
  if (value === null || value === undefined || value === "") return NaN;
  return typeof value === "number" ? (value > 10_000_000_000 ? value : value * 1000) : Date.parse(value);
};
const isoDate = (value) => {
  const ms = parseTimestampMs(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
// `agy` reports Unix epoch 0 (`1970-01-01T00:00:00Z`) for untouched windows; treat <= 0 as no scheduled reset.
const positiveIsoDate = (value) => {
  const ms = parseTimestampMs(value);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
};
const VALID_EMAIL = /^[^\s@]+@[^\s@]+$/;
const validEmail = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 && trimmed.length <= 254 && VALID_EMAIL.test(trimmed) ? trimmed : null;
};
const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);

// Only local, application-authored messages may enter the remote dashboard or launchd log.
class SyncError extends Error {}
function safeMessage(error) {
  if (error instanceof SyncError) return error.message;
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "Timed out";
  if (error?.code === "ENOENT") return "Local credentials or CLI unavailable";
  return "Collection or transport failed";
}

function requestDeadline(signal) {
  return AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
}

function limitingWindow(short, week, field, provider) {
  const candidates = [
    [short, "5h limit"],
    [week, "Weekly limit"],
  ]
    .map(([window, label]) => ({ window, label, remaining: percentLeft(window?.[field]) }))
    .filter((item) => item.remaining !== null);
  if (!candidates.length) throw new SyncError(provider + " had no numeric quota window");
  return candidates.reduce((a, b) => (a.remaining <= b.remaining ? a : b));
}

function loadConfig() {
  const configPath = expandHome(process.env.USAGEBOX_CONFIG ?? DEFAULT_CONFIG_FILE);
  let file = {};
  if (existsSync(configPath)) {
    try {
      file = object(readJson(configPath)) ?? {};
    } catch {
      throw new SyncError("Invalid sync config JSON");
    }
  }
  const workerUrl = String(process.env.USAGEBOX_WORKER_URL ?? file.workerUrl ?? DEFAULT_WORKER_URL).replace(/\/+$/, "");
  const tokenFile = expandHome(String(process.env.USAGEBOX_SYNC_TOKEN_FILE ?? file.tokenFile ?? DEFAULT_TOKEN_FILE));
  let token = String(process.env.USAGEBOX_SYNC_TOKEN ?? "").trim();
  if (!token) {
    if (!existsSync(tokenFile)) throw new SyncError("Sync token file unavailable");
    token = readFileSync(tokenFile, "utf8").trim();
  }
  if (!token) throw new SyncError("sync token is empty");
  return {
    workerUrl,
    token,
    accountIds: file.accountIds,
    antigravityAccounts: normalizeAntigravityAccounts(file.antigravityAccounts),
  };
}

async function getJson(url, headers, label, signal) {
  const response = await fetch(url, { headers, signal: requestDeadline(signal) });
  if (!response.ok) throw new SyncError(`${label}: HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new SyncError(`${label}: response was not JSON`);
  }
}

// ChatGPT Plan — ~/.codex/auth.json tokens, `/backend-api/wham/usage` rate-limit windows.
async function collectCodex(signal) {
  const auth = object(readJson("~/.codex/auth.json"));
  const tokens = object(auth?.tokens);
  const token = typeof tokens?.access_token === "string" ? tokens.access_token : "";
  if (!token) throw new SyncError("no access token in ~/.codex/auth.json");
  const accountId = typeof tokens?.account_id === "string" ? tokens.account_id : null;
  const root =
    object(
      await getJson(
        "https://chatgpt.com/backend-api/wham/usage",
        {
          Authorization: `Bearer ${token}`,
          ...(accountId ? { "ChatGPT-Account-Id": accountId } : {}),
          "User-Agent": "CodexBar",
          Accept: "application/json",
        },
        "ChatGPT usage",
        signal,
      ),
    ) ?? {};
  return codexSnapshot(root);
}

export function codexSnapshot(root) {
  const limits = object(root.rate_limit);
  const primary = object(limits?.primary_window),
    secondary = object(limits?.secondary_window);
  const { window, label, remaining: percent } = limitingWindow(primary, secondary, "used_percent", "ChatGPT");
  return {
    provider_id: "codex",
    display_name: "ChatGPT Plan",
    status: "ok",
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(window.reset_at),
    details_json: JSON.stringify({
      plan: typeof root.plan_type === "string" ? root.plan_type : null,
      window: label,
      primary_used: numeric(primary?.used_percent),
      secondary_used: numeric(secondary?.used_percent),
    }),
  };
}

// Claude Plan — macOS Keychain "Claude Code-credentials" (or ~/.claude/.credentials.json),
// plus our own refreshed-token cache. Only the matching {accessToken, refreshToken,
// expiresAt} fields are ever read or returned; nothing here is logged.
const claudeOauth = (root) => {
  const oauth = object(object(root)?.claudeAiOauth);
  if (!oauth) return null;
  return {
    accessToken: typeof oauth.accessToken === "string" ? oauth.accessToken : "",
    refreshToken: typeof oauth.refreshToken === "string" ? oauth.refreshToken : "",
    expiresAt: Number.isFinite(Number(oauth.expiresAt)) ? Number(oauth.expiresAt) : 0,
    refreshTokenExpiresAt: Number.isFinite(Number(oauth.refreshTokenExpiresAt))
      ? Number(oauth.refreshTokenExpiresAt)
      : 0,
  };
};

async function readClaudeKeychain(signal) {
  try {
    const { stdout: raw } = await runFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", CLAUDE_KEYCHAIN_SERVICE, "-w"],
      { encoding: "utf8", timeout: 4000, signal, killSignal: "SIGKILL" },
    );
    return claudeOauth(JSON.parse(raw));
  } catch {
    return null;
  }
}

function readClaudeCache() {
  try {
    return claudeOauth(readJson(CLAUDE_CACHE_FILE));
  } catch {
    return null;
  }
}

// Persist refreshed tokens atomically to a 0600 file. This never touches the Keychain.
function writeClaudeCache(oauth) {
  const file = expandHome(CLAUDE_CACHE_FILE);
  const payload = JSON.stringify({
    claudeAiOauth: {
      accessToken: oauth.accessToken,
      refreshToken: oauth.refreshToken,
      expiresAt: oauth.expiresAt,
      ...(oauth.refreshTokenExpiresAt ? { refreshTokenExpiresAt: oauth.refreshTokenExpiresAt } : {}),
    },
  });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, payload, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* best effort */
  }
}

// Prefer whichever token set is further from expiry: an expired cache must never
// shadow a still-valid Keychain token, and a cache refreshed by this script must
// beat a Keychain entry that Claude Code has not rewritten yet.
const laterExpiry = (a, b) => (a && b ? (a.expiresAt >= b.expiresAt ? a : b) : (a ?? b));

function readClaudeCredentialsFile() {
  try {
    return claudeOauth(readJson("~/.claude/.credentials.json"));
  } catch {
    return null;
  }
}

// Candidates in preference order; the first still-valid one wins, so a stale cache
// with a bogus future `expiresAt` can never shadow a fresh Keychain token. Only when
// nothing is still valid do we fall back to the candidate that expires latest (its
// refresh_token is the best hope).
async function claudeCredentials(signal) {
  const candidates = [await readClaudeKeychain(signal), readClaudeCache(), readClaudeCredentialsFile()].filter(
    (candidate) => candidate?.accessToken,
  );
  const now = Date.now();
  const credentials =
    candidates.find((candidate) => !candidate.expiresAt || candidate.expiresAt > now) ??
    candidates.reduce((best, candidate) => laterExpiry(best, candidate), null);
  if (!credentials || !credentials.accessToken) {
    throw new SyncError(
      "no Claude credentials in Keychain, ~/.config/usagebox/claude-oauth.json, or ~/.claude/.credentials.json",
    );
  }
  return credentials;
}

async function refreshClaudeToken(credentials, signal) {
  const refreshToken = credentials.refreshToken;
  if (!refreshToken)
    throw new SyncError("Claude access token expired and no refresh_token is available — run `claude login`");
  if (credentials.refreshTokenExpiresAt && credentials.refreshTokenExpiresAt <= Date.now()) {
    throw new SyncError("Claude refresh_token expired — run `claude login`");
  }
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: CLAUDE_OAUTH_CLIENT_ID,
  });
  const response = await fetch(CLAUDE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
    signal: requestDeadline(signal),
  });
  if (!response.ok) throw new SyncError(`Claude token refresh failed (HTTP ${response.status})`);
  let body;
  try {
    body = object(await response.json());
  } catch {
    throw new SyncError("Claude token refresh was not JSON");
  }
  const accessToken = typeof body?.access_token === "string" ? body.access_token : "";
  if (!accessToken) throw new SyncError("Claude token refresh had no access_token");
  const expiresIn = Number(body.expires_in);
  const next = {
    accessToken,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : refreshToken,
    expiresAt:
      Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : Date.now() + 8 * 60 * 60 * 1000,
    refreshTokenExpiresAt:
      typeof body.refresh_token_expires_in === "number" && body.refresh_token_expires_in > 0
        ? Date.now() + body.refresh_token_expires_in * 1000
        : credentials.refreshTokenExpiresAt,
  };
  try {
    writeClaudeCache(next);
  } catch {
    /* sync still works with the in-memory token */
  }
  return next;
}

async function fetchClaudeUsage(accessToken, signal) {
  const response = await fetch(CLAUDE_USAGE_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "anthropic-beta": "oauth-2025-04-20",
      "User-Agent": "claude-cli/2.1 (external, cli)",
      Accept: "application/json",
    },
    signal: requestDeadline(signal),
  });
  return response;
}

async function collectClaude(signal) {
  let credentials = await claudeCredentials(signal);
  // Refresh up-front only when the token is already expired/expiring; a 401 below
  // still triggers a refresh, so clock skew cannot strand the sync.
  if (
    credentials.refreshToken &&
    credentials.expiresAt &&
    credentials.expiresAt - CLAUDE_EXPIRY_SKEW_MS <= Date.now()
  ) {
    credentials = await refreshClaudeToken(credentials, signal);
  }
  let response = await fetchClaudeUsage(credentials.accessToken, signal);
  let attempts = 0;
  while (response.status === 401 && credentials.refreshToken && attempts < MAX_RETRIES) {
    attempts += 1;
    credentials = await refreshClaudeToken(credentials, signal);
    response = await fetchClaudeUsage(credentials.accessToken, signal);
  }
  if (!response.ok) throw new SyncError(`Claude usage: HTTP ${response.status}`);
  let root;
  try {
    root = object(await response.json()) ?? {};
  } catch {
    throw new SyncError("Claude usage: response was not JSON");
  }
  return claudeSnapshot(root);
}

export function claudeSnapshot(root) {
  const fiveHour = object(root.five_hour),
    sevenDay = object(root.seven_day);
  const { window, label, remaining: percent } = limitingWindow(fiveHour, sevenDay, "utilization", "Claude");
  return {
    provider_id: "claude",
    display_name: "Claude Plan",
    status: "ok",
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(window.resets_at),
    details_json: JSON.stringify({
      plan: "Claude",
      window: label,
      five_hour_left: fiveHour ? percentLeft(fiveHour.utilization) : null,
      seven_day_left: sevenDay ? percentLeft(sevenDay.utilization) : null,
    }),
  };
}

// Grok Plan — ~/.grok/auth.json bearer token, CLI proxy credit usage.
function grokToken() {
  const auth = object(readJson("~/.grok/auth.json")) ?? {};
  const direct = [auth.access_token, auth.key, object(auth.tokens)?.access_token, object(auth.tokens)?.key];
  const found = direct.find((value) => typeof value === "string" && value);
  if (found) return found;
  // Some builds store a map of accounts keyed by id; take the first bearer-looking value.
  for (const entry of Object.values(auth)) {
    const row = object(entry);
    const candidate = row?.access_token ?? row?.key;
    if (typeof candidate === "string" && candidate) return candidate;
  }
  throw new SyncError("no bearer token in ~/.grok/auth.json");
}

async function collectGrok(signal) {
  const body =
    object(
      await getJson(
        "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
        {
          Authorization: `Bearer ${grokToken()}`,
          "x-xai-token-auth": "xai-grok-cli",
          "User-Agent": "CodexBar",
          Accept: "application/json",
        },
        "Grok billing",
        signal,
      ),
    ) ?? {};
  const billing = object(body.config) ?? body;
  // An expired local credential is the common cause of a silent drop: surface it as
  // an actionable status instead of a bare "no creditUsagePercent".
  const expires = isoDate(billing.expires_at ?? billing.expiresAt ?? object(billing.token)?.expires_at);
  if (expires && Date.parse(expires) <= Date.now()) throw new SyncError("expired — run grok login");
  const percentUsed = numeric(billing.creditUsagePercent);
  let used = Number.isFinite(percentUsed) ? percentUsed : null;
  // Newer payloads report on-demand usage as a used/cap pair instead of a percentage.
  if (used === null) {
    const onDemandUsed = numeric(object(billing.onDemandUsed)?.val);
    const onDemandCap = numeric(object(billing.onDemandCap)?.val);
    if (Number.isFinite(onDemandUsed) && Number.isFinite(onDemandCap) && onDemandCap > 0)
      used = (onDemandUsed / onDemandCap) * 100;
  }
  if (used === null) throw new SyncError("no creditUsagePercent or onDemandUsed/onDemandCap");
  const percent = percentLeft(used);
  return {
    provider_id: "grok",
    display_name: "Grok Plan",
    status: "ok",
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(billing.billingPeriodEnd ?? object(billing.currentPeriod)?.end),
    details_json: JSON.stringify({
      plan: typeof billing.subscriptionTier === "string" ? billing.subscriptionTier : "Grok",
      window: "Weekly limit",
      ...(expires ? { expires_at: expires } : {}),
    }),
  };
}

// Antigravity — `agy usage --json` (v1.5.22+) with fallback to `agy -p /usage --output-format json`
// (v1.5.21). Auto-update is disabled so a background upgrade can never hang or re-exec the CLI
// mid-collection. Fail soft. launchd runs with a minimal PATH, so probe the usual install dirs directly.
const ANTIGRAVITY_WINDOW_ORDER = { "5h": 0, session: 0, weekly: 1, monthly: 2 };
const ANTIGRAVITY_WINDOW_LABELS = { "5h": "5-hour", session: "5-hour", weekly: "Weekly", monthly: "Monthly" };
let agyUsesPrintUsage = false;

const isExecutable = (file) => {
  try {
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
};

function findAgy() {
  const home = homedir();
  const candidates = [
    ...String(process.env.PATH ?? "")
      .split(pathDelimiter)
      .filter(Boolean)
      .map((dir) => join(dir, "agy")),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    join(home, ".local/bin/agy"),
    join(home, ".antigravity/bin/agy"),
  ];
  return candidates.find(isExecutable) ?? null;
}

export function antigravityUsageEnv(homeDir, baseEnv = process.env) {
  const env = { ...baseEnv, AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
  if (homeDir) {
    env.HOME = homeDir;
    env.USERPROFILE = homeDir;
    env.SSH_CONNECTION = baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0";
    env.AGY_ACP_FORCE_FILE_STORAGE = "1";
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  }
  return env;
}

export function syncT3AntigravityToken(homeDir, t3InstanceId, t3StateDir = "~/.t3/userdata") {
  if (!homeDir || !t3InstanceId) return false;
  const hash = createHash("sha256").update(t3InstanceId).digest("hex");
  const src = join(expandHome(t3StateDir), "providers", "antigravity", hash, "antigravity-acp", "antigravity-oauth-token");
  if (!existsSync(src)) return false;
  const dst = join(expandHome(homeDir), ".gemini", "antigravity-cli", "antigravity-oauth-token");
  if (existsSync(dst) && statSync(src).mtimeMs <= statSync(dst).mtimeMs) return false;
  mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
  const temp = `${dst}.${process.pid}.tmp`;
  writeFileSync(temp, readFileSync(src), { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, dst);
  try {
    chmodSync(dst, 0o600);
  } catch {
    /* best effort */
  }
  return true;
}

function readAntigravityAccountEmail(homeDir) {
  try {
    const tokenPath = join(expandHome(homeDir), ".gemini", "antigravity-cli", "antigravity-oauth-token");
    const parsed = object(JSON.parse(readFileSync(tokenPath, "utf8")));
    return validEmail(parsed?.id_token_email);
  } catch {
    return null;
  }
}

async function execAgyArgs(agy, args, signal, homeDir) {
  const execOpts = {
    encoding: "utf8",
    timeout: 25_000,
    signal,
    killSignal: "SIGKILL",
    env: antigravityUsageEnv(homeDir),
    ...(homeDir ? { cwd: homeDir } : {}),
  };
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const { stdout } = await runFile(agy, args, execOpts);
      return stdout;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      lastError = error;
      // A non-zero exit with output means the CLI answered and refused; only
      // transient spawn/timeout failures are worth another attempt.
      const transient =
        typeof error?.signal === "string" ||
        error?.code === "ETIMEDOUT" ||
        error?.code === "ETXTBSY" ||
        error?.code === "EAGAIN";
      if (!transient) break;
    }
  }
  throw lastError;
}

// `agy` occasionally stalls for >10s on a cold start (observed ETIMEDOUT under
// concurrent spawn), so allow a longer window and retry at most MAX_RETRIES times.
async function runAgy(agy, signal, options = {}) {
  const homeDir = options.homeDir ?? null;
  const invocations = agyUsesPrintUsage
    ? [["-p", "/usage", "--output-format", "json"]]
    : [
        ["usage", "--json"],
        ["-p", "/usage", "--output-format", "json"],
      ];
  for (let i = 0; i < invocations.length; i += 1) {
    try {
      return await execAgyArgs(agy, invocations[i], signal, homeDir);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      const output = `${error?.stderr ?? ""}\n${error?.stdout ?? ""}\n${error?.message ?? ""}`;
      if (i === 0 && invocations.length > 1 && /unexpected argument "usage"/i.test(output)) {
        agyUsesPrintUsage = true;
        continue;
      }
      if (/please sign in/i.test(output)) throw new SyncError("Antigravity account not signed in");
      throw new SyncError(error?.killed ? "agy timed out" : "agy unavailable");
    }
  }
}

async function collectAntigravity(signal, account = null) {
  const agy = findAgy();
  if (!agy)
    throw new SyncError("agy not found in PATH or /opt/homebrew/bin, /usr/local/bin, ~/.local/bin, ~/.antigravity/bin");
  const homeDir = account?.home ? expandHome(account.home) : null;
  if (homeDir) {
    if (account.t3InstanceId) syncT3AntigravityToken(homeDir, account.t3InstanceId);
    const tokenPath = join(homeDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    if (!existsSync(tokenPath)) throw new SyncError("Antigravity account not signed in");
  }
  const raw = await runAgy(agy, signal, { homeDir });
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SyncError("agy usage was not JSON");
  }
  return antigravitySnapshot(
    object(parsed) ?? {},
    account
      ? {
          id: account.id,
          displayName: account.display_name,
          email: homeDir ? readAntigravityAccountEmail(homeDir) : null,
        }
      : {},
  );
}

export function antigravitySnapshot(root, options = {}) {
  // Tolerate both a top-level shape and a `usage` wrapper; prefer a remaining %.
  const usage = object(root.usage) ?? root;
  const remainingDirect = numeric(usage.remaining_percent ?? usage.remainingPercent ?? root.remaining_percent);
  const usedPercent = numeric(usage.used_percent ?? usage.usedPercent ?? usage.percent_used);
  let percent = Number.isFinite(remainingDirect)
    ? Math.min(100, Math.max(0, remainingDirect))
    : Number.isFinite(usedPercent)
      ? percentLeft(usedPercent)
      : null;
  let resetAt = positiveIsoDate(usage.reset_at ?? usage.resets_at ?? root.reset_at);
  // Live `agy` shape: command.data.groups[].buckets[] with a 0..1 `remaining_fraction`.
  // Report the tightest non-disabled bucket so the widget reflects the most-constrained quota.
  let groups = null;
  let bindingWindow = null;
  if (percent === null) {
    const rawGroups = Array.isArray(object(root.command)?.data?.groups)
      ? root.command.data.groups.map(object).filter(Boolean)
      : [];
    const buckets = rawGroups.flatMap((group) =>
      (Array.isArray(group.buckets) ? group.buckets : [])
        .map((bucket) => object(bucket))
        .filter(Boolean)
        .sort(
          (a, b) =>
            (ANTIGRAVITY_WINDOW_ORDER[String(a.window ?? "").toLowerCase()] ?? 3) -
            (ANTIGRAVITY_WINDOW_ORDER[String(b.window ?? "").toLowerCase()] ?? 3),
        )
        .map((bucket) => ({ group: group.name, ...bucket })),
    );
    let worst = null;
    groups = [];
    for (const bucket of buckets) {
      const disabled = bucket.disabled === true;
      const fraction = numeric(bucket.remaining_fraction ?? bucket.remainingFraction);
      const left = !disabled && Number.isFinite(fraction) ? Math.min(100, Math.max(0, fraction * 100)) : null;
      const bucketReset = positiveIsoDate(bucket.reset_time ?? bucket.reset_at);
      const bucketId = typeof bucket.id === "string" && bucket.id.trim() ? bucket.id.trim() : null;
      groups.push({
        ...(bucketId ? { id: bucketId } : {}),
        group: bucket.group ?? null,
        window: bucket.window ?? null,
        remaining_percent: left !== null ? Math.round(left * 10) / 10 : null,
        ...(bucketReset ? { reset_at: bucketReset } : {}),
        ...(disabled ? { disabled: true } : {}),
      });
      if (left === null) continue;
      const candidateResetMs = bucketReset ? Date.parse(bucketReset) : Number.MAX_SAFE_INTEGER;
      const worstResetMs = worst?.reset_at ? Date.parse(worst.reset_at) : Number.MAX_SAFE_INTEGER;
      if (worst === null || left < worst.percent || (left === worst.percent && candidateResetMs < worstResetMs)) {
        worst = { percent: left, reset_at: bucketReset, group: bucket.group, window: bucket.window };
      }
    }
    if (worst) {
      percent = worst.percent;
      resetAt = worst.reset_at ?? resetAt;
      const rawWindow = typeof worst.window === "string" ? worst.window.trim() : "";
      const formattedWindow = ANTIGRAVITY_WINDOW_LABELS[rawWindow.toLowerCase()] ?? rawWindow;
      const formattedGroup = typeof worst.group === "string" ? worst.group.trim() : "";
      const combined = [formattedGroup, formattedWindow].filter(Boolean).join(" · ");
      if (combined && combined.length <= 64) bindingWindow = combined;
    } else {
      groups = null;
    }
  }
  if (percent === null) throw new SyncError("agy usage had no remaining/used percent");
  const accountEmail = validEmail(options.email);
  const providerId = options.id ?? "antigravity";
  const defaultName = providerId.startsWith("antigravity:")
    ? "Antigravity · " + providerId.slice("antigravity:".length)
    : "Antigravity";
  return {
    provider_id: providerId,
    display_name: options.displayName ?? defaultName,
    status: "ok",
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: resetAt,
    details_json: boundedGroups(groups, {
      ...(accountEmail ? { account_email: accountEmail } : {}),
      ...(bindingWindow ? { window: bindingWindow } : {}),
    }),
  };
}

function boundedGroups(groups, extra = {}) {
  const detail = { source: "agy", ...extra };
  if (!groups) return JSON.stringify(detail);
  detail.groups = [];
  for (const item of groups) {
    detail.groups.push(item);
    detail.omitted = groups.length - detail.groups.length;
    if (JSON.stringify(detail).length > 2048) {
      detail.groups.pop();
      detail.omitted++;
      break;
    }
  }
  if (!detail.omitted) delete detail.omitted;
  return JSON.stringify(detail);
}

// Gemini CLI — ~/.gemini/oauth_creds.json access token, refreshed through
// oauth2.googleapis.com when only a refresh_token + client_id are present.
const GEMINI_QUOTA_URL = "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";
function geminiAccessToken() {
  const file = expandHome("~/.gemini/oauth_creds.json");
  if (!existsSync(file)) throw new SyncError("not signed in (~/.gemini/oauth_creds.json missing)");
  const creds = object(readJson(file));
  if (!creds) throw new SyncError("~/.gemini/oauth_creds.json was not an object");
  const access = typeof creds.access_token === "string" ? creds.access_token : "";
  const expires = Number(creds.expiry_date ?? creds.expires_at);
  const fresh = access && (!Number.isFinite(expires) || expires > Date.now());
  if (fresh) return { token: access, creds };
  return { token: "", creds }; // caller refreshes synchronously
}
async function refreshGeminiToken(creds, signal) {
  const refreshToken = typeof creds.refresh_token === "string" ? creds.refresh_token : "";
  const clientId = typeof creds.client_id === "string" ? creds.client_id : "";
  const clientSecret = typeof creds.client_secret === "string" ? creds.client_secret : "";
  if (!refreshToken || !clientId) throw new SyncError("Gemini creds need refresh_token + client_id");
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: requestDeadline(signal),
  });
  if (!response.ok) throw new SyncError(`Gemini token refresh failed (HTTP ${response.status})`);
  const body = object(await response.json());
  const token = typeof body?.access_token === "string" ? body.access_token : "";
  if (!token) throw new SyncError("Gemini token refresh had no access_token");
  return token;
}
async function collectGemini(signal) {
  const { token, creds } = geminiAccessToken();
  const accessToken = token || (await refreshGeminiToken(creds, signal));
  // retrieveUserQuota is a POST in the Cloud Code Assist API (empty JSON body).
  const response = await fetch(GEMINI_QUOTA_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
    body: "{}",
    signal: requestDeadline(signal),
  });
  if (!response.ok) throw new SyncError(`Gemini quota: HTTP ${response.status}`);
  const body = object(await response.json()) ?? {};
  return geminiSnapshot(body);
}

export function geminiSnapshot(body) {
  // Quota buckets list {remaining, limit} per model tier; use the tightest bucket.
  const buckets = Array.isArray(body.buckets) ? body.buckets.map(object).filter(Boolean) : [];
  let worst = null;
  for (const bucket of buckets) {
    const limit = numeric(bucket.limit),
      remaining = numeric(bucket.remaining);
    const reported = numeric(bucket.remainingFraction ?? bucket.remaining_fraction);
    const fraction = Number.isFinite(reported) ? reported : limit > 0 ? remaining / limit : NaN;
    if (!Number.isFinite(fraction)) continue;
    const percent = Math.min(100, Math.max(0, fraction * 100));
    if (worst === null || percent < worst.percent)
      worst = { percent, reset_at: isoDate(bucket.resetTime ?? bucket.reset_at) };
  }
  if (worst === null) {
    const remainingDirect = numeric(body.remaining_percent ?? body.remainingPercent);
    if (Number.isFinite(remainingDirect))
      worst = { percent: Math.min(100, Math.max(0, remainingDirect)), reset_at: isoDate(body.reset_at) };
  }
  if (worst === null) throw new SyncError("Gemini quota had no usable bucket");
  return {
    provider_id: "gemini",
    display_name: "Gemini",
    status: "ok",
    primary_label: leftLabel(worst.percent),
    remaining_percent: worst.percent,
    reset_at: worst.reset_at,
    details_json: JSON.stringify({ source: "gemini-cli", buckets: buckets.length }),
  };
}

// Anthropic Console (platform.claude.com) — sessionKey cookie from ~/.config/usagebox/claude-platform-session.
// Uses the undocumented /api/organizations/{orgId}/prepaid/credits endpoint to report exact prepaid/promo balance.
export function claudePlatformSnapshot(credits, spend = null, organization = null) {
  const root = object(credits);
  if (!root) throw new SyncError("Anthropic credits response was not JSON");
  const currency =
    typeof root.currency === "string" && /^[A-Za-z]{3}$/.test(root.currency) ? root.currency.toUpperCase() : "USD";
  const reportedExp = object(object(root.balance)?.credits)?.exponent;
  const exponent =
    reportedExp === undefined || reportedExp === null
      ? 2
      : typeof reportedExp === "number" && Number.isInteger(reportedExp) && reportedExp >= 0 && reportedExp <= 4
        ? reportedExp
        : null;
  if (exponent === null) throw new SyncError("Anthropic credits had invalid currency exponent");
  const amount = numeric(root.amount);
  if (!Number.isInteger(amount) || amount < 0) throw new SyncError("Anthropic credits had no numeric amount");
  const scale = 10 ** exponent;
  const balance = amount / scale;

  const promoTranches = Array.isArray(root.promo_tranches) ? root.promo_tranches.map(object).filter(Boolean) : [];
  let promoGrantedMinor = 0;
  let earliestExpiry = null;
  for (const tranche of promoTranches) {
    const granted = numeric(tranche.granted_amount_minor_units);
    if (Number.isInteger(granted) && granted > 0) promoGrantedMinor += granted;
    const exp = isoDate(tranche.expires_at);
    if (exp && (!earliestExpiry || Date.parse(exp) < Date.parse(earliestExpiry))) earliestExpiry = exp;
  }

  let spent = null;
  const spendObj = object(spend);
  const spendMinor = numeric(spendObj?.amount);
  if (Number.isInteger(spendMinor) && spendMinor >= 0) spent = spendMinor / scale;
  const resetAt = earliestExpiry ?? isoDate(spendObj?.resets_at);
  const limitUsd =
    currency === "USD" && promoGrantedMinor > 0 && promoGrantedMinor >= amount ? promoGrantedMinor / scale : null;

  return {
    provider_id: "claudeplatform",
    display_name: "Anthropic",
    status: "ok",
    primary_label: currency === "USD" ? "Prepaid credits" : `${balance} ${currency}`,
    remaining_usd: currency === "USD" ? balance : null,
    limit_usd: limitUsd,
    remaining_percent: null,
    reset_at: resetAt,
    measurement_kind: "balance",
    currency,
    details_json: JSON.stringify({ organization, balance, spent, currency }),
  };
}

function persistRotatedSessionKey(filePath, response) {
  const setCookies = typeof response.headers?.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  for (const header of setCookies) {
    const match = header.match(/(?:^|[;\s])sessionKey=(sk-ant-sid[^\s;]+)/);
    if (match?.[1]) {
      try {
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        const tmp = filePath + ".tmp";
        writeFileSync(tmp, match[1] + "\n", { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
      } catch {
        // Rotation cache write is best-effort.
      }
      return;
    }
  }
}

async function collectClaudePlatform(signal) {
  const sessionPath = expandHome(process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE ?? CLAUDE_PLATFORM_SESSION_FILE);
  if (!existsSync(sessionPath)) throw new SyncError("Anthropic Console session cookie not configured");
  const raw = readFileSync(sessionPath, "utf8").trim();
  if (!raw) throw new SyncError("Anthropic Console session cookie is empty");
  const cookie = raw.startsWith("sk-ant-sid") && !raw.includes("=") ? `sessionKey=${raw}` : raw;
  const headers = { Cookie: cookie, Accept: "application/json" };

  const orgsRes = await fetch(`${CLAUDE_PLATFORM_BASE}/api/organizations`, { headers, signal: requestDeadline(signal) });
  persistRotatedSessionKey(sessionPath, orgsRes);
  if (orgsRes.status === 401 || orgsRes.status === 403) throw new SyncError("Anthropic Console session expired");
  if (!orgsRes.ok) throw new SyncError(`Anthropic orgs: HTTP ${orgsRes.status}`);
  const listed = await orgsRes.json();
  if (!Array.isArray(listed)) throw new SyncError("Anthropic orgs response was not a list");
  const orgs = listed.map(object).filter(Boolean);
  const candidates = orgs.filter(
    (o) =>
      Array.isArray(o.capabilities) &&
      o.capabilities.includes("api") &&
      typeof o.uuid === "string" &&
      /^[A-Za-z0-9-]{1,64}$/.test(o.uuid),
  );
  if (!candidates.length) throw new SyncError("Anthropic account has no Console API org");

  let credits = null;
  let selected = null;
  for (const org of candidates) {
    const res = await fetch(`${CLAUDE_PLATFORM_BASE}/api/organizations/${org.uuid}/prepaid/credits`, {
      headers,
      signal: requestDeadline(signal),
    });
    persistRotatedSessionKey(sessionPath, res);
    if (res.status === 403) continue;
    if (res.status === 401) throw new SyncError("Anthropic Console session expired");
    if (!res.ok) throw new SyncError(`Anthropic credits: HTTP ${res.status}`);
    credits = await res.json();
    selected = org;
    break;
  }
  if (!credits || !selected) throw new SyncError("Anthropic billing access denied");

  let spend = null;
  try {
    const spendRes = await fetch(`${CLAUDE_PLATFORM_BASE}/api/organizations/${selected.uuid}/current_spend`, {
      headers,
      signal: requestDeadline(signal),
    });
    if (spendRes.ok) spend = await spendRes.json();
  } catch {
    // Spend is optional enrichment.
  }
  const orgName = typeof selected.name === "string" ? selected.name : null;
  return claudePlatformSnapshot(credits, spend, orgName);
}

// ── API-key providers ─────────────────────────────────────────────────────────
// Entries come from ~/.config/usagebox/provider-keys.json. Each entry carries a
// `secret`; it is used only as a request header and must never reach stdout, the
// remote dashboard, or an error message. Every error below is an application-authored
// SyncError string that intentionally omits the secret.
const PROVIDER_KEY_TYPES = new Set([
  "tavily",
  "apify",
  "scrapecreators",
  "brightdata",
  "elevenlabs",
  "fishaudio",
  "kieai",
  "scaledown",
  "typesafe",
  "exa",
]);
const PROVIDER_KEY_ID = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;

const round2 = (value) => Math.round(value * 100) / 100;
const roundPercent = (value) => Math.round(value * 10) / 10;
const trimNumber = (value) => String(round2(value));
const firstFinite = (...values) => {
  for (const value of values) {
    const n = numeric(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

function providerKeyRow(entry, fields) {
  return {
    provider_id: entry.id,
    display_name: entry.display_name || entry.id,
    status: "ok",
    ...fields,
  };
}

export function tavilyKeySnapshot(entry, root) {
  const account = object(root?.account);
  const paygo = object(root?.paygo);
  const key = object(root?.key);
  const tiers = [
    ["Plan", numeric(account?.plan_usage), numeric(account?.plan_limit)],
    ["Pay-as-you-go", numeric(paygo?.paygo_usage), numeric(paygo?.paygo_limit)],
    ["Key", numeric(key?.usage), numeric(key?.limit)],
  ];
  const chosen = tiers.find(([, used, limit]) => Number.isFinite(used) && Number.isFinite(limit) && limit > 0);
  if (!chosen) throw new SyncError("Tavily usage had no numeric plan/paygo/key quota");
  const [label, used, limit] = chosen;
  const remaining = Math.max(0, limit - used);
  return providerKeyRow(entry, {
    primary_label: `${label}: ${trimNumber(remaining)} left`,
    remaining_percent: roundPercent(Math.min(100, (remaining / limit) * 100)),
    measurement_kind: "quota",
    details_json: JSON.stringify({ tier: label, used, limit }),
  });
}

export function apifyKeySnapshot(entry, root) {
  const current = object(root?.data?.current);
  const limits = object(root?.data?.limits);
  const cycle = object(root?.data?.monthlyUsageCycle);
  const used = numeric(current?.monthlyUsageUsd);
  const limit = numeric(limits?.maxMonthlyUsageUsd);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    throw new SyncError("Apify limits had no numeric monthly usage");
  }
  return providerKeyRow(entry, {
    primary_label: "Monthly usage",
    remaining_usd: round2(Math.max(0, limit - used)),
    limit_usd: round2(limit),
    reset_at: isoDate(cycle?.endAt),
    measurement_kind: "budget_headroom",
    currency: "USD",
    details_json: JSON.stringify({ used_usd: round2(used), limit_usd: round2(limit) }),
  });
}

export function scrapecreatorsKeySnapshot(entry, root) {
  const remaining = firstFinite(root?.creditCount, root?.credits, root?.balance, root?.remaining);
  if (remaining === null) throw new SyncError("ScrapeCreators balance had no numeric credit count");
  return providerKeyRow(entry, {
    primary_label: `${remaining.toLocaleString("en-US")} credits`,
    measurement_kind: "credits",
    details_json: JSON.stringify({ remaining_credits: remaining }),
  });
}

export function brightdataKeySnapshot(entry, root) {
  const balance = firstFinite(root?.balance, root?.credit);
  if (balance === null) throw new SyncError("Bright Data balance had no numeric balance");
  const pending = numeric(root?.pending_costs ?? root?.pendingCosts);
  const pendingCosts = Number.isFinite(pending) ? pending : 0;
  return providerKeyRow(entry, {
    primary_label: "Balance",
    remaining_usd: round2(Math.max(0, balance - pendingCosts)),
    measurement_kind: "balance",
    currency: "USD",
    details_json: JSON.stringify({ balance: round2(balance), pending_costs: round2(pendingCosts) }),
  });
}

export function elevenlabsKeySnapshot(entry, root) {
  const used = numeric(root?.character_count);
  const limit = numeric(root?.character_limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) {
    throw new SyncError("ElevenLabs subscription had no numeric character quota");
  }
  const remaining = Math.max(0, limit - used);
  return providerKeyRow(entry, {
    primary_label: `${trimNumber(remaining)} chars left`,
    remaining_percent: roundPercent(Math.min(100, (remaining / limit) * 100)),
    reset_at: isoDate(root?.next_character_count_reset_unix),
    measurement_kind: "quota",
    details_json: JSON.stringify({
      tier: typeof root?.tier === "string" ? root.tier : null,
      used,
      limit,
    }),
  });
}

export function fishaudioKeySnapshot(entry, root, pkg = null) {
  const remaining = firstFinite(root?.available_credit, root?.credit);
  if (remaining === null) throw new SyncError("Fish Audio wallet had no numeric credit");
  const topUp = numeric(root?.cumulative_top_up);
  const packageTotal = firstFinite(pkg?.balance, pkg?.total);
  // Only trust a limit that actually covers the current credit, so a top-up smaller
  // than the balance never renders as a negative headroom.
  const limit = topUp >= remaining ? topUp : packageTotal !== null && packageTotal >= remaining ? packageTotal : null;
  return providerKeyRow(entry, {
    primary_label: "API credits",
    remaining_usd: round2(remaining),
    ...(limit !== null ? { limit_usd: round2(limit) } : {}),
    measurement_kind: "balance",
    currency: "USD",
    details_json: JSON.stringify({
      remaining_usd: round2(remaining),
      cumulative_top_up: Number.isFinite(topUp) ? round2(topUp) : null,
    }),
  });
}

export function kieaiKeySnapshot(entry, root) {
  const code = numeric(root?.code);
  if (code === 401 || code === 403) throw new SyncError("KIE AI API key rejected");
  if (code === 429) throw new SyncError("Rate limited — retrying next cycle");
  if (code !== null && code !== 200) throw new SyncError(`KIE AI error (${code})`);
  const remaining = numeric(root?.data);
  if (!Number.isFinite(remaining) || remaining < 0) {
    throw new SyncError("KIE AI credit response had no numeric data");
  }
  return providerKeyRow(entry, {
    primary_label: `${trimNumber(remaining)} credits`,
    measurement_kind: "credits",
    details_json: JSON.stringify({ remaining_credits: round2(remaining), source: "kieai" }),
  });
}

export function scaledownKeySnapshot(entry) {
  return providerKeyRow(entry, {
    primary_label: "Active",
    measurement_kind: "configured",
    details_json: JSON.stringify({ source: "scaledown" }),
  });
}

export function typesafeKeySnapshot(entry, mode, body = null) {
  if (mode === "cookie") {
    const balance = firstFinite(body?.balance, body?.credits, object(body?.data)?.balance);
    if (balance !== null) {
      return providerKeyRow(entry, {
        primary_label: "Balance",
        remaining_usd: round2(balance),
        measurement_kind: "balance",
        currency: "USD",
        details_json: JSON.stringify({ mode: "cookie", balance: round2(balance) }),
      });
    }
    return providerKeyRow(entry, {
      primary_label: "Active",
      measurement_kind: "configured",
      details_json: JSON.stringify({ mode: "cookie" }),
    });
  }
  return providerKeyRow(entry, {
    primary_label: "Active (API key)",
    measurement_kind: "configured",
    details_json: JSON.stringify({ mode: "api_key" }),
  });
}

function exaUsageCost(usage) {
  if (Array.isArray(usage)) {
    let sum = 0;
    let found = false;
    for (const item of usage.map(object).filter(Boolean)) {
      const cost = firstFinite(item.costDollars, item.cost_dollars, item.totalCostDollars, item.cost);
      if (cost !== null) {
        sum += cost;
        found = true;
      }
    }
    return found ? sum : null;
  }
  const root = object(usage) ?? {};
  return firstFinite(root.totalCostDollars, root.costDollars, root.total_cost, root.total_usd, root.cost);
}

export function exaKeySnapshot(entry, usage) {
  const used = exaUsageCost(usage);
  const limit = firstFinite(entry?.extras?.budgetUsd, entry?.extras?.limitUsd);
  const remaining = limit !== null ? Math.max(0, limit - (used ?? 0)) : null;
  return providerKeyRow(entry, {
    primary_label: limit !== null ? "Monthly budget" : "Active",
    ...(remaining !== null ? { remaining_usd: round2(remaining), limit_usd: round2(limit), currency: "USD" } : {}),
    measurement_kind: limit !== null ? "budget_headroom" : "configured",
    details_json: JSON.stringify({ used_usd: used === null ? null : round2(used), limit_usd: limit }),
  });
}

async function providerKeyResponse(fetchImpl, url, headers, signal) {
  return fetchImpl(url, {
    headers: { Accept: "application/json", ...headers },
    // `signal` is optional so collectors can be exercised directly in tests.
    signal: signal ? requestDeadline(signal) : AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function providerKeyJson(response, label) {
  if (!response.ok) throw new SyncError(`${label}: HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new SyncError(`${label}: response was not JSON`);
  }
}

export async function collectProviderKey(entry, signal, fetchImpl = fetch) {
  const secret = entry.secret;
  const bearer = { Authorization: `Bearer ${secret}` };
  const json = async (url, headers, label) =>
    providerKeyJson(await providerKeyResponse(fetchImpl, url, headers, signal), label);

  switch (entry.provider) {
    case "tavily": {
      // Deliberately no retry: a 429 means today's quota is spent, so waiting for the
      // next 5-minute cycle is correct and retrying would only deepen the limit.
      const response = await providerKeyResponse(fetchImpl, "https://api.tavily.com/usage", bearer, signal);
      if (response.status === 429) throw new SyncError("Rate limited — retrying next cycle");
      return tavilyKeySnapshot(entry, await providerKeyJson(response, "Tavily usage"));
    }
    case "apify":
      return apifyKeySnapshot(
        entry,
        await json("https://api.apify.com/v2/users/me/limits", bearer, "Apify limits"),
      );
    case "scrapecreators":
      return scrapecreatorsKeySnapshot(
        entry,
        await json(
          "https://api.scrapecreators.com/v1/account/credit-balance",
          { "x-api-key": secret },
          "ScrapeCreators balance",
        ),
      );
    case "brightdata": {
      const response = await providerKeyResponse(
        fetchImpl,
        "https://api.brightdata.com/customer/balance",
        bearer,
        signal,
      );
      if (response.status === 403) throw new SyncError("Bright Data token lacks billing permission");
      return brightdataKeySnapshot(entry, await providerKeyJson(response, "Bright Data balance"));
    }
    case "elevenlabs":
      return elevenlabsKeySnapshot(
        entry,
        await json("https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": secret }, "ElevenLabs subscription"),
      );
    case "fishaudio": {
      const root = await json("https://api.fish.audio/wallet/self/api-credit", bearer, "Fish Audio wallet");
      let pkg = null;
      try {
        const packageResponse = await providerKeyResponse(
          fetchImpl,
          "https://api.fish.audio/wallet/self/package",
          bearer,
          signal,
        );
        if (packageResponse.ok) pkg = await packageResponse.json();
      } catch {
        // Package detail only enriches the limit; wallet credit alone is enough.
      }
      return fishaudioKeySnapshot(entry, root, pkg);
    }
    case "kieai": {
      const response = await providerKeyResponse(fetchImpl, "https://api.kie.ai/api/v1/chat/credit", bearer, signal);
      if (response.status === 401 || response.status === 403) throw new SyncError("KIE AI API key rejected");
      if (response.status === 429) throw new SyncError("Rate limited — retrying next cycle");
      return kieaiKeySnapshot(entry, await providerKeyJson(response, "KIE AI credits"));
    }
    case "scaledown": {
      const response = await providerKeyResponse(fetchImpl, "https://api.scaledown.ai/v1/models", { "x-api-key": secret }, signal);
      if (response.status === 401 || response.status === 403) throw new SyncError("ScaleDown API key rejected");
      await providerKeyJson(response, "ScaleDown models");
      return scaledownKeySnapshot(entry);
    }
    case "typesafe": {
      if (secret.includes("=")) {
        const response = await providerKeyResponse(
          fetchImpl,
          "https://console.typesafe.ai/api/billing/overview",
          { Cookie: secret },
          signal,
        );
        if (response.status === 401 || response.status === 403) throw new SyncError("TypeSafe cookie rejected");
        return typesafeKeySnapshot(entry, "cookie", await providerKeyJson(response, "TypeSafe billing"));
      }
      const response = await providerKeyResponse(
        fetchImpl,
        "https://api.typesafe.ai/v1/models",
        bearer,
        signal,
      );
      if (response.status === 401 || response.status === 403) throw new SyncError("TypeSafe API key rejected");
      await providerKeyJson(response, "TypeSafe models");
      return typesafeKeySnapshot(entry, "api_key");
    }
    case "exa": {
      const apiKeyId = typeof entry.extras?.apiKeyId === "string" ? entry.extras.apiKeyId : "";
      // Never fall back to POST /search: without team-management usage access the only
      // way to "measure" Exa would be to burn real search credits.
      if (!apiKeyId) throw new SyncError("Needs Exa Team Management service key + API key ID");
      const now = Date.now();
      const startDate = isoDay(now - 30 * 24 * 60 * 60 * 1000);
      const endDate = isoDay(now);
      const url =
        "https://admin-api.exa.ai/team-management/api-keys/" +
        encodeURIComponent(apiKeyId) +
        `/usage?start_date=${startDate}&end_date=${endDate}`;
      return exaKeySnapshot(entry, await json(url, { "x-api-key": secret }, "Exa usage"));
    }
    default:
      throw new SyncError("Unsupported provider key type");
  }
}

function normalizeProviderKeyEntry(raw, index) {
  const where = `provider-keys.json entry ${index + 1}`;
  const entry = object(raw);
  if (!entry) throw new SyncError(`${where} must be an object`);
  const id = typeof entry.id === "string" ? entry.id : "";
  if (!PROVIDER_KEY_ID.test(id)) throw new SyncError(`${where} has an invalid id`);
  const provider = typeof entry.provider === "string" ? entry.provider : "";
  if (!PROVIDER_KEY_TYPES.has(provider)) throw new SyncError(`${where} has an unsupported provider`);
  const secret = typeof entry.secret === "string" ? entry.secret.trim() : "";
  if (!secret) throw new SyncError(`${where} has an empty secret`);
  const displayName =
    typeof entry.display_name === "string" && entry.display_name.trim() ? entry.display_name.trim() : null;
  return {
    id,
    provider,
    secret,
    display_name: displayName,
    extras: object(entry.extras) ?? {},
  };
}

// Never logs or rethrows the raw file contents: a malformed entry is reported by index
// and reason only, so a secret can never appear in the launchd log.
export function loadProviderKeyEntries() {
  const file = expandHome(process.env.USAGEBOX_PROVIDER_KEYS_FILE ?? DEFAULT_PROVIDER_KEYS_FILE);
  if (!existsSync(file)) return [];
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new SyncError("Invalid provider-keys.json");
  }
  if (!Array.isArray(parsed)) throw new SyncError("provider-keys.json must be a JSON array");
  return parsed.map(normalizeProviderKeyEntry);
}

// `optional` collectors (Antigravity, Gemini) fail soft to a clear status line when
// the local CLI/credential is absent, so a laptop without them still syncs the rest.
const COLLECTORS = [
  ["codex", collectCodex],
  ["claude", collectClaude],
  ["grok", collectGrok],
  ["antigravity", collectAntigravity],
  ["gemini", collectGemini],
];

const ANTIGRAVITY_ACCOUNT_ID = /^antigravity(?::[a-z0-9][a-z0-9._-]*)?$/i;

function normalizeAntigravityAccounts(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new SyncError("antigravityAccounts in sync config must be an array");
  const seen = new Set();
  return raw.map((item, index) => {
    const entry = object(item);
    if (!entry) throw new SyncError(`antigravityAccounts[${index}] must be an object`);
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id || id.length > 64 || !ANTIGRAVITY_ACCOUNT_ID.test(id)) {
      throw new SyncError("antigravityAccounts entries must use antigravity or antigravity:<slug> IDs");
    }
    if (seen.has(id)) throw new SyncError(`antigravityAccounts contains duplicate ID: ${id}`);
    seen.add(id);
    const display_name =
      typeof entry.display_name === "string" && entry.display_name.trim() ? entry.display_name.trim() : null;
    const home = typeof entry.home === "string" && entry.home.trim() ? entry.home.trim() : null;
    let t3InstanceId = null;
    if (entry.t3InstanceId !== undefined && entry.t3InstanceId !== null && entry.t3InstanceId !== "") {
      if (typeof entry.t3InstanceId !== "string" || !/^[a-z0-9._-]{1,128}$/i.test(entry.t3InstanceId)) {
        throw new SyncError("antigravityAccounts t3InstanceId is invalid");
      }
      t3InstanceId = entry.t3InstanceId;
    }
    return { id, display_name, home, t3InstanceId };
  });
}

export function defaultCollectors(config = {}) {
  const agyAccounts = normalizeAntigravityAccounts(config?.antigravityAccounts);
  const collectors = agyAccounts.length
    ? COLLECTORS.flatMap(([id, collect]) =>
        id === "antigravity"
          ? agyAccounts.map((entry) => [entry.id, (signal) => collectAntigravity(signal, entry), entry.display_name])
          : [[id, collect]],
      )
    : COLLECTORS;
  const sessionPath = expandHome(process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE ?? CLAUDE_PLATFORM_SESSION_FILE);
  const base = existsSync(sessionPath) ? [...collectors, ["claudeplatform", collectClaudePlatform]] : collectors;
  try {
    const keyed = loadProviderKeyEntries().map((entry) => [
      entry.id,
      (signal) => collectProviderKey(entry, signal),
      entry.display_name,
    ]);
    return [...base, ...keyed];
  } catch (error) {
    // A malformed keys file must not silently drop every other provider, but the
    // reason is application-authored only (never file contents).
    return [
      ...base,
      [
        "providerkeys",
        async () => {
          throw error;
        },
        "API keys (invalid provider-keys.json)",
      ],
    ];
  }
}

const PROVIDER_NAMES = {
  codex: "ChatGPT Plan",
  claude: "Claude Plan",
  grok: "Grok Plan",
  antigravity: "Antigravity",
  gemini: "Gemini",
  claudeplatform: "Anthropic",
};

function accountBindings(value) {
  if (value === undefined) return {};
  if (!object(value)) throw new SyncError("Invalid accountIds in sync config");
  for (const [provider, id] of Object.entries(value)) {
    if (
      !Object.hasOwn(PROVIDER_NAMES, provider) ||
      typeof id !== "string" ||
      id.length > 64 ||
      (id !== provider &&
        (!id.startsWith(provider + ":") || !/^[a-z0-9][a-z0-9._-]*$/.test(id.slice(provider.length + 1))))
    ) {
      throw new SyncError("Each accountIds entry must match its provider and dashboard account ID");
    }
  }
  return value;
}

export async function syncOnce(
  config,
  collectors = defaultCollectors(config),
  upload = fetch,
  timeoutMs = 30_000,
) {
  const { workerUrl, token, accountIds, antigravityAccounts } = config;
  normalizeAntigravityAccounts(antigravityAccounts);
  const bindings = accountBindings(accountIds);
  const snapshots = await Promise.all(
    collectors.map(async ([id, collect, customDisplayName]) => {
      const providerId = bindings[id] ?? id;
      const displayName =
        customDisplayName ??
        (providerId === id
          ? PROVIDER_NAMES[id]
          : (PROVIDER_NAMES[id] ?? id) + " · " + providerId.slice(id.length + 1));
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const row = await collect(signal);
        // Optional detail (e.g. a provider's plan name) must never invalidate the whole upload.
        if (row.details_json?.length > 2048) row.details_json = null;
        return {
          ...row,
          provider_id: providerId,
          display_name: displayName ?? row.display_name,
          measurement_kind: row.measurement_kind ?? "quota",
          observed_at: new Date().toISOString(),
        };
      } catch (error) {
        const reason = safeMessage(signal.aborted ? signal.reason : error);
        return {
          provider_id: providerId,
          display_name: displayName ?? id,
          status: "error",
          details_json: JSON.stringify({ error: reason }),
        };
      }
    }),
  );
  const response = await upload(workerUrl + "/api/sync", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(snapshots),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new SyncError("POST /api/sync failed (HTTP " + response.status + ")");
  const updated = snapshots.filter((row) => row.status === "ok").length;
  const outcomes = snapshots.map(
    (row) => row.provider_id + " (" + (row.status === "ok" ? "ok" : JSON.parse(row.details_json).error) + ")",
  );
  return { updated, summary: "Collected " + updated + " fresh readings; upload accepted: " + outcomes.join(", ") };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await syncOnce(loadConfig());
    console.log(result.summary);
    if (result.updated === 0) process.exitCode = 1;
  } catch (error) {
    console.log("Sync failed: " + safeMessage(error));
    process.exitCode = 1;
  }
}
