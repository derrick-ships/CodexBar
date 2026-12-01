// Mobile OAuth PKCE sign-in for the Plan providers (ChatGPT Plan `codex`,
// Claude Plan `claude`). The desktop apps use a localhost loopback redirect
// that a phone cannot receive, so the dashboard starts the flow with PKCE here,
// lets the phone paste back the resulting code (or the whole callback URL), and
// exchanges it for tokens that land in the encrypted vault.
import {decrypt, encrypt} from './crypto';
import {refresh} from './refresh';
import type {Env, Snapshot} from './types';
import {CLAUDE_AUTHORIZE_URL, CLAUDE_CLIENT_ID, CLAUDE_REDIRECT_URI, CLAUDE_SCOPE, CODEX_CLIENT_ID, CODEX_REDIRECT_URI, challengeFor, exchangeCode, randomState, randomVerifier, timingSafeEqual, type OAuthProvider, type TokenSet} from './oauth-tokens';

const PKCE_COOKIE = 'ub_pkce';
const PKCE_TTL_SECONDS = 600;
const COOKIE_FLAGS = 'HttpOnly; Secure; SameSite=Lax; Path=/';
const bad = (message:string, status=400) => Response.json({error:message},{status});
const isObject = (v:unknown):v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isProvider = (v:unknown):v is OAuthProvider => v === 'codex' || v === 'claude';

// The PKCE record is one self-contained cookie: a single AES-GCM payload whose
// 12-byte IV rides inside the cookie value, so no extra cookie is needed.
function cookieFor(r:Request, name:string):string|undefined {
  return r.headers.get('Cookie')?.split(';').map(x => x.trim()).find(x => x.startsWith(name + '='))?.slice(name.length + 1);
}

export async function start(r:Request, env:Env):Promise<Response> {
  const body:unknown = await r.json().catch(() => null);
  if(!isObject(body) || !isProvider(body.provider)) return bad('Invalid provider');
  const provider = body.provider;
  const verifier = randomVerifier();
  const challenge = await challengeFor(verifier);
  const state = randomState();
  const record = await encrypt(env.VAULT_MASTER_KEY, {provider, code_verifier:verifier, state, exp: Math.floor(Date.now() / 1000) + PKCE_TTL_SECONDS});
  const value = `${record.iv}.${record.encrypted_payload}`;
  const authorize = provider === 'codex'
    ? (() => { const url = new URL('https://auth.openai.com/oauth/authorize'); url.search = new URLSearchParams({response_type:'code',client_id:CODEX_CLIENT_ID,redirect_uri:CODEX_REDIRECT_URI,scope:'openid profile email offline_access',code_challenge:challenge,code_challenge_method:'S256',state,id_token_add_organizations:'true',codex_cli_simplified_flow:'true'}).toString(); return url.toString(); })()
    : (() => { const url = new URL(CLAUDE_AUTHORIZE_URL); url.search = new URLSearchParams({code:'true',client_id:CLAUDE_CLIENT_ID,response_type:'code',redirect_uri:CLAUDE_REDIRECT_URI,scope:CLAUDE_SCOPE,code_challenge:challenge,code_challenge_method:'S256',state}).toString(); return url.toString(); })();
  return Response.json({authorize_url:authorize,provider,mode:provider === 'claude' ? 'code' : 'redirect_url'},{headers:{'Set-Cookie':`${PKCE_COOKIE}=${value}; ${COOKIE_FLAGS}; Max-Age=${PKCE_TTL_SECONDS}`}});
}

type Parsed = {code:string; state:string|null};
// Accepts a full callback URL, Claude's `code#state` paste, or a bare code.
export function parseCallback(provider:OAuthProvider, input:string):Parsed {
  const trimmed = input.trim();
  if(!trimmed) throw new Error('Authorization code is required');
  if(/^https?:\/\//i.test(trimmed)) {
    let url:URL;
    try { url = new URL(trimmed); } catch { throw new Error('Callback URL is invalid'); }
    const code = url.searchParams.get('code');
    if(!code) throw new Error('Callback URL had no code');
    return {code, state: url.searchParams.get('state')};
  }
  if(provider === 'claude' && trimmed.includes('#')) {
    const [code, state] = trimmed.split('#');
    if(!code || !state) throw new Error('Claude callback must be code#state');
    return {code, state};
  }
  return {code: trimmed, state: null};
}

async function readPkce(r:Request, env:Env, provider:OAuthProvider):Promise<{code_verifier:string; state:string}> {
  const raw = cookieFor(r, PKCE_COOKIE);
  if(!raw) throw new Error('Sign-in session expired — start again');
  const dot = raw.indexOf('.');
  if(dot <= 0) throw new Error('Sign-in session expired — start again');
  let record:Record<string,unknown>;
  try { record = await decrypt(env.VAULT_MASTER_KEY, raw.slice(dot + 1), raw.slice(0, dot)); } catch { throw new Error('Sign-in session expired — start again'); }
  if(record.provider !== provider) throw new Error('Sign-in provider did not match');
  const exp = Number(record.exp), verifier = record.code_verifier, state = record.state;
  if(!Number.isFinite(exp) || exp * 1000 < Date.now() || typeof verifier !== 'string' || typeof state !== 'string') throw new Error('Sign-in session expired — start again');
  return {code_verifier:verifier, state};
}

// `claude setup-token` mints a 1-year `sk-ant-oat01-...` access token. It is saved
// straight as the vault credential: no PKCE exchange, no refresh token, no expiry
// bookkeeping (the token itself carries its lifetime).
export const CLAUDE_SETUP_TOKEN_PREFIX = 'sk-ant-oat';

export async function complete(r:Request, env:Env, now=new Date()):Promise<Response> {
  const body:unknown = await r.json().catch(() => null);
  if(!isObject(body) || !isProvider(body.provider) || typeof body.input !== 'string') return bad('Invalid provider or input');
  const provider = body.provider;
  const mode = body.mode ?? 'create';
  if(mode !== 'create' && mode !== 'update') return bad('Invalid account operation');
  const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
  if(slug && !/^[a-z0-9][a-z0-9._-]{0,40}$/.test(slug)) return bad('Invalid account slug');
  const id = mode === 'update' ? body.id : slug ? `${provider}:${slug}` : provider;
  if(typeof id !== 'string' || !id || id.length > 2048) return bad('Invalid account id');
  const entry = await env.DB.prepare('SELECT provider_id,label,encrypted_payload FROM vault_entries WHERE id=?').bind(id)
    .first<{provider_id:string;label:string;encrypted_payload:string}>();
  if(mode === 'update' && (!entry || entry.provider_id.split(':')[0] !== provider)) return bad('Account not found',404);
  if(mode === 'create' && entry) return bad('This account already exists. Choose another account name or reconnect the existing account.',409);
  const provided = typeof body.label === 'string' ? body.label.trim() : '';
  if(provided.length > 80) return bad('Account label is too long');
  const defaultLabel = provider === 'codex' ? 'ChatGPT Plan' : 'Claude Plan';
  const label = provided || entry?.label || (slug ? `${defaultLabel} · ${slug}` : defaultLabel);
  const clear = {'Set-Cookie': `${PKCE_COOKIE}=; ${COOKIE_FLAGS}; Max-Age=0`};
  const pasted = body.input.trim();
  // A pasted setup token needs no PKCE session: it is not an authorization code.
  const setupToken = provider === 'claude' && pasted.startsWith(CLAUDE_SETUP_TOKEN_PREFIX);
  let tokens:TokenSet;
  if(setupToken) tokens = {access_token:pasted};
  else {
    let pkce:{code_verifier:string; state:string};
    let parsed:Parsed;
    try { pkce = await readPkce(r, env, provider); } catch(error) { return bad(error instanceof Error ? error.message : 'Sign-in session expired'); }
    try { parsed = parseCallback(provider, body.input); } catch(error) { return bad(error instanceof Error ? error.message : 'Invalid input'); }
    // A state travelled back with the code, so it must match the one we issued.
    if(parsed.state !== null && !timingSafeEqual(parsed.state, pkce.state)) return bad('OAuth state did not match', 400);
    try { tokens = await exchangeCode(provider, parsed.code, pkce.code_verifier, provider === 'claude' ? pkce.state : null); } catch(error) { return Response.json({error:error instanceof Error ? error.message : 'Token exchange failed'},{status:502,headers:clear}); }
  }

  const expiresAt = tokens.expires_in ? new Date(now.getTime() + tokens.expires_in * 1000).toISOString() : null;
  const config = {oauth:true,access_token:tokens.access_token,refresh_token:tokens.refresh_token ?? null,expires_at:expiresAt,account_id:tokens.account_id ?? null};
  const encrypted = await encrypt(env.VAULT_MASTER_KEY, config);
  // Create and reconnect are distinct operations. A racing create can never
  // overwrite the winner, and an edit cannot resurrect a removed credential.
  const saved = mode === 'create'
    ? await env.DB.prepare('INSERT INTO vault_entries (id,provider_id,label,kind,encrypted_payload,iv,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .bind(id,id,label,'api_key',encrypted.encrypted_payload,encrypted.iv,now.toISOString()).run()
    : await env.DB.prepare('UPDATE vault_entries SET label=?,encrypted_payload=?,iv=?,updated_at=? WHERE id=? AND encrypted_payload=?')
        .bind(label,encrypted.encrypted_payload,encrypted.iv,now.toISOString(),id,entry!.encrypted_payload).run();
  if(!saved.meta.changes) return Response.json({error:'Account changed during sign-in. Reopen it and try again.'},{status:409,headers:clear});
  let snapshot:Snapshot|null = null;
  try { await refresh(env, now, id); snapshot = await env.DB.prepare('SELECT * FROM snapshots WHERE provider_id = ?').bind(id).first<Snapshot>(); } catch { /* sign-in succeeded; usage refresh can retry later */ }
  return Response.json({ok:true,id,...(snapshot ? {snapshot} : {})},{headers:clear});
}
