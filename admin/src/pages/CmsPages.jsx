import { useEffect, useState, useRef } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage, mediaUrl } from '../services/api';
import { fmtNum, fmtDate } from '../utils/format';
import { useConfirm } from '../components/ConfirmProvider';
import PageHero from '../components/PageHero';
import RichTextEditor from '../components/RichTextEditor';
import { useSiteStore } from '../store/site';
import { DEFAULT_PRIMARY, isHexColor, normaliseHex, previewColors } from '../utils/brandTheme';

/**
 * CMS Pages — create/edit/publish/reorder/delete footer & explore pages.
 * Drag a row to change footer order. Live at /page/:slug once published.
 */
export default function CmsPages() {
  const confirm = useConfirm();
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);   // page object or {} for new
  const [preview, setPreview] = useState(null);
  const dragId = useRef(null);

  const load = async () => {
    setLoading(true);
    try { const { data } = await api.get('/admin/cms/pages'); setRows(data.data || []); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const togglePublish = async (p) => {
    try { await api.post(`/admin/cms/pages/${p._id}/publish`, { publish: p.status !== 'PUBLISHED' }); load(); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const remove = async (p) => {
    if (!(await confirm({ title: 'Delete page', message: `Delete "${p.title}"? This cannot be undone.`, danger: true, confirmText: 'Delete' }))) return;
    try { await api.delete(`/admin/cms/pages/${p._id}`); toast.success('Page deleted'); load(); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  /* drag & drop reorder */
  const onDrop = async (targetId) => {
    const from = rows.findIndex((r) => r._id === dragId.current);
    const to = rows.findIndex((r) => r._id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...rows];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setRows(next);
    dragId.current = null;
    try {
      await api.put('/admin/cms/pages/reorder', { orders: next.map((r, i) => ({ id: r._id, order: i + 1 })) });
      toast.success('Order saved');
    } catch (e) { toast.error(errorMessage(e)); load(); }
  };

  return (
    <div className="space-y-4 max-w-[1400px]">
      <PageHero
        eyebrow="Content"
        title="CMS Pages"
        subtitle="Create and manage footer / explore pages — no code change required. Drag rows to set the footer order."
        actions={<button onClick={() => setEditing({})} className="btn-primary text-sm">+ New Page</button>}
      />

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-[11px] text-text-muted uppercase border-b border-border-dark">
            <tr>
              <th className="p-2.5 w-8"></th>
              <th className="p-2.5 text-left">Title</th>
              <th className="p-2.5 text-left">Slug</th>
              <th className="p-2.5 text-left">Status</th>
              <th className="p-2.5 text-left">Footer</th>
              <th className="p-2.5 text-left">Visibility</th>
              <th className="p-2.5 text-right">Views</th>
              <th className="p-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              [0, 1, 2].map((i) => <tr key={i} className="border-t border-border-dark/50"><td colSpan={8} className="p-3"><div className="h-4 bg-bg-hover rounded animate-pulse" /></td></tr>)
            ) : rows.length === 0 ? (
              <tr><td colSpan={8} className="p-10 text-center text-text-muted">No pages yet. Create your first page.</td></tr>
            ) : rows.map((p) => (
              <tr key={p._id} className="table-row align-middle"
                draggable onDragStart={() => { dragId.current = p._id; }}
                onDragOver={(e) => e.preventDefault()} onDrop={() => onDrop(p._id)}>
                <td className="p-2.5 text-text-muted cursor-grab" title="Drag to reorder">⠿</td>
                <td className="p-2.5 font-semibold text-white">{p.title}</td>
                <td className="p-2.5 text-text-muted">/page/{p.slug}</td>
                <td className="p-2.5"><Badge status={p.status} /></td>
                <td className="p-2.5">{p.showInFooter ? <span className="text-emerald-400 text-xs">Shown · #{p.order}</span> : <span className="text-text-muted text-xs">Hidden</span>}</td>
                <td className="p-2.5 text-xs text-text-secondary">{p.visibility === 'AUTH' ? 'Logged-in' : 'Public'}</td>
                <td className="p-2.5 text-right text-text-muted">{fmtNum(p.views, 0)}</td>
                <td className="p-2.5 text-right">
                  <div className="inline-flex gap-1">
                    <button onClick={() => setPreview(p)} className="btn-ghost text-[11px] px-2 py-1">Preview</button>
                    <button onClick={() => setEditing(p)} className="btn-ghost text-[11px] px-2 py-1">Edit</button>
                    <button onClick={() => togglePublish(p)} className={`text-[11px] px-2 py-1 rounded ${p.status === 'PUBLISHED' ? 'text-warn hover:bg-warn/10' : 'text-emerald-400 hover:bg-emerald-500/10'}`}>
                      {p.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
                    </button>
                    <button onClick={() => remove(p)} className="text-[11px] px-2 py-1 rounded text-bear hover:bg-bear/10">Delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <FooterSettings />

      {editing && <PageEditor page={editing} columns={[...new Set(rows.map((r) => r.footerColumn).filter(Boolean))]} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} onPreview={(p) => setPreview(p)} />}
      {preview && <PreviewModal page={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

// Footer brand / address / socials / copyright — the multi-column footer chrome.
const SOCIAL_KEYS = ['facebook', 'twitter', 'youtube', 'linkedin', 'instagram', 'whatsapp', 'telegram', 'skype'];
const FOOTER_BLANK = { brand: '', logoUrl: '', primaryColor: '', secondaryColor: '', tagline: '', address: '', copyright: '', socials: {}, customSocials: [], inheritedColors: {} };
function FooterSettings() {
  const [f, setF] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const setSocial = (k, v) => setF((s) => ({ ...s, socials: { ...(s.socials || {}), [k]: v } }));

  // Read an image file → base64 data URL (same pattern as deposit proofs).
  const readImage = (e, cb) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Please choose an image file'); return; }
    if (file.size > 400 * 1024) { toast.error('Image too large — use one under 400KB'); return; }
    const reader = new FileReader();
    reader.onload = () => cb(reader.result);
    reader.onerror = () => toast.error('Could not read the image');
    reader.readAsDataURL(file);
  };
  const onLogoFile = (e) => readImage(e, (url) => set('logoUrl', url));

  // Custom social links (beyond the built-in 8) — each with its own icon.
  const customs = f?.customSocials || [];
  const addCustom = () => setF((s) => ({ ...s, customSocials: [...(s.customSocials || []), { label: '', url: '', icon: '' }] }));
  const updateCustom = (i, k, v) => setF((s) => ({ ...s, customSocials: (s.customSocials || []).map((c, idx) => (idx === i ? { ...c, [k]: v } : c)) }));
  const removeCustom = (i) => setF((s) => ({ ...s, customSocials: (s.customSocials || []).filter((_, idx) => idx !== i) }));

  useEffect(() => {
    api.get('/admin/cms/footer-config')
      .then((r) => setF({ ...FOOTER_BLANK, ...(r.data.data || {}) }))
      .catch(() => setF({ ...FOOTER_BLANK }));
  }, []);

  // The colours in force: this site's own, else what it inherits (the broker's
  // colours from when it was created), else '' — the default palette.
  const inherited = f?.inheritedColors || {};
  const effective = {
    primaryColor: normaliseHex(f?.primaryColor) || normaliseHex(inherited.primaryColor),
    secondaryColor: normaliseHex(f?.secondaryColor) || normaliseHex(inherited.secondaryColor),
  };

  const save = async () => {
    for (const [k, label] of [['primaryColor', 'Primary colour'], ['secondaryColor', 'Accent colour']]) {
      if (f[k] && !isHexColor(f[k])) { toast.error(`${label} must be a hex colour like #1E63E9, or blank for the default`); return; }
    }
    setSaving(true);
    try {
      const { inheritedColors, ...body } = f;
      const { data } = await api.put('/admin/cms/footer-config', body);
      const saved = data?.data || body;
      setF((s) => ({ ...s, primaryColor: saved.primaryColor || '', secondaryColor: saved.secondaryColor || '' }));
      // Re-tint this console right away (the app picks them up on its next launch).
      useSiteStore.getState().applyBranding({
        primaryColor: normaliseHex(saved.primaryColor) || normaliseHex(inheritedColors?.primaryColor),
        secondaryColor: normaliseHex(saved.secondaryColor) || normaliseHex(inheritedColors?.secondaryColor),
      });
      toast.success('Footer settings saved');
    }
    catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };

  if (!f) return null;
  return (
    <div className="card p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-bold text-white">Footer Settings</h3>
        <button onClick={save} disabled={saving} className="btn-primary text-sm">{saving ? 'Saving…' : 'Save Footer'}</button>
      </div>
      <p className="text-[11px] text-text-muted">Brand, address & socials shown on the public footer. Links/columns are the pages above (set each page's Footer Column).</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div><label className="label">Brand name</label><input className="input" value={f.brand} onChange={(e) => set('brand', e.target.value)} placeholder="TradeMaxPro" /></div>
        <div><label className="label">Tagline <span className="text-text-muted">(optional)</span></label><input className="input" value={f.tagline} onChange={(e) => set('tagline', e.target.value)} /></div>
        <div className="md:col-span-2"><label className="label">Brand logo <span className="text-text-muted">(blank = letter mark)</span></label>
          <div className="flex items-center gap-3 flex-wrap">
            {f.logoUrl
              ? <img src={mediaUrl(f.logoUrl)} alt="logo preview" className="h-10 rounded border border-border-dark object-contain bg-white/5 px-2" />
              : <span className="text-xs text-text-muted h-10 flex items-center px-2 rounded border border-dashed border-border-dark">No logo</span>}
            <label className="btn-secondary text-sm cursor-pointer">
              {f.logoUrl ? 'Change image' : 'Upload image'}
              <input type="file" accept="image/*" className="hidden" onChange={onLogoFile} />
            </label>
            {f.logoUrl && <button type="button" onClick={() => set('logoUrl', '')} className="text-xs text-bear hover:underline">Remove</button>}
          </div>
          <p className="text-[11px] text-text-muted mt-1">PNG / SVG / JPG, up to ~400&nbsp;KB. Saved with the footer.</p>
        </div>
        <div className="md:col-span-2 space-y-2">
          <label className="label">Brand colours <span className="text-text-muted normal-case tracking-normal">(blank = default palette · re-tints this console and the mobile app)</span></label>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <ColorField label="Primary" hint="Buttons, active menu, links, focused inputs."
              value={f.primaryColor} inherited={normaliseHex(inherited.primaryColor)} fallback={DEFAULT_PRIMARY}
              onChange={(v) => set('primaryColor', v)} />
            <ColorField label="Accent" hint="Highlights and badges in the console. Blank = the primary."
              value={f.secondaryColor} inherited={normaliseHex(inherited.secondaryColor)} fallback={effective.primaryColor || DEFAULT_PRIMARY}
              onChange={(v) => set('secondaryColor', v)} />
          </div>
          <BrandPreview branding={effective} />
          <p className="text-[11px] text-text-muted">Text on a coloured button turns dark or white by contrast, and a colour too light (or too dark) to read as text is shown in the nearest readable shade. Up / down and buy / sell colours never change.</p>
        </div>
        <div className="md:col-span-2"><label className="label">Address</label><textarea className="input min-h-[60px]" value={f.address} onChange={(e) => set('address', e.target.value)} placeholder={'Chirala, Bapatla district,\nAndhra Pradesh, India 523155'} /></div>
        <div className="md:col-span-2"><label className="label">Copyright <span className="text-text-muted">(blank = auto)</span></label><input className="input" value={f.copyright} onChange={(e) => set('copyright', e.target.value)} placeholder="© 2026 · TradeMaxPro · All rights reserved" /></div>
      </div>

      <div>
        <div className="text-xs uppercase tracking-wide text-primary-500 font-bold mb-2">Social links <span className="text-text-muted normal-case">(blank = hidden)</span></div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {SOCIAL_KEYS.map((k) => (
            <div key={k} className="flex items-center gap-2">
              <span className="text-xs text-text-muted w-20 capitalize shrink-0">{k}</span>
              <input className="input" value={f.socials?.[k] || ''} onChange={(e) => setSocial(k, e.target.value)} placeholder={`https://…/${k}`} />
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-2">
          <div className="text-xs uppercase tracking-wide text-primary-500 font-bold">Custom links <span className="text-text-muted normal-case">(your own icon + URL)</span></div>
          <button type="button" onClick={addCustom} className="btn-ghost text-xs">+ Add custom link</button>
        </div>
        {customs.length === 0 ? (
          <p className="text-[11px] text-text-muted">No custom links. Add platforms beyond the 8 above (e.g. Discord, Reddit) with a custom uploaded icon.</p>
        ) : (
          <div className="space-y-2">
            {customs.map((c, i) => (
              <div key={i} className="flex items-center gap-2 flex-wrap">
                {c.icon
                  ? <img src={c.icon} alt="" className="w-8 h-8 rounded border border-border-dark object-contain bg-white/5 shrink-0" />
                  : <span className="w-8 h-8 rounded border border-dashed border-border-dark shrink-0" />}
                <label className="btn-secondary text-xs cursor-pointer shrink-0">
                  Icon
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => readImage(e, (url) => updateCustom(i, 'icon', url))} />
                </label>
                <input className="input w-32" value={c.label} onChange={(e) => updateCustom(i, 'label', e.target.value)} placeholder="Label" />
                <input className="input flex-1 min-w-[160px]" value={c.url} onChange={(e) => updateCustom(i, 'url', e.target.value)} placeholder="https://…" />
                <button type="button" onClick={() => removeCustom(i)} className="text-xs text-bear hover:underline shrink-0">Remove</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * One brand colour: the native picker, the hex (typed or pasted; '#' optional)
 * and Reset back to blank — the default palette, or what the broker inherits.
 */
function ColorField({ label, hint, value, inherited, fallback, onChange }) {
  const valid = !value || isHexColor(value);
  const swatch = normaliseHex(value) || inherited || fallback;
  const onHex = (raw) => {
    const v = raw.trim();
    onChange(/^[0-9a-f]{6}$/i.test(v) ? `#${v.toUpperCase()}` : v);
  };
  return (
    <div>
      <div className="text-xs text-text-secondary mb-1 font-semibold">{label}</div>
      <div className="flex items-center gap-2">
        <input type="color" value={swatch.toLowerCase()} onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-9 w-11 shrink-0 rounded border border-border-dark bg-transparent cursor-pointer p-0.5"
          aria-label={`${label} colour picker`} title="Pick a colour" />
        <input className={`input font-mono uppercase ${valid ? '' : 'border-bear'}`} value={value || ''} maxLength={7}
          onChange={(e) => onHex(e.target.value)} placeholder={inherited || 'Default'} aria-label={`${label} colour (hex)`} />
        <button type="button" onClick={() => onChange('')} disabled={!value}
          className="btn-ghost text-xs px-2.5 py-1.5 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed">Reset</button>
      </div>
      <p className={`text-[11px] mt-1 ${valid ? 'text-text-muted' : 'text-bear'}`}>
        {!valid ? 'Use a hex colour like #1E63E9, or Reset for the default.'
          : !value && inherited ? `Using ${inherited}, set when this broker was created. ${hint}`
          : hint}
      </p>
    </div>
  );
}

/** A button and accent text on the console's light and dark surfaces — the same derivation the console applies. */
function BrandPreview({ branding }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      {['light', 'dark'].map((theme) => {
        const c = previewColors(branding, theme);
        return (
          <div key={theme} className="rounded-lg border border-border-dark p-3" style={{ background: c.surface }}>
            <div className="text-[10px] uppercase tracking-wider font-semibold mb-2" style={{ color: theme === 'light' ? '#64748B' : '#8A8A94' }}>
              {theme === 'light' ? 'Light theme' : 'Dark theme'}
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center px-3.5 py-1.5 rounded-md text-sm font-semibold" style={{ background: c.button, color: c.buttonText }}>
                Primary button
              </span>
              <span className="text-sm font-semibold" style={{ color: c.accentText }}>Accent text · link</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const Badge = ({ status }) => (
  <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${status === 'PUBLISHED' ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' : 'bg-bg-hover text-text-muted border-border-dark'}`}>{status}</span>
);

function PageEditor({ page, columns = [], onClose, onSaved, onPreview }) {
  const isNew = !page._id;
  const [f, setF] = useState({
    title: page.title || '', slug: page.slug || '', content: page.content || '',
    featuredImageUrl: page.featuredImageUrl || '', seoTitle: page.seoTitle || '',
    seoDescription: page.seoDescription || '', metaKeywords: (page.metaKeywords || []).join(', '),
    showInFooter: page.showInFooter !== false, footerLabel: page.footerLabel || '',
    footerColumn: page.footerColumn || 'Company',
    openInNewTab: !!page.openInNewTab, visibility: page.visibility || 'PUBLIC',
    status: page.status || 'DRAFT',
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));

  const payload = () => ({ ...f, metaKeywords: f.metaKeywords });
  const save = async (publish) => {
    if (!f.title.trim()) { toast.error('Title is required'); return; }
    setSaving(true);
    try {
      const body = { ...payload(), status: publish ? 'PUBLISHED' : f.status };
      if (isNew) await api.post('/admin/cms/pages', body);
      else await api.put(`/admin/cms/pages/${page._id}`, body);
      toast.success(isNew ? 'Page created' : 'Page saved');
      onSaved();
    } catch (e) { toast.error(errorMessage(e)); } finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex justify-end" onClick={onClose}>
      <div className="w-full max-w-2xl h-full bg-bg-card border-l border-border-dark overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-bg-card border-b border-border-dark p-4 flex items-center justify-between z-10">
          <h2 className="text-lg font-bold text-white">{isNew ? 'New Page' : 'Edit Page'}</h2>
          <button onClick={onClose} className="text-text-muted hover:text-white text-xl">✕</button>
        </div>
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2"><label className="label">Title *</label><input className="input" value={f.title} onChange={(e) => set('title', e.target.value)} /></div>
            <div className="col-span-2"><label className="label">URL Slug <span className="text-text-muted">(blank = auto from title)</span></label>
              <div className="flex items-center gap-1"><span className="text-text-muted text-sm">/page/</span><input className="input" value={f.slug} onChange={(e) => set('slug', e.target.value)} placeholder="about-us" /></div>
            </div>
          </div>

          <div><label className="label">Content</label><RichTextEditor value={f.content} onChange={(html) => set('content', html)} /></div>

          <div><label className="label">Featured Image URL</label><input className="input" value={f.featuredImageUrl} onChange={(e) => set('featuredImageUrl', e.target.value)} placeholder="https://…" />
            {f.featuredImageUrl ? <img src={f.featuredImageUrl} alt="" className="mt-2 h-24 rounded border border-border-dark object-cover" /> : null}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Visibility</label><select className="input" value={f.visibility} onChange={(e) => set('visibility', e.target.value)}><option value="PUBLIC">Public</option><option value="AUTH">Logged-in users only</option></select></div>
            <div><label className="label">Footer Label <span className="text-text-muted">(optional)</span></label><input className="input" value={f.footerLabel} onChange={(e) => set('footerLabel', e.target.value)} placeholder={f.title} /></div>
            <div><label className="label">Footer Column <span className="text-text-muted">(group)</span></label>
              <input className="input" value={f.footerColumn} onChange={(e) => set('footerColumn', e.target.value)} placeholder="Type a column, e.g. Products" />
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {[...new Set(['Company', 'Products', 'Resources', 'Support', ...columns])].map((c) => (
                  <button type="button" key={c} onClick={() => set('footerColumn', c)}
                    className={`text-[11px] px-2 py-0.5 rounded-full border transition-colors ${f.footerColumn === c ? 'bg-primary-500/15 text-primary-500 border-primary-500/40' : 'bg-bg-hover text-text-muted border-border-dark hover:text-text-secondary'}`}>
                    {c}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-text-muted mt-1">Pick one, or type any name to create a new column.</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 text-sm text-text-secondary"><input type="checkbox" checked={f.showInFooter} onChange={(e) => set('showInFooter', e.target.checked)} /> Show in footer</label>
            <label className="flex items-center gap-2 text-sm text-text-secondary"><input type="checkbox" checked={f.openInNewTab} onChange={(e) => set('openInNewTab', e.target.checked)} /> Open in new tab</label>
          </div>

          <div className="border-t border-border-dark pt-4 space-y-3">
            <div className="text-xs uppercase tracking-wide text-primary-500 font-bold">SEO</div>
            <div><label className="label">SEO Title</label><input className="input" value={f.seoTitle} onChange={(e) => set('seoTitle', e.target.value)} /></div>
            <div><label className="label">SEO Description</label><textarea className="input min-h-[60px]" value={f.seoDescription} onChange={(e) => set('seoDescription', e.target.value)} /></div>
            <div><label className="label">Meta Keywords <span className="text-text-muted">(comma separated)</span></label><input className="input" value={f.metaKeywords} onChange={(e) => set('metaKeywords', e.target.value)} /></div>
          </div>
        </div>
        <div className="sticky bottom-0 bg-bg-card border-t border-border-dark p-4 flex items-center justify-between gap-2">
          <button onClick={() => onPreview({ ...page, ...f, metaKeywords: f.metaKeywords.split(',').map((s) => s.trim()).filter(Boolean) })} className="btn-ghost text-sm">Preview</button>
          <div className="flex gap-2">
            <button onClick={() => save(false)} disabled={saving} className="btn-secondary text-sm">Save Draft</button>
            <button onClick={() => save(true)} disabled={saving} className="btn-primary text-sm">{saving ? 'Saving…' : 'Publish'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PreviewModal({ page, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-bg-card border border-border-dark rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="p-4 border-b border-border-dark flex items-center justify-between">
          <h2 className="text-base font-bold text-white">Preview · {page.status || 'DRAFT'}</h2>
          <button onClick={onClose} className="text-text-muted hover:text-white text-xl">✕</button>
        </div>
        <div className="p-6">
          {page.featuredImageUrl ? <img src={page.featuredImageUrl} alt="" className="w-full rounded-lg mb-4 max-h-64 object-cover" /> : null}
          <h1 className="text-2xl font-bold text-white mb-4">{page.title}</h1>
          <div className="cms-content" dangerouslySetInnerHTML={{ __html: page.content || '<p class="text-text-muted">No content.</p>' }} />
        </div>
      </div>
    </div>
  );
}
