import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

// Admin → Trading Rules: the broker's house rules (stored per broker,
// enforced by the order engine and the background worker) and two
// compliance reports — accounts below the weekly trade minimum, and clients
// trading from the same IP address or device.
//
// Every rule starts ON at the standard terms (the server's defaults) until the
// broker saves its own values; the form always shows the values in force.

// The standard terms — what "Fill from the standard terms" puts in the form.
// Matches the server's defaults (tradingRules.service DEFAULTS).
const STANDARD_TERMS = {
  openingPendingBlockMinutes: '1', maxHoldingDays: '14', stopOutLevel: '10', marginCallLevel: '50', minWeeklyTrades: '10',
  blockAdvanceStopLoss: '1', corporateActionSquareOff: '1', blockHedging: '1',
};

const RULES = [
  {
    key: 'openingPendingBlockMinutes',
    label: 'Pending orders blocked after the open (minutes)',
    hint: 'For this many minutes after a session opens only Market orders are accepted. 0 = off. Terms: “Pending orders are not accepted within the first 1 minute after market opening.”',
  },
  {
    key: 'maxHoldingDays',
    label: 'Maximum holding period (days)',
    hint: 'A position open longer than this is squared off at the market price (close reason “Max holding”). 0 = off. Terms: “Holding positions for more than 2 weeks is not permitted” → 14.',
  },
  {
    key: 'stopOutLevel',
    label: 'Auto square-off at margin level (%)',
    hint: 'Equity ÷ used margin × 100. At or below this the server squares off positions, largest loser first. 0 = only when equity reaches zero. Terms: “below 10% of the margin used” → 10.',
  },
  {
    key: 'marginCallLevel',
    label: 'Margin call at margin level (%)',
    hint: 'Warns the client before the square-off. Must be above the square-off level.',
  },
  {
    key: 'minWeeklyTrades',
    label: 'Minimum trades per week',
    hint: 'Live accounts with fewer filled trades in the last 7 days are listed under “Weekly activity”. Nothing is done to them automatically. 0 = off.',
  },
  {
    key: 'blockAdvanceStopLoss',
    toggle: true,
    label: 'Block Advance Stop Loss orders',
    hint: 'A Stop order that would open a new position (Buy Stop / Sell Stop) is refused. A stop loss on an open position is still allowed. Terms: “Advance Stop Loss orders are not permitted on the server.”',
  },
  {
    key: 'corporateActionSquareOff',
    toggle: true,
    label: 'Square off before a corporate action',
    hint: 'From the square-off time on each corporate action (default 15:00 IST on the last weekday before the ex-date) until the ex-date: open positions in that symbol are squared off at the market price (close reason “Corporate action”), resting orders there are cancelled and new positions refused. The platform enters corporate actions under Corporate Actions. Terms: “All open positions in the affected script may be squared off before the Ex-Date.”',
  },
  {
    key: 'blockHedging',
    toggle: true,
    label: 'Block hedging',
    hint: 'An order that would open a position opposite to an open position in the same symbol on the same account (a Sell while holding a Buy, or the reverse) is refused — the client is told to close the existing position instead. A pending order that reaches its price while an opposite position is open is rejected. Closing or partly closing a position is not affected. Terms: “Hedging … is strictly prohibited.”',
  },
];

const TABS = [
  { key: 'rules', label: 'Rules' },
  { key: 'activity', label: 'Weekly activity' },
  { key: 'shared', label: 'Same IP / device' },
];

const fmtDate = (d) => (d ? new Date(d).toLocaleString() : '—');

function RulesTab() {
  const [form, setForm] = useState({});
  const [defaults, setDefaults] = useState({});
  const [saved, setSaved] = useState(true);
  const [levels, setLevels] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // The form shows the values IN FORCE — the broker's saved ones, else the
  // server's defaults — so what is on screen is what the server enforces.
  const apply = (d) => {
    const f = {};
    for (const r of RULES) f[r.key] = d?.rules?.[r.key] == null ? '' : String(d.rules[r.key]);
    setForm(f);
    setDefaults(d?.defaults || {});
    setSaved(d?.saved !== false);
    setLevels(d?.levels || null);
    setDirty(false);
  };

  useEffect(() => {
    (async () => {
      try {
        const { data } = await api.get('/admin/trading-rules');
        apply(data.data);
      } catch (e) { toast.error(errorMessage(e)); }
      finally { setLoading(false); }
    })();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const body = {};
      for (const r of RULES) {
        const v = String(form[r.key] ?? '').trim();
        // Blank = the default (the server saves the standard-terms value); 0 turns a rule off.
        body[r.key] = v === '' ? null : Number(v);
      }
      const { data } = await api.put('/admin/trading-rules', body);
      apply(data.data);
      toast.success('Trading rules saved');
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  };

  const preset = () => {
    setForm({ ...STANDARD_TERMS });
    setDirty(true);
  };

  if (loading) return <div className="card p-6 text-center text-text-muted text-sm">Loading…</div>;
  return (
    <div className="space-y-4">
      {!saved && (
        <div className="card p-3 text-sm text-text-secondary max-w-3xl">
          Nothing saved yet — the standard terms below are in force. Change any value (0 turns a rule off) and Save to make them your own.
        </div>
      )}
      {levels && (
        <div className="text-xs text-text-muted max-w-3xl">
          In force now: margin call at <b className="text-white">{levels.callLevel}%</b>, automatic square-off at{' '}
          <b className="text-white">{levels.stopLevel}%</b> margin level.
        </div>
      )}
      <div className="card p-4 space-y-5">
        {RULES.map((r) => r.toggle ? (
          <div key={r.key}>
            <label className="flex items-center gap-2 text-sm text-white cursor-pointer">
              <input
                type="checkbox"
                checked={form[r.key] === '1'}
                onChange={(e) => { setForm((x) => ({ ...x, [r.key]: e.target.checked ? '1' : '0' })); setDirty(true); }}
              />
              {r.label}
            </label>
            <div className="text-xs text-text-muted mt-1 max-w-2xl">
              {r.hint}
              {defaults[r.key] != null && <> Default: {Number(defaults[r.key]) ? 'on' : 'off'}.</>}
            </div>
          </div>
        ) : (
          <div key={r.key}>
            <label className="label">{r.label}</label>
            <input
              className="input max-w-xs"
              inputMode="decimal"
              value={form[r.key] ?? ''}
              placeholder={defaults[r.key] != null ? `default: ${defaults[r.key]}` : ''}
              onChange={(e) => { setForm((x) => ({ ...x, [r.key]: e.target.value.replace(/[^0-9.]/g, '') })); setDirty(true); }}
            />
            <div className="text-xs text-text-muted mt-1 max-w-2xl">
              {r.hint}
              {defaults[r.key] != null && <> Default: {defaults[r.key]} (blank = default).</>}
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <button onClick={save} disabled={saving || !dirty} className="btn-primary text-sm disabled:opacity-50">
          {saving ? 'Saving…' : dirty ? 'Save rules' : saved ? 'Saved' : 'Using the standard terms'}
        </button>
        <button onClick={preset} className="btn-ghost text-sm">Fill from the standard terms (1 min · 14 days · 10% · 10 trades · no advance SL · corporate actions · no hedging)</button>
      </div>
      <div className="text-xs text-text-muted max-w-2xl">
        Close-only and banned symbols are set per instrument in <b>Instruments</b> (Disable trading → existing positions can
        still be squared off; Ban → “Security is under ban”). Profit reversal for prohibited trading is in
        <b> Orders Management → Closed History</b>.
      </div>
    </div>
  );
}

function ActivityTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [onlyBelow, setOnlyBelow] = useState(true);
  const [days, setDays] = useState(7);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: r } = await api.get('/admin/trading-rules/activity', { params: { days, onlyBelow } });
      setData(r.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  }, [days, onlyBelow]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap text-sm">
        <label className="flex items-center gap-2 text-text-secondary">
          Window
          <select className="input py-1 w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[7, 14, 30].map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-text-secondary">
          <input type="checkbox" checked={onlyBelow} onChange={(e) => setOnlyBelow(e.target.checked)} />
          Only accounts below the minimum
        </label>
        <button className="btn-ghost text-xs py-1" onClick={load}>Refresh</button>
      </div>
      {data && !data.min && (
        <div className="card p-3 text-sm text-warn">The weekly minimum is off — set “Minimum trades per week” under Rules. Showing every live account’s count.</div>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-text-muted border-b border-border-dark">
              <th className="py-2 px-3">Client</th><th className="py-2 px-3">Account</th>
              <th className="py-2 px-3 text-right">Trades</th><th className="py-2 px-3">Last trade</th><th className="py-2 px-3">Status</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="py-6 text-center text-text-muted">Loading…</td></tr>
            ) : !data?.items?.length ? (
              <tr><td colSpan={5} className="py-6 text-center text-text-muted">{onlyBelow && data?.min ? 'Every live account met the minimum.' : 'No live accounts.'}</td></tr>
            ) : data.items.map((r) => (
              <tr key={r.accountId} className="table-row">
                <td className="py-2 px-3"><div className="text-white">{r.userName}</div><div className="text-[11px] text-text-muted">{r.userUid || r.email}</div></td>
                <td className="py-2 px-3 font-mono text-xs">{r.accountNumber} <span className="text-text-muted">· {r.accountType}</span></td>
                <td className={`py-2 px-3 text-right font-semibold ${r.below ? 'text-bear' : 'text-white'}`}>{r.trades}{data.min ? <span className="text-text-muted font-normal"> / {data.min}</span> : null}</td>
                <td className="py-2 px-3 text-xs text-text-secondary">{fmtDate(r.lastTradeAt)}</td>
                <td className="py-2 px-3 text-xs">{r.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SharedTab() {
  const [by, setBy] = useState('ip');
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const { data: r } = await api.get('/admin/trading-rules/shared-access', { params: { by, days } });
      setData(r.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  }, [by, days]);
  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-3">
      <div className="text-xs text-text-muted max-w-3xl">
        Two or more clients whose orders came from the same {by === 'ip' ? 'IP address' : 'device'}. Terms: “If trading activity is
        detected from the same IP address or the same device across multiple accounts, such trades may be removed.”
        Review the clients, then delete or reverse their trades from Orders Management. Recorded for orders placed after this update; the device id
        comes from apps that send it.
      </div>
      <div className="flex items-center gap-3 flex-wrap text-sm">
        <div className="flex rounded-md border border-border-dark overflow-hidden">
          {[['ip', 'Same IP'], ['device', 'Same device']].map(([k, l]) => (
            <button key={k} onClick={() => setBy(k)} className={`px-3 py-1.5 text-xs font-semibold ${by === k ? 'bg-primary-500/15 text-primary-500' : 'text-text-secondary hover:bg-bg-hover'}`}>{l}</button>
          ))}
        </div>
        <select className="input py-1 w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {[7, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
        </select>
        <button className="btn-ghost text-xs py-1" onClick={load}>Refresh</button>
      </div>
      {loading ? (
        <div className="card p-6 text-center text-text-muted text-sm">Loading…</div>
      ) : !data?.items?.length ? (
        <div className="card p-6 text-center text-text-muted text-sm">No {by === 'ip' ? 'IP address' : 'device'} was used by more than one client.</div>
      ) : data.items.map((g) => (
        <div key={g.key} className="card p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="font-mono text-sm text-white break-all">{g.key}</div>
            <span className="text-[11px] font-bold text-bear">{g.clients} clients</span>
          </div>
          <table className="w-full text-sm">
            <tbody>
              {g.users.map((u) => (
                <tr key={u.userId} className="table-row">
                  <td className="py-1.5 px-2"><span className="text-white">{u.userName}</span> <span className="text-[11px] text-text-muted">{u.userUid || u.email}</span></td>
                  <td className="py-1.5 px-2 font-mono text-xs">{u.accounts.join(', ')}</td>
                  <td className="py-1.5 px-2 text-right text-xs">{u.orders} orders</td>
                  <td className="py-1.5 px-2 text-right text-xs text-text-muted">{fmtDate(u.lastOrderAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

export default function TradingRules() {
  const [tab, setTab] = useState('rules');
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-white">Trading Rules</h1>
        <p className="text-sm text-text-muted mt-0.5 max-w-3xl">
          Your house rules, enforced by the server for every order — web, app, desk and API. Every rule starts at the standard
          terms; change any value, or set it to 0 / untick it to turn it off.
        </p>
      </div>
      <div className="flex gap-1 border-b border-border-dark">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 -mb-px ${tab === t.key ? 'border-primary-500 text-white' : 'border-transparent text-text-muted hover:text-text-secondary'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'rules' && <RulesTab />}
      {tab === 'activity' && <ActivityTab />}
      {tab === 'shared' && <SharedTab />}
    </div>
  );
}
