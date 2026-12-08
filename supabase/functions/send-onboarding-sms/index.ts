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
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const { client_id } = await req.json();
    if (!client_id) {
      return new Response(JSON.stringify({ error: 'Missing client_id' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('id, full_name, phone')
      .eq('id', client_id)
      .single();

    if (profileErr || !profile) {
      return new Response(JSON.stringify({ error: 'Client not found' }), {
        status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!profile.phone) {
      return new Response(JSON.stringify({ error: 'No phone number on file. Please edit the client and add a mobile number first.' }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const token = client_id;

    // Ensure a client_properties row exists with onboard_token set
    const { data: existing } = await supabase
      .from('client_properties')
      .select('id, onboard_used')
      .eq('client_id', client_id)
      .limit(1)
      .maybeSingle();

    if (existing) {
      // Only reset onboard_used if it hasn't been used yet
      const updateData: any = {
        onboard_token: token,
        onboarding_sent_at: new Date().toISOString(),
      };
      if (!existing.onboard_used) {
        updateData.onboard_used = false;
      }
      await supabase
        .from('client_properties')
        .update(updateData)
        .eq('id', existing.id);
    } else {
      // Create a placeholder client_properties row (no property yet — client will fill it in)
      // We need a property_id — create a placeholder property
      const { data: prop } = await supabase
        .from('properties')
        .insert({
          property_name: profile.full_name || 'New Client Property',
          client_name: profile.full_name,
          status: 'onboarding',
        })
        .select('id')
        .single();

      if (prop) {
        await supabase.from('client_properties').insert({
          client_id,
          property_id: prop.id,
          onboard_token: token,
          onboard_used: false,
          onboarding_sent_at: new Date().toISOString(),
        });
      }
    }

    const onboardUrl = `https://app.brightly.cleaning/quote`;
    const firstName = (profile.full_name || 'there').split(' ')[0];
    const smsBody = `Hi ${firstName}, welcome to Brightly Cleaning! Please tell us about your property here — it only takes a few minutes: ${onboardUrl}`;

    const accountSid = Deno.env.get('TWILIO_ACCOUNT_SID');
    const authToken = Deno.env.get('TWILIO_AUTH_TOKEN');
    const fromNumber = Deno.env.get('TWILIO_PHONE_NUMBER');

    if (!accountSid || !authToken || !fromNumber) {
      return new Response(JSON.stringify({ error: 'Twilio credentials not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER in secrets.' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const toFormatted = formatAuPhone(profile.phone);
    const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
    const credentials = btoa(`${accountSid}:${authToken}`);

    const smsRes = await fetch(twilioUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: toFormatted, From: fromNumber, Body: smsBody }),
    });

    const smsData = await smsRes.json();
    if (!smsRes.ok) {
      console.error('Twilio error:', JSON.stringify(smsData));
      return new Response(JSON.stringify({ error: `SMS failed: ${smsData.message || JSON.stringify(smsData)}` }), {
        status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ 
      success: true, 
      name: profile.full_name,
      sid: smsData.sid,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('send-onboarding-sms error:', err);
    return new Response(JSON.stringify({ error: (err as Error).message }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
