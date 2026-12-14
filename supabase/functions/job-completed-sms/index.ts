// ── ALL OUTGOING TEXTS ARE OFF (BJ, 8 Dec 2026: "stop all messages") ──────────
// Any POST to Twilio's Messages API from this function is swallowed and logged,
// and the caller is told it worked so the rest of the flow carries on. Login
// codes (request-login-otp, request-quote-otp, request-linen-otp,
// client-magic-login, send-staff-magic-link) are NOT blocked, so nobody is
// locked out. To turn texts back on, only with BJ's say-so: set the secret
// SMS_ENABLED=true for the project. No redeploy needed.
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input: Request | URL | string, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (Deno.env.get('SMS_ENABLED') !== 'true' && method === 'POST' && url.includes('api.twilio.com') && url.includes('/Messages')) {
      console.log('[SMS OFF] text not sent');
      return Promise.resolve(new Response(JSON.stringify({ sid: 'SMS_DISABLED', status: 'blocked' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return realFetch(input, init);
  };
}

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const APP_URL = 'https://app.brightly.cleaning';

function formatAuPhone(phone: string): string {
  let cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+61')) return cleaned;
  if (cleaned.startsWith('61') && cleaned.length >= 11) return '+' + cleaned;
  if (cleaned.startsWith('0')) return '+61' + cleaned.slice(1);
  return '+61' + cleaned;
}

async function sendTwilioSms(to: string, body: string): Promise<{ success: boolean; error?: string }> {
  const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID')!;
  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN')!;
  const fromNumber = Deno.env.get('TWILIO_PHONE_NUMBER')!;

  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const credentials = btoa(`${accountSid}:${authToken}`);

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: fromNumber, Body: body }),
  });

  const data = await res.json();
  if (!res.ok) {
    console.error('Twilio error:', JSON.stringify(data));
    return { success: false, error: data.message || 'SMS failed' };
  }
  return { success: true };
}

function addWeeksToDate(dateStr: string, weeks: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + weeks * 7);
  return d.toISOString().split('T')[0];
}

function formatDateNice(dateStr: string): string {
  try {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });
  } catch {
    return dateStr;
  }
}

/** Calendar months, so a monthly clean on the 4th stays on the 4th. */
function addMonthsToDate(dateStr: string, months: number): string {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const raw = await req.text();
    const body = raw ? JSON.parse(raw) : {};
    const { job_id } = body;
    if (!job_id) {
      return new Response(JSON.stringify({ error: 'Missing job_id' }), { status: 400, headers: corsHeaders });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // Fetch job with property
    const { data: job, error: jobErr } = await supabase
      .from('jobs')
      .select('*, properties(property_name, address, suburb, client_name)')
      .eq('id', job_id)
      .single();

    if (jobErr || !job) {
      console.error('[job-completed-sms] Job not found:', jobErr);
      return new Response(JSON.stringify({ error: 'Job not found' }), { status: 404, headers: corsHeaders });
    }

    const property = (job as any).properties;
    const results: any[] = [];

    // ── Next clean in the series ──────────────────────────────────────────
    // This runs FIRST and on its own. It used to sit below the client lookup
    // and the phone check, both of which return early, so a property with no
    // client link or a client with no mobile silently never got another clean
    // (Joy lost her fortnightly exactly that way). Nothing about creating the
    // next clean needs a phone number.
    //
    // The nightly recurring-top-up function is now the belt to this brace: even
    // if this never fires, the series is refilled within 24 hours.
    const isRecurring = !!job.series_id;
    let nextDateStr = '';

    if (isRecurring && job.series_id && job.status === 'completed') {
      const { data: series } = await supabase
        .from('job_series')
        .select('*')
        .eq('id', job.series_id)
        .single();

      if (series) {
        const intervalWeeks = series.interval_weeks || 1;
        // Monthly keeps the date, not a 28 day drift.
        nextDateStr = (String(series.frequency).toLowerCase() === 'monthly' && intervalWeeks === 4)
          ? addMonthsToDate(job.scheduled_date, 1)
          : addWeeksToDate(job.scheduled_date, intervalWeeks);

        const withinRange = !series.end_date || nextDateStr <= series.end_date;

        if (withinRange) {
          // Any existing clean on that date counts, cancelled ones included, so
          // a date somebody deliberately cancelled is not quietly recreated.
          const { data: existingNext } = await supabase
            .from('jobs')
            .select('id')
            .eq('property_id', job.property_id!)
            .eq('scheduled_date', nextDateStr)
            .eq('series_id', job.series_id)
            .limit(1);

          if (!existingNext?.length) {
            const { error: insertErr } = await supabase.from('jobs').insert({
              property_id: job.property_id,
              scheduled_date: nextDateStr,
              scheduled_time: job.scheduled_time,
              estimated_duration: job.estimated_duration,
              cleaner_1_id: job.cleaner_1_id,
              cleaner_2_id: job.cleaner_2_id,
              cleaner_3_id: job.cleaner_3_id,
              cleaner_4_id: job.cleaner_4_id,
              // Every cleaner accepts every job (BJ, 14 Dec 2026). The next clean
              // starts yellow; the database also refuses green without accepts.
              status: job.cleaner_1_id ? 'awaiting_cleaner_acceptance' : 'pending_cleaner',
              series_id: job.series_id,
              frequency: series.frequency,
              recurring_parent_id: job.id,
              approval_status: 'approved',
              price_ex_gst: job.price_ex_gst,
              price_inc_gst: job.price_inc_gst,
              notes: job.notes,
              source: 'recurring',
            });

            if (insertErr) {
              // Silence here is what killed series before. Tell someone.
              console.error('[job-completed-sms] Failed to create next recurring job:', insertErr);
              const { data: admins } = await supabase.from('user_roles').select('user_id').eq('role', 'admin');
              if (admins?.length) {
                await supabase.from('notifications').insert(admins.map(({ user_id }: any) => ({
                  user_id,
                  title: 'Next recurring clean could not be booked',
                  message: `${property?.property_name || 'A property'} on ${nextDateStr}: ${insertErr.message}. Tonight's top up will retry.`,
                  type: 'recurring_attention',
                  event_type: 'recurring_attention',
                  tier: 'important',
                  link: '/schedule',
                  read: false,
                  metadata: { job_id: job.id, series_id: job.series_id, next_date: nextDateStr },
                })));
              }
            } else {
              console.log(`[job-completed-sms] Created next recurring job for ${nextDateStr}`);
              results.push({ type: 'recurring_job_created', date: nextDateStr });
            }
          }
        }
      }
    }


    // Find client via client_properties
    const { data: clientProps } = await supabase
      .from('client_properties')
      .select('client_id, portal_token')
      .eq('property_id', job.property_id!)
      .limit(1);

    if (!clientProps?.length) {
      console.log('[job-completed-sms] No client_properties found for property');
      return new Response(JSON.stringify({ success: true, results: [] }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { data: clientProfile } = await supabase
      .from('profiles')
      .select('full_name, phone')
      .eq('id', clientProps[0].client_id)
      .single();

    if (!clientProfile?.phone) {
      console.log('[job-completed-sms] No client phone found');
      return new Response(JSON.stringify({ success: true, results: [] }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const firstName = (clientProfile.full_name || 'there').split(' ')[0];
    const portalToken = clientProps[0].portal_token || '';
    const propertyAddress = [property?.address, property?.suburb].filter(Boolean).join(', ') || property?.property_name || 'your property';

    // No SMS. Brendan's call (7 Sep 2026): clients get no message after a
    // clean. Airbnb hosts are messaged by guest-ready-sms, not here.
    results.push({ type: 'completion_sms', status: 'disabled' });

    return new Response(JSON.stringify({ success: true, results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[job-completed-sms] Error:', err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
