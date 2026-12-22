import { useState } from 'react';
import { X, MapPin, Clock, Timer, Users, Send, Trash2, ExternalLink, CheckSquare, Square, FileText, Loader2, Lock, ClipboardCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getStatusColor, getAcceptanceIcon } from './CalendarStatusColors';
import { toast } from 'sonner';
import { ReportLinkButtons } from '@/components/reports/ReportLinkButtons';
import { cn } from '@/lib/utils';
import type { ScheduleJob } from '@/hooks/useScheduleJobs';
import { format } from 'date-fns';
import { jobLabel } from '@/lib/jobLabel';
import { useCleanersList } from '@/hooks/useCleanersList';
import { jobClosure, closeOffJob, reopenJob } from '@/lib/jobClosure';
import { syncJobAssignment } from '@/lib/jobAssignment';
import { markAcceptedByAdmin } from '@/lib/acceptanceOverride';
import { sendJobSms } from '@/lib/sendJobSms';
import { createRecurringJobSeries, type RecurringFrequency } from '@/lib/recurringJobHelper';
import JobShadowSection from '@/components/schedule/JobShadowSection';
import { CLEANER_SLOTS, jobCleanerIds, type CleanerSlot } from '@/lib/jobCleaners';

interface JobDetailSlideOverProps {
  job: ScheduleJob | null;
  nameMap: Record<string, string>;
  acceptances?: { cleaner_id: string; cleaner_name: string; acceptance_status: string; overridden_by?: string | null }[];
  onClose: () => void;
}

const STATUSES = [
  'pending_cleaner',
  'awaiting_cleaner_acceptance',
  'awaiting_quote',
  'confirmed',
  'scheduled',
  'in_progress',
  'completed',
  'flagged',
  'cancelled',
];

export function JobDetailSlideOver({ job, nameMap, acceptances, onClose }: JobDetailSlideOverProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [resendingSms, setResendingSms] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [assigningCleaner, setAssigningCleaner] = useState(false);
  const [convertingFreq, setConvertingFreq] = useState(false);
  const [closingOff, setClosingOff] = useState(false);
  const [creatingXeroInvoice, setCreatingXeroInvoice] = useState(false);
  const { data: cleanersList = [] } = useCleanersList();

  // Who can actually work this day, straight from the same rule the database
  // enforces on insert, so the list can never disagree with it. Lucy read as
  // "unavailable" on a Sunday purely because her roster said Mon to Fri, and
  // the dropdown gave no hint until the save was refused (BJ, 30 Oct 2026).
  const { data: availability = {} } = useQuery({
    queryKey: ['cleaners-available-on', job?.scheduled_date ?? null],
    enabled: !!job?.scheduled_date,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('cleaners_available_on' as any, { p_date: job.scheduled_date });
      if (error) throw error;
      const map: Record<string, { available: boolean; onLeave: boolean }> = {};
      ((data as any[]) || []).forEach((r) => { map[r.user_id] = { available: r.available, onLeave: r.on_leave }; });
      return map;
    },
  });

  const availabilityNote = (id: string) => {
    const a = (availability as any)[id];
    if (!a || a.available) return '';
    return a.onLeave ? ' · off that day' : ' · not rostered that day';
  };
  // Must sit above the early return below. A hook after it runs only when a job
  // is set, so opening the panel changed the hook count between renders, which
  // is React error #310 (the 9 Aug black-screen crash).
  const [approving, setApproving] = useState<null | 'approve' | 'request_change'>(null);
  const [overriding, setOverriding] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [savingFlag, setSavingFlag] = useState<'owner' | 'b2b' | null>(null);
  const [savingQc, setSavingQc] = useState(false);

  // People who can QC a clean: admins and head cleaners (Jess, Soki, BJ).
  const { data: qcCheckers = [] } = useQuery({
    queryKey: ['qc-checkers'],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data: roles, error } = await supabase
        .from('user_roles').select('user_id').in('role', ['admin', 'head_cleaner'] as any);
      if (error) throw error;
      const ids = Array.from(new Set((roles || []).map((r: any) => r.user_id)));
      if (!ids.length) return [];
      const { data: profs } = await supabase.from('profiles').select('id, full_name').in('id', ids);
      return ((profs || []) as any[])
        .map((p) => ({ id: p.id as string, name: (p.full_name as string) || 'Staff' }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
  });

  if (!job) return null;

  const closure = jobClosure(job);

  const handleCloseOff = async (reason: 'invoice_sent' | 'no_invoice_needed') => {
    setClosingOff(true);
    try {
      await closeOffJob(job.id, reason);
      toast.success(reason === 'invoice_sent' ? 'Closed off, invoice sent' : 'Closed off, no invoice needed');
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['jobs-to-close'] });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setClosingOff(false);
    }
  };

  const handleReopen = async () => {
    setClosingOff(true);
    try {
      await reopenJob(job.id);
      toast.success('Reopened. It is back on the close off list.');
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['jobs-to-close'] });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setClosingOff(false);
    }
  };

  /** The database refuses a cleaner who is away unless an admin says otherwise. */
  const isUnavailableError = (message?: string) =>
    /unavailable on the scheduled date|override is required/i.test(message || '');

  const handleCleanerChange = async (
    slot: CleanerSlot,
    value: string,
    override = false,
  ) => {
    const newId = value === '__none__' ? null : value;

    // Put the pick in its slot, then close up any gap so the team always sits
    // in slots 1, 2, 3... in order. Only the slots that actually moved are sent.
    // Work from the job as it is saved right now, not the copy this panel was
    // opened with. The hours below are scaled by how many cleaners there are,
    // and scaling an out-of-date figure is how Ohana went from 4h to 6h and
    // Salty to 7h (BJ, 14 Dec 2026).
    const { data: fresh } = await supabase
      .from('jobs')
      .select('estimated_duration, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id')
      .eq('id', job.id)
      .single();
    const saved = (fresh ?? job) as any;
    const current = CLEANER_SLOTS.map((s) => saved[s] ?? null) as (string | null)[];
    const picked = current.map((id, i) => (CLEANER_SLOTS[i] === slot ? newId : id));
    const team = jobCleanerIds(Object.fromEntries(CLEANER_SLOTS.map((s, i) => [s, picked[i]])));
    const patch: Record<string, any> = {};
    CLEANER_SLOTS.forEach((s, i) => {
      const next = team[i] ?? null;
      if (next !== current[i]) patch[s] = next;
    });
    if (Object.keys(patch).length === 0) return;

    setAssigningCleaner(true);
    try {
      // Another cleaner shares the time on site: the same work, more people
      // doing it. Taking one off puts it back. The duration is still yours to
      // change afterwards, and the undo on the toast puts it straight back.
      // Only an optional slot (2 to 4) moves the time, as it always has.
      const mins = Number(saved.estimated_duration) || 0;
      const before = jobCleanerIds(saved).length;
      const after = team.length;
      let timeNote = '';
      if (slot !== 'cleaner_1_id' && mins > 0 && before > 0 && after > 0 && before !== after) {
        if (before === 2 && after === 1) {
          patch.estimated_duration = Math.round((mins * 2) / 15) * 15;
          timeNote = ` Time on site back to ${patch.estimated_duration / 60} hrs.`;
        } else {
          patch.estimated_duration = Math.max(30, Math.round((mins * before / after) / 15) * 15);
          timeNote = before === 1 && after === 2
            ? ` Time on site halved to ${patch.estimated_duration / 60} hrs.`
            : ` Time on site now ${patch.estimated_duration / 60} hrs for ${after} cleaners.`;
        }
      }

      if (override) {
        patch.availability_override = true;
        patch.availability_override_reason = 'Admin assigned a cleaner who is away on this date.';
      }

      const { error } = await supabase.from('jobs').update(patch as any).eq('id', job.id);
      if (error) {
        // Say who is away and on what day, and offer the override here rather
        // than making someone go and change the roster first.
        if (!override && isUnavailableError(error.message)) {
          const name = value !== '__none__' ? (nameMap[value] || 'That cleaner') : 'That cleaner';
          const when = format(new Date(job.scheduled_date + 'T00:00:00'), 'EEE d MMM');
          toast.warning(`${name.split(' ')[0]} is off on ${when}.`, {
            duration: 15000,
            description: 'Assign them anyway, or pick someone else.',
            action: {
              label: 'Assign anyway',
              onClick: () => { void handleCleanerChange(slot, value, true); },
            },
          });
          setAssigningCleaner(false);
          return;
        }
        throw error;
      }
      // syncJobAssignment recomputes status, manages job_acceptances rows, sends SMS to new cleaner
      await syncJobAssignment(job.id, { sendSms: true });
      toast.success((newId ? (override ? 'Assigned over their time off ✓' : 'Cleaner assigned ✓') : 'Cleaner removed') + timeNote, {
        duration: timeNote ? 10000 : 4000,
        action: timeNote
          ? {
              label: 'Undo the time',
              onClick: async () => {
                await supabase.from('jobs').update({ estimated_duration: mins } as any).eq('id', job.id);
                queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
                toast.success(`Back to ${mins / 60} hrs`);
              },
            }
          : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['schedule-acceptances'] });
    } catch (e: any) {
      toast.error(e.message || 'Failed to update cleaner');
    } finally {
      setAssigningCleaner(false);
    }
  };

  // ── Approving a client's booking request ──
  const needsApproval = (job as any).approval_status === 'pending';

  const decide = async (action: 'approve' | 'request_change') => {
    setApproving(action);
    try {
      const { data, error } = await supabase.functions.invoke('booking-approval', {
        body: { job_id: job.id, action },
      });
      if (error) throw error;
      if ((data as any)?.error) throw new Error((data as any).error);

      // Say plainly whether the CLIENT was actually told. The decision is
      // recorded either way, but silence to the customer is the failure that
      // matters, so it must never look like success.
      if ((data as any)?.texted) {
        toast.success(action === 'approve'
          ? 'Approved, and they have been texted'
          : 'Slot released, and they have been asked to pick another time');
      } else {
        toast.warning(`${action === 'approve' ? 'Approved' : 'Slot released'}, but the text did NOT send: ${(data as any)?.sms_error || 'unknown'}. Ring them.`);
      }
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      onClose();
    } catch (e: any) {
      toast.error(e?.message || 'Could not do that');
    } finally {
      setApproving(null);
    }
  };

  const sc = getStatusColor(job.status);
  const cleaners = jobCleanerIds(job).map((id) => ({ id, name: nameMap[id] || 'Unknown' }));

  // Cleaner 1 is always shown. Each optional slot shows once the one before it
  // is filled (or if it already holds someone), up to four.
  const slotValue = (s: CleanerSlot): string | null => (job as any)[s] ?? null;
  // All 4 boxes always show (BJ, 14 Dec): hiding the next box until the one
  // above was filled made it look like only one cleaner was allowed.
  const visibleSlots = CLEANER_SLOTS;
  const takenElsewhere = (s: CleanerSlot) =>
    new Set(CLEANER_SLOTS.filter((o) => o !== s).map(slotValue).filter(Boolean) as string[]);

  const handleFrequencyChange = async (newFreq: RecurringFrequency) => {
    if (newFreq === (job.frequency || 'one-off')) return;

    // Going FROM one-off TO recurring → create job_series + future child jobs
    if ((job.frequency || 'one-off') === 'one-off' && newFreq !== 'one-off') {
      if (!confirm(`Convert this job to ${newFreq}? This will auto-create future cleans at the same time and duration. You can edit or cancel each one individually.`)) return;
      setConvertingFreq(true);
      try {
        // Pull the full job row — the slide-over only gets a slim ScheduleJob
        // shape, but createRecurringJobSeries needs price + property + duration.
        const { data: full } = await supabase
          .from('jobs')
          .select('property_id, scheduled_date, scheduled_time, estimated_duration, price_ex_gst, price_inc_gst, notes, cleaner_1_id, source')
          .eq('id', job.id)
          .single();
        if (!full || !full.scheduled_date) throw new Error('Cannot convert: missing scheduled date');

        const result = await createRecurringJobSeries({
          parentJobId: job.id,
          frequency: newFreq,
          startDate: full.scheduled_date,
          scheduledTime: full.scheduled_time,
          propertyId: full.property_id,
          priceExGst: full.price_ex_gst,
          priceIncGst: full.price_inc_gst,
          notes: full.notes,
          cleanerId: full.cleaner_1_id,
          estimatedDuration: full.estimated_duration,
          source: full.source,
        });
        toast.success(`Converted to ${newFreq} — ${result.jobCount} future cleans created ✓`);
        queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      } catch (e: any) {
        toast.error(`Failed to convert: ${e.message || 'unknown error'}`);
      } finally {
        setConvertingFreq(false);
      }
      return;
    }

    // Going FROM recurring TO one-off, or between recurring frequencies →
    // just update the parent's frequency. We don't auto-delete future
    // children — admin can cancel each one individually if they want.
    setConvertingFreq(true);
    try {
      const { error } = await supabase
        .from('jobs')
        .update({ frequency: newFreq } as any)
        .eq('id', job.id);
      if (error) throw error;
      toast.success(`Frequency set to ${newFreq}. Future cleans (if any) were not changed — cancel them individually.`);
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    } catch (e: any) {
      toast.error(`Update failed: ${e.message || 'unknown error'}`);
    } finally {
      setConvertingFreq(false);
    }
  };

  // Saying yes on a cleaner's behalf. The offer is not the work: somebody who
  // turned up and cleaned but never tapped the SMS would otherwise leave this
  // job amber forever, with nothing downstream able to move.
  const handleMarkAccepted = async (cleanerId: string, cleanerName: string) => {
    setOverriding(cleanerId);
    try {
      await markAcceptedByAdmin(job.id, cleanerId);
      toast.success(`Marked ${cleanerName.split(' ')[0]} as accepted`);
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      queryClient.invalidateQueries({ queryKey: ['schedule-acceptances'] });
    } catch (e: any) {
      toast.error(e.message || 'Could not mark it accepted');
    } finally {
      setOverriding(null);
    }
  };

  // A clean that has been and gone but was never marked done. Close off only
  // opens on a completed job, so without this the only way through is the
  // status dropdown, which is not where anyone looks.
  const isPastJob = !!job.scheduled_date && job.scheduled_date < format(new Date(), 'yyyy-MM-dd');
  const notFinished = job.status !== 'completed' && job.status !== 'complete' && job.status !== 'cancelled';

  // Owner clean / back to back, set by hand. Marked 'manual' so the nightly
  // Guesty and Resly syncs never undo it. Both flags are written together so
  // the one not being changed keeps its current value.
  const handleFlagToggle = async (flag: 'owner' | 'b2b') => {
    setSavingFlag(flag);
    const owner = job.is_owner_stay === true;
    const b2b = job.is_back_to_back === true;
    const patch = {
      is_owner_stay: flag === 'owner' ? !owner : owner,
      is_back_to_back: flag === 'b2b' ? !b2b : b2b,
      flags_source: 'manual',
    };
    const { error } = await supabase.from('jobs').update(patch as any).eq('id', job.id);
    if (error) {
      setSavingFlag(null);
      toast.error(`Could not save: ${error.message}`);
      return;
    }
    // The panel holds this job object; update it so the buttons flip now.
    Object.assign(job, patch);
    setSavingFlag(null);
    queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    toast.success(flag === 'owner'
      ? (patch.is_owner_stay ? 'Marked as an owner clean' : 'No longer an owner clean')
      : (patch.is_back_to_back ? 'Marked back to back' : 'No longer back to back'));
  };

  // A booked clean someone moved by hand is locked (DB trigger
  // jobs_date_lock), so the Guesty/Resly/Hostaway/iCal syncs stop moving it
  // back to the booking's date. Unlocking hands it back to the booking: the
  // next sync puts it on the booking's date again.
  const handleUnlockDate = async () => {
    setUnlocking(true);
    const { error } = await supabase.from('jobs').update({ date_locked: false } as any).eq('id', job.id);
    setUnlocking(false);
    if (error) {
      toast.error(`Could not unlock: ${error.message}`);
      return;
    }
    Object.assign(job, { date_locked: false, sync_conflict_reason: null });
    queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    toast.success('Unlocked. The next booking sync will set the date from the booking.');
  };

  // QC is opt-in: only cleans with a checker show on the Quality (QC) page.
  const handleQcAssign = async (value: string) => {
    const qc_assignee_id = value === '__none__' ? null : value;
    const patch = { qc_assignee_id, qc_assigned_at: qc_assignee_id ? new Date().toISOString() : null };
    setSavingQc(true);
    const { error } = await supabase.from('jobs').update(patch as any).eq('id', job.id);
    setSavingQc(false);
    if (error) {
      toast.error(`Could not save QC: ${error.message}`);
      return;
    }
    Object.assign(job, patch);
    queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['head-cleaner-qc-jobs'] });
    queryClient.invalidateQueries({ queryKey: ['my-qc-jobs'] });
    const who = qcCheckers.find((c) => c.id === qc_assignee_id)?.name;
    toast.success(who ? `${who} will QC this clean` : 'QC removed from this clean');
  };

  const handleStatusChange = async (newStatus: string) => {
    setUpdatingStatus(true);
    const { error } = await supabase.from('jobs').update({ status: newStatus }).eq('id', job.id);
    if (error) {
      toast.error(error.message);
    } else {
      toast.success(`Status updated to ${getStatusColor(newStatus).label}`);
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    }
    setUpdatingStatus(false);
  };

  const handleCreateXeroInvoice = async () => {
    setCreatingXeroInvoice(true);
    try {
      // Without a ceiling the button can sit on "Creating…" forever if the call
      // never comes back. 60s is well past the slowest real run, which is a
      // token refresh plus Xero's 429 backoff.
      const { data, error } = await Promise.race([
        supabase.functions.invoke('xero-auto-invoice-job', { body: { job_id: job.id } }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out after 60s. Check Xero before retrying, in case the invoice was created.')), 60_000)
        ),
      ]) as { data: any; error: any };
      if (error) {
        // Supabase wraps 5xx into a generic FunctionsHttpError — extract the
        // actual message from the JSON body the function wrote.
        let msg = error.message;
        try { const body = await (error as any).context?.json?.(); if (body?.error) msg = body.error; } catch {}
        throw new Error(msg);
      }
      if (data?.error) throw new Error(data.error);

      // The function returns success:true for jobs it deliberately declines to
      // invoice — already invoiced, or a client on weekly batch invoicing. That
      // was being reported as "Xero draft created" when nothing was created,
      // which is why the button looked like it did nothing.
      if (data?.skipped) {
        const why = data.reason === 'weekly_invoice client'
          ? 'This client is on weekly batch invoicing, so their cleans are invoiced together every Monday.'
          : data.invoice_id
            ? 'This job already has an invoice in Xero.'
            : 'Xero declined to invoice this job.';
        toast.warning(why, { duration: 8000 });
        return;
      }

      if (!data?.invoice_number) {
        throw new Error('Xero returned no invoice number, so nothing was created.');
      }
      toast.success(`Xero draft created: ${data.invoice_number}`);
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
    } catch (e: any) {
      toast.error(`Invoice failed: ${e.message}`, { duration: 10000 });
    } finally {
      setCreatingXeroInvoice(false);
    }
  };

  const handleResendSms = async () => {
    setResendingSms(true);
    try {
      const { data, error } = await sendJobSms({ job_id: job.id });
      if (error) throw error;
      toast.success('SMS sent to cleaner ✓');
    } catch (e: any) {
      toast.error(`SMS failed: ${e.message}`);
    }
    setResendingSms(false);
  };

  const handleDelete = async () => {
    setDeleting(true);
    const { error } = await supabase.from('jobs').delete().eq('id', job.id);
    if (error) {
      toast.error(error.message);
    } else {
      toast.success('Job deleted');
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] });
      onClose();
    }
    setDeleting(false);
  };

  const address = [job.properties?.address, job.properties?.suburb].filter(Boolean).join(', ');

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 bg-black/30 z-40" onClick={onClose} />

      {/* Panel */}
      <div className="fixed inset-y-0 right-0 w-full max-w-md bg-background shadow-2xl z-50 flex flex-col animate-in slide-in-from-right duration-300">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-border">
          <h2 className="text-lg font-extrabold text-primary truncate">Job Details</h2>
          <button onClick={onClose} className="p-2 rounded-xl hover:bg-muted transition-colors">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Property */}
          <div>
            <h3 className="text-xl font-extrabold text-foreground">{jobLabel(job)}</h3>
            {address && (
              <div className="flex items-center gap-1.5 text-sm text-muted-foreground mt-1">
                <MapPin className="h-4 w-4" />
                <a
                  href={`https://maps.google.com/?q=${encodeURIComponent(address)}`}
                  target="_blank"
                  rel="noopener"
                  className="underline hover:text-primary"
                  onClick={e => e.stopPropagation()}
                >
                  {address}
                </a>
              </div>
            )}
          </div>

          {/* A client asked for this time. Nothing is agreed until BJ says so. */}
          {needsApproval && (
            <div className="rounded-2xl border-2 border-dashed border-orange-500 bg-orange-50 p-4 dark:bg-orange-950/30">
              <p className="font-black text-orange-900 dark:text-orange-200">The client asked for this time</p>
              <p className="mt-1 text-sm text-orange-800 dark:text-orange-300">
                It is holding the slot so nobody else can take it. Approve to confirm and text them,
                or ask them to pick another time, which frees the slot straight away.
              </p>
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <Button onClick={() => decide('approve')} disabled={!!approving}
                  className="flex-1 bg-emerald-600 font-bold hover:bg-emerald-700">
                  {approving === 'approve' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Approve & confirm'}
                </Button>
                <Button onClick={() => decide('request_change')} disabled={!!approving}
                  variant="outline" className="flex-1 border-orange-400 font-bold text-orange-800">
                  {approving === 'request_change' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Ask for another time'}
                </Button>
              </div>
            </div>
          )}

          {/* Status */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-muted-foreground uppercase">Status</label>
            <Select value={job.status} onValueChange={handleStatusChange} disabled={updatingStatus}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map(s => (
                  <SelectItem key={s} value={s}>
                    <span className={cn('inline-block w-2 h-2 rounded-full mr-2', getStatusColor(s).dot)} />
                    {getStatusColor(s).label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Owner clean / back to back. Synced from Guesty and Resly where
              possible; tap to set or correct it by hand. */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-muted-foreground uppercase">Turnover</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleFlagToggle('owner')}
                disabled={!!savingFlag}
                aria-pressed={job.is_owner_stay === true}
                className={cn(
                  'relative overflow-hidden rounded-xl border-2 px-3 py-2.5 text-sm font-extrabold transition-colors disabled:opacity-60',
                  job.is_owner_stay
                    ? 'border-purple-700 bg-purple-700 text-white'
                    : 'border-border text-muted-foreground hover:border-purple-400'
                )}
                style={job.is_owner_stay ? { backgroundImage: 'repeating-linear-gradient(135deg, rgba(255,255,255,0.18) 0 5px, transparent 5px 14px)' } : undefined}
              >
                {savingFlag === 'owner' ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : (job.is_owner_stay ? '✓ Owner clean' : 'Owner clean')}
              </button>
              <button
                type="button"
                onClick={() => handleFlagToggle('b2b')}
                disabled={!!savingFlag}
                aria-pressed={job.is_back_to_back === true}
                className={cn(
                  'rounded-xl border-2 px-3 py-2.5 text-sm font-extrabold transition-colors disabled:opacity-60',
                  job.is_back_to_back
                    ? 'border-[#B3001F] bg-[#D1002A] text-white'
                    : 'border-border text-muted-foreground hover:border-red-400'
                )}
              >
                {savingFlag === 'b2b' ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : (job.is_back_to_back ? '✓ Back to back' : 'Back to back')}
              </button>
            </div>
            {(job as any).flags_source === 'manual' && (
              <p className="text-[10px] text-muted-foreground">Set by hand. The booking sync will not change these.</p>
            )}
          </div>

          {/* Frequency — convert one-off to recurring (or change cadence) */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-muted-foreground uppercase">Frequency</label>
            <Select
              value={(job.frequency as RecurringFrequency) || 'one-off'}
              onValueChange={(v) => handleFrequencyChange(v as RecurringFrequency)}
              disabled={convertingFreq}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="one-off">One-off (single clean)</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
                <SelectItem value="fortnightly">Fortnightly</SelectItem>
                <SelectItem value="monthly">Monthly</SelectItem>
              </SelectContent>
            </Select>
            {(job.frequency || 'one-off') === 'one-off' && (
              <p className="text-[10px] text-muted-foreground">
                Switching from one-off to recurring auto-creates future cleans at the same time + cleaner. Each is editable individually.
              </p>
            )}
          </div>

          {/* Date / Time / Duration */}
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-muted/50 rounded-xl p-3">
              <p className="text-[10px] font-bold text-muted-foreground uppercase">Date</p>
              <p className="text-sm font-bold text-foreground">
                {format(new Date(job.scheduled_date + 'T00:00:00'), 'EEE, d MMM yyyy')}
              </p>
            </div>
            <div className="bg-muted/50 rounded-xl p-3">
              <p className="text-[10px] font-bold text-muted-foreground uppercase">Time</p>
              <p className="text-sm font-bold text-foreground flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                {job.scheduled_time?.slice(0, 5) || '—'}
              </p>
            </div>
            {job.estimated_duration && (
              <div className="bg-muted/50 rounded-xl p-3">
                <p className="text-[10px] font-bold text-muted-foreground uppercase">Duration</p>
                <p className="text-sm font-bold text-foreground flex items-center gap-1">
                  <Timer className="h-3.5 w-3.5" />
                  {job.estimated_duration / 60}hr
                </p>
              </div>
            )}
            {job.price_ex_gst != null && job.price_ex_gst > 0 && (
              <div className="bg-muted/50 rounded-xl p-3">
                <p className="text-[10px] font-bold text-muted-foreground uppercase">Price</p>
                <p className="text-sm font-extrabold text-foreground">${job.price_ex_gst.toFixed(2)} ex GST</p>
                {job.price_inc_gst && (
                  <p className="text-[10px] text-muted-foreground">${job.price_inc_gst.toFixed(2)} inc GST</p>
                )}
              </div>
            )}
          </div>

          {(job as any).date_locked && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
              <p className="text-sm font-bold text-amber-900 flex items-center gap-1.5">
                <Lock className="h-3.5 w-3.5" /> Date locked
              </p>
              <p className="text-xs text-amber-900">
                Moved by hand, so the booking sync will not change this clean's date, time or cancel it.
              </p>
              {(job as any).sync_conflict_reason && (
                <p className="text-xs font-bold text-amber-900">{(job as any).sync_conflict_reason}</p>
              )}
              <button
                onClick={handleUnlockDate}
                disabled={unlocking}
                className="text-xs font-bold text-amber-900 underline disabled:opacity-60"
              >
                {unlocking ? 'Unlocking…' : 'Unlock and follow the booking again'}
              </button>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-1.5">
              <ClipboardCheck className="h-3.5 w-3.5" /> Quality check
            </label>
            <select
              value={(job as any).qc_assignee_id || '__none__'}
              onChange={(e) => handleQcAssign(e.target.value)}
              disabled={savingQc}
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-sm disabled:opacity-60"
            >
              <option value="__none__">No QC for this clean</option>
              {qcCheckers.map((c) => (
                <option key={c.id} value={c.id}>{c.name} to QC this clean</option>
              ))}
            </select>
          </div>

          {/* A past clean nobody marked done. One tap gets it to the close-off
              block below instead of hunting through the status dropdown. */}
          {isPastJob && notFinished && (
            <div className="space-y-2">
              <label className="text-xs font-bold text-muted-foreground uppercase">This one has been and gone</label>
              <button
                onClick={() => handleStatusChange('completed')}
                disabled={updatingStatus}
                className="flex w-full items-center gap-3 rounded-xl border-2 border-primary bg-primary/10 px-4 py-3 text-sm font-extrabold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
              >
                {updatingStatus ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : <CheckSquare className="h-5 w-5 shrink-0" />}
                Mark done, then close it off
              </button>
            </div>
          )}

          {(job.status === 'completed' || job.status === 'complete') && (
            <ReportLinkButtons token={(job as any).report_token} propertyName={(job as any).properties?.property_name} />
          )}

          {/* Close off — one tick that means nothing else is owed on this clean */}
          {(job.status === 'completed' || job.status === 'complete') && (
            <div className="space-y-2">
              <label className="text-xs font-bold text-muted-foreground uppercase">Close off</label>

              {closure.closed ? (
                <div className="rounded-xl border-2 border-emerald-500 bg-emerald-500/10 px-4 py-3">
                  <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-700 dark:text-emerald-400">
                    <CheckSquare className="h-5 w-5 shrink-0" />
                    {(job as any).closed_off_reason === 'no_invoice_needed'
                      ? 'Closed off, no invoice needed'
                      : 'Closed off, invoice sent'}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {(job as any).closed_off_at
                      ? format(new Date((job as any).closed_off_at), "d MMM yyyy 'at' h:mma")
                      : ''}
                    {job.xero_invoice_number ? ` · ${job.xero_invoice_number}` : ''}
                  </p>
                  <button
                    onClick={handleReopen}
                    disabled={closingOff}
                    className="mt-2 text-xs font-bold text-muted-foreground underline underline-offset-2 hover:text-foreground"
                  >
                    Reopen this one
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/40 px-4 py-2 text-sm font-semibold text-muted-foreground">
                    <FileText className="h-4 w-4 shrink-0" />
                    <span>
                      {job.invoice_status === 'failed' ? 'Xero refused the invoice'
                        : job.invoice_status === 'draft' ? 'Draft in Xero, needs approving and sending'
                        : ['sent', 'authorised', 'paid'].includes(String(job.invoice_status)) ? `Invoice ${job.invoice_status} in Xero`
                        : 'No invoice raised yet'}
                      {job.xero_invoice_number ? ` · ${job.xero_invoice_number}` : ''}
                    </span>
                  </div>

                  {!job.xero_invoice_id && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full justify-start gap-2"
                      onClick={handleCreateXeroInvoice}
                      disabled={creatingXeroInvoice}
                    >
                      {creatingXeroInvoice ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                      {creatingXeroInvoice ? 'Creating…' : 'Create Xero invoice'}
                    </Button>
                  )}

                  <button
                    onClick={() => handleCloseOff('invoice_sent')}
                    disabled={closingOff}
                    className="flex w-full items-center gap-3 rounded-xl border-2 border-primary bg-primary/10 px-4 py-3 text-sm font-extrabold text-primary transition-colors hover:bg-primary/20 disabled:opacity-50"
                  >
                    {closingOff ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : <Square className="h-5 w-5 shrink-0" />}
                    Invoice sent, close this off
                  </button>

                  <button
                    onClick={() => handleCloseOff('no_invoice_needed')}
                    disabled={closingOff}
                    className="flex w-full items-center gap-3 rounded-xl border border-border px-4 py-2.5 text-sm font-bold text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground disabled:opacity-50"
                  >
                    <Square className="h-4 w-4 shrink-0" />
                    No invoice needed, close off
                  </button>

                  {job.invoice_status === 'failed' && (
                    <p className="px-1 text-xs text-destructive">
                      {(job as any).invoice_error || 'Last attempt failed.'} Tap Create Xero invoice to retry.
                    </p>
                  )}
                </>
              )}
            </div>
          )}

          {/* Cleaners — assignable inline */}
          <div className="space-y-2">
            <label className="text-xs font-bold text-muted-foreground uppercase flex items-center gap-1">
              <Users className="h-3.5 w-3.5" /> Cleaners
            </label>

            {/* Existing assigned cleaners with acceptance status */}
            {cleaners.length > 0 && (
              <div className="space-y-2">
                {cleaners.map(c => {
                  const acc = acceptances?.find(a => a.cleaner_id === c.id);
                  return (
                    <div key={c.id} className="flex items-center justify-between bg-muted/50 rounded-xl px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span className="w-8 h-8 rounded-full bg-primary/15 text-primary flex items-center justify-center text-sm font-extrabold">
                          {c.name.charAt(0)}
                        </span>
                        <span className="text-sm font-bold text-foreground">{c.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {acc ? (
                          <span className="text-sm">
                            {getAcceptanceIcon(acc.acceptance_status)} {acc.acceptance_status}
                            {acc.overridden_by && (
                              <span className="ml-1 text-[10px] font-bold text-muted-foreground">(marked by admin)</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">📵 Not Sent</span>
                        )}
                        {acc?.acceptance_status !== 'accepted' && (
                          <button
                            onClick={() => handleMarkAccepted(c.id, c.name)}
                            disabled={overriding === c.id}
                            className="rounded-lg border border-primary/50 px-2 py-1 text-[11px] font-extrabold text-primary transition-colors hover:bg-primary/10 disabled:opacity-50"
                            title={`Record that ${c.name.split(' ')[0]} did this clean, even though they never answered`}
                          >
                            {overriding === c.id ? 'Saving…' : 'Mark accepted'}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Assign / change cleaner dropdowns */}
            <div className="grid grid-cols-1 gap-2 pt-1">
              {visibleSlots.map((s, i) => {
                const taken = takenElsewhere(s);
                return (
                  <div key={s}>
                    <label className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide">
                      {i === 0 ? 'Cleaner 1' : `Cleaner ${i + 1} (optional)`}
                    </label>
                    <Select
                      value={slotValue(s) || '__none__'}
                      onValueChange={(v) => handleCleanerChange(s, v)}
                      disabled={assigningCleaner}
                    >
                      <SelectTrigger className="w-full h-10 mt-0.5">
                        <SelectValue placeholder={i === 0 ? 'Assign cleaner...' : 'None'} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">{i === 0 ? 'Unassigned' : 'None'}</SelectItem>
                        {(cleanersList as any[])
                          .filter((c: any) => !taken.has(c.id))
                          .map((c: any) => (
                            <SelectItem key={c.id} value={c.id}>
                              {(c.full_name || c.email)}
                              <span className="text-muted-foreground">{availabilityNote(c.id)}</span>
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
              <p className="text-[10px] text-muted-foreground">New cleaners accept the job on their roster link. Texts are switched off.</p>
            </div>
          </div>

          <JobShadowSection
            job={{
              id: job.id,
              scheduled_date: job.scheduled_date,
              status: job.status,
              cleaner_1_id: job.cleaner_1_id ?? null,
              cleaner_2_id: job.cleaner_2_id ?? null,
              cleaner_3_id: job.cleaner_3_id ?? null,
              cleaner_4_id: job.cleaner_4_id ?? null,
            }}
          />

          {/* Notes */}
          {job.notes && (
            <div className="space-y-1">
              <label className="text-xs font-bold text-muted-foreground uppercase">Notes</label>
              <p className="text-sm text-foreground bg-muted/50 rounded-xl p-3">{job.notes}</p>
            </div>
          )}

          {/* Awaiting quote banner */}
          {job.status === 'awaiting_quote' && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-center">
              <p className="text-sm font-bold text-amber-800">⚠️ This job needs a price before scheduling</p>
              <Button
                variant="default"
                className="mt-3"
                onClick={() => { onClose(); navigate(`/jobs/${job.id}`); }}
              >
                Set Price
              </Button>
            </div>
          )}
        </div>

        {/* Footer actions */}
        <div className="border-t border-border p-4 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={handleResendSms} disabled={resendingSms}>
              <Send className="h-4 w-4" />
              {resendingSms ? 'Sending…' : 'Resend SMS'}
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => { onClose(); navigate(`/jobs/${job.id}`); }}>
              <ExternalLink className="h-4 w-4" />
              Full Details
            </Button>
          </div>

          {!confirmDelete ? (
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-destructive hover:text-destructive hover:bg-destructive/10 gap-1.5"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="h-4 w-4" />
              Delete Job
            </Button>
          ) : (
            <div className="bg-destructive/10 rounded-xl p-3 space-y-2">
              <p className="text-sm font-bold text-destructive">Delete this job? This cannot be undone.</p>
              <div className="flex gap-2">
                <Button variant="destructive" size="sm" className="flex-1" onClick={handleDelete} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Confirm Delete'}
                </Button>
                <Button variant="outline" size="sm" className="flex-1" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
