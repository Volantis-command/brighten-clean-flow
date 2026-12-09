// Email the clean report link to the client the moment a clean is completed.
//
// Called by the trg_email_clean_report_on_complete trigger on jobs (status ->
// completed), so every completion path is covered. Deployed without JWT
// verification because the database calls it with no user session. That is
// safe because the caller only supplies a job id, and this function decides
// everything else:
//   - the job must be completed,
//   - the client must be switched on (profiles.email_clean_reports),
//   - the address comes from the client record, never the request,
//   - one successful send per job and address (unique index), so repeat
//     calls cannot spam anyone.
//
// Email goes through Resend. Until RESEND_API_KEY is set the function records
// "not set up yet" against the job and sends nothing.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.99.2';

const APP_ORIGIN = 'https://app.brightly.cleaning';
const DEFAULT_FROM = 'Brightly Cleaning <reports@brightly.cleaning>';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const isEmail = (s: string | null | undefined): s is string => !!s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

function niceDate(d: string | null): string {
  if (!d) return '';
  return new Date(`${d}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
}

function emailHtml(opts: { firstName: string; propertyName: string; date: string; url: string }) {
  const { firstName, propertyName, date, url } = opts;
  return `<!doctype html><html><body style="margin:0;background:#f4f7f6;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2a2a">
<table width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:16px;padding:28px">
<tr><td style="font-size:20px;font-weight:700;padding-bottom:8px">${esc(propertyName)} is clean</td></tr>
<tr><td style="font-size:15px;line-height:1.5;padding-bottom:20px">Hi ${esc(firstName)},<br><br>
We have just finished the clean at ${esc(propertyName)}${date ? ` on ${esc(date)}` : ''}. The report has every photo, room by room. Tap any photo to see it full size.</td></tr>
<tr><td align="center" style="padding-bottom:20px">
<a href="${url}" style="display:inline-block;background:#4ADE80;color:#0b2a1a;text-decoration:none;font-weight:700;font-size:16px;padding:14px 28px;border-radius:12px">View the clean report</a>
</td></tr>
<tr><td style="font-size:13px;color:#5b6b6b;line-height:1.5">Anything not right? Just reply to this email and we will sort it.<br><br>Brightly Cleaning</td></tr>
</table></td></tr></table></body></html>`;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let jobId = '';
  try { jobId = String((await req.json())?.job_id || ''); } catch { /* fall through */ }
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return json({ error: 'job_id required' }, 400);

  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: job, error: jobErr } = await sb
    .from('jobs')
    .select('id, status, report_token, scheduled_date, property_id, properties(property_name, address)')
    .eq('id', jobId)
    .maybeSingle();
  if (jobErr) return json({ error: jobErr.message }, 500);
  if (!job) return json({ skipped: 'job_not_found' });
  if (!['completed', 'complete'].includes(String(job.status))) return json({ skipped: 'not_completed' });
  if (!job.report_token || !job.property_id) return json({ skipped: 'no_report' });

  // Who owns this property, and which of them asked for reports.
  const { data: links } = await sb.from('client_properties').select('client_id').eq('property_id', job.property_id);
  const clientIds = [...new Set((links || []).map((l: any) => l.client_id).filter(Boolean))];
  if (!clientIds.length) return json({ skipped: 'no_client' });

  const { data: clients } = await sb
    .from('profiles')
    .select('id, full_name, email, report_email, email_clean_reports')
    .in('id', clientIds)
    .eq('email_clean_reports', true);

  const recipients = new Map<string, { clientId: string; firstName: string }>();
  for (const c of clients || []) {
    const to = (isEmail(c.report_email) ? c.report_email : isEmail(c.email) ? c.email : '').trim();
    if (!to) continue;
    const key = to.toLowerCase();
    if (!recipients.has(key)) {
      recipients.set(key, { clientId: c.id, firstName: String(c.full_name || '').trim().split(/\s+/)[0] || 'there' });
    }
  }
  if (!recipients.size) return json({ skipped: 'no_opted_in_client' });

  const prop: any = Array.isArray(job.properties) ? job.properties[0] : job.properties;
  const propertyName = String(prop?.property_name || prop?.address || 'your property');
  const url = `${APP_ORIGIN}/report/${job.report_token}`;
  const apiKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('REPORT_EMAIL_FROM') || DEFAULT_FROM;

  const out: Array<{ to: string; status: string; error?: string }> = [];
  for (const [to, r] of recipients) {
    const { data: already } = await sb
      .from('clean_report_emails').select('id')
      .eq('job_id', job.id).eq('status', 'sent').ilike('to_email', to).limit(1);
    if (already?.length) { out.push({ to, status: 'already_sent' }); continue; }

    if (!apiKey) {
      await sb.from('clean_report_emails').insert({ job_id: job.id, client_id: r.clientId, to_email: to, status: 'failed', error: 'Email not set up yet (no RESEND_API_KEY)' });
      out.push({ to, status: 'failed', error: 'not_configured' });
      continue;
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from,
          to: [to],
          subject: `Clean report: ${propertyName}`,
          html: emailHtml({ firstName: r.firstName, propertyName, date: niceDate(job.scheduled_date), url }),
          text: `Hi ${r.firstName},\n\nWe have just finished the clean at ${propertyName}. The report with every photo is here:\n${url}\n\nBrightly Cleaning`,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message || `Resend ${res.status}`);
      // The unique index stops a second "sent" row if two calls race.
      await sb.from('clean_report_emails').insert({ job_id: job.id, client_id: r.clientId, to_email: to, status: 'sent', provider_id: body?.id ?? null });
      out.push({ to, status: 'sent' });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await sb.from('clean_report_emails').insert({ job_id: job.id, client_id: r.clientId, to_email: to, status: 'failed', error: msg.slice(0, 500) });
      out.push({ to, status: 'failed', error: msg });
    }
  }
  // Counts only: this endpoint is open, so it never echoes an address back.
  const count = (st: string) => out.filter((o) => o.status === st).length;
  return json({ job_id: job.id, sent: count('sent'), failed: count('failed'), already_sent: count('already_sent') });
});
