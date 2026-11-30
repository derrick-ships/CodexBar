import {decrypt} from './crypto';
import {saveSnapshot, type Env, type Snapshot} from './types';
type Entry = {id:string;provider_id:string;label:string;kind:string;encrypted_payload:string;iv:string};

const RESERVED_HEADERS = new Set(['host','cookie','content-length','transfer-encoding','connection','upgrade','proxy-authorization']);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_SUFFIXES = ['.localhost','.local','.internal','.home.arpa','.lan','.localdomain','.intranet','.corp'];

// Per-provider request budget. A single slow upstream must never stall the whole refresh.
export const REQUEST_TIMEOUT_MS = 8000;
// Native providers served by the cloud refresh runner (no custom endpoint config needed).
export const NATIVE_API_KEY_PROVIDERS = ['refuseless','openrouter','deepseek'] as const;

// Validates an outbound custom-endpoint URL. Blocks SSRF targets: credentials,
// IP literals (v4/v6), localhost, private and link-local hostnames.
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
function numeric(value:unknown):number|null { if(value===null || value===undefined || value==='') return null; const n=Number(value); return Number.isFinite(n)?n:null; }
function message(error:unknown) { return error instanceof Error ? error.message : 'provider failed'; }
function mergeError(details:string|null|undefined, text:string):string { let base:Record<string,unknown>={}; if(typeof details==='string') { try { const parsed:unknown=JSON.parse(details); if(parsed && typeof parsed==='object' && !Array.isArray(parsed)) base=parsed as Record<string,unknown>; } catch {} } return JSON.stringify({...base,error:text}); }
function preserveLastGood(s:Snapshot, existing:Snapshot|null) { if(!existing) return; s.remaining_usd??=existing.remaining_usd ?? null; s.limit_usd??=existing.limit_usd ?? null; s.remaining_percent??=existing.remaining_percent ?? null; s.reset_at??=existing.reset_at ?? null; }
// Every outbound provider call is bounded so a hung upstream cannot block the refresh batch.
const bounded = (init:RequestInit = {}):RequestInit => ({...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)});
const failed = (response:Response) => new Error(response.status === 429 ? 'provider rate limited' : `provider failed (${response.status})`);

// OpenRouter credits: GET /api/v1/credits -> {data:{total_credits,total_usage}}.
async function openrouterSnapshot(config:Record<string,unknown>, s:Snapshot) {
  const response = await fetch('https://openrouter.ai/api/v1/credits', bounded({headers:{Authorization:`Bearer ${config.secret}`}}));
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
  const response = await fetch('https://api.deepseek.com/user/balance', bounded({headers:{Authorization:`Bearer ${config.secret}`,Accept:'application/json'}}));
  if(!response.ok) throw failed(response);
  const body = await response.json() as {is_available?:unknown;balance_infos?:unknown};
  const infos = Array.isArray(body.balance_infos) ? body.balance_infos.filter((x):x is Record<string,unknown> => !!x && typeof x === 'object') : [];
  const info = infos.find(x => String(x.currency).toUpperCase() === 'USD') ?? infos[0];
  const balance = numeric(info?.total_balance);
  const available = body.is_available === true || body.is_available === 'true';
  if(balance === null) { s.status='error'; s.details_json=mergeError(s.details_json,`DeepSeek balance_infos had no numeric total_balance (${JSON.stringify(body.balance_infos ?? null)})`); return; }
  s.remaining_usd = balance;
  s.details_json = JSON.stringify({is_available:available,currency:info?.currency ?? null,total_balance:balance,balance_infos:infos});
}

async function cloudSnapshot(env:Env, e:Entry, existing:Snapshot|null, now:Date):Promise<Snapshot> {
  const s:Snapshot={provider_id:e.provider_id,display_name:e.label,source:'cloud',status:'ok',updated_at:now.toISOString()};
  try { const config=await decrypt(env.VAULT_MASTER_KEY,e.encrypted_payload,e.iv); let response:Response;
   if(e.provider_id==='refuseless' && e.kind==='api_key') { response=await fetch('https://api.refuseless.com/v1/credits',bounded({headers:{Authorization:`Bearer ${config.secret}`}})); if(!response.ok) throw failed(response); const data=await response.json() as Record<string,unknown>; s.details_json=JSON.stringify({balance:data.balance,reserved:data.reserved,key_spent:data.key_spent}); const available=numeric(data.available); if(available===null) { s.status='error'; s.details_json=mergeError(s.details_json,`Refuseless "available" was missing or non-numeric (${JSON.stringify(data.available ?? null)})`); } else { s.remaining_usd=available; s.limit_usd=numeric(data.key_limit); } }
   else if(e.provider_id==='openrouter' && e.kind==='api_key') await openrouterSnapshot(config,s);
   else if(e.provider_id==='deepseek' && e.kind==='api_key') await deepseekSnapshot(config,s);
   else if(e.provider_id==='openai' && e.kind==='openai_budget') { const cycle=billingCycle(Number(config.resetDayOfMonth),now); const start=Math.floor(cycle.start.getTime()/1000); const auth={Authorization:`Bearer ${config.adminApiKey}`}; response=await fetch(`https://api.openai.com/v1/organization/costs?start_time=${start}`,bounded({headers:auth})); if(!response.ok) throw failed(response); const data=await response.json() as {data?:{results?:{amount?:{value?:number}}[]}[];has_more?:boolean;next_page?:string}; let spent=0; let page=data; for(;;) { for(const bucket of page.data ?? []) for(const result of bucket.results ?? []) spent+=Number(result.amount?.value ?? 0); if(!page.has_more) break; if(!page.next_page) throw new Error('missing page'); const next=await fetch(`https://api.openai.com/v1/organization/costs?start_time=${start}&page=${encodeURIComponent(page.next_page)}`,bounded({headers:auth})); if(!next.ok) throw failed(next); page=await next.json() as typeof data; } s.limit_usd=Number(config.monthlyBudgetUSD); s.remaining_usd=Math.max(0,s.limit_usd-spent); s.reset_at=cycle.next.toISOString(); s.details_json=JSON.stringify({spent}); }
   else { const url=validateEndpointUrl(config.url); const header=validateAuthHeader(config.authHeader); const headers=new Headers(); if(header && config.secret) headers.set(header,`${config.authPrefix || ''}${config.authPrefix ? ' ' : ''}${config.secret}`); response=await fetch(url.toString(),bounded({headers,redirect:'error'})); if(!response.ok) throw failed(response); const data=await response.json(); const remaining=numeric(path(data,config.remainingPath)); if(remaining===null) { s.status='error'; s.details_json=mergeError(s.details_json,`custom_endpoint remainingPath "${String(config.remainingPath)}" did not resolve to a number`); } else { s.remaining_usd=remaining; s.limit_usd=numeric(path(data,config.limitPath)); const reset=path(data,config.resetAtPath); if(typeof reset==='string') s.reset_at=reset; } }
   if(s.status==='ok' && s.remaining_usd!=null && s.limit_usd!=null && s.limit_usd>0) s.remaining_percent=100*s.remaining_usd/s.limit_usd;
  } catch(error) { s.status='error'; s.details_json=mergeError(existing?.details_json ?? s.details_json,message(error)); }
  if(s.status==='error') preserveLastGood(s,existing);
  return s;
}

const handles = (e:Entry) => (e.kind==='api_key' && (NATIVE_API_KEY_PROVIDERS as readonly string[]).includes(e.provider_id)) || (e.provider_id==='openai' && e.kind==='openai_budget') || e.kind==='custom_endpoint';

// Refreshes one vault entry: compute the new snapshot and persist it. Never throws
// for a provider failure — errors land in the snapshot so one failing provider
// cannot abort the others running alongside it.
export async function refreshEntry(env:Env, e:Entry, existing:Snapshot|null, now=new Date()):Promise<Snapshot|null> {
  if(!handles(e)) return null;
  let s:Snapshot;
  try { s=await cloudSnapshot(env,e,existing,now); }
  catch(error) { s={provider_id:e.provider_id,display_name:e.label,source:'cloud',status:'error',updated_at:now.toISOString(),details_json:mergeError(existing?.details_json ?? null,message(error))}; preserveLastGood(s,existing); }
  try { await saveSnapshot(env.DB,s); } catch(error) { throw new Error(`${e.provider_id} snapshot write failed: ${message(error)}`); }
  return s;
}

// `only` restricts the refresh to a single vault entry (used by PUT ?refresh=1).
export async function refresh(env:Env, now=new Date(), only?:string) {
  const entries=(await env.DB.prepare('SELECT * FROM vault_entries').all<Entry>()).results;
  const targets = (only ? entries.filter(e=>e.id===only) : entries).filter(handles);
  // Read every last-good snapshot once instead of one SELECT per provider.
  const existing = new Map<string,Snapshot>();
  for(const row of (await env.DB.prepare('SELECT * FROM snapshots').all<Snapshot>()).results) existing.set(row.provider_id,row);
  // Fan out every provider at once; a rejection or hang is contained per entry.
  await Promise.allSettled(targets.map(e=>refreshEntry(env,e,existing.get(e.provider_id) ?? null,now)));
  await env.DB.prepare("INSERT INTO sync_metadata (source,updated_at) VALUES ('cloud',?) ON CONFLICT(source) DO UPDATE SET updated_at=excluded.updated_at").bind(now.toISOString()).run();
}
