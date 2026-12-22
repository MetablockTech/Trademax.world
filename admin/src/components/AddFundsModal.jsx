import { useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

// "Not enough money? Contact your Manager to add funds." — the manager (or an
// admin, from My Users) credits one of their own clients' live trading
// account. POST /hierarchy/clients/:id/add-funds → the wallet ledger records
// it as an ADJUSTMENT and the audit log as CLIENT_FUNDS_ADDED. The server
// refuses clients outside the caller's book and amounts over their
// per-credit limit.
export default function AddFundsModal({ client, onClose, onDone }) {
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  const name = [client?.firstName, client?.lastName].filter(Boolean).join(' ') || client?.email || '';
  const valid = Number(amount) > 0;

  const submit = async () => {
    if (!valid || saving) return;
    setSaving(true);
    try {
      const { data } = await api.post(`/hierarchy/clients/${client._id}/add-funds`, {
        amount: Number(amount),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setResult(data.data);
      toast.success('Funds added');
      onDone && onDone(data.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-md p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-text-primary">Add funds · {name}</h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary text-lg leading-none">×</button>
        </div>

        {!result ? (
          <>
            <div className="text-xs text-text-muted">
              Login ID <span className="font-mono text-text-secondary">{client?.userUid || '—'}</span>. The amount is credited to the
              client&apos;s live trading account and shows in their transaction history.
            </div>
            <div>
              <label className="label">Amount (account currency)</label>
              <input className="input" inputMode="decimal" autoFocus value={amount}
                onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder="0.00" />
            </div>
            <div>
              <label className="label">Note (optional)</label>
              <input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. cash received at the desk" />
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
              <button className="btn-primary text-sm disabled:opacity-50" disabled={!valid || saving} onClick={submit}>
                {saving ? 'Adding…' : 'Add funds'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">Added</div><div className="font-mono font-bold text-bull">{Number(result.amount).toLocaleString()} {result.currency}</div></div>
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">New balance</div><div className="font-mono font-bold text-text-primary">{result.balance != null ? `${Number(result.balance).toLocaleString()} ${result.currency}` : '—'}</div></div>
              <div className="rounded-md bg-bg-hover p-2 col-span-2"><div className="text-[10px] uppercase text-text-muted">Account</div><div className="font-mono">{result.accountNumber || '—'}</div></div>
            </div>
            <div className="flex justify-end">
              <button className="btn-primary text-sm" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
