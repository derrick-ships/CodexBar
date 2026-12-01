#!/usr/bin/env node
// UsageBox Mac sync — collects live Plan usage from this Mac's residential IP and
// pushes it to the UsageBox Worker (`POST /api/sync`). Node 24, ZERO dependencies.
//
// Config: env or ~/.config/usagebox/sync.json
//   { "workerUrl": "https://codexbar-web.derrickserna-ca.workers.dev",
//     "tokenFile": "~/.config/usagebox/sync-token" }
// Env overrides: USAGEBOX_WORKER_URL, USAGEBOX_SYNC_TOKEN_FILE, USAGEBOX_SYNC_TOKEN.
//
// This script never prints a token, cookie, or header. The only stdout line names
// each provider and whether it synced.
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

const DEFAULT_WORKER_URL = 'https://codexbar-web.derrickserna-ca.workers.dev';
const DEFAULT_TOKEN_FILE = '~/.config/usagebox/sync-token';
const DEFAULT_CONFIG_FILE = '~/.config/usagebox/sync.json';
const TIMEOUT_MS = 15_000;

const expandHome = (value) => value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
const readJson = (file) => JSON.parse(readFileSync(expandHome(file), 'utf8'));
const percentLeft = (used) => {
  const n = Number(used);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, 100 - n)) : null;
};
const leftLabel = (percent) => percent === null ? null : `${Math.round(percent)}% left`;
const isoDate = (value) => {
  if(value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? (value > 10_000_000_000 ? value : value * 1000) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : null;

function loadConfig() {
  const configPath = expandHome(process.env.USAGEBOX_CONFIG ?? DEFAULT_CONFIG_FILE);
  let file = {};
  if(existsSync(configPath)) {
    try { file = object(readJson(configPath)) ?? {}; }
    catch { throw new Error(`sync config is not valid JSON: ${configPath}`); }
  }
  const workerUrl = String(process.env.USAGEBOX_WORKER_URL ?? file.workerUrl ?? DEFAULT_WORKER_URL).replace(/\/+$/, '');
  const tokenFile = expandHome(String(process.env.USAGEBOX_SYNC_TOKEN_FILE ?? file.tokenFile ?? DEFAULT_TOKEN_FILE));
  let token = String(process.env.USAGEBOX_SYNC_TOKEN ?? '').trim();
  if(!token) {
    if(!existsSync(tokenFile)) throw new Error(`sync token file not found: ${tokenFile}`);
    token = readFileSync(tokenFile, 'utf8').trim();
  }
  if(!token) throw new Error('sync token is empty');
  return {workerUrl, token};
}

async function getJson(url, headers, label) {
  const response = await fetch(url, {headers, signal: AbortSignal.timeout(TIMEOUT_MS)});
  if(!response.ok) throw new Error(`${label}: HTTP ${response.status}`);
  try { return await response.json(); }
  catch { throw new Error(`${label}: response was not JSON`); }
}

// ChatGPT Plan — ~/.codex/auth.json tokens, `/backend-api/wham/usage` rate-limit windows.
async function collectCodex() {
  const auth = object(readJson('~/.codex/auth.json'));
  const tokens = object(auth?.tokens);
  const token = typeof tokens?.access_token === 'string' ? tokens.access_token : '';
  if(!token) throw new Error('no access token in ~/.codex/auth.json');
  const accountId = typeof tokens?.account_id === 'string' ? tokens.account_id : null;
  const root = object(await getJson('https://chatgpt.com/backend-api/wham/usage', {
    Authorization: `Bearer ${token}`,
    ...(accountId ? {'ChatGPT-Account-Id': accountId} : {}),
    'User-Agent': 'CodexBar',
    Accept: 'application/json',
  }, 'ChatGPT usage')) ?? {};
  const limits = object(root.rate_limit);
  const primary = object(limits?.primary_window), secondary = object(limits?.secondary_window);
  const window = secondary ?? primary;
  const used = window ? Number(window.used_percent) : NaN;
  if(!window || !Number.isFinite(used)) throw new Error('ChatGPT usage had no rate-limit window');
  const percent = percentLeft(used);
  return {
    provider_id: 'codex',
    display_name: 'ChatGPT Plan',
    status: 'ok',
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(window.reset_at),
    details_json: JSON.stringify({
      plan: typeof root.plan_type === 'string' ? root.plan_type : null,
      window: secondary ? 'Weekly limit' : '5h limit',
      primary_used: primary ? Number(primary.used_percent) : null,
      secondary_used: secondary ? Number(secondary.used_percent) : null,
    }),
  };
}

// Claude Plan — macOS Keychain "Claude Code-credentials" (or ~/.claude/.credentials.json).
function claudeAccessToken() {
  try {
    const raw = execFileSync('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']});
    const token = object(object(JSON.parse(raw))?.claudeAiOauth)?.accessToken;
    if(typeof token === 'string' && token) return token;
  } catch { /* fall through to the credentials file */ }
  const fallback = object(readJson('~/.claude/.credentials.json'));
  const token = object(fallback?.claudeAiOauth)?.accessToken;
  if(typeof token === 'string' && token) return token;
  throw new Error('no Claude credentials in Keychain or ~/.claude/.credentials.json');
}

async function collectClaude() {
  const root = object(await getJson('https://api.anthropic.com/api/oauth/usage', {
    Authorization: `Bearer ${claudeAccessToken()}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'User-Agent': 'claude-cli/2.1 (external, cli)',
    Accept: 'application/json',
  }, 'Claude usage')) ?? {};
  const fiveHour = object(root.five_hour), sevenDay = object(root.seven_day);
  const window = sevenDay ?? fiveHour;
  const used = window ? Number(window.utilization) : NaN;
  if(!window || !Number.isFinite(used)) throw new Error('Claude usage had no usage window');
  const percent = percentLeft(used);
  return {
    provider_id: 'claude',
    display_name: 'Claude Plan',
    status: 'ok',
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(window.resets_at),
    details_json: JSON.stringify({
      plan: 'Claude',
      window: sevenDay ? 'Weekly limit' : '5h limit',
      five_hour_left: fiveHour ? percentLeft(fiveHour.utilization) : null,
      seven_day_left: sevenDay ? percentLeft(sevenDay.utilization) : null,
    }),
  };
}

// Grok Plan — ~/.grok/auth.json bearer token, CLI proxy credit usage.
function grokToken() {
  const auth = object(readJson('~/.grok/auth.json')) ?? {};
  const direct = [auth.access_token, auth.key, object(auth.tokens)?.access_token, object(auth.tokens)?.key];
  const found = direct.find((value) => typeof value === 'string' && value);
  if(found) return found;
  // Some builds store a map of accounts keyed by id; take the first bearer-looking value.
  for(const entry of Object.values(auth)) {
    const row = object(entry);
    const candidate = row?.access_token ?? row?.key;
    if(typeof candidate === 'string' && candidate) return candidate;
  }
  throw new Error('no bearer token in ~/.grok/auth.json');
}

async function collectGrok() {
  const body = object(await getJson('https://cli-chat-proxy.grok.com/v1/billing?format=credits', {
    Authorization: `Bearer ${grokToken()}`,
    'x-xai-token-auth': 'xai-grok-cli',
    'User-Agent': 'CodexBar',
    Accept: 'application/json',
  }, 'Grok billing')) ?? {};
  const billing = object(body.config) ?? body;
  const used = Number(billing.creditUsagePercent);
  if(!Number.isFinite(used)) throw new Error('Grok billing had no creditUsagePercent');
  const percent = percentLeft(used);
  return {
    provider_id: 'grok',
    display_name: 'Grok Plan',
    status: 'ok',
    primary_label: leftLabel(percent),
    remaining_percent: percent,
    reset_at: isoDate(billing.billingPeriodEnd ?? object(billing.currentPeriod)?.end),
    details_json: JSON.stringify({
      plan: typeof billing.subscriptionTier === 'string' ? billing.subscriptionTier : 'Grok',
      window: 'Weekly limit',
    }),
  };
}

const COLLECTORS = [
  ['codex', collectCodex],
  ['claude', collectClaude],
  ['grok', collectGrok],
];

async function main() {
  const {workerUrl, token} = loadConfig();
  const results = await Promise.all(COLLECTORS.map(async ([id, collect]) => {
    try { return {id, snapshot: await collect()}; }
    catch(error) { return {id, error: error instanceof Error ? error.message : 'failed'}; }
  }));
  // One provider failing must never stop the others: collect every success, push them.
  const snapshots = results.flatMap((r) => r.snapshot ? [r.snapshot] : []);
  if(snapshots.length > 0) {
    const response = await fetch(`${workerUrl}/api/sync`, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify(snapshots),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if(!response.ok) throw new Error(`POST /api/sync failed (HTTP ${response.status})`);
  }
  const summary = results.map((r) => r.snapshot ? `${r.id} (ok)` : `${r.id} (error: ${String(r.error).slice(0, 120)})`).join(', ');
  console.log(`Synced ${snapshots.length} provider${snapshots.length === 1 ? '' : 's'}: ${summary}`);
}

main().catch((error) => {
  // Errors carry provider/host context only — never a token or header value.
  console.log(`Sync failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
});
