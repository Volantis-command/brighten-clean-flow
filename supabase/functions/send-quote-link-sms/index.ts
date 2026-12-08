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

function formatAuPhone(phone: string): string {
  let cleaned = phone.replace(/[\s\-()]/g, '');
  if (cleaned.startsWith('+61')) return cleaned;
  if (cleaned.startsWith('61') && cleaned.length >= 11) return '+' + cleaned;
  if (cleaned.startsWith('0')) return '+61' + cleaned.slice(1);
  return '+61' + cleaned;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { phone, form_type } = await req.json();

    if (!phone || !form_type) {
      return new Response(JSON.stringify({ error: 'phone and form_type are required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const formattedPhone = formatAuPhone(phone);
    const appUrl = 'https://app.brightly.cleaning';

    let message: string;
    if (form_type === 'residential') {
      message = `Hi 👋 It's Brightly Cleaning. Get your instant quote here: ${appUrl}/residential-quote — We'll confirm your price within 24 hours.`;
    } else if (form_type === 'airbnb') {
      message = `Hi 👋 It's Brightly. Set up your short-stay property here: ${appUrl}/airbnb — Photo verified after every clean.`;
    } else {
      return new Response(JSON.stringify({ error: 'Invalid form_type' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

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
      body: new URLSearchParams({ To: formattedPhone, From: fromNumber, Body: message }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.message || 'Twilio error');
    }

    return new Response(JSON.stringify({ success: true, sid: data.sid }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
