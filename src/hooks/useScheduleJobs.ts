import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { jobCleanerIds, onJobFilter } from '@/lib/jobCleaners';

export interface ScheduleJob {
  /** Same-day check-in: the clean has a hard deadline, not "sometime today". */
  is_back_to_back?: boolean | null;
  /** The owner is the next arrival, so this one has to be the best one. */
  is_owner_stay?: boolean | null;
  id: string;
  property_id: string | null;
  scheduled_date: string;
  scheduled_time: string | null;
  estimated_duration: number | null;
  cleaner_1_id: string | null;
  cleaner_2_id: string | null;
  cleaner_3_id: string | null;
  cleaner_4_id: string | null;
  status: string;
  price_ex_gst: number | null;
  price_inc_gst: number | null;
  notes: string | null;
  invoice_status: string | null;
  series_id: string | null;
  recurring_parent_id: string | null;
  is_urgent: boolean | null;
  frequency: string | null;
  source: string | null;
  // Fallback fields used by jobLabel() when properties.property_name is null
  client_name: string | null;
  property_address: string | null;
  properties: {
    property_name: string | null;
    client_name: string | null;
    address: string | null;
    suburb: string | null;
    lat: number | null;
    lng: number | null;
    client_type: string | null;
    first_clean: boolean | null;
  } | null;
  invoice_sent_at: string | null;
  xero_invoice_id: string | null;
  xero_invoice_number: string | null;
  invoice_error: string | null;
  /** Set once the clean is finished with: invoice sent, or none needed. */
  closed_off_at: string | null;
  closed_off_reason: string | null;
  // Set to true for iCal booking suggestions shown on calendar before approval
  _isSuggestion?: boolean;
}

export interface CleanerProfile {
  id: string;
  full_name: string | null;
}

export interface JobAcceptance {
  job_id: string;
  cleaner_id: string;
  acceptance_status: string;
  /** Set when an admin answered on the cleaner's behalf. */
  overridden_by: string | null;
}

export function useScheduleJobs() {
  const { user, role } = useAuth();
  const isAdmin = role === 'admin' || role === 'head_cleaner';
  const queryClient = useQueryClient();

  const { data: jobs = [], isLoading } = useQuery({
    queryKey: ['schedule-jobs'],
    // Changes made elsewhere (syncs, cleaners accepting, SQL fixes) show
    // within a minute without anyone touching the page.
    refetchInterval: 60_000,
    queryFn: async () => {
      let query = supabase
        .from('jobs')
        .select('*, properties(property_name, client_name, address, suburb, lat, lng, client_type, first_clean)')
        .order('scheduled_date', { ascending: true })
        .order('scheduled_time', { ascending: true });

      if (!isAdmin && user) {
        query = query.or(onJobFilter(user.id));
      }

      const { data, error } = await query;
      if (error) throw error;
      return (data || []) as unknown as ScheduleJob[];
    },
    enabled: !!user,
  });

  // ── Pending iCal booking suggestions (admin only) ─────────────────
  // Shown on the calendar as orange "Needs Approval" blocks so nothing
  // slips through. Clicking navigates to /bookings/suggestions.
  const { data: suggestions = [] } = useQuery({
    queryKey: ['pending-booking-suggestions'],
    queryFn: async () => {
      const { data, error } = await (supabase
        .from('booking_suggestions' as any)
        .select('id, property_id, checkout_date, suggested_clean_date, guest_name, properties(property_name, client_name, address, suburb, lat, lng, client_type, first_clean)')
        .eq('status', 'pending') as any);
      if (error) throw error;
      return (data || []) as any[];
    },
    enabled: !!user && isAdmin,
    refetchInterval: 5 * 60 * 1000, // re-check every 5 min
  });

  // Map suggestions → synthetic ScheduleJob entries
  const suggestionJobs: ScheduleJob[] = suggestions.map((s: any) => ({
    id: `suggestion-${s.id}`,
    property_id: s.property_id,
    // Show on the clean date (day after checkout). Fall back to checkout date.
    scheduled_date: s.suggested_clean_date || s.checkout_date,
    scheduled_time: null,
    estimated_duration: null,
    cleaner_1_id: null,
    cleaner_2_id: null,
    cleaner_3_id: null,
    cleaner_4_id: null,
    status: 'pending_suggestion',
    price_ex_gst: null,
    price_inc_gst: null,
    notes: s.guest_name ? `Guest: ${s.guest_name}` : 'iCal booking — tap to approve',
    invoice_status: null,
    invoice_sent_at: null,
    xero_invoice_id: null,
    xero_invoice_number: null,
    invoice_error: null,
    closed_off_at: null,
    closed_off_reason: null,
    series_id: null,
    recurring_parent_id: null,
    is_urgent: false,
    frequency: null,
    source: 'ical',
    client_name: null,
    property_address: null,
    properties: s.properties || null,
    _isSuggestion: true,
  }));

  // Merge: real jobs first, then suggestions (sorted by date in calendar views)
  const allJobs = [...jobs, ...suggestionJobs];

  const cleanerIds = [...new Set(jobs.flatMap(j => jobCleanerIds(j)))];

  const { data: profiles = [] } = useQuery({
    queryKey: ['schedule-profiles', cleanerIds],
    queryFn: async () => {
      if (cleanerIds.length === 0) return [];
      const { data, error } = await supabase.from('profiles').select('id, full_name').in('id', cleanerIds);
      if (error) throw error;
      return (data || []) as CleanerProfile[];
    },
    enabled: cleanerIds.length > 0,
  });

  const jobIds = jobs.map(j => j.id);

  // Who has said yes, for every job on the calendar.
  //
  // THIS MUST BE CHUNKED. `.in('job_id', ids)` goes into the GET query string,
  // ~43 characters per id. At 632 jobs that is a 28KB URL and Supabase answers
  // 400 — so the whole query failed, `data` fell back to `[]`, and the
  // calendar quietly drew every two-cleaner block in one flat colour even
  // though Jess had accepted hours earlier. Measured against prod: 400 ids
  // (18KB) still answers 200, 632 does not. 150 keeps it nowhere near the edge
  // and costs a handful of parallel requests.
  const ACCEPTANCE_BATCH = 150;

  const { data: allAcceptances = [], isError: acceptancesFailed } = useQuery({
    queryKey: ['schedule-acceptances', jobIds],
    // Changes made elsewhere (syncs, cleaners accepting, SQL fixes) show
    // within a minute without anyone touching the page.
    refetchInterval: 60_000,
    queryFn: async () => {
      if (jobIds.length === 0) return [];
      const batches: string[][] = [];
      for (let i = 0; i < jobIds.length; i += ACCEPTANCE_BATCH) {
        batches.push(jobIds.slice(i, i + ACCEPTANCE_BATCH));
      }
      const results = await Promise.all(
        batches.map(async (batch) => {
          const { data, error } = await supabase
            .from('job_acceptances')
            .select('job_id, cleaner_id, acceptance_status, overridden_by')
            .in('job_id', batch);
          if (error) throw error;
          return (data || []) as JobAcceptance[];
        }),
      );
      return results.flat();
    },
    enabled: jobIds.length > 0,
  });

  const nameMap: Record<string, string> = {};
  profiles.forEach(p => { nameMap[p.id] = p.full_name || 'Unknown'; });

  const acceptancesByJob: Record<string, { cleaner_id: string; cleaner_name: string; acceptance_status: string; overridden_by: string | null }[]> = {};
  allAcceptances.forEach(a => {
    if (!acceptancesByJob[a.job_id]) acceptancesByJob[a.job_id] = [];
    acceptancesByJob[a.job_id].push({
      cleaner_id: a.cleaner_id,
      cleaner_name: nameMap[a.cleaner_id] || 'Unknown',
      acceptance_status: a.acceptance_status,
      overridden_by: a.overridden_by ?? null,
    });
  });

  // Everything the calendar draws, not just the jobs. A refresh that left the
  // acceptances behind would repeat the exact failure of 18 Nov: the blocks
  // redraw, look current, and still say nobody has answered.
  //
  // Returns a promise so a Refresh button can honestly stay spinning until the
  // data is actually back, rather than flashing and telling you nothing.
  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['schedule-jobs'] }),
      queryClient.invalidateQueries({ queryKey: ['schedule-acceptances'] }),
      queryClient.invalidateQueries({ queryKey: ['schedule-profiles'] }),
      queryClient.invalidateQueries({ queryKey: ['pending-booking-suggestions'] }),
      queryClient.invalidateQueries({ queryKey: ['time-off-by-date'] }),
    ]);

  // Surfaced, never swallowed. A failure here does not look like a failure:
  // the calendar still draws, it just stops telling you who has answered.
  return { jobs: allJobs, isLoading, nameMap, acceptancesByJob, acceptancesFailed, isAdmin, invalidate, pendingSuggestionCount: suggestions.length };
}
