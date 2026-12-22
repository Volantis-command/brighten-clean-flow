// ── OUTGOING TEXTS: STAFF ON, CLIENTS OFF ───────────────────────────────────
// 8 Dec 2026, BJ: "stop all messages". Every Twilio send was swallowed.
// 14 Dec: cleaner job-offer texts back on.
// 23 Dec, BJ: "we need to bring back texts for staff".
//
// This guard replaces the per-function shim in the functions that text staff.
// A POST to Twilio's Messages API goes through only when the number it is going
// to belongs to an active staff member (public.is_staff_phone: admin, head
// cleaner or cleaner, not locked out). Clients stay blocked. The office alert
// line (ADMIN_PHONE) stays blocked too: those are alerts, not staff texts.
//
// Switches (project secrets, no redeploy needed):
//   STAFF_SMS=off     staff texts off again
//   SMS_ENABLED=true  everything on, clients included (only with BJ's say-so)
//
// The bot (jess-first-touch, jess-reply, twilio-inbound-sms auto replies) and
// the office-alert functions do not use this guard and stay fully blocked.

type GateOptions = {
  // The manual text box: tell the person it did not send instead of faking it.
  manualBox?: boolean;
  // A function-specific exception that is always allowed.
  alsoAllow?: () => boolean;
};

const digits = (v: string | null | undefined) => (v || "").replace(/\D/g, "");

function readTo(body: unknown): string | null {
  try {
    if (typeof body === "string") return new URLSearchParams(body).get("To");
    if (body instanceof URLSearchParams) return body.get("To");
    if (body instanceof FormData) return (body.get("To") as string) || null;
  } catch { /* unreadable body: treat as unknown recipient, so blocked */ }
  return null;
}

export function installSmsGate(opts: GateOptions = {}) {
  const realFetch = globalThis.fetch;

  const isStaff = async (to: string): Promise<boolean> => {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return false;
    try {
      const res = await realFetch(`${url}/rest/v1/rpc/is_staff_phone`, {
        method: "POST",
        headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ p_phone: to }),
      });
      return res.ok && (await res.json()) === true;
    } catch {
      return false; // when in doubt, do not text
    }
  };

  globalThis.fetch = async (input: Request | URL | string, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const isText = method === "POST" && url.includes("api.twilio.com") && url.includes("/Messages");
    if (!isText || Deno.env.get("SMS_ENABLED") === "true") return realFetch(input, init);
    if (opts.alsoAllow?.()) return realFetch(input, init);

    const to = readTo(init?.body);
    const office = digits(Deno.env.get("ADMIN_PHONE")).slice(-9);
    const toDigits = digits(to).slice(-9);
    const staffOn = Deno.env.get("STAFF_SMS") !== "off";
    if (to && staffOn && toDigits.length === 9 && toDigits !== office && (await isStaff(to))) {
      return realFetch(input, init);
    }

    console.log("[SMS OFF] text not sent: recipient is not staff");
    if (opts.manualBox) {
      return new Response(
        JSON.stringify({ message: "Texts to clients are switched off. Only staff can be texted right now. Nothing was sent.", code: "SMS_DISABLED" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ sid: "SMS_DISABLED", status: "blocked" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
}
