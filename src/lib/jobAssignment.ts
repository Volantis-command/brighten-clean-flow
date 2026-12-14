/**
 * Centralized helpers for the job assignment / acceptance state machine.
 *
 * Canonical flow (per Brightly spec):
 *   - Quote accepted, no cleaner  -> 'pending_cleaner' (🟡)
 *   - Cleaner assigned             -> 'awaiting_cleaner_acceptance' (🟡)
 *     + job_acceptances row per cleaner (status='pending')
 *     + SMS to each assigned cleaner
 *   - All cleaners accepted        -> 'confirmed' (🟢)
 *   - A cleaner declines           -> revert to 'pending_cleaner' (🟡)
 *                                     + admin alert
 *     - Re-assign clears declined cleaner's row
 *   - Clocked in                   -> 'in_progress' (existing)
 *   - Completion submitted         -> 'completed' (existing)
 *
 * Edit rule: if date or assigned cleaners change on a 'confirmed' job,
 * acceptances reset and status returns to 'awaiting_cleaner_acceptance'
 * (or 'pending_cleaner' if cleaner was removed).
 *
 * Callers should:
 *   1. Update jobs.cleaner_1_id .. cleaner_4_id first.
 *   2. Then call syncJobAssignment(jobId).
 *
 * For cleaner-initiated accept/decline, use acceptJob / declineJob.
 */

import { supabase } from '@/integrations/supabase/client';
import { createAlert, createAlertForUser } from '@/lib/alerts';
import { sendJobSms } from '@/lib/sendJobSms';
import { CLEANER_SLOTS, MAX_CLEANERS, jobCleanerIds, slotOf, type CleanerSlot } from '@/lib/jobCleaners';

export type JobStatus =
  | 'scheduled'
  | 'pending_cleaner'
  | 'awaiting_cleaner_acceptance'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'flagged'
  | 'cancelled'
  | 'awaiting_quote'
  | 'pending';

/** Statuses we should NOT overwrite when re-syncing assignment. */
const LOCKED_STATUSES: JobStatus[] = [
  'in_progress',
  'completed',
  'cancelled',
  'flagged',
  'awaiting_quote',
];

interface SyncOptions {
  /** Send SMS to newly-assigned cleaners. Default true. */
  sendSms?: boolean;
  /** Force status reset even if all cleaners had previously accepted. Used when date/time changed. */
  forceReaccept?: boolean;
}

/**
 * Reconcile job.status and job_acceptances rows with the current cleaner slots
 * (cleaner_1_id .. cleaner_4_id) on the jobs row. Call this AFTER updating cleaner assignment on the job.
 */
export async function syncJobAssignment(
  jobId: string,
  opts: SyncOptions = {}
): Promise<void> {
  const { sendSms = true, forceReaccept = false } = opts;

  const { data: job, error: jobErr } = await supabase
    .from('jobs')
    .select('id, status, cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id')
    .eq('id', jobId)
    .single();

  if (jobErr || !job) {
    console.error('[jobAssignment] Failed to load job', jobId, jobErr);
    return;
  }

  // Never overwrite terminal / in-flight statuses.
  if (LOCKED_STATUSES.includes(job.status as JobStatus)) return;

  const assignedCleanerIds = jobCleanerIds(job);

  // Load existing acceptances
  const { data: existing } = await supabase
    .from('job_acceptances')
    .select('id, cleaner_id, acceptance_status, sms_sent_at')
    .eq('job_id', jobId);

  const existingMap = new Map((existing || []).map((r) => [r.cleaner_id, r]));

  // 1. Remove acceptance rows for cleaners no longer assigned
  const staleIds = (existing || [])
    .filter((r) => !assignedCleanerIds.includes(r.cleaner_id))
    .map((r) => r.id);
  if (staleIds.length > 0) {
    await supabase.from('job_acceptances').delete().in('id', staleIds);
  }

  // 2. Insert pending rows for newly assigned cleaners; reset existing to pending if forceReaccept
  const now = new Date().toISOString();
  const newCleanerIds: string[] = [];
  for (const cleanerId of assignedCleanerIds) {
    if (!existingMap.has(cleanerId)) {
      await supabase.from('job_acceptances').insert({
        job_id: jobId,
        cleaner_id: cleanerId,
        acceptance_status: 'pending',
        sms_sent_at: sendSms ? now : null,
      } as any);
      newCleanerIds.push(cleanerId);
    } else if (
      existingMap.get(cleanerId)!.acceptance_status === 'pending' &&
      !(existingMap.get(cleanerId) as any).sms_sent_at
    ) {
      // The database makes the pending row itself the moment a cleaner is put
      // in a slot (trg_jobs_create_pending_offers, 14 Dec 2026), so by the time
      // this runs the row already exists. A pending row that was never texted
      // is still a new offer: alert and text them.
      if (sendSms) {
        await supabase
          .from('job_acceptances')
          .update({ sms_sent_at: now } as any)
          .eq('id', existingMap.get(cleanerId)!.id);
      }
      newCleanerIds.push(cleanerId);
    } else if (forceReaccept) {
      const row = existingMap.get(cleanerId)!;
      await supabase
        .from('job_acceptances')
        .update({
          acceptance_status: 'pending',
          responded_at: null,
          sms_sent_at: sendSms ? now : null,
        } as any)
        .eq('id', row.id);
      newCleanerIds.push(cleanerId);
    }
  }

  // 3. Compute new status
  let newStatus: JobStatus;
  if (assignedCleanerIds.length === 0) {
    newStatus = 'pending_cleaner';
  } else {
    // Check if every assigned cleaner has already accepted (and not forced to re-accept)
    const allAccepted = !forceReaccept && everyCleanerAccepted(job, existingMap);
    newStatus = allAccepted ? 'confirmed' : 'awaiting_cleaner_acceptance';
  }

  if (newStatus !== job.status) {
    await supabase.from('jobs').update({ status: newStatus } as any).eq('id', jobId);
  }

  // 4. Notify newly assigned cleaners (in-app alert + SMS)
  if (newCleanerIds.length > 0) {
    // Load property name + date for the notification body
    const { data: jobMeta } = await supabase
      .from('jobs')
      .select('scheduled_date, scheduled_time, properties(property_name)')
      .eq('id', jobId)
      .single();

    const propName = (jobMeta as any)?.properties?.property_name || 'a property';
    const when = jobMeta?.scheduled_date
      ? `${jobMeta.scheduled_date}${jobMeta.scheduled_time ? ' ' + jobMeta.scheduled_time.slice(0, 5) : ''}`
      : 'soon';

    for (const cleanerId of newCleanerIds) {
      try {
        await createAlertForUser(cleanerId, {
          event_type: 'job_assigned',
          title: 'New Job Offer',
          body: `You've been assigned ${propName} on ${when}. Tap to accept or decline.`,
          metadata: { job_id: jobId },
          link: `/my-jobs?offer=${jobId}`,
        });
      } catch (err) {
        console.error('[jobAssignment] createAlertForUser failed', err);
      }
    }

    if (sendSms && newCleanerIds.length > 0) {
      try {
        // Text only the cleaners just put on the job (or reset by
        // forceReaccept). Adding Lois must not text Jess the same offer again.
        await sendJobSms({ job_id: jobId, cleaner_ids: newCleanerIds });
      } catch (err) {
        console.error('[jobAssignment] send-job-sms failed', err);
      }
    }
  }
}

/**
 * Cleaner accepts a job.
 *
 * Whether the job is now fully booked is decided by the database, not here.
 * This used to work it out on the cleaner's phone by reading every
 * acceptance on the job, but RLS only lets a cleaner read their OWN row. On a
 * two-cleaner job whoever accepted second could never see the first yes, so
 * the job stayed amber forever (Salty and Elliston, 24 Nov 2026). The trigger
 * trg_confirm_job_when_all_accepted now moves the job to 'confirmed' the
 * moment the last cleaner accepts, however they accepted.
 *
 * So: note the status before, accept, read it after. If this acceptance is the
 * one that moved it, say so and tell the admins.
 */
export async function acceptJob(jobId: string, cleanerId: string): Promise<{ confirmed: boolean }> {
  const { data: before } = await supabase
    .from('jobs')
    .select('status')
    .eq('id', jobId)
    .maybeSingle();

  const { error: accErr } = await supabase
    .from('job_acceptances')
    .update({
      acceptance_status: 'accepted',
      responded_at: new Date().toISOString(),
    } as any)
    .eq('job_id', jobId)
    .eq('cleaner_id', cleanerId);

  if (accErr) {
    console.error('[jobAssignment] acceptJob update failed', accErr);
    throw accErr;
  }

  const { data: after } = await supabase
    .from('jobs')
    .select('status, properties(property_name)')
    .eq('id', jobId)
    .maybeSingle();

  const confirmedNow =
    before?.status === 'awaiting_cleaner_acceptance' && after?.status === 'confirmed';
  if (!confirmedNow) return { confirmed: false };

  const propName = (after as any)?.properties?.property_name || 'a property';
  try {
    await createAlert({
      event_type: 'job_confirmed',
      title: 'Job Confirmed',
      body: `All cleaners have accepted the job at ${propName}.`,
      metadata: { job_id: jobId },
      target_role: 'admin',
      link: `/jobs/${jobId}`,
    });
  } catch (err) {
    console.error('[jobAssignment] createAlert (confirmed) failed', err);
  }

  return { confirmed: true };
}

/**
 * Cleaner declines a job. Removes them from the job, reverts status to
 * pending_cleaner (so admin can reassign), and alerts admin.
 */
export async function declineJob(
  jobId: string,
  cleanerId: string,
  reason?: string
): Promise<void> {
  // Record the decline on the acceptance row
  await supabase
    .from('job_acceptances')
    .update({
      acceptance_status: 'declined',
      responded_at: new Date().toISOString(),
    } as any)
    .eq('job_id', jobId)
    .eq('cleaner_id', cleanerId);

  // Remove from the job's cleaner slot(s)
  const { data: job } = await supabase
    .from('jobs')
    .select('cleaner_1_id, cleaner_2_id, cleaner_3_id, cleaner_4_id, scheduled_date, properties(property_name)')
    .eq('id', jobId)
    .single();

  if (!job) return;

  const update = declineUpdate(job, cleanerId);

  if (Object.keys(update).length > 0) {
    await supabase.from('jobs').update(update as any).eq('id', jobId);
  }

  // Also remove the declined cleaner's acceptance row so they can be re-assigned later cleanly
  await supabase
    .from('job_acceptances')
    .delete()
    .eq('job_id', jobId)
    .eq('cleaner_id', cleanerId);

  // Alert admin — per Brendan's call: every decline is alerted for now
  const propName = (job as any).properties?.property_name || 'a property';
  try {
    await createAlert({
      event_type: 'job_declined',
      title: 'Cleaner Declined Job',
      body: `A cleaner declined the job at ${propName} on ${job.scheduled_date}.${
        reason ? ` Reason: ${reason}` : ''
      } Please reassign.`,
      metadata: { job_id: jobId, cleaner_id: cleanerId, reason: reason || null },
      target_role: 'admin',
      link: `/jobs/${jobId}`,
    });
  } catch (err) {
    console.error('[jobAssignment] createAlert (declined) failed', err);
  }
}

// ── Picking a team in a form ────────────────────────────────────────────────
// Forms hold the team as a fixed list of MAX_CLEANERS strings ('' = empty).

/** An empty team: MAX_CLEANERS blank slots. */
export function emptyTeam(): string[] {
  return Array(MAX_CLEANERS).fill('');
}

/** A job's cleaners as a form team, gaps closed up. */
export function teamFromJob(job: any): string[] {
  return compactTeam(jobCleanerIds(job));
}

/** Drop blanks and repeats, keep the order, pad back out to MAX_CLEANERS. */
export function compactTeam(team: Array<string | null | undefined>): string[] {
  const ids: string[] = [];
  team.forEach((id) => { if (id && !ids.includes(id)) ids.push(id); });
  return [...ids, ...emptyTeam()].slice(0, MAX_CLEANERS);
}

/**
 * Put a pick into slot `index` (0 based); '' or null clears it. Later slots
 * move up to close any gap, so clearing Cleaner 2 makes Cleaner 3 the new 2.
 */
export function setTeamSlot(team: string[], index: number, value: string | null | undefined): string[] {
  const next = [...team];
  next[index] = value || '';
  return compactTeam(next);
}

/** Slot `index` is shown when it is the first, already filled, or the one before it is filled. */
export function isTeamSlotVisible(team: string[], index: number): boolean {
  return index === 0 || !!team[index] || !!team[index - 1];
}

/** cleaner_1_id .. cleaner_4_id for an insert or update, null when empty. */
export function teamSlotsPayload(team: Array<string | null | undefined>): Record<CleanerSlot, string | null> {
  const ids = compactTeam(team);
  return Object.fromEntries(CLEANER_SLOTS.map((slot, i) => [slot, ids[i] || null])) as Record<CleanerSlot, string | null>;
}

/**
 * The jobs update for a cleaner declining: clear whichever slot(s) they hold,
 * and drop the job back to 'pending_cleaner' only when nobody is left in any
 * slot. Otherwise status is left alone (the others may still be awaiting
 * acceptance or already accepted). Pure, so it can be tested.
 */
export function declineUpdate(job: any, cleanerId: string): Record<string, any> {
  const update: Record<string, any> = {};
  const remaining: Record<string, any> = { ...job };
  // A person should only ever hold one slot, but clear every slot they are in.
  let slot: CleanerSlot | null;
  while ((slot = slotOf(remaining, cleanerId))) {
    update[slot] = null;
    remaining[slot] = null;
  }
  if (jobCleanerIds(remaining).length === 0) {
    update.status = 'pending_cleaner';
  }
  return update;
}

/** True when every cleaner on the job has an accepted row. */
export function everyCleanerAccepted(
  job: any,
  acceptanceByCleaner: Map<string, { acceptance_status: string | null }>
): boolean {
  const ids = jobCleanerIds(job);
  return ids.length > 0 && ids.every((cid) => acceptanceByCleaner.get(cid)?.acceptance_status === 'accepted');
}

/**
 * Returns the initial status that should be set on a newly-created job.
 *
 * Always returns 'scheduled' — the DB trigger (trg_jobs_enforce_initial_status)
 * converts it to the correct yellow state (pending_cleaner / awaiting_cleaner_
 * acceptance) based on cleaner assignment. We use 'scheduled' because it's
 * guaranteed to be in the jobs_status_check CHECK constraint even if the
 * migration adding the new yellow statuses hasn't been applied yet by Lovable.
 *
 * This is a deliberate graceful-degradation design:
 *   - If trigger + CHECK migration both applied → job lands yellow ✓
 *   - If only CHECK applied (no trigger) → job lands 'scheduled' (green, legacy)
 *   - If neither applied → job lands 'scheduled' (green, legacy)
 * In all three cases the INSERT succeeds. The worst outcome is a green job
 * that should be yellow — never a failed insert that blocks the user.
 */
export function initialJobStatusForAssignment(
  _cleaners: Array<string | null | undefined> | Partial<Record<CleanerSlot, string | null>>
): JobStatus {
  return 'scheduled';
}
