import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import { useConfirm } from '../components/ConfirmProvider';

// Signals & Research — the desk publishes BUY / SELL calls (entry, stop-loss,
// up to three targets) to its clients. "Fill from technicals" runs the
// Technical Analysis engine (RSI, MACD, Stochastic, CCI, Williams %R, moving
// averages, ATR) on the symbol and fills the levels. The server follows every
// active signal against the live price: target hits, stop, expiry.

const TFS = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'];
const STATUS_TONE = {
  ACTIVE: 'text-primary-400', TARGET_HIT: 'text-bull', SL_HIT: 'text-bear', EXPIRED: 'text-text-muted', CLOSED: 'text-text-secondary', CANCELLED: 'text-text-muted',
};
const STATUS_LABEL = { ACTIVE: 'Active', TARGET_HIT: 'Target hit', SL_HIT: 'Stop hit', EXPIRED: 'Expired', CLOSED: 'Closed', CANCELLED: 'Cancelled' };
const RATING_LABEL = { STRONG_BUY: 'Strong Buy', BUY: 'Buy', NEUTRAL: 'Neutral', SELL: 'Sell', STRONG_SELL: 'Strong Sell' };
const ratingTone = (r) => (r && r.endsWith('BUY') ? 'text-bull' : r && r.endsWith('SELL') ? 'text-bear' : 'text-text-secondary');

const EMPTY = { symbol: '', side: 'BUY', timeframe: '1h', entry: '', stopLoss: '', t1: '', t2: '', t3: '', validForHours: '24', note: '', source: 'MANUAL', technicals: null };

function SignalForm({ initial, onDone, onCancel }) {
  const editing = !!initial?._id;
  const [f, setF] = useState(() => (initial ? {
    ...EMPTY, ...initial,
    entry: String(initial.entry ?? ''), stopLoss: String(initial.stopLoss ?? ''),
    t1: String(initial.targets?.[0] ?? ''), t2: String(initial.targets?.[1] ?? ''), t3: String(initial.targets?.[2] ?? ''),
    validForHours: '',
  } : EMPTY));
  const [ta, setTa] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  const fillFromTechnicals = async () => {
    if (!f.symbol.trim()) { toast.error('Enter a symbol first'); return; }
    setBusy(true);
    try {
      const { data } = await api.get(`/admin/signals/technicals/${encodeURIComponent(f.symbol.trim().toUpperCase())}`, { params: { timeframe: f.timeframe } });
      const t = data.data;
      setTa(t);
      if (t.insufficient) { toast.error(t.message); return; }
      if (!t.setup) { toast('Technicals are Neutral — no setup to fill. Enter levels yourself.'); return; }
      setF((x) => ({
        ...x,
        symbol: t.symbol,
        side: t.setup.side,
        entry: String(t.setup.entry), stopLoss: String(t.setup.stopLoss),
        t1: String(t.setup.targets[0] ?? ''), t2: String(t.setup.targets[1] ?? ''), t3: String(t.setup.targets[2] ?? ''),
        source: 'TECHNICAL',
        technicals: { rating: t.summary.rating, oscillators: t.oscillators.rating, movingAverages: t.movingAverages.rating },
        note: x.note || `${RATING_LABEL[t.summary.rating]} on ${t.timeframe}: oscillators ${RATING_LABEL[t.oscillators.rating]}, moving averages ${RATING_LABEL[t.movingAverages.rating]}. ${t.setup.basis}.`,
      }));
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const targets = [f.t1, f.t2, f.t3].filter((t) => String(t).trim() !== '');
      if (editing) {
        await api.put(`/admin/signals/${initial._id}`, { entry: f.entry, stopLoss: f.stopLoss, targets, note: f.note, ...(f.validForHours ? { validForHours: f.validForHours } : {}) });
        toast.success('Signal updated');
      } else {
        await api.post('/admin/signals', {
          symbol: f.symbol.trim().toUpperCase(), side: f.side, timeframe: f.timeframe,
          entry: f.entry, stopLoss: f.stopLoss, targets, note: f.note,
          validForHours: f.validForHours || undefined, source: f.source, technicals: f.technicals,
        });
        toast.success('Signal published to clients');
      }
      onDone();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  };

  const num = (k) => (e) => set(k, e.target.value.replace(/[^0-9.]/g, ''));

  return (
    <div className="card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <div className="font-semibold text-white">{editing ? `Edit ${initial.symbol} ${initial.side}` : 'New signal'}</div>
        {f.source === 'TECHNICAL' && <span className="text-[10px] font-bold uppercase tracking-wider text-primary-400">From technicals</span>}
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <label className="label">Symbol</label>
          <input className="input" value={f.symbol} disabled={editing} placeholder="EURUSD" onChange={(e) => set('symbol', e.target.value.toUpperCase())} />
        </div>
        <div>
          <label className="label">Side</label>
          <div className="flex gap-1">
            {['BUY', 'SELL'].map((s) => (
              <button key={s} type="button" disabled={editing} onClick={() => set('side', s)}
                className={`flex-1 py-2 rounded-md text-sm font-bold border ${f.side === s ? (s === 'BUY' ? 'btn-bull border-transparent' : 'btn-bear border-transparent') : 'border-border-dark text-text-secondary'}`}>{s}</button>
            ))}
          </div>
        </div>
        <div>
          <label className="label">Timeframe</label>
          <select className="input" value={f.timeframe} disabled={editing} onChange={(e) => set('timeframe', e.target.value)}>
            {TFS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="flex items-end">
          {!editing && <button type="button" className="btn-ghost w-full text-sm" disabled={busy} onClick={fillFromTechnicals}>Fill from technicals</button>}
        </div>
        <div><label className="label">Entry</label><input className="input" inputMode="decimal" value={f.entry} onChange={num('entry')} /></div>
        <div><label className="label">Stop-loss</label><input className="input" inputMode="decimal" value={f.stopLoss} onChange={num('stopLoss')} /></div>
        <div><label className="label">Valid for (hours)</label><input className="input" inputMode="numeric" value={f.validForHours} placeholder={editing ? 'unchanged' : 'no expiry'} onChange={num('validForHours')} /></div>
        <div />
        <div><label className="label">Target 1</label><input className="input" inputMode="decimal" value={f.t1} onChange={num('t1')} /></div>
        <div><label className="label">Target 2</label><input className="input" inputMode="decimal" value={f.t2} onChange={num('t2')} placeholder="optional" /></div>
        <div><label className="label">Target 3</label><input className="input" inputMode="decimal" value={f.t3} onChange={num('t3')} placeholder="optional" /></div>
      </div>
      <div>
        <label className="label">Research note (shown to clients)</label>
        <textarea className="input min-h-[70px]" maxLength={1000} value={f.note} onChange={(e) => set('note', e.target.value)} />
      </div>
      {ta && !ta.insufficient && (
        <div className="rounded-md border border-border-dark p-3 text-xs space-y-1">
          <div>
            <span className="text-text-muted">Technicals {ta.symbol} · {ta.timeframe}: </span>
            <b className={ratingTone(ta.summary.rating)}>{RATING_LABEL[ta.summary.rating]}</b>
            <span className="text-text-muted"> ({ta.summary.buy} buy · {ta.summary.neutral} neutral · {ta.summary.sell} sell) · price {ta.price} · ATR {ta.atr}</span>
          </div>
          {ta.pivots && <div className="text-text-muted">Pivots: S2 {ta.pivots.s2} · S1 {ta.pivots.s1} · P {ta.pivots.pivot} · R1 {ta.pivots.r1} · R2 {ta.pivots.r2}</div>}
        </div>
      )}
      <div className="flex gap-2">
        <button className="btn-primary text-sm disabled:opacity-50" disabled={busy} onClick={submit}>{editing ? 'Save' : 'Publish'}</button>
        <button className="btn-ghost text-sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export default function Signals() {
  const confirm = useConfirm();
  const [status, setStatus] = useState('active');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(null); // null | {} (new) | signal (edit)

  const load = useCallback(async () => {
    try {
      const { data: r } = await api.get('/admin/signals', { params: { status } });
      setData(r.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  }, [status]);
  useEffect(() => { setLoading(true); load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);

  const closeAs = async (s, st) => {
    const verb = st === 'CANCELLED' ? 'Withdraw' : 'Close';
    if (!(await confirm({ title: `${verb} signal`, message: `${verb} ${s.side} ${s.symbol} at the market price now?`, confirmText: verb, danger: st === 'CANCELLED' }))) return;
    try { await api.post(`/admin/signals/${s._id}/close`, { status: st }); toast.success(`Signal ${st === 'CANCELLED' ? 'withdrawn' : 'closed'}`); load(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const remove = async (s) => {
    if (!(await confirm({ title: 'Delete signal', message: `Delete ${s.side} ${s.symbol}? Clients stop seeing it and it leaves the hit-rate.`, confirmText: 'Delete', danger: true }))) return;
    try { await api.delete(`/admin/signals/${s._id}`); toast.success('Signal deleted'); load(); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  const st = data?.stats;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Signals &amp; Research</h1>
          <p className="text-sm text-text-muted mt-0.5 max-w-2xl">
            Buy / Sell calls with entry, stop-loss and targets for your clients. The server tracks each one live — target
            hits, stop, expiry — and clients see them under <b>Signals</b> with the technical summary for any symbol.
          </p>
        </div>
        {!form && <button className="btn-primary text-sm" onClick={() => setForm({})}>+ New signal</button>}
      </div>

      <div className="grid grid-cols-3 gap-3 max-w-xl">
        <div className="card p-3"><div className="text-[11px] uppercase text-text-muted">Active</div><div className="text-lg font-bold text-white">{st?.active ?? '—'}</div></div>
        <div className="card p-3"><div className="text-[11px] uppercase text-text-muted">Closed</div><div className="text-lg font-bold text-white">{st?.closed ?? '—'}</div></div>
        <div className="card p-3"><div className="text-[11px] uppercase text-text-muted">Hit rate</div><div className="text-lg font-bold text-bull">{st?.hitRate == null ? '—' : `${st.hitRate}%`}</div></div>
      </div>

      {form && <SignalForm initial={form._id ? form : null} onCancel={() => setForm(null)} onDone={() => { setForm(null); load(); }} />}

      <div className="flex gap-1">
        {['active', 'closed', 'all'].map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={`px-3 py-1.5 rounded-md text-xs font-semibold capitalize ${status === s ? 'bg-primary-500/15 text-primary-500' : 'text-text-secondary hover:bg-bg-hover'}`}>{s}</button>
        ))}
      </div>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-text-muted border-b border-border-dark">
              <th className="py-2 px-3">Signal</th><th className="py-2 px-3 text-right">Entry</th><th className="py-2 px-3 text-right">Stop</th>
              <th className="py-2 px-3">Targets</th><th className="py-2 px-3 text-right">Price</th><th className="py-2 px-3 text-right">Move</th>
              <th className="py-2 px-3">Status</th><th className="py-2 px-3">Published</th><th className="py-2 px-3" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} className="py-6 text-center text-text-muted">Loading…</td></tr>
            ) : !data?.items?.length ? (
              <tr><td colSpan={9} className="py-6 text-center text-text-muted">No {status === 'all' ? '' : status} signals.</td></tr>
            ) : data.items.map((s) => (
              <tr key={s._id} className="table-row align-top">
                <td className="py-2 px-3">
                  <span className={`font-bold ${s.side === 'BUY' ? 'text-bull' : 'text-bear'}`}>{s.side}</span> <span className="text-white font-semibold">{s.symbol}</span>
                  <div className="text-[11px] text-text-muted">{s.timeframe} · {s.source === 'TECHNICAL' ? 'technicals' : 'analyst'}</div>
                </td>
                <td className="py-2 px-3 text-right font-mono">{s.entry}</td>
                <td className="py-2 px-3 text-right font-mono text-bear">{s.stopLoss}</td>
                <td className="py-2 px-3 font-mono text-xs">
                  {s.targets.map((t, i) => (
                    <span key={i} className={`mr-2 ${i < s.targetsHit ? 'text-bull font-bold' : ''}`}>T{i + 1} {t}{i < s.targetsHit ? ' ✓' : ''}</span>
                  ))}
                </td>
                <td className="py-2 px-3 text-right font-mono">{s.status === 'ACTIVE' ? (s.livePrice ?? '—') : (s.closePrice ?? '—')}</td>
                <td className={`py-2 px-3 text-right font-semibold ${s.movePct > 0 ? 'text-bull' : s.movePct < 0 ? 'text-bear' : 'text-text-muted'}`}>{s.movePct == null ? '—' : `${s.movePct > 0 ? '+' : ''}${s.movePct}%`}</td>
                <td className={`py-2 px-3 text-xs font-semibold ${STATUS_TONE[s.status]}`}>{STATUS_LABEL[s.status]}</td>
                <td className="py-2 px-3 text-[11px] text-text-muted">{new Date(s.createdAt).toLocaleString()}<div>{s.createdByName || ''}</div></td>
                <td className="py-2 px-3 text-right whitespace-nowrap">
                  {s.status === 'ACTIVE' && (
                    <>
                      <button className="text-xs text-primary-400 hover:underline mr-2" onClick={() => setForm(s)}>Edit</button>
                      <button className="text-xs text-text-secondary hover:underline mr-2" onClick={() => closeAs(s, 'CLOSED')}>Close</button>
                      <button className="text-xs text-warn hover:underline mr-2" onClick={() => closeAs(s, 'CANCELLED')}>Withdraw</button>
                    </>
                  )}
                  <button className="text-xs text-bear hover:underline" onClick={() => remove(s)}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
