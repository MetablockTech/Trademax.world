import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import PageHero from '../components/PageHero';

/**
 * Admin → Broker Access. Decides WHO can open the Broker Terminal.
 *
 * Two layers, mirroring the backend: a platform default, and a per-user
 * override that can be cleared back to "inherit". That is what lets one screen
 * serve both policies — on by default with a few clients blocked, or off by
 * default with a pilot group allowed — without writing a row per user.
 */
const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'inherit', label: 'Inheriting' },
  { key: 'allowed', label: 'Allowed' },
  { key: 'blocked', label: 'Blocked' },
];

const CHOICES = [
  { value: null, label: 'Inherit' },
  { value: true, label: 'Allow' },
  { value: false, label: 'Block' },
];

// Section order for the broker picker — mirrors the client's own grouping.
const MARKET_ORDER = [
  { key: 'INDIAN', label: 'Indian' },
  { key: 'FOREX', label: 'Forex & CFD' },
  { key: 'CRYPTO', label: 'Crypto' },
];

const PAGE_SIZE = 25;

export default function Brokers() {
  const [meta, setMeta] = useState(null); // { default, overrides, clients }
  const [users, setUsers] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(() => new Set());
  // The broker catalogue comes from the registry so this picker can never
  // drift from what the platform actually supports.
  const [catalogue, setCatalogue] = useState([]);
  const [pickerFor, setPickerFor] = useState(null); // user id whose picker is open

  const loadMeta = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/brokers/access');
      setMeta(data.data || data);
    } catch (e) { toast.error(errorMessage(e)); }
  }, []);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/admin/brokers/access/users', {
        params: { search: search || undefined, status, page, limit: PAGE_SIZE },
      });
      const r = data.data || data;
      setUsers(r.users || []);
      setTotal(r.total || 0);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [search, status, page]);

  useEffect(() => { loadMeta(); }, [loadMeta]);
  useEffect(() => {
    api.get('/admin/brokers/catalogue')
      .then(({ data }) => setCatalogue((data.data || data).brokers || []))
      .catch(() => { /* picker just stays empty; the rest of the page still works */ });
  }, []);

  // Debounced so typing a name doesn't fire a query per keystroke.
  useEffect(() => {
    const t = setTimeout(loadUsers, 250);
    return () => clearTimeout(t);
  }, [loadUsers]);

  // Any change to search/filter invalidates the page number.
  useEffect(() => { setPage(1); }, [search, status]);

  const setDefault = async (value) => {
    try {
      const { data } = await api.put('/admin/brokers/access', { default: value });
      const r = data.data || data;
      toast.success(
        `Broker Terminal ${value ? 'ON' : 'OFF'} by default — ${r.inheritingUsers} client${r.inheritingUsers === 1 ? '' : 's'} follow this`
      );
      await Promise.all([loadMeta(), loadUsers()]);
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const setUser = async (u, value) => {
    if (u.brokerAccess === value) return;
    setBusy((s) => new Set(s).add(u.id));
    try {
      const { data } = await api.put(`/admin/brokers/access/users/${u.id}`, { access: value });
      const r = data.data || data;
      setUsers((list) => list.map((x) => (
        x.id === u.id ? { ...x, brokerAccess: r.brokerAccess, effective: r.effective } : x
      )));
      loadMeta();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(u.id); return n; });
    }
  };

  const saveBrokers = async (u, codes) => {
    setBusy((s) => new Set(s).add(u.id));
    try {
      const { data } = await api.put(`/admin/brokers/access/users/${u.id}/brokers`, { codes });
      const r = data.data || data;
      setUsers((list) => list.map((x) => (x.id === u.id ? { ...x, brokerAllowlist: r.brokerAllowlist } : x)));
      toast.success(r.brokerAllowlist.length
        ? `${u.name || u.email}: ${r.brokerAllowlist.length} broker${r.brokerAllowlist.length === 1 ? '' : 's'} allowed`
        : `${u.name || u.email}: all brokers allowed`);
      setPickerFor(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy((s) => { const n = new Set(s); n.delete(u.id); return n; });
    }
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-6 max-w-[1200px]">
      <PageHero
        eyebrow="Brokers"
        title="Broker Access"
        subtitle="Who can open the Broker Terminal and connect their own broker. Blocked clients lose the tab and the API refuses them, so the page can't be reached by typing the URL."
      />

      {/* Platform default */}
      <div className="card p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs uppercase text-gray-500 mb-1">Default for every client</div>
          <div className="text-sm text-gray-300">
            {meta === null ? '…' : meta.default
              ? <>Broker Terminal is <span className="text-emerald-400 font-semibold">ON</span> unless a client is blocked below</>
              : <>Broker Terminal is <span className="text-bear font-semibold">OFF</span> unless a client is allowed below</>}
            {meta && (
              <span className="text-gray-500">
                {' '}· {meta.overrides.allowed} allowed, {meta.overrides.blocked} blocked of {meta.clients} clients
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setDefault(true)}
            disabled={!meta || meta.default === true}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-100 ${
              meta?.default ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                            : 'bg-bg-card text-gray-400 border-border-dark hover:text-white'
            }`}
          >
            On by default
          </button>
          <button
            onClick={() => setDefault(false)}
            disabled={!meta || meta.default === false}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors disabled:opacity-100 ${
              meta && !meta.default ? 'bg-red-500/15 text-red-400 border-red-500/30'
                                    : 'bg-bg-card text-gray-400 border-border-dark hover:text-white'
            }`}
          >
            Off by default
          </button>
        </div>
      </div>

      <div className="card overflow-hidden">
        {/* Search + filter */}
        <div className="px-5 py-3 border-b border-border-dark flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, email or user ID"
            className="flex-1 min-w-[220px] px-3 py-2 rounded-lg bg-bg-dark border border-border-dark text-sm text-white placeholder-gray-600 focus:outline-none focus:border-teal-accent"
          />
          <div className="flex items-center gap-1">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.key}
                onClick={() => setStatus(f.key)}
                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                  status === f.key ? 'bg-teal-accent/15 text-teal-accent border-teal-accent/40'
                                   : 'bg-bg-card text-gray-400 border-border-dark hover:text-white'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs uppercase text-gray-500 bg-bg-dark">
                <th className="text-left py-2 px-4">Client</th>
                <th className="text-left py-2 px-4">User ID</th>
                <th className="text-left py-2 px-4">Broker Terminal</th>
                <th className="text-left py-2 px-4">Brokers allowed</th>
                <th className="text-right py-2 px-4">Access</th>
              </tr>
            </thead>
            <tbody>
              {loading && !users.length && (
                <tr><td colSpan={5} className="py-6 px-4 text-gray-500">Loading…</td></tr>
              )}
              {!loading && !users.length && (
                <tr><td colSpan={5} className="py-6 px-4 text-gray-500">No clients match this filter.</td></tr>
              )}
              {users.flatMap((u) => ([
                <tr key={u.id} className="table-row">
                  <td className="py-2 px-4">
                    <div className="text-white font-medium">{u.name || '—'}</div>
                    <div className="text-xs text-gray-500">{u.email}</div>
                  </td>
                  <td className="py-2 px-4 text-gray-500 font-mono text-xs">{u.userUid || '—'}</td>
                  <td className="py-2 px-4">
                    <span className={`px-2 py-0.5 rounded text-xs font-semibold ${
                      u.effective ? 'bg-green-900/30 text-green-400' : 'bg-red-900/30 text-red-400'
                    }`}>
                      {u.effective ? 'Visible' : 'Hidden'}
                    </span>
                    {u.brokerAccess === null && (
                      <span className="ml-2 text-[10px] uppercase tracking-wide text-gray-600">inherited</span>
                    )}
                  </td>
                  <td className="py-2 px-4">
                    <button
                      onClick={() => setPickerFor(pickerFor === u.id ? null : u.id)}
                      disabled={!u.effective}
                      title={u.effective
                        ? 'Choose which brokers this client may connect'
                        : 'This client has no Broker Terminal access, so there is nothing to allow'}
                      className={`px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        u.brokerAllowlist?.length
                          ? 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                          : 'bg-bg-card text-gray-400 border-border-dark hover:text-white'
                      }`}
                    >
                      {u.brokerAllowlist?.length
                        ? `${u.brokerAllowlist.length} of ${catalogue.length || '—'}`
                        : 'All brokers'}
                    </button>
                  </td>
                  <td className="py-2 px-4">
                    <div className="flex items-center justify-end gap-1">
                      {CHOICES.map((c) => {
                        const on = u.brokerAccess === c.value;
                        return (
                          <button
                            key={String(c.value)}
                            onClick={() => setUser(u, c.value)}
                            disabled={busy.has(u.id)}
                            className={`px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors disabled:opacity-50 ${
                              on ? 'bg-teal-accent/15 text-teal-accent border-teal-accent/40'
                                 : 'bg-bg-card text-gray-500 border-border-dark hover:text-white'
                            }`}
                          >
                            {c.label}
                          </button>
                        );
                      })}
                    </div>
                  </td>
                </tr>,
                pickerFor === u.id && (
                  <tr key={`${u.id}-picker`}>
                    <td colSpan={5} className="bg-bg-dark/60 px-4 py-4">
                      <BrokerPicker
                        catalogue={catalogue}
                        selected={u.brokerAllowlist || []}
                        busy={busy.has(u.id)}
                        onCancel={() => setPickerFor(null)}
                        onSave={(codes) => saveBrokers(u, codes)}
                      />
                    </td>
                  </tr>
                ),
              ]))}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="px-5 py-3 border-t border-border-dark flex items-center justify-between text-xs text-gray-500">
            <span>{total} clients · page {page} of {pages}</span>
            <div className="flex items-center gap-2">
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1}
                className="btn-secondary text-xs disabled:opacity-40 disabled:cursor-not-allowed">Previous</button>
              <button onClick={() => setPage((p) => Math.min(pages, p + 1))} disabled={page >= pages}
                className="btn-secondary text-xs disabled:opacity-40 disabled:cursor-not-allowed">Next</button>
            </div>
          </div>
        )}
      </div>

      <div className="card p-4 bg-blue-900/20 border-blue-700/30 text-sm">
        <p className="text-blue-300">
          ℹ️ <strong>Inherit</strong> means the client follows the default above — change the
          default and every inheriting client moves with it. <strong>Allow</strong> and{' '}
          <strong>Block</strong> are fixed decisions that survive a default change. New sign-ups
          start on Inherit.
        </p>
      </div>
    </div>
  );
}

/**
 * Which brokers one client may connect.
 *
 * Selecting NOTHING is not "no brokers" — it is the same as selecting all, and
 * that is what gets saved. Storing an explicit "all" would freeze the client
 * out of every broker added later, so the two are kept distinct on purpose and
 * the footer says which one you are about to save.
 */
function BrokerPicker({ catalogue, selected, busy, onSave, onCancel }) {
  const [picked, setPicked] = useState(() => new Set(selected));

  const groups = MARKET_ORDER
    .map((m) => ({ ...m, items: catalogue.filter((b) => (b.markets || []).includes(m.key)) }))
    .filter((g) => g.items.length);
  const ungrouped = catalogue.filter((b) => !MARKET_ORDER.some((m) => (b.markets || []).includes(m.key)));
  if (ungrouped.length) groups.push({ key: 'OTHER', label: 'Other', items: ungrouped });

  const toggle = (code) => setPicked((s) => {
    const n = new Set(s);
    n.has(code) ? n.delete(code) : n.add(code);
    return n;
  });
  const setGroup = (items, on) => setPicked((s) => {
    const n = new Set(s);
    items.forEach((b) => (on ? n.add(b.code) : n.delete(b.code)));
    return n;
  });

  const isAll = picked.size === 0 || picked.size === catalogue.length;

  if (!catalogue.length) return <div className="text-sm text-gray-500">Broker catalogue unavailable.</div>;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-gray-400">
          Tick the brokers this client may connect. Leave everything unticked to allow them all.
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setPicked(new Set())} className="btn-secondary text-xs">Allow all</button>
          <button onClick={() => setPicked(new Set(catalogue.map((b) => b.code)))} className="btn-secondary text-xs">Tick all</button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {groups.map((g) => {
          const all = g.items.every((b) => picked.has(b.code));
          return (
            <div key={g.key} className="bg-bg-card border border-border-dark rounded-xl p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] uppercase tracking-wide text-gray-500">{g.label} · {g.items.length}</span>
                <button
                  onClick={() => setGroup(g.items, !all)}
                  className="text-[11px] font-semibold text-teal-accent hover:underline"
                >
                  {all ? 'Clear' : 'Select all'}
                </button>
              </div>
              <div className="space-y-1 max-h-52 overflow-y-auto pr-1">
                {g.items.map((b) => (
                  <label key={b.code} className="flex items-center gap-2 text-xs text-gray-300 cursor-pointer hover:text-white">
                    <input type="checkbox" checked={picked.has(b.code)} onChange={() => toggle(b.code)} />
                    <span className="truncate">{b.name}</span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-xs text-gray-500">
          {isAll
            ? 'Saving this allows EVERY broker, including any added later.'
            : `Saving this allows ${picked.size} of ${catalogue.length} brokers.`}
        </span>
        <div className="flex items-center gap-2">
          <button onClick={onCancel} disabled={busy} className="btn-secondary text-xs">Cancel</button>
          <button
            onClick={() => onSave(isAll ? [] : [...picked])}
            disabled={busy}
            className="px-3 py-1.5 rounded-lg border border-teal-accent/40 bg-teal-accent/15 text-teal-accent text-xs font-semibold disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
