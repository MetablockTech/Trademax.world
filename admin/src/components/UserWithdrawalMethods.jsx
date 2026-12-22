import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

/**
 * Withdrawal methods review — verify, reject, block.
 *
 * This is the only place a destination becomes able to receive money, so it is
 * the control that actually protects user funds; everything downstream just
 * honours the status set here.
 *
 * Destinations arrive MASKED from the API and are shown masked. An admin does
 * not need the full account number to decide whether a submitted proof matches,
 * and a review screen that renders every user's payout details in full is
 * exactly the screen an attacker wants. Verification is done against the
 * documents, not by reading the number off this table.
 *
 * @param {string} [userId] scope to one user; omit for the full review queue
 */
export default function UserWithdrawalMethods({ userId }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/admin/withdrawal-methods', { params: userId ? { userId } : {} });
      setRows(data.data || data || []);
    } catch (_) { /* keep prior */ } finally { setLoading(false); }
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  const setStatus = async (row, status) => {
    let reason;
    if (status === 'REJECTED') {
      reason = window.prompt('Reason for rejection (shown to the user):') || '';
      if (!reason.trim()) return;
    }
    setBusy(row.id);
    try {
      await api.patch(`/admin/withdrawal-methods/${row.id}/status`, { status, reason });
      toast.success(`${status.toLowerCase()}`);
      load();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(''); }
  };

  const tone = (s) => (
    s === 'VERIFIED' ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
      : s === 'PENDING' ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
        : s === 'ARCHIVED' ? 'bg-bg-hover text-text-muted border-border-dark'
          : 'bg-rose-500/15 text-rose-400 border-rose-500/30'
  );
  const fmt = (d) => (d ? new Date(d).toLocaleDateString() : '—');

  return (
    <div className="card p-5">
      <h3 className="text-sm font-semibold text-white mb-1">Withdrawal Methods</h3>
      <p className="text-[11px] text-text-muted mb-3">
        Only a <strong>VERIFIED</strong> destination can receive funds. Destinations are shown masked —
        verify against the submitted documents, not this table.
      </p>

      {loading && <p className="text-xs text-text-muted">Loading…</p>}
      {!loading && !rows.length && <p className="text-xs text-text-muted">No withdrawal methods.</p>}

      <div className="overflow-x-auto">
        {!!rows.length && (
          <table className="w-full text-sm">
            <thead className="text-[10px] text-text-muted uppercase tracking-wider">
              <tr>
                {!userId && <th className="text-left p-2">User</th>}
                <th className="text-left p-2">Type</th>
                <th className="text-left p-2">Destination</th>
                <th className="text-left p-2">Status</th>
                <th className="text-left p-2">Added</th>
                <th className="text-left p-2">Verified</th>
                <th className="text-left p-2">Last used</th>
                <th className="text-right p-2">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="table-row">
                  {!userId && (
                    <td className="p-2 text-xs">
                      <div className="text-white">{r.user?.name || r.user?.email || '—'}</div>
                      <div className="text-[10px] text-text-muted font-mono">{r.user?.uid || ''}</div>
                    </td>
                  )}
                  <td className="p-2 text-xs">{r.type === 'CUSTOM' ? (r.methodLabel || r.methodKey || 'Custom') : r.type}</td>
                  <td className="p-2 text-xs font-mono text-text-secondary">{r.masked}</td>
                  <td className="p-2">
                    <span className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${tone(r.status)}`}>
                      {r.status}
                    </span>
                  </td>
                  <td className="p-2 text-[11px] text-text-muted">{fmt(r.createdAt)}</td>
                  <td className="p-2 text-[11px] text-text-muted">{fmt(r.verifiedAt)}</td>
                  <td className="p-2 text-[11px] text-text-muted">{fmt(r.lastUsedAt)}</td>
                  <td className="p-2 text-right space-x-1 whitespace-nowrap">
                    {r.status !== 'VERIFIED' && r.status !== 'ARCHIVED' && (
                      <button type="button" disabled={busy === r.id} onClick={() => setStatus(r, 'VERIFIED')}
                        className="btn-ghost text-xs text-emerald-400">Verify</button>
                    )}
                    {r.status === 'PENDING' && (
                      <button type="button" disabled={busy === r.id} onClick={() => setStatus(r, 'REJECTED')}
                        className="btn-ghost text-xs text-rose-400">Reject</button>
                    )}
                    {r.status !== 'BLOCKED' && r.status !== 'ARCHIVED' && (
                      <button type="button" disabled={busy === r.id} onClick={() => setStatus(r, 'BLOCKED')}
                        className="btn-ghost text-xs text-rose-400">Block</button>
                    )}
                    {r.status === 'BLOCKED' && (
                      <button type="button" disabled={busy === r.id} onClick={() => setStatus(r, 'PENDING')}
                        className="btn-ghost text-xs">Unblock</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
