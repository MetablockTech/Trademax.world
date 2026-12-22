import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../services/api';
import PageHero from '../components/PageHero';
import { useAuthStore } from '../store/auth';

/**
 * Admin Settings page — platform-wide knobs.
 *
 * Currently exposes:
 *   - Routing Mode (A_BOOK / B_BOOK)  → drives every order's execution path
 *   - Default LP Provider             → which adapter to use when A_BOOK
 *
 * The mode is a TOGGLE because it's a one-bit decision; the LP provider
 * is a dropdown because new providers are added at the adapter layer.
 * We also surface which providers are credentialed so admin can tell at
 * a glance whether a switch to A_BOOK will work without env changes.
 */
export default function Settings() {
  // A broker's owner sees its broker's own settings: its execution mode and
  // LP accounts, transfers, rates and where its clients pay.
  const isBroker = useAuthStore((st) => st.user?.role) === 'BROKER_ADMIN';
  const [data, setData] = useState(null);
  const [saving, setSaving] = useState(false);

  const refresh = async () => {
    try {
      const r = await api.get('/admin/system/settings');
      setData(r.data.data);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  useEffect(() => { refresh(); }, []);

  const save = async (patch) => {
    setSaving(true);
    try {
      const r = await api.put('/admin/system/settings', patch);
      setData((prev) => ({ ...prev, settings: r.data.data }));
      toast.success('Settings updated');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  if (!data) {
    return <div className="text-text-muted p-6">Loading settings…</div>;
  }

  const { settings, lpProviders } = data;
  const mode = settings.routingMode || 'B_BOOK';
  const isIM = mode === 'INTERNAL_MATCHING';
  const isB = mode === 'B_BOOK';
  const isHybrid = mode === 'HYBRID';
  const isA = mode === 'A_BOOK';
  const credentialedProviders = (lpProviders || []).filter((p) => p.credentialed).map((p) => p.provider);
  // LP is "wired" when either creds exist OR a provider is selected
  // (stub fills work in dev). Show warning only when A_BOOK / HYBRID
  // is active AND no provider is selected at all.
  const lpMissing = !settings.defaultLpProvider || settings.defaultLpProvider === 'NONE';
  const noCredsAtAll = credentialedProviders.length === 0;

  // Static class strings (Tailwind JIT can't see dynamically-built names).
  const TONE = {
    violet:  { active: 'border-violet-500 bg-violet-500/10',   badge: 'bg-violet-500/20 text-violet-400',   tag: 'text-violet-400' },
    emerald: { active: 'border-emerald-500 bg-emerald-500/10', badge: 'bg-emerald-500/20 text-emerald-400', tag: 'text-emerald-400' },
    blue:    { active: 'border-blue-500 bg-blue-500/10',       badge: 'bg-blue-500/20 text-blue-400',       tag: 'text-blue-400' },
    amber:   { active: 'border-amber-500 bg-amber-500/10',     badge: 'bg-amber-500/20 text-amber-400',     tag: 'text-amber-400' },
  };
  const MODES = [
    { key: 'INTERNAL_MATCHING', label: 'Internal Matching', icon: '👥', tone: 'violet',  desc: 'User ↔ user order-book match. Broker earns fees only.' },
    { key: 'B_BOOK',            label: 'B-Book',            icon: '🏠', tone: 'emerald', desc: 'User ↔ broker. Broker is the counterparty.' },
    { key: 'A_BOOK',            label: 'A-Book',            icon: '🌐', tone: 'blue',    desc: 'User ↔ LP. Orders forwarded; broker hedged.' },
    { key: 'HYBRID',            label: 'Hybrid',            icon: '⚖️', tone: 'amber',   desc: 'Risk engine routes each order automatically.' },
  ];
  const activeTone = MODES.find((m) => m.key === mode)?.tone || 'emerald';

  return (
    <div className="space-y-6 max-w-3xl">
      <PageHero
        eyebrow="Infrastructure"
        title="System Settings"
        subtitle={isBroker
          ? "Your broker's own settings — your book (execution mode, LP accounts) and peer transfers. Payment methods, rates and fees are under Payments."
          : 'Platform-wide execution config — affects every account.'}
      />

      {/* Execution mode and LP — the platform's, or on a broker's console the
          broker's own book (A-Book / Hybrid need its own LP account). */}
      {(
        <>
          {/* Execution mode card */}
          <div className="card p-6">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h2 className="text-base font-semibold text-white">Execution Mode</h2>
                <p className="text-xs text-text-muted mt-1 max-w-md">
                  {isIM && 'Orders match user ↔ user on the internal order book. Broker is not the counterparty — earns fees/spread only.'}
                  {isB && 'Orders execute against the broker. Broker is the counterparty and assumes market risk.'}
                  {isA && 'Every order is forwarded to the configured liquidity provider. Exposure transferred externally.'}
                  {isHybrid && 'Risk engine routes each order independently to internal matching, B-book, or A-book.'}
                </p>
              </div>
              <span className={`text-[10px] uppercase font-bold px-2.5 py-1 rounded ${TONE[activeTone].badge}`}>
                {mode.replace(/_/g, ' ')}
              </span>
            </div>
    
            {/* Four-mode selector. Switching to A-Book / Hybrid without an LP is
                rejected by the API until a provider is configured. */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {MODES.map((m) => {
                const active = mode === m.key;
                return (
                  <button
                    key={m.key}
                    disabled={saving}
                    onClick={() => active || save({ routingMode: m.key })}
                    className={`p-4 rounded-lg border-2 text-left transition-all ${
                      active ? TONE[m.tone].active : 'border-border-dark hover:border-border-accent bg-bg-dark'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-lg">{m.icon}</span>
                      <span className="font-semibold text-white text-sm">{m.label}</span>
                      {active && <span className={`text-[10px] ml-auto ${TONE[m.tone].tag}`}>ACTIVE</span>}
                    </div>
                    <div className="text-xs text-text-muted">{m.desc}</div>
                  </button>
                );
              })}
            </div>
    
            {/* LP credential warning — shown when current mode NEEDS an LP
                but none of the providers have credentials configured.
                Doesn't block — stub fills work for dev — but yells loud. */}
            {(isA || isHybrid) && noCredsAtAll && (
              <div className="mt-4 flex items-start gap-2 text-xs bg-bear/10 border border-bear/30 text-bear rounded p-3">
                <span className="text-base leading-none">⚠</span>
                <div>
                  <div className="font-semibold mb-0.5">No LP credentials configured</div>
                  <div className="text-bear/80">
                    {isBroker ? (
                      <>{mode} mode needs your own LP account — add one under Liquidity Provider Accounts below.</>
                    ) : (
                      <>
                        {mode} mode needs a working LP. None of OANDA, BINANCE or CUSTOM_LP have
                        API keys set in <code>.env</code> — orders will run in stub-fill mode
                        (synthetic prices, fine for dev only). Set <code>OANDA_API_KEY</code> /
                        <code>BINANCE_API_KEY</code> / <code>CUSTOM_LP_*</code> and restart backend
                        before going live.
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
    
          {/* Default LP provider — only meaningful in A_BOOK mode but shown
              always so admin can pre-configure before flipping the switch. */}
          <div className="card p-6">
            <h2 className="text-base font-semibold text-white mb-1">Default LP Provider</h2>
            <p className="text-xs text-text-muted mb-4">
              {isBroker ? (
                <>Used when Routing Mode is A-Book or Hybrid — your own account at that provider (Liquidity Provider Accounts below).</>
              ) : (
                <>
                  Used when Routing Mode is A-Book. Greyed-out options below have no API
                  credentials configured in <code className="text-text-secondary">.env</code> —
                  they will run in stub-fill mode (development only).
                </>
              )}
            </p>
    
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(isBroker ? ['OANDA', 'BINANCE'] : ['OANDA', 'BINANCE', 'CUSTOM_LP']).map((p) => {
                const active = settings.defaultLpProvider === p;
                const credentialed = credentialedProviders.includes(p);
                return (
                  <button
                    key={p}
                    disabled={saving}
                    onClick={() => save({ defaultLpProvider: p })}
                    className={`p-3 rounded-lg border-2 text-left transition-all ${
                      active
                        ? 'border-primary-500 bg-primary-500/10'
                        : 'border-border-dark hover:border-border-accent bg-bg-dark'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold text-white text-sm">{p.replace('_', ' ')}</span>
                      <span className={`w-2 h-2 rounded-full ${credentialed ? 'bg-bull' : 'bg-gray-500'}`} />
                    </div>
                    <div className="text-[10px] text-text-muted">
                      {credentialed ? 'Credentials configured' : (isBroker ? 'No account of yours yet' : 'No credentials — stub mode')}
                    </div>
                  </button>
                );
              })}
            </div>
    
            {lpMissing && (isA || isHybrid) && (
              <div className="mt-3 text-xs text-bear bg-bear/10 border border-bear/30 rounded p-3">
                ⚠ {mode} mode active but no LP provider selected — A-routed orders will reject.
                Pick a provider above.
              </div>
            )}
          </div>
        </>
      )}

      {/* A broker's own LP accounts — where its A-book flow is hedged. */}
      <LiquidityCard onSaved={refresh} />

      {/* Peer-to-peer wallet transfers — admin toggle + limits + fee. */}
      <UserTransfersSettingsCard settings={settings} save={save} saving={saving} />

      {/* Payment methods, the payment gateway, exchange rates and fees moved to
          their own page. */}
      <div className="card p-4 text-xs text-text-muted">
        Payment methods, withdrawal details, the payment gateway, exchange rates and fees are now under{' '}
        <Link to="/payments" className="text-primary-400 font-semibold hover:underline">Payments</Link>.
      </div>

      {/* Raw settings dump — useful for debugging. */}
      <details className="text-xs text-text-muted">
        <summary className="cursor-pointer hover:text-text-secondary">Raw settings</summary>
        <pre className="mt-2 bg-bg-dark p-3 rounded overflow-auto">{JSON.stringify(settings, null, 2)}</pre>
      </details>
    </div>
  );
}

/**
 * A broker's own LP accounts — where its A-Book / Hybrid flow is hedged,
 * never the platform's. Secrets are write-only (masked tail back); a blank
 * secret keeps the saved one. Base URLs must be the provider's own API host.
 * Not shown on the platform's console: its LP keys live in the server env.
 */
function LiquidityCard({ onSaved }) {
  const role = useAuthStore((st) => st.user?.role);
  const [lp, setLp] = useState(null);
  const [form, setForm] = useState({ oanda: {}, binance: {} });
  const [busy, setBusy] = useState(false);
  const top = role === 'SUPER_ADMIN' || role === 'BROKER_ADMIN';

  const load = () => api.get('/admin/liquidity')
    .then(({ data }) => {
      const d = data.data || data;
      setLp(d);
      setForm({
        oanda: { accountId: d.oanda?.accountId || '', baseUrl: d.oanda?.baseUrl || '', apiKey: '' },
        binance: { baseUrl: d.binance?.baseUrl || '', apiKey: '', apiSecret: '' },
      });
    })
    .catch(() => setLp(null));
  useEffect(() => { if (top) load(); }, [top]);
  if (!top || !lp || lp.site !== 'broker') return null;

  const set = (prov, k) => (e) => setForm((f) => ({ ...f, [prov]: { ...f[prov], [k]: e.target.value } }));
  const save = async (prov) => {
    setBusy(true);
    try {
      await api.put('/admin/liquidity', { [prov]: form[prov] });
      toast.success('LP account saved');
      load();
      if (onSaved) onSaved();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const input = 'w-full px-2 py-1.5 rounded bg-bg-card border border-border-dark text-xs';
  const label = 'text-[10px] text-text-muted uppercase tracking-wider mb-1';
  const saved = (v) => (v ? <span className="normal-case font-mono">(saved {v})</span> : null);

  return (
    <div className="card p-6">
      <h2 className="text-base font-semibold text-white">Liquidity Provider Accounts</h2>
      <p className="text-xs text-text-muted mt-1 mb-4">
        Your A-Book / Hybrid orders are hedged at <strong>your own</strong> LP account — never the platform's.
        Secrets are stored encrypted and never shown again; leave one blank to keep it.
      </p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-border-dark p-3 space-y-2">
          <div className="text-sm font-semibold text-white">OANDA</div>
          <div><div className={label}>Account id</div><input value={form.oanda.accountId} onChange={set('oanda', 'accountId')} className={`${input} font-mono`} /></div>
          <div><div className={label}>API key {saved(lp.oanda?.apiKeyMasked)}</div><input type="password" autoComplete="new-password" value={form.oanda.apiKey} onChange={set('oanda', 'apiKey')} className={input} /></div>
          <div><div className={label}>Base URL</div><input value={form.oanda.baseUrl} onChange={set('oanda', 'baseUrl')} placeholder="https://api-fxtrade.oanda.com (blank = practice)" className={input} /></div>
          <div className="flex justify-end"><button type="button" disabled={busy} className="btn-ghost text-xs" onClick={() => save('oanda')}>Save OANDA</button></div>
        </div>
        <div className="rounded-lg border border-border-dark p-3 space-y-2">
          <div className="text-sm font-semibold text-white">Binance</div>
          <div><div className={label}>API key {saved(lp.binance?.apiKeyMasked)}</div><input type="password" autoComplete="new-password" value={form.binance.apiKey} onChange={set('binance', 'apiKey')} className={input} /></div>
          <div><div className={label}>API secret {saved(lp.binance?.apiSecretMasked)}</div><input type="password" autoComplete="new-password" value={form.binance.apiSecret} onChange={set('binance', 'apiSecret')} className={input} /></div>
          <div><div className={label}>Base URL</div><input value={form.binance.baseUrl} onChange={set('binance', 'baseUrl')} placeholder="https://api.binance.com" className={input} /></div>
          <div className="flex justify-end"><button type="button" disabled={busy} className="btn-ghost text-xs" onClick={() => save('binance')}>Save Binance</button></div>
        </div>
      </div>
    </div>
  );
}

/**
 * Peer-to-peer wallet transfer admin controls. Mirrors the four
 * SystemSetting keys: `userTransfer.enabled`, `userTransfer.min`,
 * `userTransfer.max`, `userTransfer.feePercent`.
 *
 * Save semantics: the page already debounces saves through the parent
 * `save({...})` helper. To avoid one PUT per keystroke we hold the
 * draft locally and only fire on blur / explicit Save.
 */
function UserTransfersSettingsCard({ settings, save, saving }) {
  const initial = {
    enabled:    settings['userTransfer.enabled'] !== false,
    min:        String(settings['userTransfer.min']        ?? '1'),
    max:        String(settings['userTransfer.max']        ?? '0'),
    feePercent: String(settings['userTransfer.feePercent'] ?? '0'),
  };
  const [draft, setDraft] = useState(initial);
  useEffect(() => { setDraft(initial); /* eslint-disable-next-line */ }, [
    settings['userTransfer.enabled'],
    settings['userTransfer.min'],
    settings['userTransfer.max'],
    settings['userTransfer.feePercent'],
  ]);

  const dirty =
    draft.enabled    !== initial.enabled    ||
    draft.min        !== initial.min        ||
    draft.max        !== initial.max        ||
    draft.feePercent !== initial.feePercent;

  return (
    <div className="card p-6">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-semibold text-white">Wallet — Peer Transfers</h2>
          <p className="text-xs text-text-muted mt-1 max-w-md">
            User-to-user wallet transfers reuse the existing ledger. Funds move atomically
            between sender (INTERNAL_TRANSFER_OUT) and receiver (INTERNAL_TRANSFER_IN) with
            a shared reference id for audit.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDraft({ ...draft, enabled: !draft.enabled })}
          className={`text-[10px] uppercase font-bold px-2.5 py-1 rounded transition-colors ${
            draft.enabled ? 'bg-emerald-500/20 text-emerald-400' : 'bg-bear/20 text-bear'
          }`}
        >
          {draft.enabled ? 'ENABLED' : 'DISABLED'}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label className="block text-[11px] uppercase tracking-wider font-bold text-text-muted mb-1">Min transfer</label>
          <input
            type="number" min="0" step="0.01"
            value={draft.min}
            onChange={(e) => setDraft({ ...draft, min: e.target.value })}
            className="w-full px-3 py-2 rounded bg-bg-dark border border-border-dark text-sm font-mono text-white focus:border-primary-500 focus:outline-none"
          />
          <div className="mt-1 text-[10px] text-text-muted">0 = no minimum</div>
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wider font-bold text-text-muted mb-1">Max transfer</label>
          <input
            type="number" min="0" step="0.01"
            value={draft.max}
            onChange={(e) => setDraft({ ...draft, max: e.target.value })}
            className="w-full px-3 py-2 rounded bg-bg-dark border border-border-dark text-sm font-mono text-white focus:border-primary-500 focus:outline-none"
          />
          <div className="mt-1 text-[10px] text-text-muted">0 = no maximum</div>
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-wider font-bold text-text-muted mb-1">Fee %</label>
          <input
            type="number" min="0" max="100" step="0.01"
            value={draft.feePercent}
            onChange={(e) => setDraft({ ...draft, feePercent: e.target.value })}
            className="w-full px-3 py-2 rounded bg-bg-dark border border-border-dark text-sm font-mono text-white focus:border-primary-500 focus:outline-none"
          />
          <div className="mt-1 text-[10px] text-text-muted">Charged to sender on top of amount</div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        {dirty && (
          <button
            type="button"
            onClick={() => setDraft(initial)}
            disabled={saving}
            className="px-3 py-1.5 rounded text-xs font-semibold border border-border-dark text-text-secondary hover:text-white hover:border-border-accent transition-colors"
          >
            Reset
          </button>
        )}
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={() => save({ userTransfer: {
            enabled:    draft.enabled,
            min:        draft.min,
            max:        draft.max,
            feePercent: draft.feePercent,
          }})}
          className="px-4 py-1.5 rounded text-xs font-bold bg-primary-500 text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-primary-600 transition-colors"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

// (The Partner / Referral program card went with the program, which is
// switched off on the server — backend/src/config/features.js.)
