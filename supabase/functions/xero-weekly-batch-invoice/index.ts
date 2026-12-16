// xero-weekly-batch-invoice
//
// One DRAFT Xero invoice per weekly client per week, built up as the week goes
// (BJ, 14 Dec 2026: "create it and keep adding the cleans until Tuesday and i
// will check and send the invoice Wednesday").
//
// Runs every evening at 9pm Gold Coast time (pg_cron). For each weekly client:
//   - their week ends on profiles.invoice_week_ends_on (0=Sun … 6=Sat, default
//     Sunday). Kingscliff and Coastal: Wed to Tue.
//   - completed cleans not yet on an invoice are added to that week's open
//     draft. The first clean of the week creates the draft.
//   - the draft is dated the last day of the week and due invoice_due_days
//     later (Kingscliff and Coastal: Tuesday, due Wednesday).
//   - once BJ approves or sends the draft it is never touched again; a clean
//     that finishes after that starts a fresh draft.
//   - profiles.weekly_invoice_from: a completed clean from an earlier week that
//     was missed is swept onto the current draft, never anything before it.
//
// Each job becomes one line item: "[Date] — [Property] — [Guest]".
// Lines already on the draft are sent back untouched, so any edit BJ made in
// Xero survives the nightly top-up.
//
// Jobs on the invoice are stamped invoice_status='draft', xero_invoice_id,
// xero_invoice_number, invoice_raised_at. Idempotent: stamped jobs are skipped.
//
// Manual run: POST { client_id, date_from, date_to } uses that range as the week.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { isDuplicateInvoiceNumber, nextInvoiceNumber } from '../_shared/invoicing.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Retry Xero calls on 429/503 (rate limit), honouring Retry-After / backoff.
async function xeroFetch(url: string, init: RequestInit, maxRetries = 4): Promise<Response> {
  let attempt = 0;
  while (true) {
    const res = await fetch(url, init);
    if (res.status !== 429 && res.status !== 503) return res;
    if (attempt >= maxRetries) return res;
    const retryAfter = Number(res.headers.get('Retry-After'));
    const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : Math.min(1000 * 2 ** attempt, 8000);
    await new Promise((r) => setTimeout(r, waitMs));
    attempt++;
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-07-14" → "14 Jul". */
function fmtDate(iso: string): string {
  const parts = String(iso).split('-');
  if (parts.length !== 3) return String(iso);
  return `${Number(parts[2])} ${MONTHS[Number(parts[1]) - 1] || ''}`.trim();
}

/** Pull the guest name out of a job's notes when there's no guest_name column value.
 *  Handles "Hostaway turnover — NAME", "Guest: NAME", etc. */
function guestFromNotes(notes: string | null): string {
  if (!notes) return '';
  const first = notes.split('\n')[0].trim();
  let m = first.match(/(?:turnover|clean)\s+[—-]\s+(.+)$/i);
  if (m) return m[1].trim();
  m = first.match(/guest:\s*(.+)$/i);
  if (m) return m[1].trim();
  return '';
}

async function getValidToken(supabase: any) {
  const { data: tokens } = await supabase.from('xero_tokens').select('*').limit(1).single();
  if (!tokens) throw new Error('Xero not connected');

  const expiresAt = new Date(tokens.expires_at).getTime();
  if (Date.now() > expiresAt - 5 * 60 * 1000) {
    const clientId = Deno.env.get('XERO_CLIENT_ID')!;
    const clientSecret = Deno.env.get('XERO_CLIENT_SECRET')!;
    const res = await fetch('https://identity.xero.com/connect/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }),
    });
    if (!res.ok) throw new Error('Token refresh failed');
    const newTokens = await res.json();
    await supabase.from('xero_tokens').update({
      access_token: newTokens.access_token,
      refresh_token: newTokens.refresh_token,
      expires_at: new Date(Date.now() + newTokens.expires_in * 1000).toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', tokens.id);
    return { access_token: newTokens.access_token, tenant_id: tokens.tenant_id };
  }
  return { access_token: tokens.access_token, tenant_id: tokens.tenant_id };
}

/** Find or create a Xero contact by name, updating email if missing. */
async function resolveXeroContact(
  name: string,
  email: string | null,
  access_token: string,
  tenant_id: string,
): Promise<string | null> {
  const headers = {
    'Authorization': `Bearer ${access_token}`,
    'Xero-Tenant-Id': tenant_id,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };

  const searchRes = await xeroFetch(
    `https://api.xero.com/api.xro/2.0/Contacts?where=Name=="${encodeURIComponent(name)}"`,
    { headers },
  );
  const searchData = await searchRes.json();

  if (searchData?.Contacts?.length > 0) {
    const contact = searchData.Contacts[0];
    const contactId = contact.ContactID;
    // Patch email if missing
    if (email && !contact.EmailAddress) {
      await xeroFetch('https://api.xero.com/api.xro/2.0/Contacts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ Contacts: [{ ContactID: contactId, EmailAddress: email }] }),
      });
    }
    return contactId;
  }

  const newContact: any = { Name: name };
  if (email) newContact.EmailAddress = email;
  const createRes = await xeroFetch('https://api.xero.com/api.xro/2.0/Contacts', {
    method: 'POST',
    headers,
    body: JSON.stringify({ Contacts: [newContact] }),
  });
  const createData = await createRes.json();
  return createData?.Contacts?.[0]?.ContactID || null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Today's calendar date on the Gold Coast (AEST, UTC+10, no DST), as a UTC-midnight Date. */
function goldCoastToday(now = new Date()): Date {
  const aest = new Date(now.getTime() + 10 * 60 * 60 * 1000);
  return new Date(Date.UTC(aest.getUTCFullYear(), aest.getUTCMonth(), aest.getUTCDate()));
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } },
  );

  let body: any = {};
  try { body = await req.json(); } catch { /* empty body is fine */ }

  // A manual run passes { client_id, date_from, date_to } and bypasses the
  // invoice-day check.
  const manual = Boolean(body.date_from && body.date_to);
  const today = goldCoastToday();
  console.log(`Weekly invoice run ${ymd(today)} (${manual ? `manual ${body.date_from} to ${body.date_to}` : 'scheduled'})`);

  try {
    // 1. Find all weekly-invoice clients (or just the one passed in body)
    let clientQuery = supabase.from('profiles').select('id, full_name, invoice_name, email, invoice_week_ends_on, weekly_invoice_from, invoice_due_days').eq('weekly_invoice', true);
    if (body.client_id) clientQuery = clientQuery.eq('id', body.client_id);
    const { data: clients, error: clientErr } = await clientQuery;
    if (clientErr) throw clientErr;
    if (!clients?.length) {
      return new Response(JSON.stringify({ ok: true, message: 'No weekly-invoice clients found' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { access_token, tenant_id } = await getValidToken(supabase);

    const results: any[] = [];

    for (const client of clients) {
      try {
        // The client's week: the one ending on their week-end day, today or later.
        const endsOn = Number.isInteger(client.invoice_week_ends_on) ? client.invoice_week_ends_on : 0;
        const daysToEnd = (endsOn - today.getUTCDay() + 7) % 7;
        const weekEnd: string = manual ? body.date_to : ymd(addDays(today, daysToEnd));
        const weekStart: string = manual ? body.date_from : ymd(addDays(today, daysToEnd - 6));
        // Late finishers from earlier weeks, never before the client's start date.
        const sweepFrom: string = manual ? weekStart : (client.weekly_invoice_from || weekStart);
        if (sweepFrom > weekEnd) {
          results.push({ client_id: client.id, client_name: client.full_name, skipped: true, reason: `Weekly invoicing starts ${sweepFrom}` });
          continue;
        }

        const { data: cpLinks } = await supabase
          .from('client_properties')
          .select('property_id')
          .eq('client_id', client.id);
        const propertyIds = (cpLinks || []).map((l: any) => l.property_id).filter(Boolean);
        if (!propertyIds.length) {
          results.push({ client_id: client.id, client_name: client.full_name, skipped: true, reason: 'No properties linked' });
          continue;
        }

        // Completed cleans not on any invoice yet.
        const { data: jobs, error: jobsErr } = await supabase
          .from('jobs')
          .select('id, scheduled_date, price_ex_gst, price_inc_gst, guest_name, notes, properties:property_id(property_name, billing_email)')
          .eq('status', 'completed')
          .is('xero_invoice_id', null)
          .in('property_id', propertyIds)
          .gte('scheduled_date', sweepFrom)
          .lte('scheduled_date', weekEnd)
          .order('scheduled_date', { ascending: true });
        if (jobsErr) throw jobsErr;
        if (!jobs?.length) {
          results.push({ client_id: client.id, client_name: client.full_name, skipped: true, reason: 'No new completed cleans' });
          continue;
        }

        const newLines = jobs.map((job: any) => {
          const prop: any = job.properties || {};
          const ex = Number(job.price_ex_gst) || Number(job.price_inc_gst) / 1.1 || 0;
          const guest = (job.guest_name || guestFromNotes(job.notes) || '').trim();
          const description = [fmtDate(job.scheduled_date), prop.property_name || 'Property', guest]
            .filter(Boolean)
            .join(' — ');
          return { Description: description, Quantity: 1, UnitAmount: ex.toFixed(2), AccountCode: '200', TaxType: 'OUTPUT' };
        });
        if (newLines.every((l: any) => Number(l.UnitAmount) <= 0)) {
          results.push({ client_id: client.id, client_name: client.full_name, skipped: true, reason: 'All new cleans have $0 price' });
          continue;
        }

        const xeroHeaders = {
          'Authorization': `Bearer ${access_token}`,
          'Xero-Tenant-Id': tenant_id,
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        };

        // This week's open draft, if there is one: an invoice already stamped on
        // one of this client's cleans this week that is still DRAFT in Xero and
        // is not a single-clean invoice ("Job ..." reference).
        // Only cleans dated inside THIS week count: last week's draft is still
        // DRAFT on invoice day (Wednesday) until BJ sends it, and must never be
        // topped up with the new week's cleans (16 Dec 2026: #1132 got 8 days).
        const { data: stamped } = await supabase
          .from('jobs')
          .select('xero_invoice_id, scheduled_date')
          .in('property_id', propertyIds)
          .gte('scheduled_date', weekStart)
          .lte('scheduled_date', weekEnd)
          .eq('invoice_status', 'draft')
          .not('xero_invoice_id', 'is', null)
          .order('scheduled_date', { ascending: false });
        let openDraft: any = null;
        for (const id of [...new Set((stamped || []).map((r: any) => String(r.xero_invoice_id)))]) {
          const r = await xeroFetch(`https://api.xero.com/api.xro/2.0/Invoices/${id}`, { headers: xeroHeaders });
          if (!r.ok) continue;
          const inv = (await r.json())?.Invoices?.[0];
          if (inv?.Status === 'DRAFT' && !String(inv.Reference || '').startsWith('Job ')) { openDraft = inv; break; }
        }

        // Reference: the week, unless a swept late clean starts earlier.
        let earliest = jobs[0].scheduled_date as string;
        if (openDraft) {
          const { data: onDraft } = await supabase
            .from('jobs').select('scheduled_date').eq('xero_invoice_id', openDraft.InvoiceID)
            .order('scheduled_date', { ascending: true }).limit(1);
          if (onDraft?.[0]?.scheduled_date && onDraft[0].scheduled_date < earliest) earliest = onDraft[0].scheduled_date;
        }
        const reference = earliest < weekStart
          ? `Cleans ${fmtDate(earliest)} to ${fmtDate(weekEnd)}`
          : `Week ${fmtDate(weekStart)} to ${fmtDate(weekEnd)}`;

        let xeroInvoiceId: string;
        let invoiceNumber: string;
        let subTotal: number;

        if (openDraft) {
          // Top up: existing lines go back exactly as Xero has them.
          const upd = await xeroFetch('https://api.xero.com/api.xro/2.0/Invoices', {
            method: 'POST',
            headers: xeroHeaders,
            body: JSON.stringify({ Invoices: [{
              InvoiceID: openDraft.InvoiceID,
              Reference: reference,
              LineItems: [...(openDraft.LineItems || []), ...newLines],
            }] }),
          });
          const updText = await upd.text();
          if (!upd.ok) throw new Error(`Xero draft update failed [${upd.status}]: ${updText}`);
          const inv = JSON.parse(updText)?.Invoices?.[0];
          xeroInvoiceId = openDraft.InvoiceID;
          invoiceNumber = openDraft.InvoiceNumber;
          subTotal = Number(inv?.SubTotal) || 0;
        } else {
          const billingEmail = (jobs[0] as any)?.properties?.billing_email || client.email || null;
          const contactId = await resolveXeroContact(
            client.invoice_name?.trim() || client.full_name || 'Client',
            billingEmail,
            access_token,
            tenant_id,
          );
          const dueDays = Number.isInteger(client.invoice_due_days) && client.invoice_due_days >= 0 ? client.invoice_due_days : 7;
          // Dated the last day of the week, so it reads the same whichever day
          // the first clean finished.
          const invoiceDate = manual ? weekEnd : (weekEnd < ymd(today) ? ymd(today) : weekEnd);
          invoiceNumber = await nextInvoiceNumber(supabase);
          const invoiceBody: any = {
            Type: 'ACCREC',
            InvoiceNumber: invoiceNumber,
            Reference: reference,
            Date: invoiceDate,
            DueDate: ymd(addDays(new Date(invoiceDate + 'T00:00:00Z'), dueDays)),
            Status: 'DRAFT',
            CurrencyCode: 'AUD',
            LineAmountTypes: 'Exclusive',
            LineItems: newLines,
          };
          if (contactId) invoiceBody.Contact = { ContactID: contactId };

          // A number typed into Xero by hand can collide. Take the next one and retry.
          let invRes!: Response;
          let invText = '';
          for (let attempt = 0; ; attempt++) {
            invRes = await xeroFetch('https://api.xero.com/api.xro/2.0/Invoices', {
              method: 'POST',
              headers: xeroHeaders,
              body: JSON.stringify({ Invoices: [invoiceBody] }),
            });
            invText = await invRes.text();
            if (attempt < 5 && isDuplicateInvoiceNumber(invRes.status, invText)) {
              invoiceNumber = await nextInvoiceNumber(supabase);
              invoiceBody.InvoiceNumber = invoiceNumber;
              continue;
            }
            break;
          }
          if (!invRes.ok) throw new Error(`Xero invoice creation failed [${invRes.status}]: ${invText}`);
          const inv = JSON.parse(invText)?.Invoices?.[0];
          if (!inv?.InvoiceID) throw new Error('No InvoiceID returned from Xero');
          xeroInvoiceId = inv.InvoiceID;
          subTotal = Number(inv.SubTotal) || 0;
        }

        const jobIds = jobs.map((j: any) => j.id);
        const { error: stampErr } = await supabase
          .from('jobs')
          .update({
            xero_invoice_id: xeroInvoiceId,
            xero_invoice_number: invoiceNumber,
            invoice_status: 'draft',
            invoice_raised_at: new Date().toISOString(),
          })
          .in('id', jobIds);
        if (stampErr) throw new Error(`Invoice ${invoiceNumber} saved in Xero but the cleans were not marked: ${stampErr.message}`);
        // Every clean on the invoice carries the invoice total, as before.
        await supabase.from('jobs').update({ invoice_amount: subTotal }).eq('xero_invoice_id', xeroInvoiceId);

        results.push({
          client_id: client.id,
          client_name: client.full_name,
          invoice_number: invoiceNumber,
          xero_invoice_id: xeroInvoiceId,
          action: openDraft ? 'added_to_draft' : 'created_draft',
          cleans_added: jobIds.length,
          invoice_total_ex_gst: subTotal.toFixed(2),
          week: `${weekStart} to ${weekEnd}`,
        });
        console.log(`${openDraft ? 'Added to' : 'Created'} weekly draft ${invoiceNumber} for ${client.full_name}: +${jobIds.length} cleans, $${subTotal.toFixed(2)} ex GST`);
      } catch (clientErr: any) {
        console.error(`Failed for client ${client.full_name}:`, clientErr.message);
        results.push({ client_id: client.id, client_name: client.full_name, error: clientErr.message });
      }
    }

    return new Response(JSON.stringify({ ok: true, results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (err: any) {
    console.error('xero-weekly-batch-invoice error:', err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
