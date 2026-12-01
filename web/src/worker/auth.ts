import {hash,randomToken} from './crypto';
import type {Env} from './types';
const cookie = (r:Request, name:string) => r.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
const flags = 'HttpOnly; Secure; SameSite=Lax; Path=/';
// Sessions live 90 days and slide: opening the dashboard once every 90 days keeps
// the session alive indefinitely. Renewal happens once fewer than 60 days remain,
// so a daily visitor touches D1 at most once every 30 days.
export const SESSION_TTL_SECONDS = 90 * 86400;
export const SESSION_RENEW_BELOW_SECONDS = 60 * 86400;
const sessionCookie = (token:string, maxAge:number) => `session=${token}; ${flags}; Max-Age=${maxAge}`;
export type SessionResult = {user:{github_login:string}; refreshCookie:string|null};
// Validates the session cookie. A session with under 60 days left is extended to a
// full 90 days in place, and the refreshed `Set-Cookie` is handed back so the caller
// can attach it to its response.
export async function session(r:Request, env:Env, now=new Date()):Promise<SessionResult|null> {
 const token=cookie(r,'session'); if(!token) return null;
 const row=await env.DB.prepare('SELECT github_login, expires_at FROM sessions WHERE id = ? AND expires_at > ?').bind(await hash(token),now.toISOString()).first<{github_login:string;expires_at:string}>();
 if(!row) return null;
 const remaining=(Date.parse(row.expires_at)-now.getTime())/1000;
 if(Number.isFinite(remaining) && remaining >= SESSION_RENEW_BELOW_SECONDS) return {user:{github_login:row.github_login},refreshCookie:null};
 const expiry=new Date(now.getTime()+SESSION_TTL_SECONDS*1000).toISOString();
 await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').bind(expiry,await hash(token)).run();
 return {user:{github_login:row.github_login},refreshCookie:sessionCookie(token,SESSION_TTL_SECONDS)};
}
export async function auth(r:Request, env:Env):Promise<Response> { const url=new URL(r.url); const path=url.pathname;
 if(path.endsWith('/github')) { const state=randomToken(); const target=new URL('https://github.com/login/oauth/authorize'); target.search=new URLSearchParams({client_id:env.GITHUB_CLIENT_ID,redirect_uri:new URL('/api/auth/github/callback',url).toString(),state,scope:'read:user'}).toString(); return new Response(null,{status:302,headers:{Location:target.toString(),'Set-Cookie':`oauth_state=${state}; ${flags}; Max-Age=600`}}); }
 if(path.endsWith('/callback')) { const state=url.searchParams.get('state'); const code=url.searchParams.get('code');
 // Every error exit clears oauth_state so a failed or denied callback never leaves a stale state cookie behind.
 const fail=(body:string,status:number)=>new Response(body,{status,headers:{'Set-Cookie':`oauth_state=; ${flags}; Max-Age=0`}});
 if(!state || state!==cookie(r,'oauth_state') || !code) return fail('Invalid OAuth state',400);
 const tokenRes=await fetch('https://github.com/login/oauth/access_token',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/json'},body:JSON.stringify({client_id:env.GITHUB_CLIENT_ID,client_secret:env.GITHUB_CLIENT_SECRET,code,redirect_uri:new URL('/api/auth/github/callback',url).toString()})}); if(!tokenRes.ok) return fail('OAuth failed',502); const token=await tokenRes.json() as {access_token?:string}; if(!token.access_token) return fail('OAuth failed',502);
 const userRes=await fetch('https://api.github.com/user',{headers:{Authorization:`Bearer ${token.access_token}`,'User-Agent':'CodexBar',Accept:'application/vnd.github+json'}}); if(!userRes.ok) return fail('OAuth failed',502); const user=await userRes.json() as {login?:string}; if(user.login?.toLowerCase()!==(env.ALLOWED_GITHUB_LOGIN || 'derrick-ships').toLowerCase()) return fail('Forbidden',403);
 const raw=randomToken(), now=new Date(), expiry=new Date(now.getTime()+SESSION_TTL_SECONDS*1000); await env.DB.prepare('INSERT INTO sessions (id,github_login,expires_at,created_at) VALUES (?,?,?,?)').bind(await hash(raw),user.login,expiry.toISOString(),now.toISOString()).run(); const h=new Headers({Location:'/','Set-Cookie':sessionCookie(raw,SESSION_TTL_SECONDS)}); h.append('Set-Cookie',`oauth_state=; ${flags}; Max-Age=0`); return new Response(null,{status:302,headers:h}); }
 if(path.endsWith('/logout') && r.method==='POST') { const token=cookie(r,'session'); if(token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await hash(token)).run(); return new Response(null,{status:204,headers:{'Set-Cookie':`session=; ${flags}; Max-Age=0`}}); }
 if(path.endsWith('/me')) { const s=await session(r,env); if(!s) return Response.json({error:'Unauthorized'},{status:401}); return Response.json(s.user,{headers:s.refreshCookie?{'Set-Cookie':s.refreshCookie}:{}}); } return new Response('Not found',{status:404}); }
