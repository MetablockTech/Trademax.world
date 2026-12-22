/**
 * metaapi-accounts.js — list (and, deliberately, delete) the MT4/MT5 accounts
 * hosted under this deployment's METAAPI_TOKEN.
 *
 * This talks to MetaApi over HTTPS and touches nothing else — no Mongo, no
 * running backend. So it runs fine from a LOCAL dev box; all it needs is the
 * token, which it reads from backend/.env like the rest of the app. Run it from
 * `backend/` and pass nothing:
 *
 *   node scripts/metaapi-accounts.js
 *   node scripts/metaapi-accounts.js --login 196875385
 *   node scripts/metaapi-accounts.js --stale
 *   node scripts/metaapi-accounts.js --delete <accountId>
 *
 * Token kept somewhere else? Point at that file instead of copying the secret
 * around — nothing is read from it but env keys:
 *
 *   node scripts/metaapi-accounts.js --env ../.env --stale
 *
 * On the server it is already in the container env:
 *
 *   docker compose exec backend node scripts/metaapi-accounts.js --stale
 *
 * Why you want this: MetaApi locks a (login, server) pair for an hour after a
 * few rejected validations. An account left behind by a failed connect keeps
 * re-validating on its own and REFRESHES that lock, so "wait an hour and retry"
 * never works until the leftover is deleted. `--stale` lists exactly those.
 *
 * Each row's `state` / `connectionStatus` is also MetaApi's own verdict on the
 * credentials — more specific than anything our connect form can show.
 *
 * Read-only unless you pass `--delete <accountId>`; that takes one explicit id
 * (never a filter), prints the account first, and removes only that one. The
 * token is read from env and never printed.
 */
const argv = process.argv.slice(2);
const has = (name) => argv.includes(`--${name}`);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1].trim() : null;
};

// Argv is parsed BEFORE the env file so `--env` can redirect it. Default ./.env,
// i.e. backend/.env when run from backend/. A var already set in the shell always
// wins, matching dotenv.
const ENV_FILE = flag('env') || '.env';

// Minimal KEY=VALUE reader. dotenv is a backend dependency, but on a Docker
// deploy `npm ci` only ever runs INSIDE the image — the host checkout has no
// node_modules, and an ops script that dies on `require('dotenv')` is useless
// exactly where you need it. So dotenv is optional and this is the fallback.
function readEnvFile(file) {
  let text;
  try { text = require('fs').readFileSync(file, 'utf8'); } catch (_) { return; } // absent is fine
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    const quoted = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
    if (quoted && value.length >= 2) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

try { require('dotenv').config({ path: ENV_FILE }); } catch (_) { /* not installed — fallback below */ }
readEnvFile(ENV_FILE);

const BASE = String(process.env.METAAPI_PROVISIONING_URL
  || 'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai').replace(/\/+$/, '');
const TOKEN = String(process.env.METAAPI_TOKEN || '').trim();

const id = (a) => a._id || a.id || '';
const connected = (a) => String(a.connectionStatus || '').toUpperCase() === 'CONNECTED';
const deployed = (a) => String(a.state || '').toUpperCase() === 'DEPLOYED';
const healthy = (a) => deployed(a) && connected(a);

async function api(path, method = 'GET') {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'auth-token': TOKEN, accept: 'application/json' },
  });
  const text = await res.text();
  let body = text;
  try { body = text ? JSON.parse(text) : null; } catch (_) { /* keep raw text */ }
  if (!res.ok) {
    const why = (body && (body.message || body.error)) || String(body || res.statusText);
    throw new Error(`${method} ${path} → HTTP ${res.status}: ${why}`);
  }
  return body;
}

async function listAccounts() {
  // v1 returns a bare array; newer builds return { count, items }.
  const body = await api('/users/current/accounts?limit=1000');
  if (Array.isArray(body)) return body;
  return body && Array.isArray(body.items) ? body.items : [];
}

const COLUMNS = [
  ['accountId', id],
  ['login', (a) => a.login],
  ['server', (a) => a.server],
  ['platform', (a) => a.platform],
  ['state', (a) => a.state],
  ['connection', (a) => a.connectionStatus],
  ['region', (a) => a.region],
  ['name', (a) => a.name],
];

function printTable(rows) {
  const cells = rows.map((a) => COLUMNS.map(([, get]) => String(get(a) == null ? '-' : get(a))));
  const width = COLUMNS.map(([head], i) => Math.max(head.length, ...cells.map((c) => c[i].length)));
  const line = (vals) => vals.map((v, i) => v.padEnd(width[i])).join('  ');
  console.log(line(COLUMNS.map(([head]) => head)));
  console.log(width.map((w) => '-'.repeat(w)).join('  '));
  cells.forEach((c) => console.log(line(c)));
}

async function main() {
  if (!TOKEN) {
    console.error(`METAAPI_TOKEN is not set (looked in ${ENV_FILE} and the shell env).`);
    console.error('Add it as a single line to backend/.env, or point at the file that has it:');
    console.error('  node scripts/metaapi-accounts.js --env <path-to-.env> --stale');
    process.exit(1);
  }

  const target = flag('delete');
  if (target) {
    const found = (await listAccounts()).find((a) => id(a) === target);
    if (!found) {
      console.error(`No account "${target}" exists under this token — nothing deleted.`);
      process.exit(1);
    }
    console.log('About to DELETE this MetaApi account:\n');
    printTable([found]);
    await api(`/users/current/accounts/${encodeURIComponent(target)}`, 'DELETE');
    console.log(`\nDeleted ${target}.`);
    console.log('Now let MetaApi\'s lockout window pass before reconnecting, then try exactly once.');
    return;
  }

  let accounts = await listAccounts();
  const total = accounts.length;

  const wantLogin = flag('login');
  const wantServer = flag('server');
  if (wantLogin) accounts = accounts.filter((a) => String(a.login) === wantLogin);
  if (wantServer) accounts = accounts.filter((a) => String(a.server || '').toLowerCase() === wantServer.toLowerCase());
  if (has('stale')) accounts = accounts.filter((a) => !healthy(a));

  if (has('json')) {
    console.log(JSON.stringify(accounts, null, 2));
    return;
  }

  const filtered = wantLogin || wantServer || has('stale');
  console.log(`${accounts.length} account(s)${filtered ? ` matched (of ${total} total)` : ''} under this MetaApi token.\n`);
  if (!accounts.length) {
    if (wantLogin) {
      console.log(`Nothing is holding login ${wantLogin} — no leftover account to delete.`);
      console.log('So the rejection is about the credentials themselves: login, MASTER (not investor) password,');
      console.log('or the exact server string from the MetaTrader terminal. Wait out the lock, fix one, try once.');
    }
    return;
  }

  printTable(accounts);

  const stale = accounts.filter((a) => !healthy(a));
  if (stale.length) {
    console.log(`\n${stale.length} account(s) are not deployed+connected. MetaApi keeps re-validating these,`);
    console.log('which refreshes the 1-hour lock on their login/server pair — waiting alone will not clear it.');
    stale.forEach((a) => {
      console.log(`  login ${a.login} @ ${a.server}  [${a.state}/${a.connectionStatus}]`);
      console.log(`    node scripts/metaapi-accounts.js --delete ${id(a)}`);
    });
  }
}

main().catch((err) => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
