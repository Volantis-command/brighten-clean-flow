// ── OUTGOING TEXTS ARE OFF (BJ, 8 Dec 2026: "stop all messages") ─────────────
// Any POST to Twilio's Messages API from this function is swallowed and logged,
// and the caller is told it worked so the rest of the flow carries on.
//
// ONE EXCEPTION (BJ, 14 Dec 2026: "put text messages back on for cleaners
// only, the texts they get when they get a clean booked"): the job-offer text
// to the cleaners on a job ({ job_id } mode, below) is allowed through.
// Everything else here stays blocked, including direct { to, message } texts,
// which go to clients and the office. Kill switch for the cleaner text: set
// the secret CLEANER_JOB_SMS=off. Everything on again: SMS_ENABLED=true
// (only with BJ's say-so).
let cleanerOfferInFlight = false;
{
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input: Request | URL | string, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const isText = method === 'POST' && url.includes('api.twilio.com') && url.includes('/Messages');
    const cleanerOfferAllowed = cleanerOfferInFlight && Deno.env.get('CLEANER_JOB_SMS') !== 'off';
    if (isText && Deno.env.get('SMS_ENABLED') !== 'true' && !cleanerOfferAllowed) {
      console.log('[SMS OFF] text not sent');
      return Promise.resolve(new Response(JSON.stringify({ sid: 'SMS_DISABLED', status: 'blocked' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return realFetch(input, init);
  };
}

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-brightly-secret',
};

function formatAuPhone(phone: string): string {
  let cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+61')) return cleaned;
  if (cleaned.startsWith('61') && cleaned.length >= 11) return '+' + cleaned;
  if (cleaned.startsWith('0')) return '+61' + cleaned.slice(1);
  return '+61' + cleaned;
}

async function sendTwilioSms(to: string, body: string): Promise<{ success: boolean; sid?: string; error?: string }> {
  const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID')!;
  const authToken = Deno.env.get('TWILIO_AUTH_TOKEN')!;
  const fromNumber = Deno.env.get('TWILIO_PHONE_NUMBER')!;

  const url = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const credentials = btoa(`${accountSid}:${authToken}`);

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: fromNumber, Body: body }),
  });

  const data = await res.json();
  if (!res.ok) {
    console.error('Twilio error:', JSON.stringify(data));
    return { success: false, error: data.message || 'SMS failed' };
  }
  return { success: true, sid: data.sid };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  // Health check / smoke test ping (still public — no SMS spend possible)
  if (req.method === 'GET') {
    return new Response(JSON.stringify({ ok: true, function: 'send-job-sms' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Shared-secret check. Fails open if SEND_JOB_SMS_SECRET is unset (rollout
  // window — see src/lib/sendJobSms.ts for the full story). Once the env var
  // is set on this function, calls without a matching x-brightly-secret
  // header are rejected before any Twilio cost is incurred.
  const requiredSecret = Deno.env.get('SEND_JOB_SMS_SECRET');
  if (requiredSecret) {
    const providedSecret = req.headers.get('x-brightly-secret');
    if (providedSecret !== requiredSecret) {
      console.warn('send-job-sms: rejected request with missing/invalid secret');
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
  }

  try {
    const raw = await req.text();
    if (!raw) {
      return new Response(JSON.stringify({ ok: true, ping: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const body = JSON.parse(raw);
    const { job_id, to, message, cleaner_ids } = body as {
      job_id?: string; to?: string; message?: string; cleaner_ids?: string[];
    };

    // Direct SMS mode: send a custom message to a specific number
    if (to && message) {
      let recipient = to;
      // If "ADMIN", look up the ADMIN_PHONE secret
      if (to === 'ADMIN') {
        const adminPhone = Deno.env.get('ADMIN_PHONE');
        if (!adminPhone) {
          return new Response(JSON.stringify({ success: false, error: 'ADMIN_PHONE not configured' }), {
            status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        recipient = adminPhone;
      }
      const smsResult = await sendTwilioSms(formatAuPhone(recipient), message);
      return new Response(JSON.stringify(smsResult), {
        status: smsResult.success ? 200 : 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!job_id) {
      return new Response(JSON.stringify({ error: 'Missing job_id' }), { status: 400, headers: corsHeaders });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    );

    // Fetch job with property
    const { data: job, error: jobErr } = await supabase
      .from('jobs')
      .select('*, properties(property_name, suburb)')
      .eq('id', job_id)
      .single();

    if (jobErr || !job) {
      return new Response(JSON.stringify({ error: 'Job not found' }), { status: 404, headers: corsHeaders });
    }

    // An offer only makes sense for a clean that has not started. Finishing a
    // clean used to call this too, which would text the cleaners "you have a
    // new job" for the clean they just did.
    if (['in_progress', 'completed', 'cancelled'].includes(job.status)) {
      return new Response(JSON.stringify({ success: true, results: [], skipped: `job is ${job.status}` }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let cleanerIds: string[] = [job.cleaner_1_id, job.cleaner_2_id, job.cleaner_3_id, job.cleaner_4_id].filter(Boolean);
    if (cleanerIds.length === 0) {
      return new Response(JSON.stringify({ error: 'No cleaners assigned' }), { status: 400, headers: corsHeaders });
    }
    // Only the cleaners the caller names (the ones just added), when given.
    if (Array.isArray(cleaner_ids)) {
      cleanerIds = cleanerIds.filter((id) => cleaner_ids.includes(id));
    }
    // Never re-offer a clean someone has already accepted, and never reset
    // their acceptance back to pending.
    const { data: accepted } = await supabase
      .from('job_acceptances')
      .select('cleaner_id')
      .eq('job_id', job_id)
      .eq('acceptance_status', 'accepted');
    const acceptedIds = new Set((accepted || []).map((r: any) => r.cleaner_id));
    cleanerIds = cleanerIds.filter((id) => !acceptedIds.has(id));
    if (cleanerIds.length === 0) {
      return new Response(JSON.stringify({ success: true, results: [] }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Fetch cleaner profiles
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, full_name, phone')
      .in('id', cleanerIds);

    const property = job.properties as any;
    const propName = property?.property_name || 'a property';
    const suburb = property?.suburb || '';

    // Format date nicely
    const dateStr = job.scheduled_date;
    const timeStr = job.scheduled_time?.slice(0, 5) || '';
    let formattedDate = dateStr;
    try {
      const d = new Date(dateStr + 'T00:00:00');
      formattedDate = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    } catch { /* use raw */ }

    const results: Array<{ cleaner_id: string; status: string; error?: string }> = [];

    for (const profile of (profiles || [])) {
      const firstName = (profile.full_name || 'Team member').split(' ')[0];

      if (!profile.phone) {
        // Create acceptance record with no SMS
        await supabase.from('job_acceptances').upsert({
          job_id,
          cleaner_id: profile.id,
          acceptance_status: 'no_phone',
        }, { onConflict: 'job_id,cleaner_id' });

        results.push({ cleaner_id: profile.id, status: 'no_phone' });
        continue;
      }

      const message = `Hi ${firstName}, you have a new Brightly job:\n\n📅 ${formattedDate} at ${timeStr}\n📍 ${propName}, ${suburb}\n\nReply YES to accept or NO to decline.\n\n— Brightly Cleaning\n📞 0418 878 707`;

      cleanerOfferInFlight = true;
      let smsResult: { success: boolean; sid?: string; error?: string };
      try {
        smsResult = await sendTwilioSms(formatAuPhone(profile.phone), message);
      } finally {
        cleanerOfferInFlight = false;
      }

      // Upsert acceptance record
      await supabase.from('job_acceptances').upsert({
        job_id,
        cleaner_id: profile.id,
        acceptance_status: 'pending',
        sms_sent_at: new Date().toISOString(),
      }, { onConflict: 'job_id,cleaner_id' });

      results.push({
        cleaner_id: profile.id,
        status: smsResult.success ? 'sent' : 'failed',
        error: smsResult.error,
      });
    }

    return new Response(JSON.stringify({ success: true, results }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('send-job-sms error:', err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
