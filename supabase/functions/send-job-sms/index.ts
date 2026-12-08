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
    const { job_id, to, message } = body;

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

    const cleanerIds = [job.cleaner_1_id, job.cleaner_2_id, job.cleaner_3_id, job.cleaner_4_id].filter(Boolean);
    if (cleanerIds.length === 0) {
      return new Response(JSON.stringify({ error: 'No cleaners assigned' }), { status: 400, headers: corsHeaders });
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

      const smsResult = await sendTwilioSms(formatAuPhone(profile.phone), message);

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
