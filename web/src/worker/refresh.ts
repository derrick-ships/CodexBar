import {decrypt} from './crypto';
import {saveSnapshot, type Env, type Snapshot} from './types';
type Entry = {provider_id:string;label:string;kind:string;encrypted_payload:string;iv:string};

const RESERVED_HEADERS = new Set(['host','cookie','content-length','transfer-encoding','connection','upgrade','proxy-authorization']);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PRIVATE_SUFFIXES = ['.localhost','.local','.internal','.home.arpa','.lan','.localdomain','.intranet','.corp'];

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

export async function refresh(env:Env, now=new Date()) { const entries=(await env.DB.prepare('SELECT * FROM vault_entries').all<Entry>()).results; for(const e of entries) { if(!((e.provider_id==='refuseless' && e.kind==='api_key') || (e.provider_id==='openai' && e.kind==='openai_budget') || e.kind==='custom_endpoint')) continue;
  const existing=await env.DB.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(e.provider_id).first<Snapshot>();
  const s:Snapshot={provider_id:e.provider_id,display_name:e.label,source:'cloud',status:'ok',updated_at:now.toISOString()};
  try { const config=await decrypt(env.VAULT_MASTER_KEY,e.encrypted_payload,e.iv); let response:Response;
   if(e.provider_id==='refuseless' && e.kind==='api_key') { response=await fetch('https://api.refuseless.com/v1/credits',{headers:{Authorization:`Bearer ${config.secret}`}}); if(!response.ok) throw new Error('provider failed'); const data=await response.json() as Record<string,unknown>; s.details_json=JSON.stringify({balance:data.balance,reserved:data.reserved,key_spent:data.key_spent}); const available=numeric(data.available); if(available===null) { s.status='error'; s.details_json=mergeError(s.details_json,`Refuseless "available" was missing or non-numeric (${JSON.stringify(data.available ?? null)})`); } else { s.remaining_usd=available; s.limit_usd=numeric(data.key_limit); } }
   else if(e.provider_id==='openai' && e.kind==='openai_budget') { const cycle=billingCycle(Number(config.resetDayOfMonth),now); response=await fetch(`https://api.openai.com/v1/organization/costs?start_time=${Math.floor(cycle.start.getTime()/1000)}`,{headers:{Authorization:`Bearer ${config.adminApiKey}`}}); if(!response.ok) throw new Error('provider failed'); const data=await response.json() as {data?:{results?:{amount?:{value?:number}}[]}[];has_more?:boolean;next_page?:string}; let spent=0; let page=data; for(;;) { for(const bucket of page.data ?? []) for(const result of bucket.results ?? []) spent+=Number(result.amount?.value ?? 0); if(!page.has_more) break; if(!page.next_page) throw new Error('missing page'); const next=await fetch(`https://api.openai.com/v1/organization/costs?start_time=${Math.floor(cycle.start.getTime()/1000)}&page=${encodeURIComponent(page.next_page)}`,{headers:{Authorization:`Bearer ${config.adminApiKey}`}}); if(!next.ok) throw new Error('provider failed'); page=await next.json() as typeof data; } s.limit_usd=Number(config.monthlyBudgetUSD); s.remaining_usd=Math.max(0,s.limit_usd-spent); s.reset_at=cycle.next.toISOString(); s.details_json=JSON.stringify({spent}); }
   else { const url=validateEndpointUrl(config.url); const header=validateAuthHeader(config.authHeader); const headers=new Headers(); if(header && config.secret) headers.set(header,`${config.authPrefix || ''}${config.authPrefix ? ' ' : ''}${config.secret}`); response=await fetch(url.toString(),{headers,redirect:'error'}); if(!response.ok) throw new Error('provider failed'); const data=await response.json(); const remaining=numeric(path(data,config.remainingPath)); if(remaining===null) { s.status='error'; s.details_json=mergeError(s.details_json,`custom_endpoint remainingPath "${String(config.remainingPath)}" did not resolve to a number`); } else { s.remaining_usd=remaining; s.limit_usd=numeric(path(data,config.limitPath)); const reset=path(data,config.resetAtPath); if(typeof reset==='string') s.reset_at=reset; } }
   if(s.status==='ok' && s.remaining_usd!=null && s.limit_usd!=null && s.limit_usd>0) s.remaining_percent=100*s.remaining_usd/s.limit_usd;
  } catch(error) { s.status='error'; s.details_json=mergeError(existing?.details_json ?? s.details_json,message(error)); }
  if(s.status==='error') preserveLastGood(s,existing);
  await saveSnapshot(env.DB,s);
 } await env.DB.prepare("INSERT INTO sync_metadata (source,updated_at) VALUES ('cloud',?) ON CONFLICT(source) DO UPDATE SET updated_at=excluded.updated_at").bind(now.toISOString()).run(); }
