import {decrypt, encrypt} from './crypto';
import {MAC_FRESH_MS, saveSnapshot, type Env, type Snapshot} from './types';
import {refreshAccessToken, type OAuthProvider} from './oauth-tokens';
import {OpenAIRateLimited, acquireOpenAILease, openaiAttemptSignal, openaiScope, openaiSnapshotGuard, recordOpenAILimit, recordOpenAISuccess, releaseOpenAILease, retryAfterMs, type OpenAIGuard} from './openai-limits';
type Entry = {id:string;provider_id:string;label:string;kind:string;encrypted_payload:string;iv:string;updated_at?:string};

const RESERVED_HEADERS = new Set(['host','cookie','content-length','transfer-encoding','connection','upgrade','proxy-authorization']);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_SUFFIXES = ['.localhost','.local','.internal','.home.arpa','.lan','.localdomain','.intranet','.corp'];

// Per-provider request budget. A single slow upstream must never stall the whole refresh.
export const REQUEST_TIMEOUT_MS = 8000;
// Native providers served by the cloud refresh runner (no custom endpoint config needed).
export const NATIVE_API_KEY_PROVIDERS = ['refuseless','openrouter','deepseek'] as const;
// Console providers authenticated by a session Cookie header (vault kind stays `api_key`).
export const NATIVE_SESSION_PROVIDERS = ['claudeplatform','commandcode','opencode','opendesign','typesafe','raycast'] as const;
// Credit/balance providers added for multi-account usage tracking.
export const NATIVE_CREDIT_PROVIDERS = ['tavily','apify','scrapecreators','serper','brightdata','exa','higgsfield','higgsfield-plan','gemini','elevenlabs','fishaudio','kieai','scaledown'] as const;
// Multi-account vault entries append `:<slug>` to the provider id (`openai:work`,
// `refuseless:client-a`). Dispatch always keys off the base id so the same fetcher
// serves every account, while snapshots persist under the full id so each account
// gets its own dashboard card. No D1 migration: the column is free-form TEXT.
export const baseProviderId = (id:string):string => id.split(':')[0];

// Validates an outbound custom-endpoint URL. Blocks SSRF targets: credentials,
// IP literals (v4/v6), localhost, private and link-local hostnames.
// Assumes Cloudflare Workers private-egress isolation: workers cannot reach RFC1918
// addresses or the platform's own metadata/loopback services, so DNS rebinding to a
// private IP that resolves *after* this check still cannot exfiltrate internal state.
export function validateEndpointUrl(value: unknown): URL {
  if (typeof value !== 'string' || !value) throw new Error('Endpoint URL is required');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Endpoint URL must be an absolute URL'); }
  if (url.protocol !== 'https:') throw new Error('Endpoint URL must use HTTPS');
  if (url.username || url.password) throw new Error('Endpoint URL must not include credentials');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) throw new Error('Endpoint URL must include a hostname');
  if (host.startsWith('[') || host.includes(':')) throw new Error('Endpoint URL must not use an IP literal');
  if (IPV4.test(host)) throw new Error('Endpoint URL must not use an IP literal');
  if (host === 'localhost' || host === 'local' || host === 'internal' || PRIVATE_SUFFIXES.some(s => host.endsWith(s))) throw new Error('Endpoint URL must not target a private host');
  if (!host.includes('.')) throw new Error('Endpoint URL must target a public host');
  return url;
}

// Validates an optional auth header name: RFC 7230 token characters only, and
// never a header that could rewrite the request framing or leak ambient state.
export function validateAuthHeader(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[A-Za-z0-9-]+$/.test(value)) throw new Error('Invalid auth header name');
  if (RESERVED_HEADERS.has(value.toLowerCase())) throw new Error('Forbidden auth header name');
  return value;
}

export function billingCycle(day:number, now=new Date()) { const boundary=(year:number,month:number) => new Date(Date.UTC(year,month,Math.min(day,new Date(Date.UTC(year,month+1,0)).getUTCDate()))); let year=now.getUTCFullYear(), month=now.getUTCMonth(); let start=boundary(year,month); if(now<start) {month--; start=boundary(year,month);} return {start,next:boundary(year,month+1)}; }
function path(value:unknown, p:unknown):unknown { if(typeof p!=='string' || !p) return undefined; return p.split('.').reduce<unknown>((v,k)=>v && typeof v==='object' ? (v as Record<string,unknown>)[k] : undefined,value); }
function numeric(value:unknown):number|null { if(typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null; const n=Number(value); return Number.isFinite(n)?n:null; }
function message(error:unknown) { return error instanceof Error ? error.message : 'provider failed'; }
function mergeDetail(details:string|null|undefined, text:string, extra:Record<string,unknown>={}, omit:string[]=[]):string { let base:Record<string,unknown>={}; if(typeof details==='string') { try { const parsed:unknown=JSON.parse(details); if(parsed && typeof parsed==='object' && !Array.isArray(parsed)) base=parsed as Record<string,unknown>; } catch {} } for(const key of omit) delete base[key]; return JSON.stringify({...base,...extra,error:text}); }
function mergeError(details:string|null|undefined, text:string):string { return mergeDetail(details,text,{},['rate_limited','retry_at']); }
function preserveLastGood(s:Snapshot, existing:Snapshot|null) { if(!existing) return; s.remaining_usd??=existing.remaining_usd ?? null; s.limit_usd??=existing.limit_usd ?? null; s.remaining_percent??=existing.remaining_percent ?? null; s.reset_at??=existing.reset_at ?? null; }
// Every outbound provider call is bounded so a hung upstream cannot block the refresh batch.
const bounded = (init:RequestInit = {}):RequestInit => ({...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
const failed = (response:Response) => new Error(response.status === 429 ? 'Rate limited — retrying next cycle' : `provider failed (${response.status})`);
// OpenAI org costs need an org Admin key; a project key or plain key is rejected with 401/403.
const OPENAI_ADMIN_KEY_ERROR = 'Needs OpenAI Admin key (sk-admin-...)';
const openaiFailed = (response:Response) => response.status === 401 || response.status === 403 ? new Error(OPENAI_ADMIN_KEY_ERROR) : failed(response);

// Transient statuses worth one retry. Retrying keeps the last-good values in place
// instead of flapping a provider to error on a single upstream blip.
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const RETRY_DEFAULT_MS = 1200;
const RETRY_MAX_MS = 3000;
const sleep = (ms:number) => new Promise<void>(resolve => setTimeout(resolve, ms));
// Honours Retry-After (seconds or HTTP-date) capped at 3s, else the 1200ms default.
function retryDelay(response:Response|null):number {
  const raw = response?.headers.get('Retry-After')?.trim();
  if(raw) {
    const seconds = Number(raw);
    if(Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, RETRY_MAX_MS);
    const at = Date.parse(raw);
    if(Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), RETRY_MAX_MS);
  }
  return RETRY_DEFAULT_MS;
}
// Fetch with a single retry on 429/502/503/504 or a transient network error.
// At most two attempts, so the request budget stays bounded.
export async function fetchWithRetry(url:string, init:RequestInit = {}):Promise<Response> {
  let lastError:unknown = null;
  for(let attempt = 0; attempt < 2; attempt++) {
    let response:Response|null = null;
    try { response = await fetch(url, bounded(init)); }
    catch(error) { lastError = error; }
    if(response && response.ok) return response;
    if(response && !RETRYABLE_STATUS.has(response.status)) return response;
    if(attempt === 1) {
      if(response) return response;
      throw lastError instanceof Error ? lastError : new Error('provider unreachable');
    }
    if(response) {
      // Drain the body so the connection can be released before the retry.
      await response.body?.cancel().catch(() => {});
    }
    await sleep(retryDelay(response));
  }
  throw lastError instanceof Error ? lastError : new Error('provider unreachable');
}

// OpenRouter credits: GET /api/v1/credits -> {data:{total_credits,total_usage}}.
async function openrouterSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetchWithRetry('https://openrouter.ai/api/v1/credits', {headers:{Authorization:`Bearer ${config.secret}`}});
  if(!response.ok) throw failed(response);
  const body = await response.json() as {data?:unknown};
  const data = body && typeof body.data === 'object' && body.data ? body.data as Record<string,unknown> : {};
  const total = numeric(data.total_credits), used = numeric(data.total_usage);
  if(total === null || used === null) { s.status='error'; s.details_json=mergeError(s.details_json,`OpenRouter returned non-numeric credits (${JSON.stringify(body)})`); return; }
  s.remaining_usd = Math.max(0, total - used);
  s.limit_usd = total;
  s.details_json = JSON.stringify({total_credits:total,total_usage:used,spent:used});
}

// DeepSeek balance: GET /user/balance -> {is_available, balance_infos:[{currency,total_balance}]}.
// Prefers the USD balance entry, falls back to the first listed currency.
async function deepseekSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetchWithRetry('https://api.deepseek.com/user/balance', {headers:{Authorization:`Bearer ${config.secret}`,Accept:'application/json'}});
  if(!response.ok) throw failed(response);
  const body = await response.json() as {is_available?:unknown;balance_infos?:unknown};
  const infos = Array.isArray(body.balance_infos) ? body.balance_infos.filter((x):x is Record<string,unknown> => !!x && typeof x === 'object') : [];
  const info = infos.find(x => String(x.currency).toUpperCase() === 'USD') ?? infos[0];
  const balance = numeric(info?.total_balance);
  const available = body.is_available === true || body.is_available === 'true';
  if(balance === null) { s.status='error'; s.details_json=mergeError(s.details_json,`DeepSeek balance_infos had no numeric total_balance (${JSON.stringify(body.balance_infos ?? null)})`); return; }
  const currency = String(info?.currency ?? '').toUpperCase();
  if(!/^[A-Z]{3}$/.test(currency)) throw new Error('DeepSeek balance has no recognizable currency');
  if(currency === 'USD') s.remaining_usd = balance;
  else s.primary_label = `${balance} ${currency}`;
  s.details_json = JSON.stringify({measurement_kind:'balance',is_available:available,currency,balance,total_balance:balance,balance_infos:infos});
}

// --- Shared helpers for the console/session providers -----------------------
const object = (value:unknown):Record<string,unknown>|null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : null;
const clampPercent = (used:number, limit:number) => Math.min(100, Math.max(0, 100 - (100 * used / limit)));
// Timestamps arrive as ISO strings, epoch seconds, or epoch milliseconds.
function isoDate(value:unknown):string|null {
  if(typeof value === 'string') { const parsed = Date.parse(value); return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null; }
  return epochDate(value);
}
function epochDate(value:unknown):string|null {
  const n = numeric(value);
  if(n === null || n <= 0) return null;
  const date = new Date(n > 10_000_000_000 ? n : n * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
// Bounded JSON GET. Error text carries only the label and status — never the body.
async function fetchJson(url:string, headers:Record<string,string>, label:string):Promise<unknown> {
  const response = await fetchWithRetry(url, {headers});
  if(!response.ok) throw new Error(`${label}: ${response.status === 429 ? 'rate limited' : (response.status === 401 || response.status === 403) ? 'credentials expired or rejected' : `request failed (${response.status})`}`);
  return response.json() as Promise<unknown>;
}
// Credit/usage counters may arrive as numbers or decimal strings.
function credit(value:unknown):number|null { if(typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) return null; const n = numeric(typeof value === 'string' ? value.trim() : value); return n !== null && n >= 0 ? n : null; }
const microUSD = (value:unknown):number|null => { const n = credit(value); return n === null ? null : n / 100_000_000; };

// Anthropic (platform.claude.com) Console session.
// GET /api/organizations -> [{uuid,capabilities}] ; prepaid/credits {amount(minor),currency,balance.credits.exponent} ;
// optional current_spend {amount(minor)}. Mirrors CodexBar's `claudeplatform` plugin.
const CLAUDE_PLATFORM = 'https://platform.claude.com';
// `sk-ant-usr-...` keys are user-linked inference keys: they 401/403 on the
// Admin Cost Report, so detect them up front instead of spending a request.
const CLAUDE_ADMIN_KEY_ERROR = 'Needs sk-ant-admin-... from platform.claude.com/settings/admin-keys';
// A bare sessionKey value carries no `=`, so it must be boxed into a Cookie pair.
function claudePlatformCookie(secret:string):string {
  const trimmed = secret.trim();
  if(trimmed.startsWith('sk-ant-sid') && !trimmed.includes('=')) return `sessionKey=${trimmed}`;
  return trimmed;
}
// Anthropic's Admin Cost Report returns `amount` as a decimal string in the currency's
// lowest unit (cents for USD), but tolerate a plain USD number/string too.
function anthropicAmountUSD(value:unknown):number|null {
  if(typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value / 100 : null;
  if(typeof value !== 'string') return null;
  const trimmed = value.trim();
  if(!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? n / 100 : null;
}
// A valid empty report has zero spend. A missing array, unrecognized currency
// or incomplete page means that the total is unknown.
function costPage(data:Record<string,unknown>, anthropic:boolean):number {
  if(!Array.isArray(data.data)) throw new Error('Cost report is missing its data array');
  let total = 0;
  for(const bucket of data.data) {
    if(!Array.isArray(bucket?.results)) throw new Error('Cost report is missing bucket results');
    for(const row of bucket.results) {
      const currency = anthropic ? row?.currency : row?.amount?.currency;
      if(currency != null && String(currency).toUpperCase() !== 'USD') throw new Error('Cost report includes a non-USD amount');
      const amount = anthropic ? anthropicAmountUSD(row?.amount) : numeric(row?.amount?.value);
      if(amount === null) throw new Error('Cost report includes an unreadable amount');
      total += amount;
    }
  }
  return total;
}
function nextCostPage(data:Record<string,unknown>, pages:number):string|null {
  if(data.has_more === false || data.has_more === undefined) return null;
  if(data.has_more !== true || typeof data.next_page !== 'string' || !data.next_page || pages >= OPENAI_MAX_PAGES) {
    throw new Error('Cost report is incomplete');
  }
  return data.next_page;
}
// sk-ant-admin-... keys read the official Admin Cost Report API for the billing cycle.
async function claudeAdminSnapshot(config:Record<string,unknown>, s:Snapshot, now:Date) {
  const key = String(config.secret).trim();
  const budget = numeric(config.monthlyBudgetUSD);
  const resetDay = numeric(config.resetDayOfMonth) ?? 1;
  const day = Number.isInteger(resetDay) && resetDay >= 1 && resetDay <= 31 ? resetDay : 1;
  const cycle = billingCycle(day, now);
  // Clamp the window to 31 daily buckets; the Admin API rejects longer ranges.
  const earliest = new Date(now.getTime() - 31 * 86_400_000);
  const start = cycle.start > earliest ? cycle.start : earliest;
  const headers = {'x-api-key':key,'anthropic-version':'2023-06-01',Accept:'application/json'};
  let spent = 0, pages = 0;
  let url = `https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(start.toISOString())}&ending_at=${encodeURIComponent(now.toISOString())}&bucket_width=1d`;
  for(;;) {
    const body = object(await fetchJson(url, headers, 'Claude Admin cost report'));
    if(!body) throw new Error('Claude Admin cost report was not an object');
    spent += costPage(body,true);
    const next = nextCostPage(body,++pages);
    if(!next) break;
    url = `https://api.anthropic.com/v1/organizations/cost_report?starting_at=${encodeURIComponent(start.toISOString())}&ending_at=${encodeURIComponent(now.toISOString())}&bucket_width=1d&page=${encodeURIComponent(next)}`;
  }
  s.limit_usd = budget;
  s.remaining_usd = budget === null ? null : Math.max(0, budget - spent);
  s.reset_at = cycle.next.toISOString();
  s.primary_label = budget === null ? `$${spent.toFixed(2)} spent` : 'Monthly budget';
  s.details_json = JSON.stringify({measurement_kind:'budget_headroom',source:'admin_cost_report',spent,pages});
}
async function claudePlatformSnapshot(config:Record<string,unknown>, s:Snapshot, now:Date) {
  // The vault label is user-supplied, so a renamed template must not leave the
  // dashboard reading the old "Claude Platform" name for existing entries.
  if(s.display_name === 'claudeplatform' || s.display_name === 'Claude Platform') s.display_name = 'Anthropic';
  const secret = String(config.secret).trim();
  // A project/plain inference key cannot read Console billing; fail fast instead of spending a request.
  if((secret.startsWith('sk-ant-api') || secret.startsWith('sk-ant-usr')) && !secret.startsWith('sk-ant-admin')) throw new Error(CLAUDE_ADMIN_KEY_ERROR);
  if(secret.startsWith('sk-ant-admin')) return claudeAdminSnapshot(config, s, now);
  const headers = {Cookie:claudePlatformCookie(secret),Accept:'application/json'};
  const listed = await fetchJson(`${CLAUDE_PLATFORM}/api/organizations`,headers,'Anthropic organizations');
  if(!Array.isArray(listed)) throw new Error('Anthropic organizations were not a list');
  const organizations = listed.map(object).filter((o):o is Record<string,unknown> => !!o);
  const candidates = organizations.filter(o => Array.isArray(o.capabilities) && (o.capabilities as unknown[]).includes('api')).map(o => String(o.uuid ?? '')).filter(id => /^[A-Za-z0-9-]{1,64}$/.test(id));
  if(candidates.length === 0) throw new Error('This Claude account has no Claude Console API organization');
  let credits:Record<string,unknown>|null = null; let selected = '';
  for(const candidate of candidates) {
    const response = await fetchWithRetry(`${CLAUDE_PLATFORM}/api/organizations/${candidate}/prepaid/credits`, {headers});
    if(response.status === 403) continue; // member cannot read this org's billing; try the next
    if(!response.ok) throw failed(response);
    credits = object(await response.json()); selected = candidate; break;
  }
  if(!credits) throw new Error('Claude Console billing access was denied');
  const currency = typeof credits.currency === 'string' && /^[A-Za-z]{3}$/.test(credits.currency) ? credits.currency.toUpperCase() : 'USD';
  const reported = object(object(credits.balance)?.credits)?.exponent;
  const exponent = reported === undefined || reported === null ? 2 : (typeof reported === 'number' && Number.isInteger(reported) && reported >= 0 && reported <= 4 ? reported : null);
  if(exponent === null) throw new Error('Claude Console reported an invalid currency exponent');
  const amount = numeric(credits.amount);
  if(amount === null || !Number.isInteger(amount) || amount < 0) throw new Error('Claude Console prepaid credits had no numeric amount');
  const balance = amount / 10 ** exponent;
  // Spend is optional: a broken report must not discard an authenticated balance.
  let spent:number|null = null;
  try { const spend = object(await fetchJson(`${CLAUDE_PLATFORM}/api/organizations/${selected}/current_spend`,headers,'Claude Console spend')); const minor = numeric(spend?.amount); if(minor !== null && Number.isInteger(minor) && minor >= 0) spent = minor / 10 ** exponent; } catch { /* spend unavailable */ }
  const organization = typeof organizations.find(o => String(o.uuid) === selected)?.name === 'string' ? String(organizations.find(o => String(o.uuid) === selected)?.name) : null;
  const budget = numeric(config.monthlyBudgetUSD), resetDay = numeric(config.resetDayOfMonth);
  if(currency === 'USD' && budget !== null && budget > 0 && spent !== null) {
    const day = Number.isInteger(resetDay) && resetDay! >= 1 && resetDay! <= 31 ? resetDay! : 1;
    const cycle = billingCycle(day,now);
    s.limit_usd = budget; s.remaining_usd = Math.max(0,budget - spent); s.reset_at = cycle.next.toISOString(); s.primary_label = 'Monthly budget';
    s.details_json = JSON.stringify({measurement_kind:'budget_headroom',organization,currency,spent,balance,exponent});
  } else {
    s.remaining_usd = currency === 'USD' ? balance : null; s.primary_label = currency === 'USD' ? 'Prepaid credits' : `${balance} ${currency}`;
    s.details_json = JSON.stringify({measurement_kind:'balance',organization,currency,balance,spent,exponent});
  }
}

// Command Code billing. API keys use the CLI's /alpha routes with a Bearer token; session
// cookies use the web app's /internal routes. Mirrors CommandCodeUsageFetcher.
const COMMAND_CODE = 'https://api.commandcode.ai';
const COMMAND_CODE_PLANS:Record<string,{name:string;usd:number|null}> = {
  'individual-go':{name:'Go',usd:10}, 'individual-go-v1':{name:'Go',usd:10},
  'individual-goat':{name:'GOAT',usd:70}, 'individual-pro':{name:'Pro',usd:30},
  'individual-pro-v1':{name:'Pro',usd:80}, 'individual-max':{name:'Max',usd:150},
  'individual-ultra':{name:'Ultra',usd:300},
};
async function commandCodeSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const secret = String(config.secret);
  const session = secret.includes('=') || secret.includes(';');
  const prefix = session ? '/internal' : '/alpha';
  const headers:Record<string,string> = session ? {Cookie:secret,Accept:'application/json'} : {Authorization:`Bearer ${secret}`,Accept:'application/json'};
  const root = object(await fetchJson(`${COMMAND_CODE}${prefix}/billing/credits`,headers,'Command Code credits'));
  const credits = object(root?.credits);
  if(!credits) throw new Error('Command Code credits response was missing the credits object');
  const remaining = numeric(credits.monthlyCredits);
  if(remaining === null) throw new Error('Command Code credits response was missing monthlyCredits');
  // Subscription is enrichment only: a slow or failing lookup must not fail the refresh.
  let plan:{name:string;usd:number|null}|null = null; let planID:string|null = null; let periodEnd:string|null = null; let status:string|null = null;
  try {
    const subscription = object(await fetchJson(`${COMMAND_CODE}${prefix}/billing/subscriptions`,headers,'Command Code subscriptions'));
    if(subscription?.success === true) {
      const data = object(subscription.data);
      if(data && typeof data.planId === 'string' && data.planId) { planID = data.planId; plan = COMMAND_CODE_PLANS[data.planId.toLowerCase()] ?? {name:data.planId,usd:null}; }
      periodEnd = isoDate(data?.currentPeriodEnd); status = typeof data?.status === 'string' ? data.status : null;
    }
  } catch { /* enrichment unavailable */ }
  const granted = numeric(credits.monthlyCreditsGranted) ?? plan?.usd ?? null;
  const purchased = numeric(credits.purchasedCredits) ?? 0;
  const limits = object(root?.windowLimits) ?? object(credits.windowLimits);
  const window = (key:string) => {
    const raw = object(limits?.[key]); if(!raw) return null;
    const cap = numeric(raw.cap), used = numeric(raw.used) ?? 0;
    if(cap === null || cap <= 0) return null;
    return {cap,used,remaining:Math.max(0,cap-used),percent:clampPercent(Math.min(used,cap),cap),reset_at:epochDate(raw.resetAt)};
  };
  const fiveHour = window('fiveHour'), weekly = window('weekly');
  s.remaining_usd = remaining;
  s.limit_usd = granted !== null && granted > 0 ? granted : null;
  s.reset_at = periodEnd ?? fiveHour?.reset_at ?? null;
  if(plan) s.primary_label = plan.name;
  s.details_json = JSON.stringify({plan:planID,status,monthly_credits_remaining:remaining,monthly_credits_granted:granted,purchased_credits:purchased,premium_monthly_credits:numeric(credits.premiumMonthlyCredits),opensource_monthly_credits:numeric(credits.opensourceMonthlyCredits),five_hour:fiveHour,weekly});
}

// OpenCode Console session: /console/api/orgs -> /console/api/go/status (subscription meters or null),
// then /console/api/billing/status + /console/api/usage/summary for pay-as-you-go workspaces.
const OPENCODE = 'https://opencode.ai';
async function openCodeSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const headers = {Cookie:String(config.secret),Accept:'application/json'};
  const listed = await fetchJson(`${OPENCODE}/console/api/orgs`,headers,'OpenCode console organizations');
  const workspace = Array.isArray(listed) ? listed.map(object).map(o => String(o?.id ?? '')).find(id => /^(?:wrk_|org_)[A-Za-z0-9_-]+$/.test(id)) : undefined;
  if(!workspace) throw new Error('OpenCode console workspace was not available');
  const scoped = {...headers,'x-org-id':workspace};
  const status = await fetchJson(`${OPENCODE}/console/api/go/status`,scoped,'OpenCode usage');
  const access = object(object(status)?.access);
  const meters = object(access?.meters);
  if(meters) {
    // Console meters are micro-cents (1e-8 USD); a meter with no cap is reported as null upstream.
    const meter = (value:unknown) => {
      const m = object(value); if(!m) return null;
      const limit = microUSD(m.limitMicroCents), used = microUSD(m.usedMicroCents);
      if(limit === null || limit <= 0) return null;
      return {limit_usd:limit,used_usd:used,percent_remaining:used === null ? null : clampPercent(used,limit),reset_at:isoDate(m.resetsAt)};
    };
    const fiveHour = meter(meters.fiveHour), weekly = meter(meters.week);
    // The month meter carries no reset timestamp, so the subscription end stands in for it.
    const month = meter(meters.month);
    s.reset_at = month?.reset_at ?? isoDate(access?.endsAt);
    if(month && month.used_usd !== null) { s.remaining_usd = Math.max(0,month.limit_usd - month.used_usd); s.limit_usd = month.limit_usd; }
    else if(fiveHour?.percent_remaining != null) s.remaining_percent = fiveHour.percent_remaining;
    s.primary_label = '5-hour';
    s.details_json = JSON.stringify({measurement_kind:'budget_headroom',workspace_id:workspace,ends_at:isoDate(access?.endsAt),five_hour:fiveHour,weekly,month});
    return;
  }
  // A null Go status means no subscription: confirm the workspace bills pay-as-you-go.
  const billing = object(await fetchJson(`${OPENCODE}/console/api/billing/status`,scoped,'OpenCode billing'));
  if(!billing) throw new Error('OpenCode billing status was not an object');
  const billingMode = String(billing.billingMode ?? ''), mode = String(billing.mode ?? '');
  if(!['prepaid','legacy','seat','credit'].includes(billingMode) || !['pay-as-you-go','invoiceable'].includes(mode)) throw new Error('OpenCode billing status was not recognized');
  const balance = billingMode === 'prepaid' && mode === 'pay-as-you-go' ? microUSD(billing.balanceMicroCents) : null;
  let spent:number|null = null;
  try { const summary = object(await fetchJson(`${OPENCODE}/console/api/usage/summary?range=30d`,scoped,'OpenCode usage summary')); spent = microUSD(summary?.totalCostMicroCents); } catch { /* spend unavailable */ }
  if(balance === null && spent === null) throw new Error('OpenCode prepaid balance was unavailable');
  s.remaining_usd = balance; s.primary_label = 'Prepaid balance';
  s.details_json = JSON.stringify({workspace_id:workspace,billing_mode:billingMode,mode,balance_usd:balance,spent_30d_usd:spent,available_usd:microUSD(billing.availableMicroCents)});
}

// OpenDesign workspace session (amr-api.open-design.ai), mirrored from the `opendesign` plugin.
// Windows are 5-hour (18000s) and weekly (604800s) credit pools, so the snapshot is percentage-based.
const OPEN_DESIGN = 'https://amr-api.open-design.ai';
const OPEN_DESIGN_AUTH_ERROR = 'Needs Open Design browser cookie (or sync from Mac)';
async function openDesignSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const secret = String(config.secret).trim();
  // A cookie header carries `=`. A bare token is tried as a bearer; a 401/403 means
  // it needs the browser cookie instead, so surface an actionable message.
  const cookie = secret.includes('=');
  const headers:Record<string,string> = cookie ? {Cookie:secret,Accept:'application/json'} : {Authorization:`Bearer ${secret}`,Accept:'application/json'};
  let workspace:Record<string,unknown>|null;
  try { workspace = object(await fetchJson(`${OPEN_DESIGN}/api/v1/workspaces/current`,headers,'OpenDesign workspace')); }
  catch(error) {
    const text = message(error);
    if(!cookie && /credentials expired or rejected/.test(text)) throw new Error(OPEN_DESIGN_AUTH_ERROR);
    throw error;
  }
  const id = typeof workspace?.workspaceId === 'string' ? workspace.workspaceId : '';
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('OpenDesign workspace id was missing');
  const usage = object(await fetchJson(`${OPEN_DESIGN}/api/v1/workspaces/${id}/billing/coding-plan-usage`,{...headers,'X-Vela-Workspace-Id':id},'OpenDesign usage'));
  if(!usage) throw new Error('OpenDesign usage response was not an object');
  if(usage.workspaceId !== id || typeof usage.eligible !== 'boolean' || !Array.isArray(usage.windows)) throw new Error('OpenDesign usage response format changed');
  if(!usage.eligible) throw new Error('OpenDesign subscription usage is unavailable for this workspace');
  const windows = (usage.windows as unknown[]).map(object).filter((w):w is Record<string,unknown> => !!w);
  const pick = (seconds:number) => {
    const matches = windows.filter(w => w.durationSeconds === seconds);
    if(matches.length === 0) return null;
    if(matches.length !== 1) throw new Error(`OpenDesign reported duplicate ${seconds}s usage windows`);
    const used = credit(matches[0].usedCredits), limit = credit(matches[0].limitCredits);
    if(used === null || limit === null || limit <= 0) throw new Error(`OpenDesign ${seconds}s usage window had no numeric credits`);
    return {used,limit,percent:clampPercent(used,limit),reset_at:isoDate(matches[0].resetsAt)};
  };
  const primary = pick(18000), secondary = pick(604800);
  const lane = primary && secondary ? (primary.percent <= secondary.percent ? primary : secondary) : primary ?? secondary;
  if(!lane) throw new Error('OpenDesign subscription usage is unavailable for this workspace');
  s.remaining_percent = lane.percent;
  s.reset_at = lane.reset_at;
  s.primary_label = lane === primary ? '5-hour' : 'Weekly';
  s.details_json = JSON.stringify({workspace_id:id,workspace_name:typeof workspace?.workspaceName === 'string' ? workspace.workspaceName : null,tier:typeof usage.tier === 'string' ? usage.tier : (typeof workspace?.personalMembershipTier === 'string' ? workspace.personalMembershipTier : null),unit:'credits',five_hour:primary,weekly:secondary});
}

// OpenAI org spend. `sk-admin-...` keys read /v1/organization/costs over the billing
// cycle; the query window is clamped to 31 days so the API never rejects it. `sess-...`
// dashboard keys read credit grants directly instead.
//
// Every request goes through `openaiGuarded`, which enforces one upstream at a
// time per organization and persists the next-attempt time. A 429 is classified
// from its body before anything is retried: quota/billing limits are never
// re-sent in-request, and a throttle is deferred to a later request (never a
// Worker sleep), with `Retry-After` honoured as a minimum.
const OPENAI = 'https://api.openai.com';
const DAY_MS = 86_400_000;
const OPENAI_MAX_PAGES = 5;
type OpenAIRequest = (url:string, init?:RequestInit) => Promise<Response>;
// 429s that mean "out of money", not "slow down". Only a known body code counts;
// an unreadable or unrecognized body is treated as ordinary throttling.
const OPENAI_QUOTA_CODES = new Set(['credit_balance_exhausted','insufficient_quota','billing_hard_limit_reached','billing_not_active','organization_spend_limit_reached']);
const OPENAI_THROTTLE_ERROR = 'OpenAI rate limit — retrying automatically';
const OPENAI_QUOTA_ERROR = 'OpenAI quota or billing limit reached — add credits or raise the organization limit';
export async function classifyOpenAI429(response:Response, nowMs:number):Promise<{kind:'throttled'|'quota'; retryAfter:number|null}> {
  let code:unknown = null;
  try {
    const body:unknown = await response.clone().json();
    const error = body && typeof body === 'object' ? (body as Record<string,unknown>).error : null;
    code = error && typeof error === 'object' ? (error as Record<string,unknown>).code : null;
  } catch { code = null; }
  return {
    kind: typeof code === 'string' && OPENAI_QUOTA_CODES.has(code) ? 'quota' : 'throttled',
    retryAfter: retryAfterMs(response.headers, nowMs),
  };
}
// Thrown when this account's persisted next-attempt time is still in the future;
// the refresh skips it so the existing reading is neither restamped nor downgraded.
export class OpenAICoolingDown extends Error {}
// The lease outlives the attempt's whole request budget (fetches *and* body
// reads), so a slow response can never be written after another owner took over.
async function openaiGuarded(env:Env, e:Entry, existing:Snapshot|null, config:Record<string,unknown>, s:Snapshot, now:Date, run:(request:OpenAIRequest)=>Promise<void>):Promise<OpenAIGuard> {
  const nowMs = now.getTime();
  const scope = openaiScope(config);
  const owner = crypto.randomUUID();
  // The account's cooldown and, for a known org, the organization's server hint
  // are checked in the same statement that claims the lease.
  if(!await acquireOpenAILease(env.DB, scope, e.id, owner, nowMs)) throw new OpenAICoolingDown();
  const guard:OpenAIGuard = {accountId:e.id, scope, owner, nowMs,
    credential:{payload:e.encrypted_payload, updatedAt:e.updated_at ?? ''}};
  // One deadline per attempt covers every fetch and body read on it.
  const signal = openaiAttemptSignal();
  try {
    try {
      await run(async (url, init = {}) => {
        const response = await fetch(url, {...init, signal});
        if(response.status !== 429) return response;
        const classified = await classifyOpenAI429(response, nowMs);
        throw new OpenAIRateLimited(classified.kind, classified.retryAfter, classified.kind === 'quota' ? OPENAI_QUOTA_ERROR : OPENAI_THROTTLE_ERROR);
      });
      await recordOpenAISuccess(env.DB, guard);
    } catch(error) {
      // Every non-cooldown failure is recorded here, still under the lease; the
      // caller then writes its snapshot through the same guard.
      if(error instanceof OpenAIRateLimited) {
        // Only the lease owner persists timing; a writer that lost the lease to a
        // takeover leaves the winner's backoff untouched.
        const retryAt = await recordOpenAILimit(env.DB, guard, error.kind, error.retryAfter);
        s.status = 'error';
        s.details_json = mergeDetail(s.details_json, error.message, {
          rate_limited: error.kind,
          ...(retryAt !== null ? {retry_at: new Date(retryAt).toISOString()} : {}),
        });
      } else {
        s.status = 'error';
        s.details_json = mergeError(existing?.details_json ?? s.details_json, message(error));
      }
    }
    return guard;
  } catch(error) {
    await releaseOpenAILease(env.DB, scope, owner);
    throw error;
  }
}
async function openaiSnapshot(env:Env, e:Entry, existing:Snapshot|null, config:Record<string,unknown>, s:Snapshot, now:Date):Promise<OpenAIGuard> {
  const key = String(config.adminApiKey ?? '').trim();
  const budget = numeric(config.monthlyBudgetUSD);
  const cycle = billingCycle(Number(config.resetDayOfMonth) || 1, now);
  const auth = {Authorization:`Bearer ${key}`,Accept:'application/json'};
  return openaiGuarded(env,e,existing,config,s,now,async request => {
    if(key.startsWith('sess-')) {
      const response = await request(`${OPENAI}/v1/dashboard/billing/credit_grants`, {headers:auth});
      if(!response.ok) throw openaiFailed(response);
      const body = object(await response.json()) ?? {};
      const granted = numeric(body.total_granted), used = numeric(body.total_used), available = numeric(body.total_available);
      if(available === null) throw new Error('OpenAI credit grants had no numeric total_available');
      s.remaining_usd = available;
      s.limit_usd = granted;
      s.primary_label = 'Credit grants';
      s.details_json = JSON.stringify({measurement_kind:'balance',source:'credit_grants',total_granted:granted,total_used:used,total_available:available});
      return;
    }
    // Clamp the query to at most 31 daily buckets from the cycle start.
    const earliest = now.getTime() - 31 * DAY_MS;
    const start = Math.floor(Math.max(cycle.start.getTime(), earliest) / 1000);
    const end = Math.floor(now.getTime() / 1000);
    const base = `${OPENAI}/v1/organization/costs?start_time=${start}&end_time=${end}&bucket_width=1d&limit=31`;
    let spent = 0, pages = 0;
    let url = base;
    for(;;) {
      const response = await request(url, {headers:auth});
      if(!response.ok) throw openaiFailed(response);
      const page = object(await response.json()) ?? {};
      spent += costPage(page,false);
      const next = nextCostPage(page,++pages);
      if(!next) break;
      url = `${base}&page=${encodeURIComponent(next)}`;
    }
    s.limit_usd = budget && budget > 0 ? budget : null;
    s.remaining_usd = s.limit_usd !== null ? Math.max(0, s.limit_usd - spent) : null;
    s.reset_at = cycle.next.toISOString();
    s.details_json = JSON.stringify({measurement_kind:'budget_headroom',source:'organization_costs',spent,pages});
  });
}

// --- OAuth Plan providers (ChatGPT Plan, Claude Plan) ------------------------
// Tokens live in an `api_key`-kind vault entry with an `{oauth:true,...}` config.
// A refresh rotates them in place and re-encrypts, so the next run reuses them.
export const OAUTH_PROVIDERS:readonly OAuthProvider[] = ['codex','claude'];
export const isOAuthConfig = (config:Record<string,unknown>) => config.oauth === true && typeof config.access_token === 'string';

const percentLeft = (used:unknown):number|null => { const n = numeric(used); return n === null ? null : Math.min(100, Math.max(0, 100 - n)); };
const leftLabel = (percent:number|null) => percent === null ? null : `${Math.round(percent)}% left`;
// Renew proactively instead of waiting for a 401: a token that expires mid-flight
// costs an extra round trip, and a rotating refresh token is a scarce resource.
const TOKEN_REFRESH_WINDOW_MS = 15 * 60_000;
const tokenExpired = (value:unknown, now=Date.now()):boolean => { const t = typeof value === 'string' ? Date.parse(value) : NaN; return !Number.isFinite(t) || t <= now + TOKEN_REFRESH_WINDOW_MS; };
// 1-year `claude setup-token` access tokens can call the usage API directly —
// no refresh_token, no PKCE exchange.
const CLAUDE_SETUP_TOKEN_PREFIX = 'sk-ant-oat';
// A datacenter IP can be challenged by Cloudflare bot mitigation before the request
// ever reaches ChatGPT; that is not an expired token, so say so.
const CODEX_CLOUDFLARE_BLOCKED = 'Blocked by Cloudflare — Mac sync keeps this live';

class RenewalInProgress extends Error {}

async function readCurrent(env:Env, entry:Entry):Promise<Record<string,unknown>> {
  const row = await env.DB.prepare('SELECT encrypted_payload, iv FROM vault_entries WHERE id = ?').bind(entry.id).first<{encrypted_payload:string;iv:string}>();
  if(!row) throw new Error('Credential was removed during refresh');
  const config = await decrypt(env.VAULT_MASTER_KEY,row.encrypted_payload,row.iv);
  Object.assign(entry,row);
  return config;
}

// Acquire the account lease before sending a single-use token upstream. A busy
// lease skips this refresh; its owner will persist the new reading. The timeout
// allows another isolate to recover if a Worker terminates during renewal.
async function renewTokens(env:Env, e:Entry, config:Record<string,unknown>, provider:OAuthProvider):Promise<Record<string,unknown>> {
  const owner = crypto.randomUUID();
  const now = Date.now();
  const lease = await env.DB.prepare(`INSERT INTO oauth_renewal_leases (entry_id,owner,expires_at) VALUES (?,?,?)
    ON CONFLICT(entry_id) DO UPDATE SET owner=excluded.owner, expires_at=excluded.expires_at
    WHERE oauth_renewal_leases.expires_at <= ?`).bind(e.id,owner,now + 30_000,now).run();
  if(!lease.meta.changes) throw new RenewalInProgress();
  try {
    const revision = e.encrypted_payload;
    const current = await readCurrent(env,e);
    if(revision !== e.encrypted_payload) return current;
    const refreshToken = config.refresh_token;
    if(typeof refreshToken !== 'string' || !refreshToken) throw new Error('Access token expired and no refresh token is stored');
    const renewed = await refreshAccessToken(provider, refreshToken);
    const next = {...current,access_token:renewed.access_token,refresh_token:renewed.refresh_token ?? refreshToken,
      expires_at:renewed.expires_in ? new Date(Date.now() + renewed.expires_in * 1000).toISOString() : current.expires_at ?? null,
      account_id:renewed.account_id ?? current.account_id ?? null};
    const encrypted = await encrypt(env.VAULT_MASTER_KEY,next);
    const saved = await env.DB.prepare('UPDATE vault_entries SET encrypted_payload=?, iv=?, updated_at=? WHERE id=? AND encrypted_payload=?')
      .bind(encrypted.encrypted_payload,encrypted.iv,new Date().toISOString(),e.id,revision).run();
    if(!saved.meta.changes) return await readCurrent(env,e);
    Object.assign(e,encrypted);
    return next;
  } finally {
    await env.DB.prepare('DELETE FROM oauth_renewal_leases WHERE entry_id=? AND owner=?').bind(e.id,owner).run();
  }
}

// Runs one authenticated GET, renewing the access token shortly before expiry or on
// 401/403. A 401/403 with a refresh_token present ALWAYS triggers a refresh +
// re-encrypt + retry before the provider is marked as errored. If that renewal lost
// the CAS race, a re-read of the winning entry may still be 401 (it rotated again
// mid-flight), so at most two renewals are attempted before giving up.
// `blocked` lets a caller classify a status before the generic credential error
// (Codex 403 is Cloudflare, not a dead token) — returning true stops the retry loop.
async function oauthGet(env:Env, e:Entry, config:Record<string,unknown>, provider:OAuthProvider, url:string, headers:(token:string)=>Record<string,string>, label:string, blocked?:(response:Response)=>Error|null):Promise<{body:unknown;config:Record<string,unknown>}> {
  let current = tokenExpired(config.expires_at) ? await renewTokens(env, e, config, provider) : config;
  for(let renewals = 0; ; renewals++) {
    const response = await fetchWithRetry(url, {headers: headers(String(current.access_token))});
    if(response.status === 401 || response.status === 403) {
      const blockedError = blocked?.(response) ?? null;
      if(blockedError) throw blockedError;
      const hasRefresh = typeof current.refresh_token === 'string' && !!current.refresh_token;
      if(!hasRefresh || renewals >= 2) throw new Error(`${label}: credentials expired or rejected`);
      await response.body?.cancel().catch(() => {});
      current = await renewTokens(env, e, current, provider);
      continue;
    }
    if(!response.ok) throw new Error(`${label}: ${response.status === 429 ? 'rate limited' : `request failed (${response.status})`}`);
    return {body: await response.json(), config: current};
  }
}

// Report the window that currently limits use. A missing counter is unknown.
function limitingWindow(short:Record<string,unknown>|null, weekly:Record<string,unknown>|null, field:string) {
  const windows = [{value:short,label:'5h limit'},{value:weekly,label:'Weekly limit'}];
  return windows.flatMap(({value,label}) => {
    const percent = percentLeft(value?.[field]);
    return value && percent !== null ? [{value,label,percent}] : [];
  }).sort((a,b)=>a.percent-b.percent)[0];
}

async function codexSnapshot(env:Env, e:Entry, config:Record<string,unknown>, s:Snapshot) {
  const account = typeof config.account_id === 'string' && config.account_id ? config.account_id : null;
  const {body} = await oauthGet(env, e, config, 'codex', 'https://chatgpt.com/backend-api/wham/usage', token => ({Authorization:`Bearer ${token}`,...(account ? {'ChatGPT-Account-Id':account} : {}),'User-Agent':'UsageBox',Accept:'application/json'}), 'ChatGPT usage', response => response.status === 403 ? new Error(CODEX_CLOUDFLARE_BLOCKED) : null);
  const root = object(body) ?? {};
  const limits = object(root.rate_limit);
  const primary = object(limits?.primary_window), secondary = object(limits?.secondary_window);
  const window = limitingWindow(primary,secondary,'used_percent');
  if(!window) throw new Error('ChatGPT usage response had no rate limit window');
  s.remaining_percent = window.percent;
  s.reset_at = isoDate(window.value.reset_at);
  s.primary_label = leftLabel(window.percent);
  s.details_json = JSON.stringify({plan: typeof root.plan_type === 'string' ? root.plan_type : null, window: window.label, primary_used: primary ? numeric(primary.used_percent) : null, secondary_used: secondary ? numeric(secondary.used_percent) : null});
}

// Claude Plan usage: compare seven_day and five_hour, both reported
// as `utilization` (0-100) with a `resets_at` timestamp.
// A `sk-ant-oat...` token from `claude setup-token` is a 1-year access token, so it
// is used directly against the usage API with no refresh round trip.
const claudeHeaders = (token:string) => ({Authorization:`Bearer ${token}`,'anthropic-beta':'oauth-2025-04-20','User-Agent':'claude-cli/1.0 (external, cli)',Accept:'application/json'});
const isClaudeSetupToken = (config:Record<string,unknown>) => config.oauth === true && !config.refresh_token && typeof config.access_token === 'string' && config.access_token.trim().startsWith(CLAUDE_SETUP_TOKEN_PREFIX);
async function claudePlanSnapshot(env:Env, e:Entry, config:Record<string,unknown>, s:Snapshot) {
  const url = 'https://api.anthropic.com/api/oauth/usage';
  let body:unknown;
  if(isClaudeSetupToken(config)) {
    const response = await fetchWithRetry(url, {headers: claudeHeaders(String(config.access_token).trim())});
    if(!response.ok) throw new Error(`Claude usage: ${response.status === 401 || response.status === 403 ? 'setup-token rejected or expired' : response.status === 429 ? 'rate limited' : `request failed (${response.status})`}`);
    body = await response.json();
  } else {
    ({body} = await oauthGet(env, e, config, 'claude', url, claudeHeaders, 'Claude usage'));
  }
  const root = object(body) ?? {};
  const fiveHour = object(root.five_hour), sevenDay = object(root.seven_day);
  const window = limitingWindow(fiveHour,sevenDay,'utilization');
  if(!window) throw new Error('Claude usage response had no usage window');
  const percent = window.percent;
  const fiveLeft = fiveHour ? percentLeft(numeric(fiveHour.utilization)) : null;
  const sevenLeft = sevenDay ? percentLeft(numeric(sevenDay.utilization)) : null;
  s.remaining_percent = percent;
  s.reset_at = isoDate(window.value.resets_at);
  s.primary_label = leftLabel(percent);
  s.details_json = JSON.stringify({plan: 'Claude', window:window.label, five_hour_left: fiveLeft, seven_day_left: sevenLeft});
}

// Grok Plan (xAI CLI proxy) credit usage. Auth is the vault secret plus the
// CLI's fixed token-auth marker; usage is a single percentage for the period.
async function grokSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const body = await fetchJson('https://cli-chat-proxy.grok.com/v1/billing?format=credits',{Authorization:`Bearer ${String(config.secret)}`,'x-xai-token-auth':'xai-grok-cli','User-Agent':'UsageBox',Accept:'application/json'},'Grok billing');
  const root = object(body) ?? {};
  const billing = object(root.config) ?? root;
  const used = numeric(billing.creditUsagePercent);
  if(used === null) throw new Error('Grok billing response had no creditUsagePercent');
  const percent = percentLeft(used);
  s.remaining_percent = percent;
  s.reset_at = isoDate(billing.billingPeriodEnd ?? object(billing.currentPeriod)?.end);
  s.primary_label = leftLabel(percent);
  s.details_json = JSON.stringify({plan: typeof billing.subscriptionTier === 'string' ? billing.subscriptionTier : 'Grok', window: 'Weekly limit'});
}

// --- Credit/balance providers (multi-account usage tracking) -----------------
// Tavily: GET /usage -> {account:{plan_usage,plan_limit,paygo_usage,paygo_limit},
// key:{usage,limit}}. Tavily rate-limits aggressively, so a 429 is never retried
// and the bulk runner enforces a long cooldown between refreshes.
export const TAVILY_COOLDOWN_MS = 120_000;
const tavilyFailed = (response:Response) => response.status === 429 ? new Error('Rate limited — retrying next cycle') : (response.status === 401 || response.status === 403) ? new Error('Tavily API key was rejected') : failed(response);
async function tavilySnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetch('https://api.tavily.com/usage', bounded({headers:{Authorization:`Bearer ${String(config.secret)}`,Accept:'application/json'}}));
  if(!response.ok) throw tavilyFailed(response);
  const body = object(await response.json()) ?? {};
  const account = object(body.account) ?? {};
  const key = object(body.key) ?? {};
  // Remaining/limit precedence: the account plan, then the account pay-as-you-go pool,
  // then the individual key's own monthly allowance.
  const planUsage = numeric(account.plan_usage), planLimit = numeric(account.plan_limit);
  const paygoUsage = numeric(account.paygo_usage), paygoLimit = numeric(account.paygo_limit);
  const keyUsage = numeric(key.usage), keyLimit = numeric(key.limit);
  let used:number|null = null, limit:number|null = null, label = 'Credits';
  if(planLimit !== null && planLimit > 0) { used = planUsage; limit = planLimit; label = 'Plan credits'; }
  else if(paygoLimit !== null && paygoLimit > 0) { used = paygoUsage; limit = paygoLimit; label = 'Pay-as-you-go credits'; }
  else if(keyLimit !== null && keyLimit > 0) { used = keyUsage; limit = keyLimit; label = 'Key credits'; }
  if(limit === null || used === null) throw new Error('Tavily usage response had no numeric credit counters');
  const remaining = Math.max(0, limit - used);
  s.remaining_percent = clampPercent(Math.min(used, limit), limit);
  s.primary_label = `${label}: ${remaining} left`;
  s.details_json = JSON.stringify({plan_usage:planUsage,plan_limit:planLimit,paygo_usage:paygoUsage,paygo_limit:paygoLimit,key_usage:keyUsage,key_limit:keyLimit,remaining_credits:remaining});
}

// Apify: GET /v2/users/me/limits -> {data:{current:{monthlyUsageUsd},
// limits:{maxMonthlyUsageUsd}, monthlyUsageCycle:{endAt}}}.
async function apifySnapshot(config:Record<string,unknown>, s:Snapshot) {
  const body = object(await fetchJson('https://api.apify.com/v2/users/me/limits',{Authorization:`Bearer ${String(config.secret)}`,Accept:'application/json'},'Apify limits')) ?? {};
  const data = object(body.data) ?? {};
  const used = numeric(object(data.current)?.monthlyUsageUsd);
  const limit = numeric(object(data.limits)?.maxMonthlyUsageUsd);
  if(used === null || limit === null) throw new Error('Apify limits response had no monthly usage counters');
  s.remaining_usd = Math.max(0, limit - used);
  s.limit_usd = limit;
  s.reset_at = isoDate(object(data.monthlyUsageCycle)?.endAt);
  s.primary_label = 'Monthly usage';
  s.details_json = JSON.stringify({measurement_kind:'budget_headroom',used_usd:used,limit_usd:limit});
}

// ScrapeCreators: GET /v1/account/credit-balance -> {creditCount|credits|balance|remaining}.
// Optional config.monthlyBudget turns a remaining credit count into a percentage.
async function scrapeCreatorsSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const body = object(await fetchJson('https://api.scrapecreators.com/v1/account/credit-balance',{'x-api-key':String(config.secret),Accept:'application/json'},'ScrapeCreators credits')) ?? {};
  const remaining = credit(body.creditCount) ?? credit(body.credits) ?? credit(body.balance) ?? credit(body.remaining);
  if(remaining === null) throw new Error('ScrapeCreators balance response had no numeric credit count');
  s.primary_label = `${remaining.toLocaleString('en-US')} credits`;
  const budget = numeric(config.monthlyBudget);
  if(budget !== null && budget > 0) { s.remaining_percent = clampPercent(Math.min(budget - remaining, budget), budget); s.details_json = JSON.stringify({measurement_kind:'credits',remaining_credits:remaining,monthly_budget:budget}); }
  else s.details_json = JSON.stringify({measurement_kind:'credits',remaining_credits:remaining});
}

// Serper: GET /account -> {balance|credits}. `rateLimit` is enrichment only.
async function serperSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const body = object(await fetchJson('https://google.serper.dev/account',{'X-API-KEY':String(config.secret),Accept:'application/json'},'Serper account')) ?? {};
  const remaining = credit(body.balance) ?? credit(body.credits);
  if(remaining === null) throw new Error('Serper account response had no numeric credit balance');
  s.primary_label = `${remaining.toLocaleString('en-US')} credits`;
  s.details_json = JSON.stringify({measurement_kind:'credits',remaining_credits:remaining,rateLimit:body.rateLimit ?? null});
}

// Bright Data: GET /customer/balance -> {balance, credit, pending_costs}. A pending
// cost is already committed spend, so subtract it from the reported balance.
async function brightdataSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const body = object(await fetchJson('https://api.brightdata.com/customer/balance',{Authorization:`Bearer ${String(config.secret)}`,Accept:'application/json'},'Bright Data balance')) ?? {};
  const balance = numeric(body.balance) ?? numeric(body.credit);
  if(balance === null) throw new Error('Bright Data balance response had no numeric balance');
  const pending = numeric(body.pending_costs) ?? 0;
  s.remaining_usd = Math.max(0, balance - pending);
  s.primary_label = 'Balance';
  s.details_json = JSON.stringify({balance,pending_costs:pending});
}

// Exa: GET /team-management/api-keys/:id/usage over the billing cycle ->
// {total_cost_usd}. Needs config.apiKeyId (the management key id) plus an
// optional monthlyBudgetUSD / resetDayOfMonth.
async function exaSnapshot(config:Record<string,unknown>, s:Snapshot, now:Date) {
  const apiKeyId = typeof config.apiKeyId === 'string' ? config.apiKeyId.trim() : '';
  if(!apiKeyId) throw new Error('Exa needs the management API key id (config.apiKeyId)');
  const budget = numeric(config.monthlyBudgetUSD);
  const resetDay = numeric(config.resetDayOfMonth) ?? 1;
  const day = Number.isInteger(resetDay) && resetDay >= 1 && resetDay <= 31 ? resetDay : 1;
  const cycle = billingCycle(day, now);
  const earliest = new Date(now.getTime() - 31 * DAY_MS);
  const start = cycle.start > earliest ? cycle.start : earliest;
  const url = `https://admin-api.exa.ai/team-management/api-keys/${encodeURIComponent(apiKeyId)}/usage?start_date=${encodeURIComponent(start.toISOString())}&end_date=${encodeURIComponent(now.toISOString())}`;
  const body = object(await fetchJson(url,{'x-api-key':String(config.secret),Accept:'application/json'},'Exa usage')) ?? {};
  const cost = numeric(body.total_cost_usd);
  if(cost === null) throw new Error('Exa usage response had no numeric total_cost_usd');
  s.limit_usd = budget;
  s.remaining_usd = budget === null ? null : Math.max(0, budget - cost);
  s.reset_at = cycle.next.toISOString();
  s.primary_label = budget === null ? `$${cost.toFixed(2)} spent` : 'Monthly budget';
  s.details_json = JSON.stringify({measurement_kind:'budget_headroom',spent_usd:cost,budget_usd:budget});
}

// ElevenLabs: GET /v1/user/subscription -> {character_count,character_limit,
// next_character_count_reset_unix,tier}. Character credits are the only usage the
// key can read; a 401/403 means the key lacks `user_read`.
async function elevenlabsSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetchWithRetry('https://api.elevenlabs.io/v1/user/subscription',{headers:{'xi-api-key':String(config.secret),Accept:'application/json'}});
  if(response.status === 401 || response.status === 403) throw new Error('ElevenLabs API key was rejected');
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  const used = numeric(body.character_count), limit = numeric(body.character_limit);
  if(used === null || used < 0 || limit === null || limit <= 0) throw new Error('ElevenLabs subscription had no usable character counters');
  const remaining = Math.max(0, limit - used);
  s.remaining_percent = clampPercent(Math.min(used, limit), limit);
  s.reset_at = epochDate(body.next_character_count_reset_unix);
  s.primary_label = `${remaining.toLocaleString('en-US')} chars left`;
  s.details_json = JSON.stringify({measurement_kind:'credits',tier:typeof body.tier === 'string' ? body.tier : null,character_count:used,character_limit:limit,remaining_chars:remaining});
}

// Fish Audio: GET /wallet/self/api-credit -> {available_credit|cumulative_top_up}.
// The package lookup is enrichment only; a failure there must not fail the refresh.
async function fishAudioSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const headers = {Authorization:`Bearer ${String(config.secret)}`,Accept:'application/json'};
  const response = await fetchWithRetry('https://api.fish.audio/wallet/self/api-credit',{headers});
  if(response.status === 401 || response.status === 403) throw new Error('Fish Audio API key was rejected');
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  const remaining = credit(body.available_credit) ?? credit(body.credit);
  if(remaining === null) throw new Error('Fish Audio credit response had no numeric available_credit');
  const topUp = numeric(body.cumulative_top_up);
  let packageBalance:number|null = null, packageTotal:number|null = null, finishedAt:string|null = null;
  try {
    const pkg = object(await fetchJson('https://api.fish.audio/wallet/self/package',headers,'Fish Audio package'));
    packageBalance = numeric(pkg?.package_balance); packageTotal = numeric(pkg?.package_total);
    finishedAt = isoDate(pkg?.finished_at);
  } catch { /* package is optional */ }
  if(topUp !== null && topUp >= remaining && topUp > 0) s.limit_usd = topUp;
  s.remaining_usd = remaining;
  s.primary_label = 'API credits';
  s.details_json = JSON.stringify({measurement_kind:'balance',available_credit:remaining,cumulative_top_up:topUp,package_balance:packageBalance,package_total:packageTotal,...(finishedAt ? {package_finished_at:finishedAt} : {})});
}

// KIE AI: GET https://api.kie.ai/api/v1/chat/credit -> {code:200,msg,data:<credits>}.
// Invalid credentials still return HTTP 200 with `{code: 401}`, so inspect `body.code`.
async function kieaiSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetchWithRetry('https://api.kie.ai/api/v1/chat/credit',{headers:{Authorization:`Bearer ${String(config.secret).trim()}`,Accept:'application/json'}});
  if(response.status === 401 || response.status === 403) throw new Error('KIE AI API key was rejected');
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  const code = numeric(body.code);
  if(code === 401 || code === 403) throw new Error('KIE AI API key was rejected');
  if(code === 429) throw new Error('Rate limited — retrying next cycle');
  if(code !== null && code !== 200) throw new Error(`KIE AI error (${code})`);
  const remaining = numeric(body.data);
  if(remaining === null || remaining < 0) throw new Error('KIE AI credit response had no numeric data');
  s.primary_label = `${remaining.toLocaleString('en-US')} credits`;
  s.details_json = JSON.stringify({measurement_kind:'credits',remaining_credits:remaining,source:'api'});
}

// ScaleDown: GET /v1/models is a cheap key check. The API exposes no spend, so
// the card shows a configured monthly budget or "Active".
async function scaledownSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetchWithRetry('https://api.scaledown.ai/v1/models',{headers:{'x-api-key':String(config.secret),Accept:'application/json'}});
  if(response.status === 401 || response.status === 403) throw new Error('ScaleDown API key was rejected');
  if(!response.ok) throw failed(response);
  const body = object(await response.json());
  const budget = numeric(config.monthlyBudgetUSD);
  if(budget !== null && budget > 0) { s.limit_usd = budget; s.primary_label = 'Configured budget'; }
  else s.primary_label = 'Active';
  s.details_json = JSON.stringify({measurement_kind:'configured',source:'api',models:Array.isArray(body?.data) ? (body!.data as unknown[]).length : null});
}

// TypeSafe (JEV): GET https://console.typesafe.ai/api/billing/overview with the
// console Cookie header. Mirrors Sources/CodexBarCore/Resources/Plugins/typesafe.js:
// the API refuses requests that do not look same-origin, so Origin/Referer are sent.
const TYPESAFE = 'https://console.typesafe.ai';
const TYPESAFE_BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
async function typesafeSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const secret = String(config.secret).trim();
  // An `api.typesafe.ai` key carries no `=`, unlike a Cookie header. It can only
  // validate the account (no billing read), so it is a "configured" snapshot.
  if(!secret.includes('=')) {
    const response = await fetchWithRetry('https://api.typesafe.ai/v1/models',{headers:{Authorization:`Bearer ${secret}`,Accept:'application/json'}});
    if(response.status === 401 || response.status === 403) throw new Error('TypeSafe / JEV API key was rejected');
    if(!response.ok) throw failed(response);
    s.primary_label = 'Active (API key)';
    s.details_json = JSON.stringify({measurement_kind:'configured',source:'api',note:'Paste console.typesafe.ai Cookie for live USD balance'});
    return;
  }
  const headers = {Cookie:secret,Accept:'application/json',Origin:TYPESAFE,Referer:`${TYPESAFE}/billing`,'Sec-Fetch-Site':'same-origin','Sec-Fetch-Mode':'cors','Sec-Fetch-Dest':'empty','User-Agent':TYPESAFE_BROWSER_UA};
  const response = await fetchWithRetry(`${TYPESAFE}/api/billing/overview`,{headers});
  if(response.status === 401 || response.status === 403) throw new Error('TypeSafe session expired — sign in again or paste a fresh Cookie header');
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  const billing = object(body.billing);
  if(!billing) throw new Error('TypeSafe billing overview response was missing billing');
  const spent = numeric(billing.spent), balance = numeric(billing.balance);
  if(spent === null || balance === null) throw new Error('TypeSafe billing overview had no numeric spent/balance');
  s.remaining_usd = balance;
  s.limit_usd = spent + balance > 0 ? spent + balance : null;
  s.primary_label = 'Balance';
  s.details_json = JSON.stringify({spent,balance,plan:typeof billing.plan === 'string' ? billing.plan : null,cycle_label:typeof billing.cycleLabel === 'string' ? billing.cycleLabel : null});
}

// Higgsfield: GET https://platform.higgsfield.ai/api/v1/balance with `Authorization:
// Key <secret>` (or Bearer when the secret carries a `:`). A 404/unsupported response
// falls back to a configured budget/credit balance rather than erroring out.
const HIGGSFIELD = 'https://platform.higgsfield.ai';
async function higgsfieldSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const secret = String(config.secret).trim();
  const headers = {Authorization:(secret.includes(':') ? `Bearer ${secret}` : `Key ${secret}`),Accept:'application/json'};
  const response = await fetch(`${HIGGSFIELD}/api/v1/balance`,bounded({headers}));
  if(response.status === 401 || response.status === 403) throw new Error('Higgsfield credentials were rejected');
  const budget = numeric(config.monthlyBudgetUSD), configured = numeric(config.creditBalance);
  if(response.status === 404 || response.status === 405) {
    if(configured === null && (budget === null || budget <= 0)) throw new Error('Higgsfield has no balance endpoint; set a credit balance or monthly budget');
    if(configured !== null) s.primary_label = `${configured.toLocaleString('en-US')} credits (manual)`;
    else { s.limit_usd = budget; s.primary_label = 'Configured budget'; }
    s.details_json = JSON.stringify({measurement_kind:'configured',source:'configured',remaining_credits:configured});
    return;
  }
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  const balance = numeric(body.balance) ?? numeric(body.credits) ?? numeric(object(body.data)?.balance);
  if(balance === null) throw new Error('Higgsfield balance response had no numeric balance');
  s.primary_label = `${balance.toLocaleString('en-US')} credits`;
  s.details_json = JSON.stringify({measurement_kind:'credits',remaining_credits:balance,source:'api'});
}

// Gemini (Generative Language API): a key/API-key entry is validated against
// GET /v1beta/models?pageSize=1. A configured monthlyBudgetUSD is display-only
// (the API exposes no spend), so the card shows the budget or "Active".
const GEMINI = 'https://generativelanguage.googleapis.com';
async function geminiSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetch(`${GEMINI}/v1beta/models?pageSize=1`,bounded({headers:{'x-goog-api-key':String(config.secret),Accept:'application/json'}}));
  if(response.status === 401 || response.status === 403) throw new Error('Gemini API key was rejected');
  if(!response.ok) throw failed(response);
  const body = object(await response.json()) ?? {};
  if(!Array.isArray(body.models)) throw new Error('Gemini models response was not a list');
  const budget = numeric(config.monthlyBudgetUSD);
  if(budget !== null && budget > 0) { s.limit_usd = budget; s.primary_label = 'Configured budget'; }
  else s.primary_label = 'Active';
  s.details_json = JSON.stringify({measurement_kind:'configured',validated:true,model_count:(body.models as unknown[]).length});
}

// Raycast AI credits (unofficial website API). Mirrors
// Sources/CodexBarCore/Resources/Plugins/raycast.ts: a www.raycast.com website
// session cookie against the frontend credits route. Credits are the unit —
// never USD, never the account email. The request goes to exactly one origin,
// redirects are refused, and only `__raycast_session` plus an optional
// `csrf_token` leave the Worker. Error text never includes the cookie.
const RAYCAST_CREDITS = 'https://www.raycast.com/frontend_api/current_user/ai_credits';
const RAYCAST_AUTH_ERROR = 'Raycast website session expired — sign in at www.raycast.com/settings and paste a fresh __raycast_session cookie.';
const RAYCAST_COOKIE_NAMES = new Set(['__raycast_session','csrf_token']);
// Printable ASCII without whitespace or `;`, so a value can never split a Cookie pair.
const COOKIE_VALUE = /^[\x21-\x3a\x3c-\x7e]+$/;
// Normalize a bare session value or a Cookie header into only the permitted pairs.
// Header input keeps `__raycast_session` and an optional `csrf_token`, drops every
// other cookie, and returns null when no session pair survives. Malformed values
// (empty, control characters, `;`) are rejected rather than pasted through.
export function raycastCookie(secret:string):string|null {
  const trimmed = secret.trim();
  if(!trimmed) return null;
  const header = trimmed.replace(/^cookie:\s*/i, '');
  const pairs:string[] = [];
  // A header-like string carries a `=`; anything else is a bare value.
  if(header.includes('=')) {
    for(const part of header.split(';')) {
      const piece = part.trim();
      if(!piece) continue;
      // A nameless fragment is malformed: refuse rather than silently repair it.
      const eq = piece.indexOf('=');
      if(eq <= 0) return null;
      const name = piece.slice(0,eq).trim().toLowerCase();
      if(!RAYCAST_COOKIE_NAMES.has(name)) continue;
      const value = piece.slice(eq+1).trim();
      if(!value || !COOKIE_VALUE.test(value)) return null;
      pairs.push(`${name}=${value}`);
    }
  } else {
    // A bare session value carries no name; box it into the one permitted cookie.
    if(!COOKIE_VALUE.test(header)) return null;
    pairs.push(`__raycast_session=${header}`);
  }
  return pairs.some(pair => pair.startsWith('__raycast_session=')) ? pairs.join('; ') : null;
}
// Strict credit amount: a finite decimal number or decimal string, never negative.
function raycastAmount(value:unknown, field:string):number|null {
  if(value === undefined || value === null) return null;
  if(typeof value === 'boolean') throw new Error(`Invalid Raycast credits response: ${field}`);
  if(typeof value === 'number') {
    if(!Number.isFinite(value) || value < 0) throw new Error(`Invalid Raycast credits response: ${field}`);
    return value;
  }
  if(typeof value !== 'string') throw new Error(`Invalid Raycast credits response: ${field}`);
  const text = value.trim();
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) throw new Error(`Invalid Raycast credits response: ${field}`);
  const parsed = Number(text);
  if(!Number.isFinite(parsed) || parsed < 0) throw new Error(`Invalid Raycast credits response: ${field}`);
  return parsed;
}
const RAYCAST_PLANS:Record<string,string> = {pro:'Pro',pro_plus:'Pro+',max:'Max'};
async function raycastSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const cookie = raycastCookie(String(config.secret ?? ''));
  if(!cookie) throw new Error('No Raycast session cookie — paste the __raycast_session value or a Cookie header containing it.');
  let response:Response;
  try {
    response = await fetch(RAYCAST_CREDITS, bounded({headers:{Cookie:cookie,Accept:'application/json',Origin:'https://www.raycast.com',Referer:'https://www.raycast.com/settings','User-Agent':TYPESAFE_BROWSER_UA},redirect:'error'}));
  } catch { throw new Error('Raycast credits request could not be completed'); }
  if(response.status === 401) throw new Error(RAYCAST_AUTH_ERROR);
  if(response.status === 403) throw new Error('Raycast denied access to AI credits for this account.');
  if(response.status === 429) throw new Error('Raycast credits requests are rate limited — retrying next cycle');
  if(response.status >= 500) throw new Error(`Raycast credits API is unavailable (HTTP ${response.status})`);
  if(response.status !== 200) throw new Error(`Raycast credits request failed (HTTP ${response.status})`);
  if(response.redirected) throw new Error('Raycast credits request was redirected; refusing to follow');
  let decoded:unknown;
  try { decoded = await response.json(); } catch { throw new Error('Invalid Raycast credits response: expected JSON'); }
  const root = object(decoded);
  if(!root) throw new Error('Invalid Raycast credits response: expected an object');
  const remaining = raycastAmount(root.remaining_balance_credits,'remaining_balance_credits');
  const total = raycastAmount(root.total_balance_credits,'total_balance_credits');
  if(remaining === null && total === null) throw new Error('Invalid Raycast credits response: no credit amounts');
  let renewal:string|null = null;
  if(root.next_credits_at !== undefined && root.next_credits_at !== null) {
    if(typeof root.next_credits_at !== 'string' || !isoDate(root.next_credits_at)) throw new Error('Invalid Raycast credits response: next_credits_at');
    renewal = isoDate(root.next_credits_at);
  }
  const funding = object(root.funding_subscription);
  const rawTier = typeof funding?.tier === 'string' ? funding.tier.trim() : '';
  const tier = rawTier ? (RAYCAST_PLANS[rawTier] ?? rawTier) : null;
  s.remaining_percent = remaining !== null && total !== null && total > 0 ? Math.min(100, Math.max(0, 100 * remaining / total)) : null;
  s.reset_at = renewal;
  s.primary_label = remaining !== null && total !== null ? `${remaining} / ${total} credits left` : remaining !== null ? `${remaining} credits left` : null;
  s.details_json = JSON.stringify({measurement_kind:'credits',window:'Credits',remaining_credits:remaining,total_credits:total,next_credits_at:renewal,...(tier ? {tier} : {})});
}

// Higgsfield subscription plan, manually reported. The API-key balance above is a
// separate account identity (`higgsfield`); this one is `higgsfield-plan` and makes
// no request at all. There is no verified live Worker contract for the website
// subscription, so the snapshot only ever reflects what the user entered: never a
// zero, never a date unless the user typed one, and never a claim of a live reading.
// The observation stamp is the vault entry's own edit time, so a cron re-read of
// unchanged local values cannot restamp the reading as freshly measured.
async function higgsfieldPlanSnapshot(config:Record<string,unknown>, s:Snapshot, reportedAt:string|null) {
  // A manual entry carries no credential; never fall through to an API call.
  if(config.manual !== true) throw new Error('Higgsfield Plan is a manual entry with no live contract to read');
  const remaining = credit(config.creditBalance);
  if(remaining === null) throw new Error('Higgsfield Plan needs a manually reported remaining credit balance');
  const allotment = credit(config.monthlyBudget);
  if(allotment !== null && allotment <= 0) throw new Error('Higgsfield Plan monthly allotment must be above zero');
  // The renewal is the user's date, not a billing-cycle inference. Blank or legacy
  // entries stay null; an unparseable stored value is treated as absent so a
  // corrupt date never blocks the credit balance the user did report.
  const renewalRaw = config.renewalAt;
  const renewal = renewalRaw === undefined || renewalRaw === null || renewalRaw === ''
    ? null : isoDate(renewalRaw);
  s.remaining_percent = allotment !== null ? Math.min(100, Math.max(0, 100 * remaining / allotment)) : null;
  s.reset_at = renewal;
  s.primary_label = `${remaining} credits (manual)`;
  // Provenance: the user's edit is the observation moment. `updated_at` and
  // `reported_at` both carry it, so a cron pass neither restamps the reading
  // nor writes a row that looks freshly measured.
  const observedAt = reportedAt ?? s.updated_at;
  s.updated_at = observedAt;
  s.last_success_at = observedAt;
  s.details_json = JSON.stringify({measurement_kind:'credits',window:'Credits',tier:'Manual',source:'manual',status:'manual',manual:true,verified:false,reported_at:observedAt,renewal_at:renewal,remaining_credits:remaining,monthly_credits:allotment});
}

async function customSnapshot(config:Record<string,unknown>, snapshot:Snapshot) {
  const url = validateEndpointUrl(config.url);
  const header = validateAuthHeader(config.authHeader);
  const headers = new Headers();
  if(header && config.secret) headers.set(header, [config.authPrefix,config.secret].filter(Boolean).join(' '));
  const response = await fetch(url.toString(),bounded({headers,redirect:'error'}));
  if(!response.ok) throw failed(response);
  const data = await response.json();
  const remaining = numeric(path(data,config.remainingPath));
  if(remaining === null) throw new Error(`custom_endpoint remainingPath "${String(config.remainingPath)}" did not resolve to a number`);
  const limit = numeric(path(data,config.limitPath));
  snapshot.reset_at = isoDate(path(data,config.resetAtPath));
  if(config.currency === 'USD') {
    snapshot.remaining_usd = remaining;
    snapshot.limit_usd = limit;
    return;
  }
  snapshot.primary_label = `${remaining} remaining`;
  snapshot.remaining_percent = limit !== null && limit > 0 ? Math.max(0,Math.min(100,100*remaining/limit)) : null;
  snapshot.details_json = JSON.stringify({measurement_kind:'unknown',remaining,limit});
}

async function cloudSnapshot(env:Env, e:Entry, existing:Snapshot|null, now:Date):Promise<{snapshot:Snapshot; openai:OpenAIGuard|null}> {
  const s:Snapshot={provider_id:e.provider_id,display_name:e.label,source:'cloud',status:'ok',updated_at:now.toISOString()};
  // Multi-account entries persist under the full id but dispatch by the base id, so
  // `openai:work` runs the OpenAI fetcher and writes an `openai:work` snapshot.
  const base = baseProviderId(e.provider_id);
  let openai:OpenAIGuard|null = null;
  try { const config=await decrypt(env.VAULT_MASTER_KEY,e.encrypted_payload,e.iv); let response:Response;
   if(e.kind==='api_key' && isOAuthConfig(config) && base==='codex') await codexSnapshot(env,e,config,s);
   else if(e.kind==='api_key' && isOAuthConfig(config) && base==='claude') await claudePlanSnapshot(env,e,config,s);
   else if(e.kind==='api_key' && base==='grok') await grokSnapshot(config,s);
   else if(base==='refuseless' && e.kind==='api_key') { response=await fetchWithRetry('https://api.refuseless.com/v1/credits',{headers:{Authorization:`Bearer ${config.secret}`}}); if(!response.ok) throw failed(response); const data=await response.json() as Record<string,unknown>; s.details_json=JSON.stringify({balance:data.balance,reserved:data.reserved,key_spent:data.key_spent}); const available=numeric(data.available); if(available===null) { s.status='error'; s.details_json=mergeError(s.details_json,`Refuseless "available" was missing or non-numeric (${JSON.stringify(data.available ?? null)})`); } else { s.remaining_usd=available; s.limit_usd=numeric(data.key_limit); } }
   else if(base==='openrouter' && e.kind==='api_key') await openrouterSnapshot(config,s);
   else if(base==='deepseek' && e.kind==='api_key') await deepseekSnapshot(config,s);
   else if(base==='claudeplatform' && e.kind==='api_key') await claudePlatformSnapshot(config,s,now);
   else if(base==='commandcode' && e.kind==='api_key') await commandCodeSnapshot(config,s);
   else if(base==='opencode' && e.kind==='api_key') await openCodeSnapshot(config,s);
   else if(base==='opendesign' && e.kind==='api_key') await openDesignSnapshot(config,s);
   else if(base==='typesafe' && e.kind==='api_key') await typesafeSnapshot(config,s);
   else if(base==='tavily' && e.kind==='api_key') await tavilySnapshot(config,s);
   else if(base==='apify' && e.kind==='api_key') await apifySnapshot(config,s);
   else if(base==='scrapecreators' && e.kind==='api_key') await scrapeCreatorsSnapshot(config,s);
   else if(base==='serper' && e.kind==='api_key') await serperSnapshot(config,s);
   else if(base==='brightdata' && e.kind==='api_key') await brightdataSnapshot(config,s);
   else if(base==='exa' && e.kind==='api_key') await exaSnapshot(config,s,now);
   else if(base==='higgsfield' && e.kind==='api_key') await higgsfieldSnapshot(config,s);
   else if(base==='gemini' && e.kind==='api_key') await geminiSnapshot(config,s);
   else if(base==='elevenlabs' && e.kind==='api_key') await elevenlabsSnapshot(config,s);
   else if(base==='fishaudio' && e.kind==='api_key') await fishAudioSnapshot(config,s);
   else if(base==='kieai' && e.kind==='api_key') await kieaiSnapshot(config,s);
   else if(base==='scaledown' && e.kind==='api_key') await scaledownSnapshot(config,s);
   else if(base==='raycast' && e.kind==='api_key') await raycastSnapshot(config,s);
   else if(base==='higgsfield-plan' && e.kind==='api_key') await higgsfieldPlanSnapshot(config,s,e.updated_at ?? null);
   else if(base==='openai' && e.kind==='openai_budget') openai=await openaiSnapshot(env,e,existing,config,s,now);
   else await customSnapshot(config,s);
   if(s.status === 'ok') {
     const details = s.details_json ? JSON.parse(s.details_json) : {};
     details.measurement_kind ??= s.remaining_usd != null ? 'balance' : details.remaining_credits != null ? 'credits' : 'quota';
     if(s.remaining_usd != null || s.limit_usd != null) details.currency ??= 'USD';
     s.details_json = JSON.stringify(details);
   }
   if(s.status==='ok' && s.remaining_usd!=null && s.limit_usd!=null && s.limit_usd>0) s.remaining_percent=100*s.remaining_usd/s.limit_usd;
  } catch(error) { if(error instanceof RenewalInProgress || error instanceof OpenAICoolingDown) throw error; s.status='error'; s.details_json=mergeError(existing?.details_json ?? s.details_json,message(error)); }
  if(s.status==='error') preserveLastGood(s,existing);
  return {snapshot:s, openai};
}

const includes = (list:readonly string[], id:string) => list.includes(baseProviderId(id));
const handles = (e:Entry) => (e.kind==='api_key' && includes(NATIVE_API_KEY_PROVIDERS,e.provider_id)) || (e.kind==='api_key' && includes(NATIVE_SESSION_PROVIDERS,e.provider_id)) || (e.kind==='api_key' && includes(NATIVE_CREDIT_PROVIDERS,e.provider_id)) || (e.kind==='api_key' && includes(OAUTH_PROVIDERS,e.provider_id)) || (e.kind==='api_key' && baseProviderId(e.provider_id)==='grok') || (baseProviderId(e.provider_id)==='openai' && e.kind==='openai_budget') || e.kind==='custom_endpoint';

// Refreshes one vault entry: compute the new snapshot and persist it. Never throws
// for a provider failure — errors land in the snapshot so one failing provider
// cannot abort the others running alongside it.
export async function refreshEntry(env:Env, e:Entry, existing:Snapshot|null, now=new Date()):Promise<Snapshot|null> {
  if(!handles(e)) return null;
  let s:Snapshot, openai:OpenAIGuard|null = null;
  try { ({snapshot:s, openai}=await cloudSnapshot(env,e,existing,now)); }
  catch(error) { if(error instanceof RenewalInProgress || error instanceof OpenAICoolingDown) return null; s={provider_id:e.provider_id,display_name:e.label,source:'cloud',status:'error',updated_at:now.toISOString(),details_json:mergeError(existing?.details_json ?? null,message(error))}; preserveLastGood(s,existing); }
  // The snapshot write is conditional on the same lease/credential guard the
  // response was produced under, so a stale response cannot overwrite a newer
  // reading or recreate a row for a credential that was rotated or deleted.
  // The lease is held until that write lands, then released for the next run.
  try { const saved = await saveSnapshot(env.DB,s,openai ? openaiSnapshotGuard(openai) : undefined); if(!saved.meta.changes) return null; }
  catch(error) { throw new Error(`${e.provider_id} snapshot write failed: ${message(error)}`); }
  finally { if(openai) await releaseOpenAILease(env.DB, openai.scope, openai.owner); }
  return s;
}

// `only` restricts the refresh to a single vault entry (used by PUT ?refresh=1).
export async function refresh(env:Env, now=new Date(), only?:string) {
  const entries = only ? env.DB.prepare('SELECT * FROM vault_entries WHERE id=?').bind(only) : env.DB.prepare('SELECT * FROM vault_entries');
  const targets = (await entries.all<Entry>()).results.filter(handles);
  const snapshots = only ? env.DB.prepare('SELECT * FROM snapshots WHERE provider_id=?').bind(targets[0]?.provider_id ?? only) : env.DB.prepare('SELECT * FROM snapshots');
  const existing = new Map((await snapshots.all<Snapshot>()).results.map(row=>[row.provider_id,row]));
  // Rapid taps + cron can both fire while a single-use rotating refresh_token is in
  // flight; the loser's token is already stale. A bulk refresh skips OAuth entries
  // whose snapshot is still fresh and healthy. A forced single-entry refresh never does.
  const FORCED_FRESH_MS = 25_000;
  // Per-provider cooldowns skip a bulk refresh when the last reading is still fresh:
  // 25s for rotating OAuth tokens, and a long 120s window for Tavily, whose API
  // rate-limits hard enough that back-to-back calls return 429.
  const cooldownFor = (e:Entry):number =>
    includes(OAUTH_PROVIDERS,e.provider_id) ? FORCED_FRESH_MS
    : baseProviderId(e.provider_id) === 'tavily' ? TAVILY_COOLDOWN_MS
    : 0;
  const canSkip = (e:Entry) => {
    if(only) return false;
    const row = existing.get(e.provider_id);
    if(!row || row.status !== 'ok') return false;
    const updated = Date.parse(row.updated_at);
    if(!Number.isFinite(updated)) return false;
    if(row.source === 'mac' && now.getTime() - updated < MAC_FRESH_MS) return true;
    const cooldown = cooldownFor(e);
    return cooldown > 0 && now.getTime() - updated < cooldown;
  };
  // Fan out every provider at once; a rejection or hang is contained per entry.
  // OpenAI API entries are the exception: every attempt for one organization
  // takes the same persisted slot, so fanning them out would only make all but
  // one stand down. They are dispatched sequentially (fairness and per-account
  // progress are otherwise unchanged) so each gets its turn in one run.
  const runOne = (e:Entry) => canSkip(e) ? Promise.resolve(null) : refreshEntry(env,e,existing.get(e.provider_id) ?? null,now);
  const openaiTargets = targets.filter(e => baseProviderId(e.provider_id) === 'openai');
  const otherTargets = targets.filter(e => baseProviderId(e.provider_id) !== 'openai');
  const results = await Promise.allSettled(otherTargets.map(runOne));
  for(const e of openaiTargets) results.push(...await Promise.allSettled([runOne(e)]));
  // A full refresh is the only place that can safely sweep: drop cloud snapshots whose
  // vault entry no longer exists. saveSnapshot guards against new zombies; this clears
  // any that were written before the guard (or between a delete and the next refresh).
  if(!only) await env.DB.prepare("DELETE FROM snapshots WHERE source = 'cloud' AND provider_id NOT IN (SELECT provider_id FROM vault_entries)").run();
  // Only advance the 'cloud' sync timestamp when the run actually synced something:
  // at least one entry produced an 'ok' snapshot that persisted to the DB, or there
  // were no entries to sync at all. A total failure must not look freshly synced.
  const counts = {updated:0,skipped:0,providerFailures:0,writeFailures:0};
  for(const result of results) {
    if(result.status === 'rejected') counts.writeFailures++;
    else if(!result.value) counts.skipped++;
    else if(result.value.status === 'ok') counts.updated++;
    else counts.providerFailures++;
  }
  if(counts.updated || (!only && targets.length === 0)) {
    await env.DB.prepare("INSERT INTO sync_metadata (source,updated_at) VALUES ('cloud',?) ON CONFLICT(source) DO UPDATE SET updated_at=MAX(updated_at,excluded.updated_at)").bind(now.toISOString()).run();
  }
  return counts;
}
