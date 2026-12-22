import { useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import { useConfirm } from './ConfirmProvider';

/**
 * Orders Management → "+ New Trade": the dealing desk places a trade for a
 * client who phoned it in.
 *
 *   Client   name / email / phone / user id  → pick
 *   Account  the client's trading accounts
 *   Symbol   instrument search (NIFTY 24000 CE, CRUDEOIL, XAUUSD…)
 *   Buy / Sell · Lots · Market / Limit (+ price) · SL / Target
 *   Desk note (required) — who asked and when
 *
 * The order is placed AS the client (backend services/deskTrade), so every
 * rule a client order meets applies: market hours, lot size, margin, caps.
 * The client gets a notification; the order shows "Placed by: Desk".
 */
const isDeriv = (i) => i && (i.segment === 'FUT' || i.segment === 'OPT');
const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export default function DeskTradeModal({ onClose, onPlaced }) {
  const confirm = useConfirm();
  const idemKey = useRef(newKey());

  const [clientQ, setClientQ] = useState('');
  const [clients, setClients] = useState([]);
  const [client, setClient] = useState(null);
  const [accounts, setAccounts] = useState([]);
  const [accountId, setAccountId] = useState('');

  const [symQ, setSymQ] = useState('');
  const [symbols, setSymbols] = useState([]);
  const [inst, setInst] = useState(null);

  const [side, setSide] = useState('BUY');
  const [lots, setLots] = useState('1');
  const [mode, setMode] = useState('MARKET');
  const [price, setPrice] = useState('');
  const [sl, setSl] = useState('');
  const [tp, setTp] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const dClientQ = useDebounced(clientQ);
  const dSymQ = useDebounced(symQ);

  // Esc closes.
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Client search.
  useEffect(() => {
    if (client || dClientQ.trim().length < 2) { setClients([]); return undefined; }
    let alive = true;
    api.get('/order-management/desk/clients', { params: { q: dClientQ.trim() } })
      .then(({ data }) => { if (alive) setClients(data?.data || []); })
      .catch(() => { if (alive) setClients([]); });
    return () => { alive = false; };
  }, [dClientQ, client]);

  // The chosen client's accounts.
  useEffect(() => {
    if (!client) { setAccounts([]); setAccountId(''); return undefined; }
    let alive = true;
    api.get(`/order-management/desk/clients/${client._id}/accounts`)
      .then(({ data }) => {
        if (!alive) return;
        const list = data?.data || [];
        setAccounts(list);
        setAccountId(list.length === 1 ? list[0]._id : '');
      })
      .catch((e) => { if (alive) { setAccounts([]); toast.error(errorMessage(e)); } });
    return () => { alive = false; };
  }, [client]);

  // Instrument search — "NIFTY 24000 CE" also tried as "NIFTY24000CE".
  useEffect(() => {
    const q = dSymQ.trim();
    if (inst || q.length < 2) { setSymbols([]); return undefined; }
    let alive = true;
    (async () => {
      try {
        let { data } = await api.get('/instruments/search', { params: { q, limit: 20 } });
        let list = data?.data || [];
        if (!list.length && /\s/.test(q)) {
          ({ data } = await api.get('/instruments/search', { params: { q: q.replace(/\s+/g, ''), limit: 20 } }));
          list = data?.data || [];
        }
        if (alive) setSymbols(list);
      } catch (_) { if (alive) setSymbols([]); }
    })();
    return () => { alive = false; };
  }, [dSymQ, inst]);

  const lotSize = isDeriv(inst) ? Number(inst.lotSize) || 1 : 1;
  const quantity = useMemo(() => {
    const n = Number(lots);
    if (!Number.isFinite(n) || n <= 0) return '';
    return isDeriv(inst) ? String(Math.round(n * lotSize)) : String(lots).trim();
  }, [lots, inst, lotSize]);
  const account = accounts.find((a) => a._id === accountId) || null;

  const problem = !client ? 'Choose the client.'
    : !accountId ? 'Choose the trading account.'
      : !inst ? 'Choose the instrument.'
        : !quantity ? 'Enter the lots.'
          : isDeriv(inst) && !Number.isInteger(Number(lots)) ? 'Futures and options trade in whole lots.'
            : mode === 'LIMIT' && !(Number(price) > 0) ? 'Enter the limit price.'
              : note.trim().length < 3 ? 'Write a desk note — who asked and when.'
                : '';

  const submit = async () => {
    if (problem) { setError(problem); return; }
    setError('');
    const what = `${side} ${lots} ${isDeriv(inst) ? `lot${Number(lots) === 1 ? '' : 's'} (${quantity})` : ''} ${inst.symbol}`.replace(/\s+/g, ' ');
    const at = mode === 'LIMIT' ? `LIMIT @ ${price}` : 'Market';
    const ok = await confirm({
      title: `Place ${side === 'BUY' ? 'Buy' : 'Sell'} for ${client.name}`,
      message: `${what} · ${at} on account ${account?.accountNumber || ''}${sl ? ` · SL ${sl}` : ''}${tp ? ` · Target ${tp}` : ''}.\nDesk note: "${note.trim()}"`,
      confirmText: side === 'BUY' ? 'Place Buy' : 'Place Sell',
      danger: side === 'SELL',
    });
    if (!ok) return;
    setSaving(true);
    try {
      const { data } = await api.post('/order-management/desk/trade', {
        userId: client._id,
        accountId,
        symbol: inst.symbol,
        side,
        quantity,
        orderMode: mode,
        price: mode === 'LIMIT' ? price : undefined,
        stopLoss: sl || undefined,
        takeProfit: tp || undefined,
        deskNote: note.trim(),
        idempotencyKey: idemKey.current,
      });
      const order = data?.data?.order;
      toast.success(`Order ${order?.status || 'placed'} — ${order?.side || side} ${order?.quantity || quantity} ${order?.symbol || inst.symbol} for ${client.name}`);
      onPlaced?.(order);
    } catch (e) {
      setError(errorMessage(e));
      // A refused order can be fixed and sent again as a new one.
      idemKey.current = newKey();
    } finally {
      setSaving(false);
    }
  };

  const sideBtn = (s) => `flex-1 py-2 rounded-lg text-sm font-bold border transition-colors ${side === s
    ? (s === 'BUY' ? 'bg-bull/20 border-bull text-bull' : 'bg-bear/20 border-bear text-bear')
    : 'border-border-dark text-text-muted hover:text-text-secondary'}`;
  const modeBtn = (m) => `flex-1 py-1.5 rounded-md text-xs font-semibold ${mode === m ? 'bg-primary-500/20 text-primary-400' : 'text-text-muted hover:text-text-secondary'}`;

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onMouseDown={onClose}>
      <div className="bg-bg-card border border-border-dark rounded-xl w-full max-w-lg max-h-[92vh] flex flex-col" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="New trade">
        <div className="p-4 border-b border-border-dark flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white">New Trade</h2>
            <p className="text-[11px] text-text-muted">Placed for the client, as the client. Every order rule applies.</p>
          </div>
          <button onClick={onClose} className="text-text-muted hover:text-white text-xl" aria-label="Close">✕</button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          {/* Client */}
          <div className="relative">
            <label className="label">Client</label>
            {client ? (
              <div className="input flex items-center justify-between gap-2">
                <span className="truncate"><b className="text-white">{client.name}</b> <span className="text-text-muted text-xs">{client.email}{client.phone ? ` · ${client.phone}` : ''}</span></span>
                <button type="button" onClick={() => { setClient(null); setClientQ(''); }} className="text-xs text-primary-400 hover:underline">Change</button>
              </div>
            ) : (
              <input className="input" autoFocus value={clientQ} onChange={(e) => setClientQ(e.target.value)} placeholder="Name, email, phone or user ID" />
            )}
            {!client && clients.length > 0 && (
              <div className="absolute left-0 right-0 z-10 mt-1 max-h-56 overflow-y-auto bg-bg-card border border-border-dark rounded-lg shadow-xl">
                {clients.map((c) => (
                  <button key={c._id} type="button" onClick={() => { setClient(c); setClients([]); }}
                    className="w-full text-left px-3 py-2 hover:bg-bg-hover border-b border-border-dark/50 last:border-0">
                    <div className="text-sm text-white">{c.name || '—'} {!c.isActive && <span className="text-[10px] text-bear ml-1">inactive</span>}</div>
                    <div className="text-[11px] text-text-muted">{c.email}{c.phone ? ` · ${c.phone}` : ''}{c.userUid ? ` · ${c.userUid}` : ''}</div>
                  </button>
                ))}
              </div>
            )}
            {!client && clientQ.trim().length >= 2 && clients.length === 0 && dClientQ === clientQ && (
              <p className="mt-1 text-[11px] text-text-muted">No client matches.</p>
            )}
          </div>

          {/* Account */}
          {client && (
            <div>
              <label className="label">Trading account</label>
              <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">{accounts.length ? 'Choose…' : 'No live accounts'}</option>
                {accounts.map((a) => (
                  <option key={a._id} value={a._id} disabled={!a.isTradingEnabled || a.status !== 'ACTIVE'}>
                    {a.accountNumber} · {a.accountType} · {a.baseCurrency}{a.nickname ? ` · ${a.nickname}` : ''}{!a.isTradingEnabled || a.status !== 'ACTIVE' ? ` (${a.status !== 'ACTIVE' ? a.status : 'trading off'})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Instrument */}
          <div className="relative">
            <label className="label">Instrument</label>
            {inst ? (
              <div className="input flex items-center justify-between gap-2">
                <span className="truncate"><b className="text-white">{inst.symbol}</b> <span className="text-text-muted text-xs">{inst.name}{inst.lastPrice != null ? ` · ${inst.lastPrice}` : ''}{isDeriv(inst) ? ` · lot ${inst.lotSize}` : ''}</span></span>
                <button type="button" onClick={() => { setInst(null); setSymQ(''); }} className="text-xs text-primary-400 hover:underline">Change</button>
              </div>
            ) : (
              <input className="input" value={symQ} onChange={(e) => setSymQ(e.target.value)} placeholder="e.g. NIFTY 24000 CE, CRUDEOIL, XAUUSD" />
            )}
            {!inst && symbols.length > 0 && (
              <div className="absolute left-0 right-0 z-10 mt-1 max-h-56 overflow-y-auto bg-bg-card border border-border-dark rounded-lg shadow-xl">
                {symbols.map((i) => (
                  <button key={i._id || i.symbol} type="button" onClick={() => { setInst(i); setSymbols([]); }}
                    className="w-full text-left px-3 py-2 hover:bg-bg-hover border-b border-border-dark/50 last:border-0 flex items-center justify-between gap-2">
                    <span className="min-w-0">
                      <span className="text-sm text-white font-semibold">{i.symbol}</span>
                      <span className="block text-[11px] text-text-muted truncate">{i.name}{i.exchange ? ` · ${i.exchange}` : ''}{isDeriv(i) ? ` · lot ${i.lotSize}` : ''}</span>
                    </span>
                    {i.lastPrice != null && <span className="text-xs font-mono text-text-secondary">{i.lastPrice}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Side */}
          <div className="flex gap-2">
            <button type="button" className={sideBtn('BUY')} onClick={() => setSide('BUY')}>BUY</button>
            <button type="button" className={sideBtn('SELL')} onClick={() => setSide('SELL')}>SELL</button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Lots</label>
              <input className="input font-mono" type="number" min="0" step={isDeriv(inst) ? 1 : 'any'} value={lots} onChange={(e) => setLots(e.target.value)} />
              {isDeriv(inst) && quantity && <p className="mt-1 text-[11px] text-text-muted">= {quantity} units (1 lot = {lotSize})</p>}
            </div>
            <div>
              <label className="label">Order</label>
              <div className="flex gap-1 p-1 rounded-lg border border-border-dark">
                <button type="button" className={modeBtn('MARKET')} onClick={() => setMode('MARKET')}>Market</button>
                <button type="button" className={modeBtn('LIMIT')} onClick={() => setMode('LIMIT')}>Limit</button>
              </div>
            </div>
          </div>

          {mode === 'LIMIT' && (
            <div>
              <label className="label">Limit price</label>
              <input className="input font-mono" type="number" step="any" value={price} onChange={(e) => setPrice(e.target.value)} placeholder={inst?.lastPrice != null ? String(inst.lastPrice) : ''} />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Stop loss (optional)</label>
              <input className="input font-mono" type="number" step="any" value={sl} onChange={(e) => setSl(e.target.value)} />
            </div>
            <div>
              <label className="label">Target (optional)</label>
              <input className="input font-mono" type="number" step="any" value={tp} onChange={(e) => setTp(e.target.value)} />
            </div>
          </div>

          <div>
            <label className="label">Desk note (required)</label>
            <textarea className="input min-h-[64px]" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder='e.g. "Phone call 10:30, 1 lot buy"' />
            <p className="mt-1 text-[11px] text-text-muted">Kept with the order and in the audit log. The client does not see it.</p>
          </div>

          {error && <div className="rounded-lg border border-bear/30 bg-bear/10 px-3 py-2 text-sm text-bear">{error}</div>}
        </div>

        <div className="px-4 py-3 border-t border-border-dark flex justify-end gap-2">
          <button onClick={onClose} className="btn-secondary text-sm">Cancel</button>
          <button
            onClick={submit}
            disabled={saving}
            className={`text-sm font-bold px-5 py-2 rounded-lg text-white disabled:opacity-60 ${side === 'BUY' ? 'bg-bull hover:opacity-90' : 'bg-bear hover:opacity-90'}`}
          >
            {saving ? 'Placing…' : side === 'BUY' ? 'Buy' : 'Sell'}
          </button>
        </div>
      </div>
    </div>
  );
}
