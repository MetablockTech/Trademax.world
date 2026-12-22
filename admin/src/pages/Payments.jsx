import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';
import PageHero from '../components/PageHero';
import { useAuthStore } from '../store/auth';
import { DEFAULT_WITHDRAWAL_FIELDS, railEnabled } from '../utils/withdrawalRails';

/**
 * Payments — everything that governs money moving in or out, on one page.
 *
 * These were cards in the general Settings page. They belong together: a
 * rail's deposit side, its withdrawal side, its fees and the exchange rates are
 * almost always changed together.
 *
 * Deposit and Withdrawal are two views of ONE record (`deposit.paymentDetails`,
 * each broker's own). It is held here, above the tabs, so an unsaved edit on
 * one tab survives a look at the other, and a save from either sends the whole
 * record — neither tab can drop what the other owns. The server keeps the
 * stored value of any key a body leaves out, as a second guard.
 *
 * Fees and settlement currencies are not in that record: they are the
 * Payment Methods card's (PaymentMethod model), on the Currency exchange tab.
 */
const TABS = [
  { key: 'deposit',    label: 'Deposit details',    hint: 'Where clients send money' },
  { key: 'withdrawal', label: 'Withdrawal details', hint: 'Which rails pay out, and what they ask for' },
  { key: 'currency',   label: 'Currency exchange',  hint: 'Rates, and each method’s fees' },
];

export default function Payments() {
  const [tab, setTab] = useState('deposit');
  const [d, setD] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/admin/system/deposit-details')
      .then((r) => setD(r.data.data || {}))
      .catch((e) => toast.error(errorMessage(e)));
  }, []);

  const edit = (fn) => { setD(fn); setDirty(true); };

  const save = async (what) => {
    setSaving(true);
    try {
      const r = await api.put('/admin/system/deposit-details', d);
      setD(r.data.data || {});
      setDirty(false);
      toast.success(`${what} saved`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const rails = { d, edit, save, saving, dirty };

  return (
    <div className="space-y-5">
      <PageHero
        eyebrow="Money"
        title="Payments"
        subtitle="Where clients pay in, which methods pay out and what they ask for, plus exchange rates and fees."
      />

      <div className="flex flex-wrap gap-1.5 border-b border-border-dark">
        {TABS.map((t) => {
          const active = tab === t.key;
          // The two record tabs share unsaved edits — mark both while any exist.
          const pending = dirty && t.key !== 'currency';
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`relative px-4 py-2.5 text-xs font-bold text-left transition-colors ${
                active ? 'text-primary-400' : 'text-text-muted hover:text-text-secondary'
              }`}
            >
              {t.label}{pending ? <span className="ml-1 text-amber-400" title="Unsaved changes">•</span> : null}
              <span className="block text-[10px] font-normal text-text-muted mt-0.5">{t.hint}</span>
              {active && <span className="absolute left-0 right-0 -bottom-px h-0.5 bg-primary-500 rounded-full" />}
            </button>
          );
        })}
      </div>

      {tab === 'deposit' && (
        <>
          <RailsCard mode="deposit" {...rails} />
          {/* The account online deposits are paid into — a broker's own Razorpay. */}
          <PaymentGatewayCard />
        </>
      )}
      {tab === 'withdrawal' && <RailsCard mode="withdrawal" {...rails} />}
      {tab === 'currency' && (
        <>
          <ExchangeRatesCard />
          <PaymentMethodsCard />
        </>
      )}
    </div>
  );
}

/** The fixed rails, in the order both tabs list them. */
const FIXED_RAILS = [
  { id: 'UPI',      icon: '📱', name: 'UPI' },
  { id: 'BANK',     icon: '🏦', name: 'Bank transfer' },
  { id: 'CRYPTO',   icon: '🪙', name: 'Crypto (USDT)' },
  { id: 'SKRILL',   icon: '💳', name: 'Skrill' },
  { id: 'NETELLER', icon: '💳', name: 'Neteller' },
  // A deposit gateway, configured in the Payment Gateway card — listed on the
  // withdrawal tab only, closed for payouts until opened there.
  { id: 'RAZORPAY', icon: '⚡', name: 'Razorpay', withdrawalOnly: true },
];

/**
 * What each built-in rail asks a user for today — its own form. Shown in the
 * editor so it opens on the truth rather than blank. Nothing is stored until
 * the admin edits it, so saving without touching it keeps the built-in form
 * (and its format checks) exactly as it is.
 */
const BUILT_IN_WITHDRAWAL_FIELDS = {
  UPI: [{ label: 'UPI ID', required: true, sensitive: true }],
  BANK: [
    { label: 'Account holder name', required: true },
    { label: 'Bank name', required: false },
    { label: 'Account number', required: true, sensitive: true },
    { label: 'IFSC', required: true },
  ],
  CRYPTO: [
    { label: 'Network', required: true },
    { label: 'Wallet address', required: true, sensitive: true },
  ],
};

const inputCls = 'w-full px-2 py-1.5 rounded bg-bg-dark border border-border-dark text-xs text-white focus:border-primary-500 focus:outline-none';

/**
 * "Details to collect from the user" — one editor for every rail.
 *
 * A row per field: its label, a disabled preview of the input the user will
 * see, and whether it is Required (the user cannot save the destination
 * without it — enforced by the server) and Sensitive (masked in every list;
 * shown in full only on the payout itself).
 *
 * A top-level component, not a helper inside the card, so its inputs keep
 * focus across keystrokes.
 */
function WithdrawalFieldsEditor({ railId, fields, onChange }) {
  const configured = Array.isArray(fields) && fields.some((f) => String(f?.label || '').trim());
  const builtIn = BUILT_IN_WITHDRAWAL_FIELDS[railId] || null;
  // Until the admin describes a rail, show what users are asked for today: a
  // built-in rail's own form, any other rail the one generic field the server
  // falls back to. The first edit turns it into the admin's list.
  const shown = Array.isArray(fields) && fields.length
    ? fields
    : (builtIn || DEFAULT_WITHDRAWAL_FIELDS.map((f) => ({ ...f })));
  const patch = (i, p) => onChange(shown.map((f, j) => (j === i ? { ...f, ...p } : f)));

  return (
    <div className="space-y-2">
      <div>
        <div className="text-[11px] font-bold text-text-secondary">Details to collect from the user</div>
        <p className="text-[10px] text-text-muted">
          The user fills these in under Withdrawal Methods; you verify the destination, and only a verified one can be paid.
        </p>
      </div>

      {shown.length > 0 && (
        <div className="grid grid-cols-[1fr_1fr_auto_auto_auto] gap-2 items-center">
          <span className="text-[10px] text-text-muted">Field label</span>
          <span className="text-[10px] text-text-muted">What the user sees</span>
          <span className="text-[10px] text-text-muted text-center">Required</span>
          <span className="text-[10px] text-text-muted text-center">Sensitive</span>
          <span />
          {shown.map((f, i) => (
            <FieldRow key={f.key || i} f={f} onPatch={(p) => patch(i, p)} onRemove={() => onChange(shown.filter((_, j) => j !== i))} />
          ))}
        </div>
      )}

      <div className="flex items-center gap-3 flex-wrap">
        <button type="button" onClick={() => onChange([...shown, { label: '', required: true, sensitive: false }])}
          className="text-[11px] font-semibold text-primary-400 hover:underline">+ Add field</button>
        {configured && (
          <button type="button" onClick={() => onChange([])}
            className="text-[11px] font-semibold text-text-muted hover:text-text-secondary hover:underline">
            {builtIn ? 'Reset to the built-in form' : 'Reset to the generic field'}
          </button>
        )}
      </div>

      {builtIn && !configured && (
        <p className="text-[10px] text-text-muted leading-snug">
          Using the built-in form — these are the fields it asks for today, with its own format checks. Edit any of them to
          use your own list instead.
        </p>
      )}
      {!builtIn && !configured && (
        <p className="text-[10px] text-text-muted leading-snug">
          Users are asked for one generic “Account / address” field until you add your own. Edit it, or add fields, to use
          your own list instead.
        </p>
      )}
      {builtIn && configured && (
        <p className="text-[10px] text-amber-400 leading-snug">
          Your list replaces the built-in form for new destinations. Its format checks (IFSC, UPI id, wallet address) no
          longer apply — only Required. Destinations users already saved are unaffected.
        </p>
      )}
    </div>
  );
}

function FieldRow({ f, onPatch, onRemove }) {
  const label = String(f.label || '');
  return (
    <>
      <input value={label} onChange={(e) => onPatch({ label: e.target.value })} maxLength={40}
        placeholder="e.g. PayPal email" className={inputCls} />
      {/* Preview only — on a payout this value comes from the user. */}
      <input value={label.trim() ? `Enter ${label.trim().toLowerCase()}` : ''} readOnly disabled tabIndex={-1}
        className={`${inputCls} opacity-60 cursor-not-allowed`} />
      <label className="flex justify-center cursor-pointer" title="The user cannot save the destination without this">
        <input type="checkbox" checked={f.required !== false} onChange={(e) => onPatch({ required: e.target.checked })} />
      </label>
      <label className="flex justify-center cursor-pointer" title="Masked everywhere except the payout itself — for account numbers and wallet addresses">
        <input type="checkbox" checked={!!f.sensitive} onChange={(e) => onPatch({ sensitive: e.target.checked })} />
      </label>
      <button type="button" onClick={onRemove} title="Remove field" className="text-bear text-sm px-1">×</button>
    </>
  );
}

/**
 * The rails, as one tab sees them.
 *
 *   deposit     where clients send money: payee details, QR, note
 *   withdrawal  which rails pay out, and the fields a payout destination needs
 *
 * Shown/Hidden is per tab (`enabled` vs `withdrawalEnabled`). A hidden rail
 * folds to its header row so it is obviously off; flip it to Shown to edit it.
 * Custom methods are one list: add, rename, re-icon or remove from either tab.
 */
function RailsCard({ mode, d, edit, save, saving, dirty }) {
  const isWithdrawal = mode === 'withdrawal';

  const set = (method, field, val) =>
    edit((prev) => ({ ...prev, [method]: { ...(prev?.[method] || {}), [field]: val } }));

  const flagKey = isWithdrawal ? 'withdrawalEnabled' : 'enabled';
  const isOn = (id, cfg) => (isWithdrawal ? railEnabled(cfg, 'withdrawal', id) : railEnabled(cfg, 'deposit', id));
  const togglePill = (on, onClick) => (
    <button type="button" onClick={onClick}
      className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded transition-colors ${on ? 'bg-emerald-500/20 text-emerald-400' : 'bg-bear/20 text-bear'}`}>
      {on ? 'Shown' : 'Hidden'}
    </button>
  );
  const railBox = (on) => `border rounded-lg p-3 ${on ? 'border-border-dark' : 'border-border-dark/60 opacity-60'}`;

  // Custom (admin-defined) methods — stored under d.custom.
  const customList = () => (Array.isArray(d?.custom) ? d.custom : []);
  const setCustomList = (list) => edit((prev) => ({ ...prev, custom: list }));
  // Added from one tab, it starts Shown there and Hidden on the other — a rail
  // added for payouts has no payee details to show depositors, and one added
  // for deposits has no fields to ask a withdrawing user.
  const addCustom = () => setCustomList([...customList(), {
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    label: '', emoji: '💳', enabled: !isWithdrawal, withdrawalEnabled: isWithdrawal, min: 10, note: '', qr: '',
    fields: [{ label: '', value: '', copy: true }], withdrawalFields: [],
  }]);
  const patchCustom = (idx, patch) => setCustomList(customList().map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  const removeCustom = (idx) => {
    const m = customList()[idx];
    if (m?.label && !window.confirm(`Remove ${m.label}? It goes from deposits AND withdrawals.`)) return;
    setCustomList(customList().filter((_, i) => i !== idx));
  };
  const addCustomField = (idx) => patchCustom(idx, { fields: [...(customList()[idx]?.fields || []), { label: '', value: '', copy: true }] });
  const patchCustomField = (idx, fi, patch) => patchCustom(idx, { fields: (customList()[idx]?.fields || []).map((f, j) => (j === fi ? { ...f, ...patch } : f)) });
  const removeCustomField = (idx, fi) => patchCustom(idx, { fields: (customList()[idx]?.fields || []).filter((_, j) => j !== fi) });
  const onCustomQr = (idx, file) => {
    if (!file) return;
    if (file.size > 500 * 1024) { toast.error('QR image must be under 500 KB'); return; }
    const reader = new FileReader();
    reader.onload = () => patchCustom(idx, { qr: reader.result });
    reader.readAsDataURL(file);
  };

  // Plain helper (NOT a component) so inputs keep focus across keystrokes.
  const field = (method, key, label, ph) => (
    <div>
      <label className="block text-[10px] text-text-muted mb-0.5">{label}</label>
      <input
        value={d?.[method]?.[key] || ''}
        onChange={(e) => set(method, key, e.target.value)}
        placeholder={ph}
        className={`${inputCls} font-mono`}
      />
    </div>
  );

  // Scan-to-pay QR upload (UPI / Crypto). Stored as a data URL.
  const onQr = (method, file) => {
    if (!file) return;
    if (file.size > 500 * 1024) { toast.error('QR image must be under 500 KB'); return; }
    const reader = new FileReader();
    reader.onload = () => set(method, 'qr', reader.result);
    reader.readAsDataURL(file);
  };
  const qrUpload = (method) => (
    <div className="sm:col-span-2">
      <label className="block text-[10px] text-text-muted mb-1">QR code (scan to pay)</label>
      <div className="flex items-center gap-3">
        {d?.[method]?.qr ? (
          <img src={d[method].qr} alt="QR" className="w-16 h-16 rounded border border-border-dark bg-white object-contain p-0.5" />
        ) : (
          <div className="w-16 h-16 rounded border border-dashed border-border-dark flex items-center justify-center text-[9px] text-text-muted">No QR</div>
        )}
        <div className="flex flex-col gap-1.5">
          <label className="px-2 py-1 rounded bg-bg-dark border border-border-dark text-[11px] text-text-secondary cursor-pointer hover:border-primary-500 w-fit transition-colors">
            <input type="file" accept="image/*" className="hidden" onChange={(e) => onQr(method, e.target.files?.[0])} />
            Upload QR
          </label>
          {d?.[method]?.qr && (
            <button type="button" onClick={() => set(method, 'qr', '')} className="text-[10px] text-bear hover:underline w-fit">Remove</button>
          )}
        </div>
      </div>
    </div>
  );

  // Where to SEND money — the deposit side of each fixed rail.
  const depositBody = (id) => {
    if (id === 'UPI') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {field('UPI', 'upiId', 'UPI ID', 'name@bank')}
          {field('UPI', 'payeeName', 'Payee name', 'TradeMaxPro')}
          <div className="sm:col-span-2">{field('UPI', 'note', 'Note (optional)', 'Add your user-id in the remarks')}</div>
          {qrUpload('UPI')}
        </div>
      );
    }
    if (id === 'BANK') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {field('BANK', 'accountName', 'Account name', 'TradeMaxPro Pvt Ltd')}
          {field('BANK', 'accountNumber', 'Account number', '0000 0000 0000')}
          {field('BANK', 'ifsc', 'IFSC', 'HDFC0000001')}
          {field('BANK', 'bankName', 'Bank name', 'HDFC Bank')}
          <div className="sm:col-span-2">{field('BANK', 'note', 'Note (optional)', '')}</div>
        </div>
      );
    }
    if (id === 'CRYPTO') {
      return (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {field('CRYPTO', 'address', 'Wallet address', 'T...')}
          {field('CRYPTO', 'network', 'Network', 'TRC20')}
          <div className="sm:col-span-2">{field('CRYPTO', 'note', 'Note (optional)', 'Send only USDT on this network')}</div>
          {qrUpload('CRYPTO')}
        </div>
      );
    }
    // SKRILL / NETELLER
    const name = id === 'SKRILL' ? 'Skrill' : 'Neteller';
    return (
      <div className="space-y-2">
        {field(id, 'email', `${name} email`, 'pay@tradepro.com')}
        {field(id, 'note', 'Note (optional)', '')}
      </div>
    );
  };

  if (!d) return <div className="card p-6 text-text-muted text-sm">Loading payment methods…</div>;

  const fixed = FIXED_RAILS.filter((r) => isWithdrawal || !r.withdrawalOnly);

  return (
    <div className="card p-6">
      <h2 className="text-base font-semibold text-white mb-1">
        {isWithdrawal ? 'Withdrawal payment details' : 'Deposit payment details'}
      </h2>
      <p className="text-xs text-text-muted mb-4 max-w-2xl">
        {isWithdrawal
          ? 'Which rails pay out, and what a user must give you to be paid on each. The money always goes to a destination the user saved and you verified — never to anything configured here. Fees and limits are on the Currency exchange tab.'
          : <>Where clients send money for a manual deposit. Filled fields appear in the client&apos;s “Add funds” modal under each method (blank fields are hidden). Display only — deposits still go through manual verification.</>}
      </p>

      <div className="space-y-4">
        {fixed.map((r) => {
          const cfg = d?.[r.id];
          const on = isOn(r.id, cfg);
          return (
            <fieldset key={r.id} className={railBox(on)}>
              <legend className="px-1 text-[11px] uppercase tracking-wider font-bold text-text-secondary">
                <span className="inline-flex items-center gap-2">{r.icon} {r.name} {togglePill(on, () => set(r.id, flagKey, !on))}</span>
              </legend>
              {on && (
                isWithdrawal ? (
                  <>
                    <WithdrawalFieldsEditor
                      railId={r.id}
                      fields={Array.isArray(cfg?.withdrawalFields) ? cfg.withdrawalFields : []}
                      onChange={(next) => set(r.id, 'withdrawalFields', next)}
                    />
                  </>
                ) : depositBody(r.id)
              )}
            </fieldset>
          );
        })}

        {/* Custom (admin-defined) payment methods — one list behind both tabs. */}
        <div className="border-t border-border-dark pt-4">
          <div className="flex items-start justify-between gap-3 mb-2">
            <div>
              <h3 className="text-sm font-bold text-white">Custom payment methods</h3>
              <p className="text-[11px] text-text-muted">
                {isWithdrawal
                  ? 'Your own rails — the same list the Deposit tab shows. Add, rename or remove from either tab; Shown/Hidden is set per tab.'
                  : 'Add your own (PayPal, Wise, etc.). The same list serves withdrawals — only Shown/Hidden is set separately on each tab.'}
              </p>
            </div>
            <button type="button" onClick={addCustom} className="shrink-0 text-xs font-bold px-2.5 py-1 rounded bg-primary-500/15 text-primary-400 hover:bg-primary-500/25 transition-colors">+ Add method</button>
          </div>

          {customList().length === 0 ? (
            <p className="text-[11px] text-text-muted italic">No custom methods yet.</p>
          ) : (
            <div className="space-y-3">
              {customList().map((m, idx) => {
                const on = isOn(m.id, m);
                return (
                  <fieldset key={m.id || idx} className={railBox(on)}>
                    <div className="flex items-center gap-2">
                      {/* Name and icon are shared by both tabs. */}
                      <input value={m.emoji || ''} onChange={(e) => patchCustom(idx, { emoji: e.target.value })} maxLength={2} placeholder="💳"
                        className="w-10 text-center px-1 py-1.5 rounded bg-bg-dark border border-border-dark text-sm text-white focus:border-primary-500 focus:outline-none" />
                      <input value={m.label || ''} onChange={(e) => patchCustom(idx, { label: e.target.value })} placeholder="Method name (e.g. PayPal)"
                        className="flex-1 px-2 py-1.5 rounded bg-bg-dark border border-border-dark text-xs font-semibold text-white focus:border-primary-500 focus:outline-none" />
                      {togglePill(on, () => patchCustom(idx, { [flagKey]: !on }))}
                      <button type="button" onClick={() => removeCustom(idx)} className="text-[10px] font-bold text-bear hover:underline shrink-0">Remove</button>
                    </div>

                    {on && isWithdrawal && (
                      <div className="mt-2">
                        <WithdrawalFieldsEditor
                          railId={m.id}
                          fields={Array.isArray(m.withdrawalFields) ? m.withdrawalFields : []}
                          onChange={(next) => patchCustom(idx, { withdrawalFields: next })}
                        />
                      </div>
                    )}

                    {on && !isWithdrawal && (
                      <>
                        {/* Fields (label + value pairs shown to the client) */}
                        <div className="space-y-1.5 mt-2">
                          {(m.fields || []).map((f, fi) => (
                            <div key={fi} className="flex items-center gap-1.5">
                              <input value={f.label || ''} onChange={(e) => patchCustomField(idx, fi, { label: e.target.value })} placeholder="Label (e.g. Email)"
                                className="w-1/3 px-2 py-1.5 rounded bg-bg-dark border border-border-dark text-xs text-white focus:border-primary-500 focus:outline-none" />
                              <input value={f.value || ''} onChange={(e) => patchCustomField(idx, fi, { value: e.target.value })} placeholder="Value"
                                className="flex-1 px-2 py-1.5 rounded bg-bg-dark border border-border-dark text-xs font-mono text-white focus:border-primary-500 focus:outline-none" />
                              <label className="flex items-center gap-1 text-[9px] text-text-muted shrink-0 cursor-pointer" title="Show a Copy button to the client">
                                <input type="checkbox" checked={f.copy !== false} onChange={(e) => patchCustomField(idx, fi, { copy: e.target.checked })} />
                                copy
                              </label>
                              <button type="button" onClick={() => removeCustomField(idx, fi)} className="text-bear text-sm px-1 shrink-0" title="Remove field">×</button>
                            </div>
                          ))}
                          <button type="button" onClick={() => addCustomField(idx)} className="text-[11px] font-semibold text-primary-400 hover:underline">+ Add field</button>
                        </div>

                        {/* Note + QR */}
                        <input value={m.note || ''} onChange={(e) => patchCustom(idx, { note: e.target.value })} placeholder="Note (optional) — e.g. Add your user-id in remarks"
                          className="mt-2 w-full px-2 py-1.5 rounded bg-bg-dark border border-border-dark text-xs text-white focus:border-primary-500 focus:outline-none" />
                        <div className="mt-2 flex items-center gap-3">
                          {m.qr ? (
                            <img src={m.qr} alt="QR" className="w-14 h-14 rounded border border-border-dark bg-white object-contain p-0.5" />
                          ) : (
                            <div className="w-14 h-14 rounded border border-dashed border-border-dark flex items-center justify-center text-[9px] text-text-muted">No QR</div>
                          )}
                          <div className="flex flex-col gap-1.5">
                            <label className="px-2 py-1 rounded bg-bg-dark border border-border-dark text-[11px] text-text-secondary cursor-pointer hover:border-primary-500 w-fit transition-colors">
                              <input type="file" accept="image/*" className="hidden" onChange={(e) => onCustomQr(idx, e.target.files?.[0])} />
                              Upload QR
                            </label>
                            {m.qr && <button type="button" onClick={() => patchCustom(idx, { qr: '' })} className="text-[10px] text-bear hover:underline w-fit">Remove</button>}
                          </div>
                        </div>
                      </>
                    )}
                  </fieldset>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-3">
        {dirty && <span className="text-[11px] text-amber-400">Unsaved changes (both tabs save together)</span>}
        <button
          type="button"
          onClick={() => save(isWithdrawal ? 'Withdrawal details' : 'Deposit details')}
          disabled={saving}
          className="px-4 py-1.5 rounded text-xs font-bold bg-primary-500 text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary-600 transition-colors"
        >
          {saving ? 'Saving…' : (isWithdrawal ? 'Save withdrawal details' : 'Save deposit details')}
        </button>
      </div>
    </div>
  );
}

/**
 * Exchange rates — one row per currency against the USD base.
 *
 * Deposit and withdrawal rates are separate fields because they are a
 * commercial decision, not a market reading: taking INR in at ₹90/$ and paying
 * it out at ₹88/$ is the spread the business runs on.
 *
 * In AUTO the stored numbers are ignored and the live provider is used; the
 * inputs are disabled so it is obvious they have no effect. In MANUAL the
 * stored numbers are used verbatim and the live rate is never consulted.
 */
function ExchangeRatesCard() {
  const [rows, setRows] = useState([]);
  const [draft, setDraft] = useState({ code: '', symbol: '' });
  const [busy, setBusy] = useState('');

  const load = () => api.get('/admin/fx/rates')
    .then(({ data }) => setRows(data.data || data || []))
    .catch(() => {});
  useEffect(() => { load(); }, []);

  const save = async (code, patch) => {
    setBusy(code);
    try {
      await api.put(`/admin/fx/rates/${code}`, patch);
      toast.success(`${code} saved`);
      load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(''); }
  };

  const add = async () => {
    const code = draft.code.trim().toUpperCase();
    if (!code) return toast.error('Enter a currency code');
    // Created in MANUAL with no rates yet would fail validation, so seed AUTO.
    await save(code, { mode: 'AUTO', enabled: true, symbol: draft.symbol.trim() });
    setDraft({ code: '', symbol: '' });
  };

  const inputCls = 'w-24 px-2 py-1 rounded bg-bg-card border border-border-dark text-xs text-right disabled:opacity-40';

  return (
    <div className="card p-6">
      <h2 className="text-base font-semibold text-white">Exchange Rates</h2>
      <p className="text-xs text-text-muted mt-1 mb-4">
        Units of the currency per <strong>1 USD</strong>. Accounts stay in USD — these convert deposits
        and withdrawals, and drive the user's display currency.
      </p>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-[10px] text-text-muted uppercase tracking-wider">
            <tr>
              <th className="text-left p-2">Currency</th>
              <th className="text-left p-2">Mode</th>
              <th className="text-right p-2">Deposit rate</th>
              <th className="text-right p-2">Withdrawal rate</th>
              <th className="text-center p-2">Enabled</th>
              <th className="text-right p-2"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <RateRow key={r.quoteCurrency} row={r} onSave={save} busy={busy === r.quoteCurrency} inputCls={inputCls} />
            ))}
            {!rows.length && (
              <tr><td colSpan={6} className="p-4 text-center text-text-muted text-xs">No currencies configured yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-end gap-2 mt-4 pt-4 border-t border-border-dark">
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Code</div>
          <input value={draft.code} onChange={(e) => setDraft((d) => ({ ...d, code: e.target.value }))}
            placeholder="INR" className="w-24 px-2 py-1 rounded bg-bg-card border border-border-dark text-xs uppercase" />
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Symbol</div>
          <input value={draft.symbol} onChange={(e) => setDraft((d) => ({ ...d, symbol: e.target.value }))}
            placeholder="₹" className="w-20 px-2 py-1 rounded bg-bg-card border border-border-dark text-xs" />
        </div>
        <button type="button" onClick={add} className="btn-ghost text-xs">Add currency</button>
      </div>
    </div>
  );
}

function RateRow({ row, onSave, busy, inputCls }) {
  const [mode, setMode] = useState(row.mode);
  const [dep, setDep] = useState(row.depositRate ?? '');
  const [wd, setWd] = useState(row.withdrawalRate ?? '');
  const isAuto = mode === 'AUTO';

  return (
    <tr className="table-row">
      <td className="p-2 font-medium">
        {row.quoteCurrency} <span className="text-text-muted">{row.symbol}</span>
      </td>
      <td className="p-2">
        <select value={mode} onChange={(e) => setMode(e.target.value)}
          className="px-2 py-1 rounded bg-bg-card border border-border-dark text-xs">
          <option value="AUTO">Auto (live)</option>
          <option value="MANUAL">Manual</option>
        </select>
      </td>
      <td className="p-2 text-right">
        <input type="number" step="any" value={dep} onChange={(e) => setDep(e.target.value)}
          disabled={isAuto} title={isAuto ? 'Ignored in Auto mode' : ''} className={inputCls} />
      </td>
      <td className="p-2 text-right">
        <input type="number" step="any" value={wd} onChange={(e) => setWd(e.target.value)}
          disabled={isAuto} title={isAuto ? 'Ignored in Auto mode' : ''} className={inputCls} />
      </td>
      <td className="p-2 text-center">
        <input type="checkbox" checked={row.enabled !== false}
          onChange={(e) => onSave(row.quoteCurrency, { enabled: e.target.checked })} />
      </td>
      <td className="p-2 text-right">
        <button type="button" disabled={busy}
          onClick={() => onSave(row.quoteCurrency, {
            mode,
            depositRate: isAuto ? null : Number(dep) || null,
            withdrawalRate: isAuto ? null : Number(wd) || null,
          })}
          className="btn-ghost text-xs">{busy ? '…' : 'Save'}</button>
      </td>
    </tr>
  );
}

/**
 * Where online (Razorpay) deposits are paid. On a broker's console: the
 * broker's OWN keys — its clients' money goes to its account. Secrets are
 * write-only: the server encrypts them and only ever returns a masked tail;
 * leaving a secret blank keeps the stored one. On the platform's console the
 * keys live in the server's environment and are only reported here.
 */
function PaymentGatewayCard() {
  const role = useAuthStore((st) => st.user?.role);
  const [g, setG] = useState(null);
  const [form, setForm] = useState({ provider: 'none', keyId: '', keySecret: '', webhookSecret: '' });
  const [busy, setBusy] = useState(false);
  const top = role === 'SUPER_ADMIN' || role === 'BROKER_ADMIN';

  const load = () => api.get('/admin/payment-gateway')
    .then(({ data }) => {
      const d = data.data || data;
      setG(d);
      setForm({ provider: d.provider === 'razorpay' ? 'razorpay' : 'none', keyId: d.razorpay?.keyId || '', keySecret: '', webhookSecret: '' });
    })
    .catch(() => setG(null));
  useEffect(() => { if (top) load(); }, [top]);
  if (!top || !g) return null;

  if (g.site === 'platform') {
    return (
      <div className="card p-6">
        <h2 className="text-base font-semibold text-white">Payment Gateway</h2>
        <p className="text-xs text-text-muted mt-1">
          The platform's online payments use the server's <code>RAZORPAY_*</code> settings.
          Provider: <span className="text-white font-semibold">{g.provider}</span>
          {g.keyId ? <> · key <span className="font-mono">{g.keyId}</span></> : null}.
          A broker's clients pay into that broker's own account — set on its console.
        </p>
      </div>
    );
  }

  const save = async () => {
    setBusy(true);
    try {
      await api.put('/admin/payment-gateway', {
        provider: form.provider,
        razorpay: { keyId: form.keyId, keySecret: form.keySecret, webhookSecret: form.webhookSecret },
      });
      toast.success('Payment gateway saved');
      load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const input = 'w-full px-2 py-1.5 rounded bg-bg-card border border-border-dark text-xs';
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="card p-6">
      <h2 className="text-base font-semibold text-white">Payment Gateway</h2>
      <p className="text-xs text-text-muted mt-1 mb-4">
        Your clients' online deposits are paid into <strong>your</strong> Razorpay account. Secrets are stored
        encrypted and never shown again — leave a secret blank to keep the saved one.
      </p>
      {!g.encryptionReady && (
        <div className="mb-3 text-xs text-bear bg-bear/10 border border-bear/30 rounded p-3">
          This server has no encryption key yet, so keys cannot be stored. Ask the platform to set one.
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Online payments</div>
          <select value={form.provider} onChange={set('provider')} className={input}>
            <option value="none">Off — manual deposits only</option>
            <option value="razorpay">Razorpay</option>
          </select>
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Key id</div>
          <input value={form.keyId} onChange={set('keyId')} placeholder="rzp_live_…" className={`${input} font-mono`} />
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">
            Key secret {g.razorpay?.keySecretSet && <span className="normal-case font-mono">(saved {g.razorpay.keySecretMasked})</span>}
          </div>
          <input type="password" autoComplete="new-password" value={form.keySecret} onChange={set('keySecret')} className={input} />
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">
            Webhook secret {g.razorpay?.webhookSecretSet && <span className="normal-case font-mono">(saved {g.razorpay.webhookSecretMasked})</span>}
          </div>
          <input type="password" autoComplete="new-password" value={form.webhookSecret} onChange={set('webhookSecret')} className={input} />
        </div>
      </div>
      {g.webhookUrl && (
        <p className="text-[11px] text-text-muted mt-3">
          In your Razorpay dashboard, point the <em>payment.captured</em> webhook at{' '}
          <span className="font-mono text-text-secondary break-all">{g.webhookUrl}</span>
        </p>
      )}
      <div className="flex justify-end mt-3">
        <button type="button" disabled={busy || !g.encryptionReady} className="btn-primary text-xs" onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

/**
 * Payment methods — which currencies each funding rail settles, and what the
 * platform charges on it.
 *
 * Currencies belong to the rail rather than the platform: a UPI rail settles
 * INR and nothing else, and offering a currency the rail cannot pay out in
 * produces a stuck withdrawal. An empty list means unusable, not "all".
 */
function PaymentMethodsCard() {
  const [rows, setRows] = useState([]);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => api.get('/admin/fx/payment-methods')
    .then(({ data }) => setRows(data.data || data || []))
    .catch(() => {});
  useEffect(() => { load(); }, []);

  const save = async (c, patch) => {
    setBusy(c);
    try {
      await api.put(`/admin/fx/payment-methods/${c}`, patch);
      toast.success(`${c} saved`);
      load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(''); }
  };

  return (
    <div className="card p-6">
      <h2 className="text-base font-semibold text-white">Payment Methods</h2>
      <p className="text-xs text-text-muted mt-1 mb-4">
        Fees are <strong>percent + fixed</strong>, both applied, and charged in USD. A user only ever
        sees currencies their chosen method can actually settle.
      </p>

      <div className="space-y-3">
        {rows.map((m) => <MethodRow key={m.code} m={m} onSave={save} busy={busy === m.code} />)}
        {!rows.length && <p className="text-xs text-text-muted">No payment methods configured yet.</p>}
      </div>

      <div className="flex items-end gap-2 mt-4 pt-4 border-t border-border-dark">
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">New method code</div>
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="BANK"
            className="w-32 px-2 py-1 rounded bg-bg-card border border-border-dark text-xs uppercase" />
        </div>
        <button type="button" className="btn-ghost text-xs"
          onClick={() => { if (code.trim()) { save(code.trim().toUpperCase(), { enabled: true }); setCode(''); } }}>
          Add method
        </button>
      </div>
    </div>
  );
}

function MethodRow({ m, onSave, busy }) {
  const [currencies, setCurrencies] = useState((m.supportedCurrencies || []).join(', '));
  const [dp, setDp] = useState(m.depositFee?.percent ?? 0);
  const [df, setDf] = useState(m.depositFee?.fixed ?? 0);
  const [wp, setWp] = useState(m.withdrawalFee?.percent ?? 0);
  const [wf, setWf] = useState(m.withdrawalFee?.fixed ?? 0);
  const num = 'w-16 px-2 py-1 rounded bg-bg-card border border-border-dark text-xs text-right';

  return (
    <div className="rounded-lg border border-border-dark p-3">
      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="text-sm font-semibold text-white">
          {m.name || m.code} <span className="text-[10px] text-text-muted font-mono">{m.code}</span>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] text-text-muted">
          <input type="checkbox" checked={m.enabled !== false}
            onChange={(e) => onSave(m.code, { enabled: e.target.checked })} />
          Enabled
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2">
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Supported currencies (comma separated)</div>
          <input value={currencies} onChange={(e) => setCurrencies(e.target.value)} placeholder="USD, INR"
            className="w-full px-2 py-1 rounded bg-bg-card border border-border-dark text-xs uppercase" />
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Deposit fee (% + $)</div>
          <div className="flex items-center gap-1">
            <input type="number" step="any" value={dp} onChange={(e) => setDp(e.target.value)} className={num} />
            <span className="text-[11px] text-text-muted">%</span>
            <input type="number" step="any" value={df} onChange={(e) => setDf(e.target.value)} className={num} />
            <span className="text-[11px] text-text-muted">$</span>
          </div>
        </div>
        <div>
          <div className="text-[10px] text-text-muted uppercase tracking-wider mb-1">Withdrawal fee (% + $)</div>
          <div className="flex items-center gap-1">
            <input type="number" step="any" value={wp} onChange={(e) => setWp(e.target.value)} className={num} />
            <span className="text-[11px] text-text-muted">%</span>
            <input type="number" step="any" value={wf} onChange={(e) => setWf(e.target.value)} className={num} />
            <span className="text-[11px] text-text-muted">$</span>
          </div>
        </div>
      </div>

      <div className="flex justify-end mt-2">
        <button type="button" disabled={busy} className="btn-ghost text-xs"
          onClick={() => onSave(m.code, {
            supportedCurrencies: currencies.split(',').map((s) => s.trim()).filter(Boolean),
            depositFee: { percent: Number(dp) || 0, fixed: Number(df) || 0 },
            withdrawalFee: { percent: Number(wp) || 0, fixed: Number(wf) || 0 },
          })}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}
