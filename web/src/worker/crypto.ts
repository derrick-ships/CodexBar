const enc = new TextEncoder();
const b64 = (data: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(data)));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
export function randomToken() { return b64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
export async function hash(s: string) { return b64(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
async function key(secret: string) { const bytes = unb64(secret); if (bytes.length !== 32) throw new Error('VAULT_MASTER_KEY must be base64-encoded 32 bytes'); return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt']); }
export async function encrypt(secret: string, value: unknown) { const iv = crypto.getRandomValues(new Uint8Array(12)); const data = await crypto.subtle.encrypt({name:'AES-GCM',iv}, await key(secret), enc.encode(JSON.stringify(value))); return {encrypted_payload:b64(data),iv:b64(iv)}; }
export async function decrypt(secret: string, payload: string, iv: string): Promise<Record<string, unknown>> { const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(iv)},await key(secret),unb64(payload)); return JSON.parse(new TextDecoder().decode(data)); }
