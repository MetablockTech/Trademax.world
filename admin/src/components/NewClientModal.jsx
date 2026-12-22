import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import { useSiteStore } from '../store/site';

// The desk opens a client's account MT5-manager style: name, password (or a
// generated one), leverage and an opening amount. The server returns the
// credentials ONCE; this modal turns them into the welcome message the broker
// sends — Broker (Server), Login ID, Password, Name, Amount, the app download
// link and the trading guidelines — ready to copy or share on WhatsApp.
//
// mode 'create' → POST /hierarchy/clients
// mode 'reset'  → POST /hierarchy/clients/:id/reset-password (client prop)

export function welcomeMessage({ brand, loginId, accountNumber, password, name, amount, currency, downloadUrl }) {
  const money = amount != null && amount !== '' ? `${Number(amount).toLocaleString()} ${currency || ''}`.trim() : '—';
  return [
    `🚀 Welcome to ${brand}`,
    '',
    `Thank you for choosing ${brand}. Please review the account details and trading guidelines carefully before you begin trading.`,
    '',
    '🔑 ACCOUNT DETAILS',
    `🏢 Broker (Server) : ${brand}`,
    `👤 Login ID : ${loginId}${accountNumber ? `  (Account ${accountNumber})` : ''}`,
    `🔒 Password : ${password}`,
    `📝 Name : ${name || '—'}`,
    `💰 Amount : ${money}`,
    '',
    '📲 Step 1 – Download the Trading App',
    downloadUrl ? `👉 ${downloadUrl}` : '👉 (ask your manager for the app link)',
    '',
    '📈 Trading Information',
    '✅ Market Orders · Pending Orders · Stop Loss Orders',
    '💹 Keep sufficient Free Margin before placing a new trade.',
    '💰 Not enough money? Contact your Manager to add funds.',
    '🔒 Close Only: you can only square off existing positions in that symbol.',
    '⏳ Pending orders: Trade → Orders. 📜 Completed trades: History.',
    '⚡ Keep only 15–20 symbols in Quotes for the best performance.',
    '',
    '🔐 Change your password after first login. Never share your Login ID or Password.',
    `📋 Terms & Conditions apply — see Legal & info in the app.`,
    '',
    `🙏 Thank you for trading with ${brand}.`,
  ].join('\n');
}

export default function NewClientModal({ onClose, onDone, mode = 'create', client = null }) {
  const brand = useSiteStore((s) => s.config?.name) || 'Our Server';
  const [f, setF] = useState({ firstName: '', lastName: '', email: '', phone: '', password: '', leverage: '100', amount: '' });
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [downloadUrl, setDownloadUrl] = useState('');
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  useEffect(() => {
    api.get('/cms/app-download').then(({ data }) => setDownloadUrl(data?.data?.url || '')).catch(() => {});
  }, []);

  const submit = async () => {
    setSaving(true);
    try {
      const { data } = mode === 'reset'
        ? await api.post(`/hierarchy/clients/${client._id}/reset-password`, { password: f.password || undefined })
        : await api.post('/hierarchy/clients', { ...f, amount: f.amount || 0 });
      setResult(data.data);
      toast.success(mode === 'reset' ? 'Password reset' : 'Client created');
      onDone && onDone();
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  };

  const msg = result ? welcomeMessage({
    brand, loginId: result.loginId, accountNumber: result.accountNumber, password: result.password,
    name: result.name, amount: mode === 'reset' ? null : result.amount, currency: result.currency, downloadUrl,
  }) : '';

  const copy = async () => {
    try { await navigator.clipboard.writeText(msg); toast.success('Welcome message copied'); }
    catch (_) { toast.error('Copy failed — select the text and copy it'); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="card w-full max-w-lg max-h-[92vh] overflow-y-auto p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-text-primary">
            {mode === 'reset' ? `Reset password · ${client?.firstName || client?.email || ''}` : 'New client'}
          </h3>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary text-lg leading-none">×</button>
        </div>

        {!result ? (
          <>
            {mode === 'create' && (
              <div className="grid grid-cols-2 gap-3">
                <div><label className="label">First name *</label><input className="input" value={f.firstName} onChange={(e) => set('firstName', e.target.value)} /></div>
                <div><label className="label">Last name</label><input className="input" value={f.lastName} onChange={(e) => set('lastName', e.target.value)} /></div>
                <div><label className="label">Email (optional)</label><input className="input" value={f.email} onChange={(e) => set('email', e.target.value)} placeholder="Login ID works without it" /></div>
                <div><label className="label">Phone</label><input className="input" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></div>
                <div><label className="label">Leverage (1:x)</label><input className="input" inputMode="numeric" value={f.leverage} onChange={(e) => set('leverage', e.target.value.replace(/\D/g, ''))} /></div>
                <div><label className="label">Opening amount (USD)</label><input className="input" inputMode="decimal" value={f.amount} onChange={(e) => set('amount', e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" /></div>
              </div>
            )}
            <div>
              <label className="label">Password</label>
              <input className="input" value={f.password} onChange={(e) => set('password', e.target.value)} placeholder="Leave blank to generate one" />
              <div className="text-xs text-text-muted mt-1">Shown once after saving — copy it into the welcome message. It is never stored in plain text. The client must set their own password at first sign-in.</div>
            </div>
            <div className="flex justify-end gap-2">
              <button className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
              <button className="btn-primary text-sm disabled:opacity-50" disabled={saving || (mode === 'create' && !f.firstName.trim())} onClick={submit}>
                {saving ? 'Saving…' : mode === 'reset' ? 'Reset password' : 'Create client'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">Login ID</div><div className="font-mono font-bold text-text-primary">{result.loginId}</div></div>
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">Password</div><div className="font-mono font-bold text-text-primary">{result.password}</div></div>
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">Account</div><div className="font-mono">{result.accountNumber || '—'}</div></div>
              <div className="rounded-md bg-bg-hover p-2"><div className="text-[10px] uppercase text-text-muted">Server</div><div>{brand}</div></div>
            </div>
            <div>
              <label className="label">Welcome message</label>
              <textarea className="input font-mono text-xs min-h-[260px]" readOnly value={msg} />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <a className="btn-ghost text-sm" target="_blank" rel="noreferrer" href={`https://wa.me/?text=${encodeURIComponent(msg)}`}>Share on WhatsApp</a>
              <button className="btn-primary text-sm" onClick={copy}>Copy message</button>
              <button className="btn-secondary text-sm" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
