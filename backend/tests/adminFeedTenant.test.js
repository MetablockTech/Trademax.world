/**
 * Admin realtime feeds (admin:chat, admin:tickets) — whose events reach whom.
 *
 * Run:  node tests/adminFeedTenant.test.js
 *
 * No network, no database: tenantService is a fake, sockets are plain objects.
 *
 * What must hold:
 *   • the SUPER_ADMIN's console is the platform's: it hears the platform's
 *     events, never a white-label's (those are its own staff's);
 *   • a white-label's admins hear their own broker's events only;
 *   • a database from before the tenant backfill (no DEFAULT) still reaches
 *     the platform's admins.
 */
const assert = require('assert');
const path = require('path');

const file = require.resolve(path.join(__dirname, '..', 'src', 'services', 'tenantService.js'));
const fakeTenants = { def: { id: 'DEF' }, users: { root: null, adminP: 'DEF', ownerA: 'A', ownerB: 'B' } };
require.cache[file] = {
  id: file, filename: file, loaded: true,
  exports: {
    defaultTenant: async () => fakeTenants.def,
    tenantIdForUser: async (uid) => (uid && fakeTenants.users[uid]) || (fakeTenants.def ? fakeTenants.def.id : null),
    resolveByHost: async () => null,
    isEnforcing: () => true,
  },
};

const broadcaster = require('../src/websocket/server');

const sock = (userId, role) => ({
  userId, role, readyState: 1, subscriptions: new Set(), got: [],
  send(raw) { const m = JSON.parse(raw); if (m.type === 'event') this.got.push(m); },
});
const tick = () => new Promise((r) => setTimeout(r, 10));

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

async function room() {
  broadcaster.subscriptions = new Map();
  const people = {
    root: sock('root', 'SUPER_ADMIN'),
    adminP: sock('adminP', 'ADMIN'),
    ownerA: sock('ownerA', 'BROKER_ADMIN'),
    ownerB: sock('ownerB', 'BROKER_ADMIN'),
  };
  for (const ws of Object.values(people)) broadcaster._handleClientMessage(ws, { action: 'subscribe', channel: 'admin:chat' });
  await tick();
  return people;
}
const heard = (ws) => ws.got.map((m) => m.data.n);

console.log('admin feeds per broker');

test("the SUPER_ADMIN hears the platform's events, not a white-label's", async () => {
  fakeTenants.def = { id: 'DEF' };
  const p = await room();
  broadcaster.publishAdmin('admin:chat', { n: 'platform' }, 'DEF');
  broadcaster.publishAdmin('admin:chat', { n: 'alpha' }, 'A');
  broadcaster.publishAdmin('admin:chat', { n: 'beta' }, null, 'ownerB'); // looked up by owner
  broadcaster.publishAdmin('admin:chat', { n: 'pre-tenancy' }, null);   // no tenant, no owner
  await tick();
  assert.deepStrictEqual(heard(p.root).sort(), ['platform', 'pre-tenancy']);
  assert.deepStrictEqual(heard(p.adminP).sort(), ['platform', 'pre-tenancy']);
  assert.deepStrictEqual(heard(p.ownerA), ['alpha']);
  assert.deepStrictEqual(heard(p.ownerB), ['beta']);
  assert.ok(p.root.got.every((m) => m.channel === 'admin:chat'), 'labelled with the plain channel');
  assert.ok(p.ownerA.got.every((m) => m.channel === 'admin:chat'));
});

test('a database with no DEFAULT tenant still reaches the platform admins', async () => {
  fakeTenants.def = null;
  const p = await room();
  broadcaster.publishAdmin('admin:chat', { n: 'hello' }, null, 'root');
  await tick();
  assert.deepStrictEqual(heard(p.root), ['hello']);
  fakeTenants.def = { id: 'DEF' };
});

(async () => {
  for (const [name, fn] of tests) {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  }
  console.log(`\n${passed} passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
