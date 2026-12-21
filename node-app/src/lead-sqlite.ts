// Private subprocess of lead-data-sources.ts. The operator's fixed SELECT arrives on stdin, never the command line.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const { database, select } = JSON.parse(readFileSync(0, 'utf8'));
const db = new DatabaseSync(database, { readOnly: true, allowExtension: false });
try {
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
  const statement = db.prepare(select);
  let count = 0;
  process.stdout.write('[');
  for (const row of statement.iterate()) {
    if (Object.values(row).some(value => value instanceof Uint8Array)) throw new Error('Expected scalar columns');
    process.stdout.write((count++ ? ',' : '') + JSON.stringify(row));
  }
  process.stdout.write(']');
} finally { db.close(); }
