import {expect,it} from 'vitest';
import {Miniflare} from 'miniflare';
import {readFileSync} from 'node:fs';
import {applyMigrations} from './migrations';
import {decrypt,encrypt} from '../src/worker/crypto';

it('preserves every credential across encoded account collisions and invalidates unassignable cloud readings',async()=>{
  const mf=new Miniflare({modules:true,script:'export default {}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
  try {
    const db=await mf.getD1Database('DB');
    for(const sql of readFileSync('migrations/0001_init.sql','utf8').split(';').filter(x=>x.trim())) await db.prepare(sql).run();
    const key=btoa('m'.repeat(32));
    const ids=['deepseek','deepseek:work','deepseek%3Awork','deepseek%3Apersonal'];
    for(const id of ids) {
      const packed=await encrypt(key,{secret:'fixture-'+id});
      await db.prepare('INSERT INTO vault_entries VALUES (?,?,?,?,?,?,?)').bind(id,'deepseek',id,'api_key',packed.encrypted_payload,packed.iv,'2025-01-01').run();
    }
    for(const [provider,source] of [['deepseek','cloud'],['mac-only','mac']]) {
      await db.prepare("INSERT INTO snapshots(provider_id,display_name,source,status,updated_at) VALUES (?,?,?,'ok','2025-01-01')").bind(provider,provider,source).run();
    }
    await applyMigrations(db as unknown as D1Database,'0001_init.sql');
    const rows=(await db.prepare('SELECT * FROM vault_entries ORDER BY id').all()).results;
    expect(rows).toHaveLength(ids.length);
    expect(rows.map(r=>r.id)).toEqual(['deepseek',expect.stringMatching(/^deepseek:legacy-[a-f0-9]+$/),'deepseek:personal','deepseek:work']);
    for(const row of rows) {
      expect(row.provider_id).toBe(row.id);
      expect(await decrypt(key,String(row.encrypted_payload),String(row.iv))).toEqual({secret:'fixture-'+row.label});
    }
    expect((await db.prepare('SELECT provider_id,last_success_at FROM snapshots').all()).results).toEqual([{provider_id:'mac-only',last_success_at:'2025-01-01'}]);
  } finally {await mf.dispose();}
});

it('applies migration 0003 additively over an existing populated schema',async()=>{
  const mf=new Miniflare({modules:true,script:'export default {}',d1Databases:['DB'],compatibilityDate:'2025-11-29'});
  try {
    const db=await mf.getD1Database('DB');
    /* Build 0001 by hand so the upgrade starts from a real pre-0003 schema. Then
       0002+0003 apply over that populated database, as in production. */
    for(const sql of readFileSync('migrations/0001_init.sql','utf8').split(';').filter(x=>x.trim())) await db.prepare(sql).run();
    const key=btoa('m'.repeat(32));
    const packed=await encrypt(key,{secret:'fixture'});
    await db.prepare('INSERT INTO vault_entries VALUES (?,?,?,?,?,?,?)').bind('deepseek','deepseek','deepseek','api_key',packed.encrypted_payload,packed.iv,'2025-01-01').run();
    await applyMigrations(db as unknown as D1Database,'0002_account_identity_and_freshness.sql');
    for(const table of ['openai_api_state','openai_api_leases','openai_api_scopes']) {
      expect((await db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).bind(table).first())?.name).toBe(table);
    }
    /* The pre-existing credential and its snapshot table survive untouched. */
    expect((await db.prepare('SELECT id FROM vault_entries').first())?.id).toBe('deepseek');
    expect(await decrypt(key,String((await db.prepare('SELECT encrypted_payload FROM vault_entries').first() as any).encrypted_payload),String((await db.prepare('SELECT iv FROM vault_entries').first() as any).iv))).toEqual({secret:'fixture'});
    await db.prepare("INSERT INTO openai_api_leases (scope,owner,expires_at,updated_at) VALUES ('org:x','o',1,'2025-01-01')").run();
    await db.prepare("INSERT INTO openai_api_scopes (scope,retry_at,updated_at) VALUES ('org:x',1,'2025-01-01')").run();
  } finally {await mf.dispose();}
});
