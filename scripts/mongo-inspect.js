// Document counts per collection, or drop a scratch (*_restore_*) database.
// Runs INSIDE the backend container, which already has mongoose and the
// backend's MONGODB_URI, so no credentials are typed or shown:
//
//   docker compose exec -T backend node - counts <db> [<other-db>] < scripts/mongo-inspect.js
//   docker compose exec -T backend node - drop-scratch <db>_restore_<time> < scripts/mongo-inspect.js
//
// Backend stopped? The same in a one-off container:
//   docker compose run --rm --no-deps -T backend node - counts <db> < scripts/mongo-inspect.js
//
// `counts` reads collection metadata (estimatedDocumentCount), so it is
// instant; a live database keeps changing, so small differences against a
// backup are expected. Runbook: docs/runbooks/backup-restore.md
'use strict';

const mongoose = require('mongoose');

const [cmd, a, b] = process.argv.slice(2);
const NAME = /^[A-Za-z0-9_-]{1,63}$/;
const USAGE = 'usage: node - counts <db> [<other-db>]  |  node - drop-scratch <db>_restore_<time>';

const redact = (s) => String(s).replace(/(mongodb(\+srv)?:\/\/)[^@/\s]+@/g, '$1***:***@');
function fail(msg, code = 2) {
  console.error(msg);
  process.exit(code);
}

async function collectionNames(client, db) {
  const cols = await client.db(db).listCollections({ type: 'collection' }, { nameOnly: true }).toArray();
  return cols.map((c) => c.name).filter((n) => !n.startsWith('system.')).sort();
}

async function counts(client, dbs) {
  const lists = await Promise.all(dbs.map((db) => collectionNames(client, db)));
  dbs.forEach((db, i) => { if (!lists[i].length) console.log(`! '${db}' has no collections — does it exist?`); });
  const all = [...new Set(lists.flat())].sort();
  const rows = [];
  const totals = dbs.map(() => 0);
  for (const coll of all) {
    const cells = [];
    for (let i = 0; i < dbs.length; i += 1) {
      if (lists[i].includes(coll)) {
        const n = await client.db(dbs[i]).collection(coll).estimatedDocumentCount();
        totals[i] += n;
        cells.push(n);
      } else {
        cells.push(null);
      }
    }
    let note = '';
    if (cells.includes(null)) note = `MISSING in ${dbs.filter((_, i) => cells[i] === null).join(', ')}`;
    else if (dbs.length === 2 && cells[0] !== cells[1]) note = `${cells[1] - cells[0] > 0 ? '+' : ''}${cells[1] - cells[0]}`;
    rows.push([coll, ...cells.map((c) => (c === null ? '-' : String(c))), note]);
  }
  rows.push(['TOTAL', ...totals.map(String), '']);
  const header = ['collection', ...dbs, dbs.length === 2 ? 'difference' : ''];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => (i === 0 || i === r.length - 1 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join('  ').trimEnd();
  console.log(line(header));
  rows.forEach((r) => console.log(line(r)));
}

async function dropScratch(client, db) {
  if (db === mongoose.connection.name) fail(`refusing: '${db}' is the database the backend uses`);
  const before = await collectionNames(client, db);
  if (!before.length) {
    console.log(`'${db}' has no collections — nothing to drop`);
    return;
  }
  await client.db(db).dropDatabase();
  console.log(`dropped '${db}' (${before.length} collections)`);
}

(async () => {
  const okArgs = a && NAME.test(a) && (!b || NAME.test(b));
  if (!okArgs || !['counts', 'drop-scratch'].includes(cmd) || (cmd === 'drop-scratch' && b)) fail(USAGE);
  if (cmd === 'drop-scratch' && !/_restore_/.test(a)) fail(`refusing: '${a}' is not a *_restore_* scratch database`);
  if (!process.env.MONGODB_URI) fail('MONGODB_URI is not set — run this inside the backend container (see the top of this file)');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, family: 4 });
  const client = mongoose.connection.getClient();
  if (cmd === 'counts') await counts(client, [a, b].filter(Boolean));
  else await dropScratch(client, a);
  await mongoose.disconnect();
})().catch((e) => fail(`error: ${redact(e && e.message)}`, 1));
