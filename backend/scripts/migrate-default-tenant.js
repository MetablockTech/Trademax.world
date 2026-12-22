/**
 * Multi-tenant Phase 1 — give every existing record a tenant.
 *
 *   node scripts/migrate-default-tenant.js            # DRY RUN: counts only, writes nothing
 *   node scripts/migrate-default-tenant.js --apply    # ensure DEFAULT, then backfill
 *   node scripts/migrate-default-tenant.js --apply --indexes
 *       … then (Phase 2) make email / phone unique PER BROKER: ensure the
 *       new { email, tenantId } / { phone, tenantId } indexes, THEN drop the
 *       old platform-wide unique email_1 / phone_1 — so uniqueness never
 *       lapses. Refused while any user still lacks a tenantId.
 *
 * On the server:  docker exec fx-backend node scripts/migrate-default-tenant.js
 *
 * Every tenant-owned collection (the models that use models/plugins/
 * tenantScope) gets `tenantId = DEFAULT` on each document that has none —
 * the platform's own users stay exactly where they are. Writes go through
 * the native driver in batches, so `updatedAt` is not touched and no lock is
 * held for long. Safe to run again: only documents still missing a tenantId
 * are written, and a second run reports zero.
 *
 * Prints collection names and counts only — never a document, a key or a
 * balance. Take a backup (mongodump) before --apply on production.
 */
require('dotenv').config();

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const APPLY = process.argv.includes('--apply');
const INDEXES = process.argv.includes('--indexes');
const BATCH = 5000;

const host = (uri) => {
  try { return new URL(String(uri).replace(/^mongodb(\+srv)?:/, 'http:')).host; } catch (_) { return '?'; }
};

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set');

  // Register every model so the plugin's set is known.
  const modelsDir = path.join(__dirname, '../src/models');
  for (const f of fs.readdirSync(modelsDir).filter((x) => x.endsWith('.js'))) require(path.join(modelsDir, f));
  const Tenant = mongoose.model('Tenant');
  const scoped = Object.values(mongoose.models).filter((m) => m.schema.path('tenantId'));

  console.log(`[tenant-migrate] ${APPLY ? 'APPLY' : 'DRY RUN'} on ${host(uri)} — ${scoped.length} tenant-owned collections`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000, family: 4 });

  let def = await Tenant.findOne({ isDefault: true }).lean();
  if (!def && APPLY) {
    def = await require('../src/services/tenantService').ensureDefaultTenant()
      .then((t) => Tenant.findById(t.id).lean());
    console.log(`[tenant-migrate] created DEFAULT tenant ${def.code}`);
  }
  if (!def) console.log('[tenant-migrate] DEFAULT tenant does not exist yet — --apply creates it');
  else console.log(`[tenant-migrate] DEFAULT tenant ${def.code} (${def._id})`);

  let missingTotal = 0;
  let writtenTotal = 0;
  for (const Model of scoped.sort((a, b) => a.modelName.localeCompare(b.modelName))) {
    const coll = Model.collection;
    const missing = await coll.countDocuments({ tenantId: null });
    missingTotal += missing;
    let written = 0;
    if (APPLY && missing > 0) {
      for (;;) {
        const ids = (await coll.find({ tenantId: null }, { projection: { _id: 1 } }).limit(BATCH).toArray()).map((d) => d._id);
        if (!ids.length) break;
        const r = await coll.updateMany({ _id: { $in: ids }, tenantId: null }, { $set: { tenantId: def._id } });
        written += r.modifiedCount;
      }
    }
    writtenTotal += written;
    const left = APPLY ? await coll.countDocuments({ tenantId: null }) : missing;
    if (missing || left) {
      console.log(`  ${Model.modelName.padEnd(26)} missing ${String(missing).padStart(8)}${APPLY ? `   written ${String(written).padStart(8)}   left ${left}` : ''}`);
    }
  }
  console.log(`[tenant-migrate] ${APPLY ? `written ${writtenTotal} of ${missingTotal}` : `${missingTotal} documents would get DEFAULT`}`);

  if (INDEXES) await perBrokerIndexes();
  await mongoose.disconnect();
}

// Platform-wide unique indexes that become unique PER BROKER.
//   Phase 2: users' email / phone.   Phase 3: CMS page / news slugs.
const PER_BROKER = [
  { model: 'User', drop: ['email_1', 'phone_1'], what: 'email / phone' },
  { model: 'CmsPage', drop: ['slug_1'], what: 'page slugs' },
  { model: 'CmsNews', drop: ['slug_1'], what: 'news slugs' },
  { model: 'Plan', drop: ['code_1'], what: 'subscription plan codes' },
  { model: 'RecommendedMarket', drop: ['symbol_1'], what: 'recommended-market symbols' },
  { model: 'ExchangeRate', drop: ['quoteCurrency_1'], what: 'exchange-rate currencies' },
  { model: 'PaymentMethod', drop: ['code_1'], what: 'payment-method codes' },
  { model: 'AccountPlan', drop: ['code_1'], what: 'account-plan codes' },
];

/** Swap each platform-wide unique index for its per-broker one — new first, then drop. */
async function perBrokerIndexes() {
  for (const { model, drop, what } of PER_BROKER) {
    const Model = mongoose.model(model);
    const coll = Model.collection;
    // eslint-disable-next-line no-await-in-loop
    const orphans = await coll.countDocuments({ tenantId: null });
    if (orphans) {
      const noun = model === 'User' ? 'users' : `${coll.collectionName} rows`;
      console.log(`[tenant-migrate] --indexes refused: ${orphans} ${noun} have no tenantId — run --apply first`);
      return;
    }
  }
  for (const { model, drop, what } of PER_BROKER) {
    const Model = mongoose.model(model);
    const coll = Model.collection;
    if (APPLY) {
      // eslint-disable-next-line no-await-in-loop
      await Model.createIndexes(); // the new per-broker unique indexes, first
      console.log(`[tenant-migrate] per-broker ${what} indexes ensured`);
    }
    // eslint-disable-next-line no-await-in-loop
    const existing = await coll.indexes().catch(() => []);
    for (const name of drop) {
      const ix = existing.find((i) => i.name === name);
      const label = `${coll.collectionName}.${name}`;
      if (!ix) { console.log(`  ${label}: not present`); continue; }
      if (!ix.unique) { console.log(`  ${label}: not unique — left alone`); continue; }
      if (!APPLY) { console.log(`  ${label}: platform-wide unique — would drop`); continue; }
      // eslint-disable-next-line no-await-in-loop
      await coll.dropIndex(name);
      console.log(`  ${label}: platform-wide unique — dropped`);
    }
  }
}

main().catch(async (e) => {
  console.error('[tenant-migrate] failed:', e.message);
  try { await mongoose.disconnect(); } catch (_) { /* */ }
  process.exit(1);
});
