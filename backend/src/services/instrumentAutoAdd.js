/**
 * instrumentAutoAdd.js — the Auto Add Instruments switch, in one place.
 *
 * Instrument syncs (Dhan scrip master, MCX, manual imports) all bulkWrite the
 * same shape: `updateOne` filtered on `symbol` with `upsert: true`. That single
 * flag is the difference between "update what we carry" and "also create
 * whatever the source feed happens to list today".
 *
 * So Auto Add OFF is not "stop syncing" — expiries roll and broker tokens
 * change, and an instrument we already offer must keep tracking them or its
 * orders break. It only means: create nothing new. Flip the setting back on and
 * re-run a sync and the missing ones appear, because every op is keyed on
 * `symbol` — an upsert can only ever match or create, never duplicate.
 *
 * Call `decorate(ops)` on the ops array right before bulkWrite.
 */
const settings = require('./systemSettings.service');

const KEY = 'instruments.autoAdd';

/** Is creating brand-new instruments from a source feed currently allowed? */
async function isEnabled() {
  const v = await settings.getSetting(KEY);
  return v !== false; // default ON
}

/**
 * Apply the switch to a batch of bulkWrite ops.
 *
 * When enabled, ops are returned untouched except for an `autoAdded: true`
 * stamp in `$setOnInsert` — set only on CREATE, so an instrument an admin added
 * by hand is never relabelled as feed-sourced.
 *
 * When disabled, `upsert` is forced to false: existing instruments still get
 * their update, new ones are silently skipped.
 *
 * @param {Array} ops bulkWrite ops ({ updateOne: { filter, update, upsert } })
 * @returns {Promise<{ops: Array, autoAdd: boolean, wouldCreate: number}>}
 */
async function decorate(ops) {
  const autoAdd = await isEnabled();
  let wouldCreate = 0;

  for (const op of ops) {
    const u = op && op.updateOne;
    if (!u) continue;
    if (u.upsert) wouldCreate++;
    if (autoAdd) {
      u.update = u.update || {};
      u.update.$setOnInsert = { ...(u.update.$setOnInsert || {}), autoAdded: true };
    } else {
      u.upsert = false;
    }
  }
  return { ops, autoAdd, wouldCreate };
}

module.exports = { KEY, isEnabled, decorate };
