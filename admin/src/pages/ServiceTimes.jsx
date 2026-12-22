import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { api, errorMessage } from '../services/api';

// The turnaround times the client web and the mobile app promise — written
// into each page until now. Stored in systemSettings ('service.times'); both
// clients read them through GET /api/cms/service-times. A blank field uses
// the default shown in it.

const FIELDS = [
  {
    key: 'supportReply',
    label: 'Support first response',
    where: 'Helpdesk → New ticket: “Average first response: …”, and the Helpdesk header in the app.',
  },
  {
    key: 'depositReview',
    label: 'Deposit proof review',
    where: 'Deposit (manual methods): “Admin will verify your screenshot within …”.',
  },
  {
    key: 'withdrawalProcessing',
    label: 'Withdrawal processing',
    where: 'Withdraw: “Withdrawals are processed manually within …”, its notice and its confirmation.',
  },
];

const MAX = 40;

export default function ServiceTimes() {
  const [form, setForm] = useState({ supportReply: '', depositReview: '', withdrawalProcessing: '' });
  const [defaults, setDefaults] = useState({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  const apply = (d) => {
    setForm({
      supportReply: d?.stored?.supportReply || '',
      depositReview: d?.stored?.depositReview || '',
      withdrawalProcessing: d?.stored?.withdrawalProcessing || '',
    });
    setDefaults(d?.defaults || {});
    setDirty(false);
  };

  useEffect(() => {
    (async () => {
      try {
        const { data } = await api.get('/admin/cms/service-times-config');
        apply(data.data);
      } catch (e) { toast.error(errorMessage(e)); }
      finally { setLoading(false); }
    })();
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const { data } = await api.put('/admin/cms/service-times-config', {
        supportReply: form.supportReply.trim(),
        depositReview: form.depositReview.trim(),
        withdrawalProcessing: form.withdrawalProcessing.trim(),
      });
      apply(data.data);
      toast.success('Service times saved');
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-white">Service Times</h1>
          <p className="text-sm text-text-muted mt-0.5 max-w-2xl">
            The turnaround your clients are promised on the website and in the mobile app. Write it the way it should
            read in a sentence — e.g. <b>2–4 hours</b>, <b>1 business day</b>. Leave a field blank for the default shown
            in it. Pages pick up a change within about a minute.
          </p>
        </div>
        <button onClick={save} disabled={saving || !dirty || loading} className="btn-primary text-sm disabled:opacity-50">
          {saving ? 'Saving…' : dirty ? 'Save' : 'Saved'}
        </button>
      </div>

      {loading ? (
        <div className="card p-6 text-center text-text-muted text-sm">Loading…</div>
      ) : (
        <div className="card p-4 space-y-4">
          {FIELDS.map((f) => (
            <div key={f.key}>
              <label className="label">{f.label}</label>
              <input
                className="input max-w-sm"
                value={form[f.key]}
                maxLength={MAX}
                placeholder={defaults[f.key] || ''}
                onChange={(e) => { setForm((x) => ({ ...x, [f.key]: e.target.value })); setDirty(true); }}
              />
              <div className="text-xs text-text-muted mt-1">{f.where}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
