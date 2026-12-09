import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { format, differenceInMinutes } from "date-fns";
import { CheckCircle2, Minus, X, Printer, AlertTriangle, ArrowLeft } from "lucide-react";
import { Logo } from '@/components/Logo';
import { buildChecklist, RETIRED_LABELS } from '@/lib/cleanChecklist';
import ClientFeedbackForm from '@/components/client-feedback/ClientFeedbackForm';
import { jobCleanerIds } from '@/lib/jobCleaners';

// The guided flow stores each answer's wording alongside it, but cleans done
// before that change only have the item key. Harvest the real question text
// (and the canonical room order) from a "maximal" checklist once — labels and
// ordering don't depend on the property, only which items appear do.
// Retired questions first, so the live wording wins for any key still asked.
const GUIDED_LABELS: Record<string, string> = { ...RETIRED_LABELS };
const GUIDED_ORDER: string[] = [];
{
  const maximal = buildChecklist(
    { bedrooms: 4, bathrooms: 4, has_outdoor_area: true, has_pool: true, has_oven: true,
      has_glass_screens: true, linen_required: true },
    'Airbnb Turnover',
  );
  for (const a of maximal) {
    const base = a.id.replace(/_\d+$/, '');
    if (!GUIDED_ORDER.includes(base)) GUIDED_ORDER.push(base);
    for (const i of a.items) GUIDED_LABELS[`${base}.${i.key}`] = i.label;
  }
}

interface ReportData {
  job: any;
  property: any;
  cleaners: any[];
  checklistItems: any[];
  completions: any[];
  restockingItems: any[];
  restockingCompletions: any[];
  photos: any[];
  audit: any | null;
  issues: any[];
}

export default function CleanReportPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [data, setData] = useState<ReportData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  // Cleaners open reports too. The feedback box is the client's voice, so
  // hide it from them (the database refuses a cleaner's note regardless).
  // Not useAuth(): this public page sits outside AuthProvider and would crash.
  const [viewerIsCleaner, setViewerIsCleaner] = useState(false);
  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) return;
      const { data: roles } = await supabase.from('user_roles').select('role').eq('user_id', session.user.id);
      const r = (roles || []).map((x: any) => x.role);
      setViewerIsCleaner(r.includes('cleaner') && !r.includes('admin') && !r.includes('head_cleaner'));
    })().catch(() => {});
  }, []);

  useEffect(() => {
    if (!token) { setNotFound(true); setLoading(false); return; }

    (async () => {
      const { data: job } = await supabase
        .from("jobs")
        .select("*, properties(property_name, address, suburb, client_type)")
        .eq("report_token", token)
        .maybeSingle();

      if (!job) { setNotFound(true); setLoading(false); return; }

      const property = (job as any).properties;
      const cleanerIds = jobCleanerIds(job);
      const { data: cleaners } = cleanerIds.length
        ? await supabase.from("profiles").select("full_name").in("id", cleanerIds)
        : { data: [] };

      const { data: checklistItems } = await supabase
        .from("property_sop_items")
        .select("*")
        .eq("property_id", job.property_id!)
        .eq("active", true)
        .order("room")
        .order("sort_order");

      const { data: completions } = await supabase
        .from("job_checklist_completions")
        .select("*")
        .eq("job_id", job.id);

      const { data: restockingItems } = await supabase
        .from("property_restocking_items")
        .select("*")
        .eq("property_id", job.property_id!)
        .eq("active", true)
        .order("sort_order");

      const { data: restockingCompletions } = await supabase
        .from("job_restocking_completions")
        .select("*")
        .eq("job_id", job.id);

      const { data: photos } = await supabase
        .from("job_photos")
        .select("*")
        .eq("job_id", job.id)
        .order("room_label");

      // QC audit + issues are part of the completion record the
      // client expects to see in the report.
      const { data: audit } = await supabase
        .from("qc_audits")
        .select("*")
        .eq("job_id", job.id)
        .maybeSingle();

      const { data: issues } = await supabase
        .from("property_issues")
        .select("*")
        .eq("job_id", job.id);

      setData({
        job,
        property,
        cleaners: cleaners || [],
        checklistItems: checklistItems || [],
        completions: completions || [],
        restockingItems: restockingItems || [],
        restockingCompletions: restockingCompletions || [],
        photos: photos || [],
        audit: audit || null,
        issues: issues || [],
      });
      setLoading(false);
    })();
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <p className="text-muted-foreground animate-pulse">Loading report…</p>
      </div>
    );
  }

  if (notFound || !data) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-background px-6 text-center">
        <h1 className="text-2xl font-bold text-foreground">Report not found</h1>
        <p className="text-muted-foreground mt-2">This report link may be invalid or expired.</p>
      </div>
    );
  }

  const { job, property, cleaners, checklistItems, completions, restockingItems, restockingCompletions, photos, audit, issues } = data;
  const signatures = (job.completion_signatures && typeof job.completion_signatures === "object")
    ? job.completion_signatures as { cleaner_1?: { name: string; signature_data_url: string }; cleaner_2?: { name: string; signature_data_url: string } }
    : {};

  // Duration
  const durationText = (() => {
    if (!job.check_in_time || !job.check_out_time) return null;
    const mins = differenceInMinutes(new Date(job.check_out_time), new Date(job.check_in_time));
    if (mins <= 0) return null;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}hr${h > 1 ? "s" : ""} ${m > 0 ? `${m}min` : ""}`.trim() : `${m}min`;
  })();

  const finishedTime = job.check_out_time
    ? format(new Date(job.check_out_time), "EEEE d MMMM, 'finished' h:mmaaa")
    : job.scheduled_date
      ? format(new Date(job.scheduled_date), "EEEE d MMMM")
      : "";

  const cleanerFullNames: string[] = cleaners.map((c: any) => c.full_name);
  const cleanerNames = (cleanerFullNames.length > 2
    ? `${cleanerFullNames.slice(0, -1).join(", ")} & ${cleanerFullNames[cleanerFullNames.length - 1]}`
    : cleanerFullNames.join(" & ")) || "—";

  // Checklist grouped by room
  const completionSet = new Set((completions || []).filter((c: any) => c.completed).map((c: any) => c.sop_item_id));
  const roomGroups: Record<string, any[]> = {};
  (checklistItems || []).forEach((item: any) => {
    const room = item.room || "General";
    if (!roomGroups[room]) roomGroups[room] = [];
    roomGroups[room].push(item);
  });

  const totalItems = checklistItems.length;
  const completedItems = checklistItems.filter((i: any) => completionSet.has(i.id)).length;
  const allComplete = totalItems > 0 && completedItems === totalItems;

  // Restocking
  const restockCompSet = new Set((restockingCompletions || []).filter((c: any) => c.completed).map((c: any) => c.restocking_item_id));
  const isAirbnb = property?.client_type === "airbnb" || property?.client_type === "short_term_rental";

  // Photos grouped by room
  const photosByRoom: Record<string, any[]> = {};
  // Rooms in the order they were shot (the order the property was walked,
  // TVs first), not alphabetical. Object keys keep insertion order.
  [...(photos || [])]
    .sort((a: any, b: any) => String(a.uploaded_at || '').localeCompare(String(b.uploaded_at || '')))
    .forEach((p: any) => {
      const room = p.room_label || "General";
      if (!photosByRoom[room]) photosByRoom[room] = [];
      photosByRoom[room].push(p);
    });

  // Tick answers from the guided flow, room by room, in the order the property
  // is actually walked (JSONB key order is not the insertion order, so it has
  // to be re-sorted). Question wording: stored label first, then the canonical
  // text from the resolver, and only then a humanised key as a last resort.
  const humanise = (k: string) =>
    k.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
  const guidedChecks: { id: string; title: string; items: { key: string; label: string; answer: string; note?: string }[] }[] = [];
  const gAreas = (job as any)?.completion_form_data?.areas;
  if (gAreas && typeof gAreas === 'object') {
    for (const [areaId, area] of Object.entries<any>(gAreas)) {
      const base = areaId.replace(/_\d+$/, '');
      const items = Object.entries<any>(area?.checks || {})
        .filter(([, v]) => v && v.answer)
        .map(([k, v]) => ({
          key: k,
          label: v.label || GUIDED_LABELS[`${base}.${k}`] || humanise(k),
          answer: v.answer,
          note: v.note,
        }));
      if (items.length) guidedChecks.push({ id: areaId, title: area?.title || humanise(areaId), items });
    }
    const rank = (id: string) => {
      const base = id.replace(/_\d+$/, '');
      const n = Number(id.match(/_(\d+)$/)?.[1] ?? 0);
      const i = GUIDED_ORDER.indexOf(base);
      return (i < 0 ? GUIDED_ORDER.length : i) * 100 + n;
    };
    guidedChecks.sort((a, b) => rank(a.id) - rank(b.id));
  }

  // Rooms figure for the summary strip. Guided cleans don't write to the old
  // job_checklist_items table, which is why this read 0/0 — count the rooms
  // that were actually walked instead.
  const guidedAreaCount = gAreas && typeof gAreas === 'object' ? Object.keys(gAreas).length : 0;

  return (
    <div className="min-h-screen bg-background print:bg-white clean-report-root">
      {/*
        Print stylesheet — Tailwind's bg-background / text-foreground
        resolve through CSS variables that are dark in dark mode, so the
        default print output came out near-black (Brendan: "the PDF
        download isn't working"). Force the entire page to a light, ink-
        friendly palette only when printing. Also paginate photos so
        they don't get cropped halfway across a page break.
      */}
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          html, body { background: #ffffff !important; color: #1a1a1a !important; }
          .clean-report-root, .clean-report-root * {
            background: transparent !important;
            color: #1a1a1a !important;
            box-shadow: none !important;
            border-color: #d1d5db !important;
          }
          .clean-report-root .clean-report-header {
            background: #ffffff !important;
            color: #1B4332 !important;
            border-bottom: 2px solid #1B4332 !important;
          }
          .clean-report-root .clean-report-header * { color: #1B4332 !important; }
          .clean-report-root img, .clean-report-root section {
            break-inside: avoid;
            page-break-inside: avoid;
          }
          .clean-report-root img { max-width: 100% !important; height: auto !important; }
          /* Ensure browser prints background colors on photos / signatures */
          .clean-report-root { -webkit-print-color-adjust: exact; print-color-adjust: exact; }

          /* A 40-photo report at screen size runs to a dozen pages. Print them
             4-up at a fixed height so a full turnover lands in 3–4 pages. */
          .clean-report-root .report-photo-grid {
            display: grid !important;
            grid-template-columns: repeat(4, 1fr) !important;
            gap: 3mm !important;
          }
          .clean-report-root .report-photo-grid > * {
            aspect-ratio: auto !important;
            height: 30mm !important;
          }
          .clean-report-root .report-photo-grid img { height: 100% !important; object-fit: cover !important; }

          /* Keep a room's heading with its photos. */
          .clean-report-root .report-room { break-inside: avoid; page-break-inside: avoid; }

          .report-print-footer { display: block !important; }
        }
        .report-print-footer { display: none; }
      `}</style>
      {/* Header */}
      <div className="clean-report-header bg-[#1B4332] text-white px-5 pt-16 print:pt-8 pb-6 relative">
        <h1 className="text-2xl font-extrabold tracking-tight" style={{ fontFamily: "Nunito, sans-serif" }}>
          {/* Print forces a white header, so the cream wordmark would be
              invisible in the PDF — swap to the ink one for print. */}
          <Logo variant="cream" className="h-9 w-auto inline-block print:hidden" />
          <Logo variant="ink" className="h-9 w-auto hidden print:inline-block" />
        </h1>
        <p className="text-white/70 text-sm mt-1">Clean Report</p>
        {/* text-white must be explicit — the global heading rule applies
            text-foreground, which renders this dark-on-dark green. */}
        <h2 className="text-xl font-bold mt-4 text-white">{property?.property_name || "Property"}</h2>
        <p className="text-white/70 text-sm">{[property?.address, property?.suburb].filter(Boolean).join(", ")}</p>
        <p className="text-white/80 text-sm mt-2">{finishedTime}</p>
        <p className="text-white/70 text-sm">Cleaned by {cleanerNames}</p>
        {/* This report is reached two ways: from inside the client portal,
            and straight from an SMS link. Going "back" has to mean the right
            thing in both cases, so use real history when there is any to go
            back to and fall through to the portal when there is not. Without
            this a client who tapped a link had no way out of the page at all. */}
        <button
          onClick={() => {
            if (window.history.length > 1) navigate(-1);
            else navigate('/client-portal/dashboard');
          }}
          className="absolute top-4 left-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold print:hidden"
          aria-label="Back"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back
        </button>
        <button
          onClick={() => window.print()}
          className="absolute top-4 right-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold print:hidden"
          aria-label="Print or save as PDF"
        >
          <Printer className="w-3.5 h-3.5" /> Print / PDF
        </button>
      </div>

      {/* Summary strip */}
      <div className="flex gap-2 px-4 -mt-3 overflow-x-auto pb-1">
        <div className="flex-1 min-w-[100px] bg-card border border-border rounded-xl px-3 py-2.5 text-center shadow-sm">
          <span className="text-lg">
            {guidedAreaCount > 0 ? "✓" : allComplete ? "✓" : `${completedItems}/${totalItems}`}
          </span>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {guidedAreaCount > 0
              ? `All ${guidedAreaCount} rooms complete`
              : allComplete ? "All rooms complete" : "Rooms checked"}
          </p>
        </div>
        {durationText && (
          <div className="flex-1 min-w-[100px] bg-card border border-border rounded-xl px-3 py-2.5 text-center shadow-sm">
            <span className="text-lg">⏱</span>
            <p className="text-[11px] text-muted-foreground mt-0.5">{durationText}</p>
          </div>
        )}
        {photos.length > 0 && (
          <div className="flex-1 min-w-[100px] bg-card border border-border rounded-xl px-3 py-2.5 text-center shadow-sm">
            <span className="text-lg">📸</span>
            <p className="text-[11px] text-muted-foreground mt-0.5">{photos.length} photo{photos.length !== 1 ? "s" : ""}</p>
          </div>
        )}
        {audit?.percentage != null && (
          <div className="flex-1 min-w-[100px] bg-card border border-border rounded-xl px-3 py-2.5 text-center shadow-sm">
            <span className={`text-lg font-extrabold ${audit.percentage >= 80 ? "text-[#52B788]" : "text-orange-500"}`}>{audit.percentage}%</span>
            <p className="text-[11px] text-muted-foreground mt-0.5">QC score</p>
          </div>
        )}
      </div>

      <div className="px-4 py-5 space-y-6 max-w-lg mx-auto">
        {/* Client feedback: lands on the cleaner's screen for the next clean */}
        {!viewerIsCleaner && token && (
          <section id="feedback" className="print:hidden scroll-mt-4 rounded-2xl border border-border bg-card p-4 shadow-sm">
            <h3 className="text-base font-bold text-foreground">Anything for next time?</h3>
            <p className="text-xs text-muted-foreground mt-0.5 mb-3">
              Tell us what was missed or what you want done. Your cleaner sees it before the next clean and ticks it off.
            </p>
            <ClientFeedbackForm
              reportToken={token}
              jobDone={['completed', 'complete'].includes(data.job.status)}
            />
          </section>
        )}

        {/* Checklist */}
        {totalItems > 0 && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-3">Checklist</h3>
            <div className="space-y-4">
              {Object.entries(roomGroups).map(([room, items]) => (
                <div key={room}>
                  <p className="text-sm font-semibold text-foreground mb-1.5">{room}</p>
                  <div className="space-y-1">
                    {items.map((item: any) => {
                      const done = completionSet.has(item.id);
                      return (
                        <div key={item.id} className="flex items-center gap-2 py-1">
                          {done ? (
                            <CheckCircle2 className="h-4 w-4 text-[#52B788] shrink-0" />
                          ) : (
                            <Minus className="h-4 w-4 text-muted-foreground shrink-0" />
                          )}
                          <span className={`text-sm ${done ? "text-foreground" : "text-muted-foreground"}`}>{item.task}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Restocking (airbnb only) */}
        {isAirbnb && restockingItems.length > 0 && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-3">Restocking</h3>
            <div className="grid grid-cols-3 gap-2">
              {restockingItems.map((item: any) => {
                const done = restockCompSet.has(item.id);
                return (
                  <div
                    key={item.id}
                    className={`relative rounded-xl border p-3 text-center ${done ? "border-[#52B788] bg-[#52B788]/10" : "border-border bg-card"}`}
                  >
                    <span className="text-2xl">{item.emoji || "📦"}</span>
                    <p className="text-[11px] mt-1 text-foreground leading-tight">{item.item_name}</p>
                    {done && (
                      <div className="absolute top-1 right-1">
                        <CheckCircle2 className="h-4 w-4 text-[#52B788]" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Checks — the questions the cleaner answered, room by room.
            Photos prove what it looks like; these prove the things a photo
            can't show (bin liners, drains, locked up, keys returned). */}
        {guidedChecks.length > 0 && (
          <section className="mb-5">
            <h3 className="text-base font-bold text-foreground mb-1">Checked &amp; confirmed</h3>
            <p className="text-[11px] text-muted-foreground mb-3">
              {guidedChecks.reduce((n, r) => n + r.items.length, 0)} checks confirmed by the cleaner on site
            </p>
            <div className="space-y-3">
              {guidedChecks.map(room => (
                <div key={room.title} className="rounded-xl border border-border bg-card overflow-hidden">
                  <p className="px-3 py-2 text-sm font-semibold text-foreground border-b border-border bg-muted/40">
                    {room.title}
                  </p>
                  <div className="divide-y divide-border">
                    {room.items.map(it => (
                      <div key={it.key} className="flex items-start gap-2.5 px-3 py-2">
                        <span className="mt-[2px] shrink-0 text-[13px] leading-none">
                          {it.answer === 'yes' ? '✅' : it.answer === 'na' ? '➖' : '⚠️'}
                        </span>
                        <div className="min-w-0">
                          <p className="text-[13px] text-foreground leading-snug">{it.label}</p>
                          {it.answer === 'na' && (
                            <p className="text-[11px] text-muted-foreground">Not applicable at this property</p>
                          )}
                          {it.answer === 'no' && (
                            <p className="text-[11px] text-amber-700">
                              Flagged{it.note ? `: ${it.note}` : ' — reported to the office'}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Photos */}
        {photos.length > 0 && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-3">Photos</h3>
            {Object.entries(photosByRoom).map(([room, roomPhotos]) => (
              <div key={room} className="report-room mb-3">
                <p className="text-sm font-semibold text-foreground mb-1.5">{room}</p>
                <div className="report-photo-grid grid grid-cols-3 gap-1.5">
                  {roomPhotos.map((p: any) => (
                    <button key={p.id} onClick={() => setLightboxUrl(p.public_url)} className="aspect-square rounded-lg overflow-hidden">
                      <img src={p.public_url} alt={room} className="w-full h-full object-cover" />
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Cleaner notes */}
        {job.cleaner_notes && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-2">Note from your cleaner 📝</h3>
            <div className="bg-muted rounded-xl p-4">
              <p className="text-sm text-foreground whitespace-pre-wrap">{job.cleaner_notes}</p>
            </div>
          </section>
        )}

        {/* Issues reported during the clean — pulled from
            property_issues. Surfaces broken/damaged/maintenance items
            the cleaner flagged so the client sees them in one place. */}
        {issues.length > 0 && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-2">Issues reported</h3>
            <div className="space-y-2">
              {issues.map((i: any) => (
                <div key={i.id} className="rounded-xl border border-orange-300 bg-orange-50 dark:bg-orange-500/10 p-3">
                  <div className="flex items-center gap-2 mb-1">
                    <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0" />
                    <p className="text-sm font-bold text-foreground">{i.room || i.title || "Issue"}</p>
                  </div>
                  {i.description && (
                    <p className="text-sm text-foreground whitespace-pre-wrap mb-2">{i.description}</p>
                  )}
                  {i.photo_url && (
                    <img src={i.photo_url} alt="Issue" className="rounded-lg max-h-40 object-cover" />
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Signatures — captured by the cleaner at clock-off (master
            form). Both cleaner_1 and (when 2-cleaner crew) cleaner_2
            sign before the job can be marked complete. */}
        {(signatures.cleaner_1?.signature_data_url || signatures.cleaner_2?.signature_data_url) && (
          <section>
            <h3 className="text-base font-bold text-foreground mb-3">Signed off by</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {signatures.cleaner_1?.signature_data_url && (
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide font-bold mb-2">Cleaner</p>
                  <img
                    src={signatures.cleaner_1.signature_data_url}
                    alt={`Signature of ${signatures.cleaner_1.name}`}
                    className="h-20 object-contain"
                  />
                  <p className="text-sm font-semibold text-foreground mt-1">{signatures.cleaner_1.name}</p>
                </div>
              )}
              {signatures.cleaner_2?.signature_data_url && (
                <div className="rounded-xl border border-border bg-card p-3">
                  <p className="text-xs text-muted-foreground uppercase tracking-wide font-bold mb-2">Second cleaner</p>
                  <img
                    src={signatures.cleaner_2.signature_data_url}
                    alt={`Signature of ${signatures.cleaner_2.name}`}
                    className="h-20 object-contain"
                  />
                  <p className="text-sm font-semibold text-foreground mt-1">{signatures.cleaner_2.name}</p>
                </div>
              )}
            </div>
          </section>
        )}

        {/* Footer */}
        <footer className="text-center pt-6 pb-10 border-t border-border">
          <p className="text-xs text-muted-foreground">Cleaned and certified by Brightly</p>
          <p className="text-xs text-muted-foreground mt-1">Gold Coast's trusted short-term rental cleaning service</p>
          <a href="https://app.brightly.cleaning" className="text-xs text-[#52B788] font-semibold mt-1 inline-block">app.brightly.cleaning</a>
          {/* Print only — a saved PDF gets separated from the browser, so it
              needs to say what clean it is and when it was produced. */}
          <p className="report-print-footer text-[10px] text-muted-foreground mt-3">
            {[property?.property_name, finishedTime].filter(Boolean).join(' · ')}
            {' · '}Report generated {format(new Date(), 'd MMM yyyy, h:mma')}
            {' · '}0418 878 707
          </p>
        </footer>
      </div>

      {/* Lightbox */}
      {lightboxUrl && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center" onClick={() => setLightboxUrl(null)}>
          <button className="absolute top-4 right-4 text-white" onClick={() => setLightboxUrl(null)}>
            <X className="h-6 w-6" />
          </button>
          <img src={lightboxUrl} alt="Full size" className="max-h-[90vh] max-w-[95vw] object-contain rounded-lg" />
        </div>
      )}
    </div>
  );
}
