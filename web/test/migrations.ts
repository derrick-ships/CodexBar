import {readFileSync, readdirSync} from 'node:fs';

export async function applyMigrations(db:D1Database, after='') {
  for (const file of readdirSync('migrations').filter(file=>file.endsWith('.sql') && file>after).sort()) {
    const sql = readFileSync('migrations/'+file, 'utf8').replace(/^\s*--.*$/gm,'');
    for (const statement of sql.split(';').filter(part=>part.trim())) await db.prepare(statement).run();
  }
}
