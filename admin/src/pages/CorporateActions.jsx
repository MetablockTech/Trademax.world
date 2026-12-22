import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

// Admin → Corporate Actions (platform-wide, like the instrument catalogue).
//
// Split / bonus / dividend adjust open positions on the ex-date (worker).
// Merger / demerger / lot size change are recorded only. Every action can
// carry a square-off time before its ex-date: brokers whose Trading Rules
// have "Square off before a corporate action" on get their clients' positions
// in the symbol squared off from then until the ex-date, and new ones refused.
// Times are shown and entered in IST — the cash-equity market's clock.

const TYPES = [
  { value: 'DIVIDEND', label: 'Dividend' },
  { value: 'BONUS', label: 'Bonus' },
  { value: 'SPLIT', label: 'Split' },
  { value: 'MERGER', label: 'Merger' },
  { value: 'DEMERGER', label: 'Demerger' },
  { value: 'LOT_SIZE_CHANGE', label: 'Lot size change' },
];
const typeLabel = (t) => TYPES.find((x) => x.value === t)?.label || t;

const IST_MS = 5.5 * 60 * 60 * 1000;
const fmtIstDate = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const fmtIst = (d) => (d
  ? `${new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} IST`
  : '—');
// <input type="datetime-local"> value read/written as IST, whatever the browser's zone.
const toIstInput = (d) => (d ? new Date(new Date(d).getTime() + IST_MS).toISOString().slice(0, 16) : '');
const fromIstInput = (v) => (v ? new Date(`${v}:00+05:30`).toISOString() : null);

// Mirrors backend corporateActions.service.defaultSquareOffAt: 15:00 IST on
// the last weekday before the ex-date. Shown so the admin sees what "default" means.
function defaultSquareOffAt(exDate) {
  if (!exDate) return null;
  const ist = new Date(new Date(exDate).getTime() + IST_MS);
  const day = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  do { day.setUTCDate(day.getUTCDate() - 1); } while (day.getUTCDay() === 0 || day.getUTCDay() === 6);
  return new Date(day.getTime() + 15 * 60 * 60 * 1000 - IST_MS);
}

const EMPTY = { symbol: '', type: 'DIVIDEND', exDate: '', amount: '', ratioFrom: '1', ratioTo: '2', squareOff: 'default', squareOffAt: '', note: '' };

function NewActionForm({ onCreated }) {
  const [f, setF] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const def = f.exDate ? defaultSquareOffAt(f.exDate) : null;

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body = { symbol: f.symbol.trim().toUpperCase(), type: f.type, exDate: f.exDate, note: f.note.trim() };
      if (f.type === 'DIVIDEND') body.amount = f.amount;
      if (f.type === 'SPLIT' || f.type === 'BONUS') { body.ratioFrom = f.ratioFrom; body.ratioTo = f.ratioTo; }
      // Omitted → the server's default; null → no square-off.
      if (f.squareOff === 'none') body.squareOffAt = null;
      if (f.squareOff === 'custom') body.squareOffAt = fromIstInput(f.squareOffAt);
      await api.post('/admin/corporate-actions', body);
      toast.success(`${typeLabel(f.type)} for ${body.symbol} saved`);
      setF(EMPTY);
      onCreated();
    } catch (err) { toast.error(errorMessage(err)); }
    finally { setSaving(false); }
  };

  return (
    <form onSubmit={submit} className="card p-4 space-y-4">
      <div className="text-sm font-semibold text-white">New corporate action</div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="label">Symbol</label>
          <input className="input" required value={f.symbol} placeholder="RELIANCE" onChange={(e) => set('symbol', e.target.value.toUpperCase())} />
        </div>
        <div>
          <label className="label">Type</label>
          <select className="input" value={f.type} onChange={(e) => set('type', e.target.value)}>
            {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Ex-date</label>
          <input type="date" className="input" required value={f.exDate} onChange={(e) => set('exDate', e.target.value)} />
        </div>
        {f.type === 'DIVIDEND' && (
          <div>
            <label className="label">Dividend per share</label>
            <input className="input" required inputMode="decimal" value={f.amount} placeholder="10" onChange={(e) => set('amount', e.target.value.replace(/[^0-9.]/g, ''))} />
          </div>
        )}
        {(f.type === 'SPLIT' || f.type === 'BONUS') && (
          <div>
            <label className="label">Ratio (from : to)</label>
            <div className="flex items-center gap-2">
              <input className="input" required inputMode="numeric" value={f.ratioFrom} onChange={(e) => set('ratioFrom', e.target.value.replace(/[^0-9.]/g, ''))} />
              <span className="text-text-muted">:</span>
              <input className="input" required inputMode="numeric" value={f.ratioTo} onChange={(e) => set('ratioTo', e.target.value.replace(/[^0-9.]/g, ''))} />
            </div>
          </div>
        )}
        <div className="sm:col-span-2">
          <label className="label">Note (optional)</label>
          <input className="input" value={f.note} onChange={(e) => set('note', e.target.value)} />
        </div>
      </div>

      <div>
        <label className="label">Square off open positions before the ex-date</label>
        <div className="flex flex-wrap items-center gap-3">
          <select className="input w-auto" value={f.squareOff} onChange={(e) => set('squareOff', e.target.value)}>
            <option value="default">Default — 15:00 IST, last weekday before</option>
            <option value="custom">At a time I choose</option>
            <option value="none">Don’t square off</option>
          </select>
          {f.squareOff === 'default' && def && <span className="text-xs text-text-secondary">{fmtIst(def)}</span>}
          {f.squareOff === 'custom' && (
            <input type="datetime-local" className="input w-auto" required value={f.squareOffAt} onChange={(e) => set('squareOffAt', e.target.value)} />
          )}
        </div>
        <div className="text-xs text-text-muted mt-1 max-w-2xl">
          Applies to brokers with <b>Trading Rules → Square off before a corporate action</b> on. Move the time when a market holiday
          falls on the default day. Time is IST.
        </div>
      </div>

      <button type="submit" disabled={saving} className="btn-primary text-sm disabled:opacity-50">{saving ? 'Saving…' : 'Save corporate action'}</button>
    </form>
  );
}

function SquareOffCell({ ca, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (squareOffAt) => {
    setSaving(true);
    try {
      await api.patch(`/admin/corporate-actions/${ca._id}`, { squareOffAt });
      toast.success('Square-off time saved');
      setEditing(false);
      onSaved();
    } catch (err) { toast.error(errorMessage(err)); }
    finally { setSaving(false); }
  };

  if (!editing) {
    return (
      <div className="flex items-center gap-2">
        <span className={ca.squareOffAt ? 'text-white' : 'text-text-muted'}>{ca.squareOffAt ? fmtIst(ca.squareOffAt) : 'None'}</span>
        {!ca.applied && (
          <button className="text-[11px] text-primary-500 hover:underline" onClick={() => { setValue(toIstInput(ca.squareOffAt || defaultSquareOffAt(ca.exDate))); setEditing(true); }}>
            Change
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input type="datetime-local" className="input py-1 w-auto text-xs" value={value} onChange={(e) => setValue(e.target.value)} />
      <button disabled={saving || !value} className="btn-primary text-xs py-1 disabled:opacity-50" onClick={() => save(fromIstInput(value))}>Save</button>
      <button disabled={saving} className="btn-ghost text-xs py-1" onClick={() => save(null)}>No square-off</button>
      <button disabled={saving} className="btn-ghost text-xs py-1" onClick={() => setEditing(false)}>Cancel</button>
    </div>
  );
}

function statusOf(ca) {
  if (ca.applied) return { text: `Applied${ca.appliedCount ? ` · ${ca.appliedCount} adjusted` : ''}`, cls: 'text-text-muted' };
  const now = Date.now();
  if (ca.squareOffAt && new Date(ca.squareOffAt).getTime() <= now && new Date(ca.exDate).getTime() > now) {
    return { text: `Square-off window open${ca.squaredOffCount ? ` · ${ca.squaredOffCount} closed` : ''}`, cls: 'text-warn' };
  }
  return { text: 'Scheduled', cls: 'text-white' };
}

export default function CorporateActions() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [show, setShow] = useState('upcoming');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = show === 'upcoming' ? { applied: false } : {};
      const { data } = await api.get('/admin/corporate-actions', { params });
      setItems(data.data || []);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  }, [show]);
  useEffect(() => { load(); }, [load]);

  const remove = async (ca) => {
    if (!window.confirm(`Delete the ${typeLabel(ca.type).toLowerCase()} for ${ca.symbol}?`)) return;
    try {
      await api.delete(`/admin/corporate-actions/${ca._id}`);
      toast.success('Deleted');
      load();
    } catch (e) { toast.error(errorMessage(e)); }
  };

  const detail = (ca) => {
    if (ca.type === 'DIVIDEND') return `${ca.amount} / share`;
    if (ca.type === 'SPLIT' || ca.type === 'BONUS') return `${ca.ratioFrom} : ${ca.ratioTo}`;
    return 'Recorded only';
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-white">Corporate Actions</h1>
        <p className="text-sm text-text-muted mt-0.5 max-w-3xl">
          Split, bonus and dividend adjust open positions on the ex-date. Merger, demerger and lot size change are recorded only.
          Each action can square off open positions in the symbol before its ex-date, for brokers whose Trading Rules turn that on.
        </p>
      </div>

      <NewActionForm onCreated={load} />

      <div className="flex items-center gap-3 text-sm">
        <div className="flex rounded-md border border-border-dark overflow-hidden">
          {[['upcoming', 'Not yet applied'], ['all', 'All']].map(([k, l]) => (
            <button key={k} onClick={() => setShow(k)} className={`px-3 py-1.5 text-xs font-semibold ${show === k ? 'bg-primary-500/15 text-primary-500' : 'text-text-secondary hover:bg-bg-hover'}`}>{l}</button>
          ))}
        </div>
        <button className="btn-ghost text-xs py-1" onClick={load}>Refresh</button>
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-text-muted border-b border-border-dark">
              <th className="py-2 px-3">Symbol</th><th className="py-2 px-3">Type</th><th className="py-2 px-3">Detail</th>
              <th className="py-2 px-3">Ex-date</th><th className="py-2 px-3">Square-off from</th><th className="py-2 px-3">Status</th><th className="py-2 px-3" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="py-6 text-center text-text-muted">Loading…</td></tr>
            ) : !items.length ? (
              <tr><td colSpan={7} className="py-6 text-center text-text-muted">{show === 'upcoming' ? 'No upcoming corporate actions.' : 'No corporate actions yet.'}</td></tr>
            ) : items.map((ca) => {
              const st = statusOf(ca);
              return (
                <tr key={ca._id} className="table-row align-top">
                  <td className="py-2 px-3 font-semibold text-white">{ca.symbol}{ca.note ? <div className="text-[11px] font-normal text-text-muted">{ca.note}</div> : null}</td>
                  <td className="py-2 px-3">{typeLabel(ca.type)}</td>
                  <td className="py-2 px-3 text-text-secondary">{detail(ca)}</td>
                  <td className="py-2 px-3">{fmtIstDate(ca.exDate)}</td>
                  <td className="py-2 px-3"><SquareOffCell ca={ca} onSaved={load} /></td>
                  <td className={`py-2 px-3 text-xs ${st.cls}`}>{st.text}</td>
                  <td className="py-2 px-3 text-right">
                    {!ca.applied && <button className="text-[11px] text-bear hover:underline" onClick={() => remove(ca)}>Delete</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
