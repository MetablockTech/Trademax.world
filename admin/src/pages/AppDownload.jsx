import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

// The Android app (APK) links behind the client landing page's "Trade Anytime,
// Anywhere" section. Keep as many as you like — one per release, a mirror, one
// per app — and tick the ones the page shows: each gets its own "Download APK"
// button and QR code. Stored as { links, activeIds } in systemSettings
// ('app.download.config'); the landing reads it through GET /api/cms/app-download.

const blank = () => ({
  id: `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  label: '', url: '', version: '',
});

// https only — the server refuses anything else (browsers block an http
// download started from the https landing page).
const isHttps = (s) => {
  try { return new URL(String(s).trim()).protocol === 'https:'; } catch { return false; }
};

const problemOf = (l) => {
  if (!String(l.label).trim()) return 'Give this link a name.';
  if (!isHttps(l.url)) return 'Paste the full https:// link to the .apk file.';
  return null;
};

export default function AppDownload() {
  const [links, setLinks] = useState([]);
  const [activeIds, setActiveIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [showProblems, setShowProblems] = useState(false);

  const apply = (d) => {
    setLinks((d?.links || []).map((l) => ({ ...blank(), ...l })));
    // A server from before multi-select answers with a single activeId.
    setActiveIds(Array.isArray(d?.activeIds) ? d.activeIds : (d?.activeId ? [d.activeId] : []));
    setDirty(false);
    setShowProblems(false);
  };

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get('/admin/cms/app-download-config');
      apply(data.data);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const edit = (fn) => { fn(); setDirty(true); };
  const update = (id, k, v) => edit(() => setLinks((arr) => arr.map((l) => (l.id === id ? { ...l, [k]: v } : l))));
  const addRow = () => edit(() => {
    const row = blank();
    setLinks((arr) => [row, ...arr]);
    // The first link is shown straight away; later ones wait to be ticked.
    if (!links.length) setActiveIds([row.id]);
  });
  const removeRow = (id) => edit(() => {
    setLinks((arr) => arr.filter((l) => l.id !== id));
    setActiveIds((ids) => ids.filter((x) => x !== id));
  });
  const toggle = (id) => edit(() => setActiveIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])));
  const hideAll = () => edit(() => setActiveIds([]));

  const hasProblems = links.some((l) => problemOf(l));
  // In the list's order — the order the landing page shows them in.
  const shown = links.filter((l) => activeIds.includes(l.id));

  const save = async () => {
    if (hasProblems) {
      setShowProblems(true);
      toast.error('Fix the highlighted links first.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        links: links.map((l) => ({ id: l.id, label: l.label.trim(), url: l.url.trim(), version: l.version.trim() })),
        activeIds: shown.map((l) => l.id),
      };
      const { data } = await api.put('/admin/cms/app-download-config', payload);
      apply(data.data);
      toast.success('App download links saved');
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">App Download</h1>
          <p className="text-sm text-text-muted mt-0.5 max-w-2xl">
            Android app (APK) links for the landing page’s <b>“Trade Anytime, Anywhere”</b> section. Add as many
            as you need and tick the ones the page shows — each gets its own <b>Download APK</b> button and
            <b> QR code</b>. The landing page picks up a change within about a minute.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button onClick={addRow} className="btn-secondary text-sm">+ Add link</button>
          <button onClick={save} disabled={saving || !dirty} className="btn-primary text-sm disabled:opacity-50">
            {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
          </button>
        </div>
      </div>

      {!loading && (
        <div className={`card p-4 flex items-start justify-between flex-wrap gap-3 border ${shown.length ? 'border-bull/40' : 'border-border-dark'}`}>
          <div className="min-w-0">
            <div className="text-xs uppercase tracking-wide text-text-muted font-semibold">
              Shown on the landing page{shown.length > 1 ? ` (${shown.length})` : ''}
            </div>
            {shown.length ? (
              <div className="mt-1 space-y-2">
                {shown.map((l) => (
                  <div key={l.id}>
                    <span className="font-semibold text-white">{l.label || 'Unnamed link'}</span>
                    {l.version ? <span className="text-text-muted text-sm"> · v{l.version}</span> : null}
                    <div className="font-mono text-xs text-text-muted truncate max-w-[640px]">{l.url}</div>
                  </div>
                ))}
                {shown.length > 1 && (
                  <div className="text-xs text-text-muted">With more than one on the page, each shows its <b>Name</b> so visitors can tell them apart.</div>
                )}
              </div>
            ) : (
              <div className="mt-1 text-sm text-text-muted">
                None — the section keeps its App Store / Google Play badges and no working QR.
              </div>
            )}
          </div>
          {shown.length > 0 && (
            <button onClick={hideAll} className="text-bear hover:bg-bear/10 rounded px-2.5 py-1 text-xs font-semibold">
              Don’t show any link
            </button>
          )}
        </div>
      )}

      {loading && <div className="card p-6 text-center text-text-muted text-sm">Loading…</div>}
      {!loading && !links.length && (
        <div className="card p-6 text-center text-text-muted text-sm">No download links yet — click “+ Add link”.</div>
      )}

      <div className="space-y-3">
        {links.map((l) => {
          const on = activeIds.includes(l.id);
          const problem = showProblems ? problemOf(l) : null;
          return (
            <div key={l.id} className={`card p-4 space-y-3 border ${on ? 'border-primary-500' : 'border-transparent'}`}>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input type="checkbox" checked={on} onChange={() => toggle(l.id)} className="accent-primary-500" />
                  <span className={`text-sm font-semibold ${on ? 'text-primary-400' : 'text-text-muted'}`}>
                    {on ? 'Shown on the landing page' : 'Show on the landing page'}
                  </span>
                </label>
                <div className="flex items-center gap-2">
                  {isHttps(l.url) && (
                    <a href={l.url.trim()} target="_blank" rel="noopener noreferrer" className="text-primary-400 hover:bg-primary-500/15 rounded px-2.5 py-1 text-xs font-semibold">
                      Test link ↗
                    </a>
                  )}
                  <button onClick={() => removeRow(l.id)} className="text-bear hover:bg-bear/10 rounded px-2.5 py-1 text-xs font-semibold">Delete</button>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-[1fr_160px] gap-3">
                <div>
                  <label className="label">Name <span className="font-normal text-gray-500">— shown to visitors only when more than one link is on the page</span></label>
                  <input className="input" value={l.label} maxLength={80} onChange={(e) => update(l.id, 'label', e.target.value)} placeholder="Release 1.2.0" />
                </div>
                <div>
                  <label className="label">Version <span className="font-normal text-gray-500">— optional</span></label>
                  <input className="input" value={l.version} maxLength={32} onChange={(e) => update(l.id, 'version', e.target.value)} placeholder="1.2.0" />
                </div>
              </div>
              <div>
                <label className="label">APK link <span className="font-normal text-gray-500">— full https:// URL of the .apk file</span></label>
                <input className="input font-mono text-xs" value={l.url} maxLength={2048} onChange={(e) => update(l.id, 'url', e.target.value)} placeholder="https://…/advance-ai-trader.apk" />
              </div>
              {problem && <div className="text-xs text-bear font-semibold">{problem}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
