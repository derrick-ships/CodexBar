// Shared OAuth client constants and token operations for the ChatGPT Plan and
// Claude Plan sign-in flows. Imported by both the OAuth routes (oauth.ts) and
// the cloud usage refreshers (refresh.ts) so PKCE and token shapes stay in one place.
const TIMEOUT_MS = 8000;
const enc = new TextEncoder();

export type OAuthProvider = 'codex' | 'claude';
export interface TokenSet { access_token:string; refresh_token?:string; expires_in?:number; account_id?:string|null }

export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_REDIRECT_URI = 'http://localhost:1455/auth/callback';
export const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
// The OAuth client only registers the platform.claude.com callback; any other
// redirect_uri (e.g. the older console.anthropic.com one) is rejected upstream as
// "Invalid request format". Used by BOTH the authorize URL and the token exchange.
export const CLAUDE_REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback';
export const CLAUDE_AUTHORIZE_URL = 'https://claude.com/cai/oauth/authorize';
export const CLAUDE_SCOPE = 'user:profile user:inference user:sessions:claude_code';

const b64url = (data:ArrayBuffer|Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const random = (bytes:number) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
export const randomVerifier = () => random(32);
export const randomState = () => random(16);
export const challengeFor = async (verifier:string) => b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));

// Constant-time-ish comparison for PKCE state. Both values are fixed-length
// base64url, so the length check leaks nothing useful.
export function timingSafeEqual(a:unknown, b:unknown):boolean {
  if(typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for(let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function unb64url(value:string) { const padded = value.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4 - value.length % 4) % 4); return Uint8Array.from(atob(padded), c => c.charCodeAt(0)); }
function jwtPayload(token:unknown):Record<string,unknown>|null {
  if(typeof token !== 'string') return null;
  const part = token.split('.')[1];
  if(!part) return null;
  try { const parsed:unknown = JSON.parse(new TextDecoder().decode(unb64url(part))); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string,unknown> : null; } catch { return null; }
}
// ChatGPT id_tokens carry the workspace id in the `https://api.openai.com/auth` claim.
export function codexAccountId(idToken:unknown):string|null {
  const payload = jwtPayload(idToken);
  const claim = payload?.['https://api.openai.com/auth'];
  const id = claim && typeof claim === 'object' && !Array.isArray(claim) ? (claim as Record<string,unknown>).chatgpt_account_id : null;
  return typeof id === 'string' && id ? id : null;
}

const str = (value:unknown):string|null => typeof value === 'string' && value ? value : null;

function tokenSet(body:unknown):TokenSet {
  const data = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string,unknown> : null;
  const access = str(data?.access_token);
  if(!data || !access) throw new Error('OAuth token response was missing access_token');
  const expires = Number(data.expires_in);
  return {access_token:access, refresh_token:str(data.refresh_token) ?? undefined, expires_in:Number.isFinite(expires) && expires > 0 ? expires : undefined, account_id:codexAccountId(data.id_token)};
}

// Token-endpoint POST. Error text carries only the provider label and status —
// never the response body, which could echo token material.
async function post(url:string, headers:Record<string,string>, body:string, label:string):Promise<unknown> {
  const response = await fetch(url, {method:'POST',headers,body,signal:AbortSignal.timeout(TIMEOUT_MS)});
  if(!response.ok) throw new Error(`${label}: token request failed (${response.status})`);
  try { return await response.json(); } catch { throw new Error(`${label}: token response was not JSON`); }
}

export async function exchangeCode(provider:OAuthProvider, code:string, codeVerifier:string, state?:string|null):Promise<TokenSet> {
  if(provider === 'codex') {
    const body = await post('https://auth.openai.com/oauth/token',{'Content-Type':'application/json'},JSON.stringify({grant_type:'authorization_code',client_id:CODEX_CLIENT_ID,code,code_verifier:codeVerifier,redirect_uri:CODEX_REDIRECT_URI}),'ChatGPT');
    return tokenSet(body);
  }
  const body = await post('https://platform.claude.com/v1/oauth/token',{'Content-Type':'application/json'},JSON.stringify({grant_type:'authorization_code',client_id:CLAUDE_CLIENT_ID,code,code_verifier:codeVerifier,redirect_uri:CLAUDE_REDIRECT_URI,...(state ? {state} : {})}),'Claude');
  return tokenSet(body);
}

export async function refreshAccessToken(provider:OAuthProvider, refreshToken:string):Promise<TokenSet> {
  if(provider === 'codex') {
    const body = await post('https://auth.openai.com/oauth/token',{'Content-Type':'application/json'},JSON.stringify({client_id:CODEX_CLIENT_ID,grant_type:'refresh_token',refresh_token:refreshToken,scope:'openid profile email'}),'ChatGPT');
    return tokenSet(body);
  }
  const form = new URLSearchParams({grant_type:'refresh_token',refresh_token:refreshToken,client_id:CLAUDE_CLIENT_ID}).toString();
  const body = await post('https://platform.claude.com/v1/oauth/token',{'Content-Type':'application/x-www-form-urlencoded'},form,'Claude');
  return tokenSet(body);
}
