/**
 * Airbnb / STR Cleaner Workflow — the canonical flow Brendan specified:
 *
 *   1. Clock On (big button, GPS geofence check)
 *   2. → Popup: "Any damage?" (1 of 2) — photo proof if yes, admin notified instantly
 *   3. → Popup: "Need more time?" (2 of 2) — photo evidence, admin approval
 *   4. → Active Clean: property SOPs + checklist + restocking + floating damage button
 *   5. → "Job Complete" button (NOT clock off yet)
 *   6. → Sequential photo reporting (room by room, one at a time)
 *   7. → Signatures (both cleaners if 2 assigned)
 *   8. → Clock off + SMS + invoice + redirect to next clean
 *
 * State machine drives the view — cleaner can only move FORWARD, never skip.
 */

import { useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Loader2, Key, ChevronDown, ChevronUp, Images } from 'lucide-react';
import { getCurrentPosition, haversineDistance } from '@/lib/geo';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { seedDefaultChecklist } from '@/components/clean-workflow/defaultChecklist';
import PreClockOnView from '@/components/clean-workflow/PreClockOnView';
import PreJobAssessmentModal from '@/components/clean-workflow/PreJobAssessmentModal';
import ClockedOnBanner from '@/components/clean-workflow/ClockedOnBanner';
import { ActiveClockBanner } from '@/components/ActiveClockBanner';
import CleanerActiveView from '@/components/cleaner-portal/ActiveJobView';
import GuidedCompletionPage from '@/pages/GuidedCompletionPage';
import RoomReferenceSheet from '@/components/clean/RoomReferenceSheet';
import ResidentialFinish from '@/components/clean-workflow/ResidentialFinish';
import ClientNotesPanel, { CLIENT_NOTES_PANEL_ID, useJobClientFeedback } from '@/components/clean-workflow/ClientNotesPanel';
import { outstandingItems } from '@/lib/clientFeedback';
import { needsPhotoReport } from '@/lib/cleanType';
import { isAirbnbProperty } from '@/lib/propertyRooms';
import { sendJobSms } from '@/lib/sendJobSms';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { jobCleanerIds } from '@/lib/jobCleaners';

type View =
  | 'pre_clock_on'   // Clock On button + property info
  | 'assessment'     // Damage + extra time popups (hard gate)
  | 'active'         // SOP checklist + timer + floating damage
  | 'photo_wizard'   // Sequential room-by-room photo reporting + signatures
  | 'done';          // Job completed — read-only

export function resolveView(job: any, iHaveClockedOn: boolean): View {
  if (job.status === 'completed') return 'done';
  // Per cleaner, NOT per job. job.clock_on belongs to whoever arrived first, so
  // keying off it dropped the second cleaner straight into the active clean
  // with no way to start their own timer. Their own time entry is the only
  // honest answer to "have I clocked on?".
  if (!iHaveClockedOn) return 'pre_clock_on';
  // Hard gate: the assessment modal sets pre_clean_assessment_completed_at
  // only after BOTH damage + extra-time questions are answered. Using a
  // dedicated timestamp (vs. checking null on pre_clean_notes /
  // extra_time_requested) means defaults on those columns can't accidentally
  // skip the gate. (Brendan flagged 2026-04-22: Clock On was going straight
  // to active view.)
  if (!job.pre_clean_assessment_completed_at) return 'assessment';
  return 'active';
}

export default function CleanWorkflowPage() {
  const { jobId } = useParams<{ jobId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [clockingOn, setClockingOn] = useState(false);
  const [geoDialog, setGeoDialog] = useState<{ type: 'failed' | 'far'; distance?: number } | null>(null);
  // Manual override: when cleaner taps "COMPLETE JOB" on the active view,
  // we transition to the photo wizard instead of immediately completing.
  const [showPhotoWizard, setShowPhotoWizard] = useState(false);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [showResidentialFinish, setShowResidentialFinish] = useState(false);
  // Access info panel — start collapsed (cleaner can tap to reveal at the door)
  const [accessOpen, setAccessOpen] = useState(false);

  const { data: job, isLoading, refetch } = useQuery({
    queryKey: ['clean-workflow-job', jobId],
    enabled: !!jobId && !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('jobs')
        .select('*, properties(*)')
        .eq('id', jobId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  // Fetch assigned cleaner profiles
  const cleanerIds = jobCleanerIds(job);
  const { data: profiles = [] } = useQuery({
    queryKey: ['clean-workflow-profiles', cleanerIds.join(',')],
    enabled: cleanerIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase.from('profiles').select('id, full_name').in('id', cleanerIds);
      return (data ?? []).map((p: any) => ({ id: p.id, full_name: p.full_name || 'Unknown' }));
    },
  });

  // Client phone for click-to-call
  const { data: clientPhone } = useQuery({
    queryKey: ['clean-workflow-client-phone', job?.property_id],
    enabled: !!job?.property_id,
    queryFn: async () => {
      const { data: cpRows } = await supabase
        .from('client_properties')
        .select('client_id')
        .eq('property_id', job!.property_id)
        .limit(1);
      const clientId = (cpRows as any)?.[0]?.client_id;
      if (!clientId) return null;
      const { data: profile } = await supabase.from('profiles').select('phone').eq('id', clientId).maybeSingle();
      return profile?.phone || null;
    },
  });

  // Has THIS cleaner already clocked on to THIS job? Counts closed entries too,
  // so clocking off cannot bounce them back to a second Clock On button. That
  // double-tap is what produced the 0-minute entries sitting in payroll.
  const { data: myEntryCount = 0 } = useQuery({
    queryKey: ['clean-workflow-my-entry', jobId, user?.id],
    enabled: !!jobId && !!user?.id,
    queryFn: async () => {
      const { count, error } = await supabase
        .from('time_entries')
        .select('id', { count: 'exact', head: true })
        .eq('job_id', jobId!)
        .eq('user_id', user!.id);
      if (error) throw error;
      return count ?? 0;
    },
  });

  // Current cleaner's profile for the ActiveJobView
  const currentProfile = profiles.find(p => p.id === user?.id) || { id: user?.id || '', full_name: 'Cleaner' };

  // Deep cleans are recorded on the linked quote as well as in the job notes.
  const { data: linkedQuote = null } = useQuery({
    queryKey: ['clean-workflow-quote', (job as any)?.linked_quote_id],
    enabled: !!(job as any)?.linked_quote_id,
    queryFn: async () => {
      const { data } = await supabase
        .from('quotes' as any)
        .select('clean_type, service_type')
        .eq('id', (job as any).linked_quote_id)
        .maybeSingle();
      return (data as any) ?? null;
    },
  });

  // Client notes for this clean. Read here (above every early return, see the
  // React #310 incident) so the Complete button can refuse to finish while any
  // note is still unanswered.
  const { data: clientNotes, isSuccess: clientNotesLoaded } = useJobClientFeedback(jobId);

  const refreshJob = useCallback(async () => {
    await refetch();
    queryClient.invalidateQueries({ queryKey: ['clean-workflow-my-entry'] });
    queryClient.invalidateQueries({ queryKey: ['my-cleans'] });
    queryClient.invalidateQueries({ queryKey: ['my-jobs-today'] });
    queryClient.invalidateQueries({ queryKey: ['today-jobs-widget'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
  }, [refetch, queryClient]);

  async function performClockOn(lat: number | null, lng: number | null) {
    setClockingOn(true);
    const now = new Date().toISOString();

    // job.clock_on records when the FIRST cleaner arrived. A second cleaner
    // clocking on an hour later must not rewrite it, or the job looks like it
    // started an hour late on every report.
    const firstOnSite = !job!.clock_on;
    const { error } = await supabase.from('jobs').update({
      status: 'in_progress',
      ...(firstOnSite
        ? {
            clock_on: now,
            clock_on_lat: lat,
            clock_on_lng: lng,
            arrived_at: now,
            arrived_lat: lat,
            arrived_lng: lng,
          }
        : {}),
    }).eq('id', job!.id);

    if (error) {
      toast.error('Failed to clock on');
      setClockingOn(false);
      return;
    }

    // Removed seedDefaultChecklist — no auto-default checklist during clean.
    // Cleaner sees only property-specific SOPs (if any); Master Form at
    // clock-off covers everything. (Brendan 2026-04-22 directive.)

    await supabase.from('time_entries').insert({
      job_id: job!.id,
      user_id: user!.id,
      clock_in_time: now,
      clock_in_lat: lat,
      clock_in_lng: lng,
      geo_override: !lat,
    });

    // Record clock_in event
    supabase.from('clock_events').insert({
      user_id: user!.id,
      job_id: job!.id,
      event_type: 'clock_in',
      lat,
      lng,
    } as any).then(() => {}, () => {});

    // SMS to admin
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', user!.id).maybeSingle();
    const cleanerName = profile?.full_name || 'A cleaner';
    const address = job!.properties?.address || job!.properties?.property_name || 'Unknown';
    const timeStr = format(new Date(), 'h:mm a');

    try {
      await sendJobSms({ to: 'ADMIN', message: `${cleanerName} clocked on at ${address} at ${timeStr}.` });
    } catch { /* non-blocking */ }

    toast.success('Clocked on! Timer started.');
    setClockingOn(false);
    await refreshJob();
  }

  async function handleClockOn() {
    setGeoDialog(null);

    try {
      const pos = await getCurrentPosition();
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;

      const property = job!.properties as any;
      if (property?.lat && property?.lng) {
        const distance = haversineDistance(lat, lng, Number(property.lat), Number(property.lng));
        if (distance > 300) {
          setGeoDialog({ type: 'far', distance: Math.round(distance) });
          return;
        }
      }

      await performClockOn(lat, lng);
    } catch {
      setGeoDialog({ type: 'failed' });
    }
  }

  if (isLoading || !job) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const property = job.properties as any;
  const view = resolveView(job, myEntryCount > 0);

  // Residential and deep cleans finish here, not in the photo report. Checked
  // BEFORE the done state: the job is already marked complete by this point,
  // so a background refetch would otherwise swap this screen for the done view
  // mid-answer.
  if (showResidentialFinish) {
    return (
      <ResidentialFinish
        job={job}
        property={property}
        onDone={async () => {
          setShowResidentialFinish(false);
          await refreshJob();
        }}
      />
    );
  }

  // ── Done state ──
  // Job is completed. If the cleaner never clocked off (time entry still open),
  // show the ActiveClockBanner with forceShow so they can clock off from here.
  if (view === 'done') {
    return (
      <>
        <ActiveClockBanner forceShow />
        <PreClockOnView
          job={job}
          property={property}
          profiles={profiles}
          onClockOn={() => {}}
          clockingOn={false}
          clientPhone={clientPhone}
        />
      </>
    );
  }

  // ── Pre Clock On ──
  if (view === 'pre_clock_on') {
    return (
      <>
        <PreClockOnView
          job={job}
          property={property}
          profiles={profiles}
          onClockOn={handleClockOn}
          clockingOn={clockingOn}
          clientPhone={clientPhone}
        />
        {/* Geofence dialogs */}
        <AlertDialog open={geoDialog?.type === 'failed'} onOpenChange={() => setGeoDialog(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Location check failed</AlertDialogTitle>
              <AlertDialogDescription>
                You can still clock on — your location won't be verified.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => { setGeoDialog(null); performClockOn(null, null); }}>
                Clock On Anyway
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={geoDialog?.type === 'far'} onOpenChange={() => setGeoDialog(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Are you at the right property?</AlertDialogTitle>
              <AlertDialogDescription>
                You appear to be {geoDialog?.distance}m from {property?.address || 'the property'}.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={async () => {
                setGeoDialog(null);
                try {
                  const pos = await getCurrentPosition();
                  await performClockOn(pos.coords.latitude, pos.coords.longitude);
                } catch {
                  await performClockOn(null, null);
                }
              }}>
                Yes, I'm Here
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </>
    );
  }

  // ── Pre-Clean Assessment (hard gate — MUST answer both questions) ──
  if (view === 'assessment') {
    return (
      <>
        <ClockedOnBanner clockOn={job.clock_on} />
        <PreJobAssessmentModal
          job={job}
          property={property}
          userId={user!.id}
          onComplete={refreshJob}
        />
      </>
    );
  }

  // ── Guided completion (sequential room-by-room after COMPLETE JOB) ──
  //
  // This is the cleaner's real finishing flow. It replaced PhotoReportingWizard
  // on 2 Aug: same job in the process, but the camera stays open between shots
  // instead of closing after every photo, the tick questions are asked one at a
  // time, floors move to a pack-up gate at the end, and photos queue to
  // IndexedDB so a dropped signal can't lose them.
  //
  // It reads :jobId from this same route, and fires the identical completion
  // side effects (client SMS, guest-ready SMS, Xero auto-invoice) on submit.
  if (showPhotoWizard) {
    return <GuidedCompletionPage />;
  }

  // ── Active Clean — SOP checklist, restocking, floating damage, completion ──
  return (
    <div className="min-h-screen bg-background max-w-lg mx-auto">
      <ClockedOnBanner clockOn={job.clock_on} />
      {/* Header */}
      <div className="bg-primary text-primary-foreground px-4 py-3 flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-extrabold truncate">
            {property?.property_name || job?.client_name || 'Active Clean'}
          </h1>
          <p className="text-xs text-primary-foreground/70 truncate">
            {property?.address || ''}
          </p>
        </div>
        <button
          onClick={() => navigate('/my-jobs')}
          className="text-xs text-primary-foreground/60 px-2 py-1 rounded-lg hover:bg-primary-foreground/10"
        >
          ← Back
        </button>
      </div>

      {/* Floating damage button — always visible */}
      <div className="sticky top-0 z-30 bg-background/95 backdrop-blur border-b border-border px-4 py-2 flex items-center justify-between">
        <button
          onClick={() => {
            navigate(`/clean/${job.id}/complete`);
          }}
          className="flex items-center gap-2 text-xs font-bold text-destructive hover:bg-destructive/10 px-3 py-2 rounded-xl transition-colors"
        >
          ⚠️ Report Damage / Issue
        </button>
        {isAirbnbProperty(property) && (
          <button
            onClick={() => setReferenceOpen(true)}
            className="flex items-center gap-1.5 text-xs font-bold text-primary hover:bg-primary/10 px-3 py-2 rounded-xl transition-colors"
          >
            <Images className="h-4 w-4" />
            How it should look
          </button>
        )}
        <span className="text-xs text-muted-foreground">
          {property?.bedrooms ? `${property.bedrooms} bed` : null}
          {property?.bedrooms && property?.bathrooms ? ' · ' : null}
          {property?.bathrooms ? `${property.bathrooms} bath` : null}
          {!property?.bedrooms && !property?.bathrooms ? (property?.client_type || 'Clean') : null}
        </span>
      </div>

      {/* ── Access info — always available during the clean ── */}
      {(() => {
        const codeRows: { label: string; value: string }[] = [];
        if (property?.access_method) codeRows.push({ label: 'Method', value: property.access_method });
        if (property?.access_code) codeRows.push({ label: 'Access code', value: property.access_code });
        if (property?.lockbox_code && property.lockbox_code !== property.access_code) {
          codeRows.push({ label: 'Lockbox code', value: property.lockbox_code });
        }
        if (property?.garage_code) codeRows.push({ label: 'Garage code', value: property.garage_code });
        if (property?.alarm_code) codeRows.push({ label: 'Alarm code', value: property.alarm_code });
        const hasAccess = codeRows.length > 0 || !!property?.access_notes;
        if (!hasAccess) return null;

        return (
          <div className="mx-4 mt-3 rounded-2xl border border-border bg-card overflow-hidden">
            <button
              className="w-full flex items-center justify-between px-4 py-3"
              onClick={() => setAccessOpen(o => !o)}
            >
              <span className="flex items-center gap-2 text-sm font-bold text-foreground">
                <Key className="h-4 w-4 text-primary" />
                🔑 Property Access
              </span>
              {accessOpen
                ? <ChevronUp className="h-4 w-4 text-muted-foreground" />
                : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
            </button>
            {accessOpen && (
              <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
                {codeRows.map((row) => (
                  <div key={row.label} className="flex items-baseline justify-between gap-3">
                    <span className="text-xs font-bold text-muted-foreground uppercase tracking-wider shrink-0">
                      {row.label}
                    </span>
                    <span className="text-lg font-extrabold text-foreground font-mono tracking-wide text-right break-all">
                      {row.value}
                    </span>
                  </div>
                ))}
                {property?.access_notes && (
                  <div className={codeRows.length > 0 ? 'pt-3 border-t border-border' : ''}>
                    <p className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-1">Notes</p>
                    <p className="text-sm text-foreground whitespace-pre-wrap">{property.access_notes}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Client notes: must each be answered before the job can finish */}
      <div className="px-4 pt-3">
        <ClientNotesPanel jobId={job.id} interactive />
      </div>

      {/* The full SOP-driven active clean view */}
      <div className="px-4 py-4">
        <CleanerActiveView
          job={job}
          staff={currentProfile}
          property={property}
          blockComplete={() => {
            // Offline, a tick cannot be saved, so never trap a cleaner there.
            const left = clientNotesLoaded && navigator.onLine ? outstandingItems(clientNotes).length : 0;
            if (left === 0) return false;
            toast.error(`Answer the client's ${left === 1 ? 'note' : `${left} notes`} first: Done or Couldn't do.`);
            document.getElementById(CLIENT_NOTES_PANEL_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return true;
          }}
          onComplete={() => {
            // Airbnb turnovers finish with the guided photo report. Residential
            // and deep cleans take no photos: one question, then clock off.
            if (needsPhotoReport(property, job, linkedQuote)) setShowPhotoWizard(true);
            else setShowResidentialFinish(true);
          }}
        />
      </div>

      {isAirbnbProperty(property) && property?.id && (
        <RoomReferenceSheet
          propertyId={property.id}
          open={referenceOpen}
          onOpenChange={setReferenceOpen}
        />
      )}
    </div>
  );
}
