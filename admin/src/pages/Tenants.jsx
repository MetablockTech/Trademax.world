import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import PageHero from '../components/PageHero';
import { useConfirm } from '../components/ConfirmProvider';

/**
 * White-label — the white-label sites (tenants) on this platform. Super Admin
 * only (backend: /api/admin/tenants). Shown as "White-label" in the console;
 * the code says "tenant", and "broker" stays the user's external broker.
 *
 * A broker is created with its owner: a "Broker Admin" login that opens this
 * same console on the broker's own domain, sees only that broker's users,
 * money and staff, and creates its own admins and managers — up to the limits
 * set here. "DEFAULT" is the platform itself: every user from before brokers
 * existed. It cannot be suspended.
 */

const MARKETS = [
  { key: 'FOREX', label: 'Forex' },
  { key: 'CRYPTO', label: 'Crypto' },
  { key: 'STOCK', label: 'Stocks' },
  { key: 'INDEX', label: 'Indices' },
  { key: 'COMMODITY', label: 'Commodities' },
];
// How each execution mode reads in the "Book" column. A broker picks its own
// in its Settings (A-Book / Hybrid need its own LP account).
const MODE_LABEL = {
  INTERNAL_MATCHING: 'Internal', B_BOOK: 'B-Book', A_BOOK: 'A-Book', HYBRID: 'Hybrid',
};

const blankForm = () => ({
  code: '', name: '', domains: '', supportEmail: '', supportPhone: '',
  maxAdmins: '', maxManagers: '', maxUsers: '',
  enabledMarkets: MARKETS.map((m) => m.key),
  ownerEmail: '', ownerFirstName: '', ownerLastName: '', ownerPassword: '',
});

const fromTenant = (t) => ({
  ...blankForm(),
  code: t.code,
  name: t.name,
  domains: (t.domains || []).join(', '),
  supportEmail: t.support?.email || '',
  supportPhone: t.support?.phone || '',
  maxAdmins: t.limits?.maxAdmins ?? '',
  maxManagers: t.limits?.maxManagers ?? '',
  maxUsers: t.limits?.maxUsers ?? '',
  enabledMarkets: t.enabledMarkets || [],
});

const payloadOf = (f) => ({
  code: f.code.trim(),
  name: f.name.trim(),
  domains: f.domains.split(',').map((d) => d.trim()).filter(Boolean),
  support: { email: f.supportEmail.trim(), phone: f.supportPhone.trim() },
  limits: { maxAdmins: f.maxAdmins, maxManagers: f.maxManagers, maxUsers: f.maxUsers },
  enabledMarkets: f.enabledMarkets,
});

export default function Tenants() {
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null | 'new' | tenant
  const [domainsOf, setDomainsOf] = useState(null); // tenant whose domains are being checked
  const confirm = useConfirm();

  const load = async () => {
    try {
      const { data } = await api.get('/admin/tenants');
      setTenants(data.data || []);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const setStatus = async (t, status) => {
    const verb = status === 'SUSPENDED' ? 'Suspend' : 'Activate';
    const ok = await confirm(
      status === 'SUSPENDED'
        ? `Suspend ${t.name}? Its domain stops serving it and everyone signed in there is signed out. Data is kept.`
        : `Activate ${t.name} again?`
    );
    if (!ok) return;
    try {
      await api.post(`/admin/tenants/${t._id}/status`, { status });
      toast.success(`${verb}d`);
      load();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <div className="space-y-5 max-w-[1400px]">
      <PageHero
        eyebrow="Platform"
        title="White-label"
        subtitle="White-label sites on this platform. Each has its own domain, users, money and staff — and an owner who runs it from this console on that domain."
        actions={<button onClick={() => setEditing('new')} className="btn-primary text-sm">+ New white-label</button>}
      />

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase tracking-wider text-text-muted border-b border-border-subtle bg-bg-hover/40">
              <th className="text-left py-2.5 px-3">White-label</th>
              <th className="text-left py-2.5 px-3">Domains</th>
              <th className="text-left py-2.5 px-3">Owner</th>
              <th className="text-center py-2.5 px-3">Users</th>
              <th className="text-center py-2.5 px-3">Admins</th>
              <th className="text-center py-2.5 px-3">Managers</th>
              <th className="text-center py-2.5 px-3">Book</th>
              <th className="text-center py-2.5 px-3">Status</th>
              <th className="text-right py-2.5 px-3">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={9} className="py-10 text-center text-text-muted">Loading…</td></tr>}
            {!loading && tenants.map((t) => (
              <tr key={t._id} className="table-row">
                <td className="py-2 px-3">
                  <div className="font-semibold text-text-primary">{t.name}</div>
                  <div className="text-xs text-text-muted font-mono">{t.code}{t.isDefault ? ' · the platform' : ''}</div>
                </td>
                <td className="py-2 px-3 text-xs">
                  {t.domains.length ? t.domains.join(', ') : <span className="text-text-muted">{t.isDefault ? 'every other host' : '—'}</span>}
                </td>
                <td className="py-2 px-3 text-xs">{t.owner ? t.owner.email : <span className="text-text-muted">Super Admin</span>}</td>
                <td className="py-2 px-3 text-center tabular-nums">{t.stats.users}</td>
                <td className="py-2 px-3 text-center tabular-nums">
                  {t.stats.admins}{t.limits?.maxAdmins != null ? <span className="text-text-muted"> / {t.limits.maxAdmins}</span> : ''}
                </td>
                <td className="py-2 px-3 text-center tabular-nums">
                  {t.stats.managers}{t.limits?.maxManagers != null ? <span className="text-text-muted"> / {t.limits.maxManagers}</span> : ''}
                </td>
                <td className="py-2 px-3 text-center text-xs">{MODE_LABEL[t.routingMode] || t.routingMode || '—'}</td>
                <td className="py-2 px-3 text-center">
                  <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${t.status === 'ACTIVE' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>
                    {t.status}
                  </span>
                </td>
                <td className="py-2 px-3 text-right whitespace-nowrap">
                  <button onClick={() => setEditing(t)} className="btn-ghost text-xs text-text-secondary">Edit</button>
                  {!t.isDefault && t.domains.length > 0 && (
                    <button onClick={() => setDomainsOf(t)} className="btn-ghost text-xs text-text-secondary">Domain</button>
                  )}
                  {!t.isDefault && (t.status === 'ACTIVE'
                    ? <button onClick={() => setStatus(t, 'SUSPENDED')} className="btn-ghost text-xs text-rose-400">Suspend</button>
                    : <button onClick={() => setStatus(t, 'ACTIVE')} className="btn-ghost text-xs text-emerald-400">Activate</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {domainsOf && <DomainModal tenant={domainsOf} onClose={() => setDomainsOf(null)} />}

      {editing && (
        <BrokerModal
          tenant={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}
    </div>
  );
}

function BrokerModal({ tenant, onClose, onSaved }) {
  const creating = !tenant;
  const [form, setForm] = useState(() => (tenant ? fromTenant(tenant) : blankForm()));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const toggleMarket = (key) => setForm((f) => ({
    ...f,
    enabledMarkets: f.enabledMarkets.includes(key) ? f.enabledMarkets.filter((m) => m !== key) : [...f.enabledMarkets, key],
  }));

  const submit = async () => {
    setBusy(true);
    try {
      if (creating) {
        await api.post('/admin/tenants', {
          ...payloadOf(form),
          owner: { email: form.ownerEmail.trim(), firstName: form.ownerFirstName.trim(), lastName: form.ownerLastName.trim(), password: form.ownerPassword },
        });
        toast.success('White-label created — its owner can sign in on its domain');
      } else {
        const body = payloadOf(form);
        if (tenant.isDefault) delete body.code;
        await api.put(`/admin/tenants/${tenant._id}`, body);
        toast.success('White-label updated');
      }
      onSaved();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-bg-card rounded-2xl border border-border-dark max-w-2xl w-full shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-border-dark flex items-center justify-between sticky top-0 bg-bg-card">
          <h3 className="text-base font-bold text-text-primary">{creating ? 'New white-label' : `Edit ${tenant.name}`}</h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary text-xl leading-none">×</button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><div className="label mb-1">Name *</div><input className="input" value={form.name} onChange={set('name')} placeholder="ABC Securities" autoFocus /></label>
            <label className="block">
              <div className="label mb-1">Code *</div>
              <input className="input font-mono uppercase" value={form.code} onChange={set('code')} placeholder="ABC" disabled={!creating} />
            </label>
          </div>
          <label className="block">
            <div className="label mb-1">Domains</div>
            <input className="input" value={form.domains} onChange={set('domains')} placeholder="abc-trading.com, www.abc-trading.com" disabled={tenant?.isDefault} />
            <div className="text-xs text-text-muted mt-1">
              The white-label&apos;s site and console answer on these. Point each one&apos;s DNS at this server; SSL is set up on the server.
            </div>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block"><div className="label mb-1">Support email</div><input className="input" value={form.supportEmail} onChange={set('supportEmail')} /></label>
            <label className="block"><div className="label mb-1">Support phone</div><input className="input" value={form.supportPhone} onChange={set('supportPhone')} /></label>
          </div>

          <div>
            <div className="label mb-1">Limits (blank = no limit)</div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block"><div className="text-xs text-text-muted mb-1">Max admins</div><input className="input" type="number" min="0" value={form.maxAdmins} onChange={set('maxAdmins')} /></label>
              <label className="block"><div className="text-xs text-text-muted mb-1">Max managers</div><input className="input" type="number" min="0" value={form.maxManagers} onChange={set('maxManagers')} /></label>
              <label className="block"><div className="text-xs text-text-muted mb-1">Max users per admin tree</div><input className="input" type="number" min="0" value={form.maxUsers} onChange={set('maxUsers')} /></label>
            </div>
          </div>

          <div>
            <div className="text-xs text-text-muted mb-3">
              Its order book (B-Book by default) is the white-label&apos;s own choice — in its Settings, where A-Book /
              Hybrid need its own LP account. Its owner sets that, signed in on its own domain.
            </div>
            <div>
              <div className="label mb-1">Markets</div>
              <div className="flex flex-wrap gap-2">
                {MARKETS.map((m) => (
                  <label key={m.key} className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input type="checkbox" checked={form.enabledMarkets.includes(m.key)} onChange={() => toggleMarket(m.key)} />
                    {m.label}
                  </label>
                ))}
              </div>
            </div>
          </div>

          {creating && (
            <div className="rounded-xl border border-border-dark p-3 space-y-3">
              <div className="label">Owner — the white-label&apos;s own Super Admin</div>
              <label className="block"><div className="text-xs text-text-muted mb-1">Email *</div><input className="input" value={form.ownerEmail} onChange={set('ownerEmail')} placeholder="owner@abc-trading.com" /></label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block"><div className="text-xs text-text-muted mb-1">First name</div><input className="input" value={form.ownerFirstName} onChange={set('ownerFirstName')} /></label>
                <label className="block"><div className="text-xs text-text-muted mb-1">Last name</div><input className="input" value={form.ownerLastName} onChange={set('ownerLastName')} /></label>
              </div>
              <label className="block">
                <div className="text-xs text-text-muted mb-1">Password *</div>
                <input className="input" type="password" value={form.ownerPassword} onChange={set('ownerPassword')} autoComplete="new-password" />
                <div className="text-xs text-text-muted mt-1">They sign in at their domain&apos;s /admin and must turn on 2FA, like every admin.</div>
              </label>
            </div>
          )}
        </div>
        <div className="px-5 py-3 border-t border-border-dark flex justify-end gap-2 sticky bottom-0 bg-bg-card">
          <button onClick={onClose} className="btn-ghost text-sm">Cancel</button>
          <button onClick={submit} disabled={busy} className="btn-primary text-sm disabled:opacity-50">
            {busy ? 'Saving…' : creating ? 'Create white-label' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Is each of a broker's domains live? DNS (do its A records point at this
 * platform?) and HTTPS (does https://<domain> answer as THIS broker?), plus
 * the two steps that make it so: the DNS record, then add-broker-domain.sh on
 * the server (nginx vhost + Let's Encrypt).
 */
function DomainModal({ tenant, onClose }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      const { data } = await api.get(`/admin/tenants/${tenant._id}/domain-status`);
      setSt(data.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };
  useEffect(() => { check(); }, []);
  const mark = (ok, unknown) => (ok ? <span className="text-emerald-400">✓</span> : unknown ? <span className="text-text-muted">?</span> : <span className="text-rose-400">✗</span>);
  const ip = st?.platformIps?.[0] || 'this server';

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-bg-card rounded-2xl border border-border-dark max-w-2xl w-full shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 py-3 border-b border-border-dark flex items-center justify-between">
          <h3 className="text-base font-bold text-text-primary">{tenant.name} — domains</h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary text-xl leading-none">×</button>
        </div>
        <div className="p-5 space-y-4 text-sm">
          {!st && <div className="text-text-muted">{busy ? 'Checking…' : 'No result'}</div>}
          {st && st.domains.map((d) => (
            <div key={d.domain} className="rounded-xl border border-border-dark p-3">
              <div className="font-mono text-text-primary mb-2">{d.domain}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div>
                  {mark(d.dns.pointsHere, d.dns.pointsHere === null)} DNS{' '}
                  <span className="text-text-muted">{d.dns.ips.length ? d.dns.ips.join(', ') : 'no A record'}</span>
                </div>
                <div>
                  {mark(d.https.servesThisBroker)} HTTPS{' '}
                  <span className="text-text-muted">
                    {d.https.servesThisBroker ? 'serves this white-label' : d.https.ok ? 'answers, but not as this white-label' : (d.https.error || 'not reachable')}
                  </span>
                </div>
              </div>
            </div>
          ))}
          <div className="rounded-xl bg-bg-hover/40 p-3 text-xs text-text-secondary space-y-2">
            <div className="font-semibold text-text-primary">Setting a domain up</div>
            <div>1. At the domain&apos;s DNS: an <b>A record</b> to <span className="font-mono">{ip}</span> (TTL 300).</div>
            <div>
              2. On the server, from the repo checkout:
              <div className="font-mono bg-bg-dark rounded p-2 mt-1 break-all">
                sudo ./add-broker-domain.sh {tenant.domains[0] || 'yourbrand.example.com'} you@yourmail.com
              </div>
            </div>
            <div>3. Check again here — both ticks green, and the white-label&apos;s owner signs in at its domain&apos;s /admin.</div>
          </div>
        </div>
        <div className="px-5 py-3 border-t border-border-dark flex justify-end gap-2">
          <button onClick={check} disabled={busy} className="btn-ghost text-sm">{busy ? 'Checking…' : 'Check again'}</button>
          <button onClick={onClose} className="btn-primary text-sm">Close</button>
        </div>
      </div>
    </div>
  );
}
