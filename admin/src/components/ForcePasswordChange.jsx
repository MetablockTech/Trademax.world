import { useState } from 'react';
import toast from 'react-hot-toast';
import { useAuthStore, errorMessage } from '../store/auth';

// Shown INSTEAD of the console when the signed-in account carries
// mustChangePassword (credentials issued by someone else): the server answers
// every call but /auth/me, /auth/change-password and /auth/logout with 403
// PASSWORD_CHANGE_REQUIRED until a new password is set. Rules mirror
// backend/src/utils/passwordPolicy.js.
const RULES = [
  { label: 'At least 8 characters', test: (p) => p.length >= 8 },
  { label: 'One uppercase letter', test: (p) => /[A-Z]/.test(p) },
  { label: 'One lowercase letter', test: (p) => /[a-z]/.test(p) },
  { label: 'One number', test: (p) => /[0-9]/.test(p) },
  { label: 'One special character', test: (p) => /[^A-Za-z0-9]/.test(p) },
];

export default function ForcePasswordChange() {
  const { user, changePassword, logout } = useAuthStore();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);

  const rulesOk = next.length <= 128 && RULES.every((r) => r.test(next));
  const ready = current && rulesOk && next === confirm && next !== current;

  const submit = async (e) => {
    e.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    try {
      await changePassword(current, next);
      toast.success('Password changed');
    } catch (err) { toast.error(errorMessage(err)); }
    finally { setSaving(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-bg-dark">
      <form onSubmit={submit} className="card w-full max-w-md p-6 space-y-4">
        <div>
          <h1 className="text-lg font-bold text-text-primary">Set a new password</h1>
          <p className="text-xs text-text-muted mt-1">
            {user?.email ? <>Signed in as <span className="text-text-secondary">{user.email}</span>. </> : null}
            The password you were given was issued by someone else — choose your own before continuing.
          </p>
        </div>
        <div>
          <label className="label">Current password</label>
          <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        </div>
        <div>
          <label className="label">New password</label>
          <input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          <ul className="mt-1.5 space-y-0.5">
            {RULES.map((r) => (
              <li key={r.label} className={`text-[11px] ${r.test(next) ? 'text-bull' : 'text-text-muted'}`}>{r.test(next) ? '✓' : '•'} {r.label}</li>
            ))}
          </ul>
        </div>
        <div>
          <label className="label">Confirm new password</label>
          <input className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          {confirm && confirm !== next && <div className="text-[11px] text-bear mt-1">Passwords do not match</div>}
          {next && current && next === current && <div className="text-[11px] text-bear mt-1">Choose a password different from the current one</div>}
        </div>
        <div className="flex justify-between items-center gap-2">
          <button type="button" className="btn-ghost text-sm" onClick={() => logout().then(() => { window.location.href = '/login'; })}>Sign out</button>
          <button type="submit" className="btn-primary text-sm disabled:opacity-50" disabled={!ready || saving}>
            {saving ? 'Saving…' : 'Set password'}
          </button>
        </div>
      </form>
    </div>
  );
}
